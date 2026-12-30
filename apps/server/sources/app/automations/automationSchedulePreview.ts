import { AutomationScheduleSchema, type AutomationPreferredSlotRequestV1,
    type AutomationSchedulePreviewResult, type AutomationSchedulePreviewResultV2 } from '@happier-dev/protocol/automations/automationSchedule';
import { AutomationValidationError, parseAutomationScheduleInput } from './automationValidation';
import { computeNextDueAtForAutomation, createAutomationCronOccurrences } from './automationSchedulingService';

/** The same admission and timezone evaluator used when a schedule is saved, without persistence. */
export function previewAutomationSchedule(
    raw: unknown, now = new Date(), occupied?: ReadonlySet<number>, includeUpcomingOccurrences = true,
): AutomationSchedulePreviewResultV2 {
    const parsed = AutomationScheduleSchema.safeParse(raw);
    if (!parsed.success) return { status: 'invalid_schedule' };
    const value = parsed.data;
    try {
        const schedule = parseAutomationScheduleInput(value.kind === 'once' ? value
            : value.kind === 'cron' ? { kind: value.kind, scheduleExpr: value.scheduleExpr, timezone: value.timezone }
                : { kind: value.kind, everyMs: value.everyMs, timezone: value.timezone });
        const nextCron = schedule.kind === 'cron'
            ? createAutomationCronOccurrences(schedule.scheduleExpr, schedule.timezone, now) : null;
        let after = now;
        const nextRunAts: number[] = [];
        const occurrenceCount = includeUpcomingOccurrences ? 3 : 1;
        while (nextRunAts.length < occurrenceCount) {
            const due = schedule.kind === 'cron' ? nextCron?.() : computeNextDueAtForAutomation({
                now: after, scheduleKind: schedule.kind, scheduleExpr: null,
                everyMs: schedule.kind === 'interval' ? schedule.everyMs : null,
                scheduledAt: schedule.kind === 'once' ? new Date(schedule.scheduledAt) : null,
            });
            if (!due || !Number.isFinite(due.getTime())) break;
            const instant = due.getTime();
            if (!occupied?.has(instant)) nextRunAts.push(instant);
            if (schedule.kind === 'once') break;
            after = due;
        }
        const [nextRunAt] = nextRunAts;
        if (nextRunAt === undefined) return { status: 'invalid_schedule' };
        return includeUpcomingOccurrences ? { status: 'ready', nextRunAt, nextRunAts } : { status: 'ready', nextRunAt };
    } catch (error) {
        if (error instanceof AutomationValidationError) return { status: 'invalid_schedule' };
        throw error;
    }
}

export function previewPreferredAutomationSlot(
    { timeZone, preferredTimes, occupied, notBefore = 0 }: AutomationPreferredSlotRequestV1, now = new Date(),
): AutomationSchedulePreviewResult {
    // An occurrence is always later than its start, so the start stands just before the chosen instant.
    const start = notBefore > now.getTime() ? new Date(notBefore - 1) : now;
    const booked = new Set(occupied);
    let earliest = Number.POSITIVE_INFINITY;
    const bookedStarts: Array<{ time: number; next: () => Date | null }> = [];
    // A free first occurrence bounds how far a booked preference can affect the result.
    try {
        for (const localTime of new Set(preferredTimes)) {
            const [hour, minute] = localTime.split(':').map(Number);
            const schedule = parseAutomationScheduleInput({
                kind: 'cron', scheduleExpr: `${minute} ${hour} * * *`, timezone: timeZone,
            });
            const next = createAutomationCronOccurrences(schedule.scheduleExpr ?? null, schedule.timezone, start);
            const first = next?.();
            if (!next || !first) return { status: 'invalid_schedule' };
            const time = first.getTime();
            if (booked.has(time)) {
                bookedStarts.push({ time, next });
            } else {
                earliest = Math.min(earliest, time);
            }
        }
    } catch (error) {
        if (error instanceof AutomationValidationError) return { status: 'invalid_schedule' };
        throw error;
    }
    for (const booking of bookedStarts) {
        let time = booking.time;
        while (time < earliest && booked.has(time)) {
            const occurrence = booking.next();
            if (!occurrence) return { status: 'invalid_schedule' };
            time = occurrence.getTime();
        }
        earliest = Math.min(earliest, time);
    }
    return Number.isFinite(earliest) ? { status: 'ready', nextRunAt: earliest } : { status: 'invalid_schedule' };
}
