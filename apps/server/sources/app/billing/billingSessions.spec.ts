import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { billingRoutes } from "./registerBillingRoutes";

const accountId = "authenticated-account";
const headers = { "x-test-user-id": accountId };
const productId = "897b5f06-d925-45a8-8de7-af2815372d02";
const checkoutUrl = "https://buy.polar.sh/session";
describe("Voice Pack checkout and reconciliation", () => {
    it("re-reads a signed dispute's order identity and retries unavailable provider reads", async () => {
        const key = Buffer.from("dispute-fixture-key");
        const webhookEnv = { POLAR_ACCESS_TOKEN: "fixture", POLAR_WEBHOOK_SECRET: `whsec_${key.toString("base64")}` };
        const fetchImpl = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ id: "order-provider", created_at: "2026-12-03T00:00:00Z", status: "paid",
                metadata: { reference_id: accountId }, customer: { external_id: accountId } }))
            .mockResolvedValueOnce(new Response(null, { status: 503 }));
        const body = JSON.stringify({ type: "dispute.updated", data: { order_id: "order-provider", status: "lost",
            metadata: { reference_id: "untrusted-event-reference" } } });
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = createHmac("sha256", key).update(`dispute-event.${timestamp}.${body}`).digest("base64");
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: webhookEnv, fetchImpl }), async (app) => {
            const request = { method: "POST", url: "/v1/billing/polar", payload: body, headers: {
                "content-type": "application/json", "webhook-id": "dispute-event", "webhook-timestamp": timestamp,
                "webhook-signature": `v1,${signature}`,
            } } as const;
            expect((await app.inject({ ...request, headers: { ...request.headers, "webhook-signature": "v1,invalid" } })).statusCode).toBe(403);
            expect(fetchImpl).not.toHaveBeenCalled();
            expect((await app.inject(request)).statusCode).toBe(200);
            expect(fetchImpl.mock.calls[0][0]).toBe("https://api.polar.sh/v1/orders/order-provider");
            const failed = await app.inject(request);
            expect(failed.statusCode).toBe(502);
            expect(failed.json()).toEqual({ error: "provider_unavailable" });
        });
    });

    it("creates a fixed-price Voice Pack for the authenticated account without requiring plan offers", async () => {
        const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ url: checkoutUrl }));
        const packEnv = {
            POLAR_ACCESS_TOKEN: "test-token", POLAR_WEBHOOK_SECRET: "test-secret",
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
                { minutes: 200, polarProductId: productId, amountMinor: 1200, currency: "usd" },
            ] }),
        };
        const webPack = { product: "voice_pack:200", returnUrl: "https://app.happier.dev/settings/plan" };
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: packEnv, fetchImpl }), async (app) => {
            const checkout = { method: "POST", url: "/v1/billing/checkout", headers } as const;
            const result = await app.inject({ ...checkout, payload: webPack });
            expect(result.statusCode).toBe(200);
            expect(result.json()).toEqual({ url: checkoutUrl });
            expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
                products: [productId], external_customer_id: accountId, metadata: { reference_id: accountId },
                success_url: webPack.returnUrl,
            });
            expect((await app.inject({ ...checkout, payload: { ...webPack, amountCents: 1 } })).statusCode).toBe(400);
            expect((await app.inject({ ...checkout, payload: { ...webPack, product: "voice_pack:500" } })).statusCode).toBe(404);
            for (const returnUrl of ["happier://settings/plan", undefined]) {
                const refusal = await app.inject({ ...checkout, payload: { product: webPack.product, returnUrl } });
                expect(refusal.statusCode).toBe(400);
                expect(refusal.json()).toEqual({ error: "web_checkout_required" });
            }
            expect((await app.inject({ method: "POST", url: checkout.url, payload: { product: "voice_pack:200" } })).statusCode).toBe(401);
            expect(fetchImpl).toHaveBeenCalledTimes(1);
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: { ...packEnv, POLAR_WEBHOOK_SECRET: undefined }, fetchImpl }), async (app) => {
            expect((await app.inject({ method: "POST", url: "/v1/billing/checkout", headers, payload: webPack })).statusCode).toBe(503);
        });
    });
});
