import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";

import {
    AccountPlanResponseV1Schema, AccountSupporterResponseV1Schema, ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
} from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { createAuthenticatedFakeSocket } from '@/app/api/testkit/socketHarness';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { eventRouter as liveEventRouter } from '@/app/events/connectionEventRouter';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerDeploymentRoutes } from "@/app/api/routes/deployments/deploymentRoutes";
import { registerHomeMonitorRoutes } from "@/app/api/routes/automations/registerHomeMonitorRoutes";
import { registerAlwaysOnServerEnrollmentRoutes } from "@/app/api/routes/machines/registerAlwaysOnServerEnrollmentRoutes";
import { AutomationDefinitionCreateRequestSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { createAutomation } from "@/app/automations/automationCrudService";
import { createProjectSourceInTx } from "@/app/projects/sources/projectSourceService";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import { inTx } from "@/storage/inTx";
import { eraseAccountSupporterProfileInTx } from "@/app/supporter/supporterPerks";
import { readVoicePackBalanceInTx } from "@/app/voice/voicePackLedger";
import { readOperatorEconomicsAnalysis } from "@/app/economics/operatorEconomicsAnalysis";
import { buildOperatorEconomicsGroupCsv } from "@/app/economics/operatorEconomicsCsv";
import { readHostedAccountLimitsInTx, setManagedServerEnrollmentInTx } from "@/app/plans/accountPlanEntitlement";
import { MACHINE_REPAIR_ACTION_IDS_V1 } from "@happier-dev/protocol/machines/managed/repairActionIdsV1";
import { executeManagedRepairAction } from "@/app/machines/managed/managedRepairActions";
import { prepareSignedManagedRepairSetupFixture } from "@/app/machines/managed/managedRepairSetup.testkit";
import { stopLocalMachinePresenceTimeout } from "@/app/presence/timeout";
import { managedRepairMonitorSubject } from "@/app/workers/homeMonitorStorage";
import { publishHomeMonitorWake } from "@/app/workers/homeMonitorWake";
import { startHomeMonitorWorker } from "@/app/workers/homeMonitorWorker";
import { HAPPIER_CLOUD_TERMS_VERSION } from "@happier-dev/protocol/auth/hostedTermsAcceptance";
import { ACCOUNT_PLAN_CHANGE_ENTITY_ID, BILLING_PLAN_CANCEL_PATH_V1, BillingPlanCancelResultV1Schema } from "@happier-dev/protocol/plans/accountPlanV1";

const ssh = vi.hoisted(() => ({ command: vi.fn(), remote: vi.fn() }));
vi.mock("@happier-dev/cli-common/ssh", async importOriginal => ({
    ...await importOriginal<typeof import("@happier-dev/cli-common/ssh")>(),
    runOpenSshCommand: ssh.command,
    runOpenSshRemoteCommand: ssh.remote,
}));

const { emitUpdate } = vi.hoisted(() => ({ emitUpdate: vi.fn() }));
vi.mock("@/app/events/eventRouter", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/events/eventRouter")>();
    // Socket delivery is the boundary; payload builders stay real.
    return { ...actual, eventRouter: { ...actual.eventRouter, emitUpdate } };
});

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { setSessionPin } from "@/app/session/organization/organizationMutations";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { startBillingReconciliationWorker } from "./billingReconciliationWorker";
import { clearProviderPlanCandidatesInTx, readDueAccountBillingIds, readProviderPlanCandidatesInTx } from "./providerPlanCandidates";
import { billingRoutes } from "./registerBillingRoutes";
import { registerSupporterRoutes } from "./registerSupporterRoutes";
import { createRevenueCatClient } from "./revenueCatClient";
import { reconcileBillingForRef, reconcileLocalBillingInTx } from "./reconcileBilling";
import { recoverPendingPolarAddOnChanges } from "./polarAddOnChange";
import { createPolarClient, type PolarClient, readPolarConfig } from "./polarClient";

const DAY_MS = 86_400_000;
const WEBHOOK_KEY = Buffer.from("polar-webhook-test-key-0123456789");
const WEBHOOK_SECRET = `whsec_${privacyKit.encodeBase64(WEBHOOK_KEY)}`;

const ENTRY = {
    id: "entry", name: "Happier Entry",
    limits: { sessionRetentionDays: 90, subagentRetentionDays: 14, toolOutputRetentionDays: null, pinnedSessions: 3, artifactStorageBytes: null },
    prices: [{ interval: "month", amountMinor: 299, currency: "usd" }],
};
const PLUS = {
    id: "plus", name: "Happier Plus",
    limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 4, artifactStorageBytes: null },
    prices: [{ interval: "month", amountMinor: 699, currency: "usd", storeProductId: "dev.happier.app.plus.monthly" }],
};
const PUBLIC_PORTAL_URL = "https://polar.sh/happier/portal";
const BASE_ENV = {
    HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null, supporter: null, portalUrl: PUBLIC_PORTAL_URL }),
    HAPPIER_SESSION_PINS__MAX: "2",
};
const CLOUD_ENV = { ...BASE_ENV, POLAR_ACCESS_TOKEN: "polar_oat_test", POLAR_WEBHOOK_SECRET: WEBHOOK_SECRET };

type FakeItem = Record<string, unknown> & { metadata: { reference_id: string } };

/**
 * Polar's REST API at the HTTP boundary: list filters by `metadata[reference_id]`, one page. Polar keeps one
 * customer per email, so a signed-in portal opens only for the external ID that customer kept.
 */
function createFakePolar() {
    const state = { subscriptions: [] as FakeItem[], orders: [] as FakeItem[], failing: false, calls: 0,
        customers: [] as Array<{ externalId: string }>, failAfterCancel: false,
        unitMutations: [] as Array<{ method: string; id: string; body: unknown }> };
    const fetchImpl: typeof fetch = async (input, init) => {
        state.calls += 1;
        const url = new URL(String(input));
        if (state.failing) return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
        if (url.pathname === "/v1/customer-sessions/" && init?.method === "POST") {
            const externalId = JSON.parse(String(init.body)).external_customer_id;
            return state.customers.some(customer => customer.externalId === externalId)
                ? Response.json({ customer_portal_url: `https://polar.sh/portal/${encodeURIComponent(externalId)}` })
                : Response.json({ detail: [{ loc: ["body", "external_customer_id"], msg: "Customer does not exist.", type: "value_error" }] },
                    { status: 422 });
        }
        if (init?.method === "PATCH" || init?.method === "DELETE") {
            const item = state.subscriptions.find(item => url.pathname === `/v1/subscriptions/${item.id}`);
            if (!item || new Headers(init.headers).get("Polar-Version") !== "2026-10") return new Response("{}", { status: 404 });
            const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
            state.unitMutations.push({ method: init.method, id: String(item.id), body });
            if (init.method === "DELETE") item.status = "canceled";
            else if (body && "cancel_at_period_end" in body) {
                // Polar refuses to schedule a cancellation it already holds.
                if (item.cancel_at_period_end === true && body.cancel_at_period_end === true) {
                    return Response.json({ error: "AlreadyCanceledSubscription" }, { status: 403 });
                }
                item.cancel_at_period_end = body.cancel_at_period_end;
                if (state.failAfterCancel) state.failing = true;
            }
            else item.units = body.units;
            return Response.json(item);
        }
        const ref = url.searchParams.get("metadata[reference_id]");
        const source = url.pathname === "/v1/subscriptions/" ? state.subscriptions : url.pathname === "/v1/orders/" ? state.orders : null;
        if (!source) return new Response("{}", { status: 404 });
        const items = source.filter((item) => item.metadata.reference_id === ref);
        return new Response(JSON.stringify({ items, pagination: { total_count: items.length, max_page: 1 } }), { status: 200 });
    };
    return { state, fetchImpl };
}

function subscription(ref: string, kind: string, overrides: Record<string, unknown> = {}): FakeItem {
    return {
        id: `sub_${randomUUID()}`, status: "active", recurring_interval: "month", customer_id: `cus_${ref.slice(0, 6)}`,
        current_period_end: new Date(Date.now() + 30 * DAY_MS).toISOString(), cancel_at_period_end: false,
        started_at: new Date(Date.now() - DAY_MS).toISOString(), ended_at: null,
        metadata: { reference_id: ref }, product: { metadata: { happier_kind: kind } },
        ...overrides,
    };
}

function order(ref: string, kind: string, status: string): FakeItem {
    return {
        id: `ord_${randomUUID()}`, status, customer_id: `cus_${ref.slice(0, 6)}`, created_at: new Date(Date.now() - DAY_MS).toISOString(),
        subscription_id: null, billing_reason: "purchase", metadata: { reference_id: ref }, product: { metadata: { happier_kind: kind } },
    };
}

function signedWebhookHeaders(body: string, id = `msg_${randomUUID()}`) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", WEBHOOK_KEY).update(`${id}.${timestamp}.${body}`).digest("base64");
    return { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` };
}

describe("Polar billing end to end on a real database", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-billing-", initAuth: false, initEncrypt: true });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv();
        emitUpdate.mockClear();
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function buildApp(env: Record<string, string>, fetchImpl: typeof fetch, routes?: typeof registerDeploymentRoutes) {
        Object.assign(process.env, env);
        const app = createAuthenticatedTestApp();
        registerAccountPlanRoute(app);
        billingRoutes(app, { env: process.env, fetchImpl });
        routes?.(app);
        await app.ready();
        return app;
    }

    it.each(["year", "month"] as const)("keeps %s only while the other billing period is pending", async interval => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const polar = createFakePolar();
        const other = interval === "year" ? "month" : "year";
        const products = { month: randomUUID(), year: randomUUID(), pro: randomUUID() };
        const amounts = { month: 699, year: 6900 };
        const prices = (["month", "year"] as const).map(period => ({
            interval: period, amountMinor: amounts[period], currency: "usd", polarProductId: products[period],
        }));
        const sub = subscription(account.id, "plus", {
            product_id: products[interval], recurring_interval: interval, recurring_interval_count: 1,
            amount: amounts[interval], currency: "usd", current_period_end: new Date(Date.now() + DAY_MS).toISOString(),
            pending_update: { product_id: products[other] },
        });
        polar.state.subscriptions.push(sub);
        const writes: unknown[] = [];
        const providerRequests: string[] = [];
        const app = await buildApp({ ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, teams: null, supporter: null,
            plans: [{ ...PLUS, prices }, { ...PLUS, id: "pro", name: "Pro",
                prices: [{ interval: "month", amountMinor: 1900, currency: "usd", polarProductId: products.pro }] }],
        }) }, async (input, init) => {
            providerRequests.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
            if (new URL(String(input)).pathname === '/v1/subscriptions/' + sub.id && init?.method === "PATCH") {
                const change = JSON.parse(String(init.body));
                writes.push(change);
                if (change.pending_update === null) sub.pending_update = null;
                return Response.json(sub);
            }
            return polar.fetchImpl(input, init);
        });
        const headers = { "x-test-user-id": account.id };
        const change = (intervalChange?: "keep" | "reviewed", reviewedSource?: object) => app.inject({
            method: "POST", url: "/v1/billing/plan-switch", headers,
            payload: { offerId: "plus", interval, intervalChange, reviewedSource },
        });
        const read = async () => AccountPlanResponseV1Schema.parse((await app.inject({ url: "/v1/account/plan", headers })).json());
        try {
            // An older App can still clear a pending interval change without the reviewed payer.
            expect((await change()).json()).toEqual({ status: "changed" });
            expect(writes.splice(0)).toEqual([{ pending_update: null }]);

            sub.pending_update = { product_id: products[other] };
            expect((await app.inject({ method: "POST", url: "/v1/billing/refresh", headers })).statusCode).toBe(200);
            const originalPlan = (await read()).plan;
            expect(originalPlan).toMatchObject({ subscriptionId: sub.id, nextInterval: other });
            const originalSource = { subscriptionId: originalPlan?.subscriptionId, planId: originalPlan?.id,
                interval, endsAt: originalPlan?.endsAt, renews: originalPlan?.renews };
            sub.id = randomUUID();
            const staleKeep = await change("keep", originalSource);
            expect(staleKeep.statusCode, staleKeep.body).toBe(409);
            expect(staleKeep.json()).toEqual({ error: "plan_changed" });
            expect(writes).toEqual([]);
            const replacementPlan = (await read()).plan;
            expect(replacementPlan).toMatchObject({ subscriptionId: sub.id, nextInterval: other });
            const freshSource = { ...originalSource, subscriptionId: replacementPlan?.subscriptionId };
            expect((await change("keep", freshSource)).json()).toEqual({ status: "changed" });
            expect(writes.splice(0)).toEqual([{ pending_update: null }]);
            expect((await read()).plan?.nextInterval).toBeUndefined();

            Object.assign(sub, {
                product_id: products[other], recurring_interval: other, amount: amounts[other], pending_update: null,
            });
            expect((await change()).json()).toEqual({ error: "plan_change_unavailable" });
            expect((await change("keep")).json()).toEqual({ status: "unchanged" });
            expect((await change("keep", freshSource)).json()).toEqual({ status: "unchanged" });
            expect(writes).toEqual([]);
            const plan = (await read()).plan;
            expect(plan).toMatchObject({ id: "plus", source: "polar" });
            expect(plan?.interval ?? "month").toBe(other);
            const reviewedSource = { subscriptionId: plan?.subscriptionId, planId: plan?.id,
                interval: other, endsAt: plan?.endsAt, renews: plan?.renews };
            const original = { ...sub };
            const expectChangedSource = async (source?: object) => {
                providerRequests.length = 0;
                const refused = await change("reviewed", source);
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toEqual({ error: "plan_changed" });
                expect(providerRequests).toEqual([
                    "GET /v1/subscriptions/", // One decision read.
                    "GET /v1/subscriptions/", "GET /v1/orders/", // Fresh projection after the decision.
                ]);
            };
            Object.assign(sub, { product_id: products.pro, recurring_interval: "month", amount: 1900,
                product: { metadata: { happier_kind: "pro" } } });
            await expectChangedSource();
            // The refusal also catches up on the missed notice, so the next review shows the real plan.
            expect((await read()).plan?.id).toBe("pro");
            await expectChangedSource(reviewedSource);
            Object.assign(sub, original, { current_period_end: new Date(Date.now() + 2 * DAY_MS).toISOString() });
            await expectChangedSource(reviewedSource);
            Object.assign(sub, original, { id: randomUUID() });
            await expectChangedSource(reviewedSource);
            Object.assign(sub, original);
            expect((await change("reviewed", reviewedSource)).json()).toEqual({ status: "changed" });
            expect(writes.splice(0)).toEqual([{ product_id: products[interval], proration_behavior: interval === "year" ? "invoice" : "next_period" }]);

            Object.assign(sub, {
                product_id: products[interval], recurring_interval: interval, amount: amounts[interval],
                pending_update: { product_id: products[other] }, cancel_at_period_end: true,
            });
            expect((await change("keep")).json()).toEqual({ status: "changed" });
            expect((await change("keep")).json()).toEqual({ status: "unchanged" });
            expect(writes).toEqual([{ pending_update: null }]);
            expect(sub.cancel_at_period_end).toBe(true);
        } finally {
            await app.close();
        }
    });

    it.each(["plan", "interval"] as const)("reviews the pending %s before resuming an ending plan", async pending => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const polar = createFakePolar();
        const monthly = randomUUID();
        const future = randomUUID();
        const target = pending === "plan" ? { planId: "pro", interval: "month" } : { planId: "plus", interval: "year" };
        const targetPrice = { interval: target.interval, amountMinor: 1900, currency: "usd", polarProductId: future };
        const plusPrice = { ...PLUS.prices[0], polarProductId: monthly };
        const sub = subscription(account.id, "plus", {
            product_id: monthly, recurring_interval_count: 1, pending_update: { product_id: future },
        });
        polar.state.subscriptions.push(sub);
        const app = await buildApp({ ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, supporter: null, teams: null, plans: [
                { ...PLUS, prices: pending === "plan" ? [plusPrice] : [plusPrice, targetPrice] },
                ...(pending === "plan" ? [{ ...PLUS, id: "pro", name: "Pro", prices: [targetPrice] }] : []),
            ],
        }) }, polar.fetchImpl);
        const headers = { "x-test-user-id": account.id };
        const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
        try {
            expect((await post("/v1/billing/refresh", {})).statusCode).toBe(200);
            expect((await post(BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: sub.id })).json()).toEqual({ status: "scheduled" });
            const shown = AccountPlanResponseV1Schema.parse((await app.inject({ url: "/v1/account/plan", headers })).json()).plan;
            expect(shown).toMatchObject({ id: "plus", renews: false, subscriptionId: sub.id });
            expect.soft(shown).toMatchObject(pending === "plan" ? { nextPlan: target } : { nextInterval: target.interval });
            const reviewedSource = { subscriptionId: sub.id, planId: "plus", interval: "month", endsAt: shown?.endsAt, renews: false };
            const oldReview = await post("/v1/billing/plan-switch", { offerId: "plus", renewalShown: true, reviewedSource });
            expect.soft(oldReview.statusCode, oldReview.body).toBe(409);
            expect(sub.cancel_at_period_end).toBe(true);

            const resume = (nextPlan: object) => post("/v1/billing/plan-switch", {
                offerId: "plus", renewalShown: true, reviewedSource: { ...reviewedSource, nextPlan },
            });
            const stale = await resume({ planId: "plus", interval: "month" });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: "plan_changed" });
            expect(polar.state.unitMutations.map(({ body }) => body)).toEqual([{ cancel_at_period_end: true }]);

            const kept = await resume(target);
            expect(kept.statusCode, kept.body).toBe(200);
            expect(kept.json()).toEqual({ status: "changed" });
            expect(polar.state.unitMutations.map(({ body }) => body)).toEqual([
                { cancel_at_period_end: true }, { cancel_at_period_end: false },
            ]);
            expect(sub.pending_update).toEqual({ product_id: future });
            expect(sub.cancel_at_period_end).toBe(false);
        } finally {
            await app.close();
            await db.supporterRecord.deleteMany({ where: { accountId: account.id } });
        }
    });

    it.each(["keep", "renew", "cancel", "lookup failed", "payment declined"] as const)(
        "publishes the Account plan after %s only when the write is unconfirmed", async (operation) => {
            const account = await db.account.create({ data: { publicKey: randomUUID() } });
            const polar = createFakePolar();
            const monthlyProduct = randomUUID();
            const yearlyProduct = randomUUID();
            const sub = subscription(account.id, "plus", {
                product_id: monthlyProduct, recurring_interval_count: 1, amount: 699, currency: "usd",
                pending_update: operation === "keep" ? { product_id: yearlyProduct } : null,
                cancel_at_period_end: operation === "renew",
            });
            polar.state.subscriptions.push(sub);
            let failLookup = false;
            const providerRequests: unknown[] = [];
            const app = await buildApp({ ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, teams: null, supporter: null, plans: [{ ...PLUS, prices: [
                    { ...PLUS.prices[0], polarProductId: monthlyProduct },
                    { interval: "year", amountMinor: 6900, currency: "usd", polarProductId: yearlyProduct },
                ] }],
            }) }, async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === "/v1/subscriptions/") {
                    providerRequests.push("subscriptions");
                    if (failLookup) return Response.json({}, { status: 503 });
                }
                if (path === `/v1/subscriptions/${sub.id}` && init?.method === "PATCH") {
                    const change = JSON.parse(String(init.body));
                    providerRequests.push(change);
                    if (operation === "payment declined") return Response.json({}, { status: 402 });
                    Object.assign(sub, change);
                    throw new DOMException("Test response timed out", "TimeoutError");
                }
                return polar.fetchImpl(input, init);
            });
            const headers = { "x-test-user-id": account.id };
            const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
            const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({ url: "/v1/account/plan", headers })).json()).plan;
            try {
                expect((await post("/v1/billing/refresh", {})).statusCode).toBe(200);
                const shown = await readPlan();
                expect(shown).toMatchObject({ id: "plus", subscriptionId: sub.id, renews: operation !== "renew" });
                if (operation === "keep") expect(shown?.nextInterval).toBe("year");
                const change = () => operation === "cancel"
                    ? post("/v1/billing/plan-cancel", { subscriptionId: shown?.subscriptionId })
                    : post("/v1/billing/plan-switch", { offerId: "plus", renewalShown: true,
                        ...(operation === "keep" ? { intervalChange: "keep" } : {}),
                        ...(operation === "payment declined" ? { interval: "year", intervalChange: "reviewed" } : {}),
                        reviewedSource: { subscriptionId: shown?.subscriptionId, planId: shown?.id,
                            interval: shown?.interval ?? "month", endsAt: shown?.endsAt, renews: shown?.renews },
                    });
                failLookup = operation === "lookup failed";
                providerRequests.length = 0;
                const result = await change();
                if (operation === "lookup failed" || operation === "payment declined") {
                    const declined = operation === "payment declined";
                    expect(result.statusCode, result.body).toBe(declined ? 402 : 503);
                    expect(result.json()).toEqual({ error: declined ? "payment_failed" : "provider_unavailable" });
                    expect(providerRequests).toEqual(declined
                        ? ["subscriptions", { product_id: yearlyProduct, proration_behavior: "invoice" }] : ["subscriptions"]);
                    expect(await readPlan()).toEqual(shown);
                    return;
                }
                expect(result.statusCode, result.body).toBe(503);
                expect.soft(result.json()).toEqual({ error: operation === "cancel" ? "provider_unavailable" : "plan_change_unconfirmed" });
                const write = operation === "keep" ? { pending_update: null } : { cancel_at_period_end: operation === "cancel" };
                expect.soft(providerRequests).toEqual(["subscriptions", write, "subscriptions"]);
                const readback = await readPlan();
                expect.soft(readback).toMatchObject({ id: "plus", renews: operation !== "cancel" });
                expect.soft(readback?.nextInterval).toBeUndefined();
                const replay = await change();
                expect(replay.statusCode, replay.body).toBe(operation === "renew" ? 409 : 200);
                expect(replay.json()).toEqual(operation === "renew" ? { error: "plan_changed" }
                    : { status: operation === "cancel" ? "scheduled" : "unchanged" });
                expect(providerRequests.filter((request) => typeof request === "object")).toEqual([write]);
            } finally {
                await app.close();
                // This paid plan earns a number in the suite-wide Supporter table.
                await db.supporterRecord.deleteMany({ where: { accountId: account.id } });
            }
        },
    );

    it.each(["applied before readback", "never applied", "applied after readback"] as const)("shows a paid Account plan change that was %s", async (whenApplied) => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const polar = createFakePolar();
        const entryProduct = randomUUID();
        const plusProduct = randomUUID();
        const sub = subscription(account.id, "entry", { product_id: entryProduct, recurring_interval_count: 1 });
        polar.state.subscriptions.push(sub);
        const writes: unknown[] = [];
        let subscriptionReads = 0;
        const applyChange = () => Object.assign(sub, { product_id: plusProduct, product: { metadata: { happier_kind: "plus" } } });
        const app = await buildApp({ ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, teams: null, supporter: null, plans: [
                { ...ENTRY, prices: [{ ...ENTRY.prices[0], polarProductId: entryProduct }] },
                { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: plusProduct }] },
            ],
        }) }, async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/subscriptions/") subscriptionReads += 1;
            if (path === `/v1/subscriptions/${sub.id}` && init?.method === "PATCH") {
                const change = JSON.parse(String(init.body));
                writes.push(change);
                if (whenApplied === "applied before readback") applyChange();
                throw new DOMException("Test response timed out", "TimeoutError");
            }
            return polar.fetchImpl(input, init);
        });
        const headers = { "x-test-user-id": account.id };
        const read = async () => AccountPlanResponseV1Schema.parse((await app.inject({ url: "/v1/account/plan", headers })).json());
        try {
            expect((await app.inject({ method: "POST", url: "/v1/billing/refresh", headers })).statusCode).toBe(200);
            const { plan } = await read();
            expect(plan).toMatchObject({ id: "entry", subscriptionId: sub.id, renews: true });
            const change = () => app.inject({
                method: "POST", url: "/v1/billing/plan-switch", headers,
                payload: { offerId: "plus", reviewedSource: {
                    subscriptionId: plan?.subscriptionId, planId: plan?.id, interval: plan?.interval ?? "month", endsAt: plan?.endsAt, renews: plan?.renews,
                } },
            });
            subscriptionReads = 0;
            const unconfirmed = await change();
            expect(unconfirmed.statusCode, unconfirmed.body).toBe(503);
            expect(unconfirmed.json()).toEqual({ error: "plan_change_unconfirmed" });
            expect.soft(subscriptionReads).toBe(2);
            expect.soft((await read()).plan).toMatchObject({
                id: whenApplied === "applied before readback" ? "plus" : "entry", subscriptionId: sub.id, renews: true,
            });
            if (whenApplied === "never applied") {
                expect(writes).toEqual([{ product_id: plusProduct, proration_behavior: "invoice" }]);
                return;
            }
            if (whenApplied === "applied after readback") {
                applyChange();
                const payload = JSON.stringify({ type: "subscription.updated", data: sub });
                expect((await app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(payload), payload })).statusCode).toBe(200);
                expect((await read()).plan?.id).toBe("plus");
            }
            const repeated = await change();
            expect(repeated.statusCode, repeated.body).toBe(409);
            expect(repeated.json()).toEqual({ error: "plan_changed" });
            expect(writes).toEqual([{ product_id: plusProduct, proration_behavior: "invoice" }]);
        } finally {
            await app.close();
            await db.supporterRecord.deleteMany({ where: { accountId: account.id } });
        }
    });

    it.each(["month", "year"] as const)("moves monthly Pro to %s Plus at renewal", async (interval) => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const fake = createFakePolar();
        const monthly = { ...PLUS.prices[0], polarProductId: randomUUID() };
        const yearly = { ...monthly, interval: "year", amountMinor: 6900, polarProductId: randomUUID() };
        const plus = { ...PLUS, maxActiveSubscribers: 0, prices: [monthly, yearly] };
        const proPrice = { interval: "month", currency: "usd", amountMinor: 1900, polarProductId: randomUUID() };
        const pro = { ...PLUS, id: "pro", name: "Pro", limits: { ...PLUS.limits, pinnedSessions: 12 }, prices: [proPrice] };
        const target = interval === "year" ? yearly : monthly;
        const startsAt = "2026-03-01T00:00:00.000Z";
        const endsAt = "2026-04-01T00:00:00.000Z";
        const nextEnd = interval === "year" ? "2027-04-01T00:00:00.000Z" : "2026-05-01T00:00:00.000Z";
        const sub = subscription(account.id, "pro", {
            product_id: proPrice.polarProductId, currency: "usd", amount: proPrice.amountMinor,
            recurring_interval_count: 1, current_period_start: startsAt, current_period_end: endsAt,
        });
        fake.state.subscriptions.push(sub);
        const app = await buildApp({ ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, plans: [plus, pro], teams: null, supporter: null,
        }) }, async (input, init) => {
            if (new URL(String(input)).pathname === `/v1/subscriptions/${sub.id}` && init?.method === "PATCH") {
                const change = JSON.parse(String(init.body));
                if (change.product_id || change.pending_update === null) {
                    expect(new Headers(init.headers).get("Polar-Version")).toBe("2026-10");
                    expect(sub.cancel_at_period_end).toBe(false);
                    fake.state.unitMutations.push({ method: "PATCH", id: String(sub.id), body: change });
                    sub.pending_update = change.proration_behavior === "next_period" ? { product_id: change.product_id } : null;
                    return Response.json(sub);
                }
            }
            return fake.fetchImpl(input, init);
        });
        const headers = { "x-test-user-id": account.id };
        const get = (url: string) => app.inject({ method: "GET", url, headers });
        const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
        const read = async () => {
            const response = await get("/v1/account/plan");
            expect(response.statusCode, response.body).toBe(200);
            return AccountPlanResponseV1Schema.parse(response.json());
        };
        const refresh = async () => {
            const response = await post("/v1/billing/refresh", {});
            expect(response.statusCode, response.body).toBe(200);
            return read();
        };
        const occupancy = () => db.planSubscriberOccupancy.findMany({
            where: { subjectKind: "account", subjectId: account.id },
            select: { planId: true, endsAt: true },
        });
        const changes = () => fake.state.unitMutations.map(({ body }) => body);
        const requestChange = async (offerId: string, options: object = {}) => {
            const { plan } = await read();
            expect(plan).not.toBeNull();
            return post("/v1/billing/plan-switch", {
                offerId, ...options,
                reviewedSource: { subscriptionId: plan?.subscriptionId, planId: plan?.id,
                    interval: plan?.interval ?? "month", endsAt: plan?.endsAt, renews: plan?.renews },
            });
        };
        const switchToPlus = (options: object = {}) => requestChange("plus", { interval, ...options });
        const keepPro = () => requestChange("pro", { intervalChange: "keep" });
        const schedule = { product_id: target.polarProductId, proration_behavior: "next_period" };
        const estimate = () => get(`/v1/billing/plan-switch/estimate?product=plan:plus:${interval}`);
        try {
            vi.setSystemTime(new Date("2026-03-15T00:00:00Z"));
            const before = await refresh();
            expect(before.plan).toMatchObject({ id: "pro", subscriptionId: sub.id, endsAt: Date.parse(endsAt), renews: true });
            expect(before.limits).toMatchObject(pro.limits);
            expect(await occupancy()).toEqual([{ planId: "pro", endsAt: new Date(endsAt) }]);
            expect((await estimate()).json()).toEqual({ estimate: { amountMinor: 0, currency: "usd", startsAt: endsAt } });
            expect((await switchToPlus()).json()).toMatchObject({ status: "changed" });
            expect((await switchToPlus()).json()).toMatchObject({ status: "unchanged" });
            expect(changes()).toEqual([schedule]);
            const waiting = await refresh();
            expect(waiting.plan).toMatchObject({ ...before.plan, nextPlan: { planId: "plus", interval } });
            expect(waiting.limits).toEqual(before.limits);
            expect(await occupancy()).toEqual([{ planId: "pro", endsAt: new Date(endsAt) }]);
            expect((await keepPro()).json()).toMatchObject({ status: "changed" });
            expect((await keepPro()).json()).toMatchObject({ status: "unchanged" });
            expect((await read()).plan?.nextPlan).toBeUndefined();
            expect((await post(BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: sub.id })).json()).toEqual({ status: "scheduled" });
            expect((await read()).plan?.renews).toBe(false);
            expect((await estimate()).json()).toEqual({ estimate: { amountMinor: 0, currency: "usd", startsAt: endsAt } });
            const declined = await switchToPlus();
            expect(declined.statusCode).toBe(409);
            expect(declined.json()).toEqual({ error: "plan_ending" });
            expect(changes()).toEqual([schedule, { pending_update: null }, { cancel_at_period_end: true }]);
            expect((await switchToPlus({ renewalShown: true })).json()).toMatchObject({ status: "changed" });
            expect(changes().slice(-2)).toEqual([{ cancel_at_period_end: false }, schedule]);
            expect((await read()).plan).toMatchObject({ id: "pro", renews: true, nextPlan: { planId: "plus", interval } });

            vi.setSystemTime(new Date(endsAt));
            Object.assign(sub, {
                product_id: target.polarProductId, recurring_interval: interval, amount: target.amountMinor,
                pending_update: null, current_period_start: endsAt, current_period_end: nextEnd,
                product: { metadata: { happier_kind: "plus", happier_interval: interval } },
            });
            const renewed = await refresh();
            expect(renewed.plan).toMatchObject({ id: "plus", endsAt: Date.parse(nextEnd), renews: true });
            expect(renewed.plan?.interval ?? "month").toBe(interval);
            expect(renewed.plan?.nextPlan).toBeUndefined();
            expect(renewed.limits).toMatchObject(plus.limits);
            expect(await occupancy()).toEqual([{ planId: "plus", endsAt: new Date(nextEnd) }]);
        } finally {
            vi.useRealTimers();
            await app.close();
        }
    });

    it("buys yearly Plus, resets allowances monthly, switches in both directions and keeps the paid term with the offer removed", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const fake = createFakePolar();
        const checkoutId = randomUUID();
        const monthlyId = randomUUID();
        const yearlyId = randomUUID();
        const monthly = { ...PLUS.prices[0], polarProductId: monthlyId };
        const yearly = { interval: "year", amountMinor: 6900, currency: "usd", polarProductId: yearlyId };
        const plan = { ...PLUS, limits: { ...PLUS.limits, hostedAnalyticsEventsPerMonth: 100 }, prices: [monthly] };
        const config = (mapped: boolean) => JSON.stringify({
            v: 1, graceDays: 0, plans: [{ ...plan, prices: mapped ? [monthly, yearly] : [monthly] }],
            teams: null, supporter: null,
        });
        const subscriptionStart = "2026-03-01T00:00:00Z";
        const annualEnd = "2027-03-01T00:00:00Z";
        const sub = subscription(account.id, "plus", {
            product_id: yearlyId, recurring_interval: "year", recurring_interval_count: 1, amount: 6900, currency: "usd",
            discount_id: null, current_period_start: subscriptionStart, current_period_end: annualEnd,
            product: { metadata: { happier_kind: "plus", happier_interval: "year" } },
        });
        let checkoutStatus = "open";
        const changes: Record<string, unknown>[] = [];
        let failedChange: 402 | 504 | null = null;
        let loseResumeReply = false;
        let ordersUnavailable = false;
        let failedOrders = 0;
        let failedRestore: "refused" | "timeout" | "applied" | "unreadable" | null = null;
        const app = await buildApp({ ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: config(false) }, async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === "/v1/checkouts/" && init?.method === "POST") {
                expect(JSON.parse(String(init.body)).products).toEqual([yearlyId]);
                return Response.json({ id: checkoutId, url: "https://buy.polar.sh/session" });
            }
            if (pathname === `/v1/checkouts/${checkoutId}`) {
                return Response.json({ status: checkoutStatus, product_id: yearlyId, external_customer_id: account.id });
            }
            if (pathname === `/v1/subscriptions/${sub.id}` && init?.method === "PATCH") {
                const change = JSON.parse(String(init.body));
                changes.push(change);
                if (change.product_id && (sub.cancel_at_period_end || failedChange)) return new Response("{}", { status: failedChange ?? 403 });
                if (change.cancel_at_period_end === true && failedRestore) {
                    if (failedRestore === "refused") return Response.json({}, { status: 403 });
                    if (failedRestore === "applied") sub.cancel_at_period_end = true;
                    throw new DOMException("Test response timed out", "TimeoutError");
                }
                if (change.cancel_at_period_end === false && loseResumeReply) {
                    loseResumeReply = false;
                    sub.cancel_at_period_end = false;
                    throw new DOMException("Test response timed out", "TimeoutError");
                }
                if (typeof change.cancel_at_period_end === "boolean") sub.cancel_at_period_end = change.cancel_at_period_end;
                else if (change.proration_behavior === "next_period") sub.pending_update = { product_id: change.product_id };
                else if (change.pending_update === null) sub.pending_update = null;
                else if (change.product_id === yearlyId) Object.assign(sub, {
                    product_id: yearlyId, recurring_interval: "year", amount: 6900,
                    current_period_end: "2028-03-01T00:00:00Z",
                    product: { metadata: { happier_kind: "plus", happier_interval: "year" } },
                });
                return Response.json(sub);
            }
            if (pathname === "/v1/events/" || pathname === "/v1/disputes/") {
                const items = pathname === "/v1/events/" ? fake.state.orders.map(item => ({
                    name: "order.paid", source: "system", timestamp: item.created_at, metadata: { order_id: item.id },
                })) : [];
                return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
            }
            if (pathname === "/v1/subscriptions/" && failedRestore === "unreadable" && sub.cancel_at_period_end === false) {
                return Response.json({}, { status: 503 });
            }
            if (pathname === "/v1/orders/" && ordersUnavailable) {
                failedOrders++;
                return Response.json({}, { status: 503 });
            }
            return fake.fetchImpl(input, init);
        });
        const headers = { "x-test-user-id": account.id };
        const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
        const read = async () => {
            const response = await app.inject({ method: "GET", url: "/v1/account/plan?includeQuota=1", headers });
            expect(response.statusCode, response.body).toBe(200);
            return AccountPlanResponseV1Schema.parse(response.json());
        };
        const occupancy = () => db.planSubscriberOccupancy.findUniqueOrThrow({
            where: { subjectKind_subjectId_planId: { subjectKind: "account", subjectId: account.id, planId: "plus" } },
            select: { endsAt: true },
        });
        const open = () => post("/v1/billing/checkout", {
            product: "plan:plus:year", returnUrl: "https://app.happier.dev/settings/plan",
        });
        const check = () => post("/v1/billing/refresh", { checkoutId });
        const switchTo = (interval: "month" | "year", yes: object = {}) => post("/v1/billing/plan-switch", {
            offerId: "plus", interval, intervalChange: "reviewed",
            reviewedSource: { subscriptionId: sub.id, planId: "plus", interval: sub.recurring_interval,
                endsAt: Date.parse(String(sub.current_period_end)), renews: sub.cancel_at_period_end !== true },
            ...yes,
        });
        const estimate = (interval: "month" | "year") => app.inject({
            method: "GET", url: `/v1/billing/plan-switch/estimate?product=plan:plus:${interval}`, headers,
        });
        try {
            vi.setSystemTime(new Date("2026-03-15T00:00:00Z"));
            const prices = async () => (await read()).offers?.plans.find(item => item.id === "plus")?.prices;
            expect((await prices())?.map(price => price.interval)).toEqual(["month"]);
            expect((await open()).statusCode).toBe(404);
            process.env.HAPPIER_PLANS__CONFIG = config(true);
            expect(await prices()).toMatchObject([{ interval: "month", amountMinor: 699 }, { interval: "year", amountMinor: 6900 }]);
            expect((await open()).json()).toMatchObject({ checkoutId });
            expect((await check()).json()).toMatchObject({ checkoutReceipt: { status: "pending" } });
            checkoutStatus = "succeeded";
            fake.state.subscriptions.push(sub);
            fake.state.orders.push({
                ...order(account.id, "plus", "paid"), paid: true, product_id: yearlyId, checkout_id: checkoutId,
                subscription_id: sub.id, customer: { external_id: account.id },
            });
            expect((await check()).json()).toMatchObject({ checkoutReceipt: { status: "settled" } });
            await db.hostedUsageBucket.create({ data: {
                ownerKind: "account", ownerId: account.id, period: "2026-03", metric: "analytics_events", settled: 12,
            } });
            const annual = { id: "plus", interval: "year", endsAt: Date.parse(annualEnd), renews: true };
            const before = await read();
            expect(before.plan).toMatchObject(annual);
            expect(before.limits).toMatchObject(plan.limits);
            expect(before.quota?.meters).toContainEqual(expect.objectContaining({ metric: "analytics_events", used: 12 }));
            vi.setSystemTime(new Date("2026-04-01T00:00:00Z"));
            const after = await read();
            expect(after.plan).toMatchObject(annual);
            expect(after.quota?.meters).toContainEqual(expect.objectContaining({ metric: "analytics_events", used: 0 }));
            expect((await estimate("month")).json()).toMatchObject({
                estimate: { amountMinor: 0, currency: "usd", startsAt: new Date(annualEnd).toISOString() },
            });
            // Only the period of the next bill changes, and the App still hears of it, once.
            const changeSeq = async () => (await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq;
            const seqBeforeMonthly = await changeSeq();
            expect(await occupancy()).toEqual({ endsAt: new Date(annualEnd) });
            ordersUnavailable = true;
            expect((await switchTo("month")).statusCode).toBe(200);
            ordersUnavailable = false;
            expect(failedOrders).toBeGreaterThan(0);
            expect(await occupancy()).toEqual({ endsAt: new Date(annualEnd) });
            expect(await changeSeq()).toBe(seqBeforeMonthly + 1);
            await post("/v1/billing/refresh", {});
            expect(await changeSeq()).toBe(seqBeforeMonthly + 1);
            expect(changes.at(-1)).toEqual({ product_id: monthlyId, proration_behavior: "next_period" });
            expect((await read()).plan).toMatchObject({ ...annual, nextInterval: "month" });
            // Asking for the waiting change again restarts a cancelled renewal only after a yes that showed it.
            sub.cancel_at_period_end = true;
            expect((await switchTo("month")).statusCode).toBe(409);
            expect(sub.cancel_at_period_end).toBe(true);
            expect((await switchTo("month", { renewalShown: true })).statusCode).toBe(200);
            expect(sub).toMatchObject({ cancel_at_period_end: false, pending_update: { product_id: monthlyId } });
            expect((await switchTo("year")).statusCode).toBe(200);
            expect(changes.at(-1)).toEqual({ pending_update: null });
            expect((await read()).plan?.nextInterval).toBeUndefined();
            expect((await switchTo("month")).statusCode).toBe(200);
            vi.setSystemTime(new Date("2027-03-15T00:00:00Z"));
            Object.assign(sub, {
                product_id: monthlyId, recurring_interval: "month", amount: 699, pending_update: null,
                current_period_start: annualEnd, current_period_end: "2027-04-01T00:00:00Z",
                product: { metadata: { happier_kind: "plus" } },
            });
            await post("/v1/billing/refresh", {});
            expect((await read()).plan).toMatchObject({ id: "plus", renews: true, endsAt: Date.parse("2027-04-01T00:00:00Z") });
            expect((await estimate("year")).json()).toMatchObject({ estimate: { amountMinor: 6517, currency: "usd" } });
            // A declined card changes nothing: the ending plan still ends.
            sub.cancel_at_period_end = true;
            failedChange = 402;
            const declined = await switchTo("year", { renewalShown: true });
            expect(declined.statusCode, declined.body).toBe(402);
            expect(declined.json()).toEqual({ error: "payment_failed" });
            expect(sub.cancel_at_period_end).toBe(true);
            for (const restore of ["refused", "timeout", "applied", "unreadable"] as const) {
                expect((await post("/v1/billing/refresh", {})).statusCode).toBe(200);
                expect((await read()).plan).toMatchObject({ id: "plus", renews: false });
                changes.length = 0;
                failedRestore = restore;
                const result = await switchTo("year", { renewalShown: true });
                failedRestore = null;
                expect(changes).toEqual([
                    { cancel_at_period_end: false },
                    { product_id: yearlyId, proration_behavior: "invoice" },
                    { cancel_at_period_end: true },
                ]);
                expect(sub).toMatchObject({ product_id: monthlyId, cancel_at_period_end: restore === "applied" });
                expect(result.statusCode, result.body).toBe(restore === "applied" ? 402 : 503);
                expect(result.json()).toEqual({ error: restore === "applied" ? "payment_failed" : "plan_change_unconfirmed" });
                expect((await post("/v1/billing/refresh", {})).statusCode).toBe(200);
                expect((await read()).plan).toMatchObject({ id: "plus", renews: restore !== "applied" });
                sub.cancel_at_period_end = true;
            }
            // Polar gave no clear answer: the change may have been made and charged, so it is neither refused nor unavailable.
            failedChange = 504;
            const unconfirmed = await switchTo("year", { renewalShown: true });
            expect(unconfirmed.statusCode, unconfirmed.body).toBe(503);
            expect(unconfirmed.json()).toEqual({ error: "plan_change_unconfirmed" });
            sub.cancel_at_period_end = true;
            // Polar can apply Keep but lose its reply before the plan change is sent.
            failedChange = null;
            expect((await post("/v1/billing/refresh", {})).statusCode).toBe(200);
            expect((await read()).plan).toMatchObject({ id: "plus", renews: false });
            changes.length = 0;
            loseResumeReply = true;
            failedRestore = "applied";
            const interrupted = await switchTo("year", { renewalShown: true });
            failedRestore = null;
            expect(interrupted.statusCode, interrupted.body).toBe(503);
            expect(interrupted.json()).toEqual({ error: "provider_unavailable" });
            expect.soft(sub).toMatchObject({ product_id: monthlyId, cancel_at_period_end: true });
            expect.soft(changes).toEqual([{ cancel_at_period_end: false }, { cancel_at_period_end: true }]);
            expect.soft((await read()).plan).toMatchObject({ id: "plus", renews: false });
            expect((await post("/v1/billing/refresh", {})).statusCode).toBe(200);
            expect((await read()).plan).toMatchObject({ id: "plus", renews: false });

            // Retrying the authorized change keeps the plan going and charges the difference now.
            changes.length = 0;
            const seqBeforeYearly = await changeSeq();
            const oldMonthlyEnd = "2027-04-01T00:00:00Z";
            const newAnnualEnd = "2028-03-01T00:00:00Z";
            expect(await occupancy()).toEqual({ endsAt: new Date(oldMonthlyEnd) });
            const [other, store] = await Promise.all([
                db.account.create({ data: { publicKey: randomUUID() } }),
                db.account.create({ data: { publicKey: randomUUID(), plan: "plus", planSource: "app_store",
                    planEndsAt: new Date("2027-05-04T00:00:00Z") } }),
            ]);
            const team = await db.team.create({ data: { name: "Other Team" } });
            const unchangedTerms = [
                { subjectKind: "account", subjectId: account.id, planId: "entry", endsAt: new Date("2027-05-01T00:00:00Z") },
                { subjectKind: "account", subjectId: other.id, planId: "plus", endsAt: new Date("2027-05-02T00:00:00Z") },
                { subjectKind: "team", subjectId: team.id, planId: "team", endsAt: new Date("2027-05-03T00:00:00Z") },
                { subjectKind: "account", subjectId: store.id, planId: "plus", endsAt: store.planEndsAt },
            ];
            await db.planSubscriberOccupancy.createMany({ data: unchangedTerms });
            const failedBeforeYearly = failedOrders;
            ordersUnavailable = true;
            expect((await switchTo("year", { renewalShown: true })).statusCode).toBe(200);
            ordersUnavailable = false;
            expect(failedOrders).toBeGreaterThan(failedBeforeYearly);
            expect(await changeSeq()).toBe(seqBeforeYearly + 1);
            expect.soft(await occupancy()).toEqual({ endsAt: new Date(newAnnualEnd) });
            for (const { endsAt, ...subjectKind_subjectId_planId } of unchangedTerms) {
                await expect(db.planSubscriberOccupancy.findUniqueOrThrow({
                    where: { subjectKind_subjectId_planId }, select: { endsAt: true },
                })).resolves.toEqual({ endsAt });
            }
            expect.soft((await read()).plan).toMatchObject({ endsAt: Date.parse(newAnnualEnd) });
            expect(changes).toEqual([{ cancel_at_period_end: false }, { product_id: yearlyId, proration_behavior: "invoice" }]);
            expect(sub).toMatchObject({ product_id: yearlyId, cancel_at_period_end: false });
            expect((await read()).plan).toMatchObject({ id: "plus", interval: "year", renews: true });
            // Choosing the plan already held keeps it going too, as after a change whose answer was lost.
            sub.cancel_at_period_end = true;
            expect((await switchTo("year", { renewalShown: true })).statusCode).toBe(200);
            expect(sub.cancel_at_period_end).toBe(false);
            sub.cancel_at_period_end = true;
            process.env.HAPPIER_PLANS__CONFIG = config(false);
            expect((await check()).statusCode).toBe(200);
            expect((await read()).plan).toMatchObject({ id: "plus", interval: "year", renews: false, endsAt: Date.parse("2028-03-01T00:00:00Z") });
            expect((await prices())?.map(price => price.interval)).toEqual(["month"]);
            expect((await open()).statusCode).toBe(404);
        } finally {
            vi.useRealTimers();
            await app.close();
        }
    });

    it("settles the signed Supporter checkout when Polar reuses a customer with another external ID", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        const fake = createFakePolar();
        const checkoutId = randomUUID();
        const productId = randomUUID();
        const customerId = randomUUID();
        const env = { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null,
            supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: "usd",
                presets: { monthly: [500], once: [1000] }, polarProductIds: { once: productId } },
        }) };
        let openedCheckout: { products: string[]; external_customer_id: string; metadata: FakeItem["metadata"] } | undefined;
        const app = await buildApp(env, async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === "/v1/checkouts/" && init?.method === "POST") {
                openedCheckout = JSON.parse(String(init.body));
                return Response.json({ id: checkoutId, url: "https://buy.polar.sh/session" });
            }
            if (pathname === `/v1/checkouts/${checkoutId}` && openedCheckout) {
                return Response.json({ status: "succeeded", product_id: openedCheckout.products[0],
                    external_customer_id: openedCheckout.external_customer_id, customer_id: customerId });
            }
            return fake.fetchImpl(input, init);
        });
        const check = (reader = account.id) => app.inject({ method: "POST", url: "/v1/billing/refresh",
            headers: { "x-test-user-id": reader }, payload: { checkoutId } });
        try {
            const opened = await app.inject({ method: "POST", url: "/v1/billing/checkout",
                headers: { "x-test-user-id": account.id },
                payload: { product: "supporter:once", amountCents: 1000, returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(opened.statusCode, opened.body).toBe(200);
            expect(opened.json()).toMatchObject({ checkoutId });
            expect(openedCheckout).toMatchObject({ products: [productId], external_customer_id: account.id,
                metadata: { reference_id: account.id } });
            if (!openedCheckout) throw new Error("Polar did not receive the signed checkout");
            const paid = { ...order(account.id, "supporter_once", "paid"), id: `ord_${randomUUID()}`, product_id: openedCheckout.products[0],
                paid: true, net_amount: 1000, currency: "usd",
                checkout_id: checkoutId, customer_id: customerId, customer: { external_id: other.id },
                metadata: openedCheckout.metadata };
            fake.state.orders.push(paid);
            const sameCustomer = await check();
            expect(sameCustomer.statusCode, sameCustomer.body).toBe(200);
            expect(sameCustomer.json()).toMatchObject({ checkoutReceipt: { status: "settled" } });
            await expect(db.billingRevenueEntry.findUnique({ where: { id: `polar:order:${paid.id}` }, select: { accountId: true } }))
                .resolves.toEqual({ accountId: account.id });
            paid.customer_id = randomUUID();
            paid.customer.external_id = account.id;
            const differentCustomer = await check();
            expect(differentCustomer.statusCode, differentCustomer.body).toBe(200);
            expect(differentCustomer.json()).toMatchObject({ checkoutReceipt: { status: "pending" } });
            expect((await check(other.id)).json()).toMatchObject({ checkoutReceipt: { status: "refused", reason: "checkout_unavailable" } });
        } finally {
            await app.close();
        }
    });

    it("reports only the Voice Pack settled for the checkout being checked", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        fake.state.subscriptions.push(subscription(account.id, PLUS.id));
        const checkoutId = randomUUID();
        const unrelatedCheckoutId = randomUUID();
        const productId = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            VOICE_BRIDGE_WS_URL: "wss://voice.example.test/v1/realtime",
            VOICE_BRIDGE_SIGNING_SECRET: "test-signing-secret",
            VOICE_BRIDGE_INTERNAL_SECRET: "test-internal-secret",
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
                { minutes: 200, polarProductId: productId, amountMinor: 1200, currency: "usd" },
            ] }),
        };
        let status = "open";
        const reportedPaidOrders = new Set<string>();
        const app = await buildApp(env, async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === "/v1/checkouts/" && init?.method === "POST") {
                return Response.json({ id: checkoutId, url: "https://buy.polar.sh/session" });
            }
            if (pathname === `/v1/checkouts/${checkoutId}`) {
                return Response.json({ status, product_id: productId, external_customer_id: account.id });
            }
            if (pathname === "/v1/disputes/" || pathname === "/v1/events/") {
                const items = pathname === "/v1/events/" ? fake.state.orders.filter(item => reportedPaidOrders.has(String(item.id))).map(item => ({
                    name: "order.paid", source: "system", timestamp: item.created_at, metadata: { order_id: item.id },
                })) : [];
                return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
            }
            return fake.fetchImpl(input, init);
        });
        const check = (accountId = account.id) => app.inject({ method: "POST", url: "/v1/billing/refresh",
            headers: { "x-test-user-id": accountId }, payload: { checkoutId } });
        const paid = (checkout_id: string): FakeItem => ({
            ...order(account.id, "voice_pack", "paid"), paid: true, product_id: productId, checkout_id,
            customer: { external_id: account.id },
        });
        try {
            await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": account.id } });
            const opened = await app.inject({ method: "POST", url: "/v1/billing/checkout",
                headers: { "x-test-user-id": account.id },
                payload: { product: "voice_pack:200", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(opened.statusCode, opened.body).toBe(200);
            const unrelated = paid(unrelatedCheckoutId);
            fake.state.orders.push(unrelated);
            reportedPaidOrders.add(String(unrelated.id));
            const pending = await check();
            expect(pending.statusCode, pending.body).toBe(200);
            expect(pending.json()).toEqual({ ok: true, checkoutReceipt: { status: "pending" } });
            expect(opened.json()).toEqual({ url: "https://buy.polar.sh/session", checkoutId });
            // Only Check again without a checkout reads the provider lists; a checkout still open leaves them alone.
            expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id } })).toBe(0);
            await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": account.id } });
            expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id } })).toBe(1);

            status = "succeeded";
            expect((await check()).json()).toEqual({ ok: true, checkoutReceipt: { status: "pending" } });
            const ownOrder = paid(checkoutId);
            fake.state.orders.push(ownOrder);
            expect((await check()).json()).toEqual({ ok: true, checkoutReceipt: { status: "pending" } });
            reportedPaidOrders.add(String(ownOrder.id));
            const settled = { ok: true, checkoutReceipt: { status: "settled", purchasedMinutes: 200 } };
            expect((await check()).json()).toEqual(settled);
            expect((await check()).json()).toEqual(settled);
            expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id, polarOrderId: String(ownOrder.id) } })).toBe(1);
            expect((await check(other.id)).json()).toEqual({ ok: true, checkoutReceipt: { status: "refused", reason: "checkout_unavailable" } });
            status = "expired";
            expect((await check()).json()).toEqual({ ok: true, checkoutReceipt: { status: "refused", reason: "checkout_failed" } });
        } finally {
            await app.close();
        }
    });

    it("reads no provider list for a checkout that is not paid yet, and still settles once it is", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        fake.state.subscriptions.push(subscription(account.id, PLUS.id));
        const checkoutId = randomUUID();
        let status = "open";
        let listReads = 0;
        const app = await buildApp(CLOUD_ENV, async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === `/v1/checkouts/${checkoutId}`) {
                return Response.json({ status, product_id: randomUUID(), external_customer_id: account.id });
            }
            if (pathname === "/v1/subscriptions/" || pathname === "/v1/orders/") listReads += 1;
            return fake.fetchImpl(input, init);
        });
        const check = () => app.inject({ method: "POST", url: "/v1/billing/refresh",
            headers: { "x-test-user-id": account.id }, payload: { checkoutId } });
        try {
            for (const unpaid of ["open", "confirmed"]) {
                status = unpaid;
                expect((await check()).json()).toEqual({ ok: true, checkoutReceipt: { status: "pending" } });
            }
            expect(listReads).toBe(0);
            status = "succeeded";
            await check();
            expect(listReads).toBeGreaterThan(0);
        } finally {
            await app.close();
        }
    });

    it("grants, records and refunds a reused Polar customer's purchases and leaves an unproven customer's order unattributed", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const previous = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        // Polar reused the earlier Account's customer by email; its external ID still names that Account.
        const reused = { customer_id: "cus_reused", customer: { external_id: previous.id } };
        const plus = subscription(account.id, PLUS.id, reused);
        fake.state.subscriptions.push(plus);
        const checkoutId = randomUUID();
        const productId = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            VOICE_BRIDGE_WS_URL: "wss://voice.example.test/v1/realtime",
            VOICE_BRIDGE_SIGNING_SECRET: "test-signing-secret",
            VOICE_BRIDGE_INTERNAL_SECRET: "test-internal-secret",
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
                { minutes: 200, polarProductId: productId, amountMinor: 1200, currency: "usd" },
            ] }),
        };
        const paidAt = new Map<string, string>();
        const app = await buildApp(env, async (input, init) => {
            const url = new URL(String(input));
            const { pathname } = url;
            if (pathname === "/v1/checkouts/" && init?.method === "POST") {
                return Response.json({ id: checkoutId, url: "https://buy.polar.sh/session" });
            }
            if (pathname === `/v1/checkouts/${checkoutId}`) {
                return Response.json({ status: "succeeded", product_id: productId, external_customer_id: account.id, customer_id: "cus_reused" });
            }
            if (pathname === "/v1/events/" || pathname === "/v1/disputes/") {
                // Polar files order.paid under the order's customer, whose external ID is the stale one.
                const items = pathname === "/v1/disputes/" ? [] : fake.state.orders.filter(item => paidAt.has(String(item.id))
                    && (url.searchParams.getAll("customer_id").includes(String(item.customer_id))
                        || url.searchParams.get("external_customer_id") === (item.customer as { external_id?: string } | undefined)?.external_id))
                    .map(item => ({ name: "order.paid", source: "system", timestamp: paidAt.get(String(item.id)), metadata: { order_id: item.id } }));
                return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
            }
            const exact = fake.state.orders.find(item => pathname === `/v1/orders/${item.id}`);
            if (exact) return Response.json(exact);
            return fake.fetchImpl(input, init);
        });
        const refresh = (payload: object = {}) => app.inject({ method: "POST", url: "/v1/billing/refresh",
            headers: { "x-test-user-id": account.id }, payload });
        const deliver = (type: string, data: object) => {
            const body = JSON.stringify({ type, data });
            return app.inject({ method: "POST", url: "/v1/billing/polar", payload: body, headers: signedWebhookHeaders(body) });
        };
        const ledger = (id: string) => db.billingRevenueEntry.findUnique({ where: { id }, select: { accountId: true } });
        const balance = async () => (await inTx(tx => readVoicePackBalanceInTx(tx, account.id))).balance;
        try {
            expect((await refresh()).statusCode).toBe(200);
            const opened = await app.inject({ method: "POST", url: "/v1/billing/checkout", headers: { "x-test-user-id": account.id },
                payload: { product: "voice_pack:200", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(opened.statusCode, opened.body).toBe(200);
            const pack: FakeItem = { ...order(account.id, "voice_pack", "paid"), paid: true, product_id: productId, checkout_id: checkoutId,
                net_amount: 1200, currency: "usd", refunded_amount: 0, ...reused };
            const stranger: FakeItem = { ...order(account.id, "voice_pack", "paid"), paid: true, product_id: productId,
                net_amount: 1200, currency: "usd", customer_id: "cus_stranger", customer: { external_id: previous.id } };
            fake.state.orders.push(pack, stranger);
            const packPaidAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
            paidAt.set(String(pack.id), packPaidAt);
            paidAt.set(String(stranger.id), packPaidAt);

            // Voice Packs: the signed checkout and the subscription prove the reused customer, and its paid time comes from Polar.
            expect.soft((await refresh({ checkoutId })).json()).toEqual({ ok: true, checkoutReceipt: { status: "settled", purchasedMinutes: 200 } });
            await expect.soft(db.voicePackCreditEntry.findMany({ where: { polarOrderId: String(pack.id) }, select: { accountId: true, seconds: true, createdAt: true } }))
                .resolves.toEqual([{ accountId: account.id, seconds: 12_000, createdAt: new Date(packPaidAt) }]);

            // Ledger: a webhook renewal on the reused customer's own subscription belongs to the Account.
            const renewal: FakeItem = { ...order(account.id, PLUS.id, "paid"), paid: true, net_amount: 699, currency: "usd",
                subscription_id: plus.id, billing_reason: "subscription_cycle", ...reused };
            fake.state.orders.push(renewal);
            expect((await deliver("order.paid", { id: renewal.id, metadata: renewal.metadata })).statusCode).toBe(200);
            await expect.soft(ledger(`polar:order:${renewal.id}`)).resolves.toEqual({ accountId: account.id });

            // Cross-person refusal: an unproven customer naming another Account earns nothing and is attributed to no one.
            expect(await db.voicePackCreditEntry.count({ where: { polarOrderId: String(stranger.id) } })).toBe(0);
            expect(await ledger(`polar:order:${stranger.id}`)).toBeNull();
            expect(await db.billingRevenueEntry.count({ where: { accountId: previous.id } })).toBe(0);

            // Refund webhook: the reused customer's refund reaches the Account's ledger and Voice Pack balance.
            Object.assign(pack, { status: "refunded", refunded_amount: 1200 });
            const refund = { id: randomUUID(), order_id: pack.id, status: "succeeded", amount: 1200, currency: "usd",
                created_at: new Date().toISOString() };
            expect((await deliver("refund.created", refund)).statusCode).toBe(200);
            await expect.soft(ledger(`polar:refund:${refund.id}`)).resolves.toEqual({ accountId: account.id });
            expect.soft(await balance()).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("credits a Voice Pack from its first signed order event alone when Polar reused another Account's customer", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        const checkoutId = randomUUID();
        const productId = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            VOICE_BRIDGE_WS_URL: "wss://voice.example.test/v1/realtime",
            VOICE_BRIDGE_SIGNING_SECRET: "test-signing-secret",
            VOICE_BRIDGE_INTERNAL_SECRET: "test-internal-secret",
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
                { minutes: 200, polarProductId: productId, amountMinor: 1200, currency: "usd" },
            ] }),
        };
        // Polar matched the buyer's email to a customer another Account created, so the nested external ID is stale.
        const packOrder: FakeItem = {
            ...order(account.id, "voice_pack", "paid"), paid: true, product_id: productId, checkout_id: checkoutId,
            customer_id: "cus_reused", customer: { external_id: other.id },
        };
        fake.state.orders.push(packOrder);
        const app = await buildApp(env, async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === `/v1/checkouts/${checkoutId}`) {
                return Response.json({ status: "succeeded", product_id: productId, external_customer_id: account.id, customer_id: "cus_reused" });
            }
            if (pathname === "/v1/disputes/" || pathname === "/v1/events/") {
                const items = pathname === "/v1/events/" ? [{
                    name: "order.paid", source: "system", timestamp: packOrder.created_at, metadata: { order_id: packOrder.id },
                }] : [];
                return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
            }
            return fake.fetchImpl(input, init);
        });
        const deliver = (ref: string) => {
            const body = JSON.stringify({ type: "order.paid", data: { id: packOrder.id, checkout_id: checkoutId, metadata: { reference_id: ref } } });
            return app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(body), payload: body });
        };
        const credits = (accountId: string) => db.voicePackCreditEntry.count({ where: { accountId, polarOrderId: String(packOrder.id) } });
        try {
            // No browser return and no subscription: the signed event is the only arrival.
            expect((await deliver(account.id)).statusCode).toBe(200);
            expect(await credits(account.id)).toBe(1);
            expect((await deliver(account.id)).statusCode).toBe(200);
            expect(await credits(account.id)).toBe(1);
            // The checkout belongs to the buyer, so an event naming another Account proves nothing for it.
            expect((await deliver(other.id)).statusCode).toBe(200);
            expect(await credits(other.id)).toBe(0);
            expect(await db.voicePackCreditEntry.count({ where: { accountId: other.id } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("only sends eligible Voice Pack checkouts to Polar", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        const sub = subscription(account.id, PLUS.id);
        fake.state.subscriptions.push(sub);
        const productId = "897b5f06-d925-45a8-8de7-af2815372d02";
        const env = { ...CLOUD_ENV, HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
            { minutes: 200, polarProductId: productId, amountMinor: 1200, currency: "usd" },
        ] }) };
        const checkout = vi.fn<(body: RequestInit["body"]) => Response>()
            .mockImplementation(() => Response.json({ url: "https://buy.polar.sh/session", id: "9e6d11a5-a9e1-4f2c-8d55-300a20f21746" }));
        const app = await buildApp(env, (input, init) => new URL(String(input)).pathname === "/v1/checkouts/"
            ? Promise.resolve(checkout(init?.body)) : fake.fetchImpl(input, init));
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, fake.fetchImpl);
        const returnUrl = "https://app.happier.dev/settings/plan";
        const openPackCheckout = () => app.inject({ method: "POST", url: "/v1/billing/checkout",
            headers: { "x-test-user-id": account.id }, payload: { product: "voice_pack:200", returnUrl } });
        try {
            await reconcileBillingForRef(account.id, { env, polar });
            process.env.HAPPIER_FEATURE_VOICE__ENABLED = "true";
            delete process.env.VOICE_BRIDGE_WS_URL;
            const bridgeUnavailable = await openPackCheckout();
            expect(bridgeUnavailable.statusCode, bridgeUnavailable.body).toBe(503);
            expect(bridgeUnavailable.json()).toEqual({ error: "provider_unavailable" });
            expect(checkout).not.toHaveBeenCalled();
            Object.assign(process.env, {
                VOICE_BRIDGE_WS_URL: "wss://voice.example.test/v1/realtime",
                VOICE_BRIDGE_SIGNING_SECRET: "test-signing-secret",
                VOICE_BRIDGE_INTERNAL_SECRET: "test-internal-secret",
            });
            const allowed = await openPackCheckout();
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toEqual({ url: "https://buy.polar.sh/session", checkoutId: "9e6d11a5-a9e1-4f2c-8d55-300a20f21746" });
            expect(JSON.parse(String(checkout.mock.calls[0]?.[0]))).toEqual({
                products: [productId], external_customer_id: account.id, metadata: { reference_id: account.id }, success_url: returnUrl,
            });
            sub.status = "past_due";
            sub.current_period_end = new Date(Date.now() - 91 * DAY_MS).toISOString();
            await reconcileBillingForRef(account.id, { env, polar });
            const refused = await openPackCheckout();
            expect(refused.statusCode, refused.body).toBe(404);
            expect(refused.json()).toEqual({ error: "checkout_unavailable" });
            expect(checkout).toHaveBeenCalledOnce();
        } finally {
            await app.close();
        }
    });

    async function createAccountWithSessions(count: number) {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const sessionIds: string[] = [];
        for (let index = 0; index < count; index++) {
            sessionIds.push((await db.session.create({
                data: { accountId: account.id, tag: `s-${randomUUID()}`, metadata: "{}", metadataVersion: 0, agentState: null, agentStateVersion: 0 },
                select: { id: true },
            })).id);
        }
        return { accountId: account.id, sessionIds };
    }

    async function verifyMonthlyUnits() {
        const managedSku = randomUUID();
        const monitorSku = randomUUID();
        const serverId = `srv_${"c".repeat(32)}`;
        const polar = createFakePolar();
        let holdSubscriptionRead: (() => Promise<void>) | undefined;
        let holdRevocation: (() => Promise<void>) | undefined;
        let loseNextPatch = false;
        let loseNextRevoke = false;
        let refuseNextPatch: 402 | 422 | undefined;
        let loseResponseAfterNextPatch = false;
        let finishLostPatch: (() => Promise<Response>) | undefined;
        const env = { ...CLOUD_ENV, HAPPIER_SERVER_IDENTITY_ID: serverId, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, supporter: null, teams: null,
            plans: [{ ...PLUS, name: 'Pro · Always-On', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
                limits: { ...PLUS.limits, includedManagedServers: 3, includedServerMonitors: 1 } }],
            alwaysOn: { planId: PLUS.id, managedServers: { polarProductId: managedSku, amountMinor: 400 },
                serverMonitors: { polarProductId: monitorSku, amountMinor: 900 } },
        }) };
        let providerReads = 0;
        const fetchImpl: typeof fetch = async (input, init) => {
            if (new URL(String(input)).pathname === '/v1/subscriptions/') {
                providerReads++;
                if (holdSubscriptionRead) {
                    const hold = holdSubscriptionRead;
                    holdSubscriptionRead = undefined;
                    const snapshot = await polar.fetchImpl(input, init);
                    await hold();
                    return snapshot;
                }
            }
            if (init?.method === "DELETE") {
                await holdRevocation?.();
                if (loseNextRevoke) {
                    loseNextRevoke = false;
                    throw new Error("Polar connection closed before deletion");
                }
            }
            if (init?.method === "PATCH" && loseNextPatch) {
                loseNextPatch = false;
                finishLostPatch = () => polar.fetchImpl(input, init);
                throw new Error("Polar connection closed before the response reached the Home");
            }
            if (init?.method === "PATCH" && refuseNextPatch) {
                const status = refuseNextPatch;
                refuseNextPatch = undefined;
                const body = status === 402 ? { error: "PaymentFailed", detail: "Payment failed" } : { detail: "invalid request" };
                return Response.json(body, { status });
            }
            if (init?.method === "PATCH" && loseResponseAfterNextPatch) {
                loseResponseAfterNextPatch = false;
                const committed = await polar.fetchImpl(input, init);
                expect(committed.ok).toBe(true);
                throw new Error("Polar connection closed after applying the quantity change");
            }
            return await polar.fetchImpl(input, init);
        };
        const registerRoutes: typeof registerDeploymentRoutes = app => {
            registerDeploymentRoutes(app);
            registerHomeMonitorRoutes(app);
            registerAlwaysOnServerEnrollmentRoutes(app);
        };
        let app = await buildApp(env, fetchImpl, registerRoutes);
        try {
            const { accountId } = await createAccountWithSessions(0);
            await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
            const source = await inTx(tx => createProjectSourceInTx(tx, accountId,
                { serverId, requestKey: randomUUID(), name: "Monthly deployment capacity" }));
            if (!source.ok) throw new Error(source.error);
            const viewer = await createAccountWithSessions(0);
            await db.projectSource.update({
                where: { id: source.source.id },
                data: { audience: [{ principal: { kind: 'account', accountId: viewer.accountId }, level: 'view' }] },
            });
            const machines = await Promise.all(Array.from({ length: 5 }, (_, index) => db.machine.create({ data: {
                id: randomUUID(), accountId, installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: `Host ${index}`, platform: "linux", happyCliVersion: "test",
                    homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            } })));
            const content = async (kind: string) => {
                const created = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(),
                    header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: "Monthly capacity" })),
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "{}" })),
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
                if (!created.ok) throw new Error(created.error);
                return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            };
            const environmentContent = await content("deployment-environment.v1");
            const environments = await Promise.all(machines.map(machine => db.deploymentEnvironment.create({ data: {
                ...environmentContent, projectSourceId: source.source.id, createdByAccountId: accountId,
                controllerMachineId: machine.id, purpose: "standard", deployerMode: "managers", protection: "nonProduction",
            } })));
            const targetContent = await content("deployment-target-link.v1");
            async function place(index: number) {
                const machine = machines[index]!;
                const environment = environments[index]!;
                return await app.inject({ method: "POST", url: `/v1/deployments/environments/${environment.id}/targets`,
                    headers: { "x-test-user-id": accountId }, payload: {
                        ...targetContent, serverId, environmentId: environment.id, expectedRevision: environment.revision,
                        targetId: "own-server", role: "runtime", requestKey: randomUUID(),
                        machines: [{ machineId: machine.id, installationId: machine.installationId! }],
                    } });
            }
            const enroll = (index: number, enabled = true) => app.inject({
                method: 'POST', url: '/v1/machines/always-on/enrollment/set', headers: { 'x-test-user-id': accountId },
                payload: { machineId: machines[index]!.id, enabled },
            });
            const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({
                method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": accountId },
            })).json());
            const automation = await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
                automationId: randomUUID(), name: 'Monthly monitor capacity', enabled: true,
                executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} } } } },
                assignments: [{ machineId: machines[0]!.id }], triggers: [],
            }) });
            const monitor = (triggerId: string, placement: 'server' | 'disabled' = 'server') => app.inject({
                method: 'POST', url: '/v1/automations/home-monitor/placement', headers: { 'x-test-user-id': accountId },
                payload: { placement, automationId: automation.id, triggerId, ...(placement === 'server' ? {
                    expectedRevision: null, definition: { kind: 'http', target: { endpoint: `https://example.com/${triggerId}`, expectStatus: 200 },
                        intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
                } : { expectedRevision: 0 }) },
            });
            const update = async (signed: boolean) => {
                const payload = JSON.stringify({ type: "subscription.updated", data: { units: 90, metadata: { reference_id: accountId } } });
                return await app.inject({ method: "POST", url: "/v1/billing/polar", payload,
                    headers: signed ? signedWebhookHeaders(payload) : { "content-type": "application/json" },
                });
            };
            const resize = (addOn: "managedServers" | "serverMonitors", units: number) => app.inject({
                method: "POST", url: "/v1/billing/always-on/add-ons/set", headers: { "x-test-user-id": accountId },
                payload: { addOn, units },
            });
            const readsBeforeFreeResize = providerReads;
            const freeResize = await resize("managedServers", 1);
            expect(freeResize.statusCode, freeResize.body).toBe(409);
            expect(freeResize.json()).toEqual({ ok: false, error: 'always_on_unavailable' });
            expect(providerReads).toBe(readsBeforeFreeResize);
            expect((await resize("managedServers", 0)).json()).toEqual({ ok: true, kind: 'updated', units: 0 });
            const manual = await place(4);
            expect(manual.statusCode, manual.body).toBe(200);
            expect((await readPlan()).usage.managedServers).toBe(0);
            expect((await readPlan()).offers?.alwaysOn?.alwaysOn.monthlyPriceCents).toBe(1900);
            const freeRefusal = await enroll(0);
            expect(freeRefusal.statusCode, freeRefusal.body).toBe(409);
            expect(freeRefusal.json()).toMatchObject({ error: "managed_server_limit", included: 0, current: 0,
                pricePreview: { amountMinor: 400, interval: "month", currency: "usd", unitsPerPack: 1 } });
            const freeMonitor = await monitor(randomUUID());
            expect(freeMonitor.statusCode, freeMonitor.body).toBe(409);
            expect(freeMonitor.json()).toMatchObject({ error: 'server_monitor_limit', included: 0, current: 0,
                pricePreview: { amountMinor: 900, interval: 'month', currency: 'usd', unitsPerPack: 25 } });
            const monitorPack = subscription(accountId, "server-monitors", { product_id: monitorSku, units: 2 });
            const managed = subscription(accountId, "managed-servers", { product_id: managedSku, units: 2 });
            polar.state.subscriptions.push(subscription(accountId, "plus"), monitorPack,
                subscription(accountId, "managed-servers", { product_id: randomUUID(), units: 99 }));
            expect((await update(false)).statusCode).toBe(403);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(0);
            expect((await update(true)).statusCode).toBe(200);
            for (const index of [0, 1, 2]) {
                const response = await enroll(index);
                expect(response.statusCode, response.body).toBe(200);
            }
            const fourth = await enroll(3);
            expect(fourth.statusCode, fourth.body).toBe(409);
            expect(fourth.json()).toMatchObject({ error: "managed_server_limit", included: 3, current: 3 });
            polar.state.subscriptions.push(managed);
            async function reduceDuringAdmission(addOn: Parameters<typeof resize>[0], admit: () => ReturnType<typeof resize>) {
                let reachedProvider!: () => void;
                const atProvider = new Promise<void>(resolve => { reachedProvider = resolve; });
                let releaseProvider!: () => void;
                const providerReleased = new Promise<void>(resolve => { releaseProvider = resolve; });
                holdRevocation = async () => {
                    reachedProvider();
                    await providerReleased;
                };
                const reduction = resize(addOn, 0);
                try {
                    await Promise.race([atProvider, reduction.then(response => {
                        throw new Error(`Reduction settled before Polar revoke: ${response.statusCode} ${response.body}`);
                    })]);
                    // A webhook may read the former quantity while the admitted change is in flight.
                    expect((await update(true)).statusCode).toBe(200);
                    const competingResize = await resize(addOn, 1);
                    expect(competingResize.statusCode, competingResize.body).toBe(409);
                    expect(competingResize.json()).toEqual({ ok: false, error: 'add_on_change_pending' });
                    return await admit();
                } finally {
                    releaseProvider();
                    holdRevocation = undefined;
                    const response = await reduction;
                    expect(response.statusCode, response.body).toBe(200);
                }
            }
            const changed = await resize("managedServers", 1);
            expect(changed.statusCode, changed.body).toBe(200);
            expect(changed.json()).toEqual({ ok: true, kind: "updated", units: 1 });
            expect(polar.state.unitMutations).toEqual([{ method: "PATCH", id: managed.id, body: { units: 1 } }]);
            // Confirmed capacity must be usable by the first enrollment, even before Polar's webhook.
            const admitted = await enroll(3);
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect((await update(true)).statusCode).toBe(200);
            const linked = await place(3);
            expect(linked.statusCode, linked.body).toBe(200);
            expect(await db.accountChange.count({ where: {
                accountId: viewer.accountId, entityId: {
                    startsWith: `deployment-environment:${encodeURIComponent(environments[3]!.id)}:`,
                },
            } })).toBeGreaterThan(0);
            const reduction = await resize("managedServers", 0);
            expect(reduction.statusCode, reduction.body).toBe(409);
            expect(reduction.json()).toMatchObject({ error: "managed_server_limit", included: 3, current: 4 });
            const paid = await readPlan();
            expect(paid.limits).toMatchObject({ includedManagedServers: 3, managedServers: 4, includedServerMonitors: 1, serverMonitors: 51 });
            expect(paid.offers?.alwaysOn).toMatchObject({ managedServers: { addOnUnits: 1 }, serverMonitors: { addOnUnits: 2 } });
            const changeCount = await db.accountChange.count({ where: { accountId } });
            expect((await update(true)).statusCode).toBe(200);
            expect(await db.accountChange.count({ where: { accountId } })).toBe(changeCount);
            expect((await resize("serverMonitors", 1)).statusCode).toBe(200);
            const firstMonitor = await monitor(randomUUID());
            expect(firstMonitor.statusCode, firstMonitor.body).toBe(200);
            const secondMonitorId = randomUUID();
            const secondMonitor = await monitor(secondMonitorId);
            expect(secondMonitor.statusCode, secondMonitor.body).toBe(200);
            const monitorReduction = await resize('serverMonitors', 0);
            expect(monitorReduction.statusCode, monitorReduction.body).toBe(409);
            expect(monitorReduction.json()).toMatchObject({ error: 'server_monitor_limit', included: 1, current: 2 });
            expect((await monitor(secondMonitorId, 'disabled')).statusCode).toBe(200);
            const racingMonitorId = randomUUID();
            const racingMonitor = await reduceDuringAdmission("serverMonitors", () => monitor(racingMonitorId));
            expect.soft(racingMonitor.json()).toMatchObject({ error: "server_monitor_limit", included: 1, current: 1 });
            if (racingMonitor.statusCode === 200) await monitor(racingMonitorId, "disabled");
            expect(polar.state.unitMutations.slice(1)).toEqual([
                { method: "PATCH", id: monitorPack.id, body: { units: 1 } },
                { method: "DELETE", id: monitorPack.id, body: null },
            ]);
            expect((await monitor(randomUUID())).json()).toMatchObject({
                error: 'server_monitor_limit', included: 1, current: 1,
            });
            expect((await update(true)).statusCode).toBe(200);
            const limit = await monitor(randomUUID());
            expect(limit.statusCode, limit.body).toBe(409);
            expect(limit.json()).toMatchObject({ error: 'server_monitor_limit', included: 1, current: 1 });
            expect((await readPlan()).limits).toMatchObject({ managedServers: 4, serverMonitors: 1 });
            const disabled = await enroll(3, false);
            expect(disabled.statusCode, disabled.body).toBe(200);
            const racingEnrollment = await reduceDuringAdmission("managedServers", () => enroll(3));
            expect.soft(racingEnrollment.json()).toMatchObject({ error: "managed_server_limit", included: 3, current: 3 });
            expect(polar.state.unitMutations.at(-1)).toEqual({ method: "DELETE", id: managed.id, body: null });
            expect((await update(true)).statusCode).toBe(200);
            expect((await readPlan()).limits).toMatchObject({ managedServers: 3, serverMonitors: 1 });

            const replacement = subscription(accountId, "managed-servers", { product_id: managedSku, units: 2 });
            polar.state.subscriptions.push(replacement);
            expect((await update(true)).statusCode).toBe(200);
            loseNextPatch = true;
            expect((await resize("managedServers", 1)).json()).toEqual({ ok: false, error: "add_on_change_pending" });
            expect(finishLostPatch).toBeDefined();

            // Recreate the service and its routes against the same database while Polar still reports 2.
            await app.close();
            app = await buildApp(env, fetchImpl, registerRoutes);
            expect((await update(true)).statusCode).toBe(200);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(2);
            expect((await enroll(3)).statusCode).toBe(200);
            expect((await enroll(4)).json()).toMatchObject({ error: "managed_server_limit", current: 4 });
            const writesBeforeReadback = polar.state.unitMutations.length;
            expect((await resize("managedServers", 2)).json()).toEqual({ ok: false, error: "add_on_change_pending" });
            expect((await resize("managedServers", 1)).json()).toEqual({ ok: false, error: "add_on_change_pending" });
            expect(polar.state.unitMutations).toHaveLength(writesBeforeReadback);
            await finishLostPatch?.();
            expect((await update(true)).statusCode).toBe(200);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(1);

            expect((await resize("managedServers", 2)).statusCode).toBe(200);
            expect((await update(true)).statusCode).toBe(200);
            refuseNextPatch = 422;
            expect((await resize("managedServers", 1)).json()).toEqual({ ok: false, error: "provider_unavailable" });
            expect((await enroll(4)).statusCode).toBe(200);

            refuseNextPatch = 402;
            const writesBeforeDecline = polar.state.unitMutations.length;
            const declined = await resize("managedServers", 3);
            expect({ status: declined.statusCode, body: declined.json() }).toEqual({
                status: 402, body: { error: "payment_failed" },
            });
            expect(replacement.units).toBe(2);
            expect(polar.state.unitMutations).toHaveLength(writesBeforeDecline);
            expect(await db.alwaysOnAddOnChange.count({ where: { accountId, productId: managedSku } })).toBe(0);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(2);

            const retried = await resize("managedServers", 3);
            expect(retried.statusCode, retried.body).toBe(200);
            expect(retried.json()).toEqual({ ok: true, kind: "updated", units: 3 });
            expect(replacement.units).toBe(3);
            expect(polar.state.unitMutations.slice(writesBeforeDecline)).toEqual([
                { method: "PATCH", id: replacement.id, body: { units: 3 } },
            ]);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(3);

            loseResponseAfterNextPatch = true;
            expect((await resize("managedServers", 2)).json()).toEqual({ ok: false, error: "add_on_change_pending" });
            expect(replacement.units).toBe(2);
            expect(await db.alwaysOnAddOnChange.count({ where: { accountId, productId: managedSku } })).toBe(1);
            const writesAfterLostResponse = polar.state.unitMutations.length;
            expect((await update(true)).statusCode).toBe(200);
            expect(await db.alwaysOnAddOnChange.count({ where: { accountId, productId: managedSku } })).toBe(0);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(2);
            expect(polar.state.unitMutations).toHaveLength(writesAfterLostResponse);

            const polarConfig = readPolarConfig(env);
            if (!polarConfig) throw new Error("Expected test Polar configuration");
            let subscriptionLists = 0;
            const recoveryPolar = createPolarClient(polarConfig, async (input, init) => {
                if (new URL(String(input)).pathname === '/v1/subscriptions/') subscriptionLists++;
                return await fetchImpl(input, init);
            });
            async function sweepAddOnRecovery() {
                const before = subscriptionLists;
                await reconcileBillingForRef(accountId, {
                    polar: recoveryPolar, env,
                    recoverAlwaysOnAddOns: snapshot => recoverPendingPolarAddOnChanges(snapshot, { polar: recoveryPolar, env }),
                });
                expect(subscriptionLists - before).toBe(1);
            }
            // Discard the outbound write entirely, as if the service died after committing its dispatch claim.
            expect((await enroll(4, false)).statusCode).toBe(200);
            expect((await enroll(3, false)).statusCode).toBe(200);
            loseNextPatch = true;
            expect((await resize("managedServers", 1)).json()).toEqual({ ok: false, error: "add_on_change_pending" });
            finishLostPatch = undefined;
            await app.close();
            app = await buildApp(env, fetchImpl, registerRoutes);
            const writesBeforeSweep = polar.state.unitMutations.length;
            await sweepAddOnRecovery();
            expect(polar.state.unitMutations).toHaveLength(writesBeforeSweep);
            expect((await enroll(3)).statusCode).toBe(200);
            expect((await enroll(4)).json()).toMatchObject({ error: "managed_server_limit", current: 4 });
            expect((await enroll(3, false)).statusCode).toBe(200);
            replacement.status = 'canceled';
            expect((await update(true)).statusCode).toBe(200);
            expect((await resize("managedServers", 0)).json()).toEqual({ ok: true, kind: "updated", units: 0 });

            const originalMonitorPack = subscription(accountId, "server-monitors", { product_id: monitorSku, units: 1 });
            polar.state.subscriptions.push(originalMonitorPack);
            expect((await update(true)).statusCode).toBe(200);
            loseNextRevoke = true;
            expect((await resize("serverMonitors", 0)).json()).toEqual({ ok: false, error: "add_on_change_pending" });
            expect((await monitor(randomUUID())).json()).toMatchObject({ error: "server_monitor_limit", current: 1 });

            // Recovery may replay exact cancellation IDs, even if a separate checkout created a new subscription.
            const replacementMonitorPack = subscription(accountId, "server-monitors", { product_id: monitorSku, units: 1 });
            polar.state.subscriptions.push(replacementMonitorPack);
            // The dispatched change survives loss of its local provider projection.
            // No base-plan or Vault candidate will select this Account.
            await inTx(async tx => {
                await tx.account.update({ where: { id: accountId }, data: {
                    plan: null, planSource: null, planEndsAt: null, planRenews: false,
                } });
                await clearProviderPlanCandidatesInTx(tx, accountId);
                expect(await tx.planGrant.count({ where: { accountId } })).toBe(0);
                expect(await readProviderPlanCandidatesInTx(tx, accountId, new Date())).toEqual({
                    hasSnapshot: false, verified: false, candidates: [],
                });
            });
            const workerAccountReadbacks: string[] = [];
            const worker = startBillingReconciliationWorker({
                env,
                fetchImpl: async (input, init) => {
                    const url = new URL(String(input));
                    const ref = url.searchParams.get("metadata[reference_id]");
                    if (url.pathname === "/v1/subscriptions/" && ref) workerAccountReadbacks.push(ref);
                    return await fetchImpl(input, init);
                },
            });
            if (!worker) throw new Error("Expected Polar billing worker");
            try {
                await vi.waitFor(() => {
                    expect(polar.state.unitMutations.at(-1)).toEqual({ method: "DELETE", id: originalMonitorPack.id, body: null });
                }, { timeout: 5_000 });
            } finally {
                await worker.stop();
            }
            expect(workerAccountReadbacks.filter(ref => ref === accountId)).toHaveLength(1);
            expect(workerAccountReadbacks).not.toContain(viewer.accountId);
            expect(replacementMonitorPack.status).toBe("active");
            expect((await readPlan()).offers?.alwaysOn?.serverMonitors.addOnUnits).toBe(1);
            expect((await update(true)).statusCode).toBe(200);
            expect((await monitor(randomUUID())).statusCode).toBe(200);

            // Fill the included check and the first 25-check pack before buying more capacity.
            for (let placed = 2; placed < 26; placed++) {
                expect((await monitor(randomUUID())).statusCode).toBe(200);
            }
            expect((await monitor(randomUUID())).json()).toMatchObject({
                error: 'server_monitor_limit', included: 1, current: 26,
            });

            // A provider read that started before the newer resize cannot charge for another pack after it settles.
            let captured!: () => void;
            let release!: () => void;
            const atRead = new Promise<void>(resolve => { captured = resolve; });
            const releaseRead = new Promise<void>(resolve => { release = resolve; });
            holdSubscriptionRead = async () => { captured(); await releaseRead; };
            const mutationsBefore = polar.state.unitMutations.length;
            const older = resize("serverMonitors", 3);
            try {
                await Promise.race([atRead, older.then(response => {
                    throw new Error(`Resize settled before its provider read: ${response.statusCode}`);
                })]);
                let capturedWebhook!: () => void;
                let releaseWebhook!: () => void;
                const atWebhookRead = new Promise<void>(resolve => { capturedWebhook = resolve; });
                const webhookReleased = new Promise<void>(resolve => { releaseWebhook = resolve; });
                holdSubscriptionRead = async () => { capturedWebhook(); await webhookReleased; };
                const staleWebhook = update(true);
                try {
                    await Promise.race([atWebhookRead, staleWebhook.then(response => {
                        throw new Error(`Webhook settled before its provider read: ${response.statusCode}`);
                    })]);
                    expect((await resize("serverMonitors", 2)).json()).toEqual({ ok: true, kind: "updated", units: 2 });
                    const firstPlacement = await monitor(randomUUID());
                    expect(firstPlacement.statusCode, firstPlacement.body).toBe(200);
                } finally {
                    releaseWebhook();
                    expect((await staleWebhook).statusCode).toBe(200);
                }
                expect((await readPlan()).offers?.alwaysOn?.serverMonitors.addOnUnits).toBe(2);
            } finally {
                release();
                await older;
            }
            expect((await older).json()).toEqual({ ok: false, error: 'add_on_change_pending' });
            expect(polar.state.unitMutations.slice(mutationsBefore)).toEqual([
                { method: "PATCH", id: replacementMonitorPack.id, body: { units: 2 } },
            ]);
            const afterIncrease = await db.accountChange.count({ where: { accountId } });
            expect((await update(true)).statusCode).toBe(200);
            expect(await db.accountChange.count({ where: { accountId } })).toBe(afterIncrease);
            expect(polar.state.unitMutations).toHaveLength(mutationsBefore + 1);

            refuseNextPatch = 422;
            expect((await resize("serverMonitors", 3)).json()).toEqual({ ok: false, error: "provider_unavailable" });
            expect((await readPlan()).offers?.alwaysOn?.serverMonitors.addOnUnits).toBe(2);
            loseNextPatch = true;
            expect((await resize("serverMonitors", 3)).json()).toEqual({ ok: false, error: "add_on_change_pending" });
            expect((await readPlan()).offers?.alwaysOn?.serverMonitors.addOnUnits).toBe(2);
            expect(await db.accountChange.count({ where: { accountId } })).toBe(afterIncrease);
            expect(polar.state.unitMutations).toHaveLength(mutationsBefore + 1);
        } finally {
            await app.close();
        }
    }

    it("records Always-On consent before the first Monitor pack checkout", async () => {
        const { accountId } = await createAccountWithSessions(0);
        const polar = createFakePolar();
        const monitorSku = randomUUID();
        polar.state.subscriptions.push(subscription(accountId, PLUS.id));
        const env = {
            ...CLOUD_ENV,
            HAPPIER_CANONICAL_SERVER_URL: "https://api.happier.dev",
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, supporter: null, teams: null, plans: [ENTRY, PLUS],
                alwaysOn: { planId: PLUS.id, managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
                    serverMonitors: { polarProductId: monitorSku, amountMinor: 900 } },
            }),
        };
        const recorded = () => db.accountLegalAcceptance.count({
            where: { accountId, termsVersion: HAPPIER_CLOUD_TERMS_VERSION, context: "always_on" },
        });
        const checkout = vi.fn(async () => {
            expect(await recorded()).toBe(1);
            return Response.json({ url: "https://polar.sh/checkout/monitor-pack" });
        });
        const app = await buildApp(env, (input, init) => new URL(String(input)).pathname === "/v1/checkouts/"
            ? checkout()
            : polar.fetchImpl(input, init));
        try {
            const payload = JSON.stringify({ type: "subscription.updated", data: { metadata: { reference_id: accountId } } });
            expect((await app.inject({ method: "POST", url: "/v1/billing/polar", payload,
                headers: signedWebhookHeaders(payload) })).statusCode).toBe(200);
            const purchase = (termsAcceptance?: { version: typeof HAPPIER_CLOUD_TERMS_VERSION }) => app.inject({
                method: "POST", url: "/v1/billing/always-on/add-ons/set", headers: { "x-test-user-id": accountId },
                payload: { addOn: "serverMonitors", units: 1, termsAcceptance },
            });
            const missing = await purchase();
            expect(missing.json()).toMatchObject({ ok: false, error: "terms_acceptance_required" });
            expect(checkout).not.toHaveBeenCalled();
            expect(await recorded()).toBe(0);
            expect((await purchase({ version: HAPPIER_CLOUD_TERMS_VERSION })).json()).toMatchObject({ ok: true, kind: "checkout" });
            expect((await purchase()).json()).toMatchObject({ ok: true, kind: "checkout" });
            expect(checkout).toHaveBeenCalledTimes(2);
            expect(await recorded()).toBe(1);
        } finally { await app.close(); }
    });

    it("keeps a paid plan receipt pending until the matching subscription is visible under a higher grant", async () => {
        const polar = createFakePolar();
        const productId = randomUUID();
        const checkoutId = randomUUID();
        const customerId = randomUUID();
        const { accountId } = await createAccountWithSessions(0);
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, supporter: null, teams: null, plans: [
                    { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: productId }] },
                    { ...ENTRY, id: "pro", name: "Pro" },
                ],
            }),
        };
        const app = await buildApp(env, (input, init) => new URL(String(input)).pathname === `/v1/checkouts/${checkoutId}`
            ? Promise.resolve(Response.json({ status: "succeeded", product_id: productId,
                external_customer_id: accountId, customer_id: customerId }))
            : polar.fetchImpl(input, init));
        const headers = { "x-test-user-id": accountId };
        const receipt = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers, payload: { checkoutId } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().checkoutReceipt;
        };
        try {
            const paid = subscription(accountId, "plus", { product_id: productId, customer_id: customerId });
            polar.state.orders.push({ ...order(accountId, "plus", "paid"), paid: true, product_id: productId,
                subscription_id: paid.id, checkout_id: checkoutId, customer_id: customerId });
            expect.soft(await receipt()).toEqual({ status: "pending" });
            polar.state.subscriptions.push({ ...paid, id: randomUUID() });
            expect.soft(await receipt()).toEqual({ status: "pending" });

            await db.planGrant.create({ data: { accountId, planId: "pro", startsAt: new Date(), source: "manual" } });
            polar.state.subscriptions.push(paid);
            expect(await receipt()).toEqual({ status: "settled" });
            const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({ url: "/v1/account/plan", headers })).json());
            expect((await readPlan()).plan).toMatchObject({ id: "pro", source: "manual" });
            const changes = () => db.accountChange.count({ where: { accountId } });
            const beforeReplay = await changes();
            expect(await receipt()).toEqual({ status: "settled" });
            expect(await changes()).toBe(beforeReplay);

            polar.state.subscriptions.splice(0, polar.state.subscriptions.length, { ...paid, status: "canceled", ended_at: new Date().toISOString() });
            expect(await receipt()).toEqual({ status: "settled" });
        } finally { await app.close(); }
    });

    it("lets a person buy on the web again after leaving one Store plan for another that ended", async () => {
        const { accountId } = await createAccountWithSessions(0);
        const now = new Date();
        const plusProduct = PLUS.prices[0].storeProductId;
        const proProduct = "dev.happier.app.pro.monthly";
        const at = (days: number) => new Date(now.getTime() + days * DAY_MS).toISOString();
        const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture", HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, teams: null, supporter: null,
            plans: [{ ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: randomUUID() }] },
                { ...ENTRY, id: "pro", name: "Pro", prices: [{ ...ENTRY.prices[0], storeProductId: proProduct }] }],
        }) };
        const revenueCat = createRevenueCatClient("fixture", async () => Response.json({ subscriber: {
            entitlements: { plus: { product_identifier: plusProduct }, pro: { product_identifier: proProduct } },
            subscriptions: {
                [plusProduct]: { purchase_date: at(-90), expires_date: at(-60), store: "app_store", is_sandbox: false },
                [proProduct]: { purchase_date: at(-60), expires_date: at(-1), unsubscribe_detected_at: at(-5), store: "app_store", is_sandbox: false },
            },
            non_subscriptions: {},
        } }));
        await reconcileBillingForRef(accountId, { env, revenueCat, now: () => now });
        const polar = createFakePolar();
        const app = await buildApp(env, (input, init) => new URL(String(input)).pathname === "/v1/checkouts/"
            ? Promise.resolve(Response.json({ url: "https://buy.polar.sh/test" }))
            : polar.fetchImpl(input, init));
        try {
            const checkout = await app.inject({ method: "POST", url: "/v1/billing/checkout", headers: { "x-test-user-id": accountId },
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(checkout.statusCode, checkout.body).toBe(200);
        } finally { await app.close(); }
    });

    it("sweeps an unresolved Store renewal again without a webhook", async () => {
        const { accountId } = await createAccountWithSessions(0);
        const wallNow = new Date();
        const now = new Date(wallNow.getTime() - 2 * DAY_MS);
        const productId = PLUS.prices[0].storeProductId;
        let endsAt = new Date(now.getTime() + DAY_MS);
        const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture", HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, supporter: null, teams: null,
            plans: [ENTRY, { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: randomUUID() }] }],
        }) };
        const fetchImpl: typeof fetch = async () => Response.json({ subscriber: {
            entitlements: { plus: { product_identifier: productId } },
            subscriptions: { [productId]: { purchase_date: now.toISOString(), expires_date: endsAt.toISOString(),
                store: "app_store", is_sandbox: false } },
            non_subscriptions: {},
        } });
        const revenueCat = createRevenueCatClient("fixture", fetchImpl);
        const reconcile = (at: Date) => reconcileBillingForRef(accountId, { env, revenueCat, now: () => at });
        const sweep = async (at: Date) => {
            for await (const dueId of readDueAccountBillingIds(at, false)) {
                if (dueId === accountId) await reconcile(at);
            }
        };
        const read = () => db.account.findUniqueOrThrow({ where: { id: accountId } });
        await reconcile(now);
        const expired = endsAt;
        await sweep(wallNow);
        expect(await read()).toMatchObject({ plan: "plus", planRenews: true, planEndsAt: expired });
        const polar = createFakePolar();
        const app = await buildApp(env, (input, init) => new URL(String(input)).pathname === "/v1/checkouts/"
            ? Promise.resolve(Response.json({ url: "https://buy.polar.sh/test" }))
            : polar.fetchImpl(input, init));
        try {
            const headers = { "x-test-user-id": accountId };
            const plan = async () => AccountPlanResponseV1Schema.parse((await app.inject({ url: "/v1/account/plan", headers })).json());
            const checkout = () => app.inject({ method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect((await plan()).limits.pinnedSessions).toBe(2);
            expect((await plan()).limits.pinnedSessions).toBe(2);
            const unresolved = await checkout();
            expect.soft(unresolved.statusCode).toBe(503);
            expect.soft(unresolved.json()).toEqual({ error: "provider_unavailable" });

            endsAt = new Date(wallNow.getTime() + 30 * DAY_MS);
            await sweep(new Date(wallNow.getTime() + DAY_MS));
            expect(await read()).toMatchObject({ plan: "plus", planRenews: true, planEndsAt: endsAt });
            expect((await plan()).limits.pinnedSessions).toBe(4);
            const active = await checkout();
            expect(active.statusCode).toBe(409);
            expect(active.json()).toEqual({ error: "store_subscription_active", store: "app_store" });
        } finally { await app.close(); }
    });

    it("restores the lower paid Store floor when the higher Store period expires", async () => {
        const { accountId } = await createAccountWithSessions(0);
        const now = new Date();
        const plusProduct = PLUS.prices[0].storeProductId;
        const proProduct = "dev.happier.app.pro.monthly";
        const proEnd = new Date(now.getTime() + DAY_MS);
        const plusEnd = new Date(now.getTime() + 30 * DAY_MS);
        const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture", HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 0, teams: { freeSeats: 2, limitsFromPlanId: "pro", seatPrices: [] },
            supporter: null, plans: [{ ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: randomUUID() }] }, {
                ...ENTRY, id: "pro", name: "Pro", prices: [{ ...ENTRY.prices[0], storeProductId: proProduct }],
            }],
        }) };
        const revenueCat = createRevenueCatClient("fixture", async () => Response.json({ subscriber: {
            entitlements: { plus: { product_identifier: plusProduct }, pro: { product_identifier: proProduct } },
            subscriptions: {
                [plusProduct]: { purchase_date: now.toISOString(), expires_date: plusEnd.toISOString(), store: "play_store", is_sandbox: false },
                [proProduct]: { purchase_date: now.toISOString(), expires_date: proEnd.toISOString(), store: "app_store", is_sandbox: false },
            },
            non_subscriptions: {},
        } }));
        const read = () => db.account.findUniqueOrThrow({ where: { id: accountId } });
        await reconcileBillingForRef(accountId, { env, revenueCat, now: () => now });
        expect(await read()).toMatchObject({ plan: "pro", planSource: "app_store", planEndsAt: proEnd });
        await reconcileBillingForRef(accountId, { env, localOnly: true, now: () => new Date(now.getTime() + 2 * DAY_MS) });
        expect(await read()).toMatchObject({ plan: "plus", planSource: "play", planEndsAt: plusEnd });

        const app = await buildApp(env, createFakePolar().fetchImpl);
        try {
            const headers = { "x-test-user-id": accountId };
            const checkout = await app.inject({ method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(checkout.statusCode).toBe(409);
            const team = await db.team.create({ data: { name: "Paid fixture Team", paidSeats: 1, planEndsAt: plusEnd } });
            await db.teamMembership.create({ data: { accountId, teamId: team.id, role: "member", status: "active" } });
            const response = await app.inject({ url: "/v1/account/plan", headers });
            expect(response.statusCode).toBe(200);
            expect(AccountPlanResponseV1Schema.parse(response.json())).toMatchObject({
                plan: { id: "pro", via: "team", source: "team" },
                personalSubscriptions: expect.arrayContaining([expect.objectContaining({ id: "plus", source: "play", endsAt: plusEnd.getTime() })]),
            });
        } finally { await app.close(); }
    });

    it("checkout emits one Plan wake and the buyer ring follows the Account profile on both sockets", async () => {
        const fake = createFakePolar();
        const productId = randomUUID();
        const checkoutId = randomUUID();
        const customerId = randomUUID();
        const { accountId } = await createAccountWithSessions(0);
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, supporter: null, teams: null, plans: [ENTRY, PLUS, {
                    ...PLUS, id: "pro", name: "Happier Pro", prices: [{ interval: "month", amountMinor: 1900, currency: "usd", polarProductId: productId }],
                }],
            }),
        };
        const app = await buildApp(env, (input, init) => {
            if (new URL(String(input)).pathname === `/v1/checkouts/${checkoutId}`) {
                return Promise.resolve(Response.json({ status: "succeeded", product_id: productId,
                    external_customer_id: accountId, customer_id: customerId }));
            }
            return fake.fetchImpl(input, init);
        });
        const connections = ["mounted", "idle"].map(id => {
            const socket = createAuthenticatedFakeSocket({ id });
            writeAccountStoredContentCompatibilityForSocket(socket, evaluateAccountStoredContentSocketCompatibility(
                buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)));
            const connection: ClientConnection = { connectionType: "user-scoped", userId: accountId,
                socket: socket as unknown as ClientConnection["socket"] };
            liveEventRouter.addConnection(accountId, connection);
            return { connection, socket };
        });
        const changeCursors = (entityId: string) => connections.map(({ socket }) => socket.emit.mock.calls.flatMap(([event, payload]) => {
            if (event !== "update") return [];
            const { body, seq } = UpdateContainerSchema.parse(payload);
            return body.t === "account-change" && body.entityIds?.includes(entityId) ? [seq] : [];
        }));
        const readPlan = async () => {
            const response = await app.inject({ url: "/v1/account/plan?includeQuota=1", headers: { "x-test-user-id": accountId } });
            expect(response.statusCode).toBe(200);
            return AccountPlanResponseV1Schema.parse(response.json());
        };
        try {
            expect((await readPlan()).plan).toBeNull();
            const providerSubscription = subscription(accountId, "pro", { product_id: productId, customer_id: customerId });
            fake.state.subscriptions.push(providerSubscription);
            fake.state.orders.push({ ...order(accountId, "pro", "paid"), paid: true, product_id: productId,
                subscription_id: providerSubscription.id, checkout_id: checkoutId, customer_id: customerId });
            const payload = JSON.stringify({ type: "subscription.updated", data: { id: providerSubscription.id,
                metadata: { reference_id: accountId } } });
            const settle = () => app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(payload), payload });
            expect((await settle()).statusCode).toBe(200);
            const stored = await db.accountChange.findFirstOrThrow({ where: { accountId, kind: "account", entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID } });
            expect(changeCursors(ACCOUNT_PLAN_CHANGE_ENTITY_ID)).toEqual([[stored.cursor], [stored.cursor]]);
            const paid = await readPlan();
            expect(paid.plan).toMatchObject({ id: "pro", source: "polar" });
            expect(paid.supporter.active).toBe(true);
            expect(paid.quota).toBeDefined();
            expect((await settle()).statusCode).toBe(200);
            const receipt = await app.inject({ method: "POST", url: "/v1/billing/refresh",
                headers: { "x-test-user-id": accountId }, payload: { checkoutId } });
            expect(receipt.statusCode).toBe(200);
            expect(receipt.json()).toMatchObject({ checkoutReceipt: { status: "settled" } });
            expect(await readPlan()).toMatchObject({ plan: paid.plan, supporter: paid.supporter });
            expect(changeCursors(ACCOUNT_PLAN_CHANGE_ENTITY_ID)).toEqual([[stored.cursor], [stored.cursor]]);
            expect(paid.supporterRing).toBe(false);
            for (const visible of [true, false]) {
                const ring = await app.inject({ method: "PUT", url: "/v1/account/supporter/ring",
                    headers: { "x-test-user-id": accountId }, payload: { visible } });
                expect(ring.statusCode).toBe(200);
                expect((await readPlan()).supporterRing).toBe(visible);
                expect(changeCursors(ACCOUNT_PLAN_CHANGE_ENTITY_ID)).toEqual([[stored.cursor], [stored.cursor]]);
                const profile = await db.accountChange.findFirstOrThrow({ where: { accountId, kind: "account", entityId: "self" } });
                const profileWakes = changeCursors("self");
                expect(profileWakes[0]?.at(-1)).toBe(profile.cursor);
                expect(profileWakes[1]).toEqual(profileWakes[0]);
            }
            expect(changeCursors("self")[0]).toHaveLength(2);
        } finally {
            for (const { connection } of connections) liveEventRouter.removeConnection(accountId, connection);
            await app.close();
        }
    });

    it("a paid Plus subscription lifts the pin limit through the webhook, and replays write nothing", async () => {
        const polar = createFakePolar();
        const app = await buildApp(CLOUD_ENV, polar.fetchImpl);
        const { accountId, sessionIds } = await createAccountWithSessions(4);
        const pin = (sessionId: string) => setSessionPin({ accountId, sessionId, authentication: createPresentUserSessionAccessAuthentication(), request: { pinned: true } });
        const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({ method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": accountId } })).json());

        await pin(sessionIds[0]!);
        await pin(sessionIds[1]!);
        expect(await pin(sessionIds[2]!)).toEqual({ error: "session-pin-limit-exceeded", limit: 2 });
        expect((await readPlan()).plan).toBeNull();

        polar.state.subscriptions.push(subscription(accountId, "plus"));
        polar.state.orders.push(order(accountId, "plus", "paid"));
        const body = JSON.stringify({ type: "subscription.updated", timestamp: new Date().toISOString(), data: { id: "sub", metadata: { reference_id: accountId } } });
        const delivered = await app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(body), payload: body });
        expect(delivered.statusCode).toBe(200);

        const plan = await readPlan();
        expect(plan.plan).toMatchObject({ id: "plus", source: "polar", renews: true, graceEndsAt: null, overdue: false });
        // Supporter numbers are a Home-wide sequence; earlier tests in this file take lower ones.
        const own = await db.supporterRecord.findUniqueOrThrow({ where: { accountId }, select: { number: true } });
        expect(plan.supporter).toMatchObject({ active: true, number: own.number });
        expect(plan.supporterRing).toBe(false);
        expect(await pin(sessionIds[2]!)).toHaveProperty("pin");

        const changes = await db.accountChange.count({ where: { accountId } });
        const seq = (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } })).seq;
        const pushes = emitUpdate.mock.calls.length;
        for (let replay = 0; replay < 3; replay++) {
            const again = await app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(body), payload: body });
            expect(again.statusCode).toBe(200);
        }
        expect(await db.accountChange.count({ where: { accountId } })).toBe(changes);
        expect((await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } })).seq).toBe(seq);
        expect(emitUpdate.mock.calls.length).toBe(pushes);
        await app.close();
    });

    it("records by month when an Account starts, changes and stops paying, once per event", async () => {
        const polar = createFakePolar();
        const app = await buildApp(CLOUD_ENV, polar.fetchImpl);
        const { accountId } = await createAccountWithSessions(0);
        vi.useFakeTimers({ toFake: ["Date"] });
        const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({
            url: "/v1/account/plan", headers: { "x-test-user-id": accountId },
        })).json());
        /** Polar tells the Home twice that something about this Account's subscription changed. */
        const deliverAt = async (now: string) => {
            vi.setSystemTime(new Date(now));
            const body = JSON.stringify({ type: "subscription.updated", timestamp: now, data: { id: "sub", metadata: { reference_id: accountId } } });
            const calls = polar.state.calls;
            for (let delivery = 0; delivery < 2; delivery++) {
                const response = await app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(body), payload: body });
                expect(response.statusCode, response.body).toBe(200);
            }
            // Each delivery reads one subscriptions page and one orders page.
            expect(polar.state.calls - calls).toBe(4);
            return (await db.planSubscriberPeriod.findMany({ where: { subjectId: accountId }, orderBy: { recordedMonth: "asc" } }))
                .map(({ planId, startedMonth, startedByChange, endedMonth, endedByChange }) =>
                    `${planId} ${startedMonth}${startedByChange ? " changed" : ""} to ${endedMonth}${endedByChange ? " changed" : ""}`);
        };
        try {
            const trialStart = "2027-01-24T08:00:00Z";
            const trialEnd = "2027-02-01T08:00:00Z";
            const trial = subscription(accountId, "plus", {
                status: "trialing", started_at: trialStart, trial_start: trialStart, trial_end: trialEnd,
                current_period_start: trialStart, current_period_end: trialEnd,
            });
            polar.state.subscriptions.push(trial);
            polar.state.orders.push({ ...order(accountId, "plus", "paid"),
                subscription_id: trial.id, billing_reason: "subscription_create", net_amount: 0, created_at: trialStart,
            });
            expect(await deliverAt("2027-01-24T08:00:01Z")).toEqual([]);
            expect(await readPlan()).toMatchObject({ plan: { id: "plus" }, supporter: { active: false, since: null, recurringSince: null } });

            Object.assign(trial, { status: "active", current_period_start: trialEnd, current_period_end: "2027-03-01T08:00:00Z" });
            polar.state.orders.push({ ...order(accountId, "plus", "paid"),
                subscription_id: trial.id, billing_reason: "subscription_cycle", net_amount: 699, created_at: trialEnd,
            });
            const running = ["plus 2027-02 to null"];
            expect(await deliverAt("2027-02-01T08:00:01Z")).toEqual(running);
            expect(await readPlan()).toMatchObject({
                plan: { id: "plus" },
                supporter: { active: true, since: Date.parse(trialEnd), recurringSince: Date.parse(trialEnd) },
            });
            // The provider still retries a refused payment.
            Object.assign(trial, { status: "past_due" });
            expect(await deliverAt("2027-02-10T08:00:00Z")).toEqual(running);
            // A refund that leaves the plan running, and an end that is only planned.
            Object.assign(trial, { status: "active", cancel_at_period_end: true });
            polar.state.orders.push(order(accountId, "plus", "refunded"));
            expect(await deliverAt("2027-02-11T08:00:00Z")).toEqual(running);

            // The end happens in February; the Home hears of it in March.
            Object.assign(trial, { status: "canceled", ended_at: "2027-02-28T23:00:00Z" });
            const first = "plus 2027-02 to 2027-02";
            expect(await deliverAt("2027-03-01T01:00:00Z")).toEqual([first]);

            const again = subscription(accountId, "entry", { started_at: "2027-04-02T08:00:00Z" });
            polar.state.subscriptions.push(again);
            expect(await deliverAt("2027-04-02T08:00:01Z")).toEqual([first, "entry 2027-04 to null"]);
            // The same subscription moves to another plan, and keeps its first start.
            Object.assign(again, { product: { metadata: { happier_kind: "plus" } } });
            const changed = [first, "entry 2027-04 to 2027-06 changed"];
            expect(await deliverAt("2027-06-05T08:00:00Z")).toEqual([...changed, "plus 2027-06 changed to null"]);
            // A second subscription for the lower plan is the same payer.
            const second = subscription(accountId, "entry", { started_at: "2027-06-06T08:00:00Z" });
            polar.state.subscriptions.push(second);
            expect(await deliverAt("2027-06-06T08:00:01Z")).toEqual([...changed, "plus 2027-06 changed to null"]);

            // A refund that ends both at once.
            for (const item of [again, second]) Object.assign(item, { status: "canceled", ended_at: "2027-07-09T08:00:00Z" });
            expect(await deliverAt("2027-07-09T08:00:01Z")).toEqual([...changed, "plus 2027-06 changed to 2027-07"]);

            // Whoever pays for the same plan again in that month stayed; another plan is a new start.
            Object.assign(again, { status: "active", ended_at: null });
            expect(await deliverAt("2027-07-20T08:00:00Z")).toEqual([...changed, "plus 2027-06 changed to null"]);
            Object.assign(again, { status: "canceled", ended_at: "2027-07-21T08:00:00Z" });
            expect(await deliverAt("2027-07-21T08:00:01Z")).toEqual([...changed, "plus 2027-06 changed to 2027-07"]);
            polar.state.subscriptions.push(subscription(accountId, "entry", { started_at: "2027-07-22T08:00:00Z" }));
            expect(await deliverAt("2027-07-22T08:00:01Z")).toEqual([...changed, "plus 2027-06 changed to 2027-07", "entry 2027-07 to null"]);
        } finally {
            vi.useRealTimers();
            await app.close();
        }
    });

    it("grants the plan when the provider's dates make no sense, and records what is known", async () => {
        const polar = createFakePolar();
        const { accountId } = await createAccountWithSessions(0);
        const paid = subscription(accountId, "plus", { started_at: "soon" });
        polar.state.subscriptions.push(paid);
        const reconcile = () => reconcileBillingForRef(accountId, { env: CLOUD_ENV,
            polar: createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, polar.fetchImpl) });
        const month = new Date().toISOString().slice(0, 7);
        await reconcile();
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ plan: "plus", planRenews: true });
        expect(await db.planSubscriberPeriod.findMany({ where: { subjectId: accountId } }))
            .toMatchObject([{ planId: "plus", startedMonth: null, endedMonth: null, recordedMonth: month }]);
        Object.assign(paid, { status: "canceled", ended_at: "2999-01-01T00:00:00Z" });
        await reconcile();
        expect(await db.planSubscriberPeriod.findMany({ where: { subjectId: accountId } })).toMatchObject([{ endedMonth: month }]);
    });

    it("keeps personal Polar billing visible when a stronger Team supplies the plan", async () => {
        const polar = createFakePolar();
        const { accountId } = await createAccountWithSessions(0);
        const entryProduct = randomUUID();
        const proProduct = randomUUID();
        const endsAt = new Date(Date.now() + 30 * DAY_MS);
        const plusStoreProduct = PLUS.prices[0].storeProductId;
        let hasStore = false;
        const app = await buildApp({
            ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture",
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, supporter: null, teams: { freeSeats: 2, limitsFromPlanId: "plus", seatPrices: [] },
                plans: [{ ...ENTRY, prices: [{ ...ENTRY.prices[0], polarProductId: entryProduct }] }, PLUS, {
                    ...PLUS, id: "pro", name: "Happier Pro", prices: [{ interval: "month", currency: "usd", amountMinor: 1900, polarProductId: proProduct }],
                }],
            }),
        }, (input, init) => new URL(String(input)).hostname === "api.revenuecat.com"
            ? Promise.resolve(Response.json({ subscriber: {
                entitlements: hasStore ? { plus: { product_identifier: plusStoreProduct } } : {},
                subscriptions: hasStore ? { [plusStoreProduct]: {
                    purchase_date: new Date(Date.now() - DAY_MS).toISOString(),
                    expires_date: endsAt.toISOString(), store: "app_store", is_sandbox: false,
                } } : {},
                non_subscriptions: {},
            } }))
            : polar.fetchImpl(input, init));
        const headers = { "x-test-user-id": accountId };
        const readPlan = async () => {
            const providerCalls = polar.state.calls;
            const response = await app.inject({ url: "/v1/account/plan", headers });
            expect(response.statusCode).toBe(200);
            expect(polar.state.calls).toBe(providerCalls);
            return AccountPlanResponseV1Schema.parse(response.json());
        };
        const refresh = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers });
            expect(response.statusCode).toBe(200);
        };
        const paid = subscription(accountId, ENTRY.id, { product_id: entryProduct, current_period_end: endsAt.toISOString() });
        try {
            polar.state.customers.push({ externalId: accountId });
            polar.state.subscriptions.push(paid);

            const lateEnd = Date.now() - DAY_MS;
            Object.assign(paid, {
                status: "past_due", current_period_end: new Date(lateEnd).toISOString(), cancel_at_period_end: true,
            });
            await refresh();
            const late = await readPlan();
            expect(late.plan).toBeNull();
            expect.soft(late.personalSubscriptions).toEqual([
                { id: "entry", name: ENTRY.name, source: "polar", endsAt: lateEnd, renews: false, overdue: true, subscriptionId: paid.id },
            ]);
            Object.assign(paid, {
                status: "active", current_period_end: endsAt.toISOString(), cancel_at_period_end: false,
            });
            await refresh();
            const ownOnly = await readPlan();
            expect(ownOnly.plan).toMatchObject({ id: "entry", via: "account", source: "polar", renews: true });
            expect.soft(ownOnly.personalSubscriptions ?? []).toEqual([]);

            hasStore = true;
            paid.status = "past_due";
            paid.current_period_end = null;
            await refresh();
            expect.soft(await readPlan()).toMatchObject({
                plan: { id: "plus", via: "account", source: "app_store" },
                personalSubscriptions: expect.arrayContaining([expect.objectContaining({
                    id: "entry", source: "polar", overdue: true, endsAt: null, renews: true,
                })]),
            });
            hasStore = false;
            paid.current_period_end = endsAt.toISOString();
            await db.planGrant.create({ data: { accountId, planId: "entry", startsAt: new Date(), source: "manual" } });
            await refresh();
            expect(await readPlan()).toMatchObject({
                plan: { id: "entry", via: "account", source: "manual" },
                personalSubscriptions: [expect.objectContaining({ id: "entry", source: "polar", overdue: true })],
            });
            paid.status = "active";
            await refresh();

            const team = await db.team.create({ data: { name: "Fixture Team", paidSeats: 1, planEndsAt: endsAt } });
            await db.teamMembership.create({ data: { accountId, teamId: team.id, role: "member", status: "active" } });
            const portal = await app.inject({ method: "POST", url: "/v1/billing/portal", headers });
            expect(portal.statusCode).toBe(200);
            expect(portal.json()).toEqual({ url: `https://polar.sh/portal/${accountId}` });

            expect(await readPlan()).toMatchObject({
                plan: { id: "plus", via: "team", source: "team" },
                personalSubscriptions: [{ id: "entry", name: ENTRY.name, source: "polar", endsAt: endsAt.getTime(), renews: true }],
            });
            const secondCheckout = await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:pro:month", returnUrl: "https://app.happier.dev/settings/plan" },
            });
            expect(secondCheckout.statusCode, secondCheckout.body).toBe(409);
            expect(secondCheckout.json()).toEqual({ error: "polar_subscription_active" });

            paid.cancel_at_period_end = true;
            await refresh();
            expect(await readPlan()).toMatchObject({
                plan: { id: "plus", via: "team" },
                personalSubscriptions: [{ id: "entry", name: ENTRY.name, source: "polar", endsAt: endsAt.getTime(), renews: false }],
            });

            const pro = subscription(accountId, "pro", { product_id: proProduct });
            const secondEntry = subscription(accountId, ENTRY.id, { product_id: entryProduct });
            polar.state.subscriptions.push(pro, secondEntry);
            await refresh();
            const ownPro = await readPlan();
            expect(ownPro.plan).toMatchObject({ id: "pro", via: "account", source: "polar" });
            expect.soft(ownPro.personalSubscriptions?.map(({ id }) => id)).toEqual(["entry", "entry"]);

            const ended = new Date(Date.now() - DAY_MS).toISOString();
            for (const contract of [paid, pro, secondEntry]) {
                Object.assign(contract, { status: "canceled", ended_at: ended, current_period_end: ended });
            }
            await refresh();
            const teamOnly = await readPlan();
            expect(teamOnly.plan).toMatchObject({ id: "plus", via: "team" });
            expect(teamOnly.personalSubscriptions ?? []).toEqual([]);

            await db.planGrant.create({ data: { accountId, planId: "pro", startsAt: new Date(), source: "manual" } });
            await refresh();
            expect(await readPlan()).toMatchObject({ plan: { id: "pro", source: "manual" }, personalSubscriptions: [] });
        } finally { await app.close(); }
    });

    it("checks a new hosted checkout back into the paid plan and keeps access until the canceled period ends", async () => {
        const polar = createFakePolar();
        const productId = randomUUID();
        const checkoutUrl = "https://buy.polar.sh/test-checkout";
        const portalUrl = "https://polar.sh/test-portal";
        const { accountId } = await createAccountWithSessions(0);
        const headers = { "x-test-user-id": accountId };
        const app = await buildApp({
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, supporter: null, teams: null, plans: [
                { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: productId }] },
            ] }),
        }, async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/v1/checkouts/" && init?.method === "POST") {
                expect(JSON.parse(String(init.body))).toMatchObject({ products: [productId], external_customer_id: accountId });
                return Response.json({ url: checkoutUrl });
            }
            if (path === "/v1/customer-sessions/" && init?.method === "POST") {
                expect(JSON.parse(String(init.body))).toEqual({ external_customer_id: accountId });
                return Response.json({ customer_portal_url: portalUrl });
            }
            return polar.fetchImpl(input, init);
        });
        const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({ method: "GET", url: "/v1/account/plan", headers })).json());
        const refresh = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers });
            expect(response.statusCode, response.body).toBe(200);
        };
        try {
            const initial = await readPlan();
            expect(initial.plan).toBeNull();
            expect(initial.offers?.plans.find(plan => plan.id === PLUS.id)?.prices).toEqual(expect.arrayContaining([
                expect.objectContaining({ interval: "month", amountMinor: PLUS.prices[0].amountMinor }),
            ]));
            const checkout = await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" },
            });
            expect(checkout.statusCode, checkout.body).toBe(200);
            expect(checkout.json()).toEqual({ url: checkoutUrl });
            await refresh();
            expect((await readPlan()).plan).toBeNull();

            const paid = subscription(accountId, PLUS.id, { product_id: productId });
            polar.state.subscriptions.push(paid);
            await refresh();
            expect((await readPlan()).plan).toMatchObject({ id: PLUS.id, source: "polar", renews: true });

            const portal = await app.inject({ method: "POST", url: "/v1/billing/portal", headers });
            expect(portal.statusCode, portal.body).toBe(200);
            expect(portal.json()).toEqual({ url: portalUrl });
            paid.cancel_at_period_end = true;
            await refresh();
            expect((await readPlan()).plan).toMatchObject({ id: PLUS.id, renews: false, graceEndsAt: null });

            const ended = new Date(Date.now() - DAY_MS).toISOString();
            Object.assign(paid, { status: "canceled", ended_at: ended, current_period_end: ended });
            await refresh();
            expect((await readPlan()).plan).toBeNull();
        } finally {
            await app.close();
        }
    });

    it("lets each Account cancel only its own plan when Polar keeps one customer per payer email", async () => {
        const first = await db.account.create({ data: { encryptionMode: "plain" } });
        const second = await db.account.create({ data: { encryptionMode: "plain" } });
        const returning = await db.account.create({ data: { encryptionMode: "plain" } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const erasedAccountId = `erased-${randomUUID()}`;
        const fake = createFakePolar();
        const productId = randomUUID();
        const teamEndsAt = new Date(Date.now() + 30 * DAY_MS);
        const team = await db.team.create({ data: { name: "Paid fixture Team", paidSeats: 1, planEndsAt: teamEndsAt } });
        await db.teamMembership.create({ data: { accountId: second.id, teamId: team.id, role: "member", status: "active" } });
        // The first Account to pay kept the email's customer; the second paid with the same email later.
        const shared = { product_id: productId, customer_id: "cus_shared", customer: { external_id: first.id } };
        const firstPlan = subscription(first.id, PLUS.id, shared);
        const secondPlan = subscription(second.id, PLUS.id, shared);
        // An erased Account kept this customer; its person came back on a new Account and bought again.
        const returnedPlan = subscription(returning.id, PLUS.id, {
            product_id: productId, customer_id: "cus_returned", customer: { external_id: erasedAccountId },
        });
        fake.state.subscriptions.push(firstPlan, secondPlan, returnedPlan);
        fake.state.customers.push({ externalId: first.id }, { externalId: erasedAccountId });
        const app = await buildApp({
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, supporter: null, teams: { freeSeats: 2, limitsFromPlanId: "pro", seatPrices: [] }, plans: [
                { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: productId }] }, { ...PLUS, id: "pro", name: "Pro" },
            ] }),
        }, fake.fetchImpl);
        const post = (accountId: string, url: string, payload: object = {}) =>
            app.inject({ method: "POST", url, headers: { "x-test-user-id": accountId }, payload });
        const readPlan = async (accountId: string) => AccountPlanResponseV1Schema.parse((await app.inject({
            method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": accountId },
        })).json());
        try {
            for (const { id } of [first, second, returning]) {
                const refresh = await post(id, "/v1/billing/refresh");
                expect(refresh.statusCode, refresh.body).toBe(200);
            }
            expect((await post(first.id, "/v1/billing/portal")).statusCode).toBe(200);
            const portal = await post(second.id, "/v1/billing/portal");
            expect(portal.statusCode).toBe(404);
            expect(portal.json()).toEqual({ error: "customer_not_found" });

            // Naming another Account's subscription finds nothing, and no request can name an Account or leave the subscription open.
            const foreign = await post(second.id, BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: firstPlan.id });
            expect([foreign.statusCode, foreign.json()]).toEqual([404, { error: "plan_cancel_unavailable" }]);
            for (const payload of [{}, { subscriptionId: secondPlan.id, accountId: first.id }]) {
                expect((await post(second.id, BILLING_PLAN_CANCEL_PATH_V1, payload)).statusCode).toBe(400);
            }
            expect(fake.state.unitMutations).toEqual([]);

            const shown = (await readPlan(second.id)).personalSubscriptions?.[0]?.subscriptionId;
            expect(shown).toBe(secondPlan.id);
            const cancel = await post(second.id, BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: shown });
            expect(cancel.statusCode, cancel.body).toBe(200);
            expect(BillingPlanCancelResultV1Schema.parse(cancel.json())).toEqual({ status: "scheduled" });
            expect(fake.state.unitMutations).toEqual([{ method: "PATCH", id: secondPlan.id, body: { cancel_at_period_end: true } }]);
            expect(secondPlan).toMatchObject({ status: "active", cancel_at_period_end: true });
            expect(firstPlan).toMatchObject({ status: "active", cancel_at_period_end: false });
            expect(await readPlan(second.id)).toMatchObject({
                plan: { id: "pro", via: "team", source: "team" },
                personalSubscriptions: [expect.objectContaining({ id: PLUS.id, source: "polar", renews: false })],
            });
            expect((await readPlan(first.id)).plan).toMatchObject({ id: PLUS.id, source: "polar", renews: true });

            expect((await post(returning.id, "/v1/billing/portal")).statusCode).toBe(404);
            const returned = await post(returning.id, BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: (await readPlan(returning.id)).plan?.subscriptionId });
            expect(returned.statusCode, returned.body).toBe(200);
            expect(returnedPlan).toMatchObject({ status: "active", cancel_at_period_end: true });
            expect((await readPlan(returning.id)).plan).toMatchObject({ id: PLUS.id, renews: false });

            const none = await post(stranger.id, BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: firstPlan.id });
            expect(none.statusCode).toBe(404);
            expect(none.json()).toEqual({ error: "plan_cancel_unavailable" });
            expect(fake.state.unitMutations.map(({ id }) => id)).toEqual([secondPlan.id, returnedPlan.id]);
            expect(firstPlan.cancel_at_period_end).toBe(false);
        } finally {
            await app.close();
        }
    });

    it("leaves a newer plan alone when the one shown has ended, until that newer one is confirmed", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        const productId = randomUUID();
        const shown = subscription(account.id, PLUS.id, { product_id: productId });
        fake.state.subscriptions.push(shown);
        const app = await buildApp({
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, supporter: null, teams: null, plans: [
                { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: productId }] },
            ] }),
        }, fake.fetchImpl);
        const post = (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { "x-test-user-id": account.id }, payload });
        const readShown = async () => AccountPlanResponseV1Schema.parse((await app.inject({
            method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": account.id },
        })).json()).plan?.subscriptionId;
        try {
            expect((await post("/v1/billing/refresh")).statusCode).toBe(200);
            const stale = await readShown();
            expect(stale).toBe(shown.id);

            // While the question is open the shown plan ends and another one starts.
            Object.assign(shown, { status: "canceled", ended_at: new Date().toISOString() });
            const running = subscription(account.id, PLUS.id, { product_id: productId });
            fake.state.subscriptions.push(running);

            const refused = await post(BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: stale });
            expect([refused.statusCode, refused.json()]).toEqual([404, { error: "plan_cancel_unavailable" }]);
            expect(fake.state.unitMutations).toEqual([]);

            const current = await readShown();
            expect(current).toBe(running.id);
            expect((await post(BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: current })).statusCode).toBe(200);
            expect(fake.state.unitMutations).toEqual([{ method: "PATCH", id: running.id, body: { cancel_at_period_end: true } }]);
        } finally {
            await app.close();
        }
    });

    it("tells the person's other devices when a plan under a stronger granted one stops renewing, falls overdue or ends", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        const productId = randomUUID();
        const own = subscription(account.id, ENTRY.id, { product_id: productId });
        fake.state.subscriptions.push(own);
        fake.state.customers.push({ externalId: account.id });
        await db.planGrant.create({ data: { accountId: account.id, planId: PLUS.id, startsAt: new Date(), source: "manual" } });
        const app = await buildApp({
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, supporter: null, teams: null, plans: [
                { ...ENTRY, prices: [{ ...ENTRY.prices[0], polarProductId: productId }] }, PLUS,
            ] }),
        }, fake.fetchImpl);
        const refresh = async () => {
            const cursor = (await db.accountChange.findFirst({ where: { accountId: account.id, entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID } }))?.cursor ?? 0;
            expect((await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": account.id } })).statusCode).toBe(200);
            const after = (await db.accountChange.findFirst({ where: { accountId: account.id, entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID } }))?.cursor ?? 0;
            return after > cursor;
        };
        try {
            await refresh();
            expect(await refresh()).toBe(false);
            own.cancel_at_period_end = true;
            expect(await refresh()).toBe(true);
            Object.assign(own, { cancel_at_period_end: false, status: "past_due" });
            expect(await refresh()).toBe(true);
            Object.assign(own, { status: "canceled", ended_at: new Date().toISOString(), current_period_end: new Date().toISOString() });
            expect(await refresh()).toBe(true);
            expect(await refresh()).toBe(false);
        } finally {
            await app.close();
        }
    });

    it.each(["provider unavailable", "newer snapshot"] as const)("keeps the latest confirmed plan after cancellation (%s)", async scenario => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const fake = createFakePolar();
        const productId = randomUUID();
        const paid = subscription(account.id, PLUS.id, { product_id: productId });
        fake.state.subscriptions.push(paid);
        const acceptedAtPolar = Promise.withResolvers<void>();
        const releaseResponse = Promise.withResolvers<void>();
        const fetchImpl: typeof fetch = async (input, init) => {
            const response = await fake.fetchImpl(input, init);
            if (scenario === "newer snapshot" && init?.method === "PATCH") {
                acceptedAtPolar.resolve();
                await releaseResponse.promise;
                fake.state.failing = true;
            }
            return response;
        };
        const app = await buildApp({
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, supporter: null, teams: null, plans: [
                { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: productId }] },
            ] }),
        }, fetchImpl);
        const post = (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { "x-test-user-id": account.id }, payload });
        const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({
            method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": account.id },
        })).json()).plan;
        try {
            expect((await post("/v1/billing/refresh")).statusCode).toBe(200);

            const termEnd = Date.parse(String(paid.current_period_end));
            if (scenario === "newer snapshot") {
                const pending = post(BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: paid.id });
                try {
                    await acceptedAtPolar.promise;
                    paid.cancel_at_period_end = false;
                    expect((await post("/v1/billing/refresh")).statusCode).toBe(200);
                } finally {
                    releaseResponse.resolve();
                    expect((await pending).json()).toEqual({ status: "scheduled" });
                }
                expect(await readPlan()).toMatchObject({ id: PLUS.id, renews: true, endsAt: termEnd });
                return;
            }

            fake.state.failAfterCancel = true;
            const accepted = await post(BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: paid.id });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toEqual({ status: "scheduled" });
            expect(paid.cancel_at_period_end).toBe(true);
            expect(await readPlan()).toMatchObject({ id: PLUS.id, renews: false, endsAt: termEnd });
            await expect(inTx(tx => readProviderPlanCandidatesInTx(tx, account.id, new Date())))
                .resolves.toMatchObject({ hasSnapshot: true, verified: false });

            fake.state.failAfterCancel = false;
            fake.state.failing = false;
            expect(await readPlan()).toMatchObject({ id: PLUS.id, renews: false, endsAt: termEnd });
            const repeated = await post(BILLING_PLAN_CANCEL_PATH_V1, { subscriptionId: paid.id });
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(repeated.json()).toEqual({ status: "scheduled" });
            expect(fake.state.unitMutations).toEqual([{ method: "PATCH", id: paid.id, body: { cancel_at_period_end: true } }]);
            expect(await readPlan()).toMatchObject({ id: PLUS.id, renews: false });
        } finally {
            await app.close();
        }
    });

    it("reads a fresh provider snapshot after the previous reconciliation for the same ref finishes", async () => {
        const { accountId } = await createAccountWithSessions(0);
        let providerReached!: () => void;
        const firstProviderRead = new Promise<void>(resolve => { providerReached = resolve; });
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let planAtSecondRead: string | null | undefined;
        const listSubscriptionsForRef = vi.fn<PolarClient["listSubscriptionsForRef"]>()
            .mockImplementationOnce(async () => {
                providerReached();
                await held;
                return [{ id: "old", status: "active", recurring_interval: "month", product: { metadata: { happier_kind: "entry" } } }];
            })
            .mockImplementationOnce(async () => {
                const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { plan: true } });
                planAtSecondRead = account.plan;
                return [{ id: "new", status: "active", recurring_interval: "month", product: { metadata: { happier_kind: "plus" } } }];
            });
        const polar: PolarClient = { listSubscriptionsForRef, listOrdersForRef: async () => [] };
        const deps = { polar, env: CLOUD_ENV };
        const first = reconcileBillingForRef(accountId, deps);
        await Promise.race([firstProviderRead, first]);
        const second = reconcileBillingForRef(accountId, deps);
        release();
        await Promise.all([first, second]);
        expect(planAtSecondRead).toBe("entry");
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { plan: true } })).toEqual({ plan: "plus" });
    });

    it("rejects an unsigned delivery before any provider read, and an outage writes nothing", async () => {
        const polar = createFakePolar();
        const app = await buildApp(CLOUD_ENV, polar.fetchImpl);
        const { accountId } = await createAccountWithSessions(0);
        await db.account.update({ where: { id: accountId }, data: { plan: "plus", planSource: "polar", planEndsAt: new Date(Date.now() + 10 * DAY_MS), planRenews: true } });
        const body = JSON.stringify({ type: "order.paid", data: { metadata: { reference_id: accountId } } });

        const forged = await app.inject({ method: "POST", url: "/v1/billing/polar", headers: { ...signedWebhookHeaders(body), "webhook-signature": "v1,AAAA" }, payload: body });
        expect(forged.statusCode).toBe(403);
        expect(polar.state.calls).toBe(0);

        polar.state.failing = true;
        const outage = await app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(body), payload: body });
        expect(outage.statusCode).toBe(502);
        const refresh = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": accountId } });
        expect(refresh.statusCode).toBe(502);
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { plan: true, planRenews: true } })).toEqual({ plan: "plus", planRenews: true });
        await app.close();
    });

    it.each(["charged-period items", "legacy items"] as const)(
        "revokes a Polar subscription's Supporter grant when its earning period is refunded using %s",
        async (itemShape) => {
            const polar = createFakePolar();
            const app = await buildApp(CLOUD_ENV, polar.fetchImpl);
            const { accountId } = await createAccountWithSessions(0);
            const september = "2025-09-01T10:00:00Z";
            const october = "2025-10-01T10:00:00Z";
            const november = "2025-11-01T10:00:00Z";
            const supporter = subscription(accountId, "supporter", { started_at: september, current_period_start: september });
            polar.state.subscriptions.push(supporter);
            const deliver = async (type: string, data: FakeItem) => {
                const payload = JSON.stringify({ type, data });
                const response = await app.inject({ method: "POST", url: "/v1/billing/polar",
                    headers: signedWebhookHeaders(payload), payload });
                expect(response.statusCode, response.body).toBe(200);
            };
            const record = () => db.supporterRecord.findUniqueOrThrow({ where: { accountId },
                select: { number: true, kind: true, grantedAt: true, revokedAt: true } });
            const refund = async (reason: string, createdAt: string, periodStart: string, periodEnd: string) => {
                const refunded = { ...order(accountId, "supporter", "refunded"),
                    subscription_id: supporter.id, billing_reason: reason, created_at: createdAt,
                    items: [{
                        amount: 699,
                        start_timestamp: itemShape === "legacy items" ? null : periodStart,
                        end_timestamp: itemShape === "legacy items" ? null : periodEnd,
                    }],
                };
                polar.state.orders.push(refunded);
                await deliver("order.refunded", refunded);
            };
            try {
                await deliver("subscription.updated", supporter);
                const earned = await record();
                expect(earned).toEqual({ number: expect.any(Number), kind: "supporter_monthly", grantedAt: new Date(september), revokedAt: null });

                Object.assign(supporter, { status: "canceled", current_period_start: october, current_period_end: november });
                await refund("subscription_cycle", "2025-10-02T10:00:00Z", october, november);
                expect(await record()).toEqual(earned);

                await refund("subscription_create", "2025-09-02T10:00:00Z", september, october);
                expect(await record()).toEqual({ ...earned, revokedAt: expect.any(Date) });
            } finally {
                await app.close();
                await db.supporterRecord.deleteMany({ where: { accountId } });
            }
        },
    );

    it.each([false, true])("a refund revokes financial Supporter and preserves an independent Contributor opt-in (%s)", async (contributor) => {
        const polar = createFakePolar();
        const app = await buildApp(CLOUD_ENV, polar.fetchImpl);
        const { accountId } = await createAccountWithSessions(0);
        const sub = subscription(accountId, "plus");
        const paid = { ...order(accountId, "plus", "paid"), created_at: "2025-05-01T10:00:00.000Z" };
        polar.state.subscriptions.push(sub);
        polar.state.orders.push(paid);
        const refresh = async () => (await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": accountId } })).statusCode;
        const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({ method: "GET", url: "/v1/account/plan", headers: { "x-test-user-id": accountId } })).json());

        expect(await refresh()).toBe(200);
        const firstRecurringSince = Date.parse(String(sub.started_at));
        expect((await readPlan()).supporter.recurringSince).toBe(firstRecurringSince);
        Object.assign(sub, { status: "past_due", started_at: new Date().toISOString() });
        expect(await refresh()).toBe(200);
        expect((await readPlan()).supporter.recurringSince).toBe(firstRecurringSince);

        Object.assign(sub, { status: "canceled" });
        expect(await refresh()).toBe(200);
        expect((await readPlan()).supporter).toMatchObject({ active: true, recurringSince: null });

        const restartedAt = new Date().toISOString();
        Object.assign(sub, { status: "active", started_at: restartedAt });
        expect(await refresh()).toBe(200);
        expect((await readPlan()).supporter.recurringSince).toBe(Date.parse(restartedAt));
        if (contributor) {
            await db.contributorRecord.create({ data: { accountId, number: 125 } });
        }
        const ring = await app.inject({ method: "PUT", url: "/v1/account/supporter/ring", headers: { "x-test-user-id": accountId }, payload: { visible: true } });
        expect(ring.statusCode).toBe(200);
        const number = (await readPlan()).supporter.number;

        Object.assign(sub, { status: "canceled", ended_at: new Date().toISOString() });
        Object.assign(paid, { status: "refunded" });
        expect(await refresh()).toBe(200);
        const refunded = await readPlan();
        expect(refunded.plan).toMatchObject({ id: "plus", renews: false });
        expect(refunded.plan?.graceEndsAt).toBeGreaterThan(Date.now());
        expect(refunded.supporter).toEqual({ active: false, since: null, number: null, recurringSince: null });
        expect(refunded.supporterRing).toBe(contributor);
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { plan: true } })).toEqual({ plan: "plus" });

        polar.state.subscriptions.length = 0;
        polar.state.orders.length = 0;
        expect(await refresh()).toBe(200);
        expect((await readPlan()).supporter).toEqual(refunded.supporter);

        const repurchasedAt = new Date("2025-06-01T10:00:00.000Z");
        const repurchase = { ...order(accountId, "supporter", "paid"), created_at: repurchasedAt.toISOString() };
        polar.state.orders.push(paid, repurchase);
        expect(await refresh()).toBe(200);
        expect((await readPlan()).supporter).toMatchObject({ active: true, number, since: repurchasedAt.getTime() });

        polar.state.orders.reverse();
        expect(await refresh()).toBe(200);
        expect((await readPlan()).supporter).toMatchObject({ active: true, number, since: repurchasedAt.getTime() });
        await app.close();
    });

    it("dates a restored Supporter number to the new Store purchase when the refunded one stays listed", async () => {
        const { accountId } = await createAccountWithSessions(0);
        const product = "supporter-once";
        const original = { id: "original", purchase_date: "2025-05-01T10:00:00.000Z", store: "app_store", is_sandbox: false };
        const refunded = { ...original, refunded_at: "2025-05-02T10:00:00.000Z" };
        const repurchase = { ...original, id: "repurchase", purchase_date: "2025-06-01T10:00:00.000Z" };
        let purchases: Array<typeof original & { refunded_at?: string }> = [original];
        const polar = createFakePolar();
        const app = await buildApp({ ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture" }, (input, init) => {
            if (new URL(String(input)).hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
            return Promise.resolve(Response.json({ subscriber: {
                entitlements: { supporter: { product_identifier: product } },
                subscriptions: {},
                non_subscriptions: { [product]: purchases },
            } }));
        });
        const headers = { "x-test-user-id": accountId };
        const refresh = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers });
            expect(response.statusCode).toBe(200);
            return AccountPlanResponseV1Schema.parse((await app.inject({ method: "GET", url: "/v1/account/plan", headers })).json()).supporter;
        };
        try {
            const originalSupporter = await refresh();
            expect(originalSupporter).toMatchObject({ active: true, since: Date.parse(original.purchase_date) });
            expect(originalSupporter.number).toEqual(expect.any(Number));

            purchases = [refunded];
            expect(await refresh()).toMatchObject({ active: false, number: null, since: null });

            purchases = [refunded, repurchase];
            expect(await refresh()).toMatchObject({
                active: true, number: originalSupporter.number, since: Date.parse(repurchase.purchase_date),
            });
        } finally {
            await app.close();
        }
    });

    it.each(["listed", "omitted", "omitted before source readback", "independent purchase"] as const)(
        "keeps the original Supporter number when Restore follows a refund (%s)", async readback => {
            const independent = readback === "independent purchase";
            const from = await db.account.create({ data: { publicKey: randomUUID() } });
            const to = await db.account.create({ data: { publicKey: randomUUID() } });
            const product = "supporter-once";
            const first = { id: randomUUID(), store_transaction_id: randomUUID(), purchase_date: "2025-05-01T10:00:00Z",
                store: "app_store", is_sandbox: false };
            const next = { ...first, id: randomUUID(), store_transaction_id: randomUUID(), purchase_date: "2025-06-01T10:00:00Z" };
            const snapshot = (purchases: Array<typeof first & { refunded_at?: string }>) => ({
                entitlements: purchases.length ? { supporter: { product_identifier: product } } : {},
                subscriptions: {}, non_subscriptions: purchases.length ? { [product]: purchases } : {},
            });
            const state = new Map([[from.id, snapshot([first])]]);
            const polar = createFakePolar();
            const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture", REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test" };
            const app = await buildApp(env, async (input, init) => {
                const url = new URL(String(input));
                if (url.hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
                const subscriber = state.get(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
                return subscriber ? Response.json({ subscriber }) : new Response(null, { status: 404 });
            });
            const webhook = async (event: Record<string, unknown>) => {
                const response = await app.inject({ method: "POST", url: "/v1/billing/revenuecat",
                    headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH }, payload: { event: { environment: "PRODUCTION", ...event } } });
                expect(response.statusCode, response.body).toBe(200);
            };
            const event = (purchase: typeof first) => ({
                id: randomUUID(), app_user_id: from.id, store: "APP_STORE", product_id: product,
                transaction_id: purchase.store_transaction_id, purchased_at_ms: Date.parse(purchase.purchase_date),
                price_in_purchased_currency: 10, currency: "USD",
                event_timestamp_ms: Date.now(), entitlement_ids: ["supporter"], expiration_at_ms: null,
            });
            const record = (accountId: string) => db.supporterRecord.findUnique({ where: { accountId } });
            try {
                await webhook({ ...event(first), type: "NON_RENEWING_PURCHASE" });
                const original = await record(from.id);
                expect(original).toMatchObject({ number: expect.any(Number), revokedAt: null, grantedAt: new Date(first.purchase_date) });
                state.set(independent ? to.id : from.id, snapshot(independent ? [next] : [first, next]));
                await webhook({ ...event(next), app_user_id: independent ? to.id : from.id, type: "NON_RENEWING_PURCHASE" });
                const refund = { ...event(first), price_in_purchased_currency: -10, type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT" };
                if (readback === "omitted") {
                    state.set(from.id, snapshot([next]));
                    await webhook(refund);
                    expect(await record(from.id)).toMatchObject({ number: original!.number, grantedAt: new Date(next.purchase_date) });
                }

                state.set(from.id, snapshot([]));
                state.set(to.id, snapshot(readback === "listed" || independent
                    ? [{ ...first, refunded_at: "2025-06-02T10:00:00Z" }, next] : [next]));
                const headers = { "x-test-user-id": to.id };
                const restore = async () => {
                    const response = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers });
                    expect(response.statusCode, response.body).toBe(200);
                    return AccountPlanResponseV1Schema.parse((await app.inject({ url: "/v1/account/plan", headers })).json()).supporter;
                };
                const provisional = await restore();
                expect(provisional).toMatchObject({ active: true, since: Date.parse(next.purchase_date) });
                expect(provisional.number).toBeGreaterThan(original!.number!);
                if (readback === "omitted before source readback") await webhook(refund);
                const transfer = { type: "TRANSFER", transferred_from: [from.id], transferred_to: [to.id] };
                for (const delivery of [transfer, transfer]) {
                    await webhook(delivery);
                    expect(await restore()).toMatchObject({ active: true,
                        number: independent ? provisional.number : original!.number, since: Date.parse(next.purchase_date) });
                    if (independent) {
                        expect(await record(from.id)).toMatchObject({ number: original!.number, revokedAt: expect.any(Date) });
                    } else {
                        expect(await record(from.id)).toBeNull();
                        expect(await db.supporterRecord.findUnique({ where: { number: provisional.number! } }))
                            .toMatchObject({ accountId: null, revokedAt: expect.any(Date) });
                    }
                }
            } finally {
                await app.close();
            }
        },
    );

    it("the highest live plan wins, and an unbacked manual column expires when no source is live", async () => {
        const polar = createFakePolar();
        const app = await buildApp(CLOUD_ENV, polar.fetchImpl);
        const { accountId } = await createAccountWithSessions(0);
        polar.state.subscriptions.push(subscription(accountId, "entry"), subscription(accountId, "plus", { cancel_at_period_end: true }));
        await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": accountId } });
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { plan: true, planRenews: true } })).toEqual({ plan: "plus", planRenews: false });

        const manual = await createAccountWithSessions(0);
        await db.account.update({ where: { id: manual.accountId }, data: { plan: "plus", planSource: "manual", planEndsAt: null } });
        await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": manual.accountId } });
        const projected = await db.account.findUniqueOrThrow({ where: { id: manual.accountId }, select: { plan: true, planSource: true, planEndsAt: true } });
        expect(projected.plan).toBe("plus");
        expect(projected.planSource).toBe("manual");
        expect(projected.planEndsAt?.getTime()).toBeLessThanOrEqual(Date.now());
        await app.close();
    });

    it("a cross-server Supporter gets a number, and a gift grants neither a ring nor billing access", async () => {
        const polar = createFakePolar();
        const app = await buildApp(CLOUD_ENV, polar.fetchImpl);
        const code = "abcdefabcdefabcdefabcdefabcdef01";
        polar.state.orders.push(order(code, "supporter", "paid"));
        const body = JSON.stringify({ type: "order.paid", data: { metadata: { reference_id: code } } });
        expect((await app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(body), payload: body })).statusCode).toBe(200);

        const lookup = await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code } });
        expect(lookup.statusCode).toBe(200);
        expect(lookup.json()).toMatchObject({ kind: "supporter_once", recurringActive: false, revokedAt: null });
        expect(typeof lookup.json().number).toBe("number");
        expect((await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code: "00000000000000000000000000000000" } })).statusCode).toBe(404);

        const victim = await createAccountWithSessions(0);
        polar.state.orders.push(order(victim.accountId, "supporter", "paid"));
        const gift = JSON.stringify({ type: "order.paid", data: { metadata: { reference_id: victim.accountId } } });
        await app.inject({ method: "POST", url: "/v1/billing/polar", headers: signedWebhookHeaders(gift), payload: gift });
        expect(await db.account.findUniqueOrThrow({ where: { id: victim.accountId }, select: { supporterRing: true } })).toEqual({ supporterRing: false });
        const headers = { "x-test-user-id": victim.accountId };
        expect((await app.inject({ method: "PUT", url: "/v1/account/supporter", headers, payload: { code } })).statusCode).toBe(403);

        // Polar owns the customer: the portal asks it once and a gift created none.
        const portal = await app.inject({ method: "POST", url: "/v1/billing/portal", headers });
        expect(portal.statusCode).toBe(404);
        expect(portal.json()).toEqual({ error: "customer_not_found" });
        const providerCalls = polar.state.calls;
        const plan = AccountPlanResponseV1Schema.parse((await app.inject({ method: "GET", url: "/v1/account/plan", headers })).json());
        expect(plan.offers?.portalUrl).toBe(PUBLIC_PORTAL_URL);
        expect(polar.state.calls).toBe(providerCalls);
        await app.close();
    });

    it("books a detached Supporter sale and refund in Economics without attributing the payment to an Account", async () => {
        const previous = await db.account.create({ data: { encryptionMode: "plain" } });
        const buyer = await db.account.create({ data: { encryptionMode: "plain" } });
        const polar = createFakePolar();
        const code = "abcdefabcdefabcdefabcdefabcdef03";
        const purchase: FakeItem = {
            ...order(code, "supporter", "paid"),
            paid: true, net_amount: 1000, currency: "usd", refunded_amount: 0,
            created_at: "2025-09-11T12:00:00.000Z",
            customer: { external_id: previous.id },
        };
        polar.state.orders.push(purchase);
        const app = await buildApp(CLOUD_ENV, async (input, init) =>
            new URL(String(input)).pathname === `/v1/orders/${purchase.id}` ? Response.json(purchase) : polar.fetchImpl(input, init));
        const selfHosted = createAuthenticatedTestApp();
        const delivery = (type: string, data: object) => {
            const body = JSON.stringify({ type, data });
            const headers = signedWebhookHeaders(body);
            return () => app.inject({ method: "POST", url: "/v1/billing/polar", headers, payload: body });
        };
        const lookup = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code } });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        const expectEconomics = async (grossCents: number) => {
            const analysis = await readOperatorEconomicsAnalysis({
                view: "byPlan", fromDay: "2025-09-11", toDay: "2025-09-13",
            }, CLOUD_ENV);
            expect.soft(analysis.groups.find(group => group.key === "supporter")).toMatchObject({
                attribution: "addOn", observedAccounts: 0, accountsWithPositiveRevenue: 0,
                revenue: [{ currency: "usd", grossCents, netCents: grossCents }],
            });
        };
        try {
            const deliverPaid = delivery("order.paid", { metadata: purchase.metadata });
            expect((await deliverPaid()).statusCode).toBe(200);
            const facts = await lookup();
            expect(facts).toMatchObject({ kind: "supporter_once", revokedAt: null });
            await expectEconomics(1000);

            expect((await deliverPaid()).statusCode).toBe(200);
            await expectEconomics(1000);

            registerSupporterRoutes(selfHosted, { billingConfigured: false, fetchImpl: polar.fetchImpl });
            const binding = await selfHosted.inject({
                method: "PUT", url: "/v1/account/supporter", headers: { "x-test-user-id": buyer.id }, payload: { code, facts },
            });
            expect(binding.statusCode).toBe(200);
            expect(AccountSupporterResponseV1Schema.parse(binding.json()).record).toMatchObject({ code, number: facts.number });
            expect((await deliverPaid()).statusCode).toBe(200);
            await expectEconomics(1000);

            Object.assign(purchase, { status: "refunded", refunded_amount: 1000 });
            const refund = {
                id: randomUUID(), order_id: purchase.id, status: "succeeded", amount: 1000, currency: "usd",
                created_at: "2025-09-12T12:00:00.000Z",
            };
            const deliverRefund = delivery("refund.created", refund);
            expect((await deliverRefund()).statusCode).toBe(200);
            expect(await lookup()).toMatchObject({ number: facts.number, revokedAt: expect.any(Number) });
            expect((await deliverRefund()).statusCode).toBe(200);
            await expectEconomics(0);
            // The code holder and the historical Polar customer ID are not evidence of the payer.
            await expect(db.billingRevenueEntry.findMany({
                where: { provider: "polar", externalId: { in: [String(purchase.id), refund.id] } },
                orderBy: { grossCents: "asc" },
                select: { accountId: true, grossCents: true },
            })).resolves.toEqual([
                { accountId: null, grossCents: -1000 },
                { accountId: null, grossCents: 1000 },
            ]);
        } finally {
            await selfHosted.close();
            await app.close();
        }
    });

    it("a self-hosted server registers no billing route, calls out to nobody and stores its own supporter record", async () => {
        const polar = createFakePolar();
        const app = await buildApp(BASE_ENV, polar.fetchImpl);
        const { accountId } = await createAccountWithSessions(0);
        const headers = { "x-test-user-id": accountId };
        expect((await app.inject({ method: "POST", url: "/v1/billing/refresh", headers })).statusCode).toBe(404);
        expect((await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code: "abcdefabcdefabcdefabcdefabcdef02" } })).statusCode).toBe(404);

        const code = "abcdefabcdefabcdefabcdefabcdef02";
        const pending = await app.inject({ method: "PUT", url: "/v1/account/supporter", headers, payload: { code } });
        expect(AccountSupporterResponseV1Schema.parse(pending.json()).record).toMatchObject({ code, number: null });
        const competingCode = "abcdefabcdefabcdefabcdefabcdef03";
        const competing = await app.inject({ method: "PUT", url: "/v1/account/supporter", headers, payload: { code: competingCode } });
        expect(competing.statusCode).toBe(409);
        expect(competing.json()).toEqual({ error: "supporter_record_conflict" });
        const { _max } = await db.supporterRecord.aggregate({ _max: { number: true } });
        const supporterNumber = (_max.number ?? 0) + 1;
        const settled = await app.inject({
            method: "PUT", url: "/v1/account/supporter", headers,
            payload: { code, facts: { number: supporterNumber, kind: "supporter_once", grantedAt: Date.now(), recurringActive: false, revokedAt: null } },
        });
        expect(settled.statusCode, settled.body).toBe(200);
        const replacement = await app.inject({ method: "PUT", url: "/v1/account/supporter", headers,
            payload: { code: competingCode, facts: { number: supporterNumber + 1, kind: "supporter_once", grantedAt: Date.now(), recurringActive: false, revokedAt: null } },
        });
        expect(replacement.statusCode).toBe(409);
        expect(replacement.json()).toEqual({ error: "supporter_record_conflict" });
        expect(AccountSupporterResponseV1Schema.parse((await app.inject({ method: "GET", url: "/v1/account/supporter", headers })).json()).record)
            .toMatchObject({ code, number: supporterNumber });
        const plan = AccountPlanResponseV1Schema.parse((await app.inject({ method: "GET", url: "/v1/account/plan", headers })).json());
        expect(plan.supporter).toMatchObject({ active: true, number: supporterNumber });
        expect(JSON.stringify(plan)).not.toContain(code);
        expect(polar.state.calls).toBe(0);
        await app.close();
    });

    it.each(["fresh", "left by an erased Account"])("a paid code replaces the code of a checkout nobody paid (%s)", async (origin) => {
        const app = await buildApp(BASE_ENV, createFakePolar().fetchImpl);
        const [buyer, erased] = [await createAccountWithSessions(0), await createAccountWithSessions(0)];
        const number = origin === "fresh" ? 905 : 906;
        const unpaid = `abcdefabcdefabcdefabcdefabcde${number}`;
        const paid = `bbcdefabcdefabcdefabcdefabcde${number}`;
        const facts = { number, kind: "supporter_once", grantedAt: Date.now(), recurringActive: false, revokedAt: null };
        const put = (accountId: string, payload: object) => app.inject({
            method: "PUT", url: "/v1/account/supporter", headers: { "x-test-user-id": accountId }, payload,
        });
        if (origin !== "fresh") {
            expect((await put(erased.accountId, { code: paid, facts })).statusCode).toBe(200);
            await inTx((tx) => eraseAccountSupporterProfileInTx(tx, erased.accountId));
        }
        expect((await put(buyer.accountId, { code: unpaid })).statusCode).toBe(200);
        const applied = await put(buyer.accountId, { code: paid, facts });
        expect(applied.statusCode).toBe(200);
        expect(await db.supporterRecord.findMany({ where: { code: { in: [unpaid, paid] } }, select: { code: true, accountId: true, number: true } }))
            .toEqual([{ code: paid, accountId: buyer.accountId, number }]);
        await app.close();
    });

    it("a self-hosted server lets a new Account claim the code an erased Account left, and refuses a code another Account holds", async () => {
        const polar = createFakePolar();
        const app = await buildApp(BASE_ENV, polar.fetchImpl);
        const [first, second, third] = [await createAccountWithSessions(0), await createAccountWithSessions(0), await createAccountWithSessions(0)];
        const code = "abcdefabcdefabcdefabcdefabcdef04";
        const facts = { number: 904, kind: "supporter_once", grantedAt: Date.now(), recurringActive: false, revokedAt: null };
        const claim = (accountId: string) => app.inject({
            method: "PUT", url: "/v1/account/supporter", headers: { "x-test-user-id": accountId }, payload: { code, facts },
        });
        expect((await claim(first.accountId)).statusCode).toBe(200);

        const held = await claim(second.accountId);
        expect(held.statusCode).toBe(409);
        expect(held.json()).toEqual({ error: "supporter_code_in_use" });

        await inTx((tx) => eraseAccountSupporterProfileInTx(tx, first.accountId));
        const claims = await Promise.all([claim(second.accountId), claim(third.accountId)]);
        expect(claims.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
        expect(claims.find((reply) => reply.statusCode === 409)?.json()).toEqual({ error: "supporter_code_in_use" });
        const winner = claims[0]!.statusCode === 200 ? second.accountId : third.accountId;
        expect(await db.supporterRecord.findMany({ where: { code }, select: { accountId: true, number: true } }))
            .toEqual([{ accountId: winner, number: 904 }]);
        await app.close();
    });
    it("persists overdue Voice blocks and clears them on cancellation while preserving non-Voice access and replay idempotency", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const fake = createFakePolar();
        const expiry = new Date(Date.now() + 30 * DAY_MS);
        const sub = subscription(account.id, PLUS.id, { current_period_end: expiry.toISOString() });
        fake.state.subscriptions.push(sub);
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, fake.fetchImpl);
        const read = () => inTx(tx => readHostedAccountLimitsInTx(tx, account.id, BASE_ENV));
        for (const [status, cancelAtPeriodEnd, blocked] of [
            ["active", false, false], ["past_due", false, true], ["active", true, false], ["active", false, false],
        ] as const) {
            sub.status = status;
            sub.cancel_at_period_end = cancelAtPeriodEnd;
            expect(await reconcileBillingForRef(account.id, { env: BASE_ENV, polar })).toEqual({ changed: true });
            expect(await read()).toMatchObject({ ok: true, plan: { id: PLUS.id }, voiceBillingBlocked: blocked,
                limits: { sessionRetentionDays: PLUS.limits.sessionRetentionDays, pinnedSessions: PLUS.limits.pinnedSessions } });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } }))
                .toMatchObject({ planEndsAt: expiry, planVoiceBillingBlocked: blocked });
            expect(await reconcileBillingForRef(account.id, { env: BASE_ENV, polar })).toEqual({ changed: false });
        }
        sub.status = "past_due";
        await reconcileBillingForRef(account.id, { env: BASE_ENV, polar });
        sub.status = "canceled";
        await reconcileBillingForRef(account.id, { env: BASE_ENV, polar });
        expect(await read()).toMatchObject({ ok: true, inGrace: true, voiceBillingBlocked: false, plan: { id: PLUS.id } });
    });

    it.each(["manual", "app_store", "none"] as const)(
        "keeps current coverage while Polar still reports an old period end (%s)",
        async (source) => {
            const account = await db.account.create({ data: { publicKey: randomUUID() } });
            const now = new Date();
            const oldEnd = new Date(now.getTime() - DAY_MS);
            const liveEnd = new Date(now.getTime() + 30 * DAY_MS);
            const proProduct = randomUUID();
            const managedSku = randomUUID();
            const plus = { ...PLUS, limits: { ...PLUS.limits, registeredPersistentMachinesMax: 4 } };
            const pro = {
                ...PLUS, id: "pro", name: "Happier Pro",
                limits: { ...plus.limits, registeredPersistentMachinesMax: 9 },
                prices: [{ interval: "month", amountMinor: 1900, currency: "usd", polarProductId: proProduct }],
            };
            const env = {
                ...CLOUD_ENV,
                HAPPIER_PLANS__CONFIG: JSON.stringify({
                    v: 1, graceDays: 90, plans: [ENTRY, plus, pro], teams: null, supporter: null,
                    alwaysOn: { planId: pro.id,
                        managedServers: { polarProductId: managedSku, amountMinor: 400 },
                        serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 } },
                }),
                HAPPIER_MACHINES__REGISTERED_PERSISTENT_MAX: "2",
                ...(source === "app_store" ? { REVENUECAT_SECRET_KEY: "rc-fixture" } : {}),
            };
            if (source === "manual") {
                await db.planGrant.create({ data: {
                    accountId: account.id, planId: PLUS.id, source, startsAt: oldEnd, endsAt: liveEnd,
                } });
            }
            const polar = createFakePolar();
            const higher = subscription(account.id, pro.id, { product_id: proProduct, current_period_end: liveEnd.toISOString() });
            const addOn = subscription(account.id, "managed-servers", { product_id: managedSku, units: 1 });
            polar.state.subscriptions.push(higher, addOn);
            const app = await buildApp(env, async (input, init) => {
                if (new URL(String(input)).hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
                const product = PLUS.prices[0].storeProductId;
                return Response.json({ subscriber: {
                    entitlements: { plus: { product_identifier: product } },
                    subscriptions: { [product]: { purchase_date: oldEnd.toISOString(),
                        expires_date: liveEnd.toISOString(), store: "app_store", is_sandbox: false } },
                    non_subscriptions: {},
                } });
            });
            try {
                const headers = { "x-test-user-id": account.id };
                const full = async () => {
                    const response = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers, payload: {} });
                    expect(response.statusCode, response.body).toBe(200);
                };
                const read = () => inTx(tx => readHostedAccountLimitsInTx(tx, account.id, env, now));
                const activePro = { ok: true, plan: { id: pro.id }, inGrace: false, limits: { registeredPersistentMachinesMax: 9 } };
                await full();
                expect(await read()).toMatchObject(activePro);
                higher.current_period_end = oldEnd.toISOString();
                higher.status = "past_due";
                const expected = source === "none"
                    ? { ok: true, plan: { id: pro.id }, inGrace: true, limits: { registeredPersistentMachinesMax: 2 } }
                    : { ok: true, plan: { id: PLUS.id }, inGrace: false, limits: { registeredPersistentMachinesMax: 4 } };
                await full();
                expect(await read()).toMatchObject(expected);
                if (source === "none") {
                    expect(await db.account.findUniqueOrThrow({ where: { id: account.id } }))
                        .toMatchObject({ planEndsAt: oldEnd, planRenews: true, planVoiceBillingBlocked: true });
                }
                await inTx(tx => reconcileLocalBillingInTx(tx, account.id, { env, now }));
                expect(await read()).toMatchObject(expected);
                await full();
                expect(await read()).toMatchObject(expected);
                expect(addOn.status).toBe("active");
                higher.current_period_end = liveEnd.toISOString();
                higher.status = "active";
                await full();
                expect(await read()).toMatchObject(activePro);
            } finally {
                await app.close();
            }
        },
    );

    it("scales both monthly add-ons using verified Polar subscription units", verifyMonthlyUnits);

    it("keeps commission metadata off a paid account's Always-On add-on checkout", async () => {
        const managedSku = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null, supporter: null,
                alwaysOn: {
                    planId: "plus",
                    managedServers: { polarProductId: managedSku, amountMinor: 400 },
                    serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 },
                },
            }),
        };
        const polar = createFakePolar();
        const checkout = vi.fn<(body: RequestInit["body"]) => Response>()
            .mockImplementation(() => Response.json({ url: "https://buy.polar.sh/always-on" }));
        const app = await buildApp(env, (input, init) => new URL(String(input)).pathname === "/v1/checkouts/"
            ? Promise.resolve(checkout(init?.body)) : polar.fetchImpl(input, init));
        try {
            const { accountId } = await createAccountWithSessions(0);
            await db.accountReferralAttribution.create({ data: { accountId, referralCode: "first-affiliate", source: "affiliate" } });
            polar.state.subscriptions.push(subscription(accountId, "plus"));
            const webhook = JSON.stringify({ type: "subscription.updated", data: { metadata: { reference_id: accountId } } });
            expect((await app.inject({ method: "POST", url: "/v1/billing/polar", payload: webhook,
                headers: signedWebhookHeaders(webhook) })).statusCode).toBe(200);
            const result = await app.inject({ method: "POST", url: "/v1/billing/always-on/add-ons/set",
                headers: { "x-test-user-id": accountId }, payload: { addOn: "managedServers", units: 1 } });
            expect(result.json()).toEqual({ ok: true, kind: "checkout", url: "https://buy.polar.sh/always-on" });
            expect(JSON.parse(String(checkout.mock.calls[0]?.[0]))).toMatchObject({ products: [managedSku] });
            expect(JSON.parse(String(checkout.mock.calls[0]?.[0])).metadata).toEqual({ reference_id: accountId });
            process.env.HAPPIER_FEATURE_PLANS__ENABLED = "false";
            const turnedOff = await app.inject({ method: "POST", url: "/v1/billing/always-on/add-ons/set",
                headers: { "x-test-user-id": accountId }, payload: { addOn: "managedServers", units: 1 } });
            expect(turnedOff.json()).toEqual({ ok: false, error: "always_on_unavailable" });
            expect(checkout).toHaveBeenCalledOnce();
        } finally {
            await app.close();
        }
    });

    it("reconciles an add-on still billed after a local plan grant expires", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const now = new Date();
        const endsAt = new Date(now.getTime() + DAY_MS);
        const afterExpiry = new Date(endsAt.getTime() + 1);
        const managedSku = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null, supporter: null,
                alwaysOn: {
                    planId: PLUS.id,
                    managedServers: { polarProductId: managedSku, amountMinor: 400 },
                    serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 },
                },
            }),
        };
        await db.planGrant.create({ data: {
            accountId: account.id, planId: PLUS.id, source: "manual", startsAt: now, endsAt,
        } });
        const fake = createFakePolar();
        const addOn = subscription(account.id, "managed-servers", { product_id: managedSku, units: 1 });
        fake.state.subscriptions.push(addOn);
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, fake.fetchImpl);
        await reconcileBillingForRef(account.id, { env, polar, now: () => now });
        expect(addOn.status).toBe("active");

        await inTx(tx => reconcileLocalBillingInTx(tx, account.id, { env, now: afterExpiry }), { isolationLevel: "Serializable" });
        const due: string[] = [];
        for await (const id of readDueAccountBillingIds(afterExpiry, true)) due.push(id);
        expect(due).toContain(account.id);
        await reconcileBillingForRef(account.id, { env, polar, now: () => afterExpiry });
        expect(addOn.status).toBe("canceled");
    });

    it.each([
        { name: "expiry", initialUnits: 1, remainingUnits: 0 },
        { name: "reduction still fits", initialUnits: 3, remainingUnits: 2 },
        { name: "repurchase", initialUnits: 1, remainingUnits: 0, repurchase: true },
        { name: "in flight", initialUnits: 1, remainingUnits: 0, inFlight: true },
    ])("checks paid repair capacity at SSH admission ($name)", async ({ initialUnits, remainingUnits, repurchase, inFlight }) => {
        const now = new Date();
        now.setUTCHours(22, 30, 0, 0);
        const endsAt = new Date(now.getTime() + 60_000);
        const afterExpiry = new Date(endsAt.getTime() + 60_000);
        const managedSku = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, plans: [ENTRY, PLUS], teams: null, supporter: null,
                alwaysOn: { planId: PLUS.id, managedServers: { polarProductId: managedSku, amountMinor: 400 },
                    serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 } },
            }),
        };
        const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        await db.planGrant.create({ data: {
            accountId, planId: PLUS.id, source: "manual", startsAt: new Date(now.getTime() - DAY_MS),
            endsAt: new Date(now.getTime() + DAY_MS),
        } });
        const fake = createFakePolar();
        const addOn = subscription(accountId, "managed-servers", {
            product_id: managedSku, units: initialUnits, current_period_end: endsAt.toISOString(), cancel_at_period_end: true,
            started_at: new Date(now.getTime() - DAY_MS).toISOString(),
        });
        fake.state.subscriptions.push(addOn);
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, fake.fetchImpl);
        const app = await buildApp(env, fake.fetchImpl);
        const readPlan = async () => {
            const response = await app.inject({ url: "/v1/account/plan", headers: { "x-test-user-id": accountId } });
            expect(response.statusCode, response.body).toBe(200);
            return AccountPlanResponseV1Schema.parse(response.json());
        };
        const machines = Array.from({ length: remainingUnits ? 2 : 1 }, () => ({
            machineId: randomUUID(), installationId: randomUUID(), keys: installationKeyPairFixture(randomBytes(32)),
        }));
        const requestFor = (machineId: string) => ({ actorAccountId: accountId, machineId, signal: new AbortController().signal });
        const setup = async ({ machineId, installationId, keys }: typeof machines[number]) => {
            const finish = await prepareSignedManagedRepairSetupFixture({ ...requestFor(machineId), address: "1.1.1.1", port: 2222 },
                { accountId, installationId, privateKey: keys.secretKey });
            const installed = await finish();
            expect(installed, JSON.stringify(installed)).toMatchObject({ ok: true });
        };
        const readChecks = () => db.automationTrigger.findMany({
            where: { automation: { accountId }, subjectKind: managedRepairMonitorSubject },
            select: { scheduledAt: true, enabled: true },
        });
        const readRepair = (machineId: string) => executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.get, requestFor(machineId));
        const sshResult = { status: 0, stdout: `BOOTED_AT=${now.getTime() - 3_600_000}\n`, stderr: "" };
        const heldStatus = Promise.withResolvers<typeof sshResult>();
        let admittedSignal: AbortSignal | undefined;
        let worker: ReturnType<typeof startHomeMonitorWorker> | undefined;
        vi.stubEnv("HAPPIER_HOME_MONITOR_WORKER_ENABLED", "true");
        vi.stubEnv("HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS", "45000");
        vi.useFakeTimers({ toFake: ["Date"], now: now.getTime() });
        try {
            await reconcileBillingForRef(accountId, { env, polar, now: () => now });
            expect((await readPlan()).offers?.alwaysOn?.managedServers).toMatchObject({ included: 0, addOnUnits: initialUnits });
            ssh.command.mockResolvedValue({ status: 0, stdout: "", stderr: "" });
            ssh.remote.mockResolvedValue(sshResult);
            for (const machine of machines) {
                const { machineId, installationId, keys } = machine;
                await db.machine.create({ data: {
                    id: machineId, accountId, metadata: "{}", installationId, installationMlDsa65PublicKey: Uint8Array.from(keys.publicKey),
                    active: true, lastActiveAt: new Date(now.getTime() - 700_000),
                    maintenancePolicyV1: { v: 1, window: { v: 1,
                        schedule: { kind: "daily", timeZone: "UTC", startTime: "22:00", endTime: "02:00" } },
                        grants: { reboot: "ask", serviceRestart: "automatic", osUpdates: "ask", happierUpdates: "ask" } },
                } });
                expect(await inTx(tx => setManagedServerEnrollmentInTx(tx, accountId, { machineIds: [machineId], enabled: true }))).toBeNull();
                await setup(machine);
            }
            ssh.remote.mockClear();
            worker = startHomeMonitorWorker({ now: Date.now, arm: () => () => {} });
            await worker.settled();
            const enabled = { enabled: true, scheduledAt: expect.any(Date) };
            expect(await readChecks()).toEqual(machines.map(() => enabled));
            expect(ssh.remote).not.toHaveBeenCalled();

            vi.setSystemTime(afterExpiry);
            if (inFlight) {
                ssh.remote.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
                    admittedSignal = signal;
                    return heldStatus.promise;
                });
                publishHomeMonitorWake();
                await vi.waitFor(() => expect(admittedSignal).toBeDefined());
            }
            if (remainingUnits) {
                Object.assign(addOn, { units: remainingUnits, cancel_at_period_end: false,
                    current_period_end: new Date(now.getTime() + DAY_MS).toISOString() });
            } else {
                Object.assign(addOn, { status: "canceled", ended_at: endsAt.toISOString() });
            }
            await reconcileBillingForRef(accountId, { env, polar, now: () => afterExpiry });
            expect((await readPlan()).offers?.alwaysOn?.managedServers).toMatchObject({ included: 0, addOnUnits: remainingUnits });
            for (const { machineId } of machines) {
                expect.soft(await readRepair(machineId)).toEqual(remainingUnits
                    ? { ok: true, value: { state: "ready" } }
                    : { ok: false, error: "management_off" });
            }
            if (inFlight) {
                expect.soft(admittedSignal?.aborted).toBe(false);
                heldStatus.resolve(sshResult);
            }
            publishHomeMonitorWake();
            await worker.settled();
            const commands = () => ssh.remote.mock.calls.map(([input]) => input.remoteCommand[0]);
            if (remainingUnits) {
                expect(commands().sort()).toEqual(["restart", "restart", "status", "status"]);
            } else {
                expect.soft(commands()).toEqual(inFlight ? ["status", "restart"] : []);
            }

            if (repurchase) {
                fake.state.subscriptions.push(subscription(accountId, "managed-servers-repurchased", {
                    product_id: managedSku, units: 1, current_period_end: new Date(now.getTime() + DAY_MS).toISOString(),
                }));
                await reconcileBillingForRef(accountId, { env, polar, now: () => afterExpiry });
                expect((await readPlan()).offers?.alwaysOn?.managedServers?.addOnUnits).toBe(1);
                const [check] = await readChecks();
                expect(check).toEqual(enabled);
                expect.soft(await readRepair(machines[0]!.machineId)).toEqual({ ok: true, value: { state: "ready" } });
                ssh.remote.mockClear();
                vi.setSystemTime(check!.scheduledAt!);
                publishHomeMonitorWake();
                await worker.settled();
                expect.soft(commands()).toEqual(["status", "restart"]);
            }
        } finally {
            heldStatus.resolve(sshResult);
            await worker?.stop();
            await stopLocalMachinePresenceTimeout();
            await db.automationTrigger.updateMany({ where: { automation: { accountId } }, data: { enabled: false, scheduledAt: null } });
            vi.useRealTimers();
            vi.unstubAllEnvs();
            ssh.command.mockReset();
            ssh.remote.mockReset();
            await app.close();
        }
    });

    it("handles duplicate add-on checkouts, revokes add-ons when Pro lapses, keeps Polar HTTP outside the capacity lock, and ignores yearly product tags", async () => {
        const managedSku = randomUUID();
        const monitorSku = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null, supporter: null, portalUrl: PUBLIC_PORTAL_URL,
                alwaysOn: {
                    planId: "plus",
                    managedServers: { polarProductId: managedSku, amountMinor: 400 },
                    serverMonitors: { polarProductId: monitorSku, amountMinor: 900 },
                },
            }),
        };
        const polar = createFakePolar();
        let lockVerifiedOutsideTx = false;
        let activeAccountIdForLockCheck: string | null = null;
        let failNextRevocation = false;
        let markSnapshotRead!: () => void;
        const snapshotRead = new Promise<void>(resolve => { markSnapshotRead = resolve; });
        let releaseSnapshot!: () => void;
        const snapshotReleased = new Promise<void>(resolve => { releaseSnapshot = resolve; });
        let pauseNextSubscriptionRead = false;
        const wrappedFetch: typeof fetch = async (input, init) => {
            if (activeAccountIdForLockCheck && init?.method === "PATCH") {
                // If Polar HTTP runs inside an open SQLite write transaction holding lockAlwaysOnCapacityInTx,
                // a separate write transaction on the same row will fail or deadlock.
                await db.simpleCache.upsert({
                    where: { key: `billing.polar-lock-probe:${activeAccountIdForLockCheck}` },
                    create: { key: `billing.polar-lock-probe:${activeAccountIdForLockCheck}`, value: "ok" },
                    update: { value: "ok" },
                });
                lockVerifiedOutsideTx = true;
            }
            if (init?.method === "DELETE" && failNextRevocation) {
                failNextRevocation = false;
                return new Response(null, { status: 503 });
            }
            const response = await polar.fetchImpl(input, init);
            if (pauseNextSubscriptionRead && new URL(String(input)).pathname === "/v1/subscriptions/") {
                pauseNextSubscriptionRead = false;
                markSnapshotRead();
                await snapshotReleased;
            }
            return response;
        };
        const app = await buildApp(env, wrappedFetch);
        try {
            const { accountId } = await createAccountWithSessions(0);
            const headers = { "x-test-user-id": accountId };
            const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({
                method: "GET", url: "/v1/account/plan", headers,
            })).json());
            const webhook = async () => {
                const payload = JSON.stringify({ type: "subscription.updated", data: { metadata: { reference_id: accountId } } });
                return await app.inject({ method: "POST", url: "/v1/billing/polar", payload, headers: signedWebhookHeaders(payload) });
            };

            // 1. Yearly product tags must NOT grant a plan while monthly-only is active.
            const yearlyByInterval = subscription(accountId, "plus", { recurring_interval: "year" });
            const yearlyByMeta = subscription(accountId, "plus", { product: { metadata: { happier_kind: "plus", happier_interval: "year" } } });
            polar.state.subscriptions.push(yearlyByInterval, yearlyByMeta);
            expect((await webhook()).statusCode).toBe(200);
            expect((await readPlan()).plan).toBeNull();
            polar.state.subscriptions.length = 0;

            // 2. Duplicate add-on checkouts preserve paid capacity (never 0) and collapse cleanly on resize.
            const proSub = subscription(accountId, "plus", { recurring_interval: "month" });
            const dup1 = subscription(accountId, "managed-servers", { product_id: managedSku, units: 1, started_at: new Date(Date.now() - 2 * DAY_MS).toISOString() });
            const dup2 = subscription(accountId, "managed-servers", { product_id: managedSku, units: 1, started_at: new Date(Date.now() - DAY_MS).toISOString() });
            polar.state.subscriptions.push(proSub, dup1, dup2);
            expect((await webhook()).statusCode).toBe(200);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(2);

            // 3. Polar HTTP calls during resize must run outside the DB capacity lock, and collapse duplicates.
            activeAccountIdForLockCheck = accountId;
            const resized = await app.inject({
                method: "POST", url: "/v1/billing/always-on/add-ons/set", headers,
                payload: { addOn: "managedServers", units: 2 },
            });
            activeAccountIdForLockCheck = null;
            expect(resized.statusCode, resized.body).toBe(200);
            expect(resized.json()).toEqual({ ok: true, kind: "updated", units: 2 });
            expect(lockVerifiedOutsideTx).toBe(true);
            expect(polar.state.unitMutations).toEqual([
                { method: "PATCH", id: String(dup1.id), body: { units: 2 } },
                { method: "DELETE", id: String(dup2.id), body: null },
            ]);
            expect(dup2.status).toBe("canceled");

            // An already-issued webhook can have captured the pre-decrease quantity.
            pauseNextSubscriptionRead = true;
            const staleDelivery = webhook();
            try {
                await snapshotRead;
                const reduced = await app.inject({
                    method: "POST", url: "/v1/billing/always-on/add-ons/set", headers,
                    payload: { addOn: "managedServers", units: 1 },
                });
                expect(reduced.json()).toEqual({ ok: true, kind: "updated", units: 1 });
                expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(1);
            } finally {
                releaseSnapshot();
                await staleDelivery;
            }
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(1);

            // 4. A provider outage after local lapse must leave the Account due for recovery.
            proSub.status = "canceled";
            failNextRevocation = true;
            expect((await webhook()).statusCode).toBe(502);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(0);
            expect(dup1.status).toBe("active");
            const dueIds: string[] = [];
            for await (const id of readDueAccountBillingIds(new Date(), true)) dueIds.push(id);
            expect(dueIds).toContain(accountId);
            const client = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, wrappedFetch);
            await reconcileBillingForRef(accountId, { env, polar: client });
            expect(polar.state.unitMutations).toContainEqual({ method: "DELETE", id: String(dup1.id), body: null });
            expect(dup1.status).toBe("canceled");
            expect((await readPlan()).offers?.alwaysOn?.managedServers.addOnUnits).toBe(0);
        } finally {
            await app.close();
        }
    });

    it.each([undefined, ENTRY.id])("reconciles the configured Polar price even with product metadata %s", async (metadataKind) => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const productId = randomUUID();
        const env = {
            ...BASE_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, teams: null, supporter: null, plans: [
                ENTRY, { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: productId }] },
            ] }),
        };
        const fake = createFakePolar();
        fake.state.subscriptions.push(subscription(account.id, PLUS.id, {
            product_id: productId,
            product: metadataKind ? { metadata: { happier_kind: metadataKind } } : undefined,
        }));
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, fake.fetchImpl);

        await reconcileBillingForRef(account.id, { env, polar });

        expect(await db.account.findUniqueOrThrow({ where: { id: account.id } }))
            .toMatchObject({ plan: PLUS.id, planSource: "polar", planRenews: true });
    });
});
describe("RevenueCat billing on SQLite", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-revenuecat-", initAuth: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each([
        { store: "APP_STORE", readback: "omitted", keep: false },
        { store: "PLAY_STORE", readback: "omitted", keep: false },
        { store: "APP_STORE", readback: "independent", keep: true },
        { store: "PLAY_STORE", readback: "independent", keep: true },
        { store: "APP_STORE", readback: "still listed", keep: false },
        { store: "PLAY_STORE", readback: "both listed", keep: true },
        { store: "PLAY_STORE", readback: "both listed at the same second", keep: true },
    ])("settles a one-time $store refund with $readback purchases", async ({ store, readback, keep }) => {
        const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID() } });
        const product = "supporter-once";
        const transactionId = randomUUID();
        const nextTransactionId = randomUUID();
        const purchasedAt = new Date(Math.floor((Date.now() - DAY_MS) / 1000) * 1000 + 123);
        const hasStoreIds = readback === "both listed";
        const sameSecond = readback === "both listed at the same second";
        const bothListed = hasStoreIds || sameSecond;
        const first = {
            id: "first-purchase",
            store_transaction_id: hasStoreIds ? transactionId : undefined,
            purchase_date: readback === "still listed" || sameSecond ? purchasedAt.toISOString().replace(".123Z", "Z") : purchasedAt.toISOString(),
            store: store.toLowerCase(),
            is_sandbox: false,
        };
        const second = {
            ...first,
            id: "second-purchase",
            store_transaction_id: hasStoreIds ? nextTransactionId : undefined,
            purchase_date: bothListed ? first.purchase_date : new Date(purchasedAt.getTime() + 10_000).toISOString(),
        };
        const subscriber = (purchases: readonly typeof first[]) => ({
            entitlements: purchases.length ? { supporter: { product_identifier: product } } : {},
            subscriptions: {},
            non_subscriptions: purchases.length ? { [product]: purchases } : {},
        });
        let snapshot = subscriber([first]);
        let subscriberReads = 0;
        const env = { ...BASE_ENV, REVENUECAT_SECRET_KEY: "fixture", REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test" };
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl: async (input) => {
            expect(new URL(String(input)).pathname).toBe(`/v1/subscribers/${accountId}`);
            subscriberReads += 1;
            return Response.json({ subscriber: snapshot });
        } });
        const notice = {
            app_user_id: accountId, environment: "PRODUCTION", entitlement_ids: ["supporter"], expiration_at_ms: null,
            product_id: product, transaction_id: transactionId, store, purchased_at_ms: purchasedAt.getTime(),
            event_timestamp_ms: Date.now(), currency: "USD", price_in_purchased_currency: 10,
        };
        const webhook = async (event: Record<string, unknown>, authorization = env.REVENUECAT_WEBHOOK_AUTH, status = 200) =>
            expect((await app.inject({ method: "POST", url: "/v1/billing/revenuecat",
                headers: { authorization }, payload: { event } })).statusCode).toBe(status);
        const record = () => db.supporterRecord.findUniqueOrThrow({ where: { accountId },
            select: { number: true, revokedAt: true } });
        try {
            await webhook({ ...notice, id: randomUUID(), type: "NON_RENEWING_PURCHASE" });
            const { number } = await record();
            expect(number).toEqual(expect.any(Number));

            if (readback === "independent" || bothListed) {
                snapshot = subscriber([second]);
                await webhook({ ...notice, id: randomUUID(), type: "NON_RENEWING_PURCHASE",
                    transaction_id: nextTransactionId, purchased_at_ms: Date.parse(second.purchase_date) });
            }
            snapshot = subscriber(readback === "independent" ? [second] : bothListed ? [first, second]
                : readback === "still listed" ? [first] : []);
            const refund = { ...notice, id: randomUUID(), type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT",
                price_in_purchased_currency: -10 };
            await webhook(refund, "invalid", 403);
            await webhook({ ...refund, cancel_reason: "UNSUBSCRIBE" });
            await webhook({ ...refund, entitlement_ids: null });
            await webhook({ ...refund, expiration_at_ms: Date.now() + DAY_MS });
            await webhook({ ...refund, environment: "SANDBOX" });
            expect(await record()).toEqual({ number, revokedAt: null });

            const before = subscriberReads;
            await webhook(refund);
            expect(subscriberReads - before).toBe(1);
            const settled = await record();
            expect(settled).toEqual({ number, revokedAt: keep ? null : expect.any(Date) });
            await webhook(refund);
            expect(await record()).toEqual(settled);
            if (!keep) {
                if (readback === "still listed") {
                    const reads = subscriberReads;
                    await webhook({ ...notice, id: randomUUID(), type: "PRODUCT_CHANGE" });
                    await webhook({ ...notice, id: randomUUID(), type: "NON_RENEWING_PURCHASE" });
                    expect(subscriberReads - reads).toBe(2);
                    expect(await record()).toEqual(settled);
                }
                snapshot = subscriber([]);
                await webhook({ ...notice, type: "PRODUCT_CHANGE" });
                expect(await record()).toEqual(settled);
                if (store === "APP_STORE") {
                    snapshot = subscriber([first]);
                    await webhook({ ...notice, id: randomUUID(), type: "REFUND_REVERSED", event_timestamp_ms: notice.event_timestamp_ms + 1 });
                    expect(await record()).toEqual({ number, revokedAt: null });
                    await webhook(refund);
                    expect(await record()).toEqual({ number, revokedAt: null });
                }
            }
        } finally {
            await app.close();
        }
    });

    it.each(["Polar purchase", "sponsorship", "store subscription", "sandbox exception"] as const)(
        "combines a one-time refund with a %s", async (independent) => {
            const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID() } });
            const product = "supporter-once";
            const purchasedAt = new Date(Date.now() - DAY_MS);
            const sandbox = independent === "sandbox exception";
            const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture", REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test",
                HAPPIER_BILLING__SANDBOX_SUPPORTER_REFS: sandbox ? accountId : "" };
            const polar = createFakePolar();
            let purchased = true;
            const app = createAuthenticatedTestApp();
            billingRoutes(app, { env, fetchImpl: async (input, init) => {
                if (new URL(String(input)).hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
                const subscriptionProduct = PLUS.prices[0].storeProductId;
                const subscription = !purchased && independent === "store subscription";
                return Response.json({ subscriber: {
                    entitlements: purchased ? { supporter: { product_identifier: product } }
                        : subscription ? { plus: { product_identifier: subscriptionProduct } } : {},
                    subscriptions: subscription ? { [subscriptionProduct]: { purchase_date: purchasedAt.toISOString(),
                        store: "app_store", is_sandbox: false, expires_date: new Date(Date.now() + DAY_MS).toISOString() } } : {},
                    non_subscriptions: purchased ? { [product]: [{ id: "one-time-purchase", purchase_date: purchasedAt.toISOString(),
                        store: "app_store", is_sandbox: sandbox }] } : {},
                } });
            } });
            const notice = {
                app_user_id: accountId, environment: sandbox ? "SANDBOX" : "PRODUCTION", entitlement_ids: ["supporter"],
                expiration_at_ms: null, product_id: product, store: "APP_STORE", transaction_id: randomUUID(),
                purchased_at_ms: purchasedAt.getTime(), event_timestamp_ms: Date.now(), currency: "USD",
            };
            const webhook = (event: Record<string, unknown>) => app.inject({ method: "POST", url: "/v1/billing/revenuecat",
                headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH }, payload: { event } });
            const record = () => db.supporterRecord.findUniqueOrThrow({ where: { accountId },
                select: { number: true, revokedAt: true } });
            try {
                expect((await webhook({ ...notice, id: randomUUID(), type: "NON_RENEWING_PURCHASE",
                    price_in_purchased_currency: 10 })).statusCode).toBe(200);
                const { number } = await record();
                expect(number).toEqual(expect.any(Number));
                if (independent === "Polar purchase") polar.state.orders.push(order(accountId, "supporter", "paid"));
                if (independent === "sponsorship") {
                    await db.supporterRecord.update({ where: { accountId }, data: { kind: "github_sponsor" } });
                }
                purchased = false;
                expect((await webhook({ ...notice, id: randomUUID(), type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT",
                    price_in_purchased_currency: -10 })).statusCode).toBe(200);
                expect(await record()).toEqual({ number, revokedAt: sandbox ? expect.any(Date) : null });
            } finally {
                await app.close();
            }
        },
    );

    it.each([
        { destination: "code", scenario: "reuses the former number after an early purchase notice and on return" },
        { destination: "Account", scenario: "reuses the former number after an early refresh and on return" },
        { destination: "Account", scenario: "preserves the former number when another purchase remains", sourceRetains: true },
        { destination: "Account", scenario: "preserves a different purchase at the destination", independentTarget: true },
        { destination: "Account", scenario: "revokes both grants after the store removes the refunded purchase before transfer",
            refundedBeforeTransfer: true, storeRemovesPurchase: true },
        { destination: "Account", scenario: "revokes both grants when the refund precedes transfer", refundedBeforeTransfer: true },
        { destination: "Account", scenario: "revokes both grants when only the Store's purchase list shows the refund",
            refundedBeforeTransfer: true, listedRefund: true },
        { destination: "Account", scenario: "preserves the former Supporter's independent purchase after a transferred refund",
            refundedBeforeTransfer: true, sourceRetains: true },
        { destination: "Account", scenario: "preserves the new Supporter's independent purchase after a transferred refund",
            refundedBeforeTransfer: true, independentTarget: true },
    ])("$scenario", async ({ destination, sourceRetains, independentTarget, refundedBeforeTransfer, listedRefund, storeRemovesPurchase }) => {
        const from = destination === "code"
            ? randomUUID().replaceAll("-", "")
            : (await db.account.create({ data: { publicKey: randomUUID() } })).id;
        const to = destination === "code"
            ? randomUUID().replaceAll("-", "")
            : (await db.account.create({ data: { publicKey: randomUUID() } })).id;
        const formerRef = destination === "code" ? { code: from } : { accountId: from };
        const currentRef = destination === "code" ? { code: to } : { accountId: to };
        const record = (where: typeof formerRef) => db.supporterRecord.findUnique({ where, select: { number: true, revokedAt: true } });
        const product = "supporter-once-10";
        const purchaseDate = new Date(Date.now() - DAY_MS).toISOString();
        const subscriber = {
            entitlements: { supporter: { product_identifier: product, expires_date: null, purchase_date: purchaseDate } },
            subscriptions: {},
            non_subscriptions: { [product]: [{ id: "store-purchase", purchase_date: purchaseDate, store: "play_store", is_sandbox: false }] },
        };
        const otherPurchaseDate = new Date(Date.parse(purchaseDate) - DAY_MS).toISOString();
        const independent = {
            ...subscriber,
            non_subscriptions: { [product]: [{ id: "another-purchase", purchase_date: otherPurchaseDate, store: "play_store", is_sandbox: false }] },
        };
        const refundedSubscriber = { ...subscriber, non_subscriptions: { [product]: subscriber.non_subscriptions[product]!
            .map(purchase => ({ ...purchase, refunded_at: new Date().toISOString() })) } };
        let currentStoreIdentity = from;
        let purchaseListed = true;
        let storeListsRefund = false;
        let independentIdentity = independentTarget ? to : "";
        const polar = createFakePolar();
        const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "rc-test-secret", REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test" };
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl: async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
            const identity = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
            if (identity === independentIdentity) return Response.json({ subscriber: independent });
            if (identity === currentStoreIdentity && !purchaseListed) {
                return Response.json({ subscriber: { entitlements: {}, subscriptions: {}, non_subscriptions: {} } });
            }
            if (identity === currentStoreIdentity) return Response.json({ subscriber:
                identity === to && refundedBeforeTransfer && independentTarget
                    ? { ...subscriber, non_subscriptions: { [product]: [
                        ...subscriber.non_subscriptions[product]!, ...independent.non_subscriptions[product]!,
                    ] } }
                    : storeListsRefund ? refundedSubscriber : subscriber,
            });
            return new Response(null, { status: 404 });
        } });
        try {
            const webhook = (event: Record<string, unknown>) => app.inject({
                method: "POST", url: "/v1/billing/revenuecat",
                headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH }, payload: { event },
            });
            const initial = await webhook({ type: "NON_RENEWING_PURCHASE", app_user_id: from, environment: "PRODUCTION" });
            expect(initial.statusCode, initial.body).toBe(200);
            const original = await record(formerRef);
            expect(original).toEqual({ number: expect.any(Number), revokedAt: null });
            expect(await record(currentRef)).toBeNull();

            const observePurchase = (ref: string) => destination === "Account"
                ? app.inject({
                    method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": ref }, payload: {},
                })
                : webhook({ type: "NON_RENEWING_PURCHASE", app_user_id: ref, environment: "PRODUCTION" });
            let independentNumber: number | null | undefined;
            if (independentTarget) {
                const separateRead = await observePurchase(to);
                expect(separateRead.statusCode, separateRead.body).toBe(200);
                independentNumber = (await record(currentRef))?.number;
                independentIdentity = "";
            }
            if (sourceRetains) independentIdentity = from;
            currentStoreIdentity = to;
            const earlyRead = await observePurchase(to);
            expect(earlyRead.statusCode, earlyRead.body).toBe(200);
            const early = await record(currentRef);
            expect(early).toEqual({ number: expect.any(Number), revokedAt: null });
            expect(early?.number).not.toBe(original?.number);
            const refund = { type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT", entitlement_ids: ["supporter"],
                expiration_at_ms: null, environment: "PRODUCTION", store: "PLAY_STORE", product_id: product,
                transaction_id: randomUUID(), purchased_at_ms: Date.parse(purchaseDate) };
            storeListsRefund = listedRefund === true;
            if (refundedBeforeTransfer && !listedRefund) {
                if (storeRemovesPurchase) purchaseListed = false;
                expect((await webhook({ ...refund, app_user_id: to })).statusCode).toBe(200);
                expect(await record(currentRef)).toEqual(independentTarget
                    ? { number: independentNumber, revokedAt: null }
                    : { number: early?.number, revokedAt: expect.any(Date) });
            }
            const transfer = { type: "TRANSFER", transferred_from: [from], transferred_to: [to], environment: "PRODUCTION" };
            for (let replay = 0; replay < 2; replay++) {
                expect((await webhook(transfer)).statusCode).toBe(200);
                if (refundedBeforeTransfer) {
                    expect.soft(await record(formerRef)).toEqual(sourceRetains ? original
                        : { number: original?.number, revokedAt: expect.any(Date) });
                    expect.soft(await record(currentRef)).toEqual(independentTarget
                        ? { number: independentNumber, revokedAt: null }
                        : { number: early?.number, revokedAt: expect.any(Date) });
                }
            }
            if (refundedBeforeTransfer) return;
            if (sourceRetains || independentTarget) {
                expect(await record(formerRef)).toEqual(original);
                expect(await record(currentRef)).toEqual(early);
                return;
            }
            expect(await record(formerRef)).toBeNull();
            expect(await record(currentRef)).toEqual(original);

            currentStoreIdentity = from;
            const returningRead = await observePurchase(from);
            expect(returningRead.statusCode, returningRead.body).toBe(200);
            const returnTransfer = { ...transfer, transferred_from: [to], transferred_to: [from] };
            expect((await webhook(returnTransfer)).statusCode).toBe(200);
            expect((await webhook(returnTransfer)).statusCode).toBe(200);
            expect(await record(currentRef)).toBeNull();
            expect(await record(formerRef)).toEqual(original);

            expect((await webhook({ ...refund, app_user_id: to })).statusCode).toBe(200);
            expect(await record(currentRef)).toBeNull();
            expect(await record(formerRef)).toEqual(original);

            currentStoreIdentity = "";
            expect((await webhook({ ...refund, app_user_id: from })).statusCode).toBe(200);
            expect(await record(formerRef)).toEqual({ number: original?.number, revokedAt: expect.any(Date) });
        } finally {
            await app.close();
        }
    });

    it("refuses native plan checkout while Polar still bills the account without referral configuration", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const productId = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, teams: null, supporter: null, plans: [
                { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId: productId }] },
            ] }),
            REVENUECAT_SECRET_KEY: "rc-test-secret",
            REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test",
        };
        const polar = createFakePolar();
        const active = subscription(account.id, PLUS.id, { product_id: productId });
        polar.state.subscriptions.push(active);
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl: polar.fetchImpl });
        try {
            const checkout = () => app.inject({ method: "POST", url: "/v1/billing/referral-offer",
                headers: { "x-test-user-id": account.id },
                payload: { planId: PLUS.id, store: "app_store" } });
            const refused = await checkout();
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: "polar_subscription_active" });

            active.status = "canceled";
            const admitted = await checkout();
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).toEqual({ kind: "none" });
        } finally {
            await app.close();
        }
    });

    it.each(["app_store", "play_store"])("refuses a second monthly plan checkout while %s still bills the account", async (store) => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const product = "dev.happier.app.plus.monthly";
        const polarProductId = randomUUID();
        const env = {
            ...CLOUD_ENV,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, teams: null, supporter: null, plans: [
                { ...PLUS, prices: [{ ...PLUS.prices[0], polarProductId }] },
            ] }),
            REVENUECAT_SECRET_KEY: "rc-test-secret",
            REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test",
        };
        const polar = createFakePolar();
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl: async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname === "api.revenuecat.com") {
                return Response.json({ subscriber: {
                    entitlements: { plus: { product_identifier: product } },
                    subscriptions: { [product]: { purchase_date: new Date(Date.now() - DAY_MS).toISOString(),
                        expires_date: new Date(Date.now() + DAY_MS).toISOString(), store, is_sandbox: false } },
                    non_subscriptions: {},
                } });
            }
            if (url.pathname === "/v1/checkouts/") return Response.json({ url: "https://buy.polar.sh/test" });
            return polar.fetchImpl(input, init);
        } });
        try {
            const checkout = () => app.inject({ method: "POST", url: "/v1/billing/checkout",
                headers: { "x-test-user-id": account.id },
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect((await checkout()).statusCode).toBe(200);
            const settled = await app.inject({ method: "POST", url: "/v1/billing/revenuecat",
                headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH },
                payload: { event: { type: "INITIAL_PURCHASE", app_user_id: account.id, environment: "PRODUCTION" } } });
            expect(settled.statusCode, settled.body).toBe(200);
            const refused = await checkout();
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toMatchObject({ error: "store_subscription_active", store });

            const legacyAccount = await db.account.create({ data: {
                publicKey: randomUUID(), plan: "plus", planSource: store === "play_store" ? "play" : "app_store",
                planEndsAt: new Date(Date.now() + DAY_MS), planRenews: true,
            } });
            const legacyRefused = await app.inject({ method: "POST", url: "/v1/billing/checkout",
                headers: { "x-test-user-id": legacyAccount.id },
                payload: { product: "plan:plus:month", returnUrl: "https://app.happier.dev/settings/plan" } });
            expect(legacyRefused.statusCode, legacyRefused.body).toBe(409);
            expect(legacyRefused.json()).toMatchObject({ error: "store_subscription_active", store });
        } finally {
            await app.close();
        }
    });

    it.each([false, true])("dates a refunded Supporter grant from a surviving Store receipt (earlier payment refunded: %s)", async (earlierRefunded) => {
        const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID() } });
        const product = PLUS.prices[0].storeProductId;
        const firstStorePayment = Date.now() - 100 * DAY_MS;
        const firstSupporterPayment = firstStorePayment - DAY_MS;
        const transactions = [randomUUID(), randomUUID()];
        const period = (month: number, refunded = false) => {
            const purchaseDate = new Date(firstStorePayment + month * 30 * DAY_MS).toISOString();
            const expiresDate = new Date(firstStorePayment + (month + 1) * 30 * DAY_MS).toISOString();
            return {
                entitlements: { plus: { product_identifier: product, expires_date: expiresDate, purchase_date: purchaseDate } },
                subscriptions: { [product]: { purchase_date: purchaseDate, expires_date: expiresDate,
                    original_purchase_date: new Date(firstStorePayment).toISOString(),
                    store: "app_store", is_sandbox: false, refunded_at: refunded ? purchaseDate : null } },
                non_subscriptions: {},
            };
        };
        const purchase = order(accountId, "supporter", "paid");
        purchase.created_at = new Date(firstSupporterPayment).toISOString();
        const polar = createFakePolar();
        polar.state.orders.push(purchase);
        let subscriber: ReturnType<typeof period> | undefined;
        const auth = "Bearer webhook-test";
        const app = createAuthenticatedTestApp({ authentication: "real" });
        billingRoutes(app, {
            env: { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "rc-test-secret", REVENUECAT_WEBHOOK_AUTH: auth },
            fetchImpl: (input, init) => new URL(String(input)).hostname === "api.revenuecat.com"
                ? Promise.resolve(subscriber ? Response.json({ subscriber }) : new Response(null, { status: 404 }))
                : polar.fetchImpl(input, init),
        });
        const polarNotice = async (type: "order.paid" | "order.refunded") => {
            const payload = JSON.stringify({ type, data: purchase });
            const result = await app.inject({ method: "POST", url: "/v1/billing/polar",
                headers: signedWebhookHeaders(payload), payload });
            expect(result.statusCode, result.body).toBe(200);
        };
        const storeNotice = async (type: "INITIAL_PURCHASE" | "RENEWAL" | "CANCELLATION" | "REFUND_REVERSED", month: 0 | 1) => {
            const purchasedAt = firstStorePayment + month * 30 * DAY_MS;
            const refund = type === "CANCELLATION";
            const reversal = type === "REFUND_REVERSED";
            const result = await app.inject({ method: "POST", url: "/v1/billing/revenuecat", headers: { authorization: auth },
                payload: { event: {
                    id: `${transactions[month]}:${type}`, type, environment: "PRODUCTION", app_user_id: accountId,
                    store: "APP_STORE", product_id: product, transaction_id: transactions[month], original_transaction_id: transactions[0],
                    purchased_at_ms: purchasedAt, expiration_at_ms: purchasedAt + 30 * DAY_MS,
                    event_timestamp_ms: refund || reversal ? firstStorePayment + (reversal ? 73 : 72) * DAY_MS : purchasedAt,
                    currency: "USD", price_in_purchased_currency: refund ? -6.99 : 6.99,
                    is_family_share: false, entitlement_ids: ["plus"], ...(refund ? { cancel_reason: "CUSTOMER_SUPPORT" } : {}),
                } } });
            expect(result.statusCode, result.body).toBe(200);
        };
        const lookup = async (code: string) => {
            const result = await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code } });
            expect(result.statusCode, result.body).toBe(200);
            return result.json();
        };

        try {
            await polarNotice("order.paid");
            const { code, number } = await db.supporterRecord.findUniqueOrThrow({ where: { accountId } });
            expect(await lookup(code)).toMatchObject({ number: expect.any(Number), kind: "supporter_once",
                grantedAt: firstSupporterPayment, revokedAt: null });

            subscriber = period(0);
            await storeNotice("INITIAL_PURCHASE", 0);
            if (earlierRefunded) {
                subscriber = period(0, true);
                await storeNotice("CANCELLATION", 0);
            }
            subscriber = period(1);
            await storeNotice("RENEWAL", 1);
            expect(await lookup(code)).toMatchObject({ number, grantedAt: firstSupporterPayment, revokedAt: null });

            purchase.status = "refunded";
            const grantedAt = firstStorePayment + (earlierRefunded ? 30 * DAY_MS : 0);
            const earned = { number, kind: "plan", grantedAt, revokedAt: null };
            for (let delivery = 0; delivery < 2; delivery++) {
                await polarNotice("order.refunded");
                expect.soft(await lookup(code)).toMatchObject(earned);
            }

            subscriber = period(1, true);
            await storeNotice("CANCELLATION", 1);
            const afterRenewalRefund = await lookup(code);
            expect.soft(afterRenewalRefund).toMatchObject({ ...earned, recurringActive: false,
                revokedAt: earlierRefunded ? expect.any(Number) : null });
            await storeNotice("CANCELLATION", 1);
            expect(await lookup(code)).toEqual(afterRenewalRefund);

            if (!earlierRefunded) {
                // The subscriber response still names the refunded renewal. Only the signed notice names month zero.
                await storeNotice("CANCELLATION", 0);
                const revoked = await lookup(code);
                expect.soft(revoked).toMatchObject({ ...earned, revokedAt: expect.any(Number) });
                await storeNotice("CANCELLATION", 0);
                expect(await lookup(code)).toEqual(revoked);

                await storeNotice("REFUND_REVERSED", 0);
                expect(await lookup(code)).toMatchObject(earned);
                // A stale redelivery cannot undo the later reversal.
                await storeNotice("CANCELLATION", 0);
                expect(await lookup(code)).toMatchObject(earned);
            }
        } finally {
            await app.close();
        }
    });

    it.each([
        { restored: false, oldRefund: false },
        { restored: true, oldRefund: false },
        { restored: false, oldRefund: true },
        { restored: true, oldRefund: true },
    ])("keeps the Supporter status an earlier paid month earned when a renewal is refunded (restored: $restored, old Polar refund: $oldRefund)", async ({ restored, oldRefund }) => {
        const payer = await db.account.create({ data: { publicKey: randomUUID() } });
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        const product = "dev.happier.app.plus.monthly";
        const proProduct = "dev.happier.app.pro.monthly";
        const start = Date.now() - 100 * DAY_MS;
        const period = (month: number, refunded = false) => {
            const purchase_date = new Date(start + month * 30 * DAY_MS).toISOString();
            const expires_date = new Date(start + (month + 1) * 30 * DAY_MS).toISOString();
            return {
                entitlements: { plus: { product_identifier: product, expires_date, purchase_date } },
                subscriptions: { [product]: { purchase_date, original_purchase_date: new Date(start).toISOString(), expires_date,
                    store: "app_store", is_sandbox: false, refunded_at: refunded ? purchase_date : null } },
                non_subscriptions: {},
            };
        };
        const state = new Map<string, unknown>();
        const polar = createFakePolar();
        const oldOrder = order(payer.id, "supporter", "paid");
        oldOrder.created_at = new Date(start - DAY_MS).toISOString();
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
            const value = state.get(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
            return value ? Response.json({ subscriber: value }) : new Response(null, { status: 404 });
        };
        const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "rc-test-secret", REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test",
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, teams: null, supporter: null,
                plans: [PLUS, { ...ENTRY, id: "pro", name: "Pro", prices: [{ ...ENTRY.prices[0], storeProductId: proProduct }] }] }) };
        const app = createAuthenticatedTestApp({ authentication: "real" });
        billingRoutes(app, { env, fetchImpl });
        try {
            const webhook = async (event: Record<string, unknown>) => {
                const result = await app.inject({ method: "POST", url: "/v1/billing/revenuecat",
                    headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH }, payload: { event: { environment: "PRODUCTION", ...event } } });
                expect(result.statusCode, result.body).toBe(200);
            };
            const recordOf = (accountId: string) => db.supporterRecord.findUnique({ where: { accountId } });
            if (oldRefund) {
                polar.state.orders.push(oldOrder);
                for (const status of ["paid", "refunded"] as const) {
                    oldOrder.status = status;
                    const payload = JSON.stringify({ type: status === "paid" ? "order.paid" : "order.refunded", data: oldOrder });
                    const response = await app.inject({ method: "POST", url: "/v1/billing/polar",
                        headers: signedWebhookHeaders(payload), payload });
                    expect(response.statusCode, response.body).toBe(200);
                }
                expect(await recordOf(payer.id)).toMatchObject({ kind: "supporter_once", revokedAt: expect.any(Date) });
            }
            state.set(payer.id, period(0));
            await webhook({ type: "INITIAL_PURCHASE", app_user_id: payer.id });
            const first = await recordOf(payer.id);
            const earned = { number: expect.any(Number), kind: "plan", grantedAt: new Date(start), revokedAt: null };
            expect(first).toMatchObject(earned);
            const holder = restored ? other : payer;
            state.set(payer.id, period(1));
            await webhook({ type: "RENEWAL", app_user_id: payer.id });
            if (restored) {
                if (oldRefund) {
                    state.set(payer.id, period(1, true));
                    await webhook({ type: "CANCELLATION", app_user_id: payer.id });
                    expect(await recordOf(payer.id)).toMatchObject({ ...earned, number: first!.number });
                }
                state.delete(payer.id);
                state.set(other.id, period(1, oldRefund));
                await webhook({ type: "TRANSFER", transferred_from: [payer.id], transferred_to: [other.id] });
            }
            state.set(holder.id, period(1, true));
            await webhook({ type: "CANCELLATION", app_user_id: holder.id });
            expect(await recordOf(holder.id)).toMatchObject({ ...earned, number: first!.number, recurringActive: false });
            await webhook({ type: "CANCELLATION", app_user_id: holder.id });
            expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: null });

            // Nothing stays paid when the month that earned the status is refunded, and a later refund takes a later grant.
            state.set(holder.id, period(0, true));
            await webhook({ type: "CANCELLATION", app_user_id: holder.id });
            expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: expect.any(Date) });
            state.set(holder.id, period(2));
            await webhook({ type: "RENEWAL", app_user_id: holder.id });
            expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: null });
            state.set(holder.id, period(2, true));
            await webhook({ type: "CANCELLATION", app_user_id: holder.id });
            expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: expect.any(Date) });

            // Another product earns it again while the refunded one is still listed; the grant dates from the new payment.
            const refundedPlus = period(0, true);
            const pro = (refunded = false, month = 2) => {
                const { subscriptions } = period(month, refunded);
                const subscription = subscriptions[product]!;
                return { entitlements: { pro: { product_identifier: proProduct, expires_date: subscription.expires_date,
                    purchase_date: subscription.purchase_date } }, subscriptions: { [proProduct]: subscription }, non_subscriptions: {} };
            };
            for (const readBetween of [true, false]) {
                state.set(holder.id, period(0));
                await webhook({ type: "RENEWAL", app_user_id: holder.id });
                expect(await recordOf(holder.id)).toMatchObject({ revokedAt: null });
                if (readBetween) {
                    state.set(holder.id, refundedPlus);
                    await webhook({ type: "CANCELLATION", app_user_id: holder.id });
                    expect(await recordOf(holder.id)).toMatchObject({ revokedAt: expect.any(Date) });
                }
                state.set(holder.id, { entitlements: { ...refundedPlus.entitlements, ...pro().entitlements },
                    subscriptions: { ...refundedPlus.subscriptions, ...pro().subscriptions }, non_subscriptions: {} });
                await webhook({ type: "INITIAL_PURCHASE", app_user_id: holder.id });
                expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: null,
                    grantedAt: new Date(pro().entitlements.pro.purchase_date) });
                // Its renewal is refunded: its first month stays paid, also while the older refund is still listed.
                const refundedProRenewal = pro(true, 3);
                for (const stillListed of [refundedPlus, { entitlements: {}, subscriptions: {} }]) {
                    state.set(holder.id, { entitlements: { ...stillListed.entitlements, ...refundedProRenewal.entitlements },
                        subscriptions: { ...stillListed.subscriptions, ...refundedProRenewal.subscriptions }, non_subscriptions: {} });
                    await webhook({ type: "CANCELLATION", app_user_id: holder.id });
                    expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: null,
                        grantedAt: new Date(pro().entitlements.pro.purchase_date) });
                }
                state.set(holder.id, pro(true));
                await webhook({ type: "CANCELLATION", app_user_id: holder.id });
                expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: expect.any(Date) });
            }

            // A renewal refunded beside another plan leaves the month that earned the status.
            state.set(holder.id, period(0));
            await webhook({ type: "RENEWAL", app_user_id: holder.id });
            const refundedRenewal = period(1, true);
            state.set(holder.id, { entitlements: { ...refundedRenewal.entitlements, ...pro().entitlements },
                subscriptions: { ...refundedRenewal.subscriptions, ...pro().subscriptions }, non_subscriptions: {} });
            await webhook({ type: "INITIAL_PURCHASE", app_user_id: holder.id });
            state.set(holder.id, pro(true));
            await webhook({ type: "CANCELLATION", app_user_id: holder.id });
            expect(await recordOf(holder.id)).toMatchObject({ number: first!.number, revokedAt: null, grantedAt: new Date(start) });
        } finally {
            await app.close();
        }
    });

    it.each(["listed dated refund", "dated notice for omitted purchase", "undated notice for omitted purchase", "dated Polar sibling refund"] as const)(
        "keeps the September Supporter grant after the October renewal refund and applies a November %s",
        async (novemberRefund) => {
            const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID() } });
            const planProduct = PLUS.prices[0].storeProductId;
            const supporterProduct = "supporter-once";
            const september = "2025-09-01T10:00:00Z";
            const october = "2025-10-01T10:00:00Z";
            const november = "2025-11-01T10:00:00Z";
            const novemberRefundedAt = "2025-11-02T10:00:00Z";
            const period = (purchaseDate: string, refunded: boolean) => ({
                purchase_date: purchaseDate, original_purchase_date: september, expires_date: "2025-11-01T10:00:00Z",
                store: "app_store", is_sandbox: false, refunded_at: refunded ? purchaseDate : null,
            });
            let planSubscription = period(september, false);
            let storeOwner = accountId;
            let listsNovemberRefund = false;
            const polar = createFakePolar();
            const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "fixture", REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test" };
            const app = createAuthenticatedTestApp({ authentication: "real" });
            billingRoutes(app, { env, fetchImpl: async (input, init) => {
                const url = new URL(String(input));
                if (url.hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
                if (url.pathname !== `/v1/subscribers/${storeOwner}`) return new Response(null, { status: 404 });
                const refundedPurchase = { purchase_date: november, store: "app_store", is_sandbox: false,
                    refunded_at: novemberRefundedAt };
                return Response.json({ subscriber: {
                    entitlements: { plus: { product_identifier: planProduct },
                        ...(listsNovemberRefund ? { supporter: { product_identifier: supporterProduct } } : {}) },
                    subscriptions: { [planProduct]: planSubscription },
                    non_subscriptions: listsNovemberRefund ? { [supporterProduct]: [refundedPurchase] } : {},
                } });
            } });
            const webhook = async (event: Record<string, unknown>) => {
                const response = await app.inject({ method: "POST", url: "/v1/billing/revenuecat",
                    headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH },
                    payload: { event: { environment: "PRODUCTION", app_user_id: storeOwner, ...event } } });
                expect(response.statusCode, response.body).toBe(200);
            };
            const record = (owner = accountId) => db.supporterRecord.findUnique({ where: { accountId: owner },
                select: { number: true, kind: true, grantedAt: true, revokedAt: true } });
            try {
                await webhook({ type: "INITIAL_PURCHASE" });
                const earned = await record();
                expect(earned).toEqual({ number: expect.any(Number), kind: "plan", grantedAt: new Date(september), revokedAt: null });

                planSubscription = period(october, true);
                await webhook({ type: "CANCELLATION" });
                expect(await record()).toEqual(earned);

                listsNovemberRefund = novemberRefund === "listed dated refund";
                const polarSibling = subscription(accountId, "supporter", {
                    status: "canceled", started_at: november, current_period_start: november,
                });
                const polarRefund = { ...order(accountId, "supporter", "refunded"), created_at: november,
                    subscription_id: polarSibling.id, billing_reason: "subscription_cycle" };
                const polarPayload = JSON.stringify({ type: "order.refunded", data: polarRefund });
                if (novemberRefund === "dated Polar sibling refund") {
                    polar.state.subscriptions.push(polarSibling);
                    polar.state.orders.push(polarRefund);
                }
                const notice = { type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT",
                    entitlement_ids: ["supporter"], expiration_at_ms: null, product_id: supporterProduct,
                    store: "APP_STORE", transaction_id: randomUUID(),
                    ...(novemberRefund === "dated notice for omitted purchase" ? { purchased_at_ms: Date.parse(november) } : {}),
                };
                for (let delivery = 0; delivery < 2; delivery++) {
                    if (novemberRefund === "dated Polar sibling refund") {
                        const response = await app.inject({ method: "POST", url: "/v1/billing/polar",
                            headers: signedWebhookHeaders(polarPayload), payload: polarPayload });
                        expect(response.statusCode, response.body).toBe(200);
                    } else {
                        await webhook(listsNovemberRefund ? { type: "CANCELLATION" } : notice);
                    }
                    expect(await record()).toEqual(novemberRefund === "undated notice for omitted purchase"
                        ? { ...earned, revokedAt: expect.any(Date) } : earned);
                }
                if (novemberRefund === "undated notice for omitted purchase") return;

                if (listsNovemberRefund) {
                    const { id: receiver } = await db.account.create({ data: { publicKey: randomUUID() } });
                    storeOwner = receiver;
                    for (let delivery = 0; delivery < 2; delivery++) {
                        await webhook({ type: "TRANSFER", transferred_from: [accountId], transferred_to: [receiver] });
                        expect(await record(accountId)).toBeNull();
                        expect(await record(receiver)).toEqual(earned);
                    }
                }
                planSubscription = period(september, true);
                await webhook({ type: "CANCELLATION" });
                expect(await record(storeOwner)).toEqual({ ...earned, revokedAt: expect.any(Date) });
            } finally {
                await app.close();
            }
        },
    );

    it.each(["webhook first", "restore first", "independent Supporter", "refund first"])("settles the Store transfer and refund with %s", async orderOfDelivery => {
        const from = await db.account.create({ data: { publicKey: randomUUID() } });
        const to = await db.account.create({ data: { publicKey: randomUUID() } });
        const sandbox = await db.account.create({ data: { publicKey: randomUUID() } });
        const observedInFebruary = new Date("2026-02-15T00:00:00Z");
        const observedInMarch = new Date("2026-03-01T00:00:00Z");
        const purchaseDate = new Date(observedInFebruary.getTime() - DAY_MS).toISOString();
        const expiresDate = new Date(observedInMarch.getTime() + DAY_MS).toISOString();
        const product = "dev.happier.app.plus.monthly";
        const subscriber = (isSandbox = false, refunded = false, expires = expiresDate) => ({
            entitlements: { plus: { product_identifier: product, expires_date: expires, purchase_date: purchaseDate } },
            subscriptions: {
                [product]: { purchase_date: purchaseDate, original_purchase_date: "2026-01-15T00:00:00Z", expires_date: expires, store: "app_store",
                    is_sandbox: isSandbox, refunded_at: refunded ? purchaseDate : null },
            },
            non_subscriptions: {},
        });
        const state = new Map([[from.id, subscriber()], [sandbox.id, subscriber(true)]]);
        const polar = createFakePolar();
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname !== "api.revenuecat.com") return polar.fetchImpl(input, init);
            const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
            const value = state.get(id);
            return value ? Response.json({ subscriber: value }) : new Response(null, { status: 404 });
        };
        const env = { ...CLOUD_ENV, REVENUECAT_SECRET_KEY: "rc-test-secret", REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-test" };
        Object.assign(process.env, env);
        const app = createAuthenticatedTestApp({ authentication: "real" });
        billingRoutes(app, { env, fetchImpl });
        registerAccountPlanRoute(app);
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        vi.stubEnv("GOOGLE_WALLET_ISSUER_ID", "123456");
        vi.stubEnv("GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL", "wallet@happier.example");
        vi.stubEnv("GOOGLE_WALLET_PRIVATE_KEY_PEM", privateKey.export({ type: "pkcs8", format: "pem" }).toString());
        try {
            const webhook = (event: Record<string, unknown>, authorization = env.REVENUECAT_WEBHOOK_AUTH) => app.inject({
                method: "POST", url: "/v1/billing/revenuecat", headers: { authorization }, payload: { event },
            });
            vi.useFakeTimers({ toFake: ["Date"] });
            const analysis = async () => {
                const result = await readOperatorEconomicsAnalysis({ view: "byPlan", fromDay: "2026-02-01", toDay: "2026-04-01" }, env);
                if (result.view !== "byPlan") throw new Error("Expected the analysis by plan");
                return result;
            };
            const plusPayers = (result: Awaited<ReturnType<typeof analysis>>, month: string) =>
                result.subscriptions?.months.find(row => row.month === month)?.plans
                    .find(row => row.subject === "account" && row.planId === "plus")?.paying ?? 0;
            vi.setSystemTime(observedInMarch);
            const baseline = await analysis();
            vi.setSystemTime(observedInFebruary);
            const purchaseId = randomUUID();
            const initial = { type: "INITIAL_PURCHASE", id: purchaseId, app_user_id: from.id, environment: "PRODUCTION",
                store: "APP_STORE", product_id: product, transaction_id: purchaseId, original_transaction_id: purchaseId,
                purchased_at_ms: Date.parse(purchaseDate), event_timestamp_ms: Date.now(), price_in_purchased_currency: 4, currency: "USD" };
            expect((await webhook(initial, "wrong")).statusCode).toBe(403);
            expect((await webhook(initial)).statusCode).toBe(200);
            const recordFor = (accountId: string) => db.supporterRecord.findUnique({ where: { accountId } });
            const original = await recordFor(from.id);
            expect(original?.number).toBeGreaterThan(0);
            expect(await db.account.findUnique({ where: { id: from.id } })).toMatchObject({ plan: "plus", planSource: "app_store" });
            // The store renews by buying again; who paid before the records began isn't a new subscriber.
            const periodsOf = (subjectId: string) => db.planSubscriberPeriod.findMany({ where: { subjectId } });
            const paying = [{ planId: "plus", startedMonth: "2026-01", endedMonth: null }];
            expect(await periodsOf(from.id)).toMatchObject(paying);
            // The store reports its renewal only after the paid time ran out.
            state.set(from.id, subscriber(false, false, new Date().toISOString()));
            expect((await webhook({ type: "EXPIRATION", app_user_id: from.id, environment: "PRODUCTION" })).statusCode).toBe(200);
            expect(await periodsOf(from.id)).toMatchObject([{ endedMonth: expect.any(String) }]);
            state.set(from.id, subscriber());
            expect((await webhook({ type: "RENEWAL", app_user_id: from.id, environment: "PRODUCTION" })).statusCode).toBe(200);
            const renewed = await periodsOf(from.id);
            expect(renewed).toHaveLength(1);
            expect(renewed).toMatchObject(paying);

            await db.supporterRecord.update({
                where: { accountId: from.id },
                data: { publicName: "Previous owner", publicLink: "https://example.com", githubLogin: "previous-owner" },
            });
            const beforeTransfer = await analysis();
            const februaryPayers = beforeTransfer.subscriptions?.months.find(row => row.month === "2026-02");
            expect(plusPayers(beforeTransfer, "2026-02")).toBe(plusPayers(baseline, "2026-02") + 1);
            const cash = () => db.billingRevenueEntry.findMany({ where: { accountId: { in: [from.id, to.id] } } });
            const recordedCash = await cash();
            expect(recordedCash).toMatchObject([{ accountId: from.id, grossCents: 400 }]);
            const independent = orderOfDelivery === "independent Supporter" ? order(to.id, "supporter", "paid") : null;
            if (independent) {
                polar.state.orders.push(independent);
                expect((await webhook({ type: "RENEWAL", app_user_id: to.id })).statusCode).toBe(200);
                expect((await recordFor(to.id))?.number).toBeGreaterThan(original!.number!);
            }
            const independentRecord = independent ? await recordFor(to.id) : null;
            const cashBeforeTransfer = await cash();
            vi.setSystemTime(observedInMarch);
            state.delete(from.id);
            state.set(to.id, subscriber());
            const toToken = await createAccountTokenForTests(to.id, { kind: "account", authority: "present_user" });
            const restore = async () => {
                const result = await app.inject({
                    method: "POST", url: "/v1/billing/refresh", headers: { authorization: "Bearer " + toToken }, payload: {},
                });
                expect(result.statusCode, result.body).toBe(200);
            };
            const walletCode = async (token: string) => {
                const pass = await app.inject({ method: "POST", url: "/v1/supporter/wallet/google",
                    headers: { authorization: `Bearer ${token}` }, payload: { card: "supporter" } });
                expect(pass.statusCode, pass.body).toBe(200);
                const [, encoded] = new URL(pass.json<{ saveUrl: string }>().saveUrl).pathname.split(".");
                return JSON.parse(Buffer.from(encoded!, "base64url").toString()).payload.genericObjects[0].barcode.value;
            };
            const qr = (number: number) => `https://happier.dev/s/${String(number).padStart(4, "0")}`;
            if (orderOfDelivery !== "webhook first") await restore();
            const provisionalNumber = orderOfDelivery === "restore first" ? (await recordFor(to.id))?.number : null;
            const issuedQr = provisionalNumber == null ? null : await walletCode(toToken);
            if (provisionalNumber != null) {
                const wall = await app.inject("/v1/supporters/public");
                expect(wall.statusCode, wall.body).toBe(200);
                expect(wall.json().entries).toContainEqual(expect.objectContaining({ number: provisionalNumber }));
            }
            if (orderOfDelivery === "restore first") {
                expect(provisionalNumber).toBeGreaterThan(original!.number!);
                expect(issuedQr).toBe(qr(provisionalNumber!));
            }
            if (orderOfDelivery === "refund first") {
                state.set(to.id, subscriber(false, true));
                expect((await webhook({ type: "CANCELLATION", app_user_id: to.id, environment: "PRODUCTION" })).statusCode).toBe(200);
            }
            const transfer = { type: "TRANSFER", transferred_from: ["$RCAnonymousID:old", from.id], transferred_to: [to.id], environment: "PRODUCTION" };
            expect((await webhook(transfer)).statusCode).toBe(200);
            expect((await webhook(transfer)).statusCode).toBe(200);
            if (orderOfDelivery === "webhook first") await restore();
            const settledNumber = independentRecord?.number ?? original?.number;
            if (independentRecord) {
                expect(await recordFor(from.id)).toMatchObject({ number: original?.number });
                expect(await recordFor(to.id)).toMatchObject({ id: independentRecord.id, number: settledNumber });
            } else {
                expect(Boolean(await recordFor(from.id))).toBe(false);
                expect(await db.supporterRecord.findUnique({
                    where: { accountId: to.id }, select: { id: true, number: true, publicName: true, publicLink: true, githubLogin: true },
                })).toMatchObject({
                    id: original?.id, number: settledNumber,
                    publicName: null, publicLink: null, githubLogin: null,
                });
                expect((await recordFor(to.id))?.code === original?.code).toBe(false);
            }

            await db.account.update({ where: { id: to.id }, data: { supporterRing: true } });
            const transferMonth = "2026-03";
            expect(await periodsOf(from.id)).toMatchObject([{ planId: "plus", startedMonth: "2026-01", endedMonth: transferMonth }]);
            expect(await periodsOf(to.id)).toMatchObject([{
                planId: "plus", startedMonth: transferMonth, endedMonth: orderOfDelivery === "refund first" ? transferMonth : null,
            }]);
            const transferred = await analysis();
            expect(transferred.subscriptions?.months.find(row => row.month === "2026-02")).toEqual(februaryPayers);
            expect(plusPayers(transferred, transferMonth)).toBe(plusPayers(baseline, transferMonth) + (orderOfDelivery === "refund first" ? 0 : 1));
            const februaryPlus = februaryPayers?.plans.find(row => row.subject === "account" && row.planId === "plus");
            expect(buildOperatorEconomicsGroupCsv(transferred)).toContain(
                ["2026-02", "account", februaryPlus?.started, februaryPlus?.ended, februaryPlus?.paying].join(","),
            );
            expect(await cash()).toEqual(cashBeforeTransfer);
            state.set(to.id, subscriber(false, true));
            const polarPayment = independent ?? order(to.id, "supporter", "paid");
            if (!independent) polar.state.orders.push(polarPayment);
            expect((await webhook({ type: "CANCELLATION", app_user_id: to.id })).statusCode).toBe(200);
            expect(await recordFor(to.id)).toMatchObject({ number: settledNumber, revokedAt: null });
            expect((await periodsOf(to.id)).map(({ endedMonth }) => endedMonth)).toEqual([expect.any(String)]);

            polarPayment.status = "refunded";
            expect((await webhook({ type: "CANCELLATION", app_user_id: to.id, environment: "PRODUCTION" })).statusCode).toBe(200);
            expect((await webhook(transfer)).statusCode).toBe(200);
            expect(await recordFor(to.id)).toMatchObject({ number: settledNumber, revokedAt: expect.any(Date) });
            expect((await analysis()).subscriptions?.months.find(row => row.month === "2026-02")).toEqual(februaryPayers);
            expect(await db.account.findUnique({ where: { id: to.id } })).toMatchObject({ supporterRing: false });

            if (orderOfDelivery === "webhook first" || orderOfDelivery === "restore first") {
                const next = await db.account.create({ data: { publicKey: randomUUID() } });
                polar.state.orders.push(order(next.id, "supporter", "paid"));
                expect((await webhook({ type: "RENEWAL", app_user_id: next.id })).statusCode).toBe(200);
                const nextToken = await createAccountTokenForTests(next.id, { kind: "account", authority: "present_user" });
                const nextNumber = (await recordFor(next.id))?.number;
                expect.soft(nextNumber).toBeGreaterThan(provisionalNumber ?? original!.number!);
                expect.soft(await walletCode(nextToken)).not.toBe(issuedQr ?? qr(original!.number!));
                if (provisionalNumber != null) {
                    const wall = await app.inject("/v1/supporters/public");
                    expect(wall.statusCode, wall.body).toBe(200);
                    expect.soft(wall.json().entries).not.toContainEqual(expect.objectContaining({ number: provisionalNumber }));
                }
            }

            const sandboxToken = await createAccountTokenForTests(sandbox.id, { kind: "account", authority: "present_user" });
            const sandboxPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({
                url: "/v1/account/plan", headers: { authorization: `Bearer ${sandboxToken}` },
            })).json());
            expect((await sandboxPlan()).plan).toBeNull();
            const transactionId = randomUUID();
            expect((await webhook({
                type: "INITIAL_PURCHASE",
                id: randomUUID(),
                app_user_id: sandbox.id,
                environment: "SANDBOX",
                store: "APP_STORE",
                product_id: product,
                offer_code: "qa_friend_month",
                transaction_id: transactionId,
                original_transaction_id: transactionId,
                purchased_at_ms: Date.parse(purchaseDate),
                event_timestamp_ms: Date.now(),
                expiration_at_ms: Date.parse(expiresDate),
                is_family_share: false,
                currency: "USD",
                price_in_purchased_currency: 1.99,
            })).statusCode).toBe(200);
            expect(await recordFor(sandbox.id)).toBeNull();
            expect((await sandboxPlan()).plan).toMatchObject({ id: "plus", source: "app_store", graceEndsAt: null });
            await db.account.update({ where: { id: sandbox.id }, data: { planEndsAt: new Date(Date.now() - DAY_MS) } });
            expect((await sandboxPlan()).plan).toBeNull();
        } finally {
            vi.unstubAllEnvs();
            vi.useRealTimers();
            await app.close();
        }
    });
});
