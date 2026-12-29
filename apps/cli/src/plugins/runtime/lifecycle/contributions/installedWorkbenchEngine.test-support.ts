import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DatabaseDescriptorV1Schema, DatabaseOperationResultV1Schema,
    type DatabaseOperationInputV1, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/plugin-sdk/database';
import { DATABASE_TARGETS_CONNECT_ACTION_ID_V1, type DatabaseActionIdV1, SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit, type PluginTestkitInvokeActionOptions } from '@happier-dev/plugin-sdk/testing';
import { expect } from 'vitest';
import { loadPluginsFromState } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { PluginStateFileV1Schema } from '@/plugins/store/state';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from '../../../../../../../packages/plugins/database-workbench/src/accountCollections.testkit';
import { SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1 } from '../../../../../../../packages/plugins/database-workbench/src/actionIdsSavedQueries';
import { databaseConnections } from '../../../../../../../packages/plugins/database-workbench/src/databaseConnections';
import { createMemoryDaemonStorageFixture } from '../../../../../../../packages/plugins/database-workbench/src/daemonStorage.testkit';
import { plugin as workbench } from '../../../../../../../packages/plugins/database-workbench/src/manifest';
import { savedDatabaseQueries } from '../../../../../../../packages/plugins/database-workbench/src/savedQueries';
import type { PluginDaemonModuleNamespace } from '../../types';
import { activatePluginRuntimeRegistry } from '../manager';
import { createDatabaseEnginesService } from './databaseEngines';

type AuthoredEngine = PluginDaemonModuleNamespace & { manifest: { id: string; version: string } };
type StatementResult = ReturnType<typeof DatabaseOperationResultV1Schema.parse>;
type StatementOptions = Partial<Pick<DatabaseStatementReadSavedQueryInputV1, 'parameters' | 'demand' | 'pricing' | 'range'>>;
type ReopenedQuery = Readonly<{
    ref: DatabaseStatementReadSavedQueryInputV1['savedQuery'];
    descriptor: ReturnType<typeof DatabaseDescriptorV1Schema.parse>;
    invokeOperation(id: DatabaseActionIdV1, input: Omit<DatabaseOperationInputV1, 'target'> & Record<string, unknown>): Promise<StatementResult>;
    readDefinition(): Promise<ReturnType<typeof SavedDatabaseQueryReadResultV1Schema.parse>>;
    invokeStatement(input?: StatementOptions, requesterId?: string,
        invocation?: Pick<PluginTestkitInvokeActionOptions, 'signal' | 'caller' | 'retainResultAfterCallerCancellation'>): Promise<StatementResult>;
}>;

export async function withReopenedWorkbenchEngineQuery(
    authored: AuthoredEngine,
    fixture: Readonly<{
        connectionString: string; sql: string; pluginAbsent?: true;
        definition?: Partial<Pick<ReturnType<typeof SavedDatabaseQueryReadResultV1Schema.parse>, 'parameters'>>;
    }>,
    use: (query: ReopenedQuery) => Promise<void>,
): Promise<void> {
    await withTempDir('installed-workbench-engine-', async root => {
        const { id, version } = authored.manifest;
        await mkdir(join(root, '.happier-plugin'));
        await mkdir(join(root, '.happier-plugin-build'));
        const manifestPath = join(root, '.happier-plugin', 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(authored.manifest));
        // Discovery reads the installed metadata. The test runner loads the authored module in its own TS graph.
        await writeFile(join(root, '.happier-plugin-build', 'daemon.js'), 'export function activate() {}');
        const state = PluginStateFileV1Schema.parse({ t: 'happier_plugin_state_v1', schemaVersion: 1, plugins: fixture.pluginAbsent ? {} : {
            [id]: {
                source: { kind: 'path', locator: root, trustPolicy: 'local_trusted', installPolicy: 'link', resolvedPath: root, manifestPath },
                compatibility: { status: 'compatible', diagnostics: [] },
                install: { mode: 'link', manifestVersion: version, installedPath: null },
                state: { enabled: true },
            },
        } });
        const loadResult = await loadPluginsFromState(state);
        if (!fixture.pluginAbsent) expect(loadResult.diagnosticsByPluginId[id]).toEqual([]);
        const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({ provenance: 'external', loadResult }));
        const registry = await activatePluginRuntimeRegistry({
            contributes, generation: 1, resolveActivationSource: () => ({
                kind: 'prepared', module: authored,
                committedAuthorization: { pluginId: id, immutableGenerationId: root },
            }),
        });
        const pluginId = workbench.manifest.id;
        const connections = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId });
        const queries = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId });
        const unsharedQueries = {
            ...queries.collection,
            sharing: {
                ...queries.collection.sharing,
                async get(): Promise<never> {
                    // This fixture has no grants for another Account.
                    throw new PluginError({ code: 'collection_unavailable' });
                },
            },
        };
        const account: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Expected the Workbench Collections'); },
            collection(declaration) {
                return Object.is(declaration, savedDatabaseQueries)
                    ? resolveWorkbenchAccountCollectionFixture(declaration, savedDatabaseQueries, unsharedQueries)
                    : resolveWorkbenchAccountCollectionFixture(declaration, databaseConnections, connections.collection);
            },
        };
        const unavailable = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
        const services = {
            databaseEngines: {
                ...createDatabaseEnginesService({ targets: contributes.activationTargets, registry }),
                // This host boundary fixture opens files on the requester's own Machine.
                mayUseComputerFiles: async () => true,
            },
            storage: { ...createMemoryDaemonStorageFixture().storage, account },
            secrets: { async readSavedSecret() { return fixture.connectionString; }, get: unavailable,
                status: unavailable, set: unavailable, delete: unavailable, saveShared: unavailable },
        };
        const chosenMachine = { accountId: 'owner', serverId: 'home', machineId: 'worker', installationId: 'installation' };
        const invocation = { requesterAccount: { accountId: chosenMachine.accountId }, chosenMachine,
            agentCaller: false, authority: 'present_user' as const };
        const connect = databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1);
        const statement = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        const open = () => createPluginTestkit({ manifest: workbench.manifest, module: workbench, services });
        try {
            const first = await open();
            const saved = await (async () => {
                try {
                    const scope = { kind: 'worktree', installationId: chosenMachine.installationId, accountId: chosenMachine.accountId,
                        projectKey: 'fixture-project', workspace: { serverId: chosenMachine.serverId, machineId: chosenMachine.machineId,
                            workspaceId: 'fixture-workspace', rootPath: root },
                    };
                    const descriptor = DatabaseDescriptorV1Schema.parse(await first.invokeAction(connect,
                        { scope, savedSecretRef: 'fixture', label: 'Installed engine connection' }, invocation));
                    if (descriptor.target.kind !== 'connection') throw new Error('Expected a saved connection');
                    const { ownerAccountId, connectionId } = descriptor.target;
                    const connectionRef = { ownerAccountId, connectionId };
                    const saving = first.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
                        { label: 'Saved rows', connectionRef, sql: fixture.sql, parameters: [], ...fixture.definition }, invocation);
                    await expect(saving).resolves.toMatchObject({ connectionRef, ...fixture.definition });
                    const { rowId, revision } = SavedDatabaseQueryReadResultV1Schema.parse(await saving);
                    return { ref: { ownerAccountId, rowId, revision }, connectionRef, descriptor };
                } finally { await first.dispose(); }
            })();
            const reopened = await open();
            try {
                await expect(reopened.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, saved.ref, invocation))
                    .resolves.toMatchObject({ sql: fixture.sql, connectionRef: saved.connectionRef, ...fixture.definition });
                await use({
                    ref: saved.ref, descriptor: saved.descriptor,
                    async invokeOperation(id, input) {
                        return DatabaseOperationResultV1Schema.parse(await reopened.invokeAction(databaseActionLocalIdV1(id),
                            { ...input, target: saved.descriptor.target }, invocation));
                    },
                    async readDefinition() {
                        return SavedDatabaseQueryReadResultV1Schema.parse(
                            await reopened.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, saved.ref, invocation));
                    },
                    async invokeStatement(input = {}, requesterId = invocation.requesterAccount.accountId, options) {
                        const value = await reopened.invokeAction(statement, { operation: 'statement.run', mode: 'read',
                            savedQuery: saved.ref, parameters: [], ...input }, { ...invocation,
                            requesterAccount: { accountId: requesterId }, surface: 'cli', ...options });
                        return DatabaseOperationResultV1Schema.parse(value);
                    },
                });
            } finally { await reopened.dispose(); }
        } finally { await registry.dispose(); }
    });
}
