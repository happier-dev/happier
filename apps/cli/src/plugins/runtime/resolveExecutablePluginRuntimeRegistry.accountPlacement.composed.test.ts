import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import fastify from 'fastify';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ChangesResponseSchema } from '@happier-dev/protocol/changes';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker, createCommittedInputTypeDeps } from './invocation/actions/createCommittedContributedActionDeps';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { executeContributedAction } from './invocation/actions/executeContributedAction';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { registerAuthoredAccountActionRelease } from './accountPluginActions.testkit';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { installDaemonMachineAdmissionTransport, MachineAdmissionTransportUnavailableError } from '@/daemon/machineAdmissionTransport';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { logger } from '@/ui/logger';
import * as accountActions from '@/session/actions/executeAccountPluginAction';
import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import { executeAppliedDaemonPluginActionWithController } from '@/plugins/daemon/controlRoutes';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { accountScopeConsumerPluginId, accountScopeProtocol, manifest, ordinaryMachineSourcePluginId } from '@/session/actions/accountSessionMachineSource.testkit';
import * as persistence from '@/persistence';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { readCurrentAccountPluginExecutionSelection } from './accountPluginActivationSource';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import type { WorkflowActionApprovalContext } from '@/daemon/workflows/actionApproval';

it.each([
    { source: 'same plugin', action: 'exact-entry', pluginId: manifest.id },
    { source: 'another plugin without a targeted contribution', action: 'ordinary-machine-entry', pluginId: ordinaryMachineSourcePluginId },
])('reads Growth placement through a mounted Account Action on its history Machine ($source)', async ({ action, pluginId }) => {
    const accountId = 'history-owner';
    const serverIdentityId = 'growth-history-home';
    const machineId = 'history-machine';
    const origin = 'http://growth-history.test';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const app = fastify();
    const placementReads: Array<string | undefined> = [];
    const features = registerAccountHomeHttp(app, { accountId, serverId: serverIdentityId });
    const authored = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
        manifest, projectRoot: resolve(import.meta.dirname, '../../..'),
        entryPath: resolve(import.meta.dirname, '../../session/actions/accountSessionMachineSource.testkit.ts'),
    } });
    app.get('/v1/growth/sites/site-one/placement', async request => {
        placementReads.push(request.headers.authorization);
        return { placement: { revision: 1, placement: { kind: 'machine', machineId } } };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        throw new Error(`Unexpected fixture fetch: ${path}`);
    });
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        await runWithServerHttpBaseUrl(origin, () => authored.publishArtifacts(credentials));
        const machinePlugin = definePlugin({ id: pluginId, version: authored.manifest.version, entrypoints: { daemon: './daemon.mjs' }, actions: {
            'read-entry': { title: 'Read Machine history', surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
                inputSchema: defineProtocolObject({ key: defineProtocolString() }, { policy: 'closed' }),
                async run(_input, context) {
                    if (!context.services.growthPlacement) throw new PluginError({ code: 'growth_placement_unavailable' });
                    const record = await context.services.growthPlacement.read('site-one');
                    return { value: record?.placement.kind === 'machine' ? record.placement.machineId : 'missing' };
                } },
            'cli-only': { title: 'Read from the command line only', surfaces: ['cli'], dangerLevel: 'safe', readOnly: true,
                inputSchema: defineProtocolObject({ key: defineProtocolString() }, { policy: 'closed' }),
                run: async () => ({ value: 'reached' }) },
        } });
        runtime = await runWithServerHttpBaseUrl(origin, () => createAuthoredAdmittedPluginRuntimeFixture({
            runtimeOptions: { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() },
                externalActionHomeBinding: { serverId: serverIdentityId, serverIdentityId },
                resolveCurrentMachineId: () => machineId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }) },
            plugins: [{ manifest: machinePlugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
                instantiateCommittedModule: () => ({ activate: machinePlugin.activate }) }],
        }));
        const fixture = runtime;
        const handlers = new Map<string, RpcHandler>();
        registerDaemonContributionRegistryProjectionHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
            resolveRuntimeRegistry: async () => fixture.registry, resolveInstalledPackages: async () => [],
            resolvePluginProjectionExecutionOriginContext: () => ({ machineId, serverIdentityId }),
            resolveAccountPluginExecutionSelection: pluginId => readCurrentAccountPluginExecutionSelection({ pluginId, credentials, serverUrl: origin }),
        });
        let admission: NonNullable<RpcHandlerContext['machineAdmission']> = {
            actorAccountId: accountId, custodianAccountId: accountId, machineId, installationId: 'history-installation',
            role: 'manage', encryptionMode: 'plain',
        };
        // Only the socket is looped into the receiving host. The Account
        // Action selects and invokes its real mounted Machine child.
        const transport = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async params => {
            const handler = handlers.get(params.method);
            if (!handler) throw new Error(`Unexpected Machine RPC ${params.method}`);
            return runWithServerHttpBaseUrl(origin, () => Promise.resolve(handler(params.request, {
                signal: params.signal ?? new AbortController().signal,
                machineAdmission: admission, verifyMachineAdmissionCurrent: async () => true,
            })));
        });
        try {
            const executor = createCliActionExecutor({ token, credentials,
                happyHomeDir: fixture.happyHomeDir, sessionId: 'cli-global', mode: 'plain', ctx: null,
                serverId: configuration.activeServerId, serverIdentityId, serverHttpBaseUrl: origin });
            const invoke = () => executor.execute('action.invoke', {
                action: { pluginId: authored.pluginId, localId: action }, input: { key: 'issue56', machineId },
            }, { surface: 'cli' });
            expect(await invoke()).toEqual({ ok: true, result: { value: machineId } });
            if (pluginId === ordinaryMachineSourcePluginId) expect(await executor.execute('action.invoke', {
                action: { pluginId: authored.pluginId, localId: 'ordinary-machine-cli-only' }, input: { key: 'issue56', machineId },
            }, { surface: 'cli' })).toMatchObject({ ok: false, errorCode: 'plugin_action_unavailable' });

            // A Workflow's Account Action enters the installed Machine as its admitted Run, whose
            // Automation cause decides whether the child returns an accepted bill after Stop.
            const workflowRunId = 'history-run';
            const childContexts: Array<RpcHandlerContext['localActionContext']> = [];
            const workflow: WorkflowActionApprovalContext = { ...buildWorkflowActionContext({ runId: workflowRunId,
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
                source: { kind: 'automation', automationId: 'history-automation' },
                automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'history-schedule',
                    triggerRevision: 1, occurredAt: 1, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 1 } }),
            }), runtimeAccountId: accountId, serverId: configuration.activeServerId, serverIdentityId,
            workflowActionMachineTransport: { machineId, workflowRunId, invoke: async (method, request, options) => {
                childContexts.push(options?.localActionContext);
                return await runWithServerHttpBaseUrl(origin, async () => await handlers.get(method)!(request, {
                    signal: options?.signal ?? new AbortController().signal, machineAdmission: admission,
                    verifyMachineAdmissionCurrent: async () => true, localActionContext: options?.localActionContext,
                }));
            } } };
            const workflowRead = await executor.execute('action.invoke', {
                action: { pluginId: authored.pluginId, localId: action }, input: { key: 'issue56', machineId },
            }, workflow);
            expect(workflowRead, JSON.stringify(workflowRead)).toEqual({ ok: true, result: { value: machineId } });
            expect(childContexts).toEqual([expect.objectContaining({ actionCaller: expect.objectContaining({
                runId: workflowRunId,
                automation: expect.objectContaining({ cause: expect.objectContaining({ triggerKind: 'schedule' }) }),
            }) })]);

            admission = { ...admission, actorAccountId: 'other-account' };
            expect(await invoke()).toMatchObject({ ok: false, errorCode: 'growth_placement_unavailable' });
            expect(placementReads).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
        } finally { transport.mockRestore(); }
    } finally {
        fetch.mockRestore(); readCredentials.mockRestore(); restore(); await runtime?.dispose(); await app.close();
        resetActiveAccountSettingsSnapshotForTests();
    }
});

it('reads Growth placement on the Machine for its admitted Account through mounted reads and presses, and refuses missing guest custody', async () => {
    const accountId = 'growth-machine-owner';
    const machineId = 'growth-machine';
    const origin = 'http://growth-placement.test';
    const credentials = { token: 'e30.' + Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url') + '.signature', encryption: null };
    const app = fastify();
    const requests: (string | undefined)[] = [];
    registerAccountHomeHttp(app, { accountId, serverId: 'srv_growth-home' });
    app.get('/v1/growth/sites/site-one/placement', async request => {
        requests.push(request.headers.authorization);
        return { placement: null };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const plugin = definePlugin({ id: 'acme.growth-placement', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, actions: {
        read: { title: 'Read Growth placement', surfaces: ['cli', 'plugin', 'ui'], dangerLevel: 'safe', readOnly: true, run: async () => null },
    }, resources: {
        history: { source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface',
            runtime: { read: () => '', observe: () => ({ dispose() {} }) } },
    } });
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        runtime = await runWithServerHttpBaseUrl(origin, () => createAuthoredAdmittedPluginRuntimeFixture({
            runtimeOptions: { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() },
                externalActionHomeBinding: { serverId: 'srv_growth-home', serverIdentityId: 'srv_growth-home' },
                resolveCurrentMachineId: () => machineId,
                resolveCurrentMachineExecutionOriginContext: () => ({ machineId, serverIdentityId: 'srv_growth-home' }) },
            plugins: [{ manifest: { ...plugin.manifest, contributes: { ...plugin.manifest.contributes, ui: {
                ...plugin.manifest.contributes.ui,
                renderers: [{ id: 'history-panel', kind: 'declarative', root: { kind: 'text', text: 'History' } }],
                views: [{ id: 'history-page', container: 'appPage', target: { kind: 'app' }, renderer: 'history-panel' }],
            } } }, files: { 'daemon.mjs': `export function activate(api) {
                api.actions.register('read', async (_input, context) => ({
                    available: !!context.services.growthPlacement,
                    placement: (await context.services.growthPlacement?.read('site-one')) ?? null,
                }));
                api.resources.registerDynamicResource('history', {
                    async read({ readAction }) {
                        const result = await readAction({ pluginId: 'acme.growth-placement', localId: 'read' }, {});
                        if (!result.ok) throw new Error(result.errorCode);
                        return JSON.stringify(result.result);
                    },
                    observe() { return { dispose() {} }; },
                });
            }` } }],
            // Project the installed view so a mounted page press can name it as its caller.
            resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
        }));
        const invoke = (approvalContext: NonNullable<Parameters<typeof executeContributedAction>[0]['approvalContext']>) =>
            runWithServerHttpBaseUrl(origin, () => executeContributedAction({
                runtimeRegistry: runtime!.registry,
                actionId: buildQualifiedPluginContributionKey({ pluginId: plugin.manifest.id, localId: 'read' }),
                input: {}, context: { surface: 'cli' }, approvalContext,
            }));
        const own = await invoke({ serverId: 'srv_growth-home', runtimeAccountId: accountId });
        expect(own).toEqual({ matched: true, result: { ok: true, result: { available: true, placement: null } } });

        const guest = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: {
            serverIdentityId: 'srv_growth-home', accountId: 'growth-guest', custodianAccountId: accountId,
            authentication: { kind: 'account', tokenEpoch: 1 }, machineId: 'growth-machine', installationId: 'installation',
            actionId: 'action.invoke', requestId: 'guest-growth-read', requestEnvelopeDigest: 'A'.repeat(43),
            target: { kind: 'machine', machineId: 'growth-machine' },
        } });
        const refused = await invoke({ serverId: 'srv_growth-home', externalActionExecutionAuthorization: guest });
        expect(refused).toMatchObject({ matched: true, result: { ok: true, result: { available: false, placement: null } } });

        const fixture = runtime;
        const handlers = new Map<string, RpcHandler>();
        registerDaemonContributionRegistryProjectionHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolvePluginProjectionExecutionOriginContext: () => ({ machineId, serverIdentityId: 'srv_growth-home' }),
        });
        const readResource = handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)!;
        const pluginId = plugin.manifest.id;
        const occurrence = fixture.registry.readPluginOccurrenceId?.(pluginId);
        expect(occurrence).toBeDefined();
        const mounted = async (actorAccountId: string) => {
            const result = DaemonPluginUiResourceReadResponseSchema.parse(await runWithServerHttpBaseUrl(origin, () => readResource({
                machineId, callerPluginId: pluginId, expectedCallerOccurrenceId: occurrence,
                resource: { pluginId, localId: 'history' },
                context: { kind: 'surface', mountInstanceKey: `growth-history-${actorAccountId}`, launchInput: {} },
            }, { signal: new AbortController().signal, callerAuthority: 'present_user',
                machineAdmission: { actorAccountId, custodianAccountId: accountId, machineId,
                    installationId: 'installation', role: 'use', encryptionMode: 'plain' },
                verifyMachineAdmissionCurrent: async () => true,
            })));
            if (!result.ok) throw new Error(result.code);
            return JSON.parse(Buffer.from(result.bytesBase64, 'base64').toString('utf8'));
        };
        expect(await mounted('growth-guest')).toEqual({ available: false, placement: null });
        expect(await mounted(accountId)).toEqual({ available: true, placement: null });

        // A mounted page press reaches the same Machine over its direct Action RPC.
        const executeAction = handlers.get(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)!;
        const sourceCustody = fixture.registry.readPluginSourceCustody?.(pluginId);
        const materializationRef = fixture.registry.resolveCurrentPluginMaterializationRef?.(pluginId);
        const press = (actorAccountId: string) => runWithServerHttpBaseUrl(origin, () => executeAction({
            machineId, qualifiedActionId: buildQualifiedPluginContributionKey({ pluginId, localId: 'read' }),
            expectedContributorOccurrenceId: occurrence, executionSurface: 'ui', input: {},
            invocation: { kind: 'mountedPluginSurface', mountedBinding: { pluginId, contributionLocalId: 'history-page',
                occurrenceId: occurrence, sourceCustody, materializationRef } },
        }, { signal: new AbortController().signal, callerAuthority: 'present_user',
            machineAdmission: { actorAccountId, custodianAccountId: accountId, machineId,
                installationId: 'installation', role: 'use', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
        }));
        const guestPress = await press('growth-guest');
        expect(guestPress, JSON.stringify(guestPress)).toMatchObject({ ok: true, result: { available: false, placement: null } });
        const ownerPress = await press(accountId);
        expect(ownerPress, JSON.stringify(ownerPress)).toMatchObject({ ok: true, result: { available: true, placement: null } });
        expect(requests).toEqual(Array.from({ length: 3 }, () => `Bearer ${credentials.token}`));
    } finally {
        await runtime?.dispose();
        restore();
        await app.close();
    }
});

it.each(['local', 'restoring', 'workflow requester'] as const)('retains Account custody through Machine Actions and Resource reads (%s)', async (scenario) => {
    const accountId = 'local-placement-owner';
    const origin = 'http://local-placement.test';
    const credentials = { token: 'e30.' + Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url') + '.signature', encryption: null };
    // Stored sign-in and Home HTTP are the boundaries; control admission,
    // nested SDK dispatch, placement and Account activation stay real.
    const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const socket = await createRequesterCurrentnessSocketHarness();
    const app = fastify();
    const requests: string[] = [];
    const bearers: string[] = [];
    const homeCalls: Array<{ method: string; path: string; bearer: string; signed: boolean; frame?: { authorization?: Record<string, string>; body?: unknown }; readMarker: boolean }> = [];
    app.addHook('onRequest', async request => {
        requests.push(`${request.method} ${request.url}`);
        bearers.push(`${request.url} ${String(request.headers.authorization ?? '')}`);
    });
    app.addHook('preValidation', async request => {
        homeCalls.push({ method: request.method, path: request.url, bearer: String(request.headers.authorization ?? ''),
            // A signed request carries its proof headers in the encoded body (the body is parsed by now).
            signed: Boolean(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]
                || (request.body as { authorization?: { machineSignature?: unknown; executionAuthorization?: unknown } } | undefined)
                    ?.authorization?.machineSignature),
            frame: (request.body as { authorization?: Record<string, string>; body?: unknown } | undefined),
            readMarker: request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] === EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1 });
    });
    const features = registerAccountHomeHttp(app, { accountId, serverId: 'placement-home' });
    app.get('/v2/changes', async () => ChangesResponseSchema.parse({ changes: [], nextCursor: 0 }));
    app.post('/v2/sessions/spawned-on-machine/archive', async () => ({ archivedAt: 1 }));
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        throw new Error(`Unexpected fixture fetch: ${path}`);
    });
    const authored = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
        manifest, projectRoot: resolve(import.meta.dirname, '../../..'),
        entryPath: resolve(import.meta.dirname, '../../session/actions/accountSessionMachineSource.testkit.ts'),
    } });
    app.get('/v2/sessions/spawned-on-machine', async () => ({ session: {
        id: 'spawned-on-machine', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'session-machine' }), metadataVersion: 1,
        dataEncryptionKey: null, agentState: null, agentStateVersion: 0,
        responsibleAccountId: null, responsibleAccount: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    } }));
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        await runWithServerHttpBaseUrl(origin, () => authored.publishArtifacts(credentials));
        const parentId = accountScopeConsumerPluginId;
        const parent = definePlugin({ id: parentId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
          contributionPoints: { 'account-scopes': accountScopeProtocol.point() },
          inputTypes: { source: { title: 'Source', semantic: 'configured-source', valueSchema: { type: 'string' }, options: { resource: 'sources' } } },
          resources: { sources: { source: 'dynamic', scope: 'global', kind: 'config', contentType: 'application/json',
            runtime: { read: async () => '', observe: () => ({ dispose() {} }) } } },
          actions: {
            start: { title: 'Start', surfaces: ['cli', 'plugin'], dangerLevel: 'safe', run: async () => null },
            link: { title: 'Link', surfaces: ['cli', 'plugin'], dangerLevel: 'safe', run: async () => null },
            scope: { title: 'Scope', surfaces: ['cli', 'plugin'], dangerLevel: 'safe', run: async () => null },
            effects: { title: 'Effects', surfaces: ['cli', 'plugin'], dangerLevel: 'safe', run: async () => null },
            'read-set': { title: 'Read Sessions', surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
                sessionTarget: { field: 'sessionIds.*', cardinality: 'many' },
                inputSchema: defineProtocolObject({ sessionIds: defineProtocolArray(defineProtocolString()) }, { policy: 'closed' }),
                run: input => input.sessionIds },
            watch: { title: 'Watch', surfaces: ['cli', 'ui'], dangerLevel: 'safe',
                inputSchema: defineProtocolObject({ source: defineProtocolString() }, { policy: 'closed' }),
                inputHints: { fields: [{ path: 'source', title: 'Source', widget: 'select', inputType: { pluginId: parentId, localId: 'source' } }] },
                run: async () => null },
        } });
        runtime = await runWithServerHttpBaseUrl(origin, () => createAuthoredAdmittedPluginRuntimeFixture({
            runtimeOptions: { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() },
                externalActionHomeBinding: { serverId: 'placement-home', serverIdentityId: 'placement-home' } },
            plugins: [{ manifest: parent.manifest, files: { 'daemon.mjs': `export function activate(api) {
                api.actions.register('start', (input, context) => context.services.actions.execute({ pluginId: 'acme.machine-placement-parent', localId: 'link' }, input));
                api.actions.register('link', (input, context) => context.services.actions.execute({ pluginId: 'acme.account-session-source', localId: 'account-only' }, input));
                api.actions.register('effects', (input, context) => context.services.actions.execute({ pluginId: 'acme.account-session-source', localId: 'home-effects' }, {}));
                api.actions.register('scope', (input, context) => context.services.actions.execute({ pluginId: 'acme.account-session-source', localId: 'account-scope' }, {}));
                api.actions.register('read-set', input => input.sessionIds);
                api.actions.register('watch', async (_input, context) => {
                    const observation = context.services.targetedContributions.observeForSelf(
                        ${JSON.stringify(parent.contributionPoints['account-scopes'])}, { onInvalidated() {} },
                    );
                    try {
                        const snapshot = await observation.readCurrent({ signal: context.signal });
                        return await context.services.actions.executeAdmittedTargetedOperation(snapshot.contributions[0].operations.read, {});
                    } finally { observation.dispose(); }
                });
                api.resources.registerDynamicResource('sources', {
                    async read({ readAction, signal }) {
                        const result = await readAction({ pluginId: 'acme.account-session-source', localId: 'account-scope' }, {}, { signal });
                        return JSON.stringify(result.ok ? { options: [{ value: 'selected-source', label: 'Selected source' }] } : result);
                    },
                    observe() { return { dispose() {} }; },
                });
            }` } }, { manifest, files: { 'daemon.mjs': `export function activate(api) {
                const unexpectedMachineRead = () => { throw new Error('The local fixture does not own the attached Session Machine'); };
                api.actions.register('read', unexpectedMachineRead);
                api.actions.register('read-entry', unexpectedMachineRead);
            }` } }],
        }));
        await runWithServerHttpBaseUrl(origin, () => ensureCliActionPolicySettings(credentials, origin));
        const { controller, registry } = runtime;
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
                tryAcquireRuntimeRegistryLease: () => controller.tryAcquireRuntimeRegistry(),
            }),
            invokeContributedAction: createCommittedContributedActionInvoker({
                acquireRuntimeRegistryLease: () => controller.acquireRuntimeRegistry(),
            }),
            ...createCommittedInputTypeDeps({ acquireRuntimeRegistryLease: () => controller.acquireRuntimeRegistry() }),
        });
        const actionId = formatQualifiedPluginActionId({ pluginId: parentId, localId: 'watch' });
        const fixtureShutdown = Promise.withResolvers<void>();
        const initialization = scenario === 'restoring' ? runWithServerHttpBaseUrl(origin, () => registry.activatePluginsForValidation([parentId])) : undefined;
        if (initialization) controller.setRuntimeInitialization(Promise.race([initialization, fixtureShutdown.promise]));
        try {
            const options = await runWithServerHttpBaseUrl(origin, () => executor.execute('action.options.resolve',
                { actionId, fieldPath: 'source', draftInput: {} }, { surface: 'cli', signal: AbortSignal.timeout(10_000) }));
            expect(options, JSON.stringify(options)).toMatchObject({ ok: true, result: { options: [{ value: 'selected-source' }] } });
        } finally {
            fixtureShutdown.resolve();
            await initialization;
        }
        if (scenario === 'restoring') return;
        if (scenario === 'local') {
            const result = await runWithServerHttpBaseUrl(origin, () => executeAppliedDaemonPluginActionWithController({
                actionId: buildQualifiedPluginContributionKey({ pluginId: parentId, localId: 'start' }), input: { sessionId: 'spawned-on-machine' },
                surface: 'cli', defaultSessionId: 'spawned-on-machine',
            }, runtime!.controller));
            expect(result, JSON.stringify(requests)).toEqual({ matched: true, result: { ok: true, result: { value: 'account-only' } } });
        }
        const requesterAccountId = scenario === 'workflow requester' ? 'workflow-requester' : accountId;
        const requesterCredentials = scenario === 'workflow requester'
            ? { token: `e30.${Buffer.from(JSON.stringify({ sub: requesterAccountId })).toString('base64url')}.signature`, encryption: null }
            : credentials;
        const localHome = { serverId: configuration.activeServerId, serverApiUrl: origin };
        await runWithServerHttpBaseUrl(localHome, () => ensureCliActionPolicySettings(requesterCredentials, origin));
        const watchAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'watch-root', binding: {
            serverIdentityId: 'placement-home', accountId: requesterAccountId, custodianAccountId: accountId,
            authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
            machineId: 'session-machine', installationId: 'installation', actionId: 'action.invoke', requestId: 'watch-submit',
            requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'session-machine' },
        } });
        // Supply the host-local custody produced at signed Watch admission.
        const isCurrent = async () => true;
        const projected = await projectRequesterAccountActionAuthorization({ authorization: watchAuthorization,
            serverIdentityId: 'placement-home', bootstrap: { credentials: requesterCredentials, serverHttpBaseUrl: origin, isCurrent,
                attribution: { serverId: localHome.serverId, accountId: requesterAccountId, machineId: 'session-machine', installationId: 'installation' } },
        });
        const snapshot = runWithServerHttpBaseUrl(localHome, getActiveAccountSettingsSnapshot);
        if (!projected || !snapshot) throw new Error('Expected admitted Watch Account custody');
        const requesterAuthorization = rebindRequesterAccountActionContext(projected, projected, {
            authorization: projected, credentials: requesterCredentials, serverHttpBaseUrl: origin, isCurrent,
            savedSecretOperationContext: runWithServerHttpBaseUrl(localHome, () =>
                createInvocationSavedSecretOperationContextV1({ credentials: requesterCredentials, snapshot, serverHttpBaseUrl: origin, isCurrent })),
            accountSettingsContext: { ...snapshot, whenRefreshed: null },
            accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
            resolveEncryption: async () => null, refreshAccountSettings: isCurrent,
            subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
        });
        const expectedContributorOccurrenceId = registry.readPluginOccurrenceId(parentId);
        if (!expectedContributorOccurrenceId) throw new Error('Expected mounted Watch occurrence');
        const watch = await runWithServerHttpBaseUrl(origin, () => executor.execute('action.invoke', {
            action: { pluginId: parentId, localId: 'watch' }, expectedContributorOccurrenceId,
            input: { source: 'selected-source' },
        }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: 'placement-home', serverIdentityId: 'placement-home',
            ...(scenario === 'workflow requester' ? { defaultSessionId: 'workflow-routing-session' } : {}),
            actionRequestId: watchAuthorization.binding.requestId,
            externalActionTarget: watchAuthorization.binding.target,
            externalActionExecutionAuthorization: requesterAuthorization,
            signExternalActionApprovalInput: () => { throw new Error('A safe Watch setup should settle without signing an approval'); },
        }));
        expect(watch).toEqual({ ok: true, result: { scope: { serverId: 'placement-home', accountId: requesterAccountId } } });
        if (scenario === 'workflow requester') return;
        // A received request with missing private custody must not borrow the
        // Machine owner's Account, even though the same local runtime is ready.
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'remote-root', binding: {
            serverIdentityId: 'placement-home', accountId: 'remote-requester', custodianAccountId: accountId,
            authentication: { kind: 'account', tokenEpoch: 1 }, machineId: 'session-machine', installationId: 'installation',
            actionId: 'action.invoke', requestId: 'remote-request', requestEnvelopeDigest: 'A'.repeat(43),
            target: { kind: 'machine', machineId: 'session-machine' },
        } });
        const remote = await runWithServerHttpBaseUrl(origin, () => executeContributedAction({
            runtimeRegistry: runtime!.registry,
            actionId: buildQualifiedPluginContributionKey({ pluginId: parent.manifest.id, localId: 'start' }),
            input: { sessionId: 'spawned-on-machine' }, context: { surface: 'cli' },
            approvalContext: { externalActionExecutionAuthorization: authorization },
        }));
        expect(remote).toMatchObject({ matched: true, result: { ok: false,
            errorCode: 'plugin_action_execution_placement_unavailable' } });
        // Session-only RPC authority cannot become the Machine owner's Account
        // authority when the Action invokes another contributed Action.
        const sessionScoped = await runWithServerHttpBaseUrl(origin, () => executeContributedAction({
            runtimeRegistry: runtime!.registry,
            actionId: buildQualifiedPluginContributionKey({ pluginId: parent.manifest.id, localId: 'start' }),
            input: { sessionId: 'spawned-on-machine' }, context: { surface: 'cli' },
            approvalContext: { rpcSessionAuthorization: { kind: 'session.write', sessionId: 'spawned-on-machine' } },
        }));
        expect(sessionScoped).toMatchObject({ matched: true, result: { ok: false,
            errorCode: 'plugin_action_execution_placement_unavailable' } });
        // A guest admitted to the owner's Machine (Manage grant) must not run
        // Account Actions as the Machine owner, even with a current admission.
        const guest = await runWithServerHttpBaseUrl(origin, () => executeContributedAction({
            runtimeRegistry: runtime!.registry,
            actionId: buildQualifiedPluginContributionKey({ pluginId: parent.manifest.id, localId: 'start' }),
            input: { sessionId: 'spawned-on-machine' }, context: { surface: 'cli' },
            approvalContext: { runtimeAccountId: 'machine-guest',
                machineAdmission: { actorAccountId: 'machine-guest', custodianAccountId: accountId, machineId: 'session-machine',
                    installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
                verifyMachineAdmissionCurrent: async () => true },
        }));
        expect(guest).toMatchObject({ matched: true, result: { ok: false,
            errorCode: 'plugin_action_execution_placement_unavailable' } });
        // Another Account's automation on this Machine carries only its work
        // attribution; it must not borrow the Machine owner's Account either.
        const attributedWork = (requesterAccountId: string) => ({ requesterWorkAttributionV1: {
            serverId: 'placement-home', accountId: requesterAccountId, machineId: 'session-machine', installationId: 'installation',
        } });
        const automation = (requesterAccountId: string) => runWithServerHttpBaseUrl(origin, () => executeContributedAction({
            runtimeRegistry: runtime!.registry,
            actionId: buildQualifiedPluginContributionKey({ pluginId: parent.manifest.id, localId: 'start' }),
            input: { sessionId: 'spawned-on-machine' }, context: { surface: 'cli' },
            approvalContext: attributedWork(requesterAccountId),
        }));
        const readSet = (requesterAccountId: string) => runWithServerHttpBaseUrl(origin, () => registry.targetActionInvocations!.invoke({
            pluginId: parent.manifest.id, localId: 'read-set', surface: 'plugin', input: { sessionIds: ['spawned-on-machine'] },
            approvalContext: { ...attributedWork(requesterAccountId), authority: 'account_automation' },
        }));
        // An API-token root of this runtime's own Account runs the Account-target child through the same owner as direct
        // ingress (real token projection); another Account's token, a revoked token and a missing projection are refused,
        // and the installed Account's bearer is never sent on the token's behalf.
        const { API_TOKEN_FULL_GRANT_V1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
        const { prepareApiTokenDeploymentAccountProjection } = await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
        const tokenDisposers: Array<() => void> = [];
        const tokenRoot = async (tokenAccountId: string, options: { projection?: boolean; current?: () => boolean; installationId?: string } = {}) => {
            const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `token-root-${tokenAccountId}`, binding: {
                serverIdentityId: 'placement-home', accountId: tokenAccountId, principalId: tokenAccountId, credentialId: 'token-credential',
                grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: accountId, accountEncryptionMode: 'plain',
                machineId: 'session-machine', installationId: options.installationId ?? 'installation', actionId: 'action.invoke',
                requestId: `token-${tokenAccountId}`, requestEnvelopeDigest: 'A'.repeat(43),
                target: { kind: 'machine', machineId: 'session-machine' },
            } });
            if (options.projection !== false) {
                Object.defineProperty(root, 'requesterHttpProjection', { enumerable: false, value: {
                    accountId: tokenAccountId, serverId: 'placement-home', serverIdentityId: 'placement-home', serverHttpBaseUrl: origin,
                    accountEncryptionMode: 'plain', isCurrent: async () => options.current?.() ?? true,
                    createRequestHeaders: async () => ({ 'x-token-signed': 'proof' }),
                } });
                const prepared = await prepareApiTokenDeploymentAccountProjection(root);
                if (prepared) tokenDisposers.push(prepared.dispose);
            }
            return root;
        };
        const startAs = (root: Awaited<ReturnType<typeof tokenRoot>>) => runWithServerHttpBaseUrl(origin, () => executeContributedAction({
            runtimeRegistry: runtime!.registry,
            actionId: buildQualifiedPluginContributionKey({ pluginId: parent.manifest.id, localId: 'scope' }),
            input: {}, context: { surface: 'cli' },
            approvalContext: { externalActionExecutionAuthorization: root, authority: 'account_automation', serverId: 'placement-home',
                serverIdentityId: 'placement-home', actionRequestId: root.binding.requestId, externalActionTarget: root.binding.target,
                externalActionCredential: { accountId: root.binding.accountId, principalId: root.binding.accountId, credentialId: 'token-credential', grant: API_TOKEN_FULL_GRANT_V1 },
                signExternalActionApprovalInput: async () => ({ v: 1 as const, machineId: 'session-machine', installationId: 'installation', signature: 'fixture' }) as never },
        }));
        // A child with a Home read and a Home write signs both as the token (credential and installation signature), never the installed bearer.
        const installation = await readOrCreateInstallationIdentity();
        const effectsAs = async (installationId: string) => {
            const root = await tokenRoot(accountId, { installationId });
            const before = homeCalls.length;
            await runWithServerHttpBaseUrl(origin, () => executeContributedAction({
                runtimeRegistry: runtime!.registry,
                actionId: buildQualifiedPluginContributionKey({ pluginId: parent.manifest.id, localId: 'effects' }),
                input: {}, context: { surface: 'cli' },
                approvalContext: { externalActionExecutionAuthorization: root, authority: 'account_automation', serverId: 'placement-home',
                    serverIdentityId: 'placement-home', actionRequestId: root.binding.requestId, externalActionTarget: root.binding.target,
                    externalActionCredential: { accountId, principalId: accountId, credentialId: 'token-credential', grant: API_TOKEN_FULL_GRANT_V1 },
                    signExternalActionApprovalInput: async () => ({ v: 1 as const, machineId: 'session-machine', installationId, signature: 'fixture' }) as never },
            }));
            return Object.assign(homeCalls.slice(before).filter(call => call.path.startsWith('/v2/sessions/spawned-on-machine')), { root });
        };
        const signedEffects = await effectsAs(installation.installationId);
        expect(signedEffects.length, JSON.stringify(signedEffects)).toBeGreaterThan(0);
        expect(signedEffects.every(call => call.signed && !call.bearer), JSON.stringify(signedEffects)).toBe(true);
        // Home applies the token's limits from the root proof named in the frame: each frame must name this token root,
        // and its installation signature must verify over exactly this request for that root's installation.
        for (const call of signedEffects) {
            const proof = call.frame?.authorization;
            expect(proof?.executionAuthorization).toBe(signedEffects.root.token);
            // The read spends the root's own effect; the write signs its native effect beneath the same root proof.
            expect(proof?.effectActionId).toBe(call.path.endsWith('/archive') ? 'session.archive' : signedEffects.root.binding.actionId);
            expect(signedEffects.root.binding).toMatchObject({ accountId, installationId: installation.installationId, credentialId: 'token-credential' });
            expect(verifyExternalActionMachineRequestV1({ authorizationToken: signedEffects.root.token, target: signedEffects.root.binding.target,
                installationId: installation.installationId, requestId: signedEffects.root.binding.requestId, effectActionId: proof!.effectActionId!,
                method: call.readMarker ? 'GET' : call.method, path: call.path, body: call.frame?.body,
                signature: proof!.machineSignature!, publicKey: decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url') })).toBe(true);
        }
        // An installation that is not the root's own installation cannot sign for it: no Home request is sent.
        expect((await effectsAs('another-installation')).length).toBe(0);
        // Control: the runtime's own Account activation reads the Account's plugin availability with its own bearer, with no token involved.
        const bearersBeforeControl = bearers.length;
        expect(await runWithServerHttpBaseUrl(origin, () => executeContributedAction({
            runtimeRegistry: runtime!.registry,
            actionId: buildQualifiedPluginContributionKey({ pluginId: parent.manifest.id, localId: 'scope' }),
            input: {}, context: { surface: 'cli' }, approvalContext: { serverId: 'placement-home', runtimeAccountId: accountId },
        }))).toMatchObject({ matched: true, result: { ok: true } });
        const ownAccountPaths = new Set(bearers.slice(bearersBeforeControl).filter(value => value.endsWith(` Bearer ${credentials.token}`))
            .map(value => value.split(' ')[0]));
        const bearersBeforeTokens = bearers.length;
        expect(await startAs(await tokenRoot(accountId))).toEqual({ matched: true, result: { ok: true, result: { scope: { serverId: 'placement-home', accountId } } } });
        expect(await startAs(await tokenRoot('other-token-account'))).toMatchObject({ matched: true, result: { ok: false } });
        let live = true;
        const revocable = await tokenRoot(accountId, { current: () => live });
        live = false;
        expect(await startAs(revocable)).toMatchObject({ matched: true, result: { ok: false } });
        expect(await startAs(await tokenRoot(accountId, { projection: false }))).toMatchObject({ matched: true, result: { ok: false } });
        // Whatever the installed bearer was sent during the token cases is that same runtime-owned activation work.
        expect(bearers.slice(bearersBeforeTokens).filter(value => value.endsWith(` Bearer ${credentials.token}`))
            .map(value => value.split(' ')[0]).filter(path => !ownAccountPaths.has(path))).toEqual([]);
        for (const dispose of tokenDisposers) dispose();
        expect(await automation('requester-b')).toMatchObject({ matched: true, result: { ok: false,
            errorCode: 'plugin_action_execution_placement_unavailable' } });
        expect(await automation(accountId)).toEqual({ matched: true, result: { ok: true, result: { value: 'account-only' } } });
        expect(await readSet('requester-b')).toMatchObject({ status: 'unavailable', code: 'session_target_unavailable' });
        expect(await readSet(accountId)).toMatchObject({ status: 'executed', value: {
            kind: 'sessionReadSet', result: ['spawned-on-machine'], failures: [],
        } });
    } finally {
        await runtime?.dispose(); await socket.close(); restore(); await app.close(); fetch.mockRestore(); readCredentials.mockRestore(); resetActiveAccountSettingsSnapshotForTests();
    }
});

it('runs a Session-targeted manual Workflow Account child on its Home profile', async () => {
    const accountId = 'manual-workflow-owner';
    const profileId = configuration.activeServerId;
    const homeId = 'srv_manual-workflow-home';
    const origin = 'http://manual-workflow.test';
    const sessionId = 'manual-workflow-session';
    const machineId = 'manual-workflow-machine';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId, serverId: homeId });
    const authored = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
        manifest, projectRoot: resolve(import.meta.dirname, '../../..'),
        entryPath: resolve(import.meta.dirname, '../../session/actions/accountSessionMachineSource.testkit.ts'),
    } });
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: {
        id: sessionId, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        encryptionMode: 'plain', metadata: JSON.stringify({ machineId }), metadataVersion: 1,
        dataEncryptionKey: null, agentState: null, agentStateVersion: 0,
        responsibleAccountId: null, responsibleAccount: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    } }));
    await app.ready();
    expect(profileId).not.toBe(homeId);
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        throw new Error(`Unexpected fixture fetch: ${path}`);
    });
    const diagnostics = vi.spyOn(logger, 'warnLocalFile');
    const accountExecution = vi.spyOn(accountActions, 'executeAccountPluginAction');
    const previousIsDaemon = configuration.isDaemonProcess;
    (configuration as { isDaemonProcess: boolean }).isDaemonProcess = true;
    const admitted: Parameters<CliActionMachineAdmissionTransport>[0][] = [];
    const release = installDaemonMachineAdmissionTransport({
        serverId: profileId, accountId,
        transport: async request => {
            admitted.push(request);
            return { status: 'accepted', localId: request.localId };
        },
    });
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        await runWithServerHttpBaseUrl(origin, () => authored.publishArtifacts(credentials));
        // Like the Triage Prepare Action, this Machine Action takes an exact
        // Session operand and calls an Account Action through the mounted runtime.
        const parent = definePlugin({ id: accountScopeConsumerPluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
            contributionPoints: { 'account-scopes': accountScopeProtocol.point() },
            actions: {
                message: {
                    title: 'Send a Workflow message', surfaces: ['agent', 'cli', 'plugin'], dangerLevel: 'safe',
                    sessionTarget: { field: 'sessionId', cardinality: 'one' },
                    inputSchema: defineProtocolObject({ sessionId: defineProtocolString() }, { policy: 'closed' }),
                    async run(input, context) {
                        return await context.services.actions.execute(
                            { pluginId: manifest.id, localId: 'workflow-send' }, input,
                        );
                    },
                },
                prepare: { title: 'Prepare selected change', surfaces: ['agent', 'cli', 'plugin'], dangerLevel: 'safe',
                    sessionTarget: { field: 'sessionId', cardinality: 'one' },
                    inputSchema: defineProtocolObject({ sessionId: defineProtocolString() }, { policy: 'closed' }),
                    async run(_input, context) {
                        const observation = context.services.targetedContributions.observeForSelf(
                            parent.contributionPoints['account-scopes'], { onInvalidated() {} },
                        );
                        try {
                            const snapshot = await observation.readCurrent({ signal: context.signal });
                            return await context.services.actions.executeAdmittedTargetedOperation(snapshot.contributions[0].operations.read, {});
                        } finally {
                            observation.dispose();
                        }
                    },
                },
            } });
        runtime = await runWithServerHttpBaseUrl(origin, () => createAuthoredAdmittedPluginRuntimeFixture({
            runtimeOptions: { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() },
                externalActionHomeBinding: { serverId: profileId, serverIdentityId: homeId },
                resolveCurrentMachineId: () => machineId,
                resolveCurrentMachineExecutionOriginContext: () => ({ machineId, serverIdentityId: homeId }) },
            plugins: [{ manifest: parent.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
                instantiateCommittedModule: () => ({ activate: parent.activate }) }, {
                manifest, files: { 'daemon.mjs': `export function activate(api) {
                    const unexpectedMachineRead = () => { throw new Error('The local fixture does not own the attached Session Machine'); };
                    api.actions.register('read', unexpectedMachineRead);
                    api.actions.register('read-entry', unexpectedMachineRead);
                }` },
            }],
        }));
        await runWithServerHttpBaseUrl(origin, () => ensureCliActionPolicySettings(credentials, origin));
        const { controller } = runtime;
        const invoke = createCommittedContributedActionInvoker({
            acquireRuntimeRegistryLease: () => controller.acquireRuntimeRegistry(),
        });
        const boundHomes: Array<string | undefined> = [];
        const executor = createActionExecutor({
            ...createCliActionDeps({ credentials, token, sessionId: '', mode: 'plain', ctx: null,
                serverId: profileId, serverIdentityId: homeId, serverHttpBaseUrl: origin }),
            listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
                tryAcquireRuntimeRegistryLease: () => controller.tryAcquireRuntimeRegistry(),
            }),
            invokeContributedAction: request => {
                boundHomes.push(request.context.serverId);
                return invoke(request);
            },
        });
        const runStep = (localId: string) => {
            const workflow = buildWorkflowActionContext({
                runId: 'manual-prepare-run',
                invocationRecordId: localId,
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
            });
            return runWithServerHttpBaseUrl({ serverId: profileId, serverApiUrl: origin }, () =>
                executor.execute('action.invoke', {
                    action: { pluginId: parent.manifest.id, localId }, input: { sessionId },
                }, { ...workflow, serverId: profileId, serverIdentityId: homeId, runtimeAccountId: accountId }));
        };
        const result = await runStep('prepare');
        expect(boundHomes).toEqual([homeId]);
        expect(configuration.isDaemonProcess).toBe(true);
        const accountHostIds = accountExecution.mock.calls.map(([request]) => request.host.serverId);
        const admissionFailure = diagnostics.mock.calls.some(([, details]) =>
            (details as { message?: string } | undefined)?.message === new MachineAdmissionTransportUnavailableError().message);
        expect({ result, admissionFailure, accountHostIds }).toEqual({
            result: { ok: true, result: { scope: { serverId: homeId, accountId } } },
            admissionFailure: false, accountHostIds: [profileId],
        });
        const message = await runStep('message');
        const sendDiagnostics = diagnostics.mock.calls.map(([event, detail]) => ({ event, detail }));
        expect(message, message.ok ? undefined : JSON.stringify({ details: message.details, sendDiagnostics })).toMatchObject({
            ok: true, result: { status: 'accepted' },
        });
        expect(admitted).toMatchObject([{ sessionId, targetMachineId: machineId }]);
    } finally {
        release();
        (configuration as { isDaemonProcess: boolean }).isDaemonProcess = previousIsDaemon;
        accountExecution.mockRestore();
        diagnostics.mockRestore();
        fetch.mockRestore();
        readCredentials.mockRestore();
        restoreHttp();
        await runtime?.dispose();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
    }
});
