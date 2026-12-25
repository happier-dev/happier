import fastifyRateLimit from '@fastify/rate-limit';
import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { voiceRoutes } from '../../../../server/sources/app/api/routes/voice/voiceRoutes';
import { db } from '../../../../server/sources/storage/db';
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

it.each(releasedChoices)('starts a Happier Voice call for a person who chose Happier Voice in 0.2, %s', async (_person, choose) => {
    const released = structuredClone(capturedPredecessorVoice('plain')) as ReleasedVoice;
    released.adapters.realtime_elevenlabs.billingMode = 'happier';
    choose(released);
    const database = await createLightSqliteHarness({ tempDirPrefix: 'voice-released-choice-', env: {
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
});
