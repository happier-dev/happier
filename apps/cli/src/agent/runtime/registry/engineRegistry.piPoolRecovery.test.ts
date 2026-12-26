import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { AgentSessionOpenRequest, AgentSessionRuntimeContext, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterAll, expect, it, vi } from 'vitest';

import { createPiAgentRuntime } from '../../../../../../packages/plugins/pi/src/agent/runtime/engine';
import { hostBoundaries } from '../../../../../../packages/plugins/pi/src/agent/runtime/nativeProcess.test-support';
import { PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES } from '../../../../../../packages/plugins/pi/src/agent/auth/services/qualifiedPurposes';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { createRecoveringAgentSessionRuntime } from '@/agent/runtime/bridges/executionRun/hostRuntime/recovery';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { createNativeAgentSessionInteractionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata, resolveEmptyLifecyclePromptPlan } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createDeferred } from '@/testkit/async/deferred';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveBackendEngineAdapterResolution } from './engineRegistry';
import { classifySelectedConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';

const { notify, outbox } = vi.hoisted(() => ({ notify: vi.fn(), outbox: { path: '' } }));
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonConnectedServiceRuntimeAuthFailure: notify,
}));
vi.mock('@/configuration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: Object.create(actual.configuration, {
    activeServerDir: { get: () => outbox.path || actual.configuration.activeServerDir },
  }) };
});

const openai = PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.find(row => row.purpose === 'openai-api-key')!;
const anthropic = PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.find(row => row.purpose === 'anthropic-api-key')!;
const serviceId = buildQualifiedPluginContributionKey(openai.service);
const otherServiceId = buildQualifiedPluginContributionKey(anthropic.service);
const providerSessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';

afterAll(() => pluginReloadController.shutdown());

it.each([
  { scope: 'session', status: 403, solo: false },
  { scope: 'session', status: 429, solo: false },
  { scope: 'session', status: 403, solo: true },
  { scope: 'session', status: 429, solo: true },
  { scope: 'run', status: 429, solo: false },
] as const)('recovers a Pi $scope after HTTP $status quota exhaustion (single account: $solo)', async ({ scope, status, solo }) => {
  const cwd = await mkdtemp(join(tmpdir(), 'happier-pi-pool-'));
  const signal = new AbortController().signal;
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  outbox.path = cwd;
  const sessionId = 'pi-pool-session';
  const runId = 'pi-pool-run';
  const groupId = 'openai-pool';
  const nowMs = () => 1_000;
  let pool: ConnectedServiceAuthGroupSwitchState = {
    serviceId, groupId, activeProfileId: 'primary', generation: 1,
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
    members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
    memberStatesByProfileId: new Map(),
  };
  const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
    leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
    nowMs, loadState: async () => pool,
    commitSwitch: async ({ toProfileId }) => (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 }),
    applyGeneration: async () => ({ ok: true, mode: 'restart_resume' }),
  });
  const revision = 'csr_abcdefghijklmnopqrstuv';
  const selection = { kind: 'group', serviceId, groupId, activeProfileId: 'primary', fallbackProfileId: 'backup',
    generation: 1, policy: null, credentialRevision: revision } as const;
  const singleSelection = { kind: 'profile', serviceId, profileId: 'primary', credentialRevision: revision } as const;
  const otherSelection = { ...selection, serviceId: otherServiceId, groupId: 'unrelated-pool' };
  const identity = { plugin: { id: 'happier.agent.pi', version: '0.0.0' }, agent: { id: 'pi' } };
  const runtime = await createPiAgentRuntime({ ...identity, signal });
  if (!runtime.sessions) throw new Error('Pi does not provide Session operations');
  const sessions = runtime.sessions;
  const configuration = { model: { value: 'openai/gpt-4.1-nano', updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 0 },
    permissionIntent: { value: 'read-only' as const, updatedAtMs: 0 }, options: {} };

  const request = { cwd, configuration, sessionId,
    launchEnvironment: { values: { PI_CODING_AGENT_DIR: cwd }, unset: [] } };
  const initialRequest = { ...request, kind: 'create' as const };
  const processes: ReturnType<typeof hostBoundaries>[] = [];

  // Pi's RPC process and credential store are the boundaries. The native runtime
  // prepares the login from its actual qualified model purpose on every open.
  async function open(openRequest: AgentSessionOpenRequest) {
    const process = hostBoundaries(signal, { sessionId: providerSessionId,
      sessionFile: join(cwd, 'native.jsonl'), messageCount: 1, model: { id: 'gpt-4.1-nano', provider: 'openai' } });
    const accounts = {
      ...process.context.services.connectedAccounts,
      async getBinding(purpose) {
        const row = [openai, anthropic].find(item => item.purpose === purpose);
        if (!row) return null;
        const accountId = row === openai ? pool.activeProfileId! : 'anthropic-profile';
        return { purpose, service: row.service, account: { service: row.service, accountId },
          target: { kind: 'account', displayName: accountId } };
      },
      async materialize(purpose) {
        const env: Record<string, string> = purpose === openai.purpose
          ? { OPENAI_API_KEY: `test-${pool.activeProfileId}` }
          : { ANTHROPIC_API_KEY: 'test-unrelated' };
        return { kind: 'environment', env };
      },
    } satisfies AgentSessionRuntimeContext['services']['connectedAccounts'];
    const context = { ...process.context, ...identity, services: { ...process.context.services, connectedAccounts: accounts } };
    const conversation = await sessions.open(openRequest, context);
    processes.push(process);
    return { conversation, process, context };
  }

  const prompt = (turnId: string, text: string): AgentSessionSendRequest => ({
    inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId },
  });
  async function exhaust(process: ReturnType<typeof hostBoundaries>) {
    await process.emit({ type: 'agent_start' });
    await process.emit({ type: 'message_end', message: { role: 'assistant', provider: 'openai', model: 'gpt-4.1-nano',
      stopReason: 'error', errorMessage: `${status} {"error":{"code":"insufficient_quota","message":"Your inference allowance is depleted."}}` } });
    await process.emit({ type: 'agent_end', willRetry: false });
  }
  async function answer(process: ReturnType<typeof hostBoundaries>) {
    await process.emit({ type: 'agent_start' });
    await process.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'backup answered' } });
    await process.emit({ type: 'agent_end', willRetry: false });
  }
  const promptRecords = (process: ReturnType<typeof hostBoundaries>) => process.write.mock.calls.flatMap(([value]) => (
    isJsonObject(value) && value.type === 'prompt' ? [value.message] : []
  ));
  const expectBackupLaunch = (process: ReturnType<typeof hostBoundaries>) => {
    const launch = process.spawn.mock.calls[0]![0].launch;
    expect(launch.env?.OPENAI_API_KEY).toBe('test-backup');
    const args = launch.args ?? [];
    const sessionArg = args.indexOf('--session');
    expect(args.slice(sessionArg, sessionArg + 2))
      .toEqual(['--session', providerSessionId]);
  };

  let dispose: (() => Promise<void>) | undefined;
  let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  try {
    const first = await open(initialRequest);
    dispose = () => Promise.resolve(first.conversation.dispose());
    expect(first.process.spawn.mock.calls[0]?.[0].launch.env?.OPENAI_API_KEY).toBe('test-primary');

    if (scope === 'run') {
      const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs, store: { read: () => null, write() {} },
        resume: async () => { throw new Error('Pool exhaustion must select the backup'); },
      });
      const run = createRecoveringAgentSessionRuntime({
        session: first.conversation, request: initialRequest, signal,
        openSession: async resume => (await open(resume)).conversation,
        async recover({ diagnostic, interruptedOriginId, signal: recoverySignal }) {
          const classification = classifySelectedConnectedServiceRuntimeFailure(diagnostic, [otherSelection, selection], [otherServiceId, serviceId]);
          if (!classification) return { status: 'failed' };
          const result = await recoverConnectedServiceRuntimeFailure({
            scope: { kind: 'run', runId }, selection, classification, switchCoordinator: coordinator,
            temporaryThrottleScheduler: scheduler, signal: recoverySignal, nowMs, isCurrent: () => !recoverySignal.aborted,
            continuation: { interruptedOriginId, recoveryKind: classification.kind,
              resumePromptMode: 'standard', customResumePrompt: null },
          });
          return result.status === 'continue' && result.rematerialize
            ? { status: 'continue', input: result.input, prepareResume: async () => request.launchEnvironment }
            : { status: 'failed' };
        },
      });
      const outcomes: Array<{ kind: string; turnId: string }> = [];
      const replies: string[] = [];
      const watch = run.watch(event => {
        if (event.kind === 'message-delta') replies.push(event.text);
        if (event.kind === 'turn-complete' || event.kind === 'turn-failed') outcomes.push(event);
      });
      dispose = async () => { watch.dispose(); scheduler.dispose(); await run.dispose(); };
      await expect(run.send(prompt('first', 'Start'))).resolves.toMatchObject({ status: 'admitted' });
      await exhaust(first.process);
      await expect.poll(() => processes[1] && promptRecords(processes[1])).toEqual(['Continue where you left off']);
      const backup = processes[1]!;
      expectBackupLaunch(backup);
      await answer(backup);
      await expect.poll(() => outcomes).toMatchObject([{ kind: 'turn-complete', turnId: 'first' }]);
      expect(replies).toEqual(['backup answered']);
    } else {
      fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.pi'] } });
      const engine = await resolveBackendEngineAdapterResolution('pi', { runtimeRegistry: fixture.registry });
      if (!engine) throw new Error('Pi is unavailable in the admitted catalog');
      const { catalogEntry } = engine.agent;
      const tracked = { trackingKey: legacyPidSessionTrackingKey(114), pid: 114, startedBy: 'daemon' as const, happySessionId: sessionId };
      // Observe the daemon's handoff to Pending at the transport boundary.
      const continueAfterRuntimeAuthSwitch = vi.fn();
      const enable = vi.fn(async () => { throw new Error('Hard exhaustion cannot arm the throttle scheduler'); });
      notify.mockImplementation(async ({ sessionId: id, classification }) => ({ ok: true,
        result: await handleConnectedServiceRuntimeAuthFailureForSession({
          getChildren: () => [tracked], sessionId: id, nowMs, switchCoordinator: coordinator, classification,
          continueAfterRuntimeAuthSwitch, temporaryThrottleRecovery: { enable },
          resolveRegisteredRuntimeAuthFailureSource: async () =>
            ({ serviceId, groupId: solo ? null : groupId, profileId: 'primary', generation: solo ? null : 1, credentialRevision: revision }),
        }),
      }));
      async function startSession(native: Awaited<ReturnType<typeof open>>, sendText: string, userMessageSeq: number) {
        const base = createLifecycleParams({ sessionId, policyAgentId: 'pi', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
        const metadata = { ...createMetadata(), path: cwd, happyHomeDir: cwd };
        base.session.getProjectKey = () => null;
        const operations = createNativeAgentSessionInteractionOperations({
          session: native.conversation, sessionId, cwd,
          context: native.context,
          capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
        });
        const transcript = vi.mocked(base.session.enqueueAgentMessageCommitted!);
        transcript.mockImplementation(async () => ({
          persisted: true, delivered: true, committedSequence: transcript.mock.calls.length,
        }));
        const ready = createDeferred<() => void>();
        const environment = { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([
          otherSelection, solo ? singleSelection : { ...selection, activeProfileId: pool.activeProfileId!, generation: pool.generation },
        ])! };
        const running = runInHostedSessionScope({ environment }, () => runSessionLoopLifecycle({
          ...base, agentCatalogEntry: catalogEntry, runtime: operations, hookRuntime: operations,
          runtimeDirectory: cwd, runtimeMetadata: metadata,
          resolveFreshSessionSystemPrompt: resolveEmptyLifecyclePromptPlan,
          deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
            const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
            ready.resolve(() => { handlers.requestTermination({ kind: 'killSession' }); });
            return handlers;
          } },
        }));
        void running.catch(error => ready.reject(error));
        const stop = await ready.promise;
        base.permissionModeState.messageQueue.push({ text: sendText,
          localId: `pi-input-${userMessageSeq}`, userMessageSeq }, { permissionMode: 'default' });
        return { transcript, mutations: vi.mocked(base.session.enqueueSessionTurnMutation!), async stop() { stop(); await running; await operations.resetOrDisposeRuntime(); } };
      }
      const active = await startSession(first, 'Start', 1);
      dispose = active.stop;
      await expect.poll(() => promptRecords(first.process)).toEqual(['Start']);
      await exhaust(first.process);
      await expect.poll(() => active.mutations.mock.calls.find(([mutation]) => mutation.action === 'fail')?.[0])
        .toMatchObject({ issue: { source: 'usage_limit' } });
      await expect.poll(() => notify.mock.calls.at(-1)?.[0]).toMatchObject({
        sessionId, classification: { kind: 'usage_limit', serviceId, groupId: solo ? null : groupId,
          ...(solo ? {} : { groupGeneration: 1 }), profileId: 'primary', quotaScope: 'account' },
      });
      if (solo) {
        await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
          result: { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } },
        });
        expect(enable).not.toHaveBeenCalled();
        expect(continueAfterRuntimeAuthSwitch).not.toHaveBeenCalled();
        expect(promptRecords(first.process)).toEqual(['Start']);
        expect(processes).toHaveLength(1);
        return;
      }
      await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
        result: { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'backup' } },
      });
      expect(continueAfterRuntimeAuthSwitch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        sessionId, switchReason: 'automatic_runtime_failure',
      }));
      await active.stop();
      dispose = undefined;
      // The daemon restart is the process boundary. It loads the same Pi conversation.
      const next = await open({ ...request, kind: 'resume', providerSessionId });
      expectBackupLaunch(next.process);
      const resumed = await startSession(next, 'Next message', 2);
      dispose = resumed.stop;
      await expect.poll(() => promptRecords(next.process)).toEqual(['Next message']);
      await answer(next.process);
      await expect.poll(() => resumed.transcript.mock.calls.some(([, row]) =>
        row.type === 'message' && row.message === 'backup answered')).toBe(true);
    }
    expect(processes).toHaveLength(2);
    expect(promptRecords(first.process)).toEqual(['Start']);
    expect(pool.activeProfileId).toBe('backup');
  } finally {
    await dispose?.();
    await fixture?.dispose();
    notify.mockReset();
    outbox.path = '';
    restoreHttp();
    await rm(cwd, { force: true, recursive: true });
  }
});
