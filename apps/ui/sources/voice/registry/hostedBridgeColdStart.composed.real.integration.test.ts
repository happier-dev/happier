import fastifyRateLimit from '@fastify/rate-limit';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { hostedVoiceBridgeTestEnv } from '../../../../server/sources/app/api/routes/voice/hostedVoiceBridge.testkit';
import { voiceRoutes } from '../../../../server/sources/app/api/routes/voice/voiceRoutes';
import { db } from '../../../../server/sources/storage/db';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createOpenAiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } from '@/dev/testkit/harness/voiceWebRtcHarness';
import { XaiVoiceWebSocket } from '@/dev/testkit/harness/xaiVoiceRuntime';

vi.mock('socket.io-client', async (original) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('expo-audio', async () => (await import('@/dev/testkit/mocks/expoAudio')).expoAudioModuleMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/', params: {}, segments: [] }).module);
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web' } }));

const home = createAuthenticatedTestApp();
let database: Awaited<ReturnType<typeof createLightSqliteHarness>>;

beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'voice-cold-bridge-', env: {
        ...hostedVoiceBridgeTestEnv,
        HAPPIER_PLANS__CONFIG: undefined,
        HAPPIER_FEATURE_VOICE__ENABLED: 'true',
        VOICE_FREE_MINUTES_PER_MONTH: '20',
    } });
    home.register(fastifyRateLimit, { global: false });
    voiceRoutes(home, () => true); // Home's own callback listener is ready.
    await home.ready();
});

afterAll(async () => {
    try { await home.close(); } finally { await database?.close(); }
});

it.each([
    { purpose: 'conversation', offline: false, releaseRefused: false },
    { purpose: 'dictation', offline: false, releaseRefused: false },
    { purpose: 'conversation', offline: true, releaseRefused: false },
    { purpose: 'dictation', offline: true, releaseRefused: false },
    { purpose: 'conversation', offline: true, releaseRefused: true },
] as const)('presents the hosted $purpose startup failure (device offline: $offline, release refused: $releaseRefused)', async ({ purpose, offline, releaseRefused }) => {
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => new TestVoiceAudioContext() as unknown as AudioContext });
    const permission = Object.getOwnPropertyDescriptor(navigator, 'permissions');
    const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } });
    class RefusedBridgeSocket extends XaiVoiceWebSocket {
        override emit(type: string, event?: unknown): void {
            if (offline) Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
            // Exercise a close without a preceding error as well as an error followed by close.
            if (purpose === 'dictation' && type === 'error') return;
            super.emit(type, event);
        }
    }
    vi.stubGlobal('WebSocket', RefusedBridgeSocket);
    XaiVoiceWebSocket.refusedHandshakes = 1;
    const accountId = `voice-cold-bridge-${purpose}-${offline}-${releaseRefused}`;
    const released = createDeferred<number>();
    let admittedLeaseId: string | undefined;
    const environment = await createOpenAiVoiceRuntimeEnvironment({
        async voiceRequest(path, init) {
            if (path !== '/v1/voice/token' && path !== '/v1/voice/session/release') return;
            if (path === '/v1/voice/session/release' && releaseRefused) {
                released.resolve(503);
                return Response.json({ ok: false, reason: 'upstream_error' }, { status: 503 });
            }
            const response = await home.inject({ method: 'POST', url: path, headers: {
                'x-test-user-id': accountId, 'content-type': 'application/json',
            }, payload: String(init?.body) });
            if (path === '/v1/voice/token' && response.statusCode === 200) {
                admittedLeaseId = response.json().leaseId;
                expect(response.json().reservedSeconds).toBeGreaterThan(0);
            }
            if (path === '/v1/voice/session/release') released.resolve(response.statusCode);
            return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
        },
    });
    let runtime: Awaited<ReturnType<typeof environment.createRuntime>> | undefined;
    try {
        const { t } = await import('@/text');
        const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
        await environment.configureVoice({ ...acceptHostedVoiceProcessing({ ...voice, dictation: { ...voice.dictation, sttBinding: 'hosted' } }),
            providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID });
        let failureCopy: string | null;
        let expectedCopy = t(offline ? 'settingsPlugins.targetSelection.unreachableThisHome' : 'errors.hostedVoiceBridgeUnavailable');
        if (purpose === 'conversation') {
            runtime = await environment.createRuntime(browser);
            await runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' }).catch(() => {});
            const snapshot = runtime.adapter.getSnapshot();
            const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
            const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
            const homeServerId = snapshot.recoveryTarget?.serverId ?? environment.accountConnection.home.id;
            failureCopy = projectVoiceAttemptPresentation({
                control: resolveVoiceAttemptControl({ status: snapshot.status, sessionId: snapshot.sessionId, canStop: snapshot.canStop,
                    muted: false, capturing: false, startAdmitted: false, hasRecovery: true, canDismissFailedAttempt: true, surfaceState: 'error', tone: 'error' }),
                attemptId: 'attempt', ended: false,
                errorCode: snapshot.errorCode, errorMessage: snapshot.errorMessage, errorFailureCause: snapshot.errorFailureCause,
                recoveryAction: snapshot.errorRecoveryAction ?? null,
                recoveryContext: { connectRecoveryTarget: { kind: 'unavailable' }, runtimeRecoveryTarget: null,
                    attemptSessionId: snapshot.sessionId, startSessionId: null, globalStartAuthorized: false },
                serviceTitle: 'Happier', agentTitle: null, agentMachineLabel: null, homeServerId,
            }).failureMessage;
            if (offline) {
                const { resolveHomeDisplayLabel } = await import('@/components/settings/server/homeDisplayName');
                const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
                expectedCopy = t('sidebarFooter.homeUnreachableTitle', {
                    home: resolveHomeDisplayLabel(getServerProfileById(homeServerId), homeServerId, homeServerId),
                });
            }
        } else {
            const { voiceDictationController } = await import('@/voice/dictation/voiceDictationRuntime');
            const { resolveVoiceDictationFailureTranslationKey } = await import('@/voice/dictation/voiceDictationErrorCopy');
            await voiceDictationController.toggle({ controlId: accountId, transcriptionSessionId: null });
            const { failure } = voiceDictationController.getSnapshot();
            failureCopy = failure ? t(resolveVoiceDictationFailureTranslationKey(failure.reason)) : null;
        }
        expect(admittedLeaseId).toBeDefined();
        expect(await released.promise).toBe(releaseRefused ? 503 : 200);
        expect(await db.voiceSessionLease.findFirstOrThrow({ where: { id: admittedLeaseId, accountId } }))
            .toMatchObject({ purpose, claimedAt: null });
        expect({ failureCopy, outstandingLeases: await db.voiceSessionLease.count({ where: {
            accountId, expiresAt: { gt: new Date() },
        } }), charges: await db.voiceConversation.count({ where: { accountId } }) }).toEqual({
            failureCopy: expectedCopy,
            outstandingLeases: releaseRefused ? 1 : 0, charges: 0,
        });
    } finally {
        await runtime?.runtime.dispose();
        runtime?.hostLease.revoke();
        await environment.dispose();
        browser.restore();
        vi.unstubAllGlobals();
        XaiVoiceWebSocket.refusedHandshakes = 0;
        if (permission) Object.defineProperty(navigator, 'permissions', permission);
        else Reflect.deleteProperty(navigator, 'permissions');
        if (online) Object.defineProperty(navigator, 'onLine', online);
        else Reflect.deleteProperty(navigator, 'onLine');
    }
});
