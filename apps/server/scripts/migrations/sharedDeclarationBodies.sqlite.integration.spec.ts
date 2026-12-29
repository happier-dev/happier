import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { applySqliteMigrations as applyHomeSqliteMigrations } from "../../sources/flavors/light/sqliteMigrations";
import { splitMigrationStatements } from "../../sources/migrations/missingMigrationReconciliation";

const name = "20261229030000_share_reserved_plugin_declaration_bodies";
const readSql = () => readFile(new URL(`../../prisma/sqlite/migrations/${name}/migration.sql`, import.meta.url), "utf8");

it("restarts the SQLite Home migration after every statement and preserves every usage", async () => {
    const sql = await readSql();
    const statements = splitMigrationStatements(sql);
    expect(statements.length).toBeGreaterThan(0);
    const dir = await mkdtemp(join(tmpdir(), "happier-shared-declaration-migration-"));
    await mkdir(join(dir, name));
    await writeFile(join(dir, name, "migration.sql"), sql);
    try {
        for (let cut = 0; cut <= statements.length; cut++) {
            const db = new DatabaseSync(join(dir, `cut-${cut}.sqlite`));
            try {
                db.exec(`
                    CREATE TABLE "AccountPluginDeclarationBody" (
                        "accountId" TEXT NOT NULL, "pluginId" TEXT NOT NULL, "declarationDigest" TEXT NOT NULL,
                        "manifest" JSONB NOT NULL, PRIMARY KEY ("accountId", "pluginId", "declarationDigest")
                    );
                    INSERT INTO "AccountPluginDeclarationBody" VALUES
                        ('a', 'happier.example', 'first', '{"body":1}'),
                        ('b', 'happier.example', 'first', '{"body":1}'),
                        ('c', 'happier.example', 'other', '{"body":2}'),
                        ('a', 'example.external', 'first', '{"body":3}');
                `);
                const usage = () => db.prepare('SELECT * FROM "AccountPluginDeclarationBody" ORDER BY "accountId", "pluginId"').all();
                const original = usage();
                const migrate = (interrupt: boolean) => applyHomeSqliteMigrations({ migrationsDir: dir, executor: {
                    exec: command => {
                        if (!interrupt || !command.includes("CREATE TABLE IF NOT EXISTS \"SharedPluginDeclarationBody\"")) {
                            db.exec(command);
                            return;
                        }
                        for (const statement of statements.slice(0, cut)) db.exec(statement);
                        throw new Error("interrupted fixture");
                    },
                    queryTableNames: () => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => String(row.name))),
                    queryAppliedMigrations: () => db.prepare("SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL")
                        .all().map(row => ({ name: String(row.migration_name), checksum: String(row.checksum) })),
                    insertAppliedMigration: ({ name: migration, checksum }) => {
                        db.prepare("INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name) VALUES (?, ?, CURRENT_TIMESTAMP, ?)")
                            .run(randomUUID(), checksum, migration);
                    },
                } });
                await expect(migrate(true)).rejects.toThrow("interrupted fixture");
                expect(usage()).toEqual(original);
                await expect(migrate(false)).resolves.toEqual({ applied: [name] });
                expect(usage()).toEqual(original.map(row => ({ ...row,
                    manifest: String(row.pluginId).startsWith("happier.") ? "{}" : row.manifest,
                })));
                expect(db.prepare('SELECT "declarationDigest", "manifest" FROM "SharedPluginDeclarationBody" ORDER BY 1').all())
                    .toEqual([{ declarationDigest: "first", manifest: '{"body":1}' }, { declarationDigest: "other", manifest: '{"body":2}' }]);
                await expect(migrate(false)).resolves.toEqual({ applied: [] });
            } finally { db.close(); }
        }
    } finally { await rm(dir, { recursive: true, force: true }); }
});
