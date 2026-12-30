import { installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { isDeepStrictEqual } from 'node:util';
import { definePlugin, type PluginApi, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import {
    computeExternalActionRequestEnvelopeDigestV1,
    createActionExecutor,
    openExternalActionResponseV2,
    sealExternalActionRequestV2,
    parseExternalActionDaemonDispatchResult,
} from '@happier-dev/protocol/actions';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../../server/sources/storage/db';
import { resolveExternalActionExecutionMachineAdmissionInTx } from '../../../../server/sources/app/auth/externalActionExecutionAuthorization';
import { auth } from '../../../../server/sources/app/auth/auth';
import { inTx } from '../../../../server/sources/storage/inTx';
import { artifactsRoutes } from '../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { registerDeploymentRoutes } from '../../../../server/sources/app/api/routes/deployments/deploymentRoutes';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { createProjectSourceInTx } from '../../../../server/sources/app/projects/sources/projectSourceService';
import { makeShareEligibleForTest } from '../../../../server/sources/testkit/shareEligibility.testkit';
import { createArtifact } from '../../../../server/sources/app/artifacts/artifactWriteService';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1, TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1, TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readTelemetryCollectorKeyPinsV1 } from '@happier-dev/deployments/telemetry';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readAuthorizationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { DatabaseCaptureTraceGetResultV1Schema } from '@happier-dev/database-protocol';
import { buildTriageEntryRouteSegmentV1, readTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { getTelemetryException, scanTelemetryExceptions, TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from '../../../../../packages/plugins/telemetry/src/exceptions/source.js';
import { TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ } from '../../../../../packages/plugins/telemetry/src/exceptions/serviceFactIds.js';
import { TELEMETRY_EXCEPTION_SOURCE_ACTIONS } from '../../../../../packages/plugins/telemetry/src/exceptions/sourceActions.js';
import { exceptionDetailDataSchema, exceptionOccurrencesReadResultSchema } from '../../../../../packages/plugins/telemetry/src/exceptions/contracts.js';
import { DATABASE_CAPTURE_PLUGIN } from '../../../../../packages/plugins/telemetry/src/manifest.js';
import { exceptionActions } from '../../../../../packages/plugins/telemetry/src/exceptions/actions.js';
import { startCollectorIssueProjection } from '../../../../../packages/plugins/telemetry/src/exceptions/collectorIssues.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from '../../../../../packages/plugins/telemetry/src/exceptions/issueRecord.js';
import { localCaptureBackground } from '../../../../../packages/plugins/telemetry/src/background.js';
import { captureMigrations } from '../../../../../packages/plugins/telemetry/src/store/capture.js';
import { telemetryPartition } from '../../../../../packages/plugins/telemetry/src/telemetry/assignments.js';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite.js';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc/socket';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const credentials = vi.hoisted(() => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: 'collector-owner' })).toString('base64url')}.signature`, encryption: null }));
// Stored credentials are an OS boundary. The ingress, codec, registry, Action handler and issue writer are real.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => credentials }));
afterEach(() => resetActiveAccountSettingsSnapshotForTests());

it('serves a retained issue to an admitted Environment member from the owner\'s collector', async () => {
    const action = parseQualifiedPluginActionId(TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1)!;
    const serverId = `srv_${'e'.repeat(32)}`;
    const machineId = 'collector-machine';
    const installationId = 'collector-installation';
    const [environmentId, otherEnvironmentId] = ['shared-environment', 'private-environment'];
    const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(31));
    const ownerId = 'collector-owner';
    const guestId = 'plain-environment-member';
    const outsiderId = 'outside-environment';
    const deployerId = 'encrypted-environment-deployer';
    const deployerSecret = nacl.randomBytes(32);
    const deployerKeys = resolveAccountProofKeys({ token: '', encryption: { type: 'legacy', secret: deployerSecret } });
    const recipient = installationRecipientFixture(installation, installationId);
    const home = await createLightSqliteHarness({ tempDirPrefix: 'plain-shared-issues-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: serverId } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(async () => { await app.close(); await home.close(); });
    registerDeploymentRoutes(app);
    registerExternalActionRoutes(app);
    artifactsRoutes(app);
    const bearers = new Map(await Promise.all([ownerId, guestId, outsiderId, deployerId].map(async id => {
        await db.account.create({ data: { id, encryptionMode: id === deployerId ? 'e2ee' : 'plain',
            ...(id === deployerId && deployerKeys.contentKey
                ? { contentPublicKey: Buffer.from(nacl.box.keyPair.fromSecretKey(deployerKeys.contentKey).publicKey) } : {}) } });
        const bearer = await auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        return [id, bearer] as const;
    })));
    const headers = (id: string) => ({ authorization: `Bearer ${bearers.get(id)}` });
    await db.machine.create({ data: {
        id: machineId, accountId: ownerId, active: true, installationId,
        installationPublicKey: Buffer.from(installation.publicKey),
        installationXWingPublicKey: Buffer.from(recipient.installationXWing.publicKey),
        installationXWingKeySignature: Buffer.from(recipient.installationXWingKeySignature!, 'base64url'),
        metadata: encodePlainMachineStoredContent({}),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    await makeShareEligibleForTest(ownerId, deployerId);
    const project = await inTx(tx => createProjectSourceInTx(tx, ownerId, {
        serverId, requestKey: 'shared-issues-project', name: 'Checkout', audience: [{ principal: { kind: 'account', accountId: deployerId }, level: 'view' }],
    }));
    if (!project.ok) throw new Error(project.error);
    const content = async (artifactId: string, kind: string, body?: string) => {
        const artifact = await createArtifact({ actorUserId: ownerId, artifactId,
            header: Buffer.from(encodePlainArtifactStoredContent({ kind, title: 'Checkout' }), 'base64'),
            body: Buffer.from(encodePlainArtifactStoredContent(body === undefined ? {} : { body }), 'base64'),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
        });
        if (!artifact.ok) throw new Error(artifact.error);
        return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    };
    const environmentContent = await content('environment-content', DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, JSON.stringify({
        ...createDeploymentEnvironmentDetailV1().content,
        telemetryCollector: { machineId, installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installation.publicKey) },
    }));
    const contentShare = await app.inject({ method: 'PUT', url: `/v1/artifacts/${environmentContent.contentArtifactId}/access/grants`,
        headers: headers(ownerId), payload: { artifactId: environmentContent.contentArtifactId,
            principal: { kind: 'account', accountId: deployerId }, accessLevel: 'view' } });
    expect(contentShare.statusCode, contentShare.body).toBe(200);
    await db.deploymentEnvironment.create({ data: {
        id: environmentId, projectSourceId: project.source.id, createdByAccountId: ownerId,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'chosen',
        principals: { create: { purpose: 'deploy', principalKind: 'account', principalId: deployerId, createdByAccountId: ownerId } },
        controllerMachineId: machineId, telemetryMachineId: machineId, telemetryExceptionsEnabled: true,
        ...environmentContent,
    } });
    const linkContent = await content('running-app-link', DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1);
    const artifactId = linkContent.contentArtifactId;
    const link = await db.deploymentTargetLink.create({ data: {
        environmentId, createdByAccountId: ownerId, role: 'runtime', sourceKind: 'host',
        targetKind: 'ownServer', hostTargetId: 'checkout-host', state: 'deployed',
        ...linkContent,
        machines: { create: { machineId, installationId, position: 0, state: 'active' } },
    } });
    await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { runtimeTargetLinkId: link.id } });
    await makeShareEligibleForTest(ownerId, guestId);
    const share = (method: 'PUT' | 'DELETE') => app.inject({ method, url: `/v1/artifacts/${artifactId}/access/grants`,
        headers: headers(ownerId), payload: { artifactId, principal: { kind: 'account', accountId: guestId },
            ...(method === 'PUT' ? { accessLevel: 'view' } : {}) },
    });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) });

    // The collector owner's issue writer publishes one issue in each Environment.
    const sqlite = createCaptureSqliteFixture();
    for (const migration of captureMigrations) await migration.up(sqlite.db);
    // SQLite is the daemon storage boundary. The action and the writer share the same collector lease.
    const storage = { daemon: { database: async () => sqlite.db } } as StorageService;
    const lease = await localCaptureBackground.acquireRuntime({
        signal: new AbortController().signal, services: { storage },
    });
    const runtime = lease.runtime;
    const { collection } = createInMemoryAccountCollection({ definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, pluginId: action.pluginId });
    let published = 0;
    const projection = startCollectorIssueProjection({ account: { collection: () => collection } as never, runtime,
        publicationBatch: () => async () => { published += 1; } });
    onTestFinished(async () => {
        projection.stop();
        await lease.release();
        sqlite.close();
    });
    await runtime.store.write([
        { kind: 'span', id: 'checkout-request', worktree: telemetryPartition(environmentId), source: 'otlp',
            at: 1000, traceId: 'trace', spanId: 'span', spanKind: 2, durationMs: 30, endpointMethod: 'GET', endpointRoute: '/checkout', outcome: 'error' },
        { kind: 'log', id: 'checkout-log', worktree: telemetryPartition(environmentId), source: 'otlp',
            at: 1001, traceId: 'trace', spanId: 'span', detail: { log: { body: 'checkout failed' } } },
    ]);
    for (const id of [environmentId, otherEnvironmentId]) {
        const partition = telemetryPartition(id);
        await runtime.store.write([{ kind: 'exception', id: `exception:${id}`, worktree: partition, at: 1000, fingerprint: 'fp-1',
            origin: 'span', serviceName: 'api', serviceVersion: 'build-1', type: 'TypeError', message: `checkout failed in ${id}`,
            topFrame: 'total (/srv/app/cart.js)', traceId: 'trace', spanId: 'span',
            detail: { exception: { timeUnixNano: '0', type: 'TypeError', stacktrace: 'TypeError: checkout failed' } } }]);
        projection.observe({ partition, environmentId: id }, ['fp-1']);
    }
    await vi.waitFor(() => expect(published).toBe(2));
    const { rows } = await collection.query({ index: 'by-environment', order: 'asc' });
    const issueIn = (id: string) => rows.find(row => row.value.environmentId === id)!.rowId;

    const plugin = definePlugin({ id: action.pluginId, version: '0.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: exceptionActions });
    const requestEvidenceActions = DATABASE_CAPTURE_PLUGIN.manifest.contributes.actions!.filter(({ id }) =>
        id === parseQualifiedPluginActionId(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)!.localId ||
        id === parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)!.localId);
    const manifest = { ...plugin.manifest, contributes: { ...plugin.manifest.contributes,
        actions: [...plugin.manifest.contributes.actions!, ...requestEvidenceActions] } };
    const activate = async (api: PluginApi) => {
        await plugin.activate(api);
        // Install the authored request and log handlers without mounting unrelated background services.
        await DATABASE_CAPTURE_PLUGIN.activate({ ...api, actions: {
            register(id, handler, options) {
                if (requestEvidenceActions.some(declaration => declaration.id === id)) api.actions.register(id, handler, options);
            },
        }, notifications: { registerChannel() {} }, resources: { registerDynamicResource() {} },
        backgroundServices: { register() {} }, serviceLaunchEnvironments: { register() {} } });
    };
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate }) }],
        async resolveContributes(happyHomeDir) { return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })); },
        runtimeOptions: { resolveCurrentMachineId: () => machineId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }) } });
    onTestFinished(() => fixture.dispose());
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        invokeContributedAction: createCommittedContributedActionInvoker({
            acquireRuntimeRegistryLease: async () => ({ registry: fixture.registry, source: 'ephemeral',
                durableRevision: -1, release: async () => {} }) }) });

    const ownerCredentials = { ...credentials, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(22) } };
    const prepareRequesterAccountContext: Parameters<typeof executeExternalAction>[0]['prepareRequesterAccountContext'] =
        ({ authorization }) => prepareRequesterAccountActionContext({ authorization,
            purpose: { kind: 'external_action' }, machineId, installationId, installationPrivateKey: installation.secretKey,
            serverId, serverIdentityId: serverId, serverHttpBaseUrl: 'http://127.0.0.1:1', ownCredentials: credentials,
            isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
            createExecutor: () => executor });
    const readCollectorPinsAsDeployer = () => readTelemetryCollectorKeyPinsV1([environmentId], {
        listEnvironments: async ids => {
            const query = new URLSearchParams({ serverId });
            for (const id of ids) query.append('environmentIds', id);
            const response = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`, headers: headers(deployerId) });
            const page = DeploymentEnvironmentListResultV1Schema.parse(response.json());
            if (!page.ok) throw new Error('Expected the deployer Environment from Home');
            return page;
        },
        readArtifacts: async ids => Promise.all(ids.map(async id => {
            const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(deployerId) });
            if (response.statusCode !== 200) return null;
            const artifact = response.json<{ id: string; header: string; headerVersion: number; body: string; bodyVersion: number }>();
            const body = readRecord(decodePlainArtifactStoredContent(artifact.body)).body;
            if (typeof body !== 'string') return null;
            return { artifactId: artifact.id,
                revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
                header: readRecord(decodePlainArtifactStoredContent(artifact.header)), body };
        })),
    });
    const execute = async (accountId: string, selection: object, sealedInstead?: { action: typeof action; input: object }, proveAccount = false, mode: 'plain' | 'e2ee' = 'e2ee', invokedAction = action, selectedMachineId = machineId) => {
        const evidence = 'source' in selection;
        const signedInput = { action: invokedAction, input: evidence ? selection : { serverId, environmentId, ...selection } };
        const input = sealedInstead ?? signedInput;
        const deploymentReadAdmission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, signedInput);
        const target = { kind: 'machine' as const, machineId: selectedMachineId };
        const useHome = bearers.has(accountId) && (mode === 'plain' || accountId === deployerId);
        const authentication = { kind: useHome ? 'account' as const : 'terminal' as const, tokenEpoch: 0 };
        const surface = useHome ? 'ui' as const : 'cli' as const;
        // The App requests automation for issue reads and present-user authority for a pressed transition.
        const authority = formatQualifiedPluginActionId(invokedAction) === TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1
            ? 'present_user' as const : 'account_automation' as const;
        const binding = { serverIdentityId: serverId, accountId, authentication,
            actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: crypto.randomUUID(), target };
        const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
        const envelope = { ...sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            binding, input, material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes }),
            deploymentReadAdmission, telemetryCollectorCodec: true as const };
        const admission = useHome ? await app.inject({
            method: 'POST', url: `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`,
            headers: { ...headers(accountId), ...(authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: authority } : {}) },
            payload: { v: 1, machineId: selectedMachineId, envelope },
        }) : null;
        if (admission && admission.statusCode !== 200)
            return { result: { kind: 'home_refusal' as const, status: admission.statusCode }, open: undefined };
        const homeAuthorization = admission && ExternalActionExecutionAuthorizationV1Schema.parse(admission.json());
        const collector = homeAuthorization ? await readAuthorizationRecipientV1(homeAuthorization) : recipient;
        if (!collector) throw new Error('Home did not identify the admitted collector');
        const authorization = sealManagedControllerActionCodecV1({ material, ...collector,
            randomBytes: nacl.randomBytes,
            ...(accountId === deployerId ? { accountProofKeys: deployerKeys } : proveAccount ? { accountProofKeys: resolveAccountProofKeys(ownerCredentials) } : {}),
            invocation: { caller: { kind: 'host' }, surface, authority },
            collectorKeyPins: accountId === deployerId ? await readCollectorPinsAsDeployer() : mode === 'e2ee'
                ? [{ environmentId, collector: { machineId,
                    installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installation.publicKey) } }] : undefined,
            authorization: homeAuthorization ?? ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'fixture-signed-home-proof', binding: {
                ...binding, custodianAccountId: 'collector-owner', machineId, installationId, accountEncryptionMode: mode,
                telemetryCollectorCodec: true, contributedActionId: formatQualifiedPluginActionId(invokedAction),
                deploymentReadAdmission,
                deploymentTelemetryRead: [{ environmentId, revision: 7, capabilities: { exceptions: true } }],
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } }) });
        const open = (response: Parameters<typeof openExternalActionResponseV2>[0]['envelope']) =>
            openExternalActionResponseV2({ envelope: response, binding, material, request: envelope });
        if (accountId === deployerId) {
            const carrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: accountId, carrier: 'home_relay', machineId: selectedMachineId,
                actionId: binding.actionId, envelope, executionBinding: authorization.binding,
            }));
            if (carrier.kind !== 'admitted') throw new Error(`Home refused the Action carrier: ${carrier.code}`);
            const { actorAccountId, custodianAccountId, machineId: admittedMachineId, installationId: admittedInstallationId,
                role, encryptionMode } = carrier;
            const manager = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId,
                encryptionMode: 'e2ee', encryptionKey: nacl.randomBytes(32), encryptionVariant: 'dataKey', logger: () => {},
                authorizeRequest: (rpc, source) => authorizeMachineRpcRequest(rpc, {
                    machineId, resolveInstallationId: () => installationId, resolveCustodianAccountId: async () => ownerId,
                    resolveHomeServerIdentityId: async () => serverId,
                    verifyMachineAdmission: async () => { throw new Error('Expected the signed Action ingress'); },
                    readOwnerShareCustody: () => ({ installed: credentials, read: async () => ({
                        accountId: ownerId, contentRoot: nacl.randomBytes(32), statement: undefined,
                    }) }),
                }, source) });
            registerExternalActionRpcHandler(manager, {
                machineId, currentServerId: serverId, resolveAccountId: async () => ownerId, resolveInstallationId: () => installationId,
                verifyExecutionAuthorization: async ({ authorization: proof }) =>
                    isDeepStrictEqual(await auth.verifyExternalActionExecutionAuthorization(proof.token), proof.binding),
                prepareRequesterAccountContext,
                resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
                receivingCustody: { ...testAccountActionCustody, readInstalledAccountKeys: async () => ownerCredentials },
                externalActionMachineRequestPrivateKey: installation.secretKey,
            });
            const method = `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
            const result = await manager.handleRequest({ method, authorization: ACTION_API_SERVER_ORIGIN, callerAuthority: authority,
                machineAdmission: { actorAccountId, custodianAccountId, machineId: admittedMachineId, installationId: admittedInstallationId,
                    role, encryptionMode },
                params: await socketRpcCodec.encodeParams({ mode: 'plain' }, {
                    actionId: binding.actionId, envelope, executionAuthorization: authorization,
                    principal: { accountId, authentication: binding.authentication, authority }, placement: { machineId, target },
                }, { method, callId: '0123456789abcdef0123456789abcdef' }),
            }, undefined, 'authenticated_home_socket');
            const reply = parseExternalActionDaemonDispatchResult(result);
            return { result: reply?.kind === 'response' ? { kind: 'response' as const, response: reply.prepared.response }
                : reply ?? result, open };
        }
        const result = await executeExternalAction({ actionId: binding.actionId, envelope, executionAuthorization: authorization,
            principal: { accountId, authentication: binding.authentication, authority },
            currentMachineId: machineId, currentAccountId: 'collector-owner', currentInstallationId: installationId, currentServerId: serverId,
            receivingCustody: { ...testAccountActionCustody, readInstalledAccountKeys: async () => mode === 'e2ee' ? ownerCredentials : credentials },
            surface, signal: new AbortController().signal, externalActionMachineRequestPrivateKey: installation.secretKey,
            verifyExecutionAuthorization: async ({ authorization }) => mode === 'e2ee' ||
                (await auth.verifyExternalActionExecutionAuthorization(authorization.token))?.requestId === binding.requestId,
            resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
            prepareRequesterAccountContext });
        return { result, open };
    };
    const read = async (accountId: string, selection: object, proveAccount = false, mode: 'plain' | 'e2ee' = 'e2ee', invokedAction = action, selectedMachineId = machineId) => {
        const { result, open } = await execute(accountId, selection, undefined, proveAccount, mode, invokedAction, selectedMachineId);
        expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response' });
        if (result.kind !== 'response' || !open) throw new Error('Expected the collector response');
        return open(result.response);
    };

    const selection = { selection: 'exact', issueId: issueIn(environmentId) };
    expect(await read('collector-owner', selection)).toMatchObject({
        ok: false, errorCode: 'account_key_proof_required', effectAttempted: false,
    });
    expect(await read('collector-owner', selection, true)).toMatchObject({
        ok: true, result: { kind: 'present', item: { id: issueIn(environmentId), environmentId } },
    });

    const granted = await share('PUT');
    expect(granted.statusCode, granted.body).toBe(200);
    const accountInvocation = (accountId: string) => {
        const { collection } = createInMemoryAccountCollection({
            definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, pluginId: action.pluginId,
        });
        return {
            invokedAtMs: 3000, signal: new AbortController().signal, accountScope: { serverId, accountId },
            services: { storage: { account: { collection: () => collection } }, actions: {
                async execute(action: string | ReturnType<typeof parseQualifiedPluginActionId>,
                    input: { environmentId?: string; environmentIds?: readonly string[]; cursor?: string }, options?: { machineId: string }) {
                    if (typeof action === 'string') {
                        const path = input.environmentId ? `/v1/deployments/environments/${input.environmentId}` : '/v1/deployments/environments';
                        const query = new URLSearchParams({ serverId, ...(input.cursor ? { cursor: input.cursor } : {}) });
                        for (const id of input.environmentIds ?? []) query.append('environmentIds', id);
                        const response = await app.inject({ method: 'GET', url: `${path}?${query}`, headers: headers(accountId) });
                        return response.json();
                    }
                    if (!action || !options?.machineId) throw new Error('Expected the Environment collector from the prior Home read');
                    const response = await read(accountId, input, false, 'plain', action, options.machineId);
                    if (!response.ok) throw new Error(response.errorCode);
                    return response.result;
                },
            } },
        } as unknown as PluginInvocationContext;
    };
    const invocation = accountInvocation(guestId);
    const readFacts = TELEMETRY_EXCEPTION_SOURCE_ACTIONS[TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ.localId].run;
    const [ownerFacts] = await readFacts({ environmentIds: [environmentId] }, accountInvocation(ownerId));
    const [guestFacts] = await readFacts({ environmentIds: [environmentId] }, invocation);
    expect(guestFacts).toEqual(ownerFacts);
    expect(guestFacts).toMatchObject({ openCount: 1, complete: true });
    const { sourceInstanceId, draft } = TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1.accountDataInstance!;
    const instance = { v: 1 as const, instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1, sourceInstanceId },
        binding: draft.binding, localInstanceKey: draft.localInstanceKey, configuration: draft.configuration };
    const scan = await scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 10 } }, invocation);
    if (!('observations' in scan)) throw new Error(JSON.stringify(scan));
    const [observation] = scan.observations;
    expect(scan.observations).toHaveLength(1);
    const ownerRoute = ownerFacts.latest?.entryRoute;
    expect(ownerRoute).toBe(buildTriageEntryRouteSegmentV1({ source: TELEMETRY_EXCEPTION_SOURCE_V1, ...observation.localRef }));
    const entry = ownerRoute ? readTriageEntryRouteSegmentV1(ownerRoute) : null;
    if (!entry) throw new Error('Expected an issue address from the list');
    const plainExact = await getTelemetryException({ v: 1, instance, localRef: entry }, invocation);
    expect(plainExact, JSON.stringify(plainExact)).toMatchObject({ kind: 'present',
        localRef: { entryId: issueIn(environmentId) }, detailData: { memberCollectorId: machineId } });
    if (plainExact.kind !== 'present') throw new Error('Expected the direct issue read');
    const detail = exceptionDetailDataSchema.parse(plainExact.detailData);
    const collectorMachineId = detail.memberCollectorId;
    if (!collectorMachineId) throw new Error('Expected the collector address from the exact read');
    const readAsPlainMember = (input: object, invokedAction = action) =>
        read(guestId, input, false, 'plain', invokedAction, collectorMachineId);

    const occurrenceAction = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1)!;
    const occurrencePage = await readAsPlainMember({
        issueId: entry.entryId, page: { limit: 1 },
        window: { since: 0, until: 3000, bucketMs: 1000 },
    }, occurrenceAction);
    expect(occurrencePage, JSON.stringify(occurrencePage)).toMatchObject({ ok: true, result: {
        status: 'ok', requestsAffected: 1,
        trend: [{ count: 0 }, { count: 1 }, { count: 0 }],
    } });
    const occurrences = exceptionOccurrencesReadResultSchema.parse(occurrencePage.ok ? occurrencePage.result : undefined);
    if (occurrences.status !== 'ok') throw new Error('Expected an occurrence page');
    const [occurrence] = occurrences.items;
    if (!occurrence?.traceId) throw new Error('Expected the linked occurrence');
    expect(await readAsPlainMember({ issueId: entry.entryId, page: { limit: 1 }, occurrenceId: occurrence.id, detailOnly: true },
        occurrenceAction)).toMatchObject({ ok: true, result: { status: 'ok', stacktrace: 'TypeError: checkout failed' } });
    const source = { kind: 'environment', serverId, environmentId: detail.environmentId };
    const request = await readAsPlainMember({ source, traceId: occurrence.traceId, evidence: 'application', page: { limit: 10 } },
        parseQualifiedPluginActionId(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)!);
    expect(request, JSON.stringify(request)).toMatchObject({ ok: true, result: { ok: true,
        summaries: expect.arrayContaining([expect.objectContaining({ id: 'checkout-request', endpointMethod: 'GET', endpointRoute: '/checkout' })]),
        logCorrelations: [expect.objectContaining({ logId: 'checkout-log' })],
    } });
    const trace = DatabaseCaptureTraceGetResultV1Schema.parse(request.ok ? request.result : undefined);
    if (!trace.ok) throw new Error('Expected the issue request');
    expect(await readAsPlainMember({ source, kind: 'log', id: trace.logCorrelations[0].logId },
        parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)!)).toMatchObject({ ok: true,
        result: { ok: true, detail: { log: { body: 'checkout failed' } } } });
    const transition = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1)!;
    const exactSelection = { selection: 'exact', issueId: entry.entryId };
    for (const [edit, status] of [['resolve', 'resolved'], ['reopen', 'open']] as const) {
        const editIssue = { issueId: entry.entryId, action: edit };
        expect((await execute(guestId, editIssue, undefined, false, 'plain', transition, collectorMachineId)).result)
            .toEqual({ kind: 'home_refusal', status: 403 });
        const updated = await read(deployerId, editIssue, false, 'e2ee', transition, collectorMachineId);
        expect(updated).toMatchObject({ ok: true, result: { issue: { status } } });
        expect(await readAsPlainMember(exactSelection)).toMatchObject({ ok: true, result: { item: { status } } });
    }

    const denied = async (accountId: string) => {
        const read = await execute(accountId, exactSelection, undefined, false, 'plain');
        expect(read.result).toEqual({ kind: 'home_refusal', status: 403 });
        const write = await execute(accountId, { issueId: entry.entryId, action: 'resolve' }, undefined, false, 'plain', transition);
        expect(write.result).toEqual({ kind: 'home_refusal', status: 403 });
    };
    await denied(outsiderId);
    const withdrawn = await share('DELETE');
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    await denied(guestId);

    const exact = await read('environment-member', selection);
    expect(exact, JSON.stringify(exact)).toMatchObject({ ok: true,
        result: { kind: 'present', item: { id: issueIn(environmentId), environmentId } } });
    expect(await read('environment-member', { selection: 'page', limit: 10 })).toMatchObject({ ok: true,
        result: { kind: 'page', items: [{ id: issueIn(environmentId), environmentId }] } });
    // Admission to one Environment never reaches an issue the same collector retains for another.
    expect(await read('environment-member', { selection: 'exact', issueId: issueIn(otherEnvironmentId) }))
        .toMatchObject({ ok: true, result: { kind: 'absent' } });
    // The owner's share record isn't asked for this read, so the sealed input has to be the read Home signed.
    expect((await execute('environment-member', { selection: 'page', limit: 10 }, {
        action: parseQualifiedPluginActionId(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1)!,
        input: { source: { kind: 'environment', serverId, environmentId } },
    })).result).toMatchObject({ kind: 'invalid_request' });
});
