import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

import {
    prepareSqliteMigration,
    qualifiedConnectedAccountsV4MigrationName,
    qualifiedConnectedAccountsV4PreparationDirective,
} from './qualifiedConnectedAccountsV4SqliteMigration';

async function convertConnectedAccounts(count: number) {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec(`
            CREATE TABLE ServiceAccountToken (id TEXT PRIMARY KEY, accountId TEXT, vendor TEXT, profileId TEXT, metadata TEXT);
            CREATE TABLE ConnectedServiceAuthGroup (id TEXT PRIMARY KEY, accountId TEXT, vendor TEXT, groupId TEXT, activeProfileId TEXT);
            CREATE TABLE ConnectedServiceAuthGroupMember (id TEXT PRIMARY KEY, groupDbId TEXT, accountId TEXT, vendor TEXT, groupId TEXT, profileId TEXT);
            CREATE TABLE ConnectedServiceUsageSource (id TEXT PRIMARY KEY, accountId TEXT, serviceId TEXT, profileId TEXT);
            CREATE TEMP TABLE Fixture (n INTEGER PRIMARY KEY);
            WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${count})
            INSERT INTO Fixture SELECT n FROM seq;
            INSERT INTO ServiceAccountToken
            SELECT 'credential-' || n, 'account', 'openai-codex', 'profile-' || n, '{"kind":"oauth"}' FROM Fixture;
            INSERT INTO ConnectedServiceAuthGroup
            SELECT 'group-' || n, 'account', 'openai-codex', 'group-' || n, 'profile-' || n FROM Fixture;
            INSERT INTO ConnectedServiceAuthGroupMember
            SELECT 'member-' || n, 'group-' || n, 'account', 'openai-codex', 'group-' || n, 'profile-' || n FROM Fixture;
            INSERT INTO ConnectedServiceUsageSource
            SELECT 'usage-' || n, 'account', 'openai-codex', 'profile-' || n FROM Fixture;
        `);
        let reads = 0;
        let writes = 0;
        await prepareSqliteMigration(qualifiedConnectedAccountsV4MigrationName, qualifiedConnectedAccountsV4PreparationDirective, {
            exec: sql => db.exec(sql),
            queryRows: (sql, params = []) => {
                reads++;
                return db.prepare(sql).all(...params);
            },
            run: (sql, params = []) => {
                writes++;
                db.prepare(sql).run(...params);
            },
            queryTableNames: () => { throw new Error('Unexpected catalog read'); },
            queryAppliedMigrations: () => { throw new Error('Unexpected ledger read'); },
            insertAppliedMigration: () => { throw new Error('Unexpected ledger write'); },
        });
        const rows = db.prepare(`
            SELECT count(*) AS converted
            FROM ServiceAccountToken AS c
            JOIN ConnectedServiceAuthGroup AS g ON g.active_connected_account_id = c.connected_account_id
            JOIN ConnectedServiceAuthGroupMember AS m ON m.credential_id = c.id AND m.qualified_group_digest = g.qualified_group_digest
            JOIN ConnectedServiceUsageSource AS u ON u.credential_id = c.id
            WHERE c.connected_account_id = c.profileId AND c.authentication_mode_id = 'oauth'
              AND c.service_plugin_id = 'happier.agent.codex'
              AND c.qualified_service_digest = g.qualified_service_digest
              AND c.qualified_service_digest = m.qualified_service_digest
              AND c.qualified_service_digest = u.qualified_service_digest
              AND c.qualified_identity_digest = m.qualified_identity_digest
              AND c.qualified_identity_digest = u.qualified_identity_digest
        `).get();
        expect(rows?.converted).toBe(count);
        return { reads, writes };
    } finally {
        db.close();
    }
}

describe('SQLite qualified Connected Accounts migration', () => {
    it('does the same number of database reads and writes for two and twenty complete accounts', async () => {
        const two = await convertConnectedAccounts(2);
        const twenty = await convertConnectedAccounts(20);
        expect(two).toEqual({ reads: 4, writes: 4 });
        expect(twenty).toEqual(two);
    });

    it('effectively converts more rows than fit in a single portable SQLite bind batch', async () => {
        const result = await convertConnectedAccounts(500);
        expect(result).toEqual({ reads: 4, writes: 15 });
    });

    it('leaves out the one statement an older system SQLite cannot read, and nothing else', async () => {
        const name = '20261220000200_v03_consolidated_contract';
        const authored = await readFile(
            new URL(`../../../prisma/sqlite/migrations/${name}/migration.sql`, import.meta.url), 'utf8');
        const executor = {} as Parameters<typeof prepareSqliteMigration>[2];
        const orderedAggregate = 'ORDER BY CAST(key AS INTEGER)) AS value';
        expect(authored.split(orderedAggregate)).toHaveLength(2);

        const prepared = await prepareSqliteMigration(name, authored, executor);
        const [before, after] = authored.split(/WITH parts AS \([\s\S]*?WHERE "id" IN \(SELECT "id" FROM converted\);/);
        expect(prepared === `${before}${after}`).toBe(true);
        expect(prepared).not.toContain(orderedAggregate);
        await expect(prepareSqliteMigration('20270101000000_other', authored, executor)).resolves.toBe(authored);
    });
});
