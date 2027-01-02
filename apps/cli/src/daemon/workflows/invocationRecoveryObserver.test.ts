import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reloadConfiguration } from '@/configuration';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import { createSessionRecordFixture } from '@/testkit';
import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { formatLegacyConfiguredAcpAgentId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { createCustomAcpAdmissionRuntimeFixture } from '@/daemon/startup/customAcpAdmission.testkit';
import { buildAgentsById } from '@/plugins/projection/registry/projection/v2';
import { inspectSessionContinuations } from '@/session/agentTransition/sessionContinuationInspection';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { StoredCredentials } from '@/persistence';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createProductionWorkflowConversationOwner } from './sessionStepExecutor';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { JsonValue } from '@happier-dev/protocol';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { createWorkflowInvocationRecoveryObserver, observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { freezeActionCompletionContractV1, getActionSpec, projectCommandActionCompletionV1 } from '@happier-dev/protocol/actions';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveWorkflowSessionCreationTag } from './workflowSessionStartup';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { WorkflowActionOutputSchemasV1, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import {
  openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { resolveWorkflowAcceptedStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { resolveWorkflowSessionConversation } from './daemonRuntime';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createActionExecutor, materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ExecutionRunGetResponseSchema, type ExecutionRunWaitResult } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createWorkflowCoordinator, workflowInvocationKey, type WorkflowStepExecutor } from './coordinator';
import { DurableWorkflowCoordinatorStore } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const progress: WorkflowProgressEnvelopeV1 = {
  kind: 'happier.workflow-progress.v1', blockKind: 'step',
  invocationPath: { blockId: 'step', scope: [] }, attempt: '0',
  logicalInvocationRecordId: '2aaf1a39-4c48-4904-83a4-7eae318dfc2c',
  execution: { kind: 'detached_run', runId: 'native-run', localInputId: 'input-1', runtimeSelection: {} },
};

const socketBoundary = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: socketBoundary.io }));

// Only the Session socket transport is replaced; recovery and input observation remain real.
vi.mock('@/api/session/sockets', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/session/sockets')>();
  const { createApiSessionSocketStub } = await import('@/testkit/backends/apiSessionSocketHarness');
  const { createSocketTransportAdapter } = await import('@happier-dev/sync-client');
  return { ...actual, createSessionScopedSocketConnection: () => {
    const socket = createApiSessionSocketStub();
    return { socket, transport: createSocketTransportAdapter(socket) };
  } };
});
afterEach(() => vi.restoreAllMocks());

describe('exact Workflow recovery observation', () => {
  it.each([
    'running', 'needs_attention', 'succeeded', 'cancelled', 'unreadable', 'wait_failed', 'wait_cancelled',
    'wait_terminal_failed', 'wait_terminal_cancelled', 'start_refused', 'remote',
  ] as const)(
    'publishes Retry eligibility for a saved start-and-wait attempt when the child is %s', async state => {
      const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
      const accountId = 'account-1';
      const machineId = 'machine-1';
      const rootId = 'workflow-root';
      const sessionId = 'origin-session';
      const childSessionId = state === 'remote' ? null : 'child-session';
      const childMachineId = state === 'remote' ? 'machine-2' : machineId;
      const blockId = 'start-child';
      const origin = { kind: 'direct' as const, originSessionId: sessionId };
      const workspace = { machineId, directory: '/repo', checkoutRootPath: '/repo' };
      const executionTarget = { kind: 'session' as const };
      const authorization = { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const };
      const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
      const child = { runId: 'native-child', callId: 'call', sidechainId: 'sidechain' };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: blockId, actionId, input: {
          ...(state === 'remote' ? { sessionId: { kind: 'literal' as const, value: null } } : {}),
          intent: { kind: 'literal', value: 'task' },
          backendTarget: { kind: 'literal', value: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
          instructions: { kind: 'literal', value: 'Summarize the project' },
          permissionMode: { kind: 'literal', value: 'read_only' }, retentionPolicy: { kind: 'literal', value: 'ephemeral' },
          runClass: { kind: 'literal', value: 'bounded' }, ioMode: { kind: 'literal', value: 'request_response' },
          waitForCompletion: { kind: 'literal', value: true }, waitTimeoutSeconds: { kind: 'literal', value: 1 },
        } }] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget,
          workspaceTarget: { project: workspace }, origin, authorization },
        admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true,
          readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId))) },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: rootId,
        nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } };
      const encryption = { witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
        runCrypto: { mode: 'plain' as const } };
      const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin, acceptedEnvelope:
        serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
        })) });
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint,
      }));
      await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
        rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', attempt: '0',
            invocationPath: { blockId: '$root', scope: [] }, logicalInvocationRecordId: rootId },
        })) } });
      const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0,
        rootRecordId: rootId, checkpoint, encryption, storage, revision: storage.run().revision });
      const terminalWaitStatus = state === 'wait_terminal_failed' ? 'failed' : state === 'wait_terminal_cancelled' ? 'cancelled' : null;
      const runStatus = terminalWaitStatus ?? (state === 'succeeded' || state === 'cancelled' ? state : 'running');
      const ended = runStatus !== 'running';
      const snapshot = ExecutionRunGetResponseSchema.parse({ run: {
        ...child, intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'test' },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        startedAtMs: 1, status: runStatus, ...(ended ? { finishedAtMs: 2 } : {}),
        ...(state === 'needs_attention' ? { attention: { kind: 'permission_required', requestIds: ['permission-1'] } } : {}),
      } });
      const wait: ExecutionRunWaitResult = terminalWaitStatus
        ? { ok: true, status: terminalWaitStatus, result: snapshot }
        : state === 'needs_attention'
          ? { ok: true, status: 'running', disposition: 'needs_attention', result: snapshot }
          : state === 'wait_failed' || state === 'wait_cancelled'
            ? { ok: false, code: state === 'wait_failed' ? 'execution_run_failed' : 'cancelled' }
            : { ok: true, status: 'running', disposition: 'observation_timeout', runId: child.runId,
              timeoutMs: 1000, observedAtMs: 1001, deadlineAtMs: 1001 };
      const nativeStart = vi.fn(async () => child);
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        executionRunCheckProtocolV2: async () => state === 'start_refused'
          ? { ok: false, errorCode: 'not_supported', error: 'Start and wait is unavailable.' }
          : { ok: true, exactMachineId: childMachineId },
        executionRunStart: nativeStart,
        executionRunWait: async () => wait,
      });
      const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootId,
        resolveWorkspace: async () => ({ ok: true, workspace }),
        executeStep: async () => { throw new Error('Unexpected Agent step'); },
        action: { executor, buildContext: async () => ({ surface: 'cli', defaultSessionId: childSessionId ?? sessionId,
          executionRunWorkflowRunId: runId,
          externalActionTarget: { kind: 'machine', machineId, project: workspace } }),
          observeRun: async () => { throw new Error('The Action owns the wait receipt'); },
        } });
      const result = await coordinator.run({ ...accepted.snapshot, runId });
      expect(result.state).toBe(terminalWaitStatus === 'cancelled' ? 'cancelled' : 'interrupted');
      expect(nativeStart).toHaveBeenCalledTimes(state === 'start_refused' ? 0 : 1);
      const parentKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      const row = await store.readCurrent({ runId, blockId, scope: [], parentKey, memberOrdinal: '0' });
      if (!row) throw new Error('Coordinator did not publish the Action attempt');
      expect(row.lifecycle).toBe(terminalWaitStatus === 'cancelled' ? 'cancelled' : 'failed');
      if (state !== 'start_refused') expect(row.result).toMatchObject({ ...child, wait });
      await storage.execute({ operation: 'transition', runId, state: result.state, expectedRevision: storage.run().revision,
        checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: store.checkpoint,
        })) });
      const getRun = vi.fn<Parameters<typeof observeWorkflowInvocationRecoveryEvidence>[0]['getRun']>(async (_request, scope) => {
        if (state === 'unreadable' || terminalWaitStatus) throw new Error('Run transport unavailable');
        return scope?.machineId === childMachineId && scope?.sessionId === childSessionId ? snapshot : undefined;
      });
      const reader = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
        definitions: { get: async () => { throw new Error('Unexpected definition read'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
        normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
        randomBytes: () => { throw new Error('Plain Account does not need keys'); },
        observeRecovery: ({ run, progress }) => observeWorkflowInvocationRecoveryEvidence({
          runId: run.id, credentials: { token: 'token', encryption: null }, machineId: run.machineId, progress, getRun,
        }),
      });
      const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await reader.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: row.recordId }, context: {},
      })).invocation;
      expect(detail.recoveryAvailability?.retry.kind).toBe(terminalWaitStatus === 'cancelled' ? 'unavailable'
        : ended || state === 'start_refused' ? 'available' : 'unavailable');
      if (state === 'start_refused' || terminalWaitStatus) expect(getRun).not.toHaveBeenCalled();
      else expect(getRun).toHaveBeenCalledExactlyOnceWith({ runId: child.runId, includeStructured: false }, {
        sessionId: childSessionId, machineId: childMachineId,
      });
    },
  );

  it('observes the child from a failed wait after approval settlement', async () => {
    const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
    const input = { sessionId: null, waitForCompletion: true };
    const result = { runId: 'native-child', callId: 'call', sidechainId: 'sidechain', sessionId: null,
      wait: { ok: false, code: 'observation_timeout' } };
    const request = { v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
      createdBy: { surface: 'agent' }, requestedSurface: 'agent', summary: 'Start a task',
      actionId, actionArgs: input, approval: { flow: 'deferred', result: 'optional' },
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
      execution: { executedAtMs: 3, ok: true, result },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home',
        serverIdentityId: 'home', accountId: 'owner', machineId: 'machine', actionId, requestId: 'invocation',
        caller: { kind: 'workflowRun', runId: 'workflow-run',
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } } };
    const observed = await observeWorkflowInvocationRecoveryEvidence({
      runId: 'workflow-run', credentials: { token: 'token', encryption: null }, machineId: 'machine',
      progress: { ...progress, blockKind: 'action', reason: { code: 'observation_timeout' }, result,
        execution: { kind: 'action', actionId, actionRequestId: 'invocation', localInputId: 'input', input,
          output: { kind: 'approval_request_created', artifactId: 'approval', actionId } } },
      getApproval: async () => ({ artifactId: 'approval', request }),
      getRun: async () => ({ run: { runId: result.runId, callId: result.callId, sidechainId: result.sidechainId,
        intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'test' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1, status: 'running' } }),
    });
    expect(observed.activity).toBe('active');
  });

  const missingTable = { ok: false, status: 'failed', operation: 'statement.run', code: 'database_engine_error',
    cause: { source: 'engine', code: '42P01', message: 'relation "missing_table" does not exist' } };
  const runSql = (input: { mode: 'read' | 'write' }) => ({ actionId: ACTION_INVOKE_ACTION_ID_V1,
    input: { action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!, input } });
  it.each<{ name: string; call: { actionId: string; input: Record<string, JsonValue> }; code: string; result: JsonValue; activity: string }>([
    { name: 'a SQL statement the database refused', call: runSql({ mode: 'read' }), code: 'database_engine_error',
      result: missingTable, activity: 'not_active' },
    { name: 'a push the remote refused', call: { actionId: 'scm.remote.push', input: {} }, code: 'REMOTE_REJECTED',
      result: { success: false, errorCode: 'REMOTE_REJECTED', error: 'The push was refused.' }, activity: 'not_active' },
    { name: 'a SQL write whose answer was lost', call: runSql({ mode: 'write' }), code: 'outcome_unknown',
      result: { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown' }, activity: 'unknown' },
    { name: 'a step that failed for another reason', call: runSql({ mode: 'read' }), code: 'action_failed',
      result: missingTable, activity: 'unknown' },
  ])('reads $name as $activity', async ({ call, code, result, activity }) => {
    const observed = await observeWorkflowInvocationRecoveryEvidence({
      runId: 'workflow-run', credentials: { token: 'token', encryption: null }, machineId: 'machine',
      progress: { ...progress, blockKind: 'action', result, reason: { code },
        execution: { kind: 'action', actionRequestId: 'invocation', localInputId: 'input', ...call } },
      getRun: async () => { throw new Error('This Action has no Agent Run'); },
    });
    expect(observed).toEqual({ activity, canReattach: false, canContinueConversation: false });
  });

  it.each([7, -1])('distinguishes a retained shell exit from a transport refusal without progress timing (%s)', async exitCode => {
    const observed = await observeWorkflowInvocationRecoveryEvidence({
      runId: 'workflow-run', credentials: { token: 'token', encryption: null }, machineId: 'machine',
      progress: {
        ...progress, blockKind: 'action',
        execution: {
          kind: 'action', actionId: 'machines.command.run', actionRequestId: 'invocation',
          localInputId: 'input', input: { command: 'exit 7' },
        },
        result: { exitCode, stdout: '', stderr: '' }, reason: { code: 'command_failed' },
      },
      getRun: async () => { throw new Error('The shell command has no detached Agent Run'); },
    });
    expect(observed).toEqual({ activity: exitCode > 0 ? 'not_active' : 'unknown',
      canReattach: false, canContinueConversation: false });
  });

  it.each([
    { receiptRunId: 'run-1', unknown: false }, { receiptRunId: 'other-run', unknown: false },
    { receiptRunId: 'run-1', unknown: true },
  ])('binds recovered approval evidence to the original Workflow Run ($receiptRunId, unknown=$unknown)', async ({ receiptRunId, unknown }) => {
    const request = { v: 1, kind: 'plugin_target_action', status: unknown ? 'outcome_unknown' : 'executed', createdAtMs: 1, updatedAtMs: 3,
      createdBy: { surface: 'agent' }, requestedSurface: 'agent', summary: 'Update',
      qualifiedActionId: 'example.workflow/actions/update', input: {}, secretInputPaths: [],
      sourceCustody: { kind: 'development', registeredRootId: 'root' },
      policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home',
        serverIdentityId: 'home-identity', accountId: 'owner', machineId: 'machine', actionId: 'action.invoke',
        requestId: 'invocation', caller: { kind: 'workflowRun', runId: receiptRunId,
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: unknown ? { executedAtMs: 3, ok: false, effectAttempted: true, errorCode: 'approval_execution_outcome_unknown' }
        : { executedAtMs: 3, ok: true, effectAttempted: true, result: { updated: true } } };
    const observed = await observeWorkflowInvocationRecoveryEvidence({ runId: 'run-1',
      credentials: { token: 'token', encryption: null }, machineId: 'machine',
      progress: { ...progress, execution: { kind: 'action', actionId: 'example.workflow/actions/update',
        actionRequestId: 'invocation', localInputId: 'input', input: {},
        output: { kind: 'approval_request_created', artifactId: 'receipt', actionId: 'action.invoke' } } },
      getRun: async () => { throw new Error('Approval recovery does not read detached Runs'); },
      getApproval: async () => ({ artifactId: 'receipt', request }),
    });
    expect(observed).toEqual({ activity: receiptRunId === 'run-1' && !unknown ? 'not_active' : 'unknown',
      canReattach: receiptRunId === 'run-1' && !unknown, canContinueConversation: false });
  });
  it.each(['current', 'replaced', 'no-target'] as const)
  ('starts a Home-qualified input participant and readies only its accepted exact Machine (%s)', async scenario => {
    const credentials = { token: 'token', encryption: null };
    const sessionId = 'c123456789012345678901234';
    const machineId = 'participant-machine';
    const directory = '/participant-only/checkout';
    const releaseHome = publishServerHttpRuntimeOrigin('http://127.0.0.1:43187', 'https');
    onTestFinished(releaseHome);
    const retainedSession = createSessionRecordFixture({ id: sessionId, machineId, encryptionMode: 'plain', active: false,
      metadata: JSON.stringify({ machineId, path: directory, claudeSessionId: 'retained-native-session',
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
    const rpcMethods: string[] = [];
    const httpPaths: string[] = [];
    let spawnNonce = '';
    let replacementReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      httpPaths.push(path);
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: retainedSession } };
      if (path === '/v1/machines') { replacementReads++; return { status: 200, data: { machines: [
        { id: machineId, replacedByMachineId: 'successor-machine' }, { id: 'successor-machine' },
      ] } }; }
      if (path.startsWith('/v1/machines/')) return { status: 200, data: { machine: {
        id: decodeURIComponent(path.slice('/v1/machines/'.length)), storageMode: 'plain',
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, active: true, revokedAt: null,
        replacedByMachineId: scenario === 'replaced' ? 'successor-machine' : null,
      } } };
      throw new Error(`Unexpected participant readiness HTTP read: ${path}`);
    });
    const socket = createApiSessionSocketStub({ async emitWithAck(event, payload) {
      if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object'
        || !('method' in payload) || typeof payload.method !== 'string' || !('params' in payload)) {
        throw new Error('Unexpected participant readiness RPC');
      }
      rpcMethods.push(payload.method);
      if (scenario === 'no-target') return { ok: false,
        error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
      if (payload.method === `${machineId}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`) {
        const request = payload.params;
        if (!request || typeof request !== 'object' || !('spawnNonce' in request) || typeof request.spawnNonce !== 'string') {
          throw new Error('Missing participant readiness identity');
        }
        spawnNonce = request.spawnNonce;
        return { ok: true, result: { type: 'success', sessionId, spawnNonce } };
      }
      if (payload.method === `${machineId}:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`) {
        expect(payload.params).toMatchObject({ spawnNonce });
        return { ok: true, result: { status: 'success', sessionId } };
      }
      throw new Error('Readiness was routed to another Machine');
    } });
    socketBoundary.io.mockReturnValue(socket);
    const unused = async (): Promise<never> => { throw new Error('Existing participants cannot allocate a fresh Session'); };
    const runId = '53ca23a1-5c49-4353-a544-44e1e1087b22';
    let acceptedEnvelope: string | undefined;
    const publicStart = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => 'participant-account',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('Plain admission does not allocate encryption material'); },
      definitions: { get: unused },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'coordinator-machine', directory: '/coordinator', checkoutRootPath: '/coordinator',
      } } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        // Authenticated Home Session read: the qualifier must survive the input
        // boundary even when another Home has the same Session identifier.
        resolveSessionTarget: async value => value && typeof value === 'object' && 'serverId' in value && 'sessionId' in value
          && value.serverId === 'home-b' && value.sessionId === sessionId
          ? { address: { serverId: 'home-b', sessionId }, machineId } : null,
      } }),
      storage: { execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('Unexpected participant admission storage request');
        acceptedEnvelope = String(operation.acceptedEnvelope);
        return { kind: 'created', run: WorkflowRunSummaryV1Schema.parse({
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          id: runId, sourceArtifactId: null, ownerAccountId: 'participant-account', visibleTeamId: null,
          origin: { kind: 'direct' }, state: 'queued', revision: 0, machineId: 'coordinator-machine',
          workflowCustodyState: 'pending', originDeliveryAckRevision: null,
          availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true,
            inspectExecution: false, disabledReasons: [] },
          createdAt: '2026-10-19T00:00:00.000Z', updatedAt: '2026-10-19T00:00:00.000Z',
        }) };
      } },
    });
    await expect(publicStart.execute({ actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: {
        version: 1, defaults: {}, inputs: [{ name: 'participant', valueType: 'json', required: true,
          inputType: { hostType: 'agentParticipant' } }], blocks: [{ kind: 'step', id: 'participant',
          document: { text: 'Give an opinion', references: [], attachments: [] }, input: [], result: { kind: 'text' },
          execution: { participant: { kind: 'input', name: 'participant' } },
        }],
      } }, inputs: { participant: { kind: 'session', session: { serverId: 'home-b', sessionId } } } }),
      context: { surface: 'ui', authority: 'present_user', serverId: 'home-b', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'coordinator-machine',
          project: { machineId: 'coordinator-machine', directory: '/coordinator' } } },
    })).resolves.toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope!)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'participant-account', runId } });
    if (opened.kind !== 'available') throw new Error('Accepted participant snapshot unavailable');
    const selected = resolveWorkflowAcceptedStepSelectionV1(opened.content.materializedLeaves[0]!, undefined, opened.content.inputs);
    expect(selected.selection.conversation).toEqual({ kind: 'existing_session', sessionId, machineId });
    const owner = createProductionWorkflowConversationOwner({ credentials, machineId: 'coordinator-machine',
      createFreshConversation: unused, resolveSharedRunConversation: unused, resolveProducerConversation: unused,
      resolveExistingSessionConversation: params => resolveWorkflowSessionConversation({ credentials, ...params }) });
    const request = { runId: 'run-1',
      step: { kind: 'step', id: 'participant', document: { text: 'Give an opinion', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'participant', scope: [] },
        logicalInvocationRecordId: 'current', attempt: '0' },
      execution: selected.selection, executionTarget: selected.executionTarget,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } satisfies Parameters<typeof owner.prepare>[0];
    {
      // Canonical accepted selection and authenticated Session metadata feed the
      // real conversation, resume, nonce and exact RPC owners without a local
      // Session/Machine projection replacing the producer under test.
      const prepared = await owner.prepare(request);
      expect(prepared.existing).toMatchObject({ sessionId, machineId, directory });
      const ready = owner.materialize(prepared, { ...request, input: { text: 'Give an opinion', references: [], attachments: [], values: [] },
        beforeInputAdmission: async () => {}, onInputAccepted: async () => { throw new Error('Materialization must not accept input'); },
        workspace: { machineId, directory, checkoutRootPath: directory } });
      if (scenario === 'current') {
        const result = await ready.catch(error => ({ error }));
        expect(result, JSON.stringify({ httpPaths, rpcMethods })).toMatchObject({ sessionId, machineId });
        expect(rpcMethods).toEqual([`${machineId}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`, `${machineId}:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`]);
      } else {
        await expect(ready).rejects.toMatchObject({ code: scenario === 'replaced' ? 'machine_target_not_current' : 'unsupported' });
        expect(rpcMethods).toEqual(scenario === 'replaced' ? [] : [`${machineId}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`]);
      }
      expect(replacementReads).toBe(0);
    }
  });
  it.each([
    { status: 'executed', runState: 'running', kind: 'unresolved', code: 'workflow_native_startup_ready' },
    { status: 'rejected', runState: 'running', kind: 'failed', code: 'approval_rejected' },
    { status: 'rejected', runState: 'cancelled', kind: 'failed', code: 'approval_rejected' },
    { status: 'canceled', runState: 'running', kind: 'failed', code: 'approval_canceled' },
    { status: 'canceled', runState: 'running', cancellationRequested: true, kind: 'cancelled', code: 'cancelled' },
    { status: 'canceled', runState: 'cancelled', kind: 'cancelled', code: 'cancelled' },
  ] as const)('recovers a $status message approval in a $runState Run as $kind', async scenario => {
    const { status, runState } = scenario;
    const cancellationRequested = 'cancellationRequested' in scenario;
    const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: 'run-1',
      invocationRecordId: progress.logicalInvocationRecordId });
    const actionRequestId = `${localInputId}:session-message-ask`;
    const input = { sessionId: 'session-1', message: 'Please fix this' };
    const request = { v: 2, status, createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
      summary: 'Send a message', actionId: 'session.message.send', actionArgs: input, approval: { flow: 'deferred', result: 'optional' },
      ...(status === 'canceled' ? {} : { decision: { kind: status === 'executed' ? 'approve' : 'reject', decidedAtMs: 2, authority: 'present_user' } }),
      ...(status === 'executed' ? { execution: { executedAtMs: 3, ok: true, result: { status: 'accepted', localId: localInputId } } } : {}),
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home', serverIdentityId: 'srv_home',
        accountId: 'owner', machineId: 'machine-1', sessionId: 'session-1', actionId: 'session.message.send', requestId: actionRequestId,
        caller: { kind: 'workflowRun', runId: 'run-1', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } } };
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null },
      machineId: 'machine-1', actionExecutor: { execute: async actionId => {
        if (actionId !== 'approval.request.get') throw new Error('Only the approval is read');
        return { ok: true, result: { artifactId: 'question', request } };
      } } });
    const asked: WorkflowProgressEnvelopeV1 = { ...progress, execution: { kind: 'action', actionId: 'session.message.send', actionRequestId, localInputId, input,
      output: { kind: 'approval_request_created', artifactId: 'question', actionId: 'session.message.send' } } };
    expect(await observe({ progress: asked, run: { id: 'run-1', state: runState },
      terminalParent: runState === 'cancelled', cancellationRequested }))
      .toEqual({ kind: scenario.kind, code: scenario.code });
  });
  it.each(['terminal', 'active', 'wrong_run', 'read_failed'] as const)('reconciles the existing post-stop Run read without another recovery trigger (%s)', async outcome => {
    let stopped = false;
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null },
      machineId: 'machine-1', actionExecutor: { execute: async actionId => {
        if (actionId === 'execution.run.stop') { stopped = true; return { ok: true, result: {} }; }
        if (actionId !== 'execution.run.get') throw new Error('No other action is involved');
        if (stopped && outcome === 'read_failed') return { ok: false, errorCode: 'execution_run_read_unavailable' };
        return { ok: true, result: { run: { runId: stopped && outcome === 'wrong_run' ? 'another-run' : 'native-run',
          callId: 'call', sidechainId: 'side', intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
          status: stopped && outcome !== 'active' ? 'cancelled' : 'running', startedAtMs: 1,
          ...(stopped && outcome !== 'active' ? { finishedAtMs: 2 } : {}), inputTurns: { occurrenceId: 'retained' } } } };
      } } });
    expect(await observe({ progress, terminalParent: true, cancellationRequested: true })).toEqual(outcome === 'terminal'
      ? { kind: 'stopped', code: 'execution_run_input_not_observed' }
      : { kind: 'unresolved', code: outcome === 'read_failed' ? 'execution_run_read_unavailable' : 'workflow_outcome_unresolved' });
  });
  it.each(['failed', 'succeeded', 'cancelled'] as const)('retires only terminal-parent custody for a historical %s Run with unknown input effects', async status => {
    const run = { runId: 'native-run', callId: 'call', sidechainId: 'side', intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      status, startedAtMs: 1, finishedAtMs: 2, inputTurns: { occurrenceId: 'retained-occurrence' },
      error: { code: 'connected_service_run_materialization_blocked', message: 'Unattributed historical failure' } };
    let observedRun: unknown = run;
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null },
      machineId: 'machine-1', actionExecutor: { execute: async actionId => {
        if (actionId !== 'execution.run.get') throw new Error('Stopped custody must not issue Stop');
        return { ok: true, result: { run: observedRun } };
      } } });
    const uncertain = { kind: 'outcome_uncertain', code: 'execution_run_input_not_observed' };
    const request = { progress, terminalParent: true, cancellationRequested: true };
    expect(await observe({ ...request, terminalParent: false })).toEqual(uncertain);
    expect(await observe({ ...request, observationOnly: true })).toEqual(uncertain);
    observedRun = { ...run, status: 'running', finishedAtMs: undefined };
    expect(await observe(request)).toMatchObject({ kind: 'unresolved' });
    observedRun = { ...run, status: 'outcome_uncertain' };
    expect(await observe(request)).not.toMatchObject({ kind: 'stopped' });
    observedRun = { ...run, inputTurns: { occurrenceId: 'retained-occurrence', current: {
      turnId: 'another-input', inputIds: ['another-input'], state: 'active' } } };
    expect(await observe(request)).toEqual(uncertain);
    // A terminal native Run cannot still be executing its own exact input.
    // Older Stop producers could retain this active witness after retirement.
    observedRun = { ...run, inputTurns: { occurrenceId: 'retained-occurrence', current: {
      turnId: 'input-1', inputIds: ['input-1'], state: 'active' } } };
    expect(await observe(request)).toEqual({ kind: 'stopped', code: uncertain.code });
    observedRun = { ...run, runId: 'another-run', inputTurns: { occurrenceId: 'retained-occurrence', current: {
      turnId: 'input-1', inputIds: ['input-1'], state: 'active' } } };
    expect(await observe(request)).not.toMatchObject({ kind: 'stopped' });
    observedRun = run;
    expect(await observe(request)).toEqual({ kind: 'stopped', code: uncertain.code });
  });
  it.each([true, false])('keeps a concealed missing Session unresolved even during cancellation (cancelled=%s)', async (cancelled) => {
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v2/sessions/c111111111111111111111111') return { status: 404, data: { error: 'Session not found' } };
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') return { status: 200, data: { sessions: [], hasNext: false, nextCursor: null } };
      throw new Error(`Unexpected HTTP boundary: ${path}`);
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { sessions: [] } });
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null },
      machineId: 'machine-1', actionExecutor: { execute: async () => { throw new Error('No detached Run'); } } });
    expect(await observe({ progress: { ...progress, execution: { kind: 'session',
      sessionId: 'c111111111111111111111111', localInputId: 'input-1' } },
      terminalParent: cancelled, cancellationRequested: cancelled })).toEqual({ kind: 'unresolved', code: 'session_not_found' });
  });
  it.each([
    { supportsLoadSession: false, active: true },
    { supportsLoadSession: true, active: true },
    { supportsLoadSession: false, active: false },
    { supportsLoadSession: true, active: false },
  ])('uses the exact saved ACP resume capability after the Session stops ($supportsLoadSession, active=$active)', async ({
    supportsLoadSession, active,
  }) => {
    const runtime = await createCustomAcpAdmissionRuntimeFixture();
    onTestFinished(() => runtime.dispose());
    const [agent] = runtime.registry.contributes.agents;
    if (!agent) throw new Error('Missing admitted Custom ACP contribution');
    const sessionId = 'c111111111111111111111111';
    const machineId = 'participant-machine';
    const backendId = 'night-stub';
    const credentials = { token: 'token', encryption: null };
    const catalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
      id: backendId, name: backendId, title: 'Night Stub', env: {},
      launch: { kind: 'command', command: process.execPath, args: [] },
      capabilities: supportsLoadSession ? { supportsLoadSession } : {},
      createdAt: 1, updatedAt: 1,
    }] });
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials, serverHttpBaseUrl: 'http://home.test', isCurrent: async () => true,
      snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        acpCatalog: { status: 'ready', revision: 1, record: catalog } },
    });
    const metadata = projectCurrentAgentSessionView({ machineId, path: '/repo',
      lifecycleState: 'stopped', lifecycleStateSince: 12 }, {
      agentId: agent.id,
      runtimeDescriptor: RuntimeDescriptorV1Schema.parse({
        v: 1, agentId: agent.id, agent: { definitionId: backendId },
      }),
      nativeResumeIdentity: { v: 1, vendorResumeId: 'native-thread' },
      configuredBackend: { v: 1, backendId, title: 'Night Stub', updatedAt: 1 },
    });
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active,
      metadata: JSON.stringify(metadata) });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: {
        status: 'present', revision: 1, content: { t: 'plain', v: catalog },
      } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (path.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'none' } };
      if (path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
        id: 'input', localId: 'input-1', seq: 7, createdAt: 7, updatedAt: 7,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } },
      } } };
      if (path.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 12, turns: [{
        turnId: 'turn', status: 'failed', startedAt: 7, updatedAt: 12, terminalAt: 12,
        lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed',
          code: SESSION_HOST_LOST_TURN_ISSUE_CODE, source: 'stream_error', occurredAt: 12 },
        transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], startSeqInclusive: 7,
          endSeqInclusive: 12, finalAssistantMessageSeq: null },
      }] } };
      if (path.endsWith('/messages')) return { status: 200, data: { hasMore: false, messages: [] } };
      if (path.endsWith('/pending')) return { status: 200, data: { pending: [], version: 0 } };
      throw new Error(`Unexpected Home boundary: ${path}`);
    });
    const agentsById = buildAgentsById(runtime.registry.contributes, 1);
    const roster = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
      protocolVersion: 1, projection: { v: 2, generation: 1, agentsById },
    });
    expect(roster.projection.agentsById[agent.id]?.capabilities?.sessions?.open).toContain('resume');
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockResolvedValue(roster);
    expect(await observeWorkflowInvocationRecoveryEvidence({
      runId: 'run-1', credentials, machineId: 'workflow-machine',
      progress: { ...progress, execution: { kind: 'session', sessionId, localInputId: 'input-1' },
        workspace: { descriptor: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } },
      getRun: async () => { throw new Error('Unexpected Run request'); },
      inspectContinuation: async (targetMachineId, input) => {
        expect(targetMachineId).toBe(machineId);
        expect(input.selection.agentId).toBe(formatLegacyConfiguredAcpAgentId(backendId));
        const { inspections } = await inspectSessionContinuations({
          credentials, sourceMetadata: metadata, operationContext,
          request: { v: 1, sourceSessionId: input.sessionId, selections: [input.selection] },
          ...(input.includeResumeEligibility ? { includeResumeEligibility: true } : {}),
        });
        expect(inspections[0]).toMatchObject({ type: 'available', sameSessionTransition: false });
        return { status: 'answered', inspection: inspections[0] };
      },
    })).toEqual({ activity: 'not_active', canReattach: true, canContinueConversation: supportsLoadSession });
  });

  it.each(['local', 'remote', 'mapped', 'inactive', 'inactive-no-thread', 'inactive-no-resume', 'crashed', 'crashed-no-resume', 'restarted', 'stopped-no-resume', 'turn-failed', 'pending', 'wrong-machine', 'missing-machine', 'missing-witness'] as const)
  ('recovers Session continuation only from its retained Machine and selected Agent projection (%s)', async scenario => {
    const sessionId = 'c111111111111111111111111';
    const selectedMachineId = scenario === 'local' ? 'machine-1' : 'participant-machine';
    const inactive = scenario.startsWith('inactive');
    const crashed = scenario === 'crashed' || scenario === 'crashed-no-resume' || scenario === 'restarted';
    const stopped = scenario === 'stopped-no-resume';
    const liveSession = scenario === 'local' || scenario === 'remote' || scenario === 'mapped';
    const finishedTurn = inactive || crashed || stopped || liveSession || scenario === 'turn-failed';
    const supportsResume = scenario !== 'inactive-no-resume' && scenario !== 'crashed-no-resume'
      && scenario !== 'turn-failed' && scenario !== 'restarted' && !stopped;
    const authorized = finishedTurn || scenario === 'pending';
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: !inactive,
      metadata: JSON.stringify({ ...(scenario === 'missing-machine' ? {} : {
        machineId: scenario === 'wrong-machine' ? 'machine-1' : selectedMachineId,
      }), path: scenario === 'mapped' ? 'stack-state/agent-qa-fin2/workspace' : '/repo',
        ...(scenario === 'mapped' ? { sessionWorkspaceLocationV1: { v: 1, machineId: selectedMachineId,
          agentPath: 'stack-state/agent-qa-fin2/workspace', machinePath: '/repo' } } : {}), flavor: 'codex',
        ...(finishedTurn && scenario !== 'inactive-no-thread' ? { codexSessionId: 'native-thread' } : {}),
        ...(stopped ? { lifecycleState: 'stopped', lifecycleStateSince: 12 } : {}),
        ...(scenario === 'restarted' ? { lifecycleState: 'running', lifecycleStateSince: 13 } : {}),
      }) });
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (finishedTurn && path.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'none' } };
      if (finishedTurn && path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
        id: 'input', localId: 'input-1', seq: 7, createdAt: 7, updatedAt: 7,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } },
      } } };
      if (finishedTurn && path.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 12, turns: [{
        turnId: 'turn', status: inactive || stopped || liveSession ? 'cancelled' : 'failed', startedAt: 7, updatedAt: 12, terminalAt: 12,
        ...(inactive || stopped || liveSession ? {} : { lastRuntimeIssue: {
          v: 1, scope: 'primary_session', status: 'failed', occurredAt: 12,
          code: crashed ? 'acp_process_exited' : 'agent_session_error',
          source: crashed ? 'agent_process_exit' : 'agent_session_error',
        } }),
        transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], startSeqInclusive: 7, endSeqInclusive: 12, finalAssistantMessageSeq: null },
      }] } };
      if (finishedTurn && path.endsWith('/messages')) return { status: 200, data: { hasMore: false, messages: [] } };
      if (path.includes('/messages/by-local-id/')) throw Object.assign(new Error('Message not found'), {
        isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
      });
      if (path.endsWith('/pending')) return { status: 200, data: { pending: [], version: 0 } };
      throw new Error(`Unexpected HTTP boundary: ${path}`);
    });
    if (scenario === 'mapped') expect(await resolveWorkflowSessionConversation({
      credentials: { token: 'token', encryption: null }, sessionId, machineId: selectedMachineId,
    })).toMatchObject({ directory: '/repo' });
    const roster = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
      projection: { v: 2, generation: 1, agentsById: { codex: { id: 'codex', capabilities: {
        sessions: { open: supportsResume ? ['resume'] : ['create'], delivery: ['newTurn'], cancel: true },
      } } } } });
    const replacementAware = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new Error('An accepted participant cannot follow a replacement'));
    const exact = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async (request) => {
      expect(request.machineId).toBe(selectedMachineId);
      expect(request.requireCurrentMachine).toBe(true);
      if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        // An Agent-only daemon reply is available even when unrelated contribution work cannot finish.
        if (!request.request || typeof request.request !== 'object' || !('selection' in request.request)
          || request.request.selection !== 'agents') throw new Error('Unrelated contribution projection unavailable');
        return roster;
      }
      throw new Error('Unexpected machine RPC');
    });
    expect(await observeWorkflowInvocationRecoveryEvidence({ runId: 'run-1', credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      progress: { ...progress, ...(scenario === 'missing-witness' ? {} : { workspace: { descriptor: {
        machineId: selectedMachineId, directory: '/repo', checkoutRootPath: '/repo',
      } } }), execution: { kind: 'session', sessionId, localInputId: 'input-1' } },
      getRun: async () => { throw new Error('No invented Run'); },
      inspectContinuation: async (targetMachineId, input) => {
        expect(targetMachineId).toBe(selectedMachineId);
        expect(input).toEqual({ sessionId, selection: { v: 1, agentId: 'codex' } });
        return { status: 'answered', inspection: { type: 'available', protocolVersion: 1, sameSessionTransition: false } };
      },
    })).toEqual({ activity: finishedTurn ? 'not_active' : 'unknown', canReattach: authorized,
      canContinueConversation: authorized && (scenario === 'inactive' || scenario === 'crashed'
        || !(inactive || stopped || scenario === 'crashed-no-resume' || scenario === 'pending')) });
    expect(replacementAware).not.toHaveBeenCalled();
    if (!authorized || scenario === 'pending') expect(exact).not.toHaveBeenCalled();
  });
  it.each([
    ['Session', 'usage_limit', false], ['Session', 'agent_session_error', true],
    ['background Run', 'usage_limit', false], ['background Run', 'agent_session_error', true], ['background Run', 'finished', true],
  ] as const)('watches a %s step again unless its answer still is the usage limit (%s)', async (host, ended, canReattach) => {
    const sessionId = 'c111111111111111111111111';
    const issue = ended === 'finished' ? undefined
      : { v: 1, scope: 'primary_session', status: 'failed', code: ended, source: ended, occurredAt: 10 };
    // Only the Home's answers and the Machine calls are substituted.
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new Error('machine_away'));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'none' } };
      if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: { id: 'input', localId: 'input-1', seq: 7,
        createdAt: 7, updatedAt: 7, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } } } } };
      if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 12, turns: [{
        turnId: 'turn', status: 'failed', startedAt: 7, updatedAt: 12, terminalAt: 12, lastRuntimeIssue: issue,
        transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], startSeqInclusive: 7, endSeqInclusive: 12, finalAssistantMessageSeq: null } }] } };
      if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [] } };
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'machine-1', path: '/repo', flavor: 'codex' }) }) } };
      throw new Error(`Unexpected HTTP boundary: ${url}`);
    });
    expect(await observeWorkflowInvocationRecoveryEvidence({ runId: 'run-1', credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      progress: host === 'background Run' ? progress : { ...progress, workspace: { descriptor: {
        machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }, execution: { kind: 'session', sessionId, localInputId: 'input-1' } },
      getRun: async () => ({ run: { runId: 'native-run', callId: 'call', sidechainId: 'side', intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
        ...(issue ? { error: { code: ended, message: 'Stopped', runtimeIssueV1: issue } } : {}),
        inputTurns: { occurrenceId: 'occurrence', last: { turnId: 'turn', inputIds: ['input-1'],
          ...(issue ? { state: 'failed' } : { state: 'completed', result: { kind: 'text', value: 'done' } }) } } } }),
    })).toEqual({ activity: 'not_active', canReattach, canContinueConversation: false });
  });
  it.each(['remote', 'refused', 'wrong-machine', 'missing-witness'] as const)
  ('cancels a retained remote Session input only after verifying its frozen Machine (%s)', async scenario => {
    const sessionId = 'c111111111111111111111111';
    const localId = 'retained-input';
    const machineId = 'participant-machine';
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
      metadata: JSON.stringify({ machineId: scenario === 'wrong-machine' ? 'coordinator-machine' : machineId, path: '/repo' }) });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (path.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'none' } };
      if (path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
        id: 'question', seq: 1, localId, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } },
      } } };
      if (path.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 2,
        turns: [{ turnId: 'participant-turn', status: 'running', startedAt: 1, updatedAt: 2,
          transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1 } }] } };
      if (path.endsWith('/pending')) return { status: 200, data: { pending: [], version: 0 } };
      throw new Error(`Unexpected HTTP boundary: ${path}`);
    });
    const retire = vi.spyOn(axios, 'post').mockImplementation(async url => {
      if (!String(url).endsWith(`/pending/${localId}/discard`)) throw new Error('Unexpected Pending mutation');
      throw Object.assign(new Error('Input already materialized'), { isAxiosError: true,
        response: { status: 404, data: { error: 'not-found' } } });
    });
    const cancel = vi.spyOn(sessionRpc, 'callSessionRpc').mockImplementation(async request => {
      expect(request.sessionId).toBe(sessionId);
      expect(request.request).toEqual({ sessionId, localId });
      return scenario === 'refused' ? { ok: false, status: 'notRunning', sessionId, localId }
        : { ok: true, status: 'cancelled', sessionId, localId };
    });
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null },
      machineId: 'coordinator-machine', actionExecutor: { execute: async () => { throw new Error('No new native work'); } } });
    const result = await observe({ progress: { ...progress,
      ...(scenario === 'missing-witness' ? {} : { workspace: { descriptor: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
      execution: { kind: 'session', sessionId, localInputId: localId } }, terminalParent: true, cancellationRequested: true });
    expect(result).toMatchObject({ kind: 'unresolved', code: scenario === 'remote'
      ? 'session_input_turn_cancel_requested' : scenario === 'refused' ? 'notRunning' : 'workflow_conversation_unavailable',
      waitForCompletion: expect.any(Function) });
    expect(retire).toHaveBeenCalledTimes(scenario === 'remote' || scenario === 'refused' ? 1 : 0);
    expect(cancel).toHaveBeenCalledTimes(scenario === 'remote' || scenario === 'refused' ? 1 : 0);
  });
  it.each(['projects.script.run', 'session.spawn_new', 'execution.run.start'] as const)
  ('recovers strict no-effect setup review without settling or replaying the retained %s', async actionId => {
    const contract = freezeActionCompletionContractV1(projectCommandActionCompletionV1);
    const target = { key: 'command', serverId: 'home', machineId: 'worker', operationId: 'finite-op' };
    const accepted = { version: 1 as const, operationId: target.operationId, revision: 1, actionId, requestId: 'original',
      scope: { accountId: 'account', machineId: target.machineId }, title: 'Script', state: 'accepted' as const,
      cancellation: 'supported' as const, createdAt: 1, domainRef: { kind: 'projectCommand' as const,
        purpose: 'setup' as const, serverId: 'home', machineId: 'worker', workspaceRefId: 'workspace', cwd: '/workspace' } };
    const held = { ...accepted, revision: 2, setupReview: { kind: 'pendingApproval' as const,
      code: 'project_setup_consent_required' as const, reviewedEffectDigest: 'setup', reviewedEffect: { commands: [] } } };
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'controller',
      actionExecutor: { execute: async () => { throw new Error('No replay'); } },
      nativeActionOperations: { get: async () => ({ kind: 'found', operation: held }),
        cancel: async () => { throw new Error('Observation is not Stop'); },
        wait: async () => { throw new Error('Known human review must not start a terminal wait'); } },
    });
    expect(await observe({ progress: { ...progress, blockKind: actionId === 'projects.script.run' ? 'action' : 'step', execution: { kind: 'action',
      actionId: accepted.actionId, actionRequestId: 'original', localInputId: 'original', input: {},
      output: { operation: accepted }, awaitedOperations: [target] } },
      ...(actionId === 'projects.script.run' ? { frozenActionContract: { inputSchema: {}, outputSchema: contract.terminalOutputSchema, completion: contract } } : {}),
      terminalParent: false, cancellationRequested: false,
    })).toMatchObject({ kind: 'unresolved', code: held.setupReview.code, setupConsentOutput: { operation: held } });
  });
  it('retains finite cancellation custody until the exact operation has a terminal outcome', async () => {
    const contract = freezeActionCompletionContractV1(projectCommandActionCompletionV1);
    const target = { key: 'command', serverId: 'home', machineId: 'worker', operationId: 'finite-op' };
    const accepted = { version: 1 as const, operationId: target.operationId, revision: 2, actionId: 'projects.script.run',
      scope: { accountId: 'account', machineId: target.machineId }, title: 'Script', state: 'accepted' as const,
      cancellation: 'supported' as const, createdAt: 1,
      domainRef: { kind: 'projectCommand' as const, purpose: 'script' as const, serverId: 'output-home',
        machineId: 'output-worker', workspaceRefId: 'workspace', cwd: '/workspace' } };
    let terminal = false;
    let stops = 0;
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'controller',
      actionExecutor: { execute: async () => { throw new Error('No replay'); } },
      nativeActionOperations: {
        get: async (address) => { expect(address).toEqual(target); return { kind: 'found', operation: terminal
          ? { ...accepted, revision: 3, state: 'cancelled', startedAt: 1, settledAt: 2 } : accepted }; },
        cancel: async () => { stops++; return { kind: 'requested' }; },
        wait: async () => { terminal = true; return { kind: 'found', operation: { ...accepted, revision: 3,
          state: 'cancelled', startedAt: 1, settledAt: 2 } }; },
      },
    });
    const request = { progress: { ...progress, blockKind: 'action' as const, execution: { kind: 'action' as const,
      actionId: accepted.actionId, actionRequestId: 'request', localInputId: 'request', input: {},
      output: { operation: accepted }, awaitedOperations: [target] } },
      frozenActionContract: { inputSchema: {}, outputSchema: contract.terminalOutputSchema, completion: contract },
      terminalParent: false, cancellationRequested: true };
    expect(await observeWorkflowInvocationRecoveryEvidence({ runId: 'run-1', credentials: { token: 'token', encryption: null },
      machineId: 'controller', progress: request.progress, getRun: async () => { throw new Error('No invented Execution Run'); },
      getOperation: async (address) => { expect(address).toEqual(target); return { kind: 'found', operation: accepted }; } }))
      .toEqual({ activity: 'unknown', canReattach: true, canContinueConversation: false });
    const observing = await observe({ ...request, observationOnly: true });
    expect(observing).toMatchObject({ kind: 'unresolved' });
    expect(stops).toBe(0);
    const pending = await observe(request);
    expect(pending).toMatchObject({ kind: 'unresolved' });
    expect(stops).toBe(1);
    if (pending.kind !== 'unresolved' || !pending.waitForCompletion) throw new Error('Missing exact terminal observation');
    await pending.waitForCompletion();
    expect(await observe(request)).toEqual({ kind: 'cancelled', code: 'cancelled' });
    expect(stops).toBe(1);
  });

  it.each([
    ['review.settle_round', 'cancelled', { kind: 'cancelled', code: 'cancelled' }],
    ['review.settle_round', 'failed', { kind: 'outcome_uncertain', code: 'outcome_uncertain' }],
    ['review.apply', 'cancelled', { kind: 'outcome_uncertain', code: 'outcome_uncertain' }],
  ] as const)('reads an unanswered %s of a %s Run', async (actionId, state, expected) => {
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'controller',
      actionExecutor: { execute: async () => { throw new Error('No replay'); } } });
    expect(await observe({ progress: { ...progress, blockKind: 'action', execution: { kind: 'action', actionId,
      actionRequestId: 'request', localInputId: 'request', input: {} } }, run: { id: 'run-1', state },
      terminalParent: true, cancellationRequested: false })).toEqual(expected);
  });

  it('does not turn a recovered cold Session startup into a completed Workflow input', async () => {
    const operation = { version: 1, operationId: 'startup', revision: 3, actionId: 'session.spawn_new', requestId: 'original',
      scope: { accountId: 'account', machineId: 'worker' }, title: 'Create', state: 'succeeded',
      cancellation: 'supported', createdAt: 1, startedAt: 1, settledAt: 2, result: { sessionId: 'session' } };
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'worker',
      actionExecutor: { execute: async () => { throw new Error('Startup recovery cannot admit input'); } },
      nativeActionOperations: { get: async () => ({ kind: 'found', operation }),
        cancel: async () => { throw new Error('Terminal startup cannot be stopped again'); },
        wait: async () => { throw new Error('Terminal startup is already observed'); } },
    });
    expect(await observe({ progress: { ...progress, execution: { kind: 'action', actionId: operation.actionId,
      actionRequestId: 'original', localInputId: 'original', input: { creationKey: 'original' }, output: { operation },
      awaitedOperations: [{ key: 'startup', serverId: 'home', machineId: 'worker', operationId: operation.operationId }] } },
      terminalParent: false, cancellationRequested: false,
    })).toEqual({ kind: 'unresolved', code: 'workflow_native_startup_ready' });
  });

  it.each(['completed', 'pending', 'wrong_birth', 'wrong_request'] as const)(
    'observes the exact input after retained startup succeeds (%s)', async scenario => {
      const runId = 'workflow-run';
      const invocationId = progress.logicalInvocationRecordId;
      const creationKey = `workflow:${runId}:${invocationId}`;
      const sessionId = 'created-session';
      const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: invocationId });
      const correspondence = SessionCreationCorrespondenceV1Schema.parse({ v: 1,
        sessionCreationTag: deriveWorkflowSessionCreationTag('home', runId,
          scenario === 'wrong_birth' ? 'another-creation' : creationKey),
        recipe: { execution: { machineId: 'worker', directory: { kind: 'path', path: '/repo' } },
          organization: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'external.agent', localId: 'agent' } },
          modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null,
          configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
          terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null },
      });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: {
          session: createSessionRecordFixture({ id: sessionId, machineId: 'worker', encryptionMode: 'plain',
            metadata: JSON.stringify({ machineId: 'worker', path: '/repo', sessionCreationCorrespondenceV1: correspondence }) }),
        } };
        throw new Error('Unexpected startup recovery read');
      });
      const operation = { version: 1, operationId: 'startup', revision: 3, actionId: 'session.spawn_new',
        requestId: scenario === 'wrong_request' ? 'another-request' : creationKey,
        scope: { accountId: 'account', machineId: 'worker' }, title: 'Create', state: 'succeeded',
        cancellation: 'supported', createdAt: 1, startedAt: 1, settledAt: 2, result: { sessionId } };
      const observeSession = vi.fn(async () => ({ ok: true as const, sessionId, localId,
        result: scenario === 'pending' ? { kind: 'pending' as const } : { kind: 'final_text' as const, text: 'exact output' } }));
      const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'worker',
        actionExecutor: { execute: async () => { throw new Error('Recovery cannot start an Action'); } },
        observeSession,
        nativeActionOperations: { get: async () => ({ kind: 'found', operation }),
          cancel: async () => { throw new Error('Recovery must not stop healthy startup'); },
          wait: async () => { throw new Error('Startup is terminal'); } },
      });
      const observed = await observe({ run: { id: runId }, index: { id: invocationId, lifecycle: 'running' },
        progress: { ...progress, execution: { kind: 'action', actionId: operation.actionId,
          actionRequestId: creationKey, localInputId: creationKey, input: { creationKey }, output: { operation },
          awaitedOperations: [{ key: 'startup', serverId: 'home', machineId: 'worker', operationId: operation.operationId }] } },
        terminalParent: false, cancellationRequested: false,
      });
      if (scenario === 'wrong_birth' || scenario === 'wrong_request') {
        expect(observed.kind).toBe('unresolved');
        expect(observeSession).not.toHaveBeenCalled();
      } else {
        expect(observed).toMatchObject({ kind: scenario === 'pending' ? 'unresolved' : 'completed',
          ...(scenario === 'completed' ? { result: 'exact output' } : {}),
          execution: { kind: 'session', sessionId, localInputId: localId } });
        if (observed.kind === 'unresolved') expect(observed.waitForCompletion).toBeTypeOf('function');
      }
    });
  it('settles a recorded inputless Session creation without observing or cancelling an invented turn', async () => {
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => { throw new Error('Creation has no native Run'); } },
      observeSession: async () => { throw new Error('Creation has no input'); },
      cancelSession: async () => { throw new Error('Creation has no turn to cancel'); },
    });
    await expect(observe({ progress: { ...progress, execution: { kind: 'session_ready', sessionId: 'created-session' } },
      terminalParent: false, cancellationRequested: false })).resolves.toEqual({ kind: 'completed', result: '' });
  });

  it.each(['writing', 'complete', 'failed', 'admission_unknown'] as const)('reattaches %s narration without waiting for the retained process to terminate', async (scenario) => {
    const state = scenario === 'admission_unknown' ? 'writing' : scenario;
    const descriptor = { kind: 'review_walkthrough' as const, comparisonId: 'comparison-1' };
    const contract = freezeActionCompletionContractV1(getActionSpec('review.start').completion!);
    const narration = { runId: 'native-run', comparisonId: 'comparison-1', mode: 'continued_review', state: 'collecting' };
    const output = { success: true, sourceKey: 'comparison-1', metadata: { source: { kind: 'workingTree' }, sourceKey: 'comparison-1' },
      comparison: { id: 'comparison-1', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' }, endpoints: { before: 'a', after: 'b' },
        inventory: { state: 'complete', files: [], reasons: [] } }, requestedOutputs: ['walkthrough'],
      outputs: { walkthrough: { state, ...(state === 'complete' ? { value: { title: 'Changes', intro: '', stops: [], otherChangeRefs: [] } } : {}) } },
      analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
    };
    const snapshot = { run: { runId: 'native-run', callId: 'call', sidechainId: 'side', intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      ...(scenario === 'admission_unknown' ? { error: { code: 'execution_run_send_outcome_unknown' } } : {}) },
      structuredMeta: { kind: 'scm_diff_summary.v1', payload: output } };
    let outputWaits = 0;
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => { throw new Error('No effect during recovery'); } },
      nativeActionRuns: { get: async () => snapshot, stop: async () => { throw new Error('No stop'); },
        wait: async (_runId, _signal, selected) => { expect(selected).toEqual(descriptor); outputWaits++;
          return { ...snapshot, structuredMeta: { ...snapshot.structuredMeta,
            payload: { ...output, outputs: { walkthrough: { state: 'failed' } } } } }; },
      },
    });
    const result = await observe({ progress: { ...progress, blockKind: 'action', execution: {
      kind: 'action', actionId: 'review.start', actionRequestId: 'request', localInputId: 'request', input: {},
      output: { intent: 'review', sessionId: 's1', results: [{ key: 'codex', ok: true, result: { runId: 'native-run' } }], narration },
      awaitedRuns: [{ key: 'codex', runId: 'native-run', sessionId: 's1', observation: descriptor }],
    } }, frozenActionContract: { inputSchema: {}, outputSchema: contract.terminalOutputSchema, completion: contract },
    terminalParent: false, cancellationRequested: false });
    if (scenario === 'admission_unknown') {
      expect(result).toMatchObject({ kind: 'outcome_uncertain' });
      expect(outputWaits).toBe(0);
    } else if (state === 'writing') {
      expect(result.kind).toBe('unresolved');
      if (result.kind !== 'unresolved' || !result.waitForCompletion) throw new Error('Expected output observation');
      await result.waitForCompletion();
      expect(outputWaits).toBe(1);
    } else expect(result).toMatchObject({ kind: 'completed', result: { narration: { outcome: 'completed', runId: 'native-run' } } });
  });
  it('preserves an observed cancelled Session terminal without requesting cancellation again', async () => {
    const cancelSession = vi.fn(async () => ({ kind: 'turn_cancel_requested' as const }));
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => { throw new Error('Session observation cannot invoke an Action'); } },
      observeSession: async () => ({ ok: true, sessionId: 'session-1', localId: 'input-1',
        result: { kind: 'cancelled', message: 'stopped', usage: { inputTokens: 2, outputTokens: 3 } } }),
      cancelSession,
    });
    await expect(observe({
      progress: { ...progress, execution: { kind: 'session', sessionId: 'session-1', localInputId: 'input-1' } },
      terminalParent: false, cancellationRequested: true,
    })).resolves.toEqual({ kind: 'cancelled', code: 'session_input_cancelled', usage: { inputTokens: 2, outputTokens: 3 } });
    expect(cancelSession).not.toHaveBeenCalled();
  });
  it.each(['failed', 'cancelled', 'interrupted', 'completed'] as const)(
    'reopens an admitted start-and-wait receipt as %s', async kind => {
      const actionId = 'execution.run.start';
      const runId = 'admitted-workflow';
      const requestId = `${runId}/helper/0`;
      const input = { waitForCompletion: true };
      const start = { runId: 'native', callId: 'call', sidechainId: 'sidechain' };
      const run = { ...start, intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        startedAtMs: 1, finishedAtMs: 2 };
      const error = { code: 'provider_connection_not_found', message: 'The provider connection was not found.' };
      const status = kind === 'completed' ? 'succeeded' : kind;
      const wait = status === 'interrupted' ? { ok: true, status: 'running', disposition: 'observation_timeout',
        runId: start.runId, timeoutMs: 1_000, observedAtMs: 1_001, deadlineAtMs: 1_001 }
        : { ok: true, status, result: { run: { ...run, status, ...(status === 'failed' ? { error } : {}) } } };
      const result = { ...start, wait };
      const request = { v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId, actionArgs: input,
        summary: 'Start and wait', approval: { flow: 'deferred', result: 'optional' },
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home',
          accountId: 'owner', machineId: 'machine', actionId, requestId, caller: { kind: 'workflowRun', runId,
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
        execution: { executedAtMs: 3, ok: true, result },
      };
      const observe = createWorkflowInvocationRecoveryObserver({
        credentials: { token: 'token', encryption: null }, machineId: 'machine',
        actionExecutor: { execute: async action => {
          if (action !== 'approval.request.get') throw new Error('Already dispatched');
          return { ok: true, result: { artifactId: 'admitted-receipt', request } };
        } },
      });
      const settled = await observe({ run: { id: runId }, terminalParent: false, cancellationRequested: false,
        progress: { ...progress, blockKind: 'action', execution: {
          kind: 'action', actionId, actionRequestId: requestId, localInputId: 'input', input,
          output: { kind: 'approval_request_created', artifactId: 'admitted-receipt', actionId },
        } },
      });
      expect(settled).toEqual(kind === 'failed' ? { kind, result, code: error.code, message: error.message }
        : kind === 'cancelled' ? { kind, result, code: 'cancelled' }
          : kind === 'interrupted' ? { kind: 'failed', result, code: 'observation_timeout' }
            : { kind, result });
    });

  it.each(['plan', 'delegate'] as const)('settles an admitted %s after reopening with only the approval receipt', async intent => {
    const actionId = intent === 'plan' ? 'subagents.plan.start' : 'subagents.delegate.start';
    const completion = freezeActionCompletionContractV1(getActionSpec(actionId).completion!);
    const runId = 'workflow-run';
    const requestId = `${runId}/helper/0`;
    const input = {};
    const result = { intent, sessionId: null, results: [{ key: 'first', ok: true, result: { runId: 'child-ok' } }] };
    const request = { v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
      createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId, actionArgs: input,
      summary: 'Delegate', approval: { flow: 'deferred', result: 'optional' },
      decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home',
        accountId: 'owner', machineId: 'machine', actionId, requestId, caller: { kind: 'workflowRun', runId,
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
      execution: { executedAtMs: 3, ok: true, result },
    };
    const get = vi.fn(async (nativeRunId: string) => {
      return { run: { runId: nativeRunId, callId: 'call', sidechainId: 'side', intent,
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 },
      latestToolResult: { summary: 'Recorded result' } };
    });
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'machine',
      actionExecutor: { execute: async action => {
        if (action !== 'approval.request.get') throw new Error('Already dispatched');
        return { ok: true, result: { artifactId: 'admitted-receipt', request } };
      } },
      nativeActionRuns: { get, stop: async () => { throw new Error('Do not stop'); }, wait: async () => { throw new Error('Observation only'); } },
    });
    const observed = await observe({ run: { id: runId }, terminalParent: false, cancellationRequested: false, observationOnly: true,
      frozenActionContract: { inputSchema: {}, outputSchema: completion.terminalOutputSchema, completion },
      progress: { ...progress, blockKind: 'action', execution: { kind: 'action', actionId, actionRequestId: requestId,
        localInputId: 'input', input, output: { kind: 'approval_request_created', artifactId: 'admitted-receipt', actionId } } },
    });
    const outputKey = intent === 'plan' ? 'plans' : 'delegates';
    expect(observed).toMatchObject({ kind: 'completed', result: {
      [outputKey]: [{ runId: 'child-ok', value: { summary: 'Recorded result' } }],
    } });
    expect(get.mock.calls.map(([id]) => id)).toEqual(['child-ok']);
  });

  it('reobserves an admitted delegate after its connection returns without restarting either helper', async () => {
    const actionId = 'subagents.delegate.start';
    const completion = freezeActionCompletionContractV1(getActionSpec(actionId).completion!);
    const runId = 'workflow-run';
    const requestId = `${runId}/helper/0`;
    const input = {};
    const result = { intent: 'delegate', sessionId: null, results: [
      { key: 'first', ok: true, result: { runId: 'child-ok' } },
      { key: 'second', ok: true, result: { runId: 'child-unavailable' } },
    ] };
    const request = { v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
      createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId, actionArgs: input,
      summary: 'Delegate', approval: { flow: 'deferred', result: 'optional' },
      decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home',
        accountId: 'owner', machineId: 'machine', actionId, requestId, caller: { kind: 'workflowRun', runId,
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
      execution: { executedAtMs: 3, ok: true, result },
    };
    let online = false;
    const get = vi.fn(async (nativeRunId: string) => {
      if (nativeRunId === 'child-unavailable' && !online) throw new Error('Transport lost');
      return { run: { runId: nativeRunId, callId: 'call', sidechainId: 'side', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 },
      latestToolResult: { summary: nativeRunId === 'child-ok' ? 'Recorded result' : 'Recovered result' } };
    });
    const execute = vi.fn(async (action: string) => {
      if (action !== 'approval.request.get') throw new Error('Already dispatched');
      return { ok: true as const, result: { artifactId: 'admitted-receipt', request } };
    });
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'machine',
      actionExecutor: { execute },
      nativeActionRuns: { get, stop: async () => { throw new Error('Do not stop'); }, wait: async () => { throw new Error('Observation only'); } },
    });
    const retained = { run: { id: runId }, terminalParent: false, cancellationRequested: false, observationOnly: true,
      frozenActionContract: { inputSchema: {}, outputSchema: completion.terminalOutputSchema, completion },
      progress: { ...progress, blockKind: 'action' as const, execution: { kind: 'action' as const, actionId, actionRequestId: requestId,
        localInputId: 'input', input, output: { kind: 'approval_request_created', artifactId: 'admitted-receipt', actionId } } },
    };
    const observed = await observe(retained);
    expect(observed).toMatchObject({ kind: 'needs_attention', code: 'execution_run_observation_unavailable' });
    online = true;
    const reopened = await observe({ ...retained, progress: { ...retained.progress, execution: observed.execution } });
    expect(reopened).toMatchObject({ kind: 'completed', result: { delegates: [
      { runId: 'child-ok', value: { summary: 'Recorded result' } },
      { runId: 'child-unavailable', value: { summary: 'Recovered result' } },
    ] } });
    expect(execute.mock.calls).toEqual([['approval.request.get', expect.anything(), expect.anything()]]);
    expect(get.mock.calls.map(([id]) => id)).toEqual(['child-ok', 'child-unavailable', 'child-ok', 'child-unavailable']);
  });

  it.each(['running', 'succeeded'] as const)('reattaches a %s Action through exact native runs without effects or a retained wait', async (status) => {
    const contract = freezeActionCompletionContractV1(getActionSpec('review.start').completion!);
    let reads = 0;
    const execution = { kind: 'action' as const, actionId: 'review.start', actionRequestId: 'request', localInputId: 'request', input: {},
      output: { intent: 'review', sessionId: null, results: [{ key: 'codex', ok: true, result: { runId: 'native-run' } }] },
      awaitedRuns: [{ key: 'codex', runId: 'native-run' }] };
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => { throw new Error('Action observation bypass'); } },
      nativeActionRuns: { get: async (runId) => { reads++; return { run: {
        runId, callId: 'call', sidechainId: 'side', intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status, startedAtMs: 1,
      }, latestToolResult: { findings: [], reviewedFingerprint: 'fingerprint', commentIds: ['comment'], materialization: { kind: 'complete' } },
        usage: { inputTokens: 7, outputTokens: 2 } }; },
      stop: async () => { throw new Error('Observation-only stop'); },
      wait: async () => { throw new Error('Observation-only wait'); } },
    });
    const observed = await observe({ progress: { ...progress, blockKind: 'action', execution }, frozenActionContract: {
      inputSchema: {}, outputSchema: contract.terminalOutputSchema, completion: contract },
      terminalParent: false, cancellationRequested: false, observationOnly: true });
    if (status === 'running') expect(observed).toEqual({ kind: 'unresolved', code: 'execution_run_input_pending' });
    else expect(observed).toMatchObject({ kind: 'completed', result: { reviewedFingerprint: 'fingerprint', commentIds: ['comment'],
      perEngineOutcome: [{ key: 'codex', runId: 'native-run', outcome: 'completed' }] }, usage: { inputTokens: 7, outputTokens: 2 } });
    expect(reads).toBe(1);
  });
  it('passes a retained Session owner to native Run recovery', async () => {
    const contract = freezeActionCompletionContractV1(getActionSpec('review.start').completion!);
    const sessionIds: (string | undefined)[] = [];
    const execution = { kind: 'action' as const, actionId: 'review.start', actionRequestId: 'request', localInputId: 'request', input: {},
      output: { intent: 'review', sessionId: 'session-a', results: [{ key: 'codex', ok: true, result: { runId: 'native-run' } }] },
      awaitedRuns: [{ key: 'codex', runId: 'native-run', sessionId: 'session-a' }] };
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => { throw new Error('Action observation bypass'); } },
      nativeActionRuns: { get: async (runId, _signal, sessionId) => {
        sessionIds.push(sessionId);
        return { run: { runId, callId: 'call', sidechainId: 'side', intent: 'review',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
          runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1 },
          latestToolResult: { findings: [], reviewedFingerprint: 'fingerprint', commentIds: ['comment'], materialization: { kind: 'complete' } } };
      }, stop: async () => { throw new Error('Observation-only stop'); }, wait: async () => { throw new Error('Observation-only wait'); } },
    });
    const observed = await observe({ progress: { ...progress, blockKind: 'action', execution }, frozenActionContract: {
      inputSchema: {}, outputSchema: contract.terminalOutputSchema, completion: contract },
      terminalParent: false, cancellationRequested: false, observationOnly: true });
    expect(observed).toMatchObject({ kind: 'completed', result: {
      reviewedFingerprint: 'fingerprint', commentIds: ['comment'],
      perEngineOutcome: [{ key: 'codex', runId: 'native-run', outcome: 'completed' }],
    } });
    expect(sessionIds).toEqual(['session-a']);
  });
  it('never settles an invocation from another native execution run', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { run: {
      runId: 'another-native-run', callId: 'call', sidechainId: 'sidechain', intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
      inputTurns: { occurrenceId: 'occurrence', current: { turnId: 'turn', inputIds: ['input-1'], state: 'completed', result: { kind: 'text', value: 'wrong result' } } },
    } } }));
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute } as Parameters<typeof createWorkflowInvocationRecoveryObserver>[0]['actionExecutor'],
    });
    expect(await observe({ progress, terminalParent: false, cancellationRequested: false }))
      .toEqual({ kind: 'outcome_uncertain', code: 'execution_run_correspondence_mismatch' });
  });
  it('ends the Action of a stopped Run once none of the Runs it started works any more', async () => {
    const contract = freezeActionCompletionContractV1(getActionSpec('review.start').completion!);
    const execution = { kind: 'action' as const, actionId: 'review.start', actionRequestId: 'request', localInputId: 'request', input: {},
      output: { intent: 'review', sessionId: null, results: ['codex', 'claude'].map(key => ({ key, ok: true, result: { runId: `${key}-run` } })) },
      awaitedRuns: ['codex', 'claude'].map(key => ({ key, runId: `${key}-run` })) };
    let other: 'running' | null = 'running';
    const stopped: string[] = [];
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => { throw new Error('Action observation bypass'); } },
      nativeActionRuns: { get: async runId => runId === 'codex-run' || other === null
        ? { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' }
        : { run: { runId, callId: 'call', sidechainId: 'side', intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: other, startedAtMs: 1 } },
      stop: async runId => { stopped.push(runId); }, wait: async () => { throw new Error('Not waited for'); } },
    });
    const recover = () => observe({ progress: { ...progress, blockKind: 'action', execution }, frozenActionContract: {
      inputSchema: {}, outputSchema: contract.terminalOutputSchema, completion: contract }, terminalParent: true, cancellationRequested: true });
    expect(await recover()).toMatchObject({ kind: 'unresolved', code: 'execution_run_input_pending' });
    expect(stopped).toEqual(['claude-run']);
    other = null;
    expect(await recover()).toEqual({ kind: 'stopped', code: 'execution_run_input_not_observed' });
  });
  it('ends the step of a stopped Run whose computer has no record of its Run any more, and only then', async () => {
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => ({ ok: false as const, errorCode: 'execution_run_not_found', error: 'Not found' }) } as unknown as
        Parameters<typeof createWorkflowInvocationRecoveryObserver>[0]['actionExecutor'],
    });
    const recover = (runId: string, terminalParent: boolean, cancellationRequested = terminalParent) => observe({ progress: { ...progress, execution: { kind: 'detached_run', runId,
      localInputId: 'input-1', runtimeSelection: {} } }, terminalParent, cancellationRequested });
    expect(await recover('forgotten-run', true)).toEqual({ kind: 'stopped', code: 'execution_run_input_not_observed' });
    // Its Stop is still under way.
    expect(await recover('forgotten-run', false, true)).toEqual({ kind: 'cancelled', code: 'execution_run_input_not_observed' });
    // Nobody stopped this one, and nothing says which computer it was started on.
    expect(await recover('forgotten-run', false)).toEqual({ kind: 'unresolved', code: 'execution_run_not_found' });
    // The same answer comes for a Run another process of this computer still works on.
    await retainExecutionRunState({ runId: 'live-run', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Work',
      permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1 });
    expect(await recover('live-run', true)).toEqual({ kind: 'unresolved', code: 'execution_run_not_found' });
  });
  it('says that a Run nobody stopped has ended only when the computer it was started on has no record of it', async () => {
    const notFound = { ok: false as const, errorCode: 'execution_run_not_found', error: 'Not found' };
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute: async () => notFound } as unknown as Parameters<typeof createWorkflowInvocationRecoveryObserver>[0]['actionExecutor'],
      nativeActionRuns: { get: async () => notFound, stop: async () => { throw new Error('Nobody asked to stop it'); },
        wait: async () => { throw new Error('Not waited for'); } },
    });
    const contract = freezeActionCompletionContractV1(getActionSpec('review.start').completion!);
    const recover = (execution: NonNullable<WorkflowProgressEnvelopeV1['execution']>, options: Readonly<{ machineId?: string; observationOnly?: true }> = {}) =>
      observe({ progress: { ...progress, blockKind: execution.kind === 'action' ? 'action' : 'step', execution,
        workspace: { descriptor: { machineId: options.machineId ?? 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } },
      ...(execution.kind === 'action' ? { frozenActionContract: { inputSchema: {}, outputSchema: contract.terminalOutputSchema, completion: contract } } : {}),
      terminalParent: false, cancellationRequested: false, ...(options.observationOnly ? { observationOnly: true } : {}) });
    const step = (runId: string) => ({ kind: 'detached_run' as const, runId, localInputId: 'input-1', runtimeSelection: {} });
    const unresolved = { kind: 'unresolved', code: 'execution_run_not_found' };
    const ended = { kind: 'stopped', code: 'execution_run_input_not_observed', unrequested: true };

    const home = await mkdtemp(join(tmpdir(), 'happier-forgotten-run-'));
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    });
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    // It has no folder of Runs that could be read.
    expect(await recover(step('forgotten-run'))).toEqual(unresolved);
    await retainExecutionRunState({ runId: 'unreadable-run', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Work',
      permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1 });
    const records = (await readdir(home, { recursive: true })).filter(entry => /state-[^/\\]*\.sealed$/.test(entry));
    expect(records).toHaveLength(1);
    await writeFile(join(home, records[0]!), 'not a record');

    expect(await recover(step('forgotten-run'))).toEqual(ended);
    expect(await recover({ kind: 'action', actionId: 'review.start', actionRequestId: 'request', localInputId: 'request', input: {},
      output: { intent: 'review', sessionId: null, results: [{ key: 'codex', ok: true, result: { runId: 'forgotten-run' } }] },
      awaitedRuns: [{ key: 'codex', runId: 'forgotten-run' }] })).toEqual(ended);
    expect(await recover(step('unreadable-run'))).toEqual(unresolved);
    expect(await recover(step('forgotten-run'), { machineId: 'machine-2' })).toEqual(unresolved);
    expect(await recover(step('forgotten-run'), { observationOnly: true })).toEqual(unresolved);
    // Its start was never confirmed, so it may still come.
    expect(await recover({ kind: 'action', actionId: 'execution.run.start', actionRequestId: 'input-1:execution-run-start', localInputId: 'input-1',
      input: { runId: 'forgotten-run' } })).not.toMatchObject({ kind: 'stopped' });
  });
  it('lets a step whose Run is known to have ended be run again although its Run can no longer be read', async () => {
    const evidence = (ended: boolean, offline = false) => observeWorkflowInvocationRecoveryEvidence({ runId: 'run-1', credentials: { token: 'token', encryption: null },
      machineId: 'machine-1', progress: { ...progress, ...(ended ? { uncertainPriorEffects: { activity: 'stopped' as const } } : {}) },
      getRun: async () => { if (offline) throw new Error('machine_offline'); return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' }; } });
    expect(await evidence(false)).toEqual({ activity: 'unknown', canReattach: false, canContinueConversation: false });
    expect(await evidence(true)).toEqual({ activity: 'not_active', canReattach: false, canContinueConversation: false });
    expect(await evidence(false, true)).toMatchObject({ activity: 'unknown' });
    expect(await evidence(true, true)).toMatchObject({ activity: 'not_active' });
  });
  it('reattaches a stop-pending input by observation without requesting another effect', async () => {
    // The native transport is the boundary; exact-turn classification remains real.
    const execute = vi.fn(async (_actionId: string, _input: unknown, _context: unknown) => ({ ok: true as const, result: { run: {
      runId: 'native-run', callId: 'call', sidechainId: 'sidechain', intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
      inputTurns: { occurrenceId: 'occurrence', current: { turnId: 'turn', inputIds: ['input-1'], state: 'active' } },
    } } }));
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId: 'machine-1',
      actionExecutor: { execute } as Parameters<typeof createWorkflowInvocationRecoveryObserver>[0]['actionExecutor'],
    });
    const result = await observe({ progress, terminalParent: false, cancellationRequested: true,
      ...{ observationOnly: true } });
    expect(result).toEqual({ kind: 'unresolved', code: 'execution_run_input_pending' });
    expect(execute.mock.calls.map((call) => call[0])).toEqual(['execution.run.get']);
  });

  it('carries verified Session authorization from prepare to materialize (1 auth check instead of 2) and fails closed on cross-Account or revoked Session', async () => {
    const sessionId = 'c222222222222222222222222';
    const machineId = 'machine-auth-carry';
    const directory = '/repo/auth-carry';
    const accountACredentials: StoredCredentials = { token: 'token-account-a', encryption: null };
    const accountBCredentials: StoredCredentials = { token: 'token-account-b', encryption: null };
    let revoked = false;
    const sessionReadsByToken: string[] = [];

    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      const authHeader = String((config?.headers as Record<string, unknown> | undefined)?.Authorization ?? '');
      const token = authHeader.replace(/^Bearer\s+/i, '');
      if (path === '/v1/account/encryption/currentness') {
        return {
          status: 200,
          data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        };
      }
      if (path === `/v2/sessions/${sessionId}` || path === '/v2/sessions/c333333333333333333333333') {
        sessionReadsByToken.push(token);
        if (path !== `/v2/sessions/${sessionId}` || revoked || token !== accountACredentials.token) {
          return { status: 404, data: { error: 'Session not found' } };
        }
        return {
          status: 200,
          data: {
            session: createSessionRecordFixture({
              id: sessionId,
              encryptionMode: 'plain',
              active: true,
              metadata: JSON.stringify({ machineId, path: directory, flavor: 'codex' }),
            }),
          },
        };
      }
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
        return { status: 200, data: { sessions: [], hasNext: false, nextCursor: null } };
      }
      throw new Error(`Unexpected HTTP boundary: ${path}`);
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { sessions: [] } });

    const unused = async () => { throw new Error('Unexpected fresh/shared/producer conversation call'); };
    const ownerA = createProductionWorkflowConversationOwner({
      credentials: accountACredentials,
      machineId,
      createFreshConversation: unused,
      resolveSharedRunConversation: unused,
      resolveProducerConversation: unused,
      resolveExistingSessionConversation: params => resolveWorkflowSessionConversation({ credentials: accountACredentials, ...params }),
    });

    const originRequest = {
      runId: 'run-auth-carry',
      step: {
        kind: 'step',
        id: 'step-1',
        document: { text: 'Continue in origin', references: [], attachments: [] },
        input: [],
        result: { kind: 'text' },
      },
      invocation: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        invocationPath: { blockId: 'step-1', scope: [] },
        logicalInvocationRecordId: 'inv-1',
        attempt: '0',
      },
      execution: { conversation: { kind: 'origin_session' } },
      executionTarget: { kind: 'session' },
      originSessionId: sessionId,
      onOriginInputOffered: async () => {},
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    } satisfies Parameters<typeof ownerA.prepare>[0];
    const materializeRequest = (text: string, originSessionId = sessionId): Parameters<WorkflowStepExecutor>[0] => ({
      ...originRequest,
      originSessionId,
      input: { text, references: [], attachments: [], values: [] },
      beforeInputAdmission: async () => {},
      onInputAccepted: async () => { throw new Error('Materialization must not accept input'); },
      workspace: { machineId, directory, checkoutRootPath: directory },
    });

    // 1. Prepare -> materialize carries verified authorization: 1 session auth fetch, NOT 2.
    const prepared1 = await ownerA.prepare(originRequest);
    expect(prepared1.existing).toMatchObject({ sessionId, machineId, directory });
    expect(sessionReadsByToken).toEqual([accountACredentials.token]);

    const materialized1 = await ownerA.materialize(prepared1, materializeRequest('Continue in origin'));
    expect(materialized1).toMatchObject({ sessionId, machineId, directory });
    expect(sessionReadsByToken).toEqual([accountACredentials.token]);

    // 2. Cross-Account boundary: a prepared conversation from Account A cannot satisfy Account B's materialize.
    const preparedForCrossAccount = await ownerA.prepare(originRequest);
    const ownerB = createProductionWorkflowConversationOwner({
      credentials: accountBCredentials,
      machineId,
      createFreshConversation: unused,
      resolveSharedRunConversation: unused,
      resolveProducerConversation: unused,
      resolveExistingSessionConversation: params => resolveWorkflowSessionConversation({ credentials: accountBCredentials, ...params }),
    });
    await expect(ownerB.materialize(preparedForCrossAccount, materializeRequest('Cross-account attempt')))
      .rejects.toMatchObject({ code: 'workflow_conversation_unavailable' });

    // 3. Mismatched requested sessionId at materialize must NOT reuse carried authorization from a different session.
    const preparedForMismatch = await ownerA.prepare(originRequest);
    await expect(ownerA.materialize(preparedForMismatch,
      materializeRequest('Mismatched requested session', 'c333333333333333333333333')))
      .rejects.toMatchObject({ code: 'workflow_conversation_unavailable' });

    // 4. Revocation at the next natural boundary (next step prepare) fails closed immediately.
    revoked = true;
    await expect(ownerA.prepare({
      ...originRequest,
      step: { ...originRequest.step, id: 'step-2' },
      invocation: { ...originRequest.invocation, invocationPath: { blockId: 'step-2', scope: [] }, logicalInvocationRecordId: 'inv-2' },
    })).rejects.toMatchObject({ code: 'workflow_conversation_unavailable' });
  });
});
