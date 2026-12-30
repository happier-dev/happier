import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    BILLING_RECONCILE_PAGE_SIZE,
    readDueAccountBillingIds,
    readDueLocalPlanGrantAccountIds,
    writeProviderPlanCandidatesInTx,
    type DiscoveredPolarAccountProduct,
} from "./providerPlanCandidates";

function topLevelSelectsTable(sql: string, tableName: string): boolean {
    let topLevel = "";
    let depth = 0;
    for (const ch of sql) {
        if (ch === "(") depth += 1;
        else if (ch === ")") depth = Math.max(0, depth - 1);
        else if (depth === 0) topLevel += ch;
    }
    const pattern = new RegExp(
        `^\\s*SELECT\\b[\\s\\S]*?\\bFROM\\s+(?:[\`"]?main[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?![A-Za-z0-9_])`,
        "i",
    );
    return pattern.test(topLevel);
}

async function explainQueryPlan(sql: string): Promise<string[]> {
    const placeholderCount = (sql.match(/\?/g) ?? []).length;
    const dummyParams = Array.from({ length: placeholderCount }, () => 1);
    const rows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
        `EXPLAIN QUERY PLAN ${sql}`,
        ...dummyParams,
    );
    return rows.map((row) => row.detail);
}

async function collectAsync(iterable: AsyncIterable<string>): Promise<string[]> {
    const result: string[] = [];
    for await (const item of iterable) result.push(item);
    return result;
}

/** Canonical pre-rewrite Prisma OR specification for local plan-grant parity checks. */
async function readCanonicalLocalGrantReferenceIds(now: Date, lastScan?: Date): Promise<string[]> {
    const rows = await db.account.findMany({
        where: {
            OR: [
                {
                    planGrants: {
                        some: {
                            revokedAt: null,
                            startsAt: { lte: now, ...(lastScan ? { gt: lastScan } : {}) },
                            OR: [{ endsAt: null }, { endsAt: { gt: now } }],
                        },
                    },
                },
                { planSource: "manual", planEndsAt: { lte: now }, planGrants: { some: {} } },
            ],
        },
        orderBy: { id: "asc" },
        select: { id: true },
    });
    return rows.map((row) => row.id);
}

describe("PDH2-BILLING-INDEX: Billing reconciliation avoids correlated-OR full Account scans (SQLite)", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-pdh2-billing-idx-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
        });
    }, 600_000);

    afterEach(async () => {
        observedStatements.length = 0;
        if (!harness) return;
        await harness.resetDbTables([
            () => db.planSubscriberOccupancy.deleteMany(),
            () => db.planGrant.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("avoids scanning 500 aged free Accounts when zero PlanGrants exist", async () => {
        const now = new Date("2026-12-17T12:00:00.000Z");
        const agedFree: Prisma.AccountCreateManyInput[] = Array.from({ length: 500 }, (_, i) => ({
            publicKey: `aged-free-${i}-${randomUUID()}`,
            encryptionMode: "plain",
            createdAt: new Date(now.getTime() - (60 + (i % 240)) * 86_400_000),
        }));
        for (const chunk of portableQueryChunks({ values: agedFree, bindingsPerValue: 3 })) {
            await db.account.createMany({ data: [...chunk] });
        }

        observedStatements.length = 0;
        const dueLocal = await collectAsync(readDueLocalPlanGrantAccountIds(now));
        expect(dueLocal).toEqual([]);
        const localAccountSelects = observedStatements.filter((sql) => topLevelSelectsTable(sql, "Account"));
        expect(localAccountSelects).toEqual([]);

        observedStatements.length = 0;
        const dueBilling = await collectAsync(readDueAccountBillingIds(now, false));
        expect(dueBilling).toEqual([]);
        const billingAccountSelects = observedStatements.filter((sql) => topLevelSelectsTable(sql, "Account"));
        for (const sql of billingAccountSelects) {
            expect(sql).not.toMatch(/[`"]?PlanGrant[`"]?(?![A-Za-z0-9_])/i);
            const plan = await explainQueryPlan(sql);
            const badScans = plan.filter((detail) => /\bSCAN\b.*\bAccount\b/i.test(detail));
            expect(badScans, `Unexpected Account SCAN:\nSQL: ${sql}\nPLAN:\n${plan.join("\n")}`).toEqual([]);
        }
    });

    it("seeks Account and PlanGrant indexes on an aged ledger (before & after ANALYZE) with exact canonical & discovered Polar parity", async () => {
        const now = new Date("2026-12-17T12:00:00.000Z");
        const aged = new Date("2026-06-01T00:00:00.000Z");
        const earlier = new Date("2026-12-10T00:00:00.000Z");
        const past = new Date("2026-12-16T00:00:00.000Z");
        const recentStart = new Date("2026-12-17T11:00:00.000Z");
        const lastScan = new Date("2026-12-17T10:00:00.000Z");
        const future = new Date("2027-01-17T00:00:00.000Z");

        // 500 aged free/lapsed accounts representing the ~98% non-paying ledger majority.
        const agedFree: Prisma.AccountCreateManyInput[] = Array.from({ length: 500 }, (_, i) => ({
            publicKey: `ledger-free-${i}-${randomUUID()}`,
            encryptionMode: "plain",
            createdAt: new Date(aged.getTime() + i * 3_600_000),
        }));
        for (const chunk of portableQueryChunks({ values: agedFree, bindingsPerValue: 3 })) {
            await db.account.createMany({ data: [...chunk] });
        }

        // Mixed-case & punctuation sibling IDs to prove binary collation isolation and zero cross-case leakage.
        const paidDue = await db.account.create({
            data: {
                id: "Acc.Bill_Case-A",
                publicKey: randomUUID(),
                encryptionMode: "plain",
                plan: "plus",
                planSource: "polar",
                planEndsAt: past,
            },
        });
        const paidCurrentMatchingPolar = await db.account.create({
            data: {
                id: "acc.bill_case-a",
                publicKey: randomUUID(),
                encryptionMode: "plain",
                plan: "plus",
                planSource: "polar",
                planEndsAt: future,
            },
        });
        await inTx((tx) =>
            writeProviderPlanCandidatesInTx(
                tx,
                paidCurrentMatchingPolar.id,
                [{ planId: "plus", source: "polar", endsAt: future, renews: true, voiceBillingBlocked: false, interval: "month", subscriptionId: "sub-plus" }],
                true,
                undefined,
                { terms: [], paid: { plan: null, endedAt: null }, now: new Date() },
            ),
        );

        const paidPolarSwitched = await db.account.create({
            data: {
                id: "Acc_Switch-01",
                publicKey: randomUUID(),
                encryptionMode: "plain",
                plan: "plus",
                planSource: "polar",
                planEndsAt: future,
            },
        });
        await inTx((tx) =>
            writeProviderPlanCandidatesInTx(
                tx,
                paidPolarSwitched.id,
                [{ planId: "plus", source: "polar", endsAt: future, renews: true, voiceBillingBlocked: false, interval: "month" }],
                true,
                undefined,
                { terms: [], paid: { plan: null, endedAt: null }, now: new Date() },
            ),
        );

        const newCheckoutDiscovered = await db.account.create({
            data: {
                id: "acc_switch-01",
                publicKey: randomUUID(),
                encryptionMode: "plain",
            },
        });

        const activeGrant = await db.account.create({
            data: { id: "Acc.Grant-Active", publicKey: randomUUID(), encryptionMode: "plain" },
        });
        await db.planGrant.create({
            data: {
                accountId: activeGrant.id,
                planId: "plus",
                source: "manual",
                startsAt: recentStart,
                endsAt: future,
            },
        });

        const expiredManual = await db.account.create({
            data: {
                id: "acc.grant-active",
                publicKey: randomUUID(),
                encryptionMode: "plain",
                plan: "plus",
                planSource: "manual",
                planEndsAt: past,
            },
        });
        await db.planGrant.create({
            data: {
                accountId: expiredManual.id,
                planId: "plus",
                source: "manual",
                startsAt: earlier,
                endsAt: past,
            },
        });
        await inTx((tx) =>
            writeProviderPlanCandidatesInTx(
                tx,
                expiredManual.id,
                [{ planId: "plus", source: "polar", endsAt: future, renews: true, voiceBillingBlocked: false }],
                true,
                undefined,
                { terms: [], paid: { plan: null, endedAt: null }, now: new Date() },
            ),
        );

        const revokedGrantOnly = await db.account.create({
            data: { id: "Acc:Revoked_Only", publicKey: randomUUID(), encryptionMode: "plain" },
        });
        await db.planGrant.create({
            data: {
                accountId: revokedGrantOnly.id,
                planId: "plus",
                source: "manual",
                startsAt: earlier,
                endsAt: future,
                revokedAt: past,
            },
        });

        const discoverPaidAccounts = async () => ({
            planProducts: [
                { productId: "prod_plus_m", planId: "plus", interval: "month" as const },
                { productId: "prod_pro_m", planId: "pro", interval: "month" as const },
            ],
            accounts: new Map<string, DiscoveredPolarAccountProduct[]>([
                [paidCurrentMatchingPolar.id, [{ productId: "prod_plus_m", planId: "plus", interval: "month", subscriptionId: "sub-plus", renews: true, voiceBillingBlocked: false }]],
                [paidPolarSwitched.id, [{ productId: "prod_pro_m", planId: "pro", interval: "month", subscriptionId: "sub-pro", renews: true, voiceBillingBlocked: false }]],
                [newCheckoutDiscovered.id, [{ productId: "prod_plus_m", planId: "plus", interval: "month", subscriptionId: "sub-plus", renews: true, voiceBillingBlocked: false }]],
            ]),
        });

        const expectedLocalFull = await readCanonicalLocalGrantReferenceIds(now);
        const expectedLocalIncremental = await readCanonicalLocalGrantReferenceIds(now, lastScan);

        for (const phase of ["before-analyze", "after-analyze"] as const) {
            if (phase === "after-analyze") {
                await db.$executeRawUnsafe("ANALYZE");
            }

            // 1. Full local plan grant scan
            observedStatements.length = 0;
            const dueLocal = await collectAsync(readDueLocalPlanGrantAccountIds(now));
            expect(new Set(dueLocal), `${phase}: dueLocal set parity`).toEqual(new Set(expectedLocalFull));
            expect(dueLocal.length, `${phase}: dueLocal zero duplicates`).toBe(expectedLocalFull.length);
            const localAccountSelects = observedStatements.filter((sql) => topLevelSelectsTable(sql, "Account"));
            for (const sql of localAccountSelects) {
                expect(sql, `${phase}: local Account select must not correlate PlanGrant`).not.toMatch(
                    /[`"]?PlanGrant[`"]?(?![A-Za-z0-9_])/i,
                );
                const plan = await explainQueryPlan(sql);
                const badScans = plan.filter((detail) => /\bSCAN\b.*\bAccount\b/i.test(detail));
                expect(badScans, `${phase}: unexpected Account SCAN in local grant scan:\nSQL: ${sql}\nPLAN:\n${plan.join("\n")}`).toEqual([]);
            }

            // 2. Incremental local plan grant scan with lastScan
            const dueLocalIncremental = await collectAsync(readDueLocalPlanGrantAccountIds(now, lastScan));
            expect(new Set(dueLocalIncremental), `${phase}: incremental dueLocal parity`).toEqual(
                new Set(expectedLocalIncremental),
            );
            expect(dueLocalIncremental.length, `${phase}: incremental dueLocal zero duplicates`).toBe(
                expectedLocalIncremental.length,
            );

            // 3. Account billing reconciliation sweep (including discovered Polar product matching/switching/new checkout)
            observedStatements.length = 0;
            const dueBilling = await collectAsync(readDueAccountBillingIds(now, false, discoverPaidAccounts));
            const expectedBillingIds = new Set([
                paidDue.id,
                paidPolarSwitched.id,
                newCheckoutDiscovered.id,
                activeGrant.id,
                expiredManual.id,
                revokedGrantOnly.id,
            ]);
            expect(new Set(dueBilling), `${phase}: dueBilling exact set`).toEqual(expectedBillingIds);
            expect(dueBilling.length, `${phase}: dueBilling zero duplicates`).toBe(expectedBillingIds.size);
            expect(dueBilling, `${phase}: unchanged matching Polar account must stay skipped`).not.toContain(
                paidCurrentMatchingPolar.id,
            );

            const billingAccountSelects = observedStatements.filter((sql) => topLevelSelectsTable(sql, "Account"));
            expect(billingAccountSelects.length, `${phase}: expected indexed Account reads`).toBeGreaterThanOrEqual(1);
            let sawPlanIndexSeek = false;
            for (const sql of billingAccountSelects) {
                expect(sql, `${phase}: billing Account select must not correlate PlanGrant`).not.toMatch(
                    /[`"]?PlanGrant[`"]?(?![A-Za-z0-9_])/i,
                );
                const plan = await explainQueryPlan(sql);
                const badScans = plan.filter((detail) => /\bSCAN\b.*\bAccount\b/i.test(detail));
                expect(badScans, `${phase}: unexpected Account SCAN in billing sweep:\nSQL: ${sql}\nPLAN:\n${plan.join("\n")}`).toEqual([]);
                if (plan.some((detail) => /Account_plan_planEndsAt_idx/.test(detail))) {
                    sawPlanIndexSeek = true;
                }
            }
            expect(sawPlanIndexSeek, `${phase}: expected Account_plan_planEndsAt_idx seek`).toBe(true);
        }
    });

    it("preserves exact keyset pagination and collation ordering across >BILLING_RECONCILE_PAGE_SIZE paid Accounts", async () => {
        const now = new Date("2026-12-17T12:00:00.000Z");
        const past = new Date("2026-12-16T00:00:00.000Z");
        const totalPaid = BILLING_RECONCILE_PAGE_SIZE + 12;
        const plans = ["Plus", "plus", "pro", "Team_A", "team-a"] as const;

        const paidRows: Prisma.AccountCreateManyInput[] = Array.from({ length: totalPaid }, (_, i) => ({
            id: `${i % 2 === 0 ? "Acc" : "acc"}.Page_${String(i).padStart(4, "0")}-${i % 3 === 0 ? "X" : "x"}`,
            publicKey: `mp-${i}-${randomUUID()}`,
            encryptionMode: "plain",
            plan: plans[i % plans.length]!,
            planSource: "polar",
            planEndsAt: past,
        }));
        for (const chunk of portableQueryChunks({ values: paidRows, bindingsPerValue: 6 })) {
            await db.account.createMany({ data: [...chunk] });
        }

        await db.$executeRawUnsafe("ANALYZE");
        observedStatements.length = 0;
        const dueBilling = await collectAsync(readDueAccountBillingIds(now, false));

        expect(dueBilling.length).toBe(totalPaid);
        expect(new Set(dueBilling)).toEqual(new Set(paidRows.map((row) => row.id!)));

        const paidAccountSelects = observedStatements.filter((sql) => topLevelSelectsTable(sql, "Account"));
        expect(paidAccountSelects.length).toBeGreaterThanOrEqual(2);
        for (const sql of paidAccountSelects) {
            expect(sql).not.toMatch(/[`"]?PlanGrant[`"]?(?![A-Za-z0-9_])/i);
            const plan = await explainQueryPlan(sql);
            const badScans = plan.filter((detail) => /\bSCAN\b.*\bAccount\b/i.test(detail));
            expect(badScans, `Unexpected Account SCAN on multi-page keyset:\nSQL: ${sql}\nPLAN:\n${plan.join("\n")}`).toEqual([]);
        }
    });
});
