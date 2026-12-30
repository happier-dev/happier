import { WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** Work that stands in the queue because its computer is off. */
export type WaitingForComputer = Readonly<{
    /** "Waiting since Monday". */
    since: string;
    /** "For Shop computer. It starts when that’s on". */
    detail: string;
}>;

/** One date of a schedule that stands in the queue because its computer can't take it. */
export type WaitingOccurrence = WaitingForComputer & Readonly<{
    /** The date itself. */
    sinceMs: number;
    /** A Bot works in its own chat, on that chat's computer: only a date without a chat can run somewhere else. */
    movable: boolean;
}>;

type OccurrenceSummary = Pick<WorkflowRunSummaryV1, 'state' | 'origin' | 'machineId' | 'automationScopeSessionId'>;

/** The date a schedule started this Run for. */
function readScheduleDate(summary: Pick<OccurrenceSummary, 'origin'>): number | null {
    if (summary.origin.kind !== 'automation') return null;
    const cause = summary.origin.cause;
    return cause?.kind === 'trigger' && cause.triggerKind === 'schedule' ? cause.evidence.scheduledFor : null;
}

/** Off, and nothing but a person brings it back: a computer that wakes for its work or already starts needs no help. */
function waitsForAPerson(machine: MachinePresenceSummary): boolean {
    if (machine.reachability !== 'unreachable' || machine.nativeState === 'starting') return false;
    return machine.nativeState !== 'asleep' || machine.asleepWake === 'waitsForController' || machine.asleepWake === 'off';
}

const DAY_MS = 24 * 60 * 60 * 1000;

function describeWaitingSince(sinceMs: number, nowMs: number): string {
    const since = new Date(sinceMs);
    const midnight = new Date(nowMs);
    midnight.setHours(0, 0, 0, 0);
    if (sinceMs >= midnight.getTime()) return t('workflows.waiting.sinceTime', { time: formatWithCachedDateTimeFormatter(since, undefined, { timeStyle: 'short' }) });
    // Six days back at most, so the weekday of today is never last week's.
    if (sinceMs >= midnight.getTime() - 6 * DAY_MS) return t('workflows.waiting.sinceWeekday', { weekday: since.getDay() });
    return t('workflows.waiting.sinceDate', { date: formatWithCachedDateTimeFormatter(since, undefined, {
        day: 'numeric', month: 'long', ...(since.getFullYear() !== midnight.getFullYear() ? { year: 'numeric' } : {}),
    }) });
}

/** What a queued Run says while its computer is off, whoever or whatever started it. Null when it doesn't wait for a person. */
export function readWaitingForComputer(summary: Pick<WorkflowRunSummaryV1, 'state' | 'machineId'>, machine: MachinePresenceSummary,
    sinceMs: number, nowMs = Date.now()): WaitingForComputer | null {
    // Queued: nothing has taken it yet.
    if (summary.state !== 'queued' || !summary.machineId || !waitsForAPerson(machine)) return null;
    return {
        since: describeWaitingSince(sinceMs, nowMs),
        detail: t('workflows.waiting.forMachine', { machine: machine.sentenceName ?? t('machine.thisMachineInSentence') }),
    };
}

/**
 * What every place says about a repeated date whose computer is off: its Run's row in History and on the Bot's page,
 * and the Bot's row on Home. Null when it doesn't wait for a person.
 */
export function readWaitingOccurrence(summary: OccurrenceSummary, machine: MachinePresenceSummary, nowMs = Date.now()): WaitingOccurrence | null {
    const sinceMs = readScheduleDate(summary);
    const waiting = sinceMs === null ? null : readWaitingForComputer(summary, machine, sinceMs, nowMs);
    return waiting && sinceMs !== null ? { ...waiting, sinceMs, movable: worksWithoutAChat(summary) } : null;
}

function worksWithoutAChat(summary: Pick<OccurrenceSummary, 'origin' | 'automationScopeSessionId'>): boolean {
    return summary.automationScopeSessionId === null
        && !(summary.origin.kind === 'automation' && summary.origin.originSessionId);
}

/** A date its computer gave back before the first step, because the Project isn't there: it can still run somewhere else. */
export function isDateWithoutItsProject(summary: OccurrenceSummary & Pick<WorkflowRunSummaryV1, 'errorCode'>): boolean {
    return summary.state === 'failed' && summary.errorCode === WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1
        && readScheduleDate(summary) !== null && worksWithoutAChat(summary);
}

/** A schedule date stopped before a computer took it. Only older Homes need the previous history-row fallback. */
export function isSkippedScheduleDate(
    summary: Pick<WorkflowRunSummaryV1, 'state' | 'origin' | 'wasTaken' | 'stepProgressCurrentness'>,
    useLegacyStepProgress = false,
): boolean {
    return summary.state === 'cancelled' && readScheduleDate(summary) !== null
        && (summary.wasTaken === false
            || (summary.wasTaken === undefined && useLegacyStepProgress && !summary.stepProgressCurrentness));
}
