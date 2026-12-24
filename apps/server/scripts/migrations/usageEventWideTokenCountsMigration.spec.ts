import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

import { applyPostgresMigrations, applySqliteMigrations } from '../prismaMigrations';

const migration = '20261224071500_usage_event_wide_token_counts';

describe('wider UsageEvent token counts', () => {
    it.each(['sqlite', 'postgres'] as const)('keeps every stored record, its Team attribution and its indexes on %s', async provider => {
        const scratch = await mkdtemp(join(tmpdir(), 'happier-usage-token-width-'));
        const migrationsDir = join(scratch, 'migrations');
        const databasePath = join(scratch, 'test.sqlite');
        const sqlite = provider === 'sqlite' ? new DatabaseSync(databasePath) : null;
        const postgres = provider === 'postgres' ? new PGlite() : null;
        const execute = async (sql: string) => { if (sqlite) sqlite.exec(sql); else await postgres!.exec(sql); };
        const query = async (sql: string) => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query(sql)).rows;
        const deploy = () => sqlite ? applySqliteMigrations({ databasePath, migrationsDir })
            : applyPostgresMigrations({ db: postgres!, migrationsDir });
        const root = join(import.meta.dirname, '../../prisma', ...(sqlite ? ['sqlite'] : []), 'migrations');
        const copy = async (admit: (name: string) => boolean) => {
            for (const entry of await readdir(root, { withFileTypes: true })) if (entry.isDirectory() && admit(entry.name)) {
                await cp(join(root, entry.name), join(migrationsDir, entry.name), { recursive: true });
            }
        };
        const indexes = async () => (await query(sqlite
            ? `SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='UsageEvent' AND name <> 'UsageEvent_observedAt_idx' ORDER BY name`
            : `SELECT indexname AS name, indexdef AS sql FROM pg_indexes WHERE tablename='UsageEvent' ORDER BY indexname`))
            .map((index) => index as { name: string; sql: string | null })
            .map((index) => ({ ...index, sql: String(index.sql).replace(/ ASC\b|\s/g, '') }));
        const rows = () => query('SELECT * FROM "UsageEvent" ORDER BY "id"');
        try {
            await copy(name => name < migration);
            await deploy();
            await execute(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('owner','owner',CURRENT_TIMESTAMP)`);
            await execute(`INSERT INTO "UsageEvent" ("id","accountId","observedAt","agentId","source","scope","totalTokens","inputTokens","updatedAt")
                VALUES ('kept','owner',CURRENT_TIMESTAMP,'codex','codex-native','session_cumulative',2147483647,NULL,CURRENT_TIMESTAMP)`);
            // The attribution's Team is not under test; its link to the event is.
            await execute(sqlite ? 'PRAGMA foreign_keys=OFF' : "SET session_replication_role = 'replica'");
            await execute(`INSERT INTO "UsageEventTeamCredentialGroupAttribution" ("usageEventId","teamGroupId") VALUES ('kept','group')`);
            await execute(sqlite ? 'PRAGMA foreign_keys=ON' : "SET session_replication_role = 'origin'");
            const before = { rows: await rows(), indexes: await indexes() };

            await copy(name => name === migration);
            expect(await deploy()).toEqual({ applied: [migration] });

            expect({ rows: await rows(), indexes: await indexes() }).toEqual(before);
            expect(await query('SELECT "usageEventId" FROM "UsageEventTeamCredentialGroupAttribution"')).toEqual([{ usageEventId: 'kept' }]);
            await execute(`UPDATE "UsageEvent" SET "totalTokens" = 9007199254740991 WHERE "id" = 'kept'`);
            expect(await query('SELECT "totalTokens" FROM "UsageEvent"')).toEqual([{ totalTokens: 9_007_199_254_740_991 }]);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(scratch, { recursive: true, force: true });
        }
    }, 120_000);
});
