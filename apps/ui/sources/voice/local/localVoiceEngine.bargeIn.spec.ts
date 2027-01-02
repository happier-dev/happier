import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { afterAll } from 'vitest';
import { warmLocalVoiceEngineHarnessGraph } from './localVoiceEngine.testHarness';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';

import {
    emitSpeechRecEvent,
    flushMicrotasks,
    expoSpeechSpeak,
    expoSpeechStop,
    getStorage,
    loadLocalVoiceEngineWithCompatState,
    registerLocalVoiceEngineHarnessHooks,
    speechRecStart,
    speechRecStop,
    localVoicePendingEnqueue,
    localVoiceHomeId,
    acknowledgeLocalVoicePendingEnqueue,
    localVoiceSpeechOutputBoundary,
    publishLocalVoiceAssistantMessage,
    publishLocalVoiceSubmittedUserMessage,
    setLocalVoiceHttpResponder,
    waitForLocalVoiceBoundaryEvent,
    waitForLocalVoiceState,
} from './localVoiceEngine.testHarness';

const REPLY_TEXT = 'the weather today is sunny and warm outside right now';
const INTERRUPTING_TEXT = 'please cancel that and call my mother instead now';

async function registerControlSessionBinding(): Promise<void> {
    const storage = await getStorage();
    storage.__setState({ sessions: {
        ...storage.getState().sessions,
        s1: { id: 's1', serverId: localVoiceHomeId, active: true, updatedAt: Date.now(), metadata: {} },
    } });
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    voiceSessionBindingStore.getState().bind({
        adapterId: 'local_conversation', controlSessionId: 's1', conversationSessionId: 's1',
        conversationSessionAddress: { serverId: localVoiceHomeId, sessionId: 's1' },
        transcriptMode: 'native_session', targetSessionAddress: null, updatedAt: Date.now(),
    });
}

async function driveReplyToSpeaking(handsFree = true, capturedTurn = false) {
    const storage = await getStorage();
    const config = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: {
        ...storage.getState().settings,
        voice: {
            ...storage.getState().settings.voice,
            providerId: 'local_conversation',
            // A typed turn is answered in text unless the person asked to hear every reply.
            spokenReplies: 'always',
            providers: {
                ...storage.getState().settings.voice.providers,
                local_conversation: { schemaVersion: 1, config: {
                    ...config, conversationMode: 'direct_session',
                    handsFree: { ...config.handsFree, enabled: handsFree,
                        endpointing: { silenceMs: 0, minSpeechMs: 0 } },
                    stt: { ...config.stt, provider: 'device' },
                    tts: { ...config.tts, autoSpeakReplies: true, provider: 'device', bargeInEnabled: true },
                } },
            },
        },
    } });
    let finishSpeak: (() => void) | undefined;
    let stopSpeak: (() => void) | undefined;
    // Only native recognition and native playback are replaced. Capture,
    // endpointing, interruption, submission and transcript projection stay real.
    expoSpeechSpeak.mockImplementationOnce((_text, options) => {
        finishSpeak = options.onDone;
        stopSpeak = options.onStopped;
        options.onStart?.();
    });
    expoSpeechStop.mockImplementation(() => stopSpeak?.());
    speechRecStart.mockImplementation(() => emitSpeechRecEvent('audiostart'));
    speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
    localVoicePendingEnqueue.mockImplementation(async request => {
        // The real server commits this input before the Agent replies. Reply
        // admission uses its localId to exclude late-hydrated older answers.
        await publishLocalVoiceSubmittedUserMessage(request);
        await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: `m${localVoicePendingEnqueue.mock.calls.length}`, text: REPLY_TEXT });
        return acknowledgeLocalVoicePendingEnqueue(request);
    });
    const engine = await loadLocalVoiceEngineWithCompatState();
    await engine.toggleLocalVoiceTurn('s1');
    if (capturedTurn) {
        emitFinal('what is the forecast');
    }
    const turnPromise = capturedTurn
        ? engine.commitLocalVoiceInput('s1')
        : engine.sendLocalVoiceAgentTextTurn('s1', 'what is the forecast');
    await Promise.race([
        waitForLocalVoiceState(state => state.status === 'speaking'),
        turnPromise.then(() => {
            throw new Error('Voice turn settled before its held playback started');
        }),
    ]);
    expect(engine.getLocalVoiceState().status).toBe('speaking');
    return { engine, turnPromise, finishSpeak: () => finishSpeak?.(), speakingStartedAt: Date.now() };
}

function emitFinal(transcript: string): void {
    emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
}

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());

describe('local voice engine real-producer barge-in', () => {
    registerLocalVoiceEngineHarnessHooks();

    afterEach(async () => {
        const [engine, { voiceConversationRuntimeMachine }, { voiceSessionBindingStore },
            { __resetVoiceTurnInterruptions }] = await Promise.all([
            import('./localVoiceEngine'),
            import('@/voice/runtime/machine/VoiceConversationRuntimeMachine'),
            import('@/voice/binding/voiceConversationBindingStore'),
            import('@/voice/transcript/voiceTurnInterruption'),
        ]);
        await engine.stopLocalVoiceSession();
        const audioAfterEnd = localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot();
        expect(audioAfterEnd.leaseCount).toBe(0);
        voiceConversationRuntimeMachine.reset();
        __resetVoiceTurnInterruptions();
        for (const binding of voiceSessionBindingStore.getState().list()) {
            voiceSessionBindingStore.getState().unbind(binding.conversationSessionId);
        }
        voiceSessionBindingStore.getState().replacePersistedBindings([]);
        vi.restoreAllMocks();
    });

    it.each([
        { name: 'stop within the echo guard', transcript: 'Stop.', elapsedMs: 100 },
        { name: 'reply echo', transcript: 'the weather today is sunny and warm', elapsedMs: 5_000 },
        { name: 'protected-head speech', transcript: INTERRUPTING_TEXT, elapsedMs: 300 },
        { name: 'backchannel', transcript: 'yeah', elapsedMs: 5_000 },
    ])('suppresses $name and rearms the real recognizer without stopping playback', async ({ transcript, elapsedMs }) => {
        const handle = await driveReplyToSpeaking();
        const readClock = Date.now.bind(Date);
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => readClock() + elapsedMs);
        emitFinal(transcript);
        await waitForLocalVoiceBoundaryEvent('recognizer-start', 2);
        expect(speechRecStart).toHaveBeenCalledTimes(2);
        clock.mockRestore();
        expect(expoSpeechStop).not.toHaveBeenCalled();
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
        expect(handle.engine.getLocalVoiceState().status).toBe('speaking');
        handle.finishSpeak();
        await handle.turnPromise;
    }, 180_000);

    it('marks the exact persisted assistant turn interrupted and submits the real captured utterance', async () => {
        await registerControlSessionBinding();
        const handle = await driveReplyToSpeaking();
        const { isVoiceTurnInterrupted } = await import('@/voice/transcript/voiceTurnInterruption');
        const readClock = Date.now.bind(Date);
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => readClock() + 5_000);
        emitFinal(INTERRUPTING_TEXT);
        await handle.turnPromise;
        expect(isVoiceTurnInterrupted('m1', 's1')).toBe(true);
        clock.mockRestore();
        await waitForLocalVoiceBoundaryEvent('pending-enqueue', 2);
        expect(localVoicePendingEnqueue).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1', body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: INTERRUPTING_TEXT },
            }) } }),
        }));
        expect(expoSpeechStop).toHaveBeenCalled();
        await waitForLocalVoiceBoundaryEvent('speech', 2);
        await waitForLocalVoiceState(state => state.status === 'recording');
    }, 180_000);

    it('stops in the protected head and submits the captured correction', async () => {
        const handle = await driveReplyToSpeaking();
        const correction = 'Stop and change it to Tuesday.';
        const readClock = Date.now.bind(Date);
        vi.spyOn(Date, 'now').mockImplementation(() => readClock() + 300);
        emitFinal(correction);
        await waitForLocalVoiceBoundaryEvent('recognizer-start', 2);
        expect(expoSpeechStop).toHaveBeenCalled();
        await handle.turnPromise;
        await waitForLocalVoiceBoundaryEvent('pending-enqueue', 2);
        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: correction },
            }) } }),
        }));
        await waitForLocalVoiceState(state => state.status === 'recording');
    }, 180_000);

    it.each([false, true])('consumes Stop and rearms without another request (speaking=%s)', async (speaking) => {
        const handle = await driveReplyToSpeaking();
        if (speaking) {
            const readClock = Date.now.bind(Date);
            vi.spyOn(Date, 'now').mockImplementation(() => readClock() + 300);
        } else {
            handle.finishSpeak();
            await handle.turnPromise;
            await waitForLocalVoiceState(state => state.status === 'recording');
        }
        emitFinal('Stop.');
        await waitForLocalVoiceBoundaryEvent('recognizer-start', 2);
        if (speaking) expect(expoSpeechStop).toHaveBeenCalled();
        await waitForLocalVoiceState(state => state.status === 'recording');
        expect(handle.engine.getLocalVoiceState().status).toBe('recording');
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
    }, 180_000);

    it('leaves the persisted assistant turn complete when native playback finishes normally', async () => {
        await registerControlSessionBinding();
        const handle = await driveReplyToSpeaking();
        const { isVoiceTurnInterrupted } = await import('@/voice/transcript/voiceTurnInterruption');
        handle.finishSpeak();
        await handle.turnPromise;
        expect(isVoiceTurnInterrupted('m1', 's1')).toBe(false);
        expect(expoSpeechStop).not.toHaveBeenCalled();
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
    }, 180_000);

    it('announces in order, only after the reply and the person have finished', async () => {
        await registerControlSessionBinding();
        const handle = await driveReplyToSpeaking(false, true);
        const spoken = () => expoSpeechSpeak.mock.calls.map(([text]) => text);
        handle.engine.announceLocalVoiceAgentAssistantText('s1', 'The first Run finished.');
        handle.engine.announceLocalVoiceAgentAssistantText('s1', 'The second Run finished.');
        await flushMicrotasks(50);
        expect(spoken()).toEqual([REPLY_TEXT]);
        expect(expoSpeechStop).not.toHaveBeenCalled();

        emitSpeechRecEvent('result', { isFinal: false, results: [{ transcript: INTERRUPTING_TEXT, confidence: 0.9 }] });
        handle.finishSpeak();
        await handle.turnPromise;
        await flushMicrotasks(50);
        expect(spoken()).toEqual([REPLY_TEXT]);

        emitFinal(INTERRUPTING_TEXT);
        await flushMicrotasks(50);
        expect(spoken()).toEqual([REPLY_TEXT]);
        await handle.engine.commitLocalVoiceInput('s1');
        await waitForLocalVoiceBoundaryEvent('speech', 4);
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2);
        expect(spoken()).toEqual([REPLY_TEXT, REPLY_TEXT, 'The first Run finished.', 'The second Run finished.']);
        await waitForLocalVoiceState(state => state.status === 'recording');
    }, 180_000);

    it.each([true, false])('obeys full Stop for a late answer queued during playback (%s)', async stop => {
        await registerControlSessionBinding();
        const handle = await driveReplyToSpeaking(false, true);
        const [{ voiceHooks }, { captureActiveServerAccountScopeLifetime }, store, registry] = await Promise.all([
            import('@/voice/context/voiceHooks'),
            import('@/sync/domains/scope/activeServerAccountScope'),
            import('@/voice/session/voiceSessionStore'),
            import('@/voice/session/voiceAdapterRegistry'),
        ]);
        const adapter = registry.getVoiceAdapterRegistry().get('local_conversation');
        if (!adapter) throw new Error('Expected the Local adapter');
        // Give the direct Voice harness the same announcement channel as the Voice Agent.
        registry.registerVoiceAdapters([{ ...adapter, resolveContextChannel: () => ({
            hostAuthoredContext: 'session_context', sendContextualUpdate() {}, sendTextMessage() {},
            announceAssistantText: (text, admit, answer) =>
                handle.engine.announceLocalVoiceAgentAssistantText('s1', text, admit, undefined, answer),
        }) }]);
        const account = captureActiveServerAccountScopeLifetime();
        if (!account) throw new Error('Expected the active Voice Account');
        store.setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 's1',
            status: 'connected', mode: 'speaking', canStop: true }, null,
        { accountScope: account.scope, targetSessionAddress: null, conversationScope: null });
        const signal = store.readVoiceSessionDeferredReplyStopSignal('s1');
        if (!signal) throw new Error('Expected the call’s full Stop signal');
        const address = { serverId: localVoiceHomeId, sessionId: 's1' };
        const localId = 'queued-answer-input';
        const lateAnswer = 'The migration passed.';
        const fence = 'The disk check passed.';
        const spoken = () => expoSpeechSpeak.mock.calls.map(([text]) => text);
        setLocalVoiceHttpResponder(request => {
            if (request.path === `/v2/sessions/s1/messages/by-local-id/${localId}`) {
                return Response.json({ message: {
                    id: localId, seq: 100, localId, createdAt: 1, updatedAt: 1, acceptedTurnId: 'late-turn',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Check the migration' } } },
                    turn: { turnId: 'late-turn', status: 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
                        transcriptAnchors: { startUserMessageSeq: 100, endSeqInclusive: 101, finalAssistantMessageSeq: 101 } },
                } });
            }
            if (request.path === '/v1/sessions/s1/messages' && request.url.searchParams.get('afterSeq') === '99') {
                return Response.json({ hasMore: false, nextAfterSeq: null, messages: [{
                    id: 'queued-answer', seq: 101, localId: null, sidechainId: null, createdAt: 2, updatedAt: 2,
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'text', text: lateAnswer } } } },
                }] });
            }
        });
        try {
            voiceHooks.trackSessionMessageSend(address, account, signal)({ status: 'accepted', localId });
            await voiceHooks.onReady(address);
            handle.engine.announceLocalVoiceAgentAssistantText('s1', fence);
            expect(spoken()).toEqual([REPLY_TEXT]);
            if (stop) await store.stopVoiceSessionSharedWork();
            expect(signal.aborted).toBe(stop);
            handle.finishSpeak();
            await handle.turnPromise;
            await vi.waitFor(() => expect(spoken()).toContain(fence));
            expect(spoken()).toEqual(stop ? [REPLY_TEXT, fence] : [REPLY_TEXT, expect.stringContaining(lateAnswer), fence]);
        } finally {
            voiceHooks.onVoiceStopped();
            handle.finishSpeak();
            await handle.turnPromise;
        }
    }, 180_000);

    it('speaks fresh announcements once after Stop and Start while the old send is still pending', async () => {
        await registerControlSessionBinding();
        const handle = await driveReplyToSpeaking(false, true);
        handle.finishSpeak();
        await handle.turnPromise;
        const oldSend = createDeferred<void>();
        const entered = createDeferred<void>();
        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            entered.resolve();
            await oldSend.promise;
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        const { engine } = handle;
        emitFinal('What about tomorrow?');
        const sending = engine.commitLocalVoiceInput('s1');
        const same = 'The first Run finished.';
        const another = 'The second Run finished.';
        const spoken = () => expoSpeechSpeak.mock.calls.map(([text]) => text);
        try {
            await entered.promise;
            engine.announceLocalVoiceAgentAssistantText('s1', same);
            await flushMicrotasks(10);
            expect(spoken()).toEqual([REPLY_TEXT]);
            await engine.stopLocalVoiceSession();
            await engine.toggleLocalVoiceTurn('s1');
            engine.announceLocalVoiceAgentAssistantText('s1', same, () => true);
            engine.announceLocalVoiceAgentAssistantText('s1', another);
            await vi.waitFor(() => expect(spoken()).toEqual([REPLY_TEXT, same, another]));
        } finally {
            oldSend.resolve();
            await sending;
        }
        expect(spoken()).toEqual([REPLY_TEXT, same, another]);
    }, 180_000);

    it.each([false, true])('preserves correction across playback completion with hands-free %s', async (handsFree) => {
        const handle = await driveReplyToSpeaking(handsFree, !handsFree);
        emitSpeechRecEvent('result', { isFinal: false, results: [{ transcript: INTERRUPTING_TEXT, confidence: 0.9 }] });
        handle.finishSpeak();
        await handle.turnPromise;

        // Partial recognition is not an endpoint. Playback completion must leave
        // the same capture listening, so manual Send and a later endpoint work.
        expect(handle.engine.getLocalVoiceState()).toMatchObject({ sessionId: 's1', status: 'recording' });
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
        emitFinal(INTERRUPTING_TEXT);
        if (!handsFree) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
            await handle.engine.commitLocalVoiceInput('s1');
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2);
        }
        await waitForLocalVoiceBoundaryEvent('pending-enqueue', 2);
        expect(localVoicePendingEnqueue).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1', body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: INTERRUPTING_TEXT },
            }) } }),
        }));
        await waitForLocalVoiceBoundaryEvent('speech', 2);
        await waitForLocalVoiceState(state => state.status === 'recording');
    }, 180_000);
});
