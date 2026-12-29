import type { WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';
import type { WorkProjection } from '@/components/sessions/work/workProjection';

import { isUsageLimitedWorkItem } from './usageLimitHelpers';

/** When each of them was last interrupted by a limit, read as the account changes. */
export type UsageLimitInterruptions = ReadonlyMap<string, number>;

export function readUsageLimitInterruptions(projection: WorkProjection, leadInterruptedAtMs: number | null): UsageLimitInterruptions {
    return new Map([
        ...(leadInterruptedAtMs === null ? [] : [['lead', leadInterruptedAtMs] as const]),
        ...projection.sessions.flatMap(item => item.usageLimit ? [[item.key, item.usageLimit.interruptedAtMs] as const] : []),
    ]);
}

/**
 * The second moment of each row, from what its own Session shows now: seen at work again once the limit no longer
 * holds it, not gone on when it ran into a limit again after the change. A change that was only accepted is neither.
 */
export function observeUsageLimitWentOn(input: Readonly<{
    rows: readonly WorkWentOnRow[];
    projection: WorkProjection;
    before: UsageLimitInterruptions;
    lead: Readonly<{ limited: boolean; interruptedAtMs: number | null; atWork: boolean }>;
}>): readonly WorkWentOnRow[] {
    return input.rows.map(row => {
        if (row.changed !== 'done') return row;
        const item = input.projection.sessions.find(session => session.key === row.key);
        const now = row.key === 'lead' ? input.lead : item ? {
            limited: isUsageLimitedWorkItem(item), interruptedAtMs: item.usageLimit?.interruptedAtMs ?? null,
            atWork: item.status.bucket === 'working' || item.status.bucket === 'finished',
        } : null;
        if (!now) return row;
        const line = item && !now.limited ? item.facts[0] ?? item.status.word ?? row.line : row.line;
        if (now.limited) {
            const before = input.before.get(row.key);
            return now.interruptedAtMs !== null && before !== undefined && now.interruptedAtMs > before ? { ...row, wentOn: 'not_seen' } : row;
        }
        return now.atWork ? { ...row, line, wentOn: 'seen' } : row;
    });
}
