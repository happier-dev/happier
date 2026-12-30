import { projectSavedDatabaseQueryConnection } from './savedQueryMigrationArtifact.js';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { computeSavedDatabaseQueryContentDigestV1, SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1, SAVED_DATABASE_QUERY_READ_ACTION_V1, SavedDatabaseQueryReadResultV1Schema, SavedDatabaseQueryV1Schema, type SavedDatabaseQueryV1 } from '@happier-dev/database-protocol/v1';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { decideDatabaseAccessV1 } from '@happier-dev/databases';
import type { PluginAccountCollectionDefinition, PluginAccountCollectionForDefinition, PluginAccountCollectionMigration } from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import { PluginAccountCollectionContributionV1Schema, resolvePluginCollectionMigrationChainV1 } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { decodePluginCollectionLogicalRowV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { normalizePluginAccountCollectionContractV1, resolvePluginCollectionContractReadPlanV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { describe, expect, it, vi } from 'vitest';
import {
    SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1,
} from './actionIdsSavedQueries.js';
import { plugin as workbenchPlugin } from './manifest.js';
import { databaseConnections } from './connectionRecords.js';
import { databaseAccountStorageAccess } from './storageAccess.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import {
    readSavedDatabaseQueryAction, savedDatabaseQueries, saveSavedDatabaseQueryAction,
    createVerifySavedDatabaseQueryAction, deprecateSavedDatabaseQueryAction, shareSavedDatabaseQueryAction,
    listSavedDatabaseQueriesAction, type SaveSavedDatabaseQueryResult,
} from './savedQueries.js';

const plugin = definePlugin({
    id: SAVED_DATABASE_QUERY_READ_ACTION_V1.pluginId,
    version: '0.0.0',
    hostAccess: databaseAccountStorageAccess,
    accountCollections: { [savedDatabaseQueries.id]: savedDatabaseQueries },
    actions: {
        [SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1]: readSavedDatabaseQueryAction,
        [SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1]: saveSavedDatabaseQueryAction,
        [SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1]: deprecateSavedDatabaseQueryAction,
        [SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1]: shareSavedDatabaseQueryAction,
        [SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1]: listSavedDatabaseQueriesAction,
    },
});

type QueryCollection = PluginAccountCollectionForDefinition<typeof savedDatabaseQueries>;

function readSavedQueryCollectionDeclaration() {
    return PluginAccountCollectionContributionV1Schema.parse(
        workbenchPlugin.manifest.contributes.accountCollections?.find(collection => collection.id === savedDatabaseQueries.id),
    );
}

async function storeRevision(collection: QueryCollection, value: SavedDatabaseQueryV1) {
    const { certification, deprecatedAtMs, ...body } = value;
    const { connectionRef, sql, parameters } = body;
    const contentDigest = computeSavedDatabaseQueryContentDigestV1({ connectionRef, sql, parameters });
    const events = [
        ...(certification ? [{ kind: 'verified', byAccountId: certification.certifierAccountId, at: certification.certifiedAtMs, contentDigest } as const] : []),
        ...(deprecatedAtMs === undefined ? [] : [{ kind: 'deprecated', byAccountId: body.ownerAccountId, at: deprecatedAtMs, contentDigest } as const]),
    ];
    await collection.put({ rowId: value.rowId, ...projectSavedDatabaseQueryConnection(body), body, events }, { expectedRevision: 'absent' });
}

it('migrates a retained saved-query revision without changing certification or execution content', async () => {
    const declaration = readSavedQueryCollectionDeclaration();
    const chain = resolvePluginCollectionMigrationChainV1({ sourceSchemaVersion: 1,
        targetSchemaVersion: declaration.schemaVersion, readableSchemaVersions: declaration.readableSchemaVersions ?? [],
        migrations: declaration.migrations ?? [] });
    if (!chain?.length) throw new Error('Missing migration chain for the retained revision');
    const body = { ownerAccountId: 'query-owner', rowId: 'report:2', revision: 2, queryId: 'report', label: 'Report',
        connectionRef: { ownerAccountId: 'database-owner', connectionId: 'sales' },
        sql: 'SELECT count(*) FROM orders', parameters: [], visibility: 'private' };
    const legacy = { rowId: body.rowId, body, events: [{ kind: 'verified', byAccountId: 'query-owner', at: 9,
        contentDigest: computeSavedDatabaseQueryContentDigestV1(body) }] };
    let migrated: Parameters<PluginAccountCollectionMigration['migrate']>[0] = legacy;
    for (const { id } of chain) {
        const migration = workbenchPlugin.collectionMigrations[savedDatabaseQueries.id]?.find(step => step.id === id);
        if (!migration) throw new Error(`Missing executable migration ${id}`);
        migrated = await migration.migrate(migrated, { currentRevision: 7 });
    }
    expect(migrated).toEqual({ ...legacy, connectionOwnerAccountId: 'database-owner', connectionId: 'sales' });
    expect(isValidPluginJsonSchemaValue(compilePluginJsonSchema(declaration.schema), migrated)).toBe(true);
});

describe('saved database query sharing Action', () => {
    it('withdraws Team access to every page of revisions and reports Collection failures', async () => {
        const owner = { requesterAccount: { accountId: 'owner' } };
        const member = { requesterAccount: { accountId: 'member' } };
        const team = { kind: 'team', teamId: 'analytics' } as const;
        const group = { kind: 'group', teamId: team.teamId, groupId: 'editors' } as const;
        const direct = { kind: 'account', accountId: 'other-person' } as const;
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: workbenchPlugin.manifest.id,
        });
        type Grant = Awaited<ReturnType<QueryCollection['sharing']['listGrants']>>['grants'][number];
        const grants = new Map<string, Grant[]>();
        let fail = false;
        const withdrawnPages: string[][] = [];
        const scope: QueryCollection = {
            ...collection,
            query: (query, options) => collection.query({ ...query, limit: 1 }, options),
            sharing: {
                ...collection.sharing,
                async setGrant(rowId, { principal, accessLevel }) {
                    const previous = grants.get(rowId) ?? [];
                    grants.set(rowId, [...previous, { principal, accessLevel, createdAt: 0,
                        createdByAccountId: 'owner', display: { name: null } }]);
                    return { changed: true };
                },
                async listGrants(rowId) {
                    return { ownerAccountId: 'owner', access: 'owner', grants: grants.get(rowId) ?? [] };
                },
                async revokeTeamGrants(rowIds: readonly string[]) {
                    withdrawnPages.push([...rowIds]);
                    if (fail && rowIds.includes('report:2')) throw new PluginError({ code: 'collection_unavailable' });
                    let changed = false;
                    for (const rowId of rowIds) {
                        const previous = grants.get(rowId) ?? [];
                        const kept = previous.filter(grant => grant.principal.kind === 'account');
                        grants.set(rowId, kept);
                        changed ||= previous.length !== kept.length;
                    }
                    return { changed };
                },
                async get({ ownerAccountId, rowId }) {
                    const row = ownerAccountId === 'owner' && grants.get(rowId)?.some(({ principal }) => principal.kind !== 'account')
                        ? await collection.get(rowId) : null;
                    if (!row) throw new PluginError({ code: 'collection_unavailable' });
                    return { ...row, ownerAccountId, access: 'view' };
                },
                async sharedWithMe() {
                    const page = await collection.query({ index: 'by-row', order: 'asc' });
                    return { ...page, rows: page.rows.filter(row => grants.get(row.rowId)?.some(({ principal }) => principal.kind !== 'account'))
                        .map(row => ({ ...row, ownerAccountId: 'owner', access: 'view' as const })) };
                },
            },
        };
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection(declared) { return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, scope); },
        };
        const kit = await createPluginTestkit({ manifest: workbenchPlugin.manifest, module: workbenchPlugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        const share = (query: typeof first, audience: typeof team | typeof group) =>
            kit.invokeAction(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, { query, audience }, owner);
        const first = { ownerAccountId: 'owner', rowId: 'report:1', revision: 1 };
        const second = { ...first, rowId: 'report:2', revision: 2 };
        const read = (ref: typeof first, caller = owner) => kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref, caller);
        const listForMember = () => kit.invokeAction(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { teamId: team.teamId }, member);
        const unshare = (caller = owner) => kit.invokeAction(SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1, second, caller);
        try {
            for (const ref of [first, second]) {
                await storeRevision(collection, SavedDatabaseQueryV1Schema.parse({
                    ...ref, queryId: 'report', label: 'Report', sql: `SELECT ${ref.revision}`, parameters: [],
                    visibility: 'private', connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' },
                    certification: { revision: ref.revision, certifierAccountId: 'owner', certifiedAtMs: 1200 },
                }));
            }
            await share(first, team);
            await share(second, group);
            await expect(listForMember()).resolves.toMatchObject({ queries: [first, second] });
            await expect(read(first, member)).resolves.toMatchObject({ access: 'view' });
            await expect(unshare(member)).rejects.toMatchObject({ code: 'database_saved_query_revision_unavailable' });
            await expect(listForMember()).resolves.toMatchObject({ queries: [first, second] });

            fail = true;
            await expect(unshare()).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect(withdrawnPages).toEqual([[first.rowId], [second.rowId]]);
            await expect(read(first, member)).rejects.toMatchObject({ code: 'collection_unavailable' });
            await expect(read(second, member)).resolves.toMatchObject({ access: 'view' });

            fail = false;
            await expect(unshare()).resolves.toEqual({ ok: true, changed: true });
            await expect(unshare()).resolves.toEqual({ ok: true, changed: false });
            for (const ref of [first, second]) {
                await expect(read(ref)).resolves.toMatchObject({ visibility: 'private', status: 'verified' });
                await expect(read(ref, member)).rejects.toMatchObject({ code: 'collection_unavailable' });
            }
            await expect(listForMember()).resolves.toEqual({ queries: [] });

            await share(second, team);
            const row = await collection.get(second.rowId);
            if (!row) throw new Error('Expected the saved revision');
            await scope.sharing.setGrant(second.rowId, { principal: direct, accessLevel: 'view', expectedRevision: row.revision });
            await expect(unshare()).resolves.toEqual({ ok: true, changed: true });
            expect((await scope.sharing.listGrants(second.rowId)).grants).toMatchObject([{ principal: direct }]);
        } finally { await kit.dispose(); }
    });

    it('uses the connection withdrawal approval policy for agents', () => {
        const action = PluginActionContributionV2Schema.parse(workbenchPlugin.manifest.contributes.actions?.find(
            entry => entry.id === SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1,
        ));
        expect(action.dangerLevel).toBe('writesRemote');
        expect(action.surfaces).toContain('agent');
        expect(pluginActionRequiresPresentUserIntent(action, 'agent')).toBe(true);
        expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: false }, 'agent')).toBe(false);
    });

    it('offers agents sharing with approval required by default', () => {
        const action = PluginActionContributionV2Schema.parse(workbenchPlugin.manifest.contributes.actions?.find(
            entry => entry.id === SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1,
        ));
        expect(action.surfaces).toContain('agent');
        expect(action.personOnly).not.toBe(true);
        expect(pluginActionRequiresPresentUserIntent(action, 'agent')).toBe(true);
    });
});

describe('saved database query change Actions', () => {
    it.each([
        SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
        SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1,
    ])('%s takes the person\'s own press as the yes and keeps the agent approval setting', actionId => {
        const action = PluginActionContributionV2Schema.parse(workbenchPlugin.manifest.contributes.actions?.find(
            entry => entry.id === actionId,
        ));

        expect(pluginActionRequiresPresentUserIntent(action, 'ui', undefined, 'present_user')).toBe(false);
        expect(action.surfaces).toContain('agent');
        expect(pluginActionRequiresPresentUserIntent(action, 'agent')).toBe(true);
        expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: false }, 'agent')).toBe(false);
    });
});

describe('saved query choices', () => {
    it('serves distinct pinned revisions for equal labels through the declared options Resource', async () => {
        const optionResourceId = workbenchPlugin.manifest.contributes.inputTypes
            ?.find(type => type.semantic === 'savedDatabaseQuery')?.options?.resource;
        if (typeof optionResourceId !== 'string') throw new Error('Expected the saved query options Resource');
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: workbenchPlugin.manifest.id,
        });
        const accountId = 'owner';
        const refs = [1, 2].map(revision => ({ ownerAccountId: accountId, rowId: `sales:${revision}`, revision }));
        for (const ref of refs) {
            await storeRevision(collection, { ...ref, queryId: 'sales', label: 'Sales',
                connectionRef: { ownerAccountId: accountId, connectionId: 'sales' },
                sql: 'SELECT 1', parameters: [], visibility: 'private' });
        }
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, collection),
        };
        const kit = await createPluginTestkit({ manifest: workbenchPlugin.manifest, module: workbenchPlugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        try {
            const resource = kit.registration('resources', optionResourceId);
            if (!resource) throw new Error('Expected the declared options Resource to be registered');
            const requesterAccount = { accountId };
            const bytes = await resource.read(createTestResourceInvocationContext({ requesterAccount,
                readAction: async (target, input, options) => ({ ok: true,
                    result: await kit.invokeAction(target.localId, input, { surface: 'plugin', requesterAccount, signal: options?.signal }) }),
            }));
            expect(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes))).toEqual({
                options: [...refs].reverse().map(value => ({ value, label: 'Sales', description: `#${value.revision}` })),
            });
        } finally { await kit.dispose(); }
    });
});

describe('saved database query read Action', () => {
    const ref = { ownerAccountId: 'owner', rowId: 'quarterly-sales-v1', revision: 1 };

    it('rereads only the observed saved query revision after a committed row change', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
        });
        const value = SavedDatabaseQueryV1Schema.parse({
            ...ref, queryId: 'quarterly-sales', label: 'Quarterly sales',
            connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' },
            sql: 'select count(*) from sales', parameters: [], visibility: 'private',
        });
        await storeRevision(collection, value);
        const storage: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
                return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, collection);
            },
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account: storage } } });
        const invocation = { requesterAccount: { accountId: ref.ownerAccountId } };
        const action = SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1;
        const rereads: Promise<unknown>[] = [];
        const invalidate = Object.assign(() => {
            rereads.push(kit.invokeAction(action, ref, invocation));
        }, { retire() {} });
        try {
            await expect(kit.invokeAction(action, ref, invocation)).resolves.toMatchObject({ status: 'draft' });
            await expect(kit.observeAction(action, ref, invalidate, {
                requesterAccount: { accountId: 'unrelated-account' }, agentCaller: true, sessionId: 'unrelated-session',
            })).rejects.toMatchObject({ code: 'unavailable' });
            const subscription = await kit.observeAction(action, ref, invalidate, invocation);
            try {
                expect(rereads).toHaveLength(0);
                await storeRevision(collection, { ...value, rowId: 'unrelated-v1' });
                expect(rereads).toHaveLength(0);
                await kit.invokeAction(SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, ref, invocation);
                expect(rereads).toHaveLength(1);
                await expect(rereads[0]).resolves.toMatchObject({ status: 'deprecated' });
            } finally { await subscription.dispose(); }
        } finally { await kit.dispose(); }
    });

    it('matches defaults to their bind slots after moving a saved query to another engine', async () => {
        const pluginId = plugin.manifest.id;
        const { collection: queries } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId });
        const { collection: connections } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId });
        const ownerAccountId = 'owner';
        const sqlite = { ownerAccountId, connectionId: 'local-sales' };
        const postgres = { ownerAccountId, connectionId: 'warehouse-sales' };
        const connectionFields = { label: 'Sales', placement: 'machine', agentAccess: 'none', savedSecretRef: 'opaque-ref' } as const;
        const sqliteRow = await connections.put({ ...connectionFields, ...sqlite, engine: 'sqlite' }, { expectedRevision: 'absent' });
        await connections.put({ ...connectionFields, ...postgres, engine: 'postgresql' }, { expectedRevision: 'absent' });
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Expected requester-bound Collections'); },
            collection(declared) {
                if (Object.is(declared, databaseConnections)) {
                    return resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, { ...connections, sharing: {
                        ...connections.sharing, async get() { throw new PluginError({ code: 'collection_unavailable' }); },
                    } });
                }
                return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, queries);
            },
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        try {
            const requester = { requesterAccount: { accountId: ownerAccountId }, authority: 'present_user', agentCaller: false } as const;
            const fromDefaults = [
                { name: 'region', defaultValue: { type: 'text', value: 'east' } },
                { name: 'period', defaultValue: { type: 'text', value: 'summer' } },
            ];
            const toDefaults = [
                { name: 'team', defaultValue: { type: 'text', value: 'retail' } },
                { name: 'region', defaultValue: { type: 'text', value: 'west' } },
            ];
            const fromSql = 'select ?2 as region, ?3 as period';
            const toSql = 'select $1 as team, $2 as region';
            const save = async (input: Parameters<typeof kit.invokeAction>[1]) => {
                const { ownerAccountId, rowId, revision } = await kit.invokeAction(
                    SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, input, requester,
                ) as SaveSavedDatabaseQueryResult;
                return { ownerAccountId, rowId, revision };
            };
            const from = await save({ label: 'Sales', connectionRef: sqlite, sql: fromSql, parameters: fromDefaults });
            const to = await save({ previous: from, label: 'Sales', connectionRef: postgres, sql: toSql, parameters: toDefaults });
            const reopen = async (input: Parameters<typeof kit.invokeAction>[1]) => SavedDatabaseQueryReadResultV1Schema.parse(
                await kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, input, requester),
            );
            const previous = await reopen(from);
            expect(previous).toMatchObject({ connectionRef: sqlite, sql: fromSql, parameters: fromDefaults });
            expect(await reopen(to)).toMatchObject({ connectionRef: postgres, sql: toSql, parameters: toDefaults, queryId: previous.queryId, revision: 2 });
            const comparison = { chartParametersFrom: from, chartParametersTo: to };
            expect(await reopen(comparison)).toMatchObject({ parameters: toDefaults, chartParameterSources: [null, 0] });

            await connections.delete(sqlite.connectionId, { expectedRevision: sqliteRow.revision });
            expect(await reopen(comparison)).toMatchObject({ parameters: toDefaults, chartParameterSources: [null, null] });

            // A colleague's connection that is no longer shared answers a refusal, never an absence.
            const colleague = { ownerAccountId: 'colleague', connectionId: 'their-sales' };
            const theirs = await save({ label: 'Their sales', connectionRef: colleague, sql: fromSql, parameters: fromDefaults });
            expect(await reopen({ chartParametersFrom: theirs, chartParametersTo: to }))
                .toMatchObject({ parameters: toDefaults, chartParameterSources: [null, null] });
        } finally {
            await kit.dispose();
        }
    });

    it('saves an executable edit as a Draft without modifying the Verified revision', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
        });
        const saved = SavedDatabaseQueryV1Schema.parse({
            ...ref, queryId: 'quarterly-sales', label: 'Quarterly sales',
            connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' },
            sql: 'select count(*) from sales', parameters: [], visibility: 'private',
            certification: { revision: 1, certifierAccountId: 'owner', certifiedAtMs: 1200 },
        });
        await storeRevision(collection, saved);
        const original = await collection.get(ref.rowId);
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
                return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, collection);
            },
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        try {
            const owner = { requesterAccount: { accountId: 'owner' } };
            const rename = await kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                previous: ref, label: 'Regional sales', connectionRef: saved.connectionRef,
                sql: saved.sql, parameters: [],
            }, owner);
            expect(rename).toMatchObject({ ...ref, label: 'Regional sales', status: 'verified' });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref, owner))
                .resolves.toMatchObject({ ...ref, label: 'Regional sales', status: 'verified', sql: saved.sql });
            const result = await kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                previous: ref, label: 'Regional sales', connectionRef: saved.connectionRef,
                sql: 'select count(*) from sales where cancelled = false', parameters: [],
            }, owner);
            expect(result).toMatchObject({ revision: 2, status: 'draft' });
            // The earlier revision keeps its content and certification; it only learns that its SQL was replaced.
            await expect(collection.get(ref.rowId)).resolves.toMatchObject({
                value: { ...original?.value, body: { ...original?.value.body, label: 'Regional sales' },
                    [SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]: true },
            });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref, { requesterAccount: { accountId: 'owner' } }))
                .resolves.toMatchObject({ status: 'verified', sql: saved.sql });
        } finally {
            await kit.dispose();
        }
    });

    it('keeps an identical Verified executable after a stale save and retires it after a real edit', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
        });
        const owner = { requesterAccount: { accountId: 'owner' } };
        const definition = { label: 'Sales', connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' }, parameters: [] };
        const first = { ownerAccountId: 'owner', rowId: 'sales:1', revision: 1 };
        const verified = { ...first, rowId: 'sales:2', revision: 2 };
        await storeRevision(collection, { ...definition, ...first, queryId: 'sales', sql: 'SELECT 1', visibility: 'private' });
        await storeRevision(collection, { ...definition, ...verified, queryId: 'sales', sql: 'SELECT 2', visibility: 'private',
            certification: { revision: 2, certifierAccountId: 'owner', certifiedAtMs: 1200 } });
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, collection),
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        const save = async (previous: typeof first, sql: string, label: string) => SavedDatabaseQueryReadResultV1Schema.parse(
            await kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { ...definition, previous, sql, label }, owner));
        const superseded = async (rowId: string) => (await collection.get(rowId))?.value[SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1];
        try {
            const renamed = await save(verified, 'SELECT 2', 'Regional sales');
            expect(renamed).toMatchObject({ ...verified, label: 'Regional sales', status: 'verified' });
            const draft = await save(first, 'SELECT 2', 'Sales draft');
            expect(draft).toMatchObject({ revision: 3, status: 'draft', contentDigest: renamed.contentDigest });
            expect.soft(await superseded(verified.rowId)).toBeUndefined();
            // The same stale tab saving again gets that draft back.
            await expect(save(first, 'SELECT 2', 'Sales draft')).resolves.toEqual(draft);
            expect((await collection.query({ index: 'by-row', order: 'asc' })).rows).toHaveLength(3);

            const next = await save({ ...first, rowId: draft.rowId, revision: draft.revision }, 'SELECT 3', draft.label);
            expect(next).toMatchObject({ revision: 4, status: 'draft' });
            expect(await superseded(verified.rowId)).toBe(true);
            expect(await superseded(draft.rowId)).toBe(true);
            expect(await superseded(first.rowId)).toBeUndefined();
        } finally { await kit.dispose(); }
    });

    it('reads one Collection page for a save whether it supersedes 2 or 20 equal labels', async () => {
        const reads = [];
        for (const count of [2, 20]) {
            const { collection } = createWorkbenchAccountCollectionFixture({
                definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
            });
            const definition = { label: 'Sales', connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' }, parameters: [] };
            for (let revision = 1; revision <= count; revision++) {
                await storeRevision(collection, { ...definition, label: `Sales ${revision}`, ownerAccountId: 'owner',
                    queryId: 'sales', rowId: `sales:${revision}`, revision, sql: 'SELECT 1', visibility: 'private' });
            }
            const scope = { ...collection, get: vi.fn(collection.get), query: vi.fn(collection.query) };
            const account: PluginAccountStorageScope = {
                get kv(): never { throw new Error('Saved queries must not read account KV'); },
                collection: declared => resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, scope),
            };
            const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
                services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
            try {
                await expect(kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                    ...definition, previous: { ownerAccountId: 'owner', rowId: `sales:${count}`, revision: count }, sql: 'SELECT 2',
                }, { requesterAccount: { accountId: 'owner' } })).resolves.toMatchObject({ revision: count + 1, status: 'draft' });
                reads.push({ point: scope.get.mock.calls.length, pages: scope.query.mock.calls.length });
                await expect(collection.get('sales:1')).resolves.toMatchObject({
                    value: { [SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]: true },
                });
            } finally { await kit.dispose(); }
        }
        expect(reads).toEqual([{ point: 1, pages: 1 }, { point: 1, pages: 1 }]);
    });

    it.each([99, 100])('settles an executable edit atomically after %s retained label revisions', async count => {
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
        });
        const owner = { requesterAccount: { accountId: 'owner' } };
        const definition = { connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' },
            sql: 'SELECT 1', parameters: [] };
        for (let revision = 1; revision <= count; revision++) {
            await storeRevision(collection, { ...definition, ownerAccountId: 'owner',
                queryId: 'sales', rowId: `sales:${revision}`, revision, label: `Sales ${revision}`, visibility: 'private' });
        }
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, collection),
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        try {
            const previous = { ownerAccountId: 'owner', rowId: `sales:${count}`, revision: count };
            const edit = kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                ...definition, previous, label: 'New sales name', sql: 'SELECT 2',
            }, owner);
            if (count === 99) {
                await expect(edit).resolves.toMatchObject({ revision: 100, status: 'draft' });
                await expect(collection.get('sales:1')).resolves.toMatchObject({
                    value: { [SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]: true },
                });
            } else {
                await expect(edit).rejects.toMatchObject({ code: 'plugin_collection_invalid_value' });
                expect(await collection.get('sales:101')).toBeNull();
                const original = await collection.get('sales:1');
                expect(original?.value[SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]).toBeUndefined();
            }
        } finally { await kit.dispose(); }
    });

    it('deletes every revision of the owner\'s query and nothing else, and refuses another Account', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: workbenchPlugin.manifest.id,
        });
        let renameElsewhere: (() => Promise<unknown>) | undefined;
        const client: QueryCollection = { ...collection, query: async (query, options) => {
            const page = await collection.query(query, options);
            await renameElsewhere?.();
            return page;
        } };
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
                return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, client);
            },
        };
        const kit = await createPluginTestkit({ manifest: workbenchPlugin.manifest, module: workbenchPlugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        const owner = { requesterAccount: { accountId: 'owner' } };
        const save = async (label: string, sql: string, previous?: { ownerAccountId: string; rowId: string; revision: number }) => SavedDatabaseQueryReadResultV1Schema.parse(
            await kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { label, sql, parameters: [],
                connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' }, ...(previous ? { previous } : {}) }, owner));
        const refOf = (query: { ownerAccountId: string; rowId: string; revision: number }) => (
            { ownerAccountId: query.ownerAccountId, rowId: query.rowId, revision: query.revision });
        try {
            const first = await save('Sales', 'select 1');
            const second = await save('Sales', 'select 2', refOf(first));
            const kept = await save('Orders', 'select 3');

            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1, refOf(first), {
                requesterAccount: { accountId: 'viewer' },
            })).rejects.toMatchObject({ code: 'database_saved_query_revision_unavailable' });
            await expect(collection.get(second.rowId)).resolves.not.toBeNull();

            // Another tab renames the newest revision between the read and the delete: nothing goes, and the same press works again.
            renameElsewhere = async () => {
                renameElsewhere = undefined;
                const row = (await collection.get(second.rowId))!;
                await collection.put({ ...row.value, body: { ...row.value.body, label: 'Sales 2026' } }, { expectedRevision: row.revision });
            };
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1, refOf(first), owner))
                .rejects.toMatchObject({ code: 'plugin_collection_conflict' });
            await expect(collection.get(first.rowId)).resolves.not.toBeNull();

            // The Console may still hold an earlier revision; the query goes as a whole.
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1, refOf(first), owner)).resolves.toEqual({ ok: true });
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, {}, owner))
                .resolves.toMatchObject({ queries: [{ rowId: kept.rowId }] });
        } finally {
            await kit.dispose();
        }
    });

    it('grants the Team the revision that Save settled without fetching the SQL again', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
        const get = vi.fn(collection.get);
        const grants: { rowId: string; expectedRevision: number; actualRevision: number }[] = [];
        const appliedGrants = new Map<string, Awaited<ReturnType<QueryCollection['sharing']['listGrants']>>['grants'][number]>();
        let renameBeforeGrant = false;
        const setGrant: QueryCollection['sharing']['setGrant'] = async (rowId, { principal, accessLevel, expectedRevision }) => {
            const row = await collection.get(rowId);
            if (!row) throw new Error('The grant addressed an absent row');
            const current = renameBeforeGrant
                ? await collection.put({ ...row.value, body: { ...row.value.body, label: 'Concurrent label' } }, { expectedRevision: row.revision })
                : row;
            expect(principal).toEqual({ kind: 'team', teamId: 'analytics' });
            grants.push({ rowId, expectedRevision, actualRevision: current.revision });
            if (expectedRevision !== current.revision) throw new PluginError({ code: 'plugin_collection_conflict' });
            appliedGrants.set(rowId, { principal, accessLevel, createdByAccountId: 'owner', createdAt: 0, display: { name: null } });
            return { changed: true };
        };
        const shared: QueryCollection = { ...collection, get, sharing: { ...collection.sharing, setGrant,
            async listGrants(rowId) {
                const grant = appliedGrants.get(rowId);
                return { ownerAccountId: 'owner', access: 'owner', grants: grant ? [grant] : [] };
            },
        } };
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, shared),
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        const person = { requesterAccount: { accountId: 'owner' }, authority: 'present_user', agentCaller: false } as const;
        const audience = { kind: 'team', teamId: 'analytics' } as const;
        const save = async (label: string, previous?: { ownerAccountId: string; rowId: string; revision: number }, sql = 'select 1') =>
            await kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                label, sql, parameters: [], connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' },
                audience, ...(previous ? { previous } : {}),
            }, person) as SaveSavedDatabaseQueryResult;
        try {
            const reads: number[] = [];
            const first = await save('Sales');
            const ref = { ownerAccountId: first.ownerAccountId, rowId: first.rowId, revision: first.revision };
            reads.push(get.mock.calls.length);
            const renamed = await save('Daily sales', ref);
            reads.push(get.mock.calls.length);
            const unchanged = await save('Daily sales', ref);
            reads.push(get.mock.calls.length);
            const edited = await save('Daily sales', ref, 'select 2');
            reads.push(get.mock.calls.length);
            renameBeforeGrant = true;
            const editedRef = { ownerAccountId: edited.ownerAccountId, rowId: edited.rowId, revision: edited.revision };
            const conflicted = await save('Weekly sales', editedRef, 'select 2');
            reads.push(get.mock.calls.length);
            renameBeforeGrant = false;
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, { query: editedRef, audience }, person))
                .resolves.toEqual({ ok: true });
            reads.push(get.mock.calls.length);
            for (const result of [first, renamed, unchanged, edited]) {
                expect(result).toMatchObject({ visibility: 'shared', shareApplied: true });
            }
            expect(conflicted).toMatchObject({ rowId: edited.rowId, visibility: 'shared', shareApplied: false });
            expect(grants).toEqual([
                { rowId: first.rowId, expectedRevision: 1, actualRevision: 1 },
                { rowId: first.rowId, expectedRevision: 2, actualRevision: 2 },
                { rowId: first.rowId, expectedRevision: 2, actualRevision: 2 },
                { rowId: edited.rowId, expectedRevision: 1, actualRevision: 1 },
                { rowId: edited.rowId, expectedRevision: 2, actualRevision: 3 },
                { rowId: edited.rowId, expectedRevision: 3, actualRevision: 3 },
            ]);
            expect(reads.map((count, index) => count - (reads[index - 1] ?? 0))).toEqual([0, 1, 1, 1, 1, 1]);
        } finally { await kit.dispose(); }
    });

    it('reports the current Team grants for one owner revision independently of the requested share', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
        const analytics = { kind: 'team', teamId: 'analytics' } as const;
        const finance = { kind: 'team', teamId: 'finance' } as const;
        type Grant = Awaited<ReturnType<QueryCollection['sharing']['listGrants']>>['grants'][number];
        const grants = new Map<string, Grant>();
        const listGrants = vi.fn<QueryCollection['sharing']['listGrants']>(async rowId => {
            const grant = grants.get(rowId);
            return { ownerAccountId: 'owner', access: 'owner', grants: grant ? [grant] : [] };
        });
        const scoped: QueryCollection = { ...collection, sharing: { ...collection.sharing, listGrants,
            async setGrant(rowId, { principal, accessLevel }) {
                if (principal.kind === 'team' && principal.teamId === finance.teamId)
                    throw new PluginError({ code: 'collection_unavailable' });
                grants.set(rowId, { principal, accessLevel, createdByAccountId: 'owner', createdAt: 0, display: { name: null } });
                return { changed: true };
            },
            async revokeGrant(rowId, { principal }) {
                return { changed: principal.kind === 'team' && principal.teamId === analytics.teamId && grants.delete(rowId) };
            },
        } };
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, scoped),
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        const owner = { requesterAccount: { accountId: 'owner' }, authority: 'present_user', agentCaller: false } as const;
        const input = { label: 'Daily sales', sql: 'select 1', parameters: [],
            connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' } };
        try {
            const saved = SavedDatabaseQueryReadResultV1Schema.parse(await kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, input, owner));
            const query = { ownerAccountId: saved.ownerAccountId, rowId: saved.rowId, revision: saved.revision };
            const read = () => kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, query, owner);
            const rename = (label: string, audience?: typeof finance) => kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                ...input, previous: query, label, ...(audience ? { audience } : {}),
            }, owner);
            expect.soft(saved).toMatchObject({ visibility: 'private' });
            await kit.invokeAction(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, { query, audience: analytics }, owner);
            expect.soft(await read()).toMatchObject({ visibility: 'shared' });
            const listed = await kit.invokeAction(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, {}, owner);
            expect.soft(listed).toMatchObject({ queries: [{ rowId: query.rowId }] });
            expect.soft(listed).not.toHaveProperty('queries.0.visibility');
            expect.soft(await rename('Sales')).toMatchObject({ rowId: query.rowId, visibility: 'shared' });
            const failedShare = await rename('Weekly sales', finance);
            expect.soft(failedShare).toMatchObject({ rowId: query.rowId, visibility: 'shared', shareApplied: false });
            const saveResultSchema = plugin.manifest.contributes.actions?.find(
                action => action.id === SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
            )?.resultSchema;
            if (!saveResultSchema) throw new Error('Expected the declared Save result schema');
            expect.soft(isValidPluginJsonSchemaValue(compilePluginJsonSchema(saveResultSchema), failedShare)).toBe(true);
            await scoped.sharing.revokeGrant(query.rowId, { principal: analytics });
            expect.soft(await read()).toMatchObject({ visibility: 'private' });
            listGrants.mockRejectedValueOnce(new PluginError({ code: 'collection_unavailable' }));
            const unavailable = await read();
            expect.soft(unavailable).toMatchObject({ rowId: query.rowId, sql: input.sql });
            expect.soft(unavailable).not.toHaveProperty('visibility');
            expect.soft(listGrants.mock.calls.map(([rowId]) => rowId)).toEqual(Array(6).fill(query.rowId));
        } finally { await kit.dispose(); }
    });

    it('writes nothing when an agent names a Team while saving; sharing keeps its own approval', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
        const setGrant = vi.fn();
        const shared = { ...collection, sharing: { ...collection.sharing, setGrant } };
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, shared),
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
        try {
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                label: 'Sales', connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' }, sql: 'select 1', parameters: [],
                audience: { kind: 'team', teamId: 'team-analytics' },
            }, { requesterAccount: { accountId: 'owner' }, agentCaller: true, authority: 'present_user' }))
                .rejects.toMatchObject({ code: 'database_saved_query_share_separately' });
            expect(setGrant).not.toHaveBeenCalled();
            await expect(collection.query({ index: 'by-row', order: 'asc' })).resolves.toMatchObject({ rows: [] });
        } finally {
            await kit.dispose();
        }
    });

    it('reads an exact Team-shared definition for the admitted requester and refuses an unrelated Account', async () => {
        const { collection: owner } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
        const value = SavedDatabaseQueryV1Schema.parse({ ...ref, queryId: 'quarterly-sales', label: 'Quarterly sales',
            connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' },
            sql: 'select $1 /* résumé */', parameters: [{ name: 'city', defaultValue: { type: 'text', value: 'Montréal' } }], visibility: 'shared',
            certification: { revision: 1, certifierAccountId: 'owner', certifiedAtMs: 1200 },
        });
        const contentDigest = 'f8e95d443bf3f84aed5f6e34c51d2e96a398ac1ebb4e0ee7aef877eb4fdf90b6';
        await storeRevision(owner, value);
        const corrected = { ...value, rowId: 'quarterly-sales:2', revision: 2, visibility: 'private' as const,
            sql: 'SELECT 17', parameters: [], certification: { ...value.certification!, revision: 2 } };
        await storeRevision(owner, corrected);
        const teamGrants = new Map<string, string>();
        const repair = { preferLatestVerifiedFor: ref };
        const invoke = async (
            accountId: string, agentCaller: boolean,
            action: typeof SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1 | typeof SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
            input: typeof ref | typeof repair | { teamId: string },
        ) => {
            const { collection } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
            const account: PluginAccountStorageScope = {
                get kv(): never { throw new Error('Saved queries must not read account KV'); },
                collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
                    const scope = { ...collection, sharing: { ...collection.sharing,
                        async get(address: { ownerAccountId: string; rowId: string }) {
                            // The Account Collection transport supplies only the Team reader's granted row.
                            const admitted = accountId === 'viewer' && teamGrants.get(address.rowId) === 'analytics'
                                && address.ownerAccountId === ref.ownerAccountId ? await owner.get(address.rowId) : null;
                            if (!admitted) throw new PluginError({ code: 'collection_unavailable' });
                            return { ...admitted, ownerAccountId: ref.ownerAccountId, access: 'view' as const };
                        },
                        async sharedWithMe({ query }: Parameters<typeof collection.sharing.sharedWithMe>[0] = {}) {
                            const page = await owner.query(query ?? { index: 'by-row', order: 'asc' });
                            return { ...page, rows: page.rows.flatMap(row =>
                                accountId === 'viewer' && teamGrants.get(row.rowId) === 'analytics'
                                    ? [{ ...row, ownerAccountId: ref.ownerAccountId, access: 'view' as const }] : []) };
                        },
                    } };
                    return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, scope);
                },
            };
            const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
                services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
            try {
                return await kit.invokeAction(action, input, {
                    requesterAccount: { accountId }, agentCaller, ...(agentCaller ? { sessionId: 'query-session', authority: 'present_user' as const } : {}),
                });
            } finally { await kit.dispose(); }
        };
        const read = (accountId: string, agentCaller: boolean, input: typeof ref | typeof repair = ref) =>
            invoke(accountId, agentCaller, SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, input);
        await expect(read('viewer', false)).rejects.toMatchObject({ code: 'collection_unavailable' });
        const ownerStorage: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Saved queries must not read account KV'); },
            collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
                const scope: QueryCollection = { ...owner, sharing: { ...owner.sharing,
                    async setGrant(rowId, grant) {
                        expect(grant.accessLevel).toBe('view');
                        expect(grant.principal).toEqual({ kind: 'team', teamId: 'analytics' });
                        expect(grant.expectedRevision).toEqual((await owner.get(rowId))?.revision);
                        teamGrants.set(rowId, 'analytics');
                        return { changed: true };
                    },
                } };
                return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, scope);
            },
        };
        const ownerKit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: { ...createMemoryDaemonStorageFixture().storage, account: ownerStorage } } });
        try {
            await expect(ownerKit.invokeAction(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, {
                query: ref, audience: { kind: 'team', teamId: 'analytics' },
            }, { requesterAccount: { accountId: 'owner' } })).resolves.toEqual({ ok: true });
            await expect(read('viewer', false)).resolves.toMatchObject({ ...ref, status: 'verified', sql: value.sql, contentDigest });
            await expect(read('viewer', true)).resolves.toMatchObject({ ...ref, status: 'verified' });
            await expect(invoke('viewer', false, SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { teamId: 'analytics' }))
                .resolves.toMatchObject({ queries: [{ ...ref, access: 'view', visibility: 'shared' }] });
            await expect(read('unrelated', false)).rejects.toMatchObject({ code: 'collection_unavailable' });
            await expect(read('unrelated', false, repair)).rejects.toMatchObject({ code: 'collection_unavailable' });
            await expect(read('viewer', false, repair)).resolves.toMatchObject({ ...ref });
            await ownerKit.invokeAction(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, {
                query: { ownerAccountId: corrected.ownerAccountId, rowId: corrected.rowId, revision: corrected.revision },
                audience: { kind: 'team', teamId: 'analytics' },
            }, { requesterAccount: { accountId: 'owner' } });
            await expect(read('viewer', false, repair)).resolves.toMatchObject({
                rowId: corrected.rowId, revision: 2, status: 'verified', access: 'view', visibility: 'shared',
            });
            await ownerKit.invokeAction(SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, ref, { requesterAccount: { accountId: 'owner' } });
            await expect(read('viewer', false)).resolves.toMatchObject({ ...ref, status: 'deprecated', contentDigest });
            const row = await owner.get(ref.rowId);
            if (!row) throw new Error('Expected the saved revision');
            const { certification: _certification, ...rewritten } = value;
            await owner.put({ ...row.value, body: { ...rewritten, sql: 'SELECT 17' } }, { expectedRevision: row.revision });
            const changedDigest = computeSavedDatabaseQueryContentDigestV1({
                connectionRef: value.connectionRef, sql: 'SELECT 17', parameters: value.parameters,
            });
            expect(changedDigest).not.toBe(contentDigest);
            await expect(read('viewer', false)).resolves.toMatchObject({ ...ref, status: 'draft', sql: 'SELECT 17', contentDigest: changedDigest });
        } finally { await ownerKit.dispose(); }
    });

    it('requires admitted account storage even on the installed Machine', async () => {
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { storage: createMemoryDaemonStorageFixture().storage } });
        try {
            await expect(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref, {
                requesterAccount: { accountId: 'viewer' },
            })).rejects.toMatchObject({ code: 'database_saved_queries_unavailable' });
        } finally {
            await kit.dispose();
        }
    });

    it('appends owner certification after one P3 admission and leaves the executable row unchanged', async () => {
        const definition = SavedDatabaseQueryV1Schema.parse({
            ...ref, queryId: 'quarterly-sales', label: 'Quarterly sales',
            connectionRef: { ownerAccountId: 'owner', connectionId: 'sales' },
            sql: 'select count(*) from sales', parameters: [], visibility: 'shared',
        });
        const { collection, control } = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
        });
        await storeRevision(collection, definition);
        const viewerStorage = createWorkbenchAccountCollectionFixture({
            definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
        }).collection;
        let mayWrite = false;
        const admissions: string[] = [];
        const verifyPlugin = definePlugin({ id: plugin.manifest.id, version: plugin.manifest.version, hostAccess: databaseAccountStorageAccess,
            accountCollections: { [savedDatabaseQueries.id]: savedDatabaseQueries }, actions: {
                [SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1]: readSavedDatabaseQueryAction,
                [SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1]: createVerifySavedDatabaseQueryAction(async (connectionRef, context) => {
                    admissions.push(context.requesterAccount!.accountId);
                    expect(connectionRef).toEqual(definition.connectionRef);
                    const decision = decideDatabaseAccessV1({ person: { mayWrite, editingOff: false },
                        requester: 'person', agentAccess: 'read', operation: 'write' });
                    if (!decision.ok) throw new PluginError({ code: decision.refusal });
                }),
            },
        });
        const kit = await createPluginTestkit({ manifest: verifyPlugin.manifest, module: verifyPlugin });
        const invoke = (accountId: string, action: string = SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1) => {
            const account: PluginAccountStorageScope = {
                get kv(): never { throw new Error('Verification must not read account KV'); },
                collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
                    return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, (accountId === 'owner' ? collection : viewerStorage));
                },
            };
            return kit.invokeAction(action, ref, {
                requesterAccount: { accountId },
                services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } },
            });
        };
        try {
            await expect(invoke('viewer')).rejects.toMatchObject({ code: 'unavailable' });
            expect(admissions).toEqual([]);
            await expect(invoke('owner')).rejects.toMatchObject({ code: 'database_not_an_editor' });
            expect(admissions).toEqual(['owner']);
            mayWrite = true;
            expect(control.inspect(ref.rowId)).toEqual({ revision: 1, deleted: false });
            await expect(invoke('owner')).resolves.toMatchObject({ ...ref, status: 'verified' });
            expect(admissions).toEqual(['owner', 'owner']);
            expect(control.inspect(ref.rowId)).toEqual({ revision: 2, deleted: false });
            await expect(collection.get(ref.rowId)).resolves.toMatchObject({ value: {
                body: definition, events: [{ kind: 'verified', byAccountId: 'owner', at: expect.any(Number), contentDigest: expect.any(String) }],
            } });
            await expect(invoke('owner', SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1))
                .resolves.toMatchObject({ ...ref, access: 'owner', status: 'verified', sql: definition.sql });
        } finally {
            await kit.dispose();
        }
    });

});

it('returns only revisions for the requested connection while keeping account-wide listing', async () => {
    const { collection } = createWorkbenchAccountCollectionFixture({
        definition: savedDatabaseQueries, pluginId: plugin.manifest.id,
    });
    const connectionRef = { ownerAccountId: 'owner', connectionId: 'sales' };
    const value = SavedDatabaseQueryV1Schema.parse({
        ownerAccountId: 'owner', rowId: 'sales-v1', revision: 1, queryId: 'sales', label: 'Sales',
        connectionRef, sql: 'select count(*) from sales', parameters: [], visibility: 'private',
    });
    await storeRevision(collection, value);
    await storeRevision(collection, { ...value, rowId: 'inventory-v1', queryId: 'inventory',
        connectionRef: { ...connectionRef, connectionId: 'inventory' } });
    await storeRevision(collection, { ...value, rowId: 'shared-sales-v1', queryId: 'shared-sales',
        connectionRef: { ...connectionRef, ownerAccountId: 'another-owner' } });
    const rowsRead: number[] = [];
    const observed: QueryCollection = {
        ...collection,
        async query(input, options) {
            const page = await collection.query(input, options);
            rowsRead.push(page.rows.length);
            return page;
        },
    };
    const storage: PluginAccountStorageScope = {
        get kv(): never { throw new Error('Saved queries must not read account KV'); },
        collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
            return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, observed);
        },
    };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
        services: { storage: { ...createMemoryDaemonStorageFixture().storage, account: storage } } });
    try {
        const action = SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1;
        const request = { requesterAccount: { accountId: value.ownerAccountId } };
        await expect(kit.invokeAction(action, {}, request)).resolves.toMatchObject({ queries: [expect.anything(), expect.anything(), expect.anything()] });
        await expect(kit.invokeAction(action, { connectionRef }, request)).resolves.toMatchObject({
            queries: [{ rowId: value.rowId }],
        });
        expect(rowsRead).toEqual([3, 1]);
    } finally { await kit.dispose(); }
});

it('reads retained v1 Team revisions through the scoped list and exact Action', async () => {
    const declaration = readSavedQueryCollectionDeclaration();
    const pluginId = plugin.manifest.id;
    const requested = normalizePluginAccountCollectionContractV1({ pluginId, contribution: declaration });
    const retained = normalizePluginAccountCollectionContractV1({ pluginId, contribution: {
        ...declaration, schemaVersion: 1, readableSchemaVersions: [1], migrations: [], migrationArtifact: undefined,
        serverReadable: ['rowId'],
        indexes: [{ id: 'by-row', fields: [{ field: 'rowId', direction: 'asc' }] }],
        schema: {
            ...declaration.schema,
            properties: Object.fromEntries(Object.entries(declaration.schema.properties ?? {})
                .filter(([name]) => name === 'rowId' || name === 'body' || name === 'events')),
            required: ['rowId', 'body', 'events'],
        },
    } });
    const connectionRef = { ownerAccountId: 'owner', connectionId: 'sales' };
    const body = { ownerAccountId: 'owner', rowId: 'report:2', revision: 2, queryId: 'report', label: 'Report',
        connectionRef, sql: 'SELECT count(*) FROM orders', parameters: [], visibility: 'shared' };
    const events = [{ kind: 'verified', byAccountId: body.ownerAccountId, at: 9,
        contentDigest: computeSavedDatabaseQueryContentDigestV1(body) }];
    function openRetainedRevision(storedBody: typeof body) {
        const plan = resolvePluginCollectionContractReadPlanV1({ currentWriter: retained, requested });
        if (plan?.access !== 'readOnly') throw new PluginError({ code: 'collection_update_required' });
        const decoded = decodePluginCollectionLogicalRowV1({
            contract: requested, encryptionMode: 'plain', material: null,
            parseStoredLogicalValue: value => {
                const parsed = savedDatabaseQueries.schema.safeParse(value);
                return parsed.success ? parsed.data : null;
            },
            row: { rowId: storedBody.rowId, revision: 7, content: { t: 'plain', v: { body: storedBody, events } },
                projection: { rowId: storedBody.rowId,
                    ...Object.fromEntries([...(plan.absentProjectionFields ?? [])].map(field => [field, null])) } },
        });
        if (decoded.status !== 'decoded') throw new Error(decoded.reason);
        return { rowId: decoded.rowId, revision: decoded.revision, value: decoded.value, ownerAccountId: body.ownerAccountId,
            access: 'view' as const };
    }
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId });
    const shared: QueryCollection = { ...collection, sharing: { ...collection.sharing,
        async get() { return openRetainedRevision(body); },
        async sharedWithMe({ query, sharedWithTeamId }: Parameters<QueryCollection['sharing']['sharedWithMe']>[0] = {}) {
            // Home only returns admitted rows with ready entries in their writer's requested index.
            if (sharedWithTeamId !== 'analytics' || !retained.indexes.some(index => index.id === query?.index)) {
                return { rows: [] };
            }
            return query?.cursor
                ? { rows: [openRetainedRevision(body)] }
                : { rows: [openRetainedRevision({ ...body, rowId: 'other:2',
                    connectionRef: { ...connectionRef, connectionId: 'inventory' } })], nextCursor: 'page-2' };
        },
    } };
    const account: PluginAccountStorageScope = {
        get kv(): never { throw new Error('Saved queries must not read account KV'); },
        collection<TDefinition extends PluginAccountCollectionDefinition>(declared: TDefinition) {
            return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, shared);
        },
    };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
        services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } } });
    try {
        const request = { requesterAccount: { accountId: 'viewer' } };
        const selection = { teamId: 'analytics', connectionRef };
        const list = SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1;
        const { ownerAccountId, rowId, revision } = body;
        await expect.soft(kit.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision }, request))
            .resolves.toMatchObject({ rowId, status: 'verified', sql: body.sql });
        await expect.soft(kit.invokeAction(list, selection, request)).resolves.toEqual({ queries: [], nextCursor: 'page-2' });
        await expect(kit.invokeAction(list, { ...selection, cursor: 'page-2' }, request))
            .resolves.toMatchObject({ queries: [{ rowId, status: 'verified', access: 'view' }] });
    } finally { await kit.dispose(); }
});
