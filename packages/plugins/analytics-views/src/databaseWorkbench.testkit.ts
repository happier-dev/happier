import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SAVED_DATABASE_QUERY_READ_ACTION_V1, SavedDatabaseQueryReadResultV1Schema, type SavedDatabaseQueryRefV1, type SavedDatabaseQueryV1 } from '@happier-dev/database-protocol/v1';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, type PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
} from '../../database-workbench/src/actionIdsSavedQueries.js';
import {
    createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture,
} from '../../database-workbench/src/accountCollections.testkit.js';
import { computerOwnerEngines } from '../../database-workbench/src/computerFiles.testkit.js';
import { databaseConnections } from '../../database-workbench/src/databaseConnections.js';
import { createMemoryDaemonStorageFixture } from '../../database-workbench/src/daemonStorage.testkit.js';
import { activate as activateAccount } from '../../database-workbench/src/accountRuntime.js';
import { plugin } from '../../database-workbench/src/manifest.js';
import { savedDatabaseQueries } from '../../database-workbench/src/savedQueries.js';

const chosenMachine = { machineId: 'sqlite-machine', installationId: 'sqlite-installation' };
const run = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
export const definitionRead = SAVED_DATABASE_QUERY_READ_ACTION_V1;
export const sourceRefusalCode = 'collection_unavailable';

export async function createRegisteredWorkbenchFixture(
    refs: readonly (SavedDatabaseQueryRefV1 & {
        definition?: Pick<SavedDatabaseQueryV1, 'sql' | 'parameters'> & Partial<Pick<SavedDatabaseQueryV1, 'connectionRef'>>;
    })[],
    grants: { queryViewers: readonly string[]; connectionViewers: readonly string[] },
    series?: readonly Readonly<{ period: string; total: number; visitors?: number | null }>[],
    declaresRange: boolean | 'ordinary' | 'text' = true,
) {
    const ownerAccountId = refs[0]!.ownerAccountId;
    const connectionRef = { ownerAccountId, connectionId: 'orders-db' };
    const { collection: queryRows } = createWorkbenchAccountCollectionFixture({
        definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
    });
    const { collection: connectionRows } = createWorkbenchAccountCollectionFixture({
        definition: databaseConnections, pluginId: plugin.manifest.id,
    });
    for (const { definition, ...ref } of refs) {
        await queryRows.put({ rowId: ref.rowId, body: {
            ...ref, queryId: 'orders', label: 'Recent orders', connectionRef,
            sql: series ? `SELECT period, total${series.some(row => row.visitors !== undefined) ? `, visitors` : ``} FROM daily_orders
                  ${declaresRange === true ? 'WHERE unixepoch(period) * 1000 >= ? AND unixepoch(period) * 1000 < ?'
                      : declaresRange === 'ordinary' ? 'WHERE ? = 7' : declaresRange === 'text' ? "WHERE ? = 'today' AND ? = 'tomorrow'" : ''} ORDER BY period` : `SELECT ? AS status, id AS "Order" FROM orders
                  WHERE CAST(substr(id, 3) AS INTEGER) BETWEEN ? AND ? ORDER BY id`,
            parameters: series ? (declaresRange === true ? [
                { name: 'from', defaultValue: { type: 'integer', value: '0' } },
                { name: 'to', defaultValue: { type: 'integer', value: String(Date.UTC(2100, 0, 1)) } },
            ] : declaresRange === 'ordinary' ? [{ name: 'from', defaultValue: { type: 'integer', value: '7' } }]
              : declaresRange === 'text' ? [
                  { name: 'from', defaultValue: { type: 'text', value: 'today' } },
                  { name: 'to', defaultValue: { type: 'text', value: 'tomorrow' } },
              ] : []) : [
                { name: 'status', defaultValue: { type: 'text', value: 'all' } },
                { name: 'from', defaultValue: { type: 'integer', value: '1' } },
                { name: 'to', defaultValue: { type: 'integer', value: '4096' } },
            ],
            ...definition, visibility: 'private',
        }, events: [] }, { expectedRevision: 'absent' });
    }
    const connections = new Map(refs.map(({ definition }) => {
        const ref = definition?.connectionRef ?? connectionRef;
        return [ref.connectionId, ref] as const;
    }));
    for (const ref of connections.values()) {
        await connectionRows.put({
            ...ref, engine: 'sqlite', label: 'Orders', savedSecretRef: 'opaque-orders-secret',
            placement: 'machine', agentAccess: 'read', projectKey: 'orders',
            originScope: { kind: 'worktree', accountId: ref.ownerAccountId, projectKey: 'orders',
                installationId: chosenMachine.installationId, workspace: { serverId: 'home', machineId: chosenMachine.machineId,
                    workspaceId: 'warehouse', rootPath: '/warehouse' } },
        }, { expectedRevision: 'absent' });
    }

    const directory = await mkdtemp(join(tmpdir(), 'happier-analytics-view-db-'));
    const path = join(directory, 'connection.sqlite');
    const database = openSqliteDatabaseSync(path);
    try {
        database.exec(`
            CREATE TABLE orders (id TEXT NOT NULL);
            WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 4096)
            INSERT INTO orders SELECT printf('R-%05d', n) FROM seq;
        `);
        if (series) database.exec(`
            CREATE TABLE daily_orders (period DATE PRIMARY KEY, total INTEGER NOT NULL, visitors INTEGER);
            INSERT INTO daily_orders VALUES ${series.map(({ period, total, visitors }) => `('${period}', ${total}, ${visitors ?? 'NULL'})`).join(', ')};
        `);
    } finally { database.close(); }

    const withdrawnQueries = new Set<string>();
    let queryListReads = 0;
    let failedConnectionRead: { connectionId: string; error: PluginError } | undefined;
    // The test Home attests an addressed row and its grant for this exact requester.
    function accountStorage(accountId: string): PluginAccountStorageScope {
        const queries = { ...queryRows,
            query: (async request => {
                queryListReads += 1;
                return accountId === ownerAccountId ? queryRows.query(request) : { rows: [], changeCursor: 0 };
            }) satisfies typeof queryRows.query,
            sharing: { ...queryRows.sharing,
            async get(address: { ownerAccountId: string; rowId: string }) {
                const row = address.ownerAccountId === ownerAccountId && grants.queryViewers.includes(accountId) &&
                    !withdrawnQueries.has(address.rowId)
                    ? await queryRows.get(address.rowId) : undefined;
                if (!row) throw new PluginError({ code: sourceRefusalCode });
                return { ...row, ownerAccountId, access: 'view' as const };
            },
        } };
        const connections = { ...connectionRows,
            async get(rowId: string) {
                if (failedConnectionRead?.connectionId === rowId) {
                    const { error } = failedConnectionRead;
                    failedConnectionRead = undefined;
                    throw error;
                }
                const row = await connectionRows.get(rowId);
                return row?.value.ownerAccountId === accountId ? row : null;
            }, sharing: { ...connectionRows.sharing,
            async get(address: { ownerAccountId: string; rowId: string }) {
                const row = grants.connectionViewers.includes(accountId)
                    ? await connectionRows.get(address.rowId) : undefined;
                if (!row || row.value.ownerAccountId !== address.ownerAccountId) throw new PluginError({ code: sourceRefusalCode });
                return { ...row, ownerAccountId: address.ownerAccountId, access: 'view' as const };
            },
        } };
        return {
            get kv(): never { throw new Error('Expected requester-bound Collections'); },
            collection(declared) {
                if (Object.is(declared, savedDatabaseQueries)) return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, queries);
                if (Object.is(declared, databaseConnections)) return resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, connections);
                throw new Error('Unexpected Workbench Collection');
            },
        };
    }

    const readSecretsFor: string[] = [];
    const storage = createMemoryDaemonStorageFixture().storage;
    const unsupported = async (): Promise<never> => { throw new Error('Unexpected Saved Secret operation'); };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: { ...plugin, activateAccount } });
    const invocation = (accountId: string, sessionId?: string) => ({
        requesterAccount: { accountId }, chosenMachine, authority: 'present_user' as const,
        agentCaller: sessionId !== undefined,
        ...(sessionId ? { sessionId, surface: 'agent' as const } : {}),
        services: { databaseEngines: computerOwnerEngines, storage: { ...storage, account: accountStorage(accountId) }, secrets: {
            async readSavedSecret() { readSecretsFor.push(accountId); return pathToFileURL(path).href; },
            saveShared: unsupported, status: unsupported, get: unsupported, set: unsupported, delete: unsupported,
        } },
    });
    const invoke = (localId: string, input: JsonValue, accountId: string, sessionId?: string) =>
        kit.invokeAction(localId, input, invocation(accountId, sessionId));
    return {
        invocation,
        readQueryListCount: () => queryListReads,
        readSecretsFor,
        async invokeAccount(action: PluginContributionRef, input: JsonValue, accountId: string, signal?: AbortSignal) {
            if (action.pluginId !== plugin.manifest.id) throw new Error('Expected a Workbench Account Action');
            return kit.invokeAction(action.localId, input, {
                accountScope: { serverId: 'home', accountId }, surface: 'plugin', signal,
                services: { storage: { ...storage, account: accountStorage(accountId) } },
            });
        },
        failNextOwnedConnectionRead(connectionId: string, error: PluginError) {
            failedConnectionRead = { connectionId, error };
        },
        async deleteConnection(connectionId: string) {
            const row = await connectionRows.get(connectionId);
            if (!row) throw new Error('Expected the connection to exist');
            await connectionRows.delete(connectionId, { expectedRevision: row.revision });
        },
        recordPeriod(period: string, total: number, visitors: number | null) {
            const writer = openSqliteDatabaseSync(path);
            try { writer.prepare('INSERT OR REPLACE INTO daily_orders VALUES (?, ?, ?)').run(period, total, visitors); }
            finally { writer.close(); }
        },
        withdrawSharedQuery(ref: SavedDatabaseQueryRefV1) {
            withdrawnQueries.add(ref.rowId);
        },
        observeDefinition(input: JsonValue, invalidate: PluginActionReadInvalidation, accountId: string, sessionId?: string) {
            return kit.observeAction(definitionRead.localId, input, invalidate, invocation(accountId, sessionId));
        },
        async invoke(ref: PluginContributionRef, input: JsonValue, accountId: string, sessionId?: string) {
            if (ref.pluginId !== plugin.manifest.id || (ref.localId !== definitionRead.localId && ref.localId !== run)) {
                throw new Error(`Unexpected source Action ${ref.pluginId}/${ref.localId}`);
            }
            return await invoke(ref.localId, input, accountId, sessionId);
        },
        async definition(ref: SavedDatabaseQueryRefV1) {
            return SavedDatabaseQueryReadResultV1Schema.parse(await invoke(definitionRead.localId, ref, ownerAccountId));
        },
        async verify(ref: SavedDatabaseQueryRefV1) {
            return await invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, ref, ownerAccountId);
        },
        async deprecate(ref: SavedDatabaseQueryRefV1) {
            return await invoke(SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, ref, ownerAccountId);
        },
        async dispose() {
            try { await kit.dispose(); }
            finally { await rm(directory, { recursive: true, force: true }); }
        },
    };
}
