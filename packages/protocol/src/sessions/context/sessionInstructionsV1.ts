import { readRecord } from '../../inputs/inputRecords.js';
import { SessionAttestedContextV1Schema } from '../creation/sessionAttestedContextV1.js';

import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

export const SessionAnswerConsentSentenceV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

/** A Session-only instruction can coexist with the reusable document attached to this Session. */
export function readSessionAnswerConsentSentenceV1(metadata: unknown): string | null {
    const work = readRecord(readRecord(metadata).work);
    const parsed = SessionAnswerConsentSentenceV1Schema.safeParse(work.answerConsentSentence);
    return parsed.success ? parsed.data : null;
}

export function writeSessionAnswerConsentSentenceV1<T extends object>(metadata: T, sentence: string | null): T {
    const current = 'work' in metadata ? metadata.work : undefined;
    if (readSessionAnswerConsentSentenceV1(metadata) === sentence) return metadata;
    const work: Record<string, unknown> = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
    if (sentence === null) delete work.answerConsentSentence;
    else work.answerConsentSentence = sentence;
    return { ...metadata, work };
}

/** Session Instructions retained from the linked conversation's attested birth. */
function readSessionConversationReplyDirectionV1(metadata: unknown): string | null {
    const raw = readRecord(metadata).attestedContext;
    if (raw === undefined) return null;
    const attested = SessionAttestedContextV1Schema.safeParse(raw);
    const action = attested.success ? attested.data.conversationReplyActionRef : undefined;
    if (action === undefined) return null;
    return `When ordinary replies stay in this Session, use the Send conversation answer Action (\`${action}\`) to send an answer to the linked conversation.`;
}

/** The Session’s retained instructions, in the order both coding and Voice consume them. */
export function readSessionInstructionsV1(metadata: unknown): readonly Readonly<{ id: string; text: string }>[] {
    const direction = readSessionConversationReplyDirectionV1(metadata);
    const sentence = readSessionAnswerConsentSentenceV1(metadata);
    return [
        ...(direction === null ? [] : [{ id: 'session.conversation_reply_direction', text: direction }]),
        ...(sentence === null ? [] : [{ id: 'session.answer_consent_instructions', text: sentence }]),
    ];
}
