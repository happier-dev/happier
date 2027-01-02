import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRpcRequestV1, signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { DEPLOYMENT_BACKUP_BINDINGS_CHILD_ROLE_V1, selectDeploymentReviewedChildPlanV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent, encodePlainArtifactStoredContent,
    DeploymentTargetLinkInputV1Schema, DeploymentEnvironmentCreateIntentInputV1Schema, SOCKET_RPC_EVENTS,
    ArtifactJsonCreateHttpInputV1Schema, ArtifactJsonUpdateHttpInputV1Schema, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1, createDeploymentV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentTemplateInstantiateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { EnvironmentSecretClientBindingsInputV1Schema } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationBindingV1Schema,
    ExternalActionExecutionAuthorizationV1Schema, projectDeploymentPreparationAdmissionV1, type ExternalActionExecutionAuthorizationV1,
    createDeploymentCandidatePublicationV1, createDeploymentLinkContentArtifactIdV1,
    createDeploymentEnvironmentContentArtifactIdV1, type ReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createHostReviewedChildPortV1, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploymentDeployAdmissionInputV1Schema, DeploymentEnvironmentCreateStorageInputV1Schema, DeploymentReceiptResultV1Schema,
    DeploymentTargetLinkCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { nameArtifactProjectSourceV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { newProjectSourceIdV1 } from '@happier-dev/protocol/projects/sources/projectSourceIdentityV1';
import { prepareRuntimeTargetCreateForHost } from '../../../../cli/src/deployments/runtimeTargetCreateForHost';
import { auth } from '@/app/auth/auth';
import type { Server } from 'socket.io';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { MachineProvisionerContributionV1Schema, defineMachineProvisionerSchemas, MachineProvisionerCheckResultProtocolV1Schema,
    MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { type createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { buildItemSharesKvKeyV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { registerTeamMemberRoutes } from '@/app/teams/memberships/registerTeamMemberRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { computeExternalActionRequestEnvelopeDigestV1, computeExternalActionMachineRpcParamsDigestV1, encodeReviewedActionChildHttpProofV1, encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { DeploymentChildRpcV1Schema, projectDeploymentChildRoutingV1, DeploymentDomainMutationResultV1Schema, deploymentDomainObservationProofPayloadV1 } from '@happier-dev/protocol';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { readAdmittedExternalActionMachineInTx } from '@/app/auth/externalActionHandoffAdmission';
import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { authorizeMachineRpcRequest } from '../../../../cli/src/api/machine/machineRpcAuthorization';
import { verifyExternalActionMachineRpcExecution, verifyExternalActionDomainExecutionRequest,
    isDeploymentNativeHttpPurpose } from '@/app/auth/externalActionExecutionAuthorization';
import { ManagedControlAdmissionInputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { db } from '@/storage/db';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { machineSecretGrantTestKeys } from '@/testkit/machineSecretGrantKeys.testkit';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { DeploymentBindingsSetInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { createRequesterCurrentnessSocketHarness } from '../../../../cli/src/testkit/backends/requesterCurrentnessSocketHarness';
import { admitRequesterAccountActionContext } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterBoundDeploymentActionDeps } from '../../../../cli/src/daemon/externalActions/deploymentActionDeps';
import * as installationStore from '../../../../cli/src/daemon/identity/store';
import { inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import { createProjectSourceInTx, readProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createExternalActionAuthorizedRequestHeaders, projectExternalActionRequesterHttpAuthorization } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { createDaemonDeploymentActionDeps } from '../../../../cli/src/deployments/createDaemonDeploymentActionDeps';
import { createDeploymentArtifactForHost } from '../../../../cli/src/deployments/createArtifactForHost';
import { ArtifactEncryptionMaterialUnavailableError, createAccountArtifactStore, createCredentialedAccountArtifactStore } from '../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createEnvironmentDeployerArtifactStore } from '../../../../cli/src/deployments/openEnvironmentArtifactForHost';
import { createPrepareDeploymentBindingsForHost } from '../../../../cli/src/deployments/secrets/prepareDeploymentBindingsForHost';
import { createMachineContentCodec } from '../../../../cli/src/api/machine/machineStoredContent';
import { createDeploymentPreparationContentArtifactIdV1, createDeploymentPreparationEnvironmentIdV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1,
    DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, deploymentCopyDataLinkChildRoleV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { MACHINE_SERVICE_ADOPT_ACTION_ID } from '@happier-dev/protocol/local/services/actionIdsV1';
import { createDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { listDeploymentTargetLinksInTx } from './deploymentTargetLinkReadService';
import { sealEnrolledRecipientKey } from './deploymentAccountRecipient.testkit';
import { isDeploymentPreparationAuthorizedInTx, isDeploymentPreparationHttpPurposeInTx,
    readDeploymentCreateHttpPurposeInTx, readDeploymentLinkPreparationHttpPurpose,
    readDeploymentPreparationAuthorizationInTx } from './deploymentPreparationAuthorization';

describe('reviewed create preparation authority', () => {
    const serverId = `srv_${'b'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-create-preparation-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    const token = (accountId: string) => auth.createToken(accountId, undefined,
        { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const bearer = (value: string) => ({ ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${value}` });
    const environmentsPath = '/v1/deployments/environments';

    function deploymentClient(app: ReturnType<typeof createAuthenticatedTestApp>, machine: {
        id: string; installationId: string; privateKey: Uint8Array;
    }) {
        const target = { kind: 'machine' as const, machineId: machine.id };
        const signedHeaders = (root: ExternalActionExecutionAuthorizationV1, request: Readonly<{ method: string; path: string; body?: unknown }>) => ({
            ...currentAccountStoredContentCompatibilityHeaders,
            ...createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: root.binding.actionId,
                target, installationId: machine.installationId, ...request, privateKey: machine.privateKey }),
        });
        const mint = (rootActionId: string, value: string, envelope: ReturnType<typeof sealExternalActionRequestV2>
            | Readonly<{ v: 1; requestId: string; target: typeof target; input: unknown }>) => app.inject({
            method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(rootActionId),
            headers: bearer(value), payload: { v: 1, envelope, machineId: machine.id },
        });
        const save = (root: ExternalActionExecutionAuthorizationV1, body: ReturnType<typeof DeploymentEnvironmentCreateStorageInputV1Schema.parse>) => app.inject({
            method: 'POST', url: environmentsPath, payload: body, headers: signedHeaders(root, { method: 'POST', path: environmentsPath, body }),
        });
        async function reserve(input: {
            accountId: string; custodianAccountId: string; token: string; environmentId: string; projectSourceId: string;
            contentArtifactId: string; linkArtifactId: string; owner: Parameters<typeof createDeploymentArtifactForHost>[0]['owner'];
            artifacts: ReturnType<typeof createCredentialedAccountArtifactStore>; title: string;
            envelope: (actionId: string, actionInput: unknown) => Parameters<typeof mint>[2];
        }) {
            const readPath = `${environmentsPath}/${input.environmentId}?serverId=${serverId}`;
            const current = await app.inject({ method: 'GET', url: readPath, headers: bearer(input.token) });
            expect(current.statusCode, current.body).toBe(200);
            const detail = current.json<{ environment: { revision: number }; targetLinks: Array<{ id: string; revision: number }> }>();
            const targetLink = detail.targetLinks[0]!;
            const deployAction = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
            const authored = { serverId, environmentId: input.environmentId, targetLinkId: targetLink.id, requestKey: crypto.randomUUID() };
            const admitted = await mint(deployAction, input.token, input.envelope(deployAction, authored));
            expect(admitted.statusCode, admitted.body).toBe(200);
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(admitted.json());
            expect(root.binding).toMatchObject({ accountId: input.accountId, custodianAccountId: input.custodianAccountId });
            const candidate = root.binding.deploymentCandidatePublication;
            expect(candidate).toMatchObject({ environmentId: input.environmentId, source: { id: input.projectSourceId } });
            const authorizationHeaders: Parameters<typeof input.artifacts.create>[0]['authorizationHeaders'] = async request => signedHeaders(root, request);
            const readOptions = { expectedOwner: input.owner, prepareRecipients: false, includeSharedAudience: false, authorizationHeaders };
            for (const artifactId of [input.contentArtifactId, input.linkArtifactId]) {
                expect(await input.artifacts.read(artifactId, readOptions)).toMatchObject({ artifactId, body: expect.any(String) });
            }
            const receipt = await createDeploymentArtifactForHost({ artifacts: input.artifacts, owner: input.owner,
                projectSourceId: input.projectSourceId, environmentId: input.environmentId,
                receiptOf: { targetLinkArtifactId: input.linkArtifactId }, async assertCurrent() {},
                content: { artifactId: candidate!.contentArtifactId, prepareRecipients: true,
                    header: { kind: 'deployment-receipt.v1', title: input.title }, body: JSON.stringify(createDeploymentV1().content.v),
                    authorizationHeaders },
            });
            const body = DeploymentDeployAdmissionInputV1Schema.parse({ ...authored, actionOperationId: authored.requestKey,
                expectedRevision: detail.environment.revision, expectedTargetLinkRevision: targetLink.revision,
                contentArtifactId: receipt.artifactId, contentHeaderVersion: receipt.revision.headerVersion,
                contentBodyVersion: receipt.revision.bodyVersion });
            const deployPath = `${environmentsPath}/${input.environmentId}/deploy`;
            const reserved = await app.inject({ method: 'POST', url: deployPath, payload: body,
                headers: signedHeaders(root, { method: 'POST', path: deployPath, body }) });
            expect(reserved.statusCode, reserved.body).toBe(200);
            const result = DeploymentReceiptResultV1Schema.parse(reserved.json());
            expect(result).toMatchObject({ ok: true, state: 'queued' });
            if (!result.ok || !('deploymentId' in result)) throw new Error('Expected a reserved deployment');
            expect(await db.deployment.findUnique({ where: { id: result.deploymentId } })).toMatchObject({
                environmentId: input.environmentId, targetLinkId: targetLink.id, requestedByAccountId: input.accountId,
                contentArtifactId: receipt.artifactId, state: 'queued', acceptedControllerMachineId: machine.id,
            });
            return result;
        }
        return { mint, save, signedHeaders, reserve };
    }

    function registerDeploymentClientRoutes(app: ReturnType<typeof createAuthenticatedTestApp>,
        dispatch: NonNullable<Parameters<typeof registerExternalActionRoutes>[1]>['dispatch']
            = async () => { throw new Error('Unexpected daemon dispatch'); }) {
        registerExternalActionRoutes(app, { dispatch });
        registerDeploymentRoutes(app);
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
    }

    it.each([
        { project: 'existing', requesterMode: 'encrypted' },
        { project: 'new', requesterMode: 'encrypted' },
        { project: 'new', requesterMode: 'plain' },
    ] as const)('preserves Team custody with a $requesterMode requester in the $project Project', async ({ project, requesterMode }) => {
        const [custodian, reader] = await Promise.all([createRotatedE2eeAccount(), createRotatedE2eeAccount()]);
        const encryptedRequester = requesterMode === 'encrypted' ? await createRotatedE2eeAccount() : undefined;
        const requester = encryptedRequester ?? await db.account.create({ data: { encryptionMode: 'plain' },
            select: { id: true, tokenEpoch: true } }).then(({ id, tokenEpoch }) => ({ accountId: id, tokenEpoch }));
        const team = await db.team.create({ data: { name: 'Deployment team' } });
        const owner = { kind: 'team' as const, teamId: team.id };
        const promoteRequester = project === 'existing' && requesterMode === 'encrypted';
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: custodian.accountId, role: 'owner' },
            { teamId: team.id, accountId: reader.accountId, role: 'member' },
            { teamId: team.id, accountId: requester.accountId, role: promoteRequester ? 'member' : 'admin' },
        ] });
        const installation = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        const machineKey = nacl.randomBytes(32);
        const machineOwnerEnvelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
            recipientPublicKey: custodian.retiredContent.publicKey, randomBytes: nacl.randomBytes });
        const { id: machineId } = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.accountId,
            active: true, metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: machineKey, encryptionVariant: 'dataKey' })
                .encodeStored({ host: 'Team computer' }),
            dataEncryptionKey: machineOwnerEnvelope,
            installationId, installationMlDsa65PublicKey: installation.publicKey, operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                ownerShareAdmission: { protocolVersions: [1] } },
        } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.accountId,
            machineId, principal: owner, level: promoteRequester ? 'view' : 'admin' }))).toMatchObject({ kind: 'saved' });
        for (const account of encryptedRequester ? [reader, encryptedRequester] : [reader]) {
            const recipient = await sealEnrolledRecipientKey(account.accountId, machineKey, 'machine');
            await db.machineKeyEnvelope.create({ data: { machineId, recipientAccountId: account.accountId,
                encryptedDataKey: privacyKit.decodeBase64(recipient.encryptedDataKey),
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(machineOwnerEnvelope),
                recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
            } });
        }
        const newProject = { name: 'Team Project', requestKey: crypto.randomUUID(), owner };
        const existingSource = project === 'existing' ? await inTx(tx => createProjectSourceInTx(tx, custodian.accountId, {
            serverId, ...newProject,
        })) : undefined;
        if (existingSource && !existingSource.ok) throw new Error('Expected the Team Project');
        const selectedProject = existingSource ? { projectSourceId: existingSource.source.id } : { newProject };
        const firstTargetLink = { machines: [{ machineId, installationId }] };
        const storageBase = { serverId, ...selectedProject, requestKey: crypto.randomUUID(),
            protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'members' as const,
            controllerMachineId: machineId, buildMachineId: machineId };
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...storageBase, mode: 'apply',
            name: 'Colleague deployment', definition: { from: 'compose', document: 'services: {app: {image: nginx:1}}',
                profiles: [], services: ['app'] }, firstTargetLink });
        const encryption = (account: typeof custodian) => ({ type: 'dataKey' as const, publicKey: account.retiredContent.publicKey,
            machineKey: account.retiredContent.secretKey, contentRoot: account.rotatedRoot });
        const [custodianToken, readerToken, requesterToken] = await Promise.all([
            token(custodian.accountId), token(reader.accountId), token(requester.accountId),
        ]);
        const actionId = DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1;
        const target = { kind: 'machine' as const, machineId };
        const seal = (rootActionId: string, rootInput: unknown, account?: typeof custodian) => {
            const requestId = crypto.randomUUID();
            return account ? sealExternalActionRequestV2({ input: rootInput, material: { ...encryption(account), machineKey },
                randomBytes: nacl.randomBytes, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                binding: { serverIdentityId: serverId, actionId: rootActionId, accountId: account.accountId, target, requestId,
                    authentication: { kind: 'account', tokenEpoch: account.tokenEpoch } },
            }) : { v: 1 as const, requestId, target, input: rootInput };
        };

        const ownerIdentity = { homeId: serverId, accountId: custodian.accountId, machineId, installationId };
        const manager = { kind: 'account', accountId: requester.accountId } as const;
        let metadata: Record<string, unknown> = {};
        let metadataVersion = 0;
        const port: MachineMetadataFieldPortV1 = {
            read: async () => ({ status: 'ready', metadata, metadataVersion }),
            compareAndSwap: async input => {
                metadata = input.metadata;
                return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
            },
        };
        const share = (principal: typeof owner | typeof manager, role: 'use' | 'manage') => updateMachineOwnerShareStatementV1({
            port, identity: ownerIdentity, contentRoot: custodian.rotatedRoot, randomBytes: nacl.randomBytes, change: { principal, role },
        });
        await withAuthenticatedTestApp(app => {
            registerDeploymentClientRoutes(app);
            registerTeamMemberRoutes(app);
        }, async app => {
            const client = deploymentClient(app, { id: machineId, installationId, privateKey: installation.secretKey });
            if (promoteRequester) {
                expect(await share(owner, 'use')).toBe('applied');
                await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: requester.accountId } },
                    data: { role: 'admin' } });
                const useOnly = await client.mint(actionId, requesterToken, seal(actionId, input, encryptedRequester));
                expect(useOnly.statusCode, useOnly.body).toBe(403);
                expect(useOnly.json()).toMatchObject({ failureCause: { errorCode: 'machine_manage_required' } });
                expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.accountId,
                    machineId, principal: manager, level: 'admin' }))).toMatchObject({ kind: 'saved' });
            }
            const envelope = seal(actionId, input, encryptedRequester);
            const minted = await client.mint(actionId, requesterToken, envelope);
            const authorization = await (async () => {
                if (encryptedRequester) {
                    expect(minted.statusCode, minted.body).toBe(200);
                    const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
                    expect(root.binding.admittedMachineRole).toBe('manage');
                    return root;
                }
                expect(minted.statusCode, minted.body).toBe(409);
                expect(minted.json()).toMatchObject({ code: 'target_unavailable',
                    failureCause: { errorCode: 'recipient_encryption_incompatible' } });
                // Exercise Home storage from an already admitted root for this mixed-mode pair.
                return auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
                    accountId: requester.accountId, authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
                    actionId, requestId: envelope.requestId, target, machineId, installationId, custodianAccountId: custodian.accountId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
                }, { input });
            })();
            expect(authorization.binding).toMatchObject({ accountId: requester.accountId, custodianAccountId: custodian.accountId });
            if (promoteRequester) {
                const { binding } = authorization;
                const { authentication } = binding;
                const admission = await readAdmittedExternalActionMachineInTx(db, binding, machineId, installationId);
                if (!admission || !authentication) throw new Error('Expected the Home-admitted Account Create');
                const { kind: _kind, accessClass: _accessClass, ...machineAdmission } = admission;
                // Substitute the relay transport and consume the signed root issued by the real Create route.
                const admitCreate = () => authorizeMachineRpcRequest({
                    method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
                    authorization: ACTION_API_SERVER_ORIGIN,
                    machineAdmission,
                    params: { actionId, envelope, executionAuthorization: authorization, placement: { machineId, target },
                        principal: { accountId: binding.accountId, authentication, authority: 'present_user' } },
                }, {
                    machineId, resolveInstallationId: () => installationId, resolveCustodianAccountId: async () => custodian.accountId,
                    resolveHomeServerIdentityId: async () => serverId,
                    verifyMachineAdmission: async () => { throw new Error('Expected authenticated Home admission'); },
                    readOwnerShareCustody: () => ({ installed: { token: custodianToken }, read: async () => ({
                        accountId: custodian.accountId, contentRoot: custodian.rotatedRoot,
                        statement: metadata.ownerShareStatement, metadataVersion,
                    }) }),
                }, 'authenticated_home_socket');
                expect(await admitCreate()).toMatchObject({ ok: false, errorCode: MACHINE_OWNER_SHARE_REQUIRED,
                    admissionPredicate: 'machine_admission' });
                expect(await share(manager, 'manage')).toBe('applied');
                expect(await admitCreate()).toMatchObject({ ok: true });
            }
            const url = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(url, async () => {
                const store = (account: typeof custodian, value: string) =>
                    createCredentialedAccountArtifactStore({ token: value, encryption: encryption(account) }, { serverIdentityId: serverId });
                const writer = store(custodian, custodianToken);
                const environmentBody = JSON.stringify({ ...createDeploymentEnvironmentDetailV1().content, name: input.name });
                const linkBody = JSON.stringify({ services: ['private-app'] });
                const prepare = async (root: ExternalActionExecutionAuthorizationV1) => {
                    const preparedEnvironmentId = createDeploymentPreparationEnvironmentIdV1(root.binding);
                    const projectSourceId = existingSource?.source.id ?? newProjectSourceIdV1(preparedEnvironmentId);
                    const publish = async (slot: 'environment' | 'runtimeLink', kind: string, body: string) => {
                        const artifactId = createDeploymentPreparationContentArtifactIdV1(root.binding, slot);
                        const created = await writer.create({ artifactId, owner, savedBy: null, body,
                            header: nameArtifactProjectSourceV1({ kind, title: input.name, environmentId: preparedEnvironmentId }, projectSourceId, owner) });
                        return { contentArtifactId: created.artifactId, contentHeaderVersion: created.revision.headerVersion,
                            contentBodyVersion: created.revision.bodyVersion };
                    };
                    const environment = await publish('environment', 'deployment-environment.v1', environmentBody);
                    const link = await publish('runtimeLink', 'deployment-target-link.v1', linkBody);
                    const payload = DeploymentEnvironmentCreateStorageInputV1Schema.parse({ ...storageBase, preparedEnvironmentId,
                        definitionCommitment: 'a'.repeat(43), ...environment, firstTargetLink: { ...firstTargetLink, ...link } });
                    return { preparedEnvironmentId, projectSourceId, environment, link, payload };
                };
                const { preparedEnvironmentId, projectSourceId, environment, link, payload } = await prepare(authorization);
                const stored = await db.artifact.findMany({ where: { id: { in: [environment.contentArtifactId, link.contentArtifactId] } } });
                expect(stored).toHaveLength(2);
                for (const artifact of stored) {
                    expect(artifact).toMatchObject({ accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'e2ee',
                        bodyWrittenBy: custodian.accountId });
                }
                expect(await db.artifact.count({ where: { accountId: requester.accountId } })).toBe(0);
                const first = await client.save(authorization, payload);
                if (!encryptedRequester) {
                    expect(first.statusCode, first.body).toBe(403);
                    expect(first.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                    expect(await db.projectSource.findUnique({ where: { id: projectSourceId } })).toBeNull();
                    expect(await db.artifactKeyEnvelope.count({ where: { recipientAccountId: requester.accountId,
                        artifactId: { in: [environment.contentArtifactId, link.contentArtifactId] } } })).toBe(0);
                    return;
                }
                expect(first.statusCode, first.body).toBe(200);
                // Retry the same authored key after losing the response, through a fresh signed invocation and publication.
                const renewed = await client.mint(actionId, requesterToken, seal(actionId, input, encryptedRequester));
                expect(renewed.statusCode, renewed.body).toBe(200);
                const freshRoot = ExternalActionExecutionAuthorizationV1Schema.parse(renewed.json());
                expect(freshRoot.binding.requestId).not.toBe(authorization.binding.requestId);
                const freshPreparation = await prepare(freshRoot);
                expect(freshPreparation.preparedEnvironmentId).not.toBe(preparedEnvironmentId);
                expect(freshPreparation.payload.requestKey).toBe(payload.requestKey);
                const retry = await client.save(freshRoot, freshPreparation.payload);
                expect(retry.statusCode, retry.body).toBe(200);
                expect(retry.json()).toMatchObject({ ok: true, replayed: true, environmentId: preparedEnvironmentId, projectSourceId });
                expect(await db.deploymentEnvironment.findUnique({ where: { id: freshPreparation.preparedEnvironmentId } })).toBeNull();
                if (project === 'new') expect(await db.projectSource.findUnique({ where: { id: freshPreparation.projectSourceId } })).toBeNull();
                expect(await db.deploymentEnvironment.findMany({ where: { projectSourceId },
                    select: { id: true, createdByAccountId: true, runtimeTargetLinkId: true } })).toEqual([
                    { id: preparedEnvironmentId, createdByAccountId: requester.accountId, runtimeTargetLinkId: expect.any(String) },
                ]);
                const links = await db.deploymentTargetLink.findMany({ where: { environmentId: preparedEnvironmentId },
                    select: { id: true, createdByAccountId: true } });
                expect(links).toEqual([{ id: expect.any(String), createdByAccountId: requester.accountId }]);
                const readPath = `${environmentsPath}/${preparedEnvironmentId}?serverId=${serverId}&includeArtifacts=true`;
                const reopen = async (account: typeof custodian, value: string) => {
                    const response = await app.inject({ method: 'GET', url: readPath, headers: bearer(value) });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true,
                        environment: { owner, createdByAccountId: requester.accountId, runtimeTargetLinkId: links[0]!.id,
                            capabilities: { read: true, deploy: true } },
                        targetLinks: links,
                        artifacts: expect.arrayContaining([expect.objectContaining({ id: environment.contentArtifactId, owner })]),
                    });
                    const artifacts = store(account, value);
                    const readOptions = { expectedOwner: owner, prepareRecipients: false, includeSharedAudience: false };
                    expect(await artifacts.read(environment.contentArtifactId, readOptions))
                        .toMatchObject({ owner, body: environmentBody });
                    expect(await artifacts.read(link.contentArtifactId, readOptions))
                        .toMatchObject({ owner, body: linkBody });
                };
                const reserve = (account: typeof custodian, value: string) => client.reserve({
                    accountId: account.accountId, custodianAccountId: custodian.accountId, token: value, environmentId: preparedEnvironmentId,
                    projectSourceId, contentArtifactId: environment.contentArtifactId, linkArtifactId: link.contentArtifactId, owner,
                    artifacts: store(account, value), title: input.name, envelope: (deployAction, authored) => seal(deployAction, authored, account),
                });
                const cancel = async (deployment: Awaited<ReturnType<typeof reserve>>, value: string) => {
                    const cancelled = await app.inject({ method: 'POST', url: `${environmentsPath}/${preparedEnvironmentId}/deployments/${deployment.deploymentId}/transitions`,
                        headers: bearer(value), payload: { serverId, environmentId: preparedEnvironmentId, deploymentId: deployment.deploymentId,
                            expectedReceiptRevision: deployment.deploymentRevision, kind: 'cancel' } });
                    expect(cancelled.statusCode, cancelled.body).toBe(200);
                };
                await cancel(await reserve(encryptedRequester, requesterToken), requesterToken);
                await reopen(custodian, custodianToken);
                await reopen(reader, readerToken);
                await cancel(await reserve(custodian, custodianToken), custodianToken);
                await cancel(await reserve(reader, readerToken), readerToken);
                const left = await app.inject({ method: 'POST', url: '/v1/teams/members/leave', headers: bearer(requesterToken),
                    payload: { v: 1, teamId: team.id } });
                expect(left.statusCode, left.body).toBe(200);
                await reopen(custodian, custodianToken);
                await reopen(reader, readerToken);
                await cancel(await reserve(custodian, custodianToken), custodianToken);
                await reserve(reader, readerToken);
                const removed = await app.inject({ method: 'GET', url: readPath, headers: bearer(requesterToken) });
                expect(removed.json()).toMatchObject({ ok: false });
                const deniedId = crypto.randomUUID();
                const sample = stored[0]!;
                const deniedWrite = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: bearer(requesterToken),
                    payload: { id: deniedId, owner, kind: sample.kind, header: privacyKit.encodeBase64(sample.header),
                        body: privacyKit.encodeBase64(sample.body), dataEncryptionKey: privacyKit.encodeBase64(sample.dataEncryptionKey) } });
                expect(deniedWrite.statusCode, deniedWrite.body).toBe(403);
                expect(deniedWrite.json()).toEqual({ error: 'artifact_access_forbidden' });
                expect(await db.artifact.findUnique({ where: { id: deniedId } })).toBeNull();
            });
        }, { authentication: 'real' });
    });

    it.each([
        { change: 'link', requesterMode: 'encrypted', custodian: 'manager' },
        { change: 'link', requesterMode: 'plain', custodian: 'member' },
        { change: 'link', requesterMode: 'encrypted', custodian: 'member' },
        { change: 'link', requesterMode: 'encrypted', custodian: 'outside' },
        { change: 'variables', requesterMode: 'encrypted', custodian: 'manager' },
        { change: 'variables', requesterMode: 'encrypted', custodian: 'member' },
        { change: 'variables', requesterMode: 'encrypted', custodian: 'outside' },
    ] as const)('saves the $change of a Team app for a $requesterMode requester on the computer of a $custodian', async ({ change: changed, requesterMode, custodian: custodianRole }) => {
        const encrypted = requesterMode === 'encrypted';
        const createAccount = async () => {
            if (encrypted) return createRotatedE2eeAccount();
            const { id, tokenEpoch } = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true, tokenEpoch: true } });
            return { accountId: id, tokenEpoch };
        };
        type Account = Awaited<ReturnType<typeof createAccount>>;
        const [custodian, requester, reader, guest, outsider] = await Promise.all([1, 2, 3, 4, 5].map(createAccount));
        const team = await db.team.create({ data: { name: 'Link team' } });
        const otherTeam = await db.team.create({ data: { name: 'Other team of the requester' } });
        const owner = { kind: 'team' as const, teamId: team.id };
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: requester.accountId, role: 'admin' },
            { teamId: team.id, accountId: custodian.accountId, role: custodianRole === 'member' ? 'member' : 'admin' },
            { teamId: team.id, accountId: reader.accountId, role: 'member' },
            { teamId: otherTeam.id, accountId: requester.accountId, role: 'admin' },
        ] });
        const installation = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        const machineKey = nacl.randomBytes(32);
        const machineOwnerEnvelope = 'retiredContent' in custodian ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
            dataKey: machineKey, recipientPublicKey: custodian.retiredContent.publicKey, randomBytes: nacl.randomBytes }) : undefined;
        const { id: machineId } = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.accountId, active: true,
            ...(machineOwnerEnvelope ? {
                metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: machineKey, encryptionVariant: 'dataKey' })
                    .encodeStored({ host: 'Team computer' }), dataEncryptionKey: machineOwnerEnvelope,
            } : {
                metadata: encodePlainMachineStoredContent({ host: 'Team computer', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            }),
            installationId, installationMlDsa65PublicKey: installation.publicKey, operationProtocolCapabilitiesRevision: 1,
            installationXWingPublicKey: new Uint8Array((await machineSecretGrantTestKeys(installation.secretKey)).xWingPublicKey),
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                ownerShareAdmission: { protocolVersions: [1] } },
        } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.accountId,
            machineId, principal: owner, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        if (machineOwnerEnvelope) {
            const recipient = await sealEnrolledRecipientKey(requester.accountId, machineKey, 'machine');
            await db.machineKeyEnvelope.create({ data: { machineId, recipientAccountId: requester.accountId,
                encryptedDataKey: privacyKit.decodeBase64(recipient.encryptedDataKey),
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(machineOwnerEnvelope),
                recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint } });
        }
        const source = await inTx(tx => createProjectSourceInTx(tx, requester.accountId, { serverId,
            requestKey: crypto.randomUUID(), name: 'Team app', owner }));
        if (!source.ok) throw new Error('Expected the Team Project');
        const projectSourceId = source.source.id;
        const actionId = DEPLOYMENT_TARGET_LINK_ACTION_ID_V1;
        const target = { kind: 'machine' as const, machineId };
        const encryption = (account: Account) => 'retiredContent' in account ? { type: 'dataKey' as const,
            publicKey: account.retiredContent.publicKey, machineKey: account.retiredContent.secretKey, contentRoot: account.rotatedRoot } : null;
        const seal = (rootActionId: string, rootInput: unknown) => {
            const requestId = crypto.randomUUID();
            const material = encryption(requester);
            return material ? sealExternalActionRequestV2({ input: rootInput, material: { ...material, machineKey },
                randomBytes: nacl.randomBytes, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                binding: { serverIdentityId: serverId, actionId: rootActionId, accountId: requester.accountId, target, requestId,
                    authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch } },
            }) : { v: 1 as const, requestId, target, input: rootInput };
        };
        await withAuthenticatedTestApp(app => {
            registerDeploymentClientRoutes(app);
            registerAccountProfileRoute(app); registerAccountSettingsRoutes(app); changesRoutes(app); featuresRoutes(app); machinesRoutes(app);
        }, async app => {
            const client = deploymentClient(app, { id: machineId, installationId, privateKey: installation.secretKey });
            const [requesterToken, custodianToken, readerToken, guestToken, outsiderToken] = await Promise.all(
                [requester, custodian, reader, guest, outsider].map(account => token(account.accountId)));
            const url = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(url, async () => {
                const store = (account: Account, value: string) => createCredentialedAccountArtifactStore(
                    { token: value, encryption: encryption(account) }, { serverIdentityId: serverId });
                const own = store(requester, requesterToken);
                const publishOwn = async (environmentId: string, kind: string, body: unknown, content: { owner?: typeof owner; savedBy?: null } = {}) => {
                    const created = await createDeploymentArtifactForHost({ artifacts: own, owner, projectSourceId, environmentId,
                        async assertCurrent() {}, content: { ...content, header: { kind, title: 'Team app' }, body: JSON.stringify(body) } });
                    return { contentArtifactId: created.artifactId, contentHeaderVersion: created.revision.headerVersion,
                        contentBodyVersion: created.revision.bodyVersion };
                };
                const environmentId = crypto.randomUUID();
                await db.deploymentEnvironment.create({ data: { id: environmentId, projectSourceId, createdByAccountId: requester.accountId,
                    protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
                    ...await publishOwn(environmentId, 'deployment-environment.v1', createDeploymentEnvironmentDetailV1().content, { owner, savedBy: null }) } });
                if (custodianRole === 'outside') await db.teamMembership.delete({ where: {
                    teamId_accountId: { teamId: team.id, accountId: custodian.accountId } } });

                if (changed === 'variables') {
                    const bindingsAction = DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1;
                    const channel = await createRequesterCurrentnessSocketHarness();
                    const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1,
                        installationId, publicKey: Buffer.from(installation.secretKey.slice(32)).toString('base64url'),
                        privateKey: Buffer.from(installation.secretKey).toString('base64url') });
                    const requesters: NonNullable<Awaited<ReturnType<typeof admitRequesterAccountActionContext>>>[] = [];
                    const addTarget = async (environmentId: string, target: { sourceKind: 'host'; hostTargetId: string; targetKind: string }
                        | { sourceKind: 'plugin'; pluginId: string; contributionLocalId: string; targetKind: string }, content: unknown) => {
                        const { id } = await db.deploymentTargetLink.create({ data: { environmentId, createdByAccountId: requester.accountId,
                            role: 'runtime', state: 'configured', ...target,
                            ...await publishOwn(environmentId, 'deployment-target-link.v1', content, { owner, savedBy: null }),
                            ...(target.sourceKind === 'host' ? { machines: { create: [{ machineId, installationId, position: 0, state: 'active' }] } } : {}) } });
                        await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { runtimeTargetLinkId: id } });
                        return id;
                    };
                    const stored = (environmentId: string) => db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId },
                        select: { revision: true, contentArtifactId: true } });
                    const variable = (name: string, source: Readonly<{ kind: 'value'; value: string } | { kind: 'secret'; ref: string; resourceRevision: number }>) =>
                        ({ purpose: 'variable' as const, phase: 'runtime' as const, name, grantRef: crypto.randomUUID(), source });
                    /** What the App sends when a person presses Save, admitted by the Home and by this computer. */
                    const save = async (environmentId: string, set: ReturnType<typeof variable>[]) => {
                        const input = DeploymentBindingsSetInputV1Schema.parse({ serverId, environmentId, expectedRevision: (await stored(environmentId)).revision, set, remove: [] });
                        const minted = await client.mint(bindingsAction, requesterToken, seal(bindingsAction, input));
                        expect(minted.statusCode, minted.body).toBe(200);
                        const admitted = await admitRequesterAccountActionContext({ authorization: ExternalActionExecutionAuthorizationV1Schema.parse(minted.json()),
                            credentials: { token: requesterToken, encryption: null }, serverId, serverIdentityId: serverId, serverHttpBaseUrl: url,
                            isCurrent: async () => true });
                        if (!admitted) throw new Error('Expected the admitted requester');
                        requesters.push(admitted);
                        const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted.authorization, rootAdmitted: true,
                            serverId, serverIdentityId: serverId, serverHttpBaseUrl: url, target, installationId, privateKey: installation.secretKey });
                        if (!projected) throw new Error('Expected the requester projection');
                        const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId, serverIdentityId: serverId,
                            actionRequestId: projected.binding.requestId, externalActionTarget: target, externalActionExecutionAuthorization: projected };
                        return { input, context };
                    };
                    const press = async (set: ReturnType<typeof variable>[]) => {
                        const { input, context } = await save(environmentId, set);
                        return createRequesterBoundDeploymentActionDeps({ credentials: { token: custodianToken, encryption: encryption(custodian) },
                            installedCredentials: { token: custodianToken, encryption: encryption(custodian) }, serverId, serverHttpBaseUrl: url, machineId,
                            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                            runtime: { async acquire() { throw new Error('Saving variables starts nothing on the computer'); } } }).deploymentAction!(bindingsAction, input, context);
                    };
                    try {
                        await addTarget(environmentId, { sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer' }, {});
                        const before = await stored(environmentId);
                        const greeting = variable('GREETING', { kind: 'value', value: 'hello' });
                        const saved = await press([greeting]);

                        // On a provider the variables change there first. The provider itself is outside this test.
                        const platformEnvironmentId = crypto.randomUUID();
                        await db.deploymentEnvironment.create({ data: { id: platformEnvironmentId, projectSourceId, createdByAccountId: requester.accountId,
                            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
                            ...await publishOwn(platformEnvironmentId, 'deployment-environment.v1', createDeploymentEnvironmentDetailV1().content, { owner, savedBy: null }) } });
                        const contribution = { pluginId: 'fixture.deploy', localId: 'platform' };
                        const linkContent = { credentialPrincipal: { kind: 'account', accountId: requester.accountId,
                            purpose: { consumer: contribution, purpose: 'deploy.manage' }, target: { kind: 'account',
                                account: { service: { pluginId: 'fixture.deploy', localId: 'service' }, accountId: 'connected' } } },
                            providerIdentity: { providerAccountId: 'a'.repeat(32), providerResourceId: 'project', providerEnvironment: 'preview' },
                            providerEnvironment: { kind: 'native', selection: { kind: 'preview' } }, preparedNative: { projectName: 'my-project' } };
                        await addTarget(platformEnvironmentId, { sourceKind: 'plugin', pluginId: contribution.pluginId,
                            contributionLocalId: contribution.localId, targetKind: 'cloudflare-pages' }, linkContent);
                        const providerSaves: string[][] = [];
                        const savePlatform = async (set: ReturnType<typeof variable>[]) => {
                            const { input, context } = await save(platformEnvironmentId, set);
                            const accountArtifacts = createEnvironmentDeployerArtifactStore({ requester: { token: requesterToken, encryption: null },
                                installed: { token: custodianToken, encryption: encryption(custodian) }, serverHttpBaseUrl: url, context });
                            const result = await createPrepareDeploymentBindingsForHost({ credentials: { token: requesterToken, encryption: null },
                                installedCredentials: { token: custodianToken, encryption: encryption(custodian) }, ...(accountArtifacts ? { accountArtifacts } : {}),
                                serverId, serverHttpBaseUrl: url, machineId,
                                resolveRequestHeaders: async (current, effectActionId, request) =>
                                    await current.externalActionExecutionAuthorization?.requesterHttpProjection?.createRequestHeaders({ effectActionId, ...request }) ?? null,
                                preparePlatformBindings: async request => {
                                    providerSaves.push(request.content.bindings.flatMap(binding => binding.purpose === 'variable' ? [binding.name] : []));
                                    return { linkContent: request.linkContent, providerVariables: { v: 1, variables: [], failures: [], persisted: false } };
                                } })({ input, context });
                            return { result, accountArtifacts, context };
                        };
                        const platform = await savePlatform([greeting]);

                        const readOptions = { expectedOwner: owner, prepareRecipients: false, includeSharedAudience: false };
                        if (custodianRole !== 'manager') {
                            for (const refused of [saved, platform.result]) expect(refused).toMatchObject({ ok: false, effectAttempted: false,
                                errorCode: custodianRole === 'member' ? 'artifact_access_forbidden' : 'requester_account_material_unavailable' });
                            expect(providerSaves).toEqual([]);
                            expect(await stored(environmentId)).toEqual(before);
                            expect(await db.artifact.count({ where: { bodyWrittenBy: custodian.accountId } })).toBe(0);
                            return;
                        }

                        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, environmentId, revision: before.revision + 1 });
                        const names = async (account: Account, value: string) => {
                            const opened = await store(account, value).read((await stored(environmentId)).contentArtifactId!, readOptions);
                            return (JSON.parse(String(opened?.body)) as { bindings: { name: string }[] }).bindings.map(binding => binding.name);
                        };
                        for (const [account, value] of [[requester, requesterToken], [custodian, custodianToken], [reader, readerToken]] as const)
                            expect(await names(account, value)).toEqual(['GREETING']);
                        const contentArtifactId = (await stored(environmentId)).contentArtifactId!;
                        expect(await db.artifact.findUniqueOrThrow({ where: { id: contentArtifactId } })).toMatchObject({ accountId: null,
                            ownerTeamId: team.id, teamEncryptionMode: 'e2ee', bodyWrittenBy: custodian.accountId });
                        expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${contentArtifactId}`, headers: bearer(outsiderToken) })).statusCode).toBe(404);
                        // The next save starts from what this computer's owner saved.
                        expect(await press([variable('MODE', { kind: 'value', value: 'quiet' })])).toMatchObject({ ok: true });
                        expect((await names(requester, requesterToken)).sort()).toEqual(['GREETING', 'MODE']);

                        expect(platform.result, JSON.stringify(platform.result)).toMatchObject({ contentArtifactId: expect.any(String),
                            targetLinkContent: { contentArtifactId: expect.any(String) } });
                        expect(providerSaves.splice(0)).toEqual([['GREETING']]);

                        // Their Saved Secret stays away from this computer, and the provider isn't touched for it.
                        const secret = variable('TOKEN', { kind: 'secret', ref: formatSharedSavedSecretRefV1('requesters-secret'), resourceRevision: 1 });
                        const unchanged = await stored(environmentId);
                        for (const refused of [await press([secret]), (await savePlatform([secret])).result])
                            expect(refused).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable',
                                details: { requirement: 'saved_secret' }, effectAttempted: false });
                        expect(providerSaves).toEqual([]);
                        expect(await stored(environmentId)).toEqual(unchanged);

                        // Only the Environment this Save was admitted for is opened, even if the Home would hand out another one.
                        const openFor = (id: string) => platform.accountArtifacts!.read(id, { ...readOptions, authorizationHeaders: async () => bearer(requesterToken) });
                        expect(await openFor((await stored(platformEnvironmentId)).contentArtifactId!)).toMatchObject({ owner });
                        await expect(openFor(contentArtifactId)).rejects.toThrow(ArtifactEncryptionMaterialUnavailableError);
                    } finally { identity.mockRestore(); for (const admitted of requesters) await admitted.dispose(); await channel.close(); }
                    return;
                }

                const link = async (change: Readonly<{ replacesLinkId?: string; expectedTargetLinkRevision?: number }> = {}) => {
                    const { revision } = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
                    const input = { serverId, environmentId, expectedRevision: revision, requestKey: crypto.randomUUID(), ...change,
                        role: 'runtime' as const, targetId: 'own-server', machines: [{ machineId, installationId }] };
                    const minted = await client.mint(actionId, requesterToken, seal(actionId, input));
                    expect(minted.statusCode, minted.body).toBe(200);
                    const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
                    expect(root.binding).toMatchObject({ accountId: requester.accountId, custodianAccountId: custodian.accountId });
                    // The daemon's admission adds this; it carries no key of the requester.
                    Object.defineProperty(root, 'requesterAccountProjection', { value: { accountId: requester.accountId, serverId,
                        accountEncryptionMode: encrypted ? 'e2ee' : 'plain', isCurrent: async () => true } });
                    const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: root, rootAdmitted: true,
                        serverId, serverIdentityId: serverId, serverHttpBaseUrl: url, target, installationId, privateKey: installation.secretKey });
                    if (!projected) throw new Error('Expected the requester projection');
                    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId, serverIdentityId: serverId,
                        actionRequestId: root.binding.requestId, externalActionTarget: target,
                        externalActionExecutionAuthorization: projected };
                    // This computer never holds the requester's private key.
                    const { deploymentAction } = createDaemonDeploymentActionDeps({ credentials: { token: requesterToken, encryption: null },
                        installedCredentials: { token: custodianToken, encryption: encryption(custodian) },
                        serverId, serverHttpBaseUrl: url, machineId,
                        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                        runtime: { async acquire() { throw new Error('A Link starts nothing on the computer'); } } });
                    return { root, press: () => deploymentAction!(actionId, input, context) };
                };
                const readOptions = { expectedOwner: owner, prepareRecipients: false, includeSharedAudience: false };
                const storedLinkContents = () => db.artifact.findMany({ where: { kind: 'v1:other:deployment-target-link.v1',
                    OR: [{ ownerTeamId: team.id }, { accountId: { in: [requester.accountId, custodian.accountId] } }] } });

                if (encrypted && custodianRole !== 'manager') {
                    const refused = await link();
                    expect(await refused.press()).toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden', effectAttempted: false });
                    expect(await storedLinkContents()).toEqual([]);
                    expect(await db.deploymentTargetLink.count({ where: { environmentId } })).toBe(0);
                    return;
                }

                const first = await link();
                const linked = await first.press();
                expect(linked, JSON.stringify(linked)).toMatchObject({ ok: true, targetLinkId: expect.any(String) });
                // The same signed request again, as an approval replay or a lost answer sends it.
                expect(await first.press()).toMatchObject({ ok: true,
                    targetLinkId: linked && 'targetLinkId' in linked ? linked.targetLinkId : null });
                const [row, ...others] = await db.deploymentTargetLink.findMany({ where: { environmentId } });
                expect(others).toEqual([]);
                expect(row).toMatchObject({ createdByAccountId: requester.accountId });
                const contents = await storedLinkContents();
                expect(contents).toHaveLength(1);
                const contentArtifactId = contents[0]!.id;
                const openAs = (value: string) => app.inject({ method: 'GET', url: `/v1/artifacts/${contentArtifactId}`, headers: bearer(value) });
                expect((await openAs(outsiderToken)).statusCode).toBe(404);
                if (!encrypted) {
                    // Nothing is missing for a plain requester: they save and share it as before, also on an ordinary member's computer.
                    expect(contents[0]).toMatchObject({ id: row!.contentArtifactId, accountId: requester.accountId, ownerTeamId: null });
                    expect(await store(reader, readerToken).read(contentArtifactId, { prepareRecipients: false, includeSharedAudience: false }))
                        .toMatchObject({ body: '{}' });
                    return;
                }
                expect(contents[0]).toMatchObject({ id: row!.contentArtifactId, accountId: null, ownerTeamId: team.id,
                    teamEncryptionMode: 'e2ee', bodyWrittenBy: custodian.accountId });
                expect(await db.artifactGrant.count({ where: { artifactId: contentArtifactId } })).toBe(0);
                for (const [account, value] of [[requester, requesterToken], [custodian, custodianToken], [reader, readerToken]] as const) {
                    expect(await store(account, value).read(contentArtifactId, readOptions)).toMatchObject({ owner, body: '{}' });
                }

                // Publishing uses the computer owner's own right: the signed Link still reads no Team's recipients.
                for (const teamId of [team.id, otherTeam.id]) {
                    const path = `/v1/artifacts/access/create-recipients?teamId=${teamId}`;
                    const census = await app.inject({ method: 'GET', url: path, headers: client.signedHeaders(first.root, { method: 'GET', path }) });
                    expect(census.statusCode, census.body).toBe(401);
                }
                // "Finish move" may set the Team on what the Team already owns. It opens nothing to anybody else.
                const grantPath = `/v1/artifacts/${contentArtifactId}/access/grants`;
                const finished = await app.inject({ method: 'PUT', url: grantPath, headers: bearer(requesterToken),
                    payload: { artifactId: contentArtifactId, principal: owner, accessLevel: 'admin' } });
                expect(finished.statusCode, finished.body).toBe(200);
                expect((await openAs(outsiderToken)).statusCode).toBe(404);

                // A Link saved before this change belongs to its author and is granted to the Team. It opens, and its guest follows the next Link.
                const previousContent = await publishOwn(environmentId, 'deployment-target-link.v1', {});
                await db.deploymentTargetLink.update({ where: { id: row!.id }, data: previousContent });
                expect(await db.artifact.findUnique({ where: { id: previousContent.contentArtifactId } }))
                    .toMatchObject({ accountId: requester.accountId, ownerTeamId: null });
                expect(await store(reader, readerToken).read(previousContent.contentArtifactId, { prepareRecipients: false, includeSharedAudience: false }))
                    .toMatchObject({ body: '{}' });
                await db.artifactGrant.create({ data: { artifactId: previousContent.contentArtifactId, principalKind: 'account',
                    accountId: guest.accountId, accessLevel: 'view', createdByAccountId: requester.accountId } });
                const next = await (await link({ replacesLinkId: row!.id, expectedTargetLinkRevision: row!.revision })).press();
                expect(next, JSON.stringify(next)).toMatchObject({ ok: true, targetLinkId: expect.any(String) });
                const successor = await db.deploymentTargetLink.findFirstOrThrow({ where: { environmentId, deletedAt: null, detachedAt: null,
                    predecessorTargetLinkId: row!.id } });
                expect(await db.artifactGrant.findMany({ where: { artifactId: successor.contentArtifactId! },
                    select: { principalKind: true, accountId: true, accessLevel: true } }))
                    .toEqual([{ principalKind: 'account', accountId: guest.accountId, accessLevel: 'view' }]);
                // The guest's key comes with the next opening by a person who manages the Team's content, as for every Link.
                expect(await store(requester, requesterToken).read(successor.contentArtifactId!, { expectedOwner: owner })).toMatchObject({ body: '{}' });
                expect(await store(guest, guestToken).read(successor.contentArtifactId!, { prepareRecipients: false, includeSharedAudience: false }))
                    .toMatchObject({ body: '{}' });
            });
        }, { authentication: 'real' });
    });

    it('lets a plain Personal Project owner create and reserve the first deployment on another plain Account’s Machine', async () => {
        const createPlainAccount = () => db.account.create({
            data: { encryptionMode: 'plain' }, select: { id: true },
        });
        const [custodian, requester] = await Promise.all([createPlainAccount(), createPlainAccount()]);
        const owner = { kind: 'account' as const, accountId: requester.id };
        const installation = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        const { id: machineId } = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
            active: true, metadata: encodePlainMachineStoredContent({ host: 'Shared Personal computer', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId, installationMlDsa65PublicKey: installation.publicKey,
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        await makeShareEligibleForTest(custodian.id, requester.id);
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId, principal: owner, level: 'admin' }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
        const requesterToken = await token(requester.id);
        const target = { kind: 'machine' as const, machineId };
        const envelope = (_actionId: string, input: unknown) => ({ v: 1 as const, requestId: crypto.randomUUID(), target, input });
        const firstTargetLink = { machines: [{ machineId, installationId }] };
        const storageBase = { serverId, newProject: { name: 'Personal Project', requestKey: crypto.randomUUID(), owner },
            requestKey: crypto.randomUUID(), protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
            controllerMachineId: machineId, buildMachineId: machineId };
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...storageBase, mode: 'apply', name: 'Personal deployment',
            definition: { from: 'compose', document: 'services: {app: {image: nginx:1}}', profiles: [], services: ['app'] }, firstTargetLink });

        await withAuthenticatedTestApp(registerDeploymentClientRoutes, async app => {
            const client = deploymentClient(app, { id: machineId, installationId, privateKey: installation.secretKey });
            const actionId = DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1;
            const minted = await client.mint(actionId, requesterToken, envelope(actionId, input));
            expect(minted.statusCode, minted.body).toBe(200);
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            expect(root.binding).toMatchObject({ accountId: requester.id, custodianAccountId: custodian.id, accountEncryptionMode: 'plain' });
            const environmentId = createDeploymentPreparationEnvironmentIdV1(root.binding);
            const projectSourceId = newProjectSourceIdV1(environmentId);
            const artifacts = createCredentialedAccountArtifactStore({ token: requesterToken, encryption: null }, { serverIdentityId: serverId });
            const url = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(url, async () => {
                const publish = async (slot: 'environment' | 'runtimeLink', kind: string, body: unknown) => {
                    const created = await createDeploymentArtifactForHost({ artifacts, owner, projectSourceId, environmentId,
                        publication: 'create', async assertCurrent() {},
                        content: { artifactId: createDeploymentPreparationContentArtifactIdV1(root.binding, slot),
                            header: { kind, title: input.name }, body: JSON.stringify(body),
                            authorizationHeaders: async request => client.signedHeaders(root, request) },
                    });
                    return { contentArtifactId: created.artifactId, contentHeaderVersion: created.revision.headerVersion,
                        contentBodyVersion: created.revision.bodyVersion };
                };
                const environment = await publish('environment', 'deployment-environment.v1', { ...createDeploymentEnvironmentDetailV1().content, name: input.name });
                const link = await publish('runtimeLink', 'deployment-target-link.v1', { services: ['app'] });
                const saved = await client.save(root, DeploymentEnvironmentCreateStorageInputV1Schema.parse({ ...storageBase,
                    preparedEnvironmentId: environmentId, definitionCommitment: 'a'.repeat(43), ...environment,
                    firstTargetLink: { ...firstTargetLink, ...link } }));
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ ok: true, environmentId, projectSourceId });
                expect(await db.deploymentEnvironment.findUnique({ where: { id: environmentId } })).toMatchObject({
                    createdByAccountId: requester.id, controllerMachineId: machineId, contentArtifactId: environment.contentArtifactId,
                });
                expect(await db.deploymentTargetLink.findMany({ where: { environmentId }, select: { createdByAccountId: true, contentArtifactId: true } }))
                    .toEqual([{ createdByAccountId: requester.id, contentArtifactId: link.contentArtifactId }]);
                for (const artifactId of [environment.contentArtifactId, link.contentArtifactId]) {
                    const stored = await db.artifact.findUnique({ where: { id: artifactId } });
                    expect(stored).toMatchObject({ accountId: requester.id, ownerTeamId: null, bodyWrittenBy: requester.id });
                    expect(privacyKit.encodeBase64(stored!.dataEncryptionKey)).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
                }
                await client.reserve({ accountId: requester.id, custodianAccountId: custodian.id, token: requesterToken,
                    environmentId, projectSourceId, contentArtifactId: environment.contentArtifactId, linkArtifactId: link.contentArtifactId,
                    owner, artifacts, title: input.name, envelope });
            });
        }, { authentication: 'real' });
    });

    async function fixture() {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const destination = await inTx(tx => createProjectSourceInTx(tx, actor.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Destination', audience: [] }));
        await makeShareEligibleForTest(owner.id, actor.id);
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Readable source',
            audience: [{ principal: { kind: 'account', accountId: actor.id }, level: 'view' }] }));
        if (!source.ok || !destination.ok) throw new Error('Expected Source fixtures');
        const key = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: actor.id,
            metadata: encodePlainMachineStoredContent({ host: 'Create carrier', platform: 'linux', happyCliVersion: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(key.publicKey) } });
        const artifact = async (accountId: string, kind = 'deployment-environment.v1', artifactId: string = crypto.randomUUID()) => {
            const created = await createArtifact({ actorUserId: accountId, artifactId,
                kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Copy' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                    body: JSON.stringify(kind === 'deployment-domain.v1' ? { hostname: 'reviewed.example.test', target: { service: 'web', containerPort: 80 }, healthCheck: { path: '/', expectStatus: 200 } } : createDeploymentEnvironmentDetailV1().content),
                })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!created.ok) throw new Error(created.error);
            return { contentArtifactId: created.artifact.id, contentHeaderVersion: created.artifact.headerVersion,
                contentBodyVersion: created.artifact.bodyVersion };
        };
        const original = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: owner.id, protection: 'production', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: machine.id, ...await artifact(owner.id) } });
        const input = { serverId, projectSourceId: destination.source.id, requestKey: crypto.randomUUID(),
            name: 'Independent copy', protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
            copyFrom: { environmentId: original.id, expectedRevision: original.revision, choices: { secrets: [], values: [], data: [] } } };
        const admission = projectDeploymentPreparationAdmissionV1('deployments.environments.create', input);
        if (!admission || admission.operation !== 'create') throw new Error('Expected create projection');
        const binding = ExternalActionExecutionAuthorizationBindingV1Schema.parse({ serverIdentityId: serverId,
            accountId: actor.id, authentication: { kind: 'account', tokenEpoch: 0 }, actionId: 'deployments.environments.create',
            requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id }, machineId: machine.id,
            installationId: machine.installationId, custodianAccountId: actor.id, requestEnvelopeDigest: 'a'.repeat(43),
            deploymentPreparationAdmission: admission });
        return { owner, actor, source, destination, original, input, admission, binding, machine, key, artifact };
    }

    it('admits only the selected WorkspaceRef read for a folder Create preview', async () => {
        const f = await fixture();
        const { copyFrom: _copy, ...base } = f.input;
        const input = { ...base, mode: 'preview', definition: { from: 'folder', workspaceId: 'folder' } };
        const admission = projectDeploymentPreparationAdmissionV1(f.binding.actionId, input);
        const binding = { ...f.binding, deploymentPreparationAdmission: admission };
        const path = '/v1/account/project-rows/read';
        const key = { kind: 'workspace-ref', serverId, id: 'folder' };
        const read = (candidate: typeof binding, body: unknown, route = path) => inTx(tx =>
            readDeploymentCreateHttpPurposeInTx(tx, candidate, f.binding.actionId, { method: 'POST', path: route, body }));
        expect(await read(binding, { key })).toEqual({ rootActionId: f.binding.actionId, effectActionId: f.binding.actionId });
        expect(await read(binding, { key: { ...key, id: 'other' } })).toBeNull();
        expect(await read(binding, { key: { ...key, serverId: `srv_${'c'.repeat(32)}` } })).toBeNull();
        expect(await read(binding, { kinds: ['workspace-ref'], serverId }, '/v1/account/project-rows/list')).toBeNull();
        const apply = projectDeploymentPreparationAdmissionV1(f.binding.actionId, { ...input, mode: 'apply' });
        expect(await read({ ...binding, deploymentPreparationAdmission: apply }, { key })).toBeNull();
    });

    it.each(['authorization', 'fresh', 'retained'] as const)('reports missing Team Source management through the real %s Create root before any effect', async entry => {
        const f = await fixture();
        const team = await db.team.create({ data: { name: 'Create Source authority' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: f.actor.id, role: 'owner' } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: f.actor.id,
            machineId: f.machine.id, principal: { kind: 'team', teamId: team.id }, level: 'view' })))
            .toMatchObject({ kind: 'saved', readiness: 'ready' });
        await db.machine.update({ where: { id: f.machine.id }, data: { active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const { projectSourceId: _source, copyFrom: _copy, ...base } = f.input;
        const input = { ...base, newProject: { requestKey: crypto.randomUUID(), name: 'Team Source',
            owner: { kind: 'team' as const, teamId: team.id } } };
        const admission = projectDeploymentPreparationAdmissionV1(f.binding.actionId, input);
        if (!admission || admission.operation !== 'create') throw new Error('Expected Team Create projection');
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input };
        const binding = { ...f.binding, deploymentPreparationAdmission: admission,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) };
        // Machine ownership and explicit Team custody permit transport; Source management is separate.
        const authorization = await auth.mintExternalActionExecutionAuthorization(binding, { input });
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: f.actor.id } },
            data: { role: 'member' } });
        expect(await inTx(tx => readDeploymentPreparationAuthorizationInTx(tx, binding, admission)))
            .toEqual({ ok: false, code: 'source_access_denied' });
        const token = await auth.createToken(f.actor.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        let forwarded = false;
        await withAuthenticatedTestApp(app => registerExternalActionRoutes(app, {
            dispatch: createExternalActionDaemonDispatcher({ io: {} as Server,
                // The daemon transport is the boundary; the Source and Machine owners remain real.
                forwardRpc: async () => { forwarded = true; throw new Error('Unexpected daemon effect'); } }),
        }), async app => {
            const response = await app.inject({ method: 'POST',
                url: `/v1/actions/deployments.environments.create${entry === 'authorization' ? '/execution-authorization' : ''}`,
                headers: { authorization: `Bearer ${token}` }, payload: entry === 'fresh' ? envelope
                    : { v: 1, envelope, machineId: f.machine.id,
                        ...(entry === 'retained' ? { executionAuthorization: authorization } : {}) } });
            expect(response.statusCode, response.body).toBe(entry === 'fresh' ? 200 : 403);
            const failure = entry === 'fresh' ? ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution
                : projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse(response.json()));
            expect(failure).toMatchObject({ ok: false, errorCode: 'source_access_denied' });
            expect(forwarded).toBe(false);
        }, { authentication: 'real' });
    });

    it.each(['fresh', 'retained'] as const)('reports a changed copy source through the real %s Create root without attempting an effect', async entry => {
        const f = await fixture();
        await db.machine.update({ where: { id: f.machine.id }, data: { active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input: f.input };
        const authorization = entry === 'retained' ? await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input: f.input }) : undefined;
        await db.deploymentEnvironment.update({ where: { id: f.original.id }, data: { revision: { increment: 1 } } });
        const token = await auth.createToken(f.actor.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        let forwarded = false;
        await withAuthenticatedTestApp(app => registerExternalActionRoutes(app, {
            dispatch: createExternalActionDaemonDispatcher({ io: {} as Server,
                // The daemon transport is the system boundary; admission and its database are real.
                forwardRpc: async () => { forwarded = true; throw new Error('Unexpected daemon effect'); } }),
        }), async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/actions/deployments.environments.create',
                headers: { authorization: `Bearer ${token}` }, payload: authorization
                    ? { v: 1, envelope, machineId: f.machine.id, executionAuthorization: authorization } : envelope });
            expect(response.statusCode, response.body).toBe(authorization ? 409 : 200);
            const failure = authorization
                ? projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse(response.json()))
                : ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution;
            expect(failure).toMatchObject({
                ok: false, errorCode: 'source_changed',
            });
            expect(forwarded).toBe(false);
        }, { authentication: 'real' });
    });

    it.each(['current', 'stale', 'unreadable', 'deleted'] as const)('preserves the %s copy-source admission cause at mint', async state => {
        const f = await fixture();
        if (state === 'stale') await db.deploymentEnvironment.update({ where: { id: f.original.id },
            data: { revision: { increment: 1 } } });
        if (state === 'deleted') await db.deploymentEnvironment.update({ where: { id: f.original.id }, data: { deletedAt: new Date() } });
        const input = state === 'unreadable' ? { ...f.input, copyFrom: { ...f.input.copyFrom, environmentId: crypto.randomUUID() } } : f.input;
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input };
        const minted = auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(f.binding.actionId, input) }, { input });
        if (state === 'current') await expect(minted).resolves.toMatchObject({ binding: { actionId: f.binding.actionId } });
        else await expect(minted).rejects.toMatchObject({ code: state === 'stale' ? 'source_changed' : 'credential_scope_denied' });
    });

    // QA-SWEEP-172 #175: a preview Create with a stale template revision refused as credential_scope_denied,
    // hiding a recoverable CAS conflict. A stale template is the same conflict as a stale copy source.
    it.each(['current', 'stale-revision', 'moved-runtime', 'foreign-template'] as const)('preserves the %s preview template admission cause at mint', async state => {
        const preview = await previewFixture();
        const f = preview.f;
        const { copyFrom: _copy, ...base } = f.input;
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/app' };
        const templateEnvironmentId = state === 'foreign-template' ? f.original.id : preview.template.id;
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...base, purpose: 'preview',
            preview: { templateEnvironmentId, expectedTemplateRevision: preview.template.revision + (state === 'stale-revision' ? 1 : 0),
                runtimeTargetLinkId: state === 'moved-runtime' ? crypto.randomUUID() : preview.runtime.id,
                pullRequestId: '17', headSha: 'a'.repeat(40),
                provenance: { v: 1, templateEnvironmentId, runtimeTargetLinkId: preview.runtime.id,
                    repository, headRepository: repository, pullRequestId: '17', pullRequestNumber: 17,
                    author: { id: 'owner', login: 'owner' } } } });
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input };
        const minted = auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(f.binding.actionId, input) }, { input });
        if (state === 'current') await expect(minted).resolves.toMatchObject({ binding: { actionId: f.binding.actionId } });
        else await expect(minted).rejects.toMatchObject({ code: state === 'foreign-template' ? 'credential_scope_denied' : 'source_changed' });
    });

    it('returns the stale source conflict through the public Create authorization HTTP contract', async () => {
        const f = await fixture();
        await db.deploymentEnvironment.update({ where: { id: f.original.id }, data: { revision: { increment: 1 } } });
        const token = await auth.createToken(f.actor.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(registerExternalActionRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/actions/deployments.environments.create/execution-authorization',
                headers: { authorization: `Bearer ${token}` }, payload: {
                    v: 1,
                    envelope: { v: 1, requestId: f.binding.requestId, target: f.binding.target, input: f.input },
                    machineId: f.machine.id,
                } });
            expect(response.statusCode, response.body).toBe(409);
            expect(projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse(response.json()))).toMatchObject({
                ok: false, errorCode: 'source_changed', requestId: f.binding.requestId,
            });
        }, { authentication: 'real' });
    });

    it.each(['copy', 'catalog', 'fork', 'repository'] as const)('limits the %s Create candidate read to its original consuming request and input', async kind => {
        const preview = kind === 'fork' ? await previewFixture() : undefined;
        const f = preview?.f ?? await fixture();
        const { copyFrom: _copy, ...base } = f.input;
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/app' };
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse(preview ? { ...base, purpose: 'preview',
            preview: { templateEnvironmentId: preview.template.id, expectedTemplateRevision: preview.template.revision,
                runtimeTargetLinkId: preview.runtime.id, pullRequestId: '17', headSha: 'a'.repeat(40),
                provenance: { v: 1, templateEnvironmentId: preview.template.id, runtimeTargetLinkId: preview.runtime.id,
                    repository, headRepository: { ...repository, repository: 'contributor/app' }, pullRequestId: '17',
                    pullRequestNumber: 17, author: { id: 'contributor', login: 'contributor' } } } }
            : kind === 'copy' ? f.input : kind === 'repository' ? { ...base, definition: { from: 'repository', ref: 'main',
                compose: { path: 'compose.yaml', profiles: [], services: [] } } } : { ...base, definition: { from: 'catalogApp' as const,
            templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } } });
        const mint = async (requestId: string, rootInput = input) => {
            const envelope = { v: 1 as const, requestId, target: f.binding.target, input: rootInput };
            return auth.mintExternalActionExecutionAuthorization({ ...f.binding, requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(f.binding.actionId, rootInput) }, { input: rootInput });
        };
        const authorization = await mint(f.binding.requestId);
        const candidate = await f.artifact(f.actor.id, 'deployment-environment.v1',
            createDeploymentEnvironmentContentArtifactIdV1({ ...authorization.binding, actionId: 'deployments.environments.create' }));
        const unrelated = await f.artifact(f.actor.id);
        const anotherRequest = await mint(crypto.randomUUID());
        const anotherInput = await mint(f.binding.requestId, input.preview
            ? { ...input, preview: { ...input.preview, headSha: 'b'.repeat(40) } }
            : { ...input, name: 'Another reviewed input' });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const read = (root: typeof authorization, artifactId: string) => {
                const path = `/v1/artifacts/${artifactId}`;
                return app.inject({ method: 'GET', url: path, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: root.binding.actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(root.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
                        effectActionId: root.binding.actionId, target: root.binding.target, installationId: f.machine.installationId!,
                        requestId: root.binding.requestId, method: 'GET', path, privateKey: f.key.secretKey }),
                } });
            };
            const candidateRead = await read(authorization, candidate.contentArtifactId);
            expect(candidateRead.statusCode, candidateRead.body).toBe(kind === 'catalog' ? 401 : 200);
            if (kind === 'catalog') expect(candidateRead.json()).toMatchObject({ error: 'invalid_token',
                authorizationRefusal: 'deployment_preparation' });
            for (const [root, artifactId] of [[authorization, unrelated.contentArtifactId],
                [anotherRequest, candidate.contentArtifactId], [anotherInput, candidate.contentArtifactId]] as const) {
                const refused = await read(root, artifactId);
                expect(refused.statusCode, refused.body).toBe(401);
                expect(refused.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'deployment_preparation' });
            }
        }, { authentication: 'real' });
    });

    async function previewFixture() {
        const f = await fixture();
        const template = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, buildMachineId: f.machine.id, ...await f.artifact(f.actor.id) } });
        const runtime = await db.deploymentTargetLink.create({ data: { environmentId: template.id,
            createdByAccountId: f.actor.id, role: 'runtime', state: 'configured', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
            ...await f.artifact(f.actor.id, 'deployment-target-link.v1'),
            machines: { create: [{ machineId: f.machine.id, installationId: f.machine.installationId!, position: 0, state: 'active' }] } } });
        await db.deploymentEnvironment.update({ where: { id: template.id }, data: { runtimeTargetLinkId: runtime.id } });
        const input = { serverId, projectSourceId: f.destination.source.id, requestKey: crypto.randomUUID(),
            protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
            controllerMachineId: f.machine.id, buildMachineId: f.machine.id, ...await f.artifact(f.actor.id),
            preview: { templateEnvironmentId: template.id, expectedTemplateRevision: template.revision,
                runtimeTargetLinkId: runtime.id, pullRequestId: '17' },
            firstTargetLink: { ...await f.artifact(f.actor.id, 'deployment-target-link.v1'),
                machines: [{ machineId: f.machine.id, installationId: f.machine.installationId! }] } };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input };
        const actionId = 'deployments.environments.create';
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId,
            requestId: envelope.requestId, target: envelope.target, machineId: f.machine.id,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input) }, { input });
        const readPath = (path: string, effectActionId = 'deployments.environments.list',
            reviewedChild?: Parameters<typeof encodeReviewedActionChildHttpProofV1>[0]) => {
            return { path, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(envelope.target),
                ...(reviewedChild ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild) } : {}),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId, target: envelope.target,
                    installationId: f.machine.installationId!, requestId: envelope.requestId,
                    method: 'GET', path, reviewedChild, privateKey: f.key.secretKey }),
            } };
        };
        const read = (machineId: string) => readPath(`/v1/deployments/environments?serverId=${encodeURIComponent(serverId)}&machineId=${encodeURIComponent(machineId)}`);
        return { f, template, runtime, input, envelope, authorization, read, readPath };
    }

    it('opens the requester’s artifact share record during the first Environment save', async () => {
        const f = await fixture();
        const account = await createRotatedE2eeAccount({ existingAccountId: f.actor.id });
        const { copyFrom: _copy, projectSourceId: _source, ...base } = f.input;
        const actionId = 'deployments.environments.create';
        const input = { ...base, deployerMode: 'members' as const,
            controllerMachineId: f.machine.id, newProject: { name: 'New Project', requestKey: crypto.randomUUID(), owner: { kind: 'account' as const, accountId: f.actor.id } } };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input) }, { input });
        await withAuthenticatedTestApp(kvRoutes, async app => {
            const read = (key: string) => {
                const path = `/v1/kv/${encodeURIComponent(key)}`;
                return app.inject({ method: 'GET', url: path, headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(envelope.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId: actionId, target: envelope.target,
                        installationId: f.machine.installationId!, requestId: envelope.requestId, method: 'GET', path,
                        privateKey: f.key.secretKey }),
                } });
            };
            const other = await read(buildItemSharesKvKeyV1('discussion'));
            expect(other.statusCode, other.body).toBe(401);
            const first = await read(buildItemSharesKvKeyV1('artifact'));
            expect(first.statusCode, first.body).toBe(404);
        }, { authentication: 'real' });
    });

    it.each(['template', 'retained'] as const)('opens only the server-selected %s preview builder under its signed Create root', async placement => {
        const { f, template, runtime, readPath } = await previewFixture();
        const builder = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.actor.id,
            metadata: f.machine.metadata, dataEncryptionKey: f.machine.dataEncryptionKey,
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const other = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.actor.id,
            metadata: f.machine.metadata, dataEncryptionKey: f.machine.dataEncryptionKey } });
        const environment = placement === 'template' ? template : await db.deploymentEnvironment.create({ data: {
            projectSourceId: f.destination.source.id, createdByAccountId: f.actor.id,
            protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
            controllerMachineId: f.machine.id, buildMachineId: builder.id,
            previewTemplateEnvironmentId: template.id, previewRepositoryId: f.destination.source.id,
            previewPullRequestId: '17', previewTargetLinkId: runtime.id, ...await f.artifact(f.actor.id),
        } });
        await db.deploymentEnvironment.update({ where: { id: template.id },
            data: { buildMachineId: placement === 'template' ? builder.id : other.id } });
        const foreign = await previewFixture();
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = (machineId: string, root = readPath) => {
                const request = root(`/v1/machines/${machineId}`, 'deployments.environments.create');
                return app.inject({ method: 'GET', url: request.path,
                    headers: { ...request.headers, ...currentAccountStoredContentCompatibilityHeaders } });
            };
            const allowed = await read(builder.id);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ machine: { id: builder.id, installationId: builder.installationId } });
            // A retained preview's parent template, and so its builder, is in the root's admitted scope.
            if (placement === 'retained') expect((await read(other.id)).statusCode).toBe(200);
            for (const request of [...(placement === 'template' ? [() => read(other.id)] : []), () => read(builder.id, foreign.readPath)]) {
                const refused = await request();
                expect(refused.statusCode, refused.body).toBe(401);
                expect(refused.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'deployment_preparation' });
            }
            // Placement does not grant visibility to another Account's Machine.
            await db.machine.update({ where: { id: builder.id }, data: { accountId: f.owner.id } });
            const invisible = await read(builder.id);
            expect(invisible.statusCode, invisible.body).toBe(404);
            expect(invisible.json()).toMatchObject({ error: 'Machine not found' });
            await db.machine.update({ where: { id: builder.id }, data: { accountId: f.actor.id } });
            // Mint decided placement once; a later controller edit applies at the next admission, not mid-operation.
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { controllerMachineId: other.id } });
            const laterControllerEdit = await read(builder.id);
            expect(laterControllerEdit.statusCode, laterControllerEdit.body).toBe(200);
        }, { authentication: 'real' });
    });

    it('lets a signed preview Create inspect only its execution Machines and omits unreadable workload headers', async () => {
        const { f, read } = await previewFixture();
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const own = read(f.machine.id);
            const complete = await app.inject({ method: 'GET', url: own.path, headers: own.headers });
            expect(complete.statusCode, complete.body).toBe(200);
            expect(complete.json()).toMatchObject({ ok: true, coverage: 'complete' });
            const hidden = await db.deploymentEnvironment.create({ data: { projectSourceId: f.source.source.id,
                createdByAccountId: f.owner.id, protection: 'production', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: f.machine.id, buildMachineId: f.machine.id, ...await f.artifact(f.owner.id) } });
            await db.projectSource.update({ where: { id: f.source.source.id }, data: { audience: [] } });
            const partial = await app.inject({ method: 'GET', url: own.path, headers: own.headers });
            expect(partial.statusCode, partial.body).toBe(200);
            expect(partial.json()).toMatchObject({ ok: true, coverage: 'complete' });
            expect(partial.json().items.map((row: { id: string }) => row.id)).not.toContain(hidden.id);
            const other = read(crypto.randomUUID());
            const refused = await app.inject({ method: 'GET', url: other.path, headers: other.headers });
            expect(refused.statusCode, refused.body).toBe(401);
            expect(refused.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'deployment_preparation' });
        }, { authentication: 'real' });
    });

    it('lets signed preview Create list only the selected Source, template and pull request', async () => {
        const { f, template, readPath } = await previewFixture();
        const selected = { serverId, projectSourceId: f.destination.source.id,
            previewRepositoryId: f.destination.source.id, previewTemplateEnvironmentId: template.id, previewPullRequestIds: ['17'] };
        const spec = getActionSpec('deployments.environments.list');
        if (!spec.serverTransport) throw new Error('Expected Environment list transport');
        const transport = spec.serverTransport;
        const read = (input: unknown) => readPath(bindHomeDomainHttpRequestV1({ transport,
            inputSchema: spec.inputSchema, input }).path);
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const own = read(selected);
            const allowed = await app.inject({ method: 'GET', url: own.path, headers: own.headers });
            expect(allowed.statusCode, allowed.body).toBe(200);
            for (const query of [{ ...selected, projectSourceId: f.source.source.id },
                { ...selected, previewTemplateEnvironmentId: f.original.id },
                { ...selected, previewPullRequestIds: ['18'] }, { serverId }]) {
                const request = read(query);
                const refused = await app.inject({ method: 'GET', url: request.path, headers: request.headers });
                expect(refused.statusCode, refused.body).toBe(401);
                expect(refused.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'deployment_preparation' });
            }
        }, { authentication: 'real' });
    });

    it('lets signed preview Update inspect its proposed builder and retained runtime only', async () => {
        const { f, template } = await previewFixture();
        const builder = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.actor.id,
            metadata: f.machine.metadata, dataEncryptionKey: f.machine.dataEncryptionKey } });
        const actionId = 'deployments.environments.update';
        const input = { serverId, environmentId: template.id, expectedRevision: template.revision,
            mode: 'preview', patch: { buildMachineId: builder.id } };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId,
            requestId: envelope.requestId, target: envelope.target, machineId: f.machine.id,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
        const readPath = (path: string, effectActionId: string) => {
            return { path, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(envelope.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId, target: envelope.target,
                    installationId: f.machine.installationId!, requestId: envelope.requestId,
                    method: 'GET', path, privateKey: f.key.secretKey }),
            } };
        };
        const read = (machineId: string) => readPath(
            `/v1/deployments/environments?serverId=${encodeURIComponent(serverId)}&machineId=${encodeURIComponent(machineId)}`,
            'deployments.environments.list');
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const metadata = readPath(`/v1/deployments/environments/${template.id}?serverId=${encodeURIComponent(serverId)}`,
                'deployments.environments.get');
            const opened = await app.inject({ method: 'GET', url: metadata.path, headers: metadata.headers });
            expect(opened.statusCode, opened.body).toBe(200);
            for (const machineId of [builder.id, f.machine.id]) {
                const request = read(machineId);
                const allowed = await app.inject({ method: 'GET', url: request.path, headers: request.headers });
                expect(allowed.statusCode, allowed.body).toBe(200);
                expect(allowed.json()).toMatchObject({ ok: true, coverage: 'complete' });
            }
            const request = read(crypto.randomUUID());
            const refused = await app.inject({ method: 'GET', url: request.path, headers: request.headers });
            expect(refused.statusCode, refused.body).toBe(401);
            expect(refused.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
            const foreign = readPath(`/v1/deployments/environments/${f.original.id}?serverId=${encodeURIComponent(serverId)}`,
                'deployments.environments.get');
            const refusedEnvironment = await app.inject({ method: 'GET', url: foreign.path, headers: foreign.headers });
            expect(refusedEnvironment.statusCode, refusedEnvironment.body).toBe(401);
            expect(refusedEnvironment.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        }, { authentication: 'real' });
    });

    it('lets signed preview Create read Domain operands only from its admitted template', async () => {
        const { f, template, runtime, readPath } = await previewFixture();
        const createDomain = async (environmentId: string) => db.deploymentDomain.create({ data: {
            environmentId, targetLinkId: runtime.id, createdByAccountId: f.actor.id, state: 'pending',
            ...await f.artifact(f.actor.id, 'deployment-domain.v1'),
        } });
        const selected = await createDomain(template.id);
        const other = await createDomain(f.original.id);
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const domain = (environmentId: string, domainId: string) => readPath(
                `/v1/deployments/environments/${encodeURIComponent(environmentId)}/domains/${encodeURIComponent(domainId)}?serverId=${encodeURIComponent(serverId)}`,
                'deployments.domains.get');
            const allowedRead = domain(template.id, selected.id);
            const allowed = await app.inject({ method: 'GET', url: allowedRead.path, headers: allowedRead.headers });
            expect(allowed.statusCode, allowed.body).toBe(200);
            const content = readPath(`/v1/artifacts/${encodeURIComponent(selected.contentArtifactId)}`, 'deployments.environments.create');
            const opened = await app.inject({ method: 'GET', url: content.path, headers: content.headers });
            expect(opened.statusCode, opened.body).toBe(200);
            const wrongDomain = domain(f.original.id, other.id);
            const wrongArtifact = readPath(`/v1/artifacts/${encodeURIComponent(other.contentArtifactId)}`, 'deployments.environments.create');
            for (const [request, authorizationRefusal] of [[wrongDomain, 'deployment_metadata_environment'],
                [wrongArtifact, 'deployment_preparation']] as const) {
                const refused = await app.inject({ method: 'GET', url: request.path, headers: request.headers });
                expect(refused.statusCode, refused.body).toBe(401);
                expect(refused.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal });
            }
        }, { authentication: 'real' });
    });

    it('binds signed preview Deploy and Domain roles to the retained exact child', async () => {
        const { f, template, runtime, authorization, envelope, readPath } = await previewFixture();
        const child = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
            controllerMachineId: f.machine.id, buildMachineId: f.machine.id,
            previewTemplateEnvironmentId: template.id, previewRepositoryId: f.destination.source.id,
            previewPullRequestId: '17', previewTargetLinkId: runtime.id, ...await f.artifact(f.actor.id) } });
        const childRuntime = await db.deploymentTargetLink.create({ data: { environmentId: child.id,
            createdByAccountId: f.actor.id, role: 'runtime', state: 'configured', sourceKind: 'host',
            hostTargetId: 'own-server', targetKind: 'ownServer', ...await f.artifact(f.actor.id, 'deployment-target-link.v1'),
            machines: { create: [{ machineId: f.machine.id, installationId: f.machine.installationId!, position: 0, state: 'active' }] } } });
        await db.deploymentEnvironment.update({ where: { id: child.id }, data: { runtimeTargetLinkId: childRuntime.id } });
        const domain = await db.deploymentDomain.create({ data: { id: child.id, environmentId: child.id,
            targetLinkId: childRuntime.id, createdByAccountId: f.actor.id, state: 'pending',
            ...await f.artifact(f.actor.id, 'deployment-domain.v1') } });
        const cases = [
            { actionId: 'deployments.deploy' as const, role: 'preview.deploy', suffix: 'deploy',
                input: { serverId, environmentId: child.id, expectedRevision: child.revision,
                    targetLinkId: childRuntime.id, expectedTargetLinkRevision: 1, requestKey: `${envelope.requestId}-deploy`,
                    ...await f.artifact(f.actor.id, 'deployment-receipt.v1') } },
            { actionId: 'deployments.domains.add' as const, role: 'template.domain:preview', suffix: 'domains',
                input: { serverId, environmentId: child.id, expectedRevision: child.revision,
                    domainId: 'child-domain', targetLinkId: childRuntime.id, expectedTargetLinkRevision: 1,
                    requestKey: 'child-domain', ...await f.artifact(f.actor.id, 'deployment-domain.v1') } },
        ];
        for (const selected of cases) {
            const reviewedChild = { actionId: selected.actionId, role: selected.role,
                inputDigest: computeActionInputApprovalDigestV1(selected.actionId, selected.input) };
            const path = `/v1/deployments/environments/${child.id}/${selected.suffix}`;
            const body = { ...selected.input, actionOperationId: 'child-operation',
                ...(selected.suffix === 'domains' ? { requestId: envelope.requestId, placements: [{
                    machineId: f.machine.id, installationId: f.machine.installationId!, nativeServer: 'public',
                    dockerEngineId: 'engine', listener: 'public',
                }] } : {}) };
            const verify = (role = selected.role, input = body) => verifyExternalActionDomainExecutionRequest({
                method: 'POST', path, body: input, reviewedChild: { ...reviewedChild, role },
                authorizationToken: authorization.token, effectActionId: selected.actionId,
                encodedTarget: encodeExternalActionResolvedTargetV1(envelope.target),
                machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: selected.actionId, target: envelope.target, installationId: f.machine.installationId!,
                    requestId: envelope.requestId, method: 'POST', path, body: input,
                    reviewedChild: { ...reviewedChild, role }, privateKey: f.key.secretKey }),
            });
            expect(await verify()).toMatchObject({ effectActionId: selected.actionId, reviewedChildAdmission: reviewedChild });
            expect(await verify('preview.bindings')).toBeNull();
            expect(await verify(selected.role, { ...body, contentBodyVersion: 2 })).toBeNull();
            expect(await verify(selected.role, { ...body, requestKey: `${selected.input.requestKey}-changed` })).toBeNull();
        }
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const deploy = cases[0];
            const reviewedChild = { actionId: deploy.actionId, role: deploy.role,
                inputDigest: computeActionInputApprovalDigestV1(deploy.actionId, deploy.input) };
            for (const [environmentId, childProof, status] of [
                [child.id, reviewedChild, 200], [f.original.id, reviewedChild, 401],
                [child.id, { ...reviewedChild, role: 'preview.bindings' }, 401], [child.id, undefined, 401],
            ] as const) {
                const request = readPath(`/v1/deployments/environments/${environmentId}?serverId=${serverId}`,
                    deploy.actionId, childProof);
                const response = await app.inject({ method: 'GET', url: request.path, headers: request.headers });
                expect(response.statusCode, response.body).toBe(status);
                if (status === 401) expect(response.json()).toMatchObject({ error: 'invalid_token',
                    authorizationRefusal: 'deployment_preparation' });
            }
            // The admitted read scope decides the Domain operand: an id outside it is refused before the route reads.
            for (const [domainId, status] of [[domain.id, 200], [`${domain.id}-missing`, 401]] as const) {
                const request = readPath(`/v1/deployments/environments/${child.id}/domains/${domainId}?serverId=${serverId}`,
                    'deployments.domains.get');
                const response = await app.inject({ method: 'GET', url: request.path, headers: request.headers });
                expect(response.statusCode, response.body).toBe(status);
            }
            const list = readPath(`/v1/deployments/environments/${child.id}/domains?serverId=${serverId}`,
                'deployments.domains.list');
            const listed = await app.inject({ method: 'GET', url: list.path, headers: list.headers });
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json()).toMatchObject({ ok: true, domains: [{ id: domain.id }] });
            const foreign = readPath(`/v1/deployments/environments/${f.original.id}/domains?serverId=${serverId}`,
                'deployments.domains.list');
            const refused = await app.inject({ method: 'GET', url: foreign.path, headers: foreign.headers });
            expect(refused.statusCode, refused.body).toBe(401);
        }, { authentication: 'real' });
    });

    it.each(['create', 'deploy'] as const)('carries the verified %s root into signed remote preparation with a captured Domain fact', async rootKind => {
        const { f, template, runtime, authorization: createAuthorization, envelope: createEnvelope } = await previewFixture();
        await db.machine.update({ where: { id: f.machine.id }, data: { active: true } });
        const builderKey = installationKeyPairFixture();
        const builder = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.actor.id,
            metadata: f.machine.metadata, dataEncryptionKey: f.machine.dataEncryptionKey, active: true,
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(builderKey.publicKey) } });
        const child = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
            controllerMachineId: f.machine.id, buildMachineId: builder.id, previewTemplateEnvironmentId: template.id,
            previewRepositoryId: f.destination.source.id, previewPullRequestId: '17', previewTargetLinkId: runtime.id,
            ...await f.artifact(f.actor.id) } });
        const link = await db.deploymentTargetLink.create({ data: { environmentId: child.id, createdByAccountId: f.actor.id,
            role: 'runtime', state: 'configured', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
            ...await f.artifact(f.actor.id, 'deployment-target-link.v1'), machines: { create: [{ machineId: f.machine.id,
                installationId: f.machine.installationId!, position: 0, state: 'active' }] } } });
        await db.deploymentEnvironment.update({ where: { id: child.id }, data: { runtimeTargetLinkId: link.id } });
        const input = { serverId, environmentId: child.id, targetLinkId: link.id,
            requestKey: `${createEnvelope.input.requestKey}-deploy` };
        const envelope = rootKind === 'create' ? createEnvelope : { ...createEnvelope,
            requestId: crypto.randomUUID(), input };
        const authorization = rootKind === 'create' ? createAuthorization : await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: serverId, accountId: f.actor.id,
            authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId: 'deployments.deploy',
            requestId: envelope.requestId, target: envelope.target, machineId: f.machine.id,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
        const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'prepare', actionId: 'deployments.deploy', input,
            machineId: builder.id, installationId: builder.installationId!, expectedRevision: child.revision,
            expectedTargetLinkRevision: link.revision,
            previewDomain: { domainId: 'selected-template-domain', url: 'https://pr-17.example.test' } });
        if (job.kind !== 'prepare' || job.actionId !== 'deployments.deploy') throw new Error('Expected Deploy preparation');
        const reviewedChild = rootKind === 'create' ? { actionId: 'deployments.deploy', role: 'preview.deploy',
            inputDigest: computeActionInputApprovalDigestV1('deployments.deploy', input) } : undefined;
        const verify = (params = job, proof = reviewedChild, signer = f.key.secretKey) => {
            const method = `${params.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`, requestId = crypto.randomUUID();
            const deploymentChildRouting = projectDeploymentChildRoutingV1(params);
            const execution = { v: 1 as const, authorization, effectActionId: 'deployments.deploy', target: envelope.target,
                installationId: f.machine.installationId!, deploymentChildRouting, ...(proof ? { reviewedChild: proof } : {}),
                machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                    effectActionId: 'deployments.deploy', target: envelope.target, installationId: f.machine.installationId!,
                    event: SOCKET_RPC_EVENTS.CALL, method, requestId, params, deploymentChildRouting,
                    ...(proof ? { reviewedChild: proof } : {}), privateKey: signer }) };
            return verifyExternalActionMachineRpcExecution(execution, { method, requestId, params,
                originalActionEnvelope: envelope, event: SOCKET_RPC_EVENTS.CALL });
        };
        expect(await verify()).toMatchObject({ binding: { actionId: authorization.binding.actionId },
            deploymentChildAdmission: { routing: { kind: 'prepare', machineId: builder.id } } });
        expect(await verify({ ...job, input: { ...job.input, requestKey: `${input.requestKey}-changed` } })).toBeNull();
        expect(await verify(job, reviewedChild, builderKey.secretKey)).toBeNull();
        if (reviewedChild) expect(await verify(job, { ...reviewedChild, role: 'preview.bindings' })).toBeNull();
    });

    it.each(['intent', 'stored candidate'] as const)('reviews a preview Deploy on a separate target while its proof names the %s', async proofOf => {
        const { f, template, runtime, input: preparedRoot } = await previewFixture();
        await db.machine.update({ where: { id: f.machine.id }, data: { active: true } });
        const target = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.actor.id,
            metadata: f.machine.metadata, dataEncryptionKey: f.machine.dataEncryptionKey, active: true,
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const createPreview = async (pullRequestId: string) => {
            const child = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
                createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
                controllerMachineId: f.machine.id, buildMachineId: f.machine.id, previewTemplateEnvironmentId: template.id,
                previewRepositoryId: f.destination.source.id, previewPullRequestId: pullRequestId, previewTargetLinkId: runtime.id,
                ...await f.artifact(f.actor.id) } });
            const link = await db.deploymentTargetLink.create({ data: { environmentId: child.id, createdByAccountId: f.actor.id,
                role: 'runtime', state: 'configured', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
                ...await f.artifact(f.actor.id, 'deployment-target-link.v1'), machines: { create: [{ machineId: target.id,
                    installationId: target.installationId!, position: 0, state: 'active' }] } } });
            await db.deploymentEnvironment.update({ where: { id: child.id }, data: { runtimeTargetLinkId: link.id } });
            return { environmentId: child.id, targetLinkId: link.id, expectedRevision: child.revision, expectedTargetLinkRevision: link.revision };
        };
        const placement = await createPreview('17'), otherPreview = await createPreview('18');
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'fixture/app' };
        const headSha = 'a'.repeat(40), actionId = 'deployments.environments.create';
        // The person signs the compact pull request intent; its Deploy is named later by the controller.
        const rootInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId, projectSourceId: f.destination.source.id,
            requestKey: preparedRoot.requestKey, mode: 'apply', protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
            preview: { ...preparedRoot.preview, headSha, provenance: { v: 1, templateEnvironmentId: template.id,
                runtimeTargetLinkId: runtime.id, repository, headRepository: { ...repository, repository: 'contributor/app' },
                pullRequestId: '17', pullRequestNumber: 17, author: { id: 'contributor', login: 'contributor' } } } });
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input: rootInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId,
            requestId: envelope.requestId, target: envelope.target, machineId: f.machine.id,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, rootInput) }, { input: rootInput });
        const requestKey = `${rootInput.requestKey}-deploy`;
        const candidate = await f.artifact(f.actor.id, 'deployment-receipt.v1');
        const verify = async (changed: Partial<typeof placement> & { requestKey?: string } = {}, role = 'preview.deploy') => {
            const reviewed = { serverId, ...placement, requestKey, ...changed };
            const params = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'review', actionId: 'deployments.deploy',
                input: { ...reviewed, whenBusy: 'supersede', ...candidate }, machineId: target.id, installationId: target.installationId! });
            const reviewedChild = { actionId: 'deployments.deploy', role, inputDigest: computeActionInputApprovalDigestV1('deployments.deploy',
                proofOf === 'stored candidate' ? params.input : { serverId, environmentId: reviewed.environmentId,
                    targetLinkId: reviewed.targetLinkId, requestKey: reviewed.requestKey, sha: headSha, whenBusy: 'supersede' }) };
            const method = `${target.id}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`, requestId = crypto.randomUUID();
            const deploymentChildRouting = projectDeploymentChildRoutingV1(params);
            return verifyExternalActionMachineRpcExecution({ v: 1, authorization, effectActionId: 'deployments.deploy',
                target: envelope.target, installationId: f.machine.installationId!, deploymentChildRouting, reviewedChild,
                machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                    effectActionId: 'deployments.deploy', target: envelope.target, installationId: f.machine.installationId!,
                    event: SOCKET_RPC_EVENTS.CALL, method, requestId, params, deploymentChildRouting, reviewedChild,
                    privateKey: f.key.secretKey }) }, { method, requestId, params, originalActionEnvelope: envelope, event: SOCKET_RPC_EVENTS.CALL });
        };
        expect(await verify()).toMatchObject({ deploymentChildAdmission: { routing: { kind: 'review', machineId: target.id } } });
        for (const refused of [{ requestKey: envelope.requestId }, { requestKey: rootInput.requestKey },
            { requestKey: `${crypto.randomUUID()}-deploy` }, otherPreview]) expect(await verify(refused)).toBeNull();
        expect(await verify({}, 'template.deploy')).toBeNull();
    });

    it.each(['connected', 'created'] as const)('binds %s provider Link preparation and publication to the admitted Environment and owner', async providerIntent => {
        const f = await fixture();
        const teams = await Promise.all(['Link owner', 'Other readable owner'].map(name => db.team.create({ data: { name } })));
        await db.teamMembership.createMany({ data: teams.map(team => ({ teamId: team.id, accountId: f.actor.id, role: 'owner' })) });
        const owner = { kind: 'team' as const, teamId: teams[0].id };
        const otherOwner = { kind: 'team' as const, teamId: teams[1].id };
        await db.teamMembership.create({ data: { teamId: owner.teamId, accountId: f.owner.id, role: 'member' } });
        await db.machine.update({ where: { id: f.machine.id }, data: { accountId: f.owner.id } });
        await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: owner.teamId, accessLevel: 'admin', createdByAccountId: f.owner.id }), accessLevel: 'admin', machineId: f.machine.id } });
        const source = await inTx(tx => createProjectSourceInTx(tx, f.actor.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Team Link', owner }));
        if (!source.ok) throw new Error(source.error);
        const content = await f.artifact(f.actor.id);
        await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: owner.teamId, accessLevel: 'admin', createdByAccountId: f.actor.id }), artifactId: content.contentArtifactId } });
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, ...content } });
        const otherEnvironment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, ...await f.artifact(f.actor.id) } });
        const actionId = 'deployments.targets.link';
        const input = { serverId, environmentId: environment.id, expectedRevision: environment.revision,
            requestKey: crypto.randomUUID(), role: 'runtime', targetId: 'fixture.platform', targetKind: 'platform',
            source: { kind: 'plugin', contribution: { pluginId: 'fixture.deploy', localId: 'platform' } }, machines: [],
            provider: { credentialPrincipal: { kind: 'account', accountId: f.actor.id,
                purpose: { consumer: { pluginId: 'fixture.deploy', localId: 'platform' }, purpose: 'manage' },
                target: { kind: 'account', account: { service: { pluginId: 'fixture.deploy', localId: 'service' }, accountId: 'credential' } } },
                providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } };
        // VERCEL-JOURNEY #139: native creation keeps Link's signed scope when
        // the private providerCreate intent becomes a stored Link publication.
        const { provider, ...linkInput } = input;
        const rootInput = providerIntent === 'created' ? { ...linkInput, providerCreate: {
            credentialRef: provider.credentialPrincipal.target.account,
            credentialPrincipal: provider.credentialPrincipal,
            providerEnvironment: provider.providerEnvironment,
            providerAccountId: provider.providerIdentity.providerAccountId,
            resourceName: 'reviewed-project', sourceMethod: 'upload',
        } } : input;
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input: rootInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId,
            requestId: envelope.requestId, target: envelope.target, machineId: f.machine.id,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input: rootInput });
        expect(authorization.binding.custodianAccountId).toBe(f.owner.id);
        expect(authorization.binding.deploymentLinkAdmission).toEqual({ environmentId: environment.id, owner });
        // Home-derived facts are never mint input; the re-mint derives them again.
        const { deploymentReviewedChildPlan: _plan, ...rootFacts } = authorization.binding;
        const mintInput = { ...rootFacts, deploymentLinkAdmission: undefined };
        const projected = await auth.mintExternalActionExecutionAuthorization(mintInput, { deploymentLinkEnvironmentId: environment.id });
        expect(projected.binding.deploymentLinkAdmission).toEqual(authorization.binding.deploymentLinkAdmission);
        // A relay of the same root is admitted with the same reviewed child plan.
        expect(projected.binding.deploymentReviewedChildPlan).toEqual(authorization.binding.deploymentReviewedChildPlan);
        expect(authorization.binding.deploymentReviewedChildPlan?.map(child => child.role)).toEqual(['target-retention:', 'platform-failure.setup', 'create']);
        await expect(auth.mintExternalActionExecutionAuthorization({ ...mintInput,
            deploymentLinkAdmission: { environmentId: environment.id, owner: otherOwner } }, { input }))
            .rejects.toMatchObject({ code: 'credential_scope_denied' });
        await expect(auth.mintExternalActionExecutionAuthorization(mintInput, { input, deploymentLinkEnvironmentId: otherEnvironment.id }))
            .rejects.toMatchObject({ code: 'credential_scope_denied' });
        const path = '/v1/deployments/targets/list';
        const body = { serverId, scope: owner, selection: { source: input.source, targetKind: input.targetKind } };
        expect(await readDeploymentLinkPreparationHttpPurpose(db, ExternalActionExecutionAuthorizationBindingV1Schema.parse(mintInput),
            actionId, { method: 'POST', path, body }, () => false)).toBe(false);
        const proof = (payload: unknown, url = path, effectActionId = actionId, method = 'POST') => ({
            authorizationToken: authorization.token, effectActionId,
            encodedTarget: encodeExternalActionResolvedTargetV1(envelope.target), method, path: url, body: payload,
            machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId,
                target: envelope.target, installationId: f.machine.installationId!, requestId: envelope.requestId,
                method, path: url, body: payload, privateKey: f.key.secretKey }),
        });
        const headers = (signed: ReturnType<typeof proof>) => ({
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: signed.authorizationToken,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: signed.effectActionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: signed.encodedTarget,
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signed.machineSignature,
        });
        // Both scopes are genuinely readable by the requester; only this job's scope is delegated.
        expect(await inTx(tx => listDeploymentTargetLinksInTx(tx, f.actor.id, { serverId, scope: otherOwner })))
            .toEqual({ ok: true, items: [], nextCursor: null, coverage: 'complete' });
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const list = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: path,
                payload, headers: headers(proof(payload)) });
            const response = await list(body);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ ok: true, items: [], nextCursor: null, coverage: 'complete' });
            const otherScope = await list({ serverId, scope: otherOwner });
            expect.soft(otherScope.statusCode, 'another readable Team is outside this Link job').toBe(401);
            expect.soft(otherScope.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
            const read = (id: string) => {
                const url = `/v1/deployments/environments/${encodeURIComponent(id)}?serverId=${encodeURIComponent(serverId)}`;
                return app.inject({ method: 'GET', url,
                    headers: headers(proof(undefined, url, 'deployments.environments.get', 'GET')) });
            };
            const own = await read(environment.id);
            expect.soft(own.statusCode, own.body).toBe(200);
            const other = await read(otherEnvironment.id);
            expect.soft(other.statusCode, 'another Environment in the same Team is outside this Link job').toBe(401);
            expect.soft(other.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
            const environmentContentPath = `/v1/artifacts/${environment.contentArtifactId}`;
            const environmentContent = await app.inject({ method: 'GET', url: environmentContentPath,
                headers: headers(proof(undefined, environmentContentPath, actionId, 'GET')) });
            expect.soft(environmentContent.statusCode, 'Link failure-observer setup reads its admitted Environment content').toBe(200);
            const siblingContentPath = `/v1/artifacts/${otherEnvironment.contentArtifactId}`;
            const siblingContent = await app.inject({ method: 'GET', url: siblingContentPath,
                headers: headers(proof(undefined, siblingContentPath, actionId, 'GET')) });
            expect.soft(siblingContent.statusCode, 'a sibling Environment content is outside this Link job').toBe(401);
            const otherProvider = await f.artifact(f.actor.id, 'deployment-target-link.v1');
            await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: otherOwner.teamId, accessLevel: 'admin', createdByAccountId: f.actor.id }), artifactId: otherProvider.contentArtifactId } });
            const otherSource = await inTx(tx => createProjectSourceInTx(tx, f.actor.id, { serverId,
                requestKey: crypto.randomUUID(), name: 'Other Team Link', owner: otherOwner }));
            if (!otherSource.ok) throw new Error(otherSource.error);
            const outsideEnvironment = await db.deploymentEnvironment.create({ data: { projectSourceId: otherSource.source.id,
                createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: f.machine.id, ...content } });
            await db.deploymentTargetLink.create({ data: { environmentId: outsideEnvironment.id,
                createdByAccountId: f.actor.id, role: 'runtime', state: 'configured', sourceKind: 'plugin',
                pluginId: 'fixture.deploy', contributionLocalId: 'platform', targetKind: 'platform', ...otherProvider } });
            const otherProviderPath = `/v1/artifacts/${otherProvider.contentArtifactId}`;
            const otherProviderRead = await app.inject({ method: 'GET', url: otherProviderPath,
                headers: headers(proof(undefined, otherProviderPath, actionId, 'GET')) });
            expect(otherProviderRead.statusCode, 'another readable Team provider is outside this Link job').toBe(401);
            const existingProvider = await f.artifact(f.actor.id, 'deployment-target-link.v1');
            await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: owner.teamId, accessLevel: 'view', createdByAccountId: f.actor.id }), artifactId: existingProvider.contentArtifactId } });
            const existingLink = await db.deploymentTargetLink.create({ data: { environmentId: otherEnvironment.id,
                createdByAccountId: f.actor.id, role: 'runtime', state: 'configured', sourceKind: 'plugin',
                pluginId: 'fixture.deploy', contributionLocalId: 'platform', targetKind: 'platform', ...existingProvider } });
            const existingPath = `/v1/artifacts/${existingProvider.contentArtifactId}`;
            const existingRead = await app.inject({ method: 'GET', url: existingPath,
                headers: headers(proof(undefined, existingPath, actionId, 'GET')) });
            expect(existingRead.statusCode, 'Link compares provider content already listed in its admitted owner scope').toBe(200);
            // An approved replay re-reads the Link content its first, pre-approval run prepared. That
            // not-yet-linked publication is the requester's own content in this job's owner scope.
            const prepareReplayRead = async (grantTeamId: string) => {
                const prepared = await f.artifact(f.actor.id, 'deployment-target-link.v1');
                await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: grantTeamId, accessLevel: 'admin',
                    createdByAccountId: f.actor.id }), artifactId: prepared.contentArtifactId } });
                const preparedPath = `/v1/artifacts/${prepared.contentArtifactId}`;
                return await app.inject({ method: 'GET', url: preparedPath, headers: headers(proof(undefined, preparedPath, actionId, 'GET')) });
            };
            expect((await prepareReplayRead(owner.teamId)).statusCode, 'prepared Link content in this owner scope').toBe(200);
            expect((await prepareReplayRead(otherOwner.teamId)).statusCode, 'prepared Link content for another Team').toBe(401);
            const existingGrantPath = `${existingPath}/access/grants`;
            const existingGrants = await app.inject({ method: 'GET', url: existingGrantPath,
                headers: headers(proof(undefined, existingGrantPath, actionId, 'GET')) });
            expect(existingGrants.statusCode, 'inventory content does not delegate grant inspection').toBe(401);
            const existingUpdate = ArtifactJsonUpdateHttpInputV1Schema.parse({ expectedHeaderVersion: 1,
                header: encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Changed' }) });
            const refusedExistingUpdate = await app.inject({ method: 'POST', url: existingPath, payload: existingUpdate,
                headers: headers(proof(existingUpdate, existingPath)) });
            expect(refusedExistingUpdate.statusCode, 'inventory comparison does not delegate content mutation').toBe(401);
            await db.deploymentTargetLink.update({ where: { id: existingLink.id }, data: { detachedAt: new Date() } });
            const detachedRead = await app.inject({ method: 'GET', url: existingPath,
                headers: headers(proof(undefined, existingPath, actionId, 'GET')) });
            expect(detachedRead.statusCode, 'detached content is outside the live inventory').toBe(401);
            const admission = authorization.binding.deploymentLinkAdmission;
            if (!admission) throw new Error('Link admission missing');
            const artifactId = createDeploymentLinkContentArtifactIdV1({ ...authorization.binding, deploymentLinkAdmission: admission });
            const createBody = ArtifactJsonCreateHttpInputV1Schema.parse({ id: artifactId, kind: 'v1:other:deployment-target-link.v1',
                header: encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: '' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(input.provider) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', payload: createBody,
                headers: headers(proof(createBody, '/v1/artifacts')) });
            expect(created.statusCode, 'the admitted Link must publish its own private content').toBe(200);
            expect(await db.artifact.findUnique({ where: { id: artifactId }, select: { accountId: true,
                account: { select: { encryptionMode: true } } } }))
                .toEqual({ accountId: f.actor.id, account: { encryptionMode: 'plain' } });
            const grantBody = { artifactId, principal: owner, accessLevel: 'admin' };
            const grantPath = `/v1/artifacts/${artifactId}/access/grants`;
            const granted = await app.inject({ method: 'PUT', url: grantPath, payload: grantBody,
                headers: headers(proof(grantBody, grantPath, actionId, 'PUT')) });
            expect(granted.statusCode, granted.body).toBe(200);
            const recipientsPath = `/v1/artifacts/${artifactId}/access/recipients`;
            const recipients = await app.inject({ method: 'GET', url: recipientsPath,
                headers: headers(proof(undefined, recipientsPath, actionId, 'GET')) });
            expect(recipients.statusCode, recipients.body).toBe(200);
            const unrelated = await f.artifact(f.actor.id, 'deployment-target-link.v1');
            const deniedCreateBodies = [
                { ...createBody, id: crypto.randomUUID() },
                { ...createBody, kind: 'v1:other:deployment-environment.v1' },
                { ...createBody, approvalState: 'open' },
            ];
            for (const deniedBody of deniedCreateBodies) {
                const payload = ArtifactJsonCreateHttpInputV1Schema.parse(deniedBody);
                const refused = await app.inject({ method: 'POST', url: '/v1/artifacts', payload,
                    headers: headers(proof(payload, '/v1/artifacts')) });
                expect(refused.statusCode, refused.body).toBe(401);
                if (payload.id !== artifactId) expect(await db.artifact.findUnique({ where: { id: payload.id } })).toBeNull();
            }
            const wrongGrant = { ...grantBody, principal: otherOwner };
            const deniedGrant = await app.inject({ method: 'PUT', url: grantPath, payload: wrongGrant,
                headers: headers(proof(wrongGrant, grantPath, actionId, 'PUT')) });
            expect(deniedGrant.statusCode, deniedGrant.body).toBe(401);
            expect(await db.artifactGrant.count({ where: { principalKind: 'team', artifactId, teamId: otherOwner.teamId } })).toBe(0);
            for (const id of [artifactId, unrelated.contentArtifactId]) {
                const before = await db.artifact.findUnique({ where: { id }, select: { headerVersion: true, bodyVersion: true } });
                const artifactPath = `/v1/artifacts/${id}`;
                const updateBody = ArtifactJsonUpdateHttpInputV1Schema.parse({ header: createBody.header, expectedHeaderVersion: 1 });
                const refusedUpdate = await app.inject({ method: 'POST', url: artifactPath, payload: updateBody,
                    headers: headers(proof(updateBody, artifactPath)) });
                expect(refusedUpdate.statusCode, refusedUpdate.body).toBe(401);
                const refusedDelete = await app.inject({ method: 'DELETE', url: artifactPath,
                    headers: headers(proof(undefined, artifactPath, actionId, 'DELETE')) });
                expect(refusedDelete.statusCode, refusedDelete.body).toBe(401);
                expect(await db.artifact.findUnique({ where: { id }, select: { headerVersion: true, bodyVersion: true } })).toEqual(before);
            }
            const unrelatedPath = `/v1/artifacts/${unrelated.contentArtifactId}`;
            const deniedRead = await app.inject({ method: 'GET', url: unrelatedPath,
                headers: headers(proof(undefined, unrelatedPath, actionId, 'GET')) });
            expect(deniedRead.statusCode, deniedRead.body).toBe(401);
            const unrelatedGrant = { ...grantBody, artifactId: unrelated.contentArtifactId };
            const unrelatedGrantPath = `${unrelatedPath}/access/grants`;
            const deniedOldGrant = await app.inject({ method: 'PUT', url: unrelatedGrantPath, payload: unrelatedGrant,
                headers: headers(proof(unrelatedGrant, unrelatedGrantPath, actionId, 'PUT')) });
            expect(deniedOldGrant.statusCode, deniedOldGrant.body).toBe(401);
            expect(await db.artifactGrant.count({ where: { principalKind: 'team', artifactId: unrelated.contentArtifactId } })).toBe(0);
            const stored = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { headerVersion: true, bodyVersion: true } });
            const prepared = { contentArtifactId: artifactId, contentHeaderVersion: stored.headerVersion, contentBodyVersion: stored.bodyVersion };
            const link = (target: typeof environment) => {
                const payload = DeploymentTargetLinkInputV1Schema.parse({ serverId, environmentId: target.id,
                    expectedRevision: target.revision, requestKey: crypto.randomUUID(), role: input.role,
                    targetId: input.targetId, targetKind: input.targetKind, source: input.source, machines: [], ...prepared });
                const url = `/v1/deployments/environments/${encodeURIComponent(target.id)}/targets`;
                return app.inject({ method: 'POST', url, payload, headers: headers(proof(payload, url)) });
            };
            const linked = await link(environment);
            expect(linked.statusCode, 'the admitted Environment Link must remain usable').toBe(200);
            expect(linked.json()).toMatchObject({ ok: true, environmentId: environment.id });
            expect(await db.deploymentTargetLink.count({ where: { environmentId: environment.id } })).toBe(1);
            // The reviewed receipt setup retains its qualified effect on observation HTTP.
            const setupAction = formatQualifiedPluginActionId({ pluginId: 'happier.machine.services', localId: 'deployment-failed/setup' });
            const setupInput = { v: 1, serverId, environmentId: environment.id, targetLinkId: linked.json().targetLinkId };
            const setupRequest = (url: string, role: string | null = 'platform-failure.setup', method: 'GET' | 'POST' = 'GET', payload?: Record<string, unknown>) => {
                const reviewedChild = role === null ? undefined : { actionId: setupAction, role,
                    inputDigest: computeActionInputApprovalDigestV1(setupAction, setupInput) };
                const signed = proof(payload, url, setupAction, method);
                return app.inject({ method, url, ...(payload ? { payload } : {}), headers: {
                    ...headers(signed),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId: setupAction, target: envelope.target,
                        installationId: f.machine.installationId!, requestId: envelope.requestId, method, path: url,
                        body: payload, privateKey: f.key.secretKey, ...(reviewedChild ? { reviewedChild } : {}),
                    }),
                    ...(reviewedChild ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild) } : {}),
                } });
            };
            const setupEnvironmentPath = `/v1/deployments/environments/${environment.id}?serverId=${encodeURIComponent(serverId)}`;
            const setupEnvironment = await setupRequest(setupEnvironmentPath);
            expect.soft(setupEnvironment.statusCode, 'reviewed Link setup reads its admitted Environment').toBe(200);
            const setupContent = await setupRequest(`/v1/artifacts/${artifactId}`);
            expect.soft(setupContent.statusCode, 'reviewed Link setup opens this Link content').toBe(200);
            for (const refused of [
                await setupRequest(`/v1/deployments/environments/${otherEnvironment.id}?serverId=${encodeURIComponent(serverId)}`),
                await setupRequest(`/v1/artifacts/${existingProvider.contentArtifactId}`),
                await setupRequest(setupEnvironmentPath, null),
                await setupRequest(setupEnvironmentPath, 'unreviewed-role'),
                await setupRequest(`/v1/artifacts/${artifactId}`, 'platform-failure.setup', 'POST', { header: createBody.header, expectedHeaderVersion: 1 }),
            ]) {
                expect.soft(refused.statusCode, 'setup adds no sibling, unreviewed, or mutation authority').toBe(401);
                expect.soft(refused.json()).toMatchObject({ error: 'invalid_token' });
            }
            if (providerIntent === 'created') {
                expect(f.actor.id).not.toBe(f.owner.id);
                const createRootInput = DeploymentTargetLinkCreateIntentInputV1Schema.parse(rootInput);
                const requesterHttpProjection = {
                    authorizationToken: authorization.token,
                    createRequestHeaders: async (request: {
                        effectActionId: string; method: string; path: string; body?: unknown;
                        reviewedChild?: ReviewedActionChildHttpProofV1;
                    }) => createExternalActionAuthorizedRequestHeaders({
                        authorization: { v: 1, token: authorization.token, binding: authorization.binding },
                        effectActionId: request.effectActionId,
                        target: envelope.target,
                        installationId: f.machine.installationId!,
                        method: request.method,
                        path: request.path,
                        ...(request.body !== undefined ? { body: request.body } : {}),
                        ...(request.reviewedChild ? { reviewedChild: request.reviewedChild } : {}),
                        privateKey: f.key.secretKey,
                    }),
                };
                const admittedContext: ActionExecutorContext = {
                    surface: 'cli',
                    authority: 'present_user',
                    serverId,
                    serverIdentityId: serverId,
                    runtimeAccountId: f.actor.id,
                    actionRequestId: envelope.requestId,
                    externalActionTarget: envelope.target,
                    externalActionExecutionAuthorization: {
                        v: 1,
                        token: authorization.token,
                        binding: authorization.binding,
                        requesterHttpProjection,
                    },
                };
                for (const localId of ['workers-create', 'pages-create'] as const) {
                    const target = {
                        id: `cloudflare-${localId}`,
                        role: 'runtime' as const,
                        targetKind: localId === 'workers-create' ? 'cloudflare-workers' : 'cloudflare-pages',
                        title: localId === 'workers-create' ? 'Cloudflare Workers' : 'Cloudflare Pages',
                        source: { kind: 'plugin' as const, contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'runtime' } },
                        sources: { upload: { supported: true as const } },
                        actions: {
                            create: {
                                kind: 'plugin' as const,
                                actionId: formatQualifiedPluginActionId({ pluginId: 'happier.deploy.cloudflare', localId }),
                            },
                        },
                    } as unknown as Parameters<typeof prepareRuntimeTargetCreateForHost>[1];
                    const plan = prepareRuntimeTargetCreateForHost(createRootInput, target, { id: environment.id, name: 'Team Link' });
                    const createChild = plan.children[0]!;
                    expect(createChild.role).toBe('create');
                    let invokedCreateChild = false;
                    const qualifiedCreateActionId = formatQualifiedPluginActionId({ pluginId: 'happier.deploy.cloudflare', localId });
                    const port = createHostReviewedChildPortV1({
                        actionId,
                        input: rootInput,
                        context: admittedContext,
                        plan,
                        policies: [{ action: createChild.action, role: createChild.role, surface: 'cli' }],
                        reviewAdmitted: true,
                        execute: async (_childInput, childContext) => {
                            invokedCreateChild = true;
                            const childHttp = childContext.externalActionExecutionAuthorization?.requesterHttpProjection;
                            if (!childHttp) throw new Error('Expected production Create-child HTTP projection');
                            const childRequest = async (url: string, method: 'GET' | 'POST' = 'GET', payload?: Record<string, unknown>) => {
                                const childHeaders = await childHttp.createRequestHeaders({
                                    effectActionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
                                    method,
                                    path: url,
                                    ...(payload ? { body: payload } : {}),
                                });
                                if (!childHeaders) throw new Error(`Expected signed Create-child headers for ${method} ${url}`);
                                expect(childHeaders[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(qualifiedCreateActionId);
                                expect(childHeaders[EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]).toBeDefined();
                                return app.inject({ method, url, ...(payload ? { payload } : {}), headers: childHeaders });
                            };
                            const admittedEnvRead = await childRequest(setupEnvironmentPath);
                            expect.soft(admittedEnvRead.statusCode, `reviewed ${localId} child reads admitted Environment: ${admittedEnvRead.body}`).toBe(200);
                            const admittedContentRead = await childRequest(environmentContentPath);
                            expect.soft(admittedContentRead.statusCode, `reviewed ${localId} child opens admitted Environment content Artifact: ${admittedContentRead.body}`).toBe(200);
                            for (const refused of [
                                await childRequest(`/v1/deployments/environments/${otherEnvironment.id}?serverId=${encodeURIComponent(serverId)}`),
                                await childRequest(siblingContentPath),
                                await childRequest(environmentContentPath, 'POST', { header: createBody.header, expectedHeaderVersion: 1 }),
                            ]) {
                                expect.soft(refused.statusCode, `reviewed ${localId} child refuses unrelated Team Environment or mutation`).toBe(401);
                                expect.soft(refused.json()).toMatchObject({ error: 'invalid_token' });
                            }
                            return { ok: true as const, result: {} };
                        },
                    });
                    const createChildResult = await port.invoke(createChild);
                    expect(createChildResult).toEqual({ ok: true, result: {} });
                    expect(invokedCreateChild).toBe(true);
                }
            }
            const substituted = await link(otherEnvironment);
            expect.soft(substituted.statusCode, 'a sibling Environment Link is outside this admitted job').toBe(401);
            expect.soft(substituted.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
            expect.soft(await db.deploymentTargetLink.count({ where: { environmentId: otherEnvironment.id } }),
                'the sibling Environment keeps only its pre-existing inventory Link').toBe(1);
        }, { authentication: 'real' });
        expect(await verifyExternalActionDomainExecutionRequest(proof({ ...body, serverId: 'another-home' }))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof({ ...body, private: true }))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(body, `${path}?scope=other`))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(body, path, 'deployments.environments.get'))).toBeNull();
    });

    it.each(['preview', 'apply'] as const)('reads Account encryption currentness before a signed Compose Create in %s mode', async mode => {
        const f = await fixture();
        const account = await createRotatedE2eeAccount({ existingAccountId: f.actor.id, seed: mode === 'preview' ? 210 : 211 });
        const machineKey = nacl.randomBytes(32);
        await db.machine.update({ where: { id: f.machine.id }, data: { active: true,
            metadata: 'encrypted-content',
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
                recipientPublicKey: account.retiredContent.publicKey, randomBytes: nacl.randomBytes }),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const { copyFrom: _copy, ...base } = f.input;
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...base, mode,
            definition: { from: 'compose', document: 'services: {app: {image: nginx:1}}', profiles: [], services: ['app'] },
            controllerMachineId: f.machine.id, retainPreviousDeployments: 3 });
        const actionId = f.binding.actionId;
        const { target, requestId } = f.binding;
        const encryption = { type: 'dataKey' as const, publicKey: account.retiredContent.publicKey,
            machineKey: account.retiredContent.secretKey, contentRoot: account.rotatedRoot };
        const envelope = sealExternalActionRequestV2({ input, material: { ...encryption, machineKey }, randomBytes: nacl.randomBytes,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            binding: { serverIdentityId: serverId, actionId, accountId: f.actor.id, target, requestId,
                authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch } } });
        const token = await auth.createToken(f.actor.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => {
            registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Unexpected daemon dispatch'); } });
            registerAccountEncryptionRoutes(app);
            registerDeploymentRoutes(app);
            artifactsRoutes(app);
        }, async app => {
            const minted = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                headers: { authorization: `Bearer ${token}` }, payload: { v: 1, envelope, machineId: f.machine.id } });
            expect(minted.statusCode, minted.statusCode === 200 ? undefined : minted.body).toBe(200);
            const authorization = minted.json<Awaited<ReturnType<typeof auth.mintExternalActionExecutionAuthorization>>>();
            expect(authorization.binding.deploymentPreparationAdmission).toMatchObject({
                operation: 'create', mode, source: { id: f.destination.source.id },
            });
            const sign = (request: Readonly<{ method: string; path: string; body?: unknown }>, effectActionId = actionId,
                signer: Pick<typeof f, 'machine' | 'key'> = f) => createExternalActionAuthorizedRequestHeaders({
                authorization, effectActionId, target, installationId: signer.machine.installationId!,
                ...request, privateKey: signer.key.secretKey,
            });
            const send = (path: string, effectActionId = actionId, signer: Pick<typeof f, 'machine' | 'key'> = f) =>
                app.inject({ method: 'GET', url: path, headers: sign({ method: 'GET', path }, effectActionId, signer) });
            const bearer = await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
                headers: { authorization: `Bearer ${token}` } });
            expect(bearer.statusCode).toBe(200);
            const queryless = await send(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
            expect(queryless.statusCode, queryless.body).toBe(200);
            // The CLI reads identity first, then its E2EE Artifact writer asks for the seal recipient.
            if (mode === 'apply') {
                const url = await app.listen({ host: '127.0.0.1', port: 0 });
                const store = createAccountArtifactStore({ serverIdentityId: serverId,
                    accountContent: { accountId: f.actor.id, encryption, accountE2eeCustody: undefined,
                        accountXWingPublicKey: account.currentRecipient.publicKey },
                    getAccountEncryptionMode: async () => 'e2ee' });
                const artifactId = createDeploymentPreparationContentArtifactIdV1(authorization.binding, 'environment');
                const created = await runWithServerHttpBaseUrl(url, () => store.create({
                    artifactId, header: { kind: 'deployment-environment.v1', title: input.name },
                    body: JSON.stringify(createDeploymentEnvironmentDetailV1().content),
                    authorizationHeaders: async request => sign(request),
                }));
                expect(created.artifactId).toBe(artifactId);
            } else {
                const seal = await send(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
                expect(seal.statusCode, seal.body).toBe(200);
                expect(seal.json()).toMatchObject({ mode: 'e2ee', signedXWingRecipient: { binding: { accountId: f.actor.id } } });
            }
            const foreign = await fixture();
            for (const refused of [
                await send(`${ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1}&extra=1`),
                await send(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, 'machines.services.list'),
                await send(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, actionId, foreign),
                await send(`/v1/deployments/environments/${foreign.original.id}?serverId=${serverId}`),
            ]) expect(refused.statusCode, refused.body).toBe(401);
        }, { authentication: 'real' });
    });

    it('admits queryless GET /v1/account/encryption/currentness for deployments.targets.link preparation and refuses query-bearing, non-GET, reviewed-child, unrelated, and foreign reads', async () => {
        const f = await fixture();
        const foreign = await fixture();
        const content = await f.artifact(f.actor.id);
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, ...content } });
        const actionId = 'deployments.targets.link';
        const input = { serverId, environmentId: environment.id, expectedRevision: environment.revision,
            requestKey: crypto.randomUUID(), role: 'runtime', targetId: 'fixture.platform', targetKind: 'platform',
            source: { kind: 'plugin', contribution: { pluginId: 'fixture.deploy', localId: 'platform' } }, machines: [],
            provider: { credentialPrincipal: { kind: 'account', accountId: f.actor.id,
                purpose: { consumer: { pluginId: 'fixture.deploy', localId: 'platform' }, purpose: 'manage' },
                target: { kind: 'account', account: { service: { pluginId: 'fixture.deploy', localId: 'service' }, accountId: 'credential' } } },
                providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } };
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId,
            requestId: envelope.requestId, target: envelope.target, machineId: f.machine.id,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
        const unrelatedInput = {};
        const unrelatedEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input: unrelatedInput };
        const unrelatedAuth = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.owner.id, authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
            actionId: 'machines.services.list', requestId: unrelatedEnvelope.requestId, target: unrelatedEnvelope.target,
            machineId: f.machine.id, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(unrelatedEnvelope) },
            { input: unrelatedInput });
        const currentnessPath = '/v1/account/encryption/currentness';
        const signHeaders = (params: { authz: typeof authorization; reqId: string; effect: string; method: string; url: string;
            payload?: unknown; signer?: typeof f; reviewedChild?: Parameters<typeof encodeReviewedActionChildHttpProofV1>[0] }) => {
            const signer = params.signer ?? f;
            return {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: params.authz.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: params.effect,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(envelope.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: params.authz.token, effectActionId: params.effect, target: envelope.target,
                    installationId: signer.machine.installationId!, requestId: params.reqId, method: params.method,
                    path: params.url, body: params.payload, privateKey: signer.key.secretKey,
                    ...(params.reviewedChild ? { reviewedChild: params.reviewedChild } : {}),
                }),
                ...(params.reviewedChild ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(params.reviewedChild) } : {}),
            };
        };
        await withAuthenticatedTestApp(app => { registerAccountEncryptionRoutes(app); }, async app => {
            const ok = await app.inject({ method: 'GET', url: currentnessPath,
                headers: signHeaders({ authz: authorization, reqId: envelope.requestId, effect: actionId, method: 'GET', url: currentnessPath }) });
            expect(ok.statusCode, ok.body).toBe(200);
            expect(ok.json()).toMatchObject({ mode: 'plain' });

            const withQuery = await app.inject({ method: 'GET', url: `${currentnessPath}?x=1`,
                headers: signHeaders({ authz: authorization, reqId: envelope.requestId, effect: actionId, method: 'GET', url: `${currentnessPath}?x=1` }) });
            expect(withQuery.statusCode, 'query-bearing currentness read must be refused').toBe(401);
            expect(withQuery.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });

            const setupAction = formatQualifiedPluginActionId({ pluginId: 'happier.machine.services', localId: 'deployment-failed/setup' });
            const reviewedChild = { role: 'platform-failure.setup', actionId: setupAction,
                inputDigest: computeActionInputApprovalDigestV1(setupAction, { environmentId: environment.id }) };
            const byReviewedChild = await app.inject({ method: 'GET', url: currentnessPath,
                headers: signHeaders({ authz: authorization, reqId: envelope.requestId, effect: setupAction, method: 'GET',
                    url: currentnessPath, reviewedChild }) });
            expect(byReviewedChild.statusCode, 'reviewed setup child must not inherit currentness read').toBe(401);
            expect(byReviewedChild.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'effect_family' });

            const unrelated = await app.inject({ method: 'GET', url: currentnessPath,
                headers: signHeaders({ authz: unrelatedAuth, reqId: unrelatedEnvelope.requestId, effect: 'machines.services.list',
                    method: 'GET', url: currentnessPath }) });
            expect(unrelated.statusCode, 'unrelated root must not inherit Link currentness read').toBe(401);
            expect(unrelated.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });

            const mismatchedEffect = await app.inject({ method: 'GET', url: currentnessPath,
                headers: signHeaders({ authz: authorization, reqId: envelope.requestId, effect: 'deployments.environments.get',
                    method: 'GET', url: currentnessPath }) });
            expect(mismatchedEffect.statusCode, 'Link currentness read must bind to the Link effectActionId').toBe(401);
            expect(mismatchedEffect.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });

            const foreignSigned = await app.inject({ method: 'GET', url: currentnessPath,
                headers: signHeaders({ authz: authorization, reqId: envelope.requestId, effect: actionId, method: 'GET',
                    url: currentnessPath, signer: foreign }) });
            expect(foreignSigned.statusCode, 'foreign Account Machine signature must be refused').toBe(401);
        }, { authentication: 'real' });

        // Non-GET currentness request must be refused as verification_purpose at the purpose verifier.
        const postRefusals: string[] = [];
        const postVerified = await verifyExternalActionDomainExecutionRequest({
            authorizationToken: authorization.token, effectActionId: actionId,
            encodedTarget: encodeExternalActionResolvedTargetV1(envelope.target),
            method: 'POST', path: currentnessPath, body: {}, routeInput: {},
            machineSignature: signExternalActionMachineRequestV1({
                authorizationToken: authorization.token, effectActionId: actionId, target: envelope.target,
                installationId: f.machine.installationId!, requestId: envelope.requestId, method: 'POST',
                path: currentnessPath, body: {}, privateKey: f.key.secretKey,
            }),
            onRefusal: phase => { postRefusals.push(phase); },
        });
        expect(postVerified).toBeNull();
        expect(postRefusals).toEqual(['verification_purpose']);
    });

    it.each([
        [DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, { mode: 'apply',
            definition: { contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` }, path: 'compose.yaml',
            workspace: { kind: 'workspace-ref', serverId, id: 'selected-workspace' },
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'child/app' },
            baseBranch: 'main', baseCommit: 'a'.repeat(40) }],
        [DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, { role: 'runtime', targetId: 'own-server', targetKind: 'ownServer', machines: [] }],
        [DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, { intent: 'rekeyAndSave',
            replacement: { ref: formatSharedSavedSecretRefV1('new-password'), resourceRevision: 1 } }],
        [DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, { rotate: true }],
        [MACHINE_SERVICE_ADOPT_ACTION_ID, { mode: 'apply', serviceId: 'watched-compose', expectedGeneration: 'generation',
            reviewedDigest: `sha256:${'a'.repeat(64)}`, profiles: [], bindingsConfirmed: true, bindings: [] }],
    ] as const)('scopes the signed seal recipient read for Artifact publication under %s', async (actionId, options) => {
        const f = await fixture();
        const foreign = await fixture();
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, ...await f.artifact(f.actor.id) } });
        const target = f.binding.target;
        const mint = (root: string, value: unknown) => {
            const requestId = crypto.randomUUID();
            const envelope = { v: 1 as const, requestId, target, input: value };
            const preparation = projectDeploymentPreparationAdmissionV1(root, value);
            return auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
                accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch },
                actionId: root, requestId, target, machineId: f.machine.id,
                ...(preparation ? { deploymentPreparationAdmission: preparation } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input: value });
        };
        const input = actionId === MACHINE_SERVICE_ADOPT_ACTION_ID ? { serverId, ...options,
            machineId: f.machine.id, requestKey: crypto.randomUUID(), destination: {
                projectSourceId: f.destination.source.id, controllerMachineId: f.machine.id,
                name: 'Adopted service', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            } } : { serverId, environmentId: environment.id, ...options,
            ...(actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1 ? {} : { expectedRevision: environment.revision }),
            ...(actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 ? { requestKey: crypto.randomUUID(),
                machines: [{ machineId: f.machine.id, installationId: f.machine.installationId! }] } : {}) };
        const authorization = await mint(actionId, getActionSpec(actionId).inputSchema.parse(input));
        const unrelated = await mint('machines.services.list', {});
        const seal = ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1;
        const sign = (credential = authorization, path = seal, signer = f, method = 'GET', body?: unknown) =>
            createExternalActionAuthorizedRequestHeaders({ authorization: credential, effectActionId: credential.binding.actionId,
                target, installationId: signer.machine.installationId!, method, path, body, privateKey: signer.key.secretKey });
        await withAuthenticatedTestApp(registerAccountEncryptionRoutes, async app => {
            for (const path of [ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, seal]) {
                const response = await app.inject({ method: 'GET', url: path, headers: sign(authorization, path) });
                expect(response.statusCode, response.body).toBe(200);
            }
            const otherQuery = `${seal}&extra=1`;
            for (const [url, headers] of [
                [otherQuery, sign(authorization, otherQuery)],
                [seal, sign(authorization, seal, foreign)],
                [seal, sign(unrelated)],
            ] as const) expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(401);
        }, { authentication: 'real' });
        for (const [method, body] of [['POST', undefined], ['GET', {}]] as const) {
            expect(await verifyExternalActionDomainExecutionRequest({ authorizationToken: authorization.token,
                effectActionId: actionId, encodedTarget: encodeExternalActionResolvedTargetV1(target),
                method, path: seal, routeInput: { recipient: 'seal' }, body,
                machineSignature: sign(authorization, seal, f, method, body)[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] })).toBeNull();
        }
    });

    it.each(['preview', 'adoption'] as const)('scopes seal currentness to the reviewed %s bindings child', async kind => {
        const preview = kind === 'preview' ? await previewFixture() : undefined;
        const f = preview?.f ?? await fixture();
        const bindings = [{ purpose: 'variable', name: 'FIXTURE_VALUE', phase: 'runtime',
            source: { kind: 'value', value: 'public' } }] as const;
        const requestKey = preview?.input.requestKey ?? crypto.randomUUID();
        const authorization = preview?.authorization ?? await (async () => {
            const actionId = MACHINE_SERVICE_ADOPT_ACTION_ID;
            const input = getActionSpec(actionId).inputSchema.parse({ serverId, mode: 'apply', machineId: f.machine.id,
                serviceId: 'watched-compose', expectedGeneration: 'generation', reviewedDigest: `sha256:${'a'.repeat(64)}`,
                profiles: [], bindingsConfirmed: true, bindings, requestKey,
                destination: { projectSourceId: f.destination.source.id, controllerMachineId: f.machine.id,
                    name: 'Adopted service', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers' } });
            const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input };
            return auth.mintExternalActionExecutionAuthorization({ ...f.binding, actionId,
                deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
        })();
        const content = await f.artifact(f.actor.id);
        const effectActionId = DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1;
        const child = authorization.binding.deploymentReviewedChildPlan?.find(entry => entry.action === effectActionId
            && entry.role !== DEPLOYMENT_BACKUP_BINDINGS_CHILD_ROLE_V1);
        if (!child) throw new Error('Expected the signed binding review');
        await withAuthenticatedTestApp(registerAccountEncryptionRoutes, async app => {
            const read = (path: string, reviewedChild?: Parameters<typeof encodeReviewedActionChildHttpProofV1>[0]) => {
                const method = 'GET';
                return app.inject({ method, url: path, headers: createExternalActionAuthorizedRequestHeaders({
                    authorization, effectActionId, target: authorization.binding.target, installationId: f.machine.installationId!,
                    method, path, reviewedChild, privateKey: f.key.secretKey,
                }) });
            };
            const created = preview ? await db.deploymentEnvironment.create({ data: {
                projectSourceId: f.destination.source.id, createdByAccountId: f.actor.id,
                protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers', controllerMachineId: f.machine.id,
                previewTemplateEnvironmentId: preview.template.id, previewRepositoryId: f.destination.source.id,
                previewPullRequestId: preview.input.preview.pullRequestId, previewTargetLinkId: preview.runtime.id, ...content,
            } }).then(row => ({ environmentId: row.id, revision: row.revision })) : await inTx(async tx => {
                const result = await createDeploymentEnvironmentInTx(tx, f.actor.id, { serverId, requestKey,
                    projectSourceId: f.destination.source.id, controllerMachineId: f.machine.id, protection: 'nonProduction',
                    purpose: 'standard', deployerMode: 'managers', ...content });
                if (!result.ok) throw new Error(result.error);
                return result;
            });
            const reviewedChild = { actionId: effectActionId, role: child.role,
                inputDigest: computeActionInputApprovalDigestV1(effectActionId, { serverId, environmentId: created.environmentId,
                    expectedRevision: created.revision, set: bindings, remove: [] }) };
            const mode = await read(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, reviewedChild);
            expect(mode.statusCode, mode.body).toBe(200);
            const seal = await read(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, reviewedChild);
            expect(seal.statusCode, seal.body).toBe(200);
            const wrongQuery = await read(`${ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1}&extra=1`, reviewedChild);
            expect(wrongQuery.statusCode, wrongQuery.body).toBe(401);
            const wrongRole = await read(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { ...reviewedChild, role: 'unreviewed' });
            expect(wrongRole.statusCode, wrongRole.body).toBe(401);
        }, { authentication: 'real' });
    });

    it.each(['deployments.environments.create', 'deployments.targets.link'] as const)(
        'admits only exact reviewed target retention under the scoped %s requester and root', async actionId => {
        const f = await fixture();
        const content = await f.artifact(f.actor.id);
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, ...content } });
        const machines = [{ machineId: f.machine.id, installationId: f.machine.installationId! }];
        const input = actionId === 'deployments.environments.create'
            ? { ...f.input, controllerMachineId: f.machine.id, ...content, firstTargetLink: { machines, ...content } }
            : { serverId, environmentId: environment.id, expectedRevision: environment.revision, requestKey: crypto.randomUUID(),
                targetId: 'own-server', role: 'runtime', machines, ...content };
        const mint = async (rootActionId: typeof actionId | 'deployments.environments.update', rootInput: typeof input | typeof update) => {
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target: f.binding.target, input: rootInput };
            return auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
                accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId: rootActionId,
                requestId: envelope.requestId, target: envelope.target, machineId: f.machine.id,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(projectDeploymentPreparationAdmissionV1(rootActionId, rootInput)
                    ? { deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(rootActionId, rootInput) } : {}),
            }, { input: rootInput });
        };
        const update = { serverId, environmentId: environment.id, expectedRevision: environment.revision, ...content };
        const authorization = await mint(actionId, input);
        const childAction = 'machines.managed.retention.update' as const;
        // Match the retained guest topology: its provisioner controller is another Machine.
        const controller = actionId === 'deployments.environments.create'
            ? await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.actor.id,
                metadata: f.machine.metadata, dataEncryptionKey: f.machine.dataEncryptionKey,
                installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } }) : f.machine;
        const provider = { pluginId: 'fixture.compute', localId: 'vm' };
        const provisioner = MachineProvisionerContributionV1Schema.parse({ id: provider.localId, title: 'VM', icon: 'machine',
            resourceKind: 'vm', schemaVersion: 1, platforms: ['linux'], prerequisites: [],
            launchSchema: { type: 'object', properties: {}, additionalProperties: false },
            resourceSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
            billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
            actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } });
        const roles = defineMachineProvisionerSchemas({ launch: defineProtocolObject({}, { policy: 'closed' }),
            resource: defineProtocolObject({ id: defineProtocolString() }, { policy: 'closed' }) });
        const roleActions = [
            { id: 'check', inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
            { id: 'acquire', inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
            { id: 'bootstrap', inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
            { id: 'inspect', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
            { id: 'power', inputSchema: roles.powerInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
            { id: 'destroy', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
        ];
        const declaration = createReleaseLessDeclarationV1(PluginManifestV2Schema.parse({ schemaVersion: 2,
            id: provider.pluginId, version: '1.0.0', displayName: 'Retention fixture', engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 }, contributes: { machineProvisioners: [provisioner], actions: roleActions.map(action => ({
                ...action, title: action.id, execution: { target: 'daemon' }, surfaces: ['plugin'], scopes: ['global'], dangerLevel: 'safe' })) } }));
        await db.machine.update({ where: { id: controller.id }, data: { pluginMaterializationRevision: BigInt(1) } });
        await db.accountPluginIntent.create({ data: { accountId: f.actor.id, pluginId: provider.pluginId, enabled: true,
            writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: f.actor.id, serverIdentityId: serverId,
            machineId: controller.id, materializationId: controller.installationId!, pluginId: provider.pluginId, version: '1.0.0',
            sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const allocation = await db.managedMachine.create({ data: { homeId: serverId, custodianAccountId: f.actor.id,
            admittedActionRequestId: crypto.randomUUID(), admittedInput: { enrollmentAccountId: f.actor.id },
            launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
            allocation: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'guest' } },
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId,
            enrolledMachineId: controller.id === f.machine.id ? undefined : f.machine.id,
            retention: { kind: 'unused', afterMs: 1_000, effect: 'stop' }, wakeOnAcceptedMessage: true } });
        const childRequestId = deriveWorkflowReplacementId(['action.child', authorization.binding.requestId, actionId, childAction, 0]);
        const body = { homeId: serverId, managedId: allocation.id, expectedIntentRevision: allocation.intentRevision,
            retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: true };
        const reviewedChild = { actionId: childAction, role: `target-retention:${f.machine.id}`,
            inputDigest: computeActionInputApprovalDigestV1(childAction, body) };
        const proof = (credential = authorization, requestBody: unknown = body,
            child: Readonly<{ actionId: string; role: string; inputDigest: string }> | null = reviewedChild,
            signingKey = f.key.secretKey, effectActionId: string = childAction) => {
            const path = effectActionId === 'machines.managed.list' ? managedMachineActionEndpointPathV1(effectActionId)
                : '/v1/machines/managed/controller/admit-control';
            const transportBody = effectActionId === childAction
                ? { action: childAction, requestId: childRequestId, input: requestBody } : requestBody;
            return { authorizationToken: credential.token, effectActionId,
                encodedTarget: encodeExternalActionResolvedTargetV1(credential.binding.target), method: 'POST', path,
                body: transportBody, ...(effectActionId === childAction && child ? { reviewedChild: child } : {}),
                machineSignature: signExternalActionMachineRequestV1({ authorizationToken: credential.token, effectActionId,
                    target: credential.binding.target, installationId: credential.binding.installationId,
                    requestId: credential.binding.requestId, method: 'POST', path, body: transportBody,
                    ...(effectActionId === childAction && child ? { reviewedChild: child } : {}), privateKey: signingKey }) };
        };
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const signed = proof();
            const headers = {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: signed.authorizationToken,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: signed.effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: signed.encodedTarget,
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signed.machineSignature,
                [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
            };
            const tampered = await app.inject({ method: 'POST', url: signed.path, headers,
                payload: { ...ManagedControlAdmissionInputV1Schema.parse(signed.body), requestId: crypto.randomUUID() } });
            expect(tampered.statusCode).toBe(401);
            const { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: _reviewedChild, ...missingChild } = headers;
            expect((await app.inject({ method: 'POST', url: signed.path, headers: missingChild, payload: signed.body })).statusCode).toBe(401);
            if (controller.id !== f.machine.id) {
                const unrelated = await db.managedMachine.create({ data: { homeId: serverId, custodianAccountId: f.actor.id,
                    admittedActionRequestId: crypto.randomUUID(), admittedInput: {},
                    launch: { provider, schemaVersion: 1, name: 'Another allocation', choices: {} },
                    controllerMachineId: controller.id, controllerInstallationId: controller.installationId,
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true } });
                const unrelatedInput = { ...body, managedId: unrelated.id };
                const unrelatedChild = { ...reviewedChild, inputDigest: computeActionInputApprovalDigestV1(childAction, unrelatedInput) };
                const unrelatedProof = proof(authorization, unrelatedInput, unrelatedChild);
                const refused = await app.inject({ method: 'POST', url: signed.path, payload: unrelatedProof.body, headers: {
                    ...headers, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: unrelatedProof.machineSignature,
                    [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(unrelatedChild),
                } });
                expect(refused.statusCode, refused.body).toBe(403);
                expect((await db.managedMachine.findUniqueOrThrow({ where: { id: unrelated.id } })).intentRevision).toBe(unrelated.intentRevision);
            }
            const response = await app.inject({ method: 'POST', url: signed.path, headers, payload: signed.body });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().machine).toMatchObject({ id: allocation.id, retention: { kind: 'until-delete' },
                intentRevision: allocation.intentRevision + 1 });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: allocation.id } }))
                .toMatchObject({ retention: { kind: 'until-delete' }, intentRevision: allocation.intentRevision + 1 });
            expect((await app.inject({ method: 'POST', url: signed.path, headers, payload: signed.body })).json()).toMatchObject({ replayed: true });
        }, { authentication: 'real' });
        const admitted = await verifyExternalActionDomainExecutionRequest(proof());
        expect(admitted).toMatchObject({ binding: { actionId, accountId: f.actor.id, requestId: authorization.binding.requestId },
            principal: { accountId: f.actor.id }, effectActionId: childAction, reviewedChildAdmission: reviewedChild });
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization,
            { homeId: serverId, enrolledMachineId: f.machine.id }, reviewedChild, f.key.secretKey, 'machines.managed.list'))).not.toBeNull();
        // The creation-scope retention variant carries no retention; target-retention admission refuses it instead of throwing.
        const creationScopeBody = { homeId: serverId, managedId: allocation.id, expectedIntentRevision: allocation.intentRevision,
            creationScopeRetention: null };
        await expect(verifyExternalActionDomainExecutionRequest(proof(authorization, creationScopeBody,
            { ...reviewedChild, inputDigest: computeActionInputApprovalDigestV1(childAction, creationScopeBody) }))).resolves.toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization,
            { homeId: serverId }, reviewedChild, f.key.secretKey, 'machines.managed.list'))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, { ...body, wakeOnAcceptedMessage: false }))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, body,
            { ...reviewedChild, inputDigest: 'z'.repeat(43) }))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, body, null))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, body,
            { ...reviewedChild, role: 'unrelated-child' }))).toBeNull();
        // The declared retention family needs a named Machine, its own effect and an until-delete operand.
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, body,
            { ...reviewedChild, role: 'target-retention:' }))).toBeNull();
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, body,
            { ...reviewedChild, actionId: 'machines.managed.power.set' }))).toBeNull();
        const unusedRetention = { ...body, retention: { kind: 'unused' as const, afterMs: 1_000, effect: 'stop' as const } };
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, unusedRetention,
            { ...reviewedChild, inputDigest: computeActionInputApprovalDigestV1(childAction, unusedRetention) }))).toBeNull();
        const otherRoot = await mint('deployments.environments.update', update);
        expect(await verifyExternalActionDomainExecutionRequest(proof(otherRoot))).toBeNull();
        const otherPerson = await fixture();
        expect(await verifyExternalActionDomainExecutionRequest(proof(authorization, body, reviewedChild, otherPerson.key.secretKey))).toBeNull();
    });

    it('opens the exact preview parent Environment, runtime Link and prepared candidate with captured create authority', async () => {
        const f = await fixture();
        const parentContent = await f.artifact(f.actor.id);
        const parent = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
            createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: f.machine.id, ...parentContent } });
        const targetContent = await f.artifact(f.actor.id, 'deployment-target-link.v1');
        const target = await db.deploymentTargetLink.create({ data: { environmentId: parent.id,
            createdByAccountId: f.actor.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', ...targetContent,
            machines: { create: { machineId: f.machine.id, installationId: f.machine.installationId!, position: 0, state: 'active' } } } });
        await db.deploymentEnvironment.update({ where: { id: parent.id }, data: { runtimeTargetLinkId: target.id } });
        const candidate = await f.artifact(f.actor.id);
        const { copyFrom: _copy, name: _name, ...base } = f.input;
        const preview = { templateEnvironmentId: parent.id, expectedTemplateRevision: parent.revision,
            runtimeTargetLinkId: target.id, pullRequestId: 'preview-read-pr' };
        const input = { ...base, ...candidate, purpose: 'preview' as const, controllerMachineId: f.machine.id, preview };
        const admission = projectDeploymentPreparationAdmissionV1('deployments.environments.create', input);
        expect(admission, 'prepared preview create must retain its finite parent and candidate scope')
            .toMatchObject({ operation: 'create', preview, candidate });
        if (!admission || admission.operation !== 'create') throw new Error('Expected preview create admission');
        const binding = { ...f.binding, deploymentPreparationAdmission: admission };
        expect(await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, binding, admission))).toBe(true);
        const envelope = { v: 1 as const, requestId: binding.requestId, target: binding.target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...binding,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) }, { input });
        const foreignCandidate = await f.artifact(f.actor.id);
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const read = (path: string, credential = authorization, effectActionId = binding.actionId) => app.inject({ method: 'GET', url: path, headers: {
                ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: credential.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: credential.token,
                    effectActionId, target: binding.target, installationId: f.machine.installationId!,
                    requestId: binding.requestId, method: 'GET', path, body: undefined, privateKey: f.key.secretKey }),
            } });
            // O-DEPLOY ruling: the root also reads the preview parent named by its admitted input.
            const parentPath = `/v1/deployments/environments/${parent.id}?serverId=${serverId}`;
            const declaredParent = await read(parentPath, authorization, 'deployments.environments.get');
            expect(declaredParent.statusCode, declaredParent.body).toBe(200);
            const rootEffectParent = await read(parentPath, authorization, binding.actionId);
            expect(rootEffectParent.statusCode, rootEffectParent.body).toBe(200);
            // Signed Preview opens its selected template Link before allocating the child (e8c5c687c57).
            for (const ref of [parentContent, targetContent, candidate]) {
                const result = await read(`/v1/artifacts/${ref.contentArtifactId}`);
                expect(result.statusCode, result.body).toBe(200);
            }
            for (const id of [f.original.id, 'unknown-parent']) {
                expect((await read(`/v1/deployments/environments/${id}?serverId=${serverId}`, authorization, 'deployments.environments.get')).statusCode).toBe(401);
                expect((await read(`/v1/deployments/environments/${id}?serverId=${serverId}`, authorization, binding.actionId)).statusCode).toBe(401);
            }
            expect((await read(`/v1/artifacts/${foreignCandidate.contentArtifactId}`)).statusCode).toBe(401);
            // A preview deploy opens its parent through the existing native preparation
            // read purpose; this carrier change must not introduce another scope owner.
            const child = await db.deploymentEnvironment.create({ data: { projectSourceId: f.destination.source.id,
                createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
                controllerMachineId: f.machine.id, ...candidate, previewTemplateEnvironmentId: parent.id,
                previewRepositoryId: f.destination.source.id, previewPullRequestId: preview.pullRequestId,
                previewTargetLinkId: target.id } });
            const childTarget = await db.deploymentTargetLink.create({ data: { environmentId: child.id,
                createdByAccountId: f.actor.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', state: 'configured', ...targetContent,
                machines: { create: { machineId: f.machine.id, installationId: f.machine.installationId!, position: 0, state: 'active' } } } });
            await db.deploymentEnvironment.update({ where: { id: child.id }, data: { runtimeTargetLinkId: childTarget.id } });
            const nativeInput = { serverId, environmentId: child.id, expectedRevision: child.revision,
                targetLinkId: childTarget.id, expectedTargetLinkRevision: childTarget.revision, requestKey: crypto.randomUUID(), ...candidate };
            const nativeEnvelope = { ...envelope, input: nativeInput };
            const native = await auth.mintExternalActionExecutionAuthorization({ ...binding,
                actionId: 'deployments.deploy', deploymentPreparationAdmission: undefined,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(nativeEnvelope) }, { input: nativeInput });
            const parentMetadata = await read(`/v1/deployments/environments/${parent.id}?serverId=${serverId}`,
                native, 'deployments.environments.get');
            expect(parentMetadata.statusCode, parentMetadata.body).toBe(200);
            const parentArtifact = await read(`/v1/artifacts/${parentContent.contentArtifactId}`, native, 'deployments.deploy');
            expect(parentArtifact.statusCode, parentArtifact.body).toBe(200);
        }, { authentication: 'real' });
        const prepared = input;
        const permissionReads: string[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (['ProjectSource', 'TeamMembership', 'TeamGroupMember'].includes(request.model ?? '')) permissionReads.push(request.model!);
        } });
        try {
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.environments.get', {
                method: 'GET', path: `/v1/deployments/environments/${parent.id}?serverId=${serverId}`,
            }))).not.toBeNull();
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, binding.actionId, {
                method: 'POST', path: '/v1/deployments/environments', body: prepared,
            }))).not.toBeNull();
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, binding.actionId, {
                method: 'POST', path: '/v1/deployments/environments', body: { ...prepared, preview: { ...preview, pullRequestId: 'other-pr' } },
            }))).toBeNull();
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, binding.actionId, {
                method: 'POST', path: '/v1/deployments/environments', body: { ...prepared, ...foreignCandidate },
            }))).toBeNull();
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, binding.actionId, {
                method: 'POST', path: '/v1/deployments/environments', body: { ...prepared, contentBodyVersion: prepared.contentBodyVersion + 1 },
            }))).toBeNull();
            expect(permissionReads).toEqual([]);
        } finally { stop(); }
        const stale = { ...admission, preview: { ...preview, expectedTemplateRevision: parent.revision + 1 } };
        expect(await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, binding, stale))).toBe(false);
        const foreign = { ...admission, preview: { ...preview, templateEnvironmentId: f.original.id } };
        expect(await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, binding, foreign))).toBe(false);
    });

    it('admits source read and destination management with the exact source CAS only at issuance', async () => {
        const f = await fixture();
        const authorized = () => inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, f.binding, f.admission));
        expect(await authorized()).toBe(true);
        expect(await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, { ...f.binding, accountId: f.owner.id }, f.admission)))
            .toBe(false);
        await db.deploymentEnvironment.update({ where: { id: f.original.id }, data: { revision: { increment: 1 } } });
        expect(await authorized(), 'stale source cannot mint new copy authority').toBe(false);
        await db.deploymentEnvironment.update({ where: { id: f.original.id }, data: { revision: f.original.revision, deletedAt: new Date() } });
        expect(await authorized()).toBe(false);
        await db.deploymentEnvironment.update({ where: { id: f.original.id }, data: { deletedAt: null } });
        await db.projectSource.update({ where: { id: f.source.source.id }, data: { audience: [] } });
        expect(await authorized(), 'unreadable source cannot mint new copy authority').toBe(false);
    });

    it('binds a reviewed catalog Domain child to the allocated Environment and requester without permission rechecks', async () => {
        const f = await fixture();
        const { copyFrom: _copy, ...base } = f.input;
        const admission = projectDeploymentPreparationAdmissionV1('deployments.environments.create', { ...base,
            definition: { from: 'catalogApp', templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                ref: { kind: 'content', digest: `sha256:${'c'.repeat(64)}` } } } });
        if (!admission || admission.operation !== 'create') throw new Error('Expected catalog admission');
        // The reviewed children Home binds into this catalog Create root at mint.
        const reviewedChildPlan = selectDeploymentReviewedChildPlanV1({ actionId: f.binding.actionId, deploymentPreparationAdmission: admission });
        const binding = { ...f.binding, deploymentPreparationAdmission: admission,
            ...(reviewedChildPlan ? { deploymentReviewedChildPlan: [...reviewedChildPlan] } : {}) };
        expect(await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, binding, admission))).toBe(true);
        const content = await f.artifact(f.actor.id);
        const domain = (environmentId: string) => {
            const input = { serverId, environmentId, expectedRevision: 1, domainId: 'reviewed-domain', targetLinkId: 'runtime',
                expectedTargetLinkRevision: 1, requestKey: 'reviewed-domain', ...content };
            return { method: 'POST', path: `/v1/deployments/environments/${environmentId}/domains`,
            reviewedChild: { actionId: 'deployments.domains.add', role: 'template.domain:web',
                inputDigest: computeActionInputApprovalDigestV1('deployments.domains.add', input) },
            body: { serverId, environmentId, expectedRevision: 1, domainId: 'reviewed-domain', targetLinkId: 'runtime',
                expectedTargetLinkRevision: 1, requestKey: 'reviewed-domain', actionOperationId: 'domain-operation', requestId: binding.requestId,
                placements: [{ machineId: f.machine.id, installationId: f.machine.installationId, nativeServer: 'public',
                    dockerEngineId: 'engine', listener: 'public' }], ...content } };
        };
        expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.domains.add', domain(f.original.id)))).toBeNull();
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, projectSourceId: f.destination.source.id, requestKey: f.input.requestKey,
            controllerMachineId: f.machine.id, protection: f.input.protection, purpose: f.input.purpose,
            deployerMode: f.input.deployerMode, ...content }));
        if (!created.ok) throw new Error(created.error);
        let permissionReads = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (['ProjectSource', 'TeamMembership', 'TeamGroupMember'].includes(request.model ?? '')) permissionReads++;
        } });
        try {
            const purpose = () => inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.domains.add', domain(created.environmentId)));
            expect(await purpose()).toEqual({ rootActionId: binding.actionId, effectActionId: 'deployments.domains.add',
                child: { environmentId: created.environmentId } });
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, { ...binding, accountId: f.owner.id },
                'deployments.domains.add', domain(created.environmentId)))).toBeNull();
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.domains.add', domain(f.original.id)))).toBeNull();
            const reviewed = domain(created.environmentId);
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.domains.add', {
                ...reviewed, reviewedChild: { ...reviewed.reviewedChild, inputDigest: 'z'.repeat(43) },
            }))).toBeNull();
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.domains.add', {
                ...reviewed, body: { ...reviewed.body, contentBodyVersion: 2 },
            }))).toBeNull();
            expect(permissionReads).toBe(0);
        } finally { stop(); }
    });

    it.each(['deployments.templates.instantiate', 'deployments.publish.prepare'] as const)(
        'refuses a new Team project on an unshared Machine at %s mint with the share remedy, and admits it once shared', async actionId => {
        const f = await fixture();
        const team = await db.team.create({ data: { name: 'Team project placement' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: f.actor.id, role: 'owner' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const newProject = { name: 'Team project', requestKey: crypto.randomUUID(), owner: { kind: 'team' as const, teamId: team.id } };
        const templateRef = { sourceId: 'apps', itemId: 'web', version: '1',
            ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } };
        const instantiateInput = {
            mode: 'preview' as const, serverId, machineId: f.machine.id, newProject, templateRef,
            environment: { kind: 'create' as const, name: 'Team app', requestKey: crypto.randomUUID(),
                protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
                controllerMachineId: f.machine.id },
            target: { kind: 'new' as const, installationId: f.machine.installationId! },
            destination: { kind: 'stored' as const }, bindings: [],
        };
        const previewInput = { serverId, machineId: f.machine.id, installationId: f.machine.installationId!, newProject, templateRef };
        const input = actionId === 'deployments.templates.instantiate' ? instantiateInput : previewInput;
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input };
        const mintInput = { ...f.binding, actionId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input) };
        // The Team owner's personal Machine is not the Team's workload Machine until it is shared.
        await expect(auth.mintExternalActionExecutionAuthorization(mintInput, { input })).rejects.toMatchObject({
            code: 'credential_scope_denied',
            details: { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use', remedy: 'share_machine_with_source_owner' } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: f.actor.id,
            machineId: f.machine.id, principal: { kind: 'team', teamId: team.id }, level: 'view' })))
            .toMatchObject({ kind: 'saved' });
        await expect(auth.mintExternalActionExecutionAuthorization(mintInput, { input }))
            .resolves.toMatchObject({ binding: { actionId } });
        // A role-less member stays refused without learning the placement remedy.
        await expect(auth.mintExternalActionExecutionAuthorization({ ...mintInput, accountId: member.id },
            { input })).rejects.toMatchObject({ code: 'credential_scope_denied', details: undefined });
    });

    it.each(['deployments.templates.instantiate', 'deployments.publish.prepare'] as const)(
        'retains admitted Source Manage through the first %s Source read after membership withdrawal', async actionId => {
        const f = await fixture();
        const team = await db.team.create({ data: { name: 'Admitted preparation Source' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: f.actor.id, role: 'owner' } });
        await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: f.actor.id }), accessLevel: 'admin', machineId: f.machine.id } });
        const selected = await inTx(tx => createProjectSourceInTx(tx, f.actor.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Selected team Source', owner: { kind: 'team', teamId: team.id } }));
        if (!selected.ok) throw new Error(selected.error);
        const { audienceTeams: creationAudienceTeams, ...sourceCustody } = selected.source;
        expect(creationAudienceTeams).toContainEqual({ teamId: team.id, name: team.name });
        const templateRef = { sourceId: 'apps', itemId: 'web', version: '1',
            ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } };
        // Separate literals keep each branch exact (a literal ternary would add `?: undefined` keys, which are not JSON).
        const instantiateInput = {
            mode: 'apply' as const, serverId, machineId: f.machine.id, projectSourceId: selected.source.id, templateRef,
            environment: { kind: 'create' as const, name: 'Admitted app', requestKey: crypto.randomUUID(),
                protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
                controllerMachineId: f.machine.id },
            target: { kind: 'new' as const, installationId: f.machine.installationId! },
            destination: { kind: 'stored' as const }, bindings: [], deploy: { requestKey: crypto.randomUUID() },
        };
        const previewInput = { serverId, machineId: f.machine.id, installationId: f.machine.installationId!,
            projectSourceId: selected.source.id, sourceRevision: selected.source.revision, templateRef };
        const input = actionId === 'deployments.templates.instantiate' ? instantiateInput : previewInput;
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input };
        const mintInput = { ...f.binding, actionId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input) };
        const authorization = await auth.mintExternalActionExecutionAuthorization(mintInput, { input });
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: f.actor.id } });
        await expect(auth.mintExternalActionExecutionAuthorization(mintInput, { input }))
            .rejects.toMatchObject({ code: 'credential_scope_denied' });
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const pathFor = (sourceId: string, home = serverId) =>
                `/v1/projects/sources/${encodeURIComponent(sourceId)}?serverId=${encodeURIComponent(home)}`;
            const read = (sourceId = selected.source.id, home = serverId) => {
                const path = pathFor(sourceId, home);
                const effectActionId = 'projects.sources.read';
                return app.inject({ method: 'GET', url: path, headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId, target: f.binding.target, installationId: f.machine.installationId!,
                        requestId: f.binding.requestId, method: 'GET', path, body: undefined, privateKey: f.key.secretKey }),
                } });
            };
            const token = await auth.createToken(f.actor.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const ordinary = await app.inject({ method: 'GET', url: pathFor(selected.source.id),
                headers: { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders } });
            expect(ordinary.statusCode, ordinary.body).toBe(404);
            let permissionReads = 0;
            let sourceReads = 0;
            const stop = observeSqliteRequests({ before(request) {
                if (request.model === 'ProjectSource') sourceReads++;
                if (request.model === 'TeamMembership' || request.model === 'TeamGroupMember') permissionReads++;
            } });
            try {
                const response = await read();
                expect(response.statusCode, response.body).toBe(200);
                const result = response.json();
                expect(result).toMatchObject({ ok: true, source: sourceCustody, canManage: true });
                expect(result.source).not.toHaveProperty('audienceTeams');
                expect(permissionReads).toBe(0);
                expect(sourceReads).toBe(1);
                for (const [sourceId, home] of [[f.destination.source.id, serverId], [selected.source.id, 'another-home']]) {
                    permissionReads = 0;
                    sourceReads = 0;
                    const refused = await read(sourceId, home);
                    expect(refused.statusCode, refused.body).toBe(401);
                    expect(permissionReads).toBe(0);
                    expect(sourceReads).toBeLessThanOrEqual(1);
                }
            } finally { stop(); }
            if (actionId === 'deployments.publish.prepare') {
                await db.projectSource.update({ where: { id: selected.source.id }, data: { revision: { increment: 1 } } });
            } else {
                await db.projectSource.delete({ where: { id: selected.source.id } });
            }
            expect((await read()).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('reads newly created Catalog Source metadata from admitted allocation after ownership withdrawal', async () => {
        const f = await fixture();
        const { projectSourceId: _source, copyFrom: _copy, ...base } = f.input;
        const newProject = { name: 'New catalog project', requestKey: crypto.randomUUID(), owner: { kind: 'account' as const, accountId: f.actor.id } };
        const rootInput = { ...base, newProject, definition: { from: 'catalogApp' as const,
            templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } } };
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input: rootInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(f.binding.actionId, rootInput) }, { input: rootInput });
        const content = await f.artifact(f.actor.id);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, newProject, requestKey: rootInput.requestKey, controllerMachineId: f.machine.id,
            protection: rootInput.protection, purpose: rootInput.purpose, deployerMode: rootInput.deployerMode,
            ...content }));
        if (!created.ok) throw new Error(created.error);
        const source = await db.projectSource.update({ where: { id: created.projectSourceId }, data: {
            owner: { kind: 'account', accountId: f.owner.id }, audience: [], revision: { increment: 1 },
        } });
        expect(await inTx(tx => readProjectSourceInTx(tx, f.actor.id, { serverId, sourceId: created.projectSourceId })))
            .toMatchObject({ ok: false });
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const read = (sourceId = created.projectSourceId, server = serverId) => {
                const path = `/v1/projects/sources/${encodeURIComponent(sourceId)}?serverId=${encodeURIComponent(server)}`;
                const effectActionId = 'projects.sources.read';
                return app.inject({ method: 'GET', url: path, headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId, target: f.binding.target, installationId: f.machine.installationId!,
                        requestId: f.binding.requestId, method: 'GET', path, body: undefined, privateKey: f.key.secretKey }),
                } });
            };
            let permissionReads = 0;
            const stop = observeSqliteRequests({ before(request) {
                if (request.model === 'TeamMembership' || request.model === 'TeamGroupMember') permissionReads++;
            } });
            try {
                const response = await read();
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ ok: true, source: { id: source.id, revision: source.revision }, canManage: false });
                expect(permissionReads).toBe(0);
            } finally { stop(); }
            expect((await read(f.destination.source.id)).statusCode).toBe(401);
            expect((await read(created.projectSourceId, 'another-home')).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('reads a newly created Project Source for a catalog preparation with a new Project', async () => {
        const f = await fixture();
        const newProject = { name: 'New publish project', requestKey: crypto.randomUUID(),
            owner: { kind: 'account' as const, accountId: f.actor.id } };
        const input = { serverId, machineId: f.machine.id, installationId: f.machine.installationId!,
            newProject, templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } };
        const admission = projectDeploymentPreparationAdmissionV1('deployments.publish.prepare', input);
        if (!admission || admission.operation !== 'catalog') throw new Error('Expected catalog admission');
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            actionId: 'deployments.publish.prepare', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: admission }, { input });
        const content = await f.artifact(f.actor.id);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, newProject, requestKey: newProject.requestKey, controllerMachineId: f.machine.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...content }));
        if (!created.ok) throw new Error(created.error);
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const path = `/v1/projects/sources/${encodeURIComponent(created.projectSourceId)}?serverId=${encodeURIComponent(serverId)}`;
            const effectActionId = 'projects.sources.read';
            const response = await app.inject({ method: 'GET', url: path, headers: {
                ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId, target: f.binding.target,
                    installationId: f.machine.installationId!, requestId: f.binding.requestId,
                    method: 'GET', path, privateKey: f.key.secretKey }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            await db.projectSource.update({ where: { id: created.projectSourceId }, data: { owner: { kind: 'account', accountId: f.owner.id }, audience: [] } });
            expect((await app.inject({ method: 'GET', url: path,
                headers: { ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId, target: f.binding.target,
                        installationId: f.machine.installationId!, requestId: f.binding.requestId,
                        method: 'GET', path,
                        privateKey: f.key.secretKey }),
                } })).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('admits Template copyFrom only for a managed Environment in the same Source at its reviewed revision', async () => {
        const f = await fixture();
        const content = await f.artifact(f.actor.id);
        const linkContent = await f.artifact(f.actor.id, 'deployment-target-link.v1');
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, projectSourceId: f.destination.source.id, requestKey: crypto.randomUUID(),
            controllerMachineId: f.machine.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...content,
            firstTargetLink: { machines: [{ machineId: f.machine.id, installationId: f.machine.installationId! }],
                ...linkContent },
        }));
        if (!created.ok) throw new Error(created.error);
        const target = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: created.environmentId }, include: { runtimeTargetLink: true } });
        const targetLink = target.runtimeTargetLink;
        if (!targetLink) throw new Error('Expected the Template target runtime Link');
        const anotherSource = await inTx(tx => createProjectSourceInTx(tx, f.actor.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Another managed Source', audience: [],
        }));
        if (!anotherSource.ok) throw new Error(anotherSource.error);
        const addSourceEnvironment = async (projectSourceId: string) => db.deploymentEnvironment.create({ data: {
            projectSourceId, createdByAccountId: f.actor.id, protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'managers', controllerMachineId: f.machine.id, ...await f.artifact(f.actor.id),
        } });
        const sameSource = await addSourceEnvironment(f.destination.source.id);
        const differentSource = await addSourceEnvironment(anotherSource.source.id);
        const actionId = DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1;
        const mint = (selected: { id: string; revision: number }, expectedRevision = selected.revision) => {
            const input = DeploymentTemplateInstantiateInputV1Schema.parse({
                mode: 'apply', serverId, machineId: f.machine.id, projectSourceId: f.destination.source.id,
                templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                    ref: { kind: 'content', digest: `sha256:${'c'.repeat(64)}` } },
                environment: { kind: 'existing', environmentId: target.id, expectedRevision: target.revision },
                target: { kind: 'existing', targetLinkId: targetLink.id,
                    expectedRevision: targetLink.revision, installationId: f.machine.installationId },
                destination: { kind: 'copiedDefinition', source: { environmentId: selected.id, expectedRevision }, services: ['web'] },
                bindings: [],
            });
            const requestId = crypto.randomUUID();
            const envelope = { v: 1 as const, requestId, target: f.binding.target, input };
            return auth.mintExternalActionExecutionAuthorization({ ...f.binding, actionId, requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
            }, { input });
        };

        const authorization = await mint(sameSource);
        const outcome = (attempt: ReturnType<typeof mint>) => attempt.then(
            () => ({ status: 'admitted' }),
            (error: unknown) => ({ status: 'refused', code: error instanceof Error && 'code' in error ? error.code : undefined }),
        );
        for (const [label, selected] of [['view-only Source', f.original], ['different managed Source', differentSource]] as const) {
            expect.soft(await outcome(mint(selected)), label).toEqual({ status: 'refused', code: 'credential_scope_denied' });
        }
        expect.soft(await outcome(mint(sameSource, sameSource.revision + 1))).toEqual({ status: 'refused', code: 'source_changed' });

        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const path = `/v1/deployments/environments/${sameSource.id}?serverId=${serverId}`;
            const effectActionId = DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1;
            const response = await app.inject({ method: 'GET', url: path, headers: {
                ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId, target: f.binding.target, installationId: f.machine.installationId!,
                    requestId: authorization.binding.requestId, method: 'GET', path, privateKey: f.key.secretKey }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, environment: { id: sameSource.id, revision: sameSource.revision } });
        }, { authentication: 'real' });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            // Reattach compares the copied app with its own; no other app's content belongs to it.
            for (const [label, artifactId, status] of [['its app', target.contentArtifactId, 200], ['its target', targetLink.contentArtifactId, 200],
                ['the copied app', sameSource.contentArtifactId, 200], ['another app', differentSource.contentArtifactId, 401]] as const) {
                const path = `/v1/artifacts/${artifactId}`;
                const response = await app.inject({ method: 'GET', url: path, headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId: actionId, target: f.binding.target, installationId: f.machine.installationId!,
                        requestId: authorization.binding.requestId, method: 'GET', path, privateKey: f.key.secretKey }),
                } });
                expect.soft(response.statusCode, `${label}: ${response.body}`).toBe(status);
            }
        }, { authentication: 'real' });
    });

    it.each([false, true])('reads and publishes only the allocated template with a separate controller: %s', async separateController => {
        const f = await fixture();
        const controllerKey = separateController ? installationKeyPairFixture() : f.key;
        const controller = separateController ? await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: f.actor.id, metadata: f.machine.metadata,
            dataEncryptionKey: f.machine.dataEncryptionKey, installationId: crypto.randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(controllerKey.publicKey),
        } }) : f.machine;
        const newProject = { name: 'Template project', requestKey: crypto.randomUUID(),
            owner: { kind: 'account' as const, accountId: f.actor.id } };
        const rootInput = { mode: 'apply' as const, serverId, machineId: f.machine.id, newProject,
            templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } },
            environment: { kind: 'create' as const, name: 'Template app', requestKey: crypto.randomUUID(),
                protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
                controllerMachineId: controller.id },
            target: { kind: 'new' as const, installationId: f.machine.installationId! },
            destination: { kind: 'stored' as const }, bindings: [], deploy: { requestKey: crypto.randomUUID() } };
        const target = { kind: 'machine' as const, machineId: controller.id };
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target, input: rootInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            machineId: controller.id, target,
            actionId: 'deployments.templates.instantiate', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1('deployments.templates.instantiate', rootInput),
        }, { input: rootInput });
        const content = await f.artifact(f.actor.id);
        const runtimeMember = { machineId: f.machine.id, installationId: f.machine.installationId! };
        const createInput = { serverId, newProject, requestKey: rootInput.environment.requestKey,
            controllerMachineId: controller.id, buildMachineId: f.machine.id,
            protection: rootInput.environment.protection, purpose: rootInput.environment.purpose,
            deployerMode: rootInput.environment.deployerMode, ...content,
            firstTargetLink: { machines: [runtimeMember], ...content } };
        const createPurpose = (body: typeof createInput) => isDeploymentPreparationHttpPurposeInTx(db, authorization.binding,
            'deployments.environments.create', { method: 'POST', path: '/v1/deployments/environments', body, routeInput: body }, {});
        expect(await createPurpose(createInput)).toBe(true);
        expect(await createPurpose({ ...createInput, firstTargetLink: { ...createInput.firstTargetLink,
            machines: [{ ...runtimeMember, installationId: crypto.randomUUID() }] } })).toBe(false);
        if (separateController) expect(await createPurpose({ ...createInput, firstTargetLink: { ...createInput.firstTargetLink,
            machines: [{ machineId: controller.id, installationId: controller.installationId! }] } })).toBe(false);
        const create = async (requestKey: string) => {
            const content = await f.artifact(f.actor.id);
            return inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
                serverId, newProject, requestKey, controllerMachineId: controller.id,
                protection: rootInput.environment.protection, purpose: rootInput.environment.purpose,
                deployerMode: rootInput.environment.deployerMode, ...content,
            }));
        };
        await withAuthenticatedTestApp(app => { projectSourceRoutes(app); machinesRoutes(app); }, async app => {
            const readMachine = (id: string) => {
                const path = `/v1/machines/${id}`;
                return app.inject({ method: 'GET', url: path, headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'deployments.templates.instantiate',
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId: 'deployments.templates.instantiate', target, installationId: controller.installationId!,
                        requestId: f.binding.requestId, method: 'GET', path, privateKey: controllerKey.secretKey }),
                } });
            };
            if (separateController) {
                await db.machine.update({ where: { id: f.machine.id }, data: { accountId: f.owner.id } });
                const unadmitted = await readMachine(f.machine.id);
                expect(unadmitted.statusCode, unadmitted.body).toBe(404);
                expect(unadmitted.json()).toEqual({ error: 'Machine not found' });
                await db.machine.update({ where: { id: f.machine.id }, data: { accountId: f.actor.id } });
            }
            const runtime = await readMachine(f.machine.id);
            expect(runtime.statusCode, runtime.body).toBe(200);
            expect(runtime.json()).toMatchObject({ machine: { id: f.machine.id, installationId: f.machine.installationId } });
            // The executing controller is the admitted Environment's own controller operand.
            if (separateController) expect((await readMachine(controller.id)).statusCode).toBe(200);
            const read = (sourceId: string, home = serverId) => {
                const path = `/v1/projects/sources/${encodeURIComponent(sourceId)}?serverId=${encodeURIComponent(home)}`;
                const effectActionId = 'projects.sources.read';
                return app.inject({ method: 'GET', url: path, headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId, target, installationId: controller.installationId!,
                        requestId: f.binding.requestId, method: 'GET', path, privateKey: controllerKey.secretKey }),
                } });
            };
            expect((await read(f.destination.source.id)).statusCode).toBe(401);
            const otherAllocation = await create(crypto.randomUUID());
            if (!otherAllocation.ok) throw new Error(otherAllocation.error);
            expect((await read(otherAllocation.projectSourceId)).statusCode).toBe(401);
            const created = await create(rootInput.environment.requestKey);
            if (!created.ok) throw new Error(created.error);
            await withAuthenticatedTestApp(registerDeploymentRoutes, async preparation => {
                const effectActionId = 'deployments.bindings.set';
                const reviewedChild = { actionId: effectActionId, role: 'template.bindings',
                    inputDigest: computeActionInputApprovalDigestV1(effectActionId, { serverId,
                        environmentId: created.environmentId, expectedRevision: created.revision, set: [], remove: [] }) };
                const body = EnvironmentSecretClientBindingsInputV1Schema.parse({ kind: 'clientBindings', serverId,
                    environmentId: created.environmentId, expectedRevision: created.revision });
                const admit = (input: typeof body) => {
                    const path = `/v1/deployments/environments/${encodeURIComponent(input.environmentId)}/secret-launch-admission`;
                    return preparation.inject({ method: 'POST', url: path, payload: input, headers: {
                        ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId, target,
                            installationId: controller.installationId!, requestId: f.binding.requestId,
                            method: 'POST', path, body: input, reviewedChild, privateKey: controllerKey.secretKey }),
                    } });
                };
                expect((await admit({ ...body, serverId: 'another-home' })).statusCode).toBe(401);
                expect((await admit({ ...body, environmentId: otherAllocation.environmentId })).statusCode).toBe(401);
                const admitted = await admit(body);
                expect(admitted.statusCode, admitted.body).toBe(200);
                expect(admitted.json()).toMatchObject({ ok: true, bindingPreparation: { runtimeInstallations: [] } });
            }, { authentication: 'real' });
            const linkInput = { serverId, environmentId: created.environmentId, expectedRevision: 1,
                requestKey: f.binding.requestId, targetId: 'own-server', role: 'runtime', machines: [runtimeMember], ...content };
            const linkPurpose = (body: typeof linkInput) => isDeploymentPreparationHttpPurposeInTx(db, authorization.binding,
                'deployments.targets.link', { method: 'POST', path: `/v1/deployments/environments/${created.environmentId}/targets`, body, routeInput: body }, {});
            expect(await linkPurpose(linkInput)).toBe(true);
            expect(await linkPurpose({ ...linkInput, machines: [{ ...runtimeMember, installationId: crypto.randomUUID() }] })).toBe(false);
            if (separateController) expect(await linkPurpose({ ...linkInput,
                machines: [{ machineId: controller.id, installationId: controller.installationId! }] })).toBe(false);
            const response = await read(created.projectSourceId);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, source: { id: created.projectSourceId } });
            const source = response.json().source;
            const scope = createDeploymentCandidatePublicationV1({ ...authorization.binding,
                environmentId: created.environmentId, source: { id: source.id, revision: source.revision } });
            await withAuthenticatedTestApp(artifactsRoutes, async artifacts => {
                const publish = (id: string) => {
                    const path = '/v1/artifacts';
                    const body = ArtifactJsonCreateHttpInputV1Schema.parse({ id,
                        kind: 'v1:other:deployment-receipt.v1', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        header: encodePlainArtifactStoredContent({ kind: 'deployment-receipt.v1', title: 'Receipt' }),
                        body: encodePlainArtifactStoredContent({ body: '{}' }) });
                    return artifacts.inject({ method: 'POST', url: path, payload: body, headers: {
                        ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'deployments.deploy',
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId: 'deployments.deploy',
                            target, installationId: controller.installationId!,
                            requestId: f.binding.requestId, method: 'POST', path, body, privateKey: controllerKey.secretKey }),
                    } });
                };
                expect((await publish(crypto.randomUUID())).statusCode).toBe(401);
                const published = await publish(scope.contentArtifactId);
                expect(published.statusCode, published.body).toBe(200);
                expect(published.json()).toMatchObject({ id: scope.contentArtifactId });
                // The reviewed template.deploy child reopens its candidate under its own effect and review proof.
                const reviewedDeploy = { actionId: 'deployments.deploy', role: 'template.deploy',
                    inputDigest: computeActionInputApprovalDigestV1('deployments.deploy', { serverId, environmentId: created.environmentId,
                        expectedRevision: created.revision, targetLinkId: 'runtime', expectedTargetLinkRevision: 1,
                        requestKey: rootInput.deploy.requestKey, contentArtifactId: scope.contentArtifactId,
                        contentHeaderVersion: 1, contentBodyVersion: 1 }) };
                const reopen = (id: string) => {
                    const path = `/v1/artifacts/${id}`;
                    return artifacts.inject({ method: 'GET', url: path, headers: {
                        ...currentAccountStoredContentCompatibilityHeaders,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'deployments.deploy',
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedDeploy),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId: 'deployments.deploy', target,
                            installationId: controller.installationId!, requestId: f.binding.requestId, method: 'GET', path,
                            reviewedChild: reviewedDeploy, privateKey: controllerKey.secretKey }),
                    } });
                };
                const reopened = await reopen(scope.contentArtifactId);
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json()).toMatchObject({ id: scope.contentArtifactId });
                const foreign = await f.artifact(f.owner.id, 'deployment-receipt.v1');
                expect((await reopen(foreign.contentArtifactId)).statusCode).not.toBe(200);
                const replacement = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.actor.id,
                    metadata: f.machine.metadata, dataEncryptionKey: f.machine.dataEncryptionKey,
                    installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
                await db.deploymentEnvironment.update({ where: { id: created.environmentId },
                    data: { controllerMachineId: replacement.id } });
                const moved = await publish(scope.contentArtifactId);
                expect(moved.statusCode, moved.body).toBe(401);
                expect(moved.json()).toMatchObject({ error: 'invalid_token' });
            }, { authentication: 'real' });
            for (const sourceId of [f.destination.source.id, f.source.source.id]) {
                expect((await read(sourceId)).statusCode).toBe(401);
            }
            expect((await read(created.projectSourceId, 'another-home')).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('binds the reviewed catalog Deploy to its allocated Environment before the Domain child', async () => {
        const f = await fixture();
        const { copyFrom: _copy, ...base } = f.input;
        const rootInput = { ...base, definition: { from: 'catalogApp' as const,
            templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } } };
        const admission = projectDeploymentPreparationAdmissionV1('deployments.environments.create', rootInput);
        if (!admission || admission.operation !== 'create') throw new Error('Expected catalog admission');
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input: rootInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: admission }, { input: rootInput });
        const binding = authorization.binding;
        const environmentContent = await f.artifact(f.actor.id);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, projectSourceId: f.destination.source.id, requestKey: f.input.requestKey,
            controllerMachineId: f.machine.id, protection: f.input.protection, purpose: f.input.purpose,
            deployerMode: f.input.deployerMode, ...environmentContent }));
        if (!created.ok) throw new Error(created.error);
        const input = { serverId, environmentId: created.environmentId, expectedRevision: created.revision,
            targetLinkId: 'runtime', expectedTargetLinkRevision: 1, requestKey: binding.requestId,
            ...await f.artifact(f.actor.id, 'deployment-receipt.v1') };
        const reviewedChild = { actionId: 'deployments.deploy', role: 'template.deploy',
            inputDigest: computeActionInputApprovalDigestV1('deployments.deploy', input) };
        const proof = { method: 'POST', path: `/v1/deployments/environments/${created.environmentId}/deploy`,
            reviewedChild, body: { ...input, actionOperationId: 'deploy-operation' } };
        // Ownership withdrawal affects the next admission, not this finite root.
        await db.projectSource.update({ where: { id: f.destination.source.id }, data: {
            owner: { kind: 'account', accountId: f.owner.id }, audience: [],
        } });
        await db.artifact.update({ where: { id: environmentContent.contentArtifactId }, data: { accountId: f.owner.id } });
        expect(await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, binding, admission))).toBe(false);
        expect(await inTx(tx => resolveArtifactAccessInTx(tx, { actorAccountId: f.actor.id,
            artifactId: environmentContent.contentArtifactId }))).toBeNull();
        const verify = (request: Readonly<{ method: string; path: string; body: unknown; reviewedChild?: typeof reviewedChild }>) =>
            verifyExternalActionDomainExecutionRequest({ ...request,
            authorizationToken: authorization.token, effectActionId: reviewedChild.actionId,
            encodedTarget: encodeExternalActionResolvedTargetV1(binding.target),
            machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                effectActionId: reviewedChild.actionId, target: binding.target, installationId: binding.installationId,
                requestId: binding.requestId, ...request, privateKey: f.key.secretKey }),
        });
        expect(await verify(proof)).toMatchObject({ binding: { actionId: binding.actionId, requestId: binding.requestId },
            effectActionId: reviewedChild.actionId, reviewedChildAdmission: reviewedChild });
        let permissionReads = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (['ProjectSource', 'TeamMembership', 'TeamGroupMember'].includes(request.model ?? '')) permissionReads++;
        } });
        try {
            const purpose = (value = proof) => inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.deploy', value,
                undefined, request => isDeploymentNativeHttpPurpose({ binding, effectActionId: 'deployments.deploy' }, {
                    ...request, body: request.body, authorizationToken: authorization.token, effectActionId: reviewedChild.actionId,
                    encodedTarget: encodeExternalActionResolvedTargetV1(binding.target),
                    machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId: reviewedChild.actionId, target: binding.target, installationId: binding.installationId,
                        requestId: binding.requestId, ...request, privateKey: f.key.secretKey }),
                })));
            expect(await purpose({ ...proof, path: `${proof.path}ments` })).toBeNull();
            expect(await purpose()).toEqual({ rootActionId: binding.actionId, effectActionId: 'deployments.deploy',
                child: { environmentId: created.environmentId } });
            const workspaceKey = { kind: 'workspace-ref', serverId, id: 'workspace-1' } as const;
            expect(await purpose({ method: 'POST', path: '/v1/account/project-rows/read', reviewedChild,
                body: { key: workspaceKey } })).toEqual({ rootActionId: binding.actionId, effectActionId: 'deployments.deploy',
                child: { environmentId: created.environmentId } });
            expect(await purpose({ method: 'POST', path: '/v1/account/project-rows/read', reviewedChild,
                body: { key: { ...workspaceKey, serverId: 'other-home' } } })).toBeNull();
            expect(await purpose({ method: 'POST', path: '/v1/account/project-rows/read', reviewedChild,
                body: { key: workspaceKey, includeAuthoringSession: true } })).toBeNull();
            expect(await purpose({ method: 'POST', path: '/v1/account/project-rows/read', reviewedChild,
                body: { key: { kind: 'project-session-defaults', serverId, projectKey: 'private' } } })).toBeNull();
            for (const patch of [{ environmentId: f.original.id }, { requestKey: 'foreign' },
                { contentBodyVersion: 2 }, { expectedTargetLinkRevision: 2 }]) {
                expect(await purpose({ ...proof, body: { ...proof.body, ...patch } })).toBeNull();
            }
            expect(await purpose({ ...proof, reviewedChild: { ...reviewedChild, role: 'template.domain:web' } })).toBeNull();
            expect(permissionReads).toBe(0);
        } finally { stop(); }
        const scope = createDeploymentCandidatePublicationV1({ ...binding, environmentId: created.environmentId,
            source: { id: f.destination.source.id, revision: f.destination.source.revision } });
        let authorityReads = 0;
        const stopCandidate = observeSqliteRequests({ before: request => {
            if (['TeamMembership', 'TeamGroupMember'].includes(request.model ?? '')) authorityReads++;
        } });
        try {
            // Initial Create content cannot borrow the native Deploy candidate purpose.
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, binding.actionId, {
                method: 'GET', path: `/v1/artifacts/${scope.contentArtifactId}`,
            }))).toBeNull();
            expect(await verify({ method: 'GET', body: undefined, path: `/v1/artifacts/${scope.contentArtifactId}`, reviewedChild }))
                .toMatchObject({ reviewedChildAdmission: reviewedChild });
            expect(await verify({ method: 'GET', body: undefined, path: `/v1/artifacts/${environmentContent.contentArtifactId}`, reviewedChild }))
                .toMatchObject({ reviewedChildAdmission: reviewedChild });
            expect(await verify({ method: 'GET', body: undefined, path: '/v1/account/encryption/currentness', reviewedChild }))
                .toMatchObject({ reviewedChildAdmission: reviewedChild });
            expect(await verify({ method: 'GET', body: undefined, path: `/v1/artifacts/${f.original.contentArtifactId}`, reviewedChild })).toBeNull();
            expect(await verify({ method: 'GET', body: undefined, path: `/v1/artifacts/${scope.contentArtifactId}`,
                reviewedChild: { ...reviewedChild, role: 'template.domain:web' } })).toBeNull();
            expect(authorityReads).toBe(0);
        } finally { stopCandidate(); }
    });

    it('admits the signed create Domain child through the ordinary receiving route and captures its original root', async () => {
        const f = await fixture();
        const { xWingPublicKey } = await machineSecretGrantTestKeys(f.key.secretKey);
        await db.machine.update({ where: { id: f.machine.id }, data: { installationXWingPublicKey: new Uint8Array(xWingPublicKey) } });
        const { copyFrom: _copy, ...base } = f.input;
        const rootInput = { ...base, definition: { from: 'catalogApp' as const, templateRef: { sourceId: 'apps', itemId: 'web',
            version: '1', ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } } };
        const admission = projectDeploymentPreparationAdmissionV1('deployments.environments.create', rootInput);
        if (!admission) throw new Error('Expected catalog projection');
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input: rootInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: serverId,
            accountId: f.actor.id, authentication: { kind: 'account', tokenEpoch: f.actor.tokenEpoch }, actionId: f.binding.actionId,
            requestId: f.binding.requestId, target: f.binding.target, machineId: f.machine.id,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), deploymentPreparationAdmission: admission }, { input: rootInput });
        const environmentContent = await f.artifact(f.actor.id);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, { serverId,
            projectSourceId: f.destination.source.id, requestKey: rootInput.requestKey, controllerMachineId: f.machine.id,
            protection: rootInput.protection, purpose: rootInput.purpose, deployerMode: rootInput.deployerMode, ...environmentContent }));
        if (!created.ok) throw new Error(created.error);
        const target = await db.deploymentTargetLink.create({ data: { environmentId: created.environmentId,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            createdByAccountId: f.actor.id, ...await f.artifact(f.actor.id, 'deployment-target-link.v1'),
            machines: { create: { machineId: f.machine.id, installationId: f.machine.installationId!, position: 0, state: 'active' } } } });
        await db.deploymentEnvironment.update({ where: { id: created.environmentId }, data: { runtimeTargetLinkId: target.id } });
        const input = { serverId, environmentId: created.environmentId, expectedRevision: created.revision,
            domainId: crypto.randomUUID(), targetLinkId: target.id, expectedTargetLinkRevision: target.revision,
            requestKey: crypto.randomUUID(), ...await f.artifact(f.actor.id, 'deployment-domain.v1') };
        const reviewedChild = { actionId: 'deployments.domains.add', role: 'template.domain:web',
            inputDigest: computeActionInputApprovalDigestV1('deployments.domains.add', input) };
        const body = { ...input, requestId: f.binding.requestId, actionOperationId: crypto.randomUUID(),
            placements: [{ machineId: f.machine.id, installationId: f.machine.installationId!, nativeServer: 'public',
                dockerEngineId: 'domain-engine', listener: 'public' }] };
        const path = `/v1/deployments/environments/${input.environmentId}/domains`;
        const rpc = (job: ReturnType<typeof DeploymentChildRpcV1Schema.parse>, transport: 'plain' | 'sealed' | 'digest' = 'plain') => {
            const method = `${job.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`, requestId = crypto.randomUUID();
            const deploymentChildRouting = projectDeploymentChildRoutingV1(job);
            const params = transport === 'plain' ? job : 'opaque-encrypted-child-params';
            const execution = { v: 1 as const, authorization, effectActionId: reviewedChild.actionId, target: f.binding.target,
                installationId: f.machine.installationId!, reviewedChild, deploymentChildRouting,
                machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                    effectActionId: reviewedChild.actionId, target: f.binding.target, installationId: f.machine.installationId!,
                    method, requestId, params, reviewedChild, deploymentChildRouting, privateKey: f.key.secretKey }) };
            return verifyExternalActionMachineRpcExecution(execution, { method, requestId,
                ...(transport === 'digest' ? { paramsPresent: true, paramsDigest: computeExternalActionMachineRpcParamsDigestV1(params) }
                    : { params, originalActionEnvelope: envelope }) });
        };
        const discover = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'domainDiscover', actionId: reviewedChild.actionId, input,
            machineId: f.machine.id, installationId: f.machine.installationId });
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const send = (method: 'GET' | 'POST', readPath: string, readBody?: object) =>
                app.inject({ method, url: readPath, ...(readBody ? { payload: readBody } : {}), headers: {
                    ...currentAccountStoredContentCompatibilityHeaders,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: reviewedChild.actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                    [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                        effectActionId: reviewedChild.actionId, target: f.binding.target, installationId: f.machine.installationId!,
                        requestId: f.binding.requestId, method, path: readPath, body: readBody, reviewedChild, privateKey: f.key.secretKey }),
                } });
            const read = (artifactId: string) => send('GET', `/v1/artifacts/${artifactId}`);
            const readMany = (artifactIds: string[]) => send('POST', '/v1/artifacts/read', { artifactIds });
            const opened = await read(input.contentArtifactId);
            expect(opened.statusCode, opened.body).toBe(200);
            const jobContent = [input.contentArtifactId, environmentContent.contentArtifactId, target.contentArtifactId!];
            const selected = await readMany(jobContent);
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json().items).toEqual(jobContent.map(artifactId => expect.objectContaining({ artifactId, ok: true })));
            // The requester can open these, but they are not part of this job.
            for (const kind of ['deployment-environment.v1', 'note.v1']) {
                const unrelated = await f.artifact(f.actor.id, kind);
                expect((await read(unrelated.contentArtifactId)).statusCode, kind).toBe(401);
                expect((await readMany([unrelated.contentArtifactId])).statusCode, kind).toBe(401);
                expect((await readMany([...jobContent, unrelated.contentArtifactId])).statusCode, `${kind} among job content`).toBe(401);
            }
            if (discover.kind !== 'domainDiscover') throw new Error('Expected discover fixture');
            for (const transport of ['plain', 'sealed', 'digest'] as const) {
                expect(await rpc(discover, transport)).toMatchObject({ deploymentChildAdmission: { routing: { kind: 'domainDiscover' } } });
                expect(await rpc(DeploymentChildRpcV1Schema.parse({ ...discover, input: { ...discover.input, requestKey: crypto.randomUUID() } }),
                    transport), transport).toBeNull();
            }

            const foreignArtifact = await f.artifact(f.owner.id, 'deployment-domain.v1');
            expect((await read(foreignArtifact.contentArtifactId)).statusCode).toBe(401);
            const request = (payload = body) => app.inject({ method: 'POST', url: path, payload, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: reviewedChild.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: reviewedChild.actionId, target: f.binding.target, installationId: f.machine.installationId!,
                    requestId: f.binding.requestId, method: 'POST', path, body: payload, reviewedChild, privateKey: f.key.secretKey }),
            } });
            const result = await request();
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ ok: true, domain: { state: 'pending' } });
            const row = await db.deploymentDomain.findUniqueOrThrow({ where: { id: input.domainId } });
            expect(row.capturedPlacements).toEqual(expect.arrayContaining([expect.objectContaining({ execution: {
                actionId: 'deployments.domains.add', requestEnvelopeDigest: authorization.binding.requestEnvelopeDigest,
                controller: { machineId: f.machine.id, installationId: f.machine.installationId },
            } })]));
            const accepted = DeploymentDomainMutationResultV1Schema.parse(result.json());
            if (!accepted.ok || !accepted.domain.placements?.[0]) throw new Error('Expected accepted Domain capture');
            const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'domain', actionId: reviewedChild.actionId,
                machineId: f.machine.id, installationId: f.machine.installationId,
                input: { serverId, environmentId: input.environmentId, domainId: input.domainId },
                expectedDomainRevision: accepted.domain.revision, actionOperationId: body.actionOperationId,
                capture: accepted.domain.placements[0] });
            const authorityReads: string[] = [];
            const stopAuthorityReads = observeSqliteRequests({ before: event => {
                if (['RepeatKey', 'ProjectSource', 'TeamMembership', 'TeamGroupMember'].includes(event.model ?? '')) {
                    authorityReads.push(event.model!);
                }
            } });
            try {
                expect(await rpc(job)).toMatchObject({ deploymentChildAdmission: { routing: { kind: 'domain' } } });
            } finally { stopAuthorityReads(); }
            expect(authorityReads).toEqual([]);
            const transitionPath = `${path}/${input.domainId}/transitions`;
            const observations = accepted.domain.placements.map(capture => {
                const observation = { capture, state: 'active' as const, dnsHealth: {
                    status: 'up' as const, evidence: { v: 1 as const, items: [{
                        source: { kind: 'alert' as const, label: 'dns' }, author: { kind: 'process' as const },
                        text: JSON.stringify({ reason: 'dns_matched' }),
                    }] },
                } };
                return { ...observation, proof: signMachineInstallationProof({ privateKey: f.key.secretKey,
                    payload: deploymentDomainObservationProofPayloadV1({ expectedDomainRevision: accepted.domain.revision, observation }) }) };
            });
            const transitionBody = { serverId, environmentId: input.environmentId, domainId: input.domainId,
                expectedDomainRevision: accepted.domain.revision, observations };
            const transitioned = await app.inject({ method: 'POST', url: transitionPath, payload: transitionBody, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: reviewedChild.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(f.binding.target),
                [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: reviewedChild.actionId, target: f.binding.target, installationId: f.machine.installationId!,
                    requestId: f.binding.requestId, method: 'POST', path: transitionPath, body: transitionBody, reviewedChild, privateKey: f.key.secretKey }),
            } });
            expect(transitioned.statusCode, transitioned.body).toBe(200);
            expect(transitioned.json()).toMatchObject({ ok: true, domain: { state: 'active' } });
            expect((await request({ ...body, contentBodyVersion: 2 })).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('publishes only the reviewed Duplicate data Link in a %s Team', async mode => {
        const f = await fixture();
        const team = await db.team.create({ data: { name: 'Database copy owner' } });
        const owner = { kind: 'team' as const, teamId: team.id };
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: f.actor.id, role: 'owner' },
            { teamId: team.id, accountId: f.owner.id, role: 'member' },
        ] });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: f.actor.id, machineId: f.machine.id, principal: owner, level: 'admin',
        }))).toMatchObject({ kind: 'saved' });
        const source = await inTx(tx => createProjectSourceInTx(tx, f.actor.id, { serverId, owner,
            name: 'Team destination', requestKey: crypto.randomUUID() }));
        if (!source.ok) throw new Error(source.error);
        const input = { ...f.input, projectSourceId: source.source.id, controllerMachineId: f.machine.id };
        const content = await f.artifact(f.actor.id);
        await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin',
            createdByAccountId: f.actor.id }), artifactId: content.contentArtifactId } });
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, projectSourceId: source.source.id, requestKey: input.requestKey, controllerMachineId: f.machine.id,
            protection: input.protection, purpose: input.purpose, deployerMode: input.deployerMode, ...content, copyFrom: f.admission.copyFrom,
        }));
        if (!created.ok) throw new Error(created.error);
        const sourceLink = async (environmentId: string, role: 'runtime' | 'data') => db.deploymentTargetLink.create({ data: {
            environmentId, createdByAccountId: f.owner.id, role, state: 'configured', sourceKind: 'plugin',
            pluginId: 'fixture.database', contributionLocalId: 'postgres', targetKind: 'postgres',
            ...await f.artifact(f.owner.id, 'deployment-target-link.v1'),
        } });
        const data = await sourceLink(f.original.id, 'data');
        const runtime = await sourceLink(f.original.id, 'runtime');
        const foreign = await sourceLink(created.environmentId, 'data');
        const account = mode === 'e2ee' ? await createRotatedE2eeAccount({ existingAccountId: f.actor.id }) : undefined;
        if (account) {
            await createRotatedE2eeAccount({ existingAccountId: f.owner.id });
            // Placement admission uses the paired Machine's stored metadata in its current Account mode.
            const encryptionKey = nacl.randomBytes(32);
            await db.machine.update({ where: { id: f.machine.id }, data: {
                metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey, encryptionVariant: 'dataKey' })
                    .encodeStored({ host: 'Create carrier' }),
                dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                    dataKey: encryptionKey, recipientPublicKey: account.retiredContent.publicKey, randomBytes: nacl.randomBytes }),
            } });
        }
        const actionId = f.binding.actionId;
        const { target, requestId } = f.binding;
        const envelope = { v: 1 as const, requestId, target, input };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            authentication: { kind: 'account', tokenEpoch: account?.tokenEpoch ?? f.actor.tokenEpoch },
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input) }, { input });
        const effectActionId = DEPLOYMENT_TARGET_LINK_ACTION_ID_V1;
        const artifactIdFor = (id: string) => createDeploymentPreparationContentArtifactIdV1(authorization.binding, { templateDataTargetLinkId: id });
        const artifactId = artifactIdFor(data.id);
        const reviewedChild = (id: string): ReviewedActionChildHttpProofV1 => ({ actionId: effectActionId,
            role: deploymentCopyDataLinkChildRoleV1(id),
            inputDigest: computeActionInputApprovalDigestV1(effectActionId, { environmentId: created.environmentId }) });
        const sign = (request: Readonly<{ method: string; path: string; body?: unknown }>, id = data.id) => ({
            ...currentAccountStoredContentCompatibilityHeaders,
            ...createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId, target,
                installationId: f.machine.installationId!, privateKey: f.key.secretKey, ...request, reviewedChild: reviewedChild(id) }),
        });
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); registerAccountEncryptionRoutes(app); }, async app => {
            const path = '/v1/artifacts';
            const send = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, id = data.id) => app.inject({
                method, url, ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
                headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...sign({ method, path: url, body }, id) },
            });
            const url = await app.listen({ host: '127.0.0.1', port: 0 });
            const encryption = account ? { type: 'dataKey' as const, publicKey: account.retiredContent.publicKey,
                machineKey: account.retiredContent.secretKey, contentRoot: account.rotatedRoot } : null;
            const store = createAccountArtifactStore({ serverIdentityId: serverId,
                accountContent: { accountId: f.actor.id, encryption, accountE2eeCustody: undefined,
                    accountXWingPublicKey: account?.currentRecipient.publicKey },
                getAccountEncryptionMode: async () => mode });
            const result = await runWithServerHttpBaseUrl(url, () => createDeploymentArtifactForHost({
                artifacts: store, owner, projectSourceId: source.source.id, environmentId: created.environmentId,
                publication: 'create', assertCurrent: async () => {},
                content: { artifactId, header: { kind: 'deployment-target-link.v1', title: 'Reviewed database' },
                    body: '{}', authorizationHeaders: async request => sign(request) },
            }));
            expect(result.artifactId).toBe(artifactId);
            expect(await db.artifactGrant.count({ where: { artifactId, teamId: team.id, accessLevel: 'admin' } })).toBe(1);
            expect(await db.artifactKeyEnvelope.count({ where: { artifactId, recipientAccountId: f.owner.id } }))
                .toBe(mode === 'e2ee' ? 1 : 0);
            const stored = await db.artifact.findUniqueOrThrow({ where: { id: artifactId } });
            const published = { id: artifactId, kind: stored.kind, header: privacyKit.encodeBase64(stored.header),
                body: privacyKit.encodeBase64(stored.body!), dataEncryptionKey: privacyKit.encodeBase64(stored.dataEncryptionKey!) };
            const artifactPath = `${path}/${artifactId}`;
            expect((await send('GET', artifactPath)).statusCode).toBe(200);
            for (const body of [
                { ...published, id: crypto.randomUUID() }, { ...published, kind: 'v1:other:deployment-environment.v1' },
                { ...published, approvalState: 'open' }, { ...published, approvalSessionId: crypto.randomUUID() },
            ]) expect((await send('POST', path, body)).statusCode).toBe(401);
            for (const link of [runtime, foreign]) {
                expect((await send('POST', path, { ...published, id: artifactIdFor(link.id) }, link.id)).statusCode).toBe(401);
            }
            const otherPath = `${path}/${foreign.contentArtifactId}`;
            expect((await send('GET', otherPath)).statusCode).toBe(401);
            expect((await send('GET', `${otherPath}/access/recipients`)).statusCode).toBe(401);
            expect((await send('PUT', `${artifactPath}/access/grants`, { artifactId, accessLevel: 'admin',
                principal: { kind: 'account', accountId: f.owner.id } })).statusCode).toBe(401);
            const linksPath = `/v1/deployments/environments/${created.environmentId}/targets`;
            const link = { serverId, environmentId: created.environmentId, expectedRevision: created.revision,
                requestKey: crypto.randomUUID(), role: 'data', targetId: 'postgres', targetKind: 'postgres', machines: [],
                source: { kind: 'plugin', contribution: { pluginId: 'fixture.database', localId: 'postgres' } },
                contentArtifactId: artifactId, contentHeaderVersion: result.revision.headerVersion,
                contentBodyVersion: result.revision.bodyVersion };
            expect((await send('POST', `/v1/deployments/environments/${f.original.id}/targets`,
                { ...link, environmentId: f.original.id })).statusCode).toBe(401);
            expect((await send('POST', linksPath, { ...link, contentArtifactId: foreign.contentArtifactId })).statusCode).toBe(401);
            const linked = await send('POST', linksPath, link);
            expect(linked.statusCode, linked.body).toBe(200);
            expect(linked.json()).toMatchObject({ ok: true, environmentId: created.environmentId });
        }, { authentication: 'real' });
    });

    it('spends admitted copy purposes on the exact source and acknowledged new Environment without Source permission reads', async () => {
        const f = await fixture();
        expect(await inTx(tx => isDeploymentPreparationAuthorizedInTx(tx, f.binding, f.admission))).toBe(true);
        const content = await f.artifact(f.actor.id);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, projectSourceId: f.destination.source.id, requestKey: f.input.requestKey,
            controllerMachineId: f.machine.id, protection: f.input.protection, purpose: f.input.purpose,
            deployerMode: f.input.deployerMode, ...content, copyFrom: f.admission.copyFrom }));
        if (!created.ok) throw new Error(created.error);
        const otherContent = await f.artifact(f.actor.id);
        const other = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, projectSourceId: f.destination.source.id, requestKey: crypto.randomUUID(), controllerMachineId: f.machine.id,
            protection: f.input.protection, purpose: f.input.purpose, deployerMode: f.input.deployerMode, ...otherContent }));
        if (!other.ok) throw new Error(other.error);
        await db.projectSource.update({ where: { id: f.source.source.id }, data: { audience: [] } });
        const proof = (environmentId: string) => ({ method: 'POST', path: `/v1/deployments/environments/${environmentId}/bindings`,
            body: { serverId, environmentId, expectedRevision: 1, ...content, referencedSavedSecretRevisions: [], grants: [] } });
        let permissionReads = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (['TeamMembership', 'TeamGroupMember'].includes(request.model ?? '')) permissionReads++;
            if (request.model === 'ProjectSource') permissionReads++;
        } });
        const purpose = (effect: string, value: Parameters<typeof isDeploymentPreparationHttpPurposeInTx>[3]) =>
            inTx(tx => isDeploymentPreparationHttpPurposeInTx(tx, f.binding, effect, value, {}));
        try {
            expect(await purpose('deployments.bindings.set', proof(created.environmentId))).toBe(true);
            expect(await inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, f.binding, 'deployments.bindings.set', proof(created.environmentId))))
                .toEqual({ rootActionId: f.binding.actionId, effectActionId: 'deployments.bindings.set', child: { environmentId: created.environmentId } });
            expect(await purpose('deployments.bindings.set', proof(other.environmentId))).toBe(false);
            expect(await purpose('deployments.bindings.set', proof(f.original.id))).toBe(false);
            expect(await purpose('deployments.environments.get', { method: 'GET',
                path: `/v1/deployments/environments/${f.original.id}?serverId=${serverId}` })).toBe(true);
            expect(await purpose('deployments.environments.get', { method: 'GET',
                path: `/v1/deployments/environments/${created.environmentId}?serverId=${serverId}` })).toBe(true);
            expect(await purpose(f.binding.actionId, { method: 'GET', path: `/v1/artifacts/${f.original.contentArtifactId}` })).toBe(true);
            expect(await purpose(f.binding.actionId, { method: 'GET', path: `/v1/artifacts/${content.contentArtifactId}` })).toBe(true);
            expect(await purpose('deployments.bindings.set', { method: 'GET', path: `/v1/artifacts/${otherContent.contentArtifactId}` })).toBe(false);
            expect(await purpose('deployments.bindings.set', { method: 'GET', path: `/v1/artifacts/${f.original.contentArtifactId}` })).toBe(false);
            expect(await purpose(f.binding.actionId, { method: 'GET', path: '/v1/account/encryption' })).toBe(true);
            expect(permissionReads, 'signed admitted work must not re-evaluate Source/Team permission per call').toBe(0);
        } finally { stop(); }
    });
    it('accepts reviewed deploy children when storage admission attaches an available approvalProfileId', async () => {
        const f = await fixture();
        const { xWingPublicKey } = await machineSecretGrantTestKeys(f.key.secretKey);
        await db.machine.update({ where: { id: f.machine.id }, data: { installationXWingPublicKey: new Uint8Array(xWingPublicKey) } });
        const { copyFrom: _copy, ...base } = f.input;
        const rootInput = { ...base, definition: { from: 'catalogApp' as const,
            templateRef: { sourceId: 'apps', itemId: 'web', version: '1',
                ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } } } };
        const admission = projectDeploymentPreparationAdmissionV1('deployments.environments.create', rootInput);
        if (!admission || admission.operation !== 'create') throw new Error('Expected catalog admission');
        const envelope = { v: 1 as const, requestId: f.binding.requestId, target: f.binding.target, input: rootInput };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ ...f.binding,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            deploymentPreparationAdmission: admission }, { input: rootInput });
        const binding = authorization.binding;
        const envArtifact = await f.artifact(f.actor.id);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.actor.id, {
            serverId, projectSourceId: f.destination.source.id, requestKey: f.input.requestKey,
            controllerMachineId: f.machine.id, protection: f.input.protection, purpose: f.input.purpose,
            deployerMode: f.input.deployerMode, ...envArtifact }));
        if (!created.ok) throw new Error(created.error);
        const receiptArtifact = await f.artifact(f.actor.id, 'deployment-receipt.v1');
        const publicDeployInput = { serverId, environmentId: created.environmentId, expectedRevision: created.revision,
            targetLinkId: 'runtime', expectedTargetLinkRevision: 1, requestKey: binding.requestId,
            ...receiptArtifact };
        const reviewedChild = { actionId: 'deployments.deploy' as const, role: 'template.deploy',
            inputDigest: computeActionInputApprovalDigestV1('deployments.deploy', publicDeployInput) };
        const proof = {
            method: 'POST',
            path: `/v1/deployments/environments/${created.environmentId}/deploy`,
            body: { ...publicDeployInput, actionOperationId: crypto.randomUUID(), approvalProfileId: 'profile-a' },
            reviewedChild,
        };
        const readPurpose = (candidate = proof) => inTx(tx => readDeploymentCreateHttpPurposeInTx(tx, binding, 'deployments.deploy',
            candidate, undefined, request => isDeploymentNativeHttpPurpose({ binding, effectActionId: 'deployments.deploy' }, {
                ...request, body: request.body, authorizationToken: authorization.token, effectActionId: reviewedChild.actionId,
                encodedTarget: encodeExternalActionResolvedTargetV1(binding.target),
                machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: reviewedChild.actionId, target: binding.target, installationId: binding.installationId,
                    requestId: binding.requestId, ...request, privateKey: f.key.secretKey }),
            })));
        expect(await readPurpose()).toEqual({
            rootActionId: f.binding.actionId,
            effectActionId: 'deployments.deploy',
            child: { environmentId: created.environmentId },
        });
        expect(await readPurpose({ ...proof, body: { ...proof.body, expectedTargetLinkRevision: 2 } })).toBeNull();
    });
});
