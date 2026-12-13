import { expect, it } from "vitest";

import { HAPPIER_CLOUD_PLANS_CONFIG_V1, HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { verifyCloudPolarPrices } from "./assertCloudBillingStartup";

it("accepts one yearly term for annual Plus and refuses other intervals and counts", async () => {
    const { planId, ...annual } = HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1;
    const plus = HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.find(plan => plan.id === planId);
    if (!plus) throw new Error("Missing Plus catalog plan");
    const productId = "160d15a4-5c0c-45aa-9076-4e280c57c6bf";
    const config = {
        ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
        plans: [{ ...plus, prices: [{ ...annual, polarProductId: productId }] }],
    };
    const env = { POLAR_ACCESS_TOKEN: "test-token", POLAR_SERVER: "sandbox" };
    const verify = (interval: string, count: number) => verifyCloudPolarPrices(env, { config, voice: null, vault: null }, async input => {
        expect(new URL(String(input)).pathname).toBe(`/v1/products/${productId}`);
        return Response.json({
            id: productId, is_archived: false, recurring_interval: interval, recurring_interval_count: count,
            prices: [{ amount_type: "fixed", is_archived: false, price_currency: annual.currency, price_amount: annual.amountMinor }],
        });
    });
    await expect(verify("year", 1)).resolves.toBeUndefined();
    await expect(verify("month", 12)).rejects.toMatchObject({ code: "cloud_polar_price_mismatch" });
    await expect(verify("year", 2)).rejects.toMatchObject({ code: "cloud_polar_price_mismatch" });
});
