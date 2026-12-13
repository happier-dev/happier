import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { runSqliteMigrationDeploy } from "../../../../scripts/migrate.sqlite.deploy";
import { generateMySqlSchemaFromPostgres, generateSqliteSchemaFromPostgres } from "../../../../scripts/schemaSync";

const SERVER_ROOT = join(import.meta.dirname, "../../../..");
const MIGRATION_ID = "20261213064500_session_follow_reverse_source_key_indexes";
const EDGE_INDEX_NAME = "SessionFollowEdge_sourceKey_relation_dest_idx";
const ACCOUNT_FOLLOW_INDEX_NAME = "AccountSessionFollow_sourceKey_idx";

// Matches EDGE_SELECT in apps/server/sources/app/session/follow/sessionFollowEdgeService.ts
const EDGE_SELECT_COLUMNS = [
    '"sourceKey"',
    '"sourceSessionId"',
    '"sourceDiscussionId"',
    '"sourceExecutionRunSessionId"',
    '"sourceExecutionRunMachineId"',
    '"sourceExecutionRunId"',
    '"sourceWorkflowRunId"',
    '"destinationSessionId"',
    '"relation"',
    '"attachedAt"',
    '"deliveredTranscriptSeq"',
    '"deliveredReadyEventSeq"',
    '"deliveredAgentStateVersion"',
    '"deliveredTurnId"',
    '"deliveredTurnStatus"',
    '"deliveredWorkflowRunRevision"',
    '"deliveredExecutionRunTerminalEventId"',
    '"policyJson"',
].join(", ");

// Matches { ...FOLLOW_SELECT, accountId: true } in apps/server/sources/app/session/follow/accountFollowService.ts
const ACCOUNT_FOLLOW_SELECT_COLUMNS = [
    '"accountId"',
    '"sessionId"',
    '"sourceKey"',
    '"sourceDiscussionId"',
    '"sourceExecutionRunSessionId"',
    '"sourceExecutionRunMachineId"',
    '"sourceExecutionRunId"',
    '"sourceWorkflowRunId"',
    '"following"',
    '"includeInVoice"',
    '"voiceDeliveredFrontier"',
    '"followPolicy"',
    '"notifyOnce"',
    '"hasPersistentFollow"',
].join(", ");

type PgPlanNode = {
    "Node Type": string;
    "Index Name"?: string;
    "Relation Name"?: string;
    "Index Cond"?: string;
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

describe("W95A-1 SessionFollowEdge and AccountSessionFollow 3-engine reverse sourceKey indexes", () => {
    it("maintains 3-engine Prisma schema sync, 63-char PG NAMEDATALEN, InnoDB budget, and additive migration parity", async () => {
        expect(EDGE_INDEX_NAME.length).toBeLessThanOrEqual(63);
        expect(ACCOUNT_FOLLOW_INDEX_NAME.length).toBeLessThanOrEqual(63);

        // InnoDB utf8mb4 key_length budget:
        // sourceKey VARCHAR(202) = 808B, relation VARCHAR(191) = 764B, destinationSessionId VARCHAR(191) = 764B
        expect(202 * 4 + 191 * 4 + 191 * 4).toBeLessThanOrEqual(3072);
        expect(202 * 4).toBeLessThanOrEqual(3072);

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
            const edgeModel = extractModel(schema, "SessionFollowEdge");
            expect(edgeModel, label).toContain(
                `@@index([sourceKey, relation, destinationSessionId], map: "${EDGE_INDEX_NAME}")`,
            );
            const accountFollowModel = extractModel(schema, "AccountSessionFollow");
            expect(accountFollowModel, label).toContain(
                `@@index([sourceKey], map: "${ACCOUNT_FOLLOW_INDEX_NAME}")`,
            );
        }

        const expectedDdls = [
            {
                path: `prisma/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX "${EDGE_INDEX_NAME}"`,
                    `ON "SessionFollowEdge"("sourceKey", "relation", "destinationSessionId")`,
                    `CREATE INDEX "${ACCOUNT_FOLLOW_INDEX_NAME}"`,
                    `ON "AccountSessionFollow"("sourceKey")`,
                ],
            },
            {
                path: `prisma/sqlite/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX "${EDGE_INDEX_NAME}"`,
                    `ON "SessionFollowEdge"("sourceKey", "relation", "destinationSessionId")`,
                    `CREATE INDEX "${ACCOUNT_FOLLOW_INDEX_NAME}"`,
                    `ON "AccountSessionFollow"("sourceKey")`,
                ],
            },
            {
                path: `prisma/mysql/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX \`${EDGE_INDEX_NAME}\``,
                    "ON `SessionFollowEdge`(`sourceKey`, `relation`, `destinationSessionId`)",
                    `CREATE INDEX \`${ACCOUNT_FOLLOW_INDEX_NAME}\``,
                    "ON `AccountSessionFollow`(`sourceKey`)",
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

    it("uses both indexes with zero temp B-tree sort and zero table scan on SQLite", async () => {
        const tempDir = await mkdtemp(join(tmpdir(), "w95a1-session-follow-sqlite-"));
        const dbPath = join(tempDir, "test.sqlite");
        let sqliteDb: DatabaseSync | null = null;

        try {
            await runSqliteMigrationDeploy({
                serverRoot: SERVER_ROOT,
                runSchemaSync: async () => {},
                env: {
                    ...process.env,
                    HAPPIER_DB_PROVIDER: "sqlite",
                    HAPPY_DB_PROVIDER: "sqlite",
                    DATABASE_URL: `file:${dbPath}`,
                    HAPPIER_SERVER_LIGHT_DATA_DIR: tempDir,
                    HAPPY_SERVER_LIGHT_DATA_DIR: tempDir,
                    HAPPIER_SQLITE_MIGRATIONS_DIR: join(SERVER_ROOT, "prisma", "sqlite", "migrations"),
                },
            });

            sqliteDb = new DatabaseSync(dbPath);
            sqliteDb.exec("PRAGMA foreign_keys = ON;");
            sqliteDb.exec("BEGIN;");

            const insertAccount = sqliteDb.prepare(
                `INSERT INTO "Account" ("id", "publicKey", "createdAt", "updatedAt") VALUES (?, ?, 1700000000000, 1700000000000)`,
            );
            const insertSession = sqliteDb.prepare(
                `INSERT INTO "Session" ("id", "tag", "accountId", "metadata", "createdAt", "updatedAt", "lastActiveAt")
                 VALUES (?, ?, ?, '{}', 1700000000000, 1700000000000, 1700000000000)`,
            );
            const insertRunEdge = sqliteDb.prepare(
                `INSERT INTO "SessionFollowEdge" (
                    "sourceKey", "sourceExecutionRunSessionId", "sourceExecutionRunId",
                    "destinationSessionId", "relation", "managerSourceSessionId", "policyJson"
                 ) VALUES (?, ?, ?, ?, 'follower', NULL, '{"version":1}')`,
            );
            const insertSessionEdge = sqliteDb.prepare(
                `INSERT INTO "SessionFollowEdge" (
                    "sourceKey", "sourceSessionId", "destinationSessionId",
                    "relation", "managerSourceSessionId", "policyJson"
                 ) VALUES (?, ?, ?, ?, ?, '{"version":1}')`,
            );
            const insertRunAccountFollow = sqliteDb.prepare(
                `INSERT INTO "AccountSessionFollow" (
                    "id", "accountId", "sourceKey", "sourceExecutionRunSessionId", "sourceExecutionRunId",
                    "following", "hasPersistentFollow", "includeInVoice", "notifyOnce"
                 ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)`,
            );
            const insertSessionAccountFollow = sqliteDb.prepare(
                `INSERT INTO "AccountSessionFollow" (
                    "id", "accountId", "sessionId", "sourceKey",
                    "following", "hasPersistentFollow", "includeInVoice", "notifyOnce"
                 ) VALUES (?, ?, ?, ?, 1, 1, 0, NULL)`,
            );

            for (let a = 0; a < 50; a += 1) {
                const accId = `acc_${String(a).padStart(3, "0")}`;
                insertAccount.run(accId, `pk_${accId}`);
            }
            for (let s = 0; s < 100; s += 1) {
                const sessId = `sess_${String(s).padStart(3, "0")}`;
                const accId = `acc_${String(s % 50).padStart(3, "0")}`;
                insertSession.run(sessId, `tag_${sessId}`, accId);
            }

            // 1,000 execution_run follower edges across 100 distinct sourceKeys (10 destinations each)
            for (let k = 0; k < 100; k += 1) {
                const srcSessId = `sess_${String(k).padStart(3, "0")}`;
                const runId = `run_${String(k).padStart(3, "0")}`;
                const sourceKey = `execution_run:session:${srcSessId}:${runId}`;
                for (let j = 0; j < 10; j += 1) {
                    const destIdx = (k * 7 + j * 9) % 100;
                    const destSessId = `sess_${String(destIdx).padStart(3, "0")}`;
                    insertRunEdge.run(sourceKey, srcSessId, runId, destSessId);
                }
            }
            // 50 manager edges + 200 session follower edges for realistic relation & source-kind distribution
            for (let m = 0; m < 50; m += 1) {
                const srcSessId = `sess_${String(m).padStart(3, "0")}`;
                const mgrDestId = `sess_${String(50 + m).padStart(3, "0")}`;
                insertSessionEdge.run(`session:${srcSessId}`, srcSessId, mgrDestId, "manager", srcSessId);
                for (let j = 0; j < 4; j += 1) {
                    const destIdx = 50 + ((m + j) % 50);
                    insertSessionEdge.run(
                        `session:${srcSessId}`,
                        srcSessId,
                        `sess_${String(destIdx).padStart(3, "0")}`,
                        "follower",
                        null,
                    );
                }
            }

            // 1,000 execution_run personal follows across 100 distinct sourceKeys (10 accounts each)
            let afSeq = 0;
            for (let k = 0; k < 100; k += 1) {
                const srcSessId = `sess_${String(k).padStart(3, "0")}`;
                const runId = `run_${String(k).padStart(3, "0")}`;
                const sourceKey = `execution_run:session:${srcSessId}:${runId}`;
                for (let j = 0; j < 10; j += 1) {
                    afSeq += 1;
                    const accIdx = (k * 3 + j * 7) % 50;
                    const accId = `acc_${String(accIdx).padStart(3, "0")}`;
                    const following = j < 7 ? 1 : 0;
                    const notifyOnce = j === 7 || j === 8 ? '{"armed":true}' : null;
                    insertRunAccountFollow.run(
                        `af_run_${String(afSeq).padStart(5, "0")}`,
                        accId,
                        sourceKey,
                        srcSessId,
                        runId,
                        following,
                        notifyOnce,
                    );
                }
            }
            // 200 session personal follows for realistic mixed source kinds
            for (let s = 0; s < 50; s += 1) {
                const sessId = `sess_${String(s).padStart(3, "0")}`;
                for (let j = 0; j < 4; j += 1) {
                    afSeq += 1;
                    const accIdx = (s + j * 11) % 50;
                    insertSessionAccountFollow.run(
                        `af_sess_${String(afSeq).padStart(5, "0")}`,
                        `acc_${String(accIdx).padStart(3, "0")}`,
                        sessId,
                        `session:${sessId}`,
                    );
                }
            }

            sqliteDb.exec("COMMIT;");
            sqliteDb.exec("ANALYZE;");

            const explain = (label: string, sql: string, params: Array<string | number>): { plan: string[]; rowCount: number } => {
                const eqpRows = sqliteDb!
                    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                    .all(...params) as Array<{ id: number; parent: number; detail: string }>;
                const plan = eqpRows.map((row) => row.detail);
                const resultRows = sqliteDb!.prepare(sql).all(...params);
                console.log(`[SQLITE_EQP:${label}] ${plan.join(" | ")}`);
                return { plan, rowCount: resultRows.length };
            };

            const targetSourceKey = "execution_run:session:sess_042:run_042";

            // E1: sessionFollowEdgeService.ts:922-923 (listOtherSessionFollowers)
            const e1 = explain(
                "E1_edge_reverse_followers_ordered",
                `SELECT ${EDGE_SELECT_COLUMNS}
                 FROM "SessionFollowEdge"
                 WHERE "sourceKey" = ? AND "relation" = ?
                 ORDER BY "destinationSessionId" ASC`,
                [targetSourceKey, "follower"],
            );
            expect(e1.rowCount).toBe(10);

            // E2: sessionFollowEdgeService.ts:762-763 (invalidateRunFollowDestinationsInTx)
            const e2 = explain(
                "E2_edge_reverse_invalidation_covering",
                `SELECT "destinationSessionId"
                 FROM "SessionFollowEdge"
                 WHERE "sourceKey" = ? AND "relation" = ?`,
                [targetSourceKey, "follower"],
            );
            expect(e2.rowCount).toBe(10);

            // A1: accountFollowService.ts:269-271 (readOtherPersonalFollowerCensusInTx)
            const a1 = explain(
                "A1_account_follow_reverse_census",
                `SELECT ${ACCOUNT_FOLLOW_SELECT_COLUMNS}
                 FROM "AccountSessionFollow"
                 WHERE "sourceKey" = ? AND ("following" = 1 OR "notifyOnce" IS NOT NULL)`,
                [targetSourceKey],
            );
            expect(a1.rowCount).toBe(9);

            expect(
                e1.plan.some((line) =>
                    line.includes(`USING INDEX ${EDGE_INDEX_NAME} (sourceKey=? AND relation=?)`),
                ),
                `SQLite E1 did not use ${EDGE_INDEX_NAME}: ${e1.plan.join(" | ")}`,
            ).toBe(true);
            expect(
                e1.plan.some((line) => line.includes("TEMP B-TREE")),
                `SQLite E1 required TEMP B-TREE: ${e1.plan.join(" | ")}`,
            ).toBe(false);
            expect(
                e1.plan.some((line) => /\bSCAN\b/.test(line)),
                `SQLite E1 contained SCAN: ${e1.plan.join(" | ")}`,
            ).toBe(false);

            expect(
                e2.plan.some((line) =>
                    line.includes(`USING COVERING INDEX ${EDGE_INDEX_NAME} (sourceKey=? AND relation=?)`),
                ),
                `SQLite E2 did not use COVERING INDEX ${EDGE_INDEX_NAME}: ${e2.plan.join(" | ")}`,
            ).toBe(true);
            expect(
                e2.plan.some((line) => /\bSCAN\b/.test(line)),
                `SQLite E2 contained SCAN: ${e2.plan.join(" | ")}`,
            ).toBe(false);

            expect(
                a1.plan.some((line) =>
                    line.includes(`USING INDEX ${ACCOUNT_FOLLOW_INDEX_NAME} (sourceKey=?)`),
                ),
                `SQLite A1 did not use ${ACCOUNT_FOLLOW_INDEX_NAME}: ${a1.plan.join(" | ")}`,
            ).toBe(true);
            expect(
                a1.plan.some((line) => /\bSCAN\b/.test(line)),
                `SQLite A1 contained SCAN: ${a1.plan.join(" | ")}`,
            ).toBe(false);
        } finally {
            sqliteDb?.close();
            await rm(tempDir, { recursive: true, force: true });
        }
    }, 120_000);

    it("uses both indexes with zero Sort and zero Seq Scan on PostgreSQL (PGlite default planner)", async () => {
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

            await pg.exec(`
                INSERT INTO "Account" ("id", "publicKey", "createdAt", "updatedAt")
                SELECT 'acc_' || lpad(i::text, 3, '0'), 'pk_' || i, NOW(), NOW()
                FROM generate_series(0, 49) AS s(i);

                INSERT INTO "Session" ("id", "tag", "accountId", "metadata", "createdAt", "updatedAt", "lastActiveAt")
                SELECT 'sess_' || lpad(i::text, 3, '0'),
                       'tag_sess_' || lpad(i::text, 3, '0'),
                       'acc_' || lpad((i % 50)::text, 3, '0'),
                       '{}', NOW(), NOW(), NOW()
                FROM generate_series(0, 99) AS s(i);

                -- 1,000 execution_run follower edges across 100 distinct sourceKeys (10 destinations each)
                INSERT INTO "SessionFollowEdge" (
                    "sourceKey", "sourceExecutionRunSessionId", "sourceExecutionRunId",
                    "destinationSessionId", "relation", "managerSourceSessionId", "policyJson"
                )
                SELECT
                    'execution_run:session:sess_' || lpad(k::text, 3, '0') || ':run_' || lpad(k::text, 3, '0'),
                    'sess_' || lpad(k::text, 3, '0'),
                    'run_' || lpad(k::text, 3, '0'),
                    'sess_' || lpad(((k * 7 + j * 9) % 100)::text, 3, '0'),
                    'follower',
                    NULL,
                    '{"version":1}'
                FROM generate_series(0, 99) AS sk(k), generate_series(0, 9) AS sj(j)
                ORDER BY k, ((k * 7 + j * 9) % 100);

                -- 50 manager edges + 200 session follower edges
                INSERT INTO "SessionFollowEdge" (
                    "sourceKey", "sourceSessionId", "destinationSessionId",
                    "relation", "managerSourceSessionId", "policyJson"
                )
                SELECT
                    'session:sess_' || lpad(m::text, 3, '0'),
                    'sess_' || lpad(m::text, 3, '0'),
                    'sess_' || lpad((50 + m)::text, 3, '0'),
                    'manager',
                    'sess_' || lpad(m::text, 3, '0'),
                    '{"version":1}'
                FROM generate_series(0, 49) AS sm(m);

                INSERT INTO "SessionFollowEdge" (
                    "sourceKey", "sourceSessionId", "destinationSessionId",
                    "relation", "managerSourceSessionId", "policyJson"
                )
                SELECT
                    'session:sess_' || lpad(m::text, 3, '0'),
                    'sess_' || lpad(m::text, 3, '0'),
                    'sess_' || lpad((50 + ((m + j) % 50))::text, 3, '0'),
                    'follower',
                    NULL,
                    '{"version":1}'
                FROM generate_series(0, 49) AS sm(m), generate_series(0, 3) AS sj(j);

                -- 1,000 execution_run personal follows across 100 distinct sourceKeys (10 accounts each)
                INSERT INTO "AccountSessionFollow" (
                    "id", "accountId", "sourceKey", "sourceExecutionRunSessionId", "sourceExecutionRunId",
                    "following", "hasPersistentFollow", "includeInVoice", "notifyOnce"
                )
                SELECT
                    'af_run_' || lpad((k * 10 + j)::text, 5, '0'),
                    'acc_' || lpad(((k * 3 + j * 7) % 50)::text, 3, '0'),
                    'execution_run:session:sess_' || lpad(k::text, 3, '0') || ':run_' || lpad(k::text, 3, '0'),
                    'sess_' || lpad(k::text, 3, '0'),
                    'run_' || lpad(k::text, 3, '0'),
                    (j < 7),
                    true,
                    false,
                    CASE WHEN j IN (7, 8) THEN '{"armed":true}' ELSE NULL END
                FROM generate_series(0, 99) AS sk(k), generate_series(0, 9) AS sj(j)
                ORDER BY k, j;

                -- 200 session personal follows
                INSERT INTO "AccountSessionFollow" (
                    "id", "accountId", "sessionId", "sourceKey",
                    "following", "hasPersistentFollow", "includeInVoice", "notifyOnce"
                )
                SELECT
                    'af_sess_' || lpad((s * 4 + j)::text, 5, '0'),
                    'acc_' || lpad(((s + j * 11) % 50)::text, 3, '0'),
                    'sess_' || lpad(s::text, 3, '0'),
                    'session:sess_' || lpad(s::text, 3, '0'),
                    true,
                    true,
                    false,
                    NULL
                FROM generate_series(0, 49) AS ss(s), generate_series(0, 3) AS sj(j);
            `);

            await pg.query('VACUUM ANALYZE "Account"');
            await pg.query('VACUUM ANALYZE "Session"');
            await pg.query('VACUUM ANALYZE "SessionFollowEdge"');
            await pg.query('VACUUM ANALYZE "AccountSessionFollow"');

            // Default PostgreSQL planner — NO enable_seqscan = off!
            const explainPg = async (
                label: string,
                sql: string,
                params: Array<string | number>,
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

            const targetSourceKey = "execution_run:session:sess_042:run_042";

            // E1: sessionFollowEdgeService.ts:922-923 (listOtherSessionFollowers)
            const pgE1 = await explainPg(
                "PG_E1_edge_reverse_followers_ordered",
                `SELECT ${EDGE_SELECT_COLUMNS}
                 FROM "SessionFollowEdge"
                 WHERE "sourceKey" = $1 AND "relation" = $2
                 ORDER BY "destinationSessionId" ASC`,
                [targetSourceKey, "follower"],
            );

            // E2: sessionFollowEdgeService.ts:762-763 (invalidateRunFollowDestinationsInTx)
            const pgE2 = await explainPg(
                "PG_E2_edge_reverse_invalidation_covering",
                `SELECT "destinationSessionId"
                 FROM "SessionFollowEdge"
                 WHERE "sourceKey" = $1 AND "relation" = $2`,
                [targetSourceKey, "follower"],
            );

            // A1: accountFollowService.ts:269-271 (readOtherPersonalFollowerCensusInTx)
            const pgA1 = await explainPg(
                "PG_A1_account_follow_reverse_census",
                `SELECT ${ACCOUNT_FOLLOW_SELECT_COLUMNS}
                 FROM "AccountSessionFollow"
                 WHERE "sourceKey" = $1 AND ("following" = true OR "notifyOnce" IS NOT NULL)`,
                [targetSourceKey],
            );

            expect(pgE1.planRoot["Actual Rows"]).toBe(10);
            expect(pgE2.planRoot["Actual Rows"]).toBe(10);
            expect(pgA1.planRoot["Actual Rows"]).toBe(9);

            // E1 assertions: Index Scan using EDGE_INDEX_NAME, zero Sort, zero Seq Scan
            expect(
                pgE1.nodes.some(
                    (node) =>
                        node["Node Type"] === "Index Scan"
                        && node["Index Name"] === EDGE_INDEX_NAME,
                ),
                `PostgreSQL PG_E1 did not use Index Scan on ${EDGE_INDEX_NAME}:\n${pgE1.textPlan}`,
            ).toBe(true);
            expect(
                pgE1.nodes.some((node) => node["Node Type"] === "Sort" || node["Node Type"] === "Incremental Sort"),
                `PostgreSQL PG_E1 required Sort:\n${pgE1.textPlan}`,
            ).toBe(false);
            expect(
                pgE1.nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "SessionFollowEdge"),
                `PostgreSQL PG_E1 used Seq Scan on SessionFollowEdge:\n${pgE1.textPlan}`,
            ).toBe(false);

            // E2 assertions: Index Only Scan (or Index Scan) using EDGE_INDEX_NAME, zero Seq Scan
            expect(
                pgE2.nodes.some(
                    (node) =>
                        (node["Node Type"] === "Index Only Scan" || node["Node Type"] === "Index Scan")
                        && node["Index Name"] === EDGE_INDEX_NAME,
                ),
                `PostgreSQL PG_E2 did not use ${EDGE_INDEX_NAME}:\n${pgE2.textPlan}`,
            ).toBe(true);
            expect(
                pgE2.nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "SessionFollowEdge"),
                `PostgreSQL PG_E2 used Seq Scan on SessionFollowEdge:\n${pgE2.textPlan}`,
            ).toBe(false);

            // A1 assertions: Index Scan / Bitmap Index Scan using ACCOUNT_FOLLOW_INDEX_NAME, zero Seq Scan
            expect(
                pgA1.nodes.some(
                    (node) =>
                        (node["Node Type"] === "Index Scan" || node["Node Type"] === "Bitmap Index Scan")
                        && node["Index Name"] === ACCOUNT_FOLLOW_INDEX_NAME,
                ),
                `PostgreSQL PG_A1 did not use ${ACCOUNT_FOLLOW_INDEX_NAME}:\n${pgA1.textPlan}`,
            ).toBe(true);
            expect(
                pgA1.nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "AccountSessionFollow"),
                `PostgreSQL PG_A1 used Seq Scan on AccountSessionFollow:\n${pgA1.textPlan}`,
            ).toBe(false);
        } finally {
            await pg.close();
        }
    }, 120_000);
});
