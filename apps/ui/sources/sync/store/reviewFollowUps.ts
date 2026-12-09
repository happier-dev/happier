import { readStoredHappierMetaEnvelope } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { ReviewFollowUpV1Schema, type ReviewFollowUpV1 } from '@happier-dev/protocol/messages/structured/reviewFollowUpV1';
import { reviewFollowUpParentKey } from '@happier-dev/protocol/reviews/resolveEffectiveReviewFindings';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { compareTranscriptMessagesOldestFirst, type Message } from '@happier-dev/session-core/messages';
import { areSessionValuesDeepEqual } from './domains/areStoredSessionsEqual';

export type ReviewFollowUpEntry = Readonly<{
    message: Pick<Message, 'id' | 'seq' | 'createdAt' | 'transcriptBlockIndex'>;
    followUp: ReviewFollowUpV1;
}>;
export type ReviewFollowUpsByParent = Readonly<Record<string, readonly ReviewFollowUpEntry[]>>;

export const EMPTY_REVIEW_FOLLOW_UPS_BY_PARENT: ReviewFollowUpsByParent = Object.freeze({});
const EMPTY_FOLLOW_UPS: readonly ReviewFollowUpEntry[] = Object.freeze([]);

export function readReviewFollowUp(meta: Message['meta']): ReviewFollowUpV1 | null {
    const envelope = meta?.happier;
    if (!envelope || typeof envelope !== 'object' || !('kind' in envelope) || envelope.kind !== 'review_follow_up.v1') return null;
    const parsedEnvelope = readStoredHappierMetaEnvelope(envelope);
    if (!parsedEnvelope) return null;
    const parsed = createStoredReadSchema(ReviewFollowUpV1Schema).safeParse(parsedEnvelope.payload);
    return parsed.success ? parsed.data : null;
}

export function selectReviewFollowUps(
    index: ReviewFollowUpsByParent | undefined,
    parentKeys: readonly (string | null)[],
): readonly (readonly ReviewFollowUpEntry[])[] {
    return parentKeys.map(key => (key === null ? undefined : index?.[key]) ?? EMPTY_FOLLOW_UPS);
}

/** Apply changed rows while retaining every unaffected parent bucket. */
export function applyReviewFollowUpChanges(
    previous: ReviewFollowUpsByParent,
    changes: readonly Readonly<{ previous: Message | null; next: Message | null }>[],
): ReviewFollowUpsByParent {
    let index: Record<string, readonly ReviewFollowUpEntry[]> | undefined;
    for (const change of changes) {
        const { previous: before, next: after } = change;
        const beforeMeta = before?.meta;
        const afterMeta = after?.meta;
        const sameOrder = before?.seq === after?.seq && before?.createdAt === after?.createdAt
            && before?.transcriptBlockIndex === after?.transcriptBlockIndex;
        if (beforeMeta === afterMeta && (!afterMeta || sameOrder)) continue;
        const previousFollowUp = readReviewFollowUp(beforeMeta);
        const nextFollowUp = beforeMeta === afterMeta ? previousFollowUp : readReviewFollowUp(afterMeta);
        if (!previousFollowUp && !nextFollowUp) continue;
        const previousKey = previousFollowUp ? reviewFollowUpParentKey(previousFollowUp.parentRunRef) : null;
        const nextKey = nextFollowUp ? reviewFollowUpParentKey(nextFollowUp.parentRunRef) : null;
        if (previousKey === nextKey && sameOrder
            && areSessionValuesDeepEqual(previousFollowUp, nextFollowUp)) continue;

        index ??= { ...previous };
        if (previousKey && before) {
            const remaining = index[previousKey]?.filter(entry => entry.message.id !== before.id) ?? [];
            if (remaining.length) index[previousKey] = remaining;
            else delete index[previousKey];
        }
        if (nextKey && nextFollowUp && after) {
            const { id, seq, createdAt, transcriptBlockIndex } = after;
            index[nextKey] = [...(index[nextKey] ?? []), { message: { id, seq, createdAt, transcriptBlockIndex }, followUp: nextFollowUp }]
                .sort((left, right) => compareTranscriptMessagesOldestFirst(left.message, right.message));
        }
    }
    return index ?? previous;
}

export function projectReviewFollowUps(
    index: ReviewFollowUpsByParent | undefined,
    messages: Readonly<Record<string, Message>>,
    changes: readonly Readonly<{ previous: Message | null; next: Message | null }>[],
): ReviewFollowUpsByParent {
    return index === undefined
        ? applyReviewFollowUpChanges(EMPTY_REVIEW_FOLLOW_UPS_BY_PARENT, Object.values(messages).map(next => ({ previous: null, next })))
        : applyReviewFollowUpChanges(index, changes);
}
