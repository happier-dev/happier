import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { PGlite } from "@electric-sql/pglite";

import { applyPostgresMigrations, applySqliteMigrations } from "./prismaMigrations";

const execFileAsync = promisify(execFile);
const maxMysqlIdentifierLength = 64;

async function createMigrationDir(prefix: string, migrations: ReadonlyArray<Readonly<{ name: string; sql: string }>>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    for (const migration of migrations) {
        const migrationDir = join(dir, migration.name);
        await mkdir(migrationDir, { recursive: true });
        await writeFile(join(migrationDir, "migration.sql"), migration.sql, "utf8");
    }
    return dir;
}

describe('SQLite migration failure identity', () => {
    it('names the exact failing migration after earlier pending SQL succeeds', async () => {
        const first = '20260101000000_first';
        const failed = '20260102000000_invalid';
        const migrationsDir = await createMigrationDir('happier-migration-failure-', [
            { name: first, sql: 'CREATE TABLE RetainedProbe (id TEXT PRIMARY KEY); INSERT INTO RetainedProbe VALUES (\'retained\');' },
            { name: failed, sql: 'THIS IS INVALID SQL;' },
        ]);
        const databasePath = join(migrationsDir, 'probe.sqlite');
        try {
            await expect(applySqliteMigrations({ databasePath, migrationsDir })).rejects.toMatchObject({
                code: 'ESQLITEMIGRATIONFAILED', migrationName: failed,
            });
            const { DatabaseSync } = await import('node:sqlite');
            const database = new DatabaseSync(databasePath, { readOnly: true });
            try {
                expect(database.prepare('SELECT migration_name FROM _prisma_migrations').all())
                    .toEqual([{ migration_name: first }]);
                expect(database.prepare('SELECT id FROM RetainedProbe').get()).toMatchObject({ id: 'retained' });
            } finally { database.close(); }
            await expect(applySqliteMigrations({ databasePath: migrationsDir, migrationsDir }))
                .rejects.not.toHaveProperty('migrationName');
        } finally { await rm(migrationsDir, { recursive: true, force: true }); }
    });
});

async function listMigrationSqlFiles(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...await listMigrationSqlFiles(path));
        } else if (entry.isFile() && entry.name === "migration.sql") {
            files.push(path);
        }
    }
    return files.sort((left, right) => left.localeCompare(right));
}

function readCreatedIndexOrConstraintIdentifiers(sql: string): string[] {
    const identifiers: string[] = [];
    const patterns = [
        /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]([^`"]+)[`"]/gi,
        /(?:^|[,\n]\s*)(?:UNIQUE\s+)?INDEX\s+[`"]([^`"]+)[`"]/gi,
        /\bCONSTRAINT\s+[`"]([^`"]+)[`"]/gi,
    ];

    for (const pattern of patterns) {
        for (const match of sql.matchAll(pattern)) {
            const identifier = match[1]?.trim();
            if (identifier) {
                identifiers.push(identifier);
            }
        }
    }

    return identifiers;
}

function readDroppedIndexIdentifiers(sql: string): string[] {
    const identifiers: string[] = [];
    const pattern = /\bDROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?[`"]([^`"]+)[`"]/gi;
    for (const match of sql.matchAll(pattern)) {
        const identifier = match[1]?.trim();
        if (identifier) {
            identifiers.push(identifier);
        }
    }
    return identifiers;
}

function readRenamedIndexPairs(sql: string): Array<Readonly<{ from: string; to: string }>> {
    const pairs: Array<Readonly<{ from: string; to: string }>> = [];
    const patterns = [
        /\bALTER\s+INDEX\s+[`"]([^`"]+)[`"]\s+RENAME\s+TO\s+[`"]([^`"]+)[`"]/gi,
        /\bRENAME\s+INDEX\s+[`"]([^`"]+)[`"]\s+TO\s+[`"]([^`"]+)[`"]/gi,
    ];

    for (const pattern of patterns) {
        for (const match of sql.matchAll(pattern)) {
            const from = match[1]?.trim();
            const to = match[2]?.trim();
            if (from && to) {
                pairs.push(Object.freeze({ from, to }));
            }
        }
    }

    return pairs;
}

describe("Prisma migration identifier hygiene", () => {
    it("selects migration files deterministically regardless of whether git tracks them", async () => {
        const repoRoot = await mkdtemp(join(tmpdir(), "happier-migration-hygiene-git-state-"));
        const migrationRoot = "prisma/mysql/migrations";

        try {
            await execFileAsync("git", ["init", "--quiet"], { cwd: repoRoot });
            for (const migration of [
                { name: "20200102000000_second", sql: "SELECT 2;" },
                { name: "20200101000000_first", sql: "SELECT 1;" },
            ]) {
                const migrationDir = join(repoRoot, migrationRoot, migration.name);
                await mkdir(migrationDir, { recursive: true });
                await writeFile(join(migrationDir, "migration.sql"), migration.sql, "utf8");
            }

            const beforeStaging = await listMigrationSqlFiles(join(repoRoot, migrationRoot));
            await execFileAsync("git", ["add", "--", migrationRoot], { cwd: repoRoot });
            const afterStaging = await listMigrationSqlFiles(join(repoRoot, migrationRoot));
            await execFileAsync(
                "git",
                [
                    "-c",
                    "user.name=Migration Hygiene Test",
                    "-c",
                    "user.email=migration-hygiene@example.invalid",
                    "commit",
                    "--quiet",
                    "-m",
                    "fixture",
                ],
                { cwd: repoRoot },
            );
            const afterCommit = await listMigrationSqlFiles(join(repoRoot, migrationRoot));

            expect(beforeStaging.map((file) => file.slice(repoRoot.length + 1))).toEqual([
                "prisma/mysql/migrations/20200101000000_first/migration.sql",
                "prisma/mysql/migrations/20200102000000_second/migration.sql",
            ]);
            expect(afterStaging).toEqual(beforeStaging);
            expect(afterCommit).toEqual(beforeStaging);
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it("enforces MySQL migration identifier and collation hygiene", async () => {
        // PostgreSQL's identifier limit is checked in migrationsConsistency.spec.ts.
        // SQLite accepts longer constraint names.
        const mysqlMigrations = join(__dirname, "../prisma/mysql/migrations");
        const createTimeViolations: string[] = [];
        const mysqlCollationViolations: string[] = [];
        const renameTargetViolations: string[] = [];
        const finalViolations: string[] = [];
        const finalIdentifiers = new Set<string>();

        for (const file of await listMigrationSqlFiles(mysqlMigrations)) {
            const sql = await readFile(file, "utf8");
            const migration = `${basename(dirname(file))}/${basename(file)}`;
            const droppedIndexes = readDroppedIndexIdentifiers(sql);
            const renamedIndexes = readRenamedIndexPairs(sql);
            const legacyIndexReferences = new Set([...droppedIndexes, ...renamedIndexes.map(({ from }) => from)]);

            for (const identifier of droppedIndexes) finalIdentifiers.delete(identifier);
            for (const { from, to } of renamedIndexes) {
                if (to.length > maxMysqlIdentifierLength) {
                    renameTargetViolations.push(`${migration}:${to.length}:${to}`);
                }
                finalIdentifiers.delete(from);
                finalIdentifiers.add(to);
            }
            for (const identifier of readCreatedIndexOrConstraintIdentifiers(sql)) {
                if (identifier.length > maxMysqlIdentifierLength) {
                    createTimeViolations.push(`${migration}:${identifier.length}:${identifier}`);
                }
                finalIdentifiers.add(identifier);
            }
            for (const match of sql.matchAll(/`([^`]+)`/g)) {
                const identifier = match[1] ?? "";
                if (identifier.length > maxMysqlIdentifierLength && !legacyIndexReferences.has(identifier)) {
                    createTimeViolations.push(`${migration}:${identifier.length}:${identifier}`);
                }
            }
            for (const match of sql.matchAll(/CREATE TABLE\s+`[^`]+`\s*\([\s\S]*?\)\s*(?:DEFAULT[^;]+)?;/g)) {
                const statement = match[0];
                if (statement.includes("VARCHAR") && !/DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;/.test(statement)) {
                    mysqlCollationViolations.push(migration);
                }
            }
        }

        for (const identifier of finalIdentifiers) {
            if (identifier.length > maxMysqlIdentifierLength) {
                finalViolations.push(`mysql:${identifier.length}:${identifier}`);
            }
        }

        expect({
            createTimeViolations,
            mysqlCollationViolations,
            renameTargetViolations,
            finalViolations,
        }).toEqual({
            createTimeViolations: [],
            mysqlCollationViolations: [],
            renameTargetViolations: [],
            finalViolations: [],
        });
    });
});

describe("applySqliteMigrations", () => {
    it("upgrades a predecessor SQLite SessionMessage table through the actual row-revision migration", async () => {
        const serverRoot = join(import.meta.dirname, "..");
        const migrationName = "20260810190000_add_session_message_row_revision";
        const migrationSql = await readFile(
            join(serverRoot, "prisma", "sqlite", "migrations", migrationName, "migration.sql"),
            "utf8",
        );
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-row-revision-", [{
            name: migrationName,
            sql: migrationSql,
        }]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-row-revision-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            const { DatabaseSync } = await import("node:sqlite");
            const predecessor = new DatabaseSync(dbPath);
            try {
                predecessor.exec('CREATE TABLE "SessionMessage" ("id" TEXT NOT NULL PRIMARY KEY);');
            } finally {
                predecessor.close();
            }

            await expect(
                applySqliteMigrations({ databasePath: dbPath, migrationsDir }),
            ).resolves.toEqual({ applied: [migrationName] });

            const upgraded = new DatabaseSync(dbPath);
            try {
                expect(upgraded.prepare(`
                    SELECT "rowRevision" FROM "SessionMessage" WHERE "id" = 'missing'
                `).all()).toEqual([]);
                upgraded.exec(`INSERT INTO "SessionMessage" ("id") VALUES ('message');`);
                expect(upgraded.prepare(`
                    SELECT "rowRevision" FROM "SessionMessage" WHERE "id" = 'message'
                `).get()).toEqual({ rowRevision: 0 });
            } finally {
                upgraded.close();
            }
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects migration directories that are missing migration.sql", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-missing-sql-", []);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-missing-sql-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            await mkdir(join(migrationsDir, "20260101000000_missing_sql"), { recursive: true });

            await expect(applySqliteMigrations({ databasePath: dbPath, migrationsDir })).rejects.toThrow(
                /missing migration\.sql/i,
            );
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("applies pending sqlite migrations and records them in _prisma_migrations", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-", [
            { name: "20260101000000_first", sql: 'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);' },
            { name: "20260102000000_second", sql: 'ALTER TABLE "Account" ADD COLUMN "name" TEXT;' },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            const result = await applySqliteMigrations({ databasePath: dbPath, migrationsDir });
            expect(result.applied).toEqual(["20260101000000_first", "20260102000000_second"]);

            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(dbPath);
            try {
                const applied = db
                    .prepare('SELECT migration_name FROM _prisma_migrations ORDER BY migration_name')
                    .all() as Array<{ migration_name: string }>;
                expect(applied.map((row) => row.migration_name)).toEqual(result.applied);
                const rows = db.prepare('PRAGMA table_info("Account")').all() as Array<{ name: string }>;
                expect(rows.map((row) => row.name)).toContain("name");
            } finally {
                db.close();
            }
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("applies the requested busy timeout before SQLite migration statements", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-timeout-", [
            {
                name: "20260101000000_timeout_probe",
                sql: "CREATE TABLE BusyTimeoutProbe AS SELECT timeout FROM pragma_busy_timeout;",
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-timeout-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            await applySqliteMigrations({
                databasePath: dbPath,
                migrationsDir,
                busyTimeoutMs: 12_000,
            });

            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(dbPath);
            try {
                expect(db.prepare("SELECT timeout FROM BusyTimeoutProbe").get()).toEqual({
                    timeout: 12_000,
                });
            } finally {
                db.close();
            }
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects sqlite migrations when an applied checksum drifts from the migration file", async () => {
        const migrations = [
            { name: "20260101000000_first", sql: 'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);' },
        ] as const;
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-drift-", migrations);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-drift-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            await applySqliteMigrations({ databasePath: dbPath, migrationsDir });
            await writeFile(
                join(migrationsDir, migrations[0].name, "migration.sql"),
                'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY, "name" TEXT);',
                "utf8",
            );

            await expect(applySqliteMigrations({ databasePath: dbPath, migrationsDir })).rejects.toThrow(
                /checksum mismatch/i,
            );
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects renamed sqlite migrations when duplicate DDL cannot prove the existing schema shape", async () => {
        const migrationName = "20260101123000_add_pending_delivery_state";
        const olderMigrationName = "20260101180000_add_pending_delivery_state";
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-renamed-", [
            {
                name: migrationName,
                sql: [
                    'ALTER TABLE "SessionPendingMessage" ADD COLUMN "deliveryState" TEXT;',
                    'ALTER TABLE "SessionPendingMessage" ADD COLUMN "deliveryBlockedReason" TEXT;',
                    'CREATE INDEX "SessionPendingMessage_sid_status_dstate_position_idx"',
                    'ON "SessionPendingMessage"("sessionId", "status", "deliveryState", "position");',
                ].join("\n"),
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-renamed-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(dbPath);
            try {
                db.exec(
                    [
                        'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);',
                        'CREATE TABLE "SessionPendingMessage" (',
                        '  "id" TEXT PRIMARY KEY,',
                        '  "sessionId" TEXT NOT NULL,',
                        '  "status" TEXT NOT NULL,',
                        '  "position" INTEGER NOT NULL,',
                        '  "deliveryState" TEXT,',
                        '  "deliveryBlockedReason" TEXT',
                        ');',
                        'CREATE INDEX "SessionPendingMessage_sid_status_dstate_position_idx"',
                        'ON "SessionPendingMessage"("sessionId", "status", "deliveryState", "position");',
                        "CREATE TABLE _prisma_migrations (",
                        "  id TEXT PRIMARY KEY,",
                        "  checksum TEXT NOT NULL,",
                        "  finished_at DATETIME,",
                        "  migration_name TEXT NOT NULL,",
                        "  logs TEXT,",
                        "  rolled_back_at DATETIME,",
                        "  started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,",
                        "  applied_steps_count INTEGER NOT NULL DEFAULT 0",
                        ");",
                        "INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count)",
                        `VALUES ('older-migration-id', 'older-checksum', CURRENT_TIMESTAMP, '${olderMigrationName}', 1);`,
                    ].join("\n"),
                );
            } finally {
                db.close();
            }

            await expect(applySqliteMigrations({ databasePath: dbPath, migrationsDir })).rejects.toThrow(
                /cannot be marked applied safely/i,
            );

            const checkDb = new DatabaseSync(dbPath);
            try {
                const applied = checkDb
                    .prepare("SELECT migration_name FROM _prisma_migrations")
                    .all() as Array<{ migration_name: string }>;
                expect(applied.map((row) => row.migration_name)).toEqual([olderMigrationName]);
            } finally {
                checkDb.close();
            }
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects unsafe sqlite legacy migration backfills when later statements are still unapplied", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-legacy-", [
            {
                name: "20260101000000_first",
                sql: [
                    'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);',
                    'CREATE TABLE "Widget" ("id" TEXT PRIMARY KEY);',
                ].join("\n"),
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-legacy-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(dbPath);
            try {
                db.exec('CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);');
            } finally {
                db.close();
            }

            await expect(applySqliteMigrations({ databasePath: dbPath, migrationsDir })).rejects.toThrow(
                /cannot be marked applied safely/i,
            );
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects sqlite legacy migration backfills when an existing table has the wrong shape", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-legacy-shape-", [
            {
                name: "20260101000000_first",
                sql: 'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY, "requiredValue" TEXT NOT NULL);',
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-legacy-shape-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(dbPath);
            try {
                db.exec('CREATE TABLE "Account" ("id" TEXT PRIMARY KEY, "requiredValue" TEXT);');
            } finally {
                db.close();
            }

            await expect(applySqliteMigrations({ databasePath: dbPath, migrationsDir })).rejects.toThrow(
                /cannot be marked applied safely/i,
            );
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("records sqlite legacy migrations when only transaction wrappers and idempotent cleanup statements remain", async () => {
        const migrationName = "20260101000000_first";
        const migrationsDir = await createMigrationDir("happier-prisma-sqlite-legacy-safe-", [
            {
                name: migrationName,
                sql: [
                    "BEGIN;",
                    'DROP INDEX IF EXISTS "Account_old_idx";',
                    "COMMIT;",
                ].join("\n"),
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-sqlite-legacy-safe-db-"));
        const dbPath = join(dataDir, "test.sqlite");

        try {
            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(dbPath);
            try {
                db.exec('CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);');
            } finally {
                db.close();
            }

            const result = await applySqliteMigrations({ databasePath: dbPath, migrationsDir });
            expect(result.applied).toEqual([migrationName]);

            const checkDb = new DatabaseSync(dbPath);
            try {
                const applied = checkDb
                    .prepare('SELECT migration_name FROM _prisma_migrations ORDER BY migration_name')
                    .all() as Array<{ migration_name: string }>;
                expect(applied.map((row) => row.migration_name)).toEqual([migrationName]);
            } finally {
                checkDb.close();
            }
        } finally {
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });
});

describe("applyPostgresMigrations", () => {
    it("applies pending postgres migrations to a pglite database and records them", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-postgres-", [
            { name: "20260101000000_first", sql: 'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);' },
            { name: "20260102000000_second", sql: 'ALTER TABLE "Account" ADD COLUMN "name" TEXT;' },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-pglite-"));
        const db = new PGlite(dataDir);

        try {
            await db.waitReady;
            const result = await applyPostgresMigrations({ db, migrationsDir });
            expect(result.applied).toEqual(["20260101000000_first", "20260102000000_second"]);

            const applied = await db.query('SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name');
            expect(applied.rows.map((row) => String((row as { migration_name: string }).migration_name))).toEqual(result.applied);
            const columns = await db.query(`
                SELECT column_name
                FROM information_schema.columns
                WHERE table_name = 'Account'
                ORDER BY column_name
            `);
            expect(columns.rows.map((row) => String((row as { column_name: string }).column_name))).toContain("name");
        } finally {
            await db.close();
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects postgres migrations when an applied checksum drifts from the migration file", async () => {
        const migrations = [
            { name: "20260101000000_first", sql: 'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);' },
        ] as const;
        const migrationsDir = await createMigrationDir("happier-prisma-postgres-drift-", migrations);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-pglite-drift-"));
        const db = new PGlite(dataDir);

        try {
            await db.waitReady;
            await applyPostgresMigrations({ db, migrationsDir });
            await writeFile(
                join(migrationsDir, migrations[0].name, "migration.sql"),
                'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY, "name" TEXT);',
                "utf8",
            );

            await expect(applyPostgresMigrations({ db, migrationsDir })).rejects.toThrow(/checksum mismatch/i);
        } finally {
            await db.close();
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects unsafe postgres legacy migration backfills when later statements are still unapplied", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-postgres-legacy-", [
            {
                name: "20260101000000_first",
                sql: [
                    'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);',
                    'CREATE TABLE "Widget" ("id" TEXT PRIMARY KEY);',
                ].join("\n"),
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-pglite-legacy-"));
        const db = new PGlite(dataDir);

        try {
            await db.waitReady;
            await db.exec('CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);');

            await expect(applyPostgresMigrations({ db, migrationsDir })).rejects.toThrow(/cannot be marked applied safely/i);
        } finally {
            await db.close();
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("rejects postgres legacy migration backfills when an existing table has the wrong shape", async () => {
        const migrationsDir = await createMigrationDir("happier-prisma-postgres-legacy-shape-", [
            {
                name: "20260101000000_first",
                sql: 'CREATE TABLE "Account" ("id" TEXT PRIMARY KEY, "requiredValue" TEXT NOT NULL);',
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-pglite-legacy-shape-"));
        const db = new PGlite(dataDir);

        try {
            await db.waitReady;
            await db.exec('CREATE TABLE "Account" ("id" TEXT PRIMARY KEY, "requiredValue" TEXT);');

            await expect(applyPostgresMigrations({ db, migrationsDir })).rejects.toThrow(
                /cannot be marked applied safely/i,
            );
        } finally {
            await db.close();
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });

    it("records postgres legacy migrations when only transaction wrappers and idempotent cleanup statements remain", async () => {
        const migrationName = "20260101000000_first";
        const migrationsDir = await createMigrationDir("happier-prisma-postgres-legacy-safe-", [
            {
                name: migrationName,
                sql: [
                    "BEGIN;",
                    'DROP INDEX IF EXISTS "Account_old_idx";',
                    "COMMIT;",
                ].join("\n"),
            },
        ]);
        const dataDir = await mkdtemp(join(tmpdir(), "happier-prisma-pglite-legacy-safe-"));
        const db = new PGlite(dataDir);

        try {
            await db.waitReady;
            await db.exec('CREATE TABLE "Account" ("id" TEXT PRIMARY KEY);');

            const result = await applyPostgresMigrations({ db, migrationsDir });
            expect(result.applied).toEqual([migrationName]);

            const applied = await db.query('SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name');
            expect(applied.rows.map((row) => String((row as { migration_name: string }).migration_name))).toEqual([migrationName]);
        } finally {
            await db.close();
            await rm(migrationsDir, { recursive: true, force: true });
            await rm(dataDir, { recursive: true, force: true });
        }
    });
});
