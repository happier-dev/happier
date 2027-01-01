import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AccountSupporterResponseV1Schema } from "@happier-dev/protocol";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAccountTokenForTests } from "@/testkit/lightSqliteHarness";

import { billingRoutes } from "./registerBillingRoutes";

const product = "dev.happier.app.plus.monthly";
const auth = "Bearer webhook-test";
const env = {
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 90, supporter: null, teams: null,
        plans: [{
            id: "plus", name: "Plus",
            limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 4, artifactStorageBytes: null },
            prices: [{ interval: "month", amountMinor: 699, currency: "usd", storeProductId: product }],
        }],
    }),
    REVENUECAT_SECRET_KEY: "fixture",
    REVENUECAT_WEBHOOK_AUTH: auth,
};

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-store-supporter-transfer-", initAuth: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it.each([
    { scenario: "both periods paid by the source", settledFebruary: true, destinationPaidMarch: false },
    { scenario: "no settled grant receipt", settledFebruary: false, destinationPaidMarch: false },
    { scenario: "March paid by the destination", settledFebruary: true, destinationPaidMarch: true },
])("settles a restored Supporter number from a middle Store period with $scenario", async ({ settledFebruary, destinationPaidMarch }) => {
    const from = await db.account.create({ data: { publicKey: randomUUID() } });
    const to = await db.account.create({ data: { publicKey: randomUUID() } });
    const periods = [
        new Date("2026-01-15T00:00:00Z"),
        new Date("2026-02-15T00:00:00Z"),
        new Date("2026-03-15T00:00:00Z"),
        new Date("2026-04-15T00:00:00Z"),
    ] as const;
    const transactions = [randomUUID(), randomUUID(), randomUUID()] as const;
    const destinationOriginal = randomUUID();
    const destinationRenewal = randomUUID();
    const subscriber = (month: 0 | 1 | 2, original: Date = periods[0], transactionId = transactions[month]) => ({
        entitlements: { plus: { product_identifier: product } },
        subscriptions: { [product]: {
            purchase_date: periods[month].toISOString(), original_purchase_date: original.toISOString(),
            expires_date: periods[month + 1]!.toISOString(), store: "app_store", is_sandbox: false, store_transaction_id: transactionId,
        } },
        non_subscriptions: {},
    });
    const state = new Map<string, ReturnType<typeof subscriber>>();
    const app = createAuthenticatedTestApp({ authentication: "real" });
    billingRoutes(app, {
        env,
        fetchImpl: async (input) => {
            const url = new URL(String(input));
            expect(url.origin).toBe("https://api.revenuecat.com");
            const value = state.get(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
            return value ? Response.json({ subscriber: value }) : new Response(null, { status: 404 });
        },
    });
    const webhook = async (event: Record<string, unknown>) => {
        const response = await app.inject({
            method: "POST", url: "/v1/billing/revenuecat", headers: { authorization: auth },
            payload: { event: { environment: "PRODUCTION", is_family_share: false, ...event } },
        });
        expect(response.statusCode, response.body).toBe(200);
    };
    const notice = async (type: "INITIAL_PURCHASE" | "RENEWAL" | "CANCELLATION", month: 0 | 1 | 2, accountId = from.id) => {
        const refund = type === "CANCELLATION";
        const transactionId = accountId === from.id ? transactions[month] : destinationRenewal;
        await webhook({
            id: `${transactionId}:${type}`, type, app_user_id: accountId, store: "APP_STORE",
            product_id: product, transaction_id: transactionId,
            original_transaction_id: accountId === from.id ? transactions[0] : destinationOriginal,
            purchased_at_ms: periods[month].getTime(), expiration_at_ms: periods[month + 1]!.getTime(),
            event_timestamp_ms: Date.now(), price_in_purchased_currency: refund ? -6.99 : 6.99,
            currency: "USD", entitlement_ids: ["plus"], ...(refund ? { cancel_reason: "CUSTOMER_SUPPORT" } : {}),
        });
    };
    const accountHeaders = async (accountId: string) => ({
        authorization: `Bearer ${await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user" })}`,
    });
    const supporter = async (headers: Awaited<ReturnType<typeof accountHeaders>>) => {
        const response = await app.inject({ url: "/v1/account/supporter", headers });
        expect(response.statusCode, response.body).toBe(200);
        return AccountSupporterResponseV1Schema.parse(response.json()).record;
    };

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        // The grant can also come from a Store read when the paid notice never arrived.
        vi.setSystemTime(settledFebruary ? periods[0] : periods[1]);
        state.set(from.id, subscriber(settledFebruary ? 0 : 1));
        await notice("INITIAL_PURCHASE", 0);
        const fromHeaders = await accountHeaders(from.id);
        const original = await supporter(fromHeaders);
        expect(original).toMatchObject({
            number: expect.any(Number), kind: "plan", grantedAt: periods[settledFebruary ? 0 : 1].getTime(), revokedAt: null,
        });

        if (settledFebruary) {
            vi.setSystemTime(periods[1]);
            state.set(from.id, subscriber(1));
            await notice("RENEWAL", 1);
        }
        vi.setSystemTime(periods[2]);
        if (!destinationPaidMarch) {
            state.set(from.id, subscriber(2));
            await notice("RENEWAL", 2);
        }
        await notice("CANCELLATION", 0);
        const februaryGrant = { number: original!.number, kind: "plan", grantedAt: periods[1].getTime(), revokedAt: null };
        expect(await supporter(fromHeaders)).toMatchObject(februaryGrant);

        const destinationPeriod = subscriber(2, destinationPaidMarch ? new Date("2026-01-20T00:00:00Z") : periods[0],
            destinationPaidMarch ? destinationRenewal : transactions[2]);
        if (destinationPaidMarch) {
            state.set(to.id, destinationPeriod);
            await notice("RENEWAL", 2, to.id);
        }
        state.delete(from.id);
        state.set(to.id, destinationPeriod);
        const toHeaders = await accountHeaders(to.id);
        const restore = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/billing/refresh", headers: toHeaders, payload: {} });
            expect(response.statusCode, response.body).toBe(200);
        };
        await restore();
        const provisional = await supporter(toHeaders);
        expect(provisional).toMatchObject({ number: expect.any(Number), grantedAt: periods[2].getTime(), revokedAt: null });
        expect(provisional!.number).not.toBe(februaryGrant.number);

        const transfer = { type: "TRANSFER", transferred_from: [from.id], transferred_to: [to.id] };
        await webhook(transfer);
        await webhook(transfer);
        await restore();
        const transferred = settledFebruary && !destinationPaidMarch;
        expect(await supporter(toHeaders)).toMatchObject(transferred ? februaryGrant : provisional!);
        if (transferred) {
            expect(await supporter(fromHeaders)).toBeNull();
            const wall = await app.inject("/v1/supporters/public");
            expect(wall.statusCode, wall.body).toBe(200);
            const { entries } = wall.json<{ entries: Array<{ number: number }> }>();
            expect(entries).toContainEqual(expect.objectContaining({ number: februaryGrant.number }));
            expect(entries).not.toContainEqual(expect.objectContaining({ number: provisional!.number }));
        } else {
            expect(await supporter(fromHeaders)).toMatchObject(februaryGrant);
        }
    } finally {
        vi.useRealTimers();
        await app.close();
    }
});
