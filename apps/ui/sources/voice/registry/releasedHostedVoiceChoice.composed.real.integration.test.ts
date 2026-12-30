import fastifyRateLimit from '@fastify/rate-limit';
import { afterEach, expect, it, vi } from 'vitest';
import * as React from 'react';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID, QUALIFIED_ELEVENLABS_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { hostedVoiceBalanceSchema } from '@happier-dev/protocol/voice/hostedVoice';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1 } from '@happier-dev/protocol/providers/capabilities/v1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { randomUUID } from 'node:crypto';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { voiceRoutes } from '../../../../server/sources/app/api/routes/voice/voiceRoutes';
import { reconcileVoicePackOrdersInTx } from '../../../../server/sources/app/voice/voicePackLedger';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';

import { act, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createOpenAiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } from '@/dev/testkit/harness/voiceWebRtcHarness';
import { XaiVoiceWebSocket } from '@/dev/testkit/harness/xaiVoiceRuntime';
import { capturedPredecessorVoice } from '@/sync/domains/settings/voiceSettings.predecessorVectors';

vi.mock('socket.io-client', async (original) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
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

it.each([
    ['Happier Voice', HAPPIER_HOSTED_VOICE_PROVIDER_ID, 'happier'],
    ['My ElevenLabs', QUALIFIED_ELEVENLABS_PROVIDER_ID, 'byo'],
] as const)('opens setup for the stored 0.2 Hosted choice and lets the person pick %s', async (_title, providerId, optionId) => {
    const released = structuredClone(capturedPredecessorVoice('plain')) as {
        adapters: { realtime_elevenlabs: { billingMode: string; tts: { voiceId: string } } };
    };
    released.adapters.realtime_elevenlabs.billingMode = 'happier';
    released.adapters.realtime_elevenlabs.tts.voiceId = 'retained-voice';
    const home = await createVoiceHome();
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'voice', true)).toBe(true);
    expect(tryWriteServerEnabledBitInPlace(features, 'voice.happierVoice', true)).toBe(true);

    const mints: Array<Readonly<{ status: number; body: Record<string, unknown> }>> = [];
    let accountId = '';
    const environment = await createOpenAiVoiceRuntimeEnvironment({
        rawAccountSettings: { voice: released },
        serverIdentityId: 'srv_released_hosted_voice_choice',
        serverFeatures: features,
        voiceRequest: async path => {
            if (path === '/v1/voice/session/release' || path === '/v1/voice/session/complete') return Response.json({ ok: true });
            if (path !== '/v1/voice/token') return undefined;
            const response = await home.inject({ method: 'POST', url: path, headers: { 'x-test-user-id': accountId }, payload: {} });
            mints.push({ status: response.statusCode, body: response.json() });
            return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
        },
    });
    cleanups.push(() => environment.dispose());
    accountId = environment.accountProfile.id;
    await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });

    const { storage } = await import('@/sync/domains/state/storage');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const settingsUrl = new URL('/v2/account/settings', getActiveServerSnapshot().serverUrl);
    const readStored = async () => {
        const snapshot = AccountSettingsV2GetResponseSchema.parse(await (await environment.homeRequest(settingsUrl))?.json());
        if (snapshot.content?.t !== 'plain') throw new Error('Expected the composed Home to store Plain Account Settings');
        return { version: snapshot.version, raw: snapshot.content.v };
    };
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    await getSyncSingleton().awaitBootstrapForegroundAcquisition();
    const before = await readStored();
    const { settingsScope } = storage.getState();
    if (!settingsScope) throw new Error('Expected the restored Account scope');
    const { readAccountSettingsUpgradeFailure } = await import('@/sync/engine/settings/accountSettingsUpgradeOpening');
    expect(readAccountSettingsUpgradeFailure(settingsScope)).toBeNull();
    expect(storage.getState().settings.voice.providerId).toBeNull();

    const { VoiceComposerPlanetMount } = await import('@/components/voice/composer/VoiceComposerPlanetMount');
    const { VOICE_ATTEMPT_IDLE_TARGET_GLOBAL } = await import('@/components/voice/attempt/useVoiceAttemptControl');
    const { VoiceEnergyProvider } = await import('@/components/voice/light/useVoiceEnergy');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { installReactDomPortalBoundaryForTests } = await import('@/dev/testkit/mocks/reactDom');
    const portal = installReactDomPortalBoundaryForTests();
    cleanups.push(() => portal.restore());
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, {
        credentials: environment.accountConnection.credentials,
        children: React.createElement(VoiceEnergyProvider, {
            state: { luminosity: 0, energized: false, direction: 'inward' },
            activation: { providerReady: false, attemptActive: false, micCaptureActive: false },
            children: React.createElement(VoiceComposerPlanetMount, { target: VOICE_ATTEMPT_IDLE_TARGET_GLOBAL }),
        }),
    }));
    cleanups.push(() => screen.unmount());
    const serviceTile = (provider: string, option: string) => `settings.voice.provider.${encodeURIComponent(provider)}.${option}`;
    expect(screen.findByTestId('voice-setup-in-place')).toBeNull();
    await act(async () => screen.tree.pressByTestId('session-composer-voice'));
    await waitForTestEvent(screen.subscribe, () => {
        expect(screen.findByTestId('voice-setup-in-place')).not.toBeNull();
        expect(screen.findByTestId(serviceTile(HAPPIER_HOSTED_VOICE_PROVIDER_ID, 'happier'))).not.toBeNull();
        expect(screen.findByTestId(serviceTile(QUALIFIED_ELEVENLABS_PROVIDER_ID, 'byo'))).not.toBeNull();
    });
    expect(mints).toEqual([]);
    expect(await readStored()).toEqual(before);

    await act(async () => screen.tree.pressByTestId(serviceTile(providerId, optionId)));
    await vi.waitFor(() => expect(storage.getState().settings.voice.providerId).toBe(providerId));
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    expect(settingsParse((await readStored()).raw).voice.providerId).toBe(providerId);

    if (providerId === QUALIFIED_ELEVENLABS_PROVIDER_ID) {
        const { resolveAccountVoiceCredential } = await import('@/voice/credentials/accountVoiceCredential');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readSavedSecretReferenceInContext } = await import('@/sync/api/account/apiSavedSecretCatalog');
        const { settings } = storage.getState();
        expect(settings.voice.providers[providerId]?.config).toMatchObject({
            billingMode: 'byo', agentId: 'agent-real', tts: { voiceId: 'retained-voice' },
        });
        const identity = { pluginId: 'happier.voice.elevenlabs', localId: 'realtime-elevenlabs' };
        const beforeBinding = resolveAccountVoiceCredential(settingsParse(before.raw), identity, 'api_key');
        const binding = resolveAccountVoiceCredential(settings, identity, 'api_key');
        expect(beforeBinding, 'Account opening promoted the original key').not.toBeNull();
        expect(binding, 'picking My ElevenLabs kept the binding').toEqual(beforeBinding);
        if (!binding) throw new Error('Expected the migrated ElevenLabs key binding');
        const account = await captureLazyActionAccountContext(settingsScope.serverId);
        try {
            expect(await readSavedSecretReferenceInContext(account, binding.secretId)).toMatchObject({ ok: true, value: 'xi-plain' });
        } finally {
            account.dispose();
        }
        expect(mints).toEqual([]);
        return;
    }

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
