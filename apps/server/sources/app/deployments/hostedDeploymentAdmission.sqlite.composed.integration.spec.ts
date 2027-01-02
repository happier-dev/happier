import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { signExternalActionMachineRequestV1, signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi, beforeEach } from 'vitest';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { BROKER_JOBS_PATH_V1, BrokerJobV1Schema, createBrokerPressSigningInputV1, type BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { isPlainArtifactDataKeyBytes, openArtifactStoredContentBytes, storePlainArtifactDbBytes } from '@/app/artifacts/artifactStoredContent';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { allowRealServerSocketBoundary, configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';

// Only the installed App signs for the private service.
vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});
vi.mock('socket.io-client', async original =>
    (await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

const { nativeSecureStore, asyncStorage } = vi.hoisted(() => ({
    nativeSecureStore: new Map<string, string>(), asyncStorage: new Map<string, string>(),
}));
vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => nativeSecureStore.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { nativeSecureStore.set(key, value); },
    deleteItemAsync: async (key: string) => { nativeSecureStore.delete(key); },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
    default: {
        getItem: async (key: string) => asyncStorage.get(key) ?? null,
        setItem: async (key: string, value: string) => { asyncStorage.set(key, value); },
        removeItem: async (key: string) => { asyncStorage.delete(key); },
    },
}));
import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainMachineStoredContent,
  DeploymentEnvironmentCreateResultV1Schema,
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  DeploymentReceiptResultV1Schema,
  createActionExecutor,
  decodePlainArtifactStoredContent,
  encodePlainArtifactStoredContent,
  sealEncryptedDataKeyEnvelopeV1,
  sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import { createDeploymentVariableBindingV1, createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { captureDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { DeploymentContentV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { createDeploymentReadControllerV1, projectDeploymentReceiptUrlFactsV1, readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1, SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, DeploymentTargetCheckResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1,
    DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1, PrivateBrokerEffectResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import type { DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  type ActionExecutorContext,
} from '@happier-dev/protocol/actions';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';

import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createCliApprovalsArtifactStore } from '../../../../cli/src/session/actions/approvals/artifactStore';
import { createCliDeploymentActionDeps } from '../../../../cli/src/deployments/createCliDeploymentActionDeps';
import { createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';
import { readDeploymentReceipt } from './deploymentReadService';
import { claimHostedDeploymentInTx, settleHostedDeploymentInTx } from './deploymentService';
import { registerTeamRoutes } from '../teams/registerTeamRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { startSocket } from '@/app/api/socket';
import { createHappierSocket } from '@happier-dev/sync-client/socket/createHappierSocket';
import { buildCurrentCliClientCompatibilitySocketAuth } from '../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { SESSION_RUNTIME_ACTIVITY_CLOSE_EVENT, SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT,
    SessionRuntimeActivityCloseAckSchema, SessionRuntimeActivitySnapshotAckSchema } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { resolveCliAccountContentStorageContext } from '../../../../cli/src/api/client/accountKvJsonTransport';
import { projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { registerSessionDeleteRoute } from '@/app/api/routes/session/registerSessionDeleteRoute';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { registerAccountSignInRoutes } from '@/app/api/routes/auth/registerAccountSignInRoutes';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, AccountSignInForOtherComputerOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { fetchAccountProfile } from '../../../../cli/src/api/accountProfile';
import { createCliActionAutomationPortV1 } from '../../../../cli/src/api/actionAutomations';
import { resolveAvailableAccountSettings } from '../../../../cli/src/settings/accountSettings/resolveAvailableAccountSettings';
import { prepareExternalActionRequesterAccountAuthorizationResult,
    verifyExternalActionExecutionAuthorizationCurrent } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createResourceDataKey } from '../../../../cli/src/api/encryption/resourceDataKey';
import { buildSessionMetadataEnvelopeFields } from '../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readOrCreateInstallationIdentity } from '../../../../cli/src/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '../../../../cli/src/daemon/externalActions/approvalExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness } from '../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { readArtifactForCallerInTx } from '@/app/artifacts/artifactAccessService';
import { recordAdmittedBrokerHostedPush } from '@/app/deployments/deploymentService';
import { createHostedDeploymentStoredContentInTx, readPlainDeploymentEnvironmentContentInTx, readPlainDeploymentTargetLinkContentInTx } from '@/app/deployments/deploymentStoredContent';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { countAccountManagedServersInTx } from '@/app/plans/accountPlanEntitlement';
import { createProjectSourceInTx, deleteProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { readHostedDeploymentReceipt, readHostedProviderDeploymentId } from './deploymentHostedOperation';
import { startDeploymentWorker } from '@/app/workers/deploymentWorker';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { provisionHomeGscConsent } from '@/app/growth/homeGscConsent.testkit';
import { registerPluginWebhookIngressRoute } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute';
import { createInitialPluginWebhookCredentialV1 } from '@/app/plugins/webhooks/credentialStore';
import { seedCurrentTarget } from '@/app/plugins/webhooks/deliveryStore.testkit';
import { executeManagedRepairAction } from '@/app/machines/managed/managedRepairActions';
import { prepareSignedManagedRepairSetupFixture } from '@/app/machines/managed/managedRepairSetup.testkit';
import { managedServerEnrollmentKey } from '@/app/plans/accountPlanEntitlement';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import * as ssh from '@happier-dev/cli-common/ssh';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createBrokerTestAccount, createBrokerTestDatabase } from './privateBroker/privateBroker.testFixture';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import * as installationStore from '../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '../../../../cli/src/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const serverId = `srv_${'a'.repeat(32)}`;
const sha = 'a'.repeat(40);
const gitRepository = { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' };
const connectedAccount = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'selected' };
const pluginId = 'happier.deploy.vercel';
const futureEnvironmentSettings = { scheduling: [null, { enabled: true }] };

async function seedFuturePlainEnvironmentField(actorAccountId: string,
    owner: Parameters<typeof readPlainDeploymentEnvironmentContentInTx>[2],
    environment: Parameters<typeof readPlainDeploymentEnvironmentContentInTx>[3],
    authentication?: Parameters<typeof readPlainDeploymentEnvironmentContentInTx>[5],
) {
    const opened = await inTx(tx => readPlainDeploymentEnvironmentContentInTx(tx, actorAccountId, owner, environment, undefined, authentication));
    if (!opened.ok || !opened.content || !environment.contentArtifactId) throw new Error('Expected the plain Environment fixture');
    const body = storePlainArtifactDbBytes({ owner, artifactId: environment.contentArtifactId, field: 'body',
        content: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({
            ...opened.content, futureSettings: futureEnvironmentSettings,
        }) })) });
    if (!body) throw new Error('Expected the stored Environment body');
    await db.artifact.update({ where: { id: environment.contentArtifactId }, data: { body } });
}

async function storeArtifact(accountId: string, kind: string, content: object, recipient?: Readonly<{ contentRoot: Uint8Array; bindingFingerprint: string }>) {
    const key = nacl.randomBytes(32);
    const header = { kind, title: 'Hosted Git deployment' };
    const body = { body: JSON.stringify(content) };
    const artifact = await createArtifact({
        actorUserId: accountId, artifactId: randomUUID(), kind: `v1:other:${kind}`,
        header: recipient ? new Uint8Array(await sealSessionDataKeyBundleV0(header, key)) : privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
        body: recipient ? new Uint8Array(await sealSessionDataKeyBundleV0(body, key)) : privacyKit.decodeBase64(encodePlainArtifactStoredContent(body)),
        ...(recipient ? { expectedOwnerContentPublicKeyFingerprint: recipient.bindingFingerprint } : {}),
        dataEncryptionKey: recipient
            ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'self', dataKey: key, contentRoot: recipient.contentRoot, randomBytes: nacl.randomBytes })
            : privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    });
    if (!artifact.ok) throw new Error(artifact.error);
    return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
}

async function storeCredential(accountId: string, consent = true) {
    const id = randomUUID();
    await db.savedSecretResource.create({ data: {
        id, ownerAccountId: accountId, displayName: 'Vercel', kind: 'token', encryptionMode: 'plain', revision: 1,
        storedContent: encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', id, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Vercel', kind: 'token', value: 'provider-fixture-token',
                hostedWorkerConsents: consent ? [{ service: 'always_on', purpose: 'api_deploy' }] : [] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        }),
    } });
    return { resourceId: id, resourceRevision: 1 };
}

function vercelProjectServingTarget(deploymentId: string | undefined) {
    return deploymentId === undefined ? {} : { targets: { production: { id: deploymentId, aliasAssigned: true } } };
}

async function createHostedDeploymentFixture(encryptionMode: 'plain' | 'e2ee' = 'plain', recoverySecret?: Uint8Array,
    providerToken = 'provider-fixture-token',
) {
    const recipientKey = recoverySecret ? nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey
        : encryptionMode === 'e2ee' ? nacl.box.keyPair().publicKey : undefined;
    const signing = recoverySecret ? nacl.sign.keyPair.fromSeed(recoverySecret) : undefined;
    const account = await db.account.create({ data: { encryptionMode,
        ...(recipientKey ? createSignedAccountContentBinding(recipientKey, signing) : {}) } });
    const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
    const credential = await storeCredential(account.id);
    const foreignCredential = await storeCredential(stranger.id);
    const source = await inTx(tx => createProjectSourceInTx(tx, account.id, {
        serverId, requestKey: randomUUID(), name: 'Hosted Git deployment', audience: [],
        repository: {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'example/backend', defaultBranch: 'main' }, protocol: 'https',
        },
    }));
    if (!source.ok) throw new Error(source.error);
    const person = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user',
        ...(recoverySecret ? { signIn: 'new' } : {}) });
    const other = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
    const agent = await createAccountTokenForTests(account.id, { kind: 'terminal', authority: 'account_automation' });
    const foreignAgent = await createAccountTokenForTests(stranger.id, { kind: 'terminal', authority: 'account_automation' });
    expect(await db.machine.count()).toBe(0);
    let nextProviderDeploymentId = 'dpl_exact';
    let lastRolledBackDeploymentId: string | undefined;
    let servingDeploymentId: string | undefined;
    const provider = vi.fn<typeof fetch>(async (url, init) => {
        const target = new URL(String(url));
        expect(target.origin).toBe('https://api.vercel.com');
        expect(target.searchParams.get('teamId')).toBe('team_exact');
        expect(init?.redirect).toBe('error');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${providerToken}`);
        if (target.pathname === '/v13/deployments') {
            expect(init?.method).toBe('POST');
            expect(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array))).toMatchObject({ project: 'prj_exact', gitSource: { sha } });
            servingDeploymentId = nextProviderDeploymentId;
            return Response.json({ id: servingDeploymentId, projectId: 'prj_exact', name: 'fixture', target: 'production', readyState: 'READY', aliasAssigned: true, alias: ['fixture.vercel.app'], url: 'fixture-deployment.vercel.app' });
        }
        if (target.pathname === '/v1/projects/prj_exact/rollback/dpl_exact') {
            expect(init?.method).toBe('POST');
            lastRolledBackDeploymentId = 'dpl_exact';
            servingDeploymentId = lastRolledBackDeploymentId;
            return new Response(null, { status: 201 });
        }
        expect(target.pathname).toBe('/v9/projects/prj_exact');
        expect(init?.method).toBe('GET');
        return Response.json({ id: 'prj_exact', accountId: 'team_exact',
            ...vercelProjectServingTarget(servingDeploymentId),
            ...(lastRolledBackDeploymentId
                ? { lastAliasRequest: { type: 'rollback', toDeploymentId: lastRolledBackDeploymentId, jobStatus: 'succeeded' } }
                : {}) });
    });
    return { account, stranger, foreignCredential, source, person, other, agent, foreignAgent, provider, credential,
        setNextProviderDeploymentId: (id: string) => { nextProviderDeploymentId = id; } };
}

function hostedDeploymentRoutes(app: Parameters<typeof registerDeploymentRoutes>[0]) {
    registerDeploymentRoutes(app);
    registerHomeBrokerRoutes(app);
    artifactsRoutes(app);
    accountRoutes(app);
    registerAccountSignInRoutes(app);
    featuresRoutes(app);
    registerAuthPingRoute(app);
    if (!app.hasDecorator('disconnectAccountSockets')) app.decorate('disconnectAccountSockets', () => {});
    registerAccountErasureRoute(app);
    registerExternalActionRoutes(app);
    registerAutomationActionIndexRoutes(app);
    machinesRoutes(app);
    registerSessionCreateOrLoadRoute(app);
}

function bindHostedDeploymentFixture(app: Parameters<typeof registerDeploymentRoutes>[0], fixture: Awaited<ReturnType<typeof createHostedDeploymentFixture>>) {
    const { account, source, person, agent, credential } = fixture;
    const post = (url: string, payload: object, bearer = person, authorityCeiling?: 'account_automation') => app.inject({
        method: 'POST', url, headers: { authorization: `Bearer ${bearer}`,
            ...(authorityCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: authorityCeiling } : {}) }, payload,
    });
    const environmentPayload = async (projectSourceId: string, recipient?: Parameters<typeof storeArtifact>[3]) => ({
        serverId, requestKey: randomUUID(), projectSourceId, purpose: 'standard',
        protection: 'nonProduction', deployerMode: 'managers',
        ...await storeArtifact(account.id, 'deployment-environment.v1', createDeploymentEnvironmentDetailV1().content, recipient),
    });
    const postEnvironment = async (projectSourceId: string, agentInitiated = false) => await post('/v1/deployments/environments', {
        ...await environmentPayload(projectSourceId), controllerMachineId: null,
    }, agentInitiated ? agent : person, agentInitiated ? 'account_automation' : undefined);
    async function createEnvironment() {
        const response = await post('/v1/deployments/environments', { serverId, projectSourceId: source.source.id, requestKey: randomUUID(),
            controllerMachineId: null, name: 'Hosted Git deployment', purpose: 'standard', protection: 'nonProduction',
            deployerMode: 'managers', definition: { from: 'repository', ref: 'main' } });
        expect(response.statusCode, response.body).toBe(200);
        const body = DeploymentEnvironmentCreateResultV1Schema.parse(response.json());
        if (!body.ok) throw new Error(body.error);
        return body;
    }
    const targetContent = {
        credentialPrincipal: { kind: 'account', accountId: account.id,
            purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
            target: { kind: 'account', account: connectedAccount } },
        providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
        repositoryAccess: { status: 'ready', repository: gitRepository },
        preparedNative: { projectName: 'fixture', gitSource: { type: 'github', repoId: '123' } },
    };
    async function linkTarget(placement: { pluginId: string; sourceMethod: 'gitIntegration' | 'upload'; machineId?: string; prepared?: DeploymentTargetLinkProviderContentV1; includeHostedBrokerEntry?: true; environment?: Awaited<ReturnType<typeof createEnvironment>> }, agentInitiated = false) {
        const env = placement.environment ?? await createEnvironment();
        const path = `/v1/deployments/environments/${env.environmentId}`;
        const link = { ...(placement.prepared ?? targetContent), sourceMethod: placement.sourceMethod };
        const linked = await post(`${path}/targets`, {
            serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
            role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
            ...(placement.machineId ? { machineId: placement.machineId, installationId: 'installation' } : {}),
            source: { kind: 'plugin', contribution: { pluginId: placement.pluginId, localId: 'runtime' } },
            ...(placement.prepared && !placement.machineId ? { hostedProvider: { t: 'plain', v: link },
                ...(placement.includeHostedBrokerEntry ? { includeHostedBrokerEntry: true } : {}) }
                : await storeArtifact(account.id, 'deployment-target-link.v1', link)),
        }, agentInitiated ? agent : person, agentInitiated ? 'account_automation' : undefined);
        return { env, path, linked };
    }
    function storeReceipt(targetLinkRevision: number, prepared?: DeploymentTargetLinkProviderContentV1) {
        return storeArtifact(account.id, 'deployment-receipt.v1', {
            sourceMethod: 'gitIntegration',
            sourceIntent: { kind: 'repository', projectSourceId: source.source.id, sourceRevision: source.source.revision, sha },
            machines: [], images: [], machineResults: [], steps: [],
            platform: { ...(prepared ?? targetContent), sourceMethod: 'gitIntegration', targetLinkRevision,
                observation: { v: 1, state: 'queued', observedAtMs: Date.now() } },
        });
    }
    async function prepare(prepared?: DeploymentTargetLinkProviderContentV1) {
        const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared });
        expect(linked.statusCode, linked.body).toBe(200);
        const body = linked.json<{ targetLinkId: string; targetLinkRevision: number; revision: number }>();
        return { path, input: { serverId, environmentId: env.environmentId, expectedRevision: body.revision,
            targetLinkId: body.targetLinkId, expectedTargetLinkRevision: body.targetLinkRevision,
            requestKey: randomUUID(), actionOperationId: randomUUID(), ...await storeReceipt(body.targetLinkRevision, prepared),
            hostedCredential: credential } };
    }
    async function prepareBrokerWorker() {
        const hostedCredential = { resourceId: 'broker:vercel', resourceRevision: 1 };
        const brokerId = 'private-broker';
        const { signEffect } = await createBrokerTestAccount({ homeId: serverId, accountId: account.id });
        const providerEnvironment = { kind: 'native', selection: { kind: 'production' } } as const;
        const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: {
            ...targetContent, sourceMethod: 'gitIntegration', providerEnvironment,
            credentialPrincipal: { kind: 'account', accountId: account.id,
                purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                target: { kind: 'hosted', hostedCredential } },
        } });
        expect(linked.statusCode, linked.body).toBe(200);
        const { targetLinkId, targetLinkRevision } = linked.json<{ targetLinkId: string; targetLinkRevision: number }>();
        const buildIntent = async () => ({ serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, commitSha: sha,
            brokerEffect: await signEffect({ ...hostedCredential, brokerId, homeId: serverId, accountId: account.id,
                tenantId: 'tenant', projectId: 'project', projectSourceId: source.source.id, sourceRevision: source.source.revision,
                repository: { ...gitRepository, kind: 'github' }, providerAccountId: 'team_exact', providerProjectId: 'prj_exact',
                providerEnvironment, environmentId: env.environmentId, targetLinkId, expectedTargetLinkRevision: targetLinkRevision,
                operation: 'vercel.deploy', operationId: randomUUID(), commitSha: sha, issuedAt: Date.now(), expiresAt: Date.now() + 60_000,
            }),
        });
        const privateOrigin = 'https://private-broker.invalid';
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', privateOrigin);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', randomBytes(32).toString('base64url'));
        // These tests isolate the Home worker lifecycle at its HTTPS boundary.
        const brokerTransport = vi.fn<typeof fetch>(async url => {
            expect(String(url)).toBe(`${privateOrigin}${DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1}`);
            return Response.json({ ok: true, environmentId: env.environmentId,
                result: { v: 1, state: 'succeeded', providerDeploymentId: 'dpl_exact', observedAtMs: Date.now() } });
        });
        vi.stubGlobal('fetch', brokerTransport);
        return { path, buildIntent, brokerTransport };
    }
    return { ...fixture, app, post, environmentPayload, postEnvironment, createEnvironment, linkTarget, targetContent, storeReceipt, prepare, prepareBrokerWorker };
}

function captureRequestClose(reply: FastifyReply): () => void {
    // Exercise route cancellation without closing inject's in-process reply transport.
    const transportListeners = new Set(reply.raw.rawListeners('close'));
    return () => {
        for (const listener of reply.raw.rawListeners('close')) {
            if (!transportListeners.has(listener)) Reflect.apply(listener, reply.raw, []);
        }
    };
}

async function withHostedDeploymentFixture(verify: (fixture: ReturnType<typeof bindHostedDeploymentFixture>) => Promise<void>,
    encryptionMode?: 'plain' | 'e2ee',
    recoverySecret?: Uint8Array,
    runLiveSocket = false,
    providerToken?: string,
    configureApp?: (app: Parameters<typeof hostedDeploymentRoutes>[0]) => void,
) {
    const fixture = await createHostedDeploymentFixture(encryptionMode, recoverySecret, providerToken);
    let closeSocket: ReturnType<typeof startSocket> | undefined;
    await withAuthenticatedTestApp(app => {
        if (runLiveSocket) closeSocket = startSocket(app);
        configureApp?.(app);
        hostedDeploymentRoutes(app);
    }, async app => {
        try {
            await verify(bindHostedDeploymentFixture(app, fixture));
        } finally {
            await closeSocket?.();
        }
    }, { authentication: 'real' });
}

const normalEnvironment = { kind: 'native', selection: { kind: 'production' } };
const vercel = {
    target: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
    fields: { providerAccountId: 'team_exact', projectId: 'prj_exact', providerEnvironment: normalEnvironment },
};
const apiTargets = [
    { ...vercel, kind: 'vercel', origin: 'https://api.vercel.com', resourceId: 'prj_exact', method: 'GET', calls: 2,
        respond: (path: string) => path === '/v9/projects/prj_exact'
            ? { id: 'prj_exact', accountId: 'team_exact', name: 'backend', link: {
                type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' } }
            : { repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'backend' }] } },
    { kind: 'railway', target: { pluginId: 'happier.deploy.railway', localId: 'runtime' },
        fields: { providerAccountId: 'project', providerEnvironment: { kind: 'native', selection: {
            projectId: 'project', environmentId: 'environment', serviceId: 'service' } } },
        origin: 'https://backboard.railway.com', resourceId: 'service', method: 'POST', calls: 1,
        respond: () => ({ data: { serviceInstance: { serviceId: 'service', environmentId: 'environment',
            serviceName: 'backend', service: { projectId: 'project' }, source: { repo: 'example/backend' } },
        gitHubRepoAccessAvailable: { hasAccess: true } } }) },
    { kind: 'cloudflare-workers', target: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' },
        fields: { providerAccountId: 'a'.repeat(32), providerEnvironment: { kind: 'native', selection: {
            kind: 'script', scriptName: 'backend', workerTag: 'b'.repeat(32) } } },
        origin: 'https://api.cloudflare.com', resourceId: 'b'.repeat(32), method: 'GET', calls: 2,
        respond: (path: string) => ({ success: true, result: path.endsWith('/triggers') ? [
            { trigger_uuid: 'trigger-selected', external_script_id: 'b'.repeat(32),
                repo_connection: { provider_type: 'github', provider_account_name: 'example', repo_name: 'backend', repo_id: '123' } },
        ] : { id: 'b'.repeat(32), name: 'backend' } }) },
    { kind: 'cloudflare-pages', target: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' },
        fields: { providerAccountId: 'cf_account', providerEnvironment: normalEnvironment, preparedNative: { projectName: 'backend' } },
        origin: 'https://api.cloudflare.com', resourceId: 'cf_project', method: 'GET', calls: 1,
        respond: () => ({ success: true, result: { id: 'cf_project', name: 'backend', production_branch: 'main',
            source: { type: 'github', config: { owner: 'example', repo_name: 'backend' } } } }) },
] as const;

describe('hosted deployment admission', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-hosted-deployment-admission-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    }, 180_000);

    afterAll(async () => { if (harness) await harness.close(); });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it.each([
        { press: 'Save', sourceKind: 'value', mode: 'plain' },
        { press: 'Save', sourceKind: 'saved secret', mode: 'plain' },
        { press: 'Send to platform', sourceKind: 'value', mode: 'plain' },
        { press: 'Send to platform', sourceKind: 'saved secret', mode: 'plain' },
        { press: 'Save', sourceKind: 'value', mode: 'e2ee' },
        { press: 'Save', sourceKind: 'saved secret', mode: 'e2ee' },
    ] as const)('handles a Vercel Build variable without a computer via $press ($sourceKind, $mode)', async ({ press, sourceKind, mode }) => {
        const recoverySecret = mode === 'e2ee' ? randomBytes(32) : undefined;
        await withHostedDeploymentFixture(async ({ account, source, app, post, createEnvironment, linkTarget, credential, targetContent, provider, other, environmentPayload }) => {
            let environment;
            if (recoverySecret) {
                const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
                const { enrollE2eeFixtureAccount } = await import('@/testkit/accountEncryption');
                await enrollE2eeFixtureAccount(account.id, recoverySecret);
                const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.id]))).get(account.id);
                if (!recipient) throw new Error('Expected the enrolled Account recipient');
                const response = await post('/v1/deployments/environments', {
                    ...await environmentPayload(source.source.id, { contentRoot: deriveAccountContentRootV2(recoverySecret),
                        bindingFingerprint: recipient.recipient.bindingFingerprint }), controllerMachineId: null,
                });
                expect(response.statusCode, response.body).toBe(200);
                environment = DeploymentEnvironmentCreateResultV1Schema.parse(response.json());
                if (!environment.ok) throw new Error(environment.error);
            } else environment = await createEnvironment();
            const path = `/v1/deployments/environments/${environment.environmentId}`;
            const name = 'BUILD_MODE';
            const value = sourceKind === 'value' ? 'release' : 'fixture-build-secret';
            let binding = createDeploymentVariableBindingV1({ name, phase: 'build', source: { kind: 'value', value } });
            if (sourceKind === 'saved secret') {
                const resourceId = randomUUID();
                const content = { v: 1 as const, name, kind: 'token' as const, value };
                const { sealSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
                const { sealResourceRecipientEnvelopeFixture } = await import('@/testkit/accountEncryption');
                const resourceDataKey = randomBytes(32);
                const storedContent = mode === 'e2ee'
                    ? sealSavedSecretResourceStoredContentV1({ mode, resourceId, content, resourceDataKey, randomBytes })
                    : sealSavedSecretResourceStoredContentV1({ mode, resourceId, content });
                const saved = await post('/v1/account/saved-secrets/resources', {
                    resourceId, kind: 'token', encryptionMode: mode, storedContent,
                    ...(mode === 'e2ee' ? { keyEnvelopes: [
                        await sealResourceRecipientEnvelopeFixture(account.id, 'saved-secret', resourceDataKey),
                    ] } : { displayName: name }),
                });
                expect(saved.statusCode, saved.body).toBe(200);
                const { revision: resourceRevision } = saved.json<{ revision: number }>();
                binding = createDeploymentSecretVariableBindingV1({ name, phase: 'build', resourceId, resourceRevision });
            }
            const sending = press === 'Send to platform';
            let revision = environment.revision;
            if (sending) {
                // A variable saved before first linking is the input to W104's empty-patch send.
                const header = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.environmentId } });
                const artifact = await inTx(tx => readArtifactForCallerInTx(tx, {
                    actorAccountId: account.id, artifactId: header.contentArtifactId,
                }));
                if (!artifact.ok) throw new Error(artifact.error);
                const { body } = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(artifact.artifact.body));
                const content = DeploymentEnvironmentContentV1Schema.parse(JSON.parse(body));
                const saved = await post(path + '/bindings', {
                    serverId, environmentId: environment.environmentId, expectedRevision: revision, grants: [],
                    ...await storeArtifact(account.id, 'deployment-environment.v1', { ...content, bindings: [binding] }),
                    referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1([binding]),
                });
                expect(saved.statusCode, saved.body).toBe(200);
                revision = saved.json<{ revision: number }>().revision;
            }
            const { linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', environment: { ...environment, revision },
                prepared: { ...targetContent, sourceMethod: 'gitIntegration', credentialPrincipal: {
                    ...targetContent.credentialPrincipal, target: { kind: 'hosted', hostedCredential: credential },
                } },
            });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId, revision: linkedRevision } = linked.json<{ targetLinkId: string; revision: number }>();
            revision = linkedRevision;
            const environmentOwner = { kind: 'account', accountId: account.id } as const;
            const futureTargetLinkField = { schedules: [null, { enabled: true }] };
            const authentication = {};
            if (mode === 'plain') {
                await seedFuturePlainEnvironmentField(account.id, environmentOwner,
                    await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.environmentId } }));
                const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                const opened = await inTx(tx => readPlainDeploymentTargetLinkContentInTx(tx, account.id, environmentOwner, link, authentication));
                if (!opened.ok || !opened.content || !link.contentArtifactId) throw new Error('Expected the plain target link fixture');
                const body = storePlainArtifactDbBytes({ owner: environmentOwner, artifactId: link.contentArtifactId, field: 'body',
                    content: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({
                        ...opened.content, futureTargetLinkField,
                    }) })) });
                if (!body) throw new Error('Expected the stored target link body');
                await db.artifact.update({ where: { id: link.contentArtifactId }, data: { body } });
            }
            expect(await db.machine.count()).toBe(0);

            const vendorWrites: string[] = [];
            const vendorRows = new Map<string, { key: string; value: string; type: string; id: string; target: string[]; updatedAt: number }>();
            let currentProviderRevision = 0;
            let deploySawValue: string | undefined;
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
                const address = new URL(String(url));
                const variablesPath = '/v10/projects/prj_exact/env';
                if (address.pathname === '/v13/deployments') deploySawValue = vendorRows.get(name)?.value;
                const variableItemPath = '/v9/projects/prj_exact/env/';
                if (address.pathname !== variablesPath && !address.pathname.startsWith(variableItemPath)) return provider(url, init);
                expect(address.origin).toBe('https://api.vercel.com');
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-fixture-token');
                if (init?.method === 'GET') return Response.json({ envs: [...vendorRows.values()] });
                vendorWrites.push(`${init?.method} ${address.pathname}`);
                if (init?.method === 'DELETE') {
                    vendorRows.delete(address.pathname.slice(variableItemPath.length));
                    return new Response(null, { status: 204 });
                }
                const body = typeof init?.body === 'string' ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
                type VariableWrite = { key: string; value: string; type: string; target: string[] };
                const parsed = JSON.parse(body) as VariableWrite | VariableWrite[];
                const batch = Array.isArray(parsed) ? parsed : [parsed];
                const created = [];
                const failed = [];
                for (const row of batch) {
                    if (row.key === 'REFUSED') {
                        failed.push({ error: { envVarKey: row.key, message: row.value, value: row.value } });
                        continue;
                    }
                    expect(row.target).toEqual(['production']);
                    const stored = { ...row, id: row.key, updatedAt: ++currentProviderRevision };
                    vendorRows.set(row.key, stored);
                    if (row.key !== 'UNCERTAIN') created.push(stored);
                }
                return Response.json(init?.method === 'PATCH' ? created[0] : { created, failed });
            }));

            const homes = createHomeGovernanceHarness();
            installHomeGovernanceBoundaries(homes);
            const serverUrl = 'https://variable-build-home.invalid';
            const signIn = { kind: 'account', authority: 'present_user', signIn: 'new' } as const;
            const credentials = recoverySecret ? { token: await inTx(tx => auth.createKeyChallengeTokenInTx(tx, account.id, undefined, signIn)),
                secret: encodeBase64(recoverySecret, 'base64url') } : { token: await createAccountTokenForTests(account.id, signIn) };
            const profileId = await homes.addHome({ name: 'Deployment Home', serverUrl, serverIdentityId: serverId,
                accountId: account.id, credentials, accountEncryptionMode: mode });
            if (recoverySecret) homes.answer(profileId, '/v1/account/encryption/currentness', {
                body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            });
            homes.answer(profileId, 'GET /v1/projects/sources/' + source.source.id, { body: { ...source, canManage: true } });
            const homeRequests: string[] = [];
            let lastBindingsRequest: Readonly<Record<string, unknown>> | undefined;
            const connection = await restoreServerAccountForTest({
                serverUrl, serverIdentityId: serverId, accountId: account.id, credentials,
                configureSocket: configureConnectedServerSocketBoundary,
                request: async (url, init) => {
                    const address = new URL(String(url));
                    if (!['/v1/deployments/', '/v1/account/saved-secrets/', '/v1/artifacts/'].some(prefix => address.pathname.startsWith(prefix)))
                        return homes.request(url, init);
                    const method = (init?.method ?? 'GET') as 'GET' | 'POST';
                    if (method === 'POST' && address.pathname === path + '/bindings' && init?.body)
                        lastBindingsRequest = JSON.parse(String(init.body));
                    const reply = await app.inject({ method, url: address.pathname + address.search,
                        headers: Object.fromEntries(new Headers(init?.headers)), payload: init?.body == null ? undefined : String(init.body) });
                    homeRequests.push(`${method} ${address.pathname} ${reply.statusCode}`);
                    return new Response(reply.body, { status: reply.statusCode });
                },
            });
            onTestFinished(() => connection.dispose());
            const [{ createDeploymentActions }, { captureLazyActionAccountContext }, { readDeploymentActionError }] = await Promise.all([
                import('../../../../ui/sources/components/projects/deployments/deploymentActions'),
                import('../../../../ui/sources/sync/ops/actions/actionAccountContext'),
                import('../../../../ui/sources/components/projects/deployments/deploymentActionOutcome'),
            ]);
            const appAccount = await captureLazyActionAccountContext(connection.serverId);
            onTestFinished(() => appAccount.dispose());
            const actions = createDeploymentActions(appAccount.accountLifetime, source.source.id);
            const bindingsInput: Parameters<typeof actions.setBindings>[0] = { environmentId: environment.environmentId, expectedRevision: revision,
                set: sending ? [] : [binding], remove: [] };
            const operation = { confirmed: true, actionRequestId: randomUUID() } as const;
            if (press === 'Save' && sourceKind === 'value' && mode === 'plain') {
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.example.test');
            }
            const pressed = await (async () => {
                if (!sending) return { result: await actions.setBindings(bindingsInput, operation).catch(readDeploymentActionError) };
                const { sendSavedPlatformVariables } = await import('../../../../ui/sources/components/projects/deployments/platformTargetLink');
                let result: Awaited<ReturnType<typeof actions.setBindings>> | undefined;
                const sent = await sendSavedPlatformVariables(async (input, context) => {
                    result = await actions.setBindings(input, { ...context, actionRequestId: operation.actionRequestId });
                    return result;
                }, { environmentId: environment.environmentId, revision }, artifactId => {
                    throw new Error('Unexpected approval ' + artifactId);
                });
                return { result, sent };
            })();
            const { result } = pressed;
            if (mode === 'e2ee') {
                expect(result).toMatchObject({ kind: 'refused', code: 'unsupported_action', reason: 'unsupported' });
                expect(lastBindingsRequest).toBeUndefined();
                expect(vendorWrites).toEqual([]);
                const refused = await post(path + '/bindings', {
                    serverId, environmentId: environment.environmentId, expectedRevision: revision,
                    targetLinkId, expectedTargetLinkRevision: 1, actionOperationId: randomUUID(),
                    variables: [binding], variableSecrets: [], referencedSavedSecretRevisions: [],
                });
                expect(refused.json()).toMatchObject({ ok: false, error: 'unsupported_action' });
                expect(refused.body).not.toContain(value);
                expect(vendorWrites).toEqual([]);
                return;
            }
            expect({ result, homeRequests, sent: vendorRows.get(name) }).toMatchObject({
                result: { ok: true, providerVariables: { persisted: true, failures: [],
                    variables: [expect.objectContaining({ key: name, present: true, owned: true })] } },
                homeRequests: expect.arrayContaining(['POST ' + path + '/bindings 200']),
                sent: { key: name, value, ...(sourceKind === 'saved secret' ? { type: 'sensitive' } : {}) },
            });
            if (!result || !('ok' in result) || !result.ok || !('revision' in result)) throw new Error('Expected a saved revision');
            const savedEnvironment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.environmentId } });
            expect(await inTx(tx => readPlainDeploymentEnvironmentContentInTx(tx, account.id, environmentOwner, savedEnvironment)))
                .toMatchObject({ ok: true, content: { bindings: expect.arrayContaining([expect.objectContaining({ name })]),
                    futureSettings: futureEnvironmentSettings } });
            const savedLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
            expect(await inTx(tx => readPlainDeploymentTargetLinkContentInTx(tx, account.id, environmentOwner, savedLink, authentication)))
                .toMatchObject({ ok: true, content: { futureTargetLinkField, ownedVariables: [expect.objectContaining({ key: name })] } });
            const observed = await actions.readObservation({ environmentId: environment.environmentId, targetLinkId, variables: true });
            expect(observed).toMatchObject({ ok: true, providerVariables: { variables: [
                expect.objectContaining({ key: name, present: true, owned: true }),
            ] } });
            if (sending && 'sent' in pressed) {
                expect(pressed.sent).toEqual({ allSent: true, revision: result.revision, targetLinkRevision: result.targetLinkRevision });
                expect(observed).toMatchObject({ environment: { revision: result.revision },
                    targetLink: { revision: result.targetLinkRevision } });
            }
            if (press === 'Send to platform' && sourceKind === 'value') {
                const worker = startDeploymentWorker();
                try {
                    const response = await post(path + '/deploy', { serverId, environmentId: environment.environmentId,
                        targetLinkId, hostedCredential: credential, requestKey: randomUUID(), commitSha: sha });
                    expect(response.statusCode, response.body).toBe(200);
                    const deployed = DeploymentReceiptResultV1Schema.parse(response.json());
                    if (!deployed.ok) throw new Error(deployed.error);
                    await worker.settled();
                    expect(deploySawValue).toBe(value);
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: deployed.deploymentId } })).resolves.toMatchObject({ state: 'succeeded' });
                } finally { await worker.stop(); }
            }
            if (press !== 'Save' || sourceKind !== 'value') return;

            const send = async (input: Partial<typeof bindingsInput> & { providerVariables?: { useOurs: string[]; keepTheirs: string[] } },
                actionRequestId = randomUUID()) => actions.setBindings({ environmentId: environment.environmentId,
                    expectedRevision: result.revision, set: [], remove: [], ...input }, { confirmed: true, actionRequestId });
            const beforeReplay = vendorWrites.length;
            await expect(actions.setBindings(bindingsInput, operation)).resolves.toEqual(result);
            expect(vendorWrites).toHaveLength(beforeReplay);
            if (!lastBindingsRequest) throw new Error('Expected the actual App request');
            const nonOwner = await post(path + '/bindings', lastBindingsRequest, other);
            expect(nonOwner.statusCode).toBe(404);
            expect(nonOwner.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
            expect((await post(path + '/bindings', lastBindingsRequest)).json()).toMatchObject({ ok: false, error: 'unsupported_action' });
            vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
            vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://api.happier.dev');
            expect((await post(path + '/bindings', lastBindingsRequest)).json()).toMatchObject({ ok: false, error: 'unsupported_action' });
            vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', undefined);
            expect(vendorWrites).toHaveLength(beforeReplay);

            const runtime = createDeploymentVariableBindingV1({ name: 'RUNTIME_MODE', phase: 'runtime', source: { kind: 'value', value: 'ready' } });
            const refused = createDeploymentVariableBindingV1({ name: 'REFUSED', phase: 'runtime', source: { kind: 'value', value: 'fixture-value-echoed-by-vercel' } });
            const uncertain = createDeploymentVariableBindingV1({ name: 'UNCERTAIN', phase: 'runtime', source: { kind: 'value', value: 'committed-at-provider' } });
            const sameValueAtRuntime = createDeploymentVariableBindingV1({ name, phase: 'runtime', source: { kind: 'value', value } });
            const input = { set: [runtime, sameValueAtRuntime, refused, uncertain] };
            const uncertainOperation = randomUUID();
            const attempted = await send(input, uncertainOperation);
            if (!attempted.ok) throw new Error(attempted.error);
            expect(attempted.providerVariables?.failures).toEqual(expect.arrayContaining([
                { key: 'REFUSED', code: 'provider_request_failed' }, { key: 'UNCERTAIN', code: 'outcome_unknown' },
            ]));
            expect(JSON.stringify(attempted)).not.toContain('fixture-value-echoed-by-vercel');
            expect(await db.deployment.count({ where: { environmentId: environment.environmentId } })).toBe(0);
            expect(vendorRows.get('RUNTIME_MODE')?.value).toBe('ready');
            expect(attempted.providerVariables?.variables.filter(variable => variable.key === name && variable.owned)).toHaveLength(1);
            expect(vendorRows.get(name)?.value).toBe(value);
            expect(vendorRows.get('UNCERTAIN')?.value).toBe('committed-at-provider');
            const writesAfterUncertainty = vendorWrites.length;
            await expect(send(input, uncertainOperation)).resolves.toEqual(attempted);
            expect(vendorWrites).toHaveLength(writesAfterUncertainty);
            vendorRows.set(name, { ...vendorRows.get(name)!, value: 'platform edit', updatedAt: ++currentProviderRevision });
            const drift = await actions.readObservation({ environmentId: environment.environmentId, targetLinkId, variables: true });
            expect(drift).toMatchObject({ ok: true, providerVariables: { variables: expect.arrayContaining([
                expect.objectContaining({ key: name, drift: 'changed' }),
            ]) } });
            const removedUnsettledRows = [refused, uncertain].map(({ name, phase, purpose }) => ({ name, phase, purpose }));
            const conflict = await send({ expectedRevision: attempted.revision, remove: removedUnsettledRows });
            if (!conflict.ok) throw new Error(conflict.error);
            expect(conflict.providerVariables?.failures).toContainEqual({ key: name, code: 'deployment_conflict' });
            expect(vendorRows.get(name)?.value).toBe('platform edit');
            const ours = await send({ expectedRevision: conflict.revision, providerVariables: { useOurs: [name], keepTheirs: [] } });
            if (!ours.ok) throw new Error(ours.error);
            expect(vendorRows.get(name)?.value).toBe(value);
            const removal = [{ purpose: 'variable' as const, name: runtime.name, phase: 'runtime' as const }];
            const readAuthoredBindings = async () => {
                const header = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.environmentId } });
                const opened = await inTx(tx => readPlainDeploymentEnvironmentContentInTx(tx, account.id, environmentOwner, header));
                if (!opened.ok || !opened.content) throw new Error('Expected the authored bindings');
                return opened.content.bindings;
            };
            vendorRows.set(runtime.name, { ...vendorRows.get(runtime.name)!, value: 'platform runtime edit', updatedAt: ++currentProviderRevision });
            const removalConflict = await send({ expectedRevision: ours.revision, remove: removal });
            if (!removalConflict.ok) throw new Error(removalConflict.error);
            expect(removalConflict.providerVariables?.failures).toContainEqual({ key: runtime.name, code: 'deployment_conflict' });
            expect(vendorRows.get(runtime.name)?.value).toBe('platform runtime edit');
            expect(await readAuthoredBindings()).toContainEqual(expect.objectContaining({ ...removal[0], source: runtime.source }));
            const removed = await send({ expectedRevision: removalConflict.revision, remove: removal,
                providerVariables: { useOurs: [runtime.name], keepTheirs: [] } });
            if (!removed.ok) throw new Error(removed.error);
            expect(removed.providerVariables?.failures).toEqual([]);
            expect(await readAuthoredBindings()).not.toContainEqual(expect.objectContaining(removal[0]));

            vendorRows.set(name, { ...vendorRows.get(name)!, value: 'kept on platform', updatedAt: ++currentProviderRevision });
            const theirs = await send({ expectedRevision: removed.revision, providerVariables: { useOurs: [], keepTheirs: [name] } });
            if (!theirs.ok) throw new Error(theirs.error);
            expect(theirs.providerVariables?.variables).toContainEqual(expect.objectContaining({ key: name, owned: false }));
            expect(vendorRows.get(name)?.value).toBe('kept on platform');
            expect(vendorRows.has(runtime.name)).toBe(false);
        }, mode, recoverySecret);
    });

    it.each([
        ...apiTargets.flatMap(target => (['plain', 'e2ee'] as const).map(mode => ({ target, mode, brokerAddress: 'present' as const }))),
        { target: apiTargets.find(target => target.kind === 'vercel')!, mode: 'plain', brokerAddress: 'absent' },
    ] as const)(
        'deploys the checked $target.kind target with Home custody on a $mode Account (Broker address $brokerAddress)', async ({ target, mode, brokerAddress }) => {
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerAddress === 'present' ? 'https://private-broker.invalid' : undefined);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture-submit-token');
            vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', undefined);
            await withHostedDeploymentFixture(async ({ account, source, createEnvironment, post, other }) => {
                const saved = await post('/v1/account/saved-secrets/resources', {
                    resourceId: randomUUID(), displayName: 'Provider API token', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Provider API token', kind: 'token', value: 'provider-fixture-token',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
                });
                expect(saved.statusCode, saved.body).toBe(200);
                const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
                const hostedCredential = { resourceId, resourceRevision };
                let servingDeploymentId: string | undefined;
                const provider = vi.fn<typeof fetch>(async (url, init) => {
                    const { origin, pathname, searchParams } = new URL(String(url));
                    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : '';
                    expect(origin).toBe(target.origin);
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-fixture-token');
                    if (target.kind === 'vercel' && pathname === '/v3/deployments/provider-receipt/events') {
                        return Response.json([{ type: 'stdout', payload: { text: 'built with provider-fixture-token' } }]);
                    }
                    if (target.kind === 'vercel' && pathname === '/v13/deployments') {
                        expect(JSON.parse(body)).toMatchObject({ project: 'prj_exact', gitSource: { ref: 'main' } });
                        servingDeploymentId = 'provider-receipt';
                        return Response.json({ id: servingDeploymentId, projectId: 'prj_exact', name: 'backend', target: 'production',
                            readyState: 'READY', aliasAssigned: true, alias: ['backend.vercel.app'], url: 'backend.vercel.app' });
                    }
                    if (target.kind === 'railway' && body.includes('serviceInstanceDeployV2')) {
                        expect(JSON.parse(body).variables).toEqual({ environmentId: 'environment', serviceId: 'service' });
                        return Response.json({ data: { serviceInstanceDeployV2: 'provider-receipt' } });
                    }
                    if (target.kind === 'railway' && body.includes('ObserveDeployment')) {
                        expect(JSON.parse(body).variables).toEqual({ id: 'provider-receipt', environmentId: 'environment', serviceId: 'service' });
                        return Response.json({ data: {
                            deployment: { id: 'provider-receipt', projectId: 'project', serviceId: 'service', environmentId: 'environment', status: 'SUCCESS', meta: {} },
                            serviceInstance: { serviceId: 'service', environmentId: 'environment', service: { projectId: 'project' },
                                activeDeployments: [{ id: 'provider-receipt' }], domains: { serviceDomains: [{ domain: 'backend.up.railway.app', syncStatus: 'ACTIVE' }] } },
                        } });
                    }
                    if (target.kind === 'cloudflare-pages' && init?.method === 'POST') {
                        expect(pathname).toBe('/client/v4/accounts/cf_account/pages/projects/backend/deployments');
                        expect(body).toMatch(/name="branch"\r?\n\r?\nmain/);
                        return Response.json({ success: true, result: { id: 'provider-receipt', environment: 'production',
                            latest_stage: { name: 'deploy', status: 'success' } } });
                    }
                    if (target.kind === 'cloudflare-workers' && init?.method === 'POST') {
                        expect(pathname).toBe(`/client/v4/accounts/${'a'.repeat(32)}/builds/triggers/trigger-selected/builds`);
                        expect(JSON.parse(body)).toEqual({ branch: 'main' });
                        return Response.json({ success: true, result: { build_uuid: 'provider-receipt', status: 'queued' } });
                    }
                    if (target.kind === 'cloudflare-workers' && pathname === `/client/v4/accounts/${'a'.repeat(32)}/builds/builds/provider-receipt`) {
                        return Response.json({ success: true, result: { build_uuid: 'provider-receipt', status: 'stopped', build_outcome: 'success' } });
                    }
                    if (target.kind === 'cloudflare-workers' && pathname === `/client/v4/accounts/${'a'.repeat(32)}/workers/scripts/backend/deployments`) {
                        return Response.json({ success: true, result: { deployments: [{ id: 'dep-1', versions: [{ version_id: 'ver-1', percentage: 100 }] }] } });
                    }
                    if (target.kind === 'cloudflare-workers' && pathname === `/client/v4/accounts/${'a'.repeat(32)}/builds/builds`) {
                        return Response.json({ success: true, result: { builds: { 'ver-1': { build_uuid: 'provider-receipt' } } } });
                    }
                    if (target.kind === 'cloudflare-workers' && pathname.endsWith('/subdomain')) {
                        return Response.json({ success: true, result: pathname.includes('/scripts/') ? { enabled: false } : { subdomain: 'example' } });
                    }
                    expect(init?.method).toBe(target.method);
                    if (target.kind === 'vercel' && pathname === '/v9/projects/prj_exact' && searchParams.get('rollbackInfo') === 'true') {
                        return Response.json({ ...target.respond(pathname), ...vercelProjectServingTarget(servingDeploymentId) });
                    }
                    return Response.json(target.respond(pathname));
                });
                vi.stubGlobal('fetch', provider);
                const env = await createEnvironment();
                const path = `/v1/deployments/environments/${env.environmentId}`;
                const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                    serverId, projectSourceId: source.source.id, environmentId: env.environmentId, controllerMachineId: null,
                    target: target.target, fields: target.fields, hostedCredential,
                });
                expect(checked.statusCode, checked.body).toBe(200);
                const inspection = DeploymentTargetCheckResultV1Schema.parse(checked.json());
                expect(inspection).toMatchObject({ kind: 'ready', provider: { providerIdentity: { providerResourceId: target.resourceId } } });
                if (inspection.kind !== 'ready') throw new Error('Expected the provider to confirm the linked repository');
                expect(provider).toHaveBeenCalledTimes(target.calls);
                const linked = await post(`${path}/targets`, {
                    serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
                    role: 'runtime', targetId: target.target.localId, targetKind: target.kind, machines: [],
                    source: { kind: 'plugin', contribution: target.target },
                    hostedProvider: { t: 'plain', v: inspection.provider },
                });
                expect(linked.statusCode, linked.body).toBe(200);
                const { targetLinkId } = linked.json<{ targetLinkId: string }>();
                const input = { serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, requestKey: randomUUID() };
                expect((await post(`${path}/deploy`, input, other)).json()).toMatchObject({ ok: false });
                expect(provider).toHaveBeenCalledTimes(target.calls);
                let worker = startDeploymentWorker();
                try {
                    const deployed = await post(`${path}/deploy`, input);
                    expect(deployed.statusCode, deployed.body).toBe(200);
                    const accepted = DeploymentReceiptResultV1Schema.parse(deployed.json());
                    if (!accepted.ok) throw new Error(accepted.error);
                    await worker.settled();
                    if (target.kind === 'railway' || target.kind === 'cloudflare-workers') {
                        // Queued/pending Brokerless results must keep providerDeploymentId and stay running for observation, never settle running_unverified.
                        await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                            .resolves.toMatchObject({ state: 'running', settledAt: null, requestedByAccountId: account.id, acceptedControllerMachineId: null,
                                acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: 'provider-receipt' } } });
                        // Simulate worker/server restart and verify observation recovers to terminal succeeded.
                        await worker.stop();
                        worker = startDeploymentWorker();
                        await vi.waitFor(async () => {
                            await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                                .resolves.toMatchObject({ state: 'succeeded', requestedByAccountId: account.id, acceptedControllerMachineId: null,
                                    acceptedHostedOperation: { outcome: { result: { state: 'succeeded', providerDeploymentId: 'provider-receipt' } } } });
                        }, { timeout: 15_000 });
                        await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                            .resolves.toMatchObject({ activeDeploymentId: accepted.deploymentId });
                    } else {
                        await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                            .resolves.toMatchObject({ state: 'succeeded', requestedByAccountId: account.id, acceptedControllerMachineId: null,
                                acceptedHostedOperation: { outcome: { result: { providerDeploymentId: 'provider-receipt' } } } });
                        if (target.kind === 'vercel') {
                            expect(provider.mock.calls.slice(target.calls).map(([url, init]) => {
                                const path = new URL(String(url));
                                return [init?.method, path.pathname, path.searchParams.get('teamId'), path.searchParams.get('rollbackInfo')];
                            })).toEqual([
                                ['GET', '/v9/projects/prj_exact', 'team_exact', 'true'],
                                ['POST', '/v13/deployments', 'team_exact', null],
                                ['GET', '/v9/projects/prj_exact', 'team_exact', 'true'],
                            ]);
                            if (mode === 'plain' && brokerAddress === 'absent') {
                                const logs = await post(`${path}/receipts/${accepted.deploymentId}/logs`, {
                                    serverId, environmentId: env.environmentId, deploymentId: accepted.deploymentId, kind: 'build',
                                });
                                expect(logs.statusCode, logs.body).toBe(200);
                                expect(logs.json()).toMatchObject({ logs: { page: { sourceRevision: 'provider-receipt',
                                    text: expect.stringContaining('built with') } } });
                                expect(logs.body).not.toContain('provider-fixture-token');
                            }
                        } else {
                            expect(provider).toHaveBeenCalledTimes(target.calls + 1);
                        }
                    }
                    expect(await db.machine.count()).toBe(0);
                } finally { await worker.stop(); }
            }, mode);
        },
    );

    it.each([
        ['deploys, reads and detaches a Team Vercel Environment using the manager’s Home-held key', 'open'],
        ['deploys, reads and rolls back a restricted Team Vercel Environment with qualified sign-in', 'restricted'],
        ['turns off hosted Events for a readable restricted Team with qualified sign-in', 'restricted telemetry'],
        ['keeps the connected project behind the Team Environment telemetry CAS', 'connected telemetry'],
        ['checks status on a restricted Team hosted receipt', 'observe'],
        ['refuses a Team member deleting a hosted Environment even with detach', 'member delete'],
        ['lets a Team manager delete a never-deployed hosted Environment', 'manager delete'],
        ['keeps the hosted Environment Artifact through two CLI-style edits and deploys', 'edit'],
        ['reports a replaced own Home-held key on the next deploy and link', 'replaced key'],
        ['reports a removed own Home-held key on the next deploy and link', 'removed key'],
    ] as const)('%s', async (_title, scenario) => {
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
        await withHostedDeploymentFixture(async ({ account, source, app, person, post: send }) => {
            const team = await db.team.create({ data: { name: 'Self-hosted deployment Team' } });
            const member = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: account.id, role: 'owner' },
                { teamId: team.id, accountId: member.id, role: 'member' },
            ] });
            const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
            const project = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                serverId, requestKey: randomUUID(), name: 'Self-hosted Team Project', audience: [],
                owner: { kind: 'team', teamId: team.id }, repository: source.source.repository,
            }));
            if (!project.ok) throw new Error(project.error);
            const qualifiedToken = async (accountId: string) => {
                vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '1');
                await db.account.update({ where: { id: accountId }, data: { publicKey: Buffer.from(nacl.sign.keyPair().publicKey).toString('hex') } });
                const signIn = await db.accountSignIn.create({ data: { accountId, kind: 'account', method: 'qr' } });
                return auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user',
                    signIn: { existing: signIn.id }, authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
            };
            const restricted = scenario === 'restricted' || scenario === 'restricted telemetry' || scenario === 'observe';
            const manager = restricted ? await qualifiedToken(account.id) : person;
            const memberWithAccess = restricted ? await qualifiedToken(member.id) : memberToken;
            if (restricted) await db.team.update({ where: { id: team.id }, data: {
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            } });
            const post = (url: string, payload: object, bearer = manager) => send(url, payload, bearer);
            const secret = 'fixture-team-home-consented-token';
            const saveKey = async () => {
                const saved = await post('/v1/account/saved-secrets/resources', {
                    resourceId: randomUUID(), displayName: 'Team deployment key', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Team deployment key', kind: 'token', value: secret,
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
                });
                expect(saved.statusCode, saved.body).toBe(200);
                const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
                return { resourceId, resourceRevision };
            };
            const hostedCredential = await saveKey();
            let activeResourceId = hostedCredential.resourceId;
            const created = await post('/v1/deployments/environments', {
                serverId, projectSourceId: project.source.id, requestKey: randomUUID(), controllerMachineId: null,
                name: 'Team production', purpose: 'standard', protection: 'production', deployerMode: 'members',
                definition: { from: 'repository', ref: 'main' },
            });
            expect(created.statusCode, created.body).toBe(200);
            const { environmentId, revision } = created.json<{ environmentId: string; revision: number }>();
            const path = `/v1/deployments/environments/${environmentId}`;
            const readEnvironment = () => db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            if (scenario === 'restricted telemetry') {
                const teamOwner = { kind: 'team', teamId: team.id } as const;
                const authentication = {
                    authenticationAuthority: 'present_user',
                    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
                } as const;
                await seedFuturePlainEnvironmentField(account.id, teamOwner, await readEnvironment(), authentication);
                await db.deploymentEnvironment.update({
                    where: { id: environmentId }, data: { telemetryEventsEnabled: true },
                });
                const saved = await post(`${path}/telemetry`, {
                    serverId, environmentId, expectedRevision: revision, hostedEvents: false,
                });
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ ok: true, state: 'saved', revision: revision + 1 });
                const environment = await readEnvironment();
                expect(environment.telemetryEventsEnabled).toBe(false);
                expect(await inTx(tx => readPlainDeploymentEnvironmentContentInTx(tx, account.id, teamOwner, environment, undefined,
                    authentication))).toMatchObject({ ok: true, content: { telemetry: { events: false },
                        futureSettings: futureEnvironmentSettings } });
                return;
            }
            if (scenario === 'connected telemetry') {
                const project = { origin: 'https://eu.posthog.com', projectId: '4821', name: 'Production app',
                    account: { service: { pluginId: 'happier.posthog', localId: 'posthog-api' }, accountId: 'manager-posthog' } };
                const input = { serverId, environmentId, expectedRevision: revision, posthogProject: project };
                const endpoint = `${path}/telemetry`;
                const before = await readEnvironment();
                const refused = await post(endpoint, input, memberWithAccess);
                expect(refused.statusCode, refused.body).toBe(403);
                const saved = await post(endpoint, input);
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ ok: true, revision: revision + 1 });
                const stale = await post(endpoint, { ...input, posthogProject: null });
                expect(stale.statusCode, stale.body).toBe(409);
                const reopen = async () => {
                    const row = await readEnvironment();
                    expect(row).toMatchObject({ contentArtifactId: before.contentArtifactId,
                        telemetryEventsEnabled: before.telemetryEventsEnabled });
                    const reopened = await inTx(tx => readPlainDeploymentEnvironmentContentInTx(tx, account.id,
                        { kind: 'team', teamId: team.id }, row));
                    if (!reopened.ok || !reopened.content) throw new Error('Expected the Team Environment content');
                    return reopened.content;
                };
                expect((await reopen()).posthogProject).toEqual({ ...project, chooserAccountId: account.id });
                const removed = await post(endpoint, { ...input, expectedRevision: revision + 1, posthogProject: null });
                expect(removed.statusCode, removed.body).toBe(200);
                expect((await reopen()).posthogProject).toBeUndefined();
                return;
            }
            if (scenario === 'manager delete' || scenario === 'member delete') {
                const request = { serverId, environmentId, expectedRevision: revision, requestKey: randomUUID() };
                const removed = scenario === 'member delete'
                    ? await post(`${path}/delete`, { ...request, detachKeepRunning: true }, memberToken)
                    : await post(`${path}/delete`, { ...request, teardownDeploymentIds: [] });
                if (scenario === 'member delete') {
                    expect.soft(removed.statusCode, removed.body).toBe(403);
                    expect((await readEnvironment()).deletedAt).toBeNull();
                } else {
                    expect(removed.statusCode, removed.body).toBe(200);
                    expect((await readEnvironment()).deletedAt).toBeInstanceOf(Date);
                }
                return;
            }
            let servingDeploymentId: string | undefined;
            let rollbackObservation: 'inactive' | 'pending' | 'denied' | 'confirmed' = 'inactive';
            const nativeId = 'dpl_team_home';
            const audit = () => db.homeAdministrationEvent.findMany({
                where: { actorAccountId: account.id, action: 'hosted_worker.secret_used' },
            });
            const provider = vi.fn<typeof fetch>(async (url, init) => {
                const { origin, pathname, searchParams } = new URL(String(url));
                expect(origin).toBe(apiTargets[0].origin);
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${secret}`);
                expect(await audit()).toEqual(expect.arrayContaining([expect.objectContaining({
                    summary: expect.objectContaining({ resourceId: activeResourceId, service: 'always_on', purpose: 'api_deploy' }),
                })]));
                if (pathname === '/v13/deployments' && init?.method === 'POST') {
                    servingDeploymentId = nativeId;
                    return Response.json({ id: nativeId, projectId: 'prj_exact', name: 'backend', target: 'production',
                        readyState: 'READY', aliasAssigned: true, alias: ['backend.vercel.app'] });
                }
                if (pathname === `/v1/projects/prj_exact/rollback/${nativeId}` && init?.method === 'POST') {
                    rollbackObservation = 'pending';
                    return new Response(null, { status: 201 });
                }
                if (pathname === '/v9/projects/prj_exact' && searchParams.get('rollbackInfo') === 'true') {
                    if (rollbackObservation === 'pending') {
                        rollbackObservation = 'denied';
                        return Response.json({ ...apiTargets[0].respond(pathname),
                            lastAliasRequest: { type: 'rollback', jobStatus: 'pending', toDeploymentId: nativeId } });
                    }
                    if (rollbackObservation === 'denied') return new Response(null, { status: 403 });
                }
                if (pathname === `/v3/deployments/${nativeId}/events`) {
                    return Response.json([{ type: 'stdout', payload: { text: `building with ${secret}` } }]);
                }
                return Response.json({ ...apiTargets[0].respond(pathname), ...vercelProjectServingTarget(servingDeploymentId) });
            });
            vi.stubGlobal('fetch', provider);
            const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId, projectSourceId: project.source.id, environmentId, controllerMachineId: null,
                target: vercel.target, fields: vercel.fields, hostedCredential,
            });
            expect(checked.statusCode, checked.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(checked.json());
            if (inspection.kind !== 'ready') throw new Error(checked.body);
            const replacementCredential = scenario === 'open' ? await saveKey() : undefined;
            let replacementProvider: typeof inspection.provider | undefined;
            if (replacementCredential) {
                activeResourceId = replacementCredential.resourceId;
                const rechecked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                    serverId, projectSourceId: project.source.id, environmentId, controllerMachineId: null,
                    target: vercel.target, fields: vercel.fields, hostedCredential: replacementCredential,
                });
                expect(rechecked.statusCode, rechecked.body).toBe(200);
                const replacement = DeploymentTargetCheckResultV1Schema.parse(rechecked.json());
                if (replacement.kind !== 'ready') throw new Error(rechecked.body);
                replacementProvider = replacement.provider;
            }
            const linked = await post(`${path}/targets`, {
                serverId, environmentId, expectedRevision: revision, requestKey: randomUUID(),
                role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                source: { kind: 'plugin', contribution: vercel.target }, hostedProvider: { t: 'plain', v: inspection.provider },
            });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId, targetLinkRevision } = linked.json<{ targetLinkId: string; targetLinkRevision: number }>();
            let intent = { serverId, environmentId, targetLinkId, hostedCredential };
            const deploy = (token?: string) => post(`${path}/deploy`, { ...intent, requestKey: randomUUID() }, token);
            if (scenario === 'replaced key' || scenario === 'removed key') {
                const { resourceId, resourceRevision: expectedRevision } = hostedCredential;
                const changed = scenario === 'replaced key'
                    ? await post('/v1/account/saved-secrets/resources/update', {
                        resourceId, expectedRevision, displayName: 'Current deployment key', kind: 'token',
                        storedContent: { t: 'plain', v: { v: 1, name: 'Current deployment key', kind: 'token', value: 'current-team-token',
                            hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
                    })
                    : await post('/v1/account/saved-secrets/resources/delete', { resourceId, expectedRevision, expectedSettingsVersion: 0,
                        referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] } },
                    });
                expect(changed.statusCode, changed.body).toBe(200);
                provider.mockClear();
                const refused = await deploy();
                expect.soft(refused.json(), refused.body).toMatchObject({ ok: false, errorCode: 'broker_credential_replaced' });
                const relinked = await post(`${path}/targets`, {
                    serverId, environmentId, expectedRevision: (await readEnvironment()).revision, requestKey: randomUUID(),
                    role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                    replacesLinkId: targetLinkId, expectedTargetLinkRevision: targetLinkRevision,
                    source: { kind: 'plugin', contribution: vercel.target }, hostedProvider: { t: 'plain', v: inspection.provider },
                });
                expect.soft(relinked.json(), relinked.body).toMatchObject({ ok: false, errorCode: 'broker_credential_replaced' });
                expect(provider).not.toHaveBeenCalled();
                return;
            }
            const read = (deploymentId: string, token: string) => app.inject({ method: 'GET',
                url: `/v1/deployments/receipts/${deploymentId}?serverId=${serverId}`, headers: { authorization: `Bearer ${token}` } });
            if (replacementProvider && replacementCredential) {
                const relinked = await post(`${path}/targets`, {
                    serverId, environmentId, expectedRevision: (await readEnvironment()).revision, requestKey: randomUUID(),
                    role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                    replacesLinkId: targetLinkId, expectedTargetLinkRevision: targetLinkRevision,
                    source: { kind: 'plugin', contribution: vercel.target }, hostedProvider: { t: 'plain', v: replacementProvider },
                });
                expect(relinked.statusCode, relinked.body).toBe(200);
                intent = { ...intent, hostedCredential: replacementCredential, targetLinkId: relinked.json<{ targetLinkId: string }>().targetLinkId };
            }
            const callsBeforeDeploy = provider.mock.calls.length;
            const auditsBeforeDeploy = (await audit()).length;
            expect.soft((await deploy(memberWithAccess)).json()).toMatchObject({ errorCode: 'broker_credential_owner_required' });
            if (restricted) expect((await deploy(person)).json()).toMatchObject({ error: 'team_authentication_required', signInTeamId: team.id });
            expect(await audit()).toHaveLength(auditsBeforeDeploy);
            vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
            expect((await deploy()).json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
            expect.soft((await deploy(memberWithAccess)).json()).toMatchObject({ errorCode: 'broker_credential_owner_required' });
            expect(provider).toHaveBeenCalledTimes(callsBeforeDeploy);
            vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
            const worker = startDeploymentWorker();
            try {
                const deployed = await deploy();
                expect(deployed.statusCode, deployed.body).toBe(200);
                const { deploymentId } = deployed.json<{ deploymentId: string }>();
                await worker.settled();
                expect((await read(deploymentId, memberWithAccess)).json()).toMatchObject({ deployment: { state: 'succeeded' } });
                const deployment = await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
                const { readAdmittedTeamHostedReceiptContentInTx } = await import('./deploymentStoredContent');
                const reference = { contentArtifactId: deployment.contentArtifactId!,
                    contentHeaderVersion: deployment.contentHeaderVersion!, contentBodyVersion: deployment.contentBodyVersion! };
                const opened = await inTx(tx => readAdmittedTeamHostedReceiptContentInTx(tx,
                    { teamId: team.id, environmentId, deploymentId }, reference));
                expect.soft(opened).toMatchObject({ ok: true, content: { actor: { actorKind: 'person', accountId: account.id } } });
                expect(await audit()).toEqual(expect.arrayContaining([expect.objectContaining({
                    summary: expect.objectContaining({ resourceId: intent.hostedCredential.resourceId, jobId: deployment.actionOperationId }),
                })]));
                if (scenario === 'edit') {
                    const initial = await readEnvironment();
                    const open = async (id: string) => {
                        const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`,
                            headers: { authorization: `Bearer ${manager}` } });
                        expect(response.statusCode, response.body).toBe(200);
                        return response.json<{ body: string }>();
                    };
                    const id = initial.contentArtifactId;
                    if (!id) throw new Error('Expected the hosted Environment Artifact');
                    for (const name of ['First CLI edit', 'Second CLI edit']) {
                        const before = await readEnvironment();
                        const body = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent((await open(id)).body));
                        const content = DeploymentEnvironmentContentV1Schema.parse(JSON.parse(body.body));
                        const donorId = randomUUID();
                        const prepared = await post('/v1/artifacts', {
                            id: donorId, ...(name === 'Second CLI edit' ? { owner: { kind: 'team', teamId: team.id } } : {}),
                            kind: 'v1:other:deployment-environment.v1',
                            header: encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: name }),
                            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ ...content, name }) }),
                            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        });
                        expect(prepared.statusCode, prepared.body).toBe(200);
                        const update = (contentBodyVersion: number) => app.inject({ method: 'PATCH', url: path,
                            headers: { authorization: `Bearer ${manager}` },
                            payload: { serverId, environmentId, expectedRevision: before.revision,
                                contentArtifactId: donorId, contentHeaderVersion: 1, contentBodyVersion, patch: {} } });
                        if (name === 'First CLI edit') {
                            const inaccessible = await update(1);
                            expect(inaccessible.json()).toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
                            expect(await readEnvironment()).toEqual(before);
                            const granted = await app.inject({ method: 'PUT', url: `/v1/artifacts/${donorId}/access/grants`,
                                headers: { authorization: `Bearer ${manager}` },
                                payload: { artifactId: donorId, principal: { kind: 'team', teamId: team.id }, accessLevel: 'admin' } });
                            expect(granted.statusCode, granted.body).toBe(200);
                            expect((await update(2)).json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
                            expect(await readEnvironment()).toEqual(before);
                        }
                        const updated = await update(1);
                        expect(updated.statusCode, updated.body).toBe(200);
                        expect.soft(updated.json()).toMatchObject({ preparedArtifact: {
                            contentArtifactId: id, contentHeaderVersion: before.contentHeaderVersion + 1,
                            contentBodyVersion: before.contentBodyVersion + 1,
                        } });
                        expect.soft((await readEnvironment()).contentArtifactId).toBe(id);
                        const redeployed = await deploy();
                        expect(redeployed.statusCode, redeployed.body).toBe(200);
                        await worker.settled();
                        await expect(db.deployment.findUniqueOrThrow({ where: { id: redeployed.json().deploymentId } }))
                            .resolves.toMatchObject({ state: 'succeeded' });
                        expect(JSON.parse(ArtifactBodyEnvelopeV1StoredSchema.parse(
                            decodePlainArtifactStoredContent((await open(id)).body)).body)).toMatchObject({ name });
                        const consumed = await app.inject({ method: 'GET', url: `/v1/artifacts/${donorId}`,
                            headers: { authorization: `Bearer ${manager}` } });
                        expect(consumed.statusCode, consumed.body).toBe(404);
                    }
                    return;
                }
                const logPath = `${path}/receipts/${deploymentId}/logs`;
                const logInput = { serverId, environmentId, deploymentId, kind: 'build' };
                if (restricted) {
                    const refused = await post(logPath, logInput, person);
                    expect(refused.statusCode, refused.body).toBe(403);
                    expect(refused.json()).toMatchObject({ error: 'team_authentication_required', signInTeamId: team.id });
                }
                const logs = await post(logPath, logInput);
                expect(logs.statusCode, logs.body).toBe(200);
                expect(logs.json()).toMatchObject({ logs: { page: { sourceRevision: nativeId, text: expect.stringContaining('building with') } } });
                expect(logs.body).not.toContain(secret);
                expect(await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } })).toEqual(deployment);
                const callsBeforeRefusals = provider.mock.calls.length;
                expect((await post(logPath, logInput, memberWithAccess)).json()).toMatchObject({ errorCode: 'broker_credential_owner_required' });
                vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
                expect((await post(logPath, logInput)).json()).toMatchObject({ error: 'unsupported_action' });
                expect(provider).toHaveBeenCalledTimes(callsBeforeRefusals);
                vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');

                const rolled = await post(`${path}/rollback`, { ...intent, deploymentId, requestKey: randomUUID() });
                expect(rolled.statusCode, rolled.body).toBe(200);
                const { deploymentId: rollbackId } = rolled.json<{ deploymentId: string }>();
                await worker.settled();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: rollbackId } }))
                        .resolves.toMatchObject({ state: 'outcome_unknown',
                            acceptedHostedOperation: { outcome: { error: 'deployment_platform_key_refused', providerDeploymentId: nativeId } } });
                }, { timeout: 15_000 });
                rollbackObservation = 'confirmed';
                if (scenario === 'observe') {
                    const readReceipt = () => db.deployment.findUniqueOrThrow({ where: { id: rollbackId },
                        select: { state: true, revision: true } });
                    const unknown = await readReceipt();
                    const observe = (token: string) => post(`${path}/receipts/${rollbackId}/observe`, {
                        serverId, environmentId, deploymentId: rollbackId,
                    }, token);
                    const brokerOrigin = 'https://private-broker.invalid';
                    const broker = vi.fn<typeof fetch>(async () => Response.json({ ok: false }, { status: 500 }));
                    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerOrigin);
                    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture-submit-token');
                    vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
                        (new URL(String(url)).origin === brokerOrigin ? broker : provider)(url, init));
                    provider.mockClear();

                    const expectRefused = async (label: string, token: string, failure: object) => {
                        const reply = await observe(token);
                        expect.soft(reply.statusCode, `${label}: ${reply.body}`).toBe(403);
                        expect.soft(reply.json(), label).toMatchObject({ ok: false, ...failure });
                        expect.soft(provider, label).not.toHaveBeenCalled();
                        expect.soft(broker, label).not.toHaveBeenCalled();
                        expect.soft(await readReceipt(), label).toEqual(unknown);
                    };
                    await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { deployerMode: 'managers' } });
                    await expectRefused('member without deploy rights', memberWithAccess, { error: 'deployment_access_denied' });
                    await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { deployerMode: 'members' } });
                    await expectRefused('member without qualified sign-in', memberToken,
                        { error: 'team_authentication_required', signInTeamId: team.id });
                    vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
                    await expectRefused('Team Check status with private service custody', manager, { error: 'deployment_access_denied' });

                    vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
                    await expectRefused('member using the manager’s key', memberWithAccess, { errorCode: 'broker_credential_owner_required' });
                    const settled = await observe(manager);
                    expect.soft(settled.statusCode, `key owner with Home custody: ${settled.body}`).toBe(200);
                    expect.soft(settled.json()).toMatchObject({ ok: true, deploymentId: rollbackId, state: 'succeeded' });
                    expect.soft(await readReceipt()).toEqual({ state: 'succeeded', revision: unknown.revision + 1 });
                    expect(broker).not.toHaveBeenCalled();
                    return;
                }
                const callsBeforeRefresh = provider.mock.calls.length;
                expect((await read(rollbackId, memberWithAccess)).json()).toMatchObject({ deployment: { state: 'outcome_unknown' } });
                vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
                expect((await read(rollbackId, manager)).json()).toMatchObject({ deployment: { state: 'outcome_unknown' } });
                expect(provider).toHaveBeenCalledTimes(callsBeforeRefresh);
                vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
                expect((await read(rollbackId, manager)).json()).toMatchObject({ deployment: { state: 'outcome_unknown' } });
                expect(provider).toHaveBeenCalledTimes(callsBeforeRefresh);
                const checked = await post(`${path}/receipts/${rollbackId}/observe`, {
                    serverId, environmentId, deploymentId: rollbackId,
                }, manager);
                expect(checked.json(), checked.body).toMatchObject({ ok: true, state: 'succeeded' });
                expect((await read(rollbackId, manager)).json()).toMatchObject({ deployment: { state: 'succeeded' } });
                expect((await read(rollbackId, memberWithAccess)).json()).toMatchObject({ deployment: { state: 'succeeded' } });
                const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
                const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: intent.targetLinkId } });
                expect(link.activeDeploymentId).toBe(rollbackId);
                const detached = await post(`${path}/teardown`, { serverId, environmentId, targetLinkId: intent.targetLinkId,
                    expectedTargetLinkRevision: link.revision, expectedRevision: environment.revision,
                    requestKey: randomUUID(), detachKeepRunning: true, reason: 'manual' });
                expect(detached.statusCode, detached.body).toBe(200);
                expect(detached.json()).toMatchObject({ detached: true });
                expect(servingDeploymentId).toBe(nativeId);
                expect(await db.machine.count()).toBe(0);
            } finally { await worker.stop(); }
        }, 'plain');
    });

    it('saves and checks a Vercel key in the installed sheet, then links the checked target', async () => {
        await withHostedDeploymentFixture(async ({ account, source, app, person, agent, post, createEnvironment }) => {
            const environment = await createEnvironment();
            const brokerOrigin = 'https://private-broker.invalid';
            const homeOrigin = 'https://deployment-home.test';
            const brokerId = 'installed-vercel-broker';
            const proofLifetimeMs = 60_000;
            const keyId = 'installed-vercel-key';
            const submitToken = randomBytes(32).toString('base64url');
            const fixtureKey = 'synthetic-installed-vercel-token';
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerOrigin);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
            const storage = await createBrokerTestDatabase();
            onTestFinished(() => storage.close());
            const broker = await (await import('./privateBroker/privateDeploymentBroker')).createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId, proofLifetimeMs, key: { keyId, publicKey, privateKey },
                submissionTokens: [{ homeId: serverId, token: submitToken }],
                resolveProviderAddresses: async () => ['93.184.215.14'],
                fetchProvider: async (url, init) => {
                    const { origin, pathname } = new URL(String(url));
                    expect(origin).toBe(apiTargets[0].origin);
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + fixtureKey);
                    if (pathname === '/v10/projects') return Response.json({
                        projects: [{ id: 'prj_exact', name: 'backend', accountId: 'team_exact' }], pagination: { count: 1, next: null },
                    });
                    if (pathname.endsWith('/custom-environments')) return Response.json({ environments: [] });
                    return Response.json(apiTargets[0].respond(pathname));
                },
            });
            onTestFinished(async () => { await broker.close(); privateKey.fill(0); });
            const transport: string[] = [];
            vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
                const address = new URL(url);
                expect(address.origin).toBe(brokerOrigin);
                expect(String(init?.body)).not.toContain(fixtureKey);
                const reply = await broker.app.inject({ method: 'POST', url: address.pathname + address.search,
                    headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
                expect(reply.body).not.toContain(fixtureKey);
                transport.push('Broker ' + address.pathname + ' ' + reply.statusCode + ' ' + (reply.json().errorCode ?? reply.json().error ?? ''));
                return new Response(reply.body, { status: reply.statusCode });
            });
            const homes = createHomeGovernanceHarness();
            installHomeGovernanceBoundaries(homes);
            const credentials = { token: await createAccountTokenForTests(account.id,
                { kind: 'account', authority: 'present_user', signIn: 'new' }) };
            const profileId = await homes.addHome({ name: 'Deployment Home', serverUrl: homeOrigin, serverIdentityId: serverId,
                accountId: account.id, credentials, accountEncryptionMode: 'plain' });
            homes.answer(profileId, 'GET /v1/projects/sources/' + source.source.id, { body: { ...source, canManage: true } });
            const homeWrites: Array<{ path: string; input: unknown }> = [];
            const connection = await restoreServerAccountForTest({
                serverUrl: homeOrigin, serverIdentityId: serverId, accountId: account.id, credentials,
                configureSocket: configureConnectedServerSocketBoundary,
                request: async (url, init) => {
                    const address = new URL(String(url));
                    if (!['/v1/deployments/', '/v1/account/saved-secrets/', '/v1/broker/'].some(prefix => address.pathname.startsWith(prefix))) {
                        return homes.request(url, init);
                    }
                    const body = init?.body == null ? undefined : String(init.body);
                    expect(body ?? '').not.toContain(fixtureKey);
                    if (init?.method === 'POST') homeWrites.push({ path: address.pathname, input: JSON.parse(body ?? '{}') });
                    const reply = await app.inject({ method: (init?.method ?? 'GET') as 'GET' | 'POST',
                        url: address.pathname + address.search, headers: Object.fromEntries(new Headers(init?.headers)), payload: body });
                    expect(reply.body).not.toContain(fixtureKey);
                    transport.push('Home ' + address.pathname + ' ' + reply.statusCode + ' ' + (reply.json().errorCode ?? reply.json().error ?? ''));
                    return new Response(reply.body, { status: reply.statusCode });
                },
            });
            onTestFinished(() => connection.dispose());
            const [
                React, { renderScreen, act }, { DeploymentPlatformTargetEditor }, { createDeploymentActions },
                { ActionInputFields },
                { captureLazyActionAccountContext }, config, { installPortableAccountPluginReleaseForTest }, vercelPlugin,
            ] = await Promise.all([
                import('react'), import('../../../../ui/sources/dev/testkit'),
                import('../../../../ui/sources/components/projects/deployments/DeploymentPlatformTargetSheet'),
                import('../../../../ui/sources/components/projects/deployments/deploymentActions'),
                import('../../../../ui/sources/components/sessions/actions/ActionInputFields'),
                import('../../../../ui/sources/sync/ops/actions/actionAccountContext'),
                import('../../../../ui/sources/sync/runtime/appConfig'),
                import('../../../../ui/sources/dev/testkit/harness/portableAccountPlugin'),
                import('../../../../../packages/plugins/deploy-vercel/src/index'),
            ]);
            const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: {
                v: 1, homeOrigin, homeId: serverId, brokerId, proofLifetimeMs,
                wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                callbackUrl: brokerOrigin + '/v1/broker/oauth/callback', appCallbackUrl: homeOrigin + '/oauth/connected-account/callback',
            } });
            onTestFinished(() => { pin.mockRestore(); });
            const appAccount = await captureLazyActionAccountContext(connection.serverId);
            onTestFinished(() => appAccount.dispose());
            const lifetime = appAccount.accountLifetime;
            const installed = await installPortableAccountPluginReleaseForTest({
                manifest: vercelPlugin.manifest, activate: vercelPlugin.activateAccount, accountLifetime: lifetime, publishProjection: true,
            });
            onTestFinished(() => installed.dispose());
            const onClose = vi.fn();
            const actions = createDeploymentActions(lifetime, source.source.id);
            const editor = (repositoryBranch: string) => React.createElement(DeploymentPlatformTargetEditor, {
                lifetime, name: 'Production', environment: { id: environment.environmentId, revision: environment.revision,
                    projectSourceId: source.source.id, definition: { kind: 'repository' }, controllerMachineId: null, repositoryBranch },
                ownerAccountId: account.id, actions, onClose, onApproval: () => {},
                initialTargetKey: pluginId + '/runtime', sourceMethod: 'gitIntegration',
            });
            const screen = await renderScreen(editor('release'));
            try {
                const waitFor = (assertion: () => void) => vi.waitFor(assertion, { timeout: 5000 });
                const diagnostic = () => transport.join(' | ') + ' ' + screen.getTextContent();
                const selectOption = async (path: string, value: unknown) => {
                    const field = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === path);
                    await waitFor(() => {
                        expect(field()?.props.resolveFieldOptions(field()?.props.fields[0]), diagnostic())
                            .toEqual(expect.arrayContaining([expect.objectContaining({ value })]));
                    });
                    await act(async () => field()?.props.onPatch({ [path]: value }));
                };
                const value = 'project-deployments.platform.homeToken.value';
                const check = 'project-deployments.platform.check';
                const link = 'project-deployments.platform.link';
                const waitForButton = (id: string) => waitFor(() => {
                    expect(screen.findByTestId(id)?.props.disabled, diagnostic()).toBe(false);
                });
                await waitFor(() => expect(screen.findByTestId(value), screen.getTextContent()).not.toBeNull());
                await act(async () => screen.changeTextByTestId(value, fixtureKey));
                await screen.pressByTestIdAsync('project-deployments.platform.homeToken.save');
                const saveFailure = 'project-deployments.platform.homeToken.saveFailed';
                await waitFor(() => expect(Boolean(screen.findByTestId(saveFailure))
                    || screen.findByTestId('project-deployments.platform.homeToken') !== null, diagnostic()).toBe(true));
                expect(screen.findByTestId(saveFailure), diagnostic()).toBeNull();
                await selectOption('providerEnvironment', normalEnvironment);
                await waitForButton(check);
                await screen.pressByTestIdAsync(check);
                await waitFor(() => expect(screen.getTextContent(), diagnostic()).toContain('release'));
                expect(screen.getTextContent()).toContain('main');
                expect(screen.findByTestId(value)?.props.value).toBe(fixtureKey);
                expect(screen.findByTestId(link)).toBeNull();
                await screen.update(editor('main'));
                await waitForButton(check);
                await screen.pressByTestIdAsync(check);
                await waitForButton(link);
                await screen.pressByTestIdAsync(link);
                await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
                const linked = await db.deploymentTargetLink.findFirstOrThrow({ where: { environmentId: environment.environmentId } });
                expect(linked.targetKind).toBe('vercel');
                expect(homeWrites.find(write => write.path.endsWith('/targets'))?.input).toMatchObject({
                    hostedProvider: { v: { targetClaim: { v: 1, signature: expect.any(String) } } },
                });
                const stored = homeWrites.find(write => write.path === '/v1/account/saved-secrets/resources');
                expect(stored?.input).toMatchObject({ storedContent: { broker: { entryDigest: expect.any(String) } } });
                if (!stored?.input || typeof stored.input !== 'object' || !('resourceId' in stored.input)
                    || typeof stored.input.resourceId !== 'string') throw new Error('Expected the saved resource ID');
                const { resourceId } = stored.input;
                const row = await db.savedSecretResource.findUniqueOrThrow({ where: { id: resourceId } });
                expect(JSON.stringify(row)).not.toContain(fixtureKey);
                const unsignedCheck = {
                    serverId, projectSourceId: source.source.id, environmentId: environment.environmentId, controllerMachineId: null,
                    ...vercel, hostedCredential: { resourceId, resourceRevision: 1 },
                };
                const relayCount = transport.length;
                const ownerRefusal = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, unsignedCheck, credentials.token);
                expect(ownerRefusal.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                const agentRefusal = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, unsignedCheck, agent, 'account_automation');
                expect(agentRefusal.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                expect(transport).toHaveLength(relayCount);
            } finally {
                await screen.unmount();
            }
        });
    });

    it.each([
        ['uses the owner’s broker consent through deployment in a plain Account', 'plain', 'owner'],
        ['uses the owner’s broker consent through deployment in an e2ee Account', 'e2ee', 'owner'],
        ['restores a Team member’s deployment Use from a plain Account', 'plain', 'member'],
        ['restores a later member’s deployment Use from an e2ee Account', 'e2ee', 'later member'],
    ] as const)('%s', async (_title, mode, scenario) => {
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED', '1');
        const recoverySecret = randomBytes(32);
        const brokerPlatformKey = 'fixture-token-kept-by-the-private-broker';
        let disconnectApp: (() => void) | undefined;
        await withHostedDeploymentFixture(async ({ source, account, stranger, other, person, app, post, linkTarget, provider }) => {
            const credential = { resourceId: randomUUID(), resourceRevision: 1 };
            const { BROKER_ENTRIES_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, HOME_BROKER_JOBS_PATH_V1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
            const { DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
            const { prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal, sealInstalledBrokerOperand } =
                await import('../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming');
            const { consentDeploymentSavedSecretWithBroker, readSavedSecretBrokerEntry } =
                await import('../../../../ui/sources/sync/ops/settings/deploymentSavedSecretBroker');
            const { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1, sealSavedSecretResourceStoredContentV1 } =
                await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
            const { enrollE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } = await import('@/testkit/accountEncryption');
            const { createPrivateDeploymentBroker } = await import('./privateBroker/privateDeploymentBroker');
            const brokerId = 'private-broker';
            const proofLifetimeMs = 60_000;
            const keyId = 'saved-secret-fixture';
            const origin = 'https://private-broker.invalid';
            const submitToken = randomBytes(32).toString('base64url');
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
            const token = mode === 'e2ee' ? await inTx(tx => auth.createKeyChallengeTokenInTx(tx, account.id, undefined, {
                kind: 'account', authority: 'present_user', signIn: 'new',
            })) : person;
            const authority = {
                homeId: serverId, accountId: account.id, isCurrent: () => true, encryptionMode: mode,
                credentials: mode === 'plain' ? { token } : { token, secret: encodeBase64(recoverySecret, 'base64url') },
            };
            nativeSecureStore.clear();
            asyncStorage.clear();
            if (mode === 'e2ee') await enrollE2eeFixtureAccount(account.id, recoverySecret);
            const storage = await createBrokerTestDatabase();
            try {
                const cancellations: string[] = [];
                const statusReads: string[] = [];
                const markerReads: string[] = [];
                let lostCreate: {
                    pause?: { started: PromiseWithResolvers<void>; finish: PromiseWithResolvers<void> };
                    operationId?: string;
                    matches: number;
                    refuse?: true;
                } | undefined;
                let providerStatus: 'unavailable' | 'BUILDING' | 'READY' | 'ERROR' | 'UNRECOGNIZED' = 'READY';
                const variableWrites: { key: string; value: string; type: string; target: string[] }[] = [];
                const vendorVariables = new Map<string, (typeof variableWrites)[number] & { id: string; updatedAt: number }>();
                let disconnectBroker: (() => void) | undefined;
                const broker = await createPrivateDeploymentBroker({
                    databaseUrl: storage.url, brokerId, proofLifetimeMs, key: { keyId, publicKey, privateKey },
                    submissionTokens: [{ homeId: serverId, token: submitToken }],
                    fetchProvider: async (url, init) => {
                        expect(init?.redirect).toBe('manual');
                        const address = new URL(String(url));
                        const { pathname } = address;
                        if (pathname === '/v10/projects/prj_exact/env' || pathname.startsWith('/v9/projects/prj_exact/env/')) {
                            expect(address.origin).toBe('https://api.vercel.com');
                            expect(address.searchParams.get('teamId')).toBe('team_exact');
                            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${brokerPlatformKey}`);
                            if (init?.method === 'GET') return Response.json({ envs: [...vendorVariables.values()] });
                            expect(['POST', 'PATCH']).toContain(init?.method);
                            const body = typeof init?.body === 'string' ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
                            const parsed = JSON.parse(body) as (typeof variableWrites)[number] | typeof variableWrites;
                            const created = [];
                            const failed = [];
                            for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
                                expect(row.target).toEqual(['production']);
                                variableWrites.push(row);
                                if (row.key === 'REFUSED') {
                                    failed.push({ error: { envVarKey: row.key, message: row.value, value: row.value } });
                                } else {
                                    const stored = { ...row, id: row.key, updatedAt: variableWrites.length };
                                    vendorVariables.set(row.key, stored);
                                    created.push(stored);
                                }
                            }
                            if (disconnectApp) {
                                // The writes have reached Vercel, but its result has not returned yet.
                                expect(disconnectBroker).toBeTypeOf('function');
                                disconnectApp();
                                disconnectApp = undefined;
                                disconnectBroker?.();
                                init?.signal?.throwIfAborted();
                            }
                            return Response.json(init?.method === 'PATCH' ? created[0] : { created, failed });
                        }
                        if (pathname.endsWith('/cancel')) {
                            cancellations.push(pathname);
                            expect(init?.method).toBe('PATCH');
                            return Response.json({ id: 'dpl_exact', target: 'production', readyState: 'CANCELED' });
                        }
                        if (pathname === '/v9/projects/prj_exact/custom-environments') {
                            expect(init?.method).toBe('GET');
                            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${brokerPlatformKey}`);
                            return Response.json({ environments: [] });
                        }
                        if (pathname === '/v9/projects/prj_unlinked') {
                            return Response.json({ ...apiTargets[0].respond('/v9/projects/prj_exact'), id: 'prj_unlinked' });
                        }
                        if (pathname.startsWith('/v1/integrations') || pathname === '/v9/projects/prj_exact' && init?.method === 'GET') {
                            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${brokerPlatformKey}`);
                            return Response.json({ ...apiTargets[0].respond(pathname),
                                targets: { production: { id: 'dpl_exact', aliasAssigned: true } },
                                lastAliasRequest: { type: 'rollback', toDeploymentId: 'dpl_exact', jobStatus: 'succeeded' } });
                        }
                        if (pathname === '/v3/deployments/dpl_exact/events') {
                            expect(init?.method).toBe('GET');
                            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${brokerPlatformKey}`);
                            return Response.json([{ type: 'stderr', payload: {
                                text: `Build failed: ${brokerPlatformKey}`,
                            } }]);
                        }
                        if (pathname.startsWith('/v13/deployments/')) {
                            statusReads.push(pathname);
                            expect(init?.method).toBe('GET');
                            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${brokerPlatformKey}`);
                            if (providerStatus === 'unavailable') return Response.json({ error: { code: 'forbidden' } }, { status: 403 });
                            return Response.json({ id: 'dpl_exact', projectId: 'prj_exact', target: 'production',
                                readyState: providerStatus, aliasAssigned: providerStatus === 'READY' });
                        }
                        if (pathname === '/v7/deployments') {
                            expect(init?.method).toBe('GET');
                            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${brokerPlatformKey}`);
                            const operationId = address.searchParams.get('meta-happierDeploymentOperationId');
                            expect(operationId).toBe(lostCreate?.operationId);
                            expect(address.searchParams.get('projectId')).toBe('prj_exact');
                            expect(address.searchParams.get('teamId')).toBe('team_exact');
                            if (!operationId) throw new Error('Expected the admitted operation in the provider query');
                            markerReads.push(operationId);
                            return Response.json({ pagination: { next: null }, deployments: Array.from(
                                { length: lostCreate?.matches ?? 0 }, (_, i) => ({
                                    uid: i === 0 ? 'dpl_exact' : 'dpl_other', projectId: 'prj_exact',
                                    meta: { happierDeploymentOperationId: operationId },
                                }),
                            ) });
                        }
                        const response = await provider(url, { ...init, redirect: 'error' });
                        if (scenario !== 'owner' || pathname !== '/v13/deployments' || init?.method !== 'POST') return response;
                        if (lostCreate) {
                            const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array));
                            lostCreate.operationId = body.meta?.happierDeploymentOperationId;
                            if (lostCreate.refuse) return Response.json({ error: { code: 'forbidden' } }, { status: 403 });
                            lostCreate.pause?.started.resolve();
                            await lostCreate.pause?.finish.promise;
                            throw new TypeError('Connection lost after Vercel created the deployment');
                        }
                        return Response.json({ ...await response.json(), readyState: 'BUILDING', aliasAssigned: false });
                    },
                    resolveProviderAddresses: async () => ['93.184.215.14'],
                });
                broker.app.addHook('preHandler', (request, reply, done) => {
                    if (request.headers['x-test-variable-disconnect']) {
                        disconnectBroker = captureRequestClose(reply);
                    }
                    done();
                });
                const observationResponses: number[] = [];
                const observationStates: unknown[] = [];
                let brokerReachable = true;
                const relay = vi.fn<typeof fetch>(async (url, init) => {
                    const address = new URL(String(url));
                    expect(address.origin).toBe(origin);
                    if (!brokerReachable) {
                        throw new TypeError('fetch failed', { cause: Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }) });
                    }
                    const headers = new Headers(init?.headers);
                    const disconnecting = Boolean(disconnectApp);
                    if (disconnecting) headers.set('x-test-variable-disconnect', '1');
                    const reply = await broker.app.inject({ method: 'POST', url: address.pathname + address.search,
                        headers: Object.fromEntries(headers), payload: String(init?.body) });
                    if (disconnecting) init?.signal?.throwIfAborted();
                    if (address.searchParams.get('observe') === '1') {
                        observationResponses.push(reply.statusCode);
                        observationStates.push(reply.json().result?.state);
                    }
                    return new Response(reply.body, { status: reply.statusCode });
                });
                vi.stubGlobal('fetch', relay);
                try {
                    const appBroker = {
                        authority: async () => authority,
                        pin: { brokerId, proofLifetimeMs, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') } },
                        post: async (route: string, body: unknown) => {
                            if (!body || typeof body !== 'object') throw new Error('Expected a signed Broker request');
                            const response = await post(route, body);
                            expect(response.statusCode, response.body).toBe(201);
                            return response.json();
                        },
                    };
                    const name = 'API deploy key';
                    const kind = 'token' as const;
                    const content = await consentDeploymentSavedSecretWithBroker(appBroker, {
                        mode, resourceId: credential.resourceId, revision: credential.resourceRevision,
                        name, kind, value: brokerPlatformKey,
                        consent: HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1,
                    });
                    const entry = readSavedSecretBrokerEntry(content);
                    if (!entry) throw new Error('Expected the App to keep the enrolled entry');
                    const resourceDataKey = randomBytes(32);
                    const stored = mode === 'plain'
                        ? sealSavedSecretResourceStoredContentV1({ mode, resourceId: credential.resourceId, content })
                        : sealSavedSecretResourceStoredContentV1({ mode, resourceId: credential.resourceId, content, resourceDataKey, randomBytes });
                    expect(JSON.stringify(stored)).not.toContain(brokerPlatformKey);
                    const created = await post('/v1/account/saved-secrets/resources', {
                        resourceId: credential.resourceId, ...(mode === 'plain' ? { displayName: name } : {}), kind,
                        encryptionMode: mode, storedContent: stored,
                        ...(mode === 'e2ee' ? { keyEnvelopes: [
                            await sealResourceRecipientEnvelopeFixture(account.id, 'saved-secret', resourceDataKey),
                        ] } : {}),
                    });
                    expect(created.statusCode, created.body).toBe(200);
                    const renamed = { ...content, name: 'Renamed deploy key' };
                    const renamedContent = mode === 'plain'
                        ? sealSavedSecretResourceStoredContentV1({ mode, resourceId: credential.resourceId, content: renamed })
                        : sealSavedSecretResourceStoredContentV1({ mode, resourceId: credential.resourceId,
                            content: renamed, resourceDataKey, randomBytes });
                    expect(renamedContent.broker?.entryDigest).toBe(entry.entryDigest);
                    const renameKey = async () => {
                        const renamedReply = await post('/v1/account/saved-secrets/resources/update', {
                            resourceId: credential.resourceId, expectedRevision: credential.resourceRevision,
                            ...(mode === 'plain' ? { displayName: renamed.name } : {}),
                            kind, storedContent: renamedContent,
                        });
                        expect(renamedReply.statusCode, renamedReply.body).toBe(200);
                        credential.resourceRevision = renamedReply.json<{ revision: number }>().revision;
                        expect(credential.resourceRevision).toBe(2);
                    };
                    if (scenario !== 'owner') {
                        const { runTeamSavedKeyDeploymentJourney } = await import('./teamSavedKeyDeploymentJourney.composed.testkit');
                        await runTeamSavedKeyDeploymentJourney({
                            mode, laterMember: scenario === 'later member', homeId: serverId, brokerId, proofLifetimeMs,
                            wrappingKey: appBroker.pin.wrappingKey, brokerOrigin: origin, provider, home: app,
                            owner: { accountId: account.id, credentials: authority.credentials }, repository: source.source.repository,
                            credential, renameKey, pluginId, sha,
                        });
                        return;
                    }
                    await renameKey();
                    const grantsReply = await post('/v1/account/saved-secrets/resources/grants', {
                        resourceId: credential.resourceId, expectedRevision: credential.resourceRevision,
                        accountGrants: [], teamGrants: [], groupGrants: [],
                    });
                    expect(grantsReply.statusCode, grantsReply.body).toBe(200);
                    credential.resourceRevision = grantsReply.json<{ revision: number }>().revision;
                    expect(credential.resourceRevision).toBe(3);
                    const credentialList = '/v1/account/saved-secrets/resources/hosted-credentials';
                    const selection = { resourceId: credential.resourceId, purpose: 'api_deploy' };
                    const pinned = await post(credentialList, selection);
                    expect(pinned.statusCode, pinned.body).toBe(200);
                    expect(pinned.json()).toMatchObject({ resources: [{ resourceId: credential.resourceId,
                        revision: credential.resourceRevision, source: 'standalone' }] });
                    expect(pinned.body).not.toContain(brokerPlatformKey);
                    expect((await post(credentialList, selection, other)).statusCode).toBe(404);
                    const claim = {
                        sourceMethod: 'gitIntegration', credentialPrincipal: {
                            kind: 'account', accountId: account.id,
                            purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                            target: { kind: 'hosted', hostedCredential: credential },
                        },
                        providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
                        providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                        repositoryAccess: { status: 'ready', repository: { ...gitRepository, kind: 'github' } },
                        preparedNative: { projectName: 'fixture', gitSource: { type: 'github', repoId: '123' } },
                    } as const;
                    const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: claim,
                        includeHostedBrokerEntry: true });
                    expect(linked.json(), linked.body).toMatchObject({ ok: true, hostedBrokerEntry: {
                        entryMaterial: { resourceId: credential.resourceId, entry: { revision: credential.resourceRevision } },
                        accountCurrentness: { mode },
                    } });
                    expect(linked.statusCode, linked.body).toBe(200);
                    let { targetLinkId, targetLinkRevision } = linked.json<{ targetLinkId: string; targetLinkRevision: number }>();
                    const scope = { serverId, environmentId: env.environmentId, targetLinkId, hostedCredential: credential };
                    const press = async (role: 'deploy' | 'rollback', prior?: { deploymentId: string; revision: number }) => {
                        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: env.environmentId } });
                        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                        const operationId = randomUUID();
                        const operands = {
                            v: 1, serverId, environmentId: env.environmentId, expectedRevision: environment.revision,
                            targetLinkId, expectedTargetLinkRevision: link.revision, actionOperationId: operationId,
                            credentialPrincipal: claim.credentialPrincipal, providerIdentity: claim.providerIdentity,
                            providerEnvironment: claim.providerEnvironment, repositoryAccess: claim.repositoryAccess,
                            preparedNative: claim.preparedNative,
                            ...(prior ? { priorDeployment: { environmentId: env.environmentId, deploymentId: prior.deploymentId,
                                expectedRevision: prior.revision, providerDeploymentId: 'dpl_exact' } }
                                : { sourceMethod: 'gitIntegration', sourceIntent: { kind: 'repositoryRef',
                                    projectSourceId: source.source.id, sourceRevision: source.source.revision, commitSha: sha } }),
                        };
                        const job = await prepareInstalledBrokerPress(authority, {
                            brokerId, proofLifetimeMs, operationId, entries: [entry],
                            actionId: role === 'deploy' ? DEPLOYMENT_DEPLOY_ACTION_ID_V1 : DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
                            input: projectNativeJsonValueForTransport({ target: `${pluginId}/vercel`, role, operands }),
                        });
                        if (!job) throw new Error('Expected the installed device to sign the operation');
                        return job;
                    };
                    const homeOrigin = 'https://deployment-home.test';
                    const homes = createHomeGovernanceHarness();
                    installHomeGovernanceBoundaries(homes);
                    const appServerId = await homes.addHome({
                        name: 'Deployment Home', serverUrl: homeOrigin, serverIdentityId: serverId,
                        accountId: account.id, credentials: authority.credentials, accountEncryptionMode: mode,
                    });
                    const effectRequests = new Map<string, Record<string, unknown>>();
                    let variableExchange: { route: string; method: string; request: string; response: string }[] | undefined;
                    let disconnectOperationId: string | undefined;
                    let refuseUnexpectedDeploy = false;
                    let refuseRecipientMaterial = false;
                    const homeRequests: string[] = [];
                    const connection = await restoreServerAccountForTest({
                        serverUrl: homeOrigin, serverIdentityId: serverId, accountId: account.id, credentials: authority.credentials,
                        configureSocket: configureConnectedServerSocketBoundary,
                        request: async (url, init) => {
                            const address = new URL(String(url));
                            if (address.pathname !== AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
                                homeRequests.push(`${init?.method ?? 'GET'} ${address.pathname}`);
                            }
                            const artifactRoute = address.pathname === '/v1/artifacts' || address.pathname.startsWith('/v1/artifacts/');
                            if (!artifactRoute && address.pathname !== ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1
                                && !['/v1/deployments/', '/v1/account/saved-secrets/', '/v1/teams/', '/v2/teams/', '/v1/kv',
                                    '/v1/account/private-labels/', '/v1/broker/'].some(prefix => address.pathname.startsWith(prefix))) {
                                return homes.request(url, init);
                            }
                            if (init?.body && address.pathname.startsWith(path)) {
                                effectRequests.set(address.pathname, JSON.parse(String(init.body)));
                            }
                            if (refuseUnexpectedDeploy && address.pathname === `${path}/deploy`) {
                                throw new Error('This press may not reach the deployment route');
                            }
                            const headers = new Headers(init?.headers);
                            if (address.pathname.endsWith('/bindings') && init?.body
                                && disconnectOperationId && effectRequests.get(address.pathname)?.actionOperationId === disconnectOperationId) {
                                headers.set('x-test-variable-disconnect', '1');
                            }
                            if (refuseRecipientMaterial && init?.method === 'PUT' && address.pathname.endsWith('/direct-material')) {
                                refuseRecipientMaterial = false;
                                return Response.json({ error: 'broker_unavailable' }, { status: 503 });
                            }
                            const answer = await app.inject({
                                method: (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT', url: address.pathname + address.search,
                                headers: Object.fromEntries(headers), payload: init?.body ? String(init.body) : undefined,
                            });
                            variableExchange?.push({ route: address.pathname, method: init?.method ?? 'GET',
                                request: init?.body == null ? '' : String(init.body), response: answer.body });
                            return new Response(answer.body, { status: answer.statusCode });
                        },
                    });
                    onTestFinished(() => connection.dispose());
                    const [accountModule, config, appActions, jobs, appUiActions, presentation, readTransport] = await Promise.all([
                        import('../../../../ui/sources/sync/ops/actions/actionAccountContext'),
                        import('../../../../ui/sources/sync/runtime/appConfig'),
                        import('../../../../ui/sources/sync/api/deployments/deploymentActions'),
                        import('@happier-dev/protocol/broker/brokerJobV1'),
                        import('../../../../ui/sources/components/projects/deployments/deploymentActions'),
                        import('../../../../ui/sources/components/projects/deployments/deploymentPresentation'),
                        import('../../../../ui/sources/components/projects/deployments/deploymentReadTransport'),
                    ]);
                    const installedConfig = { happierCloudBrokerPin: {
                        v: 1 as const, homeOrigin, homeId: serverId, brokerId, proofLifetimeMs,
                        wrappingKey: appBroker.pin.wrappingKey, callbackUrl: origin + '/v1/broker/oauth/callback',
                        appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
                    } };
                    const appConfig = vi.spyOn(config, 'loadAppConfig').mockReturnValue(installedConfig);
                    const appAccount = await accountModule.captureLazyActionAccountContext(connection.serverId);
                    onTestFinished(() => appAccount.dispose());
                    const team = await db.team.create({ data: { name: 'Deployment key recipients' } });
                    const { createEnrolledE2eeFixtureAccount } = await import('@/testkit/accountEncryption');
                    const member = await createEnrolledE2eeFixtureAccount();
                    await db.teamMembership.createMany({ data: [
                        { teamId: team.id, accountId: account.id, role: 'owner' },
                        { teamId: team.id, accountId: member.id, role: 'member' },
                    ] });
                    const teamScope = { serverId: connection.serverId, accountId: account.id };
                    const address = { serverId: connection.serverId, teamId: team.id };
                    const { listTeamCredentialSourceCandidates, getTeamCredentialResource } =
                        await import('../../../../ui/sources/sync/ops/teams/teamCredentialOperations');
                    const { submitTeamCredentialOffer } =
                        await import('../../../../ui/sources/components/settings/teams/credentials/teamCredentialOfferSubmit');
                    const candidates = await listTeamCredentialSourceCandidates({ scope: teamScope, address });
                    if (candidates.kind !== 'succeeded') throw new Error(JSON.stringify(candidates));
                    const candidate = candidates.value.candidates.find(({ source }) => source.kind === 'saved_secret'
                        && source.resourceId === credential.resourceId);
                    expect(candidate?.source).toMatchObject(credential);
                    if (candidate?.secretLocation !== 'broker') throw new Error('Expected the renamed Broker key in the Team picker');
                    const offerInput = {
                        scope: teamScope, address, name: renamed.name, attempt: { resourceId: randomUUID() },
                        source: candidate.source, secretLocation: candidate.secretLocation, confirmedByPresentUser: true,
                        share: {}, deliveryPolicy: { preferredAllowedModes: ['brokered'] },
                        sessionUsePolicy: 'personal_allowed', brokerPlacement: null, requestPolicy: null,
                        allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
                    } satisfies Parameters<typeof submitTeamCredentialOffer>[0];
                    const offer = await submitTeamCredentialOffer(offerInput);
                    if (offer.kind !== 'succeeded') {
                        throw new Error(JSON.stringify({ offer, requests: homeRequests.slice(-12) }));
                    }
                    const { readHostedDeploymentCredentialUseInTx } = await import('../teams/credentials/privateBrokerRecipient');
                    const permission = await inTx(tx => readHostedDeploymentCredentialUseInTx(tx, {
                        homeId: serverId, requesterAccountId: member.id, authentication: {},
                        environment: { id: env.environmentId, owner: { kind: 'team', teamId: team.id } },
                        credential: { ...credential, teamCredentialResourceId: offer.value.id },
                    }));
                    expect(permission).toMatchObject({ ok: true });
                    const detail = await getTeamCredentialResource({ scope: teamScope, resourceId: offer.value.id });
                    expect(detail).toMatchObject({ kind: 'succeeded', value: { readiness: { kind: 'available' } } });

                    const retryInput = { ...offerInput, attempt: { resourceId: randomUUID() } };
                    refuseRecipientMaterial = true;
                    expect(await submitTeamCredentialOffer(retryInput)).toMatchObject({
                        kind: 'failed', failure: { code: 'broker_unavailable' },
                    });
                    const reopened = await getTeamCredentialResource({ scope: teamScope, resourceId: retryInput.attempt.resourceId });
                    expect(reopened).toMatchObject({ kind: 'succeeded', value: {
                        brokerPlacement: null, readiness: { kind: 'source_unavailable', reason: 'share_again_required' },
                    } });
                    expect(await submitTeamCredentialOffer(retryInput)).toMatchObject({
                        kind: 'succeeded', value: { id: retryInput.attempt.resourceId },
                    });
                    expect(await getTeamCredentialResource({ scope: teamScope, resourceId: retryInput.attempt.resourceId }))
                        .toMatchObject({ kind: 'succeeded', value: { readiness: { kind: 'available' } } });
                    const appDeploy = appActions.createUiDeploymentActionDeps(appAccount).deploymentAction!;
                    const appUi = appUiActions.createDeploymentActions(appAccount.accountLifetime);
                    const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: env.environmentId } });
                    const checkInput = {
                        serverId, projectSourceId: source.source.id, environmentId: env.environmentId,
                        controllerMachineId: null, target: { pluginId, localId: 'runtime' },
                        hostedCredential: credential, fields: { providerAccountId: 'team_exact', projectId: 'prj_exact' },
                    };
                    const unsignedRead = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, checkInput);
                    expect(unsignedRead.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    const check = appActions.createUiDeploymentActionDeps(appAccount).deploymentTargetCheck!;
                    const checkSelected = (environmentRevision: number, branch?: string, projectId = checkInput.fields.projectId) => check({
                        ...checkInput, serverId: connection.serverId, ...(branch === undefined ? {} : { branch }),
                        fields: { ...checkInput.fields, projectId, providerEnvironment: normalEnvironment },
                        brokerReview: { repository: { ...gitRepository, kind: 'github' }, environmentRevision,
                            inspectActionId: claim.credentialPrincipal.purpose.consumer.localId, purpose: claim.credentialPrincipal.purpose.purpose },
                    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }, vi.fn());
                    const relayed = relay.mock.calls.length;
                    await expect(checkSelected(environment.revision + 1)).resolves.toMatchObject({
                        ok: false, errorCode: 'deployment_conflict',
                    });
                    expect(relay.mock.calls).toHaveLength(relayed);
                    await expect(checkSelected(environment.revision, 'release')).resolves.toMatchObject({
                        kind: 'alreadyLinked', association: { targetLinkId },
                    });
                    await expect(checkSelected(environment.revision, 'release', 'prj_unlinked')).resolves.toMatchObject({
                        ok: false, errorCode: 'deployment_conflict', details: { branch: 'release', checkedBranch: 'main' },
                    });
                    await expect(checkSelected(environment.revision, 'main', 'prj_unlinked')).resolves.toMatchObject({
                        kind: 'ready', provider: { preparedNative: { gitBranch: 'main' } },
                    });
                    const options = await appActions.readHostedDeploymentTargetOptions({
                        ...checkInput, serverId: connection.serverId, fieldPath: 'providerEnvironment',
                    }, { accountLifetime: appAccount.accountLifetime });
                    expect(options).toMatchObject({ options: [
                        { value: { kind: 'native', selection: { kind: 'production' } } },
                        { value: { kind: 'native', selection: { kind: 'preview' } } },
                    ] });
                    const reads = relay.mock.calls.filter(([url]) => new URL(String(url)).pathname === BROKER_JOBS_PATH_V1);
                    expect(reads).toHaveLength(4);
                    const signedOption = jobs.BrokerJobV1Schema.parse(JSON.parse(String(reads[3]![1]?.body)));
                    const optionsSelection = { ...checkInput, fieldPath: 'providerEnvironment' };
                    expect((await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                        ...optionsSelection, brokerJob: signedOption,
                    }, other)).statusCode).toBe(404);
                    const recipientSelection = {
                        serverId, target: checkInput.target, fields: checkInput.fields, controllerMachineId: null, hostedCredential: credential,
                        newProject: { name: 'Recipient Project', requestKey: randomUUID(), repository: source.source.repository,
                            owner: { kind: 'account', accountId: stranger.id } },
                    };
                    const beforeShare = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, recipientSelection, other);
                    expect(beforeShare.json(), beforeShare.body).toMatchObject({ ok: false, errorCode: 'resource_not_found' });
                    await db.savedSecretAccountGrant.create({ data: {
                        resourceId: credential.resourceId, accountId: stranger.id, createdByAccountId: account.id,
                    } });
                    for (const request of [recipientSelection, { ...recipientSelection, fieldPath: 'providerEnvironment' }]) {
                        const recipient = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, request, other);
                        expect(recipient.statusCode, recipient.body).toBe(403);
                        expect(recipient.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_owner_required' });
                    }
                    const recipientProject = await inTx(tx => createProjectSourceInTx(tx, stranger.id, {
                        serverId, requestKey: randomUUID(), name: 'Recipient Project', audience: [], repository: source.source.repository,
                    }));
                    if (!recipientProject.ok) throw new Error(recipientProject.error);
                    const recipientEnvironment = DeploymentEnvironmentCreateResultV1Schema.parse((await post('/v1/deployments/environments', {
                        serverId, projectSourceId: recipientProject.source.id, requestKey: randomUUID(), controllerMachineId: null,
                        name: 'Recipient Environment', purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers',
                        definition: { from: 'repository', ref: 'main' },
                    }, other)).json());
                    if (!recipientEnvironment.ok) throw new Error(recipientEnvironment.error);
                    const recipientLink = await post(`/v1/deployments/environments/${recipientEnvironment.environmentId}/targets`, {
                        serverId, environmentId: recipientEnvironment.environmentId, expectedRevision: recipientEnvironment.revision,
                        requestKey: randomUUID(), role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                        source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                        hostedProvider: { t: 'plain', v: { ...claim, credentialPrincipal: { ...claim.credentialPrincipal, accountId: stranger.id } } },
                    }, other);
                    expect(recipientLink.json(), recipientLink.body).toMatchObject({ ok: false, errorCode: 'broker_credential_owner_required' });
                    expect(recipientLink.statusCode).toBe(403);
                    expect((await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                        ...optionsSelection, fieldPath: 'projectId', brokerJob: signedOption,
                    })).json()).toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
                    expect(relay.mock.calls.filter(([url]) => new URL(String(url)).pathname === BROKER_JOBS_PATH_V1)).toHaveLength(4);
                    relay.mockClear();
                    const readEnvironment = appActions.createUiDeploymentActionDeps(appAccount, () => {}).deploymentAction!;
                    const readDetail = () => readEnvironment(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, {
                        serverId: connection.serverId, environmentId: env.environmentId,
                    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
                    const controller = createDeploymentReadControllerV1({
                        scope: { serverId, accountId: account.id, projectSourceId: source.source.id },
                        transport: readTransport.createDeploymentReadTransport(appAccount.accountLifetime),
                    });
                    onTestFinished(() => controller.retire());
                    const page = controller.acquireEnvironment(env.environmentId, { mounted: true, visible: true, focused: true });
                    await page.refresh();
                    const currentPagePress = () => {
                        const target = presentation.readHostedDeploymentTarget(page.getSnapshot().value, targetLinkId,
                            { operation: 'vercel.deploy', commitSha: sha }, { source: source.source });
                        expect(target).toMatchObject({ hostedBrokerEntry: {
                            entryMaterial: { resourceId: credential.resourceId, entry: { revision: credential.resourceRevision } },
                            accountCurrentness: { mode },
                        } });
                        if (!target?.hostedBrokerEntry || !target.hostedReview) throw new Error('Expected the page to hold the owner’s deploy review');
                        return { ...target, hostedReview: target.hostedReview, hostedBrokerEntry: target.hostedBrokerEntry,
                            environmentId: env.environmentId, commitSha: sha };
                    };
                    let { hostedBrokerEntry, ...deploymentInput } = currentPagePress();
                    const ordinary = await appDeploy(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, {
                        serverId: connection.serverId, environmentId: env.environmentId,
                    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
                    expect(ordinary).not.toHaveProperty('hostedBrokerEntry');
                    const answerOf = (press: Promise<unknown>) => press.catch((error: { code?: string; details?: unknown }) =>
                        ({ ok: false, errorCode: error.code, details: error.details }));
                    // The native Action reads the ordinary Environment approval scope before the Home refuses.
                    homeRequests.length = 0;
                    expect(await answerOf(appUi.deploy(deploymentInput, { confirmed: true })))
                        .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    expect(homeRequests).toEqual([`GET ${path}`, `POST ${path}/deploy`]);
                    expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(0);
                    expect(provider).not.toHaveBeenCalled();

                    const uiContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
                    const expectNoJob = async (press: () => Promise<unknown>, name: string,
                        refusal: object = { errorCode: 'client_required', details: { requiredFact: 'targetLinkedForEnvironment' } }) => {
                        const relayed = relay.mock.calls.length;
                        const writes = provider.mock.calls.length;
                        homeRequests.length = 0;
                        expect(await answerOf(press()), name).toMatchObject({ ok: false, ...refusal });
                        expect(homeRequests, name).toEqual([`GET ${path}`]);
                        expect(relay.mock.calls, name).toHaveLength(relayed);
                        expect(provider.mock.calls, name).toHaveLength(writes);
                    };
                    const deployPage = () => appUi.deploy(currentPagePress(), { confirmed: true });
                    // A target linked before its owner signed it asks for the link once.
                    await expectNoJob(deployPage, 'unsigned link');
                    const confirmTarget = async (v: DeploymentTargetLinkProviderContentV1) => {
                        const { hostedReview } = currentPagePress();
                        const request = {
                            serverId: connection.serverId, environmentId: env.environmentId, expectedRevision: hostedReview.environmentRevision,
                            requestKey: randomUUID(), role: 'runtime' as const, targetId: 'runtime', targetKind: 'vercel', machines: [],
                            source: { kind: 'plugin' as const, contribution: { pluginId, localId: 'runtime' } },
                            replacesLinkId: targetLinkId, expectedTargetLinkRevision: hostedReview.targetLinkRevision,
                            hostedProvider: { t: 'plain' as const, v },
                        };
                        const saved = await appDeploy(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, request, uiContext);
                        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, targetClaim: { v: 1 } });
                        if (!saved.ok || !('targetLinkId' in saved) || !('targetLinkRevision' in saved)
                            || typeof saved.targetLinkId !== 'string' || typeof saved.targetLinkRevision !== 'number') throw new Error('Expected the saved target');
                        const repeated = await appDeploy(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, request, uiContext);
                        expect(repeated).toMatchObject({ ok: true, targetLinkId: saved.targetLinkId });
                        ({ targetLinkId, targetLinkRevision } = saved);
                        scope.targetLinkId = targetLinkId;
                        await page.refresh({ supersede: true });
                    };
                    const refuseChangedTargets = async (press: () => Promise<unknown>, role: string) => {
                        const row = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                        const { contentArtifactId, contentHeaderVersion, contentBodyVersion, contributionLocalId } = row;
                        const original = currentPagePress().hostedReview.claim;
                        const { providerIdentity, preparedNative } = original;
                        for (const [name, change] of Object.entries({
                            repository: { preparedNative: { ...preparedNative, gitSource: { type: 'github', repoId: '999' } } },
                            project: { providerIdentity: { ...providerIdentity, providerResourceId: 'prj_unlinked' } },
                            team: { providerIdentity: { ...providerIdentity, providerAccountId: 'team_other' } },
                            branch: { preparedNative: { ...preparedNative, gitBranch: 'other' } },
                            contribution: {},
                        })) {
                            await db.deploymentTargetLink.update({ where: { id: targetLinkId }, data: {
                                ...await inTx(tx => createHostedDeploymentStoredContentInTx(tx, account.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
                                    { ...original, ...change }, 'Hosted runtime', env.environmentId)),
                                ...(name === 'contribution' ? { contributionLocalId: 'other' } : {}),
                            } });
                            await page.refresh({ supersede: true });
                            expect(currentPagePress().hostedReview.claim, name).toEqual({ ...original, ...change });
                            await expectNoJob(press, `${role}: ${name}`);
                        }
                        await db.deploymentTargetLink.update({ where: { id: targetLinkId }, data: {
                            contentArtifactId, contentHeaderVersion, contentBodyVersion, contributionLocalId } });
                        await page.refresh({ supersede: true });
                    };
                    await confirmTarget({ ...claim, preparedNative: { ...claim.preparedNative, gitBranch: 'main' } });
                    await refuseChangedTargets(deployPage, 'deploy');
                    // The owner's own change of the target signs it anew.
                    await confirmTarget(claim);
                    const keptOnDevice = [...nativeSecureStore];
                    nativeSecureStore.clear();
                    if (mode === 'plain') await expectNoJob(deployPage, 'another device', { errorCode: 'broker_signer_unavailable' });
                    refuseUnexpectedDeploy = true;
                    try {
                        // Where it builds or which computer runs it isn't part of the confirmed target.
                        if (mode === 'plain') for (const [key, value] of keptOnDevice) nativeSecureStore.set(key, value);
                        const detail = page.getSnapshot().value;
                        if (!detail) throw new Error('Expected the page to hold its Environment');
                        const moved = presentation.readHostedDeploymentTarget({ ...detail, environment: { ...detail.environment,
                            revision: detail.environment.revision + 1, buildMachineId: 'another-computer', edgeMachineId: 'another-computer' } }, targetLinkId,
                        { operation: 'vercel.deploy', commitSha: sha }, { source: source.source });
                        if (!moved) throw new Error('Expected the moved Environment to keep its target');
                        homeRequests.length = 0;
                        await answerOf(appUi.deploy({ ...moved, environmentId: env.environmentId, commitSha: sha }, { confirmed: true }));
                        expect(homeRequests).toEqual([`GET ${path}`, `POST ${path}/deploy`]);
                    } finally { refuseUnexpectedDeploy = false; }
                    for (const [key, value] of keptOnDevice) nativeSecureStore.set(key, value);
                    expect(relay).not.toHaveBeenCalled();
                    expect(provider).not.toHaveBeenCalled();
                    ({ hostedBrokerEntry, ...deploymentInput } = currentPagePress());

                    if (mode === 'plain') {
                        const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
                        const guestExecutor = createDefaultActionExecutor();
                        const guestSessionId = 'guest-turn-in-owner-session';
                        homeRequests.length = 0;
                        const guestInput = DeploymentActionInputSchemasV1[DEPLOYMENT_DEPLOY_ACTION_ID_V1].parse(
                            projectNativeJsonValueForTransport({ ...deploymentInput, serverId: connection.serverId }),
                        );
                        const refusedEntry = await guestExecutor.execute(DEPLOYMENT_DEPLOY_ACTION_ID_V1, guestInput, {
                            surface: 'agent', authority: 'account_automation', serverId: connection.serverId,
                            serverIdentityId: serverId, runtimeAccountId: account.id, actionRequestId: randomUUID(),
                            defaultSessionId: guestSessionId, approvalProfileId: null, hostedDeploymentBrokerEntry: hostedBrokerEntry,
                            actionCaller: { kind: 'session', sessionId: guestSessionId, starterDepth: 0, turnDepth: 0 },
                            actionRequestAttributionV1: {
                                requestRef: 'guest-turn', requester: { serverId, accountId: stranger.id },
                                persona: { serverId, sessionId: guestSessionId }, origin: null,
                            },
                        });
                        expect(refusedEntry).toMatchObject({
                            ok: false, errorCode: 'machine_reach_denied', details: { rule: { kind: 'own_machine' } },
                        });
                        expect(homeRequests).toEqual([]);
                        expect(relay).not.toHaveBeenCalled();
                        expect(provider).not.toHaveBeenCalled();

                        await db.deploymentEnvironment.update({
                            where: { id: env.environmentId }, data: { revision: { increment: 1 } },
                        });
                        homeRequests.length = 0;
                        await expect(appUi.deploy({ ...deploymentInput, hostedBrokerEntry }, { confirmed: true }))
                            .resolves.toMatchObject({ ok: false, error: 'deployment_conflict' });
                        expect(homeRequests).toEqual([`GET ${path}`, `POST ${path}/deploy`]);
                        expect(jobs.BrokerJobV1Schema.safeParse(effectRequests.get(`${path}/deploy`)?.brokerJob).success).toBe(true);
                        expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(0);
                        expect(provider).not.toHaveBeenCalled();

                        await page.refresh({ supersede: true });
                        expect(currentPagePress().hostedReview.environmentRevision).toBe(deploymentInput.hostedReview.environmentRevision + 1);
                    }
                    homeRequests.length = 0;
                    const admitted = await appUi.deploy(currentPagePress(), { confirmed: true });
                    expect(admitted).toMatchObject({ ok: true, deploymentId: expect.any(String) });
                    expect(homeRequests).toEqual([`GET ${path}`, `POST ${path}/deploy`]);
                    const deployRequest = effectRequests.get(`${path}/deploy`);
                    expect(deployRequest).not.toHaveProperty('hostedReview');
                    expect(deployRequest).not.toHaveProperty('hostedBrokerEntry');
                    const deploy = jobs.BrokerJobV1Schema.parse(deployRequest?.brokerJob);
                    const first = deploy.press.request.operationId;
                    expect(admitted).toMatchObject({ deploymentId: first });
                    const bypass = await post(HOME_BROKER_JOBS_PATH_V1, deploy);
                    expect(bypass.statusCode).toBe(403);
                    expect((await post(`${path}/deploy`, { ...scope, commitSha: 'b'.repeat(40), brokerJob: deploy })).json())
                        .toMatchObject({ ok: false });
                    expect((await post(`${path}/deploy`, { ...scope, commitSha: sha, brokerJob: deploy }, other)).json())
                        .toMatchObject({ ok: false });
                    expect((await post(`${path}/deploy`, effectRequests.get(`${path}/deploy`) ?? {})).json())
                        .toMatchObject({ ok: true, deploymentId: first });
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: first } })).resolves.toMatchObject({
                        state: 'queued', acceptedHostedOperation: { brokerJob: deploy },
                    });
                    expect(provider).not.toHaveBeenCalled();
                    let worker = startDeploymentWorker();
                    try {
                        await worker.settled();
                        const readFirst = () => db.deployment.findUniqueOrThrow({ where: { id: first } });
                        expect(await readFirst()).toMatchObject({ state: 'running', acceptedHostedOperation: {
                            pendingAtProvider: { providerDeploymentId: 'dpl_exact' },
                        } });
                        expect(provider.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
                        await worker.stop();
                        const before = await storage.database.query('SELECT operation_id, result FROM broker_operation');
                        const stoppedReceipt = readHostedDeploymentReceipt((await readFirst()).acceptedHostedOperation);
                        const observationDue = stoppedReceipt?.pendingAtProvider?.nextObservationAtMs;
                        expect(observationDue).toBeTypeOf('number');
                        const date = vi.spyOn(Date, 'now').mockReturnValue(Math.max(
                            deploy.press.request.expiresAt + 1, observationDue!,
                        ));
                        try {
                            worker = startDeploymentWorker();
                            await worker.settled();
                            expect(observationResponses).toEqual([200]);
                            expect(observationStates).toEqual(['succeeded']);
                            expect(statusReads).toEqual(['/v13/deployments/dpl_exact']);
                            const mismatched = await broker.app.inject({ method: 'POST', url: `${BROKER_JOBS_PATH_V1}?observe=1`,
                                headers: { authorization: `Bearer ${submitToken}` }, payload: { ...deploy, input: { providerDeploymentId: 'other' } } });
                            expect(mismatched.statusCode).toBe(403);
                            expect(statusReads).toHaveLength(1);
                            expect((await storage.database.query('SELECT operation_id, result FROM broker_operation')).rows).toEqual(before.rows);
                        } finally { date.mockRestore(); }
                        const previous = await readFirst();
                        expect(previous).toMatchObject({ state: 'succeeded', acceptedHostedOperation: {
                            outcome: { result: { providerDeploymentId: 'dpl_exact' } },
                        } });
                        const unsignedRollback = await post(`${path}/rollback`, { ...scope, deploymentId: previous.id });
                        expect(unsignedRollback.json(), unsignedRollback.body).toMatchObject({
                            ok: false, errorCode: 'broker_signer_unavailable',
                        });
                        expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(1);
                        expect(provider.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);

                        await page.refresh({ supersede: true });
                        await refuseChangedTargets(() => {
                            const target = presentation.readHostedDeploymentTarget(page.getSnapshot().value, targetLinkId,
                                { operation: 'vercel.rollback', priorDeploymentId: previous.id }, { priorDeployment: { environmentId: env.environmentId,
                                    deploymentId: previous.id, expectedRevision: previous.revision, providerDeploymentId: 'dpl_exact' } });
                            if (!target) throw new Error('Expected the page to hold the Rollback target');
                            return appUi.rollback({ ...target, environmentId: env.environmentId, deploymentId: previous.id }, { confirmed: true });
                        }, 'rollback');
                        const rollbackDetail = await readDetail();
                        expect(rollbackDetail).toMatchObject({ ok: true, hostedBrokerEntry: {
                            entryMaterial: hostedBrokerEntry.entryMaterial, accountCurrentness: { mode },
                        } });
                        if (!rollbackDetail.ok || !('targetLinks' in rollbackDetail) || !rollbackDetail.hostedBrokerEntry) {
                            throw new Error('Expected the refreshed App Environment detail for Rollback');
                        }
                        const rollbackTarget = rollbackDetail.targetLinks.find(link => link.id === targetLinkId);
                        if (!rollbackTarget) throw new Error('Expected the exact Rollback target');
                        homeRequests.length = 0;
                        const rollbackResult = await appUi.rollback({
                            ...scope, deploymentId: first, hostedBrokerEntry: rollbackDetail.hostedBrokerEntry, hostedReview: {
                                ...deploymentInput.hostedReview,
                                environmentRevision: rollbackDetail.environment.revision, targetLinkRevision: rollbackTarget.revision,
                                priorDeployment: { environmentId: env.environmentId, deploymentId: previous.id,
                                    expectedRevision: previous.revision, providerDeploymentId: 'dpl_exact' },
                            },
                        }, { confirmed: true });
                        expect(rollbackResult).toMatchObject({ ok: true });
                        expect(homeRequests).toEqual([`GET ${path}`, `POST ${path}/rollback`]);
                        const rollbackRequest = effectRequests.get(`${path}/rollback`);
                        expect(rollbackRequest).not.toHaveProperty('hostedReview');
                        expect(rollbackRequest).not.toHaveProperty('hostedBrokerEntry');
                        const rollback = jobs.BrokerJobV1Schema.parse(rollbackRequest?.brokerJob);
                        await worker.settled();
                        await expect(db.deployment.findUniqueOrThrow({ where: { id: rollback.press.request.operationId } })).resolves.toMatchObject({
                            state: 'succeeded', acceptedHostedOperation: { brokerJob: rollback },
                        });
                        const forwarded = relay.mock.calls.filter(([url]) => new URL(String(url)).pathname === BROKER_JOBS_PATH_V1);
                        expect(forwarded.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([deploy, deploy, rollback]);
                        const mutations = provider.mock.calls.filter(([, options]) => options?.method === 'POST');
                        expect(mutations).toHaveLength(2);

                        const deploying = await press('deploy');
                        const started = await post(`${path}/deploy`, { ...scope, commitSha: sha, brokerJob: deploying });
                        expect(started.statusCode, started.body).toBe(200);
                        await worker.settled();
                        const deploymentId = deploying.press.request.operationId;
                        const readRunning = () => db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
                        const running = await readRunning();
                        expect(running).toMatchObject({ state: 'running' });
                        await worker.stop();
                        const stopped = await appDeploy(DEPLOYMENT_CANCEL_ACTION_ID_V1, {
                            serverId: connection.serverId, environmentId: env.environmentId, deploymentId,
                            expectedReceiptRevision: running.revision, hostedCredential: credential,
                        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
                        expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
                        const cancel = jobs.BrokerJobV1Schema.parse(effectRequests.get(`${path}/deployments/${deploymentId}/transitions`)?.brokerJob);
                        expect(cancel.input).toEqual({ originalOperationId: deploymentId, expectedReceiptRevision: running.revision });
                        const stopAtBroker = (job: typeof cancel, original: typeof deploying) => broker.app.inject({
                            method: 'POST', url: BROKER_JOBS_PATH_V1,
                            headers: { authorization: `Bearer ${submitToken}` }, payload: { job, original },
                        });
                        const changedOriginal = { ...deploying, input: { providerDeploymentId: 'other' } };
                        expect((await stopAtBroker(cancel, changedOriginal)).statusCode).toBe(403);
                        const unknownOriginal = await press('deploy');
                        const stopArguments = { brokerId, proofLifetimeMs, actionId: DEPLOYMENT_CANCEL_ACTION_ID_V1 };
                        const unknownStop = await prepareInstalledBrokerPress(authority, {
                            ...stopArguments, entries: [entry],
                            input: { originalOperationId: unknownOriginal.press.request.operationId, expectedReceiptRevision: running.revision },
                        });
                        if (!unknownStop) throw new Error('Expected to sign a Stop for an unaccepted deploy');
                        expect((await stopAtBroker(unknownStop, unknownOriginal)).statusCode).toBe(403);
                        const strangerAuthority = { ...authority, accountId: stranger.id, encryptionMode: 'plain' as const, credentials: { token: other } };
                        const strangerContent = await consentDeploymentSavedSecretWithBroker({
                            ...appBroker, authority: async () => strangerAuthority,
                            post: async (_route, payload) => {
                                const reply = await broker.app.inject({
                                    method: 'POST', url: BROKER_ENTRIES_PATH_V1, payload: payload as object,
                                    headers: { authorization: `Bearer ${submitToken}` },
                                });
                                expect(reply.statusCode, reply.body).toBe(201);
                                return reply.json();
                            },
                        }, { mode: 'plain', resourceId: randomUUID(), revision: 1, name: 'Other Account', kind, value: 'other-token',
                            consent: HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 });
                        const strangerEntry = readSavedSecretBrokerEntry(strangerContent);
                        if (!strangerEntry) throw new Error('Expected the other Account’s entry');
                        const foreignStop = await prepareInstalledBrokerPress(strangerAuthority, {
                            ...stopArguments, entries: [strangerEntry], input: cancel.input,
                        });
                        if (!foreignStop) throw new Error('Expected the other Account to sign');
                        expect((await stopAtBroker(foreignStop, deploying)).statusCode).toBe(403);
                        expect(cancellations).toHaveLength(0);
                        worker = startDeploymentWorker();
                        await worker.settled();
                        expect(cancellations).toEqual(['/v12/deployments/dpl_exact/cancel']);
                        await expect(readRunning()).resolves.toMatchObject({ state: 'cancelled',
                            acceptedHostedOperation: { outcome: { result: { providerDeploymentId: 'dpl_exact', state: 'cancelled' } } } });
                        const repeat = await stopAtBroker(cancel, deploying);
                        expect(repeat.json()).toMatchObject({ ok: true, result: { state: 'cancelled' } });
                        expect(cancellations).toHaveLength(1);
                    } finally { await worker.stop(); }
                    expect(targetLinkRevision).toBeGreaterThan(0);

                    const exchange: { route: string; method: string; request: string; response: string }[] = [];
                    variableExchange = exchange;
                    relay.mockClear();
                    const stderr = vi.spyOn(process.stderr, 'write');
                    const stdout = vi.spyOn(process.stdout, 'write');
                    onTestFinished(() => { stderr.mockRestore(); stdout.mockRestore(); });
                    const typedValue = 'fixture-build-value-visible-at-vercel';
                    const savedValue = 'fixture-saved-value-echoed-by-vercel';
                    const savedId = randomUUID();
                    const posted = async (route: string, payload: object, bearer = person) => {
                        const response = await post(route, payload, bearer);
                        exchange.push({ route, method: 'POST', request: JSON.stringify(payload), response: response.body });
                        return response;
                    };
                    const variableContent = await consentDeploymentSavedSecretWithBroker({ ...appBroker, post: async (route, payload) => {
                        if (!payload || typeof payload !== 'object') throw new Error('Expected the signed Saved Secret');
                        const response = await posted(route, payload);
                        expect(response.statusCode, response.body).toBe(201);
                        return response.json();
                    } }, { mode, resourceId: savedId, revision: 1, name: 'Variable secret', kind, value: savedValue,
                        consent: HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 });
                    if (mode === 'plain') expect(variableContent).toMatchObject({ v: 4 });
                    const variableDataKey = randomBytes(32);
                    const variableStored = mode === 'plain'
                        ? sealSavedSecretResourceStoredContentV1({ mode, resourceId: savedId, content: variableContent })
                        : sealSavedSecretResourceStoredContentV1({ mode, resourceId: savedId, content: variableContent,
                            resourceDataKey: variableDataKey, randomBytes });
                    const saved = await posted('/v1/account/saved-secrets/resources', {
                        resourceId: savedId, kind, encryptionMode: mode, storedContent: variableStored,
                        ...(mode === 'plain' ? { displayName: variableContent.name } : { keyEnvelopes: [
                            await sealResourceRecipientEnvelopeFixture(account.id, 'saved-secret', variableDataKey),
                        ] }),
                    });
                    expect(saved.statusCode, saved.body).toBe(200);
                    const savedRevision = saved.json<{ revision: number }>().revision;
                    const savedBinding = createDeploymentSecretVariableBindingV1({
                        resourceId: savedId, resourceRevision: savedRevision, name: 'SAVED', phase: 'runtime',
                    });
                    const valueBinding = createDeploymentVariableBindingV1({ name: 'VALUE', phase: 'build',
                        source: { kind: 'value', value: typedValue } });
                    const readEnvironmentRow = () => db.deploymentEnvironment.findUniqueOrThrow({ where: { id: env.environmentId } });
                    const incumbent = await readEnvironmentRow();
                    if (mode === 'e2ee') {
                        const { contentArtifactId } = incumbent;
                        if (!contentArtifactId) throw new Error('Expected the encrypted Environment fixture');
                        const opened = readDeploymentEnvironmentArtifactV1({ ...incumbent, contentArtifactId },
                            await appAccount.readArtifactContent(contentArtifactId));
                        if (!opened.ok) throw new Error('Expected the opened Environment fixture');
                        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
                        const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.id]))).get(account.id);
                        if (!recipient) throw new Error('Expected the enrolled Account recipient');
                        const reference = await storeArtifact(account.id, 'deployment-environment.v1',
                            { ...opened.content, futureSettings: futureEnvironmentSettings },
                            { contentRoot: deriveAccountContentRootV2(recoverySecret), bindingFingerprint: recipient.recipient.bindingFingerprint });
                        await db.deploymentEnvironment.update({ where: { id: incumbent.id }, data: reference });
                    } else await seedFuturePlainEnvironmentField(account.id, { kind: 'account', accountId: account.id }, incumbent);
                    const priorEnvironment = await readEnvironmentRow();
                    const priorLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                    const deploymentCount = await db.deployment.count({ where: { environmentId: env.environmentId } });
                    const receiptCount = await db.userKVStore.count({ where: { accountId: account.id } });
                    const bindingsRoute = `${path}/bindings`;
                    const variablesRoute = `${path}/targets/${targetLinkId}/variables`;
                    const actionRequestId = randomUUID();
                    disconnectOperationId = actionRequestId;
                    const variableResult = await appUi.setBindings({ environmentId: env.environmentId,
                        expectedRevision: priorEnvironment.revision, set: [valueBinding, savedBinding], remove: [],
                    }, { confirmed: true, actionRequestId });
                    expect(disconnectApp).toBeUndefined();
                    expect(disconnectBroker).toBeTypeOf('function');
                    expect(variableResult).toMatchObject({ ok: true, revision: priorEnvironment.revision + 1,
                        providerVariables: { persisted: true, failures: [] } });
                    if (!variableResult.ok) throw new Error('Expected Save to settle');
                    expect(variableWrites).toEqual(expect.arrayContaining([
                        expect.objectContaining({ key: 'VALUE', value: typedValue }),
                        expect.objectContaining({ key: 'SAVED', value: savedValue, type: 'sensitive' }),
                    ]));
                    const signedRequest = effectRequests.get(bindingsRoute);
                    expect(signedRequest).toMatchObject({ broker: true, actionOperationId: actionRequestId,
                        environmentId: env.environmentId, expectedRevision: priorEnvironment.revision,
                        targetLinkId, expectedTargetLinkRevision: priorLink.revision });
                    if (!signedRequest) throw new Error('Expected the actual signed Save request');
                    expect(jobs.BrokerJobV1Schema.parse(signedRequest.brokerJob)).toHaveProperty('sealedInput');
                    const writesAfterSave = variableWrites.length;
                    const observed = await appUi.readObservation({ environmentId: env.environmentId, targetLinkId, variables: true });
                    expect(observed).toMatchObject({ ok: true, targetLink: { id: targetLinkId }, providerVariables: { variables: expect.arrayContaining([
                        expect.objectContaining({ key: 'VALUE', present: true, owned: true }),
                        expect.objectContaining({ key: 'SAVED', present: true, owned: true }),
                    ]) } });
                    expect(exchange).toEqual(expect.arrayContaining([expect.objectContaining({ route: variablesRoute, method: 'POST' })]));
                    const replayed = await posted(bindingsRoute, signedRequest);
                    expect(replayed.statusCode, replayed.body).toBe(200);
                    expect(replayed.json()).toEqual(variableResult);
                    const wrongTarget = await posted(bindingsRoute, { ...signedRequest, targetLinkId: randomUUID() });
                    expect(wrongTarget.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
                    expect(variableWrites).toHaveLength(writesAfterSave);
                    expect((await readEnvironmentRow()).revision).toBe(variableResult.revision);

                    const { sendSavedPlatformVariables } = await import('../../../../ui/sources/components/projects/deployments/platformTargetLink');
                    const sent = await sendSavedPlatformVariables(appUi.setBindings, { environmentId: env.environmentId,
                        revision: variableResult.revision }, approval => { throw new Error('Unexpected approval ' + approval); });
                    expect(sent).toEqual(expect.objectContaining({ allSent: true }));
                    const sendRequest = effectRequests.get(bindingsRoute);
                    expect(sendRequest).toMatchObject({ broker: true, expectedRevision: variableResult.revision, targetLinkId });
                    expect(sendRequest?.actionOperationId).not.toBe(actionRequestId);

                    const echo = await appUi.setBindings({ environmentId: env.environmentId, expectedRevision: (await readEnvironmentRow()).revision,
                        set: [createDeploymentSecretVariableBindingV1({ resourceId: savedId, resourceRevision: savedRevision,
                            name: 'REFUSED', phase: 'runtime' })], remove: [],
                    }, { confirmed: true, actionRequestId: randomUUID() });
                    expect(variableWrites).toContainEqual(expect.objectContaining({ key: 'REFUSED', value: savedValue }));
                    expect(echo).toMatchObject({ ok: true, providerVariables: {
                        failures: [{ key: 'REFUSED', code: 'provider_request_failed' }],
                    } });
                    const refusedRequest = effectRequests.get(bindingsRoute);
                    if (!refusedRequest) throw new Error('Expected the signed Save that Vercel refused');
                    const writesAfterRefusal = variableWrites.length;
                    const refusedReplay = await posted(bindingsRoute, refusedRequest);
                    expect(refusedReplay.json()).toEqual(echo);
                    expect(variableWrites).toHaveLength(writesAfterRefusal);

                    const beforeCustodyFailure = await readEnvironmentRow();
                    const beforeCustodyLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                    const saveWithCustody = () => appUi.setBindings({ environmentId: env.environmentId,
                        expectedRevision: beforeCustodyFailure.revision, remove: [], set: [createDeploymentVariableBindingV1({
                            name: 'CUSTODY_CHECK', phase: 'build', source: { kind: 'value', value: typedValue },
                        })],
                    }, { confirmed: true, actionRequestId: randomUUID() });
                    const readWithCustody = () => appUi.readObservation({ environmentId: env.environmentId, targetLinkId, variables: true });
                    const variableRequestsSince = (start: number) => exchange.slice(start)
                        .filter(({ route }) => route === bindingsRoute || route === variablesRoute);
                    const unboundStart = exchange.length;
                    const unboundRelay = relay.mock.calls.length;
                    appConfig.mockReturnValue({ happierCloudBrokerPin: { ...installedConfig.happierCloudBrokerPin,
                        homeOrigin: 'https://different-deployment-home.test',
                    } });
                    try {
                        expect(await answerOf(saveWithCustody())).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                        expect(await answerOf(readWithCustody())).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                        expect(variableRequestsSince(unboundStart)).toEqual([]);
                        expect(relay.mock.calls).toHaveLength(unboundRelay);
                    } finally { appConfig.mockReturnValue(installedConfig); }

                    const unreachableStart = exchange.length;
                    const unreachableRelay = relay.mock.calls.length;
                    brokerReachable = false;
                    try {
                        expect(await answerOf(saveWithCustody())).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                        expect(await answerOf(readWithCustody())).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                        expect(variableRequestsSince(unreachableStart).map(({ route, method }) => [method, route]))
                            .toEqual([['POST', bindingsRoute], ['POST', variablesRoute]]);
                        expect(relay.mock.calls.slice(unreachableRelay).map(([url]) => String(url)))
                            .toEqual([origin + BROKER_JOBS_PATH_V1, origin + BROKER_JOBS_PATH_V1]);
                    } finally { brokerReachable = true; }
                    expect(variableWrites).toHaveLength(writesAfterRefusal);
                    expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(deploymentCount);
                    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                        .toMatchObject({ revision: beforeCustodyLink.revision, contentArtifactId: beforeCustodyLink.contentArtifactId });

                    const environmentRow = await readEnvironmentRow();
                    expect(environmentRow).toMatchObject({ revision: beforeCustodyFailure.revision,
                        contentArtifactId: beforeCustodyFailure.contentArtifactId });
                    const { contentArtifactId } = environmentRow;
                    if (!contentArtifactId) throw new Error('Expected the settled Environment to retain its ordinary Artifact');
                    const artifact = await db.artifact.findUniqueOrThrow({ where: { id: contentArtifactId } });
                    const openHomeArtifactField = (row: { id: string; dataEncryptionKey: Uint8Array },
                        field: 'header' | 'body', content: Uint8Array) => {
                        const opened = openArtifactStoredContentBytes({ accountId: account.id, artifactId: row.id, field, content,
                            mode: isPlainArtifactDataKeyBytes(row.dataEncryptionKey) ? 'plain' : 'e2ee',
                            dataEncryptionKey: row.dataEncryptionKey });
                        return opened && decodePlainArtifactStoredContent(opened);
                    };
                    const retainedBindings = expect.arrayContaining([valueBinding, savedBinding].map(({ name, phase, purpose, source }) =>
                        expect.objectContaining({ name, phase, purpose, source })));
                    if (mode === 'e2ee') expect(openHomeArtifactField(artifact, 'body', artifact.body)).toBeNull();
                    expect(readDeploymentEnvironmentArtifactV1({ ...environmentRow, contentArtifactId },
                        await appAccount.readArtifactContent(contentArtifactId))).toMatchObject({ ok: true,
                        content: { bindings: retainedBindings, futureSettings: futureEnvironmentSettings },
                    });
                    const [artifacts, revisions, secrets, receipts, linkRows, deploymentRows] = await Promise.all([
                        db.artifact.findMany({ where: { accountId: account.id },
                            select: { id: true, dataEncryptionKey: true, header: true, body: true } }),
                        db.artifactRevision.findMany({ where: { artifact: { accountId: account.id } },
                            select: { body: true, artifact: { select: { id: true, dataEncryptionKey: true } } } }),
                        db.savedSecretResource.findMany({ where: { ownerAccountId: account.id } }),
                        db.userKVStore.findMany({ where: { accountId: account.id }, select: { key: true, value: true } }),
                        db.deploymentTargetLink.findMany({ where: { environmentId: env.environmentId } }),
                        db.deployment.findMany({ where: { environmentId: env.environmentId } }),
                    ]);
                    const inspectField = (row: { id: string; dataEncryptionKey: Uint8Array }, field: 'header' | 'body', body: Uint8Array) =>
                        ({ raw: Buffer.from(body).toString('utf8'), plain: openHomeArtifactField(row, field, body) });
                    const storedBodies = [
                        ...artifacts.flatMap(row => [inspectField(row, 'header', row.header), inspectField(row, 'body', row.body)]),
                        ...revisions.map(({ artifact, body }) => inspectField(artifact, 'body', body)),
                    ];
                    const persisted = JSON.stringify({ environmentRow, linkRows, deploymentRows, storedBodies, secrets });
                    expect(receipts.length).toBeGreaterThan(receiptCount);
                    const receiptData = JSON.stringify(receipts.map(({ key, value }) => ({ key, value: value && Buffer.from(value).toString('utf8') })));
                    const logs = [...stderr.mock.calls, ...stdout.mock.calls].map(([chunk]) => String(chunk)).join('\n');
                    const clearPress = JSON.stringify({ signedRequest, refusedRequest,
                        forwarded: relay.mock.calls.filter(([url]) => new URL(String(url)).pathname === BROKER_JOBS_PATH_V1)
                            .map(([, init]) => JSON.parse(String(init?.body))),
                    });
                    for (const forbidden of [typedValue, savedValue, brokerPlatformKey]) {
                        expect(clearPress).not.toContain(forbidden);
                        expect(logs).not.toContain(forbidden);
                        expect(receiptData).not.toContain(forbidden);
                        expect(JSON.stringify({ variableResult, observed, echo, sent })).not.toContain(forbidden);
                    }
                    // The artifact HTTP carrier is base64 for both modes. Decode any Plain bodies before inspecting the Home's evidence.
                    const plainArtifactExchange = exchange.filter(({ route }) => route.startsWith('/v1/artifacts'))
                        .flatMap(({ request, response }) => [request, response]).flatMap(payload => {
                            if (!payload.startsWith('{')) return [];
                            const { header, body } = JSON.parse(payload) as { header?: unknown; body?: unknown };
                            return [header, body].map(field => typeof field === 'string' ? decodePlainArtifactStoredContent(field) : null);
                        });
                    for (const forbidden of [savedValue, brokerPlatformKey, ...(mode === 'e2ee' ? [typedValue] : [])]) {
                        expect(JSON.stringify({ exchange, plainArtifactExchange })).not.toContain(forbidden);
                        expect(persisted).not.toContain(forbidden);
                    }

                    await page.refresh({ supersede: true });
                    let failedWorker = startDeploymentWorker();
                    let failedDeploymentId: string;
                    try {
                        const failed = await deployPage();
                        if (!failed.ok || !('deploymentId' in failed)) throw new Error(JSON.stringify(failed));
                        failedDeploymentId = failed.deploymentId;
                        await failedWorker.settled();
                        const running = await db.deployment.findUniqueOrThrow({ where: { id: failedDeploymentId } });
                        const next = readHostedDeploymentReceipt(running.acceptedHostedOperation)?.pendingAtProvider?.nextObservationAtMs;
                        if (!next) throw new Error('Expected the failed build to reach the provider');
                        await failedWorker.stop();
                        providerStatus = 'ERROR';
                        const clock = vi.spyOn(Date, 'now').mockReturnValue(next);
                        try {
                            failedWorker = startDeploymentWorker();
                            await failedWorker.settled();
                        } finally { clock.mockRestore(); }
                    } finally {
                        await failedWorker.stop();
                        providerStatus = 'READY';
                    }
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: failedDeploymentId } }))
                        .resolves.toMatchObject({ state: 'failed' });
                    const logSelection = { serverId, environmentId: env.environmentId, deploymentId: failedDeploymentId,
                        targetLinkId, kind: 'build' as const, tail: true as const };
                    const logRoute = `${path}/receipts/${failedDeploymentId}/logs`;
                    const readBuildLog = () => appUi.readLogs(logSelection);
                    await expect(readBuildLog()).resolves.toMatchObject({
                        ok: true, kind: 'build', logs: { kind: 'page', page: {
                            text: 'Build failed: [REDACTED]\n',
                        } },
                    });
                    const logWire = exchange.find(({ route, method }) => route === logRoute && method === 'POST');
                    expect(logWire).toBeDefined();
                    expect(JSON.parse(logWire!.response)).toMatchObject({ ok: true, sealedAnswer: expect.any(String) });
                    expect(logWire!.response).not.toContain('Build failed');
                    expect(logWire!.response).not.toContain(brokerPlatformKey);
                    const unsignedLogs = await post(logRoute, logSelection);
                    expect(unsignedLogs.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    const otherPersonsLogs = await post(logRoute, JSON.parse(logWire!.request), other);
                    expect(otherPersonsLogs.json()).toMatchObject({ ok: false });

                    const { BROKER_BUILD_LOG_READ_PATH_V1, BrokerBuildLogReadV1Schema,
                        createBrokerBuildLogSealContextV1, createBrokerBuildLogSigningInputV1 } =
                        await import('@happier-dev/protocol/broker/brokerPermissionV1');
                    const { signAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
                    const logRequest = BrokerBuildLogReadV1Schema.parse(JSON.parse(String(relay.mock.calls.find(([url]) =>
                        new URL(String(url)).pathname === BROKER_BUILD_LOG_READ_PATH_V1)?.[1]?.body)));
                    const sendBrokerLog = (payload: unknown) => broker.app.inject({
                        method: 'POST', url: BROKER_BUILD_LOG_READ_PATH_V1,
                        headers: { authorization: `Bearer ${submitToken}`, 'content-type': 'application/json' }, payload: JSON.stringify(payload),
                    });
                    const refusedRead = { ok: false, errorCode: 'broker_signer_unavailable' };
                    expect((await sendBrokerLog({ ...logRequest, selection: { ...logRequest.selection,
                        deploymentId: randomUUID() } })).json()).toMatchObject(refusedRead);
                    if (logRequest.reader.kind !== 'owner') throw new Error('Expected the credential owner’s proof');
                    const { sealedInput, request: signedSelection } = logRequest.reader;
                    const forgedSignature = encodeBase64(await signAccountMlDsa65(
                        createBrokerBuildLogSigningInputV1(signedSelection, sealedInput), randomBytes(32), randomBytes), 'base64url');
                    expect((await sendBrokerLog({ ...logRequest, reader: { ...logRequest.reader, signature: forgedSignature } })).json())
                        .toMatchObject(refusedRead);
                    const untrustedSelection = { ...signedSelection, accountId: stranger.id };
                    const wrappingKey = appBroker.pin.wrappingKey;
                    const untrustedSeed = randomBytes(32);
                    const untrustedAnswerKey = randomBytes(32);
                    try {
                        const untrustedSealedInput = await sealInstalledBrokerOperand(wrappingKey,
                            createBrokerBuildLogSealContextV1(untrustedSelection, wrappingKey.keyId),
                            { answerKey: encodeBase64(untrustedAnswerKey, 'base64url') });
                        if (!untrustedSealedInput) throw new Error('Expected the Home-named Account to seal its own answer key');
                        const signature = encodeBase64(await signAccountMlDsa65(
                            createBrokerBuildLogSigningInputV1(untrustedSelection, untrustedSealedInput), untrustedSeed, randomBytes), 'base64url');
                        const nominatedReader = { kind: 'owner', request: untrustedSelection, signature, sealedInput: untrustedSealedInput };
                        const refused = await sendBrokerLog({ ...logRequest, reader: nominatedReader });
                        expect(refused.statusCode).toBe(403);
                        expect(refused.json()).toMatchObject(refusedRead);
                    } finally {
                        untrustedSeed.fill(0);
                        untrustedAnswerKey.fill(0);
                    }
                    const missingAnswerKey = { ...logRequest.reader, sealedInput: undefined };
                    const noAnswer = await sendBrokerLog({ ...logRequest, reader: missingAnswerKey });
                    expect(noAnswer.statusCode).toBe(403);
                    expect(noAnswer.json()).toMatchObject(refusedRead);
                    expect(noAnswer.body).not.toContain('Build failed');

                    const lostBrokerJobs: unknown[] = [];
                    async function observeAtBroker(payload: unknown) {
                        return broker.app.inject({ method: 'POST', url: `${BROKER_JOBS_PATH_V1}?observe=1`,
                            headers: { authorization: `Bearer ${submitToken}`, 'content-type': 'application/json' },
                            payload: JSON.stringify(payload) });
                    }

                    for (const scenario of ['settled', 'unsettled', 'refused'] as const) {
                        const settlementLost = scenario === 'unsettled';
                        await page.refresh({ supersede: true });
                        const admitted = await deployPage();
                        if (!admitted.ok || !('deploymentId' in admitted)) throw new Error(JSON.stringify(admitted));
                        const deploymentId = admitted.deploymentId;
                        const original = jobs.BrokerJobV1Schema.parse(effectRequests.get(`${path}/deploy`)?.brokerJob);
                        const pause = settlementLost ? { started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() } : undefined;
                        lostCreate = { pause, matches: 1, ...(scenario === 'refused' ? { refuse: true } : {}) };
                        // Break the database write after the real consume and provider call.
                        if (settlementLost) await storage.database.exec(`
                            CREATE FUNCTION lose_deployment_settlement() RETURNS trigger LANGUAGE plpgsql
                            AS $$ BEGIN RAISE EXCEPTION 'fixture lost the settlement write'; END $$;
                            CREATE TRIGGER lose_deployment_settlement BEFORE UPDATE OF result ON broker_operation
                                FOR EACH ROW EXECUTE FUNCTION lose_deployment_settlement();
                        `);
                        const ledger = () => storage.database.query<{ result: unknown }>(
                            'SELECT result FROM broker_operation WHERE operation_id = $1', [deploymentId]);
                        const beforeCreates = provider.mock.calls.filter(([, init]) => init?.method === 'POST').length;
                        const worker = startDeploymentWorker();
                        try {
                            if (pause) {
                                await pause.started.promise;
                                expect((await ledger()).rows).toEqual([{ result: null }]);
                                const inFlight = await observeAtBroker(original);
                                expect(inFlight.json()).toMatchObject({ ok: false });
                                expect(markerReads).not.toContain(deploymentId);
                                expect((await ledger()).rows).toEqual([{ result: null }]);
                            }
                        } finally {
                            pause?.finish.resolve();
                            await worker.settled();
                            await worker.stop();
                            if (settlementLost) await storage.database.exec('DROP TRIGGER lose_deployment_settlement ON broker_operation');
                        }

                        expect(lostCreate.operationId).toBe(deploymentId);
                        const afterLoss = (await ledger()).rows;
                        if (scenario === 'refused') {
                            expect(afterLoss).toMatchObject([{ result: { ok: false, errorCode: 'deployment_platform_key_refused' } }]);
                            expect((await observeAtBroker(original)).statusCode).toBe(403);
                            expect(markerReads).not.toContain(deploymentId);
                            lostCreate = undefined;
                            continue;
                        }
                        lostBrokerJobs.push(original);
                        if (settlementLost) expect(afterLoss).toEqual([{ result: null }]);
                        else expect(afterLoss).toMatchObject([{ result: { ok: false, errorCode: 'outcome_unknown' } }]);
                        expect(await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } }))
                            .toMatchObject({ state: 'outcome_unknown' });
                        const substituted = await observeAtBroker({ ...original, input: { providerDeploymentId: 'dpl_other' } });
                        expect(substituted.statusCode).toBe(403);
                        expect(markerReads).not.toContain(deploymentId);

                        const reopenedAccount = await accountModule.captureLazyActionAccountContext(connection.serverId);
                        try {
                            const reopened = appUiActions.createDeploymentActions(reopenedAccount.accountLifetime);
                            const checkStatus = () => answerOf(reopened.observeReceipt({ environmentId: env.environmentId, deploymentId }));
                            if (!settlementLost) {
                                for (const matches of [0, 2]) {
                                    lostCreate.matches = matches;
                                    expect.soft(await checkStatus(), `${matches} matching provider deployments`)
                                        .toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
                                }
                                lostCreate.matches = 1;
                                providerStatus = 'UNRECOGNIZED';
                                expect(await checkStatus()).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
                                expect((await ledger()).rows).toMatchObject([
                                    { result: { ok: true, result: { providerDeploymentId: 'dpl_exact', state: 'outcome_unknown' } } },
                                ]);
                                providerStatus = 'READY';
                            }
                            const readsBeforeReady = statusReads.length;
                            expect.soft(await checkStatus(), settlementLost ? 'claimed without settlement' : 'recovered id becomes ready')
                                .toMatchObject({ ok: true, deploymentId, state: 'succeeded' });
                            expect.soft(statusReads.slice(readsBeforeReady)).toEqual(['/v13/deployments/dpl_exact']);
                            expect.soft(markerReads.filter(id => id === deploymentId)).toHaveLength(settlementLost ? 1 : 3);
                            expect.soft((await ledger()).rows).toMatchObject([
                                { result: { ok: true, result: { providerDeploymentId: 'dpl_exact' } } },
                            ]);
                            const recoveredLog = await reopened.readLogs({ environmentId: env.environmentId,
                                deploymentId, targetLinkId, kind: 'build', tail: true });
                            expect.soft(recoveredLog, `build log after ${scenario} recovery`).toMatchObject({
                                ok: true, kind: 'build', logs: { kind: 'page', page: { text: 'Build failed: [REDACTED]\n' } },
                            });
                            expect(provider.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(beforeCreates + 1);
                        } finally {
                            reopenedAccount.dispose();
                            lostCreate = undefined;
                        }
                    }

                    await page.refresh({ supersede: true });
                    const recovery = await deployPage();
                    if (!recovery.ok) throw new Error(JSON.stringify(recovery));
                    const deploymentId = recovery.deploymentId;
                    const readRecovery = () => db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
                    let recoveryWorker = startDeploymentWorker();
                    try {
                        await recoveryWorker.settled();
                        const running = readHostedDeploymentReceipt((await readRecovery()).acceptedHostedOperation);
                        const next = running?.pendingAtProvider?.nextObservationAtMs;
                        if (!next) throw new Error('Expected the Broker deployment to reach Vercel');
                        await recoveryWorker.stop();
                        providerStatus = 'unavailable';
                        const clock = vi.spyOn(Date, 'now').mockReturnValue(next);
                        try {
                            recoveryWorker = startDeploymentWorker();
                            await recoveryWorker.settled();
                        } finally { clock.mockRestore(); }
                    } finally { await recoveryWorker.stop(); }
                    expect(await readRecovery()).toMatchObject({ state: 'outcome_unknown' });

                    providerStatus = 'BUILDING';
                    const checkStatus = () => answerOf(appUi.observeReceipt({ environmentId: env.environmentId, deploymentId }));
                    const readsBeforeCheck = statusReads.length;
                    const writesBeforeCheck = provider.mock.calls.length;
                    expect.soft(await checkStatus(), 'Check status through the App')
                        .toMatchObject({ ok: true, deploymentId, state: 'outcome_unknown' });
                    expect.soft(statusReads.slice(readsBeforeCheck)).toEqual(['/v13/deployments/dpl_exact']);

                    const renamedAgain = { ...content, name: 'Deployment key after launch' };
                    const updatedSecret = await post('/v1/account/saved-secrets/resources/update', {
                        resourceId: credential.resourceId, expectedRevision: credential.resourceRevision,
                        ...(mode === 'plain' ? { displayName: renamedAgain.name } : {}),
                        kind, storedContent: mode === 'plain'
                            ? sealSavedSecretResourceStoredContentV1({ mode, resourceId: credential.resourceId, content: renamedAgain })
                            : sealSavedSecretResourceStoredContentV1({ mode, resourceId: credential.resourceId,
                                content: renamedAgain, resourceDataKey, randomBytes }),
                    });
                    expect(updatedSecret.statusCode, updatedSecret.body).toBe(200);
                    const { revision: resourceRevision } = updatedSecret.json<{ revision: number }>();
                    expect(resourceRevision).toBeGreaterThan(credential.resourceRevision);
                    const currentClaim = currentPagePress().hostedReview.claim;
                    await db.deploymentTargetLink.update({ where: { id: targetLinkId }, data:
                        await inTx(tx => createHostedDeploymentStoredContentInTx(tx, account.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, {
                            ...currentClaim, credentialPrincipal: { ...claim.credentialPrincipal,
                                target: { kind: 'hosted', hostedCredential: { ...credential, resourceRevision } } },
                        }, 'Hosted runtime', env.environmentId)),
                    });
                    const readsAfterRename = statusReads.length;
                    expect.soft(await checkStatus(), 'Check status after renaming the same key')
                        .toMatchObject({ ok: true, deploymentId, state: 'outcome_unknown' });
                    expect.soft(statusReads.slice(readsAfterRename)).toEqual(['/v13/deployments/dpl_exact']);

                    const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                        brokerId, proofLifetimeMs, entry, wrappingKey: appBroker.pin.wrappingKey,
                    });
                    if (!withdrawal) throw new Error('Expected the owner to sign the withdrawal');
                    const withdrawn = await broker.app.inject({ method: 'POST', url: BROKER_WITHDRAW_ENTRY_PATH_V1,
                        headers: { authorization: `Bearer ${submitToken}` }, payload: withdrawal });
                    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                    const readsAtWithdrawal = statusReads.length;
                    expect.soft(await checkStatus(), 'Check status after withdrawing the original entry')
                        .toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    const readsBeforeWithdrawnLookup = markerReads.length;
                    for (const lost of lostBrokerJobs) {
                        expect((await observeAtBroker(lost)).json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    }
                    expect(markerReads).toHaveLength(readsBeforeWithdrawnLookup);
                    const refusedLog = await sendBrokerLog(logRequest);
                    expect(refusedLog.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    expect(refusedLog.body).not.toContain('Build failed');
                    expect(statusReads).toHaveLength(readsAtWithdrawal);
                    expect(provider.mock.calls).toHaveLength(writesBeforeCheck);
                } finally { await broker.close(); }
            } finally { await storage.close(); }
        }, mode, recoverySecret, false, brokerPlatformKey, app => {
            registerTeamRoutes(app);
            projectSourceRoutes(app);
            kvRoutes(app);
            app.addHook('preHandler', (request, reply, done) => {
                if (request.headers['x-test-variable-disconnect']) {
                    disconnectApp = captureRequestClose(reply);
                }
                done();
            });
        });
    });

    it('checks the original Broker push after the worker could not read its status', async () => {
        const origin = 'https://private-broker.invalid';
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture-submit-token');
        await withHostedDeploymentFixture(async ({ account, source, post, linkTarget, targetContent }) => {
            const credential = { resourceId: 'broker:vercel', resourceRevision: 1 };
            const claim = { ...targetContent, sourceMethod: 'gitIntegration', credentialPrincipal: {
                ...targetContent.credentialPrincipal, target: { kind: 'hosted', hostedCredential: credential },
            } } satisfies DeploymentTargetLinkProviderContentV1;
            const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: claim });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const operationId = randomUUID();
            const push = { kind: 'deployment.push', operationId };
            let allowObservation = false;
            const broker = vi.fn<typeof fetch>(async (url, init) => {
                expect(String(url)).toBe(origin + BROKER_JOBS_PATH_V1);
                const body = JSON.parse(String(init?.body));
                if (body.observe && !allowObservation) return Response.json({
                    ok: false, error: 'deployment_access_denied', errorCode: 'deployment_access_denied',
                }, { status: 409 });
                expect(body).toEqual(body.observe ? { ...push, observe: true } : push);
                return Response.json({ ok: true, result: {
                    v: 1, state: body.observe ? 'succeeded' : 'running', providerDeploymentId: 'dpl_push', observedAtMs: Date.now(),
                } });
            });
            vi.stubGlobal('fetch', broker);
            expect(await recordAdmittedBrokerHostedPush({
                operationId, accountId: account.id, environmentId: env.environmentId, targetLinkId, claim,
                source: { id: source.source.id }, branch: 'main', commitSha: sha, credential,
            }, serverId)).toMatchObject({ ok: true, deploymentId: operationId });
            const readReceipt = () => db.deployment.findUniqueOrThrow({ where: { id: operationId } });
            let worker = startDeploymentWorker();
            try {
                await worker.settled();
                const receipt = readHostedDeploymentReceipt((await readReceipt()).acceptedHostedOperation);
                const next = receipt?.pendingAtProvider?.nextObservationAtMs;
                expect(next, JSON.stringify(receipt?.outcome)).toBeTypeOf('number');
                if (next === undefined) throw new Error('Expected the Broker push to be running at the provider');
                await worker.stop();
                const clock = vi.spyOn(Date, 'now').mockReturnValue(next);
                try {
                    worker = startDeploymentWorker();
                    await worker.settled();
                } finally { clock.mockRestore(); }
            } finally { await worker.stop(); }
            expect(await readReceipt()).toMatchObject({ state: 'outcome_unknown' });
            expect(broker.mock.calls.map(([, request]) => JSON.parse(String(request?.body)))).toEqual([push, { ...push, observe: true }]);

            allowObservation = true;
            broker.mockClear();
            const reply = await post(`${path}/receipts/${operationId}/observe`, {
                serverId, environmentId: env.environmentId, deploymentId: operationId,
            });
            expect(reply.json(), reply.body).toMatchObject({ ok: true, deploymentId: operationId, state: 'succeeded' });
            expect(broker.mock.calls.map(([, request]) => JSON.parse(String(request?.body)))).toEqual([{ ...push, observe: true }]);
            expect(await readReceipt()).toMatchObject({ id: operationId, state: 'succeeded',
                acceptedHostedOperation: { outcome: { result: { providerDeploymentId: 'dpl_push' } } } });
        });
    });

    it('rolls back with prepared content after the Project is renamed', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', undefined);
        await withHostedDeploymentFixture(async ({ account, source, post, prepare, storeReceipt, provider, setNextProviderDeploymentId }) => {
            vi.stubGlobal('fetch', provider);
            const { path, input } = await prepare();
            const worker = startDeploymentWorker();
            try {
                async function deploy(payload: typeof input) {
                    const response = await post(`${path}/deploy`, payload);
                    expect(response.statusCode, response.body).toBe(200);
                    const result = DeploymentReceiptResultV1Schema.parse(response.json());
                    if (!result.ok) throw new Error(result.error);
                    await worker.settled();
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: result.deploymentId } }))
                        .resolves.toMatchObject({ state: 'succeeded' });
                    return result.deploymentId;
                }
                async function prepareNext() {
                    const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: input.environmentId } });
                    const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: input.targetLinkId } });
                    return { ...input, expectedRevision: environment.revision, expectedTargetLinkRevision: link.revision,
                        actionOperationId: randomUUID(), requestKey: randomUUID(), ...await storeReceipt(link.revision) };
                }
                const previousId = await deploy(input);
                setNextProviderDeploymentId('dpl_current');
                const currentId = await deploy(await prepareNext());
                await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: input.targetLinkId } }))
                    .resolves.toMatchObject({ activeDeploymentId: currentId });

                const renamed = await inTx(tx => updateProjectSourceInTx(tx, account.id, {
                    serverId, sourceId: source.source.id, expectedRevision: source.source.revision, patch: { name: 'Renamed project' },
                }));
                expect(renamed).toMatchObject({ ok: true, source: { revision: source.source.revision + 1 } });
                const staleDeploy = await post(`${path}/deploy`, await prepareNext());
                expect(staleDeploy.json(), staleDeploy.body).toMatchObject({ ok: false, error: 'deployment_conflict' });

                const rollback = await post(`${path}/rollback`, { ...await prepareNext(), deploymentId: previousId });
                expect(rollback.statusCode, rollback.body).toBe(200);
                const result = DeploymentReceiptResultV1Schema.parse(rollback.json());
                if (!result.ok) throw new Error(result.error);
                await worker.settled();
                await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: input.targetLinkId } }))
                    .resolves.toMatchObject({ activeDeploymentId: result.deploymentId });
            } finally { await worker.stop(); }
        });
    });

    it.each([
        { target: apiTargets[1], finalOutcome: 'failed' as const, branch: 'release/current' },
        { target: apiTargets[1], finalOutcome: 'succeeded' as const, branch: 'main' },
        { target: apiTargets[1], finalOutcome: 'succeeded' as const, branch: 'private/source', githubStatus: 404, connectedBranch: 'private/source' },
        { target: apiTargets[1], finalOutcome: 'failed' as const, branch: 'private/source', githubStatus: 404, connectedBranch: 'main' },
        { target: apiTargets[1], finalOutcome: 'failed' as const, branch: 'private/source', githubStatus: 404, connectedBranch: null },
        { target: apiTargets[1], finalOutcome: 'succeeded' as const, branch: 'release/rate-limited', githubStatus: 429, connectedBranch: 'release/rate-limited' },
        { target: apiTargets[2], finalOutcome: 'failed' as const, branch: undefined },
        { target: apiTargets[3], finalOutcome: 'succeeded' as const, branch: undefined },
    ])('observes queued Brokerless $target.kind deploys across restart to terminal $finalOutcome ($branch, connected $connectedBranch)', async ({
        target, finalOutcome, branch, githubStatus, connectedBranch,
    }) => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', undefined);
        await withHostedDeploymentFixture(async ({ account, source, createEnvironment, post }) => {
            const saved = await post('/v1/account/saved-secrets/resources', {
                resourceId: randomUUID(), displayName: 'Provider API token', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Provider API token', kind: 'token', value: 'provider-fixture-token',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
            const hostedCredential = { resourceId, resourceRevision };
            const chosenBranch = branch ?? 'main';
            const commitSha = (branch ? 'd' : 'e').repeat(40);
            let sent = 0;
            let branchReads = 0;
            let observeCalls = 0;
            const provider = vi.fn<typeof fetch>(async (url, init) => {
                const { origin, pathname } = new URL(String(url));
                const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : '';
                if (origin === 'https://api.github.com') {
                    expect(init?.method).toBe('GET');
                    expect(new Headers(init?.headers).get('authorization')).toBeNull();
                    if (pathname === '/repos/example/backend') {
                        return githubStatus ? Response.json({}, { status: githubStatus })
                            : Response.json({ full_name: 'example/backend', default_branch: 'main' });
                    }
                    expect(pathname).toBe(`/repos/example/backend/branches/${encodeURIComponent(chosenBranch)}`);
                    return Response.json({ name: chosenBranch, commit: { sha: commitSha } });
                }
                expect(origin).toBe(target.origin);
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-fixture-token');
                if (target.kind === 'railway' && body.includes('ReadConnectedBranch')) {
                    branchReads += 1;
                    expect(JSON.parse(body).variables).toEqual({ projectId: 'project', serviceId: 'service', environmentId: 'environment' });
                    return Response.json({ data: { deploymentTriggers: {
                        pageInfo: { hasNextPage: false },
                        edges: connectedBranch ? [{ node: { branch: connectedBranch } }] : [],
                    } } });
                }
                if (target.kind === 'railway' && body.includes('serviceInstanceDeployV2')) {
                    sent += 1;
                    expect(JSON.parse(body).variables).toEqual({
                        serviceId: 'service', environmentId: 'environment', ...(githubStatus ? {} : { commitSha }),
                    });
                    return Response.json({ data: { serviceInstanceDeployV2: 'provider-op-2' } });
                }
                if (target.kind === 'railway' && body.includes('ObserveDeployment')) {
                    observeCalls += 1;
                    expect(JSON.parse(body).variables).toEqual({ id: 'provider-op-2', environmentId: 'environment', serviceId: 'service' });
                    return Response.json({ data: {
                        deployment: { id: 'provider-op-2', projectId: 'project', serviceId: 'service', environmentId: 'environment',
                            status: finalOutcome === 'failed' ? 'FAILED' : 'SUCCESS', meta: {} },
                        serviceInstance: { serviceId: 'service', environmentId: 'environment', service: { projectId: 'project' },
                            activeDeployments: [], domains: { serviceDomains: [] } },
                    } });
                }
                if (target.kind === 'cloudflare-workers' && init?.method === 'POST') {
                    return Response.json({ success: true, result: { build_uuid: 'provider-op-2', status: 'queued' } });
                }
                if (target.kind === 'cloudflare-workers' && pathname === `/client/v4/accounts/${'a'.repeat(32)}/builds/builds/provider-op-2`) {
                    observeCalls += 1;
                    return Response.json({ success: true, result: { build_uuid: 'provider-op-2', status: 'stopped',
                        build_outcome: finalOutcome === 'failed' ? 'fail' : 'success' } });
                }
                if (target.kind === 'cloudflare-pages' && init?.method === 'POST') {
                    return Response.json({ success: true, result: { id: 'provider-op-2', environment: 'production',
                        latest_stage: { name: 'queued', status: 'idle' } } });
                }
                if (target.kind === 'cloudflare-pages' && pathname === '/client/v4/accounts/cf_account/pages/projects/backend/deployments/provider-op-2') {
                    observeCalls += 1;
                    return Response.json({ success: true, result: { id: 'provider-op-2', environment: 'production',
                        latest_stage: { name: 'deploy', status: finalOutcome === 'failed' ? 'failure' : 'success' } } });
                }
                expect(init?.method).toBe(target.method);
                return Response.json(target.respond(pathname));
            });
            vi.stubGlobal('fetch', provider);
            const env = await createEnvironment();
            const path = `/v1/deployments/environments/${env.environmentId}`;
            const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId, projectSourceId: source.source.id, environmentId: env.environmentId, controllerMachineId: null,
                target: target.target, fields: target.fields, hostedCredential,
            });
            expect(checked.statusCode, checked.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(checked.json());
            if (inspection.kind !== 'ready') throw new Error('Expected ready target inspection');
            const linked = await post(`${path}/targets`, {
                serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
                role: 'runtime', targetId: target.target.localId, targetKind: target.kind, machines: [],
                source: { kind: 'plugin', contribution: target.target },
                hostedProvider: { t: 'plain', v: inspection.provider },
            });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            let worker = startDeploymentWorker();
            try {
                const deployed = await post(`${path}/deploy`, {
                    serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, requestKey: randomUUID(),
                    ...(branch === undefined ? {} : { branch }),
                });
                expect(deployed.statusCode, deployed.body).toBe(200);
                const accepted = DeploymentReceiptResultV1Schema.parse(deployed.json());
                if (!accepted.ok) throw new Error(accepted.error);
                await worker.settled();
                expect(branchReads).toBe(githubStatus ? 1 : 0);
                if (githubStatus && connectedBranch !== branch) {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                        .resolves.toMatchObject({ state: 'failed', acceptedHostedOperation: { outcome: { error: 'deployment_source_unavailable' } } });
                    expect(sent).toBe(0);
                    return;
                }
                if (target.kind === 'railway') expect(sent).toBe(1);
                await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                    .resolves.toMatchObject({ state: 'running', settledAt: null, requestedByAccountId: account.id,
                        acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: 'provider-op-2' } } });
                await worker.stop();
                worker = startDeploymentWorker();
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                        .resolves.toMatchObject({ state: finalOutcome, settledAt: expect.any(Date),
                            acceptedHostedOperation: { outcome: { result: { state: finalOutcome, providerDeploymentId: 'provider-op-2' } } } });
                }, { timeout: 15_000 });
                expect(observeCalls).toBeGreaterThanOrEqual(1);
                await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                    .resolves.toMatchObject({ activeDeploymentId: finalOutcome === 'succeeded' ? accepted.deploymentId : null });
            } finally { await worker.stop(); }
        }, 'plain');
    });

    it('keeps existing Home-held credentials working after adding a Broker address', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'broker-test-submit-token');
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://railway-logs-home.invalid');
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
        vi.stubEnv('HAPPIER_FEATURE_PLUGINS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED', '1');
        vi.stubEnv('HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX', '20');
        vi.stubEnv('HAPPIER_GSC_OAUTH_WEB_CLIENT', JSON.stringify({ clientId: 'gsc-client', clientSecret: 'gsc-secret' }));
        await withHostedDeploymentFixture(async ({ account, app, other, source, createEnvironment, post }) => {
            const target = apiTargets[1];
            const saved = await post('/v1/account/saved-secrets/resources', {
                resourceId: randomUUID(), displayName: 'Provider API token', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Provider API token', kind: 'token', value: 'provider-fixture-token',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
            const hostedCredential = { resourceId, resourceRevision };
            const provider = vi.fn<typeof fetch>(async (url, init) => {
                const { origin, pathname } = new URL(String(url));
                const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : '';
                if (origin === 'https://oauth2.googleapis.com' && pathname === '/token') {
                    return Response.json({ access_token: 'gsc-token', refresh_token: 'rotated-refresh',
                        token_type: 'Bearer', expires_in: 3600 });
                }
                if (origin === 'https://www.googleapis.com' && pathname.endsWith('/searchAnalytics/query')) {
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer gsc-token');
                    return Response.json({ rows: [] });
                }
                expect(origin).toBe(target.origin);
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-fixture-token');
                if (body.includes('serviceInstanceDeployV2')) {
                    return Response.json({ data: { serviceInstanceDeployV2: 'provider-op-2' } });
                }
                if (body.includes('ObserveDeployment')) {
                    return Response.json({ data: {
                        deployment: { id: 'provider-op-2', projectId: 'project', serviceId: 'service', environmentId: 'environment',
                            status: 'FAILED', meta: {} },
                        serviceInstance: { serviceId: 'service', environmentId: 'environment', service: { projectId: 'project' },
                            activeDeployments: [], domains: { serviceDomains: [] } },
                    } });
                }
                if (body.includes('buildLogs')) {
                    expect(JSON.parse(body).variables).toMatchObject({ deploymentId: 'provider-op-2' });
                    return Response.json({ data: { buildLogs: [{ message: 'Output of the failed deploy: provider-fixture-token' }] } });
                }
                expect(init?.method).toBe(target.method);
                return Response.json(target.respond(pathname));
            });
            vi.stubGlobal('fetch', provider);
            const env = await createEnvironment();
            const path = `/v1/deployments/environments/${env.environmentId}`;
            const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId, projectSourceId: source.source.id, environmentId: env.environmentId, controllerMachineId: null,
                target: target.target, fields: target.fields, hostedCredential,
            });
            expect(checked.statusCode, checked.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(checked.json());
            if (inspection.kind !== 'ready') throw new Error('Expected ready target inspection');
            const linked = await post(`${path}/targets`, {
                serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
                role: 'runtime', targetId: target.target.localId, targetKind: target.kind, machines: [],
                source: { kind: 'plugin', contribution: target.target },
                hostedProvider: { t: 'plain', v: inspection.provider },
            });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const worker = startDeploymentWorker();
            try {
                const deployed = await post(`${path}/deploy`, {
                    serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, requestKey: randomUUID(), commitSha: sha,
                });
                expect(deployed.statusCode, deployed.body).toBe(200);
                const accepted = DeploymentReceiptResultV1Schema.parse(deployed.json());
                if (!accepted.ok) throw new Error(accepted.error);
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                        .resolves.toMatchObject({ state: 'failed',
                            acceptedHostedOperation: { outcome: { result: { providerDeploymentId: 'provider-op-2' } } } });
                }, { timeout: 15_000 });
                const homes = createHomeGovernanceHarness();
                installHomeGovernanceBoundaries(homes);
                const serverUrl = 'https://railway-logs-home.invalid';
                const credentials = { token: await createAccountTokenForTests(account.id,
                    { kind: 'account', authority: 'present_user', signIn: 'new' }) };
                await homes.addHome({ name: 'Deployment Home', serverUrl, serverIdentityId: serverId,
                    accountId: account.id, credentials, accountEncryptionMode: 'plain' });
                const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: serverId, accountId: account.id, credentials,
                    configureSocket: configureConnectedServerSocketBoundary,
                    request: async (url, init) => {
                        const address = new URL(String(url));
                        if (!address.pathname.startsWith('/v1/deployments/')) return homes.request(url, init);
                        const reply = await app.inject({ method: (init?.method ?? 'GET') as 'GET' | 'POST',
                            url: address.pathname + address.search, headers: Object.fromEntries(new Headers(init?.headers)),
                            payload: init?.body == null ? undefined : String(init.body) });
                        return new Response(reply.body, { status: reply.statusCode });
                    },
                });
                onTestFinished(() => connection.dispose());
                const [{ createDeploymentActions }, { captureLazyActionAccountContext }] = await Promise.all([
                    import('../../../../ui/sources/components/projects/deployments/deploymentActions'),
                    import('../../../../ui/sources/sync/ops/actions/actionAccountContext'),
                ]);
                const appAccount = await captureLazyActionAccountContext(connection.serverId);
                onTestFinished(() => appAccount.dispose());
                const actions = createDeploymentActions(appAccount.accountLifetime);
                const readLogs = () => actions.readLogs({ environmentId: env.environmentId, deploymentId: accepted.deploymentId,
                    targetLinkId, kind: 'build', tail: true });
                await expect(readLogs()).resolves.toMatchObject({ ok: true, kind: 'build', targetLinkId,
                    logs: { kind: 'page', page: { sourceRevision: 'provider-op-2', text: 'Output of the failed deploy: [REDACTED]\n' } } });
                provider.mockClear();
                const logPath = `${path}/receipts/${accepted.deploymentId}/logs`;
                const logInput = { serverId, environmentId: env.environmentId, deploymentId: accepted.deploymentId,
                    targetLinkId, kind: 'build', tail: true };
                const foreign = await post(logPath, logInput, other);
                expect(foreign.statusCode).toBe(404);
                const mismatch = await post(logPath, { ...logInput, targetLinkId: 'unrelated-target' });
                expect(mismatch.statusCode).toBe(409);
                expect(mismatch.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
                await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
                try {
                    const encrypted = await post(logPath, logInput);
                    expect(encrypted.statusCode).toBe(400);
                    expect(encrypted.json()).toMatchObject({ ok: false, error: 'unsupported_action' });
                    expect(provider).not.toHaveBeenCalled();
                } finally {
                    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
                }
                const { route, endpoint } = await seedCurrentTarget('telegram_secret_token_v1', false,
                    { accountId: account.id, serverIdentityId: serverId });
                const machineId = randomUUID();
                onTestFinished(async () => {
                    await db.machine.deleteMany({ where: { accountId: account.id } });
                });
                await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
                    routingPolicy: { kind: 'telegramSenderAllowListV1', chatId: '-101',
                        messageThreadId: null, allowedSenderIds: ['77'] },
                } });
                await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
                const telegramSecret = 'telegram-home-token';
                await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: 'telegram-credential',
                    secret: telegramSecret });
                const deliverTelegram = (updateId: number) => app.inject({
                    method: 'POST', url: `/v1/plugins/webhooks/${route.opaqueRouteId}`,
                    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': telegramSecret },
                    payload: { update_id: updateId, message: { message_id: updateId, date: 1796320000, text: 'hello',
                        from: { id: 77, is_bot: false, first_name: 'Sender' }, chat: { id: -101, type: 'group' } } },
                });
                const countDeliveries = () => db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.id } });
                expect((await deliverTelegram(1001)).statusCode, 'Telegram before the address').toBe(202);
                expect(await countDeliveries()).toBe(1);

                const consent = await provisionHomeGscConsent(account.id);
                const siteId = randomUUID();
                const site = createHostedGrowthStore(account.id);
                await expect(site.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true });
                const now = Date.now();
                const beforeBroker = { id: randomUUID(), at: new Date(now - 2_000) };
                const afterBroker = { id: randomUUID(), at: new Date(now - 1_000) };
                const automation = await db.automation.create({ data: {
                    accountId: account.id, name: 'Search Console sync', templateCiphertext: 'opaque-gsc-definition',
                    templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'gsc_sync',
                    cloudGrowthTarget: { siteId, jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com',
                        connectedAccountId: consent.ref.accountId, secret: consent.secret },
                    triggers: { create: [beforeBroker, afterBroker].map(({ id, at }) => ({
                        id, kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: at, nextRunAt: at,
                    })) },
                } });
                const syncSearchConsole = async (occurrence: typeof beforeBroker) => {
                    const growth = startGrowthWorker();
                    try {
                        await expect(runAutomationScheduleWorkerPass({ now: occurrence.at }))
                            .resolves.toMatchObject({ failed: false, progressed: true });
                        return await vi.waitFor(async () => {
                            const result = await db.automationRun.findFirstOrThrow({
                                where: { automationId: automation.id, triggerId: occurrence.id },
                                select: { finishedAt: true, state: true, errorCode: true } });
                            expect(result.finishedAt).not.toBeNull();
                            return result;
                        }, { timeout: 5_000 });
                    } finally {
                        await growth.stop();
                    }
                };
                expect(await syncSearchConsole(beforeBroker), 'Search Console before the address')
                    .toMatchObject({ state: 'succeeded', errorCode: null });

                const installationId = randomUUID();
                const keys = installationKeyPairFixture(randomBytes(32));
                const repairRequest = { actorAccountId: account.id, machineId, signal: new AbortController().signal };
                const successfulSsh = { status: 0, stdout: '', stderr: '' };
                const sshCommand = vi.spyOn(ssh, 'runOpenSshCommand').mockResolvedValue(successfulSsh);
                const sshRemote = vi.spyOn(ssh, 'runOpenSshRemoteCommand').mockResolvedValue(successfulSsh);
                onTestFinished(() => { sshCommand.mockRestore(); sshRemote.mockRestore(); });
                await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}',
                    installationId, installationMlDsa65PublicKey: Uint8Array.from(keys.publicKey) } });
                await db.simpleCache.create({ data: { key: managedServerEnrollmentKey(account.id, machineId), value: 'alwaysOn' } });
                const finishRepair = await prepareSignedManagedRepairSetupFixture(
                    { ...repairRequest, address: '127.0.0.1', port: 2222 },
                    { accountId: account.id, installationId, privateKey: keys.secretKey });
                await expect(finishRepair()).resolves.toMatchObject({ ok: true });
                await expect(executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.get, repairRequest))
                    .resolves.toMatchObject({ ok: true, value: { state: 'ready' } });

                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.example.test');
                await expect.soft(readLogs(), 'Railway after the address').resolves.toMatchObject({
                    ok: true, kind: 'build', targetLinkId,
                    logs: { kind: 'page', page: { sourceRevision: 'provider-op-2', text: 'Output of the failed deploy: [REDACTED]\n' } },
                });
                expect.soft((await deliverTelegram(1002)).statusCode, 'Telegram after the address').toBe(202);
                expect.soft(await countDeliveries(), 'Durable Telegram delivery after the address').toBe(2);
                expect.soft(await syncSearchConsole(afterBroker), 'Search Console after the address')
                    .toMatchObject({ state: 'succeeded', errorCode: null });
                await expect.soft(executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.restart, repairRequest), 'SSH repair after the address')
                    .resolves.toMatchObject({ ok: true, value: { outcome: 'service_active' } });
                provider.mockClear();
                vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://api.happier.dev');
                await expect(readLogs()).resolves.toMatchObject({ ok: false, error: 'unsupported_action' });
                expect(provider).not.toHaveBeenCalled();
            } finally { await worker.stop(); }
        }, 'plain', undefined, false, undefined, app => registerPluginWebhookIngressRoute(app));
    });

    it.each(['retained ID', 'lost create answer'] as const)(
        'checks one reopened Vercel receipt with %s through the Home without sending another deploy', async (scenario) => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
        await withHostedDeploymentFixture(async ({ account, agent, app, other, source, post, linkTarget, targetContent, credential, provider }) => {
            const lost = scenario === 'lost create answer';
            let marker: string | undefined;
            let providerMatch = false;
            let status = 'BUILDING';
            let allowObservation = false;
            const fetchProvider = vi.fn<typeof fetch>(async (url, init) => {
                const address = new URL(String(url));
                if (address.pathname === '/v7/deployments') {
                    expect(init?.method).toBe('GET');
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-fixture-token');
                    expect(address.searchParams.get('teamId')).toBe('team_exact');
                    expect(address.searchParams.get('projectId')).toBe('prj_exact');
                    expect(address.searchParams.get('meta-happierDeploymentOperationId')).toBe(marker);
                    return Response.json({ deployments: providerMatch ? [
                        { uid: 'dpl_exact', projectId: 'prj_exact', meta: { happierDeploymentOperationId: marker } },
                    ] : [], pagination: { next: null } });
                }
                if (address.pathname === '/v13/deployments/dpl_exact') {
                    expect(init?.method).toBe('GET');
                    expect(new Headers(init.headers).get('authorization')).toBe('Bearer provider-fixture-token');
                    return allowObservation
                        ? Response.json({ id: 'dpl_exact', projectId: 'prj_exact', target: 'production', readyState: status })
                        : Response.json({ message: 'Access refused' }, { status: 403 });
                }
                if (address.pathname === '/v13/deployments' && init?.method === 'POST') {
                    const accepted = await provider(url, init);
                    marker = JSON.parse(new TextDecoder().decode(init.body as Uint8Array)).meta.happierDeploymentOperationId;
                    if (lost) throw new TypeError('The create answer was lost');
                    return Response.json({ ...await accepted.json(), readyState: 'BUILDING', aliasAssigned: false });
                }
                return provider(url, init);
            });
            vi.stubGlobal('fetch', fetchProvider);
            const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: {
                ...targetContent, sourceMethod: 'gitIntegration', credentialPrincipal: {
                    ...targetContent.credentialPrincipal, target: { kind: 'hosted', hostedCredential: credential },
                },
            } });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const submitted = await post(`${path}/deploy`, {
                serverId, environmentId: env.environmentId, targetLinkId, hostedCredential: credential,
                commitSha: sha, requestKey: randomUUID(),
            });
            expect(submitted.statusCode, submitted.body).toBe(200);
            const accepted = DeploymentReceiptResultV1Schema.parse(submitted.json());
            if (!accepted.ok) throw new Error(accepted.error);
            const { deploymentId } = accepted;
            const worker = startDeploymentWorker();
            try {
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: deploymentId } })).resolves.toMatchObject({
                        state: 'outcome_unknown',
                        ...(lost ? {} : { acceptedHostedOperation: { outcome: { error: 'deployment_platform_key_refused' } } }),
                    });
                }, { timeout: 15_000 });
            } finally { await worker.stop(); }

            const stored = await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
            expect(marker).toBe(stored.actionOperationId);
            expect(readHostedProviderDeploymentId(readHostedDeploymentReceipt(stored.acceptedHostedOperation)!))
                .toBe(lost ? undefined : 'dpl_exact');

            const homes = createHomeGovernanceHarness();
            installHomeGovernanceBoundaries(homes);
            const serverUrl = 'https://vercel-status-home.invalid';
            const credentials = { token: await createAccountTokenForTests(account.id,
                { kind: 'account', authority: 'present_user', signIn: 'new' }) };
            await homes.addHome({ name: 'Deployment Home', serverUrl, serverIdentityId: serverId,
                accountId: account.id, credentials, accountEncryptionMode: 'plain' });
            const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: serverId, accountId: account.id, credentials,
                configureSocket: configureConnectedServerSocketBoundary,
                request: async (url, init) => {
                    const address = new URL(String(url));
                    if (!address.pathname.startsWith('/v1/deployments/') && !address.pathname.startsWith('/v1/artifacts/')) {
                        return homes.request(url, init);
                    }
                    const reply = await app.inject({ method: (init?.method ?? 'GET') as 'GET' | 'POST',
                        url: address.pathname + address.search, headers: Object.fromEntries(new Headers(init?.headers)),
                        payload: init?.body == null ? undefined : String(init.body) });
                    return new Response(reply.body, { status: reply.statusCode });
                },
            });
            onTestFinished(() => connection.dispose());
            const [{ createDeploymentActions }, { captureLazyActionAccountContext }, { createDeploymentReadTransport }] = await Promise.all([
                import('../../../../ui/sources/components/projects/deployments/deploymentActions'),
                import('../../../../ui/sources/sync/ops/actions/actionAccountContext'),
                import('../../../../ui/sources/components/projects/deployments/deploymentReadTransport'),
            ]);
            const appAccount = await captureLazyActionAccountContext(connection.serverId);
            onTestFinished(() => appAccount.dispose());
            const reads = createDeploymentReadTransport(appAccount.accountLifetime);
            const reopen = () => reads.readReceipt(
                { serverId: connection.serverId, accountId: account.id, projectSourceId: source.source.id },
                env.environmentId, deploymentId, { signal: new AbortController().signal });
            const check = () => createDeploymentActions(appAccount.accountLifetime).observeReceipt({ environmentId: env.environmentId, deploymentId });
            fetchProvider.mockClear();
            allowObservation = true;
            await expect.soft(reopen()).resolves.toMatchObject({ ok: true, value: {
                deployment: { id: deploymentId, state: 'outcome_unknown' },
            } });
            expect.soft(fetchProvider).not.toHaveBeenCalled();
            const observePath = `${path}/receipts/${deploymentId}/observe`;
            const observeInput = { serverId, environmentId: env.environmentId, deploymentId };
            const foreign = await post(observePath, observeInput, other);
            expect.soft(foreign.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            const denied = await post(observePath, observeInput, agent, 'account_automation');
            expect.soft(denied.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
            expect.soft(fetchProvider).not.toHaveBeenCalled();
            if (lost) {
                await expect(check()).rejects.toMatchObject({ code: 'outcome_unknown' });
                expect(fetchProvider.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method]))
                    .toEqual([['/v7/deployments', 'GET']]);
                const unchanged = await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
                expect(unchanged.revision).toBe(stored.revision);
                providerMatch = true;
                fetchProvider.mockClear();
            }

            await expect(check()).resolves.toMatchObject({ ok: true, deploymentId, state: 'outcome_unknown' });
            expect(fetchProvider.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method]))
                .toEqual([...(lost ? [['/v7/deployments', 'GET']] : []), ['/v13/deployments/dpl_exact', 'GET']]);
            await expect(reopen()).resolves.toMatchObject({ ok: true, value: {
                deployment: { id: deploymentId, state: 'outcome_unknown' },
                content: { platform: { observation: { state: 'running' } } },
            } });
            expect(fetchProvider).toHaveBeenCalledTimes(lost ? 2 : 1);

            fetchProvider.mockClear();
            status = 'ERROR';
            await expect(check()).resolves.toMatchObject({ ok: true, deploymentId, state: 'failed' });
            await expect(reopen()).resolves.toMatchObject({ ok: true, value: {
                deployment: { id: deploymentId, state: 'failed' },
                content: { platform: { observation: { providerDeploymentId: 'dpl_exact', state: 'failed' } } },
            } });
            expect(fetchProvider.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method]))
                .toEqual([['/v13/deployments/dpl_exact', 'GET']]);
            expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(1);
        });
    });

    it.each(['failed', 'observation refused', 'observation refused with a newer deploy', 'cancel refused'] as const)(
        'reopens the Railway receipt after %s to read its build log through the Home', async (scenario) => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
        await withHostedDeploymentFixture(async ({ account, app, other, person, source, createEnvironment, post }) => {
            const target = apiTargets[1];
            const saved = await post('/v1/account/saved-secrets/resources', {
                resourceId: randomUUID(), displayName: 'Provider API token', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Provider API token', kind: 'token', value: 'provider-fixture-token',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
            const hostedCredential = { resourceId, resourceRevision };
            const confirmedFailure = scenario === 'failed';
            let observationAllowed = confirmedFailure;
            let answerBreaksOff = false;
            const refusedCancel = scenario === 'cancel refused';
            let deploys = 0;
            const observedIds: string[] = [];
            const cancelledIds: string[] = [];
            const provider = vi.fn<typeof fetch>(async (url, init) => {
                const { origin, pathname } = new URL(String(url));
                const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : '';
                expect(origin).toBe(target.origin);
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-fixture-token');
                if (body.includes('serviceInstanceDeployV2')) {
                    return Response.json({ data: { serviceInstanceDeployV2: `provider-op-${++deploys}` } });
                }
                if (body.includes('CancelDeployment')) {
                    cancelledIds.push(JSON.parse(body).variables.id);
                    return Response.json({ message: 'Access refused' }, { status: 403 });
                }
                if (body.includes('ObserveDeployment')) {
                    const { id } = JSON.parse(body).variables;
                    observedIds.push(id);
                    if (answerBreaksOff) return new Response(new ReadableStream({ start(stream) { stream.error(new Error('connection reset')); } }));
                    if (!observationAllowed && !refusedCancel) return Response.json({ message: 'Access refused' }, { status: 403 });
                    return Response.json({ data: {
                        deployment: { id, projectId: 'project', serviceId: 'service', environmentId: 'environment',
                            status: confirmedFailure ? 'FAILED' : observationAllowed ? 'SUCCESS' : 'BUILDING', meta: {} },
                        serviceInstance: { serviceId: 'service', environmentId: 'environment', service: { projectId: 'project' },
                            activeDeployments: confirmedFailure || !observationAllowed ? [] : [{ id: `provider-op-${deploys}` }],
                            domains: { serviceDomains: [{ domain: 'backend.up.railway.app', syncStatus: 'ACTIVE' }] } },
                    } });
                }
                if (body.includes('buildLogs')) {
                    expect(JSON.parse(body).variables).toMatchObject({ deploymentId: 'provider-op-1' });
                    return Response.json({ data: { buildLogs: [{ message: 'Build output: provider-fixture-token' }] } });
                }
                expect(init?.method).toBe(target.method);
                return Response.json(target.respond(pathname));
            });
            vi.stubGlobal('fetch', provider);
            const env = await createEnvironment();
            const path = `/v1/deployments/environments/${env.environmentId}`;
            const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId, projectSourceId: source.source.id, environmentId: env.environmentId, controllerMachineId: null,
                target: target.target, fields: target.fields, hostedCredential,
            });
            expect(checked.statusCode, checked.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(checked.json());
            if (inspection.kind !== 'ready') throw new Error('Expected ready target inspection');
            const linked = await post(`${path}/targets`, {
                serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
                role: 'runtime', targetId: target.target.localId, targetKind: target.kind, machines: [],
                source: { kind: 'plugin', contribution: target.target },
                hostedProvider: { t: 'plain', v: inspection.provider },
            });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            let worker = startDeploymentWorker();
            const deploy = async () => {
                const deployed = await post(`${path}/deploy`, {
                    serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, requestKey: randomUUID(), commitSha: sha,
                });
                expect(deployed.statusCode, deployed.body).toBe(200);
                const accepted = DeploymentReceiptResultV1Schema.parse(deployed.json());
                if (!accepted.ok) throw new Error(accepted.error);
                return accepted;
            };
            try {
                const accepted = await deploy();
                if (refusedCancel) {
                    await worker.settled();
                    await worker.stop();
                    const running = await db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } });
                    expect(running).toMatchObject({ state: 'running',
                        acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: 'provider-op-1' } } });
                    const stopping = await post(`${path}/deployments/${accepted.deploymentId}/transitions`, {
                        kind: 'cancel', serverId, environmentId: env.environmentId, deploymentId: accepted.deploymentId,
                        expectedReceiptRevision: running.revision,
                    });
                    expect(stopping.statusCode, stopping.body).toBe(200);
                    worker = startDeploymentWorker();
                }
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: accepted.deploymentId } }))
                        .resolves.toMatchObject(confirmedFailure ? { state: 'failed',
                            acceptedHostedOperation: { outcome: { result: { providerDeploymentId: 'provider-op-1' } } } }
                            : { state: 'outcome_unknown',
                                ...(refusedCancel ? { cancelRequestedAt: expect.any(Date) } : {}),
                                acceptedHostedOperation: { outcome: { error: 'deployment_platform_key_refused' } } });
                }, { timeout: 15_000 });
                const getReceipt = (path: string) => app.inject({ method: 'GET', url: `${path}?serverId=${serverId}`,
                    headers: { authorization: `Bearer ${person}` } });
                const exactReceiptPath = `/v1/deployments/receipts/${accepted.deploymentId}`;
                if (!confirmedFailure) {
                    const refused = await getReceipt(exactReceiptPath);
                    expect(refused.statusCode, refused.body).toBe(200);
                    expect(refused.json()).toMatchObject({ ok: true, deployment: { state: 'outcome_unknown' } });
                    answerBreaksOff = true;
                    const interrupted = await post(`${path}/receipts/${accepted.deploymentId}/observe`,
                        { serverId, environmentId: env.environmentId, deploymentId: accepted.deploymentId });
                    answerBreaksOff = false;
                    expect(interrupted.json()).toMatchObject({ ok: false });
                    expect((await getReceipt(exactReceiptPath)).json()).toEqual(refused.json());
                }
                observationAllowed = true;
                let servingDeploymentId = confirmedFailure ? null : accepted.deploymentId;
                if (scenario === 'observation refused with a newer deploy') {
                    const newer = await deploy();
                    servingDeploymentId = newer.deploymentId;
                    await vi.waitFor(async () => {
                        await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                            .resolves.toMatchObject({ activeDeploymentId: newer.deploymentId });
                    }, { timeout: 15_000 });
                }
                const homes = createHomeGovernanceHarness();
                installHomeGovernanceBoundaries(homes);
                const serverUrl = 'https://railway-logs-home.invalid';
                const credentials = { token: await createAccountTokenForTests(account.id,
                    { kind: 'account', authority: 'present_user', signIn: 'new' }) };
                await homes.addHome({ name: 'Deployment Home', serverUrl, serverIdentityId: serverId,
                    accountId: account.id, credentials, accountEncryptionMode: 'plain' });
                const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: serverId, accountId: account.id, credentials,
                    configureSocket: configureConnectedServerSocketBoundary,
                    request: async (url, init) => {
                        const address = new URL(String(url));
                        if (!address.pathname.startsWith('/v1/deployments/') && !address.pathname.startsWith('/v1/artifacts/')) {
                            return homes.request(url, init);
                        }
                        const reply = await app.inject({ method: (init?.method ?? 'GET') as 'GET' | 'POST',
                            url: address.pathname + address.search, headers: Object.fromEntries(new Headers(init?.headers)),
                            payload: init?.body == null ? undefined : String(init.body) });
                        return new Response(reply.body, { status: reply.statusCode });
                    },
                });
                onTestFinished(() => connection.dispose());
                const [{ createDeploymentActions }, { captureLazyActionAccountContext }, { createDeploymentReadTransport }] = await Promise.all([
                    import('../../../../ui/sources/components/projects/deployments/deploymentActions'),
                    import('../../../../ui/sources/sync/ops/actions/actionAccountContext'),
                    import('../../../../ui/sources/components/projects/deployments/deploymentReadTransport'),
                ]);
                const appAccount = await captureLazyActionAccountContext(connection.serverId);
                onTestFinished(() => appAccount.dispose());
                const actions = createDeploymentActions(appAccount.accountLifetime);
                const readLogs = () => actions.readLogs({ environmentId: env.environmentId, deploymentId: accepted.deploymentId,
                    targetLinkId, kind: 'build', tail: true });
                await expect(readLogs()).resolves.toMatchObject({ ok: true, kind: 'build', targetLinkId,
                    logs: { kind: 'page', page: { sourceRevision: 'provider-op-1', text: 'Build output: [REDACTED]\n' } } });
                const countBeforeReopen = observedIds.length;
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.example.test');
                const readTransport = createDeploymentReadTransport(appAccount.accountLifetime);
                const reopen = () => readTransport.readReceipt(
                    { serverId: connection.serverId, accountId: account.id, projectSourceId: source.source.id },
                    env.environmentId, accepted.deploymentId, { signal: new AbortController().signal },
                );
                if (!confirmedFailure) {
                    await expect(reopen()).resolves.toMatchObject({ ok: true, value: { deployment: { state: 'outcome_unknown' } } });
                    expect(observedIds).toHaveLength(countBeforeReopen);
                    await expect(actions.observeReceipt({ environmentId: env.environmentId, deploymentId: accepted.deploymentId }))
                        .resolves.toMatchObject({ ok: true, deploymentId: accepted.deploymentId, state: 'succeeded' });
                }
                await expect(reopen()).resolves.toMatchObject({ ok: true, value: {
                    deployment: { id: accepted.deploymentId, state: confirmedFailure ? 'failed' : 'succeeded' },
                    content: { platform: { observation: { providerDeploymentId: 'provider-op-1',
                        state: confirmedFailure ? 'failed' : 'succeeded' } } },
                } });
                const reopened = await getReceipt(`${path}/deployments/${accepted.deploymentId}`);
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json()).toMatchObject({ ok: true, cancellable: false, deployment: {
                    id: accepted.deploymentId, state: confirmedFailure ? 'failed' : 'succeeded',
                } });
                const canonical = await getReceipt(exactReceiptPath);
                expect(canonical.statusCode, canonical.body).toBe(200);
                expect(canonical.json()).toEqual(reopened.json());
                expect(observedIds.slice(countBeforeReopen)).toEqual(confirmedFailure ? [] : ['provider-op-1']);
                expect(cancelledIds).toEqual(refusedCancel ? ['provider-op-1'] : []);
                expect(deploys).toBe(scenario === 'observation refused with a newer deploy' ? 2 : 1);
                await expect(db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                    .resolves.toMatchObject({ activeDeploymentId: servingDeploymentId });
                provider.mockClear();
                const logPath = `${path}/receipts/${accepted.deploymentId}/logs`;
                const logInput = { serverId, environmentId: env.environmentId, deploymentId: accepted.deploymentId,
                    targetLinkId, kind: 'build', tail: true };
                const foreign = await post(logPath, logInput, other);
                expect(foreign.statusCode).toBe(404);
                const mismatch = await post(logPath, { ...logInput, targetLinkId: 'unrelated-target' });
                expect(mismatch.statusCode).toBe(409);
                expect(mismatch.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
                vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
                await expect(readLogs()).resolves.toMatchObject({ ok: false, error: 'unsupported_action' });
                expect(provider).not.toHaveBeenCalled();
            } finally { await worker.stop(); }
        });
    });

    it('refuses a missing receipt for an end-to-end encrypted Account', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'home');
        const recoverySecret = randomBytes(32);
        await withHostedDeploymentFixture(async ({ account, source, post, environmentPayload, provider }) => {
            const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const { enrollE2eeFixtureAccount } = await import('@/testkit/accountEncryption');
            await enrollE2eeFixtureAccount(account.id, recoverySecret);
            const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.id]))).get(account.id);
            if (!recipient) throw new Error('Expected the enrolled Account recipient');
            const response = await post('/v1/deployments/environments', {
                ...await environmentPayload(source.source.id, { contentRoot: deriveAccountContentRootV2(recoverySecret),
                    bindingFingerprint: recipient.recipient.bindingFingerprint }), controllerMachineId: null,
            });
            expect(response.statusCode, response.body).toBe(200);
            const environment = DeploymentEnvironmentCreateResultV1Schema.parse(response.json());
            if (!environment.ok) throw new Error(environment.error);
            const { environmentId } = environment;
            const deploymentId = randomUUID();
            const denied = await post(`/v1/deployments/environments/${environmentId}/receipts/${deploymentId}/logs`,
                { serverId, environmentId, deploymentId, kind: 'build', tail: true });
            expect(denied.statusCode).toBe(404);
            expect(denied.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            expect(provider).not.toHaveBeenCalled();
        }, 'e2ee', recoverySecret);
    });

    it('settles a permanent HTTP 400 observation refusal terminally and recovers a transient HTTP 503 observation', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', undefined);
        const target = apiTargets[2]; // cloudflare-workers (1s cadence)
        await withHostedDeploymentFixture(async ({ source, createEnvironment, post }) => {
            const saved = await post('/v1/account/saved-secrets/resources', {
                resourceId: randomUUID(), displayName: 'Provider API token', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Provider API token', kind: 'token', value: 'provider-fixture-token',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
            const hostedCredential = { resourceId, resourceRevision };
            let deploySeq = 0;
            let permanentObserveCalls = 0;
            let transientObserveCalls = 0;
            const provider = vi.fn<typeof fetch>(async (url, init) => {
                const { origin, pathname } = new URL(String(url));
                expect(origin).toBe(target.origin);
                if (init?.method === 'POST' && pathname === `/client/v4/accounts/${'a'.repeat(32)}/builds/triggers/trigger-selected/builds`) {
                    deploySeq += 1;
                    return Response.json({ success: true, result: { build_uuid: `provider-op-refusal-${deploySeq}`, status: 'queued' } });
                }
                if (pathname === `/client/v4/accounts/${'a'.repeat(32)}/builds/builds/provider-op-refusal-1`) {
                    permanentObserveCalls += 1;
                    return Response.json({ success: false, errors: [{ code: 10000, message: 'Bad build request' }] }, { status: 400 });
                }
                if (pathname === `/client/v4/accounts/${'a'.repeat(32)}/builds/builds/provider-op-refusal-2`) {
                    transientObserveCalls += 1;
                    if (transientObserveCalls === 1) {
                        return new Response('Service unavailable', { status: 503 });
                    }
                    return Response.json({ success: true, result: { build_uuid: 'provider-op-refusal-2', status: 'stopped', build_outcome: 'success' } });
                }
                if (pathname === `/client/v4/accounts/${'a'.repeat(32)}/workers/scripts/backend/deployments`) {
                    return Response.json({ success: true, result: { deployments: [{ id: 'dep-2', versions: [{ version_id: 'ver-2', percentage: 100 }] }] } });
                }
                if (pathname === `/client/v4/accounts/${'a'.repeat(32)}/builds/builds`) {
                    return Response.json({ success: true, result: { builds: { 'ver-2': { build_uuid: 'provider-op-refusal-2' } } } });
                }
                if (pathname.endsWith('/subdomain')) {
                    return Response.json({ success: true, result: pathname.includes('/scripts/') ? { enabled: false } : { subdomain: 'example' } });
                }
                return Response.json(target.respond(pathname));
            });
            vi.stubGlobal('fetch', provider);
            const env = await createEnvironment();
            const path = `/v1/deployments/environments/${env.environmentId}`;
            const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId, projectSourceId: source.source.id, environmentId: env.environmentId, controllerMachineId: null,
                target: target.target, fields: target.fields, hostedCredential,
            });
            expect(checked.statusCode, checked.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(checked.json());
            if (inspection.kind !== 'ready') throw new Error('Expected ready target inspection');
            const linked = await post(`${path}/targets`, {
                serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
                role: 'runtime', targetId: target.target.localId, targetKind: target.kind, machines: [],
                source: { kind: 'plugin', contribution: target.target },
                hostedProvider: { t: 'plain', v: inspection.provider },
            });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const worker = startDeploymentWorker();
            try {
                // 1) Permanent HTTP 400 observation refusal must settle terminally as 'outcome_unknown' (once, no retry loop) and free the Environment.
                const first = await post(`${path}/deploy`, {
                    serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, requestKey: randomUUID(),
                });
                expect(first.statusCode, first.body).toBe(200);
                const firstAccepted = DeploymentReceiptResultV1Schema.parse(first.json());
                if (!firstAccepted.ok) throw new Error(firstAccepted.error);
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: firstAccepted.deploymentId } }))
                        .resolves.toMatchObject({
                            state: 'outcome_unknown', settledAt: null,
                            acceptedHostedOperation: { outcome: { error: 'provider_request_failed', failureCause: { httpStatus: 400 } } },
                        });
                }, { timeout: 4_000 });
                expect(permanentObserveCalls).toBe(1);

                // 2) Next Deploy on the same Environment is admitted immediately; a transient 503 retries and settles succeeded.
                const second = await post(`${path}/deploy`, {
                    serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, requestKey: randomUUID(),
                });
                expect(second.statusCode, second.body).toBe(200);
                const secondAccepted = DeploymentReceiptResultV1Schema.parse(second.json());
                if (!secondAccepted.ok) throw new Error(secondAccepted.error);
                await vi.waitFor(async () => {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: secondAccepted.deploymentId } }))
                        .resolves.toMatchObject({
                            state: 'succeeded', settledAt: expect.any(Date),
                            acceptedHostedOperation: { outcome: { result: { state: 'succeeded', providerDeploymentId: 'provider-op-refusal-2' } } },
                        });
                }, { timeout: 6_000 });
                expect(transientObserveCalls).toBe(2);
            } finally { await worker.stop(); }
        }, 'plain');
    });

    it.each(['plain', 'e2ee'] as const)('replays an approved %s Session deploy using the requester on another Account’s installation', async mode => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', undefined);
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        const homeFetch = globalThis.fetch;
        const recoverySecret = mode === 'e2ee' ? nacl.randomBytes(32) : undefined;
        await withHostedDeploymentFixture(async ({ account, source, app, post, person, createEnvironment }) => {
            const encryption = recoverySecret ? { type: 'legacy' as const, secret: recoverySecret } : null;
            const credentials = { token: person, encryption };
            const platform = apiTargets[0];
            const provider = vi.fn<typeof fetch>(async (url, init) => {
                const { origin, pathname } = new URL(String(url));
                expect(origin).toBe(platform.origin);
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer requester-provider-token');
                if (pathname === '/v13/deployments') {
                    const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
                    expect(body).toMatchObject({ project: 'prj_exact', gitSource: { sha } });
                    return Response.json({ id: 'dpl_requester', projectId: 'prj_exact', name: 'backend', target: 'production',
                        readyState: 'READY', aliasAssigned: true, alias: ['backend.vercel.app'], url: 'backend.vercel.app' });
                }
                const body = platform.respond(pathname);
                if (pathname === '/v9/projects/prj_exact') {
                    return Response.json({ ...body, targets: { production: { id: 'dpl_requester', aliasAssigned: true } } });
                }
                return Response.json(body);
            });
            let homeOrigin: string | undefined;
            vi.stubGlobal('fetch', (async (input, init) => {
                const destination = new URL(input instanceof Request ? input.url : String(input));
                if (destination.origin === homeOrigin) return homeFetch(input, init);
                return provider(input, init);
            }) satisfies typeof fetch);
            const saved = await post('/v1/account/saved-secrets/resources', {
                resourceId: randomUUID(), displayName: 'Requester provider API token', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Requester provider API token', kind: 'token', value: 'requester-provider-token',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
            const hostedCredential = { resourceId, resourceRevision };
            const env = await createEnvironment();
            const path = `/v1/deployments/environments/${env.environmentId}`;
            const check = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId, projectSourceId: source.source.id, environmentId: env.environmentId, controllerMachineId: null,
                target: platform.target, fields: platform.fields, hostedCredential,
            });
            expect(check.statusCode, check.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(check.json());
            if (inspection.kind !== 'ready') throw new Error('Expected real Vercel inspection to authorize the selected Git repository');
            const linked = await post(`${path}/targets`, { serverId, environmentId: env.environmentId, expectedRevision: env.revision,
                requestKey: randomUUID(), role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                source: { kind: 'plugin', contribution: platform.target }, hostedProvider: { t: 'plain', v: inspection.provider } });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const input = { serverId, environmentId: env.environmentId, targetLinkId, hostedCredential, commitSha: sha, requestKey: randomUUID() };

            const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
            const custodianToken = await auth.createToken(custodian.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const installation = await readOrCreateInstallationIdentity();
            const installationId = installation.installationId;
            const keys = { publicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installation.privateKey, 'base64url')), privateKey: installation.privateKey };
            const installationKeys = { installationPublicKey: installation.publicKey, installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url') };
            const machineId = randomUUID();
            const compatibilityHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(
                CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            );
            try {
                const registered = await app.inject({ method: 'POST', url: '/v1/machines',
                    headers: { authorization: `Bearer ${custodianToken}`, ...compatibilityHeaders },
                    payload: { id: machineId, installationId, ...installationKeys,
                        metadata: encodePlainMachineStoredContent({ host: 'session-host', platform: 'linux', happyCliVersion: 'test',
                            homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
                        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                        installationProof: signMachineInstallationProof({
                            payload: { version: 1, accountId: custodian.id, machineId, installationId, ...installationKeys },
                            privateKey: keys.privateKey,
                        }),
                    },
                });
                expect(registered.statusCode, registered.body).toBe(200);
                const { machine } = registered.json<{ machine: { id: string } }>();
                // The guest's Session there signs in with what the Home makes for that computer; only the App keeps `person`.
                const made = await post(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, { machineId: machine.id });
                expect(made.statusCode, made.body).toBe(200);
                const { token: sessionSignIn } = AccountSignInForOtherComputerOutputSchema.parse(made.json());
                const sessionCredentials = { token: sessionSignIn, encryption };
                const birthWritePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
                const sessionKey = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode });
                const metadata = buildSessionMetadataEnvelopeFields({ credentials, writePolicy: birthWritePolicy, accountEncryptionMode: mode,
                    metadata: { machineId: machine.id, permissionMode: 'default' }, agentState: null,
                    ...(sessionKey.mode === 'plain' ? { storedContentMode: 'plain' as const }
                        : { storedContentMode: 'e2ee' as const, encryptionKey: sessionKey.dataKey, encryptionVariant: 'dataKey' as const }),
                });
                const { ownerMetadataValue: _ownerMetadataValue, ...metadataFields } = metadata;
                const born = await app.inject({ method: 'POST', url: '/v1/sessions',
                    headers: { authorization: `Bearer ${sessionSignIn}`, ...compatibilityHeaders },
                    payload: { tag: randomUUID(), ...metadataFields, encryptionMode: mode,
                        dataEncryptionKey: sessionKey.mode === 'e2ee' ? sessionKey.dataEncryptionKey : null },
                });
                expect(born.statusCode, born.body).toBe(200);
                const { session } = born.json<{ session: { id: string } }>();
                onTestFinished(async () => {
                    await withAuthenticatedTestApp(registerSessionDeleteRoute, async cleanup => {
                        const remove = () => cleanup.inject({ method: 'DELETE', url: `/v1/sessions/${session.id}`,
                            headers: { authorization: `Bearer ${person}` } });
                        const deleted = await remove();
                        expect(deleted.statusCode, deleted.body).toBe(200);
                        expect(deleted.json()).toEqual({ success: true });
                        expect((await remove()).statusCode).toBe(404);
                    }, { authentication: 'real' });
                });
                if (recoverySecret) {
                    await enrollAccountFromRecoverySecretV1({
                        homeId: serverId, accountId: account.id, recoverySecret, randomBytes: nacl.randomBytes,
                        credentialIsCurrent: async () => true,
                        mutate: async payload => {
                            const enrolled = await app.inject({ method: 'PATCH', url: '/v1/account/encryption',
                                headers: { authorization: `Bearer ${person}` }, payload });
                            expect(enrolled.statusCode, enrolled.body).toBe(200);
                            return AccountPqEnrollmentMutationResponseV1Schema.parse(enrolled.json());
                        },
                    });
                }
                await expect(inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                    actorAccountId: custodian.id, machineId: machine.id, principal: { kind: 'account', accountId: account.id }, level: 'admin',
                }))).resolves.toMatchObject({ kind: 'saved' });
                await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, {
                    accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'opaque-access-key',
                }))).resolves.toMatchObject({ ok: true });
                const origin = homeOrigin = await app.listen({ host: '127.0.0.1', port: 0 });
                const realSocket = allowRealServerSocketBoundary(origin);
                const { socket: client, transport } = createHappierSocket({
                    endpoint: origin, token: sessionSignIn, clientType: 'session-scoped', sessionId: session.id, machineId: machine.id,
                    authExtras: buildCurrentCliClientCompatibilitySocketAuth('session-runner'),
                });
                const worker = startDeploymentWorker();
                try {
                    await transport.connect();
                    const registration = SessionRuntimeActivitySnapshotAckSchema.parse(await client.emitWithAck(
                        SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, { sessionId: session.id, mutationId: randomUUID(),
                            snapshot: { state: 'active', activeCount: 1 } },
                    ));
                    expect(registration.status).toBe('applied');
                    const resolveCurrentSessionMachine = app.resolveCurrentSessionMachine;
                    if (!resolveCurrentSessionMachine) throw new Error('Home Session publisher resolver is unavailable');
                    expect(await resolveCurrentSessionMachine({ accountId: account.id, sessionId: session.id })).toBe(machine.id);
                    const requestId = randomUUID();
                    const target = { kind: 'machine', machineId: machine.id } as const;
                    const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
                    const caller = { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 } as const;
                    const sessionInputSource = { sourceSessionId: session.id, sourceTurnId: 'approved-turn', via: 'action' } as const;
                    const callerPermissionMode = 'default' as const;
                    const accountStorage = await resolveCliAccountContentStorageContext({ credentials: sessionCredentials, serverBaseUrl: origin });
                    expect(accountStorage.mode).toBe(mode);
                    const actionCrypto = accountStorage.mode === 'e2ee' ? {
                        material: projectExternalActionAccountMaterialV2(accountStorage.material),
                        writePolicy: accountStorage.admittedWritePolicy,
                    } : undefined;
                    const issued = await prepareExternalActionRequesterAccountAuthorizationResult({
                        accountId: account.id, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
                        actionId, input, machineId: machine.id, sourceMachineId: machine.id, target, requestId,
                        token: sessionSignIn, tokenEpochHint: account.tokenEpoch, accountEncryptionMode: mode,
                        ...(actionCrypto ? { actionCrypto } : {}),
                        sessionActionOrigin: { v: 1, caller, sourceTurnId: sessionInputSource.sourceTurnId, callerPermissionMode, requestId },
                        installationId, privateKey: keys.privateKey,
                        isCurrent: async () => await resolveCurrentSessionMachine({ accountId: account.id, sessionId: session.id }) === machine.id,
                    });
                    if (!('authorization' in issued)) throw new Error(`Session requester admission refused: ${issued.phase}/${issued.requiredFact}`);
                    const { authorization, envelope } = issued;
                    expect(authorization.binding).toMatchObject({ accountId: account.id, custodianAccountId: custodian.id, accountEncryptionMode: mode });
                    const signApprovalInput: NonNullable<ActionExecutorContext['signExternalActionApprovalInput']> = proof =>
                        signExternalActionApprovalInputV1({ ...proof, authorizationToken: proof.authorization.token, privateKey: keys.privateKey });
                    const approvals = (token: string) => createCliApprovalsArtifactStore({
                        credentials: { token, encryption: token === custodianToken ? null : encryption },
                        serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
                    });
                    const verifyAuthorization = (retained: Parameters<typeof verifyExternalActionExecutionAuthorizationCurrent>[0]['authorization']) =>
                        verifyExternalActionExecutionAuthorizationCurrent({ authorization: retained, effectActionId: actionId, target,
                            serverHttpBaseUrl: origin, installationId, privateKey: keys.privateKey });
                    const resolveExecutionOrigin = async () => ({ machineId: machine.id, serverIdentityId: serverId });
                    const isRequesterSessionCurrent = async () =>
                        await resolveCurrentSessionMachine({ accountId: account.id, sessionId: session.id }) === machine.id;
                    const executorFor = (actorAccountId: string, token: string) => {
                        const executor: ReturnType<typeof createActionExecutor> = createActionExecutor({
                            ...createUnavailableActionTransportDeps(), ...approvals(token),
                            // The Home serves this Account's automatic checks. None exist here, so no private check may open.
                            actionAutomations: createCliActionAutomationPortV1({ token, serverHttpBaseUrl: origin, checks: {
                                prepareMatching: async () => async (_evidence, selected) => {
                                    expect(selected).toEqual([]);
                                    return { matched: [], notices: [] };
                                },
                                resolveConsent: async () => ({ current: false }),
                                allowConsent: async () => { throw new Error('This Account has no shared automatic checks'); },
                            } }),
                            isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
                                accountId: actorAccountId, machineId: machine.id, serverId,
                                resolveCurrentMachineExecutionOriginContext: resolveExecutionOrigin,
                                resolveTarget: async ({ target: reached }) => reached?.kind === 'machine' && reached.machineId === machine.id ? reached : null,
                                isAccountCurrent: async () => (await fetchAccountProfile({ token, projection: 'self' })).id === actorAccountId,
                                listAccountApiTokens: async () => { throw new Error('Account approval does not use a PAT'); },
                                externalActionMachinePublicKey: keys.publicKey,
                                verifyExternalExecutionAuthorization: ({ authorization: retained }) => verifyAuthorization(retained),
                                isSessionCallerCurrent: async ({ caller: source }) =>
                                    await resolveCurrentSessionMachine({ accountId: actorAccountId, sessionId: source.sessionId }) === machine.id,
                                resolveCurrentPermissionMode: async () => callerPermissionMode,
                                resolveCurrentSessionAgentSpawnPolicyV1: async (_origin, signal) =>
                                    (await resolveAvailableAccountSettings({
                                        credentials: { token, encryption: token === custodianToken ? null : encryption },
                                        publication: 'invocation', signal,
                                    }))?.sessionAgentSpawnPolicyV1 ?? null,
                            }),
                            prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({
                                receivingCustody: testAccountActionCustody,
                                machineId: machine.id, serverId, serverBaseUrl: origin, daemonWorkSignal: new AbortController().signal,
                                resolveCurrentMachineExecutionOriginContext: resolveExecutionOrigin,
                                prepareRequesterAccountContext: input => prepareInstalledRequesterAccountActionContext({
                                    authorization: input.authorization, purpose: input.purpose ?? { kind: 'external_action' },
                                    machineId: machine.id, serverId, serverHttpBaseUrl: origin,
                                    ownCredentials: { token: custodianToken, encryption: null },
                                    resolveAuthenticatedOwnAccountId: async () => (await fetchAccountProfile({ token: custodianToken, projection: 'self' })).id,
                                    resolveRequesterSessionBootstrap: async (id, attribution) =>
                                        id === session.id && attribution.accountId === account.id
                                            ? { credentials: sessionCredentials, attribution, serverHttpBaseUrl: origin, getBoundSessionId: () => session.id,
                                                isCurrent: isRequesterSessionCurrent, release: async () => {} }
                                            : null,
                                    resolveCurrentMachineExecutionOriginContext: resolveExecutionOrigin,
                                    createExecutor: () => executor,
                                    ...(input.signal ? { signal: input.signal } : {}),
                                }),
                            }),
                            ...createCliDeploymentActionDeps({
                                serverHttpBaseUrl: origin,
                                admitAccount: (home, ctx) => home === serverId && ctx.runtimeAccountId === actorAccountId ? null
                                    : { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' },
                                resolveRequestHeaders: (ctx, effectActionId, request) => {
                                    const retained = ctx.externalActionExecutionAuthorization;
                                    if (retained) return retained.requesterHttpProjection?.createRequestHeaders({ ...request, effectActionId }) ?? null;
                                    return request.path.endsWith('/deploy') ? null : { authorization: `Bearer ${token}` };
                                },
                                dispatchReceipt: async () => { throw new Error('A Home receipt must never require a Machine'); },
                            }),
                        });
                        return executor;
                    };
                    const reviewer = { surface: 'cli', authority: 'present_user', serverId, serverIdentityId: serverId,
                        runtimeAccountId: account.id, actionCaller: { kind: 'host' }, actionRequestId: randomUUID() } as const;
                    const executor = executorFor(account.id, person);
                    await runWithServerHttpBaseUrl(origin, async () => {
                        const asked = await executorFor(account.id, sessionSignIn).execute(actionId, input, { ...reviewer, surface: 'agent', authority: 'account_automation',
                            sessionId: session.id, actionCaller: caller, actionRequestId: requestId, defaultSessionMachineId: machine.id,
                            sessionInputSource, callerPermissionMode,
                            externalActionExecutionAuthorization: authorization, externalActionTarget: target, originalActionEnvelope: envelope,
                            signExternalActionApprovalInput: signApprovalInput });
                        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                        if (!asked.ok || !asked.result || typeof asked.result !== 'object'
                            || !('artifactId' in asked.result) || typeof asked.result.artifactId !== 'string') {
                            throw new Error('Expected a saved Ask approval request');
                        }
                        const decision = { artifactId: asked.result.artifactId, decision: 'approve' } as const;
                        const foreign = await executorFor(custodian.id, custodianToken).execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, decision,
                            { ...reviewer, runtimeAccountId: custodian.id });
                        expect(foreign, JSON.stringify(foreign)).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
                        expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(0);
                        const approved = await executor.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, decision, reviewer);
                        expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
                        expect(await approvals(person).approvalsGet({ artifactId: decision.artifactId, serverId })).toMatchObject({
                            status: 'executed', executionOriginV1: { accountId: account.id, requestId, caller, authority: 'account_automation' },
                        });
                    });
                    await worker.settled();
                    await expect(db.deployment.findFirstOrThrow({ where: { environmentId: env.environmentId } })).resolves.toMatchObject({
                        requestedByAccountId: account.id, acceptedControllerMachineId: null, state: 'succeeded',
                        acceptedHostedOperation: { outcome: { result: { providerDeploymentId: 'dpl_requester' } } },
                    });
                    expect(provider.mock.calls.filter(([url, init]) => new URL(String(url)).pathname === '/v13/deployments'
                        && init?.method === 'POST')).toHaveLength(1);
                } finally {
                    try {
                        if (client.connected) {
                            const closed = SessionRuntimeActivityCloseAckSchema.parse(await client.emitWithAck(
                                SESSION_RUNTIME_ACTIVITY_CLOSE_EVENT, { sessionId: session.id },
                            ));
                            expect(['closed', 'already_inactive']).toContain(closed.status);
                        }
                    } finally {
                        client.disconnect();
                        realSocket.dispose();
                        await worker.stop();
                    }
                }
            } finally {
                await db.accessKey.deleteMany({ where: { machineId } });
                await db.machine.deleteMany({ where: { id: machineId } });
            }
        }, mode, recoverySecret, true);
    });

    it('lets a different Team manager create a hosted Git Environment and link with all Machines off', async () => {
        await withHostedDeploymentFixture(async ({ account, stranger, source, app, post, other, foreignAgent, targetContent }) => {
            const team = await db.team.create({ data: { name: 'Hosted Git deployment Team' } });
            const member = await db.account.create({ data: { encryptionMode: 'plain' } });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
            const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: account.id, role: 'owner' },
                { teamId: team.id, accountId: stranger.id, role: 'admin' },
                { teamId: team.id, accountId: member.id, role: 'member' },
            ] });
            const teamSource = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                serverId, requestKey: randomUUID(), name: 'Team hosted Git deployment', audience: [],
                owner: { kind: 'team', teamId: team.id }, repository: source.source.repository,
            }));
            expect(teamSource).toMatchObject({ ok: true });
            if (!teamSource.ok) throw new Error(teamSource.error);
            expect(await db.machine.count()).toBe(0);

            const path = '/v1/deployments/environments';
            const request = {
                serverId, projectSourceId: teamSource.source.id, requestKey: randomUUID(), controllerMachineId: null,
                name: 'Team production', purpose: 'standard', protection: 'production',
                deployerMode: 'managers', definition: { from: 'repository', ref: 'main' },
            };
            const response = await post(path, request, other);
            expect(response.statusCode, response.body).toBe(200);
            const { environmentId } = response.json<{ environmentId: string }>();
            const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            expect(environment).toMatchObject({
                projectSourceId: teamSource.source.id, createdByAccountId: stranger.id, controllerMachineId: null,
            });
            expect(await db.artifact.findUniqueOrThrow({ where: { id: environment.contentArtifactId } })).toMatchObject({
                accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'plain',
            });
            const readMemberContent = (actorAccountId: string) => inTx(tx => readArtifactForCallerInTx(tx, {
                actorAccountId, artifactId: environment.contentArtifactId,
            }));
            const content = await readMemberContent(member.id);
            expect(content).toMatchObject({ ok: true, artifact: { encryptionMode: 'plain' } });
            if (!content.ok) throw new Error(content.error);
            const { body } = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(content.artifact.body));
            expect(JSON.parse(body)).toMatchObject({ name: 'Team production', definition: { kind: 'repository', ref: 'main' } });
            const query = new URLSearchParams({ serverId, projectSourceId: teamSource.source.id, includeArtifacts: 'true' });
            const read = (url: string, token: string) => app.inject({ method: 'GET', url,
                headers: { authorization: `Bearer ${token}` } });
            const detailUrl = `${path}/${environmentId}?serverId=${serverId}&includeArtifacts=true`;
            const detail = await read(detailUrl, memberToken);
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ environment: { id: environmentId },
                artifacts: [{ id: environment.contentArtifactId }] });
            const list = await read(`${path}?${query}`, memberToken);
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json()).toMatchObject({ items: [{ id: environmentId }],
                artifacts: [{ id: environment.contentArtifactId }] });
            expect((await read(detailUrl, outsiderToken)).statusCode).toBe(404);
            expect(await readMemberContent(outsider.id)).toMatchObject({ ok: false });
            expect((await post(path, { ...request, requestKey: randomUUID() }, memberToken)).json()).toMatchObject({
                ok: false, error: 'deployment_access_denied',
            });
            expect((await post(path, { ...request, requestKey: randomUUID() }, foreignAgent, 'account_automation')).json())
                .toMatchObject({ ok: false });
            expect((await post(path, request, other)).json()).toMatchObject({ environmentId, replayed: true });
            const linkInput = { serverId, environmentId, expectedRevision: environment.revision,
                requestKey: randomUUID(), role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                hostedProvider: { t: 'plain', v: { ...targetContent, sourceMethod: 'gitIntegration',
                    credentialPrincipal: { ...targetContent.credentialPrincipal, accountId: stranger.id,
                        target: { kind: 'hosted', hostedCredential: { resourceId: 'broker:vercel', resourceRevision: 1 } } },
                } },
            };
            const linkPath = `${path}/${environmentId}/targets`;
            const foreignTeam = await db.team.create({ data: { name: 'Other Team' } });
            await db.teamMembership.create({ data: { teamId: foreignTeam.id, accountId: outsider.id, role: 'owner' } });
            const acrossTeams = await post(linkPath, linkInput, outsiderToken);
            expect(acrossTeams.statusCode, acrossTeams.body).toBe(404);
            const namingMachine = await post(linkPath, { ...linkInput, machineId: randomUUID() }, other);
            expect(namingMachine.statusCode, namingMachine.body).toBe(400);
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: stranger.id,
                metadata: '{}', installationId: randomUUID() } });
            try {
                await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { controllerMachineId: machine.id } });
                const withController = await post(linkPath, linkInput, other);
                expect(withController.json()).toMatchObject({ ok: false, error: 'machine_unavailable' });
            } finally {
                await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { controllerMachineId: null } });
                await db.machine.delete({ where: { id: machine.id } });
            }
            const linked = await post(linkPath, linkInput, other);
            expect(linked.statusCode, linked.body).toBe(200);
            const environmentPath = `${path}/${environmentId}`;
            const editedContent = DeploymentEnvironmentContentV1Schema.parse(JSON.parse(body));
            const editContent = async (expectedRevision: number, name: string) => {
                const artifactId = randomUUID();
                const prepared = await post('/v1/artifacts', {
                    id: artifactId, owner: { kind: 'team', teamId: team.id },
                    kind: 'v1:other:deployment-environment.v1',
                    header: encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: name }),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ ...editedContent, name }) }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                }, other);
                expect(prepared.statusCode, prepared.body).toBe(200);
                const edited = await app.inject({ method: 'PATCH', url: environmentPath,
                    headers: { authorization: `Bearer ${other}` },
                    payload: { serverId, environmentId, expectedRevision,
                        contentArtifactId: artifactId, contentHeaderVersion: 1, contentBodyVersion: 1, patch: {} } });
                expect(edited.statusCode, edited.body).toBe(200);
                return artifactId;
            };
            const afterLink = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            await editContent(afterLink.revision, 'CLI edit before assigning a computer');
            expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } }))
                .toMatchObject({ contentArtifactId: environment.contentArtifactId });
            const assignedMachineKeys = installationKeyPairFixture();
            const assignedMachine = await db.machine.create({ data: {
                id: randomUUID(), accountId: stranger.id, installationId: randomUUID(),
                installationPublicKey: assignedMachineKeys.ed25519PublicKey,
                installationMlDsa65PublicKey: assignedMachineKeys.publicKey,
                installationXWingPublicKey: installationXWingPublicKeyFixture(assignedMachineKeys.publicKey),
                metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            } });
            onTestFinished(async () => {
                await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { controllerMachineId: null } });
                await db.machine.delete({ where: { id: assignedMachine.id } });
            });
            await db.machineGrant.create({ data: {
                machineId: assignedMachine.id, principalKind: 'team', teamId: team.id,
                accessLevel: 'admin', createdByAccountId: stranger.id,
            } });
            const current = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            const assigned = await post(`${environmentPath}/controller`, { serverId, environmentId,
                expectedRevision: current.revision, controllerMachineId: assignedMachine.id }, other);
            expect(assigned.statusCode, assigned.body).toBe(200);
            const donorId = await editContent(assigned.json().revision, 'CLI edit after assigning a computer');
            expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } }))
                .toMatchObject({ controllerMachineId: assignedMachine.id, contentArtifactId: donorId });
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: stranger.id } });
            expect((await post(path, request, other)).json()).toMatchObject({ ok: false });
        });
    });

    it('keeps an encrypted Team Environment sealed after its controller is removed', async () => {
        const recoverySecret = randomBytes(32);
        await withHostedDeploymentFixture(async ({ account, source, post, targetContent }) => {
            const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const { enrollE2eeFixtureAccount } = await import('@/testkit/accountEncryption');
            await enrollE2eeFixtureAccount(account.id, recoverySecret);
            const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.id]))).get(account.id);
            if (!recipient) throw new Error('Expected the enrolled Account recipient');
            const team = await db.team.create({ data: { name: 'Encrypted deployment Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'owner' } });
            const teamSource = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                serverId, requestKey: randomUUID(), name: 'Encrypted Team deployment', audience: [],
                owner: { kind: 'team', teamId: team.id }, repository: source.source.repository,
            }));
            if (!teamSource.ok) throw new Error(teamSource.error);
            // Seed an existing Team Artifact containing ciphertext, then exercise the live link route.
            const reference = await storeArtifact(account.id, 'deployment-environment.v1', createDeploymentEnvironmentDetailV1().content, {
                contentRoot: deriveAccountContentRootV2(recoverySecret), bindingFingerprint: recipient.recipient.bindingFingerprint,
            });
            const artifact = await db.artifact.update({ where: { id: reference.contentArtifactId },
                data: { accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'e2ee' } });
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id,
                metadata: '{}', installationId: randomUUID() } });
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: teamSource.source.id, createdByAccountId: account.id, controllerMachineId: machine.id,
                protection: 'production', purpose: 'standard', deployerMode: 'managers', ...reference,
            } });
            const path = `/v1/deployments/environments/${environment.id}`;
            // The controller setter requires a replacement Machine. Seed the detached storage state directly.
            const { revision } = await db.deploymentEnvironment.update({ where: { id: environment.id },
                data: { controllerMachineId: null, revision: { increment: 1 } }, select: { revision: true } });
            await db.machine.delete({ where: { id: machine.id } });
            const linked = await post(`${path}/targets`, { serverId, environmentId: environment.id, expectedRevision: revision,
                requestKey: randomUUID(), role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                hostedProvider: { t: 'plain', v: { ...targetContent, sourceMethod: 'gitIntegration',
                    credentialPrincipal: { ...targetContent.credentialPrincipal,
                        target: { kind: 'hosted', hostedCredential: { resourceId: 'broker:vercel', resourceRevision: 1 } } },
                } },
            });
            expect(linked.statusCode, linked.body).toBe(403);
            expect(linked.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
            expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } })).toMatchObject({
                ...reference, controllerMachineId: null, runtimeTargetLinkId: null,
            });
            expect(await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).toMatchObject({
                teamEncryptionMode: 'e2ee', header: artifact.header, body: artifact.body,
            });
        }, 'e2ee', recoverySecret);
    });

    it.each(['plain', 'e2ee'] as const)('creates a Home Environment without a prepared Artifact on a %s Account', async mode => {
        await withHostedDeploymentFixture(async ({ source, account, post, other }) => {
            const path = '/v1/deployments/environments';
            const request = { serverId, projectSourceId: source.source.id, requestKey: randomUUID(),
                controllerMachineId: null, name: 'Staging', purpose: 'standard', protection: 'nonProduction',
                deployerMode: 'managers', definition: { from: 'repository', ref: 'staging' } };
            const created = await post(path, request);
            expect(created.statusCode, created.body).toBe(200);
            const { environmentId } = created.json<{ environmentId: string }>();
            const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            expect(environment).toMatchObject({ controllerMachineId: null, createdByAccountId: account.id });
            const content = await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: account.id,
                artifactId: environment.contentArtifactId }));
            expect(content).toMatchObject({ ok: true, artifact: { encryptionMode: 'plain' } });
            if (!content.ok) throw new Error(content.error);
            const { body } = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(content.artifact.body));
            expect(JSON.parse(body)).toMatchObject({ name: 'Staging', definition: { kind: 'repository', ref: 'staging' } });
            expect(decodePlainArtifactStoredContent(content.artifact.header)).toMatchObject({ environmentId });
            expect((await post(path, request)).json()).toMatchObject({ environmentId, replayed: true });
            expect((await post(path, request, other)).json()).toMatchObject({ ok: false });
            expect(await db.machine.count()).toBe(0);
            if (mode === 'e2ee') {
                const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}',
                    installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(installationKeyPairFixture().publicKey) } });
                try {
                    const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = environment;
                    expect((await post(path, { serverId, projectSourceId: source.source.id, requestKey: randomUUID(),
                        controllerMachineId: machine.id, purpose: request.purpose, protection: request.protection,
                        deployerMode: request.deployerMode, contentArtifactId, contentHeaderVersion, contentBodyVersion,
                    })).json()).toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
                } finally {
                    await db.machine.delete({ where: { id: machine.id } });
                }
            }
        }, mode);
    });

    it('refuses a signed Session execution that cannot produce an installed broker proof', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.invalid');
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
        await withHostedDeploymentFixture(async ({ account, stranger, app, linkTarget, credential, provider }) => {
            const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration' });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const url = `${path}/deploy`;
            const input = { serverId, environmentId: env.environmentId, targetLinkId, hostedCredential: credential, commitSha: sha, requestKey: randomUUID() };
            const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
            const admit = async (requester: typeof account) => {
                const keys = installationKeyPairFixture();
                const installationId = randomUUID();
                const machine = await db.machine.create({ data: {
                    id: randomUUID(), accountId: requester.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey),
                    metadata: encodePlainMachineStoredContent({ host: 'session-host', platform: 'linux', happyCliVersion: 'test',
                        homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
                    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                } });
                try {
                    const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
                    await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id, sessionId: session.id, data: 'source' } });
                    const target = { kind: 'machine', machineId: machine.id } as const;
                    const requestId = input.requestKey;
                    const body = projectNativeJsonValueForTransport(input);
                    const authorization = await auth.mintExternalActionExecutionAuthorization({
                        accountId: requester.id, serverIdentityId: serverId,
                        authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, actionId,
                        machineId: machine.id, target, requestId,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, target, requestId, input: body }),
                        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                            sourceTurnId: 'approved-turn', callerPermissionMode: null, requestId },
                        sessionActionSource: { machineId: machine.id, installationId },
                    }, { input: body, resolveCurrentSessionMachine: async () => machine.id });
                    app.resolveCurrentSessionMachine = async source =>
                        source.sessionId === session.id && source.accountId === requester.id ? machine.id : null;
                    return await app.inject({ method: 'POST', url, payload: input, headers: {
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId: actionId, target, requestId, installationId,
                            method: 'POST', path: url, body, privateKey: keys.secretKey,
                        }),
                    } });
                } finally {
                    await db.accessKey.deleteMany({ where: { machineId: machine.id } });
                    await db.machine.delete({ where: { id: machine.id } });
                }
            };
            await expect(admit(stranger)).rejects.toThrow();
            const response = await admit(account);
            expect(response.json(), response.body).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(0);
            expect(provider).not.toHaveBeenCalled();
        });
    });

    const legacyBrokerTargets = [
        { kind: 'vercel', pluginId, localId: 'runtime', purpose: 'deploy.manage',
            providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
            selection: { kind: 'production' }, native: { projectName: 'backend', gitSource: { type: 'github', repoId: '123' }, gitBranch: 'main' } },
        { kind: 'railway', pluginId: 'happier.deploy.railway', localId: 'runtime', purpose: 'cloud-api',
            providerIdentity: { providerAccountId: 'project', providerResourceId: 'service', providerEnvironment: 'environment' },
            selection: { projectId: 'project', environmentId: 'environment', serviceId: 'service' },
            native: { projectName: 'backend' } },
        { kind: 'cloudflare-pages', pluginId: 'happier.deploy.cloudflare', localId: 'pages', purpose: 'deploy.manage',
            providerIdentity: { providerAccountId: 'cf_account', providerResourceId: 'project', providerEnvironment: 'production' },
            selection: { kind: 'production' }, native: { projectName: 'backend', pages: { projectMode: 'gitIntegration', productionBranch: 'main' } } },
        { kind: 'cloudflare-workers', pluginId: 'happier.deploy.cloudflare', localId: 'workers', purpose: 'deploy.manage',
            providerIdentity: { providerAccountId: 'cf_account', providerResourceId: 'script-tag', providerEnvironment: 'script:backend' },
            selection: { kind: 'script', scriptName: 'backend' }, native: { projectName: 'backend', triggerUuid: 'worker-trigger' } },
    ] as const;

    it.each(legacyBrokerTargets.flatMap(target => (['plain', 'e2ee'] as const).map(mode => ({
        target, mode, action: target.kind === 'vercel' ? 'Link' : 'Deploy',
    }))))(
        'refuses a legacy $target.kind Home $action on a $mode Account before metering or provider contact', async ({ target, mode }) => {
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
            vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
            vi.stubEnv('HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX', '1');
            await withHostedDeploymentFixture(async ({ account, other, foreignCredential, createEnvironment, post }) => {
                const payload = { resourceId: randomUUID(), displayName: 'Provider API token',
                    kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Provider API token', kind: 'token', value: 'provider-fixture-token',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } } };
                if (mode === 'e2ee') {
                    const refused = await post('/v1/account/saved-secrets/resources', { ...payload, resourceId: randomUUID(),
                        storedContent: { t: 'plain', v: { ...payload.storedContent.v, hostedWorkerConsents: undefined } } });
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toEqual({ error: 'account_mode_mismatch' });
                }
                const saved = await post('/v1/account/saved-secrets/resources', payload);
                expect(saved.statusCode, saved.body).toBe(200);
                const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
                const hostedCredential = { resourceId, resourceRevision };
                const env = await createEnvironment();
                const path = `/v1/deployments/environments/${env.environmentId}`;
                const source = { kind: 'plugin', contribution: { pluginId: target.pluginId, localId: target.localId } };
                const link = { serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
                    role: 'runtime', targetId: target.localId, targetKind: target.kind, machines: [], source,
                    hostedProvider: { t: 'plain', v: { credentialPrincipal: { kind: 'account', accountId: account.id,
                        purpose: { consumer: source.contribution, purpose: target.purpose }, target: { kind: 'hosted', hostedCredential } },
                    providerIdentity: target.providerIdentity, providerEnvironment: { kind: 'native', selection: target.selection },
                    sourceMethod: 'gitIntegration', repositoryAccess: { status: 'ready', repository: gitRepository }, preparedNative: target.native } } };
                const linked = await post(`${path}/targets`, link);
                if (target.kind === 'vercel') {
                    expect(linked.statusCode, linked.body).toBe(403);
                    expect(linked.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                    expect(await db.deploymentTargetLink.count({ where: { environmentId: env.environmentId } })).toBe(0);
                    return;
                }
                expect(linked.statusCode, linked.body).toBe(200);
                const { targetLinkId } = linked.json<{ targetLinkId: string }>();
                const linkRow = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                expect(await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: account.id,
                    artifactId: linkRow.contentArtifactId, projection: 'headers' })))
                    .toMatchObject({ ok: true, artifact: { encryptionMode: 'plain' } });
                const input = { serverId, environmentId: env.environmentId, targetLinkId, hostedCredential };
                expect((await post(`${path}/deploy`, input, other)).json()).toMatchObject({ ok: false });
                expect((await post(`${path}/deploy`, { ...input, hostedCredential: foreignCredential })).json())
                    .toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                const provider = vi.fn<typeof fetch>();
                vi.stubGlobal('fetch', provider);
                const deploy = await post(`${path}/deploy`, input);
                expect(deploy.statusCode, deploy.body).toBe(503);
                expect(deploy.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(0);
                expect(await db.hostedUsageBucket.count({ where: { ownerKind: 'account', ownerId: account.id } })).toBe(0);
                expect(await inTx(tx => countAccountManagedServersInTx(tx, account.id))).toBe(0);
                expect(provider).not.toHaveBeenCalled();
            }, mode);
        },
    );


    it.each([
        ['relays signed inspection, deploy and rollback through Home and settles pending withdrawal', 'withdrawal'],
        ['relays signed inspection, deploy and rollback through Home and settles pending Project deletion', 'Project deletion'],
        ['stops a pending private Broker deployment and records the reconciled provider outcome on Home', 'Stop'],
        ['deploys, rolls back and detaches a Team hosted Git Environment with all Machines off', 'Team'],
    ] as const)('%s', async (_title, outcome) => {
        await withHostedDeploymentFixture(async ({ source: personalSource, account, stranger, other, agent, post, app, linkTarget }) => {
            const team = outcome === 'Team' ? await db.team.create({ data: { name: 'Hosted private Broker Team' } }) : null;
            if (team) await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: stranger.id, role: 'owner' },
                { teamId: team.id, accountId: account.id, role: 'admin' },
            ] });
            const source = team ? await inTx(tx => createProjectSourceInTx(tx, stranger.id, {
                serverId, requestKey: randomUUID(), name: 'Team private Broker project', audience: [],
                owner: { kind: 'team', teamId: team.id }, repository: personalSource.source.repository,
            })) : personalSource;
            if (!source.ok) throw new Error(source.error);
            const { createPrivateDeploymentBroker, registerPrivateBrokerCredential } = await import('./privateBroker/privateDeploymentBroker');
            const privateOrigin = 'https://private-broker.invalid';
            const submissionToken = randomBytes(32).toString('base64url');
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', privateOrigin);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submissionToken);
            const binding = { brokerId: 'private-broker', homeId: serverId, accountId: account.id,
                tenantId: 'tenant', projectId: 'project', resourceId: 'broker:vercel', resourceRevision: 1 };
            const target = { projectSourceId: source.source.id, sourceRevision: source.source.revision,
                repository: { ...gitRepository, kind: 'github' }, providerAccountId: 'team_exact', providerProjectId: 'prj_exact',
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            } as const;
            const proofLifetimeMs = 60_000;
            const { enrollment, sign, signEffect } = await createBrokerTestAccount({ homeId: serverId, accountId: account.id });
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const key = { keyId: 'isolated-broker-test-key', publicKey, privateKey };
            const envelope = await sealPrivateBrokerCredentialV1(key, binding, 'isolated-provider-token', randomBytes);
            let responseLost = false;
            let mutationResponseLost = false;
            let nativeDeploys = 0;
            let nativeRollbacks = 0;
            let rollbackSourceReady = false;
            let servingDeploymentId: string | undefined;
            const statusReads: string[] = [];
            let rateLimitResetAtMs: number | undefined;
            let servedRateLimit = false;
            let resumedStatusReadAtMs = 0;
            const failedObserveResponses: number[] = [];
            let failNextCustodyRead = false;
            let interruptNextProviderBody = false;
            const nativeStatus = new Map<string, 'BUILDING' | 'READY' | 'ERROR' | 'CANCELED'>();
            const provider = vi.fn<typeof fetch>(async (url, init) => {
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer isolated-provider-token');
                const targetUrl = new URL(String(url));
                if (targetUrl.pathname === '/v13/deployments') {
                    nativeDeploys += 1;
                    expect(init?.method).toBe('POST');
                    expect(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array))).toMatchObject({
                        project: 'prj_exact', gitSource: { repoId: '123', sha },
                    });
                    if (mutationResponseLost) throw new TypeError('provider mutation response lost');
                    const ready = outcome !== 'Stop' && nativeDeploys === 1;
                    const deploymentId = `dpl_exact_${nativeDeploys}`;
                    if (ready) {
                        servingDeploymentId = deploymentId;
                        if (team) nativeStatus.set(deploymentId, 'READY');
                    }
                    return Response.json({ id: deploymentId, projectId: 'prj_exact', name: 'backend',
                        target: 'production', readyState: ready ? 'READY' : 'QUEUED', aliasAssigned: ready,
                        alias: ['backend.vercel.app'] });
                }
                if (init?.method === 'PATCH') {
                    if (targetUrl.pathname === '/v12/deployments/dpl_exact_1/cancel') {
                        nativeStatus.set('dpl_exact_1', 'CANCELED');
                        return Response.json({ error: { code: 'deployment_not_running' } }, { status: 400 });
                    }
                    expect(targetUrl.pathname).toBe('/v12/deployments/dpl_exact_2/cancel');
                    return Response.json({ id: 'dpl_exact_2', target: 'production' });
                }
                const rollbackDeploymentId = team ? 'dpl_exact_1' : 'dpl_exact_2';
                if (targetUrl.pathname === `/v1/projects/prj_exact/rollback/${rollbackDeploymentId}`) {
                    nativeRollbacks += 1;
                    expect(init?.method).toBe('POST');
                    if (!rollbackSourceReady) return new Response(null, { status: 409 });
                    if (team) await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: account.id } });
                    servingDeploymentId = rollbackDeploymentId;
                    return new Response(null, { status: 201 });
                }
                expect(init?.method).toBe('GET');
                if (targetUrl.pathname.startsWith('/v13/deployments/')) {
                    const id = targetUrl.pathname.split('/').at(-1)!;
                    statusReads.push(id);
                    if (outcome !== 'Stop' && id === 'dpl_exact_2' && !servedRateLimit) {
                        servedRateLimit = true;
                        rateLimitResetAtMs = (Math.ceil(Date.now() / 1000) + 3) * 1000;
                        return Response.json({ error: { code: 'rate_limited' } }, { status: 429,
                            headers: { 'x-ratelimit-reset': String(rateLimitResetAtMs / 1000) } });
                    }
                    if (id === 'dpl_exact_2') resumedStatusReadAtMs = Date.now();
                    if (interruptNextProviderBody) {
                        interruptNextProviderBody = false;
                        return new Response(new ReadableStream({
                            start(stream) { stream.error(new TypeError('provider observation body interrupted')); },
                        }));
                    }
                    const readyState = nativeStatus.get(id) ?? 'BUILDING';
                    if (readyState === 'READY') servingDeploymentId = id;
                    return Response.json({ id, projectId: 'prj_exact', name: 'backend', target: 'production',
                        readyState, aliasAssigned: readyState === 'READY', alias: ['backend.vercel.app'] });
                }
                if (responseLost) throw new TypeError('provider response lost');
                if (targetUrl.pathname === '/v9/projects/prj_exact') return Response.json({ id: 'prj_exact', accountId: 'team_exact', name: 'backend',
                    ...vercelProjectServingTarget(servingDeploymentId),
                    ...(nativeRollbacks && rollbackSourceReady ? { lastAliasRequest: { type: 'rollback', toDeploymentId: rollbackDeploymentId, jobStatus: 'succeeded' } } : {}),
                    link: { type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' } });
                expect(targetUrl.pathname).toBe('/v1/integrations/search-repo');
                return Response.json({ repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'backend' }] });
            });
            const storage = await createBrokerTestDatabase();
            try {
                await registerPrivateBrokerCredential(storage.url, {
                    binding, target, accountRecoveryPublicKey: enrollment.binding.ed25519Pk, enrollment, proofLifetimeMs,
                });
                const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: binding.brokerId,
                    submissionTokens: [{ homeId: binding.homeId, token: submissionToken }], key, fetchProvider: provider });
                try {
                    let workerStatus: number | undefined;
                    let dropWorkerResponse = false;
                    const transport = vi.fn<typeof fetch>(async (url, init) => {
                        const destination = new URL(String(url));
                        expect(destination.origin).toBe(privateOrigin);
                        expect([DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                            DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1,
                            DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1])
                            .toContain(destination.pathname);
                        const payload = String(init?.body);
                        expect(payload).not.toContain('isolated-provider-token');
                        const headers = new Headers(init?.headers);
                        expect(headers.get('authorization')).toBe(`Bearer ${submissionToken}`);
                        const send = () => broker.app.inject({ method: 'POST', url: destination.pathname,
                            headers: Object.fromEntries(headers), payload });
                        const isObservation = destination.pathname === DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1;
                        let response;
                        if (isObservation && failNextCustodyRead) {
                            failNextCustodyRead = false;
                            await storage.database.exec('ALTER TABLE broker_operation RENAME COLUMN result TO unavailable_result');
                            response = await send().finally(async () => {
                                await storage.database.exec('ALTER TABLE broker_operation RENAME COLUMN unavailable_result TO result');
                            });
                        } else {
                            response = await send();
                        }
                        if (isObservation && response.statusCode >= 500) failedObserveResponses.push(response.statusCode);
                        workerStatus = response.statusCode;
                        if (dropWorkerResponse) throw new TypeError('Worker response lost after processing the request');
                        return new Response(response.body, { status: response.statusCode });
                    });
                    vi.stubGlobal('fetch', transport);
                    const issuedAt = Date.now();
                    const scope = { ...binding, ...target, issuedAt, expiresAt: issuedAt + proofLifetimeMs };
                    const credential = await post(DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, await sign({ ...scope, operation: 'enroll', envelope }));
                    expect(credential.statusCode, credential.body).toBe(200);
                    const checkPath = DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1;
                    if (team) {
                        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
                        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
                        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
                        const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
                        const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
                        expect(await db.machine.count()).toBe(0);
                        const environments = '/v1/deployments/environments';
                        const created = await post(environments, {
                            serverId, projectSourceId: source.source.id, requestKey: randomUUID(), controllerMachineId: null,
                            name: 'Team private Broker production', purpose: 'standard', protection: 'production',
                            deployerMode: 'members', definition: { from: 'repository', ref: 'main' },
                        });
                        expect(created.statusCode, created.body).toBe(200);
                        const { environmentId, revision } = created.json<{ environmentId: string; revision: number }>();
                        const path = `${environments}/${environmentId}`;
                        const ready = await post(checkPath, { environmentId,
                            brokerInspection: await sign({ ...scope, operation: 'vercel.inspect', operationId: randomUUID() }) });
                        expect(ready.statusCode, ready.body).toBe(200);
                        const inspection = DeploymentTargetCheckResultV1Schema.parse(ready.json());
                        if (inspection.kind !== 'ready') throw new Error(ready.body);
                        const link = { serverId, environmentId, expectedRevision: revision, requestKey: randomUUID(),
                            role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                            source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                            hostedProvider: { t: 'plain', v: inspection.provider },
                        };
                        const linked = await post(`${path}/targets`, link);
                        expect(linked.statusCode, linked.body).toBe(200);
                        const { targetLinkId, targetLinkRevision } = linked.json<{ targetLinkId: string; targetLinkRevision: number }>();
                        const readEnvironment = () => db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
                        const readLink = () => db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                        const replace = await post(`${path}/targets`, { ...link, requestKey: randomUUID(),
                            replacesLinkId: targetLinkId, expectedTargetLinkRevision: targetLinkRevision,
                            expectedRevision: (await readEnvironment()).revision }, memberToken);
                        expect(replace.statusCode, replace.body).toBe(403);
                        const pin = { resourceId: binding.resourceId, resourceRevision: binding.resourceRevision };
                        const intent = { serverId, environmentId, targetLinkId, hostedCredential: pin };
                        const noKey = await post(`${path}/deploy`, { ...intent, commitSha: sha }, memberToken);
                        expect(noKey.statusCode, noKey.body).toBe(403);
                        expect(noKey.json()).toMatchObject({ errorCode: 'broker_credential_owner_required' });

                        const effect = { ...scope, environmentId, targetLinkId, expectedTargetLinkRevision: targetLinkRevision };
                        const signDeploy = (providerProjectId: string = effect.providerProjectId) => signEffect({
                            ...effect, providerProjectId, operation: 'vercel.deploy', operationId: randomUUID(), commitSha: sha,
                        });
                        const readReceipt = (id: string) => db.deployment.findUniqueOrThrow({ where: { id } });
                        const deploy = (brokerEffect: Awaited<ReturnType<typeof signDeploy>>) =>
                            post(`${path}/deploy`, { ...intent, commitSha: sha, brokerEffect });
                        const linkArtifact = await db.artifact.findUniqueOrThrow({ where: { id: (await readLink()).contentArtifactId } });
                        const altered = { ...inspection.provider,
                            providerIdentity: { ...inspection.provider.providerIdentity, providerResourceId: 'prj_substituted' } };
                        const alteredBody = storePlainArtifactDbBytes({
                            owner: { kind: 'team', teamId: team.id }, artifactId: linkArtifact.id, field: 'body',
                            content: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(altered) })),
                        });
                        if (!alteredBody) throw new Error('Expected sealed Team link');
                        const worker = startDeploymentWorker();
                        let wrongReceiptId: string;
                        try {
                            await db.artifact.update({ where: { id: linkArtifact.id }, data: { body: alteredBody } });
                            const original = await deploy(await signDeploy());
                            expect(original.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
                            const substituted = await signDeploy('prj_substituted');
                            wrongReceiptId = substituted.request.operationId;
                            const accepted = await deploy(substituted);
                            expect(accepted.statusCode, accepted.body).toBe(200);
                            await worker.settled();
                            expect(await readReceipt(wrongReceiptId)).toMatchObject({ state: 'failed',
                                acceptedHostedOperation: { outcome: { error: 'broker_operation_unavailable' } } });
                            expect(nativeDeploys).toBe(0);
                        } finally {
                            await worker.stop();
                            await db.artifact.update({ where: { id: linkArtifact.id }, data: { body: linkArtifact.body } });
                        }

                        const proof = await signDeploy();
                        const deployed = await deploy(proof);
                        expect(deployed.statusCode, deployed.body).toBe(200);
                        const deploymentId = proof.request.operationId;
                        const running = startDeploymentWorker();
                        try {
                            await running.settled();
                            const receipt = await readReceipt(deploymentId);
                            expect(receipt).toMatchObject({ state: 'succeeded', requestedByAccountId: account.id });
                            const receiptUrl = `/v1/deployments/receipts/${deploymentId}?serverId=${serverId}`;
                            const read = (url: string, token: string) => app.inject({ method: 'GET', url,
                                headers: { authorization: `Bearer ${token}` } });
                            const memberReceipt = await read(receiptUrl, memberToken);
                            expect(memberReceipt.statusCode, memberReceipt.body).toBe(200);
                            expect(memberReceipt.json()).toMatchObject({ deployment: { state: 'succeeded', contentArtifactId: receipt.contentArtifactId } });
                            const opened = await inTx(tx => readArtifactForCallerInTx(tx, {
                                actorAccountId: member.id, artifactId: receipt.contentArtifactId,
                            }));
                            if (!opened.ok) throw new Error(opened.error);
                            const body = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(opened.artifact.body));
                            if (typeof body.body !== 'string') throw new Error('Expected receipt content');
                            const content = DeploymentContentV1Schema.parse(JSON.parse(body.body));
                            expect(content.platform?.observation).toMatchObject({ state: 'succeeded', providerDeploymentId: 'dpl_exact_1' });
                            expect((await read(receiptUrl, outsiderToken)).statusCode).toBe(404);

                            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: account.id }, data: { role: 'member' } });
                            rollbackSourceReady = true;
                            const rollback = await signEffect({ ...effect, operation: 'vercel.rollback', operationId: randomUUID(),
                                priorDeploymentId: deploymentId, expectedTargetLinkRevision: (await readLink()).revision });
                            const rolled = await post(`${path}/rollback`, { ...intent, deploymentId, brokerEffect: rollback });
                            expect(rolled.statusCode, rolled.body).toBe(200);
                            await running.settled();
                            // The provider removed the manager while the admitted worker was running.
                            const rollbackReceipt = await readReceipt(rollback.request.operationId);
                            expect(rollbackReceipt).toMatchObject({ state: 'succeeded' });
                            expect((await deploy(await signDeploy())).statusCode).toBe(404);
                            expect((await read(receiptUrl, outsiderToken)).statusCode).toBe(404);
                        } finally { await running.stop(); }

                        // Queue an effect as the current manager, using the original signed requester after rejoining.
                        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'admin' } });
                        const extra = await signEffect({ ...effect, operation: 'vercel.deploy', operationId: randomUUID(),
                            expectedTargetLinkRevision: (await readLink()).revision, commitSha: sha });
                        const queued = await deploy(extra);
                        expect(queued.statusCode, queued.body).toBe(200);
                        const extraId = extra.request.operationId;
                        const execution = await inTx(tx => claimHostedDeploymentInTx(tx, { environmentId, deploymentId: extraId }));
                        if (!execution) throw new Error('Expected admitted deployment');
                        const [extraReceipt, otherReceipt] = await Promise.all([readReceipt(extraId), readReceipt(wrongReceiptId)]);
                        const reference = ({ contentArtifactId, contentHeaderVersion, contentBodyVersion }: typeof extraReceipt) =>
                            ({ contentArtifactId, contentHeaderVersion, contentBodyVersion });
                        await db.deployment.update({ where: { id: extraId }, data: reference(otherReceipt) });
                        await expect(inTx(tx => settleHostedDeploymentInTx(tx, execution, { error: 'fixture_failure' }, 'failed')))
                            .rejects.toThrow('Hosted deployment receipt transition refused');
                        expect(await readReceipt(extraId)).toMatchObject({ state: 'running' });
                        expect(await readReceipt(wrongReceiptId)).toMatchObject(reference(otherReceipt));
                        await db.deployment.update({ where: { id: extraId }, data: reference(extraReceipt) });
                        await inTx(tx => settleHostedDeploymentInTx(tx, execution, { error: 'fixture_failure' }, 'failed'));
                        expect(await readReceipt(extraId)).toMatchObject({ state: 'failed' });

                        const disposition = { serverId, environmentId, targetLinkId, requestKey: randomUUID(), expectedRevision: (await readEnvironment()).revision,
                            expectedTargetLinkRevision: (await readLink()).revision };
                        const unlinkPath = `${path}/targets/${targetLinkId}/unlink`;
                        const removal = await post(unlinkPath, disposition, memberToken);
                        expect(removal.statusCode, removal.body).toBe(403);
                        const detached = await post(`${path}/teardown`, { ...disposition, detachKeepRunning: true, reason: 'manual' }, memberToken);
                        expect(detached.statusCode, detached.body).toBe(200);
                        expect(detached.json()).toMatchObject({ detached: true });
                        expect(servingDeploymentId).toBe('dpl_exact_1');
                        expect(nativeDeploys).toBe(1);
                        expect(nativeRollbacks).toBe(1);
                        expect(await db.machine.count()).toBe(0);
                        return;
                    }
                    const inspectionId = randomUUID();
                    const signed = await sign({ ...scope, operation: 'vercel.inspect', operationId: inspectionId });
                    expect((await post(checkPath, { brokerCredential: binding, fieldPath: 'projectId' })).json())
                        .toMatchObject({ errorCode: 'broker_operation_unavailable' });
                    const agentRefusal = await post(checkPath, { brokerInspection: signed }, agent, 'account_automation');
                    const foreignRefusal = await post(checkPath, { brokerInspection: signed }, other);
                    expect(agentRefusal.statusCode, `Agent refusal: ${agentRefusal.body}`).toBe(403);
                    expect(agentRefusal.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
                    expect(foreignRefusal.statusCode, `Foreign Account refusal: ${foreignRefusal.body}`).toBe(403);
                    expect(foreignRefusal.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
                    expect((await post(checkPath, { serverId, projectSourceId: source.source.id, controllerMachineId: null,
                        hostedCredential: { resourceId: binding.resourceId, resourceRevision: binding.resourceRevision },
                        target: { pluginId, localId: 'runtime' }, fields: {} })).json())
                        .toMatchObject({ errorCode: 'broker_operation_unavailable' });
                    expect(transport).toHaveBeenCalledTimes(1);
                    expect((await post(checkPath, { brokerInspection: { ...signed, request: { ...signed.request, providerProjectId: 'other' } } })).json())
                        .toMatchObject({ errorCode: 'broker_operation_unavailable' });
                    expect(provider).not.toHaveBeenCalled();
                    dropWorkerResponse = true;
                    const lost = await post(checkPath, { brokerInspection: signed });
                    dropWorkerResponse = false;
                    expect(workerStatus).toBe(200);
                    expect(lost.json()).toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
                    expect(provider).toHaveBeenCalledTimes(2);
                    const inspectionWrites = await storage.database.query(
                        'SELECT operation_id FROM broker_operation WHERE operation_id = $1', [inspectionId],
                    );
                    expect(inspectionWrites.rows).toEqual([]);
                    const ready = await post(checkPath, { brokerInspection: signed });
                    expect(ready.statusCode, `Home: ${ready.body}; worker: ${workerStatus}; provider calls: ${provider.mock.calls.length}`).toBe(200);
                    const inspection = DeploymentTargetCheckResultV1Schema.parse(ready.json());
                    if (inspection.kind !== 'ready') throw new Error(ready.body);
                    expect((await post(checkPath, { brokerInspection: signed })).json()).toEqual(ready.json());
                    expect(provider).toHaveBeenCalledTimes(6);
                    responseLost = true;
                    const ambiguous = { brokerInspection: await sign({ ...scope, operation: 'vercel.inspect', operationId: randomUUID() }) };
                    const response = await post(checkPath, ambiguous);
                    expect(response.statusCode, response.body).toBe(409);
                    expect(response.json()).toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
                    expect((await post(checkPath, ambiguous)).json()).toEqual(response.json());
                    expect(provider).toHaveBeenCalledTimes(8);
                    responseLost = false;

                    const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: inspection.provider });
                    expect(linked.statusCode, linked.body).toBe(200);
                    const { targetLinkId, targetLinkRevision } = linked.json<{ targetLinkId: string; targetLinkRevision: number }>();
                    const effect = { ...scope, environmentId: env.environmentId, targetLinkId, expectedTargetLinkRevision: targetLinkRevision };
                    const currentTargetLinkRevision = async () => (await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } })).revision;
                    const intent = { serverId, environmentId: env.environmentId, targetLinkId,
                        hostedCredential: { resourceId: binding.resourceId, resourceRevision: binding.resourceRevision } };
                    const deployProof = await signEffect({ ...effect, operation: 'vercel.deploy', operationId: randomUUID(), commitSha: sha });
                    const deploy = { ...intent, commitSha: sha, brokerEffect: deployProof };
                    if (outcome === 'Stop') {
                        const worker = startDeploymentWorker();
                        try {
                            for (const [providerDeploymentId, expectedState] of [
                                ['dpl_exact_1', 'cancelled'],
                                ['dpl_exact_2', 'outcome_unknown'],
                            ] as const) {
                                const proof = await signEffect({ ...deployProof.request, operationId: randomUUID(),
                                    expectedTargetLinkRevision: await currentTargetLinkRevision() });
                                const deploymentId = proof.request.operationId;
                                const accepted = await post(`${path}/deploy`, { ...deploy, brokerEffect: proof });
                                expect(accepted.statusCode, accepted.body).toBe(200);
                                await worker.settled();
                                const readReceipt = () => db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
                                const pending = await readReceipt();
                                expect(pending).toMatchObject({
                                    state: 'running', settledAt: null, acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId } },
                                });

                                const providerCalls = provider.mock.calls.length;
                                const observed = await broker.app.inject({
                                    method: 'POST', url: DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1,
                                    headers: { authorization: `Bearer ${submissionToken}` },
                                    payload: { effect: proof.request, providerDeploymentId },
                                });
                                expect(observed.statusCode, observed.body).toBe(200);
                                expect(PrivateBrokerEffectResultV1Schema.parse(observed.json()))
                                    .toMatchObject({ ok: true, result: { state: 'running', providerDeploymentId } });
                                expect(provider.mock.calls.slice(providerCalls).map(([url, init]) => [init?.method, new URL(String(url)).pathname]))
                                    .toEqual([['GET', `/v13/deployments/${providerDeploymentId}`]]);

                                const stopped = await post(`${path}/deployments/${deploymentId}/transitions`, {
                                    kind: 'cancel', serverId, environmentId: env.environmentId, deploymentId,
                                    expectedReceiptRevision: pending.revision,
                                });
                                expect(stopped.statusCode, stopped.body).toBe(200);
                                expect(stopped.json()).toMatchObject({ ok: true, deploymentId });
                                await worker.settled();
                                const lifecycleCalls = provider.mock.calls.slice(providerCalls + 1)
                                    .map(([url, init]) => [init?.method, new URL(String(url)).pathname]);
                                expect(lifecycleCalls, `Broker HTTP status after Stop: ${workerStatus}`).toEqual([
                                    ['PATCH', `/v12/deployments/${providerDeploymentId}/cancel`],
                                    ...(expectedState === 'cancelled' ? [['GET', `/v13/deployments/${providerDeploymentId}`]] : []),
                                ]);
                                await expect(readReceipt()).resolves.toMatchObject({
                                    state: expectedState, settledAt: expectedState === 'cancelled' ? expect.any(Date) : null,
                                    acceptedHostedOperation: { outcome: { result: { state: expectedState, providerDeploymentId } } },
                                });
                            }
                        } finally { await worker.stop(); }
                        return;
                    }
                    const privateSubmit = async (proof: typeof deployProof) => (await broker.app.inject({ method: 'POST',
                        url: DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, headers: { authorization: `Bearer ${submissionToken}` }, payload: proof }));
                    expect((await privateSubmit({ ...deployProof, request: { ...deployProof.request, providerProjectId: 'prj_substituted' } })).json())
                        .toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    expect((await post(`${path}/deploy`, { ...deploy, commitSha: 'b'.repeat(40) })).json())
                        .toMatchObject({ ok: false, error: 'deployment_conflict' });
                    expect((await post(`${path}/deploy`, deploy, agent, 'account_automation')).json())
                        .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    const foreignDeploy = await post(`${path}/deploy`, deploy, other);
                    expect(foreignDeploy.statusCode, foreignDeploy.body).toBe(404);
                    expect(foreignDeploy.json()).toEqual({ ok: false, error: 'deployment_unavailable' });
                    expect(nativeDeploys).toBe(0);
                    const first = await post(`${path}/deploy`, deploy);
                    expect(first.statusCode, first.body).toBe(200);
                    const firstId = deployProof.request.operationId;
                    expect(first.json()).toMatchObject({ deploymentId: firstId });
                    let worker = startDeploymentWorker();
                    try {
                        await worker.settled();
                        const firstReceipt = await db.deployment.findUniqueOrThrow({ where: { id: firstId } });
                        expect(firstReceipt).toMatchObject({ state: 'succeeded', requestedByAccountId: account.id,
                            actionOperationId: firstId, acceptedControllerMachineId: null });
                        if (!firstReceipt.contentArtifactId) throw new Error('Expected the Home receipt Artifact');
                        const opened = await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: account.id,
                            artifactId: firstReceipt.contentArtifactId! }));
                        if (!opened.ok) throw new Error(opened.error);
                        const body = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(opened.artifact.body));
                        if (typeof body.body !== 'string') throw new Error('Expected receipt content');
                        const content = DeploymentContentV1Schema.parse(JSON.parse(body.body));
                        expect(content.platform?.observation).toMatchObject({ state: 'succeeded', providerDeploymentId: 'dpl_exact_1' });
                        expect(projectDeploymentReceiptUrlFactsV1(content).urls).toEqual(['https://backend.vercel.app']);
                        expect((await post(`${path}/deploy`, deploy)).json()).toMatchObject({ deploymentId: firstId, state: 'succeeded' });
                        expect((await privateSubmit(deployProof)).json()).toMatchObject({ ok: true,
                            result: { providerDeploymentId: 'dpl_exact_1' } });
                        expect(nativeDeploys).toBe(1);

                        const secondProof = await signEffect({ ...deployProof.request, operationId: randomUUID(),
                            expectedTargetLinkRevision: await currentTargetLinkRevision() });
                        const second = await post(`${path}/deploy`, { ...deploy, brokerEffect: secondProof });
                        expect(second.statusCode, second.body).toBe(200);
                        await worker.settled();
                        const secondId = secondProof.request.operationId;
                        const readReceipt = (id: string) => db.deployment.findUniqueOrThrow({ where: { id } });
                        const pending = await readReceipt(secondId);
                        expect(pending).toMatchObject({ state: 'running', settledAt: null, acceptedControllerMachineId: null,
                            acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: 'dpl_exact_2' } } });
                        expect(await db.machine.count()).toBe(0);
                        expect(await db.session.count({ where: { accountId: account.id } })).toBe(0);
                        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                            .toMatchObject({ activeDeploymentId: firstId });

                        // Restart the actual Home worker with the acknowledged row still on disk.
                        await worker.stop();
                        const wrongDeployment = await broker.app.inject({
                            method: 'POST', url: '/v1/private/deployments/observe',
                            headers: { authorization: `Bearer ${submissionToken}` },
                            payload: { effect: secondProof.request, providerDeploymentId: 'dpl_wrong' },
                        });
                        expect(wrongDeployment.statusCode).toBe(403);
                        expect(statusReads).toEqual([]);
                        nativeStatus.set('dpl_exact_2', 'READY');
                        worker = startDeploymentWorker();
                        await vi.waitFor(async () => {
                            expect(rateLimitResetAtMs).toBeDefined();
                            expect(await readReceipt(secondId)).toMatchObject({ state: 'running', revision: pending.revision,
                                acceptedHostedOperation: { pendingAtProvider: { nextObservationAtMs: rateLimitResetAtMs } } });
                        }, { timeout: 2500 });
                        expect(statusReads).toEqual(['dpl_exact_2']);
                        await worker.stop();
                        worker = startDeploymentWorker();
                        const peer = startDeploymentWorker();
                        try {
                            await vi.waitFor(async () => expect(await readReceipt(secondId)).toMatchObject({
                                state: 'succeeded', requestedByAccountId: account.id, revision: pending.revision + 1,
                            }), { timeout: 5000 });
                            await Promise.all([worker.settled(), peer.settled()]);
                        } finally {
                            await peer.stop();
                        }
                        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                            .toMatchObject({ activeDeploymentId: secondId, revision: secondProof.request.expectedTargetLinkRevision + 1 });
                        expect(statusReads).toEqual(['dpl_exact_2', 'dpl_exact_2']);
                        expect(resumedStatusReadAtMs).toBeGreaterThanOrEqual(rateLimitResetAtMs!);
                        expect((await privateSubmit(secondProof)).json()).toMatchObject({ ok: true,
                            result: { state: 'queued', providerDeploymentId: 'dpl_exact_2' } });
                        expect(nativeDeploys).toBe(2);

                        const signRollback = async () => await signEffect({ ...effect, operation: 'vercel.rollback', operationId: randomUUID(),
                            priorDeploymentId: secondId, expectedTargetLinkRevision: await currentTargetLinkRevision() });
                        const refusedProof = await signRollback();
                        const rollback = { ...intent, deploymentId: secondId, brokerEffect: refusedProof };
                        expect((await post(`${path}/rollback`, { ...rollback, deploymentId: firstId })).json())
                            .toMatchObject({ ok: false, error: 'deployment_conflict' });
                        const refused = await post(`${path}/rollback`, rollback);
                        expect(refused.statusCode, refused.body).toBe(200);
                        await worker.settled();
                        expect(nativeRollbacks).toBe(1);
                        const nativeRefusal = (await privateSubmit(refusedProof)).json();
                        expect(nativeRefusal).toMatchObject({ ok: false, errorCode: 'deployment_conflict', failureCause: { httpStatus: 409 } });
                        expect(nativeRollbacks).toBe(1);

                        rollbackSourceReady = true;
                        const rollbackProof = await signRollback();
                        const rolled = await post(`${path}/rollback`, { ...rollback, brokerEffect: rollbackProof });
                        expect(rolled.statusCode, rolled.body).toBe(200);
                        await worker.settled();
                        await expect(db.deployment.findUniqueOrThrow({ where: { id: rollbackProof.request.operationId } }))
                            .resolves.toMatchObject({ state: 'succeeded' });
                        expect((await privateSubmit(rollbackProof)).json()).toMatchObject({ ok: true,
                            result: { state: 'succeeded', providerDeploymentId: 'dpl_exact_2' } });
                        expect(nativeRollbacks).toBe(2);

                        const failedProof = await signEffect({ ...deployProof.request, operationId: randomUUID(),
                            expectedTargetLinkRevision: await currentTargetLinkRevision() });
                        nativeStatus.set('dpl_exact_3', 'ERROR');
                        const failed = await post(`${path}/deploy`, { ...deploy, brokerEffect: failedProof });
                        expect(failed.statusCode, failed.body).toBe(200);
                        await vi.waitFor(async () => expect(await readReceipt(failedProof.request.operationId))
                            .toMatchObject({ state: 'failed' }), { timeout: 5000 });
                        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                            .toMatchObject({ activeDeploymentId: rollbackProof.request.operationId });
                        expect(statusReads).toEqual(['dpl_exact_2', 'dpl_exact_2', 'dpl_exact_3']);

                        mutationResponseLost = true;
                        const lostProof = await signEffect({ ...deployProof.request, operationId: randomUUID(),
                            expectedTargetLinkRevision: await currentTargetLinkRevision() });
                        const lostDeploy = { ...deploy, brokerEffect: lostProof };
                        const accepted = await post(`${path}/deploy`, lostDeploy);
                        expect(accepted.statusCode, accepted.body).toBe(200);
                        await worker.settled();
                        const lostReceipt = await db.deployment.findUniqueOrThrow({ where: { id: lostProof.request.operationId } });
                        expect(lostReceipt).toMatchObject({ state: 'outcome_unknown' });
                        if (!lostReceipt.contentArtifactId) throw new Error('Expected the uncertain Home receipt Artifact');
                        const lostArtifact = await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: account.id,
                            artifactId: lostReceipt.contentArtifactId! }));
                        if (!lostArtifact.ok) throw new Error(lostArtifact.error);
                        const lostBody = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(lostArtifact.artifact.body));
                        if (typeof lostBody.body !== 'string') throw new Error('Expected uncertain receipt content');
                        expect(DeploymentContentV1Schema.parse(JSON.parse(lostBody.body))).toMatchObject({
                            failure: { code: 'broker_operation_outcome_uncertain', failureCause: { phase: 'plugin.http.execute' } },
                        });
                        expect((await post(`${path}/deploy`, lostDeploy)).json())
                            .toMatchObject({ deploymentId: lostProof.request.operationId, state: 'outcome_unknown' });
                        expect((await privateSubmit(lostProof)).json()).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                        expect(nativeDeploys).toBe(4);
                        expect(statusReads).toEqual(['dpl_exact_2', 'dpl_exact_2', 'dpl_exact_3']);

                        mutationResponseLost = false;
                        const retriedProof = await signEffect({ ...deployProof.request, operationId: randomUUID(),
                            expectedTargetLinkRevision: await currentTargetLinkRevision() });
                        nativeStatus.set('dpl_exact_5', 'READY');
                        failNextCustodyRead = true;
                        interruptNextProviderBody = true;
                        const retried = await post(`${path}/deploy`, { ...deploy, brokerEffect: retriedProof });
                        expect(retried.statusCode, retried.body).toBe(200);
                        // Three scheduled observations cross the Broker database and
                        // provider boundaries. Keep their results visible in a failed assertion.
                        await vi.waitFor(async () => {
                            const receipt = await readReceipt(retriedProof.request.operationId);
                            expect({ state: receipt.state, failedObserveResponses, statusReads, nativeDeploys }).toEqual({
                                state: 'succeeded', failedObserveResponses: [503, 503],
                                statusReads: ['dpl_exact_2', 'dpl_exact_2', 'dpl_exact_3', 'dpl_exact_5', 'dpl_exact_5'], nativeDeploys: 5,
                            });
                        }, { timeout: 15000 });
                        failNextCustodyRead = false;
                        interruptNextProviderBody = false;
                        await worker.stop();

                        const neighbor = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: inspection.provider });
                        expect(neighbor.linked.statusCode, neighbor.linked.body).toBe(200);
                        const { targetLinkId: neighborTargetId, targetLinkRevision: neighborTargetRevision } =
                            neighbor.linked.json<{ targetLinkId: string; targetLinkRevision: number }>();
                        const [staleId, neighborId] = [randomUUID(), randomUUID()].sort();
                        const staleProof = await signEffect({ ...deployProof.request, operationId: staleId,
                            expectedTargetLinkRevision: await currentTargetLinkRevision() });
                        const neighborProof = await signEffect({ ...deployProof.request, operationId: neighborId,
                            environmentId: neighbor.env.environmentId, targetLinkId: neighborTargetId,
                            expectedTargetLinkRevision: neighborTargetRevision });
                        const stale = await post(`${path}/deploy`, { ...deploy, brokerEffect: staleProof });
                        const neighboring = await post(`${neighbor.path}/deploy`, { ...deploy,
                            environmentId: neighbor.env.environmentId, targetLinkId: neighborTargetId, brokerEffect: neighborProof });
                        expect(stale.statusCode, stale.body).toBe(200);
                        expect(neighboring.statusCode, neighboring.body).toBe(200);
                        // The single-socket PGlite broker fixture serializes DB connections and asserts sequential provider IDs dpl_exact_6/7.
                        worker = startDeploymentWorker({ concurrency: 1 });
                        await worker.settled();
                        await worker.stop();
                        expect(await readReceipt(staleId)).toMatchObject({
                            state: 'running', acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: 'dpl_exact_6' } } });
                        expect(await readReceipt(neighborId)).toMatchObject({
                            state: 'running', acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: 'dpl_exact_7' } } });
                        const currentEnvironment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: env.environmentId } });
                        const currentLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                        const contentReference = ({ contentArtifactId, contentHeaderVersion, contentBodyVersion }: typeof currentLink) =>
                            ({ contentArtifactId, contentHeaderVersion, contentBodyVersion });
                        const saved = await post(`${path}/bindings`, {
                            serverId, environmentId: currentEnvironment.id, expectedRevision: currentEnvironment.revision,
                            contentArtifactId: currentEnvironment.contentArtifactId,
                            contentHeaderVersion: currentEnvironment.contentHeaderVersion,
                            contentBodyVersion: currentEnvironment.contentBodyVersion,
                            referencedSavedSecretRevisions: [], grants: [],
                            targetLinkContent: { targetLinkId, expectedTargetLinkRevision: currentLink.revision, ...contentReference(currentLink) },
                        });
                        expect(saved.statusCode, saved.body).toBe(200);
                        expect(await currentTargetLinkRevision()).toBe(currentLink.revision + 1);
                        nativeStatus.set('dpl_exact_6', 'READY');
                        nativeStatus.set('dpl_exact_7', 'READY');
                        // Reuse the single-socket PGlite broker fixture's serialized concurrency bound for concurrent observations.
                        worker = startDeploymentWorker({ concurrency: 1 });
                        // One worker settles both receipts, in either order.
                        await vi.waitFor(async () => {
                            expect(await readReceipt(neighborId)).toMatchObject({ state: 'succeeded' });
                            expect(await readReceipt(staleId)).toMatchObject({ state: 'running_unverified' });
                        }, { timeout: 15_000 });
                        const live = await readReceipt(staleId);
                        expect(live).toMatchObject({ state: 'running_unverified', settledAt: expect.any(Date),
                            acceptedHostedOperation: { outcome: { result: { state: 'succeeded', providerDeploymentId: 'dpl_exact_6' } } } });
                        if (!live.contentArtifactId) throw new Error('Expected the live Home receipt Artifact');
                        const liveArtifact = await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: account.id,
                            artifactId: live.contentArtifactId! }));
                        if (!liveArtifact.ok) throw new Error(liveArtifact.error);
                        const liveBody = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(liveArtifact.artifact.body));
                        if (typeof liveBody.body !== 'string') throw new Error('Expected live receipt content');
                        const liveContent = DeploymentContentV1Schema.parse(JSON.parse(liveBody.body));
                        expect(liveContent.platform?.observation).toMatchObject({
                            state: 'running_unverified', providerDeploymentId: 'dpl_exact_6',
                        });
                        expect(projectDeploymentReceiptUrlFactsV1(liveContent).urls).toEqual(['https://backend.vercel.app']);
                        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } }))
                            .toMatchObject({ activeDeploymentId: currentLink.activeDeploymentId, revision: currentLink.revision + 1 });

                        const withdrawnProof = await signEffect({ ...deployProof.request, operationId: randomUUID(),
                            expectedTargetLinkRevision: await currentTargetLinkRevision() });
                        const waiting = await post(`${path}/deploy`, { ...deploy, brokerEffect: withdrawnProof });
                        expect(waiting.statusCode, waiting.body).toBe(200);
                        await worker.settled();
                        expect(await readReceipt(withdrawnProof.request.operationId)).toMatchObject({
                            state: 'running', acceptedHostedOperation: { pendingAtProvider: { providerDeploymentId: 'dpl_exact_8' } },
                        });
                    } finally { await worker.stop(); }

                    const rotatedBinding = { ...binding, resourceRevision: 2 };
                    const rotatedEnvelope = await sealPrivateBrokerCredentialV1(key, rotatedBinding, 'replacement-provider-token', randomBytes);
                    const rotation = await sign({ ...scope, ...rotatedBinding, operation: 'rotate', envelope: rotatedEnvelope });
                    dropWorkerResponse = true;
                    const lostRotation = await post(DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, rotation);
                    dropWorkerResponse = false;
                    expect(workerStatus).toBe(200);
                    const replayedRotation = await post(DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, rotation);
                    expect.soft(replayedRotation.json(), replayedRotation.body).toEqual({ ok: true, resourceRevision: 2 });
                    expect.soft(lostRotation.json()).toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
                    const competingEnvelope = await sealPrivateBrokerCredentialV1(key, rotatedBinding, 'different-provider-token', randomBytes);
                    const competingRotation = await sign({ ...scope, ...rotatedBinding, operation: 'rotate', envelope: competingEnvelope });
                    expect((await post(DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, competingRotation)).json())
                        .toMatchObject({ errorCode: 'broker_operation_unavailable' });
                    const renamed = await inTx(tx => updateProjectSourceInTx(tx, account.id, {
                        serverId, sourceId: target.projectSourceId, expectedRevision: target.sourceRevision, patch: { name: 'Renamed project' },
                    }));
                    expect(renamed).toMatchObject({ ok: true, source: { revision: target.sourceRevision + 1, name: 'Renamed project' } });
                    const withdrawal = await sign({ ...scope, operation: 'withdraw', resourceRevision: 3 });
                    expect((await post(DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, withdrawal, other)).statusCode).toBe(403);
                    expect((await post(DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, withdrawal)).json())
                        .toEqual({ ok: true, resourceRevision: 3 });
                    const readsBeforeRetirement = statusReads.slice();
                    if (outcome === 'Project deletion') {
                        expect(await inTx(tx => deleteProjectSourceInTx(tx, account.id, {
                            serverId, sourceId: source.source.id, expectedRevision: target.sourceRevision + 1,
                        }))).toMatchObject({ ok: true });
                    }
                    const resumed = startDeploymentWorker();
                    try {
                        await vi.waitFor(async () => expect(await db.deployment.findFirst({
                            where: { environmentId: env.environmentId, state: outcome === 'withdrawal' ? 'outcome_unknown' : 'failed' },
                            orderBy: { requestedAt: 'desc' },
                        })).toMatchObject({
                            acceptedHostedOperation: { outcome: {
                                error: outcome === 'withdrawal' ? 'broker_credential_withdrawn' : 'source_unavailable',
                            } },
                        }), { timeout: 5000 });
                        await resumed.settled();
                        expect(statusReads).toEqual(readsBeforeRetirement);
                        expect(nativeDeploys).toBe(8);
                    } finally {
                        await resumed.stop();
                    }
                    const idle = startDeploymentWorker();
                    try {
                        await idle.settled();
                        expect(statusReads).toEqual(readsBeforeRetirement);
                    } finally { await idle.stop(); }

                    expect(await db.savedSecretResource.findUnique({ where: { id: binding.resourceId } })).toBeNull();
                } finally { await broker.close(); }
            } finally { await storage.close(); }
        }, 'e2ee');
    });

    it('audits the consented credential before reading hosted Vercel Environment options', async () => {
        await withHostedDeploymentFixture(async ({ account, source, post }) => {
            const saved = await post('/v1/account/saved-secrets/resources', {
                resourceId: randomUUID(), displayName: 'Vercel', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Vercel', kind: 'token', value: 'audit-provider-fixture-token',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            const { resourceId, revision: resourceRevision } = saved.json<{ resourceId: string; revision: number }>();
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
                const request = new URL(String(url));
                expect(request.origin).toBe('https://api.vercel.com');
                expect(request.pathname).toBe('/v9/projects/prj_exact/custom-environments');
                const audit = await db.homeAdministrationEvent.findFirst({
                    where: { actorAccountId: account.id, action: 'hosted_worker.secret_used' },
                });
                expect(audit?.summary).toMatchObject({ resourceId, service: 'always_on', purpose: 'api_deploy' });
                // Vercel's custom environments endpoint returns this list.
                return Response.json({ environments: [] });
            }));
            const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
                serverId, projectSourceId: source.source.id, controllerMachineId: null,
                target: { pluginId, localId: 'runtime' }, hostedCredential: { resourceId, resourceRevision },
                fieldPath: 'providerEnvironment', fields: { providerAccountId: 'team_exact', projectId: 'prj_exact' },
            });
            expect(checked.statusCode, checked.body).toBe(200);
            expect(checked.json()).toMatchObject({
                options: [{ value: { kind: 'native', selection: { kind: 'production' } } },
                    { value: { kind: 'native', selection: { kind: 'preview' } } }],
            });
        });
    });

    it.each([
        { url: 'https://own.example.test', configured: true },
        { url: 'https://api.happier.dev', configured: false },
        { url: 'https://api-alpha.happier.dev', configured: false },
    ])('settles a hosted deployment request on $url', async ({ url, configured }) => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', configured ? 'https://private-broker.invalid' : undefined);
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', configured ? 'broker' : undefined);
        await withHostedDeploymentFixture(async ({ source, credential, provider, post, prepare }) => {
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v9/projects/prj_exact') return Response.json({ id: 'prj_exact', accountId: 'team_exact', name: 'backend',
                    link: { type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' } });
                if (path.startsWith('/v1/integrations')) return Response.json({ repos: [{ id: 123, provider: 'github',
                    namespace: 'example', slug: 'backend' }] });
                return provider(url, init);
            }));
            const request = { serverId, projectSourceId: source.source.id, controllerMachineId: null,
                target: { pluginId, localId: 'runtime' }, hostedCredential: credential, fields: {
                    providerAccountId: 'team_exact', projectId: 'prj_exact', providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                } };
            const checked = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, request);
            expect(checked.statusCode, checked.body).toBe(200);
            const inspection = DeploymentTargetCheckResultV1Schema.parse(checked.json());
            if (inspection.kind !== 'ready') throw new Error(checked.body);
            const { path, input } = await prepare();
            const again = await post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, { ...request, environmentId: input.environmentId });
            expect(again.statusCode, again.body).toBe(200);
            expect(again.json()).toMatchObject({ kind: 'alreadyLinked', association: { targetLinkId: input.targetLinkId } });
            vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', url);
            const submitted = await post(`${path}/deploy`, input);
            expect(submitted.statusCode, submitted.body).toBe(503);
            expect(submitted.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            expect(await db.deployment.count({ where: { environmentId: input.environmentId } })).toBe(0);
            expect(provider).not.toHaveBeenCalled();
            expect(await db.machine.count()).toBe(0);
        });
    });

    it.each(['https://home.example.test', 'https://api.happier.dev', 'https://api-alpha.happier.dev'])(
        'admits a deployment link to a retained Home key according to custody at %s', async url => {
            await withHostedDeploymentFixture(async ({ account, credential, linkTarget }) => {
                vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', url);
                const { env, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: {
                    sourceMethod: 'gitIntegration',
                    credentialPrincipal: { kind: 'account', accountId: account.id,
                        purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                        target: { kind: 'hosted', hostedCredential: credential } },
                    providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
                    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                    repositoryAccess: { status: 'ready', repository: gitRepository },
                    preparedNative: { projectName: 'fixture', gitSource: { type: 'github', repoId: '123' } },
                } });
                if (url === 'https://home.example.test') {
                    expect(linked.statusCode, linked.body).toBe(200);
                } else {
                    expect(linked.statusCode, linked.body).toBe(503);
                    expect(linked.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    expect(await db.deploymentTargetLink.count({ where: { environmentId: env.environmentId } })).toBe(0);
                }
            });
        });

    it('requires installed proof for a broker-backed deploy and rollback even when Home owns the target link', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.invalid');
        await withHostedDeploymentFixture(async ({ account, linkTarget, post }) => {
            const hostedCredential = { resourceId: 'broker:vercel', resourceRevision: 1 };
            const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: {
                sourceMethod: 'gitIntegration',
                credentialPrincipal: { kind: 'account', accountId: account.id,
                    purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                    target: { kind: 'hosted', hostedCredential } },
                providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                repositoryAccess: { status: 'ready', repository: { ...gitRepository, kind: 'github' } },
                preparedNative: { projectName: 'fixture', gitSource: { type: 'github', repoId: '123' } },
            } });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const intent = { serverId, environmentId: env.environmentId, targetLinkId, hostedCredential };
            const deploy = await post(`${path}/deploy`, { ...intent, commitSha: sha });
            expect(deploy.json(), deploy.body).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            const rollback = await post(`${path}/rollback`, { ...intent, deploymentId: randomUUID() });
            expect(rollback.json(), rollback.body).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(0);
        });
    });

    it.each([
        ['provider', 'provider_outcome_unknown'],
        ['signed broker', 'broker_operation_outcome_uncertain'],
    ] as const)('preserves the recovery cause for a stale %s receipt', async (kind, error) => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', undefined);
        await withHostedDeploymentFixture(async ({ account, credential, linkTarget, post, provider, targetContent }) => {
            vi.stubGlobal('fetch', provider);
            const { env, path, linked } = await linkTarget({ pluginId, sourceMethod: 'gitIntegration', prepared: {
                ...targetContent, sourceMethod: 'gitIntegration', credentialPrincipal: {
                    ...targetContent.credentialPrincipal, target: { kind: 'hosted', hostedCredential: credential },
                },
            } });
            expect(linked.statusCode, linked.body).toBe(200);
            const { targetLinkId } = linked.json<{ targetLinkId: string }>();
            const submitted = await post(`${path}/deploy`, {
                serverId, environmentId: env.environmentId, targetLinkId, hostedCredential: credential,
                commitSha: sha, requestKey: randomUUID(),
            });
            expect(submitted.statusCode, submitted.body).toBe(200);
            const { deploymentId } = submitted.json<{ deploymentId: string }>();
            const claimed = await inTx(tx => claimHostedDeploymentInTx(tx, { environmentId: env.environmentId, deploymentId }));
            if (!claimed) throw new Error('Expected to claim the hosted receipt');
            const receipt = claimed.receipt;
            const staleRunningAfterMs = 10_000;
            const startedAt = new Date(Date.now() - staleRunningAfterMs - 1_000);
            const where = { id: deploymentId };
            if (kind === 'signed broker') {
                const input = projectNativeJsonValueForTransport({ ...receipt.operation, target: `${pluginId}/vercel` });
                const request: BrokerPressV1 = {
                    v: 1, homeId: serverId, brokerId: 'private-broker', operationId: claimed.actionOperationId,
                    actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, requester: { accountId: claimed.requesterAccountId, sessionId: null },
                    entries: [{ entryDigest: encodeBase64(randomBytes(32), 'base64url') }],
                    inputDigest: computeActionInputApprovalDigestV1(DEPLOYMENT_DEPLOY_ACTION_ID_V1, input),
                    issuedAt: startedAt.getTime(), expiresAt: startedAt.getTime() + staleRunningAfterMs,
                };
                const signature = encodeBase64(
                    await signAccountMlDsa65(createBrokerPressSigningInputV1(request), randomBytes(32), randomBytes), 'base64url',
                );
                const brokerJob = BrokerJobV1Schema.parse({ input, press: { request, signature } });
                // Recovery starts from a retained receipt, after signing, admission, and the worker claim.
                await db.deployment.update({ where, data: { startedAt, acceptedHostedOperation: { ...receipt, brokerJob } } });
            } else {
                await db.deployment.update({ where, data: { startedAt } });
            }
            const worker = startDeploymentWorker({ staleRunningAfterMs });
            try {
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where })).resolves.toMatchObject({
                    state: 'outcome_unknown', acceptedHostedOperation: { outcome: { error } },
                });
                expect(provider.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
                if (kind === 'signed broker') {
                    const row = await db.deployment.findUniqueOrThrow({ where });
                    const retained = readHostedDeploymentReceipt(row.acceptedHostedOperation);
                    if (!retained?.brokerJob) throw new Error('Expected the retained private Broker receipt');
                    await db.deployment.update({ where, data: {
                        acceptedHostedOperation: { ...retained, outcome: { error, providerDeploymentId: 'dpl_exact' } },
                    } });
                    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.example.test');
                    provider.mockClear();
                    const reopened = await readDeploymentReceipt(account.id, { serverId, deploymentId }, {});
                    expect(reopened).toMatchObject({ ok: true, deployment: { state: 'outcome_unknown' } });
                    expect(provider).not.toHaveBeenCalled();
                }
            } finally {
                await worker.stop();
            }
        });
    });

    it.each(['startup', 'deadline'] as const)('recovers a crashed worker receipt on %s and frees the same Environment', async (recovery) => {
        await withHostedDeploymentFixture(async ({ prepareBrokerWorker, post }) => {
            const { path, buildIntent, brokerTransport } = await prepareBrokerWorker();
            // The worker can also observe pending provider receipts left by earlier cases.
            const brokerEffects = () => brokerTransport.mock.calls.filter(([url]) =>
                new URL(String(url)).pathname === DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1);
            const input = await buildIntent();
            const submitted = await post(`${path}/deploy`, input);
            expect(submitted.statusCode, submitted.body).toBe(200);
            const deploymentId = submitted.json().deploymentId;
            expect(await inTx(tx => claimHostedDeploymentInTx(tx, { environmentId: input.environmentId, deploymentId }))).toBeTruthy();
            const staleRunningAfterMs = 10_000;
            const startedAt = new Date(Date.now() - (recovery === 'startup' ? staleRunningAfterMs + 1_000 : 0));
            await db.deployment.update({ where: { id: deploymentId }, data: { startedAt } });
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            const options = { staleRunningAfterMs };
            const worker = startDeploymentWorker(options);
            try {
                await worker.settled();
                if (recovery === 'deadline') {
                    await expect(db.deployment.findUniqueOrThrow({ where: { id: deploymentId } }))
                        .resolves.toMatchObject({ state: 'running' });
                    await vi.advanceTimersByTimeAsync(staleRunningAfterMs);
                    await worker.settled();
                }
                await expect(db.deployment.findUniqueOrThrow({ where: { id: deploymentId } }))
                    .resolves.toMatchObject({ state: 'outcome_unknown',
                        acceptedHostedOperation: { outcome: { error: 'broker_operation_outcome_uncertain' } } });
                expect(brokerEffects()).toHaveLength(0);
                vi.useRealTimers();
                const next = await post(`${path}/deploy`, await buildIntent());
                expect(next.statusCode, next.body).toBe(200);
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: next.json().deploymentId } }))
                    .resolves.toMatchObject({ state: 'succeeded' });
                expect(brokerEffects()).toHaveLength(1);
            } finally {
                await worker.stop();
            }
        });
    });

    it('aborts a hung broker submission and settles the receipt before it goes stale', async () => {
        await withHostedDeploymentFixture(async ({ prepareBrokerWorker, post }) => {
            const { path, buildIntent, brokerTransport } = await prepareBrokerWorker();
            const input = await buildIntent();
            const submitted = await post(`${path}/deploy`, input);
            expect(submitted.statusCode, submitted.body).toBe(200);
            const where = { id: submitted.json().deploymentId };
            let aborted = false;
            brokerTransport.mockImplementationOnce(async (_url, init) => {
                const signal = init?.signal;
                if (!signal) throw new Error('Expected the provider request to receive an abort signal');
                signal.throwIfAborted();
                return new Promise<Response>((_resolve, reject) => {
                    signal.addEventListener('abort', () => {
                        aborted = true;
                        reject(signal.reason);
                    }, { once: true });
                });
            });
            const staleRunningAfterMs = 2_000;
            const worker = startDeploymentWorker({ staleRunningAfterMs, executionTimeoutMs: 500 });
            try {
                await vi.waitFor(() => expect(aborted).toBe(true));
                await worker.settled();
                const receipt = await db.deployment.findUniqueOrThrow({ where });
                expect(receipt).toMatchObject({ state: 'outcome_unknown',
                    acceptedHostedOperation: { outcome: { error: 'broker_operation_outcome_uncertain' } } });
                if (!receipt.startedAt) throw new Error('Expected the timed-out receipt to have been claimed');
                expect(Date.now() - receipt.startedAt.getTime()).toBeLessThan(staleRunningAfterMs);
                expect(brokerTransport).toHaveBeenCalledTimes(1);

                const next = await post(`${path}/deploy`, await buildIntent());
                expect(next.statusCode, next.body).toBe(200);
                await worker.settled();
                await expect(db.deployment.findUniqueOrThrow({ where: { id: next.json().deploymentId } }))
                    .resolves.toMatchObject({ state: 'succeeded' });
                expect(brokerTransport).toHaveBeenCalledTimes(2);
            } finally {
                await worker.stop();
            }
        });
    });

    it('retries a transient drain failure and cancels a pending retry on shutdown', async () => {
        await withHostedDeploymentFixture(async ({ prepareBrokerWorker, post }) => {
            const { path, buildIntent, brokerTransport } = await prepareBrokerWorker();
            const input = await buildIntent();
            const submitted = await post(`${path}/deploy`, input);
            expect(submitted.statusCode, submitted.body).toBe(200);
            const where = { id: submitted.json().deploymentId };
            // Override the driver delegate at the database boundary and preserve its
            // original method, which Prisma exposes through a model proxy.
            const deployment = db.deployment;
            const findMany = deployment.findMany;
            const readQueue = vi.fn(findMany.bind(deployment)).mockRejectedValueOnce(new Error('database connection dropped'));
            Object.assign(deployment, { findMany: readQueue });
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            try {
                const worker = startDeploymentWorker();
                try {
                    await worker.settled();
                    await expect(db.deployment.findUniqueOrThrow({ where })).resolves.toMatchObject({ state: 'queued' });
                    await vi.advanceTimersByTimeAsync(5_000);
                    await worker.settled();
                    await expect(db.deployment.findUniqueOrThrow({ where })).resolves.toMatchObject({ state: 'succeeded' });
                    expect(brokerTransport).toHaveBeenCalledTimes(1);
                } finally {
                    await worker.stop();
                }

                readQueue.mockRejectedValueOnce(new Error('database connection dropped again'));
                const restarted = startDeploymentWorker();
                try {
                    await restarted.settled();
                } finally {
                    await restarted.stop();
                }
                readQueue.mockClear();
                await vi.advanceTimersByTimeAsync(60_000);
                expect(readQueue).not.toHaveBeenCalled();
            } finally {
                Object.assign(deployment, { findMany });
            }
        });
    });

    it('deploys a hosted Environment for the owner\'s running Automation and only the Environment it signed for', async () => {
        await withHostedDeploymentFixture(async ({ account, app, linkTarget, credential }) => {
            const signed = await linkTarget({ pluginId, sourceMethod: 'gitIntegration' });
            const other = await linkTarget({ pluginId, sourceMethod: 'gitIntegration' });
            const keys = installationKeyPairFixture();
            const installationId = randomUUID();
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey),
                metadata: encodePlainMachineStoredContent({ host: 'run-host', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            } });
            onTestFinished(async () => {
                await db.automationRun.deleteMany({ where: { accountId: account.id } });
                await db.machine.delete({ where: { id: machine.id } });
            });
            const runId = randomUUID();
            const requestId = randomUUID();
            const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
                    document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] },
                context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
            });
            const accountCurrentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({
                where: { id: account.id }, select: automationAccountCurrentnessSelect }));
            if (!accountCurrentness) throw new Error('Expected current Account');
            await admitWorkflowRun({ accountId: account.id, machineId: machine.id, runId, accountCurrentness, origin: { kind: 'direct' },
                acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId }, acceptedSnapshot: snapshot })) });
            await claimAutomationRun({ accountId: account.id, machineId: machine.id, leaseDurationMs: 30_000, scope: 'workflow' });
            const target = { kind: 'machine', machineId: machine.id } as const;
            const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
            const inputFor = ({ env, linked }: typeof signed) => ({ serverId, environmentId: env.environmentId,
                targetLinkId: linked.json<{ targetLinkId: string }>().targetLinkId, hostedCredential: credential, commitSha: sha, requestKey: requestId });
            const input = projectNativeJsonValueForTransport(inputFor(signed));
            const { token } = await auth.mintExternalActionExecutionAuthorization({
                accountId: account.id, serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                actionId, machineId: machine.id, target, requestId, workflowActionOrigin: { runId, requestId },
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, target, requestId, input }),
            }, { input });
            const deploy = async (destination: typeof signed) => {
                const url = `${destination.path}/deploy`;
                const body = projectNativeJsonValueForTransport(inputFor(destination));
                return await app.inject({ method: 'POST', url, payload: inputFor(destination), headers: {
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId, [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: token,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: token,
                        effectActionId: actionId, target, requestId, installationId, method: 'POST', path: url, body, privateKey: keys.secretKey }),
                } });
            };
            const elsewhere = await deploy(other);
            expect(elsewhere.statusCode, elsewhere.body).toBe(403);
            expect(await db.deployment.count({ where: { requestedByAccountId: account.id } })).toBe(0);
            const deployed = await deploy(signed);
            expect(deployed.statusCode, deployed.body).toBe(200);
            expect(await db.deployment.count({ where: { environmentId: signed.env.environmentId, requestedByAccountId: account.id } })).toBe(1);
        });
    });

    it('deploys a hosted Environment for the owner\'s agent and keeps another Account\'s agent out', async () => {
        await withHostedDeploymentFixture(async ({ account, agent, foreignAgent, post, postEnvironment, source, prepare }) => {
            const created = await postEnvironment(source.source.id, true);
            expect(created.json(), created.body).toMatchObject({ ok: true });
            const foreignCreate = await post('/v1/deployments/environments', { serverId, projectSourceId: source.source.id,
                requestKey: randomUUID(), controllerMachineId: null, name: 'Foreign', purpose: 'standard', protection: 'nonProduction',
                deployerMode: 'managers', definition: { from: 'repository', ref: 'main' } }, foreignAgent, 'account_automation');
            expect([403, 404]).toContain(foreignCreate.statusCode);
            const { path, input } = await prepare();
            const foreign = await post(`${path}/deploy`, input, foreignAgent, 'account_automation');
            expect([403, 404]).toContain(foreign.statusCode);
            expect(await db.deployment.count({ where: { environmentId: input.environmentId } })).toBe(0);
            const deployed = await post(`${path}/deploy`, input, agent, 'account_automation');
            expect(deployed.statusCode, deployed.body).toBe(200);
            expect(await db.deployment.count({ where: { environmentId: input.environmentId, requestedByAccountId: account.id } })).toBe(1);
        });
    });

    it('keeps reviewed CLI and Agent access from opening a legacy Home deployment credential on a Broker Home', async () => {
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.invalid');
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
        await withHostedDeploymentFixture(async ({
            account, stranger, foreignCredential, source, person, other, agent, foreignAgent, provider,
            app, post, environmentPayload, postEnvironment, linkTarget, prepare,
        }) => {
            const localSource = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                serverId, requestKey: randomUUID(), name: 'Local project', audience: [],
            }));
            if (!localSource.ok) throw new Error(localSource.error);
            const omittedController = await post('/v1/deployments/environments', await environmentPayload(source.source.id));
            expect(omittedController.statusCode).toBe(400);
            expect(omittedController.json()).toMatchObject({ ok: false, error: 'deployment_invalid' });
            await expect(postEnvironment(localSource.source.id).then(response => response.json()))
                .resolves.toMatchObject({ ok: false, error: 'deployment_access_denied' });
            await expect(postEnvironment(source.source.id, true).then(response => response.json())).resolves.toMatchObject({ ok: true });
            const agentLink = await linkTarget({ pluginId, sourceMethod: 'gitIntegration' }, true);
            expect(agentLink.linked.json()).toMatchObject({ ok: true });
            for (const invalidTarget of [
                { pluginId, sourceMethod: 'upload' },
                { pluginId: 'example.third-party', sourceMethod: 'gitIntegration' },
                { pluginId, sourceMethod: 'gitIntegration', machineId: 'local-builder' },
            ] as const) {
                const { env, linked } = await linkTarget(invalidTarget);
                expect(linked.json()).toMatchObject({ ok: false, error: 'unsupported_action' });
                expect(await db.deploymentTargetLink.count({ where: { environmentId: env.environmentId } })).toBe(0);
            }
            const git = await prepare();
            const environment = await app.inject({ method: 'GET', url: `${git.path}?serverId=${serverId}`,
                headers: { authorization: `Bearer ${person}` } });
            expect(environment.statusCode, environment.body).toBe(200);
            expect(environment.json()).toMatchObject({ ok: true, environment: { controllerMachineId: null } });
            await expect(post(`${git.path}/deploy`, { ...git.input, hostedCredential: foreignCredential }).then(response => response.json()))
                .resolves.toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            await expect(post(`${git.path}/deploy`, git.input, other).then(response => response.json())).resolves.toMatchObject({ ok: false });
            await expect(post(`${git.path}/deploy`, git.input, agent, 'account_automation').then(response => response.json()))
                .resolves.toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            const foreignSubmission = await post(`${git.path}/deploy`, git.input, foreignAgent, 'account_automation');
            expect([403, 404]).toContain(foreignSubmission.statusCode);
            expect(await db.deployment.count({ where: { requestedByAccountId: account.id } })).toBe(0);
            const { actionOperationId: _machineOperationId, ...intent } = git.input;
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(origin, async () => {
                const approvals = (token: string) => createCliApprovalsArtifactStore({ credentials: { token, encryption: null },
                    serverId, serverHttpBaseUrl: origin, getAccountEncryptionMode: async () => 'plain' });
                const executorFor = (accountId: string, token: string) => createActionExecutor({
                    ...createUnavailableActionTransportDeps(), ...approvals(token),
                    // The Account client binds this fixture's active Home and authenticated Account.
                    isApprovalExecutionOriginCurrent: async ({ origin }) =>
                        origin.accountId === accountId && origin.serverIdentityId === serverId,
                    ...createCliDeploymentActionDeps({
                        serverHttpBaseUrl: origin,
                        admitAccount: (home, ctx) => home === serverId && ctx.runtimeAccountId === accountId ? null
                            : { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' },
                        resolveRequestHeaders: ctx => ctx.runtimeAccountId !== accountId ? null
                            : ctx.authority === 'present_user' ? { authorization: `Bearer ${token}` }
                                : { authorization: `Bearer ${agent}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' },
                        dispatchReceipt: async () => { throw new Error('A Home receipt must never require a Machine'); },
                    }),
                });
                const reviewer = { surface: 'cli', authority: 'present_user', serverId, serverIdentityId: serverId,
                    runtimeAccountId: account.id, actionCaller: { kind: 'host' }, actionRequestId: randomUUID() } as const;
                const agentRequest = { ...reviewer, surface: 'agent', authority: 'account_automation',
                    actionRequestId: randomUUID() } as const;
                const executor = executorFor(account.id, person);
                const asked = await executor.execute(DEPLOYMENT_DEPLOY_ACTION_ID_V1, intent, agentRequest);
                expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                if (!asked.ok || !asked.result || typeof asked.result !== 'object'
                    || !('artifactId' in asked.result) || typeof asked.result.artifactId !== 'string') {
                    throw new Error('Expected the Agent deploy to require human approval');
                }
                const decision = { artifactId: asked.result.artifactId, decision: 'approve' } as const;
                const foreign = await executorFor(stranger.id, other).execute('approval.request.decide', decision,
                    { ...reviewer, runtimeAccountId: stranger.id });
                expect(foreign, JSON.stringify(foreign)).toMatchObject({ ok: false });
                expect(await db.deployment.count({ where: { requestedByAccountId: account.id } })).toBe(0);
                const approved = await executor.execute('approval.request.decide', decision, reviewer);
                expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'failed',
                    execution: { ok: false, errorCode: 'broker_operation_unavailable' } } });
                const approval = await approvals(person).approvalsGet({ artifactId: decision.artifactId, serverId });
                expect(approval).toMatchObject({ status: 'failed', executionOriginV1: { accountId: account.id,
                    requestId: agentRequest.actionRequestId, authority: 'account_automation' } });
            });
            expect(await db.deployment.count({ where: { requestedByAccountId: account.id } })).toBe(0);
            expect(provider).not.toHaveBeenCalled();
        });
    });

    it('keeps Machine-backed target links encrypted when the same Account has a hosted link', async () => {
        await withHostedDeploymentFixture(async ({ account, source, post, environmentPayload, createEnvironment }) => {
            const env = await createEnvironment();
            const contribution = { pluginId, localId: 'runtime' };
            const provider = {
                credentialPrincipal: { kind: 'account', accountId: account.id,
                    purpose: { consumer: contribution, purpose: 'deploy.manage' }, target: { kind: 'hosted',
                        hostedCredential: { resourceId: 'broker:vercel', resourceRevision: 1 } } },
                providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                sourceMethod: 'gitIntegration', repositoryAccess: { status: 'ready', repository: gitRepository },
                preparedNative: { projectName: 'backend', gitSource: { type: 'github', repoId: '123' }, gitBranch: 'main' },
            };
            const input = { serverId, environmentId: env.environmentId, expectedRevision: env.revision, requestKey: randomUUID(),
                role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                source: { kind: 'plugin', contribution } };
            const hosted = await post(`/v1/deployments/environments/${env.environmentId}/targets`, {
                ...input, hostedProvider: { t: 'plain', v: provider },
            });
            expect(hosted.statusCode, hosted.body).toBe(200);
            const hostedLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: hosted.json().targetLinkId } });
            const hostedContent = await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: account.id, artifactId: hostedLink.contentArtifactId }));
            if (!hostedContent.ok) throw new Error(hostedContent.error);
            expect(decodePlainArtifactStoredContent(hostedContent.artifact.header)).toMatchObject({ environmentId: env.environmentId });
            const rotated = await createRotatedE2eeAccount({ existingAccountId: account.id, seed: 155 });
            const currentRecipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.id]))).get(account.id);
            if (!currentRecipient) throw new Error('Expected the current Account Artifact recipient');
            const recipient = { contentRoot: rotated.rotatedRoot, bindingFingerprint: currentRecipient.recipient.bindingFingerprint };
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}',
                installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(installationKeyPairFixture().publicKey) } });
            const machineEnv = await post('/v1/deployments/environments', {
                ...await environmentPayload(source.source.id, recipient), controllerMachineId: machine.id,
            });
            expect(machineEnv.statusCode, machineEnv.body).toBe(200);
            const { environmentId, revision: expectedRevision } = machineEnv.json();
            const path = `/v1/deployments/environments/${environmentId}/targets`;
            const placement = { ...input, environmentId, expectedRevision, requestKey: randomUUID(), machineId: machine.id,
                installationId: machine.installationId };
            expect((await post(path, { ...placement, hostedProvider: { t: 'plain', v: provider } })).json())
                .toMatchObject({ ok: false, error: 'unsupported_action' });
            const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = hostedLink;
            expect((await post(path, { ...placement, contentArtifactId, contentHeaderVersion, contentBodyVersion })).json())
                .toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
            const privateLink = await storeArtifact(account.id, 'deployment-target-link.v1', provider, recipient);
            const encrypted = await post(path, { ...placement, ...privateLink });
            expect(encrypted.statusCode, encrypted.body).toBe(200);
        }, 'e2ee');
    });

});
