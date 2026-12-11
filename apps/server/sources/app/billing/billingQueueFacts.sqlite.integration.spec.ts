import { randomUUID } from "node:crypto";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import type { PolarClient } from "./polarClient";
import type { RevenueCatClient } from "./revenueCatClient";
import { reconcileBillingForRef } from "./reconcileBilling";
import { readBillingQueueFactsInTx, readBillingQueueIssueFactsInTx } from "./billingQueueFacts";

describe("Billing queue facts", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-billing-queue-" }); }, 120_000);
    beforeEach(() => { harness.resetEnv(); });
    afterAll(async () => { await harness?.close(); });

    it("reports only verified provider health and leaves missing facts in recovery", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const verified = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const missing = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const knownPayer = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: "lite", planSource: "polar" }, select: { id: true } });
        const grantOverlay = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: "pro", planSource: "manual" }, select: { id: true } });
        const polar: PolarClient = {
            listSubscriptionsForRef: async () => ["one", "two"].map(id => ({
                id, status: id === "one" ? "past_due" : "active", recurring_interval: "month",
                current_period_end: new Date(now.getTime() + 15 * 86_400_000).toISOString(),
                cancel_at_period_end: id === "two", product: { metadata: { happier_kind: "pro" } },
            })),
            listOrdersForRef: async () => [],
        };
        await reconcileBillingForRef(verified.id, { env, polar, now: () => now });
        await db.simpleCache.create({ data: { key: `backup-vault.lapsed-at.v1:${verified.id}`, value: now.toISOString() } });
        await db.simpleCache.create({ data: { key: `billing.provider-plan-candidates.v1:${missing.id}`,
            value: JSON.stringify({ v: 1, verified: true, candidates: [] }) } });
        await db.simpleCache.create({ data: { key: `billing.provider-plan-candidates.v1:${grantOverlay.id}`,
            value: JSON.stringify({ v: 1, verified: false, candidates: [{ planId: "lite", source: "polar",
                endsAtMs: null, renews: true, voiceBillingBlocked: false }] }) } });
        const rows = await inTx(tx => readBillingQueueFactsInTx(tx, { accountIds: [verified.id, missing.id, knownPayer.id, grantOverlay.id] }));
        expect(rows.find(row => row.accountId === verified.id)?.provider).toMatchObject({
            state: "verified", polar: { lastVerifiedAt: now.toISOString(), livePlanSubscriptionCount: 2,
                pastDue: true, cancelling: true },
        });
        expect(rows.find(row => row.accountId === missing.id)?.provider).toEqual({
            state: "unobserved", polar: null, revenueCat: null,
        });
        expect(rows.find(row => row.accountId === knownPayer.id)?.provider).toEqual({
            state: "recovery_needed", polar: null, revenueCat: null,
        });
        expect(rows.find(row => row.accountId === grantOverlay.id)?.provider).toEqual({
            state: "recovery_needed", polar: null, revenueCat: null,
        });
        expect(rows.find(row => row.accountId === verified.id)?.vault).toEqual({
            state: "lapsed", lapsedAt: now.toISOString(),
        });
        expect(rows.find(row => row.accountId === missing.id)?.vault).toEqual({ state: "none", lapsedAt: null });
    });

    it("keeps unavailable store charge signals unknown while reporting observed cancellation", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const expires = new Date(now.getTime() + 15 * 86_400_000).toISOString();
        const storeProductId = "plus.monthly";
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify({
            ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => plan.id === "plus"
                ? { ...plan, prices: plan.prices.map(price => ({ ...price, storeProductId })) }
                : plan),
        }) };
        const account = await db.account.create({ data: { id: randomUUID(), publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const revenueCat: RevenueCatClient = { readSubscriber: async () => ({
            entitlements: { plus: { product_identifier: storeProductId } },
            subscriptions: { [storeProductId]: {
                purchase_date: now.toISOString(), store: "app_store", is_sandbox: false, refunded_at: null,
                expires_date: expires, grace_period_expires_date: null, unsubscribe_detected_at: now.toISOString(),
            } },
            non_subscriptions: {},
        }) };
        await reconcileBillingForRef(account.id, { env, revenueCat, now: () => now });
        const [row] = await inTx(tx => readBillingQueueFactsInTx(tx, { accountIds: [account.id] }));
        expect(row?.provider).toMatchObject({ state: "verified", polar: null, revenueCat: {
            lastVerifiedAt: now.toISOString(), statuses: null, livePlanSubscriptionCount: null,
            pastDue: null, cancelling: true, cancelAt: expires,
        } });
        expect(row?.issueReasons).not.toContain("duplicate_subscriptions");

        const polar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "sub_polar_lite", status: "active", recurring_interval: "month",
                current_period_end: expires, product: { metadata: { happier_kind: "lite" } },
            }],
            listOrdersForRef: async () => [],
        };
        await reconcileBillingForRef(account.id, { env, polar, revenueCat, now: () => now });
        const [doubleBilled] = await inReadSnapshot(tx => readBillingQueueFactsInTx(tx, { accountIds: [account.id] }));
        expect(doubleBilled?.issueReasons).toContain("duplicate_subscriptions");
    });

    it("pages readBillingQueueIssueFactsInTx with bounded reads and chunks readBillingQueueFactsInTx above 1,000 IDs", async () => {
        const now = new Date("2026-12-08T12:00:00Z");
        const prefix = `bq-scale-${randomUUID().slice(0, 8)}`;
        const accountIds: string[] = [];
        const accountsData = Array.from({ length: 1050 }, (_, i) => {
            const id = `${prefix}-${String(i).padStart(4, "0")}`;
            accountIds.push(id);
            return { id, publicKey: `pk-${id}`, plan: "pro", planSource: "polar" };
        });
        for (let i = 0; i < accountsData.length; i += 200) {
            await db.account.createMany({ data: accountsData.slice(i, i + 200) });
        }
        await db.simpleCache.createMany({
            data: accountIds.slice(0, 10).map((id) => ({
                key: `billing.provider-plan-candidates.v1:${id}`,
                value: JSON.stringify({
                    v: 1,
                    verified: true,
                    candidates: [{ planId: "pro", source: "polar", endsAtMs: null, renews: true, voiceBillingBlocked: false }],
                    queue: {
                        polar: {
                            lastVerifiedAt: now.toISOString(),
                            statuses: ["active"],
                            livePlanSubscriptionCount: 1,
                            pastDue: false,
                            cancelling: false,
                            cancelAt: null,
                        },
                        revenueCat: null,
                    },
                }),
            })),
        });

        const observeRaw = (tx: Tx) => {
            let queryCount = 0;
            let rawRows = 0;
            const proxy = new Proxy(tx, {
                get(target, prop, receiver) {
                    const value: unknown = Reflect.get(target, prop, receiver);
                    if (prop === "$queryRaw") {
                        return async (...args: unknown[]) => {
                            queryCount += 1;
                            const res: unknown = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
                            if (Array.isArray(res)) rawRows += res.length;
                            return res;
                        };
                    }
                    return typeof value === "function" ? value.bind(target) : value;
                },
            });
            return { tx: proxy, get queryCount() { return queryCount; }, get rawRows() { return rawRows; } };
        };

        const issuesRead = await inReadSnapshot(async (tx) => {
            const obs = observeRaw(tx);
            const ids = await readBillingQueueIssueFactsInTx(obs.tx, { afterAccountId: `${prefix}-`, take: 20 });
            return { ids: ids.map(row => row.accountId), queryCount: obs.queryCount, rawRows: obs.rawRows };
        });
        expect(issuesRead.ids).toEqual(accountIds.slice(10, 30));
        expect(issuesRead.queryCount).toBe(1);
        expect(issuesRead.rawRows).toBeLessThanOrEqual(80);

        const nextPage = await inReadSnapshot((tx) => readBillingQueueIssueFactsInTx(tx, {
            afterAccountId: issuesRead.ids.at(-1),
            take: 20,
        }));
        expect(nextPage.map(row => row.accountId)).toEqual(accountIds.slice(30, 50));
        expect(await inReadSnapshot((tx) => readBillingQueueIssueFactsInTx(tx, { take: 0 }))).toEqual([]);

        const factsRead = await inReadSnapshot(async (tx) => {
            const obs = observeRaw(tx);
            const rows = await readBillingQueueFactsInTx(obs.tx, { accountIds });
            return { rows, queryCount: obs.queryCount };
        });
        expect(factsRead.rows).toHaveLength(1050);
        expect(factsRead.queryCount).toBe(2);
        expect(factsRead.rows[0]?.accountId).toBe(accountIds[0]);
        expect(factsRead.rows[0]?.provider.state).toBe("verified");
        expect(factsRead.rows[10]?.provider.state).toBe("recovery_needed");
        expect(factsRead.rows[1049]?.accountId).toBe(accountIds[1049]);
    });
});
