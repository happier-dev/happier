import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { resolvePersonalHomeRuntimeLayout } from "@happier-dev/cli-common/firstPartyRuntime/server";

import { runSqliteMigrationDeploy } from "./migrate.sqlite.deploy";
import { applyPostgresMigrations, applySqliteMigrations } from "./prismaMigrations";
import { db, initDbSqlite, shutdownDbClient } from "../sources/storage/db";
import released from "./migrationsConsistency.released.json";
import { SESSION_SYSTEM_RECORD_EXPAND_MIGRATION, SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION } from "../sources/app/session/systemRecords/sessionSystemRecordMigrationDeployment";

// Native boundary adapter: exercise the Bun runtime entry with a real SQLite engine under Node.
vi.mock('bun:sqlite', async (importOriginal) => {
    if (typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined') return importOriginal();
    const { createRequire } = await import('node:module');
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new(path: string) => NodeSqliteDatabase };
    return { Database: class extends DatabaseSync { query(sql: string) { return this.prepare(sql); } } };
});

type NodeSqliteDatabase = Readonly<{
    exec: (sql: string) => void;
    prepare: (sql: string) => Readonly<{
        get: (...params: unknown[]) => unknown;
        all: (...params: unknown[]) => unknown[];
        run: (...params: unknown[]) => unknown;
    }>;
    close: () => void;
}>;

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (path: string) => NodeSqliteDatabase;
};

const accountNameFixtures = [
    { id: "both", firstName: "  Ada  ", lastName: " Lovelace ", name: "Ada Lovelace" },
    { id: "first", firstName: "\tGrace\n", lastName: null, name: "Grace" },
    { id: "last", firstName: "\u00a0", lastName: "\u00a0Hopper\u00a0", name: "Hopper" },
    { id: "blank", firstName: "\t \n", lastName: "  ", name: null },
    { id: "unset", firstName: null, lastName: null, name: null },
    { id: "interior", firstName: "  Mary  Jane ", lastName: " Watson ", name: "Mary  Jane Watson" },
    { id: "long", firstName: "a".repeat(191), lastName: "b".repeat(191), name: `${"a".repeat(191)} ${"b".repeat(191)}` },
];

async function copyRealSqliteMigrationsThrough(params: Readonly<{
    sourceDir: string;
    destinationDir: string;
    throughMigration: string;
}>): Promise<void> {
    const migrationNames = (await readdir(params.sourceDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((left, right) => left.localeCompare(right));
    const endIndex = migrationNames.indexOf(params.throughMigration);
    if (endIndex < 0) {
        throw new Error(`Missing fixture migration: ${params.throughMigration}`);
    }
    await mkdir(params.destinationDir, { recursive: true });
    await copyFile(
        join(params.sourceDir, "migration_lock.toml"),
        join(params.destinationDir, "migration_lock.toml"),
    );
    for (const migrationName of migrationNames.slice(0, endIndex + 1)) {
        await cp(
            join(params.sourceDir, migrationName),
            join(params.destinationDir, migrationName),
            { recursive: true, force: false },
        );
    }
}

describe("migrate.sqlite.deploy.ts", () => {
    let tmpDir = "";
    let lightDataDir = "";
    let serverRoot = "";
    let migrationsDir = "";

    beforeEach(async () => {
        tmpDir = await mkdtemp(join(tmpdir(), "happier-server-light-deploy-"));
        lightDataDir = join(tmpDir, "happy server light");
        serverRoot = join(tmpDir, "server");
        migrationsDir = join(serverRoot, "prisma", "sqlite", "migrations");
        await mkdir(lightDataDir, { recursive: true });
        await mkdir(migrationsDir, { recursive: true });
    });

    afterEach(async () => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        await rm(tmpDir, { recursive: true, force: true });
    });

    it("applies through the real Node adapter with the URL busy timeout", async () => {
        const migrationName = "20260101000000_first";
        const migrationDir = join(migrationsDir, migrationName);
        await mkdir(migrationDir, { recursive: true });
        await writeFile(
            join(migrationDir, "migration.sql"),
            [
                "CREATE TABLE Account(id INTEGER);",
                "CREATE TABLE BusyTimeoutProbe AS SELECT timeout FROM pragma_busy_timeout;",
                "",
            ].join("\n"),
            "utf8",
        );

        const env: NodeJS.ProcessEnv = {
            HAPPY_SERVER_LIGHT_DATA_DIR: lightDataDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: lightDataDir,
        };

        await expect(
            runSqliteMigrationDeploy({
                env,
                serverRoot,
                runSchemaSync: async () => {},
            }),
        ).resolves.toEqual({ applied: [migrationName] });

        const databasePath = join(lightDataDir, "happier-server-light.sqlite");
        expect(env.DATABASE_URL).toBe(
            `file:${databasePath}?socket_timeout=30&connection_limit=1`,
        );
        const db = new DatabaseSync(databasePath);
        try {
            expect(db.prepare("SELECT timeout FROM BusyTimeoutProbe").get()).toEqual({
                timeout: 30_000,
            });
        } finally {
            db.close();
        }
    });

    it("fails closed when an explicit DATABASE_URL is not a SQLite file URL", async () => {
        const migrationDir = join(migrationsDir, "20260101000000_first");
        await mkdir(migrationDir, { recursive: true });
        await writeFile(join(migrationDir, "migration.sql"), "CREATE TABLE Account(id INTEGER);\n", "utf8");

        await expect(
            runSqliteMigrationDeploy({
                env: {
                    HAPPY_SERVER_LIGHT_DATA_DIR: lightDataDir,
                    HAPPIER_SERVER_LIGHT_DATA_DIR: lightDataDir,
                    DATABASE_URL: "postgresql://db.example.invalid/happier",
                },
                serverRoot,
                runSchemaSync: async () => {},
            }),
        ).rejects.toThrow(/requires DATABASE_URL=file:/i);
    });

    it.each([
        ["encoded space", "retained data.sqlite", (path: string) => pathToFileURL(path).href],
        ["literal %20", "retained%20data.sqlite", (path: string) => `file:${path}`],
        ["relative literal %20", "retained%20data.sqlite", (path: string) => `file:${relative(process.cwd(), path)}`],
    ] as const)("migrates and starts against the retained file with %s", async (_label, filename, toUrl) => {
        const databasePath = join(lightDataDir, filename);
        const oldDb = new DatabaseSync(databasePath);
        try {
            oldDb.exec("CREATE TABLE Retained(value TEXT); INSERT INTO Retained VALUES ('before');");
        } finally {
            oldDb.close();
        }

        const migrationName = "20260101000000_update_retained";
        const migrationDir = join(migrationsDir, migrationName);
        await mkdir(migrationDir);
        await writeFile(join(migrationDir, "migration.sql"), "UPDATE Retained SET value = 'after';\n");
        const databaseUrl = `${toUrl(databasePath)}?socket_timeout=3&connection_limit=2`;
        const env = {
            DATABASE_URL: databaseUrl,
            HAPPIER_SERVER_LIGHT_DATA_DIR: lightDataDir,
        };
        await expect(runSqliteMigrationDeploy({ env, serverRoot, runSchemaSync: async () => {} }))
            .resolves.toEqual({ applied: [migrationName] });

        vi.stubEnv("DATABASE_URL", databaseUrl);
        vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite");
        vi.stubEnv("HAPPIER_DB_CONNECTION_LIMIT", undefined);
        vi.stubEnv("HAPPY_DB_CONNECTION_LIMIT", undefined);
        try {
            await initDbSqlite();
            await expect(db.$queryRaw`SELECT value FROM Retained`).resolves.toEqual([{ value: "after" }]);
            expect(resolvePersonalHomeRuntimeLayout({ env }).databasePath).toBe(databasePath);
        } finally {
            await shutdownDbClient();
        }
    });

    it("stores the Run program last on fresh SQLite and on upgrade from the released Home", async () => {
        const sourceMigrationsDir = fileURLToPath(new URL("../prisma/sqlite/migrations/", import.meta.url));
        const freshPath = join(lightDataDir, "fresh.sqlite");
        const upgradePath = join(lightDataDir, "upgrade.sqlite");
        const preMoveMigrationsDir = join(tmpDir, "pre-move-migrations");

        await copyRealSqliteMigrationsThrough({
            sourceDir: sourceMigrationsDir,
            destinationDir: migrationsDir,
            throughMigration: Object.keys(released.providers.sqlite).sort().at(-1)!,
        });
        await applySqliteMigrations({ databasePath: upgradePath, migrationsDir });
        const releasedDb = new DatabaseSync(upgradePath);
        try {
            releasedDb.exec(`
                INSERT INTO "Account" ("id", "publicKey", "updatedAt")
                    VALUES ('account', 'account', CURRENT_TIMESTAMP);
                INSERT INTO "Automation" ("id", "accountId", "name", "scheduleKind", "targetType", "templateCiphertext", "updatedAt")
                    VALUES ('automation', 'account', 'Retained automation', 'manual', 'new_session', '{}', CURRENT_TIMESTAMP);
                INSERT INTO "AutomationRun" ("id", "automationId", "accountId", "state", "scheduledAt", "dueAt", "finishedAt", "updatedAt")
                    VALUES ('run', 'automation', 'account', 'succeeded', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
                INSERT INTO "AutomationRunEvent" ("id", "runId", "type", "payload")
                    VALUES ('event', 'run', 'queued', '{}');
            `);
        } finally {
            releasedDb.close();
        }

        // Trigger dispositions were added in 0.3. Seed one once that table exists, before moving the Run column.
        await copyRealSqliteMigrationsThrough({
            sourceDir: sourceMigrationsDir,
            destinationDir: preMoveMigrationsDir,
            throughMigration: "20270101190000_sandbox_spend_amount",
        });
        await applySqliteMigrations({ databasePath: upgradePath, migrationsDir: preMoveMigrationsDir });

        const readRunReferences = (database: NodeSqliteDatabase) => ({
            event: database.prepare(`SELECT * FROM "AutomationRunEvent" WHERE "id" = 'event'`).get(),
            disposition: database.prepare(`SELECT * FROM "AutomationTriggerDisposition" WHERE "id" = 'disposition'`).get(),
        });
        const beforeMove = new DatabaseSync(upgradePath);
        let before: ReturnType<typeof readRunReferences>;
        try {
            beforeMove.exec(`
                INSERT INTO "AutomationTriggerDisposition" ("id", "automationId", "triggerId", "observedAt", "runId")
                    VALUES ('disposition', 'automation', 'trigger', CURRENT_TIMESTAMP, 'run');
            `);
            before = readRunReferences(beforeMove);
            expect(before).toMatchObject({ event: { runId: "run" }, disposition: { runId: "run" } });
        } finally {
            beforeMove.close();
        }
        await applySqliteMigrations({ databasePath: upgradePath, migrationsDir: sourceMigrationsDir });
        const afterMove = new DatabaseSync(upgradePath);
        try {
            expect(readRunReferences(afterMove)).toEqual(before);
        } finally {
            afterMove.close();
        }
        await applySqliteMigrations({ databasePath: freshPath, migrationsDir: sourceMigrationsDir });

        const lastColumn = (databasePath: string): string | undefined => {
            const database = new DatabaseSync(databasePath);
            try {
                const columns = database.prepare('PRAGMA table_info("AutomationRun")').all() as { name: string }[];
                return columns.at(-1)?.name;
            } finally {
                database.close();
            }
        };
        expect({ fresh: lastColumn(freshPath), upgraded: lastColumn(upgradePath) }).toEqual({
            fresh: "workflowAcceptedSnapshotEnvelope",
            upgraded: "workflowAcceptedSnapshotEnvelope",
        });
    }, 120_000);

    it("backfills Account.name from retained profile parts without changing those parts", async () => {
        const sourceMigrationsDir = fileURLToPath(new URL("../prisma/sqlite/migrations/", import.meta.url));
        await copyRealSqliteMigrationsThrough({
            sourceDir: sourceMigrationsDir,
            destinationDir: migrationsDir,
            throughMigration: Object.keys(released.providers.sqlite).sort().at(-1)!,
        });
        const databasePath = join(lightDataDir, "happier-server-light.sqlite");
        await applySqliteMigrations({ databasePath, migrationsDir });
        const legacyDb = new DatabaseSync(databasePath);
        try {
            for (const fixture of accountNameFixtures) {
                legacyDb.prepare(
                    'INSERT INTO "Account" ("id", "firstName", "lastName", "updatedAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
                ).run(fixture.id, fixture.firstName, fixture.lastName);
            }
        } finally {
            legacyDb.close();
        }
        await applySqliteMigrations({ databasePath, migrationsDir: sourceMigrationsDir });
        await expect(applySqliteMigrations({ databasePath, migrationsDir: sourceMigrationsDir }))
            .resolves.toEqual({ applied: [] });
        const upgradedDb = new DatabaseSync(databasePath);
        try {
            for (const fixture of accountNameFixtures) {
                expect(upgradedDb.prepare(
                    'SELECT "firstName", "lastName", "name" FROM "Account" WHERE "id" = ?',
                ).get(fixture.id)).toEqual({
                    firstName: fixture.firstName,
                    lastName: fixture.lastName,
                    name: fixture.name,
                });
            }
            expect(upgradedDb.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
            expect(upgradedDb.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        } finally {
            upgradedDb.close();
        }
    }, 120_000); // Every released migration is written safely to disk, which takes many seconds on a busy one.

    it("backfills the same retained Account profile on PostgreSQL and deploys twice", async () => {
        const sourceMigrationsDir = fileURLToPath(new URL("../prisma/migrations/", import.meta.url));
        const postgresMigrationsDir = join(tmpDir, "postgres-migrations");
        const stageMigration = async (name: string) => {
            await mkdir(join(postgresMigrationsDir, name), { recursive: true });
            await copyFile(join(sourceMigrationsDir, name, "migration.sql"), join(postgresMigrationsDir, name, "migration.sql"));
        };
        const postgres = new PGlite();
        try {
            // Real immutable migration sources establish the retained nullable profile columns.
            for (const migration of Object.keys(released.providers.postgres)) await stageMigration(migration);
            await applyPostgresMigrations({ db: postgres, migrationsDir: postgresMigrationsDir });
            for (const fixture of accountNameFixtures) {
                await postgres.query(
                    'INSERT INTO "Account" ("id", "publicKey", "firstName", "lastName", "updatedAt") VALUES ($1, $1, $2, $3, CURRENT_TIMESTAMP)',
                    [fixture.id, fixture.firstName, fixture.lastName],
                );
            }
            await applyPostgresMigrations({ db: postgres, migrationsDir: sourceMigrationsDir });
            await expect(applyPostgresMigrations({ db: postgres, migrationsDir: sourceMigrationsDir }))
                .resolves.toEqual({ applied: [] });
            for (const fixture of accountNameFixtures) {
                expect((await postgres.query(
                    'SELECT "firstName", "lastName", "name" FROM "Account" WHERE "id" = $1',
                    [fixture.id],
                )).rows).toEqual([{
                    firstName: fixture.firstName,
                    lastName: fixture.lastName,
                    name: fixture.name,
                }]);
            }
        } finally {
            await postgres.close();
        }
    }, 120_000);

    it("upgrades real pre-EXPAND legacy records through backfill before CONTRACT", async () => {
        const sourceMigrationsDir = resolve(
            fileURLToPath(new URL("../prisma/sqlite/migrations/", import.meta.url)),
        );
        const preExpandMigrationsDir = join(tmpDir, "pre-expand-migrations");
        const throughContractMigrationsDir = join(tmpDir, "through-contract-migrations");
        await copyRealSqliteMigrationsThrough({
            sourceDir: sourceMigrationsDir,
            destinationDir: preExpandMigrationsDir,
            throughMigration: Object.keys(released.providers.sqlite).sort().at(-1)!,
        });
        await copyRealSqliteMigrationsThrough({
            sourceDir: sourceMigrationsDir,
            destinationDir: throughContractMigrationsDir,
            throughMigration: SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION,
        });

        // This lifecycle test opens the same database through both the Node
        // migration executor and Prisma's generated SQLite client. Keep this
        // fixture path URI-unambiguous; the URL escaping contract is covered
        // by the adapter test above.
        const databasePath = join(tmpDir, "session-system-record-upgrade.sqlite");
        await applySqliteMigrations({
            databasePath,
            migrationsDir: preExpandMigrationsDir,
        });
        const legacyDb = new DatabaseSync(databasePath);
        try {
            legacyDb.prepare(
                'INSERT INTO "Account" ("id", "updatedAt") VALUES (?, CURRENT_TIMESTAMP)',
            ).run("legacy-account");
            legacyDb.prepare(
                'INSERT INTO "Session" ("id", "tag", "accountId", "metadata", "updatedAt") '
                + "VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ).run("legacy-session", "legacy", "legacy-account", "{}");
            const insertRecord = legacyDb.prepare(
                'INSERT INTO "SessionSystemRecord" '
                + '("id", "accountId", "sessionId", "namespace", "kind", "localId", "content", "updatedAt") '
                + "VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            );
            for (const id of ["legacy-record-a", "legacy-record-b"]) {
                insertRecord.run(id, "legacy-account", "legacy-session", "memory", "synopsis.v1", id, "{}");
            }
        } finally {
            legacyDb.close();
        }

        const originalEnvironment = {
            DATABASE_URL: process.env.DATABASE_URL,
            HAPPY_SERVER_LIGHT_DATA_DIR: process.env.HAPPY_SERVER_LIGHT_DATA_DIR,
            HAPPIER_SERVER_LIGHT_DATA_DIR: process.env.HAPPIER_SERVER_LIGHT_DATA_DIR,
            HAPPY_DB_PROVIDER: process.env.HAPPY_DB_PROVIDER,
            HAPPIER_DB_PROVIDER: process.env.HAPPIER_DB_PROVIDER,
            HAPPIER_SQLITE_MIGRATIONS_DIR: process.env.HAPPIER_SQLITE_MIGRATIONS_DIR,
        };
        Object.assign(process.env, {
            DATABASE_URL: `file:${databasePath}`,
            HAPPY_SERVER_LIGHT_DATA_DIR: lightDataDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: lightDataDir,
            HAPPY_DB_PROVIDER: "sqlite",
            HAPPIER_DB_PROVIDER: "sqlite",
            HAPPIER_SQLITE_MIGRATIONS_DIR: throughContractMigrationsDir,
        });
        try {
            await expect(
                runSqliteMigrationDeploy({
                    env: process.env,
                    serverRoot,
                    runSchemaSync: async () => {},
                }),
            ).resolves.toEqual(expect.objectContaining({
                applied: expect.arrayContaining([
                    SESSION_SYSTEM_RECORD_EXPAND_MIGRATION,
                    SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION,
                ]),
            }));
            await expect(
                runSqliteMigrationDeploy({
                    env: process.env,
                    serverRoot,
                    runSchemaSync: async () => {},
                }),
            ).resolves.toEqual({ applied: [] });
        } finally {
            for (const [key, value] of Object.entries(originalEnvironment)) {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            }
        }

        const upgradedDb = new DatabaseSync(databasePath);
        try {
            expect(upgradedDb.prepare(
                'SELECT "id", "ownerKind", "pluginId", length("namespaceAddressKey") AS namespaceKeyLength, '
                + 'length("recordAddressKey") AS recordKeyLength, "version" '
                + 'FROM "SessionSystemRecord" ORDER BY "id"',
            ).all()).toEqual(["legacy-record-a", "legacy-record-b"].map((id) => ({
                id,
                ownerKind: "host",
                pluginId: null,
                namespaceKeyLength: 32,
                recordKeyLength: 32,
                version: 1,
            })));
            const systemRecordLedger = upgradedDb.prepare(
                'SELECT migration_name, checksum FROM _prisma_migrations '
                + 'WHERE migration_name IN (?, ?) '
                + 'AND finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
            ).all(
                SESSION_SYSTEM_RECORD_EXPAND_MIGRATION,
                SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION,
            ) as Array<{ migration_name: string; checksum: string }>;
            await expect(Promise.all([
                SESSION_SYSTEM_RECORD_EXPAND_MIGRATION,
                SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION,
            ].map(async (migration_name) => ({
                migration_name,
                checksum: createHash("sha256").update(await readFile(
                    join(sourceMigrationsDir, migration_name, "migration.sql"),
                    "utf8",
                )).digest("hex"),
            })))).resolves.toEqual(systemRecordLedger);
        } finally {
            upgradedDb.close();
        }
    }, 120_000);
});
