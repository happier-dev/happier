import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';

import {
    emitSpeechRecEvent,
    getStorage,
    registerLocalVoiceEngineHarnessHooks,
    submitMessage,
    setPlatformOs,
    speechRecAbort,
    speechRecStart,
    speechRecStop,
    speechRecRequestPermissionsAsync,
} from './localVoiceEngine.testHarness';

type CallCountSpy = {
    mock: {
        calls: unknown[][];
    };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForCallCount = async (spy: CallCountSpy, expectedCount: number, timeoutMs = 500, pollMs = 5) => {
    const deadline = Date.now() + timeoutMs;

    while (spy.mock.calls.length < expectedCount) {
        if (Date.now() >= deadline) {
            throw new Error(`Timed out waiting for ${expectedCount} calls; saw ${spy.mock.calls.length}`);
        }

        await sleep(pollMs);
    }
};

describe('local voice engine device STT (experimental)', () => {
    registerLocalVoiceEngineHarnessHooks();

    it('supports provider-based device STT settings', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_direct',
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_direct: {
                            ...storage.getState().settings.voice.adapters.local_direct,
                            stt: {
                                provider: 'device',
                                openaiCompat: { baseUrl: null, apiKey: null, model: 'whisper-1' },
                                googleGemini: { apiKey: null, model: 'gemini-2.0-flash-lite', language: null },
                            },
                            tts: {
                                ...storage.getState().settings.voice.adapters.local_direct.tts,
                                autoSpeakReplies: false,
                            },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState().status).toBe('recording');
        expect(speechRecStart).toHaveBeenCalled();
    });

    it('sends recognized text without requiring an STT endpoint', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_direct',
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_direct: {
                            ...storage.getState().settings.voice.adapters.local_direct,
                            stt: {
                                ...storage.getState().settings.voice.adapters.local_direct.stt,
                                useDeviceStt: true,
                                baseUrl: null,
                            },
                            tts: {
                                ...storage.getState().settings.voice.adapters.local_direct.tts,
                                autoSpeakReplies: false,
                            },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState().status).toBe('recording');
        expect(speechRecStart).toHaveBeenCalled();

        // Simulate native/web recognition delivering a final result before stop.
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'hello from device stt', confidence: 0.9, segments: [] }] });

        const stopPromise = toggleLocalVoiceTurn('s1');

        // Stop should request recognizer stop; engine resolves once `end` fires.
        expect(speechRecStop).toHaveBeenCalled();
        emitSpeechRecEvent('end', {});

        await stopPromise;

        expect(submitMessage).toHaveBeenCalledWith('s1', 'hello from device stt', undefined, undefined, {
            callerSurface: 'voice_turn',
            forceImmediate: true,
        });
        expect((globalThis.fetch as any).mock.calls.length).toBe(0);
    });

    it('does not request speech recognition permissions on web (requestPermissionsAsync is noisy there)', async () => {
        setPlatformOs('web');

        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_direct',
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_direct: {
                            ...storage.getState().settings.voice.adapters.local_direct,
                            stt: {
                                ...storage.getState().settings.voice.adapters.local_direct.stt,
                                useDeviceStt: true,
                                baseUrl: null,
                            },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState().status).toBe('recording');
        expect(speechRecStart).toHaveBeenCalled();
        expect(speechRecRequestPermissionsAsync).not.toHaveBeenCalled();
    });

    it('does not request speech recognition permissions when running in a DOM environment, even if Platform.OS is surprising', async () => {
        setPlatformOs('ios');

        const previousWindow = (globalThis as any).window;
        const previousDocument = (globalThis as any).document;
        (globalThis as any).window = {};
        (globalThis as any).document = {};

        try {
            const storage = await getStorage();
            storage.__setState({
                settings: {
                    ...storage.getState().settings,
                    voice: {
                        ...storage.getState().settings.voice,
                        providerId: 'local_direct',
                        adapters: {
                            ...storage.getState().settings.voice.adapters,
                            local_direct: {
                                ...storage.getState().settings.voice.adapters.local_direct,
                                stt: {
                                    ...storage.getState().settings.voice.adapters.local_direct.stt,
                                    useDeviceStt: true,
                                    baseUrl: null,
                                },
                            },
                        },
                    },
                },
            });

            const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
            await toggleLocalVoiceTurn('s1');
            expect(getLocalVoiceState().status).toBe('recording');
            expect(speechRecStart).toHaveBeenCalled();
            expect(speechRecRequestPermissionsAsync).not.toHaveBeenCalled();
        } finally {
            (globalThis as any).window = previousWindow;
            (globalThis as any).document = previousDocument;
        }
    });

    it.each([
        { delivery: 'send', hangUp: false },
        { delivery: 'composer', hangUp: false },
        { delivery: 'send', hangUp: true },
        { delivery: 'composer', hangUp: true },
    ] as const)('hands-free device listening with $delivery delivery and hang-up=$hangUp', async ({ delivery, hangUp }) => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_conversation',
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_conversation: {
                            ...storage.getState().settings.voice.adapters.local_conversation,
                            transcriptDelivery: delivery,
                            stt: {
                                ...storage.getState().settings.voice.adapters.local_conversation.stt,
                                provider: 'device',
                                baseUrl: null,
                            },
                            tts: {
                                ...storage.getState().settings.voice.adapters.local_conversation.tts,
                                autoSpeakReplies: false,
                            },
                            handsFree: {
                                ...storage.getState().settings.voice.adapters.local_conversation.handsFree,
                                enabled: true,
                                endpointing: { silenceMs: 0, minSpeechMs: 0 },
                            },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState, stopLocalVoiceSession } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState().status).toBe('recording');
        expect(speechRecStart).toHaveBeenCalledTimes(1);
        const permission = createDeferred<{ granted: boolean }>();
        if (hangUp) speechRecRequestPermissionsAsync.mockImplementationOnce(() => permission.promise);

        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'hands free message', confidence: 0.9, segments: [] }] });
        await waitForCallCount(speechRecStop, 1);
        expect(speechRecStop).toHaveBeenCalledTimes(1);
        emitSpeechRecEvent('end', {});

        if (hangUp) {
            await vi.waitFor(() => expect(speechRecRequestPermissionsAsync).toHaveBeenCalledTimes(2));
            const stopping = stopLocalVoiceSession();
            permission.resolve({ granted: true });
            await stopping;
            expect(speechRecStart).toHaveBeenCalledTimes(1);
            expect(getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: null });
        } else {
            await waitForCallCount(speechRecStart, 2);
        }
        if (delivery === 'composer') {
            const { subscribeToVoiceComposerDraft } = await import('./voiceComposerDraft');
            let draft = 'existing';
            const unsubscribe = subscribeToVoiceComposerDraft('s1', (update) => { draft = update(draft); });
            unsubscribe();
            expect(draft).toBe('existing hands free message');
            expect(submitMessage).not.toHaveBeenCalled();
        } else {
            expect(submitMessage).toHaveBeenCalledWith('s1', 'hands free message', undefined, undefined, {
                callerSurface: 'voice_turn',
                forceImmediate: true,
            });
        }
        if (hangUp) return;
        expect(speechRecStart).toHaveBeenCalledTimes(2);
        expect(getLocalVoiceState().status).toBe('recording');
        const { createLocalConversationVoiceAdapter } = await import('../adapters/localConversation/localConversationAdapter');
        const adapter = createLocalConversationVoiceAdapter();
        expect(adapter.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', sessionId: 's1' });
        if (delivery === 'composer') {
            speechRecStop.mockImplementationOnce(() => emitSpeechRecEvent('end'));
            await toggleLocalVoiceTurn('s1');
            expect(speechRecStart).toHaveBeenCalledTimes(2);
            expect(adapter.getSnapshot()).toMatchObject({ status: 'disconnected', mode: 'idle', sessionId: null });
        }
    });

    it('manual toggle while hands-free recording stops recognition and disables loop', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_direct',
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_direct: {
                            ...storage.getState().settings.voice.adapters.local_direct,
                            stt: {
                                ...storage.getState().settings.voice.adapters.local_direct.stt,
                                useDeviceStt: true,
                                baseUrl: null,
                            },
                            tts: {
                                ...storage.getState().settings.voice.adapters.local_direct.tts,
                                autoSpeakReplies: false,
                            },
                            handsFree: {
                                ...storage.getState().settings.voice.adapters.local_direct.handsFree,
                                enabled: true,
                                endpointing: { silenceMs: 0, minSpeechMs: 0 },
                            },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState().status).toBe('recording');

        const stopPromise = toggleLocalVoiceTurn('s1');
        expect(speechRecStop).toHaveBeenCalledTimes(1);
        emitSpeechRecEvent('end', {});
        await stopPromise;

        expect(getLocalVoiceState().status).toBe('idle');
        expect(speechRecStart).toHaveBeenCalledTimes(1);
        expect(speechRecAbort).not.toHaveBeenCalled();
    });

    it('hangs up during device transcription without stopping the recognizer twice', async () => {
        const storage = await getStorage();
        const { settings } = storage.getState();
        const { voice } = settings;
        const { local_conversation } = voice.adapters;
        storage.__setState({
            settings: {
                ...settings,
                voice: {
                    ...voice,
                    adapters: {
                        ...voice.adapters,
                        local_conversation: {
                            ...local_conversation,
                            transcriptDelivery: 'composer',
                            stt: { ...local_conversation.stt, provider: 'device' },
                        },
                    },
                },
            },
        });
        const { toggleLocalVoiceTurn, stopLocalVoiceSession, getLocalVoiceState } = await import('./localVoiceEngine');
        const { subscribeToVoiceComposerDraft } = await import('./voiceComposerDraft');
        let draft = 'existing';
        const unsubscribe = subscribeToVoiceComposerDraft('s1', (update) => { draft = update(draft); });
        try {
            await toggleLocalVoiceTurn('s1');
            emitSpeechRecEvent('result', { results: [{ transcript: 'discarded' }] });
            const transcribing = toggleLocalVoiceTurn('s1');
            const hangingUp = stopLocalVoiceSession();
            emitSpeechRecEvent('end');

            await Promise.all([transcribing, hangingUp]);
            expect(speechRecStop).toHaveBeenCalledTimes(1);
            expect(getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: null });
            expect(draft).toBe('existing');
            expect(submitMessage).not.toHaveBeenCalled();
        } finally {
            unsubscribe();
        }
    });

    it('waits for configured silence window before auto-stopping a hands-free turn', async () => {
        const storage = await getStorage();
        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_direct',
                    adapters: {
                        ...storage.getState().settings.voice.adapters,
                        local_direct: {
                            ...storage.getState().settings.voice.adapters.local_direct,
                            stt: {
                                ...storage.getState().settings.voice.adapters.local_direct.stt,
                                useDeviceStt: true,
                                baseUrl: null,
                            },
                            tts: {
                                ...storage.getState().settings.voice.adapters.local_direct.tts,
                                autoSpeakReplies: false,
                            },
                            handsFree: {
                                ...storage.getState().settings.voice.adapters.local_direct.handsFree,
                                enabled: true,
                                endpointing: { silenceMs: 10, minSpeechMs: 0 },
                            },
                        },
                    },
                },
            },
        });

        const { toggleLocalVoiceTurn } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'timed hands free', confidence: 0.9, segments: [] }] });
        expect(speechRecStop).not.toHaveBeenCalled();

        await sleep(5);
        expect(speechRecStop).not.toHaveBeenCalled();

        await waitForCallCount(speechRecStop, 1);
        expect(speechRecStop).toHaveBeenCalledTimes(1);
        emitSpeechRecEvent('end', {});

        await waitForCallCount(submitMessage, 1);
        expect(submitMessage).toHaveBeenCalledWith('s1', 'timed hands free', undefined, undefined, {
            callerSurface: 'voice_turn',
            forceImmediate: true,
        });
    });
});
