import { describe, expect, it } from 'vitest';
import fastify from 'fastify';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDeploymentTargetRoleAdmissionHost } from './createDeploymentTargetRoleAdmissionHost';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { DatabaseTargetsListResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { DATABASE_TARGETS_LIST_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createConnectedAccountPluginHttpPurposeHost } from '@/plugins/runtime/fetch/connectedAccountPurpose';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createDeploymentDatabasesInvocationServicesForHost } from './createDeploymentDatabasesInvocationServicesForHost';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/deployment-supabase/src/manifest';
import { supabaseDatabaseRuntime } from '../../../../../packages/plugins/deployment-supabase/src/data/database';
import { PLUGIN_MANIFEST as UNAVAILABLE_PROVIDER_MANIFEST } from '../../../../../packages/plugins/deployment-neon/src/manifest';
import { neonDatabaseRuntime } from '../../../../../packages/plugins/deployment-neon/src/data/database';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from '../../../../../packages/plugins/database-workbench/src/accountCollections.testkit';
import { databaseConnections } from '../../../../../packages/plugins/database-workbench/src/databaseConnections';
import { createMemoryDaemonStorageFixture } from '../../../../../packages/plugins/database-workbench/src/daemonStorage.testkit';
import { plugin as workbench } from '../../../../../packages/plugins/database-workbench/src/manifest';

describe('Workbench database catalogue', () => {
    it.each(['offline controller', 'failed sibling Link', 'all Links failed'] as const)(
        'reports incomplete discovery and keeps available databases with %s', async (scenario) => {
        const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
        const manifest = normalizePluginManifestV2(PLUGIN_MANIFEST);
        const pluginId = manifest.id;
        const definition = manifest.contributes.deploymentTargets[0]!;
        const selected = stored.state.environment.targetLinks[0]!;
        selected.targetLink.source = { kind: 'plugin', contribution: { pluginId, localId: definition.id } };
        selected.targetLink.targetKind = definition.targetKind;
        stored.state.environment = { ...stored.state.environment, environment: { ...stored.state.environment.environment,
            dataEditorMode: 'managers', capabilities: { ...stored.state.environment.environment.capabilities, editData: true } } };
        const projectName = 'Customer app';
        const failedEnvironment = { ...stored.state.environment.environment, id: 'unavailable-environment',
            controllerMachineId: 'offline-controller', projectSourceId: 'offline-project' };
        const failedLink = createDeploymentTargetLinkHeaderV1({ ...selected.targetLink, id: 'offline-data-link',
            environmentId: failedEnvironment.id });
        const account = { service: { pluginId, localId: 'supabase' }, accountId: 'selected-account' };
        selected.content!.credentialPrincipal = { kind: 'account', accountId: 'custody-account',
            purpose: { consumer: { pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' },
            target: { kind: 'account', account } };
        const unavailableManifest = normalizePluginManifestV2(UNAVAILABLE_PROVIDER_MANIFEST);
        const unavailableDefinition = unavailableManifest.contributes.deploymentTargets[0]!;
        const unavailableSource = { pluginId: unavailableManifest.id, localId: unavailableDefinition.id };
        const unavailableAccount = { service: { pluginId: unavailableManifest.id, localId: 'neon' }, accountId: 'unavailable-branch-account' };
        const unavailableBranch = {
            targetLink: createDeploymentTargetLinkHeaderV1({ ...selected.targetLink, id: 'unavailable-branch-link',
                source: { kind: 'plugin', contribution: unavailableSource }, targetKind: unavailableDefinition.targetKind }),
            content: { ...selected.content!, providerEnvironment: { kind: 'native' as const, selection: { branchId: 'removed-branch' } },
                credentialPrincipal: { kind: 'account' as const, accountId: 'custody-account',
                    purpose: { consumer: unavailableSource, purpose: 'deploy-manage' },
                    target: { kind: 'account' as const, account: unavailableAccount } } },
        };
        const mixed = scenario === 'failed sibling Link';
        const allFailed = scenario === 'all Links failed';
        if (mixed || allFailed) {
            stored.state.environment.targetLinks = [...stored.state.environment.targetLinks.filter(row =>
                !allFailed || row.targetLink.id !== selected.targetLink.id), unavailableBranch];
        }
        const dataLinks = [...(allFailed ? [] : [selected.targetLink]), ...(mixed || allFailed ? [unavailableBranch.targetLink] : [])];
        const selection = dataLinks.length === 1 ? { kind: 'managed_link', targetLinkId: dataLinks[0]!.id } : undefined;
        const revision = 'csr_abcdefghijklmnopqrstuv';
        const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected',
            authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision,
            configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null,
            displayName: 'Selected Supabase Account', scopes: [] });
        const unexpected = async (): Promise<never> => { throw new Error('No credential selection or mutation'); };
        const purposeOwner = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: 'custody-account',
            store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
            selectTarget: unexpected, resolveTarget: createPurposeTargetResolver({ available: true,
                resolveService: async (service) => ({ service,
                    authentication: (service.pluginId === pluginId ? manifest : unavailableManifest).contributes.connectedAccountDescriptors[0]!.authentication }),
                listAccounts: async (service) => service.pluginId === pluginId ? [profile] : [{ ...profile, ref: unavailableAccount }] }),
            resolveCredentialRevision: async () => revision,
            materializeAccount: async ({ credentialRevisionBasis }) => {
                credentialRevisionBasis?.captureCredentialRevision(revision);
                return { kind: 'httpHeaders', headers: { authorization: 'Bearer selected-provider-credential' } };
            }, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected });
        const queries: string[] = [];
        // Provider HTTPS, Environment records and credential storage are the external boundaries.
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} },
            http: createStablePluginHttpHost({ purposeHost: createConnectedAccountPluginHttpPurposeHost(purposeOwner,
                { registerRawForRedaction() {} }), adapter: { async request(request) {
                if (request.url === 'https://console.neon.tech/api/v2/projects/provider-project/branches/removed-branch/databases') {
                    return { status: 404, headers: {}, body: new Uint8Array(), finalUrl: request.url };
                }
                expect(request.url).toBe('https://api.supabase.com/v1/projects/branch-main/database/query/read-only');
                expect(request.headers?.authorization).toBe('Bearer selected-provider-credential');
                const payload = JSON.parse(new TextDecoder().decode(request.body));
                queries.push(payload.query);
                const response = payload.query === 'SELECT current_database() AS database'
                    ? [{ database: 'selected-database' }] : [{ sentinel: 'selected-preview' }];
                return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(response)), finalUrl: request.url };
            }, async openWebSocket(): Promise<never> { throw new Error('No WebSocket'); } } }) });
        const environment = { serverId: 'home', environmentId: stored.state.environment.environment.id,
            projectSourceId: stored.state.environment.environment.projectSourceId };
        const seed: PluginInvocationServicesSeed = {
            plugin: { id: workbench.manifest.id, version: '0.0.0' }, contribution: { id: 'targets-list',
                qualifiedId: DATABASE_TARGETS_LIST_ACTION_ID_V1 }, occurrenceId: 'workbench', correlationId: 'managed-workbench',
            surface: 'cli', signal: new AbortController().signal,
            admittedRequesterAccountId: 'custody-account',
            approvalContext: { ...stored.request.context, authority: 'present_user', executeOrdinaryChildAction: async (actionId, input, operation) => {
                // Receiving daemon transport boundary. Use the real Workbench Environment Action on that controller.
                expect(actionId).toBe(ACTION_INVOKE_ACTION_ID_V1);
                const machineId = operation?.externalActionTarget?.kind === 'machine' ? operation.externalActionTarget.machineId : null;
                if (machineId === failedEnvironment.controllerMachineId) {
                    expect(input).toMatchObject({ input: { scope: { kind: 'environment',
                        environment: { environmentId: failedEnvironment.id },
                        selection: { kind: 'managed_link', targetLinkId: failedLink.id } } } });
                    return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
                }
                expect(machineId).toBe(stored.host.machineId);
                const scope = { kind: 'environment', environment, ...(selection ? { selection } : {}) };
                expect(input).toEqual({ action: parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1), input: { scope } });
                return { ok: true, result: await testkit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1),
                    StrictJsonValueSchema.parse({ scope })) };
            } }, isOccurrenceCurrent: () => true,
        };
        // Home HTTP supplies the admitted Environment and data-link headers.
        const home = fastify();
        registerAccountHomeHttp(home, { accountId: 'custody-account', serverId: 'home' });
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        home.get('/v1/deployments/environments', async request => {
            expect(request.headers.authorization).toBe(`Bearer ${token}`);
            expect(request.query).toEqual({ serverId: 'home', dataTargetLinks: 'true' });
            return { ok: true, coverage: 'complete', nextCursor: null,
                items: [stored.state.environment.environment, ...(!mixed && !allFailed ? [failedEnvironment] : [])],
                projectSources: [{ id: environment.projectSourceId, name: projectName }],
                dataTargetLinks: [...dataLinks.map(link => ({ ...link, environmentId: environment.environmentId })),
                    ...(!mixed && !allFailed ? [failedLink] : [])] };
        });
        const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: 'https://home.test' });
        const inventoryHost = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'invoking-machine',
            accountExecution: { credentials: { token, encryption: null }, serverUrl: 'https://home.test',
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!inventoryHost) throw new Error('Expected captured requester custody');
        const createServices = createDeploymentDatabasesInvocationServicesForHost({
            contributes: { deploymentTargets: [{ pluginId, identity: { pluginId, localId: definition.id }, definition,
            provenance: 'first_party', source: { kind: 'bundled' }, manifestPath: '/fixture/supabase/plugin.json', pluginVersion: manifest.version },
                { pluginId: unavailableManifest.id, identity: unavailableSource, definition: unavailableDefinition,
                    provenance: 'first_party', source: { kind: 'bundled' }, manifestPath: '/fixture/unavailable/plugin.json',
                    pluginVersion: unavailableManifest.version }],
            activationTargets: [{ pluginId, manifest, provenance: 'first_party', source: { kind: 'bundled' },
                manifestPath: '/fixture/supabase/plugin.json', daemonEntryPath: null,
                sourceSpec: { kind: 'path', locator: '/fixture/supabase', trustPolicy: 'local_trusted', installPolicy: 'link' } },
                { pluginId: unavailableManifest.id, manifest: unavailableManifest, provenance: 'first_party', source: { kind: 'bundled' },
                    manifestPath: '/fixture/unavailable/plugin.json', daemonEntryPath: null,
                    sourceSpec: { kind: 'path', locator: '/fixture/unavailable', trustPolicy: 'local_trusted', installPolicy: 'link' } }] },
            targetRegistrations: [{ pluginId, occurrenceId: 'provider', registration: {
                family: 'deploymentTargets', localId: definition.id, value: supabaseDatabaseRuntime } }, { pluginId: unavailableManifest.id, occurrenceId: 'provider', registration: {
                family: 'deploymentTargets', localId: unavailableDefinition.id, value: neonDatabaseRuntime } }],
            readHost: async () => ({ ...stored.host, listEnvironmentInventory: inventoryHost.listEnvironmentInventory,
                readConnectedAccountPurposes: () => ({ owner: purposeOwner }) }),
            readCurrentOccurrenceId: () => 'provider', createServices: owners.createServices,
            resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy });
        const services = createServices(seed, owners.createOrdinaryServiceBinding(seed.occurrenceId, seed.correlationId));
        const deploymentDatabases = services.deploymentDatabases;
        const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: workbench.manifest.id });
        const accountStorage: PluginAccountStorageScope = {
            get kv(): never { throw new Error('Expected the database connection Collection'); },
            collection(declared) { return resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, collection); },
        };
        const storage = { ...createMemoryDaemonStorageFixture().storage, account: accountStorage };
        await collection.put({ connectionId: 'saved', ownerAccountId: 'custody-account', engine: 'sqlite', label: 'Saved control',
            savedSecretRef: 'opaque-ref', placement: 'machine', agentAccess: 'read',
            originScope: { kind: 'worktree', accountId: 'custody-account', projectKey: 'fixture-project', installationId: 'installation-controller',
                workspace: { serverId: 'home', machineId: 'controller', workspaceId: 'fixture-workspace', rootPath: '/fixture' } },
        }, { expectedRevision: 'absent' });
        const testkit: Awaited<ReturnType<typeof createPluginTestkit>> = await createPluginTestkit({ manifest: workbench.manifest, module: workbench,
            services: { deploymentDatabases, storage } });
        try {
            const incomplete = { complete: false, reason: 'transport_unproven' } as const;
            const listed = testkit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1),
                { scope: { kind: 'environment', environment } });
            // The Environment's own page keeps the provider's cause when nothing beside it could be read.
            if (allFailed) await expect.soft(listed).rejects.toMatchObject({ code: expect.any(String) });
            else await expect.soft(listed).resolves.toMatchObject({
                targets: [{ target: { kind: 'managed_deployment', database: 'selected-database', branchId: 'branch:branch-main' } }],
                completeness: mixed ? incomplete : { complete: true },
            });
            const target = { kind: 'managed_deployment', environment, targetLinkId: selected.targetLink.id,
                contribution: { pluginId, contributionId: definition.id }, platformProjectId: 'provider-project',
                branchId: 'branch:branch-main', database: 'selected-database' };
            const catalogue = await testkit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1),
                { scope: { kind: 'catalog' } }, { requesterAccount: { accountId: 'custody-account' },
                    authority: 'present_user', agentCaller: false });
            expect(catalogue).toMatchObject({ targets: expect.arrayContaining([
                expect.objectContaining({ label: 'Saved control' }),
            ]), completeness: incomplete });
            if (allFailed) {
                expect(catalogue).toMatchObject({ targets: [{ label: 'Saved control' }] });
                return;
            }
            expect(catalogue).toMatchObject({ targets: expect.arrayContaining([
                expect.objectContaining({ target, origin: expect.objectContaining({ projectName }) }),
            ]), completeness: { complete: false } });
            const linked = DatabaseTargetsListResultV1Schema.parse(catalogue).targets.find(
                descriptor => descriptor.target.kind === 'managed_deployment');
            if (!linked) throw new Error('Expected the reachable linked database');
            expect(await testkit.invokeAction(databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1), {
                operation: 'statement.run', target: linked.target, mode: 'read', statement: { sql: 'SELECT sentinel FROM selected', parameters: [] },
            })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'selected-preview' }] }],
                completeness: { complete: false } }] });
        } finally {
            restoreHttp();
            await home.close();
            await testkit.dispose();
            await owners.dispose();
        }
    });
});
