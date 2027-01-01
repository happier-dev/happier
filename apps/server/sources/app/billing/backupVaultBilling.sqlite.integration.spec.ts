import { createHmac, randomUUID } from "node:crypto";
import { AccountPlanResponseV1Schema, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { checkArtifactStorageBudgetInTx } from "@/app/artifacts/artifactStorageService";
import { readAccountBackupVaultInTx, writeVerifiedAccountBackupVaultInTx } from "@/app/plans/accountPlanAddOns";
import { readBackupVaultConfig } from "@/app/plans/backupVaultConfig";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { registerPublicPlansRoute } from "@/app/plans/registerPublicPlansRoute";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { billingRoutes } from "./registerBillingRoutes";

const GB = 1_000_000_000;
const BASE_STORAGE_BYTES = 500_000_000;
const VAULT_100GB_PRODUCT_ID = "11111111-1111-4111-8111-111111111101";
const VAULT_500GB_PRODUCT_ID = "11111111-1111-4111-8111-111111111105";
const WEBHOOK_KEY = Buffer.from("backup-vault-webhook-key");
const WEBHOOK_SECRET = `whsec_${WEBHOOK_KEY.toString("base64")}`;
const CHECKOUT_URL = "https://buy.polar.sh/backup-vault-session";
const VAULT_TIERS = [
    { id: "vault_100gb", storageBytes: 100 * GB, polarProductId: VAULT_100GB_PRODUCT_ID, amountMinor: 500, currency: "usd" },
    { id: "vault_500gb", storageBytes: 500 * GB, polarProductId: VAULT_500GB_PRODUCT_ID, amountMinor: 1500, currency: "usd" },
];
const VAULT_BILLING_ENV = {
    POLAR_ACCESS_TOKEN: "polar_oat_vault_test",
    POLAR_WEBHOOK_SECRET: WEBHOOK_SECRET,
    HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
    HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({ v: 1, tiers: VAULT_TIERS }),
};

function signedWebhookHeaders(body: string, id = `msg_${randomUUID()}`) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", WEBHOOK_KEY).update(`${id}.${timestamp}.${body}`).digest("base64");
    return { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` };
}

describe("Backup Vault add-on vertical (web-only checkout + dedicated B2 entitlement, isolated from Artifact storage)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-backup-vault-" });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("hides Backup Vault from both catalogs and refuses checkout when B2 is missing", async () => {
        delete process.env.HAPPIER_BACKUP_VAULT__B2;
        const env = VAULT_BILLING_ENV;
        Object.assign(process.env, env);
        const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ url: CHECKOUT_URL }));
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        registerAccountPlanRoute(app);
        registerPublicPlansRoute(app);
        try {
            const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
            const headers = { "x-test-user-id": account.id };
            const [checkout, accountPlan, publicPlans] = await Promise.all([
                app.inject({ method: "POST", url: "/v1/billing/checkout", headers,
                    payload: { product: "backup_vault:vault_100gb", returnUrl: "https://app.happier.dev/settings/plan" } }),
                app.inject({ method: "GET", url: "/v1/account/plan", headers }),
                app.inject({ method: "GET", url: "/v1/plans" }),
            ]);
            expect(checkout.statusCode, checkout.body).toBe(503);
            expect(checkout.json()).toEqual({ error: "provider_unavailable" });
            expect(fetchImpl).not.toHaveBeenCalled();
            expect(accountPlan.statusCode, accountPlan.body).toBe(200);
            expect(AccountPlanResponseV1Schema.parse(accountPlan.json()).offers?.backupVault).toBeUndefined();
            expect(publicPlans.statusCode, publicPlans.body).toBe(200);
            expect(publicPlans.json().addOns?.backupVault ?? []).toEqual([]);
        } finally {
            await app.close();
        }
    });

    it.each([
        { existing: VAULT_100GB_PRODUCT_ID, selection: "vault_100gb", update: null },
        { existing: VAULT_100GB_PRODUCT_ID, selection: "vault_500gb", update: { product_id: VAULT_500GB_PRODUCT_ID, proration_behavior: "invoice" } },
        { existing: VAULT_500GB_PRODUCT_ID, selection: "vault_100gb", update: { product_id: VAULT_100GB_PRODUCT_ID, proration_behavior: "next_period" } },
        { existing: VAULT_100GB_PRODUCT_ID, selection: "vault_500gb", ending: true, update: { product_id: VAULT_500GB_PRODUCT_ID, proration_behavior: "invoice" } },
        { existing: VAULT_500GB_PRODUCT_ID, selection: "vault_100gb", ending: true, update: { product_id: VAULT_100GB_PRODUCT_ID, proration_behavior: "next_period" } },
        { existing: VAULT_100GB_PRODUCT_ID, selection: "vault_100gb", ending: true, update: null },
        { existing: VAULT_500GB_PRODUCT_ID, selection: "vault_500gb", pending: true, update: null },
        { existing: VAULT_500GB_PRODUCT_ID, selection: "vault_500gb", ending: true, pending: true, update: null },
    ])("requires a subscription change to select $selection for an existing Vault (ending: $ending)", async ({ existing, selection, ending = false, pending = false, update }) => {
        const account = await db.account.create({ data: {
            id: randomUUID(), publicKey: `pk-${randomUUID()}`,
        }, select: { id: true } });
        const env = {
            ...VAULT_BILLING_ENV,
            HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
                v: 1, endpoint: "https://s3.us-east-005.backblazeb2.com", region: "us-east-005",
                bucket: "test-vault", bucketId: "test-bucket", applicationKeyId: "test-key-id", applicationKey: "test-key",
            }),
        };
        let pendingUpdate = pending ? { product_id: VAULT_100GB_PRODUCT_ID } : null;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/v1/subscriptions/") return Response.json({
                items: [{ id: "sub_existing_vault", status: "active", product_id: existing, cancel_at_period_end: ending,
                    recurring_interval: "month", metadata: { reference_id: account.id },
                    pending_update: pendingUpdate }],
                pagination: { total_count: 1, max_page: 1 },
            });
            if (url.pathname === "/v1/subscriptions/sub_existing_vault" && init?.method === "PATCH") {
                if (JSON.parse(String(init.body)).pending_update === null) pendingUpdate = null;
                return Response.json({});
            }
            if (url.pathname === "/v1/checkouts/" && init?.method === "POST") return Response.json({ url: CHECKOUT_URL });
            return new Response("{}", { status: 404 });
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        try {
            const returnUrl = "https://app.happier.dev/settings/plan";
            const checkout = await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers: { "x-test-user-id": account.id },
                payload: { product: `backup_vault:${selection}`, returnUrl },
            });
            expect.soft(checkout.statusCode, checkout.body).toBe(409);
            expect.soft(checkout.json()).toEqual({ error: "polar_subscription_active" });
            expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")).toEqual([]);
            const change = (yes: object) => app.inject({
                method: "POST", url: "/v1/billing/plan-switch", headers: { "x-test-user-id": account.id },
                payload: { offerId: `backup_vault:${selection}`, ...yes },
            });
            const providerWrites = () => fetchImpl.mock.calls
                .filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")
                .map(([, init]) => JSON.parse(String(init?.body)));
            const replaced = await change({ intervalChange: "keep", vaultSubscriptionId: "sub_replaced_vault" });
            expect.soft(replaced.statusCode, replaced.body).toBe(409);
            expect.soft(replaced.json()).toEqual({ error: "plan_changed" });
            expect(providerWrites()).toEqual([]);
            const reviewed = await change({ intervalChange: "reviewed" });
            expect(reviewed.statusCode, reviewed.body).toBe(404);

            const heldSelection = existing === VAULT_100GB_PRODUCT_ID ? "vault_100gb" : "vault_500gb";
            const kept = await change({
                intervalChange: "keep", vaultSubscriptionId: "sub_existing_vault",
                ...(ending && { renewalShown: true }),
            });
            const keepError = ending ? "plan_ending" : selection !== heldSelection ? "plan_changed" : undefined;
            expect.soft(kept.statusCode, kept.body).toBe(keepError ? 409 : 200);
            expect.soft(kept.json()).toEqual(keepError ? { error: keepError } : { status: pending ? "changed" : "unchanged" });
            expect.soft(providerWrites()).toEqual(!keepError && pending ? [{ pending_update: null }] : []);
            fetchImpl.mockClear();

            if (ending) {
                for (const yes of [{}, { renewalShown: false }]) {
                    const refused = await change(yes);
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toEqual({ error: "plan_ending" });
                }
                expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")).toEqual([]);
            }
            const response = await change(ending ? { renewalShown: true } : {});
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({
                status: update || ending ? "changed" : "unchanged",
                ...(update?.proration_behavior === "next_period" ? { vaultChange: "scheduled" }
                    : ending && !update ? { vaultChange: "resumed" } : {}),
            });
            const writes = fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST" || init?.method === "PATCH");
            expect(writes.map(([input, init]) => ({
                path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)),
            }))).toEqual([
                ...(pending && ending ? [{ path: "/v1/subscriptions/sub_existing_vault", body: { pending_update: null } }] : []),
                ...(ending ? [{ path: "/v1/subscriptions/sub_existing_vault", body: { cancel_at_period_end: false } }] : []),
                ...(update ? [{ path: "/v1/subscriptions/sub_existing_vault", body: update }] : []),
            ]);
        } finally {
            await app.close();
        }
    });

    it("reports an ended Vault only for the subscription bought by the returning checkout", async () => {
        const account = await db.account.create({ data: {
            id: randomUUID(), publicKey: `pk-${randomUUID()}`,
        }, select: { id: true } });
        const checkoutId = randomUUID();
        const customer = { external_id: account.id };
        const customerId = "cus_returning_vault";
        const subscriptionId = "sub_bought_by_checkout";
        const metadata = { reference_id: account.id };
        const order = {
            id: "ord_returning_vault", checkout_id: checkoutId, subscription_id: subscriptionId, product_id: VAULT_100GB_PRODUCT_ID,
            status: "paid", paid: true, created_at: "2025-12-15T00:00:00Z", net_amount: 500, currency: "usd",
            customer_id: customerId, customer, metadata,
        };
        const ended = {
            id: "sub_from_another_checkout", status: "canceled", ended_at: "2026-01-15T00:00:00Z",
            product_id: VAULT_100GB_PRODUCT_ID, recurring_interval: "month", customer_id: customerId, customer, metadata,
        };
        const subscriptions = [ended];
        const fetchImpl = vi.fn<typeof fetch>(async input => {
            const { pathname } = new URL(String(input));
            if (pathname === `/v1/checkouts/${checkoutId}`) return Response.json({
                status: "succeeded", external_customer_id: account.id, customer_id: customerId, product_id: VAULT_100GB_PRODUCT_ID,
            });
            const items = pathname === "/v1/orders/" ? [order] : pathname === "/v1/subscriptions/" ? subscriptions : undefined;
            if (items) return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
            throw new Error(`Unexpected Polar operation ${pathname}`);
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env: VAULT_BILLING_ENV, fetchImpl });
        const refresh = () => app.inject({
            method: "POST", url: "/v1/billing/refresh", headers: { "x-test-user-id": account.id }, payload: { checkoutId },
        });
        try {
            const fresh = await refresh();
            expect(fresh.statusCode, fresh.body).toBe(200);
            expect(fresh.json()).toEqual({ ok: true, checkoutReceipt: { status: "settled" } });

            subscriptions.push({ ...ended, id: subscriptionId });
            const expired = await refresh();
            expect(expired.statusCode, expired.body).toBe(200);
            expect(expired.json()).toEqual({ ok: true, checkoutReceipt: { status: "settled" }, backupVaultCheckoutEnded: true });
        } finally {
            await app.close();
        }
    });

    it("admits web checkout without a mailbox and reconciles monthly Backup Vault entitlement independently of Artifact storage", async () => {
        const checkoutId = randomUUID();
        let providerCheckout: Record<string, unknown> = {};
        const subscriptions: Array<Record<string, unknown>> = [];
        let failOrderRead = false;
        let loseChangeReply = false;
        let failResume = false;
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            const changed = init?.method === "PATCH" ? subscriptions.find(item => url.pathname === `/v1/subscriptions/${item.id}`) : undefined;
            if (changed) {
                const change = JSON.parse(String(init?.body));
                if (failResume && change.cancel_at_period_end === false) {
                    failResume = false;
                    return new Response("{}", { status: 503 });
                }
                if (change.product_id) {
                    if (change.proration_behavior === "next_period") {
                        changed.pending_update = { product_id: change.product_id };
                    } else {
                        changed.product_id = change.product_id;
                        changed.pending_update = null;
                    }
                }
                if (change.pending_update === null) changed.pending_update = null;
                if (typeof change.cancel_at_period_end === "boolean") changed.cancel_at_period_end = change.cancel_at_period_end;
                if (loseChangeReply) {
                    loseChangeReply = false;
                    throw new DOMException("Test response timed out", "TimeoutError");
                }
                return Response.json({});
            }
            if (url.pathname === "/v1/orders/" && failOrderRead) return new Response("{}", { status: 503 });
            if (url.pathname === "/v1/checkouts/" && init?.method === "POST") {
                return Response.json({ url: CHECKOUT_URL });
            }
            if (url.pathname === `/v1/checkouts/${checkoutId}`) return Response.json(providerCheckout);
            if (url.pathname === "/v1/subscriptions/") {
                const ref = url.searchParams.get("metadata[reference_id]");
                const items = subscriptions.filter(item => (item.metadata as { reference_id?: string } | undefined)?.reference_id === ref);
                return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            if (url.pathname === "/v1/orders/") {
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            return new Response("{}", { status: 404 });
        });

        const env = {
            ...VAULT_BILLING_ENV,
            HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({ v: 1, tiers: [
                { ...VAULT_TIERS[0], amountMinor: 600 }, VAULT_TIERS[1],
            ] }),
            HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: String(BASE_STORAGE_BYTES),
            HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
                v: 1, endpoint: "https://s3.us-east-005.backblazeb2.com", region: "us-east-005",
                bucket: "test-vault", bucketId: "test-bucket", applicationKeyId: "test-key-id", applicationKey: "test-key",
            }),
        };
        Object.assign(process.env, env);
        const vaultConfig = readBackupVaultConfig(env);
        if (!vaultConfig.ok || !vaultConfig.config) throw new Error("expected valid vault config");

        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        registerAccountPlanRoute(app);
        registerPublicPlansRoute(app);
        try {
            const account = await db.account.create({ data: { id: '91af2c4a-0fda-4a80-b770-1d42289634c0', publicKey: `pk-${randomUUID()}` }, select: { id: true } });
            const headers = { "x-test-user-id": account.id };
            const webReturnUrl = "https://app.happier.dev/settings/plan";
            const offers = await app.inject({ method: "GET", url: "/v1/account/plan", headers });
            expect(offers.statusCode, offers.body).toBe(200);
            expect(AccountPlanResponseV1Schema.parse(offers.json())).not.toHaveProperty("backupVaultSubscription");
            expect(offers.json().offers.backupVault).toEqual([
                { offerId: "backup_vault:vault_100gb", storageBytes: 100 * GB, amountMinor: 600, currency: "usd", region: "us-east-005" },
                { offerId: "backup_vault:vault_500gb", storageBytes: 500 * GB, amountMinor: 1500, currency: "usd", region: "us-east-005" },
            ]);
            const publicPlans = await app.inject({ method: "GET", url: "/v1/plans" });
            expect(publicPlans.statusCode, publicPlans.body).toBe(200);
            expect(publicPlans.json().addOns.backupVault).toEqual([
                { storageGb: 100, amountMinor: 600, interval: "month", currency: "usd" },
                { storageGb: 500, amountMinor: 1500, interval: "month", currency: "usd" },
            ]);

            // 1. Web-only checkout compliance (Apple 3.1.1) + SKU validation
            const nativeRefusal = await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "backup_vault:vault_100gb", returnUrl: "happier://settings/plan" },
            });
            expect(nativeRefusal.statusCode).toBe(400);
            expect(nativeRefusal.json()).toEqual({ error: "web_checkout_required" });

            expect((await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "backup_vault:vault_100gb", amountCents: 500, returnUrl: webReturnUrl },
            })).statusCode).toBe(400);
            expect((await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "backup_vault:vault_999gb", returnUrl: webReturnUrl },
            })).statusCode).toBe(404);

            const checkout = await app.inject({
                method: "POST", url: "/v1/billing/checkout", headers,
                payload: { product: "backup_vault:vault_100gb", returnUrl: webReturnUrl },
            });
            expect(checkout.statusCode, checkout.body).toBe(200);
            expect(checkout.json()).toEqual({ url: CHECKOUT_URL });
            expect(JSON.parse(String(fetchImpl.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body))).toEqual({
                products: [VAULT_100GB_PRODUCT_ID],
                external_customer_id: account.id,
                metadata: { reference_id: account.id },
                success_url: `${webReturnUrl}?vaultCheckoutId={CHECKOUT_ID}`,
            });

            const readCheckout = (userId = account.id) => app.inject({
                method: 'GET', url: `/v1/billing/backup-vault/checkout/${checkoutId}`, headers: { 'x-test-user-id': userId },
            });
            providerCheckout = {
                status: 'succeeded', product_id: VAULT_100GB_PRODUCT_ID,
                external_customer_id: account.id, customer_email: 'Vault.Buyer@example.test',
            };
            const receipt = await readCheckout();
            expect(receipt.statusCode, receipt.body).toBe(200);
            expect(receipt.headers['cache-control']).toBe('no-store');
            expect(receipt.json()).toEqual({ email: 'Vault.Buyer@example.test' });
            expect(await db.accountEmail.count({ where: { accountId: account.id } })).toBe(0);

            const other = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
            expect((await readCheckout(other.id)).statusCode).toBe(404);
            providerCheckout.status = 'confirmed';
            expect((await readCheckout()).statusCode).toBe(404);
            providerCheckout.status = 'succeeded';
            providerCheckout.product_id = randomUUID();
            expect((await readCheckout()).statusCode).toBe(404);
            providerCheckout.product_id = VAULT_100GB_PRODUCT_ID;
            await db.accountEmail.create({ data: { accountId: account.id,
                address: 'known@example.test', normalizedEmail: 'known@example.test' } });
            expect((await readCheckout()).statusCode).toBe(404);

            const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({
                method: "GET", url: "/v1/account/plan", headers,
            })).json());
            const readVault = () => inTx(tx => readAccountBackupVaultInTx(tx, account.id, vaultConfig.config));
            const deliverWebhook = async () => {
                const payload = JSON.stringify({ type: "subscription.updated", data: { metadata: { reference_id: account.id } } });
                return await app.inject({ method: "POST", url: "/v1/billing/polar", payload, headers: signedWebhookHeaders(payload) });
            };

            // 2. Yearly and missing-interval Backup Vault subscriptions must NOT grant entitlement
            subscriptions.push(
                { id: "sub_vault_yearly", status: "active", product_id: VAULT_100GB_PRODUCT_ID, recurring_interval: "year", metadata: { reference_id: account.id } },
                { id: "sub_vault_missing", status: "active", product_id: VAULT_100GB_PRODUCT_ID, metadata: { reference_id: account.id } },
            );
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await readVault()).toBeNull();
            subscriptions.length = 0;

            // 3. Active monthly 100 GB Backup Vault grants dedicated vault entitlement WITHOUT inflating Artifact storage quota
            const vault100 = {
                id: "sub_vault_100", status: "active", product_id: VAULT_100GB_PRODUCT_ID,
                recurring_interval: "month", metadata: { reference_id: account.id },
            };
            Object.assign(vault100, { cancel_at_period_end: true, current_period_end: "2027-01-15T00:00:00Z" });
            subscriptions.push(vault100);
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await readVault()).toEqual({
                productId: VAULT_100GB_PRODUCT_ID, subscriptionId: 'sub_vault_100', tierId: "vault_100gb", storageBytes: 100 * GB,
                renews: false, endsAt: Date.parse("2027-01-15T00:00:00Z"),
            });
            expect(await readPlan()).toMatchObject({
                backupVaultSubscription: { storageBytes: 100 * GB, renews: false, endsAt: Date.parse("2027-01-15T00:00:00Z") },
                limits: { artifactStorageBytes: BASE_STORAGE_BYTES },
            });
            const keepVault = (shown: Awaited<ReturnType<typeof readPlan>>) => {
                const subscriptionId = shown.backupVaultSubscription?.subscriptionId;
                return app.inject({
                    method: "POST", url: "/v1/billing/plan-switch", headers,
                    payload: { offerId: "backup_vault:vault_100gb", renewalShown: true,
                        ...(typeof subscriptionId === "string" ? { vaultSubscriptionId: subscriptionId } : {}) },
                });
            };
            const shown = await readPlan();
            const replacement = { ...vault100, id: "sub_vault_replacement" };
            subscriptions[0] = replacement;
            const providerWrites = () => fetchImpl.mock.calls
                .filter(([, init]) => init?.method === "PATCH" || init?.method === "POST")
                .map(([input]) => new URL(String(input)).pathname);
            const before = providerWrites();
            const callStart = fetchImpl.mock.calls.length;
            const stale = await keepVault(shown);
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: "plan_changed" });
            expect(providerWrites()).toEqual(before);
            expect(fetchImpl.mock.calls.slice(callStart).map(([input]) => new URL(String(input)).pathname).sort())
                .toEqual(["/v1/orders/", "/v1/subscriptions/", "/v1/subscriptions/"]);

            expect((await readPlan()).backupVaultSubscription).toMatchObject({ subscriptionId: replacement.id, renews: false });
            subscriptions[0] = vault100;
            expect((await deliverWebhook()).statusCode).toBe(200);
            const current = await keepVault(await readPlan());
            expect(current.statusCode, current.body).toBe(200);
            expect(current.json()).toEqual({ status: "changed", vaultChange: "resumed" });
            expect(providerWrites().slice(before.length)).toEqual([`/v1/subscriptions/${vault100.id}`]);
            Object.assign(vault100, { cancel_at_period_end: true });
            expect((await deliverWebhook()).statusCode).toBe(200);

            const ending = await readPlan();
            expect(ending.backupVaultSubscription).toMatchObject({ storageBytes: 100 * GB, renews: false });
            const beforeRenewal = fetchImpl.mock.calls.length;
            loseChangeReply = true;
            const unconfirmedRenewal = await keepVault(ending);
            expect(unconfirmedRenewal.statusCode, unconfirmedRenewal.body).toBe(503);
            expect.soft(unconfirmedRenewal.json()).toEqual({ error: "plan_change_unconfirmed" });
            expect.soft((await readPlan()).backupVaultSubscription).toMatchObject({ storageBytes: 100 * GB, renews: true });
            const repeatedRenewal = await keepVault(ending);
            expect(repeatedRenewal.statusCode, repeatedRenewal.body).toBe(200);
            expect(repeatedRenewal.json()).toEqual({ status: "unchanged" });
            expect(fetchImpl.mock.calls.slice(beforeRenewal)
                .filter(([, init]) => init?.method === "PATCH")
                .map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ cancel_at_period_end: false }]);
            Object.assign(vault100, { cancel_at_period_end: true });
            expect((await deliverWebhook()).statusCode).toBe(200);

            const artifactOverBase = await inTx(tx => checkArtifactStorageBudgetInTx(tx, {
                accountId: account.id, nextKind: "backup.snapshot", freshCreate: true, nextHeaderBytes: 0, nextBodyBytes: 10 * GB,
            }));
            expect(artifactOverBase).not.toBeNull();

            // A provider-side product replacement can arrive before this Home knows its new ID.
            vault100.product_id = "33333333-3333-4333-8333-333333333301";
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await readVault()).toEqual({
                productId: VAULT_100GB_PRODUCT_ID, subscriptionId: 'sub_vault_100', tierId: "vault_100gb", storageBytes: 100 * GB,
                renews: false, endsAt: Date.parse("2027-01-15T00:00:00Z"),
            });
            vault100.product_id = VAULT_100GB_PRODUCT_ID;
            expect((await deliverWebhook()).statusCode).toBe(200);

            const legacyGrant = {
                productId: VAULT_100GB_PRODUCT_ID, tierId: "vault_100gb", storageBytes: 100 * GB,
            } as const;
            await inTx(tx => writeVerifiedAccountBackupVaultInTx(tx, account.id, legacyGrant));
            const replacementProductId = "33333333-3333-4333-8333-333333333301";
            vault100.product_id = replacementProductId;
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await readVault()).toEqual(legacyGrant);
            vault100.product_id = VAULT_100GB_PRODUCT_ID;
            expect((await deliverWebhook()).statusCode).toBe(200);

            // A catalog price/product change cannot revoke a previously verified, still-live Vault.
            const originalVaultConfig = env.HAPPIER_BACKUP_VAULT__CONFIG;
            env.HAPPIER_BACKUP_VAULT__CONFIG = JSON.stringify({
                v: 1,
                tiers: [
                    { id: "vault_100gb", storageBytes: 100 * GB,
                        polarProductId: "22222222-2222-4222-8222-222222222201", amountMinor: 600, currency: "usd" },
                    { id: "vault_500gb", storageBytes: 500 * GB,
                        polarProductId: VAULT_500GB_PRODUCT_ID, amountMinor: 1500, currency: "usd" },
                ],
            });
            const changedConfig = readBackupVaultConfig(env);
            if (!changedConfig.ok || !changedConfig.config) throw new Error("expected changed vault config");
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await inTx(tx => readAccountBackupVaultInTx(tx, account.id, changedConfig.config))).toEqual({
                productId: VAULT_100GB_PRODUCT_ID, subscriptionId: 'sub_vault_100', tierId: "vault_100gb", storageBytes: 100 * GB,
                renews: false, endsAt: Date.parse("2027-01-15T00:00:00Z"),
            });
            // A declared legacy product also grants the original tier to a new subscriber.
            env.HAPPIER_BACKUP_VAULT__CONFIG = JSON.stringify({
                v: 1,
                tiers: [
                    { id: "vault_100gb", storageBytes: 100 * GB,
                        polarProductId: "22222222-2222-4222-8222-222222222201",
                        legacyPolarProductIds: [VAULT_100GB_PRODUCT_ID], amountMinor: 600, currency: "usd" },
                    { id: "vault_500gb", storageBytes: 500 * GB,
                        polarProductId: VAULT_500GB_PRODUCT_ID, amountMinor: 1500, currency: "usd" },
                ],
            });
            const legacyConfig = readBackupVaultConfig(env);
            if (!legacyConfig.ok || !legacyConfig.config) throw new Error("expected valid legacy vault config");
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await inTx(tx => readAccountBackupVaultInTx(tx, account.id, legacyConfig.config))).toEqual({
                productId: VAULT_100GB_PRODUCT_ID, subscriptionId: 'sub_vault_100', tierId: "vault_100gb", storageBytes: 100 * GB,
                renews: false, endsAt: Date.parse("2027-01-15T00:00:00Z"),
            });
            env.HAPPIER_BACKUP_VAULT__CONFIG = originalVaultConfig;
            expect((await deliverWebhook()).statusCode).toBe(200);

            // A second plan read sees the same scheduled size without calling Polar.
            const changeVaultSize = async (tier: string, consent: { renewalShown?: true }) => {
                const shown = await readPlan();
                return app.inject({
                    method: "POST", url: "/v1/billing/plan-switch", headers,
                    payload: { offerId: `backup_vault:${tier}`, vaultSubscriptionId: shown.backupVaultSubscription?.subscriptionId, ...consent },
                });
            };
            const confirmedRenewal = { renewalShown: true } as const;
            const changeSize = async (tier: string, answer: object = { status: "changed" },
                consent: { renewalShown?: true } = confirmedRenewal) => {
                const response = await changeVaultSize(tier, consent);
                expect(response.statusCode, response.body).toBe(200);
                expect.soft(response.json()).toEqual(answer);
                return (await readVault())?.tierId;
            };
            const beforeSchedule = fetchImpl.mock.calls.length;
            expect(await changeSize("vault_500gb")).toBe("vault_500gb");
            expect(await changeSize("vault_100gb", { status: "changed", vaultChange: "scheduled" })).toBe("vault_500gb");
            const beforeReopen = fetchImpl.mock.calls.length;
            expect.soft((await readPlan()).backupVaultSubscription).toMatchObject({
                storageBytes: 500 * GB, nextStorageLimitBytes: 100 * GB, endsAt: Date.parse("2027-01-15T00:00:00Z"),
            });
            expect(fetchImpl.mock.calls).toHaveLength(beforeReopen);
            expect(await changeSize("vault_100gb", { status: "unchanged" })).toBe("vault_500gb");
            expect.soft((await readPlan()).backupVaultSubscription).toHaveProperty("nextStorageLimitBytes", 100 * GB);
            expect(await changeSize("vault_500gb", { status: "changed" }, {})).toBe("vault_500gb");
            expect.soft((await readPlan()).backupVaultSubscription).not.toHaveProperty("nextStorageLimitBytes");
            expect.soft(fetchImpl.mock.calls.slice(beforeSchedule)
                .filter(([, init]) => init?.method === "PATCH")
                .map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
                { cancel_at_period_end: false },
                { product_id: VAULT_500GB_PRODUCT_ID, proration_behavior: "invoice" },
                { product_id: VAULT_100GB_PRODUCT_ID, proration_behavior: "next_period" },
                { pending_update: null },
            ]);

            const beforeRefusal = providerWrites();
            Object.assign(vault100, { cancel_at_period_end: true });
            const refused = await changeVaultSize("vault_500gb", {});
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: "plan_ending" });
            expect(providerWrites()).toEqual(beforeRefusal);
            expect((await readPlan()).backupVaultSubscription).toMatchObject({ renews: false });

            const resumed = { status: "changed", vaultChange: "resumed" };
            const pendingSize = { product_id: VAULT_100GB_PRODUCT_ID };
            const subscriptionPatchesSince = (start: number) => fetchImpl.mock.calls.slice(start)
                .filter(([input, init]) => new URL(String(input)).pathname === `/v1/subscriptions/${vault100.id}` && init?.method === "PATCH")
                .map(([, init]) => JSON.parse(String(init?.body)));
            Object.assign(vault100, { cancel_at_period_end: true, pending_update: pendingSize });
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect((await readPlan()).backupVaultSubscription).toMatchObject({
                storageBytes: 500 * GB, renews: false, nextStorageLimitBytes: 100 * GB,
            });
            const beforeSameSize = fetchImpl.mock.calls.length;
            const withoutRenewalConsent = await changeVaultSize("vault_100gb", {});
            expect.soft(withoutRenewalConsent.statusCode, withoutRenewalConsent.body).toBe(409);
            expect.soft(withoutRenewalConsent.json()).toEqual({ error: "plan_ending" });
            expect.soft(subscriptionPatchesSince(beforeSameSize)).toEqual([]);
            expect(await changeSize("vault_100gb", resumed)).toBe("vault_500gb");
            expect.soft((await readPlan()).backupVaultSubscription).toMatchObject({
                storageBytes: 500 * GB, renews: true, nextStorageLimitBytes: 100 * GB,
            });
            expect(await changeSize("vault_100gb", { status: "unchanged" }, {})).toBe("vault_500gb");
            expect.soft(subscriptionPatchesSince(beforeSameSize)).toEqual([{ cancel_at_period_end: false }]);

            Object.assign(vault100, { cancel_at_period_end: true, pending_update: pendingSize });
            const beforeResume = fetchImpl.mock.calls.length;
            expect(await changeSize("vault_500gb", resumed)).toBe("vault_500gb");
            expect.soft(subscriptionPatchesSince(beforeResume)).toEqual([{ pending_update: null }, { cancel_at_period_end: false }]);
            expect.soft((await readPlan()).backupVaultSubscription).toMatchObject({ storageBytes: 500 * GB, renews: true });
            expect((await readPlan()).backupVaultSubscription).not.toHaveProperty("nextStorageLimitBytes");

            Object.assign(vault100, { cancel_at_period_end: true, pending_update: pendingSize });
            const beforeRetry = fetchImpl.mock.calls.length;
            failResume = true;
            const interrupted = await changeVaultSize("vault_500gb", confirmedRenewal);
            expect(interrupted.statusCode, interrupted.body).toBe(503);
            expect(interrupted.json()).toEqual({ error: "plan_change_unconfirmed" });
            expect((await readPlan()).backupVaultSubscription).toMatchObject({ storageBytes: 500 * GB, renews: false });
            expect(await changeSize("vault_500gb", resumed)).toBe("vault_500gb");
            expect(subscriptionPatchesSince(beforeRetry)).toEqual([
                { pending_update: null }, { cancel_at_period_end: false }, { cancel_at_period_end: false },
            ]);
            expect((await readPlan()).backupVaultSubscription).toMatchObject({ storageBytes: 500 * GB, renews: true });

            expect(await changeSize("vault_100gb", { status: "changed", vaultChange: "scheduled" })).toBe("vault_500gb");
            Object.assign(vault100, { product_id: replacementProductId, pending_update: null });
            expect((await deliverWebhook()).statusCode).toBe(200);
            const unmapped = (await readPlan()).backupVaultSubscription;
            expect(unmapped).toHaveProperty("storageBytes", 500 * GB);
            expect(unmapped).not.toHaveProperty("nextStorageLimitBytes");
            vault100.product_id = VAULT_500GB_PRODUCT_ID;
            expect(await changeSize("vault_100gb", { status: "changed", vaultChange: "scheduled" })).toBe("vault_500gb");
            expect((await readPlan()).backupVaultSubscription).toHaveProperty("nextStorageLimitBytes", 100 * GB);
            Object.assign(vault100, { product_id: VAULT_100GB_PRODUCT_ID, pending_update: null });
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect((await readPlan()).backupVaultSubscription).not.toHaveProperty("nextStorageLimitBytes");
            // A scheduled provider upgrade can be brought forward with a single invoice.
            Object.assign(vault100, { pending_update: { product_id: VAULT_500GB_PRODUCT_ID } });
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect.soft((await readPlan()).backupVaultSubscription).toHaveProperty("nextStorageLimitBytes", 500 * GB);
            const shownVault = (await readPlan()).backupVaultSubscription;
            expect(shownVault).toMatchObject({ storageBytes: 100 * GB, subscriptionId: vault100.id });
            const upgrade = () => app.inject({
                method: "POST", url: "/v1/billing/plan-switch", headers,
                payload: { offerId: "backup_vault:vault_500gb", vaultSubscriptionId: shownVault?.subscriptionId, renewalShown: true },
            });
            const beforeUpgrade = fetchImpl.mock.calls.length;
            loseChangeReply = true;
            const unconfirmed = await upgrade();
            expect(unconfirmed.statusCode, unconfirmed.body).toBe(503);
            expect(unconfirmed.json()).toEqual({ error: "plan_change_unconfirmed" });
            expect.soft((await readPlan()).backupVaultSubscription).toMatchObject({ storageBytes: 500 * GB, renews: true });
            expect((await readPlan()).backupVaultSubscription).not.toHaveProperty("nextStorageLimitBytes");
            const repeated = await upgrade();
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(repeated.json()).toEqual({ status: "unchanged" });
            const upgradeWrites = fetchImpl.mock.calls.slice(beforeUpgrade)
                .filter(([, init]) => init?.method === "PATCH")
                .map(([, init]) => JSON.parse(String(init?.body)));
            expect(upgradeWrites).toEqual([{ product_id: VAULT_500GB_PRODUCT_ID, proration_behavior: "invoice" }]);

            vault100.product_id = VAULT_100GB_PRODUCT_ID;
            expect((await deliverWebhook()).statusCode).toBe(200);
            // Polar made the change; a failed read afterwards is settled later and never reported as a failed purchase.
            failOrderRead = true;
            expect(await changeSize("vault_500gb")).toBe("vault_100gb");
            failOrderRead = false;
            vault100.product_id = VAULT_100GB_PRODUCT_ID;

            // 4. Upgrading to 500 GB (even while 100 GB is still live) picks the highest tier (500 GB)
            const vault500 = {
                id: "sub_vault_500", status: "active", product_id: VAULT_500GB_PRODUCT_ID,
                recurring_interval: "month", metadata: { reference_id: account.id },
            };
            subscriptions.push(vault500);
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await readVault()).toEqual({
                productId: VAULT_500GB_PRODUCT_ID, subscriptionId: 'sub_vault_500', tierId: "vault_500gb", storageBytes: 500 * GB,
                renews: true, endsAt: null,
            });
            expect((await readPlan()).limits.artifactStorageBytes).toBe(BASE_STORAGE_BYTES);

            // 5. Canceling Backup Vault clears dedicated vault entitlement and its scheduled change.
            Object.assign(vault500, { pending_update: { product_id: VAULT_100GB_PRODUCT_ID } });
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect.soft((await readPlan()).backupVaultSubscription).toHaveProperty("nextStorageLimitBytes", 100 * GB);
            vault100.status = "canceled";
            vault500.status = "canceled";
            subscriptions.push({ id: "sub_unrelated_unknown", status: "active",
                product_id: "55555555-5555-4555-8555-555555555501", recurring_interval: "month",
                metadata: { reference_id: account.id } });
            subscriptions.push({ id: "sub_plan_pro", status: "active",
                product_id: "44444444-4444-4444-8444-444444444401", recurring_interval: "month",
                metadata: { reference_id: account.id }, product: { metadata: { happier_kind: "pro" } } });
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect(await readVault()).toBeNull();
            expect((await readPlan()).backupVaultSubscription).toBeUndefined();
        } finally {
            await app.close();
        }
    });
});
