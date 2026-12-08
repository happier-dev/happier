import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { billingRoutes } from "./registerBillingRoutes";

const signingKey = Buffer.from("voice-pack-polar-fixture-key");
const productId = "897b5f06-d925-45a8-8de7-af2815372d02";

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
            id: randomUUID(), status: "paid", paid: true, product_id: productId, created_at: new Date().toISOString(), billing_reason: "purchase",
            net_amount: 1199, applied_balance_amount: 0, refunded_amount: 0,
            metadata: { reference_id: account.id }, customer: { external_id: account.id },
        };
        let disputeStatus = "early_warning";
        const fetchImpl = vi.fn<typeof fetch>(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === `/v1/orders/${order.id}`) return Response.json(order);
            if (url.pathname === '/v1/events/') return Response.json({ items: [{
                name: 'order.paid', source: 'system', timestamp: new Date().toISOString(), metadata: { order_id: order.id },
            }], pagination: { max_page: 1, total_count: 1 } });
            const items = url.pathname === "/v1/orders/" ? [order]
                : url.pathname === "/v1/disputes/" ? [{ id: "dispute-1", order_id: order.id, status: disputeStatus }]
                : [];
            return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        await app.ready();
        const balance = async () => (await db.voicePackCreditEntry.aggregate({ where: { accountId: account.id }, _sum: { seconds: true } }))._sum.seconds ?? 0;
        const deliver = async (type: string, metadata: Record<string, unknown>, valid = true) => {
            // Deliberately stale/spoofed payment and dispute claims: only the current provider read may decide.
            const body = JSON.stringify({ type, data: { id: order.id, order_id: order.id, status: "lost", metadata,
                customer: { external_id: other.id } } });
            const id = "event-1";
            const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = createHmac("sha256", signingKey).update(`${id}.${timestamp}.${body}`).digest("base64");
            return app.inject({ method: "POST", url: "/v1/billing/polar", payload: body,
                headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp,
                    "webhook-signature": valid ? `v1,${signature}` : "v1,invalid" } });
        };
        try {
            expect((await deliver("order.paid", order.metadata, false)).statusCode).toBe(403);
            expect(fetchImpl).not.toHaveBeenCalled();
            expect((await deliver("order.paid", order.metadata)).statusCode).toBe(200);
            expect(await balance()).toBe(12000);
            expect((await deliver("order.paid", order.metadata)).statusCode).toBe(200);
            expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id } })).toBe(1);

            order.status = "partially_refunded";
            order.refunded_amount = 301;
            expect((await deliver("order.refunded", order.metadata)).statusCode).toBe(200);
            expect(await balance()).toBe(8987);
            delete env.HAPPIER_VOICE_PACKS__CONFIG;
            disputeStatus = "lost";
            expect((await deliver("dispute.updated", {})).statusCode).toBe(200);
            expect(await balance()).toBe(0);
            expect((await deliver("dispute.updated", {})).statusCode).toBe(200);
            expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id } })).toBe(3);
            expect(await db.voicePackCreditEntry.count({ where: { accountId: other.id } })).toBe(0);
        } finally { await app.close(); }
    });
});
