import { describe, expect, it } from "vitest";

import { computeNextDueAtForAutomation, readAutomationScheduleKind } from "./automationSchedulingService";

describe("automationSchedulingService", () => {
    it("computes next due time for interval schedules", () => {
        const now = new Date("2026-02-12T10:00:00.000Z");
        const due = computeNextDueAtForAutomation({
            now,
            scheduleKind: "interval",
            everyMs: 5 * 60_000,
            scheduleExpr: null,
            timezone: null,
        });

        expect(due?.toISOString()).toBe("2026-02-12T10:05:00.000Z");
    });

    it("returns null when everyMs is invalid", () => {
        const due = computeNextDueAtForAutomation({
            now: new Date("2026-02-12T10:00:00.000Z"),
            scheduleKind: "interval",
            everyMs: null,
            scheduleExpr: null,
            timezone: null,
        });

        expect(due).toBeNull();
    });

    it("keeps an installed Data View interval on its signed phase after a delayed wake", () => {
        const due = computeNextDueAtForAutomation({
            now: new Date("2026-02-12T10:16:23.000Z"),
            scheduleKind: "interval",
            everyMs: 15 * 60_000,
            intervalAnchor: new Date("2026-02-12T10:00:00.000Z"),
            scheduleExpr: null,
        });

        expect(due?.toISOString()).toBe("2026-02-12T10:30:00.000Z");
    });

    it("computes next due time for cron schedules in UTC", () => {
        const now = new Date("2026-02-12T10:00:00.000Z");
        const due = computeNextDueAtForAutomation({
            now,
            scheduleKind: "cron",
            everyMs: null,
            scheduleExpr: "*/5 * * * *",
            timezone: "UTC",
        });

        expect(due?.toISOString()).toBe("2026-02-12T10:05:00.000Z");
    });

});

it("reads the schedule kinds a trigger row can hold and refuses the retired one", () => {
    expect(["cron", "interval", "once", null].map(readAutomationScheduleKind)).toEqual(["cron", "interval", "once", null]);
    expect(() => readAutomationScheduleKind("manual")).toThrow("retired schedule kind manual");
});
