import type { WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';
import type { WorkProjection } from '@/components/sessions/work/workProjection';
import { t } from '@/text';

import { isUsageLimitedWorkItem } from './usageLimitHelpers';
import type { UsageLimitLinkedInput, UsageLimitLinkedTurnResult } from './usageLimitLinkedTurn';
import type { UsageLimitAccountChangeRow } from './useUsageLimitAccountChange';

/** The latest turn of the lead (`lead`) and of each helper, by row key. */
export type UsageLimitTurns = ReadonlyMap<string, string | null>;

/** Where each of them stood when the account was changed: its latest turn, and when a limit last interrupted it. */
export type UsageLimitStandstill = Readonly<{ turns: UsageLimitTurns; interruptedAtMs: ReadonlyMap<string, number> }>;

export function readUsageLimitStandstill(projection: WorkProjection, leadInterruptedAtMs: number | null, turns: UsageLimitTurns): UsageLimitStandstill {
    return { turns, interruptedAtMs: new Map([
        ...(leadInterruptedAtMs === null ? [] : [['lead', leadInterruptedAtMs] as const]),
        ...projection.sessions.flatMap(item => item.usageLimit ? [[item.key, item.usageLimit.interruptedAtMs] as const] : []),
    ]) };
}

/**
 * The second moment of each row, from what its own Session shows now: seen at work again once it has begun a new turn
 * and no limit holds it, not gone on when it ran into a limit again after the change. A change that was only accepted,
 * or a working status without a new turn, is neither.
 */
export function observeUsageLimitWentOn(input: Readonly<{
    rows: readonly UsageLimitAccountChangeRow[];
    linkedResults?: ReadonlyMap<UsageLimitLinkedInput, UsageLimitLinkedTurnResult>;
    projection: WorkProjection;
    turns: UsageLimitTurns;
    before: UsageLimitStandstill;
    lead: Readonly<{ limited: boolean; interruptedAtMs: number | null }>;
}>): readonly WorkWentOnRow[] {
    return input.rows.map(row => {
        if (row.changed !== 'done') return row;
        const item = input.projection.sessions.find(session => session.key === row.key);
        const now = row.key === 'lead' ? input.lead : item ? {
            limited: isUsageLimitedWorkItem(item), interruptedAtMs: item.usageLimit?.interruptedAtMs ?? null,
        } : null;
        if (row.linkedInput) {
            const exact = input.linkedResults?.get(row.linkedInput);
            if (exact?.kind === 'failed' || exact?.kind === 'cancelled') return { ...row, line: item?.status.word ?? row.line, wentOn: now?.limited ? 'not_seen' : 'stopped' };
            if (exact?.turnId && (exact.turnStatus === 'in_progress' || exact.turnStatus === 'completed') && !now?.limited) {
                return { ...row, line: item?.facts[0] ?? item?.status.word ?? t('stayInCharge.atWorkAgain'), wentOn: 'seen' };
            }
            return row;
        }
        if (!now) return row;
        if (now.limited) {
            const before = input.before.interruptedAtMs.get(row.key);
            return now.interruptedAtMs !== null && before !== undefined && now.interruptedAtMs > before
                ? { ...row, line: item?.status.word ?? row.line, wentOn: 'not_seen' } : row;
        }
        const turn = input.turns.get(row.key) ?? null;
        if (turn === null || turn === (input.before.turns.get(row.key) ?? null)) return row;
        return { ...row, line: item?.facts[0] ?? item?.status.word ?? t('stayInCharge.atWorkAgain'), wentOn: 'seen' };
    });
}
