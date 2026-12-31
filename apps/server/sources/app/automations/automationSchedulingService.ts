import type { Prisma } from "@prisma/client";
import type { AutomationScheduleKind } from "./automationTypes";
import { CronExpressionParser } from "cron-parser";
import { resolveAutomationCronTimezone } from "@happier-dev/protocol/automations/automationSchedule";

const recurringScheduleKinds = ["cron", "interval"] as const satisfies readonly AutomationScheduleKind[];
const pendingOneTimeSchedule = { scheduleKind: "once", remainingOccurrences: 1 } as const;

export function isCanonicalScheduleKind(value: string | null): value is AutomationScheduleKind {
    return value === "cron" || value === "interval" || value === "once";
}

/**
 * The stored column's type still names the retired `manual` kind. No writer stores it and the trigger's arm
 * check refuses it, so a row that carries it is broken.
 */
export function readAutomationScheduleKind(stored: string | null): AutomationScheduleKind | null {
    if (stored === null || isCanonicalScheduleKind(stored)) return stored;
    throw new Error(`Automation trigger row has the retired schedule kind ${stored}`);
}

function requiredScheduleField<T>(value: T | null | undefined, field: string): T {
    if (value === null || value === undefined) throw new Error(`Automation schedule trigger row has no ${field}`);
    return value;
}

/** The stored schedule as people's devices read it; the trigger's arm check stores these fields for each kind. */
export function projectStoredAutomationSchedule(trigger: Readonly<{ scheduleKind: string | null; scheduledAt?: Date | null;
    scheduleExpr: string | null; everyMs: number | null; timezone: string | null }>) {
    const kind = requiredScheduleField(readAutomationScheduleKind(trigger.scheduleKind), "scheduleKind");
    switch (kind) {
        case "once": return { kind, scheduledAt: requiredScheduleField(trigger.scheduledAt, "scheduledAt").getTime() };
        case "cron": return { kind, scheduleExpr: requiredScheduleField(trigger.scheduleExpr, "scheduleExpr"), everyMs: null, timezone: trigger.timezone };
        case "interval": return { kind, scheduleExpr: null, everyMs: requiredScheduleField(trigger.everyMs, "everyMs"), timezone: trigger.timezone };
    }
}

export const runnableAutomationScheduleWhere = {
    kind: "schedule",
    enabled: true,
    deletedAt: null,
    OR: [
        { scheduleKind: { in: [...recurringScheduleKinds] } },
        pendingOneTimeSchedule,
    ],
} satisfies Prisma.AutomationTriggerWhereInput;

export function isRunnableAutomationSchedule(trigger: Readonly<{
    kind: string;
    enabled: boolean;
    deletedAt: Date | null;
    scheduleKind?: string | null;
    remainingOccurrences?: number | null;
}>): boolean {
    return trigger.kind === runnableAutomationScheduleWhere.kind
        && trigger.enabled === runnableAutomationScheduleWhere.enabled
        && trigger.deletedAt === runnableAutomationScheduleWhere.deletedAt
        && (recurringScheduleKinds.some(kind => kind === trigger.scheduleKind)
            || trigger.scheduleKind === pendingOneTimeSchedule.scheduleKind
                && trigger.remainingOccurrences === pendingOneTimeSchedule.remainingOccurrences);
}

export type AutomationScheduleTiming = Readonly<{
    scheduleKind: AutomationScheduleKind;
    everyMs: number | null;
    scheduleExpr: string | null;
    timezone?: string | null;
}>;

function readIntervalPeriodMs(everyMs: number | null): number | undefined {
    return typeof everyMs === "number" && Number.isFinite(everyMs) && everyMs > 0 ? Math.floor(everyMs) : undefined;
}

/** Duration between this admitted occurrence and the prior tick of the same schedule. */
export function readAutomationPriorSchedulePeriodMs(
    schedule: AutomationScheduleTiming,
    occurrence: Date,
): number | undefined {
    if (schedule.scheduleKind === "interval") return readIntervalPeriodMs(schedule.everyMs) || undefined;
    if (schedule.scheduleKind !== "cron" || !schedule.scheduleExpr) return undefined;
    try {
        const previous = parseAutomationCronExpression(schedule.scheduleExpr, schedule.timezone, occurrence).prev().toDate();
        const periodMs = occurrence.getTime() - previous.getTime();
        return periodMs > 0 ? periodMs : undefined;
    } catch {
        return undefined;
    }
}

export function computeNextDueAtForAutomation(params: AutomationScheduleTiming & {
    now: Date;
    scheduledAt?: Date | null;
    intervalAnchor?: Date;
}): Date | null {
    if (params.scheduleKind === "once") return params.scheduledAt ?? null;
    if (params.scheduleKind === "interval") {
        const period = readIntervalPeriodMs(params.everyMs);
        if (period === undefined) return null;
        const now = params.now.getTime();
        if (!params.intervalAnchor) return new Date(now + period);
        const anchor = params.intervalAnchor.getTime();
        const elapsedPeriods = Math.max(0, Math.floor((now - anchor) / period) + 1);
        return new Date(anchor + elapsedPeriods * period);
    }

    return createAutomationCronOccurrences(params.scheduleExpr, params.timezone, params.now)?.() ?? null;
}

export function parseAutomationCronExpression(scheduleExpr: string, timezone?: string | null, now?: Date) {
    const expr = scheduleExpr.trim();
    return CronExpressionParser.parse(expr, {
        currentDate: now,
        tz: resolveAutomationCronTimezone(timezone),
        hashSeed: expr,
    });
}

/** One parsed schedule advances across calendar and daylight-saving transitions. */
export function createAutomationCronOccurrences(
    scheduleExpr: string | null, timezone: string | null | undefined, now: Date,
): (() => Date | null) | null {
    const expr = typeof scheduleExpr === "string" ? scheduleExpr.trim() : "";
    if (!expr) return null;
    try {
        const cron = parseAutomationCronExpression(expr, timezone, now);
        return () => {
            try {
                return cron.next().toDate();
            } catch {
                return null;
            }
        };
    } catch {
        return null;
    }
}
