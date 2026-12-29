import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AccountPlanResponseV1Schema, BILLING_PLAN_CHANGE_PATH_V1 } from "@happier-dev/protocol";
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createPolarClient } from "@/app/billing/polarClient";
import { reconcileBillingForRef } from "@/app/billing/reconcileBilling";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import { admitHostedIngressEventInTx, admitRegisteredPersistentMachineInTx } from "./accountPlanEntitlement";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { assertCloudBillingStartup, verifyCloudPolarPrices } from "./assertCloudBillingStartup";
import { readPlansConfig } from "./plansConfig";
import { registerPublicPlansRoute } from "./registerPublicPlansRoute";
import { registerAccountPlanRoute } from "./registerAccountPlanRoute";

const catalog = HAPPIER_CLOUD_PLANS_CATALOG_V1;
const productId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const planPrices = catalog.config.plans.flatMap(({ id: planId, prices }) =>
    prices.filter(price => price.amountMinor > 0).map(({ interval }) => ({ planId, interval })));
const polar = {
    planPrices: planPrices.map((price, index) => ({ ...price, productId: productId(index + 1) })),
    teamSeat: productId(20),
    supporter: { monthly: productId(21), once: productId(22) },
    alwaysOn: { managedServers: productId(23), serverMonitors: productId(24) },
};
const store = {
    planPrices: planPrices.map(price => ({
        ...price, offeringId: price.planId,
        productIds: { appStore: `dev.happier.app.${price.planId}.monthly`, playStore: `${price.planId}:monthly` },
    })),
    supporterOfferingId: "supporter_once",
};

const validCloudEnv = {
    HAPPIER_PLANS__CONFIG: "cloud",
    POLAR_ACCESS_TOKEN: "fixture-token",
    POLAR_WEBHOOK_SECRET: "fixture-webhook",
    HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ polar }),
};

function read(overlay: unknown, providers: NodeJS.ProcessEnv = { POLAR_ACCESS_TOKEN: "fixture-token" }) {
    return readPlansConfig({
        ...providers,
        HAPPIER_PLANS__CONFIG: "cloud",
        HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify(overlay),
    });
}

describe("Cloud deployment product mappings", () => {
    it("binds the yearly price only to Plus and only for Polar", () => {
        const providers = { POLAR_ACCESS_TOKEN: "fixture-token", REVENUECAT_SECRET_KEY: "fixture-key" };
        const binding = { planId: "plus", interval: "year", productId: productId(25) };
        const result = read({ polar: { ...polar, planPrices: [...polar.planPrices, binding] }, store }, providers);
        const prices = result.ok ? result.config?.plans.find(plan => plan.id === "plus")?.prices : [];
        expect(prices?.find(price => price.interval === "year")).toEqual({
            interval: "year", amountMinor: 6900, currency: "usd", polarProductId: binding.productId,
        });
        expect(read({ polar: { ...polar, planPrices: [...polar.planPrices, { ...binding, planId: "pro" }] }, store }, providers))
            .toMatchObject({ ok: false, code: "cloud_provider_products_unknown" });
        const yearlyStore = { ...store.planPrices[0], planId: "plus", interval: "year" };
        expect(read({ polar, store: { ...store, planPrices: [...store.planPrices, yearlyStore] } }, providers))
            .toMatchObject({ ok: false, code: "cloud_provider_products_unknown" });
    });

    it("binds paid plan prices, Team, Supporter and add-ons without changing the catalog", () => {
        const result = read({ polar, store }, { POLAR_ACCESS_TOKEN: "fixture-token", REVENUECAT_SECRET_KEY: "fixture-key" });
        expect(result.ok).toBe(true);
        if (!result.ok || !result.config) throw new Error("Missing bound catalog");
        const { plans, teams, supporter, alwaysOn } = result.config;
        expect(plans.flatMap(plan => plan.prices)).toEqual(catalog.config.plans.flatMap(plan => plan.prices)
            .map((price, index) => ({
                ...price, polarProductId: polar.planPrices[index].productId,
                storeProductIds: store.planPrices[index].productIds, storeOfferingId: store.planPrices[index].offeringId,
            })));
        expect(plans.map(plan => plan.limits)).toEqual(catalog.config.plans.map(plan => plan.limits));
        expect(teams).toEqual({ ...catalog.config.teams, polarProductId: polar.teamSeat });
        expect(supporter).toEqual({ ...catalog.config.supporter, polarProductIds: polar.supporter, storeOfferingId: store.supporterOfferingId });
        expect(alwaysOn?.managedServers).toEqual({
            polarProductId: polar.alwaysOn.managedServers, amountMinor: catalog.addOns.extraManagedServer.amountMinor,
        });
        expect(alwaysOn?.serverMonitors).toEqual({
            polarProductId: polar.alwaysOn.serverMonitors, amountMinor: catalog.addOns.extraServerMonitors.amountMinor,
        });
        expect(catalog.config.plans.flatMap(plan => plan.prices).every(price => price.polarProductId === undefined)).toBe(true);
    });

    it.each([
        ["missing binding", { polar: { ...polar, planPrices: polar.planPrices.slice(1) } }, "cloud_provider_products_missing"],
        ["duplicate identity", { polar: { ...polar, planPrices: [...polar.planPrices, polar.planPrices[0]] } }, "cloud_provider_products_duplicate"],
        ["duplicate product", { polar: { ...polar, teamSeat: polar.supporter.once } }, "cloud_provider_products_duplicate"],
        ["unknown price identity", { polar: { ...polar, planPrices: [...polar.planPrices, { ...polar.planPrices[0], planId: "other" }] } }, "cloud_provider_products_unknown"],
        ["commercial override", { polar: { ...polar, planPrices: polar.planPrices.map(price => ({ ...price, amountMinor: 1 })) } }, "cloud_provider_products_invalid"],
        ["unexpected provider", { polar, store }, "cloud_provider_products_unknown"],
    ])("refuses %s", (_label, overlay, code) => {
        expect(read(overlay)).toMatchObject({ ok: false, code });
    });

    it("requires a product ID for both stores", () => {
        const [first, ...others] = store.planPrices;
        const productIds = { appStore: first.productIds.appStore };
        expect(read({ store: { ...store, planPrices: [{ ...first, productIds }, ...others] } }, {
            REVENUECAT_SECRET_KEY: "fixture-key",
        })).toMatchObject({ ok: false, code: "cloud_provider_products_invalid" });
    });

    it.each(["appStore", "playStore"] as const)("refuses duplicate %s product IDs", platform => {
        const [first, second, ...others] = store.planPrices;
        const productIds = { ...second.productIds, [platform]: first.productIds[platform] };
        expect(read({ store: { ...store, planPrices: [first, { ...second, productIds }, ...others] } }, {
            REVENUECAT_SECRET_KEY: "fixture-key",
        })).toMatchObject({ ok: false, code: "cloud_provider_products_duplicate" });
    });

    it("refuses a shared plan and Supporter store offering", () => {
        expect(read({ store: { ...store, supporterOfferingId: store.planPrices[0].offeringId } }, {
            REVENUECAT_SECRET_KEY: "fixture-key",
        })).toMatchObject({ ok: false, code: "cloud_provider_products_duplicate" });
    });

    it("leaves unbound and self-hosted catalog reads available", () => {
        expect(readPlansConfig({ HAPPIER_PLANS__CONFIG: "cloud" })).toEqual({ ok: true, config: catalog.config });
        expect(readPlansConfig({ HAPPIER_PLANS__PROVIDER_PRODUCTS: "ignored" })).toEqual({ ok: true, config: null });
    });

    it("admits finite and closed subscriber intake policy at Cloud startup without changing allowance protection", () => {
        const baseline = {
            HAPPIER_PLANS__CONFIG: "cloud",
            POLAR_ACCESS_TOKEN: "fixture-token",
            POLAR_WEBHOOK_SECRET: "fixture-webhook",
            HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ polar }),
        };
        const subscriberCaps = { plans: { plus: 0, pro: null }, team: 2 };
        const overrideEnv = (active: object) => ({
            ...baseline,
            HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: { subscriberCaps, ...active } }),
        });
        expect(() => assertCloudBillingStartup(overrideEnv({}))).not.toThrow();
        expect(readPlansConfig(overrideEnv({}))).toMatchObject({
            ok: true, config: {
                plans: expect.arrayContaining([expect.objectContaining({
                    id: "plus", maxActiveSubscribers: 0,
                    prices: expect.arrayContaining([expect.objectContaining({ polarProductId: polar.planPrices[0].productId })]),
                })]),
                teams: { polarProductId: polar.teamSeat, maxActiveSubscribers: 2 },
            },
        });
        for (const invalid of [{ plans: { missing: 2 } }, { plans: { plus: -1 } }, { team: 0.1 }]) {
            expect(() => assertCloudBillingStartup(overrideEnv({ subscriberCaps: invalid })))
                .toThrow(expect.objectContaining({ code: "invalid_plans_overrides" }));
        }
        expect(() => assertCloudBillingStartup(overrideEnv({ graceDays: 0 })))
            .toThrow(expect.objectContaining({ code: "plan_lowering_notice_required" }));
    });

    it("refuses live Cloud startup without Polar even when a store mapping is present", () => {
        expect(() => assertCloudBillingStartup({
            HAPPIER_PLANS__CONFIG: "cloud",
            REVENUECAT_SECRET_KEY: "fixture-key",
            HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ store }),
        })).toThrow(expect.objectContaining({ code: "cloud_polar_credentials_missing" }));
    });

    it("refuses a Polar deployment that can open checkout but cannot verify webhooks", () => {
        expect(() => assertCloudBillingStartup({
            HAPPIER_PLANS__CONFIG: "cloud",
            POLAR_ACCESS_TOKEN: "fixture-token",
            HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ polar }),
        })).toThrow(expect.objectContaining({ code: "cloud_polar_credentials_missing" }));
    });

    it("refuses a configured Voice Pack ID that is also a plan price", () => {
        const env = {
            HAPPIER_PLANS__CONFIG: "cloud",
            POLAR_ACCESS_TOKEN: "fixture-token",
            POLAR_WEBHOOK_SECRET: "fixture-webhook",
            HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ polar }),
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({
                v: 1, packs: [{ ...catalog.addOns.voicePack, polarProductId: polar.planPrices[0].productId }],
            }),
        };
        expect(() => assertCloudBillingStartup(env)).toThrow(expect.objectContaining({ code: "cloud_provider_products_duplicate" }));
    });

    it.each([
        { values: { graceDays: catalog.config.graceDays - 1 }, field: "graceDays" },
        { values: { plans: { pro: { pinnedSessions: 0 } } }, field: "plans.pro.limits.pinnedSessions" },
        { values: { plans: { pro: { toolOutputRetentionDays: 1 } } }, field: "plans.pro.limits.toolOutputRetentionDays" },
        { values: { plans: { pro: { serverMonitorProbesPerMonth: 0 } } }, field: "plans.pro.limits.serverMonitorProbesPerMonth" },
    ])("refuses a Cloud deployment reduction of $field before any provider I/O", ({ values, field }) => {
        const check = () => assertCloudBillingStartup({
            ...validCloudEnv,
            HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: values }),
        });
        expect(check).toThrow(expect.objectContaining({ code: "plan_lowering_notice_required", field }));
    });

    it("refuses a live Polar product that would charge a different plan price", async () => {
        const wanted = polar.planPrices[0];
        const fetchedProducts: string[] = [];
        const fetchImpl: typeof fetch = async (input, init) => {
            const path = new URL(String(input)).pathname;
            fetchedProducts.push(path);
            expect(new Headers(init?.headers).get("Polar-Version")).toBe("2026-10");
            return Response.json({
                id: path.split("/").at(-1), is_archived: false, recurring_interval: "month", recurring_interval_count: 1,
                prices: [{ amount_type: "fixed", is_archived: false, price_currency: "usd", price_amount: 1 }],
            });
        };
        await expect(verifyCloudPolarPrices(validCloudEnv, assertCloudBillingStartup(validCloudEnv), fetchImpl))
            .rejects.toMatchObject({ code: "cloud_polar_price_mismatch" });
        expect(fetchedProducts).toContain(`/v1/products/${wanted.productId}`);
    });

    it("allows reverting a deployment increase back to the catalog value", () => {
        for (const graceDays of [catalog.config.graceDays + 5, catalog.config.graceDays]) {
            expect(() => assertCloudBillingStartup({
                ...validCloudEnv,
                HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: { graceDays } }),
            })).not.toThrow();
        }
    });

    it("refuses deployment-authored scheduled reductions and admits a stored editor schedule", () => {
        const document = JSON.stringify({
            v: 1, active: {},
            scheduled: { effectiveAt: "2099-01-01T00:00:00.000Z", values: { graceDays: catalog.config.graceDays - 1 } },
        });
        const env = { ...validCloudEnv, HAPPIER_PLANS__OVERRIDES: document };
        expect(() => assertCloudBillingStartup(env)).toThrow(expect.objectContaining({
            code: "plan_lowering_notice_required", field: "graceDays",
        }));
        expect(() => assertCloudBillingStartup(env, validCloudEnv)).not.toThrow();
    });

});

describe("Cloud deployment product mappings at checkout", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-cloud-provider-products-",
            initAuth: false, initEncrypt: false, initFiles: false,
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("quotes the allowances a paid Team seat actually admits on Cloud", async () => {
        const env = {
            ...validCloudEnv,
            HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__MACHINES_ROLLOUT_MODE: "enforce",
        };
        Object.assign(process.env, env);
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const now = new Date();
        const team = await db.team.create({
            data: { name: "One paid seat", paidSeats: 1, planEndsAt: new Date(now.getTime() + 86_400_000) },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "owner" } });

        const admitted = await inTx(async tx => {
            await tx.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
            return {
                machines: await admitRegisteredPersistentMachineInTx(tx, { accountId: account.id, registeredSlotDelta: 1, env, now }),
                ingress: await admitHostedIngressEventInTx(tx, { accountId: account.id, env, now, requestedEvents: 10_000 }),
                overIngress: await admitHostedIngressEventInTx(tx, { accountId: account.id, env, now }),
            };
        });
        expect(admitted.machines).toEqual({ ok: true, allowance: { kind: "limited", value: 25 } });
        expect(admitted.ingress).toEqual({ ok: true, allowance: { kind: "limited", value: 10_000 } });
        expect(admitted.overIngress).toMatchObject({ ok: false, error: "hosted_ingress_events_limit", limit: 10_000 });

        await withAuthenticatedTestApp(registerAccountPlanRoute, async app => {
            const response = await app.inject({
                method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": account.id },
            });
            expect(response.statusCode).toBe(200);
            const plan = AccountPlanResponseV1Schema.parse(response.json());
            expect(plan.plan?.via).toBe("team");
            expect(plan.supporter.active).toBe(false);
            expect(plan.offers?.teams?.seatPrices).toHaveLength(1);
            expect(plan.offers?.teams).toMatchObject({
                paidSeatLimits: {
                    registeredPersistentMachinesMax: 25,
                    hostedIngressEventsPerMonth: 10_000,
                    hostedAnalyticsEventsPerMonth: 500_000,
                },
            });
        });
    });

    it("projects reconciled payer occupancy and refuses only new intake when full", async () => {
        harness.resetEnv();
        const env = {
            HAPPIER_PLANS__CONFIG: "cloud",
            POLAR_ACCESS_TOKEN: "fixture-token",
            POLAR_WEBHOOK_SECRET: "fixture-webhook",
            HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ polar }),
            HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: { subscriberCaps: { plans: { plus: 1, pro: 0 }, team: 0 } } }),
        };
        Object.assign(process.env, env);
        const [subscriber, applicant] = await Promise.all([
            db.account.create({ data: { encryptionMode: "plain" } }),
            db.account.create({ data: { encryptionMode: "plain" } }),
        ]);
        const plus = polar.planPrices.find(price => price.planId === "plus")!;
        const periodEnd = new Date(Date.now() + 86400000).toISOString();
        let status: string | null = null;
        let currentProductId = plus.productId;
        let created = 0;
        let endsAtPeriodEnd = true;
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            // Choosing the product of a plan that is set to end keeps that plan.
            if (url.pathname === "/v1/subscriptions/plus-sub") {
                expect([init?.method, JSON.parse(String(init?.body))]).toEqual(["PATCH", { cancel_at_period_end: false }]);
                endsAtPeriodEnd = false;
                return Response.json({ id: "plus-sub", status });
            }
            if (url.pathname === "/v1/subscriptions/") {
                const items = status && url.searchParams.get("metadata[reference_id]") === subscriber.id
                    ? [{ id: "plus-sub", status, product_id: currentProductId, recurring_interval: "month",
                        current_period_end: periodEnd, cancel_at_period_end: endsAtPeriodEnd }] : [];
                return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
            }
            if (url.pathname === "/v1/orders/") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
            expect(url.pathname).toBe("/v1/checkouts/");
            created += 1;
            return Response.json({ url: "https://buy.polar.sh/demo" });
        };
        const provider = createPolarClient({
            accessToken: "fixture-token", baseUrl: "https://api.polar.sh", webhookSecret: null,
        }, fetchImpl);
        try {
            await withAuthenticatedTestApp(app => {
                billingRoutes(app, { env, fetchImpl });
                registerPublicPlansRoute(app);
                registerAccountPlanRoute(app);
            }, async app => {
                const checkout = (accountId: string, planId: string) => app.inject({
                    method: "POST", url: "/v1/billing/checkout", headers: { "x-test-user-id": accountId },
                    payload: { product: `plan:${planId}:month` },
                });
                const changePlan = (planId: string) => app.inject({
                    method: "POST", url: BILLING_PLAN_CHANGE_PATH_V1, headers: { "x-test-user-id": subscriber.id },
                    payload: { offerId: planId, renewalShown: true,
                        reviewedSource: { subscriptionId: "plus-sub", planId: "plus", interval: "month",
                            endsAt: Date.parse(periodEnd), renews: false } },
                });
                expect((await checkout(applicant.id, "plus")).statusCode).toBe(200);
                expect((await checkout(applicant.id, "plus")).statusCode).toBe(200);
                status = "trialing";
                await reconcileBillingForRef(subscriber.id, { env, polar: provider });
                const normal = await app.inject("/v1/plans");
                expect(normal.headers["cache-control"]).toContain("max-age=3600");
                expect(normal.json().plans[0]).not.toHaveProperty("full");
                const availability = await app.inject("/v1/plans?availability=true");
                expect(availability.headers["cache-control"]).toBe("no-store");
                expect(availability.json().plans).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: "plus", full: true }),
                ]));
                const signedIn = await app.inject({
                    method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": applicant.id },
                });
                expect(signedIn.statusCode).toBe(200);
                expect(signedIn.json().offers).toMatchObject({
                    plans: expect.arrayContaining([expect.objectContaining({ id: "plus", full: true })]),
                    teams: { full: true },
                });
                expect(signedIn.json().offers.plans.find((offer: { id: string }) => offer.id === "plus"))
                    .not.toHaveProperty("maxActiveSubscribers");
                const currentSubscriber = await app.inject({
                    method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": subscriber.id },
                });
                expect(currentSubscriber.statusCode).toBe(200);
                expect(currentSubscriber.json().offers.plans).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: "plus", full: false }),
                    expect.objectContaining({ id: "pro", full: true }),
                ]));
                const refused = await checkout(applicant.id, "plus");
                expect(refused.statusCode).toBe(409);
                expect(refused.json()).toEqual({ error: "plan_capacity_reached" });
                const upgrade = await changePlan("pro");
                expect(upgrade.statusCode).toBe(409);
                expect(upgrade.json()).toEqual({ error: "plan_capacity_reached" });
                const resumed = await changePlan("plus");
                expect(resumed.statusCode).toBe(200);
                expect(resumed.json()).toEqual({ status: "changed" });
                expect(endsAtPeriodEnd).toBe(false);
                expect(created).toBe(2);

                status = "past_due";
                await reconcileBillingForRef(subscriber.id, { env, polar: provider });
                expect((await checkout(applicant.id, "plus")).statusCode).toBe(200);
                expect(created).toBe(3);

                status = "active";
                currentProductId = polar.planPrices.find(price => price.planId === "pro")!.productId;
                await reconcileBillingForRef(subscriber.id, { env, polar: provider });
                process.env.HAPPIER_PLANS__OVERRIDES = JSON.stringify({ v: 1, active: { subscriberCaps: { plans: { plus: 0, pro: 0 } } } });
                const downgrading = await app.inject({
                    method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": subscriber.id },
                });
                expect(downgrading.statusCode).toBe(200);
                expect(downgrading.json().offers.plans).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: "plus", full: false }),
                ]));
            });
        } finally {
            harness.resetEnv();
        }
    });

    it("only sends the deployment's configured product to Polar checkout", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const checkouts: unknown[] = [];
        const fetchImpl: typeof fetch = async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
            expect(path).toBe("/v1/checkouts/");
            checkouts.push(JSON.parse(String(init?.body)));
            return Response.json({ url: "https://buy.polar.sh/demo" });
        };
        const wanted = polar.planPrices[0];
        const checkout = (binding: string | undefined, expected: { status: number; body: object }) =>
            withAuthenticatedTestApp(app => billingRoutes(app, { env: {
                HAPPIER_PLANS__CONFIG: "cloud",
                POLAR_ACCESS_TOKEN: "fixture-token",
                HAPPIER_PLANS__PROVIDER_PRODUCTS: binding,
            }, fetchImpl }), async app => {
                const response = await app.inject({
                    method: "POST", url: "/v1/billing/checkout",
                    headers: { "x-test-user-id": account.id },
                    payload: { product: `plan:${wanted.planId}:${wanted.interval}` },
                });
                expect(response.statusCode).toBe(expected.status);
                expect(response.json()).toEqual(expected.body);
            });
        await checkout(undefined, { status: 404, body: { error: "checkout_unavailable" } });
        expect(checkouts).toHaveLength(0);
        await checkout(JSON.stringify({ polar }), { status: 200, body: { url: "https://buy.polar.sh/demo" } });
        expect(checkouts).toEqual([expect.objectContaining({ products: [wanted.productId] })]);
    });
});
