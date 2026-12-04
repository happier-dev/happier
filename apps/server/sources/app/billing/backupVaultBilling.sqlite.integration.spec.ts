import { createHmac, randomUUID } from "node:crypto";
import { AccountPlanResponseV1Schema, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { checkArtifactStorageBudgetInTx } from "@/app/artifacts/artifactStorageService";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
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

function signedWebhookHeaders(body: string, id = `msg_${randomUUID()}`) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", WEBHOOK_KEY).update(`${id}.${timestamp}.${body}`).digest("base64");
    return { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` };
}

describe("Backup Vault add-on vertical (checkout, reconciliation, artifact storage enforcement)", () => {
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

    it("enforces web-only checkout, reconciles 100 GB / 500 GB tiers into artifact storage quota, and reverts on cancellation", async () => {
        const subscriptions: Array<Record<string, unknown>> = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/v1/checkouts/" && init?.method === "POST") {
                return Response.json({ url: CHECKOUT_URL });
            }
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
            POLAR_ACCESS_TOKEN: "polar_oat_vault_test",
            POLAR_WEBHOOK_SECRET: WEBHOOK_SECRET,
            HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: String(BASE_STORAGE_BYTES),
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({
                v: 1,
                tiers: [
                    { id: "vault_100gb", storageBytes: 100 * GB, polarProductId: VAULT_100GB_PRODUCT_ID, amountMinor: 500, currency: "usd" },
                    { id: "vault_500gb", storageBytes: 500 * GB, polarProductId: VAULT_500GB_PRODUCT_ID, amountMinor: 1500, currency: "usd" },
                ],
            }),
        };
        Object.assign(process.env, env);

        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        registerAccountPlanRoute(app);
        try {
            const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
            const headers = { "x-test-user-id": account.id };
            const webReturnUrl = "https://app.happier.dev/settings/plan";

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
            expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
                products: [VAULT_100GB_PRODUCT_ID],
                external_customer_id: account.id,
                metadata: { reference_id: account.id },
                success_url: webReturnUrl,
            });

            const readPlan = async () => AccountPlanResponseV1Schema.parse((await app.inject({
                method: "GET", url: "/v1/account/plan", headers,
            })).json());
            const deliverWebhook = async () => {
                const payload = JSON.stringify({ type: "subscription.updated", data: { metadata: { reference_id: account.id } } });
                return await app.inject({ method: "POST", url: "/v1/billing/polar", payload, headers: signedWebhookHeaders(payload) });
            };

            // Baseline: 500 MB free limit; writing 10 GB is rejected
            expect((await readPlan()).limits.artifactStorageBytes).toBe(BASE_STORAGE_BYTES);
            const beforeVault = await inTx(tx => checkArtifactStorageBudgetInTx(tx, {
                accountId: account.id, nextKind: "backup.snapshot", freshCreate: true, nextHeaderBytes: 0, nextBodyBytes: 10 * GB,
            }));
            expect(beforeVault).not.toBeNull();

            // 2. Yearly Backup Vault subscription must be ignored (monthly-only launch rule)
            subscriptions.push({
                id: "sub_vault_yearly", status: "active", product_id: VAULT_100GB_PRODUCT_ID,
                recurring_interval: "year", metadata: { reference_id: account.id },
            });
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect((await readPlan()).limits.artifactStorageBytes).toBe(BASE_STORAGE_BYTES);
            subscriptions.length = 0;

            // 3. Active monthly 100 GB Backup Vault lifts storage quota to base + 100 GB
            const vault100 = {
                id: "sub_vault_100", status: "active", product_id: VAULT_100GB_PRODUCT_ID,
                recurring_interval: "month", metadata: { reference_id: account.id },
            };
            subscriptions.push(vault100);
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect((await readPlan()).limits.artifactStorageBytes).toBe(BASE_STORAGE_BYTES + 100 * GB);
            const with100 = await inTx(tx => checkArtifactStorageBudgetInTx(tx, {
                accountId: account.id, nextKind: "backup.snapshot", freshCreate: true, nextHeaderBytes: 0, nextBodyBytes: 10 * GB,
            }));
            expect(with100).toBeNull();
            const over100 = await inTx(tx => checkArtifactStorageBudgetInTx(tx, {
                accountId: account.id, nextKind: "backup.snapshot", freshCreate: true, nextHeaderBytes: 0, nextBodyBytes: 120 * GB,
            }));
            expect(over100).not.toBeNull();

            // 4. Upgrading to 500 GB (even while 100 GB is still active) picks the highest tier (500 GB)
            const vault500 = {
                id: "sub_vault_500", status: "active", product_id: VAULT_500GB_PRODUCT_ID,
                recurring_interval: "month", metadata: { reference_id: account.id },
            };
            subscriptions.push(vault500);
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect((await readPlan()).limits.artifactStorageBytes).toBe(BASE_STORAGE_BYTES + 500 * GB);

            // 5. Canceling Backup Vault immediately reverts storage quota to base limit
            vault100.status = "canceled";
            vault500.status = "canceled";
            expect((await deliverWebhook()).statusCode).toBe(200);
            expect((await readPlan()).limits.artifactStorageBytes).toBe(BASE_STORAGE_BYTES);
        } finally {
            await app.close();
        }
    });
});
