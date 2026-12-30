import type { VoiceAdapterController } from '@/voice/session/types';
import type { createVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleController';
import type { serveAccountHomes } from './actionHomesHttpHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { expect, vi } from 'vitest';
import type { ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';

type ElevenLabsVoiceRuntimeScope = Readonly<{
    adapter: VoiceAdapterController;
    lifecycle: ReturnType<typeof createVoiceSessionLifecycleController>;
    home: Awaited<ReturnType<typeof serveAccountHomes>>;
    providerId: string;
}>;

const ELEVENLABS_QA_AGENT_ID = 'qa-elevenlabs-agent';
const ELEVENLABS_QA_SECRET_ID = 'qa-elevenlabs-secret';
const ELEVENLABS_QA_API_KEY = 'qa-elevenlabs-api-key';
const ELEVENLABS_API_ORIGIN = 'https://api.elevenlabs.io';

/** The ElevenLabs HTTP API is the external provider; answer only its edge. `null` leaves any other origin to the caller. */
export async function answerElevenLabsProviderApi(input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== ELEVENLABS_API_ORIGIN) return null;
    expect(new Headers(init?.headers).get('xi-api-key')).toBe(ELEVENLABS_QA_API_KEY);
    if (url.pathname === `/v1/convai/agents/${ELEVENLABS_QA_AGENT_ID}`) {
        const { ELEVENLABS_AGENT_CLIENT_EVENTS } = await import('../../../../../../packages/plugins/elevenlabs/src/ui/voice/operations');
        return Response.json({
            agent_id: ELEVENLABS_QA_AGENT_ID,
            tags: ['happier_voice_config_v2'],
            conversation_config: { conversation: { client_events: ELEVENLABS_AGENT_CLIENT_EVENTS } },
            platform_settings: {
                auth: { enable_auth: true },
                overrides: { conversation_config_override: {
                    agent: { first_message: true, language: true, prompt: { prompt: true } },
                    conversation: { text_only: true },
                    tts: { voice_id: true },
                } },
            },
        });
    }
    expect(url.searchParams.get('agent_id')).toBe(ELEVENLABS_QA_AGENT_ID);
    if (url.pathname === '/v1/convai/conversation/token') return Response.json({ token: 'qa-conversation-token' });
    if (url.pathname === '/v1/convai/conversation/get-signed-url') {
        return Response.json({ signed_url: 'wss://api.elevenlabs.io/v1/convai/conversation' });
    }
    throw new Error(`Unexpected ElevenLabs operation: ${url.pathname}`);
}

/**
 * Retained Account Settings selecting the saved ElevenLabs API key and agent id
 * after the person acknowledged processing by the selected provider.
 */
export async function createElevenLabsByoSettings(input: Readonly<{
    hydrated: import('@/sync/domains/settings/settings').Settings; settingsVersion: number;
}>) {
    const [{ BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES }, { ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS },
        { applySettings }, { voiceSettingsParse, writeVoiceProviderSettingsConfig },
        { normalizeVoiceSettingsLocalDelta }, { saveAndUseAccountVoiceCredential }] = await Promise.all([
        import('@/voice/registry/generatedBundledVoiceRuntimeEntries'),
        import('../../../../../../packages/plugins/elevenlabs/src/protocol/voice/index'),
        import('@/sync/domains/settings/settings'),
        import('@/sync/domains/settings/voiceSettings'),
        import('@/sync/domains/settings/voiceSettingsPersistence'),
        import('@/voice/credentials/accountVoiceCredential'),
    ]);
    const entry = BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES.find(value => value.pluginId === 'happier.voice.elevenlabs');
    const credentialSlot = entry?.declaration.credentials?.slot;
    if (!entry || !credentialSlot) throw new Error('Missing generated ElevenLabs credential contribution');
    const { hydrated } = input;
    const voice = voiceSettingsParse({
        ...writeVoiceProviderSettingsConfig(hydrated.voice, entry.providerId, {
            ...ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS, billingMode: 'byo', agentId: ELEVENLABS_QA_AGENT_ID,
        }),
        providerId: entry.providerId,
    });
    const byoSettings = applySettings(hydrated, normalizeVoiceSettingsLocalDelta({ voice: acceptHostedVoiceProcessing(voice) }, hydrated));
    // The Account stores that one saved key; a later fixture over the same persisted Account keeps it rather than saving it again.
    if (byoSettings.secrets.some(secret => secret.id === ELEVENLABS_QA_SECRET_ID)) return byoSettings;
    return saveAndUseAccountVoiceCredential({
        settings: byoSettings,
        contribution: { pluginId: entry.pluginId, localId: entry.declaration.id },
        credentialSlotId: credentialSlot.id, currentDeclaration: entry.declaration,
        expectedSettingsVersion: input.settingsVersion, value: ELEVENLABS_QA_API_KEY,
        generateId: () => ELEVENLABS_QA_SECRET_ID, now: 1, expectedSecretId: null, expectedSecretUpdatedAt: null,
    }).settings;
}

/** The Home's stored form of those Settings. */
export async function createElevenLabsByoServerSettings(input: Readonly<{
    serverId: string; accountId: string; hydrated: import('@/sync/domains/settings/settings').Settings; settingsVersion: number;
}>) {
    const [{ normalizeVoiceSettingsServerDelta }, { normalizeAccountSettingsForServerStorage },
        { resolveDeviceLocalSettingsSecretsKey }] = await Promise.all([
        import('@/sync/domains/settings/voiceSettingsPersistence'),
        import('@/sync/domains/settings/accountSettingsNormalization'),
        import('@/auth/storage/deviceLocalSecretKey'),
    ]);
    const settingsSecretsKey = await resolveDeviceLocalSettingsSecretsKey({ serverId: input.serverId, accountId: input.accountId });
    if (!settingsSecretsKey) throw new Error('ElevenLabs fixture could not initialize device-local secret custody');
    return normalizeAccountSettingsForServerStorage({
        raw: await createElevenLabsByoSettings(input), mode: 'plain', settingsSecretsKey, normalizeServerRaw: normalizeVoiceSettingsServerDelta,
    }).value;
}

/**
 * The existing generated ElevenLabs recipe, on the supported bring-your-own
 * path: a saved API key in the Account Settings, an agent id, and the host's
 * mediated Account operations reaching the ElevenLabs HTTP API. Callers install
 * the genuine native, Socket and vendor SDK boundaries before entering this
 * scope; this module has no mock-registration or native-platform side effects.
 */
export async function withGeneratedElevenLabsVoiceRuntime(
    exercise: (scope: ElevenLabsVoiceRuntimeScope) => Promise<void>,
    options: Readonly<{
        canApproveRequests?: boolean;
        actionsSettings?: ActionsSettingsV1;
        route?: Parameters<typeof serveAccountHomes>[0]['route'];
        onTranscriptPage?: () => void;
    }> = {},
): Promise<void> {
    const { storage } = await import('@/sync/domains/state/storage');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { PendingLocalIdSchema } = await import('@happier-dev/protocol/sessions/pending/pendingLocalId');
    const { PendingRequestedActionV1Schema } = await import('@happier-dev/protocol/sessions/pending/pendingRequestedActionV1');
    const { SessionStoredMessageContentSchema } = await import('@happier-dev/protocol/sessions/messages/sessionStoredMessageContent');
    const { SessionMessageRoleSchema } = await import('@happier-dev/protocol/sessions/messages/sessionMessageRole');
    const { serveAccountHomes: serveHomes } = await import('./actionHomesHttpHarness');
    const { createSessionMetadataHttpBoundary } = await import('./sessionMetadataHttpBoundary');
    const { createSessionReadBatchHttpBoundary } = await import('./sessionReadBatchHttpBoundary');
    const { createConnectedPurposeCatalogHttpBoundary } = await import('./connectedAccountCatalogBoundary');
    const { answerVoiceRealtimePreparationHttpRequest } = await import('./voiceRealtimePreparationHttpBoundary');
    const { BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES } = await import('@/voice/registry/generatedBundledVoiceRuntimeEntries');
    const { ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS } = await import('../../../../../../packages/plugins/elevenlabs/src/protocol/voice/index');
    const { createBuiltinVoiceAdapterAssembly } = await import('@/dev/testkit/harness/builtinVoiceAdapters');
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const { getVoiceAdapterRegistry, registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    const { buildVoiceTranscriptHistorySessionMetadata, VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } = await import('@/voice/persistence/voiceTranscriptHistorySession');
    const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { getVoiceSessionLifecycleController, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const previousStorage = storage.getState();
    const previousBindings = voiceSessionBindingStore.getState();
    const previousAdapters = getVoiceAdapterRegistry().list();
    const previousLifecycle = getVoiceSessionLifecycleController();
    const entry = BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES.find(value => value.pluginId === 'happier.voice.elevenlabs');
    if (!entry) throw new Error('Missing generated ElevenLabs contribution');
    const metadata = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
    const transcriptAcknowledgements = new Map<string, { id: string; seq: number; localId: string; createdAt: number; content: unknown }>();
    // A saved API key binds no connected Account; the Home still serves its empty purpose catalog.
    const purposes = createConnectedPurposeCatalogHttpBoundary();
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    const home = await serveHomes({
        homes: [{ key: 'qa', serverUrl: 'https://voice-qa-realtime.example.test', accountId: 'qa-account',
            currentAccount: true,
            settings: { ...(options.actionsSettings ? { actionsSettingsV1: options.actionsSettings } : {}),
                voice: { ...previousStorage.settings.voice, providerId: entry.providerId,
                ...(options.canApproveRequests === undefined ? {} : { canApproveRequests: options.canApproveRequests }),
                providers: { [entry.providerId]: { schemaVersion: 1, config: ELEVENLABS_VOICE_PROVIDER_DEFAULT_SETTINGS } } } } }],
        route: createSessionReadBatchHttpBoundary(async request => {
            const overridden = await options.route?.(request);
            if (overridden) return overridden;
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features);
            const purposeResponse = await purposes.handle(request.url, { method: request.method, headers: request.headers,
                body: request.body === undefined ? undefined : JSON.stringify(request.body) });
            if (purposeResponse) return purposeResponse;
            const preparation = answerVoiceRealtimePreparationHttpRequest(request.url, storage.getState().settings);
            if (preparation) return preparation;
            if (request.path === '/v1/sessions' && request.method === 'POST') {
                return metadata.createSessionFromPost('qa-history', { method: request.method, body: JSON.stringify(request.body) });
            }
            if (request.method === 'POST' && /\/pending$/.test(request.path)) {
                const body = request.body;
                if (!body || typeof body !== 'object' || !('localId' in body) || !('requestedAction' in body)
                    || !('content' in body) || !('deliveryMode' in body) || body.deliveryMode !== 'external_handoff') {
                    throw new Error('Expected canonical external-handoff pending input');
                }
                // The ordinary Session POST body is route-owned, not a published
                // aggregate schema. Validate its published fields at this HTTP leaf.
                const localId = PendingLocalIdSchema.parse(body.localId);
                const requestedAction = PendingRequestedActionV1Schema.parse(body.requestedAction);
                SessionStoredMessageContentSchema.parse(body.content);
                return Response.json({ requestedAction, pending: { localId, deliveryStatus: { status: 'external_handoff' } } });
            }
            if (request.method === 'POST' && /\/delivery\/handled$/.test(request.path)) return Response.json({});
            if (request.method === 'POST' && /\/messages$/.test(request.path)) {
                const body = request.body;
                if (!body || typeof body !== 'object' || !('localId' in body) || typeof body.localId !== 'string'
                    || !('content' in body) || !('messageRole' in body)) {
                    throw new Error('Expected canonical transcript message write');
                }
                SessionStoredMessageContentSchema.parse(body.content);
                SessionMessageRoleSchema.parse(body.messageRole);
                const existing = transcriptAcknowledgements.get(body.localId);
                const message = existing ?? { id: `qa-transcript-${transcriptAcknowledgements.size + 1}`,
                    seq: transcriptAcknowledgements.size + 1, localId: body.localId, createdAt: Date.now(), content: body.content };
                transcriptAcknowledgements.set(body.localId, message);
                return Response.json({ didWrite: !existing, didUpdate: !!existing, message });
            }
            if (/\/messages$/.test(request.path)) {
                options.onTranscriptPage?.();
                return Response.json({ messages: [...transcriptAcknowledgements.values()], hasMore: false });
            }
            const init = { method: request.method, headers: request.headers,
                body: request.body === undefined ? undefined : JSON.stringify(request.body) };
            return metadata.handle(request.url, init) ?? createEmptyAccountBootstrapHttpResponse(request.path, init) ?? undefined;
        }).handle,
    });
    let disconnect: (() => Promise<void>) | undefined;
    const assembly = (await createBuiltinVoiceAdapterAssembly({ bundledEntries: [entry] }));
    registerVoiceAdapters(assembly.adapters);
    const lifecycle = createVoiceSessionLifecycleController();
    lifecycle.setConfiguredProviderId(entry.providerId);
    setVoiceSessionLifecycleController(lifecycle);
    const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    // Match the real VoiceSessionRuntime publisher in this headless composition.
    const unsubscribeLifecycle = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    try {
        disconnect = await home.restoreActiveConnection();
        // The ElevenLabs API is the external provider: only its HTTP edge is
        // answered here. Credential selection, Account operation admission and
        // artifact parsing stay real, and the Home transport is composed, not replaced.
        setRuntimeFetch(async (input, init) => await answerElevenLabsProviderApi(input, init) ?? await home.fetch(input, init));
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.qa!.serverUrl);
        if (!credentials || JSON.stringify(await TokenStorage.getCredentials()) !== JSON.stringify(credentials)) {
            throw new Error('Missing current admitted ElevenLabs Account');
        }
        const { sync } = await import('@/sync/sync');
        // This journey starts a cold Account, matching app restoration rather than
        // requesting the unrelated full manual-refresh census immediately afterward.
        await sync.awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        // Select the saved API key through the canonical Account settings owner, then
        // publish it like any other Settings write so Sync hydrates the real document.
        const { settingsVersion } = storage.getState();
        if (settingsVersion === null) throw new Error('ElevenLabs credential custody is not hydrated');
        home.replaceAccountSettings('qa', { version: settingsVersion + 1, settings: await createElevenLabsByoServerSettings({
            serverId: home.homes.qa!.id, accountId: 'qa-account', hydrated: storage.getState().settings, settingsVersion }) });
        await sync.refreshAccountSettingsFromServer(settingsVersion + 1, storage.getState().settingsScope);
        storage.setState({ sessions: {} });
        await sync.ensureHostedSystemSession({
            tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
            metadata: buildVoiceTranscriptHistorySessionMetadata(),
        });
        // This is an admitted fixture binding, not proof of actual binding publication.
        // Consumer tests observe SDK/context/custody; publication has its own real keeper.
        voiceSessionBindingStore.getState().bind({
            adapterId: entry.providerId, controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: 'qa-history', conversationSessionAddress: { serverId: home.homes.qa!.id, sessionId: 'qa-history' },
            targetSessionAddress: null, lifetime: 'runtime_attempt', transcriptMode: 'synthetic', updatedAt: 1,
        });
        const adapter = getVoiceAdapterRegistry().get(entry.providerId);
        if (!adapter) throw new Error('Missing actual generated ElevenLabs adapter');
        await exercise({ adapter, lifecycle, home, providerId: entry.providerId });
    } finally {
        await lifecycle.dispose();
        unsubscribeLifecycle();
        setVoiceSessionLifecycleController(previousLifecycle);
        await assembly.dispose();
        await disconnect?.();
        await home.dispose();
        registerVoiceAdapters(previousAdapters);
        voiceSessionBindingStore.setState(previousBindings, true);
        storage.setState(previousStorage, true);
    }
}
