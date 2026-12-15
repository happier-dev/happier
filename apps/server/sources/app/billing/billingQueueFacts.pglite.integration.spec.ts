import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyPostgresMigrations } from "../../../scripts/prismaMigrations";
import { openPgliteMigrationSession, type PgliteMigrationSession } from "../../../scripts/pgliteMigrationSession";
import { backupVaultLapseKey, backupVaultLapseKeyPrefix } from "@/app/backupVault/lapseWindow";
import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import type { DriverStatement } from "@/storage/prismaDriverAdapters";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";
import { providerPlanCandidatesKeyPrefix, writeProviderPlanCandidatesInTx } from "./providerPlanCandidates";
import { readBillingQueueIssueFactsInTx } from "./billingQueueFacts";

type PlanNode = {
    "Node Type": string;
    "Index Name"?: string;
    "Relation Name"?: string;
    "Index Cond"?: string;
    "Actual Rows"?: number;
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

describe("Billing queue facts — PostgreSQL (PGlite) EXPLAIN, cursor pushdown & collation parity", () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "happier-billing-queue-pg-"));
        const databaseDir = join(root, "pglite");
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), "prisma/migrations") });
        } finally {
            await database.close();
        }
        applyEnvValues({ HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir, HAPPIER_SERVER_LIGHT_DATA_DIR: root });
        session = await openPgliteMigrationSession(process.env, { purpose: "billing-queue-facts-pglite" });
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPY_DB_PROVIDER: "postgres", DATABASE_URL: session.databaseUrl });
        initDbPostgres({
            onDriverStatement: stmt => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 120_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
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

    it("proves v1:..v2: range + LIKE matches bare LIKE across all available PostgreSQL collations including und-x-icu", async () => {
        const colls = await db.$queryRawUnsafe<Array<{ collname: string }>>(
            `SELECT collname FROM pg_collation
             WHERE collname IN ('C', 'POSIX', 'en_US', 'en_US.utf8', 'ucs_basic', 'und-x-icu')
             ORDER BY collname`,
        );
        const collNames = colls.map(row => row.collname);
        expect(collNames).toEqual(expect.arrayContaining(["C", "und-x-icu"]));

        const sampleIds = [
            "000", "999", "AAA", "ZZZ", "aaa", "zzz",
            "UPPER-123_abc:v1.0/path", "lower-456_XYZ:v2.1/tail",
            "-a", "a-", "_a", "a_", ":a", "a:", "!a", "~a", ";a", "a;",
            "cm1abc123XYZ", "00000000-0000-4000-8000-000000000001", "FFFFFFFF-FFFF-4FFF-BFFF-FFFFFFFFFFFF",
        ];
        const allAsciiSingle = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
        const ids = [...new Set([...sampleIds, ...allAsciiSingle])];

        for (const [prefix, upper] of [
            [providerPlanCandidatesKeyPrefix, "billing.provider-plan-candidates.v2:"],
            [backupVaultLapseKeyPrefix, "backup-vault.lapsed-at.v2:"],
        ] as const) {
            const stem = prefix.slice(0, -3); // strip "v1:"
            const nearBoundaryNoise = [
                `${stem}v0:abc`,
                `${stem}v10:abc`,
                `${stem}v1;abc`,
                `${stem}v1a:abc`,
                `${stem}v2:abc`,
                `${stem}v2`,
                `${stem}v1`,
                `${stem}V1:abc`,
            ];
            const allKeys = [...ids.map(id => `${prefix}${id}`), ...nearBoundaryNoise];
            for (const coll of collNames) {
                const qColl = `"${coll.replace(/"/g, '""')}"`;
                const rangeMismatches = await db.$queryRawUnsafe<Array<{ k: string }>>(
                    `SELECT k FROM unnest($1::text[]) AS t(k)
                     WHERE (k COLLATE ${qColl} >= $2 COLLATE ${qColl}
                            AND k COLLATE ${qColl} < $3 COLLATE ${qColl}
                            AND k LIKE $4)
                        <> (k LIKE $4)`,
                    allKeys, prefix, upper, `${prefix}%`,
                );
                expect(rangeMismatches, `[${coll}] range+LIKE must match bare LIKE for ${prefix}`).toEqual([]);

                const cursorMismatches = await db.$queryRawUnsafe<Array<{ a: string; b: string }>>(
                    `SELECT a, b FROM unnest($1::text[]) AS ta(a), unnest($1::text[]) AS tb(b)
                     WHERE (($2 || a) COLLATE ${qColl} > ($2 || b) COLLATE ${qColl})
                        <> (a COLLATE ${qColl} > b COLLATE ${qColl})
                     LIMIT 5`,
                    ids, prefix,
                );
                expect(cursorMismatches, `[${coll}] prefix||id cursor order must match id order for ${prefix}`).toEqual([]);
            }
        }

        // Verify on an explicit und-x-icu collated index that bare LIKE forces Seq Scan
        // while the v1:..v2: range + LIKE uses the B-tree index!
        await db.$executeRawUnsafe(`
            CREATE TEMP TABLE tmp_icu_cache (
                "key" TEXT COLLATE "und-x-icu" PRIMARY KEY,
                "value" TEXT NOT NULL
            )
        `);
        await db.$executeRawUnsafe(`
            INSERT INTO tmp_icu_cache ("key", "value")
            SELECT 'unrelated.ns.' || lpad(g::text, 4, '0'), 'x' FROM generate_series(1, 2000) g
            UNION ALL
            SELECT 'billing.provider-plan-candidates.v1:UPPER-' || lpad(g::text, 3, '0'), 'y' FROM generate_series(1, 20) g
        `);
        await db.$executeRawUnsafe(`ANALYZE tmp_icu_cache`);
        const bareLikePlan = await db.$queryRawUnsafe<Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>>(
            `EXPLAIN (FORMAT JSON) SELECT "key" FROM tmp_icu_cache WHERE "key" LIKE $1`,
            `${providerPlanCandidatesKeyPrefix}%`,
        );
        const rangeLikePlan = await db.$queryRawUnsafe<Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>>(
            `EXPLAIN (FORMAT JSON) SELECT "key" FROM tmp_icu_cache WHERE "key" >= $1 AND "key" < $2 AND "key" LIKE $3`,
            providerPlanCandidatesKeyPrefix, "billing.provider-plan-candidates.v2:", `${providerPlanCandidatesKeyPrefix}%`,
        );
        const bareNodes = collectPlanNodes(bareLikePlan[0]!["QUERY PLAN"][0]!.Plan);
        const rangeNodes = collectPlanNodes(rangeLikePlan[0]!["QUERY PLAN"][0]!.Plan);
        expect(bareNodes.some(n => n["Node Type"] === "Seq Scan" && n["Relation Name"] === "tmp_icu_cache")).toBe(true);
        expect(rangeNodes.some(n => n["Node Type"] === "Seq Scan" && n["Relation Name"] === "tmp_icu_cache")).toBe(false);
        expect(rangeNodes.some(n => /Index/.test(n["Node Type"]) && n["Index Name"] === "tmp_icu_cache_pkey")).toBe(true);
    }, 60_000);

    it("uses SimpleCache_pkey range scan with cursor pushdown, zero Seq Scan, and handles mixed-case/punctuation IDs and orphaned cache keys", async () => {
        const now = new Date("2026-12-10T12:00:00Z");
        const healthyPaid = Array.from({ length: 600 }, (_, i) => ({
            id: `pg-acct-${String(i).padStart(4, "0")}`,
            publicKey: `pk-pg-healthy-${i}`,
            plan: "pro",
            planSource: "polar",
        }));
        const specialIssueAccounts = [
            { id: "PG-UPPER-001", publicKey: "pk-pg-upper-1", plan: null, planSource: null },
            { id: "pg-acct-0599-dot.id:v1/tail_x", publicKey: "pk-pg-punct-1", plan: null, planSource: null },
            { id: "pg-zz-pastdue-01", publicKey: "pk-pg-pastdue-1", plan: "pro", planSource: "polar" },
            { id: "pg-zz-vault-02", publicKey: "pk-pg-vault-2", plan: null, planSource: null },
        ];
        await db.account.createMany({ data: [...healthyPaid, ...specialIssueAccounts] });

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
        await db.simpleCache.createMany({
            data: [
                ...Array.from({ length: 1500 }, (_, i) => ({ key: `unrelated.pg.${String(i).padStart(4, "0")}`, value: "x" })),
                // Orphaned SimpleCache keys for erased Accounts sorting before valid issues
                ...Array.from({ length: 120 }, (_, i) => ({
                    key: `${providerPlanCandidatesKeyPrefix}PG-ORPHAN-${String(i).padStart(4, "0")}`,
                    value: JSON.stringify({ v: 1, verified: false, candidates: [{ planId: "pro", source: "polar", endsAtMs: null, renews: true, voiceBillingBlocked: false }] }),
                })),
                // Near-boundary non-matching keys inside [v1:, v2:)
                { key: "billing.provider-plan-candidates.v10:PG-UPPER-001", value: "{}" },
                { key: "billing.provider-plan-candidates.v1;PG-UPPER-001", value: "{}" },
                { key: "billing.provider-plan-candidates.v2:PG-UPPER-001", value: "{}" },
                ...healthyPaid.map(row => ({
                    key: `${providerPlanCandidatesKeyPrefix}${row.id}`,
                    value: JSON.stringify({
                        v: 1,
                        verified: true,
                        candidates: [{ planId: "pro", source: "polar", endsAtMs: null, renews: true, voiceBillingBlocked: false }],
                        queue: { polar: healthyHealth, revenueCat: null },
                    }),
                })),
            ],
        });
        await inTx(async tx => {
            await writeProviderPlanCandidatesInTx(tx, "PG-UPPER-001", [{
                planId: "plus", source: "polar", endsAt: null, renews: true, voiceBillingBlocked: false,
            }], false);
            await writeProviderPlanCandidatesInTx(tx, "pg-acct-0599-dot.id:v1/tail_x", [{
                planId: "plus", source: "polar", endsAt: null, renews: true, voiceBillingBlocked: false,
            }], true, { polar: pastDueHealth, revenueCat: null });
            await writeProviderPlanCandidatesInTx(tx, "pg-zz-pastdue-01", [{
                planId: "pro", source: "polar", endsAt: null, renews: true, voiceBillingBlocked: false,
            }], true, { polar: pastDueHealth, revenueCat: null });
        });
        await db.simpleCache.create({ data: { key: backupVaultLapseKey("pg-zz-vault-02"), value: now.toISOString() } });

        await db.$executeRawUnsafe(`VACUUM ANALYZE "Account"`);
        await db.$executeRawUnsafe(`VACUUM ANALYZE "SimpleCache"`);

        // Paginate across ALL issues (take: 2 per page) and verify exact cursor ordering and completeness
        captured.length = 0;
        captureActive = true;
        let page1: Awaited<ReturnType<typeof readBillingQueueIssueFactsInTx>>;
        let page2: Awaited<ReturnType<typeof readBillingQueueIssueFactsInTx>>;
        try {
            page1 = await inReadSnapshot(tx => readBillingQueueIssueFactsInTx(tx, { take: 2 }));
            page2 = await inReadSnapshot(tx => readBillingQueueIssueFactsInTx(tx, {
                afterAccountId: page1.at(-1)?.accountId, take: 10,
            }));
        } finally {
            captureActive = false;
        }
        const expectedOrder = [
            "PG-UPPER-001",
            "pg-acct-0599-dot.id:v1/tail_x",
            "pg-zz-pastdue-01",
            "pg-zz-vault-02",
        ];
        expect(page1.map(r => r.accountId)).toEqual(expectedOrder.slice(0, 2));
        expect(page2.map(r => r.accountId)).toEqual(expectedOrder.slice(2));

        // Verify EXPLAIN (ANALYZE, FORMAT JSON) on every evidence query:
        // 1) Zero Seq Scan on SimpleCache
        // 2) SimpleCache_pkey range scan used on every SimpleCache node
        // 3) Cursor pushdown applied on continuation batches (key > prefix || afterAccountId)
        const evidenceStmts = captured.filter(stmt => /^\s*(SELECT|WITH)\b/i.test(stmt.query) && stmt.query.includes('"providerValue"'));
        expect(evidenceStmts.length).toBeGreaterThan(2);
        let sawContinuationCursorPushdown = false;
        for (const stmt of evidenceStmts) {
            const explained = await db.$queryRawUnsafe<Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (ANALYZE, FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!["QUERY PLAN"][0]!.Plan);
            const cacheNodes = nodes.filter(n => n["Relation Name"] === "SimpleCache" || (n["Index Name"]?.startsWith("SimpleCache") ?? false));
            expect(cacheNodes.length).toBeGreaterThan(0);
            expect(
                cacheNodes.some(n => n["Node Type"] === "Seq Scan"),
                `Unexpected Seq Scan on SimpleCache:\n${stmt.query}\n${JSON.stringify(cacheNodes)}`,
            ).toBe(false);
            expect(
                cacheNodes.some(n => /Index/.test(n["Node Type"]) && n["Index Name"] === "SimpleCache_pkey" && (n["Index Cond"] ?? "").includes("billing.provider-plan-candidates.v2:")),
                `Expected SimpleCache_pkey v1:..v2: range bound:\n${stmt.query}\n${JSON.stringify(cacheNodes)}`,
            ).toBe(true);
            if (cacheNodes.some(n => (n["Index Cond"] ?? "").includes("billing.provider-plan-candidates.v1:pg-acct-"))) {
                sawContinuationCursorPushdown = true;
            }
        }
        expect(sawContinuationCursorPushdown).toBe(true);
    }, 60_000);
});
