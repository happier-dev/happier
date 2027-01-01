import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { beforeEach, afterAll, expect, it, onTestFinished, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import fastify from 'fastify';
import { definePlugin, type PluginServices } from '@happier-dev/plugin-sdk';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, type AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { decodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
    decodeExternalActionHttpBodyV1,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationVerifyResponseV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { AutomationEventActionHttpPathsV1, AutomationEventActionHttpRequestSchemasV1,
    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, AutomationEventStoredDefinitionsReadResultV1Schema,
    AutomationEventAdmitDefinitionSelectorV1Schema, AutomationEventAdmitInputV1Schema, AutomationEventSourcesListInputV1Schema,
    projectAutomationAccountCurrentnessWitnessV1,
} from '@happier-dev/protocol/automations/automationEventV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import {
    admitAccountWritePolicy, computeAccountEncryptionMigrateKeyFingerprintV1, sealAutomationTriggerDefinitionStoredEnvelopeV1,
    type AutomationEventAdmitHttpRequestV1,
} from '@happier-dev/protocol';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { machineOutcomeEvents, machineOutcomeEventActions,
    projectMachineServiceObservation, projectNativeEventObservationAdmissionInput } from '@happier-dev/plugins-machine-services/native-events';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { admitRequesterAccountActionContext, prepareApiTokenDeploymentAccountProjection, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readRequesterAccountActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { runDeploymentBackupV1 } from '@happier-dev/deployments';
import nacl from 'tweetnacl';
import { updateSettings, encodeRequesterCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { decodeBase64 } from '@/api/encryption';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createInstalledProjectFiniteRuntime } from '@/daemon/startup/createInstalledProjectFiniteRuntime';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import { prepareProjectCheckoutRemoval } from '@/workspaces/projectSetup/projectCheckoutRemoval';
import { SCM_WORKTREE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scmActionIdsV1';
import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { getHostWorktreePortsOwner, resolvePhysicalWorktreeRootIdentity } from '@/workspaces/execution/worktreePorts';
import { ApiMachineClient } from '@/api/apiMachine';
import { createApiMachineSocketFixture } from '@/testkit/apiMachineTransport';
import { createDeferred } from '@/testkit/async/deferred';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createPluginInvocationHostEventsService, type StablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createRunnerDaemonPluginServicesHost } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { decodeRunnerDaemonPluginServiceWireValueV1, RunnerDaemonPluginServiceOperationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import type { publishRequesterMachineServiceObservation as PublishRequesterMachineServiceObservation } from './requesterMachineServicePublication';
import * as installationStore from '@/daemon/identity/store';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Keep the receiver's optional native publisher cold: its first demand import
// must not borrow custody from a caller that has already returned and disposed.
async function publishRequesterMachineServiceObservation(input: Parameters<typeof PublishRequesterMachineServiceObservation>[0]) {
    return await (await import('./requesterMachineServicePublication')).publishRequesterMachineServiceObservation(input);
}

const isolated = vi.hoisted(() => {
    const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
    const { tmpdir } = require('node:os') as typeof import('node:os');
    const { join } = require('node:path') as typeof import('node:path');
    const home = mkdtempSync(join(tmpdir(), 'requester-native-publication-'));
    const previousHome = process.env.HAPPIER_HOME_DIR;
    const previousServer = process.env.HAPPIER_SERVER_URL;
    const previousServerId = process.env.HAPPIER_ACTIVE_SERVER_ID;
    process.env.HAPPIER_HOME_DIR = home;
    process.env.HAPPIER_SERVER_URL = 'http://requester-native-publication.test';
    process.env.HAPPIER_ACTIVE_SERVER_ID = 'home';
    return { home, previousHome, previousServer, previousServerId,
        machineSocket: null as ReturnType<typeof createApiMachineSocketFixture> | null };
});
vi.mock('socket.io-client', async importOriginal => {
    const actual = await importOriginal<typeof import('socket.io-client')>();
    return { ...actual, io: (...args: Parameters<typeof actual.io>) => {
        const auth = args[1]?.auth;
        if (auth && typeof auth === 'object' && Reflect.get(auth, 'clientType') === 'machine-scoped'
            && isolated.machineSocket) return isolated.machineSocket;
        return actual.io(...args);
    } };
});
afterAll(async () => {
    await pluginReloadController.shutdown();
    await rm(isolated.home, { recursive: true, force: true });
    if (isolated.previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = isolated.previousHome;
    if (isolated.previousServer === undefined) delete process.env.HAPPIER_SERVER_URL;
    else process.env.HAPPIER_SERVER_URL = isolated.previousServer;
    if (isolated.previousServerId === undefined) delete process.env.HAPPIER_ACTIVE_SERVER_ID;
    else process.env.HAPPIER_ACTIVE_SERVER_ID = isolated.previousServerId;
});

async function subscribeToRetainedRunnerCheckoutRemoval(broker: StablePluginEventsBroker) {
    const unavailable = createUnavailablePluginServices();
    const lifetime = new AbortController();
    const opened = createDeferred();
    const observed = createDeferred<unknown>();
    const invocationId = 'checkout-removal-listener';
    const retainedAgent = createAgentSessionRunnerFactoryBinding({
        v: 1,
        pluginId: 'fixture.plugin',
        pluginVersion: '1.0.0',
        agentId: 'fixture.agent',
        localAgentId: 'agent',
        sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'localPath' },
        locator: { module: './agent.js', export: 'createRuntime', runtimeApiVersion: 1 },
        normalizedModulePath: '/plugins/fixture/agent.js',
        loadMode: 'immutable-js',
    });
    const host = createRunnerDaemonPluginServicesHost({
        async createInvocation({ signal }) {
            const services: PluginServices = {
                ...unavailable,
                availability: id => id === 'events' ? { status: 'available' } : unavailable.availability(id),
                events: { ...unavailable.events, host: createPluginInvocationHostEventsService({ broker, seed: {
                    plugin: { id: retainedAgent.pluginId, version: retainedAgent.pluginVersion },
                    contribution: { id: 'agent', qualifiedId: 'fixture.plugin/agents/agent' },
                    occurrenceId: invocationId,
                    correlationId: invocationId,
                    surface: 'agent',
                    signal,
                    isOccurrenceCurrent: () => !signal.aborted,
                } }) },
            };
            return {
                services,
                resourceDescriptors: {},
                subscriptionCapabilities: {
                    settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false,
                },
                dispose() {},
                authorizeOperation: () => true,
                executeCurrentGlobalAction: services.actions.execute,
                currentGlobalMcp: services.mcp,
                currentGlobalExternalSessions: services.sessions.external,
            };
        },
    });
    const close = async () => {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        await host.dispose();
    };
    onTestFinished(close);
    const services = await prepareRunnerDaemonPluginServices({
        invocationId,
        signal: lifetime.signal,
        local: unavailable,
        isAuthorityTransitionError(error) {
            observed.resolve(error);
            return false;
        },
        async dispatch(operation, options) {
            const response = await host.dispatch({
                sessionId: 'checkout-removal-session',
                runner: { pid: 123, processStartTimeMs: 1, processCommandHash: '4'.repeat(64), snapshotIdentity: 'snapshot-1' },
                retainedAgent,
                operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation),
                signal: options?.signal,
            });
            if (operation.kind === 'plugin_events.host.subscribe.open_v1') opened.resolve();
            return decodeRunnerDaemonPluginServiceWireValueV1(response.value);
        },
    });
    services.events.host.subscribe({ eventId: MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1, scope: { kind: 'machine' } }, observed.resolve);
    expect(await Promise.race([opened.promise.then(() => 'opened'), observed.promise])).toBe('opened');
    return { delivery: observed.promise, close };
}

it.each([
    'backup', 'backup Action-index refusal', 'backup receiver', 'backup receiver agent', 'backup receiver mcp retained',
    'Project setup', 'Project removal', 'Project removal through action.invoke',
    'Account plugin observation', 'API token plugin observation (plain)', 'API token plugin observation (encrypted)',
    'API token plugin observation (limited)',
] as const)('publishes %s through the installed inactive writer for the admitted requester', async kind => {
    const encryptedObservation = kind === 'API token plugin observation (encrypted)';
    const limitedObservation = kind === 'API token plugin observation (limited)';
    const tokenObservation = kind === 'API token plugin observation (plain)' || encryptedObservation || limitedObservation;
    const tokenGrant = limitedObservation
        ? { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ['machine'] } }
        : API_TOKEN_FULL_GRANT_V1;
    const pluginObservation = kind === 'Account plugin observation' || tokenObservation;
    const receiver = kind === 'backup receiver' || kind === 'backup receiver agent' || kind === 'backup receiver mcp retained';
    const backup = kind === 'backup' || kind === 'backup Action-index refusal' || receiver;
    const projectRemoval = kind === 'Project removal' || kind === 'Project removal through action.invoke';
    const eventId = backup || pluginObservation ? 'backup-succeeded' : projectRemoval ? 'worktree-removed' : 'project-setup-finished';
    const rootActionId = backup ? 'deployments.backups.run' : projectRemoval
        ? SCM_WORKTREE_REMOVE_ACTION_ID_V1 : 'projects.prepare';
    const authorizationActionId = pluginObservation || kind === 'Project removal through action.invoke' ? 'action.invoke' : rootActionId;
    const event = machineOutcomeEvents[eventId];
    if (!event) throw new Error('Missing canonical backup Event');
    const setup = event.declaration.automation.source.setupActionRef;
    const contributionLocalId = setup.localId;
    const setupAction = machineOutcomeEventActions[setup.localId];
    if (!setupAction) throw new Error('Missing canonical setup Action');
    const plugin = definePlugin({ id: setup.pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        activation: { events: [], configuration: { automationEventSources: true } },
        events: { [eventId]: event }, actions: { [setup.localId]: setupAction } });
    const socket = await createRequesterCurrentnessSocketHarness();
    const app = fastify();
    const origin = 'http://requester-native-publication.test';
    // The refusal admits another requester; a healthy Account/Home index
    // remains ready across reconnect and must not be invalidated by this fixture.
    const requesterAccountId = kind === 'backup Action-index refusal' ? 'requester-refusal' : 'requester';
    const publisherAccountId = encryptedObservation ? requesterAccountId : 'custodian';
    const serverIdentityId = encryptedObservation ? 'srv_publication-home' : 'home';
    const tokenId = '33333333-3333-4333-8333-333333333333';
    const requesterCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: requesterAccountId })).toString('base64url')}.fixture`,
        encryption: null };
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(authorizationActionId), async () =>
        ExternalActionExecutionAuthorizationVerifyResponseV1Schema.parse({ ok: true }));
    app.get('/v1/account/profile', async request => ({ id:
        request.headers.authorization === `Bearer ${requesterCredentials.token}` ? requesterAccountId : publisherAccountId }));
    const plainCurrentness = { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } satisfies AccountEncryptionCurrentnessResponse;
    const machineKey = new Uint8Array(32).fill(31);
    const contentPublicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const wrappingSecret = new Uint8Array(32).fill(9);
    const encryptedCurrentness = {
        mode: 'e2ee', version: 1, signingKeyFingerprint: 'fixture-signing-fingerprint',
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(contentPublicKey), updatedAt: 1,
    } satisfies AccountEncryptionCurrentnessResponse;
    let currentness: AccountEncryptionCurrentnessResponse = encryptedObservation ? encryptedCurrentness : plainCurrentness;
    let changeIdentityAfterNextRead = false;
    let signedCurrentnessReads = 0;
    app.get(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, async () => plainCurrentness);
    if (encryptedObservation) {
        const encryptionAccess = wrapApiTokenEncryptionAccessV1({
            context: { accountId: requesterAccountId, serverIdentityId, tokenId,
                contentPublicKey: encodeBase64(contentPublicKey) },
            wrappingSecret, contentPrivateKey: machineKey, randomBytes: nacl.randomBytes,
        });
        app.post(ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, async () =>
            ({ v: 1, accountId: requesterAccountId, tokenId, encryptionAccess }));
    }
    app.post(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, async (request, reply) => {
        // The Home accepts signed logical GETs as framed POST requests.
        const decoded = decodeExternalActionHttpBodyV1(request.body);
        const headers = decoded?.headers ?? {};
        const authorizationToken = headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        const effectActionId = headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
        const signature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        const encodedTarget = headers[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER];
        const target = encodedTarget && decodeExternalActionResolvedTargetV1(encodedTarget);
        if (!decoded || decoded.body !== undefined || request.headers.authorization !== undefined
            || request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] !== EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1
            || !tokenObservation || authorizationToken !== 'original-root' || effectActionId !== authorizationActionId
            || !signature || !target || target.kind !== 'machine' || target.machineId !== 'machine') {
            return reply.code(403).send({ error: 'action_forbidden' });
        }
        const installed = await readOrCreateInstallationIdentity();
        if (!verifyExternalActionMachineRequestV1({
            authorizationToken, effectActionId, target, requestId: 'original-request',
            installationId: installed.installationId, publicKey: readInstallationMlDsa65PublicKey(installed),
            signature, method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
        })) return reply.code(403).send({ error: 'action_forbidden' });
        signedCurrentnessReads += 1;
        const response = currentness;
        if (changeIdentityAfterNextRead) {
            changeIdentityAfterNextRead = false;
            const changed = encryptedObservation ? plainCurrentness : encryptedCurrentness;
            currentness = { ...changed, version: 2, updatedAt: 2 };
        }
        return response;
    });
    app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
    let indexReads = 0;
    app.get(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, async (request, reply) => {
        expect(request.headers.authorization).toBe(`Bearer ${requesterCredentials.token}`);
        indexReads += 1;
        // Home HTTP is the genuine boundary; the native completion and E3 failure owners remain real.
        if (kind === 'backup Action-index refusal') return reply.code(403).send({ error: 'forbidden' });
        return { v: 1, rows: [] };
    });
    const published: AutomationEventAdmitHttpRequestV1[] = [];
    app.post(AutomationEventActionHttpPathsV1['automation.event.admit'], async request => {
        expect(request.headers.authorization).toBe('Bearer custodian');
        const body = AutomationEventActionHttpRequestSchemasV1['automation.event.admit'].parse(request.body);
        published.push(body);
        return pluginObservation ? { results: [{ kind: 'rejoined', runId: 'requester-run', checkpointSafe: true }],
            continuation: { kind: 'ready', accountCurrentness: projectAutomationAccountCurrentnessWitnessV1(currentness) } }
            : { results: [] };
    });
    const selector = AutomationEventAdmitDefinitionSelectorV1Schema.parse({
        automationId: 'requester-automation', triggerId: 'backup-trigger', triggerRevision: 1,
        sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
    });
    const eventRef = { pluginId: setup.pluginId, localId: eventId };
    app.post(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, async request => {
        expect(request.headers.authorization).toBe('Bearer custodian');
        if (pluginObservation) expect(request.body).toMatchObject({
            caller: { requesterOperation: { authorizationToken: 'original-root', requestId: 'original-request' } },
        });
        return AutomationEventStoredDefinitionsReadResultV1Schema.parse({ kind: 'page', revision: '1', nextCursor: null,
            eventDeclarationRelease: { release: { pluginId: setup.pluginId, version: plugin.manifest.version },
                archiveDigestSha256: `sha256:${'a'.repeat(64)}` }, definitions: [{ ...selector, eventRef,
            sourceContractVersion: 1, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef:
                fixture?.registry.resolveCurrentPluginMaterializationRef?.(setup.pluginId) },
            payloadSchema: event.declaration.payloadSchema,
            storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                ...(encryptedObservation ? {
                    mode: 'e2ee' as const, material: { type: 'dataKey' as const, machineKey },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    randomBytes: nacl.randomBytes,
                } : { mode: 'plain' as const }),
                binding: { v: 1, ...selector, triggerKind: 'pluginEvent', eventRef }, definition: {
                    v: 1, sourceInstanceId: 'requester-backup-source', sourceConfig: { v: 1, serverId: 'home',
                        machineId: 'machine', environmentId: 'environment' }, displayLabel: 'Requester backup',
                    filter: null, maximumObservationAgeMs: null,
                } }),
        }] });
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    // Feature discovery uses Fetch; the Fastify adapter above redirects Axios only.
    const featureResponse = FeaturesResponseSchema.parse({ features: { workflows: { enabled: true } } });
    const featureFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        expect(url).toBe(`${origin}/v1/features`);
        return Response.json(featureResponse);
    });
    let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    let requester: Pick<RequesterAccountActionContext, 'authorization' | 'dispose'> | null = null;
    let tokenCustody: Awaited<ReturnType<typeof prepareApiTokenDeploymentAccountProjection>> = null;
    try {
        await updateSettings(settings => ({ ...settings, activeServerId: configuration.activeServerId }));
        await updateMachineRegistration(registration => ({
          ...registration,
          machineId: 'machine',
        }));
        fixture = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: isolated.home,
            controller: pluginReloadController, coldStart: true,
            plugins: [{ manifest: plugin.manifest, replaceExisting: true, files: { 'daemon.mjs':
                `export function activate(api) { api.actions.register(${JSON.stringify(setup.localId)}, async () => {
                    throw new Error('Publication must not execute source setup');
                }); }` } }],
            resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            })),
            runtimeOptions: { resolveCurrentMachineId: () => 'machine', scopedActionRuntime: {
                credentials: { token: 'custodian', encryption: null }, actionsSettingsProvider: createActionSettingsProvider(),
            } },
        });
        expect(fixture.registry.resolveCurrentPluginMaterializationRef!(setup.pluginId)).toBeNull();
        const installation = await readOrCreateInstallationIdentity();
        const installationId = kind === 'backup' ? 'installation' : installation.installationId;
        const input = { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId,
            targetLinkId: 'target', deploymentId: 'deployment', expectedRevision: 1, configRevision: 1 };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-root', binding: {
            accountId: requesterAccountId, custodianAccountId: publisherAccountId, accountEncryptionMode: currentness.mode,
            ...(tokenObservation ? { principalId: 'requester', credentialId: tokenId,
                grant: tokenGrant } : { authentication: { kind: 'account', tokenEpoch: 0 } }),
            serverIdentityId, machineId: 'machine', installationId,
            actionId: authorizationActionId, ...(pluginObservation ? { contributedActionId: formatQualifiedPluginActionId({
                pluginId: setup.pluginId, localId: contributionLocalId,
            }) } : {}), requestId: 'original-request', ...(backup ? { environmentId: input.environmentId,
                deploymentNativeAdmission: projectDeploymentNativeAdmissionV1('deployments.backups.run', input) } : {}),
            requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        } });
        if (kind === 'backup receiver mcp retained') {
            // Real sealed foreign requester ingress produces retainForOperation; no synthetic private facet.
            const sealed = sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
                credentials: await encodeRequesterCredentials(requesterCredentials),
                ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
            requester = await prepareRequesterAccountActionContext({ authorization: sealed, purpose: { kind: 'external_action' },
                machineId: 'machine', installationId, installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'),
                serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: origin, isCurrent: async () => true,
                isRetainedCustodyCurrent: async () => true,
                createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()) });
            expect(readRequesterAccountActionContext(requester?.authorization)?.retainForOperation).toBeTypeOf('function');
        } else if (!tokenObservation) requester = await admitRequesterAccountActionContext({ authorization, credentials: requesterCredentials,
            serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: origin, isCurrent: async () => true });
        if (!tokenObservation && !requester) throw new Error('Requester admission failed');
        if (pluginObservation) {
            let admittedAuthorization = requester?.authorization;
            if (tokenObservation) {
                const projected = await projectExternalActionRequesterHttpAuthorization({
                    authorization, serverId: 'home', serverIdentityId, serverHttpBaseUrl: origin,
                    target: authorization.binding.target, installationId,
                    privateKey: decodeBase64(installation.privateKey, 'base64url'), isCurrent: async () => true,
                });
                if (!projected?.requesterHttpProjection) throw new Error('Token requester HTTP admission failed');
                const carrier = Object.defineProperties({ ...projected }, Object.getOwnPropertyDescriptors(projected));
                if (encryptedObservation) {
                    const retireContentAccess = retainApiTokenDeploymentContentAccess(carrier, {
                        contentPublicKey: encodeBase64(contentPublicKey), wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
                    });
                    try {
                        tokenCustody = await prepareApiTokenDeploymentAccountProjection(carrier);
                    } finally {
                        retireContentAccess();
                    }
                } else {
                    tokenCustody = await prepareApiTokenDeploymentAccountProjection(carrier, undefined, { metadataOnly: true });
                }
                if (!tokenCustody) throw new Error('Token Account content unavailable');
                admittedAuthorization = retainVerifiedExternalActionRequester({ authorization: carrier, isCurrent: async () => true });
            }
            if (!admittedAuthorization) throw new Error('Plugin requester admission failed');
            await fixture.registry.activateContributionsOnDemand([{ pluginId: setup.pluginId, family: 'actions', localId: setup.localId }]);
            const registry = fixture.registry;
            const materialization = registry.resolveCurrentPluginMaterializationRef?.(setup.pluginId);
            const occurrenceId = registry.readPluginOccurrenceId(setup.pluginId);
            const sourceCustody = registry.readPluginSourceCustody?.(setup.pluginId);
            if (!materialization || !occurrenceId || !sourceCustody) throw new Error('Requester Event caller is unavailable');
            const execute = createCliActionDeps({ credentials: { token: 'custodian', encryption: null }, token: 'custodian',
                mode: 'plain', ctx: null, sessionId: '', serverId: 'home', serverHttpBaseUrl: origin,
                resolveAuthenticatedAccountId: async () => publisherAccountId,
                revalidatePluginActionCallerMaterialization: async candidate => {
                    const current = registry.resolveCurrentPluginMaterializationRef?.(candidate.pluginId);
                    return current != null && arePluginMachineMaterializationRefsEqual(candidate, current);
                },
                revalidatePluginActionCallerOccurrence: async candidate =>
                    candidate.occurrenceId === occurrenceId && registry.isPluginOccurrenceCurrent(candidate.pluginId, occurrenceId),
                resolveAutomationEventAdoptedDefinitionSet: () => null,
            }).automationEventAction!;
            const caller = { kind: 'plugin' as const, pluginId: setup.pluginId, contributionLocalId, materialization, occurrenceId, sourceCustody };
            const list = { actionId: 'automation.event.sources.list' as const, caller,
                input: AutomationEventSourcesListInputV1Schema.parse({ transport: { kind: 'checkpointedPull' } }) };
            expect(await execute({ ...list, context: { externalActionExecutionAuthorization: authorization } }))
                .toMatchObject({ ok: false, errorCode: 'automation_event_requester_unavailable' });
            const context = { externalActionExecutionAuthorization: admittedAuthorization };
            expect(await execute({ ...list, caller: { ...caller, contributionLocalId: 'different-action' }, context }))
                .toMatchObject({ ok: false, errorCode: 'automation_event_requester_unavailable' });
            expect(await execute({ ...list, context })).toMatchObject({ kind: 'page', revision: '1', definitions: [selector] });
            const occurredAt = Date.now();
            const fact = projectMachineServiceObservation({ kind: 'backup', serverId: 'home', machineId: 'machine',
                environmentId: 'environment', operationId: 'observed-finding', state: 'succeeded', errorCode: null, occurredAt }, occurredAt);
            if (!fact) throw new Error('Missing fixture Event evidence');
            const admissionInput = AutomationEventAdmitInputV1Schema.parse({
                ...projectNativeEventObservationAdmissionInput(fact), sourceInstanceId: 'requester-backup-source', definitions: [selector],
            });
            const readsAfterAdoption = signedCurrentnessReads;
            const executor = createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                actionAutomations: createEmptyActionAutomationPort(requesterAccountId),
                automationEventAction: execute,
            });
            const admit = async (input: typeof admissionInput) => {
                if (!tokenObservation) return execute({ actionId: 'automation.event.admit', caller, context, input });
                // Exercise the same native child admission used by an SDK Action reporting its read.
                const result = await executor.execute('automation.event.admit', input, {
                    ...context, surface: 'plugin', actionCaller: caller,
                    admittedReadOnlyContributedAction: true, externalActionTarget: authorization.binding.target,
                    externalActionCredential: {
                        accountId: requesterAccountId, principalId: 'requester', credentialId: tokenId,
                        grant: tokenGrant,
                    },
                });
                return result.ok ? result.result : result;
            };
            if (limitedObservation) {
                await expect(admit(admissionInput)).resolves.toMatchObject({
                    ok: false, errorCode: 'credential_scope_denied', details: { reason: 'action_not_granted' },
                });
                expect(published).toHaveLength(0);
                return;
            }
            await expect(admit(admissionInput))
                .resolves.toEqual({ results: [{ kind: 'rejoined', runId: 'requester-run', checkpointSafe: true }] });
            expect(published).toHaveLength(1);
            if (tokenObservation) {
                expect.soft(signedCurrentnessReads - readsAfterAdoption, 'signed reads for one admitted batch').toBe(2);

                // Home commits a different content identity after answering the preparation read.
                const readsBeforeChange = signedCurrentnessReads;
                changeIdentityAfterNextRead = true;
                await expect(admit({ ...admissionInput, occurrenceId: 'identity-changed' })).resolves.toEqual({
                    results: [{ kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false }],
                });
                expect(published).toHaveLength(1);
                expect.soft(signedCurrentnessReads - readsBeforeChange, 'signed reads for a blocked batch').toBe(2);
            }
        } else if (!requester) {
            throw new Error('Requester admission failed');
        } else if (receiver) {
            isolated.machineSocket = createApiMachineSocketFixture();
            const client = new ApiMachineClient('custodian', { id: 'machine', encryptionMode: 'plain', metadata: null,
                metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
            const started = createDeferred();
            const complete = createDeferred();
            const admission = kind !== 'backup receiver';
            try {
                const accepted = await client.runActionOperation({ actionId: rootActionId, input,
                    context: { surface: kind === 'backup receiver agent' ? 'agent' : kind === 'backup receiver mcp retained' ? 'mcp' : 'cli',
                        serverId: 'home', actionRequestId: 'original-request',
                        externalActionExecutionAuthorization: requester.authorization,
                        machineAdmission: { actorAccountId: requesterAccountId, custodianAccountId: 'custodian', machineId: 'machine',
                            installationId, role: 'use', encryptionMode: 'plain' } },
                    execute: async operation => {
                        if (!admission) return { ok: true, result: { kind: 'verified',
                            operationId: operation.operationAcceptance!.operationId, manifests: [] } };
                        if (!operation.signal) throw new Error('The backup operation has no lifetime signal');
                        const snapshotId = 'a'.repeat(64), treeId = 'b'.repeat(64), checksum = 'c'.repeat(64);
                        // Hold only native process IO. The real backup evidence owner produces the terminal result.
                        const result = await runDeploymentBackupV1({ environmentId: 'environment', signal: operation.signal,
                            configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
                                occurrenceId: 'storage', config: { bucket: 'recovery' },
                                credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
                                sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
                                ownership: { environmentId: 'environment', prefix: 'environment' }, retention: { kind: 'keepEverything' } },
                            data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1', database: 'DATABASE_NAME' } }],
                            access: { repository: 's3:https://storage.invalid/recovery', passwordFilePath: '/run/secrets/password',
                                credentialFiles: [], environmentVariableNames: [] },
                            execute: async request => {
                                if (request.argv.includes('backup')) {
                                    started.resolve(); await complete.promise;
                                    return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                        stdout: JSON.stringify({ message_type: 'summary', snapshot_id: snapshotId,
                                            total_bytes_processed: 123, total_files_processed: 1 }),
                                        producer: { exitCode: 0, checksumSha256: checksum } };
                                }
                                const value = request.argv.includes('config') ? { id: 'd'.repeat(64), version: 2 }
                                    : request.argv.includes('snapshots') ? [{ id: snapshotId, tree: treeId,
                                        hostname: 'happier-env-environment', time: '2026-10-30T19:00:00Z', paths: ['/db.dump'],
                                        tags: ['happier', 'env:environment', 'kind:dump', 'src:main'] }]
                                    : request.argv.includes('blob') ? { nodes: [{ name: 'db.dump', type: 'file', size: 123 }] } : null;
                                if (value === null && !request.argv.includes('dump')) throw new Error('Unexpected native backup command');
                                return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                    stdout: value === null ? '' : JSON.stringify(value),
                                    ...(request.argv.includes('dump') ? { stdoutChecksumSha256: checksum, stdoutBytes: 123 } : {}) };
                            } });
                        return { ok: true, result: { ...result, operationId: operation.operationAcceptance!.operationId } };
                    },
                });
                expect(accepted).toMatchObject({ ok: true });
                if (admission) {
                    expect(accepted).toMatchObject({ result: { status: 'accepted' } });
                    // Subject completion also releases this wait if preparation fails before native IO.
                    const scope = { accountId: requesterAccountId, machineId: 'machine' };
                    const operation = client.findActionOperationByRequestIdentity(scope, rootActionId, 'original-request');
                    if (!operation) throw new Error('Missing admitted backup operation');
                    const terminal = client.waitForActionOperationCompletion(scope, operation.operationId);
                    await Promise.race([started.promise, terminal]);
                    expect(published).toEqual([]);
                    await requester.dispose(); requester = null;
                    complete.resolve();
                    await terminal;
                    expect(client.findActionOperationByRequestIdentity(scope, rootActionId, 'original-request'))
                        .toMatchObject({ state: 'succeeded', result: { kind: 'verified', operationId: operation.operationId,
                            manifests: [{ environmentId: 'environment', sourceId: 'main' }] } });
                } else { await requester.dispose(); requester = null; }
                await vi.waitFor(() => expect(published).toHaveLength(1));
            } finally { complete.resolve(); await client.shutdown(); isolated.machineSocket = null; }
        } else if (kind === 'backup Action-index refusal') {
            const readsBeforePublication = indexReads;
            await expect(publishRequesterMachineServiceObservation({ publisherCredentials: { token: 'custodian' },
                authorization: requester.authorization, observation: { kind: 'backup', serverId: 'home', machineId: 'machine',
                    environmentId: 'environment', operationId: 'native-backup', state: 'succeeded', errorCode: null, occurredAt: Date.now() },
            })).rejects.toMatchObject({ ok: false, code: 'automation_event_host_evidence_unavailable',
                errorCode: 'automation_event_host_evidence_unavailable', error: 'automation_event_host_evidence_unavailable' });
            expect(indexReads).toBeGreaterThan(readsBeforePublication);
            // The configured Event remains admitted by its own Home route. The
            // shared assertion below requires one configured Event under the requester.
        } else if (kind === 'backup') await publishRequesterMachineServiceObservation({ publisherCredentials: { token: 'custodian' },
            authorization: requester.authorization, observation: { kind: 'backup', serverId: 'home', machineId: 'machine',
                environmentId: 'environment', operationId: 'native-backup', state: 'succeeded', errorCode: null, occurredAt: Date.now() } });
        else {
            const projectRequester = readRequesterAccountActionContext(requester.authorization);
            if (!projectRequester) throw new Error('Requester Account context is unavailable for Project admission');
            const carrier = await projectExternalActionRequesterHttpAuthorization({ authorization: requester.authorization,
                serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: origin, target: authorization.binding.target,
                installationId, privateKey: decodeBase64(installation.privateKey, 'base64url'), isCurrent: projectRequester.isCurrent });
            if (!carrier?.requesterHttpProjection) throw new Error('Requester HTTP admission failed');
            const ingress = { signal: new AbortController().signal, callerInputAuthorization: carrier,
                machineAdmission: { actorAccountId: requesterAccountId, custodianAccountId: 'custodian', machineId: 'machine',
                    installationId, role: 'use' as const, encryptionMode: 'plain' as const }, verifyMachineAdmissionCurrent: async () => true };
            let nextId = 0;
            const operationRuntime = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home',
                custodyBinding: { serverId: 'home', installationId }, resolveAccountId: async () => 'custodian',
                generateOperationId: () => `project-operation-${++nextId}` });
            const terminalSessions = createTerminalPtySessionManager({
                ptyProvider: { spawn: () => { throw new Error('No process expected'); } },
                config: readDaemonTerminalPtyConfig({}).sessionManager, env: {}, platform: 'linux' });
            try {
                const factory = createInstalledProjectFiniteRuntime({ api: { getMachine: async () => null },
                    credentials: { token: 'custodian', encryption: null }, externalActionAccountId: 'custodian',
                    finiteServerId: 'home', finiteServerHttpBaseUrl: origin, registeredMachineId: 'machine',
                    admission: createProjectWorkerAdmission({ machineId: 'machine', admissionDrain: createDaemonAdmissionDrain(),
                        readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: null }, source: 'default', metadataVersion: 1 }) }),
                    nativeIo: createProjectNativeIo(), successHomeDir: isolated.home, isCurrent: async () => true,
                    prepareBetween: async () => { throw new Error('No worker preparation expected'); },
                    resolveCurrentMachineExecutionOriginContext: async () => null });
                const runtime = await factory({ operationRuntime, terminalSessions }, ingress);
                if (!runtime) throw new Error('Requester Project runtime refused');
                const workspace = { id: 'workspace', serverId: 'home', machineId: 'machine', rootPath: '/project',
                    label: null, createdAtMs: 1, lastOpenedAtMs: null };
                if (projectRemoval) {
                    const worktreePath = join(isolated.home, `${authorizationActionId}-removal`);
                    const siblingPath = join(isolated.home, `${authorizationActionId}-retained-sibling`);
                    await Promise.all([mkdir(worktreePath), mkdir(siblingPath)]);
                    const ports = getHostWorktreePortsOwner();
                    const capturedRoot = await resolvePhysicalWorktreeRootIdentity(worktreePath);
                    const siblingRoot = await resolvePhysicalWorktreeRootIdentity(siblingPath);
                    expect(await ports.assign({ rootPath: worktreePath, slots: 1 })).toMatchObject({ kind: 'ready' });
                    expect(await ports.assign({ rootPath: siblingPath, slots: 1 })).toMatchObject({ kind: 'ready' });
                    const portsStatePath = join(configuration.happyHomeDir, 'worktree-ports.json');
                    const before = JSON.parse(await readFile(portsStatePath, 'utf8'));
                    const custodianFacts: unknown[] = [];
                    const runner = await subscribeToRetainedRunnerCheckoutRemoval(fixture.registry.stableEventsBroker!);
                    const subscription = fixture.registry.stableEventsBroker!.subscribeHost({
                        target: { eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' } },
                        isCurrent: () => true, listener(event) { custodianFacts.push(event.payload); },
                    });
                    const result = await operationRuntime.observeExecution({ actionId: rootActionId, input: {}, rpcContext: ingress,
                        actionRequestId: 'original-request', execute: async operation => {
                            const removal = await prepareProjectCheckoutRemoval({ runtime, ingress, context: {}, operation,
                                worktreePath, association: { workspace, project: { serverId: 'home', projectId: 'project' } },
                                skipCleanup: true });
                            await rm(worktreePath, { recursive: true });
                            removal.settle('deleted');
                            return { ok: true, result: null };
                        } });
                    expect(result).toMatchObject({ ok: true });
                    await vi.waitFor(() => expect(published).toHaveLength(1));
                    expect(custodianFacts).toEqual([]);
                    const delivered = await runner.delivery;
                    await runner.close();
                    expect(delivered).toEqual({
                        eventId: MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1,
                        scope: { kind: 'machine' },
                        payload: { physicalRoot: capturedRoot },
                    });
                    await vi.waitFor(async () => {
                        const after = JSON.parse(await readFile(portsStatePath, 'utf8'));
                        expect(after.assignments[capturedRoot]).toBeUndefined();
                        expect(after.assignments[siblingRoot]).toEqual(before.assignments[siblingRoot]);
                    });
                    await subscription.dispose();
                } else {
                expect(runtime.publishSetupSettlement).toBeTypeOf('function');
                const settle = (operationId: string) => runtime.publishSetupSettlement!({ workspace,
                    project: { serverId: 'home', projectId: 'project' }, operationId, outcome: 'finished' });
                await operationRuntime.observeExecution({ actionId: 'projects.prepare', input: {}, rpcContext: ingress,
                    actionRequestId: 'other-request', execute: async () => ({ ok: true, result: null }) });
                const result = await operationRuntime.observeExecution({ actionId: 'projects.prepare', input: {}, rpcContext: ingress,
                    actionRequestId: 'original-request', execute: async operation => {
                        await settle('project-operation-1');
                        expect(published).toHaveLength(0);
                        await settle(operation.operationAcceptance!.operationId);
                        await vi.waitFor(() => expect(published).toHaveLength(1));
                        return { ok: true, result: null };
                    } });
                expect(result).toMatchObject({ ok: true });
                expect(published).toMatchObject([{ input: { payload: { operationId: 'project-operation-2' } } }]);
                }
            } finally { terminalSessions.dispose(); }
        }
        expect(published).toMatchObject([{ caller: { materialization: { pluginId: setup.pluginId, machineId: 'machine' },
            requesterOperation: { authorizationToken: 'original-root', requestId: 'original-request' } },
            ...(encryptedObservation
                ? { hostEvidence: { t: 'encrypted', eventRef, definitions: [selector] } }
                : { input: { eventRef, sourceInstanceId: 'requester-backup-source', definitions: [selector] } }) }]);
    } finally {
        tokenCustody?.dispose();
        await requester?.dispose();
        await fixture?.dispose();
        featureFetch.mockRestore();
        restoreHttp(); await socket.close(); await app.close();
    }
});
