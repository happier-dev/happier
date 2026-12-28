import fastify from 'fastify';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { configuration, reloadConfiguration } from '@/configuration';
import { homeSavedSecretFixture } from '@/settings/secrets/savedSecretCatalog.testkit';
import * as persistence from '@/persistence';
import type { StoredCredentials } from '@/persistence';
import { prepareRequesterSessionBootstrap, type AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import {
    commitActiveNotificationChannelCatalog,
    getActiveAccountSettingsSnapshotLifetimeToken,
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatCliActionFailureText } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { notificationCatalogFixture } from '@/notifications/activity/activityNotification.testkit';
import { createCliNotificationActionDeps } from '@/session/actions/cliActionDeps/notifications';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { executeContributedAction } from './executeContributedAction';

const pluginId = 'acme.requester-secret';
const secretId = 'account-token';
const serverId = 'secret-custody-home';
const serverIdentityId = 'srv_secret_custody_home';
const machineId = 'installed-machine';
const installationId = 'installed-slot';
const custodianAccountId = 'installed-account';
const requesterAccountId = 'other-person';
const installedSecretValue = 'installed-account-secret-value';
const requesterSecretValue = 'requester-account-secret-value';

const credential = (accountId: string): StoredCredentials => ({
    token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    credentialProvenance: 'stored_session',
    encryption: null,
});

/** Each person's own Saved Secret as their Home keeps it, and the plugin's binding to it in their Settings. */
const installedSecret = homeSavedSecretFixture({ resourceId: 'installed-resource', name: 'Token', value: installedSecretValue, ownerAccountId: custodianAccountId });
const requesterSecret = homeSavedSecretFixture({ resourceId: 'requester-resource', name: 'Token', value: requesterSecretValue, ownerAccountId: requesterAccountId });
const accountSecretSettings = (savedSecretId: string) => ({
    pluginSecretBindingsV1: {
        [JSON.stringify([pluginId, 'account', secretId])]: {
            pluginId, custody: 'account', localId: secretId, savedSecretId, createdForBinding: true,
        },
    },
});

describe('executeContributedAction requester Secret custody', () => {
    afterEach(() => resetActiveAccountSettingsSnapshotForTests());

    async function createRequesterFixture(options: Readonly<{ requesterHasSecret?: true }> = {}) {
        const installed = credential(custodianAccountId);
        const requester = credential(requesterAccountId);
        // The installed daemon's credential file is the persistence boundary.
        const storedCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(installed);
        onTestFinished(() => storedCredentials.mockRestore());

        // The requester's Home is the network boundary of their admitted custody.
        const accountByAuthorization = new Map([
            [`Bearer ${installed.token}`, custodianAccountId],
            [`Bearer ${requester.token}`, requesterAccountId],
        ]);
        const home = fastify();
        const channel = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => channel.close());
        home.addHook('onRequest', async (request, reply) => {
            if (!accountByAuthorization.has(request.headers.authorization ?? '')) {
                return reply.code(401).send({ error: 'invalid_token' });
            }
        });
        home.get('/v1/account/profile', async request => ({ id: accountByAuthorization.get(request.headers.authorization!) }));
        home.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', accountScopedWriteV2At: null,
            settingsVersion: 1, version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null }));
        home.get('/v2/account/settings', async request => ({ version: 1, content: { t: 'plain',
            v: options.requesterHasSecret && accountByAuthorization.get(request.headers.authorization!) === requesterAccountId
                ? accountSecretSettings(requesterSecret.ref) : {} } }));
        home.get('/v1/account/saved-secrets/resources/materials', async request =>
            accountByAuthorization.get(request.headers.authorization!) === custodianAccountId ? installedSecret.materials
                : options.requesterHasSecret ? requesterSecret.materials : { resources: [] });
        home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
        home.get('/v1/account/plugin-settings/:pluginId', async request => ({ status: 'present', revision: 1, content: { t: 'plain',
            v: { v: 1, values: { region: accountByAuthorization.get(request.headers.authorization!) } } } }));
        const serverHttpBaseUrl = await home.listen({ host: '127.0.0.1', port: 0 });
        onTestFinished(() => home.close());
        vi.stubEnv('HAPPIER_SERVER_URL', serverHttpBaseUrl);
        reloadConfiguration();
        onTestFinished(() => { vi.unstubAllEnvs(); reloadConfiguration(); });
        setActiveAccountSettingsSnapshot({
            source: 'network', settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey(installed),
            settings: accountSettingsParse(accountSecretSettings(installedSecret.ref)),
            savedSecretResources: [installedSecret.resource], savedSecretCatalogState: 'ready',
        });

        const sessionId = 'c-other-person-agent-session';
        const session = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: requester,
            machineAdmission: { actorAccountId: requesterAccountId, custodianAccountId, role: 'manage' },
            attribution: { serverId, accountId: requesterAccountId, machineId, installationId },
            boundary: { serverId, serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir,
                getObservedServerIdentityId: () => serverIdentityId },
            boundSessionId: sessionId, verifyMachineAdmissionCurrent: async () => true,
        });
        if (!session) throw new Error('Failed to admit the requester fixture Session');
        onTestFinished(() => session.cleanupOnFailure());

        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
            manifest: createPluginManifestV2Fixture({ id: pluginId,
                secrets: [{ id: secretId, custody: 'account' }],
                contributes: { settings: [{ id: 'preferences', version: 1, title: 'Preferences', scope: 'account', target: { kind: 'plugin' },
                    fields: [{ id: 'region', title: 'Region', schema: { type: 'string' } }] }], actions: [
                    { id: 'region', title: 'Read region', scopes: ['global'], surfaces: ['cli', 'ui'],
                        placementBindings: ['composer.primary'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                    { id: 'read', title: 'Read token', scopes: ['global'], surfaces: ['cli', 'ui'],
                        placementBindings: ['composer.primary'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                    { id: 'notify', title: 'Send notice', scopes: ['global'], surfaces: ['ui'],
                        placementBindings: ['composer.primary'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                    { id: 'ping', title: 'Ping', scopes: ['global'], surfaces: ['cli', 'ui'],
                        placementBindings: ['composer.primary'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                    { id: 'read-through', title: 'Read token through another Action', scopes: ['global'], surfaces: ['ui'],
                        placementBindings: ['composer.primary'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                    { id: 'list-secrets', title: 'List Saved Secrets', scopes: ['global'], surfaces: ['ui'],
                        placementBindings: ['composer.primary'],
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                    { id: 'read-for-page', title: 'Read token for a page', scopes: ['global'], surfaces: ['plugin'],
                        placementBindings: [], readOnly: true,
                        dangerLevel: 'safe', execution: { target: 'daemon' } },
                ],
                ui: { renderers: [{ id: 'panel', kind: 'declarative', root: { kind: 'action', action: 'read', input: {}, label: 'Read' } }],
                    views: [{ id: 'page', container: 'appPage', target: { kind: 'app' }, renderer: 'panel' }] },
                resources: [{ id: 'page-data', source: 'dynamic', kind: 'config', contentType: 'application/json',
                    scope: 'surface', execution: { target: 'daemon' } }],
                events: [{ id: 'notice', kind: 'event', title: 'Notice' }],
                notifications: [{ id: 'notices', kind: 'activity', title: 'Notices',
                    eventIds: ['notice'], defaultChannels: ['relay'] }],
                notificationChannels: [{ id: 'relay', kind: 'plugin', title: 'Relay', defaultEnabled: true },
                    { id: 'mailbox', kind: 'plugin', title: 'Mailbox', defaultEnabled: true }],
                composerReferences: [{ id: 'issues', title: 'Issues', description: 'Search issues', icon: 'search',
                    triggers: ['$'] }],
                },
            }),
            files: { 'daemon.mjs': `export function activate(api) {
                const read = async (_input, context) => {
                    // Host redaction masks the raw value, so report only which Account's Secret was read.
                    const owners = { '${installedSecretValue}': 'installed', '${requesterSecretValue}': 'requester' };
                    return { read: owners[await context.services.secrets.get('${secretId}')] ?? 'other' };
                };
                api.actions.register('read', read);
                api.actions.register('read-for-page', read);
                api.actions.register('read-through', async (_input, context) =>
                    await context.services.actions.execute({ pluginId: '${pluginId}', localId: 'read-for-page' }, {}));
                api.actions.register('list-secrets', async (_input, context) => {
                    try { return { listed: await context.services.actions.execute('secrets.list', {}) }; }
                    catch (error) { return { refused: error.code }; }
                });
                api.resources.registerDynamicResource('page-data', {
                    async read({ readAction }) {
                        const outcome = await readAction({ pluginId: '${pluginId}', localId: 'read-for-page' }, {});
                        return JSON.stringify(outcome.ok ? outcome.result : { errorCode: outcome.errorCode });
                    },
                    observe() { return { dispose() {} }; },
                });
                api.actions.register('region', async (_input, context) =>
                    ({ region: await context.services.settings.forScope({ kind: 'account' }).get('region') }));
                api.actions.register('ping', async () => ({ pong: true }));
                api.actions.register('notify', async (input, context) => ({ deliveries: (await context.services.notifications.send({
                    clientRequestId: input.clientRequestId, categoryId: 'notices', title: 'Notice',
                })).deliveries.map(({ status, code }) => ({ status, ...(code ? { code } : {}) })) }));
                api.notifications.registerChannel('relay', async (request, context) => {
                    const { deliveryId, channelId } = request;
                    let token;
                    try { token = await context.services.secrets.get('${secretId}'); }
                    catch (error) { return { deliveryId, channelId, status: 'failed', code: error.code }; }
                    if (request.data?.rejectWithToken) throw new Error(token);
                    return { deliveryId, channelId, status: 'accepted', evidence: 'provider' };
                });
                // The address is a saved Setting. A notice is accepted where the address is the one its text names.
                api.notifications.registerChannel('mailbox', async ({ deliveryId, channelId, body }, context) => {
                    const address = await context.services.settings.forScope({ kind: 'account' }).get('region');
                    return address === body ? { deliveryId, channelId, status: 'accepted', evidence: 'provider' }
                        : { deliveryId, channelId, status: 'failed', code: 'wrong_address' };
                });
                api.composerReferences.register('issues', {
                    async search(_query, context) {
                        await context.services.secrets.get('${secretId}');
                        return [{ id: 'issue:1', label: 'Issue one' }];
                    },
                    async resolve(id) { return { id, label: 'Issue one', context: 'Issue one' }; },
                });
            }` },
        }], async resolveContributes(happyHomeDir) {
            return createMergedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }), {});
        }, runtimeOptions: { resolveCurrentMachineId: () => machineId } });
        onTestFinished(() => runtime.dispose());

        const invoke = (callerInputAuthorization?: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>,
            localId = 'read') =>
            executeContributedAction({ runtimeRegistry: runtime.registry, actionId: `${pluginId}/${localId}`, input: {},
                context: { surface: 'cli', signal: new AbortController().signal,
                    // Only the admitted root crosses this ingress seam; no other RPC facts apply here.
                    ...(callerInputAuthorization ? { operationRpcContext: { callerInputAuthorization } as NonNullable<
                        Parameters<typeof executeContributedAction>[0]['context']['operationRpcContext']> } : {}) } });
        const signedRoot = (agentSession: boolean) => ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'fixture-home-admission',
            binding: { accountId: requesterAccountId, custodianAccountId, serverIdentityId, installationId, machineId,
                authentication: { kind: 'account', tokenEpoch: 0 }, actionId: 'action.invoke',
                requestId: agentSession ? 'agent-request' : 'person-request', requestEnvelopeDigest: 'a'.repeat(43),
                target: { kind: 'machine', machineId },
                ...(agentSession ? {
                    sessionActionOrigin: { v: 1, requestId: 'agent-request', sourceTurnId: 'source-turn',
                        callerPermissionMode: 'default',
                        caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
                    sessionActionSource: { machineId, installationId },
                } : {}) },
        });

        return { runtime, session, signedRoot, invoke };
    }

    /** The daemon's registered Machine RPC ingress, with its real admission. Home relays the call. */
    function createMachineIngress(runtime: Awaited<ReturnType<typeof createRequesterFixture>>['runtime']) {
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, { machineId,
                resolveInstallationId: () => installationId, resolveCustodianAccountId: async () => custodianAccountId,
                verifyMachineAdmission: async () => true }, source) });
        registerDaemonContributionRegistryProjectionHandler(rpc, { resolveRuntimeRegistry: async () => runtime.registry,
            resolvePluginProjectionExecutionOriginContext: () => ({ machineId, serverIdentityId }) });
        registerActionSpecRpcHandlers({ rpcHandlerManager: rpc, actionIds: ['action.invoke'], targetMachineId: machineId,
            defaultMachineTarget: true, actionExecutor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
                actionAutomations: createEmptyActionAutomationPort(custodianAccountId),
                readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'action.invoke': ['rpc', 'api'] } }),
                invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => ({
                    registry: runtime.registry, source: 'ephemeral', durableRevision: -1, release: async () => {} }) }) }) });
        const occurrenceId = runtime.registry.readPluginOccurrenceId?.(pluginId);
        const call = (method: string, params: unknown, actorAccountId: string, routing?: object, role: 'use' | 'manage' = 'manage') => rpc.handleRequest({
            method: `${machineId}:${method}`, params, callerAuthority: 'present_user',
            machineAdmission: { actorAccountId, custodianAccountId, machineId, installationId, role, encryptionMode: 'plain',
                ...(routing ? { structuredMessageRouting: routing } : {}) },
        } as Parameters<typeof rpc.handleRequest>[0], undefined, 'authenticated_home_socket');
        const pressRequest = (localId: string, input: Record<string, string> = {}) => ({
            machineId, expectedContributorOccurrenceId: occurrenceId, qualifiedActionId: `${pluginId}/${localId}`, input,
            executionSurface: 'ui', presentUserIntent: 'confirmed', invocation: { kind: 'hostPresentedComposer',
                currentComposerIntent: { composer: { kind: 'newSession', instanceId: 'draft' }, revision: 1 } },
        });
        return {
            press: (localId: string, actorAccountId: string, role?: 'use' | 'manage', input?: Record<string, string>) => call(
                RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE, pressRequest(localId, input), actorAccountId,
                { v: 1, machineId, invocationKind: 'hostPresentedComposer', sessionIds: [] }, role),
            /** The same press from another place in the App. */
            pressFrom: (place: { invocation: { kind: string } & Record<string, unknown>; sessionId?: string }, localId: string, actorAccountId: string, sessionIds: string[]) => call(
                RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE, { ...pressRequest(localId), ...place }, actorAccountId,
                { v: 1, machineId, invocationKind: place.invocation.kind, sessionIds }, 'use'),
            readPageData: async (actorAccountId: string) => {
                const response = await call(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, { machineId, callerPluginId: pluginId,
                    expectedCallerOccurrenceId: occurrenceId, resource: { pluginId, localId: 'page-data' },
                    context: { kind: 'surface', mountInstanceKey: `page-of-${actorAccountId}`, launchInput: {} } }, actorAccountId, undefined, 'use');
                const parsed = DaemonPluginUiResourceReadResponseSchema.parse(response);
                return parsed.ok ? JSON.parse(Buffer.from(parsed.bytesBase64, 'base64').toString('utf8')) : parsed;
            },
            /** A Workflow step enters here with the bootstrap its Run retained for the requester. */
            invokeWorkflowStep: (requesterSessionBootstrap: AdmittedRequesterSessionBootstrap, localId = 'read') => rpc.invokeLocal(
                RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE, pressRequest(localId), { rpcContext: {
                    requesterSessionBootstrap, callerAuthority: 'account_automation', verifyMachineAdmissionCurrent: async () => true,
                    machineAdmission: { actorAccountId: requesterAccountId, custodianAccountId, machineId, installationId,
                        role: 'manage', encryptionMode: 'plain' } } }),
            invokeAction: (actorAccountId: string) => call('action.invoke', createTargetedActionRpcRequestV1(
                { action: { pluginId, localId: 'read' }, input: {} }, { kind: 'machine', machineId }), actorAccountId),
            searchReference: (actorAccountId: string) => call(RPC_METHODS.DAEMON_PLUGIN_COMPOSER_REFERENCE_SEARCH, {
                machineId, expectedOccurrenceId: occurrenceId, reference: { pluginId, localId: 'issues' }, trigger: '$', query: 'issue',
            }, actorAccountId),
        };
    }

    it('reads the custodian\'s Account Secret for their own Machine RPC press and refuses another person\'s', async () => {
        const ingress = createMachineIngress((await createRequesterFixture()).runtime);
        expect(await ingress.press('read', custodianAccountId)).toEqual({ ok: true, result: { read: 'installed' } });
        for (const role of ['use', 'manage'] as const) {
            expect(await ingress.press('read', requesterAccountId, role)).toMatchObject({ ok: false,
                code: 'requester_account_material_unavailable', failureCause: { phase: 'requester.settings' } });
            // An Action that reads no Account Secret runs for them.
            expect(await ingress.press('ping', requesterAccountId, role)).toEqual({ ok: true, result: { pong: true } });
        }
    });

    it('never reads the custodian\'s Account Secret for another person\'s press on a page, in a Session or through another Action', async () => {
        const { runtime } = await createRequesterFixture({ requesterHasSecret: true });
        const ingress = createMachineIngress(runtime);
        const sourceCustody = runtime.registry.readPluginSourceCustody?.(pluginId);
        const materializationRef = runtime.registry.resolveAdmittedPluginMaterializationRef?.(pluginId);
        const pageButton = { invocation: { kind: 'mountedPluginSurface', mountedBinding: { pluginId, contributionLocalId: 'page',
            occurrenceId: runtime.registry.readPluginOccurrenceId?.(pluginId), sourceCustody,
            ...(materializationRef ? { materializationRef } : {}) } } };
        const sessionId = 'custodian-session';
        const inSession = { sessionId, invocation: { kind: 'hostPresentedComposer',
            currentComposerIntent: { composer: { kind: 'session', sessionId }, revision: 1 } } };
        const places = [
            { place: pageButton, sessionIds: [] },
            { place: { ...pageButton, sessionId }, sessionIds: [sessionId] },
            { place: inSession, sessionIds: [sessionId] },
        ];
        for (const { place, sessionIds } of places) {
            for (const localId of ['read', 'read-through']) {
                expect.soft(JSON.stringify(await ingress.pressFrom(place, localId, custodianAccountId, sessionIds))).toContain('"read":"installed"');
                const refused = JSON.stringify(await ingress.pressFrom(place, localId, requesterAccountId, sessionIds));
                expect.soft(refused).toContain('requester_account_material_unavailable');
                expect.soft(refused).not.toContain('"read"');
            }
            expect.soft(await ingress.pressFrom(place, 'ping', requesterAccountId, sessionIds)).toEqual({ ok: true, result: { pong: true } });
        }
        // Happier's own tools answer from an Account, so a plugin can't ask them for the custodian's either.
        expect.soft(await ingress.press('list-secrets', custodianAccountId)).toMatchObject({ ok: true, result: { listed: expect.anything() } });
        expect.soft(await ingress.press('list-secrets', requesterAccountId)).toEqual({ ok: true, result: { refused: 'requester_account_material_unavailable' } });
        expect.soft(await ingress.readPageData(custodianAccountId)).toEqual({ read: 'installed' });
        expect.soft(await ingress.readPageData(requesterAccountId)).toEqual({ errorCode: 'requester_account_material_unavailable' });
    });

    it('reads the requester\'s own Account Secret in their Workflow step', async () => {
        const { runtime, session } = await createRequesterFixture({ requesterHasSecret: true });
        const ingress = createMachineIngress(runtime);
        expect(await ingress.invokeWorkflowStep(session.admitted)).toEqual({ ok: true, result: { read: 'requester' } });
        // An installation that holds no key to the requester's Settings names that cause.
        const withheld = createInvocationSavedSecretOperationContextV1({ credentials: session.admitted.credentials,
            snapshot: null, settingsWithheld: true, serverHttpBaseUrl: session.admitted.serverHttpBaseUrl, isCurrent: async () => true });
        expect(await ingress.invokeWorkflowStep({ ...session.admitted, settingsWithheld: true, savedSecretOperationContext: withheld }))
            .toMatchObject({ ok: false, code: 'requester_account_material_unavailable' });
    });

    it('reads the plugin Settings of the person who asks, never the installed Account\'s in their place', async () => {
        const { runtime, session, signedRoot, invoke } = await createRequesterFixture();
        const ingress = createMachineIngress(runtime);
        expect(await ingress.press('region', custodianAccountId)).toEqual({ ok: true, result: { region: custodianAccountId } });
        expect(await ingress.invokeWorkflowStep(session.admitted, 'region')).toEqual({ ok: true, result: { region: requesterAccountId } });
        // Without their sign-in, or without the key to their encrypted Account, this computer can't know their choice.
        const refused = { ok: false, code: 'requester_account_material_unavailable' };
        expect(await ingress.press('region', requesterAccountId)).toMatchObject(refused);
        const withheld = createInvocationSavedSecretOperationContextV1({ credentials: session.admitted.credentials,
            snapshot: null, settingsWithheld: true, serverHttpBaseUrl: session.admitted.serverHttpBaseUrl, isCurrent: async () => true });
        expect(await ingress.invokeWorkflowStep({ ...session.admitted, settingsWithheld: true, savedSecretOperationContext: withheld }, 'region'))
            .toMatchObject(refused);
        const carrier = await session.admitted.projectExternalActionAuthorization(signedRoot(true), serverIdentityId);
        if (!carrier) throw new Error('The requester projection refused the signed root');
        expect(await invoke(carrier, 'region')).toMatchObject({ matched: true, result: { ok: false, errorCode: refused.code } });
    });

    it('applies the same Secret custody to a Machine RPC action.invoke', async () => {
        const ingress = createMachineIngress((await createRequesterFixture()).runtime);
        expect(await ingress.invokeAction(custodianAccountId)).toEqual({ read: 'installed' });
        // Without their signed request an Action never starts for another person: it could run as the custodian.
        expect(await ingress.invokeAction(requesterAccountId)).toEqual({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' });
        const pressed = await ingress.press('read', requesterAccountId) as {
            code: string; message?: string; error?: string; failureCause: unknown };
        // CLI and MCP show the shared sentence beside the code. The handler ran, so neither claims that nothing did.
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: pressed.code,
            error: pressed.message ?? pressed.error ?? pressed.code, failureCause: pressed.failureCause });
        for (const text of [formatCliActionFailureText(undefined, { ...failure, errorMessage: failure.error }),
            JSON.stringify(formatHappierMcpToolFailure(failure))]) {
            expect(text).toContain('Try running it on your own computer');
            expect(text).toContain('requester_account_material_unavailable');
            expect(text).not.toContain('Nothing ran');
        }
    });

    it('keeps the pressing person\'s Secret custody in the notification channel their Action sends to', async () => {
        const { runtime } = await createRequesterFixture();
        const ingress = createMachineIngress(runtime);
        expect(await ingress.press('notify', custodianAccountId, 'manage', { clientRequestId: 'custodian-notice' }))
            .toEqual({ ok: true, result: { deliveries: [{ status: 'accepted' }] } });
        expect(await ingress.press('notify', requesterAccountId, 'manage', { clientRequestId: 'requester-notice' }))
            // Sending keeps the notice in the Account of the person who pressed, and their sign-in isn't here.
            .toMatchObject({ ok: false, code: 'requester_account_material_unavailable' });
        // A notification the host sends for somebody opens the channel with that person's Secret, never with the custodian's.
        const noticeFor = (actorAccountId: string) => ({ channelId: `${pluginId}/relay`, title: 'Notice',
            actionContext: { surface: 'api', runtimeAccountId: actorAccountId,
                machineAdmission: { actorAccountId, custodianAccountId, machineId, installationId,
                    role: 'manage', encryptionMode: 'plain' } } satisfies RpcActionExecutorContext });
        const channels = runtime.registry.pluginNotifications!;
        expect(await channels.sendHostNotification(noticeFor(custodianAccountId))).toBe(true);
        expect(await channels.sendHostNotification({ ...noticeFor(custodianAccountId), data: { rejectWithToken: true } })).toBe(false);
        await expect(channels.sendHostNotification(noticeFor(requesterAccountId)))
            .rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
    });

    it('sends "Notify me" to the address of the person whose work it is, and says so where it can\'t', async () => {
        const { runtime, session } = await createRequesterFixture();
        const { credentials, serverHttpBaseUrl, savedSecretOperationContext } = session.admitted;
        const { notificationChannelCatalog } = notificationCatalogFixture(accountSettingsParse({}));
        expect(await savedSecretOperationContext.commitNotificationChannelCatalog({ expectedSettingsVersion: 1, catalog: notificationChannelCatalog })).toBe(true);
        expect(commitActiveNotificationChannelCatalog({ scopeKey: resolveAccountSettingsScopeKey(credential(custodianAccountId)),
            lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog: notificationChannelCatalog })).toBe(true);
        const notify = (address: string, host: Pick<Parameters<typeof createCliNotificationActionDeps>[0], 'credentials' | 'savedSecretOperationContext'>,
            actorAccountId = requesterAccountId, channels = ['mailbox']) => createCliNotificationActionDeps({ ...host, serverHttpBaseUrl,
            resolvePluginNotifications: () => runtime.registry.pluginNotifications }, null).notificationsNotifyMe!(
            { message: address, channels: channels.map(channel => `${pluginId}/${channel}`) },
            // What a scheduled Workflow of this person carries on somebody else's computer.
            { surface: 'agent', authority: 'account_automation', runtimeAccountId: actorAccountId,
                machineAdmission: { actorAccountId, custodianAccountId, machineId, installationId, role: 'manage', encryptionMode: 'plain' },
            } as Parameters<NonNullable<ReturnType<typeof createCliNotificationActionDeps>['notificationsNotifyMe']>>[1]);
        const reached = [{ channelId: `${pluginId}/mailbox` }];
        const delivered = { attemptedChannels: 1, deliveredChannels: 1, reached };
        expect.soft(await notify(custodianAccountId, { credentials: credential(custodianAccountId) }, custodianAccountId)).toEqual(delivered);
        expect.soft(await notify(requesterAccountId, { credentials, savedSecretOperationContext })).toEqual(delivered);
        // One channel can't be reached: the others still go out, and the result names the one that didn't.
        expect.soft(await notify(requesterAccountId, { credentials, savedSecretOperationContext }, requesterAccountId, ['mailbox', 'relay']))
            .toEqual({ attemptedChannels: 2, deliveredChannels: 1, reached, notReached: [{ channelId: `${pluginId}/relay`, reason: expect.any(String) }] });
        // This computer can't open an encrypted Account's Settings: nothing is sent, and the step says so.
        const withheld = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: null, settingsWithheld: true,
            serverHttpBaseUrl, isCurrent: async () => true });
        await expect.soft(notify(requesterAccountId, { credentials, savedSecretOperationContext: withheld }))
            .rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
        // Without the asking person's own sign-in, the computer's owner never gets their notice.
        await expect.soft(notify(custodianAccountId, { credentials: credential(custodianAccountId) }))
            .rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
    });

    it('searches a Composer reference with the searching person\'s Secret custody', async () => {
        const ingress = createMachineIngress((await createRequesterFixture()).runtime);
        expect(await ingress.searchReference(custodianAccountId)).toMatchObject({ ok: true, page: [{ id: 'issue:1' }] });
        expect(await ingress.searchReference(requesterAccountId)).toMatchObject({ ok: false, code: 'requester_account_material_unavailable' });
    });

    it('refuses another person\'s Secret read without the installed Account, and runs their Secret-free Action', async () => {
        const { session, signedRoot, invoke } = await createRequesterFixture();
        // The custodian's own installed invocation still reads its own binding.
        await expect(invoke()).resolves.toMatchObject({ matched: true,
            result: { ok: true, result: { read: 'installed' } } });
        for (const agentSession of [false, true]) {
            // The issuing Session's real projection carries transport custody only.
            const carrier = await session.admitted.projectExternalActionAuthorization(
                signedRoot(agentSession), serverIdentityId);
            if (!carrier) throw new Error('The requester projection refused the signed root');
            const result = await invoke(carrier);
            expect(result, JSON.stringify(result)).toMatchObject({ matched: true,
                result: { ok: false, errorCode: 'requester_account_material_unavailable' } });
            // An Action that reads no Saved Secret needs no Secret custody.
            const ping = await invoke(carrier, 'ping');
            expect(ping, JSON.stringify(ping)).toMatchObject({ matched: true, result: { ok: true, result: { pong: true } } });
        }
    });
});
