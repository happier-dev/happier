import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { machineSecretGrantStorageKey, readEnvironmentMachineSecretGrantsInTx, readEnvironmentSecretGrantCoverageInTx } from './environmentSecretGrantRepository';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi, beforeEach } from 'vitest';
import * as serverLog from '@/utils/logging/log';
import nacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { createReleasedTokenGenerator } from '../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainMachineStoredContent,
  encodePlainArtifactStoredContent,
  encodeBase64,
} from '@happier-dev/protocol';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { MachineSetupApplyInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { prepareEnvironmentSecretBindingsV1 } from '@happier-dev/deployments';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { getActionSpec } from '@happier-dev/protocol';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createConversionRecipientFixture } from '@/testkit/accountEncryption';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { computeDeploymentTransitionRequestDigestV1, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { captureDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { computeEnvironmentSecretLaunchAdmissionDigestV1, EnvironmentSecretLaunchAdmissionBodyV1Schema, EnvironmentSecretLaunchAdmissionResultV1Schema, type EnvironmentSecretLaunchAdmissionBodyV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { encodeEnvironmentMachineSecretGrantEnvelope, machineSecretGrantSubjectKey,
    type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { db } from '@/storage/db';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { initEncrypt } from '@/modules/encrypt';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { artifactKeyFields, createEncryptionFixtureAccount, savedSecretKeyEnvelopes, sealEnrolledRecipientKey } from './deploymentAccountRecipient.testkit';
import { observeDeploymentDomainNativeForTest } from '@/testkit/observedDeploymentDomain.testkit';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerAccountSignInRoutes } from '@/app/api/routes/auth/registerAccountSignInRoutes';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, AccountSignInForOtherComputerOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createSavedSecretResourceInTx, migrateSavedSecretResourcesForAccountModeInTx, setSavedSecretResourceGrantsInTx, updateSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { auth } from '@/app/auth/auth';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    projectDeploymentReadAdmissionV1, projectDeploymentPreparationAdmissionV1, projectDeploymentNativeAdmissionV1,
    DeploymentPreparationAdmissionV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectRegistryAppUpdateAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createDeploymentEnvironmentInTx, setDeploymentEnvironmentBindingsInTx, updateDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { deleteDeploymentEnvironmentInTx, unlinkDeploymentTargetInTx } from './deploymentDispositionService';
import { createDeploymentInTx, requestCancelDeploymentInTx, settleDeploymentsOnControllerOffline,
    transitionDeploymentInTx } from './deploymentService';
import { readEnvironmentSecretLaunchAdmissionInTx } from './environmentSecretLaunchAdmission';
import { syncEnvironmentSecretGrantsInTx } from './environmentSecretGrantRepository';
import { createDeploymentDomainInTx } from './deploymentDomainService';
import type { Server } from 'socket.io';
import { Server as SocketServer } from 'socket.io';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher, type ExternalActionForwardRpcCall } from '@/app/api/socket/externalActionDispatcher';
import { withTempDir } from '../../../../cli/src/testkit/fs/tempDir';
import { createEnvKeyScope } from '../../../../cli/src/testkit/env/envScope';
import { seedTestServerProfile } from '../../../../cli/src/testkit/serverProfiles';
import { reloadConfiguration } from '../../../../cli/src/configuration';
import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '../../../../cli/src/daemon/identity/store';
import { machineSecretGrantTestKeys, xWingPublicKeyFromSeed } from '@/testkit/machineSecretGrantKeys.testkit';
import { createDeploymentTargetRoleAdmissionHost } from '../../../../cli/src/deployments/targets/createDeploymentTargetRoleAdmissionHost';
import { openMachineSecretGrant, sealMachineSecretGrant } from '../../../../cli/src/deployments/secrets/machineSecretGrant';
import { prepareEnvironmentSecretBindingsForLaunch } from '../../../../cli/src/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import { readEnvironmentDataRoleLaunchAdmissionForHost, readEnvironmentSecretLaunchAdmissionForHost } from '../../../../cli/src/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost';
import { readDeploymentEnvironmentForHost } from '../../../../cli/src/deployments/readEnvironmentForHost';
import { createCredentialedAccountArtifactStore } from '../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { admitRequesterAccountActionContext } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { projectExternalActionRequesterHttpAuthorization } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { createNativePostgresqlFixture, nativePostgresqlAvailable } from '../../../../cli/src/deployments/targets/ownServer/nativePostgresql.testkit';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { DatabaseStatementRunInputV1Schema } from '@happier-dev/plugin-sdk/database';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createConnectedAccountPurposeBindingOwner } from '../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '../../../../cli/src/daemon/connectedServices/purposeBindings/resolveTarget';
import { createProductionPluginInvocationServiceOwners } from '../../../../cli/src/plugins/runtime/invocation/services/production';
import { createStablePluginHttpHost } from '../../../../cli/src/plugins/runtime/fetch/service';
import { createConnectedAccountPluginHttpPurposeHost } from '../../../../cli/src/plugins/runtime/fetch/connectedAccountPurpose';
import { createDeploymentDatabasesInvocationServicesForHost } from '../../../../cli/src/deployments/targets/createDeploymentDatabasesInvocationServicesForHost';
import { createDeploymentDatabasesServiceForHost } from '../../../../cli/src/deployments/targets/createDeploymentDatabasesServiceForHost';
import { normalizePluginManifestV2 } from '../../../../cli/src/plugins/manifest/normalize';
import type { PluginInvocationServicesSeed } from '../../../../cli/src/plugins/runtime/invocation/services/types';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { neonDatabaseRuntime } from '../../../../../packages/plugins/deployment-neon/src/data/database';
import { plugin as databaseWorkbench } from '../../../../../packages/plugins/database-workbench/src/manifest';
import * as neonEntry from '../../../../../packages/plugins/deployment-neon/src/index.js';
import * as installationStore from '../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const readRolePassword = 'managed-query-test-password';

describe('private installed Environment secret launch transport', () => {
    const serverId = `srv_${'c'.repeat(32)}`;
    const storedSeal = (accountId: string, ciphertext: string) => encodeEnvironmentMachineSecretGrantEnvelope({
        issuer: { homeId: serverId, accountId }, ciphertext,
    });
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-secret-launch-',
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId,
                HANDY_MASTER_SECRET: 'happier-disposable-environment-secret-launch-master' } });
        await auth.init();
        await initEncrypt();
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    const xWingPublicKeyFor = async (signingSecretKey: Uint8Array) =>
        new Uint8Array((await machineSecretGrantTestKeys(signingSecretKey)).xWingPublicKey);

    type SignedSettingsFixture = Readonly<{
        app: ReturnType<typeof createAuthenticatedTestApp>;
        value: string;
        shared?: {
            owner: Awaited<ReturnType<typeof createEncryptionFixtureAccount>>;
            requester: Awaited<ReturnType<typeof createEncryptionFixtureAccount>>;
            team: { id: string };
            controller: { machineId: string; installationId: string; keys: ReturnType<typeof nacl.sign.keyPair> };
        };
    }>;

    async function admittedTeamDelivery(mode: 'plain' | 'e2ee' = 'plain', distinctController = false, roleService?: string,
        runtimePlacement: 'host' | 'plugin' = 'host', secretValue = 'launch-trims-private-sentinel',
        installedIdentity?: Awaited<ReturnType<typeof readOrCreateInstallationIdentity>>, captureRuntimeUse = false,
        additionalArtifactReaders: readonly string[] = [], signedSettings?: SignedSettingsFixture) {
        const shared = signedSettings?.shared;
        const owner = shared?.owner ?? await createEncryptionFixtureAccount(mode);
        const requester = shared?.requester ?? await createEncryptionFixtureAccount(mode);
        const custodian = signedSettings ? requester : await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = shared?.team ?? await db.team.create({ data: { name: 'Admitted delivery principal' } });
        if (!shared) await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: requester.id, role: 'admin' },
        ] });
        const keys = shared?.controller.keys ?? (installedIdentity ? { publicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installedIdentity.privateKey, 'base64url')),
            secretKey: decodeBase64(installedIdentity.privateKey, 'base64url') } : installationKeyPairFixture());
        const machineId = shared?.controller.machineId ?? crypto.randomUUID();
        const installationId = shared?.controller.installationId ?? installedIdentity?.installationId ?? crypto.randomUUID();
        const metadata = MachinePublishedMetadataV1Schema.parse({ host: 'delivery-host', platform: 'linux',
            happyCliVersion: '0.0.0-test', homeDir: '/home/happier', happyHomeDir: '/home/happier/.happier' });
        if (!shared) {
            await db.machine.create({ data: { id: machineId, accountId: custodian.id,
                metadata: encodePlainMachineStoredContent(metadata), dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId,
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                installationXWingPublicKey: installedIdentity
                    ? await xWingPublicKeyFromSeed(await readOrCreateInstallationXWingSeed(installedIdentity))
                    : await xWingPublicKeyFor(keys.secretKey) } });
            await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }), machineId } });
            // The definition/binding writer manages the Machine; workload delivery
            // retains only the Team's View grant, including the separate requester.
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId,
                principal: { kind: 'account', accountId: owner.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        }
        const controller = distinctController ? {
            machineId: crypto.randomUUID(), installationId: crypto.randomUUID(), keys: installationKeyPairFixture(),
        } : { machineId, installationId, keys };
        if (distinctController) {
            const controllerCustodian = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.machine.create({ data: { id: controller.machineId, accountId: controllerCustodian.id,
                metadata: encodePlainMachineStoredContent(metadata), dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId: controller.installationId, installationMlDsa65PublicKey: new Uint8Array(controller.keys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(controller.keys.secretKey) } });
            await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }), machineId: controller.machineId } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: controllerCustodian.id,
                machineId: controller.machineId, principal: { kind: 'account', accountId: owner.id }, level: 'admin' })))
                .toMatchObject({ kind: 'saved' });
        }
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: signedSettings?.value ?? 'Admitted delivery', audience: [],
            owner: { kind: 'team', teamId: team.id },
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'acme/delivery', cloneUrl: 'https://github.com/acme/delivery.git' }, protocol: 'https' },
        }));
        if (!source.ok) throw new Error(source.error);
        async function artifact(kind: string, content: unknown = {}) {
            const dataKey = nacl.randomBytes(32);
            const created = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
                kind: `v1:other:${kind}`,
                header: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Admitted delivery' }))
                    : new Uint8Array(await sealSessionDataKeyBundleV0({ kind, title: 'Admitted delivery' }, dataKey)),
                body: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content) }))
                    : new Uint8Array(await sealSessionDataKeyBundleV0({ body: JSON.stringify(content) }, dataKey)),
                ...await artifactKeyFields(mode, owner.id, dataKey) });
            if (!created.ok) throw new Error(created.error);
            await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }), artifactId: created.artifact.id } });
            if (mode === 'e2ee') for (const recipientAccountId of [requester.id, ...additionalArtifactReaders]) {
                const envelope = await sealEnrolledRecipientKey(recipientAccountId, dataKey, 'artifact');
                await db.artifactKeyEnvelope.create({ data: { artifactId: created.artifact.id, recipientAccountId,
                    encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
                    recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
            }
            return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        }
        const content = DeploymentEnvironmentContentV1Schema.parse({ name: 'Delivery', retainPreviousDeployments: 1,
            definition: { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } }, bindings: [] });
        const environmentContent = await artifact('deployment-environment.v1', content);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(), controllerMachineId: controller.machineId, buildMachineId: machineId,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            ...environmentContent,
        }));
        if (!environment.ok) throw new Error(environment.error);
        const targetContent = await artifact('deployment-target-link.v1');
        const linked = await inTx(tx => linkDeploymentTargetInTx(tx, owner.id, { serverId,
            environmentId: environment.environmentId, expectedRevision: environment.revision,
            ...(runtimePlacement === 'host' ? { targetId: 'own-server' as const, machines: [{ machineId, installationId }] }
                : { source: { kind: 'plugin' as const, contribution: { pluginId: 'acme.daemon-runtime', localId: 'runtime' } },
                    targetKind: 'platform' as const, machineId, installationId, machines: [] }),
            role: 'runtime', requestKey: crypto.randomUUID(), ...targetContent }));
        if (!linked.ok) throw new Error(linked.error);
        const resourceContent = { v: 1 as const, name: 'Delivery credential', kind: 'token' as const, value: secretValue };
        const envelopes = async (dataKey: Uint8Array, accountIds: readonly string[]) =>
            mode === 'plain' ? [] : await savedSecretKeyEnvelopes(accountIds, dataKey);
        const recipients = [owner.id, requester.id];
        async function createCredential() {
            const resourceId = crypto.randomUUID();
            const resourceKey = nacl.randomBytes(32);
            const keyEnvelopes = await envelopes(resourceKey, recipients);
            const resource = await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
                displayName: 'Delivery credential', kind: 'token', encryptionMode: mode, teamGrants: [team.id], accountGrants: [],
                keyEnvelopes, storedContent: sealSavedSecretResourceStoredContentV1(mode === 'plain'
                    ? { resourceId, mode, content: resourceContent }
                    : { resourceId, mode, resourceDataKey: resourceKey, content: resourceContent, randomBytes: nacl.randomBytes }) }));
            if (!resource.ok) throw new Error(resource.error);
            return { resourceId, resourceRevision: resource.value.revision, resourceKey };
        }
        const { resourceId, resourceRevision, resourceKey } = await createCredential();
        const reviseCredential = (change: 'rotate' | 'rename' = 'rotate') => {
            const content = change === 'rotate'
                ? { ...resourceContent, value: 'rotated-fixture' }
                : { ...resourceContent, name: 'Renamed credential' };
            return inTx(tx => updateSavedSecretResourceInTx(tx, {
                accountId: owner.id, resourceId, expectedRevision: resourceRevision,
                displayName: content.name, kind: content.kind,
                storedContent: sealSavedSecretResourceStoredContentV1(mode === 'plain'
                    ? { resourceId, mode, content }
                    : { resourceId, mode, resourceDataKey: resourceKey, content, randomBytes: nacl.randomBytes }),
            }));
        };
        const subject = { v: 1 as const, kind: 'secret' as const, environmentId: environment.environmentId,
            machineId, installationId, resourceId, resourceRevision };
        const installationXWingPublicKey = signedSettings ? await xWingPublicKeyFor(keys.secretKey) : undefined;
        const issuer = { homeId: serverId, accountId: owner.id };
        const grant = installationXWingPublicKey
            ? await sealMachineSecretGrant({ subject, issuer, installationXWingPublicKey, content: { kind: 'secret', value: secretValue } })
            : { ...subject, sealedContent: storedSeal(owner.id, 'launch-trims-installed-ciphertext') };
        const secretSource = { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision };
        const secretBinding = roleService
            ? { purpose: 'dataRole' as const, service: roleService, role: 'readOnlyPassword' as const, source: secretSource }
            : { purpose: 'variable' as const, phase: 'runtime' as const, name: 'TOKEN', grantRef: crypto.randomUUID(), source: secretSource };
        const setting = signedSettings && { purpose: 'variable' as const, phase: 'runtime' as const, name: 'RELEASE_CHANNEL',
            grantRef: crypto.randomUUID(), source: { kind: 'value' as const, value: signedSettings.value } };
        const boundDefinition = DeploymentEnvironmentContentV1Schema.parse({ ...content,
            bindings: setting ? [secretBinding, setting] : [secretBinding] });
        const boundContent = await artifact('deployment-environment.v1', boundDefinition);
        const settingGrant = setting && installationXWingPublicKey ? await sealMachineSecretGrant({
            subject: { v: 1, kind: 'environmentValues', environmentId: environment.environmentId, machineId, installationId,
                binding: { purpose: setting.purpose, phase: setting.phase, grantRef: setting.grantRef } },
            issuer, installationXWingPublicKey, content: { kind: 'environmentValues',
                binding: { purpose: setting.purpose, phase: setting.phase, name: setting.name, grantRef: setting.grantRef },
                definition: setting.source },
        }) : undefined;
        const preparedBindings = { grants: settingGrant ? [grant, settingGrant] : [grant],
            referencedSavedSecretRevisions: roleService || captureRuntimeUse || signedSettings
                ? captureDeploymentBindingSavedSecretRevisionsV1(boundDefinition.bindings)
                : [{ resourceId, revision: resourceRevision }] };
        const bindingBody = { serverId, environmentId: environment.environmentId, expectedRevision: linked.revision,
            ...boundContent, ...preparedBindings };
        const bound = await (async () => {
            if (!signedSettings) return inTx(tx => runtimePlacement === 'plugin'
                ? updateDeploymentEnvironmentInTx(tx, owner.id, { serverId, environmentId: environment.environmentId,
                    expectedRevision: linked.revision, ...boundContent, preparedBindings })
                : setDeploymentEnvironmentBindingsInTx(tx, owner.id, bindingBody));
            const actionId = DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1;
            const target = { kind: 'machine' as const, machineId };
            const input = { serverId, environmentId: environment.environmentId, expectedRevision: linked.revision,
                set: setting ? [secretBinding, setting] : [secretBinding], remove: [] };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: owner.id,
                serverIdentityId: serverId, authentication: { kind: 'terminal', tokenEpoch: owner.tokenEpoch },
                actionId, machineId, target, requestId: envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
            const path = `/v1/deployments/environments/${environment.environmentId}/bindings`;
            const saved = await signedSettings.app.inject({ method: 'POST', url: path, payload: bindingBody, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target, installationId, requestId: envelope.requestId,
                    method: 'POST', path, body: bindingBody, privateKey: keys.secretKey }),
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            return saved.json<{ ok: true; revision: number }>();
        })();
        if (!bound.ok) throw new Error(bound.error);
        const actionOperationId = crypto.randomUUID();
        const candidate = await artifact('deployment-receipt.v1');
        const receiptInput = { serverId, environmentId: environment.environmentId, expectedRevision: bound.revision,
            targetLinkId: linked.targetLinkId, expectedTargetLinkRevision: linked.targetLinkRevision,
            requestKey: crypto.randomUUID(), actionOperationId, ...candidate };
        const target = { kind: 'machine' as const, machineId: controller.machineId };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: receiptInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: requester.id, authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
            actionId: 'deployments.deploy', machineId: controller.machineId, target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input: receiptInput });
        const receipt = await inTx(tx => createDeploymentInTx(tx, requester.id, receiptInput, 'deploy', {}, authorization.binding));
        if (!receipt.ok) throw new Error(receipt.error);
        if (!('deploymentId' in receipt)) throw new Error('Expected an admitted Team deployment');
        const body: EnvironmentSecretLaunchAdmissionBodyV1 = { serverId, environmentId: environment.environmentId,
            targetLinkId: linked.targetLinkId, machineId, installationId,
            materialization: { kind: 'deployment', deploymentId: receipt.deploymentId, actionOperationId } };
        const payload = { ...body, proof: signMachineInstallationProof({ payload: { version: 1, machineId, installationId,
            accountId: requester.id, deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } },
            privateKey: keys.secretKey }) };
        return { owner, requester, team, keys, controller, authorization, projectSourceId: source.source.id, resourceId, resourceRevision, grant, payload,
            artifact, content, envelopes, recipients, receipt, createCredential, reviseCredential,
            url: `/v1/deployments/environments/${environment.environmentId}/secret-launch-admission` };
    }


    /** An Account's own installed Machine, so its requester mint is valid and the reached owner decides. */
    async function ownInstalledMachine(accountId: string) {
        const keys = installationKeyPairFixture();
        const machineId = crypto.randomUUID(), installationId = crypto.randomUUID();
        const metadata = MachinePublishedMetadataV1Schema.parse({ host: 'own-host', platform: 'linux',
            happyCliVersion: '0.0.0-test', homeDir: '/home/happier', happyHomeDir: '/home/happier/.happier' });
        await db.machine.create({ data: { id: machineId, accountId, metadata: encodePlainMachineStoredContent(metadata),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(keys.secretKey) } });
        return { machineId, installationId, keys };
    }

    it('keeps query sibling reads on the exact admitted receipt at the scope owner', async () => {
        const f = await admittedTeamDelivery('plain', false, 'postgres');
        const { isDeploymentReadOperandInAdmittedScopeInTx } = await import('./deploymentPreparationAuthorization');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const receipt = await db.deployment.findUniqueOrThrow({ where: { id: f.receipt.deploymentId } });
        const content = await f.artifact('deployment-receipt.v1');
        const other = await db.deployment.create({ data: { ...receipt, id: crypto.randomUUID(),
            requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), ...content } });
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        if (!action) throw new Error('Expected the canonical database Action identity');
        const admission = projectDeploymentReadAdmissionV1('action.invoke', { action, input: {
            operation: 'statement.run', mode: 'read', target: { kind: 'deployment_service',
                environment: { serverId, projectSourceId: row.projectSourceId, environmentId: row.id },
                deploymentId: receipt.id, targetLinkId: receipt.targetLinkId, serviceId: 'postgres', database: 'postgres' },
            statement: { sql: 'SELECT 1', parameters: [] } } });
        const binding = { ...f.authorization.binding, actionId: 'action.invoke',
            deploymentNativeAdmission: undefined, deploymentReadAdmission: admission };
        for (const [deploymentId, expected] of [[receipt.id, true], [other.id, false]] as const) {
            expect(await isDeploymentReadOperandInAdmittedScopeInTx(db, binding,
                { serverId, environmentId: row.id, deploymentId }, undefined, undefined,
                'deployments.receipts.get')).toBe(expected);
        }
    });
    it('uses the owner’s signed settings and secret on the Team requester’s computer for each Project', async () => {
        const environment = createEnvKeyScope(['HAPPIER_FEATURE_DEPLOYMENTS__ENABLED']);
        environment.patch({ HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        try {
            accountRoutes(app);
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const release = await admittedTeamDelivery('plain', false, undefined, 'host', 'release-fixture-token',
                undefined, false, [], { app, value: 'release' });
            const preview = await admittedTeamDelivery('plain', false, undefined, 'host', 'preview-fixture-token',
                undefined, false, [], { app, value: 'preview', shared: release });
            expect(release.projectSourceId).not.toBe(preview.projectSourceId);
            expect(release.owner.id).not.toBe(release.requester.id);
            expect(await db.machine.findUniqueOrThrow({ where: { id: release.controller.machineId }, select: { accountId: true } }))
                .toEqual({ accountId: release.requester.id });
            const token = await auth.createToken(release.requester.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${token}` };
            const store = createCredentialedAccountArtifactStore({ token, encryption: null }, { serverIdentityId: serverId });
            const installed = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
                version: 1, installationId: release.controller.installationId, createdAt: 1,
                publicKey: encodeBase64(release.keys.secretKey.slice(32), 'base64url'), privateKey: encodeBase64(release.keys.secretKey, 'base64url'),
            });
            onTestFinished(() => installed.mockRestore());
            const materialize = async (fixture: typeof release) => {
                const { environmentId, machineId, installationId, targetLinkId, materialization } = fixture.payload;
                if (materialization.kind !== 'deployment') throw new Error('Expected an admitted deployment');
                const openedEnvironment = await readDeploymentEnvironmentForHost({ environmentId, context: {} }, {
                    async readMetadata() {
                        const read = await app.inject({ method: 'GET',
                            url: `/v1/deployments/environments/${environmentId}?serverId=${serverId}`, headers });
                        expect(read.statusCode, read.body).toBe(200);
                        const metadata = DeploymentEnvironmentGetResultV1Schema.parse(read.json());
                        if (!metadata.ok) throw new Error(metadata.error);
                        return metadata;
                    },
                    open: artifactId => runWithServerHttpBaseUrl(origin, () =>
                        store.read(artifactId, { prepareRecipients: false, includeSharedAudience: false })),
                    assertCurrent: async () => {},
                });
                expect(openedEnvironment.environment.projectSourceId).toBe(fixture.projectSourceId);
                const signal = new AbortController().signal;
                const admitted = await readEnvironmentSecretLaunchAdmissionForHost({
                    credentials: { token, encryption: null }, serverId, serverHttpBaseUrl: origin,
                    environmentId, machineId, installationId, targetLinkId,
                    environment: { ...openedEnvironment, targetLinks: openedEnvironment.targetLinks.map(targetLink => ({ targetLink })) },
                    materialization: { kind: 'deployment', deploymentId: fixture.receipt.deploymentId },
                    actionOperationId: materialization.actionOperationId, signal, context: { signal },
                });
                const { xWingSeed } = await machineSecretGrantTestKeys(fixture.keys.secretKey);
                try {
                    const opened = await prepareEnvironmentSecretBindingsForLaunch({ environmentId, machineId, installationId,
                        installationXWingSeed: xWingSeed, phase: 'runtime', bindings: openedEnvironment.content.bindings,
                        grants: admitted.grants, requiredGrantAnchor: admitted.requiredGrantAnchor, assertCurrent: admitted.assertCurrent });
                    try { return { ...opened.env }; } finally { opened.dispose(); }
                } finally {
                    xWingSeed.fill(0);
                    await admitted.release?.();
                }
            };
            expect(await materialize(release)).toMatchObject({ RELEASE_CHANNEL: 'release', TOKEN: 'release-fixture-token' });
            expect(await materialize(preview)).toMatchObject({ RELEASE_CHANNEL: 'preview', TOKEN: 'preview-fixture-token' });
            const outsider = await createEncryptionFixtureAccount('plain');
            const outsiderToken = await auth.createToken(outsider.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const denied = await app.inject({ method: 'POST', url: release.url, payload: release.payload,
                headers: { authorization: `Bearer ${outsiderToken}` } });
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
        } finally {
            await app.close();
            environment.restore();
        }
    });

    it.each(['rotate', 'rename', 'add share', 'withdraw'] as const)('delivers the exact admitted installation grant after %s while consent remains', async change => {
        const f = await admittedTeamDelivery();
        const resource = { accountId: f.owner.id, resourceId: f.resourceId, expectedRevision: f.resourceRevision };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const readRevisions = async () => {
                const response = await app.inject({ method: 'POST', url: f.url,
                    headers: { 'x-test-user-id': f.requester.id }, payload: f.payload });
                expect(response.statusCode).toBe(200);
                const result = response.json<{ ok: boolean; grants: MachineSecretGrantV1[] }>();
                expect(result.ok).toBe(true);
                return result.grants.filter(grant => grant.kind === 'secret')
                    .map(grant => ({ resourceId: grant.resourceId, revision: grant.resourceRevision }));
            };
            const exact = [{ resourceId: f.resourceId, revision: f.resourceRevision }];
            expect(await readRevisions()).toEqual(exact);
            if (change === 'rotate' || change === 'rename') {
                expect(await f.reviseCredential(change))
                    .toMatchObject({ ok: true, value: { revision: f.resourceRevision + 1 } });
            } else {
                const teamGrants = [];
                if (change === 'add share') {
                    const additionalTeam = await db.team.create({ data: { name: 'Additional credential audience' } });
                    const additionalRecipient = await createEncryptionFixtureAccount('plain');
                    await db.teamMembership.createMany({ data: [
                        { teamId: additionalTeam.id, accountId: f.owner.id, role: 'owner' },
                        { teamId: additionalTeam.id, accountId: additionalRecipient.id, role: 'admin' },
                    ] });
                    teamGrants.push(f.team.id, additionalTeam.id);
                }
                expect(await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { ...resource,
                    accountGrants: [], teamGrants, groupGrants: [] })))
                    .toMatchObject({ ok: true, value: { revision: f.resourceRevision + 1 } });
            }
            expect(await readRevisions()).toEqual(change === 'withdraw' ? [] : exact);
        });
    });

    it('keeps the colleague’s admitted Team Environment installation seal across both Saved Secret mode switches', async () => {
        const value = 'admitted-team-secret';
        const f = await admittedTeamDelivery('plain', false, undefined, 'host', value);
        const { environmentId, machineId, installationId } = f.payload;
        const { xWingPublicKey, xWingSeed } = await machineSecretGrantTestKeys(f.keys.secretKey);
        const { resourceId, resourceRevision } = f;
        const sealed = await sealMachineSecretGrant({
            subject: { v: 1, kind: 'secret', environmentId, machineId, installationId, resourceId, resourceRevision },
            issuer: { homeId: serverId, accountId: f.owner.id }, installationXWingPublicKey: xWingPublicKey,
            content: { kind: 'secret', value },
        });
        expect(await inTx(tx => syncEnvironmentSecretGrantsInTx(tx, {
            environmentId, issuer: { homeId: serverId, accountId: f.owner.id }, grants: [sealed],
        }))).toBe(true);

        const { recipient } = await createConversionRecipientFixture(f.owner.id, nacl.randomBytes(32));
        const dataKey = nacl.randomBytes(32);
        const ownerKeyEnvelope = await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient }, purpose: 'saved-secret', dataKey, randomBytes: nacl.randomBytes,
        });
        const content = { v: 1 as const, name: 'Delivery credential', kind: 'token' as const, value };

        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const readValueForInstallation = async () => {
                const response = await app.inject({ method: 'POST', url: f.url,
                    headers: { 'x-test-user-id': f.requester.id }, payload: f.payload });
                expect(response.statusCode).toBe(200);
                const result = EnvironmentSecretLaunchAdmissionResultV1Schema.parse(response.json());
                if (!result.ok) throw new Error(result.error);
                const grant = result.grants.find(grant => grant.kind === 'secret' && grant.resourceId === resourceId);
                if (!grant) throw new Error('Missing admitted installation seal');
                expect(grant.sealedContent === sealed.sealedContent).toBe(true);
                expect(await openMachineSecretGrant({ grant, machineId, installationId, installationXWingSeed: xWingSeed.slice() }))
                    .toEqual({ kind: 'secret', value });
            };

            await readValueForInstallation();
            for (const toMode of ['e2ee', 'plain'] as const) {
                const fromMode = toMode === 'e2ee' ? 'plain' : 'e2ee';
                const item = toMode === 'e2ee' ? {
                    resourceId, expectedRevision: resourceRevision, ownerKeyEnvelope,
                    recipientAccountIds: [f.requester.id],
                    storedContent: sealSavedSecretResourceStoredContentV1({
                        resourceId, mode: 'e2ee', resourceDataKey: dataKey, content, randomBytes: nacl.randomBytes,
                    }),
                } : {
                    resourceId, expectedRevision: resourceRevision + 1,
                    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }),
                };
                expect(await inTx(async tx => {
                    const result = await migrateSavedSecretResourcesForAccountModeInTx(tx, {
                        accountId: f.owner.id, fromMode, toMode, targetRecipient: recipient,
                        ownerContentPublicKeyFingerprint: recipient.bindingFingerprint, directive: { items: [item] },
                    });
                    if (result.status === 'applied') {
                        await tx.account.update({ where: { id: f.owner.id }, data: { encryptionMode: toMode } });
                    }
                    return result;
                })).toEqual({ status: 'applied' });
                await readValueForInstallation();
            }
        });
    });

    it('drops a withdrawn secret in the Environments of the Team that lost it and of a member who left the Team, and nowhere else', async () => {
        const f = await admittedTeamDelivery();
        const bindInOwnProject = async (accountId: string) => {
            const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
                serverId, requestKey: crypto.randomUUID(), name: 'Own project', audience: [] }));
            if (!source.ok) throw new Error(source.error);
            const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id, createdByAccountId: accountId,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', contentHeaderVersion: 1, contentBodyVersion: 1 } });
            const grant = { ...f.grant, environmentId: environment.id };
            await db.machineSecretGrant.create({ data: { subjectKey: machineSecretGrantStorageKey(grant), kind: 'secret',
                machineId: grant.machineId, installationId: grant.installationId, environmentId: environment.id, resourceId: f.resourceId,
                resourceRevision: f.resourceRevision, contentEnvelope: storedSeal(accountId, 'own-project-ciphertext') } });
            return environment;
        };
        const own = await bindInOwnProject(f.owner.id);
        await bindInOwnProject(f.requester.id);
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: f.team.id, accountId: f.requester.id } } });
        expect(await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: f.owner.id, resourceId: f.resourceId,
            expectedRevision: f.resourceRevision, accountGrants: [], teamGrants: [], groupGrants: [] }))).toMatchObject({ ok: true });
        expect(await db.machineSecretGrant.findMany({ where: { resourceId: f.resourceId }, select: { environmentId: true } }))
            .toEqual([{ environmentId: own.id }]);
    });

    it.each([
        { mode: 'plain', serving: true },
        { mode: 'e2ee', serving: true },
        { mode: 'plain', serving: false },
    ] as const)('keeps the earlier exact grant on rebind only while serving ($mode, $serving)', async ({ mode, serving }) => {
        const f = await admittedTeamDelivery(mode, false, undefined, 'host', undefined, undefined, true);
        const { environmentId, targetLinkId, machineId, installationId } = f.payload;
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId }, select: { revision: true } });
        if (serving) {
            await db.deployment.update({ where: { id: f.receipt.deploymentId }, data: { state: 'succeeded' } });
            await db.deploymentTargetLink.update({ where: { id: targetLinkId }, data: {
                activeDeploymentId: f.receipt.deploymentId,
                machines: { updateMany: { where: { machineId, installationId }, data: { state: 'active' } } },
            } });
        }
        expect(await f.reviseCredential()).toMatchObject({ ok: true, value: { revision: f.resourceRevision + 1 } });
        const revisions = async () => (await inReadSnapshot(tx => readEnvironmentMachineSecretGrantsInTx(tx, { environmentId })))
            .flatMap(grant => grant.kind === 'secret' ? [grant.resourceRevision] : []).sort((a, b) => a - b);
        expect(await revisions()).toEqual([f.resourceRevision]);
        const resourceRevision = f.resourceRevision + 1;
        const coverage = () => inReadSnapshot(tx => readEnvironmentSecretGrantCoverageInTx(tx, { environmentId,
            requiredSecretUses: [{ resourceId: f.resourceId, resourceRevision, machineId, installationId }] }));
        expect(await coverage()).toMatchObject({ requiredGrantCount: 1, missingGrantCount: 1 });
        const grantRef = crypto.randomUUID();
        const bindings = [{ purpose: 'variable', phase: 'runtime', name: 'TOKEN', grantRef,
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(f.resourceId), resourceRevision } }] as const;
        const boundContent = await f.artifact('deployment-environment.v1', { ...f.content, bindings });
        const result = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, f.owner.id, { serverId, environmentId,
            expectedRevision: environment.revision, ...boundContent,
            grants: [{ ...f.grant, resourceRevision, sealedContent: storedSeal(f.owner.id, 'rotated-installation-fixture') }],
            referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(bindings),
        }));
        expect(result).toMatchObject({ ok: true, revision: environment.revision + 1 });
        expect(await revisions()).toEqual(serving ? [f.resourceRevision, resourceRevision] : [resourceRevision]);
        expect(await coverage()).toMatchObject({ requiredGrantCount: 1, missingGrantCount: 0 });
        if (mode === 'plain' && serving) {
            const removed = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { serverId, environmentId,
                expectedRevision: environment.revision + 1, requestKey: crypto.randomUUID(), detachKeepRunning: true }));
            expect(removed).toMatchObject({ ok: true });
            expect(await revisions()).toEqual([]);
        }
    });

    it('keeps health Domain reads on the live admitted target at the scope owner', async () => {
        const f = await admittedTeamDelivery();
        const { isDeploymentReadOperandInAdmittedScopeInTx: inScope } = await import('./deploymentPreparationAuthorization');
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.payload.targetLinkId } });
        const other = await db.deploymentTargetLink.create({ data: { ...link, id: crypto.randomUUID(),
            ...await f.artifact('deployment-target-link.v1') } });
        const binding = { ...f.authorization.binding, actionId: 'deployments.health.current',
            deploymentNativeAdmission: undefined, deploymentReadAdmission: projectDeploymentReadAdmissionV1('deployments.health.current', {
                serverId, environmentId: link.environmentId, targetLinkId: link.id, machineId: f.payload.machineId }) };
        for (const [targetLinkId, deletedAt, expected] of [[link.id, null, true], [other.id, null, false],
            [link.id, new Date(), false]] as const) {
            const domain = await db.deploymentDomain.create({ data: { environmentId: link.environmentId, targetLinkId,
                state: 'pending', deletedAt, createdByAccountId: f.owner.id, ...await f.artifact('deployment-domain.v1') } });
            expect(await inScope(db, binding, { serverId, environmentId: link.environmentId, domainId: domain.id },
                undefined, undefined, 'deployments.domains.get')).toBe(expected);
        }
    });

    it('admits a restore source by its own active receipt rather than the destination receipt', async () => {
        const f = await admittedTeamDelivery();
        const destination = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const destinationReceipt = await db.deployment.findUniqueOrThrow({ where: { id: f.receipt.deploymentId } });
        const destinationLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.payload.targetLinkId }, include: { machines: true } });
        const source = await db.deploymentEnvironment.create({ data: { ...destination, id: crypto.randomUUID(),
            revision: destination.revision + 3, runtimeTargetLinkId: null,
            ...await f.artifact('deployment-environment.v1') } });
        const { machines, ...link } = destinationLink;
        const sourceLink = await db.deploymentTargetLink.create({ data: { ...link, id: crypto.randomUUID(),
            environmentId: source.id, activeDeploymentId: null,
            machines: { create: machines.map(({ id: _id, targetLinkId: _targetLinkId, ...member }) => ({ ...member, state: 'active' })) },
            ...await f.artifact('deployment-target-link.v1') } });
        const sourceReceipt = await db.deployment.create({ data: { ...destinationReceipt, id: crypto.randomUUID(),
            environmentId: source.id, targetLinkId: sourceLink.id, requestKey: crypto.randomUUID(),
            actionOperationId: crypto.randomUUID(), ...await f.artifact('deployment-receipt.v1') } });
        await db.deploymentEnvironment.update({ where: { id: source.id }, data: { runtimeTargetLinkId: sourceLink.id } });
        await db.deploymentTargetLink.update({ where: { id: sourceLink.id }, data: { activeDeploymentId: sourceReceipt.id } });
        await db.deploymentTargetLink.update({ where: { id: destinationLink.id }, data: { activeDeploymentId: destinationReceipt.id } });
        const input = { serverId, environmentId: destination.id, targetLinkId: destinationLink.id,
            deploymentId: sourceReceipt.id, expectedRevision: destination.revision,
            machineId: f.payload.machineId, installationId: f.payload.installationId, mode: 'prepare' as const,
            source: { kind: 'repository' as const, snapshotId: 'a'.repeat(64),
                origin: { environmentId: source.id, targetLinkId: sourceLink.id } } };
        const mint = (value: typeof input) => {
            const requestId = crypto.randomUUID(), target = { kind: 'machine' as const, machineId: f.payload.machineId };
            return auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
                accountId: f.requester.id, authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch },
                actionId: 'deployments.backups.restore', machineId: f.payload.machineId, target, requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: value }) },
            { input: value });
        };
        await expect(mint(input)).resolves.toMatchObject({ binding: { environmentId: destination.id } });
        await expect(mint({ ...input, deploymentId: destinationReceipt.id }))
            .rejects.toMatchObject({ code: 'credential_scope_denied' });
        await expect(mint({ ...input, expectedRevision: destination.revision + 1 }))
            .rejects.toMatchObject({ code: 'source_changed' });
        await expect(mint({ ...input, source: { ...input.source,
            origin: { environmentId: source.id, targetLinkId: destinationLink.id } } }))
            .rejects.toMatchObject({ code: 'credential_scope_denied' });
        await db.deploymentTargetLink.update({ where: { id: sourceLink.id }, data: { activeDeploymentId: null } });
        await expect(mint(input)).rejects.toMatchObject({ code: 'credential_scope_denied' });
    });

    it.each(['plain', 'e2ee'] as const)('spends the admitted %s restore root on its current destination read role', async mode => {
        const f = await admittedTeamDelivery(mode, false, 'postgres');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const captured = await db.deployment.update({ where: { id: f.receipt.deploymentId }, data: { state: 'succeeded' } });
        await db.deploymentTargetLink.update({ where: { id: f.payload.targetLinkId }, data: { activeDeploymentId: captured.id,
            machines: { updateMany: { where: { machineId: f.payload.machineId, installationId: f.payload.installationId },
                data: { state: 'active' } } } } });
        const actionId = 'deployments.backups.restore' as const;
        const input = { serverId, environmentId: row.id, targetLinkId: f.payload.targetLinkId,
            deploymentId: captured.id, expectedRevision: row.revision, machineId: f.payload.machineId,
            installationId: f.payload.installationId, mode: 'confirm' as const, prepareOperationId: crypto.randomUUID(),
            source: { kind: 'repository' as const, snapshotId: 'a'.repeat(64) },
            destination: { kind: 'database' as const, service: 'postgres', database: 'app' } };
        const target = { kind: 'machine' as const, machineId: input.machineId };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.requester.id, authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch },
            actionId, machineId: input.machineId, target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
        const active = await db.deployment.create({ data: { ...captured, id: crypto.randomUUID(),
            requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), ...await f.artifact('deployment-receipt.v1') } });
        await db.deploymentTargetLink.update({ where: { id: input.targetLinkId }, data: { activeDeploymentId: active.id } });
        await db.deploymentEnvironment.update({ where: { id: row.id }, data: { revision: { increment: 1 } } });
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: f.team.id, accountId: f.requester.id } } });
        const request = (changes: Partial<EnvironmentSecretLaunchAdmissionBodyV1> = {}) => {
            const body: EnvironmentSecretLaunchAdmissionBodyV1 = { serverId, environmentId: row.id,
                targetLinkId: input.targetLinkId, machineId: input.machineId, installationId: input.installationId,
                materialization: { kind: 'dataRole', expectedRevision: row.revision + 1,
                    deploymentId: active.id, service: input.destination.service }, ...changes };
            const payload = { ...body, proof: signMachineInstallationProof({ payload: { version: 1,
                accountId: f.requester.id, machineId: body.machineId, installationId: body.installationId,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } },
                privateKey: f.keys.secretKey }) };
            return { method: 'POST' as const, url: f.url, payload, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target, installationId: input.installationId, requestId: envelope.requestId,
                    method: 'POST', path: f.url, body: payload, privateKey: f.keys.secretKey }),
            } };
        };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const allowed = await app.inject(request());
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ ok: true, grants: [f.grant] });
            for (const changes of [
                { materialization: { kind: 'dataRole' as const, expectedRevision: row.revision + 1,
                    deploymentId: captured.id, service: 'postgres' } },
                { materialization: { kind: 'dataRole' as const, expectedRevision: row.revision + 1,
                    deploymentId: active.id, service: 'other-service' } },
                { targetLinkId: crypto.randomUUID() }, { machineId: crypto.randomUUID() },
            ]) expect((await app.inject(request(changes))).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('spends the admitted %s size root only on its signed native service', async mode => {
        const f = await admittedTeamDelivery(mode, false, 'postgres');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        await db.deployment.update({ where: { id: f.receipt.deploymentId }, data: { state: 'succeeded' } });
        await db.deploymentTargetLink.update({ where: { id: f.payload.targetLinkId }, data: { activeDeploymentId: f.receipt.deploymentId,
            machines: { updateMany: { where: { machineId: f.payload.machineId, installationId: f.payload.installationId },
                data: { state: 'active' } } } } });
        const actionId = 'deployments.data.size' as const;
        const input = { serverId, environmentId: row.id, targetLinkId: f.payload.targetLinkId,
            deploymentId: f.receipt.deploymentId, expectedRevision: row.revision, machineId: f.payload.machineId,
            installationId: f.payload.installationId, service: 'postgres' };
        const target = { kind: 'machine' as const, machineId: input.machineId };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.requester.id, authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch },
            actionId, machineId: input.machineId, target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input) }, { input });
        await db.deploymentEnvironment.update({ where: { id: row.id }, data: { revision: { increment: 1 } } });
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: f.team.id, accountId: f.requester.id } } });
        const request = (service = input.service) => {
            const body: EnvironmentSecretLaunchAdmissionBodyV1 = { serverId, environmentId: row.id,
                targetLinkId: input.targetLinkId, machineId: input.machineId, installationId: input.installationId,
                materialization: { kind: 'dataRole', expectedRevision: input.expectedRevision,
                    deploymentId: input.deploymentId, service } };
            const payload = { ...body, proof: signMachineInstallationProof({ payload: { version: 1,
                accountId: f.requester.id, machineId: body.machineId, installationId: body.installationId,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } },
                privateKey: f.keys.secretKey }) };
            return { method: 'POST' as const, url: f.url, payload, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target, installationId: input.installationId, requestId: envelope.requestId,
                    method: 'POST', path: f.url, body: payload, privateKey: f.keys.secretKey }),
            } };
        };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const allowed = await app.inject(request());
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ ok: true, grants: [f.grant] });
            expect((await app.inject(request('another-service'))).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('keeps backup receipt selection on the destination and copy-source targets at the scope owner', async () => {
        const f = await admittedTeamDelivery();
        const { isDeploymentReadOperandInAdmittedScopeInTx: inScope } = await import('./deploymentPreparationAuthorization');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const receipt = await db.deployment.findUniqueOrThrow({ where: { id: f.receipt.deploymentId } });
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: receipt.targetLinkId } });
        const sourceLink = await db.deploymentTargetLink.create({ data: { ...link, id: crypto.randomUUID(),
            activeDeploymentId: null, ...await f.artifact('deployment-target-link.v1') } });
        const active = await db.deployment.create({ data: { ...receipt, id: crypto.randomUUID(),
            requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), ...await f.artifact('deployment-receipt.v1') } });
        const sourceActive = await db.deployment.create({ data: { ...receipt, id: crypto.randomUUID(), targetLinkId: sourceLink.id,
            requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(), ...await f.artifact('deployment-receipt.v1') } });
        await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: active.id } });
        await db.deploymentTargetLink.update({ where: { id: sourceLink.id }, data: { activeDeploymentId: sourceActive.id } });
        const binding = { ...f.authorization.binding, actionId: 'deployments.backups.restore',
            deploymentNativeAdmission: projectDeploymentNativeAdmissionV1('deployments.backups.restore', { serverId,
                environmentId: row.id, targetLinkId: link.id, deploymentId: receipt.id, expectedRevision: row.revision,
                machineId: f.payload.machineId, installationId: f.payload.installationId, mode: 'prepare',
                source: { kind: 'repository', snapshotId: 'snapshot', origin: { environmentId: row.id, targetLinkId: sourceLink.id } } }) };
        for (const [deploymentId, expected] of [[receipt.id, true], [active.id, true], [sourceActive.id, false]] as const)
            expect(await inScope(db, binding, { serverId, environmentId: row.id, deploymentId },
                undefined, undefined, 'deployments.receipts.get')).toBe(expected);
    });

    it('keeps catalog Source revision and setup receiver selections at the scope owner', async () => {
        const f = await admittedTeamDelivery();
        const { isDeploymentReadOperandInAdmittedScopeInTx: inScope } = await import('./deploymentPreparationAuthorization');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const source = await db.projectSource.findUniqueOrThrow({ where: { id: row.projectSourceId } });
        const binding = { ...f.authorization.binding, actionId: 'deployments.publish.prepare', deploymentNativeAdmission: undefined,
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1('deployments.publish.prepare', { serverId,
                projectSourceId: source.id, sourceRevision: source.revision, machineId: f.controller.machineId,
                installationId: f.authorization.binding.installationId }) };
        const operand = { serverId, sourceId: source.id };
        expect(await inScope(db, binding, operand, undefined, undefined, 'projects.sources.read')).toBe(true);
        await db.projectSource.update({ where: { id: source.id }, data: { revision: { increment: 1 } } });
        expect(await inScope(db, binding, operand, undefined, undefined, 'projects.sources.read')).toBe(false);
        // A signed setup root names no Environment of its own.
        const setup = { ...binding, actionId: 'machines.setup.apply', environmentId: undefined, deploymentPreparationAdmission:
            DeploymentPreparationAdmissionV1Schema.parse({ operation: 'setup', deployments: [],
                catalogSources: [{ machineId: f.payload.machineId, source: { id: source.id } }] }) };
        expect(await inScope(db, setup, operand, undefined, undefined, 'projects.sources.read', f.payload.machineId)).toBe(true);
        expect(await inScope(db, setup, operand, undefined, undefined, 'projects.sources.read', 'another-machine')).toBe(false);
    });

    it('keeps preview inventory and allocated Create receipts at the scope owner', async () => {
        const f = await admittedTeamDelivery();
        const { isDeploymentReadOperandInAdmittedScopeInTx: inScope } = await import('./deploymentPreparationAuthorization');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const create = { ...f.authorization.binding, actionId: 'deployments.environments.create', deploymentNativeAdmission: undefined,
            deploymentPreparationAdmission: DeploymentPreparationAdmissionV1Schema.parse({ operation: 'create', mode: 'apply',
                source: { id: row.projectSourceId }, requestKey: 'not-allocated', protection: 'nonProduction', purpose: 'preview',
                deployerMode: 'managers', copyFrom: { environmentId: row.id, expectedRevision: row.revision },
                preview: { templateEnvironmentId: row.id, expectedTemplateRevision: row.revision, pullRequestId: '17', runtimeTargetLinkId: f.payload.targetLinkId } }) };
        const inventory = { serverId, projectSourceId: row.projectSourceId, previewRepositoryId: row.projectSourceId, previewTemplateEnvironmentId: row.id, previewPullRequestIds: ['17'] };
        expect(await inScope(db, create, inventory, undefined, undefined, 'deployments.environments.list')).toBe(true);
        expect(await inScope(db, create, { ...inventory, previewPullRequestIds: ['18'] }, undefined, undefined,
            'deployments.environments.list')).toBe(false);
        expect(await inScope(db, create, { serverId, environmentId: row.id }, undefined, undefined, 'deployments.receipts.list')).toBe(false);
        expect(await inScope(db, create, { serverId, environmentId: row.id }, undefined, undefined,
            'deployments.environments.get')).toBe(true);
        expect(await inScope(db, create, { serverId, environmentId: row.id }, undefined, undefined,
            'deployments.environments.get', undefined, true)).toBe(false);
    });

    it('delivers runtime grants to a plugin scalar placement without native member rows', async () => {
        const fixture = await admittedTeamDelivery('plain', true, undefined, 'plugin');
        expect(await inTx(tx => readEnvironmentSecretLaunchAdmissionInTx(tx, fixture.requester.id, fixture.payload)))
            .toMatchObject({ ok: true, grants: [fixture.grant] });
    });

    it('opens the managed database picker batch only for live data links in the admitted Environment', async () => {
        const fixture = await admittedTeamDelivery('plain');
        const machine = await ownInstalledMachine(fixture.requester.id);
        await db.machine.update({ where: { id: machine.machineId }, data: { active: true } });
        await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: fixture.team.id, accessLevel: 'view',
            createdByAccountId: fixture.requester.id }), machineId: machine.machineId } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: fixture.requester.id,
            machineId: machine.machineId, principal: { kind: 'account', accountId: fixture.owner.id }, level: 'admin' })))
            .toMatchObject({ kind: 'saved' });
        const environment = await db.deploymentEnvironment.update({ where: { id: fixture.payload.environmentId },
            data: { controllerMachineId: machine.machineId } });
        const environmentAddress = { serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id };
        const linkArtifacts = [];
        let revision = environment.revision;
        for (const localId of ['postgresql', 'mysql'] as const) {
            const content = await fixture.artifact('deployment-target-link.v1');
            const linked = await inTx(tx => linkDeploymentTargetInTx(tx, fixture.owner.id, { serverId,
                environmentId: environment.id, expectedRevision: revision, role: 'data', machines: [], targetKind: `railway-${localId}`,
                source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.railway-data', localId } },
                machineId: machine.machineId, installationId: machine.installationId, requestKey: crypto.randomUUID(), ...content }));
            if (!linked.ok) throw new Error(linked.error);
            revision = linked.revision;
            linkArtifacts.push(content.contentArtifactId);
        }
        const otherContent = await fixture.artifact('deployment-environment.v1', fixture.content);
        const otherEnvironment = await inTx(tx => createDeploymentEnvironmentInTx(tx, fixture.owner.id, {
            serverId, projectSourceId: environment.projectSourceId, requestKey: crypto.randomUUID(),
            controllerMachineId: machine.machineId, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...otherContent,
        }));
        if (!otherEnvironment.ok) throw new Error(otherEnvironment.error);
        const otherData = await fixture.artifact('deployment-target-link.v1');
        const otherLink = await inTx(tx => linkDeploymentTargetInTx(tx, fixture.owner.id, { serverId,
            environmentId: otherEnvironment.environmentId, expectedRevision: otherEnvironment.revision, role: 'data', machines: [],
            targetKind: 'railway-postgresql', source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.railway-data', localId: 'postgresql' } },
            machineId: machine.machineId, installationId: machine.installationId, requestKey: crypto.randomUUID(), ...otherData }));
        if (!otherLink.ok) throw new Error(otherLink.error);
        const action = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!;
        const actionId = ACTION_INVOKE_ACTION_ID_V1;
        const input = { action, input: { scope: { kind: 'environment' as const, environment: environmentAddress } } };
        const target = { kind: 'machine' as const, machineId: machine.machineId };
        const requestId = crypto.randomUUID();
        const envelope = { v: 1 as const, requestId, target, input };
        const root = await auth.mintExternalActionExecutionAuthorization({ accountId: fixture.requester.id, serverIdentityId: serverId,
            authentication: { kind: 'account', tokenEpoch: fixture.requester.tokenEpoch }, actionId, machineId: machine.machineId,
            target, requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input) });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const batch = (artifactIds: string[]) => {
                const url = '/v1/artifacts/read';
                const payload = { artifactIds };
                return app.inject({ method: 'POST', url, payload, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
                        effectActionId: actionId, target, installationId: machine.installationId, requestId, method: 'POST',
                        path: url, body: payload, privateKey: machine.keys.secretKey }),
                } });
            };
            const allowed = await batch(linkArtifacts);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ items: linkArtifacts.map(artifactId => ({ artifactId, ok: true })) });
            const mixed = await batch([linkArtifacts[0]!, otherData.contentArtifactId]);
            expect(mixed.statusCode).toBe(401);
        }, { authentication: 'real' });
    });


    it('prepares a managed data-only binding for a reviewed terminal root on the controller', async () => {
        const f = await admittedTeamDelivery('plain', true, undefined, 'plugin');
        const row = await db.deploymentEnvironment.update({ where: { id: f.payload.environmentId },
            data: { runtimeTargetLinkId: null, buildMachineId: null } });
        const content = await f.artifact('deployment-target-link.v1');
        const linked = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { serverId,
            environmentId: row.id, expectedRevision: row.revision, role: 'data', machines: [],
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } },
            machineId: f.controller.machineId, installationId: f.controller.installationId,
            targetKind: 'neon', requestKey: crypto.randomUUID(), ...content }));
        if (!linked.ok) throw new Error(linked.error);
        const actionId = 'deployments.bindings.set';
        const input = { serverId, environmentId: row.id, expectedRevision: linked.revision,
            set: [{ purpose: 'dataRole', targetLinkId: linked.targetLinkId, role: 'readOnlyPassword',
                source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(f.resourceId), resourceRevision: f.resourceRevision } }],
            remove: [] };
        const body = { kind: 'clientBindings', serverId, environmentId: row.id,
            expectedRevision: linked.revision, dataRoleTargetLinkIds: [linked.targetLinkId] };
        const url = `/v1/deployments/environments/${row.id}/secret-launch-admission`;
        const token = await auth.createToken(f.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const signedPreparation = async (signer = f.controller) => {
            const target = { kind: 'machine' as const, machineId: signer.machineId };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: f.owner.id, serverIdentityId: serverId,
                authentication: { kind: 'terminal', tokenEpoch: f.owner.tokenEpoch }, actionId, machineId: signer.machineId,
                target, requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
            return (payload = body) => ({ method: 'POST' as const, url, payload, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target, installationId: signer.installationId, requestId: envelope.requestId,
                    method: 'POST', path: url, body: payload, privateKey: signer.keys.secretKey }),
            } });
        };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const signed = await signedPreparation();
            const prepared = await app.inject(signed());
            expect(prepared.statusCode, prepared.body).toBe(200);
            expect(prepared.json()).toMatchObject({ ok: true, bindingPreparation: {
                runtimeInstallations: [], controllerInstallation: { machineId: f.controller.machineId,
                    installationId: f.controller.installationId },
            } });
            const unsigned = await app.inject({ method: 'POST', url, payload: body, headers: { authorization: `Bearer ${token}` } });
            expect(unsigned.statusCode).toBe(403);
            const wrongMachine = await signedPreparation({ machineId: f.payload.machineId,
                installationId: f.payload.installationId, keys: f.keys });
            expect((await app.inject(wrongMachine())).statusCode).toBe(403);
            const otherLink = await app.inject(signed({ ...body, dataRoleTargetLinkIds: [f.payload.targetLinkId] }));
            expect(otherLink.statusCode).toBe(403);
            const stale = await app.inject(signed({ ...body, expectedRevision: linked.revision - 1 }));
            expect(stale.statusCode).toBe(409);
            await db.teamMembership.deleteMany({ where: { teamId: f.team.id, accountId: f.owner.id } });
            expect((await app.inject(signed())).statusCode).toBe(404);
        }, { authentication: 'real' });
    });

    it('prepares variables for a person\'s Session on another person\'s computer, with the sign-in the Home made for it', async () => {
        const f = await admittedTeamDelivery('plain', true, undefined, 'plugin');
        // Only a build computer is left, so there is no runtime target to name.
        const row = await db.deploymentEnvironment.update({ where: { id: f.payload.environmentId }, data: { runtimeTargetLinkId: null } });
        const session = await db.session.create({ data: { accountId: f.owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: f.owner.id, machineId: f.controller.machineId, sessionId: session.id, data: 'opaque-access-key' } });
        const actionId = 'deployments.bindings.set';
        const input = { serverId, environmentId: row.id, expectedRevision: row.revision, set: [], remove: [] };
        const body = { kind: 'clientBindings', serverId, environmentId: row.id, expectedRevision: row.revision };
        const url = `/v1/deployments/environments/${row.id}/secret-launch-admission`;
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); registerAccountSignInRoutes(app); }, async app => {
            const post = (token: string, path: string, payload: object) =>
                app.inject({ method: 'POST', url: path, payload, headers: { authorization: `Bearer ${token}` } });
            const person = await auth.createToken(f.owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const made = await post(person, ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, { machineId: f.controller.machineId });
            expect(made.statusCode, made.body).toBe(200);
            const { token: sessionSignIn } = AccountSignInForOtherComputerOutputSchema.parse(made.json());
            const signed = async (token: string, fromSession: boolean) => {
                const signIn = await auth.verifyToken(token);
                if (signIn?.authTokenKind !== 'account' && signIn?.authTokenKind !== 'terminal') throw new Error('Expected a person\'s sign-in');
                const target = { kind: 'machine' as const, machineId: f.controller.machineId };
                const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
                const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: f.owner.id, serverIdentityId: serverId,
                    authentication: { kind: signIn.authTokenKind, tokenEpoch: f.owner.tokenEpoch }, actionId, machineId: target.machineId,
                    target, requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    ...(fromSession ? { sessionActionOrigin: { v: 1 as const, sourceTurnId: 'turn', callerPermissionMode: null, requestId: envelope.requestId,
                        caller: { kind: 'session' as const, sessionId: session.id, starterDepth: 0, turnDepth: 0 } },
                    sessionActionSource: { machineId: target.machineId, installationId: f.controller.installationId } } : {}),
                }, { input, resolveCurrentSessionMachine: async () => target.machineId });
                return app.inject({ method: 'POST', url, payload: body, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId: actionId, target, installationId: f.controller.installationId, requestId: envelope.requestId,
                        method: 'POST', path: url, body, privateKey: f.controller.keys.secretKey }),
                } });
            };
            const status = async (response: ReturnType<typeof signed>) => (await response).statusCode;
            expect({
                appSession: await status(signed(person, true)),
                otherComputerSession: await status(signed(sessionSignIn, true)),
                otherComputerWithoutSession: await status(signed(sessionSignIn, false)),
                otherComputerUnsigned: (await post(sessionSignIn, url, body)).statusCode,
            }).toEqual({ appSession: 200, otherComputerSession: 200, otherComputerWithoutSession: 403, otherComputerUnsigned: 403 });
            const prepared = await signed(sessionSignIn, true);
            expect(prepared.json()).toMatchObject({ ok: true, bindingPreparation: {
                runtimeInstallations: [], buildInstallation: { machineId: f.payload.machineId, installationId: f.payload.installationId },
            } });
        }, { authentication: 'real' });
    });

    it('delivers a managed data-role grant through its exact signed semantic scope', async () => {
        const f = await admittedTeamDelivery('plain', true, undefined, 'plugin');
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: f.team.id, accountId: f.requester.id } },
            data: { role: 'member' } });
        const runtime = await db.deploymentEnvironment.update({ where: { id: f.payload.environmentId },
            data: { dataEditorMode: 'managers' } });
        const grant = { ...f.grant, machineId: f.controller.machineId, installationId: f.controller.installationId };
        await inTx(tx => syncEnvironmentSecretGrantsInTx(tx, { environmentId: runtime.id,
            issuer: { homeId: serverId, accountId: f.owner.id }, grants: [grant] }));
        const action = { pluginId: 'acme.daemon-runtime', localId: 'query-read' };
        const dataContent = await f.artifact('deployment-target-link.v1');
        const data = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { serverId,
            environmentId: runtime.id, expectedRevision: runtime.revision,
            source: { kind: 'plugin', contribution: { pluginId: action.pluginId, localId: 'database' } },
            targetKind: 'neon', machineId: f.controller.machineId, installationId: f.controller.installationId, machines: [],
            role: 'data', requestKey: crypto.randomUUID(), ...dataContent }));
        if (!data.ok) throw new Error(data.error);
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: data.targetLinkId } });
        const target = { kind: 'machine' as const, machineId: f.controller.machineId };
        const semanticAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        if (!semanticAction) throw new Error('The canonical database Action has a qualified identity');
        const databaseTarget = { kind: 'managed_deployment' as const, environment: { serverId,
            projectSourceId: row.projectSourceId, environmentId: row.id }, targetLinkId: link.id,
            contribution: { pluginId: action.pluginId, contributionId: 'database' },
            platformProjectId: 'project', branchId: 'branch', database: 'managed' };
        const semanticInput = { action: semanticAction, input: { operation: 'statement.run', mode: 'read',
            target: databaseTarget, statement: { sql: 'SELECT 1', parameters: [] } } };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target,
            input: semanticInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: f.requester.id,
            serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch },
            actionId: 'action.invoke', machineId: f.controller.machineId, target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', envelope.input) });
        const body = { serverId, environmentId: row.id, targetLinkId: link.id,
            machineId: f.controller.machineId, installationId: f.controller.installationId,
            materialization: { kind: 'dataRole' as const, expectedRevision: row.revision, targetLinkId: link.id } };
        const url = `/v1/deployments/environments/${encodeURIComponent(body.environmentId)}/secret-launch-admission`;
        await withAuthenticatedTestApp(app => registerDeploymentRoutes(app), async app => {
            const launch = async (current: EnvironmentSecretLaunchAdmissionBodyV1, privateKey = f.controller.keys.secretKey,
                authorizationToken = authorization.token, requestId = envelope.requestId) => {
                const payload = { ...current, proof: signMachineInstallationProof({ payload: { version: 1, accountId: f.requester.id,
                    machineId: current.machineId, installationId: current.installationId,
                    deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(current) } }, privateKey }) };
                return app.inject({ method: 'POST', url, payload, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorizationToken,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'action.invoke',
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken,
                    effectActionId: 'action.invoke', target, installationId: current.installationId, requestId,
                    method: 'POST', path: url, body: payload, privateKey }),
                } });
            };
            const result = await launch(body);
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toEqual({ ok: true, grants: [grant] });
            const writeBody = { ...body, materialization: { ...body.materialization, role: 'write' as const } };
            const refused = await launch(writeBody);
            expect(refused.statusCode, refused.body).toBe(401);
            const writeEnvelope = { ...envelope, requestId: crypto.randomUUID(), input: { action: semanticAction,
                input: { operation: 'statement.run', mode: 'write', target: databaseTarget,
                    executionMode: 'transaction', statements: [{ sql: 'UPDATE selected SET value=$1',
                        parameters: [{ type: 'text', value: 'private-write-value' }] }] } } };
            await db.teamMembership.update({ where: { teamId_accountId: { teamId: f.team.id, accountId: f.requester.id } },
                data: { role: 'admin' } });
            const writeAuthorization = await auth.mintExternalActionExecutionAuthorization({ accountId: f.requester.id,
                serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch },
                actionId: 'action.invoke', machineId: f.controller.machineId, target, requestId: writeEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(writeEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', writeEnvelope.input) });
            const delivered = await launch(writeBody, f.controller.keys.secretKey, writeAuthorization.token, writeEnvelope.requestId);
            expect(delivered.statusCode, delivered.body).toBe(200);
            expect(delivered.json()).toEqual({ ok: true, grants: [grant] });
            expect(JSON.stringify(projectDeploymentReadAdmissionV1('action.invoke', writeEnvelope.input)))
                .not.toContain('private-write-value');

            const crossArm = await launch({ ...body, materialization: { kind: 'dataRole', expectedRevision: row.revision,
                deploymentId: f.receipt.deploymentId, service: 'neon' } });
            expect(crossArm.statusCode, crossArm.body).toBe(401);
            const wrongController = await launch({ ...body, machineId: f.payload.machineId, installationId: f.payload.installationId }, f.keys.secretKey);
            expect(wrongController.statusCode, wrongController.body).toBe(401);
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { detachedAt: new Date() } });
            const stale = await launch(body);
            expect(stale.statusCode, stale.body).toBe(403);
            expect(stale.json()).toEqual({ ok: false, error: 'deployment_access_denied' });
        }, { authentication: 'real' });
        await db.deploymentTargetLink.update({ where: { id: link.id }, data: { detachedAt: null } });
        const mismatchEnvelope = { ...envelope, requestId: crypto.randomUUID(), input: { ...semanticInput, input: { ...semanticInput.input, target: { ...databaseTarget,
                contribution: { ...databaseTarget.contribution, pluginId: 'other.plugin' } } } } };
        await expect(auth.mintExternalActionExecutionAuthorization({ accountId: f.requester.id, serverIdentityId: serverId,
            authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch }, actionId: 'action.invoke',
            machineId: f.controller.machineId, target, requestId: mismatchEnvelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mismatchEnvelope),
            deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', mismatchEnvelope.input) })).rejects.toMatchObject({ code: 'credential_scope_denied' });
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: f.team.id, accountId: f.requester.id } } });
        const withdrawnEnvelope = { ...envelope, requestId: crypto.randomUUID() };
        await expect(auth.mintExternalActionExecutionAuthorization({ accountId: f.requester.id, serverIdentityId: serverId,
            authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch }, actionId: 'action.invoke',
            machineId: f.controller.machineId, target, requestId: withdrawnEnvelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(withdrawnEnvelope),
            deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', withdrawnEnvelope.input) })).rejects.toMatchObject({ code: 'credential_scope_denied' });
    });

    it('admits a fresh managed database write after unlinking its runtime and a sibling database', async () => {
        const f = await admittedTeamDelivery('plain', false, undefined, 'host', undefined, undefined, true);
        const { environmentId, machineId, installationId } = f.payload;
        const receipt = await db.deployment.findUniqueOrThrow({ where: { id: f.receipt.deploymentId } });
        const stopped = await inTx(tx => requestCancelDeploymentInTx(tx, f.owner.id, { serverId, environmentId,
            deploymentId: receipt.id, expectedReceiptRevision: receipt.revision }));
        expect(stopped).toMatchObject({ ok: true, state: 'cancelled' });
        const runtime = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.payload.targetLinkId } });
        const environment = await db.deploymentEnvironment.update({ where: { id: environmentId },
            data: { dataEditorMode: 'managers', buildMachineId: null } });
        const contribution = { pluginId: 'acme.daemon-runtime', localId: 'database' };
        const linkDatabase = async (expectedRevision: number, placed: boolean) => {
            const content = await f.artifact('deployment-target-link.v1');
            const linked = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { serverId, environmentId,
                expectedRevision, role: 'data', source: { kind: 'plugin', contribution }, targetKind: 'neon',
                ...(placed ? { machineId, installationId } : {}), machines: [], requestKey: crypto.randomUUID(), ...content }));
            if (!linked.ok) throw new Error(JSON.stringify(linked));
            const credential = await f.createCredential();
            return { linked, grant: { ...f.grant, resourceId: credential.resourceId, resourceRevision: credential.resourceRevision } };
        };
        const survivor = await linkDatabase(environment.revision, false);
        const sibling = await linkDatabase(survivor.linked.revision, true);
        const secret = (grant: typeof f.grant) => ({ kind: 'secret' as const,
            ref: formatSharedSavedSecretRefV1(grant.resourceId), resourceRevision: grant.resourceRevision });
        const definition = DeploymentEnvironmentContentV1Schema.parse({ ...f.content, bindings: [
            { purpose: 'variable', name: 'TOKEN', phase: 'runtime', grantRef: crypto.randomUUID(), source: secret(f.grant) },
            ...[survivor, sibling].map(({ linked, grant }) => ({ purpose: 'dataRole', targetLinkId: linked.targetLinkId,
                role: 'write', source: secret(grant) })),
        ] });
        const content = await f.artifact('deployment-environment.v1', definition);
        const bound = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, f.owner.id, { serverId, environmentId,
            expectedRevision: sibling.linked.revision, ...content, grants: [f.grant, survivor.grant, sibling.grant],
            referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(definition.bindings) }));
        if (!bound.ok) throw new Error(JSON.stringify(bound));
        const target = { kind: 'machine' as const, machineId };
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        if (!action) throw new Error('Expected the canonical database Action identity');
        const targetLinkId = survivor.linked.targetLinkId;
        const databaseTarget = { kind: 'managed_deployment' as const, environment: { serverId,
            projectSourceId: environment.projectSourceId, environmentId }, targetLinkId,
            contribution: { pluginId: contribution.pluginId, contributionId: contribution.localId },
            platformProjectId: 'project', branchId: 'branch', database: 'managed' };
        const input = { action, input: { operation: 'statement.run', mode: 'write', target: databaseTarget,
            executionMode: 'transaction', statements: [{ sql: 'UPDATE selected SET value = 1', parameters: [] }] } };
        const url = `/v1/deployments/environments/${environmentId}/secret-launch-admission`;
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const launchWrite = async (expectedRevision: number) => {
                const requestId = crypto.randomUUID();
                const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: f.owner.id,
                    serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
                    actionId: 'action.invoke', machineId, target, requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', input) });
                const body = { serverId, environmentId, targetLinkId, machineId, installationId,
                    materialization: { kind: 'dataRole' as const, expectedRevision, targetLinkId, role: 'write' as const } };
                const payload = { ...body, proof: signMachineInstallationProof({ payload: { version: 1, accountId: f.owner.id,
                    machineId, installationId, deploymentSecretLaunch: {
                        requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body),
                    } }, privateKey: f.keys.secretKey }) };
                const response = await app.inject({ method: 'POST', url, payload, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'action.invoke',
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId: 'action.invoke', target, installationId, requestId, method: 'POST', path: url,
                        body: payload, privateKey: f.keys.secretKey }),
                } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const unlink = (expectedRevision: number, link: { id: string; revision: number }) =>
                inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { serverId, environmentId, expectedRevision,
                    targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
                    detachKeepRunning: true, requestKey: crypto.randomUUID() }));
            expect(await launchWrite(bound.revision)).toMatchObject({
                ok: true, grants: expect.arrayContaining([f.grant, survivor.grant, sibling.grant]),
            });
            const detached = await unlink(bound.revision, runtime);
            if (!detached.ok) throw new Error(JSON.stringify(detached));
            const afterRuntime = await launchWrite(detached.revision);
            expect(afterRuntime.grants).toEqual(expect.arrayContaining([survivor.grant, sibling.grant]));
            expect(afterRuntime.grants).toHaveLength(2);
            const unlinked = await unlink(detached.revision, { id: sibling.linked.targetLinkId, revision: sibling.linked.targetLinkRevision });
            if (!unlinked.ok) throw new Error(JSON.stringify(unlinked));
            expect(await launchWrite(unlinked.revision)).toEqual({ ok: true, grants: [survivor.grant] });
        }, { authentication: 'real' });
    });

    it.skipIf(!nativePostgresqlAvailable)('composes semantic Neon statements through a real Home socket, installed P42 identity and database role', async () => {
        await withTempDir('happier-managed-query-home-', async homeDir => {
            const environment = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
            const lifetime = new AbortController();
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            const sockets = new SocketServer(app.server, { path: '/v1/updates' });
            let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> | undefined;
            let kit: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
            let serviceOwners: ReturnType<typeof createProductionPluginInvocationServiceOwners> | undefined;
            let postgres: Awaited<ReturnType<typeof createNativePostgresqlFixture>> | undefined;
            try {
                environment.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: serverId });
                reloadConfiguration();
                accountRoutes(app); artifactsRoutes(app); featuresRoutes(app); registerDeploymentRoutes(app);
                const origin = await app.listen({ host: '127.0.0.1', port: 0 });
                environment.patch({ HAPPIER_SERVER_URL: origin });
                reloadConfiguration();
                await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: origin });

                // The host reads this isolated on-disk identity; neither the reader nor
                // the server transport receives a fixture identity or secret callback.
                const installation = await readOrCreateInstallationIdentity();
                const installationMlDsa65PublicKey = deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installation.privateKey, 'base64url'));
                const installationXWingPublicKey = await xWingPublicKeyFromSeed(await readOrCreateInstallationXWingSeed(installation));
                const [certificateFile, keyFile] = [join(homeDir, 'postgres.crt'), join(homeDir, 'postgres.key')];
                execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
                    '-out', certificateFile, '-keyout', keyFile], { stdio: 'pipe' });
                const [certificate, key] = await Promise.all([readFile(certificateFile, 'utf8'), readFile(keyFile, 'utf8')]);
                postgres = await createNativePostgresqlFixture(join(homeDir, 'postgres'), undefined, { certificate, key });
                await postgres.execute('CREATE DATABASE neondb');
                await postgres.execute(`CREATE ROLE happier_ro LOGIN PASSWORD '${readRolePassword}';
                    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
                    CREATE TABLE query_fixture (value text); INSERT INTO query_fixture VALUES ('original');
                    GRANT SELECT ON query_fixture TO happier_ro;`, 'neondb');
                const address = `127.0.0.1:${postgres.port}/neondb`;
                const readLogin = `postgresql://happier_ro:${readRolePassword}@${address}`;
                const f = await admittedTeamDelivery('plain', true, undefined, 'host', readLogin);
                await db.machine.update({ where: { id: f.controller.machineId }, data: {
                    installationId: installation.installationId, installationMlDsa65PublicKey, installationXWingPublicKey,
                } });
                const runtime = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
                const pluginManifest = normalizePluginManifestV2(neonEntry.manifest);
                const pluginId = pluginManifest.id;
                const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
                if (!action) throw new Error('Expected the canonical database Action identity');
                const credentialRef = { service: { pluginId, localId: 'neon' }, accountId: 'connected' };
                // The selected Connected Account belongs to the Link's author.
                const credentialPrincipal = { kind: 'account' as const, accountId: f.owner.id, purpose: {
                    consumer: { pluginId, localId: 'database' }, purpose: 'deploy-manage' as const,
                }, target: { kind: 'account' as const, account: credentialRef } };
                const providerIdentity = { providerAccountId: 'org', providerResourceId: 'project', providerEnvironment: 'br-main' };
                const providerEnvironment = { kind: 'native' as const, selection: { branchId: 'br-main' } };
                const targetContent = await f.artifact('deployment-target-link.v1', {
                    credentialPrincipal, providerIdentity, providerEnvironment });
                const data = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { serverId,
                    environmentId: runtime.id, expectedRevision: runtime.revision,
                    source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } },
                    targetKind: 'neon', machineId: f.controller.machineId, installationId: installation.installationId, machines: [],
                    role: 'data', requestKey: crypto.randomUUID(), ...targetContent }));
                if (!data.ok) throw new Error(data.error);
                const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: data.targetLinkId } });
                const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: runtime.id } });
                const definition = DeploymentEnvironmentContentV1Schema.parse({ ...f.content, bindings: [{ purpose: 'dataRole',
                    targetLinkId: link.id, role: 'readOnlyPassword', source: { kind: 'secret',
                        ref: formatSharedSavedSecretRefV1(f.resourceId), resourceRevision: f.resourceRevision } }] });
                const definitionContent = await f.artifact('deployment-environment.v1', definition);
                const grant = await sealMachineSecretGrant({ issuer: { homeId: serverId, accountId: f.owner.id },
                    subject: { v: 1, kind: 'secret', environmentId: row.id,
                    machineId: f.controller.machineId, installationId: installation.installationId,
                    resourceId: f.resourceId, resourceRevision: f.resourceRevision }, installationXWingPublicKey,
                    content: { kind: 'secret', value: readLogin } });
                const bound = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, f.owner.id, { serverId, environmentId: row.id,
                    expectedRevision: row.revision, ...definitionContent, grants: [grant],
                    referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(definition.bindings) }));
                if (!bound.ok) throw new Error(bound.error);
                const current = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: row.id } });
                const databaseTarget = { kind: 'managed_deployment' as const,
                    environment: { serverId, projectSourceId: current.projectSourceId, environmentId: current.id },
                    targetLinkId: link.id, contribution: { pluginId, contributionId: 'database' },
                    platformProjectId: 'project', branchId: 'br-main', database: 'neondb' };
                const query = { operation: 'statement.run' as const, mode: 'read' as const, target: databaseTarget,
                    statement: { sql: 'SELECT value FROM query_fixture', parameters: [] } };
                const target = { kind: 'machine' as const, machineId: f.controller.machineId };
                const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: { action, input: query } };
                const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: f.owner.id,
                    serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
                    actionId: 'action.invoke', machineId: f.controller.machineId, target, requestId: envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', envelope.input) });
                const token = await auth.createToken(f.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
                requester = await admitRequesterAccountActionContext({ authorization, credentials: { token, encryption: null },
                    serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
                    isCurrent: async () => !lifetime.signal.aborted, isCustodyCurrent: async () => !lifetime.signal.aborted,
                    signal: lifetime.signal });
                if (!requester) throw new Error('Expected real requester Account admission');
                const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: requester.authorization,
                    target, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
                    installationId: installation.installationId, privateKey: installation.privateKey,
                    isCurrent: requester.isCurrent, signal: lifetime.signal });
                if (!projected) throw new Error('Expected signed requester HTTP projection');
                const context = { signal: lifetime.signal, externalActionTarget: target,
                    externalActionExecutionAuthorization: projected };
                const host = await createDeploymentTargetRoleAdmissionHost(context, { readCurrentMachineId: () => f.controller.machineId,
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }) });
                if (!host) throw new Error('Expected real deployment query host');
                const revision = 'csr_abcdefghijklmnopqrstuv';
                const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: credentialRef, status: 'connected',
                    authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision,
                    configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null,
                    displayName: 'Selected Neon Account', scopes: [] });
                const descriptor = pluginManifest.contributes.connectedAccountDescriptors.find(entry => entry.id === 'neon');
                const targetDefinition = pluginManifest.contributes.deploymentTargets.find(entry => entry.id === 'database');
                if (!descriptor || !targetDefinition) throw new Error('Expected the declared Neon database and Connected Account');
                const unexpected = async (): Promise<never> => { throw new Error('An admitted statement cannot select or write Accounts'); };
                // Connected Account storage and provider HTTP are external boundaries;
                // Home signatures, selected-target admission and installed P42 opening stay real.
                const purposeOwner = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: f.owner.id,
                    store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
                    selectTarget: unexpected, resolveTarget: createPurposeTargetResolver({ available: true,
                        resolveService: async () => ({ service: credentialRef.service, authentication: descriptor.authentication }),
                        listAccounts: async () => [profile] }), resolveCredentialRevision: async () => revision,
                    materializeAccount: async ({ credentialRevisionBasis }) => {
                        credentialRevisionBasis?.captureCredentialRevision(revision);
                        return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-provider-credential' } };
                    }, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected });
                const requests: HttpRequest[] = [];
                const owners = serviceOwners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} },
                    http: createStablePluginHttpHost({ purposeHost: createConnectedAccountPluginHttpPurposeHost(purposeOwner,
                        { registerRawForRedaction() {} }), adapter: {
                            async request(request: HttpRequest) {
                                requests.push(request);
                                return { status: 200, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify({
                                    endpoints: [{ id: 'ep-main', branch_id: 'br-main', type: 'read_write',
                                        host: 'ep-main.eu-central-1.aws.neon.tech', disabled: false }] })) };
                            },
                            async openWebSocket() { throw new Error('No WebSocket requested'); },
                        } }) });
                // The provider's address resolves to the local TLS server; everything else is the plugin's own runtime.
                const runtimeAtFixture: typeof neonDatabaseRuntime = { ...neonDatabaseRuntime,
                    async readRoleEndpoint(input, invocation) {
                        const selected = await neonDatabaseRuntime.readRoleEndpoint!(input, invocation);
                        expect(selected).toMatchObject({ trust: 'verified',
                            connectionString: 'postgresql://ep-main.eu-central-1.aws.neon.tech/neondb' });
                        return { connectionString: `postgresql://${address}`, trust: 'verified', ca: certificate };
                    } };
                const seed: PluginInvocationServicesSeed = { plugin: { id: databaseWorkbench.manifest.id, version: '0.0.0' },
                    contribution: { id: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1), qualifiedId: DATABASE_STATEMENT_RUN_ACTION_ID_V1 },
                    occurrenceId: 'workbench', correlationId: 'real-home-statement', surface: 'cli', signal: lifetime.signal,
                    approvalContext: { ...context, authority: 'present_user' }, isOccurrenceCurrent: () => true };
                const createServices = createDeploymentDatabasesInvocationServicesForHost({
                    contributes: { deploymentTargets: [{ pluginId, identity: { pluginId, localId: targetDefinition.id },
                        definition: targetDefinition, provenance: 'first_party', source: { kind: 'bundled' },
                        manifestPath: '/fixture/neon/plugin.json', pluginVersion: pluginManifest.version }],
                    activationTargets: [{ pluginId, manifest: pluginManifest, provenance: 'first_party', source: { kind: 'bundled' },
                        manifestPath: '/fixture/neon/plugin.json', daemonEntryPath: null,
                        sourceSpec: { kind: 'path', locator: '/fixture/neon', trustPolicy: 'local_trusted', installPolicy: 'link' } }] },
                    targetRegistrations: [{ pluginId, occurrenceId: 'provider', registration: {
                        family: 'deploymentTargets', localId: targetDefinition.id, value: runtimeAtFixture } }],
                    readHost: async () => ({ ...host, readConnectedAccountPurposes: () => ({ owner: purposeOwner }) }),
                    readCurrentOccurrenceId: () => 'provider', createServices: owners.createServices,
                    resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy });
                const services = createServices(seed, owners.createOrdinaryServiceBinding(seed.occurrenceId, seed.correlationId));
                kit = await createPluginTestkit({ manifest: databaseWorkbench.manifest, module: databaseWorkbench,
                    services: { deploymentDatabases: services.deploymentDatabases } });
                const invoke = (sql: string) => kit!.invokeAction(databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
                    { ...query, statement: { sql, parameters: [] } }, { surface: 'cli', authority: 'present_user' });
                await expect(invoke(query.statement.sql)).resolves.toMatchObject({ ok: true,
                    results: [{ columns: [{ name: 'value' }], rows: [{ cells: [{ type: 'text', value: 'original' }] }],
                        completeness: { complete: true } }] });
                await expect(invoke("INSERT INTO query_fixture VALUES ('changed')")).resolves.toMatchObject({
                    ok: false, status: 'failed', code: 'database_engine_error', cause: { source: 'engine', code: '25006' } });
                expect((await postgres.execute('SELECT value FROM query_fixture', 'neondb')).stdout).toMatch(/original\s+\(1 row\)/u);
                expect(requests.length).toBeGreaterThan(0);
            } finally {
                lifetime.abort(); await kit?.dispose(); await serviceOwners?.dispose(); await requester?.dispose();
                await postgres?.close();
                await new Promise<void>(resolve => sockets.close(() => resolve()));
                await app.close(); environment.restore(); reloadConfiguration();
            }
        });
    });

    it('opens the app-approved PostgreSQL read role after deployment through signed installed custody', async () => {
        await withTempDir('happier-own-server-query-home-', async homeDir => {
            const environment = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            const sockets = new SocketServer(app.server, { path: '/v1/updates' });
            const lifetime = new AbortController();
            let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> | undefined;
            try {
                environment.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: serverId });
                reloadConfiguration();
                accountRoutes(app); artifactsRoutes(app); featuresRoutes(app); registerDeploymentRoutes(app); registerExternalActionRoutes(app);
                const origin = await app.listen({ host: '127.0.0.1', port: 0 });
                environment.patch({ HAPPIER_SERVER_URL: origin });
                reloadConfiguration();
                await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: origin });
                const installedIdentity = await readOrCreateInstallationIdentity();
                const fixture = await admittedTeamDelivery('plain', false, undefined, 'host', readRolePassword, installedIdentity);
                const { machineId, installationId, environmentId, targetLinkId } = fixture.payload;
                const { deploymentId } = fixture.receipt;
                await db.deployment.update({ where: { id: deploymentId }, data: { state: 'succeeded' } });
                await db.deploymentTargetLink.update({ where: { id: targetLinkId }, data: { activeDeploymentId: deploymentId,
                    machines: { updateMany: { where: { machineId, installationId }, data: { state: 'active' } } } } });
                const deployed = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
                const serviceId = 'database';
                // The app writes the read-role binding after the Receipt already exists.
                const definition = DeploymentEnvironmentContentV1Schema.parse({ ...fixture.content, bindings: [{
                    purpose: 'dataRole', service: serviceId, role: 'readOnlyPassword', source: { kind: 'secret',
                        ref: formatSharedSavedSecretRefV1(fixture.resourceId), resourceRevision: fixture.resourceRevision },
                }] });
                const content = await fixture.artifact('deployment-environment.v1', definition);
                const grant = await sealMachineSecretGrant({ issuer: { homeId: serverId, accountId: fixture.owner.id },
                    subject: { v: 1, kind: 'secret', environmentId, machineId, installationId,
                    resourceId: fixture.resourceId, resourceRevision: fixture.resourceRevision },
                    installationXWingPublicKey: await xWingPublicKeyFromSeed(await readOrCreateInstallationXWingSeed(installedIdentity)),
                    content: { kind: 'secret', value: readRolePassword } });
                const bound = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, fixture.owner.id, {
                    serverId, environmentId, expectedRevision: deployed.revision, ...content, grants: [grant],
                    referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(definition.bindings),
                }));
                if (!bound.ok) throw new Error(bound.error);
                expect(bound.revision).toBeGreaterThan(deployed.revision);
                const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
                if (!action) throw new Error('Expected the canonical database Action identity');
                const input = { action, input: DatabaseStatementRunInputV1Schema.parse({ operation: 'statement.run', mode: 'read',
                    target: { kind: 'deployment_service', environment: { serverId, projectSourceId: deployed.projectSourceId,
                        environmentId }, deploymentId, targetLinkId, serviceId, database: 'postgres' },
                    statement: { sql: 'SELECT 1 AS rows_data_176_value', parameters: [] } }) };
                const target = { kind: 'machine' as const, machineId };
                const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
                const actionId = 'action.invoke' as const;
                const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: fixture.owner.id,
                    serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: fixture.owner.tokenEpoch },
                    actionId, machineId, target, requestId: envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input) });
                const token = await auth.createToken(fixture.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
                requester = await admitRequesterAccountActionContext({ authorization, credentials: { token, encryption: null },
                    serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
                    isCurrent: async () => !lifetime.signal.aborted, isCustodyCurrent: async () => !lifetime.signal.aborted,
                    signal: lifetime.signal });
                if (!requester) throw new Error('Expected real requester Account admission');
                const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: requester.authorization,
                    target, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin, installationId,
                    privateKey: installedIdentity.privateKey, isCurrent: requester.isCurrent, signal: lifetime.signal });
                if (!projected) throw new Error('Expected signed requester HTTP projection');
                const machine = await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { accountId: true } });
                expect(machine.accountId).not.toBe(fixture.owner.id);
                const custodian = await auth.createToken(machine.accountId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
                const admitted = await readEnvironmentDataRoleLaunchAdmissionForHost({
                    credentials: { token: custodian, encryption: null }, serverId, serverHttpBaseUrl: origin, machineId, installationId,
                    environmentId, targetLinkId, deploymentId, service: serviceId, expectedRevision: bound.revision, signal: lifetime.signal,
                    context: { signal: lifetime.signal, externalActionTarget: target, externalActionExecutionAuthorization: projected },
                });
                try {
                    expect(admitted.grants).toEqual([grant]);
                } finally { await admitted.release?.(); }
            } finally {
                lifetime.abort();
                await requester?.dispose();
                await new Promise<void>(resolve => sockets.close(() => resolve()));
                await app.close();
                environment.restore();
                reloadConfiguration();
            }
        });
    });

    it.each(['plain', 'e2ee'] as const)('delivers %s installed role custody through exact signed semantic scope', async mode => {
        const f = await admittedTeamDelivery(mode, false, 'postgres');
        const row = await db.deploymentEnvironment.update({ where: { id: f.payload.environmentId },
            data: { dataEditorMode: 'managers' } });
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: f.team.id, accountId: f.requester.id } },
            data: { role: 'member' } });
        const otherEnvironmentContent = await f.artifact('deployment-environment.v1', f.content);
        const other = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.owner.id, { serverId,
            projectSourceId: row.projectSourceId, requestKey: crypto.randomUUID(), controllerMachineId: f.payload.machineId,
            buildMachineId: f.payload.machineId, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            ...otherEnvironmentContent }));
        if (!other.ok) throw new Error(other.error);
        const otherTargetContent = await f.artifact('deployment-target-link.v1');
        const otherTarget = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { serverId,
            environmentId: other.environmentId, expectedRevision: other.revision, targetId: 'own-server', role: 'runtime',
            requestKey: crypto.randomUUID(), machines: [{ machineId: f.payload.machineId, installationId: f.payload.installationId }],
            ...otherTargetContent }));
        if (!otherTarget.ok) throw new Error(otherTarget.error);
        const otherDefinition = DeploymentEnvironmentContentV1Schema.parse({ ...f.content, bindings: [{ purpose: 'dataRole',
            service: 'postgres', role: 'readOnlyPassword', source: { kind: 'secret',
                ref: formatSharedSavedSecretRefV1(f.resourceId), resourceRevision: f.resourceRevision } }] });
        const otherContent = await f.artifact('deployment-environment.v1', otherDefinition);
        const otherGrant = { ...f.grant, environmentId: other.environmentId, sealedContent: storedSeal(f.owner.id, 'other-environment-installed-ciphertext') };
        expect(await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, f.owner.id, { serverId,
            environmentId: other.environmentId, expectedRevision: otherTarget.revision, ...otherContent, grants: [otherGrant],
            referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(otherDefinition.bindings) }))).toMatchObject({ ok: true });
        const deploymentId = f.payload.materialization.kind === 'deployment' ? f.receipt.deploymentId : '';
        await db.deployment.update({ where: { id: deploymentId }, data: { state: 'succeeded' } });
        await db.deploymentTargetLink.update({ where: { id: f.payload.targetLinkId }, data: { activeDeploymentId: deploymentId,
            machines: { updateMany: { where: { machineId: f.payload.machineId, installationId: f.payload.installationId },
                data: { state: 'active' } } } } });
        const actionId = 'action.invoke' as const;
        const input = { serverId, environmentId: row.id, expectedRevision: row.revision, deploymentId,
            targetLinkId: f.payload.targetLinkId, machineId: f.payload.machineId, installationId: f.payload.installationId,
            service: 'postgres', sql: 'SELECT 1', params: {} };
        const target = { kind: 'machine' as const, machineId: input.machineId };
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        if (!action) throw new Error('The canonical database Action has a qualified identity');
        const actionInput = { action, input: { operation: 'statement.run', mode: 'read',
            target: { kind: 'deployment_service', environment: { serverId, projectSourceId: row.projectSourceId,
                environmentId: row.id }, deploymentId, targetLinkId: input.targetLinkId, serviceId: input.service, database: 'postgres' },
            statement: { sql: 'SELECT 1', parameters: [] } } };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: actionInput };
        const admission = projectDeploymentReadAdmissionV1(actionId, actionInput);
        const mint = () => auth.mintExternalActionExecutionAuthorization({ accountId: f.owner.id,
            serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
            actionId, machineId: input.machineId, target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), deploymentReadAdmission: admission });
        const authorization = await mint();
        // The mounted Data page lists the Environment's databases; Home decides that read with the
        // same Environment read admission before any Machine work (the Use carrier relies on it).
        const listAction = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!;
        const databaseEnvironment = { serverId, projectSourceId: row.projectSourceId, environmentId: row.id };
        const mintList = (account: Readonly<{ id: string; tokenEpoch: number }>) => {
            const listInput = { action: listAction, input: { scope: { kind: 'environment' as const, environment: databaseEnvironment } } };
            const listEnvelope = { ...envelope, requestId: crypto.randomUUID(), input: listInput };
            return auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
                serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                actionId, machineId: input.machineId, target, requestId: listEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(listEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, listInput) });
        };
        await expect(mintList(f.requester)).resolves.toMatchObject({ binding: { deploymentReadAdmission: { databaseEnvironment } } });
        const listOutsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await expect(mintList(listOutsider)).rejects.toMatchObject({ code: 'credential_scope_denied' });
        // A reviewed native write spends the same Environment admission with its own write operand.
        const writeInput = { action, input: DatabaseStatementRunInputV1Schema.parse({
            operation: 'statement.run', mode: 'write', target: actionInput.input.target, executionMode: 'transaction',
            statements: [{ sql: 'UPDATE selected SET value=$1', parameters: [{ type: 'text', value: 'w' }] }],
        }) };
        const readAccessAction = parseQualifiedPluginActionId(DATABASE_ACCESS_READ_ACTION_ID_V1)!;
        const readAccessInput = { action: readAccessAction, input: { target: actionInput.input.target } };
        const mintDatabaseAction = (selected: typeof writeInput | typeof readAccessInput, account = f.owner,
            callerAuthority?: 'account_automation') => {
            const actionEnvelope = { ...envelope, requestId: crypto.randomUUID(), input: selected };
            return auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
                serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                actionId, machineId: input.machineId, target, requestId: actionEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(actionEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, selected) }, { callerAuthority });
        };
        const request = (changes: Partial<EnvironmentSecretLaunchAdmissionBodyV1> = {},
            root = authorization, proofAccountId = root.binding.accountId) => {
            const body = { serverId, environmentId: row.id, targetLinkId: input.targetLinkId, machineId: input.machineId,
                installationId: input.installationId, materialization: { kind: 'dataRole' as const,
                    expectedRevision: row.revision, deploymentId, service: input.service }, ...changes };
            const payload = { ...body, proof: signMachineInstallationProof({ payload: { version: 1, accountId: proofAccountId,
                machineId: body.machineId, installationId: body.installationId, deploymentSecretLaunch: {
                    requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } }, privateKey: f.keys.secretKey }) };
            const url = `/v1/deployments/environments/${encodeURIComponent(body.environmentId)}/secret-launch-admission`;
            return { method: 'POST' as const, url, payload, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
                    effectActionId: actionId, target, installationId: input.installationId, requestId: root.binding.requestId,
                    method: 'POST', path: url, body: payload, privateKey: f.keys.secretKey }),
            } };
        };
        const readRequest = (effectActionId: typeof actionId | 'deployments.environments.get' | 'deployments.receipts.get',
            url: string, root = authorization) => ({
            method: 'GET' as const, url, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
                    effectActionId, target, installationId: input.installationId, requestId: root.binding.requestId,
                    method: 'GET', path: url, privateKey: f.keys.secretKey }),
            },
        });
        await withAuthenticatedTestApp(app => { accountRoutes(app); registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const allowed = await app.inject(request());
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toEqual({ ok: true, grants: [f.grant] });
            expect(allowed.body).not.toContain('launch-trims-private-sentinel');
            const otherActor = crypto.randomUUID();
            const wrongProof = request({}, authorization, otherActor);
            const warn = vi.spyOn(serverLog, 'warn');
            try {
                const refused = await app.inject({ ...wrongProof, headers: { ...wrongProof.headers,
                    'x-request-id': 'untrusted-request-header' } });
                expect(refused.statusCode).toBe(403);
                expect(refused.json()).toEqual({ ok: false, error: 'deployment_access_denied' });
                expect(warn.mock.calls).toContainEqual([{ phase: 'deployment.secret_launch.data_role.installation_proof',
                    reason: 'access_denied', requestId: authorization.binding.requestId }]);
                const warnings = JSON.stringify(warn.mock.calls);
                expect(warnings).not.toContain('untrusted-request-header');
                expect(warnings).not.toContain(otherActor);
                expect(warnings).not.toContain(wrongProof.payload.proof.signature);
                expect(warnings).not.toContain(f.grant.sealedContent);
            } finally { warn.mockRestore(); }
            const url = `/v1/deployments/environments/${row.id}?serverId=${serverId}`;
            const write = await mintDatabaseAction(writeInput);
            const admitDatabase = (root: typeof write, operation: 'read' | 'write' = 'write') => {
                const signal = new AbortController().signal;
                const unavailable = () => { throw new Error('Native statement admission does not use a managed provider'); };
                const selected = operation === 'read' ? readAccessAction : action;
                return createDeploymentDatabasesServiceForHost({
                    seed: { plugin: { id: selected.pluginId, version: '0.0.0' },
                        contribution: { id: selected.localId, qualifiedId: operation === 'read' ? DATABASE_ACCESS_READ_ACTION_ID_V1 : DATABASE_STATEMENT_RUN_ACTION_ID_V1 },
                        occurrenceId: 'database', correlationId: root.binding.requestId, surface: 'ui', signal,
                        isOccurrenceCurrent: () => true, approvalContext: { authority: 'present_user', signal,
                            externalActionTarget: target, externalActionExecutionAuthorization: root } },
                    contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
                    createServices: unavailable, resolveInvocationHostPolicy: unavailable,
                    readHost: async () => ({ serverId, machineId: input.machineId, installationId: input.installationId,
                        credentialOwnerAccountId: root.binding.accountId, credentials: { token: 'fixture', encryption: null },
                        serverHttpBaseUrl: 'http://fixture.test', readReceipt: unavailable, async assertCurrent() {},
                        async readEnvironment() {
                            // The receiving host gets real custody-scoped metadata, which carries no editor authority.
                            const response = await app.inject(readRequest(actionId, url, root));
                            expect(response.statusCode).toBe(200);
                            const detail = DeploymentEnvironmentGetResultV1Schema.parse(response.json());
                            if (!detail.ok) throw new Error(detail.error);
                            expect(detail.environment.capabilities.editData).toBe(false);
                            return { environment: detail.environment, targetLinks: [], content: f.content };
                        } }),
                }).admit(operation === 'read' ? { operation: 'describe', target: readAccessInput.input.target } : writeInput.input, operation);
            };
            const token = await auth.createToken(f.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const publicRead = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
            expect(publicRead.json()).toMatchObject({ ok: true, environment: {
                capabilities: { editData: true }, dataEditorMode: 'managers' } });
            await expect(admitDatabase(write)).resolves.toMatchObject({ access: { canRead: true, canWrite: true } });
            const nonEditor = await mintDatabaseAction(writeInput, f.requester);
            await expect(admitDatabase(nonEditor)).rejects.toMatchObject({ code: 'database_not_an_editor' });
            expect((await app.inject(request({}, nonEditor))).statusCode).toBe(401);
            const template = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: other.environmentId } });
            const choose = await inTx(tx => updateDeploymentEnvironmentInTx(tx, f.owner.id, {
                serverId, environmentId: template.id, expectedRevision: template.revision, ...otherContent,
                patch: { dataEditorMode: 'chosen', dataAgentAccess: 'readWriteAsk',
                    dataEditors: [{ kind: 'account', accountId: f.requester.id }] },
            }));
            expect(choose).toMatchObject({ ok: true });
            await db.deploymentEnvironment.update({ where: { id: row.id }, data: {
                purpose: 'preview', previewTemplateEnvironmentId: template.id,
                previewRepositoryId: row.projectSourceId, previewPullRequestId: '17', previewTargetLinkId: otherTarget.targetLinkId,
                dataEditorMode: 'off', dataAgentAccess: 'none',
            } });
            const chosen = await mintDatabaseAction(writeInput, f.requester, 'account_automation');
            const currentTemplate = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: template.id } });
            await expect(admitDatabase(chosen)).resolves.toEqual({ access: { canRead: true, canWrite: true },
                environment: { serverId, environmentId: template.id, revision: currentTemplate.revision } });
            const expectedApproval = { scope: { kind: 'environment', environmentId: row.id, inheritedEnvironmentId: template.id },
                targetApproval: { databaseAgentLevel: 'readWriteAsk' } };
            const approvalInput = { actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: writeInput.input,
                context: { surface: 'mcp' as const, authority: 'account_automation' as const } };
            const readApproval = createDeploymentApprovalScopeResolverV1(async () =>
                (await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })).json());
            await expect(readApproval(approvalInput)).resolves.toEqual(expectedApproval);
            const admittedApproval = createDeploymentApprovalScopeResolverV1(async () => {
                throw new Error('A finite database Action already carries the policy Home admitted');
            });
            await expect(admittedApproval({ ...approvalInput,
                context: { ...approvalInput.context, externalActionExecutionAuthorization: chosen } })).resolves.toEqual(expectedApproval);
            expect((await app.inject(request({}, chosen))).statusCode).toBe(200);
            const revoke = await inTx(tx => updateDeploymentEnvironmentInTx(tx, f.owner.id, {
                serverId, environmentId: template.id, expectedRevision: currentTemplate.revision, ...otherContent,
                patch: { dataEditors: [] },
            }));
            expect(revoke).toMatchObject({ ok: true });
            const nextApply = await mintDatabaseAction(writeInput, f.requester);
            await expect(admitDatabase(nextApply)).rejects.toMatchObject({ code: 'database_not_an_editor' });
            expect((await app.inject(request({}, nextApply))).statusCode).toBe(401);
            expect((await app.inject(request({}, chosen))).statusCode).toBe(200);
            const nextRead = await mintDatabaseAction(readAccessInput, f.requester);
            await expect(admitDatabase(nextRead, 'read')).resolves.toEqual({
                access: { canRead: true, canWrite: false, reason: 'database_not_an_editor' },
                environment: { serverId, environmentId: template.id, revision: currentTemplate.revision + 1 },
            });
            const closedTemplate = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: template.id } });
            expect(await inTx(tx => updateDeploymentEnvironmentInTx(tx, f.owner.id, {
                serverId, environmentId: template.id, expectedRevision: closedTemplate.revision, ...otherContent,
                patch: { dataEditors: [{ kind: 'account', accountId: f.requester.id }], dataAgentAccess: 'none' },
            }))).toMatchObject({ ok: true });
            const deniedAgent = await mintDatabaseAction(writeInput, f.requester, 'account_automation');
            await expect(admitDatabase(deniedAgent)).rejects.toMatchObject({ code: 'database_agent_access_none' });
            expect((await app.inject(request({}, deniedAgent))).statusCode).toBe(401);
            expect((await app.inject(readRequest(actionId, '/v1/account/encryption/currentness', deniedAgent))).statusCode).toBe(200);
            await db.teamMembership.deleteMany({ where: { teamId: f.team.id, accountId: f.owner.id } });
            const authorityReads: string[] = [];
            const stopObserving = observePrismaRequests(db, { before(query) {
                // Source/Account custody remains current; requester membership and credential admission belongs to mint.
                if (query.model && ['TeamMembership', 'ApiToken'].includes(query.model)) authorityReads.push(query.model);
            } });
            try {
                const continued = await app.inject(request());
                expect(continued.statusCode, continued.body).toBe(200);
                expect(continued.json()).toEqual({ ok: true, grants: [f.grant] });
                await expect(admitDatabase(write)).resolves.toMatchObject({ access: { canWrite: true } });
                expect((await app.inject(request({}, write))).statusCode).toBe(200);
                for (const read of [
                    readRequest('deployments.environments.get', `/v1/deployments/environments/${row.id}?serverId=${serverId}`),
                    readRequest('deployments.receipts.get', `/v1/deployments/receipts/${deploymentId}?serverId=${serverId}&environmentId=${row.id}`),
                    readRequest(actionId, `/v1/artifacts/${row.contentArtifactId}`),
                    // The installed role admission host signs its metadata reads with the
                    // admitted root (createDeploymentTargetRoleAdmissionHost), not a sibling.
                    readRequest(actionId, `/v1/deployments/environments/${row.id}?serverId=${serverId}`),
                    readRequest(actionId, `/v1/deployments/receipts/${deploymentId}?serverId=${serverId}&environmentId=${row.id}`),
                ]) {
                    const response = await app.inject(read);
                    expect(response.statusCode, `${read.url}: ${response.body}`).toBe(200);
                    expect(response.json()).toMatchObject(read.url.startsWith('/v1/artifacts/')
                        ? { id: row.contentArtifactId } : { ok: true });
                }
                for (const read of [
                    readRequest('deployments.environments.get', `/v1/deployments/environments/${other.environmentId}?serverId=${serverId}`),
                    readRequest(actionId, `/v1/artifacts/${otherContent.contentArtifactId}`),
                ]) {
                    const refused = await app.inject(read);
                    expect(refused.statusCode, refused.body).toBe(401);
                }
                expect(authorityReads, 'finite signed Query acquisition must not re-admit requester permission').toEqual([]);
            } finally { stopObserving(); }
            await expect(mint()).rejects.toMatchObject({ code: 'credential_scope_denied' });
            await expect(mintDatabaseAction(writeInput)).rejects.toMatchObject({ code: 'credential_scope_denied' });
            for (const changed of [{ environmentId: other.environmentId }, { targetLinkId: crypto.randomUUID() },
                { materialization: { kind: 'dataRole' as const, expectedRevision: row.revision, deploymentId, service: 'neighbor' } },
                { materialization: { kind: 'dataRole' as const, expectedRevision: row.revision, deploymentId: crypto.randomUUID(), service: input.service } }]) {
                const refused = await app.inject(request(changed));
                expect(refused.statusCode, refused.body).toBe(401);
                expect(refused.body).not.toContain(f.grant.sealedContent);
                expect(refused.body).not.toContain(otherGrant.sealedContent);
            }
            await db.deploymentEnvironment.update({ where: { id: row.id }, data: { revision: { increment: 1 } } });
            const continued = await app.inject(request());
            expect(continued.statusCode, continued.body).toBe(200);
            expect(continued.json()).toEqual({ ok: true, grants: [f.grant] });
        }, { authentication: 'real' });
    });

    it('admits a managed provider read Action Environment metadata read for its Environment manager (MANAGED-READ-172)', async () => {
        // The provider-role admission host (createDeploymentTargetRoleAdmissionHost) signs its Environment read
        // with the admitted action.invoke root. A Neon project list carries no database read admission.
        const f = await admittedTeamDelivery('plain');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        // The fixture's controller belongs to a separate custodian; first the manager runs it on their own Machine.
        const machine = await db.machine.findUniqueOrThrow({ where: { id: f.controller.machineId }, select: { accountId: true } });
        await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const actionId = 'action.invoke' as const;
        const service = { pluginId: 'happier.deploy.neon', localId: 'neon' };
        const environmentPath = `/v1/deployments/environments/${row.id}?serverId=${serverId}`;
        // An Environment update preview under this root (an app health check) reads its Project's deployment defaults.
        const defaultsPath = `/v1/projects/${row.projectSourceId}/deployment-defaults?serverId=${serverId}`;
        const token = await auth.createApiToken({ accountId: f.owner.id, tokenId: crypto.randomUUID(),
            label: plainPrivateLabel('Provider read'), grant: API_TOKEN_FULL_GRANT_V1 });
        const tokenPrincipal = await auth.verifyPat(token.token);
        if (!tokenPrincipal.ok) throw new Error('Expected an admitted API token');
        const listInput = { action: parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!, input: { scope: {
            kind: 'environment' as const, environment: { serverId, projectSourceId: row.projectSourceId, environmentId: row.id } } } };
        const read = async (accountId: string, tokenEpoch: number, path = environmentPath,
            signer: Readonly<{ machineId: string; installationId: string; keys: ReturnType<typeof nacl.sign.keyPair> }> = f.controller,
            root?: 'api-token' | 'database-listing') => {
            const target = { kind: 'machine' as const, machineId: signer.machineId };
            const credentialRef = { service, accountId: crypto.randomUUID() };
            const actionInput = root === 'database-listing' ? listInput : { action: { pluginId: 'happier.deploy.neon', localId: 'projects-list-read' }, input: { v: 1, serverId,
                credentialRef, credentialPrincipal: { kind: 'account', accountId, purpose: { consumer: { pluginId: 'happier.deploy.neon',
                    localId: 'projects-list-read' }, purpose: 'deploy-manage' }, target: { kind: 'account', account: credentialRef } },
                providerEnvironment: { kind: 'native', selection: {} }, environmentId: row.id, expectedRevision: row.revision,
                providerAccountId: 'org-fixture' } };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: actionInput };
            const deploymentReadAdmission = projectDeploymentReadAdmissionV1(actionId, actionInput);
            expect(deploymentReadAdmission !== undefined).toBe(root === 'database-listing');
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId, serverIdentityId: serverId,
                ...(root === 'api-token' ? { principalId: tokenPrincipal.principalId, credentialId: tokenPrincipal.credentialId,
                    grant: tokenPrincipal.grant } : { authentication: { kind: 'account' as const, tokenEpoch } }),
                actionId, machineId: target.machineId, target, ...(deploymentReadAdmission ? { deploymentReadAdmission } : {}),
                requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
            { input: actionInput });
            const url = path;
            return { method: 'GET' as const, url, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target, installationId: signer.installationId, requestId: envelope.requestId,
                    method: 'GET', path: url, privateKey: signer.keys.secretKey }),
            } };
        };
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); projectSourceRoutes(app); }, async app => {
            const manager = await app.inject(await read(f.owner.id, f.owner.tokenEpoch));
            expect(manager.statusCode, manager.body).toBe(200);
            expect(manager.json()).toMatchObject({ ok: true, environment: { id: row.id } });
            // The same host then opens the Environment's content Artifact under that root.
            const content = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${row.contentArtifactId}`));
            expect(content.statusCode, content.body).toBe(200);
            // A linked provider read (Read Neon branches) also opens its named target link's content Artifact.
            const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.payload.targetLinkId }, select: { contentArtifactId: true } });
            const linkContent = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${link.contentArtifactId}`));
            expect(linkContent.statusCode, linkContent.body).toBe(200);
            // An outsider's valid root on its own Machine passes the verifier; the route keeps its own access.
            const outsiderMachine = await ownInstalledMachine(outsider.id);
            for (const path of [environmentPath, defaultsPath, `/v1/artifacts/${link.contentArtifactId}`]) {
                const foreign = await app.inject(await read(outsider.id, outsider.tokenEpoch, path, outsiderMachine));
                expect(foreign.statusCode, foreign.body).not.toBe(200);
                expect(foreign.statusCode, foreign.body).not.toBe(401);
            }
            // A foreign custodian that cannot read this Environment itself cannot name it, or its link content, under the requester's root.
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: machine.accountId } });
            for (const path of [environmentPath, `/v1/artifacts/${link.contentArtifactId}`]) {
                const custodian = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, path));
                expect(custodian.statusCode, custodian.body).toBe(401);
            }
            // The manager's sign-in and API token read the Project's saved defaults and their content wherever they read its Environment.
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
            const former = await f.artifact('project-deployment-defaults.v1');
            const current = await f.artifact('project-deployment-defaults.v1');
            await db.projectDeploymentDefaults.create({ data: { projectSourceId: row.projectSourceId, ...former } });
            expect.soft((await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${former.contentArtifactId}`))).statusCode).toBe(200);
            await db.projectDeploymentDefaults.update({ where: { projectSourceId: row.projectSourceId }, data: { revision: 2, ...current } });
            const contentPath = `/v1/artifacts/${current.contentArtifactId}`;
            const statuses: Record<string, Record<string, number>> = {};
            for (const [computer, custodianAccountId] of [['own', f.owner.id], ['teammate', f.requester.id], ['stranger', machine.accountId]] as const) {
                await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: custodianAccountId } });
                for (const root of [undefined, 'api-token'] as const) {
                    const status = async (path: string) => (await app.inject(await read(f.owner.id, f.owner.tokenEpoch, path, f.controller, root))).statusCode;
                    statuses[`${computer} ${root ?? 'sign-in'}`] = { environment: await status(environmentPath), defaults: await status(defaultsPath),
                        content: await status(contentPath) };
                }
            }
            expect(statuses).toEqual({
                'own sign-in': { environment: 200, defaults: 200, content: 200 }, 'own api-token': { environment: 200, defaults: 200, content: 200 },
                'teammate sign-in': { environment: 200, defaults: 200, content: 200 }, 'teammate api-token': { environment: 200, defaults: 200, content: 200 },
                'stranger sign-in': { environment: 401, defaults: 401, content: 401 }, 'stranger api-token': { environment: 401, defaults: 401, content: 401 },
            });
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
            const defaults = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, defaultsPath));
            expect(defaults.json()).toMatchObject({ ok: true, projectSourceId: row.projectSourceId, content: current });
            // Content that the Project no longer names is closed again.
            const replaced = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${former.contentArtifactId}`));
            expect(replaced.statusCode, replaced.body).toBe(401);
            // Another Home's Project stays closed, and a database listing stays inside its Environment.
            const otherHome = await app.inject(await read(f.owner.id, f.owner.tokenEpoch,
                `/v1/projects/${row.projectSourceId}/deployment-defaults?serverId=${crypto.randomUUID()}`));
            expect(otherHome.statusCode, otherHome.body).toBe(401);
            const listed = async (path: string) => (await app.inject(await read(f.owner.id, f.owner.tokenEpoch, path, f.controller, 'database-listing'))).statusCode;
            expect([await listed(environmentPath), await listed(defaultsPath), await listed(contentPath)]).toEqual([200, 401, 401]);
            // Only a live link's content crosses: a detached, then a deleted link no longer names its Environment.
            await db.deploymentTargetLink.update({ where: { id: f.payload.targetLinkId }, data: { detachedAt: new Date() } });
            const detached = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${link.contentArtifactId}`));
            expect(detached.statusCode, detached.body).toBe(401);
            await db.deploymentTargetLink.update({ where: { id: f.payload.targetLinkId }, data: { detachedAt: null, deletedAt: new Date() } });
            const deleted = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${link.contentArtifactId}`));
            expect(deleted.statusCode, deleted.body).toBe(401);
        }, { authentication: 'real' });
    });

    it('admits Environment and live link content reads under action.options.resolve while refusing receipts, unrelated artifacts, and foreign custodians (ODEPLOY-FIX-W3B-VERIF-PURPOSE)', async () => {
        const f = await admittedTeamDelivery('plain');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.payload.targetLinkId }, select: { contentArtifactId: true } });
        const unrelated = await f.artifact('role.v1');
        const machine = await db.machine.findUniqueOrThrow({ where: { id: f.controller.machineId }, select: { accountId: true } });
        await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const actionId = 'action.options.resolve' as const;
        const read = async (accountId: string, tokenEpoch: number, path = `/v1/deployments/environments/${row.id}?serverId=${serverId}`,
            signer: Readonly<{ machineId: string; installationId: string; keys: ReturnType<typeof nacl.sign.keyPair> }> = f.controller) => {
            const target = { kind: 'machine' as const, machineId: signer.machineId };
            const actionInput = { actionId: 'happier.deploy.neon/provision-options-read', fieldPath: 'regionId',
                draftInput: { serverId, environmentId: row.id, expectedRevision: row.revision, providerAccountId: 'org-fixture' } };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: actionInput };
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId, serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch }, actionId, machineId: target.machineId, target,
                requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) });
            return { method: 'GET' as const, url: path, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target, installationId: signer.installationId, requestId: envelope.requestId,
                    method: 'GET', path, privateKey: signer.keys.secretKey }),
            } };
        };
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const envRead = await app.inject(await read(f.owner.id, f.owner.tokenEpoch));
            expect(envRead.statusCode, envRead.body).toBe(200);
            expect(envRead.json()).toMatchObject({ ok: true, environment: { id: row.id } });
            const envContent = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${row.contentArtifactId}`));
            expect(envContent.statusCode, envContent.body).toBe(200);
            const linkContent = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${link.contentArtifactId}`));
            expect(linkContent.statusCode, linkContent.body).toBe(200);
            // Receipt metadata and unrelated non-deployment artifacts must stay refused under action.options.resolve.
            const receiptRead = await app.inject(await read(f.owner.id, f.owner.tokenEpoch,
                `/v1/deployments/environments/${row.id}/deployments/${f.receipt.deploymentId}?serverId=${serverId}`));
            expect(receiptRead.statusCode, receiptRead.body).toBe(401);
            expect(receiptRead.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
            const unrelatedRead = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, `/v1/artifacts/${unrelated.contentArtifactId}`));
            expect(unrelatedRead.statusCode, unrelatedRead.body).toBe(401);
            expect(unrelatedRead.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
            // Outsider's own Machine still hits the route's own access refusal (not 200, not 401).
            const outsiderMachine = await ownInstalledMachine(outsider.id);
            const foreign = await app.inject(await read(outsider.id, outsider.tokenEpoch, `/v1/deployments/environments/${row.id}?serverId=${serverId}`, outsiderMachine));
            expect(foreign.statusCode, foreign.body).not.toBe(200);
            expect(foreign.statusCode, foreign.body).not.toBe(401);
            // Foreign custodian without access to the Environment stays refused with 401 verification_purpose.
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: machine.accountId } });
            const custodian = await app.inject(await read(f.owner.id, f.owner.tokenEpoch));
            expect(custodian.statusCode, custodian.body).toBe(401);
            expect(custodian.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        }, { authentication: 'real' });
    });
    it('opens the active own-server receipt for Workbench target listing under the contributed root', async () => {
        // The Machine-targeted Workbench Action carries the same root through receipt metadata and its content read.
        const f = await admittedTeamDelivery('plain');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const deploymentId = f.receipt.deploymentId;
        const active = await db.deployment.update({ where: { id: deploymentId }, data: { state: 'succeeded' } });
        await db.deploymentTargetLink.update({ where: { id: active.targetLinkId }, data: { activeDeploymentId: deploymentId,
            machines: { updateMany: { where: { machineId: f.controller.machineId, installationId: f.controller.installationId },
                data: { state: 'active' } } } } });
        const history = await db.deployment.create({ data: { ...active, id: crypto.randomUUID(), requestKey: crypto.randomUUID(),
            actionOperationId: crypto.randomUUID(), ...await f.artifact('deployment-receipt.v1') } });
        const artifactPath = (id: string) => `/v1/artifacts/${id}`;
        const machine = await db.machine.findUniqueOrThrow({ where: { id: f.controller.machineId }, select: { accountId: true } });
        await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const actionId = 'action.invoke' as const;
        const action = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1);
        if (!action) throw new Error('The canonical database Action has a qualified identity');
        const receiptPath = (id: string, environmentId?: string) => `/v1/deployments/receipts/${id}?serverId=${serverId}`
            + (environmentId ? `&environmentId=${environmentId}` : '');
        const read = async (accountId: string, tokenEpoch: number, path: string,
            signer: Readonly<{ machineId: string; installationId: string; keys: ReturnType<typeof nacl.sign.keyPair> }> = f.controller) => {
            const target = { kind: 'machine' as const, machineId: signer.machineId };
            const actionInput = { action, input: { scope: { kind: 'environment', environment: { serverId,
                projectSourceId: row.projectSourceId, environmentId: row.id } } } };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: actionInput };
            // The listing names its Environment; Home admits it once and confines these reads to it.
            const deploymentReadAdmission = projectDeploymentReadAdmissionV1(actionId, actionInput);
            expect(deploymentReadAdmission).toMatchObject({ environmentId: row.id });
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId, serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch }, actionId, machineId: target.machineId, target,
                requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                deploymentReadAdmission });
            return { method: 'GET' as const, url: path, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target, installationId: signer.installationId, requestId: envelope.requestId,
                    method: 'GET', path, privateKey: signer.keys.secretKey }),
            } };
        };
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            for (const path of [receiptPath(deploymentId, row.id), receiptPath(deploymentId)]) {
                const manager = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, path));
                expect(manager.statusCode, manager.body).toBe(200);
                expect(manager.json()).toMatchObject({ ok: true });
            }
            const url = artifactPath(active.contentArtifactId);
            const token = await auth.createToken(f.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const bearer = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
            expect(bearer.statusCode, bearer.body).toBe(200);
            const signed = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, url));
            expect(signed.statusCode, signed.body).toBe(200);
            expect(signed.json()).toMatchObject({ id: active.contentArtifactId, bodyVersion: active.contentBodyVersion });
            // The listing's admission binds its Environment's controller, so another Machine is refused at mint.
            const unplacedMachine = await ownInstalledMachine(f.owner.id);
            await expect(read(f.owner.id, f.owner.tokenEpoch, url, unplacedMachine)).rejects.toMatchObject({ code: 'credential_scope_denied' });
            const unrelated = await f.artifact('unrelated.v1');
            for (const id of [history.contentArtifactId, unrelated.contentArtifactId]) {
                const refused = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, artifactPath(id)));
                expect(refused.statusCode, refused.body).toBe(401);
            }
            // An outsider cannot read this Environment, so Home refuses its listing at admission.
            const outsiderMachine = await ownInstalledMachine(outsider.id);
            await expect(read(outsider.id, outsider.tokenEpoch, receiptPath(deploymentId, row.id), outsiderMachine))
                .rejects.toMatchObject({ code: 'credential_scope_denied' });
            // A foreign custodian that cannot read this Environment itself cannot name its receipt under the requester's root.
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: machine.accountId } });
            for (const path of [receiptPath(deploymentId, row.id), receiptPath(deploymentId), url]) {
                const custodian = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, path));
                expect(custodian.statusCode, custodian.body).toBe(401);
            }
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
            // The private investigation projection and a missing receipt remain unavailable.
            for (const path of [`${receiptPath(deploymentId, row.id)}&projection=investigation`, receiptPath(crypto.randomUUID(), row.id)]) {
                const refused = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, path));
                expect(refused.statusCode, refused.body).not.toBe(200);
            }
            await db.deploymentTargetLink.update({ where: { id: active.targetLinkId }, data: { detachedAt: new Date() } });
            const detached = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, url));
            expect(detached.statusCode, detached.body).toBe(401);
        }, { authentication: 'real' });
    });
    it('admits a person-started Workflow Run approval-scope Environment read under its workflow.run.start root (MOVE-WORKFLOW item 10)', async () => {
        // A Run's steps execute with the accepted workflow.run.start authorization as their carrier
        // (buildWorkflowActionContext). Each deployment step's approval scope reads its Environment first.
        const f = await admittedTeamDelivery('plain');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const machine = await db.machine.findUniqueOrThrow({ where: { id: f.controller.machineId }, select: { accountId: true } });
        await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const rootActionId = 'workflow.run.start' as const;
        const read = async (accountId: string, tokenEpoch: number, effectActionId: string,
            path = `/v1/deployments/environments/${row.id}?serverId=${serverId}`,
            signer: Readonly<{ machineId: string; installationId: string; keys: ReturnType<typeof nacl.sign.keyPair> }> = f.controller) => {
            const target = { kind: 'machine' as const, machineId: signer.machineId };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: { workflowId: 'deployment-move' } };
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId, serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch }, actionId: rootActionId, machineId: target.machineId, target,
                requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) });
            return { method: 'GET' as const, url: path, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId, target, installationId: signer.installationId, requestId: envelope.requestId,
                    method: 'GET', path, privateKey: signer.keys.secretKey }),
            } };
        };
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const manager = await app.inject(await read(f.owner.id, f.owner.tokenEpoch, 'deployments.environments.get'));
            expect(manager.statusCode, manager.body).toBe(200);
            expect(manager.json()).toMatchObject({ ok: true, environment: { id: row.id } });
            // The Run root does not widen to other effects or to Environment content.
            expect((await app.inject(await read(f.owner.id, f.owner.tokenEpoch, 'deployments.environments.list',
                `/v1/deployments/environments?serverId=${serverId}`))).statusCode).toBe(401);
            expect((await app.inject(await read(f.owner.id, f.owner.tokenEpoch, 'artifact.get',
                `/v1/artifacts/${row.contentArtifactId}`))).statusCode).toBe(401);
            // An outsider's valid Run root on its own Machine passes the verifier; the route keeps its own access.
            const foreign = await app.inject(await read(outsider.id, outsider.tokenEpoch, 'deployments.environments.get', undefined,
                await ownInstalledMachine(outsider.id)));
            expect(foreign.statusCode, foreign.body).not.toBe(200);
            expect(foreign.statusCode, foreign.body).not.toBe(401);
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: machine.accountId } });
            // Another person's computer may carry the Run, but reads no Environment of the requester.
            expect((await app.inject(await read(f.owner.id, f.owner.tokenEpoch, 'deployments.environments.get'))).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('admits a fixed-Environment deployment.version.start approval-scope read before the Run exists', async () => {
        const f = await admittedTeamDelivery('plain');
        await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
        const target = { kind: 'machine' as const, machineId: f.controller.machineId };
        const input = { workflowId: 'deployment-start-read' };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            accountId: f.owner.id, serverIdentityId: serverId,
            authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
            actionId: 'workflow.run.start', machineId: target.machineId, target,
            requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        }, { input });
        const path = `/v1/deployments/environments/${f.payload.environmentId}?serverId=${serverId}&projection=approvalScope`;
        const headers = {
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'deployment.version.start',
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                authorizationToken: authorization.token, effectActionId: 'deployment.version.start', target,
                installationId: f.controller.installationId, requestId: authorization.binding.requestId,
                method: 'GET', path, privateKey: f.keys.secretKey,
            }),
        };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: path, headers });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ ok: true, environment: { id: f.payload.environmentId,
                projectSourceId: f.projectSourceId, purpose: 'standard' } });
            const foreign = await admittedTeamDelivery('plain');
            const foreignPath = `/v1/deployments/environments/${foreign.payload.environmentId}?serverId=${serverId}&projection=approvalScope`;
            const foreignResponse = await app.inject({ method: 'GET', url: foreignPath, headers: {
                ...headers,
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: 'deployment.version.start', target,
                    installationId: f.controller.installationId, requestId: authorization.binding.requestId,
                    method: 'GET', path: foreignPath, privateKey: f.keys.secretKey,
                }),
            } });
            expect(foreignResponse.statusCode, foreignResponse.body).not.toBe(200);
            expect(foreignResponse.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
        }, { authentication: 'real' });
    });

    it('admits a person-started Workflow Run Machine service step Environment access read under its workflow.run.start root (AUTHZ-FLUSH-176)', async () => {
        // A Run's Machine service and reboot steps (machineResources canReadServiceEnvironments) read the requester's
        // Environment access with the Run's carrier root before disclosing or touching a deployment-owned service.
        const f = await admittedTeamDelivery('plain');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const machine = await db.machine.findUniqueOrThrow({ where: { id: f.controller.machineId }, select: { accountId: true } });
        await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: f.owner.id } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const rootActionId = 'workflow.run.start' as const;
        const path = '/v1/deployments/environments/access';
        const access = async (accountId: string, tokenEpoch: number, body: unknown = { serverId, environmentIds: [row.id] },
            signer: Readonly<{ machineId: string; installationId: string; keys: ReturnType<typeof nacl.sign.keyPair> }> = f.controller) => {
            const target = { kind: 'machine' as const, machineId: signer.machineId };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: { workflowId: 'machine-restart-when-needed' } };
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId, serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch }, actionId: rootActionId, machineId: target.machineId, target,
                requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) });
            return { method: 'POST' as const, url: path, payload: body as Record<string, unknown>, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: rootActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: rootActionId, target, installationId: signer.installationId, requestId: envelope.requestId,
                    method: 'POST', path, body, privateKey: signer.keys.secretKey }),
            } };
        };
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const manager = await app.inject(await access(f.owner.id, f.owner.tokenEpoch));
            expect(manager.statusCode, manager.body).toBe(200);
            expect(manager.json()).toMatchObject({ ok: true, items: [{ environmentId: row.id, read: true }] });
            // Only the access read crosses: another Home's operand is refused at the verifier.
            expect((await app.inject(await access(f.owner.id, f.owner.tokenEpoch,
                { serverId: 'srv_another_home', environmentIds: [row.id] }))).statusCode).toBe(401);
            // An outsider's valid Run root on its own Machine passes the verifier; the route answers its own access only.
            const foreign = await app.inject(await access(outsider.id, outsider.tokenEpoch, undefined, await ownInstalledMachine(outsider.id)));
            expect(foreign.statusCode, foreign.body).not.toBe(401);
            expect(JSON.stringify(foreign.json())).not.toContain('"read":true');
            // A foreign custodian Machine gains no requester read under the requester's Run root.
            await db.machine.update({ where: { id: f.controller.machineId }, data: { accountId: machine.accountId } });
            expect((await app.inject(await access(f.owner.id, f.owner.tokenEpoch))).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('signs and relays terminal person authority only for an unceiled current terminal with an exact database target', async () => {
        const f = await admittedTeamDelivery('plain', false, 'postgres');
        const row = await db.deploymentEnvironment.update({ where: { id: f.payload.environmentId },
            data: { dataEditorMode: 'managers', dataAgentAccess: 'read' } });
        const deploymentId = f.receipt.deploymentId;
        const { targetLinkId, machineId, installationId } = f.payload;
        await db.deployment.update({ where: { id: deploymentId }, data: { state: 'succeeded' } });
        await db.deploymentTargetLink.update({ where: { id: targetLinkId }, data: { activeDeploymentId: deploymentId,
            machines: { updateMany: { where: { machineId, installationId }, data: { state: 'active' } } } } });
        await db.machine.update({ where: { id: machineId }, data: { accountId: f.owner.id, active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const target = { kind: 'machine' as const, machineId };
        const environment = { serverId, projectSourceId: row.projectSourceId, environmentId: row.id };
        const databaseTarget = { kind: 'deployment_service' as const, environment, deploymentId,
            targetLinkId, serviceId: 'postgres', database: 'postgres' };
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        const listAction = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1);
        if (!action || !listAction) throw new Error('Expected the canonical database Action identities');
        const statement = { action, input: { operation: 'statement.run', mode: 'read', target: databaseTarget,
            statement: { sql: 'SELECT 1', parameters: [] } } };
        const write = { action, input: { operation: 'statement.run', mode: 'write', target: databaseTarget,
            executionMode: 'transaction', statements: [{ sql: 'UPDATE selected SET value = 2', parameters: [] }] } };
        const list = { action: listAction, input: { scope: { kind: 'environment', environment } } };
        const terminal = await auth.createToken(f.owner.id, undefined, { signIn: { none: 'readiness' },
            kind: 'terminal', authority: 'account_automation' });
        const account = await auth.createToken(f.owner.id, undefined, { signIn: { none: 'readiness' },
            kind: 'account', authority: 'present_user' });
        const predecessor = await createReleasedTokenGenerator({ service: 'handy', seed: process.env.HANDY_MASTER_SECRET! });
        const legacyTerminal = await predecessor.new({ user: f.owner.id, extras: { session: 'paired-request' } });
        expect(await auth.verifyTokenForRoute(legacyTerminal)).toMatchObject({
            userId: f.owner.id, authTokenKind: 'terminal', legacy: true });

        const forwarded: unknown[] = [];
        const forwardRpc: ExternalActionForwardRpcCall = async request => {
            forwarded.push(request.callParams);
            return { ok: false, error: 'daemon_boundary', errorCode: 'daemon_boundary' };
        };
        await withAuthenticatedTestApp(app => registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
            io: { to: () => ({ emit: () => undefined }) } as unknown as Server, forwardRpc }) }), async app => {
            const mint = (token: string, input: typeof statement | typeof write | typeof list = statement,
                ceiling?: 'present_user' | 'account_automation', requestId = crypto.randomUUID()) => app.inject({
                method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
                headers: { authorization: `Bearer ${token}`, ...(ceiling ? { [AUTHORITY_CEILING_HEADER_V1]: ceiling } : {}) },
                payload: { v: 1, machineId, envelope: { v: 1, requestId, target, input } },
            });
            const readSignedBinding = async (result: Awaited<ReturnType<typeof mint>>, scenario: string) => {
                expect(result.statusCode, result.statusCode === 200 ? scenario : `${scenario} (${result.json().error})`).toBe(200);
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(result.json());
                const signed = await auth.verifyExternalActionExecutionAuthorization(authorization.token);
                expect(signed, scenario).toEqual(authorization.binding);
                return authorization.binding;
            };

            const person = await readSignedBinding(await mint(terminal), 'current terminal, exact target');
            expect(person).toMatchObject({ authentication: { kind: 'terminal' }, terminalDatabasePerson: true,
                deploymentReadAdmission: { databaseTarget },
                deploymentDatabaseAccess: { summary: { canRead: true, canWrite: true } } });
            expect(readExternalActionBindingAuthority(person)).toBe('present_user');

            for (const ceiling of ['present_user', 'account_automation'] as const) {
                const limited = await readSignedBinding(await mint(terminal, statement, ceiling), ceiling);
                expect(limited).not.toHaveProperty('terminalDatabasePerson');
                expect(limited).toMatchObject({ authentication: { kind: 'terminal' },
                    deploymentReadAdmission: { databaseTarget }, deploymentDatabaseAccess: {
                        summary: { canRead: true, canWrite: false, reason: 'database_agent_access_read_only' } } });
                expect(readExternalActionBindingAuthority(limited)).toBe('account_automation');
            }

            const accountPerson = await readSignedBinding(await mint(account), 'current account, exact target');
            expect(accountPerson).not.toHaveProperty('terminalDatabasePerson');
            expect(accountPerson).toMatchObject({ authentication: { kind: 'account' },
                deploymentReadAdmission: { databaseTarget }, deploymentDatabaseAccess: { summary: { canRead: true, canWrite: true } } });

            const listing = await readSignedBinding(await mint(terminal, list), 'current terminal, Environment list');
            expect(listing).not.toHaveProperty('terminalDatabasePerson');
            expect(listing).toMatchObject({ authentication: { kind: 'terminal' }, deploymentReadAdmission: { databaseEnvironment: environment } });
            expect(listing.deploymentReadAdmission).not.toHaveProperty('databaseTarget');
            expect(readExternalActionBindingAuthority(listing)).toBe('account_automation');

            const mismatchedSource = await mint(terminal, { ...statement, input: { ...statement.input,
                target: { ...databaseTarget, environment: { ...environment, projectSourceId: crypto.randomUUID() } } } });
            expect(mismatchedSource.statusCode).toBe(403);
            expect(mismatchedSource.json()).toMatchObject({ error: 'credential_scope_denied' });
            const legacy = await mint(legacyTerminal);
            expect(legacy.statusCode).toBe(403);
            expect(legacy.json()).toMatchObject({ error: 'credential_scope_denied' });
            expect(forwarded).toHaveLength(0);

            const requestId = crypto.randomUUID();
            const mintedWrite = await mint(terminal, write, undefined, requestId);
            expect(await readSignedBinding(mintedWrite, 'current terminal, reviewed write')).toMatchObject({
                terminalDatabasePerson: true, deploymentDatabaseAccess: { summary: { canWrite: true } } });
            const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(mintedWrite.json());
            const envelope = { v: 1 as const, requestId, target, input: write };
            const relay = (ceiling?: 'account_automation') => app.inject({ method: 'POST', url: `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`,
                headers: { authorization: `Bearer ${terminal}`, ...(ceiling ? { [AUTHORITY_CEILING_HEADER_V1]: ceiling } : {}) },
                payload: { v: 1, machineId, envelope, executionAuthorization } });
            const relayed = await relay();
            expect(forwarded, relayed.body).toEqual([expect.objectContaining({ actionId: ACTION_INVOKE_ACTION_ID_V1, envelope,
                principal: expect.objectContaining({ accountId: f.owner.id, authority: 'present_user' }), executionAuthorization })]);

            const limited = await relay('account_automation');
            expect(limited.statusCode, limited.body).toBe(409);
            expect(limited.json()).toMatchObject({ error: 'invalid_request', code: 'source_changed', requestId });
            expect(forwarded).toHaveLength(1);
        }, { authentication: 'real' });
    });

    it('refuses a person-presented semantic database root after its member left the Source Team', async () => {
        const f = await admittedTeamDelivery('plain', false, 'postgres');
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const deploymentId = f.payload.materialization.kind === 'deployment' ? f.receipt.deploymentId : '';
        await db.deployment.update({ where: { id: deploymentId }, data: { state: 'succeeded' } });
        await db.deploymentTargetLink.update({ where: { id: f.payload.targetLinkId }, data: { activeDeploymentId: deploymentId,
            machines: { updateMany: { where: { machineId: f.payload.machineId, installationId: f.payload.installationId },
                data: { state: 'active' } } } } });
        // The member owns the executing Machine, so Machine admission alone cannot see the withdrawal.
        await db.machine.update({ where: { id: f.payload.machineId }, data: { accountId: f.owner.id, active: true, operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const actionId = 'action.invoke' as const;
        const input = { serverId, environmentId: row.id, expectedRevision: row.revision, deploymentId,
            targetLinkId: f.payload.targetLinkId, machineId: f.payload.machineId, installationId: f.payload.installationId,
            service: 'postgres', sql: 'SELECT 1', params: {} };
        const target = { kind: 'machine' as const, machineId: input.machineId };
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        if (!action) throw new Error('Expected the canonical database Action identity');
        const actionInput = { action, input: { operation: 'statement.run', mode: 'read',
            target: { kind: 'deployment_service', environment: { serverId, projectSourceId: row.projectSourceId,
                environmentId: row.id }, deploymentId, targetLinkId: input.targetLinkId, serviceId: input.service, database: 'postgres' },
            statement: { sql: 'SELECT 1', parameters: [] } } };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: actionInput };
        const root = await auth.mintExternalActionExecutionAuthorization({ accountId: f.owner.id,
            serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
            actionId, machineId: input.machineId, target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, actionInput) });
        // The daemon transport is the system boundary; Home's relay and dispatcher admission run for real.
        const forwarded: unknown[] = [];
        const forwardRpc = (async (request: unknown) => {
            forwarded.push(request);
            return { ok: false, error: 'daemon_boundary', errorCode: 'daemon_boundary' };
        }) as unknown as ExternalActionForwardRpcCall;
        const token = await auth.createToken(f.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
            io: { to: () => ({ emit: () => undefined }) } as unknown as Server, forwardRpc }) }), async app => {
            const execute = () => app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: input.machineId, envelope, executionAuthorization: root } });
            const started = await execute();
            expect(forwarded, started.body).toHaveLength(1);
            // Only Source Team membership is withdrawn; the member still owns the Machine.
            await db.teamMembership.deleteMany({ where: { teamId: f.team.id, accountId: f.owner.id } });
            const retried = await execute();
            expect(forwarded, retried.body).toHaveLength(1);
            expect(retried.json()).toMatchObject({ error: 'credential_scope_denied' });
        }, { authentication: 'real' });
    });

    // Mint's binding admission (registry, preparation) runs again on each person-presented relay.
    it.each(['registries.updates.check', 'deployments.publish.prepare'] as const)(
        'refuses a person-presented %s root after its member left the Source Team', async actionId => {
            const f = await admittedTeamDelivery();
            const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
            const source = await db.projectSource.findUniqueOrThrow({ where: { id: row.projectSourceId } });
            await db.machine.update({ where: { id: f.payload.machineId }, data: { accountId: f.owner.id, active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
            const target = { kind: 'machine' as const, machineId: f.payload.machineId };
            const registryInput = { kind: 'app', environments: [{ environmentId: row.id, expectedRevision: row.revision }] };
            const prepareInput = { serverId, projectSourceId: source.id, sourceRevision: source.revision,
                machineId: f.payload.machineId, installationId: f.payload.installationId };
            const input = actionId === 'registries.updates.check' ? registryInput : prepareInput;
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
            const root = await auth.mintExternalActionExecutionAuthorization({ accountId: f.owner.id,
                serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
                actionId, machineId: target.machineId, target, requestId: envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(actionId === 'registries.updates.check'
                    ? { registryAppUpdateAdmission: projectRegistryAppUpdateAdmissionV1(actionId, input) }
                    : { deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input) }) }, { input });
            const forwarded: unknown[] = [];
            const forwardRpc = (async (request: unknown) => {
                forwarded.push(request);
                return { ok: false, error: 'daemon_boundary', errorCode: 'daemon_boundary' };
            }) as unknown as ExternalActionForwardRpcCall;
            const token = await auth.createToken(f.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            await withAuthenticatedTestApp(app => registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({
                io: { to: () => ({ emit: () => undefined }) } as unknown as Server, forwardRpc }) }), async app => {
                const execute = () => app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                    headers: { authorization: `Bearer ${token}` },
                    payload: { v: 1, machineId: target.machineId, envelope, executionAuthorization: root } });
                const started = await execute();
                expect(forwarded, started.body).toHaveLength(1);
                await db.teamMembership.deleteMany({ where: { teamId: f.team.id, accountId: f.owner.id } });
                const retried = await execute();
                expect(forwarded, retried.body).toHaveLength(1);
                expect(retried.json()).toMatchObject({ error: 'credential_scope_denied' });
            }, { authentication: 'real' });
        });

    it.each(['plain', 'e2ee'] as const)('admits a %s manager binding save before a runtime target is linked', async mode => {
        const manager = await createEncryptionFixtureAccount(mode);
        const keys = installationKeyPairFixture(), machineId = crypto.randomUUID(), installationId = crypto.randomUUID();
        const metadata = MachinePublishedMetadataV1Schema.parse({ host: 'pre-link-manager', platform: 'linux',
            happyCliVersion: '0.0.0-test', homeDir: '/home/happier', happyHomeDir: '/home/happier/.happier' });
        const machineDataKey = nacl.randomBytes(32);
        await db.machine.create({ data: { id: machineId, accountId: manager.id,
            metadata: mode === 'plain' ? encodePlainMachineStoredContent(metadata)
                : encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(metadata, machineDataKey))),
            dataEncryptionKey: mode === 'plain' ? privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)
                : privacyKit.decodeBase64((await sealEnrolledRecipientKey(manager.id, machineDataKey, 'machine')).encryptedDataKey),
            installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(keys.secretKey) } });
        const source = await inTx(tx => createProjectSourceInTx(tx, manager.id, { serverId, requestKey: crypto.randomUUID(),
            name: 'Pre-link variables', owner: { kind: 'account', accountId: manager.id }, audience: [],
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'acme/pre-link', cloneUrl: 'https://github.com/acme/pre-link.git' }, protocol: 'https' } }));
        if (!source.ok) throw new Error(source.error);
        const content = DeploymentEnvironmentContentV1Schema.parse({ name: 'Pre-link variables', retainPreviousDeployments: 1,
            definition: { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } }, bindings: [] });
        async function artifact(value: unknown) {
            const kind = 'deployment-environment.v1', dataKey = nacl.randomBytes(32);
            const created = await createArtifact({ actorUserId: manager.id, artifactId: crypto.randomUUID(), kind: `v1:other:${kind}`,
                header: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: content.name }))
                    : new Uint8Array(await sealSessionDataKeyBundleV0({ kind, title: content.name }, dataKey)),
                body: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(value) }))
                    : new Uint8Array(await sealSessionDataKeyBundleV0({ body: JSON.stringify(value) }, dataKey)),
                ...await artifactKeyFields(mode, manager.id, dataKey) });
            if (!created.ok) throw new Error(created.error);
            return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        }
        const initial = await artifact(content);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, manager.id, { serverId,
            projectSourceId: source.source.id, requestKey: crypto.randomUUID(), controllerMachineId: machineId,
            ...(mode === 'e2ee' ? { buildMachineId: machineId } : {}),
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...initial }));
        if (!environment.ok) throw new Error(environment.error);
        const payload = { kind: 'clientBindings', serverId, environmentId: environment.environmentId, expectedRevision: environment.revision };
        const url = `/v1/deployments/environments/${environment.environmentId}/secret-launch-admission`;
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const prepared = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': manager.id }, payload });
            expect(prepared.statusCode, prepared.body).toBe(200);
            const admitted = EnvironmentSecretLaunchAdmissionResultV1Schema.parse(prepared.json());
            expect(admitted).toMatchObject({ ok: true, grants: [], bindingPreparation: { runtimeInstallations: [] } });
            if (!admitted.ok) throw new Error(admitted.error);
            expect(admitted.bindingPreparation?.buildInstallation).toEqual(mode === 'e2ee'
                ? { machineId, installationId, mlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
                    xWingPublicKey: encodeBase64(await xWingPublicKeyFor(keys.secretKey), 'base64url') }
                : undefined);
            const denied = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': stranger.id }, payload });
            expect(denied.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            const stale = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': manager.id },
                payload: { ...payload, expectedRevision: environment.revision + 1 } });
            expect(stale.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
            const wrongTarget = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': manager.id },
                payload: { ...payload, targetLinkId: crypto.randomUUID() } });
            expect(wrongTarget.json()).toMatchObject({ ok: false, error: 'deployment_invalid' });
        });
        const resourceId = crypto.randomUUID(), resourceKey = nacl.randomBytes(32);
        const resourceContent = { v: 1 as const, name: 'Pre-link credential', kind: 'token' as const, value: 'pre-link-test-value' };
        const keyEnvelopes = mode === 'plain' ? [] : await savedSecretKeyEnvelopes([manager.id], resourceKey);
        const resource = await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: manager.id, resourceId,
            displayName: resourceContent.name, kind: 'token', encryptionMode: mode, teamGrants: [], accountGrants: [],
            keyEnvelopes,
            storedContent: sealSavedSecretResourceStoredContentV1(mode === 'plain'
                ? { resourceId, mode, content: resourceContent }
                : { resourceId, mode, resourceDataKey: resourceKey, content: resourceContent, randomBytes: nacl.randomBytes }) }));
        if (!resource.ok) throw new Error(resource.error);
        const phase = mode === 'plain' ? 'build' : 'runtime';
        const savedContent = DeploymentEnvironmentContentV1Schema.parse({ ...content, bindings: [
            { purpose: 'variable', name: 'PORT', phase, grantRef: crypto.randomUUID(), source: { kind: 'value', value: '3000' } },
            { purpose: 'variable', name: 'TOKEN', phase, grantRef: crypto.randomUUID(), source: { kind: 'secret',
                ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: resource.value.revision } },
        ] });
        const candidate = await artifact(savedContent);
        const captures = captureDeploymentBindingSavedSecretRevisionsV1(savedContent.bindings);
        expect(await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, manager.id, { ...payload, ...candidate,
            grants: [], referencedSavedSecretRevisions: captures.map(ref => ({
                ...ref, resourceId: crypto.randomUUID(),
            })) }))).toMatchObject({ ok: false, error: 'deployment_conflict' });
        expect(await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, manager.id, { ...payload, ...candidate,
            grants: [], referencedSavedSecretRevisions: captures })))
            .toMatchObject({ ok: true, environmentId: environment.environmentId });
        if (mode === 'plain') {
            await db.deploymentEnvironment.update({ where: { id: environment.environmentId }, data: { buildMachineId: machineId } });
            await db.machine.update({ where: { id: machineId }, data: { installationXWingPublicKey: null } });
            await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
                const refused = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': manager.id },
                    payload: { ...payload, expectedRevision: environment.revision + 1 } });
                expect(refused.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
            });
        }
    });

    it.each(['plain', 'e2ee'] as const)('removes an own-server data role from %s custody and preserves the other exact grants', async mode => {
        const kept = await admittedTeamDelivery(mode, false, 'db');
        const { resourceId, resourceRevision } = await kept.createCredential();
        const grants = [kept.grant, { ...kept.grant, resourceId, resourceRevision,
            sealedContent: storedSeal(kept.owner.id, 'removed-write-ciphertext') }];
        const readRole = { purpose: 'dataRole' as const, service: 'db', role: 'readOnlyPassword' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(kept.resourceId), resourceRevision: kept.resourceRevision } };
        const writeRole = { ...readRole, role: 'write' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision } };
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: kept.payload.environmentId } });
        const current = { serverId, environmentId: row.id, expectedRevision: row.revision };
        const withWrite = await kept.artifact('deployment-environment.v1', { ...kept.content, bindings: [readRole, writeRole] });
        const bound = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, kept.owner.id, { ...current, ...withWrite,
            grants, referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1([readRole, writeRole]) }));
        expect(bound).toMatchObject({ ok: true });
        if (!bound.ok) throw new Error(bound.error);
        const withRead = await kept.artifact('deployment-environment.v1', { ...kept.content, bindings: [readRole] });
        // Inject the real storage endpoint so the private transport marker is validated.
        const body = { ...current, expectedRevision: bound.revision, ...withRead, grants: [],
            retainGrantsForOwnServerDataRoleRemoval: true,
            referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1([readRole]) };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const url = `/v1/deployments/environments/${row.id}/bindings`;
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const denied = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': outsider.id }, payload: body });
            expect(denied.statusCode).toBeGreaterThanOrEqual(400);
            const headers = { 'x-test-user-id': kept.owner.id };
            const reissued = await app.inject({ method: 'POST', url, headers, payload: { ...body, grants } });
            expect(reissued.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
            const changedRevision = await app.inject({ method: 'POST', url, headers, payload: { ...body,
                referencedSavedSecretRevisions: [{ ...body.referencedSavedSecretRevisions[0]!, revision: kept.resourceRevision + 1 }] } });
            expect(changedRevision.json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
            const response = await app.inject({ method: 'POST', url, headers, payload: body });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, revision: bound.revision + 1 });
        });
        expect(await inReadSnapshot(tx => readEnvironmentMachineSecretGrantsInTx(tx, { environmentId: row.id }))).toEqual([kept.grant]);
    });

    it.each(['plain', 'e2ee'] as const)('PL-19 keeps the %s owner link as approval without resource re-admission at installed acquisition', async mode => {
        const f = await admittedTeamDelivery(mode);
        expect((await db.savedSecretResource.findUniqueOrThrow({ where: { id: f.resourceId } })).ownerAccountId).toBe(f.owner.id);
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const secretReads: string[] = [];
            const stop = observePrismaRequests(db, { before: request => {
                if (request.model === 'SavedSecretResource' || request.model === 'Account'
                    || request.model === 'SavedSecretResourceKeyEnvelope') secretReads.push(`${request.model}.${request.action}`);
            } });
            let response;
            try { response = await app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: f.payload }); }
            finally { stop(); }
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ ok: true, grants: [f.grant] });
            expect(response.body).not.toContain('launch-trims-private-sentinel');
            expect(secretReads).toEqual([]);
            const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
            const unlinkedContent = await f.artifact('deployment-environment.v1', f.content);
            expect(await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, f.owner.id, { serverId,
                environmentId: row.id, expectedRevision: row.revision,
                ...unlinkedContent, grants: [], referencedSavedSecretRevisions: [] })))
                .toMatchObject({ ok: true });
            const unlinked = await app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: f.payload });
            expect(unlinked.json()).toEqual({ ok: true, grants: [] });
            expect(unlinked.body).not.toContain(f.grant.sealedContent);
        });
    });

    it.each(['plain', 'e2ee'] as const)('PL-19 accepts the %s resource owner link without a separate Team resource share', async mode => {
        const f = await admittedTeamDelivery(mode);
        const withdrawn = await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: f.owner.id,
            resourceId: f.resourceId, expectedRevision: f.resourceRevision, accountGrants: [], teamGrants: [], groupGrants: [] }));
        if (!withdrawn.ok) throw new Error(withdrawn.error);
        expect(await db.machineSecretGrant.count({ where: { environmentId: f.payload.environmentId, resourceId: f.resourceId } })).toBe(0);
        const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        // Preparation returns installation custody, not a Source Team catalog.
        // The actual owner's Account reader supplies material for the new seal.
        const { proof: _oldProof, ...installedBody } = f.payload;
        const preparationBody = { ...installedBody, materialization: { kind: 'bindings' as const, expectedRevision: row.revision } };
        const preparationPayload = { ...preparationBody, proof: signMachineInstallationProof({ privateKey: f.keys.secretKey,
            payload: { version: 1, accountId: f.owner.id, machineId: installedBody.machineId,
                installationId: installedBody.installationId,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(preparationBody) } } }) };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const prepared = await app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.owner.id }, payload: preparationPayload });
            expect(prepared.statusCode, prepared.body).toBe(200);
            expect(prepared.json()).toMatchObject({ ok: true, grants: [], bindingPreparation: {
                runtimeInstallations: [{ machineId: installedBody.machineId, installationId: installedBody.installationId,
                    mlDsa65PublicKey: encodeBase64(f.keys.publicKey, 'base64url'),
                    xWingPublicKey: encodeBase64(await xWingPublicKeyFor(f.keys.secretKey), 'base64url') }],
            } });
            expect(prepared.body).not.toContain('launch-trims-private-sentinel');
        });
        const grant: MachineSecretGrantV1 = { ...f.grant, resourceRevision: withdrawn.value.revision,
            sealedContent: storedSeal(f.owner.id, 'owner-linked-without-team-resource-share') };
        const definition = DeploymentEnvironmentContentV1Schema.parse({ ...f.content, bindings: [{ purpose: 'variable',
            phase: 'runtime', name: 'OWNER_TOKEN', grantRef: crypto.randomUUID(), source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(f.resourceId),
                resourceRevision: withdrawn.value.revision } }] });
        const content = await f.artifact('deployment-environment.v1', definition);
        const linked = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, f.owner.id, { serverId,
            environmentId: row.id, expectedRevision: row.revision, ...content, grants: [grant],
            referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(definition.bindings) }));
        expect(linked).toMatchObject({ ok: true });
        expect(await db.savedSecretTeamGrant.count({ where: { resourceId: f.resourceId } })).toBe(0);
        expect(await db.savedSecretAccountGrant.count({ where: { resourceId: f.resourceId } })).toBe(0);
        expect(await db.machineSecretGrant.count({ where: { environmentId: row.id, resourceId: f.resourceId } })).toBe(1);
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const readEnvironment = async (viewerId = f.requester.id) => {
                const response = await app.inject({ method: 'GET',
                    url: `/v1/deployments/environments/${row.id}?serverId=${serverId}`,
                    headers: { 'x-test-user-id': viewerId } });
                expect(response.statusCode, response.body).toBe(200);
                return DeploymentEnvironmentGetResultV1Schema.parse(response.json());
            };
            expect(await readEnvironment()).toMatchObject({
                savedSecretRevisions: [],
                secretScope: { status: 'ready', reason: 'secret_scope_current', requiredGrantCount: 1, missingGrantCount: 0 },
            });
            const delivered = await app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: f.payload });
            expect(delivered.statusCode, delivered.body).toBe(200);
            expect(delivered.json()).toEqual({ ok: true, grants: [grant] });
            expect(delivered.body).not.toContain('launch-trims-private-sentinel');

            // Another revision keeps the pinned seal for what serves, but a new deploy needs the current one.
            expect(await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: f.owner.id,
                resourceId: f.resourceId, expectedRevision: withdrawn.value.revision,
                accountGrants: [], teamGrants: [], groupGrants: [] }))).toMatchObject({ ok: true });
            const staleScope = { status: 'actionNeeded', reason: 'secret_scope_resource_revision_changed',
                requiredGrantCount: 1, missingGrantCount: 0, affectedPurposes: ['variable'] };
            expect(await readEnvironment(f.owner.id)).toMatchObject({ secretScope: { ...staleScope, viewerCanUseAffectedSecrets: true } });
            expect(await readEnvironment()).toMatchObject({ savedSecretRevisions: [],
                secretScope: { ...staleScope, viewerCanUseAffectedSecrets: false } });
        });
    });

    it.each(['plain', 'e2ee'] as const)('PL-19 requires the %s foreign owner consent even beside an owned link and prunes delivery after withdrawal', async mode => {
        const foreign = await createEncryptionFixtureAccount(mode);
        const f = await admittedTeamDelivery(mode, false, undefined, 'host', undefined, undefined, false, [foreign.id]);
        await db.userRelationship.createMany({ data: [
            { fromUserId: foreign.id, toUserId: f.owner.id, status: 'friend' },
            { fromUserId: f.owner.id, toUserId: foreign.id, status: 'friend' },
        ] });
        await makeShareEligibleForTest(f.owner.id, foreign.id);
        await db.teamMembership.create({ data: { teamId: f.team.id, accountId: foreign.id, role: 'admin' } });
        const resourceId = crypto.randomUUID(), dataKey = nacl.randomBytes(32);
        const content = { v: 1 as const, name: 'Foreign credential', kind: 'token' as const, value: 'foreign-owner-private-sentinel' };
        const createdFor = await f.envelopes(dataKey, [foreign.id, f.recipients[0]!]);
        const sharedWith = await f.envelopes(dataKey, [foreign.id, ...f.recipients]);
        // The configuring Account can use this resource, but that is not the
        // resource owner's consent to its use by the Source Team.
        const resource = await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: foreign.id, resourceId,
            displayName: content.name, kind: content.kind, encryptionMode: mode, accountGrants: [f.owner.id], teamGrants: [],
            keyEnvelopes: createdFor,
            storedContent: sealSavedSecretResourceStoredContentV1(mode === 'plain' ? { resourceId, mode, content }
                : { resourceId, mode, content, resourceDataKey: dataKey, randomBytes: nacl.randomBytes }) }));
        if (!resource.ok) throw new Error(resource.error);
        const bind = async (revision: number) => {
            const row = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
            const grant: MachineSecretGrantV1 = { ...f.grant, resourceId, resourceRevision: revision,
                sealedContent: storedSeal(f.owner.id, 'foreign-owner-consented-seal') };
            const content = DeploymentEnvironmentContentV1Schema.parse({ ...f.content, bindings: [
                { purpose: 'variable', phase: 'runtime', name: 'OWNER_TOKEN', grantRef: crypto.randomUUID(), source: { kind: 'secret',
                    ref: formatSharedSavedSecretRefV1(f.resourceId), resourceRevision: f.resourceRevision } },
                { purpose: 'variable', phase: 'runtime', name: 'FOREIGN_TOKEN', grantRef: crypto.randomUUID(), source: { kind: 'secret',
                    ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: revision } },
            ] });
            const candidate = await f.artifact('deployment-environment.v1', content);
            return { grant, result: await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, f.owner.id, { serverId,
                environmentId: row.id, expectedRevision: row.revision, ...candidate, grants: [f.grant, grant],
                referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(content.bindings) })) };
        };
        const beforeRefusal = await db.machineSecretGrant.findMany({ where: { environmentId: f.payload.environmentId } });
        expect((await bind(resource.value.revision)).result).toEqual({ ok: false, error: 'deployment_conflict' });
        expect(await db.machineSecretGrant.findMany({ where: { environmentId: f.payload.environmentId } })).toEqual(beforeRefusal);
        expect(await db.machineSecretGrant.count({ where: { environmentId: f.payload.environmentId, resourceId } })).toBe(0);
        const shared = await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: foreign.id, resourceId,
            expectedRevision: resource.value.revision, accountGrants: [f.owner.id], teamGrants: [f.team.id], groupGrants: [],
            keyEnvelopes: sharedWith }));
        if (!shared.ok) throw new Error(shared.error);
        const consented = await bind(shared.value.revision);
        expect(consented.result).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = () => app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: f.payload });
            const allowed = await read();
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toEqual({ ok: true, grants: expect.arrayContaining([f.grant, consented.grant]) });
            expect(allowed.json().grants).toHaveLength(2);
            const withdrawn = await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: foreign.id, resourceId,
                expectedRevision: shared.value.revision, accountGrants: [f.owner.id], teamGrants: [], groupGrants: [],
                keyEnvelopes: createdFor }));
            expect(withdrawn).toMatchObject({ ok: true, value: { revision: shared.value.revision + 1 } });
            expect(await db.machineSecretGrant.count({ where: { environmentId: f.payload.environmentId, resourceId } })).toBe(0);
            const denied = await read();
            expect(denied.json()).toEqual({ ok: true, grants: [f.grant] });
            expect(denied.body).not.toContain(consented.grant.sealedContent);
            expect(denied.body).not.toContain(content.value);
            const withdrawnScope = { status: 'actionNeeded', reason: 'secret_scope_resource_revision_changed',
                requiredGrantCount: 2, missingGrantCount: 1, affectedPurposes: ['variable'] };
            for (const [viewer, viewerCanUseAffectedSecrets] of [[foreign, true], [f.owner, true], [f.requester, false]] as const) {
                const response = await app.inject({ method: 'GET',
                    url: `/v1/deployments/environments/${f.payload.environmentId}?serverId=${serverId}`,
                    headers: { 'x-test-user-id': viewer.id } });
                expect(response.statusCode, response.json().error).toBe(200);
                expect(DeploymentEnvironmentGetResultV1Schema.parse(response.json()))
                    .toMatchObject({ secretScope: { ...withdrawnScope, viewerCanUseAffectedSecrets } });
            }
        });
    });

    it('admits only the exact captured desired Domain installation and selected resource through the private route', async () => {
        const f = await admittedTeamDelivery();
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.payload.targetLinkId } });
        const content = await f.artifact('deployment-domain.v1', { hostname: 'domain.example.test' });
        const native = await observeDeploymentDomainNativeForTest();
        onTestFinished(native.close);
        expect(native.reads.filter(args => args[0] === 'info')).toHaveLength(1);
        expect(native.reads.filter(args => args[0] !== 'info'
            && !(args[0] === 'container' && ['ls', 'inspect'].includes(args[1] ?? '')))).toHaveLength(0);
        const target = { kind: 'machine' as const, machineId: f.payload.machineId };
        const requestId = crypto.randomUUID();
        const actionOperationId = crypto.randomUUID();
        const input = { serverId, environmentId: environment.id, domainId: crypto.randomUUID(), expectedRevision: environment.revision,
            targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: crypto.randomUUID(), ...content,
            placements: [{ machineId: f.payload.machineId, installationId: f.payload.installationId,
                nativeServer: native.nativeServer, dockerEngineId: native.dockerEngineId, listener: 'public' as const }] };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.requester.id, authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch },
            actionId: 'deployments.domains.add', machineId: target.machineId, target, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }) }, { input });
        const domain = await inTx(tx => createDeploymentDomainInTx(tx, f.requester.id, { ...input, requestId, actionOperationId }, {}, authorization.binding));
        expect(domain).toMatchObject({ ok: true });
        if (!domain.ok) throw new Error(domain.error);
        expect(domain.domain.placements).toMatchObject([{ dockerEngineId: native.dockerEngineId,
            placement: { nativeServer: native.nativeServer } }]);
        const materialization = { kind: 'domain' as const, domainId: domain.domain.id, expectedDomainRevision: domain.domain.revision,
            actionOperationId, capture: domain.domain.placements![0]!,
            use: { purpose: 'domainCredential' as const, domainId: domain.domain.id, role: 'basicAuth' as const,
                source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(f.resourceId), resourceRevision: f.resourceRevision } } };
        const signed = (next = materialization) => {
            const body = { ...f.payload, materialization: next };
            const { proof: _old, ...unsigned } = body;
            return { ...unsigned, proof: signMachineInstallationProof({ privateKey: f.keys.secretKey,
                payload: { version: 1, accountId: f.requester.id, machineId: unsigned.machineId, installationId: unsigned.installationId,
                    deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(unsigned) } } }) };
        };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = (next = materialization) => app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: signed(next) });
            const prepare = (domainIds?: string[]) => app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: { kind: 'clientBindings', serverId,
                    environmentId: environment.id, expectedRevision: domain.revision, ...(domainIds ? { domainIds } : {}) } });
            expect((await prepare()).json()).toMatchObject({ ok: true,
                bindingPreparation: { domainDestinations: { status: 'complete', domains: [] } } });
            const projection = await prepare([domain.domain.id]);
            expect(projection.statusCode, projection.body).toBe(200);
            expect(projection.json()).toMatchObject({ bindingPreparation: { domainDestinations: { status: 'complete', domains: [{
                domainId: domain.domain.id, installations: [{ machineId: f.payload.machineId, installationId: f.payload.installationId,
                    mlDsa65PublicKey: encodeBase64(f.keys.publicKey, 'base64url'),
                    xWingPublicKey: encodeBase64(await xWingPublicKeyFor(f.keys.secretKey), 'base64url') }],
            }] } } });
            expect((await prepare(['unknown-domain'])).json()).toMatchObject({ ok: true,
                bindingPreparation: { domainDestinations: { status: 'incomplete', domains: [] } } });
            const allowed = await read();
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ ok: true, grants: [f.grant] });
            for (const next of [{ ...materialization, expectedDomainRevision: materialization.expectedDomainRevision + 1 },
                { ...materialization, actionOperationId: 'wrong-operation' },
                { ...materialization, capture: { ...materialization.capture, placement: { ...materialization.capture.placement, installationId: 'wrong-installation' } } },
                { ...materialization, use: { ...materialization.use, domainId: 'wrong-domain' } }]) {
                const denied = await read(next);
                expect(denied.statusCode, denied.body).toBe(403);
            }
            const missing = await read({ ...materialization, use: { ...materialization.use,
                source: { ...materialization.use.source, resourceRevision: materialization.use.source.resourceRevision + 1 } } });
            expect(missing.json()).toMatchObject({ ok: false, error: 'secret_missing' });
            await db.deploymentDomain.update({ where: { id: domain.domain.id }, data: { state: 'active' } });
            expect((await read()).statusCode).toBe(403);
        });
    });

    it('refuses Domain controller facts without a genuinely authenticated child through the private route', async () => {
        const f = await admittedTeamDelivery('plain', true);
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.payload.environmentId } });
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.payload.targetLinkId } });
        const content = await f.artifact('deployment-domain.v1', { hostname: 'connector.example.test' });
        const native = await observeDeploymentDomainNativeForTest();
        onTestFinished(native.close);
        const target = { kind: 'machine' as const, machineId: f.controller.machineId };
        const requestId = crypto.randomUUID(), actionOperationId = crypto.randomUUID();
        const input = { serverId, environmentId: environment.id, domainId: crypto.randomUUID(), expectedRevision: environment.revision,
            targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: crypto.randomUUID(), ...content,
            placements: [{ machineId: f.payload.machineId, installationId: f.payload.installationId,
                nativeServer: native.nativeServer, dockerEngineId: native.dockerEngineId, listener: 'public' as const }] };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.requester.id, authentication: { kind: 'account', tokenEpoch: f.requester.tokenEpoch },
            actionId: 'deployments.domains.add', machineId: target.machineId, target, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }) }, { input });
        const domain = await inTx(tx => createDeploymentDomainInTx(tx, f.requester.id,
            { ...input, requestId, actionOperationId }, {}, authorization.binding));
        expect(domain).toMatchObject({ ok: true });
        if (!domain.ok) throw new Error(domain.error);
        const capture = domain.domain.placements![0]!;
        expect(capture).toMatchObject({ dockerEngineId: native.dockerEngineId, placement: {
            machineId: f.payload.machineId, installationId: f.payload.installationId, actionOperationId } });
        expect(f.controller.machineId).not.toBe(f.payload.machineId);
        const controllerRow = await db.machine.findUniqueOrThrow({ where: { id: f.controller.machineId } });
        const targetRow = await db.machine.findUniqueOrThrow({ where: { id: f.payload.machineId } });
        expect(controllerRow.accountId).not.toBe(f.requester.id);
        expect(targetRow.accountId).not.toBe(f.requester.id);
        expect(controllerRow.accountId).not.toBe(targetRow.accountId);
        const materialization = { kind: 'domain' as const, domainId: domain.domain.id,
            expectedDomainRevision: domain.domain.revision, actionOperationId, capture };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            // This target read proves the real desired Domain and its existing
            // grant are valid before the new facts-only controller acquisition.
            const targetBody = { serverId, environmentId: environment.id, targetLinkId: link.id,
                machineId: f.payload.machineId, installationId: f.payload.installationId,
                materialization: { ...materialization, use: { purpose: 'domainCredential' as const,
                    domainId: domain.domain.id, role: 'basicAuth' as const,
                    source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(f.resourceId), resourceRevision: f.resourceRevision } } } };
            const targetRead = await app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: { ...targetBody,
                    proof: signMachineInstallationProof({ privateKey: f.keys.secretKey, payload: { version: 1,
                        accountId: f.requester.id, machineId: targetBody.machineId, installationId: targetBody.installationId,
                        deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(targetBody) } } }) } });
            expect(targetRead.statusCode, targetRead.body).toBe(200);
            expect(targetRead.json()).toMatchObject({ ok: true, grants: [f.grant] });
            const body = { serverId, environmentId: environment.id, targetLinkId: link.id,
                machineId: f.controller.machineId, installationId: f.controller.installationId, materialization };
            const response = await app.inject({ method: 'POST', url: f.url,
                headers: { 'x-test-user-id': f.requester.id }, payload: { ...body,
                    proof: signMachineInstallationProof({ privateKey: f.controller.keys.secretKey, payload: { version: 1,
                        accountId: f.requester.id, machineId: body.machineId, installationId: body.installationId,
                        deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } } }) } });
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ ok: false, error: 'deployment_access_denied' });
            expect(response.body).not.toContain('domainAdmission');
            expect(response.body).not.toContain(f.grant.sealedContent);
            expect(response.body).not.toContain('launch-trims-private-sentinel');
        });
    });

    it('admits an authorized review without candidate re-admission but refuses a read-only Team requester', async () => {
        const fixture = await admittedTeamDelivery();
        const { proof: _proof, ...body } = fixture.payload;
        const review = { ...body, materialization: { kind: 'review' as const, contentArtifactId: 'not-a-second-admission' } };
        const payload = { ...review, proof: signMachineInstallationProof({ privateKey: fixture.keys.secretKey,
            payload: { version: 1, accountId: fixture.requester.id, machineId: review.machineId,
                installationId: review.installationId,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(review) } } }) };
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = () => app.inject({ method: 'POST', url: fixture.url,
                headers: { 'x-test-user-id': fixture.requester.id }, payload });
            expect((await read()).json()).toEqual({ ok: true, grants: [fixture.grant] });
            await db.teamMembership.updateMany({ where: { teamId: fixture.team.id,
                accountId: fixture.requester.id }, data: { role: 'member' } });
            const denied = await read();
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toEqual({ ok: false, error: 'deployment_access_denied' });
            expect(denied.body).not.toContain(fixture.grant.sealedContent);
        });
    });

    it.each(['catalog', 'requester', 'audience'] as const)('launch admission trims preserve %s custody through the real route', async scenario => {
        const fixture = await admittedTeamDelivery();
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = () => app.inject({ method: 'POST', url: fixture.url,
                headers: { 'x-test-user-id': fixture.requester.id }, payload: fixture.payload });
            if (scenario === 'requester') await db.teamMembership.updateMany({ where: {
                teamId: fixture.team.id, accountId: fixture.requester.id }, data: { role: 'member' } });
            if (scenario === 'audience') {
                expect(await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: fixture.owner.id,
                    resourceId: fixture.resourceId, expectedRevision: fixture.resourceRevision,
                    accountGrants: [], teamGrants: [], groupGrants: [] }))).toMatchObject({ ok: true });
            }
            const response = await read();
            expect(response.statusCode, response.body).toBe(200);
            if (scenario === 'catalog') expect(response.json()).toEqual({ ok: true, grants: [fixture.grant] });
            else if (scenario === 'requester') expect(response.json()).toMatchObject({ ok: true, grants: [fixture.grant] });
            else {
                expect(response.json()).toMatchObject({ ok: true, grants: [] });
                expect(response.body).not.toContain(fixture.grant.sealedContent);
            }
        });
    });

    it.each([
        { pluginId: 'example.network', localId: 'connector' },
        { kind: 'builtin' as const, id: 'tailscale' },
        { kind: 'builtin' as const, id: 'cloudflare' },
    ])('stores and reads an exact Machine connector grant for %j through signed setup and installed authority without an Environment', async provider => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const controllerKeys = installationKeyPairFixture();
        const machineId = crypto.randomUUID(), installationId = crypto.randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: owner.id, active: true,
            metadata: encodePlainMachineStoredContent(MachinePublishedMetadataV1Schema.parse({ host: 'Connector', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/connector', happyHomeDir: '/home/connector/.happier' })),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(keys.secretKey) } });
        const controllerMachineId = crypto.randomUUID(), controllerInstallationId = crypto.randomUUID();
        await db.machine.create({ data: { id: controllerMachineId, accountId: owner.id, metadata: '{}',
            installationId: controllerInstallationId, installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(controllerKeys.secretKey) } });
        const grant = { v: 1 as const, kind: 'connectorToken' as const, machineId, installationId,
            provider, connectorId: 'admitted-connector',
            sealedContent: storedSeal(owner.id, 'installed-ciphertext-without-token') };
        const { sealedContent: _sealed, ...subject } = grant;
        const common = { serverId, hostMachineId: machineId, hostInstallationId: installationId, subject };
        const signed = (body: typeof common & ({ operation: 'read' | 'remove' } | { operation: 'set'; grant: typeof grant }), signingKeys = keys) => ({ ...body,
            proof: signMachineInstallationProof({ payload: { version: 1, machineId: body.hostMachineId,
                installationId: body.hostInstallationId, accountId: owner.id,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } }, privateKey: signingKeys.secretKey }) });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const url = `/v1/deployments/machines/${machineId}/connector-secret-grant`;
            const send = (payload: object, accountId = owner.id) => app.inject({ method: 'POST', url,
                headers: { 'x-test-user-id': accountId }, payload });
            const controller = { ...common, hostMachineId: controllerMachineId, hostInstallationId: controllerInstallationId };
            for (const issuer of [{ homeId: 'foreign-home', accountId: owner.id }, { homeId: serverId, accountId: stranger.id }]) {
                const foreign = { ...grant, sealedContent: encodeEnvironmentMachineSecretGrantEnvelope({ issuer, ciphertext: 'foreign-box' }) };
                const refused = await send(signed({ ...controller, operation: 'set', grant: foreign }, controllerKeys));
                expect(refused.json()).toMatchObject({ ok: false, error: 'secret_missing' });
            }
            expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(0);
            let response = await send(signed({ ...controller, operation: 'set', grant }, controllerKeys));
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ ok: true, grant });
            expect(await db.machineSecretGrant.count({ where: { machineId, environmentId: null } })).toBe(1);
            expect((await send(signed({ ...controller, operation: 'read' }, controllerKeys))).statusCode).toBe(403);
            const writes: string[] = [];
            const stop = observePrismaRequests(db, { before: request => {
                if (request.model === 'MachineSecretGrant' && !request.action.startsWith('find')) writes.push(request.action);
            } });
            try {
                expect((await send(signed({ ...common, operation: 'set', grant }))).statusCode).toBe(200);
                expect((await send(signed({ ...common, operation: 'read' }))).json()).toEqual({ ok: true, grant });
                expect(writes).toEqual([]);
            } finally { stop(); }
            const rotated = { ...grant, sealedContent: storedSeal(owner.id, 'replacement-installed-ciphertext') };
            expect((await send(signed({ ...controller, operation: 'set', grant: rotated }, controllerKeys))).json())
                .toEqual({ ok: true, grant: rotated });
            expect((await send(signed({ ...common, operation: 'read' }))).json()).toEqual({ ok: true, grant: rotated });
            expect(await db.machineSecretGrant.count({ where: { machineId, environmentId: null } })).toBe(1);
            expect((await send(signed({ ...common, operation: 'read' }), stranger.id)).statusCode).toBe(403);
            expect((await send(signed({ ...common, subject: { ...subject, connectorId: 'other' }, operation: 'read' }))).json())
                .toMatchObject({ ok: false, error: 'secret_missing' });
            const tampered = { ...signed({ ...common, operation: 'read' }), subject: { ...subject, installationId: 'retired' } };
            expect((await send(tampered)).statusCode).toBe(403);
            const setupInput = MachineSetupApplyInputV1Schema.parse({ homeId: serverId, machineId, targets: [{
                homeId: serverId, machineId, desiredRevision: 0, recipePlans: [],
                sources: [{ kind: 'direct', setup: {} }],
            }] });
            const target = { kind: 'machine' as const, machineId };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: setupInput };
            const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
                accountId: owner.id, authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                actionId: 'machines.setup.apply', machineId, target, requestId: envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input: setupInput });
            // Compose production authentication, purpose narrowing, installed
            // proof and the exact repository read; no fixture bearer shortcut.
            await withAuthenticatedTestApp(registerDeploymentRoutes, async authenticated => {
                const signedRead = signed({ ...common, operation: 'read' });
                const sendRoot = (body: object, admitted = authorization) => authenticated.inject({ method: 'POST', url, payload: body, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: admitted.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'machines.setup.apply',
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: admitted.token, effectActionId: 'machines.setup.apply', target,
                        installationId, requestId: admitted.binding.requestId, method: 'POST', path: url, body,
                        privateKey: keys.secretKey }),
                } });
                const read = await sendRoot(signedRead);
                expect(read.statusCode, read.body).toBe(200);
                expect(read.json()).toEqual({ ok: true, grant: rotated });
                const wrongProof = signed({ ...common, operation: 'read' }, controllerKeys);
                expect((await sendRoot(wrongProof)).statusCode).toBe(403);
                expect((await sendRoot(signed({ ...common, operation: 'set', grant: rotated }))).statusCode).toBe(401);
                expect((await sendRoot(signed({ ...common, operation: 'remove' }))).statusCode).toBe(401);
                expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(1);

                const selection = { ref: { pluginId: 'example.network', recipeId: 'connector-join', revision: '1' }, inputs: {} };
                const plan = createMachineSetupEffectPlan({ basis: { kind: 'setup', machineId, desiredRevision: 0, selection },
                    steps: [{ id: 'connector-key', kind: 'file', path: '/run/happier/connector-key',
                        owner: 'root', group: 'root', mode: 0o600, lifetime: 'invocation',
                        content: { kind: 'secretGrant', grantRef: machineSecretGrantSubjectKey(subject) } }],
                    nativeFacts: [{ stepId: 'connector-key', status: 'drifted', facts: { present: false } }] });
                const reviewedInput = MachineSetupApplyInputV1Schema.parse({ ...setupInput, targets: [{
                    ...setupInput.targets[0], sources: [{ kind: 'direct', setup: {
                        items: [{ kind: 'setupRecipe', selection }],
                    } }], recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan }],
                }] });
                const reviewedEnvelope = { ...envelope, requestId: crypto.randomUUID(), input: reviewedInput };
                const reviewedAuthorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
                    accountId: owner.id, authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                    actionId: 'machines.setup.apply', machineId, target, requestId: reviewedEnvelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(reviewedEnvelope),
                    deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1('machines.setup.apply', reviewedInput),
                }, { input: reviewedInput });
                const stored = await sendRoot(signed({ ...common, operation: 'set', grant: rotated }), reviewedAuthorization);
                expect(stored.statusCode, stored.body).toBe(200);
                expect(stored.json()).toEqual({ ok: true, grant: rotated });
                for (const unreviewed of [{ ...subject, connectorId: 'unreviewed-connector' },
                    { ...subject, provider: { kind: 'builtin' as const, id: 'unreviewed-provider' } }]) {
                    for (const operation of ['set', 'remove'] as const) {
                        const body = operation === 'set'
                            ? { ...common, subject: unreviewed, operation, grant: { ...rotated, ...unreviewed } }
                            : { ...common, subject: unreviewed, operation };
                        const refused = await sendRoot(signed(body), reviewedAuthorization);
                        expect(refused.statusCode, refused.body).toBe(401);
                        expect(refused.body).not.toContain(rotated.sealedContent);
                    }
                }
                expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(1);
                const removed = await sendRoot(signed({ ...common, operation: 'remove' }), reviewedAuthorization);
                expect(removed.statusCode, removed.body).toBe(200);
                expect(removed.json()).toEqual({ ok: true });
                expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(0);
            }, { authentication: 'real' });
            response = await send(signed({ ...common, operation: 'remove' }));
            expect(response.json()).toEqual({ ok: true });
            expect((await send(signed({ ...common, operation: 'read' }))).json()).toMatchObject({ ok: false, error: 'secret_missing' });
            expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(0);
            await db.machine.update({ where: { id: machineId }, data: { installationId: 'replacement' } });
            response = await send(signed({ ...common, operation: 'set', grant }));
            expect(response.statusCode).toBe(403);
            expect(response.body).not.toContain(grant.sealedContent);
            expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(0);
        });
    });

    it('admits signed Manage grantee connector set, read and remove while refusing Use, foreign and cross-host access', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const user = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture(), controllerKeys = installationKeyPairFixture();
        const machineId = crypto.randomUUID(), installationId = crypto.randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: custodian.id, active: true,
            metadata: encodePlainMachineStoredContent(MachinePublishedMetadataV1Schema.parse({ host: 'Shared connector', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/connector', happyHomeDir: '/home/connector/.happier' })),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(keys.secretKey),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        for (const [accountId, level] of [[manager.id, 'admin'], [user.id, 'view']] as const) {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId,
                principal: { kind: 'account', accountId }, level }))).toMatchObject({ kind: 'saved' });
        }
        const controllerMachineId = crypto.randomUUID(), controllerInstallationId = crypto.randomUUID();
        await db.machine.create({ data: { id: controllerMachineId, accountId: custodian.id, metadata: '{}',
            installationId: controllerInstallationId, installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(controllerKeys.secretKey) } });
        const grant = { v: 1 as const, kind: 'connectorToken' as const, machineId, installationId,
            provider: { kind: 'builtin' as const, id: 'tailscale' }, connectorId: 'admitted-shared-connector',
            sealedContent: storedSeal(manager.id, 'sealed-requester-connector-token') };
        const { sealedContent: _sealed, ...subject } = grant;
        const common = { serverId, hostMachineId: machineId, hostInstallationId: installationId, subject };
        const signed = (body: typeof common & ({ operation: 'read' | 'remove' } | { operation: 'set'; grant: typeof grant }),
            accountId = manager.id, signingKeys = keys) => ({ ...body,
            proof: signMachineInstallationProof({ payload: { version: 1, machineId: body.hostMachineId,
                installationId: body.hostInstallationId, accountId,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } }, privateKey: signingKeys.secretKey }) });
        const change = { kind: 'privateNetwork' as const, intent: 'join' as const,
            selection: { provider: grant.provider, config: {}, credentialRefs: [] } };
        const input = getActionSpec('machines.reachability.configure').inputSchema.parse({ serverId, machineId, change,
            reviewedPlanDigest: '0'.repeat(64), reviewedPlanBasis: { machineId, installationId, currentPostureRevision: null,
                currentSelections: [], change, occurrences: [], recipePlans: [] } });
        const target = { kind: 'machine' as const, machineId };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: manager.id, authentication: { kind: 'account', tokenEpoch: manager.tokenEpoch },
            actionId: 'machines.reachability.configure', machineId, target, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const url = `/v1/deployments/machines/${machineId}/connector-secret-grant`;
            const sendRoot = (body: object) => app.inject({ method: 'POST', url, payload: body, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'machines.reachability.configure',
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: 'machines.reachability.configure', target,
                    installationId, requestId: authorization.binding.requestId, method: 'POST', path: url, body,
                    privateKey: keys.secretKey }),
            } });
            const stored = await sendRoot(signed({ ...common, operation: 'set', grant }));
            expect(stored.statusCode, stored.body).toBe(200);
            expect(stored.json()).toEqual({ ok: true, grant });
            const read = await sendRoot(signed({ ...common, operation: 'read' }));
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toEqual({ ok: true, grant });
            // Valid actor-bound proofs prevent these controls from passing only
            // because a different Account's installation signature was reused.
            for (const account of [user, foreign]) {
                const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
                for (const operation of ['set', 'read', 'remove'] as const) {
                    const body = operation === 'set' ? { ...common, operation, grant } : { ...common, operation };
                    const denied = await app.inject({ method: 'POST', url, payload: signed(body, account.id),
                        headers: { authorization: `Bearer ${token}` } });
                    expect(denied.statusCode, denied.body).toBe(403);
                    expect(denied.body).not.toContain(grant.sealedContent);
                }
            }
            const managerToken = await auth.createToken(manager.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const controller = { ...common, hostMachineId: controllerMachineId, hostInstallationId: controllerInstallationId };
            // The manager can control the subject, but cannot borrow a separate
            // custodian Machine as its signer without Manage on that host.
            for (const operation of ['set', 'read', 'remove'] as const) {
                const body = operation === 'set' ? { ...controller, operation, grant } : { ...controller, operation };
                const denied = await app.inject({ method: 'POST', url, payload: signed(body, manager.id, controllerKeys),
                    headers: { authorization: `Bearer ${managerToken}` } });
                expect(denied.statusCode, denied.body).toBe(403);
                expect(denied.body).not.toContain(grant.sealedContent);
            }
            // Manage on the signing host does not grant access to an unshared
            // subject, even with a valid host signature for that exact body.
            const unmanagedGrant = { ...grant, machineId: controllerMachineId, installationId: controllerInstallationId };
            const { sealedContent: _unmanagedSealed, ...unmanagedSubject } = unmanagedGrant;
            const unmanaged = { ...common, subject: unmanagedSubject };
            for (const operation of ['set', 'remove'] as const) {
                const body = operation === 'set' ? { ...unmanaged, operation, grant: unmanagedGrant } : { ...unmanaged, operation };
                const denied = await app.inject({ method: 'POST',
                    url: `/v1/deployments/machines/${controllerMachineId}/connector-secret-grant`,
                    payload: signed(body), headers: { authorization: `Bearer ${managerToken}` } });
                expect(denied.statusCode, denied.body).toBe(403);
                expect(denied.json()).toEqual({ ok: false, error: 'deployment_access_denied' });
                expect(denied.body).not.toContain(unmanagedGrant.sealedContent);
            }
            expect(await db.machineSecretGrant.count({ where: { machineId: controllerMachineId } })).toBe(0);
            const wrongProof = await sendRoot(signed({ ...common, operation: 'read' }, manager.id, controllerKeys));
            expect(wrongProof.statusCode, wrongProof.body).toBe(403);
            expect((await sendRoot(signed({ ...common, operation: 'read' }))).json()).toEqual({ ok: true, grant });
            expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(1);
            const removed = await sendRoot(signed({ ...common, operation: 'remove' }));
            expect(removed.statusCode, removed.body).toBe(200);
            expect(removed.json()).toEqual({ ok: true });
            const missing = await sendRoot(signed({ ...common, operation: 'read' }));
            expect(missing.statusCode, missing.body).toBe(404);
            expect(missing.json()).toMatchObject({ ok: false, error: 'secret_missing' });
            expect(await db.machineSecretGrant.count({ where: { machineId } })).toBe(0);
        }, { authentication: 'real' });
    });

    it.each((['account', 'team'] as const).flatMap(ownerKind => [
        [`reads only the exact installation under current ${ownerKind} Source authority, surviving author removal and refusing withdrawal`, ownerKind, 'plain', 'authority'] as const,
        [`retains accepted ${ownerKind} builder custody through legacy capture enrichment`, ownerKind, 'plain', 'legacy'] as const,
        ...(['plain', 'e2ee'] as const).flatMap(mode => (['setting', 'new variable', 'replacement', 'removal'] as const)
            .map(edit => [`retains only unchanged ${ownerKind} ${mode} build inputs after changing builders with a ${edit}`, ownerKind, mode, edit] as const)),
    ]))('%s', async (_title, ownerKind, mode, edit) => {
        const combinedSave = edit !== 'authority' && edit !== 'legacy';
        const builderAlsoRunsWorkload = edit === 'setting' || edit === 'replacement';
        const owner = await createEncryptionFixtureAccount(mode);
        const author = await createEncryptionFixtureAccount(mode);
        await db.userRelationship.create({ data: { fromUserId: author.id, toUserId: owner.id, status: 'friend' } });
        const team = ownerKind === 'team' ? await db.team.create({ data: { name: 'Source principal' } }) : null;
        const custodian = team ? await db.account.create({ data: { encryptionMode: 'plain' } }) : owner;
        if (team) await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: author.id, role: 'admin' },
        ] });
        const metadata = MachinePublishedMetadataV1Schema.parse({
            host: 'Accepted builder fixture', platform: 'linux', happyCliVersion: '0.0.0-test',
            homeDir: '/home/happier', happyHomeDir: '/home/happier/.happier',
        });
        const plainMachine = { metadata: encodePlainMachineStoredContent(metadata),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) };
        const machineData = async (accountId: string) => {
            if (mode === 'plain' || accountId !== owner.id) return plainMachine;
            const key = nacl.randomBytes(32);
            const envelope = await sealEnrolledRecipientKey(owner.id, key, 'machine');
            return { metadata: encodeBase64(await sealSessionDataKeyBundleV0(metadata, key), 'base64'),
                dataEncryptionKey: privacyKit.decodeBase64(envelope.encryptedDataKey) };
        };
        const keys = installationKeyPairFixture();
        const machineId = crypto.randomUUID(), installationId = crypto.randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: custodian.id, ...await machineData(custodian.id), installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(keys.secretKey) } });
        if (team) await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }), machineId } });
        if (team && mode === 'e2ee') {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId,
                principal: { kind: 'account', accountId: owner.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        }
        const builderKeys = installationKeyPairFixture();
        const builderMachineId = crypto.randomUUID(), builderInstallationId = crypto.randomUUID();
        await db.machine.create({ data: { id: builderMachineId, accountId: owner.id, ...await machineData(owner.id), installationId: builderInstallationId,
            installationMlDsa65PublicKey: new Uint8Array(builderKeys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(builderKeys.secretKey) } });
        if (team) await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }), machineId: builderMachineId } });
        const futureBuilderKeys = installationKeyPairFixture();
        const futureBuilderMachineId = crypto.randomUUID(), futureBuilderInstallationId = crypto.randomUUID();
        await db.machine.create({ data: { id: futureBuilderMachineId, accountId: owner.id, ...await machineData(owner.id),
            installationId: futureBuilderInstallationId, installationMlDsa65PublicKey: new Uint8Array(futureBuilderKeys.publicKey),
            installationXWingPublicKey: await xWingPublicKeyFor(futureBuilderKeys.secretKey) } });
        if (team) await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }), machineId: futureBuilderMachineId } });
        await makeShareEligibleForTest(owner.id, author.id);
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Private launch',
            audience: team ? [] : [{ principal: { kind: 'account', accountId: author.id }, level: 'view' }],
            ...(team ? { owner: { kind: 'team', teamId: team.id } } : {}),
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'acme/launch', cloneUrl: 'https://github.com/acme/launch.git' }, protocol: 'https' },
        }));
        if (!source.ok) throw new Error(source.error);
        const emptyContent = DeploymentEnvironmentContentV1Schema.parse({ name: 'Staging', retainPreviousDeployments: 1,
            definition: { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } }, bindings: [] });
        async function artifact(kind: string, content: unknown = { name: 'Staging' }) {
            const dataKey = nacl.randomBytes(32);
            const header = { kind, title: 'Private launch' };
            const body = { body: JSON.stringify(content) };
            const result = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
                kind: `v1:other:${kind}`,
                header: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent(header))
                    : new Uint8Array(await sealSessionDataKeyBundleV0(header, dataKey)),
                body: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent(body))
                    : new Uint8Array(await sealSessionDataKeyBundleV0(body, dataKey)),
                ...await artifactKeyFields(mode, owner.id, dataKey) });
            if (!result.ok) throw new Error(result.error);
            if (team) await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }), artifactId: result.artifact.id } });
            return { contentArtifactId: result.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        }
        let environmentContent = await artifact('deployment-environment.v1', emptyContent);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(), controllerMachineId: machineId, buildMachineId: builderMachineId,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...environmentContent,
        }));
        if (!environment.ok) throw new Error(environment.error);
        const targetContent = await artifact('deployment-target-link.v1');
        const linked = await inTx(tx => linkDeploymentTargetInTx(tx, owner.id, {
            serverId, environmentId: environment.environmentId, expectedRevision: environment.revision,
            targetId: 'own-server', role: 'runtime', requestKey: crypto.randomUUID(),
            machines: [{ machineId, installationId }, ...(builderAlsoRunsWorkload
                ? [{ machineId: builderMachineId, installationId: builderInstallationId }] : [])], ...targetContent,
        }));
        if (!linked.ok) throw new Error(linked.error);
        const resourceId = crypto.randomUUID();
        const resourceKey = nacl.randomBytes(32);
        const storedContent = (value: string) => {
            const content = { v: 1 as const, name: 'Runtime credential', kind: 'token' as const, value };
            return sealSavedSecretResourceStoredContentV1(mode === 'plain' ? { resourceId, mode, content }
                : { resourceId, mode, content, resourceDataKey: resourceKey, randomBytes: nacl.randomBytes });
        };
        const originalSecret = 'never-a-transport-value';
        const secretAuthor = combinedSave ? owner : author;
        const keyEnvelopes = mode === 'e2ee' ? await savedSecretKeyEnvelopes([owner.id], resourceKey) : [];
        const resource = await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: secretAuthor.id, resourceId, displayName: 'Runtime credential', kind: 'token', encryptionMode: mode,
            storedContent: storedContent(originalSecret), keyEnvelopes,
            accountGrants: team || combinedSave ? [] : [owner.id], teamGrants: team ? [team.id] : [],
        }));
        if (!resource.ok) throw new Error(resource.error);
        const grant: MachineSecretGrantV1 = { v: 1, kind: 'secret', environmentId: environment.environmentId,
            machineId, installationId, resourceId, resourceRevision: resource.value.revision,
            sealedContent: storedSeal(owner.id, 'only-the-installed-box-ciphertext') };
        const issuer = { homeId: serverId, accountId: owner.id };
        const originalBuilder = { machineId: builderMachineId, installationId: builderInstallationId };
        const futureBuilder = { machineId: futureBuilderMachineId, installationId: futureBuilderInstallationId };
        const seal = async (subject: Parameters<typeof sealMachineSecretGrant>[0]['subject'],
            secretKey: Uint8Array, content: Parameters<typeof sealMachineSecretGrant>[0]['content']) =>
            sealMachineSecretGrant({ issuer, subject, installationXWingPublicKey: await xWingPublicKeyFor(secretKey), content });
        const secretSubject = { v: 1 as const, kind: 'secret' as const, environmentId: environment.environmentId,
            resourceId, resourceRevision: resource.value.revision };
        const builderGrant = combinedSave
            ? await seal({ ...secretSubject, ...originalBuilder }, builderKeys.secretKey, { kind: 'secret', value: originalSecret })
            : { ...grant, ...originalBuilder, sealedContent: storedSeal(owner.id, 'only-the-build-installed-box-ciphertext') };
        const bindingSource = { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: resource.value.revision };
        const variable = (name: string, value: string) => ({ purpose: 'variable' as const, phase: 'build' as const, name,
            grantRef: crypto.randomUUID(), source: { kind: 'value' as const, value } });
        const originalVariable = variable('BUILD_MODE', 'release');
        const variableGrant = (binding: ReturnType<typeof variable>, installation: typeof originalBuilder, secretKey: Uint8Array) =>
            seal({ v: 1, kind: 'environmentValues', environmentId: environment.environmentId, ...installation,
                binding: { purpose: binding.purpose, phase: binding.phase, grantRef: binding.grantRef } }, secretKey,
            { kind: 'environmentValues', binding: { purpose: binding.purpose, phase: binding.phase, name: binding.name,
                grantRef: binding.grantRef }, definition: binding.source });
        const originalVariableGrant = combinedSave ? await variableGrant(originalVariable, originalBuilder, builderKeys.secretKey) : null;
        const buildBinding = { purpose: 'variable' as const, phase: 'build' as const, name: 'BUILD_TOKEN',
            grantRef: crypto.randomUUID(), source: bindingSource };
        const originalContent = DeploymentEnvironmentContentV1Schema.parse({ ...emptyContent,
            bindings: combinedSave ? [buildBinding, originalVariable]
                : [{ ...buildBinding, phase: 'runtime', name: 'RUNTIME_TOKEN', grantRef: crypto.randomUUID() }, buildBinding] });
        const boundContent = await artifact('deployment-environment.v1', originalContent);
        const bound = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, owner.id, {
            serverId, environmentId: environment.environmentId, expectedRevision: linked.revision, ...boundContent,
            grants: originalVariableGrant ? [builderGrant, originalVariableGrant] : [grant, builderGrant],
            referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(originalContent.bindings),
        }));
        if (!bound.ok) throw new Error(bound.error);
        environmentContent = boundContent;
        if (team) await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: author.id } });
        const candidate = await artifact('deployment-receipt.v1');
        const body: EnvironmentSecretLaunchAdmissionBodyV1 = { serverId, environmentId: environment.environmentId,
            targetLinkId: linked.targetLinkId, machineId, installationId,
            materialization: { kind: 'review', contentArtifactId: candidate.contentArtifactId } };
        const signed = (input = body) => ({ ...input, proof: signMachineInstallationProof({
            payload: { version: 1, machineId: input.machineId, installationId: input.installationId, accountId: owner.id,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(input) } }, privateKey: keys.secretKey,
        }) });
        const builderBody = { ...body, machineId: builderMachineId, installationId: builderInstallationId };
        const builderPayload = { ...builderBody, proof: signMachineInstallationProof({ payload: {
            version: 1, machineId: builderMachineId, installationId: builderInstallationId, accountId: owner.id,
            deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(builderBody) },
        }, privateKey: builderKeys.secretKey }) };
        if (!combinedSave) {
            expect(await inTx(tx => readEnvironmentSecretLaunchAdmissionInTx(tx, owner.id, builderPayload)))
                .toMatchObject({ ok: true, grants: [builderGrant] });
            await db.deploymentEnvironment.update({ where: { id: environment.environmentId }, data: { buildMachineId: machineId } });
            expect(await inTx(tx => readEnvironmentSecretLaunchAdmissionInTx(tx, owner.id, builderPayload)))
                .toEqual({ ok: false, error: 'deployment_access_denied' });
            await db.deploymentEnvironment.update({ where: { id: environment.environmentId }, data: { buildMachineId: builderMachineId } });
        }
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const url = `/v1/deployments/environments/${environment.environmentId}/secret-launch-admission`;
            const headers = { 'x-test-user-id': owner.id };
            const read = (payload: object = signed()) => app.inject({ method: 'POST', url, headers, payload });
            const admit = async (expectedRevision: number, expectedTargetLinkRevision: number, content = candidate) => {
                const actionOperationId = crypto.randomUUID();
                const receiptInput = { serverId, environmentId: environment.environmentId, expectedRevision,
                    targetLinkId: linked.targetLinkId, expectedTargetLinkRevision, requestKey: crypto.randomUUID(),
                    actionOperationId, ...content };
                const target = { kind: 'machine' as const, machineId };
                const actionEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: receiptInput };
                const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
                    accountId: owner.id, authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                    actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, machineId, target, requestId: actionEnvelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(actionEnvelope) }, { input: receiptInput });
                const receipt = await inTx(tx => createDeploymentInTx(tx, owner.id, receiptInput, 'deploy', {}, authorization.binding));
                if (!receipt.ok || !('deploymentId' in receipt)) throw new Error(JSON.stringify(receipt));
                return { receipt, receiptInput, authorization, actionOperationId };
            };
            if (combinedSave && originalVariableGrant) {
                const transition = ({ receipt, actionOperationId }: Awaited<ReturnType<typeof admit>>,
                    expectedRevision: number, stage: { kind: 'stage'; state: 'running' }
                    | { kind: 'settle'; state: 'succeeded' | 'failed'; expectedTargetLinkRevision?: number }) => {
                    const transitionBody = { serverId, environmentId: environment.environmentId, deploymentId: receipt.deploymentId,
                        actionOperationId, machineId, installationId, expectedRevision, ...stage };
                    return inTx(tx => transitionDeploymentInTx(tx, owner.id, { ...transitionBody,
                        proof: signMachineInstallationProof({ payload: { version: 1, machineId, installationId, accountId: owner.id,
                            deploymentTransition: { serverId, environmentId: environment.environmentId, deploymentId: receipt.deploymentId,
                                actionOperationId, expectedRevision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(transitionBody) },
                        }, privateKey: keys.secretKey }) }));
                };
                let environmentRevision = bound.revision;
                let targetLinkRevision = linked.targetLinkRevision;
                if (edit === 'replacement') {
                    // A serving rollout must not excuse retention on the separate build installation.
                    const predecessor = await admit(environmentRevision, targetLinkRevision, await artifact('deployment-receipt.v1'));
                    const started = await transition(predecessor, predecessor.receipt.deploymentRevision, { kind: 'stage', state: 'running' });
                    if (!started.ok || !('deploymentRevision' in started)) throw new Error(JSON.stringify(started));
                    expect(await transition(predecessor, started.deploymentRevision,
                        { kind: 'settle', state: 'succeeded', expectedTargetLinkRevision: targetLinkRevision }))
                        .toMatchObject({ ok: true, state: 'succeeded' });
                    environmentRevision = (await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.environmentId } })).revision;
                    targetLinkRevision = (await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: linked.targetLinkId } })).revision;
                }
                const execution = await admit(environmentRevision, targetLinkRevision);
                const { receipt, actionOperationId } = execution;
                const running = await transition(execution, receipt.deploymentRevision, { kind: 'stage', state: 'running' });
                if (!running.ok || !('deploymentRevision' in running)) throw new Error(JSON.stringify(running));
                expect(running.state).toBe('running');
                const installed = async (installation: typeof originalBuilder, secretKey: Uint8Array,
                    deploymentId = receipt.deploymentId, operationId = actionOperationId) => {
                    const demand: EnvironmentSecretLaunchAdmissionBodyV1 = { ...body, ...installation,
                        materialization: { kind: 'deployment', deploymentId, actionOperationId: operationId } };
                    return EnvironmentSecretLaunchAdmissionResultV1Schema.parse((await read({ ...demand,
                        proof: signMachineInstallationProof({ payload: { version: 1, ...installation, accountId: owner.id,
                            deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(demand) },
                        }, privateKey: secretKey }) })).json());
                };
                const materialize = async (definition: typeof originalContent, installation: typeof originalBuilder,
                    secretKey: Uint8Array, grants: readonly MachineSecretGrantV1[]) => {
                    const { xWingSeed } = await machineSecretGrantTestKeys(secretKey);
                    try {
                        const opened = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: environment.environmentId,
                            ...installation, installationXWingSeed: xWingSeed, phase: 'build', bindings: definition.bindings,
                            grants, assertCurrent: async () => {} });
                        try { return { ...opened.env }; } finally { opened.dispose(); }
                    } finally { xWingSeed.fill(0); }
                };
                const before = await installed(originalBuilder, builderKeys.secretKey);
                expect(before).toEqual({ ok: true, grants: expect.arrayContaining([builderGrant, originalVariableGrant]) });
                if (!before.ok) throw new Error(before.error);
                expect(await materialize(originalContent, originalBuilder, builderKeys.secretKey, before.grants))
                    .toMatchObject({ BUILD_MODE: 'release', BUILD_TOKEN: originalSecret });
                const replaced = edit === 'replacement';
                const routedToRuntime = replaced && mode === 'e2ee';
                const removed = edit === 'removal';
                const newSecret = replaced ? 'replacement-credential' : originalSecret;
                let nextRevision = resource.value.revision;
                if (replaced) {
                    const rotated = await inTx(tx => updateSavedSecretResourceInTx(tx, { accountId: owner.id,
                        resourceId, expectedRevision: nextRevision, displayName: 'Runtime credential', kind: 'token',
                        storedContent: storedContent(newSecret) }));
                    if (!rotated.ok) throw new Error(rotated.error);
                    nextRevision = rotated.value.revision;
                }
                const newVariable = variable('NEW_BUILD_MODE', 'debug');
                const updatedContent = DeploymentEnvironmentContentV1Schema.parse({ ...originalContent,
                    retainPreviousDeployments: edit === 'setting' ? 2 : originalContent.retainPreviousDeployments,
                    bindings: [originalVariable, ...(removed ? [] : [{ ...buildBinding, phase: routedToRuntime ? 'runtime' : 'build',
                        source: { ...bindingSource, resourceRevision: nextRevision } }]), ...(edit === 'new variable' ? [newVariable] : [])] });
                const futureGrants = [
                    await variableGrant(originalVariable, futureBuilder, futureBuilderKeys.secretKey),
                    ...(removed || routedToRuntime ? [] : [await seal({ ...secretSubject, ...futureBuilder, resourceRevision: nextRevision },
                        futureBuilderKeys.secretKey, { kind: 'secret', value: newSecret })]),
                    ...(edit === 'new variable' ? [await variableGrant(newVariable, futureBuilder, futureBuilderKeys.secretKey)] : []),
                ];
                const runtimeGrantForFormerBuilder = routedToRuntime
                    ? await seal({ ...secretSubject, ...originalBuilder, resourceRevision: nextRevision }, builderKeys.secretKey,
                        { kind: 'secret', value: newSecret }) : null;
                const nextGrants = runtimeGrantForFormerBuilder ? [...futureGrants, runtimeGrantForFormerBuilder,
                    await seal({ ...secretSubject, machineId, installationId, resourceRevision: nextRevision }, keys.secretKey,
                        { kind: 'secret', value: newSecret })] : futureGrants;
                const env = createEnvKeyScope(['HAPPIER_FEATURE_DEPLOYMENTS__ENABLED']);
                env.patch({ HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1' });
                const save = await app.inject({ method: 'PATCH', url: `/v1/deployments/environments/${environment.environmentId}`, headers,
                    payload: { serverId, environmentId: environment.environmentId, expectedRevision: receipt.revision,
                        ...await artifact('deployment-environment.v1', updatedContent), patch: { buildMachineId: futureBuilderMachineId },
                        preparedBindings: { grants: nextGrants,
                            referencedSavedSecretRevisions: captureDeploymentBindingSavedSecretRevisionsV1(updatedContent.bindings) } } })
                    .finally(() => env.restore());
                expect(save.statusCode, save.body).toBe(200);
                const after = await installed(originalBuilder, builderKeys.secretKey);
                if (!after.ok) throw new Error(after.error);
                const carriedGrants = replaced || removed
                    ? [originalVariableGrant, ...(runtimeGrantForFormerBuilder ? [runtimeGrantForFormerBuilder] : [])] : before.grants;
                expect(after.grants).toEqual(expect.arrayContaining(carriedGrants));
                expect(after.grants).toHaveLength(carriedGrants.length);
                const carried = materialize(originalContent, originalBuilder, builderKeys.secretKey, after.grants);
                if (replaced || removed) {
                    await expect(carried).rejects.toMatchObject({ code: 'secret_missing',
                        details: { missingRequiredSecretNames: ['BUILD_TOKEN'] } });
                } else {
                    expect(await carried).toMatchObject({ BUILD_MODE: 'release', BUILD_TOKEN: originalSecret });
                }
                expect(await installed(futureBuilder, futureBuilderKeys.secretKey)).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                if (edit === 'new variable') {
                    await settleDeploymentsOnControllerOffline(machineId, new Date());
                    expect(await db.deployment.findUniqueOrThrow({ where: { id: receipt.deploymentId } }))
                        .toMatchObject({ state: 'outcome_unknown', settledAt: expect.any(Date) });
                } else {
                    const settled = await (removed
                        ? inTx(tx => requestCancelDeploymentInTx(tx, owner.id, { serverId, environmentId: environment.environmentId,
                            deploymentId: receipt.deploymentId, expectedReceiptRevision: running.deploymentRevision }))
                        : transition(execution, running.deploymentRevision, replaced ? { kind: 'settle', state: 'failed' }
                            : { kind: 'settle', state: 'succeeded', expectedTargetLinkRevision: targetLinkRevision }));
                    expect(settled).toMatchObject({ ok: true, state: removed ? 'outcome_unknown' : replaced ? 'failed' : 'succeeded' });
                }
                expect(await installed(originalBuilder, builderKeys.secretKey)).toEqual({ ok: false, error: 'deployment_unavailable' });
                const current = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.environmentId } });
                const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: linked.targetLinkId } });
                const next = await admit(current.revision, link.revision, await artifact('deployment-receipt.v1'));
                expect(await installed(originalBuilder, builderKeys.secretKey, next.receipt.deploymentId, next.actionOperationId))
                    .toEqual(builderAlsoRunsWorkload ? { ok: true, grants: runtimeGrantForFormerBuilder ? [runtimeGrantForFormerBuilder] : [] }
                        : { ok: false, error: 'deployment_access_denied' });
                const newDelivery = await installed(futureBuilder, futureBuilderKeys.secretKey, next.receipt.deploymentId, next.actionOperationId);
                expect(newDelivery).toEqual({ ok: true, grants: expect.arrayContaining(futureGrants) });
                if (!newDelivery.ok) throw new Error(newDelivery.error);
                expect(newDelivery.grants).toHaveLength(futureGrants.length);
                expect(await materialize(updatedContent, futureBuilder, futureBuilderKeys.secretKey, newDelivery.grants))
                    .toEqual({ BUILD_MODE: 'release', ...(removed || routedToRuntime ? {} : { BUILD_TOKEN: newSecret }),
                        ...(edit === 'new variable' ? { NEW_BUILD_MODE: 'debug' } : {}) });
                return;
            }
            let response = await read();
            expect(response.statusCode, response.body).toBe(200);
            const result = EnvironmentSecretLaunchAdmissionResultV1Schema.parse(response.json());
            expect(result).toEqual({ ok: true, grants: [grant] });
            expect(response.body).not.toContain('never-a-transport-value');
            expect(response.body).not.toContain('storedContent');
            expect(response.body).not.toContain('encryptedDataKey');
            const preparationBody = { ...body, materialization: { kind: 'bindings', expectedRevision: bound.revision } };
            const preparationPayload = { ...preparationBody, proof: signMachineInstallationProof({ payload: {
                version: 1, machineId, installationId, accountId: owner.id,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(
                    EnvironmentSecretLaunchAdmissionBodyV1Schema.parse(preparationBody)) },
            }, privateKey: keys.secretKey }) };
            const prepared = await read(preparationPayload);
            expect(prepared.statusCode, prepared.body).toBe(200);
            const clientPreparation = { kind: 'clientBindings', serverId, environmentId: environment.environmentId,
                expectedRevision: bound.revision };
            const clientPrepared = await read(clientPreparation);
            expect(clientPrepared.statusCode, clientPrepared.body).toBe(200);
            expect(clientPrepared.json()).toEqual(prepared.json());
            for (const authKind of ['terminal', 'api_token', 'account_directory']) {
                const restricted = await app.inject({ method: 'POST', url,
                    headers: { ...headers, 'x-test-auth-token-kind': authKind }, payload: clientPreparation });
                expect(restricted.statusCode).toBe(403);
                expect(restricted.body).not.toContain(grant.sealedContent);
            }
            expect((await read({ ...clientPreparation, expectedRevision: bound.revision + 1 })).statusCode).toBe(409);
            expect((await read({ ...clientPreparation, machineId, installationId })).statusCode).toBe(400);
            const foreignPrepared = await app.inject({ method: 'POST', url,
                headers: { 'x-test-user-id': author.id }, payload: clientPreparation });
            expect(foreignPrepared.statusCode).toBe(team ? 404 : 403);
            expect(foreignPrepared.json()).toEqual({ ok: false,
                error: team ? 'deployment_unavailable' : 'deployment_access_denied' });
            expect(foreignPrepared.body).not.toContain(grant.sealedContent);
            expect(prepared.json()).toMatchObject({ ok: true, grants: expect.arrayContaining([grant, builderGrant]),
                bindingPreparation: { runtimeInstallations: [{ machineId, installationId,
                    mlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                    xWingPublicKey: encodeBase64(await xWingPublicKeyFor(keys.secretKey), 'base64url') }],
                    buildInstallation: { machineId: builderMachineId, installationId: builderInstallationId,
                        mlDsa65PublicKey: Buffer.from(builderKeys.publicKey).toString('base64url'),
                        xWingPublicKey: encodeBase64(await xWingPublicKeyFor(builderKeys.secretKey), 'base64url') } } });
            const builderRead = await read(builderPayload);
            expect(builderRead.statusCode, builderRead.body).toBe(200);
            expect(builderRead.json()).toEqual({ ...result, grants: [builderGrant] });
            const { receipt, receiptInput, authorization, actionOperationId } = await admit(bound.revision, linked.targetLinkRevision);
            const deployedBody: EnvironmentSecretLaunchAdmissionBodyV1 = { ...body,
                materialization: { kind: 'deployment', deploymentId: receipt.deploymentId, actionOperationId } };
            response = await read(signed(deployedBody));
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual(result);
            // Retained pre-projection metadata has no binding identities. Its
            // enrichment must not revoke the builder of this admitted work.
            await db.deploymentEnvironment.update({ where: { id: environment.environmentId }, data: {
                referencedSavedSecretRevisions: [{ resourceId, revision: resource.value.revision }],
            } });
            // Placement prepares future custody while preserving the SAME live
            // rows required by the accepted invocation, without a receipt copy.
            const acceptedRows = await db.machineSecretGrant.findMany({ where: { environmentId: environment.environmentId },
                orderBy: { subjectKey: 'asc' } });
            const futureBuilderGrant: MachineSecretGrantV1 = { ...builderGrant, machineId: futureBuilderMachineId,
                installationId: futureBuilderInstallationId, sealedContent: storedSeal(owner.id, 'future-build-installation-ciphertext') };
            const placement = { serverId, environmentId: environment.environmentId, expectedRevision: receipt.revision,
                ...environmentContent, patch: { buildMachineId: futureBuilderMachineId },
                preparedBindings: { grants: [grant, futureBuilderGrant], referencedSavedSecretRevisions: [{ resourceId, revision: resource.value.revision,
                    requiredBindings: [
                        { purpose: 'variable' as const, phase: 'build' as const },
                        { purpose: 'variable' as const, phase: 'runtime' as const },
                    ] }] } };
            const placed = await inTx(tx => updateDeploymentEnvironmentInTx(tx, owner.id, placement));
            expect(placed, JSON.stringify(placed))
                .toMatchObject({ ok: true, revision: receipt.revision + 1 });
            const retainedRows = await db.machineSecretGrant.findMany({ where: { environmentId: environment.environmentId },
                orderBy: { subjectKey: 'asc' } });
            expect(retainedRows.some(row => row.machineId === futureBuilderMachineId
                && row.installationId === futureBuilderInstallationId && row.contentEnvelope === futureBuilderGrant.sealedContent)).toBe(true);
            for (const row of acceptedRows) expect(retainedRows).toContainEqual(row);
            const bindingRefreshWrites: string[] = [];
            const stopBindingRefresh = observePrismaRequests(db, { before: request => {
                if (request.model === 'MachineSecretGrant' && !request.action.startsWith('find')) bindingRefreshWrites.push(request.action);
            } });
            try {
                expect(await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, owner.id, {
                    serverId, environmentId: environment.environmentId, expectedRevision: receipt.revision + 1,
                    ...environmentContent, ...placement.preparedBindings,
                }))).toMatchObject({ ok: true, revision: receipt.revision + 1 });
                expect(bindingRefreshWrites).toEqual([]);
            } finally { stopBindingRefresh(); }
            expect(await db.machineSecretGrant.findMany({ where: { environmentId: environment.environmentId },
                orderBy: { subjectKey: 'asc' } })).toEqual(retainedRows);
            const replayed = await inTx(tx => createDeploymentInTx(tx, owner.id, receiptInput, 'deploy', {}, authorization.binding));
            expect(replayed).toMatchObject({ ok: true, deploymentId: receipt.deploymentId });
            const acceptedRead = await read(signed(deployedBody));
            expect(acceptedRead.statusCode, acceptedRead.body).toBe(200);
            expect(acceptedRead.json()).toEqual(result);
            const acceptedBuilderBody: EnvironmentSecretLaunchAdmissionBodyV1 = { ...deployedBody,
                machineId: builderMachineId, installationId: builderInstallationId };
            const acceptedBuilderPayload = { ...acceptedBuilderBody, proof: signMachineInstallationProof({ payload: {
                version: 1, machineId: builderMachineId, installationId: builderInstallationId, accountId: owner.id,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(acceptedBuilderBody) },
            }, privateKey: builderKeys.secretKey }) };
            expect((await read(acceptedBuilderPayload)).json()).toEqual({ ...result, grants: [builderGrant] });
            const futureBuilderBody: EnvironmentSecretLaunchAdmissionBodyV1 = { ...deployedBody,
                machineId: futureBuilderMachineId, installationId: futureBuilderInstallationId };
            const futureBuilderPayload = { ...futureBuilderBody, proof: signMachineInstallationProof({ payload: {
                version: 1, machineId: futureBuilderMachineId, installationId: futureBuilderInstallationId, accountId: owner.id,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(futureBuilderBody) },
            }, privateKey: futureBuilderKeys.secretKey }) };
            const substitutedBuilderRead = await read(futureBuilderPayload);
            expect(substitutedBuilderRead.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
            expect(substitutedBuilderRead.body).not.toContain(futureBuilderGrant.sealedContent);
            const wrongOperationBody: EnvironmentSecretLaunchAdmissionBodyV1 = { ...acceptedBuilderBody,
                materialization: { kind: 'deployment', deploymentId: receipt.deploymentId, actionOperationId: crypto.randomUUID() } };
            const wrongOperationRead = await read({ ...wrongOperationBody, proof: signMachineInstallationProof({ payload: {
                version: 1, machineId: builderMachineId, installationId: builderInstallationId, accountId: owner.id,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(wrongOperationBody) },
            }, privateKey: builderKeys.secretKey }) });
            expect(wrongOperationRead.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            expect(wrongOperationRead.body).not.toContain(builderGrant.sealedContent);
            await db.machine.update({ where: { id: builderMachineId }, data: { installationId: crypto.randomUUID() } });
            expect((await read(acceptedBuilderPayload)).json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
            await db.machine.update({ where: { id: builderMachineId }, data: { installationId: builderInstallationId, revokedAt: new Date() } });
            expect((await read(acceptedBuilderPayload)).json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
            await db.machine.update({ where: { id: builderMachineId }, data: { revokedAt: null } });
            expect((await read(acceptedBuilderPayload)).json()).toEqual({ ...result, grants: [builderGrant] });
            await db.deployment.update({ where: { id: receipt.deploymentId }, data: { cancelRequestedAt: new Date() } });
            const cancelledBuilderRead = await read(acceptedBuilderPayload);
            expect(cancelledBuilderRead.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            expect(cancelledBuilderRead.body).not.toContain(builderGrant.sealedContent);
            await db.deployment.update({ where: { id: receipt.deploymentId }, data: { cancelRequestedAt: null } });
            if (edit === 'legacy') return;
            // The launch protocol has no generation recovery admission. Native
            // recovery keeps original material on the Machine; a signed unknown
            // wire kind cannot acquire replacement material from Home.
            const generationBody = { ...body, materialization: { kind: 'generation' as const,
                deploymentId: receipt.deploymentId } };
            const generationPayload = (input = generationBody) => ({ ...input,
                proof: signMachineInstallationProof({ payload: { version: 1, machineId: input.machineId,
                    installationId: input.installationId, accountId: custodian.id, deploymentSecretLaunch: {
                        // Raw future-wire HTTP fixture; signing precedes schema
                        // admission and supplies no internal recovery authority.
                        requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(
                            input as unknown as EnvironmentSecretLaunchAdmissionBodyV1),
                    } }, privateKey: keys.secretKey }) });
            const readGeneration = (input = generationBody) => app.inject({ method: 'POST', url,
                headers: { 'x-test-user-id': custodian.id }, payload: generationPayload(input) });
            // A global failed result may leave a keepPartial member running.
            // No activeDeploymentId or successful aggregate is a read authority.
            await db.deployment.update({ where: { id: receipt.deploymentId }, data: { state: 'failed' } });
            try {
                const generationGrantReads: unknown[] = [], generationResourceReads: unknown[] = [], generationWrites: string[] = [];
                const stopGenerationReads = observePrismaRequests(db, { before: request => {
                    if (request.model === 'MachineSecretGrant') {
                        if (request.action === 'findMany') generationGrantReads.push(request.args);
                        else if (!request.action.startsWith('find')) generationWrites.push(request.action);
                    }
                    if (request.model === 'SavedSecretResource' && request.action === 'findMany') generationResourceReads.push(request.args);
                } });
                const recovered = await readGeneration().finally(stopGenerationReads);
                expect(recovered.statusCode, recovered.body).toBe(400);
                expect(recovered.json()).toEqual({ ok: false, error: 'deployment_invalid' });
                expect(recovered.body).not.toContain(grant.sealedContent);
                expect(generationGrantReads).toEqual([]);
                expect(generationResourceReads).toEqual([]);
                expect(generationWrites).toEqual([]);
            } finally {
                await db.deployment.update({ where: { id: receipt.deploymentId }, data: { state: 'queued' } });
            }
            // Subsequent audience/resource/installation revocation controls must
            // still withdraw this accepted operation's delivery authority.
            // The custodian never joined the Team or Source audience. Installed
            // delivery uses the Source principal's current Machine grant.
            const readInstalled = () => app.inject({ method: 'POST', url,
                headers: { 'x-test-user-id': custodian.id }, payload: { ...deployedBody,
                    proof: signMachineInstallationProof({ payload: { version: 1, machineId, installationId,
                        accountId: custodian.id, deploymentSecretLaunch: {
                            requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(deployedBody),
                        } }, privateKey: keys.secretKey }) } });
            response = await readInstalled();
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual(result);
            if (team) {
                expect(await db.teamMembership.count({ where: { teamId: team.id, accountId: custodian.id } })).toBe(0);
                await db.machineGrant.deleteMany({ where: { principalKind: 'team', machineId, teamId: team.id } });
                response = await readInstalled();
                expect(response.json()).toMatchObject({ ok: false, error: 'machine_unavailable' });
                expect(response.body).not.toContain(grant.sealedContent);
                await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }), machineId } });
                expect((await readInstalled()).json()).toEqual(result);
            }
            expect((await read(signed({ ...deployedBody, materialization: { ...deployedBody.materialization,
                kind: 'deployment', deploymentId: receipt.deploymentId, actionOperationId: 'foreign-operation' } }))).json())
                .toMatchObject({ ok: false, error: 'deployment_unavailable' });
            const writes: string[] = [], resourceSelections: unknown[] = [];
            const stop = observePrismaRequests(db, { before: request => {
                if (!request.action.startsWith('find') && request.model === 'MachineSecretGrant') writes.push(request.action);
                if (request.model === 'SavedSecretResource' && request.action === 'findMany') resourceSelections.push(request.args);
            } });
            try {
                await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: source.source.id,
                    expectedRevision: source.source.revision, patch: { audience: [] } }));
                // Unrelated Environment content revision never changes exact grant custody.
                await db.deploymentEnvironment.update({ where: { id: environment.environmentId }, data: { revision: { increment: 1 } } });
                response = await read();
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual(result);
                expect(writes).toEqual([]);
                // Binding admission records consent; withdrawal prunes stored
                // seals at the resource writer, so delivery does not re-admit it.
                expect(resourceSelections).toEqual([]);
            } finally { stop(); }
            // Preparation is a current writer read, unlike runtime delivery's
            // author/revision-independent exact installation subject.
            expect((await read(preparationPayload)).json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
            expect((await read({ ...signed(), targetLinkId: 'substituted-link' })).statusCode).toBe(403);
            expect((await read(signed({ ...body, installationId: 'replaced-installation' }))).statusCode).toBe(403);
            expect((await app.inject({ method: 'POST', url, payload: signed() })).statusCode).toBe(401);
            // Withdrawal deletes obsolete ciphertext. The host's known bindings
            // still require exact material; an empty private read cannot launch it.
            expect(await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: author.id, resourceId,
                expectedRevision: resource.value.revision, accountGrants: [], teamGrants: [], groupGrants: [] }))).toMatchObject({ ok: true });
            response = await read();
            expect(response.json()).toEqual({ ok: true, grants: [] });
            expect(response.body).not.toContain(grant.sealedContent);
            expect(await db.machineSecretGrant.count({ where: { environmentId: environment.environmentId } })).toBe(0);
            const withdrawnAccepted = await read(signed(deployedBody));
            expect(withdrawnAccepted.json()).toEqual({ ok: true, grants: [] });
            expect(withdrawnAccepted.body).not.toContain(grant.sealedContent);
            const withdrawnGeneration = await readGeneration();
            expect(withdrawnGeneration.statusCode, withdrawnGeneration.body).toBe(400);
            expect(withdrawnGeneration.json()).toEqual({ ok: false, error: 'deployment_invalid' });
            expect(withdrawnGeneration.body).not.toContain(grant.sealedContent);
            // An empty delivery read is not Source authority. Even the still-valid
            // installation proof must observe the canonical Source on each read.
            await db.account.update({ where: { id: owner.id }, data: { status: 'suspended' } });
            response = await read();
            expect(response.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            expect(response.body).not.toContain(grant.sealedContent);
        });
    });
});
