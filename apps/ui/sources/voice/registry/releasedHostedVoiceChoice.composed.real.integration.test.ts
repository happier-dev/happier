import fastifyRateLimit from '@fastify/rate-limit';
import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { hostedVoiceBalanceSchema } from '@happier-dev/protocol/voice/hostedVoice';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1 } from '@happier-dev/protocol/providers/capabilities/v1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { randomUUID } from 'node:crypto';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { voiceRoutes } from '../../../../server/sources/app/api/routes/voice/voiceRoutes';
import { reconcileVoicePackOrdersInTx } from '../../../../server/sources/app/voice/voicePackLedger';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';

import { createOpenAiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } from '@/dev/testkit/harness/voiceWebRtcHarness';
import { XaiVoiceWebSocket } from '@/dev/testkit/harness/xaiVoiceRuntime';
import { capturedPredecessorVoice } from '@/sync/domains/settings/voiceSettings.predecessorVectors';

vi.mock('socket.io-client', async (original) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('expo-audio', async () => (await import('@/dev/testkit/mocks/expoAudio')).expoAudioModuleMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/', params: {}, segments: [] }).module);
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web' } }));

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    vi.unstubAllGlobals();
});

type ReleasedVoice = { adapters: {
    realtime_elevenlabs: Record<string, unknown>;
    local_conversation: { conversationMode: string };
} };

/** What 0.2 stores after a person picks Happier Voice. A value other than the 0.2 defaults shows they made a choice. */
const releasedChoices = [
    ['who also tried Local voice', (voice: ReleasedVoice) => {
        voice.adapters.realtime_elevenlabs.byo = { agentId: null, apiKey: null };
        voice.adapters.local_conversation.conversationMode = 'agent';
    }],
    ['who still has an own ElevenLabs key saved', () => {}],
] as const;

async function createVoiceHome() {
    const database = await createLightSqliteHarness({ tempDirPrefix: 'voice-provider-choice-', env: {
        HAPPIER_FEATURE_VOICE__ENABLED: 'true',
        VOICE_BRIDGE_WS_URL: 'wss://bridge.example.test/v1/realtime',
        VOICE_BRIDGE_SIGNING_SECRET: 'test-signing',
        VOICE_BRIDGE_INTERNAL_SECRET: 'test-internal',
    } });
    cleanups.push(() => database.close());
    const home = createAuthenticatedTestApp();
    home.register(fastifyRateLimit, { global: false });
    voiceRoutes(home, () => true);
    await home.ready();
    cleanups.push(() => home.close());
    return home;
}

it.each(releasedChoices)('starts a Happier Voice call for a person who chose Happier Voice in 0.2, %s', async (_person, choose) => {
    const released = structuredClone(capturedPredecessorVoice('plain')) as ReleasedVoice;
    released.adapters.realtime_elevenlabs.billingMode = 'happier';
    choose(released);
    const home = await createVoiceHome();

    const mints: Array<Readonly<{ status: number; body: Record<string, unknown> }>> = [];
    let accountId = '';
    const environment = await createOpenAiVoiceRuntimeEnvironment({ voiceRequest: async path => {
        if (path === '/v1/voice/session/release' || path === '/v1/voice/session/complete') return Response.json({ ok: true });
        if (path !== '/v1/voice/token') return undefined;
        const response = await home.inject({ method: 'POST', url: path, headers: { 'x-test-user-id': accountId }, payload: {} });
        mints.push({ status: response.statusCode, body: response.json() });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    } });
    cleanups.push(() => environment.dispose());
    accountId = environment.accountProfile.id;
    await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });

    const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
    const chosen = voiceSettingsParse(released);
    await environment.configureVoice(acceptHostedVoiceProcessing(chosen));

    expect(chosen.providerId).toBe(HAPPIER_HOSTED_VOICE_PROVIDER_ID);

    vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
    XaiVoiceWebSocket.instances.length = 0;
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    cleanups.push(() => browser.restore());
    const composed = await environment.createRuntime(browser);
    cleanups.push(async () => { await composed.runtime.dispose(); composed.hostLease.revoke(); });
    const starting = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
    void starting.catch(() => {});
    await vi.waitFor(() => expect(XaiVoiceWebSocket.instances.at(-1)?.readyState).toBe(XaiVoiceWebSocket.OPEN));
    const socket = XaiVoiceWebSocket.instances.at(-1)!;
    expect(mints).toMatchObject([{ status: 200, body: { endpointUrl: 'wss://bridge.example.test/v1/realtime' } }]);
    expect(socket.url).toMatch(/^wss:\/\/bridge\.example\.test\/v1\/realtime/);
    socket.emit('message', { data: JSON.stringify({ type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted' } }) });
    await starting;
    expect(composed.adapter.getSnapshot()).toMatchObject({ adapterId: HAPPIER_HOSTED_VOICE_PROVIDER_ID, status: 'connected' });
    expect(composed.requestAccountOperation).not.toHaveBeenCalled();
    expect(environment.providerFetch).not.toHaveBeenCalled();
});

it.each(['own key', 'linked custom Provider'] as const)('keeps the Home Voice Pack balance available during and after a %s call', async service => {
    const home = await createVoiceHome();
    let accountId = '';
    const hostedRequests: string[] = [];
    let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
    const connectionId = ProviderConnectionIdSchema.parse('pc_voice_balance');
    const secretId = 'voice-balance-fixture';
    const secretRef = formatSharedSavedSecretRefV1(secretId);
    const environment = await createOpenAiVoiceRuntimeEnvironment({ voiceRequest: async path => {
        if (service === 'linked custom Provider') {
            if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: catalog } });
            }
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [{
                resourceId: secretId, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Voice fixture', kind: 'apiKey', value: 'fixture-key' } },
                entry: { ref: secretRef, source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
                    name: 'Voice fixture', kind: 'apiKey', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            }] });
        }
        if (!path.startsWith('/v1/voice/')) return undefined;
        hostedRequests.push(path);
        const method = path === '/v1/voice/balance' ? 'GET' : 'POST';
        const response = await home.inject({
            method, url: path, headers: { 'x-test-user-id': accountId }, ...(method === 'POST' && { payload: {} }),
        });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    } });
    cleanups.push(() => environment.dispose());
    accountId = environment.accountProfile.id;
    await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
    const grantSeconds = 600;
    await inTx(tx => reconcileVoicePackOrdersInTx(tx, accountId, [{ id: randomUUID(), grantSeconds, refund: null }]));
    const getPackSeconds = async () => {
        const balance = await home.inject({ method: 'GET', url: '/v1/voice/balance', headers: { 'x-test-user-id': accountId } });
        expect(balance.statusCode).toBe(200);
        return hostedVoiceBalanceSchema.parse(balance.json()).packRemainingSeconds;
    };
    expect(await getPackSeconds()).toBe(grantSeconds);

    if (service === 'linked custom Provider') {
        const execute = createAccountProviderActionExecuteV1({
            assertCurrent() {}, readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
            async writeCatalog(input) { catalog = input.catalog; return { status: 'updated' }; },
            readDefinitions: async () => [], now: () => 1,
        });
        const template = normalizeCustomProviderTemplateV1({
            name: 'Voice fixture', protocol: OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1,
            baseUrl: 'https://voice.example.test/realtime', credentialStyle: 'bearer', catalog: 'manual',
        });
        expect(await execute({ actionId: 'providers.connections.create_custom', input: {
            action: 'createCustom', connectionId, savedSecretId: secretRef, enable: true, manualModels: [], template,
        } }, {})).toMatchObject({ ok: true });
        const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
        const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
        const providerId = environment.entry.providerId;
        const provider = voice.providers[providerId]!;
        await environment.configureVoice({ ...voice, providers: { ...voice.providers, [providerId]: {
            ...provider, config: { ...provider.config as Readonly<Record<string, unknown>>, billingMode: 'custom', providerConnectionId: connectionId },
        } } });
        vi.stubGlobal('WebSocket', XaiVoiceWebSocket);
        XaiVoiceWebSocket.instances.length = 0;
    }

    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    cleanups.push(() => browser.restore());
    const composed = await environment.createRuntime(browser);
    cleanups.push(async () => { await composed.runtime.dispose(); composed.hostLease.revoke(); });
    const starting = composed.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
    if (service === 'linked custom Provider') {
        void starting.catch(() => {});
        await vi.waitFor(() => expect(XaiVoiceWebSocket.instances.at(-1)?.sent).toContainEqual(
            expect.stringContaining('"type":"session.update"'),
        ));
        const socket = XaiVoiceWebSocket.instances.at(-1)!;
        expect(socket.url).toBe('wss://voice.example.test/realtime?model=gpt-realtime');
        socket.emit('message', { data: JSON.stringify({ type: 'session.updated', event_id: 'accepted', session: { id: 'sess_custom' } }) });
    } else {
        await Promise.race([
            browser.peerCreated().then(peer => peer.dataChannelCreated),
            starting.then(() => { throw new Error(`Own-key call did not open a data channel: ${composed.adapter.getSnapshot().errorMessage}`); }),
        ]);
        browser.peer.channel.open();
    }
    await starting;
    expect(composed.adapter.getSnapshot()).toMatchObject({ status: 'connected' });
    if (service === 'own key') expect(environment.providerFetch).toHaveBeenCalled();
    else expect(environment.providerFetch).not.toHaveBeenCalled();
    expect(await getPackSeconds()).toBe(grantSeconds);

    await composed.adapter.stop({ sessionId: composed.controlSessionId });
    expect(await getPackSeconds()).toBe(grantSeconds);
    expect(hostedRequests.filter(path => path !== '/v1/voice/balance')).toEqual([]);
});
