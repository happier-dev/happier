import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    generateMySqlSchemaFromPostgres,
    generateSqliteSchemaFromPostgres,
} from "../../../../scripts/schemaSync";

const SERVER_ROOT = join(import.meta.dirname, "../../../..");
const MIGRATION_ID = "20261213075000_session_message_tool_output_retention_index";
const INDEX_NAME = "SessionMessage_tool_output_retention_idx";

type PgPlanNode = {
    "Node Type": string;
    "Index Name"?: string;
    "Relation Name"?: string;
    "Index Cond"?: string;
    "Filter"?: string;
    "Sort Key"?: string[];
    "Actual Rows"?: number;
    "Rows Removed by Filter"?: number;
    "Shared Hit Blocks"?: number;
    Plans?: PgPlanNode[];
};

function collectPgPlanNodes(root: PgPlanNode): PgPlanNode[] {
    const out: PgPlanNode[] = [];
    const visit = (node: PgPlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

function extractModel(schema: string, modelName: string): string {
    const match = schema.match(new RegExp(`model ${modelName} \\{[\\s\\S]*?\\n\\}`))?.[0];
    if (!match) throw new Error(`${modelName} model not found`);
    return match;
}

async function readServerFile(relativePath: string): Promise<string> {
    return await readFile(join(SERVER_ROOT, relativePath), "utf8");
}

function buildSeedRows(params: Readonly<{
    sessionIds: readonly string[];
    cutoff: Date;
}>): Readonly<{
    rows: Array<{
        id: string;
        sessionId: string;
        seq: number;
        createdAt: Date;
        hasToolOutput: boolean;
        expiredAfterDays: number | null;
    }>;
    expectedEligibleIds: string[];
    expectedFutureToolOutputIds: string[];
}> {
    const cutoffMs = params.cutoff.getTime();
    const rows: Array<{
        id: string;
        sessionId: string;
        seq: number;
        createdAt: Date;
        hasToolOutput: boolean;
        expiredAfterDays: number | null;
    }> = [];
    const seqBySession = new Map<string, number>();
    const nextSeq = (sessionId: string): number => {
        const next = (seqBySession.get(sessionId) ?? 0) + 1;
        seqBySession.set(sessionId, next);
        return next;
    };

    // 900 non-tool-output rows (75% of 1,200) spanning before and after cutoff
    for (let i = 0; i < 900; i += 1) {
        const sessionId = params.sessionIds[i % params.sessionIds.length]!;
        const offsetMs = i < 700 ? -(86_400_000 * 40) + i * 60_000 : (i - 700) * 60_000;
        rows.push({
            id: `msg_0_plain_${String(i).padStart(4, "0")}`,
            sessionId,
            seq: nextSeq(sessionId),
            createdAt: new Date(cutoffMs + offsetMs),
            hasToolOutput: false,
            expiredAfterDays: null,
        });
    }

    // 240 already-expired tool-output rows (20% of 1,200) before cutoff
    for (let i = 0; i < 240; i += 1) {
        const sessionId = params.sessionIds[i % params.sessionIds.length]!;
        rows.push({
            id: `msg_1_expired_${String(i).padStart(4, "0")}`,
            sessionId,
            seq: nextSeq(sessionId),
            createdAt: new Date(cutoffMs - 86_400_000 * 25 + i * 60_000),
            hasToolOutput: false,
            expiredAfterDays: 30,
        });
    }

    // 48 eligible un-expired tool-output rows (4% of 1,200) strictly before cutoff,
    // including two identical-createdAt tie clusters that straddle batchSize = 5 boundaries:
    //   - rows 0..2: distinct timestamps
    //   - rows 3..9 (7 rows): identical timestamp tie1 (straddles batch 1 [0..4] -> batch 2 [5..9]!)
    //   - rows 10..21 (12 rows): distinct timestamps
    //   - rows 22..26 (5 rows): identical timestamp tie2 (straddles batch 5 [20..24] -> batch 6 [25..29]!)
    //   - rows 27..47 (21 rows): distinct timestamps
    const eligible: Array<{ id: string; createdAt: Date }> = [];
    const baseEligibleMs = cutoffMs - 86_400_000 * 10;
    const tie1Ms = baseEligibleMs + 10_000;
    const tie2Ms = baseEligibleMs + 500_000;
    const tie1Ids = ["z_tie1_07", "a_tie1_01", "m_tie1_04", "c_tie1_02", "r_tie1_06", "f_tie1_03", "p_tie1_05"];
    const tie2Ids = ["y_tie2_05", "b_tie2_01", "k_tie2_03", "e_tie2_02", "t_tie2_04"];

    for (let i = 0; i < 48; i += 1) {
        const sessionId = params.sessionIds[i % params.sessionIds.length]!;
        let id: string;
        let createdAtMs: number;
        if (i < 3) {
            id = `msg_elig_a_${String(i).padStart(2, "0")}`;
            createdAtMs = baseEligibleMs + i * 1_000;
        } else if (i < 10) {
            id = `msg_elig_${tie1Ids[i - 3]!}`;
            createdAtMs = tie1Ms;
        } else if (i < 22) {
            id = `msg_elig_b_${String(i).padStart(2, "0")}`;
            createdAtMs = baseEligibleMs + 100_000 + (i - 10) * 1_000;
        } else if (i < 27) {
            id = `msg_elig_${tie2Ids[i - 22]!}`;
            createdAtMs = tie2Ms;
        } else {
            id = `msg_elig_c_${String(i).padStart(2, "0")}`;
            createdAtMs = baseEligibleMs + 600_000 + (i - 27) * 1_000;
        }
        const createdAt = new Date(createdAtMs);
        rows.push({
            id,
            sessionId,
            seq: nextSeq(sessionId),
            createdAt,
            hasToolOutput: true,
            expiredAfterDays: null,
        });
        eligible.push({ id, createdAt });
    }

    // 12 un-expired tool-output rows at or after cutoff (1% of 1,200) — must stay untouched
    const expectedFutureToolOutputIds: string[] = [];
    for (let i = 0; i < 12; i += 1) {
        const sessionId = params.sessionIds[i % params.sessionIds.length]!;
        const id = `msg_future_${String(i).padStart(2, "0")}`;
        rows.push({
            id,
            sessionId,
            seq: nextSeq(sessionId),
            createdAt: new Date(cutoffMs + i * 60_000), // i === 0 is exact cutoff boundary!
            hasToolOutput: true,
            expiredAfterDays: null,
        });
        expectedFutureToolOutputIds.push(id);
    }

    const expectedEligibleIds = [...eligible]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((row) => row.id);

    return { rows, expectedEligibleIds, expectedFutureToolOutputIds };
}

describe("W95B-3 SessionMessage tool-output retention partial index & keyset pagination", () => {
    it("maintains 3-engine Prisma schema sync, 63-char PG NAMEDATALEN, InnoDB budget, and additive migration parity", async () => {
        expect(INDEX_NAME.length).toBeLessThanOrEqual(63);

        // MySQL InnoDB utf8mb4 key_length budget for (toolOutputExpiredAfterDays INT NULL, createdAt DATETIME(3), id VARCHAR(191)):
        // INT NULL = 5B, DATETIME(3) = 7B, VARCHAR(191) utf8mb4 = 191 * 4 + 2 = 766B => 778B <= 3,072B
        expect(5 + 7 + (191 * 4 + 2)).toBeLessThanOrEqual(3072);

        const [pgSchema, sqliteSchema, mysqlSchema] = await Promise.all([
            readServerFile("prisma/schema.prisma"),
            readServerFile("prisma/sqlite/schema.prisma"),
            readServerFile("prisma/mysql/schema.prisma"),
        ]);

        expect(sqliteSchema).toBe(generateSqliteSchemaFromPostgres(pgSchema));
        expect(mysqlSchema).toBe(generateMySqlSchemaFromPostgres(pgSchema));

        for (const [label, schema] of [
            ["postgres", pgSchema],
            ["sqlite", sqliteSchema],
            ["mysql", mysqlSchema],
        ] as const) {
            const model = extractModel(schema, "SessionMessage");
            expect(model, label).toContain(MIGRATION_ID);
            expect(model, label).toContain(INDEX_NAME);
        }

        const expectedDdls = [
            {
                path: `prisma/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX "${INDEX_NAME}"`,
                    `ON "SessionMessage"`,
                    `("createdAt", "id")`,
                    `WHERE "toolOutputBytes" IS NOT NULL AND "toolOutputExpiredAfterDays" IS NULL`,
                ],
            },
            {
                path: `prisma/sqlite/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX "${INDEX_NAME}"`,
                    `ON "SessionMessage"`,
                    `("createdAt", "id")`,
                    `WHERE "toolOutputBytes" IS NOT NULL AND "toolOutputExpiredAfterDays" IS NULL`,
                ],
            },
            {
                path: `prisma/mysql/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX \`${INDEX_NAME}\``,
                    "ON `SessionMessage`(`toolOutputExpiredAfterDays`, `createdAt`, `id`)",
                ],
            },
        ] as const;

        for (const entry of expectedDdls) {
            const sql = await readServerFile(entry.path);
            for (const snippet of entry.snippets) {
                expect(sql, entry.path).toContain(snippet);
            }
            expect(sql, entry.path).not.toMatch(/\b(?:DROP|DELETE|UPDATE)\b/i);
        }
    });

    it("uses SessionMessage_tool_output_retention_idx on SQLite page 1 & page 2+ and paginates deterministically across identical-createdAt ties", async () => {
        const capturedSelectSqls: string[] = [];
        let harness: LightSqliteHarness | null = null;
        let sqliteDb: DatabaseSync | null = null;

        try {
            harness = await createLightSqliteHarness({
                tempDirPrefix: "w95b3-tool-output-sqlite-",
                initAuth: false,
                initFiles: false,
                onSqliteStatementAttempt: (sql) => {
                    if (
                        sql.trimStart().toUpperCase().startsWith("SELECT")
                        && sql.includes("SessionMessage")
                        && sql.includes("toolOutputBytes")
                    ) {
                        capturedSelectSqls.push(sql);
                    }
                },
            });

            const now = new Date("2026-12-13T00:00:00.000Z");
            const cutoff = new Date(now.getTime() - 30 * 86_400_000);
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const sessionIds: string[] = [];
            for (let s = 0; s < 10; s += 1) {
                const session = await db.session.create({
                    data: {
                        accountId: account.id,
                        tag: `w95b3-session-${s}`,
                        metadata: "{}",
                        seq: 200,
                        encryptionMode: "plain",
                    },
                });
                sessionIds.push(session.id);
            }

            const { rows, expectedEligibleIds, expectedFutureToolOutputIds } = buildSeedRows({ sessionIds, cutoff });
            const shell = { t: "plain" as const, v: { type: "tool-result", callId: "w95b3" } };
            const body = new TextEncoder().encode(JSON.stringify({ t: "plain", v: "detached-tool-output-body" }));

            await db.sessionMessage.createMany({
                data: rows.map((row) => ({
                    id: row.id,
                    sessionId: row.sessionId,
                    seq: row.seq,
                    content: shell,
                    createdAt: row.createdAt,
                    updatedAt: row.createdAt,
                    toolOutputBytes: row.hasToolOutput ? body : null,
                    toolOutputExpiredAfterDays: row.expiredAfterDays,
                })),
            });

            await db.$executeRawUnsafe("ANALYZE;");

            const policy = readRetentionPolicyFromEnv({
                HAPPIER_SERVER_RETENTION__ENABLED: "true",
                HAPPIER_SERVER_RETENTION__DRY_RUN: "false",
                HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__MODE: "delete_older_than",
                HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS: "30",
                HAPPIER_SERVER_RETENTION__BATCH_SIZE: "5",
                HAPPIER_SERVER_RETENTION__MAX_DELETES_PER_RULE_PER_RUN: "500",
                HAPPIER_SERVER_RETENTION__MAX_CANDIDATES_PER_RULE_PER_RUN: "500",
            });

            // 1. Dry-run exercises multi-page cursor pagination over all 48 eligible rows without mutating them
            capturedSelectSqls.length = 0;
            const dryRunResult = await runRetentionSweep({ policy: { ...policy, dryRun: true }, now });
            expect(dryRunResult.byRule.toolOutputs).toBe(expectedEligibleIds.length);
            expect(capturedSelectSqls.length).toBeGreaterThanOrEqual(2);

            const page1Sql = capturedSelectSqls[0]!;
            const page2Sql = capturedSelectSqls[1]!;
            console.log(`[SQLITE_CAPTURED_SQL:page1] ${page1Sql}`);
            console.log(`[SQLITE_CAPTURED_SQL:page2] ${page2Sql}`);

            sqliteDb = new DatabaseSync(harness.dbPath, { open: true });
            const explainSql = (label: string, sql: string): string[] => {
                const placeholders = (sql.match(/\?/g) ?? []).length;
                const bindArgs = Array.from({ length: placeholders }, () => cutoff.getTime());
                const planRows = sqliteDb!
                    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                    .all(...bindArgs) as Array<{ id: number; parent: number; detail: string }>;
                const plan = planRows.map((r) => r.detail);
                console.log(`[SQLITE_EQP:${label}] ${plan.join(" | ")}`);
                return plan;
            };

            const page1Plan = explainSql("page1", page1Sql);
            const page2Plan = explainSql("page2", page2Sql);

            for (const [label, plan] of [
                ["page1", page1Plan],
                ["page2", page2Plan],
            ] as const) {
                expect(
                    plan.some((line) => line.includes(`USING INDEX ${INDEX_NAME}`)),
                    `SQLite ${label} did not use ${INDEX_NAME}: ${plan.join(" | ")}`,
                ).toBe(true);
                expect(
                    plan.some((line) => /\bSCAN\b/.test(line)),
                    `SQLite ${label} performed a full table SCAN: ${plan.join(" | ")}`,
                ).toBe(false);
                expect(
                    plan.some((line) => line.includes("TEMP B-TREE")),
                    `SQLite ${label} required TEMP B-TREE: ${plan.join(" | ")}`,
                ).toBe(false);
            }

            // 2. Real sweep expires the exact 48 eligible rows (including both tie clusters) and leaves all others intact
            const liveResult = await runRetentionSweep({ policy, now });
            expect(liveResult.byRule.toolOutputs).toBe(expectedEligibleIds.length);

            const expiredInDb = await db.sessionMessage.findMany({
                where: { id: { in: expectedEligibleIds } },
                select: { id: true, toolOutputBytes: true, toolOutputExpiredAfterDays: true },
            });
            expect(expiredInDb.length).toBe(expectedEligibleIds.length);
            for (const row of expiredInDb) {
                expect(row.toolOutputBytes, `eligible row ${row.id} should have null bytes`).toBeNull();
                expect(row.toolOutputExpiredAfterDays, `eligible row ${row.id} should record 30d expiry`).toBe(30);
            }

            const futureInDb = await db.sessionMessage.findMany({
                where: { id: { in: expectedFutureToolOutputIds } },
                select: { id: true, toolOutputBytes: true, toolOutputExpiredAfterDays: true },
            });
            expect(futureInDb.length).toBe(expectedFutureToolOutputIds.length);
            for (const row of futureInDb) {
                expect(row.toolOutputBytes, `future/cutoff row ${row.id} must retain bytes`).not.toBeNull();
                expect(row.toolOutputExpiredAfterDays, `future/cutoff row ${row.id} must remain unexpired`).toBeNull();
            }

            // 3. Re-running sweep is idempotent (0 further expirations)
            const secondLiveResult = await runRetentionSweep({ policy, now });
            expect(secondLiveResult.byRule.toolOutputs).toBe(0);
        } finally {
            sqliteDb?.close();
            await harness?.close();
        }
    }, 180_000);

    it("uses SessionMessage_tool_output_retention_idx on PostgreSQL (PGlite default planner) for page 1 & page 2+ with zero Seq Scan and zero Sort", async () => {
        const pg = new PGlite();
        try {
            const migrationsDir = join(SERVER_ROOT, "prisma", "migrations");
            const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
                .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
                .map((entry) => entry.name)
                .sort();
            for (const name of migrationNames) {
                await pg.exec(readFileSync(join(migrationsDir, name, "migration.sql"), "utf8"));
            }

            const now = new Date("2026-12-13T00:00:00.000Z");
            const cutoff = new Date(now.getTime() - 30 * 86_400_000);
            const sessionIds = Array.from({ length: 10 }, (_, s) => `sess_pg_${String(s).padStart(2, "0")}`);

            await pg.exec(`
                INSERT INTO "Account" ("id", "publicKey", "createdAt", "updatedAt")
                VALUES ('acc_pg_00', 'pk_pg_00', NOW(), NOW());
            `);
            for (const sessionId of sessionIds) {
                await pg.query(
                    `INSERT INTO "Session" ("id", "tag", "accountId", "metadata", "createdAt", "updatedAt", "lastActiveAt")
                     VALUES ($1, $2, 'acc_pg_00', '{}', NOW(), NOW(), NOW())`,
                    [sessionId, `tag_${sessionId}`],
                );
            }

            const { rows, expectedEligibleIds } = buildSeedRows({ sessionIds, cutoff });
            const ids = rows.map((r) => r.id);
            const sIds = rows.map((r) => r.sessionId);
            const seqs = rows.map((r) => r.seq);
            const createdAts = rows.map((r) => r.createdAt.toISOString());
            const hasOutputs = rows.map((r) => r.hasToolOutput);
            const expiredDays = rows.map((r) => r.expiredAfterDays);

            await pg.query(
                `INSERT INTO "SessionMessage" (
                    "id", "sessionId", "seq", "content", "toolOutputBytes", "toolOutputExpiredAfterDays", "createdAt", "updatedAt"
                 )
                 SELECT
                    u.id,
                    u.session_id,
                    u.seq,
                    '{"t":"plain","v":{"type":"tool-result","callId":"w95b3"}}'::jsonb,
                    CASE WHEN u.has_output THEN decode('7b2274223a22706c61696e227d', 'hex') ELSE NULL END,
                    u.expired_days,
                    u.created_at::timestamp,
                    u.created_at::timestamp
                 FROM unnest(
                    $1::text[],
                    $2::text[],
                    $3::int[],
                    $4::text[],
                    $5::boolean[],
                    $6::int[]
                 ) AS u(id, session_id, seq, created_at, has_output, expired_days)`,
                [ids, sIds, seqs, createdAts, hasOutputs, expiredDays],
            );

            await pg.exec("SET TIME ZONE 'UTC';");
            await pg.query('VACUUM ANALYZE "Account"');
            await pg.query('VACUUM ANALYZE "Session"');
            await pg.query('VACUUM ANALYZE "SessionMessage"');

            // Default PostgreSQL planner — NO enable_seqscan = off!
            const explainPg = async (
                label: string,
                sql: string,
                params: unknown[],
            ): Promise<{ planRoot: PgPlanNode; nodes: PgPlanNode[]; textPlan: string }> => {
                const jsonRes = await pg.query<{ "QUERY PLAN": Array<{ Plan: PgPlanNode }> }>(
                    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
                    params,
                );
                const textRes = await pg.query<{ "QUERY PLAN": string }>(`EXPLAIN (COSTS OFF) ${sql}`, params);
                const planRoot = jsonRes.rows[0]!["QUERY PLAN"][0]!.Plan;
                const textPlan = textRes.rows.map((row) => row["QUERY PLAN"]).join("\n");
                console.log(`[PG_EXPLAIN:${label}]\n${textPlan}`);
                console.log(`[PG_EXPLAIN_JSON:${label}] ${JSON.stringify(planRoot)}`);
                return { planRoot, nodes: collectPgPlanNodes(planRoot), textPlan };
            };

            const cutoffTs = cutoff.toISOString().replace("Z", "");
            const take = 5;

            // Diagnostic baseline: legacy HEAD ORDER BY id ASC query
            await explainPg(
                "PG_HEAD_legacy_order_by_id",
                `SELECT "id", "sessionId", "seq", "rowRevision", "updatedAt"
                 FROM "SessionMessage"
                 WHERE "createdAt" < $1::timestamp
                   AND "toolOutputBytes" IS NOT NULL
                   AND "toolOutputExpiredAfterDays" IS NULL
                 ORDER BY "id" ASC
                 LIMIT $2`,
                [cutoffTs, take],
            );

            // Page 1 query (matches Prisma findMany when after === undefined)
            const page1Sql = `SELECT "id", "sessionId", "seq", "rowRevision", "createdAt", "updatedAt"
                 FROM "SessionMessage"
                 WHERE "createdAt" < $1::timestamp
                   AND "toolOutputBytes" IS NOT NULL
                   AND "toolOutputExpiredAfterDays" IS NULL
                 ORDER BY "createdAt" ASC, "id" ASC
                 LIMIT $2`;

            const pgPage1 = await explainPg("PG_Page1", page1Sql, [cutoffTs, take]);
            const page1Rows = await pg.query<{ id: string; createdAtTs: string }>(
                `SELECT "id", to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS "createdAtTs"
                 FROM "SessionMessage"
                 WHERE "createdAt" < $1::timestamp
                   AND "toolOutputBytes" IS NOT NULL
                   AND "toolOutputExpiredAfterDays" IS NULL
                 ORDER BY "createdAt" ASC, "id" ASC
                 LIMIT $2`,
                [cutoffTs, take],
            );
            expect(page1Rows.rows.length).toBe(take);

            // Page 2 query (cursor lands in the middle of the 7-row tie1 cluster!)
            const page2Sql = `SELECT "id", "sessionId", "seq", "rowRevision", "createdAt", "updatedAt"
                 FROM "SessionMessage"
                 WHERE ("createdAt" >= $1::timestamp AND "createdAt" < $2::timestamp)
                   AND ("createdAt" > $3::timestamp OR ("createdAt" = $4::timestamp AND "id" > $5))
                   AND "toolOutputBytes" IS NOT NULL
                   AND "toolOutputExpiredAfterDays" IS NULL
                 ORDER BY "createdAt" ASC, "id" ASC
                 LIMIT $6`;

            const cursor1 = page1Rows.rows[page1Rows.rows.length - 1]!;
            const pgPage2 = await explainPg(
                "PG_Page2_after_tie",
                page2Sql,
                [cursor1.createdAtTs, cutoffTs, cursor1.createdAtTs, cursor1.createdAtTs, cursor1.id, take],
            );

            for (const [label, plan] of [
                ["PG_Page1", pgPage1],
                ["PG_Page2_after_tie", pgPage2],
            ] as const) {
                expect(
                    plan.nodes.some(
                        (node) =>
                            node["Node Type"] === "Index Scan"
                            && node["Index Name"] === INDEX_NAME,
                    ),
                    `PostgreSQL ${label} did not use Index Scan on ${INDEX_NAME}:\n${plan.textPlan}`,
                ).toBe(true);
                expect(
                    plan.nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "SessionMessage"),
                    `PostgreSQL ${label} used Seq Scan on SessionMessage:\n${plan.textPlan}`,
                ).toBe(false);
                expect(
                    plan.nodes.some((node) => node["Node Type"] === "Sort" || node["Node Type"] === "Incremental Sort"),
                    `PostgreSQL ${label} required Sort:\n${plan.textPlan}`,
                ).toBe(false);
            }

            // Walk all pages with take = 5 and verify deterministic (createdAt ASC, id ASC) tie-breaking
            const page2WalkSql = `SELECT "id", to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS "createdAtTs"
                 FROM "SessionMessage"
                 WHERE ("createdAt" >= $1::timestamp AND "createdAt" < $2::timestamp)
                   AND ("createdAt" > $3::timestamp OR ("createdAt" = $4::timestamp AND "id" > $5))
                   AND "toolOutputBytes" IS NOT NULL
                   AND "toolOutputExpiredAfterDays" IS NULL
                 ORDER BY "createdAt" ASC, "id" ASC
                 LIMIT $6`;
            const walkedIds: string[] = page1Rows.rows.map((r) => r.id);
            let afterCreatedAt = cursor1.createdAtTs;
            let afterId = cursor1.id;
            for (;;) {
                const next = await pg.query<{ id: string; createdAtTs: string }>(
                    page2WalkSql,
                    [afterCreatedAt, cutoffTs, afterCreatedAt, afterCreatedAt, afterId, take],
                );
                if (next.rows.length === 0) break;
                for (const row of next.rows) walkedIds.push(row.id);
                const last = next.rows[next.rows.length - 1]!;
                afterCreatedAt = last.createdAtTs;
                afterId = last.id;
                if (next.rows.length < take) break;
            }
            expect(walkedIds).toEqual(expectedEligibleIds);
        } finally {
            await pg.close();
        }
    }, 120_000);
});
