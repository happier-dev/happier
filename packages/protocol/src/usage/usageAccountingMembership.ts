import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readJoinedUsageContributions } from './usageJoinedContributions.js';
import type { UsageAnalyticsContribution, UsageAnalyticsQueryResponse } from './usageAnalyticsContracts.js';

export const UsageAccountingSessionMembershipSchema = lazyZodSchema(() => z.strictObject({
    turns: z.array(z.strictObject({ sessionId: z.string().check(z.minLength(1)), turnId: z.string().check(z.minLength(1)),
        executions: z.array(z.enum(['happier', 'outside', 'unknown'])).check(z.minLength(1)) })),
}));
export type UsageAccountingSessionMembership = z.infer<typeof UsageAccountingSessionMembershipSchema>;
type UsageAccountingTurn = UsageAccountingSessionMembership['turns'][number];

function collectUsageAccountingTurns() {
    const turns: UsageAccountingTurn[] = [];
    const bySession = new Map<string, Map<string, UsageAccountingTurn>>();
    const add = (sessionId: string, turnId: string, execution: UsageAccountingTurn['executions'][number]) => {
        let session = bySession.get(sessionId);
        if (!session) bySession.set(sessionId, session = new Map());
        let turn = session.get(turnId);
        if (!turn) {
            turn = { sessionId, turnId, executions: [] };
            session.set(turnId, turn);
            turns.push(turn);
        }
        if (!turn.executions.includes(execution)) turn.executions.push(execution);
    };
    return { turns, add };
}

/** Public accounting carries the same admission even when ordinary Session detail is not requested. */
export function readUsageAccountingSessionMembership(accounting: UsageAnalyticsQueryResponse | undefined): Readonly<{
    sessionIds?: readonly string[];
    turns?: UsageAccountingSessionMembership['turns'];
}> | undefined {
    const membership = accounting?.sessionMembership ?? accounting?.summary?.publicProfileAccounting?.membership;
    // Legacy accounting can admit a Session without admitting any turn.
    return accounting?.sessionIds === undefined ? membership : { ...membership, sessionIds: accounting.sessionIds };
}

/** Accounting admits historical turns once, independently of how its event rows are delivered. */
export function createUsageAccountingSessionEvidence() {
    const { turns, add } = collectUsageAccountingTurns();
    const sessions = new Set<string>();
    return {
        add(row: Pick<UsageAnalyticsContribution, 'sessionId' | 'turnId' | 'sourceContext'>) {
            const { sessionId, turnId, sourceContext } = row;
            if (sessionId !== null) sessions.add(sessionId);
            const joined = readJoinedUsageContributions(row);
            if (joined) for (const turn of joined.turns) for (const execution of turn.executions) add(turn.sessionId, turn.turnId, execution);
            else if (sessionId !== null && turnId !== null) add(sessionId, turnId, sourceContext?.execution ?? 'unknown');
        },
        value: () => ({ sessionIds: [...sessions], sessionMembership: { turns } }),
    };
}

export function projectUsageAccountingSessionMembership(contributions: readonly UsageAnalyticsContribution[]): UsageAccountingSessionMembership {
    const evidence = createUsageAccountingSessionEvidence();
    for (const row of contributions) evidence.add(row);
    return evidence.value().sessionMembership;
}

export function projectUsageAccountingSessionIds(contributions: readonly Pick<UsageAnalyticsContribution, 'sessionId'>[]): string[] {
    const sessions = new Set<string>();
    for (const { sessionId } of contributions) if (sessionId !== null) sessions.add(sessionId);
    return [...sessions];
}

/** Preserve the first canonical occurrence of each turn and execution across dated partitions. */
export function mergeUsageAccountingSessionMembership(parts: readonly UsageAccountingSessionMembership[]): UsageAccountingSessionMembership {
    const { turns, add } = collectUsageAccountingTurns();
    for (const part of parts) for (const row of part.turns) {
        for (const execution of row.executions) add(row.sessionId, row.turnId, execution);
    }
    return { turns };
}
