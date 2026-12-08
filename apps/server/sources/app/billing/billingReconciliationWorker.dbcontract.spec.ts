import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { createPolarClient } from "./polarClient";
import { reconcileBillingForRef } from "./reconcileBilling";

const DAY_MS = 86_400_000;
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
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-billing-reconcile-sweep-", initAuth: false });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it("repairs overdue and unverified Accounts and Team seat drift on the daily worker's provider pass", async () => {
    const now = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);
    const expired = new Date(now.getTime() - DAY_MS);
    const renewed = new Date(now.getTime() + 30 * DAY_MS);
    const account = (id: string, paid = false) => db.account.create({ data: {
        id, publicKey: randomUUID(), encryptionMode: "plain",
        ...(paid ? { plan: "plus", planSource: "polar", planRenews: true, planEndsAt: expired } : {}),
    } });
    const failing = await account("caaaaaaaaaaaaaaaaaaaaaaa1", true);
    const overdue = await account("caaaaaaaaaaaaaaaaaaaaaaa2");
    const recovery = await account("caaaaaaaaaaaaaaaaaaaaaaa3");
    const fresh = await account("caaaaaaaaaaaaaaaaaaaaaaa4");
    await account("caaaaaaaaaaaaaaaaaaaaaaa5");
    await db.planGrant.create({ data: { accountId: recovery.id, planId: "plus", startsAt: now, endsAt: new Date(now.getTime() + 3 * DAY_MS), source: "manual" } });
    await expect(reconcileBillingForRef(recovery.id, { env, localOnly: true })).resolves.toMatchObject({ providerRecoveryNeeded: true });
    const team = await db.team.create({ data: { name: "Paid Team", paidSeats: 3, planEndsAt: expired } });
    const archived = await db.team.create({ data: { name: "Archived Team", paidSeats: 3, archivedAt: now } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: fresh.id, role: "owner" } });

    let accountPeriodEnd = expired;
    let fail = true;
    let teamUnits = 3;
    let pendingUnits: number | null = null;
    const decreaseRequests: unknown[] = [];
    const reads: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === "PATCH" && url.pathname === "/v1/subscriptions/team-subscription") {
            const body = JSON.parse(String(init.body));
            decreaseRequests.push(body);
            if (decreaseRequests.length === 1) return new Response(null, { status: 503 });
            pendingUnits = body.units;
            return Response.json({ units: teamUnits, pending_update: { units: pendingUnits } });
        }
        const ref = url.searchParams.get("metadata[reference_id]") ?? url.searchParams.get("metadata[team_id]");
        if (!ref) return new Response(null, { status: 404 });
        if (url.pathname === "/v1/subscriptions/") reads.push(ref);
        if (ref === failing.id && fail) return new Response(null, { status: 503 });
        const items = url.pathname !== "/v1/subscriptions/" ? [] : ref === team.id ? [{
            id: "team-subscription", status: "active", product_id: teamProductId, units: teamUnits,
            current_period_end: renewed.toISOString(), metadata: { team_id: team.id },
            product: { metadata: { happier_kind: "team" } },
            pending_update: pendingUnits === null ? null : { units: pendingUnits },
        }] : ref === archived.id ? [] : [{
            id: `subscription-${ref}`, status: "active", recurring_interval: "month",
            current_period_end: (ref === overdue.id ? accountPeriodEnd : renewed).toISOString(),
            product: { metadata: { happier_kind: "plus" } },
        }];
        return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
    };
    const polar = createPolarClient({ accessToken: env.POLAR_ACCESS_TOKEN, baseUrl: "https://api.polar.sh", webhookSecret: null }, fetchImpl);
    await reconcileBillingForRef(overdue.id, { env, polar });
    await reconcileBillingForRef(fresh.id, { env, polar });
    expect(await db.account.findUniqueOrThrow({ where: { id: overdue.id } })).toMatchObject({ planEndsAt: expired });
    expect(await db.account.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ planEndsAt: renewed });
    accountPeriodEnd = renewed;
    reads.length = 0;

    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(now.getTime() + 1_000));
    const worker = startBillingReconciliationWorker({ env, fetchImpl });
    const replica = startBillingReconciliationWorker({ env, fetchImpl });
    try {
        await vi.waitFor(async () => {
            expect(decreaseRequests).toEqual([{ units: 1, proration_behavior: "next_period" }]);
        });
        expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ paidSeats: 3 });
        expect(await db.account.findUniqueOrThrow({ where: { id: overdue.id } })).toMatchObject({ planEndsAt: renewed });
        expect(await db.account.findUniqueOrThrow({ where: { id: recovery.id } })).toMatchObject({ planSource: "polar", planEndsAt: renewed });
        expect(await db.account.findUniqueOrThrow({ where: { id: failing.id } })).toMatchObject({ planEndsAt: expired });
        expect(reads.slice().sort()).toEqual([failing.id, overdue.id, recovery.id, team.id].sort());

        fail = false;
        await vi.advanceTimersByTimeAsync(DAY_MS);
        await vi.waitFor(async () => {
            expect(await db.account.findUniqueOrThrow({ where: { id: failing.id } })).toMatchObject({ planEndsAt: renewed });
            expect(pendingUnits).toBe(1);
        });
        expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ paidSeats: 3, planEndsAt: renewed });

        teamUnits = 1;
        pendingUnits = null;
        await vi.advanceTimersByTimeAsync(DAY_MS);
        await vi.waitFor(async () => {
            expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ paidSeats: 1 });
        });
        expect(decreaseRequests).toHaveLength(2);
    } finally {
        await Promise.all([worker?.stop(), replica?.stop()]);
        vi.useRealTimers();
    }
});
