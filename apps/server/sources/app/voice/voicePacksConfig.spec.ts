import { describe, expect, it, vi } from "vitest";

import { provePolarCustomer } from "@/app/billing/polarCheckoutReceipt";
import { createPolarClient } from "@/app/billing/polarClient";
import { readPolarVoicePackOrders, readVoicePacksConfig } from "./voicePacksConfig";

const productId = "897b5f06-d925-45a8-8de7-af2815372d02";
const accountId = "cm123456789012345678901234";
const config = { v: 1, packs: [{ minutes: 200, polarProductId: productId, amountMinor: 1200, currency: "usd" }] };
const env = { HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify(config) };
const paidOrder = {
    id: "order-1", status: "paid", paid: true, product_id: productId, created_at: "2026-12-03T00:00:00Z", billing_reason: "purchase",
    net_amount: 1200, refunded_amount: 0, applied_balance_amount: 0,
    metadata: { reference_id: accountId }, customer: { external_id: accountId },
};

describe("Voice Pack provider facts", () => {
    it("reads every order and dispute page, preserves paid partial refunds and ignores unowned or unpaid orders", async () => {
        const fetchImpl = vi.fn<typeof fetch>(async (input) => {
            const url = new URL(String(input));
            const second = url.searchParams.get("page") === "2";
            if (url.pathname === '/v1/events/') {
                expect(url.searchParams.get('external_customer_id')).toBe(accountId);
                expect(url.searchParams.get('name')).toBe('order.paid');
                return Response.json({ items: ['order-1', 'partial', 'chargeback'].map(orderId => ({
                    name: 'order.paid', source: 'system', timestamp: '2026-12-10T00:00:00Z',
                    metadata: { order_id: orderId },
                })), pagination: { max_page: 1, total_count: 3 } });
            }
            if (url.pathname === "/v1/orders/") {
                expect(url.searchParams.get("metadata[reference_id]")).toBe(accountId);
                const items = second ? [
                    { ...paidOrder, id: "unpaid", status: "pending", paid: false },
                    { ...paidOrder, id: "other-account", customer: { external_id: "another-account" } },
                    { ...paidOrder, id: "old-sku", product_id: "old-product" },
                    { ...paidOrder, id: "recurring", subscription_id: "subscription-1", billing_reason: "subscription_cycle" },
                ] : [paidOrder, { ...paidOrder, id: "partial", status: "partially_refunded", refunded_amount: 300, applied_balance_amount: 200 },
                    { ...paidOrder, id: "chargeback" }];
                return Response.json({ items, pagination: { max_page: 2, total_count: 6 } });
            }
            expect(url.pathname).toBe("/v1/disputes/");
            expect(url.searchParams.getAll("order_id")).toContain("old-sku");
            expect(url.searchParams.getAll("order_id")).not.toContain("other-account");
            return Response.json({
                items: second ? [{ id: "d2", order_id: "chargeback", status: "lost" }]
                    : [{ id: "d1", order_id: paidOrder.id, status: "early_warning" }],
                pagination: { max_page: 2, total_count: 2 },
            });
        });
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: "fixture", baseUrl: "https://api.polar.sh" }, fetchImpl);
        const orders = await polar.listOrdersForRef(accountId);
        expect(await readPolarVoicePackOrders(polar, orders, env, ["old-sku"], provePolarCustomer(accountId))).toEqual([
            { id: "order-1", grantSeconds: 12000, purchasedAt: new Date('2026-12-10T00:00:00Z'), refund: null },
            { id: "partial", grantSeconds: 12000, purchasedAt: new Date('2026-12-10T00:00:00Z'), refund: { refundedMinor: 300, orderNetMinor: 1400 } },
            { id: "chargeback", grantSeconds: 12000, purchasedAt: new Date('2026-12-10T00:00:00Z'), refund: "full" },
            { id: "unpaid", grantSeconds: null, purchasedAt: undefined, refund: null },
            { id: "old-sku", grantSeconds: null, purchasedAt: undefined, refund: null },
            { id: "recurring", grantSeconds: null, purchasedAt: undefined, refund: null },
        ]);
        expect(fetchImpl).toHaveBeenCalledTimes(5);
    });

    it("re-reads reversals for a removed SKU and refuses malformed monetary facts", async () => {
        const fetchImpl = vi.fn<typeof fetch>(async input => {
            const items = new URL(String(input)).pathname === '/v1/events/' ? [{
                name: 'order.paid', source: 'system', timestamp: '2026-12-10T00:00:00Z',
                metadata: { order_id: paidOrder.id },
            }] : [];
            return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        });
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, fetchImpl);
        const orders = [paidOrder, { ...paidOrder, id: "refunded", status: "refunded", refunded_amount: 1200 }];
        expect(await readPolarVoicePackOrders(polar, orders, {}, ["refunded"], provePolarCustomer(accountId))).toEqual([
            { id: "refunded", grantSeconds: null, purchasedAt: undefined, refund: "full" },
        ]);
        await expect(readPolarVoicePackOrders(polar, [{ ...paidOrder, status: "partially_refunded", refunded_amount: 100, net_amount: undefined }], env, [], provePolarCustomer(accountId)))
            .rejects.toMatchObject({ name: "PolarRequestError" });
    });

    it('does not date a paid pack from order creation when the paid event is missing', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
            items: [], pagination: { max_page: 1, total_count: 0 },
        }));
        const polar = createPolarClient({ accessToken: 'fixture', webhookSecret: null,
            baseUrl: 'https://api.polar.sh' }, fetchImpl);
        await expect(readPolarVoicePackOrders(polar, [paidOrder], env, [], provePolarCustomer(accountId)))
            .rejects.toThrow('Polar paid-order event is unavailable');
    });

    it("rejects ambiguous SKU catalogs and preserves an absent catalog as disabled checkout", () => {
        expect(readVoicePacksConfig({})).toEqual({ ok: true, config: null });
        expect(readVoicePacksConfig(env)).toEqual({ ok: true, config });
        expect(readVoicePacksConfig({ HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ ...config, packs: [...config.packs, ...config.packs] }) }).ok).toBe(false);
        expect(readVoicePacksConfig({ HAPPIER_VOICE_PACKS__CONFIG: '{"v":2,"packs":[]}' }).ok).toBe(false);
    });

    it("requires the canonical 200-minute $12 pack on Cloud", () => {
        const cloud = { ...env, HAPPIER_PLANS__CONFIG: "cloud" };
        expect(readVoicePacksConfig(cloud)).toEqual({ ok: true, config });
        expect(readVoicePacksConfig({ ...cloud, HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({
            ...config, packs: [{ ...config.packs[0], amountMinor: 1000 }],
        }) }).ok).toBe(false);
    });
});
