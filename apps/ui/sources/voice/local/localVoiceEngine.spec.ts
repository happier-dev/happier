import { describe, expect, it } from 'vitest';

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
        { provider: 'openai_compat', transcript: '  dictated text  ', expectedDraft: 'existing draft dictated text' },
        { provider: 'device', transcript: '  dictated text  ', expectedDraft: 'existing draft dictated text' },
        { provider: 'local_neural', transcript: '  dictated text  ', expectedDraft: 'existing draft dictated text' },
        { provider: 'openai_compat', transcript: '  ', expectedDraft: 'existing draft  ' },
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
                    json: async () => ({ text: transcript }),
                });
            }

            await toggleLocalVoiceTurn('s1');
            expect(submitMessage).not.toHaveBeenCalled();
            expect(getLocalVoiceState()).toMatchObject({ status: 'idle', sessionId: 's1', error: null });

            const { subscribeToVoiceComposerDraft } = await import('./voiceComposerDraft');
            let draft = 'existing draft  ';
            const wrongSession = subscribeToVoiceComposerDraft('s2', () => {
                throw new Error('Dictation was delivered to the wrong session');
            });
            const unsubscribe = subscribeToVoiceComposerDraft('s1', (update) => { draft = update(draft); });
            unsubscribe();
            wrongSession();
            expect(draft).toBe(expectedDraft);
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
