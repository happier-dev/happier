import { access, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import axios from 'axios';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { describe, expect, it, vi } from 'vitest';
import { exercisePublicPackagePlanApply, withNativeConfirmation } from '@/testkit/machines/nativeSoftwareInstallFlow';
import { createDeferred } from '@/testkit/async/deferred';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';
import { nativeTerminal, packageOs } from '@/testkit/machines/nativeSoftwareOs';
import { MachineSetupApplyInputV1Schema, MachineSetupApplyResultV1Schema, MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@/daemon/workflows/workflowRunStorageClient';
import { MachineSetupSourceV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { projectAutomationAccountCurrentnessWitnessV1, WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol';
import { WorkflowInvocationFactResultV1Schema, WorkflowRunInvocationIndexV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

describe('Machine setup Apply settlement', () => {
  it.skipIf(process.platform === 'win32').each(['plain', 'e2ee'] as const)('settles a %s reviewed Apply through the installed daemon and native package effect', async mode => {
    await exercisePublicPackagePlanApply('native-confirm', true, undefined, undefined, undefined, mode);
  });

  it.skipIf(process.platform === 'win32')('reports why the reviewed Firewall Apply stopped when sudo rejects the password', async () => {
    await exercisePublicPackagePlanApply('native-confirm', false, async fixture => {
      const machineId = fixture.machine.id;
      const target = { homeId: 'srv_home', machineId };
      const context: RpcActionExecutorContext = {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: 'alice', serverIdentityId: target.homeId, actionRequestId: 'firewall-ask-apply',
        externalActionTarget: { kind: 'machine', machineId }, signal: new AbortController().signal,
      };
      const recipe = PLUGIN_MANIFEST.contributes.machineRecipes?.find(candidate => candidate.id === 'firewall');
      if (!recipe) throw new Error('Expected the bundled Firewall recipe');
      const sources = [{ kind: 'direct', setup: { items: [{ kind: 'softwareRecipe', selection: {
        ref: { pluginId: PLUGIN_MANIFEST.id, recipeId: recipe.id, revision: recipe.revision },
        inputs: { open: { tcp: ['22'] } },
      } }] } }];
      const plan = await fixture.publicExecutor.execute('machines.setup.plan', { ...target, mode: 'effects', sources },
        { ...context, actionRequestId: 'firewall-ask-plan' });
      if (!plan.ok) throw new Error(JSON.stringify(plan));
      const review = MachineSetupPlanResultV1Schema.parse(plan.result);
      expect(review.recipePlans[0]?.plan.nativeFacts).toMatchObject([{ status: 'unavailable', reason: 'needs_admin_to_check' }]);
      const input = MachineSetupApplyInputV1Schema.parse({ ...target, targets: [{ ...target, sources: review.sources,
        desiredRevision: review.desiredRevision, recipePlans: review.recipePlans }] });

      const spawned = createDeferred<string>();
      const exit = createDeferred<{ code: number; signal: null }>();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const finish = () => { stdout.end(); stderr.end(); stdin.end(); exit.resolve({ code: 1, signal: null }); };
      // The OS runs the daemon-to-admin hop without a password, then sudo waits
      // before starting the root interpreter. Nothing can touch the host firewall.
      packageOs.spawnElevation = ({ args }) => {
        if (!args.includes('-S')) throw new Error('Firewall Apply must use Ask sudo');
        const operationId = args.find(arg => arg.startsWith('--operation-id='))?.slice('--operation-id='.length);
        if (!operationId) throw new Error('Sudo needs the child operation identity');
        spawned.resolve(operationId);
        return { stdin, stdout, stderr, settled: exit.promise, terminate: async () => finish() };
      };
      try {
        const applied = await fixture.publicExecutor.execute('machines.setup.apply', input,
          withNativeConfirmation('machines.setup.apply', input, context));
        if (!applied.ok) throw new Error(JSON.stringify(applied));
        const receipt = MachineSetupApplyResultV1Schema.parse(applied.result);
        const coordinator = fixture.waitForWorkflowCoordinator();
        const operationId = await Promise.race([spawned.promise, coordinator?.then(() => {
          throw new Error(`Setup settled before sudo: ${JSON.stringify(fixture.workflowDiagnostic())}`);
        }) ?? spawned.promise]);
        stderr.write('[happier-sudo-root-password:operator]\n');
        const getOperation = (id: string, waitForTerminal = false) => callExactMachineRpc({ credentials: fixture.credentials,
          serverUrl: 'https://native-software.invalid', machineId, method: ACTION_OPERATION_RPC_METHODS_V2.get,
          request: { operationId: id, ...(waitForTerminal ? { waitForTerminal: true } : {}) }, timeoutMs: null, signal: context.signal });
        await vi.waitFor(async () => {
          expect(await getOperation(operationId)).toMatchObject({ kind: 'found', operation: {
            originRunId: receipt.runId, state: 'running', domainRef: { kind: 'machineSetup', machineId,
              setupTask: { prompt: { kind: 'sudo.password', adminUsername: 'operator' } } },
          } });
        });
        const parent = ActionOperationGetV1ResponseSchema.parse(await getOperation(receipt.operationId));
        expect(parent).toMatchObject({ kind: 'found', operation: {
          state: 'running', actionId: 'machines.setup.apply', result: { operationId: receipt.operationId, runId: receipt.runId },
        } });
        if (parent.kind !== 'found') throw new Error('Expected the accepted Apply operation');
        expect(parent.operation.domainRef).toBeUndefined();
        const active = ActionOperationGetV1ResponseSchema.parse(await getOperation(operationId));
        const activeSetup = active.kind === 'found' && active.operation.domainRef?.kind === 'machineSetup'
          ? active.operation.domainRef.setupTask : undefined;
        if (!activeSetup?.prompt) throw new Error('Expected the native password question');
        stdin.once('data', () => stderr.write('[happier-sudo-root-password:operator]\n'));
        await getLiveSystemTasksRunnerAdapter().respond({ taskId: activeSetup.id, expectedPromptKind: 'sudo.password',
          answer: { password: 'wrong-password-fixture' } });
        expect(await getOperation(receipt.operationId, true)).toMatchObject({ kind: 'found', operation: {
          state: 'failed', error: { errorCode: 'native_check_unavailable', error: expect.stringMatching(/password/i),
            details: { kind: 'machineSetup', failure: { requiredFact: 'administratorPasswordRejected' } } },
        } });
        await coordinator;
      } finally { finish(); }
    }, undefined, undefined, 'plain', undefined, { adminAccessMode: 'ask', additionalPlugins: [{ manifest: PLUGIN_MANIFEST, files: {} }] });
  });

  it.skipIf(process.platform === 'win32').each([
    { exitCode: 0, disconnectAfterWait: false, retainedDesired: false },
    { exitCode: 23, disconnectAfterWait: false, retainedDesired: false },
    { exitCode: 0, disconnectAfterWait: true, retainedDesired: false },
    { exitCode: 0, disconnectAfterWait: false, retainedDesired: true },
  ])('settles admitted setup through running and terminal without cancel: exit $exitCode, disconnect=$disconnectAfterWait, retained=$retainedDesired', async ({ exitCode, disconnectAfterWait, retainedDesired }) => {
    await exercisePublicPackagePlanApply('native-confirm', false, async (fixture, _admitRoot, accountChannel) => {
      let disconnected = false;
      const setupLifecycles: unknown[] = [];
      let setupInvocationId: unknown;
      {
        const homePost = vi.mocked(axios.post).getMockImplementation();
        if (!homePost) throw new Error('Native Home HTTP boundary required');
        vi.mocked(axios.post).mockImplementation(async (...args) => {
          const response = await homePost(...args);
          const [url, body] = args;
          if (String(url).endsWith(WORKFLOW_RUN_STORAGE_HTTP_PATH)
            && body && typeof body === 'object' && 'operation' in body) {
            const data: unknown = response.data;
            const indexes = body.operation === 'invocations.admit'
              && data && typeof data === 'object' && 'invocations' in data && Array.isArray(data.invocations)
              ? data.invocations.map(row => WorkflowRunInvocationIndexV1Schema.parse(row))
              : body.operation === 'invocations.fact' ? [WorkflowInvocationFactResultV1Schema.parse(data)] : [];
            for (const { id, lifecycle } of indexes) {
              if (lifecycle === 'admitting') setupInvocationId ??= id;
              if (id === setupInvocationId) setupLifecycles.push(lifecycle);
            }
          }
          if (disconnectAfterWait && !disconnected && String(url).endsWith(WORKFLOW_RUN_STORAGE_HTTP_PATH)
            && body && typeof body === 'object' && 'operation' in body && body.operation === 'wait') {
            // Lose only the observation transport after Home authorized the
            // starter's read. No permission or encryption material changed.
            disconnected = true;
            await accountChannel.disconnect();
          }
          return response;
        });
      }
      const context: RpcActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: 'alice', serverIdentityId: 'srv_home', actionRequestId: 'reviewed-script-apply',
        externalActionTarget: { kind: 'machine', machineId: fixture.machine.id }, signal: new AbortController().signal };
      const sources = [{ kind: 'direct', setup: { scripts: [
        { body: 'printf FIRST', affects: 'none' }, { body: `exit ${exitCode}`, affects: 'none' },
        { body: 'printf THIRD', affects: 'none' },
      ] } }];
      if (retainedDesired) {
        // Retained Home metadata crosses the real field CAS before this fresh
        // review. Refresh must preserve its revision and use new child custody.
        await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: 0,
          sources: MachineSetupSourceV1Schema.parse(sources), exclusions: [] });
        expect(await fixture.client.getMachineSetupDesiredSnapshot()).toMatchObject({ status: 'ready', policy: { revision: 1 } });
      }
      const planned = await fixture.publicExecutor.execute('machines.setup.plan', {
        homeId: 'srv_home', machineId: fixture.machine.id, mode: 'effects', sources,
      }, { ...context, actionRequestId: 'reviewed-script-plan' });
      expect(planned).toMatchObject({ ok: true });
      if (!planned.ok) throw new Error('Script Plan failed');
      const review = MachineSetupPlanResultV1Schema.parse(planned.result);
      if (retainedDesired) expect(review.desiredRevision).toBe(1);
      const input = MachineSetupApplyInputV1Schema.parse({ homeId: 'srv_home', machineId: fixture.machine.id,
        targets: [{ homeId: 'srv_home', machineId: fixture.machine.id, sources: review.sources,
          desiredRevision: review.desiredRevision, recipePlans: review.recipePlans }] });
      let scriptCount = 0;
      let secondStarted!: () => void;
      const secondScript = new Promise<void>(resolve => { secondStarted = resolve; });
      nativeTerminal.autoExit = false;
      // Only the native PTY boundary is substituted. The real finite process,
      // Setup runner, signed ingress and Workflow coordinator settle the result.
      nativeTerminal.onLaunch = () => {
        scriptCount += 1;
        if (scriptCount === 2) secondStarted();
        else queueMicrotask(() => nativeTerminal.exit?.(0));
      };
      try {
        const applied = await fixture.publicExecutor.execute('machines.setup.apply', input,
          withNativeConfirmation('machines.setup.apply', input, context));
        expect(applied).toMatchObject({ ok: true });
        if (!applied.ok) throw new Error('Script Apply admission failed');
        const receipt = MachineSetupApplyResultV1Schema.parse(applied.result);
        const coordinator = fixture.waitForWorkflowCoordinator();
        await Promise.race([secondScript, ...(coordinator ? [coordinator.then(() => {
          throw new Error(`Workflow settled before the native script: ${JSON.stringify(fixture.workflowDiagnostic())}`);
        })] : [])]);
        expect(fixture.workflowDiagnostic()).toMatchObject({ coordinatePhase: 'run_coordinator' });
        nativeTerminal.exit?.(exitCode);
        const observationRequest = { operationId: receipt.operationId, waitForTerminal: true };
        const settled = ActionOperationGetV1ResponseSchema.parse(disconnectAfterWait
          // The deliberate observation outage must not also cancel the test's
          // separate Operation RPC; inspect the same receiver handler locally.
          ? await fixture.operations.handlers.getV2(observationRequest, fixture.context('machines.setup.apply'))
          : await callExactMachineRpc({ credentials: fixture.credentials,
            serverUrl: 'https://native-software.invalid', machineId: fixture.machine.id,
            method: ACTION_OPERATION_RPC_METHODS_V2.get, request: observationRequest,
            timeoutMs: null, signal: context.signal }));
        await fixture.waitForWorkflowCoordinator();
        expect(disconnected).toBe(disconnectAfterWait);
        expect(settled, JSON.stringify({ settled, workflow: fixture.workflowDiagnostic() })).toMatchObject({
          kind: 'found', operation: { state: exitCode === 0 ? 'succeeded' : 'failed',
            ...(exitCode === 0 ? {} : { error: { errorCode: 'machine_setup_setup_failed',
              details: { kind: 'finiteCommand', phase: 'setup', step: 1, exitCode } } }) },
        });
        expect(fixture.workflowDiagnostic()).toMatchObject({ coordinateState: exitCode === 0 ? 'succeeded' : 'interrupted' });
        expect(setupLifecycles).toEqual(expect.arrayContaining(['admitting', 'running', exitCode === 0 ? 'completed' : 'failed']));
        expect(setupLifecycles.indexOf('admitting')).toBeLessThan(setupLifecycles.indexOf('running'));
        expect(setupLifecycles.indexOf('running')).toBeLessThan(setupLifecycles.indexOf(exitCode === 0 ? 'completed' : 'failed'));
        expect(fixture.workflowDiagnostic()).toMatchObject({ custodyState: exitCode === 0 ? 'settled' : 'pending' });
        if (exitCode !== 0) expect(fixture.workflowDiagnostic().invocations).toContainEqual(expect.objectContaining({
          lifecycle: 'failed', reasonCode: 'machine_setup_setup_failed',
        }));
        expect(scriptCount).toBe(exitCode === 0 ? 3 : 2);
        const desired = await fixture.client.getMachineSetupDesiredSnapshot();
        expect(desired).toMatchObject({ status: 'ready', policy: {
          ...(exitCode === 0 ? {} : { sourceFacts: { direct: { pendingScripts: [1, 2] } } }),
        } });
        if (exitCode !== 0) {
          const storage = fixture.workflowStorage();
          if (!storage || !receipt.runId) throw new Error('Retained setup Run required for recovery');
          const failed = storage.rows().find(row => row.index.parentRecordId && row.index.lifecycle === 'failed');
          if (!failed) throw new Error('Failed setup child required for recovery');
          const runExecutor = fixture.publicExecutor;
          const get = await runExecutor.execute('workflow.run.invocations.get', {
            runId: receipt.runId, invocationId: failed.index.id,
          }, context);
          expect(get, JSON.stringify({ get, workflow: fixture.workflowDiagnostic() })).toMatchObject({ ok: true });
          if (!get.ok) throw new Error('Failed setup child is unreadable');
          const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(get.result);
          const retry = detail.invocation.recoveryAvailability?.retry;
          expect(retry).toMatchObject({ kind: 'available' });
          if (retry?.kind !== 'available') throw new Error('Failed setup child has no continuation');
          const recovered = await runExecutor.execute('workflow.run.invocations.retry', {
            runId: receipt.runId, expectedRevision: storage.run().revision, invocation: { recordId: failed.index.id },
            causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
          }, { ...context, actionRequestId: 'recover-reviewed-script' });
          expect(recovered).toMatchObject({ ok: true, result: { disposition: 'accepted' } });
          nativeTerminal.onLaunch = () => { scriptCount++; queueMicrotask(() => nativeTerminal.exit?.(0)); };
          await storage.execute({ operation: 'transition', runId: receipt.runId, parentAttempt: storage.run().attempt,
            expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
          await fixture.coordinateWorkflowClaim({ runId: receipt.runId, attempt: storage.run().attempt,
            expectedRevision: storage.run().revision, acceptedEnvelope: storage.acceptedEnvelope()!,
            accountCurrentness: projectAutomationAccountCurrentnessWitnessV1(fixture.accountEncryptionCurrentness)! });
          expect(fixture.workflowDiagnostic()).toMatchObject({ coordinateState: 'succeeded', custodyState: 'settled' });
          expect(storage.run().id).toBe(receipt.runId);
          expect(scriptCount).toBe(4); // First succeeded script is not replayed; only failed + remaining scripts run.
        }
      } finally {
        nativeTerminal.onLaunch = undefined;
        nativeTerminal.autoExit = true;
        nativeTerminal.exit?.(exitCode);
        const observation = fixture.context('machines.setup.apply');
        const operations = await fixture.operations.handlers.listV2({}, observation);
        await Promise.all(operations.items.map(operation => fixture.operations.handlers.getV2(
          { operationId: operation.operationId, waitForTerminal: true }, observation)));
      }
    }, undefined, undefined, 'plain');
  });

  it.skipIf(process.platform === 'win32').each(['update and reboot', 'update and refused reboot', 'Agent install'] as const)('settles the %s steps of a reviewed Run on the computer itself', async steps => {
    const installsAgent = steps === 'Agent install';
    const refused = steps === 'update and refused reboot';
    await exercisePublicPackagePlanApply('native-confirm', false, async fixture => {
      const machineId = fixture.machine.id;
      const home = dirname(fixture.statePath);
      const context: RpcActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: 'alice', serverIdentityId: 'srv_home', actionRequestId: 'reviewed-run',
        externalActionTarget: { kind: 'machine', machineId }, signal: new AbortController().signal };
      const restarts: string[] = [];
      if (installsAgent) {
        // The vendor's download is the boundary: this one puts the program where the real one would.
        await writeFile(join(home, 'bin', 'curl'), `#!/bin/sh
cat <<'INSTALL'
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho 1.0.0\\n' > "$HOME/.local/bin/claude"
chmod 755 "$HOME/.local/bin/claude"
INSTALL
`, { mode: 0o755 });
      } else {
        if (refused) fixture.liveWork.push({ category: 'session', state: 'active', ownerRef: 'session-1' });
        await writeFile(fixture.statePath, JSON.stringify({ installed: false, version: null, effects: [], rebootRequired: true }));
        packageOs.runNative = async command => {
          if (basename(command.executable) !== 'systemctl' || !command.args.includes('reboot')) return null;
          restarts.push(command.args.join(' '));
          return { code: 0, stdout: '', stderr: '' };
        };
      }
      const planned = await fixture.publicExecutor.execute('machines.setup.plan', { homeId: 'srv_home', machineId, mode: 'effects',
        ...(installsAgent ? { sources: [{ kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'claude' }] } }] }
          : { updates: { scope: 'all' } }) }, { ...context, actionRequestId: 'reviewed-run-plan' });
      if (!planned.ok) throw new Error(JSON.stringify(planned));
      const review = MachineSetupPlanResultV1Schema.parse(planned.result);
      const actionId = installsAgent ? 'machines.setup.apply' as const : 'machines.setup.updates.rollout' as const;
      const input = installsAgent ? MachineSetupApplyInputV1Schema.parse({ homeId: 'srv_home', machineId, targets: [{ homeId: 'srv_home', machineId,
          sources: review.sources, desiredRevision: review.desiredRevision, recipePlans: review.recipePlans, appChildren: review.appChildren }] })
        : { homeId: 'srv_home', machineId, failurePolicy: 'fail_stop', batches: [[{ homeId: 'srv_home', machineId, scope: 'all',
          plan: review.updates?.plan, reboot: { expectedInstallationId: fixture.installation.installationId } }]] };
      const applied = await fixture.publicExecutor.execute(actionId, input, withNativeConfirmation(actionId, input, context));
      expect(applied).toMatchObject({ ok: true });
      await fixture.waitForWorkflowCoordinator();
      expect(fixture.workflowDiagnostic()).toMatchObject(refused
        ? { coordinateState: 'interrupted', invocations: expect.arrayContaining([expect.objectContaining({ blockKind: 'action',
          lifecycle: 'failed', reasonCode: 'machine_restart_blocked' })]) }
        : { coordinateState: 'succeeded', custodyState: 'settled' });
      if (installsAgent) await access(join(home, '.local', 'bin', 'claude'));
      else {
        expect(await fixture.readInstalled()).toMatchObject({ version: '1.0', effects: ['apt-get'] });
        expect(restarts).toEqual(refused ? [] : ['--no-block reboot']);
      }
    }, installsAgent ? { pluginIds: ['happier.agent.claude'] } : undefined, undefined, 'plain');
  });
});
