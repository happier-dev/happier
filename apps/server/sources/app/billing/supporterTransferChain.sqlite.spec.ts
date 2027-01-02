import { createHmac, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { buildOperatorEconomicsGroupCsv } from "@/app/economics/operatorEconomicsCsv";
import { readOperatorEconomicsAnalysis } from "@/app/economics/operatorEconomicsAnalysis";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { createAccountTokenForTests } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { billingRoutes } from "./registerBillingRoutes";
import { applySupporterPurchaseFactsInTx } from "./supporterRecords";

const monthlyProduct = "dev.happier.app.plus.monthly";
const yearlyProduct = "dev.happier.app.plus.yearly";
const auth = "Bearer supporter-transfer-chain-fixture";
const polarKey = Buffer.from("supporter-transfer-chain-polar-fixture");
const env = {
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 90, supporter: null, teams: null,
        plans: [{
            id: "plus", name: "Plus",
            limits: { sessionRetentionDays: 365, subagentRetentionDays: 30,
                toolOutputRetentionDays: null, pinnedSessions: 4, artifactStorageBytes: null },
            prices: [
                { interval: "month", amountMinor: 400, currency: "usd", storeProductId: monthlyProduct },
                { interval: "year", amountMinor: 4000, currency: "usd", storeProductId: yearlyProduct },
            ],
        }],
    }),
    POLAR_ACCESS_TOKEN: "polar_oat_test",
    POLAR_WEBHOOK_SECRET: `whsec_${polarKey.toString("base64")}`,
    REVENUECAT_SECRET_KEY: "fixture",
    REVENUECAT_WEBHOOK_AUTH: auth,
};

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-supporter-transfer-chain-", initAuth: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

function createStore({
    snapshots = new Map<string, object>(),
    registerBilling = billingRoutes,
    beforeSubscriberRead,
}: {
    snapshots?: Map<string, object>;
    registerBilling?: typeof billingRoutes;
    beforeSubscriberRead?: () => Promise<void>;
} = {}) {
    const app = createAuthenticatedTestApp({ authentication: "real" });
    const polarSubscriptions = new Map<string, object>();
    const polarOrders = new Map<string, object>();
    registerAccountPlanRoute(app);
    registerBilling(app, {
        env,
        fetchImpl: async (input) => {
            const url = new URL(String(input));
            if (url.hostname === "api.polar.sh") {
                const ref = url.searchParams.get("metadata[reference_id]") ?? "";
                const map = url.pathname === "/v1/subscriptions/" ? polarSubscriptions : polarOrders;
                const item = map.get(ref);
                return Response.json({ items: item ? [item] : [], pagination: { total_count: item ? 1 : 0, max_page: 1 } });
            }
            const snapshot = snapshots.get(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
            await beforeSubscriberRead?.();
            return snapshot ? Response.json({ subscriber: snapshot }) : new Response(null, { status: 404 });
        },
    });
    const send = async (event: Record<string, unknown>, status = 200) => {
        const response = await app.inject({
            method: "POST", url: "/v1/billing/revenuecat", headers: { authorization: auth },
            payload: { event: { environment: "PRODUCTION", is_family_share: false, ...event } },
        });
        expect(response.statusCode, response.body).toBe(status);
        return response;
    };
    return { app, snapshots, send, polarSubscriptions, polarOrders };
}

function subscriber(product: string, original: Date, start: Date, end: Date, refunded = false) {
    return {
        entitlements: { plus: { product_identifier: product } },
        subscriptions: { [product]: {
            purchase_date: start.toISOString(), original_purchase_date: original.toISOString(),
            expires_date: end.toISOString(), store: "app_store", is_sandbox: false,
            refunded_at: refunded ? start.toISOString() : null,
        } },
        non_subscriptions: {},
    };
}

function receipt(product: string, original: string, transactionId: string, start: Date, end: Date, price: number) {
    return {
        product_id: product, store: "APP_STORE", original_transaction_id: original, transaction_id: transactionId,
        purchased_at_ms: start.getTime(), expiration_at_ms: end.getTime(), event_timestamp_ms: start.getTime(),
        price_in_purchased_currency: price, currency: "USD", entitlement_ids: ["plus"],
    };
}

it.each([
    { order: "March then January", refundOrder: [2, 0] as const },
    { order: "January then March", refundOrder: [0, 2] as const },
])("keeps the transferred grant dated to the paid February renewal after refunding $order", async ({ refundOrder }) => {
    const from = await db.account.create({ data: { publicKey: randomUUID() } });
    const to = await db.account.create({ data: { publicKey: randomUUID() } });
    const periods = [
        new Date("2026-01-15T00:00:00Z"),
        new Date("2026-02-15T00:00:00Z"),
        new Date("2026-03-15T00:00:00Z"),
        new Date("2026-04-15T00:00:00Z"),
    ] as const;
    const original = randomUUID();
    const transactions = [original, randomUUID(), randomUUID()] as const;
    const unrelated = randomUUID();
    const subscriptions = [
        receipt(monthlyProduct, original, transactions[0], periods[0], periods[1], 4),
        receipt(monthlyProduct, original, transactions[1], periods[1], periods[2], 4),
        receipt(monthlyProduct, original, transactions[2], periods[2], periods[3], 4),
    ] as const;
    const { app, snapshots, send } = createStore();
    const record = (accountId: string) => db.supporterRecord.findUniqueOrThrow({ where: { accountId } });
    const refund = async (month: 0 | 1 | 2) => {
        await send({
            ...subscriptions[month], id: `${transactions[month]}:refund`, type: "CANCELLATION", app_user_id: to.id,
            event_timestamp_ms: Date.now(), price_in_purchased_currency: -4, cancel_reason: "CUSTOMER_SUPPORT",
        });
    };

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(periods[0]);
        snapshots.set(from.id, subscriber(monthlyProduct, periods[0], periods[0], periods[1]));
        await send({ ...subscriptions[0], id: transactions[0], type: "INITIAL_PURCHASE", app_user_id: from.id });
        const { number } = await record(from.id);

        vi.setSystemTime(periods[1]);
        snapshots.set(from.id, subscriber(monthlyProduct, periods[0], periods[1], periods[2]));
        await send({ ...subscriptions[1], id: transactions[1], type: "RENEWAL", app_user_id: from.id });
        const february = await db.billingRevenueEntry.findFirstOrThrow({
            where: { provider: "revenuecat", externalId: transactions[1] },
        });
        expect(february).toMatchObject({
            accountId: from.id, nativeReferralChain: `APP_STORE:${original}`, providerTransactionId: transactions[1],
        });

        const unrelatedAt = new Date("2026-02-20T00:00:00Z");
        vi.setSystemTime(unrelatedAt);
        await send({
            ...receipt(monthlyProduct, unrelated, unrelated, unrelatedAt, periods[2], 4),
            id: unrelated, type: "INITIAL_PURCHASE", app_user_id: from.id,
        });

        snapshots.delete(from.id);
        snapshots.set(to.id, subscriber(monthlyProduct, periods[0], periods[1], periods[2]));
        await send({ type: "TRANSFER", transferred_from: [from.id], transferred_to: [to.id] });
        expect(await record(to.id)).toMatchObject({ number, grantedAt: periods[0], revokedAt: null });

        vi.setSystemTime(periods[2]);
        snapshots.set(to.id, subscriber(monthlyProduct, periods[0], periods[2], periods[3]));
        await send({ ...subscriptions[2], id: transactions[2], type: "RENEWAL", app_user_id: to.id });
        for (const month of refundOrder) {
            if (month === 2) snapshots.set(to.id, subscriber(monthlyProduct, periods[0], periods[2], periods[3], true));
            await refund(month);
        }
        expect(await record(to.id)).toMatchObject({ number, grantedAt: periods[1], revokedAt: null });

        await refund(1);
        expect(await record(to.id)).toMatchObject({ number, revokedAt: expect.any(Date) });

        vi.setSystemTime(new Date(periods[2].getTime() + 1));
        snapshots.set(to.id, subscriber(monthlyProduct, periods[0], periods[2], periods[3]));
        await send({
            ...subscriptions[2], id: `${transactions[2]}:reversal`, type: "REFUND_REVERSED", app_user_id: to.id,
            event_timestamp_ms: Date.now(),
        });
        expect(await record(to.id)).toMatchObject({ number, grantedAt: periods[2], revokedAt: null });
    } finally {
        vi.useRealTimers();
        await app.close();
    }
}, 120_000);

it("keeps a Supporter number after a yearly refund when an earlier own renewal has no stored chain", async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID() } });
    const original = randomUUID();
    const retainedTransaction = randomUUID();
    const refundedTransaction = randomUUID();
    const first = new Date("2024-01-15T00:00:00Z");
    const retained = new Date("2025-01-15T00:00:00Z");
    const refunded = new Date("2026-01-15T00:00:00Z");
    const expires = new Date("2027-01-15T00:00:00Z");
    const { app, send } = createStore();
    const record = () => db.supporterRecord.findUniqueOrThrow({ where: { accountId: account.id } });
    const latest = receipt(yearlyProduct, original, refundedTransaction, refunded, expires, 40);
    const applyFacts = (isRefunded: boolean) => {
        const correction = isRefunded ? {
            storeReceiptCorrected: true,
            correctionSubscription: { store: "APP_STORE", originalTransactionId: original },
        } : {};
        return inTx(tx => applySupporterPurchaseFactsInTx(tx, {
            accountId: account.id, code: null, now: new Date(), ...correction,
            facts: {
                earned: !isRefunded, revoked: isRefunded, recurringActive: !isRefunded, kind: "plan",
                firstPurchaseAt: refunded,
                refundedPeriodStarts: isRefunded ? [refunded.getTime()] : [],
                storeReceiptRanges: [{ store: "APP_STORE", latestTransactionId: null, productId: yearlyProduct, firstPurchaseAt: first, latestPurchaseAt: refunded }],
            },
        }));
    };

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(retained);
        await send({
            ...receipt(yearlyProduct, original, retainedTransaction, retained, refunded, 40),
            id: retainedTransaction, type: "RENEWAL", app_user_id: account.id,
        });
        const earlier = await db.billingRevenueEntry.findFirstOrThrow({
            where: { provider: "revenuecat", externalId: retainedTransaction },
        });
        expect(earlier).toMatchObject({ providerTransactionId: retainedTransaction, nativeReferralChain: null });

        vi.setSystemTime(refunded);
        await send({ ...latest, id: refundedTransaction, type: "RENEWAL", app_user_id: account.id });
        // The current native catalog derives monthly plans only. Exercise the record owner with yearly facts.
        await applyFacts(false);
        const granted = await record();
        expect(granted).toMatchObject({ number: expect.any(Number), grantedAt: refunded, revokedAt: null });

        await send({
            ...latest, id: `${refundedTransaction}:refund`, type: "CANCELLATION", app_user_id: account.id,
            price_in_purchased_currency: -40, cancel_reason: "CUSTOMER_SUPPORT",
        });
        await applyFacts(true);
        expect(await record()).toMatchObject({ number: granted.number, grantedAt: retained, revokedAt: null });
    } finally {
        vi.useRealTimers();
        await app.close();
    }
}, 120_000);

type TransferDates = readonly [Date, Date, Date, Date];
type Store = "APP_STORE" | "PLAY_STORE";

function transferFixture(dates: TransferDates = [
        new Date("2026-01-15T00:00:00Z"),
        new Date("2026-02-15T00:00:00Z"),
        new Date("2026-03-15T00:00:00Z"),
        new Date("2026-04-15T00:00:00Z"),
    ], provider: Store = "APP_STORE") {
    const { app, snapshots, send, polarSubscriptions, polarOrders } = createStore();
    const transactions = [randomUUID(), randomUUID(), randomUUID()] as const;
    const snapshot = (month: 0 | 1 | 2, refunded = false, cancelled = false) => {
        const value = subscriber(monthlyProduct, dates[0], dates[month], dates[month + 1]!, refunded);
        Object.assign(value.subscriptions[monthlyProduct]!, {
            store: provider.toLowerCase(), store_transaction_id: transactions[month],
        });
        if (cancelled) Object.assign(value.subscriptions[monthlyProduct]!, { unsubscribe_detected_at: dates[month].toISOString() });
        return value;
    };
    const notice = async (type: "INITIAL_PURCHASE" | "RENEWAL" | "CANCELLATION" | "REFUND_REVERSED", month: 0 | 1 | 2, accountId: string) => {
        const refund = type === "CANCELLATION";
        const transaction = transactions[month];
        await send({
            ...receipt(monthlyProduct, transactions[0], transaction, dates[month], dates[month + 1]!, refund ? -4 : 4),
            store: provider, id: transaction + ":" + type, type, app_user_id: accountId, event_timestamp_ms: Date.now(),
            ...(refund ? { cancel_reason: "CUSTOMER_SUPPORT" } : {}),
        });
    };
    const buy = async (month: 0 | 1 | 2, accountId: string) => {
        vi.setSystemTime(dates[month]);
        snapshots.set(accountId, snapshot(month));
        await notice(month === 0 ? "INITIAL_PURCHASE" : "RENEWAL", month, accountId);
    };
    const transfer = (from: string, to: string, status = 200) =>
        send({ type: "TRANSFER", transferred_from: [from], transferred_to: [to] }, status);
    const restore = async (id: string) => {
        const token = await createAccountTokenForTests(id, { kind: "account", authority: "present_user" });
        const response = await app.inject({
            method: "POST", url: "/v1/billing/refresh", headers: { authorization: "Bearer " + token }, payload: {},
        });
        expect(response.statusCode, response.body).toBe(200);
    };
    const record = (accountId: string) => db.supporterRecord.findUnique({ where: { accountId } });
    const cash = () => db.billingRevenueEntry.findMany({
        where: { providerTransactionId: { in: [...transactions] } }, orderBy: { id: "asc" },
        select: { accountId: true, grossCents: true, netCents: true, relatedEntryId: true },
    });
    return { app, snapshots, send, snapshot, dates, transactions, buy, notice, transfer, restore, record, cash,
        polarSubscriptions, polarOrders };
}

async function newTransferAccounts() {
    const account = () => db.account.create({ data: { publicKey: randomUUID() }, select: { id: true } });
    return Promise.all([account(), account()]);
}

it.each(["Restore first", "notice first"])("preserves February subscriber history on a return transfer with %s", async order => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        await store.buy(0, a.id);
        const original = await store.record(a.id);
        vi.setSystemTime(new Date("2026-02-10T00:00:00Z"));
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(0));
        await store.transfer(a.id, b.id);
        await store.buy(1, b.id);
        vi.setSystemTime(new Date("2026-03-10T00:00:00Z"));
        const february = async () => {
            const report = await readOperatorEconomicsAnalysis({ view: "byPlan", fromDay: "2026-02-01", toDay: "2026-04-01" }, env);
            if (report.view !== "byPlan") throw new Error("Expected analysis by plan");
            return {
                month: report.subscriptions?.months.find(row => row.month === "2026-02"),
                csv: buildOperatorEconomicsGroupCsv(report).split("\n").filter(line => line.includes(",2026-02,account,")),
            };
        };
        const before = await february();
        const cash = await store.cash();
        expect(cash).toHaveLength(2);
        store.snapshots.delete(b.id);
        store.snapshots.set(a.id, store.snapshot(1));
        if (order === "Restore first") await store.restore(a.id);
        await store.transfer(b.id, a.id);
        await store.transfer(b.id, a.id);
        await store.restore(a.id);

        expect(await store.cash()).toEqual(cash);
        expect(await store.record(b.id)).toBeNull();
        expect(await store.record(a.id)).toMatchObject({ number: original?.number, revokedAt: null });
        expect(await february()).toEqual(before);
        expect(await db.planSubscriberPeriod.findMany({
            where: { subjectId: a.id }, orderBy: { recordedMonth: "asc" },
        })).toMatchObject([
            { startedMonth: "2026-01", endedMonth: "2026-02" },
            { startedMonth: "2026-03", endedMonth: null },
        ]);
    } finally {
        vi.useRealTimers();
        await store.app.close();
    }
}, 120_000);

it.each(["refund", "renewal", "expiry", "second transfer"] as const)(
    "settles the original Supporter number when %s precedes transfer delivery",
    async scenario => {
        const [a, b] = await newTransferAccounts();
        const store = transferFixture();
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            await store.buy(0, a.id);
            const original = await store.record(a.id);
            let from = a.id;
            let to = b.id;
            if (scenario !== "renewal") await store.buy(1, from);
            if (scenario === "second transfer") {
                await store.buy(2, from);
                await store.notice("CANCELLATION", 0, from);
                expect(await store.record(from)).toMatchObject({ grantedAt: store.dates[1] });
                store.snapshots.delete(from);
                store.snapshots.set(to, store.snapshot(2));
                await store.transfer(from, to);
                expect(await store.record(to)).toMatchObject({ number: original?.number, grantedAt: store.dates[1] });
                [from, to] = [to, from];
            }
            const latestMonth = scenario === "renewal" ? 0 : scenario === "second transfer" ? 2 : 1;
            vi.setSystemTime(new Date(store.dates[latestMonth + 1]!.getTime() - 86_400_000));
            store.snapshots.delete(from);
            store.snapshots.set(to, store.snapshot(latestMonth, false, scenario === "expiry"));
            await store.restore(to);
            const provisional = await store.record(to);
            expect(provisional?.number).toBeGreaterThan(original!.number!);
            if (scenario === "refund") {
                vi.setSystemTime(new Date("2026-03-14T01:00:00Z"));
                store.snapshots.set(to, store.snapshot(1, true));
                await store.notice("CANCELLATION", 1, to);
                expect(await store.record(to)).toMatchObject({ grantedAt: store.dates[0], revokedAt: null });
            }
            if (scenario === "renewal") await store.buy(1, to);
            if (scenario === "expiry") vi.setSystemTime(store.dates[2]);
            const cash = await store.cash();
            expect(cash).toHaveLength(scenario === "second transfer" ? 4 : scenario === "refund" ? 3 : 2);
            if (scenario === "refund") {
                expect(cash.filter(entry => entry.grossCents < 0)).toEqual([
                    { accountId: from, grossCents: -400, netCents: -400, relatedEntryId: expect.any(String) },
                ]);
            }
            await store.transfer(from, to);
            await store.transfer(from, to);
            await store.restore(to);

            expect(await store.cash()).toEqual(cash);
            expect(await store.record(from)).toBeNull();
            expect(await store.record(to)).toMatchObject({
                number: original?.number, grantedAt: store.dates[scenario === "second transfer" ? 1 : 0], revokedAt: null,
                recurringActive: scenario === "renewal" || scenario === "second transfer",
            });
            const wall = await store.app.inject("/v1/supporters/public");
            expect(wall.statusCode, wall.body).toBe(200);
            expect(wall.json().entries).not.toContainEqual(expect.objectContaining({ number: provisional?.number }));
            if (scenario === "expiry") {
                expect(await db.planSubscriberPeriod.findMany({ where: { subjectId: to } }))
                    .toMatchObject([{ startedMonth: "2026-03", endedMonth: "2026-03" }]);
                expect(await db.account.findUniqueOrThrow({ where: { id: to } })).toMatchObject({ planEndsAt: store.dates[2], planRenews: false });
            }
        } finally {
            vi.useRealTimers();
            await store.app.close();
        }
    }, 120_000,
);

it("withdraws the last paid period after its refund is sent to the former holder", async () => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        await store.buy(0, a.id);
        const original = await store.record(a.id);
        await store.buy(1, a.id);
        vi.setSystemTime(new Date("2026-03-01T00:00:00Z"));
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(1));
        await store.transfer(a.id, b.id);
        await store.restore(b.id);
        const independent = randomUUID();
        const otherDate = new Date("2026-02-01T00:00:00Z");
        await store.send({
            ...receipt(monthlyProduct, independent, independent, otherDate, store.dates[2], 4),
            id: independent, type: "INITIAL_PURCHASE", app_user_id: a.id,
        });
        store.snapshots.set(b.id, store.snapshot(1, true));
        await store.notice("CANCELLATION", 1, b.id);
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, revokedAt: null });
        vi.setSystemTime(new Date("2026-03-02T00:00:00Z"));
        await store.notice("CANCELLATION", 0, a.id);
        const refundedCash = await store.cash();
        expect(refundedCash).toHaveLength(4);
        expect(refundedCash.every(entry => entry.accountId === a.id)).toBe(true);
        expect(refundedCash.reduce((total, entry) => total + entry.netCents, 0)).toBe(0);
        await store.restore(b.id);
        expect(await store.cash()).toEqual(refundedCash);
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, revokedAt: expect.any(Date) });
        const wall = await store.app.inject("/v1/supporters/public");
        expect(wall.statusCode, wall.body).toBe(200);
        expect(wall.json().entries).not.toContainEqual(expect.objectContaining({ number: original?.number }));

        vi.setSystemTime(new Date("2026-03-03T00:00:00Z"));
        store.snapshots.set(b.id, store.snapshot(1));
        await store.notice("REFUND_REVERSED", 1, b.id);
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[1], revokedAt: null });
        const reversedCash = await store.cash();
        expect(reversedCash).toHaveLength(5);
        expect(reversedCash.every(entry => entry.accountId === a.id)).toBe(true);
        expect(reversedCash.reduce((total, entry) => total + entry.netCents, 0)).toBe(400);
    } finally {
        vi.useRealTimers();
        await store.app.close();
    }
}, 120_000);

function day(value: string) {
    return new Date(value + "T00:00:00Z");
}

function periodDates(first: string, second: string, third: string, fourth: string): TransferDates {
    return [day(first), day(second), day(third), day(fourth)];
}

async function transferReadback(from: string, to: string, fromDay: string, toDay: string) {
    const accounts = { subjectId: { in: [from, to] }, subjectKind: "account" };
    const [periods, occupancy, report] = await Promise.all([
        db.planSubscriberPeriod.findMany({ where: accounts, orderBy: [{ recordedMonth: "asc" }, { subjectId: "asc" }] }),
        db.planSubscriberOccupancy.findMany({ where: accounts, orderBy: [{ subjectId: "asc" }, { planId: "asc" }] }),
        readOperatorEconomicsAnalysis({ view: "byPlan", fromDay, toDay }, env),
    ]);
    if (report.view !== "byPlan") throw new Error("Expected analysis by plan");
    return { periods, occupancy, months: report.subscriptions?.months ?? [],
        csv: buildOperatorEconomicsGroupCsv(report).trimEnd().split(/\r?\n/) };
}

type TransferReadback = Awaited<ReturnType<typeof transferReadback>>;

function plusCounts({ months }: TransferReadback) {
    return months.map(({ plans }) => {
        const plus = plans.find(plan => plan.subject === "account" && plan.planId === "plus");
        return plus ? [plus.started, plus.ended, plus.paying] : [0, 0, 0];
    });
}

function expectSubscriberCounts(readback: TransferReadback, baseline: TransferReadback, expected: number[][]) {
    const baselineCounts = plusCounts(baseline);
    const prior = new Map(baseline.months.map(({ month }, index) => [month, baselineCounts[index]!]));
    const counts = plusCounts(readback);
    expect(counts.map((row, i) => {
        const previous = prior.get(readback.months[i]!.month);
        return row.map((value, j) => value - (previous?.[j] ?? 0));
    })).toEqual(expected);
    const csvRows = readback.csv.filter(row => row.startsWith("plus,") && row.includes(",account,"));
    expect(csvRows.map(row => row.split(",").slice(-3).map(Number))).toEqual(counts.filter(row => row.some(Boolean)));
    expect(csvRows.map(row => row.split(",").at(-5))).toEqual(
        readback.months.filter((_, index) => counts[index]?.some(Boolean)).map(row => row.month),
    );
}

async function accountHeaders(id: string) {
    const token = await createAccountTokenForTests(id, { kind: "account", authority: "present_user" });
    return { authorization: "Bearer " + token };
}

it("moves the original number to the surviving paid renewal when a former holder receives a refund before transfer", async () => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture(periodDates("2025-06-11", "2025-07-11", "2025-08-11", "2025-09-11"));
    const readback = () => transferReadback(a.id, b.id, "2025-06-01", "2025-09-01");
    const wall = async () => (await store.app.inject("/v1/supporters/public")).json().entries;
    const plan = async (id: string) => (await store.app.inject({ url: "/v1/account/plan", headers: await accountHeaders(id) })).json();
    const setRing = async (id: string) => {
        const response = await store.app.inject({ method: "PUT", url: "/v1/account/supporter/ring",
            headers: await accountHeaders(id), payload: { visible: true } });
        expect(response.statusCode, response.body).toBe(200);
    };
    vi.stubEnv("HAPPIER_PLANS__CONFIG", env.HAPPIER_PLANS__CONFIG);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(day("2025-08-12"));
        const baseline = await readback();
        await store.buy(0, a.id);
        const original = await store.record(a.id);
        await setRing(a.id);
        await store.buy(1, a.id);
        await store.buy(2, a.id);
        await store.notice("CANCELLATION", 0, a.id);
        expect(await store.record(a.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[1] });

        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(2));
        await store.restore(b.id);
        await setRing(b.id);
        const provisional = await store.record(b.id);
        expect(provisional).toMatchObject({ grantedAt: store.dates[2], number: expect.any(Number) });
        vi.setSystemTime(day("2025-08-12"));
        await store.notice("CANCELLATION", 1, a.id);
        expect(await store.record(a.id)).toMatchObject({ grantedAt: store.dates[1], revokedAt: null });

        const cash = await store.cash();
        expect(cash).toHaveLength(5);
        expect(cash.map(row => row.grossCents).sort((a, b) => a - b)).toEqual([-400, -400, 400, 400, 400]);
        expect(cash.every(row => row.accountId === a.id)).toBe(true);
        const before = await readback();
        await store.transfer(a.id, b.id);
        const settled = await readback();
        expect(await store.record(a.id)).toBeNull();
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[2], revokedAt: null });
        expect(settled.occupancy).toEqual(before.occupancy);
        expect(settled.periods).toEqual(before.periods.map(row => row.subjectId === b.id ? { ...row, startedMonth: "2025-08" } : row));
        expectSubscriberCounts(before, baseline, [[2, 0, 2], [0, 0, 2], [0, 1, 1]]);
        expectSubscriberCounts(settled, baseline, [[1, 0, 1], [0, 0, 1], [1, 1, 1]]);
        await store.transfer(a.id, b.id);
        await store.restore(b.id);
        expect(await store.cash()).toEqual(cash);
        expect(await readback()).toEqual(settled);
        expect(await db.supporterRecord.findUnique({ where: { code: `retired-number:${provisional?.number}` } }))
            .toMatchObject({ number: provisional?.number, accountId: null, revokedAt: expect.any(Date) });
        expect(await wall()).toContainEqual(expect.objectContaining({ number: original?.number }));
        expect(await wall()).not.toContainEqual(expect.objectContaining({ number: provisional?.number }));
        expect(await plan(a.id)).toMatchObject({ supporterRing: false, supporter: { active: false, number: null } });
        expect(await plan(b.id)).toMatchObject({ supporterRing: true,
            supporter: { active: true, number: original?.number, since: store.dates[2].getTime() } });

        vi.setSystemTime(day("2025-08-13"));
        store.snapshots.set(b.id, store.snapshot(2, true));
        await store.notice("CANCELLATION", 2, b.id);
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, revokedAt: expect.any(Date) });
        expect((await store.cash()).reduce((sum, row) => sum + row.netCents, 0)).toBe(0);
        vi.setSystemTime(day("2025-08-14"));
        store.snapshots.set(b.id, store.snapshot(2));
        await store.notice("REFUND_REVERSED", 2, b.id);
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[2], revokedAt: null });
        expect((await store.cash()).reduce((sum, row) => sum + row.netCents, 0)).toBe(400);
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        await store.app.close();
    }
}, 120_000);

it.each([
    { order: "arrives later", dates: periodDates("2025-10-19", "2025-11-19", "2025-12-19", "2026-01-19") },
    { order: "is a zero-price renewal", dates: periodDates("2024-09-10", "2024-10-10", "2024-11-10", "2024-12-10") },
    { order: "belongs to another chain", dates: periodDates("2025-02-20", "2025-03-20", "2025-04-20", "2025-05-20") },
] as const)("reconciles an observed renewal whose receipt $order", async ({ order, dates }) => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture(dates, "PLAY_STORE");
    const readback = () => transferReadback(a.id, b.id, dates[0].toISOString().slice(0, 10), dates[3].toISOString().slice(0, 10));
    const account = (id: string) => db.account.findUniqueOrThrow({
        where: { id }, select: { plan: true, planEndsAt: true, planRenews: true, supporterRing: true },
    });
    const setRing = async (id: string) => {
        const response = await store.app.inject({ method: "PUT", url: "/v1/account/supporter/ring",
            headers: await accountHeaders(id), payload: { visible: true } });
        expect(response.statusCode, response.body).toBe(200);
    };
    const plan = async (id: string) => (await store.app.inject({ url: "/v1/account/plan", headers: await accountHeaders(id) })).json();
    const paidReceipt = (original: string, price: number) => store.send({
        ...receipt(monthlyProduct, original, store.transactions[2], dates[2], dates[3], price),
        store: "PLAY_STORE", id: randomUUID(), type: "RENEWAL", app_user_id: b.id,
    });
    const unmatched = order === "belongs to another chain";
    const zeroPrice = order === "is a zero-price renewal";
    vi.stubEnv("HAPPIER_PLANS__CONFIG", env.HAPPIER_PLANS__CONFIG);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(dates[2]);
        const baseline = await readback();
        await store.buy(0, a.id);
        const original = await store.record(a.id);
        await setRing(a.id);
        await store.buy(1, a.id);
        await store.notice("CANCELLATION", 0, a.id);
        expect(await store.record(a.id)).toMatchObject({ number: original?.number, grantedAt: dates[1] });

        vi.setSystemTime(dates[2]);
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(2));
        await store.restore(b.id);
        await setRing(b.id);
        const provisional = await store.record(b.id);
        expect(provisional).toMatchObject({ number: expect.any(Number), grantedAt: dates[2] });
        expect(await account(a.id)).toMatchObject({ plan: "plus", planRenews: true, supporterRing: true });

        if (unmatched) {
            const unrelated = randomUUID();
            await paidReceipt(unrelated, 4);
            expect(await db.billingRevenueEntry.findFirstOrThrow({ where: { providerTransactionId: store.transactions[2] } }))
                .toMatchObject({ nativeReferralChain: `PLAY_STORE:${unrelated}` });
        } else if (zeroPrice) {
            await paidReceipt(store.transactions[0], 0);
        }

        const before = await readback();
        const cash = await store.cash();
        expect(cash).toHaveLength(unmatched ? 4 : 3);
        expect(cash.filter(row => row.accountId === a.id).map(row => row.netCents).sort((a, b) => a - b)).toEqual([-400, 400, 400]);
        const first = await store.transfer(a.id, b.id, unmatched ? 200 : 502);
        if (!unmatched) expect(first.json()).toEqual({ error: "provider_unavailable" });
        expect(await account(a.id)).toMatchObject({ planRenews: false, supporterRing: true });
        expect(await account(b.id)).toMatchObject({ plan: "plus", planEndsAt: dates[3], supporterRing: true });
        expect(await store.record(a.id)).toMatchObject({ number: original?.number, grantedAt: dates[1] });
        expect(await store.record(b.id)).toMatchObject({ number: provisional?.number, grantedAt: dates[2] });
        expect(await store.cash()).toEqual(cash);
        const settled = await readback();
        const month = dates[2].toISOString().slice(0, 7);
        expect(settled.periods).toEqual(before.periods.map(row => row.subjectId === a.id
            ? { ...row, endedMonth: month }
            : { ...row, startedMonth: month }));
        expect(settled.occupancy).toEqual([{ subjectKind: "account", subjectId: b.id, planId: "plus", endsAt: dates[3] }]);
        expectSubscriberCounts(settled, baseline, [[1, 0, 1], [0, 0, 1], [1, 1, 1]]);

        if (order === "arrives later") {
            await store.notice("RENEWAL", 2, b.id);
            expect(await store.record(a.id)).toMatchObject({ number: original?.number });
            const bookedCash = await store.cash();
            expect(bookedCash.filter(row => row.accountId === b.id)).toMatchObject([{ grossCents: 400 }]);
            expect(bookedCash.filter(row => row.accountId === a.id)).toEqual(cash);
            const booked = await readback();
            expect(booked).toMatchObject({
                periods: settled.periods, occupancy: settled.occupancy, months: settled.months,
            });
            expectSubscriberCounts(booked, baseline, [[1, 0, 1], [0, 0, 1], [1, 1, 1]]);
            await store.transfer(a.id, b.id);
            expect(await store.record(a.id)).toBeNull();
            expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: dates[1] });
            expect(await plan(a.id)).toMatchObject({ supporterRing: false, supporter: { active: false, number: null } });
            expect(await plan(b.id)).toMatchObject({ supporterRing: true, supporter: { active: true, number: original?.number } });
            expect(await readback()).toEqual(booked);

            const grant = await store.record(b.id);
            await store.transfer(a.id, b.id);
            expect(await store.record(a.id)).toBeNull();
            expect(await store.record(b.id)).toEqual(grant);
            expect(await store.cash()).toEqual(bookedCash);
            expect(await readback()).toEqual(booked);
        } else {
            const source = await account(a.id);
            const recipient = await account(b.id);
            const grants = [await store.record(a.id), await store.record(b.id)];
            await store.transfer(a.id, b.id, zeroPrice ? 502 : 200);
            expect([await account(a.id), await account(b.id)]).toEqual([source, recipient]);
            expect([await store.record(a.id), await store.record(b.id)]).toEqual(grants);
            expect(await store.cash()).toEqual(cash);
            expect(await readback()).toEqual(settled);
        }
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        await store.app.close();
    }
}, 120_000);

it.each([
    { order: "with the source still open", refreshSource: false, ownedPolar: false },
    { order: "after the source's own Polar subscription ends", refreshSource: true, ownedPolar: true },
])(
    "settles subscriber periods $order", async ({ refreshSource, ownedPolar }) => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture(periodDates("2023-08-15", "2023-09-15", "2023-10-15", "2023-11-15"), "PLAY_STORE");
    const readback = () => transferReadback(a.id, b.id, "2023-08-01", "2023-10-01");
    const polarEnd = day("2023-09-01");
    const customer = `cus_${randomUUID()}`;
    const product = { metadata: { happier_kind: "plus" } };
    const metadata = { reference_id: a.id };
    const subscription = {
        id: `sub_${randomUUID()}`, status: "active", recurring_interval: "month", customer_id: customer,
        current_period_end: polarEnd.toISOString(), started_at: day("2023-08-20").toISOString(),
        ended_at: null as string | null, metadata, product,
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(day("2023-09-01"));
        const baseline = await readback();
        await store.buy(0, a.id);
        const original = await store.record(a.id);
        if (ownedPolar) {
            store.polarSubscriptions.set(a.id, subscription);
            store.polarOrders.set(a.id, {
                id: `ord_${randomUUID()}`, status: "paid", customer_id: customer, created_at: subscription.started_at,
                subscription_id: subscription.id, billing_reason: "subscription_create", paid: true,
                net_amount: 400, currency: "usd", metadata, product,
            });
            vi.setSystemTime(day("2023-08-20"));
            await store.restore(a.id);
        }
        vi.setSystemTime(day("2023-08-31"));
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(0));
        await store.restore(b.id);
        const cash = await store.cash();
        expect(cash).toMatchObject([{ accountId: a.id, grossCents: 400 }]);
        vi.setSystemTime(day("2023-09-01"));
        const before = await readback();
        expect(before.periods).toEqual(expect.arrayContaining([
            expect.objectContaining({ subjectId: b.id, startedMonth: "2023-08", recordedMonth: "2023-08", endedMonth: null }),
        ]));
        expectSubscriberCounts(before, baseline, [[2, 0, 2], [0, 0, 2]]);
        if (refreshSource) {
            if (ownedPolar) Object.assign(subscription, { status: "canceled", ended_at: polarEnd.toISOString() });
            await store.restore(a.id);
            expect((await readback()).periods.find(row => row.subjectId === a.id)).toMatchObject({ endedMonth: "2023-09" });
        }
        await store.transfer(a.id, b.id);
        const settled = await readback();
        expect(await store.cash()).toEqual(cash);
        expect(settled.occupancy).toEqual(before.occupancy.filter(row => row.subjectId === b.id));
        expectSubscriberCounts(settled, baseline, ownedPolar ? [[2, 0, 2], [0, 1, 1]] : [[2, 1, 1], [0, 0, 1]]);
        expect(settled.periods).toEqual(before.periods.map(row => row.subjectId === a.id
            ? { ...row, endedMonth: ownedPolar ? "2023-09" : "2023-08" } : row));
        await store.transfer(a.id, b.id);
        await store.restore(b.id);
        expect(await store.cash()).toEqual(cash);
        expect(await readback()).toEqual(settled);
        if (ownedPolar) {
            expect(await store.record(a.id)).toMatchObject({ number: original?.number });
        } else {
            expect(await store.record(a.id)).toBeNull();
            expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[0] });
        }
    } finally {
        vi.useRealTimers();
        await store.app.close();
    }
}, 120_000);

it("keeps an overlapping owned Polar period when the same plan is restored from the Store", async () => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture(periodDates("2024-01-17", "2024-02-17", "2024-06-17", "2024-07-17"));
    const readback = () => transferReadback(a.id, b.id, "2024-01-01", "2024-06-01");
    const polarStart = day("2024-02-29");
    const polarEnd = day("2024-07-01");
    const customer = `cus_${randomUUID()}`;
    const product = { metadata: { happier_kind: "plus" } };
    const metadata = { reference_id: b.id };
    const subscription = {
        id: `sub_${randomUUID()}`, status: "active", recurring_interval: "month", customer_id: customer,
        current_period_end: polarEnd.toISOString(), started_at: polarStart.toISOString(), ended_at: null,
        cancel_at_period_end: false, metadata, product,
    };
    store.polarSubscriptions.set(b.id, subscription);
    store.polarOrders.set(b.id, {
        id: `ord_${randomUUID()}`, status: "paid", customer_id: customer, created_at: polarStart.toISOString(),
        subscription_id: subscription.id, billing_reason: "subscription_create", paid: true, net_amount: 400, currency: "usd",
        metadata, product,
    });
    vi.stubEnv("HAPPIER_PLANS__CONFIG", env.HAPPIER_PLANS__CONFIG);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(day("2024-05-05"));
        const baseline = await readback();
        await store.buy(0, a.id);
        await store.buy(1, a.id);
        vi.setSystemTime(day("2024-03-01"));
        await store.restore(b.id);
        const ownNumber = (await store.record(b.id))?.number;
        expect(ownNumber).toEqual(expect.any(Number));
        const ownedPeriod = (await readback()).periods.find(row => row.subjectId === b.id);
        expect(ownedPeriod).toMatchObject({ startedMonth: "2024-02", recordedMonth: "2024-03", endedMonth: null });

        vi.setSystemTime(day("2024-05-05"));
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(1));
        await store.restore(b.id);
        await store.transfer(a.id, b.id);
        await store.transfer(a.id, b.id);
        await store.restore(b.id);
        const plan = await store.app.inject({ url: "/v1/account/plan", headers: await accountHeaders(b.id) });
        expect(plan.statusCode, plan.body).toBe(200);
        expect(plan.json()).toMatchObject({ plan: { source: "polar", endsAt: polarEnd.getTime() },
            supporter: { active: true, number: ownNumber } });
        const settled = await readback();
        expect(settled.occupancy).toEqual([{ subjectKind: "account", subjectId: b.id, planId: "plus", endsAt: polarEnd }]);
        expectSubscriberCounts(settled, baseline, [[1, 0, 1], [1, 0, 2], [0, 0, 2], [0, 0, 2], [0, 1, 1]]);
        expect(settled.periods).toEqual(expect.arrayContaining([
            ownedPeriod,
            expect.objectContaining({ subjectId: a.id, startedMonth: "2024-01", endedMonth: "2024-05" }),
        ]));
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        await store.app.close();
    }
}, 120_000);

it("keeps the source counted while a second Store purchase remains there", async () => {
    const [a, b] = await newTransferAccounts();
    const [c] = await newTransferAccounts();
    const store = transferFixture(periodDates("2023-08-15", "2023-09-15", "2023-10-15", "2023-11-15"), "PLAY_STORE");
    const readback = () => transferReadback(a.id, b.id, "2023-08-01", "2023-10-01");
    const otherPurchase = subscriber(monthlyProduct, day("2023-08-20"), day("2023-08-20"), day("2023-09-20"));
    vi.stubEnv("HAPPIER_PLANS__CONFIG", env.HAPPIER_PLANS__CONFIG);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        await store.buy(0, a.id);
        vi.setSystemTime(day("2023-08-31"));
        store.snapshots.set(b.id, store.snapshot(0));
        await store.restore(b.id);
        store.snapshots.set(a.id, otherPurchase);
        await store.restore(a.id);
        const plan = await store.app.inject({ url: "/v1/account/plan", headers: await accountHeaders(a.id) });
        expect(plan.statusCode, plan.body).toBe(200);
        expect(plan.json()).toMatchObject({ plan: { source: "app_store", endsAt: day("2023-09-20").getTime() } });

        vi.setSystemTime(day("2023-09-01"));
        store.snapshots.delete(a.id);
        store.snapshots.set(c.id, otherPurchase);
        await store.restore(c.id);
        await store.restore(a.id);
        const before = await readback();
        expect(before.periods).toEqual(expect.arrayContaining([
            expect.objectContaining({ subjectId: a.id, planId: "plus", endedMonth: "2023-09", endedByChange: false }),
            expect.objectContaining({ subjectId: b.id, planId: "plus", recordedMonth: "2023-08" }),
        ]));
        await store.transfer(a.id, b.id);
        expect((await readback()).periods).toEqual(before.periods);
        await store.transfer(a.id, c.id);
        expect((await readback()).periods).toEqual(before.periods);
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        await store.app.close();
    }
}, 120_000);

it("preserves an earlier closed Polar period when the Store notice arrives before Restore", async () => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture(periodDates("2024-01-17", "2024-02-17", "2024-03-17", "2024-06-17"));
    const readback = () => transferReadback(a.id, b.id, "2024-01-01", "2024-06-01");
    const polarStart = new Date("2024-02-29T23:59:00Z");
    const polarEnd = day("2024-04-01");
    const customer = `cus_${randomUUID()}`;
    const product = { metadata: { happier_kind: "plus" } };
    const metadata = { reference_id: b.id };
    const subscription = {
        id: `sub_${randomUUID()}`, status: "active", recurring_interval: "month", customer_id: customer,
        current_period_end: polarEnd.toISOString(), started_at: polarStart.toISOString(), ended_at: null,
        cancel_at_period_end: false, metadata, product,
    };
    store.polarSubscriptions.set(b.id, subscription);
    store.polarOrders.set(b.id, {
        id: `ord_${randomUUID()}`, status: "paid", customer_id: customer, created_at: polarStart.toISOString(),
        subscription_id: subscription.id, billing_reason: "subscription_create", paid: true, net_amount: 400, currency: "usd",
        metadata, product,
    });
    const polarNotice = async () => {
        const body = JSON.stringify({ type: "subscription.updated", data: subscription });
        const id = randomUUID();
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = createHmac("sha256", polarKey).update(`${id}.${timestamp}.${body}`).digest("base64");
        const response = await store.app.inject({ method: "POST", url: "/v1/billing/polar", payload: body,
            headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp,
                "webhook-signature": `v1,${signature}` } });
        expect(response.statusCode, response.body).toBe(200);
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        vi.setSystemTime(day("2024-05-05"));
        const baseline = await readback();
        await store.buy(0, a.id);
        await store.buy(1, a.id);
        vi.setSystemTime(day("2024-03-01"));
        await polarNotice();
        const polarNumber = (await store.record(b.id))?.number;
        expect(polarNumber).toEqual(expect.any(Number));
        await store.buy(2, a.id);
        vi.setSystemTime(polarEnd);
        Object.assign(subscription, { status: "canceled", ended_at: polarEnd.toISOString() });
        await polarNotice();

        vi.setSystemTime(day("2024-05-05"));
        const before = await readback();
        const old = before.periods.find(row => row.subjectId === b.id);
        expect(old).toMatchObject({ startedMonth: "2024-02", recordedMonth: "2024-03", endedMonth: "2024-04" });
        expectSubscriberCounts(before, baseline, [[1, 0, 1], [1, 0, 2], [0, 0, 2], [0, 1, 1], [0, 0, 1]]);
        const cash = async () => db.billingRevenueEntry.findMany({ where: { accountId: { in: [a.id, b.id] } }, orderBy: { id: "asc" } });
        const money = await cash();
        expect(money).toHaveLength(4);
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(2));
        await store.transfer(a.id, b.id);
        const settled = await readback();
        expect(await cash()).toEqual(money);
        expect(settled.occupancy).toEqual([{ subjectKind: "account", subjectId: b.id, planId: "plus", endsAt: store.dates[3] }]);
        expect(settled.periods).toHaveLength(3);
        expect(settled.periods).toEqual(expect.arrayContaining([
            old,
            expect.objectContaining({ subjectId: a.id, startedMonth: "2024-01", endedMonth: "2024-05" }),
            expect.objectContaining({ subjectId: b.id, startedMonth: "2024-05", recordedMonth: "2024-05", endedMonth: null }),
        ]));
        expectSubscriberCounts(settled, baseline, [[1, 0, 1], [1, 0, 2], [0, 0, 2], [0, 1, 1], [1, 1, 1]]);
        await store.restore(b.id);
        await store.transfer(a.id, b.id);
        expect(await cash()).toEqual(money);
        expect(await readback()).toEqual(settled);
        expect(await store.record(b.id)).toMatchObject({ number: polarNumber, revokedAt: null });
    } finally {
        vi.useRealTimers();
        await store.app.close();
    }
}, 120_000);

it.each(["outbound first", "return first"])("keeps the original number when both transfer notices arrive after the return, %s", async order => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture(periodDates("2024-08-15", "2024-09-15", "2024-10-15", "2024-11-15"));
    vi.stubEnv("HAPPIER_PLANS__CONFIG", env.HAPPIER_PLANS__CONFIG);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        await store.buy(0, a.id);
        const original = await store.record(a.id);
        expect(original?.number).toEqual(expect.any(Number));
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(0));
        await store.restore(b.id);
        const provisional = await store.record(b.id);
        expect(provisional?.number).toBeGreaterThan(original!.number!);
        store.snapshots.delete(b.id);
        store.snapshots.set(a.id, store.snapshot(0));
        await store.restore(a.id);
        const outbound = () => store.transfer(a.id, b.id);
        const returns = () => store.transfer(b.id, a.id);
        const notices = order === "outbound first" ? [outbound, returns] : [returns, outbound];
        for (const deliver of [...notices, ...notices]) await deliver();
        await store.restore(a.id);

        const plan = await store.app.inject({ url: "/v1/account/plan", headers: await accountHeaders(a.id) });
        expect(plan.statusCode, plan.body).toBe(200);
        expect(plan.json()).toMatchObject({ supporter: { active: true, number: original?.number, since: store.dates[0].getTime() } });
        expect(await store.record(a.id)).toMatchObject({ code: original?.code });
        expect(await store.record(b.id)).toBeNull();
        expect(await db.supporterRecord.findUnique({ where: { code: `retired-number:${provisional?.number}` } }))
            .toMatchObject({ accountId: null, number: provisional?.number, revokedAt: expect.any(Date) });
        expect((await store.app.inject("/v1/supporters/public")).json().entries)
            .toContainEqual(expect.objectContaining({ number: original?.number }));
        expect(await store.cash()).toMatchObject([{ accountId: a.id, grossCents: 400 }]);
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        await store.app.close();
    }
}, 120_000);

it.each([
    { order: "Restore first", restoreFirst: true, lateRefund: false },
    { order: "notice first", restoreFirst: false, lateRefund: false },
    { order: "Restore first and a later refund", restoreFirst: true, lateRefund: true },
    { order: "notice first and a later refund", restoreFirst: false, lateRefund: true },
])("dates the moved number to the first still-paid receipt with $order", async ({ restoreFirst, lateRefund }) => {
    const [a, b] = await newTransferAccounts();
    const store = transferFixture(periodDates("2025-06-11", "2025-07-11", "2025-08-11", "2025-09-11"));
    vi.stubEnv("HAPPIER_PLANS__CONFIG", env.HAPPIER_PLANS__CONFIG);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        await store.buy(0, a.id);
        const original = await store.record(a.id);
        expect(original?.number).toEqual(expect.any(Number));
        await store.buy(1, a.id);
        await store.buy(2, a.id);
        vi.setSystemTime(day("2025-08-12"));
        store.snapshots.delete(a.id);
        store.snapshots.set(b.id, store.snapshot(2));
        if (restoreFirst) {
            await store.restore(b.id);
            const ring = await store.app.inject({ method: "PUT", url: "/v1/account/supporter/ring",
                headers: await accountHeaders(b.id), payload: { visible: true } });
            expect(ring.statusCode, ring.body).toBe(200);
        }
        if (lateRefund) {
            await store.transfer(a.id, b.id);
            await store.restore(b.id);
            expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[0] });
        }
        await store.notice("CANCELLATION", 0, a.id);
        if (lateRefund) {
            expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[0] });
            await store.restore(b.id);
            expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[1] });
        }
        const cash = await store.cash();
        expect(cash.map(row => row.grossCents).sort((a, b) => a - b)).toEqual([-400, 400, 400, 400]);
        expect(cash.every(row => row.accountId === a.id)).toBe(true);
        await store.transfer(a.id, b.id);
        await store.transfer(a.id, b.id);
        await store.restore(b.id);
        expect(await store.cash()).toEqual(cash);
        expect(await store.record(a.id)).toBeNull();
        const plan = await store.app.inject({ url: "/v1/account/plan", headers: await accountHeaders(b.id) });
        expect(plan.statusCode, plan.body).toBe(200);
        expect(plan.json()).toMatchObject({ supporterRing: restoreFirst,
            supporter: { active: true, number: original?.number, since: store.dates[1].getTime() } });
        expect(await store.record(b.id)).toMatchObject({ grantedAt: store.dates[1], revokedAt: null });
        if (lateRefund) {
            expect(cash.reduce((sum, entry) => sum + entry.netCents, 0)).toBe(800);
            const wall = await store.app.inject("/v1/supporters/public");
            expect(wall.statusCode, wall.body).toBe(200);
            const entries = wall.json().entries as { number: number }[];
            expect(entries.filter(entry => entry.number === original?.number)).toHaveLength(1);
        }

        vi.setSystemTime(day("2025-08-13"));
        await store.notice("CANCELLATION", 1, a.id);
        store.snapshots.set(b.id, store.snapshot(2, true));
        await store.notice("CANCELLATION", 2, b.id);
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, revokedAt: expect.any(Date) });
        vi.setSystemTime(day("2025-08-14"));
        store.snapshots.set(b.id, store.snapshot(2));
        await store.notice("REFUND_REVERSED", 2, b.id);
        expect(await store.record(b.id)).toMatchObject({ number: original?.number, grantedAt: store.dates[2], revokedAt: null });
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        await store.app.close();
    }
}, 120_000);

describe("Store transfer across Homes", () => {
    let registerBilling: typeof billingRoutes;
    let closeReplica: (() => Promise<void>) | undefined;

    beforeAll(async () => {
        // Use the real routes with a separate request queue and client on the same disposable database.
        vi.resetModules();
        const replicaDb = await import("@/storage/db");
        const provider = process.env.HAPPIER_DB_PROVIDER;
        if (provider === "postgres") replicaDb.initDbPostgres();
        else if (provider === "mysql") await replicaDb.initDbMysql();
        else await replicaDb.initDbSqlite();
        closeReplica = replicaDb.shutdownDbClient;
        const { auth: replicaAuth } = await import("@/app/auth/auth");
        await replicaAuth.init();
        ({ billingRoutes: registerBilling } = await import("./registerBillingRoutes"));
    }, 120_000);

    afterAll(async () => { await closeReplica?.(); });

    it.each(["source", "destination"] as const)("replays the whole Store transfer after a newer %s refresh", async side => {
        const [a, b] = await newTransferAccounts();
        const store = transferFixture();
        vi.stubEnv("HAPPIER_PLANS__CONFIG", env.HAPPIER_PLANS__CONFIG);
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            await store.buy(0, a.id);
            const original = await store.record(a.id);
            expect(original?.number).toEqual(expect.any(Number));
            const sourceRing = await store.app.inject({ method: "PUT", url: "/v1/account/supporter/ring",
                headers: await accountHeaders(a.id), payload: { visible: true } });
            expect(sourceRing.statusCode, sourceRing.body).toBe(200);
            const cash = await store.cash();
            expect(cash).toMatchObject([{ accountId: a.id, grossCents: 400, netCents: 400 }]);

            store.snapshots.delete(a.id);
            store.snapshots.set(b.id, store.snapshot(0));
            await store.restore(b.id);
            const provisional = await store.record(b.id);
            expect(provisional?.number).toBeGreaterThan(original!.number!);

            const reading = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            const replica = createStore({
                snapshots: store.snapshots,
                registerBilling,
                beforeSubscriberRead: async () => {
                    reading.resolve();
                    await release.promise;
                },
            });
            const event = { type: "TRANSFER", transferred_from: [a.id], transferred_to: [b.id] };
            const plan = async (id: string) => {
                const response = await store.app.inject({ url: "/v1/account/plan", headers: await accountHeaders(id) });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const readback = () => Promise.all([
                plan(a.id), plan(b.id), store.record(a.id), store.record(b.id),
                transferReadback(a.id, b.id, "2026-01-01", "2026-04-01"),
            ]);
            try {
                const delivery = replica.app.inject({
                    method: "POST", url: "/v1/billing/revenuecat", headers: { authorization: auth },
                    payload: { event: { environment: "PRODUCTION", is_family_share: false, ...event } },
                });
                let before;
                try {
                    await Promise.race([reading.promise, delivery.then(() => { throw new Error("Transfer returned before reading the Store"); })]);
                    await store.restore(side === "source" ? a.id : b.id);
                    before = await readback();
                } finally {
                    release.resolve();
                    await delivery;
                }
                const response = await delivery;
                expect(response.statusCode, response.body).toBe(502);
                expect(response.json()).toEqual({ error: "provider_unavailable" });
                expect(await readback()).toEqual(before);
                expect(await store.cash()).toEqual(cash);

                await replica.send(event);
                await replica.send(event);
                expect(await store.record(a.id)).toBeNull();
                expect(await store.record(b.id)).toMatchObject({ number: original?.number, revokedAt: null });
                expect(await plan(a.id)).toMatchObject({ supporterRing: false, supporter: { active: false, number: null } });
                expect(await plan(b.id)).toMatchObject({
                    plan: { id: "plus", source: "app_store" }, supporter: { active: true, number: original?.number },
                });
                expect(await db.supporterRecord.findUnique({ where: { code: `retired-number:${provisional?.number}` } }))
                    .toMatchObject({ accountId: null, number: provisional?.number, revokedAt: expect.any(Date) });
                const wall = await store.app.inject("/v1/supporters/public");
                expect(wall.statusCode, wall.body).toBe(200);
                const entries = wall.json().entries as { number: number }[];
                expect(entries.filter(entry => entry.number === original?.number)).toHaveLength(1);
                expect(entries).not.toContainEqual(expect.objectContaining({ number: provisional?.number }));
                expect(await store.cash()).toEqual(cash);
            } finally {
                await replica.app.close();
            }
        } finally {
            vi.useRealTimers();
            vi.unstubAllEnvs();
            await store.app.close();
        }
    }, 120_000);
});
