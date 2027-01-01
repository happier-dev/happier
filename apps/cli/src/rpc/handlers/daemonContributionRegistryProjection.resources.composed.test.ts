import { expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DATABASE_CAPTURE_RESOURCE_REF_V1 } from '@happier-dev/database-protocol';
import { DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createMachineLiveStreamCaptureRegistry } from '@/daemon/peer/mediation/stream/captureRegistry';
import { logger } from '@/ui/logger';
import { evaluateManifestPluginDevelopmentCandidate } from '@/plugins/authoring/sourceModule';
import { resolveLocalPathPluginSource } from '@/plugins/discovery/sources/localPath';
import { bindPluginRuntimeSourceAuthority } from '@/plugins/runtime/sourceAuthority';
import axios from 'axios';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import * as persistence from '@/persistence';
import { mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { dispatchPluginHookEvent } from '@/plugins/runtime/hooks/execution/dispatchPluginHookEvent';
import { definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveInputTypeOptions } from '@happier-dev/protocol/inputs/inputTypeRuntime';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { createRegistryInputTypeDeps } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

it('reads capture-view through the placed daemon Resource producer', async () => {
    const { pluginId, contributionId: localId } = DATABASE_CAPTURE_RESOURCE_REF_V1;
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { resources: [{
            id: localId, source: 'dynamic', kind: 'config', contentType: 'application/json',
            scope: 'surface', execution: { target: 'daemon' },
        }] } }),
        files: { 'daemon.mjs': `
            export function activate(api) {
                const unavailable = () => { throw new Error('Capture requires a placed producer'); };
                api.resources.registerDynamicResource(${JSON.stringify(localId)}, {
                    read: unavailable,
                    observe: unavailable,
                    createProducer({ context }) {
                        return { read: () => JSON.stringify(context.launchInput),
                            observe: () => ({ dispose() {} }), dispose() {} };
                    },
                });
            }
        ` },
    }] });
    try {
        const rpc = new RpcHandlerManager({ scopePrefix: 'resource-machine', encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolveInstalledPackages: async () => [],
        });
        const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
        if (!occurrenceId) throw new Error('Missing admitted capture Resource occurrence');
        const demand = { view: 'trace', input: { id: 'retained-trace' } };
        const result = DaemonPluginUiResourceReadResponseSchema.parse(await rpc.invokeLocal(
            RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
                machineId: 'resource-machine', callerPluginId: pluginId, expectedCallerOccurrenceId: occurrenceId,
                resource: { pluginId, localId }, context: { kind: 'surface', mountInstanceKey: 'capture-view-test', launchInput: demand },
            }));
        expect(result).toMatchObject({ ok: true, bytesBase64: Buffer.from(JSON.stringify(demand)).toString('base64') });
    } finally {
        await fixture.dispose();
    }
});

it('runs a mounted Resource read Action for the admitted guest on the selected Machine', async () => {
    const pluginId = 'acme.mounted-read';
    const machineId = 'resource-machine';
    const installationId = 'resource-installation';
    const custodianAccountId = 'resource-custodian';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
            actions: [{ id: 'read', title: 'Read view', scopes: ['global'], surfaces: ['plugin'],
                placementBindings: [], dangerLevel: 'safe', readOnly: true, execution: { target: 'daemon' } }],
            resources: [{ id: 'document', source: 'dynamic', kind: 'config', contentType: 'application/json',
                scope: 'surface', execution: { target: 'daemon' } }],
        } }),
        files: { 'daemon.mjs': `
            export function activate(api) {
                api.actions.register('read', (input, context) =>
                    ({ accountId: context.requesterAccount?.accountId ?? null, machine: context.chosenMachine ?? null }));
                api.resources.registerDynamicResource('document', {
                    async read({ context, readAction }) {
                        const outcome = await readAction({ pluginId: '${pluginId}', localId: 'read' }, context.launchInput);
                        if (!outcome.ok) throw new Error(outcome.errorCode);
                        return JSON.stringify(outcome.result);
                    },
                    observe() { return { dispose() {} }; },
                });
            }
        ` },
    }] });
    try {
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolveInstalledPackages: async () => [],
        });
        const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
        if (!occurrenceId) throw new Error('Missing admitted Resource occurrence');
        const read = async (actorAccountId: string, mountInstanceKey: string) => {
            const result = DaemonPluginUiResourceReadResponseSchema.parse(await rpc.invokeLocal(
                RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
                    machineId, callerPluginId: pluginId, expectedCallerOccurrenceId: occurrenceId,
                    resource: { pluginId, localId: 'document' },
                    context: { kind: 'surface', mountInstanceKey, launchInput: { artifactId: 'saved-view' } },
                }, { rpcContext: { callerAuthority: 'present_user',
                    machineAdmission: { actorAccountId, custodianAccountId, machineId, installationId, role: 'use', encryptionMode: 'plain' } } }));
            if (!result.ok) throw new Error(result.code);
            return JSON.parse(Buffer.from(result.bytesBase64, 'base64').toString('utf8'));
        };
        expect(await read('resource-guest', 'guest-widget')).toEqual({
            accountId: 'resource-guest', machine: { machineId, installationId },
        });
        expect(await read(custodianAccountId, 'custodian-widget')).toEqual({
            accountId: custodianAccountId, machine: { machineId, installationId },
        });
    } finally {
        await fixture.dispose();
    }
});

it.each(['surface', 'global', 'session'] as const)('reads a Connected Account through a %s Resource only for its owner and keeps shared plugin state readable', async scope => {
    const pluginId = 'acme.account-read';
    const machineId = 'resource-machine';
    const custodianAccountId = 'resource-custodian';
    const service = { pluginId, localId: 'accounts' };
    const account = { service, accountId: 'custodian-provider-account' };
    const purpose = { consumer: { pluginId, localId: 'read' }, purpose: 'upstream' };
    const unavailable = async (): Promise<never> => { throw new Error('This read never selects or lists Accounts'); };
    // Stored selection and credential material are the external boundary; the purpose owner stays real.
    const connectedAccounts = createConnectedAccountPurposeBindingOwner({
        credentialOwnerAccountId: custodianAccountId,
        store: { read: async () => ({ v: 1, bindings: [{ purpose, target: { kind: 'account', account } }] }),
            update: unavailable, subscribe: () => ({ dispose() {} }) },
        selectTarget: unavailable,
        resolveTarget: async target => target.kind === 'account' ? { account: target.account, displayName: 'Custodian' } : null,
        materializeAccount: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-provider-token' } }),
        projectTargetAccounts: unavailable, assertTargetAccountMaterializable: async () => undefined,
    });
    const seen: { value: unknown } = { value: null };
    // Plugin code that reads the Resource outside an Action's own run keeps what it got.
    const keepRead = async (services: Pick<PluginServices, 'resources'>) => {
        seen.value = JSON.parse(new TextDecoder().decode((await services.resources.read('summary')).bytes));
    };
    const noItems = async () => ({ items: [] });
    // The provider's network answers with the data of whoever the request authenticates.
    const provider = (authorization: string | undefined) => authorization === 'Bearer fixture-provider-token' ? 'private projects' : 'nobody';
    const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        hostAccess: { required: [{ id: 'upstream', capability: 'connectedAccounts', reason: 'Read the selected Account.',
            scope: { serviceRefs: ['accounts'], operations: ['use'], materializationKinds: ['httpHeaders'] } },
            { id: 'account-storage', capability: 'storage.account', reason: 'Read shared plugin state.', scope: { enabled: true } },
            { id: 'own-tools', capability: 'mcp', reason: 'Ask the own tools.', scope: { serverRefs: ['peer'], operations: ['listTools'] } }], optional: [] },
        hooks: { context: { declaration: { on: 'agent.composition.resolve' },
            async handler(_event, context) { await keepRead(context.services); return {}; } } },
        mcp: { servers: { peer: { declaration: { title: 'Tools', kind: 'dynamic', sessionScope: 'global' }, runtime: {
            async listTools(_request, context) { await keepRead(context.services); return { items: [] }; },
            callTool: unavailable, listResources: noItems, listResourceTemplates: noItems, readResource: unavailable,
            subscribeResource: unavailable, listPrompts: noItems, getPrompt: unavailable, async dispose() {},
        } } } },
        connectedAccountDescriptors: { accounts: {
            declaration: { title: 'Account', authentication: { defaultModeId: 'token', modes: [{ id: 'token', kind: 'manual',
                outcomeReconciliation: 'none', fields: [{ id: 'token', title: 'Token', secret: true, schema: { type: 'string' } }] }] } },
            runtime: { authentication: { modes: { token: { kind: 'manual', complete: unavailable } } },
                refresh: unavailable, revoke: unavailable, status: unavailable,
                async materialize(_request, context) { await keepRead(context.services); return { kind: 'environment', env: {} }; } },
        } },
        // The shape of the shipped Triage source pickers: a global options Resource over an Account-storage Action.
        inputTypes: { choice: { title: 'Source', semantic: 'acmeSource', valueSchema: { type: 'string' }, options: { resource: 'choices' } } },
        actions: { relay: { title: 'Relay', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
            async run(_input, context): Promise<JsonValue> {
                const value = await context.services.resources.read('summary');
                return JSON.parse(new TextDecoder().decode(value.bytes)) as JsonValue;
            } }, tools: { title: 'Ask the tools', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
            hostAccess: ['own-tools'],
            async run(_input, context): Promise<JsonValue> {
                const client = await context.services.mcp.connect({ pluginId, localId: 'peer' }, { elicitation: { mode: 'reject' } });
                try { await client.listTools(); } finally { await client.dispose(); }
                return seen.value as JsonValue;
            } }, state: { title: 'Read state', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
            hostAccess: ['account-storage'],
            async run(_input, context): Promise<JsonValue> {
                const entry = await context.services.storage.account?.kv.get('status');
                return entry && 'value' in entry ? entry.value as JsonValue : null;
            } }, read: { title: 'Read Account', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
            hostAccess: ['upstream'], readsAccountContent: true,
            async run(_input, context): Promise<JsonValue> {
                const material = await context.services.connectedAccounts.materialize('upstream',
                    { kind: 'httpHeaders', origin: 'https://api.example.test', headerNames: ['authorization'] });
                return provider(material.kind === 'httpHeaders' ? material.headers.authorization : undefined);
            } } },
        resources: { summary: { source: 'dynamic', scope, kind: 'config', contentType: 'application/json', runtime: {
            async read({ readAction }) {
                const outcome = await readAction({ pluginId, localId: 'read' }, {});
                return JSON.stringify(outcome.ok ? outcome.result : { refused: outcome.errorCode });
            },
            observe: () => ({ dispose() {} }),
        } }, relayed: { source: 'dynamic', scope: 'surface', kind: 'config', contentType: 'application/json', runtime: {
            async read({ readAction }) {
                const outcome = await readAction({ pluginId, localId: 'relay' }, {});
                return JSON.stringify(outcome.ok ? outcome.result : { refused: outcome.errorCode });
            },
            observe: () => ({ dispose() {} }),
        } }, instructions: { source: 'dynamic', scope: 'global', kind: 'prompt', contentType: 'text/plain', runtime: {
            async read({ readAction }) {
                const outcome = await readAction({ pluginId, localId: 'read' }, {});
                return outcome.ok ? String(outcome.result) : outcome.errorCode;
            },
            observe: () => ({ dispose() {} }),
        } }, shared: { source: 'dynamic', scope: 'global', kind: 'config', contentType: 'application/json', hostAccess: ['account-storage'], runtime: {
            async read({ accountStorage }) {
                const entry = await accountStorage?.kv.get('status');
                return JSON.stringify(entry && 'value' in entry ? entry.value : null);
            },
            observe: () => ({ dispose() {} }),
        } }, choices: { source: 'dynamic', scope: 'global', kind: 'config', contentType: 'application/json', runtime: {
            async read({ readAction }) {
                const outcome = await readAction({ pluginId, localId: 'state' }, {});
                if (!outcome.ok) throw new Error(outcome.errorCode);
                return JSON.stringify([{ value: outcome.result, label: outcome.result }]);
            },
            observe: () => ({ dispose() {} }),
        } } },
    });
    const credentialsFor = (accountId: string) => ({ token: `h.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.s`, encryption: null });
    const credentials = credentialsFor(custodianAccountId);
    const guest = credentialsFor('resource-guest');
    const installed = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: { ...plugin.manifest, contributes: { ...plugin.manifest.contributes,
            agents: [{ id: 'agent', title: 'Agent', runtime: { kind: 'custom' }, primary: 'sessions',
                capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
            promptAssets: [{ id: 'rules', kind: 'guidelines', resource: 'instructions',
                target: { kind: 'agent', agent: 'agent' } }] } },
            files: { 'daemon.mjs': 'export function activate() {}', 'agent.mjs': 'export function factory() { return {}; }' },
            instantiateCommittedModule: () => ({ async activate(api: Parameters<typeof plugin.activate>[0]) {
                await plugin.activate(api);
                api.agents.register('agent', () => ({ sessions: { open: unavailable } }),
                    { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
            } }) }],
        runtimeOptions: { connectedAccounts, accountStorageDependencies: {
            readCredentials: async () => credentials, isCurrentAccount: () => true,
            resolveAccountScopeKey: () => 'custodian-scope', resolveBaseUrl: () => 'https://data.example.test',
            resolveAccountEncryptionCurrentness: async () => ({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }),
            http: { async get(_url, config) { return { status: 200, data: { status: 'present', revision: 1,
                content: { t: 'plain', v: { v: 1, values: { status: { version: 1, value:
                    (config.headers as Record<string, string | undefined>).Authorization === `Bearer ${guest.token}` ? 'guest state' : 'ready' } } } } } }; },
            post: unavailable },
        }, resolveSessionResourceAccess: async ({ accountId }) => ({ accountId, throughCursor: 1, status: 'available' }) },
        async resolveContributes(happyHomeDir) { return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
        })); },
    });
    const home = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 1 }) });
    try {
        fixture.registry.applyResourceSessionAccessWitness?.({ accountId: custodianAccountId, witness: { v: 1, throughCursor: 1, entries: [] } });
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolveInstalledPackages: async () => [],
        });
        const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
        if (!occurrenceId) throw new Error('Missing admitted Resource occurrence');
        const read = async (actorAccountId: string, localId = 'summary') => {
            const result = DaemonPluginUiResourceReadResponseSchema.parse(await rpc.invokeLocal(
                RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
                    machineId, callerPluginId: pluginId, expectedCallerOccurrenceId: occurrenceId,
                    resource: { pluginId, localId },
                    context: localId === 'relayed' ? { kind: 'surface', mountInstanceKey: `relay-${actorAccountId}`, launchInput: null }
                        : scope === 'global' || localId === 'shared' ? { kind: 'global' }
                        : scope === 'session' ? { kind: 'session', sessionId: 'resource-session' }
                        : { kind: 'surface', mountInstanceKey: `mount-${actorAccountId}`, launchInput: null },
                }, { rpcContext: { callerAuthority: 'present_user', machineAdmission: { actorAccountId, custodianAccountId, machineId,
                    installationId: 'resource-installation', role: 'use', encryptionMode: 'plain' } } }));
            if (!result.ok) return { failed: result.code };
            return JSON.parse(Buffer.from(result.bytesBase64, 'base64').toString('utf8'));
        };
        expect.soft(await read(custodianAccountId)).toBe('private projects');
        expect.soft(await read('resource-guest')).toEqual({ refused: 'plugin_host_access_resource_not_selected' });
        expect.soft(await read(custodianAccountId)).toBe('private projects');
        expect.soft(await read(custodianAccountId, 'shared')).toBe('ready');
        expect.soft(await read('resource-guest', 'shared')).toBe('ready');

        // The App's pickers reach the same Resource owner through action.options.resolve, with the guest's own custody.
        const authorization = await projectRequesterAccountActionAuthorization({ serverIdentityId: 'home',
            authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
                accountId: 'resource-guest', custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
                serverIdentityId: 'home', machineId, installationId: 'resource-installation', accountEncryptionMode: 'plain',
                actionId: 'action.options.resolve', requestId: 'picker', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
            } }),
            bootstrap: { credentials: guest, serverHttpBaseUrl: 'https://data.example.test', getBoundSessionId: () => null, isCurrent: async () => true,
                attribution: { serverId: 'home-profile', accountId: 'resource-guest', machineId, installationId: 'resource-installation' } } });
        if (!authorization) throw new Error('Expected the admitted guest transport');
        expect.soft(await resolveInputTypeOptions({ deps: createRegistryInputTypeDeps(fixture.registry),
            ctx: { surface: 'ui', externalActionExecutionAuthorization: authorization, machineAdmission: { actorAccountId: 'resource-guest',
                custodianAccountId, machineId, installationId: 'resource-installation', role: 'use', encryptionMode: 'plain' } },
            identity: { pluginId, localId: 'choice' },
            readFailure: result => { const failure = ActionExecuteFailureSchema.safeParse(result); return failure.success ? failure.data : null; },
        })).toMatchObject({ ok: true, result: [{ value: 'guest state' }] });

        // An Action has no mount or Session here, so only a global Resource is readable from inside it.
        if (scope !== 'global') return;
        expect.soft(await read(custodianAccountId, 'relayed')).toBe('private projects');
        expect.soft(await read('resource-guest', 'relayed')).toEqual({ refused: 'plugin_host_access_resource_not_selected' });
        const relay = async (approvalContext?: ActionExecutorContext) => await executeContributedAction({
            runtimeRegistry: fixture.registry, actionId: `${pluginId}/relay`, input: {}, context: { surface: 'plugin' },
            ...(approvalContext ? { approvalContext } : {}),
        });
        const admission = (actorAccountId: string) => ({ actorAccountId, custodianAccountId, machineId,
            installationId: 'resource-installation', role: 'use' as const, encryptionMode: 'plain' as const });
        const agent = { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 };
        const askedBy = (accountId: string) => ({ requestRef: 'message', requester: { serverId: 'home', accountId },
            persona: { serverId: 'home', sessionId: 'agent-session' }, origin: null });
        const owned = { matched: true, result: { ok: true, result: 'private projects' } };
        const refused = (code: string) => ({ matched: true, result: { ok: true, result: { refused: code } } });
        expect.soft(await relay(), 'host work').toMatchObject(owned);
        expect.soft(await relay({ runtimeAccountId: custodianAccountId, machineAdmission: admission(custodianAccountId), actionCaller: agent,
            actionRequestAttributionV1: askedBy(custodianAccountId) }), 'owner Agent').toMatchObject(owned);
        expect.soft(await relay({ externalActionExecutionAuthorization: authorization, actionCaller: agent }), 'guest Agent')
            .toMatchObject(refused('plugin_host_access_resource_not_selected'));
        expect.soft(await relay({ runtimeAccountId: 'resource-guest', machineAdmission: admission('resource-guest'),
            admittedHostWorkflowRequester: admission('resource-guest'), executionRunWorkflowRunId: 'run',
            actionCaller: { kind: 'workflowRun', runId: 'run',
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } }), 'guest Workflow step')
            .toMatchObject(refused('plugin_host_access_resource_not_selected'));
        expect.soft(await relay({ runtimeAccountId: custodianAccountId, actionCaller: agent,
            actionRequestAttributionV1: askedBy('collaborator') }), 'collaborator in the owner Session')
            .toMatchObject(refused('permission_denied'));

        // Every other way in names its person by Account only. Each is asked for the owner, for nobody and for the guest.
        const hook = async (context: Parameters<typeof dispatchPluginHookEvent>[0]['context']) => {
            await dispatchPluginHookEvent({ runtimeRegistry: fixture.registry, context, event: { hookVersion: 1,
                eventId: 'agent.composition.resolve', category: 'augmentation', scope: 'agent', timestampMs: 1,
                payload: { sessionId: 'session', agentId: 'claude', runtimeFamily: 'hostSession', declaredToolIds: [], declaredPromptAssetIds: [] } } });
            return seen.value;
        };
        const signal = new AbortController().signal;
        const agentBinding = fixture.registry.agentRuntimesByAgentId.get(`${pluginId}/agent`)?.sessionRunnerFactoryBinding;
        if (!agentBinding) throw new Error('Missing admitted Agent binding');
        const entries: Record<string, (accountId?: string) => Promise<unknown>> = {
            'hook of a Session': async accountId => await hook(accountId ? { sessionRequester: { sessionId: 'session', homeServerIdentityId: 'home',
                attribution: { serverId: 'home', accountId, machineId, installationId: 'resource-installation' },
                account: { credentials: accountId === custodianAccountId ? credentials : guest, serverHttpBaseUrl: 'https://data.example.test',
                    readSnapshot: () => null, readCapturedRawSettings: () => null, prepareSettings: unavailable,
                    subscribeAccountSettings: () => () => undefined, isCurrent: () => true } } } : {}),
            'hook that only names the Account': async accountId => await hook(accountId ? { actionRequesterAccountId: accountId } : {}),
            'Agent code': async accountId => {
                const { services } = await fixture.registry.createRetainedRunnerAgentInvocationServices!({ binding: agentBinding, sessionId: 'session',
                    correlationId: `agent-${accountId}`, cwd: fixture.happyHomeDir, environment: {}, providerBindingActive: false, signal,
                    isOccurrenceCurrent: () => true, ...(accountId && accountId !== custodianAccountId ? { requesterAccountId: accountId } : {}) });
                await keepRead(services);
                return seen.value;
            },
            'MCP server of a Session': async accountId => {
                const attachments: { dispose(): void | Promise<void> }[] = [];
                const executionRunId = `run-${accountId}`;
                try {
                    await fixture.registry.materializePluginMcpServers!({ scope: { kind: 'execution_run', executionRunId }, directory: fixture.happyHomeDir,
                        ...(accountId ? { requesterAccountId: accountId } : {}), addDisposable: attachment => attachments.push(attachment),
                        servers: [{ id: mcpPluginItemIdV1({ pluginId, localId: 'peer' }), name: 'tools', transport: { kind: 'http', url: 'http://127.0.0.1' },
                            scope: { executionRunId, directory: fixture.happyHomeDir } }] });
                } finally { await Promise.all(attachments.map(attachment => attachment.dispose())); }
                return seen.value;
            },
            'MCP server asked by an Action': async accountId => {
                const outcome = await executeContributedAction({ runtimeRegistry: fixture.registry, actionId: `${pluginId}/tools`, input: {},
                    context: { surface: 'plugin' }, ...(accountId ? { approvalContext: { runtimeAccountId: accountId, machineAdmission: admission(accountId) } } : {}) });
                return outcome.matched && outcome.result.ok ? outcome.result.result : outcome;
            },
            'service of a Connected Account': async accountId => {
                // The owner of somebody's Connected Accounts is made with that person's sign-in.
                const accounts = createQualifiedConnectedAccountEstablishedRuntimeOwner({
                    credentials: accountId ? credentialsFor(accountId) : { token: 'names-nobody', encryption: null }, getAccountEncryptionMode: async () => 'plain',
                    reloadController: { acquireRuntimeRegistry: async () => ({ registry: fixture.registry, release: async () => undefined }), isRuntimeRegistryCurrent: () => true },
                    configuration: { read: async () => null, secrets: { admit: async () => undefined, has: async () => false, read: async () => null } },
                });
                await accounts.invokeDirectMaterial({ account, sourceVersion: 'version-1', isCurrent: () => true,
                    material: { kind: 'qualified_connected_account', credential: { v: 1, values: { token: 'own-token' } }, configuration: null, authenticationModeId: 'token' },
                    operation: { kind: 'materialize', request: { kind: 'environment', keys: [] } } });
                return seen.value;
            },
            'text of a prompt asset': async accountId => {
                const blocks = await fixture.registry.resolvePromptAssetBlocks({ agentId: `${pluginId}/agent`, ...(accountId ? { requesterAccountId: accountId } : {}) });
                return blocks.map(block => block.text).join();
            },
        };
        for (const [name, readFor] of Object.entries(entries)) {
            const ask = async (accountId?: string) => { seen.value = null; return await readFor(accountId).catch((error: unknown) => ({ threw: String(error) })); };
            expect.soft(await ask(custodianAccountId), `${name}: owner`).toBe('private projects');
            expect.soft(await ask(), `${name}: names nobody`).toBe('private projects');
            const answer = await ask('resource-guest');
            expect.soft(typeof answer === 'string' ? { refused: answer } : answer, `${name}: guest`)
                .toEqual({ refused: 'plugin_host_access_resource_not_selected' });
        }
        // Somebody was admitted for a Run, and nobody knows who: no Resource that acts for a person. The prompt goes on without it.
        const leftOut = vi.fn();
        expect.soft(await fixture.registry.resolvePromptAssetBlocks({ agentId: `${pluginId}/agent`, requesterAccountId: null, onOptionalUnavailable: leftOut }))
            .toEqual([]);
        expect.soft(leftOut).toHaveBeenCalledExactlyOnceWith({ status: 'unavailable', reason: 'resource_unavailable' });
    } finally {
        home.mockRestore();
        installed.mockRestore();
        await fixture.dispose();
    }
});

it('keeps declared reads across retained activation replacement and identifies an undeclared ref without its payload', async () => {
    const pluginId = 'acme.resource-continuity';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { resources: [{
            id: 'status', kind: 'asset', path: 'status.txt', contentType: 'text/plain',
        }] } }),
        files: { 'daemon.mjs': 'export function activate() {}', 'status.txt': 'private resource contents' },
    }] });
    let registry = fixture.registry;
    let successor: ResolvedExecutablePluginRuntimeRegistry | undefined;
    // File logging is an OS boundary; keep the actual RPC, admission and Resource owners.
    const diagnostics = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const rpc = new RpcHandlerManager({ scopePrefix: 'resource-machine', encryptionMode: 'plain', logger: () => {} });
    registerDaemonContributionRegistryProjectionHandler(rpc, {
        resolveRuntimeRegistry: async () => registry,
        resolveGeneration: async () => registry.generation,
        resolveInstalledPackages: async () => [],
    });
    const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
    if (!occurrenceId) throw new Error('Missing admitted Resource occurrence');
    const read = (localId: string, expectedCallerOccurrenceId = occurrenceId) => rpc.invokeLocal(
        RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
            machineId: 'resource-machine', callerPluginId: pluginId, expectedCallerOccurrenceId,
            resource: { pluginId, localId },
        });
    try {
        const original = await read('status');
        expect(original).toMatchObject({ ok: true, bytesBase64: Buffer.from('private resource contents').toString('base64') });
        const component = fixture.registry.retainPluginActivationComponent?.(pluginId);
        if (!component) throw new Error('Missing retained Resource activation');
        successor = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir, contributes: fixture.registry.contributes,
            generationAuthority: fixture.committed, generation: fixture.registry.generation + 1,
            pluginIds: [pluginId], retainedActivationRegistryLeases: [component],
        });
        registry = successor;
        await fixture.registry.dispose();
        expect(await read('status')).toEqual(original);
        expect(await read('status', 'replaced-occurrence')).toMatchObject({
            ok: false, code: 'plugin_occurrence_stale', reason: 'stale_occurrence',
        });
        expect(await read('no-longer-declared')).toMatchObject({
            ok: false, code: 'plugin_resource_not_found', reason: 'not_found',
        });
        const refusals = diagnostics.mock.calls.filter(([message]) => message === '[PLUGIN RESOURCE] Read refused');
        expect(refusals).toHaveLength(2);
        expect(refusals).toContainEqual(['[PLUGIN RESOURCE] Read refused', {
            callerPluginId: pluginId, resourcePluginId: pluginId, resourceId: 'no-longer-declared',
            expectedCallerOccurrenceId: occurrenceId, generation: successor.generation,
            code: 'plugin_resource_not_found', reason: 'not_found', stage: 'plugin_resources.read',
        }]);
        expect(JSON.stringify(refusals)).not.toContain('private resource contents');
    } finally {
        diagnostics.mockRestore();
        await successor?.dispose();
        await fixture.dispose();
    }
});


it('resolves the named capture producer for another mounted plugin and retains caller and Machine admission', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
        manifest: createPluginManifestV2Fixture({ id: 'acme.viewer' }),
        files: { 'daemon.mjs': 'export function activate() {}' },
    }, {
        manifest: createPluginManifestV2Fixture({ id: 'acme.producer', contributes: { captureSources: [{
            id: 'screen', displayName: 'Capture', streamFamily: 'screen', supportedCodecs: ['image.mjpeg'],
        }] } }),
        files: { 'daemon.mjs': "export function activate(api) { api.captureSources.register('screen', { async start() { return { stop() {} }; } }); }" },
    }] });
    const capture = createMachineLiveStreamCaptureRegistry();
    const rpc = new RpcHandlerManager({ scopePrefix: 'capture-machine', encryptionMode: 'plain', logger: () => {} });
    registerDaemonContributionRegistryProjectionHandler(rpc, {
        resolveRuntimeRegistry: async () => fixture.registry, resolveInstalledPackages: async () => [],
        resolveCaptureRegistry: () => capture,
        resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_capture', machineId: 'capture-machine' }),
    });
    const occurrence = fixture.registry.readPluginOccurrenceId?.('acme.viewer');
    if (!occurrence) throw new Error('Missing mounted viewer occurrence');
    const request = { machineId: 'capture-machine', callerPluginId: 'acme.viewer', expectedCallerOccurrenceId: occurrence,
        reference: { kind: 'plugin', source: { pluginId: 'acme.producer', localId: 'screen' } } };
    try {
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, request)).toMatchObject({ ok: true,
            source: { sourceId: 'plugin:acme.producer/screen', requiresApproval: false } });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            expectedCallerOccurrenceId: 'retired' })).toMatchObject({ ok: false, code: 'plugin_occurrence_stale' });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            machineId: 'other-machine' })).toMatchObject({ ok: false, code: 'capture_source_denied' });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            reference: { kind: 'plugin', source: { pluginId: 'acme.producer', localId: 'missing' } } })).toMatchObject({ ok: false, code: 'capture_source_unavailable' });
    } finally { await fixture.dispose(); }
});

it('keeps a mounted development caller current when its capture producer is replaced', async () => {
    const viewer = createPluginManifestV2Fixture({ id: 'acme.capture-viewer',
        entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' } });
    const producer = createPluginManifestV2Fixture({ id: 'acme.capture-producer',
        entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' }, contributes: { captureSources: [{
        id: 'screen', displayName: 'Capture', streamFamily: 'screen', supportedCodecs: ['image.mjpeg'],
    }] } });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [viewer, producer].map(manifest => ({
        manifest, files: { 'daemon.mjs': `export const manifest = ${JSON.stringify(manifest)};
            export function activate(api) { ${manifest.id === producer.id
                ? "api.captureSources.register('screen', { async start() { return { stop() {} }; } });" : ''} }` },
    })) });
    let incumbent: ResolvedExecutablePluginRuntimeRegistry | undefined;
    let successor: typeof incumbent;
    try {
        const graphs = await Promise.all([viewer, producer].map(async manifest => {
            const rootPath = fixture.committed.generations.get(manifest.id)!.rootPath;
            const source = await resolveLocalPathPluginSource({ locator: rootPath });
            if (!source.ok) throw new Error('Missing authored development source');
            const authority = bindPluginRuntimeSourceAuthority({
                custody: { kind: 'development', registeredRootId: source.pluginRootPath },
                resolvedRoot: source.pluginRootPath, observedRevision: 1,
            });
            if (authority.kind !== 'development') throw new Error('Missing development authority');
            const candidate = await evaluateManifestPluginDevelopmentCandidate({ source, sourceAuthority: authority });
            return [manifest.id, candidate.graph] as const;
        }));
        incumbent = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir, contributes: fixture.registry.contributes,
            generationAuthority: fixture.committed, pluginIds: [viewer.id, producer.id],
            preparedDevelopmentActivationGraphsByPluginId: new Map(graphs),
        });
        let current = incumbent;
        const rpc = new RpcHandlerManager({ scopePrefix: 'capture-machine', encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => current, resolveInstalledPackages: async () => [],
            resolveCaptureRegistry: () => capture,
            resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_capture', machineId: 'capture-machine' }),
        });
        const capture = createMachineLiveStreamCaptureRegistry();
        const callerOccurrence = incumbent.readPluginOccurrenceId?.(viewer.id);
        if (!callerOccurrence) throw new Error('Missing mounted caller occurrence');
        const request = { machineId: 'capture-machine', callerPluginId: viewer.id, expectedCallerOccurrenceId: callerOccurrence,
            reference: { kind: 'plugin', source: { pluginId: producer.id, localId: 'screen' } } };
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, request)).toMatchObject({ ok: true });
        const retained = incumbent.retainPluginActivationComponent?.(viewer.id);
        if (!retained) throw new Error('Missing retained caller activation');
        successor = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir: fixture.happyHomeDir, contributes: incumbent.contributes,
            generationAuthority: fixture.committed, pluginIds: [producer.id],
            retainedActivationRegistryLeases: [retained],
            preparedDevelopmentActivationGraphsByPluginId: new Map(graphs.filter(([id]) => id === producer.id)),
        });
        current = successor;
        await incumbent.dispose();
        const replacement = await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, request);
        expect(replacement, JSON.stringify(replacement)).toMatchObject({ ok: true,
            source: { sourceId: 'plugin:acme.capture-producer/screen',
                sourceOccurrenceId: expect.any(String) } });
        expect(capture.resolve({ sourceId: 'plugin:acme.capture-producer/screen' })).toMatchObject({ ok: true,
            source: { plugin: { occurrenceId: successor.readPluginOccurrenceId?.(producer.id) } } });
        expect(successor.readPluginOccurrenceId?.(viewer.id)).toBe(callerOccurrence);
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            expectedCallerOccurrenceId: 'retired' })).toMatchObject({ ok: false, code: 'plugin_occurrence_stale' });
        expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, { ...request,
            reference: { kind: 'plugin', source: { pluginId: 'acme.unknown', localId: 'screen' } } })).toMatchObject({
                ok: false, code: 'capture_source_unavailable' });
    } finally {
        await successor?.dispose();
        await incumbent?.dispose();
        await fixture.dispose();
    }
});
