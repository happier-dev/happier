import type { UsageAccountingSessionMembership } from './usageAccountingMembership.js';

/**
 * A Home adds up contributions of one quarter of an hour that agree in everything the pages tell apart, so that a long
 * history stays small. The row then stands for several. It keeps the id and time of the first, and says the rest here.
 * This part never leaves the Home: JSON leaves it out, and a request for single contributions gets single ones.
 */
export const joinedUsageContributions = Symbol('joinedUsageContributions');
export type JoinedUsageContributions = Readonly<{
    count: number;
    lastAtMs: number;
    /** The turns of these contributions, each once. */
    turns: UsageAccountingSessionMembership['turns'];
    /** Some have no turn. */
    withoutTurn: boolean;
}>;

type MaybeJoined = Readonly<{ [joinedUsageContributions]?: JoinedUsageContributions }>;

export function readJoinedUsageContributions(row: object): JoinedUsageContributions | undefined {
    return (row as MaybeJoined)[joinedUsageContributions];
}

/** How many contributions these rows stand for. */
export function countUsageContributions(rows: readonly object[]): number {
    let count = 0;
    for (const row of rows) count += readJoinedUsageContributions(row)?.count ?? 1;
    return count;
}

/** The time of the newest contribution, which is also the one whose context a joined row has. */
export function readLastUsageContributionMs(row: object, observedAtMs: number): number {
    return readJoinedUsageContributions(row)?.lastAtMs ?? observedAtMs;
}

/** The replay position of a context reading, even when its joined row first appears earlier. */
export const usageContextOrder = Symbol('usageContextOrder');
export type UsageContributionOrder = Readonly<{ atMs: number; createdAtMs: number; id: string }>;
export type UsageContextOrder = Readonly<{ [usageContextOrder]?: UsageContributionOrder }>;

export function compareUsageContributionOrder(left: UsageContributionOrder, right: UsageContributionOrder): number {
    return (left.atMs === right.atMs ? 0 : left.atMs - right.atMs) || left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id);
}

export function readUsageContextOrder(row: object, observedAtMs: number): UsageContributionOrder {
    return (row as UsageContextOrder)[usageContextOrder] ?? { atMs: observedAtMs, createdAtMs: 0, id: '' };
}
