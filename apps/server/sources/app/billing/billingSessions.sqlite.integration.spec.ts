import { createHmac, randomUUID } from "node:crypto";
import { HomeBillingPlanSetResultV1Schema } from "@happier-dev/protocol/home/governance";
import { BILLING_PLAN_CANCEL_PATH_V1, BILLING_PLAN_CHANGE_PATH_V1, BillingPlanChangeResultV1Schema } from "@happier-dev/protocol/plans/accountPlanV1";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { registerHomeBillingRoutes } from "@/app/api/routes/home/homeBillingRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { registerHomePlanEditorRoutes } from "@/app/plans/registerHomePlanEditorRoutes";
import { registerPublicPlansRoute } from "@/app/plans/registerPublicPlansRoute";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { billingRoutes } from "./registerBillingRoutes";
import { cancelPolarAccountPlanSubscription } from "./accountPlanSubscription";
import { createPolarClient } from "./polarClient";
import { readPlansConfig } from "@/app/plans/plansConfig";
import { writeSubscriberTermsInTx } from "./subscriberIntake";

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
            prices: [
                { interval: "month", amountMinor: 1200, currency: "usd", polarProductId: productId },
            ],
        }],
        supporter: {
            suggestedMonthlyMinor: 500, minimumMinor: 300, currency: "usd",
            presets: { monthly: [500], once: [500] }, polarProductIds: { once: productId },
        },
    }),
};

describe("authenticated billing sessions", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-billing-sessions-" }); }, 120_000);
    beforeEach(() => { harness.resetEnv(); });
    afterAll(async () => { await harness?.close(); });

    it.each(["checkout", "upgrade"] as const)("uses the cap in force after Polar preflight for a new %s", async entry => {
        const lowerProductId = "897b5f06-d925-45a8-8de7-af2815372d01";
        const baseline = readPlansConfig(env);
        if (!baseline.ok || !baseline.config) throw new Error("Missing test plans configuration");
        const [plus] = baseline.config.plans;
        const lower = { ...plus, id: "entry", name: "Entry", prices: [
            { interval: "month", amountMinor: 300, currency: "usd", polarProductId: lowerProductId },
        ] };
        harness.resetEnv({
            ...env,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...baseline.config, plans: [lower, plus] }),
            HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__OVERRIDES: undefined,
            HAPPIER_PLANS_REBUILD_HOOK_URL: undefined,
        });
        const buyer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const occupied = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
        await inTx(tx => writeSubscriberTermsInTx(tx, "account", occupied.id, [{ planId: "plus", endsAt: null }], { plan: null, endedAt: null }, new Date()));
        const subscription = {
            id: "active-entry", status: "active", product_id: lowerProductId, recurring_interval: "month",
            recurring_interval_count: 1, current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
            metadata: { reference_id: buyer.id },
        };
        let applyCap: (() => Promise<void>) | undefined;
        let applied = false;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/") {
                const apply = applyCap;
                applyCap = undefined;
                await apply?.();
                const items = entry === "upgrade" ? [subscription] : [];
                return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            if (path === "/v1/checkouts/" && init?.method === "POST") return Response.json({ url: checkoutUrl });
            if (init?.method === "PATCH") return Response.json({ ...subscription, product_id: productId });
            return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
        });
        let occupancyReads = 0;
        const stop = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === "PlanSubscriberOccupancy" && action === "groupBy") occupancyReads++;
        } });
        try {
            await withAuthenticatedTestApp(app => {
                billingRoutes(app, { fetchImpl });
                registerHomePlanEditorRoutes(app);
            }, async app => {
                applyCap = async () => {
                    const edit = await app.inject({
                        method: "POST",
                        url: homeDomainActionPathForMethod("home.plans.editor.apply", "POST"),
                        headers: { "x-test-user-id": owner.id },
                        payload: { expectedRevision: 0, changes: [{ path: "plans.plus.maxActiveSubscribers", value: 1 }] },
                    });
                    expect.soft(edit.statusCode, edit.body).toBe(200);
                    applied = edit.statusCode === 200;
                };
                const route = entry === "upgrade"
                    ? { url: BILLING_PLAN_CHANGE_PATH_V1, payload: { offerId: "plus", reviewedSource: {
                        subscriptionId: subscription.id, planId: "entry", interval: "month",
                        endsAt: Date.parse(subscription.current_period_end), renews: true,
                    } } }
                    : { url: "/v1/billing/checkout", payload: { product: "plan:plus:month" } };
                const result = await app.inject({ method: "POST", headers: { "x-test-user-id": buyer.id }, ...route });
                expect(applied).toBe(true);
                expect.soft(result.statusCode, result.body).toBe(409);
                expect.soft(result.json()).toEqual({ error: "plan_capacity_reached" });
                expect.soft(occupancyReads).toBe(1);
                expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")).toHaveLength(0);
            });
        } finally {
            stop();
            await inTx(tx => writeSubscriberTermsInTx(tx, "account", occupied.id, [], { plan: null, endedAt: null }, new Date()));
            await db.homeSettings.deleteMany({ where: { id: "home" } });
            await db.account.deleteMany({ where: { id: { in: [buyer.id, occupied.id, owner.id] } } });
        }
    });

    it("starts no purchase from an offer that was loaded before its feature was turned off", async () => {
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/checkouts/" && init?.method === "POST") return Response.json({ url: checkoutUrl });
            if (path === "/v1/customer-sessions/") return Response.json({ customer_portal_url: portalUrl });
            return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
        });
        const post = async (url: string, payload: object = {}) => {
            let reply = { statusCode: 0, body: "", json: (): unknown => undefined };
            await withAuthenticatedTestApp(app => billingRoutes(app, { fetchImpl }), async app => {
                reply = await app.inject({ method: "POST", url, headers, payload });
            });
            return reply;
        };
        const checkout = (product: string) => post("/v1/billing/checkout", {
            product, returnUrl: "https://app.happier.dev/settings/plan", ...(product.startsWith("supporter") && { amountCents: 500 }),
        });

        harness.resetEnv({ ...env, HAPPIER_FEATURE_PLANS__ENABLED: "false" });
        const refused = await checkout("plan:plus:month");
        expect.soft(refused.statusCode, refused.body).toBe(404);
        expect.soft(refused.json()).toEqual({ error: "checkout_unavailable" });
        const change = await post(BILLING_PLAN_CHANGE_PATH_V1, { offerId: "plus" });
        expect.soft(change.json()).toEqual({ error: "plan_change_unavailable" });
        expect(fetchImpl).not.toHaveBeenCalled();
        // Supporter has its own switch, and a paying person can still open the portal.
        expect((await checkout("supporter:once")).statusCode).toBe(200);
        expect((await post("/v1/billing/portal")).json()).toEqual({ url: portalUrl });

        harness.resetEnv({ ...env, HAPPIER_FEATURE_SUPPORTER__ENABLED: "false" });
        expect((await checkout("supporter:once")).json()).toEqual({ error: "checkout_unavailable" });
        expect((await checkout("plan:plus:month")).statusCode).toBe(200);
    });

    it("opens Voice Pack checkout without reading Voice usage or credits", async () => {
        const voicePackProduct = "897b5f06-d925-45a8-8de7-af2815372d03";
        const plans = readPlansConfig(env);
        if (!plans.ok || !plans.config) throw new Error("Missing test plans configuration");
        harness.resetEnv({
            ...env,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...plans.config, plans: plans.config.plans.map(plan => ({
                ...plan, limits: { ...plan.limits, voiceMinutesPerMonth: 60 },
            })) }),
            POLAR_WEBHOOK_SECRET: "fixture-whsec",
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
                { minutes: 200, polarProductId: voicePackProduct, amountMinor: 1200, currency: "usd" },
            ] }),
            VOICE_BRIDGE_WS_URL: undefined,
            VOICE_BRIDGE_SIGNING_SECRET: "test-signing-secret",
            VOICE_BRIDGE_INTERNAL_SECRET: "test-internal-secret",
        });
        const account = await db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: "plain", plan: "plus", planSource: "polar",
            planEndsAt: new Date(Date.now() + 86_400_000),
        } });
        const checkoutId = randomUUID();
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            if (new URL(String(input)).pathname !== "/v1/checkouts/" || init?.method !== "POST") {
                throw new Error("Unexpected provider request");
            }
            expect(JSON.parse(String(init.body)).products).toEqual([voicePackProduct]);
            return Response.json({ url: checkoutUrl, id: checkoutId });
        });
        await withAuthenticatedTestApp(app => billingRoutes(app, { fetchImpl }), async app => {
            const openPack = () => app.inject({ method: "POST", url: "/v1/billing/checkout",
                headers: { "x-test-user-id": account.id },
                payload: { product: "voice_pack:200", returnUrl: "https://app.happier.dev/settings/plan" } });
            const unavailable = await openPack();
            expect(unavailable.statusCode, unavailable.body).toBe(503);
            expect(fetchImpl).not.toHaveBeenCalled();
            process.env.VOICE_BRIDGE_WS_URL = "wss://voice.example.test/v1/realtime";
            const meteringReads: string[] = [];
            const stop = observeSqliteRequests({ before: ({ model, rawSql }) => {
                if (model === "UsageGrant" || model === "VoicePackCreditEntry") meteringReads.push(model);
                if (rawSql?.includes('"VoiceConversation"') || rawSql?.includes('"VoiceSessionLease"')) meteringReads.push("voice usage");
            } });
            const allowed = await Promise.resolve(openPack()).finally(stop);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toEqual({ url: checkoutUrl, checkoutId });
            await db.account.update({ where: { id: account.id }, data: { planVoiceBillingBlocked: true } });
            const blocked = await openPack();
            expect(blocked.statusCode, blocked.body).toBe(404);
            expect(blocked.json()).toEqual({ error: "checkout_unavailable" });
            await db.account.update({ where: { id: account.id }, data: { planVoiceBillingBlocked: false } });
            process.env.HAPPIER_FEATURE_PLANS__ENABLED = "false";
            const turnedOff = await openPack();
            expect(turnedOff.statusCode, turnedOff.body).toBe(404);
            expect(fetchImpl).toHaveBeenCalledOnce();
            expect(meteringReads).toEqual([]);
        });
    });

    it("opens yearly Plus only on the web with a mapped Polar product", async () => {
        const yearlyProductId = "160d15a4-5c0c-45aa-9076-4e280c57c6bf";
        const checkoutId = "26986242-df36-4f09-8c80-ede0d69891a3";
        const plans = JSON.parse(env.HAPPIER_PLANS__CONFIG);
        plans.plans[0].prices.push({ interval: "year", amountMinor: 6900, currency: "usd", polarProductId: yearlyProductId });
        const on = { ...env, HAPPIER_PLANS__CONFIG: JSON.stringify(plans) };
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === "/v1/subscriptions/") return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            if (pathname === "/v1/checkouts/" && init?.method === "POST") {
                expect(JSON.parse(String(init.body)).products).toEqual([yearlyProductId]);
                return Response.json({ id: checkoutId, url: checkoutUrl });
            }
            return new Response(null, { status: 404 });
        });
        const request = { method: "POST", url: "/v1/billing/checkout", headers } as const;
        const web = { product: "plan:plus:year", returnUrl: "https://app.happier.dev/settings/plan" };
        await withAuthenticatedTestApp(app => billingRoutes(app, { env, fetchImpl }), async app => {
            expect((await app.inject({ ...request, payload: web })).statusCode).toBe(404);
            expect(fetchImpl).not.toHaveBeenCalled();
        });
        await withAuthenticatedTestApp(app => billingRoutes(app, { env: on, fetchImpl }), async app => {
            expect((await app.inject({ ...request, payload: { ...web, product: "plan:pro:year" } })).statusCode).toBe(404);
            expect((await app.inject({ ...request, payload: { ...web, product: "plan:plus:quarter" } })).statusCode).toBe(404);
            const native = await app.inject({ ...request, payload: { ...web, returnUrl: "happier://settings/plan" } });
            expect(native.statusCode).toBe(400);
            expect(native.json()).toEqual({ error: "web_checkout_required" });
            expect(fetchImpl).not.toHaveBeenCalled();
            let occupancyReads = 0;
            const stop = observeSqliteRequests({ before: ({ model, action }) => {
                if (model === "PlanSubscriberOccupancy" && action === "groupBy") occupancyReads++;
            } });
            try {
                const result = await app.inject({ ...request, payload: web });
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toEqual({ checkoutId, url: checkoutUrl });
                expect(occupancyReads).toBe(0);
            } finally {
                stop();
            }
        });
    });

    it("re-reads a signed dispute's order identity and retries unavailable provider reads", async () => {
        const key = Buffer.from("dispute-fixture-key");
        const webhookEnv = { POLAR_ACCESS_TOKEN: "fixture", POLAR_WEBHOOK_SECRET: `whsec_${key.toString("base64")}` };
        const fetchImpl = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ id: "order-provider", created_at: "2026-12-03T00:00:00Z", status: "paid",
                metadata: { reference_id: accountId }, customer: { external_id: accountId } }))
            .mockResolvedValueOnce(new Response(null, { status: 503 }));
        const body = JSON.stringify({ type: "dispute.updated", data: { id: "dispute-event", order_id: "order-provider", status: "lost",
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
            const dispute = await app.inject(request);
            expect(dispute.statusCode, dispute.body).toBe(200);
            expect(fetchImpl.mock.calls[0][0]).toBe("https://api.polar.sh/v1/orders/order-provider");
            const failed = await app.inject(request);
            expect(failed.statusCode).toBe(502);
            expect(failed.json()).toEqual({ error: "provider_unavailable" });
        });
    });

    it("rejects invalid Voice Pack checkout requests before contacting Polar", async () => {
        const fetchImpl = vi.fn<typeof fetch>();
        const packEnv = {
            POLAR_ACCESS_TOKEN: "test-token", POLAR_WEBHOOK_SECRET: "test-secret",
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
                { minutes: 200, polarProductId: productId, amountMinor: 1200, currency: "usd" },
            ] }),
        };
        const webPack = { product: "voice_pack:200", returnUrl: "https://app.happier.dev/settings/plan" };
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: packEnv, fetchImpl }), async (app) => {
            const checkout = { method: "POST", url: "/v1/billing/checkout", headers } as const;
            expect((await app.inject({ ...checkout, payload: { ...webPack, amountCents: 1 } })).statusCode).toBe(400);
            expect((await app.inject({ ...checkout, payload: { ...webPack, product: "voice_pack:500" } })).statusCode).toBe(404);
            for (const returnUrl of ["happier://settings/plan", undefined]) {
                const refusal = await app.inject({ ...checkout, payload: { product: webPack.product, returnUrl } });
                expect(refusal.statusCode).toBe(400);
                expect(refusal.json()).toEqual({ error: "web_checkout_required" });
            }
            expect((await app.inject({ method: "POST", url: checkout.url, payload: { product: "voice_pack:200" } })).statusCode).toBe(401);
            expect(fetchImpl).not.toHaveBeenCalled();
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: { ...packEnv, POLAR_WEBHOOK_SECRET: undefined }, fetchImpl }), async (app) => {
            expect((await app.inject({ method: "POST", url: "/v1/billing/checkout", headers, payload: webPack })).statusCode).toBe(503);
        });
    });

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

    it("rejects unmapped yearly checkout and uses an HTTP(S) success URL for native monthly checkout", async () => {
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/v1/subscriptions/" && (!init?.method || init.method === "GET")) {
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            if (url.pathname === "/v1/checkouts/" && init?.method === "POST") {
                return Response.json({ url: checkoutUrl });
            }
            return new Response("{}", { status: 404 });
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env, fetchImpl }), async (app) => {
            const checkout = { method: "POST", url: "/v1/billing/checkout", headers } as const;
            expect((await app.inject({ ...checkout, payload: { product: "plan:plus:year" } })).statusCode).toBe(404);
            expect((await app.inject({ ...checkout, payload: { product: "plan:pro:month" } })).statusCode).toBe(404);
            expect((await app.inject({ ...checkout, payload: { product: "plan:plus:month", amountCents: 1 } })).statusCode).toBe(400);
            const result = await app.inject({
                ...checkout, payload: { product: "plan:plus:month", returnUrl: "happier://settings/plan" },
            });
            expect(result.statusCode).toBe(200);
            const checkoutCall = fetchImpl.mock.calls.find(([input]) => new URL(String(input)).pathname === "/v1/checkouts/");
            expect(JSON.parse(String(checkoutCall?.[1]?.body))).toEqual({
                products: [productId], external_customer_id: accountId, metadata: { reference_id: accountId },
                success_url: "https://cloud.happier.dev/settings/plan",
            });
        });
    });

    it.each(["normal", "interrupted read", "second-client cancellation"] as const)("reconciles a confirmed plan change and respects cancellation (%s)", async (scenario) => {
        const interruptRead = scenario === "interrupted read";
        const entryProductId = "897b5f06-d925-45a8-8de7-af2815372d01";
        const periodEnd = new Date(Date.now() + 86_400_000);
        const member = await db.account.create({ data: {
            publicKey: `active-plan-switch-${scenario}`, plan: "entry", planSource: "polar", planEndsAt: periodEnd,
        } });
        const memberHeaders = { "x-test-user-id": member.id };
        const switchEnv = {
            POLAR_ACCESS_TOKEN: "test-token",
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, teams: null, supporter: null,
                plans: [
                    {
                        id: "entry", name: "Entry",
                        limits: { sessionRetentionDays: 90, subagentRetentionDays: 14, toolOutputRetentionDays: 14, pinnedSessions: 100, artifactStorageBytes: null },
                        prices: [{ interval: "month", amountMinor: 299, currency: "usd", polarProductId: entryProductId }],
                    },
                    {
                        id: "plus", name: "Plus",
                        limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: 30, pinnedSessions: 500, artifactStorageBytes: null },
                        prices: [{ interval: "month", amountMinor: 699, currency: "usd", polarProductId: productId }],
                    },
                ],
            }),
        };
        let currentProductId = entryProductId;
        let currentAmount = 299;
        let failOrderRead = false;
        const periodStart = new Date(Date.now() - 3 * 86_400_000).toISOString();
        const providerSubscription = () => ({
            id: "sub-live-entry", status: "active", product_id: currentProductId, recurring_interval: "month",
            recurring_interval_count: 1, amount: currentAmount, currency: "usd",
            started_at: periodStart, current_period_start: periodStart, current_period_end: periodEnd.toISOString(),
            cancel_at_period_end: ending, metadata: { reference_id: member.id }, customer: { external_id: member.id },
        });
        let ending = false;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/v1/subscriptions/" && (!init?.method || init.method === "GET")) {
                return Response.json({
                    items: [providerSubscription()],
                    pagination: { total_count: 1, max_page: 1 },
                });
            }
            if (url.pathname === "/v1/subscriptions/sub-live-entry" && init?.method === "PATCH") {
                const update = JSON.parse(String(init.body));
                if (typeof update.cancel_at_period_end === "boolean") {
                    ending = update.cancel_at_period_end;
                } else if (ending) {
                    return new Response("{}", { status: 422 });
                } else {
                    currentProductId = update.product_id;
                }
                if (currentProductId === productId) currentAmount = 699;
                return Response.json(providerSubscription());
            }
            if (url.pathname === "/v1/orders/") {
                if (failOrderRead) return new Response("{}", { status: 503 });
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            return new Response("{}", { status: 404 });
        });
        harness.resetEnv({ ...switchEnv, HAPPIER_FEATURE_PLANS__ENABLED: "true" });
        await withAuthenticatedTestApp(app => {
            billingRoutes(app, { env: switchEnv, fetchImpl });
            registerHomeBillingRoutes(app);
        }, async app => {
            const result = await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers: memberHeaders,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" },
            });
            expect.soft(result.statusCode, result.body).toBe(409);
            expect.soft(result.json()).toEqual({ error: "polar_subscription_active" });
            expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")).toEqual([]);
            expect(await db.account.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({ plan: "entry" });
            const shownSource = { subscriptionId: "sub-live-entry", planId: "entry", interval: "month",
                endsAt: periodEnd.getTime(), renews: true };
            const changePlan = (reviewedSource = shownSource) => app.inject({
                method: "POST", url: BILLING_PLAN_CHANGE_PATH_V1, headers: memberHeaders,
                payload: { offerId: "plus", reviewedSource },
            });
            if (scenario === "second-client cancellation") {
                const shown = await app.inject({
                    method: "GET", url: "/v1/billing/plan-switch/estimate?product=plan%3Aplus%3Amonth", headers: memberHeaders,
                });
                expect(shown.statusCode).toBe(200);
                const cancellation = await app.inject({
                    method: "POST", url: BILLING_PLAN_CANCEL_PATH_V1, headers: memberHeaders, payload: { subscriptionId: "sub-live-entry" },
                });
                expect(cancellation.json()).toEqual({ status: "scheduled" });
                const stale = await changePlan();
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: "plan_changed" });
                const providerUpdates = () => fetchImpl.mock.calls
                    .filter(([, init]) => init?.method === "PATCH")
                    .map(([, init]) => JSON.parse(String(init?.body)));
                expect(providerUpdates()).toEqual([{ cancel_at_period_end: true }]);
                expect(await db.account.findUniqueOrThrow({ where: { id: member.id } }))
                    .toMatchObject({ plan: "entry", planRenews: false });

                const confirmed = await app.inject({
                    method: "POST", url: BILLING_PLAN_CHANGE_PATH_V1, headers: memberHeaders,
                    payload: { offerId: "plus", renewalShown: true, reviewedSource: { ...shownSource, renews: false } },
                });
                expect(confirmed.statusCode, confirmed.body).toBe(200);
                expect(confirmed.json()).toEqual({ status: "changed" });
                expect(providerUpdates()).toEqual([
                    { cancel_at_period_end: true }, { cancel_at_period_end: false },
                    { product_id: productId, proration_behavior: "invoice" },
                ]);
                expect(await db.account.findUniqueOrThrow({ where: { id: member.id } }))
                    .toMatchObject({ plan: "plus", planRenews: true });
                return;
            }
            const subject = { subjectKind: "account", subjectId: member.id };
            const occupancy = () => db.planSubscriberOccupancy.findMany({ where: subject, orderBy: { planId: "asc" }, select: { planId: true, endsAt: true } });
            const periods = () => db.planSubscriberPeriod.findMany({ where: subject });
            if (interruptRead) {
                const restored = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: memberHeaders });
                expect(restored.statusCode, restored.body).toBe(200);
                expect(await occupancy()).toEqual([{ planId: "entry", endsAt: periodEnd }]);
                expect(await periods()).toMatchObject([{ planId: "entry", endedMonth: null }]);
                failOrderRead = true;
            }
            const first = await changePlan();
            if (interruptRead) {
                // Polar made the change; a failed read afterwards must not send the person to buy again.
                expect(first.statusCode, first.body).toBe(200);
                expect(first.json()).toEqual({ status: "changed" });
                expect(await db.account.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({ plan: "plus" });
                expect.soft(await occupancy()).toEqual([
                    { planId: "entry", endsAt: periodEnd }, { planId: "plus", endsAt: periodEnd },
                ]);
                expect.soft(await periods()).toEqual(expect.arrayContaining([
                    expect.objectContaining({ planId: "entry", endedByChange: true }),
                    expect.objectContaining({ planId: "plus", startedByChange: true, endedMonth: null }),
                ]));
                failOrderRead = false;
            }
            if (interruptRead) {
                const stale = await changePlan();
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: "plan_changed" });
            }
            const change = interruptRead ? await changePlan({ ...shownSource, planId: "plus" }) : first;
            expect(change.statusCode, change.body).toBe(200);
            expect(BillingPlanChangeResultV1Schema.parse(change.json())).toEqual({ status: interruptRead ? "unchanged" : "changed" });
            const writes = fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST" || init?.method === "PATCH");
            expect(writes.map(([input, init]) => ({
                path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)),
            }))).toEqual([{ path: "/v1/subscriptions/sub-live-entry", body: { product_id: productId, proration_behavior: "invoice" } }]);
            expect(await db.account.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({ plan: "plus", planSource: "polar" });
            // Polar reports the amount after a referral credit; the smaller plan is still the smaller one.
            currentAmount = 199;
            const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
            vi.stubGlobal("fetch", fetchImpl);
            try {
                const smaller = await app.inject({
                    method: "POST", url: homeDomainActionPathForMethod("home.billing.plan.set", "POST"),
                    headers: { "x-test-user-id": owner.id },
                    payload: { accountId: member.id, planId: "entry", effectiveAt: "now",
                        reviewedSource: { ...shownSource, planId: "plus" } },
                });
                expect(smaller.statusCode, smaller.body).toBe(200);
                expect(HomeBillingPlanSetResultV1Schema.parse(smaller.json())).toEqual({
                    kind: "polar", subscriptionId: "sub-live-entry", providerRecoveryNeeded: false,
                });
            } finally {
                vi.unstubAllGlobals();
            }
            const [, last] = fetchImpl.mock.calls.filter(([, init]) => init?.method === "PATCH").at(-1) ?? [];
            expect(JSON.parse(String(last?.body))).toEqual({ product_id: entryProductId, proration_behavior: "prorate" });
        });
    });

    it.each([
        { scenario: "Apple first", playFirst: false, secondTerm: "paid" },
        { scenario: "Play first", playFirst: true, secondTerm: "paid" },
        { scenario: "refunded Play term", playFirst: false, secondTerm: "refunded" },
        { scenario: "expired Play term", playFirst: true, secondTerm: "expired" },
    ] as const)("counts owned Store terms for a capped plan ($scenario)", async ({ playFirst, secondTerm }) => {
        const appleProduct = "dev.happier.app.plus.monthly";
        const playProduct = "happier_plus:monthly";
        const baseline = readPlansConfig(env);
        if (!baseline.ok || !baseline.config) throw new Error("Missing test plans configuration");
        const [plus] = baseline.config.plans;
        harness.resetEnv({
            ...env, REVENUECAT_SECRET_KEY: "fixture", HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...baseline.config, supporter: null, plans: [{
                ...plus, maxActiveSubscribers: 1,
                prices: plus.prices.map(price => ({ ...price, storeProductIds: { appStore: appleProduct, playStore: playProduct } })),
            }] }),
        });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const buyer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const memberHeaders = { "x-test-user-id": member.id };
        const subject = { subjectKind: "account", subjectId: member.id };
        const now = Date.now();
        const dayMs = 86_400_000;
        const appleEnd = new Date(now + dayMs);
        const playEnd = new Date(now + 2 * dayMs);
        const purchaseDate = new Date(now - 3 * dayMs).toISOString();
        const apple = [appleProduct, {
            purchase_date: purchaseDate, expires_date: appleEnd.toISOString(), unsubscribe_detected_at: purchaseDate,
            store: "app_store", is_sandbox: false, ownership_type: "PURCHASED",
        }] as const;
        const play = [playProduct, {
            purchase_date: purchaseDate, expires_date: secondTerm === "expired" ? new Date(now - dayMs).toISOString() : playEnd.toISOString(),
            ...(secondTerm === "refunded" && { refunded_at: new Date(now - dayMs).toISOString() }),
            store: "play_store", is_sandbox: false, ownership_type: "PURCHASED",
        }] as const;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname === "api.revenuecat.com" && url.pathname.endsWith(`/${member.id}`)) {
                return Response.json({ subscriber: {
                    entitlements: { plus: { product_identifier: appleProduct } },
                    subscriptions: Object.fromEntries(playFirst ? [play, apple] : [apple, play]),
                    non_subscriptions: {},
                } });
            }
            if (url.pathname === "/v1/subscriptions/" || url.pathname === "/v1/orders/") {
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            if (url.pathname === "/v1/checkouts/" && init?.method === "POST") return Response.json({ url: checkoutUrl });
            return new Response("{}", { status: 404 });
        });
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        try {
            await withAuthenticatedTestApp(app => {
                billingRoutes(app, { fetchImpl });
                registerAccountPlanRoute(app);
            }, async app => {
                const restored = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: memberHeaders });
                expect(restored.statusCode, restored.body).toBe(200);
                const readMemberPlan = async () => {
                    const response = await app.inject({ url: "/v1/account/plan", headers: memberHeaders });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().plan;
                };
                expect(await readMemberPlan()).toMatchObject({ id: "plus", source: "app_store", endsAt: appleEnd.getTime() });
                expect.soft(await db.planSubscriberOccupancy.findMany({ where: subject, select: { planId: true, endsAt: true } }))
                    .toEqual([{ planId: "plus", endsAt: secondTerm === "paid" ? playEnd : appleEnd }]);

                const checkout = () => app.inject({
                    method: "POST", url: "/v1/billing/checkout", headers: { "x-test-user-id": buyer.id },
                    payload: { product: "plan:plus:month" },
                });
                vi.setSystemTime(new Date(appleEnd.getTime() + 60_000));
                expect(await readMemberPlan()).toBeNull();
                const between = await checkout();
                expect.soft(between.statusCode, between.body).toBe(secondTerm === "paid" ? 409 : 200);
                if (secondTerm === "paid") expect.soft(between.json()).toEqual({ error: "plan_capacity_reached" });

                vi.setSystemTime(playEnd);
                const ended = await checkout();
                expect(ended.statusCode, ended.body).toBe(200);
            });
        } finally {
            vi.useRealTimers();
            await db.planSubscriberOccupancy.deleteMany({ where: subject });
        }
    });

    it.each([
        { scenario: "Home Set plan now without a Store term", useHome: true, storeEndOrder: null, effectiveAt: "now" },
        { scenario: "Home Set plan now without a Store term and successful readback", useHome: true, storeEndOrder: "no Store verified", effectiveAt: "now" },
        { scenario: "Plans change at renewal", useHome: false, storeEndOrder: null, effectiveAt: "renewal" },
        { scenario: "Home Set plan now with a longer Store term", useHome: true, storeEndOrder: "later", effectiveAt: "now" },
        { scenario: "Home Set plan now with a shorter Store term", useHome: true, storeEndOrder: "earlier", effectiveAt: "now" },
        { scenario: "Home Set plan now with two shorter Store terms", useHome: true, storeEndOrder: "two earlier", effectiveAt: "now" },
        { scenario: "Home Set plan now with a Store term ending after Polar", useHome: true, storeEndOrder: "two straddling", effectiveAt: "now" },
        { scenario: "Home Set plan now with grace following a current paid term", useHome: true, storeEndOrder: "paid with grace", effectiveAt: "now" },
        { scenario: "Home Set plan now during Store grace", useHome: true, storeEndOrder: "during grace", effectiveAt: "now" },
        { scenario: "Home Set plan now with family-shared Store access and failed readback", useHome: true, storeEndOrder: "family interrupted", effectiveAt: "now" },
        { scenario: "Home Set plan now with family-shared Store access and successful readback", useHome: true, storeEndOrder: "family", effectiveAt: "now" },
        { scenario: "Home Set plan now with sandbox Store access", useHome: true, storeEndOrder: "sandbox", effectiveAt: "now" },
        { scenario: "Home Set plan at renewal", useHome: true, storeEndOrder: null, effectiveAt: "renewal" },
    ] as const)("reconciles subscriber rows after a Polar plan change ($scenario)", async ({ useHome, storeEndOrder, effectiveAt }) => {
        const upperPlanId = "extended";
        const hasStoreTerm = storeEndOrder !== null && storeEndOrder !== "no Store verified";
        const entryProductId = "897b5f06-d925-45a8-8de7-af2815372d01";
        const storeProductIds = { appStore: "happier_plus_monthly", playStore: "happier_plus:monthly" };
        const baseline = readPlansConfig(env);
        if (!baseline.ok || !baseline.config) throw new Error("Missing test plans configuration");
        const [plus] = baseline.config.plans;
        const entry = { ...plus, id: "entry", name: "Entry", prices: [
            { interval: "month", amountMinor: 300, currency: "usd", polarProductId: entryProductId },
        ] };
        harness.resetEnv({
            ...env,
            HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...baseline.config, supporter: null, plans: [
                entry, { ...plus, id: upperPlanId, name: "Extended", maxActiveSubscribers: 1, prices: plus.prices.map(price => ({ ...price, storeProductIds })) },
            ] }),
            REVENUECAT_SECRET_KEY: hasStoreTerm ? "fixture" : undefined,
        });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const owner = useHome ? await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } }) : null;
        const buyer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const buyerHeaders = { "x-test-user-id": buyer.id };
        const memberHeaders = { "x-test-user-id": member.id };
        const subject = { subjectKind: "account", subjectId: member.id };
        const subscriberRows = async () => ({
            occupancy: await db.planSubscriberOccupancy.findMany({ where: subject, orderBy: { planId: "asc" },
                select: { planId: true, endsAt: true } }),
            periods: await db.planSubscriberPeriod.findMany({ where: subject, orderBy: { planId: "asc" } }),
        });
        const dayMs = 86_400_000;
        const now = Date.now();
        const periodStart = new Date(now - 3 * dayMs).toISOString();
        const periodEnd = new Date(now + dayMs);
        const inStoreGrace = storeEndOrder === "during grace";
        const hasPaidTermWithGrace = storeEndOrder === "paid with grace";
        const isFamilyShared = storeEndOrder === "family" || storeEndOrder === "family interrupted";
        const isSandbox = storeEndOrder === "sandbox";
        const nonpayingStoreTerm = isFamilyShared || isSandbox;
        const countsStoreTerm = hasStoreTerm && !inStoreGrace && !nonpayingStoreTerm;
        const shorterStoreTerm = storeEndOrder === "earlier" || storeEndOrder === "two earlier"
            || storeEndOrder === "two straddling" || inStoreGrace || hasPaidTermWithGrace;
        const storeEnd = new Date(now + (shorterStoreTerm ? 0.5 : 2) * dayMs);
        const playEnd = storeEndOrder === "two earlier" ? new Date(now + 0.75 * dayMs)
            : storeEndOrder === "two straddling" ? new Date(now + 2 * dayMs) : null;
        const storeGraceEnd = inStoreGrace || hasPaidTermWithGrace ? new Date(now + 0.75 * dayMs) : null;
        const changeTime = inStoreGrace ? new Date(now + 0.625 * dayMs) : new Date(now);
        const subscriptionId = "sub-live-plus";
        let currentProductId = productId;
        let pendingProductId: string | null = null;
        let failOrderRead = false;
        let orderReadFailed = false;
        const providerSubscription = () => ({
            id: subscriptionId, status: "active", product_id: currentProductId, recurring_interval: "month",
            recurring_interval_count: 1, started_at: periodStart, current_period_start: periodStart,
            current_period_end: periodEnd.toISOString(), cancel_at_period_end: false,
            pending_update: pendingProductId ? { product_id: pendingProductId } : null,
            metadata: { reference_id: member.id }, customer: { external_id: member.id },
        });
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            if (hasStoreTerm && url.hostname === "api.revenuecat.com" && url.pathname.endsWith(`/${member.id}`)) {
                const apple = {
                    purchase_date: new Date(now - 4 * dayMs).toISOString(),
                    expires_date: storeEnd.toISOString(), unsubscribe_detected_at: periodStart,
                    ...(storeGraceEnd && { grace_period_expires_date: storeGraceEnd.toISOString() }),
                    store: "app_store", is_sandbox: isSandbox,
                    ownership_type: isFamilyShared ? "FAMILY_SHARED" : "PURCHASED",
                };
                return Response.json({ subscriber: {
                    entitlements: { [upperPlanId]: { product_identifier: storeProductIds.appStore } },
                    subscriptions: {
                        [storeProductIds.appStore]: apple,
                        ...(playEnd && { [storeProductIds.playStore]: { ...apple, store: "play_store", expires_date: playEnd.toISOString() } }),
                    },
                    non_subscriptions: {},
                } });
            }
            if (url.pathname === "/v1/subscriptions/") {
                const items = url.searchParams.get("metadata[reference_id]") === member.id ? [providerSubscription()] : [];
                return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            if (url.pathname === `/v1/subscriptions/${subscriptionId}` && init?.method === "PATCH") {
                const update = JSON.parse(String(init.body));
                if (update.proration_behavior === "next_period") pendingProductId = update.product_id;
                else currentProductId = update.product_id;
                return Response.json(providerSubscription());
            }
            if (url.pathname === "/v1/orders/") {
                if (failOrderRead) {
                    if (!orderReadFailed && effectiveAt === "now") {
                        expect.soft((await subscriberRows()).occupancy).toContainEqual({ planId: "entry", endsAt: periodEnd });
                    }
                    orderReadFailed = true;
                    return new Response("{}", { status: 503 });
                }
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            if (url.pathname === "/v1/checkouts/" && init?.method === "POST") return Response.json({ url: checkoutUrl });
            return new Response("{}", { status: 404 });
        });
        vi.stubGlobal("fetch", fetchImpl);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(changeTime);
        try {
            await withAuthenticatedTestApp(app => {
                billingRoutes(app, { fetchImpl });
                registerHomeBillingRoutes(app);
                registerAccountPlanRoute(app);
                registerPublicPlansRoute(app);
            }, async app => {
                const refresh = async () => {
                    const result = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: memberHeaders });
                    expect(result.statusCode, result.body).toBe(200);
                };
                const readOffers = async (full: boolean) => {
                    const publicOffers = await app.inject({ url: "/v1/plans?availability=true", headers: buyerHeaders });
                    expect(publicOffers.statusCode, publicOffers.body).toBe(200);
                    expect.soft(publicOffers.json().plans).toContainEqual(expect.objectContaining({ id: upperPlanId, full }));
                    const accountOffers = await app.inject({ url: "/v1/account/plan", headers: buyerHeaders });
                    expect(accountOffers.statusCode, accountOffers.body).toBe(200);
                    expect.soft(accountOffers.json().offers.plans).toContainEqual(expect.objectContaining({ id: upperPlanId, full }));
                    const checkout = await app.inject({
                        method: "POST", url: "/v1/billing/checkout", headers: buyerHeaders,
                        payload: { product: `plan:${upperPlanId}:month` },
                    });
                    expect.soft(checkout.statusCode, checkout.body).toBe(full ? 409 : 200);
                    if (full) expect.soft(checkout.json()).toEqual({ error: "plan_capacity_reached" });
                };
                await refresh();
                if (nonpayingStoreTerm) await readOffers(true);
                const before = await subscriberRows();
                const verifiedStoreEnd = playEnd ?? storeEnd;
                expect(before.occupancy).toEqual([{
                    planId: upperPlanId, endsAt: countsStoreTerm && verifiedStoreEnd > periodEnd ? verifiedStoreEnd : periodEnd,
                }]);
                expect(before.periods).toMatchObject([{ planId: upperPlanId, endedMonth: null }]);

                failOrderRead = storeEndOrder !== "family" && storeEndOrder !== "no Store verified";
                const storeReads = () => fetchImpl.mock.calls.filter(([input]) => new URL(String(input)).hostname === "api.revenuecat.com").length;
                expect(storeReads()).toBe(hasStoreTerm ? 1 : 0);
                const reviewedSource = { subscriptionId, planId: upperPlanId, interval: "month", endsAt: periodEnd.getTime(), renews: true };
                if (owner) {
                    const result = await app.inject({
                        method: "POST", url: homeDomainActionPathForMethod("home.billing.plan.set", "POST"),
                        headers: { "x-test-user-id": owner.id },
                        payload: { accountId: member.id, planId: "entry", effectiveAt, reviewedSource },
                    });
                    expect(result.statusCode, result.body).toBe(200);
                    expect(HomeBillingPlanSetResultV1Schema.parse(result.json())).toEqual({
                        kind: "polar", subscriptionId, providerRecoveryNeeded: failOrderRead,
                    });
                } else {
                    const result = await app.inject({
                        method: "POST", url: BILLING_PLAN_CHANGE_PATH_V1, headers: memberHeaders,
                        payload: { offerId: "entry", reviewedSource },
                    });
                    expect(result.statusCode, result.body).toBe(200);
                    expect(BillingPlanChangeResultV1Schema.parse(result.json())).toEqual({ status: "changed" });
                }
                expect(orderReadFailed).toBe(failOrderRead);
                expect(storeReads()).toBe(hasStoreTerm ? 2 : 0);
                const destination = { planId: "entry", endsAt: periodEnd };
                const verifiedOccupancy = [
                    destination, ...(countsStoreTerm ? [{ planId: upperPlanId, endsAt: verifiedStoreEnd }] : []),
                ];
                const after = await subscriberRows();
                if (effectiveAt === "renewal") {
                    expect(currentProductId).toBe(productId);
                    expect(pendingProductId).toBe(entryProductId);
                    expect.soft(after).toEqual(before);
                } else {
                    expect(currentProductId).toBe(entryProductId);
                    expect(pendingProductId).toBeNull();
                    expect.soft(after.occupancy).toEqual(failOrderRead ? [destination, ...before.occupancy] : verifiedOccupancy);
                    if (hasStoreTerm && failOrderRead) expect.soft(after.periods).toEqual(before.periods);
                    if (!hasStoreTerm && failOrderRead) {
                        expect.soft(after.periods).toMatchObject([
                            { planId: "entry", startedByChange: true, endedMonth: null },
                            { planId: upperPlanId, endedByChange: true, endedMonth: expect.any(String) },
                        ]);
                    }
                }
                expect(await db.account.findUniqueOrThrow({ where: { id: member.id } }))
                    .toMatchObject({ plan: hasStoreTerm || effectiveAt === "renewal" ? upperPlanId : "entry" });

                const readStoreAccess = async () => {
                    const response = await app.inject({ url: "/v1/account/plan", headers: memberHeaders });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json().plan).toMatchObject({
                        id: upperPlanId, source: "app_store", endsAt: (storeGraceEnd ?? storeEnd).getTime(),
                    });
                    expect(await db.account.findUniqueOrThrow({ where: { id: member.id } }))
                        .toMatchObject({ planSource: isSandbox ? "app_store_sandbox" : "app_store", planVoiceBillingBlocked: inStoreGrace });
                };
                if (inStoreGrace || nonpayingStoreTerm) await readStoreAccess();

                if (failOrderRead) {
                    if (playEnd && playEnd < periodEnd) {
                        vi.setSystemTime(new Date(storeEnd.getTime() + 1));
                        await readOffers(true);
                        vi.setSystemTime(new Date(playEnd.getTime() - 1));
                    }
                    if (effectiveAt === "now") await readOffers(true);
                    failOrderRead = false;
                    await refresh();
                }
                const recovered = await subscriberRows();
                if (hasStoreTerm && !nonpayingStoreTerm && !playEnd) expect(recovered.periods).toEqual(before.periods);
                if (inStoreGrace || nonpayingStoreTerm) await readStoreAccess();
                if (effectiveAt === "renewal") {
                    expect.soft(recovered).toEqual(after);
                } else {
                    expect(recovered.occupancy).toEqual(verifiedOccupancy);
                    if (!hasStoreTerm && orderReadFailed) expect.soft(recovered.periods).toEqual(after.periods);
                    if (countsStoreTerm) {
                        vi.setSystemTime(new Date(verifiedStoreEnd.getTime() - 1));
                        await readOffers(true);
                        vi.setSystemTime(new Date(verifiedStoreEnd.getTime() + 1));
                    }
                    await readOffers(false);
                }
                if (!useHome) {
                    const plan = await app.inject({ url: "/v1/account/plan", headers: memberHeaders });
                    expect(plan.statusCode, plan.body).toBe(200);
                    expect(plan.json().plan).toMatchObject({
                        id: upperPlanId, endsAt: periodEnd.getTime(), nextPlan: { planId: "entry", interval: "month" },
                    });
                }
            });
        } finally {
            vi.useRealTimers();
            vi.unstubAllGlobals();
            await db.planSubscriberOccupancy.deleteMany({ where: subject });
        }
    });

    it.each([3, 12])("keeps a live %i-month Polar obligation visible to checkout and cancellation", async recurringIntervalCount => {
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/") return Response.json({
                items: [{ id: "multi-month", status: "active", product_id: productId,
                    recurring_interval: "month", recurring_interval_count: recurringIntervalCount,
                    metadata: { reference_id: accountId } }],
                pagination: { total_count: 1, max_page: 1 },
            });
            if (path === "/v1/checkouts/") return Response.json({ url: checkoutUrl });
            if (path === "/v1/subscriptions/multi-month" && init?.method === "DELETE") return new Response(null, { status: 204 });
            return new Response(null, { status: 404 });
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env, fetchImpl }), async (app) => {
            const checkout = await app.inject({ method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect.soft(checkout.statusCode, checkout.body).toBe(409);
            expect.soft(checkout.json()).toEqual({ error: "polar_subscription_active" });
            const config = readPlansConfig(env);
            if (!config.ok || !config.config) throw new Error("Missing test plans configuration");
            const polar = createPolarClient({ accessToken: "test-token", baseUrl: "https://api.polar.sh", webhookSecret: null }, fetchImpl);
            await expect(cancelPolarAccountPlanSubscription(polar, accountId, config.config, "now", env))
                .resolves.toEqual({ status: "revoked", subscriptionId: "multi-month", customerId: null });
            expect(fetchImpl.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toContainEqual(
                ["/v1/subscriptions/multi-month", "DELETE"],
            );
        });
    });

    it("estimates a verified monthly switch without mutating the Polar subscription", async () => {
        const entryProductId = "897b5f06-d925-45a8-8de7-af2815372d01";
        const switchEnv = {
            POLAR_ACCESS_TOKEN: "test-token",
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, teams: null, supporter: null,
                plans: [
                    {
                        id: "entry", name: "Entry",
                        limits: { sessionRetentionDays: 90, subagentRetentionDays: 14, toolOutputRetentionDays: 14, pinnedSessions: 100, artifactStorageBytes: null },
                        prices: [{ interval: "month", amountMinor: 299, currency: "usd", polarProductId: entryProductId }],
                    },
                    {
                        id: "plus", name: "Plus",
                        limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: 30, pinnedSessions: 500, artifactStorageBytes: null },
                        prices: [{ interval: "month", amountMinor: 699, currency: "usd", polarProductId: productId }],
                    },
                ],
            }),
        };
        const now = Date.now();
        const dayMs = 86_400_000;
        let currency = "usd";
        let discounted = false;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/v1/subscriptions/" && (!init?.method || init.method === "GET")) {
                return Response.json({
                    items: [{
                        id: "sub-live-entry", status: "active", product_id: entryProductId, recurring_interval: "month",
                        product: { metadata: { happier_kind: "entry" } }, metadata: { reference_id: accountId },
                        amount: discounted ? 99 : 299, currency, recurring_interval_count: 1,
                        discount_id: discounted ? "3df01fe8-9346-41a7-a800-5e77860b7f7f" : null,
                        current_period_start: new Date(now - 15 * dayMs).toISOString(),
                        current_period_end: new Date(now + 15 * dayMs).toISOString(),
                    }],
                    pagination: { total_count: 1, max_page: 1 },
                });
            }
            throw new Error(`unexpected Polar mutation: ${init?.method} ${url.pathname}`);
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: switchEnv, fetchImpl }), async (app) => {
            const preview = { method: "GET", url: "/v1/billing/plan-switch/estimate?product=plan%3Aplus%3Amonth", headers } as const;
            const result = await app.inject(preview);
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toEqual({ estimate: { amountMinor: 200, currency: "usd" } });
            expect(result.headers["cache-control"]).toBe("no-store");
            // A waiting referral credit lowers Polar's amount, and Polar credits the unused time from that amount.
            discounted = true;
            expect((await app.inject(preview)).json()).toEqual({ estimate: { amountMinor: 300, currency: "usd" } });
            currency = "eur";
            expect((await app.inject(preview)).json()).toEqual({ estimate: null });
            expect((await app.inject({ ...preview, headers: {} })).statusCode).toBe(401);
        });
    });

    it("directs an unknown active Polar product to portal management without a provider mutation", async () => {
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/" && (!init?.method || init.method === "GET")) {
                return Response.json({ items: [{ id: "sub-live-plus", status: "active", product_id: "old-product",
                    recurring_interval: "month", product: { metadata: { happier_kind: "plus" } },
                    metadata: { reference_id: accountId } }], pagination: { total_count: 1, max_page: 1 } });
            }
            throw new Error(`unexpected Polar mutation: ${init?.method} ${path}`);
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env, fetchImpl }), async (app) => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(response.statusCode).toBe(409);
            expect(response.json()).toEqual({ error: "polar_subscription_active" });
            const preview = await app.inject({ method: "GET",
                url: "/v1/billing/plan-switch/estimate?product=plan%3Aplus%3Amonth", headers });
            expect(preview.statusCode).toBe(409);
            expect(preview.json()).toEqual({ error: "polar_subscription_active" });
            expect(fetchImpl.mock.calls.map(([input]) => new URL(String(input)).pathname)).toEqual(["/v1/subscriptions/", "/v1/subscriptions/"]);
        });
    });

    const supporterProductId = "381b65ca-882d-4c94-8a15-4f4aa74a6ec2";
    const voicePackProductId = "253a3f19-0614-4898-86f3-534f14e3e1f3";
    const managedServersProductId = "89d4fff2-b333-45b0-8884-e661fdd1c773";
    const serverMonitorsProductId = "19d85316-8fd5-49aa-8d8a-78aac9718eeb";
    it.each([
        ["monthly Supporter", supporterProductId],
        ["Voice Pack", voicePackProductId],
        ["managed server add-on", managedServersProductId],
        ["server monitor add-on", serverMonitorsProductId],
    ])("opens Plus checkout for an Account with only a known %s product", async (_product, existingProductId) => {
        const config = JSON.parse(env.HAPPIER_PLANS__CONFIG);
        config.supporter.polarProductIds.monthly = supporterProductId;
        config.alwaysOn = {
            planId: "plus",
            managedServers: { polarProductId: managedServersProductId, amountMinor: 500 },
            serverMonitors: { polarProductId: serverMonitorsProductId, amountMinor: 500 },
        };
        const catalogEnv = {
            ...env,
            HAPPIER_PLANS__CONFIG: JSON.stringify(config),
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
                { minutes: 200, polarProductId: voicePackProductId, amountMinor: 1200, currency: "usd" },
            ] }),
        };
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/" && (!init?.method || init.method === "GET")) {
                return Response.json({ items: [{ id: "sub-live-non-plan", status: "active",
                    product_id: existingProductId, recurring_interval: "month" }], pagination: { total_count: 1, max_page: 1 } });
            }
            if (path === "/v1/checkouts/" && init?.method === "POST") {
                expect(JSON.parse(String(init.body))).toMatchObject({ products: [productId] });
                return Response.json({ url: checkoutUrl });
            }
            throw new Error(`unexpected Polar call: ${init?.method} ${path}`);
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: catalogEnv, fetchImpl }), async (app) => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ url: checkoutUrl });
            expect(fetchImpl.mock.calls.map(([input]) => new URL(String(input)).pathname))
                .toEqual(["/v1/subscriptions/", "/v1/checkouts/"]);
        });
    });

    it("refuses an ambiguous live plan subscription instead of choosing one payer contract", async () => {
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/" && (!init?.method || init.method === "GET")) {
                return Response.json({ items: ["first", "second"].map((id) => ({
                    id, status: "active", product_id: productId, recurring_interval: "month",
                    product: { metadata: { happier_kind: "plus" } }, metadata: { reference_id: accountId },
                })), pagination: { total_count: 2, max_page: 1 } });
            }
            throw new Error(`unexpected Polar mutation: ${path}`);
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env, fetchImpl }), async (app) => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(response.statusCode).toBe(503);
            expect(response.json()).toEqual({ error: "provider_unavailable" });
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
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: { REVENUECAT_SECRET_KEY: "test-store-secret" } }), async (app) => {
            expect((await app.inject(request)).statusCode).toBe(503);
        });
        await withAuthenticatedTestApp((app) => billingRoutes(app, { env: {} }), async (app) => {
            expect((await app.inject(request)).statusCode).toBe(404);
        });
    });
});
