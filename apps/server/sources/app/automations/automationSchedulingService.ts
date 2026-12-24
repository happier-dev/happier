import type { Prisma } from "@prisma/client";
import type { AutomationScheduleKind } from "./automationTypes";
import { CronExpressionParser } from "cron-parser";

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

export function computeNextDueAtForAutomation(params: {
    now: Date;
    scheduleKind: AutomationScheduleKind;
    everyMs: number | null;
    scheduleExpr: string | null;
    timezone?: string | null;
    scheduledAt?: Date | null;
    intervalAnchor?: Date;
}): Date | null {
    if (params.scheduleKind === "once") return params.scheduledAt ?? null;
    if (params.scheduleKind === "interval") {
        if (typeof params.everyMs !== "number" || !Number.isFinite(params.everyMs) || params.everyMs <= 0) {
            return null;
        }
        const now = params.now.getTime();
        const period = Math.floor(params.everyMs);
        if (!params.intervalAnchor) return new Date(now + period);
        const anchor = params.intervalAnchor.getTime();
        const elapsedPeriods = Math.max(0, Math.floor((now - anchor) / period) + 1);
        return new Date(anchor + elapsedPeriods * period);
    }

    return createAutomationCronOccurrences(params.scheduleExpr, params.timezone, params.now)?.() ?? null;
}

/** One parsed schedule advances across calendar and daylight-saving transitions. */
export function createAutomationCronOccurrences(
    scheduleExpr: string | null, timezone: string | null | undefined, now: Date,
): (() => Date | null) | null {
    const expr = typeof scheduleExpr === "string" ? scheduleExpr.trim() : "";
    if (!expr) return null;
    try {
        const cron = CronExpressionParser.parse(expr, {
            currentDate: now,
            tz: typeof timezone === "string" && timezone.trim().length > 0 ? timezone.trim() : "UTC",
        });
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
