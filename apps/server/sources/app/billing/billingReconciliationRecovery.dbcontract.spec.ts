import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { acquireGlobalLock, MIN_GLOBAL_LOCK_TTL_MS, readGlobalLockExpiryMs } from "@/storage/globalLock";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

const DAY_MS = 86_400_000;
const billingSweepLockKey = "server.billing.daily-reconciliation";
const teamProductId = "34c6bbff-168b-45a7-a383-d9a54ea1cdad";
const env = {
    HAPPIER_FEATURE_PLANS__ENABLED: "true",
    POLAR_ACCESS_TOKEN: "polar_oat_sweep_fixture",
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 90, supporter: null,
        plans: [{
            id: "plus", name: "Plus",
            limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 4, artifactStorageBytes: null },
            prices: [{ interval: "month", amountMinor: 699, currency: "usd" }],
        }],
        teams: { freeSeats: 3, limitsFromPlanId: "plus", polarProductId: teamProductId,
            seatPrices: [{ interval: "month", amountMinor: 2_400, currency: "usd" }] },
    }),
};

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeEach(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-billing-recovery-", initAuth: false });
}, 120_000);
afterEach(async () => { await harness?.close(); });

it.each(["page failure", "process loss"] as const)("recovers from %s before the next UTC day", async (interruption) => {
    const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const startedAt = new Date(today + DAY_MS / 2);
    const expired = new Date(today - DAY_MS);
    const renewed = new Date(today + 30 * DAY_MS);
    const account = await db.account.create({ data: {
        publicKey: randomUUID(), encryptionMode: "plain", plan: "plus", planSource: "polar",
        planRenews: true, planEndsAt: expired,
    } });
    const team = await db.team.create({ data: { name: "Paid Team", paidSeats: 1, planEndsAt: expired } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "owner" } });

    const reads: string[] = [];
    const fetchImpl: typeof fetch = async input => {
        const url = new URL(String(input));
        const ref = url.searchParams.get("metadata[reference_id]") ?? url.searchParams.get("metadata[team_id]");
        const items = url.pathname !== "/v1/subscriptions/" ? [] : ref === team.id ? [{
            id: "team-recovery-subscription", status: "active", product_id: teamProductId, units: 1,
            recurring_interval: "month",
            current_period_end: renewed.toISOString(), metadata: { team_id: team.id },
            product: { metadata: { happier_kind: "team" } },
        }] : ref === account.id ? [{
            id: "account-recovery-subscription", status: "active", recurring_interval: "month",
            current_period_end: renewed.toISOString(), product: { metadata: { happier_kind: "plus" } },
        }] : [];
        if (ref && items.length > 0) reads.push(ref);
        return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
    };

    const accountDelegate = db.account;
    const findAccountPage = accountDelegate.findMany;
    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(startedAt);
    const scheduledTimer = vi.spyOn(globalThis, "setTimeout");
    let pageFailed = false;
    if (interruption === "page failure") {
        // Keep Prisma's delegate intact after injecting one driver failure.
        accountDelegate.findMany = new Proxy(findAccountPage, { apply(target, receiver, args) {
            if (pageFailed || args[0]?.where?.plan?.gt !== "") return Reflect.apply(target, receiver, args);
            pageFailed = true;
            scheduledTimer.mockClear();
            throw new Error("fixture: database temporarily unavailable");
        } });
    }
    let worker: ReturnType<typeof startBillingReconciliationWorker> | null = null;
    try {
        if (interruption === "process loss") {
            // A killed worker leaves the actual lock row behind with no release or heartbeat.
            const lostWorker = await acquireGlobalLock({
                key: billingSweepLockKey, now: startedAt, ttlMs: MIN_GLOBAL_LOCK_TTL_MS,
            });
            expect(lostWorker).not.toBeNull();
        }
        worker = startBillingReconciliationWorker({ env, fetchImpl });
        if (interruption === "page failure") await vi.waitFor(() => expect(pageFailed).toBe(true));
        // Observe the retry being armed before advancing past the stale lease.
        // Match the remaining delay because waiting also advances the fake clock.
        const lostLeaseExpiresAt = startedAt.getTime() + MIN_GLOBAL_LOCK_TTL_MS;
        await vi.waitFor(() => {
            expect(scheduledTimer.mock.calls.some(([, delayMs]) => interruption === "page failure"
                ? delayMs === MIN_GLOBAL_LOCK_TTL_MS
                : delayMs != null && delayMs >= lostLeaseExpiresAt - Date.now() && delayMs <= MIN_GLOBAL_LOCK_TTL_MS)).toBe(true);
        }, { timeout: 5_000 });
        expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({
            planEndsAt: interruption === "page failure" ? renewed : expired,
        });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ planEndsAt: expired });

        await vi.advanceTimersByTimeAsync(MIN_GLOBAL_LOCK_TTL_MS);
        await vi.waitFor(async () => {
            expect(await readGlobalLockExpiryMs(billingSweepLockKey)).toBe(today + DAY_MS);
        }, { timeout: 5_000 });
        expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ planEndsAt: renewed });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ planEndsAt: renewed });
        // Teams come first, so a retry compares them again: that only reads what Polar says.
        expect(reads).toEqual(interruption === "page failure" ? [team.id, team.id, account.id] : [team.id, account.id]);
    } finally {
        await worker?.stop();
        accountDelegate.findMany = findAccountPage;
        scheduledTimer.mockRestore();
        vi.useRealTimers();
        await db.team.delete({ where: { id: team.id } });
        await db.account.delete({ where: { id: account.id } });
        await db.globalLock.deleteMany({ where: { key: billingSweepLockKey } });
    }
});
