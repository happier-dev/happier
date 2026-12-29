/** @vitest-environment jsdom */
import * as React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonVoiceInferenceModelsWarmResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { ExecutionRunTurnStreamReadResponseSchema } from '@happier-dev/protocol/execution/runs/streaming';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import {
    expoSpeechSpeak, getStorage, localVoiceHomeId, localVoiceSpeechTranscription, machineRpcWithServerScope,
    registerLocalVoiceEngineHarnessHooks, sessionRpcWithServerScope, warmLocalVoiceEngineHarnessGraph,
} from './localVoiceEngine.testHarness';

const locks = installWebLockManagerMock();
const restoreLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => { restoreLoader(); locks.restore(); });
const [{ useVoiceAttemptControl }, { VoiceStatusLine }, { VoiceCompactTranscript }, { VoiceGlance }, { useVoiceSurfaceModel }, { t }] = await Promise.all([
    import('@/components/voice/attempt/useVoiceAttemptControl'),
    import('@/components/voice/presence/VoiceStatusLine'),
    import('@/components/voice/presence/VoiceCompactTranscript'), import('@/components/voice/presence/VoiceGlance'),
    import('@/components/voice/surface/useVoiceSurfaceModel'), import('@/text'),
]);

function CompactVoiceStatus() {
    const voice = useVoiceAttemptControl({ kind: 'global' });
    return <><VoiceStatusLine voice={voice} size="pill" /><VoiceCompactTranscript voice={voice} /></>;
}

function VoiceCard() {
    return <VoiceGlance model={useVoiceSurfaceModel({ variant: 'sidebar' })} presentation="sheet" />;
}

const retryAtMs = Date.UTC(2026, 10, 14, 15);
const recovery = { v: 1, status: 'waiting', issueFingerprint: 'temporary-throttle:quota',
    armedAtMs: retryAtMs - 60_000, resetAtMs: retryAtMs, nextCheckAtMs: retryAtMs,
    attemptCount: 0, maxAttempts: 0, lastProbeError: null, authSelectionKind: 'profile' };

describe('quota presentation from the local Agent controller', () => {
    registerLocalVoiceEngineHarnessHooks();
    beforeEach(async () => {
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        expect(await getServerFeaturesSnapshot()).toMatchObject({ status: 'ready' });
    });
    afterEach(() => standardCleanup());

    it('starts on the first press after opening settings and installing the Local Agent speech model', async () => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false }, providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
                    agent: { ...local.agent, prewarmOnConnect: false },
                    tts: { ...local.tts, provider: 'local_neural', autoSpeakReplies: false,
                        localNeural: { model: 'kokoro', assetId: 'kokoro-82m-v1.0-onnx-q8-wasm',
                            voiceId: 'af_heart', speed: 1, execution: 'daemon' } } } },
            },
        } } });
        const machine = machineRpcWithServerScope.getMockImplementation();
        if (!machine) throw new Error('Local Voice transport boundary unavailable');
        const warmReply = createDeferred<void>();
        machineRpcWithServerScope.mockImplementation(request => request.method === RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM
            ? warmReply.promise.then(() => DaemonVoiceInferenceModelsWarmResponseSchema.parse({
                ok: false, errorCode: 'model_not_installed', error: 'Daemon model is not installed',
            })) : machine(request));
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
        const { getVoiceSessionPresentedAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
        const { resolveVoiceSettingsRecoveryTarget } = await import('@/voice/settings/voiceSettingsRouteFocus');
        registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
        const lifecycle = createVoiceSessionLifecycleController();
        setVoiceSessionLifecycleController(lifecycle);
        acknowledgeVoiceSessionRuntimeReady(true);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
        try {
            const target = { serverId: localVoiceHomeId, sessionId: 's1' };
            lifecycle.setConfiguredProviderId('local_conversation');
            await lifecycle.toggle(target);
            warmReply.resolve();
            await waitForTestEvent(lifecycle.subscribe, lifecycle.getSnapshot,
                snapshot => snapshot.errorMessage === 'daemon_voice_inference_model_not_installed');
            const failedAttempt = getVoiceSessionPresentedAttemptId();
            expect(failedAttempt).toBeTruthy();
            const navigate = vi.fn<(href: unknown) => void>();
            expect(await executeVoiceConversationAction('ui.voice_global.recover', { expectedAttempt: failedAttempt }, { navigate }))
                .toMatchObject({ status: 'completed' });
            expect(navigate).toHaveBeenCalledExactlyOnceWith(resolveVoiceSettingsRecoveryTarget('install_model'));
            expect(getVoiceSessionPresentedAttemptId()).toBeNull();
            machineRpcWithServerScope.mockImplementation(request => request.method === RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM
                ? Promise.resolve(DaemonVoiceInferenceModelsWarmResponseSchema.parse({ ok: true, models: [] })) : machine(request));
            expect(await executeVoiceConversationAction('ui.voice_global.start', {
                target: { kind: 'session', sessionAddress: target }, expectedAttempt: null,
            }, { navigate })).toMatchObject({ status: 'completed', voice: { status: 'connected' } });
            expect(getVoiceSessionPresentedAttemptId()).not.toBe(failedAttempt);
        } finally {
            warmReply.resolve();
            unsubscribe();
            await lifecycle.stop();
            setVoiceSessionLifecycleController(null);
        }
    });

    it.each([
        { name: 'scheduled retry', metadata: { usageLimitRecovery: recovery }, expectedKey: 'session.usageLimitRecovery.banner.retryAt' },
        { name: 'known reset without automatic recovery', metadata: { usageLimitResetAtMs: retryAtMs }, expectedKey: 'message.agentQuotaWait' },
        { name: 'absent metadata', metadata: {}, expectedKey: null },
        { name: 'spent credit', expectedKey: null, creditFailure: true, metadata: {
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'billing_error',
                source: 'agent_session_error', occurredAt: 1,
                failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 402, providerErrorCode: 'billing_error' } },
        } },
    ])('shows the cause and recovery for $name', async ({ metadata, expectedKey, creditFailure }) => {
        const errorCode = creditFailure ? 'billing_error' : 'usage_limit';
        let providerRefuses = true;
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false }, providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
                    agent: { ...local.agent, prewarmOnConnect: false },
                    streaming: { ...local.streaming, enabled: true },
                    tts: { ...local.tts, provider: 'device', autoSpeakReplies: Boolean(creditFailure) } } },
            },
        } } });
        // Only the genuine daemon Socket boundary supplies the recorded provider refusal.
        const machine = machineRpcWithServerScope.getMockImplementation();
        const session = sessionRpcWithServerScope.getMockImplementation();
        if (!machine || !session) throw new Error('Local Voice transport boundary unavailable');
        machineRpcWithServerScope.mockImplementation(request => request.method === RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM
            ? Promise.resolve(DaemonVoiceInferenceModelsWarmResponseSchema.parse({ ok: true, models: [] })) : machine(request));
        sessionRpcWithServerScope.mockImplementation(request => providerRefuses && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ
            ? Promise.resolve(ExecutionRunTurnStreamReadResponseSchema.parse({
                streamId: 'stream-1', nextCursor: 1, done: true,
                events: [{ t: 'error', errorCode, error: errorCode, ...metadata }],
            })) : session(request));
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
        const { getVoiceSessionPresentedAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
        registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
        const lifecycle = createVoiceSessionLifecycleController();
        setVoiceSessionLifecycleController(lifecycle);
        acknowledgeVoiceSessionRuntimeReady(true);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
        try {
            lifecycle.setConfiguredProviderId('local_conversation');
            await lifecycle.toggle({ serverId: localVoiceHomeId, sessionId: 's1' });
            localVoiceSpeechTranscription.mockResolvedValueOnce('SAY READY');
            await expect(executeVoiceConversationAction('ui.voice_global.turn_control', {
                expectedAttempt: getVoiceSessionPresentedAttemptId(), control: 'commit_input',
            }, { navigate() {} })).rejects.toMatchObject({ rpcErrorCode: errorCode });
            if (creditFailure) {
                const card = await renderScreen(<VoiceCard />);
                const creditMessage = t('session.runtimeFailure.providerCreditRequired');
                expect(card.getTextContent()).toContain(creditMessage);
                await vi.waitFor(() => expect(expoSpeechSpeak).toHaveBeenCalledWith(creditMessage, expect.anything()));
                await card.unmount();
                providerRefuses = false;
                const failedAttempt = getVoiceSessionPresentedAttemptId();
                const navigate = vi.fn<(href: unknown) => void>();
                expect(await executeVoiceConversationAction('ui.voice_global.recover', {
                    expectedAttempt: failedAttempt,
                }, { navigate })).toMatchObject({ status: 'completed', voice: { status: 'connected' } });
                expect(navigate).not.toHaveBeenCalled();
                localVoiceSpeechTranscription.mockResolvedValueOnce('TRY AGAIN');
                await expect(executeVoiceConversationAction('ui.voice_global.turn_control', {
                    expectedAttempt: getVoiceSessionPresentedAttemptId(), control: 'commit_input',
                }, { navigate })).resolves.toMatchObject({ status: 'completed' });
                return;
            }
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'provider_error',
                errorMessage: 'usage_limit', errorRecoveryAction: 'review_credentials' });
            expect(lifecycle.getSnapshot().canCommitInput).not.toBe(true);
            const read = await executeVoiceConversationAction('ui.voice_global.get', {}, { navigate() {} });
            const time = formatMoment(retryAtMs, Date.now());
            const notice = expectedKey === 'session.usageLimitRecovery.banner.retryAt'
                ? t('session.usageLimitRecovery.banner.retryAt', { time })
                : expectedKey ? t('message.agentQuotaWait', { time }) : null;
            expect(read).toMatchObject({ voice: { presentation: { recovery: { action: 'review_credentials' },
                failureMessage: notice ? `${t('session.usageLimitRecovery.banner.title')} ${notice}`
                    : t('session.usageLimitRecovery.banner.title') } } });
            const screen = await renderScreen(<CompactVoiceStatus />);
            expect(screen.findByTestId('voice-status-line')?.findAll(node =>
                node.props.children === t('session.usageLimitRecovery.banner.title')).length).toBeGreaterThan(0);
            // The bar keeps to the short word; its card, one tap away, says when the limit resets.
            expect(screen.findByTestId('voice-compact-transcript')).toBeNull();
            if (notice) expect(screen.getTextContent()).not.toContain(notice);
            await screen.unmount();
            const card = await renderScreen(<VoiceCard />);
            expect(card.getTextContent()).toContain(notice ? `${t('session.usageLimitRecovery.banner.title')} ${notice}`
                : t('session.usageLimitRecovery.banner.title'));
            await card.unmount();
            const failedAttempt = getVoiceSessionPresentedAttemptId();
            expect(failedAttempt).toBeTruthy();
            const navigate = vi.fn<(href: unknown) => void>();
            const { VOICE_SETTINGS_PROVIDER_FOCUS_TARGET } = await import('@/voice/settings/voiceSettingsRouteFocus');
            expect(await executeVoiceConversationAction('ui.voice_global.recover', {
                expectedAttempt: failedAttempt,
            }, { navigate })).toMatchObject({ status: 'completed' });
            expect(navigate).toHaveBeenCalledExactlyOnceWith(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET);
            expect(await executeVoiceConversationAction('ui.voice_global.start', {
                target: { kind: 'session', sessionAddress: { serverId: localVoiceHomeId, sessionId: 's1' } },
                expectedAttempt: null,
            }, { navigate })).toMatchObject({ status: 'completed', voice: { status: 'connected' } });
            expect(getVoiceSessionPresentedAttemptId()).not.toBe(failedAttempt);
        } finally {
            unsubscribe();
            await lifecycle.stop();
            setVoiceSessionLifecycleController(null);
        }
    });
});
