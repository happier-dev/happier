import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { applyPostgresMigrations } from "../../../scripts/prismaMigrations";
import { openPgliteMigrationSession, type PgliteMigrationSession } from "../../../scripts/pgliteMigrationSession";
import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { DriverStatement } from "@/storage/prismaDriverAdapters";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";

import {
    BILLING_RECONCILE_PAGE_SIZE,
    readDueAccountBillingIds,
    readDueLocalPlanGrantAccountIds,
    writeProviderPlanCandidatesInTx,
    type DiscoveredPolarAccountProduct,
} from "./providerPlanCandidates";

type PlanNode = {
    "Node Type": string;
    "Index Name"?: string;
    "Relation Name"?: string;
    "Index Cond"?: string;
    "Actual Rows"?: number;
    "Rows Removed by Filter"?: number;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

function topLevelSelectsTable(sql: string, tableName: string): boolean {
    let topLevel = "";
    let depth = 0;
    for (const ch of sql) {
        if (ch === "(") depth += 1;
        else if (ch === ")") depth = Math.max(0, depth - 1);
        else if (depth === 0) topLevel += ch;
    }
    const pattern = new RegExp(
        `^\\s*SELECT\\b[\\s\\S]*?\\bFROM\\s+(?:["\`]?public["\`]?\\.)?["\`]?${tableName}["\`]?(?![A-Za-z0-9_])`,
        "i",
    );
    return pattern.test(topLevel);
}

async function collectAsync(iterable: AsyncIterable<string>): Promise<string[]> {
    const result: string[] = [];
    for await (const item of iterable) result.push(item);
    return result;
}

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

describe("PDH2-BILLING-INDEX: Billing reconciliation PostgreSQL (PGlite) EXPLAIN, collation & aged ledger", () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "happier-pdh2-billing-idx-pg-"));
        const databaseDir = join(root, "pglite");
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), "prisma/migrations") });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
        });
        session = await openPgliteMigrationSession(process.env, { purpose: "billing-reconcile-index-seek-pglite" });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPY_DB_PROVIDER: "postgres",
            DATABASE_URL: session.databaseUrl,
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 600_000);

    afterEach(async () => {
        captureActive = false;
        captured.length = 0;
        await db.planSubscriberOccupancy.deleteMany();
        await db.planGrant.deleteMany();
        await db.simpleCache.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it("proves non-empty plan range seek and (plan, id) keyset stepping across PostgreSQL collations including und-x-icu", async () => {
        const colls = await db.$queryRawUnsafe<Array<{ collname: string }>>(
            `SELECT collname FROM pg_collation
             WHERE collname IN ('C', 'POSIX', 'en_US', 'en_US.utf8', 'ucs_basic', 'und-x-icu')
             ORDER BY collname`,
        );
        const collNames = colls.map((row) => row.collname);
        expect(collNames).toEqual(expect.arrayContaining(["C", "und-x-icu"]));

        const testTuples = [
            { plan: "Plus", id: "Acc.Case-A" },
            { plan: "Plus", id: "acc.case-a" },
            { plan: "plus", id: "Acc_Case-1" },
            { plan: "plus", id: "acc_case-1" },
            { plan: "pro", id: "Acc:01" },
            { plan: "pro", id: "acc:01" },
            { plan: "team-a", id: "Team.1" },
            { plan: "Team_A", id: "team.1" },
        ];

        for (const coll of collNames) {
            const qColl = `"${coll.replace(/"/g, '""')}"`;
            // 1. Every non-empty plan matches plan > '' under this collation.
            const valuesSql = testTuples
                .map(({ plan, id }) => `('${plan}', '${id}')`)
                .join(", ");
            const ordered = await db.$queryRawUnsafe<Array<{ plan: string; id: string }>>(
                `SELECT plan, id FROM (VALUES ${valuesSql}) AS t(plan, id)
                 WHERE plan COLLATE ${qColl} > ''
                 ORDER BY plan COLLATE ${qColl} ASC, id COLLATE ${qColl} ASC`,
            );
            expect(ordered.length, `collation=${coll}: plan > '' must retain all non-empty plans`).toBe(testTuples.length);

            // 2. Keyset stepping page-by-page (page size = 3) visits every tuple exactly once in collation order.
            const paged: Array<{ plan: string; id: string }> = [];
            let cursor: { plan: string; id: string } | undefined;
            for (let guard = 0; guard < 10; guard += 1) {
                const page = cursor
                    ? await db.$queryRawUnsafe<Array<{ plan: string; id: string }>>(
                        `SELECT plan, id FROM (VALUES ${valuesSql}) AS t(plan, id)
                         WHERE plan COLLATE ${qColl} >= $1
                           AND (plan COLLATE ${qColl} > $1 OR (plan COLLATE ${qColl} = $1 AND id COLLATE ${qColl} > $2))
                         ORDER BY plan COLLATE ${qColl} ASC, id COLLATE ${qColl} ASC
                         LIMIT 3`,
                        cursor.plan,
                        cursor.id,
                    )
                    : await db.$queryRawUnsafe<Array<{ plan: string; id: string }>>(
                        `SELECT plan, id FROM (VALUES ${valuesSql}) AS t(plan, id)
                         WHERE plan COLLATE ${qColl} > ''
                         ORDER BY plan COLLATE ${qColl} ASC, id COLLATE ${qColl} ASC
                         LIMIT 3`,
                    );
                paged.push(...page);
                if (page.length < 3) break;
                cursor = page.at(-1);
            }
            expect(paged, `collation=${coll}: keyset continuation must match full ordered scan`).toEqual(ordered);
        }
    });

    it("uses Account_plan_planEndsAt_idx and Account_pkey with zero Account Seq Scan on an aged 600-free ledger", async () => {
        const now = new Date("2026-12-17T12:00:00.000Z");
        const aged = new Date("2026-04-01T00:00:00.000Z");
        const earlier = new Date("2026-12-10T00:00:00.000Z");
        const past = new Date("2026-12-16T00:00:00.000Z");
        const recentStart = new Date("2026-12-17T11:00:00.000Z");
        const lastScan = new Date("2026-12-17T10:00:00.000Z");
        const future = new Date("2027-01-17T00:00:00.000Z");

        const agedFree: Prisma.AccountCreateManyInput[] = Array.from({ length: 600 }, (_, i) => ({
            publicKey: `pg-aged-free-${i}-${randomUUID()}`,
            encryptionMode: "plain",
            createdAt: new Date(aged.getTime() + i * 3_600_000),
        }));
        for (const chunk of portableQueryChunks({ values: agedFree, bindingsPerValue: 3 })) {
            await db.account.createMany({ data: [...chunk] });
        }

        const paidDue = await db.account.create({
            data: {
                id: "Acc.Pg_Case-A",
                publicKey: randomUUID(),
                encryptionMode: "plain",
                plan: "plus",
                planSource: "polar",
                planEndsAt: past,
            },
        });
        const paidCurrent = await db.account.create({
            data: {
                id: "acc.pg_case-a",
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
                paidCurrent.id,
                [{ planId: "plus", source: "polar", endsAt: future, renews: true, voiceBillingBlocked: false, interval: "month", subscriptionId: "sub-plus" }],
                true,
                undefined,
                { terms: [], paid: { plan: null, endedAt: null }, now: new Date() },
            ),
        );

        const paidSwitched = await db.account.create({
            data: {
                id: "Acc.Pg_Switch-1",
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
                paidSwitched.id,
                [{ planId: "plus", source: "polar", endsAt: future, renews: true, voiceBillingBlocked: false, interval: "month" }],
                true,
                undefined,
                { terms: [], paid: { plan: null, endedAt: null }, now: new Date() },
            ),
        );

        const newCheckout = await db.account.create({
            data: {
                id: "acc.pg_switch-1",
                publicKey: randomUUID(),
                encryptionMode: "plain",
            },
        });

        const activeGrant = await db.account.create({
            data: { id: "Acc.Pg_Grant-1", publicKey: randomUUID(), encryptionMode: "plain" },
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
                id: "acc.pg_grant-1",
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
            data: { id: "Acc:Pg_Revoked", publicKey: randomUUID(), encryptionMode: "plain" },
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

        await db.$executeRawUnsafe(`VACUUM ANALYZE "Account"`);
        await db.$executeRawUnsafe(`VACUUM ANALYZE "PlanGrant"`);

        const expectedLocalFull = await readCanonicalLocalGrantReferenceIds(now);
        const expectedLocalIncremental = await readCanonicalLocalGrantReferenceIds(now, lastScan);

        // 1. Local plan grant sweep
        captured.length = 0;
        captureActive = true;
        const dueLocal = await (async () => {
            try {
                return await collectAsync(readDueLocalPlanGrantAccountIds(now));
            } finally {
                captureActive = false;
            }
        })();
        expect(new Set(dueLocal)).toEqual(new Set(expectedLocalFull));
        expect(dueLocal.length).toBe(expectedLocalFull.length);

        const dueLocalIncremental = await collectAsync(readDueLocalPlanGrantAccountIds(now, lastScan));
        expect(new Set(dueLocalIncremental)).toEqual(new Set(expectedLocalIncremental));

        const localAccountStmts = captured.filter((stmt) => topLevelSelectsTable(stmt.query, "Account"));
        for (const stmt of localAccountStmts) {
            expect(stmt.query).not.toMatch(/["`]?PlanGrant["`]?(?![A-Za-z0-9_])/i);
            const explained = await db.$queryRawUnsafe<Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (ANALYZE, FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!["QUERY PLAN"][0]!.Plan);
            const accountNodes = nodes.filter(
                (n) => n["Relation Name"] === "Account" || (n["Index Name"]?.startsWith("Account_") ?? false),
            );
            expect(accountNodes.some((n) => n["Node Type"] === "Seq Scan"), `Unexpected Account Seq Scan:\n${stmt.query}`).toBe(false);
            const examined = accountNodes.reduce(
                (sum, n) => sum + (n["Actual Rows"] ?? 0) + (n["Rows Removed by Filter"] ?? 0),
                0,
            );
            expect(examined, `Local grant lookup must not examine aged free Accounts:\n${stmt.query}`).toBeLessThan(30);
        }

        // 2. Account billing reconciliation sweep (including discovered Polar products)
        const discoverPaidAccounts = async () => ({
            planProducts: [
                { productId: "prod_plus_m", planId: "plus", interval: "month" as const },
                { productId: "prod_pro_m", planId: "pro", interval: "month" as const },
            ],
            accounts: new Map<string, DiscoveredPolarAccountProduct[]>([
                [paidCurrent.id, [{ productId: "prod_plus_m", planId: "plus", interval: "month", subscriptionId: "sub-plus", renews: true, voiceBillingBlocked: false }]],
                [paidSwitched.id, [{ productId: "prod_pro_m", planId: "pro", interval: "month", subscriptionId: "sub-pro", renews: true, voiceBillingBlocked: false }]],
                [newCheckout.id, [{ productId: "prod_plus_m", planId: "plus", interval: "month", subscriptionId: "sub-plus", renews: true, voiceBillingBlocked: false }]],
            ]),
        });

        captured.length = 0;
        captureActive = true;
        const dueBilling = await (async () => {
            try {
                return await collectAsync(readDueAccountBillingIds(now, false, discoverPaidAccounts));
            } finally {
                captureActive = false;
            }
        })();

        const expectedBillingIds = new Set([
            paidDue.id,
            paidSwitched.id,
            newCheckout.id,
            activeGrant.id,
            expiredManual.id,
            revokedGrantOnly.id,
        ]);
        expect(new Set(dueBilling)).toEqual(expectedBillingIds);
        expect(dueBilling.length).toBe(expectedBillingIds.size);
        expect(dueBilling).not.toContain(paidCurrent.id);

        const billingAccountStmts = captured.filter((stmt) => topLevelSelectsTable(stmt.query, "Account"));
        expect(billingAccountStmts.length).toBeGreaterThanOrEqual(1);
        let sawPlanIndex = false;
        for (const stmt of billingAccountStmts) {
            expect(stmt.query).not.toMatch(/["`]?PlanGrant["`]?(?![A-Za-z0-9_])/i);
            const explained = await db.$queryRawUnsafe<Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (ANALYZE, FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!["QUERY PLAN"][0]!.Plan);
            const accountNodes = nodes.filter(
                (n) => n["Relation Name"] === "Account" || (n["Index Name"]?.startsWith("Account_") ?? false),
            );
            expect(
                accountNodes.some((n) => n["Node Type"] === "Seq Scan"),
                `Unexpected Account Seq Scan:\n${stmt.query}\n${JSON.stringify(accountNodes)}`,
            ).toBe(false);
            if (accountNodes.some((n) => n["Index Name"] === "Account_plan_planEndsAt_idx")) {
                sawPlanIndex = true;
            }
            const examined = accountNodes.reduce(
                (sum, n) => sum + (n["Actual Rows"] ?? 0) + (n["Rows Removed by Filter"] ?? 0),
                0,
            );
            expect(
                examined,
                `Billing sweep examined too many Account rows (${examined}) — must skip 600 aged free rows:\n${stmt.query}`,
            ).toBeLessThan(30);
        }
        expect(sawPlanIndex, "Expected PostgreSQL plan to use Account_plan_planEndsAt_idx").toBe(true);
    });

    it("preserves multi-page keyset completeness across >BILLING_RECONCILE_PAGE_SIZE paid Accounts on PostgreSQL", async () => {
        const now = new Date("2026-12-17T12:00:00.000Z");
        const past = new Date("2026-12-16T00:00:00.000Z");
        const totalPaid = BILLING_RECONCILE_PAGE_SIZE + 10;
        const plans = ["Plus", "plus", "pro", "Team_A", "team-a"] as const;

        const paidRows: Prisma.AccountCreateManyInput[] = Array.from({ length: totalPaid }, (_, i) => ({
            id: `${i % 2 === 0 ? "Pg" : "pg"}.Keyset_${String(i).padStart(4, "0")}-${i % 3 === 0 ? "A" : "a"}`,
            publicKey: `pg-mp-${i}-${randomUUID()}`,
            encryptionMode: "plain",
            plan: plans[i % plans.length]!,
            planSource: "polar",
            planEndsAt: past,
        }));
        for (const chunk of portableQueryChunks({ values: paidRows, bindingsPerValue: 6 })) {
            await db.account.createMany({ data: [...chunk] });
        }

        captured.length = 0;
        captureActive = true;
        const dueBilling = await (async () => {
            try {
                return await collectAsync(readDueAccountBillingIds(now, false));
            } finally {
                captureActive = false;
            }
        })();

        expect(dueBilling.length).toBe(totalPaid);
        expect(new Set(dueBilling)).toEqual(new Set(paidRows.map((row) => row.id!)));
        const billingAccountStmts = captured.filter((stmt) => topLevelSelectsTable(stmt.query, "Account"));
        expect(billingAccountStmts.length).toBeGreaterThanOrEqual(2);
        for (const stmt of billingAccountStmts) {
            expect(stmt.query).not.toMatch(/["`]?PlanGrant["`]?(?![A-Za-z0-9_])/i);
        }
    });
});
