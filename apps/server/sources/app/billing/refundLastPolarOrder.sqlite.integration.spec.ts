import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { createPolarClient } from "./polarClient";
import { refundLastVerifiedPolarOrder } from "./refundLastPolarOrder";

const subscriptionId = "cancelled-subscription";

function orderPage(items: unknown[]): Response {
    return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
}

describe("refund last verified Polar order", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-polar-refund-" }); }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("refuses an Account without a verified Polar order before any provider write", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const calls: string[] = [];
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async input => {
                calls.push(new URL(String(input)).pathname);
                return orderPage([]);
            });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toEqual({ status: "refused", reason: "no_verified_order" });
        expect(calls).toEqual(["/v1/orders/"]);
    });

    it("refunds the newest verified Polar purchase even before its webhook reaches the local ledger", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const makeOrder = (created_at: string, net_amount: number) => ({
            id: randomUUID(), status: "paid", paid: true, net_amount, refundable_amount: net_amount,
            refundable_tax_amount: 0, refunded_amount: 0, currency: "usd", created_at,
            subscription_id: subscriptionId, metadata: { reference_id: account.id }, customer: { external_id: account.id },
        });
        const old = makeOrder("2026-12-01T00:00:00Z", 1200);
        const newest = makeOrder("2026-12-02T00:00:00Z", 900);
        const teamOrder = { ...makeOrder("2026-12-04T00:00:00Z", 2800),
            metadata: { reference_id: account.id, team_id: randomUUID() } };
        const otherSubscription = { ...makeOrder("2026-12-05T00:00:00Z", 2100), subscription_id: "other-subscription" };
        const unpaid = { ...makeOrder("2026-12-03T00:00:00Z", 1900), status: "pending", paid: false };
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${old.id}`, accountId: account.id, provider: "polar", kind: "order", externalId: old.id,
            grossCents: old.net_amount, netCents: old.net_amount, currency: "usd", occurredAt: new Date(old.created_at),
        } });
        const posted: unknown[] = [];
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === "/v1/orders/") {
                    expect(url.searchParams.get("metadata[reference_id]")).toBe(account.id);
                    expect(url.searchParams.get("subscription_id")).toBe(subscriptionId);
                    return orderPage([old, unpaid, teamOrder, otherSubscription, newest]);
                }
                if (url.pathname === `/v1/orders/${old.id}`) return Response.json(old);
                if (url.pathname === `/v1/orders/${newest.id}`) return Response.json(newest);
                if (url.pathname === `/v1/orders/${otherSubscription.id}`) return Response.json(otherSubscription);
                if (url.pathname === "/v1/refunds/" && (init?.method ?? "GET") === "GET") return orderPage([]);
                if (url.pathname === "/v1/refunds/" && init?.method === "POST") {
                    const body = JSON.parse(String(init.body));
                    posted.push(body);
                    return Response.json({ id: randomUUID(), order_id: body.order_id, status: "pending", amount: body.amount,
                        tax_amount: 0, currency: "usd", created_at: "2026-12-05T00:00:00Z" }, { status: 201 });
                }
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toMatchObject({
            status: "submitted", orderId: newest.id, amountCents: 900,
        });
        expect(posted).toEqual([{ order_id: newest.id, reason: "customer_request", amount: 900 }]);
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toEqual({ status: "refused", reason: "attempt_already_started" });
        expect(posted).toHaveLength(1);
    });

    it.each([0, 100])("posts only the verified subtotal with %i cents of tax and refuses a repeat", async tax => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${orderId}`, accountId: account.id, provider: "polar", kind: "order", externalId: orderId,
            grossCents: 1200, netCents: 1200, currency: "usd", occurredAt: new Date("2026-12-01T00:00:00Z"),
        } });
        const posted: unknown[] = [];
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async (input, init) => {
                const url = new URL(String(input));
                const order = { id: orderId, status: "paid", paid: true,
                    net_amount: 1200, refundable_amount: 1200, refundable_tax_amount: tax,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-01T00:00:00Z",
                    subscription_id: subscriptionId, metadata: { reference_id: account.id }, customer: { external_id: account.id } };
                if (url.pathname === "/v1/orders/") return orderPage([order]);
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json(order);
                if (url.pathname === "/v1/refunds/" && (init?.method ?? "GET") === "GET") return orderPage([]);
                if (url.pathname === "/v1/refunds/" && init?.method === "POST") {
                    const body = JSON.parse(String(init.body));
                    posted.push(body);
                    if (body.amount !== 1200) return Response.json({ detail: "Invalid refundable subtotal" }, { status: 422 });
                    return Response.json({ id: randomUUID(), order_id: orderId, status: "pending", amount: 1200,
                        tax_amount: tax, currency: "usd", created_at: "2026-12-05T00:00:00Z" }, { status: 201 });
                }
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toMatchObject({ status: "submitted", orderId, amountCents: 1200 + tax });
        expect(posted).toEqual([{ order_id: orderId, reason: "customer_request", amount: 1200 }]);
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toEqual({ status: "refused", reason: "attempt_already_started" });
        expect(posted).toHaveLength(1);
    });

    it("holds an uncertain transport outcome and never repeats the POST", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${orderId}`, accountId: account.id, provider: "polar", kind: "order", externalId: orderId,
            grossCents: 900, netCents: 900, currency: "usd", occurredAt: new Date("2026-12-02T00:00:00Z"),
        } });
        let writes = 0;
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async (input, init) => {
                const url = new URL(String(input));
                const order = { id: orderId, status: "paid", paid: true,
                    net_amount: 900, refundable_amount: 900, refundable_tax_amount: 0,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-02T00:00:00Z",
                    subscription_id: subscriptionId, metadata: { reference_id: account.id }, customer: { external_id: account.id } };
                if (url.pathname === "/v1/orders/") return orderPage([order]);
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json(order);
                if (url.pathname === "/v1/refunds/" && (init?.method ?? "GET") === "GET") return orderPage([]);
                if (url.pathname === "/v1/refunds/" && init?.method === "POST") { writes++; throw new TypeError("network lost after send"); }
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toEqual({ status: "outcome_unknown", orderId });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toEqual({ status: "refused", reason: "attempt_already_started" });
        expect(writes).toBe(1);
    });

    it.each(["pending", "succeeded"])("refuses an existing %s provider refund without creating a local attempt", async status => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${orderId}`, accountId: account.id, provider: "polar", kind: "order", externalId: orderId,
            grossCents: 500, netCents: 500, currency: "usd", occurredAt: new Date("2026-12-03T00:00:00Z"),
        } });
        let writes = 0;
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async (input, init) => {
                const url = new URL(String(input));
                const order = { id: orderId, status: "paid", paid: true,
                    net_amount: 500, refundable_amount: 500, refundable_tax_amount: 0,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-03T00:00:00Z",
                    subscription_id: subscriptionId, metadata: { reference_id: account.id }, customer: { external_id: account.id } };
                if (url.pathname === "/v1/orders/") return orderPage([order]);
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json(order);
                if (url.pathname === "/v1/refunds/" && (init?.method ?? "GET") === "GET") return Response.json({ items: [{
                    id: randomUUID(), order_id: orderId, status, amount: 500, currency: "usd",
                    created_at: "2026-12-04T00:00:00Z",
                }], pagination: { max_page: 1, total_count: 1 } });
                if (init?.method === "POST") writes++;
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toEqual({ status: "refused", reason: "already_refunded" });
        expect(writes).toBe(0);
        expect(await db.simpleCache.count({ where: { key: `billing.polar-refund-attempt.v1:${orderId}` } })).toBe(0);
    });

    it.each(["validation", "failed", "canceled"])("allows an explicit refund retry after %s", async outcome => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${orderId}`, accountId: account.id, provider: "polar", kind: "order", externalId: orderId,
            grossCents: 500, netCents: 500, currency: "usd", occurredAt: new Date("2026-12-03T00:00:00Z"),
        } });
        const terminal = { id: randomUUID(), order_id: orderId, status: outcome, amount: 500,
            tax_amount: 0, currency: "usd", created_at: "2026-12-05T00:00:00Z" };
        const refunds: typeof terminal[] = [];
        const posted: unknown[] = [];
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async (input, init) => {
                const url = new URL(String(input));
                const order = { id: orderId, status: "paid", paid: true,
                    net_amount: 500, refundable_amount: 500, refundable_tax_amount: 0,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-03T00:00:00Z",
                    subscription_id: subscriptionId, metadata: { reference_id: account.id }, customer: { external_id: account.id } };
                if (url.pathname === "/v1/orders/") return orderPage([order]);
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json(order);
                if (url.pathname === "/v1/refunds/" && (init?.method ?? "GET") === "GET") return orderPage(refunds);
                if (url.pathname === "/v1/refunds/" && init?.method === "POST") {
                    posted.push(JSON.parse(String(init.body)));
                    if (posted.length === 1) {
                        if (outcome === "validation") return Response.json({ detail: [
                            { loc: ["body", "amount"], msg: "Invalid refund amount", type: "value_error" },
                        ] }, { status: 422 });
                        refunds.push(terminal);
                        return Response.json(terminal, { status: 201 });
                    }
                    const succeeded = { ...terminal, id: randomUUID(), status: "succeeded" };
                    refunds.push(succeeded);
                    return Response.json(succeeded, { status: 201 });
                }
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        const refund = () => refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar });
        expect(await refund()).toEqual({ status: "refused", reason: "provider_rejected",
            ...(outcome === "validation" ? { providerStatus: 422 } : {}) });
        expect(await db.simpleCache.count({ where: { key: `billing.polar-refund-attempt.v1:${orderId}` } })).toBe(0);
        expect(await refund()).toMatchObject({ status: "submitted", orderId, amountCents: 500, providerStatus: "succeeded" });
        expect(await refund()).toEqual({ status: "refused", reason: "attempt_already_started" });
        expect(posted).toEqual(Array(2).fill({ order_id: orderId, reason: "customer_request", amount: 500 }));
    });

    it("preserves a definite provider preflight refusal without recording a refund attempt", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${orderId}`, accountId: account.id, provider: "polar", kind: "order", externalId: orderId,
            grossCents: 500, netCents: 500, currency: "usd", occurredAt: new Date("2026-12-03T00:00:00Z"),
        } });
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async () => Response.json({ error: "insufficient_scope" }, { status: 403 }));
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: null, polar })).toEqual({
            status: "refused", reason: "provider_rejected", providerStatus: 403,
        });
        expect(await db.simpleCache.count({ where: { key: `billing.polar-refund-attempt.v1:${orderId}` } })).toBe(0);
    });

    it("refunds a reused Polar customer's order proven by its subscription and never another customer's", async () => {
        const [account, previous] = await Promise.all([1, 2].map(() => db.account.create({ data: { publicKey: randomUUID() } })));
        const makeOrder = (created_at: string, customer_id: string) => ({
            id: randomUUID(), status: "paid", paid: true, net_amount: 700, refundable_amount: 700,
            refundable_tax_amount: 0, refunded_amount: 0, currency: "usd", created_at, subscription_id: subscriptionId,
            metadata: { reference_id: account.id }, customer_id, customer: { external_id: previous.id },
        });
        const reused = makeOrder("2026-12-01T00:00:00Z", "reused-customer");
        const stranger = makeOrder("2026-12-02T00:00:00Z", "stranger-customer");
        const posted: unknown[] = [];
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === "/v1/orders/") return orderPage([reused, stranger]);
                if (url.pathname === `/v1/orders/${reused.id}`) return Response.json(reused);
                if (url.pathname === `/v1/orders/${stranger.id}`) return Response.json(stranger);
                if (url.pathname === "/v1/refunds/" && (init?.method ?? "GET") === "GET") return orderPage([]);
                if (url.pathname === "/v1/refunds/" && init?.method === "POST") {
                    const body = JSON.parse(String(init.body));
                    posted.push(body);
                    return Response.json({ id: randomUUID(), order_id: body.order_id, status: "pending", amount: body.amount,
                        tax_amount: 0, currency: "usd", created_at: "2026-12-05T00:00:00Z" }, { status: 201 });
                }
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: "unrelated-customer", polar }))
            .toEqual({ status: "refused", reason: "no_verified_order" });
        expect(await refundLastVerifiedPolarOrder({ accountId: account.id, subscriptionId, subscriptionCustomerId: "reused-customer", polar }))
            .toMatchObject({ status: "submitted", orderId: reused.id, amountCents: 700 });
        expect(posted).toEqual([{ order_id: reused.id, reason: "customer_request", amount: 700 }]);
    });
});
