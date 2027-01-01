import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { accountSettingsParse, type ActionExecutorContext } from '@happier-dev/protocol';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildQualifiedPluginContributionKey, createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { configuration } from '@/configuration';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createCliDeploymentActionDeps } from '@/deployments/createCliDeploymentActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader } from './createCommittedContributedActionDeps';
import { executeContributedAction } from './executeContributedAction';

// Credential persistence and Home HTTP are external boundaries. Authored
// admission, activation, registry, approval policy and execution stay real.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => null }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('consumes template Environment approval through the committed authored Action runtime', async () => {
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
    const action = { pluginId: 'example.environment-approval', localId: 'publish' };
    const actionId = formatQualifiedPluginActionId(action);
    const template = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_home' });
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_home', id: 'preview-child', purpose: 'preview',
        previewTemplateEnvironmentId: template.id, previewRepositoryId: 'source-app', previewPullRequestId: 'pr-42', previewTargetLinkId: 'template-link' });
    let effects = 0;
    let prompts = 0;
    const http = vi.spyOn(axios, 'request').mockImplementation(async request => {
        expect(new URL(request.url!).pathname).toBe(`/v1/deployments/environments/${environment.id}`);
        return { status: 200, data: { ok: true, environment, targetLinks: [] } };
    });
    const plugin = definePlugin({ id: action.pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: { publish: { title: 'Publish preview', scopes: ['global'], surfaces: ['cli'],
            dangerLevel: 'writesRemote', approvalScope: 'environment',
            confirmation: { title: 'Publish preview status?' },
            inputSchema: { type: 'object', properties: { serverId: { type: 'string' }, environmentId: { type: 'string' } },
                required: ['serverId', 'environmentId'], additionalProperties: false },
            resultSchema: { type: 'object', properties: { published: { type: 'boolean' } }, required: ['published'], additionalProperties: false },
            run: async () => { effects += 1; return { published: true }; },
        } },
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: plugin.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
        runtimeOptions: { scopedActionRuntime: { credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-A' })).toString('base64url')}.signature`, encryption: null },
            actionsSettingsProvider: createActionSettingsProvider() }, resolveCurrentMachineId: () => 'machine',
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', machineId: 'machine' }) },
    });
    try {
        const projection = buildPluginProjectionV2({ registry: fixture.registry.contributes,
            generation: fixture.registry.generation });
        const projectionKey = buildQualifiedPluginContributionKey(createPluginContributionIdentity(action));
        expect(projection.actionsById[projectionKey], JSON.stringify({ keys: Object.keys(projection.actionsById),
            actions: fixture.registry.contributes.actions.map(item => ({ pluginId: item.pluginId, id: item.definition.id })),
            occurrences: fixture.registry.contributes.occurrenceIdsByPluginId })).toMatchObject({ approvalScope: 'environment' });
        const list = createCommittedContributedActionDefinitionLister({ tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: fixture.controller }) });
        const deployment = createCliDeploymentActionDeps({ serverHttpBaseUrl: 'https://home.test',
            admitAccount: async () => null, resolveRequestHeaders: async () => ({ Authorization: 'Bearer fixture-token' }),
            dispatchReceipt: async () => { throw new Error('Approval admission does not deploy'); } });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deployment, listContributedActionDefinitions: list,
            readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
            invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
                requestCurrentIntent: async () => { prompts += 1; return { status: 'rejected', code: 'plugin_action_current_intent_rejected' }; } }),
        });
        const scope = { kind: 'environment', environmentId: template.id } as const;
        let actionsSettings = normalizeActionsSettingsV1({ v: 1, scopedApprovalPreferences: [{ actionId, scope,
            approvalRequiredSurfaces: [], approvalWaivedSurfaces: ['cli'] }] });
        const invoke = () => executor.execute('action.invoke', { action, input: { serverId: 'srv_home', environmentId: environment.id } },
                { surface: 'cli', serverId: configuration.activeServerId, serverIdentityId: 'srv_home', authority: 'present_user', actionCaller: { kind: 'host' }, actionsSettings });
        expect(await invoke()).toEqual({ ok: true, result: { published: true } });
        expect(effects).toBe(1);
        expect(prompts).toBe(0);
        expect(http).toHaveBeenCalledTimes(1);
        actionsSettings = normalizeActionsSettingsV1({ v: 1, scopedApprovalPreferences: [{ actionId, scope,
            approvalRequiredSurfaces: ['cli'], approvalWaivedSurfaces: [] }] });
        expect(await invoke()).toMatchObject({ ok: false, errorCode: 'plugin_action_current_intent_rejected' });
        expect(effects).toBe(1);
        expect(prompts).toBe(1);
        expect(http).toHaveBeenCalledTimes(2);
    } finally { await fixture.dispose(); }
});

it.each([
    { scope: 'Account', ask: 'plugin', tokenSurface: 'api', route: 'inherited caller' },
    { scope: 'Environment', ask: 'plugin', tokenSurface: 'mcp', route: 'inherited caller' },
    { scope: 'Account', ask: 'plugin', tokenSurface: 'api', route: 'SDK execute' },
    { scope: 'Environment', ask: 'plugin', tokenSurface: 'mcp', route: 'SDK execute' },
    { scope: 'Account', ask: 'api', tokenSurface: 'api', route: 'SDK execute' },
    { scope: 'Environment', ask: 'mcp', tokenSurface: 'mcp', route: 'SDK execute' },
] as const)(
    'holds a token Workflow plugin child for a $ask Ask saved on the $scope ($route)',
    async ({ scope, ask, tokenSurface, route }) => {
        vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
        const pluginId = 'example.workflow-plugin-approval';
        const child = { pluginId, localId: 'publish' };
        const childId = formatQualifiedPluginActionId(child);
        const accountId = 'account-A';
        const serverId = 'srv_home';
        const serverUrl = 'https://home.test';
        const machineId = 'machine';
        const credentialId = 'workflow-token';
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, id: 'preview' });
        const childInput = { serverId, environmentId: environment.id };
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
        const http = vi.spyOn(axios, 'request').mockImplementation(async request => {
            expect(new URL(request.url!).pathname).toBe(`/v1/deployments/environments/${environment.id}`);
            return { status: 200, data: { ok: true, environment, targetLinks: [] } };
        });
        const preference = { approvalRequiredSurfaces: [ask],
            approvalWaivedSurfaces: ask === 'plugin' ? [] : ['plugin'] };
        const accountSettings = accountSettingsParse({ actionsSettingsV1: scope === 'Account'
            ? { v: 1, actions: { [childId]: preference } }
            : { v: 1, scopedApprovalPreferences: [{
                actionId: childId, scope: { kind: 'environment', environmentId: environment.id }, ...preference,
            }] } });
        let parentCalls = 0;
        let childCalls = 0;
        const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
            actions: {
                run: { title: 'Run the workflow step', scopes: ['global'], surfaces: ['agent', 'plugin'],
                    dangerLevel: 'safe', inputSchema: { type: 'object', additionalProperties: false },
                    run: async (_input, context) => {
                        parentCalls += 1;
                        await context.services.actions.execute(child, childInput);
                        return null;
                    } },
                publish: { title: 'Publish', scopes: ['global'], surfaces: ['cli', 'plugin'], dangerLevel: 'safe',
                    ...(scope === 'Environment' ? { approvalScope: 'environment' as const } : {}),
                    inputSchema: { type: 'object', properties: { serverId: { type: 'string' }, environmentId: { type: 'string' } },
                        required: ['serverId', 'environmentId'], additionalProperties: false },
                    run: async () => { childCalls += 1; return null; } },
            },
        });
        const isCurrent = async () => true;
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
                instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
            resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            })),
            runtimeOptions: {
                scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider({ accountSettings }) },
                resolveCurrentMachineId: () => machineId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
                deploymentAccountExecution: { credentials, serverId, serverIdentityId: serverId, serverUrl, machineId, isCurrent },
            },
        });
        try {
            const target = { kind: 'machine', machineId } as const;
            const grant = API_TOKEN_FULL_GRANT_V1;
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-start', binding: {
                serverIdentityId: serverId, accountId, custodianAccountId: accountId, principalId: accountId, credentialId,
                machineId, installationId: 'install', actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'start',
                requestEnvelopeDigest: 'a'.repeat(43), target, accountEncryptionMode: 'plain', grant, patSurface: tokenSurface,
            } });
            const requesterAccountProjection = {
                serverId, accountId, accountEncryptionMode: 'plain' as const, isCurrent,
                projectAccountRowCipher: { open: () => { throw new Error('Approval scope must not read Project rows'); } },
                readArtifact: async () => { throw new Error('Approval scope must not read Artifacts'); },
                [requesterActionContext]: { authorization, credentials, serverHttpBaseUrl: serverUrl, isCurrent,
                    resolveEncryption: async () => ({ mode: 'plain' as const }) },
            };
            const approvalContext: ActionExecutorContext = {
                surface: 'agent', authority: 'account_automation', serverId: configuration.activeServerId,
                executionRunWorkflowRunId: 'run',
                serverIdentityId: serverId, runtimeAccountId: accountId, externalActionTarget: target,
                externalActionCredential: { accountId, principalId: accountId, credentialId, grant },
                externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection,
                    requesterHttpProjection: { serverId, serverIdentityId: serverId, accountId, serverHttpBaseUrl: serverUrl,
                        isCurrent, createRequestHeaders: async () => ({ Authorization: 'Bearer fixture-token' }) } },
                actionCaller: { kind: 'workflowRun', runId: 'run', startApprovedByOwner: true, stepSavedByOwner: true,
                    authorization: { principal: { kind: 'api', accountId, principalId: accountId, credentialId },
                        admittedPermissionCeiling: 'default' } },
            };
            const sdkExecute = route === 'SDK execute';
            const result = await executeContributedAction({
                runtimeRegistry: fixture.registry,
                actionId: buildQualifiedPluginContributionKey(createPluginContributionIdentity(
                    sdkExecute ? { pluginId, localId: 'run' } : child)),
                actionsSettings: accountSettings.actionsSettingsV1,
                input: sdkExecute ? {} : childInput,
                context: { surface: sdkExecute ? 'agent' : 'plugin', initiatingActionCaller: approvalContext.actionCaller },
                approvalContext,
            });
            expect(parentCalls).toBe(sdkExecute ? 1 : 0);
            expect(childCalls).toBe(0);
            expect(result).toMatchObject({ matched: true, result: { ok: false, errorCode: 'plugin_action_current_intent_unavailable' } });
            if (scope === 'Environment') expect(http.mock.calls.some(([request]) => new URL(request.url!).pathname
                === `/v1/deployments/environments/${environment.id}`)).toBe(true);
        } finally { await fixture.dispose(); }
    },
);
