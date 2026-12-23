import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { readVoicePackBalanceInTx, recordVoicePackDebitInTx } from "@/app/voice/voicePackLedger";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { billingRoutes } from "./registerBillingRoutes";

const signingKey = Buffer.from("voice-pack-polar-fixture-key");
const productId = "897b5f06-d925-45a8-8de7-af2815372d02";


function deliverPolarEvent(app: ReturnType<typeof createAuthenticatedTestApp>, type: string, data: object, valid = true, at = new Date().toISOString()) {
    const body = JSON.stringify({ type, timestamp: at, data });
    const id = "event-1";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", signingKey).update(`${id}.${timestamp}.${body}`).digest("base64");
    return app.inject({ method: "POST", url: "/v1/billing/polar", payload: body,
        headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp,
            "webhook-signature": valid ? `v1,${signature}` : "v1,invalid" } });
}

describe("Voice Pack verified Polar ingestion", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => { harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-voice-packs-", initAuth: false, initEncrypt: true }); }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("grants once from current paid orders, proportionally refunds, and reverses removed SKUs through re-read disputes", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        const env: NodeJS.ProcessEnv = {
            POLAR_ACCESS_TOKEN: "fixture", POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString("base64")}`,
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [{ minutes: 200, amountMinor: 1200, currency: "usd", polarProductId: productId }] }),
        };
        const order = {
            id: randomUUID(), status: "paid", paid: true, product_id: productId,
            created_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), billing_reason: "purchase",
            net_amount: 1199, applied_balance_amount: 0, refunded_amount: 0,
            metadata: { reference_id: account.id }, customer: { external_id: account.id },
        };
        let disputeStatus = "early_warning";
        const fetchImpl = vi.fn<typeof fetch>(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === `/v1/orders/${order.id}`) return Response.json(order);
            if (url.pathname === '/v1/events/') return Response.json({ items: [{
                name: 'order.paid', source: 'system', timestamp: order.created_at, metadata: { order_id: order.id },
            }], pagination: { max_page: 1, total_count: 1 } });
            const items = url.pathname === "/v1/orders/" ? [order]
                : url.pathname === "/v1/disputes/" ? [{ id: "dispute-1", order_id: order.id, status: disputeStatus }]
                : [];
            return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        await app.ready();
        const readBalance = () => inReadSnapshot(tx => readVoicePackBalanceInTx(tx, account.id));
        const balance = async () => (await readBalance()).balance;
        const deliver = async (type: string, metadata: Record<string, unknown>, valid = true) => {
            // Deliberately stale/spoofed payment and dispute claims: only the current provider read may decide.
            const data = type.startsWith("refund.") ? { ...metadata, order_id: order.id }
                : { id: order.id, order_id: order.id, status: "lost", metadata, customer: { external_id: other.id } };
            return deliverPolarEvent(app, type, data, valid);
        };
        try {
            expect((await deliver("order.paid", order.metadata, false)).statusCode).toBe(403);
            expect(fetchImpl).not.toHaveBeenCalled();
            expect((await deliver("order.paid", order.metadata)).statusCode).toBe(200);
            expect(await balance()).toBe(12000);
            const originalExpiry = (await readBalance()).nextExpiry?.at;
            expect(originalExpiry).toBeInstanceOf(Date);
            expect((await deliver("order.paid", order.metadata)).statusCode).toBe(200);
            expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id } })).toBe(1);
            await inTx(tx => recordVoicePackDebitInTx(tx, account.id, randomUUID(), 1200,
                new Date(new Date(order.created_at).getTime() + 60 * 60 * 1000)));

            order.status = "partially_refunded";
            order.refunded_amount = 301;
            expect((await deliver("order.refunded", order.metadata)).statusCode).toBe(200);
            expect(await balance()).toBe(7787);
            order.refunded_amount = 100;
            expect((await deliver("order.refunded", order.metadata)).statusCode).toBe(200);
            expect(await balance()).toBe(9799);
            order.status = "refunded";
            order.refunded_amount = 1199;
            const refund = { id: randomUUID(), amount: 1199, currency: "usd", created_at: new Date().toISOString() };
            expect((await deliver("refund.created", { ...refund, status: "succeeded" })).statusCode).toBe(200);
            expect(await balance()).toBe(0);
            order.status = "paid";
            order.refunded_amount = 0;
            for (let delivery = 0; delivery < 2; delivery++) {
                expect((await deliver("refund.updated", { ...refund, status: "failed", modified_at: new Date().toISOString() })).statusCode).toBe(200);
                expect(await readBalance()).toEqual({
                    balance: 10800, hasPackCreditHistory: true, nextExpiry: { at: originalExpiry, amount: 10800 },
                });
            }
            disputeStatus = "won";
            expect((await deliver("dispute.updated", {})).statusCode).toBe(200);
            expect(await balance()).toBe(10800);
            delete env.HAPPIER_VOICE_PACKS__CONFIG;
            disputeStatus = "lost";
            expect((await deliver("dispute.updated", {})).statusCode).toBe(200);
            expect(await balance()).toBe(0);
            expect((await deliver("dispute.updated", {})).statusCode).toBe(200);
            expect(await balance()).toBe(0);
            expect(await db.voicePackCreditEntry.count({ where: { accountId: other.id } })).toBe(0);
        } finally { await app.close(); }
    });

    it("credits the first signed webhook before checkout return when Polar reuses a customer", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const previous = await db.account.create({ data: { publicKey: randomUUID() } });
        const customer = { customer_id: randomUUID(), customer: { external_id: previous.id } };
        const checkoutId = randomUUID();
        const pendingCheckoutId = randomUUID();
        const env: NodeJS.ProcessEnv = {
            HAPPIER_PLANS__CONFIG: "cloud", POLAR_ACCESS_TOKEN: "fixture", POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString("base64")}`,
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [{ minutes: 200, amountMinor: 1200, currency: "usd", polarProductId: productId }] }),
        };
        const purchasedAt = new Date(Date.now() - 3_600_000).toISOString();
        const paid = { id: randomUUID(), status: "paid", paid: true, product_id: productId, checkout_id: checkoutId,
            created_at: purchasedAt, billing_reason: "purchase", net_amount: 1200, currency: "usd", refunded_amount: 0,
            metadata: { reference_id: account.id }, ...customer };
        const other = { ...paid, id: randomUUID(), checkout_id: pendingCheckoutId, metadata: { reference_id: previous.id } };
        const pending = { ...paid, id: randomUUID(), checkout_id: pendingCheckoutId };
        let showMissingEventOrder = false;
        const checkoutReceiptReads: string[] = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === `/v1/orders/${paid.id}`) return Response.json(paid);
            if (url.pathname.startsWith("/v1/checkouts/")) {
                checkoutReceiptReads.push(url.pathname);
                return Response.json({ status: "succeeded", product_id: productId,
                    external_customer_id: account.id, customer_id: customer.customer_id });
            }
            const items = url.pathname === "/v1/subscriptions/" && url.searchParams.get("metadata[reference_id]") === account.id
                ? [{ id: randomUUID(), status: "canceled", metadata: paid.metadata, ...customer }]
                : url.pathname === "/v1/orders/" ? [paid, other, ...(showMissingEventOrder ? [pending] : [])]
                : url.pathname === "/v1/events/" && url.searchParams.getAll("customer_id").includes(customer.customer_id)
                    ? [paid, other].map(({ id }) => ({ name: "order.paid", source: "system", timestamp: purchasedAt, metadata: { order_id: id } }))
                    : [];
            return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        await app.ready();
        const balance = async () => (await inReadSnapshot(tx => readVoicePackBalanceInTx(tx, account.id))).balance;
        const receipt = (id: string, userId = account.id) => app.inject({ method: "POST", url: "/v1/billing/refresh",
            headers: { "x-test-user-id": userId }, payload: { checkoutId: id } });
        const delivery = () => deliverPolarEvent(app, "order.paid", { id: paid.id, metadata: paid.metadata });
        try {
            expect((await delivery()).statusCode).toBe(200);
            expect(checkoutReceiptReads).toHaveLength(0);
            expect(await balance()).toBe(12_000);
            expect(await db.voicePackCreditEntry.count({ where: { polarOrderId: other.id } })).toBe(0);
            expect((await delivery()).statusCode).toBe(200);
            expect(await db.voicePackCreditEntry.count({ where: { polarOrderId: paid.id } })).toBe(1);

            expect((await receipt(checkoutId)).json()).toEqual({ ok: true, checkoutReceipt: { status: "settled", purchasedMinutes: 200 } });
            expect((await receipt(checkoutId, previous.id)).json()).toEqual({ ok: true, checkoutReceipt: { status: "refused", reason: "checkout_unavailable" } });
            showMissingEventOrder = true;
            expect((await receipt(pendingCheckoutId)).json()).toEqual({ ok: true, checkoutReceipt: { status: "pending" } });
            expect(await db.voicePackCreditEntry.count({ where: { polarOrderId: { in: [pending.id, other.id] } } })).toBe(0);
            // Polar can deliver the event before its own event list shows it; the signed event dates the payment then.
            expect((await deliverPolarEvent(app, "order.paid",
                { id: pending.id, checkout_id: pendingCheckoutId, metadata: pending.metadata }, true, purchasedAt)).statusCode).toBe(200);
            expect(await balance()).toBe(24_000);
            expect((await db.voicePackCreditEntry.findFirstOrThrow({ where: { polarOrderId: pending.id } })).createdAt.toISOString()).toBe(purchasedAt);
            await db.voicePackCreditEntry.deleteMany({ where: { polarOrderId: pending.id } });
            showMissingEventOrder = false;

            paid.status = "refunded";
            paid.refunded_amount = 1200;
            const refund = { id: randomUUID(), order_id: paid.id, amount: 1200, currency: "usd", status: "succeeded",
                created_at: new Date().toISOString() };
            for (let replay = 0; replay < 2; replay++) {
                expect((await deliverPolarEvent(app, "refund.created", refund)).statusCode).toBe(200);
                expect(await balance()).toBe(0);
            }
            expect(await db.billingRevenueEntry.count({ where: { id: `polar:refund:${refund.id}`, accountId: account.id } })).toBe(1);
        } finally { await app.close(); }
    });
});
