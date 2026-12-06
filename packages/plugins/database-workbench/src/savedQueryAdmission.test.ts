import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { createCanonicalJsonSigningInput, PluginError } from '@happier-dev/plugin-sdk';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import {
    SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
} from './actionIdsSavedQueries.js';
import { databaseConnections } from './databaseConnections.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import { plugin } from './manifest.js';
import { savedDatabaseQueries } from './savedQueries.js';

const installedAccountId = 'installed';
const viewerAccountId = 'team-viewer';
const teamId = 'analytics';
const chosenMachine = { machineId: 'machine', installationId: 'installation' };
const savedQuery = { ownerAccountId: installedAccountId, rowId: 'analysis:1', revision: 1 };
const connectionRef = { ownerAccountId: installedAccountId, connectionId: 'connection' };
const statement = { operation: 'statement.run', mode: 'read', savedQuery, parameters: [], demand: { rows: 1 } } as const;
const run = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
const grantRefusal = () => new PluginError({ code: 'collection_unavailable' });
const person = { requesterAccount: { accountId: viewerAccountId }, authority: 'present_user', agentCaller: false, chosenMachine } as const;
const session = { ...person, agentCaller: true, sessionId: 'viewer-session' } as const;

async function fixture(options: {
    queryGrant: boolean;
    connectionGrant: boolean;
    agentAccess?: 'read' | 'none';
    status?: 'verified' | 'deprecated';
    contentOwner?: string;
    certifier?: string;
    secretValue?: string;
}) {
    const { collection: queryRows } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
    const { collection: connectionRows } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const sql = 'SELECT 42 AS value UNION ALL SELECT 99';
    const body = { ...savedQuery, ownerAccountId: options.contentOwner ?? installedAccountId, queryId: 'analysis', label: 'Analysis',
        connectionRef, sql, parameters: [], visibility: 'private' as const };
    const contentDigest = createHash('sha256').update(createCanonicalJsonSigningInput({ connectionRef, sql, parameters: [] })).digest('hex');
    const events = options.status ? [{ kind: options.status, contentDigest, byAccountId: options.certifier ?? installedAccountId, at: 100 }] : [];
    await queryRows.put({ rowId: savedQuery.rowId, body, events }, { expectedRevision: 'absent' });
    await connectionRows.put({ ...connectionRef, engine: 'sqlite', label: 'Analytics', savedSecretRef: 'opaque-ref',
        placement: 'machine', agentAccess: options.agentAccess ?? 'read', projectKey: 'project',
        originScope: { kind: 'worktree', accountId: installedAccountId, projectKey: 'project', installationId: chosenMachine.installationId,
            workspace: { serverId: 'home', machineId: chosenMachine.machineId, workspaceId: 'workspace', rootPath: '/project' } },
    }, { expectedRevision: 'absent' });
    const admissionOrder: string[] = [];
    // The test Home owns these separate view grants and supplies the attested address independently of decoded content.
    const sharedQuery = async (address: { ownerAccountId: string; rowId: string }) => {
        admissionOrder.push('query');
        if (!options.queryGrant || address.ownerAccountId !== installedAccountId) throw grantRefusal();
        const row = await queryRows.get(address.rowId);
        if (!row) throw grantRefusal();
        return { ...row, ownerAccountId: installedAccountId, access: 'view' as const };
    };
    const queries = { ...queryRows, sharing: { ...queryRows.sharing, get: sharedQuery,
        async sharedWithMe() {
            return { rows: [{ ...await sharedQuery(savedQuery), sharedWithTeamScope: 'team' as const }], changeCursor: 1 };
        },
    } };
    const connections = { ...connectionRows, sharing: { ...connectionRows.sharing,
        async get(address: { ownerAccountId: string; rowId: string }) {
            admissionOrder.push('connection');
            if (!options.connectionGrant || address.ownerAccountId !== installedAccountId) throw grantRefusal();
            const row = await connectionRows.get(address.rowId);
            if (!row) throw grantRefusal();
            return { ...row, ownerAccountId: installedAccountId, access: 'view' as const };
        },
    } };
    const account: PluginAccountStorageScope = {
        get kv(): never { throw new Error('Expected requester-bound Collections'); },
        collection(declared) {
            if (Object.is(declared, savedDatabaseQueries)) return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, queries);
            if (Object.is(declared, databaseConnections)) return resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, connections);
            throw new Error('Unexpected collection');
        },
    };
    const readSavedSecret = vi.fn(async () => {
        if (options.secretValue === undefined) throw new Error('A refused call cannot acquire a connection');
        return options.secretValue;
    });
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected Saved Secret operation'); };
    const storage = { ...createMemoryDaemonStorageFixture().storage, account };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
        storage, secrets: { readSavedSecret, saveShared: unexpected, status: unexpected, get: unexpected, set: unexpected, delete: unexpected },
    } });
    return { kit, admissionOrder, readSavedSecret };
}

describe('saved-query execution through the registered database Action', () => {
    it('refuses another owner in the content using the attested row owner in exact reads and catalog pages', async () => {
        const { kit } = await fixture({ queryGrant: true, connectionGrant: true, status: 'verified', contentOwner: 'forged-owner', certifier: 'forged-owner' });
        try {
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, savedQuery, person))
                .rejects.toMatchObject({ code: 'database_saved_query_revision_unavailable' });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { teamId }, person))
                .rejects.toMatchObject({ code: 'database_saved_query_revision_unavailable' });
        } finally { await kit.dispose(); }
    });

    it('ignores a certification event attributed to anyone other than the attested owner', async () => {
        const { kit } = await fixture({ queryGrant: true, connectionGrant: true, status: 'verified', certifier: viewerAccountId });
        try {
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, savedQuery, session))
                .resolves.toMatchObject({ status: 'draft', ownerAccountId: installedAccountId });
        } finally { await kit.dispose(); }
    });

    it.each(['draft', 'verified', 'deprecated'] as const)('preserves P3 refusal for a different Account Session with a %s query grant', async status => {
        const { kit, admissionOrder, readSavedSecret } = await fixture({
            queryGrant: true, connectionGrant: true, agentAccess: 'none', status: status === 'draft' ? undefined : status,
        });
        try {
            await expect(kit.invokeAction(run, statement, session)).rejects.toMatchObject({ code: 'database_agent_access_none' });
            expect(admissionOrder).toEqual(['query', 'connection']);
            expect(readSavedSecret).not.toHaveBeenCalled();
        } finally { await kit.dispose(); }
    });

    it('refuses a person with a query grant and no connection grant before acquiring a secret', async () => {
        const { kit, admissionOrder, readSavedSecret } = await fixture({ queryGrant: true, connectionGrant: false, status: 'verified' });
        try {
            await expect(kit.invokeAction(run, statement, person)).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect(admissionOrder).toEqual(['query', 'connection']);
            expect(readSavedSecret).not.toHaveBeenCalled();
        } finally { await kit.dispose(); }
    });

    it.each([person, session])('refuses a viewer with only a connection grant before any connection work', async invocation => {
        const { kit, admissionOrder, readSavedSecret } = await fixture({ queryGrant: false, connectionGrant: true, status: 'verified' });
        try {
            await expect(kit.invokeAction(run, statement, invocation)).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect(admissionOrder).toEqual(['query']);
            expect(readSavedSecret).not.toHaveBeenCalled();
        } finally { await kit.dispose(); }
    });

    it('runs a shared Draft under the admitted Session with a bounded native result', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-shared-query-'));
        const path = join(directory, 'connection.sqlite');
        openSqliteDatabaseSync(path).close();
        const { kit, readSavedSecret } = await fixture({ queryGrant: true, connectionGrant: true, secretValue: pathToFileURL(path).href });
        try {
            await expect(kit.invokeAction(run, statement, session)).resolves.toMatchObject({
                ok: true, provenance: { savedQuery, status: 'draft' },
                results: [{ completeness: { complete: false }, rows: [{ cells: [{ type: 'integer', value: '42' }] }] }],
            });
            expect(readSavedSecret).toHaveBeenCalledTimes(1);
        } finally { await kit.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
});
