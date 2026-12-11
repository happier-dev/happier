import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { createDeferred } from '../../../../apps/cli/src/testkit/async/deferred.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createCanonicalJsonSigningInput, PluginError } from '@happier-dev/plugin-sdk';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import type { StorageScopeService } from '@happier-dev/plugin-sdk/storage';
import { migrateManualDatabaseTargets, type DatabaseManualIdentity, type DatabaseManualScope } from './manualTargets.js';
import { databaseConnections } from './databaseConnections.js';

const directories: string[] = [];
const databases: DatabaseSync[] = [];
afterEach(async () => {
    for (const database of databases.splice(0)) database.close();
    await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const identity = (accountId: string): DatabaseManualIdentity => ({ requesterAccount: { accountId }, chosenMachine: { machineId: 'machine', installationId: 'installation' } });
const scope = (accountId: string, projectKey = 'project', workspaceId = 'workspace', rootPath = '/project'): DatabaseManualScope => ({
    kind: 'worktree', accountId, installationId: 'installation', projectKey,
    workspace: { serverId: 'profile', machineId: 'machine', workspaceId, rootPath },
});

async function fixture(pageSize = 1) {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-manual-store-')); directories.push(directory);
    const sqlite = new DatabaseSync(join(directory, 'daemon-kv.sqlite')); databases.push(sqlite);
    sqlite.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    const storage: Pick<StorageScopeService, 'get' | 'set' | 'delete' | 'list'> = {
        async get<T extends JsonValue = JsonValue>(key: string): Promise<T | null> {
            const row = sqlite.prepare('SELECT value FROM kv WHERE key=?').get(key);
            // This fixture is the persistent KV system boundary; every payload was written as JSON below.
            return row ? JSON.parse(String(row.value)) as T : null;
        },
        async set(key, value) { sqlite.prepare('INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value)); },
        async delete(key) { sqlite.prepare('DELETE FROM kv WHERE key=?').run(key); },
        async list(options) {
            const prefix = options?.prefix ?? '';
            const rows = sqlite.prepare('SELECT key FROM kv WHERE substr(key,1,length(?))=? AND key>? ORDER BY key LIMIT ?').all(prefix, prefix, options?.cursor ?? '', pageSize + 1);
            const items = rows.slice(0, pageSize).map(row => ({ key: String(row.key) }));
            return { items, ...(rows.length > pageSize ? { nextCursor: items.at(-1)!.key } : {}) };
        },
    };
    return { storage, sqlite };
}

async function seedManualRecord(storage: Awaited<ReturnType<typeof fixture>>['storage'], input: Readonly<{
    scope: DatabaseManualScope; savedSecretId: string; label: string; agentAccess: 'none';
}>) {
    const key = `manual-targets/v1/${encodeURIComponent(createCanonicalJsonSigningInput(input.scope))}/${encodeURIComponent(input.savedSecretId)}`;
    await storage.set(key, {
        target: { ...input.scope, kind: 'manual', savedSecretId: input.savedSecretId },
        label: input.label, engine: 'sqlite', agentAccess: input.agentAccess,
    });
}

describe('manual target associations in the persistent daemon KV boundary', () => {
    it.each(['different', 'identical'] as const)('preserves the source until a batch with a %s existing destination is resolved', async (existing) => {
        const seed = await fixture();
        const state = await fixture(16);
        const first = { scope: scope('owner'), savedSecretId: 'secret-01', label: 'Database 1', agentAccess: 'none' } as const;
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: databaseConnections, pluginId: 'happier.database',
        });
        await seedManualRecord(seed.storage, { ...first, label: existing === 'identical' ? first.label : 'An existing edit' });
        await expect(migrateManualDatabaseTargets({ storage: seed.storage, collection, identity: identity('owner') }))
            .resolves.toEqual({ migrated: 1 });
        for (let index = 1; index <= 16; index += 1) {
            await seedManualRecord(state.storage, {
                ...first, savedSecretId: `secret-${String(index).padStart(2, '0')}`, label: `Database ${index}`,
            });
        }

        const migrate = migrateManualDatabaseTargets({ storage: state.storage, collection, identity: identity('owner') });
        if (existing === 'different') {
            await expect(migrate).rejects.toMatchObject({ code: 'plugin_collection_conflict' });
            expect(state.sqlite.prepare('SELECT key FROM kv').all()).toHaveLength(16);
            expect((await collection.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'asc' })).rows
                .map(({ value }) => value.label)).toEqual(['An existing edit']);
        } else {
            await expect(migrate).resolves.toEqual({ migrated: 16 });
            expect(state.sqlite.prepare('SELECT key FROM kv').all()).toHaveLength(0);
            expect((await collection.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'asc' })).rows
                .map(({ value }) => value.label)).toEqual(expect.arrayContaining(Array.from({ length: 16 }, (_, index) => `Database ${index + 1}`)));
        }
    });

    it('copies the installed Account associations into the connection collection before removing their legacy records', async () => {
        const state = await fixture();
        const selected = scope('owner');
        const input = { scope: selected, savedSecretId: 'selected-secret', label: 'Selected database', agentAccess: 'none' } as const;
        await seedManualRecord(state.storage, input);
        await seedManualRecord(state.storage, { ...input, scope: scope('owner', 'other-project'), label: 'Other project' });
        await seedManualRecord(state.storage, { ...input, scope: scope('other-account') });
        const { collection, control } = createWorkbenchAccountCollectionFixture({
            definition: databaseConnections, pluginId: 'happier.database',
        });
        await expect(migrateManualDatabaseTargets({
            storage: state.storage, collection, identity: identity('owner'),
        })).resolves.toEqual({ migrated: 2 });
        const retained = state.sqlite.prepare('SELECT value FROM kv').all();
        expect(retained).toHaveLength(1);
        expect(JSON.parse(String(retained[0]?.value))).toMatchObject({ target: { accountId: 'other-account' } });
        await expect(collection.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'asc' })).resolves.toMatchObject({
            rows: expect.arrayContaining([expect.objectContaining({ value: expect.objectContaining({
                label: input.label, engine: 'sqlite', savedSecretRef: input.savedSecretId,
                ownerAccountId: 'owner', originScope: selected, placement: 'machine', agentAccess: 'none',
            }) })]),
        });
        await expect(migrateManualDatabaseTargets({
            storage: state.storage, collection, identity: identity('owner'),
        })).resolves.toEqual({ migrated: 0 });
        expect(control.getCallCount()).toBe(0);
    });

});
