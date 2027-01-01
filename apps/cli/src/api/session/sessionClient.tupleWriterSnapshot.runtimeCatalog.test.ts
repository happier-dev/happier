import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema,
  createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SessionTeamCredentialBindingMetadataPatchV1Schema } from '@happier-dev/protocol/teams';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { applySessionProviderBindingMetadataV1, SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import type { TerminalHostHandle } from '@happier-dev/agents';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { resolveProviderPromptWithReplaySeed } from '@/agent/runtime/replaySeed/replaySeedV1';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { bindRequesterSessionCredentialScope, type StoredCredentials } from '@/persistence';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import type { AgentState, Metadata } from '@/api/types';
import { ApiSessionClient } from './sessionClient';
import { createSessionScopedSocketConnection } from './sockets';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { publishNativeAgentTerminalHostBinding } from '@/agent/runtime/session/terminal/terminalHostBinding';
import { bindHappierSessionTasks, createNativeAgentSessionWorkStateService } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionWorkState';
import {
  applySessionOwnerRuntimeFacts,
  SessionOwnerRuntimeFactsSchema,
  type SessionOwnerRuntimeFacts,
} from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { buildTerminalMetadataFromHostHandle } from '@/terminal/runtime/terminalMetadata';
import { createDeferred } from '@/testkit/async/deferred';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { decryptStoredSessionPayload, tryOpenSessionOwnerMetadata } from '@/session/transport/encryption/sessionEncryptionContext';

// Only the Home HTTP/Socket.IO boundaries are substituted. The tuple writer,
// its CAS conflict refresh and the client's applied versions stay real.
vi.mock('axios');
const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

const serverUrl = 'https://tuple-writer.example.test';
const currentFeatures = FeaturesResponseSchema.parse({
  features: { sharing: { pendingQueueV2: { enabled: true } } },
  capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 3 }, publisherAuthority: { protocolVersion: 1 } } },
});

function createOwnerSession(id: string, accountMode: 'plain' | 'e2ee' = 'plain', agentState: AgentState | null = null) {
  const credentials: StoredCredentials = accountMode === 'plain'
    ? { token: 'tok', encryption: null }
    : { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } };
  const currentness = createAccountEncryptionCurrentnessFixture(accountMode === 'plain' ? {} : {
    mode: 'e2ee',
    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(7) } }).contentPublicKeyFingerprint),
  });
  const session = createPlainSessionFixture({ id, agentState });
  const tuple = buildSessionMetadataEnvelopeFields({
    writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: null }),
    credentials, accountEncryptionMode: accountMode,
    metadata: session.metadata, agentState: session.agentState, storedContentMode: 'plain',
  });
  const row = createSessionRecordFixture({
    id, metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext,
    metadataVersion: session.metadataVersion, ownerMetadata: tuple.ownerMetadata,
    agentState: tuple.agentState, agentStateVersion: session.agentStateVersion, encryptionMode: 'plain', share: null,
  });
  return { credentials, currentness, session: { ...session, metadataLayoutVersion: 1 as const,
    ownerMetadata: tuple.ownerMetadataValue, ownerMetadataEnvelope: tuple.ownerMetadata }, row };
}

describe('ApiSessionClient owner tuple writer snapshot', () => {
  const clients: ApiSessionClient[] = [];
  let sessionReads = 0;
  let currentnessReads = 0;
  let publisherChecks = 0;
  let row: ReturnType<typeof createOwnerSession>['row'];

  function serve(currentness = createAccountEncryptionCurrentnessFixture(), readChangeCursor = () => 1) {
    vi.mocked(axios.get).mockImplementation(async url => {
      const request = new URL(String(url));
      const path = request.pathname;
      if (path === '/v1/auth/ping') return { status: 200, data: {} };
      if (path === '/v1/account/profile') return { status: 200, data: { id: `${row.id}-account` } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 1 } };
      if (path === '/v2/changes') {
        const after = Number(request.searchParams.get('after'));
        const cursor = readChangeCursor();
        const changes = cursor > after ? [{ cursor, kind: 'session', entityId: row.id, changedAt: cursor, hint: {} }] : [];
        return { status: 200, data: { changes, nextCursor: Math.max(cursor, after) } };
      }
      if (path === `/v1/sessions/${row.id}/messages`) return { status: 200, data: { messages: [], nextAfterSeq: null } };
      if (path === '/v1/account/encryption/currentness') {
        currentnessReads += 1;
        return { status: 200, data: currentness };
      }
      if (path === `/v2/sessions/${row.id}`) {
        sessionReads += 1;
        return { status: 200, data: { session: { ...row } } };
      }
      return { status: 404, data: {} };
    });
    // Home CAS: a patch whose expected versions are stale is a conflict.
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      const teamPatch = SessionTeamCredentialBindingMetadataPatchV1Schema.safeParse(body);
      const patch = teamPatch.success ? teamPatch.data : SessionMetadataTuplePatchV1Schema.parse(body);
      if (patch.mode !== 'owner' && patch.mode !== 'owner_team_credential_binding') throw new Error('Expected layout-1 owner tuple patch');
      if (patch.sharedMetadata.expectedVersion !== row.metadataVersion
        || patch.agentState.expectedVersion !== row.agentStateVersion) {
        return { status: 409, data: { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } } };
      }
      row.metadata = patch.sharedMetadata.ciphertext;
      row.ownerMetadata = patch.ownerMetadata;
      row.metadataVersion += 1;
      row.agentState = patch.agentState.ciphertext;
      row.agentStateVersion = (row.agentStateVersion ?? 0) + 1;
      if (patch.mode === 'owner_team_credential_binding') row.acceptedTeamCredentialBinding =
        patch.teamCredentialBindings.find(binding => binding.slot.kind === 'provider_model') ?? row.acceptedTeamCredentialBinding;
      return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
        success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
        agentState: { version: row.agentStateVersion },
      }) };
    });
  }

  function createClient(session: ConstructorParameters<typeof ApiSessionClient>[1],
    credentials: StoredCredentials = { token: 'tok', encryption: null },
    readCurrentCredentials?: () => Promise<StoredCredentials>) {
    mockIo.mockImplementation(() => {
      const activity = createSessionRuntimeActivityHomeStub({ machineId: 'machine-1', committedFenceMs: 1_000 });
      const transcript = createSessionTranscriptHomeStub();
      return createApiSessionSocketStub({ disconnectReason: 'transport close', emitWithAck: (event, payload) => {
        if (event === 'session-publisher-authority-check') publisherChecks += 1;
        return activity.answer(event, payload) ?? transcript.answer(event, payload) ?? { result: 'success' };
      } });
    });
    const client = new ApiSessionClient(credentials.token, session, {
      localMachineId: 'machine-1',
      metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials },
      initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
        sessionId: session.id, agentRuntimeApplicability: 'supported',
      })],
      transport: { serverId: 'tuple-writer-home', serverUrl,
        createSessionSocketTransport: ({ sessionId, machineId }) =>
          createSessionScopedSocketConnection({ token: credentials.token, serverUrl, sessionId, machineId }) },
    });
    clients.push(client);
    return client;
  }

  beforeEach(() => {
    sessionReads = 0;
    currentnessReads = 0;
    publisherChecks = 0;
    vi.mocked(axios.get).mockReset();
    vi.mocked(axios.patch).mockReset();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(currentFeatures), { status: 200,
      headers: { 'content-type': 'application/json' } })));
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.close()));
    vi.unstubAllGlobals();
  });

  it.each(['admitted', 'foreign'] as const)('publishes native permission state only with the %s served Session key', async (servedKey) => {
    const id = 'protected-native-permission';
    const ownerCredentials: StoredCredentials = {
      token: 'tok',
      encryption: { type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(29), recoveryLocator: new Uint8Array(32).fill(30) },
    };
    const credentials = bindRequesterSessionCredentialScope({
      token: ownerCredentials.token,
      encryption: { type: 'dataKey', machineKey: new Uint8Array(32).fill(31), publicKey: new Uint8Array(32).fill(32) },
    }, {
      serverId: 'tuple-writer-home',
      serverHttpBaseUrl: serverUrl,
      requesterSession: { sessionId: id, attribution: {
        accountId: 'tuple-writer-account', serverId: 'tuple-writer-home', machineId: 'machine-1', installationId: 'protected-installation',
      } },
    });
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', accountScopedWriteV2At: 12 });
    const admitted = await createResourceDataKey({ credentials: ownerCredentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
    const served = servedKey === 'admitted' ? admitted
      : await createResourceDataKey({ credentials: ownerCredentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (admitted.mode !== 'e2ee' || served.mode !== 'e2ee') throw new Error('Expected encrypted Session keys');
    const session = createPlainSessionFixture({ id });
    const fields = buildSessionMetadataEnvelopeFields({
      credentials: ownerCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 }),
      encryptionKey: served.dataKey, encryptionVariant: 'dataKey', metadata: session.metadata, agentState: null,
    });
    row = createSessionRecordFixture({
      id, metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, metadataVersion: session.metadataVersion,
      ownerMetadata: fields.ownerMetadata, agentState: null, agentStateVersion: session.agentStateVersion,
      dataEncryptionKey: served.dataEncryptionKey, encryptionMode: 'e2ee', share: null,
    });
    serve(currentness);
    const client = createClient({
      ...session, encryptionMode: 'e2ee', encryptionKey: admitted.dataKey, encryptionVariant: 'dataKey',
      metadataLayoutVersion: 1, ownerMetadata: fields.ownerMetadataValue, ownerMetadataEnvelope: fields.ownerMetadata,
    }, credentials);
    const store = new AgentStateRequestStore({ session: client, logPrefix: '[Protected native permission]' });
    const publishPermission = () => store.publishRequestAndWait({
      requestId: 'native-permission', toolName: 'bash', toolInput: { command: 'pwd' },
      kind: 'permission', source: 'native_tool_approval', createdAt: 100,
    });
    try {
      if (servedKey === 'foreign') {
        await expect(publishPermission()).rejects.toMatchObject({ code: 'metadata_privacy_upgrade_required' });
        expect(row.agentState).toBeNull();
        return;
      }
      expect(decryptStoredSessionPayload({
        mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: admitted.dataKey }, value: row.metadata,
      })).toMatchObject({ v: 1 });
      expect(tryOpenSessionOwnerMetadata({ credentials: ownerCredentials, accountEncryptionMode: 'e2ee', rawSession: row })).not.toBeNull();
      expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })).toBeNull();
      const ownerLeaf = JSON.stringify(row.ownerMetadata);
      await client.updateMetadata(metadata => ({ ...metadata, summary: { text: 'Protected child summary', updatedAt: 97 } }));
      expect(JSON.stringify(row.ownerMetadata)).toBe(ownerLeaf);
      await client.updateAgentState(state => ({ ...state, controlledByUser: true }));
      expect(JSON.stringify(row.ownerMetadata)).toBe(ownerLeaf);
      await publishPermission();
      expect(JSON.stringify(row.ownerMetadata)).toBe(ownerLeaf);
      if (typeof row.agentState !== 'string') throw new Error('Expected published Agent state');
      expect(decryptStoredSessionPayload({
        mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: admitted.dataKey }, value: row.agentState,
      })).toMatchObject({
        controlledByUser: true,
        requests: { 'native-permission': { tool: 'bash', kind: 'permission' } },
      });
      expect(decryptStoredSessionPayload({
        mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: admitted.dataKey }, value: row.metadata,
      })).toMatchObject({ summary: { text: 'Protected child summary' } });
    } finally {
      store.dispose();
    }
  });

  it.each([429, 503])('preserves the publisher write when Home refuses its first tuple read with %s', async (status) => {
    const owner = createOwnerSession('publisher-startup-retry');
    row = owner.row;
    serve();
    const get = vi.mocked(axios.get);
    const read = get.getMockImplementation()!;
    const detailAttempts: number[] = [];
    const retryAfterMs = 100;
    get.mockImplementation(async (url, config) => {
      if (new URL(String(url)).pathname === `/v2/sessions/${row.id}`
        && config?.headers?.['X-Happier-Request-Purpose'] === 'session-detail:metadata-wait-catchup') {
        detailAttempts.push(performance.now());
        if (detailAttempts.length === 1) {
          return { status, data: { error: 'temporarily_unavailable' }, headers: { 'retry-after-ms': String(retryAfterMs) } };
        }
      }
      return read(url, config);
    });
    const client = createClient(owner.session);
    await expect(client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata, path: '/started' }),
      status === 429 ? new AbortController().signal : undefined)).resolves.toBeUndefined();
    expect(client.getMetadataSnapshot()?.path).toBe('/started');
    expect(vi.mocked(axios.patch)).toHaveBeenCalledTimes(1);
    expect(detailAttempts).toHaveLength(2);
    expect(detailAttempts[1]! - detailAttempts[0]!).toBeGreaterThanOrEqual(95);
  });

  it('publishes a value removed by the writer ahead of it in the metadata lock', async () => {
    const owner = createOwnerSession('publisher-stale-no-op');
    row = owner.row;
    serve();
    const client = createClient(owner.session);
    const originalPath = owner.session.metadata!.path;
    const competingPatch = createDeferred<void>();
    const allowCompetingPatch = createDeferred<void>();
    const publisherRead = createDeferred<void>();
    const patch = vi.mocked(axios.patch);
    const applyPatch = patch.getMockImplementation()!;
    patch.mockImplementationOnce(async (...args) => {
      competingPatch.resolve();
      await allowCompetingPatch.promise;
      return applyPatch(...args);
    });

    const competitor = client.updateMetadata(metadata => ({ ...metadata, path: '/changed-by-competitor' }));
    let publisher: Promise<void> | undefined;
    try {
      await Promise.race([competingPatch.promise, competitor]);
      const get = vi.mocked(axios.get);
      const read = get.getMockImplementation()!;
      get.mockImplementation(async (...args) => {
        const response = await read(...args);
        if (new URL(String(args[0])).pathname === `/v2/sessions/${row.id}`) publisherRead.resolve();
        return response;
      });
      publisher = client.updateMetadataAsCurrentPublisher(metadata =>
        metadata.path === originalPath ? metadata : { ...metadata, path: originalPath });
      await Promise.race([publisherRead.promise, publisher]);
      expect(row.metadataVersion).toBe(owner.session.metadataVersion);
    } finally {
      allowCompetingPatch.resolve();
      await competitor;
      await publisher;
    }

    expect(client.getMetadataSnapshot()?.path).toBe(originalPath);
    expect(row.metadataVersion).toBe(owner.session.metadataVersion + 2);
    expect(sessionReads).toBe(2);
  });

  it('retains the accepted Project through the existing Session snapshot without reading on access', async () => {
    const owner = createOwnerSession('accepted-project-snapshot');
    row = { ...owner.row, projectKey: 'refreshed-project' };
    let changeCursor = 1;
    serve(owner.currentness, () => changeCursor);
    const initialSocketCount = mockIo.mock.results.length;
    const client = createClient({ ...owner.session, projectKey: 'initial-project' }, owner.credentials);
    expect(client.getProjectKey?.()).toBe('initial-project');
    const readChanges = () => vi.mocked(axios.get).mock.calls
      .map(([url]) => new URL(String(url)))
      .filter(url => url.pathname === '/v2/changes');
    await vi.waitFor(() => expect(readChanges()).not.toHaveLength(0));
    const socket = mockIo.mock.results.slice(initialSocketCount).find(result => result.value?.getHandler('session'))?.value;
    if (!socket?.connected) throw new Error('Expected the connected Session socket');
    await client.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain' });
    const reads = sessionReads;
    expect(client.getProjectKey()).toBe('refreshed-project');
    expect(client.getProjectKey()).toBe('refreshed-project');
    expect(sessionReads).toBe(reads);
    const admittedProject = client.getProjectKey();
    // A Project-only push does not invalidate the metadata tuple or need a GET.
    socket.trigger('update', { id: 'project-association', seq: 1, createdAt: 1,
      body: { t: 'update-session', id: owner.session.id, projectKey: 'live-project' } });
    expect(client.getProjectKey()).toBe('live-project');
    socket.trigger('update', { id: 'other-project', seq: 2, createdAt: 2,
      body: { t: 'update-session', id: 'another-session', projectKey: 'foreign-project' } });
    expect(client.getProjectKey()).toBe('live-project');
    socket.trigger('update', { id: 'project-removed', seq: 3, createdAt: 3,
      body: { t: 'update-session', id: owner.session.id, projectKey: null } });
    expect(client.getProjectKey()).toBeNull();
    expect(admittedProject).toBe('refreshed-project');
    expect(sessionReads).toBe(reads);
    // Existing reconnect snapshot recovery also carries an association missed offline.
    socket.disconnect();
    row.projectKey = 'reconnected-project';
    changeCursor += 1;
    await vi.waitFor(() => expect(readChanges().map(url => url.searchParams.get('after'))).toContain('1'));
    await vi.waitFor(() => expect(client.getProjectKey()).toBe('reconnected-project'), { timeout: 3_000 });
  });

  it('publishes the installed turn cancellation control and withdraws it when the runtime controls change', async () => {
    const owner = createOwnerSession('tuple-writer-cancel-control', 'plain');
    row = owner.row;
    serve(owner.currentness);
    const client = createClient(owner.session, owner.credentials);

    client.setSessionRuntimeControls({ cancelActiveTurn: async () => {} });
    await vi.waitFor(() => {
      expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
        explicitTurnCancellationSupported: true,
      });
    });

    client.setSessionRuntimeControls({});
    await vi.waitFor(() => {
      expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
        explicitTurnCancellationSupported: false,
      });
    });
  });

  it('publishes unsupported cancellation for an E2EE Account when its first runtime opens without a Stop control', async () => {
    const owner = createOwnerSession('tuple-writer-cancel-encrypted', 'e2ee');
    row = owner.row;
    serve(owner.currentness);
    const client = createClient(owner.session, owner.credentials);

    client.setSessionRuntimeControls({});

    await vi.waitFor(() => {
      expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
        explicitTurnCancellationSupported: false,
      });
    });
  });

  it.each([
    ['projected plain owner', 0],
    ['projected encrypted owner', 0],
    ['renewed bearer retaining the captured owner', 0],
    ['changed encryption key', 1],
    ['changed Home', 1],
    ['new requester on the same Home', 1],
    ['replaced refresh on a full credential', 1],
  ] as const)('admits the first edit with a %s', async (scenario, expectedReads) => {
    const encrypted = scenario === 'projected encrypted owner' || scenario === 'changed encryption key';
    const owner = createOwnerSession('committed-launch-tuple', encrypted ? 'e2ee' : 'plain');
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'tuple-writer-account', sid: 'signin-1' })).toString('base64url')}.sig`;
    const stored: StoredCredentials = { ...owner.credentials, token, refreshCredential: 'hpr1.signin-1.refresh',
      credentialProvenance: 'stored_session' };
    const projected = buildPluginSessionBindingInput({ credentials: stored }).credentials;
    let launched = projected;
    let current = stored;
    if (scenario === 'renewed bearer retaining the captured owner') {
      current = { ...stored, token: token.replace('.sig', '.renewed') };
    } else if (scenario === 'changed encryption key') {
      launched = buildPluginSessionBindingInput({ credentials: { ...stored,
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } } }).credentials;
    } else if (scenario === 'changed Home') {
      current = bindRequesterSessionCredentialScope(stored, {
        serverId: 'other-home', serverHttpBaseUrl: 'https://other.example.test',
      });
    } else if (scenario === 'new requester on the same Home') {
      const home = { serverId: 'tuple-writer-home', serverHttpBaseUrl: serverUrl };
      launched = buildPluginSessionBindingInput({ credentials: bindRequesterSessionCredentialScope({ ...stored }, home) }).credentials;
      current = bindRequesterSessionCredentialScope(stored, { ...home, requesterSession: {
        sessionId: owner.session.id, attribution: { accountId: 'tuple-writer-account', serverId: home.serverId,
          machineId: 'machine-1', installationId: 'protected-installation' },
      } });
    } else if (scenario === 'replaced refresh on a full credential') {
      launched = { ...stored, refreshCredential: 'hpr1.signin-1.previous' };
    }
    row = { ...owner.row };
    serve(owner.currentness);
    const client = createClient({
      ...owner.session,
      sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
      committedLaunchTuple: { accountEncryptionCurrentness: owner.currentness, rawSession: { ...owner.row } },
    }, launched, async () => current);
    const before = { sessionReads, currentnessReads };

    await client.updateMetadata(metadata => ({ ...metadata, path: '/first-edit' }));

    expect(client.getMetadataSnapshot()?.path).toBe('/first-edit');
    expect(axios.patch).toHaveBeenCalledTimes(1);
    expect({ sessionReads: sessionReads - before.sessionReads, currentnessReads: currentnessReads - before.currentnessReads })
      .toEqual({ sessionReads: expectedReads, currentnessReads: expectedReads });
  });

  it.each(['plain', 'e2ee', 'team'] as const)('writes from its admitted %s Account tuple with one HTTP per change and none for a no-op', async accountMode => {
    const owner = createOwnerSession('tuple-writer-own-commit', accountMode === 'e2ee' ? 'e2ee' : 'plain');
    row = owner.row;
    if (accountMode === 'team') row.acceptedTeamCredentialBinding = {
      v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 7, deliveryMode: 'brokered',
    };
    serve(owner.currentness);
    const client = createClient(owner.session, owner.credentials);
    // An approval answer: two sequential Agent-state writes, then a metadata write.
    await client.updateAgentState(state => ({ ...state, controlledByUser: true }));
    const readsAfterFirst = sessionReads;
    await client.updateAgentState(state => ({ ...state, controlledByUser: false }));
    await client.updateMetadata(metadata => ({ ...metadata, path: '/after' }));

    expect({ followUpSessionReads: sessionReads - readsAfterFirst, currentnessReads }).toEqual({
      followUpSessionReads: 0,
      currentnessReads: 1,
    });
    expect(axios.patch).toHaveBeenCalledTimes(3);
    const readsBeforeNoOp = { sessionReads, currentnessReads };
    await client.updateMetadata(metadata => ({ ...metadata }));
    await client.updateAgentState(state => ({ ...state }));
    expect({ sessionReads, currentnessReads }).toEqual(readsBeforeNoOp);
    expect(axios.patch).toHaveBeenCalledTimes(3);
    expect(client.getAgentStateSnapshot()?.controlledByUser).toBe(false);
    expect(client.getMetadataSnapshot()?.path).toBe('/after');
  });

  it.each(['owner', 'another person'] as const)('drops permissions that were answered in earlier turns from the Session state (%s)', async runner => {
    const decided = (completedAt: number, extra: Record<string, unknown> = {}) => ({ tool: 'execute', kind: 'permission' as const,
      arguments: { command: 'ls' }, createdAt: completedAt - 1, completedAt, status: 'approved' as const, decision: 'approved' as const, ...extra });
    const earlier = Date.now() - 60_000;
    const before = {
      requests: { open: { tool: 'execute', kind: 'permission' as const, arguments: { command: 'ls' }, createdAt: earlier } },
      completedRequests: { old: decided(earlier), grant: decided(earlier, { decision: 'approved_for_session' }) },
    };
    let client: ApiSessionClient;
    if (runner === 'owner') {
      const owner = createOwnerSession('answered-permissions', 'plain', before as unknown as AgentState);
      row = owner.row;
      serve(owner.currentness);
      client = createClient(owner.session, owner.credentials);
    } else {
      ({ client } = await createProtectedHostClient('answered-permissions-protected', {}, before as unknown as AgentState));
    }
    const answer = async (id: string) => {
      await client.updateAgentState(state => ({ ...state, completedRequests: { ...state.completedRequests, [id]: decided(Date.now()) } } as never));
      return Object.keys(client.getAgentStateSnapshot()?.completedRequests ?? {}).sort();
    };

    expect(await answer('thisTurn')).toEqual(['grant', 'thisTurn']);
    expect(await answer('alsoThisTurn')).toEqual(['alsoThisTurn', 'grant', 'thisTurn']);
    // Only the Turn's end matters here; its delivery to Home has its own tests.
    void client.enqueueSessionTurnMutation({ v: 1, sessionId: row.id, mutationId: 'end', turnId: 'turn', action: 'complete',
      observedAt: Date.now() + 1 }).catch(() => undefined);
    expect(await answer('nextTurn')).toEqual(['grant', 'nextTurn']);
    expect(Object.keys(client.getAgentStateSnapshot()?.requests ?? {})).toEqual(['open']);
  });

  it('retains the accepted Team binding from its own model-selection commit without re-reading', async () => {
    const owner = createOwnerSession('tuple-writer-team-commit');
    row = owner.row;
    row.acceptedTeamCredentialBinding = { v: 1, slot: { kind: 'provider_model' },
      resourceId: 'resource-1', expectedResourceRevision: 7, deliveryMode: 'brokered' };
    serve();
    const client = createClient(owner.session);
    await client.updateAgentState(state => ({ ...state, controlledByUser: true }));
    const readsAfterAdmission = { sessionReads, currentnessReads };
    await client.updateMetadata(metadata => ({ ...metadata, modelSelectionIntentV1: { v: 1, updatedAt: 10,
      selection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'native-model' } } }));
    let acceptedResourceId: string | null | undefined = 'not-observed';
    await client.updateMetadata((metadata, context) => {
      acceptedResourceId = context?.acceptedTeamCredentialBinding?.resourceId;
      return metadata;
    });
    expect(acceptedResourceId).toBeNull();
    expect({ sessionReads, currentnessReads }).toEqual(readsAfterAdmission);
    expect(axios.patch).toHaveBeenCalledTimes(2);
  });

  it('converges through the Home CAS when another writer committed unobserved', async () => {
    const owner = createOwnerSession('tuple-writer-foreign-commit');
    row = owner.row;
    serve();
    const client = createClient(owner.session);
    await client.updateAgentState(state => ({ ...state, controlledByUser: true }));
    // A foreign writer moves the Home tuple; its socket update has not arrived.
    const foreign = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: { token: 'tok', encryption: null }, accountEncryptionMode: 'plain',
      metadata: { ...client.getMetadataSnapshot()!, path: '/foreign' },
      agentState: client.getAgentStateSnapshot()!, storedContentMode: 'plain',
    });
    row.metadata = foreign.sharedMetadata.ciphertext;
    row.ownerMetadata = foreign.ownerMetadata;
    row.metadataVersion += 1;

    const beforeConflict = { sessionReads, currentnessReads, patches: vi.mocked(axios.patch).mock.calls.length };
    await client.updateAgentState(state => ({ ...state, controlledByUser: false }));

    expect({ sessionReads: sessionReads - beforeConflict.sessionReads,
      currentnessReads: currentnessReads - beforeConflict.currentnessReads,
      patches: vi.mocked(axios.patch).mock.calls.length - beforeConflict.patches }).toEqual({
      sessionReads: 1, currentnessReads: 1, patches: 2,
    });
    expect(client.getMetadataSnapshot()?.path).toBe('/foreign');
    expect(client.getAgentStateSnapshot()?.controlledByUser).toBe(false);
    const afterConflict = { sessionReads, currentnessReads };
    await client.updateMetadata(metadata => ({ ...metadata, path: '/after-conflict' }));
    await client.updateMetadata(metadata => ({ ...metadata }));
    expect({ sessionReads, currentnessReads }).toEqual(afterConflict);
    expect(client.getMetadataSnapshot()?.path).toBe('/after-conflict');
  });

  it('names the Direct model on a publisher change and omits the sidecar on a restatement', async () => {
    const owner = createOwnerSession('tuple-writer-direct-publisher');
    row = owner.row;
    row.acceptedTeamCredentialBinding = null;
    serve();
    const client = createClient(owner.session);
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 10, ref: {
      source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1',
      expectedResourceRevision: 4, deliveryMode: 'direct', agentTargetKey: 'backend:codex', modelId: 'working-model',
    } });
    await client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata, modelSelectionIntentV2: selection }));
    expect(axios.patch).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      teamCredentialBindings: [expect.objectContaining({ providerModelSelection: {
        agentTargetKey: selection.ref.agentTargetKey, modelId: selection.ref.modelId,
      } })],
    }), expect.anything());

    await client.updateMetadataAsCurrentPublisher(metadata => ({
      ...metadata, path: '/fresh-runtime', modelSelectionIntentV2: { ...selection, updatedAt: 20 },
    }));
    expect(axios.patch).toHaveBeenLastCalledWith(expect.anything(), expect.not.objectContaining({
      teamCredentialBindings: expect.anything(),
    }), expect.anything());
  });

  it('exposes only the Team binding admitted with the committed metadata tuple without rereading Home', async () => {
    const owner = createOwnerSession('tuple-writer-team-binding');
    row = owner.row;
    row.acceptedTeamCredentialBinding = null;
    serve();
    const client = createClient(owner.session);
    expect(client.getAcceptedTeamCredentialBinding()).toBeUndefined();
    await client.updateMetadata(metadata => ({ ...metadata, path: '/control' }));
    expect(client.getAcceptedTeamCredentialBinding()).toBeNull();
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 10, ref: {
      source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1',
      expectedResourceRevision: 4, deliveryMode: 'brokered', agentTargetKey: 'backend:codex', modelId: 'model-1',
    } });
    await client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata, modelSelectionIntentV2: selection }));
    const reads = { sessionReads, currentnessReads };
    expect(client.getAcceptedTeamCredentialBinding()).toEqual(sessionModelSelectionV2TeamBindingIntent(selection));
    expect(client.getAcceptedTeamCredentialBinding()).toEqual(row.acceptedTeamCredentialBinding);
    expect({ sessionReads, currentnessReads }).toEqual(reads);
    const commitPatch = vi.mocked(axios.patch).getMockImplementation();
    if (!commitPatch) throw new Error('Expected Home tuple patch boundary');
    let releaseWrite: () => void = () => undefined;
    let markWriteStarted: () => void = () => undefined;
    const writeReleased = new Promise<void>(resolve => { releaseWrite = resolve; });
    const writeStarted = new Promise<void>(resolve => { markWriteStarted = resolve; });
    vi.mocked(axios.patch).mockImplementationOnce(async (url, data, config) => {
      markWriteStarted();
      await writeReleased;
      return await commitPatch(url, data, config);
    });
    const pendingWrite = client.updateMetadata(metadata => ({ ...metadata, path: '/unrelated-pending' }));
    await writeStarted;
    const bindingWhileWritePending = client.getAcceptedTeamCredentialBinding();
    releaseWrite();
    await pendingWrite;
    expect(bindingWhileWritePending).toEqual(sessionModelSelectionV2TeamBindingIntent(selection));
    expect({ sessionReads, currentnessReads }).toEqual(reads);
  });

  it.each([false, true])('persists unsupported steering once per runtime and retries an unacknowledged opening (refused=%s)', async refused => {
    const owner = createOwnerSession('unsupported-steer', 'e2ee');
    row = owner.row;
    serve(owner.currentness);
    const client = createClient(owner.session, owner.credentials);
    // Join the same tuple lock after best-effort writes without changing the state.
    const drain = () => client.updateAgentState(state => state);
    const open = (supported: boolean) => {
      const signal = new AbortController().signal;
      const publications = createNativeAgentSessionPublications({
        session: client, agentId: 'steer-test', supportsInFlightSteer: true, isCurrent: () => true, signal,
      });
      let emit!: (event: AgentSessionRuntimeEvent) => void;
      const runtime = createNativeAgentSessionOperations({
        inFlightSteerSupported: supported,
        send: async () => ({ status: 'admitted' as const }),
        watch(listener) { emit = listener; return { dispose() {} }; },
        dispose: async () => {},
      }, row.id, undefined, undefined, undefined, undefined, undefined, {
        // The native runtime is the transport boundary. No Agent controls are invoked.
        context: { signal } as AgentSessionRuntimeContext, cwd: '/repo', connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      }, publications);
      runtime.subscribeRuntimeEvents(() => {});
      return { runtime, emit, publications };
    };
    if (refused) vi.mocked(axios.patch).mockResolvedValueOnce({ status: 409, data: { code: 'metadata_privacy_upgrade_required' } });
    const first = open(false);
    await drain();
    const openedAt = client.getAgentStateSnapshot()?.capabilities?.inFlightSteerStateAt;
    if (refused) expect(openedAt == null).toBe(true);
    else expect(openedAt).toEqual(expect.any(Number));
    await first.runtime.sendTurnPrompt('start', { localId: 'input', turnId: 'turn' });
    const base = { sessionId: row.id, turnId: 'turn' };
    const sentAt = Date.now() + 1;
    first.emit({ sessionId: row.id, sequence: 1, emittedAtMs: sentAt, kind: 'input-accepted',
      inputIds: ['input'], delivery: { kind: 'newTurn', turnId: 'turn' } });
    first.emit({ ...base, sequence: 2, emittedAtMs: sentAt + 1, kind: 'turn-start', startedBy: 'host' });
    first.emit({ ...base, sequence: 3, emittedAtMs: sentAt + 2, kind: 'turn-complete' });
    await drain();
    expect(axios.patch).toHaveBeenCalledTimes(refused ? 2 : 1);
    expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
      inFlightSteerSupported: false, inFlightSteerStateAt: refused ? expect.any(Number) : openedAt,
    });

    // Explicit active-input owners require fresh timestamps even if steering stays blocked.
    const active = first.publications.services.activeInput;
    const observed = sentAt + 3;
    const binding = active.bind({
      isTurnInFlight: () => false, canSteer: () => false, onPromptQueued() {},
      applyPermissionIntentDuringTurn: () => { throw new Error('unexpected permission change'); },
      clearTerminalComposer: request => {
        if (request.expectedStateAtMs !== observed + 1) throw new Error('stale composer observation');
        return { ok: true, status: 'cleared' };
      },
      interruptPendingInputAndRun: () => { throw new Error('unexpected interrupt'); },
    });
    const draft = { steerAvailable: false, steerUnavailableReason: 'user_terminal_draft' as const,
      terminalComposerDraftPresent: true, terminalComposerClearSupported: true,
      inFlightConfigurationApplySupported: false, pendingInputInterruptAndRunLocalId: null,
      pendingInputInterruptAndRunStateAt: null };
    active.publishStatus({ ...draft, stateUpdatedAtMs: observed });
    active.publishStatus({ ...draft, stateUpdatedAtMs: observed + 1 });
    await drain();
    expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
      terminalComposerDraftPresent: true, terminalComposerClearSupported: true, inFlightSteerStateAt: observed + 1,
    });
    expect(axios.patch).toHaveBeenCalledTimes(refused ? 4 : 3);
    const expectedStateAtMs = client.getAgentStateSnapshot()?.capabilities?.inFlightSteerStateAt;
    if (typeof expectedStateAtMs !== 'number') throw new Error('missing published draft stamp');
    expect(await first.runtime.clearTerminalComposer?.({ sessionId: row.id, expectedStateAtMs }))
      .toMatchObject({ ok: true, status: 'cleared' });
    await binding.dispose();
    first.publications.publishRuntimeSteerStatus(false, false, observed + 2);
    await drain();
    expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
      terminalComposerDraftPresent: false, terminalComposerClearSupported: false, inFlightSteerStateAt: observed + 2,
    });
    await first.runtime.resetOrDisposeRuntime('runtime_recovery');
    first.publications.dispose();

    // A replacement must publish its own observation even for the same support bit.
    await client.updateAgentState(state => ({ ...state, capabilities: { ...state.capabilities, inFlightSteerStateAt: 1 } }));
    const beforeReplacement = vi.mocked(axios.patch).mock.calls.length;
    if (refused) vi.mocked(axios.patch).mockResolvedValueOnce({ status: 409, data: { code: 'metadata_privacy_upgrade_required' } });
    const replacement = open(false);
    await drain();
    expect(axios.patch).toHaveBeenCalledTimes(beforeReplacement + 1);
    if (refused) {
      // The old timestamp cannot authorize a draft clear. The next supported open must still write.
      replacement.publications.publishRuntimeSteerStatus(false, false, Date.now());
      await drain();
      expect(client.getAgentStateSnapshot()?.capabilities).toMatchObject({
        inFlightSteerStateAt: 1, terminalComposerDraftPresent: false, terminalComposerClearSupported: false,
      });
    } else {
      expect(client.getAgentStateSnapshot()?.capabilities?.inFlightSteerStateAt).toBeGreaterThan(1);
    }
    await replacement.runtime.resetOrDisposeRuntime('runtime_recovery');
    replacement.publications.dispose();
    const enabled = open(true);
    await drain();
    expect(client.getAgentStateSnapshot()?.capabilities?.inFlightSteerSupported).toBe(true);
    await enabled.runtime.resetOrDisposeRuntime('runtime_recovery');
    enabled.publications.dispose();
  });

  it('keeps a changed Account encryption admission closed at the write boundary', async () => {
    const owner = createOwnerSession('tuple-writer-account-changed');
    row = owner.row;
    serve();
    const client = createClient(owner.session);
    await client.updateAgentState(state => ({ ...state, controlledByUser: true }));
    const reads = { sessionReads, currentnessReads };
    vi.mocked(axios.patch).mockResolvedValueOnce({ status: 409, data: { code: 'metadata_privacy_upgrade_required' } });
    await expect(client.updateMetadata(metadata => ({ ...metadata, path: '/refused' })))
      .rejects.toMatchObject({ code: 'metadata_privacy_upgrade_required' });
    expect(client.getMetadataSnapshot()?.path).not.toBe('/refused');
    expect({ sessionReads, currentnessReads }).toEqual(reads);
  });

  it('reuses the admitted publisher precondition and leaves rejection to the commit', async () => {
    const owner = createOwnerSession('tuple-writer-publisher');
    row = owner.row;
    serve();
    const client = createClient(owner.session);
    await client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata, path: '/first' }));
    const admittedReads = { sessionReads, currentnessReads, publisherChecks };
    await client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata, path: '/second' }));
    await client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata }));
    expect({ sessionReads, currentnessReads, publisherChecks }).toEqual(admittedReads);
    expect(axios.patch).toHaveBeenCalledTimes(2);
    expect(SessionMetadataTuplePatchV1Schema.parse(vi.mocked(axios.patch).mock.calls[1][1]))
      .toMatchObject({ publisherPrecondition: { machineId: 'machine-1', committedFenceMs: 1_000, publisherGeneration: '1' } });
    vi.mocked(axios.patch).mockResolvedValueOnce({ status: 409, data: { code: 'session_publisher_authority_lost' } });
    await expect(client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata, path: '/refused' })))
      .rejects.toMatchObject({ code: 'session_publisher_authority_lost' });
    expect(client.getMetadataSnapshot()?.path).toBe('/second');
  });

  it('names the process that alerts for a request, and still saves the request once another one took over', async () => {
    const owner = createOwnerSession('tuple-writer-own-request-push');
    row = owner.row;
    serve();
    const client = createClient(owner.session);
    await client.updateMetadataAsCurrentPublisher(metadata => ({ ...metadata, path: '/first' }));
    const ask = (id: string, ownRequestPush?: true) => client.updateAgentState(state => ({ ...state,
      requests: { ...state.requests, [id]: { tool: 'bash', kind: 'permission', arguments: {}, createdAt: 1 } } } as AgentState), ownRequestPush);
    const lastPatch = () => SessionMetadataTuplePatchV1Schema.parse(vi.mocked(axios.patch).mock.calls.at(-1)![1]);
    await ask('home-alerts');
    expect(lastPatch()).not.toHaveProperty('publisherPrecondition');
    await ask('process-alerts', true);
    expect(lastPatch()).toMatchObject({ publisherPrecondition: { machineId: 'machine-1', publisherGeneration: '1' } });

    vi.mocked(axios.patch).mockResolvedValueOnce({ status: 409, data: { code: 'session_publisher_authority_lost' } });
    await ask('taken-over', true);
    expect(lastPatch()).not.toHaveProperty('publisherPrecondition');
    expect(Object.keys(client.getAgentStateSnapshot()?.requests ?? {}).sort()).toEqual(['home-alerts', 'process-alerts', 'taken-over']);
  });

  // Blocker 23: an E2EE owner's reopened runner keeps owner Session authority, but launch
  // lends it only the Session key. Its startup writes still carry owner fields.
  async function createProtectedHostClient(id: string, retainedMetadata: Record<string, unknown>, agentState: AgentState | null = null) {
    const ownerCredentials: StoredCredentials = {
      token: 'tok',
      encryption: { type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(29), recoveryLocator: new Uint8Array(32).fill(30) },
    };
    const credentials = bindRequesterSessionCredentialScope({
      token: ownerCredentials.token,
      encryption: { type: 'dataKey', machineKey: new Uint8Array(32).fill(31), publicKey: new Uint8Array(32).fill(32) },
    }, {
      serverId: 'tuple-writer-home',
      serverHttpBaseUrl: serverUrl,
      requesterSession: { sessionId: id, attribution: {
        accountId: 'tuple-writer-account', serverId: 'tuple-writer-home', machineId: 'machine-1', installationId: 'protected-installation',
      } },
    });
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', accountScopedWriteV2At: 12 });
    const key = await createResourceDataKey({ credentials: ownerCredentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session key');
    const session = createPlainSessionFixture({ id, agentState });
    const fields = buildSessionMetadataEnvelopeFields({
      credentials: ownerCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 }),
      encryptionKey: key.dataKey, encryptionVariant: 'dataKey',
      metadata: { ...session.metadata, ...retainedMetadata }, agentState,
    });
    row = createSessionRecordFixture({
      id, metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, metadataVersion: session.metadataVersion,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, agentStateVersion: session.agentStateVersion,
      dataEncryptionKey: key.dataEncryptionKey, encryptionMode: 'e2ee', share: null,
    });
    serve(currentness);
    const client = createClient({
      ...session, encryptionMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey',
      metadataLayoutVersion: 1, ownerMetadata: fields.ownerMetadataValue, ownerMetadataEnvelope: fields.ownerMetadata,
    }, credentials);
    expect({ owner: client.hasOwnerMetadataAuthority(), ownerKey: client.canWriteOwnerMetadata() })
      .toEqual({ owner: true, ownerKey: false });
    const readSharedLayer = () => decryptStoredSessionPayload({
      mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: key.dataKey }, value: row.metadata,
    });
    return { client, readSharedLayer };
  }

  const settle = (write: Promise<unknown>) => write.then(
    () => ({ status: 'published' as const }),
    (error: { code?: unknown; unsupportedFields?: unknown }) => ({ status: 'refused' as const, code: error?.code,
      fields: error?.unsupportedFields }),
  );

  it('keeps a protected Claude owner’s recovery summary through reconnect until the provider accepts it', async () => {
    const id = 'protected-claude-recovery';
    const { client, readSharedLayer } = await createProtectedHostClient(id, { flavor: 'claude' });
    const ownerMetadata = row.ownerMetadata;
    await client.retainNativeRecoveryReplaySeed({
      v: 1, seedText: 'Retained conversation summary', sourceSessionId: id,
      sourceCutoffSeqInclusive: 9, createdAtMs: 100,
    });

    await client.refreshSessionSnapshotFromServerRequired({ reason: 'connect' });
    const first = await resolveProviderPromptWithReplaySeed({
      session: {
        getMetadataSnapshot: () => client.getMetadataSnapshot(),
        updateMetadata: updater => client.updateMetadata(updater),
        readDurableProviderInputAcceptanceV1: localId => client.readDurableProviderInputAcceptanceV1(localId),
      },
      userText: 'first waiting message', localId: 'first', allowSeed: true,
      nowMs: 200, refreshMetadataBeforeRead: false,
    });
    expect(first.providerPrompt).toContain('Retained conversation summary');
    expect(first.providerPrompt).toMatch(/first waiting message$/);
    expect(client.getMetadataSnapshot()?.replaySeedV1?.dispatchedToLocalId).toBe('first');
    await expect(first.settleOnProviderAcceptance()).resolves.toBe('settled');

    await client.refreshSessionSnapshotFromServerRequired({ reason: 'connect' });
    const next = await resolveProviderPromptWithReplaySeed({
      session: client, userText: 'second message', localId: 'second', allowSeed: true,
      nowMs: 300, refreshMetadataBeforeRead: false,
    });
    expect(next.providerPrompt).toBe('second message');
    expect(readSharedLayer()).not.toHaveProperty('replaySeedV1');
    expect(row.ownerMetadata).toEqual(ownerMetadata);
  });

  it('refuses a protected runner\'s own Provider binding write and names the owner field', async () => {
    const binding = (connectionId: string, revision: number) => SessionProviderBindingMetadataV1Schema.parse({
      v: 1, connectionId, contributionKey: 'plugin.openrouter/openrouter', connectionRevision: revision,
      protocol: 'openai-responses', materialization: 'engineConfig', adapterBindingKey: 'openrouter',
      compatibilityFingerprint: `compatibility:v1:${connectionId}`, bindingSecurityFingerprint: `binding-security:v1:${connectionId}`,
      displaySnapshot: { providerName: 'OpenRouter', connectionName: connectionId, connectionRole: 'named', connectionDisplayNameMode: 'custom' },
    });
    // The runner skips this write at reopen; its daemon seals the admitted binding when Open commits.
    const retained = binding('pc_retained', 1);
    const admitted = binding('pc_reopen', 2);
    const { client, readSharedLayer } = await createProtectedHostClient('protected-provider-binding-reopen', { providerBindingV1: retained });

    // The same write runHostSessionRuntime makes at provider_binding_publication.
    const outcome = await settle(client.updateMetadataAsCurrentPublisher(metadata =>
      applySessionProviderBindingMetadataV1(metadata, admitted) as typeof metadata));

    expect(outcome).toEqual({ status: 'refused', code: 'metadata_privacy_upgrade_required', fields: ['providerBindingV1'] });
    // The Session-key layer never carries the owner binding.
    expect(readSharedLayer()).not.toHaveProperty('providerBindingV1');
  });

  it('publishes the Unified Terminal host binding of a protected Session though the runner holds only the Session key', async () => {
    const { client, readSharedLayer } = await createProtectedHostClient('protected-unified-terminal', {});
    const handle: TerminalHostHandle = {
      kind: 'pty', sessionName: 'protected-unified-terminal',
      attachMetadata: { attachStrategy: 'terminal_host', topology: 'exclusive', locality: 'same_machine',
        maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' },
    };
    const terminal = buildTerminalMetadataFromHostHandle(handle);
    // Both callbacks are the runner→daemon process boundary; the daemon seals the owner facts.
    const reportSessionMetadataToDaemon = vi.fn(async (_input: { sessionId: string; metadata: Record<string, unknown> }) => undefined);
    const publishOwnerRuntimeFacts = vi.fn(async (_facts: Record<string, unknown>) => undefined);

    // The real writer the first Unified Terminal message runs.
    const outcome = await settle(publishNativeAgentTerminalHostBinding({
      session: client, handle, agentId: 'claude', reportSessionMetadataToDaemon, publishOwnerRuntimeFacts,
    }));

    expect(outcome).toEqual({ status: 'published' });
    expect(publishOwnerRuntimeFacts.mock.calls).toEqual([[{ terminal }]]);
    expect(reportSessionMetadataToDaemon.mock.calls[0]?.[0].metadata.terminal).toEqual(terminal);
    expect(readSharedLayer()).not.toHaveProperty('terminal');
  });

  it('sends a protected Session\'s todos to its daemon though the runner holds only the Session key', async () => {
    const { client, readSharedLayer } = await createProtectedHostClient('protected-work-state', {});
    // The runner→daemon process boundary; the daemon merges the publication with the owner key.
    const publishOwnerRuntimeFacts = vi.fn(async (_facts: SessionOwnerRuntimeFacts) => undefined);
    // The real writer an Agent's todo or goal update runs.
    const publisher = createNativeAgentSessionWorkStateService({
      session: client, pluginId: 'acme.agent', contributionId: 'runtime', agentId: 'runtime', occurrenceId: 'occurrence-1',
      declarations: [{ id: 'todos', itemKinds: ['todo'] }], isCurrent: () => true,
      readOwnerRuntimeFactsPublisher: () => publishOwnerRuntimeFacts,
    }).publisher('todos');

    const result = await publisher.publish({ sourceSequence: 1, observedAtMs: 5, items: [{
      localId: 'todo-1', kind: 'todo', origin: 'vendor', status: 'active', title: 'Write the migration', updatedAtMs: 5,
    }] });

    expect(result).toMatchObject({ status: 'applied' });
    expect(publishOwnerRuntimeFacts).toHaveBeenCalledTimes(1);
    const facts = SessionOwnerRuntimeFactsSchema.parse(publishOwnerRuntimeFacts.mock.calls[0]![0]);
    // The daemon's merge of those facts is the todo list the person sees.
    expect(readSessionWorkStateV1FromMetadata(applySessionOwnerRuntimeFacts({} as Metadata, facts))).toMatchObject({
      agentId: 'runtime', items: [{ kind: 'todo', status: 'active', title: 'Write the migration' }],
    });
    expect(readSharedLayer()).not.toHaveProperty('sessionWorkStateV1');
  });

  it('saves a protected Session\'s Role through its daemon before it says so, and follows it', async () => {
    const { client, readSharedLayer } = await createProtectedHostClient('protected-role', {});
    const change = { v: 1, sessionId: 'protected-role', mutationId: 'role', fieldId: 'intent.role', deliveryClass: 'durable_required',
      op: { kind: 'set', value: 'builder' }, source: 'ui', observedAt: 1 } as const;
    // The runner→daemon process boundary; a daemon that can't save refuses here.
    client.bindOwnerRuntimeFactsPublisher(async () => { throw Object.assign(new Error('refused'), { code: 'requester_session_not_current' }); });
    await expect(client.enqueueRegisteredSessionStateFieldMutation(change)).rejects.toMatchObject({ code: 'requester_session_not_current' });
    expect(client.getMetadataSnapshot()?.work?.sessionRolesV1).toBeUndefined();

    const sentToDaemon: SessionOwnerRuntimeFacts[] = [];
    client.bindOwnerRuntimeFactsPublisher(async (facts) => { sentToDaemon.push(SessionOwnerRuntimeFactsSchema.parse(facts)); });
    await client.enqueueRegisteredSessionStateFieldMutation(change);
    expect(applySessionOwnerRuntimeFacts({} as Metadata, sentToDaemon[0]!).work?.sessionRolesV1?.roleId).toBe('builder');
    await client.updateAgentState(state => ({ ...state, thinking: true } as never));
    expect(client.getMetadataSnapshot()?.work?.sessionRolesV1?.roleId).toBe('builder');
    expect(readSharedLayer()).not.toHaveProperty('work');
  });

  it('sends a protected Session\'s task checklist to the daemon publisher that arrives after the checklist binds', async () => {
    const { client, readSharedLayer } = await createProtectedHostClient('protected-task-checklist', {});
    // runHostSessionRuntime binds the checklist before the runtime hands over its daemon publisher.
    let ownerRuntimeFactsPublisher: ((facts: SessionOwnerRuntimeFacts) => Promise<void>) | undefined;
    const publishTasks = bindHappierSessionTasks({ session: client, agentId: 'claude', occurrenceId: 'occurrence-1',
      isCurrent: () => true, readOwnerRuntimeFactsPublisher: () => ownerRuntimeFactsPublisher });
    const sentToDaemon: SessionOwnerRuntimeFacts[] = [];
    ownerRuntimeFactsPublisher = async (facts) => { sentToDaemon.push(facts); };

    await publishTasks([{ title: 'Read the brief', status: 'active' }]);

    expect(sentToDaemon).toHaveLength(1);
    expect(readSessionWorkStateV1FromMetadata(applySessionOwnerRuntimeFacts({} as Metadata, sentToDaemon[0]!))).toMatchObject({
      items: [{ kind: 'task', status: 'active', title: 'Read the brief' }],
    });
    expect(readSharedLayer()).not.toHaveProperty('sessionWorkStateV1');
  });
});
