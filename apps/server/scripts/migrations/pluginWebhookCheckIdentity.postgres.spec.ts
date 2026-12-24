import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

import { createPluginWebhookCheckIdDigestV1 } from '../../sources/app/plugins/webhooks/checkIdDigest';
import { applyPostgresMigrations } from '../prismaMigrations';
import { resolveServerScriptCommandInvocation } from '../runCommand';

const migrationsDir = join(import.meta.dirname, '../../prisma/migrations');

describe('PostgreSQL webhook check identity migration', () => {
    it('deploys every canonical migration through the PostgreSQL light owner and replays without changing its ledger', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-heartbeat-full-postgres-'));
        const databaseDir = join(root, 'pglite');
        let database: PGlite | undefined;
        const deploy = async () => {
            const env = { ...process.env, HAPPIER_DB_PROVIDER: 'pglite', HAPPY_DB_PROVIDER: 'pglite',
                HAPPIER_SERVER_LIGHT_DATA_DIR: root, HAPPY_SERVER_LIGHT_DATA_DIR: root,
                HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir, HAPPY_SERVER_LIGHT_DB_DIR: databaseDir };
            const invocation = resolveServerScriptCommandInvocation('pnpm', ['--silent', 'run', 'migrate:light:deploy'], env);
            await new Promise<void>((resolve, reject) => {
                const child = spawn(invocation.command, invocation.args, { cwd: join(import.meta.dirname, '../..'),
                    env, stdio: ['ignore', 'pipe', 'pipe'],
                    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) });
                let output = '';
                child.stdout.on('data', chunk => { output += String(chunk); });
                child.stderr.on('data', chunk => { output += String(chunk); });
                child.on('error', reject);
                child.on('close', code => code === 0 ? resolve() : reject(new Error(`migrate:light:deploy exited ${code}: ${output}`)));
            });
        };
        try {
            await deploy();
            database = new PGlite(databaseDir);
            const ledgerSql = 'SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name';
            const expected = await Promise.all((await readdir(migrationsDir, { withFileTypes: true }))
                .filter(entry => entry.isDirectory()).map(async entry => ({ migration_name: entry.name,
                    checksum: createHash('sha256').update(await readFile(join(migrationsDir, entry.name, 'migration.sql'))).digest('hex'),
                })));
            expected.sort((left, right) => left.migration_name.localeCompare(right.migration_name));
            expect((await database.query(ledgerSql)).rows).toEqual(expected);
            const columns = await database.query(
                `SELECT column_name, data_type, is_nullable FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'PluginWebhookEndpoint'
                 AND column_name IN ('checkId', 'checkIdDigest', 'lastAcceptedAt') ORDER BY column_name`);
            expect(columns.rows).toEqual([
                { column_name: 'checkId', data_type: 'text', is_nullable: 'NO' },
                { column_name: 'checkIdDigest', data_type: 'text', is_nullable: 'NO' },
                { column_name: 'lastAcceptedAt', data_type: 'timestamp without time zone', is_nullable: 'YES' },
            ]);
            await database.close();
            database = undefined;
            await deploy();
            database = new PGlite(databaseDir);
            expect((await database.query(ledgerSql)).rows).toEqual(expected);
        } finally {
            await database?.close();
            await rm(root, { recursive: true, force: true });
        }
    }, 180_000);

    it('enforces exact long Unicode check identity on the deployed catalog', async () => {
        const database = new PGlite();
        try {
            await applyPostgresMigrations({ db: database, migrationsDir });
            await database.exec(`INSERT INTO "Account" ("id", "publicKey", "updatedAt")
                VALUES ('owner', 'public-key', CURRENT_TIMESTAMP)`);
            await database.exec(`INSERT INTO "PluginWebhookRoute" ("id", "opaqueRouteId", "verifierKind", "routingKind", "updatedAt")
                VALUES ('route', 'opaque-route', 'github_hmac_sha256_v1', 'accountEndpoint', CURRENT_TIMESTAMP)`);
            const insert = (id: string, checkId: string, sourceInstanceId: string | null) => database.query(
                `INSERT INTO "PluginWebhookEndpoint"
                 ("id","accountId","pluginId","webhookContributionId","sourceInstanceId","checkId","checkIdDigest","routeId","routingKind","updatedAt")
                 VALUES ($1,'owner','machine-services','heartbeat',$2,$3,$4,'route','accountEndpoint',CURRENT_TIMESTAMP)`,
                [id, sourceInstanceId, checkId, createPluginWebhookCheckIdDigestV1(checkId)]);
            const prefix = '雪🙂'.repeat(1000);
            const first = `${prefix}a`;
            const second = `${prefix}b`;
            await insert('long-first', first, 'shared-source');
            await insert('long-second', second, 'shared-source');
            await expect(insert('duplicate-long', first, 'shared-source')).rejects.toThrow();
            await insert('ordinary', '', 'source-0');
            await expect(insert('duplicate-ordinary', '', 'source-0')).rejects.toThrow();
            await insert('first-null-source', '', null);
            await insert('second-null-source', '', null);
            const stored = await database.query<{ checkId: string }>(
                `SELECT "checkId" FROM "PluginWebhookEndpoint" WHERE "sourceInstanceId"='shared-source' ORDER BY "id"`);
            expect(stored.rows).toEqual([{ checkId: first }, { checkId: second }]);
        } finally {
            await database.close();
        }
    }, 120_000);
});
