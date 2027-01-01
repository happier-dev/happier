import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { configuration, reloadConfiguration } from '@/configuration';
import { createSessionHostHomeFeatures, projectSessionHostHomeFeatures } from '@/features/sessionHostHomeFeatures';
import { createMcpActionEnablementWithServerFeatureAvailability, createMcpActionSettingsProvider } from '@/mcp/server/createMcpActionEnablement';
import { logger } from '@/ui/logger';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { buildRunScopedExecutionPermissionRequestId, createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { requestNativePermissionDecision } from '@/session/services/pluginSessionHandleCapabilities';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import { createPermissionRequestCoordinator } from '@/agent/permissions/permissionRequestCoordinator';
import { DeferredApiSessionClient } from '@/agent/runtime/startup/DeferredApiSessionClient';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { HttpStatusError } from '@/api/client/httpStatusError';
import { readStoredCredentialsForServerId, writeAccountE2eeCustodyForServerId, writeCredentialsLegacy } from '@/persistence';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub, type ApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import type { Session } from '@/api/types';
import { decodeBase64, decrypt } from '@/api/encryption';
import { createSessionClientDurableMutationPersistenceContext, parseRuntimeSessionClientDurableMutation } from './client/transport/mutations/sessionClientDurableMutationPersistence';
import { ApiSessionClient, type ApiSessionClientOptions } from './sessionClient';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from './client/transport/transcriptSecretRedaction';
import { createSessionScopedSocketConnection } from './sockets';

// Substitute only the Home HTTP/Socket.IO boundaries. Request ownership, the
// tuple writer, encryption, durable journal and connection supervisor stay real.
vi.mock('axios');
const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

const ownerCredentials = { token: 'tok', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(4) } };
const serverUrl = 'https://socket-readiness.example.test';

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(res => { resolve = res; });
  return { promise, resolve };
}

const currentFeatures = FeaturesResponseSchema.parse({
  features: { sharing: { pendingQueueV2: { enabled: true } } },
  capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 3 }, publisherAuthority: { protocolVersion: 1 } } },
});

function createOwnerSession(options: Parameters<typeof createPlainSessionFixture>[0]) {
  const session = createPlainSessionFixture(options);
  const tuple = buildSessionMetadataEnvelopeFields({
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials: { token: 'tok', encryption: null }, accountEncryptionMode: 'plain',
    metadata: session.metadata, agentState: session.agentState, storedContentMode: 'plain',
  });
  return { ...session, metadataLayoutVersion: 1 as const,
    ownerMetadata: tuple.ownerMetadataValue, ownerMetadataEnvelope: tuple.ownerMetadata };
}

function createOwnerRow(session: ReturnType<typeof createOwnerSession>) {
  const tuple = buildSessionMetadataEnvelopeFields({
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials: { token: 'tok', encryption: null }, accountEncryptionMode: 'plain',
    metadata: session.metadata, agentState: session.agentState, storedContentMode: 'plain',
  });
  return createSessionRecordFixture({
    id: session.id, metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext,
    metadataVersion: session.metadataVersion, ownerMetadata: tuple.ownerMetadata,
    agentState: tuple.agentState, agentStateVersion: session.agentStateVersion, encryptionMode: 'plain', share: null,
  });
}

describe('ApiSessionClient exact request settlement recovery', () => {
  const clients: ApiSessionClient[] = [];
  const connectGates: ReturnType<typeof createDeferred>[] = [];

  it.each(['automatic', 'ask', 'action', 'lost-ack', 'ask-lost-ack', 'stop'] as const)(
    'settles a native permission raised during a Home disconnect (%s)', async scenario => {
      const session = createOwnerSession({ id: `permission-disconnect-${scenario}`, agentState: {} });
      const row = createOwnerRow(session);
      serveSession(row);
      const commit = vi.mocked(axios.patch).getMockImplementation()!;
      const read = vi.mocked(axios.get).getMockImplementation()!;
      const socket = createSocket({ disconnectReason: 'transport close' });
      const client = createClient(session, [socket]);
      const permissions = new ProviderEnforcedPermissionHandler(client, {
        logPrefix: '[PermissionDisconnect]',
        getMcpToolContext: () => ({ catalog: null, hasManagedHappierMcp: true,
          mcpServerIdentities: {} }),
      });
      const needsAnswer = scenario === 'ask' || scenario === 'ask-lost-ack';
      const applied: string[] = [];
      const saved = () => JSON.parse(row.agentState ?? '{}');
      const nativeChoices = { requirementId: 'native-requirement', source: 'muse', choices: [
        { id: 'allow', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true } },
        { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } },
      ] } as const;
      const readState = vi.fn();
      const unsubscribe = client.subscribeToSessionConnectionState(readState);
      const turnId = 'outage-turn';
      const occurrence = new AbortController();
      const request = (requestId: string, toolName: string, input: Readonly<Record<string, unknown>>,
        ceiling: 'read-only' | 'default',
        permissionHandler: Pick<ProviderEnforcedPermissionHandler, 'handleToolCall'> = permissions) =>
        requestNativePermissionDecision({
          permissionHandler,
          owner: { kind: 'plugin', pluginId: 'happier.agent.muse' },
          permissionContext: { turnId, causalPermissionAuthority: {
            kind: 'admittedSessionInputV1', admittedPermissionCeiling: ceiling,
          } },
          signal: occurrence.signal,
          request: { requestId, toolName, input, nativeChoices,
            ...(needsAnswer && requestId === 'during-cut' ? { requireExplicitApproval: true as const } : {}),
            source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE },
          async acknowledgeDecisionApplication(result) { if (requestId === 'during-cut') applied.push(result.decision); },
        });
      const outage = new HttpStatusError(503, 'Home is restarting');
      const failures = vi.spyOn(logger, 'infoFile');
      const failedTupleWrite = expect.objectContaining({ operation: 'agent_state', phase: 'tuple_commit', status: 'failed' });
      const writeFailed = () => failures.mock.calls.filter(([, data]) => failedTupleWrite.asymmetricMatch(data)).length;
      let lostAckVersion: number | null = null;
      try {
        await vi.waitFor(() => expect(readState).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'online' })));
        permissions.setPermissionMode('read-only');
        const edit = { file_path: '/workspace/example', content: 'fixture' };
        await expect(request('before-cut', 'Write', edit, 'read-only')).resolves.toMatchObject({ decision: 'denied' });
        expect(saved().completedRequests['before-cut']).toMatchObject({ status: 'denied' });
        if (needsAnswer || scenario === 'action') permissions.setPermissionMode('default');
        socket.disconnect();
        await vi.waitFor(() => expect(readState).toHaveBeenCalledWith(expect.objectContaining({ phase: 'offline' })));
        vi.mocked(axios.patch).mockImplementation(async (url, body, config) => {
          const patch = SessionMetadataTuplePatchV1Schema.parse(body);
          const state = patch.mode === 'owner' && patch.agentState?.ciphertext
            ? JSON.parse(patch.agentState.ciphertext) : null;
          if (lostAckVersion === null && (
            (scenario === 'lost-ack' && state?.completedRequests?.['during-cut'])
            || (scenario === 'ask-lost-ack' && state?.requests?.['during-cut'])
          )) {
            await commit(url, body, config);
            if (row.agentStateVersion === undefined) throw new Error('Expected the Home to commit an Agent state version');
            lostAckVersion = row.agentStateVersion;
            vi.mocked(axios.get).mockImplementation((target, options) => {
              if (new URL(String(target)).pathname === `/v2/sessions/${row.id}`) return Promise.reject(outage);
              return read(target, options);
            });
          }
          throw outage;
        });

        const answer = scenario === 'action'
          ? request('during-cut', 'mcp__happier__action_execute', { actionId: 'browser.automation.semanticSnapshot',
              input: JSON.stringify({ v: 1, automationRequestId: 'snap1', browserSessionId: session.id,
                viewId: '574bcd4c-219e-5a61-805a-6c22f7d6b239', navigationGeneration: 0,
                requestedBy: 'agent', requesterRef: { kind: 'session', id: session.id }, actionKind: 'semanticSnapshot' }),
            }, 'default')
          : needsAnswer
            ? request('during-cut', 'Bash', { command: 'pwd' }, 'default')
            : request('during-cut', 'Write', edit, 'read-only');
        let outcome: unknown;
        void answer.then(result => { outcome = result; }, error => { outcome = error; });
        await vi.waitFor(() => expect(writeFailed()).toBeGreaterThan(0));
        if (scenario === 'ask') {
          expect(saved().requests?.['during-cut']).toBeUndefined();
        }
        expect(applied).toEqual([]);
        const runScope = { runId: 'background', controllerOccurrenceId: 'background-turn' };
        const runRequestId = buildRunScopedExecutionPermissionRequestId({ ...runScope, providerRequestId: 'write' });
        let runResult: Promise<unknown> | undefined;
        if (scenario === 'stop') {
          const run = createRunScopedExecutionPermissionHandler({ ...runScope, handler: permissions });
          runResult = request('write', 'Write', edit, 'read-only', run.handler)
            .catch((error: unknown) => error);
          await vi.waitFor(() => expect(writeFailed()).toBeGreaterThan(1));
          await permissions.reset({ scope: 'foreground' });
          await expect(answer).rejects.toThrow('Foreground turn stopped');
        }
        vi.mocked(axios.patch).mockImplementation(commit);
        vi.mocked(axios.get).mockImplementation(read);
        socket.connect();
        await vi.waitFor(() => expect(readState).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'online' })));
        if (needsAnswer) {
          await vi.waitFor(() => expect(client.getAgentStateSnapshot()?.requests?.['during-cut']).toMatchObject({ tool: 'Bash' }));
          expect(Object.keys(saved().requests)).toEqual(['during-cut']);
          if (scenario === 'ask-lost-ack') expect(row.agentStateVersion).toBe(lostAckVersion);
          await expect(client.rpcHandlerManager.handleRequest({
            method: `${session.id}:session.permission.respond`,
            params: { id: 'during-cut', turnId,
              nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: 'deny' } },
            callerAuthority: 'present_user',
            authorization: { kind: 'session.permission.respond', sessionId: session.id,
              actor: { kind: 'accountUser', accountId: 'owner', relationship: 'owner' } },
          }, undefined, 'authenticated_home_socket')).resolves.toBeUndefined();
        }
        if (scenario === 'stop') {
          expect(await runResult).toMatchObject({ decision: 'denied' });
          expect(saved().completedRequests?.[runRequestId]).toMatchObject({ status: 'denied' });
          await client.updateAgentState(state => state);
          expect(saved().completedRequests?.['during-cut']).toBeUndefined();
          expect(applied).toEqual([]);
        } else {
          const decision = scenario === 'action' ? 'approved' : 'denied';
          await vi.waitFor(() => expect(outcome).toMatchObject({ decision }));
          expect(saved().completedRequests['during-cut']).toMatchObject({ status: decision });
          expect(applied).toEqual([decision]);
          if (scenario === 'lost-ack') expect(row.agentStateVersion).toBe(lostAckVersion);
        }
        expect(saved().requests?.['during-cut']).toBeUndefined();
      } finally {
        vi.mocked(axios.patch).mockImplementation(commit);
        vi.mocked(axios.get).mockImplementation(read);
        failures.mockRestore();
        occurrence.abort();
        if (!socket.connected) socket.connect();
        unsubscribe();
      }
    }, 8_000,
  );

  it.each(['direct', 'deferred', 'deferred-attach-retry'] as const)('republishes an offline request through the %s Session tuple owner after reconnect', async adapter => {
    const session = createOwnerSession({ id: 'offline-request-publication' });
    const row = createOwnerRow(session);
    serveSession(row);
    const commit = vi.mocked(axios.patch).getMockImplementation()!;
    const socket = createSocket({ disconnectReason: 'transport close' });
    const connect = createDeferred();
    const client = createClient(session, [socket], {}, connect);
    const deferred = new DeferredApiSessionClient({ placeholderSessionId: session.id, limits: { maxEntries: 10, maxBytes: 10_000 } });
    const store = new AgentStateRequestStore({ session: adapter === 'direct' ? client : deferred, logPrefix: '[OfflinePublication]' });
    if (adapter === 'deferred') await deferred.attach(client);
    client.bindAgentStateRequestStore(store);
    const publication = { requestId: 'offline', toolName: 'Bash', toolInput: { command: 'pwd' }, createdAt: 10, turnId: 'turn-offline' };
    const failed = vi.spyOn(logger, 'infoFile');
    try {
      expect(socket.connected).toBe(false);
      vi.mocked(axios.patch).mockRejectedValue(new Error('Home unavailable'));
      store.publishRequest(publication);
      if (adapter === 'deferred-attach-retry') {
        await expect(deferred.attach(client, {
          beforeBufferedDrain: async () => { throw new Error('authority preparation rejected'); },
        })).rejects.toThrow('authority preparation rejected');
        expect(JSON.parse(row.agentState ?? '{}').requests?.offline).toBeUndefined();
        await deferred.attach(client);
      }
      await vi.waitFor(() => expect(axios.patch).toHaveBeenCalled());
      await client.updateAgentState(state => state).catch(() => undefined);
      expect(JSON.parse(row.agentState ?? '{}').requests?.offline).toBeUndefined();
      vi.mocked(axios.patch).mockImplementation(commit);
      connect.resolve();
      await vi.waitFor(() => expect(JSON.parse(row.agentState ?? '{}').requests?.offline).toMatchObject({
        tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 10, turnId: 'turn-offline',
      }));
      expect(failed).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ operation: 'publish_request' }));
    } finally { store.dispose(); failed.mockRestore(); }
  });

  it.each(['direct', 'deferred'] as const)('shows a question asked while the Home saved nothing once the Home saves again, though the %s Session stayed connected', async adapter => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-question-in-outage-')));
    reloadConfiguration();
    const session = createOwnerSession({ id: `question-in-outage-${adapter}` });
    const row = createOwnerRow(session);
    serveSession(row);
    const commit = vi.mocked(axios.patch).getMockImplementation()!;
    const socket = createSocket();
    const answer = socket.emitWithAck.getMockImplementation()!;
    const client = createClient(session, [socket]);
    const deferred = new DeferredApiSessionClient({ placeholderSessionId: session.id, limits: { maxEntries: 10, maxBytes: 10_000 } });
    const store = new AgentStateRequestStore({ session: adapter === 'direct' ? client : deferred, logPrefix: '[OutagePublication]' });
    const phases: string[] = [];
    const logged = vi.spyOn(logger, 'infoFile');
    const stop = client.subscribeToSessionConnectionState(state => { phases.push(state.phase); });
    if (adapter === 'deferred') await deferred.attach(client);
    client.bindAgentStateRequestStore(store);
    try {
      await client.updateAgentState(state => state);
      await vi.waitFor(() => expect(phases.at(-1)).toBe('online'));
      phases.length = 0;
      // The Home's database is away; its process and the socket stay up.
      socket.emitWithAck.mockImplementation(async () => { throw new Error('Home cannot save'); });
      vi.mocked(axios.patch).mockRejectedValue(new Error('Home cannot save'));
      const reply = client.enqueueAgentMessageCommitted('claude', { type: 'message', message: 'I need to run a command.' }, { localId: 'before-question', provenance: { kind: 'non_dependent', source: 'external' } });
      store.publishRequest({ requestId: 'outage', toolName: 'Bash', toolInput: { command: 'pwd' }, createdAt: 10, turnId: 'turn-outage' });
      await vi.waitFor(() => expect(logged).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ operation: 'publish_request' })));
      expect(JSON.parse(row.agentState ?? '{}').requests?.outage).toBeUndefined();
      socket.emitWithAck.mockImplementation(answer);
      vi.mocked(axios.patch).mockImplementation(commit);
      await reply;
      await vi.waitFor(() => expect(JSON.parse(row.agentState ?? '{}').requests?.outage).toMatchObject({
        tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 10, turnId: 'turn-outage',
      }), { timeout: 10_000 });
      expect(phases).toEqual([]);
    } finally { stop(); store.dispose(); logged.mockRestore(); }
  }, 30_000);

  it.each(['retained', 'unsubscribe', 'cancel'] as const)('preserves the %s connection listener lifetime after attach rollback', async retirement => {
    const session = createOwnerSession({ id: 'retired-deferred-listener' });
    const row = createOwnerRow(session);
    serveSession(row);
    const socket = createSocket({ disconnectReason: 'transport close' });
    const connect = createDeferred();
    const client = createClient(session, [socket], {}, connect);
    const deferred = new DeferredApiSessionClient({ placeholderSessionId: session.id, limits: { maxEntries: 10, maxBytes: 10_000 } });
    const listener = vi.fn<(state: Readonly<{ phase: string }>) => void>();
    const connectionState = vi.fn();
    const unsubscribeControl = client.subscribeToSessionConnectionState(connectionState);
    const unsubscribe = deferred.subscribeToSessionConnectionState(listener);
    await expect(deferred.attach(client, {
      beforeBufferedDrain: async () => { throw new Error('authority preparation rejected'); },
    })).rejects.toThrow('authority preparation rejected');
    if (retirement === 'unsubscribe') unsubscribe();
    else if (retirement === 'cancel') deferred.cancel();
    await deferred.attach(client);
    listener.mockClear();
    connect.resolve();
    await vi.waitFor(() => expect(connectionState).toHaveBeenCalledWith(expect.objectContaining({ phase: 'online' })));
    unsubscribeControl();
    if (retirement === 'retained') {
      expect(listener.mock.calls.filter(([state]) => state.phase === 'online')).toHaveLength(1);
    } else {
      expect(listener).not.toHaveBeenCalled();
    }
    unsubscribe();
  });

  it.each(['AgentState', 'metadata'] as const)('overlaps %s currentness and Session reads without committing before both are admitted', async operation => {
    const session = createOwnerSession({ id: 'withdrawal-read-overlap' });
    const row = createOwnerRow(session);
    serveSession(row);
    const homeRead = vi.mocked(axios.get).getMockImplementation()!;
    const currentnessStarted = createDeferred();
    const releaseCurrentness = createDeferred();
    let sessionReads = 0;
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        currentnessStarted.resolve();
        await releaseCurrentness.promise;
      }
      if (path === `/v2/sessions/${session.id}`) sessionReads += 1;
      return homeRead(url, options);
    });
    const connect = createDeferred();
    const client = createClient(session, [createSocket()], { initialRegisteredSessionStateFieldMutations: [] }, connect);
    const readValue = () => operation === 'AgentState'
      ? client.getAgentStateSnapshot()?.controlledByUser
      : client.getMetadataSnapshot()?.path === '/updated';
    const mutation = operation === 'AgentState'
      ? client.updateAgentState(state => ({ ...state, controlledByUser: true }))
      : client.updateMetadata(metadata => ({ ...metadata, path: '/updated' }));
    try {
      await currentnessStarted.promise;
      // HTTP is held, not internal tuple/currentness logic. An independent
      // Session read must progress while Account-mode admission is pending.
      await vi.waitFor(() => expect(sessionReads).toBe(1));
      expect(axios.patch).not.toHaveBeenCalled();
      expect(readValue()).not.toBe(true);
    } finally {
      releaseCurrentness.resolve();
      await mutation;
    }
    expect(readValue()).toBe(true);
  });

  it('retires an unacknowledged publication through the existing cancellation journal when its ACK was lost', async () => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-unacknowledged-request-')));
    reloadConfiguration();
    const session = createOwnerSession({ id: 'lost-request-publication-ack' });
    const row = createOwnerRow(session);
    serveSession(row);
    const commit = vi.mocked(axios.patch).getMockImplementation()!;
    let saved = false;
    vi.mocked(axios.patch).mockImplementation(async (url, body, options) => {
      const patch = SessionMetadataTuplePatchV1Schema.parse(body);
      if (!saved && patch.mode === 'owner' && patch.agentState && patch.agentState.ciphertext !== null
        && JSON.parse(patch.agentState.ciphertext).requests?.lost) {
        saved = true;
        await commit(url, body, options);
      }
      throw new Error('Home response lost');
    });
    const connect = createDeferred();
    const client = createClient(session, [createSocket()], {}, connect);
    const store = new AgentStateRequestStore({ session: client, logPrefix: '[LostPublicationAck]' });
    const owner = { kind: 'plugin' as const, pluginId: 'lost-ack-owner' };
    client.bindAgentStateRequestStore(store);
    const failed = vi.spyOn(logger, 'infoFile');
    try {
      store.publishRequest({ requestId: 'lost', toolName: 'Bash', toolInput: { command: 'pwd' }, createdAt: 10, owner });
      await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ operation: 'publish_request' })));
      expect(JSON.parse(row.agentState ?? '{}').requests?.lost).toBeDefined();
      expect(client.getAgentStateSnapshot()?.requests?.lost).toBeUndefined();
      await store.cancelRequestsByOwner({ owner, observedRetirement: true, reason: 'Plugin retired', requestIds: [] }).catch(() => undefined);
      vi.mocked(axios.patch).mockImplementation(commit);
      connect.resolve();
      await vi.waitFor(() => expect(JSON.parse(row.agentState ?? '{}').completedRequests?.lost).toMatchObject({ status: 'canceled' }));
      expect(JSON.parse(row.agentState ?? '{}').requests?.lost).toBeUndefined();
    } finally { vi.mocked(axios.patch).mockImplementation(commit); connect.resolve(); store.dispose(); failed.mockRestore(); }
  });

  function createSocket(options: Parameters<typeof createApiSessionSocketStub>[0] = {}) {
    const activity = createSessionRuntimeActivityHomeStub({ machineId: 'machine-1', committedFenceMs: 1_000 });
    const transcript = createSessionTranscriptHomeStub();
    return createApiSessionSocketStub({ ...options, emitWithAck: (event, payload, socket) =>
      activity.answer(event, payload) ?? transcript.answer(event, payload)
      ?? options.emitWithAck?.(event, payload, socket) ?? { result: 'success' } });
  }

  function createClient(session: Session, sockets: readonly ApiSessionSocketStub[], options: Partial<ApiSessionClientOptions> = {}, gate?: ReturnType<typeof createDeferred>, token = 'tok') {
    let nextSocket = 0;
    mockIo.mockImplementation(() => sockets[Math.min(nextSocket++, sockets.length - 1)]);
    const client = new ApiSessionClient(token, session, {
      localMachineId: 'machine-1',
      metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } },
      initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
        sessionId: session.id, agentRuntimeApplicability: 'supported',
      })],
      transport: { serverId: 'socket-readiness-home', serverUrl,
        createSessionSocketTransport: ({ sessionId, machineId }) => {
          const { socket, transport } = createSessionScopedSocketConnection({ token, serverUrl, sessionId, machineId });
          return { socket, transport: gate ? { ...transport,
            connect: async () => { await gate.promise; await transport.connect(); },
          } : transport };
        },
      },
      ...options,
    });
    clients.push(client);
    if (gate) connectGates.push(gate);
    return client;
  }

  function serveSession(row: ReturnType<typeof createSessionRecordFixture>, currentness = createAccountEncryptionCurrentnessFixture()) {
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/auth/ping') return { status: 200, data: {} };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (path === `/v2/sessions/${row.id}`) return { status: 200, data: { session: row } };
      return { status: 404, data: {} };
    });
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      const patch = SessionMetadataTuplePatchV1Schema.parse(body);
      if (patch.mode !== 'owner') throw new Error('Expected existing layout-1 owner tuple patch');
      const target = patch;
      row.metadataLayoutVersion = 1;
      row.metadata = target.sharedMetadata.ciphertext;
      row.ownerMetadata = target.ownerMetadata;
      row.metadataVersion += 1;
      if (target.agentState) {
        row.agentState = target.agentState.ciphertext;
        row.agentStateVersion = (row.agentStateVersion ?? 0) + 1;
      }
      return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
        success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
        agentState: { version: row.agentStateVersion },
      }) };
    });
  }

  beforeEach(() => {
    vi.mocked(axios.get).mockReset().mockImplementation(async url => ({
      status: new URL(String(url)).pathname === '/v1/auth/ping' ? 200 : 404, data: {},
    }));
    vi.mocked(axios.patch).mockReset();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(currentFeatures), { status: 200,
      headers: { 'content-type': 'application/json' } })));
  });

  afterEach(async () => {
    for (const gate of connectGates.splice(0)) gate.resolve();
    await Promise.all(clients.splice(0).map(client => client.close()));
    vi.unstubAllGlobals();
  });

  it('publishes a wait question after the hosted Session receives Home V4 and has a cancellation control', async () => {
    const session = createOwnerSession({ id: 'question-before-runtime-controls', agentState: {} });
    const row = createOwnerRow(session);
    serveSession(row);
    const features = FeaturesResponseSchema.parse({ ...currentFeatures, capabilities: {
      ...currentFeatures.capabilities,
      accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 4,
        declarationTransport: 'http-header-and-socket-auth-v1' },
    } });
    const host = createSessionHostHomeFeatures();
    const attachment = new AbortController();
    const publish = host.hold('socket-readiness-home', attachment.signal);
    publish(projectSessionHostHomeFeatures({ status: 'ready', features }));
    const client = host.run('socket-readiness-home', serverUrl, () => createClient(session, [createSocket()]));
    const permissions = new ProviderEnforcedPermissionHandler(client, { logPrefix: '[Wait Before Controls]' });
    const requestId = 'wait-before-controls';
    const turnId = 'source-turn';
    client.observeHostTurnFacts({ turnId, facts: { initiator: 'user', workDepth: 0 } });
    const ask = (mode: 'wait' | 'continue', id = requestId) => client.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_NEEDS_YOU_RAISE, {
      mode, type: 'decision', questions: [{ id: 'revision', type: 'text', prompt: 'Which revision should I use?' }],
      ...(mode === 'continue' ? { assumption: 'Use the current revision' } : {}),
    }, { rpcContext: { sessionActionOrigin: {
      v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
      sourceTurnId: turnId, callerPermissionMode: 'default', requestId: id,
    } } });
    try {
      await expect.poll(() => client.getServerFeaturesSnapshot()).toMatchObject({ status: 'ready' });
      await expect(ask('wait')).resolves.toMatchObject({ ok: false, errorCode: 'question_turn_yield_unavailable' });
      expect(JSON.parse(row.agentState ?? '{}').requests?.[requestId]).toBeUndefined();
      await expect(ask('continue')).resolves.toMatchObject({ ok: true, mode: 'continue', requestId });
      expect(JSON.parse(row.agentState ?? '{}').requests?.[requestId]).toMatchObject({ turnId, questionV1: { mode: 'continue' } });

      const cancelActiveTurn = vi.fn(async () => {});
      client.setSessionRuntimeControls({ cancelActiveTurn });
      const waitRequestId = 'wait-after-controls';
      await expect(ask('wait', waitRequestId)).resolves.toMatchObject({ ok: true, mode: 'wait', requestId: waitRequestId });
      expect(JSON.parse(row.agentState ?? '{}').requests?.[waitRequestId]).toMatchObject({ turnId, questionV1: { mode: 'wait' } });
      expect(cancelActiveTurn).toHaveBeenCalledOnce();
    } finally {
      attachment.abort();
      await permissions.abortPendingRequestsAndFlush('test cleanup');
    }
  });

  it.each([
    { offered: true, externalApi: { available: true, baseUrl: `${serverUrl}/api/provider-broker/v1`,
      protocols: ['openai_responses', 'openai_chat_completions', 'anthropic_messages'] } },
    { offered: false, externalApi: { available: false, reason: 'home_not_public_https' } },
  ])('offers a hosted Session the Team external-key list only when its Home can serve that API ($offered)', async ({ offered, externalApi }) => {
    const session = createOwnerSession({ id: `hosted-team-external-keys-${offered}`, agentState: {} });
    serveSession(createOwnerRow(session));
    const features = FeaturesResponseSchema.parse({
      features: { ...currentFeatures.features,
        teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: true } } } },
      capabilities: { ...currentFeatures.capabilities, teams: { credentialResources: { externalApi } } },
    });
    const host = createSessionHostHomeFeatures();
    const attachment = new AbortController();
    host.hold('socket-readiness-home', attachment.signal)(projectSessionHostHomeFeatures({ status: 'ready', features }));
    const client = host.run('socket-readiness-home', serverUrl, () => createClient(session, [createSocket()]));
    const isOffered = createMcpActionEnablementWithServerFeatureAvailability({
      actionSettingsProvider: createMcpActionSettingsProvider({ accountSettings: null }),
      surface: 'agent', hasAuthenticatedRuntime: true, env: {},
      readServerFeaturesSnapshot: () => client.getServerFeaturesSnapshot(),
    });
    try {
      await expect.poll(() => client.getServerFeaturesSnapshot()).toMatchObject({ status: 'ready' });
      expect(isOffered('teams.credentials.externalKeys.list')).toBe(offered);
    } finally { attachment.abort(); }
  });

  it.each(['plain', 'e2ee'] as const)('cleans a hostless archived question after owner %s runner attach following Unarchive', async mode => {
    const question = { tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions: [{ question: 'Continue?' }] },
      createdAt: 1, turnId: 'archived-turn' };
    const active = { ...question, turnId: 'active-turn' };
    const source = createPlainSessionFixture({ id: `hostless-question-${mode}`,
      agentState: { requests: { question, active }, completedRequests: {} } });
    const credentials = mode === 'e2ee' ? ownerCredentials : { token: 'tok', encryption: null };
    const contentMode = mode === 'e2ee'
      ? { storedContentMode: 'e2ee' as const, encryptionKey: ownerCredentials.encryption.secret, encryptionVariant: 'legacy' as const }
      : { storedContentMode: 'plain' as const };
    const tuple = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), credentials, accountEncryptionMode: mode,
      metadata: source.metadata, agentState: source.agentState, ...contentMode });
    const storedSession: Session = mode === 'e2ee'
      ? { ...source, encryptionMode: mode, encryptionKey: ownerCredentials.encryption.secret, encryptionVariant: 'legacy' }
      : source;
    const session: Session = { ...storedSession, metadataLayoutVersion: 1,
      ownerMetadata: tuple.ownerMetadataValue, ownerMetadataEnvelope: tuple.ownerMetadata };
    const row = createSessionRecordFixture({ id: session.id, encryptionMode: mode, archivedAt: null,
      metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext, ownerMetadata: tuple.ownerMetadata,
      agentState: tuple.agentState, agentStateVersion: session.agentStateVersion, share: null });
    serveSession(row, createAccountEncryptionCurrentnessFixture({ mode }));
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => new URL(String(url)).pathname.endsWith('/turns')
      ? { status: 200, data: { v: 1, sessionId: session.id, updatedAt: 3, turns: [
        { turnId: 'archived-turn', status: 'cancelled', startedAt: 1, updatedAt: 3, terminalAt: 3 },
        { turnId: 'active-turn', status: 'waiting', startedAt: 1, updatedAt: 2 },
      ] } } : get(url, config));
    const client = createClient(session, [createSocket()], { metadataAuthority: { kind: 'owner', credentials } });
    const store = new AgentStateRequestStore({ session: client, logPrefix: '[Hostless Archive owner attach]' });
    client.bindAgentStateRequestStore(store);
    const readState = () => mode === 'plain' ? JSON.parse(row.agentState ?? '{}')
      : decrypt(ownerCredentials.encryption.secret, 'legacy', decodeBase64(row.agentState ?? ''));
    try {
      await vi.waitFor(() => expect(readState()).toMatchObject({ requests: { active }, completedRequests: {
        question: { ...question, status: 'canceled', decision: 'abort' },
      } }));
      expect(readState().requests.question).toBeUndefined();
    } finally { store.dispose(); }
  });

  it.each(['reconnect', 'close'] as const)('settles an already-applied native choice through the bound Session store on %s', async (edge) => {
    const request = { tool: 'AskUserQuestion', arguments: { questions: [] }, createdAt: 10, kind: 'user_action' };
    const background = { tool: 'Bash', arguments: { command: 'background' }, createdAt: 20 };
    const session = createOwnerSession({ id: 'applied-native-choice-reconnect',
      agentState: { requests: { native: request, background }, completedRequests: {} } });
    const row = createOwnerRow(session);
    serveSession(row);
    const commit = vi.mocked(axios.patch).getMockImplementation()!;
    const socket = createSocket({ disconnectReason: 'transport close' });
    const client = createClient(session, [socket]);
    const store = new AgentStateRequestStore({ session: client, logPrefix: '[AppliedNativeChoice]' });
    client.bindAgentStateRequestStore(store);
    const coordinator = createPermissionRequestCoordinator<{ decision: string; answers: Record<string, string> }>({ store });
    const pending = coordinator.requestDecision({ requestId: 'native', toolName: request.tool, toolInput: request.arguments });
    void pending.catch(() => undefined);
    const context = coordinator.getResponseContext('native')!;
    const apply = vi.fn(async () => undefined);
    const result = { decision: 'approved', answers: { choice: 'Continue' } };
    vi.mocked(axios.patch).mockRejectedValue(new Error('native completion transport unavailable'));
    await expect(coordinator.completeResponse({ context, acknowledgeDecisionApplication: apply,
      completion: { result, completedRequest: { status: 'approved', decision: 'approved',
        extraCompletedFields: { answers: result.answers } } } })).rejects.toThrow('native completion transport unavailable');
    expect(client.getAgentStateSnapshot()?.requests?.native).toBeDefined();
    const replacement = new AgentStateRequestStore({ session: client, logPrefix: '[Replacement]' });
    client.bindAgentStateRequestStore(replacement);
    store.dispose();
    vi.mocked(axios.patch).mockImplementation(commit);
    if (edge === 'close') {
      await client.close();
      clients.splice(clients.indexOf(client), 1);
      await expect(pending).rejects.toThrow('Applied request retired');
      expect(apply).toHaveBeenCalledTimes(1);
      expect(JSON.parse(row.agentState ?? '{}').requests.native).toBeDefined();
      return;
    }
    socket.disconnect();
    socket.connect();
    await expect(pending).resolves.toEqual(result);
    expect(apply).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(row.agentState ?? '{}');
    expect(saved.requests).not.toHaveProperty('native');
    expect(saved.requests.background).toEqual(background);
    expect(saved.completedRequests.native).toMatchObject({ status: 'approved', answers: result.answers });
    expect(coordinator.getResponseContext('native')).toBeNull();
  });

  it.each(['last-waiter', 'plugin'] as const)('recovers a privately journaled %s cancellation on keyless plain restart without replacing newer requests', async cancellation => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-request-settlement-')));
    reloadConfiguration();
    const request = { tool: 'Bash', arguments: { command: 'private-settlement-command' }, createdAt: 10, owner: { kind: 'plugin' as const, pluginId: 'plugin-a' } };
    const claimedNeighbor = { ...request, createdAt: 11, owner: { kind: 'plugin' as const, pluginId: 'plugin-b' },
      permissionResponseClaimV1: { version: 1, origin: 'automaticPolicy' } };
    const session = createOwnerSession({ id: 'request-settlement-restart', agentState: { requests: { foreground: request, neighbor: claimedNeighbor } } });
    const row = createOwnerRow(session);
    serveSession(row);
    const commit = vi.mocked(axios.patch).getMockImplementation()!;
    vi.mocked(axios.patch).mockRejectedValue(new Error('Home temporarily unavailable'));
    const client = createClient(session, [createSocket()]);
    try {
      const store = new AgentStateRequestStore({ session: client, logPrefix: '[RequestSettlementTest]' });
      const coordinator = createPermissionRequestCoordinator({ store });
      let completion: Promise<unknown>;
      if (cancellation === 'last-waiter') {
        const controller = new AbortController();
        completion = coordinator.requestDecision({ requestId: 'foreground', toolName: request.tool,
          toolInput: request.arguments, owner: request.owner }, { signal: controller.signal });
        controller.abort();
      } else {
        completion = coordinator.cancelByPlugin('plugin-a', 'plugin retired');
      }
      await expect(completion).rejects.toThrow('awaiting acknowledged delivery');
      const persistence = createSessionClientDurableMutationPersistenceContext({
        activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId: session.id,
        parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
      });
      const journal = await readFile(persistence.paths.queuePath, 'utf8');
      expect(journal).toContain('agent_state_request_settlement');
      expect(journal).not.toContain('private-settlement-command');
      await client.close();
      clients.splice(clients.indexOf(client), 1);
      const background = { ...request, createdAt: 20, arguments: { command: 'background remains' } };
      const newerState = { requests: { foreground: request, neighbor: claimedNeighbor, background }, resumed: true };
      row.agentState = JSON.stringify(newerState);
      row.agentStateVersion = 1;
      vi.mocked(axios.patch).mockImplementation(commit);
      const restarted = createClient({ ...session, agentState: newerState, agentStateVersion: 1 }, [createSocket()]);
      await expect.poll(async () => {
        await restarted.flushDurableMutationDelivery();
        return JSON.parse(row.agentState ?? '{}');
      }).toMatchObject({ requests: { background, neighbor: claimedNeighbor }, resumed: true,
        completedRequests: { foreground: { status: 'canceled', decision: 'abort' } } });
      expect(JSON.parse(row.agentState ?? '{}').requests).not.toHaveProperty('foreground');
      await restarted.close();
      clients.splice(clients.indexOf(restarted), 1);
    } finally {
      await Promise.all(clients.splice(0).map(active => active.close()));
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);


  it.each(['approval', 'current-policy', 'response-target'] as const)('does not retain a failed %s choice as deferred permission authority', async mode => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-direct-permission-ack-')));
    reloadConfiguration();
    const request = { tool: 'Bash', arguments: {}, createdAt: 10,
      ...(mode === 'response-target' ? { responseTarget: { kind: 'external-response' } } : {}) };
    const session = createOwnerSession({ id: `direct-permission-${mode}`, agentState: { requests: { foreground: request } } });
    const row = createOwnerRow(session);
    serveSession(row);
    const commit = vi.mocked(axios.patch).getMockImplementation()!;
    vi.mocked(axios.patch).mockRejectedValue(new Error('Home unavailable before decision ACK'));
    const client = createClient(session, [createSocket()]);
    try {
      const store = new AgentStateRequestStore({ session: client, logPrefix: '[DirectDecisionAck]' });
      await expect(store.completeRequest({ requestId: 'foreground',
        status: mode === 'approval' ? 'approved' : 'canceled',
        ...(mode === 'current-policy' ? { isCurrent: () => true } : {}) })).rejects.toThrow('Home unavailable before decision ACK');
      const persistence = createSessionClientDurableMutationPersistenceContext({
        activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId: session.id,
        parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
      });
      const journal = await readFile(persistence.paths.queuePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      expect(journal).not.toContain('agent_state_request_settlement');
      await client.close();
      clients.splice(clients.indexOf(client), 1);
      vi.mocked(axios.patch).mockImplementation(commit);
      const restarted = createClient(session, [createSocket()]);
      await restarted.flushDurableMutationDelivery();
      expect(JSON.parse(row.agentState ?? '{}').requests.foreground).toEqual(request);
      expect(JSON.parse(row.agentState ?? '{}').completedRequests?.foreground).toBeUndefined();
    } finally {
      await Promise.all(clients.splice(0).map(active => active.close()));
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);




  it('does not retire a same-id replacement when an older local waiter aborts', async () => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-replacement-retirement-')));
    reloadConfiguration();
    const request = { tool: 'Bash', arguments: { command: 'old' }, createdAt: 10 };
    const session = createOwnerSession({ id: 'replacement-retirement', agentState: { requests: { same: request } } });
    const row = createOwnerRow(session);
    serveSession(row);
    const client = createClient(session, [createSocket()]);
    try {
      const store = new AgentStateRequestStore({ session: client, logPrefix: '[ReplacementRetirement]' });
      const coordinator = createPermissionRequestCoordinator({ store });
      const controller = new AbortController();
      const pending = coordinator.requestDecision({ requestId: 'same', toolName: request.tool,
        toolInput: request.arguments }, { signal: controller.signal });
      void pending.catch(() => undefined);
      const replacement = { ...request, createdAt: 11, arguments: { command: 'new' } };
      await client.updateAgentState(state => ({ ...state, requests: { same: replacement } }));
      controller.abort();
      await expect(pending).rejects.toThrow();
      await client.flushDurableMutationDelivery();
      expect(JSON.parse(row.agentState ?? '{}').requests.same).toEqual(replacement);
      expect(JSON.parse(row.agentState ?? '{}').completedRequests?.same).toBeUndefined();
      const persistence = createSessionClientDurableMutationPersistenceContext({
        activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId: session.id,
        parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
      });
      const journal = await readFile(persistence.paths.queuePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      expect(journal).not.toContain('agent_state_request_settlement');
    } finally {
      await Promise.all(clients.splice(0).map(active => active.close()));
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);

  it('keeps pre-effect reset failure pending without a later phantom cancellation', async () => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-reset-ack-')));
    reloadConfiguration();
    const request = { tool: 'Bash', arguments: {}, createdAt: 10 };
    const session = createOwnerSession({ id: 'pre-effect-reset', agentState: { requests: { foreground: request } } });
    const row = createOwnerRow(session);
    serveSession(row);
    const commit = vi.mocked(axios.patch).getMockImplementation()!;
    vi.mocked(axios.patch).mockRejectedValue(new Error('Home unavailable before reset ACK'));
    const client = createClient(session, [createSocket()]);
    try {
      const store = new AgentStateRequestStore({ session: client, logPrefix: '[ResetAck]' });
      const coordinator = createPermissionRequestCoordinator({ store });
      const pending = coordinator.requestDecision({ requestId: 'foreground', toolName: request.tool, toolInput: request.arguments });
      void pending.catch(() => undefined);
      await expect(coordinator.reset()).rejects.toThrow('Home unavailable before reset ACK');
      const persistence = createSessionClientDurableMutationPersistenceContext({
        activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId: session.id,
        parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
      });
      const journal = await readFile(persistence.paths.queuePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      expect(journal).not.toContain('agent_state_request_settlement');
      vi.mocked(axios.patch).mockImplementation(commit);
      await client.flushDurableMutationDelivery();
      expect(JSON.parse(row.agentState ?? '{}').requests.foreground).toEqual(request);
      expect(coordinator.getResponseContext('foreground')).not.toBeNull();
      await coordinator.cancelAll('test teardown');
      await expect(pending).rejects.toThrow();
    } finally {
      await Promise.all(clients.splice(0).map(active => active.close()));
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);

  it('commits a permission request carrying a live registered secret to Agent state only in redacted form', async () => {
    // Fake host-minted secret: an Agent that read it may echo it into a tool call it asks to approve.
    const secret = 'fake-live-hook-secret-0123456789abcdef';
    const unregister = registerTranscriptSecret(secret);
    const session = createOwnerSession({ id: 'redacted-permission-request', agentState: {} });
    const row = createOwnerRow(session);
    serveSession(row);
    const client = createClient(session, [createSocket()]);
    const store = new AgentStateRequestStore({ session: client, logPrefix: '[RedactedPermission]' });
    client.bindAgentStateRequestStore(store);
    const coordinator = createPermissionRequestCoordinator<{ decision: string }>({ store });
    try {
      const toolInput = { command: `curl -H 'x-happier-hook-secret: ${secret}' http://127.0.0.1/hook` };
      const pending = coordinator.requestDecision({ requestId: 'leaky', toolName: 'Bash', toolInput });
      void pending.catch(() => undefined);
      await vi.waitFor(() => expect(JSON.parse(row.agentState ?? '{}').requests?.leaky).toBeDefined());
      expect(row.agentState).not.toContain(secret);
      expect(JSON.parse(row.agentState ?? '{}').requests.leaky.arguments).toEqual({
        command: `curl -H 'x-happier-hook-secret: ${TRANSCRIPT_SECRET_REDACTED}' http://127.0.0.1/hook`,
      });
      const context = coordinator.getResponseContext('leaky');
      expect(context).not.toBeNull();
      await expect(coordinator.completeResponse({ context: context!, acknowledgeDecisionApplication: async () => undefined,
        completion: { result: { decision: 'approved' }, completedRequest: { status: 'approved', decision: 'approved' } },
      })).resolves.toBe(true);
      await expect(pending).resolves.toEqual({ decision: 'approved' });
      const saved = JSON.parse(row.agentState ?? '{}');
      expect(saved.requests).not.toHaveProperty('leaky');
      expect(saved.completedRequests.leaky).toMatchObject({ status: 'approved' });
      expect(row.agentState).not.toContain(secret);
    } finally { store.dispose(); unregister(); }
  });

  it('stores an MCP approval with only its content redacted when a registered value names its server', async () => {
    // A stock docker-compose password that is also the MCP server name: identifiers stay exact.
    const unregister = registerTranscriptSecret('postgres');
    const session = createOwnerSession({ id: 'mcp-approval-redaction', agentState: {} });
    const row = createOwnerRow(session);
    serveSession(row);
    const client = createClient(session, [createSocket()]);
    const permissions = new ProviderEnforcedPermissionHandler(client, {
      logPrefix: '[McpApprovalRedaction]', getWorkspaceWrites: () => 'allow',
    });
    const requestId = 'mcp-postgres-approval';
    const turnId = 'mcp-turn-1';
    const tool = 'mcp__postgres__query';
    const nativeChoices = { requirementId: 'postgres-requirement', source: 'postgres', choices: [
      { id: 'allow_once', label: 'Allow postgres once', decision: 'approved', scope: 'once', response: { approved: true } },
      { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } },
    ] } as const;
    try {
      const pending = permissions.handleToolCall(requestId, tool, { sql: 'select 1', password: 'postgres' }, {
        turnId, nativeChoices, source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      });
      void pending.catch(() => undefined);
      await Promise.race([
        vi.waitFor(() => expect(JSON.parse(row.agentState ?? '{}').requests?.[requestId]).toBeDefined()),
        pending.then(result => { throw new Error(`MCP approval settled before publication: ${result.decision}`); }),
      ]);
      expect(JSON.parse(row.agentState ?? '{}').requests[requestId]).toMatchObject({
        tool, turnId, source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE,
        arguments: { sql: 'select 1', password: TRANSCRIPT_SECRET_REDACTED },
        nativeChoices: { requirementId: 'postgres-requirement', source: 'postgres', choices: [
          { ...nativeChoices.choices[0], label: `Allow ${TRANSCRIPT_SECRET_REDACTED} once` },
          nativeChoices.choices[1],
        ] },
      });
      await expect(client.rpcHandlerManager.handleRequest({
        method: `${session.id}:session.permission.respond`,
        params: { id: requestId, turnId, nativeChoice: { requirementId: 'postgres-requirement', choiceId: 'allow_once' } },
        callerAuthority: 'present_user',
        authorization: { kind: 'session.permission.respond', sessionId: session.id,
          actor: { kind: 'accountUser', accountId: 'owner', relationship: 'owner' } },
      }, undefined, 'authenticated_home_socket')).resolves.toBeUndefined();
      await expect(pending).resolves.toMatchObject({ decision: 'approved' });
      const saved = JSON.parse(row.agentState ?? '{}');
      expect(saved.requests[requestId]).toBeUndefined();
      expect(saved.completedRequests[requestId]).toMatchObject({ status: 'approved', tool, turnId });
    } finally {
      await permissions.abortPendingRequestsAndFlush('test cleanup');
      unregister();
    }
  });

  it.each(['approved', 'denied'] as const)('settles a native approval as %s when a registered value overlaps its control data', async decision => {
    const unregister = registerTranscriptSecret('native');
    const session = createOwnerSession({ id: 'native-approval-redaction', agentState: {} });
    const row = createOwnerRow(session);
    serveSession(row);
    const client = createClient(session, [createSocket()]);
    const permissions = new ProviderEnforcedPermissionHandler(client, {
      logPrefix: '[NativeApprovalRedaction]', getWorkspaceWrites: () => 'allow',
    });
    const requestId = 'execution-run:child:occurrence:muse-approval';
    const turnId = 'native-turn-child-1';
    const nativeChoices = { requirementId: 'muse-requirement', source: 'muse', choices: [
      { id: 'allow_once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true },
        rulePreview: 'printf native' },
      { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } },
    ] } as const;
    const applied: string[] = [];
    try {
      const pending = permissions.handleToolCall(requestId, 'bash', { command: 'printf native' }, {
        turnId, nativeChoices, source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        async acknowledgeDecisionApplication(result) { applied.push(result.decision); },
      });
      void pending.catch(() => undefined);
      await Promise.race([
        vi.waitFor(() => expect(JSON.parse(row.agentState ?? '{}').requests?.[requestId]).toBeDefined()),
        pending.then(result => { throw new Error(`Native approval settled before publication: ${result.decision}`); }),
      ]);
      const stored = JSON.parse(row.agentState ?? '{}').requests[requestId];
      expect(stored).toMatchObject({
        turnId, source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE,
        nativeChoices: { ...nativeChoices, choices: [
          { ...nativeChoices.choices[0], rulePreview: `printf ${TRANSCRIPT_SECRET_REDACTED}` },
          nativeChoices.choices[1],
        ] },
        arguments: { command: `printf ${TRANSCRIPT_SECRET_REDACTED}` },
      });
      const params = decision === 'approved'
        ? { id: requestId, turnId, nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: 'allow_once' } }
        : { id: requestId, turnId, approved: false, decision: 'denied' };
      const answer = () => client.rpcHandlerManager.handleRequest({
        method: `${session.id}:session.permission.respond`, params, callerAuthority: 'present_user',
        authorization: { kind: 'session.permission.respond', sessionId: session.id,
          actor: { kind: 'accountUser', accountId: 'owner', relationship: 'owner' } },
      }, undefined, 'authenticated_home_socket');
      await expect(answer()).resolves.toBeUndefined();
      await expect(pending).resolves.toMatchObject({ decision });
      if (decision === 'approved') await expect(answer()).resolves.toBeUndefined();
      expect(applied).toEqual([decision]);
      const saved = JSON.parse(row.agentState ?? '{}');
      expect(saved.requests[requestId]).toBeUndefined();
      expect(saved.completedRequests[requestId]).toMatchObject({
        status: decision, turnId, arguments: { command: `printf ${TRANSCRIPT_SECRET_REDACTED}` },
      });
    } finally {
      await permissions.abortPendingRequestsAndFlush('test cleanup');
      unregister();
    }
  });

  it.each(['observed-abort', 'native-decision'] as const)('settles actual deferred permission composition after queued publication (%s)', async mode => {
    const session = createOwnerSession({ id: `deferred-permission-${mode}`, agentState: {} });
    const row = createOwnerRow(session);
    serveSession(row);
    const client = createClient(session, [createSocket()]);
    const deferred = new DeferredApiSessionClient({ placeholderSessionId: 'pending-permission',
      limits: { maxEntries: 10, maxBytes: 10_000 } });
    const store = new AgentStateRequestStore({ session: deferred, logPrefix: '[DeferredPermissionComposition]' });
    const coordinator = createPermissionRequestCoordinator<{ decision: string }>({ store });
    const controller = new AbortController();
    const pending = coordinator.requestDecision({ requestId: 'foreground', toolName: 'Bash',
      toolInput: { command: 'deferred work' } }, { signal: controller.signal });
    void pending.catch(() => undefined);
    if (mode === 'observed-abort') controller.abort();
    await deferred.attach(client);
    if (mode === 'observed-abort') {
      await expect(pending).rejects.toThrow();
      expect(JSON.parse(row.agentState ?? '{}')).toMatchObject({ completedRequests: { foreground: { status: 'canceled' } } });
    } else {
      const context = coordinator.getResponseContext('foreground');
      expect(context).not.toBeNull();
      const applyNativeAnswer = vi.fn(async () => undefined);
      await expect(coordinator.completeResponse({ context: context!, acknowledgeDecisionApplication: applyNativeAnswer,
        completion: { result: { decision: 'approved' }, completedRequest: { status: 'approved', decision: 'approved' } },
      })).resolves.toBe(true);
      await expect(pending).resolves.toEqual({ decision: 'approved' });
      expect(applyNativeAnswer).toHaveBeenCalledTimes(1);
    }
    expect(JSON.parse(row.agentState ?? '{}').requests).not.toHaveProperty('foreground');
  });

  it('quarantines authenticated invalid settlement intent without blocking the next exact retirement', async () => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-invalid-settlement-')));
    reloadConfiguration();
    const request = { tool: 'Bash', arguments: { command: 'valid private work' }, createdAt: 10 };
    const session = createOwnerSession({ id: 'invalid-settlement', agentState: { requests: { foreground: request } } });
    const row = createOwnerRow(session);
    serveSession(row);
    const persistence = createSessionClientDurableMutationPersistenceContext({
      activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId: session.id,
      parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
    });
    const storage = await readOrCreateDeviceLocalSecretStorage({ path: configuration.deviceLocalSecretKeyFile });
    const invalidContent = { t: 'device_local_v1', c: storage.sealJson({ purpose: 'agent_state_request_settlement',
      value: { v: 2, privateValue: 'invalid private work' } }) };
    const validContent = { t: 'device_local_v1', c: storage.sealJson({ purpose: 'agent_state_request_settlement',
      value: { v: 1, entries: [{ requestId: 'foreground', removeRequest: true,
        completed: { ...request, completedAt: 20, status: 'canceled' } }] } }) };
    const queued = (mutationId: string, content: typeof invalidContent) => ({
      kind: 'agent_state_request_settlement', mutationId, createdAt: 20, attempts: 0, nextAttemptAt: 0,
      payload: { v: 1, source: 'agent_state_request_settlement', sessionId: session.id, mutationId, content },
    });
    const invalidMutation = queued('invalid-settlement', invalidContent);
    await mkdir(dirname(persistence.paths.queuePath), { recursive: true });
    await writeFile(persistence.paths.queuePath, JSON.stringify({ v: 1,
      mutations: [invalidMutation, queued('valid-settlement', validContent)] }));
    const client = createClient(session, [createSocket()]);
    try {
      await expect.poll(async () => {
        await client.flushDurableMutationDelivery();
        return JSON.parse(row.agentState ?? '{}');
      }).toMatchObject({ completedRequests: { foreground: { status: 'canceled' } } });
      expect(JSON.parse(row.agentState ?? '{}').requests).not.toHaveProperty('foreground');
      const deadLetters = JSON.parse(await readFile(persistence.paths.deadLetterPath, 'utf8'));
      expect(deadLetters.entries).toContainEqual(expect.objectContaining({
        reason: 'invalid_agent_state_request_settlement', queuedMutation: expect.objectContaining({ payload: invalidMutation.payload }),
      }));
      expect(JSON.stringify(deadLetters)).not.toContain('invalid private work');
    } finally {
      await Promise.all(clients.splice(0).map(active => active.close()));
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);

  // Ciphertexts produced by the actual 0.2 encrypt owner at ef2000e8d157643da689b1fbfd5ef9a7b55340bd.
  // They are persisted journal ingress, not ciphertext produced by this reader.
  it.each(['legacy', 'dataKey', 'retained-dataKey'] as const)('replays predecessor %s settlement with retained bound-owner material', async variant => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-predecessor-settlement-')));
    reloadConfiguration();
    const ciphertexts = {"legacy":"PVundZ+EN1NAPaDEC2Cyrhw/3cNhYO63qaVlh6XU9kerX2ZQ4qyOLy4gwsphZDld/tRvjAgfxPrj/d0nE7Wrw97U0Nx15XQ/owAdHiKY/b3V6ikynnCek8A1TIXxHQXm8GMvF0KFMBIJXjcN5UCyS+AVNlILgoaGm1SXaz7G0OrFYbVYmLghjy4iFpZBnbZhWQxNhIJi6lDVVUFdqb8ZmzMRvySBA4OmttBbZ68te1bNTV2aZ6v+ZS/UeUlNgu0xhvvgnLzpu9JpB9HIQhzFc3nBnxLsT+pq3JYbivpSvaYq3QpmLrT7fm7/E4R+QJmeXR0dZMkYwQsJzxI8X5sqivI4Lmulkm4HuAeTcqSMFT2wPF1x3SlCiiU2O2kf18TtPFzcL/YvGNEUC7ObAXi4WguKFYVv9AgwwPsqBP97/Q==","dataKey":"AENl3ov7jyQNweXAEPumFzsKDa+4BB+BeHeCLsOi4u+LWKGphWqGVZShRKup2QJl0yQF7ABSt0PXUIgtUzhvOmYs9q3Ahf3hz9tmYXK1FUfJoUTAytKFioBHUKAn1snmsfv/+/PYQ/Zq2pDvzLPTbZdtYm7Y3PDjP3p2+qBKsbiyv0GrYJhnN+TnpQbIDr1xZY72FQMlw+b4firmNoO0KF/gDZkeax2WbpRP3G54H5877eQoqU0AisPVDIhF4MW+9uhgWSHpi4WDXmAgdxDrQkSJWwtvuOxiHSq1aH2IqLuJSb4h8gTG1zPte4/M2QCXuHI7iXOqdXB2DNhlob42ym400fa83v+GJQy/KG2E29xlE2MiEaE7r4LUoNmdlM9lCAruWaREez4VPwVhIJNn5snmvHs="};
    const content = { t: 'encrypted' as const, c: ciphertexts[variant === 'legacy' ? 'legacy' : 'dataKey'] };
    const request = { tool: 'Bash', arguments: { command: 'predecessor private work' }, createdAt: 10 };
    const background = { ...request, createdAt: 30 };
    const session = createOwnerSession({ id: `predecessor-settlement-${variant}`,
      agentState: { requests: { foreground: request, background } } });
    const row = createOwnerRow(session);
    serveSession(row);
    const persistence = createSessionClientDurableMutationPersistenceContext({
      activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId: session.id,
      parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
    });
    await mkdir(dirname(persistence.paths.queuePath), { recursive: true });
    const mutationId = 'source-settlement';
    await writeFile(persistence.paths.queuePath, JSON.stringify({ v: 1, mutations: [{
      kind: 'agent_state_request_settlement', mutationId, createdAt: 20, attempts: 0, nextAttemptAt: 0,
      payload: { v: 1, source: 'agent_state_request_settlement', sessionId: session.id, mutationId,
        content },
    }] }));
    const originalDataKey = new Uint8Array(32).fill(4);
    const recoverySecret = new Uint8Array(32).fill(9);
    const rotated = { type: 'legacy' as const, secret: recoverySecret, recoveryLocator: new Uint8Array(32).fill(8) };
    const predecessorEncryption = {
      type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(2), machineKey: originalDataKey,
    };
    const encryption = variant === 'legacy' ? ownerCredentials.encryption
      : variant === 'dataKey' ? predecessorEncryption : rotated;
    const wrongEncryption = variant === 'legacy' ? { type: 'legacy' as const, secret: recoverySecret }
      : variant === 'dataKey' ? { ...predecessorEncryption, machineKey: recoverySecret } : rotated;
    const wrongKeyClient = createClient(session, [createSocket()], { metadataAuthority: { kind: 'owner',
      credentials: { token: 'tok', encryption: wrongEncryption } } });
    await wrongKeyClient.flushDurableMutationDelivery();
    const retained = JSON.parse(await readFile(persistence.paths.queuePath, 'utf8'));
    expect(retained.mutations).toContainEqual(expect.objectContaining({
      payload: expect.objectContaining({ content }),
    }));
    await expect(readFile(persistence.paths.deadLetterPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.parse(row.agentState ?? '{}').requests.foreground).toEqual(request);
    await wrongKeyClient.close();
    clients.splice(clients.indexOf(wrongKeyClient), 1);
    const serverId = configuration.activeServerId;
    const isRetainedOwner = (stored: Awaited<ReturnType<typeof readStoredCredentialsForServerId>>) =>
      stored?.token === 'tok' && stored.encryption?.type === 'legacy'
      && 'accountE2eeCustody' in stored && stored.accountE2eeCustody === 'historical'
      && stored.encryption.legacyContentKey !== undefined
      && Buffer.from(stored.encryption.legacyContentKey).equals(originalDataKey);
    let readRetainedOwner = false;
    const readCurrentCredentials = variant === 'retained-dataKey' ? async () => {
      const stored = await readStoredCredentialsForServerId(serverId);
      readRetainedOwner ||= isRetainedOwner(stored);
      return stored;
    } : undefined;
    if (readCurrentCredentials) {
      // Rotated native password sign-in saves the original content key beside the replacement secret.
      await writeCredentialsLegacy({ ...rotated, token: 'tok', legacyContentKey: originalDataKey });
      await expect(fetchAccountEncryptionCurrentness({ token: 'tok', serverBaseUrl: serverUrl }))
        .rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
      // The Plain Home is admitted after the person's explicit decision to keep the older keys.
      await expect(writeAccountE2eeCustodyForServerId(serverId, 'tok', 'historical')).resolves.toBe(true);
      expect(isRetainedOwner(await readStoredCredentialsForServerId(serverId))).toBe(true);
    }
    const client = createClient(session, [createSocket()], { metadataAuthority: { kind: 'owner',
      credentials: { token: 'tok', encryption }, readCurrentCredentials } });
    try {
      if (readCurrentCredentials) {
        await expect.poll(async () => {
          await client.flushDurableMutationDelivery();
          return readRetainedOwner;
        }).toBe(true);
      }
      await expect.poll(async () => {
        await client.flushDurableMutationDelivery();
        return JSON.parse(row.agentState ?? '{}');
      }).toMatchObject({ requests: { background }, completedRequests: { foreground: { status: 'canceled' } } });
      expect(JSON.parse(row.agentState ?? '{}').requests).not.toHaveProperty('foreground');
    } finally {
      await Promise.all(clients.splice(0).map(active => active.close()));
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);

  it('retains predecessor installation ciphertext until its original scoped identity can replay it', async () => {
    vi.stubEnv('HAPPIER_HOME_DIR', await mkdtemp(join(tmpdir(), 'happier-predecessor-installation-')));
    vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', 'predecessor-keyless-home');
    reloadConfiguration();
    // Produced by the actual 0.2 sealAgentStateRequestSettlement owner at
    // 8c7f5dba37fb759d8a15c6653442725bdd1acf21 with the synthetic identity/scope below.
    const content = { t: 'installation_encrypted_v1', c: 'AKwA5SIeuTbBXVtBhh9I+MMj/Erd6lhgVYeBHnI7lPC5USFY9WfcNMmTzHspTw1eM+fUs7u2H+472ycR5VRZZZBBhJCjMooZ/9qqzPTOotoDdI5VaYNuC5tS3vpW2eT3YM1QOiKRFIQ3UBNiF4FTpOzgFr1Q/bsnRICLhpsj98DVYZs2uEmXIyKHlZqIttuYB4nn9XuXHpX0Y/07l20MLxVOUAw931W66oOkR3vLzpOKT1XV2df7zMUGzvetLh8SP2hwGip652Yk+MjQQTw+SFKjk4y9ijw9v2Pmq/Ie0AxTWwhLQL/yJJy9vW3OWbkmQf+kS4SdOpkCTd3qdvmUpgk/YpGBPb8WzpNuFbldYjCY8EZ0MnSP30lcvVFHDoLNtGNzNxFEhkV4bn/R+0s=' } as const;
    const identity = { version: 1, installationId: 'predecessor-installation', createdAt: 1,
      publicKey: '6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw',
      privateKey: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwfqSmxj4pxSCr71UHsTLsX5lUd2rr6-e5JCHuppFEbSLA' };
    const token = (account: string, revision = 1) => `header.${Buffer.from(JSON.stringify({ sub: account, revision })).toString('base64url')}.sig`;
    const request = { tool: 'Bash', arguments: { command: 'predecessor installation private work' }, createdAt: 10 };
    const background = { ...request, createdAt: 30 };
    const session = createOwnerSession({ id: 'predecessor-installation-settlement',
      agentState: { requests: { foreground: request, background } } });
    const row = createOwnerRow(session);
    serveSession(row);
    const persistence = createSessionClientDurableMutationPersistenceContext({
      activeServerDir: configuration.activeServerDir, custody: 'runtime', sessionId: session.id,
      parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
    });
    await mkdir(dirname(persistence.paths.queuePath), { recursive: true });
    const mutationId = 'source-installation-settlement';
    await writeFile(persistence.paths.queuePath, JSON.stringify({ v: 1, mutations: [{
      kind: 'agent_state_request_settlement', mutationId, createdAt: 20, attempts: 0, nextAttemptAt: 0,
      payload: { v: 1, source: 'agent_state_request_settlement', sessionId: session.id, mutationId, content },
    }] }));
    const assertRetained = async () => {
      const retained = JSON.parse(await readFile(persistence.paths.queuePath, 'utf8'));
      expect(retained.mutations).toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ content }) }));
      await expect(readFile(persistence.paths.deadLetterPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(JSON.parse(row.agentState ?? '{}').requests.foreground).toEqual(request);
    };
    const closeClient = async (client: ApiSessionClient) => {
      await client.close();
      clients.splice(clients.indexOf(client), 1);
    };
    try {
      const missingIdentity = createClient(session, [createSocket()], {}, undefined, token('predecessor-account'));
      await missingIdentity.flushDurableMutationDelivery();
      await assertRetained();
      await expect(readFile(configuration.installationIdentityFile)).rejects.toMatchObject({ code: 'ENOENT' });
      await closeClient(missingIdentity);
      await readOrCreateInstallationIdentity();
      const replacedIdentity = createClient(session, [createSocket()], {}, undefined, token('predecessor-account'));
      await replacedIdentity.flushDurableMutationDelivery();
      await assertRetained();
      await closeClient(replacedIdentity);
      await writeFile(configuration.installationIdentityFile, JSON.stringify(identity), { mode: 0o600 });
      const wrongAccount = createClient(session, [createSocket()], {}, undefined, token('different-account'));
      await wrongAccount.flushDurableMutationDelivery();
      await assertRetained();
      await closeClient(wrongAccount);
      const recovered = createClient(session, [createSocket()], {}, undefined, token('predecessor-account', 2));
      // A live client retains the profile of its journal when the active Home changes.
      vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', 'another-profile');
      reloadConfiguration();
      await expect.poll(async () => {
        await recovered.flushDurableMutationDelivery();
        return JSON.parse(row.agentState ?? '{}');
      }).toMatchObject({ requests: { background }, completedRequests: { foreground: { status: 'canceled' } } });
      expect(JSON.parse(row.agentState ?? '{}').requests).not.toHaveProperty('foreground');
    } finally {
      await Promise.all(clients.splice(0).map(client => client.close()));
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);

});
