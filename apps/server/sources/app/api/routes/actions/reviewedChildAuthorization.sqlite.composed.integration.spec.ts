import { signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { installationRecipientFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import nacl from 'tweetnacl';
import { Server } from 'socket.io';
import axios from 'axios';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
  DeploymentDomainMutationResultV1Schema,
  DeploymentChildRpcV1Schema,
  projectDeploymentChildRoutingV1,
  DeploymentTargetLinkInputV1Schema,
  DeploymentEnvironmentCreateInputV1Schema,
  DeploymentEnvironmentGetInputV1Schema,
  DeploymentTransitionInputV1Schema,
  DeploymentBindingsSetResultV1Schema,
  computeDeploymentTransitionRequestDigestV1,
} from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createActionExecutor, readHostAdmittedReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { computeEnvironmentSecretLaunchAdmissionDigestV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { createDeploymentRolloutRecoveryPublicationV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentPlatformContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { DeploymentTargetLinkProviderContentV1Schema, DeploymentTargetRoleInputProtocolSchemasV1,
    DeploymentTargetRoleResultV1ProtocolSchema, deploymentTargetRoleWithNativeSelectorV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, createDeploymentDomainContentArtifactIdV1,
    createDeploymentLinkContentArtifactIdV1, createDeploymentEnvironmentContentArtifactIdV1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER,
    ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { startSocket } from '@/app/api/socket';
import type { ExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createReviewedChildAuthorizationFixture } from './reviewedChildAuthorization.composed.testkit';
import { auth } from '@/app/auth/auth';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { resolveMachineAdmission, setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import type { ActionExecutorContext, ActionExecuteResult, HostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { machineSecretGrantTestKeys } from '@/testkit/machineSecretGrantKeys.testkit';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '../../../../../../../packages/plugin-sdk/src/connected-accounts/serviceDeclarations';
import { AutomationEventAdmitDefinitionSelectorV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { prepareForkPreviewCreateForHost } from '../../../../../../cli/src/deployments/forkPreviewCreateForHost';
import { createPlatformFailureEnrollmentForHost } from '../../../../../../cli/src/deployments/platformFailureEnrollment';
import { createPlatformFailureNoticeFixture } from '../../../../../../cli/src/deployments/platformFailureNotices.testkit';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { installAxiosFastifyAdapter } from '../../../../../../cli/src/testkit/http/axiosAdapter';
import { createCredentialedAccountArtifactStore } from '../../../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { readEnvironmentDomainSecretLaunchAdmissionForHost, readEnvironmentSecretLaunchAdmissionForHost,
    readEnvironmentSecretBindingPreparationForHost } from '../../../../../../cli/src/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionRequestV2, openExternalActionResponseV2, prepareExternalActionResponseV2,
    sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { openExternalActionInvocationTransportKeyV1, sealExternalActionOwnInstallationInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readAuthorizationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1, SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import {
  decodeReviewedActionChildHttpProofV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { isDeploymentBackupConfigureNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { encodeStoredCredentials } from '../../../../../../cli/src/persistence';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { verifyExternalActionDomainExecutionRequest, verifyExternalActionMachineRpcExecution } from '@/app/auth/externalActionExecutionAuthorization';
import { deriveBackupReceiverSetupRunIdV1, deriveMachineSetupCombinedRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { registerWorkflowRunStorageRoutes } from '../automations/registerWorkflowRunStorageRoutes';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '../account/registerAccountSettingsRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { mutateQualifiedConnectedServiceCredential } from '../connect/qualifiedConnectedAccounts/credentialRepository';
import { createWorkflowRunStorageClient } from '../../../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import { registerManagedChildAuthorizationCharacterization } from './managedChildAuthorization.composed.testkit';
import { registerWorkflowChildAuthorizationCharacterization } from './workflowChildAuthorization.composed.testkit';
import { registerAccountChildAuthorizationComposedTests } from './accountChildAuthorization.composed.testkit';
import { createExternalActionSourceMachineRpcExecution, createExternalActionAuthorizedRequestHeaders,
    verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createNativeSessionTeamCredentialFixture } from '@/app/teams/credentials/sessionBinding.testkit';
import { machinesRoutes } from '../machines/machinesRoutes';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { createDaemonDeploymentActionDeps } from '../../../../../../cli/src/deployments/createDaemonDeploymentActionDeps';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { createAuthoredAdmittedPluginRuntimeFixture } from '../../../../../../cli/src/plugins/testkit/admittedRuntime';
import { createConnectedAccountPurposeBindingOwner } from '../../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } from '../../../../../../cli/src/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createUnavailableActionTransportDeps } from '../../../../../../cli/src/testkit/actionTransportDeps';
import { prepareRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { executeExternalAction } from '../../../../../../cli/src/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCliActionExecutorHarness } from '../../../../../../cli/src/session/actions/createCliActionExecutorHarness';
import { createSnapshotActionSettingsProvider } from '../../../../../../cli/src/settings/actionsSettingsProvider';
import { createPreviewEnrollmentForHost } from '../../../../../../cli/src/deployments/previewEnrollment';
import { readDeploymentEnvironmentForHost } from '../../../../../../cli/src/deployments/readEnvironmentForHost';
import { normalizePluginManifestV2 } from '../../../../../../cli/src/plugins/manifest/normalize';
import { projectLoadedPluginContributes } from '../../../../../../cli/src/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '../../../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry';
import { createPluginRuntimeOccurrenceId } from '../../../../../../cli/src/plugins/runtime/runtimeSlots';
import type { LoadedPlugin } from '../../../../../../cli/src/plugins/discovery/load/installed';
import { PLUGIN_MANIFEST as githubManifest } from '../../../../../../../packages/plugins/scm-github/src/manifest';
import { PLUGIN_MANIFEST as machineServicesManifest } from '../../../../../../../packages/plugins/machine-services/src/manifest';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '../../../../../../cli/src/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

describe('public roots through real reviewed-child packet producers', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-reviewed-child-', initAuth: true, initEncrypt: true,
            initFiles: true, env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: 'true',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1', HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' } });
    }, 300_000);
    afterAll(async () => { await harness?.close(); });
    registerManagedChildAuthorizationCharacterization();
    registerWorkflowChildAuthorizationCharacterization();
    registerAccountChildAuthorizationComposedTests();

    async function deploymentFixture(options?: Readonly<{
        sockets?: true;
        machineCustodianAccountId?: string;
        afterAuth?: (request: Readonly<{ method: string; url: string }>) => Promise<void> | void;
    }>) {
        const f = await createReviewedChildAuthorizationFixture(undefined, options?.machineCustodianAccountId);
        const serverId = await getOrCreateServerIdentityId();
        // A current installation carries the key its Environment secrets are sealed to.
        const { xWingPublicKey } = await machineSecretGrantTestKeys(f.keyPair.secretKey);
        await db.machine.update({ where: { id: f.machine.id }, data: { installationXWingPublicKey: new Uint8Array(xWingPublicKey) } });
        const source = await inTx(tx => createProjectSourceInTx(tx, f.account.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Reviewed child', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const artifact = async (kind = 'deployment-environment.v1', content: unknown = createDeploymentEnvironmentDetailV1().content,
            header: unknown = { kind, title: 'Reviewed child' }, artifactId: string = crypto.randomUUID()) => {
            const result = await createArtifact({ actorUserId: f.account.id, artifactId,
                header: decodeBase64(encodePlainArtifactStoredContent(header)),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content) })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!result.ok) throw new Error(result.error);
            return { contentArtifactId: result.artifact.id, contentHeaderVersion: result.artifact.headerVersion,
                contentBodyVersion: result.artifact.bodyVersion };
        };
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: f.account.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, buildMachineId: f.machine.id, ...await artifact() } });
        const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: f.account.id, role: 'runtime', state: 'deployed', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', machines: { create: [{ machineId: f.machine.id,
                installationId: f.machine.installationId!, position: 0, state: 'active' }] },
            ...await artifact('deployment-target-link.v1') } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        if (options?.afterAuth) {
            const afterAuth = options.afterAuth;
            app.addHook('onRoute', routeOptions => {
                const existing = routeOptions.preHandler
                    ? (Array.isArray(routeOptions.preHandler) ? routeOptions.preHandler : [routeOptions.preHandler])
                    : [];
                routeOptions.preHandler = [...existing, async request => {
                    await afterAuth({ method: request.method, url: request.url });
                }];
            });
        }
        const transitions: Array<{ path: string; body: unknown; status: number }> = [];
        const requests: Array<{ method: string; path: string; status: number }> = [];
        const dispatches: Array<Parameters<ExternalActionDaemonDispatcher>[0]> = [];
        app.addHook('onResponse', (request, reply, done) => {
            requests.push({ method: request.method, path: request.url, status: reply.statusCode });
            if (request.url.endsWith('/transitions')) transitions.push({ path: request.url, body: request.body, status: reply.statusCode });
            done();
        });
        registerExternalActionRoutes(app, { dispatch: async request => {
            // The daemon network is the boundary; the observer uses the actual receiver below.
            dispatches.push(request);
            return { kind: 'placement_error', code: 'target_unavailable' };
        } });
        registerDeploymentRoutes(app);
        registerWorkflowRunStorageRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAccountProfileRoute(app);
        registerAccountSettingsRoutes(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await machinesRoutes(app);
        await artifactsRoutes(app);
        if (options?.sockets) startSocket(app);
        await app.ready();
        const origin = options?.sockets ? await app.listen({ host: '127.0.0.1', port: 0 }) : f.origin;
        const deployInput = { serverId, environmentId: environment.id, expectedRevision: environment.revision,
            targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: crypto.randomUUID(),
            ...await artifact('deployment-receipt.v1') };
        return { ...f, origin, serverId, source: source.source, environment, link, deployInput, artifact, resourceApp: app, transitions, requests, dispatches,
            close: async () => { try { if (app.machineDaemonPresence instanceof Server) await app.machineDaemonPresence.close(); }
                finally { await app.close(); await f.app.close(); } } };
    }

    it.each([
        { reader: 'the owner reading a failed build log', actionId: DEPLOYMENT_LOGS_READ_ACTION_ID_V1 },
        { reader: 'a viewer querying a shared database', actionId: ACTION_INVOKE_ACTION_ID_V1 },
    ])('relays a sealed plain Account read for $reader', async ({ actionId }) => {
        const f = await deploymentFixture();
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        try {
            const buildLog = actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1;
            const machineId = f.machine.id;
            const installationId = f.machine.installationId!;
            await db.machine.update({ where: { id: machineId }, data: {
                active: true, lastActiveAt: new Date(), operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            } });
            const receipt = await db.deployment.create({ data: {
                environmentId: f.environment.id, targetLinkId: f.link.id, operation: 'deploy',
                state: buildLog ? 'failed' : 'succeeded', requestKey: crypto.randomUUID(),
                actionOperationId: crypto.randomUUID(), requestedByAccountId: f.account.id,
                ...await f.artifact('deployment-receipt.v1', createDeploymentReceiptDetailV1().content),
            } });
            const requester = buildLog ? f.account : await db.account.create({ data: { encryptionMode: 'plain' } });
            if (!buildLog) {
                await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: receipt.id } });
                await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: f.link.contentArtifactId!,
                    accountId: requester.id, accessLevel: 'view', createdByAccountId: f.account.id } });
            }
            const token = buildLog ? f.presentUserToken : await auth.createToken(requester.id, undefined, {
                kind: 'account', authority: 'present_user', signIn: { none: 'readiness' },
            });
            const headers = { authorization: `Bearer ${token}` };
            const placement = { serverId: f.serverId, environmentId: f.environment.id,
                deploymentId: receipt.id, targetLinkId: f.link.id };
            // The exact receipt placement lets the App address the historical builder before it knows the Machine.
            const sql = 'SELECT 1 AS visible_value';
            const input = buildLog ? { ...placement, machineId, installationId, kind: 'build' }
                : { action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!, input: {
                    operation: 'statement.run', mode: 'read', target: { kind: 'deployment_service',
                        environment: { serverId: f.serverId, projectSourceId: f.source.id, environmentId: f.environment.id },
                        deploymentId: receipt.id, targetLinkId: f.link.id, serviceId: 'postgres', database: 'app' },
                    statement: { sql, parameters: [] },
                } };
            const binding = { serverIdentityId: f.serverId, accountId: requester.id,
                authentication: { kind: 'account' as const, tokenEpoch: requester.tokenEpoch }, actionId,
                requestId: crypto.randomUUID(), target: { kind: 'machine' as const, machineId } };
            const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
            const envelope = sealExternalActionRequestV2({ binding, input, material, writePolicy: 'invocation',
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes });
            const execution = { ok: true as const, result: { accepted: true } };
            const forwardRpc = vi.fn(async ({ callParams, targetUserId }: {
                callParams: unknown; targetUserId: string;
            }) => {
                const forwarded = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
                expect(targetUserId).toBe(f.account.id);
                expect(forwarded.principal.accountId).toBe(requester.id);
                expect(forwarded.envelope).toEqual(envelope);
                expect(callParams).not.toHaveProperty('envelope.input');
                expect(JSON.stringify(callParams)).not.toContain(sql);
                const authorization = forwarded.executionAuthorization!;
                const openedMaterial = openExternalActionInvocationTransportKeyV1({ authorization, machineId, installationId,
                    serverIdentityId: f.serverId,
                    installationXWing: installationXWingFixture(f.keyPair.secretKey) });
                if (!openedMaterial) throw new Error('The receiving installation could not open the invocation key');
                expect(openExternalActionRequestV2({ envelope: forwarded.envelope, binding, material: openedMaterial,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })?.input).toEqual(input);
                return { ok: true as const, result: createExternalActionDaemonDispatchResponse(prepareExternalActionResponseV2({
                    binding, request: envelope, executedMachineId: machineId, execution, material: openedMaterial,
                    randomBytes: nacl.randomBytes,
                })) };
            });
            registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
                io: createSocketRoomDiscoveryHarness(async () => []), forwardRpc,
            }) });
            const packet = { v: 1, machineId, envelope };
            const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers, payload: packet });
            expect(minted.statusCode, minted.statusCode === 200 ? undefined : minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            expect(authorization.binding).toMatchObject({ accountId: requester.id, accountEncryptionMode: 'plain',
                custodianAccountId: f.account.id, installationId });
            if (!buildLog) {
                expect(authorization.binding.deploymentDatabaseAccess?.summary).toMatchObject({ canRead: true, canWrite: false });
            }
            const recipient = await readAuthorizationRecipientV1(authorization);
            if (!recipient) throw new Error('The mint did not publish the installation recipient');
            const sealer = { invocationSecret: material.machineKey, randomBytes: nacl.randomBytes };
            const executionAuthorization = sealExternalActionOwnInstallationInvocationV1({ ...sealer, ...recipient, authorization });
            const relay = (proof: typeof executionAuthorization) => app.inject({ method: 'POST',
                url: `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`, headers,
                payload: { ...packet, executionAuthorization: proof },
            });
            if (buildLog) {
                const refused = await relay({ ...executionAuthorization, invocationTransportKey: {
                    ...executionAuthorization.invocationTransportKey!, installationId: crypto.randomUUID() } });
                expect(refused.statusCode, refused.body).toBe(400);
                expect(refused.json()).toMatchObject({ code: 'invalid_encrypted_envelope', requestId: binding.requestId });
                expect(forwardRpc).not.toHaveBeenCalled();
            }
            const response = await relay(executionAuthorization);
            expect(response.statusCode, response.statusCode === 200 ? undefined : response.body).toBe(200);
            expect(openExternalActionResponseV2({ envelope: response.json(), binding, request: envelope, material })).toEqual(execution);
            expect(forwardRpc).toHaveBeenCalledOnce();
        } finally {
            await app.close();
            await f.close();
        }
    });

    it('settles a contributed-target observer through the real reviewed role and native transition producer', async () => {
        const f = await deploymentFixture({ sockets: true });
        const pluginId = 'example.platform';
        let purposeBindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [] };
        // Persistence and remote provider credentials are boundaries; role admission and execution stay real.
        const unused = async (): Promise<never> => { throw new Error('Observation must not acquire provider credentials or a workspace'); };
        const connectedAccounts = createConnectedAccountPurposeBindingOwner({
            store: { read: async () => purposeBindings, update: async mutate => (purposeBindings = mutate(purposeBindings)),
                subscribe: () => ({ dispose() {} }) }, selectTarget: unused,
            resolveTarget: async target => target.kind === 'account' && target.account.service.pluginId === pluginId
                && target.account.service.localId === 'service' && target.account.accountId === 'credential'
                ? { displayName: 'Observer provider', account: target.account } : null,
            materializeAccount: unused, materializeNative: unused, projectTargetAccounts: unused,
            assertTargetAccountMaterializable: unused,
        });
        const closed = { type: 'object' as const, properties: {}, additionalProperties: false };
        const roles = ['inspect', 'link', 'deploy', 'observe'] as const;
        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ runtimeOptions: {
            resolveCurrentMachineId: () => f.machine.id, connectedAccounts, actionFormConnectedAccounts: connectedAccounts }, plugins: [{
            manifest: { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Observer provider',
                entrypoints: { daemon: './daemon.mjs' }, hostAccess: { required: [{ id: 'manage', capability: 'connectedAccounts',
                    reason: 'Read linked deployment state', scope: { serviceRefs: ['service'], operations: ['use'], materializationKinds: ['httpHeaders'] } }], optional: [] },
                contributes: { connectedAccountDescriptors: [{ id: 'service', title: 'Provider account', authentication: {
                    defaultModeId: 'manual', modes: [{ id: 'manual', kind: 'manual', outcomeReconciliation: 'none',
                        fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }] }] } }],
                    actions: roles.map(id => ({ id, title: id, scopes: ['global'], surfaces: ['plugin'], placementBindings: [],
                        execution: { target: 'daemon' }, hostAccess: ['manage'],
                        connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'manage' }],
                        dangerLevel: id === 'inspect' || id === 'observe' ? 'safe' : 'writesLocal',
                        inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1[id].jsonSchema, closed),
                        resultSchema: DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema })),
                    deploymentTargets: [{ id: 'runtime', title: 'Provider', icon: 'server-outline', role: 'runtime', targetKind: 'platform',
                        targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed,
                        actions: { inspect: 'inspect', link: 'link', deploy: 'deploy', observe: 'observe' } }] } },
            files: { 'daemon.mjs': `export function activate(api) {
                ${roles.map(role => `api.actions.register('${role}', async () => ({ v: 1, state: 'succeeded',
                    providerDeploymentId: 'existing-provider-deployment', observedAtMs: 2 }));`).join('\n')}
                api.connectedAccounts.register('service', {
                    authentication: { modes: { manual: { kind: 'manual', async complete() { return { status: 'connected', displayName: 'Provider', scopes: [] }; } } } },
                    async status() { return { status: 'connected', displayName: 'Provider', scopes: [] }; },
                    async refresh() { return { status: 'connected', displayName: 'Provider', scopes: [] }; },
                    async revoke() { return { status: 'remoteUnsupported' }; },
                    async materialize() { throw new Error('Observation does not materialize credentials'); }
                });
            }` } }] });
        const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
            createdAt: 1, installationId: f.machine.installationId!, publicKey: Buffer.from(f.keyPair.secretKey.slice(32)).toString('base64url'),
            privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
        try {
            expect(runtime.registry.pluginDiagnosticsByPluginId[pluginId] ?? []).toEqual([]);
            const credential = await mutateQualifiedConnectedServiceCredential({ accountId: f.account.id,
                ref: { service: { pluginId, localId: 'service' }, accountId: 'credential' },
                authenticationModeId: 'manual', expectedCredentialRevision: null,
                content: { t: 'plain', v: { token: 'synthetic-provider-token' } },
                metadata: { displayName: 'Observer provider', scopes: [] } });
            expect(credential.status).toBe('written');
            const provider = DeploymentTargetLinkProviderContentV1Schema.parse({ credentialPrincipal: { kind: 'account', accountId: f.account.id,
                purpose: { consumer: { pluginId, localId: 'link' }, purpose: 'manage' },
                target: { kind: 'account', account: { service: { pluginId, localId: 'service' }, accountId: 'credential' } } },
                providerIdentity: { providerAccountId: 'provider-account', providerResourceId: 'project', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: {} } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { sourceKind: 'plugin', pluginId,
                contributionLocalId: 'runtime', hostTargetId: null, targetKind: 'platform', machineId: f.machine.id,
                installationId: f.machine.installationId, ...await f.artifact('deployment-target-link.v1', provider), machines: { deleteMany: {} } } });
            const content = DeploymentPlatformContentV1Schema.parse({ sourceIntent: { ...createDeploymentReceiptDetailV1().content.sourceIntent,
                projectSourceId: f.source.id, sourceRevision: f.source.revision },
                sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [],
                platform: { targetLinkRevision: f.link.revision, ...provider,
                    observation: { v: 1, state: 'running', providerDeploymentId: 'existing-provider-deployment', observedAtMs: 1 } } });
            const input = { ...f.deployInput, ...await f.artifact('deployment-receipt.v1', content,
                createDeploymentReceiptArtifactHeaderV1('Observer receipt', content)) };
            const root = await f.root('deployments.deploy', input);
            const path = `/v1/deployments/environments/${f.environment.id}/deploy`;
            const body = { ...input, actionOperationId: crypto.randomUUID() };
            const admitted = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                headers: await f.headers(root, { effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
            expect(admitted.statusCode, admitted.body).toBe(200);
            const receipt = await db.deployment.findFirstOrThrow({ where: { environmentId: f.environment.id } });
            // The remote provider has already begun this admitted deployment.
            await db.deployment.update({ where: { id: receipt.id }, data: { state: 'running' } });
            const observationInput = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: receipt.id };
            const rootObserver = await f.root('deployments.receipts.observe', observationInput);
            const receiptReadPath = `/v1/deployments/receipts/${receipt.id}?serverId=${f.serverId}&environmentId=${f.environment.id}`;
            for (const [method, readPath, status] of [
                ['GET', receiptReadPath, 200],
                ['GET', receiptReadPath.replace(f.environment.id, crypto.randomUUID()), 401],
                ['GET', receiptReadPath.replace(f.serverId, crypto.randomUUID()), 401],
                ['GET', `${receiptReadPath}&include=all`, 401],
                ['HEAD', receiptReadPath, 401],
            ] as const) {
                const response = await f.resourceApp.inject({ method, url: readPath,
                    headers: await f.headers(rootObserver, { effectActionId: 'deployments.receipts.observe', method, path: readPath }) });
                expect(response.statusCode, `${method} ${readPath}: ${response.body}`).toBe(status);
            }
            const acquire = async () => { const lease = runtime.controller.tryAcquireRuntimeRegistry();
                if (!lease) throw new Error('Observer registry retired'); return lease; };
            const deps = createDaemonDeploymentActionDeps({ credentials: { token: f.presentUserToken, encryption: null },
                serverId: f.serverId, serverHttpBaseUrl: f.origin, machineId: f.machine.id,
                acquirePluginRuntimeRegistryLease: acquire, resolveRequesterIdentity: unused, runtime: { acquire: unused } });
            const actionDeps = { ...createUnavailableActionTransportDeps(), ...deps,
                listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(runtime.registry, selection),
                invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: acquire }) } satisfies Parameters<typeof createActionExecutor>[0];
            const executor = createActionExecutor(actionDeps);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: rootObserver.binding.requestId,
                target: rootObserver.binding.target, input: observationInput });
            await f.resourceApp.inject({ method: 'POST', url: `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}deployments.receipts.observe`,
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: envelope });
            expect(f.dispatches).toHaveLength(1);
            const dispatch = f.dispatches[0];
            const received = await runWithServerHttpBaseUrl(f.origin, () => executeExternalAction({
                receivingCustody: testAccountActionCustody,
                actionId: dispatch.actionId, envelope: dispatch.envelope, principal: dispatch.principal,
                executionAuthorization: rootObserver, executor, currentMachineId: f.machine.id,
                currentInstallationId: f.machine.installationId!, currentServerId: f.serverId,
                currentAccountId: f.account.id, currentServerHttpBaseUrl: f.origin, surface: 'cli',
                externalActionMachineRequestPrivateKey: f.keyPair.secretKey,
                verifyExecutionAuthorization: input => verifyExternalActionExecutionAuthorizationCurrent({ ...input, installationId: f.machine.installationId!,
                    privateKey: f.keyPair.secretKey, serverHttpBaseUrl: f.origin }),
                resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: f.presentUserToken, encryption: null }, serverApiUrl: f.origin }),
                prepareRequesterAccountContext: input => prepareRequesterAccountActionContext({ ...input, purpose: input.purpose ?? { kind: 'external_action' },
                        machineId: f.machine.id, installationId: f.machine.installationId!, installationPrivateKey: f.keyPair.secretKey,
                        serverId: f.serverId, serverIdentityId: f.serverId, serverHttpBaseUrl: f.origin,
                        ownCredentials: { token: f.presentUserToken, encryption: null },
                        isCurrent: () => verifyExternalActionExecutionAuthorizationCurrent({ authorization: input.authorization, effectActionId: input.authorization.binding.actionId,
                            target: input.authorization.binding.target, installationId: f.machine.installationId!,
                            privateKey: f.keyPair.secretKey, serverHttpBaseUrl: f.origin }),
                        createExecutor: admitted => createCliActionExecutorHarness({ token: admitted.credentials.token,
                            credentials: admitted.credentials, sessionId: '', mode: 'plain', ctx: null,
                            serverId: f.serverId, serverIdentityId: f.serverId, serverHttpBaseUrl: admitted.serverHttpBaseUrl,
                            actionsSettingsProvider: createSnapshotActionSettingsProvider(() => {
                                const snapshot = admitted.savedSecretOperationContext.readSnapshot();
                                if (!snapshot) throw new Error('Observer requester Account context retired');
                                return snapshot;
                            }),
                        }, actionDeps).executor }),
            }));
            expect(received, JSON.stringify({ received, requests: f.requests })).toMatchObject({ kind: 'response' });
            if (received.kind !== 'response' || received.response.v !== 1) throw new Error('Observer must return its public response');
            const result = received.response.execution;
            expect(result, JSON.stringify({ result, requests: f.requests })).toMatchObject({ ok: true, result: { state: 'succeeded', deploymentId: receipt.id } });
            expect((await db.deployment.findUniqueOrThrow({ where: { id: receipt.id } })).state).toBe('succeeded');
            expect(f.transitions).toHaveLength(1);
            expect(f.transitions[0].status).toBe(200);
            const wire = DeploymentTransitionInputV1Schema.parse(f.transitions[0].body);
            const foreignPath = f.transitions[0].path.replace(receipt.id, crypto.randomUUID());
            const refused = await f.resourceApp.inject({ method: 'POST', url: foreignPath, payload: wire,
                headers: await f.headers(rootObserver, { effectActionId: 'deployments.receipts.observe', method: 'POST', path: foreignPath, body: wire }) });
            expect(refused.statusCode, refused.body).toBe(401);
        } finally { identity.mockRestore(); await runtime.dispose(); await f.close(); }
    });

    it.each(['deployments.deploy', 'deployments.rollback', 'deployments.promote', 'deployments.teardown'] as const)(
        'admits joining-member Domain discovery through the public plain %s issuer within its signed Home and Environment', async actionId => {
        const f = await deploymentFixture();
        const restoreHttp = installAxiosFastifyAdapter({ app: f.resourceApp, origin: f.origin });
        const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
            createdAt: 1, installationId: f.machine.installationId!, publicKey: Buffer.from(f.keyPair.secretKey.slice(32)).toString('base64url'),
            privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
        try {
            const document = JSON.stringify({ services: { nginx: { image: 'nginx:alpine' } } });
            const definition = { kind: 'stored' as const, contentRevision: 1, document,
                composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['nginx'] };
            await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: await f.artifact(
                'deployment-environment.v1', { ...createDeploymentEnvironmentDetailV1().content, definition }) });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
                ...await f.artifact('deployment-target-link.v1', createDeploymentEnvironmentDetailV1().targetLinks[0]!.content),
                machines: { updateMany: { where: { machineId: f.machine.id }, data: { state: 'joining' } } } } });
            const sourceEnvironment = actionId === 'deployments.promote'
                ? await db.deploymentEnvironment.create({ data: { ...f.environment, id: crypto.randomUUID(),
                    runtimeTargetLinkId: null, ...await f.artifact() } }) : f.environment;
            const sourceLink = actionId === 'deployments.promote'
                ? await db.deploymentTargetLink.create({ data: { environmentId: sourceEnvironment.id,
                    createdByAccountId: f.account.id, role: 'runtime', state: 'deployed', sourceKind: 'host',
                    hostTargetId: 'own-server', targetKind: 'ownServer', ...await f.artifact('deployment-target-link.v1') } }) : f.link;
            const sourceReceipt = actionId === 'deployments.rollback' || actionId === 'deployments.promote'
                ? await db.deployment.create({ data: { environmentId: sourceEnvironment.id, targetLinkId: sourceLink.id,
                    operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                    requestedByAccountId: f.account.id, ...await f.artifact('deployment-receipt.v1') } }) : null;
            const preparedInput = actionId === 'deployments.rollback' ? { ...f.deployInput, deploymentId: sourceReceipt!.id }
                : actionId === 'deployments.promote' ? { ...f.deployInput, sourceEnvironmentId: sourceEnvironment.id,
                    sourceDeploymentId: sourceReceipt!.id, artifact: 'image' as const, destinationContent: await f.artifact() }
                : actionId === 'deployments.teardown' ? { ...f.deployInput, reason: 'manual' as const } : f.deployInput;
            const input = actionId === 'deployments.deploy'
                ? { serverId: f.serverId, environmentId: f.environment.id, targetLinkId: f.link.id } : preparedInput;
            const root = await f.withAccountProjection(await f.root(actionId, input));
            const deps = createDaemonDeploymentActionDeps({ credentials: { token: f.presentUserToken, encryption: null },
                serverId: f.serverId, serverHttpBaseUrl: f.origin, machineId: f.machine.id,
                resolveRequesterIdentity: async () => { throw new Error('Signed owner already admitted'); },
                // No native effects are needed to discover this fresh Environment's empty Domain set.
                runtime: { async acquire() { throw new Error('Domain discovery must not acquire native execution'); } } });
            const result = await runWithServerHttpBaseUrl(f.origin, () => deps.prepareHostReviewedChildren({
                actionId, input: preparedInput,
                context: { ...f.context(root), authority: 'present_user', signal: new AbortController().signal } }));
            expect(result, JSON.stringify({ result, requests: f.requests })).toBeNull();
            expect(f.requests).toContainEqual({ method: 'GET', status: 200,
                path: `/v1/deployments/environments/${f.environment.id}/domains?serverId=${encodeURIComponent(f.serverId)}` });

            const otherEnvironment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: f.source.id, createdByAccountId: f.account.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: f.machine.id, buildMachineId: f.machine.id,
                ...await f.artifact('deployment-environment.v1') } });
            for (const [serverId, environmentId] of [[f.serverId, otherEnvironment.id], ['srv_foreign', f.environment.id]]) {
                const path = `/v1/deployments/environments/${environmentId}/domains?serverId=${encodeURIComponent(serverId)}`;
                const response = await f.resourceApp.inject({ method: 'GET', url: path,
                    headers: await f.headers(root, { effectActionId: 'deployments.domains.list', method: 'GET', path }) });
                expect(response.statusCode, response.body).toBe(401);
                expect(response.json()).toMatchObject({ error: 'invalid_token',
                    authorizationRefusal: 'deployment_metadata_environment' });
            }
        } finally { identity.mockRestore(); restoreHttp(); await f.close(); }
    });

    it('admits native deployment Environment reads and refuses a freshly signed foreign Environment', async () => {
        const f = await deploymentFixture();
        const foreign = await deploymentFixture();
        try {
            const root = await f.root('deployments.deploy', f.deployInput);
            const path = (id: string) => `/v1/deployments/environments/${id}?serverId=${f.serverId}`;
            for (const [id, status] of [[f.environment.id, 200], [foreign.environment.id, 401]] as const) {
                // createDaemonDeploymentActionDeps.readEnvironmentMetadata calls storage with this read effect.
                const request = { effectActionId: 'deployments.environments.get', method: 'GET', path: path(id) };
                const response = await f.resourceApp.inject({ method: 'GET', url: request.path, headers: await f.headers(root, request) });
                expect(response.statusCode, response.body).toBe(status);
                expect(response.json()).toMatchObject(status === 200
                    ? { ok: true, environment: { id: f.environment.id } } : { error: 'invalid_token' });
            }
            expect(f.currentnessRequests).toEqual(expect.arrayContaining([
                { method: 'POST', path: bindExternalActionExecutionAuthorizationVerifyHttpPathV1('deployments.deploy'), status: 200 },
            ]));
        } finally { await foreign.close(); await f.close(); }
    });

    it.each(['backup and code', 'code only'] as const)('admits only the exact reviewed recovery of a failed Own Server rollout (%s)', async mode => {
        const holder = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const f = await deploymentFixture({ machineCustodianAccountId: holder.id });
        try {
            const outsider = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
            const outsiderToken = await auth.createToken(outsider.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const root = await f.root('deployments.deploy', f.deployInput);
            const receiptData = { environmentId: f.environment.id, targetLinkId: f.link.id,
                operation: 'deploy', requestedByAccountId: f.account.id };
            const retained = await db.deployment.create({ data: { ...receiptData, state: 'succeeded',
                requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                ...await f.artifact('deployment-receipt.v1') } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: retained.id } });
            const failed = await db.deployment.create({ data: { ...receiptData, state: 'failed',
                predecessorDeploymentId: retained.id, requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                acceptedRequestEnvelopeDigest: root.binding.requestEnvelopeDigest,
                acceptedControllerMachineId: f.machine.id, acceptedControllerInstallationId: f.machine.installationId!,
                ...await f.artifact('deployment-receipt.v1') } });
            const publication = createDeploymentRolloutRecoveryPublicationV1(root.binding, f.environment.id);
            if (!publication) throw new Error('Public mint must bind the deployment candidate');
            const action = 'deployments.rollback';
            const role = DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1;
            const restoreBackupId = mode === 'backup and code' ? crypto.randomUUID() : null;
            const input = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: retained.id,
                ...(restoreBackupId ? { restoreBackupId } : {}), requestKey: `${role}:${failed.id}` };
            const prepared = { ...f.deployInput, ...input, ...await f.artifact('deployment-receipt.v1',
                    createDeploymentReceiptDetailV1().content, { kind: 'deployment-receipt.v1' }, publication.contentArtifactId) };
            const body = { ...prepared, actionOperationId: crypto.randomUUID() };
            const path = `/v1/deployments/environments/${f.environment.id}/rollback`;
            const submit = async (context: ActionExecutorContext, payload: typeof body, selectedPath = path) => {
                const headers = await f.headers(context.externalActionExecutionAuthorization!, {
                    effectActionId: action, method: 'POST', path: selectedPath, body: payload });
                return f.resourceApp.inject({ method: 'POST', url: selectedPath, payload, headers });
            };
            expect((await submit(f.context(root), body)).statusCode).toBe(401);
            const child = createHostReviewedChildPortV1({ actionId: 'deployments.deploy', input: f.deployInput,
                context: f.context(root), reviewAdmitted: true, plan: { children: [{ action, role }] },
                policies: [{ action, role, surface: 'cli' }],
                execute: async (_input, context) => {
                    const reviewedHeaders = await f.headers(context.externalActionExecutionAuthorization!, {
                        effectActionId: action, method: 'POST', path, body });
                    const outsiderAttempt = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                        headers: { ...reviewedHeaders, authorization: `Bearer ${outsiderToken}` } });
                    expect(outsiderAttempt.statusCode).toBe(403);
                    expect(outsiderAttempt.json()).toMatchObject({ error: 'credential_scope_denied' });
                    expect(await db.deployment.findUnique({ where: {
                        environmentId_requestKey: { environmentId: f.environment.id, requestKey: input.requestKey },
                    } })).toBeNull();
                    for (const payload of [{ ...body, restoreBackupId: crypto.randomUUID() },
                        { ...body, requestKey: `${role}:${retained.id}` },
                        { ...body, deploymentId: failed.id }]) {
                        const refused = await submit(context, payload);
                        expect(refused.statusCode, refused.body).toBe(403);
                        expect(refused.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                    }
                    const wrongEnvironment = crypto.randomUUID();
                    expect((await submit(context, { ...body, environmentId: wrongEnvironment },
                        `/v1/deployments/environments/${wrongEnvironment}/rollback`)).statusCode).toBe(401);
                    const response = await submit(context, body);
                    expect(response.statusCode, response.body).toBe(200);
                    const receipt = await db.deployment.findUniqueOrThrow({ where: {
                        environmentId_requestKey: { environmentId: f.environment.id, requestKey: input.requestKey },
                    } });
                    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: action,
                        input: prepared, machineId: f.machine.id, installationId: f.machine.installationId!,
                        deploymentId: receipt.id, selectedDeploymentId: receipt.id, actionOperationId: body.actionOperationId,
                        phase: 'activate' });
                    const method = `${job.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
                    const envelope = { v: 1 as const, requestId: root.binding.requestId, target: root.binding.target,
                        input: f.deployInput };
                    const packet = (selected: typeof job) => {
                        const requestId = crypto.randomUUID();
                        const externalActionExecution = createExternalActionSourceMachineRpcExecution({ context,
                            authorization: root, target: root.binding.target, sourceMachineId: f.machine.id,
                            sourceInstallationId: job.installationId, effectActionId: action, method, requestId,
                            params: selected, deploymentChildRouting: projectDeploymentChildRoutingV1(selected),
                            privateKey: f.keyPair.secretKey });
                        if (!externalActionExecution) throw new Error('Expected the reviewed recovery packet');
                        return { method, requestId, params: selected, originalActionEnvelope: envelope, externalActionExecution };
                    };
                    const source = packet(job);
                    expect(await verifyExternalActionMachineRpcExecution(source.externalActionExecution, source))
                        .toMatchObject({ deploymentChildAdmission: { acceptedReceipt: { id: receipt.id } } });
                    const other = packet({ ...job, deploymentId: retained.id, selectedDeploymentId: retained.id });
                    expect(await verifyExternalActionMachineRpcExecution(other.externalActionExecution, other)).toBeNull();
                    const readPath = `/v1/deployments/environments/${f.environment.id}?serverId=${f.serverId}`;
                    const read = await f.resourceApp.inject({ method: 'GET', url: readPath,
                        headers: createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: action,
                            target: root.binding.target, installationId: job.installationId, method: 'GET', path: readPath,
                            deploymentChildExecution: source, privateKey: f.keyPair.secretKey }) });
                    expect(read.statusCode, read.body).toBe(200);
                    return { ok: true, result: response.json() };
                } });
            expect(await child.invoke({ action, role, input })).toMatchObject({ ok: true });
            expect(await db.deployment.findMany({ where: { environmentId: f.environment.id, operation: 'rollback' },
                select: { rollbackOfDeploymentId: true, restoreBackupId: true, requestedByAccountId: true } }))
                .toEqual([{ rollbackOfDeploymentId: retained.id, restoreBackupId,
                    requestedByAccountId: f.account.id }]);
        } finally { await f.close(); }
    });

    it('resolves rollout-recovery scope once per verified request without repeating the failed-rollout DB lookup', async () => {
        const holder = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const f = await deploymentFixture({ machineCustodianAccountId: holder.id });
        try {
            const countDeploymentSelects = (summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>) =>
                (summary.sqlFingerprints ?? [])
                    .filter(fp => fp.verb === 'SELECT' && fp.table === 'Deployment')
                    .reduce((total, fp) => total + fp.count, 0);
            const maxDeploymentSelectRepeat = (summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>) =>
                (summary.sqlFingerprints ?? [])
                    .filter(fp => fp.verb === 'SELECT' && fp.table === 'Deployment')
                    .reduce((max, fp) => Math.max(max, fp.count), 0);

            const root = await f.root('deployments.deploy', f.deployInput);
            const receiptData = { environmentId: f.environment.id, targetLinkId: f.link.id,
                operation: 'deploy', requestedByAccountId: f.account.id };
            const retained = await db.deployment.create({ data: { ...receiptData, state: 'succeeded',
                requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                ...await f.artifact('deployment-receipt.v1') } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: retained.id } });
            const publication = createDeploymentRolloutRecoveryPublicationV1(root.binding, f.environment.id);
            if (!publication) throw new Error('Public mint must bind the deployment candidate');
            const action = 'deployments.rollback';
            const role = DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1;
            const failedId = crypto.randomUUID();
            const input = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: retained.id,
                restoreBackupId: crypto.randomUUID(), requestKey: `${role}:${failedId}` };
            const receiptContent = createDeploymentReceiptDetailV1().content;
            const artifactBody = {
                id: publication.contentArtifactId,
                kind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
                header: encodePlainArtifactStoredContent(createDeploymentReceiptArtifactHeaderV1('Recovery receipt', receiptContent)),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(receiptContent) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            };
            const prepared = { ...f.deployInput, ...input,
                contentArtifactId: publication.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 };
            const rollbackBody = { ...prepared, actionOperationId: crypto.randomUUID() };
            const rollbackPath = `/v1/deployments/environments/${f.environment.id}/rollback`;

            const child = createHostReviewedChildPortV1({ actionId: 'deployments.deploy', input: f.deployInput,
                context: f.context(root), reviewAdmitted: true, plan: { children: [{ action, role }] },
                policies: [{ action, role, surface: 'cli' }],
                execute: async (_input, context) => {
                    const authCtx = context.externalActionExecutionAuthorization!;
                    // 1. Before any failed rollout exists, recovery fails closed at the canonical write owner (403).
                    const missingHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'POST', path: rollbackPath, body: rollbackBody });
                    const missingAttempt = await f.resourceApp.inject({
                        method: 'POST', url: rollbackPath, payload: rollbackBody, headers: missingHeaders });
                    expect(missingAttempt.statusCode, missingAttempt.body).toBe(403);
                    expect(missingAttempt.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });

                    // Create the failed rollout bound to this root.
                    const failed = await db.deployment.create({ data: { id: failedId, ...receiptData, state: 'failed',
                        predecessorDeploymentId: retained.id, requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                        acceptedRequestEnvelopeDigest: root.binding.requestEnvelopeDigest,
                        acceptedControllerMachineId: f.machine.id, acceptedControllerInstallationId: f.machine.installationId!,
                        ...await f.artifact('deployment-receipt.v1') } });

                    // 2. Artifact candidate creation resolves the failed rollout once at auth (0 repeats in mutation guard).
                    const createArtifactHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'POST', path: '/v1/artifacts', body: artifactBody });
                    const artifactCreate = await captureSqlTelemetry(() => f.resourceApp.inject({
                        method: 'POST', url: '/v1/artifacts', payload: artifactBody, headers: createArtifactHeaders }));
                    expect(artifactCreate.result.statusCode, artifactCreate.result.body).toBe(200);
                    expect(countDeploymentSelects(artifactCreate.summary!)).toBe(4);
                    expect(maxDeploymentSelectRepeat(artifactCreate.summary!)).toBe(1);

                    // 3. Artifact candidate GET resolves the failed rollout once (0 repeats in publication purpose check).
                    const artifactGetPath = `/v1/artifacts/${publication.contentArtifactId}`;
                    const getArtifactHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'GET', path: artifactGetPath });
                    const artifactGet = await captureSqlTelemetry(() => f.resourceApp.inject({
                        method: 'GET', url: artifactGetPath, headers: getArtifactHeaders }));
                    expect(artifactGet.result.statusCode, artifactGet.result.body).toBe(200);
                    expect(countDeploymentSelects(artifactGet.summary!)).toBe(3);
                    expect(maxDeploymentSelectRepeat(artifactGet.summary!)).toBe(1);

                    // 4. Native review secret-launch-admission resolves the failed rollout once (0 repeats in review purpose).
                    const reviewPath = `/v1/deployments/environments/${f.environment.id}/secret-launch-admission`;
                    const reviewBase = {
                        serverId: f.serverId, environmentId: f.environment.id, targetLinkId: f.link.id,
                        machineId: f.machine.id, installationId: f.machine.installationId!,
                        materialization: { kind: 'review' as const, contentArtifactId: publication.contentArtifactId },
                    };
                    const reviewBody = {
                        ...reviewBase,
                        proof: signMachineInstallationProof({
                            payload: {
                                version: 1, accountId: holder.id, machineId: f.machine.id, installationId: f.machine.installationId!,
                                deploymentSecretLaunch: {
                                    requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(reviewBase),
                                },
                            },
                            privateKey: f.keyPair.secretKey,
                        }),
                    };
                    const reviewHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'POST', path: reviewPath, body: reviewBody });
                    const reviewHeader = (name: string) => String(
                        Object.entries(reviewHeaders).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? '');
                    const reviewReq = await captureSqlTelemetry(() => verifyExternalActionDomainExecutionRequest({
                        authorizationToken: reviewHeader(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER),
                        effectActionId: action,
                        encodedTarget: reviewHeader(EXTERNAL_ACTION_RESOLVED_TARGET_HEADER),
                        method: 'POST',
                        path: reviewPath,
                        body: reviewBody,
                        reviewedChild: decodeReviewedActionChildHttpProofV1(reviewHeader(EXTERNAL_ACTION_REVIEWED_CHILD_HEADER)) ?? undefined,
                        machineSignature: reviewHeader(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER),
                    }));
                    expect(reviewReq.result).toMatchObject({
                        rolloutRecoveryScope: { environmentId: f.environment.id, contentArtifactId: publication.contentArtifactId },
                    });
                    expect(countDeploymentSelects(reviewReq.summary!)).toBe(2);
                    expect(maxDeploymentSelectRepeat(reviewReq.summary!)).toBe(1);

                    // 5. Rollback receipt creation resolves the failed rollout once at auth (0 repeats in createDeploymentInTx).
                    const rollbackHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'POST', path: rollbackPath, body: rollbackBody });
                    const rollbackCreate = await captureSqlTelemetry(() => f.resourceApp.inject({
                        method: 'POST', url: rollbackPath, payload: rollbackBody, headers: rollbackHeaders }));
                    expect(rollbackCreate.result.statusCode, rollbackCreate.result.body).toBe(200);
                    expect(countDeploymentSelects(rollbackCreate.summary!)).toBe(4);
                    expect(maxDeploymentSelectRepeat(rollbackCreate.summary!)).toBe(1);

                    // 6. Deployment child HTTP read reuses the admitted child's recovery scope (1 lookup total, not 2).
                    const receipt = await db.deployment.findUniqueOrThrow({ where: {
                        environmentId_requestKey: { environmentId: f.environment.id, requestKey: input.requestKey },
                    } });
                    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: action,
                        input: prepared, machineId: f.machine.id, installationId: f.machine.installationId!,
                        deploymentId: receipt.id, selectedDeploymentId: receipt.id, actionOperationId: rollbackBody.actionOperationId,
                        phase: 'activate' });
                    const method = `${job.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
                    const requestId = crypto.randomUUID();
                    const externalActionExecution = createExternalActionSourceMachineRpcExecution({ context,
                        authorization: root, target: root.binding.target, sourceMachineId: f.machine.id,
                        sourceInstallationId: job.installationId, effectActionId: action, method, requestId,
                        params: job, deploymentChildRouting: projectDeploymentChildRoutingV1(job),
                        privateKey: f.keyPair.secretKey });
                    if (!externalActionExecution) throw new Error('Expected the reviewed recovery packet');
                    const source = { method, requestId, params: job,
                        originalActionEnvelope: { v: 1 as const, requestId: root.binding.requestId,
                            target: root.binding.target, input: f.deployInput },
                        externalActionExecution };
                    const readPath = `/v1/deployments/environments/${f.environment.id}?serverId=${f.serverId}`;
                    const childRead = await captureSqlTelemetry(() => f.resourceApp.inject({
                        method: 'GET', url: readPath,
                        headers: createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: action,
                            target: root.binding.target, installationId: job.installationId, method: 'GET', path: readPath,
                            deploymentChildExecution: source, privateKey: f.keyPair.secretKey }) }));
                    expect(childRead.result.statusCode, childRead.result.body).toBe(200);
                    expect(countDeploymentSelects(childRead.summary!)).toBe(2);
                    expect(maxDeploymentSelectRepeat(childRead.summary!)).toBe(1);

                    return { ok: true, result: rollbackCreate.result.json() };
                } });
            expect(await child.invoke({ action, role, input })).toMatchObject({ ok: true });
        } finally { await f.close(); }
    });

    it.each(['code only', 'backup and code'] as const)(
        'admits account encryption currentness and owner seal reads for rollout.recovery candidate creation while refusing unrelated artifact reads (%s)',
        async mode => {
            const holder = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
            const f = await deploymentFixture({ machineCustodianAccountId: holder.id });
            try {
                const root = await f.root('deployments.deploy', f.deployInput);
                const receiptData = { environmentId: f.environment.id, targetLinkId: f.link.id,
                    operation: 'deploy', requestedByAccountId: f.account.id };
                const retained = await db.deployment.create({ data: { ...receiptData, state: 'succeeded',
                    requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                    ...await f.artifact('deployment-receipt.v1') } });
                await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: retained.id } });
                const failed = await db.deployment.create({ data: { ...receiptData, state: 'failed',
                    predecessorDeploymentId: retained.id, requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                    acceptedRequestEnvelopeDigest: root.binding.requestEnvelopeDigest,
                    acceptedControllerMachineId: f.machine.id, acceptedControllerInstallationId: f.machine.installationId!,
                    ...await f.artifact('deployment-receipt.v1') } });
                const unrelated = await f.artifact('deployment-receipt.v1');
                const action = 'deployments.rollback';
                const role = DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1;
                const input = {
                    serverId: f.serverId, environmentId: f.environment.id, deploymentId: retained.id,
                    ...(mode === 'backup and code' ? { restoreBackupId: crypto.randomUUID() } : {}),
                    requestKey: `${role}:${failed.id}`,
                };
                const child = createHostReviewedChildPortV1({
                    actionId: 'deployments.deploy', input: f.deployInput,
                    context: f.context(root), reviewAdmitted: true, plan: { children: [{ action, role }] },
                    policies: [{ action, role, surface: 'cli' }],
                    execute: async (_input, context) => {
                        const authCtx = context.externalActionExecutionAuthorization!;
                        for (const path of [ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1]) {
                            const headers = await f.headers(authCtx, { effectActionId: action, method: 'GET', path });
                            const res = await f.resourceApp.inject({ method: 'GET', url: path, headers });
                            expect(res.statusCode, `${path}: ${res.body}`).toBe(200);
                        }
                        const unrelatedPath = `/v1/artifacts/${unrelated.contentArtifactId}`;
                        const unrelatedHeaders = await f.headers(authCtx, { effectActionId: action, method: 'GET', path: unrelatedPath });
                        const unrelatedRes = await f.resourceApp.inject({ method: 'GET', url: unrelatedPath, headers: unrelatedHeaders });
                        expect(unrelatedRes.statusCode, unrelatedRes.body).toBe(401);
                        const batchBody = { artifactIds: [unrelated.contentArtifactId] };
                        const batchHeaders = await f.headers(authCtx, { effectActionId: action, method: 'POST', path: '/v1/artifacts/read', body: batchBody });
                        const batchRes = await f.resourceApp.inject({ method: 'POST', url: '/v1/artifacts/read', payload: batchBody, headers: batchHeaders });
                        expect(batchRes.statusCode, batchRes.body).toBe(401);
                        return { ok: true, result: null };
                    },
                });
                expect(await child.invoke({ action, role, input })).toMatchObject({ ok: true });
            } finally { await f.close(); }
        },
    );

    it('refuses rollout-recovery writes when the failed rollout settles between ingress authentication and the write transaction', async () => {
        const holder = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        let onAfterAuth: ((request: Readonly<{ method: string; url: string }>) => Promise<void>) | null = null;
        const f = await deploymentFixture({
            machineCustodianAccountId: holder.id,
            afterAuth: async request => { await onAfterAuth?.(request); },
        });
        try {
            const root = await f.root('deployments.deploy', f.deployInput);
            const receiptData = { environmentId: f.environment.id, targetLinkId: f.link.id,
                operation: 'deploy', requestedByAccountId: f.account.id };
            const retained = await db.deployment.create({ data: { ...receiptData, state: 'succeeded',
                requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                ...await f.artifact('deployment-receipt.v1') } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: retained.id } });
            const publication = createDeploymentRolloutRecoveryPublicationV1(root.binding, f.environment.id);
            if (!publication) throw new Error('Public mint must bind the deployment candidate');
            const action = 'deployments.rollback';
            const role = DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1;
            const failedId = crypto.randomUUID();
            const failed = await db.deployment.create({ data: { id: failedId, ...receiptData, state: 'failed',
                predecessorDeploymentId: retained.id, requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                acceptedRequestEnvelopeDigest: root.binding.requestEnvelopeDigest,
                acceptedControllerMachineId: f.machine.id, acceptedControllerInstallationId: f.machine.installationId!,
                ...await f.artifact('deployment-receipt.v1') } });
            const input = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: retained.id,
                restoreBackupId: crypto.randomUUID(), requestKey: `${role}:${failed.id}` };
            const receiptContent = createDeploymentReceiptDetailV1().content;
            const artifactBody = {
                id: publication.contentArtifactId,
                kind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
                header: encodePlainArtifactStoredContent(createDeploymentReceiptArtifactHeaderV1('Recovery receipt', receiptContent)),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(receiptContent) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            };
            const prepared = { ...f.deployInput, ...input,
                contentArtifactId: publication.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 };
            const rollbackBody = { ...prepared, actionOperationId: crypto.randomUUID() };
            const rollbackPath = `/v1/deployments/environments/${f.environment.id}/rollback`;

            const child = createHostReviewedChildPortV1({ actionId: 'deployments.deploy', input: f.deployInput,
                context: f.context(root), reviewAdmitted: true, plan: { children: [{ action, role }] },
                policies: [{ action, role, surface: 'cli' }],
                execute: async (_input, context) => {
                    const authCtx = context.externalActionExecutionAuthorization!;
                    // 1. Candidate artifact write: failed rollout settles after ingress auth, before admitInTx.
                    onAfterAuth = async req => {
                        if (req.method === 'POST' && req.url === '/v1/artifacts') {
                            await db.deployment.update({ where: { id: failed.id }, data: { state: 'succeeded' } });
                        }
                    };
                    const artifactHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'POST', path: '/v1/artifacts', body: artifactBody });
                    const artifactAttempt = await f.resourceApp.inject({
                        method: 'POST', url: '/v1/artifacts', payload: artifactBody, headers: artifactHeaders });
                    expect(artifactAttempt.statusCode, artifactAttempt.body).toBe(403);
                    expect(await db.artifact.findUnique({ where: { id: publication.contentArtifactId } })).toBeNull();

                    // Restore failed state, create candidate artifact cleanly, then test rollback receipt write TOCTOU.
                    onAfterAuth = null;
                    await db.deployment.update({ where: { id: failed.id }, data: { state: 'failed' } });
                    const createdArtifact = await f.resourceApp.inject({
                        method: 'POST', url: '/v1/artifacts', payload: artifactBody, headers: artifactHeaders });
                    expect(createdArtifact.statusCode, createdArtifact.body).toBe(200);

                    // 2. Rollback receipt write: failed rollout settles after ingress auth, before createDeploymentInTx.
                    onAfterAuth = async req => {
                        if (req.method === 'POST' && req.url === rollbackPath) {
                            await db.deployment.update({ where: { id: failed.id }, data: { state: 'succeeded' } });
                        }
                    };
                    const rollbackHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'POST', path: rollbackPath, body: rollbackBody });
                    const rollbackAttempt = await f.resourceApp.inject({
                        method: 'POST', url: rollbackPath, payload: rollbackBody, headers: rollbackHeaders });
                    expect(rollbackAttempt.statusCode, rollbackAttempt.body).toBe(403);
                    expect(rollbackAttempt.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                    expect(await db.deployment.findUnique({ where: {
                        environmentId_requestKey: { environmentId: f.environment.id, requestKey: input.requestKey },
                    } })).toBeNull();

                    return { ok: true, result: { refused: true } };
                } });
            expect(await child.invoke({ action, role, input })).toMatchObject({ ok: true });
        } finally { await f.close(); }
    });

    it('admits a rollout-recovery member child artifact read and stage transition while rejecting altered-claim and cross-person requests', async () => {
        const holder = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const outsiderToken = await auth.createToken(outsider.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const f = await deploymentFixture({ machineCustodianAccountId: holder.id });
        try {
            const root = await f.root('deployments.deploy', f.deployInput);
            const receiptData = { environmentId: f.environment.id, targetLinkId: f.link.id,
                operation: 'deploy', requestedByAccountId: f.account.id };
            const retainedArtifact = await f.artifact('deployment-receipt.v1');
            const retained = await db.deployment.create({ data: { ...receiptData, state: 'succeeded',
                requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                ...retainedArtifact } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: retained.id } });
            const failed = await db.deployment.create({ data: { ...receiptData, state: 'failed',
                predecessorDeploymentId: retained.id, requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                acceptedRequestEnvelopeDigest: root.binding.requestEnvelopeDigest,
                acceptedControllerMachineId: f.machine.id, acceptedControllerInstallationId: f.machine.installationId!,
                ...await f.artifact('deployment-receipt.v1') } });
            const unrelatedArtifact = await f.artifact('other');
            const publication = createDeploymentRolloutRecoveryPublicationV1(root.binding, f.environment.id);
            if (!publication) throw new Error('Public mint must bind the deployment candidate');
            const action = 'deployments.rollback';
            const role = DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1;
            const input = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: retained.id,
                requestKey: `${role}:${failed.id}` };
            const prepared = { ...f.deployInput, ...input, ...await f.artifact('deployment-receipt.v1',
                createDeploymentReceiptDetailV1().content, { kind: 'deployment-receipt.v1' }, publication.contentArtifactId) };
            const rollbackBody = { ...prepared, actionOperationId: crypto.randomUUID() };
            const rollbackPath = `/v1/deployments/environments/${f.environment.id}/rollback`;

            const child = createHostReviewedChildPortV1({ actionId: 'deployments.deploy', input: f.deployInput,
                context: f.context(root), reviewAdmitted: true, plan: { children: [{ action, role }] },
                policies: [{ action, role, surface: 'cli' }],
                execute: async (_input, context) => {
                    const authCtx = context.externalActionExecutionAuthorization!;
                    const rollbackHeaders = await f.headers(authCtx, {
                        effectActionId: action, method: 'POST', path: rollbackPath, body: rollbackBody });
                    const rollbackCreate = await f.resourceApp.inject({
                        method: 'POST', url: rollbackPath, payload: rollbackBody, headers: rollbackHeaders });
                    expect(rollbackCreate.statusCode, rollbackCreate.body).toBe(200);
                    const receipt = await db.deployment.findUniqueOrThrow({ where: {
                        environmentId_requestKey: { environmentId: f.environment.id, requestKey: input.requestKey },
                    } });
                    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: action,
                        input: prepared, machineId: f.machine.id, installationId: f.machine.installationId!,
                        deploymentId: receipt.id, selectedDeploymentId: receipt.id, actionOperationId: rollbackBody.actionOperationId,
                        phase: 'activate' });
                    const method = `${job.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
                    const requestId = crypto.randomUUID();
                    const externalActionExecution = createExternalActionSourceMachineRpcExecution({ context,
                        authorization: root, target: root.binding.target, sourceMachineId: f.machine.id,
                        sourceInstallationId: job.installationId, effectActionId: action, method, requestId,
                        params: job, deploymentChildRouting: projectDeploymentChildRoutingV1(job),
                        privateKey: f.keyPair.secretKey });
                    if (!externalActionExecution) throw new Error('Expected the reviewed recovery packet');
                    const source = { method, requestId, params: job,
                        originalActionEnvelope: { v: 1 as const, requestId: root.binding.requestId,
                            target: root.binding.target, input: f.deployInput },
                        externalActionExecution };

                    const memberHeaders = (httpMethod: 'GET' | 'POST', path: string, body?: unknown) =>
                        createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: action,
                            target: root.binding.target, installationId: job.installationId, method: httpMethod, path,
                            ...(body !== undefined ? { body } : {}),
                            deploymentChildExecution: source, privateKey: f.keyPair.secretKey });

                    // 1. Positive: admitted rollback member child reads its own receipt artifact and predecessor receipt artifact.
                    const receiptArtifactPath = `/v1/artifacts/${publication.contentArtifactId}`;
                    const receiptArtifactRead = await f.resourceApp.inject({
                        method: 'GET', url: receiptArtifactPath, headers: memberHeaders('GET', receiptArtifactPath) });
                    expect(receiptArtifactRead.statusCode, receiptArtifactRead.body).toBe(200);
                    const predecessorArtifactPath = `/v1/artifacts/${retainedArtifact.contentArtifactId}`;
                    const predecessorArtifactRead = await f.resourceApp.inject({
                        method: 'GET', url: predecessorArtifactPath, headers: memberHeaders('GET', predecessorArtifactPath) });
                    expect(predecessorArtifactRead.statusCode, predecessorArtifactRead.body).toBe(200);

                    // 2. Positive: admitted rollback member child publishes an in-scope stage transition.
                    const transitionPath = `/v1/deployments/environments/${f.environment.id}/deployments/${receipt.id}/transitions`;
                    const stagePayload = {
                        serverId: f.serverId, environmentId: f.environment.id, deploymentId: receipt.id,
                        expectedRevision: receipt.revision, actionOperationId: rollbackBody.actionOperationId,
                        machineId: f.machine.id, installationId: f.machine.installationId!,
                        kind: 'stage' as const, state: 'running' as const,
                        contentArtifactId: publication.contentArtifactId,
                        contentHeaderVersion: 1, contentBodyVersion: 1,
                    };
                    const stageProof = signMachineInstallationProof({
                        payload: {
                            version: 1, accountId: f.account.id, machineId: stagePayload.machineId, installationId: stagePayload.installationId,
                            deploymentTransition: {
                                serverId: stagePayload.serverId, environmentId: stagePayload.environmentId,
                                deploymentId: stagePayload.deploymentId, actionOperationId: stagePayload.actionOperationId,
                                expectedRevision: stagePayload.expectedRevision,
                                requestBodyDigest: computeDeploymentTransitionRequestDigestV1(stagePayload),
                            },
                        },
                        privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url'),
                    });
                    const transitionBody = DeploymentTransitionInputV1Schema.parse({ ...stagePayload, proof: stageProof });
                    const transitionResult = await f.resourceApp.inject({
                        method: 'POST', url: transitionPath, payload: transitionBody,
                        headers: memberHeaders('POST', transitionPath, transitionBody) });
                    expect(transitionResult.statusCode, transitionResult.body).toBe(200);

                    // 3. Altered-claim rejection: unrelated artifact read and non-prepare candidate artifact mutation both fail closed (401).
                    const unrelatedPath = `/v1/artifacts/${unrelatedArtifact.contentArtifactId}`;
                    const unrelatedRead = await f.resourceApp.inject({
                        method: 'GET', url: unrelatedPath, headers: memberHeaders('GET', unrelatedPath) });
                    expect(unrelatedRead.statusCode, unrelatedRead.body).toBe(401);
                    const memberArtifactPayload = {
                        id: crypto.randomUUID(),
                        kind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
                        header: encodePlainArtifactStoredContent(createDeploymentReceiptArtifactHeaderV1('Forged', createDeploymentReceiptDetailV1().content)),
                        body: encodePlainArtifactStoredContent({ body: JSON.stringify(createDeploymentReceiptDetailV1().content) }),
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    };
                    const memberArtifactPost = await f.resourceApp.inject({
                        method: 'POST', url: '/v1/artifacts', payload: memberArtifactPayload,
                        headers: memberHeaders('POST', '/v1/artifacts', memberArtifactPayload) });
                    expect(memberArtifactPost.statusCode, memberArtifactPost.body).toBe(401);
                    expect(memberArtifactPost.json()).toMatchObject({ authorizationRefusal: 'deployment_publication_child_kind' });

                    // 4. Cross-person rejection: outsider bearer replaying the member child headers is refused (403 credential_scope_denied).
                    const outsiderArtifactRead = await f.resourceApp.inject({
                        method: 'GET', url: receiptArtifactPath,
                        headers: { ...memberHeaders('GET', receiptArtifactPath), authorization: `Bearer ${outsiderToken}` } });
                    expect(outsiderArtifactRead.statusCode, outsiderArtifactRead.body).toBe(403);
                    expect(outsiderArtifactRead.json()).toMatchObject({ error: 'credential_scope_denied' });
                    const outsiderTransition = await f.resourceApp.inject({
                        method: 'POST', url: transitionPath, payload: transitionBody,
                        headers: { ...memberHeaders('POST', transitionPath, transitionBody), authorization: `Bearer ${outsiderToken}` } });
                    expect(outsiderTransition.statusCode, outsiderTransition.body).toBe(403);
                    expect(outsiderTransition.json()).toMatchObject({ error: 'credential_scope_denied' });

                    return { ok: true, result: rollbackCreate.json() };
                } });
            expect(await child.invoke({ action, role, input })).toMatchObject({ ok: true });
        } finally { await f.close(); }
    });

    it('forwards a real accepted member packet through RPC and Environment HTTP and constrains fresh observers', async () => {
        const f = await deploymentFixture();
        try {
            const root = await f.root('deployments.deploy', f.deployInput);
            const path = `/v1/deployments/environments/${f.environment.id}/deploy`;
            const actionOperationId = crypto.randomUUID();
            const body = { ...f.deployInput, actionOperationId };
            const admitted = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                headers: await f.headers(root, { effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
            expect(admitted.statusCode, admitted.body).toBe(200);
            const receipt = await db.deployment.findFirstOrThrow({ where: { environmentId: f.environment.id } });
            const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: 'deployments.deploy',
                input: f.deployInput, machineId: f.machine.id, installationId: f.machine.installationId!,
                deploymentId: receipt.id, selectedDeploymentId: receipt.id, actionOperationId, phase: 'activate' });
            const packet = (selected = job) => {
                const method = `${selected.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
                const requestId = crypto.randomUUID();
                const execution = createExternalActionSourceMachineRpcExecution({ authorization: root,
                    target: root.binding.target, sourceMachineId: f.machine.id, sourceInstallationId: f.machine.installationId!,
                    effectActionId: 'deployments.deploy', method, requestId, params: selected,
                    deploymentChildRouting: projectDeploymentChildRoutingV1(selected), privateKey: f.keyPair.secretKey });
                if (!execution) throw new Error('Expected the actual deployment source packet');
                return { method, requestId, params: selected, externalActionExecution: execution,
                    originalActionEnvelope: { v: 1 as const, requestId: root.binding.requestId,
                        target: root.binding.target, input: f.deployInput } };
            };
            const source = packet();
            const envelope = { v: 1 as const, requestId: root.binding.requestId, target: root.binding.target, input: f.deployInput };
            expect(await verifyExternalActionMachineRpcExecution(source.externalActionExecution,
                { ...source, originalActionEnvelope: envelope })).toMatchObject({ deploymentChildAdmission: { routing: { kind: 'member' } } });
            const refused = packet(DeploymentChildRpcV1Schema.parse({ ...job, deploymentId: crypto.randomUUID() }));
            expect(await verifyExternalActionMachineRpcExecution(refused.externalActionExecution,
                { ...refused, originalActionEnvelope: envelope })).toBeNull();
            for (const [id, status] of [[f.environment.id, 200], [crypto.randomUUID(), 401]] as const) {
                const readPath = `/v1/deployments/environments/${id}?serverId=${f.serverId}`;
                const response = await f.resourceApp.inject({ method: 'GET', url: readPath,
                    headers: createExternalActionAuthorizedRequestHeaders({ authorization: root,
                        effectActionId: 'deployments.deploy', target: root.binding.target,
                        installationId: f.machine.installationId!, method: 'GET', path: readPath,
                        deploymentChildExecution: source, privateKey: f.keyPair.secretKey }) });
                expect(response.statusCode, response.body).toBe(status);
            }
            const observer = await f.root('deployments.receipts.observe', { serverId: f.serverId,
                environmentId: f.environment.id, deploymentId: receipt.id });
            for (const [id, status] of [[f.environment.id, 200], [crypto.randomUUID(), 401]] as const) {
                const read = { effectActionId: 'deployments.environments.get', method: 'GET',
                    path: `/v1/deployments/environments/${id}?serverId=${f.serverId}` };
                const response = await f.resourceApp.inject({ method: 'GET', url: read.path, headers: await f.headers(observer, read) });
                expect(response.statusCode, response.body).toBe(status);
            }
            const sibling = '/v1/artifacts';
            expect((await f.resourceApp.inject({ method: 'GET', url: sibling, headers: await f.headers(observer, {
                effectActionId: 'deployments.environments.get', method: 'GET', path: sibling }) })).statusCode).toBe(401);
        } finally { await f.close(); }
    });

    it('refuses at mint every Environment root of a Machine Manage grantee without Environment permission, with no effect', async () => {
        const f = await deploymentFixture();
        try {
            const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
            await makeShareEligibleForTest(f.account.id, grantee.id);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: f.account.id, machineId: f.machine.id,
                principal: { kind: 'account', accountId: grantee.id }, level: 'admin' }));
            expect(await resolveMachineAdmission({ actorAccountId: grantee.id, machineId: f.machine.id, actionId: 'deployments.domains.add' }))
                .toMatchObject({ kind: 'admitted', role: 'manage' });
            const token = await auth.createToken(grantee.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const receipt = await db.deployment.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
                operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
                requestedByAccountId: f.account.id, ...await f.artifact('deployment-receipt.v1') } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: receipt.id } });
            const domain = await db.deploymentDomain.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
                createdByAccountId: f.account.id, state: 'pending', ...await f.artifact('deployment-domain.v1',
                    { hostname: 'owned.example.test', target: { kind: 'provider' } }) } });
            const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
            const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } });
            const place = { serverId: f.serverId, environmentId: environment.id };
            const existingDomain = { ...place, domainId: domain.id, expectedRevision: environment.revision,
                expectedDomainRevision: domain.revision };
            const dns = (localId: string) => ({ action: { pluginId: 'happier.dns.route53', localId },
                credentialRef: { service: { pluginId: 'happier.dns.route53', localId: 'aws' }, accountId: 'selected' }, zoneId: 'selected', ttl: 300 });
            const roots = (): ReadonlyArray<readonly [ActionId, unknown]> => [
                ['deployments.teardown', { ...f.deployInput, expectedRevision: environment.revision,
                    expectedTargetLinkRevision: link.revision, requestKey: crypto.randomUUID(), reason: 'manual' }],
                ['deployments.backups.restore', { ...place, deploymentId: receipt.id, targetLinkId: link.id, machineId: f.machine.id,
                    installationId: f.machine.installationId!, mode: 'prepare', expectedRevision: environment.revision,
                    source: { kind: 'repository', snapshotId: 'pre-migration' } }],
                ['deployments.targets.link', { ...place, expectedRevision: environment.revision, requestKey: crypto.randomUUID(),
                    role: 'runtime', targetId: 'own-server', machines: [{ machineId: f.machine.id, installationId: f.machine.installationId! }],
                    contentArtifactId: domain.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 }],
                ['deployments.domains.add', { ...place, domainId: crypto.randomUUID(), expectedRevision: environment.revision,
                    targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: crypto.randomUUID(),
                    contentArtifactId: domain.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 }],
                ['deployments.domains.remove', { ...existingDomain, requestKey: crypto.randomUUID() }],
                ['deployments.domains.verify', { ...existingDomain, requestKey: crypto.randomUUID() }],
                ['deployments.domains.verify', { ...place, mode: 'preview', targetLinkId: link.id, expectedRevision: environment.revision,
                    expectedTargetLinkRevision: link.revision, requestKey: crypto.randomUUID(),
                    content: { hostname: 'draft.example.test', target: { service: 'web', containerPort: 8080 } } }],
                ['deployments.domains.dns.create', { ...existingDomain, requestKey: crypto.randomUUID(), dns: dns('records-create') }],
                ['deployments.domains.dns.verify', { ...existingDomain, requestKey: crypto.randomUUID(), dns: dns('records-verify') }],
                ['deployments.receipts.observe', { ...place, deploymentId: receipt.id }],
                ['deployments.observation.get', { ...place, targetLinkId: link.id }],
            ];
            const state = async () => ({
                environment: await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id }, select: { revision: true, deletedAt: true } }),
                receipts: await db.deployment.count({ where: { environmentId: environment.id } }),
                links: await db.deploymentTargetLink.count({ where: { environmentId: environment.id } }),
                domains: await db.deploymentDomain.findMany({ where: { environmentId: environment.id }, select: { id: true, revision: true, state: true } }),
            });
            const before = await state();
            const mint = (bearer: string, actionId: ActionId, input: unknown) => f.app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId), headers: { authorization: `Bearer ${bearer}` },
                payload: { v: 1, machineId: f.machine.id, envelope: ExternalActionRequestEnvelopeV1Schema.parse({ v: 1,
                    requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: f.machine.id }, input }) } });
            for (const [actionId, input] of roots()) {
                const refused = await mint(token, actionId, input);
                expect(refused.statusCode, `${actionId} grantee: ${refused.body.slice(0, 300)}`).not.toBe(200);
                // The Environment's owner holds the permission; the same root is admitted for them.
                const admitted = await mint(f.presentUserToken, actionId, input);
                expect(admitted.statusCode, `${actionId} owner: ${admitted.body.slice(0, 300)}`).toBe(200);
            }
            expect(await state()).toEqual(before);
            expect(f.dispatches).toEqual([]);
        } finally { await f.close(); }
    });

    it.each(['plain', 'e2ee'] as const)('projects a confirmed plain owner for a Full deployment read on a shared computer (%s requester)', async accountMode => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const f = await deploymentFixture({ machineCustodianAccountId: owner.id });
        try {
            await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: accountMode } });
            const actionId = 'deployments.health.current';
            const machineId = f.machine.id;
            const envelope = sealExternalActionRequestV2({
                binding: { serverIdentityId: f.serverId, accountId: f.account.id, actionId, requestId: crypto.randomUUID(),
                    authentication: { kind: 'account', tokenEpoch: f.account.tokenEpoch }, target: { kind: 'machine', machineId } },
                input: { serverId: f.serverId, environmentId: f.environment.id, targetLinkId: f.link.id, machineId },
                material: { type: 'dataKey', machineKey: nacl.randomBytes(32) }, writePolicy: 'invocation',
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes,
            });
            const minted = await f.resourceApp.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: { v: 1, machineId, envelope } });
            expect(minted.statusCode, minted.statusCode === 200 ? undefined : minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            expect(authorization.binding).toMatchObject({ accountId: f.account.id, custodianAccountId: owner.id, accountEncryptionMode: accountMode });
            expect(authorization.binding.restrictedTarget).toBeUndefined();
            expect(authorization.installationRecipient?.accessClass).toBe('full');
            expect(authorization.installationRecipient?.accessClass).toBe('full');
        } finally {
            await f.close();
        }
    });

    it('spends native Restart, receipt-read and Backup Restore roots on their exact signed purposes', async () => {
        const f = await deploymentFixture();
        try {
            const deploy = await f.root('deployments.deploy', f.deployInput);
            const body = { ...f.deployInput, actionOperationId: crypto.randomUUID() };
            const path = `/v1/deployments/environments/${f.environment.id}/deploy`;
            const admitted = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                headers: await f.headers(deploy, { effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
            expect(admitted.statusCode, admitted.body).toBe(200);
            const receipt = await db.deployment.findFirstOrThrow({ where: { environmentId: f.environment.id } });
            // Native settlement publishes the active generation; root issuance,
            // packet production and every HTTP verifier below remain real.
            await db.deployment.update({ where: { id: receipt.id }, data: { state: 'succeeded' } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: receipt.id } });
            const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
            const placement = { serverId: f.serverId, environmentId: environment.id, deploymentId: receipt.id,
                targetLinkId: f.link.id, machineId: f.machine.id, installationId: f.machine.installationId! };
            const restartInput = { ...placement, service: { kind: 'deployment', machineId: f.machine.id,
                environmentId: environment.id, environmentInstanceId: 'instance', composeService: 'web', serviceId: 'instance/web' },
                expectedGeneration: 'generation' };
            const restart = await f.root('deployments.restart', restartInput);
            for (const [readPath, status] of [[`/v1/machines/${f.machine.id}`, 200],
                [`/v1/machines/${crypto.randomUUID()}`, 401], [`/v1/artifacts/${receipt.contentArtifactId}`, 401]] as const) {
                const response = await f.resourceApp.inject({ method: 'GET', url: readPath,
                    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                        ...await f.headers(restart, { effectActionId: 'deployments.restart', method: 'GET', path: readPath }) } });
                expect(response.statusCode, response.body).toBe(status);
            }
            const logs = await f.root('deployments.logs.read', { ...placement, kind: 'build' });
            const receiptSpec = getActionSpec('deployments.receipts.get');
            if (!receiptSpec.serverTransport) throw new Error('Receipt read has no canonical HTTP transport');
            for (const [id, status] of [[receipt.id, 200], [crypto.randomUUID(), 401]] as const) {
                const request = bindHomeDomainHttpRequestV1({ transport: receiptSpec.serverTransport,
                    inputSchema: receiptSpec.inputSchema, input: { serverId: f.serverId, environmentId: environment.id, deploymentId: id } });
                const response = await f.resourceApp.inject({ method: 'GET', url: request.path,
                    headers: await f.headers(logs, { effectActionId: 'deployments.receipts.get', ...request }) });
                expect(response.statusCode, response.body).toBe(status);
            }
            const restore = await f.withAccountProjection(await f.root('deployments.backups.restore', {
                ...placement, mode: 'prepare', expectedRevision: environment.revision,
                source: { kind: 'repository', snapshotId: 'pre-migration' } }));
            const restoreHttp = installAxiosFastifyAdapter({ app: f.resourceApp, origin: f.origin });
            const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
                createdAt: 1, installationId: f.machine.installationId!, publicKey: Buffer.from(f.keyPair.secretKey.slice(32)).toString('base64url'),
                privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
            try {
                const read = (deploymentId = receipt.id) => readEnvironmentSecretLaunchAdmissionForHost({
                    credentials: { token: f.presentUserToken, encryption: null }, serverId: f.serverId,
                    serverHttpBaseUrl: f.origin, machineId: f.machine.id, installationId: f.machine.installationId!,
                    environmentId: environment.id, targetLinkId: f.link.id, context: f.context(restore),
                    actionOperationId: receipt.actionOperationId, signal: new AbortController().signal,
                    materialization: { kind: 'deployment', deploymentId } });
                const secrets = await read();
                expect(secrets.grants).toEqual([]);
                secrets.release?.();
                await expect(read(crypto.randomUUID())).rejects.toMatchObject({ code: 'action_forbidden' });
            } finally { identity.mockRestore(); restoreHttp(); }
        } finally { await f.close(); }
    });

    it('opens the signed promotion destination candidate during real parentless review', async () => {
        const f = await deploymentFixture();
        try {
            const sourceEnvironment = await db.deploymentEnvironment.create({ data: { ...f.environment,
                id: crypto.randomUUID(), runtimeTargetLinkId: null, ...await f.artifact() } });
            const sourceLink = await db.deploymentTargetLink.create({ data: { environmentId: sourceEnvironment.id,
                createdByAccountId: f.account.id, role: 'runtime', state: 'deployed', sourceKind: 'host',
                hostTargetId: 'own-server', targetKind: 'ownServer', ...await f.artifact('deployment-target-link.v1') } });
            const sourceReceipt = await db.deployment.create({ data: { environmentId: sourceEnvironment.id,
                targetLinkId: sourceLink.id, operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(),
                actionOperationId: crypto.randomUUID(), requestedByAccountId: f.account.id,
                ...await f.artifact('deployment-receipt.v1') } });
            const rootInput = { ...f.deployInput, sourceEnvironmentId: sourceEnvironment.id, sourceDeploymentId: sourceReceipt.id,
                artifact: 'image' as const, destinationContent: await f.artifact() };
            const root = await f.root('deployments.promote', rootInput);
            const publication = root.binding.deploymentCandidatePublication;
            if (!publication) throw new Error('Public promotion mint must admit its candidate publication');
            const input = { ...rootInput, destinationContent: await f.artifact('deployment-environment.v1', undefined, undefined,
                publication.environmentContentArtifactId) };
            const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'review', actionId: 'deployments.promote', input,
                machineId: f.machine.id, installationId: f.machine.installationId! });
            const method = `${f.machine.id}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
            const requestId = crypto.randomUUID();
            const execution = createExternalActionSourceMachineRpcExecution({ authorization: root, target: root.binding.target,
                sourceMachineId: f.machine.id, sourceInstallationId: f.machine.installationId!, effectActionId: 'deployments.promote',
                method, requestId, params: job, deploymentChildRouting: projectDeploymentChildRoutingV1(job), privateKey: f.keyPair.secretKey });
            if (!execution) throw new Error('Expected the production promotion child packet');
            const packet = { method, requestId, params: job, externalActionExecution: execution,
                originalActionEnvelope: { v: 1 as const, requestId: root.binding.requestId, target: root.binding.target, input: rootInput } };
            expect(await verifyExternalActionMachineRpcExecution(execution, packet))
                .toMatchObject({ deploymentChildAdmission: { routing: { kind: 'review' } } });
            for (const [id, status] of [[input.destinationContent.contentArtifactId, 200], [sourceReceipt.contentArtifactId, 200],
                [sourceEnvironment.contentArtifactId, 401], [rootInput.destinationContent.contentArtifactId, 401], [crypto.randomUUID(), 401]] as const) {
                const path = `/v1/artifacts/${id}`;
                const response = await f.resourceApp.inject({ method: 'GET', url: path,
                    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                        ...createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: 'deployments.promote',
                            target: root.binding.target, installationId: f.machine.installationId!, method: 'GET', path,
                            deploymentChildExecution: packet, privateKey: f.keyPair.secretKey }) } });
                expect(response.statusCode, response.body).toBe(status);
            }
            const tamperedJob = DeploymentChildRpcV1Schema.parse({ ...job,
                input: { ...input, destinationContent: rootInput.destinationContent } });
            const tamperedRequestId = crypto.randomUUID();
            const tamperedExecution = createExternalActionSourceMachineRpcExecution({ authorization: root, target: root.binding.target,
                sourceMachineId: f.machine.id, sourceInstallationId: f.machine.installationId!, effectActionId: 'deployments.promote',
                method, requestId: tamperedRequestId, params: tamperedJob,
                deploymentChildRouting: projectDeploymentChildRoutingV1(tamperedJob), privateKey: f.keyPair.secretKey });
            if (!tamperedExecution) throw new Error('Expected the production source signer to bind the substituted candidate');
            const tampered = { ...packet, requestId: tamperedRequestId, params: tamperedJob, externalActionExecution: tamperedExecution };
            const path = `/v1/artifacts/${rootInput.destinationContent.contentArtifactId}`;
            const refused = await f.resourceApp.inject({ method: 'GET', url: path,
                headers: createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: 'deployments.promote',
                    target: root.binding.target, installationId: f.machine.installationId!, method: 'GET', path,
                    deploymentChildExecution: tampered, privateKey: f.keyPair.secretKey }) });
            expect(refused.statusCode, refused.body).toBe(401);
            const otherSource = await inTx(tx => createProjectSourceInTx(tx, f.account.id, { serverId: f.serverId,
                requestKey: crypto.randomUUID(), name: 'Other owned Source', audience: [] }));
            if (!otherSource.ok) throw new Error(otherSource.error);
            await db.deploymentEnvironment.update({ where: { id: sourceEnvironment.id },
                data: { projectSourceId: otherSource.source.id } });
            const candidatePath = `/v1/artifacts/${input.destinationContent.contentArtifactId}`;
            const crossSource = await f.resourceApp.inject({ method: 'GET', url: candidatePath,
                headers: createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: 'deployments.promote',
                    target: root.binding.target, installationId: f.machine.installationId!, method: 'GET', path: candidatePath,
                    deploymentChildExecution: packet, privateKey: f.keyPair.secretKey }) });
            expect(crossSource.statusCode, crossSource.body).toBe(401);
        } finally { await f.close(); }
    });

    it('reads own-Account Artifacts with the receipt-get root, including receipts requested by another Account', async () => {
        const f = await deploymentFixture();
        const foreign = await deploymentFixture();
        try {
            const deploy = await f.root('deployments.deploy', f.deployInput);
            const body = { ...f.deployInput, actionOperationId: crypto.randomUUID() };
            const path = `/v1/deployments/environments/${f.environment.id}/deploy`;
            const admitted = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                headers: await f.headers(deploy, { effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
            expect(admitted.statusCode, admitted.body).toBe(200);
            const receipt = await db.deployment.findFirstOrThrow({ where: { environmentId: f.environment.id } });
            // The native executor is the boundary. Home admission, receipt selection,
            // signing and private Artifact access below use their production owners.
            await db.deployment.update({ where: { id: receipt.id }, data: { state: 'failed' } });
            const input = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: receipt.id };
            const root = await f.root('deployments.receipts.get', input);
            const spec = getActionSpec('deployments.receipts.get');
            if (!spec.serverTransport) throw new Error('Receipt read has no canonical HTTP transport');
            const metadata = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport, inputSchema: spec.inputSchema, input });
            const read = async (readPath: string, method: 'GET' | 'POST' = 'GET', payload?: Record<string, unknown>) => f.resourceApp.inject({
                method, url: readPath, ...(payload ? { payload } : {}),
                headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                    ...await f.headers(root, { effectActionId: 'deployments.receipts.get', method, path: readPath, body: payload }) },
            });
            const detail = await read(metadata.path);
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ deployment: { id: receipt.id, contentArtifactId: receipt.contentArtifactId } });
            const content = await read(`/v1/artifacts/${receipt.contentArtifactId}`);
            expect(content.statusCode, content.body).toBe(200);
            expect(content.json()).toMatchObject({ id: receipt.contentArtifactId });
            const otherRequester = await db.deployment.create({ data: { ...receipt, id: crypto.randomUUID(),
                requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), requestedByAccountId: foreign.account.id,
                ...await f.artifact('deployment-receipt.v1') } });
            const otherEnvironment = await db.deployment.create({ data: { ...receipt, id: crypto.randomUUID(),
                requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), environmentId: foreign.environment.id,
                targetLinkId: foreign.link.id, ...await foreign.artifact('deployment-receipt.v1') } });
            const teammateContent = await read(`/v1/artifacts/${otherRequester.contentArtifactId}`);
            expect(teammateContent.statusCode, teammateContent.body).toBe(200);
            for (const [name, id, status] of [
                ['own Environment', f.environment.contentArtifactId, 200],
                ['own Link', f.link.contentArtifactId, 200],
                ['foreign receipt content', otherEnvironment.contentArtifactId, 404],
                ['missing Artifact', crypto.randomUUID(), 404],
            ] as const) {
                const response = await read(`/v1/artifacts/${id}`);
                expect.soft(response.statusCode, name).toBe(status);
            }
            for (const request of [
                { path: `/v1/artifacts/${receipt.contentArtifactId}?other=1`, method: 'GET', body: undefined, status: 400 },
                { path: `/v1/artifacts/${receipt.contentArtifactId}`, method: 'POST', body: {}, status: 401 },
            ] as const) {
                const denied = await read(request.path, request.method, request.body);
                expect.soft(denied.statusCode, `${request.method} Artifact request`).toBe(request.status);
            }
        } finally { await foreign.close(); await f.close(); }
    });

    it('limits a foreign-custodian receipt-get root to receipt metadata and content', async () => {
        const f = await deploymentFixture();
        const carrier = await createReviewedChildAuthorizationFixture();
        try {
            const actionId = 'deployments.receipts.get';
            await makeShareEligibleForTest(carrier.account.id, f.account.id);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: carrier.account.id, machineId: carrier.machine.id,
                principal: { kind: 'account', accountId: f.account.id }, level: 'view' }));
            const deploy = await f.root('deployments.deploy', f.deployInput);
            const body = { ...f.deployInput, actionOperationId: crypto.randomUUID() };
            const path = `/v1/deployments/environments/${f.environment.id}/deploy`;
            const admitted = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                headers: await f.headers(deploy, { effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
            expect(admitted.statusCode, 'Deployment admission').toBe(200);
            const receipt = await db.deployment.findFirstOrThrow({ where: { environmentId: f.environment.id } });
            // The native executor is the boundary, as in the own-Account case.
            await db.deployment.update({ where: { id: receipt.id }, data: { state: 'failed' } });

            const input = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: receipt.id };
            const target = { kind: 'machine' as const, machineId: carrier.machine.id };
            const issued = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${f.presentUserToken}` },
                payload: { v: 1, machineId: carrier.machine.id, envelope: ExternalActionRequestEnvelopeV1Schema.parse({
                    v: 1, requestId: crypto.randomUUID(), target, input,
                }) } });
            expect(issued.statusCode, 'Receipt root issuance').toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            expect(authorization.binding).toMatchObject({ accountId: f.account.id, custodianAccountId: carrier.account.id,
                environmentId: f.environment.id, target });
            const spec = getActionSpec(actionId);
            if (!spec.serverTransport) throw new Error('Receipt read has no canonical HTTP transport');
            const metadata = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport, inputSchema: spec.inputSchema, input });
            const read = (readPath: string) => f.resourceApp.inject({ method: 'GET', url: readPath,
                headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                    ...createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: actionId,
                        target: authorization.binding.target, installationId: carrier.machine.installationId!,
                        method: 'GET', path: readPath, privateKey: carrier.keyPair.secretKey }) },
            });

            const detail = await read(metadata.path);
            expect(detail.statusCode, 'Receipt metadata').toBe(200);
            expect(detail.json()).toMatchObject({ deployment: { id: receipt.id, contentArtifactId: receipt.contentArtifactId } });
            const content = await read(`/v1/artifacts/${receipt.contentArtifactId}`);
            expect(content.statusCode, 'Receipt content').toBe(200);
            expect(content.json()).toMatchObject({ id: receipt.contentArtifactId });
            const environment = await read(`/v1/artifacts/${f.environment.contentArtifactId}`);
            expect.soft(environment.statusCode, 'Environment Artifact outside the receipt').toBe(401);
            const link = await read(`/v1/artifacts/${f.link.contentArtifactId}`);
            expect(link.statusCode, 'Link Artifact outside the receipt').toBe(401);
        } finally { await carrier.app.close(); await f.close(); }
    });

    it.each(['deployments.bindings.set', 'deployments.environments.update'] as const)(
        'uses the installed secret-preparation producer for %s and refuses a fresh foreign Environment', async actionId => {
            const f = await deploymentFixture();
            try {
                const input = { serverId: f.serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
                    contentArtifactId: f.environment.contentArtifactId, contentHeaderVersion: f.environment.contentHeaderVersion,
                    contentBodyVersion: f.environment.contentBodyVersion };
                const root = await f.withAccountProjection(await f.root(actionId, input));
                const restoreHttp = installAxiosFastifyAdapter({ app: f.resourceApp, origin: f.origin });
                const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
                    createdAt: 1, installationId: f.machine.installationId!, publicKey: Buffer.from(f.keyPair.secretKey.slice(32)).toString('base64url'),
                    privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
                try {
                    const read = (environmentId = f.environment.id) => readEnvironmentSecretBindingPreparationForHost({
                        credentials: { token: f.presentUserToken, encryption: null }, serverId: f.serverId,
                        serverHttpBaseUrl: f.origin, machineId: f.machine.id, installationId: f.machine.installationId!,
                        environmentId, targetLinkId: f.link.id, expectedRevision: f.environment.revision,
                        ...(actionId === 'deployments.environments.update' ? { buildMachineId: f.machine.id } : {}),
                        context: f.context(root), signal: new AbortController().signal });
                    const prepared = await read();
                    expect(prepared.bindingPreparation).toBeDefined();
                    expect(prepared.grants).toEqual([]);
                    prepared.release();
                    await expect(read(crypto.randomUUID())).rejects.toMatchObject({ code: 'action_forbidden' });
                } finally { identity.mockRestore(); restoreHttp(); }
            } finally { await f.close(); }
        });

    const previewSourceEnrollment = AutomationEventAdmitDefinitionSelectorV1Schema.parse({ automationId: 'preview-automation',
        triggerId: 'preview-trigger', triggerRevision: 1, sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631' });

    function reviewedPreviewContent(preview: NonNullable<ReturnType<typeof DeploymentEnvironmentCreateInputV1Schema.parse>['preview']>) {
        return DeploymentEnvironmentContentV1Schema.parse({ ...createDeploymentEnvironmentDetailV1().content,
            definition: { kind: 'repository', ref: 'a'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: [] } },
            previewSourceEnrollment,
            previewProvenance: { v: 1, templateEnvironmentId: preview.templateEnvironmentId,
                runtimeTargetLinkId: preview.runtimeTargetLinkId, pullRequestId: preview.pullRequestId,
                pullRequestNumber: 1, author: { id: 'author', login: 'author' },
                repository: { kind: 'github', deployment: 'https://github.example', repository: 'owner/app' },
                headRepository: { kind: 'github', deployment: 'https://github.example', repository: 'contributor/app' } } });
    }

    async function preparedPreviewChild(f: Awaited<ReturnType<typeof deploymentFixture>>,
        root: Awaited<ReturnType<typeof f.root>>, input: ReturnType<typeof DeploymentEnvironmentCreateInputV1Schema.parse>,
        child: HostReviewedChildV1, execute: (context: ActionExecutorContext) => Promise<ActionExecuteResult>) {
        if (!input.preview) throw new Error('Expected preview Create');
        const content = reviewedPreviewContent(input.preview);
        const prepared = await f.prepareChild({ actionId: 'deployments.environments.create', input,
            context: f.context(root), child, execute, deps: (invoke, executeAdmittedChild) => {
                // Home storage is the boundary. The real fork preparation and review run before the observed child.
                const storage: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['deploymentAction']> = async (actionId, _operand, context) => {
                    if (actionId === 'deployments.environments.list') return { ok: true, items: [], nextCursor: null, coverage: 'complete' };
                    if (actionId === 'deployments.bindings.set') {
                        const result = await executeAdmittedChild(context);
                        return result.ok ? DeploymentBindingsSetResultV1Schema.parse(result.result) : result;
                    }
                    if (actionId === 'deployments.environments.get') {
                        const operand = DeploymentEnvironmentGetInputV1Schema.parse(_operand);
                        const path = `/v1/deployments/environments/${operand.environmentId}?serverId=${f.serverId}`;
                        const response = await f.resourceApp.inject({ method: 'GET', url: path,
                            headers: await f.headers(root, { effectActionId: 'deployments.environments.get', method: 'GET', path }) });
                        return response.json();
                    }
                    if (actionId === 'deployments.environments.create') {
                        await invoke(context);
                        return { ok: false, error: 'deployment_invalid' };
                    }
                    throw new Error(`Unexpected preview storage boundary ${actionId}`);
                };
                return { deploymentAction: storage, resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage),
                    prepareHostReviewedChildren: async request => {
                        if (request.actionId !== 'deployments.environments.create') return null;
                        if (input.previewCompanionOfEnvironmentId) {
                            // The template continuation supplies its declaration at the host boundary.
                            return { children: [{ action: child.action, role: child.role }],
                                executeAdmittedAction: ({ context }) => invoke(context) };
                        }
                        return prepareForkPreviewCreateForHost({
                            prepared: { ...input, buildMachineId: f.machine.id }, content, context: request.context,
                            bindings: [{ purpose: 'variable', name: 'PREVIEW', phase: 'runtime', source: { kind: 'value', value: 'true' } }],
                            domain: { domainId: 'preview', url: 'https://app.example.test', content: {
                                hostname: 'app.example.test', target: { service: 'web', containerPort: 80 },
                                healthCheck: { path: '/', expectStatus: 200 } } },
                            checkCurrentBeforeReview: true,
                        }, { storage, readEnvironment: async () => { throw new Error('No retained preview in this Home inventory'); },
                            // The code host is the boundary: the pull request still stands at the reviewed commit.
                            readCurrentPullRequest: async ({ provenance }) => ({ enrollment: previewSourceEnrollment, current: {
                                id: provenance.pullRequestId, number: provenance.pullRequestNumber, action: 'synchronize',
                                headSha: 'a'.repeat(40), baseRepository: provenance.repository,
                                headRepository: provenance.headRepository, author: { ...provenance.author, kind: 'human' } } }) });
                    },
                };
            } });
        expect(prepared.childAsked, JSON.stringify(prepared.parentExecution)).toBe(true);
        if (prepared.execution.ok) expect(prepared.child?.externalActionExecutionAuthorization).toBeDefined();
        return prepared.execution;
    }

    async function allocateReviewedPreview(f: Awaited<ReturnType<typeof deploymentFixture>>) {
        await db.projectSource.update({ where: { id: f.source.id }, data: { repository: {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.example' },
            repository: { nameWithOwner: 'owner/app', cloneUrl: 'https://github.example/owner/app.git' }, protocol: 'https',
        } } });
        await db.automation.create({ data: { accountId: f.account.id, name: 'Preview admission',
            deploymentEnvironmentId: f.environment.id, deploymentPreviewRole: 'preview_admission', enabled: true,
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1,
                directory: '/workspace/app', prompt: 'Preview' })) } });
        const preview = { templateEnvironmentId: f.environment.id, expectedTemplateRevision: f.environment.revision,
            runtimeTargetLinkId: f.link.id, pullRequestId: 'native-preview-pr' };
        const input = DeploymentEnvironmentCreateInputV1Schema.parse({ serverId: f.serverId,
            projectSourceId: f.source.id, requestKey: crypto.randomUUID(), protection: 'nonProduction',
            purpose: 'preview', deployerMode: 'managers', controllerMachineId: f.machine.id, buildMachineId: f.machine.id,
            preview, ...await f.artifact('deployment-environment.v1', reviewedPreviewContent(preview)),
            firstTargetLink: { machines: [{ machineId: f.machine.id,
                installationId: f.machine.installationId! }], ...await f.artifact('deployment-target-link.v1') } });
        const root = await f.withAccountProjection(await f.root('deployments.environments.create', input));
        const path = '/v1/deployments/environments';
        const created = await f.resourceApp.inject({ method: 'POST', url: path, payload: input,
            headers: await f.headers(root, { effectActionId: 'deployments.environments.create', method: 'POST', path, body: input }) });
        expect(created.statusCode, created.body).toBe(200);
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: created.json().environmentId } });
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: environment.runtimeTargetLinkId! } });
        return { input, root, environment, link };
    }

    it('keeps Preview receipt Setup reads inside the real private child and admitted Environment', async () => {
        const f = await deploymentFixture();
        const restoreHttp = installAxiosFastifyAdapter({ app: f.resourceApp, origin: f.origin });
        try {
            // Installed declarations and HTTP are the boundaries; enrollment, private
            // child preparation, signing, Home admission and Artifact opening are real.
            const loaded: LoadedPlugin[] = [githubManifest, machineServicesManifest].map(authored => ({
                pluginId: authored.id, manifest: normalizePluginManifestV2(authored),
                pluginRootPath: `/plugins/${authored.id}`, manifestPath: `/plugins/${authored.id}/plugin.json`,
                daemonEntryPath: `/plugins/${authored.id}/daemon.js`, devDaemonEntryPath: null,
                sourceSpec: { kind: 'package', locator: authored.id, trustPolicy: 'local_trusted', installPolicy: 'copy' },
            }));
            const contributes = createResolvedContributionRegistry({ ...projectLoadedPluginContributes({
                loadResult: { loadedPlugins: loaded, diagnosticsByPluginId: {} }, provenance: 'external',
            }), occurrenceIdsByPluginId: Object.fromEntries(loaded.map(plugin =>
                [plugin.pluginId, createPluginRuntimeOccurrenceId(plugin.pluginId)])) });
            const input = { serverId: f.serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
                contentArtifactId: f.environment.contentArtifactId, contentHeaderVersion: f.environment.contentHeaderVersion,
                contentBodyVersion: f.environment.contentBodyVersion,
                patch: { previewTemplate: { v: 1, enabled: true, forkPreviews: 'off',
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/app' },
                    runtimeTargetLinkId: f.link.id, domain: null, bindingBlueprints: [], data: [] } } } as const;
            const root = await f.withAccountProjection(await f.root('deployments.environments.update', input));
            const artifacts = createCredentialedAccountArtifactStore({ token: f.presentUserToken, encryption: null });
            const storage: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['deploymentAction']> = async (actionId, value) => {
                if (actionId !== 'deployments.environments.get') throw new Error('Expected Environment metadata transport');
                const read = DeploymentEnvironmentGetInputV1Schema.parse(value);
                const path = `/v1/deployments/environments/${read.environmentId}?serverId=${read.serverId}`;
                const response = await f.resourceApp.inject({ method: 'GET', url: path,
                    headers: await f.headers(root, { effectActionId: actionId, method: 'GET', path }) });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const enrollment = createPreviewEnrollmentForHost({ machineId: f.machine.id, serverId: f.serverId,
                // The person's only connected GitHub account; the enrollment picks it by itself.
                listActionFormConnectedAccountOptions: async () => [{ label: 'GitHub', value: {
                    service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: 'connected-account' } }],
                acquirePluginRuntimeRegistryLease: async () => ({ registry: { contributes }, release: async () => {} }),
                readEnvironment: request => readDeploymentEnvironmentForHost(request, {
                    readMetadata: async ({ environmentId }) => {
                        const result = await storage('deployments.environments.get', { serverId: f.serverId, environmentId }, {});
                        const parsed = getActionSpec('deployments.environments.get').outputSchema.parse(result);
                        if (!parsed.ok) throw new Error(parsed.error);
                        return parsed;
                    },
                    open: id => runWithServerHttpBaseUrl(f.origin, () => artifacts.read(id,
                        { prepareRecipients: false, includeSharedAudience: false })),
                    assertCurrent: async () => {
                        expect(await verifyExternalActionExecutionAuthorizationCurrent({ authorization: root,
                            effectActionId: root.binding.actionId, target: root.binding.target,
                            privateKey: f.keyPair.secretKey, installationId: f.machine.installationId!,
                            serverHttpBaseUrl: f.origin })).toBe(true);
                    },
                }),
            });
            const action = { pluginId: machineServicesManifest.id, localId: 'deployment-receipt-changed/setup' };
            const effectActionId = formatQualifiedPluginActionId(action);
            const childInput = { v: 1, serverId: f.serverId, environmentId: f.environment.id, previewChildren: true };
            const prepare = (child: HostReviewedChildV1,
                execute: (context: ActionExecutorContext) => Promise<ActionExecuteResult>) => f.prepareChild({
                actionId: 'deployments.environments.update', input, context: f.context(root), child,
                deps: invoke => ({
                    deploymentAction: async (actionId, value, context) => actionId === 'deployments.environments.get'
                        ? storage(actionId, value, context) : await invoke(context),
                    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage),
                    prepareHostReviewedChildren: request => enrollment.prepare(input, request.context),
                }),
                execute,
            });
            const prepared = await prepare({ action, role: 'preview.setup', input: childInput }, async context => {
                    for (const [path, status] of [
                        [`/v1/deployments/environments/${f.environment.id}?serverId=${f.serverId}`, 200],
                        [`/v1/deployments/environments/${crypto.randomUUID()}?serverId=${f.serverId}`, 401],
                        [`/v1/artifacts/${f.environment.contentArtifactId}`, 401],
                    ] as const) {
                        const response = await f.resourceApp.inject({ method: 'GET', url: path,
                            headers: await f.headers(context.externalActionExecutionAuthorization!, {
                                effectActionId, method: 'GET', path }) });
                        expect(response.statusCode, response.body).toBe(status);
                    }
                    return { ok: true, result: null };
                });
            expect(prepared.childAsked, JSON.stringify(prepared.parentExecution)).toBe(true);
            expect(prepared.execution, JSON.stringify(prepared.execution)).toMatchObject({ ok: true });
            let undeclaredExecuted = false;
            for (const role of ['preview.enroll', 'undeclared.setup']) {
                const refused = await prepare({ action, role, input: childInput }, async () => {
                    undeclaredExecuted = true;
                    return { ok: true, result: null };
                });
                expect(refused.execution).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            }
            expect(undeclaredExecuted).toBe(false);
        } finally { restoreHttp(); await f.close(); }
    });

    it('keeps contributed Link Setup reads inside the real private child and admitted Environment', async () => {
        const f = await deploymentFixture();
        try {
            const producerFixture = createPlatformFailureNoticeFixture(true);
            // This canonical fixture also installs an unused Artifact HTTP boundary.
            // Restore those exact spies so signed Home currentness stays real.
            producerFixture.writes.mockRestore();
            vi.mocked(axios.get).mockRestore();
            const source = (await producerFixture.host.readEnvironment()).targetLinks[0]!.targetLink.source;
            const enrollment = createPlatformFailureEnrollmentForHost(producerFixture.host);
            const input = { serverId: f.serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
                requestKey: crypto.randomUUID(), role: 'runtime', targetId: 'platform', source, targetKind: 'example',
                replacesLinkId: f.link.id, expectedTargetLinkRevision: f.link.revision,
                machines: [],
                ...await f.artifact('deployment-target-link.v1') };
            const root = await f.root('deployments.targets.link', input);
            const admission = root.binding.deploymentLinkAdmission;
            if (!admission) throw new Error('Expected public Link admission');
            const artifactId = createDeploymentLinkContentArtifactIdV1({ ...root.binding, deploymentLinkAdmission: admission });
            const created = await createArtifact({ actorUserId: f.account.id, artifactId,
                header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Setup target' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!created.ok) throw new Error(created.error);
            const path = `/v1/deployments/environments/${f.environment.id}/targets`;
            const body = DeploymentTargetLinkInputV1Schema.parse({ ...input, contentArtifactId: artifactId,
                contentHeaderVersion: 1, contentBodyVersion: 1 });
            const linked = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                headers: await f.headers(root, { effectActionId: 'deployments.targets.link', method: 'POST', path, body }) });
            expect(linked.statusCode, linked.body).toBe(200);
            const action = { pluginId: 'happier.machine.services', localId: 'deployment-failed/setup' };
            const effectActionId = formatQualifiedPluginActionId(action);
            const childInput = { v: 1, serverId: f.serverId, environmentId: f.environment.id,
                targetLinkId: linked.json().targetLinkId };
            const prepared = await f.prepareChild({ actionId: 'deployments.targets.link', input,
                context: f.context(root), child: { action, role: 'platform-failure.setup', input: childInput },
                deps: invoke => {
                    const storage: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['deploymentAction']> = async (actionId, _input, context) => {
                        if (actionId === 'deployments.environments.get') {
                            const path = `/v1/deployments/environments/${f.environment.id}?serverId=${f.serverId}`;
                            const response = await f.resourceApp.inject({ method: 'GET', url: path,
                                headers: await f.headers(root, { effectActionId: 'deployments.environments.get', method: 'GET', path }) });
                            return response.json();
                        }
                        await invoke(context);
                        return { ok: false, error: 'deployment_invalid' };
                    };
                    return { deploymentAction: storage, resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage),
                        prepareHostReviewedChildren: request => enrollment.prepare({ environmentId: f.environment.id,
                            role: 'runtime', source }, request.context) };
                }, execute: async context => {
                    for (const [readPath, status] of [
                        [`/v1/deployments/environments/${f.environment.id}?serverId=${f.serverId}`, 200],
                        [`/v1/artifacts/${artifactId}`, 200],
                        [`/v1/deployments/environments/${crypto.randomUUID()}?serverId=${f.serverId}`, 401],
                        [`/v1/artifacts/${f.link.contentArtifactId}`, 401],
                    ] as const) {
                        const response = await f.resourceApp.inject({ method: 'GET', url: readPath,
                            headers: await f.headers(context.externalActionExecutionAuthorization!, {
                                effectActionId, method: 'GET', path: readPath }) });
                        expect(response.statusCode, response.body).toBe(status);
                    }
                    return { ok: true, result: null };
                } });
            expect(prepared.childAsked, JSON.stringify(prepared.parentExecution)).toBe(true);
            expect(prepared.execution).toMatchObject({ ok: true });
        } finally { await f.close(); }
    });

    it('routes real Prepare, Review, Build and settled Retention packets through the source signer and Home verifier', async () => {
        const f = await deploymentFixture();
        try {
            const intent = { serverId: f.serverId, environmentId: f.environment.id, targetLinkId: f.link.id };
            const prepareRoot = await f.root('deployments.deploy', intent);
            const storedRoot = await f.root('deployments.deploy', f.deployInput);
            const packet = (authorization: typeof prepareRoot, rootInput: unknown,
                job: ReturnType<typeof DeploymentChildRpcV1Schema.parse>) => {
                const method = `${job.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
                const requestId = crypto.randomUUID();
                const execution = createExternalActionSourceMachineRpcExecution({ authorization, target: authorization.binding.target,
                    sourceMachineId: f.machine.id, sourceInstallationId: f.machine.installationId!,
                    effectActionId: 'deployments.deploy', method, requestId, params: job,
                    deploymentChildRouting: projectDeploymentChildRoutingV1(job), privateKey: f.keyPair.secretKey });
                if (!execution) throw new Error('Expected actual source packet');
                return { execution, request: { method, requestId, params: job, originalActionEnvelope: {
                    v: 1 as const, requestId: authorization.binding.requestId, target: authorization.binding.target, input: rootInput } } };
            };
            const check = async (authorization: typeof prepareRoot, rootInput: unknown,
                job: ReturnType<typeof DeploymentChildRpcV1Schema.parse>) => {
                const signed = packet(authorization, rootInput, job);
                expect(await verifyExternalActionMachineRpcExecution(signed.execution, signed.request), job.kind)
                    .toMatchObject({ deploymentChildAdmission: { routing: { kind: job.kind } } });
                const foreign = packet(authorization, rootInput, DeploymentChildRpcV1Schema.parse({ ...job, installationId: crypto.randomUUID() }));
                expect(await verifyExternalActionMachineRpcExecution(foreign.execution, foreign.request)).toBeNull();
            };
            const placement = { v: 1, machineId: f.machine.id, installationId: f.machine.installationId!, actionId: 'deployments.deploy' };
            await check(prepareRoot, intent, DeploymentChildRpcV1Schema.parse({ ...placement, kind: 'prepare', input: intent,
                expectedRevision: f.environment.revision, expectedTargetLinkRevision: f.link.revision }));
            await check(storedRoot, f.deployInput, DeploymentChildRpcV1Schema.parse({ ...placement, kind: 'review', input: f.deployInput }));
            const path = `/v1/deployments/environments/${f.environment.id}/deploy`;
            const actionOperationId = crypto.randomUUID();
            const body = { ...f.deployInput, actionOperationId };
            const accepted = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                headers: await f.headers(storedRoot, { effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const receipt = await db.deployment.findFirstOrThrow({ where: { environmentId: f.environment.id } });
            await check(storedRoot, f.deployInput, DeploymentChildRpcV1Schema.parse({ ...placement, kind: 'build', input: f.deployInput,
                deploymentId: receipt.id, actionOperationId }));
            // Native settlement fixtures retain the genuinely admitted receipt;
            // the production signer and currentness owner consume its persisted state.
            const settled = await db.deployment.update({ where: { id: receipt.id }, data: {
                state: 'succeeded', revision: { increment: 1 } } });
            const selected = await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
                activeDeploymentId: receipt.id, revision: { increment: 1 } } });
            await check(storedRoot, f.deployInput, DeploymentChildRpcV1Schema.parse({ ...placement, kind: 'retention', input: f.deployInput,
                deploymentId: receipt.id, actionOperationId, settledDeploymentRevision: settled.revision,
                settledTargetLinkRevision: selected.revision, activeDeploymentId: receipt.id }));
        } finally { await f.close(); }
    });

    it('refuses undeclared Link retention before issuing a child transport', async () => {
        const f = await deploymentFixture();
        try {
            const producerFixture = createPlatformFailureNoticeFixture(true);
            producerFixture.writes.mockRestore();
            vi.mocked(axios.get).mockRestore();
            const source = (await producerFixture.host.readEnvironment()).targetLinks[0]!.targetLink.source;
            const enrollment = createPlatformFailureEnrollmentForHost(producerFixture.host);
            const input = { serverId: f.serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
                requestKey: crypto.randomUUID(), role: 'runtime', targetId: 'platform', source, targetKind: 'example',
                replacesLinkId: f.link.id, expectedTargetLinkRevision: f.link.revision, machines: [],
                ...await f.artifact('deployment-target-link.v1') };
            const root = await f.root('deployments.targets.link', input);
            let transported = false;
            const prepared = await f.prepareChild({ actionId: 'deployments.targets.link', input,
                context: f.context(root), child: { action: 'machines.managed.retention.update',
                    role: `target-retention:${f.machine.id}`, input: { homeId: f.serverId, managedId: 'unselected',
                        expectedIntentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } },
                deps: invoke => {
                    const storage: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['deploymentAction']> = async (actionId, _input, context) => {
                        if (actionId === 'deployments.environments.get') {
                            const path = `/v1/deployments/environments/${f.environment.id}?serverId=${f.serverId}`;
                            const response = await f.resourceApp.inject({ method: 'GET', url: path,
                                headers: await f.headers(root, { effectActionId: 'deployments.environments.get', method: 'GET', path }) });
                            return response.json();
                        }
                        await invoke(context);
                        return { ok: false, error: 'deployment_invalid' };
                    };
                    return { deploymentAction: storage, resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage),
                        prepareHostReviewedChildren: request => enrollment.prepare({ environmentId: f.environment.id,
                            role: 'runtime', source }, request.context) };
                }, execute: async () => { transported = true; return { ok: true, result: null }; } });
            expect(prepared.childAsked, JSON.stringify(prepared.parentExecution)).toBe(true);
            expect(prepared.execution).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            expect(transported).toBe(false);
        } finally { await f.close(); }
    });

    it('admits a signed standard preview companion only for its captured main Environment', async () => {
        const f = await deploymentFixture();
        try {
            await db.projectSource.update({ where: { id: f.source.id }, data: { repository: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.example' },
                repository: { nameWithOwner: 'owner/app', cloneUrl: 'https://github.example/owner/app.git' }, protocol: 'https',
            } } });
            await db.automation.create({ data: { accountId: f.account.id, name: 'Preview admission',
                deploymentEnvironmentId: f.environment.id, deploymentPreviewRole: 'preview_admission', enabled: true,
                templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1,
                    directory: '/workspace/app', prompt: 'Preview' })) } });
            const mainInput = DeploymentEnvironmentCreateInputV1Schema.parse({ serverId: f.serverId,
                projectSourceId: f.source.id, requestKey: crypto.randomUUID(), protection: 'nonProduction',
                purpose: 'preview', deployerMode: 'managers', controllerMachineId: f.machine.id,
                preview: { templateEnvironmentId: f.environment.id, expectedTemplateRevision: f.environment.revision,
                    runtimeTargetLinkId: f.link.id, pullRequestId: 'companion-pr' },
                ...await f.artifact(), firstTargetLink: { machines: [{ machineId: f.machine.id,
                    installationId: f.machine.installationId! }], ...await f.artifact('deployment-target-link.v1') } });
            const mainRoot = await f.withAccountProjection(await f.root('deployments.environments.create', mainInput));
            const path = '/v1/deployments/environments';
            const main = await f.resourceApp.inject({ method: 'POST', url: path, payload: mainInput,
                headers: await f.headers(mainRoot, { effectActionId: 'deployments.environments.create', method: 'POST', path, body: mainInput }) });
            expect(main.statusCode, main.body).toBe(200);
            const mainId: string = main.json().environmentId;
            const input = DeploymentEnvironmentCreateInputV1Schema.parse({ ...mainInput, purpose: 'standard',
                requestKey: crypto.randomUUID(), previewCompanionOfEnvironmentId: mainId, ...await f.artifact(),
                firstTargetLink: { machines: [{ machineId: f.machine.id, installationId: f.machine.installationId! }],
                    ...await f.artifact('deployment-target-link.v1') } });
            const root = await f.withAccountProjection(await f.root('deployments.environments.create', input));
            for (const [id, status] of [[mainId, 200], [crypto.randomUUID(), 401]] as const) {
                const readPath = `/v1/deployments/environments/${encodeURIComponent(id)}?serverId=${encodeURIComponent(f.serverId)}`;
                const read = await f.resourceApp.inject({ method: 'GET', url: readPath,
                    headers: await f.headers(root, { effectActionId: 'deployments.environments.get', method: 'GET', path: readPath }) });
                expect(read.statusCode, read.body).toBe(status);
            }
            const artifactPath = `/v1/artifacts/${encodeURIComponent(mainInput.contentArtifactId)}`;
            const artifact = await f.resourceApp.inject({ method: 'GET', url: artifactPath,
                headers: await f.headers(root, { effectActionId: 'deployments.environments.create', method: 'GET', path: artifactPath }) });
            expect(artifact.statusCode, artifact.body).toBe(200);
            const substituted = { ...input, previewCompanionOfEnvironmentId: f.environment.id };
            const denied = await f.resourceApp.inject({ method: 'POST', url: path, payload: substituted,
                headers: await f.headers(root, { effectActionId: 'deployments.environments.create', method: 'POST', path, body: substituted }) });
            expect(denied.statusCode, denied.body).toBe(401);
            const created = await f.resourceApp.inject({ method: 'POST', url: path, payload: input,
                headers: await f.headers(root, { effectActionId: 'deployments.environments.create', method: 'POST', path, body: input }) });
            expect(created.statusCode, created.body).toBe(200);
            const companionId: string = created.json().environmentId;
            const companion = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: companionId } });
            expect(companion).toMatchObject({ purpose: 'standard', previewCompanionOfEnvironmentId: mainId,
                previewTemplateEnvironmentId: null, previewRepositoryId: null, previewPullRequestId: null, previewTargetLinkId: null });
            const companionPath = `/v1/deployments/environments/${encodeURIComponent(companionId)}?serverId=${encodeURIComponent(f.serverId)}`;
            const readCompanion = async (authorization: typeof root) => f.resourceApp.inject({ method: 'GET', url: companionPath,
                headers: await f.headers(authorization, { effectActionId: 'deployments.environments.get', method: 'GET', path: companionPath }) });
            const read = await readCompanion(root);
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json().environment).toMatchObject({ id: companionId, previewCompanionOfEnvironmentId: mainId });
            const otherRootRead = await readCompanion(mainRoot);
            expect(otherRootRead.statusCode, otherRootRead.body).toBe(401);

            const mainEnvironment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: mainId } });
            const action = 'deployments.bindings.set';
            const role = 'preview.bindings';
            for (const [environment, status] of [[mainEnvironment, 401], [companion, 200]] as const) {
                const childInput = { serverId: f.serverId, environmentId: environment.id, expectedRevision: environment.revision,
                    contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                    contentBodyVersion: environment.contentBodyVersion, referencedSavedSecretRevisions: [] };
                const result = await preparedPreviewChild(f, root, input, { action, role, input: childInput },
                    async context => {
                        const authorization = context.externalActionExecutionAuthorization!;
                        const bindingPath = `/v1/deployments/environments/${environment.id}/bindings`;
                        const body = { ...childInput, grants: [] };
                        const written = await f.resourceApp.inject({ method: 'POST', url: bindingPath, payload: body,
                            headers: await f.headers(authorization, { effectActionId: action, method: 'POST', path: bindingPath, body }) });
                        expect(written.statusCode, written.body).toBe(status);
                        return written.statusCode === 200 ? { ok: true, result: written.json() }
                            : { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' };
                    });
                expect(result, JSON.stringify(result)).toMatchObject(status === 200 ? { ok: true }
                    : { ok: false, errorCode: 'action_forbidden' });
            }

            await db.deploymentEnvironment.update({ where: { id: companionId }, data: { deletedAt: new Date() } });
            const deletedRead = await readCompanion(root);
            expect(deletedRead.statusCode, deletedRead.body).toBe(401);
        } finally { await f.close(); }
    });

    it.each([
        { actionId: 'deployments.bindings.set', role: 'preview.bindings', admitted: true },
        { actionId: 'deployments.backups.configure', role: 'preview.backup', admitted: false },
        { actionId: 'deployments.backups.configure', role: 'preview.bindings', admitted: false },
        { actionId: 'deployments.environments.update', role: 'preview.backup', admitted: false },
    ] as const)('spends only the fork preview owner declared $role/$actionId child ($admitted)', async selection => {
        const { actionId, role, admitted } = selection;
        const f = await deploymentFixture();
        try {
            const { input, root, environment } = await allocateReviewedPreview(f);
            const childInput = { serverId: f.serverId, environmentId: environment.id, expectedRevision: environment.revision,
                contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                contentBodyVersion: environment.contentBodyVersion, referencedSavedSecretRevisions: [] };
            let transported = false;
            const result = await preparedPreviewChild(f, root, input, { action: actionId, role, input: childInput }, async context => {
                transported = true;
                // Writer preparation reads its admitted template through the parent root.
                for (const [environmentId, status] of [[f.environment.id, 200], [environment.id, 200], [crypto.randomUUID(), 401]] as const) {
                    const path = `/v1/deployments/environments/${environmentId}?serverId=${encodeURIComponent(f.serverId)}`;
                    const response = await f.resourceApp.inject({ method: 'GET', url: path,
                        headers: await f.headers(context.externalActionExecutionAuthorization!, {
                            effectActionId: actionId, method: 'GET', path }) });
                    expect(response.statusCode, response.body).toBe(status);
                }
                const path = `/v1/deployments/environments/${environment.id}/bindings`;
                const body = { ...childInput, grants: [] };
                const written = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                    headers: await f.headers(context.externalActionExecutionAuthorization!, {
                        effectActionId: actionId, method: 'POST', path, body }) });
                expect(written.statusCode, written.body).toBe(200);
                return { ok: true, result: written.json() };
            });
            expect(result, JSON.stringify(result)).toMatchObject(admitted ? { ok: true } : { ok: false, errorCode: 'credential_scope_denied' });
            expect(transported).toBe(admitted);
        } finally { await f.close(); }
    });

    it('retains native Backup Configure admission through its production-declared bindings child and HTTP writer', async () => {
        const f = await deploymentFixture();
        try {
            const backup = { configRevision: 1, destinationRef: { pluginId: 'example.backups', localId: 'open' },
                occurrenceId: 'reviewed-backup', config: {}, credentialBindings: [],
                sources: [{ kind: 'dump' as const, sourceId: 'database', service: 'app', consistency: 'logical' as const }],
                retention: { kind: 'keepEverything' as const },
                ownership: { environmentId: f.environment.id, prefix: `previews/${f.environment.id}` } };
            const input = { serverId: f.serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
                intent: 'initializeAndSave', configuration: backup, backupBindings: [{ purpose: 'backupDestination',
                    configKey: 'destination', role: 'repositoryPassword', source: { kind: 'secret', ref: 'person_selects' } }] };
            const root = await f.withAccountProjection(await f.root('deployments.backups.configure', input));
            const common = { serverId: f.serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
                contentArtifactId: f.environment.contentArtifactId, contentHeaderVersion: f.environment.contentHeaderVersion,
                contentBodyVersion: f.environment.contentBodyVersion };
            const childInput = { ...common, referencedSavedSecretRevisions: [] };
            const executeBindings = async (context: ActionExecutorContext): Promise<ActionExecuteResult> => {
                expect(readHostAdmittedReviewedChildV1(context)?.deploymentNativeAdmission).toMatchObject({
                    kind: 'backupConfigure', environmentId: f.environment.id, intent: 'initializeAndSave', inputDigest: expect.any(String) });
                const body = { ...common, ...await f.artifact('deployment-environment.v1',
                    { ...createDeploymentEnvironmentDetailV1().content, backup }, undefined,
                    createDeploymentEnvironmentContentArtifactIdV1({ ...root.binding, actionId: 'deployments.backups.configure',
                        environmentId: f.environment.id })) };
                const path = `/v1/deployments/environments/${f.environment.id}/backup`;
                const written = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                    headers: await f.headers(root, { effectActionId: 'deployments.backups.configure', method: 'POST', path, body }) });
                expect(written.statusCode, written.body).toBe(200);
                expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } }))
                    .toMatchObject({ contentArtifactId: body.contentArtifactId, revision: expect.any(Number) });
                const bindingsPath = `/v1/deployments/environments/${f.environment.id}/bindings`;
                const current = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
                const bindingsBody = { ...childInput, expectedRevision: current.revision, grants: [],
                    ...await f.artifact('deployment-environment.v1', { ...createDeploymentEnvironmentDetailV1().content, backup }, undefined,
                        createDeploymentEnvironmentContentArtifactIdV1({ ...root.binding, actionId: 'deployments.bindings.set',
                            environmentId: f.environment.id })) };
                const bindings = await f.resourceApp.inject({ method: 'POST', url: bindingsPath, payload: bindingsBody,
                    headers: await f.headers(context.externalActionExecutionAuthorization!, {
                        effectActionId: 'deployments.bindings.set', method: 'POST', path: bindingsPath, body: bindingsBody }) });
                expect(bindings.statusCode, bindings.body).toBe(200);
                return { ok: true, result: bindings.json() };
            };
            const restoreHttp = installAxiosFastifyAdapter({ app: f.resourceApp, origin: f.origin });
            const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
                createdAt: 1, installationId: f.machine.installationId!, publicKey: Buffer.from(f.keyPair.secretKey.slice(32)).toString('base64url'),
                privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
            try {
                const prepared = await f.prepareChild({ actionId: 'deployments.backups.configure', input,
                    context: f.context(root), child: { action: 'deployments.bindings.set', role: 'backup.bindings', input: childInput },
                    deps: (invoke, executeAdmittedChild) => {
                        const native = createDaemonDeploymentActionDeps({ credentials: { token: f.presentUserToken, encryption: null },
                            serverId: f.serverId, serverHttpBaseUrl: f.origin, machineId: f.machine.id,
                            resolveRequesterIdentity: async () => { throw new Error('No workspace access during child preparation'); },
                            runtime: { async acquire() { throw new Error('No native deployment during child preparation'); } } });
                        const storage: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['deploymentAction']> = async (actionId, _input, context) => {
                            if (actionId === 'deployments.bindings.set') {
                                const result = await executeAdmittedChild(context);
                                return result.ok ? DeploymentBindingsSetResultV1Schema.parse(result.result) : result;
                            }
                            if (actionId === 'deployments.environments.get') {
                                const path = `/v1/deployments/environments/${f.environment.id}?serverId=${f.serverId}`;
                                const response = await f.resourceApp.inject({ method: 'GET', url: path,
                                    headers: await f.headers(root, { effectActionId: 'deployments.environments.get', method: 'GET', path }) });
                                return response.json();
                            }
                            await invoke(context);
                            return { ok: false, error: 'deployment_invalid' };
                        };
                        return { deploymentAction: storage, prepareHostReviewedChildren: native.prepareHostReviewedChildren,
                            resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage) };
                    }, execute: executeBindings });
                expect(prepared.childAsked, JSON.stringify(prepared.parentExecution)).toBe(true);
                expect(prepared.execution, JSON.stringify(prepared.execution)).toMatchObject({ ok: true });
                expect(prepared.child?.externalActionExecutionAuthorization).toBeDefined();
            } finally { identity.mockRestore(); restoreHttp(); }
        } finally { await f.close(); }
    });

    it('reuses the pending Deploy slot under the exact reviewed preview Create child', async () => {
        const fixture = await deploymentFixture();
        try {
            const { input, root, environment, link } = await allocateReviewedPreview(fixture);
            const f = { ...fixture, environment, link };
            const active = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                operation: 'deploy', state: 'running', requestKey: crypto.randomUUID(), requestedByAccountId: f.account.id,
                actionOperationId: crypto.randomUUID(), ...await f.artifact('deployment-receipt.v1') } });
            const receipt = createDeploymentReceiptDetailV1();
            const sourceIntent = receipt.content.sourceIntent;
            if (!sourceIntent || sourceIntent.kind !== 'repository') throw new Error('Expected a repository Deploy fixture');
            const requestKey = root.binding.requestId;
            const actionOperationId = crypto.randomUUID();
            const reviewed = { ...f.deployInput, serverId: f.serverId, environmentId: environment.id,
                targetLinkId: link.id, expectedRevision: environment.revision, expectedTargetLinkRevision: link.revision,
                requestKey, whenBusy: 'supersede' as const,
                pendingDeploy: { t: 'plain' as const, v: { sourceIntent, requestKey, targetLinkId: link.id, actionOperationId } } };
            let stage = 'reviewed child admission';
            const result = await preparedPreviewChild(f, root, input,
                { action: 'deployments.deploy', role: 'preview.deploy', input: reviewed }, async context => {
                    const path = `/v1/deployments/environments/${environment.id}/deploy`;
                    const body = { ...reviewed, actionOperationId };
                    const submit = async () => f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                        headers: await f.headers(context.externalActionExecutionAuthorization!, {
                            effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
                    const queued = await submit();
                    stage = `initial queue HTTP ${queued.statusCode} (${queued.json().error ?? queued.json().kind})`;
                    expect(queued.statusCode).toBe(200);
                    expect(queued.json()).toMatchObject({ ok: true, kind: 'pending', actionOperationId });
                    const replayed = await submit();
                    stage = `replay HTTP ${replayed.statusCode} (${replayed.json().error ?? replayed.json().kind})`;
                    expect(replayed.statusCode).toBe(200);
                    expect(replayed.json()).toEqual(queued.json());
                    expect(await db.deployment.findMany({ where: { environmentId: environment.id }, select: { id: true } }))
                        .toEqual([{ id: active.id }]);
                    return { ok: true, result: replayed.json() };
                });
            expect(result, stage).toMatchObject({ ok: true });
        } finally { await fixture.close(); }
    });

    it('retains a prepared preview Create root through the private Deploy and Domain issuers and real HTTP/RPC producers', async () => {
        let f = await deploymentFixture();
        try {
            const allocated = await allocateReviewedPreview(f);
            const { input, root, environment, link } = allocated;
            f = { ...f, environment, link, deployInput: { ...f.deployInput, environmentId: environment.id,
                expectedRevision: environment.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
                requestKey: root.binding.requestId } };
            const otherEnvironment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: f.source.id, createdByAccountId: f.account.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: f.machine.id, buildMachineId: f.machine.id,
                ...await f.artifact('deployment-environment.v1'),
            } });
            const result = await preparedPreviewChild(f, root, input,
                { action: 'deployments.deploy', role: 'preview.deploy', input: f.deployInput }, async context => {
                    const childAuthorization = context.externalActionExecutionAuthorization!;
                    // Native discovery uses the declared metadata read, while
                    // mutations below retain the reviewed Deploy effect.
                    for (const authorization of [childAuthorization, root]) {
                        const effectActionId = 'deployments.domains.list';
                        for (const [serverId, environmentId, status] of [
                            [f.serverId, f.environment.id, 200],
                            [f.serverId, otherEnvironment.id, 401],
                            ['srv_foreign', f.environment.id, 401],
                        ] as const) {
                            const path = `/v1/deployments/environments/${environmentId}/domains?serverId=${encodeURIComponent(serverId)}`;
                            const response = await f.resourceApp.inject({ method: 'GET', url: path,
                                headers: await f.headers(authorization, { effectActionId, method: 'GET', path }) });
                            expect(response.statusCode, `GET ${path} (${effectActionId}): ${response.body}`).toBe(status);
                            if (status === 401) expect(response.json()).toMatchObject({ error: 'invalid_token' });
                        }
                    }
                    const path = `/v1/deployments/environments/${f.environment.id}/deploy`;
                    const body = { ...f.deployInput, actionOperationId: crypto.randomUUID() };
                    const response = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                        headers: await f.headers(childAuthorization, { effectActionId: 'deployments.deploy', method: 'POST', path, body }) });
                    expect(response.statusCode, `POST ${path} (deployments.deploy): ${response.body}`).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true });
                    for (const [id, status] of [[f.environment.id, 200], [crypto.randomUUID(), 401]] as const) {
                        const read = { effectActionId: 'deployments.environments.get', method: 'GET',
                            path: `/v1/deployments/environments/${id}?serverId=${f.serverId}` };
                        const observed = await f.resourceApp.inject({ method: 'GET', url: read.path,
                            headers: await f.headers(childAuthorization, read) });
                        expect(observed.statusCode, `GET ${read.path} (${read.effectActionId}): ${observed.body}`).toBe(status);
                    }
                    // The installed controller settles its admitted receipt. A retry of the
                    // same request cannot drive interrupted-receipt recovery.
                    const receipt = await db.deployment.findFirstOrThrow({ where: {
                        environmentId: f.environment.id, actionOperationId: body.actionOperationId } });
                    const settlement = { serverId: f.serverId, environmentId: f.environment.id, deploymentId: receipt.id,
                        expectedRevision: receipt.revision, actionOperationId: body.actionOperationId, machineId: f.machine.id,
                        installationId: f.machine.installationId!, kind: 'settle', state: 'failed' } as const;
                    const proof = signMachineInstallationProof({ payload: { version: 1, accountId: f.account.id,
                        machineId: settlement.machineId, installationId: settlement.installationId,
                        deploymentTransition: { serverId: settlement.serverId, environmentId: settlement.environmentId,
                            deploymentId: settlement.deploymentId, actionOperationId: settlement.actionOperationId,
                            expectedRevision: settlement.expectedRevision,
                            requestBodyDigest: computeDeploymentTransitionRequestDigestV1(settlement) } },
                        privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
                    const transition = DeploymentTransitionInputV1Schema.parse({ ...settlement, proof });
                    const transitionPath = `/v1/deployments/environments/${f.environment.id}/deployments/${receipt.id}/transitions`;
                    const settled = await f.resourceApp.inject({ method: 'POST', url: transitionPath, payload: transition,
                        headers: await f.headers(childAuthorization, { effectActionId: 'deployments.deploy', method: 'POST',
                            path: transitionPath, body: transition }) });
                    expect(settled.statusCode).toBe(200);
                    expect(await db.deployment.findUnique({ where: { id: receipt.id } })).toMatchObject({ state: 'failed' });
                    const foreignPath = transitionPath.replace(receipt.id, crypto.randomUUID());
                    const refused = await f.resourceApp.inject({ method: 'POST', url: foreignPath, payload: transition,
                        headers: await f.headers(childAuthorization, { effectActionId: 'deployments.deploy', method: 'POST',
                            path: foreignPath, body: transition }) });
                    expect(refused.statusCode).toBe(401);
                    return { ok: true, result: response.json() };
                });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
            expect(await db.deployment.count({ where: { environmentId: f.environment.id } })).toBe(1);

            const current = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
            const domainInput = { serverId: f.serverId, environmentId: f.environment.id, domainId: crypto.randomUUID(),
                expectedRevision: current.revision, targetLinkId: f.link.id, expectedTargetLinkRevision: f.link.revision,
                requestKey: crypto.randomUUID(), content: { hostname: 'app.example.test',
                    target: { service: 'web', containerPort: 80 }, healthCheck: { path: '/', expectStatus: 200 } } };
            const restoreHttp = installAxiosFastifyAdapter({ app: f.resourceApp, origin: f.origin });
            const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
                createdAt: 1, installationId: f.machine.installationId!, publicKey: Buffer.from(f.keyPair.secretKey.slice(32)).toString('base64url'),
                privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
            try {
                const domainResult = await preparedPreviewChild(f, root, input,
                    { action: 'deployments.domains.add', role: 'template.domain:preview', input: domainInput }, async context => {
                        const child = readHostAdmittedReviewedChildV1(context);
                        if (!child?.deploymentNativeAdmission) throw new Error('Expected the real private Domain projection');
                        const authorization = context.externalActionExecutionAuthorization!;
                        const artifacts = createCredentialedAccountArtifactStore({ token: f.presentUserToken, encryption: null });
                        const content = await runWithServerHttpBaseUrl(f.origin, () => artifacts.create({
                            artifactId: createDeploymentDomainContentArtifactIdV1({ ...root.binding,
                                deploymentNativeAdmission: child.deploymentNativeAdmission!, reviewedChild: child }),
                            header: { kind: 'deployment-domain.v1', title: domainInput.content.hostname },
                            body: JSON.stringify(domainInput.content),
                            authorizationHeaders: request => f.headers(authorization, { ...request, effectActionId: 'deployments.domains.add' }),
                        }));
                        const { content: _authored, ...metadata } = domainInput;
                        const actionOperationId = crypto.randomUUID();
                        const prepared = { ...metadata, contentArtifactId: content.artifactId,
                            contentHeaderVersion: content.revision.headerVersion, contentBodyVersion: content.revision.bodyVersion };
                        const verifyJob = async (job: ReturnType<typeof DeploymentChildRpcV1Schema.parse>, expected: boolean) => {
                            const method = `${job.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
                            const requestId = crypto.randomUUID();
                            const execution = createExternalActionSourceMachineRpcExecution({ authorization, context,
                                target: root.binding.target, sourceMachineId: f.machine.id, sourceInstallationId: f.machine.installationId!,
                                effectActionId: 'deployments.domains.add', method, requestId, params: job,
                                deploymentChildRouting: projectDeploymentChildRoutingV1(job), privateKey: f.keyPair.secretKey });
                            if (!execution) throw new Error('Expected actual private Domain source packet');
                            const admitted = await verifyExternalActionMachineRpcExecution(execution, { method, requestId, params: job,
                                originalActionEnvelope: { v: 1, requestId: root.binding.requestId, target: root.binding.target, input } });
                            if (expected) expect(admitted, job.kind).toMatchObject({ deploymentChildAdmission: { routing: { kind: job.kind } } });
                            else expect(admitted).toBeNull();
                        };
                        const discovery = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'domainDiscover',
                            actionId: 'deployments.domains.add', input: prepared, machineId: f.machine.id,
                            installationId: f.machine.installationId! });
                        await verifyJob(discovery, true);
                        await verifyJob(DeploymentChildRpcV1Schema.parse({ ...discovery, installationId: crypto.randomUUID() }), false);
                        const body = { ...metadata, contentArtifactId: content.artifactId,
                            contentHeaderVersion: content.revision.headerVersion, contentBodyVersion: content.revision.bodyVersion,
                            authoredInputDigest: child.deploymentNativeAdmission.inputDigest,
                            actionOperationId, requestId: root.binding.requestId,
                            placements: [{ machineId: f.machine.id, installationId: f.machine.installationId!,
                                nativeServer: 'private', listener: 'privateOrigin', dockerEngineId: 'domain-engine' }] };
                        const path = `/v1/deployments/environments/${f.environment.id}/domains`;
                        const response = await f.resourceApp.inject({ method: 'POST', url: path, payload: body,
                            headers: await f.headers(authorization, { effectActionId: 'deployments.domains.add', method: 'POST', path, body }) });
                        expect(response.statusCode, `POST ${path} (deployments.domains.add): ${response.body}`).toBe(200);
                        const created = DeploymentDomainMutationResultV1Schema.parse(response.json());
                        if (!created.ok || !created.domain.placements?.length) throw new Error('Expected accepted Domain capture');
                        const nativeJob = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'domain', actionId: 'deployments.domains.add',
                            input: { serverId: f.serverId, environmentId: f.environment.id, domainId: domainInput.domainId },
                            machineId: f.machine.id, installationId: f.machine.installationId!,
                            expectedDomainRevision: created.domain.revision, capture: created.domain.placements[0], actionOperationId });
                        await verifyJob(nativeJob, true);
                        await verifyJob(DeploymentChildRpcV1Schema.parse({ ...nativeJob, expectedDomainRevision: created.domain.revision + 1 }), false);
                        const read = (domainId = domainInput.domainId) => readEnvironmentDomainSecretLaunchAdmissionForHost({
                            credentials: { token: f.presentUserToken, encryption: null }, serverId: f.serverId,
                            serverHttpBaseUrl: f.origin, machineId: f.machine.id, installationId: f.machine.installationId!,
                            environmentId: f.environment.id, targetLinkId: f.link.id, context,
                            signal: new AbortController().signal,
                            materialization: { kind: 'domain', domainId, expectedDomainRevision: created.domain.revision,
                                actionOperationId, capture: created.domain.placements![0]! } });
                        const facts = await read();
                        expect(facts.domainAdmission).toMatchObject({ actionOperationId,
                            controller: { machineId: f.machine.id }, target: { machineId: f.machine.id } });
                        expect(facts.grants).toEqual([]);
                        facts.release();
                        await expect(read(crypto.randomUUID())).rejects.toMatchObject({ code: 'action_forbidden' });
                        return { ok: true, result: created };
                    });
                expect(domainResult).toMatchObject({ ok: true });
            } finally { identity.mockRestore(); restoreHttp(); }
        } finally { await f.close(); }
    });

    it('confines a Backup receiver’s reviewed Setup Apply to its own Home Run storage', async () => {
        const f = await deploymentFixture();
        try {
            const keys = installationKeyPairFixture();
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true } });
            const receiver = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.account.id,
                installationId: crypto.randomUUID(), installationMlDsa65PublicKey: keys.publicKey, active: true,
                metadata: f.machine.metadata, metadataVersion: 1,
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
            const rootInput = { serverId: f.serverId, environmentId: f.environment.id,
                expectedRevision: f.environment.revision, intent: 'test' as const,
                destinationSetup: { kind: 'anotherMachine' as const, machineId: receiver.id,
                    expectedInstallationId: receiver.installationId!, receiverInputs: {} },
                configuration: { configRevision: 1, destinationRef: { pluginId: 'happier.backup.local', localId: 'open' },
                    occurrenceId: 'destination', config: { path: '/private/repository' }, credentialBindings: [],
                    sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }],
                    ownership: { environmentId: f.environment.id, prefix: 'owner-prefix' }, retention: { kind: 'keepEverything' } } };
            const root = await f.mint('deployments.backups.configure', rootInput, true);
            const admission = root.binding.deploymentNativeAdmission;
            expect(isDeploymentBackupConfigureNativeAdmissionV1(admission)).toBe(true);
            const child = BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply;
            const setup = { homeId: f.serverId, machineId: receiver.id,
                sources: [{ kind: 'direct', setup: {} }] };
            const params = { homeId: f.serverId, machineId: receiver.id,
                targets: [{ ...setup, desiredRevision: 0, recipePlans: [] }] };
            const reviewedChild = { actionId: child.action, role: child.role,
                inputDigest: computeActionInputApprovalDigestV1(child.action, params) };
            const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root,
                credentials: encodeStoredCredentials({ token: f.presentUserToken, encryption: null }),
                ...installationRecipientFixture(keys), randomBytes: nacl.randomBytes,
                purpose: { kind: 'machine_rpc', method: child.action, params, reviewedChild,
                    recipient: { machineId: receiver.id, installationId: receiver.installationId! } } });
            const signed = { effectActionId: child.action, target: root.binding.target,
                installationId: root.binding.installationId, reviewedChild };
            const method = `${receiver.id}:${child.action}`;
            const requestId = crypto.randomUUID();
            const originalActionEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1,
                requestId: root.binding.requestId, target: root.binding.target, input: rootInput });
            const packet = { method, requestId, params, originalActionEnvelope, externalActionExecution: { v: 1 as const, authorization, ...signed,
                machineSignature: signExternalActionMachineRpcRequestV1({ ...signed, authorizationToken: root.token,
                    requesterAccountContext: authorization.requesterAccountContext, event: SOCKET_RPC_EVENTS.CALL,
                    method, requestId, params, privateKey: f.keyPair.secretKey }) } };
            expect(await verifyExternalActionMachineRpcExecution(packet.externalActionExecution,
                { method, requestId, params, originalActionEnvelope })).not.toBeNull();
            const runId = deriveBackupReceiverSetupRunIdV1(root.binding, reviewedChild);
            if (!runId) throw new Error('Expected the reviewed Setup Run identity');
            const path = '/v3/automations/runs/workflow-storage';
            const get = { operation: 'get', runId, publisherMachineId: receiver.id };
            const send = (body: unknown, options?: { path?: string; privateKey?: Uint8Array; installationId?: string }) => {
                const url = options?.path ?? path;
                return f.resourceApp.inject({ method: 'POST', url,
                    headers: createExternalActionAuthorizedRequestHeaders({ authorization, target: signed.target, effectActionId: signed.effectActionId,
                        installationId: options?.installationId ?? receiver.installationId!,
                        privateKey: options?.privateKey ?? keys.secretKey,
                        method: 'POST', path: url, body, deploymentChildExecution: packet }), payload: body });
            };
            const first = await send(get);
            expect(first.statusCode, first.body).toBe(404);
            expect(first.json()).toEqual({ error: 'run_not_found' });
            expect((await send({ ...get, runId: crypto.randomUUID() })).statusCode).toBe(401);
            expect((await send({ ...get, publisherMachineId: f.machine.id })).statusCode).toBe(401);
            expect((await send(get, { installationId: f.machine.installationId!, privateKey: f.keyPair.secretKey })).statusCode).toBe(401);
            expect((await send({ ...get, operation: 'cancel', expectedRevision: 0 })).statusCode).toBe(401);
            expect((await send({ machineId: receiver.id },
                { path: `/v3/automations/runs/${runId}/requester-custody-unavailable` })).statusCode).toBe(401);
            const invocationId = crypto.randomUUID();
            const failureCode = 'workflow_step_timeout';
            const parentRecordId = crypto.randomUUID();
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: f.account.id, runId,
                    recordId: invocationId, sequence: '1', parentRecordId, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'setup-0', scope: [] },
                    blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocationId, reason: { code: failureCode } },
            }));
            const detail = { ...get, operation: 'invocations.get', invocationId };
            const retainedRun = {
                originKind: 'direct', causeKind: null, workflowAcceptedSnapshotEnvelope: '{}',
                workflowCustodyState: 'pending' as const, scheduledAt: new Date(), dueAt: new Date(),
                assignments: { create: { machineId: receiver.id, admittedMachineInstallationId: receiver.installationId } },
            };
            const otherAccount = await db.account.create({ data: { publicKey: crypto.randomUUID() } });
            await db.automationRun.create({ data: { ...retainedRun, id: runId, accountId: otherAccount.id, linkedAccountId: otherAccount.id } });
            try {
                expect((await send(get)).statusCode).toBe(401);
                expect((await send(detail)).statusCode).toBe(401);
            } finally {
                await db.account.delete({ where: { id: otherAccount.id } });
            }

            // Re-enter with the original signed Setup after the failed step has settled.
            await db.automationRun.create({ data: { ...retainedRun, id: runId, accountId: f.account.id, linkedAccountId: f.account.id,
                state: 'interrupted', errorCode: failureCode, workflowInvocations: { create: {
                    id: invocationId, sequence: 1n, parentRecordId, memberOrdinal: 0n, lifecycle: 'failed', contentEnvelope,
                } } } });
            const otherRun = await db.automationRun.create({ data: { ...retainedRun, accountId: f.account.id, linkedAccountId: f.account.id } });
            const reentered = await send({ ...get, projection: 'revision' });
            expect(reentered.statusCode, reentered.body).toBe(200);
            expect(reentered.json()).toMatchObject({ run: { state: 'interrupted' } });
            const listed = await send({ ...get, operation: 'invocations.list', lifecycles: ['failed'],
                progressEnvelopes: true, pageByteLimit: 4096 });
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json()).toMatchObject({ invocations: [{ id: invocationId, runId, lifecycle: 'failed' }],
                progressEnvelopesByInvocationId: { [invocationId]: contentEnvelope } });
            expect((await send({ ...detail, runId: otherRun.id })).statusCode).toBe(401);

            const opened = await send(detail);
            expect(opened.statusCode, opened.body).toBe(200);
            expect(opened.json()).toMatchObject({
                invocation: { index: { id: invocationId, runId, lifecycle: 'failed' }, contentEnvelope },
                keyCensus: { ownerAccountId: f.account.id, encryptionMode: 'plain' },
            });
            const missing = await send({ ...detail, invocationId: crypto.randomUUID() });
            expect(missing.statusCode, missing.body).toBe(404);
            expect(missing.json()).toEqual({ error: 'run_not_found' });
            await db.machine.update({ where: { id: receiver.id }, data: { revokedAt: new Date() } });
            expect((await send(get)).statusCode).toBe(401);
        } finally { await f.close(); }
    });

    it('spends the spawn-reviewed Setup Apply child on its combined Run HTTP storage', async () => {
        const f = await deploymentFixture();
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true } });
            const setup = { homeId: f.serverId, machineId: f.machine.id, sources: [{ kind: 'direct', setup: {} }] };
            const input = getActionSpec('session.spawn_new').inputSchema.parse({
                executionTarget: { serverId: f.serverId, machineId: f.machine.id }, directory: { kind: 'managed' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                machineSetupPlanInput: setup });
            const root = await f.root('session.spawn_new', input);
            const applyInput = { homeId: f.serverId, machineId: f.machine.id,
                targets: [{ ...setup, desiredRevision: 0, recipePlans: [] }] };
            const apply = await f.preparedChild(root, input,
                { ...SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.apply, input: applyInput }, async context => {
                    const child = readHostAdmittedReviewedChildV1(context);
                    if (!child) throw new Error('Expected the actual Setup child');
                    const runId = deriveMachineSetupCombinedRunIdV1({ homeId: f.serverId,
                        accountId: f.account.id, requestId: root.binding.requestId, reviewedChild: child });
                    const restoreHttp = installAxiosFastifyAdapter({ app: f.resourceApp, origin: f.origin });
                    const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
                        createdAt: 1, installationId: f.machine.installationId!, publicKey: Buffer.from(f.keyPair.secretKey.slice(32)).toString('base64url'),
                        privateKey: Buffer.from(f.keyPair.secretKey).toString('base64url') });
                    try {
                        const read = async (selectedRunId: string) => {
                            const body = { operation: 'get', runId: selectedRunId, publisherMachineId: f.machine.id };
                            const headers = await f.headers(context.externalActionExecutionAuthorization!, {
                                effectActionId: 'machines.setup.apply', method: 'POST', path: '/v3/automations/runs/workflow-storage', body });
                            const storage = createWorkflowRunStorageClient({ token: f.presentUserToken, machineId: f.machine.id,
                                serverHttpBaseUrl: f.origin, resolveAuthorizationHeaders: () => headers });
                            return storage.execute({ operation: 'get', runId: selectedRunId }, { publisherMachineId: f.machine.id });
                        };
                        // The derived Run has not been created. Its storage owner answers
                        // not-found after authorization; an unrelated address is refused earlier.
                        await expect(read(runId)).rejects.toMatchObject({ response: { status: 404, data: { error: 'run_not_found' } } });
                        await expect(read(crypto.randomUUID())).rejects.toMatchObject({ response: { status: 401 } });
                    } finally { identity.mockRestore(); restoreHttp(); }
                    return { ok: true, result: { operationId: runId, runId } };
                }, undefined, { machineSetupPlan: async () => ({ desiredRevision: 0,
                    sources: setup.sources, exclusions: [], support: [], recipePlans: [] }) });
            expect(apply).toMatchObject({ ok: true });
        } finally { await f.close(); }
    });
});
