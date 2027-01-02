import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platformBoundary = vi.hoisted(() => ({ os: 'web', openSettings: vi.fn(async () => undefined) }));
const nativeCredentialValues = vi.hoisted(() => new Map<string, string>());
const desktopEvents = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
        desktopEvents.set(name, handler);
        return () => { desktopEvents.delete(name); };
    },
}));
// Native credentials use the OS keychain, separate from the browser storage installed by the Home harness.
vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => nativeCredentialValues.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { nativeCredentialValues.set(key, value); },
    deleteItemAsync: async (key: string) => { nativeCredentialValues.delete(key); },
}));

vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    // Use the real installed browser renderer; the package-name entry is a Node shim.
    const actual = await vi.importActual<typeof import('react-native')>(createRequire(import.meta.url).resolve('react-native-web'));
    return { ...actual, Platform: { ...actual.Platform, get OS() { return platformBoundary.os; } },
        Linking: { ...actual.Linking, openSettings: platformBoundary.openSettings } };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/ui/popover', async original =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(original));
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ settleTimingCallbacks: true }));

import { createVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleController';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { VOICE_CONVERSATIONS_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleControllerStore';
import { getVoiceSessionAttemptId, getVoiceSessionPresentedAttemptId, resetVoiceSessionRuntimeStateForTests, setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { registerVoiceAdapters } from '@/voice/session/voiceAdapterRegistry';
import { createVoiceCaptureAdmissionController } from '@/voice/runtime/input/VoiceCaptureAdmissionController';
import { useVoiceTargetStore, type VoiceAssistantScope } from '@/voice/runtime/voiceTargetStore';
import { storage } from '@/sync/domains/state/storage';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { createModalModuleMock } from '@/dev/testkit/mocks/modal';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1,
    projectSessionSharedMetadataV1} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SESSION_CONSUMPTION_REPLACE_EVENT } from '@happier-dev/protocol/sessions';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { VoiceConversationActionOutputSchemas } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
// Source-only fixture producer: this internal Protocol leaf is not a published package entry point.
import { projectSessionDisplayV1, sealSessionSharedDisplayEnvelopeV1Sync, sealSessionOwnerDisplayEnvelopeV1 } from '../../../../../../packages/protocol/src/sessions/metadata/sessionDisplayEnvelopesV1';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { executeVoiceConversationAction } from './voiceConversationAction';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createDeferred, createMachineFixture, createSessionFixture, createSessionListRenderableSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup, type RenderScreenResult } from '@/dev/testkit';
import { getFocusedSessionAddress, setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import { t } from '@/text';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { executeSessionAction } from '@/components/sessions/actions/sessionActionExecution';
import { installVoiceWebRtcBrowserBoundary } from '@/dev/testkit/harness/voiceWebRtcHarness';
import { answerVoiceRealtimePreparationHttpRequest } from '@/dev/testkit/harness/voiceRealtimePreparationHttpBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createBundledVoiceRecipientContract } from '@/voice/credentials/voiceRecipientContract';
import { applyAccountVoiceCredentialSourceSelection, saveAndUseAccountVoiceCredential } from '@/voice/credentials/accountVoiceCredential';
import { createAccountVoiceOperationService } from '@/voice/credentials/accountVoiceOperationService';
import { createBundledConversationRuntimeHostLease, getCurrentBundledConversationRuntimeHost } from '@/voice/registry/bundledConversationRuntimeHost';
import { BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES } from '@/voice/registry/generatedBundledVoiceRuntimeEntries';
import { createExternalVoiceProviderActivationScope } from '@/voice/registry/externalVoiceProviderActivation.testkit';
import { getExternalVoiceProviderRegistration } from '@/voice/registry/externalVoiceProviderRegistrations';
import { OPENAI_REALTIME_DEFAULT_SETTINGS } from '../../../../../../packages/plugins/openai/src/protocol/voice/settings';
import { getCanonicalVoiceProviderSettingsOwner, readVoiceProviderSettingsConfig, writeVoiceProviderSettingsConfig } from '@/sync/domains/settings/voiceSettings';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { buildVoiceTranscriptHistorySessionMetadata } from '@/voice/persistence/voiceTranscriptHistorySession';
import { resolveDeviceLocalSettingsSecretsKey } from '@/auth/storage/deviceLocalSecretKey';
import { assertNoUnsealedSettingsSecretValues, sealSecretsDeep } from '@/sync/encryption/secretSettings';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';

vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('expo-audio', () => ({ AudioModule: { setAudioModeAsync: vi.fn(async () => undefined) } }));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
// Load the native review before a test arms its one-shot answer.
await import('@/components/approvals/ActionConfirmationReview');

// Supply only the human confirmation outcome; keep alert presentation real.
beforeEach(async () => {
    const { Modal } = await import('@/modal');
    vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    // The receiving executor carries its review in a custom modal. Reuse the
    // testkit's human-choice adapter while retaining real alert presentation.
    const choice = createModalModuleMock({ spies: { confirm: (...args) => Modal.confirm(...args) } });
    const show = Modal.show.bind(Modal);
    vi.spyOn(Modal, 'show').mockImplementation(config => config.chrome?.testID === 'actions.confirmation-review.modal'
        ? choice.spies.show(config) : show(config));
});

const runtimeCleanup: Array<() => Promise<void>> = [];
let homeFixtureOrdinal = 0;
async function pressVoiceControl(screen: RenderScreenResult, testID: string) {
    // Use RN's public onPress port; the installed browser adapter's onClick expects a DOM event.
    await pressTestInstanceAsync(screen.findAllByTestId(testID).find(node => typeof node.props.onPress === 'function'), testID);
}
afterEach(async () => { await standardCleanup();
    platformBoundary.os = 'web';
    for (const cleanup of runtimeCleanup.splice(0).reverse()) await cleanup();
    await resetVoiceSessionRuntimeStateForTests();
    const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
    voiceConversationRuntimeMachine.reset();
    resetServerFeaturesClientForTests(); vi.restoreAllMocks(); });

async function createHarness(start = true, featureEnabled = true, deferActivation = false, originDaemon?: Readonly<{
    machineId: string;
    receive: (payload: SocketRpcRequestPayload) => Promise<unknown>;
}>, scopeDefault?: VoiceAssistantScope, followBoundary?: (request: Readonly<{
    method: string; url: URL; body: unknown;
}>) => Response | undefined, replayMode?: 'plain' | 'e2ee') {
    // Account settings persistence outlives a mounted fixture. Distinct external
    // Home inputs keep each case's versioned bootstrap independent.
    const fixtureOrdinal = ++homeFixtureOrdinal;
    const previousState = storage.getState();
    const entry = BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES.find(value => value.pluginId === 'happier.voice.openai');
    if (!entry) throw new Error('Missing generated OpenAI contribution');
    const providerSettings = getCanonicalVoiceProviderSettingsOwner(entry.providerId);
    if (!providerSettings) throw new Error('Missing generated OpenAI settings owner');
    const recipientContract = createBundledVoiceRecipientContract({ pluginId: entry.pluginId, declaration: entry.declaration });
    if (!recipientContract) throw new Error('Missing generated OpenAI recipient contract');
    const purposes = createConnectedPurposeCatalogHttpBoundary();
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'voice-action-account', encryptionMode: 'plain' });
    const browser = installVoiceWebRtcBrowserBoundary({ onCreatePeer(peer) {
        // Browser readiness belongs to each actual newly constructed SDK peer.
        if (!replayMode) peer.setRemoteDescription.mockImplementation(async () => { peer.channel.open(); });
    } });
    const browserLocks = installWebLockManagerMock();
    const deviceStorage = installLocalStorageMock();
    runtimeCleanup.push(async () => { deviceStorage.restore(); browserLocks.restore(); browser.restore(); storage.setState(previousState, true); });
    const contribution = { pluginId: entry.pluginId, localId: entry.declaration.id };
    const previousVoice = previousState.settings.voice;
    const voice = writeVoiceProviderSettingsConfig(scopeDefault
        ? { ...previousVoice, ui: { ...previousVoice.ui, scopeDefault } }
        : previousVoice, entry.providerId,
        { ...readRecord(providerSettings.defaultConfig), turnDetection: 'manual' });
    const saved = saveAndUseAccountVoiceCredential({ settings: { ...previousState.settings,
        voiceSettingsV1: { ...voice, providerId: entry.providerId }, voice: { ...voice, providerId: entry.providerId } },
        contribution, credentialSlotId: recipientContract.credentialSlot.id, expectedSettingsVersion: 1,
        currentDeclaration: entry.declaration, value: 'sk_action_boundary', generateId: () => 'voice-action-secret', now: 1,
        expectedSecretId: null, expectedSecretUpdatedAt: null });
    const selected = applyAccountVoiceCredentialSourceSelection({ settings: saved.settings, connectedPurposes: purposes.value,
        currentDeclaration: entry.declaration, mutation: { contribution, credentialSlotId: recipientContract.credentialSlot.id,
            expectedSettingsVersion: 1, selection: { kind: 'savedSecret' } } });
    purposes.replace(selected.connectedPurposes);
    const features = FeaturesResponseSchema.parse({ features: { voice: { enabled: featureEnabled },
        ...(followBoundary ? { sessions: { enabled: true, following: { enabled: true } } } : {}) } });
    // A current Home takes a typed turn into its pending queue before Voice sends it.
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    let heldFeatureResponse: Readonly<{ entered: ReturnType<typeof createDeferred<void>>; released: ReturnType<typeof createDeferred<void>> }> | null = null;
    const sessionIdsByHome = { voice: ['session-original', 'bot-talk-session', 'other-session', 'voice-action-history'],
        explicit: ['explicit-session'], focused: ['default-session'], competing: ['competing-session'] };
    const sessionsByHome = new Map(Object.entries(sessionIdsByHome).map(([key, ids]) => [key,
        createSessionMetadataHttpBoundary(() => Object.fromEntries(Object.entries(storage.getState().sessions)
            .filter(([id]) => ids.includes(id))))] as const));
    // The plain Home stores clear Account secrets; the device cache seals them
    // with its own key after the real Account lifetime has initialized custody.
    const servedSettings = { ...selected.settings, secrets: selected.settings.secrets.filter(() => false) };
    const voiceHomeUrl = `https://voice-action-runtime-${fixtureOrdinal}.example.test`;
    const originMachine = originDaemon ? createPlainMachineRowFixture({ id: originDaemon.machineId, accountId: 'voice-action-account' }) : null;
    if (originDaemon) {
        const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload: SocketRpcRequestPayload) => {
                if (event === SOCKET_RPC_EVENTS.CALL) return { ok: true, result: await originDaemon.receive(payload) };
                if (event === SESSION_CONSUMPTION_REPLACE_EVENT) return { v: 1, ok: true, liveSessionIds: [], durableSessionIds: [] };
                return { v: 1, ok: true, admittedSessionIds: [] };
            });
        }, { serverUrl: voiceHomeUrl, token: createServedHomeAccountToken('voice-action-account', true) });
        runtimeCleanup.push(async () => { socketBoundary.dispose(); });
    }
    const replayAccountId = 'voice-target-account';
    const replaySecret = new Uint8Array(32).fill(24);
    const replayHomeIdentity = `srv_s313_replay_${fixtureOrdinal}`;
    const replayMessages = new Map<string, unknown>();
    const { createSealingLegacyAccountEncryptionCurrentnessFixture } =
        await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { VOICE_TRANSCRIPT_MEMORY_KV_KEY } = await import('@happier-dev/protocol/account/accountJsonKv');
    const { createUiAccountKvCipher } = await import('@/sync/encryption/accountKvCipher');
    const { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema, sealPromptLibraryContentV1 } =
        await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
    const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
    const material = { type: 'legacy' as const, secret: replaySecret };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const targetCurrentness = replayMode === 'e2ee' ? await createSealingLegacyAccountEncryptionCurrentnessFixture({
        secret: replaySecret, homeId: replayHomeIdentity, accountId: replayAccountId,
    }) : undefined;
    const targetEpochRow = replayMode ? { key: VOICE_TRANSCRIPT_MEMORY_KV_KEY, version: 1,
        value: await createUiAccountKvCipher(replayMode, replayMode === 'e2ee' ? material : null, { writePolicy })
            .seal({ v: 1, epoch: 7 }),
    } : undefined;
    const home = await serveActionHomes({ homes: [
        ...['explicit', 'focused', 'competing'].map(key => ({ key,
            serverUrl: `https://voice-action-${key}-${fixtureOrdinal}.example.test`, accountId: 'voice-action-account',
            currentAccount: true, settings: servedSettings,
            ...(replayMode && key === 'explicit' ? {
                accountMode: replayMode, accountId: replayAccountId,
                ...(targetCurrentness ? {
                    settings: undefined, serverIdentityId: replayHomeIdentity, encryptionCurrentness: () => targetCurrentness,
                    credentials: { token: createServedHomeAccountToken(replayAccountId, true),
                        secret: Buffer.from(replaySecret).toString('base64url') },
                } : {}),
            } : {}),
        })),
        { key: 'voice', serverUrl: voiceHomeUrl,
            ...(originDaemon ? { serverIdentityId: `srv_voice_action_requester_${fixtureOrdinal}` } : {}),
            accountId: 'voice-action-account', currentAccount: true, settings: servedSettings },
    ], route: createSessionReadBatchHttpBoundary(async request => {
            const artifactResponse = artifacts.handle(request.path, { method: request.method,
                ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) });
            if (artifactResponse) return await artifactResponse;
            if (request.home === 'voice') {
                const followed = followBoundary?.(request);
                if (followed) return followed;
            }
            const sessions = sessionsByHome.get(request.home);
            if (request.home === 'voice' && originMachine) {
                if (request.path === '/v1/machines' && request.method === 'GET') return Response.json([originMachine]);
                if (request.path === '/v1/machines/read-batch' && request.method === 'POST') {
                    return createMachineReadBatchResponseFixture(request.body, id => id === originMachine.id ? originMachine : null);
                }
                if (request.path === `/v1/machines/${originMachine.id}` && request.method === 'GET') return Response.json({ machine: originMachine });
            }
            if (request.path === '/v1/features') {
                const hold = request.home === 'voice' ? heldFeatureResponse : null;
                if (hold) { hold.entered.resolve(undefined); await hold.released.promise; }
                return Response.json(features);
            }
            if (request.home === 'explicit' && replayMode === 'e2ee') {
                if (request.path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
                    return Response.json({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                        key, revision: 1, content: key === 'voice' ? sealPromptLibraryContentV1({
                            record: emptyPromptLibraryRecordV1('voice'), mode: 'e2ee', material, writePolicy,
                        }) : null,
                    })) });
                }
                if (request.path === PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/list') {
                    return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
                }
            }
            if (targetEpochRow && request.path === '/v1/kv/bulk') {
                return Response.json({ values: request.home === 'explicit' ? [targetEpochRow] : [] });
            }
            if (/^\/v[123]\/sessions\/[^/]+\/messages$/.test(request.path) && request.method === 'GET') {
                const row = request.path.endsWith('/explicit-session/messages') ? replayMessages.get(request.home) : undefined;
                return Response.json({ messages: row ? [row] : [], hasMore: false });
            }
            if (/^\/v2\/sessions\/[^/]+\/pending$/.test(request.path) && request.method === 'POST') {
                const { localId, requestedAction } = request.body as Readonly<{ localId: string; requestedAction: unknown }>;
                return Response.json({ requestedAction, pending: { localId, deliveryStatus: { status: 'external_handoff' } } });
            }
            if (/\/pending\/[^/]+\/delivery\/handled$/.test(request.path) && request.method === 'POST') return Response.json({});
            if (request.path === '/v1/sessions' && request.method === 'POST' && sessions) return sessions.createSessionFromPost('voice-action-history',
                { method: request.method, body: JSON.stringify(request.body) });
            return await purposes.handle(request.url, { method: request.method, body: request.method === 'POST' ? JSON.stringify(request.body) : undefined })
                ?? sessions?.handle(request.url, { method: request.method, body: request.method === 'PATCH' ? JSON.stringify(request.body) : undefined })
                ?? answerVoiceRealtimePreparationHttpRequest(request.url, storage.getState().settings) ?? undefined;
        }).handle });
    runtimeCleanup.push(async () => { await home.dispose(); });
    const disconnect = await home.restoreActiveConnection();
    runtimeCleanup.push(async () => { await disconnect(); });
    const serverId = home.homes.voice!.id;
    const accountScope = { serverId, accountId: 'voice-action-account' };
    if (deferActivation) {
        // Plugin activation consumes the selected Home's Machine readiness before awaiting its runtime.
        const machine = createMachineFixture({ id: 'voice-action-machine', activeAt: Date.now() });
        publishMachineActivity(machine, machine, []);
        storage.setState(state => ({ machines: { ...state.machines, [machine.id]: machine },
            machineListByServerId: { ...state.machineListByServerId, [serverId]: [machine] } }));
    }
    const deviceKey = await resolveDeviceLocalSettingsSecretsKey(accountScope);
    if (!deviceKey) throw new Error('Voice Action fixture could not initialize device-local secret custody');
    // This is a real post-bootstrap Settings transition, not a repeated v1 echo.
    for (const key of Object.keys(home.homes)) {
        if (key !== 'explicit' || replayMode !== 'e2ee') {
            home.replaceAccountSettings(key, { settings: selected.settings, version: 2 });
        }
    }
    const sealedSettings = sealSecretsDeep(selected.settings, deviceKey);
    storage.getState().applySettingsForScope(accountScope, sealedSettings, 2);
    expect(storage.getState().settingsVersion).toBe(2);
    expect(storage.getState().settings.secrets.map(secret => secret.id)).toContain('voice-action-secret');
    expect(storage.getState().settings.secrets).toEqual(sealedSettings.secrets);
    assertNoUnsealedSettingsSecretValues(storage.getState().settings);
    for (const value of Object.values(home.homes)) primeServerFeaturesSnapshot({ serverId: value.id, snapshot: { status: 'ready', features } });
    storage.setState({ sessions: Object.fromEntries(Object.entries(sessionIdsByHome).flatMap(([key, ids]) => ids.map(id => [id, createSessionFixture({ id, serverId: home.homes[key]!.id,
            encryptionMode: key === 'explicit' && replayMode === 'e2ee' ? 'e2ee' : 'plain', active: false, metadata: { path: '/voice', host: 'test',
                ...(id === 'session-original' && originMachine ? { machineId: originMachine.id } : {}),
                ...(id === 'voice-action-history' ? buildVoiceTranscriptHistorySessionMetadata() : {}) } })] as const))) });
    const metadata = storage.getState().sessions['voice-action-history']!.metadata;
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Voice history fixture needs current owner metadata');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata, agentState: null });
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
    if (!display.owner) throw new Error('Voice History fixture needs owner display');
    const sharedDisplay = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', display: display.shared });
    const ownerDisplay = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: display.owner });
    if (!sharedDisplay.ok || !ownerDisplay.ok) throw new Error('Voice History fixture needs plain display envelopes');
    sessionsByHome.get('voice')!.createSessionFromPost('voice-action-history', { method: 'POST', body: JSON.stringify({
        tag: 'system:voice-transcript-history:v1', metadataLayoutVersion: 1,
        sharedMetadata: { ciphertext: JSON.stringify(sharedMetadata) },
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
        displayProjectionV1: { v: 1, metadataLayoutVersion: 1,
            sourceMetadataVersion: storage.getState().sessions['voice-action-history']!.metadataVersion,
            shared: sharedDisplay.envelope, owner: ownerDisplay.envelope },
        agentState: null, dataEncryptionKey: null, encryptionMode: 'plain',
    }) });
    await purposes.hydrate({ serverId, accountId: 'voice-action-account' });
    let mintStatus = 200;
    const providerFetch = vi.fn(async (url: URL | RequestInfo) => {
        if (String(url).endsWith('/v1/realtime/client_secrets')) return mintStatus === 200
            ? Response.json({ value: 'ek_action_boundary', expires_at: Math.floor(Date.now() / 1000) + 60,
                session: { type: 'realtime', object: 'realtime.session', id: 'voice-action-provider', model: OPENAI_REALTIME_DEFAULT_SETTINGS.model.id } })
            : new Response('{}', { status: mintStatus });
        if (String(url).endsWith('/v1/realtime/calls')) return new Response('v=0\r\na=action-answer\r\n', { status: 201 });
        throw new Error(`Unexpected provider request: ${String(url)}`);
    });
    vi.stubGlobal('fetch', providerFetch);
    const lease = createBundledConversationRuntimeHostLease();
    runtimeCleanup.push(async () => { lease.revoke(); });
    const host = Object.freeze({ ...lease.host, createMicSession: browser.createMicSession });
    const scope = createExternalVoiceProviderActivationScope({ pluginId: entry.pluginId, occurrenceId: 'voice-action-occurrence',
        declarations: [entry.declaration], hostPlatform: 'web', runtimeHost: host,
        isRuntimeHostCurrent: () => getCurrentBundledConversationRuntimeHost() === lease.host,
        hostBindingsByLocalId: { [entry.declaration.id]: { recipientContract, descriptor: 'bundled',
            createInvocationAccountOperations: (signal, _sessionId, isCurrent, phase) => createAccountVoiceOperationService({
                providerId: entry.providerId, contribution, declaration: entry.declaration, phase, recipientContract, signal, isCurrent, fetch: providerFetch }) } } });
    runtimeCleanup.push(async () => { await scope.unwind(); });
    const { loadBundledVoiceRuntimeActivate } = await import('@/dev/testkit/harness/builtinVoiceAdapters');
    const activationRelease = createDeferred<void>();
    const activationEntered = createDeferred<void>();
    if (!deferActivation) activationRelease.resolve(undefined);
    registerVoiceAdapters([]);
    let publishingAdapter: Promise<void> | undefined;
    const publishReadyAdapter = () => publishingAdapter ??= (async () => {
        (await loadBundledVoiceRuntimeActivate(entry))(scope.api);
        await scope.commit();
        const adapter = getExternalVoiceProviderRegistration(entry.providerId)?.adapter;
        if (!adapter) throw new Error('Generated OpenAI adapter did not activate');
        registerVoiceAdapters([adapter]);
    })();
    const activation = activationRelease.promise.then(publishReadyAdapter);
    if (!deferActivation) await activation;
    const unpublish = publishCommittedAppShellPluginUiProjection(() => null, undefined, undefined, undefined,
        providerId => {
            if (providerId !== entry.providerId) return null;
            activationEntered.resolve(undefined);
            return activation;
        });
    runtimeCleanup.push(async () => { activationRelease.resolve(undefined); await activation; unpublish(); });
    const lifecycle = createVoiceSessionLifecycleController({ captureAdmission: createVoiceCaptureAdmissionController() });
    runtimeCleanup.push(() => lifecycle.dispose());
    setVoiceSessionLifecycleController(lifecycle);
    acknowledgeVoiceSessionRuntimeReady(true);
    lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    lifecycle.setConfiguredProviderId(entry.providerId);
    if (start) {
        await lifecycle.toggle({ serverId, sessionId: 'session-original' });
        expect(lifecycle.getSnapshot()).toMatchObject({ adapterId: entry.providerId, sessionId: 'session-original', status: 'connected' });
    }
    const expectedAttempt = getVoiceSessionAttemptId()!;
    const invoke = (action: Parameters<typeof executeVoiceConversationAction>[0], input: unknown) => executeVoiceConversationAction(action, input, { navigate() {} });
    let event = 0;
    let spokenResponseId: string | null = null;
    return { lifecycle, expectedAttempt, invoke, serverId, providerId: entry.providerId, artifacts, homeRequests: home.httpRequests,
        providerRequests: () => providerFetch.mock.calls.map(([url]) => new URL(String(url)).pathname),
        peers: browser.peers, micTracks: browser.micTracks, peerCreated: browser.peerCreated, replayMessages, replaySecret,
        sessionsByHome,
        releaseActivation: () => activationRelease.resolve(undefined),
        publishReadyAdapter,
        activationEntered: activationEntered.promise,
        explicitServerId: home.homes.explicit!.id, focusedServerId: home.homes.focused!.id, competingServerId: home.homes.competing!.id,
        micTrack: () => browser.micTrack,
        // Every reply is a new provider response, and its audio events name that response.
        speaking() {
            const response_id = spokenResponseId = `spoken-${++event}`;
            for (const value of [{ type: 'response.created', response: { id: response_id, status: 'in_progress' } },
                { type: 'output_audio_buffer.started', response_id }]) {
                browser.peer.channel.message(JSON.stringify({ ...value, event_id: `action-${++event}` }));
            }
        },
        acknowledgeOutputCleared() { browser.peer.channel.message(JSON.stringify({ type: 'output_audio_buffer.cleared',
            response_id: spokenResponseId, event_id: `action-${++event}` })); },
        /** The Home switches Voice off while the call it admitted goes on. */
        disableVoice() {
            features.features.voice.enabled = false;
            for (const value of Object.values(home.homes)) primeServerFeaturesSnapshot({ serverId: value.id, snapshot: { status: 'ready', features } });
        },
        fail() { browser.peer.channel.message(JSON.stringify({ type: 'error', event_id: `action-${++event}`, error: { code: 'session_expired' } })); },
        rejectCredentials() { mintStatus = 401; },
        holdFeatureResponse() {
            const hold = { entered: createDeferred<void>(), released: createDeferred<void>() };
            heldFeatureResponse = hold;
            const release = () => { if (heldFeatureResponse === hold) heldFeatureResponse = null; hold.released.resolve(undefined); };
            runtimeCleanup.push(async () => { release(); });
            resetServerFeaturesClientForTests();
            return { entered: hold.entered.promise, release };
        },
        answerInText(text: string) {
            const id = ++event;
            const item = { id: `answer-item-${id}`, type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] };
            const fields = { response_id: `answer-${id}`, item_id: item.id, output_index: 0, content_index: 0 };
            for (const value of [{ type: 'response.created', response: { id: fields.response_id } },
                { ...fields, type: 'response.output_text.done', text },
                { type: 'response.done', response: { id: fields.response_id, status: 'completed', output: [item] } }]) {
                browser.peer.channel.message(JSON.stringify({ event_id: `action-${id}-${value.type}`, ...value }));
            }
        },
        sent: () => browser.peer.channel.sent.map(value => JSON.parse(value)),
    };
}

/** The mounted runtime presents the attempt together with the conversation it was bound to. */
async function presentBoundConversation(lifecycle: ReturnType<typeof createVoiceSessionLifecycleController>, serverId: string) {
    const { voiceConversationBindingResolver } = await import('@/voice/binding/VoiceConversationBindingResolver');
    lifecycle.subscribe(() => {
        const snapshot = lifecycle.getSnapshot();
        setVoiceSessionSnapshot(snapshot, snapshot.sessionId ? voiceConversationBindingResolver.resolveByControlSessionId({
            controlSessionId: snapshot.sessionId, adapterId: snapshot.adapterId }) : null,
        { accountScope: { serverId, accountId: 'voice-action-account' }, conversationScope: { kind: 'voice_home' } });
    });
}

describe('generated OpenAI conversation Actions through the lifecycle owner', () => {
    it('starts an opted-in iPhone shortcut after foregrounding, keeps an open conversation, and offers setup when needed', async () => {
        const fixture = await createHarness(false);
        const { NativeVoiceShortcutRuntime } = await import('@/components/voice/attempt/NativeVoiceShortcutRuntime');
        const { redirectSystemPath } = await import('@/app/+native-intent');
        const { readNativeVoiceShortcut, resolveNativeVoiceShortcutUrl } = await import('@/voice/session/nativeVoiceShortcut');
        const path = resolveNativeVoiceShortcutUrl();
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        const mountShortcut = async (initial: boolean) => {
            platformBoundary.os = 'ios';
            try {
                expect(redirectSystemPath({ path, initial })).toBe(initial ? '/' : null);
            } finally {
                // The served Account and test audio transport use browser boundaries.
                platformBoundary.os = 'web';
            }
            const request = readNativeVoiceShortcut();
            if (!request) throw new Error('Expected the iPhone shortcut to reach the runtime');
            runtimeCleanup.push(async () => { request.finish(); });
            return await renderScreen(React.createElement(NativeVoiceShortcutRuntime, { request, isAuthenticated: true }));
        };
        const { router } = await import('expo-router');
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceShortcutEnabled: false } }));
        await mountShortcut(true);
        expect(readNativeVoiceShortcut()).toBeNull();
        expect(fixture.providerRequests()).toEqual([]);

        const initialVoice = storage.getState().settings.voice;
        const chooseScope = (scopeDefault: VoiceAssistantScope) => {
            const settings = storage.getState().settings;
            storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({
                voice: { ...initialVoice, ui: { ...initialVoice.ui, scopeDefault } },
            }, settings));
        };
        await act(async () => {
            storage.setState(state => ({ localSettings: { ...state.localSettings, voiceShortcutEnabled: true } }));
            chooseScope('session');
        });
        await mountShortcut(false);
        expect(fixture.providerRequests()).toEqual([]);
        expect(readNativeVoiceShortcut()).not.toBeNull();

        await act(async () => {
            visibility.mockReturnValue('visible');
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await vi.waitFor(() => {
            expect(readNativeVoiceShortcut()).toBeNull();
            expect(alert).toHaveBeenCalledWith(t('voicePresence.title'), t('commandPalette.commands.sessionRequiredBody'), expect.any(Array));
        });
        const newSession = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('commandPalette.commands.newSessionTitle'));
        expect(newSession?.onPress).toBeTypeOf('function');
        await act(async () => { newSession?.onPress?.(); });
        expect(router.push).toHaveBeenCalledWith('/new');
        expect(fixture.peers).toHaveLength(0);

        await act(async () => { chooseScope('global'); });
        await mountShortcut(false);
        await vi.waitFor(() => {
            expect(readNativeVoiceShortcut()).toBeNull();
            expect(fixture.peers).toHaveLength(1);
        });
        const attempt = getVoiceSessionAttemptId();
        expect(attempt).not.toBeNull();

        await mountShortcut(false);
        await vi.waitFor(() => expect(readNativeVoiceShortcut()).toBeNull());
        expect(getVoiceSessionAttemptId()).toBe(attempt);
        expect(fixture.peers).toHaveLength(1);

        expect(await fixture.invoke('ui.voice_global.continue_conversation', {
            conversationSessionAddress: { serverId: fixture.serverId, sessionId: 'voice-action-history' },
            expectedAttempt: null,
        })).toMatchObject({ status: 'unavailable' });
        expect(getVoiceSessionAttemptId()).toBe(attempt);
        expect(fixture.peers).toHaveLength(1);

        await fixture.invoke('ui.voice_global.end', { expectedAttempt: attempt });
        const before = storage.getState().settings;
        await act(async () => {
            storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({
                voice: { ...before.voice, providerId: null },
            }, before));
        });
        expect((await fixture.invoke('ui.voice_global.get', {})).voice).toMatchObject({
            status: 'disconnected', availability: 'setup',
        });
        await mountShortcut(false);
        await vi.waitFor(() => {
            expect(readNativeVoiceShortcut()).toBeNull();
            expect(alert).toHaveBeenCalledWith(t('voicePresence.title'), t('voice.readiness.provider_unselected'), expect.any(Array));
        });
        const setup = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('voicePresence.setUp'));
        expect(setup?.onPress).toBeTypeOf('function');
        await act(async () => { setup?.onPress?.(); });
        expect(router.push).toHaveBeenCalledWith(SETTINGS_ROUTES.voice);
        expect(fixture.peers).toHaveLength(1);
    });

    it('persists the iPhone shortcut switch and uses the reloaded choice at the native entry', async () => {
        const fixture = await createHarness(false);
        const { NativeVoiceShortcutRuntime } = await import('@/components/voice/attempt/NativeVoiceShortcutRuntime');
        const { redirectSystemPath } = await import('@/app/+native-intent');
        const { readNativeVoiceShortcut, resolveNativeVoiceShortcutUrl } = await import('@/voice/session/nativeVoiceShortcut');
        const { router } = await import('expo-router');
        const path = resolveNativeVoiceShortcutUrl();
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

        const { VoiceShortcutSettings } = await import('@/voice/settings/panels/VoiceShortcutSettings');
        const { loadLocalSettings } = await import('@/sync/domains/state/settingsPersistence');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { Modal } = await import('@/modal');
        const settingAlert = vi.spyOn(Modal, 'alert');
        const { serverUrl } = getActiveServerSnapshot();
        const target = { serverId: fixture.serverId };
        const credential = await TokenStorage.getCredentialsForServerUrl(serverUrl, target);
        if (!credential) throw new Error('Expected the served Home credential');
        const onIPhone = async <T,>(run: () => Promise<T>): Promise<T> => {
            platformBoundary.os = 'ios';
            try {
                return await run();
            } finally {
                platformBoundary.os = 'web';
            }
        };
        const nativeCredential = await onIPhone(() => TokenStorage.setCredentialsForServerUrlWithRollback(serverUrl, target, credential));
        if (!nativeCredential) throw new Error('Expected the credential in native storage');
        runtimeCleanup.push(() => onIPhone(async () => { await nativeCredential.rollback(); }));
        const setShortcutAndReload = async (value: boolean) => {
            await onIPhone(async () => {
                const screen = await renderScreen(React.createElement(VoiceShortcutSettings));
                try {
                    const shortcutSwitch = () => screen.findAllByTestId('settings.voice.shortcut.enabled')
                        .find(node => typeof node.props.onValueChange === 'function')!;
                    expect(shortcutSwitch().props.value).toBe(!value);
                    settingAlert.mockClear();
                    await act(async () => { shortcutSwitch().props.onValueChange(value); });
                    await vi.waitFor(() => {
                        expect(settingAlert).not.toHaveBeenCalled();
                        expect(loadLocalSettings().voiceShortcutEnabled).toBe(value);
                    });
                } finally {
                    await screen.unmount();
                }
            });
            await act(async () => { storage.setState({ localSettings: loadLocalSettings() }); });
        };

        const openShortcut = async () => {
            expect(await onIPhone(async () => redirectSystemPath({ path, initial: false }))).toBeNull();
            const request = readNativeVoiceShortcut();
            if (!request) throw new Error('Expected the iPhone shortcut to reach the runtime');
            runtimeCleanup.push(async () => { request.finish(); });
            const screen = await renderScreen(React.createElement(NativeVoiceShortcutRuntime, { request, isAuthenticated: true }));
            try {
                await vi.waitFor(() => expect(readNativeVoiceShortcut()).toBeNull());
            } finally {
                await screen.unmount();
            }
        };
        // With no provider selected, an admitted shortcut offers setup without microphone access.
        const before = storage.getState().settings;
        await act(async () => {
            storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({
                voice: { ...before.voice, providerId: null },
            }, before));
        });
        expect((await fixture.invoke('ui.voice_global.get', {})).voice).toMatchObject({
            status: 'disconnected', availability: 'setup',
        });
        vi.mocked(router.push).mockClear();
        await openShortcut();
        expect(settingAlert).not.toHaveBeenCalled();

        await setShortcutAndReload(true);
        await openShortcut();
        expect(settingAlert).toHaveBeenCalledOnce();
        expect(router.push).not.toHaveBeenCalled();
        settingAlert.mock.lastCall?.[2]?.at(-1)?.onPress?.();
        expect(router.push).toHaveBeenCalledExactlyOnceWith(SETTINGS_ROUTES.voice);

        await setShortcutAndReload(false);
        vi.mocked(router.push).mockClear();
        await openShortcut();
        expect(settingAlert).not.toHaveBeenCalled();
        expect(router.push).not.toHaveBeenCalled();
        expect(fixture.peers).toHaveLength(0);
    });

    it('shows the normal microphone refusal for an iPhone Shortcut', async () => {
        const fixture = await createHarness(false);
        const { NativeVoiceShortcutRuntime } = await import('@/components/voice/attempt/NativeVoiceShortcutRuntime');
        const { redirectSystemPath } = await import('@/app/+native-intent');
        const { readNativeVoiceShortcut, resolveNativeVoiceShortcutUrl } = await import('@/voice/session/nativeVoiceShortcut');
        const { Modal } = await import('@/modal');
        const showAlert = vi.spyOn(Modal, 'alert');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceShortcutEnabled: true } }));
        vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('Refused', 'NotAllowedError'));
        platformBoundary.os = 'ios';
        try {
            expect(redirectSystemPath({ path: resolveNativeVoiceShortcutUrl(), initial: false })).toBeNull();
        } finally {
            platformBoundary.os = 'web';
        }
        const request = readNativeVoiceShortcut();
        if (!request) throw new Error('Expected the iPhone shortcut to reach the runtime');
        runtimeCleanup.push(async () => { request.finish(); });
        await renderScreen(React.createElement(NativeVoiceShortcutRuntime, { request, isAuthenticated: true }));
        await vi.waitFor(() => expect(readNativeVoiceShortcut()).toBeNull());
        const { voice } = await fixture.invoke('ui.voice_global.get', {});
        expect(voice.presentation?.failureKind).toBe('mic_permission_denied');
        expect(showAlert).toHaveBeenCalledWith(t('voicePresence.title'), voice.presentation?.failureMessage);
        expect(fixture.peers).toHaveLength(0);
    });

    it('tells the browser user where to allow a microphone it refused at Start', async () => {
        const fixture = await createHarness(false);
        vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('Refused', 'NotAllowedError'));
        const result = await fixture.invoke('ui.voice_global.start', { target: { kind: 'session', sessionAddress: { serverId: fixture.serverId, sessionId: 'session-original' } }, expectedAttempt: null });
        expect(result.voice.presentation).toMatchObject({
            failureKind: 'mic_permission_denied',
            failureMessage: expect.stringContaining(t('modals.microphoneAccessRequiredBrowserInstructions')),
            recovery: null,
        });
        const navigate = vi.fn();
        await expect(executeVoiceConversationAction('ui.voice_global.recover', { expectedAttempt: result.voice.attemptId }, { navigate }))
            .resolves.toMatchObject({ status: 'unavailable', code: 'voice_recovery_unavailable' });
        expect(navigate).not.toHaveBeenCalled();
    });

    it('opens Windows microphone privacy settings when the active track ends after permission is revoked', async () => {
        const fixture = await createHarness();
        const previousPermissions = Object.getOwnPropertyDescriptor(navigator, 'permissions');
        Object.defineProperty(navigator, 'permissions', { configurable: true, value: {
            query: async () => ({ state: 'denied' }),
        } });
        const previousTauri = Object.getOwnPropertyDescriptor(globalThis, '__TAURI_INTERNALS__');
        const invoke = vi.fn(async () => undefined);
        Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { configurable: true, value: { invoke } });
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
        try {
            fixture.micTracks.at(-1)!.dispatchEvent(new Event('ended'));
            await vi.waitFor(() => expect(fixture.lifecycle.getSnapshot()).toMatchObject({
                errorCode: 'mic_permission_revoked',
            }));
            const result = await fixture.invoke('ui.voice_global.get', {});
            expect(result.voice.presentation).toMatchObject({
                failureKind: 'mic_permission_revoked',
                recovery: { label: t('voiceMoments.setupOpenSystemSettings') },
            });
            const navigate = vi.fn();
            await expect(executeVoiceConversationAction('ui.voice_global.recover', { expectedAttempt: result.voice.attemptId }, { navigate }))
                .resolves.toMatchObject({ status: 'completed', voice: { attemptId: null, canDismissEnded: false } });
            expect(invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url: 'ms-settings:privacy-microphone' });
            expect(navigate).not.toHaveBeenCalled();
        } finally {
            if (previousPermissions) Object.defineProperty(navigator, 'permissions', previousPermissions);
            else Reflect.deleteProperty(navigator, 'permissions');
            if (previousTauri) Object.defineProperty(globalThis, '__TAURI_INTERNALS__', previousTauri);
            else Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__');
            await fixture.lifecycle.dispose();
        }
    });

    it('reports setup and refuses Start for Grok without a selected credential', async () => {
        const { lifecycle, invoke } = await createHarness(false);
        const { createDefaultVoiceProviderRegistry } = await import('@/voice/registry/defaultRegistry');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const providerId = 'happier.voice.xai/realtime-grok';
        const entry = createDefaultVoiceProviderRegistry().get(providerId);
        if (!entry?.providerSettings) throw new Error('Grok declaration unavailable');
        const current = storage.getState().settings;
        const voice = writeVoiceProviderSettingsConfig({ ...current.voice, providerId }, providerId,
            entry.providerSettings.defaultConfig);
        storage.setState({ settings: settingsParse({ ...current, ...normalizeVoiceSettingsLocalDelta({ voice }, current) }) });
        const capture = vi.mocked(navigator.mediaDevices.getUserMedia);
        capture.mockClear();
        try {
            expect(await invoke('ui.voice_global.get', { target: { kind: 'global' } })).toMatchObject({
                status: 'completed', voice: { canStart: false, availability: 'recoverable' },
            });
            expect(await invoke('ui.voice_global.start', { target: { kind: 'global' }, expectedAttempt: null }))
                .toMatchObject({ status: 'unavailable', code: 'voice.readiness.credential_missing',
                    voice: { recoveryAction: 'configure_credential', presentation: {
                        failureMessage: expect.any(String), recovery: { label: expect.any(String) },
                    } } });
            expect(capture).not.toHaveBeenCalled();
        } finally { await lifecycle.dispose(); }
    });

    it('exposes the Provider compatibility reason and the shared review route to an agent', async () => {
        const { lifecycle, invoke } = await createHarness(false);
        const { createProviderErrorV1 } = await import('@happier-dev/protocol/providers/errors');
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { createVoiceMachineError } = await import('@/voice/runtime/machine/voiceMachineError');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const providerError = createProviderErrorV1('provider_compatibility_unverified', { connectionId: 'pc_router' });
        try {
            setVoiceSessionLifecycleController(null);
            voiceConversationRuntimeMachine.setError({ controlSessionId: 'session-original',
                error: createVoiceMachineError({ kind: 'provider_error', reason: 'spawn_failed',
                    cause: Object.assign(new Error('PRIVATE_PROVIDER_BODY'), { providerError }) }) });
            setVoiceSessionSnapshot(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot()));
            const result = await invoke('ui.voice_global.get', {});
            expect(result).toMatchObject({ status: 'completed', voice: { presentation: { providerError,
                surfaceState: 'error', failureTitle: expect.any(String), recovery: { action: 'open_settings' } } } });
            expect(VoiceConversationActionOutputSchemas['ui.voice_global.get'].safeParse(result).success).toBe(true);
            expect(JSON.stringify(result)).not.toContain('PRIVATE_PROVIDER_BODY');
            const navigate = vi.fn();
            expect(await executeVoiceConversationAction('ui.voice_global.recover', {
                expectedAttempt: result.voice.attemptId,
            }, { navigate })).toMatchObject({ status: 'completed' });
            expect(navigate).toHaveBeenCalledWith('/(app)/settings/providers/pc_router/models');
        } finally { await lifecycle.dispose(); }
    });

    it('opens the alternate Machine remedy through the public recovery Action', async () => {
        const { lifecycle, invoke } = await createHarness(false);
        const { VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET } = await import('@/voice/settings/voiceSettingsRouteFocus');
        try {
            setVoiceSessionLifecycleController(null);
            setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'session-original',
                status: 'error', mode: 'idle', canStop: false, errorCode: 'execution_machine_unavailable',
                errorMessage: 'voice_agent_target_machine_offline', errorRecoveryAction: 'select_execution_machine' });
            const current = await invoke('ui.voice_global.get', {});
            const navigate = vi.fn();
            const input = { expectedAttempt: current.voice.attemptId, choice: 'alternate' };
            expect(await executeVoiceConversationAction('ui.voice_global.recover', input, { navigate }))
                .toMatchObject({ status: 'completed' });
            expect(navigate).toHaveBeenCalledWith(VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET);
            navigate.mockClear();
            expect(await executeVoiceConversationAction('ui.voice_global.recover', { ...input, expectedAttempt: 'old' }, { navigate }))
                .toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
            expect(navigate).not.toHaveBeenCalled();
        } finally { await lifecycle.dispose(); }
    });

    it('presents a safe Session launch cause in the public Voice Action', async () => {
        const { lifecycle, invoke } = await createHarness(false);
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { createVoiceMachineError } = await import('@/voice/runtime/machine/voiceMachineError');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { t } = await import('@/text');
        try {
            setVoiceSessionLifecycleController(null);
            voiceConversationRuntimeMachine.setError({ controlSessionId: 'session-original',
                error: createVoiceMachineError({ kind: 'provider_error', reason: 'SPAWN_FAILED', cause: {
                    failureCause: { phase: 'client_start', failureReason: 'model_selection_required',
                        code: 'agent_startup_model_reconciliation_failed', providerErrorMessage: 'PRIVATE_LAUNCH_BODY' },
                } }) });
            setVoiceSessionSnapshot(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot()));
            const result = await invoke('ui.voice_global.get', {});
            expect(result).toMatchObject({ status: 'completed', voice: { presentation: {
                surfaceState: 'error', failureMessage: t('session.startFailure.modelSelectionRequired'),
            } } });
            expect(VoiceConversationActionOutputSchemas['ui.voice_global.get'].safeParse(result).success).toBe(true);
            expect(JSON.stringify(result)).not.toContain('PRIVATE_LAUNCH_BODY');
        } finally { await lifecycle.dispose(); }
    });

    it.each([
        { reason: 'usage_limit', message: 'Codex usage limit reached. Try another connected account or try again after your limit resets.', recovery: 'review_credentials' },
        { reason: 'acp_turn_failed', message: 'Cannot connect to API. token=PRIVATE_TOKEN /home/alice/private/model', recovery: 'retry' },
    ])('keeps the sanitized $reason cause in public Voice status', async ({ reason, message, recovery }) => {
        const { lifecycle, invoke } = await createHarness(false);
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { createVoiceMachineError } = await import('@/voice/runtime/machine/voiceMachineError');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        try {
            // Public reads also serve a retained failed attempt with no mounted runtime controller.
            setVoiceSessionLifecycleController(null);
            voiceConversationRuntimeMachine.setError({
                controlSessionId: 'session-original',
                error: createVoiceMachineError({ kind: 'provider_error', reason, cause: new Error(message) }),
            });
            const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
            setVoiceSessionSnapshot(snapshot);
            const result = await invoke('ui.voice_global.get', {});
            expect(result).toMatchObject({ status: 'completed', voice: { presentation: {
                surfaceState: 'error', failureKind: 'provider_error',
                failureMessage: snapshot.errorProviderMessage, recovery: recovery ? { action: recovery } : null,
            } } });
            expect(result.voice.presentation?.failureMessage).toContain(message.split('.')[0]);
            expect(JSON.stringify(result)).not.toMatch(/PRIVATE_TOKEN|\/home\/alice/);
            expect(VoiceConversationActionOutputSchemas['ui.voice_global.get'].safeParse(result).success).toBe(true);
        } finally { await lifecycle.dispose(); }
    });

    it.each(['idle', 'ended'] as const)('reveals Companion and transcript through public Actions with no mounted Voice panel (%s)', async phase => {
        const { lifecycle, serverId, expectedAttempt, providerId } = await createHarness(phase === 'ended');
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const { getVoiceActivityFeedExpansionSnapshot } = await import('@/components/voice/surface/voiceActivityFeedExpansionStore');
        const { resolveSessionRoutePathForSurface } = await import('@/components/workspaceCockpit/session/sessionCockpitState');
        const previousFocus = getFocusedSessionAddress();
        setFocusedSessionId('session-original', serverId);
        storage.setState(state => ({ settings: { ...state.settings, voice: { ...state.settings.voice,
            ui: { ...state.settings.voice.ui, activityFeedEnabled: true },
        } } }));
        const destinations: string[] = [];
        const executor = createDefaultActionExecutor({ openRoute: href => { destinations.push(href); } });
        const context = { surface: 'agent' as const, serverId, expectedAccountId: 'voice-action-account' };
        try {
            if (phase === 'ended') setVoiceSessionSnapshot(lifecycle.getSnapshot(), {
                adapterId: providerId, controlSessionId: 'session-original', conversationSessionId: 'saved-conversation',
                conversationSessionAddress: { serverId, sessionId: 'saved-conversation' },
                targetSessionAddress: { serverId, sessionId: 'session-original' }, transcriptMode: 'synthetic', updatedAt: 1,
            }, { accountScope: { serverId, accountId: 'voice-action-account' }, conversationScope: { kind: 'voice_home' } });
            if (phase === 'ended') expect(await executor.execute('ui.voice_global.end', { expectedAttempt }, context))
                .toMatchObject({ ok: true, result: { status: 'completed' } });
            let transcriptDestination: string = resolveSessionRoutePathForSurface('session-original', 'companion', { serverId });
            if (phase === 'ended') {
                expect(await executor.execute('ui.voice_global.open_conversation', { expectedAttempt }, context))
                    .toMatchObject({ ok: true, result: { status: 'completed' } });
                transcriptDestination = destinations.at(-1)!;
            }
            const capture = vi.mocked(navigator.mediaDevices.getUserMedia);
            capture.mockClear();
            for (const [actionId, input] of [
                ['ui.voice_global.companion.reveal', {}],
                ['ui.voice_global.transcript.set_visible', { visible: true }],
            ] as const) {
                expect(await executor.execute(actionId, input, context))
                    .toMatchObject({ ok: true, result: { status: 'completed' } });
                expect(destinations.at(-1)).toBe(actionId === 'ui.voice_global.transcript.set_visible' ? transcriptDestination
                    : resolveSessionRoutePathForSurface('session-original', 'companion', { serverId }));
            }
            expect(getVoiceActivityFeedExpansionSnapshot().expanded).toBe(true);
            expect(await executor.execute('ui.voice_global.transcript.set_visible', { visible: false }, context))
                .toMatchObject({ ok: true, result: { status: 'completed' } });
            expect(getVoiceActivityFeedExpansionSnapshot().expanded).toBe(false);
            expect(capture).not.toHaveBeenCalled();
            expect(lifecycle.getSnapshot().status).toBe('disconnected');
        } finally {
            setFocusedSessionId(previousFocus?.sessionId ?? null, previousFocus?.serverId);
            await lifecycle.dispose();
        }
    });
    it('cancels first Start during activation without opening the provider after it settles', async () => {
        const fixture = await createHarness(false, true, true);
        const starting = fixture.lifecycle.toggle({ serverId: fixture.serverId, sessionId: 'session-original' });
        expect(await Promise.race([starting.then(() => 'settled'), fixture.activationEntered.then(() => 'preparing')]))
            .toBe('preparing');
        expect(fixture.lifecycle.getSnapshot()).toMatchObject({ status: 'connecting', canStop: true });
        await fixture.lifecycle.stop('session-original');
        fixture.releaseActivation();
        await starting;
        expect(fixture.lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
        expect(fixture.providerRequests()).toEqual([]);
        expect(fixture.micTracks).toHaveLength(0);
    });

    it.each(['action', 'lifecycle'] as const)('sequences first Start after real provider activation (%s)', async ingress => {
        const fixture = await createHarness(false, true, true);
        let settled = false;
        const start = (ingress === 'action'
            ? fixture.invoke('ui.voice_global.start', { target: { kind: 'session', sessionAddress: {
                serverId: fixture.serverId, sessionId: 'session-original',
            } }, expectedAttempt: null })
            : fixture.lifecycle.toggle({ serverId: fixture.serverId, sessionId: 'session-original' }))
            .then(result => { settled = true; return result; });
        expect(await Promise.race([start.then(() => 'settled'), fixture.activationEntered.then(() => 'preparing')]))
            .toBe('preparing');
        expect(settled).toBe(false);
        expect(fixture.lifecycle.getSnapshot().status).not.toBe('error');
        fixture.releaseActivation();
        const result = await start;
        if (ingress === 'action') expect(result).toMatchObject({ status: 'completed' });
        expect(fixture.lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
    });

    it('starts a new direct-media conversation through the App Action', async () => {
        const { lifecycle } = await createHarness(false);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        try {
            expect(await executor.execute('ui.voice_global.new_conversation', { target: { kind: 'global' }, expectedAttempt: null }, context))
                .toMatchObject({ ok: true, result: { status: 'completed', voice: { status: 'connected' } } });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
        } finally { await lifecycle.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('uses the selected Account for conversation continuity (%s)', async mode => {
        const { lifecycle, explicitServerId, homeRequests, sessionsByHome, peerCreated, replayMessages, replaySecret } =
            await createHarness(false, true, false, undefined, undefined, undefined, mode);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { computeSessionKeyDigestV1, openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } =
            await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { getRandomBytes } = await import('@/platform/cryptoRandom');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { readVoiceReplayStretch } = await import('@/voice/persistence/voiceProviderConversationMetadata');
        const { deriveCanonicalVoiceTranscriptEntryId } = await import('@/voice/transcript/canonicalProjector');
        const id = 'explicit-session';
        const dataKey = new Uint8Array(32).fill(21);
        const material = { type: 'legacy' as const, secret: replaySecret };
        const targetHome = sessionsByHome.get('explicit')!;
        const activeHome = sessionsByHome.get('voice')!;
        const metadata = { path: '/test', host: 'test' };
        const record = createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 1, metadata });
        activeHome.replaceSession(id, record);
        const encoder = await Encryption.create(replaySecret);
        encoder.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        await encoder.initializeSessions(new Map([[id, dataKey]]), { serverId: explicitServerId });
        const cipher = encoder.getSessionEncryption(id)!;
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error('Expected owner metadata');
        targetHome.replaceSession(id, mode === 'plain' ? record : {
            ...record,
            encryptionMode: 'e2ee',
            metadata: await cipher.encryptRaw(projectSessionSharedMetadataV1({ metadata, agentState: null })),
            dataEncryptionKey: encodeBase64(await encoder.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                material,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: { ...owner.ownerMetadata, sessionId: id, sessionKeyDigest: computeSessionKeyDigestV1(id, dataKey) },
                randomBytes: getRandomBytes,
            }),
        });

        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const target = { kind: 'session' as const, sessionAddress: { serverId: explicitServerId, sessionId: id } };
        const open = async (index: number) => {
            const result = executor.execute('ui.voice_global.start', { target, expectedAttempt: null }, context);
            const peer = await Promise.race([peerCreated(index), result.then(value => { throw new Error(JSON.stringify(value)); })]);
            await peer.remoteDescriptionSet;
            return { peer, result };
        };
        const transcriptAccounts = () => homeRequests.filter(request => request.path.endsWith('/explicit-session/messages'))
            .map(request => request.accountId);
        const readStretch = async (attemptCount: number) => vi.waitFor(async () => {
            const response = targetHome.handle('https://fixture.test/v2/sessions/' + id)!;
            const { session } = await response.json();
            const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: mode, envelope: session.ownerMetadata,
                ...(mode === 'e2ee' ? { material } : {}) });
            if (!opened.ok) throw new Error(opened.reason);
            const stretch = readVoiceReplayStretch(opened.ownerMetadata.system);
            expect(stretch).toMatchObject({ transcriptEpoch: 7 });
            expect(stretch?.attemptIds).toHaveLength(attemptCount);
            return stretch!;
        });

        try {
            const first = await open(0);
            first.peer.channel.open();
            expect(await first.result).toMatchObject({ ok: true, result: { status: 'completed' } });
            expect(transcriptAccounts()).toContain('voice-target-account');
            expect(transcriptAccounts()).not.toContain('voice-action-account');
            const retained = await readStretch(1);
            for (const [home, word] of [['voice', 'willow'], ['explicit', 'robin']] as const) {
                const body = { role: 'user', content: { type: 'text', text: word }, meta: { happier: {
                    conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice',
                        source: { pluginId: 'happier.voice.openai', contributionId: 'realtime-openai' } },
                } } };
                replayMessages.set(home, { id: 'retained-words', seq: retained.afterSeq + 1, createdAt: 1,
                    localId: deriveCanonicalVoiceTranscriptEntryId({ attemptIdentity: retained.attemptIds[0]!, role: 'user', itemId: 'retained' }),
                    content: mode === 'e2ee' && home === 'explicit' ? { t: 'encrypted', c: await cipher.encryptRaw(body) } : { t: 'plain', v: body },
                });
            }
            await lifecycle.stop(lifecycle.getSnapshot().sessionId!);
            const second = await open(1);
            await readStretch(2);
            second.peer.channel.open();
            expect(await second.result).toMatchObject({ ok: true, result: { status: 'completed' } });
            const frames = second.peer.channel.sent.map(frame => JSON.parse(String(frame)));
            expect(frames).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'conversation.item.create',
                item: expect.objectContaining({ content: [expect.objectContaining({ text: 'robin' })] }),
            })]));
            expect(JSON.stringify(frames)).not.toContain('willow');
            expect(new Set(transcriptAccounts())).toEqual(new Set(['voice-target-account']));
            expect(activeHome.writes).not.toContain(id);
            expect(targetHome.writes).toContain(id);
        } finally { await lifecycle.dispose(); }
    });

    it('exposes a sanitized public attempt projection without opening media', async () => {
        const { lifecycle, invoke } = await createHarness(false);
        try {
            const result = await invoke('ui.voice_global.get', {});
            expect(result.voice).toMatchObject({ presentation: { attemptId: null, surfaceState: 'idle',
                live: false, failureKind: null, failureMessage: null, recovery: null } });
            expect(lifecycle.getSnapshot().status).toBe('disconnected');
        } finally { await lifecycle.dispose(); }
    });
    it.each(['open', 'close'] as const)('applies exact glance policy to the top-bar %s control', async operation => {
        const { lifecycle } = await createHarness(false);
        const { VoiceTopBarPresence } = await import('@/components/voice/presence/VoiceTopBarPresence');
        const { buildVoicePresenceFixture } = await import('@/components/dev/voicePresence/voicePresenceFixtures');
        const { setVoiceGlanceOpen } = await import('@/components/voice/presence/voiceCompanionSectionReveal');
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const setDisabled = async (actionId: string | null) => act(async () => storage.setState(state => ({ settings: {
            ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: actionId
                ? { [actionId]: { disabledSurfaces: ['ui'] } } : {} }),
        } })));
        // Presentation input is the canonical specimen projection; no live audio is required to open a glance.
        const screen = await renderScreen(React.createElement(VoiceTopBarPresence, { voice: buildVoicePresenceFixture('listening') }));
        try {
            if (operation === 'open') {
                await setDisabled('ui.voice_global.glance.open');
                await pressVoiceControl(screen, 'voice-top-bar-label');
                expect(screen.findByTestId('voice-top-bar-label')?.props['aria-expanded']).toBe(false);
            }
            expect(await createDefaultActionExecutor().execute('ui.voice_global.get', {}, { surface: 'ui' })).toMatchObject({ ok: true });
            await setDisabled(null);
            await pressVoiceControl(screen, 'voice-top-bar-label');
            await vi.waitFor(() => expect(screen.findByTestId('voice-top-bar-label')?.props['aria-expanded']).toBe(true));
            await setDisabled('ui.voice_global.glance.close');
            const { VoiceGlanceOverlay } = await import('@/components/voice/presence/VoiceGlancePopover');
            await act(async () => screen.tree.root.findByType(VoiceGlanceOverlay).props.onRequestClose());
            expect(screen.findByTestId('voice-top-bar-label')?.props['aria-expanded']).toBe(true);
            await setDisabled(null);
            await act(async () => screen.tree.root.findByType(VoiceGlanceOverlay).props.onRequestClose());
            await vi.waitFor(() => expect(screen.findByTestId('voice-top-bar-label')?.props['aria-expanded']).toBe(false));
            expect(setVoiceGlanceOpen(false)).toBe(true);
        } finally { await screen.unmount(); await lifecycle.dispose(); }
    });
    it.each(['open', 'close', 'escape', 'microphone'] as const)('applies exact setup policy to the %s control', async operation => {
        const { lifecycle } = await createHarness(false);
        const { useVoiceSetupBlock } = await import('@/voice/settings/setup/VoiceSetupItem');
        const { SetupBlockGrid } = await import('@/components/ui/setupBlocks/SetupBlockGrid');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const setDisabled = async (actionId: string | null) => act(async () => storage.setState(state => ({ settings: {
            ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: actionId
                ? { [actionId]: { disabledSurfaces: ['ui'] } } : {} }),
        } })));
        function Setup() {
            const item = useVoiceSetupBlock({ layout: 'card' });
            return React.createElement(SetupBlockGrid, { items: item ? [item] : [], testID: 'voice-setup-policy' });
        }
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: null, children: React.createElement(Setup) }));
        try {
            if (operation === 'open') {
                await setDisabled('ui.voice_global.setup.open');
                await pressVoiceControl(screen, 'hub-setup.voice.action');
                expect(screen.findByTestId('hub-setup.voice:setup')).toBeNull();
            }
            await setDisabled(null);
            await pressVoiceControl(screen, 'hub-setup.voice.action');
            await vi.waitFor(() => expect(screen.findByTestId('hub-setup.voice:setup.close')).not.toBeNull());
            if (operation === 'microphone') {
                const capture = vi.mocked(navigator.mediaDevices.getUserMedia);
                capture.mockClear();
                await setDisabled('ui.voice_global.setup.microphone.permission.request');
                await act(async () => screen.findAllByTestId('hub-setup.voice:setup').find(node => node.props.actions)!.props.actions.onAllowMicrophone());
                expect(capture).not.toHaveBeenCalled();
                await setDisabled(null);
                await act(async () => screen.findAllByTestId('hub-setup.voice:setup').find(node => node.props.actions)!.props.actions.onAllowMicrophone());
                await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
            }
            await setDisabled('ui.voice_global.setup.close');
            if (operation === 'escape') {
                const { dispatchEscapeToLayerStack } = await import('@/keyboard/escape');
                await act(async () => { expect(dispatchEscapeToLayerStack({ key: 'Escape' })).toBe(true); });
            } else {
                await pressVoiceControl(screen, 'hub-setup.voice:setup.close');
            }
            expect(screen.findByTestId('hub-setup.voice:setup.close')).not.toBeNull();
            await setDisabled(null);
            await pressVoiceControl(screen, 'hub-setup.voice:setup.close');
            await vi.waitFor(() => expect(screen.findByTestId('hub-setup.voice:setup')).toBeNull());
        } finally { await screen.unmount(); await lifecycle.dispose(); }
    });
    it('admits setup microphone permission separately from opening setup and returns the observed platform state', async () => {
        const { lifecycle } = await createHarness(false);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const { registerVoiceSetupPresentation } = await import('@/components/voice/presence/voiceCompanionSectionReveal');
        const open = vi.fn(() => true);
        const unregister = registerVoiceSetupPresentation(open);
        const capture = vi.mocked(navigator.mediaDevices.getUserMedia);
        capture.mockClear();
        const executor = createDefaultActionExecutor();
        try {
            storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                    'ui.voice_global.setup.microphone.permission.request': { disabledSurfaces: ['ui'] },
                } }),
            } }));
            expect(await executor.execute('ui.voice_global.setup.microphone.permission.request', {}, { surface: 'ui' }))
                .toMatchObject({ ok: false });
            expect(capture).not.toHaveBeenCalled();
            expect(await executor.execute('ui.voice_global.setup.open', {}, { surface: 'ui' })).toMatchObject({ ok: true });
            expect(open).toHaveBeenCalledWith(true);
            storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({}) } }));
            const result = await executor.execute('ui.voice_global.setup.microphone.permission.request', {}, { surface: 'ui' });
            expect(result).toMatchObject({ ok: true, result: { status: 'completed', permission: 'granted' } });
            expect(capture).toHaveBeenCalledOnce();
            expect(VoiceConversationActionOutputSchemas['ui.voice_global.setup.microphone.permission.request'].safeParse(result.ok ? result.result : null).success).toBe(true);
            capture.mockRejectedValueOnce(Object.assign(new Error('No microphone'), { name: 'NotFoundError' }));
            const unavailable = await executor.execute('ui.voice_global.setup.microphone.permission.request', {}, { surface: 'ui' });
            expect(unavailable).toMatchObject({ ok: true, result: { status: 'unavailable', code: 'voice_microphone_unavailable', permission: 'unavailable' } });
            expect(VoiceConversationActionOutputSchemas['ui.voice_global.setup.microphone.permission.request'].safeParse(unavailable.ok ? unavailable.result : null).success).toBe(true);
        } finally { unregister(); await lifecycle.dispose(); }
    });
    it('applies exact setup policy to the system-settings link and refuses unavailable web settings', async () => {
        const { lifecycle, serverId } = await createHarness(false);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        if (!credentials) throw new Error('Expected the served Home credential');
        let nativeCredential: Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>> | null = null;
        const openSettings = platformBoundary.openSettings;
        openSettings.mockClear();
        const executor = createDefaultActionExecutor();
        try {
            platformBoundary.os = 'ios';
            nativeCredential = await TokenStorage.setCredentialsForServerUrlWithRollback(serverUrl, { serverId }, credentials);
            storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                    'ui.voice_global.setup.system_settings.open': { disabledSurfaces: ['ui'] },
                } }),
            } }));
            expect(await executor.execute('ui.voice_global.setup.system_settings.open', {}, { surface: 'ui' }))
                .toMatchObject({ ok: false });
            expect(openSettings).not.toHaveBeenCalled();
            storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({}) } }));
            const opened = await executor.execute('ui.voice_global.setup.system_settings.open', {}, { surface: 'ui' });
            expect(opened).toMatchObject({ ok: true, result: { status: 'completed' } });
            expect(openSettings).toHaveBeenCalledOnce();
            platformBoundary.os = 'web';
            expect(await executor.execute('ui.voice_global.setup.system_settings.open', {}, { surface: 'ui' }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'voice_system_settings_unavailable' } });
            expect(openSettings).toHaveBeenCalledOnce();
            const invoke = vi.fn(async () => undefined);
            Object.assign(globalThis, { __TAURI_INTERNALS__: { invoke } });
            const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
            try {
                expect(await executeVoiceConversationAction('ui.voice_global.setup.system_settings.open', {}, { navigate: async () => {} }))
                    .toMatchObject({ status: 'completed' });
                expect(invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url: 'ms-settings:privacy-microphone' });
            } finally { userAgent.mockRestore(); Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__'); }
        } finally {
            platformBoundary.os = 'ios';
            await nativeCredential?.rollback();
            platformBoundary.os = 'web';
            await lifecycle.dispose();
        }
    });
    it('retains the Agent Ask floor before setup microphone permission can prompt', async () => {
        const { lifecycle, serverId, artifacts } = await createHarness(false);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const capture = vi.mocked(navigator.mediaDevices.getUserMedia);
        capture.mockClear();
        const executor = createDefaultActionExecutor();
        try {
            const asked = await executor.execute('ui.voice_global.setup.microphone.permission.request', {}, { surface: 'agent', serverId,
                defaultSessionId: 'session-original', actionRequestId: 'setup-microphone-request',
                actionCaller: { kind: 'session', sessionId: 'session-original', starterDepth: 0, turnDepth: 0 } });
            const request = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
            expect(artifacts.list()).toHaveLength(1);
            expect(JSON.parse(artifacts.readPlainBody(request.artifactId)!)).toMatchObject({ status: 'open',
                actionId: 'ui.voice_global.setup.microphone.permission.request', actionArgs: {} });
            expect(capture).not.toHaveBeenCalled();
            expect(await executor.execute('approval.request.decide', { artifactId: request.artifactId, decision: 'cancel' }, { surface: 'ui', serverId }))
                .toMatchObject({ ok: true });
            expect(JSON.parse(artifacts.readPlainBody(request.artifactId)!)).toMatchObject({ status: 'canceled' });
            expect(capture).not.toHaveBeenCalled();
        } finally { await lifecycle.dispose(); }
    });
    it('retains setup Done dismissal through a refused close and a later approved close', async () => {
        const { lifecycle, serverId, artifacts } = await createHarness(false);
        const { useVoiceSetupBlock } = await import('@/voice/settings/setup/VoiceSetupItem');
        const { SetupBlockGrid } = await import('@/components/ui/setupBlocks/SetupBlockGrid');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { buildHomeHubArtifactIdV1, HomeHubLayoutV1Schema } = await import('@happier-dev/protocol/home');
        const { listHiddenHomeSetupSteps } = await import('@/components/hub/layout/homeHubLayout');
        const { Modal } = await import('@/modal');
        const confirmation = vi.mocked(Modal.confirm);
        const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl, { serverId });
        if (!credentials) throw new Error('Expected the served Home credential');
        function Setup() {
            const item = useVoiceSetupBlock({ layout: 'card' });
            return React.createElement(SetupBlockGrid, { items: item ? [item] : [], testID: 'voice-setup-done' });
        }
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials, children: React.createElement(Setup) }));
        const homeId = buildHomeHubArtifactIdV1('voice-action-account');
        const done = () => screen.findAllByTestId('hub-setup.voice:setup').find(node => node.props.actions)!.props.actions.onDone();
        try {
            await pressVoiceControl(screen, 'hub-setup.voice.action');
            await vi.waitFor(() => expect(screen.findByTestId('hub-setup.voice:setup.close')).not.toBeNull());
            await act(async () => storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                    'ui.voice_global.setup.close': { disabledSurfaces: ['ui'] },
                } }),
            } })));
            await act(async () => { done(); });
            expect(screen.findByTestId('hub-setup.voice:setup.close')).not.toBeNull();
            expect(artifacts.readPlainBody(homeId)).toBeNull();
            await act(async () => storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                    'ui.voice_global.setup.close': { approvalRequiredSurfaces: ['ui'] },
                } }),
            } })));
            const refused = createDeferred<boolean>();
            confirmation.mockClear();
            confirmation.mockImplementationOnce(() => refused.promise);
            await act(async () => { done(); });
            await vi.waitFor(() => expect(confirmation).toHaveBeenCalledTimes(1));
            expect(screen.findByTestId('hub-setup.voice:setup.close')).not.toBeNull();
            expect(artifacts.readPlainBody(homeId)).toBeNull();
            await act(async () => { refused.resolve(false); });
            expect(screen.findByTestId('hub-setup.voice:setup.close')).not.toBeNull();
            expect(artifacts.readPlainBody(homeId)).toBeNull();
            const approved = createDeferred<boolean>();
            confirmation.mockImplementationOnce(() => approved.promise);
            await act(async () => { done(); });
            await vi.waitFor(() => expect(confirmation).toHaveBeenCalledTimes(2));
            expect(screen.findByTestId('hub-setup.voice:setup.close')).not.toBeNull();
            expect(artifacts.readPlainBody(homeId)).toBeNull();
            expect(artifacts.list()).toHaveLength(0);
            await act(async () => { approved.resolve(true); });
            await vi.waitFor(() => {
                const body = artifacts.readPlainBody(homeId);
                expect(body).not.toBeNull();
                expect(listHiddenHomeSetupSteps(HomeHubLayoutV1Schema.parse(JSON.parse(body!)))).toContain('setup:voice');
                expect(screen.findByTestId('hub-setup.voice:setup')).toBeNull();
            });
        } finally {
            await screen.unmount(); await lifecycle.dispose();
        }
    });
    it('retains the Agent Start approval default and an explicit person Ask-first preference', async () => {
        const { lifecycle, serverId, artifacts } = await createHarness(false);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const confirmation = vi.fn(async () => false);
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: confirmation });
        const input = { target: { kind: 'global' }, expectedAttempt: null };
        const person = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId };
        try {
            const asked = await executor.execute('ui.voice_global.start', input, { surface: 'agent', serverId,
                defaultSessionId: 'session-original', defaultSessionMachineId: 'unreachable-origin-machine',
                actionRequestId: 'voice-start-request',
                actionCaller: { kind: 'session', sessionId: 'session-original', starterDepth: 0, turnDepth: 0 } });
            const request = ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null);
            expect(artifacts.list()).toHaveLength(1);
            expect(lifecycle.getSnapshot().status).toBe('disconnected');
            expect(JSON.parse(artifacts.readPlainBody(request.artifactId)!)).toMatchObject({ status: 'open',
                actionId: 'ui.voice_global.start', actionArgs: input });
            expect(await executor.execute('approval.request.decide', { artifactId: request.artifactId, decision: 'cancel' }, person))
                .toMatchObject({ ok: true });
            expect(JSON.parse(artifacts.readPlainBody(request.artifactId)!)).toMatchObject({ status: 'canceled' });
            expect(confirmation).not.toHaveBeenCalled();
            storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                    'ui.voice_global.start': { approvalRequiredSurfaces: ['ui'] },
                } }) } }));
            expect(await executor.execute('ui.voice_global.start', input, person))
                .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect(confirmation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                actionId: 'ui.voice_global.start', input: expect.objectContaining(input),
            }));
            expect(artifacts.list()).toHaveLength(1);
            expect(lifecycle.getSnapshot().status).toBe('disconnected');
        } finally { await lifecycle.dispose(); }
    });
    it('admits a composer hold through Action policy and cancels an early gesture without committing', async () => {
        const { lifecycle, sent } = await createHarness();
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { renderHook } = await import('@/dev/testkit');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true }, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: { ...state.settings.actionsSettingsV1?.actions,
                'ui.voice_global.hold_begin': { disabledSurfaces: ['ui'] } } }) } }));
        const hook = await renderHook(() => useVoiceAttemptControl({ kind: 'global' }));
        try {
            const denied = hook.getCurrent().beginHoldToTalk();
            expect(denied).not.toBeNull();
            expect(await denied!.ready).toBe(false);
            await denied!.cancel();
            await act(async () => storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({}) } })));
            const before = sent().length;
            const early = hook.getCurrent().beginHoldToTalk();
            expect(early).not.toBeNull();
            await early!.cancel();
            expect(await early!.ready).toBe(false);
            expect(sent().slice(before).filter(value => value.type === 'input_audio_buffer.commit')).toEqual([]);
            const allowed = hook.getCurrent().beginHoldToTalk();
            expect(allowed).not.toBeNull();
            expect(await allowed!.ready).toBe(true);
            await allowed!.release();
            await allowed!.release();
            expect(sent().slice(before).filter(value => value.type === 'input_audio_buffer.commit')).toHaveLength(1);
        } finally { await hook.unmount(); await lifecycle.dispose(); }
    });
    it.each(['release', 'cancel', 'confirmation'] as const)('settles a held turn after a declined %s', async (outcome) => {
        const { lifecycle, expectedAttempt, invoke, micTrack, sent } = await createHarness();
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { renderHook } = await import('@/dev/testkit');
        const { Modal } = await import('@/modal');
        const answer = createDeferred<boolean>();
        const confirm = vi.mocked(Modal.confirm);
        const input = { expectedAttempt };
        const action = outcome === 'cancel' ? 'ui.voice_global.hold_cancel' : 'ui.voice_global.hold_release';
        const commits = () => sent().filter(value => value.type === 'input_audio_buffer.commit');
        const setPolicy = (restricted: boolean) => act(async () => storage.setState(state => ({
            settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({
                v: 1, actions: restricted ? { [action]: outcome === 'confirmation'
                    ? { approvalRequiredSurfaces: ['ui'] } : { disabledSurfaces: ['ui'] } } : {},
            }) },
        })));
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
        const hook = await renderHook(() => useVoiceAttemptControl({ kind: 'global' }));
        const begin = async () => {
            const hold = hook.getCurrent().beginHoldToTalk();
            expect(hold).not.toBeNull();
            await act(async () => { expect(await hold!.ready).toBe(true); });
            return hold!;
        };
        try {
            await act(async () => { await invoke('ui.voice_global.set_muted', { ...input, muted: true }); });
            expect(micTrack().enabled).toBe(false);
            const hold = await begin();
            expect(micTrack().enabled).toBe(true);
            await setPolicy(true);
            if (outcome === 'confirmation') confirm.mockImplementationOnce(() => answer.promise);
            await act(async () => {
                const finish = expect(hold[outcome === 'cancel' ? 'cancel' : 'release']()).rejects.toMatchObject({
                    code: outcome === 'confirmation' ? 'approval_canceled' : 'action_disabled',
                });
                try {
                    if (outcome === 'confirmation') {
                        await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
                        expect(micTrack().enabled).toBe(false);
                        expect(commits()).toHaveLength(0);
                    }
                } finally {
                    answer.resolve(false);
                    await finish;
                }
            });
            expect(micTrack().enabled).toBe(false);
            expect(hook.getCurrent().muted).toBe(true);
            expect(commits()).toHaveLength(0);
            await setPolicy(false);
            const next = await begin();
            expect(micTrack().enabled).toBe(true);
            await act(async () => { await next.release(); });
            expect(micTrack().enabled).toBe(false);
            expect(commits()).toHaveLength(1);
        } finally { answer.resolve(false); await hook.unmount(); await lifecycle.dispose(); }
    });
    it('starts from rest for one held turn, and an early release leaves Voice at rest with nothing sent', async () => {
        const { lifecycle, sent } = await createHarness(false);
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { renderHook } = await import('@/dev/testkit');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
        const hook = await renderHook(() => useVoiceAttemptControl({ kind: 'global' }));
        const commits = () => sent().filter(value => value.type === 'input_audio_buffer.commit');
        try {
            expect(hook.getCurrent().canHoldToTalk).toBe(true);
            const early = hook.getCurrent().beginHoldToTalk();
            expect(early).not.toBeNull();
            await act(async () => { await early!.release(); });
            expect(await early!.ready).toBe(false);
            await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false }));
            await vi.waitFor(() => expect(hook.getCurrent().canHoldToTalk).toBe(true));
            const begin = hook.getCurrent().beginHoldToTalk;
            const held = begin();
            expect(held).not.toBeNull();
            let ready = false;
            await act(async () => { ready = await held!.ready; });
            expect(ready).toBe(true);
            // The same gesture stays offered while its own start connects.
            expect(hook.getCurrent().beginHoldToTalk).toBe(begin);
            expect(hook.getCurrent().canHoldToTalk).toBe(true);
            expect(commits()).toEqual([]);
            // The held microphone is open: every surface says so, though the call itself stays muted.
            expect(hook.getCurrent()).toMatchObject({ muted: false, surfaceState: 'listening', statusWord: t('voiceAssistant.listening') });
            await act(async () => { await held!.release(); });
            expect(hook.getCurrent()).toMatchObject({ muted: true, statusWord: t('voicePresence.muted') });
            expect(commits()).toHaveLength(1);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
        } finally { await hook.unmount(); await lifecycle.dispose(); }
    });
    it('settles release during provider activation and admits the next hold before the old wait finishes', async () => {
        const { lifecycle, micTrack, micTracks, sent, activationEntered, releaseActivation, publishReadyAdapter, providerRequests, peers } =
            await createHarness(false, true, true);
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { renderHook } = await import('@/dev/testkit');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
        const hook = await renderHook(() => useVoiceAttemptControl({ kind: 'global' }));
        const commits = () => sent().filter(value => value.type === 'input_audio_buffer.commit');
        const early = hook.getCurrent().beginHoldToTalk();
        let released: Promise<void> | undefined;
        try {
            expect(early).not.toBeNull();
            await act(async () => { await activationEntered; });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connecting', canStop: true });

            let settled = false;
            await act(async () => {
                released = early!.release().then(() => { settled = true; });
                await vi.waitFor(() => {
                    expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
                    expect(settled).toBe(true);
                });
            });
            expect(await early!.ready).toBe(false);
            expect(providerRequests()).toEqual([]);
            expect(micTracks).toEqual([]);
            expect(peers).toEqual([]);

            await act(async () => { await publishReadyAdapter(); });
            const next = hook.getCurrent().beginHoldToTalk();
            expect(next).not.toBeNull();
            await act(async () => { expect(await next!.ready).toBe(true); });
            expect(micTrack().enabled).toBe(true);
            await act(async () => { await next!.release(); });
            await act(async () => { releaseActivation(); });
            expect(peers).toHaveLength(1);
            expect(commits()).toHaveLength(1);
            expect(micTrack().enabled).toBe(false);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
        } finally {
            releaseActivation();
            await released;
            await hook.unmount();
            await lifecycle.dispose();
        }
    });
    it('drives the primary conversation from native hold and toggle events', async () => {
        const secureStorage = (await import('@/dev/testkit/mocks/desktopSecureStorage')).createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', {
            metadata: { currentWindow: { label: 'main' } },
            invoke: async (command: string, args?: Record<string, unknown>) => command.startsWith('desktop_secure_storage_')
                ? secureStorage.invoke(command, args) : null,
        });
        runtimeCleanup.push(async () => { vi.unstubAllGlobals(); });
        const { lifecycle, micTrack, micTracks, sent, serverId } = await createHarness(false);
        const { VoiceKeyboardRuntime } = await import('@/components/voice/attempt/VoiceKeyboardRuntime');
        const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: false } }));
        let accountReady = false;
        function Runtime() {
            accountReady = useMountedActionExecution({ serverId, accountId: 'voice-action-account' }).ready;
            return React.createElement(VoiceKeyboardRuntime);
        }
        const send = (actionIdentifier: string, data = {}) => desktopEvents.get('desktopWindow://action')!({
            payload: { windowLabel: 'main', actionIdentifier, data },
        });
        const hold = (phase: string) => send('desktop.voice.hold', { phase });
        const commits = () => sent().filter(value => value.type === 'input_audio_buffer.commit');
        let screen: RenderScreenResult | undefined;
        try {
            screen = await renderScreen(React.createElement(Runtime));
            await act(async () => { await vi.waitFor(() => {
                expect(desktopEvents.has('desktopWindow://action')).toBe(true);
                expect(accountReady).toBe(true);
            }); });
            await act(async () => { hold('press'); hold('release'); });
            expect(lifecycle.getSnapshot().status).toBe('disconnected');
            expect(micTracks).toHaveLength(0);

            let releasedWhileConnecting = false;
            const stop = lifecycle.subscribe(() => {
                if (!releasedWhileConnecting && lifecycle.getSnapshot().status === 'connecting') {
                    releasedWhileConnecting = true;
                    hold('release');
                }
            });
            try {
                await act(async () => { hold('press'); });
                await vi.waitFor(() => {
                    expect(releasedWhileConnecting).toBe(true);
                    expect(lifecycle.getSnapshot().status).toBe('disconnected');
                });
                expect(micTracks.some(track => track.enabled)).toBe(false);
            } finally { stop(); }

            await act(async () => { hold('press'); });
            await vi.waitFor(() => expect(lifecycle.getSnapshot().status).toBe('connected'));
            await vi.waitFor(() => expect(micTrack().enabled).toBe(true));
            await act(async () => { hold('release'); });
            await vi.waitFor(() => expect(commits()).toHaveLength(1));
            expect(micTrack().enabled).toBe(false);

            await act(async () => {
                send('desktop.voice.toggle');
                await vi.waitFor(() => expect(lifecycle.getSnapshot().status).toBe('disconnected'));
            });
            await act(async () => {
                send('desktop.voice.toggle');
                await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canHoldToTalk: true }));
            });

            // A late key-up must not send after the shell loses focus or Escape cancels the gesture.
            for (const cancel of [
                () => hold('cancel'),
                () => {
                    desktopEvents.get('tauri://focus')!({ payload: null });
                    desktopEvents.get('tauri://blur')!({ payload: null });
                },
                () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
            ]) {
                const beforeCancel = sent().length;
                await act(async () => {
                    hold('press');
                    await vi.waitFor(() => expect(lifecycle.getSnapshot().inputHeld).toBe(true));
                });
                await act(async () => {
                    cancel();
                    await vi.waitFor(() => expect(lifecycle.getSnapshot().inputHeld).toBeFalsy());
                    hold('release');
                });
                expect(sent().slice(beforeCancel).some(event => event.type === 'input_audio_buffer.commit')).toBe(false);
                expect(lifecycle.getSnapshot().status).toBe('connected');
            }

            const sessionId = lifecycle.getSnapshot().sessionId!;
            await act(async () => { await lifecycle.setMuted(sessionId, true); });
            await act(async () => {
                hold('press');
                await vi.waitFor(() => expect(micTrack().enabled).toBe(true));
            });
            const clears = () => sent().filter(event => event.type === 'input_audio_buffer.clear');
            const beforeUnmount = clears().length;
            await act(async () => storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                    'ui.voice_global.hold_cancel': { disabledSurfaces: ['ui'] },
                } }),
            } })));
            await screen.unmount();
            screen = undefined;
            await vi.waitFor(() => expect(clears()).toHaveLength(beforeUnmount + 1));
            expect(micTrack().enabled).toBe(false);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
            expect(commits()).toHaveLength(0);
        } finally {
            await screen?.unmount();
            await lifecycle.dispose();
        }
    });
    it.each(['release', 'cancel', 'approved release'] as const)('settles only the originating keyboard hold after %s with a newer pointer hold', async outcome => {
        const secureStorage = (await import('@/dev/testkit/mocks/desktopSecureStorage')).createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', {
            metadata: { currentWindow: { label: 'main' } },
            invoke: async (command: string, args?: Record<string, unknown>) => command.startsWith('desktop_secure_storage_')
                ? secureStorage.invoke(command, args) : null,
        });
        runtimeCleanup.push(async () => { vi.unstubAllGlobals(); });
        const { lifecycle, invoke, micTrack, sent, serverId, expectedAttempt } = await createHarness();
        const { VoiceKeyboardRuntime } = await import('@/components/voice/attempt/VoiceKeyboardRuntime');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
        const { Modal } = await import('@/modal');
        const confirm = vi.mocked(Modal.confirm);
        const decision = createDeferred<boolean>();
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
        let accountReady = false;
        function Runtime() {
            accountReady = useMountedActionExecution({ serverId, accountId: 'voice-action-account' }).ready;
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return React.createElement(React.Fragment, null, React.createElement(VoiceKeyboardRuntime),
                model && React.createElement(VoiceGlance, { model, presentation: 'companion' }));
        }
        const key = (phase: string) => desktopEvents.get('desktopWindow://action')!({
            payload: { windowLabel: 'main', actionIdentifier: 'desktop.voice.hold', data: { phase } },
        });
        const commits = () => sent().filter(value => value.type === 'input_audio_buffer.commit');
        const screen = await renderScreen(React.createElement(Runtime));
        try {
            await vi.waitFor(() => {
                expect(desktopEvents.has('desktopWindow://action')).toBe(true);
                expect(accountReady).toBe(true);
            });
            await act(async () => { key('press'); });
            await vi.waitFor(() => expect(lifecycle.getSnapshot().inputHeld).toBe(true));
            if (outcome === 'approved release') {
                confirm.mockImplementationOnce(() => decision.promise);
                await act(async () => storage.setState(state => ({ settings: { ...state.settings,
                    actionsSettingsV1: normalizeActionsSettingsV1({
                        v: 1, actions: { 'ui.voice_global.hold_release': { approvalRequiredSurfaces: ['ui'] } },
                    }),
                } })));
                await act(async () => { key('release'); });
                await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
                expect(micTrack().enabled).toBe(false);
            }
            await act(async () => { await invoke('ui.voice_global.set_muted', { expectedAttempt, muted: true }); });
            expect(micTrack().enabled).toBe(false);
            const pointer = screen.findAllByTestId('voice-glance-hold').find(node => typeof node.props.onLongPress === 'function')!;
            const pointerGesture = () => screen.findAllByTestId('voice-glance-hold-gesture')
                .find(node => typeof node.props.onPointerDown === 'function')!.props;
            const contact = {
                currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 20, bottom: 20 }) },
                nativeEvent: { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 },
            };
            await act(async () => {
                pointerGesture().onPointerDown(contact);
                pointer.props.onPressIn();
                pointer.props.onLongPress();
            });
            await vi.waitFor(() => expect(micTrack().enabled).toBe(true));
            await act(async () => {
                if (outcome === 'approved release') decision.resolve(true);
                else key(outcome);
            });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', inputHeld: true });
            expect(micTrack().enabled).toBe(true);
            expect(commits()).toHaveLength(0);

            await act(async () => storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {} }),
            } })));
            await act(async () => { pointerGesture().onPointerUp(contact); });
            await vi.waitFor(() => expect(commits()).toHaveLength(1));
            expect(micTrack().enabled).toBe(false);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
        } finally {
            decision.resolve(false);
            await screen.unmount();
            await lifecycle.dispose();
        }
    });
    it('leaves a replacement Start pending when an ended idle hold is released', async () => {
        const { lifecycle, invoke, micTracks, activationEntered, releaseActivation } = await createHarness(false, true, true);
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { renderHook } = await import('@/dev/testkit');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
        const hook = await renderHook(() => useVoiceAttemptControl({ kind: 'global' }));
        try {
            const hold = hook.getCurrent().beginHoldToTalk();
            expect(hold).not.toBeNull();
            await activationEntered;
            const first = getVoiceSessionAttemptId();
            const ended = await invoke('ui.voice_global.end', { expectedAttempt: first });
            expect(ended).toMatchObject({ status: 'completed' });
            const start = invoke('ui.voice_global.start', { expectedAttempt: null, target: { kind: 'global' }, muted: true });
            try {
                await vi.waitFor(() => expect(lifecycle.getSnapshot().status).toBe('connecting'));
                const replacement = getVoiceSessionAttemptId();
                expect(replacement).not.toBe(first);
                // The old release reaches the live Action while the original activation has yet to exit.
                const released = hold!.release();
                releaseActivation();
                await released;
                expect(await start).toMatchObject({ status: 'completed', voice: { attemptId: replacement, status: 'connected' } });
                expect(await hold!.ready).toBe(false);
                expect(micTracks).toHaveLength(1);
                expect(micTracks[0]!.enabled).toBe(false);
            } finally { releaseActivation(); await start; }
        } finally { releaseActivation(); await hook.unmount(); await lifecycle.dispose(); }
    });
    it('keeps a superseded muted Start from sending the card draft to a connected replacement', async () => {
        const { lifecycle, invoke, sent, serverId, activationEntered, releaseActivation, publishReadyAdapter } =
            await createHarness(false, true, true);
        await presentBoundConversation(lifecycle, serverId);
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        function Card() {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return model ? React.createElement(VoiceGlance, { model, presentation: 'popover' }) : null;
        }
        const screen = await renderScreen(React.createElement(Card));
        const field = () => screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        const text = 'These words were for the first call';
        const typed = () => sent().filter(value => value.type === 'conversation.item.create'
            && JSON.stringify(value).includes('"role":"user"') && JSON.stringify(value).includes('"input_text"'));
        try {
            await act(async () => { field().props.onChangeText(text); });
            await pressVoiceControl(screen, 'new-session-composer-send');
            await activationEntered;
            const first = getVoiceSessionAttemptId();
            expect(await invoke('ui.voice_global.end', { expectedAttempt: first })).toMatchObject({ status: 'completed' });
            // The provider can be ready on the next entry while this caller is still awaiting its loader.
            await publishReadyAdapter();
            expect(await invoke('ui.voice_global.start', { expectedAttempt: null, target: { kind: 'global' }, muted: true }))
                .toMatchObject({ status: 'completed', voice: { status: 'connected' } });
            expect(getVoiceSessionAttemptId()).not.toBe(first);
            releaseActivation();
            await vi.waitFor(() => {
                expect(screen.root.findAll(node => node.props.isSending !== undefined)[0]!.props.isSending).toBe(false);
                expect(typed()).toEqual([]);
                expect(field().props.textSource.getPrompt()).toBe(text);
            });
            await pressVoiceControl(screen, 'new-session-composer-send');
            await vi.waitFor(() => expect(typed()).toHaveLength(1));
            expect(JSON.stringify(typed()[0])).toContain(text);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
        } finally { releaseActivation(); await screen.unmount(); await lifecycle.dispose(); }
    });
    it('does not open a connected replacement microphone from an earlier idle hold', async () => {
        const { lifecycle, invoke, micTracks, activationEntered, releaseActivation, publishReadyAdapter } =
            await createHarness(false, true, true);
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { renderHook } = await import('@/dev/testkit');
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
        const hook = await renderHook(() => useVoiceAttemptControl({ kind: 'global' }));
        try {
            const hold = hook.getCurrent().beginHoldToTalk();
            expect(hold).not.toBeNull();
            await activationEntered;
            const first = getVoiceSessionAttemptId();
            expect(await invoke('ui.voice_global.end', { expectedAttempt: first })).toMatchObject({ status: 'completed' });
            await publishReadyAdapter();
            expect(await invoke('ui.voice_global.start', { expectedAttempt: null, target: { kind: 'global' }, muted: true }))
                .toMatchObject({ status: 'completed', voice: { status: 'connected' } });
            const replacement = getVoiceSessionAttemptId();
            expect(replacement).not.toBe(first);
            releaseActivation();
            expect(await hold!.ready).toBe(false);
            expect(micTracks).toHaveLength(1);
            expect(micTracks[0]!.enabled).toBe(false);
            await hold!.release();
            expect(getVoiceSessionAttemptId()).toBe(replacement);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
        } finally { releaseActivation(); await hook.unmount(); await lifecycle.dispose(); }
    });
    it('types to Voice from its card, starting it from rest with the microphone closed and then in the same call', async () => {
        const { lifecycle, sent, serverId, answerInText } = await createHarness(false);
        await presentBoundConversation(lifecycle, serverId);
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { VoiceAnnouncer } = await import('@/components/voice/surface/VoiceAnnouncer');
        function Card() {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return React.createElement(React.Fragment, null, React.createElement(VoiceAnnouncer),
                model ? React.createElement(VoiceGlance, { model, presentation: 'popover', testID: 'card' }) : null);
        }
        const screen = await renderScreen(React.createElement(Card));
        const field = () => screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        const type = async (words: string) => {
            await act(async () => { field().props.onChangeText(words); });
            await pressVoiceControl(screen, 'new-session-composer-send');
        };
        const typed = () => sent().filter(value => value.type === 'conversation.item.create'
            && JSON.stringify(value).includes('"input_text"')).map(value => JSON.stringify(value));
        try {
            await type('What needs attention?');
            await vi.waitFor(() => expect(typed().at(-1)).toContain('What needs attention?'));
            // Automatic: typed words are answered in text.
            expect(sent().at(-1)).toMatchObject({ type: 'response.create', response: { output_modalities: ['text'] } });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
            await vi.waitFor(() => expect(field().props.textSource.getPrompt()).toBe(''));
            // Showing the transcript is off, as it is for everyone at first; the only answer is still read here.
            expect(storage.getState().settings.voice.ui.activityFeedEnabled).toBe(false);
            const announced = () => screen.root.findAll(node => node.props.statusTestID === 'voice-announcer')[0]!.props.announcement;
            await act(async () => { answerInText('One approval is waiting.'); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('One approval is waiting.'));
            await vi.waitFor(() => expect(announced()).toContain('One approval is waiting.'));
            const attempt = getVoiceSessionAttemptId();
            await type('Open the second failed Run');
            await vi.waitFor(() => expect(typed().at(-1)).toContain('Open the second failed Run'));
            await vi.waitFor(() => expect(field().props.textSource.getPrompt()).toBe(''));
            expect(getVoiceSessionAttemptId()).toBe(attempt);
        } finally { await screen.unmount(); await lifecycle.dispose(); }
    });
    it.each(['orb', 'orb arrow', 'orb options', 'island', 'top_bar'] as const)('opens the Voice card at rest and starts one silent call with the typed words (%s)', async entry => {
        const { lifecycle, sent, serverId, providerRequests } = await createHarness(false);
        await presentBoundConversation(lifecycle, serverId);
        const container = entry.startsWith('orb') ? 'orb' as const : entry as 'island' | 'top_bar';
        storage.setState(state => ({ localSettings: { ...state.localSettings, voicePresenceContainer: container } }));
        const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { VoicePresenceAppShellMount } = await import('@/components/voice/presence/VoicePresenceAppShellMount');
        const { VoiceTopBarPresenceMount } = await import('@/components/voice/presence/VoiceTopBarPresence');
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const screen = await renderScreen(React.createElement(SessionCockpitChromeRegistryProvider, null,
            React.createElement(VoicePresenceAppShellMount), React.createElement(VoiceTopBarPresenceMount)));
        const card = () => screen.findByTestId('voice-glance-popover');
        const field = () => screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function');
        const run = (id: 'ui.voice_global.glance.open' | 'ui.voice_global.glance.close') => act(async () => {
            expect(await createDefaultActionExecutor().execute(id, {}, { surface: 'ui' })).toMatchObject({ ok: true, result: { status: 'completed' } });
        });
        const open = async () => {
            if (container !== 'orb') { await run('ui.voice_global.glance.open'); }
            else {
                const host = screen.findAllByTestId('voice-presence-float-host').find(node => typeof node.props.onLayout === 'function')!;
                await act(async () => { host.props.onLayout({ nativeEvent: { layout: { width: 1024, height: 768 } } }); });
                const orb = screen.root.find(node => node.props.testID === 'voice-orb-body' && typeof node.props.onLongPress === 'function');
                await act(async () => {
                    if (entry === 'orb') orb.props.onLongPress();
                    else if (entry === 'orb arrow') orb.props.onKeyDown({ key: 'ArrowUp' });
                    else orb.props.onAccessibilityAction({ nativeEvent: { actionName: 'options' } });
                });
            }
            await vi.waitFor(() => expect(field()).toBeDefined());
        };
        const typed = () => sent().filter(value => value.type === 'conversation.item.create' && JSON.stringify(value).includes('What needs attention?'));
        const mints = () => providerRequests().filter(path => path.endsWith('/client_secrets')).length;
        try {
            expect(card()).toBeNull();
            // At rest there are no turns to show, so asking for the transcript doesn't open the card.
            const showTurns = (activityFeedEnabled: boolean) => act(async () => { storage.setState(state => ({ settings: { ...state.settings,
                voice: { ...state.settings.voice, ui: { ...state.settings.voice.ui, activityFeedEnabled } } } })); });
            await showTurns(true);
            await act(async () => { await createDefaultActionExecutor().execute('ui.voice_global.transcript.set_visible', { visible: true }, { surface: 'ui' }); });
            expect(card()).toBeNull();
            await showTurns(false);
            await open();
            // Nothing about a running call at rest.
            for (const control of ['mute', 'end', 'cancel-reply', 'interrupt']) {
                expect(screen.findByTestId(`voice-glance-popover-transport-${control}`)).toBeNull();
            }
            await act(async () => { field()!.props.onChangeText('What needs attention?'); });
            await run('ui.voice_global.glance.close');
            await vi.waitFor(() => expect(card()).toBeNull());
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
            expect(mints()).toBe(0);
            await open();
            expect(field()!.props.textSource.getPrompt()).toBe('What needs attention?');
            await pressVoiceControl(screen, 'new-session-composer-send');
            await vi.waitFor(() => expect(typed()).toHaveLength(1));
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
            // The same card follows the call it started.
            await vi.waitFor(() => expect(field()?.props.textSource.getPrompt()).toBe(''));
            expect(mints()).toBe(1);
            expect(typed()).toHaveLength(1);
            expect(screen.findByTestId('voice-glance-popover-transport-end')).not.toBeNull();
            // Putting the ended call away puts its card away too, as before.
            await act(async () => { await lifecycle.stop(lifecycle.getSnapshot().sessionId!); });
            await act(async () => {
                expect(await createDefaultActionExecutor().execute('ui.voice_global.dismiss',
                    { expectedAttempt: getVoiceSessionPresentedAttemptId(), kind: 'ended' }, { surface: 'ui' }))
                    .toMatchObject({ ok: true, result: { status: 'completed' } });
            });
            await vi.waitFor(() => expect(card()).toBeNull());
        } finally { await screen.unmount(); await lifecycle.dispose(); }
    });
    it.each(['orb', 'top_bar'] as const)('keeps the card opened at rest and its words when Voice cannot start (%s)', async container => {
        const { lifecycle, serverId, providerRequests, rejectCredentials } = await createHarness(false);
        await presentBoundConversation(lifecycle, serverId);
        rejectCredentials();
        storage.setState(state => ({ localSettings: { ...state.localSettings, voicePresenceContainer: container } }));
        const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { VoicePresenceAppShellMount } = await import('@/components/voice/presence/VoicePresenceAppShellMount');
        const { VoiceTopBarPresenceMount } = await import('@/components/voice/presence/VoiceTopBarPresence');
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const screen = await renderScreen(React.createElement(SessionCockpitChromeRegistryProvider, null,
            React.createElement(VoicePresenceAppShellMount), React.createElement(VoiceTopBarPresenceMount)));
        const field = () => screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function');
        try {
            await act(async () => { await createDefaultActionExecutor().execute('ui.voice_global.glance.open', {}, { surface: 'ui' }); });
            await vi.waitFor(() => expect(field()).toBeDefined());
            await act(async () => { field()!.props.onChangeText('What needs attention?'); });
            await pressVoiceControl(screen, 'new-session-composer-send');
            await vi.waitFor(() => expect(lifecycle.getSnapshot().errorPresentation).toBeTruthy());
            await vi.waitFor(() => expect(screen.findByTestId('voice-glance-popover-composer-refusal')).not.toBeNull());
            expect(field()!.props.textSource.getPrompt()).toBe('What needs attention?');
            expect(providerRequests().filter(path => path.endsWith('/client_secrets'))).toHaveLength(1);
        } finally { await screen.unmount(); await lifecycle.dispose(); }
    });
    it('keeps typed words and starts once when Voice cannot start for them', async () => {
        const { lifecycle, serverId, providerRequests, rejectCredentials } = await createHarness(false);
        await presentBoundConversation(lifecycle, serverId);
        // A declined start settles without throwing; the attempt itself carries the error.
        rejectCredentials();
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        function Card() {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return model ? React.createElement(VoiceGlance, { model, presentation: 'popover', testID: 'card' }) : null;
        }
        const screen = await renderScreen(React.createElement(Card));
        const field = () => screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        const mints = () => providerRequests().filter(path => path.endsWith('/client_secrets')).length;
        try {
            await act(async () => { field().props.onChangeText('What needs attention?'); });
            // The words may only follow an open call: a start the service declined doesn't answer as one.
            const composer = () => screen.root.findAll(node => node.props.voice?.onStartMuted && node.props.canSendToCall === false)[0]!;
            let opened: unknown;
            await act(async () => { opened = await composer().props.voice.onStartMuted(); });
            expect(lifecycle.getSnapshot().errorPresentation).toBeTruthy();
            expect(opened).toBeNull();
            await pressVoiceControl(screen, 'new-session-composer-send');
            await vi.waitFor(() => expect(screen.root.findAll(node => node.props.isSending !== undefined)[0]!.props.isSending).toBe(false));
            expect(mints()).toBe(1);
            expect(alert).not.toHaveBeenCalled();
            expect(field().props.textSource.getPrompt()).toBe('What needs attention?');
        } finally { await screen.unmount(); await lifecycle.dispose(); }
    });
    it('publishes a tapped unmute Ask through the admitted origin daemon and replays its recorded receipt', async () => {
        const machineId = 'voice-unmute-requester-machine';
        const receive = vi.fn<(payload: SocketRpcRequestPayload) => Promise<unknown>>();
        const { lifecycle, expectedAttempt, serverId, artifacts, homeRequests, micTrack, sessionsByHome } = await createHarness(true, true, false, { machineId, receive });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const { captureActionAccountContext } = await import('./actionAccountContext');
        const { writeApprovalRequestArtifact } = await import('./approvalArtifactWriter');
        const { useApprovalDecisionHandler } = await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');
        const { sync } = await import('@/sync/sync');
        const executor = createDefaultActionExecutor();
        const agent = { surface: 'agent' as const, serverId, defaultSessionId: 'session-original',
            actionRequestId: 'voice-unmute-request',
            actionCaller: { kind: 'session' as const, sessionId: 'session-original', starterDepth: 0, turnDepth: 0 } };
        const account = await captureActionAccountContext(serverId);
        const publications: unknown[] = [];
        const origin = createActionExecutor({
            approvalsGet: async ({ artifactId }) => {
                const artifact = await account.fetchArtifact(artifactId, { fresh: true });
                if (typeof artifact?.body !== 'string') return null;
                const approval = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
                return approval?.family === 'built_in' ? approval.request : null;
            },
            approvalsUpdate: async ({ artifactId, request, expectedStatus }) => await writeApprovalRequestArtifact({
                artifactId, request, expectedStatus,
                read: id => account.fetchArtifact(id, { fresh: true }),
                write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis),
            }),
            sessionSendMessage: async ({ sessionId, localId, message, requestedAction }) => {
                publications.push({ sessionId, localId, message: JSON.parse(message), requestedAction });
                return { status: 'accepted', localId };
            },
        });
        let unmountDecision = async () => {};
        try {
            await sync.refreshMachines({ serverId });
            const serverIdentityId = account.serverIdentityId;
            if (!serverIdentityId) throw new Error('Expected the requester Home identity');
            expect(await executor.execute('ui.voice_global.set_muted', { expectedAttempt, muted: true }, agent))
                .toMatchObject({ ok: true, result: { status: 'completed' } });
            const created = await executor.execute('ui.voice_global.set_muted', { expectedAttempt, muted: false }, agent);
            const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(created.ok ? created.result : null);
            expect(artifacts.list()).toHaveLength(1);
            const artifact = await account.fetchArtifact(artifactId);
            if (!artifact || typeof artifact.body !== 'string') throw new Error('Expected durable Ask');
            const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
            if (parsed?.family !== 'built_in') throw new Error('Expected strict built-in Ask');
            expect(parsed.request).toMatchObject({ status: 'open', actionArgs: { expectedAttempt, muted: false },
                executionOriginV1: { machineId, caller: { kind: 'session', sessionId: 'session-original' } } });
            const sourceSession = storage.getState().sessions['session-original']!;
            const sourceMetadata = sourceSession.metadata;
            if (!sourceMetadata) throw new Error('Expected source Session owner metadata');
            storage.setState(state => ({ sessions: { ...state.sessions, 'session-original': { ...sourceSession,
                metadata: { ...sourceMetadata, machineId: 'voice-unmute-current-session-machine' } } } }));
            sessionsByHome.get('voice')!.replaceSession('session-original');
            receive.mockImplementation(async ({ method, params }) => {
                if (method !== `${machineId}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`) throw new Error('Unexpected origin daemon RPC');
                expect(params).toEqual({ artifactId });
                return await origin.replayApprovedApprovalRequest({ artifactId, callerAuthority: 'present_user',
                    currentAccount: { accountId: account.accountId, serverId, serverIdentityId } });
            });
            expect(micTrack().enabled).toBe(false);
            expect(await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, agent))
                .toMatchObject({ ok: false, errorCode: 'present_user_required' });
            expect(JSON.parse(artifacts.readPlainBody(artifactId)!)).toMatchObject({ status: 'open' });
            const { renderHook } = await import('@/dev/testkit');
            const hook = await renderHook(() => useApprovalDecisionHandler(artifact, parsed.request, 'session-original', serverId));
            unmountDecision = hook.unmount;
            const delivery = { status: 'accepted', localId: `approval-result:${artifactId}` };
            const onExecution = vi.fn();
            expect(await hook.getCurrent()('approve', { onExecution })).toBe(true);
            expect(micTrack().enabled).toBe(true);
            expect(publications, JSON.stringify({ rpcMethods: receive.mock.calls.map(([payload]) => payload.method),
                delivery: onExecution.mock.lastCall?.[1] })).toEqual([{ sessionId: 'session-original', localId: delivery.localId,
                message: expect.objectContaining({ artifactId, status: 'executed' }), requestedAction: { v: 1, kind: 'enqueue' } }]);
            expect(onExecution).toHaveBeenLastCalledWith(expect.objectContaining({ ok: true }), delivery);
            const settled = JSON.parse(artifacts.readPlainBody(artifactId)!);
            expect(approvalArtifactBodyMatchesHeaderV1((await account.fetchArtifact(artifactId, { fresh: true }))!.header ?? {}, JSON.stringify(settled)))
                .toMatchObject({ family: 'built_in', request: { status: 'executed', execution: { ok: true }, delivery } });
            // A repeated decision cannot reapply the effect to this live attempt.
            await executor.execute('ui.voice_global.set_muted', { expectedAttempt, muted: true }, agent);
            onExecution.mockClear();
            expect(await hook.getCurrent()('approve', { onExecution })).toBe(true);
            expect(micTrack().enabled).toBe(false);
            expect(onExecution).toHaveBeenLastCalledWith(expect.objectContaining({ ok: true }), delivery);
            expect(publications).toHaveLength(1);
            expect(receive).toHaveBeenCalledTimes(1);
            const next = await executor.execute('ui.voice_global.set_muted', { expectedAttempt, muted: false },
                { ...agent, actionRequestId: 'voice-unmute-after-end' });
            const { artifactId: nextId } = ActionApprovalRequestCreatedResultSchema.parse(next.ok ? next.result : null);
            expect(artifacts.list()).toHaveLength(2);
            await executor.execute('ui.voice_global.end', { expectedAttempt }, agent);
            expect(JSON.parse(artifacts.readPlainBody(nextId)!)).toMatchObject({ status: 'open' });
            await executor.execute('approval.request.decide', { artifactId: nextId, decision: 'cancel' }, { surface: 'ui', serverId });
            expect(JSON.parse(artifacts.readPlainBody(nextId)!)).toMatchObject({ status: 'canceled' });
            expect(homeRequests.filter(request => request.method === 'POST'
                && (request.path.endsWith('/pending') || request.path.includes('/rpc')))).toEqual([]);
        } finally {
            for (const row of artifacts.list()) {
                if (JSON.parse(artifacts.readPlainBody(row.id)!).status === 'open') {
                    await executor.execute('approval.request.decide', { artifactId: row.id, decision: 'cancel' }, { surface: 'ui', serverId });
                }
            }
            await unmountDecision(); account.dispose(); await lifecycle.dispose();
        }
    });
    it('interrupts actual speaking through the surface handler and ignores an absent control Session', async () => {
        const { lifecycle, speaking, sent, acknowledgeOutputCleared } = await createHarness();
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { renderHook } = await import('@/dev/testkit');
        const hook = await renderHook(() => useVoiceAttemptControl({ kind: 'global' }));
        try {
            expect(lifecycle.getSnapshot().status).toBe('connected');
            const quiescentMode = lifecycle.getSnapshot().mode;
            await act(async () => { speaking(); });
            await vi.waitFor(() => expect(lifecycle.getSnapshot().mode).toBe('speaking'));
            const sentBeforeInterrupt = sent().length;
            const speakingSnapshot = lifecycle.getSnapshot();
            await act(async () => {
                setVoiceSessionLifecycleController(null);
                setVoiceSessionSnapshot({ ...speakingSnapshot, sessionId: null });
            });
            expect(hook.getCurrent().canBargeIn).toBe(false);
            await act(async () => { await hook.getCurrent().onBargeIn(); });
            expect(lifecycle.getSnapshot().mode).toBe('speaking');
            expect(sent().slice(sentBeforeInterrupt)).toEqual([]);
            await act(async () => setVoiceSessionSnapshot(speakingSnapshot));
            expect(hook.getCurrent().canBargeIn).toBe(true);
            await act(async () => { await hook.getCurrent().onBargeIn(); });
            await Promise.resolve();
            expect(lifecycle.getSnapshot().mode).toBe('speaking');
            expect(sent().slice(sentBeforeInterrupt)).toEqual([]);
            await act(async () => setVoiceSessionLifecycleController(lifecycle));
            await act(async () => { await hook.getCurrent().onBargeIn(); });
            await vi.waitFor(() => expect(sent().slice(sentBeforeInterrupt)).toEqual([
                { type: 'response.cancel' }, { type: 'output_audio_buffer.clear' },
            ]));
            expect(lifecycle.getSnapshot().mode).toBe('speaking');
            await act(async () => { acknowledgeOutputCleared(); });
            await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: quiescentMode }));
        } finally {
            setVoiceSessionLifecycleController(lifecycle);
            await hook.unmount();
            await lifecycle.dispose();
        }
    });
    it.each(['ended', 'history', 'recovery', 'companion'] as const)('opens $0 through the real default Action and the mounted workspace', async scenario => {
        const { lifecycle, serverId, providerId, rejectCredentials } = await createHarness();
        const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
        const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
        const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { hrefForDestinationRef, resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { Text } = await import('@/components/ui/text/Text');
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const { createRealAppRouteElement } = await import('@/dev/testkit/render/renderRealAppRoute');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const home = getServerProfileById(serverId);
        if (!home) throw new Error('Hosted Voice destination requires its admitted Home');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl);
        if (!credentials) throw new Error('Hosted Voice destination requires its authenticated Account');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
        let workspace = createWorkspaceState({ id: 'voice-settings-tab', target: { kind: 'settings', params: { pageId: 'voice' } }, pinned: false, preview: false });
        const navigation = createWorkspaceNavigationAdapter({ getState: () => workspace, getCatalog: () => catalog,
            dispatch: action => { workspace = reduceWorkspaceState(workspace, action); }, transport: { commit() {} },
            createId: () => 'voice-opened-tab', onChange() {} });
        const previousFocus = getFocusedSessionAddress();
        if (scenario === 'companion') {
            navigation.openHref(`/session/session-original?serverId=${serverId}`, { mode: 'newTab', reuseExisting: true });
            setFocusedSessionId('session-original', serverId);
        }
        const workspaceAction = createWorkspaceActionAdapter({ getState: () => workspace, navigation,
            readCanvas: () => null, createId: () => 'voice-opened-tab' });
        const unregister = registerMountedWorkspaceAction(async ({ actionId, input }) => workspaceAction(actionId, input));
        const hosted = () => {
            const group = workspace.groups[workspace.focusedGroupId];
            const tab = workspace.tabs[group.activeTabId];
            const href = hrefForDestinationRef(catalog, tab.target) ?? '';
            return React.createElement(DestinationInstanceHost, { tabId: tab.id, ref: tab.target, pathname: href,
                focused: true, visible: true, navigation: { push() {}, replace() {}, back() {} },
                children: React.createElement(Text, { testID: 'voice-action-hosted-destination' }, href) });
        };
        const screen = await renderScreen(await createRealAppRouteElement(hosted, credentials));
        try {
            const accountScope = { serverId, accountId: 'voice-action-account' };
            setVoiceSessionSnapshot(lifecycle.getSnapshot(), { adapterId: providerId, controlSessionId: 'session-original',
                conversationSessionId: 'saved-conversation', conversationSessionAddress: { serverId, sessionId: 'saved-conversation' },
                targetSessionAddress: null, transcriptMode: 'synthetic', updatedAt: 1,
                ...(scenario === 'history' ? { lifetime: 'runtime_attempt' as const } : {}) },
                { accountScope, conversationScope: { kind: 'voice_home' } });
            if (scenario === 'recovery') {
                await lifecycle.stop('session-original');
                rejectCredentials();
                await lifecycle.toggle({ serverId, sessionId: 'session-original' });
                expect(lifecycle.getSnapshot()).toMatchObject({ status: 'error', errorRecoveryAction: 'review_credentials' });
            } else await lifecycle.stop('session-original');
            const expectedAttempt = getVoiceSessionPresentedAttemptId()!;
            useVoiceTargetStore.getState().setLastFocusedSessionAddress({ serverId: 'other-home', sessionId: 'visible-session' });
            const actionId = scenario === 'recovery' ? 'ui.voice_global.recover' as const
                : scenario === 'companion' ? 'ui.voice_global.companion.reveal' as const : 'ui.voice_global.open_conversation' as const;
            const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: accountScope.accountId,
                presentUserConfirmation: { actionId } };
            const result = await createDefaultActionExecutor().execute(actionId, scenario === 'companion' ? {} : { expectedAttempt }, context);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'completed' } });
            await screen.update(await createRealAppRouteElement(hosted, credentials));
            const destination = scenario === 'ended' ? `/session/saved-conversation?serverId=${serverId}`
                : scenario === 'history' ? `/session/saved-conversation?serverId=${serverId}`
                : scenario === 'companion' ? hrefForDestinationRef(catalog, { kind: 'session', params: { serverId, id: 'session-original', mobileSurface: 'companion' } })
                : `${SETTINGS_ROUTES.voiceConversations}?setting=${encodeURIComponent(VOICE_CONVERSATIONS_SETTINGS.settings.provider.anchor)}`;
            // A Session destination loads its own scope before it shows its content.
            await vi.waitFor(() => expect(screen.findByTestId('voice-action-hosted-destination')?.props.children).toBe(destination));
            if (scenario !== 'companion') {
                const stale = await createDefaultActionExecutor().execute(actionId, { expectedAttempt: 'previous-attempt' }, context);
                expect(stale).toMatchObject({ ok: true, result: { status: 'unavailable', code: 'stale_voice_attempt' } });
            }
            expect(hrefForDestinationRef(catalog, workspace.tabs[workspace.groups[workspace.focusedGroupId].activeTabId].target)).toBe(destination);
        } finally {
            if (scenario === 'companion') setFocusedSessionId(previousFocus?.sessionId ?? null, previousFocus?.serverId);
            await screen.unmount(); unregister(); await lifecycle.dispose();
        }
    });
    it('admits safe mute but refuses microphone reopening when the captured Home disables Voice', async () => {
        const { lifecycle, expectedAttempt, serverId, disableVoice } = await createHarness();
        try {
            disableVoice();
            const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId,
                expectedAccountId: 'voice-action-account', presentUserConfirmation: { actionId: 'ui.voice_global.set_muted' as const } };
            expect(await executor.execute('ui.voice_global.set_muted', { expectedAttempt, muted: true }, context))
                .toMatchObject({ ok: true, result: { status: 'completed' } });
            expect(lifecycle.getSnapshot().micMuted).toBe(true);
            expect(await executor.execute('ui.voice_global.set_muted', { expectedAttempt, muted: false }, context))
                .toMatchObject({ ok: false, errorCode: 'voice_unavailable' });
            expect(lifecycle.getSnapshot().micMuted).toBe(true);
        } finally { await lifecycle.dispose(); }
    });
    it.each([
        { lifetime: 'runtime_attempt' as const, target: null, destination: '/session/saved-conversation?serverId=ended-home' },
        { lifetime: 'runtime_attempt' as const, target: { serverId: 'ended-home', sessionId: 'coding-target' }, destination: '/session/coding-target?serverId=ended-home' },
        { lifetime: undefined, target: null, destination: '/session/saved-conversation?serverId=ended-home' },
    ])('opens the captured ended conversation destination $destination after focus changes', async ({ lifetime, target, destination }) => {
        const previousScope = storage.getState().profileScope;
        const accountScope = { serverId: 'ended-home', accountId: 'ended-account' };
        storage.setState({ profileScope: accountScope });
        const { lifecycle, providerId } = await createHarness();
        storage.setState({ profileScope: accountScope });
        try {
            const binding = {
                adapterId: providerId, controlSessionId: 'session-original', conversationSessionId: 'saved-conversation',
                conversationSessionAddress: { serverId: 'ended-home', sessionId: 'saved-conversation' },
                targetSessionAddress: target, lifetime, transcriptMode: 'synthetic' as const, updatedAt: 1,
            };
            setVoiceSessionSnapshot(lifecycle.getSnapshot(), binding, { accountScope, conversationScope: { kind: 'voice_home' } });
            const expectedAttempt = getVoiceSessionAttemptId()!;
            await lifecycle.stop('session-original');
            useVoiceTargetStore.getState().setLastFocusedSessionAddress({ serverId: 'other-home', sessionId: 'visible-session' });
            const destinations: unknown[] = [];
            expect(await executeVoiceConversationAction('ui.voice_global.open_conversation', { expectedAttempt }, {
                navigate: href => { destinations.push(href); },
            })).toMatchObject({ status: 'completed' });
            expect(destinations).toEqual([destination]);
            expect(await executeVoiceConversationAction('ui.voice_global.transcript.set_visible', { visible: true }, {
                navigate: href => { destinations.push(href); },
            })).toMatchObject({ status: 'completed' });
            expect(destinations).toEqual([destination, destination]);
            expect(await executeVoiceConversationAction('ui.voice_global.open_conversation', { expectedAttempt: 'replaced-attempt' }, {
                navigate: href => { destinations.push(href); },
            })).toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
            storage.setState({ profileScope: { ...accountScope, accountId: 'other-account' } });
            expect(await executeVoiceConversationAction('ui.voice_global.open_conversation', { expectedAttempt }, {
                navigate: href => { destinations.push(href); },
            })).toMatchObject({ status: 'unavailable', code: 'voice_conversation_navigation_unavailable' });
            expect(destinations).toHaveLength(2);
        } finally { await lifecycle.dispose(); storage.setState({ profileScope: previousScope }); }
    });
    it.each(['action', 'native'] as const)('starts Talk from a Bot SessionAction at its captured Home and surfaces a running attempt refusal through %s', async surface => {
        const { lifecycle, invoke, serverId } = await createHarness(false);
        // This UI workflow now asks before opening the mic. Supply the human
        // dialog outcome at its boundary, retaining the real approval policy.
        const { Modal } = await import('@/modal');
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const target = createSessionActionTarget({ serverId, session: createSessionListRenderableSessionFixture({
            id: 'bot-talk-session', metadata: { path: '/project', name: 'Ada', bot: { kind: 'bot' } },
        }) });
        try {
            useVoiceTargetStore.getState().setLastFocusedSessionAddress({ serverId: 'other-home', sessionId: 'other-session' });
            await executeSessionAction({ actionId: 'ui.session.talk', target });
            expect((await invoke('ui.voice_global.get', {})).voice).toMatchObject({ status: 'connected',
                target: { kind: 'session', sessionAddress: { serverId, sessionId: 'bot-talk-session' } } });
            if (surface === 'action') {
                await expect(executeSessionAction({ actionId: 'ui.session.talk', target })).rejects.toMatchObject({ code: 'voice_start_unavailable' });
            } else {
                const { ModalProvider } = await import('@/modal');
                const { useSessionRowActionMenu } = await import('@/components/sessions/shell/row/actionMenu/useSessionRowActionMenu');
                const { createRoot } = await import('react-dom/client');
                const container = document.createElement('div');
                document.body.append(container);
                const root = createRoot(container);
                let menu: ReturnType<typeof useSessionRowActionMenu> | null = null;
                function MenuCapture() {
                    menu = useSessionRowActionMenu({ target, sessionName: 'Bot', hideInactiveSessions: false,
                        iconColor: '#000', activeTags: [], knownTags: [], tagsEnabled: false, touchPrimaryPointer: true,
                        setContextMenuOpen() {}, openTagsMenuFromContext() {} });
                    return null;
                }
                const readMenu = () => {
                    if (!menu) throw new Error('Session menu did not mount');
                    return menu;
                };
                try {
                    await React.act(async () => { root.render(React.createElement(ModalProvider, null, React.createElement(MenuCapture))); });
                    expect(readMenu().moreMenuItems.find(item => item.id === 'ui.session.talk')?.title).toContain('Ada');
                    await React.act(async () => { readMenu().handleContextMenuSelect('ui.session.talk'); });
                    // The real web OS renderer owns the modal's portal and message.
                    await vi.waitFor(() => expect(document.body.textContent).toContain('voice_start_unavailable'));
                } finally { await React.act(async () => { root.unmount(); }); container.remove(); }
            }
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', sessionId: 'bot-talk-session' });
        } finally { await lifecycle.dispose(); }
    });
});

describe('Action projection of the generated OpenAI applied-selection producer', () => {
    it('projects the applied voice and retires it on End', async () => {
        const { lifecycle, expectedAttempt, invoke, providerId, serverId } = await createHarness();
        try {
            const current = await invoke('ui.voice_global.get', {});
            const inUseVoice = current.voice.inUseVoice;
            expect(inUseVoice).toMatchObject({ providerContributionId: providerId, settingFieldPath: 'voice',
                value: OPENAI_REALTIME_DEFAULT_SETTINGS.voice, displayName: expect.any(String) });
            expect(VoiceConversationActionOutputSchemas['ui.voice_global.get'].safeParse(current).success).toBe(true);
            // Changing the next-attempt preference cannot rewrite the already
            // accepted selection published by the real provider preparation.
            const settingsBeforePreference = storage.getState().settings;
            const config = readVoiceProviderSettingsConfig(settingsBeforePreference.voice, providerId);
            if (!config) throw new Error('Missing saved OpenAI settings');
            const nextVoice = writeVoiceProviderSettingsConfig(settingsBeforePreference.voice, providerId,
                { ...config, voice: 'coral' });
            storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice: nextVoice }, settingsBeforePreference));
            expect(storage.getState().settings.voiceSettingsV1.credentialBindings).toEqual(settingsBeforePreference.voiceSettingsV1.credentialBindings);
            expect((await invoke('ui.voice_global.get', {})).voice).toHaveProperty('inUseVoice', inUseVoice);
            useVoiceTargetStore.getState().setLastFocusedSessionAddress({ serverId: 'other-home', sessionId: 'other-session' });
            expect((await invoke('ui.voice_global.get', {})).voice).toHaveProperty('inUseVoice', inUseVoice);
            await invoke('ui.voice_global.end', { expectedAttempt });
            expect((await invoke('ui.voice_global.get', {})).voice).toHaveProperty('inUseVoice', null);
            await lifecycle.toggle({ serverId, sessionId: 'other-session' });
            expect((await invoke('ui.voice_global.get', {})).voice.inUseVoice).toMatchObject({
                providerContributionId: providerId, settingFieldPath: 'voice', value: 'coral', displayName: expect.any(String),
            });
        } finally { await lifecycle.dispose(); }
    });
});

describe('generated OpenAI conversation Action admission and turn controls', () => {
    it('starts explicit global/session and default intents through the existing idle-target policy', async () => {
        const { lifecycle, invoke, serverId, explicitServerId, focusedServerId, competingServerId, holdFeatureResponse,
            providerRequests, homeRequests, peers, micTracks } = await createHarness(false, true, false, undefined, 'session');
        const previousFocus = getFocusedSessionAddress();
        // This fixture omits unrelated host ports: any accidental non-Voice dispatch fails loudly.
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            voiceConversationAction: async ({ actionId, input }) => actionId === 'ui.voice_global.conversations.list'
                ? (await import('@/voice/history/voiceHistoryActions')).executeVoiceConversationHistoryListAction(input, () => true)
                : executeVoiceConversationAction(actionId, input, { navigate() {} }),
        }));
        const actionContext = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        try {
            const homeRequestOffset = homeRequests.length;
            expect((await invoke('ui.voice_global.get', {})).voice.status).toBe('disconnected');
            expect(providerRequests()).toEqual([]);
            expect(peers).toHaveLength(0);
            useVoiceTargetStore.getState().setLastFocusedSessionAddress({ serverId: focusedServerId, sessionId: 'default-session' });
            for (const [target, expectedTarget] of [
                [{ kind: 'session', sessionAddress: { serverId: explicitServerId, sessionId: 'explicit-session' } }, { kind: 'session', sessionAddress: { serverId: explicitServerId, sessionId: 'explicit-session' } }],
                [{ kind: 'default' }, { kind: 'session', sessionAddress: { serverId: focusedServerId, sessionId: 'default-session' } }],
                [{ kind: 'global' }, { kind: 'global' }],
            ] as const) {
                // Each vector starts from an actual focused surface. Explicit
                // Start legitimately updates last-focused at the binding owner.
                setFocusedSessionId('default-session', focusedServerId);
                const providerRequestOffset = providerRequests().length;
                const peerOffset = peers.length;
                const trackOffset = micTracks.length;
                const startResult = await executor.execute('ui.voice_global.start', { target, expectedAttempt: null }, actionContext);
                expect(startResult.ok, JSON.stringify(startResult)).toBe(true);
                if (!startResult.ok) throw new Error(startResult.errorCode);
                const started = VoiceConversationActionOutputSchemas['ui.voice_global.start'].parse(startResult.result);
                expect(started.status, JSON.stringify(started)).toBe('completed');
                expect(started.voice).toMatchObject({ status: 'connected', canStop: true, target: expectedTarget });
                const currentToken = started.voice.attemptId!;
                expect((await invoke('ui.voice_global.start', { target, expectedAttempt: null })).status).toBe('unavailable');
                const endResult = await executor.execute('ui.voice_global.end', { expectedAttempt: currentToken }, actionContext);
                expect(endResult.ok).toBe(true);
                if (!endResult.ok) throw new Error(endResult.errorCode);
                expect(VoiceConversationActionOutputSchemas['ui.voice_global.end'].parse(endResult.result))
                    .toMatchObject({ status: 'completed', voice: { status: 'disconnected', canDismissEnded: true } });
                expect(providerRequests().slice(providerRequestOffset)).toEqual([
                    '/v1/realtime/client_secrets', '/v1/realtime/calls',
                ]);
                expect(peers.slice(peerOffset).map(peer => peer.connectionState)).toEqual(['closed']);
                expect(micTracks.slice(trackOffset).map(track => track.readyState)).toEqual(['ended']);
                // The default intent otherwise restarts the presented ended attempt.
                expect((await invoke('ui.voice_global.dismiss', { expectedAttempt: currentToken, kind: 'ended' })).status).toBe('completed');
            }
            expect(homeRequests.slice(homeRequestOffset).filter(request => request.path.startsWith('/v1/voice/'))).toEqual([]);
            const hold = holdFeatureResponse();
            const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
            let settled = false;
            const pendingStart = createDefaultActionExecutor().execute('ui.voice_global.start', {
                target: { kind: 'global' }, expectedAttempt: null,
            }, { ...actionContext, serverId, expectedAccountId: 'voice-action-account',
                presentUserConfirmation: { actionId: 'ui.voice_global.start' } }).finally(() => { settled = true; });
            try {
                // Readiness is held at the actual Home HTTP boundary, not in a
                // side-effectful replacement of the caller's currentness guard.
                await hold.entered;
                expect(settled).toBe(false);
                await lifecycle.toggle({ serverId: competingServerId, sessionId: 'competing-session' });
                expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', sessionId: 'competing-session' });
                const acceptedAttempt = getVoiceSessionAttemptId();
                expect(acceptedAttempt).not.toBeNull();
                expect(settled).toBe(false);
                hold.release();
                const racedStart = await pendingStart;
                expect(racedStart).toMatchObject({ ok: true, result: { status: 'unavailable', code: 'voice_start_unavailable' } });
                expect(getVoiceSessionAttemptId()).toBe(acceptedAttempt);
                expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', sessionId: 'competing-session', canStop: true });
                expect(lifecycle.getAttemptTargetSessionAddress()).toEqual({ serverId: competingServerId, sessionId: 'competing-session' });
            } finally { hold.release(); await pendingStart; }
        } finally {
            await lifecycle.dispose();
            setFocusedSessionId(previousFocus?.sessionId ?? null, previousFocus?.serverId);
        }
    });
    it('reads and settles the actual attempt after navigation changes, with Mute separate from End', async () => {
        const { lifecycle, expectedAttempt, invoke, speaking, serverId, sent, micTrack, acknowledgeOutputCleared } = await createHarness();
        try {
            const quiescentMode = lifecycle.getSnapshot().mode;
            useVoiceTargetStore.getState().setLastFocusedSessionAddress({ serverId: 'other-home', sessionId: 'other-session' });
            const read = await invoke('ui.voice_global.get', {});
            expect(read.voice).toMatchObject({ attemptId: expectedAttempt, sessionId: 'session-original', canStop: true });
            expect(read.voice.target).toEqual({ kind: 'session', sessionAddress: { serverId, sessionId: 'session-original' } });
            expect((await invoke('ui.voice_global.set_muted', { expectedAttempt, muted: true })).status).toBe('completed');
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
            expect(micTrack().enabled).toBe(false);
            expect(await invoke('ui.voice_global.set_muted', { expectedAttempt: 'previous-attempt', muted: false }))
                .toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
            expect(lifecycle.getSnapshot().micMuted).toBe(true);
            expect((await invoke('ui.voice_global.set_muted', { expectedAttempt, muted: false })).status).toBe('completed');
            expect(lifecycle.getSnapshot().status).toBe('connected');
            expect((await invoke('ui.voice_global.get', {})).voice.muted).toBe(false);
            expect(micTrack().enabled).toBe(true);
            const sentBeforeCommit = sent().length;
            expect((await invoke('ui.voice_global.turn_control', { expectedAttempt, control: 'commit_input' })).status).toBe('completed');
            expect(sent().slice(sentBeforeCommit)).toEqual([{ type: 'input_audio_buffer.commit' }, { type: 'response.create' }]);
            expect(lifecycle.getSnapshot().status).toBe('connected');
            // The commit requests generation; only the genuine provider output
            // edge admits cancelling that generated response.
            speaking();
            await vi.waitFor(() => expect(lifecycle.getSnapshot().mode).toBe('speaking'));
            const sentBeforeCancel = sent().length;
            expect((await invoke('ui.voice_global.turn_control', { expectedAttempt, control: 'cancel' })).status).toBe('completed');
            expect(sent().slice(sentBeforeCancel)).toEqual([{ type: 'response.cancel' }, { type: 'output_audio_buffer.clear' }]);
            acknowledgeOutputCleared();
            await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: quiescentMode }));
            expect(micTrack().enabled).toBe(true);
            speaking();
            await vi.waitFor(() => expect(lifecycle.getSnapshot().mode).toBe('speaking'));
            const sentBeforeInterrupt = sent().length;
            expect((await invoke('ui.voice_global.turn_control', { expectedAttempt, control: 'interrupt' })).status).toBe('completed');
            expect(sent().slice(sentBeforeInterrupt)).toEqual([{ type: 'response.cancel' }, { type: 'output_audio_buffer.clear' }]);
            expect(lifecycle.getSnapshot().mode).toBe('speaking');
            acknowledgeOutputCleared();
            await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: quiescentMode }));
            expect((await invoke('ui.voice_global.end', { expectedAttempt })).status).toBe('completed');
            expect(lifecycle.getSnapshot().status).toBe('disconnected');
            const ended = await invoke('ui.voice_global.get', {});
            expect(ended.voice).toMatchObject({ attemptId: expectedAttempt, canDismissEnded: true });
            expect((await invoke('ui.voice_global.dismiss', { expectedAttempt, kind: 'ended' })).status).toBe('completed');
            expect((await invoke('ui.voice_global.get', {})).voice.canDismissEnded).toBe(false);
        } finally { await lifecycle.dispose(); }
    });

    it('arms the next needs-you notification for a resumable Run whose previous turn ended', async () => {
        const runId = 'resumable-run';
        const sessionId = 'session-original';
        const source = { kind: 'execution_run', sessionId, runId } as const;
        const receiver = { kind: 'account' } as const;
        const follow = resolveSessionFollowActionRequest('follow.get', { receiver, source });
        const writes: unknown[] = [];
        const { lifecycle, serverId } = await createHarness(true, true, false, {
            machineId: 'resumable-run-machine',
            async receive({ method }) {
                expect(method).toBe(`${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`);
                return { run: { runId, callId: 'call', sidechainId: 'side', intent: 'delegate', status: 'succeeded',
                    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
                    retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1 } };
            },
        }, undefined, ({ method, url, body }) => {
            if (url.pathname === '/v2/account/session-delivery-mutes') return Response.json({ scopes: [] });
            if (url.pathname === '/v1/push-tokens') {
                return Response.json({ tokens: [{ id: 'phone', token: 'test-token', createdAt: 1, updatedAt: 1 }] });
            }
            if (url.pathname + url.search !== follow.path) return undefined;
            if (method === 'GET') return Response.json({ follow: null });
            if (method !== 'PUT') return undefined;
            writes.push(body);
            return Response.json({ changed: true, follow: { source, following: false, persistent: false,
                policy: { preset: 'quiet' }, ...readRecord(body) } });
        });
        try {
            const deps = { navigate() {}, run: { scope: { serverId, accountId: 'voice-action-account' }, sessionId } };
            const watch = (afterCall: 'finished' | 'needs_you') => executeVoiceConversationAction(
                'ui.voice_global.watch.start', { target: { kind: 'run', runId, afterCall } }, deps,
            );
            expect(await watch('finished')).toMatchObject({ status: 'completed', notification: 'already_finished' });
            expect(writes).toEqual([]);
            expect(await watch('needs_you')).toMatchObject({ status: 'completed', notification: 'armed' });
            expect(writes).toEqual([{ once: [{ kind: 'first_needs_you' }] }]);
        } finally { await lifecycle.dispose(); }
    });

    it('refuses dispatch when the invoking Account retired during preparation', async () => {
        const { lifecycle, expectedAttempt } = await createHarness();
        try {
            expect(await executeVoiceConversationAction('ui.voice_global.end', { expectedAttempt }, { navigate() {}, isCurrent: () => false }))
                .toMatchObject({ status: 'unavailable', code: 'voice_action_account_changed' });
            expect(lifecycle.getSnapshot().status).toBe('connected');
        } finally { await lifecycle.dispose(); }
    });

    it('rejects a stale token after a replacement reuses the same session', async () => {
        const { lifecycle, expectedAttempt, invoke, serverId, micTrack } = await createHarness();
        try {
            await lifecycle.stop('session-original');
            await lifecycle.toggle({ serverId, sessionId: 'session-original' });
            expect(getVoiceSessionAttemptId()).not.toBe(expectedAttempt);
            const replacementTrack = micTrack();
            expect(replacementTrack.readyState).toBe('live');
            expect(await invoke('ui.voice_global.end', { expectedAttempt })).toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
            expect(await invoke('ui.voice_global.set_muted', { expectedAttempt, muted: true })).toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
            expect(lifecycle.getSnapshot().status).toBe('connected');
            expect((await invoke('ui.voice_global.get', {})).voice.muted).toBe(false);
            expect(micTrack()).toBe(replacementTrack);
            expect(micTrack().enabled).toBe(true);
        } finally { await lifecycle.dispose(); }
    });

    it('retries the failed attempt at its captured target and acknowledges failure without a clean End', async () => {
        const { lifecycle, invoke, fail, serverId } = await createHarness();
        try {
            const activeVoice = (await invoke('ui.voice_global.get', {})).voice;
            expect(activeVoice.attemptId).toEqual(expect.any(String));
            fail();
            await vi.waitFor(() => expect(lifecycle.getSnapshot().errorRecoveryAction).toBe('retry'));
            useVoiceTargetStore.getState().setLastFocusedSessionAddress({ serverId: 'other-home', sessionId: 'other-session' });
            const failedVoice = (await invoke('ui.voice_global.get', {})).voice;
            expect(failedVoice).toMatchObject({ attemptId: activeVoice.attemptId, canDismissFailedAttempt: true,
                presentation: { surfaceState: 'error', failureKind: 'provider_error', failureMessage: expect.any(String),
                    recovery: { action: 'retry', label: expect.any(String), icon: 'arrow-clockwise' } } });
            const retry = await invoke('ui.voice_global.recover', { expectedAttempt: failedVoice.attemptId });
            expect(retry).toMatchObject({ status: 'completed', voice: { attemptId: expect.any(String), status: 'connected',
                target: { kind: 'session', sessionAddress: { serverId, sessionId: 'session-original' } } } });
            expect(retry.voice.attemptId).not.toBe(failedVoice.attemptId);
            fail();
            await vi.waitFor(() => expect(lifecycle.getSnapshot().errorRecoveryAction).toBe('retry'));
            const failedRetry = (await invoke('ui.voice_global.get', {})).voice;
            expect(failedRetry).toMatchObject({ attemptId: retry.voice.attemptId, canDismissFailedAttempt: true });
            await expect(invoke('ui.voice_global.recover', { expectedAttempt: failedVoice.attemptId }))
                .resolves.toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
            await expect(invoke('ui.voice_global.dismiss', { expectedAttempt: failedVoice.attemptId, kind: 'failed' }))
                .resolves.toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
            expect((await invoke('ui.voice_global.dismiss', { expectedAttempt: failedRetry.attemptId, kind: 'failed' })).status).toBe('completed');
            expect((await invoke('ui.voice_global.get', {})).voice).toMatchObject({ canDismissFailedAttempt: false, canDismissEnded: false });
        } finally { await lifecycle.dispose(); }
    });
});
