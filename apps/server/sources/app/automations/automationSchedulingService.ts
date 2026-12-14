import type { Prisma } from "@prisma/client";
import type { AutomationScheduleKind } from "./automationTypes";
import { CronExpressionParser } from "cron-parser";

const recurringScheduleKinds = ["cron", "interval"] as const satisfies readonly AutomationScheduleKind[];
const pendingOneTimeSchedule = { scheduleKind: "once", remainingOccurrences: 1 } as const;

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

    const expr = typeof params.scheduleExpr === "string" ? params.scheduleExpr.trim() : "";
    if (!expr) return null;

    try {
        const cron = CronExpressionParser.parse(expr, {
            currentDate: params.now,
            tz: typeof params.timezone === "string" && params.timezone.trim().length > 0
                ? params.timezone.trim()
                : "UTC",
        });
        return cron.next().toDate();
    } catch {
        return null;
    }
}
