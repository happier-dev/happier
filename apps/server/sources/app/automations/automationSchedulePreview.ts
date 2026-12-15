import { AutomationScheduleSchema, type AutomationPreferredSlotRequestV1,
    type AutomationSchedulePreviewResult } from '@happier-dev/protocol/automations/automationSchedule';
import { AutomationValidationError, parseAutomationScheduleInput } from './automationValidation';
import { computeNextDueAtForAutomation } from './automationSchedulingService';

/** The same admission and timezone evaluator used when a schedule is saved, without persistence. */
export function previewAutomationSchedule(raw: unknown, now = new Date(), occupied?: ReadonlySet<number>): AutomationSchedulePreviewResult {
    const parsed = AutomationScheduleSchema.safeParse(raw);
    if (!parsed.success) return { status: 'invalid_schedule' };
    const value = parsed.data;
    try {
        const schedule = parseAutomationScheduleInput(value.kind === 'once' ? value
            : value.kind === 'cron' ? { kind: value.kind, scheduleExpr: value.scheduleExpr, timezone: value.timezone }
                : { kind: value.kind, everyMs: value.everyMs, timezone: value.timezone });
        const nextDue = (after: Date) => computeNextDueAtForAutomation({ now: after, scheduleKind: schedule.kind,
            everyMs: schedule.kind === 'interval' ? schedule.everyMs : null,
            scheduleExpr: schedule.kind === 'cron' ? schedule.scheduleExpr : null,
            timezone: schedule.timezone,
            scheduledAt: schedule.kind === 'once' ? new Date(schedule.scheduledAt) : null });
        let due = nextDue(now);
        while (due !== null && occupied?.has(due.getTime())) {
            if (schedule.kind === 'once') return { status: 'invalid_schedule' };
            due = nextDue(due);
        }
        return due === null ? { status: 'invalid_schedule' } : { status: 'ready', nextRunAt: due.getTime() };
    } catch (error) {
        if (error instanceof AutomationValidationError) return { status: 'invalid_schedule' };
        throw error;
    }
}

export function previewPreferredAutomationSlot(
    { timeZone, preferredTimes, occupied }: AutomationPreferredSlotRequestV1, now = new Date(),
): AutomationSchedulePreviewResult {
    const booked = new Set(occupied);
    let earliest = Number.POSITIVE_INFINITY;
    for (const localTime of new Set(preferredTimes)) {
        const [hour, minute] = localTime.split(':').map(Number);
        const candidate = previewAutomationSchedule({ kind: 'cron', scheduleExpr: `${minute} ${hour} * * *`,
            everyMs: null, timezone: timeZone }, now, booked);
        if (candidate.status !== 'ready') return candidate;
        earliest = Math.min(earliest, candidate.nextRunAt);
    }
    return { status: 'ready', nextRunAt: earliest };
}
