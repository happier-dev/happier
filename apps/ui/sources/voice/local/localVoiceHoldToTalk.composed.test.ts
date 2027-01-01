/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { AppState } from '@/dev/reactNativeStub';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import {
    acknowledgeLocalVoicePendingEnqueue,
    emitSpeechRecEvent,
    getStorage,
    localVoiceHomeId,
    localVoicePendingEnqueue,
    localVoiceSpeechTranscription,
    nativeMicRequestPermissionsAsync,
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
const restoreAppState = reactNativeWebAppState.install(AppState);
const restoreLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => { restoreLoader(); restoreAppState(); locks.restore(); });

describe('hold to talk through the Local Voice controls', () => {
    registerLocalVoiceEngineHarnessHooks();

    it.each(['pending', 'capturing'] as const)('cancels the Companion hold on host focus loss while %s', async (phase) => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const local = readLocalConversationVoiceSettings(voice);
        storage.setState(state => ({
            settings: { ...state.settings, voice: {
                ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                    local_conversation: { schemaVersion: 1, config: {
                        ...local, stt: { ...local.stt, provider: 'device' },
                    } },
                },
            } },
            localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true },
        }));
        let listening = false;
        speechRecStart.mockImplementation(() => {
            listening = true;
            emitSpeechRecEvent('start');
            emitSpeechRecEvent('audiostart');
        });
        let transcript = 'Discard these words.';
        speechRecStop.mockImplementation(() => {
            listening = false;
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 1 }] });
            emitSpeechRecEvent('end');
        });
        speechRecAbort.mockImplementation(() => {
            listening = false;
            emitSpeechRecEvent('end');
        });
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { VoiceCompanionSection } = await import('@/components/voice/presence/VoiceCompanionSection');
        const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
        const { createDeferred, renderScreen } = await import('@/dev/testkit');
        const { readHostActivelyFocused } = await import('@/utils/runtime/useHostActivelyViewed');
        await (await import('@/sync/api/capabilities/serverFeaturesClient')).getServerFeaturesSnapshot();
        registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
        const lifecycle = createVoiceSessionLifecycleController();
        setVoiceSessionLifecycleController(lifecycle);
        acknowledgeVoiceSessionRuntimeReady(true);
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
        lifecycle.setConfiguredProviderId('local_conversation');
        const permission = createDeferred<{ granted: true; canAskAgain: true }>();
        const grant = { granted: true, canAskAgain: true } as const;
        await lifecycle.toggle({ serverId: localVoiceHomeId, sessionId: 's1' }, undefined, true);
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
        const tracker = createNearViewportTracker({ quantum: 44, initialViewportHeight: 768 });
        const screen = await renderScreen(createElement(VoiceCompanionSection, { tracker }));
        const holdId = 'voice-companion-section-glance-hold';
        const pressHold = () => act(async () => {
            const button = screen.findByTestId(holdId)!;
            button.props.onPressIn();
            button.props.onLongPress();
        });
        const releaseHold = () => act(async () => screen.findByTestId(`${holdId}-gesture`)!.props.onTouchEnd());
        try {
            await act(async () => {
                screen.findHostByTestId('voice-companion-section-presentation')!.props.onLayout({
                    nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 240 } },
                });
            });
            expect(readHostActivelyFocused()).toBe(true);
            const permissionCalls = nativeMicRequestPermissionsAsync.mock.calls.length;
            if (phase === 'pending') nativeMicRequestPermissionsAsync.mockReturnValueOnce(permission.promise);
            await pressHold();
            if (phase === 'pending') {
                await vi.waitFor(() => expect(nativeMicRequestPermissionsAsync).toHaveBeenCalledTimes(permissionCalls + 1));
                expect(speechRecStart).not.toHaveBeenCalled();
            } else {
                await act(async () => vi.waitFor(() => expect(lifecycle.getSnapshot().inputHeld).toBe(true)));
                expect(speechRecStart).toHaveBeenCalledTimes(1);
                expect(listening).toBe(true);
            }

            const lateTouchEnd = screen.findByTestId(`${holdId}-gesture`)!.props.onTouchEnd;
            await act(async () => { reactNativeWebAppState.emit('background'); });
            expect(readHostActivelyFocused()).toBe(false);
            await act(async () => { permission.resolve(grant); });
            await act(async () => vi.waitFor(() => {
                expect(lifecycle.getSnapshot().inputHeld).not.toBe(true);
                expect(lifecycle.getSnapshot().micMuted).toBe(true);
                expect(listening).toBe(false);
            }));
            const startedBeforeFocusLoss = phase === 'pending' ? 0 : 1;
            expect(speechRecStart).toHaveBeenCalledTimes(startedBeforeFocusLoss);
            await act(async () => lateTouchEnd());
            expect(localVoicePendingEnqueue).not.toHaveBeenCalled();

            await act(async () => { reactNativeWebAppState.emit('active'); });
            transcript = 'Use the microphone again.';
            await pressHold();
            await act(async () => vi.waitFor(() => expect(lifecycle.getSnapshot().inputHeld).toBe(true)));
            expect(speechRecStart).toHaveBeenCalledTimes(startedBeforeFocusLoss + 1);
            await releaseHold();
            await act(async () => vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                sessionId: 's1', body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                    role: 'user', content: { type: 'text', text: 'Use the microphone again.' },
                }) } }),
            }))));
        } finally {
            permission.resolve(grant);
            await screen.unmount();
            reactNativeWebAppState.emit('active');
            unsubscribe();
            await lifecycle.stop(lifecycle.getSnapshot().sessionId ?? '');
            setVoiceSessionLifecycleController(null);
        }
    });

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
