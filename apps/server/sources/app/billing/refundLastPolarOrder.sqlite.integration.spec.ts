import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { createPolarClient } from "./polarClient";
import { refundLastVerifiedPolarOrder } from "./refundLastPolarOrder";

describe("refund last verified Polar order", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-polar-refund-" }); }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("refuses an Account without a verified Polar order before any provider write", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const calls: string[] = [];
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async input => { calls.push(String(input)); throw new Error("unexpected provider call"); });
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({ status: "refused", reason: "no_verified_order" });
        expect(calls).toEqual([]);
    });

    it("posts the verified amount once and refuses a repeat for the same order", async () => {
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
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json({ id: orderId, status: "paid", paid: true,
                    net_amount: 1200, refundable_amount: 1200, refundable_tax_amount: 100,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-01T00:00:00Z",
                    metadata: { reference_id: account.id }, customer: { external_id: account.id } });
                if (url.pathname === "/v1/refunds/" && init?.method !== "POST") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
                if (url.pathname === "/v1/refunds" && init?.method === "POST") {
                    posted.push(JSON.parse(String(init.body)));
                    return Response.json({ id: randomUUID(), order_id: orderId, status: "pending", amount: 1300,
                        currency: "usd", created_at: "2026-12-05T00:00:00Z" }, { status: 201 });
                }
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toMatchObject({ status: "submitted", orderId, amountCents: 1300 });
        expect(posted).toEqual([{ order_id: orderId, reason: "customer_request", amount: 1300 }]);
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({ status: "refused", reason: "attempt_already_started" });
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
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json({ id: orderId, status: "paid", paid: true,
                    net_amount: 900, refundable_amount: 900, refundable_tax_amount: 0,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-02T00:00:00Z",
                    metadata: { reference_id: account.id }, customer: { external_id: account.id } });
                if (url.pathname === "/v1/refunds/" && init?.method !== "POST") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
                if (url.pathname === "/v1/refunds" && init?.method === "POST") { writes++; throw new TypeError("network lost after send"); }
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({ status: "outcome_unknown", orderId });
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({ status: "refused", reason: "attempt_already_started" });
        expect(writes).toBe(1);
    });

    it("refuses an already pending provider refund without creating a local attempt", async () => {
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
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json({ id: orderId, status: "paid", paid: true,
                    net_amount: 500, refundable_amount: 500, refundable_tax_amount: 0,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-03T00:00:00Z",
                    metadata: { reference_id: account.id }, customer: { external_id: account.id } });
                if (url.pathname === "/v1/refunds/" && init?.method !== "POST") return Response.json({ items: [{
                    id: randomUUID(), order_id: orderId, status: "pending", amount: 500, currency: "usd",
                    created_at: "2026-12-04T00:00:00Z",
                }], pagination: { max_page: 1, total_count: 1 } });
                if (init?.method === "POST") writes++;
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({ status: "refused", reason: "already_refunded" });
        expect(writes).toBe(0);
        expect(await db.simpleCache.count({ where: { key: `billing.polar-refund-attempt.v1:${orderId}` } })).toBe(0);
    });

    it("reports a definite Polar rejection distinctly from an uncertain transport result", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${orderId}`, accountId: account.id, provider: "polar", kind: "order", externalId: orderId,
            grossCents: 500, netCents: 500, currency: "usd", occurredAt: new Date("2026-12-03T00:00:00Z"),
        } });
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === `/v1/orders/${orderId}`) return Response.json({ id: orderId, status: "paid", paid: true,
                    net_amount: 500, refundable_amount: 500, refundable_tax_amount: 0,
                    refunded_amount: 0, currency: "usd", created_at: "2026-12-03T00:00:00Z",
                    metadata: { reference_id: account.id }, customer: { external_id: account.id } });
                if (url.pathname === "/v1/refunds/" && init?.method !== "POST") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
                if (url.pathname === "/v1/refunds" && init?.method === "POST") return Response.json({ detail: "Invalid refund" }, { status: 422 });
                throw new Error(`unexpected provider request ${url.pathname}`);
            });
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({ status: "refused", reason: "provider_rejected", providerStatus: 422 });
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({ status: "refused", reason: "attempt_already_started" });
    });

    it("preserves a definite provider preflight refusal without recording a refund attempt", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        await db.billingRevenueEntry.create({ data: {
            id: `polar:order:${orderId}`, accountId: account.id, provider: "polar", kind: "order", externalId: orderId,
            grossCents: 500, netCents: 500, currency: "usd", occurredAt: new Date("2026-12-03T00:00:00Z"),
        } });
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://polar.example" },
            async () => Response.json({ detail: "Missing scope" }, { status: 403 }));
        expect(await refundLastVerifiedPolarOrder(account.id, { polar })).toEqual({
            status: "refused", reason: "provider_rejected", providerStatus: 403,
        });
        expect(await db.simpleCache.count({ where: { key: `billing.polar-refund-attempt.v1:${orderId}` } })).toBe(0);
    });
});
