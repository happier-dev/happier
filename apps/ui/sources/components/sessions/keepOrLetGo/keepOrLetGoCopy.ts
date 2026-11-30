import { t } from '@/text';
import { getCachedIntlDateTimeFormat } from '@/utils/datetime/cachedIntlFormatters';

/**
 * The words of the leaving foot, the row label and the Keep stack, as pure functions of their facts.
 *
 * Leaving Happier Cloud removes the cloud copy only: the session stays in the list, and the Agent's
 * own copy stays on the machine when the Agent keeps one Happier can read. No sentence names the
 * Direct tab, which exists only while the Direct sessions feature is on.
 */

export function formatLeavingDate(ms: number, nowMs: number): string {
    const date = new Date(ms);
    return getCachedIntlDateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        year: date.getFullYear() !== new Date(nowMs).getFullYear() ? 'numeric' : undefined,
    }).format(date);
}

export function formatLeavingRowLabel(leavesAt: number, nowMs: number): string {
    return leavesAt <= nowMs
        ? t('keepOrLetGo.rowLeavingNow')
        : t('keepOrLetGo.rowLeaves', { date: formatLeavingDate(leavesAt, nowMs) });
}

/**
 * What stays behind when a session leaves the cloud: the Agent's copy on a named (or unnamed)
 * machine, nothing readable at all, or not known from what this device holds.
 */
export type LeavingLocalCopy =
    | Readonly<{ kind: 'machine'; machine: string | null }>
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'unknown' }>;

/** "Leaves Cloud on 31 Dec · stays on studio-mac", or why pinning matters when nothing stays. */
export function formatLeavingCardLine(leavesAt: number, nowMs: number, local: LeavingLocalCopy): string {
    const date = formatLeavingDate(leavesAt, nowMs);
    switch (local.kind) {
        case 'machine':
            return local.machine
                ? t('keepOrLetGo.leavesStaysOnMachine', { date, machine: local.machine })
                : t('keepOrLetGo.leavesStaysOnYourMachine', { date });
        case 'none':
            return t('keepOrLetGo.leavesNoLocalCopy', { date });
        case 'unknown':
            return t('keepOrLetGo.leavesStaysInList', { date });
    }
}

function sameCalendarDay(left: number, right: number): boolean {
    return new Date(left).toDateString() === new Date(right).toDateString();
}

/** "2 kept in Cloud · 2 local only, leaving Happier Cloud on 31 Dec." */
export function formatAllSetSummary(input: Readonly<{
    kept: number;
    letGoLeavesAt: readonly number[];
    nowMs: number;
}>): string {
    const letGo = input.letGoLeavesAt.length;
    const latest = letGo > 0 ? Math.max(...input.letGoLeavesAt) : input.nowMs;
    const earliest = letGo > 0 ? Math.min(...input.letGoLeavesAt) : input.nowMs;
    return t('keepOrLetGo.allSetSummary', {
        kept: input.kept,
        letGo,
        // One date when they share a day ("on 31 Dec"); otherwise the last one ("by 4 Jan"), which is
        // true of all of them.
        date: formatLeavingDate(latest, input.nowMs),
        sameDay: sameCalendarDay(earliest, latest),
    });
}
