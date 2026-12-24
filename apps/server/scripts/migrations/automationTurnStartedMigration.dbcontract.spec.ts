import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

import { applyPostgresMigrations, applySqliteMigrations } from '../prismaMigrations';

const serverRoot = join(import.meta.dirname, '../..');
type Provider = 'postgres' | 'sqlite' | 'mysql';
interface Database {
    execute(sql: string): Promise<unknown>;
    query(sql: string): Promise<Record<string, unknown>[]>;
}

async function proveTurnStartStorage(provider: Provider, db: Database) {
    const q = (name: string) => provider === 'mysql' ? `\`${name}\`` : `"${name}"`;
    const insert = async (table: string, values: Readonly<Record<string, string | number | null>>) => {
        const literal = (value: string | number | null) => value === null ? 'NULL'
            : typeof value === 'number' ? String(value) : `'${value.replaceAll("'", "''")}'`;
        await db.execute(`INSERT INTO ${q(table)} (${Object.keys(values).map(q)}) VALUES (${Object.values(values).map(literal)})`);
    };
    await insert('Account', { id: 'turn-start-owner', publicKey: 'turn-start-owner', updatedAt: '2026-11-17' });
    await insert('Automation', { id: 'turn-start-workflow', accountId: 'turn-start-owner', name: 'retained',
        templateCiphertext: 'opaque workflow', updatedAt: '2026-11-17' });
    const run = { accountId: 'turn-start-owner', automationId: 'turn-start-workflow', state: 'succeeded',
        causeKind: 'trigger', causeTriggerKind: 'sessionLifecycle', triggerId: 'retained-trigger', causeTriggerRevision: 2,
        causeOccurredAt: '2026-11-17', causeSessionLifecycleEvent: 'parentTurnCompleted', causeSourceSessionId: 'source-session',
        causeSourceTurnId: 'source-turn', causeSessionLifecyclePolicyKind: 'everyMatch',
        scheduledAt: '2026-11-17', dueAt: '2026-11-17', updatedAt: '2026-11-17' };
    const started = { ...run, causeSessionLifecycleEvent: 'parentTurnStarted' };
    await insert('AutomationRun', { ...started, id: 'started', occurrenceKey: 'started-occurrence' });
    expect(await db.query(`SELECT ${q('causeSessionLifecycleEvent')},${q('causeSourceTurnId')} FROM ${q('AutomationRun')}
        WHERE ${q('id')}='started'`)).toEqual([{ causeSessionLifecycleEvent: 'parentTurnStarted', causeSourceTurnId: 'source-turn' }]);
    for (const invalid of [
        { causeSourceTurnId: null }, { causeSourceSessionId: null }, { causeSessionLifecycleEvent: 'unknown-event' },
        { causeSessionLifecycleRequestId: 'request' }, { causeSessionLifecyclePolicyKind: 'unknown-policy' },
        { causeSessionLifecyclePolicyKind: 'nextMatches', causeSessionLifecycleConfiguredCount: 0 },
        { causeActionEvidenceJson: '{}' }, { causePluginEventEvidenceJson: '{}' }, { state: 'unknown-state' },
    ]) {
        await expect(insert('AutomationRun', { ...started, ...invalid, id: 'invalid', occurrenceKey: 'invalid-occurrence' })).rejects.toThrow();
    }
    await expect(db.execute(`DELETE FROM ${q('Automation')} WHERE ${q('id')}='turn-start-workflow'`)).rejects.toThrow();
    if (provider === 'sqlite') {
        expect(await db.query('PRAGMA foreign_key_check')).toEqual([]);
        expect(await db.query('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    }
}

describe('Session turn-start cause storage', () => {
    it.each(['sqlite', 'postgres'] as const)('admits turn-start facts and rejects malformed cause tuples on %s', async provider => {
        const scratch = await mkdtemp(join(tmpdir(), 'happier-turn-start-migration-'));
        const migrationsDir = join(serverRoot, 'prisma', ...(provider === 'postgres' ? [] : [provider]), 'migrations');
        const databasePath = join(scratch, 'test.sqlite');
        const sqlite = provider === 'sqlite' ? new DatabaseSync(databasePath) : null;
        const postgres = provider === 'postgres' ? new PGlite() : null;
        const db: Database = {
            execute: async sql => sqlite ? sqlite.exec(sql) : postgres!.exec(sql),
            query: async sql => sqlite ? sqlite.prepare(sql).all() : (await postgres!.query<Record<string, unknown>>(sql)).rows,
        };
        const deploy = () => sqlite ? applySqliteMigrations({ databasePath, migrationsDir })
            : applyPostgresMigrations({ db: postgres!, migrationsDir });
        try {
            await deploy();
            if (sqlite) sqlite.exec('PRAGMA foreign_keys=ON');
            await proveTurnStartStorage(provider, db);
        } finally {
            sqlite?.close();
            await postgres?.close();
            await rm(scratch, { recursive: true, force: true });
        }
    }, 120_000);

    const mysqlUrl = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID && process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
    (mysqlUrl ? it : it.skip)('preserves MySQL enum values and rejects malformed turn-start causes', async () => {
        const { createDbMaintenanceClient } = await import('../../sources/storage/prisma');
        const client = await createDbMaintenanceClient('mysql', mysqlUrl || undefined);
        const db: Database = { execute: sql => client.$executeRawUnsafe(sql),
            query: sql => client.$queryRawUnsafe<Record<string, unknown>[]>(sql) };
        try {
            await proveTurnStartStorage('mysql', db);
        } finally {
            await client.$disconnect();
        }
    }, 120_000);
});
