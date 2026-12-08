import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';

import {
    emitSpeechRecEvent,
    getStorage,
    sherpaStreamingFinish,
    speechRecStop,
    registerLocalVoiceEngineHarnessHooks,
    submitMessage,
} from './localVoiceEngine.testHarness';

describe('local voice engine (turn-based) smoke', () => {
    registerLocalVoiceEngineHarnessHooks();

    it('sends a recorded transcript on stop when transcript delivery is missing', async () => {
        (globalThis.fetch as any).mockResolvedValueOnce({
            ok: true,
            json: async () => ({ text: 'hello world' }),
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');

        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState().status).toBe('recording');

        await toggleLocalVoiceTurn('s1');
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(submitMessage).toHaveBeenCalledWith('s1', 'hello world', undefined, undefined, {
            callerSurface: 'voice_turn',
            forceImmediate: true,
        });
        // After a turn completes, the local voice session remains active (ready for another turn)
        // until the user explicitly hangs up.
        expect(getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: 's1' });
    }, 120_000);

    it.each([
        { provider: 'openai_compat', transcript: '  dictated text  ', expectedDraft: 'existing draft\n  dictated text' },
        { provider: 'google_gemini', transcript: '  dictated text  ', expectedDraft: 'existing draft\n  dictated text' },
        { provider: 'device', transcript: '  dictated text  ', expectedDraft: 'existing draft\n  dictated text' },
        { provider: 'local_neural', transcript: '  dictated text  ', expectedDraft: 'existing draft\n  dictated text' },
        { provider: 'openai_compat', transcript: '  ', expectedDraft: 'existing draft\n  ' },
    ])(
        'handles $provider dictation "$transcript" in the target session draft without submitting a turn',
        async ({ provider, transcript, expectedDraft }) => {
            const storage = await getStorage();
            const { settings } = storage.getState();
            const config = settings.voice.adapters.local_conversation;
            storage.__setState({
                settings: {
                    ...settings,
                    voice: {
                        ...settings.voice,
                        adapters: {
                            ...settings.voice.adapters,
                            local_conversation: {
                                ...config,
                                transcriptDelivery: 'composer',
                                stt: {
                                    ...config.stt,
                                    provider,
                                    googleGemini: { apiKey: 'fixture-key' },
                                    localNeural: { assetId: 'dummy-pack', language: null },
                                },
                            },
                        },
                    },
                },
            });

            const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
            await toggleLocalVoiceTurn('s1');
            if (provider === 'device') {
                emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 1, segments: [] }] });
                speechRecStop.mockImplementationOnce(() => emitSpeechRecEvent('end'));
            } else if (provider === 'local_neural') {
                sherpaStreamingFinish.mockResolvedValueOnce({ text: transcript });
            } else {
                (globalThis.fetch as any).mockResolvedValueOnce({
                    ok: true,
                    json: async () => provider === 'google_gemini'
                        ? { candidates: [{ content: { parts: [{ text: transcript }] } }] }
                        : { text: transcript },
                });
            }

            await toggleLocalVoiceTurn('s1');
            expect(submitMessage).not.toHaveBeenCalled();

            const { subscribeToVoiceComposerDraft } = await import('./voiceComposerDraft');
            let draft = 'existing draft\n  ';
            const wrongSession = subscribeToVoiceComposerDraft('s2', () => {
                throw new Error('Dictation was delivered to the wrong session');
            });
            const unsubscribe = subscribeToVoiceComposerDraft('s1', (update) => { draft = update(draft); });
            unsubscribe();
            wrongSession();
            expect(draft).toBe(expectedDraft);
            expect(getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: null, error: null });
            const { createLocalConversationVoiceAdapter } = await import('../adapters/localConversation/localConversationAdapter');
            expect(createLocalConversationVoiceAdapter().getSnapshot()).toMatchObject({
                status: 'disconnected', mode: 'idle', sessionId: null,
            });
        },
    );

    it.each(['replaced', 'aborted', 'hung up'] as const)(
        'handles a pending composer transcript when the voice turn is %s',
        async (end) => {
            const storage = await getStorage();
            const { settings } = storage.getState();
            storage.__setState({
                settings: {
                    ...settings,
                    voice: {
                        ...settings.voice,
                        adapters: {
                            ...settings.voice.adapters,
                            local_conversation: {
                                ...settings.voice.adapters.local_conversation,
                                transcriptDelivery: 'composer',
                            },
                        },
                    },
                },
            });
            const { toggleLocalVoiceTurn, abortLocalVoiceTurn, stopLocalVoiceSession, getLocalVoiceState } =
                await import('./localVoiceEngine');
            const { patchLocalVoiceState } = await import('./localVoiceState');
            const { subscribeToVoiceComposerDraft } = await import('./voiceComposerDraft');
            const transcript = createDeferred<{ text: string }>();
            vi.mocked(globalThis.fetch).mockResolvedValueOnce({
                ok: true,
                json: () => transcript.promise,
            } as Response);

            await toggleLocalVoiceTurn('s1');
            const stopping = toggleLocalVoiceTurn('s1');
            await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));

            if (end === 'replaced') {
                patchLocalVoiceState({ status: 'recording', sessionId: 's2' });
            } else if (end === 'aborted') {
                await abortLocalVoiceTurn('s1');
            } else {
                await stopLocalVoiceSession();
            }
            const current = getLocalVoiceState();
            transcript.resolve({ text: 'dictated' });
            await stopping;

            let draft = 'existing';
            const unsubscribe = subscribeToVoiceComposerDraft('s1', (update) => { draft = update(draft); });
            unsubscribe();
            expect(draft).toBe(end === 'replaced' ? 'existing dictated' : 'existing');
            expect(getLocalVoiceState()).toEqual(current);
            expect(submitMessage).not.toHaveBeenCalled();
        },
    );

    it('does not start a local voice turn while realtime voice is connected', async () => {
        const storage = await getStorage();
        storage.__setState({ realtimeStatus: 'connected' });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await import('./localVoiceEngine');
        await toggleLocalVoiceTurn('s1');

        // Local voice should not start recording while a realtime call is active.
        expect(getLocalVoiceState().status).toBe('idle');
    });
});
