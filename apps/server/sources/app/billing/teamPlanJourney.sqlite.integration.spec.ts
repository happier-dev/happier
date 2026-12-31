import { createHmac, randomUUID } from "node:crypto";

import { createActionExecutor } from "@happier-dev/protocol/actions";
import { projectConfirmedHomeActionRefusal } from "@happier-dev/protocol/actions/executor/actionFailureEnvelope";
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from "@happier-dev/protocol/approvals/approvalRequestV1";
import { decideApprovalRequestTransition } from "@happier-dev/protocol/approvals/approvalRequestTransition";

import { readNextTeamSeatChargeV1, readTeamInvitationSeatPurchaseV1, readTeamSeatPurchaseTermsV1, TEAM_SEATS_GET_ACTION_ID_V1, TeamSeatsV1Schema } from "@happier-dev/protocol/teams";
import { BillingRefreshResultV1Schema } from "@happier-dev/protocol/plans/accountPlanV1";
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { deleteAccountForErasure } from "@/app/plugins/data/accountDataErase";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { registerTeamInvitationRoutes } from "@/app/teams/invitations/registerTeamInvitationRoutes";
import { registerTeamMemberRoutes } from "@/app/teams/memberships/registerTeamMemberRoutes";
import { registerTeamRoutes } from "@/app/teams/registerTeamRoutes";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { logger } from "@/utils/logging/log";

import { startBillingReconciliationWorker } from "./billingReconciliationWorker";
import { reconcileBillingForRef } from "./reconcileBilling";
import { isPolarOrderOfCustomer, provePolarCustomer } from "./polarCheckoutReceipt";
import { createPolarClient, teamCustomerId } from "./polarClient";
import { billingRoutes } from "./registerBillingRoutes";

const productId = "34c6bbff-168b-45a7-a383-d9a54ea1cdad";
const managedServersProductId = "7d0a6a0e-6f43-4a53-9e0a-0f1b7a0c9d11";
const serverMonitorsProductId = "7d0a6a0e-6f43-4a53-9e0a-0f1b7a0c9d12";
const signingKey = Buffer.from("team-journey-webhook-signing-key");
const DAY_MS = 86_400_000;
const PERIOD_MS = 30 * DAY_MS;
const SEAT_CENTS = 2400;

type Charge = Readonly<{ reason: string; amount: number; paid: boolean }>;
type Subscription = {
    id: string; teamId: string; status: string; units: number; pendingUnits: number | null;
    start: number; end: number; cancelAtPeriodEnd: boolean; payerId: string; startedAt: number; endedAt: number | null;
    recurringIntervalCount?: number;
};
type Customer = { readonly id: string; readonly externalId: string; email: string; readonly team: boolean; readonly name: string | null };
type Order = Charge & Readonly<{ refunded?: true; id: string; teamId: string; subscriptionId: string; checkoutId: string | null; createdAt: number; payerId: string }>;

/**
 * Polar as the Team flow sees it. The rules follow Polar's own subscription service: an ending
 * subscription refuses unit changes, `invoice` charges the rest of the period or changes nothing,
 * and `prorate` (the organization default) puts that amount on the next bill.
 */
function createPolarSimulator() {
    const checkouts = new Map<string, { teamId: string; payerId: string; units: number; paid: boolean }>();
    /** One individual customer per e-mail; a customer of type team only names its owner's e-mail. */
    const customers: Customer[] = [];
    /** Customers with a running plan of their own: the organization allows one running subscription per customer. */
    const personalPlans = new Set<string>();
    /** Always-On extras a person pays for themselves. */
    const extras: { id: string; accountId: string; productId: string; units: number; status: string; start: number; end: number }[] = [];
    let openExtraCheckout: { accountId: string; productId: string; units: number } | null = null;
    const personalOrders: { id: string; accountId: string; customerId: string }[] = [];
    const customerOf = (externalId: string) => customers.find(item => item.externalId === externalId);
    const teamCustomer = (teamId: string) => customerOf(`team:${teamId}`)?.id ?? null;
    const subscriptions: Subscription[] = [];
    const orders: Order[] = [];
    const nextBill = new Map<string, number>();
    const state = { cardRefused: false, unitChangesDown: false, unitAnswersLost: false, unitAnswersCutOff: false, ordersDown: false, teamListDown: false, customerRefused: false, unlistedSubscriptionId: null as string | null };
    /** Runs once, after Polar answered the first unit change and before the Home hears it. */
    let duringUnitChange: (() => Promise<void>) | null = null;
    let duringSubscriptionLookup: (() => Promise<void>) | null = null;
    let beforeReduction: (() => Promise<void>) | null = null;
    /** Customer lookups that wait for each other, so two presses see the same moment. */
    let customerLookups: { expected: number; arrived: number; all: Promise<void>; open: () => void } | null = null;
    let unitChangeAttempts = 0;
    const teamReads = { checkouts: 0, orders: 0, subscriptions: 0 };
    const order = (subscription: Subscription, reason: string, amount: number, paid: boolean, checkoutId: string | null = null) => {
        orders.push({ id: randomUUID(), teamId: subscription.teamId, subscriptionId: subscription.id, checkoutId,
            reason, amount, paid, createdAt: Date.now(), payerId: subscription.payerId });
    };
    const live = (teamId: string) => {
        const found = subscriptions.find(item => item.teamId === teamId && item.status !== "canceled");
        if (!found) throw new Error("No live Team subscription");
        return found;
    };
    const page = (items: readonly object[]) => Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
    const projectSubscription = (item: Subscription) => ({
        id: item.id, product_id: productId, status: item.status, units: item.units, recurring_interval: "month",
        recurring_interval_count: item.recurringIntervalCount ?? 1, amount: item.units * SEAT_CENTS, currency: "usd", customer_id: teamCustomer(item.teamId),
        current_period_start: new Date(item.start).toISOString(), current_period_end: new Date(item.end).toISOString(),
        cancel_at_period_end: item.cancelAtPeriodEnd, pending_update: item.pendingUnits === null ? null : { units: item.pendingUnits },
        started_at: new Date(item.startedAt).toISOString(), ended_at: item.endedAt === null ? null : new Date(item.endedAt).toISOString(),
        metadata: { team_id: item.teamId, billing_account_id: item.payerId }, product: { metadata: { happier_kind: "team" } },
    });
    const patch = (item: Subscription, body: Record<string, unknown>): Response => {
        if (typeof body.cancel_at_period_end === "boolean") {
            if (body.cancel_at_period_end === item.cancelAtPeriodEnd) return new Response(null, { status: 403 });
            item.cancelAtPeriodEnd = body.cancel_at_period_end;
        } else if (typeof body.units === "number") {
            if (item.cancelAtPeriodEnd) return new Response(null, { status: 403 });
            if (body.proration_behavior === "next_period") {
                item.pendingUnits = body.units;
            } else {
                const remaining = (item.end - Date.now()) / (item.end - item.start);
                const amount = Math.round((body.units - item.units) * SEAT_CENTS * remaining);
                if (body.proration_behavior === "invoice" && amount > 0) {
                    if (state.cardRefused) return new Response(null, { status: 402 });
                    order(item, "subscription_update", amount, true);
                } else if (amount !== 0) {
                    nextBill.set(item.id, (nextBill.get(item.id) ?? 0) + amount);
                }
                item.units = body.units;
                item.pendingUnits = null;
            }
        }
        return Response.json(projectSubscription(item));
    };
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        const [, , resource, id] = url.pathname.split("/");
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const teamId = url.searchParams.get("metadata[team_id]");
        if (resource === "customers" && init?.method === "POST") {
            const taken = customerOf(body.external_id) !== undefined
                || (body.type !== "team" && customers.some(item => !item.team && item.email === body.email));
            // Polar takes no web address as a customer's name.
            if (/https?:\/\//i.test(body.name ?? "")) return new Response(null, { status: 422 });
            if (state.customerRefused || taken || !(body.type === "team" ? body.owner?.email : body.email)) return new Response(null, { status: 422 });
            const created = { id: randomUUID(), externalId: body.external_id, email: body.owner?.email ?? body.email,
                team: body.type === "team", name: body.name ?? null };
            customers.push(created);
            return Response.json({ id: created.id, external_id: created.externalId }, { status: 201 });
        }
        if (resource === "customers" && url.pathname.includes("/members")) {
            const [, , , , key, , memberId] = url.pathname.split("/");
            const found = id === "external" ? customerOf(decodeURIComponent(key)) : customers.find(item => item.id === id);
            if (!found) return new Response(null, { status: 404 });
            if (init?.method === "PATCH") {
                if (url.pathname !== `/v1/customers/${found.id}/members/owner-${found.id}` || memberId === "") return new Response(null, { status: 404 });
                if (state.customerRefused) return new Response(null, { status: 422 });
                found.email = body.email;
            }
            const member = { id: `owner-${found.id}`, customer_id: found.id, email: found.email, role: "owner" };
            return init?.method === "PATCH" ? Response.json(member) : page([member]);
        }
        if (resource === "customers") {
            const found = customerOf(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
            const together = customerLookups;
            if (together && together.arrived < together.expected) {
                together.arrived += 1;
                if (together.arrived === together.expected) together.open();
                await together.all;
            }
            return found ? Response.json({ id: found.id, external_id: found.externalId }) : new Response(null, { status: 404 });
        }
        if (resource === "customer-sessions") {
            const found = customerOf(body.external_customer_id);
            return found ? Response.json({ customer_portal_url: `https://polar.sh/portal/${found.id}` })
                : Response.json({ detail: [{ loc: ["body", "external_customer_id"], msg: "Customer does not exist." }] }, { status: 422 });
        }
        if (resource === "checkouts" && init?.method === "POST" && body.metadata.reference_id) {
            openExtraCheckout = { accountId: body.metadata.reference_id, productId: body.products[0], units: body.units };
            return Response.json({ id: randomUUID(), url: "https://buy.polar.sh/extra" });
        }
        if (resource === "checkouts" && init?.method === "POST") {
            const checkoutId = randomUUID();
            checkouts.set(checkoutId, { teamId: body.metadata.team_id, payerId: body.metadata.billing_account_id, units: body.units, paid: false });
            return Response.json({ id: checkoutId, url: `https://buy.polar.sh/${checkoutId}` });
        }
        if (resource === "checkouts" && id) {
            teamReads.checkouts++;
            const checkout = checkouts.get(id);
            if (!checkout) return new Response(null, { status: 404 });
            return Response.json({ status: checkout.paid ? "succeeded" : "open", product_id: productId,
                external_customer_id: `team:${checkout.teamId}`, customer_id: teamCustomer(checkout.teamId) });
        }
        const extra = resource === "subscriptions" && id ? extras.find(item => item.id === id && item.status === "active") : undefined;
        if (extra && init?.method === "DELETE") {
            extra.status = "canceled";
            return Response.json({ id });
        }
        if (resource === "subscriptions" && id) {
            const item = subscriptions.find(candidate => candidate.id === id);
            if (!item || item.status === "canceled") return new Response(null, { status: 404 });
            if (init?.method === "PATCH") {
                if (typeof body.units !== "number") return patch(item, body);
                unitChangeAttempts += 1;
                if (state.unitChangesDown) return new Response(null, { status: 503 });
                if (body.proration_behavior === "next_period") {
                    const held = beforeReduction;
                    beforeReduction = null;
                    await held?.();
                }
                const answer = patch(item, body);
                const interleaved = duringUnitChange;
                duringUnitChange = null;
                await interleaved?.();
                if (state.unitAnswersCutOff) return new Response('{"id":', { status: 200 });
                return state.unitAnswersLost ? new Response(null, { status: 504 }) : answer;
            }
        }
        const extraOwner = url.searchParams.get("metadata[reference_id]");
        if (resource === "subscriptions" && extraOwner) return page(extras.filter(item => item.accountId === extraOwner).map(item => ({
            id: item.id, product_id: item.productId, status: item.status, units: item.units, recurring_interval: "month",
            recurring_interval_count: 1, started_at: new Date(item.start).toISOString(), cancel_at_period_end: false,
            current_period_end: new Date(item.end).toISOString(), metadata: { reference_id: item.accountId }, product: { metadata: {} },
        })));
        if (teamId && (resource === "orders" || resource === "subscriptions")) teamReads[resource]++;
        if (resource === "subscriptions" && state.teamListDown) return new Response(null, { status: 503 });
        if (resource === "subscriptions") {
            if (teamId) {
                const answer = page(subscriptions.filter(item => item.teamId === teamId && item.id !== state.unlistedSubscriptionId).map(projectSubscription));
                const interleaved = duringSubscriptionLookup;
                duringSubscriptionLookup = null;
                await interleaved?.();
                return answer;
            }
            const products = url.searchParams.getAll("product_id");
            const statuses = url.searchParams.getAll("status");
            return page(products.includes(productId)
                ? subscriptions.filter(item => statuses.includes(item.status)).map(projectSubscription)
                : []);
        }
        if (resource === "orders" && state.ordersDown) return new Response(null, { status: 503 });
        const accountId = url.searchParams.get("metadata[reference_id]");
        if (resource === "orders" && accountId) return page(personalOrders.filter(item => item.accountId === accountId).map(item => ({
            id: item.id, status: "paid", paid: true, product_id: randomUUID(), net_amount: 900, currency: "usd",
            created_at: new Date().toISOString(), customer_id: item.customerId, customer: { external_id: accountId },
            metadata: { reference_id: accountId },
        })));
        if (resource === "orders") return page(orders.filter(item => item.teamId === teamId).map(item => ({
            id: item.id, status: item.refunded ? "refunded" : item.paid ? "paid" : "pending", paid: item.paid,
            product_id: productId, net_amount: item.amount, refunded_amount: item.refunded ? item.amount : 0,
            currency: "usd", created_at: new Date(item.createdAt).toISOString(), checkout_id: item.checkoutId,
            subscription_id: item.subscriptionId, billing_reason: item.reason, customer_id: teamCustomer(item.teamId),
            customer: { external_id: `team:${item.teamId}` }, metadata: { team_id: item.teamId, billing_account_id: item.payerId },
            product: { metadata: { happier_kind: "team" } },
        })));
        if (resource === "discounts") return Response.json({ id: randomUUID() });
        return page([]);
    };
    return {
        state, fetchImpl, live, teamReads,
        seedOrderHistory(teamId: string, count: number) {
            for (let index = 0; index < count; index++) order(live(teamId), "subscription_cycle", SEAT_CENTS, true);
        },
        holdCustomerLookupsUntil(expected: number) {
            const gate = Promise.withResolvers<void>();
            customerLookups = { expected, arrived: 0, all: gate.promise, open: gate.resolve };
        },
        payExtra() {
            if (!openExtraCheckout) throw new Error("No open checkout for an extra");
            extras.push({ ...openExtraCheckout, id: randomUUID(), status: "active", start: Date.now(), end: Date.now() + PERIOD_MS });
            openExtraCheckout = null;
        },
        runningExtras: (accountId: string) => extras.filter(item => item.accountId === accountId && item.status === "active")
            .map(({ productId, units }) => ({ productId, units })),
        teamCustomers: (teamId: string) => customers.filter(item => item.externalId === `team:${teamId}`),
        /** The person bought a plan for themselves with this e-mail. */
        addPersonalCustomer(accountId: string, email: string, running: boolean) {
            if (customers.some(item => !item.team && item.email === email)) throw new Error("The e-mail has a customer already");
            const id = randomUUID();
            customers.push({ id, externalId: accountId, email, team: false, name: null });
            if (running) personalPlans.add(id);
            personalOrders.push({ id: randomUUID(), accountId, customerId: id });
            return id;
        },
        unitChangeAttempts: () => unitChangeAttempts,
        interleaveNextUnitChange(run: () => Promise<void>) { duringUnitChange = run; },
        interleaveNextSubscriptionLookup(run: () => Promise<void>) { duringSubscriptionLookup = run; },
        interleaveBeforeNextReduction(run: () => Promise<void>) { beforeReduction = run; },
        reverseSubscriptionList() { subscriptions.reverse(); },
        addNonMonthlyObligation(teamId: string) {
            const item = { ...live(teamId), id: randomUUID(), units: 8, recurringIntervalCount: 12 };
            subscriptions.push(item);
            return item;
        },
        /** What this Team's card was charged, in order. */
        charges: (teamId: string): Charge[] => orders.filter(item => item.teamId === teamId)
            .map(({ reason, amount, paid }) => ({ reason, amount, paid })),
        owedOnNextBill: (teamId: string) => nextBill.get(live(teamId).id) ?? 0,
        pay(checkoutId: string) {
            const checkout = checkouts.get(checkoutId);
            if (!checkout) throw new Error("Unknown checkout");
            // Without a customer of its own the checkout falls to whoever already has the payer's e-mail.
            const customerId = teamCustomer(checkout.teamId) ?? customers.find(item => !item.team)?.id;
            if (customerId && personalPlans.has(customerId)) throw new Error("You already have an active subscription");
            checkout.paid = true;
            const subscription: Subscription = { id: randomUUID(), teamId: checkout.teamId, status: "active", units: checkout.units,
                pendingUnits: null, start: Date.now(), end: Date.now() + PERIOD_MS, cancelAtPeriodEnd: false, payerId: checkout.payerId, startedAt: Date.now(), endedAt: null };
            subscriptions.push(subscription);
            order(subscription, "subscription_create", checkout.units * SEAT_CENTS, true, checkoutId);
            return subscription;
        },
        refundCheckout(checkoutId: string) {
            const index = orders.findIndex(item => item.checkoutId === checkoutId && item.paid);
            if (index < 0) throw new Error("No paid order for checkout");
            orders[index] = { ...orders[index], refunded: true };
        },
        /** Half of the paid month is over. */
        reachMidPeriod(teamId: string) {
            const item = live(teamId);
            item.start = Date.now() - PERIOD_MS / 2;
            item.end = Date.now() + PERIOD_MS / 2;
        },
        reachPeriodEnd(teamId: string) {
            const item = live(teamId);
            if (item.cancelAtPeriodEnd) {
                item.status = "canceled";
                item.end = item.endedAt = Date.now();
                return;
            }
            item.units = item.pendingUnits ?? item.units;
            item.pendingUnits = null;
            item.start = Date.now();
            item.end = Date.now() + PERIOD_MS;
            item.status = state.cardRefused ? "past_due" : "active";
            order(item, "subscription_cycle", item.units * SEAT_CENTS + (nextBill.get(item.id) ?? 0), !state.cardRefused);
            nextBill.delete(item.id);
        },
        payOpenBill(teamId: string) {
            const index = orders.findIndex(item => item.teamId === teamId && !item.paid);
            orders[index] = { ...orders[index], paid: true };
            live(teamId).status = "active";
        },
    };
}

describe("A Team's plan from purchase to repurchase (database integration)", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let polar: ReturnType<typeof createPolarSimulator>;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let env: Record<string, string>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-team-plan-journey-", initAuth: false });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });
    beforeEach(() => {
        polar = createPolarSimulator();
        env = {
            POLAR_ACCESS_TOKEN: "polar_oat_team_journey",
            POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString("base64")}`,
            HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                ...HAPPIER_CLOUD_PLANS_CONFIG_V1, teams: { ...HAPPIER_CLOUD_PLANS_CONFIG_V1.teams, polarProductId: productId },
                plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => ({ ...plan, prices: plan.prices.map(price => price.interval === "month"
                    ? { ...price, storeProductId: `dev.happier.app.${plan.id}.monthly` } : price) })),
                alwaysOn: { planId: "pro", managedServers: { polarProductId: managedServersProductId, amountMinor: 400 },
                    serverMonitors: { polarProductId: serverMonitorsProductId, amountMinor: 900 } },
            }),
        };
        // Membership changes tell Polar after their transaction, with the Home's own settings and fetch.
        Object.entries(env).forEach(([key, value]) => vi.stubEnv(key, value));
        vi.stubGlobal("fetch", polar.fetchImpl);
        app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl: polar.fetchImpl });
        registerTeamRoutes(app);
        registerTeamMemberRoutes(app);
        registerTeamInvitationRoutes(app, {
            resolveJoinLinkTarget: async () => ({ applicationOrigin: "https://app.example", homeTarget: "home" }),
            resolveJoinScreenHomeIdentity: async () => ({ serverId: "home", displayName: "Home", storageMode: "plain", hosting: null }),
            email: { isDeliveryReady: () => false, delivery: { isReady: async () => false, deliver: async () => ({ status: "sent" }) } },
        });
        registerAccountPlanRoute(app);
    });
    afterEach(async () => {
        await app.close();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    const post = (url: string, accountId: string, payload?: object) =>
        app.inject({ method: "POST", url, headers: { "x-test-user-id": accountId }, ...(payload && { payload }) });
    const createAccount = async (plan: object = {}, email: string | null = `${randomUUID()}@example.com`) =>
        (await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain", ...plan,
            ...(email && { AccountEmail: { create: { address: email, normalizedEmail: email } } }) }, select: { id: true } })).id;
    const createTeam = async (name: string, ownerId: string, memberIds: readonly string[]) => {
        const team = await db.team.create({ data: { name }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: ownerId, role: "owner" } });
        for (const accountId of memberIds) await db.teamMembership.create({ data: { teamId: team.id, accountId, role: "member" } });
        return team.id;
    };
    /** Polar tells the Home that something about this Team's subscription changed. */
    const deliver = (teamId: string, type = "subscription.updated", expected = 200) => deliverFor({ team_id: teamId }, type, expected);
    const deliverFor = async (metadata: object, type: string, expected = 200) => {
        const body = JSON.stringify({ type, data: { metadata } });
        const id = randomUUID();
        const stamp = String(Math.floor(Date.now() / 1000));
        const signature = createHmac("sha256", signingKey).update(`${id}.${stamp}.${body}`).digest("base64");
        const response = await app.inject({ method: "POST", url: "/v1/billing/polar", payload: body, headers: {
            "content-type": "application/json", "webhook-id": id, "webhook-timestamp": stamp, "webhook-signature": `v1,${signature}`,
        } });
        expect(response.statusCode, response.body).toBe(expected);
    };
    /** The comparison with Polar the Home runs by itself every day. */
    const runDailyComparison = async () => {
        const { count } = await db.globalLock.deleteMany({ where: { key: "server.billing.daily-reconciliation" } });
        expect(count).toBeLessThanOrEqual(1);
        const worker = startBillingReconciliationWorker({ env, fetchImpl: polar.fetchImpl });
        try {
            await vi.waitFor(async () => {
                const lock = await db.globalLock.findUnique({ where: { key: "server.billing.daily-reconciliation" } });
                expect(lock?.expiresAt.getTime()).toBe((Math.floor(Date.now() / DAY_MS) + 1) * DAY_MS);
            }, { timeout: 20_000 });
        } finally {
            await worker.stop();
        }
    };
    const readSeats = async (teamId: string, accountId: string) => {
        const response = await post("/v1/teams/billing/seats", accountId, { v: 1, teamId });
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
    };
    const readTeamChangeCursor = async (accountId: string) => (await db.accountChange.findUniqueOrThrow({
        where: { accountId_kind_entityId: { accountId, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } },
    })).cursor;
    const readPlan = async (accountId: string) => {
        const response = await app.inject({ method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": accountId } });
        expect(response.statusCode, response.body).toBe(200);
        return response.json().plan;
    };
    const buy = async (teamId: string, ownerId: string, payload?: object) => {
        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, ownerId, payload);
        expect(checkout.statusCode, checkout.body).toBe(200);
        const { checkoutId } = checkout.json();
        polar.pay(checkoutId);
        const receipt = await post("/v1/billing/refresh", ownerId, { teamId, checkoutId });
        expect(receipt.json(), receipt.body).toMatchObject({ checkoutReceipt: { status: "settled" } });
    };
    const requestSeat = async (teamId: string, ownerId: string, accountId: string): Promise<string> => {
        const response = await post("/v1/teams/members/add", ownerId, { v: 1, teamId, accountId, role: "member", historyAccess: "from_membership" });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ outcome: "seat_pending" });
        return response.json().requestId;
    };
    const quoteApproval = async (teamId: string, ownerId: string) => {
        const { renewsPlan, purchaseShown } = readNextTeamSeatChargeV1(TeamSeatsV1Schema.parse(await readSeats(teamId, ownerId)));
        return { renewalShown: renewsPlan, purchaseShown };
    };
    const approve = async (teamId: string, ownerId: string, requestId: string, yes?: object) =>
        post("/v1/teams/seats/requests/decide", ownerId, { v: 1, teamId, requestId, decision: "approve",
            ...(yes ?? await quoteApproval(teamId, ownerId)) });
    const addMember = async (teamId: string, ownerId: string, accountId: string) => {
        const decided = await approve(teamId, ownerId, await requestSeat(teamId, ownerId, accountId));
        expect(decided.json(), decided.body).toMatchObject({ status: "confirmed" });
    };
    const removeMember = async (teamId: string, ownerId: string, accountId: string, unitsAtRenewal: number) => {
        const membership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId, accountId } }, select: { id: true },
        });
        const response = await post("/v1/teams/members/remove", ownerId, { v: 1, teamId, membershipId: membership.id });
        expect(response.statusCode, response.body).toBe(200);
        await vi.waitFor(() => expect(polar.live(teamId).pendingUnits).toBe(unitsAtRenewal), { timeout: 10_000 });
    };

    it("charges each change once and gives each member the plan for as long as they hold a paid seat", async () => {
        const [owner, first, second] = [await createAccount(), await createAccount(), await createAccount()];
        // This person already pays for their own Pro; that one also sits in another paid Team.
        const ownPro = await createAccount({ plan: "pro", planSource: "polar", planEndsAt: new Date(Date.now() + 20 * DAY_MS), planRenews: true });
        const teamId = await createTeam("Journey Team", owner, [first]);
        const otherOwner = await createAccount();
        const otherTeamId = await createTeam("Other Team", otherOwner, [second]);
        expect(await readPlan(owner)).toBeNull();
        const subscribers = async () => (await db.planSubscriberPeriod.findMany({ where: { subjectId: { in: [teamId, owner, first, second, ownPro] } } }))
            .map(({ subjectKind, planId, endedMonth }) => `${subjectKind} ${planId} ${endedMonth === null ? "pays" : "ended"}`).sort();

        await buy(teamId, owner);
        await buy(otherTeamId, otherOwner);
        expect(polar.charges(teamId)).toEqual([{ reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true }]);
        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 2, freeSeats: 0, monthlyPrice: { amountMinor: SEAT_CENTS } });
        for (const accountId of [owner, first]) expect(await readPlan(accountId)).toMatchObject({ id: "pro", via: "team" });

        // Two more people join halfway through the paid month: each costs half a seat now.
        polar.reachMidPeriod(teamId);
        await addMember(teamId, owner, second);
        await addMember(teamId, owner, ownPro);
        const joined = polar.charges(teamId).slice(1);
        expect(joined.map(({ reason, paid }) => ({ reason, paid }))).toEqual(
            Array.from({ length: 2 }, () => ({ reason: "subscription_update", paid: true })));
        for (const { amount } of joined) expect(Math.abs(amount - SEAT_CENTS / 2)).toBeLessThanOrEqual(1);
        expect(polar.owedOnNextBill(teamId)).toBe(0);
        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 4, activeMemberCount: 4 });
        expect(await readPlan(ownPro)).toMatchObject({ id: "pro" });

        // Leaving costs and refunds nothing now; the next bill is lower.
        await removeMember(teamId, owner, second, 3);
        await removeMember(teamId, owner, ownPro, 2);
        expect(polar.charges(teamId)).toHaveLength(3);
        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 4, activeMemberCount: 2 });
        expect(await readPlan(second)).toMatchObject({ id: "pro", via: "team" });
        expect(await readPlan(ownPro)).toMatchObject({ id: "pro", via: "account", renews: true });

        // A seat that is still paid for is filled without a new charge.
        await addMember(teamId, owner, second);
        expect(polar.charges(teamId)).toHaveLength(3);
        await vi.waitFor(() => expect(polar.live(teamId).pendingUnits).toBe(3), { timeout: 10_000 });

        polar.reachPeriodEnd(teamId);
        await deliver(teamId, "subscription.cycled");
        expect(polar.charges(teamId).at(-1)).toEqual({ reason: "subscription_cycle", amount: 3 * SEAT_CENTS, paid: true });
        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 3 });

        // A refused renewal keeps the plan while Polar retries, and paying the bill settles it.
        polar.state.cardRefused = true;
        polar.reachPeriodEnd(teamId);
        await deliver(teamId, "subscription.past_due");
        expect(polar.charges(teamId).at(-1)).toEqual({ reason: "subscription_cycle", amount: 3 * SEAT_CENTS, paid: false });
        expect.soft(await readPlan(first)).toMatchObject({ id: "pro", via: "team", renews: true, overdue: true });
        expect((await readSeats(teamId, owner)).billingActions).toMatchObject({ paymentOverdue: true, portalAvailable: true });
        polar.state.teamListDown = true;
        expect.soft((await readSeats(teamId, owner)).billingActions).toMatchObject({ paymentOverdue: true });
        polar.state.teamListDown = false;
        const failedSubscription = polar.live(teamId);
        const nextEnd = failedSubscription.end;
        failedSubscription.end = Date.now() - 60_000;
        await deliver(teamId, "subscription.updated");
        expect.soft(await readPlan(first)).toMatchObject({
            id: "pro", via: "team", endsAt: failedSubscription.end, renews: true, overdue: true,
        });
        await db.account.update({
            where: { id: second },
            data: { plan: "pro", planSource: "polar", planEndsAt: new Date(nextEnd) },
        });
        expect(await readPlan(second)).toMatchObject({ id: "pro", via: "account", overdue: false });
        failedSubscription.end = nextEnd;
        await db.account.update({ where: { id: second }, data: { plan: null, planSource: null, planEndsAt: null } });
        // The Team is one subscriber, whatever its seats; its members pay nothing themselves.
        expect(await subscribers()).toEqual(["team team pays"]);
        polar.state.cardRefused = false;
        polar.payOpenBill(teamId);
        await deliver(teamId, "subscription.active");
        expect((await readSeats(teamId, owner)).billingActions).not.toHaveProperty("paymentOverdue");
        polar.state.teamListDown = true;
        expect.soft((await readSeats(teamId, owner)).billingActions).not.toHaveProperty("paymentOverdue");
        polar.state.teamListDown = false;
        expect(await readPlan(first)).toMatchObject({ via: "team", renews: true, overdue: false, graceEndsAt: null });
        expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ planVoiceBillingBlocked: false, paidSeats: 3 });

        const ending = await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
        expect(ending.json(), ending.body).toEqual({ status: "scheduled" });
        expect(await readSeats(teamId, owner)).toMatchObject({ billingActions: { cancellationScheduled: true,
            periodEndsAt: new Date(polar.live(teamId).end).toISOString() } });
        expect(await readPlan(first)).toMatchObject({ id: "pro", via: "team", renews: false, overdue: false, graceEndsAt: null });
        expect(await subscribers()).toEqual(["team team pays"]);
        const chargesBeforeEnd = polar.charges(teamId).length;
        polar.reachPeriodEnd(teamId);
        await deliver(teamId, "subscription.revoked");
        expect(polar.charges(teamId)).toHaveLength(chargesBeforeEnd);
        expect(await subscribers()).toEqual(["team team ended"]);
        // The Seats page still says when the plan ended.
        const { planEndsAt } = await db.team.findUniqueOrThrow({ where: { id: teamId }, select: { planEndsAt: true } });
        expect((await readSeats(teamId, owner)).billingActions).toMatchObject({ periodEndsAt: planEndsAt?.toISOString() });
        expect((await readPlan(first))?.graceEndsAt ?? null).not.toBeNull();
        // The other Team still pays for this person.
        expect(await readPlan(second)).toMatchObject({ id: "pro", via: "team", graceEndsAt: null });

        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 0, checkoutAvailable: true });
        await buy(teamId, owner);
        expect(polar.charges(teamId).at(-1)).toEqual({ reason: "subscription_create", amount: 3 * SEAT_CENTS, paid: true });
        expect(await readPlan(first)).toMatchObject({ id: "pro", via: "team", graceEndsAt: null });
        // Bought again in the same month: the Team stayed.
        expect(await subscribers()).toEqual(["team team pays"]);
        const revenue = await db.billingRevenueEntry.findMany({ where: { accountId: owner }, select: { grossCents: true } });
        expect(revenue.reduce((sum, entry) => sum + entry.grossCents, 0))
            .toBe(polar.charges(teamId).reduce((sum, charge) => sum + charge.amount, 0));

        // Polar ends the repurchased subscription immediately, without a prior scheduled end.
        const immediateEnd = polar.live(teamId);
        immediateEnd.status = "canceled";
        immediateEnd.endedAt = Date.now() - 1000;
        await deliver(teamId, "subscription.revoked");
        expect(await readPlan(first)).toMatchObject({
            via: "team", renews: false, overdue: false, graceEndsAt: expect.any(Number),
        });
    });

    describe("extras a member without a plan of their own pays for", () => {
        const readExtras = async (accountId: string) => {
            const response = await app.inject({ method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": accountId } });
            const { status } = response.json().offers.alwaysOn.alwaysOn;
            const { managedServers, serverMonitors } = response.json().offers.alwaysOn;
            return { status, servers: managedServers.addOnUnits, monitors: serverMonitors.addOnUnits };
        };
        const both = [{ productId: managedServersProductId, units: 1 }, { productId: serverMonitorsProductId, units: 1 }];
        const startWithExtras = async (own: object = {}) => {
            const [owner, member] = [await createAccount(), await createAccount(own)];
            const teamId = await createTeam("Extras Team", owner, [member]);
            await buy(teamId, owner);
            for (const addOn of ["managedServers", "serverMonitors"]) {
                const opened = await post("/v1/billing/always-on/add-ons/set", member, { addOn, units: 1 });
                expect(opened.json(), opened.body).toMatchObject({ ok: true, kind: "checkout" });
                polar.payExtra();
                await deliverFor({ reference_id: member }, "subscription.created");
            }
            return { owner, member, teamId };
        };

        it("keeps them while the seat lasts and ends them once it is gone", async () => {
            const { owner, member, teamId } = await startWithExtras();
            expect(polar.runningExtras(member)).toEqual(both);
            expect(await readExtras(member)).toEqual({ status: "active", servers: 1, monitors: 1 });
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);

            await removeMember(teamId, owner, member, 1);
            expect(await readPlan(member)).toMatchObject({ id: "pro", graceEndsAt: expect.any(Number) });
            expect(await readExtras(member)).toEqual({ status: "available", servers: 0, monitors: 0 });
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual([]);
        });

        it("ends them after the Team's plan ended", async () => {
            const { owner, member, teamId } = await startWithExtras();
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);
            polar.reachPeriodEnd(teamId);
            await deliver(teamId, "subscription.revoked");
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual([]);
        });

        /** One part of what the Home asks of Polar and the stores gets this answer instead. */
        const answerWhen = (matches: (url: URL) => boolean, answer: () => Response) => {
            const real = polar.fetchImpl;
            const fetchImpl: typeof fetch = async (input, init) => matches(new URL(String(input))) ? answer() : real(input, init);
            polar.fetchImpl = fetchImpl;
            vi.stubGlobal("fetch", fetchImpl);
            return () => {
                polar.fetchImpl = real;
                vi.stubGlobal("fetch", real);
            };
        };
        const teamUnreadable = () => answerWhen(url => url.searchParams.has("metadata[team_id]"), () => new Response(null, { status: 503 }));
        const passStoredTeamEnd = (teamId: string) => db.team.update({ where: { id: teamId }, data: { planEndsAt: new Date(Date.now() - 60_000) } });

        it.each([
            { while: "the Team's comparison fails", compare: async () => {
                const restore = teamUnreadable();
                await runDailyComparison();
                restore();
            } },
            { while: "only the extra's own message has arrived", compare: (member: string) => deliverFor({ reference_id: member }, "subscription.updated") },
        ])("keeps them after the Team's stored end while $while", async ({ compare }) => {
            const { member, teamId } = await startWithExtras();
            polar.reachPeriodEnd(teamId);
            await passStoredTeamEnd(teamId);
            await compare(member);
            expect(polar.runningExtras(member)).toEqual(both);
            await deliver(teamId);
            expect(await readExtras(member)).toEqual({ status: "active", servers: 1, monitors: 1 });
        });

        it("keeps them while Polar itself still shows the Team's old period end", async () => {
            const { member, teamId } = await startWithExtras();
            polar.live(teamId).end = Date.now() - 60_000;
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);
            // Only the extras stay; what the seat gives still waits for the Team's renewal.
            expect(await readExtras(member)).toEqual({ status: "available", servers: 0, monitors: 0 });
        });

        it("ends them with the first comparison that reads a Team whose plan really ended", async () => {
            const { member, teamId } = await startWithExtras();
            const restore = teamUnreadable();
            await passStoredTeamEnd(teamId);
            polar.live(teamId).status = "canceled";
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);
            restore();
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual([]);
        });

        const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
        /** The person's plan comes from the app store alone: they left the Team, and the extras went on. */
        const startWithStorePlan = async () => {
            const { owner, member, teamId } = await startWithExtras();
            env.REVENUECAT_SECRET_KEY = "rc-team-journey";
            env.REVENUECAT_WEBHOOK_AUTH = "Bearer rc-team-journey";
            const product = "dev.happier.app.pro.monthly";
            const purchase: Record<string, unknown> = { store: "app_store", is_sandbox: false, refunded_at: null,
                purchase_date: new Date(Date.now() - 29 * DAY_MS).toISOString(), expires_date: fromNow(DAY_MS) };
            const subscriber: { entitlements: Record<string, object>; subscriptions: Record<string, object>; non_subscriptions: object } = {
                entitlements: { pro: { product_identifier: product } }, subscriptions: { [product]: purchase }, non_subscriptions: {},
            };
            answerWhen(url => url.hostname === "api.revenuecat.com", () => Response.json({ subscriber }));
            await runDailyComparison();
            await removeMember(teamId, owner, member, 1);
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);
            expect(await readPlan(member)).toMatchObject({ id: "pro", source: "app_store", overdue: false });
            return { member, purchase, subscriber };
        };

        it.each([{ outcome: "renews" }, { outcome: "ends" }])("keeps them billed while a second store runs a smaller plan, until the first store $outcome Pro", async ({ outcome }) => {
            const { member, purchase, subscriber } = await startWithStorePlan();
            subscriber.entitlements.plus = { product_identifier: "dev.happier.app.plus.monthly" };
            subscriber.subscriptions["dev.happier.app.plus.monthly"] = { store: "play_store", is_sandbox: false, refunded_at: null,
                purchase_date: fromNow(-DAY_MS), expires_date: fromNow(20 * DAY_MS) };
            purchase.expires_date = fromNow(-60_000);
            for (const _pass of ["first", "second"]) {
                await runDailyComparison();
                expect(await readPlan(member)).toMatchObject({ id: "plus", source: "play" });
                expect(polar.runningExtras(member)).toEqual(both);
                expect(await readExtras(member)).toEqual({ status: "available", servers: 0, monitors: 0 });
            }
            await reconcileBillingForRef(member, { env, localOnly: true });
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);

            Object.assign(purchase, outcome === "renews" ? { expires_date: fromNow(29 * DAY_MS) } : { unsubscribe_detected_at: fromNow(0) });
            await runDailyComparison();
            expect(await readPlan(member)).toMatchObject({ id: outcome === "renews" ? "pro" : "plus" });
            expect(polar.runningExtras(member)).toEqual(outcome === "renews" ? both : []);
            if (outcome === "renews") expect(await readExtras(member)).toEqual({ status: "active", servers: 1, monitors: 1 });
        });

        it.each([
            { ending: "cancels it in the store", facts: { unsubscribe_detected_at: fromNow(0) } },
            { ending: "can't pay for it and the store gives no grace period", facts: { billing_issues_detected_at: fromNow(0), grace_period_expires_date: null } },
        ])("keeps them between the end of an app store plan and its renewal, until the person $ending", async ({ facts }) => {
            const { member, purchase } = await startWithStorePlan();
            purchase.expires_date = fromNow(-60_000);
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);
            expect(await readPlan(member)).toMatchObject({ id: "pro", renews: true, overdue: true });

            Object.assign(purchase, facts);
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual([]);
            expect(await readPlan(member)).toMatchObject({ renews: false, overdue: false });
        });

        it.each([{ outcome: "collects" }, { outcome: "gives up" }])("keeps them usable while the app store's grace period runs after a failed payment, and then the store $outcome", async ({ outcome }) => {
            const { member, purchase } = await startWithStorePlan();
            Object.assign(purchase, { expires_date: fromNow(-DAY_MS), billing_issues_detected_at: fromNow(-DAY_MS), grace_period_expires_date: fromNow(15 * DAY_MS) });
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual(both);
            expect(await readPlan(member)).toMatchObject({ id: "pro", renews: true, overdue: true, graceEndsAt: null });
            expect(await readExtras(member)).toEqual({ status: "active", servers: 1, monitors: 1 });

            if (outcome === "collects") {
                Object.assign(purchase, { expires_date: fromNow(29 * DAY_MS), billing_issues_detected_at: null, grace_period_expires_date: null });
                await runDailyComparison();
                expect(polar.runningExtras(member)).toEqual(both);
                expect(await readPlan(member)).toMatchObject({ id: "pro", renews: true, overdue: false });
                return;
            }
            const fetchImpl = vi.fn(polar.fetchImpl);
            polar.fetchImpl = fetchImpl;
            purchase.grace_period_expires_date = fromNow(-60_000);
            await runDailyComparison();
            await runDailyComparison();
            expect(polar.runningExtras(member)).toEqual([]);
            expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(both.length);
            expect(await readPlan(member)).toMatchObject({ renews: false, overdue: false });
        });
    });

    describe("with the e-mail a person already pays their own plan with", () => {
        const openCheckout = (teamId: string, ownerId: string, payload?: object) =>
            post(`/v1/teams/${teamId}/billing/checkout`, ownerId, payload);
        const answer = (response: Awaited<ReturnType<typeof post>>) => ({ status: response.statusCode, body: response.json() });

        it.each([{ own: "running" }, { own: "ended" }])("sells the Team its seats and opens the Team's own billing page (own plan $own)", async ({ own }) => {
            const email = `${randomUUID()}@example.com`;
            const owner = await createAccount({}, email);
            const personal = polar.addPersonalCustomer(owner, email, own === "running");
            const teamId = await createTeam("Same Mail Team", owner, [await createAccount()]);

            await buy(teamId, owner);

            expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 2 });
            const [customer] = polar.teamCustomers(teamId);
            expect(customer).toMatchObject({ team: true, email, name: "Same Mail Team" });
            const portal = await post(`/v1/teams/${teamId}/billing/portal`, owner);
            expect(answer(portal)).toEqual({ status: 200, body: { url: `https://polar.sh/portal/${customer.id}` } });
            expect(customer.id).not.toBe(personal);
        });

        it("keeps the person's orders and the Team's apart", async () => {
            const email = `${randomUUID()}@example.com`;
            const owner = await createAccount({}, email);
            const personal = polar.addPersonalCustomer(owner, email, false);
            const teamId = await createTeam("Apart Team", owner, []);
            await buy(teamId, owner);
            const client = createPolarClient({ baseUrl: "https://api.polar.sh", accessToken: "t", webhookSecret: null }, polar.fetchImpl);
            const [own, team] = await Promise.all([client.listOrdersForRef(owner), client.listOrdersForTeam?.(teamId) ?? []]);
            const subscriptions = await client.listSubscriptionsForTeam(teamId);
            const ofPerson = provePolarCustomer(owner, { orders: [...own, ...team] });
            const ofTeam = provePolarCustomer(teamCustomerId(teamId), { subscriptions, orders: [...own, ...team] });
            expect([...ofPerson.customerIds]).toEqual([personal]);
            expect([...ofTeam.customerIds]).toEqual([polar.teamCustomers(teamId)[0].id]);
            expect([...own, ...team].map(order => [isPolarOrderOfCustomer(ofPerson, order), isPolarOrderOfCustomer(ofTeam, order)]))
                .toEqual([[true, false], [false, true]]);
        });

        it("makes one customer for two presses at once, a later press and buying again", async () => {
            const owner = await createAccount();
            const teamId = await createTeam("Two Press Team", owner, []);
            polar.holdCustomerLookupsUntil(2);
            const pressed = await Promise.all([openCheckout(teamId, owner), openCheckout(teamId, owner)]);
            expect(pressed.map(response => response.statusCode)).toEqual([200, 200]);
            await buy(teamId, owner);
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            polar.reachPeriodEnd(teamId);
            await deliver(teamId, "subscription.revoked");
            await buy(teamId, owner);
            expect(polar.teamCustomers(teamId)).toHaveLength(1);
        });

        it("gives each of an owner's two Teams its own customer", async () => {
            const owner = await createAccount();
            const teams = [await createTeam("First Team", owner, []), await createTeam("Second Team", owner, [])];
            for (const teamId of teams) await buy(teamId, owner);
            const ids = teams.map(teamId => polar.teamCustomers(teamId)[0].id);
            expect(new Set(ids).size).toBe(2);
            for (const teamId of teams) expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 1 });
        });

        it("sells the owner a plan of their own after the Team, with the same e-mail", async () => {
            const email = `${randomUUID()}@example.com`;
            const owner = await createAccount({}, email);
            const teamId = await createTeam("Team First", owner, []);
            await buy(teamId, owner);
            const [customer] = polar.teamCustomers(teamId);

            const personal = polar.addPersonalCustomer(owner, email, true);
            await deliver(teamId, "subscription.updated");

            expect(polar.teamCustomers(teamId)).toEqual([customer]);
            expect(personal).not.toBe(customer.id);
            expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 1 });
            const client = createPolarClient({ baseUrl: "https://api.polar.sh", accessToken: "t", webhookSecret: null }, polar.fetchImpl);
            const [own] = await client.listOrdersForRef(owner);
            const [team] = await client.listOrdersForTeam?.(teamId) ?? [];
            const ofTeam = provePolarCustomer(teamCustomerId(teamId), { orders: [own, team] });
            expect([own, team].map(order => isPolarOrderOfCustomer(ofTeam, order))).toEqual([false, true]);
        });

        it("asks which address to use when the Account has more than one verified e-mail", async () => {
            const owner = await createAccount({}, "a-first@example.com");
            await db.accountEmail.create({ data: { accountId: owner, address: "b-second@example.com", normalizedEmail: "b-second@example.com" } });
            const teamId = await createTeam("Two Mail Team", owner, []);
            expect(answer(await openCheckout(teamId, owner))).toEqual({ status: 409, body: { error: "receipt_email_required" } });
            expect((await openCheckout(teamId, owner, { receiptEmail: "b-second@example.com" })).statusCode).toBe(200);
            expect(polar.teamCustomers(teamId)).toMatchObject([{ email: "b-second@example.com" }]);
        });

        it.each([{ name: "Join https://acme.example" }, { name: "HTTP://ACME" }])("sells seats to a Team named $name", async ({ name }) => {
            const owner = await createAccount();
            const teamId = await createTeam(name, owner, []);
            await buy(teamId, owner);
            expect(polar.teamCustomers(teamId)).toMatchObject([{ name: null }]);
        });

        it("asks an owner without a verified e-mail where receipts go until the Team has paid", async () => {
            const owner = await createAccount({}, null);
            const teamId = await createTeam("No Mail Team", owner, []);
            expect(answer(await openCheckout(teamId, owner))).toEqual({ status: 409, body: { error: "receipt_email_required" } });
            expect(polar.teamCustomers(teamId)).toEqual([]);
            const invalid = await openCheckout(teamId, owner, { receiptEmail: "not an address" });
            expect(invalid.statusCode).toBe(409);
            expect(invalid.json()).toEqual({ error: "receipt_email_refused" });

            expect((await openCheckout(teamId, owner, { receiptEmail: "billing@example.com" })).statusCode).toBe(200);
            expect(polar.teamCustomers(teamId)).toMatchObject([{ email: "billing@example.com" }]);
            expect(await db.accountEmail.count({ where: { accountId: owner } })).toBe(0);

            // Nothing is paid yet, so a wrong address can still be corrected.
            expect(answer(await openCheckout(teamId, owner))).toEqual({ status: 409, body: { error: "receipt_email_required" } });
            polar.state.customerRefused = true;
            expect(answer(await openCheckout(teamId, owner, { receiptEmail: "refused@example.com" })))
                .toEqual({ status: 409, body: { error: "receipt_email_refused" } });
            polar.state.customerRefused = false;
            await buy(teamId, owner, { receiptEmail: "right@example.com" });
            expect(polar.teamCustomers(teamId)).toMatchObject([{ email: "right@example.com" }]);

            // After the first payment nothing is asked or changed, also when buying again.
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            polar.reachPeriodEnd(teamId);
            await deliver(teamId, "subscription.revoked");
            expect((await openCheckout(teamId, owner, { receiptEmail: "other@example.com" })).statusCode).toBe(200);
            expect((await openCheckout(teamId, owner)).statusCode).toBe(200);
            expect(polar.teamCustomers(teamId)).toMatchObject([{ email: "right@example.com" }]);
        });

        it("keeps the address one owner typed when another owner with a verified e-mail presses", async () => {
            const [first, second] = [await createAccount({}, null), await createAccount({}, "second-owner@example.com")];
            const teamId = await createTeam("Two Owner Team", first, []);
            await db.teamMembership.create({ data: { teamId, accountId: second, role: "owner" } });
            expect((await openCheckout(teamId, first, { receiptEmail: "typed@example.com" })).statusCode).toBe(200);

            expect((await openCheckout(teamId, second)).statusCode).toBe(200);
            expect(polar.teamCustomers(teamId)).toMatchObject([{ email: "typed@example.com" }]);

            expect((await openCheckout(teamId, second, { receiptEmail: "chosen@example.com" })).statusCode).toBe(200);
            expect(polar.teamCustomers(teamId)).toMatchObject([{ email: "chosen@example.com" }]);
        });

        it("changes nothing and opens no checkout while the Team's orders can't be read", async () => {
            const owner = await createAccount({}, null);
            const teamId = await createTeam("Unreadable Orders Team", owner, []);
            await openCheckout(teamId, owner, { receiptEmail: "typed@example.com" });
            polar.state.ordersDown = true;
            expect(answer(await openCheckout(teamId, owner, { receiptEmail: "other@example.com" })))
                .toEqual({ status: 502, body: { error: "provider_unavailable" } });
            expect(polar.teamCustomers(teamId)).toMatchObject([{ email: "typed@example.com" }]);
            polar.state.ordersDown = false;
        });

        it("opens no checkout when Polar refuses the e-mail", async () => {
            const owner = await createAccount();
            const teamId = await createTeam("Refused Mail Team", owner, []);
            polar.state.customerRefused = true;
            expect(answer(await openCheckout(teamId, owner))).toEqual({ status: 409, body: { error: "receipt_email_refused" } });
            expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 0, checkoutAvailable: true });
            polar.state.customerRefused = false;
            await buy(teamId, owner);
        });

        it("lets a new owner open the same billing page after the first one leaves", async () => {
            const [first, second] = [await createAccount(), await createAccount()];
            const teamId = await createTeam("Handed Over Team", first, []);
            await buy(teamId, first);
            await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: first } }, data: { accountId: second } });
            const [customer] = polar.teamCustomers(teamId);
            expect(answer(await post(`/v1/teams/${teamId}/billing/portal`, second))).toEqual({ status: 200, body: { url: `https://polar.sh/portal/${customer.id}` } });
            expect((await post(`/v1/teams/${teamId}/billing/portal`, first)).statusCode).not.toBe(200);
        });
    });

    it("keeps a Team's plan when its owner adds a person after choosing to end it", async () => {
        const [owner, first, joining] = [await createAccount(), await createAccount(), await createAccount()];
        const teamId = await createTeam("Ending Team", owner, [first]);
        await buy(teamId, owner);
        await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });

        await addMember(teamId, owner, joining);

        expect(polar.live(teamId)).toMatchObject({ units: 3, cancelAtPeriodEnd: false });
        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 3, billingActions: { cancellationScheduled: false } });
        expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ planCancellationScheduled: false });
    });

    it("fills a seat an ending Team already paid for and lets the plan end", async () => {
        const [owner, first, joining] = [await createAccount(), await createAccount(), await createAccount()];
        const teamId = await createTeam("Ending Team with a spare seat", owner, [first]);
        await buy(teamId, owner);
        await removeMember(teamId, owner, first, 1);
        await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });

        await addMember(teamId, owner, joining);

        expect(polar.live(teamId)).toMatchObject({ units: 2, cancelAtPeriodEnd: true });
        expect(polar.charges(teamId)).toHaveLength(1);
        expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ planCancellationScheduled: true });
    });

    it.each(["request", "direct add"])("keeps an ending plan ending when the yes was for its free seat and somebody took it first (%s)", async (route) => {
        const [owner, first, taking, joining] = [await createAccount(), await createAccount(), await createAccount(), await createAccount()];
        const teamId = await createTeam("Ending Team with one free seat", owner, [first]);
        await buy(teamId, owner);
        await removeMember(teamId, owner, first, 1);
        await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
        const takingId = await requestSeat(teamId, owner, taking);
        const joiningId = route === "request" ? await requestSeat(teamId, owner, joining) : null;
        const say = (yes: object) => joiningId
            ? approve(teamId, owner, joiningId, yes)
            : post("/v1/teams/members/add", owner, { v: 1, teamId, accountId: joining, role: "member",
                historyAccess: "from_membership", approveSeat: true, ...yes });

        // Both pages showed the free seat: nothing due, and the plan still ends.
        expect((await approve(teamId, owner, takingId, { renewalShown: false })).json()).toMatchObject({ status: "confirmed" });
        // A caller that never names the renewal hasn't been told of it either.
        for (const yes of [{ renewalShown: false }, {}]) {
            const late = await say(yes);
            expect({ status: late.statusCode, body: late.json() }).toEqual({
                status: 409, body: { error: "team_seat_request_conflict", details: { reason: "seat_price_confirmation_required" } },
            });
        }
        expect(polar.live(teamId)).toMatchObject({ units: 2, cancelAtPeriodEnd: true });
        expect(polar.charges(teamId)).toHaveLength(1);
        expect((await readSeats(teamId, owner)).pendingRequests).toMatchObject([{ accountId: joining, status: "pending_approval" }]);

        expect((await say(await quoteApproval(teamId, owner))).statusCode).toBe(200);
        expect(polar.live(teamId)).toMatchObject({ units: 3, cancelAtPeriodEnd: false });
        expect(polar.charges(teamId)).toHaveLength(2);
    });

    it.each([{ ending: false }, { ending: true }])("refuses a seat whose payment fails and lets the owner try again (ending: $ending)", async ({ ending }) => {
        const [owner, joining] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Refused card Team", owner, []);
        await buy(teamId, owner);
        if (ending) await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
        const requestId = await requestSeat(teamId, owner, joining);
        polar.state.cardRefused = true;
        const teamChanges = async () => (await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: owner, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } },
        })).cursor;
        const announced = await teamChanges();

        const refused = await approve(teamId, owner, requestId);

        expect({ status: refused.statusCode, body: refused.json() }).toEqual({ status: 402, body: { error: "payment_failed" } });
        expect(polar.live(teamId)).toMatchObject({ units: 1, cancelAtPeriodEnd: ending });
        expect((await readSeats(teamId, owner)).pendingRequests).toMatchObject([{ id: requestId, status: "pending_approval" }]);
        expect(await db.teamMembership.count({ where: { teamId, accountId: joining } })).toBe(0);
        // Other open pages hear that the request waits for the owner again.
        expect(await teamChanges()).toBeGreaterThan(announced);

        polar.state.cardRefused = false;
        const approved = await approve(teamId, owner, requestId);
        expect(approved.json(), approved.body).toMatchObject({ status: "confirmed" });
    });

    it("tells a second billing owner when a request is rejected", async () => {
        const [owner, otherOwner, joining] = await Promise.all(["owner", "other-owner", "joining"].map(name =>
            createAccount({}, `seat-rejected-${name}@example.test`)));
        const teamId = await createTeam("Two owners deciding seats", owner, [otherOwner]);
        await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: otherOwner } }, data: { role: "owner" } });
        await buy(teamId, owner);
        const requestId = await requestSeat(teamId, owner, joining);
        expect((await readSeats(teamId, otherOwner)).pendingRequests).toMatchObject([{ id: requestId, status: "pending_approval" }]);
        const decide = () => post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, requestId, decision: "reject" });
        const before = await readTeamChangeCursor(otherOwner);

        const rejected = await decide();
        expect(rejected.json()).toMatchObject({ status: "cancelled" });
        const after = await readTeamChangeCursor(otherOwner);
        expect(after).toBeGreaterThan(before);
        expect((await readSeats(teamId, otherOwner)).pendingRequests).toEqual([]);

        expect((await decide()).statusCode).toBe(404);
        expect(await readTeamChangeCursor(otherOwner)).toBe(after);
    });

    it.each(["request decision", "direct add"])("tells a second billing owner when a %s starts waiting for Polar", async route => {
        const [owner, otherOwner, joining] = await Promise.all(["owner", "other-owner", "joining"].map(name =>
            createAccount({}, `seat-waiting-${name}@example.test`)));
        const teamId = await createTeam("Two owners waiting for billing", owner, [otherOwner]);
        await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: otherOwner } }, data: { role: "owner" } });
        await buy(teamId, owner);
        const requestId = await requestSeat(teamId, owner, joining);
        expect((await readSeats(teamId, otherOwner)).pendingRequests).toMatchObject([{ id: requestId, status: "pending_approval" }]);
        const before = await readTeamChangeCursor(otherOwner);
        polar.state.unitChangesDown = true;
        const priceShown = await quoteApproval(teamId, owner);
        const decide = () => route === "request decision"
            ? approve(teamId, owner, requestId, priceShown)
            : post("/v1/teams/members/add", owner, {
                v: 1, teamId, accountId: joining, role: "member", historyAccess: "from_membership", approveSeat: true, ...priceShown,
            });

        const expectedStatus = route === "request decision" ? 502 : 200;
        expect((await decide()).statusCode).toBe(expectedStatus);
        const after = await readTeamChangeCursor(otherOwner);
        expect(after).toBeGreaterThan(before);
        expect((await readSeats(teamId, otherOwner)).pendingRequests).toMatchObject([{ id: requestId, status: "pending_confirmation" }]);

        expect((await decide()).statusCode).toBe(expectedStatus);
        expect(await readTeamChangeCursor(otherOwner)).toBe(after);
    });

    it("adds and charges each new person at once after an owner lets new seats through", async () => {
        const [owner, admin] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Automatic Team", owner, []);
        await db.teamMembership.create({ data: { teamId, accountId: admin, role: "admin" } });
        await buy(teamId, owner);
        const setAutomatic = (accountId: string, autoApproveSeats: boolean) =>
            post("/v1/teams/policy/set", accountId, { v: 1, teamId, autoApproveSeats });
        const isMember = async (accountId: string) =>
            await db.teamMembership.count({ where: { teamId, accountId, status: "active" } }) === 1;

        // Only an owner may agree to pay for people nobody asks about.
        const refused = await setAutomatic(admin, true);
        expect({ status: refused.statusCode, body: refused.json() }).toMatchObject({ status: 403, body: { error: "team_forbidden" } });
        expect(await readSeats(teamId, owner)).toMatchObject({ autoApproveSeats: false });

        const allowed = await setAutomatic(owner, true);
        expect(allowed.statusCode, allowed.body).toBe(200);
        expect(await readSeats(teamId, owner)).toMatchObject({ autoApproveSeats: true });
        const first = await createAccount();
        await requestSeat(teamId, admin, first);
        await vi.waitFor(async () => expect(await isMember(first)).toBe(true), { timeout: 10_000 });
        expect(polar.live(teamId).units).toBe(3);
        expect(polar.charges(teamId).slice(1)).toMatchObject([{ reason: "subscription_update", paid: true }]);

        // A refused card and an ending plan still come back to the owner.
        polar.state.cardRefused = true;
        const second = await createAccount();
        const secondId = await requestSeat(teamId, admin, second);
        await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
            .toMatchObject([{ id: secondId, status: "pending_approval" }]), { timeout: 10_000 });
        polar.state.cardRefused = false;
        await post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, requestId: secondId, decision: "reject" });
        expect(await db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId: second, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } },
        })).not.toBeNull();
        await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
        const third = await createAccount();
        const thirdId = await requestSeat(teamId, admin, third);
        await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
            .toMatchObject([{ id: thirdId, status: "pending_approval" }]), { timeout: 10_000 });
        expect(polar.live(teamId)).toMatchObject({ units: 3, cancelAtPeriodEnd: true });
        expect(polar.charges(teamId)).toHaveLength(2);

        // Turned off again, the next person waits for an owner's yes.
        await setAutomatic(owner, false);
        await requestSeat(teamId, admin, await createAccount());
        expect((await readSeats(teamId, owner)).pendingRequests).toMatchObject([{ status: "pending_approval" }, { status: "pending_approval" }]);
    });

    it.each([
        ["confirmed", 409, "team_seat_request_conflict"],
        ["cancelled", 404, "team_not_found"],
    ] as const)("preserves a %s seat decision made before decline writes", async (status, code, error) => {
        const [owner, admin, joining] = [await createAccount(), await createAccount(), await createAccount()];
        const teamId = await createTeam("Contended seat", owner, []);
        await db.teamMembership.create({ data: { teamId, accountId: admin, role: "admin" } });
        await buy(teamId, owner);
        const requestId = await requestSeat(teamId, admin, joining);
        await db.teamSeatRequest.update({ where: { id: requestId }, data: { status: "pending_confirmation" } });
        const changeWhere = { accountId_kind_entityId: { accountId: joining, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } };
        const before = await db.accountChange.findUnique({ where: changeWhere });
        const transaction = db.$transaction;
        let interleaved = false;

        // Inject the competing write at the database boundary. SQLite serializes
        // writers, so use the same transaction to reproduce the stale-read outcome.
        db.$transaction = ((run: (tx: Tx) => Promise<unknown>, options?: Parameters<typeof transaction>[1]) => transaction(async tx => {
            const delegate = tx.teamSeatRequest;
            const seatRequests = new Proxy(delegate, {
                get(target, prop) {
                    const method = Reflect.get(target, prop);
                    if (prop !== "update" && prop !== "updateMany") return method;
                    return async (args: Parameters<typeof delegate.updateMany>[0]) => {
                        if (!interleaved && args.where?.id === requestId && args.data.status === "cancelled") {
                            interleaved = true;
                            await delegate.update({ where: { id: requestId }, data: { status } });
                        }
                        return Reflect.apply(method, target, [args]);
                    };
                },
            });
            return run(new Proxy(tx, {
                get(target, prop) {
                    return prop === "teamSeatRequest" ? seatRequests : Reflect.get(target, prop);
                },
            }));
        }, options)) as typeof transaction;
        let response;
        try {
            response = await post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, requestId, decision: "reject" });
        } finally {
            db.$transaction = transaction;
        }
        expect(interleaved).toBe(true);
        expect({ status: response.statusCode, body: response.json() }).toEqual({ status: code, body: { error } });
        expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId }, select: { status: true } })).toEqual({ status });
        expect(await db.accountChange.findUnique({ where: changeWhere })).toEqual(before);
    });

    it("warns that a seat bought five minutes before expiry renews an ending plan at a rounded zero", async () => {
        const owner = await createAccount();
        const teamId = await createTeam("Ending Quote", owner, []);
        await buy(teamId, owner);
        const subscription = polar.live(teamId);
        subscription.end = Date.now() + 5 * 60_000;
        subscription.start = subscription.end - PERIOD_MS;
        subscription.cancelAtPeriodEnd = true;

        const quote = TeamSeatsV1Schema.parse(await readSeats(teamId, owner));
        expect(quote.nextSeatDueNowMinor).toBe(0);
        expect(readNextTeamSeatChargeV1(quote)).toMatchObject({ buysSeat: true, renewsPlan: true });
        expect(readTeamSeatPurchaseTermsV1(quote.nextSeatPurchase)).toMatchObject({ subscriptionId: subscription.id, dueNowMinor: 0 });
    });

    it("recovers a Team payment without a checkout reference or a webhook, with one charge", async () => {
        const owner = await createAccount();
        const teammate = await createAccount();
        const teamId = await createTeam("Recover Team", owner, [teammate]);
        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode, checkout.body).toBe(200);
        polar.pay(checkout.json().checkoutId);
        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 0, checkoutAvailable: false,
            billingActions: { cancellationAvailable: true } });

        await post("/v1/billing/refresh", teammate, { teamId });
        expect((await readSeats(teamId, owner)).paidSeats).toBe(0);
        const refresh = await post("/v1/billing/refresh", owner, { teamId });
        expect(refresh.statusCode, refresh.body).toBe(200);
        expect(BillingRefreshResultV1Schema.parse(refresh.json())).toEqual({ ok: true });
        expect((await readSeats(teamId, owner)).paidSeats).toBe(2);
        expect(polar.charges(teamId)).toEqual([{ reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true }]);
    });

    it.each(["live approval", "worker retry"] as const)("asks again when renewal increases the price shown for a seat: %s", async mode => {
        const [owner, late] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Renewing Team", owner, []);
        await buy(teamId, owner);
        const request = await requestSeat(teamId, owner, late);
        const sub = polar.live(teamId);
        sub.end = Date.now() + 18 * 60 * 1000;
        sub.start = sub.startedAt = sub.end - PERIOD_MS;
        await deliver(teamId, "subscription.updated");
        const quoted = await readSeats(teamId, owner);
        const yes = await quoteApproval(teamId, owner);
        expect(quoted.nextSeatDueNowMinor).toBe(1);
        if (mode === "worker retry") {
            polar.state.unitChangesDown = true;
            try {
                expect((await approve(teamId, owner, request, yes)).statusCode).toBe(502);
                expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: request } }))
                    .toMatchObject({ status: "pending_confirmation", purchaseShown: yes.purchaseShown });
            } finally {
                polar.state.unitChangesDown = false;
            }
        }
        const attempts = polar.unitChangeAttempts();
        polar.reachPeriodEnd(teamId);
        await deliver(teamId, "subscription.cycled");
        const next = await readSeats(teamId, owner);
        expect(next.nextSeatDueNowMinor).toBe(SEAT_CENTS);
        if (mode === "live approval") {
            const result = await approve(teamId, owner, request, yes);
            expect(result.statusCode, result.body).toBe(409);
            expect(result.json()).toMatchObject({ details: { reason: "seat_price_confirmation_required" } });
        }
        await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
            .toMatchObject([{ id: request, status: "pending_approval" }]));
        expect(polar.unitChangeAttempts()).toBe(attempts);
        expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update")).toEqual([]);
        expect((await approve(teamId, owner, request)).json()).toMatchObject({ status: "confirmed" });
        expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update")).toHaveLength(1);
    });

    it.each(["stored", "delayed create", "free seat", "automatic policy"] as const)("honors the Team’s seat policy when an invitation names an earlier subscription: %s", async scenario => {
        const owner = await createAccount();
        const leaving = scenario === "free seat" ? await createAccount() : null;
        const teamId = await createTeam("Inviting Team", owner, leaving ? [leaving] : []);
        const invite = async (seat: object) => {
            const response = await post("/v1/teams/invitations/create", owner, { v: 1, teamId, role: "member",
                historyAccess: "from_membership", recipientEmail: null, requestKey: randomUUID(), ...seat });
            expect(response.statusCode, response.body).toBe(200);
            return response.json() as { invitation: { id: string }; joinUrl: string };
        };
        const accept = async (joinUrl: string) => {
            const accountId = await createAccount();
            const token = new URL(joinUrl).pathname.split("/").at(-1);
            const response = await post("/v1/team-invitations/accept", accountId, { v: 1, token });
            expect(response.json(), response.body).toMatchObject({ outcome: "seat_pending" });
            return accountId;
        };

        const path = `/v1/teams/${teamId}/billing/checkout`;
        const a = await post(path, owner);
        const b = await post(path, owner);
        const earlier = polar.pay(a.json().checkoutId);
        await deliver(teamId, "subscription.created");
        const purchaseShown = readTeamInvitationSeatPurchaseV1(TeamSeatsV1Schema.parse(await readSeats(teamId, owner)));
        expect(readTeamSeatPurchaseTermsV1(purchaseShown)).toMatchObject({ subscriptionId: earlier.id, dueNowMinor: SEAT_CENTS });
        const seat = { approveSeat: true, purchaseShown };
        const before = scenario !== "delayed create" ? await invite(seat) : undefined;
        earlier.status = "canceled";
        earlier.endedAt = Date.now();
        const replacement = polar.pay(b.json().checkoutId);
        await deliver(teamId, "subscription.created");
        const link = before ?? await invite(seat);
        if (leaving) await removeMember(teamId, owner, leaving, 1);
        if (scenario === "automatic policy") {
            expect((await post("/v1/teams/policy/set", owner, { v: 1, teamId, autoApproveSeats: true })).statusCode).toBe(200);
        }
        const attempts = polar.unitChangeAttempts();
        const target = await accept(link.joinUrl);
        if (leaving || scenario === "automatic policy") {
            await vi.waitFor(async () => expect(await db.teamMembership.findUnique({
                where: { teamId_accountId: { teamId, accountId: target } },
            })).toMatchObject({ status: "active" }));
            expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update"))
                .toHaveLength(leaving ? 0 : 1);
            return;
        }
        await vi.waitFor(async () => {
            const status = TeamSeatsV1Schema.parse(await readSeats(teamId, owner)).pendingRequests.find(request => request.accountId === target)?.status;
            expect(status === "pending_approval" || replacement.units > 1).toBe(true);
        });
        expect(replacement.units).toBe(1);
        expect(polar.unitChangeAttempts()).toBe(attempts);
        expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update")).toEqual([]);
        const pending = (await readSeats(teamId, owner)).pendingRequests;
        expect(pending).toMatchObject([{ accountId: target, status: "pending_approval" }]);
        expect(await db.teamMembership.findUnique({ where: { teamId_accountId: { teamId, accountId: target } } })).toBeNull();
        expect((await approve(teamId, owner, pending[0].id)).json()).toMatchObject({ status: "confirmed" });
        expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update")).toHaveLength(1);
    });

    it("honors the shown terms when the charge for the same seat falls", async () => {
        const [owner, late] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Prorated Team", owner, []);
        await buy(teamId, owner);
        const request = await requestSeat(teamId, owner, late);
        const yes = await quoteApproval(teamId, owner);
        const subscription = polar.live(teamId);
        expect(readTeamSeatPurchaseTermsV1(yes.purchaseShown)?.dueNowMinor).toBe(SEAT_CENTS);
        polar.reachMidPeriod(teamId);
        expect((await approve(teamId, owner, request, { purchaseShown: subscription.id })).statusCode).toBe(409);
        expect(polar.charges(teamId)).toHaveLength(1);
        expect((await approve(teamId, owner, request, yes)).json()).toMatchObject({ status: "confirmed" });
        expect(polar.charges(teamId).slice(1)).toEqual([{ reason: "subscription_update", amount: 1200, paid: true }]);
    });

    it("asks again when two approvals saw one already-paid seat", async () => {
        const [owner, leaving, a, b] = [await createAccount(), await createAccount(), await createAccount(), await createAccount()];
        const teamId = await createTeam("One available seat", owner, [leaving]);
        await buy(teamId, owner);
        polar.reachMidPeriod(teamId);
        await removeMember(teamId, owner, leaving, 1);
        const first = await requestSeat(teamId, owner, a);
        const second = await requestSeat(teamId, owner, b);
        const firstQuote = await readSeats(teamId, owner);
        const secondQuote = await readSeats(teamId, owner);
        expect([firstQuote.nextSeatDueNowMinor, secondQuote.nextSeatDueNowMinor]).toEqual([0, 0]);

        expect((await approve(teamId, owner, first, { renewalShown: false })).json()).toMatchObject({ status: "confirmed" });
        const refused = await approve(teamId, owner, second, { renewalShown: false });
        expect(polar.charges(teamId)).toHaveLength(1);
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({ error: "team_seat_request_conflict" });

        const fresh = await readSeats(teamId, owner);
        expect(fresh).toMatchObject({ nextSeatDueNowMinor: 1200,
            pendingRequests: [expect.objectContaining({ id: second, status: "pending_approval" })] });
        const yes = { renewalShown: false, purchaseShown: fresh.nextSeatPurchase };
        expect((await approve(teamId, owner, second, yes)).json()).toMatchObject({ status: "confirmed" });
        expect((await approve(teamId, owner, second, yes)).json()).toMatchObject({ status: "confirmed" });
        expect(polar.charges(teamId)).toEqual([
            { reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true },
            { reason: "subscription_update", amount: 1200, paid: true },
        ]);
    });

    it("quotes what one more seat costs today", async () => {
        const [owner, first] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Quoted Team", owner, [first]);
        await buy(teamId, owner);
        polar.reachMidPeriod(teamId);
        const quoted = (await readSeats(teamId, owner)).nextSeatDueNowMinor;
        expect(Math.abs(quoted - SEAT_CENTS / 2)).toBeLessThanOrEqual(1);

        await removeMember(teamId, owner, first, 1);
        const spare = await readSeats(teamId, owner);
        expect(spare.nextSeatDueNowMinor).toBe(0);
        expect(readNextTeamSeatChargeV1(TeamSeatsV1Schema.parse(spare)).purchaseShown).toBeUndefined();
    });

    it.each(["monthly first", "non-monthly first"])("quotes and invoices the monthly Team seat with %s", async order => {
        const owner = await createAccount({}, "quote-owner@example.test");
        const first = await createAccount({}, "quote-first@example.test");
        const applicant = await createAccount({}, "quote-applicant@example.test");
        const teamId = await createTeam("Quoted Team with another obligation", owner, [first]);
        await buy(teamId, owner);
        polar.reachMidPeriod(teamId);
        const monthly = polar.live(teamId);
        const other = polar.addNonMonthlyObligation(teamId);
        if (order === "non-monthly first") polar.reverseSubscriptionList();

        const quote = await readSeats(teamId, owner);
        expect.soft(quote).toMatchObject({ nextSeatBuysSeat: true, checkoutAvailable: false });
        expect.soft(quote.nextBillSeatCount).toBeUndefined();
        expect.soft(quote.nextSeatDueNowMinor).toBe(SEAT_CENTS / 2);
        await addMember(teamId, owner, applicant);

        expect(monthly.units).toBe(3);
        expect(other.units).toBe(8);
        expect(polar.charges(teamId)).toEqual([
            { reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true },
            { reason: "subscription_update", amount: SEAT_CENTS / 2, paid: true },
        ]);
        if (order === "non-monthly first") polar.reverseSubscriptionList();
        expect(polar.owedOnNextBill(teamId)).toBe(0);
    });

    it("keeps the original member when a late joiner becomes a second owner during checkout", async () => {
        const [owner, first, late] = await Promise.all(["owner", "first", "late"].map(name =>
            createAccount({}, `conversion-promoted-${name}@example.test`)));
        const teamId = await createTeam("Team promotes during checkout", owner, [first]);
        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode, checkout.body).toBe(200);
        // Keep the join order distinct at the database's timestamp resolution.
        await db.teamMembership.updateMany({ where: { teamId }, data: { createdAt: new Date(Date.now() - DAY_MS) } });
        const joined = await post("/v1/teams/members/add", owner, {
            v: 1, teamId, accountId: late, role: "member", historyAccess: "from_membership",
        });
        expect(joined.statusCode, joined.body).toBe(200);
        const lateMembership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId, accountId: late } }, select: { id: true },
        });
        const promoted = await post("/v1/teams/members/role/set", owner, {
            v: 1, teamId, membershipId: lateMembership.id, role: "owner",
        });
        expect(promoted.statusCode, promoted.body).toBe(200);

        const subscription = polar.pay(checkout.json().checkoutId);
        await deliver(teamId, "subscription.created");

        expect(subscription.units).toBe(2);
        expect(polar.unitChangeAttempts()).toBe(0);
        expect(polar.charges(teamId)).toEqual([{ reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true }]);
        expect(await db.teamMembership.findMany({ where: { teamId }, select: { accountId: true, role: true } })).toEqual(
            expect.arrayContaining([
                { accountId: owner, role: "owner" },
                { accountId: first, role: "member" },
                { accountId: late, role: "guest" },
            ]),
        );
        expect(await readSeats(teamId, owner)).toMatchObject({
            paidSeats: 2, activeGuestCount: 1,
            pendingRequests: [{ accountId: late, requestedRole: "owner", status: "pending_approval" }],
        });
    });

    it.each(["payment webhook", "checkout receipt", "owner refresh", "scheduled comparison"])(
        "keeps the approved checkout quantity when a free member joins before the %s", async settlement => {
            const owner = await createAccount({}, "conversion-owner@example.test");
            const first = await createAccount({}, "conversion-first@example.test");
            const late = await createAccount({}, "conversion-late@example.test");
            const teamId = await createTeam("Team grows during checkout", owner, [first]);
            const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
            expect(checkout.statusCode, checkout.body).toBe(200);
            const { checkoutId } = checkout.json();

            const joined = await post("/v1/teams/members/add", owner, {
                v: 1, teamId, accountId: late, role: "member", historyAccess: "from_membership",
            });
            expect(joined.statusCode, joined.body).toBe(200);
            expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 0, activeMemberCount: 3, activeGuestCount: 0 });
            // The owner retains their seat even if both ordinary members' rows are older.
            await db.teamMembership.update({
                where: { teamId_accountId: { teamId, accountId: owner } }, data: { createdAt: new Date(Date.now() + DAY_MS) },
            });
            await db.team.update({ where: { id: teamId }, data: { autoApproveSeats: true } });

            const subscription = polar.pay(checkoutId);
            expect(subscription.units).toBe(2);
            if (settlement === "payment webhook") {
                await deliver(teamId, "subscription.created");
            } else if (settlement === "scheduled comparison") {
                await runDailyComparison();
            } else {
                const refresh = await post("/v1/billing/refresh", owner, {
                    teamId, ...(settlement === "checkout receipt" ? { checkoutId } : {}),
                });
                expect(refresh.statusCode, refresh.body).toBe(200);
                if (settlement === "checkout receipt") expect(refresh.json()).toMatchObject({ checkoutReceipt: { status: "settled" } });
            }

            expect.soft(subscription.units).toBe(2);
            expect.soft(polar.unitChangeAttempts()).toBe(0);
            expect.soft(polar.owedOnNextBill(teamId)).toBe(0);
            const seats = await readSeats(teamId, owner);
            expect(seats).toMatchObject({
                paidSeats: 2, activeMemberCount: 3, activeGuestCount: 1,
                pendingRequests: [expect.objectContaining({ accountId: late, requestedRole: "member", status: "pending_approval" })],
            });
            for (const accountId of [owner, first]) expect(await readPlan(accountId)).toMatchObject({ via: "team" });
            expect(await readPlan(late)).toBeNull();
            expect(polar.charges(teamId)).toEqual([{ reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true }]);

            await deliver(teamId);
            expect((await readSeats(teamId, owner)).pendingRequests).toEqual(seats.pendingRequests);
            expect(polar.unitChangeAttempts()).toBe(0);
            polar.reachMidPeriod(teamId);
            const approved = await approve(teamId, owner, seats.pendingRequests[0].id);
            expect(approved.json(), approved.body).toMatchObject({ status: "confirmed" });
            expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 3, activeGuestCount: 0, pendingRequests: [] });
            expect(await readPlan(late)).toMatchObject({ via: "team" });
            expect(subscription.units).toBe(3);
            expect(polar.charges(teamId)).toEqual([
                { reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true },
                { reason: "subscription_update", amount: SEAT_CENTS / 2, paid: true },
            ]);
            expect(polar.owedOnNextBill(teamId)).toBe(0);
        },
    );

    it("asks for a fresh seat approval when checkout follows a lapsed subscription", async () => {
        const owner = await createAccount({}, "repurchase-owner@example.test");
        const first = await createAccount({}, "repurchase-first@example.test");
        const late = await createAccount({}, "repurchase-late@example.test");
        const teamId = await createTeam("Repurchase after a lapsed plan", owner, [first]);
        await buy(teamId, owner);
        const oldRequest = await requestSeat(teamId, owner, late);
        polar.state.unitChangesDown = true;
        await approve(teamId, owner, oldRequest);
        expect((await readSeats(teamId, owner)).pendingRequests)
            .toMatchObject([{ id: oldRequest, accountId: late, status: "pending_confirmation" }]);
        const lapsed = polar.live(teamId);
        lapsed.status = "canceled";
        lapsed.endedAt = Date.now() - 1000;
        await deliver(teamId, "subscription.revoked");

        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode, checkout.body).toBe(200);
        const joined = await post("/v1/teams/members/add", owner, {
            v: 1, teamId, accountId: late, role: "member", historyAccess: "from_membership",
        });
        expect(joined.statusCode, joined.body).toBe(200);
        expect((await readSeats(teamId, owner)).activeGuestCount).toBe(0);
        const subscription = polar.pay(checkout.json().checkoutId);
        await deliver(teamId, "subscription.created");

        const seats = await readSeats(teamId, owner);
        expect(seats).toMatchObject({
            paidSeats: 2, activeGuestCount: 1,
            pendingRequests: [expect.objectContaining({ accountId: late, requestedRole: "member", status: "pending_approval" })],
        });
        expect(seats.pendingRequests[0].id).not.toBe(oldRequest);
        expect((await approve(teamId, owner, oldRequest)).statusCode).toBe(404);
        expect(subscription.units).toBe(2);
        expect(polar.charges(teamId)).toEqual([
            { reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true },
            { reason: "subscription_create", amount: 2 * SEAT_CENTS, paid: true },
        ]);
    });

    it("keeps a seat request with the owner when approval is refused after the Team plan ends", async () => {
        const [owner, joining] = await Promise.all([createAccount(), createAccount()]);
        const teamId = await createTeam("Approval after the Team plan ends", owner, []);
        await buy(teamId, owner);
        const request = await requestSeat(teamId, owner, joining);
        const lapsed = polar.live(teamId);
        lapsed.status = "canceled";
        lapsed.endedAt = Date.now() - 1000;
        await deliver(teamId, "subscription.revoked");

        const waiting = { paidSeats: 0, pendingRequests: [{ id: request, status: "pending_approval" }] };
        expect(await readSeats(teamId, owner)).toMatchObject(waiting);
        const charges = polar.charges(teamId).slice();
        const refused = await approve(teamId, owner, request, {});
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({
            error: "team_seat_request_conflict",
            details: { reason: "active_team_subscription_required" },
        });
        expect(await readPlan(joining)).toBeNull();
        expect(polar.charges(teamId)).toEqual(charges);
        expect(await readSeats(teamId, owner)).toMatchObject(waiting);
    });

    it("returns pending confirmation to the owner after an ended plan lookup retry and duplicate event", async () => {
        const [owner, joining] = await Promise.all([createAccount(), createAccount()]);
        const teamId = await createTeam("Ended plan confirmation retry", owner, []);
        await buy(teamId, owner);
        const request = await requestSeat(teamId, owner, joining);
        polar.state.unitChangesDown = true;
        const refused = await approve(teamId, owner, request);
        expect(refused.statusCode, refused.body).toBe(502);
        expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: request } }))
            .toMatchObject({ status: "pending_confirmation" });

        const lapsed = polar.live(teamId);
        lapsed.status = "canceled";
        lapsed.endedAt = Date.now() - 1000;
        polar.state.teamListDown = true;
        await deliver(teamId, "subscription.revoked", 502);
        polar.state.teamListDown = false;
        await deliver(teamId, "subscription.revoked");
        await deliver(teamId, "subscription.revoked");

        expect(await readSeats(teamId, owner)).toMatchObject({
            pendingRequests: [{ id: request, accountId: joining, status: "pending_approval" }],
        });
    });

    it("asks again for a seat that was approved on the Team's previous subscription", async () => {
        const owner = await createAccount({}, "earlier-yes-owner@example.test");
        const first = await createAccount({}, "earlier-yes-first@example.test");
        const late = await createAccount({}, "earlier-yes-late@example.test");
        const teamId = await createTeam("Approved on an earlier plan", owner, [first]);
        await buy(teamId, owner);
        const request = await requestSeat(teamId, owner, late);
        polar.state.unitChangesDown = true;
        await approve(teamId, owner, request);
        const lapsed = polar.live(teamId);
        const earlierYes = await quoteApproval(teamId, owner);
        lapsed.status = "canceled";
        lapsed.endedAt = Date.now() - 1000;
        await deliver(teamId, "subscription.revoked");
        polar.state.unitChangesDown = false;
        const attempts = polar.unitChangeAttempts();

        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode, checkout.body).toBe(200);
        const subscription = polar.pay(checkout.json().checkoutId);
        await deliver(teamId, "subscription.created");
        await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
            .toMatchObject([{ id: request, accountId: late, status: "pending_approval" }]));
        await deliver(teamId);
        expect(polar.unitChangeAttempts()).toBe(attempts);
        expect(subscription.units).toBe(2);
        expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 2 });

        const refused = await approve(teamId, owner, request, earlierYes);
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({ details: { reason: "seat_price_confirmation_required" } });
        expect(polar.unitChangeAttempts()).toBe(attempts);
        expect((await approve(teamId, owner, request)).json()).toMatchObject({ status: "confirmed" });
        expect(subscription.units).toBe(3);
        expect(await readPlan(late)).toMatchObject({ via: "team" });
    });

    it("does not charge a new subscription for an old purchase approval queued during an outage", async () => {
        const [owner, first, late] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const teamId = await createTeam("Delayed purchase approval", owner, [first]);
        await buy(teamId, owner);
        const request = await requestSeat(teamId, owner, late);
        const earlierYes = await quoteApproval(teamId, owner);
        const lapsed = polar.live(teamId);
        expect(readTeamSeatPurchaseTermsV1(earlierYes.purchaseShown)?.subscriptionId).toBe(lapsed.id);
        lapsed.status = "canceled";
        lapsed.endedAt = Date.now() - 1000;
        await deliver(teamId, "subscription.revoked");

        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode, checkout.body).toBe(200);
        const subscription = polar.pay(checkout.json().checkoutId);
        await deliver(teamId, "subscription.created");
        await vi.waitFor(async () => expect(await readSeats(teamId, owner)).toMatchObject({
            pendingRequests: [expect.objectContaining({ id: request, status: "pending_approval" })],
        }));

        polar.state.teamListDown = true;
        try {
            expect((await approve(teamId, owner, request, earlierYes)).statusCode).toBe(502);
            expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: request } }))
                .toMatchObject({ status: "pending_confirmation", purchaseAgreed: false });
        } finally {
            polar.state.teamListDown = false;
        }
        await deliver(teamId);
        await vi.waitFor(async () => expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: request } }))
            .toMatchObject({ status: "pending_approval", purchaseAgreed: false }));
        const charges = polar.charges(teamId);
        expect(charges.filter(charge => charge.reason === "subscription_update")).toEqual([]);
        expect((await readSeats(teamId, owner)).pendingRequests).toMatchObject([{ id: request, status: "pending_approval" }]);
        expect(subscription.units).toBe(2);

        expect((await approve(teamId, owner, request)).json()).toMatchObject({ status: "confirmed" });
        expect(subscription.units).toBe(3);
        expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update")).toHaveLength(1);
    });

    it("keeps the original approval time when the subscription changes during the lookup", async () => {
        const [owner, first, late] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const teamId = await createTeam("Replacement during approval", owner, [first]);
        const checkoutPath = `/v1/teams/${teamId}/billing/checkout`;
        const earlierCheckout = await post(checkoutPath, owner);
        const nextCheckout = await post(checkoutPath, owner);
        const earlier = polar.pay(earlierCheckout.json().checkoutId);
        await deliver(teamId, "subscription.created");
        const requestId = await requestSeat(teamId, owner, late);
        const yes = await quoteApproval(teamId, owner);
        expect(readTeamSeatPurchaseTermsV1(yes.purchaseShown)?.subscriptionId).toBe(earlier.id);
        const snapshot = Promise.withResolvers<Date>();
        polar.interleaveNextSubscriptionLookup(async () => {
            const admitted = await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } });
            expect(admitted).toMatchObject({ status: "pending_confirmation", purchaseAgreed: false });
            await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(admitted.updatedAt.getTime()));
            earlier.status = "canceled";
            earlier.endedAt = Date.now();
            polar.pay(nextCheckout.json().checkoutId);
            snapshot.resolve(admitted.updatedAt);
        });

        const response = await approve(teamId, owner, requestId, yes);
        expect(response.statusCode, response.body).toBe(502);
        const approvedAt = await snapshot.promise;
        expect(polar.live(teamId).startedAt).toBeGreaterThan(approvedAt.getTime());
        expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } }))
            .toMatchObject({ status: "pending_confirmation", purchaseAgreed: true, updatedAt: approvedAt });

        await deliver(teamId, "subscription.created");
        await vi.waitFor(async () => expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } }))
            .toMatchObject({ status: "pending_approval", purchaseAgreed: false }));
        expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update")).toEqual([]);
    });

    it.each(["live consent", "webhook return"] as const)("settles the seat when %s wins during lookup", async first => {
        const [owner, joining] = await Promise.all([createAccount(), createAccount()]);
        const teamId = await createTeam("One owner approval during a payment event", owner, []);
        await buy(teamId, owner);
        const requestId = await requestSeat(teamId, owner, joining);
        const yes = await quoteApproval(teamId, owner);
        const liveStarted = Promise.withResolvers<void>();
        const releaseLive = Promise.withResolvers<void>();
        const workerStarted = Promise.withResolvers<void>();
        const releaseWorker = Promise.withResolvers<void>();
        const request = () => db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } });
        const charges = () => polar.charges(teamId).filter(charge => charge.reason === "subscription_update");
        const membership = () => db.teamMembership.findUnique({ where: { teamId_accountId: { teamId, accountId: joining } } });
        polar.interleaveNextSubscriptionLookup(async () => {
            liveStarted.resolve();
            await releaseLive.promise;
        });
        const approval = approve(teamId, owner, requestId, yes);
        try {
            await liveStarted.promise;
            expect(await request()).toMatchObject({ status: "pending_confirmation", purchaseAgreed: false });
            // The webhook reads Polar first. Its post-commit confirmation then reads the same unagreed row.
            polar.interleaveNextSubscriptionLookup(async () => {
                polar.interleaveNextSubscriptionLookup(async () => {
                    workerStarted.resolve();
                    await releaseWorker.promise;
                });
            });
            await deliver(teamId);
            await workerStarted.promise;

            if (first === "live consent") {
                const workerReturn = Promise.withResolvers<void>();
                const stop = observeSqliteRequests({ after: ({ model, action, args }) => {
                    const data = (args as { data?: { status?: string } } | undefined)?.data;
                    if (model === "TeamSeatRequest" && action === "updateMany" && data?.status === "pending_approval") {
                        workerReturn.resolve();
                    }
                } });
                polar.interleaveNextUnitChange(async () => {
                    releaseWorker.resolve();
                    await workerReturn.promise;
                });
                releaseLive.resolve();
                const answer = await approval.finally(stop);
                expect(answer.statusCode, answer.body).toBe(200);
                expect(answer.json()).toMatchObject({ status: "confirmed" });
                expect(await membership()).toMatchObject({ role: "member", status: "active" });
                expect(charges()).toEqual([expect.objectContaining({ paid: true })]);
            } else {
                releaseWorker.resolve();
                await vi.waitFor(async () => expect(await request()).toMatchObject({ status: "pending_approval", purchaseAgreed: false }));
                releaseLive.resolve();
                const answer = await approval;
                expect(answer.statusCode, answer.body).toBe(409);
                expect(answer.json()).toMatchObject({
                    error: "team_seat_request_conflict", details: { reason: "seat_price_confirmation_required" },
                });
                expect(await membership()).toBeNull();
                expect(charges()).toEqual([]);
            }
        } finally {
            releaseWorker.resolve();
            releaseLive.resolve();
            await approval;
        }
    });

    it("takes an owner's own add as the yes to the seat's charge, and nobody else's", async () => {
        const [owner, admin] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Owner adds Team", owner, []);
        await db.teamMembership.create({ data: { teamId, accountId: admin, role: "admin" } });
        await buy(teamId, owner);
        const add = async (actor: string, accountId: string) =>
            await post("/v1/teams/members/add", actor, { v: 1, teamId, accountId, role: "member", historyAccess: "from_membership", approveSeat: true,
                ...(actor === owner ? await quoteApproval(teamId, owner) : {}) });

        const [first, second, third] = [await createAccount(), await createAccount(), await createAccount()];
        const unpriced = await post("/v1/teams/members/add", owner, {
            v: 1, teamId, accountId: first, role: "member", historyAccess: "from_membership", approveSeat: true,
        });
        expect(unpriced.statusCode, unpriced.body).toBe(409);
        expect(unpriced.json()).toMatchObject({ details: { reason: "seat_price_confirmation_required" } });
        expect(polar.charges(teamId)).toHaveLength(1);
        const added = await add(owner, first);
        expect(added.statusCode, added.body).toBe(200);
        expect(added.json()).toMatchObject({ accountId: first, role: "member", status: "active" });
        expect(polar.charges(teamId).slice(1)).toMatchObject([{ reason: "subscription_update", paid: true }]);

        // An admin can't say yes to the owner's money; the owner's own add then answers the waiting request.
        expect((await add(admin, second)).json()).toMatchObject({ outcome: "seat_pending" });
        expect((await readSeats(teamId, owner)).pendingRequests).toMatchObject([{ accountId: second, status: "pending_approval" }]);
        expect(polar.charges(teamId)).toHaveLength(2);
        expect((await add(owner, second)).json()).toMatchObject({ accountId: second, status: "active" });
        expect(polar.charges(teamId)).toHaveLength(3);

        // A refused card adds nobody; the same press works once the card does.
        polar.state.cardRefused = true;
        const refused = await add(owner, third);
        expect({ status: refused.statusCode, body: refused.json() }).toEqual({ status: 402, body: { error: "payment_failed" } });
        expect(await db.teamMembership.count({ where: { teamId, accountId: third } })).toBe(0);
        polar.state.cardRefused = false;
        polar.state.unitChangesDown = true;
        // Polar didn't answer: the yes stands, and the owner's next add brings the stuck person along.
        const stuck = await add(owner, third);
        expect({ status: stuck.statusCode, body: stuck.json() }).toMatchObject({ status: 200, body: { outcome: "seat_pending" } });
        polar.state.unitChangesDown = false;
        const fourth = await createAccount();
        expect((await add(owner, fourth)).json()).toMatchObject({ outcome: "seat_pending" });
        await vi.waitFor(async () => expect(await db.teamMembership.count({
            where: { teamId, accountId: { in: [third, fourth] }, status: "active" } })).toBe(2), { timeout: 10_000 });
        expect(polar.charges(teamId)).toHaveLength(5);
        expect((await readSeats(teamId, owner)).pendingRequests).toEqual([]);
    });

    it.each([
        { surface: "agent", actionId: "teams.members.role.set", path: "/v1/teams/members/role/set", role: "guest", status: "active", change: { role: "member" } },
        { surface: "cli", actionId: "teams.members.reactivate", path: "/v1/teams/members/reactivate", role: "member", status: "suspended", change: {} },
    ] as const)("completes $actionId requested from $surface after one priced approval", async ({ surface, actionId, path, role, status, change }) => {
        const [owner, admin, accountId] = [await createAccount(), await createAccount(), await createAccount()];
        const teamId = await createTeam("Approve a Team seat", owner, []);
        await db.teamMembership.create({ data: { teamId, accountId: admin, role: "admin" } });
        const membership = await db.teamMembership.create({ data: { teamId, accountId, role, status } });
        await buy(teamId, owner);
        const input = { v: 1, teamId, membershipId: membership.id, ...change, approveSeat: true };
        const requested = await post(path, admin, input);
        expect(requested.statusCode, requested.body).toBe(200);
        expect(requested.json()).toMatchObject({ outcome: "seat_pending" });
        expect((await readSeats(teamId, owner)).pendingRequests).toMatchObject([{ accountId, status: "pending_approval" }]);

        const unpriced = await post(path, owner, input);
        expect(unpriced.statusCode, unpriced.body).toBe(409);
        expect(unpriced.json()).toMatchObject({ details: { reason: "seat_price_confirmation_required" } });
        expect(polar.charges(teamId)).toHaveLength(1);

        let stored: ApprovalRequestV2 | null = null;
        const executor = createActionExecutor({
            homeDomainAction: async request => {
                if (request.actionId === TEAM_SEATS_GET_ACTION_ID_V1) return readSeats(teamId, owner);
                const route = request.actionId === "teams.members.get" ? "/v1/teams/members/get" : path;
                expect([actionId, "teams.members.get"]).toContain(request.actionId);
                const response = await post(route, owner, request.input as object);
                if (response.statusCode < 400) return response.json();
                const { error, details } = response.json();
                return projectConfirmedHomeActionRefusal({ ok: false, errorCode: error, error, details }, response.statusCode);
            },
            approvalsCreate: async ({ request }) => {
                stored = ApprovalRequestV2Schema.parse(request);
                return { artifactId: "priced-seat" };
            },
            approvalsGet: async () => stored,
            isApprovalExecutionOriginCurrent: async ({ origin }) =>
                origin.accountId === owner && origin.serverIdentityId === "test-home",
            approvalsUpdate: async ({ request, expectedStatus }) => {
                if (!stored) throw new Error("Missing priced approval");
                const changed = decideApprovalRequestTransition(stored, request, { expectedStatus });
                if (!changed.ok) return changed;
                stored = ApprovalRequestV2Schema.parse(request);
                return { ok: true };
            },
        });
        const context = {
            actionCaller: { kind: "host" }, serverId: "test-home", serverIdentityId: "test-home", runtimeAccountId: owner,
        } as const;
        const pending = await executor.execute(actionId, input, {
            ...context, surface, authority: "account_automation", actionRequestId: `test-request:${actionId}`,
        });
        expect(pending).toMatchObject({ ok: true, result: { artifactId: "priced-seat" } });
        expect(stored).toMatchObject({
            summary: expect.stringContaining("$24 a month"), actionArgs: { ...input, purchaseShown: (await quoteApproval(teamId, owner)).purchaseShown },
        });
        expect(polar.charges(teamId)).toHaveLength(1);
        const decision = await executor.execute("approval.request.decide", { artifactId: "priced-seat", decision: "approve" }, {
            ...context, surface: "ui", authority: "present_user",
        });
        expect(decision, JSON.stringify(decision)).toMatchObject({
            ok: true, result: { status: "executed", execution: { ok: true } },
        });
        expect(await db.teamMembership.findUnique({ where: { id: membership.id } })).toMatchObject({ role: "member", status: "active" });
        expect((await readSeats(teamId, owner)).pendingRequests).toEqual([]);
        expect(polar.charges(teamId).slice(1)).toMatchObject([{ reason: "subscription_update", paid: true }]);
        expect((await post(path, owner, input)).json()).toMatchObject({ role: "member", status: "active" });
        expect(polar.charges(teamId)).toHaveLength(2);
    });

    it("charges an owner's invitation when it is accepted, without asking again, and lets an admin's wait", async () => {
        const [owner, admin] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Inviting Team", owner, []);
        await db.teamMembership.create({ data: { teamId, accountId: admin, role: "admin" } });
        const invite = async (actor: string, seat?: object) => {
            const purchaseShown = seat === undefined
                ? readTeamInvitationSeatPurchaseV1(TeamSeatsV1Schema.parse(await readSeats(teamId, owner))) : undefined;
            const response = await post("/v1/teams/invitations/create", actor, { v: 1, teamId, role: "member",
                historyAccess: "from_membership", recipientEmail: null, requestKey: randomUUID(), ...(seat ?? { approveSeat: true, purchaseShown }) });
            expect(response.statusCode, response.body).toBe(200);
            return response.json() as { invitation: { id: string }; joinUrl: string };
        };
        const accept = async (joinUrl: string) => {
            const accountId = await createAccount();
            const token = new URL(joinUrl).pathname.split("/").at(-1);
            const response = await post("/v1/team-invitations/accept", accountId, { v: 1, token });
            expect(response.json(), response.body).toMatchObject({ outcome: "seat_pending" });
            return accountId;
        };
        const joins = (accountId: string) => vi.waitFor(async () => expect(await db.teamMembership.count({
            where: { teamId, accountId, status: "active" } })).toBe(1), { timeout: 10_000 });
        const waits = async (accountId: string) => {
            await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
                .toMatchObject([{ accountId, status: "pending_approval" }]));
            expect((await post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, decision: "reject",
                requestId: (await readSeats(teamId, owner)).pendingRequests[0].id })).statusCode).toBe(200);
        };

        // Before the Team has a plan no price stands beside the button, so there is no yes to keep.
        const early = await invite(owner);
        await buy(teamId, owner);
        await waits(await accept(early.joinUrl));
        expect(polar.charges(teamId)).toHaveLength(1);

        // Nothing is charged for the invitation itself.
        const link = await invite(owner);
        expect(polar.charges(teamId)).toHaveLength(1);
        await joins(await accept(link.joinUrl));
        expect(polar.charges(teamId).slice(1)).toMatchObject([{ reason: "subscription_update", paid: true }]);

        // A fresh link can go to anybody: the owner's keeps their yes, an admin's waits.
        const renew = async (actor: string) => (await post("/v1/teams/invitations/reissue", actor, { v: 1, teamId,
            invitationId: (await invite(owner)).invitation.id, recipientEmail: null, requestKey: randomUUID() })).json().joinUrl;
        await waits(await accept(await renew(admin)));
        expect(polar.charges(teamId)).toHaveLength(2);
        await joins(await accept(await renew(owner)));
        expect(polar.charges(teamId)).toHaveLength(3);

        // An admin's invitation, or an owner's made without seeing the price, waits.
        await waits(await accept((await invite(admin)).joinUrl));
        await waits(await accept((await invite(owner, {})).joinUrl));
        await waits(await accept((await invite(owner, { approveSeat: true })).joinUrl));
        await waits(await accept((await invite(owner, { approveSeat: true, purchaseShown: "automatic" })).joinUrl));

        // An ending plan isn't renewed by somebody joining: the owner is asked.
        const late = await invite(owner);
        await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
        await vi.waitFor(() => expect(polar.live(teamId).cancelAtPeriodEnd).toBe(true), { timeout: 10_000 });
        const lateJoiner = await accept(late.joinUrl);
        await vi.waitFor(() => waits(lateJoiner), { timeout: 10_000 });
        expect(polar.charges(teamId)).toHaveLength(3);

        // A yes given on the plan that ended doesn't buy a seat of the next one.
        const earlier = await invite(owner);
        const reissuedBeforeSettlement = await invite(owner);
        const reissuedAfterSettlement = await invite(owner);
        const reissue = async (invitationId: string) => {
            const response = await post("/v1/teams/invitations/reissue", owner, { v: 1, teamId,
                invitationId, recipientEmail: null, requestKey: randomUUID() });
            expect(response.statusCode).toBe(200);
            return response.json().joinUrl as string;
        };
        polar.reachPeriodEnd(teamId);
        await deliver(teamId, "subscription.revoked");
        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode).toBe(200);
        const nextPlan = polar.pay(checkout.json().checkoutId);
        const beforeSettlement = await reissue(reissuedBeforeSettlement.invitation.id);
        await deliver(teamId, "subscription.created");
        const afterSettlement = await reissue(reissuedAfterSettlement.invitation.id);
        const { units } = nextPlan;
        await waits(await accept(earlier.joinUrl));
        await waits(await accept(afterSettlement));
        const chargesBeforeJoining = polar.charges(teamId).length;

        const joining = await accept(beforeSettlement);
        await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
            .toMatchObject([{ accountId: joining, status: "pending_approval" }]));
        const seats = await readSeats(teamId, owner);
        expect(polar.charges(teamId)).toHaveLength(chargesBeforeJoining);
        expect(nextPlan.units).toBe(units);
        expect((await approve(teamId, owner, seats.pendingRequests[0].id)).json()).toMatchObject({ status: "confirmed" });
        expect(nextPlan.units).toBe(units + 1);
        expect(polar.charges(teamId).slice(chargesBeforeJoining)).toMatchObject([{ reason: "subscription_update", paid: true }]);
    });

    it("lets a waiting request follow a corrected role", async () => {
        const [owner, admin] = [await createAccount(), await createAccount()];
        const teamId = await createTeam("Corrected Team", owner, []);
        await db.teamMembership.create({ data: { teamId, accountId: admin, role: "admin" } });
        await buy(teamId, owner);
        const add = async (accountId: string, role: string) =>
            await post("/v1/teams/members/add", admin, { v: 1, teamId, accountId, role, historyAccess: "from_membership" });
        const setRole = async (membershipId: string, role: string) =>
            await post("/v1/teams/members/role/set", admin, { v: 1, teamId, membershipId, role });
        const waiting = async () => (await readSeats(teamId, owner)).pendingRequests;

        // Someone new: member becomes admin, and an approval of the old role no longer counts.
        const joining = await createAccount();
        const asMember = (await add(joining, "member")).json().requestId;
        const corrected = await add(joining, "admin");
        expect(corrected.statusCode, corrected.body).toBe(200);
        expect(await waiting()).toMatchObject([{ id: corrected.json().requestId, requestedRole: "admin", status: "pending_approval" }]);
        expect((await approve(teamId, owner, asMember)).statusCode).toBe(404);
        // Billing is adding it already: the check of today decides.
        polar.state.unitChangesDown = true;
        await approve(teamId, owner, corrected.json().requestId);
        polar.state.unitChangesDown = false;
        for (const role of ["member", "guest"]) expect((await add(joining, role)).json()).toMatchObject({ error: "team_seat_request_conflict" });
        await approve(teamId, owner, corrected.json().requestId);
        expect(await db.teamMembership.findFirstOrThrow({ where: { teamId, accountId: joining } })).toMatchObject({ role: "admin" });
        expect(polar.charges(teamId)).toHaveLength(2);

        // Someone new, after all as a guest: they join and nothing waits or is charged.
        const visitor = await createAccount();
        await add(visitor, "member");
        expect((await add(visitor, "guest")).json()).toMatchObject({ accountId: visitor, role: "guest" });
        expect(await waiting()).toEqual([]);

        // A guest whose new role waits: corrected, then taken back.
        const guest = await db.teamMembership.findFirstOrThrow({ where: { teamId, accountId: visitor }, select: { id: true } });
        await setRole(guest.id, "member");
        await setRole(guest.id, "admin");
        expect(await waiting()).toMatchObject([{ accountId: visitor, requestedRole: "admin" }]);
        expect((await setRole(guest.id, "guest")).json()).toMatchObject({ role: "guest" });
        expect(await waiting()).toEqual([]);

        // A suspended person who waits to come back.
        const member = await db.teamMembership.create({
            data: { teamId, accountId: await createAccount(), role: "member", status: "suspended" }, select: { id: true, accountId: true } });
        await post("/v1/teams/members/reactivate", admin, { v: 1, teamId, membershipId: member.id });
        expect((await setRole(member.id, "admin")).json()).toMatchObject({ role: "admin", status: "suspended" });
        const [back] = await waiting();
        expect(back).toMatchObject({ accountId: member.accountId, requestedRole: "admin" });
        expect((await approve(teamId, owner, back.id)).json()).toMatchObject({ status: "confirmed" });
        expect(polar.charges(teamId)).toHaveLength(3);
    });

    it.each([
        { role: "guest", status: "active", cardRefused: false, path: "/v1/teams/members/role/set", change: { role: "member" } },
        { role: "guest", status: "active", cardRefused: true, path: "/v1/teams/members/role/set", change: { role: "member" } },
        { role: "member", status: "suspended", cardRefused: false, path: "/v1/teams/members/reactivate", change: {} },
        { role: "member", status: "suspended", cardRefused: true, path: "/v1/teams/members/reactivate", change: {} },
    ] as const)("returns a pending seat to the admin for $path when card refusal is $cardRefused", async ({ role, status, cardRefused, path, change }) => {
        const [owner, admin, accountId] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const teamId = await createTeam("Automatic seat for an administrator's change", owner, [admin]);
        await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: admin } }, data: { role: "admin" } });
        const membership = await db.teamMembership.create({ data: { teamId, accountId, role, status } });
        await buy(teamId, owner);
        const policy = await post("/v1/teams/policy/set", owner, { v: 1, teamId, autoApproveSeats: true });
        expect(policy.statusCode, policy.body).toBe(200);
        polar.state.cardRefused = cardRefused;

        const response = await post(path, admin, { v: 1, teamId, membershipId: membership.id, ...change });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ outcome: "seat_pending", requestId: expect.any(String) });
        const read = () => post("/v1/teams/members/get", admin, { v: 1, teamId, membershipId: membership.id });
        if (cardRefused) {
            await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
                .toMatchObject([{ accountId, status: "pending_approval" }]), { timeout: 10_000 });
            expect((await read()).json()).toMatchObject({ role, status });
            expect(polar.charges(teamId).map(charge => charge.reason)).toEqual(["subscription_create"]);
        } else {
            await vi.waitFor(async () => expect((await read()).json())
                .toMatchObject({ role: "member", status: "active" }), { timeout: 10_000 });
            expect((await readSeats(teamId, owner)).pendingRequests).toEqual([]);
            expect(polar.charges(teamId).map(charge => charge.reason)).toEqual(["subscription_create", "subscription_update"]);
        }
    });

    it.each([4, 5])("refuses another paid Team guest with %i guests and all guest places taken", async (activeGuests) => {
        const owner = await createAccount();
        const teamId = await createTeam("Paid Team at its guest limit", owner, []);
        await buy(teamId, owner);
        for (let index = 0; index < activeGuests; index++) {
            const added = await post("/v1/teams/members/add", owner, {
                v: 1, teamId, accountId: await createAccount(), role: "guest", historyAccess: "from_membership",
            });
            expect(added.statusCode, added.body).toBe(200);
        }
        const invite = () => post("/v1/teams/invitations/create", owner, {
            v: 1, teamId, role: "guest", historyAccess: "from_membership", recipientEmail: null, requestKey: randomUUID(),
        });
        if (activeGuests === 4) {
            const held = await invite();
            expect(held.statusCode, held.body).toBe(200);
        }

        const refused = await invite();
        expect(refused.json()).toMatchObject({ error: "team_seats_required", details: { current: 5, free: 5 } });
        expect((await readSeats(teamId, owner)).checkoutAvailable).toBe(false);
        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode, checkout.body).toBe(409);
        expect(polar.charges(teamId).map(charge => charge.reason)).toEqual(["subscription_create"]);
    });

    it("adds everyone let through after Polar failed once for the first of them", async () => {
        const owner = await createAccount();
        const teamId = await createTeam("Interrupted Team", owner, []);
        await buy(teamId, owner);
        await post("/v1/teams/policy/set", owner, { v: 1, teamId, autoApproveSeats: true });
        const people = [await createAccount(), await createAccount(), await createAccount()];
        const members = () => db.teamMembership.count({ where: { teamId, accountId: { in: people }, status: "active" } });
        /** Polar has heard the attempt when it is asked for the change, whatever it answers. */
        const failOnce = async (state: "unitChangesDown" | "unitAnswersLost", accountId: string) => {
            const attempts = polar.unitChangeAttempts();
            polar.state[state] = true;
            await requestSeat(teamId, owner, accountId);
            await vi.waitFor(() => expect(polar.unitChangeAttempts()).toBeGreaterThan(attempts), { timeout: 10_000 });
            await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
                .toMatchObject([{ accountId, status: "pending_confirmation" }]));
            polar.state[state] = false;
        };

        // The next person brings the first one along.
        await failOnce("unitChangesDown", people[0]!);
        await requestSeat(teamId, owner, people[1]!);
        await vi.waitFor(async () => expect(await members()).toBe(2), { timeout: 10_000 });
        expect(polar.live(teamId).units).toBe(3);
        expect(polar.charges(teamId)).toHaveLength(3);

        // Nobody else is added: the Team's own reconcile finishes a seat that is already paid.
        await failOnce("unitAnswersLost", people[2]!);
        await post("/v1/teams/policy/set", owner, { v: 1, teamId, autoApproveSeats: false });
        await deliver(teamId);
        await vi.waitFor(async () => expect(await members()).toBe(3), { timeout: 10_000 });
        expect(polar.live(teamId).units).toBe(4);
        expect(polar.charges(teamId)).toHaveLength(4);
        expect((await readSeats(teamId, owner)).pendingRequests).toEqual([]);
    });

    it.each(["receipt first", "receipt second"])("settles the named checkout with its subscription listed %s", async (order) => {
        const owner = await createAccount();
        const teamId = await createTeam("Two subscriptions", owner, []);
        const first = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        const second = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(first.statusCode, first.body).toBe(200);
        expect(second.statusCode, second.body).toBe(200);
        const { checkoutId } = second.json();
        const other = polar.pay(first.json().checkoutId);
        const named = polar.pay(checkoutId);
        // Distinct provider periods tell us which subscription the Team actually got.
        other.end -= DAY_MS;
        if (order === "receipt first") polar.reverseSubscriptionList();

        const result = await post("/v1/billing/refresh", owner, { teamId, checkoutId });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({ checkoutReceipt: { status: "settled" } });
        expect(await db.team.findUniqueOrThrow({ where: { id: teamId } }))
            .toMatchObject({ paidSeats: 1, planEndsAt: new Date(named.end) });
    });

    it("reports a fully refunded Team checkout while its plan stays active", async () => {
        const owner = await createAccount({}, `${randomUUID()}@example.test`);
        const teamId = await createTeam("Refunded Team checkout", owner, []);
        const checkout = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
        expect(checkout.statusCode, checkout.body).toBe(200);
        const { checkoutId } = checkout.json();
        const subscription = polar.pay(checkoutId);
        const check = () => post("/v1/billing/refresh", owner, { teamId, checkoutId });

        const paid = await check();
        expect(paid.statusCode, paid.body).toBe(200);
        expect(paid.json()).toEqual({ ok: true, checkoutReceipt: { status: "settled" } });
        expect(await readPlan(owner)).toMatchObject({ id: "pro", via: "team", overdue: false });

        polar.refundCheckout(checkoutId);
        // The Team still has the subscription and its newly read period must still reach the plan.
        polar.reachMidPeriod(teamId);
        const reads = { ...polar.teamReads };
        const refunded = await check();
        expect(refunded.statusCode, refunded.body).toBe(200);
        expect.soft(polar.teamReads).toEqual({ checkouts: reads.checkouts + 1, orders: reads.orders + 1,
            subscriptions: reads.subscriptions + 1 });
        expect.soft(refunded.json()).toEqual({ ok: true, checkoutReceipt: { status: "refused", reason: "checkout_failed" },
            checkoutRefunded: true });
        expect(await readPlan(owner)).toMatchObject({ id: "pro", via: "team", overdue: false });
        expect(await db.team.findUniqueOrThrow({ where: { id: teamId } }))
            .toMatchObject({ paidSeats: 1, planEndsAt: new Date(subscription.end) });
    });

    it.each(["lookup", "change"] as const)("reconciles an approved purchase when the provider %s failed", async outage => {
        const [owner, first, late] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const teamId = await createTeam("Provider outage during approval", owner, [first]);
        await buy(teamId, owner);
        const requestId = await requestSeat(teamId, owner, late);
        const yes = await quoteApproval(teamId, owner);
        expect(readTeamSeatPurchaseTermsV1(yes.purchaseShown)?.subscriptionId).toBe(polar.live(teamId).id);
        const unavailable = outage === "lookup" ? "teamListDown" : "unitChangesDown";

        polar.state[unavailable] = true;
        try {
            expect((await approve(teamId, owner, requestId, yes)).statusCode).toBe(502);
            expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } }))
                .toMatchObject({ status: "pending_confirmation", purchaseAgreed: outage === "change" });
            expect(polar.charges(teamId)).toHaveLength(1);
        } finally {
            polar.state[unavailable] = false;
        }
        await deliver(teamId);
        await vi.waitFor(async () => expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({
            status: outage === "lookup" ? "pending_approval" : "confirmed",
        }));
        await deliver(teamId);
        expect(polar.charges(teamId).filter(charge => charge.reason === "subscription_update"))
            .toHaveLength(outage === "lookup" ? 0 : 1);
    });

    it("clears a queued purchase when the owner's latest approval names no purchase", async () => {
        const [owner, first, late] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const teamId = await createTeam("A changed seat approval", owner, [first]);
        await buy(teamId, owner);
        const requestId = await requestSeat(teamId, owner, late);
        const paid = await quoteApproval(teamId, owner);
        expect(readTeamSeatPurchaseTermsV1(paid.purchaseShown)?.subscriptionId).toBe(polar.live(teamId).id);

        polar.state.unitChangesDown = true;
        try {
            expect((await approve(teamId, owner, requestId, paid)).statusCode).toBe(502);
            expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } }))
                .toMatchObject({ status: "pending_confirmation", purchaseAgreed: true });
        } finally {
            polar.state.unitChangesDown = false;
        }
        polar.state.teamListDown = true;
        try {
            expect((await approve(teamId, owner, requestId, {})).statusCode).toBe(502);
        } finally {
            polar.state.teamListDown = false;
        }
        await deliver(teamId);

        await vi.waitFor(async () => expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: requestId } }))
            .toMatchObject({ status: "pending_approval", purchaseAgreed: false }));
        expect(polar.charges(teamId)).toHaveLength(1);
    });

    it("asks for the price of a legacy pending confirmation before purchasing a seat", async () => {
        const [owner, first, late] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const teamId = await createTeam("Legacy pending confirmation", owner, [first]);
        await buy(teamId, owner);
        const request = await db.teamSeatRequest.create({ data: {
            teamId, accountId: late, requestedRole: "member", historyAccess: "from_membership", status: "pending_confirmation",
        } });

        await deliver(teamId);
        await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
            .toMatchObject([{ id: request.id, status: "pending_approval" }]));
        expect(polar.charges(teamId)).toHaveLength(1);
        expect(polar.live(teamId).units).toBe(2);

        expect((await approve(teamId, owner, request.id)).json()).toMatchObject({ status: "confirmed" });
        expect(polar.charges(teamId)).toHaveLength(2);
    });

    it.each(["together", "queued during outage"] as const)("fills one paid place without purchasing when approvals arrive %s", async mode => {
        const [owner, departed, first, second] = await Promise.all(Array.from({ length: 4 }, () => createAccount()));
        const teamId = await createTeam("One paid place for two people", owner, [departed]);
        await buy(teamId, owner);
        await removeMember(teamId, owner, departed, 1);
        const firstId = await requestSeat(teamId, owner, first);
        const secondId = await requestSeat(teamId, owner, second);
        const yes = await quoteApproval(teamId, owner);
        expect(yes.purchaseShown).toBeUndefined();

        if (mode === "together") {
            await Promise.all([approve(teamId, owner, firstId, yes), approve(teamId, owner, secondId, yes)]);
        } else {
            polar.state.teamListDown = true;
            expect((await approve(teamId, owner, firstId, yes)).statusCode).toBe(502);
            expect((await approve(teamId, owner, secondId, yes)).json()).toMatchObject({ status: "pending_confirmation" });
            polar.state.teamListDown = false;
            await deliver(teamId);
        }

        await vi.waitFor(async () => {
            const rows = await db.teamSeatRequest.findMany({ where: { id: { in: [firstId, secondId] } } });
            expect(rows.map(row => row.status).sort()).toEqual(["confirmed", "pending_approval"]);
            expect(rows.every(row => !row.purchaseAgreed)).toBe(true);
        }, { timeout: 10_000 });
        expect(polar.charges(teamId)).toHaveLength(1);
        expect(polar.live(teamId).units).toBe(2);
    });

    describe("seat requests and removals that overlap", () => {
        const startTeam = async (memberCount: number) => {
            const owner = await createAccount();
            const members = await Promise.all(Array.from({ length: memberCount - 1 }, () => createAccount()));
            const teamId = await createTeam("Overlap Team", owner, members);
            await buy(teamId, owner);
            return { owner, members, teamId };
        };
        /** Two approved seats Polar has not heard of yet; the second yes tries the first one again before its own turn. */
        const approveBothDuringOutage = async (teamId: string, owner: string, firstId: string, secondId: string) => {
            polar.state.unitChangesDown = true;
            expect((await approve(teamId, owner, firstId)).statusCode).toBe(502);
            const attempts = polar.unitChangeAttempts();
            expect((await approve(teamId, owner, secondId)).json()).toMatchObject({ status: "pending_confirmation" });
            await vi.waitFor(() => expect(polar.unitChangeAttempts()).toBeGreaterThan(attempts), { timeout: 10_000 });
            polar.state.unitChangesDown = false;
        };
        const isMember = async (teamId: string, accountId: string) =>
            await db.teamMembership.count({ where: { teamId, accountId, status: "active" } }) === 1;

        it("admits the next approved person after erasing an invited Account with no membership", async () => {
            const { owner, teamId } = await startTeam(1);
            const first = await createAccount();
            const invitation = await post("/v1/teams/invitations/create", owner, { v: 1, teamId, role: "member",
                historyAccess: "from_membership", recipientEmail: null, requestKey: randomUUID() });
            expect(invitation.statusCode, invitation.body).toBe(200);
            const token = new URL(invitation.json().joinUrl).pathname.split("/").at(-1);
            const joined = await post("/v1/team-invitations/accept", first, { v: 1, token });
            expect(joined.json(), joined.body).toMatchObject({ outcome: "seat_pending" });
            const following = await createAccount();
            const nextId = await requestSeat(teamId, owner, following);
            await approveBothDuringOutage(teamId, owner, joined.json().requestId, nextId);
            expect(await isMember(teamId, first)).toBe(false);
            expect(await isMember(teamId, following)).toBe(false);

            expect(await deleteAccountForErasure({ accountId: first })).toMatchObject({ status: "deleted" });
            expect(await db.teamSeatRequest.findUnique({ where: { id: joined.json().requestId } })).toBeNull();
            await vi.waitFor(async () => expect(await isMember(teamId, following)).toBe(true));
            expect(polar.charges(teamId)).toHaveLength(2);
        });

        it("lowers the next bill after a removal while a seat Polar never received still waits", async () => {
            const { owner, members, teamId } = await startTeam(3);
            const joining = await createAccount();
            const requestId = await requestSeat(teamId, owner, joining);
            polar.state.unitChangesDown = true;
            expect((await approve(teamId, owner, requestId)).statusCode).toBe(502);
            polar.state.unitChangesDown = false;

            const leaving = await db.teamMembership.findFirstOrThrow({ where: { teamId, accountId: members[0]! }, select: { id: true } });
            let lowered: number | null = null;
            polar.interleaveNextUnitChange(async () => { lowered = polar.live(teamId).pendingUnits; });
            await post("/v1/teams/members/remove", owner, { v: 1, teamId, membershipId: leaving.id });

            // The bill is lowered, then the waiting person gets the seat that is still paid for.
            await vi.waitFor(async () => expect(await isMember(teamId, joining)).toBe(true), { timeout: 10_000 });
            expect(lowered).toBe(2);
            expect(polar.live(teamId)).toMatchObject({ units: 3, pendingUnits: null });
            expect(polar.charges(teamId)).toHaveLength(1);
        });

        it("keeps an approved seat covered when an older reduction reaches Polar last", async () => {
            const { owner, members, teamId } = await startTeam(3);
            // Start the signed refresh with one vacant place from a previous removal.
            await db.teamMembership.delete({ where: { teamId_accountId: { teamId, accountId: members[0]! } } });
            const joining = await createAccount();
            const requestId = await requestSeat(teamId, owner, joining);
            polar.interleaveBeforeNextReduction(async () => {
                const approved = await approve(teamId, owner, requestId);
                expect(approved.statusCode, approved.body).toBe(200);
                expect(approved.json()).toMatchObject({ status: "confirmed" });
                expect(polar.live(teamId)).toMatchObject({ units: 3, pendingUnits: null });
            });

            await deliver(teamId);
            expect(await isMember(teamId, joining)).toBe(true);
            expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 3, activeMemberCount: 3 });
            polar.reachPeriodEnd(teamId);
            expect(polar.live(teamId).units).toBe(3);
            expect(polar.charges(teamId).at(-1)).toEqual({ reason: "subscription_cycle", amount: 3 * SEAT_CENTS, paid: true });
        });

        it("keeps a seat Polar added although its answer was lost, and charges it once", async () => {
            const { owner, teamId } = await startTeam(3);
            const joining = await createAccount();
            const requestId = await requestSeat(teamId, owner, joining);
            polar.state.unitAnswersLost = true;
            expect((await approve(teamId, owner, requestId)).statusCode).toBe(502);
            polar.state.unitAnswersLost = false;
            await deliver(teamId);
            expect(polar.live(teamId)).toMatchObject({ units: 4, pendingUnits: null });

            const retried = await approve(teamId, owner, requestId);
            expect(retried.statusCode, retried.body).toBe(200);
            expect(retried.json()).toMatchObject({ status: "confirmed" });
            expect(await isMember(teamId, joining)).toBe(true);
            expect(polar.charges(teamId)).toHaveLength(2);
        });

        it("admits only one of two overlapping approvals for the last available seat", async () => {
            const { owner, teamId } = await startTeam(3);
            env.HAPPIER_TEAMS__MAX_MEMBERS = "4";
            vi.stubEnv("HAPPIER_TEAMS__MAX_MEMBERS", "4");
            const [first, second] = [await createAccount(), await createAccount()];
            const firstId = await requestSeat(teamId, owner, first);
            const secondId = await requestSeat(teamId, owner, second);
            const providerAccepted = Promise.withResolvers<void>();
            const answer = Promise.withResolvers<void>();
            polar.interleaveNextUnitChange(async () => {
                providerAccepted.resolve();
                await answer.promise;
            });

            const leading = approve(teamId, owner, firstId);
            try {
                await Promise.race([providerAccepted.promise, leading.then(response => {
                    throw new Error(`First approval finished before the provider accepted it: ${response.body}`);
                })]);
                const following = await approve(teamId, owner, secondId);
                expect(following.statusCode, following.body).toBe(200);
                expect(following.json()).toMatchObject({ status: "pending_confirmation" });
            } finally {
                answer.resolve();
                await leading;
            }
            const confirmed = await leading;
            expect(confirmed.statusCode, confirmed.body).toBe(200);
            expect(confirmed.json()).toMatchObject({ status: "confirmed" });
            await vi.waitFor(async () => expect(await readSeats(teamId, owner)).toMatchObject({
                paidSeats: 4, pendingRequests: [{ id: secondId, status: "pending_approval" }],
            }));
            expect(await isMember(teamId, first)).toBe(true);
            expect(await isMember(teamId, second)).toBe(false);
            expect(polar.live(teamId)).toMatchObject({ units: 4, pendingUnits: null });
            expect(polar.charges(teamId).slice(1)).toEqual([
                expect.objectContaining({ reason: "subscription_update", paid: true }),
            ]);
        });

        it.each([
            { first: "older", ending: false }, { first: "newer", ending: false }, { first: "newer", ending: true },
        ])("adds both people when two approvals overlap, $first first (ending: $ending)", async ({ first, ending }) => {
            const { owner, teamId } = await startTeam(3);
            if (ending) await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            const joining = [await createAccount(), await createAccount()];
            const older = await requestSeat(teamId, owner, joining[0]!);
            const newer = await requestSeat(teamId, owner, joining[1]!);
            const [leading, following] = first === "older" ? [older, newer] : [newer, older];
            const shown = await quoteApproval(teamId, owner);
            expect(readTeamSeatPurchaseTermsV1(shown.purchaseShown)?.subscriptionId).toBe(polar.live(teamId).id);
            polar.interleaveNextUnitChange(async () => { await approve(teamId, owner, following, shown); });

            await approve(teamId, owner, leading, shown);

            await vi.waitFor(async () => {
                for (const accountId of joining) expect(await isMember(teamId, accountId)).toBe(true);
                expect(polar.live(teamId).units).toBe(5);
                expect(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 5, pendingRequests: [] });
            }, { timeout: 10_000 });
            // Each seat is charged when it starts, and nothing is left for the next bill.
            const added = polar.charges(teamId).slice(1);
            expect(added).toHaveLength(2);
            for (const charge of added) {
                expect(charge).toMatchObject({ reason: "subscription_update", paid: true });
                expect(Math.abs(charge.amount - SEAT_CENTS)).toBeLessThanOrEqual(1);
            }
            expect(polar.owedOnNextBill(teamId)).toBe(0);
            expect(polar.live(teamId).cancelAtPeriodEnd).toBe(false);
            expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ planCancellationScheduled: false });
        });

        it.each([{ outcome: "declined" }, { outcome: "refused by the card" }])("continues an approved seat once the one before it is $outcome", async ({ outcome }) => {
            const { owner, teamId } = await startTeam(3);
            const [blocked, waiting] = [await createAccount(), await createAccount()];
            const blockedId = await requestSeat(teamId, owner, blocked);
            const waitingId = await requestSeat(teamId, owner, waiting);
            await approveBothDuringOutage(teamId, owner, blockedId, waitingId);

            if (outcome === "declined") {
                await post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, requestId: blockedId, decision: "reject" });
                await vi.waitFor(async () => expect(await isMember(teamId, waiting)).toBe(true), { timeout: 10_000 });
                expect(polar.live(teamId).units).toBe(4);
            } else {
                // The same card pays for both, so both come back to the owner instead of one staying half added.
                polar.state.cardRefused = true;
                expect((await approve(teamId, owner, blockedId)).statusCode).toBe(402);
                await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests).toMatchObject([
                    { id: blockedId, status: "pending_approval" }, { id: waitingId, status: "pending_approval" },
                ]), { timeout: 10_000 });
            }
        });

        it("asks the owner again before a waiting seat renews a Team that is set to end", async () => {
            const { owner, teamId } = await startTeam(3);
            const declinedId = await requestSeat(teamId, owner, await createAccount());
            const waiting = await createAccount();
            const waitingId = await requestSeat(teamId, owner, waiting);
            await approveBothDuringOutage(teamId, owner, declinedId, waitingId);
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });

            await post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, requestId: declinedId, decision: "reject" });

            await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
                .toMatchObject([{ id: waitingId, status: "pending_approval" }]), { timeout: 10_000 });
            expect(polar.live(teamId)).toMatchObject({ units: 3, cancelAtPeriodEnd: true });
            expect(polar.charges(teamId)).toHaveLength(1);

            // The owner's own yes buys the seat and keeps the plan.
            expect((await approve(teamId, owner, waitingId)).json()).toMatchObject({ status: "confirmed" });
            expect(polar.live(teamId)).toMatchObject({ units: 4, cancelAtPeriodEnd: false });
        });

        it.each([{ answer: "unitAnswersLost" }, { answer: "unitAnswersCutOff" }] as const)("keeps a charged seat and its plan when Polar's answer is lost on a Team that is set to end ($answer)", async ({ answer }) => {
            const { owner, teamId } = await startTeam(3);
            const joining = await createAccount();
            const requestId = await requestSeat(teamId, owner, joining);
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            polar.state[answer] = true;
            expect((await approve(teamId, owner, requestId)).statusCode).toBe(502);
            polar.state[answer] = false;
            expect(polar.live(teamId)).toMatchObject({ units: 4, cancelAtPeriodEnd: false });

            expect((await approve(teamId, owner, requestId)).json()).toMatchObject({ status: "confirmed" });
            expect(polar.charges(teamId)).toHaveLength(2);
            expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ paidSeats: 4, planCancellationScheduled: false });
        });

        it("continues the next approved seat when the person before it leaves the Team", async () => {
            const { owner, teamId } = await startTeam(3);
            const [guest, waiting] = [await createAccount(), await createAccount()];
            const membership = await db.teamMembership.create({ data: { teamId, accountId: guest, role: "guest" } });
            const promoted = await post("/v1/teams/members/role/set", owner, { v: 1, teamId, membershipId: membership.id, role: "member" });
            expect(promoted.statusCode, promoted.body).toBe(200);
            const waitingId = await requestSeat(teamId, owner, waiting);
            await approveBothDuringOutage(teamId, owner, promoted.json().requestId, waitingId);

            const removed = await post("/v1/teams/members/remove", owner, { v: 1, teamId, membershipId: membership.id });
            expect(removed.statusCode, removed.body).toBe(200);

            await vi.waitFor(async () => expect(await isMember(teamId, waiting)).toBe(true), { timeout: 10_000 });
            expect(polar.live(teamId).units).toBe(4);
        });

        it("does not let an old approval answer a later request of the same person", async () => {
            const { owner, teamId } = await startTeam(3);
            const joining = await createAccount();
            const declinedId = await requestSeat(teamId, owner, joining);
            await post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, requestId: declinedId, decision: "reject" });
            const asAdmin = await post("/v1/teams/members/add", owner, { v: 1, teamId, accountId: joining, role: "admin", historyAccess: "all_existing" });
            expect(asAdmin.statusCode, asAdmin.body).toBe(200);
            const adminRequestId = asAdmin.json().requestId;

            const stale = await approve(teamId, owner, declinedId);
            expect(stale.statusCode, stale.body).toBe(404);
            expect(await isMember(teamId, joining)).toBe(false);

            expect((await approve(teamId, owner, adminRequestId)).json()).toMatchObject({ status: "confirmed" });
            // The same approval sent twice still reports the seat it added.
            expect((await approve(teamId, owner, adminRequestId)).json()).toMatchObject({ status: "confirmed" });
            expect(polar.charges(teamId)).toHaveLength(2);
        });

        it.each([{ when: "before" }, { when: "during" }])("charges nobody for a seat the Home's member limit no longer allows, filled $when the charge", async ({ when }) => {
            const { owner, teamId } = await startTeam(2);
            env.HAPPIER_TEAMS__MAX_MEMBERS = "3";
            vi.stubEnv("HAPPIER_TEAMS__MAX_MEMBERS", "3");
            const [joining, guest] = [await createAccount(), await createAccount()];
            const requestId = await requestSeat(teamId, owner, joining);
            const fillLastPlace = async () => {
                const added = await post("/v1/teams/members/add", owner, { v: 1, teamId, accountId: guest, role: "guest", historyAccess: "from_membership" });
                expect(added.statusCode, added.body).toBe(200);
            };
            if (when === "before") await fillLastPlace();
            else polar.interleaveNextUnitChange(fillLastPlace);

            const refused = await approve(teamId, owner, requestId);

            // The owner reads why, and decides again when there is a place.
            expect.soft({ status: refused.statusCode, body: refused.json() }).toEqual({ status: 409, body: { error: "team_member_limit_reached" } });
            expect(await isMember(teamId, joining)).toBe(false);
            await deliver(teamId);
            expect.soft(await readSeats(teamId, owner)).toMatchObject({ paidSeats: 2, pendingRequests: [{ id: requestId, status: "pending_approval" }] });
            // What was charged in between comes back on the next bill.
            await vi.waitFor(() => expect(polar.live(teamId)).toMatchObject({ units: 2, pendingUnits: null }), { timeout: 10_000 });
            const charged = polar.charges(teamId).slice(1).reduce((sum, charge) => sum + charge.amount, 0);
            expect(charged > 0).toBe(when === "during");
            expect(Math.abs(charged + polar.owedOnNextBill(teamId))).toBeLessThanOrEqual(1);

            vi.stubEnv("HAPPIER_TEAMS__MAX_MEMBERS", "4");
            env.HAPPIER_TEAMS__MAX_MEMBERS = "4";
            expect((await approve(teamId, owner, requestId)).json()).toMatchObject({ status: "confirmed" });
            expect(await isMember(teamId, joining)).toBe(true);
        });

        it("lets a Team that was set to end still end when the person got no place after the charge", async () => {
            const { owner, teamId } = await startTeam(2);
            env.HAPPIER_TEAMS__MAX_MEMBERS = "3";
            vi.stubEnv("HAPPIER_TEAMS__MAX_MEMBERS", "3");
            const [joining, guest] = [await createAccount(), await createAccount()];
            const requestId = await requestSeat(teamId, owner, joining);
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            polar.interleaveNextUnitChange(async () => {
                await post("/v1/teams/members/add", owner, { v: 1, teamId, accountId: guest, role: "guest", historyAccess: "from_membership" });
            });
            const errors = vi.spyOn(logger, "error");
            onTestFinished(() => errors.mockRestore());

            expect((await approve(teamId, owner, requestId)).json()).toEqual({ error: "team_member_limit_reached" });
            await vi.waitFor(() => expect(polar.live(teamId)).toMatchObject({ units: 2, cancelAtPeriodEnd: true }), { timeout: 10_000 });
            await deliver(teamId);
            expect(await readSeats(teamId, owner)).toMatchObject({
                pendingRequests: [{ id: requestId, status: "pending_approval" }], billingActions: { cancellationScheduled: true, cancellationPending: false },
            });
            expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ paidSeats: 2, planCancellationScheduled: true });
            const charged = polar.charges(teamId).slice(1).reduce((sum, charge) => sum + charge.amount, 0);
            expect(charged).toBeGreaterThan(0);
            expect(Math.abs(charged + polar.owedOnNextBill(teamId))).toBeLessThanOrEqual(1);
            // No later bill uses that credit, so the operator has to learn what to refund.
            const logged = errors.mock.calls.map(([fields]) => fields as { teamId?: string; creditMinor?: number }).filter(fields => fields.creditMinor !== undefined);
            expect(logged).toEqual([expect.objectContaining({ teamId, subscriptionId: polar.live(teamId).id, currency: "usd" })]);
            expect(Math.abs(logged[0]!.creditMinor! - charged)).toBeLessThanOrEqual(1);
        });

        it("still says that a Team ends, and when, while Polar cannot be read", async () => {
            const { owner, teamId } = await startTeam(2);
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            await deliver(teamId);
            const { billingActions } = await readSeats(teamId, owner);
            expect(billingActions).toMatchObject({ cancellationScheduled: true, cancellationAvailable: false, periodEndsAt: expect.any(String) });
            polar.state.teamListDown = true;
            expect((await readSeats(teamId, owner)).billingActions).toEqual({
                ...billingActions, cancellationAvailable: true,
            });
            polar.state.teamListDown = false;
            expect((await readSeats(teamId, owner)).billingActions).toEqual(billingActions);
        });

        it("lets a Team that was set to end still end when the owner declines during the charge", async () => {
            const { owner, teamId } = await startTeam(2);
            const requestId = await requestSeat(teamId, owner, await createAccount());
            await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            polar.interleaveNextUnitChange(async () => {
                await post("/v1/teams/seats/requests/decide", owner, { v: 1, teamId, requestId, decision: "reject" });
            });
            await approve(teamId, owner, requestId);
            await vi.waitFor(() => expect(polar.live(teamId)).toMatchObject({ units: 2, cancelAtPeriodEnd: true }), { timeout: 10_000 });
            expect(await readSeats(teamId, owner)).toMatchObject({ pendingRequests: [] });
        });

        it.each([{ when: "before" }, { when: "during" }])("holds no paid seat for a guest suspended $when the charge", async ({ when }) => {
            const { owner, teamId } = await startTeam(2);
            const guest = await createAccount();
            const added = await post("/v1/teams/members/add", owner, { v: 1, teamId, accountId: guest, role: "guest", historyAccess: "from_membership" });
            expect(added.statusCode, added.body).toBe(200);
            const request = await db.teamSeatRequest.create({ data: { teamId, accountId: guest, requestedRole: "member",
                historyAccess: "from_membership", status: "pending_approval" }, select: { id: true } });
            const setStatus = async (status: "active" | "suspended") => {
                await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: guest } }, data: { status } });
            };
            if (when === "before") await setStatus("suspended");
            else polar.interleaveNextUnitChange(() => setStatus("suspended"));

            const refused = await approve(teamId, owner, request.id);
            expect.soft({ status: refused.statusCode, body: refused.json() }).toEqual({ status: 409, body: { error: "team_seat_admission_unavailable" } });
            expect.soft(await readSeats(teamId, owner)).toMatchObject({ pendingRequests: [{ id: request.id, status: "pending_approval" }] });
            await vi.waitFor(() => expect(polar.live(teamId).units).toBe(2), { timeout: 10_000 });
            expect(polar.charges(teamId)).toHaveLength(when === "during" ? 2 : 1);

            await setStatus("active");
            expect((await approve(teamId, owner, request.id)).json()).toMatchObject({ status: "confirmed" });
        });

        it("lowers the next bill without reading any of the Team's 250 past orders", async () => {
            const { owner, members, teamId } = await startTeam(2);
            polar.seedOrderHistory(teamId, 249);
            const reads = { ...polar.teamReads };
            const patches = polar.unitChangeAttempts();
            await removeMember(teamId, owner, members[0], 1);

            expect(polar.teamReads.orders - reads.orders).toBe(0);
            expect(polar.teamReads.subscriptions - reads.subscriptions).toBe(1);
            expect(polar.unitChangeAttempts() - patches).toBe(1);
            expect(polar.live(teamId).units).toBe(2);
        });

        it("tells the other owner about the next bill after a failed reduction and reconciliation", async () => {
            const { owner, members, teamId } = await startTeam(3);
            const otherOwner = members[1]!;
            await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: otherOwner } }, data: { role: "owner" } });
            const membership = await db.teamMembership.findFirstOrThrow({
                where: { teamId, accountId: members[0]! }, select: { id: true },
            });
            polar.state.unitChangesDown = true;
            const attempts = polar.unitChangeAttempts();
            const removed = await post("/v1/teams/members/remove", owner, { v: 1, teamId, membershipId: membership.id });
            expect(removed.statusCode, removed.body).toBe(200);
            await vi.waitFor(() => expect(polar.unitChangeAttempts()).toBeGreaterThan(attempts));
            expect(polar.live(teamId)).toMatchObject({ units: 3, pendingUnits: null });
            expect(await readSeats(teamId, otherOwner)).toMatchObject({ activeMemberCount: 2, nextBillSeatCount: 3 });
            const beforeRecovery = await readTeamChangeCursor(otherOwner);

            polar.state.unitChangesDown = false;
            await deliver(teamId);
            expect(polar.live(teamId)).toMatchObject({ units: 3, pendingUnits: 2 });
            expect(await readSeats(teamId, otherOwner)).toMatchObject({ activeMemberCount: 2, nextBillSeatCount: 2 });
            const afterRecovery = await readTeamChangeCursor(otherOwner);
            expect(afterRecovery).toBeGreaterThan(beforeRecovery);

            await deliver(teamId);
            expect(await readTeamChangeCursor(otherOwner)).toBe(afterRecovery);
        });

        it("lowers the next bill although Polar's order list fails, and records the payment later", async () => {
            const { owner, members, teamId } = await startTeam(3);
            polar.state.ordersDown = true;
            await removeMember(teamId, owner, members[0]!, 2);
            polar.reachPeriodEnd(teamId);
            const recorded = () => db.billingRevenueEntry.count({ where: { accountId: owner } });
            const before = await recorded();
            await deliver(teamId, "order.paid", 502);
            expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ paidSeats: 2 });
            polar.state.ordersDown = false;
            await deliver(teamId, "order.paid");
            expect(await recorded()).toBe(before + 1);
        });

        it("grants nothing for a checkout whose order can't be read", async () => {
            const owner = await createAccount();
            const teamId = await createTeam("Unproven Team", owner, []);
            const { checkoutId } = (await post(`/v1/teams/${teamId}/billing/checkout`, owner)).json();
            polar.pay(checkoutId);
            polar.state.ordersDown = true;
            expect((await post("/v1/billing/refresh", owner, { teamId, checkoutId })).statusCode).toBe(502);
            expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({ paidSeats: 0 });
        });
    });
    describe("Concurrent Team checkouts", () => {
        const open = async (teamId: string, owner: string): Promise<string> => {
            const response = await post(`/v1/teams/${teamId}/billing/checkout`, owner);
            expect(response.statusCode, response.body).toBe(200);
            return response.json().checkoutId;
        };
        const settle = async (teamId: string, owner: string, checkoutId: string) => {
            const response = await post("/v1/billing/refresh", owner, { teamId, checkoutId });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ checkoutReceipt: { status: "settled" } });
        };

        it.each(["receipt", "delivery"] as const)("keeps the approved increase on one subscription when %s comes first", async first => {
            const [owner, joining] = await Promise.all([createAccount(), createAccount()]);
            const teamId = await createTeam("Two paid checkouts", owner, []);
            const originalCheckout = await open(teamId, owner);
            const otherCheckout = await open(teamId, owner);
            const original = polar.pay(originalCheckout);
            const other = polar.pay(otherCheckout);
            other.end -= DAY_MS;
            await settle(teamId, owner, originalCheckout);
            const request = await requestSeat(teamId, owner, joining);
            const approvedQuote = await quoteApproval(teamId, owner);
            expect(readTeamSeatPurchaseTermsV1(approvedQuote.purchaseShown)?.subscriptionId).toBe(original.id);
            expect((await approve(teamId, owner, request, approvedQuote)).json()).toMatchObject({ status: "confirmed" });
            expect([original.units, other.units]).toEqual([2, 1]);

            polar.reverseSubscriptionList();
            const checkQuote = async () => {
                const seats = TeamSeatsV1Schema.parse(await readSeats(teamId, owner));
                expect.soft(readTeamSeatPurchaseTermsV1(seats.nextSeatPurchase)?.subscriptionId).toBe(original.id);
                expect.soft(seats.nextBillSeatCount).toBeUndefined();
                expect.soft(seats.billingActions?.periodEndsAt).toBe(new Date(original.end).toISOString());
            };
            await checkQuote();
            const attempts = polar.unitChangeAttempts();
            const reads = { ...polar.teamReads };
            if (first === "receipt") {
                await settle(teamId, owner, otherCheckout);
                await deliver(teamId);
            } else {
                await deliver(teamId);
                await settle(teamId, owner, otherCheckout);
            }
            const refresh = await post("/v1/billing/refresh", owner, { teamId });
            expect(refresh.statusCode, refresh.body).toBe(200);
            expect.soft(polar.unitChangeAttempts() - attempts).toBe(0);
            expect.soft(polar.teamReads.subscriptions - reads.subscriptions).toBe(3);
            expect.soft(polar.teamReads.orders - reads.orders).toBe(3);
            expect.soft([original.units, other.units, polar.owedOnNextBill(teamId)]).toEqual([2, 1, 0]);
            expect.soft(polar.charges(teamId).map(charge => charge.reason)).toEqual([
                "subscription_create", "subscription_create", "subscription_update",
            ]);
            expect.soft(await readPlan(joining)).toMatchObject({ via: "team" });
            await checkQuote();
            polar.reverseSubscriptionList();
            await checkQuote();

            original.status = "canceled";
            original.endedAt = Date.now();
            await settle(teamId, owner, otherCheckout);
            const remaining = TeamSeatsV1Schema.parse(await readSeats(teamId, owner));
            expect(remaining.nextBillSeatCount).toBe(1);
            expect(remaining.billingActions?.periodEndsAt).toBe(new Date(other.end).toISOString());
            expect(readTeamSeatPurchaseTermsV1(remaining.nextSeatPurchase)?.subscriptionId).toBe(other.id);
        });

        it("settles an ended Team checkout without changing the replacement subscription", async () => {
            const [owner, member] = await Promise.all([createAccount(), createAccount()]);
            const teamId = await createTeam("Historical checkout receipt", owner, [member]);
            const originalCheckout = await open(teamId, owner);
            const replacementCheckout = await open(teamId, owner);
            const unlistedCheckout = await open(teamId, owner);
            const original = polar.pay(originalCheckout);
            await settle(teamId, owner, originalCheckout);
            original.status = "canceled";
            original.endedAt = Date.now();
            const replacement = polar.pay(replacementCheckout);
            replacement.end += DAY_MS;
            await settle(teamId, owner, replacementCheckout);
            const unlisted = polar.pay(unlistedCheckout);
            unlisted.status = "incomplete";
            const check = (checkoutId: string) => post("/v1/billing/refresh", owner, { teamId, checkoutId });

            polar.state.unlistedSubscriptionId = unlisted.id;
            expect((await check(unlistedCheckout)).json()).toEqual({ ok: true, checkoutReceipt: { status: "pending" } });
            polar.state.unlistedSubscriptionId = null;
            expect((await check(unlistedCheckout)).json()).toEqual({ ok: true, checkoutReceipt: { status: "pending" } });

            const seatsBefore = await readSeats(teamId, owner);
            const attempts = polar.unitChangeAttempts();
            const historical = await check(originalCheckout);
            expect(historical.statusCode, historical.body).toBe(200);
            expect.soft(historical.json()).toEqual({ ok: true, checkoutReceipt: { status: "settled" } });
            await deliver(teamId, "subscription.revoked");
            expect.soft((await check(originalCheckout)).json()).toEqual({ ok: true, checkoutReceipt: { status: "settled" } });

            polar.refundCheckout(originalCheckout);
            expect((await check(originalCheckout)).json()).toEqual({
                ok: true, checkoutReceipt: { status: "refused", reason: "checkout_failed" }, checkoutRefunded: true,
            });
            expect(polar.unitChangeAttempts()).toBe(attempts);
            expect(replacement).toMatchObject({ units: 2, pendingUnits: null });
            expect(await readSeats(teamId, owner)).toEqual(seatsBefore);
            expect(await db.team.findUniqueOrThrow({ where: { id: teamId } })).toMatchObject({
                paidSeats: 2, planSubscriptionId: replacement.id, planEndsAt: new Date(replacement.end),
            });
            expect(await readPlan(member)).toMatchObject({ via: "team" });
        });

        it("reduces the selected subscription and cancels both obligations", async () => {
            const [owner, joining, keeping] = await Promise.all([createAccount(), createAccount(), createAccount()]);
            const teamId = await createTeam("Two subscriptions with a removal", owner, []);
            const originalCheckout = await open(teamId, owner);
            const otherCheckout = await open(teamId, owner);
            const original = polar.pay(originalCheckout);
            const other = polar.pay(otherCheckout);
            await settle(teamId, owner, originalCheckout);
            await addMember(teamId, owner, joining);

            polar.reverseSubscriptionList();
            const membership = await db.teamMembership.findUniqueOrThrow({
                where: { teamId_accountId: { teamId, accountId: joining } }, select: { id: true },
            });
            const removed = await post("/v1/teams/members/remove", owner, { v: 1, teamId, membershipId: membership.id });
            expect(removed.statusCode, removed.body).toBe(200);
            await vi.waitFor(() => expect(original.pendingUnits).toBe(1));
            expect(other.pendingUnits).toBeNull();

            const cancelled = await post("/v1/teams/billing/cancel", owner, { v: 1, teamId });
            expect(cancelled.json(), cancelled.body).toMatchObject({ status: "scheduled" });
            expect([original.cancelAtPeriodEnd, other.cancelAtPeriodEnd]).toEqual([true, true]);

            await addMember(teamId, owner, joining);
            expect([original.cancelAtPeriodEnd, other.cancelAtPeriodEnd]).toEqual([true, true]);
            const request = await requestSeat(teamId, owner, keeping);
            const quote = await quoteApproval(teamId, owner);
            expect(quote.renewalShown).toBe(true);
            expect(readTeamSeatPurchaseTermsV1(quote.purchaseShown)?.subscriptionId).toBe(original.id);
            expect((await approve(teamId, owner, request, quote)).json()).toMatchObject({ status: "confirmed" });
            expect([original.cancelAtPeriodEnd, other.cancelAtPeriodEnd]).toEqual([false, true]);
            expect([original.units, other.units]).toEqual([3, 1]);
        });

        it.each([
            { optInAfterAdmission: false },
            { optInAfterAdmission: true },
        ])("returns an automatic approval to review after the Team changes checkout (opted in: $optInAfterAdmission)", async ({ optInAfterAdmission }) => {
            const [owner, joining] = await Promise.all([createAccount(), createAccount()]);
            const teamId = await createTeam("Replacement after auto", owner, []);
            const originalCheckout = await open(teamId, owner);
            const otherCheckout = await open(teamId, owner);
            const original = polar.pay(originalCheckout);
            const other = polar.pay(otherCheckout);
            other.end += DAY_MS;
            await settle(teamId, owner, originalCheckout);
            const policy = async (value: boolean) => {
                const response = await post("/v1/teams/policy/set", owner, { v: 1, teamId, autoApproveSeats: value });
                expect(response.statusCode).toBe(200);
            };
            await policy(true);
            const attempts = polar.unitChangeAttempts();
            polar.state.unitChangesDown = true;
            try {
                await requestSeat(teamId, owner, joining);
                await vi.waitFor(() => expect(polar.unitChangeAttempts()).toBeGreaterThan(attempts), { timeout: 10_000 });
                await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
                    .toMatchObject([{ accountId: joining, status: "pending_confirmation" }]));
                await policy(optInAfterAdmission);
                original.status = "canceled";
                original.endedAt = Date.now();
            } finally {
                polar.state.unitChangesDown = false;
            }
            await settle(teamId, owner, otherCheckout);
            await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
                .toMatchObject([{ accountId: joining, status: "pending_approval" }]), { timeout: 10_000 });
            const writes = polar.unitChangeAttempts();
            await deliver(teamId);
            await settle(teamId, owner, otherCheckout);
            expect(polar.unitChangeAttempts()).toBe(writes);
            expect(other.units).toBe(1);
            expect(polar.charges(teamId).map(charge => charge.reason)).toEqual(["subscription_create", "subscription_create"]);
            await expect(db.teamMembership.findUnique({ where: { teamId_accountId: { teamId, accountId: joining } } })).resolves.toBeNull();
        });

        it.each([
            { approval: "automatic", replacesPlan: false },
            { approval: "automatic", replacesPlan: true },
            { approval: "manual", replacesPlan: false },
            { approval: "manual", replacesPlan: true },
            { approval: "manual", replacesPlan: false, firstLookupFails: true },
            { approval: "manual", replacesPlan: true, firstLookupFails: true },
            { approval: "manual", replacesPlan: true, replay: "lookup outage" },
            { approval: "manual", replacesPlan: true, replay: "stale quote" },
        ])("fills an already-paid place only on the approved plan ($approval, replacement: $replacesPlan, first lookup fails: $firstLookupFails, replay: $replay)", async ({ approval, replacesPlan, firstLookupFails, replay }) => {
            const [owner, leaving, joining] = await Promise.all([createAccount(), createAccount(), createAccount()]);
            const teamId = await createTeam("Replacement with a spare seat", owner, [leaving]);
            const originalCheckout = await open(teamId, owner);
            const replacementCheckout = replacesPlan ? await open(teamId, owner) : null;
            const original = polar.pay(originalCheckout);
            await settle(teamId, owner, originalCheckout);
            const policy = async (autoApproveSeats: boolean) => {
                const response = await post("/v1/teams/policy/set", owner, { v: 1, teamId, autoApproveSeats });
                expect(response.statusCode, response.body).toBe(200);
            };
            if (approval === "automatic") await policy(true);
            const attempts = polar.unitChangeAttempts();
            polar.state.unitChangesDown = true;
            let request: string;
            let quote: Awaited<ReturnType<typeof quoteApproval>> | undefined;
            try {
                request = await requestSeat(teamId, owner, joining);
                if (approval === "manual") {
                    quote = await quoteApproval(teamId, owner);
                    expect(readTeamSeatPurchaseTermsV1(quote.purchaseShown)?.subscriptionId).toBe(original.id);
                    polar.state.teamListDown = firstLookupFails === true;
                    try {
                        const waiting = await approve(teamId, owner, request, quote);
                        expect(waiting.statusCode, waiting.body).toBe(502);
                    } finally {
                        polar.state.teamListDown = false;
                    }
                    if (replay === "lookup outage") {
                        polar.state.teamListDown = true;
                        try {
                            const retried = await approve(teamId, owner, request, quote);
                            expect(retried.statusCode, retried.body).toBe(502);
                        } finally {
                            polar.state.teamListDown = false;
                        }
                    }
                }
                if (firstLookupFails) {
                    expect(polar.unitChangeAttempts()).toBe(attempts);
                } else {
                    await vi.waitFor(() => expect(polar.unitChangeAttempts()).toBeGreaterThan(attempts), { timeout: 10_000 });
                }
                await vi.waitFor(async () => expect((await readSeats(teamId, owner)).pendingRequests)
                    .toMatchObject([{ id: request, status: "pending_confirmation" }]));
                if (approval === "automatic") await policy(false);
                const membership = await db.teamMembership.findUniqueOrThrow({
                    where: { teamId_accountId: { teamId, accountId: leaving } }, select: { id: true },
                });
                const removed = await post("/v1/teams/members/remove", owner, { v: 1, teamId, membershipId: membership.id });
                expect(removed.statusCode, removed.body).toBe(200);
                if (replacesPlan) {
                    original.status = "canceled";
                    original.endedAt = Date.now();
                }
            } finally {
                polar.state.unitChangesDown = false;
            }

            const subscription = replacementCheckout ? polar.pay(replacementCheckout) : original;
            const checkoutId = replacementCheckout ?? originalCheckout;
            await settle(teamId, owner, checkoutId);
            await deliver(teamId, replacesPlan ? "subscription.created" : "subscription.updated");
            if (replacesPlan) {
                await vi.waitFor(async () => {
                    expect((await readSeats(teamId, owner)).pendingRequests).not.toContainEqual(
                        expect.objectContaining({ id: request, status: "pending_confirmation" }),
                    );
                });
                const readWaitingApproval = async () => {
                    expect(await readSeats(teamId, owner)).toMatchObject({
                        autoApproveSeats: false, paidSeats: 2, nextSeatBuysSeat: false, nextSeatDueNowMinor: 0,
                        pendingRequests: [{ id: request, accountId: joining, status: "pending_approval" }],
                    });
                    expect(await readPlan(joining)).toBeNull();
                };
                await readWaitingApproval();
                if (replay === "stale quote") {
                    if (!quote) throw new Error("Missing the approved purchase from the original Team plan");
                    const retried = await approve(teamId, owner, request, quote);
                    expect(retried.statusCode, retried.body).toBe(409);
                    expect(retried.json()).toMatchObject({ details: { reason: "seat_price_confirmation_required" } });
                }
                await deliver(teamId);
                await settle(teamId, owner, checkoutId);
                await readWaitingApproval();
                expect([original.units, subscription.units, subscription.pendingUnits]).toEqual([2, 2, 1]);
                expect(polar.charges(teamId).map(charge => charge.reason)).toEqual(["subscription_create", "subscription_create"]);
                expect((await approve(teamId, owner, request)).json()).toMatchObject({ status: "confirmed" });
            }
            await vi.waitFor(async () => expect(await readPlan(joining)).toMatchObject({ via: "team" }));
            expect(subscription).toMatchObject({ units: 2, pendingUnits: null });
            expect(polar.charges(teamId)).toHaveLength(replacesPlan ? 2 : 1);
        });

        it("fits the Team to the replacement checkout without buying seats for it", async () => {
            const [owner, joining] = await Promise.all([createAccount(), createAccount()]);
            const teamId = await createTeam("Replacement checkout", owner, []);
            const originalCheckout = await open(teamId, owner);
            const otherCheckout = await open(teamId, owner);
            const original = polar.pay(originalCheckout);
            await settle(teamId, owner, originalCheckout);
            await addMember(teamId, owner, joining);

            original.status = "canceled";
            original.endedAt = Date.now();
            const replacement = polar.pay(otherCheckout);
            const attempts = polar.unitChangeAttempts();
            await settle(teamId, owner, otherCheckout);
            expect.soft(replacement.units).toBe(1);
            expect.soft(polar.unitChangeAttempts()).toBe(attempts);
            expect.soft(await readSeats(teamId, owner)).toMatchObject({
                paidSeats: 1, activeGuestCount: 1,
                pendingRequests: [expect.objectContaining({ accountId: joining, status: "pending_approval" })],
            });
        });
    });
});
