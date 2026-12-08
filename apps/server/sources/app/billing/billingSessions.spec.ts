import { describe, expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { billingRoutes } from "./registerBillingRoutes";

const accountId = "authenticated-account";
const headers = { "x-test-user-id": accountId };
const productId = "897b5f06-d925-45a8-8de7-af2815372d02";
const checkoutUrl = "https://buy.polar.sh/session";
const portalUrl = "https://polar.sh/portal/session";
const env = {
    POLAR_ACCESS_TOKEN: "test-token",
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 0, teams: null,
        plans: [{
            id: "plus", name: "Plus",
            limits: {
                sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
                pinnedSessions: null, artifactStorageBytes: null,
            },
            prices: [{ interval: "year", amountMinor: 12000, currency: "usd", polarProductId: productId }],
        }],
        supporter: {
            suggestedMonthlyMinor: 500, minimumMinor: 300, currency: "usd",
            presets: { monthly: [500], once: [500] }, polarProductIds: { once: productId },
        },
    }),
};

describe("authenticated billing sessions", () => {
    it("binds checkout and portal sessions to the authenticated account", async () => {
        const fetchImpl = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ url: checkoutUrl }))
            .mockResolvedValueOnce(Response.json({ customer_portal_url: portalUrl }));
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env, fetchImpl }), async (app) => {
            const checkout = { method: "POST", url: "/v1/billing/checkout", headers } as const;
            const result = await app.inject({
                ...checkout, payload: { product: "supporter:once", amountCents: 800, returnUrl: "https://app.happier.dev/settings/plan" },
            });
            expect(result.statusCode).toBe(200);
            expect(result.json()).toEqual({ url: checkoutUrl });
            expect(fetchImpl.mock.calls[0][0]).toBe("https://api.polar.sh/v1/checkouts/");
            expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
                products: [productId], external_customer_id: accountId, metadata: { reference_id: accountId },
                success_url: "https://app.happier.dev/settings/plan", amount: 800,
            });

            const portal = await app.inject({ method: "POST", url: "/v1/billing/portal", headers, payload: {} });
            expect(portal.statusCode).toBe(200);
            expect(portal.json()).toEqual({ url: portalUrl });
            expect(portal.headers["cache-control"]).toBe("no-store");
            expect(fetchImpl.mock.calls[1][0]).toBe("https://api.polar.sh/v1/customer-sessions/");
            expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))).toEqual({ external_customer_id: accountId });

            for (const payload of [
                { product: "supporter:once", amountCents: 299 },
                { product: "supporter:once", returnUrl: "https://cloud.happier.dev.attacker.test/settings/plan" },
            ]) {
                expect((await app.inject({ ...checkout, payload })).statusCode).toBe(400);
            }
            expect((await app.inject({ method: "POST", url: "/v1/billing/portal" })).statusCode).toBe(401);
            expect(fetchImpl).toHaveBeenCalledTimes(2);
        });
    });

    it("selects the requested plan interval and uses an HTTP(S) success URL for native checkout", async () => {
        const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ url: checkoutUrl }));
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env, fetchImpl }), async (app) => {
            const checkout = { method: "POST", url: "/v1/billing/checkout", headers } as const;
            expect((await app.inject({ ...checkout, payload: { product: "plan:plus:month" } })).statusCode).toBe(404);
            expect((await app.inject({ ...checkout, payload: { product: "plan:plus:year", amountCents: 1 } })).statusCode).toBe(400);
            const result = await app.inject({
                ...checkout, payload: { product: "plan:plus:year", returnUrl: "happier://settings/plan" },
            });
            expect(result.statusCode).toBe(200);
            expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
                products: [productId], external_customer_id: accountId, metadata: { reference_id: accountId },
                success_url: "https://cloud.happier.dev/settings/plan",
            });
            expect(fetchImpl).toHaveBeenCalledTimes(1);
        });
    });

    it("returns 404 for a missing Polar customer and 503 for provider or configuration failures", async () => {
        const fetchImpl = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ detail: [
                { loc: ["body", "external_customer_id"], msg: "Customer does not exist.", type: "value_error" },
            ] }, { status: 422 }))
            .mockResolvedValueOnce(new Response(null, { status: 502 }));
        const request = { method: "POST", url: "/v1/billing/portal", headers } as const;
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env, fetchImpl }), async (app) => {
            const missing = await app.inject(request);
            expect(missing.statusCode).toBe(404);
            expect(missing.json()).toEqual({ error: "customer_not_found" });
            const failed = await app.inject(request);
            expect(failed.statusCode).toBe(503);
            expect(failed.json()).toEqual({ error: "provider_unavailable" });
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: {} }), async (app) => {
            expect((await app.inject(request)).statusCode).toBe(503);
        });
    });
});
