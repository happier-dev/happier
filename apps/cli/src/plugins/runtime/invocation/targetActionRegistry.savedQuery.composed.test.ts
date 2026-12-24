import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readPluginActionInputParser, readPluginActionResultParser } from '@happier-dev/cli-common/plugins/registration/actionInputParser';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import {
    createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture,
} from '../../../../../../packages/plugins/database-workbench/src/accountCollections.testkit.js';
import { computerOwnerEngines } from '../../../../../../packages/plugins/database-workbench/src/computerFiles.testkit.js';
import { databaseConnections } from '../../../../../../packages/plugins/database-workbench/src/databaseConnections.js';
import { createMemoryDaemonStorageFixture } from '../../../../../../packages/plugins/database-workbench/src/daemonStorage.testkit.js';
import { plugin } from '../../../../../../packages/plugins/database-workbench/src/manifest.js';
import { savedDatabaseQueries } from '../../../../../../packages/plugins/database-workbench/src/savedQueries.js';
import { createTargetActionHostBindingResolver } from '../hostAccess/resolve';
import { createManagedPluginSourceCustody } from '../lifecycle/contributions/runtimeIdentity.testkit';
import type { PluginRuntimeOccurrenceId } from '../runtimeSlots';
import { createPluginInvocationServiceBinding } from './services/factory';
import { createUnavailablePluginServices } from './services/unavailable';
import { createTargetActionInvocationRegistry } from './targetActionRegistry';

it('runs a saved Draft through daemon Action admission and preserves the typed refusal for a missing revision', async () => {
    await withTempDir('daemon-saved-query-', async rootPath => {
        const manifest = normalizePluginManifestV2(plugin.manifest);
        const { id: pluginId, version: pluginVersion } = manifest;
        const localId = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        const definition = manifest.contributes.actions.find(action => action.id === localId);
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        try {
            const handler = kit.registration('actions', localId);
            if (!definition || !handler) throw new Error('Statement Action did not activate');
            const dbPath = join(rootPath, 'connection.sqlite');
            openSqliteDatabaseSync(dbPath).close();
            const machine = { machineId: 'machine', installationId: 'installation' };
            const ownerAccountId = 'owner';
            const connectionRef = { ownerAccountId, connectionId: 'connection' };
            const savedQuery = { ownerAccountId, rowId: 'report:1', revision: 1 };
            const queries = createWorkbenchAccountCollectionFixture({ pluginId, definition: savedDatabaseQueries }).collection;
            const connections = createWorkbenchAccountCollectionFixture({ pluginId, definition: databaseConnections }).collection;
            await queries.put({ rowId: savedQuery.rowId, events: [], body: {
                ...savedQuery, connectionRef, queryId: 'report', label: 'Report', visibility: 'private', parameters: [],
                sql: "SELECT 'saved-query-composed' AS marker",
            } }, { expectedRevision: 'absent' });
            await connections.put({ ...connectionRef, engine: 'sqlite', label: 'SQLite', savedSecretRef: 'fixture-secret',
                placement: 'machine', agentAccess: 'read', projectKey: 'project', originScope: {
                    kind: 'worktree', accountId: ownerAccountId, projectKey: 'project', installationId: machine.installationId,
                    workspace: { serverId: 'home', machineId: machine.machineId, workspaceId: 'workspace', rootPath },
                } }, { expectedRevision: 'absent' });
            // Home Collection storage and credential retrieval are the external boundaries; SQLite and the Action run for real.
            const account: PluginAccountStorageScope = {
                get kv(): never { throw new Error('Expected requester-bound Collections'); },
                collection(declared) {
                    return Object.is(declared, savedDatabaseQueries)
                        ? resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, queries)
                        : resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, connections);
                },
            };
            const base = createUnavailablePluginServices();
            const occurrenceId = 'saved-query-occurrence' as PluginRuntimeOccurrenceId;
            const registry = createTargetActionInvocationRegistry({
                actions: [{ pluginId, pluginVersion, definition, handler, localId, occurrenceId,
                    inputParser: readPluginActionInputParser(handler), resultParser: readPluginActionResultParser(handler),
                    sourceCustody: createManagedPluginSourceCustody('saved-query-generation') }],
                resolveHostBinding: createTargetActionHostBindingResolver({ createServiceBinding: createPluginInvocationServiceBinding }),
                readCurrentPluginOccurrenceId: () => occurrenceId,
                readMachineLocalDatabaseAgentLevel: async () => undefined,
                resolveEnvironmentApprovalScope: async () => { throw new Error('A saved operand has no caller-supplied Environment'); },
                resolveAuthorizationFacts: action => ({ generation: { targetGeneration: action.occurrenceId,
                    desiredGeneration: action.occurrenceId, appliedGeneration: action.occurrenceId },
                    resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
                createServices: () => ({ ...base, databaseEngines: computerOwnerEngines, storage: { ...createMemoryDaemonStorageFixture().storage, account },
                    secrets: { ...base.secrets, readSavedSecret: async () => pathToFileURL(dbPath).href } }),
            });
            try {
                const invoke = (ref: typeof savedQuery, agentCaller: boolean) => registry.invoke({
                    pluginId, localId, surface: agentCaller ? 'agent' : 'cli',
                    input: { operation: 'statement.run', mode: 'read', savedQuery: ref, parameters: [], demand: { rows: 1 } },
                    approvalContext: { surface: agentCaller ? 'agent' : 'cli', serverId: 'home', runtimeAccountId: ownerAccountId,
                        authenticatedLocalRootCustody: { serverIdentityId: 'home', accountId: ownerAccountId, ...machine },
                        ...(agentCaller ? { authority: 'account_automation' as const,
                            actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 } }
                            : { authority: 'present_user' as const }),
                    },
                });
                for (const agentCaller of [false, true]) {
                    const result = await invoke(savedQuery, agentCaller);
                    expect(result, `${agentCaller ? 'Session agent' : 'person'}: ${JSON.stringify(result)}`).toMatchObject({ status: 'executed', value: { ok: true,
                        provenance: { savedQuery, status: 'draft' },
                        results: [{ completeness: { complete: true }, rows: [{ cells: [{ type: 'text', value: 'saved-query-composed' }] }] }],
                    } });
                }
                await expect(invoke({ ...savedQuery, rowId: 'report:2', revision: 2 }, false))
                    .resolves.toMatchObject({ status: 'failed', code: 'database_saved_query_revision_unavailable' });
            } finally { registry.dispose(); }
        } finally { await kit.dispose(); }
    });
});
