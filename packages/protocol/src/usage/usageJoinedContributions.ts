import type { UsageAccountingSessionMembership } from './usageAccountingMembership.js';
import type { UsageAnalyticsContribution } from './usageAnalyticsContracts.js';

/**
 * A Home adds up contributions that agree in everything the pages tell apart. The row keeps the first id and time,
 * and this symbol keeps the rest of the evidence in memory. An opted-in Work response carries its count and last time.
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

type MaybeJoined = Readonly<{ [joinedUsageContributions]?: JoinedUsageContributions; representedCount?: number }>;

export function readJoinedUsageContributions(row: object): JoinedUsageContributions | undefined {
    return (row as MaybeJoined)[joinedUsageContributions];
}

export function readUsageContributionCount(row: object): number {
    return (row as MaybeJoined).representedCount ?? readJoinedUsageContributions(row)?.count ?? 1;
}

/** Work keeps the first row's identity and reports the last activity for the whole group. */
export function projectJoinedUsageWorkContribution(row: UsageAnalyticsContribution,
    joined: Pick<JoinedUsageContributions, 'count' | 'lastAtMs'>): UsageAnalyticsContribution {
    return joined.count === 1 ? row : { ...row, observedAtMs: joined.lastAtMs, representedCount: joined.count };
}

/** How many contributions these rows stand for. */
export function countUsageContributions(rows: readonly object[]): number {
    let count = 0;
    for (const row of rows) count += readUsageContributionCount(row);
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
