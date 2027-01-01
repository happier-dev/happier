import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createPreparedSessionStart } from '@/testkit/preparedSessionStart';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import axios, { AxiosHeaders } from 'axios';
import tweetnacl from 'tweetnacl';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getActionSpec, listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { isProjectFiniteActionIdV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentDomainIdInUseFailureV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainFailureV1';
import { createDeploymentEnvironmentOwnerDeployRefusalV1, deploymentDomainIdInUseV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import type { PtyExitEvent, PtyProcess } from '@/terminal/pty/provider';
import { executeProjectFiniteProcess } from '@/workspaces/projectSetup/projectSetupExecution';
import { authorizeResolvedProjectExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';

import { createDeferred } from '@/testkit/async/deferred';
import { createHostActionOperationRuntime } from './createHostActionOperationRuntime';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { ManagedNativeOperationSettlement } from '@/machines/managed/managedIntentReconciler';
import { ManagedResourceV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { registerActionOperationRpcHandlers } from './actionOperationRpcHandlers';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2, ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { normalizeSessionCreateSpawnRequest } from '@/cli/commands/session/create/normalizeSessionCreateSpawnRequest';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createCurrentSessionProjectionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { computeDaemonSpawnRequestKey, createSpawnRequestCoalescer } from '@/daemon/spawn/spawnRequestCoalescer';
import { readDeploymentEnvironmentOperationRequestIdV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentChildRpcV1Schema, DeploymentDeployInputV1Schema, projectDeploymentChildRoutingV1, type DeploymentTeardownInputV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentBackupRunResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { createDeploymentChildExecutionProofV1, computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionSpawnNewActionResultV1Schema as preObservationSpawnResult } from '../../../../../packages/protocol/src/sessions/creation/testFixtures/sessionSpawnResultBeforeCommitObservation';
import { ActionOperationGetV1ResponseSchema as predecessorOperationGet } from './testFixtures/predecessorActionOperationV1';
import { prepareProjectOpenReceiptPersistence } from './projectOpenReceiptPersistence';
import { readSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { SessionCopySourcePermit } from '@/daemon/sessionEncryption/requesterAccountActionContext';

// Looking for an installed Agent CLI is an operating-system boundary. An unregistered probe leaves the launch to decide.
const codexProbeNotRegistered = async () => ({ items: [],
  unavailable: [{ agentId: 'codex', reason: 'probe_failed' as const, errorCode: 'unknown-capability' }] });

describe('finite host operation custody', () => {
  it('replays a cancelled Session copy after restart without opening the source again', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'session-copy-receipt-'));
    const layout = { directory: join(directory, 'receipts'), keyPath: join(directory, 'key'),
      accountId: 'guest', machineId: 'source' };
    const startRuntime = async () => createHostActionOperationRuntime({
      serverId: 'home', machineId: 'source', resolveAccountId: async () => 'guest',
      projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence(layout),
    });
    try {
      const target = { serverId: 'home', machineId: 'receiver' };
      const sourcePath = join(directory, 'source.txt');
      const scope = readSessionStartCopySourceV1({
        executionTarget: target, directory: { kind: 'managed' }, creationKey: 'copy-created',
        agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent', localId: 'coding' } },
        sessionPlacement: { kind: 'machine', target, projectFiles: { kind: 'copy_once' },
          projectFilesSource: { target: { serverId: 'home', machineId: 'source' }, directory: sourcePath } },
      }, 'copy-request');
      if (!scope) throw new Error('Expected the signed source scope');
      const receivingInstallation = { machineId: 'receiver', installationId: 'destination-installation',
        installationMlDsa65PublicKey: 'destination-verifier', installationXWingPublicKey: 'destination-seal' };
      const { binding } = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed', binding: {
        machineId: receivingInstallation.machineId, installationId: receivingInstallation.installationId,
        target: { kind: 'machine', machineId: 'receiver' }, serverIdentityId: 'home',
        accountId: 'guest', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: 'copy-request',
        requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, admittedMachineRole: 'use',
      } });
      // The protocol tests cover opening the seal. The operation owner consumes the resulting permit.
      const permit = {
        accountId: 'guest', requestId: 'copy-request', scope, receivingInstallation,
        provenRequest: { request: { kind: 'session_start_copy_source', binding, scope, receivingInstallation } },
      } satisfies SessionCopySourcePermit;
      const abort = new AbortController();
      const entered = createDeferred<void>();
      let reads = 0;
      const execute = async (signal: AbortSignal) => {
        reads++;
        await readFile(sourcePath);
        const cancelled = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        entered.resolve();
        await cancelled;
        return { kind: 'refused' as const, code: 'cancelled' };
      };
      await writeFile(sourcePath, 'first version');
      const runtime = await startRuntime();
      const copy = { permit, targetPath: join(directory, 'target'), signal: abort.signal, execute };
      const pending = runtime.observeSessionCopySource(copy);
      // A failure before admission must finish the test instead of waiting for a source read.
      await Promise.race([entered.promise, pending]);
      abort.abort();
      expect(await pending).toMatchObject({ kind: 'refused', code: 'cancelled' });
      await writeFile(sourcePath, 'second version');
      const restarted = await startRuntime();
      expect(await restarted.observeSessionCopySource({
        ...copy, signal: new AbortController().signal,
        execute: async () => { reads++; return { kind: 'materialized' }; },
      })).toMatchObject({ kind: 'refused', code: 'cancelled' });
      expect(reads).toBe(1);

      // The computer stopped while it was reading: nobody knows what arrived, so the repeat doesn't say refused.
      const halfway = createDeferred<void>();
      const half = { ...copy, permit: { ...permit, requestId: 'copy-half' }, signal: new AbortController().signal };
      void restarted.observeSessionCopySource({ ...half,
        execute: async () => { reads++; halfway.resolve(); return await new Promise(() => {}); } });
      await halfway.promise;
      expect(await (await startRuntime()).observeSessionCopySource({ ...half,
        execute: async () => { reads++; return { kind: 'materialized' }; } })).toMatchObject({ kind: 'outcomeUnknown' });
      expect(reads).toBe(2);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it.each(['agent', 'mcp'] as const)('returns the typed Spawn settlement to the %s caller', async surface => {
    const runtime = createHostActionOperationRuntime({
      serverId: 'home', machineId: 'guest', resolveAccountId: async () => 'requester',
    });
    const target = { serverId: 'home', machineId: 'guest' };
    const context = { surface, serverId: 'home', runtimeAccountId: 'requester' };
    const created: ActionExecuteResult = {
      ok: true, result: { type: 'success', disposition: 'created', sessionId: 'new-child',
        executionTarget: target, organizationPlacement: { sectionId: null, tagIds: [] },
        initialInput: { status: 'notRequested' } },
    };
    const refused: ActionExecuteResult = {
      ok: false, errorCode: 'spawn_failed', error: 'spawn_failed',
      failureCause: { phase: 'session.launch.authentication', errorClass: 'Error',
        errorCode: 'agent_signed_out', httpStatus: null },
    };
    for (const [creationKey, settlement] of [['created', created], ['refused', refused]] as const) {
      const input = {
        creationKey, executionTarget: target, directory: { kind: 'path', path: '/workspace' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent', localId: 'coding' } },
      };
      expect(await runtime.runActionOperation({ actionId: 'session.spawn_new', input,
        context: { ...context, actionRequestId: creationKey }, execute: async () => settlement })).toEqual(settlement);
    }
  });

  it('retains the admitted Project Source through in-flight listing and the full Open result after navigation', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home',
      resolveAccountId: async () => 'account', generateOperationId: () => 'source-open' });
    const input = OpenProjectInputV1Schema.parse({ serverId: 'home', machineId: 'machine',
      source: { kind: 'source', id: 'source', revision: 1, selector: {
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'team/repo', cloneUrl: 'https://github.com/team/repo.git' }, protocol: 'https' } },
      materialization: { kind: 'attach' } });
    let finish!: () => void;
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const effect = new Promise<void>(resolve => { finish = resolve; });
    const opened = { kind: 'opened', setup: 'prepared', directory: '/repo', workspace: {
      serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/repo' } };
    // The native Open effect is the boundary; the real finite owner retains and projects it.
    const execution = runtime.observeExecution({ actionId: 'projects.open', input,
      execute: async () => { started(); await effect; return { ok: true, result: opened }; } });
    await running;
    expect((await runtime.handlers.listV2({})).items).toContainEqual(expect.objectContaining({
      state: 'running', scope: { accountId: 'account', machineId: 'machine' },
      domainRef: { kind: 'projectOpen', sourceId: 'source' } }));
    finish();
    await execution;
    const listed = (await runtime.handlers.listV2({})).items;
    expect(listed).toContainEqual(expect.objectContaining({ state: 'succeeded', domainRef: { kind: 'projectOpen', sourceId: 'source' } }));
    expect(listed[0]?.result).toBeUndefined();
    expect(await runtime.handlers.getV2({ operationId: 'source-open' })).toMatchObject({ kind: 'found', operation: { result: opened } });
  });

  it.each(['agent', 'mcp'] as const)('answers an %s that opens a page once the page is open, also when the Browser is installed first', async surface => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home',
      resolveAccountId: async () => 'account', generateOperationId: () => 'open-page' });
    const opened = { ok: true as const, result: { v: 1, commandId: 'open', status: 'dispatched' } };
    // Installing and opening the Browser is the external effect; admission and result observation stay real.
    const result = await runtime.runActionOperation({ actionId: 'browser.view.open',
      input: { kind: 'openView', commandId: 'open', browserSessionId: 'session', viewId: 'page', platform: 'web', engineOverride: 'managed',
        target: { kind: 'externalUrl', targetId: 'app', url: 'http://localhost:5173/' } },
      context: { surface, actionRequestId: 'open-page' },
      execute: async context => {
        context.operationAcceptance?.accept({ v: 1, status: 'in_progress' });
        await new Promise(resolve => setImmediate(resolve));
        return opened;
      } });
    expect(result).toEqual(opened);
  });

  it('preserves a Workflow deployment result instead of substituting setup admission', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home',
      resolveAccountId: async () => 'account', generateOperationId: () => 'workflow-deploy' });
    const terminal = { ok: true as const, result: { ok: true, deploymentId: 'deployment', state: 'succeeded' } };
    // The deployment adapter is the external effect; admission and result observation stay real.
    const result = await runtime.runActionOperation({ actionId: 'deployments.deploy',
      input: { serverId: 'home', environmentId: 'environment', sha: 'a'.repeat(40), requestKey: 'workflow-deploy' },
      context: { surface: 'agent', actionRequestId: 'workflow-deploy', actionCaller: { kind: 'workflowRun', runId: 'run',
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } } },
      execute: async () => terminal });
    expect(result).toEqual(terminal);
  });

  it.each(['signed', 'workflow', 'unadmitted'] as const)(
    'retains only admitted Workflow cause independently of the approving person (%s)', async origin => {
      const runtime = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home',
        resolveAccountId: async () => 'account', generateOperationId: () => 'workflow-cause' });
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root',
        binding: { accountId: 'account', custodianAccountId: 'account', principalId: 'principal', credentialId: 'credential',
          grant: API_TOKEN_FULL_GRANT_V1, accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine',
          installationId: 'installation', actionId: 'deployments.deploy', requestId: 'workflow-request',
          target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
          workflowActionOrigin: { runId: 'admitted-run', requestId: 'workflow-request' } } });
      await runtime.runActionOperation({ actionId: 'deployments.deploy', input: {
        serverId: 'home', environmentId: 'environment', sha: 'a'.repeat(40), requestKey: 'workflow-cause',
        ...(origin === 'unadmitted' ? { originRunId: 'authored-claim' } : {}) },
        context: { surface: 'agent', actionRequestId: 'workflow-request',
          presentUserApproval: { actionId: 'deployments.deploy', requestId: 'workflow-request', inputDigest: 'digest',
            decidingAccountId: 'approver', decidedAtMs: 100 },
          ...(origin === 'signed' ? { externalActionExecutionAuthorization: authorization } : {
            actionCaller: { kind: 'workflowRun', runId: 'admitted-run',
              authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } },
            ...(origin === 'workflow' ? { executionRunWorkflowRunId: 'admitted-run' } : {}),
          }) },
        execute: async () => ({ ok: true, result: { ok: true, deploymentId: 'deployment', state: 'succeeded' } }) });
      const read = await runtime.handlers.getV2({ operationId: 'workflow-cause' });
      if (read.kind !== 'found') throw new Error('Expected accepted operation');
      if (origin === 'unadmitted') expect(read.operation).not.toHaveProperty('originRunId');
      else expect(read.operation).toHaveProperty('originRunId', 'admitted-run');
      const legacy = await runtime.handlers.get({ operationId: 'workflow-cause' });
      if (legacy.kind !== 'found') throw new Error('Expected legacy operation');
      expect(legacy.operation).not.toHaveProperty('originRunId');
    });

  it('keeps an unconfirmed restore snapshot on the same receipt through exact replay and reviewed skip', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home',
      resolveAccountId: async () => 'account', generateOperationId: () => 'held-restore' });
    const snapshot = { kind: 'unknown' as const, code: 'provider_outcome_unknown' };
    const input = { mode: 'confirm' as const, serverId: 'home', environmentId: 'environment', machineId: 'machine',
      installationId: 'installation', targetLinkId: 'link', deploymentId: 'capture', expectedRevision: 1,
      source: { kind: 'repository' as const, snapshotId: 'b'.repeat(64) }, prepareOperationId: 'prepared', snapshot: true };
    const context = { surface: 'agent' as const, actionCaller: { kind: 'host' as const }, serverId: 'home',
      runtimeAccountId: 'account', actionRequestId: 'restore-request' };
    let effects = 0;
    const held = { ok: false as const, errorCode: 'restore_snapshot_not_confirmed', error: 'restore_snapshot_not_confirmed',
      details: { steps: [], snapshot } };
    // This owner test substitutes the external effect result; receipt admission and continuation remain real.
    const first = { actionId: 'deployments.backups.restore' as const, input, context,
      execute: async (effectContext: Parameters<Parameters<typeof runtime.runActionOperation>[0]['execute']>[0]) => {
        effects++;
        effectContext.operationOwnerUpdate!.update({ domainRef: { kind: 'deployment', serverId: 'home',
          environmentId: 'environment', deploymentId: 'capture' },
          observation: { kind: 'review_required', code: 'restore_snapshot_not_confirmed', snapshot } });
        return held;
      } };
    expect(await runtime.runActionOperation(first)).toMatchObject({ ok: true,
      result: { status: 'accepted', operationId: 'held-restore' } });
    await runtime.runner.waitForTerminal({ accountId: 'account', machineId: 'machine' }, 'held-restore');
    expect(await runtime.runActionOperation(first)).toEqual(held);
    expect(effects).toBe(1);
    const continued = { ...first, input: { ...input, snapshot: false }, execute: async (
      effectContext: Parameters<Parameters<typeof runtime.runActionOperation>[0]['execute']>[0]) => {
      effects++;
      expect(effectContext.operationAcceptance).toMatchObject({ operationId: 'held-restore', previousRestoreSnapshot: snapshot });
      return { ok: true as const, result: { kind: 'restored', verified: true, nextAction: 'none', evidence: { snapshot } } };
    } };
    expect(await runtime.runActionOperation({ ...continued, input: { ...continued.input, expectedRevision: 2 } }))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(await runtime.runActionOperation(continued)).toMatchObject({ ok: true,
      result: { status: 'accepted', operationId: 'held-restore' } });
    expect(await runtime.runner.waitForTerminal({ accountId: 'account', machineId: 'machine' }, 'held-restore'))
      .toMatchObject({ state: 'succeeded', result: { evidence: { snapshot } } });
    expect(await runtime.runActionOperation(continued)).toMatchObject({ ok: true, result: { evidence: { snapshot } } });
    expect(effects).toBe(2);
    expect(await runtime.handlers.getV2({ operationId: 'held-restore' })).toMatchObject({ kind: 'found',
      operation: { state: 'succeeded', result: { evidence: { snapshot } } } });
  });

  it.each(['immediate', 'deferred', 'cancelled'] as const)('retains only public contributed refusal facts after %s settlement', async settlement => {
    const { PluginError } = await import('@happier-dev/plugin-sdk');
    const { contributedActionFailureResult, projectStructuredMessageActionFailure } = await import('@/plugins/runtime/invocation/actions/contributedActionFailure');
    const { DaemonPluginStructuredMessageActionExecuteResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const error = new PluginError({ code: settlement === 'cancelled' ? 'cancelled' : 'channels_connection_required',
      message: 'Set up Channels first', retryable: false,
      details: { itemId: 'review-7' },
      failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null },
      // Author details are public contract data. Host diagnostic detail is excluded from finite receipts.
      diagnostics: [{ code: 'host_private_diagnostic', severity: 'error', details: { privateProviderFact: 'must-not-cross' } }],
      remediation: { kind: 'openSettings', path: '/settings/plugins/happier.channels/connections' } },
      { cause: new Error('private-native-cause') });
    const failure = { ok: false as const, errorCode: error.code, error: error.message,
      retryable: error.retryable, data: error.data };
    const direct = projectStructuredMessageActionFailure(failure);
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'account',
      generateOperationId: () => 'contributed-refusal' });
    let release!: () => void;
    const boundary = new Promise<void>(resolve => { release = resolve; });
    const request = { actionId: 'acme.review/prepare', title: 'Prepare review', requestId: 'source-request', input: {},
      operation: { version: 1 as const, visibility: 'activity' as const, progress: 'indeterminate' as const,
        presentation: { onStart: 'activity' as const } },
      failureResult: contributedActionFailureResult,
      execute: async (context: Parameters<Parameters<typeof runtime.observePluginExecution>[0]['execute']>[0]) => {
        if (settlement !== 'immediate') {
          context.operationAcceptance?.accept({ kind: 'approval_request_created', artifactId: 'native-approval', actionId: 'workspace.materialize' });
          await boundary;
        }
        return failure;
      } };
    try {
      const result = await runtime.observePluginExecution(request);
      if (settlement !== 'immediate') {
        expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        release();
      } else {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(projectStructuredMessageActionFailure(result)).toEqual(direct);
      }
      const receipt = await runtime.handlers.getV2({ operationId: 'contributed-refusal', waitForTerminal: true });
      expect(receipt.kind).toBe('found');
      if (receipt.kind !== 'found') throw new Error('Expected contributed operation');
      expect(receipt.operation.state).toBe(settlement === 'cancelled' ? 'cancelled' : 'failed');
      if (settlement === 'cancelled') expect(receipt.operation).not.toHaveProperty('result');
      else {
        expect(DaemonPluginStructuredMessageActionExecuteResponseSchema.parse(receipt.operation.result)).toEqual(direct);
        const replay = await runtime.observePluginExecution(request);
        expect(replay.ok).toBe(false);
        if (!replay.ok) expect(projectStructuredMessageActionFailure(replay)).toEqual(direct);
      }
      expect(direct).toMatchObject({ retryable: false, details: error.details,
        failureCause: error.data.failureCause, remediation: error.remediation });
      expect(JSON.stringify(receipt.operation)).not.toContain('private-native-cause');
      expect(JSON.stringify(receipt.operation)).not.toContain('must-not-cross');
    } finally { release(); }
  });

  it.each(['deployments.backups.run', 'deployments.backups.verify', 'deployments.backups.prune',
    'deployments.backups.restore'] as const)('stops a running %s through its own operation', async actionId => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine',
      resolveAccountId: async () => 'account', generateOperationId: () => 'backup-stop' });
    const input = { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId: 'installation',
      targetLinkId: 'link', deploymentId: 'capture', expectedRevision: 1, configRevision: 1 };
    const stopped = { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
    const running = runtime.runActionOperation({ actionId, input, context: { surface: 'ui' as const,
      actionCaller: { kind: 'host' as const }, serverId: 'home', runtimeAccountId: 'account', actionRequestId: 'backup-press' },
      execute: ({ signal }) => new Promise(resolve => {
        signal!.addEventListener('abort', () => resolve(stopped), { once: true });
      }) });
    await vi.waitFor(async () => expect(await runtime.handlers.getV2({ operationId: 'backup-stop' })).toMatchObject({ kind: 'found',
      operation: { state: 'running', requestId: 'backup-press', cancellation: 'supported' } }));
    expect(await runtime.handlers.cancel({ operationId: 'backup-stop' })).toEqual({ kind: 'requested' });
    await running;
    expect(await runtime.runner.waitForTerminal({ accountId: 'account', machineId: 'machine' }, 'backup-stop'))
      .toMatchObject({ state: 'cancelled' });
  });

  it.each([
    { actionId: 'deployments.backups.restore' as const, errorCode: 'backup_failed', facts: { steps: [
      { id: 'safety', status: 'completed' }, { id: 'restore', status: 'failed' },
    ] } },
    { actionId: 'deployments.backups.prune' as const, errorCode: 'backup_failed', facts: { step: 'prune', code: 'backup_failed',
      removedSnapshotIds: ['a'.repeat(64)], uncertainSnapshotIds: [] } },
    { actionId: 'deployments.backups.prune' as const, errorCode: 'backup_failed', facts: { step: 'forget', code: 'backup_failed',
      removedSnapshotIds: [], uncertainSnapshotIds: ['b'.repeat(64)] } },
    { actionId: 'deployments.backups.prune' as const, errorCode: 'cancelled', facts: { step: 'prune', code: 'cancelled',
      removedSnapshotIds: ['c'.repeat(64)], uncertainSnapshotIds: [] } },
    { actionId: 'deployments.backups.restore' as const, errorCode: 'cancelled', facts: { steps: [
      { id: 'safety', status: 'completed' }, { id: 'restore', status: 'failed' },
    ] } },
  ])('retains safe $actionId failure evidence through receipt reads and request replay ($errorCode)', async ({ actionId, errorCode, facts }) => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine',
      resolveAccountId: async () => 'account', generateOperationId: () => 'backup-failure' });
    const target = { serverId: 'home', environmentId: 'environment', machineId: 'machine',
      installationId: 'installation', targetLinkId: 'link', deploymentId: 'capture', expectedRevision: 1 };
    const input = actionId === 'deployments.backups.restore'
      ? { ...target, mode: 'prepare', restoreBackupId: 'backup' }
      : { ...target, configRevision: 1, retention: { kind: 'keepEverything' } };
    let executions = 0;
    const request = { actionId, input, context: { surface: 'agent' as const,
      actionCaller: { kind: 'host' as const }, serverId: 'home', runtimeAccountId: 'account', actionRequestId: 'backup-failure' },
      execute: async () => {
        executions++;
        return { ok: false as const, errorCode, error: errorCode,
          details: { ...facts, credential: 'private-native-diagnostic' } };
      } };
    expect(await runtime.runActionOperation(request)).toMatchObject({ ok: true,
      result: { status: 'accepted', operationId: 'backup-failure' } });
    await runtime.runner.waitForTerminal({ accountId: 'account', machineId: 'machine' }, 'backup-failure');
    const receipt = await runtime.handlers.getV2({ operationId: 'backup-failure' });
    expect(receipt).toMatchObject({ kind: 'found', operation: { state: errorCode === 'cancelled' ? 'cancelled' : 'failed', result: facts } });
    if (receipt.kind === 'found') expect(receipt.operation.result).toEqual(facts);
    expect(await runtime.runActionOperation(request)).toEqual({ ok: false, errorCode, error: errorCode, details: facts });
    expect(executions).toBe(1);
  });

  it('rejoins a failed Deploy with the exact Receipt and typed failure from the executor', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', serverId: 'home',
      resolveAccountId: async () => 'owner', generateOperationId: () => 'deploy-operation' });
    const actionId = 'deployments.deploy' as const;
    const input = { serverId: 'home', environmentId: 'environment', targetLinkId: 'runtime', requestKey: 'deploy' };
    const details = { serverId: input.serverId, environmentId: input.environmentId, targetLinkId: input.targetLinkId,
      deploymentId: 'failed-receipt', failure: { code: 'native_failed', phase: 'activate' } };
    const execute = vi.fn(async () => ({ ok: false as const, errorCode: 'native_failed', error: 'native_failed', details }));
    const request = { actionId, input, execute };
    await runtime.observeExecution(request);
    const retained = await runtime.handlers.getV2({ operationId: 'deploy-operation', waitForTerminal: true });
    expect(retained).toMatchObject({ kind: 'found', operation: { state: 'failed', error: { details } } });
    expect(await runtime.observeExecution(request)).toMatchObject({ ok: false, errorCode: 'native_failed', details });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('keeps Home’s Domain ID conflict in the immediate and retained Action results', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', serverId: 'home',
      resolveAccountId: async () => 'owner', generateOperationId: () => 'duplicate-domain-operation' });
    const { reason, requiredFact, remedy } = deploymentDomainIdInUseV1;
    const address = { environmentId: 'submitted-environment', domainId: 'reused-domain' };
    const homeRefusal = DeploymentDomainIdInUseFailureV1Schema.parse({
      ok: false, errorCode: 'deployment_conflict', error: remedy, effectAttempted: false,
      details: { ...address, reason, requiredFact },
    });
    const request = { actionId: 'deployments.domains.add' as const,
      input: { serverId: 'home', ...address, targetLinkId: 'link',
        expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'duplicate-domain',
        contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 },
      execute: async () => homeRefusal };
    const expected = { ...homeRefusal, details: { ...address, reason, requiredFact, remedy } };
    expect(await runtime.observeExecution(request)).toEqual(expected);
    const retained = await runtime.handlers.getV2({ operationId: 'duplicate-domain-operation', waitForTerminal: true });
    expect(retained).toMatchObject({ kind: 'found', operation: { state: 'failed', error: {
      errorCode: expected.errorCode, error: expected.error, effectAttempted: false, details: expected.details,
    } } });
    expect(await runtime.observeExecution(request)).toEqual(expected);
  });

  it.each([
    ['deployments.domains.add', { domainId: 'domain', targetLinkId: 'link', expectedRevision: 1, expectedTargetLinkRevision: 1,
      requestKey: 'change-domain', contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 }],
    ['deployments.domains.verify', { domainId: 'domain', expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'change-domain' }],
    ['deployments.domains.remove', { domainId: 'domain', expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'change-domain' }],
  ] as const)('keeps the ask for the Environment owner in the immediate and any retained result of %s', async (actionId, input) => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', serverId: 'home',
      resolveAccountId: async () => 'owner', generateOperationId: () => 'locked-domain' });
    const refusal = createDeploymentEnvironmentOwnerDeployRefusalV1();
    const { errorCode, details } = refusal;
    const result = await runtime.observeExecution({ actionId, input: { serverId: 'home', environmentId: 'environment', ...input },
      execute: async () => refusal });
    expect(result).toMatchObject({ ok: false, errorCode, effectAttempted: false, details });
    // Verify settles without a retained operation; its answer is the immediate result alone.
    if (actionId !== 'deployments.domains.verify') expect(await runtime.handlers.getV2({ operationId: 'locked-domain', waitForTerminal: true }))
      .toMatchObject({ kind: 'found', operation: { state: 'failed', error: { errorCode, details } } });
  });

  it('keeps the partial Domain removal remedy in the immediate and retained Action results', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', serverId: 'home',
      resolveAccountId: async () => 'owner', generateOperationId: () => 'partial-domain-removal' });
    const address = { environmentId: 'environment', domainId: 'domain' };
    const details = { ...address, domainHostname: 'app.example.test', step: 'removeDomain', partial: true,
      requiredFact: 'sharedTunnelOrigin', remedy: 'Restore the Tunnel connector before removing this Domain.' };
    const refusal = { ok: false as const, errorCode: 'required_fact_unavailable',
      error: 'required_fact_unavailable', details };
    const result = await runtime.observeExecution({ actionId: 'deployments.domains.remove',
      input: { serverId: 'home', ...address, expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'remove-domain' },
      execute: async () => refusal });
    expect(result).toEqual(refusal);
    const retained = await runtime.handlers.getV2({ operationId: 'partial-domain-removal', waitForTerminal: true });
    expect(retained).toMatchObject({ kind: 'found', operation: { state: 'failed', error: { details } } });
  });

  it('retains native recovery for an unclassified Domain result through operation settlement', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', serverId: 'home',
      resolveAccountId: async () => 'owner', generateOperationId: () => 'domain-result' });
    const result = await runtime.observeExecution({ actionId: 'deployments.domains.remove',
      input: { serverId: 'home', environmentId: 'environment', domainId: 'domain',
        expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'remove-domain' },
      execute: async () => ({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' }) });
    expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown', details: {
      environmentId: 'environment', domainId: 'domain', requiredFact: 'nativeExecutionResult', remedy: expect.stringMatching(/\S/) } });
    const operation = await runtime.handlers.getV2({ operationId: 'domain-result' });
    expect(operation).toMatchObject({ kind: 'found', operation: { state: 'failed', error: {
      errorCode: 'outcome_unknown', details: { requiredFact: 'nativeExecutionResult', remedy: expect.stringMatching(/\S/) } } } });
  });

  it.each([
    { operationMachine: 'controller', refusingMachine: 'fleet-edge', code: 'machine_admin_access_required', nativeCode: 'mode_none' },
    { operationMachine: 'single-origin', refusingMachine: 'single-origin', code: 'admin_access_unavailable', nativeCode: 'admin_access_unavailable' },
  ])('retains the exact Domain administrator refusal on $refusingMachine in the live and retained operation',
    async ({ operationMachine, refusingMachine, code, nativeCode }) => {
    const runtime = createHostActionOperationRuntime({ machineId: operationMachine, serverId: 'home',
      resolveAccountId: async () => 'owner', generateOperationId: () => 'domain-result' });
    const failureCause = { phase: 'deployment.domain.native_execution', errorClass: 'UnknownThrownValue', errorCode: nativeCode, httpStatus: null } as const;
    const result = await runtime.observeExecution({ actionId: 'deployments.domains.add',
      input: { serverId: 'home', environmentId: 'environment', domainId: 'domain', targetLinkId: 'link',
        expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'add-domain',
        contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 },
      execute: async () => ({ ok: false, errorCode: code, error: code, failureCause,
        details: { environmentId: 'environment', domainId: 'domain', step: 'native_execution',
          machineId: refusingMachine, requiredFact: 'nativeExecutionResult' } }) });
    const error = { errorCode: code, failureCause, details: {
      environmentId: 'environment', domainId: 'domain', machineId: refusingMachine, requiredFact: 'nativeExecutionResult',
      operation: { serverId: 'home', machineId: operationMachine, operationId: 'domain-result' },
    } };
    expect(result).toMatchObject({ ok: false, ...error });
    const operation = await runtime.handlers.getV2({ operationId: 'domain-result' });
    expect(operation).toMatchObject({ kind: 'found', operation: { state: 'failed', error } });
  });

  it.each([true, undefined] as const)('replays Deploy failure after preparation when no effect was not confirmed (%s)', async effectAttempted => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', serverId: 'home', resolveAccountId: async () => 'owner' });
    const semanticInput = { serverId: 'home', environmentId: 'environment', targetLinkId: 'target', requestKey: 'retry-deploy' };
    const input = { ...semanticInput, expectedRevision: 2,
      expectedTargetLinkRevision: 1, contentArtifactId: 'first-candidate', contentHeaderVersion: 3, contentBodyVersion: 3 };
    const first = await runtime.runActionOperation({ actionId: 'deployments.deploy', input, semanticInput,
      context: { actionRequestId: 'first-request' },
      execute: async () => ({ ok: false, errorCode: 'database_transaction_conflict_exhausted',
        error: 'database_transaction_conflict_exhausted', ...(effectAttempted === undefined ? {} : { effectAttempted }) }) });
    expect(first).toMatchObject({ ok: false, errorCode: 'database_transaction_conflict_exhausted' });
    const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
    expect(await runtime.runActionOperation({ actionId: 'deployments.deploy', semanticInput,
      input: { ...input, contentArtifactId: 'regenerated-candidate', expectedRevision: 3 },
      context: { actionRequestId: 'second-request' }, execute })).toEqual(first);
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejoins teardown when signed receipt head versions advance, preserving intent conflicts', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner' });
    const input = { serverId: 'home', environmentId: 'environment', targetLinkId: 'target',
      expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'cleanup', reason: 'manual',
      contentArtifactId: 'receipt', contentHeaderVersion: 1, contentBodyVersion: 1 };
    let effects = 0;
    const invoke = (value = input) => runtime.runActionOperation({ actionId: 'deployments.teardown', input: value,
      context: { actionRequestId: crypto.randomUUID() }, execute: async () => {
        effects++;
        return { ok: true, result: { ok: true, state: 'succeeded' } };
      } });
    expect(await invoke()).toMatchObject({ ok: true });
    const requestId = readDeploymentEnvironmentOperationRequestIdV1(input)!;
    const retained = await runtime.handlers.listV2({ requestIdentity: { actionId: 'deployments.teardown', requestId } });
    expect(retained.items).toMatchObject([{ actionId: 'deployments.teardown', requestId, state: 'succeeded' }]);
    expect(await runtime.handlers.getV2({ operationId: retained.items[0]!.operationId, waitForTerminal: true }))
      .toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
    expect(await invoke({ ...input, contentHeaderVersion: 8, contentBodyVersion: 8 })).toMatchObject({ ok: true });
    expect(effects).toBe(1);
    expect(await invoke({ ...input, contentArtifactId: 'another-receipt' }))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(await invoke({ ...input, reason: 'previewClosed' }))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
  });

  it('bypasses host operation tracking for teardown preview so a reviewed teardown can reuse the same requestKey', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner' });
    const base = { serverId: 'home', environmentId: 'environment', requestKey: 'cleanup', reason: 'manual' as const };
    let executions = 0;
    const invoke = (value: Record<string, unknown>) => runtime.runActionOperation({
      actionId: 'deployments.teardown',
      input: value,
      context: { actionRequestId: crypto.randomUUID() },
      execute: async () => {
        executions++;
        return { ok: true, result: { ok: true, state: 'succeeded' } };
      },
    });
    expect(await invoke({ ...base, mode: 'preview' })).toMatchObject({ ok: true });
    expect(executions).toBe(1);
    expect((await runtime.handlers.listV2({})).items).toHaveLength(0);

    const applyInput = {
      ...base,
      volumes: [{ machineId: 'target-machine', name: 'app_data', disposition: 'delete', confirmation: 'app_data' }],
    };
    expect(await invoke(applyInput)).toMatchObject({ ok: true });
    expect(executions).toBe(2);
    const requestId = readDeploymentEnvironmentOperationRequestIdV1(base)!;
    expect((await runtime.handlers.listV2({ requestIdentity: { actionId: 'deployments.teardown', requestId } })).items)
      .toMatchObject([{ actionId: 'deployments.teardown', requestId, state: 'succeeded' }]);

    expect(await invoke({
      ...base,
      volumes: [{ machineId: 'target-machine', name: 'app_data', disposition: 'keep' }],
    })).toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(executions).toBe(2);
  });

  it.each([undefined, 'Production Europe'])('retains a failed teardown title with optional owner subject %s', async (subjectLabel) => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner' });
    const input: DeploymentTeardownInputV1 = { serverId: 'home', environmentId: 'environment', targetLinkId: 'target',
      expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'cleanup', reason: 'manual',
      contentArtifactId: 'receipt', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const actionId = 'deployments.teardown';
    const result = await runtime.runActionOperation({ actionId, input, context: { actionRequestId: 'transport-request' },
      execute: async ({ operationOwnerUpdate }) => {
        const ownerUpdate = { subjectLabel, domainRef: { kind: 'deployment', serverId: 'home',
          environmentId: input.environmentId, deploymentId: input.contentArtifactId } } as const;
        operationOwnerUpdate?.update(ownerUpdate);
        return { ok: false, errorCode: 'outcome_unknown', error: 'removeTarget: outcome_unknown' };
      } });
    expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    if (subjectLabel) expect(JSON.stringify(result)).not.toContain(subjectLabel);

    const { items } = await runtime.handlers.listV2({ requestIdentity: {
      actionId, requestId: readDeploymentEnvironmentOperationRequestIdV1(input)!,
    } });
    const [snapshot] = items.map(item => ActionOperationSnapshotV1Schema.parse(item));
    const catalogTitle = getActionSpec(actionId)!.title;
    expect(snapshot).toMatchObject({
      state: 'failed',
      title: subjectLabel ? `${catalogTitle}: ${subjectLabel}` : catalogTitle,
    });
    expect(runtime.store.get({ accountId: 'another-account', machineId: 'controller' }, snapshot!.operationId)).toBeNull();
  });

  it('retries an unproved teardown under its original operation and retained removal choices', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner',
      generateOperationId: () => 'original-teardown-operation' });
    const input: DeploymentTeardownInputV1 = { serverId: 'home', environmentId: 'environment', targetLinkId: 'target',
      expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'retry-cleanup', reason: 'manual',
      removeEnvironment: true as const,
      volumes: [{ machineId: 'target-machine', name: 'app_data', disposition: 'delete', confirmation: 'app_data' },
        { machineId: 'target-machine', name: 'app_logs', disposition: 'keep' }],
      contentArtifactId: 'original-receipt', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const operationIds: string[] = [];
    const invoke = (value: DeploymentTeardownInputV1 = input) => runtime.runActionOperation({ actionId: 'deployments.teardown', input: value,
      context: { actionRequestId: crypto.randomUUID() }, execute: async context => {
        operationIds.push(context.operationAcceptance!.operationId);
        context.operationOwnerUpdate?.update({ domainRef: { kind: 'deployment', serverId: 'home',
          environmentId: 'environment', deploymentId: 'original-receipt' } });
        return operationIds.length === 1
          ? { ok: false, errorCode: 'outcome_unknown', error: 'removeTarget: outcome_unknown',
              details: { step: 'removeTarget', reason: 'removal_unproved' } }
          : { ok: true, result: { ok: true, state: 'succeeded', environmentRemoved: true } };
      } });
    expect(await invoke()).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    const { removeEnvironment: _removeEnvironment, ...withoutEnvironmentRemoval } = input;
    expect(await invoke(withoutEnvironmentRemoval))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(await invoke({ ...input, volumes: [{ machineId: 'target-machine', name: 'app_logs', disposition: 'keep' }] }))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(await invoke({ ...input, reason: 'previewClosed' }))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      runActionOperation: runtime.runActionOperation,
      prepareDeploymentTeardown: async () => { throw new Error('Retry must continue the retained admitted input'); } });
    const retry = () => executor.execute('deployments.teardown', {
      serverId: input.serverId, environmentId: input.environmentId, targetLinkId: input.targetLinkId,
      requestKey: input.requestKey, reason: input.reason,
    }, { surface: 'ui', actionCaller: { kind: 'host' }, runtimeAccountId: 'owner', actionRequestId: 'retry-transport' });
    expect(await retry())
      .toMatchObject({ ok: true, result: { state: 'succeeded', environmentRemoved: true } });
    expect(operationIds).toEqual(['original-teardown-operation', 'original-teardown-operation']);
    expect(await runtime.handlers.getV2({ operationId: 'original-teardown-operation' }))
      .toMatchObject({ kind: 'found', operation: { state: 'succeeded', result: { state: 'succeeded' } } });
    // The accepted retry is the operation's request from here on; repeating it replays its result.
    expect(await retry()).toMatchObject({ ok: true, result: { state: 'succeeded', environmentRemoved: true } });
    expect(operationIds).toHaveLength(2);
  });

  it('replays a settled teardown whose receipt head has since advanced', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner' });
    const input: DeploymentTeardownInputV1 = { serverId: 'home', environmentId: 'environment', targetLinkId: 'target',
      expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'advanced-head', reason: 'manual',
      contentArtifactId: 'original-receipt', contentHeaderVersion: 1, contentBodyVersion: 1 };
    let executions = 0;
    const invoke = (value: DeploymentTeardownInputV1) => runtime.runActionOperation({ actionId: 'deployments.teardown', input: value,
      context: { actionRequestId: crypto.randomUUID() }, execute: async () => {
        executions++;
        return { ok: true, result: { ok: true, state: 'succeeded' } };
      } });
    const settled = await invoke(input);
    expect(settled).toMatchObject({ ok: true });
    expect(await invoke({ ...input, contentHeaderVersion: 8, contentBodyVersion: 8 })).toEqual(settled);
    expect(executions).toBe(1);
  });

  it('continues a partial Compose adoption under the same request key across transport retries', async () => {
    let sequence = 0;
    const runtime = createHostActionOperationRuntime({ machineId: 'target', resolveAccountId: async () => 'owner',
      generateOperationId: () => `adopt-operation-${++sequence}` });
    const input = { mode: 'apply', serverId: 'home', machineId: 'target', serviceId: 'watch', expectedGeneration: 'generation',
      requestKey: 'adopt-once', profiles: [], reviewedDigest: `sha256:${'a'.repeat(64)}`, bindingsConfirmed: true, bindings: [],
      destination: { name: 'Imported', projectSourceId: 'source', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers' } };
    const preparedCreate = { serverId: 'home', projectSourceId: 'source', requestKey: 'adopt-once', protection: 'nonProduction',
      purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target', contentArtifactId: 'stored-definition',
      contentHeaderVersion: 1, contentBodyVersion: 1 };
    const operationIds: string[] = [];
    const invoke = (actionRequestId: string) => runtime.runActionOperation({ actionId: 'machines.services.adopt', input,
      context: { actionRequestId }, execute: async context => {
        operationIds.push(context.operationAcceptance!.operationId);
        return operationIds.length === 1 ? { ok: true, result: { kind: 'partial', environmentId: 'retained-environment',
          revision: 1, errorCode: 'transport_error', preparedCreate } }
          : { ok: true, result: { kind: 'adopted', environmentId: 'retained-environment', revision: 2, targetLinkId: 'retained-link' } };
      } });
    expect(await invoke('transport-one')).toMatchObject({ ok: true, result: { kind: 'partial' } });
    expect(await invoke('transport-two')).toMatchObject({ ok: true, result: { kind: 'adopted', environmentId: 'retained-environment' } });
    expect(await invoke('transport-three')).toMatchObject({ ok: true, result: { kind: 'adopted' } });
    expect(operationIds).toEqual(['adopt-operation-1', 'adopt-operation-1']);
    expect(await runtime.runActionOperation({ actionId: 'machines.services.adopt', input: { ...input, profiles: ['changed'] },
      context: { actionRequestId: 'changed-transport' }, execute: async () => { throw new Error('must not execute'); } }))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
  });
  it('retains restore preparation in requester custody and rejoins confirmation without repeating the database swap', async () => {
    let sequence = 0;
    let effects = 0;
    const runtime = createHostActionOperationRuntime({ machineId: 'target', resolveAccountId: async () => 'owner',
      generateOperationId: () => `restore-operation-${++sequence}` });
    const input = { mode: 'prepare' as const, serverId: 'home', environmentId: 'environment',
      machineId: 'target', installationId: 'installation', targetLinkId: 'link', deploymentId: 'capture',
      source: { kind: 'repository' as const, snapshotId: 'backup' }, expectedRevision: 1 };
    const prepared = { kind: 'prepared', operationId: 'restore-operation-1', evidence: { capture: 'backup' } };
    await runtime.observeExecution({ actionId: 'deployments.backups.restore', input,
      execute: async () => ({ ok: true, result: prepared }) });
    expect(await runtime.readRestorePreparation({ operationId: prepared.operationId }))
      .toMatchObject({ actionId: 'deployments.backups.restore', state: 'succeeded', result: prepared });
    const foreign = { machineAdmission: { actorAccountId: 'other-person', custodianAccountId: 'other-person',
      machineId: 'target', installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const } };
    expect(await runtime.readRestorePreparation({ operationId: prepared.operationId, context: foreign })).toBeNull();
    const confirm = { ...input, mode: 'confirm' as const, prepareOperationId: prepared.operationId };
    const invoke = (value: typeof confirm, requestId: string) => runtime.observeExecution({
      actionId: 'deployments.backups.restore', input: value, actionRequestId: requestId,
      execute: async () => { effects++; return { ok: true, result: { kind: 'restored', verified: true } }; },
    });
    const first = await invoke(confirm, 'transport-one');
    expect(await invoke(confirm, 'transport-two')).toEqual(first);
    expect(effects).toBe(1);
    expect(await invoke({ ...confirm, source: { ...confirm.source, snapshotId: 'substituted-backup' } }, 'transport-three'))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(effects).toBe(1);
  });
  it.each(['scope unavailable', 'native project receiver', 'native launcher receiver'] as const)(
    'refuses carried native confirmation where the existing request owner is unavailable (%s)', async direction => {
      const actionId = direction === 'native project receiver' ? 'projects.open'
        : direction === 'native launcher receiver' ? 'localServices.launcher.start'
          : 'machines.setup.apply';
      const runtime = createHostActionOperationRuntime({ machineId: 'native-target',
        resolveAccountId: async () => null });
      const target = { kind: 'machine' as const, machineId: 'native-target' };
      const context = { surface: 'ui' as const, authority: 'present_user' as const,
        actionRequestId: 'original-native-request', externalActionTarget: target,
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted',
          binding: { accountId: 'alice', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'original-native-request',
            machineId: target.machineId, installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43) } }),
        presentUserConfirmation: { actionId, requestId: 'original-native-request', accountId: 'alice', serverId: 'home',
          inputDigest: 'a'.repeat(43), target } as const,
      };
      let effects = 0;
      const execute = async () => { effects++; return { ok: true as const, result: { completed: true } }; };
      expect(await runtime.runActionOperation({ actionId, input: {}, context, execute }))
        .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
      expect(effects).toBe(0);
      // This unsupported private-carrier direction does not change ordinary
      // native receiver routing or require a new receipt for local execution.
      expect(await runtime.runActionOperation({ actionId, input: {}, context: { ...context, presentUserConfirmation: undefined }, execute }))
        .toEqual({ ok: true, result: { completed: true } });
      expect(effects).toBe(1);
    },
  );
  it.each((['approved-first', 'ordinary-first'] as const).flatMap(order =>
    (['succeeded', 'failed', 'thrown'] as const).map(outcome => ({ order, outcome }))))(
    'observes the terminal approved deployment while ordinary callers retain acceptance ($order, $outcome)', async ({ order, outcome }) => {
      const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner',
        generateOperationId: () => 'approved-deployment' });
      let release!: () => void;
      const completion = new Promise<void>(resolve => { release = resolve; });
      let accepted!: () => void;
      const acceptance = new Promise<void>(resolve => { accepted = resolve; });
      let effects = 0;
      const terminal: ActionExecuteResult = outcome === 'succeeded'
        ? { ok: true, result: { completed: true, receiptId: 'receipt' } }
        : { ok: false, errorCode: 'deployment_image_unavailable', error: 'Deployment image is unavailable.',
          ...(outcome === 'thrown' ? { failureCause: { phase: 'deployments.deploy', errorCode: 'deployment_image_unavailable',
            errorClass: 'Error', httpStatus: null } } : {}) };
      const execute: Parameters<typeof runtime.runActionOperation>[0]['execute'] = async context => {
        effects++;
        context.operationAcceptance?.accept({ kind: 'admitted', receiptId: 'receipt' });
        accepted();
        await completion;
        if (outcome === 'thrown') throw createActionExecuteFailureError({
          ok: false, errorCode: 'deployment_image_unavailable', error: 'Deployment image is unavailable.',
        });
        return terminal;
      };
      const invoke = (approved: boolean) => runtime.runActionOperation({ actionId: 'deployments.deploy', input: {
        serverId: 'home', environmentId: 'environment', sha: 'a'.repeat(40), requestKey: 'approved-deployment',
      }, context: { actionRequestId: 'original-request',
        ...(approved ? { approvedActionReplay: { artifactId: 'approval' } } : {}) }, execute });
      const first = invoke(order === 'approved-first');
      await acceptance;
      const joined = invoke(order !== 'approved-first');
      const ordinary = order === 'approved-first' ? joined : first;
      const approved = order === 'approved-first' ? first : joined;
      try {
        expect(await ordinary).toEqual({ ok: true, result: { kind: 'admitted', receiptId: 'receipt' } });
        expect(runtime.store.get({ accountId: 'owner', machineId: 'controller' }, 'approved-deployment'))
          .toMatchObject({ state: 'running' });
        release();
        expect(await approved).toEqual(terminal);
        expect(effects).toBe(1);
      } finally {
        release();
        await runtime.runner.waitForTerminal({ accountId: 'owner', machineId: 'controller' }, 'approved-deployment');
      }
    });
  it('cancels the accepted deployment controller through its existing operation signal', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner',
      generateOperationId: () => 'deployment-controller' });
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let receiverSignal: AbortSignal | undefined;
    let effects = 0;
    await runtime.observeExecution({ actionId: 'deployments.deploy', input: {
      serverId: 'home', environmentId: 'environment', sha: 'a'.repeat(40), requestKey: 'cancel-deployment',
    }, execute: async ({ signal, operationAcceptance }) => {
      receiverSignal = signal;
      operationAcceptance?.accept({ kind: 'waitingApproval' });
      await waiting;
      if (signal.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      effects++;
      return { ok: true, result: {} };
    } });
    try {
      expect(await runtime.handlers.cancel({ operationId: 'deployment-controller' })).toEqual({ kind: 'requested' });
      expect(receiverSignal?.aborted).toBe(true);
      release();
      expect(await runtime.handlers.getV2({ operationId: 'deployment-controller', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
      expect(effects).toBe(0);
    } finally {
      release();
      await runtime.runner.waitForTerminal({ accountId: 'owner', machineId: 'controller' }, 'deployment-controller');
    }
  });
  it.each(['get', 'getV2'] as const)('keeps %s pre-receipt observation private to the originating deployment token and Environment', async readMethod => {
    const machineId = 'original-controller';
    const environmentId = 'staging';
    const grant = { v: 1, actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
      targets: { sessions: [], machines: [], environments: [environmentId] }, approve: false,
      origins: [], models: null, permissionModes: null, create: null };
    const authorization = (actionId: 'deployments.deploy' | 'action.operations.get', credentialId = 'token-one', selectedEnvironment = environmentId) =>
      ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified-root', binding: {
        accountId: 'owner', principalId: 'owner', credentialId, grant,
        custodianAccountId: 'owner', serverIdentityId: 'home', machineId, installationId: 'installation',
        actionId, requestId: 'original-root', requestEnvelopeDigest: 'a'.repeat(43),
        environmentId: selectedEnvironment, target: { kind: 'machine', machineId },
      } });
    const context = (actionId: 'deployments.deploy' | 'action.operations.get', credentialId?: string, selectedEnvironment?: string) => ({
      callerInputAuthorization: authorization(actionId, credentialId, selectedEnvironment),
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId,
        installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const },
      verifyMachineAdmissionCurrent: async () => true,
    });
    const runtime = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'owner',
      custodyBinding: { serverId: 'home', installationId: 'installation' }, generateOperationId: () => 'pre-receipt-operation' });
    let finish!: () => void;
    const held = new Promise<void>(resolve => { finish = resolve; });
    const input = { serverId: 'home', environmentId, sha: 'a'.repeat(40), requestKey: 'ci-run' };
    const execution = runtime.observeExecution({ actionId: 'deployments.deploy', input,
      rpcContext: context('deployments.deploy'), execute: async operation => {
        operation.operationAcceptance?.accept({ kind: 'waitingApproval' });
        await held;
        return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      } });
    try {
      await execution;
      const request = { operationId: 'pre-receipt-operation' };
      const own = await runtime.handlers[readMethod](request, context('action.operations.get'));
      expect(own).toMatchObject({ kind: 'found', operation: { scope: { machineId }, actionId: 'deployments.deploy' } });
      if (own.kind === 'found') {
        expect(own.operation.domainRef).toEqual(readMethod === 'getV2'
          ? { kind: 'deploymentEnvironment', serverId: 'home', environmentId } : undefined);
        expect(JSON.stringify(own.operation)).not.toContain('token-one');
      }
      await expect(runtime.handlers[readMethod](request, context('action.operations.get', 'token-two')))
        .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
      await expect(runtime.handlers[readMethod](request, context('action.operations.get', 'token-one', 'production')))
        .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
      let currentnessChecks = 0;
      await expect(runtime.handlers[readMethod](request, { ...context('action.operations.get'),
        verifyMachineAdmissionCurrent: async () => ++currentnessChecks === 1,
      })).resolves.toMatchObject({ kind: 'found' });
      expect(currentnessChecks).toBe(0);
      await expect(runtime.handlers[readMethod](request, { ...context('action.operations.get'),
        signal: AbortSignal.abort(),
      })).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(await runtime.observeExecution({ actionId: 'deployments.deploy', input,
        rpcContext: context('deployments.deploy', 'token-two'),
        execute: async () => { throw new Error('A foreign token cannot execute or rejoin the original request'); },
      })).toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
      const fullGrantContext = (actionId: 'deployments.deploy' | 'action.operations.get') => ({ ...context(actionId),
        callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization(actionId),
          binding: { ...authorization(actionId).binding, grant: API_TOKEN_FULL_GRANT_V1,
            ...(actionId === 'action.operations.get' ? { environmentId: undefined } : {}) },
        }),
      });
      expect(await runtime.observeExecution({ actionId: 'deployments.deploy', input,
        rpcContext: fullGrantContext('deployments.deploy'),
        execute: async () => { throw new Error('The same token must rejoin even if its current grant is unrestricted'); },
      })).toEqual(await execution);
      expect(await runtime.handlers[readMethod](request, fullGrantContext('action.operations.get')))
        .toMatchObject({ kind: 'found' });
      expect(await runtime.handlers[readMethod](request)).toMatchObject({ kind: 'found' });
    } finally {
      finish();
      await runtime.runner.waitForTerminal({ accountId: 'owner', machineId }, 'pre-receipt-operation');
    }
  });
  it.each(['deployments.rollback', 'deployments.restart', 'deployments.backups.run'] as const)(
    'lets a token follow the %s it started in its Environment, and no other token or Environment', async actionId => {
    const machineId = 'controller';
    const environmentId = 'staging';
    const runtimeTarget = { serverId: 'home', environmentId, deploymentId: 'current', targetLinkId: 'runtime', machineId, installationId: 'installation' };
    const workInput = (requestKey: string) => actionId === 'deployments.rollback'
      ? { serverId: 'home', environmentId, deploymentId: 'earlier', requestKey }
      : actionId === 'deployments.restart' ? { ...runtimeTarget, expectedGeneration: requestKey, service: { kind: 'deployment', machineId,
        environmentId, environmentInstanceId: 'instance', composeService: 'web', serviceId: 'instance/web' } }
      : { ...runtimeTarget, expectedRevision: 1, configRevision: 1 };
    const context = (contextActionId: string, credentialId = 'token-one', selectedEnvironment: string | null = environmentId,
      targets: Record<string, string[]> = { sessions: [], machines: [], environments: [environmentId] }) => ({
      callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified-root', binding: {
        accountId: 'owner', principalId: 'owner', credentialId, custodianAccountId: 'owner', serverIdentityId: 'home', machineId,
        installationId: 'installation', actionId: contextActionId, requestId: 'root', requestEnvelopeDigest: 'a'.repeat(43),
        ...(selectedEnvironment ? { environmentId: selectedEnvironment } : {}), target: { kind: 'machine', machineId },
        ...(contextActionId === actionId && actionId !== 'deployments.rollback'
          ? { deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, workInput('admitted')) } : {}),
        grant: { ...API_TOKEN_FULL_GRANT_V1, targets, actions: { families: [], ids: [actionId, 'action.operations.get'] } },
      } }),
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId,
        installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const },
      verifyMachineAdmissionCurrent: async () => true,
    });
    let next = 0;
    const runtime = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'owner',
      custodyBinding: { serverId: 'home', installationId: 'installation' }, generateOperationId: () => `operation-${++next}` });
    const run = (rpcContext: ReturnType<typeof context>, requestKey: string) => runtime.observeExecution({ actionId,
      actionRequestId: requestKey, input: workInput(requestKey), rpcContext,
      execute: async operation => {
        operation.operationAcceptance?.accept({ kind: 'waitingApproval' });
        return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
      } });
    await run(context(actionId), 'ci');
    expect(await runtime.handlers.getV2({ operationId: 'operation-1' }, context('action.operations.get')))
      .toMatchObject({ kind: 'found', operation: { actionId } });
    for (const other of [context('action.operations.get', 'token-two'), context('action.operations.get', 'token-one', 'production')]) {
      await expect(runtime.handlers.getV2({ operationId: 'operation-1' }, other)).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    }
    // A token for the computer keeps running and reading as before.
    const computer = { sessions: [], machines: [machineId] };
    await run(context(actionId, 'token-three', environmentId, computer), 'computer');
    for (const named of [null, environmentId]) {
      expect(await runtime.handlers.getV2({ operationId: 'operation-2' }, context('action.operations.get', 'token-three', named, computer)))
        .toMatchObject({ kind: 'found', operation: { actionId } });
    }
  });
  it('lets only the originating Environment token read a successful backup after reopening its receipt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'backup-token-receipt-'));
    try {
      const actionId = DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1;
      const readActionId = 'action.operations.get';
      const machineId = 'controller';
      const environmentId = 'staging';
      const operationId = 'backup-operation';
      const scope = { accountId: 'requester', machineId };
      const input = { serverId: 'home', environmentId, deploymentId: 'current', targetLinkId: 'runtime',
        machineId, installationId: 'installation', expectedRevision: 1, configRevision: 1 };
      const context = (requestActionId: typeof actionId | typeof readActionId, credentialId: string) => ({
        callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified-root', binding: {
          accountId: scope.accountId, principalId: scope.accountId, credentialId, custodianAccountId: 'custodian',
          serverIdentityId: input.serverId, machineId, installationId: input.installationId, actionId: requestActionId,
          requestId: 'root', requestEnvelopeDigest: 'a'.repeat(43), environmentId, target: { kind: 'machine', machineId },
          ...(requestActionId === actionId ? { deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, input) } : {}),
          grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [], environments: [environmentId] },
            actions: { families: [], ids: [actionId, readActionId] } },
        } }),
        machineAdmission: { actorAccountId: scope.accountId, custodianAccountId: 'custodian', machineId,
          installationId: input.installationId, role: 'manage' as const, encryptionMode: 'plain' as const },
        verifyMachineAdmissionCurrent: async () => true,
      });
      const open = async () => createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'custodian',
        custodyBinding: { serverId: input.serverId, installationId: input.installationId },
        generateOperationId: () => operationId,
        projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence({ directory: join(directory, 'receipts'),
          keyPath: join(directory, 'key.json'), accountId: 'custodian', machineId }),
      });
      const result = DeploymentBackupRunResultV1Schema.parse({ kind: 'verified', operationId, manifests: [{
        schemaVersion: 1, environmentId, sourceId: 'database', kind: 'dump', configRevision: 1,
        repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64),
        snapshot: { snapshotId: 'c'.repeat(64), treeId: 'd'.repeat(64), hostname: 'host',
          time: '2026-11-09T23:39:30Z', paths: ['database.dump'], tags: [] },
        totalBytesProcessed: 10, totalFilesProcessed: 1,
      }] });

      const first = await open();
      await first.observeExecution({ actionId, input, rpcContext: context(actionId, 'originating-credential'),
        execute: async () => ({ ok: true, result }) });
      await first.runner.waitForTerminal(scope, operationId);
      const expectTokenReads = async (runtime: typeof first) => {
        await expect(runtime.handlers.getV2({ operationId }, context(readActionId, 'other-credential')))
          .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
        const own = await runtime.handlers.getV2({ operationId }, context(readActionId, 'originating-credential'));
        expect(own).toMatchObject({ kind: 'found', operation: { scope, state: 'succeeded', result } });
        expect(JSON.stringify(own)).not.toContain('originating-credential');
      };
      await expectTokenReads(first);
      await expectTokenReads(await open());
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it.each(['person', 'agent'] as const)('keeps %s invocation provenance distinct from observed operation attribution', async caller => {
    const attribution = { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };
    const context = {
      surface: 'ui' as const, authority: 'present_user' as const, actionRequestId: `recording-${caller}`,
      actionCaller: caller === 'person' ? { kind: 'host' as const }
        : { kind: 'session' as const, sessionId: 'owner-agent', starterDepth: 0, turnDepth: 0 },
      ...(caller === 'agent' ? { requesterWorkAttributionV1: attribution } : {}),
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const },
      verifyMachineAdmissionCurrent: async () => true,
    };
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'owner',
      custodyBinding: { serverId: 'home', installationId: 'installation' }, generateOperationId: () => `operation-${caller}` });
    const admission = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' });
    const result = await runtime.runActionOperation({ actionId: 'daemon.filesystem.download', input: {}, context,
      execute: async admitted => {
        expect(admitted.requesterWorkAttributionV1).toBe(context.requesterWorkAttributionV1);
        const failure = await admission.action(admitted);
        return failure ? { ok: false, ...failure } : { ok: true, result: { admitted: true } };
      } });
    expect(result).toMatchObject(caller === 'person' ? { ok: true, result: { admitted: true } }
      : { ok: false, errorCode: 'filesystem_identity_custody_unavailable' });
    expect(runtime.store.readRequesterWorkAttribution(`operation-${caller}`)).toEqual(attribution);
    expect(runtime.store.get({ accountId: 'owner', machineId: 'machine' }, `operation-${caller}`))
      .toMatchObject({ state: caller === 'person' ? 'succeeded' : 'failed' });
  });
  it.each((['acknowledged-content', 'unknown-secret'] as const).flatMap(phase =>
    (['existing', 'new'] as const).map(project => ({ phase, project }))))(
    'retains a template partial result ($phase, $project Project) and rejoins its creation intent without repeating generated-secret effects', async ({ phase, project }) => {
    let sequence = 0;
    let effects = 0;
    const runtime = createHostActionOperationRuntime({ machineId: 'target', resolveAccountId: async () => 'owner',
      generateOperationId: () => `template-operation-${++sequence}` });
    const input = { mode: 'apply', serverId: 'home', machineId: 'target',
      ...(project === 'existing' ? { projectSourceId: 'project' }
        : { newProject: { name: 'New Project', requestKey: 'create-project', owner: { kind: 'account' as const, accountId: 'owner' } } }),
      templateRef: { sourceId: 'builtin:apps', itemId: 'app', version: '1',
        ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'App', requestKey: 'create-app', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target' },
      target: { kind: 'new', installationId: 'installation' }, destination: { kind: 'stored' }, bindings: [] };
    const retained = { kind: 'partial', phase: phase === 'unknown-secret' ? 'generation' : 'bindings', errorCode: 'deployment_conflict',
      ...(phase === 'unknown-secret' ? { unknownSecret: { name: 'SECOND_PASSWORD', phase: 'runtime', ref: 'happier:shared-secret:v1:candidate' } }
        : { environmentId: 'created-environment', revision: 2, definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } }),
      savedSecrets: [{ name: 'DB_PASSWORD', phase: 'runtime', source: { kind: 'secret', ref: 'happier:shared-secret:v1:saved-secret', resourceRevision: 1 } }],
    };
    const invoke = (value: typeof input, requestId: string) => runtime.observeExecution({ actionId: 'deployments.templates.instantiate',
      input: value, actionRequestId: requestId, execute: async () => {
        effects += 1;
        return { ok: false, errorCode: retained.errorCode, error: retained.errorCode, details: retained };
      } });
    const first = await invoke(input, 'transport-one');
    expect(first).toMatchObject({ ok: false, details: retained });
    expect(await invoke(input, 'transport-two')).toEqual(first);
    expect(effects, 'A transport retry must observe the existing operation, preserving acknowledged refs').toBe(1);
    expect(await runtime.handlers.getV2({ operationId: 'template-operation-1' })).toMatchObject({ kind: 'found', operation: {
      state: 'failed', error: { errorCode: 'deployment_conflict', details: retained },
    } });
    expect(await invoke({ ...input, environment: { ...input.environment, name: 'Changed' } }, 'transport-three'))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(effects).toBe(1);
    expect(await invoke({ ...input, machineId: 'another-target' }, 'transport-four')).toMatchObject({ ok: false, details: retained });
    expect(effects).toBe(2);
    await invoke({ ...input, mode: 'preview' }, 'preview-request');
    await invoke({ ...input, mode: 'preview' }, 'preview-request');
    expect(effects).toBe(4);
    expect((await runtime.handlers.listV2({})).items).toHaveLength(2);
    expect(await invoke({ ...input, environment: { ...input.environment, requestKey: 'independent-create' } }, 'transport-five'))
      .toMatchObject({ ok: false, details: retained });
    expect(effects).toBe(5);
  });
  it('binds finite archive operation observation to its admitted parent proof before any domain lookup', async () => {
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'deployment-root', binding: {
      accountId: 'bob', custodianAccountId: 'controller-owner', authentication: { kind: 'terminal', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'controller', installationId: 'controller-install',
      actionId: 'deployments.deploy', deploymentChildRoot: true, requestId: 'root-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'controller' },
    } });
    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: 'deployments.deploy',
      machineId: 'receiver', installationId: 'receiver-install', phase: 'activate', deploymentId: 'deployment',
      selectedDeploymentId: 'deployment', actionOperationId: 'parent-operation',
      input: { serverId: 'home', environmentId: 'environment', targetLinkId: 'link', expectedRevision: 1,
        expectedTargetLinkRevision: 1, requestKey: 'request', contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 } });
    const originalActionEnvelope = { v: 1, requestId: root.binding.requestId, target: root.binding.target,
      input: StrictJsonValueSchema.parse(job.input) } as const;
    root.binding.requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope);
    const proof = createDeploymentChildExecutionProofV1({ method: `receiver:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`, originalActionEnvelope,
      requestId: 'member-request', params: StrictJsonValueSchema.parse(job), externalActionExecution: { v: 1, authorization: root,
        effectActionId: 'deployments.deploy', target: root.binding.target, installationId: 'controller-install',
        machineSignature: 'a'.repeat(4412), deploymentChildRouting: projectDeploymentChildRoutingV1(job) } },
      { environmentId: 'environment', deploymentId: 'deployment', holderMachineId: 'holder', holderInstallationId: 'holder-install' });
    const packet = { method: `holder:${RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD}`, requestId: 'download-request', params: {},
      externalActionExecution: { v: 1 as const, authorization: root, effectActionId: 'daemon.filesystem.download' as const,
        target: root.binding.target, installationId: 'receiver-install', machineSignature: 'a'.repeat(4412), deploymentChildExecution: proof } };
    const context = { callerInputAuthorization: root, workspaceSyncSourceExecution: packet,
      machineAdmission: { actorAccountId: 'ann', custodianAccountId: 'holder-owner', machineId: 'holder',
        installationId: 'holder-install', role: 'use' as const, encryptionMode: 'plain' as const },
      verifyMachineAdmissionCurrent: async () => true };
    let id = 0;
    const runtime = createHostActionOperationRuntime({ machineId: 'holder', resolveAccountId: async () => 'holder-owner',
      custodyBinding: { serverId: 'home', installationId: 'holder-install' }, generateOperationId: () => `archive-${++id}` });
    const effects: string[] = [];
    const download = (rpcContext: typeof context, destination: string, actionRequestId: string) => runtime.observeExecution({
      actionId: 'daemon.filesystem.download', input: { destination }, actionRequestId, rpcContext,
      execute: async () => { effects.push(destination); return { ok: true, result: { descriptor: destination } }; },
    });
    const first = await download(context, 'folder', 'workflow-request');
    expect(first).toEqual({ ok: true, result: { descriptor: 'folder' } });
    expect(await download(context, 'folder', 'different-delivery')).toEqual(first);
    expect(await download(context, 'different-input', 'workflow-request')).toMatchObject({
      ok: false, errorCode: 'action_request_input_conflict',
    });
    await runtime.observeExecution({ actionId: 'daemon.filesystem.download', input: {}, actionRequestId: 'unrelated',
      rpcContext: { ...context, workspaceSyncSourceExecution: undefined },
      execute: async () => ({ ok: true, result: { descriptor: 'unrelated' } }) });
    const imageContext = { ...context, workspaceSyncSourceExecution: { ...packet, requestId: 'another-download-request',
      externalActionExecution: { ...packet.externalActionExecution, deploymentChildExecution: {
        ...proof, archiveOrigin: { ...proof.archiveOrigin!, deploymentId: 'different-release' },
      } } } };
    expect(await download(imageContext, 'image', 'workflow-request')).toEqual({ ok: true, result: { descriptor: 'image' } });
    expect(await download(imageContext, 'image', 'different-delivery')).toEqual({ ok: true, result: { descriptor: 'image' } });
    expect(effects).toEqual(['folder', 'image']);
    const readContext = { ...context, workspaceSyncSourceExecution: { ...packet,
      method: 'holder:actionOperation.get.v2', externalActionExecution: { ...packet.externalActionExecution, effectActionId: 'action.operations.get' as const } } };
    const keys = tweetnacl.sign.keyPair();
    // Only the authenticated Home HTTP verifier is substituted. The RPC
    // dispatcher, child-proof binding and retained operation lookup stay real.
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true },
      statusText: '', headers: {}, config: { headers: new AxiosHeaders() } });
    const admissionPredicates: unknown[] = [];
    try {
      const rpc = new RpcHandlerManager({ scopePrefix: 'holder', localMachineId: 'holder', encryptionMode: 'plain',
        logger: (_message, data) => {
          if (data && typeof data === 'object' && 'admissionPredicate' in data) admissionPredicates.push(data.admissionPredicate);
        },
        authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: 'holder',
          resolveCustodianAccountId: async () => 'holder-owner', resolveInstallationId: () => 'holder-install',
          verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input,
            privateKey: keys.secretKey, daemonToken: 'daemon', serverHttpBaseUrl: 'https://home.invalid' }) }),
      });
      registerActionOperationRpcHandlers(rpc, runtime.handlers);
      // Archive transport consumes the V2 observation contract only.
      const method = ACTION_OPERATION_RPC_METHODS_V2.get;
      const params = { operationId: 'archive-1', waitForTerminal: true };
      const before = network.mock.calls.length;
      const response = await rpc.handleRequest({ method: `holder:${method}`, params, machineAdmission: context.machineAdmission,
        callerAuthority: 'account_automation', callerInputAuthorization: root,
        workspaceSyncSourceExecution: { ...readContext.workspaceSyncSourceExecution, method: `holder:${method}`, params },
      });
      expect(response, JSON.stringify({ admissionPredicates, homeRequests: network.mock.calls.length - before })).toMatchObject({ kind: 'found' });
      expect(network.mock.calls.length - before).toBe(1);
    } finally { network.mockRestore(); }
    expect(await runtime.handlers.getV2({ operationId: 'archive-1', waitForTerminal: true }, readContext)).toMatchObject({ kind: 'found' });
    await expect(runtime.handlers.getV2({ operationId: 'archive-2' }, readContext)).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    const ordinary = { ...context, workspaceSyncSourceExecution: undefined };
    expect.soft((await runtime.handlers.list({}, ordinary)).items.map(operation => operation.operationId)).toEqual(['archive-2']);
    expect.soft((await runtime.handlers.listV2({}, ordinary)).items.map(operation => operation.operationId)).toEqual(['archive-2']);
    expect.soft((await runtime.handlers.listV2({ requestIdentity: { actionId: 'daemon.filesystem.download', requestId: packet.requestId } }, ordinary)).items).toEqual([]);
    expect(await runtime.handlers.getV2({ operationId: 'archive-2' }, ordinary)).toMatchObject({ kind: 'found' });
    await expect.soft(runtime.handlers.get({ operationId: 'archive-1' }, ordinary))
      .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    await expect.soft(runtime.handlers.getV2({ operationId: 'archive-1' }, ordinary))
      .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    const otherProof = { ...proof, requestId: 'another-member-request' };
    await expect(runtime.handlers.getV2({ operationId: 'archive-1' }, { ...readContext, workspaceSyncSourceExecution: {
      ...readContext.workspaceSyncSourceExecution, externalActionExecution: { ...readContext.workspaceSyncSourceExecution.externalActionExecution,
        deploymentChildExecution: otherProof } } })).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    await expect(runtime.handlers.getV2({ operationId: 'archive-1' }, { ...readContext, workspaceSyncSourceExecution: {
      ...readContext.workspaceSyncSourceExecution, externalActionExecution: { ...readContext.workspaceSyncSourceExecution.externalActionExecution,
        deploymentChildExecution: { ...proof, archiveOrigin: { ...proof.archiveOrigin!, deploymentId: 'other-origin' } } } } }))
      .rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
  });
  it('rejoins one Environment requestKey across fresh transport requests without replaying its admitted effect', async () => {
    let sequence = 0;
    let accountId = 'owner';
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => accountId,
      generateOperationId: () => `deployment-operation-${++sequence}` });
    const effects: string[] = [];
    const rootRequests: (string | null | undefined)[] = [];
    const input = { serverId: 'home', environmentId: 'staging', expectedRevision: 1, requestKey: 'deploy-a',
      targetLinkId: 'runtime', expectedTargetLinkRevision: 1,
      contentArtifactId: 'candidate-a', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      runActionOperation: runtime.runActionOperation,
      // The authenticated Environment read is a storage boundary; admission and policy stay real.
      resolveEnvironmentApprovalScope: async ({ input: value }) => ({ scope: {
        kind: 'environment', environmentId: DeploymentDeployInputV1Schema.parse(value).environmentId,
      } }),
      deploymentAction: async (_id, request, context) => {
        const operationId = context.operationAcceptance?.operationId;
        if (!operationId || !('environmentId' in request) || typeof request.environmentId !== 'string') throw new Error('Missing admitted deployment operation');
        effects.push(operationId);
        rootRequests.push(context.actionRequestId);
        return { ok: true, environmentId: request.environmentId, revision: 2,
          deploymentId: 'receipt-a', deploymentRevision: 2, state: 'succeeded' };
      },
    });
    const invoke = (request: typeof input, actionRequestId: string) => executor.execute('deployments.deploy', request,
      { surface: 'ui', serverId: 'home', authority: 'present_user', actionRequestId,
        presentUserConfirmation: { actionId: 'deployments.deploy' } });
    const first = await invoke(input, 'transport-1');
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { deploymentId: 'receipt-a' } });
    expect(await invoke(input, 'transport-2')).toEqual(first);
    expect(effects).toEqual(['deployment-operation-1']);
    expect(await invoke({ ...input, contentArtifactId: 'changed-candidate' }, 'transport-3'))
      .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    expect(effects).toEqual(['deployment-operation-1']);
    expect(await invoke({ ...input, environmentId: 'production' }, 'transport-4')).toMatchObject({ ok: true });
    expect(effects).toEqual(['deployment-operation-1', 'deployment-operation-2']);
    accountId = 'another-owner';
    expect(await invoke(input, 'transport-5')).toMatchObject({ ok: true });
    expect(effects).toEqual(['deployment-operation-1', 'deployment-operation-2', 'deployment-operation-3']);
    accountId = 'owner';
    expect(await invoke(input, 'transport-6')).toEqual(first);
    const fullLengthKey = { ...input, requestKey: 'k'.repeat(2_000) };
    expect(await invoke(fullLengthKey, 'transport-7')).toMatchObject({ ok: true });
    expect(await invoke(fullLengthKey, 'transport-8')).toMatchObject({ ok: true });
    expect(effects).toEqual(['deployment-operation-1', 'deployment-operation-2', 'deployment-operation-3', 'deployment-operation-4']);
    expect(rootRequests).toEqual(['transport-1', 'transport-4', 'transport-5', 'transport-7']);
  });
  it.each(['request', 'managed-id', 'controller', 'resource', 'account', 'terminal'] as const)(
    'does not settle another retained Delete through a mismatched %s', async mismatch => {
      let accountId = 'owner';
      const controller = { machineId: 'controller', installationId: 'installation' };
      const resource = { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'exact' } };
      const runtime = createHostActionOperationRuntime({ machineId: controller.machineId, resolveAccountId: async () => accountId,
        generateOperationId: () => 'uncertain-delete' });
      await runtime.observeExecution({ actionId: 'machines.managed.delete', input: {}, actionRequestId: 'submitted-delete',
        execute: async ({ operationOwnerUpdate }) => {
          operationOwnerUpdate.update({ domainRef: { kind: 'managedMachine', id: 'managed', controller, resource } });
          return mismatch === 'terminal' ? { ok: false, errorCode: 'native_denied', error: 'native_denied' }
            : { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' };
        } });
      const before = await runtime.handlers.getV2({ operationId: 'uncertain-delete' });
      const settlement: ManagedNativeOperationSettlement = { managedId: mismatch === 'managed-id' ? 'other' : 'managed',
        controller: mismatch === 'controller' ? { ...controller, installationId: 'other' } : controller,
        resource: mismatch === 'resource' ? { ...resource, value: { id: 'other' } } : resource,
        requestId: mismatch === 'request' ? 'other' : 'submitted-delete', intentRevision: 1, intent: 'delete', succeeded: true };
      if (mismatch === 'account') accountId = 'other-account';
      await runtime.observeExecution({ actionId: 'machines.managed.inspect', input: {},
        execute: async context => { context.settleManagedNativeOperation?.(settlement); return { ok: true, result: {} }; } });
      accountId = 'owner';
      expect(await runtime.handlers.getV2({ operationId: 'uncertain-delete' })).toEqual(before);
    });

  it.each(['linked', 'account-owned', 'id-only', 'managed-id', 'controller', 'resource', 'account', 'session', 'terminal', 'other-action'] as const)(
    'confirmed Delete selects only its live scoped acquisition (%s)', async scenario => {
      let accountId = 'owner';
      const controller = { machineId: 'controller', installationId: 'installation' };
      const resource = ManagedResourceV1Schema.parse({ contributionRef: { pluginId: 'acme.compute', localId: 'vm' },
        schemaVersion: 1, value: { id: 'exact' } });
      const runtime = createHostActionOperationRuntime({ machineId: controller.machineId, resolveAccountId: async () => accountId,
        generateOperationId: () => 'acquiring' });
      let signal: AbortSignal | undefined;
      let release!: () => void;
      const nativeCompletion = new Promise<void>(resolve => { release = resolve; });
      await runtime.observeExecution({ actionId: scenario === 'other-action' ? 'machines.managed.power.set' : 'machines.managed.acquire',
        input: {}, actionRequestId: 'acquire', ...(scenario === 'session' ? { sessionId: 'original-session' } : {}),
        execute: async context => {
          signal = context.signal;
          context.operationOwnerUpdate.update({ domainRef: { kind: 'managedMachine', id: 'managed',
            ...(scenario === 'id-only' ? {} : { controller: scenario === 'account-owned' ? undefined : controller, resource }) } });
          if (scenario === 'terminal') return { ok: true, result: { completed: true } };
          context.operationAcceptance?.accept({ managedId: 'managed' });
          // The pending native boundary obeys the real runner's local signal.
          context.signal.addEventListener('abort', release, { once: true });
          await nativeCompletion;
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        } });
      const before = await runtime.handlers.getV2({ operationId: 'acquiring' });
      expect(before).toMatchObject({ kind: 'found', operation: { domainRef: { kind: 'managedMachine', id: 'managed' } } });
      if (scenario === 'account') accountId = 'another-account';
      try {
        await runtime.observeExecution({ actionId: 'machines.managed.inspect', input: {},
          ...(scenario === 'session' ? { sessionId: 'different-session' } : {}),
          execute: async context => {
            context.settleManagedNativeOperation?.({ managedId: scenario === 'managed-id' ? 'other' : 'managed',
              controller: scenario === 'account-owned' ? undefined
                : scenario === 'controller' ? { ...controller, installationId: 'other' } : controller,
              resource: scenario === 'resource' ? { ...resource, value: { id: 'other' } } : resource,
              requestId: 'delete', intentRevision: 1, intent: 'delete', succeeded: true });
            return { ok: true, result: {} };
          } });
        accountId = 'owner';
        if (scenario === 'linked' || scenario === 'account-owned' || scenario === 'id-only' || scenario === 'session') {
          expect(signal?.aborted).toBe(true);
          expect(await runtime.handlers.getV2({ operationId: 'acquiring', waitForTerminal: true }))
            .toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
        } else {
          expect(signal?.aborted).toBe(false);
          expect(await runtime.handlers.getV2({ operationId: 'acquiring' })).toEqual(before);
        }
      } finally {
        accountId = 'owner';
        release();
      }
    });

  it.each(['supported', 'unsupported'] as const)('retains contributed cancellation %s on the admitted receipt and native signal', async cancellation => {
    const operationId = 'database-operation';
    const runtime = createHostActionOperationRuntime({ machineId: 'machine',
      resolveAccountId: async () => 'account', generateOperationId: () => operationId });
    const entered = createDeferred<AbortSignal>();
    const released = createDeferred<void>();
    const pending = runtime.observePluginExecution({ actionId: 'external.database/read', title: 'Database read',
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', cancellation, presentation: { onStart: 'activity' } }, input: {},
      execute: async ({ signal }) => {
        entered.resolve(signal);
        await released.promise;
        return { ok: true, result: {} };
      } });
    try {
      const signal = await entered.promise;
      expect(await runtime.handlers.getV2({ operationId }))
        .toMatchObject({ kind: 'found', operation: { state: 'running', cancellation } });
      expect(await runtime.handlers.cancel({ operationId }))
        .toEqual({ kind: cancellation === 'supported' ? 'requested' : 'unsupported' });
      expect(signal.aborted).toBe(cancellation === 'supported');
    } finally { released.resolve(); await pending; }
  });

  it.each(['returned', 'thrown'] as const)('projects native contributed settlement unknown alongside %s handler failure without an invalid terminal snapshot', async kind => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'account',
      generateOperationId: () => 'unknown-effect' });
    const failure = { ok: false as const, errorCode: 'post_ack_failed', error: 'A later admitted handler step failed' };
    const thrown = Object.assign(new Error(failure.error), { code: failure.errorCode });
    const observed = runtime.observePluginExecution({ actionId: 'external.native-fixture/download', title: 'Download',
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } }, input: {},
      execute: async ({ operationOwnerUpdate }) => {
        operationOwnerUpdate?.update({ cancellation: 'unsupported', outcome: { ok: false, errorCode: 'indeterminate', error: 'Receiver completion is unknown' } });
        if (kind === 'thrown') throw thrown;
        return failure;
      } });
    if (kind === 'thrown') await expect(observed).rejects.toBe(thrown);
    else await expect(observed).resolves.toEqual(failure);
    const snapshot = runtime.store.get({ accountId: 'account', machineId: 'machine' }, 'unknown-effect');
    expect(ActionOperationSnapshotV1Schema.parse(snapshot)).toMatchObject({ state: 'running', cancellation: 'unsupported',
      observation: { kind: 'outcome_uncertain', code: failure.errorCode } });
  });
  it.each(['failed', 'cancelled', 'unknown', 'later_handler_failure'] as const)(
    'projects native contributed settlement %s only after the entire handler returns', async scenario => {
      const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'account',
        generateOperationId: () => 'native-effect' });
      let finish!: () => void;
      const handlerFinished = new Promise<void>(resolve => { finish = resolve; });
      let settled!: () => void;
      const nativeSettled = new Promise<void>(resolve => { settled = resolve; });
      const result = await runtime.observePluginExecution({ actionId: 'external.native-fixture/download', title: 'Download',
        operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } }, input: {},
        execute: async ({ operationAcceptance, operationOwnerUpdate }) => {
          operationAcceptance?.accept({ status: 'accepted', operationId: 'native-effect' });
          operationOwnerUpdate?.update({ outcome: scenario === 'later_handler_failure'
            ? { ok: true, result: { success: true, status: 'completed' } }
            : { ok: false, errorCode: scenario === 'unknown' ? 'indeterminate' : scenario === 'cancelled' ? 'cancelled' : 'receiver_refused',
                error: 'Native receiver settlement' } });
          settled();
          await handlerFinished;
          return scenario === 'later_handler_failure'
            ? { ok: false, errorCode: 'post_ack_failed', error: 'A later admitted handler step failed' }
            : { ok: true, result: { success: false, status: scenario } };
        } });
      try {
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
        await nativeSettled;
        expect(await runtime.handlers.getV2({ operationId: 'native-effect' })).toMatchObject({ kind: 'found', operation: { state: 'running' } });
        finish();
        const final = await runtime.handlers.getV2({ operationId: 'native-effect', waitForTerminal: true });
        expect(final).toMatchObject({ kind: 'found', operation: scenario === 'unknown'
          ? { state: 'running', observation: { kind: 'outcome_uncertain', code: 'indeterminate' } }
          : scenario === 'cancelled' ? { state: 'cancelled' }
            : { state: 'failed', error: { errorCode: scenario === 'later_handler_failure' ? 'post_ack_failed' : 'receiver_refused' } } });
      } finally { finish(); }
    });
  it('withdraws native Stop after known completion without undoing bytes during later handler work', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'account',
      generateOperationId: () => 'completed-effect' });
    let acknowledge!: () => void;
    let finish!: () => void;
    let completed!: () => void;
    const ack = new Promise<void>(resolve => { acknowledge = resolve; });
    const handlerFinished = new Promise<void>(resolve => { finish = resolve; });
    const nativeCompleted = new Promise<void>(resolve => { completed = resolve; });
    const accepted = await runtime.observePluginExecution({ actionId: 'external.native-fixture/download', title: 'Download',
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } }, input: {},
      execute: async ({ operationAcceptance, operationOwnerUpdate, signal }) => {
        operationOwnerUpdate?.update({ cancellation: 'supported' });
        operationAcceptance?.accept({ status: 'accepted', operationId: 'completed-effect' });
        await ack;
        operationOwnerUpdate?.update({ cancellation: 'unsupported', outcome: { ok: true, result: { success: true, status: 'completed' } } });
        completed();
        await handlerFinished;
        expect(signal.aborted).toBe(false);
        return { ok: true, result: { success: true, status: 'completed' } };
      } });
    try {
      expect(accepted).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(await runtime.handlers.getV2({ operationId: 'completed-effect' }))
        .toMatchObject({ kind: 'found', operation: { state: 'running', cancellation: 'supported' } });
      acknowledge();
      await nativeCompleted;
      expect(await runtime.handlers.cancel({ operationId: 'completed-effect' })).toEqual({ kind: 'unsupported' });
      finish();
      expect(await runtime.handlers.getV2({ operationId: 'completed-effect', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: { state: 'succeeded', result: { status: 'completed' } } });
    } finally { acknowledge(); finish(); }
  });
  // Open's native registrar owns observation across direct and relay calls;
  // its composed settlement keeper exercises this same outer adapter. Finite
  // Project work opens its operation in its own owner after placement review.
  it.each(listActionSpecs().filter(spec => spec.operation && spec.id !== 'projects.open' && spec.id !== 'localServices.launcher.start'
    && !isProjectFiniteActionIdV1(spec.id)).map(spec => spec.id))(
    'supplies the incumbent runner acceptance to the admitted %s effect', async actionId => {
      const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'requester',
        generateOperationId: () => 'replayed-operation' });
      const result = await runtime.runActionOperation({ actionId,
        input: actionId === 'session.spawn_new' ? createPreparedSessionStart('original-request') : {}, context: { actionRequestId: 'original-request' },
        execute: async context => {
          expect(context.operationAcceptance).toMatchObject({ actionId, operationId: 'replayed-operation' });
          // Nested adapters consume that same acceptance instead of opening a second operation.
          return runtime.runActionOperation({ actionId, input: {}, context, execute: async current => {
            expect(current.operationAcceptance).toBe(context.operationAcceptance);
            return { ok: true, result: { completed: true } };
          } });
        } });
      expect(result).toEqual({ ok: true, result: { completed: true } });
      expect(runtime.store.list({ accountId: 'requester', machineId: 'machine' }).items)
        .toMatchObject([{ operationId: 'replayed-operation', actionId, requestId: 'original-request', state: 'succeeded' }]);
      expect(await runtime.runner.waitForTerminal({ accountId: 'requester', machineId: 'machine' }, 'replayed-operation'))
        .toMatchObject({ state: 'succeeded', result: { completed: true } });
    });
  it('offers Stop for machine setup without settling until its process owner observes exit', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'owner', generateOperationId: () => 'setup' });
    let exited!: () => void;
    const exit = new Promise<void>(resolve => { exited = resolve; });
    let stopRequested = false;
    let started!: () => void;
    const start = new Promise<void>(resolve => { started = resolve; });
    const request = runtime.observeExecution({ actionId: 'machines.setup.apply', input: { homeId: 'home', machineId: 'guest', targets: [{
      homeId: 'home', machineId: 'guest', desiredRevision: 0, recipePlans: [], sources: [
      { kind: 'accountPreset', presetId: 'preset', presetRevision: 1, contentEncryptionMode: 'plain' as const, setup: { scripts: [{ body: 'echo retained', affects: 'none' }],  } },
      { kind: 'direct', setup: {} },
    ] }] },
      actionRequestId: 'setup-request', execute: async ({ signal, operationOwnerUpdate }) => {
        operationOwnerUpdate.update({ state: 'running', domainRef: { kind: 'machineSetup', serverId: 'home', machineId: 'guest', preset: { id: 'preset', revision: 1 }, terminalId: 'actual-terminal' } });
        // Only physical process exit is substituted. Real host runner/store
        // owns the cancellation signal and cannot turn Stop into settlement.
        signal.addEventListener('abort', () => { stopRequested = true; }, { once: true });
        started(); await exit;
        return signal.aborted ? { ok: false, errorCode: 'cancelled', error: 'cancelled' } : { ok: true, result: { operationId: 'setup', terminalId: 'actual-terminal' } };
      } });
    await start;
    try {
      expect(await runtime.handlers.cancel({ operationId: 'setup' })).toEqual({ kind: 'requested' });
      expect(stopRequested).toBe(true);
      expect(await runtime.handlers.getV2({ operationId: 'setup' })).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      exited(); await request;
      expect(await runtime.handlers.getV2({ operationId: 'setup', waitForTerminal: true })).toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
    } finally { exited(); await request; }
  });
  it('does not project an unknown machine setup process outcome as terminal failure', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'owner', generateOperationId: () => 'uncertain-setup' });
    expect(await runtime.observeExecution({ actionId: 'machines.setup.apply', input: {}, actionRequestId: 'setup-request',
      execute: async ({ operationOwnerUpdate }) => {
        operationOwnerUpdate.update({ state: 'running', domainRef: { kind: 'machineSetup', serverId: 'home', machineId: 'guest',
          preset: { id: 'preset', revision: 1 }, terminalId: 'actual-terminal' } });
        // Native terminal supervision is the system boundary. An unavailable
        // exit observation is not proof that the owned process stopped.
        return { ok: false, errorCode: 'outcome_uncertain', error: 'outcome_uncertain' };
      } })).toMatchObject({ ok: false, errorCode: 'outcome_uncertain' });
    expect(await runtime.handlers.getV2({ operationId: 'uncertain-setup' })).toMatchObject({ kind: 'found', operation: {
      state: 'running', observation: { kind: 'outcome_uncertain', code: 'outcome_uncertain' }, domainRef: { kind: 'machineSetup', terminalId: 'actual-terminal' } } });
  });
  it('keeps ordinary pending Session creation unconfirmed and re-enters its same request with resume-only admission', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'actual-spawn-operation' });
    const nativeModes: Array<boolean | undefined> = [];
    // The native Session creation/nonce transport is the system boundary. The
    // actual Action executor, admission, operation identity and store stay real.
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      sessionSpawnNew: async (input): Promise<import('@happier-dev/protocol').SessionSpawnNewResultV1> => {
      nativeModes.push(input.resumeActionRequest);
      return input.resumeActionRequest ? { type: 'success', disposition: 'rejoined', sessionId: 'actual-session',
        executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
        initialInput: { status: 'notRequested' } } : { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' };
    } });
    const input = { executionTarget: { serverId: 'home', machineId: 'guest' }, directory: { kind: 'managed' as const },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'coding' } } };
    const invoke = () => runtime.observeExecution({ actionId: 'session.spawn_new', input, actionRequestId: 'original-creation',
      execute: context => executor.execute('session.spawn_new', input, { ...context, surface: 'cli', authority: 'present_user',
        presentUserConfirmation: { actionId: 'session.spawn_new' } }) });
    expect(await invoke()).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'unknown' } });
    const pendingOperation = await runtime.handlers.getV2({ operationId: 'actual-spawn-operation' });
    expect(pendingOperation, JSON.stringify(pendingOperation)).toMatchObject({ kind: 'found', operation: {
      state: 'running', requestId: 'original-creation', domainRef: { kind: 'spawnAttempt', id: 'original-creation' },
      observation: { kind: 'outcome_uncertain', code: 'outcome_uncertain' },
    } });
    expect(await invoke()).toMatchObject({ ok: true, result: { type: 'success', disposition: 'rejoined', sessionId: 'actual-session' } });
    expect(nativeModes).toEqual([undefined, true]);
    expect(await runtime.handlers.getV2({ operationId: 'actual-spawn-operation' })).toMatchObject({ kind: 'found', operation: {
      state: 'succeeded', result: { type: 'success', sessionId: 'actual-session' },
      domainRef: { kind: 'spawnAttempt', id: 'original-creation', destinationSessionId: 'actual-session' },
    } });
    expect(runtime.store.get({ accountId: 'requester', machineId: 'guest' }, 'actual-spawn-operation'))
      .not.toHaveProperty('observation');
  });
  it('settles a cancelled pending Session spawn through the operation cancellation entry point', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'cancelled-spawn', supportsCoreCancellation: () => true });
    let admitted!: () => void;
    const started = new Promise<void>(resolve => { admitted = resolve; });
    const input = { executionTarget: { serverId: 'home', machineId: 'guest' }, directory: { kind: 'managed' as const },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'coding' } } };
    const execution = runtime.observeExecution({ actionId: 'session.spawn_new', input, actionRequestId: 'cancelled-creation',
      // Construct the operation owner's typed completion input; cancellation
      // request, receipt transition and RPC projection stay real.
      execute: async ({ signal }) => {
        admitted();
        await new Promise<void>(resolve => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { ok: true, result: { type: 'error', code: 'cancelled', retryable: true } };
      } });
    await started;
    expect(await runtime.handlers.cancel({ operationId: 'cancelled-spawn' })).toEqual({ kind: 'requested' });
    expect(await execution).toMatchObject({ ok: true, result: { type: 'error', code: 'cancelled' } });
    const cancelled = await runtime.handlers.getV2({ operationId: 'cancelled-spawn' });
    expect(cancelled).toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
    if (cancelled.kind !== 'found') throw new Error('Expected the cancelled operation');
    expect(cancelled.operation).not.toHaveProperty('result');
    expect(await runtime.handlers.cancel({ operationId: 'cancelled-spawn' })).toEqual({ kind: 'already_settled' });
  });
  it.each(['born', 'pending', 'refused', 'cancelled'] as const)('observes uncertain Session birth on retirement and read: %s', async outcome => {
    const published: number[] = [];
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      publishSnapshot: snapshot => { published.push(snapshot.revision); },
      generateOperationId: () => 'birth-observation' });
    let visible = false;
    let reads = 0;
    let launches = 0;
    const input = { executionTarget: { serverId: 'home', machineId: 'guest' }, directory: { kind: 'managed' as const },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'coding' } } };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionSpawnNew: async native => {
      launches += 1;
      native.context?.operationAcceptance?.observeSessionBirth?.(async () => {
        reads += 1;
        if (!visible || outcome === 'pending') return null;
        if (outcome === 'refused') return { type: 'error', code: 'spawn_failed', retryable: false };
        if (outcome === 'cancelled') return { type: 'error', code: 'cancelled', retryable: true };
        return { type: 'success', disposition: 'rejoined', sessionId: 'born-before-failed-turn',
          executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
          initialInput: { status: 'notRequested' } };
      });
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' };
    } });
    await runtime.observeExecution({ actionId: 'session.spawn_new', input, actionRequestId: 'lost-birth-response',
      execute: context => executor.execute('session.spawn_new', input, { ...context, surface: 'cli', authority: 'present_user',
        presentUserConfirmation: { actionId: 'session.spawn_new' } }) });
    expect(reads).toBe(1);
    const beforeRead = published.length;
    visible = true;
    const [read, legacy] = await Promise.all([runtime.handlers.getV2({ operationId: 'birth-observation' }),
      runtime.handlers.get({ operationId: 'birth-observation' })]);
    expect(read).toMatchObject({ kind: 'found', operation: {
      state: outcome === 'born' ? 'succeeded' : outcome === 'refused' ? 'failed' : outcome === 'cancelled' ? 'cancelled' : 'running',
      ...(outcome === 'born' ? { result: { sessionId: 'born-before-failed-turn' },
        domainRef: { kind: 'spawnAttempt', id: 'lost-birth-response', destinationSessionId: 'born-before-failed-turn' } } : {}),
    } });
    expect(reads).toBe(2);
    expect(launches).toBe(1);
    if (outcome === 'born' && read.kind === 'found') {
      expect(published.slice(beforeRead)).toEqual([read.operation.revision]);
      expect(predecessorOperationGet.parse(legacy)).toMatchObject({ kind: 'found', operation: {
        state: 'succeeded', revision: read.operation.revision, domainRef: { kind: 'spawnAttempt', id: 'lost-birth-response' },
      } });
    }
    if (outcome !== 'pending') {
      await runtime.handlers.getV2({ operationId: 'birth-observation' });
      expect(reads).toBe(2);
    }
  });
  it('ends a stopped Session start as cancelled, for its caller and everyone else, when its launch ends', async () => {
    let published: unknown;
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      publishSnapshot: snapshot => { published = snapshot; },
      generateOperationId: () => 'stopped-start', supportsCoreCancellation: () => true });
    const input = { executionTarget: { serverId: 'home', machineId: 'guest' }, directory: { kind: 'managed' as const },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'coding' } } };
    let endLaunch!: () => void;
    const launchEnded = new Promise<void>(resolve => { endLaunch = resolve; });
    let ended = false;
    let submitted!: () => void;
    const launched = new Promise<void>(resolve => { submitted = resolve; });
    const setup = { kind: 'projectCommand' as const, purpose: 'setup' as const, serverId: 'home', machineId: 'guest',
      workspaceRefId: 'checkout', cwd: '/repo' };
    const start = runtime.observeExecution({ actionId: 'session.spawn_new', input, actionRequestId: 'stopped-start-request',
      execute: async ({ signal, operationAcceptance, operationOwnerUpdate }) => {
        operationAcceptance!.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId: 'created-session' });
        operationOwnerUpdate!.update({ domainRef: setup });
        operationAcceptance!.observeSessionBirth!(async (launchEndTimeoutMs = 0) => {
          if (launchEndTimeoutMs > 0) await launchEnded;
          return ended ? { type: 'error', code: 'cancelled', retryable: true, sessionId: 'created-session' } : null;
        });
        const stopped = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        submitted();
        await stopped;
        return { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' } };
      } });
    await launched;
    expect(await runtime.handlers.cancel({ operationId: 'stopped-start' })).toEqual({ kind: 'requested' });
    // The setup is still stopping: a read answers at once and claims no end.
    expect(await runtime.handlers.getV2({ operationId: 'stopped-start' })).toMatchObject({ kind: 'found', operation: { state: 'running' } });
    ended = true;
    endLaunch();
    expect(await start).toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(published).toMatchObject({ state: 'cancelled', domainRef: { destinationSessionId: 'created-session' } });
  });
  it.each(['opted', 'terminal'] as const)('selects committed Session acceptance separately for every observer when the first caller is %s', async first => {
    const runtime = createHostActionOperationRuntime({ serverId: 'home', machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'committed-spawn-operation' });
    const input = { creationKey: 'committed-creation', executionTarget: { serverId: 'home', machineId: 'guest' },
      directory: { kind: 'managed' as const }, agentTarget: { kind: 'agent' as const,
        identity: { pluginId: 'acme.agent', localId: 'coding' } }, initialInput: { text: 'One owned input' } };
    let release!: () => void;
    const completion = new Promise<void>(resolve => { release = resolve; });
    let accepted!: () => void;
    const acceptance = new Promise<void>(resolve => { accepted = resolve; });
    let executions = 0;
    let admissions = 0;
    const execute: Parameters<typeof runtime.observeExecution>[0]['execute'] = async ({ operationAcceptance }) => {
      executions += 1;
      operationAcceptance!.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId: 'created-session' });
      accepted();
      await completion;
      admissions += 1;
      return { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'created-session',
        executionTarget: input.executionTarget, organizationPlacement: { sectionId: null, tagIds: [] },
        initialInput: { status: 'accepted', localId: 'original-owned-input' } } };
    };
    const observed: Record<string, unknown> = {};
    const invoke = (name: string, opted: boolean) => runtime.observeExecution({ actionId: 'session.spawn_new',
      sessionId: 'requesting-session',
      input: { ...input, ...(opted ? { observeSessionCommit: true } : {}) }, actionRequestId: input.creationKey,
      execute }).then(value => { observed[name] = value; return value; });
    const original = invoke('first', first === 'opted');
    try {
      await acceptance;
      const terminal = invoke('terminal', false);
      const opted = invoke('opted', true);
      // Drain only the in-process promise chain: no periodic operation reads.
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(observed.opted).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'accepted',
        sessionId: 'created-session', operation: { serverId: 'home', machineId: 'guest', operationId: 'committed-spawn-operation' } } });
      const receipt = observed.opted;
      if (!receipt || typeof receipt !== 'object') throw new Error('Expected committed receipt');
      expect(preObservationSpawnResult.safeParse(Reflect.get(receipt, 'result')).success).toBe(false);
      expect(observed).not.toHaveProperty('terminal');
      if (first === 'terminal') expect(observed).not.toHaveProperty('first');
      expect(executions).toBe(1);
      expect(admissions).toBe(0);
      const scope = { accountId: 'requester', machineId: 'guest', sessionId: 'requesting-session' };
      const committed = runtime.store.get(scope, 'committed-spawn-operation');
      expect(committed).toMatchObject({ state: 'running',
        scope: { sessionId: 'requesting-session' },
        domainRef: { kind: 'spawnAttempt', id: 'committed-creation', destinationSessionId: 'created-session' } });
      if (!committed) throw new Error('Expected committed Session');
      const observedRevisions: number[] = [];
      const unsubscribe = runtime.store.subscribe(() => {
        const snapshot = runtime.store.get(scope, committed.operationId);
        if (snapshot) observedRevisions.push(snapshot.revision);
      });
      const next = runtime.runner.waitForTerminal(scope, committed.operationId, undefined, { sinceRevision: committed.revision });
      release();
      await expect(terminal).resolves.toMatchObject({ ok: true, result: { type: 'success',
        initialInput: { status: 'accepted', localId: 'original-owned-input' } } });
      const legacyResult = await terminal;
      if (!legacyResult.ok) throw new Error('Expected legacy terminal result');
      expect(preObservationSpawnResult.parse(legacyResult.result)).toMatchObject({ type: 'success', sessionId: 'created-session' });
      await opted;
      await original;
      unsubscribe();
      const settled = await next;
      expect(settled).toMatchObject({
        state: 'succeeded', revision: committed.revision + 1, scope: { sessionId: 'requesting-session' },
        domainRef: { kind: 'spawnAttempt', id: 'committed-creation', destinationSessionId: 'created-session', firstTurnLocalId: 'original-owned-input' },
      });
      expect(observedRevisions).toEqual([committed.revision + 1]);
      expect(await runtime.handlers.getV2({ operationId: committed.operationId })).toEqual({ kind: 'found', operation: settled });
      expect(predecessorOperationGet.parse(await runtime.handlers.get({ operationId: 'committed-spawn-operation' })))
        .toMatchObject({ kind: 'found', operation: { revision: committed.revision + 1, state: 'succeeded',
          domainRef: { kind: 'spawnAttempt', id: 'committed-creation' } } });
      expect(admissions).toBe(1);
      expect(executions).toBe(1);
    } finally { release(); await original; }
  });
  it('keeps naming the started Session while its Project setup is what the start is doing', async () => {
    const runtime = createHostActionOperationRuntime({ serverId: 'home', machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'setup-start' });
    const input = { creationKey: 'setup-creation', executionTarget: { serverId: 'home', machineId: 'guest' },
      directory: { kind: 'managed' as const }, agentTarget: { kind: 'agent' as const,
        identity: { pluginId: 'acme.agent', localId: 'coding' } } };
    const setup = { kind: 'projectCommand' as const, purpose: 'setup' as const, serverId: 'home', machineId: 'guest',
      workspaceRefId: 'checkout', cwd: '/repo' };
    let release!: () => void;
    const completion = new Promise<void>(resolve => { release = resolve; });
    let published!: () => void;
    const setupPublished = new Promise<void>(resolve => { published = resolve; });
    const start = runtime.observeExecution({ actionId: 'session.spawn_new', input, actionRequestId: input.creationKey,
      execute: async ({ operationAcceptance, operationOwnerUpdate }) => {
        operationAcceptance!.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId: 'created-session' });
        operationOwnerUpdate!.update({ domainRef: setup });
        operationOwnerUpdate!.update({ domainRef: { ...setup, terminalId: 'setup-output' } });
        published();
        await completion;
        return { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'created-session',
          executionTarget: input.executionTarget, organizationPlacement: { sectionId: null, tagIds: [] },
          initialInput: { status: 'notRequested' } } };
      } });
    try {
      await setupPublished;
      expect(await runtime.handlers.getV2({ operationId: 'setup-start' })).toMatchObject({ kind: 'found', operation: {
        state: 'running', domainRef: { ...setup, terminalId: 'setup-output', destinationSessionId: 'created-session' } } });
    } finally { release(); await start; }
    expect(await runtime.handlers.getV2({ operationId: 'setup-start' })).toMatchObject({ kind: 'found', operation: {
      state: 'succeeded', domainRef: { ...setup, terminalId: 'setup-output', destinationSessionId: 'created-session' } } });
  });
  it('keeps one keyed Session creation call attached after acceptance until its operation settles', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'settling-spawn-operation' });
    let release!: () => void;
    const completion = new Promise<void>(resolve => { release = resolve; });
    let accepted!: () => void;
    const acceptance = new Promise<void>(resolve => { accepted = resolve; });
    let returned = false;
    const request = runtime.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('one-call-creation'), actionRequestId: 'one-call-creation',
      execute: async ({ operationAcceptance }) => {
        operationAcceptance!.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' });
        accepted();
        await completion;
        return { ok: true as const, result: { type: 'success' as const, disposition: 'created' as const,
          sessionId: 'created-session', executionTarget: { serverId: 'home', machineId: 'guest' },
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' as const } } };
      } }).then(result => { returned = true; return result; });

    await acceptance;
    await Promise.resolve();
    expect(returned).toBe(false);
    expect(runtime.store.get({ accountId: 'requester', machineId: 'guest' }, 'settling-spawn-operation'))
      .toMatchObject({ state: 'running', requestId: 'one-call-creation' });

    release();
    await expect(request).resolves.toMatchObject({ ok: true, result: {
      type: 'success', disposition: 'created', sessionId: 'created-session',
    } });
    expect(runtime.store.get({ accountId: 'requester', machineId: 'guest' }, 'settling-spawn-operation'))
      .toMatchObject({ state: 'succeeded', result: { type: 'success', sessionId: 'created-session' } });
  });
  it('lets a reconnected Home observe the original signed start through first-input submission', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester' });
    const binding = { accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: 'home',
      principalId: 'principal', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1, accountEncryptionMode: 'plain',
      installationId: 'installation', actionId: 'session.spawn_new', requestId: 'reconnecting-start',
      target: { kind: 'machine', machineId: 'guest' }, machineId: 'guest', requestEnvelopeDigest: 'a'.repeat(43) } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'test-proof', binding });
    const admitted = createDeferred<void>();
    const release = createDeferred<void>();
    const originalSocket = new AbortController();
    const finish = { ok: true as const, result: { type: 'success', disposition: 'created', sessionId: 'committed-session',
      executionTarget: { serverId: 'home', machineId: 'guest' }, organizationPlacement: { sectionId: null, tagIds: [] },
      initialInput: { status: 'accepted', localId: 'original-first-input' } } };
    const launch = vi.fn(async () => { admitted.resolve(); await release.promise; return finish; });
    const original = runtime.observeExecution({ actionId: 'session.spawn_new', actionRequestId: binding.requestId,
      input: createPreparedSessionStart(binding.requestId), execute: launch,
      rpcContext: { signal: originalSocket.signal, externalActionExecutionAuthorization: authorization } });
    try {
      await admitted.promise;
      originalSocket.abort();
      await expect(original).rejects.toHaveProperty('name', 'AbortError');
      expect(await runtime.observeSignedSessionStart({ ...binding, requestEnvelopeDigest: 'b'.repeat(43) })).toBeNull();
      expect(await runtime.observeSignedSessionStart({ ...binding, accountId: 'other-person' })).toBeNull();
      const newSocket = new AbortController();
      const detached = runtime.observeSignedSessionStart(binding, newSocket.signal);
      newSocket.abort();
      await expect(detached).rejects.toHaveProperty('name', 'AbortError');
      const observer = runtime.observeSignedSessionStart(binding);
      release.resolve();
      await expect(observer).resolves.toEqual(finish);
      await expect(runtime.observeSignedSessionStart(binding)).resolves.toEqual(finish);
      expect(launch).toHaveBeenCalledTimes(1);
    } finally { release.resolve(); await original.catch(() => undefined); }
  });
  it('gives each reviewer of one signed second opinion its own start, and a repeated one the same start', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester' });
    const started: unknown[] = [];
    const start = (place: string, rootActionId: string, actionRequestId: string) => {
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'test-proof', binding: {
        accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: 'home', principalId: 'principal', credentialId: 'credential',
        grant: API_TOKEN_FULL_GRANT_V1, accountEncryptionMode: 'plain', installationId: 'installation', actionId: rootActionId, requestId: actionRequestId,
        target: { kind: 'machine', machineId: 'guest' }, machineId: 'guest', requestEnvelopeDigest: 'a'.repeat(43) } });
      return runtime.observeExecution({ actionId: 'session.spawn_new', actionRequestId, input: createPreparedSessionStart(place),
        rpcContext: { externalActionExecutionAuthorization: authorization },
        execute: async context => { started.push([place, context.actionRequestId]); return { ok: true as const, result: {
          type: 'success' as const, disposition: 'created' as const, sessionId: `session-${place}`, executionTarget: { serverId: 'home', machineId: 'guest' },
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' as const } } }; } });
    };
    for (const place of ['first', 'second', 'first']) {
      expect(await start(place, 'discussion.second_opinion.start', 'ask')).toMatchObject({ ok: true, result: { sessionId: `session-${place}` } });
    }
    // The signed request itself is still the Ask.
    expect(started).toEqual([['first', 'ask'], ['second', 'ask']]);
    expect(await start('first', 'session.spawn_new', 'press')).toMatchObject({ ok: true });
    expect(await start('second', 'session.spawn_new', 'press')).toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
  });
  it('propagates a terminal-only pre-acceptance failure without creating an orphan rejected observer', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'precommit-failure' });
    const failure = new Error('Home commit refused');
    const unhandled: unknown[] = [];
    const observeRejection = (error: unknown) => { unhandled.push(error); };
    process.on('unhandledRejection', observeRejection);
    try {
      await expect(runtime.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('refused-before-commit'),
        execute: async () => { throw failure; } })).rejects.toBe(failure);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      expect(runtime.store.get({ accountId: 'requester', machineId: 'guest' }, 'precommit-failure')).toMatchObject({ state: 'failed' });
    } finally { process.removeListener('unhandledRejection', observeRejection); }
  });
  it.each(['agent_isolation_unavailable', 'provider.launch.refusal.'.repeat(12)])(
    'returns a terminal Session creation refusal after acceptance instead of swallowing it as pending (%s)', async cause => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'refused-spawn-operation' });
    let release!: () => void;
    const completion = new Promise<void>(resolve => { release = resolve; });
    let accepted!: () => void;
    const acceptance = new Promise<void>(resolve => { accepted = resolve; });
    const refusal = { type: 'error' as const, code: 'spawn_failed' as const, retryable: false, sessionId: 'refused-session',
      launchError: { kind: 'launch_error' as const, code: cause, message: cause } };
    let executions = 0;
    const request = runtime.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('refused-creation'), actionRequestId: 'refused-creation',
      execute: async ({ operationAcceptance }) => {
        executions++;
        operationAcceptance!.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' });
        accepted();
        await completion;
        return { ok: true as const, result: refusal };
      } });

    await acceptance;
    release();
    await expect(request).resolves.toEqual({ ok: true, result: refusal });
    expect(await runtime.handlers.getV2({ operationId: 'refused-spawn-operation' }))
      .toMatchObject({ kind: 'found', operation: { state: 'failed',
        error: { errorCode: 'spawn_failed' }, result: refusal,
        domainRef: { kind: 'spawnAttempt', id: 'refused-creation', destinationSessionId: 'refused-session' } } });
    expect(await runtime.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('refused-creation'), actionRequestId: 'refused-creation',
      execute: async () => { executions++; return { ok: true, result: refusal }; } }))
      .toMatchObject({ ok: false, errorCode: 'spawn_failed', error: refusal.launchError.message, details: refusal });
    expect(executions, 'A non-retryable refusal is observed without another launch').toBe(1);
  });
  it('retains the Session host reset cause on the terminal operation error', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'host-reset-operation' });
    const actionCause = { phase: 'session_host.admission', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
    const launchError = { kind: 'launch_error', code: 'ECONNRESET', message: 'Session host admission failed',
      failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause } } as const;
    const result = { type: 'error', code: 'spawn_failed', retryable: true, launchError } as const;
    await runtime.observeExecution({ actionId: 'session.spawn_new', input: createPreparedSessionStart('host-reset-start'), actionRequestId: 'host-reset-start',
      execute: async ({ operationAcceptance }) => {
        operationAcceptance!.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' });
        return { ok: true, result };
      } });
    expect(await runtime.handlers.getV2({ operationId: 'host-reset-operation' })).toMatchObject({ kind: 'found',
      operation: { state: 'failed', error: { errorCode: 'spawn_failed', failureCause: actionCause },
        result: { ...result, failureCause: actionCause } } });
  });
  it('releases an aborted Session creation waiter without cancelling or duplicating its keyed operation', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'detached-spawn-operation' });
    const caller = new AbortController();
    const disconnect = new Error('caller disconnected');
    let release!: () => void;
    const completion = new Promise<void>(resolve => { release = resolve; });
    let accepted!: () => void;
    const acceptance = new Promise<void>(resolve => { accepted = resolve; });
    let executions = 0;
    const execute = async ({ operationAcceptance }: Parameters<Parameters<typeof runtime.observeExecution>[0]['execute']>[0]) => {
      executions += 1;
      operationAcceptance!.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' });
      accepted();
      await completion;
      return { ok: true as const, result: { type: 'success' as const, disposition: 'created' as const,
        sessionId: 'created-session', executionTarget: { serverId: 'home', machineId: 'guest' },
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' as const } } };
    };
    const input = createPreparedSessionStart('detached-creation');
    const request = runtime.observeExecution({ actionId: 'session.spawn_new', input,
      actionRequestId: input.creationKey, rpcContext: { signal: caller.signal }, execute });
    let detached = false;
    void request.catch(() => { detached = true; });
    try {
      await acceptance;
      caller.abort(disconnect);
      await vi.waitFor(() => expect(detached).toBe(true));
      await expect(request).rejects.toBe(disconnect);
      expect(runtime.store.get({ accountId: 'requester', machineId: 'guest' }, 'detached-spawn-operation'))
        .toMatchObject({ state: 'running', requestId: input.creationKey });

      const retry = runtime.observeExecution({ actionId: 'session.spawn_new', input,
        actionRequestId: input.creationKey, execute });
      release();
      await expect(retry).resolves.toMatchObject({ ok: true, result: {
        type: 'success', disposition: 'created', sessionId: 'created-session',
      } });
      expect(executions).toBe(1);
    } finally {
      release();
      await request.catch(() => undefined);
    }
  });
  it('retries a Discussion birth after HTTP 503 through the same ordinary creator instead of replaying its failed result forever', async () => {
    let operationSequence = 0;
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'owner',
      generateOperationId: () => `discussion-birth-operation-${++operationSequence}` });
    const input = { creationKey: 'participant-slot', executionTarget: { serverId: 'home', machineId: 'guest' },
      directory: { kind: 'managed' as const },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      discussionParticipant: { discussionId: 'discussion', participantSlotId: 'participant-slot' }, initialTriggers: [],
      connectedServices: { v: 2 as const, bindingsByServiceId: {} }, memoryEnabled: false };
    let available = false;
    let committed: Record<string, unknown> | null = null;
    let nativeStarts = 0;
    const creationTags: string[] = [];
    resetServerFeaturesClientForTests();
    // HTTP and the native machine transport are the only replaced boundaries;
    // Action admission, operation custody, birth metadata and creator stay real.
    vi.stubGlobal('fetch', vi.fn(async value => String(value).endsWith('/v1/features')
      ? Response.json({ features: {}, capabilities: { encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } })
      : Response.json({ id: 'owner' })));
    vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/v1/access-keys/')
      ? { status: 200, data: { accessKey: 'existing' } }
      : { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } });
    vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      if (String(url).endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: committed ? [committed] : [] } };
      if (!String(url).endsWith('/v1/sessions')) throw new Error(`Unexpected birth HTTP request ${url}`);
      const body = raw as ReturnType<typeof buildSessionMetadataEnvelopeCreateFields> & { tag: string };
      creationTags.push(body.tag);
      if (!available) return { status: 503, data: { error: 'database_transaction_conflict_exhausted' } };
      expect(committed).toBeNull();
      committed = { id: 'backing-session', seq: 0, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        metadataLayoutVersion: body.metadataLayoutVersion, metadata: body.sharedMetadata.ciphertext,
        ownerMetadata: body.ownerMetadata, metadataVersion: 1, encryptionMode: 'plain',
        agentState: null, agentStateVersion: 0, dataEncryptionKey: null, share: null };
      return { status: 200, data: { session: committed, created: true } };
    });
    try {
      const executor = createActionExecutor({ ...createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
        sessionId: 'cli-global', mode: 'plain', ctx: null, rawSession: {}, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
        sessionSpawnDirectTargetTransport: { machineId: 'guest',
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
          prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'managed', directoryCreationRequired: false, checkout: null }),
          spawnedSession: { spawn: async request => {
            expect(committed).not.toBeNull();
            expect(request).toMatchObject({ existingSessionId: 'backing-session' });
            expect(request).not.toHaveProperty('pendingFirstInput');
            nativeStarts++;
            return { type: 'success', sessionId: 'backing-session' };
          }, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
        } }), machinesAgentsList: codexProbeNotRegistered });
      const invoke = (value = input) => runtime.observeExecution({ actionId: 'session.spawn_new', input: value,
        actionRequestId: input.creationKey, execute: context => executor.execute('session.spawn_new', value,
          { ...context, surface: 'cli', authority: 'present_user', serverId: 'home', presentUserConfirmation: { actionId: 'session.spawn_new' } }) });
      expect(await invoke()).toMatchObject({ ok: false, errorCode: 'spawn_failed', details: { type: 'error', code: 'spawn_failed', retryable: true,
        launchError: { message: 'Unexpected status from /v1/sessions: 503' } } });
      expect(committed).toBeNull();
      expect(nativeStarts).toBe(0);
      expect(creationTags).toHaveLength(1);
      const firstReceipt = runtime.store.get({ accountId: 'owner', machineId: 'guest' }, 'discussion-birth-operation-1');
      expect(firstReceipt).toMatchObject({ state: 'failed', result: { type: 'error', retryable: true } });
      expect(await invoke({ ...input, memoryEnabled: true })).toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
      expect(creationTags).toHaveLength(1);
      available = true;
      const completed = await invoke();
      expect(completed).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'backing-session' } });
      expect(creationTags).toHaveLength(2);
      expect(new Set(creationTags).size).toBe(1);
      expect(nativeStarts).toBe(1);
      // The replay returns the settled receipt; policy notices belong to the call that ran the policy.
      expect(await invoke()).toEqual({ ok: true, result: completed.ok ? completed.result : undefined });
      expect(creationTags).toHaveLength(2);
      expect(nativeStarts).toBe(1);
      expect(runtime.store.get({ accountId: 'owner', machineId: 'guest' }, 'discussion-birth-operation-1')).toEqual(firstReceipt);
      expect(runtime.store.list({ accountId: 'owner', machineId: 'guest' }).items).toHaveLength(2);
    } finally {
      vi.restoreAllMocks(); vi.unstubAllGlobals(); resetServerFeaturesClientForTests();
    }
  });
  it('explicitly retries ordinary creation failures with the same native nonce without replaying the failed receipt', async () => {
    let operationSequence = 0;
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'owner',
      generateOperationId: () => `ordinary-birth-operation-${++operationSequence}` });
    const input = { creationKey: 'ordinary-creation', executionTarget: { serverId: 'home', machineId: 'guest' },
      directory: { kind: 'managed' as const },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      initialTriggers: [], connectedServices: { v: 2 as const, bindingsByServiceId: {} }, memoryEnabled: false };
    const credentials = { token: 'token', encryption: null } as const;
    const coalescer = createSpawnRequestCoalescer();
    let committed: ReturnType<typeof createCurrentSessionProjectionRecordFixture> | null = null;
    let nativeStarts = 0;
    const nativeAdmissions: Array<{ tag: string | undefined; nonce: string | undefined }> = [];
    resetServerFeaturesClientForTests();
    // The native machine adapter and HTTP are genuine boundaries. The ordinary
    // Action creator and daemon's existing nonce coalescer are not substituted.
    vi.stubGlobal('fetch', vi.fn(async value => String(value).endsWith('/v1/features')
      ? Response.json({ features: {}, capabilities: { encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } })
      : Response.json({ id: 'owner' })));
    vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/v2/sessions/')
      ? { status: 200, data: { session: committed } }
      : { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } });
    vi.spyOn(axios, 'post').mockImplementation(async url => {
      if (String(url).endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: committed ? [committed] : [] } };
      throw new Error(`Unexpected ordinary birth HTTP request ${url}`);
    });
    try {
      const executor = createActionExecutor({ ...createCliActionDeps({ token: 'token', credentials,
        sessionId: 'cli-global', mode: 'plain', ctx: null, rawSession: {}, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
        sessionSpawnDirectTargetTransport: { machineId: 'guest',
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
          prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'managed', directoryCreationRequired: false, checkout: null }),
          spawnedSession: { spawn: request => coalescer.run(computeDaemonSpawnRequestKey(request), async () => {
            nativeAdmissions.push({ tag: request.sessionCreationTag, nonce: request.spawnNonce });
            if (nativeAdmissions.length === 1) return { type: 'error', errorCode: 'SPAWN_FAILED',
              errorMessage: 'Unexpected status from /v1/sessions: 503' };
            expect(committed).toBeNull();
            const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
              storedContentMode: 'plain', agentState: null,
              metadata: buildCommittedLaunchMetadata({ options: request, directory: '/repo' }) });
            committed = createCurrentSessionProjectionRecordFixture({ id: 'ordinary-session', encryptionMode: 'plain', share: null,
              effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
              metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
              ownerMetadata: fields.ownerMetadata, dataEncryptionKey: null });
            nativeStarts++;
            return { type: 'success', sessionId: committed.id, sessionCreationOutcome: {
              disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
          }), resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
        } }), machinesAgentsList: codexProbeNotRegistered });
      const invoke = () => runtime.observeExecution({ actionId: 'session.spawn_new', input, actionRequestId: input.creationKey,
        execute: context => executor.execute('session.spawn_new', input, { ...context, surface: 'cli', authority: 'present_user',
          serverId: 'home', presentUserConfirmation: { actionId: 'session.spawn_new' } }) });
      expect(await invoke()).toMatchObject({ ok: false, errorCode: 'spawn_failed',
        details: { type: 'error', code: 'spawn_failed', retryable: true } });
      expect(nativeStarts).toBe(0);
      const completed = await invoke();
      expect(completed).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'ordinary-session' } });
      expect(nativeAdmissions).toHaveLength(2);
      expect(nativeAdmissions[0]?.nonce).toBeTruthy();
      expect(nativeAdmissions[1]).toEqual(nativeAdmissions[0]);
      // The replay returns the settled receipt; policy notices belong to the call that ran the policy.
      expect(await invoke()).toEqual({ ok: true, result: completed.ok ? completed.result : undefined });
      expect(nativeAdmissions).toHaveLength(2);
      expect(nativeStarts).toBe(1);
    } finally {
      vi.restoreAllMocks(); vi.unstubAllGlobals(); resetServerFeaturesClientForTests();
    }
  });
  it('rejoins the same CLI creation after selection timestamps refresh, while refusing changed launch values', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'guest', resolveAccountId: async () => 'requester',
      generateOperationId: () => 'same-cli-spawn' });
    const nativeModes: Array<boolean | undefined> = [];
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      sessionSpawnNew: async input => {
        nativeModes.push(input.resumeActionRequest);
        return input.resumeActionRequest ? { type: 'success', disposition: 'rejoined', sessionId: 'original-session',
          executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
          initialInput: { status: 'notRequested' } } : { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      } });
    const normalize = async (now: number, modelId = 'gpt-6-luna', effort = 'low') =>
      (await normalizeSessionCreateSpawnRequest({ directory: '/workspace', backendTargetKey: null, modelId,
        configOptions: { reasoning_effort: effort }, initialInput: { text: 'Reply once' } }, {
        activeServerId: 'home', defaultAgentId: 'codex', readMachineIdForHome: async () => 'guest',
        readAgentDefinitions: () => [...readAgentCatalogSnapshot().agentDefinitionsById.values()],
        now: () => now,
      })).input;
    const invoke = (input: Awaited<ReturnType<typeof normalize>>) => runtime.observeExecution({ actionId: 'session.spawn_new',
      input, actionRequestId: 'original-attempt', execute: context => executor.execute('session.spawn_new', input,
        { ...context, surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'session.spawn_new' } }) });
    const original = await normalize(100);
    expect(await invoke(original)).toMatchObject({ ok: true, result: { type: 'pending' } });
    const settled = await invoke(await normalize(200));
    expect(settled).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'original-session' } });
    expect(await invoke(await normalize(300))).toEqual(settled);
    for (const changed of [await normalize(400, 'other-model'), await normalize(400, 'gpt-6-luna', 'high'),
      { ...await normalize(400), initialInput: { text: 'Different prompt' } }]) {
      expect(await invoke(changed)).toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
    }
    expect(nativeModes).toEqual([undefined, true]);
    expect(original.modelSelection?.updatedAt).toBe(100);
    expect(original.configuration?.options.reasoning_effort).toEqual({ value: 'low', updatedAtMs: 100 });
  });
  it.each(['machines.managed.acquire', 'machines.managed.bootstrap.retry'] as const)('keeps %s linked to its managed row and cancels the containing admitted lifetime', async actionId => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner',
      generateOperationId: () => 'managed-start' });
    let release!: () => void;
    const boundary = new Promise<void>(resolve => { release = resolve; });
    let aborted = false;
    await runtime.observeExecution({ actionId, input: { managedId: 'managed' }, actionRequestId: 'request',
      execute: async ({ signal, operationAcceptance, operationOwnerUpdate }) => {
        operationOwnerUpdate.update({ domainRef: { kind: 'managedMachine', id: 'managed' } });
        operationAcceptance?.accept({ managedId: 'managed', operation: { operationId: 'managed-start' } });
        operationOwnerUpdate.update({ domainRef: { kind: 'managedMachine', id: 'managed',
          bootstrapTask: { id: 'actual-task', taskKind: 'remote.ssh.bootstrapMachine.v1' } } });
        // Native completion is the system boundary. The actual runner/store
        // remains alive after acceptance and owns the public Stop signal.
        signal.addEventListener('abort', () => { aborted = true; release(); }, { once: true });
        await boundary;
        return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      },
    });
    try {
      expect(await runtime.handlers.getV2({ operationId: 'managed-start' })).toMatchObject({ kind: 'found', operation: {
        domainRef: { kind: 'managedMachine', id: 'managed', bootstrapTask: { id: 'actual-task' } }, cancellation: 'supported',
      } });
      expect(await runtime.handlers.cancel({ operationId: 'managed-start' })).toEqual({ kind: 'requested' });
      expect(aborted).toBe(true);
      expect(await runtime.handlers.getV2({ operationId: 'managed-start', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: { state: 'cancelled', domainRef: { kind: 'managedMachine', id: 'managed' } } });
    } finally { release(); }
  });
  it.each(['machines.managed.power.set', 'machines.managed.delete'] as const)('cancels the actual accepted %s idle observer through its containing Action signal', async actionId => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'owner',
      generateOperationId: () => 'managed-idle' });
    let release!: () => void;
    let aborted = false;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await runtime.observeExecution({ actionId, input: { when: 'after-idle' }, actionRequestId: 'intent',
      execute: async ({ signal, operationAcceptance, operationOwnerUpdate }) => {
        operationOwnerUpdate.update({ progress: { phase: 'managed.intent.waiting-idle', label: 'Waiting for unused machine' } });
        operationAcceptance?.accept({ kind: 'accepted', managedId: 'managed', intentRevision: 1,
          operation: { operationId: 'managed-idle' } });
        signal.addEventListener('abort', () => { aborted = true; release(); }, { once: true });
        await waiting;
        return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      },
    });
    try {
      expect(await runtime.handlers.cancel({ operationId: 'managed-idle' })).toEqual({ kind: 'requested' });
      expect(aborted).toBe(true);
      expect(await runtime.handlers.get({ operationId: 'managed-idle', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
    } finally { release(); }
  });
  it('attributes the canonical Action RPC observation to the verified requester, not the custodian', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'worker', resolveAccountId: async () => 'custodian',
      custodyBinding: { serverId: 'home', installationId: 'installation' },
      generateOperationId: () => 'transported-operation' });
    const keys = tweetnacl.sign.keyPair();
    // Only the signed Home HTTP verifier is substituted; dispatch and the
    // actual CLI executor retain their ordinary unavailable-target behavior.
    const network = vi.spyOn(axios, 'post').mockImplementation(async () => ({ status: 200,
      data: { v: 1, ok: true }, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } }));
    try {
      const rpc = new RpcHandlerManager({ scopePrefix: 'worker', encryptionMode: 'plain',
        authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: 'worker',
          resolveCustodianAccountId: async () => 'custodian', resolveInstallationId: () => 'installation',
          verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input,
            privateKey: keys.secretKey, daemonToken: 'daemon', serverHttpBaseUrl: 'https://home.invalid' }) }),
      });
      const spec = getActionSpec('machines.reachability.inspect');
      registerActionSpecRpcHandlers({ rpcHandlerManager: rpc, actionSpecs: [spec],
        actionExecutor: createActionExecutor(createCliActionDeps({ token: '', sessionId: '', mode: 'plain', ctx: null })),
        observeExecution: runtime.observeExecution });
      await rpc.handleRequest({ method: `worker:${spec.bindings!.rpcMethod}`,
        params: { machineId: 'worker' }, machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'custodian', machineId: 'worker',
        installationId: 'installation', role: 'use', encryptionMode: 'plain' } });
      expect(runtime.store.get({ accountId: 'guest', machineId: 'worker' }, 'transported-operation'))
        .toMatchObject({ scope: { accountId: 'guest', machineId: 'worker' } });
      expect(runtime.store.get({ accountId: 'custodian', machineId: 'worker' }, 'transported-operation')).toBeNull();
    } finally { network.mockRestore(); }
  });
  it('owns a transported operation by its verified actor and admits a held read once per request', async () => {
    expect(getActionSpec('projects.script.run').operation).toBeDefined();
    let activeAccountId = 'custodian';
    const runtime = createHostActionOperationRuntime({ machineId: 'worker', resolveAccountId: async () => activeAccountId,
      custodyBinding: { serverId: 'home', installationId: 'installation' },
      generateOperationId: () => 'guest-operation' });
    const keys = tweetnacl.sign.keyPair();
    let current = true;
    let release!: () => void;
    const exit = new Promise<void>(resolve => { release = resolve; });
    // The HTTP access verifier and process-exit notification are genuine boundaries.
    const network = vi.spyOn(axios, 'post').mockImplementation(async () => ({ status: current ? 200 : 403,
      data: current ? { v: 1, ok: true } : { code: 'access_denied' }, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } }));
    try {
      const rpc = new RpcHandlerManager({ scopePrefix: 'worker', encryptionMode: 'plain',
        authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: 'worker',
          resolveCustodianAccountId: async () => 'custodian', resolveInstallationId: () => 'installation',
          verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input,
            privateKey: keys.secretKey, daemonToken: 'daemon', serverHttpBaseUrl: 'https://home.invalid' }) }),
      });
      registerActionOperationRpcHandlers(rpc, runtime.handlers);
      rpc.registerHandler('execute-project', async (input: unknown, context?: RpcHandlerContext) => runtime.observeExecution({
        actionId: 'projects.script.run', input, rpcContext: context, execute: async operation => {
          operation.operationOwnerUpdate.update({ domainRef: { kind: 'projectCommand', purpose: 'script', serverId: 'home',
            machineId: 'worker', workspaceRefId: 'workspace', cwd: '/project' } });
          await exit;
          return { ok: true, result: { privateResult: 'guest-only' } };
        },
      }));
      const machineAdmission = { actorAccountId: 'guest', custodianAccountId: 'custodian', machineId: 'worker',
        installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const };
      const call = (method: string, params: unknown) => rpc.handleRequest({ method: `worker:${method}`, params, machineAdmission });
      expect(await call('execute-project', { accountId: 'custodian' })).toMatchObject({ ok: true, result: {
        operation: { scope: { accountId: 'guest', machineId: 'worker' }, state: 'accepted' },
      } });
      expect(runtime.store.get({ accountId: 'custodian', machineId: 'worker' }, 'guest-operation')).toBeNull();
      expect((await runtime.activity.read()).items).toContainEqual(expect.objectContaining({ ownerRef: 'guest-operation',
        attribution: { serverId: 'home', accountId: 'guest', machineId: 'worker', installationId: 'installation' },
      }));
      const beforeWait = network.mock.calls.length;
      const waiting = call(ACTION_OPERATION_RPC_METHODS_V1.get, { operationId: 'guest-operation', waitForTerminal: true });
      // Let the admitted long observation reach its real retained invocation before revocation.
      await vi.waitFor(() => expect(rpc.getActiveHandlerExecutions()).toContainEqual(expect.objectContaining({
        method: ACTION_OPERATION_RPC_METHODS_V1.get,
      })));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(network.mock.calls.length - beforeWait).toBe(1);
      activeAccountId = 'different-account';
      current = false;
      release();
      expect(await waiting).toMatchObject({ kind: 'found', operation: { state: 'succeeded', scope: { accountId: 'guest' } } });
      expect(network.mock.calls.length - beforeWait).toBe(1);
      const beforeDenied = network.mock.calls.length;
      expect(await call(ACTION_OPERATION_RPC_METHODS_V1.get, { operationId: 'guest-operation' }))
        .toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(network.mock.calls.length - beforeDenied).toBe(1);
      expect(runtime.store.get({ accountId: 'guest', machineId: 'worker' }, 'guest-operation')).toMatchObject({ state: 'succeeded' });
      expect(runtime.store.readRequesterWorkAttribution('guest-operation')).toEqual({ serverId: 'home', accountId: 'guest',
        machineId: 'worker', installationId: 'installation' });
      expect(runtime.store.get({ accountId: 'different-account', machineId: 'worker' }, 'guest-operation')).toBeNull();
    } finally { release(); network.mockRestore(); }
  });
  it('retries the same unconfirmed live process Stop and settles only after its observed exit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-repeated-stop-'));
    const exits = new Set<(exit: PtyExitEvent) => void>();
    const process: PtyProcess = { pid: 12345, ownedProcessGroupId: 12345, write() {}, resize() {}, kill() {},
      onData: () => ({ dispose() {} }),
      onExit: listener => { exits.add(listener); return { dispose: () => exits.delete(listener) }; } };
    let attempts = 0;
    const terminals = createTerminalPtySessionManager({ ptyProvider: { spawn: () => process }, env: {}, platform: 'linux',
      probeProcessGroup: () => 'absent',
      stopProcessTree: async () => { attempts++; if (attempts === 1) throw new Error('OS tree Stop unconfirmed'); },
      config: { bufferMaxBytes: 100000, bufferMaxEvents: 1000,
        urlParseBufferLimit: 32768, maxWriteChunkBytes: 16384, defaultCols: 80, defaultRows: 24 } });
    try {
      const runtime = createHostActionOperationRuntime({ machineId: 'worker', resolveAccountId: async () => 'account',
        generateOperationId: () => 'repeat-stop' });
      await runtime.observeExecution({ actionId: 'projects.compute.exec', input: {}, execute: async operation => {
        const launch = await authorizeResolvedProjectExecLaunchForHost({ launch: { command: '/managed/process', args: [], cwd: root, env: {} },
          signal: operation.signal, assertCurrent: () => undefined,
          projectLaunch: { status: 'ready', reviewedEffectDigest: 'reviewed', toolchain: {
            selection: { kind: 'host' }, root, platform: 'linux', io: { resolveTool: async () => null,
              run: async () => { throw new Error('Host environment never evaluates a native tool'); } } } } });
        try { return (await executeProjectFiniteProcess({ workspace: { id: 'workspace', serverId: 'home', machineId: 'worker',
          rootPath: root, createdAtMs: 1 }, purpose: 'exec', requesterAccountId: 'account', operation, terminalSessions: terminals, launch })).result; }
        finally { launch.release(); }
      } });
      expect(await runtime.handlers.cancel({ operationId: 'repeat-stop' })).toEqual({ kind: 'requested' });
      await expect.poll(() => runtime.store.get({ accountId: 'account', machineId: 'worker' }, 'repeat-stop')?.observation)
        .toMatchObject({ kind: 'stop_unconfirmed' });
      expect(runtime.store.get({ accountId: 'account', machineId: 'worker' }, 'repeat-stop')).toMatchObject({ state: 'running' });
      expect(await runtime.handlers.cancel({ operationId: 'repeat-stop' })).toEqual({ kind: 'requested' });
      await expect.poll(() => attempts).toBe(2);
      expect(runtime.store.get({ accountId: 'account', machineId: 'worker' }, 'repeat-stop')).not.toHaveProperty('settledAt');
      for (const exit of exits) exit({ exitCode: 0, signal: 0 });
      // An outstanding stop_unconfirmed observation makes public wait return
      // early; wait for the real process owner to consume its exit first.
      await expect.poll(() => runtime.store.get({ accountId: 'account', machineId: 'worker' }, 'repeat-stop')?.state)
        .toBe('cancelled');
      expect(await runtime.handlers.get({ operationId: 'repeat-stop', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
      expect(runtime.store.get({ accountId: 'account', machineId: 'worker' }, 'repeat-stop')).not.toHaveProperty('observation');
    } finally { terminals.dispose(); await rm(root, { recursive: true, force: true }); }
  });
  it('keeps a managed bootstrap task discoverable after acceptance while its native task remains running', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'account',
      generateOperationId: () => 'managed' });
    let settle!: () => void;
    const pending = new Promise<void>(resolve => { settle = resolve; });
    await expect(runtime.observeExecution({ actionId: 'machines.managed.acquire', input: {}, actionRequestId: 'request',
      execute: async ({ operationAcceptance, operationOwnerUpdate }) => {
        operationOwnerUpdate.update({ domainRef: { kind: 'systemTask', id: 'task', taskKind: 'remote.ssh.bootstrapMachine.v1' } });
        operationAcceptance?.accept({ managedId: 'machine', operation: { operationId: 'managed' } });
        await pending;
        return { ok: true, result: { managedId: 'machine', operation: { operationId: 'managed' } } };
      },
    })).resolves.toMatchObject({ ok: true, result: { managedId: 'machine' } });
    const acceptedOperation = await runtime.handlers.getV2({ operationId: 'managed' });
    expect(acceptedOperation, JSON.stringify(acceptedOperation)).toMatchObject({ kind: 'found', operation: {
      state: 'running', scope: { accountId: 'account', machineId: 'controller' },
      domainRef: { kind: 'systemTask', id: 'task', taskKind: 'remote.ssh.bootstrapMachine.v1' },
    } });
    settle();
    expect(await runtime.handlers.get({ operationId: 'managed', waitForTerminal: true })).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
  });
  it('reopens a stopped Move with the destination Setup exit code', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'source', resolveAccountId: async () => 'account',
      generateOperationId: () => 'move' });
    const details = { establishmentFailure: { cause: 'process_exited', exitCode: 3 } };
    const accepted = await runtime.observeExecution({ actionId: 'projects.service.relocate', input: { requestId: 'move-setup-failed' },
      execute: async ({ operationAcceptance, operationOwnerUpdate }) => {
        operationAcceptance?.accept({ status: 'accepted', operationId: 'move' });
        operationOwnerUpdate.update({ progress: { phase: 'stopped', label: 'Service stopped' } });
        return { ok: false, errorCode: 'project_setup_step_failed', error: 'project_setup_step_failed', details };
      },
    });
    expect(accepted).toMatchObject({ ok: true, result: { status: 'accepted' } });
    expect(await runtime.handlers.getV2({ operationId: 'move', waitForTerminal: true })).toMatchObject({
      kind: 'found', operation: { state: 'failed', progress: { phase: 'stopped' },
        error: { errorCode: 'project_setup_step_failed', details } },
    });
  });
  it('routes relocation cancellation to its supported owner without settling an unknown native start', async () => {
    const runtime = createHostActionOperationRuntime({ machineId: 'source', resolveAccountId: async () => 'account',
      generateOperationId: () => 'move', supportsCoreCancellation: actionId => actionId === 'projects.service.relocate' });
    const request = runtime.observeExecution({ actionId: 'projects.service.relocate', input: { requestId: 'move-1' },
      execute: async ({ signal, operationAcceptance, operationOwnerUpdate }) => {
        operationOwnerUpdate.update({ progress: { phase: 'starting', label: 'Starting service' } });
        operationAcceptance?.accept({ status: 'accepted', operationId: 'move' });
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        return { ok: false, errorCode: 'outcome_uncertain', error: 'native start is unknown' };
      },
    });
    await expect(request).resolves.toMatchObject({ ok: true });
    expect(await runtime.handlers.cancel({ operationId: 'move' })).toEqual({ kind: 'requested' });
    expect(await runtime.handlers.getV2({ operationId: 'move', waitForTerminal: true }))
      .toMatchObject({ kind: 'found', operation: { state: 'running', cancellation: 'unsupported',
        observation: { kind: 'outcome_uncertain' } } });
    expect(await runtime.handlers.cancel({ operationId: 'move' })).toEqual({ kind: 'unsupported' });
  });
  it('offers Stop for a finite producer and settles only its observed cancelled process', async () => {
    expect(getActionSpec('projects.script.run').operation).toBeDefined();
    const runtime = createHostActionOperationRuntime({ machineId: 'worker', resolveAccountId: async () => 'account',
      generateOperationId: () => 'finite' });
    let processCancelled = false;
    const reply = await runtime.observeExecution({ actionId: 'projects.script.run', input: {}, actionRequestId: 'request',
      execute: async ({ operationOwnerUpdate, signal }) => {
        operationOwnerUpdate.update({ domainRef: { kind: 'projectCommand', purpose: 'script', serverId: 'home',
          machineId: 'worker', workspaceRefId: 'workspace', cwd: '/project' } });
        await new Promise<void>(resolve => signal.addEventListener('abort', () => { processCancelled = true; resolve(); }, { once: true }));
        return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      },
    });
    expect(reply).toMatchObject({ ok: true, result: { operation: { state: 'accepted', cancellation: 'supported' } } });
    expect(processCancelled).toBe(false);
    expect(await runtime.handlers.cancel({ operationId: 'finite' })).toEqual({ kind: 'requested' });
    const cancelledOperation = await runtime.handlers.getV2({ operationId: 'finite', waitForTerminal: true });
    expect(cancelledOperation, JSON.stringify(cancelledOperation))
      .toMatchObject({ kind: 'found', operation: { state: 'cancelled', domainRef: { kind: 'projectCommand' } } });
  });
});
