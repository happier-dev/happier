/** @vitest-environment jsdom */
import { act } from 'react-test-renderer';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import {
    emitSpeechRecEvent,
    getStorage,
    localVoiceHomeId,
    localVoicePendingEnqueue,
    localVoiceSpeechTranscription,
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

    it.each(['recorded', 'streaming'] as const)('sends one %s turn on release and discards a cancelled turn', async (input) => {
        const storage = await getStorage();
        const settings = storage.getState().settings;
        const voice = settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: {
            ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: {
                    ...local,
                    ...(input === 'streaming' ? { stt: { ...local.stt, provider: 'device' } } : {}),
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
        try {
            await waitForHoldControl();
            const early = hook.getCurrent().beginHoldToTalk();
            expect(early).not.toBeNull();
            await vi.waitFor(() => expect(lifecycle.getSnapshot().status).toBe('connecting'));
            await act(async () => {
                const releasing = early!.release();
                await vi.waitFor(() => expect(lifecycle.getSnapshot().status).toBe('disconnected'));
                registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
                activating.resolve();
                await releasing;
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
            expect(hook.getCurrent()).toMatchObject({ muted: false, canCommitInput: false });
            const capture = (transcript: string) => {
                if (input === 'streaming') {
                    stoppingTranscript = transcript;
                } else {
                    localVoiceSpeechTranscription.mockResolvedValueOnce(transcript);
                }
            };
            await act(async () => { capture('Check the forecast.'); });
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(0);
            await act(async () => { await held!.release(); await held!.release(); });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
            expect(hook.getCurrent()).toMatchObject({ publicPresentation: { attemptId }, muted: true });
            expect(localVoicePendingEnqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                sessionId: 's1', body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                    role: 'user', content: { type: 'text', text: 'Check the forecast.' },
                }) } }),
            }));
            const { voiceConversationRuntimeMachine: machine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
            const controlSessionId = lifecycle.getSnapshot().sessionId!;
            for (const phase of ['thinking', 'speaking'] as const) {
                await act(async () => {
                    if (phase === 'thinking') machine.transitionToThinking({ controlSessionId });
                    else machine.transitionToSpeaking({ controlSessionId });
                });
                expect(lifecycle.getSnapshot().mode).toBe(phase);
                const interrupting = hook.getCurrent().beginHoldToTalk();
                expect(interrupting).not.toBeNull();
                await act(async () => {
                    expect(await interrupting!.ready).toBe(true);
                    expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', inputHeld: true });
                    await interrupting!.cancel();
                });
                expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
            }
            await act(async () => { machine.transitionToConnected({ controlSessionId }); });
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
            activating.resolve();
            await hook.unmount();
            unsubscribe();
            await lifecycle.stop();
            setVoiceSessionLifecycleController(null);
        }
    });
});
