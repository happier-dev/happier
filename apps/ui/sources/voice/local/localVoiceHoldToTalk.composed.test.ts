/** @vitest-environment jsdom */
import { act } from 'react-test-renderer';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import {
    acknowledgeLocalVoicePendingEnqueue,
    emitSpeechRecEvent,
    getStorage,
    localVoiceHomeId,
    localVoicePendingEnqueue,
    localVoiceSpeechTranscription,
    publishLocalVoiceSubmittedUserMessage,
    registerLocalVoiceEngineHarnessHooks,
    speechRecAbort,
    speechRecStart,
    speechRecStop,
    warmLocalVoiceEngineHarnessGraph,
} from './localVoiceEngine.testHarness';

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ settleTimingCallbacks: true }));

const locks = installWebLockManagerMock();
const restoreLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => { restoreLoader(); locks.restore(); });

describe('hold to talk through the Local Voice controls', () => {
    registerLocalVoiceEngineHarnessHooks();

    it.each(['recorded', 'streaming'] as const)('interrupts a pending reply with a new %s hold and discards cancelled capture', async (input) => {
        const storage = await getStorage();
        const settings = storage.getState().settings;
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: {
                    ...local,
                    ...(input === 'streaming' ? { stt: { ...local.stt, provider: 'device' } } : {}),
                    tts: { ...local.tts, autoSpeakReplies: true, provider: 'device' },
                    handsFree: { ...local.handsFree, enabled: true },
                } },
            },
        } } });
        storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
        speechRecStart.mockImplementation(() => {
            emitSpeechRecEvent('start');
            emitSpeechRecEvent('audiostart');
        });
        let stoppingTranscript: string | undefined;
        speechRecStop.mockImplementation(() => {
            if (stoppingTranscript) {
                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: stoppingTranscript, confidence: 1 }] });
                stoppingTranscript = undefined;
            }
            emitSpeechRecEvent('end');
        });
        speechRecAbort.mockImplementation(() => emitSpeechRecEvent('end'));

        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { createDeferred, renderHook } = await import('@/dev/testkit');
        await (await import('@/sync/api/capabilities/serverFeaturesClient')).getServerFeaturesSnapshot();
        registerVoiceAdapters([]);
        const activating = createDeferred<void>();
        const lifecycle = createVoiceSessionLifecycleController({ activateProvider: () => activating.promise });
        setVoiceSessionLifecycleController(lifecycle);
        acknowledgeVoiceSessionRuntimeReady(true);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
        lifecycle.setConfiguredProviderId('local_conversation');
        const { useActiveServerAccountScope } = await import('@/sync/domains/state/storage');
        const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
        const hook = await renderHook(() => {
            const execution = useMountedActionExecution(useActiveServerAccountScope());
            const control = useVoiceAttemptControl({ kind: 'session',
                sessionAddress: { serverId: localVoiceHomeId, sessionId: 's1' },
            });
            return { ...control, isActionCurrent: execution.isCurrent };
        });
        const waitForHoldControl = () => vi.waitFor(() => {
            expect(hook.getCurrent().isActionCurrent()).toBe(true);
            expect(hook.getCurrent().canHoldToTalk).toBe(true);
        });
        const transcription = createDeferred<string>();
        localVoicePendingEnqueue.mockImplementation(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        try {
            await waitForHoldControl();
            const early = hook.getCurrent().beginHoldToTalk();
            expect(early).not.toBeNull();
            await vi.waitFor(() => expect(lifecycle.getSnapshot().status).toBe('connecting'));
            await act(async () => {
                const cancelling = early!.cancel();
                await vi.waitFor(() => expect(lifecycle.getSnapshot().status).toBe('disconnected'));
                registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
                activating.resolve();
                await cancelling;
                expect(await early!.ready).toBe(false);
            });
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(0);
            await waitForHoldControl();
            const held = hook.getCurrent().beginHoldToTalk();
            expect(held).not.toBeNull();
            await act(async () => {
                expect(await held!.ready, JSON.stringify(lifecycle.getSnapshot())).toBe(true);
            });
            const attemptId = hook.getCurrent().publicPresentation.attemptId;
            expect(attemptId).toBeTruthy();
            await act(async () => { await early!.release(); });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', inputHeld: true });
            expect(hook.getCurrent()).toMatchObject({ publicPresentation: { attemptId }, muted: false, canCommitInput: false });
            const capture = (transcript: string) => {
                if (input === 'streaming') {
                    stoppingTranscript = transcript;
                } else {
                    localVoiceSpeechTranscription.mockResolvedValueOnce(transcript);
                }
            };
            if (input === 'recorded') {
                localVoiceSpeechTranscription.mockImplementationOnce(() => transcription.promise);
            } else {
                capture('Check the forecast.');
            }
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(0);
            let released: Promise<void>;
            await act(async () => {
                released = held!.release();
                if (input === 'recorded') {
                    await vi.waitFor(() => expect(localVoiceSpeechTranscription).toHaveBeenCalledTimes(1));
                }
            });
            if (input === 'recorded') {
                expect(lifecycle.getSnapshot()).toMatchObject({ mode: 'transcribing', canHoldToTalk: false });
                expect(lifecycle.getSnapshot().inputHeld).not.toBe(true);
                expect(hook.getCurrent().beginHoldToTalk()).toBeNull();
                await act(async () => { transcription.resolve('Check the forecast.'); });
            }
            await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                sessionId: 's1', body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                    role: 'user', content: { type: 'text', text: 'Check the forecast.' },
                }) } }),
            })));
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'thinking', micMuted: true });
            expect(hook.getCurrent()).toMatchObject({ publicPresentation: { attemptId }, muted: true });

            const interrupting = hook.getCurrent().beginHoldToTalk();
            expect(interrupting).not.toBeNull();
            await act(async () => {
                expect(await interrupting!.ready).toBe(true);
                expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', inputHeld: true });
                capture('Discard the second recording.');
                await interrupting!.cancel();
                await released!;
                await held!.release();
            });
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
            await waitForHoldControl();

            await act(async () => { await hook.getCurrent().onToggleMute(); });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canCommitInput: true });
            const cancelled = hook.getCurrent().beginHoldToTalk();
            expect(cancelled).not.toBeNull();
            await act(async () => {
                expect(await cancelled!.ready).toBe(true);
                capture('Discard these words.');
                await cancelled!.cancel();
                await cancelled!.release();
            });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canCommitInput: true });
            expect(hook.getCurrent()).toMatchObject({ publicPresentation: { attemptId }, muted: false });
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
        } finally {
            transcription.resolve('Check the forecast.');
            activating.resolve();
            await hook.unmount();
            unsubscribe();
            await lifecycle.stop();
            setVoiceSessionLifecycleController(null);
        }
    });
});
