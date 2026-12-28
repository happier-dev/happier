import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createExternalSessionActionOperationOwner, projectExternalSessionActionOperation } from '@/session/actions/externalSessions/actionOperationOwner';
import { createExternalSessionMaterializeActionExecutor } from '@/session/actions/externalSessions/materializeAction';
import { createExternalSessionOperationExclusion } from '@/session/external/operationExclusion';
import { createExternalSessionOperationPrivateStagingStore } from '@/session/external/staging/operationPrivateStaging';
import { captureExternalSessionOperationAccountAdmission, readExternalSessionOperationRecord } from '@/session/actions/externalSessions/operationRecordStore';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalSessionOperationRecordV1Schema, resolveExternalSessionOperationTimelineV1, type ExternalSessionOperationRecordV1 } from '@happier-dev/protocol';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { registerActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { ACTION_OPERATION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/operations/v1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { acknowledgeExternalSessionOperationProgressProjection, compactExternalSessionOperationRecordToTerminalReceipt, mutateExternalSessionOperationRecordAtRevision, writeExternalSessionOperationRecord } from '@/session/actions/externalSessions/operationRecordStore';
import { registerMachineExternalSessionsRpcHandlers } from './rpcHandlers.externalSessions';
import type { ActionOperationDomainOwner } from '@/daemon/actionOperations/actionOperationTypes';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createHostExternalSessionActionAdapter } from '@/session/actions/externalSessions/hostExternalSessionActionTransport';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { executePluginExternalSessionAction } from '@/session/actions/externalSessions/pluginExternalSessionActionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { requesterActionContext, type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { AgentStartSessionCallerV1Schema } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

const environment = vi.hoisted(() => ({ activeServerDir: '', accountId: 'account-1' as string | null,
  useLoopbackHome: false,
  afterCredentialRead: null as (() => void) | null,
  session: null as null | { id: string; metadata: string; metadataVersion: number; metadataLayoutVersion: 1;
    ownerMetadata: import('@happier-dev/protocol').SessionOwnerMetadataEnvelopeV1;
    agentState: string | null; agentStateVersion: number; encryptionMode: 'plain' },
}));
// Configuration and credential storage are genuine environment boundaries.
vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: { ...actual.configuration, get activeServerDir() { return environment.activeServerDir; } } };
});
vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return { ...actual, readStoredCredentials: async () => {
    const credentials = environment.accountId ? ({
      token: `e30.${Buffer.from(JSON.stringify({ sub: environment.accountId })).toString('base64url')}.signature`,
      encryption: null,
    }) : null;
    environment.afterCredentialRead?.();
    return credentials;
  } };
});

// The boot/reconnect repair path runs real owner logic; HTTP session lookup is offline in this fixture.
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>();
  return { ...actual, fetchSessionById: async (request: Parameters<typeof actual.fetchSessionById>[0]) => {
      if (environment.useLoopbackHome) return actual.fetchSessionById(request);
      if (environment.session && request.token !== 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature') throw new Error('Wrong Account Session read');
      return environment.session;
    },
    patchSessionMetadataEnvelopeTuple: async (request: Parameters<typeof actual.patchSessionMetadataEnvelopeTuple>[0]) => {
      const session = environment.session;
      if (!session || request.patch.mode !== 'owner') throw new Error('Unexpected Session tuple write');
      if (request.token !== 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature') throw new Error('Wrong Account Session write');
      session.metadata = request.patch.sharedMetadata.ciphertext;
      session.ownerMetadata = request.patch.ownerMetadata;
      session.agentState = request.patch.agentState.ciphertext;
      session.metadataVersion += 1;
      session.agentStateVersion += 1;
      return { success: true as const, metadataLayoutVersion: 1 as const,
        sharedMetadata: { version: session.metadataVersion }, ownerMetadata: { version: session.metadataVersion },
        agentState: { version: session.agentStateVersion } };
    },
  };
});

vi.mock('@/api/client/credentialAxios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client/credentialAxios')>();
  return { ...actual, default: { ...actual.default, get: async (...args: Parameters<typeof actual.default.get>) => {
    const [url] = args;
    if (environment.useLoopbackHome && new URL(url).pathname.startsWith('/v2/sessions/')) {
      return actual.default.get(...args);
    }
    if (new URL(url).pathname !== '/v1/account/encryption/currentness') throw new Error('Unexpected Home GET');
    return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
  } } };
});

const roots: string[] = [];
const registrations: ReturnType<typeof registerMachineExternalSessionsRpcHandlers>[] = [];
afterEach(async () => {
  environment.afterCredentialRead = null;
  environment.useLoopbackHome = false;
  environment.accountId = 'account-1';
  environment.session = null;
  for (const registration of registrations.splice(0)) await registration.dispose();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function record(): ExternalSessionOperationRecordV1 {
  const request: ExternalSessionOperationRecordV1['request'] = {
    v: 1, idempotencyKey: 'activity-import-1', sessionId: 'session-1',
    source: { machineId: 'machine-1', remoteSessionId: 'remote-1',
      qualifiedIdentity: { v: 1, agent: { pluginId: 'example.plugin', localId: 'example' }, source: { kind: 'jsonl', contractVersion: 1 } },
      linkGeneration: 'link-1', sourceGeneration: 'source-1', sourceCustody: { kind: 'development', registeredRootId: 'contribution-1' } },
    plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null,
  };
  return {
    v: 1, operationId: 'external-materialize:activity-1', revision: 0, request,
    status: 'awaiting_user_resume', phase: 'validating', timeline: resolveExternalSessionOperationTimelineV1(request),
    createdAtMs: Date.now(), updatedAtMs: Date.now(), priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
    checkpoint: { sourcePagesRead: 0, stagedItemCount: 0, importedItemCount: 0,
      requiredItemFailures: { total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false, diagnostics: [] } },
    bindings: { operationClaimId: 'claim-1' }, progressProjection: { acknowledgedRevision: null },
    canonicalOwnerEvidence: { linkedSessionRevision: 1 }, fence: { kind: 'none' }, retryTargetPhase: 'validating',
  };
}

async function register(retainedDirectory?: string) {
  environment.activeServerDir = retainedDirectory ?? await mkdtemp(join(tmpdir(), 'happier-external-activity-'));
  if (!retainedDirectory) roots.push(environment.activeServerDir);
  const snapshots: unknown[] = [];
  const runtime = createHostActionOperationRuntime({ machineId: 'machine-1', resolveAccountId: async () => 'account-1', publishSnapshot: (snapshot) => { snapshots.push(snapshot); } });
  let installedOwner: ActionOperationDomainOwner | undefined;
  let onDeleted: Parameters<NonNullable<Parameters<typeof registerMachineExternalSessionsRpcHandlers>[0]['subscribeSessionDeletedChanges']>>[0] | null = null;
  const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine-1', encryptionMode: 'plain' });
  const registration = registerMachineExternalSessionsRpcHandlers({
    rpcHandlerManager,
    machineId: 'machine-1', actionOperations: {
      attachOwner(owner) { installedOwner = owner; return runtime.attachOwner(owner); },
    },
    executeExternalSessionHistoricalImportCommand: async () => { throw new Error('Unexpected historical import network command in observation fixture'); },
    subscribeSessionDeletedChanges: (listener) => { onDeleted = listener; return () => { onDeleted = null; }; },
  });
  registrations.push(registration);
  if (!installedOwner) throw new Error('External Action operation owner was not installed');
  return { runtime, snapshots, owner: installedOwner, rpcHandlerManager,
    hostActionExecutor: registration.hostExternalSessionActionExecutor,
    pluginAdmissionOwner: registration.pluginAdmissionOwner, deleteSession: async () => {
    if (!onDeleted) throw new Error('Session deletion feed is not attached');
    await onDeleted({ sessionId: 'session-1', cursor: 1, accountScope: { activeServerDir: environment.activeServerDir, accountSubject: 'account-1' } });
  } };
}

describe('durable external operations in shared Action Operations', () => {
  it('cancels held Home requests from startup and reconnect before disposing', async () => {
    environment.activeServerDir = await mkdtemp(join(tmpdir(), 'happier-external-repair-stop-'));
    roots.push(environment.activeServerDir);
    const { retryTargetPhase: _retryTarget, ...interrupted } = record();
    const unfinished = ExternalSessionOperationRecordV1Schema.parse({ ...interrupted, status: 'running' });
    await writeExternalSessionOperationRecord(environment.activeServerDir, unfinished);
    const requestClosed: Promise<void>[] = [];
    const sessionRequests: string[] = [];
    const home = createServer((request, response) => {
      if (request.method !== 'GET' || !request.url?.startsWith('/v2/sessions/')) {
        response.writeHead(404).end();
        return;
      }
      sessionRequests.push(request.url);
      requestClosed.push(new Promise<void>((resolve) => response.once('close', resolve)));
    });
    await new Promise<void>((resolve) => home.listen(0, '127.0.0.1', resolve));
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Expected a loopback Home address');
    const url = `http://127.0.0.1:${address.port}`;
    environment.useLoopbackHome = true;
    const registration = runWithServerHttpBaseUrl(url, () => registerMachineExternalSessionsRpcHandlers({
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'machine-1', encryptionMode: 'plain' }),
    }));
    let resumed: Promise<void> | undefined;
    let disposed: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(sessionRequests).toHaveLength(1));
      resumed = Promise.resolve(runWithServerHttpBaseUrl(url, () => registration.connectivityResource!.resume()));
      await vi.waitFor(() => expect(sessionRequests).toHaveLength(2));
      let settled = false;
      disposed = registration.dispose().then(() => { settled = true; });
      await vi.waitFor(() => expect(settled, 'shutdown waits for the held Home request').toBe(true));
      await resumed;
      await Promise.all(requestClosed);
      expect(sessionRequests.every((path) => path.startsWith('/v2/sessions/session-1'))).toBe(true);
      await expect(readExternalSessionOperationRecord(environment.activeServerDir, unfinished.operationId))
        .resolves.toEqual(unfinished);
    } finally {
      const closed = new Promise<void>((resolve) => home.close(() => resolve()));
      home.closeAllConnections();
      await closed;
      await Promise.all([disposed ?? registration.dispose(), resumed]);
      environment.useLoopbackHome = false;
    }
  });

  it('returns the interrupted import public reference through the local Action adapter', async () => {
    const { hostActionExecutor } = await register();
    const initial = ExternalSessionOperationRecordV1Schema.parse({ ...record(), revision: 2,
      phase: 'staging', retryTargetPhase: 'staging',
      error: { code: 'source_unavailable', message: 'Source is unavailable', retryable: true, occurredAtMs: Date.now() } });
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial);
    const reference = { sessionId: initial.request.sessionId, operationId: initial.operationId, revision: initial.revision };
    const actionId = 'sessions.external.operation.status.get';
    const spec = getActionSpec(actionId);
    const context = { surface: 'cli' as const };
    // Control: the same registered owner serves the captured running-daemon
    // RPC shape before the semantic Action consumer applies its stricter output.
    const raw = await hostActionExecutor.execute(actionId, reference, context);
    expect(raw.ok && spec.surfaceBindings?.rpc?.outputSchema.safeParse(raw.result).success).toBe(true);
    expect(raw).toMatchObject({ ok: true, result: { ok: true, progress: {
      operationId: initial.operationId, revision: 2, status: 'awaiting_user_resume', phase: 'staging',
    } } });
    const execute = createHostExternalSessionActionAdapter({
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      execute: ({ actionId, input, context }) => hostActionExecutor.execute(actionId, input, context),
    });
    const result = await execute({ actionId, input: reference, context });
    expect(result).toEqual({ ok: true, result: { ok: true, operation: reference, presentation: {
      v: 1, operationId: initial.operationId, revision: 2, kind: 'materialize',
      status: 'awaiting_user_resume', phase: 'staging',
    } } });
    expect(result.ok && spec.outputSchema!.safeParse(result.result).success).toBe(true);
  });

  it.each([
    { status: 'completed', revision: 5, stale: false },
    { status: 'cancelled', revision: 5, stale: false },
    { status: 'completed', revision: 4, stale: true },
  ] as const)('reads compacted $status status at revision $revision through the local Action adapter', async ({ status, revision, stale }) => {
    const { hostActionExecutor, rpcHandlerManager } = await register();
    const initial = record();
    const completed = status === 'completed';
    // A cancelled initial import still has an actionable Discard. Use a
    // cancelled external-linked takeover, which the owner can compact.
    const request = completed ? initial.request : {
      ...initial.request, plan: 'takeover' as const, targetDirectory: '/workspace', targetRuntimeMode: 'terminal' as const,
    };
    const phase = completed ? 'publishing' : 'finalizing';
    const settled = ExternalSessionOperationRecordV1Schema.parse({
      ...initial,
      revision: 5,
      request,
      timeline: resolveExternalSessionOperationTimelineV1(request),
      status,
      phase,
      currentStorageState: completed ? 'snapshot_complete' : 'machine_only',
      retryTargetPhase: undefined,
      ...(completed ? {
        checkpoint: { ...initial.checkpoint, acceptedThroughServerSeq: 0, acknowledgedBatchId: 'final-batch' },
        publication: {
          materializationPublicationId: 'publication-1', materializedThroughSourceAt: 2, publishedThroughServerSeq: 0,
        },
      } : { cancellation: { requestedAtMs: initial.updatedAtMs, requestedAtRevision: 4 } }),
      terminalResult: { kind: status },
    });
    await writeExternalSessionOperationRecord(environment.activeServerDir, settled);
    await acknowledgeExternalSessionOperationProgressProjection({
      activeServerDir: environment.activeServerDir, operationId: settled.operationId, projectedRevision: settled.revision,
    });
    await expect(compactExternalSessionOperationRecordToTerminalReceipt({
      activeServerDir: environment.activeServerDir, operationId: settled.operationId,
      expectedRevision: settled.revision, stagingDisposition: completed ? 'missing' : 'not_applicable',
    })).resolves.toEqual(expect.objectContaining({ status: 'compacted' }));

    const actionId = 'sessions.external.operation.status.get';
    const reference = { sessionId: settled.request.sessionId, operationId: settled.operationId, revision };
    const context = { surface: 'cli' as const };
    const execute = createHostExternalSessionActionAdapter({
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      execute: ({ actionId, input, context }) => hostActionExecutor.execute(actionId, input, context),
    });
    const result = await execute({ actionId, input: reference, context });
    if (stale) {
      expect(result).toMatchObject({ ok: true, result: { ok: false, error: { code: 'stale_revision' } } });
    } else {
      expect(result).toEqual({ ok: true, result: { ok: true, operation: reference, presentation: {
        v: 1, operationId: settled.operationId, revision, kind: completed ? 'materialize' : 'takeover_external_linked', status, phase,
      } } });
    }
    if (!result.ok) throw new Error('Expected operation status result.');
    await expect(rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_STATUS_GET, reference))
      .resolves.toEqual(result.result);
  });

  it('returns the completed linked takeover for an earlier Retry reference after compaction', async () => {
    const { hostActionExecutor, rpcHandlerManager } = await register();
    const initial = record();
    const request = {
      ...initial.request, plan: 'takeover' as const, targetDirectory: '/workspace', targetRuntimeMode: 'terminal' as const,
    };
    const completed = ExternalSessionOperationRecordV1Schema.parse({
      ...initial,
      operationId: 'external-takeover:lost-reply',
      revision: 5,
      request,
      timeline: resolveExternalSessionOperationTimelineV1(request),
      status: 'completed',
      phase: 'finalizing',
      retryTargetPhase: undefined,
      terminalResult: { kind: 'completed' },
    });
    await writeExternalSessionOperationRecord(environment.activeServerDir, completed);
    await acknowledgeExternalSessionOperationProgressProjection({
      activeServerDir: environment.activeServerDir, operationId: completed.operationId, projectedRevision: completed.revision,
    });
    await expect(compactExternalSessionOperationRecordToTerminalReceipt({
      activeServerDir: environment.activeServerDir, operationId: completed.operationId,
      expectedRevision: completed.revision, stagingDisposition: 'not_applicable',
    })).resolves.toMatchObject({ status: 'compacted' });

    const reference = { sessionId: request.sessionId, operationId: completed.operationId, revision: 4 };
    const execute = createHostExternalSessionActionAdapter({
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      execute: ({ actionId, input, context }) => hostActionExecutor.execute(actionId, input, context),
    });
    const result = await execute({
      actionId: 'sessions.external.operation.retry',
      input: reference,
      context: { surface: 'cli' },
    });
    expect(result).toMatchObject({ ok: true, result: {
      ok: true, operation: { ...reference, revision: completed.revision },
      presentation: { kind: 'takeover_external_linked', status: 'completed', phase: 'finalizing' },
    } });
    if (!result.ok) throw new Error('Expected operation Retry result.');
    const retry = RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RETRY;
    await expect(rpcHandlerManager.invokeLocal(retry, reference)).resolves.toEqual(result.result);
    await expect(rpcHandlerManager.invokeLocal(retry, { ...reference, sessionId: 'different-session' }))
      .resolves.toMatchObject({ ok: false, error: { code: 'operation_not_found' } });
    await expect(rpcHandlerManager.invokeLocal(retry, { ...reference, revision: completed.revision + 1 }))
      .resolves.toMatchObject({ ok: false, error: { code: 'stale_revision' } });
  });

  it('reads semantic linked status through the same local transport owner', async () => {
    const { hostActionExecutor } = await register();
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
      metadata: { machineId: 'machine-1', externalSessionV1: { v: 1, machineId: 'machine-1',
        agentId: 'example', remoteSessionId: 'remote-1', source: { kind: 'jsonl' }, linkedAtMs: 1,
        qualifiedIdentity: record().request.source.qualifiedIdentity } },
    });
    environment.session = { id: 'session-1', metadata: fields.sharedMetadata.ciphertext,
      metadataVersion: 1, metadataLayoutVersion: 1, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState, agentStateVersion: 0, encryptionMode: 'plain' };
    const actionId = 'sessions.external.status.get';
    const context = { surface: 'cli' as const };
    const transportInput = { sessionId: 'session-1', machineId: 'machine-1', agentId: 'example',
      remoteSessionId: 'remote-1', source: { kind: 'jsonl' } };
    const raw = await hostActionExecutor.execute(actionId, transportInput, context);
    expect(raw).toMatchObject({ ok: true, result: { ok: true, machineOnline: true } });
    const execute = createHostExternalSessionActionAdapter({
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      execute: ({ actionId, input, context }) => hostActionExecutor.execute(actionId, input, context),
    });
    const result = await execute({ actionId, input: { sessionId: 'session-1' }, context });
    expect(result).toMatchObject({ ok: true, result: { ok: true, machineOnline: true,
      canTakeOverDirect: false, canTakeOverPersist: false } });
    expect(result.ok && getActionSpec(actionId).outputSchema!.safeParse(result.result).success).toBe(true);
  });

  it('opens the source as the admitting agent Session Account after the installed Account has changed', async () => {
    const { hostActionExecutor } = await register();
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null };
    const sessionId = 'session-1';
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
      metadata: { machineId: 'machine-1' },
    });
    environment.session = { id: sessionId, metadata: fields.sharedMetadata.ciphertext,
      metadataVersion: 1, metadataLayoutVersion: 1, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState, agentStateVersion: 0, encryptionMode: 'plain' };
    environment.accountId = 'account-2';
    const receiver = (localCredentials: typeof credentials) => createHostExternalSessionActionAdapter({
      credentials: localCredentials, receivingMachineId: 'machine-1',
      execute: ({ actionId, input, context, externalSessionOperationAdmission }) =>
        hostActionExecutor.execute(actionId, input, { ...context, externalSessionOperationAdmission }),
    });
    const input = { request: { v: 1, idempotencyKey: 'native-import-request', sessionId,
      plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null,
      targetAgent: { pluginId: 'happier.agent.kilo', localId: 'kilo' } } };
    const request = {
      actionId: EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID,
      input,
      context: {
        surface: 'agent', authority: 'account_automation',
        actionCaller: AgentStartSessionCallerV1Schema.parse({
          kind: 'session', sessionId: 'agent-caller', starterDepth: 0, turnDepth: 0,
        }),
      },
    } as const;
    await expect(receiver(credentials)(request)).resolves.toMatchObject({ ok: true, result: { ok: false, error: {
      code: 'source_unavailable', message: 'The source Link is unavailable on this Machine.',
    } } });
    // The fixture Home rejects the other Account at its Session boundary. The
    // exact same source ID and request key cannot disclose its Link or replay.
    await expect(receiver({ ...credentials, token: 'e30.eyJzdWIiOiJhY2NvdW50LTIifQ.signature' })(request))
      .resolves.toMatchObject({ ok: true, result: { ok: false, error: {
        code: 'source_unavailable', message: 'The source Session is unavailable to this Account.',
      } } });
  });

  it('refuses a signed requester without their own custody before opening the installed Account’s Session', async () => {
    const { hostActionExecutor, pluginAdmissionOwner } = await register();
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null };
    const sessionId = 'session-1';
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
      metadata: { machineId: 'machine-1' },
    });
    environment.session = { id: sessionId, metadata: fields.sharedMetadata.ciphertext,
      metadataVersion: 1, metadataLayoutVersion: 1, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState, agentStateVersion: 0, encryptionMode: 'plain' };
    const context = {
      surface: 'agent' as const,
      externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'fixture-authorization', binding: {
          accountId: 'account-2', custodianAccountId: 'account-1', serverIdentityId: 'fixture-home',
          machineId: 'machine-1', installationId: 'installation', admittedMachineRole: 'manage',
          authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
          actionId: EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, requestId: 'native-import-without-custody',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine-1' },
        },
      }),
    };
    const input = { request: { v: 1, idempotencyKey: 'native-import-without-custody', sessionId,
      plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null,
      targetAgent: { pluginId: 'happier.agent.kilo', localId: 'kilo' } } };
    const host = createHostExternalSessionActionAdapter({
      credentials, receivingMachineId: 'machine-1',
      execute: ({ actionId, input, context, externalSessionOperationAdmission }) =>
        hostActionExecutor.execute(actionId, input, { ...context, externalSessionOperationAdmission }),
    });
    const refusal = { ok: false, errorCode: 'not_allowed', effectAttempted: false };
    const actionId = EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID;
    const [hostResult, pluginResult] = await Promise.all([
      host({ actionId, context, input }),
      executePluginExternalSessionAction({ actionId, context, input, credentials, pluginId: 'example.plugin' },
        { materializeStart: pluginAdmissionOwner?.materializeStart }),
    ]);
    expect(hostResult).toMatchObject(refusal);
    expect(pluginResult).toMatchObject(refusal);
  });

  it('uses the admitted native Import requester when the installed Account changes', async () => {
    const { hostActionExecutor } = await register();
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null };
    const sessionId = 'session-1';
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
      metadata: { machineId: 'machine-1' },
    });
    environment.session = { id: sessionId, metadata: fields.sharedMetadata.ciphertext,
      metadataVersion: 1, metadataLayoutVersion: 1, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState, agentStateVersion: 0, encryptionMode: 'plain' };
    environment.accountId = 'account-2';
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'fixture-authorization', binding: {
        accountId: 'account-1', custodianAccountId: 'account-1', serverIdentityId: 'fixture-home',
        machineId: 'machine-1', installationId: 'installation', admittedMachineRole: 'manage',
        authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
        actionId: EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, requestId: 'native-import-custody',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine-1' },
      },
    });
    // The verified receiving-owner port is the boundary here. It carries a
    // private reader unavailable to arbitrary serialized Action inputs.
    const transport: RequesterAccountActionTransportContext = {
      credentials, authorization, serverHttpBaseUrl: 'https://fixture-home.example.test',
      isCurrent: async () => true, resolveEncryption: async () => null,
    };
    const callerInputAuthorization = Object.defineProperty(authorization, 'requesterAccountProjection', {
      value: { [requesterActionContext]: transport },
    });
    const input = { request: { v: 1, idempotencyKey: 'native-import-custody', sessionId,
      plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null,
      targetAgent: { pluginId: 'happier.agent.kilo', localId: 'kilo' } } };
    await expect(hostActionExecutor.execute(EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, input, {
      surface: 'agent', callerInputAuthorization,
      actionCaller: AgentStartSessionCallerV1Schema.parse({
        kind: 'session', sessionId: 'agent-caller', starterDepth: 0, turnDepth: 0,
      }),
    })).resolves.toMatchObject({ ok: true, result: { ok: false, error: {
      code: 'not_allowed', message: 'Native Import requires the requester Account’s Agent settings.',
    } } });
  });

  it('keeps shared Stop in its admitted Account when the selected Account changes before local dispatch', async () => {
    const { owner } = await register();
    const initial = record();
    const scopeA = { activeServerDir: environment.activeServerDir, accountSubject: 'account-1' };
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial, { accountScope: scopeA });
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null },
      accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata: {}, agentState: null,
    });
    environment.session = { id: initial.request.sessionId, metadata: fields.sharedMetadata.ciphertext,
      metadataVersion: 1, metadataLayoutVersion: 1, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState, agentStateVersion: 0, encryptionMode: 'plain' };
    environment.afterCredentialRead = () => {
      environment.afterCredentialRead = null;
      environment.accountId = 'account-2';
    };
    await expect(owner.cancel({ accountId: 'account-1', machineId: 'machine-1' }, initial.operationId))
      .resolves.toEqual({ kind: 'requested' });
    await expect(readExternalSessionOperationRecord(environment.activeServerDir, initial.operationId, scopeA))
      .resolves.toMatchObject({ status: 'cancelled' });
    await expect(owner.get({ accountId: 'account-2', machineId: 'machine-1' }, initial.operationId)).resolves.toBeNull();
  });

  it('keeps a foreign requester Browser operation readable without probing the custodian external-session partition', async () => {
    const { runtime } = await register();
    const initial = record();
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial);
    runtime.store.create({ operationId: 'requester-browser', actionId: 'browser.view.open', title: 'Open Browser',
      scope: { accountId: 'requester', machineId: 'machine-1' }, cancellation: 'unsupported', inputIdentity: '{}' });
    const context = { machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'account-1', machineId: 'machine-1',
      installationId: 'installation', role: 'use' as const, encryptionMode: 'e2ee' as const }, verifyMachineAdmissionCurrent: async () => true };
    await expect(runtime.handlers.list({}, context)).resolves.toMatchObject({ items: [{ operationId: 'requester-browser' }] });
    await expect(runtime.handlers.get({ operationId: 'requester-browser' }, context)).resolves.toMatchObject({ kind: 'found' });
    await expect(runtime.handlers.get({ operationId: initial.operationId }, context)).resolves.toEqual({ kind: 'not_found' });
    await expect(runtime.handlers.cancel({ operationId: initial.operationId }, context)).resolves.toEqual({ kind: 'not_found' });
    await expect(runtime.handlers.list({})).resolves.toMatchObject({ items: [{ operationId: initial.operationId }] });
    await expect(readExternalSessionOperationRecord(environment.activeServerDir, initial.operationId))
      .resolves.toMatchObject({ status: initial.status, revision: initial.revision });
    environment.accountId = null;
    try {
      await expect(runtime.handlers.list({})).rejects.toMatchObject({ reason: 'account_scope_unavailable' });
    } finally { environment.accountId = 'account-1'; }
  });
  it('rebuilds activity from the durable owner and publishes every committed revision without completing at admission', async () => {
    const { runtime, snapshots } = await register();
    const initial = record();
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial);
    await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toMatchObject({
      kind: 'found', operation: { operationId: initial.operationId, actionId: 'sessions.external.materialize.start', state: 'running', revision: 1, scope: { sessionId: 'session-1' } },
    });
    const advanced = await mutateExternalSessionOperationRecordAtRevision(environment.activeServerDir, initial.operationId, 0, (current) => ({
      ...current, revision: 1, status: 'running', phase: 'staging', retryTargetPhase: undefined, updatedAtMs: Date.now(),
      checkpoint: { ...current.checkpoint, sourcePagesRead: 1, stagedItemCount: 2, totalItemEstimate: 2 },
    }));
    expect(advanced.ok).toBe(true);
    await vi.waitFor(() => expect(snapshots).toContainEqual(expect.objectContaining({ operationId: initial.operationId, revision: 2, state: 'running' })));
    await expect(runtime.handlers.list({ sessionId: 'session-1' })).resolves.toMatchObject({ items: [{ operationId: initial.operationId, revision: 2 }] });
  });
  it('retains recoverable failures, cancellation and compact terminal receipts across a fresh runtime', async () => {
    const { runtime } = await register();
    const initial = record();
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial);
    const failed = await mutateExternalSessionOperationRecordAtRevision(environment.activeServerDir, initial.operationId, 0, (current) => ({
      ...current, revision: 1, status: 'failed', updatedAtMs: Date.now(),
      error: { code: 'internal_error', message: 'PRIVATE source path and diagnostics', retryable: true, occurredAtMs: Date.now() },
    }));
    expect(failed.ok).toBe(true);
    const failedProjection = await runtime.handlers.get({ operationId: initial.operationId });
    expect(failedProjection).toMatchObject({ kind: 'found', operation: { state: 'running', progress: { phase: 'failed' }, cancellation: 'supported' } });
    expect(JSON.stringify(failedProjection)).not.toContain('PRIVATE');
    if (failedProjection.kind !== 'found') throw new Error('Canonical failed projection is missing');
    runtime.store.project({ ...failedProjection.operation, revision: failedProjection.operation.revision + 1,
      scope: { ...failedProjection.operation.scope, accountId: 'another-account' } });
    expect(runtime.store.get({ accountId: 'account-1', machineId: 'machine-1' }, initial.operationId))
      .toEqual(failedProjection.operation);
    expect(runtime.store.get({ accountId: 'another-account', machineId: 'machine-1' }, initial.operationId)).toBeNull();
    const resumed = await mutateExternalSessionOperationRecordAtRevision(environment.activeServerDir, initial.operationId, 1, (current) => ({
      ...current, revision: 2, status: 'running', phase: 'staging', updatedAtMs: Date.now(), error: undefined, retryTargetPhase: undefined,
    }));
    expect(resumed.ok).toBe(true);
    await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toMatchObject({ kind: 'found', operation: { revision: 3, state: 'running', progress: { phase: 'staging' } } });
    const requested = await mutateExternalSessionOperationRecordAtRevision(environment.activeServerDir, initial.operationId, 2, (current) => ({
      ...current, revision: 3, status: 'cancel_requested', updatedAtMs: Date.now(), cancellation: { requestedAtMs: Date.now(), requestedAtRevision: 2 },
    }));
    expect(requested.ok).toBe(true);
    await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toMatchObject({ kind: 'found', operation: { state: 'running', progress: { phase: 'cancelling' }, cancellation: 'unsupported' } });
    const cancelled = await mutateExternalSessionOperationRecordAtRevision(environment.activeServerDir, initial.operationId, 3, (current) => ({
      ...current, revision: 4, status: 'cancelled', updatedAtMs: Date.now(), terminalResult: { kind: 'cancelled' },
    }));
    expect(cancelled.ok).toBe(true);
    const discarded = await mutateExternalSessionOperationRecordAtRevision(environment.activeServerDir, initial.operationId, 4, (current) => ({
      ...current, revision: 5, status: 'discarded', updatedAtMs: Date.now(), cancellation: undefined, terminalResult: { kind: 'discarded' },
    }));
    expect(discarded.ok).toBe(true);
    await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toMatchObject({ kind: 'found', operation: { revision: 6, state: 'cancelled', progress: { phase: 'discarded', label: 'Discarded' } } });
    await acknowledgeExternalSessionOperationProgressProjection({ activeServerDir: environment.activeServerDir, operationId: initial.operationId, projectedRevision: 5 });
    await expect(compactExternalSessionOperationRecordToTerminalReceipt({ activeServerDir: environment.activeServerDir, operationId: initial.operationId, expectedRevision: 5, stagingDisposition: 'missing' })).resolves.toMatchObject({ status: 'compacted' });
    const fresh = await register(environment.activeServerDir);
    await expect(fresh.runtime.handlers.get({ operationId: initial.operationId })).resolves.toMatchObject({ kind: 'found', operation: { revision: 6, state: 'cancelled', cancellation: 'unsupported' } });
    await expect(fresh.runtime.handlers.cancel({ operationId: initial.operationId })).resolves.toEqual({ kind: 'already_settled' });
  });

  it('evicts only its projected rows when the durable owner detaches', async () => {
    const { runtime } = await register();
    const initial = record();
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial);
    await runtime.handlers.get({ operationId: initial.operationId });
    runtime.store.create({ operationId: 'core-operation', actionId: 'session.fork', title: 'Fork',
      scope: { accountId: 'account-1', machineId: 'machine-1' }, cancellation: 'unsupported', inputIdentity: '{}' });
    await registrations.pop()!.dispose();
    await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toEqual({ kind: 'not_found' });
    await expect(runtime.handlers.get({ operationId: 'core-operation' })).resolves.toMatchObject({ kind: 'found' });
  });

  it('returns authoritative not_found after Session deletion without waiting for a list refresh', async () => {
    const { runtime, deleteSession } = await register();
    const initial = record();
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial);
    await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toMatchObject({ kind: 'found' });
    await deleteSession();
    await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toEqual({ kind: 'not_found' });
    await expect(runtime.handlers.cancel({ operationId: initial.operationId })).resolves.toEqual({ kind: 'not_found' });
  });

  it('projects a valid empty import as a phase instead of an invalid zero-total percentage', () => {
    const initial = record();
    const empty = ExternalSessionOperationRecordV1Schema.parse({ ...initial, status: 'running', phase: 'importing', retryTargetPhase: undefined,
      checkpoint: { ...initial.checkpoint, totalItemEstimate: 0 } });
    expect(projectExternalSessionActionOperation({ kind: 'full_record', record: empty }, { accountId: 'account-1', machineId: 'machine-1' }))
      .toMatchObject({ state: 'running', progress: { kind: 'phase', phase: 'importing' } });
  });

  it.each(['action_refusal', 'domain_refusal', 'cancelled'] as const)('keeps the shared Stop outcome %s through Machine RPC', async outcome => {
    environment.activeServerDir = await mkdtemp(join(tmpdir(), 'happier-external-activity-stop-'));
    roots.push(environment.activeServerDir);
    const initial = record();
    await writeExternalSessionOperationRecord(environment.activeServerDir, initial);
    let denyAccountRead = false;
    const executor = createExternalSessionMaterializeActionExecutor({
      activeServerDir: environment.activeServerDir,
      operationExclusion: createExternalSessionOperationExclusion({ activeServerDir: environment.activeServerDir, ownerId: 'shared-stop-fixture' }),
      staging: createExternalSessionOperationPrivateStagingStore({ activeServerDir: environment.activeServerDir }),
      revalidateSource: async () => { throw new Error('Provider validation must not start during Stop'); },
      describeSource: async () => { throw new Error('Provider capture must not start during Stop'); },
      readNewestFirstPages: async function* () { throw new Error('Provider pages must not be read during Stop'); },
      readFinalCatchUpPages: async function* () { throw new Error('Provider pages must not be read during Stop'); },
      sendHistoricalCommand: async () => { throw new Error('No import job exists to send a network command'); },
      captureAccount: async () => {
        if (denyAccountRead) throw new Error('Credential store unavailable');
        const admission = await captureExternalSessionOperationAccountAdmission(environment.activeServerDir);
        if (!admission) throw new Error('Expected credentials');
        return admission;
      },
    });
    const runtime = createHostActionOperationRuntime({ machineId: 'machine-1', resolveAccountId: async () => 'account-1' });
    await expect(executor.cancel({ sessionId: 'foreign-session', operationId: initial.operationId, revision: 0 }))
      .resolves.toMatchObject({ ok: false, error: { code: 'operation_not_found' } });
    await expect(executor.cancel({ sessionId: 'session-1', operationId: 'another-operation', revision: 0 }))
      .resolves.toMatchObject({ ok: false, error: { code: 'operation_not_found' } });
    await expect(readExternalSessionOperationRecord(environment.activeServerDir, initial.operationId))
      .resolves.toMatchObject({ status: 'awaiting_user_resume', revision: 0 });
    const owningRefusal = ActionExecuteFailureSchema.parse({
      ok: false, errorCode: 'custodian_only', error: 'Forbidden', requestId: 'cancel-admitted', effectAttempted: false,
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 },
    });
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine-1', encryptionMode: 'plain' });
    registerActionOperationRpcHandlers(rpc, runtime.handlers);
    let racedProgressCommit = false;
    let cancelRequests = 0;
    const detach = runtime.attachOwner(createExternalSessionActionOperationOwner({
      activeServerDir: environment.activeServerDir,
      // A refusing Action transport can block delivery before the real import executor runs.
      execute: async (actionId, input) => {
        if (actionId !== 'sessions.external.operation.cancel') throw new Error('Unexpected Action');
        cancelRequests += 1;
        if (outcome === 'action_refusal') return owningRefusal;
        denyAccountRead = outcome === 'domain_refusal';
        // Stop operates on the latest committed progress for this operation.
        if (outcome === 'cancelled' && !racedProgressCommit) {
          racedProgressCommit = true;
          const advanced = await mutateExternalSessionOperationRecordAtRevision(environment.activeServerDir, initial.operationId, 0,
            (current) => ({ ...current, revision: 1, updatedAtMs: Date.now() }));
          if (!advanced.ok) throw new Error('Progress commit fixture did not advance');
        }
        return { ok: true, result: await executor.cancel(input) };
      },
    }));
    try {
      const response = await rpc.handleRequest({ method: `machine-1:${ACTION_OPERATION_RPC_METHODS_V1.cancel}`,
        params: { operationId: initial.operationId } });
      if (outcome === 'action_refusal') {
        expect(response).toMatchObject({ error: owningRefusal.error, errorCode: owningRefusal.errorCode,
          failureCause: owningRefusal.failureCause });
      } else if (outcome === 'domain_refusal') {
        expect(response).toMatchObject({ error: 'Materialization operation identity is unavailable.', errorCode: 'source_unavailable' });
      } else {
        expect(response).toEqual({ kind: 'requested' });
      }
      expect(cancelRequests).toBe(1);
      const settled = await readExternalSessionOperationRecord(environment.activeServerDir, initial.operationId);
      if (outcome === 'cancelled') {
        expect(settled).toMatchObject({ status: 'cancelled', currentStorageState: 'machine_only', cancellation: { requestedAtRevision: 1 } });
        await expect(runtime.handlers.get({ operationId: initial.operationId })).resolves.toMatchObject({ kind: 'found', operation: { state: 'cancelled', cancellation: 'unsupported' } });
      } else {
        expect(settled).toMatchObject({ status: initial.status, revision: initial.revision });
      }
    } finally { detach(); }
  });

});
