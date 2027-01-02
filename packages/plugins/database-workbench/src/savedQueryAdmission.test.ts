import { projectSavedDatabaseQueryConnection } from './savedQueryMigrationArtifact.js';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { computeSavedDatabaseQueryContentDigestV1 } from '@happier-dev/database-protocol/v1';
import { PluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import {
    SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
} from './actionIdsSavedQueries.js';
import { databaseConnections } from './databaseConnections.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import { plugin } from './manifest.js';
import { savedDatabaseQueries } from './savedQueries.js';
import { computerOwnerEngines } from './computerFiles.testkit.js';

const installedAccountId = 'installed';
const viewerAccountId = 'team-viewer';
const editorAccountId = 'team-editor';
const teamId = 'analytics';
const chosenMachine = { machineId: 'machine', installationId: 'installation' };
const savedQuery = { ownerAccountId: installedAccountId, rowId: 'analysis:1', revision: 1 };
const goodQuery = { ...savedQuery, rowId: 'other-analysis:1' };
const waitingQuery = { ownerAccountId: installedAccountId, rowId: 'waiting-analysis:1', sharedWithTeamScope: 'team' } as const;
const connectionRef = { ownerAccountId: installedAccountId, connectionId: 'connection' };
const statement = { operation: 'statement.run', mode: 'read', savedQuery, parameters: [], demand: { rows: 1 } } as const;
const listTargets = databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1);
const run = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
const grantRefusal = () => new PluginError({ code: 'collection_unavailable' });
const person = { requesterAccount: { accountId: viewerAccountId }, authority: 'present_user', agentCaller: false, chosenMachine } as const;
const editor = { ...person, requesterAccount: { accountId: editorAccountId } } as const;
const session = { ...person, agentCaller: true, sessionId: 'viewer-session' } as const;

async function fixture(options: {
    queryGrant: false | 'view' | 'edit';
    connectionGrant: false | 'view' | 'edit';
    agentAccess?: 'read' | 'none';
    status?: 'verified' | 'deprecated';
    contentOwner?: string;
    malformedConnection?: 'missing-origin' | 'owner-mismatch';
    certifier?: string;
    secretValue?: string;
    teamPage?: 'empty' | 'waiting' | 'mixed';
}) {
    const { collection: queryRows } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
    const { collection: connectionRows } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const sql = 'SELECT 42 AS value UNION ALL SELECT 99';
    const body = { ...savedQuery, ownerAccountId: options.contentOwner ?? installedAccountId, queryId: 'analysis', label: 'Analysis',
        connectionRef, sql, parameters: [], visibility: 'private' as const };
    const contentDigest = computeSavedDatabaseQueryContentDigestV1({ connectionRef, sql, parameters: [] });
    const events = options.status ? [{ kind: options.status, contentDigest, byAccountId: options.certifier ?? installedAccountId, at: 100 }] : [];
    await queryRows.put({ rowId: savedQuery.rowId, ...projectSavedDatabaseQueryConnection(body), body, events }, { expectedRevision: 'absent' });
    if (options.contentOwner) {
        await queryRows.put({
            rowId: goodQuery.rowId, ...projectSavedDatabaseQueryConnection(body),
            body: { ...body, ...goodQuery, queryId: 'other-analysis' }, events: [],
        }, { expectedRevision: 'absent' });
    }
    const connection = { ...connectionRef, engine: 'sqlite', label: 'Analytics', savedSecretRef: 'opaque-ref',
        placement: 'machine', agentAccess: options.agentAccess ?? 'read', projectKey: 'project',
        originScope: { kind: 'worktree', accountId: installedAccountId, projectKey: 'project', installationId: chosenMachine.installationId,
            workspace: { serverId: 'home', machineId: chosenMachine.machineId, workspaceId: 'workspace', rootPath: '/project' } },
    } as const;
    await connectionRows.put(connection, { expectedRevision: 'absent' });
    if (options.malformedConnection) {
        await connectionRows.put({
            ...connection, connectionId: 'malformed-connection',
            ...(options.malformedConnection === 'missing-origin' ? { originScope: undefined } : { ownerAccountId: 'unattested-owner' }),
        }, { expectedRevision: 'absent' });
    }
    const admissionOrder: string[] = [];
    // The test Home owns these separate grants and supplies the attested address independently of decoded content.
    const sharedQuery = async (address: { ownerAccountId: string; rowId: string }) => {
        admissionOrder.push('query');
        if (!options.queryGrant || address.ownerAccountId !== installedAccountId) throw grantRefusal();
        const row = await queryRows.get(address.rowId);
        if (!row) throw grantRefusal();
        return { ...row, ownerAccountId: installedAccountId, access: options.queryGrant };
    };
    const queries: typeof queryRows = { ...queryRows, sharing: { ...queryRows.sharing, get: sharedQuery,
        async put(request, writeOptions) {
            if (options.queryGrant !== 'edit' || request.ownerAccountId !== installedAccountId) throw grantRefusal();
            await queryRows.put(request.value, { expectedRevision: request.expectedRevision, signal: writeOptions?.signal });
            const row = await queryRows.get(request.value.rowId);
            if (!row) throw grantRefusal();
            return { ...row, ownerAccountId: installedAccountId, access: options.queryGrant };
        },
        async sharedWithMe(input) {
            if (options.teamPage) {
                if (input?.sharedWithTeamId !== teamId) throw grantRefusal();
                return {
                    rows: options.teamPage === 'mixed' ? [{ ...await sharedQuery(savedQuery), sharedWithTeamScope: 'team' as const }] : [],
                    ...(options.teamPage !== 'empty' ? { identities: [waitingQuery] } : {}),
                    ...(options.teamPage === 'mixed' ? { nextCursor: 'more-queries' } : {}),
                };
            }
            const refs = options.contentOwner ? [savedQuery, goodQuery] : [savedQuery];
            return {
                rows: await Promise.all(refs.map(async ref => ({ ...await sharedQuery(ref), sharedWithTeamScope: 'team' as const }))),
                changeCursor: 1, nextCursor: 'more-queries',
            };
        },
    } };
    const sharedConnection = async (address: { ownerAccountId: string; rowId: string }) => {
        admissionOrder.push('connection');
        if (!options.connectionGrant || address.ownerAccountId !== installedAccountId) throw grantRefusal();
        const row = await connectionRows.get(address.rowId);
        if (!row) throw grantRefusal();
        return { ...row, ownerAccountId: installedAccountId, access: options.connectionGrant };
    };
    const connections = { ...connectionRows, sharing: { ...connectionRows.sharing, get: sharedConnection,
        async sharedWithMe() {
            const rowIds = options.malformedConnection ? ['malformed-connection', connectionRef.connectionId] : [connectionRef.connectionId];
            return {
                rows: await Promise.all(rowIds.map(async rowId => ({
                    ...await sharedConnection({ ownerAccountId: installedAccountId, rowId }), sharedWithTeamScope: 'team' as const,
                }))),
                changeCursor: 1, nextCursor: 'more-connections',
            };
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
    const diagnostic = vi.fn<(entry: PluginDiagnosticData) => void>();
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { databaseEngines: computerOwnerEngines,
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic },
        storage, secrets: { readSavedSecret, saveShared: unexpected, status: unexpected, get: unexpected, set: unexpected, delete: unexpected },
    } });
    return { kit, admissionOrder, readSavedSecret, diagnostic, queryRows };
}

describe('saved-query execution through the registered database Action', () => {
    it.each(['empty', 'waiting', 'mixed'] as const)('reports an unfiltered %s Team page in both lists', async teamPage => {
        const { kit } = await fixture({ queryGrant: 'view', connectionGrant: false, teamPage });
        try {
            const queries = teamPage === 'mixed' ? [expect.objectContaining({ ...savedQuery, status: 'draft' })] : [];
            const cursor = teamPage === 'mixed' ? { nextCursor: 'more-queries' } : {};
            const partial = teamPage !== 'empty' ? { unavailable: true } : {};
            const completeness = teamPage === 'empty'
                ? { complete: true }
                : { complete: false, reason: 'transport_unproven' };
            await expect.soft(kit.invokeAction(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { teamId }, person))
                .resolves.toEqual({ queries, ...cursor, ...partial });
            await expect(kit.invokeAction(listTargets, { scope: { kind: 'catalog', teamId, content: 'savedQueries' } }, person))
                .resolves.toEqual({ targets: [], savedQueries: queries, completeness, ...cursor });
        } finally { await kit.dispose(); }
    });

    it('refuses a mismatched exact read and omits that row from the shared query page', async () => {
        const { kit, diagnostic } = await fixture({ queryGrant: 'view', connectionGrant: 'view', status: 'verified', contentOwner: 'forged-owner', certifier: 'forged-owner' });
        try {
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, savedQuery, person))
                .rejects.toMatchObject({ code: 'database_saved_query_revision_unavailable' });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { teamId }, person))
                .resolves.toMatchObject({ queries: [{ ...goodQuery, status: 'draft' }], nextCursor: 'more-queries' });
            expect(diagnostic).toHaveBeenCalledExactlyOnceWith({
                severity: 'warning', code: 'database_saved_query_revision_unavailable',
                details: { ownerAccountId: installedAccountId, rowId: savedQuery.rowId },
            });
        } finally { await kit.dispose(); }
    });

    it.each(['missing-origin', 'owner-mismatch'] as const)('omits a shared connection with %s and lists the valid sibling', async malformedConnection => {
        const { kit, diagnostic } = await fixture({ queryGrant: 'view', connectionGrant: 'view', malformedConnection });
        try {
            await expect(kit.invokeAction(listTargets, { scope: { kind: 'catalog', teamId, projectKey: 'project' } }, person))
                .resolves.toMatchObject({
                    targets: [{ target: { kind: 'connection', ...connectionRef }, placement: { accountId: installedAccountId } }],
                    completeness: { complete: false, reason: 'page' }, nextCursor: 'more-connections',
                });
            expect(diagnostic).toHaveBeenCalledExactlyOnceWith({
                severity: 'warning', code: 'database_target_unavailable',
                details: { ownerAccountId: installedAccountId, rowId: 'malformed-connection' },
            });
        } finally { await kit.dispose(); }
    });

    it('projects verification on the Home-attested owner record without a certifier identity', async () => {
        const { kit } = await fixture({ queryGrant: 'view', connectionGrant: 'view', status: 'verified' });
        try {
            const result = await kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, savedQuery, session);
            expect(result).toMatchObject({ status: 'verified', ownerAccountId: installedAccountId });
            expect(result).not.toHaveProperty('certification');
            expect(result).not.toHaveProperty('byAccountId');
        } finally { await kit.dispose(); }
    });

    it('lets an admitted editor Verify and Deprecate, binding each event to the executable content and requester', async () => {
        const { kit, queryRows, admissionOrder } = await fixture({ queryGrant: 'edit', connectionGrant: 'edit' });
        try {
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, savedQuery, editor))
                .resolves.toMatchObject({ ...savedQuery, access: 'edit', status: 'verified' });
            expect(admissionOrder).toEqual(['query', 'connection']);
            const verified = await queryRows.get(savedQuery.rowId);
            if (!verified) throw new Error('Expected the verified revision');
            expect(verified.value.events).toEqual([{
                kind: 'verified', contentDigest: computeSavedDatabaseQueryContentDigestV1(verified.value.body),
                byAccountId: editorAccountId, at: expect.any(Number),
            }]);
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { teamId }, editor))
                .resolves.toMatchObject({ queries: [{ ...savedQuery, access: 'edit', status: 'verified' }] });
            const amended = { ...verified.value.body, sql: 'SELECT 17 AS value' };
            await queryRows.put({ ...verified.value, ...projectSavedDatabaseQueryConnection(amended), body: amended }, { expectedRevision: verified.revision });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, savedQuery, editor))
                .resolves.toMatchObject({ ...savedQuery, access: 'edit', status: 'draft', sql: amended.sql });

            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, savedQuery, editor))
                .resolves.toMatchObject({ ...savedQuery, access: 'edit', status: 'deprecated' });
            const deprecated = await queryRows.get(savedQuery.rowId);
            expect(deprecated?.value).toMatchObject({
                body: amended, events: [...verified.value.events, {
                    kind: 'deprecated', contentDigest: computeSavedDatabaseQueryContentDigestV1(amended),
                    byAccountId: editorAccountId, at: expect.any(Number),
                }],
            });
        } finally { await kit.dispose(); }
    });

    it('shows a viewer their read access and refuses Verify and Deprecate even with an editable connection', async () => {
        const { kit, queryRows, admissionOrder } = await fixture({ queryGrant: 'view', connectionGrant: 'edit' });
        try {
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, savedQuery, person))
                .resolves.toMatchObject({ ...savedQuery, access: 'view', status: 'draft' });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, savedQuery, person))
                .rejects.toMatchObject({ code: 'collection_unavailable' });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, savedQuery, person))
                .rejects.toMatchObject({ code: 'collection_unavailable' });
            expect(admissionOrder).toEqual(['query', 'query', 'query']);
            expect((await queryRows.get(savedQuery.rowId))?.value.events).toEqual([]);
        } finally { await kit.dispose(); }
    });

    it.each(['draft', 'verified', 'deprecated'] as const)('preserves P3 refusal for a different Account Session with a %s query grant', async status => {
        const { kit, admissionOrder, readSavedSecret } = await fixture({
            queryGrant: 'view', connectionGrant: 'view', agentAccess: 'none', status: status === 'draft' ? undefined : status,
        });
        try {
            await expect(kit.invokeAction(run, statement, session)).rejects.toMatchObject({ code: 'database_agent_access_none' });
            expect(admissionOrder).toEqual(['query', 'connection']);
            expect(readSavedSecret).not.toHaveBeenCalled();
        } finally { await kit.dispose(); }
    });

    it('refuses a person with a query grant and no connection grant before acquiring a secret', async () => {
        const { kit, admissionOrder, readSavedSecret } = await fixture({ queryGrant: 'view', connectionGrant: false, status: 'verified' });
        try {
            await expect(kit.invokeAction(run, statement, person)).rejects.toMatchObject({ code: 'database_connection_not_shared' });
            expect(admissionOrder).toEqual(['query', 'connection']);
            expect(readSavedSecret).not.toHaveBeenCalled();
        } finally { await kit.dispose(); }
    });

    it.each([person, session])('refuses a viewer with only a connection grant before any connection work', async invocation => {
        const { kit, admissionOrder, readSavedSecret } = await fixture({ queryGrant: false, connectionGrant: 'view', status: 'verified' });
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
        const { kit, readSavedSecret } = await fixture({ queryGrant: 'view', connectionGrant: 'view', secretValue: pathToFileURL(path).href });
        try {
            await expect(kit.invokeAction(run, statement, session)).resolves.toMatchObject({
                ok: true, provenance: { savedQuery, status: 'draft' },
                results: [{ completeness: { complete: false }, rows: [{ cells: [{ type: 'integer', value: '42' }] }] }],
            });
            expect(readSavedSecret).toHaveBeenCalledTimes(1);
        } finally { await kit.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
});
