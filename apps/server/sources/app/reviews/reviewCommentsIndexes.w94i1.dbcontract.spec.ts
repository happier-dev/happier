import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { runSqliteMigrationDeploy } from "../../../scripts/migrate.sqlite.deploy";
import { generateMySqlSchemaFromPostgres, generateSqliteSchemaFromPostgres } from "../../../scripts/schemaSync";

const SERVER_ROOT = join(import.meta.dirname, "../../..");
const MIGRATION_ID = "20261213053000_review_comments_session_run_and_finding_identity_indexes";
const SESSION_RUN_INDEX_NAME = "review_comments_account_session_run_updated_rev_id_idx";
const FINDING_IDENTITY_INDEX_NAME = "review_comments_finding_identity_review_idx";

// Matches COMMENT_SELECT_COLUMNS in apps/server/sources/app/reviews/comments/store.ts
const FULL_COMMENT_SELECT_COLUMNS = [
    "id",
    "account_id",
    "review_id",
    "round_ordinal",
    "project_id",
    "workspace_json",
    "workspace_id",
    "session_id",
    "run_id",
    "engine_id",
    "finding_id",
    "finding_identity",
    "finding_severity",
    "reviewed_fingerprint",
    "review_triage_status",
    "finding_scope_key",
    "create_client_mutation_id",
    "create_request_fingerprint",
    "thread_id",
    "parent_comment_id",
    "state",
    "flags_json",
    "anchor_json",
    "anchor_file_path",
    "anchor_folder_path",
    "snapshot_envelope_json",
    "body_envelope_json",
    "body_version",
    "author_json",
    "edits_json",
    "dispositions_json",
    "evidence_json",
    "transitions_json",
    "fingerprint_json",
    "linked_refs_json",
    "suggested_fix_json",
    "metadata_json",
    "tombstone_json",
    "server_revision",
    "created_at",
    "updated_at",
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

describe("W94-I1 review_comments session/run and finding_identity 3-engine indexes", () => {
    it("maintains 3-engine Prisma schema sync, 63-char PG NAMEDATALEN, InnoDB budget, and additive migration parity", async () => {
        expect(SESSION_RUN_INDEX_NAME.length).toBeLessThanOrEqual(63);
        expect(FINDING_IDENTITY_INDEX_NAME.length).toBeLessThanOrEqual(63);

        // InnoDB utf8mb4 key_length budget: VARCHAR(191) = 764B, BIGINT = 8B, INT = 4B (<= 3072B)
        expect(764 * 4 + 8 + 4).toBeLessThanOrEqual(3072);
        expect(764 * 2).toBeLessThanOrEqual(3072);

        const [pgSchema, sqliteSchema, mysqlSchema] = await Promise.all([
            readServerFile("prisma/schema.prisma"),
            readServerFile("prisma/sqlite/schema.prisma"),
            readServerFile("prisma/mysql/schema.prisma"),
        ]);

        expect(sqliteSchema).toBe(generateSqliteSchemaFromPostgres(pgSchema));
        expect(mysqlSchema).toBe(generateMySqlSchemaFromPostgres(pgSchema));

        const pgReviewComment = extractModel(pgSchema, "ReviewComment");
        expect(pgReviewComment).toContain(
            `@@index([accountId, sessionId, runId, updatedAt(sort: Desc), serverRevision(sort: Desc), id(sort: Desc)], map: "${SESSION_RUN_INDEX_NAME}")`,
        );
        expect(pgReviewComment).toContain(
            `@@index([findingIdentity, reviewId], map: "${FINDING_IDENTITY_INDEX_NAME}")`,
        );

        for (const [label, schema] of [
            ["sqlite", sqliteSchema],
            ["mysql", mysqlSchema],
        ] as const) {
            const model = extractModel(schema, "ReviewComment");
            expect(model, label).toContain(
                `@@index([accountId, sessionId, runId, updatedAt, serverRevision, id], map: "${SESSION_RUN_INDEX_NAME}")`,
            );
            expect(model, label).toContain(
                `@@index([findingIdentity, reviewId], map: "${FINDING_IDENTITY_INDEX_NAME}")`,
            );
        }

        const expectedDdls = [
            {
                path: `prisma/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX "${SESSION_RUN_INDEX_NAME}"`,
                    `ON "review_comments"("account_id", "session_id", "run_id", "updated_at" DESC, "server_revision" DESC, "id" DESC)`,
                    `CREATE INDEX "${FINDING_IDENTITY_INDEX_NAME}"`,
                    `ON "review_comments"("finding_identity", "review_id")`,
                ],
            },
            {
                path: `prisma/sqlite/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX "${SESSION_RUN_INDEX_NAME}"`,
                    `ON "review_comments"("account_id", "session_id", "run_id", "updated_at" DESC, "server_revision" DESC, "id" DESC)`,
                    `CREATE INDEX "${FINDING_IDENTITY_INDEX_NAME}"`,
                    `ON "review_comments"("finding_identity", "review_id")`,
                ],
            },
            {
                path: `prisma/mysql/migrations/${MIGRATION_ID}/migration.sql`,
                snippets: [
                    `CREATE INDEX \`${SESSION_RUN_INDEX_NAME}\``,
                    "ON `review_comments`(`account_id`, `session_id`, `run_id`, `updated_at` DESC, `server_revision` DESC, `id` DESC)",
                    `CREATE INDEX \`${FINDING_IDENTITY_INDEX_NAME}\``,
                    "ON `review_comments`(`finding_identity`, `review_id`)",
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
        const tempDir = await mkdtemp(join(tmpdir(), "w94-i1-review-comments-sqlite-"));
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
            const insertArtifact = sqliteDb.prepare(
                `INSERT INTO "Artifact" ("id", "accountId", "header", "headerVersion", "body", "bodyVersion", "dataEncryptionKey", "seq", "createdAt", "updatedAt") VALUES (?, ?, X'00', 1, X'00', 1, X'00', 1, 1700000000000, 1700000000000)`,
            );
            const insertComment = sqliteDb.prepare(
                `INSERT INTO "review_comments" (
                    "id", "account_id", "review_id", "round_ordinal", "project_id",
                    "session_id", "run_id", "finding_identity", "thread_id", "parent_comment_id",
                    "state", "flags_json", "anchor_json", "snapshot_envelope_json", "body_envelope_json",
                    "body_version", "author_json", "edits_json", "dispositions_json", "transitions_json",
                    "tombstone_json", "server_revision", "created_at", "updated_at"
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', '{}', '{}', 1, '{"kind":"user"}', '[]', '[]', '[]', NULL, ?, ?, ?)`,
            );

            for (let a = 0; a < 20; a += 1) {
                const accId = `acc_${String(a).padStart(3, "0")}`;
                insertAccount.run(accId, `pk_${accId}`);
            }
            for (let r = 0; r < 50; r += 1) {
                const revId = `rev_${String(r).padStart(3, "0")}`;
                const accId = `acc_${String(r % 20).padStart(3, "0")}`;
                insertArtifact.run(revId, accId);
            }

            const states = ["open", "open", "open", "resolved", "dismissed"] as const;

            // 2,000 personal comments across 20 accounts x 5 sessions x 2 runs (10 per run)
            let seq = 0;
            for (let a = 0; a < 20; a += 1) {
                const accId = `acc_${String(a).padStart(3, "0")}`;
                for (let s = 0; s < 5; s += 1) {
                    const sessId = `sess_${String(a).padStart(3, "0")}_${s}`;
                    for (let run = 0; run < 2; run += 1) {
                        const runId = `run_${String(a).padStart(3, "0")}_${s}_${run}`;
                        const count = a === 5 && s === 2 && run === 0 ? 30 : 10;
                        for (let k = 0; k < count; k += 1) {
                            seq += 1;
                            const cid = `cmt_p_${String(seq).padStart(5, "0")}`;
                            const state = states[seq % states.length]!;
                            const flags = seq % 11 === 0 ? '{"redacted":1}' : "{}";
                            const ts = 1700000000000 + seq * 1000;
                            insertComment.run(
                                cid,
                                accId,
                                null,
                                null,
                                `proj_${a}`,
                                sessId,
                                runId,
                                null,
                                `thr_p_${seq}`,
                                null,
                                state,
                                flags,
                                (seq % 5) + 1,
                                ts,
                                ts,
                            );
                        }
                    }
                }
            }

            // 1,000 review-attached finding comments across 50 reviews and 200 finding_identities (5 reviews per finding)
            for (let r = 0; r < 50; r += 1) {
                const revId = `rev_${String(r).padStart(3, "0")}`;
                const accId = `acc_${String(r % 20).padStart(3, "0")}`;
                for (let f = 0; f < 20; f += 1) {
                    seq += 1;
                    const fiIdx = ((r % 10) * 20 + f) % 200;
                    const fi = `fi_${String(fiIdx).padStart(3, "0")}`;
                    const cid = `cmt_r_${String(seq).padStart(5, "0")}`;
                    const ts = 1700005000000 + seq * 1000;
                    insertComment.run(
                        cid,
                        accId,
                        revId,
                        1,
                        `proj_${r % 20}`,
                        `sess_${String(r % 20).padStart(3, "0")}_0`,
                        `run_rev_${r}`,
                        fi,
                        `thr_r_${seq}`,
                        null,
                        "open",
                        "{}",
                        1,
                        ts,
                        ts,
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

            // A1: store.ts readCommentRows (session + run active personal comments)
            const a1 = explain(
                "A1_session_run_active",
                `SELECT ${FULL_COMMENT_SELECT_COLUMNS}
                 FROM review_comments
                 WHERE account_id = ? AND review_id IS NULL
                   AND session_id = ? AND run_id = ?
                   AND state NOT IN ('resolved', 'dismissed') AND tombstone_json IS NULL
                   AND COALESCE(json_extract(flags_json, '$.redacted'), 0) <> 1
                 ORDER BY updated_at DESC, server_revision DESC, id DESC
                 LIMIT ?`,
                ["acc_005", "sess_005_2", "run_005_2_0", 11],
            );
            expect(a1.rowCount).toBeGreaterThan(0);

            // A2: store.ts readCommentRows (session + run history cursor)
            const a2 = explain(
                "A2_session_run_history_cursor",
                `SELECT ${FULL_COMMENT_SELECT_COLUMNS}
                 FROM review_comments
                 WHERE account_id = ? AND review_id IS NULL
                   AND session_id = ? AND run_id = ?
                   AND (updated_at < ?
                     OR (updated_at = ? AND server_revision < ?)
                     OR (updated_at = ? AND server_revision = ? AND id < ?))
                 ORDER BY updated_at DESC, server_revision DESC, id DESC
                 LIMIT ?`,
                [
                    "acc_005",
                    "sess_005_2",
                    "run_005_2_0",
                    1700000560000,
                    1700000560000,
                    3,
                    1700000560000,
                    3,
                    "cmt_p_00560",
                    11,
                ],
            );
            expect(a2.rowCount).toBeGreaterThan(0);

            // A3: store.ts readCommentRows (session-scoped without run_id)
            const a3 = explain(
                "A3_session_scoped_active",
                `SELECT ${FULL_COMMENT_SELECT_COLUMNS}
                 FROM review_comments
                 WHERE account_id = ? AND review_id IS NULL
                   AND session_id = ?
                   AND state NOT IN ('resolved', 'dismissed') AND tombstone_json IS NULL
                   AND COALESCE(json_extract(flags_json, '$.redacted'), 0) <> 1
                 ORDER BY updated_at DESC, server_revision DESC, id DESC
                 LIMIT ?`,
                ["acc_005", "sess_005_2", 11],
            );
            expect(a3.rowCount).toBeGreaterThan(0);

            // B1: reviewListService.ts readReviewSeenBeforeInTx (cross-review lookup by finding_identity)
            const b1 = explain(
                "B1_finding_identity_cross_review",
                `SELECT review_id
                 FROM review_comments
                 WHERE finding_identity = ?
                   AND parent_comment_id IS NULL
                   AND tombstone_json IS NULL
                   AND review_id IS NOT NULL`,
                ["fi_042"],
            );
            expect(b1.rowCount).toBe(5);

            // B2: covering cross-review lookup by finding_identity excluding current review
            const b2 = explain(
                "B2_finding_identity_excluding_review",
                `SELECT review_id
                 FROM review_comments
                 WHERE finding_identity = ?
                   AND review_id IS NOT NULL
                   AND review_id <> ?`,
                ["fi_042", "rev_002"],
            );
            expect(b2.rowCount).toBe(4);

            // B3: joined finding_identity cross-review lookup with Artifact
            const b3 = explain(
                "B3_finding_identity_artifact_join",
                `SELECT a."id" AS artifact_id, c."id" AS comment_id
                 FROM "Artifact" a
                 INNER JOIN "review_comments" c ON c."review_id" = a."id"
                 WHERE c."finding_identity" = ?
                   AND c."parent_comment_id" IS NULL
                   AND c."tombstone_json" IS NULL
                   AND a."accountId" = ?`,
                ["fi_042", "acc_002"],
            );
            expect(b3.rowCount).toBeGreaterThan(0);

            for (const [label, result] of [
                ["A1_session_run_active", a1],
                ["A2_session_run_history_cursor", a2],
            ] as const) {
                expect(
                    result.plan.some((line) =>
                        line.includes(
                            `USING INDEX ${SESSION_RUN_INDEX_NAME} (account_id=? AND session_id=? AND run_id=?)`,
                        ),
                    ),
                    `SQLite ${label} did not use ${SESSION_RUN_INDEX_NAME}: ${result.plan.join(" | ")}`,
                ).toBe(true);
                expect(
                    result.plan.some((line) => line.includes("TEMP B-TREE")),
                    `SQLite ${label} required TEMP B-TREE: ${result.plan.join(" | ")}`,
                ).toBe(false);
                expect(
                    result.plan.some((line) => /\bSCAN\b/.test(line)),
                    `SQLite ${label} contained SCAN: ${result.plan.join(" | ")}`,
                ).toBe(false);
            }

            expect(
                a3.plan.some((line) =>
                    line.includes(`USING INDEX ${SESSION_RUN_INDEX_NAME} (account_id=? AND session_id=?)`),
                ),
                `SQLite A3_session_scoped_active did not use ${SESSION_RUN_INDEX_NAME} prefix: ${a3.plan.join(" | ")}`,
            ).toBe(true);
            expect(a3.plan.some((line) => /\bSCAN\b/.test(line))).toBe(false);

            for (const [label, result] of [
                ["B1_finding_identity_cross_review", b1],
                ["B2_finding_identity_excluding_review", b2],
                ["B3_finding_identity_artifact_join", b3],
            ] as const) {
                expect(
                    result.plan.some((line) =>
                        line.includes(`INDEX ${FINDING_IDENTITY_INDEX_NAME} (finding_identity=?`),
                    ),
                    `SQLite ${label} did not use ${FINDING_IDENTITY_INDEX_NAME}: ${result.plan.join(" | ")}`,
                ).toBe(true);
                expect(
                    result.plan.some((line) => /\bSCAN\b/.test(line)),
                    `SQLite ${label} contained SCAN: ${result.plan.join(" | ")}`,
                ).toBe(false);
            }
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
                FROM generate_series(0, 19) AS s(i);

                INSERT INTO "Artifact" ("id", "accountId", "header", "headerVersion", "body", "bodyVersion", "dataEncryptionKey", "seq", "createdAt", "updatedAt")
                SELECT 'rev_' || lpad(i::text, 3, '0'),
                       'acc_' || lpad((i % 20)::text, 3, '0'),
                       decode('00', 'hex'), 1, decode('00', 'hex'), 1, decode('00', 'hex'), 1, NOW(), NOW()
                FROM generate_series(0, 49) AS s(i);

                -- 2,000 personal comments across 20 accounts x 5 sessions x 2 runs (10/run, plus 20 extra on target run)
                INSERT INTO "review_comments" (
                    "id", "account_id", "review_id", "round_ordinal", "project_id",
                    "session_id", "run_id", "finding_identity", "thread_id", "parent_comment_id",
                    "state", "flags_json", "anchor_json", "snapshot_envelope_json", "body_envelope_json",
                    "body_version", "author_json", "edits_json", "dispositions_json", "transitions_json",
                    "tombstone_json", "server_revision", "created_at", "updated_at"
                )
                SELECT
                    'cmt_p_' || lpad(i::text, 5, '0'),
                    'acc_' || lpad((i % 20)::text, 3, '0'),
                    NULL,
                    NULL,
                    'proj_' || (i % 20),
                    'sess_' || lpad((i % 20)::text, 3, '0') || '_' || ((i / 20) % 5),
                    'run_' || lpad((i % 20)::text, 3, '0') || '_' || ((i / 20) % 5) || '_' || ((i / 100) % 2),
                    NULL,
                    'thr_p_' || i,
                    NULL,
                    (ARRAY['open','open','open','resolved','dismissed'])[1 + (i % 5)],
                    CASE WHEN i % 11 = 0 THEN '{"redacted":true}' ELSE '{}' END,
                    '{}', '{}', '{}', 1, '{"kind":"user"}', '[]', '[]', '[]',
                    NULL,
                    (i % 5) + 1,
                    1700000000000 + i * 1000,
                    1700000000000 + i * 1000
                FROM generate_series(1, 2000) AS s(i);

                INSERT INTO "review_comments" (
                    "id", "account_id", "review_id", "round_ordinal", "project_id",
                    "session_id", "run_id", "finding_identity", "thread_id", "parent_comment_id",
                    "state", "flags_json", "anchor_json", "snapshot_envelope_json", "body_envelope_json",
                    "body_version", "author_json", "edits_json", "dispositions_json", "transitions_json",
                    "tombstone_json", "server_revision", "created_at", "updated_at"
                )
                SELECT
                    'cmt_pt_' || lpad(k::text, 5, '0'),
                    'acc_005',
                    NULL,
                    NULL,
                    'proj_5',
                    'sess_005_2',
                    'run_005_2_0',
                    NULL,
                    'thr_pt_' || k,
                    NULL,
                    (ARRAY['open','open','open','resolved','dismissed'])[1 + (k % 5)],
                    '{}',
                    '{}', '{}', '{}', 1, '{"kind":"user"}', '[]', '[]', '[]',
                    NULL,
                    (k % 5) + 1,
                    1700003000000 + k * 1000,
                    1700003000000 + k * 1000
                FROM generate_series(1, 20) AS s(k);

                -- 1,000 review-attached finding comments across 50 reviews and 200 finding_identities (5 reviews per finding)
                INSERT INTO "review_comments" (
                    "id", "account_id", "review_id", "round_ordinal", "project_id",
                    "session_id", "run_id", "finding_identity", "thread_id", "parent_comment_id",
                    "state", "flags_json", "anchor_json", "snapshot_envelope_json", "body_envelope_json",
                    "body_version", "author_json", "edits_json", "dispositions_json", "transitions_json",
                    "tombstone_json", "server_revision", "created_at", "updated_at"
                )
                SELECT
                    'cmt_r_' || lpad((r * 20 + f)::text, 5, '0'),
                    'acc_' || lpad((r % 20)::text, 3, '0'),
                    'rev_' || lpad(r::text, 3, '0'),
                    1,
                    'proj_' || (r % 20),
                    'sess_' || lpad((r % 20)::text, 3, '0') || '_0',
                    'run_rev_' || r,
                    'fi_' || lpad((((r % 10) * 20 + f) % 200)::text, 3, '0'),
                    'thr_r_' || (r * 20 + f),
                    NULL,
                    'open',
                    '{}',
                    '{}', '{}', '{}', 1, '{"kind":"user"}', '[]', '[]', '[]',
                    NULL,
                    1,
                    1700005000000 + (r * 20 + f) * 1000,
                    1700005000000 + (r * 20 + f) * 1000
                FROM generate_series(0, 49) AS sr(r), generate_series(0, 19) AS sf(f);
            `);

            await pg.query('VACUUM ANALYZE "Account"');
            await pg.query('VACUUM ANALYZE "Artifact"');
            await pg.query('VACUUM ANALYZE "review_comments"');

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

            // A1: store.ts readCommentRows (session + run active personal comments)
            const pgA1 = await explainPg(
                "PG_A1_session_run_active",
                `SELECT ${FULL_COMMENT_SELECT_COLUMNS}
                 FROM review_comments
                 WHERE account_id = $1 AND review_id IS NULL
                   AND session_id = $2 AND run_id = $3
                   AND state NOT IN ('resolved', 'dismissed') AND tombstone_json IS NULL
                   AND COALESCE(CAST(flags_json AS jsonb)->>'redacted', 'false') <> 'true'
                 ORDER BY updated_at DESC, server_revision DESC, id DESC
                 LIMIT 11`,
                ["acc_005", "sess_005_2", "run_005_2_0"],
            );

            // A2: store.ts readCommentRows (session + run history cursor)
            const pgA2 = await explainPg(
                "PG_A2_session_run_history_cursor",
                `SELECT ${FULL_COMMENT_SELECT_COLUMNS}
                 FROM review_comments
                 WHERE account_id = $1 AND review_id IS NULL
                   AND session_id = $2 AND run_id = $3
                   AND (updated_at < $4
                     OR (updated_at = $4 AND server_revision < $5)
                     OR (updated_at = $4 AND server_revision = $5 AND id < $6))
                 ORDER BY updated_at DESC, server_revision DESC, id DESC
                 LIMIT 11`,
                ["acc_005", "sess_005_2", "run_005_2_0", 1700003015000, 3, "cmt_pt_00015"],
            );

            // A3: store.ts readCommentRows (session-scoped without run_id)
            const pgA3 = await explainPg(
                "PG_A3_session_scoped_active",
                `SELECT ${FULL_COMMENT_SELECT_COLUMNS}
                 FROM review_comments
                 WHERE account_id = $1 AND review_id IS NULL
                   AND session_id = $2
                   AND state NOT IN ('resolved', 'dismissed') AND tombstone_json IS NULL
                   AND COALESCE(CAST(flags_json AS jsonb)->>'redacted', 'false') <> 'true'
                 ORDER BY updated_at DESC, server_revision DESC, id DESC
                 LIMIT 11`,
                ["acc_005", "sess_005_2"],
            );

            // B1: reviewListService.ts readReviewSeenBeforeInTx (cross-review lookup by finding_identity)
            const pgB1 = await explainPg(
                "PG_B1_finding_identity_cross_review",
                `SELECT review_id
                 FROM review_comments
                 WHERE finding_identity = $1
                   AND parent_comment_id IS NULL
                   AND tombstone_json IS NULL
                   AND review_id IS NOT NULL`,
                ["fi_042"],
            );

            // B2: covering cross-review lookup by finding_identity excluding current review
            const pgB2 = await explainPg(
                "PG_B2_finding_identity_excluding_review",
                `SELECT review_id
                 FROM review_comments
                 WHERE finding_identity = $1
                   AND review_id IS NOT NULL
                   AND review_id <> $2`,
                ["fi_042", "rev_002"],
            );

            // B3: joined finding_identity cross-review lookup with Artifact
            const pgB3 = await explainPg(
                "PG_B3_finding_identity_artifact_join",
                `SELECT a."id" AS artifact_id, c."id" AS comment_id
                 FROM "Artifact" a
                 INNER JOIN "review_comments" c ON c."review_id" = a."id"
                 WHERE c."finding_identity" = $1
                   AND c."parent_comment_id" IS NULL
                   AND c."tombstone_json" IS NULL
                   AND a."accountId" = $2`,
                ["fi_042", "acc_002"],
            );

            for (const [label, res] of [
                ["PG_A1_session_run_active", pgA1],
                ["PG_A2_session_run_history_cursor", pgA2],
            ] as const) {
                expect(
                    res.nodes.some(
                        (node) =>
                            node["Node Type"] === "Index Scan"
                            && node["Index Name"] === SESSION_RUN_INDEX_NAME,
                    ),
                    `PostgreSQL ${label} did not use Index Scan on ${SESSION_RUN_INDEX_NAME}:\n${res.textPlan}`,
                ).toBe(true);
                expect(
                    res.nodes.some((node) => node["Node Type"] === "Sort" || node["Node Type"] === "Incremental Sort"),
                    `PostgreSQL ${label} required Sort:\n${res.textPlan}`,
                ).toBe(false);
                expect(
                    res.nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "review_comments"),
                    `PostgreSQL ${label} used Seq Scan on review_comments:\n${res.textPlan}`,
                ).toBe(false);
            }

            expect(
                pgA3.nodes.some(
                    (node) =>
                        (node["Node Type"] === "Index Scan" || node["Node Type"] === "Bitmap Index Scan")
                        && node["Index Name"] === SESSION_RUN_INDEX_NAME,
                ),
                `PostgreSQL PG_A3_session_scoped_active did not use ${SESSION_RUN_INDEX_NAME}:\n${pgA3.textPlan}`,
            ).toBe(true);
            expect(
                pgA3.nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "review_comments"),
                `PostgreSQL PG_A3_session_scoped_active used Seq Scan on review_comments:\n${pgA3.textPlan}`,
            ).toBe(false);

            for (const [label, res] of [
                ["PG_B1_finding_identity_cross_review", pgB1],
                ["PG_B2_finding_identity_excluding_review", pgB2],
                ["PG_B3_finding_identity_artifact_join", pgB3],
            ] as const) {
                expect(
                    res.nodes.some(
                        (node) =>
                            (node["Node Type"] === "Index Scan"
                                || node["Node Type"] === "Index Only Scan"
                                || node["Node Type"] === "Bitmap Index Scan")
                            && node["Index Name"] === FINDING_IDENTITY_INDEX_NAME,
                    ),
                    `PostgreSQL ${label} did not use ${FINDING_IDENTITY_INDEX_NAME}:\n${res.textPlan}`,
                ).toBe(true);
                expect(
                    res.nodes.some((node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "review_comments"),
                    `PostgreSQL ${label} used Seq Scan on review_comments:\n${res.textPlan}`,
                ).toBe(false);
            }
        } finally {
            await pg.close();
        }
    }, 120_000);
});
