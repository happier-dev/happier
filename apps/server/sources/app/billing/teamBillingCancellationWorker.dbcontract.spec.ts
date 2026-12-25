import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { archiveTeamInTx } from "@/app/teams/lifecycle";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { LIVE_SUBSCRIPTION_STATUSES } from "./billingFacts";
import { billingRoutes } from "./registerBillingRoutes";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-team-cancellation-sweep-", initAuth: false });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it("retries an archived Team's durable subscription revocation on the next daily sweep", async () => {
    const dayMs = 86_400_000;
    const today = new Date(Math.floor(Date.now() / dayMs) * dayMs);
    const team = await db.team.create({ data: { name: "Archived Team", paidSeats: 3, archivedAt: today } });
    const intent = await db.teamBillingCancellation.create({ data: { teamId: team.id, immediate: true } });
    const subscriptionId = "archived-team-subscription";
    let providerAvailable = false;
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === "DELETE" && url.pathname === `/v1/subscriptions/${subscriptionId}`) {
            return new Response(null, { status: providerAvailable ? 204 : 503 });
        }
        if (url.pathname !== "/v1/subscriptions/" || url.searchParams.get("metadata[team_id]") !== team.id) {
            return new Response(null, { status: 404 });
        }
        return Response.json({
            items: [{ id: subscriptionId, product_id: "team-product", status: "active",
                metadata: { team_id: team.id }, product: { metadata: { happier_kind: "team" } } }],
            pagination: { max_page: 1, total_count: 1 },
        });
    };
    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(today.getTime() + 1_000));
    const dependencies = { env: { POLAR_ACCESS_TOKEN: "polar_oat_sweep_fixture" }, fetchImpl };
    let worker = startBillingReconciliationWorker(dependencies);
    try {
        await vi.waitFor(async () => {
            expect(await db.teamBillingCancellation.findUniqueOrThrow({ where: { id: intent.id } })).toMatchObject({
                completedAt: null, lastProviderFailure: "http_503",
            });
        });
        await worker?.stop();
        providerAvailable = true;
        vi.setSystemTime(new Date(today.getTime() + dayMs + 1_000));
        worker = startBillingReconciliationWorker(dependencies);
        await vi.waitFor(async () => {
            expect(await db.teamBillingCancellation.findUniqueOrThrow({ where: { id: intent.id } })).toMatchObject({
                completedAt: expect.any(Date), providerOutcome: "revoked", lastProviderFailure: null,
            });
        });
    } finally {
        await worker?.stop();
        vi.useRealTimers();
    }
});

it("recovers first Team payments with lost webhooks and revokes late payments to archived Teams", async () => {
    const dayMs = 86_400_000;
    const start = new Date(Date.now() + 2 * dayMs);
    const periodEnd = new Date(start.getTime() + 30 * dayMs).toISOString();
    const productId = "34c6bbff-168b-45a7-a383-d9a54ea1cdad";
    const env = {
        POLAR_ACCESS_TOKEN: "polar_oat_sweep_fixture",
        POLAR_WEBHOOK_SECRET: `whsec_${Buffer.from("polar-team-checkout-sweep-fixture").toString("base64")}`,
        HAPPIER_FEATURE_PLANS__ENABLED: "true",
        HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 90, plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans, supporter: null,
            teams: {
                freeSeats: 3, limitsFromPlanId: "plus", polarProductId: productId,
                seatPrices: [{ interval: "month", amountMinor: 2400, currency: "usd" }],
            },
        }),
    };
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    await db.accountEmail.create({ data: { accountId: owner.id, address: "owner@example.com", normalizedEmail: "owner@example.com" } });
    const newTeam = async (name: string) => {
        const team = await db.team.create({ data: { name } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        return team;
    };
    const open = await newTeam("Paid first checkout");
    const archived = await newTeam("Archive before payment");
    const free = await newTeam("Free without checkout");
    const checkouts = new Map<string, number>();
    const subscriptionReads: string[] = [];
    const discoveryPages: number[] = [];
    const revocations: string[] = [];
    let paid = false;
    const subscription = (teamId: string) => ({
        id: `sub-${teamId}`, product_id: productId, status: "active", units: checkouts.get(teamId),
        recurring_interval: "month",
        current_period_end: periodEnd, metadata: { team_id: teamId }, product: { metadata: { happier_kind: "team" } },
    });
    const page = (items: unknown[], maxPage = 1, totalCount = items.length) => Response.json({
        items, pagination: { max_page: maxPage, total_count: totalCount },
    });
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/v1/checkouts/" && init?.method === "POST") {
            const body = JSON.parse(String(init.body));
            const teamId = String(body.metadata.team_id);
            expect(body).toMatchObject({ products: [productId], external_customer_id: `team:${teamId}`, units: 1 });
            checkouts.set(teamId, body.units);
            return Response.json({ url: "https://buy.polar.sh/team-first-checkout" });
        }
        if (url.pathname === "/v1/customers/" && init?.method === "POST") return Response.json({ id: "team-customer" });
        if (url.pathname === "/v1/orders/") return page([]);
        // Checkout first asks whether the Team has a live subscription already.
        if (url.pathname === "/v1/subscriptions/" && !paid) return page([]);
        if (url.pathname === "/v1/subscriptions/") {
            const teamId = url.searchParams.get("metadata[team_id]");
            if (teamId) {
                subscriptionReads.push(teamId);
                return page(checkouts.has(teamId) ? [subscription(teamId)] : []);
            }
            expect(url.searchParams.get("product_id")).toBe(productId);
            expect(new Set(url.searchParams.getAll("status"))).toEqual(LIVE_SUBSCRIPTION_STATUSES);
            expect(new Headers(init?.headers).get("Polar-Version")).toBe("2026-10");
            const pageNumber = Number(url.searchParams.get("page"));
            discoveryPages.push(pageNumber);
            return page(pageNumber === 1 ? [subscription(archived.id)] : [subscription(archived.id), subscription(open.id)], 2, 3);
        }
        if (url.pathname === `/v1/subscriptions/sub-${archived.id}` && init?.method === "DELETE") {
            revocations.push(url.pathname);
            return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
    };
    const app = createAuthenticatedTestApp();
    billingRoutes(app, { env, fetchImpl });
    try {
        for (const teamId of [open.id, archived.id]) {
            const checkout = await app.inject({
                method: "POST", url: `/v1/teams/${teamId}/billing/checkout`, headers: { "x-test-user-id": owner.id },
            });
            expect(checkout.statusCode, checkout.body).toBe(200);
            expect(checkout.json()).toEqual({ url: "https://buy.polar.sh/team-first-checkout" });
        }
    } finally {
        await app.close();
    }
    await expect(inTx(tx => archiveTeamInTx(tx, { teamId: archived.id, actorAccountId: owner.id, env: {} })))
        .resolves.toMatchObject({ ok: true });
    expect(checkouts.size).toBe(2);
    expect(await db.teamBillingCancellation.count({ where: { teamId: archived.id } })).toBe(0);
    expect((await db.team.findUniqueOrThrow({ where: { id: open.id } })).paidSeats).toBe(0);
    paid = true;

    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(start);
    const worker = startBillingReconciliationWorker({ env, fetchImpl });
    try {
        await vi.waitFor(async () => {
            const team = await db.team.findUniqueOrThrow({ where: { id: open.id } });
            const cancellation = await db.teamBillingCancellation.findFirst({ where: { teamId: archived.id } });
            expect({ seats: team.paidSeats, until: team.planEndsAt?.toISOString(), cancellation }).toMatchObject({
                seats: 1, until: periodEnd, cancellation: { completedAt: expect.any(Date), providerOutcome: "revoked" },
            });
        });
        expect(discoveryPages).toEqual([1, 2]);
        expect(subscriptionReads.filter(id => id === open.id)).toHaveLength(1);
        expect(subscriptionReads).not.toContain(free.id);
        expect(revocations).toEqual([`/v1/subscriptions/sub-${archived.id}`]);
        await expect(db.team.findUniqueOrThrow({ where: { id: archived.id } })).resolves.toMatchObject({ paidSeats: 0 });
    } finally {
        await worker?.stop();
        vi.useRealTimers();
    }
});
