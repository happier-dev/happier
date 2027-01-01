import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import fastifyRateLimit from '@fastify/rate-limit';
import jwt from 'jsonwebtoken';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { hostedVoicePurposeSchema, voiceHeartbeatIntervalMs } from '@happier-dev/protocol/voice/hostedVoice';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { createVoiceRealtimeBridge } from '../../../../../../../packages/voice-realtime-bridge/src/index';
import { createVoiceLeaseHttpCallbacks } from '../../../../../../../packages/voice-realtime-bridge/src/serve';
import { executeVoiceAttemptRecovery } from '../../../../../../ui/sources/components/voice/attempt/voiceAttemptRecovery';
import { resolveVoiceSurfaceRecovery } from '../../../../../../ui/sources/components/voice/surface/resolveVoiceSurfaceRecovery';
import { createEmptyAccountBootstrapHttpResponse } from '../../../../../../ui/sources/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '../../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { answerVoiceRealtimePreparationHttpRequest } from '../../../../../../ui/sources/dev/testkit/harness/voiceRealtimePreparationHttpBoundary';
import { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } from '../../../../../../ui/sources/dev/testkit/harness/voiceWebRtcHarness';
import { settingsDefaults } from '../../../../../../ui/sources/sync/domains/settings/settings';
import { storage } from '../../../../../../ui/sources/sync/domains/state/storage';
import { sync } from '../../../../../../ui/sources/sync/sync';
import { voiceDictationController } from '../../../../../../ui/sources/voice/dictation/voiceDictationRuntime';
import { createBundledHostedConversationService } from '../../../../../../ui/sources/voice/registry/bundledConversationRuntimeHost';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerVoiceBridgeLeaseRoutes } from './registerVoiceBridgeLeaseRoutes';
import { voiceRoutes } from './voiceRoutes';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('../../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('../../../../../../ui/sources/voice/runtime/mic/createLiveMicSession', () =>
    import('../../../../../../ui/sources/voice/runtime/mic/createLiveMicSession.web'));
vi.mock('../../../../../../ui/sources/voice/runtime/daemonInference/DaemonSpeechPcmCapture', () =>
    import('../../../../../../ui/sources/voice/runtime/daemonInference/DaemonSpeechPcmCapture.web'));
installDisconnectedServerSocketBoundary();

const signingSecret = 'voice-move-fixture-signing';
const internalSecret = 'voice-move-fixture-internal';
const claimsSchema = z.object({ leaseId: z.string(), exp: z.number(), purpose: hostedVoicePurposeSchema });
const target = { controlId: 'dictation-field', transcriptionSessionId: null };

it.each(['dictation', 'conversation'] as const)('handles a second device while %s owns the Hosted connection', async first => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'voice-dictation-move-',
        env: {
            HAPPIER_FEATURE_VOICE__ENABLED: 'true',
            VOICE_FREE_MINUTES_PER_MONTH: '10',
            VOICE_MAX_CONCURRENT_SESSIONS: '1',
            VOICE_MAX_SESSION_SECONDS: '120',
            VOICE_MAX_MINUTES_PER_DAY: '0',
            VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
            VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
        },
    });
    const home = createAuthenticatedTestApp();
    home.register(fastifyRateLimit, { global: false });
    const internal = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internal);
    voiceRoutes(home, () => internal.server.listening);
    const audio = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { AudioContext: class { constructor() { return audio; } } });
    let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let bridge: ReturnType<typeof createVoiceRealtimeBridge> | undefined;
    let callSocket: WebSocket | undefined;
    try {
        const internalUrl = await internal.listen({ host: '127.0.0.1', port: 0 });
        const callbacks = createVoiceLeaseHttpCallbacks(internalUrl, internalSecret);
        const firstHeartbeat = Promise.withResolvers<void>();
        const recordings: Buffer[][] = [];
        const firstAudio = Promise.withResolvers<void>();
        bridge = createVoiceRealtimeBridge({
            ...callbacks,
            async heartbeatLease(usage) {
                const result = await callbacks.heartbeatLease(usage);
                if (usage.providerUsage?.sttAudioBytes && result !== 'not_found') firstHeartbeat.resolve();
                return result;
            },
            verifyLease: token => claimsSchema.parse(jwt.verify(token, signingSecret, { algorithms: ['HS256'] })),
            stt(emit) {
                const chunks: Buffer[] = [];
                recordings.push(chunks);
                return {
                    append(pcm) {
                        chunks.push(Buffer.from(pcm));
                        firstAudio.resolve();
                        emit({ type: 'partial', text: 'Spoken words' });
                    },
                    commit() { emit({ type: 'final', text: chunks.length ? 'Spoken words' : '' }); },
                    close() {},
                };
            },
            async *llm() { throw new Error('No conversation turn was requested'); },
            async *tts() { throw new Error('No synthesis was requested'); },
        });
        bridge.server.listen(0, '127.0.0.1');
        await once(bridge.server, 'listening');
        harness.resetEnv({ VOICE_BRIDGE_WS_URL: `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime` });
        const row = await db.account.create({ data: { encryptionMode: 'plain' } });
        const headers = { 'x-test-user-id': row.id };
        const voice = acceptHostedVoiceProcessing({
            ...settingsDefaults.voice,
            dictation: { ...settingsDefaults.voice.dictation, sttBinding: 'hosted' },
        });
        account = await restoreServerAccountForTest({
            serverUrl: 'https://voice-move.example.test',
            accountId: row.id,
            credentialScope: 'restored-home',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: row.id }));
                if (!path.startsWith('/v1/voice/')) {
                    return answerVoiceRealtimePreparationHttpRequest(url, { voiceSettingsV1: voice })
                        ?? createEmptyAccountBootstrapHttpResponse(path, init);
                }
                const reply = await home.inject({
                    method: 'POST', url: path, headers: { ...headers, 'content-type': 'application/json' },
                    payload: String(init?.body),
                });
                return Response.json(reply.json(), { status: reply.statusCode });
            },
        });
        await sync.refreshAccountSettingsFromServer(1, storage.getState().settingsScope);

        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
        // Simulate the other device without sharing the App's microphone admission.
        const newCall = () => createBundledHostedConversationService({
            signal: new AbortController().signal, isCurrent: () => true,
        });
        const startCall = async (call: ReturnType<typeof newCall>) => {
            const result = await call.start({ sessionId: null });
            if (!result.allowed || !result.endpointUrl) throw new Error('Call was not admitted');
            const socket = new WebSocket(result.endpointUrl, ['realtime', `openai-insecure-api-key.${result.token}`]);
            callSocket = socket;
            await new Promise<void>((resolve, reject) => {
                socket.addEventListener('message', () => resolve(), { once: true });
                socket.addEventListener('error', reject, { once: true });
            });
            return true;
        };

        if (first === 'conversation') {
            await startCall(newCall());
            await expect(voiceDictationController.toggle(target)).resolves.toEqual({ kind: 'cancelled' });
            expect(voiceDictationController.getSnapshot()).toMatchObject({
                status: 'idle', failure: { reason: 'too_many_sessions' },
            });
            expect(voiceDictationController.getSnapshot().failure?.canRetry).toBeUndefined();
            expect(await db.voiceSessionLease.findFirstOrThrow({ where: { accountId: row.id, purpose: 'conversation' } }))
                .toMatchObject({ endedAt: null });
            expect(await db.voiceConversation.count({ where: { accountId: row.id } })).toBe(0);
            return;
        }

        await expect(voiceDictationController.toggle(target)).resolves.toEqual({ kind: 'started' });
        audio.emitInput(new Float32Array(480).fill(0.25));
        await firstAudio.promise;
        const dictationLease = await db.voiceSessionLease.findFirstOrThrow({ where: { accountId: row.id, purpose: 'dictation' } });
        const call = newCall();
        const blocked = await call.start({ sessionId: null });
        expect(blocked).toEqual({ allowed: false, reason: 'too_many_sessions' });
        if (blocked.allowed) throw new Error('Dictation should consume the connection slot');
        expect(resolveVoiceSurfaceRecovery('retry', blocked.reason)).toMatchObject({ kind: 'move_here' });
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        await firstHeartbeat.promise;
        await vi.advanceTimersByTimeAsync(4_000);

        await expect(executeVoiceAttemptRecovery({
            recoveryAction: 'retry', errorReason: blocked.reason, setupIncomplete: false,
            context: { connectRecoveryTarget: { kind: 'unavailable' }, runtimeRecoveryTarget: null,
                attemptSessionId: null, startSessionId: null, globalStartAuthorized: true },
            navigate: () => { throw new Error('Move here should start the call in place'); },
            startAfterMove: () => startCall(newCall()),
        })).resolves.toBe(true);
        const charge = await db.voiceConversation.findUniqueOrThrow({ where: { leaseId: dictationLease.id } });
        expect(charge).toMatchObject({
            durationSeconds: 19,
            billedUnits: 10,
            providerUsage: { sttAudioBytes: 960, inputTokens: 0, outputTokens: 0, ttsCharacters: 0 },
        });
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs - 4_000);
        await vi.waitFor(() => expect(voiceDictationController.getSnapshot()).toMatchObject({
            status: 'idle', failure: { reason: 'voice_lease_expired', canRetry: true },
        }));

        // A retry is still refused while B occupies the slot, and keeps the recording.
        await expect(voiceDictationController.retry(target.controlId)).resolves.toEqual({ kind: 'cancelled' });
        expect(voiceDictationController.getSnapshot()).toMatchObject({
            failure: { reason: 'too_many_sessions', canRetry: true },
        });
        const release = await home.inject({
            method: 'POST', url: '/v1/voice/session/release', headers, payload: { endRunning: true },
        });
        expect(release.statusCode, release.body).toBe(200);
        await expect(voiceDictationController.retry(target.controlId)).resolves.toEqual({ kind: 'completed', text: 'Spoken words' });
        expect(recordings).toEqual([recordings[0], recordings[0]]);
        expect(await db.voiceConversation.findUniqueOrThrow({ where: { leaseId: dictationLease.id } })).toMatchObject({
            id: charge.id, durationSeconds: charge.durationSeconds, billedUnits: charge.billedUnits,
        });
    } finally {
        await voiceDictationController.cancel();
        callSocket?.close();
        bridge?.close();
        vi.useRealTimers();
        browser.restore();
        vi.unstubAllGlobals();
        await account?.dispose();
        await internal.close();
        await home.close();
        await harness.close();
    }
});
