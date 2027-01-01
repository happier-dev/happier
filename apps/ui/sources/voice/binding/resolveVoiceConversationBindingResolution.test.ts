import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Static Session consumers load the shared Socket SDK before fixture installation.
vi.mock('socket.io-client', async importOriginal => (
  await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')
).createSessionOpsSocketIoClientBoundary(importOriginal));
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readVoiceConversationMemory, voiceConversationMemoryKey } from '@/voice/persistence/voiceTranscriptMemory';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { BuiltinVoiceAdapterAssembly } from '@/dev/testkit/harness/builtinVoiceAdapters';
import { SessionResumeRequestV1Schema } from '@happier-dev/protocol/sessions/control/sessionResumeRequestV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { SessionOwnerCompatibilityViewV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionOwnerMetadataV1Schema, SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectSessionDisplayV1 } from '@happier-dev/protocol/sessions';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

const nativeAlertCalls = vi.hoisted(() => {
  const calls: Parameters<typeof import('react-native')['Alert']['alert']>[] = [];
  return calls;
});

vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeNativeMock({ platformOS: 'ios' }, {
    Alert: {
      // Native presentation/user input is external; Modal.confirm stays real.
      alert: (...args: Parameters<typeof import('react-native')['Alert']['alert']>) => {
        nativeAlertCalls.push(args);
      },
    },
  });
});

// Install external transports before any runtime consumer reaches Sync.
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { sync } = await import('@/sync/sync');
const { createBuiltinVoiceAdapterAssembly } = await import('@/dev/testkit/harness/builtinVoiceAdapters');
const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
const { ensureVoiceConversationBindingResolution } = await import('./resolveVoiceConversationBindingResolution');
const { readLastVoiceConversationAddress, resolveVoiceConversationSelection } = await import('./resolveVoiceConversationSelection');
const { writeVoiceConversationScopeMetadata, readVoiceConversationScopeMetadata } = await import('@/voice/persistence/voiceConversationScopeMetadata');
const { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } = await import('@/voice/persistence/voiceConversationSession');
const { VOICE_CONVERSATION_RETIRED_SYSTEM_SESSION_KEY } = await import('@/voice/persistence/voiceConversationSystemSessionLookup');
const { readVoiceSessionOwnerMetadataFromState } = await import('@/voice/shared/readVoiceSessionOwnerMetadata');
const { persistVoiceAutoTargetMachineId, readVoiceAutoTargetMachineId } = await import('@/voice/persistence/voiceAutoTargetMachineSettings');
const { clearVoiceAgentMachineSwitch, readVoiceAgentMachineSwitch } = await import('@/voice/agent/voiceAgentRecoveryReplayState');
const { useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { Encryption } = await import('@/sync/encryption/encryption');
const { createSessionDisplayCrypto } = await import('@/sync/encryption/sessionDisplayCrypto');
const { fetchAndApplySessions } = await import('@/sync/engine/sessions/sessionSnapshot');
const { prepareWarmCacheEncryptionKey } = await import('@/sync/domains/state/warmCacheEncryptionKey');
const { hydrateWarmCachesForServer } = await import('@/sync/localHydration');
const { saveSessionListWarmCacheEntries } = await import('@/sync/domains/state/warmCachePersistence');
const { buildSessionListCacheEntriesFromRenderables } = await import('@/sync/domains/state/warmCacheAdapters');
const { readOrdinarySessionListRowsForServer } = await import('@/sync/store/domains/sessionListIndexFinalization');
const { voiceSessionBindingStore } = await import('./voiceConversationBindingStore');
const { createVoiceSessionBindingStore } = await import('./voiceConversationBindingStore');
const { createVoiceSessionBindingManager } = await import('./voiceConversationBindingManager');
const { voiceSessionBindingManager } = await import('./voiceConversationBindingRuntime');
const { writeVoiceConversationBindingMetadata } = await import('./voiceConversationBindingMetadata');
const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');

const localSettings = (stayInVoiceHome = false) => settingsParse({ lastUsedAgent: 'codex', voice: {
  executionMachine: { mode: 'auto', machineId: null },
  providers: { local_conversation: { schemaVersion: 1, config: {
    conversationMode: 'agent', agent: { backend: 'daemon', stayInVoiceHome, rootSessionPolicy: 'keep_warm', maxWarmRoots: 5 },
  } } },
} });

describe('ensureVoiceConversationBindingResolution', () => {
  let assembly: BuiltinVoiceAdapterAssembly;
  let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
  let metadata: ReturnType<typeof createSessionMetadataHttpBoundary>;
  let sessionDetailReads: string[];
  let sessionListReads: string[];
  let machineRows: ReturnType<typeof createPlainMachineRowFixture>[];
  const address = (sessionId: string) => ({ serverId: connection.home.id, sessionId });

  function carrier(id: string, rootId?: string, machineId = 'machine-1', updatedAt = 1) {
    return createSessionFixture({ id, serverId: connection.home.id, active: true, updatedAt,
      metadata: writeVoiceConversationScopeMetadata({ path: rootId ? `/project/${rootId}` : '/Users/tester/.happy-dev/voice-agent',
        host: 'tester.local', machineId, flavor: 'codex',
        permissionMode: readLocalConversationVoiceSettings(localSettings().voice).agent.permissionIntent,
        ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }),
      }, rootId ? { kind: 'session_root', sessionRootId: rootId } : { kind: 'voice_home' }),
    });
  }

  beforeEach(async () => {
    await (await import('@/dev/testkit/cleanup/persistentUiState')).resetPersistentUiStateForTest();
    nativeAlertCalls.length = 0;
    network.resetRequests();
    clearDaemonMergedProjectionCacheForTests();
    clearVoiceAgentMachineSwitch('__voice_agent__');
    voiceSessionBindingStore.setState({ bindingsByConversationSessionId: {}, runtimeBindingsByConversationSessionId: {}, persistedBindingsByConversationSessionId: {} });
    useVoiceTargetStore.setState({ autoTargetMachineByScope: {}, primaryActionSessionAddress: null, lastFocusedSessionAddress: null });
    const home = await network.addHome('https://voice-binding.example.test', 'account-binding');
    machineRows = [createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-binding' })];
    metadata = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
    sessionDetailReads = [];
    sessionListReads = [];
    const purposes = createConnectedPurposeCatalogHttpBoundary();
    const kv = createAccountKvHttpFixture();
    network.setRpcAckResponder(async request => {
      if (request.method === 'session.agentRealtime.inspect')
        return { ok: true, result: { ok: true, status: 'available', transport: 'webrtc' } };
      if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
        return { ok: false, error: 'RPC method not found', errorCode: 'RPC_METHOD_NOT_FOUND' };
      if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
        const input = SessionResumeRequestV1Schema.parse(request.payload);
        return { ok: true, result: { type: 'success', sessionId: input.sessionId } satisfies import('@happier-dev/protocol/spawnSession').SpawnSessionResult };
      }
      throw new Error(`Unexpected daemon effect: ${request.method}`);
    });
    const request = createSessionReadBatchFetchBoundary(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> => {
      const memoryResponse = await kv.handleFetch(String(input), init);
      if (memoryResponse) return memoryResponse;
      const purposeResponse = await purposes.handle(input, init);
      if (purposeResponse) return purposeResponse;
      const path = new URL(String(input)).pathname;
      if ((init?.method ?? 'GET') === 'GET' && /^\/v2\/sessions\/[^/]+$/.test(path)) sessionDetailReads.push(path);
      if (path === '/v2/sessions') sessionListReads.push(path);
      if (path === '/health') return Response.json({});
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
      if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: localSettings() }, version: 1 });
      if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
      if (path === '/v1/machines') return Response.json(machineRows);
      if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
        id => machineRows.find(row => row.id === id) ?? null);
      if (path.startsWith('/v1/machines/') && !path.endsWith('/access'))
        return Response.json({ machine: machineRows.find(row => row.id === decodeURIComponent(path.split('/')[3]!)) });
      if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
      if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
      if (path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
      return metadata.handle(input, init);
    });
    network.setHttpResponder(request);
    connection = await restoreServerAccountForTest({ serverUrl: home.serverUrl, accountId: 'account-binding', credentialScope: 'restored-home', request });
    await sync.refreshMachines();
    const scope = { serverId: connection.home.id, accountId: 'account-binding' };
    storage.setState({ settings: localSettings(), settingsScope: scope, profileScope: scope, sessions: {} });
    storage.setState({ sessions: Object.fromEntries([
      carrier('voice-home'),
      ...['s1', 's2', 's9'].flatMap(id => [createSessionFixture({ id, serverId: connection.home.id, active: true,
        metadata: { machineId: 'machine-1', path: `/project/${id}`, host: 'tester.local', flavor: 'codex' } }), carrier(`voice-root-${id}`, id)]),
    ].map(session => [session.id, session])) });
    resetVoiceAdapterRegistryForTests();
    assembly = (await createBuiltinVoiceAdapterAssembly());
    registerVoiceAdapters(assembly.adapters);
    metadata.writes.length = 0;
    network.requests.length = 0;
  });

  afterEach(async () => {
    resetVoiceAdapterRegistryForTests();
    await assembly?.dispose();
    await connection?.dispose();
    clearVoiceAgentMachineSwitch('__voice_agent__');
  });
  afterAll(() => network.dispose());

  function expectCarrier(id: string, rootId?: string) {
    expect(readVoiceConversationScopeMetadata(readVoiceSessionOwnerMetadataFromState(storage.getState(), id)))
      .toEqual(rootId ? { kind: 'session_root', sessionRootId: rootId } : { kind: 'voice_home' });
    expect(network.requests.some(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toBe(false);
  }

  function seedCarrierBinding(conversationSessionId: string, targetSessionAddress: SessionAddress | null, withoutScope = false) {
    const session = storage.getState().sessions[conversationSessionId]!;
    const sessionMetadata = { ...session.metadata! };
    if (withoutScope) delete sessionMetadata.voiceConversationScopeV1;
    storage.setState(current => ({ sessions: { ...current.sessions, [conversationSessionId]: {
      ...session, metadata: writeVoiceConversationBindingMetadata(sessionMetadata, {
        adapterId: 'local_conversation', controlSessionId: '__voice_agent__', conversationSessionId,
        conversationSessionAddress: address(conversationSessionId), transcriptMode: 'native_session',
        targetSessionAddress, updatedAt: 1,
      }),
    } } }));
    metadata.replaceSession(conversationSessionId);
  }

  async function readPersistedBinding(conversationSessionId: string) {
    const response = metadata.handle(new URL(`/v2/sessions/${conversationSessionId}`, connection.home.serverUrl));
    if (!response) throw new Error('Missing persisted carrier');
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== 'object' || !('session' in payload)) throw new Error('Missing Session response');
    const record = SessionCurrentProjectionRecordV1Schema.parse(payload.session);
    if (record.ownerMetadata?.t !== 'plain') throw new Error('Expected persisted Plain owner metadata');
    return createStoredReadSchema(SessionOwnerCompatibilityViewV1Schema.shape.voiceConversationBindingV1)
      .parse(record.ownerMetadata.v.system?.voiceConversationBindingV1);
  }

  it('VI-LIFE selects the last Account Session-list conversation without a device pointer and keeps explicit choices exact', async () => {
    const latest = { ...carrier('last-list-conversation', undefined, 'machine-1', 500), meaningfulActivityAt: 500 };
    const earlier = { ...carrier('earlier-list-conversation', undefined, 'machine-1', 100), meaningfulActivityAt: 100 };
    metadata.replaceSession(latest.id, createPlainSessionCurrentProjectionRecordFixture({ id: latest.id, metadataVersion: 1,
      createdAt: latest.createdAt, updatedAt: latest.updatedAt, metadata: latest.metadata! }));
    storage.setState({ sessions: {}, sessionListRowsByServerId: { [connection.home.id]: {
      [latest.id]: buildSessionListRenderableFromSession(latest),
      [earlier.id]: buildSessionListRenderableFromSession(earlier),
    } } });
    const selection = (extra: Partial<Parameters<typeof resolveVoiceConversationSelection>[0]> = {}) =>
      resolveVoiceConversationSelection({ settings: localSettings(), ...extra });

    expect(await selection()).toEqual({ kind: 'continue', conversationSessionAddress: address(latest.id) });
    const deliberateNew = { kind: 'new' as const, creationKey: 'person-selected-new' };
    expect(await selection({ conversationSelection: deliberateNew })).toBe(deliberateNew);
    expect(await selection({ requestedConversationSessionAddress: address(earlier.id) }))
      .toEqual({ kind: 'continue', conversationSessionAddress: address(earlier.id) });
    const otherMachineConversation = { ...carrier('newer-other-machine', undefined, 'other-machine', 900), meaningfulActivityAt: 900 };
    storage.setState({ sessionListRowsByServerId: { [connection.home.id]: {
      [latest.id]: buildSessionListRenderableFromSession(latest),
      [otherMachineConversation.id]: buildSessionListRenderableFromSession(otherMachineConversation),
    } } });
    expect(await selection()).toEqual({ kind: 'continue', conversationSessionAddress: address(latest.id) });
    expect(await selection({ conversationSelection: { kind: 'continue', conversationSessionAddress: address(otherMachineConversation.id) } }))
      .toEqual({ kind: 'continue', conversationSessionAddress: address(otherMachineConversation.id) });
    metadata.replaceSession(latest.id);
    storage.setState({ sessions: {}, sessionListRowsByServerId: {} });
    expect(await selection()).toMatchObject({ kind: 'new', creationKey: expect.any(String) });
  });

  it('VI-LIFE continues a stored session-root conversation with its recorded coding target before a binding exists', async () => {
    const binding = await voiceSessionBindingManager.ensureBound({
      adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, requestedTargetServerId: connection.home.id,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-root-s1') },
    });
    expect(binding).toMatchObject({
      conversationSessionAddress: address('voice-root-s1'), targetSessionAddress: address('s1'),
    });
    expect(await readPersistedBinding('voice-root-s1')).toMatchObject({
      targetSessionId: 's1', targetServerId: connection.home.id,
    });
    expect(network.requests.some(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toBe(false);
  });

  it.each([
    { state: 'inactive', active: false, archivedAt: null },
    { state: 'archived', active: true, archivedAt: 1 },
  ])('Home continuation drops an $state recorded target while an explicit live target still wins', async ({ active, archivedAt }) => {
    seedCarrierBinding('voice-home', address('s1'));
    storage.getState().applySessions([{ ...storage.getState().sessions.s1!, active, archivedAt,
      activeAt: Date.now(), updatedAt: Date.now() }]);
    const continued = await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation',
      controlSessionId: '__voice_agent__', requestedTargetServerId: connection.home.id,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-home') } });
    expect(continued?.targetSessionAddress).toBeNull();
    expect(await readPersistedBinding('voice-home')).toMatchObject({ targetSessionId: null });

    const explicit = await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation',
      controlSessionId: '__voice_agent__', requestedTargetServerId: connection.home.id,
      requestedTargetSessionId: 's2',
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-home') } });
    expect(explicit?.targetSessionAddress).toEqual(address('s2'));
  });

  it('VI-LIFE hydrates an explicitly continued conversation after detail residency releases its Session', async () => {
    // Snapshot the real HTTP fixture before the client releases its detail row.
    expect(metadata.handle(new URL('/v2/sessions/voice-root-s1', connection.home.serverUrl))?.status).toBe(200);
    voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      conversationSessionId: 'voice-root-s1', conversationSessionAddress: address('voice-root-s1'),
      transcriptMode: 'native_session', targetSessionAddress: address('s1'), updatedAt: 1 });
    storage.setState(current => ({ sessions: Object.fromEntries(Object.entries(current.sessions)
      .filter(([id]) => id !== 'voice-root-s1')), sessionListRowsByServerId: {} }));
    expect(readVoiceSessionOwnerMetadataFromState(storage.getState(), address('voice-root-s1'))).toBeNull();
    sessionDetailReads.length = 0;

    const [result] = await Promise.allSettled([voiceSessionBindingManager.ensureBound({
      adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, requestedTargetServerId: connection.home.id,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-root-s1') },
    })]);

    expect(network.requests.filter(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toEqual([]);
    expect(sessionDetailReads).toContain('/v2/sessions/voice-root-s1');
    if (result?.status === 'rejected') throw result.reason;
    expect(result).toMatchObject({ status: 'fulfilled', value: {
      conversationSessionAddress: address('voice-root-s1'), targetSessionAddress: address('s1'),
    } });
  });

  it('VI-LIFE a fresh manager hydrates and continues the explicitly chosen address', async () => {
    await voiceSessionBindingManager.ensureBound({
      adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetServerId: connection.home.id,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-root-s1') },
    });
    voiceSessionBindingStore.getState().unbind('voice-root-s1');
    voiceSessionBindingStore.getState().replacePersistedBindings([]);
    storage.setState(current => ({ sessions: Object.fromEntries(Object.entries(current.sessions)
      .filter(([id]) => id !== 'voice-root-s1')), sessionListRowsByServerId: {} }));
    sessionDetailReads.length = 0;
    network.requests.length = 0;
    const freshStore = createVoiceSessionBindingStore();
    const freshManager = createVoiceSessionBindingManager({
      store: freshStore,
      resolveBinding: input => ensureVoiceConversationBindingResolution({
        ...input, providerId: input.adapterId, settings: storage.getState().settings,
      }),
      persistBinding: binding => sync.patchSessionMetadataWithRetry(binding.conversationSessionId,
        current => writeVoiceConversationBindingMetadata(current, binding)),
    });
    const binding = await freshManager.ensureBound({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, requestedTargetServerId: connection.home.id,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-root-s1') } });
    expect(binding).toMatchObject({ conversationSessionAddress: address('voice-root-s1'), targetSessionAddress: address('s1') });
    expect(sessionDetailReads).toContain('/v2/sessions/voice-root-s1');
    expect(network.requests.filter(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toEqual([]);
  });

  /** Everything a page reload takes: the detail Sessions, the list, the binding. Only what this device stored comes back. */
  async function reloadPage(stored: boolean) {
    await prepareWarmCacheEncryptionKey();
    await sync.refreshSessions();
    const listed = readOrdinarySessionListRowsForServer(storage.getState(), connection.home.id);
    saveSessionListWarmCacheEntries(connection.home.id, 'account-binding',
      stored ? buildSessionListCacheEntriesFromRenderables(listed) : {});
    voiceSessionBindingStore.setState({ bindingsByConversationSessionId: {}, runtimeBindingsByConversationSessionId: {}, persistedBindingsByConversationSessionId: {} });
    storage.setState({ sessions: {}, sessionListRowsByServerId: {}, sessionListIndexByServerId: {}, ordinarySessionListMembershipByServerId: {} });
    hydrateWarmCachesForServer({ serverId: connection.home.id, accountId: 'account-binding' });
    expect(Object.keys(storage.getState().sessionListRowsByServerId[connection.home.id] ?? {}).length > 0).toBe(stored);
    network.requests.length = 0;
    sessionListReads.length = 0;
  }

  it.each([
    { name: 'from the list this device stored', stored: true },
    { name: 'when Start comes before the conversation list', stored: false },
  ])('continues the last conversation after a page reload $name', async ({ stored }) => {
    storage.setState(current => ({ sessions: { ...current.sessions, 'voice-root-s1': {
      ...carrier('voice-root-s1', 's1', 'machine-1', 500), createdAt: 500 },
    } }));
    // A newer one that can't be continued: its list row alone doesn't tell.
    metadata.replaceSession('voice-retired', createPlainSessionCurrentProjectionRecordFixture({ id: 'voice-retired', metadataVersion: 1,
      createdAt: 900, updatedAt: 900, metadata: { path: '/voice', host: 'tester.local', machineId: 'machine-1',
        ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_RETIRED_SYSTEM_SESSION_KEY, hidden: true }) } }));
    await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: 's1', requestedTargetServerId: connection.home.id });
    await reloadPage(stored);

    const binding = await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, requestedTargetServerId: connection.home.id });

    expect(network.requests.filter(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toEqual([]);
    expect(binding).toMatchObject({ conversationSessionAddress: address('voice-root-s1'), targetSessionAddress: address('s1') });
    // What this device already knows doesn't wait for the Home's list.
    expect(sessionListReads.length > 0).toBe(!stored);
  });

  it('starts the older explicitly continued conversation after a cold reload without a spoken turn', async () => {
    const older = carrier('voice-home', undefined, 'machine-1', 100);
    const newer = carrier('newer-voice-home', undefined, 'machine-1', 500);
    for (const [session, at] of [[older, 100], [newer, 500]] as const) {
      metadata.replaceSession(session.id, createPlainSessionCurrentProjectionRecordFixture({
        id: session.id, createdAt: at, updatedAt: at, meaningfulActivityAt: at, active: true,
        metadataVersion: 1, metadata: session.metadata!,
      }));
    }
    await reloadPage(false);
    const continued = await voiceSessionBindingManager.ensureBound({
      adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, requestedTargetServerId: connection.home.id,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address(older.id) },
    });
    expect(continued?.conversationSessionAddress).toEqual(address(older.id));
    const lifetime = captureActiveServerAccountScopeLifetime();
    const key = voiceConversationMemoryKey({ kind: 'voice_home' }, 'machine-1');
    if (!lifetime || !key) throw new Error('Expected persistent Voice on the selected Machine');
    await vi.waitFor(async () => {
      const observed = await readVoiceConversationMemory(lifetime, new AbortController().signal);
      expect(observed.memory.lastConversationIds?.[key]).toBe(older.id);
    });

    await reloadPage(false);
    const { readVoiceConversationHistory } = await import('@/voice/history/voiceConversationHistory');
    await sync.refreshSessions();
    const sorted = readVoiceConversationHistory(storage.getState(), { serverId: connection.home.id, nativeCarrierOnly: true })
      .conversations.filter(row => row.address.sessionId === older.id || row.address.sessionId === newer.id);
    expect(sorted.map(row => row.address.sessionId)).toEqual([newer.id, older.id]);
    await reloadPage(false);

    const started = await voiceSessionBindingManager.ensureBound({
      adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, requestedTargetServerId: connection.home.id,
    });
    expect(started?.conversationSessionAddress).toEqual(address(older.id));
  });

  it('finds an end-to-end encrypted conversation on its Machine when its row was never on screen', async () => {
    const secret = new Uint8Array(32).fill(41);
    const key = new Uint8Array(32).fill(42);
    const credentials = { token: 'encrypted-voice-list', secret: encodeBase64(secret) };
    const encoder = await Encryption.create(secret);
    encoder.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    await encoder.initializeSessions(new Map([['encrypted-voice', key]]), { serverId: connection.home.id });
    const cipher = encoder.getSessionEncryption('encrypted-voice')!;
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1 });
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
      workspace: { path: '/voice', host: 'tester.local', machineId: 'machine-1' },
      system: buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }) });
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
    const crypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials),
      sessionMode: 'e2ee', accountMode: 'e2ee', credentials, sessionEncryption: cipher });
    const row = createCompactSessionListRowFixture({
      ...createPlainSessionCurrentProjectionRecordFixture({ id: 'encrypted-voice', metadataVersion: 1 }),
      viewer: createSessionOwnerViewerFixture(createSessionFixture({ id: 'encrypted-voice' })),
      encryptionMode: 'e2ee', metadata: await cipher.encryptRaw(sharedMetadata),
      dataEncryptionKey: encodeBase64(await encoder.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
      displayProjectionV1: { v: 1, sourceMetadataVersion: 1, metadataLayoutVersion: 1,
        shared: await crypto.encodeSharedDisplay(display.shared), owner: crypto.encodeOwnerDisplay(display.owner!) },
    });
    const encryption = await Encryption.create(secret);
    encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    storage.setState({ sessions: {}, sessionListRowsByServerId: {} });
    await fetchAndApplySessions({ serverId: connection.home.id, credentials, encryption, sessionDataKeys: new Map(),
      accountCurrentness: createLegacyAccountEncryptionCurrentnessFixture({ secret }), sessionListBackgroundHydrationMaxRows: 0,
      request: async () => Response.json({ sessions: [row] }),
      getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[connection.home.id]?.[id],
      applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(connection.home.id, rows, { source: 'ordinary', mode: 'replace' }),
      applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(connection.home.id, patches),
      applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    expect(storage.getState().sessions).toEqual({});

    expect(readLastVoiceConversationAddress('machine-1')).toEqual(address('encrypted-voice'));
    expect(readLastVoiceConversationAddress('other-machine')).toBeNull();
  });

  it.each([
    { name: 'global null', carrierId: 'voice-home', storedTarget: null, expectedTarget: null },
    { name: 'global ordinary target', carrierId: 'voice-home', storedTarget: 's2', expectedTarget: 's2' },
    { name: 'cleared scoped target', carrierId: 'voice-root-s1', storedTarget: null, expectedTarget: null },
    { name: 'poisoned global self target after restart', carrierId: 'voice-home', storedTarget: 'voice-home', expectedTarget: null },
    { name: 'poisoned scoped self target after restart', carrierId: 'voice-root-s1', storedTarget: 'voice-root-s1', expectedTarget: 's1' },
    { name: 'different carrier for downstream refusal', carrierId: 'voice-root-s1', storedTarget: 'voice-home', expectedTarget: 'voice-home' },
    { name: 'same id in another Home', carrierId: 'voice-home', storedTarget: 'voice-home', expectedTarget: 'voice-home', targetServerId: 'another-home' },
  ])('native Start persists the logical target for $name before execution', async testCase => {
    const targetServerId = testCase.targetServerId ?? connection.home.id;
    seedCarrierBinding(testCase.carrierId, testCase.storedTarget
      ? { serverId: targetServerId, sessionId: testCase.storedTarget } : null);

    const binding = await voiceSessionBindingManager.ensureBound({ adapterId: 'happier.agent.codex/realtime-codex',
      controlSessionId: testCase.carrierId, requestedTargetSessionId: testCase.carrierId,
      requestedTargetServerId: connection.home.id });

    const expectedAddress = testCase.expectedTarget ? { serverId: targetServerId, sessionId: testCase.expectedTarget } : null;
    expect(binding).toMatchObject({ conversationSessionAddress: address(testCase.carrierId), transcriptMode: 'native_session',
      targetSessionAddress: expectedAddress });
    expect(await readPersistedBinding(testCase.carrierId)).toMatchObject({
      targetSessionId: testCase.expectedTarget, targetServerId: expectedAddress?.serverId ?? null,
    });
    expect(network.requests.filter(request => request.method === 'session.agentRealtime.inspect'))
      .toEqual([expect.objectContaining({ targetId: testCase.carrierId })]);
    expect(network.requests.some(request => request.method === 'session.agentRealtime.start')).toBe(false);
  });

  it.each(['voice-home', 'voice-root-s1'])('generic continuation repairs %s self target using the same scope owner', async carrierId => {
    seedCarrierBinding(carrierId, address(carrierId));
    const binding = await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: carrierId, requestedTargetServerId: connection.home.id });
    expect(binding?.targetSessionAddress).toEqual(carrierId === 'voice-home' ? null : address('s1'));
    expect(await readPersistedBinding(carrierId)).toMatchObject({ targetSessionId: carrierId === 'voice-home' ? null : 's1' });
  });

  it('refuses a poisoned hidden self binding without a canonical recovery scope', async () => {
    seedCarrierBinding('voice-home', address('voice-home'), true);
    await expect(voiceSessionBindingManager.ensureBound({ adapterId: 'happier.agent.codex/realtime-codex',
      controlSessionId: 'voice-home', requestedTargetSessionId: 'voice-home', requestedTargetServerId: connection.home.id }))
      .rejects.toMatchObject({ code: 'session_unavailable' });
    expect(metadata.writes).toEqual([]);
  });

  it('keeps an ordinary native coding Session as its own target', async () => {
    storage.setState(current => ({ sessions: { ...current.sessions, s1: { ...current.sessions.s1!, active: true } } }));
    const binding = await voiceSessionBindingManager.ensureBound({ adapterId: 'happier.agent.codex/realtime-codex',
      controlSessionId: 's1', requestedTargetSessionId: 's1', requestedTargetServerId: connection.home.id });
    expect(binding).toMatchObject({ conversationSessionAddress: address('s1'), targetSessionAddress: address('s1') });
    expect(await readPersistedBinding('s1')).toMatchObject({ targetSessionId: 's1', targetServerId: connection.home.id });
  });

  it('does not create a generic shadow session for direct-media realtime providers', async () => {
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      controlSessionId: '__voice_agent__', requestedTargetSessionId: 's1', settings: {} })).toBeNull();
    expect(metadata.writes).toEqual([]);
    expect(network.requests).toEqual([]);
  });

  it('trims provider ids before continuing the selected local conversation', async () => {
    expect(await ensureVoiceConversationBindingResolution({ providerId: ' local_conversation ', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, settings: localSettings(),
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-home') } })).toEqual({
      conversationSessionId: 'voice-home', conversationSessionAddress: address('voice-home'),
      controlSessionId: '__voice_agent__', transcriptMode: 'native_session', targetSessionAddress: null,
    });
    expectCarrier('voice-home');
  });

  it('chooses the last Account conversation ahead of a retained binding on idle Start', async () => {
    storage.setState(current => ({ sessions: { ...current.sessions,
      'voice-home-newer': { ...carrier('voice-home-newer', undefined, 'machine-1', 100), meaningfulActivityAt: 100 },
    } }));
    voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      conversationSessionId: 'voice-home', conversationSessionAddress: address('voice-home'),
      transcriptMode: 'native_session', targetSessionAddress: null, updatedAt: 1 });
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, settings: localSettings() })).toEqual({
      conversationSessionId: 'voice-home-newer', conversationSessionAddress: address('voice-home-newer'),
      controlSessionId: '__voice_agent__', transcriptMode: 'native_session', targetSessionAddress: null,
    });
    expectCarrier('voice-home-newer');
  });

  it('continues a selected local daemon conversation at its target session root', async () => {
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: 's1', settings: localSettings(),
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-root-s1') } })).toEqual({
      conversationSessionId: 'voice-root-s1', conversationSessionAddress: address('voice-root-s1'),
      controlSessionId: '__voice_agent__', transcriptMode: 'native_session', targetSessionAddress: address('s1'),
    });
    expectCarrier('voice-root-s1', 's1');
    expect(metadata.writes).not.toContain('voice-home');
  });

  it.each(['voice-home', 'voice-root-s1'])('continues the exact synced carrier %s instead of making a carrier of it', async (conversationSessionId) => {
    const settings = localSettings();
    const resolution = await ensureVoiceConversationBindingResolution({ providerId: 'local_conversation',
      controlSessionId: '__voice_agent__', requestedTargetSessionId: conversationSessionId,
      requestedTargetServerId: connection.home.id, settings });
    expect(resolution).toEqual({ controlSessionId: '__voice_agent__', conversationSessionId,
      conversationSessionAddress: address(conversationSessionId), transcriptMode: 'native_session',
      targetSessionAddress: conversationSessionId === 'voice-home' ? null : address('s1') });
    expect(readVoiceConversationScopeMetadata(readVoiceSessionOwnerMetadataFromState(storage.getState(), conversationSessionId)))
      .toEqual(conversationSessionId === 'voice-home' ? { kind: 'voice_home' } : { kind: 'session_root', sessionRootId: 's1' });
    expect(network.requests.some(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toBe(false);
  });

  it('hydrates an explicitly addressed conversation before deciding carrier reuse', async () => {
    // The Home owns this carrier; the new client has not opened/hydrated it yet.
    const detail = metadata.handle(new URL('/v2/sessions/voice-root-s1', connection.home.serverUrl));
    expect(detail?.status).toBe(200);
    storage.setState(current => ({ sessions: Object.fromEntries(Object.entries(current.sessions)
      .filter(([id]) => id !== 'voice-root-s1')), sessionListRowsByServerId: {} }));
    expect(readVoiceSessionOwnerMetadataFromState(storage.getState(), address('voice-root-s1'))).toBeNull();
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: 'voice-root-s1', requestedTargetServerId: connection.home.id, settings: localSettings() }))
      .toMatchObject({ conversationSessionId: 'voice-root-s1', targetSessionAddress: address('s1') });
    expect(network.requests.some(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toBe(false);
  });

  it('keeps explicit continuation ahead of the voice-home preference and preserves its cleared coding target', async () => {
    const { writeVoiceConversationBindingMetadata } = await import('./voiceConversationBindingMetadata');
    const conversationSessionAddress = address('voice-root-s1');
    storage.setState(current => ({ sessions: { ...current.sessions, 'voice-root-s1': {
      ...current.sessions['voice-root-s1']!, metadata: writeVoiceConversationBindingMetadata(current.sessions['voice-root-s1']!.metadata!, {
        adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
        conversationSessionId: conversationSessionAddress.sessionId, conversationSessionAddress,
        targetSessionAddress: null, transcriptMode: 'native_session', updatedAt: 1,
      }),
    } } }));
    metadata.replaceSession('voice-root-s1');
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: 'voice-root-s1', requestedTargetServerId: connection.home.id, settings: localSettings(true) }))
      .toMatchObject({ conversationSessionId: 'voice-root-s1', targetSessionAddress: null });
  });

  it('continues the selected voice-home conversation with stayInVoiceHome enabled and a coding target', async () => {
    const settings = localSettings(true);
    storage.setState({ settings });
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: 's1', settings,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-home') } })).toEqual({
      conversationSessionId: 'voice-home', conversationSessionAddress: address('voice-home'),
      controlSessionId: '__voice_agent__', transcriptMode: 'native_session', targetSessionAddress: address('s1'),
    });
    expectCarrier('voice-home');
    expect(metadata.writes).not.toContain('voice-root-s1');
  });

  it('refuses an unavailable exact retained conversation without switching machines or replaying elsewhere', async () => {
    machineRows = [createPlainMachineRowFixture({ id: 'm_old', accountId: 'account-binding' }),
      createPlainMachineRowFixture({ id: 'm_new', accountId: 'account-binding' })];
    machineRows[0] = { ...machineRows[0]!, active: false, activeAt: 0 };
    await sync.refreshMachines();
    const old = { ...carrier('sys_voice_old', undefined, 'm_old', 10), active: false };
    storage.setState({ sessions: { sys_voice_old: old,
      'voice-home-new-machine': carrier('voice-home-new-machine', undefined, 'm_new') } });
    voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      conversationSessionId: 'sys_voice_old', conversationSessionAddress: address('sys_voice_old'),
      transcriptMode: 'native_session', targetSessionAddress: null, updatedAt: 10 });
    persistVoiceAutoTargetMachineId('m_old', storage.getState().settingsScope);
    network.setRpcAckResponder(async request => {
      if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
        return { ok: false, error: 'RPC method not found', errorCode: 'RPC_METHOD_NOT_FOUND' };
      if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
        const input = SessionResumeRequestV1Schema.parse(request.payload);
        expect(input.sessionId).toBe('sys_voice_old');
        return { ok: true, result: { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
          errorMessage: 'The exact conversation Machine is unavailable' } satisfies import('@happier-dev/protocol/spawnSession').SpawnSessionResult };
      }
      throw new Error(`Unexpected daemon effect: ${request.method}`);
    });
    await expect(ensureVoiceConversationBindingResolution({ providerId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, settings: localSettings() })).rejects.toMatchObject({ code: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE });
    expect(readVoiceAutoTargetMachineId(storage.getState())).toBe('m_old');
    expect(readVoiceAgentMachineSwitch('__voice_agent__')).toBeNull();
    expect(voiceSessionBindingStore.getState().getByControlSessionId('__voice_agent__')?.conversationSessionAddress)
      .toEqual(address('sys_voice_old'));
    expect(nativeAlertCalls).toEqual([]);
    expect(metadata.writes).toEqual([]);
    expect(network.requests.some(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toBe(false);
  });

  it('keeps Provider-backed Chat on the daemon-owned native transcript binding', async () => {
    const settings = settingsParse({ voice: { providers: { local_conversation: { schemaVersion: 1, config: {
      conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'opencode', providerChat: {
        status: 'configured', chat: { agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: 'provider-chat', modelId: 'chat' },
        commit: { agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: 'provider-chat', modelId: 'commit' },
      } },
    } } } } });
    storage.setState({ settings });
    storage.getState().applySessions(['s2', 'voice-root-s2'].map(id => {
      const session = storage.getState().sessions[id]!;
      return { ...session, metadata: { ...session.metadata!, flavor: 'opencode',
        // Retain the native connected-service choice recorded on creation.
        ...(id === 'voice-root-s2' ? { connectedServices: { v: 2 as const, bindingsByServiceId: {} } } : {}),
      } };
    }));
    metadata.replaceSession('s2');
    metadata.replaceSession('voice-root-s2');
    const resolution = await ensureVoiceConversationBindingResolution({ providerId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: 's2', settings,
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-root-s2') } });
    expect(resolution?.transcriptMode).toBe('native_session');
    expect(resolution?.conversationSessionAddress).toEqual(address('voice-root-s2'));
    expectCarrier('voice-root-s2', 's2');
  });

  it('resolves a registry-driven provider through its transcript-mode capability', async () => {
    registerVoiceAdapters([...assembly.adapters, { ...assembly.adapters[0]!, id: 'custom_provider', resolveConversationBinding: undefined,
      resolveBindingTranscriptMode: () => 'synthetic' }]);
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'custom_provider', controlSessionId: 's9',
      requestedTargetSessionId: 's9', settings: {},
      conversationSelection: { kind: 'continue', conversationSessionAddress: address('voice-root-s9') } })).toEqual({ conversationSessionId: 'voice-root-s9',
      conversationSessionAddress: address('voice-root-s9'), controlSessionId: 's9', transcriptMode: 'synthetic', targetSessionAddress: address('s9') });
    expectCarrier('voice-root-s9', 's9');
  });

  it.each(['codex-session-1', 'unloaded-target'])('delegates an exact provider-owned binding targeting %s without creating a shadow session', async requestedTargetSessionId => {
    registerVoiceAdapters([...assembly.adapters, { ...assembly.adapters[0]!, id: 'native_session_provider',
      resolveConversationBinding: async ({ controlSessionId, requestedTargetSessionAddress }) => ({
        conversationSessionAddress: address(controlSessionId), transcriptMode: 'native_session', targetSessionAddress: requestedTargetSessionAddress,
      }) }]);
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'native_session_provider', controlSessionId: 'codex-session-1',
      requestedTargetSessionId, settings: {} })).toEqual({ conversationSessionId: 'codex-session-1',
      conversationSessionAddress: address('codex-session-1'), controlSessionId: 'codex-session-1', transcriptMode: 'native_session', targetSessionAddress: address(requestedTargetSessionId) });
    expect(metadata.writes).toEqual([]);
    expect(network.requests).toEqual([]);
    if (requestedTargetSessionId !== 'codex-session-1') {
      expect(sessionDetailReads.filter(path => path === `/v2/sessions/${requestedTargetSessionId}`))
        .toEqual([]);
    }
  });

  it('returns null for providers without a hidden voice conversation session', async () => {
    expect(await ensureVoiceConversationBindingResolution({ providerId: 'local_direct', controlSessionId: 's1',
      requestedTargetSessionId: 's1', settings: {} })).toBeNull();
    expect(metadata.writes).toEqual([]);
    expect(network.requests).toEqual([]);
  });
});
