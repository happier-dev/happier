import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const mergedFolder = /^(?:2026122000\d{4}_v03_consolidated(?:_part|_contract)?|20261229030000_share_reserved_plugin_declaration_bodies)$/u;
const rollbackWitness = /^-- happier:postgres-rollback-witness ([a-zA-Z][a-zA-Z_0-9]*)\n/u;

// Reuse the packaged PostgreSQL Prisma migration engine's advisory lock. In a separate
// connection to the same database, its transaction variant protects the catalog and ledger read.
const prismaMigrationLock = 72707369;

export async function recoverPostgresMergedMigration(input: Readonly<{
    provider: 'postgres' | 'pglite';
    databaseUrl: string;
    migrationRoot: string;
    env: NodeJS.ProcessEnv;
}>): Promise<boolean> {
    if (input.env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK) return false;
    const migrations = (await readdir(input.migrationRoot, { withFileTypes: true }))
        .filter(entry => entry.isDirectory()).map(entry => entry.name);
    const folders = migrations.filter(name => mergedFolder.test(name));
    if (folders.length === 0) return false;

    const { createDbMaintenanceClient } = await import('@/storage/prismaClientConstruction');
    const client = await createDbMaintenanceClient(input.provider, input.databaseUrl);
    try {
        const [ledger] = await client.$queryRaw<{ present: boolean }[]>`
            SELECT to_regclass('_prisma_migrations') IS NOT NULL AS present
        `;
        if (!ledger?.present) return false;

        return await client.$transaction(async transaction => {
            const [lock] = await transaction.$queryRaw<{ acquired: boolean }[]>`
                SELECT pg_try_advisory_xact_lock(${prismaMigrationLock}::bigint) AS acquired
            `;
            if (!lock?.acquired) return false;

            const unfinished = await transaction.$queryRaw<{
                id: string;
                migration_name: string;
                checksum: string;
                applied_steps_count: number;
            }[]>`
                SELECT id, migration_name, checksum, applied_steps_count
                FROM _prisma_migrations
                WHERE finished_at IS NULL AND rolled_back_at IS NULL
                LIMIT 2
            `;
            const [row] = unfinished;
            if (!row || unfinished.length !== 1 || row.applied_steps_count > 1 || !folders.includes(row.migration_name)) return false;
            // A database that ran the single 0.3 steps can hold the witness without this step's changes.
            const [other] = await transaction.$queryRaw<{ present: boolean }[]>`
                SELECT EXISTS (
                    SELECT 1 FROM _prisma_migrations
                    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL AND NOT (migration_name = ANY(${migrations}::text[]))
                ) AS present
            `;
            if (other?.present) return false;
            const bytes = await readFile(join(input.migrationRoot, row.migration_name, 'migration.sql'));
            if (createHash('sha256').update(bytes).digest('hex') !== row.checksum) return false;
            const witness = rollbackWitness.exec(bytes.toString('utf8'))?.[1];
            if (!witness) return false;

            const updated = await transaction.$executeRaw`
                WITH outcome AS (
                    SELECT to_regclass(format('%I.%I', current_schema(), ${witness}::text)) IS NOT NULL AS committed
                )
                UPDATE _prisma_migrations
                SET finished_at = CASE WHEN outcome.committed THEN CURRENT_TIMESTAMP END,
                    applied_steps_count = CASE WHEN outcome.committed THEN 1 ELSE 0 END,
                    rolled_back_at = CASE WHEN NOT outcome.committed THEN CURRENT_TIMESTAMP END
                FROM outcome
                WHERE id = ${row.id} AND finished_at IS NULL AND rolled_back_at IS NULL
            `;
            return updated === 1;
        });
    } finally {
        await client.$disconnect();
    }
}
