import { randomUUID } from "node:crypto";
import { ACCOUNT_PLAN_CHANGE_ENTITY_ID } from "@happier-dev/protocol/plans/accountPlanV1";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { markBackupVaultAttached, readBackupVaultLapsesInTx } from "@/app/backupVault/lifecycle";
import { readAccountBackupVaultInTx } from "@/app/plans/accountPlanAddOns";
import { readBackupVaultConfig } from "@/app/plans/backupVaultConfig";
import { readVoicePackBalanceInTx } from "@/app/voice/voicePackLedger";
import { db } from "@/storage/db";
import { MIN_GLOBAL_LOCK_TTL_MS, readGlobalLockExpiryMs } from "@/storage/globalLock";
import { inReadSnapshot } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { createPolarClient } from "./polarClient";
import { reconcileBillingForRef } from "./reconcileBilling";
import { confirmPendingTeamSeatRequest, reconcileTeamBilling } from "./reconcileTeamBilling";
import { writeTeamSeatApprovalSubscription } from "./teamSeats";

const DAY_MS = 86_400_000;
const teamProductId = "34c6bbff-168b-45a7-a383-d9a54ea1cdad";
const vaultProductId = "11111111-1111-4111-8111-111111111101";
const env = {
    HAPPIER_FEATURE_PLANS__ENABLED: "true",
    POLAR_ACCESS_TOKEN: "polar_oat_sweep_fixture",
    HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({
        v: 1,
        tiers: [{ id: "vault_100gb", storageBytes: 100_000_000_000,
            polarProductId: vaultProductId, amountMinor: 500, currency: "usd" }],
    }),
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 90, supporter: null,
        plans: [{
            id: "plus", name: "Plus",
            limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 4, artifactStorageBytes: null },
            prices: [{ interval: "month", amountMinor: 699, currency: "usd" }],
        }],
        teams: { freeSeats: 3, limitsFromPlanId: "plus", polarProductId: teamProductId,
            seatPrices: [{ interval: "month", amountMinor: 2_400, currency: "usd" }] },
    }),
};

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-billing-reconcile-sweep-", initAuth: false });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it("restores the verified paid floor at a non-midnight grant expiry without provider credentials", async () => {
    const now = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);
    const endsAt = new Date(now.getTime() + DAY_MS / 4);
    const paidUntil = new Date(now.getTime() + 30 * DAY_MS);
    const { POLAR_ACCESS_TOKEN: _token, ...localEnv } = env;
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const { writeProviderPlanCandidatesInTx } = await import("./providerPlanCandidates");
    const { inTx } = await import("@/storage/inTx");
    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
    await inTx(tx => writeProviderPlanCandidatesInTx(tx, account.id, []));
    const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: "owner", encryptionMode: "plain" } });
    const { prepareHomeBillingPlanSetInTx } = await import("@/app/home/governance/homeGovernanceService");
    const readAccount = () => db.account.findUniqueOrThrow({ where: { id: account.id } });
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(now);
    const timers = vi.spyOn(globalThis, "setTimeout");
    const worker = startBillingReconciliationWorker({ env: localEnv, fetchImpl });
    try {
        await vi.waitFor(() => {
            expect(timers.mock.calls.some(([, delayMs]) => (delayMs ?? 0) > DAY_MS / 2)).toBe(true);
        });
        expect(await inTx(tx => prepareHomeBillingPlanSetInTx(tx, {
            actorAccountId: owner.id, accountId: account.id, planId: "plus", endsAt: endsAt.getTime(),
            now: new Date(), env: localEnv,
        }))).toMatchObject({ status: "ok" });
        expect(await readAccount()).toMatchObject({ plan: "plus", planSource: "manual", planEndsAt: endsAt });
        await vi.waitFor(() => {
            expect(timers.mock.calls.some(([, delayMs]) => (delayMs ?? 0) > DAY_MS / 8 && (delayMs ?? 0) <= DAY_MS / 4)).toBe(true);
        });
        await inTx(tx => writeProviderPlanCandidatesInTx(tx, account.id, [{ planId: "plus", source: "polar",
            endsAt: paidUntil, renews: true, voiceBillingBlocked: false }]));
        await vi.advanceTimersByTimeAsync(endsAt.getTime() - Date.now());
        await vi.waitFor(async () => {
            expect(await readAccount()).toMatchObject({ plan: "plus", planSource: "polar", planEndsAt: paidUntil });
        });
        expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
        await worker?.stop();
        timers.mockRestore();
        vi.useRealTimers();
        await db.globalLock.deleteMany({ where: { key: "server.billing.daily-reconciliation" } });
        await db.account.deleteMany({ where: { id: { in: [account.id, owner.id] } } });
    }
});

it("reconciles an unreported Voice Pack refund once while the purchased minutes can be used", async ({ onTestFinished }) => {
    const buyer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const formerBuyer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const lockKey = "server.billing.daily-reconciliation";
    onTestFinished(async () => {
        await db.globalLock.deleteMany({ where: { key: lockKey } });
        await db.account.deleteMany({ where: { id: { in: [buyer.id, formerBuyer.id] } } });
    });
    const productId = "11111111-1111-4111-8111-111111111102";
    const packEnv = { ...env, HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({
        v: 1, packs: [{ minutes: 200, amountMinor: 1200, currency: "usd", polarProductId: productId }],
    }) };
    const paidOrder = (accountId: string, paidAt: string) => ({
        id: randomUUID(), status: "paid", paid: true, product_id: productId,
        created_at: paidAt, billing_reason: "purchase", net_amount: 1200, refunded_amount: 0,
        metadata: { reference_id: accountId }, customer: { external_id: accountId },
    });
    const refunded = paidOrder(buyer.id, "2027-11-18T12:00:00Z");
    const kept = paidOrder(buyer.id, "2027-11-18T12:00:00Z");
    const expired = paidOrder(formerBuyer.id, "2026-12-01T12:00:00Z");
    const orders = new Map([[buyer.id, [refunded, kept]], [formerBuyer.id, [expired]]]);
    const orderReads: string[] = [];
    const disputeReads: string[][] = [];
    const fetchImpl: typeof fetch = async input => {
        const url = new URL(String(input));
        if (url.hostname !== "api.polar.sh") throw new Error("Unexpected billing host");
        const ref = url.searchParams.get("metadata[reference_id]") ?? "";
        const items = url.pathname === "/v1/orders/" ? orders.get(ref) ?? []
            : url.pathname === "/v1/events/" ? (orders.get(url.searchParams.get("external_customer_id") ?? "") ?? []).map(order => ({
                name: "order.paid", source: "system", timestamp: order.created_at, metadata: { order_id: order.id },
            })) : [];
        if (url.pathname === "/v1/orders/") orderReads.push(ref);
        if (url.pathname === "/v1/disputes/") disputeReads.push(url.searchParams.getAll("order_id").sort());
        return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
    };
    const polar = createPolarClient({ accessToken: "fixture", baseUrl: "https://api.polar.sh", webhookSecret: null }, fetchImpl);
    const balance = (id: string, at: Date) => inReadSnapshot(tx => readVoicePackBalanceInTx(tx, id, at));
    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
        await reconcileBillingForRef(formerBuyer.id, { env: packEnv, polar });
        expect(await balance(formerBuyer.id, new Date())).toMatchObject({ balance: 12_000 });

        vi.setSystemTime(new Date("2027-11-19T12:00:00Z"));
        await reconcileBillingForRef(buyer.id, { env: packEnv, polar });
        expect(await balance(buyer.id, new Date())).toMatchObject({ balance: 24_000 });
        expect(await db.account.findUniqueOrThrow({ where: { id: buyer.id } })).toMatchObject({ plan: null });

        // A provider refund settles after the request window and its webhook never arrives.
        refunded.status = "partially_refunded";
        refunded.refunded_amount = 300;
        expired.status = "refunded";
        expired.refunded_amount = 1200;
        const sweepDay = Date.parse("2027-12-07T00:00:00Z");
        for (const dayStart of [sweepDay, sweepDay + DAY_MS]) {
            vi.setSystemTime(dayStart + DAY_MS / 2);
            orderReads.length = 0;
            disputeReads.length = 0;
            const worker = startBillingReconciliationWorker({ env, fetchImpl });
            try {
                await vi.waitFor(async () => {
                    expect(await readGlobalLockExpiryMs(lockKey)).toBe(dayStart + DAY_MS);
                }, { timeout: 10_000 });
                expect.soft(await balance(buyer.id, new Date())).toMatchObject({ balance: 21_000 });
                expect(await balance(formerBuyer.id, new Date())).toMatchObject({ balance: 0 });
                expect.soft(await db.voicePackCreditEntry.findMany({
                    where: { accountId: buyer.id, polarOrderId: refunded.id },
                    orderBy: { createdAt: "asc" }, select: { seconds: true },
                })).toEqual([{ seconds: 12_000 }, { seconds: -3_000 }]);
                expect.soft(orderReads).toEqual([buyer.id]);
                expect.soft(disputeReads).toEqual([[refunded.id, kept.id].sort()]);
            } finally { await worker.stop(); }
        }
    } finally { vi.useRealTimers(); }
});

function deferredSignal() {
    let resolve!: () => void;
    const promise = new Promise<void>(complete => { resolve = complete; });
    return { promise, resolve };
}

it.for(["reconcile", "seat confirmation"] as const)(
    "keeps newer Team billing facts from %s when an older Polar response finishes last", async (publisher, { onTestFinished }) => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const newEnd = new Date(Date.now() + 30 * DAY_MS);
    const team = await db.team.create({ data: {
        name: "Team with reordered billing reads", paidSeats: 1, planEndsAt: newEnd, autoApproveSeats: publisher === "seat confirmation",
    } });
    onTestFinished(async () => {
        await db.team.delete({ where: { id: team.id } });
        await db.account.deleteMany({ where: { id: { in: [owner.id, guest.id] } } });
    });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
    const oldEnd = new Date(Date.now() - 86_400_000);
    const subscription = (status: string, periodEnd: Date) => ({
        id: "reordered-team-subscription", status, product_id: teamProductId, recurring_interval: "month",
        current_period_end: periodEnd.toISOString(), units: 1, metadata: { team_id: team.id },
        product: { metadata: { happier_kind: "team" } },
    });
    const entered = deferredSignal();
    const release = deferredSignal();
    let reads = 0;
    const polar = createPolarClient({ accessToken: "fixture", baseUrl: "https://api.polar.sh", webhookSecret: null }, async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === "/v1/subscriptions/reordered-team-subscription" && init?.method === "PATCH") {
            return Response.json({ units: JSON.parse(String(init.body)).units });
        }
        if (path !== "/v1/subscriptions/") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
        const older = ++reads === 1;
        if (older) {
            entered.resolve();
            await release.promise;
        }
        return Response.json({ items: [older ? subscription("past_due", oldEnd) : subscription("active", newEnd)],
            pagination: { max_page: 1, total_count: 1 } });
    });
    const reconcile = () => reconcileTeamBilling(team.id, { env, polar });
    const read = () => db.team.findUniqueOrThrow({ where: { id: team.id } });
    const older = reconcile();
    try {
        await Promise.race([entered.promise, older.then(() => { throw new Error("Older reconciliation skipped Polar"); })]);
        if (publisher === "reconcile") {
            await reconcile();
        } else {
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: "guest" } });
            const request = await db.teamSeatRequest.create({ data: { teamId: team.id, accountId: guest.id,
                requestedRole: "member", historyAccess: "from_membership", status: "pending_confirmation",
                purchaseAgreed: true, purchaseShown: writeTeamSeatApprovalSubscription("reordered-team-subscription") } });
            expect(await confirmPendingTeamSeatRequest({ teamId: team.id, requestId: request.id, env, polar }))
                .toEqual({ ok: true, outcome: "confirmed" });
            expect(await db.teamMembership.findUniqueOrThrow({ where: { id: membership.id } })).toMatchObject({ role: "member" });
        }
        expect(await read()).toMatchObject({ paidSeats: publisher === "reconcile" ? 1 : 2,
            planEndsAt: newEnd, planVoiceBillingBlocked: false });
    } finally {
        release.resolve();
        await older;
    }
    expect(await read()).toMatchObject({ paidSeats: publisher === "reconcile" ? 1 : 2,
        planEndsAt: newEnd, planVoiceBillingBlocked: false });
});

it("asks again before a pending confirmation with the database default can purchase a seat", async ({ onTestFinished }) => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const planEndsAt = new Date(Date.now() + 30 * DAY_MS);
    const team = await db.team.create({ data: { name: "Team with a pending seat", paidSeats: 1, planEndsAt } });
    onTestFinished(async () => {
        await db.team.delete({ where: { id: team.id } });
        await db.account.deleteMany({ where: { id: { in: [owner.id, guest.id] } } });
    });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
    const request = await db.teamSeatRequest.create({ data: { teamId: team.id, accountId: guest.id,
        requestedRole: "member", historyAccess: "from_membership", status: "pending_confirmation" } });
    expect(request.purchaseAgreed).toBe(false);
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
        items: [{ id: "team-plan", status: "active", product_id: teamProductId, recurring_interval: "month",
            current_period_end: planEndsAt.toISOString(), units: 1, metadata: { team_id: team.id },
            product: { metadata: { happier_kind: "team" } } }],
        pagination: { max_page: 1, total_count: 1 },
    }));
    const polar = createPolarClient({ accessToken: "fixture", baseUrl: "https://api.polar.sh", webhookSecret: null }, fetchImpl);

    expect(await confirmPendingTeamSeatRequest({ teamId: team.id, requestId: request.id, env, polar }))
        .toEqual({ ok: false, reason: "purchase_not_agreed" });
    expect(await db.teamSeatRequest.findUniqueOrThrow({ where: { id: request.id } }))
        .toMatchObject({ status: "pending_approval", purchaseAgreed: false });
    expect(fetchImpl.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
});

it("recovers missed subscription changes without rereading an unchanged Polar subscriber", async () => {
    const plusProductId = "22222222-2222-4222-8222-222222222202";
    const memberProductId = "22222222-2222-4222-8222-222222222203";
    const storeProductId = "plus-monthly";
    const plans = JSON.parse(env.HAPPIER_PLANS__CONFIG);
    const [plus] = plans.plans;
    plus.prices[0].polarProductId = plusProductId;
    plans.plans.push({ ...plus, id: "member", name: "Member", prices: [
        { ...plus.prices[0], polarProductId: memberProductId },
    ] });
    plus.prices[0].storeProductId = storeProductId;
    const mappedEnv = { ...env, HAPPIER_PLANS__CONFIG: JSON.stringify(plans) };
    const dayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const at = (hour: number) => new Date(dayStart + hour * DAY_MS / 24);
    const periodEnd = new Date(dayStart + 30 * DAY_MS);
    const ended = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const unreadable = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const returning = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const current = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const switching = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const store = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const formerTeamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const cases = [
        { name: "pending applied", before: { status: "active", ending: false }, after: { status: "active", ending: false } },
        { name: "pending cleared", before: { status: "active", ending: false }, after: { status: "active", ending: false } },
        { name: "cancel", before: { status: "active", ending: false }, after: { status: "active", ending: true } },
        { name: "resume", before: { status: "active", ending: true }, after: { status: "active", ending: false } },
        { name: "payment recovered", before: { status: "past_due", ending: false }, after: { status: "active", ending: false } },
        { name: "payment overdue", before: { status: "active", ending: false }, after: { status: "past_due", ending: false } },
        { name: "older snapshot", before: { status: "active", ending: false }, after: { status: "active", ending: false } },
        { name: "subscription replaced", before: { status: "active", ending: false }, after: { status: "active", ending: false } },
    ];
    const subscribers = await Promise.all(cases.map(async scenario => ({
        ...scenario,
        account: await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } }),
    })));
    const ids = [returning.id, current.id, switching.id, store.id, formerTeamMember.id, ended.id, unreadable.id, ...subscribers.map(({ account }) => account.id)];
    const states = new Map(subscribers.map(({ account, before }) => [account.id, before]));
    const subscriptionIds = new Map(ids.map(id => [id, randomUUID()]));
    const live = new Map(ids.map(id => [id, plusProductId]));
    const appliedPending = subscribers.find(({ name }) => name === "pending applied")!.account.id;
    const clearedPending = subscribers.find(({ name }) => name === "pending cleared")!.account.id;
    const pending = new Map([[clearedPending, memberProductId]]);
    const storePeriodEnd = new Date(periodEnd.getTime() + DAY_MS);
    const reads: string[] = [];
    let failSubscriberRead = false;
    let failDiscovery = false;
    let failedDiscoveryPages = 0;
    const fetchImpl: typeof fetch = async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "api.revenuecat.com") {
            if (url.pathname !== `/v1/subscribers/${store.id}`) return new Response(null, { status: 404 });
            return Response.json({ subscriber: {
                entitlements: { plus: { product_identifier: storeProductId } },
                subscriptions: { [storeProductId]: { purchase_date: at(1).toISOString(), expires_date: storePeriodEnd.toISOString(),
                    store: "app_store", is_sandbox: false } },
                non_subscriptions: {},
            } });
        }
        const ref = url.searchParams.get("metadata[reference_id]");
        const productIds = url.searchParams.getAll("product_id");
        const owners = url.pathname !== "/v1/subscriptions/" ? [] : ref ? [ref] : ids.filter(id => productIds.includes(live.get(id) ?? ""));
        const isAccountDiscovery = url.pathname === "/v1/subscriptions/" && productIds.includes(plusProductId);
        if (failDiscovery && isAccountDiscovery && url.searchParams.get("page") === "2") {
            failedDiscoveryPages++;
            return new Response(null, { status: 503 });
        }
        if (ref && url.pathname === "/v1/subscriptions/") {
            reads.push(ref);
            if (ref === unreadable.id && failSubscriberRead) return new Response(null, { status: 503 });
        }
        const items = owners.filter(id => live.has(id)).map(id => ({
            id: subscriptionIds.get(id), status: states.get(id)?.status ?? "active",
            cancel_at_period_end: states.get(id)?.ending ?? false,
            product_id: live.get(id), recurring_interval: "month", recurring_interval_count: 1,
            current_period_end: periodEnd.toISOString(), metadata: { reference_id: id },
            pending_update: pending.has(id) ? { product_id: pending.get(id) } : null,
        }));
        return Response.json({ items, pagination: { max_page: failDiscovery && isAccountDiscovery ? 2 : 1, total_count: items.length } });
    };
    const polar = createPolarClient({ accessToken: env.POLAR_ACCESS_TOKEN, baseUrl: "https://api.polar.sh", webhookSecret: null }, fetchImpl);
    const { createRevenueCatClient } = await import("./revenueCatClient");
    const revenueCat = createRevenueCatClient("fixture", fetchImpl);
    const { readAccountPlanInTx } = await import("@/app/plans/readAccountPlan");
    const accountPlan = (accountId: string) => inReadSnapshot(tx => readAccountPlanInTx(tx, {
        accountId, env: mappedEnv, now: new Date(), bits: { plans: true, supporter: false, hostedVoice: false },
    })).then(response => response?.plan);
    const cursor = async (accountId: string) => (await db.accountChange.findFirstOrThrow({
        where: { accountId, entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID },
    })).cursor;
    const readReturning = () => db.account.findUniqueOrThrow({ where: { id: returning.id } });
    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    const { providerPlanCandidatesKeyPrefix } = await import("./providerPlanCandidates");
    const snapshotKey = (id: string) => providerPlanCandidatesKeyPrefix + id;
    const lockKey = "server.billing.daily-reconciliation";
    let worker: ReturnType<typeof startBillingReconciliationWorker> | undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(at(1));
        for (const id of ids) await reconcileBillingForRef(id, { env: mappedEnv, polar, revenueCat });
        expect(await readReturning()).toMatchObject({ plan: "plus", planSource: "polar", planEndsAt: periodEnd });

        expect(await accountPlan(appliedPending)).not.toHaveProperty("nextPlan");
        expect.soft(await accountPlan(clearedPending)).toMatchObject({ id: "plus", nextPlan: { planId: "member", interval: "month" } });
        const before = await Promise.all([appliedPending, clearedPending, current.id].map(cursor));

        vi.setSystemTime(at(2));
        live.delete(returning.id);
        await reconcileBillingForRef(returning.id, { env: mappedEnv, polar });
        expect(await readReturning()).toMatchObject({ plan: "plus", planSource: "polar", planEndsAt: at(2) });

        // Preserve the Team grace projection from an older Home that kept the Polar candidate.
        await db.account.update({ where: { id: formerTeamMember.id }, data: {
            planSource: "team", planEndsAt: at(2), planRenews: false,
        } });
        await expect(db.account.findUniqueOrThrow({ where: { id: store.id } })).resolves.toMatchObject({
            planSource: "app_store", planEndsAt: storePeriodEnd,
        });

        const legacy = subscribers.find(({ name }) => name === "older snapshot")!;
        const replaced = subscribers.find(({ name }) => name === "subscription replaced")!;
        const key = snapshotKey(legacy.account.id);
        const snapshot = await db.simpleCache.findUniqueOrThrow({ where: { key } });
        const legacySnapshot = JSON.parse(snapshot.value);
        delete legacySnapshot.candidates[0].subscriptionId;
        await db.simpleCache.update({ where: { key }, data: { value: JSON.stringify(legacySnapshot) } });

        for (const { account, before, name } of subscribers) {
            await expect(db.account.findUniqueOrThrow({ where: { id: account.id } }), name).resolves.toMatchObject({
                planSource: "polar", planEndsAt: periodEnd,
                planRenews: !before.ending, planVoiceBillingBlocked: before.status === "past_due",
            });
        }

        // Polar changes after the Home has stored this period. No webhook reaches the Home.
        for (const { account, after } of subscribers) states.set(account.id, after);
        subscriptionIds.set(replaced.account.id, randomUUID());
        pending.set(appliedPending, memberProductId);
        pending.delete(clearedPending);
        for (const id of [store.id, formerTeamMember.id]) states.set(id, { status: "past_due", ending: true });
        vi.setSystemTime(at(3));
        live.set(returning.id, plusProductId);
        live.set(switching.id, memberProductId);
        live.delete(ended.id);
        live.delete(unreadable.id);
        failSubscriberRead = true;
        const startWorker = () => startBillingReconciliationWorker({ env: { ...mappedEnv, REVENUECAT_SECRET_KEY: "fixture" }, fetchImpl });
        reads.length = 0;
        failDiscovery = true;
        worker = startWorker();
        await vi.waitFor(async () => {
            expect(failedDiscoveryPages).toBe(1);
            expect(await readGlobalLockExpiryMs(lockKey)).toBeNull();
        }, { timeout: 10_000 });
        await worker.stop();
        expect(reads.filter(id => id === ended.id || id === unreadable.id)).toEqual([]);
        await expect(db.account.findUniqueOrThrow({ where: { id: ended.id } })).resolves.toMatchObject({
            planEndsAt: periodEnd, planRenews: true,
        });

        failDiscovery = false;
        reads.length = 0;
        worker = startWorker();
        await vi.waitFor(async () => expect(await readGlobalLockExpiryMs(lockKey)).toBe(dayStart + DAY_MS), { timeout: 10_000 });
        expect(await readReturning()).toMatchObject({ plan: "plus", planSource: "polar", planEndsAt: periodEnd, planRenews: true });
        await expect(db.account.findUniqueOrThrow({ where: { id: switching.id } })).resolves.toMatchObject({
            plan: "member", planSource: "polar", planEndsAt: periodEnd, planRenews: true,
        });
        for (const { account, after, name } of subscribers) {
            await expect.soft(db.account.findUniqueOrThrow({ where: { id: account.id } }), name).resolves.toMatchObject({
                planSource: "polar", planEndsAt: periodEnd,
                planRenews: !after.ending, planVoiceBillingBlocked: after.status === "past_due",
            });
            const saved = await db.simpleCache.findUniqueOrThrow({ where: { key: snapshotKey(account.id) } });
            expect.soft(JSON.parse(saved.value), name).toMatchObject({
                candidates: [{ subscriptionId: subscriptionIds.get(account.id) }],
            });
        }
        expect(reads.filter(id => [current.id, formerTeamMember.id].includes(id))).toHaveLength(0);
        expect.soft(await accountPlan(appliedPending)).toMatchObject({ id: "plus", nextPlan: { planId: "member", interval: "month" } });
        expect(await accountPlan(clearedPending)).not.toHaveProperty("nextPlan");
        const after = await Promise.all([appliedPending, clearedPending, current.id].map(cursor));
        expect.soft(after[0]).toBeGreaterThan(before[0]);
        expect.soft(after[1]).toBeGreaterThan(before[1]);
        expect(after[2]).toBe(before[2]);
        // The web plan under a Store plan has its own row on Plans.
        await expect(db.account.findUniqueOrThrow({ where: { id: store.id } })).resolves.toMatchObject({
            planSource: "app_store", planEndsAt: storePeriodEnd, planRenews: true,
        });
        const storeSnapshot = await db.simpleCache.findUniqueOrThrow({ where: { key: snapshotKey(store.id) } });
        expect(JSON.parse(storeSnapshot.value).candidates).toContainEqual(expect.objectContaining({
            source: "polar", renews: false, voiceBillingBlocked: true,
        }));
        await expect(db.account.findUniqueOrThrow({ where: { id: formerTeamMember.id } })).resolves.toMatchObject({
            planSource: "team", planEndsAt: at(2),
        });
        const endedAccount = await db.account.findUniqueOrThrow({ where: { id: ended.id } });
        expect.soft(endedAccount.planRenews).toBe(false);
        expect.soft(endedAccount.planEndsAt?.getTime()).toBeGreaterThanOrEqual(at(3).getTime());
        expect.soft(endedAccount.planEndsAt?.getTime()).toBeLessThanOrEqual(Date.now());
        await expect(db.account.findUniqueOrThrow({ where: { id: unreadable.id } })).resolves.toMatchObject({
            planSource: "polar", planEndsAt: periodEnd, planRenews: true,
        });
        expect(reads.slice().sort()).toEqual([
            returning.id, switching.id, store.id, ended.id, unreadable.id, ...subscribers.map(({ account }) => account.id),
        ].sort());
    } finally {
        await worker?.stop();
        vi.useRealTimers();
        await db.globalLock.deleteMany({ where: { key: lockKey } });
        await db.account.deleteMany({ where: { id: { in: ids } } });
    }
});

it("repairs overdue and unverified Accounts, Vault-only lapses, and Team seat drift on the daily provider pass", async () => {
    const now = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);
    const expired = new Date(now.getTime() - DAY_MS);
    const renewed = new Date(now.getTime() + 30 * DAY_MS);
    const account = (id: string, paid = false) => db.account.create({ data: {
        id, publicKey: randomUUID(), encryptionMode: "plain",
        ...(paid ? { plan: "plus", planSource: "polar", planRenews: true, planEndsAt: expired } : {}),
    } });
    const failing = await account("caaaaaaaaaaaaaaaaaaaaaaa1", true);
    const overdue = await account("caaaaaaaaaaaaaaaaaaaaaaa2");
    const recovery = await account("caaaaaaaaaaaaaaaaaaaaaaa3");
    const fresh = await account("caaaaaaaaaaaaaaaaaaaaaaa4");
    const qualified = await account("caaaaaaaaaaaaaaaaaaaaaaa5");
    const vaultOnly = await account("caaaaaaaaaaaaaaaaaaaaaaa6");
    const deletedVault = await account("caaaaaaaaaaaaaaaaaaaaaaa7");
    const firstVault = await account("caaaaaaaaaaaaaaaaaaaaaaa8");
    const vaultConfig = readBackupVaultConfig(env);
    if (!vaultConfig.ok || !vaultConfig.config) throw new Error("expected valid Vault configuration");
    const readVault = () => inReadSnapshot(tx => readAccountBackupVaultInTx(tx, vaultOnly.id, vaultConfig.config),
        { singleStatementRead: true });
    const readFirstVault = () => inReadSnapshot(tx => readAccountBackupVaultInTx(tx, firstVault.id, vaultConfig.config),
        { singleStatementRead: true });
    const readVaultLapse = () => inReadSnapshot(async tx => (await readBackupVaultLapsesInTx(tx, [vaultOnly.id])).get(vaultOnly.id),
        { singleStatementRead: true });
    await db.planGrant.create({ data: { accountId: recovery.id, planId: "plus", startsAt: now, endsAt: new Date(now.getTime() + 3 * DAY_MS), source: "manual" } });
    await expect(reconcileBillingForRef(recovery.id, { env, localOnly: true })).resolves.toMatchObject({ providerRecoveryNeeded: true });
    const team = await db.team.create({ data: { name: "Paid Team", paidSeats: 3, planEndsAt: expired } });
    const archived = await db.team.create({ data: { name: "Archived Team", paidSeats: 3, archivedAt: now } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: fresh.id, role: "owner" } });

    let accountPeriodEnd = expired;
    let fail = true;
    let teamUnits = 3;
    let pendingUnits: number | null = null;
    const decreaseRequests: unknown[] = [];
    let vaultLive = true;
    const vaultSubscription = {
        id: "vault-subscription", status: "active", product_id: vaultProductId,
        recurring_interval: "month", current_period_end: expired.toISOString(),
    };
    const reads: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === "PATCH" && url.pathname === "/v1/subscriptions/team-subscription") {
            const body = JSON.parse(String(init.body));
            decreaseRequests.push(body);
            if (decreaseRequests.length === 1) return new Response(null, { status: 503 });
            pendingUnits = body.units;
            return Response.json({ units: teamUnits, pending_update: { units: pendingUnits } });
        }
        const ref = url.searchParams.get("metadata[reference_id]") ?? url.searchParams.get("metadata[team_id]");
        const products = url.searchParams.getAll("product_id");
        if (url.pathname === "/v1/subscriptions/" && products.includes(teamProductId)) {
            return Response.json({ items: [{ id: "team-subscription", status: "active", product_id: teamProductId, metadata: { team_id: team.id } }], pagination: { max_page: 1, total_count: 1 } });
        }
        if (url.pathname === "/v1/subscriptions/" && products.includes(vaultProductId)) {
            const items = [firstVault, vaultOnly, overdue, deletedVault].map(account => ({
                id: `vault-${account.id}`, status: "active", product_id: vaultProductId,
                metadata: { reference_id: account.id },
            }));
            return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        }
        if (!ref) return new Response(null, { status: 404 });
        if (url.pathname === "/v1/subscriptions/") reads.push(ref);
        if (ref === failing.id && fail) return new Response(null, { status: 503 });
        const items: object[] = url.pathname !== "/v1/subscriptions/" ? [] : ref === team.id ? [{
            id: "team-subscription", status: "active", product_id: teamProductId, units: teamUnits,
            recurring_interval: "month",
            current_period_end: renewed.toISOString(), metadata: { team_id: team.id },
            product: { metadata: { happier_kind: "team" } },
            pending_update: pendingUnits === null ? null : { units: pendingUnits },
        }] : ref === firstVault.id ? [{ ...vaultSubscription, id: "first-vault-subscription", current_period_end: renewed.toISOString() }]
            : ref === deletedVault.id || (ref === vaultOnly.id && vaultLive) ? [vaultSubscription]
            : ref === vaultOnly.id || ref === archived.id ? [] : [{
            id: `subscription-${ref}`, status: "active", recurring_interval: "month",
            current_period_end: (ref === overdue.id ? accountPeriodEnd : renewed).toISOString(),
            product: { metadata: { happier_kind: "plus" } },
        }];
        if (url.pathname === "/v1/subscriptions/" && ref === overdue.id) {
            items.push({ ...vaultSubscription, id: "vault-and-base-subscription" });
        }
        if (url.pathname === "/v1/subscriptions/" && ref === recovery.id) {
            items.push({ ...vaultSubscription, id: "newly-discovered-vault-subscription" });
        }
        return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
    };
    const polar = createPolarClient({ accessToken: env.POLAR_ACCESS_TOKEN, baseUrl: "https://api.polar.sh", webhookSecret: null }, fetchImpl);
    await reconcileBillingForRef(overdue.id, { env, polar });
    await reconcileBillingForRef(fresh.id, { env, polar });
    await reconcileBillingForRef(qualified.id, { env, polar });
    await db.customerReferralReward.createMany({ data: [
        { firstOrderId: randomUUID(), referrerId: fresh.id, state: "pending" },
        { firstOrderId: randomUUID(), referrerId: fresh.id, state: "revoked" },
        { firstOrderId: randomUUID(), referrerId: qualified.id, state: "qualified", earnedAt: now, friendAmountMinor: 699 },
    ] });
    await reconcileBillingForRef(vaultOnly.id, { env, polar });
    await reconcileBillingForRef(deletedVault.id, { env, polar });
    await db.account.delete({ where: { id: deletedVault.id } });
    await markBackupVaultAttached(vaultOnly.id);
    expect(await db.account.findUniqueOrThrow({ where: { id: vaultOnly.id } })).toMatchObject({ plan: null });
    expect(await readVault()).toMatchObject({ productId: vaultProductId, subscriptionId: "vault-subscription" });
    expect(await readVaultLapse()).toMatchObject({ state: "none" });
    expect(await readFirstVault()).toBeNull();
    vaultLive = false;
    expect(await db.account.findUniqueOrThrow({ where: { id: overdue.id } })).toMatchObject({ planEndsAt: expired });
    expect(await db.account.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ planEndsAt: renewed });
    accountPeriodEnd = renewed;
    reads.length = 0;

    const { startBillingReconciliationWorker } = await import("./billingReconciliationWorker");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(now.getTime() + 1_000));
    const scheduledTimer = vi.spyOn(globalThis, "setTimeout");
    const dayEndsAt = now.getTime() + DAY_MS;
    const dailyWakes = () => scheduledTimer.mock.calls.filter(([, delayMs]) => (delayMs ?? 0) > DAY_MS / 2).length;
    const worker = startBillingReconciliationWorker({ env, fetchImpl });
    const replica = startBillingReconciliationWorker({ env, fetchImpl });
    try {
        await vi.waitFor(async () => {
            expect(decreaseRequests).toEqual([{ units: 1, proration_behavior: "next_period" }]);
        }, { timeout: 5_000 });
        expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ paidSeats: 3 });
        // Teams are compared before Accounts, so the Accounts may still be on their way here.
        await vi.waitFor(async () => {
            expect(await db.account.findUniqueOrThrow({ where: { id: overdue.id } })).toMatchObject({ planEndsAt: renewed });
            expect(await db.account.findUniqueOrThrow({ where: { id: recovery.id } })).toMatchObject({ planSource: "polar", planEndsAt: renewed });
            expect(await readVaultLapse()).toMatchObject({ state: "lapsed" });
            expect(await readVault()).toBeNull();
            expect(await readFirstVault()).toMatchObject({ productId: vaultProductId, subscriptionId: "first-vault-subscription" });
        }, { timeout: 5_000 });
        expect(await db.account.findUniqueOrThrow({ where: { id: failing.id } })).toMatchObject({ planEndsAt: expired });
        expect(await db.account.findUniqueOrThrow({ where: { id: firstVault.id } })).toMatchObject({ plan: null });
        expect(reads.slice().sort()).toEqual([failing.id, overdue.id, recovery.id, qualified.id, team.id, vaultOnly.id, firstVault.id].sort());

        // Wait until both workers schedule the next UTC day before jumping the test clock.
        // Each day has four such timers: one per worker for local grants, then one per worker once the sweep is sealed.
        await vi.waitFor(() => expect(dailyWakes()).toBeGreaterThanOrEqual(3), { timeout: 5_000 });
        await vi.advanceTimersByTimeAsync(MIN_GLOBAL_LOCK_TTL_MS);
        await vi.waitFor(() => expect(dailyWakes()).toBeGreaterThanOrEqual(4), { timeout: 5_000 });
        fail = false;
        await vi.advanceTimersByTimeAsync(dayEndsAt - Date.now());
        await vi.waitFor(async () => {
            expect(await db.account.findUniqueOrThrow({ where: { id: failing.id } })).toMatchObject({ planEndsAt: renewed });
            expect(pendingUnits).toBe(1);
            expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ paidSeats: 3, planEndsAt: renewed });
        }, { timeout: 5_000 });

        await vi.waitFor(() => expect(dailyWakes()).toBeGreaterThanOrEqual(7), { timeout: 5_000 });
        await vi.advanceTimersByTimeAsync(MIN_GLOBAL_LOCK_TTL_MS);
        await vi.waitFor(() => expect(dailyWakes()).toBeGreaterThanOrEqual(8), { timeout: 5_000 });
        teamUnits = 1;
        pendingUnits = null;
        await vi.advanceTimersByTimeAsync(dayEndsAt + DAY_MS - Date.now());
        await vi.waitFor(async () => {
            expect(await db.team.findUniqueOrThrow({ where: { id: team.id } })).toMatchObject({ paidSeats: 1 });
        }, { timeout: 5_000 });
        expect(decreaseRequests).toHaveLength(2);
    } finally {
        await Promise.all([worker?.stop(), replica?.stop()]);
        scheduledTimer.mockRestore();
        vi.useRealTimers();
    }
});
