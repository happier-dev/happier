import { describe, expect, it, vi } from "vitest";

import { computeNextDueAtForAutomation, readAutomationScheduleKind } from "./automationSchedulingService";

import { assertHostedDataViewSchedule } from "./automationValidation";
import { isPrivateBrokerDueOccurrence } from "@/app/deployments/privateBroker/privateBrokerSchedule";

describe("automationSchedulingService", () => {
    it("keeps an admitted hashed cron on the same hourly phase across independent due checks", () => {
        const now = new Date("2026-02-12T10:00:00.000Z");
        const schedule = { kind: "cron", everyMs: null, scheduleExpr: "H * * * *", timezone: "UTC" } as const;
        const random = vi.spyOn(Math, "random").mockReturnValue(0);
        try {
            expect(() => assertHostedDataViewSchedule(schedule)).not.toThrow();
            const first = computeNextDueAtForAutomation({ ...schedule, scheduleKind: schedule.kind, now })!;
            expect(first).toBeInstanceOf(Date);

            random.mockReturnValue(0.9);
            const second = computeNextDueAtForAutomation({ ...schedule, scheduleKind: schedule.kind, now: first })!;
            expect(second.getTime() - first.getTime()).toBe(3_600_000);
            expect(isPrivateBrokerDueOccurrence({ schedule, startsAt: now.getTime() }, first.getTime(), second.getTime())).toBe(true);
        } finally {
            random.mockRestore();
        }
    });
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

    it.each([
        ["spring", "2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z", "2027-03-28T01:30:00.000Z", "2027-03-29T00:30:00.000Z", 23],
        ["autumn", "2027-10-30T22:00:00Z", "2027-10-31T23:00:00Z", "2027-10-31T00:30:00.000Z", "2027-11-01T01:30:00.000Z", 25],
    ])("computes daily and hourly Berlin occurrences through the %s clock change", (_season, start, end, dailyDue, nextDailyDue, hours) => {
        const timezone = "Europe/Berlin";
        const first = new Date(start);
        const daily = { scheduleKind: "cron", scheduleExpr: "30 2 * * *", everyMs: null, timezone } as const;
        const dayOccurrence = computeNextDueAtForAutomation({ ...daily, now: first });
        expect(dayOccurrence?.toISOString()).toBe(dailyDue);
        expect(computeNextDueAtForAutomation({ ...daily, now: dayOccurrence! })?.toISOString()).toBe(nextDailyDue);

        const hourly = { scheduleKind: "cron", scheduleExpr: "0 * * * *", everyMs: null, timezone } as const;
        const interval = { scheduleKind: "interval", scheduleExpr: null, everyMs: 3_600_000, timezone, intervalAnchor: first } as const;
        for (const schedule of [hourly, interval]) {
            let now = new Date(first.getTime() - 1);
            for (let hour = 0; hour <= hours; hour++) {
                const next = computeNextDueAtForAutomation({ ...schedule, now });
                expect(next?.getTime()).toBe(first.getTime() + hour * 3_600_000);
                now = next!;
            }
            expect(now.toISOString()).toBe(new Date(end).toISOString());
        }
    });
});

it("reads the schedule kinds a trigger row can hold and refuses the retired one", () => {
    expect(["cron", "interval", "once", null].map(readAutomationScheduleKind)).toEqual(["cron", "interval", "once", null]);
    expect(() => readAutomationScheduleKind("manual")).toThrow("retired schedule kind manual");
});
