import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createDbMaintenanceClient } from '../../sources/storage/prismaClientConstruction';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../pgliteMigrationSession';
import { recoverPostgresMergedMigration } from './recoverPostgresMergedMigration';

const folder = '20261220000200_v03_consolidated_contract';
const sql = '-- happier:postgres-rollback-witness Witness\nCREATE TABLE "Witness" ("id" TEXT);\n';
const checksum = createHash('sha256').update(sql).digest('hex');
let directory: string;
let migrationRoot: string;
let session: PgliteMigrationSession;

async function execute(...statements: string[]): Promise<void> {
    const client = await createDbMaintenanceClient('pglite', session.databaseUrl);
    try {
        for (const statement of statements) await client.$executeRawUnsafe(statement);
    } finally {
        await client.$disconnect();
    }
}

async function readLedger(): Promise<unknown> {
    const client = await createDbMaintenanceClient('pglite', session.databaseUrl);
    try {
        return await client.$queryRawUnsafe(`SELECT migration_name AS name, applied_steps_count AS steps,
            finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack"
            FROM _prisma_migrations ORDER BY migration_name`);
    } finally {
        await client.$disconnect();
    }
}

const recordFinished = (name: string) =>
    `INSERT INTO _prisma_migrations VALUES ('${name}', 'x', CURRENT_TIMESTAMP, '${name}', NULL, NULL, CURRENT_TIMESTAMP, 1)`;
const recordStopped = (steps: number) =>
    `INSERT INTO _prisma_migrations VALUES ('stopped', '${checksum}', NULL, '${folder}', NULL, NULL, CURRENT_TIMESTAMP, ${steps})`;
const recover = () => recoverPostgresMergedMigration({ provider: 'pglite', databaseUrl: session.databaseUrl, migrationRoot, env: {} });

beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'happier-merged-recovery-'));
    migrationRoot = join(directory, 'migrations');
    for (const name of ['20250101000000_released', folder]) await mkdir(join(migrationRoot, name), { recursive: true });
    await writeFile(join(migrationRoot, folder, 'migration.sql'), sql);
    session = await openPgliteMigrationSession({ HAPPIER_SERVER_LIGHT_DB_DIR: join(directory, 'pglite') }, { purpose: 'test' });
}, 60_000);

beforeEach(() => execute(
    'DROP TABLE IF EXISTS "Witness", _prisma_migrations',
    `CREATE TABLE _prisma_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, finished_at TIMESTAMPTZ, migration_name TEXT NOT NULL,
        logs TEXT, rolled_back_at TIMESTAMPTZ, started_at TIMESTAMPTZ NOT NULL, applied_steps_count INTEGER NOT NULL)`,
    recordFinished('20250101000000_released'),
));

afterAll(async () => {
    await session?.close();
    await rm(directory, { recursive: true, force: true });
});

const released = { name: '20250101000000_released', steps: 1, finished: true, rolledBack: false };

it.each([0, 1])('finishes the record of a committed step that Prisma had counted %i times', async steps => {
    await execute('CREATE TABLE "Witness" ("id" TEXT)', recordStopped(steps));

    expect(await recover()).toBe(true);
    expect(await readLedger()).toEqual([released, { name: folder, steps: 1, finished: true, rolledBack: false }]);
});

it('marks a step that left nothing behind as rolled back', async () => {
    await execute(recordStopped(0));

    expect(await recover()).toBe(true);
    expect(await readLedger()).toEqual([released, { name: folder, steps: 0, finished: false, rolledBack: true }]);
});

it('leaves a database alone that ran a step this version does not have', async () => {
    await execute('CREATE TABLE "Witness" ("id" TEXT)', recordFinished('20260816231000_single_step'), recordStopped(0));
    const before = await readLedger();

    expect(await recover()).toBe(false);
    expect(await readLedger()).toEqual(before);
});
