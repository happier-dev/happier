import { WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { HAPPIER_CLOCK_TIME_FORMAT } from '@happier-dev/plugin-ui/presentation';
import { previousCalendarMonth, resolveAutomationCronTimezone } from '@happier-dev/protocol/automations/automationSchedule';

import type { MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { formatMonthName, parseCalendarSchedule, parseSimpleSchedule } from '@/components/workflows/triggers/triggerSchedule';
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
    /** "Waiting for Shop computer" and "Since Monday": the same under its own schedule, where the day leads. */
    title: string;
    day: string;
    /** A Bot works in its own chat, on that chat's computer: only a date without a chat can run somewhere else. */
    movable: boolean;
}>;

type OccurrenceSummary = Pick<WorkflowRunSummaryV1, 'state' | 'origin' | 'machineId' | 'automationScopeSessionId'>;

/** The date a schedule started this Run for. */
export function readScheduleDate(summary: Pick<OccurrenceSummary, 'origin'>): number | null {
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

const WAITING_WORDS = { weekday: 'workflows.waiting.sinceWeekday', time: 'workflows.waiting.sinceTime', date: 'workflows.waiting.sinceDate' } as const;
const DAY_WORDS = { weekday: 'workflows.waiting.dayWeekday', time: 'workflows.waiting.dayTime', date: 'workflows.waiting.dayDate' } as const;

function describeSince(words: typeof WAITING_WORDS | typeof DAY_WORDS, sinceMs: number, nowMs: number): string {
    const since = new Date(sinceMs);
    const midnight = new Date(nowMs);
    midnight.setHours(0, 0, 0, 0);
    if (sinceMs >= midnight.getTime()) return t(words.time, { time: formatWithCachedDateTimeFormatter(since, undefined, { timeStyle: 'short' }) });
    // Six days back at most, so the weekday of today is never last week's.
    if (sinceMs >= midnight.getTime() - 6 * DAY_MS) return t(words.weekday, { weekday: since.getDay() });
    return t(words.date, { date: formatWithCachedDateTimeFormatter(since, undefined, {
        day: 'numeric', month: 'long', ...(since.getFullYear() !== midnight.getFullYear() ? { year: 'numeric' } : {}),
    }) });
}

/** What a queued Run says while its computer is off, whoever or whatever started it. Null when it doesn't wait for a person. */
export function readWaitingForComputer(summary: Pick<WorkflowRunSummaryV1, 'state' | 'machineId'>, machine: MachinePresenceSummary,
    sinceMs: number, nowMs = Date.now()): WaitingForComputer | null {
    // Queued: nothing has taken it yet.
    if (summary.state !== 'queued' || !summary.machineId || !waitsForAPerson(machine)) return null;
    return {
        since: describeSince(WAITING_WORDS, sinceMs, nowMs),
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
    return waiting && sinceMs !== null ? { ...waiting, sinceMs, day: describeSince(DAY_WORDS, sinceMs, nowMs), movable: worksWithoutAChat(summary),
        title: t('workflows.waiting.waitsFor', { machine: machine.sentenceName ?? t('machine.thisMachineInSentence') }) } : null;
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

/**
 * What the App says once a date was left out: a Bot's names the next one, a monthly report's names its month. Without the
 * schedule's own facts it is simply "this one".
 */
export function describeSkippedOccurrence(
    summary: Pick<OccurrenceSummary, 'origin' | 'automationScopeSessionId'>, saved: WorkflowTriggerSetV1 | undefined, nowMs = Date.now(),
): string {
    const cause = summary.origin.kind === 'automation' ? summary.origin.cause : undefined;
    const trigger = cause?.kind === 'trigger' ? saved?.triggers.find(row => row.id === cause.triggerId) : undefined;
    const scheduledFor = readScheduleDate(summary);
    if (trigger?.kind !== 'schedule' || scheduledFor === null) return t('workflows.waiting.leftOut');
    if (!worksWithoutAChat(summary)) {
        return trigger.nextRunAt !== null && trigger.nextRunAt > nowMs
            ? describeNextDate(trigger.nextRunAt, nowMs) : t('workflows.waiting.leftOut');
    }
    const month = readCoveredMonth(summary, saved);
    return month ? t('workflows.waiting.leftOutMonth', { month }) : t('workflows.waiting.leftOut');
}

/** The month a date of a monthly schedule is about: the one before it. Null for every other schedule, and until this one is held. */
export function readCoveredMonth(summary: Pick<OccurrenceSummary, 'origin'>, saved: WorkflowTriggerSetV1 | undefined): string | null {
    const cause = summary.origin.kind === 'automation' ? summary.origin.cause : undefined;
    const trigger = cause?.kind === 'trigger' ? saved?.triggers.find(row => row.id === cause.triggerId) : undefined;
    const scheduledFor = readScheduleDate(summary);
    if (trigger?.kind !== 'schedule' || scheduledFor === null) return null;
    const { schedule } = trigger;
    const monthly = schedule.kind === 'cron' && (parseSimpleSchedule(schedule.scheduleExpr)?.repeat === 'monthlyWeekday'
        || parseCalendarSchedule(schedule.scheduleExpr)?.repeat === 'monthly');
    // The month before the date, as a scheduled report's own input takes it.
    const month = monthly ? previousCalendarMonth(scheduledFor, resolveAutomationCronTimezone(schedule.timezone)) : undefined;
    return month ? formatMonthName(Number(month.startDate.slice(5, 7))) : null;
}

function describeNextDate(nextMs: number, nowMs: number): string {
    const next = new Date(nextMs);
    const time = formatWithCachedDateTimeFormatter(next, undefined, HAPPIER_CLOCK_TIME_FORMAT);
    const day = (at: Date) => Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
    const days = Math.round((day(next) - day(new Date(nowMs))) / DAY_MS);
    if (days === 0) return t('workflows.waiting.skippedNextToday', { time });
    if (days === 1) return t('workflows.waiting.skippedNextTomorrow', { time });
    return t('workflows.waiting.skippedNextOn', { time, date: formatWithCachedDateTimeFormatter(next, undefined, { weekday: 'long', day: 'numeric', month: 'long' }) });
}
