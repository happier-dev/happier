import { expect, it, vi } from "vitest";

import { HAPPIER_CLOUD_PLANS_CONFIG_V1, HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { verifyCloudPolarPrices } from "./assertCloudBillingStartup";

it.each([
    ["sandbox", "160d15a4-5c0c-45aa-9076-4e280c57c6bf"],
    ["production", "160d15a4-5c0c-45aa-9076-4e280c57c6be"],
])("checks annual Plus price, term, and renewal metadata on %s", async (server, productId) => {
    const { planId, ...annual } = HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1;
    const plus = HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.find(plan => plan.id === planId);
    if (!plus) throw new Error("Missing Plus catalog plan");
    const config = {
        ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
        plans: [{ ...plus, prices: [{ ...annual, polarProductId: productId }] }],
    };
    const env = { POLAR_ACCESS_TOKEN: "test-token", POLAR_SERVER: server };
    const verify = async (interval: string, count: number, metadata: Record<string, string> = { happier_kind: "plus", happier_interval: "year" }) => {
        const getProduct = vi.fn<typeof fetch>(async input => {
            expect(new URL(String(input)).pathname).toBe(`/v1/products/${productId}`);
            return Response.json({
                id: productId, metadata, is_archived: false, recurring_interval: interval, recurring_interval_count: count,
                prices: [{ amount_type: "fixed", is_archived: false, price_currency: annual.currency, price_amount: annual.amountMinor }],
            });
        });
        try {
            await verifyCloudPolarPrices(env, { config, voice: null, vault: null }, getProduct);
        } finally {
            expect(getProduct).toHaveBeenCalledTimes(1);
        }
    };
    await expect(verify("year", 1)).resolves.toBeUndefined();
    await expect(verify("month", 12)).rejects.toMatchObject({ code: "cloud_polar_price_mismatch" });
    await expect(verify("year", 2)).rejects.toMatchObject({ code: "cloud_polar_price_mismatch" });
    await expect(verify("year", 1, {})).rejects.toMatchObject({ code: "cloud_provider_products_invalid" });
    await expect(verify("year", 1, { happier_kind: "pro", happier_interval: "year" })).rejects.toMatchObject({ code: "cloud_provider_products_invalid" });
    await expect(verify("year", 1, { happier_kind: "plus", happier_interval: "month" })).rejects.toMatchObject({ code: "cloud_provider_products_invalid" });
});

it.each([
    ["monthly", "month", {}],
    ["monthly", "month", { happier_kind: "supporter", happier_interval: "year" }],
    ["once", null, { happier_kind: "plus" }],
] as const)("checks the %s Supporter product metadata", async (kind, interval, wrongMetadata) => {
    const supporter = HAPPIER_CLOUD_PLANS_CONFIG_V1.supporter!;
    const productId = "160d15a4-5c0c-45aa-9076-4e280c57c6bd";
    const config = {
        ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
        supporter: { ...supporter, polarProductIds: { [kind]: productId } },
    };
    const env = { POLAR_ACCESS_TOKEN: "test-token", POLAR_SERVER: "sandbox" };
    const product = {
        id: productId, is_archived: false, recurring_interval: interval, recurring_interval_count: interval ? 1 : null,
        prices: [{ amount_type: "custom", is_archived: false, price_currency: supporter.currency, minimum_amount: supporter.minimumMinor }],
    };
    const getProduct = vi.fn<typeof fetch>(async input => {
        expect(new URL(String(input)).pathname).toBe(`/v1/products/${productId}`);
        return Response.json({ ...product, metadata: { happier_kind: "supporter" } });
    });
    await expect(verifyCloudPolarPrices(env, { config, voice: null, vault: null }, getProduct)).resolves.toBeUndefined();
    expect(getProduct).toHaveBeenCalledTimes(1);
    getProduct.mockResolvedValueOnce(Response.json({ ...product, metadata: wrongMetadata }));
    await expect(verifyCloudPolarPrices(env, { config, voice: null, vault: null }, getProduct))
        .rejects.toMatchObject({ code: "cloud_provider_products_invalid" });
    expect(getProduct).toHaveBeenCalledTimes(2);
});

it("makes no product requests without configured products", async () => {
    const getProduct = vi.fn<typeof fetch>();
    await expect(verifyCloudPolarPrices(
        { POLAR_ACCESS_TOKEN: "test-token", POLAR_SERVER: "sandbox" },
        { config: HAPPIER_CLOUD_PLANS_CONFIG_V1, voice: null, vault: null },
        getProduct,
    )).resolves.toBeUndefined();
    expect(getProduct).not.toHaveBeenCalled();
});
