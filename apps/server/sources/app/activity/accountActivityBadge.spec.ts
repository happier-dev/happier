import { describe, expect, it } from "vitest";

import {
    didSessionActivityBadgeSignalChange,
    type SessionActivityBadgeInputs,
} from "./accountActivityBadge";

const HOSTED_PUBLICATION = {
    currentStorageState: "hosted",
    acceptedThroughServerSeq: null,
    materializationPublicationId: null,
    materializedThroughSourceAt: null,
    publishedThroughServerSeq: null,
} as const;

function badgeInputs(overrides: Partial<SessionActivityBadgeInputs> = {}): SessionActivityBadgeInputs {
    return {
        ...HOSTED_PUBLICATION,
        active: true,
        archivedAt: null,
        seq: 5,
        pendingCount: 0,
        pendingBlockedCount: 0,
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
        latestReadyEventSeq: null,
        latestTurnStatus: null,
        lastRuntimeIssue: null,
        ...overrides,
    };
}

describe("didSessionActivityBadgeSignalChange", () => {
    // Owner decision 2026-11-04 D6 / audit 1112: ordinary messages never fan out badge pushes.
    it("schedules zero badge refreshes for ordinary messages and one for each operational attention flip", () => {
        let before = badgeInputs();
        let refreshes = 0;
        for (let seq = 6; seq <= 1005; seq += 1) {
            const after = { ...before, seq };
            refreshes += Number(didSessionActivityBadgeSignalChange(before, after));
            before = after;
        }
        expect(refreshes).toBe(0);
        const blocked = { ...before, pendingBlockedCount: 1 };
        expect(didSessionActivityBadgeSignalChange(before, blocked)).toBe(true);
        expect(didSessionActivityBadgeSignalChange(blocked, { ...blocked, pendingBlockedCount: 2 })).toBe(false);
        expect(didSessionActivityBadgeSignalChange(blocked, before)).toBe(true);
        expect(didSessionActivityBadgeSignalChange(before, { ...before, latestReadyEventSeq: 1006 })).toBe(true);
        expect(didSessionActivityBadgeSignalChange(before, { ...before, pendingPermissionRequestCount: 1 })).toBe(true);
        expect(didSessionActivityBadgeSignalChange(before, { ...before, pendingUserActionRequestCount: 1 })).toBe(true);
        expect(didSessionActivityBadgeSignalChange(before, { ...before, archivedAt: new Date(0) })).toBe(true);
    });
    it("reports a change when blocked pending delivery appears on a machine-only Session", () => {
        const before = badgeInputs({ currentStorageState: "machine_only" });
        expect(didSessionActivityBadgeSignalChange(before, { ...before, pendingBlockedCount: 1 })).toBe(true);
    });

    it("reports a change when blocked pending delivery appears", () => {
        const before = badgeInputs();
        expect(didSessionActivityBadgeSignalChange(before, { ...before, pendingBlockedCount: 1 })).toBe(true);
    });

    it("refreshes native request attention on publisher loss without refreshing quiet Sessions", () => {
        const waiting = badgeInputs({ pendingPermissionRequestCount: 1 });
        const detached = { ...waiting, active: false };
        expect(didSessionActivityBadgeSignalChange(waiting, detached)).toBe(true);

        const quiet = badgeInputs();
        expect(didSessionActivityBadgeSignalChange(quiet, { ...quiet, active: false })).toBe(false);
    });

    it("ignores the shared read cursor, which no longer decides another Account's badge", () => {
        const before = badgeInputs();
        expect(didSessionActivityBadgeSignalChange(before, { ...before, lastViewedSessionSeq: 0 })).toBe(false);
    });
});
