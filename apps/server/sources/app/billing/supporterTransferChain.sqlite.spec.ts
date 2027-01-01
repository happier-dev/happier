import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { buildOperatorEconomicsGroupCsv } from "@/app/economics/operatorEconomicsCsv";
import { readOperatorEconomicsAnalysis } from "@/app/economics/operatorEconomicsAnalysis";
import { createAccountTokenForTests } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { billingRoutes } from "./registerBillingRoutes";
import { applySupporterPurchaseFactsInTx } from "./supporterRecords";

const monthlyProduct = "dev.happier.app.plus.monthly";
const yearlyProduct = "dev.happier.app.plus.yearly";
const auth = "Bearer supporter-transfer-chain-fixture";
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
    REVENUECAT_SECRET_KEY: "fixture",
    REVENUECAT_WEBHOOK_AUTH: auth,
};

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-supporter-transfer-chain-", initAuth: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

function createStore() {
    const snapshots = new Map<string, object>();
    const app = createAuthenticatedTestApp({ authentication: "real" });
    billingRoutes(app, {
        env,
        fetchImpl: async (input) => {
            const url = new URL(String(input));
            const snapshot = snapshots.get(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
            return snapshot ? Response.json({ subscriber: snapshot }) : new Response(null, { status: 404 });
        },
    });
    const send = async (event: Record<string, unknown>) => {
        const response = await app.inject({
            method: "POST", url: "/v1/billing/revenuecat", headers: { authorization: auth },
            payload: { event: { environment: "PRODUCTION", is_family_share: false, ...event } },
        });
        expect(response.statusCode, response.body).toBe(200);
    };
    return { app, snapshots, send };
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

function transferFixture() {
    const { app, snapshots, send } = createStore();
    const dates = [
        new Date("2026-01-15T00:00:00Z"),
        new Date("2026-02-15T00:00:00Z"),
        new Date("2026-03-15T00:00:00Z"),
        new Date("2026-04-15T00:00:00Z"),
    ] as const;
    const transactions = [randomUUID(), randomUUID(), randomUUID()] as const;
    const snapshot = (month: 0 | 1 | 2, refunded = false, cancelled = false) => {
        const value = subscriber(monthlyProduct, dates[0], dates[month], dates[month + 1]!, refunded);
        Object.assign(value.subscriptions[monthlyProduct]!, { store_transaction_id: transactions[month] });
        if (cancelled) Object.assign(value.subscriptions[monthlyProduct]!, { unsubscribe_detected_at: dates[month].toISOString() });
        return value;
    };
    const notice = async (type: "INITIAL_PURCHASE" | "RENEWAL" | "CANCELLATION" | "REFUND_REVERSED", month: 0 | 1 | 2, accountId: string) => {
        const refund = type === "CANCELLATION";
        const transaction = transactions[month];
        await send({
            ...receipt(monthlyProduct, transactions[0], transaction, dates[month], dates[month + 1]!, refund ? -4 : 4),
            id: transaction + ":" + type, type, app_user_id: accountId, event_timestamp_ms: Date.now(),
            ...(refund ? { cancel_reason: "CUSTOMER_SUPPORT" } : {}),
        });
    };
    const buy = async (month: 0 | 1 | 2, accountId: string) => {
        vi.setSystemTime(dates[month]);
        snapshots.set(accountId, snapshot(month));
        await notice(month === 0 ? "INITIAL_PURCHASE" : "RENEWAL", month, accountId);
    };
    const transfer = (from: string, to: string) =>
        send({ type: "TRANSFER", transferred_from: [from], transferred_to: [to] });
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
    return { app, snapshots, send, snapshot, dates, buy, notice, transfer, restore, record, cash };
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
