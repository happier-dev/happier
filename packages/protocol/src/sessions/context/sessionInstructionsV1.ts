import { readRecord } from '../../inputs/inputRecords.js';
import { SessionAttestedContextV1Schema } from '../creation/sessionAttestedContextV1.js';

import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

export const SessionAnswerConsentSentenceV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

/** Session Instructions retained from the linked conversation's attested birth. */
export function readSessionConversationReplyDirectionV1(metadata: unknown): string | null {
    const raw = readRecord(metadata).attestedContext;
    if (raw === undefined) return null;
    const attested = SessionAttestedContextV1Schema.safeParse(raw);
    const action = attested.success ? attested.data.conversationReplyActionRef : undefined;
    if (action === undefined) return null;
    return `When ordinary replies stay in this Session, use the Send conversation answer Action (\`${action}\`) to send an answer to the linked conversation.`;
}

/** The Session’s retained instructions, in the order both coding and Voice consume them. */
export function readSessionInstructionsV1(metadata: unknown, sentence: string | null = null): readonly Readonly<{ id: string; text: string }>[] {
    const direction = readSessionConversationReplyDirectionV1(metadata);
    return [
        ...(direction === null ? [] : [{ id: 'session.conversation_reply_direction', text: direction }]),
        ...(sentence === null ? [] : [{ id: 'session.answer_consent_instructions', text: sentence }]),
    ];
}
