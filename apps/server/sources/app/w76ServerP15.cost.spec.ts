import { afterEach, describe, expect, it, vi } from "vitest";

const zArrayCounter = vi.hoisted(() => ({ count: 0 }));
const permissionQueryTracker = vi.hoisted(() => {
    let inFlight = 0;
    let maxInFlight = 0;
    return {
        reset() {
            inFlight = 0;
            maxInFlight = 0;
        },
        getMaxInFlight() {
            return maxInFlight;
        },
        async runQuery() {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            try {
                await new Promise((resolve) => setTimeout(resolve, 20));
                return [];
            } finally {
                inFlight -= 1;
            }
        },
    };
});

vi.mock("zod/mini", async (importOriginal) => {
    const actual = await importOriginal<typeof import("zod/mini")>();
    const wrappedArray = (...args: Parameters<typeof actual.array>) => {
        zArrayCounter.count += 1;
        return actual.array(...args);
    };
    const wrappedZ = new Proxy(actual.z, {
        get(target, prop, receiver) {
            if (prop === "array") return wrappedArray;
            return Reflect.get(target, prop, receiver);
        },
    });
    return { ...actual, array: wrappedArray, z: wrappedZ };
});

vi.mock("@/storage/db", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/db")>();
    const proxiedDb = new Proxy(actual.db, {
        get(target, prop, receiver) {
            if (prop === "$queryRaw") {
                return () => permissionQueryTracker.runQuery();
            }
            return Reflect.get(target, prop, receiver);
        },
    });
    return { ...actual, db: proxiedDb };
});

import { createSqlPluginPermissionGrantStore } from "@/app/plugins/permissions/storage";
import { resolveUsageLegacyReportRows } from "@/app/usage/query/projectUsageAnalyticsPopulation";
import { updateSessionAgentState } from "@/app/session/sessionWriteService";

describe("W76-SERVER-P15 CPU, Allocation & Parallel IO cost contracts (unit)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("Pillar 2B (plugins/permissions/storage): overlaps grants and pendingRequests $queryRaw reads in list()", async () => {
        permissionQueryTracker.reset();
        const store = createSqlPluginPermissionGrantStore();
        const result = await store.list({ accountId: "acc-1", limit: 20 });

        expect(result).toEqual({ grants: [], pendingRequests: [] });
        expect(permissionQueryTracker.getMaxInFlight()).toBe(2);
    });

    it("Pillar 3A (sessionWriteService): updateSessionAgentState constructs 0 runtime z.array schemas across calls while still rejecting invalid occurrences", async () => {
        zArrayCounter.count = 0;

        for (let i = 0; i < 10; i += 1) {
            const res = await updateSessionAgentState({
                actorUserId: "",
                sessionId: "sess-1",
                expectedVersion: 1,
                agentStateCiphertext: null,
            });
            expect(res).toEqual({ ok: false, error: "invalid-params" });
        }
        const badOcc = await updateSessionAgentState({
            actorUserId: "acc-1",
            sessionId: "sess-1",
            expectedVersion: 1,
            agentStateCiphertext: null,
            userActionRequiredOccurrences: [{ invalid: true }] as never,
        });
        expect(badOcc).toEqual({ ok: false, error: "invalid-params" });
        expect(zArrayCounter.count).toBe(0);
    });

    it("Pillar 3D-a (projectUsageAnalyticsPopulation): resolveUsageLegacyReportRows uses 0 JSON.stringify calls across 200 reports and preserves null/duplicate semantics", () => {
        const now = new Date(1_700_000_000_000);
        const bridges = Array.from({ length: 100 }, (_, i) => ({
            sessionId: i === 0 ? null : `sess-${i}`,
            key: i === 1 ? null : `key-${i}`,
        }));
        const reports = Array.from({ length: 200 }, (_, i) => ({
            id: `rep-${i}`,
            sessionId: i === 0 ? null : `sess-${i}`,
            key: i === 1 ? null : `key-${i}`,
            updatedAt: now,
            createdAt: now,
            data: { tokens: { total: 10 }, cost: { total: 0.01 } },
        }));
        reports.push({ ...reports[150]!, id: "rep-dup" });

        const stringifySpy = vi.spyOn(JSON, "stringify");
        const out = resolveUsageLegacyReportRows(reports as never, bridges);

        expect(out.length).toBe(100);
        expect(out[0]?.id).toBe("legacy-report:rep-100");
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });
});
