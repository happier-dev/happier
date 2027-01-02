import { describe, expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import type { VoiceRoleReadiness } from '@/voice/registry/readiness';
import { deriveVoiceSetupFacts, readVoiceSetupTryTurn } from './voiceSetupFacts';
import { VoiceAgentTurnV1Schema } from '@happier-dev/protocol/messages/structured/voiceAgentTurnV1';

import { createCanonicalVoiceTranscriptProjector, deriveCanonicalVoiceTranscriptEntryId } from '@/voice/transcript/canonicalProjector';
import { selectVoiceTranscriptEntriesForConversationSession } from '@/voice/transcript/voiceTranscriptSelectors';
import { buildVoiceTranscriptNoteMeta } from '@/voice/transcript/voiceTranscriptNoteMeta';

const ready: VoiceRoleReadiness = {
    role: 'realtime_conversation', providerId: 'test.service', status: 'ready', code: 'ready',
    reasonKey: 'voice.readiness.ready', recoveryAction: 'none',
};
const meta = { happier: { kind: 'conversation_turn.v1', payload: { v: 1 },
    conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } } as const;
const user = { kind: 'user-text', id: 'input', localId: null, seq: 1, createdAt: 10, text: 'hello', meta } satisfies Message;
const reply: Message = { kind: 'agent-text', id: 'reply', localId: null, seq: 2, createdAt: 20, text: 'Hi', meta };

describe('Voice setup facts', () => {
    it('pairs the retained local capture input with its daemon Voice Agent reply', () => {
        // Real producer shapes from voice-ship-journey/ordinary-marked-transcript-and-setup.json:
        // capture commits conversation_turn.v1; the daemon commits voice_agent_turn.v1.
        const input = { ...user, localId: 'dcd23cfe-a312-4d10-be68-483d19851b1d', seq: 87 };
        const output = { ...reply, localId: 'stream-reply:assistant', seq: 89, meta: { happier: {
            kind: 'voice_agent_turn.v1', payload: VoiceAgentTurnV1Schema.parse({
                v: 1, epoch: 0, role: 'assistant', voiceAgentId: 'run-reply', runId: 'run-reply',
                streamId: 'stream-reply', ts: 1792196469106,
            }),
        } } };
        const facts = (messages: Message[]) => deriveVoiceSetupFacts({ providerId: 'test.service', readiness: ready,
            microphonePermission: 'granted', messages }).firstTurnComplete;
        expect(facts([input, output])).toBe(true);
        expect(facts([output, input])).toBe(true); // Storage iteration order is not acknowledgement order.
        // Pending settlement can commit the input after the daemon reply. The
        // Session sequence orders writes; it does not order the spoken turn.
        expect(facts([input, { ...output, seq: 86 }])).toBe(true);
        expect(facts([{ ...input, localId: 'voice-realtime:other:user:input' }, output])).toBe(false);
        expect(facts([{ ...input, meta: undefined }, output])).toBe(false);
    });
    it('completes step four from an admitted direct-Session spoken row and its later ordinary reply', () => {
        const spoken: Message = { ...user, meta: { happierProvenanceV1: { v: 1, kind: 'voice' } } };
        const ordinaryReply: Message = { ...reply, meta: undefined };
        const facts = (messages: Message[]) => deriveVoiceSetupFacts({
            providerId: 'test.service', readiness: ready, microphonePermission: 'granted', messages,
        });
        expect(facts([ordinaryReply, spoken])).toMatchObject({ doneCount: 4, firstTurnComplete: true });
        expect(facts([spoken])).toMatchObject({ doneCount: 3, firstTurnComplete: false });
        expect(facts([spoken, { ...ordinaryReply, seq: 0 }]).firstTurnComplete).toBe(false);
        expect(facts([spoken, { ...ordinaryReply, isThinking: true }]).firstTurnComplete).toBe(false);
        expect(facts([spoken, { ...user, seq: 2, meta: undefined }, { ...ordinaryReply, seq: 3 }]).firstTurnComplete).toBe(false);
    });

    it('uses the same reply for retained progress and the try preview', () => {
        const spoken: Message = { ...user, meta: { happierProvenanceV1: { v: 1, kind: 'voice' } } };
        const notice: Message = { ...reply, id: 'notice', meta: buildVoiceTranscriptNoteMeta() };
        const answer: Message = { ...reply, seq: 3, createdAt: 30, meta: undefined };
        const progress = (messages: Message[]) => deriveVoiceSetupFacts({
            providerId: 'test.service', readiness: ready, microphonePermission: 'granted', messages,
        }).firstTurnComplete;
        const preview = (messages: Message[]) => readVoiceSetupTryTurn({ messages, pending: [], since: 0 });
        expect(preview([spoken, notice])).toEqual({ said: user.text, reply: null });
        expect(progress([spoken, notice])).toBe(false);
        expect(preview([spoken, notice, answer])).toEqual({ said: user.text, reply: answer.text });
        expect(progress([spoken, notice, answer])).toBe(true);
    });

    it('projects only observed step progress and the readiness owner’s blocked or installing state', () => {
        const base = { providerId: 'test.service', microphonePermission: 'unknown' as const, messages: [] };
        expect(deriveVoiceSetupFacts({ ...base, readiness: null }).steps.map((step) => step.state)).toEqual(['done', 'current', 'upcoming', 'upcoming']);
        expect(deriveVoiceSetupFacts({ ...base, readiness: { ...ready, status: 'installing' } }).steps[1]?.state).toBe('working');
        expect(deriveVoiceSetupFacts({ ...base, readiness: { ...ready, status: 'needs_setup' } }).steps[1]?.state).toBe('blocked');
        expect(deriveVoiceSetupFacts({ ...base, readiness: ready, microphonePermission: 'denied' }).steps[2]?.state).toBe('blocked');
    });
    it('does not turn a failed input and a later attempt greeting into first success', () => {
        const input = { ...user, localId: 'voice-realtime:old:user:input' };
        const greeting = { ...reply, localId: 'voice-realtime:new:assistant:greeting' };
        expect(deriveVoiceSetupFacts({ providerId: 'service', readiness: ready, microphonePermission: 'granted', messages: [input, greeting] }).firstTurnComplete).toBe(false);
        expect(deriveVoiceSetupFacts({ providerId: 'service', readiness: ready, microphonePermission: 'granted', messages: [input, { ...greeting, localId: 'voice-realtime:old:assistant:reply' }] }).firstTurnComplete).toBe(true);
    });
    it('counts a finished call as tried, although its words are not loaded here', () => {
        const input = { providerId: 'test.service', readiness: ready, microphonePermission: 'granted' as const, messages: [] };
        expect(deriveVoiceSetupFacts(input).complete).toBe(false);
        expect(deriveVoiceSetupFacts({ ...input, finishedCall: true })).toMatchObject({ doneCount: 4, complete: true });
    });
    it('keeps unknown or missing infrastructure incomplete and never permits Try from unknown readiness', () => {
        expect(deriveVoiceSetupFacts({ providerId: 'test.service', readiness: null, microphonePermission: 'unknown', messages: [] }))
            .toMatchObject({ canTry: false, complete: false, steps: [
                { id: 'service', done: true }, { id: 'readiness', done: false },
                { id: 'microphone', done: false }, { id: 'first_turn', done: false },
            ] });
        expect(deriveVoiceSetupFacts({ providerId: null, readiness: ready, microphonePermission: 'granted', messages: [] }).canTry).toBe(false);
    });

    it('permits explicit Try once infrastructure is ready but completes only after a retained real input/reply', () => {
        const input = { providerId: 'test.service', readiness: ready, microphonePermission: 'granted' as const };
        expect(deriveVoiceSetupFacts({ ...input, messages: [reply] })).toMatchObject({ canTry: true, firstTurnComplete: false });
        expect(deriveVoiceSetupFacts({ ...input, messages: [user, { ...reply, seq: undefined }] }).firstTurnComplete).toBe(false);
        expect(deriveVoiceSetupFacts({ ...input, messages: [user, reply] })).toMatchObject({ firstTurnComplete: true, complete: true });
    });

    it('retains genuine success when permission is revoked and does not count plain text or a note as a Voice reply', () => {
        const input = { providerId: 'test.service', readiness: ready, microphonePermission: 'denied' as const };
        expect(deriveVoiceSetupFacts({ ...input, messages: [user, reply] }))
            .toMatchObject({ firstTurnComplete: true, complete: false });
        expect(deriveVoiceSetupFacts({ ...input, messages: [user, { ...reply, meta: undefined }] }).firstTurnComplete).toBe(false);
        expect(deriveVoiceSetupFacts({ ...input, messages: [user, { ...reply, meta: { happier: { kind: 'voice_note.v1', payload: { v: 1 } } } }] }).firstTurnComplete).toBe(false);
    });
});

describe('Voice setup try turn', () => {
    // The input owner's recorded shape for a direct-Session spoken turn (live QA 2026-11-23, Account F).
    const spokenMeta = { happierProvenanceV1: { v: 1, kind: 'voice' } };
    const typedMeta = { sentFrom: 'web' } as const;

    it('shows only the reply in Try while keeping continuation notes in the transcript', () => {
        const thought: Message = { ...reply, id: 'thought', createdAt: 15, text: 'Thinking', isThinking: true };
        const note: Message = { ...reply, id: 'note', createdAt: 30, text: 'Continued here', meta: buildVoiceTranscriptNoteMeta() };
        const project = (messages: Message[]) => selectVoiceTranscriptEntriesForConversationSession(
            { sessionMessages: { conversation: { messages } } }, 'conversation');
        const read = (messages: Message[]) => readVoiceSetupTryTurn({ messages, pending: [], since: 0 });
        expect(project([user, thought, reply, note]).map(({ kind }) => kind)).toEqual(['user', 'assistant', 'note']);
        expect(read([user, thought])).toEqual({ said: user.text, reply: null });
        expect(read([user, thought, reply, note])).toEqual({ said: user.text, reply: reply.text });
    });

    it('does not reclassify a typed transcript echo as speech or treat a note as its reply', () => {
        const typed = { ...user, id: 'typed', createdAt: 100, meta: typedMeta } satisfies Message;
        const answer = { ...reply, createdAt: 110, meta: undefined } satisfies Message;
        const note = { ...reply, id: 'note', createdAt: 120, meta: buildVoiceTranscriptNoteMeta() } satisfies Message;
        const read = (messages: Message[]) => readVoiceSetupTryTurn({ messages, pending: [], since: 50 });
        const messages = [typed, answer, note];
        const transcript = selectVoiceTranscriptEntriesForConversationSession(
            { sessionMessages: { conversation: { messages } } }, 'conversation');
        expect(transcript.map(entry => entry.kind)).toEqual(['user', 'assistant', 'note']);
        expect(read(messages)).toEqual({ said: null, reply: null });
        expect(read([{ ...user, createdAt: 100 }, note])).toEqual({ said: user.text, reply: null });
        expect(read([{ ...user, createdAt: 100 }, answer, note])).toEqual({ said: user.text, reply: answer.text });
    });

    it('orders live and written turns together so a new queued utterance clears the previous live reply', () => {
        let now = 100;
        const projector = createCanonicalVoiceTranscriptProjector({ nowMs: () => now });
        const event = { v: 1, epoch: 1, revision: 1, provenance: 'live', type: 'voice.transcript.final' };
        expect(projector.project({ ...event, eventId: 'question', itemId: 'question', sequence: 1,
            role: 'user', text: 'First question' }).status).toBe('applied');
        now = 120;
        expect(projector.project({ ...event, eventId: 'answer', itemId: 'answer', sequence: 2,
            role: 'assistant', text: 'First answer' }).status).toBe('applied');
        now = 140;
        expect(projector.project({ ...event, type: 'voice.transcript.corrected', eventId: 'correction',
            itemId: 'question', sequence: 3, revision: 2, role: 'user', text: 'First question, corrected' }).status).toBe('applied');
        const canonical = projector.snapshot();
        const read = (pending: { text: string; createdAt: number; rawRecord: unknown }[]) =>
            readVoiceSetupTryTurn({ messages: [], pending, since: 50, canonical });
        expect(canonical.map(entry => entry.createdAt)).toEqual([100, 120]);
        expect(read([])).toEqual({ said: 'First question, corrected', reply: 'First answer' });
        const stored = { ...user, createdAt: 130, localId: deriveCanonicalVoiceTranscriptEntryId(canonical[0]!) };
        expect(readVoiceSetupTryTurn({ messages: [stored], pending: [], since: 50, canonical }))
            .toEqual({ said: 'First question, corrected', reply: 'First answer' });
        expect(read([{ text: 'Typed question', createdAt: 110, rawRecord: { meta: typedMeta } }]))
            .toEqual({ said: 'First question, corrected', reply: null });
        expect(read([{ text: 'Next question', createdAt: 150, rawRecord: { meta: spokenMeta } }]))
            .toEqual({ said: 'Next question', reply: null });
    });

    it('shows the words said in this call as soon as they are queued, then the newest answer after them', () => {
        const queued = { text: 'WHAT ARE MY SESSIONS DOING', createdAt: 100, rawRecord: { meta: spokenMeta } };
        expect(readVoiceSetupTryTurn({ messages: [], pending: [queued], since: 50 })).toEqual({ said: queued.text, reply: null });

        const said: Message = { ...user, id: 'said', createdAt: 100, text: queued.text, meta: spokenMeta } as Message;
        const first: Message = { ...reply, id: 'first', createdAt: 110, text: 'Pulling the rundown now.', meta: undefined } as Message;
        const answer = { ...reply, kind: 'agent-text', id: 'answer', createdAt: 130, text: 'You have one live session.', meta: undefined } satisfies Message;
        expect(readVoiceSetupTryTurn({ messages: [answer, said, first], pending: [], since: 50 })).toEqual({ said: queued.text, reply: answer.text });
    });

    it('does not present a reply to the next typed question as the reply to spoken input', () => {
        const spoken = { ...user, createdAt: 100, seq: 1, meta: spokenMeta } as Message;
        const typed = { ...user, id: 'typed', createdAt: 110, seq: 2, meta: typedMeta, text: 'Different question' } as Message;
        const typedReply: Message = { ...reply, createdAt: 120, seq: 3, meta: undefined, text: 'Answer to the typed question' };
        expect(readVoiceSetupTryTurn({ messages: [spoken, typed, typedReply], pending: [], since: 50 }))
            .toEqual({ said: user.text, reply: null });
    });

    it('never lights the phrase from typed input or from an earlier call', () => {
        const typed: Message = { ...user, id: 'typed', createdAt: 100, text: 'what are my sessions doing', meta: typedMeta } as Message;
        const earlier: Message = { ...user, id: 'earlier', createdAt: 10, meta: spokenMeta } as Message;
        expect(readVoiceSetupTryTurn({ messages: [typed, earlier], pending: [], since: 50 })).toEqual({ said: null, reply: null });
    });
});
