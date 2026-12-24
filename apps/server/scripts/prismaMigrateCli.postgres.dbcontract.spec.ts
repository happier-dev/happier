import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { createDbMaintenanceClient } from "../sources/storage/prisma";
import { runPrismaMigrateCli } from "./prismaMigrateCli";

const serverRoot = join(import.meta.dirname, "..");

describe("Prisma migrator owner (PostgreSQL)", () => {
    const schemaName = `migrate_owner_${randomUUID().replaceAll("-", "")}`;
    const url = new URL(String(process.env.DATABASE_URL));
    url.searchParams.set("schema", schemaName);
    const stage = mkdtemp(join(tmpdir(), "happier-migrate-owner-"));

    afterAll(async () => {
        const client = await createDbMaintenanceClient("postgres");
        try {
            await client.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
        } finally {
            await client.$disconnect();
            await rm(await stage, { recursive: true, force: true });
        }
    });

    // Committed migrations rely on PostgreSQL running a migration.sql as one transaction
    // The consolidated migration uses ON COMMIT DROP for its staging tables.
    it("applies a migration file as one transaction", async () => {
        const dir = await stage;
        await mkdir(join(dir, "migrations", "20260101000000_transactional"), { recursive: true });
        await copyFile(join(serverRoot, "prisma", "schema.prisma"), join(dir, "schema.prisma"));
        await copyFile(
            join(serverRoot, "prisma", "migrations", "migration_lock.toml"),
            join(dir, "migrations", "migration_lock.toml"),
        );
        await writeFile(join(dir, "migrations", "20260101000000_transactional", "migration.sql"), [
            `CREATE TEMPORARY TABLE "_staged" ("v" INTEGER NOT NULL) ON COMMIT DROP;`,
            `INSERT INTO "_staged" ("v") VALUES (7);`,
            `CREATE TABLE "Applied" AS SELECT "v" FROM "_staged";`,
            "",
        ].join("\n"));

        await runPrismaMigrateCli({
            serverRoot,
            schemaPath: join(dir, "schema.prisma"),
            args: ["deploy"],
            env: { ...process.env, DATABASE_URL: url.href },
        });

        // A second deploy must retain the applied migration without replaying its DDL.
        await runPrismaMigrateCli({
            serverRoot,
            schemaPath: join(dir, "schema.prisma"),
            args: ["deploy"],
            env: { ...process.env, DATABASE_URL: url.href },
        });

        const client = await createDbMaintenanceClient("postgres");
        try {
            const rows = await client.$queryRawUnsafe<Array<{ v: number }>>(
                `SELECT "v" FROM "${schemaName}"."Applied"`,
            );
            expect(rows).toEqual([{ v: 7 }]);
        } finally {
            await client.$disconnect();
        }
    });

    it("resumes a consolidated deploy whose transaction committed before Prisma recorded completion", async () => {
        const dir = await stage;
        const name = "20261220000100_v03_consolidated";
        const migration = join(dir, "migrations", name);
        const client = await createDbMaintenanceClient("postgres");
        const schema = '"' + schemaName + '"';
        const ledger = schema + '."_prisma_migrations"';
        const deploy = () => runPrismaMigrateCli({
            serverRoot,
            schemaPath: join(dir, "schema.prisma"),
            args: ["deploy"],
            env: { ...process.env, DATABASE_URL: url.href },
            quiet: true,
        });
        try {
            await mkdir(migration, { recursive: true });
            await copyFile(join(serverRoot, "prisma/schema.prisma"), join(dir, "schema.prisma"));
            await copyFile(join(serverRoot, "prisma/migrations/migration_lock.toml"), join(dir, "migrations/migration_lock.toml"));
            await writeFile(join(migration, "migration.sql"), [
                "-- happier:postgres-rollback-witness RecoveryWitness",
                'CREATE TABLE "RecoveryWitness" ("value" integer NOT NULL);',
                'INSERT INTO "RecoveryWitness" VALUES (42);',
                "",
            ].join("\n"));

            await deploy();
            const readAttempt = () => client.$queryRawUnsafe<{ id: string; finished: boolean; rolledBack: boolean }[]>(
                `SELECT id, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack"
                 FROM ${ledger} WHERE migration_name = $1`, name,
            );
            const [original] = await readAttempt();
            expect(original).toMatchObject({ finished: true, rolledBack: false });
            await client.$executeRawUnsafe(`UPDATE ${ledger} SET finished_at = NULL, applied_steps_count = 0 WHERE id = $1`, original!.id);

            await deploy();

            expect(await readAttempt()).toEqual([original]);
            expect(await client.$queryRawUnsafe(`SELECT "value" FROM ${schema}."RecoveryWitness"`)).toEqual([{ value: 42 }]);

            // A step that keeps failing leaves no open record, so the version before it still starts.
            const refused = "20261220000200_v03_consolidated_contract";
            await mkdir(join(dir, "migrations", refused));
            await writeFile(join(dir, "migrations", refused, "migration.sql"),
                '-- happier:postgres-rollback-witness RefusedWitness\nCREATE TABLE "RefusedWitness" ("value" integer);\nSELECT 1 / 0;\n');
            await expect(deploy()).rejects.toThrow();
            expect(await client.$queryRawUnsafe(`SELECT migration_name AS name FROM ${ledger} WHERE finished_at IS NULL AND rolled_back_at IS NULL`)).toEqual([]);
        } finally {
            await client.$disconnect();
        }
    });
});
