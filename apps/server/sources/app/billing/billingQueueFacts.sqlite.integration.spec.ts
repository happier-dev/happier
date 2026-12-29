import { randomUUID } from "node:crypto";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { backupVaultLapseKey, backupVaultLapseKeyPrefix } from "@/app/backupVault/lapseWindow";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import type { PolarClient } from "./polarClient";
import { createRevenueCatClient, type RevenueCatClient } from "./revenueCatClient";
import { providerPlanCandidatesKeyPrefix, writeProviderPlanCandidatesInTx } from "./providerPlanCandidates";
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
        const knownPayer = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, plan: "plus", planSource: "polar" }, select: { id: true } });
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
            value: JSON.stringify({ v: 1, verified: false, candidates: [{ planId: "plus", source: "polar",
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
            lastVerifiedAt: now.toISOString(), statuses: null, livePlanSubscriptionCount: 1,
            pastDue: null, cancelling: true, cancelAt: expires,
        } });
        expect(row?.issueReasons).not.toContain("duplicate_subscriptions");

        const readStoreHealth = async (at: Date, grace: string | null) => {
            const lapsing: RevenueCatClient = { readSubscriber: async () => {
                const subscriber = await revenueCat.readSubscriber(account.id);
                const subscription = subscriber!.subscriptions[storeProductId]!;
                return { ...subscriber!, subscriptions: { [storeProductId]: { ...subscription, grace_period_expires_date: grace } } };
            } };
            await reconcileBillingForRef(account.id, { env, revenueCat: lapsing, now: () => at });
            const [current] = await inTx(tx => readBillingQueueFactsInTx(tx, { accountIds: [account.id] }));
            return current?.provider.revenueCat;
        };
        const afterExpiry = new Date(Date.parse(expires) + 86_400_000);
        const graceEnd = new Date(Date.parse(expires) + 3 * 86_400_000).toISOString();
        expect(await readStoreHealth(afterExpiry, graceEnd)).toMatchObject({ cancelling: true, cancelAt: graceEnd });
        expect(await readStoreHealth(afterExpiry, null)).toMatchObject({ cancelling: false, cancelAt: null });

        const polar: PolarClient = {
            listSubscriptionsForRef: async () => [{
                id: "sub_polar_plus", status: "active", recurring_interval: "month",
                current_period_end: expires, product: { metadata: { happier_kind: "plus" } },
            }],
            listOrdersForRef: async () => [],
        };
        await reconcileBillingForRef(account.id, { env, polar, revenueCat, now: () => now });
        const [doubleBilled] = await inReadSnapshot(tx => readBillingQueueFactsInTx(tx, { accountIds: [account.id] }));
        expect(doubleBilled?.issueReasons).toContain("duplicate_subscriptions");
    });

    it("queues both stores when one Plus entitlement points to only one owned subscription", async () => {
        const now = new Date("2026-12-04T20:00:00Z");
        const appleProduct = "plus.monthly";
        const playProduct = "plus:monthly";
        const vaultProduct = "vault.monthly";
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify({
            ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => plan.id === "plus" ? {
                ...plan, prices: plan.prices.map(price => ({
                    ...price, storeProductIds: { appStore: appleProduct, playStore: playProduct },
                })),
            } : plan),
        }) };
        const account = await db.account.create({ data: { id: randomUUID(), publicKey: `pk-${randomUUID()}` }, select: { id: true } });
        const term = {
            purchase_date: now.toISOString(), expires_date: "2027-01-04T20:00:00Z",
            is_sandbox: false, ownership_type: "PURCHASED", refunded_at: null as string | null,
            grace_period_expires_date: null, unsubscribe_detected_at: null,
        };
        const google = { ...term, store: "play_store" };
        const baseSubscriber = {
            entitlements: {
                plus: { product_identifier: appleProduct },
                backup_vault: { product_identifier: vaultProduct },
            },
            subscriptions: {
                [appleProduct]: { ...term, store: "app_store" }, [vaultProduct]: google, "unknown.monthly": google,
            },
            non_subscriptions: {},
        };
        let reads = 0;
        const reconcile = async (subscription?: typeof google) => {
            const revenueCat = createRevenueCatClient("test-token", async input => {
                expect(new URL(String(input)).pathname).toBe(`/v1/subscribers/${account.id}`);
                reads++;
                return Response.json({ subscriber: { ...baseSubscriber, subscriptions: {
                    ...baseSubscriber.subscriptions, ...(subscription ? { [playProduct]: subscription } : {}),
                } } });
            });
            await reconcileBillingForRef(account.id, { env, now: () => now, revenueCat });
            const [row] = await inReadSnapshot(tx => readBillingQueueFactsInTx(tx, { accountIds: [account.id] }));
            return row;
        };
        const duplicate = await reconcile(google);
        await expect(db.account.findUnique({ where: { id: account.id }, select: { plan: true, planSource: true } }))
            .resolves.toEqual({ plan: "plus", planSource: "app_store" });
        expect(duplicate?.issueReasons).toContain("duplicate_subscriptions");
        expect(duplicate?.provider).toMatchObject({ polar: null, revenueCat: {
            livePlanSubscriptionCount: 2, statuses: null, pastDue: null,
        } });
        const queuePage = await inReadSnapshot(tx => readBillingQueueIssueFactsInTx(tx, { take: 100, selection: "duplicate_subscriptions" }));
        expect(queuePage.find(row => row.accountId === account.id)?.issueReasons).toContain("duplicate_subscriptions");

        for (const other of [undefined, { ...google, ownership_type: "FAMILY_SHARED" },
            { ...google, is_sandbox: true }, { ...google, expires_date: "2026-12-04T19:00:00Z" },
            { ...google, store: "app_store" }, { ...google, refunded_at: now.toISOString() }]) {
            const row = await reconcile(other);
            expect(row?.provider.revenueCat?.livePlanSubscriptionCount).toBe(1);
            expect(row?.issueReasons).not.toContain("duplicate_subscriptions");
        }
        expect(reads).toBe(7);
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

    it("uses SimpleCache PK range seek (zero SCAN SimpleCache), matches bare LIKE across all character classes, and skips orphaned cache keys", async () => {
        const now = new Date("2026-12-10T12:00:00Z");
        const tag = `z-w100a1-${randomUUID().slice(0, 8)}`;
        const healthyPaid = Array.from({ length: 240 }, (_, i) => ({
            id: `${tag}-h-${String(i).padStart(4, "0")}`,
            publicKey: `pk-${tag}-h-${i}`,
            plan: "pro",
            planSource: "polar",
        }));
        const specialIssueIds = [
            `${tag}-00-UPPER_CASE`,
            `${tag}-01-lower_case`,
            `${tag}-02-digits-0123456789`,
            `${tag}-03-punct.a:b/c-d_e`,
            `${tag}-zz-pastdue-tail`,
            `${tag}-zz-vault-lapsed`,
        ];
        const createdAccountIds = [...healthyPaid.map(row => row.id), ...specialIssueIds];
        const createdCacheKeys: string[] = [];

        const healthyHealth = {
            lastVerifiedAt: now.toISOString(),
            statuses: ["active"],
            livePlanSubscriptionCount: 1,
            pastDue: false,
            cancelling: false,
            cancelAt: null,
        };
        const pastDueHealth = {
            lastVerifiedAt: now.toISOString(),
            statuses: ["past_due"],
            livePlanSubscriptionCount: 1,
            pastDue: true,
            cancelling: false,
            cancelAt: null,
        };

        try {
            for (let i = 0; i < healthyPaid.length; i += 200) {
                await db.account.createMany({ data: healthyPaid.slice(i, i + 200) });
            }
            await db.account.createMany({
                data: specialIssueIds.map(id => ({
                    id,
                    publicKey: `pk-${id}`,
                    plan: id.endsWith("pastdue-tail") ? "pro" : null,
                    planSource: id.endsWith("pastdue-tail") ? "polar" : null,
                })),
            });

            const unrelatedCache = Array.from({ length: 800 }, (_, i) => ({
                key: `unrelated.${tag}.${String(i).padStart(4, "0")}`,
                value: "x",
            }));
            const orphanCache = Array.from({ length: 100 }, (_, i) => ({
                key: `${providerPlanCandidatesKeyPrefix}${tag}-00-0-orphan-${String(i).padStart(4, "0")}`,
                value: JSON.stringify({
                    v: 1,
                    verified: false,
                    candidates: [{ planId: "pro", source: "polar", endsAtMs: null, renews: true, voiceBillingBlocked: false }],
                }),
            }));
            const nearBoundaryNoise = [
                { key: `billing.provider-plan-candidates.v0:${tag}-noise`, value: "{}" },
                { key: `billing.provider-plan-candidates.v10:${tag}-noise`, value: "{}" },
                { key: `billing.provider-plan-candidates.v1;${tag}-noise`, value: "{}" },
                { key: `billing.provider-plan-candidates.v2:${tag}-noise`, value: "{}" },
                { key: `backup-vault.lapsed-at.v10:${tag}-noise`, value: now.toISOString() },
                { key: `backup-vault.lapsed-at.v1;${tag}-noise`, value: now.toISOString() },
            ];
            const healthyCache = healthyPaid.map(row => ({
                key: `${providerPlanCandidatesKeyPrefix}${row.id}`,
                value: JSON.stringify({
                    v: 1,
                    verified: true,
                    candidates: [{ planId: "pro", source: "polar", endsAtMs: null, renews: true, voiceBillingBlocked: false }],
                    queue: { polar: healthyHealth, revenueCat: null },
                }),
            }));
            const allBatchCache = [...unrelatedCache, ...orphanCache, ...nearBoundaryNoise, ...healthyCache];
            for (const entry of allBatchCache) createdCacheKeys.push(entry.key);
            for (let i = 0; i < allBatchCache.length; i += 200) {
                await db.simpleCache.createMany({ data: allBatchCache.slice(i, i + 200) });
            }

            await inTx(async tx => {
                for (const id of specialIssueIds.slice(0, 4)) {
                    createdCacheKeys.push(`${providerPlanCandidatesKeyPrefix}${id}`);
                    await writeProviderPlanCandidatesInTx(tx, id, [{
                        planId: "plus", source: "polar", endsAt: null, renews: true, voiceBillingBlocked: false,
                    }], false);
                }
                const tailId = specialIssueIds[4]!;
                createdCacheKeys.push(`${providerPlanCandidatesKeyPrefix}${tailId}`);
                await writeProviderPlanCandidatesInTx(tx, tailId, [{
                    planId: "pro", source: "polar", endsAt: null, renews: true, voiceBillingBlocked: false,
                }], true, { polar: pastDueHealth, revenueCat: null });
            });
            const vaultKey = backupVaultLapseKey(specialIssueIds[5]!);
            createdCacheKeys.push(vaultKey);
            await db.simpleCache.create({ data: { key: vaultKey, value: now.toISOString() } });

            // 1. Exact key-set equivalence between old bare LIKE and new [v1:, v2:) + LIKE on SQLite
            for (const [prefix, upper] of [
                [providerPlanCandidatesKeyPrefix, "billing.provider-plan-candidates.v2:"],
                [backupVaultLapseKeyPrefix, "backup-vault.lapsed-at.v2:"],
            ] as const) {
                const oldLike = await db.$queryRawUnsafe<Array<{ key: string }>>(
                    `SELECT "key" FROM "SimpleCache" WHERE "key" LIKE ? ORDER BY "key" ASC`,
                    `${prefix}%`,
                );
                const newRange = await db.$queryRawUnsafe<Array<{ key: string }>>(
                    `SELECT "key" FROM "SimpleCache" WHERE "key" >= ? AND "key" < ? AND "key" LIKE ? ORDER BY "key" ASC`,
                    prefix, upper, `${prefix}%`,
                );
                expect(newRange.map(r => r.key)).toEqual(oldLike.map(r => r.key));
            }

            // 2. Capture SQL and verify EXPLAIN QUERY PLAN uses SimpleCache PK index range (zero SCAN SimpleCache)
            const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
            const queries: Array<{ query: string; params: string }> = [];
            onDbClientQuery(client, event => queries.push({ query: event.query, params: event.params }));
            await client.$connect();
            try {
                const page1 = await client.$transaction(tx => readBillingQueueIssueFactsInTx(tx, {
                    afterAccountId: `${tag}-`,
                    take: 3,
                }));
                const page2 = await client.$transaction(tx => readBillingQueueIssueFactsInTx(tx, {
                    afterAccountId: page1.at(-1)?.accountId,
                    take: 10,
                }));
                expect([...page1, ...page2].map(row => row.accountId)).toEqual(specialIssueIds);

                const evidenceQueries = queries.filter(q => /^\s*(SELECT|WITH)\b/i.test(q.query) && q.query.includes('"providerValue"'));
                expect(evidenceQueries.length).toBeGreaterThan(0);
                for (const stmt of evidenceQueries) {
                    const params = JSON.parse(stmt.params) as unknown[];
                    const plan = await client.$queryRawUnsafe<Array<{ detail: string }>>(
                        `EXPLAIN QUERY PLAN ${stmt.query}`,
                        ...params,
                    );
                    const details = plan.map(row => row.detail);
                    expect(
                        details.some(detail => /\bSCAN\b.*SimpleCache/i.test(detail)),
                        `Unexpected full-table SCAN on SimpleCache:\n${details.join("\n")}`,
                    ).toBe(false);
                    expect(
                        details.some(detail => /\bSEARCH\b.*SimpleCache.*key>[=]?\? AND key<\?/i.test(detail)),
                        `Expected indexed range SEARCH on SimpleCache:\n${details.join("\n")}`,
                    ).toBe(true);
                }
            } finally {
                await client.$disconnect();
            }
        } finally {
            for (let i = 0; i < createdCacheKeys.length; i += 200) {
                await db.simpleCache.deleteMany({ where: { key: { in: createdCacheKeys.slice(i, i + 200) } } });
            }
            for (let i = 0; i < createdAccountIds.length; i += 200) {
                await db.account.deleteMany({ where: { id: { in: createdAccountIds.slice(i, i + 200) } } });
            }
        }
    }, 60_000);
});
