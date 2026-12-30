import type { WorkStatusPresentation } from './resolveWorkStatusTone';

type OutcomeTime = number | null | undefined;

/** Newest first; what has no date follows. Equal dates keep the order they came in. */
export function compareNewestFirst(left: OutcomeTime, right: OutcomeTime): number {
    const first = left ?? -Infinity;
    const second = right ?? -Infinity;
    return first === second ? 0 : second - first;
}

/** A question or an approval: the person's answer is all it waits for. */
export function isAnswerable(status: Pick<WorkStatusPresentation, 'attentionType'>): boolean {
    return status.attentionType === 'decision' || status.attentionType === 'approval';
}

/** "Needs you" on every Overview: what the person can answer, then what else waits, newest first in each. */
export function orderNeedsYou<T>(waiting: readonly Readonly<{ row: T; answerable: boolean; at: OutcomeTime }>[]): T[] {
    return [...waiting]
        .sort((left, right) => Number(right.answerable) - Number(left.answerable) || compareNewestFirst(left.at, right.at))
        .map(({ row }) => row);
}
