import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createWorkflowAccountRunActionOwner, prepareWorkflowReplaySourceV1 } from "@happier-dev/protocol/actions/executor/workflowRunActions";
import type { ActionExecutorContext } from "@happier-dev/protocol/actions";
import { projectTriageEntryAutomationSubjectV1 } from "@happier-dev/protocol/automations/automationSubjectV1";
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from "@happier-dev/protocol/tasks/entryRefV1";
import { createWorkflowActionExecutor } from "@happier-dev/protocol/actions/executor/workflowAccountActions";
import { createWorkflowDefinitionActions } from "@happier-dev/protocol/actions/executor/workflowDefinitions";
import { readCompleteActionSpecV1 } from "@happier-dev/protocol/actions/actionCatalog";
import { createActionExecutor } from "@happier-dev/protocol/actions/actionExecutor";
import { StrictJsonValueSchema } from "@happier-dev/protocol/json/strictJsonValue";
import { WorkflowDefinitionArtifactBodyV1Schema, WorkflowDefinitionArtifactHeaderV1Schema } from "@happier-dev/protocol/workflows/workflowDefinitionV1";
import { WorkflowActionOutputSchemasV1, type WorkflowRunStartRequestV1 } from "@happier-dev/protocol/workflows/actionsV1";
import { validateWorkflowDefinition } from "@happier-dev/protocol/workflows/workflowValidationV1";
import { AccountEncryptionMigrateAutomationsInventoryResponseSchema, AccountEncryptionMigrateWorkflowRunDirectiveSchema } from "@happier-dev/protocol/account/encryptionMigrate";
import { convertWorkflowRunAccountEncryptionV1 } from "@happier-dev/protocol/workflows/workflowRunAccountEncryptionV1";
import { readAutomationAccountEncryptionMigrationInventoryInTx } from "@/app/automations/automationCrudService";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from "@happier-dev/protocol/plugins/installations/manifests";

import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from "@/testkit/pluginInstallationPublisherTestkit";
import { deriveAutomationAccountCurrentnessWitness } from "@/app/automations/automationAccountCurrentness";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { registerExternalActionRoutes } from "@/app/api/routes/actions/registerExternalActionRoutes";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { claimAutomationRun } from "@/app/automations/automationClaimService";
import { SESSION_LIST_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { matchesInstalledRestrictedSpawnScope, readRestrictedMachineCredentialScope } from '../../../../cli/src/auth/restrictedMachineCredentialScope';
import { createAutomationClaimClient } from '../../../../cli/src/daemon/automation/automationClaimClient';
import { createProductionWorkflowRunCoordinator } from '../../../../cli/src/daemon/workflows/production';
import { runInstalledRestrictedWorkflowFirstStart, type PressedRestrictedWorkflowStart } from '../../../../cli/src/daemon/workflows/runInstalledRestrictedWorkflowFirstStart';
import type { WorkflowClaimForCoordination } from '../../../../cli/src/daemon/workflows/worker';
import { prepareHeldWorkflowSessionStart } from '../../../../cli/src/daemon/workflows/heldWorkflowSessionStart';
import { bindPressedRestrictedStartToCredentials, openClaimedRestrictedWorkflowBirth } from '../../../../cli/src/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectArmedWorkflowLaunchFactsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadInstallationRecipientV1, verifyRestrictedSpawnSessionRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '../../../../cli/src/daemon/identity/store';
import { updateMachineRegistration } from '../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { birthPressedWorkflowStepSession, registerPressedWorkflowStepSessionPlacementRoutes } from './pressedWorkflowStepSessionPlacement.composed.testkit';
import { createCliWorkflowTriggerActions } from '../../../../cli/src/session/actions/workflowTriggers';
import { buildWorkflowActionContext } from "../../../../cli/src/daemon/workflows/workflowActionContext";
import { resolveExternalActionServerRequestHeaders } from "../../../../cli/src/api/externalActionExecutionAuthorization";
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from "@happier-dev/protocol/machines/machineReadBatchV1";
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from "../../../../cli/src/api/clientCompatibility/cliClientCompatibility";
import { verifyCurrentExternalActionPrincipal } from "@/app/auth/externalActionExecutionAuthorization";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1, type ExternalActionRequestEnvelopeV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, bindExternalActionExecutionAuthorizationHttpPathV1 } from "@happier-dev/protocol/actions/externalActionApi";
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { projectRequesterAccountActionAuthorization } from "../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection";
import { installAxiosFastifyAdapter } from "../../../../cli/src/testkit/http/axiosAdapter";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AvailableAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { decryptWithDataKey, encryptWithDataKey } from '../../../../cli/src/api/encryption';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { computeActionInputApprovalDigestV1 } from "@happier-dev/protocol/actions/decisionAuthority";
import { AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER, AutomationV3WorkerClaimResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { AUTOMATION_WORKER_CLAIM_HTTP_PATH } from "@/app/api/routes/automations/automationWorkerPublisher";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";
import { inTx } from "@/storage/inTx";
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import { registerSessionSecretGrantRoutes } from '@/app/api/routes/session/registerSessionSecretGrantRoutes';
import { readGuestWorkflowDirectModelsV1, readWorkflowLentBrokeredModelsV1, type WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { createTeamCredentialDirectMaterialOtherV1, createTeamCredentialDirectMaterialStoredV1, materializeTeamCredentialDirectMaterialV1,
    computeTeamCredentialSourceMemberKeyV1, teamCredentialDirectMaterialPathV1, TeamCredentialDirectMaterialMineResponseV1Schema,
    TeamCredentialDirectMaterialPayloadV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { upsertTeamCredentialRecipientMaterialInTx } from '@/app/teams/credentials/recipientMaterial';
import { setTeamCredentialAudienceInTx } from '@/app/teams/credentials/resourceAudience';
import { removeTeamMemberForActor } from '@/app/teams/memberships/memberAdministration';
import { readWorkflowReplaySignInChoicesV1, readWorkflowRunSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { createWorkflowRunStorageClient } from '../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import { readRestrictedSessionHttpAuthority } from '../../../../cli/src/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { createScopedSessionTeamModelReads } from '../../../../cli/src/daemon/spawn/scopedSessionHomeCalls';
import { openPressedStepTeamModelReads } from '../../../../cli/src/daemon/workflows/heldWorkflowAction';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { DaemonExecutionRunBrokerAuthorityRequestV1Schema } from '@happier-dev/protocol/daemon/executionRuns';
import { TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { openTeamCredentialProviderBroker } from '../../../../cli/src/api/client/providerBrokerApi';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ProviderBrokerOpenRequestV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { projectAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountEncryptionCurrentness';
import { resolveMachinePool } from '@/app/machines/pools/machinePoolService';
import { commitMachineRecipientKeyEnvelopesInTx, readActiveMachineAdmissionInTx, resolveMachineAccessInTx, readMachineRecipientCensusInTx, removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { sealResourceRecipientKeyEnvelopesV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { peerMediationGrantSigningEnv } from '@/testkit/env';

async function shareEncryptedMachine({ machineId, machineDataKey, homeId, custodianAccountId, requesterAccountId }: {
    machineId: string; machineDataKey: Uint8Array; homeId: string; custodianAccountId: string; requesterAccountId: string;
}) {
    const census = await inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: custodianAccountId, machineId }));
    if ('kind' in census || !census.machineOwnerEnvelopeFingerprint || !census.callerDataEncryptionKey) {
        throw new Error('Expected the custodian’s Machine recipient census');
    }
    const { machineOwnerEnvelopeFingerprint, callerDataEncryptionKey } = census;
    const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({ purpose: 'machine', dataKey: machineDataKey, homeId,
        randomBytes: tweetnacl.randomBytes, actor: { accountId: custodianAccountId }, admits: () => true,
        recipients: census.recipients.filter(recipient => recipient.recipientAccountId === requesterAccountId),
    });
    expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, { actorAccountId: custodianAccountId, machineId,
        expectedMachineOwnerEnvelopeFingerprint: machineOwnerEnvelopeFingerprint, expectedCallerDataEncryptionKey: callerDataEncryptionKey,
        expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
        recipientKeyEnvelopes,
    }))).toMatchObject({ appliedRecipientAccountIds: [requesterAccountId] });
}

describe("composed saved Workflow start admission", () => {
    let harness: LightSqliteHarness;
    let statementAttempts = 0;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-workflow-start-", initAuth: true, initEncrypt: true,
            onSqliteStatementAttempt: () => { statementAttempts += 1; },
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                ...peerMediationGrantSigningEnv(),
            } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("admits a pressed plain Workflow to its Restricted installation", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({ accountId: account.id, machineId, installationId, keyPair });
        await db.machine.update({ where: { id: machineId }, data: {
            active: true, lastActiveAt: new Date(), accessClass: "restricted",
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            metadata: encodePlainMachineStoredContent({ host: "workflow-test", platform: "linux", happyCliVersion: "0.3.0" }),
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerExternalActionRoutes(app);
        try {
            const actionId = "workflow.run.start";
            const input = { runId: randomUUID(), source: { kind: "inline", definition: {
                version: 1, defaults: {}, inputs: [],
                blocks: [{ kind: "step", id: "reply", document: { text: "Reply.", references: [], attachments: [] }, result: { kind: "text" } }],
            } } };
            const response = await app.inject({ method: "POST", url: "/v1/actions/workflow.run.start/execution-authorization",
                headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId,
                    envelope: { v: 1, requestId: randomUUID(), target: { kind: "machine", machineId }, input },
                    workflowRequesterConfirmation: {
                        runId: input.runId, inputDigest: computeActionInputApprovalDigestV1(actionId, input),
                        stepActionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1],
                        requesterDisclosure: { custodianAccountId: account.id, effectiveAccessClass: "restricted" },
                    },
                } });
            expect(response.statusCode, response.payload).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
            expect(authorization.binding).toMatchObject({
                accountId: account.id, machineId, installationId, accountEncryptionMode: "plain",
                restrictedTarget: true, restrictedWorkflowStart: true, workflowRequesterConfirmation: { runId: input.runId },
            });
            expect(authorization.requesterAccountContext).toBeUndefined();
        } finally { await app.close(); }
    });

    it('requires the custodian-signed installation before issuing a foreign encrypted pressed Workflow authorization', async () => {
        const requesterSecret = tweetnacl.randomBytes(32);
        const custodianSecret = tweetnacl.randomBytes(32);
        const requesterContent = tweetnacl.box.keyPair();
        const custodianContent = tweetnacl.box.keyPair();
        const requester = await db.account.create({ data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(requesterContent.publicKey, tweetnacl.sign.keyPair.fromSeed(requesterSecret)) } });
        const custodian = await db.account.create({ data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(custodianContent.publicKey, tweetnacl.sign.keyPair.fromSeed(custodianSecret)) } });
        await enrollE2eeFixtureAccount(requester.id, requesterSecret);
        const enrollment = await enrollE2eeFixtureAccount(custodian.id, custodianSecret);
        const homeId = await getOrCreateServerIdentityId();
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = installationKeyPairFixture();
        const xWing = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
        const machineDataKey = tweetnacl.randomBytes(32);
        await createTrustedMachineInstallation({ accountId: custodian.id, machineId, installationId, keyPair });
        await db.machine.update({ where: { id: machineId }, data: {
            active: true, lastActiveAt: new Date(), accessClass: 'restricted',
            installationXWingPublicKey: Buffer.from(xWing.publicKey), operationProtocolCapabilitiesRevision: 1,
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineDataKey,
                recipientPublicKey: custodianContent.publicKey, randomBytes: tweetnacl.randomBytes })),
            metadata: privacyKit.encodeBase64(encryptWithDataKey({ host: 'restricted-workflow', platform: 'linux', happyCliVersion: '0.3.0' }, machineDataKey)),
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] } },
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId,
            principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        await shareEncryptedMachine({ machineId, machineDataKey, homeId, custodianAccountId: custodian.id, requesterAccountId: requester.id });
        const token = await auth.createToken(requester.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerExternalActionRoutes(app);
        const actionId = 'workflow.run.start';
        const runId = randomUUID();
        const input = { runId, source: { kind: 'inline', definition: {
            version: 1, defaults: {}, inputs: [],
            blocks: [{ kind: 'step', id: 'reply', document: { text: 'Reply.', references: [], attachments: [] }, result: { kind: 'text' } }],
        } } };
        const mint = () => app.inject({ method: 'POST', url: '/v1/actions/workflow.run.start/execution-authorization',
            headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId,
                envelope: sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: { serverIdentityId: homeId,
                        accountId: requester.id, authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
                        actionId, requestId: randomUUID(), target: { kind: 'machine', machineId } }, input,
                    material: { type: 'dataKey', machineKey: requesterContent.secretKey, contentRoot: deriveAccountContentRootV2(requesterSecret) },
                    randomBytes: tweetnacl.randomBytes }),
                workflowRequesterConfirmation: { runId, inputDigest: computeActionInputApprovalDigestV1(actionId, input),
                    stepActionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1],
                    requesterDisclosure: { custodianAccountId: custodian.id, effectiveAccessClass: 'restricted' } },
            } });
        try {
            const unsigned = await mint();
            expect(unsigned.json(), unsigned.payload).toMatchObject({ code: 'requester_account_material_unavailable' });
            const payload = { v: 1 as const, homeId, accountId: custodian.id, machineId, installationId,
                installationMlDsa65Pk: Buffer.from(keyPair.publicKey).toString('base64url'),
                installationXWingPk: Buffer.from(xWing.publicKey).toString('base64url') };
            const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: custodianSecret,
                randomBytes: tweetnacl.randomBytes, accountMlDsa65Pk: enrollment.binding.mlDsa65Pk, payload });
            if (!installationBinding) throw new Error('Expected the custodian-signed installation');
            await db.machine.update({ where: { id: machineId }, data: { installationBinding } });
            const signed = await mint();
            expect(signed.statusCode, signed.payload).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(signed.json())).toMatchObject({
                binding: { accountId: requester.id, custodianAccountId: custodian.id, installationId,
                    accountEncryptionMode: 'e2ee', restrictedWorkflowStart: true, workflowRequesterConfirmation: { runId } },
                installationRecipient: { installationId, installationBinding, custodianRecipient: {
                    signedXWingRecipient: { binding: { accountId: custodian.id } },
                } },
            });
        } finally { await app.close(); }
    });

    it.each([
        { mode: 'plain', miswired: false, omitCleanup: false },
        { mode: 'plain', miswired: true, omitCleanup: false },
        { mode: 'e2ee', miswired: false, omitCleanup: false },
        { mode: 'e2ee', miswired: false, omitCleanup: false, otherTaskRequester: true },
        { mode: 'plain', miswired: false, omitCleanup: true },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamChange: 'key' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamChange: 'limit', teamWithdrawal: 'model' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamChange: 'limit', teamWithdrawal: 'grant' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamChange: 'limit', teamWithdrawal: 'member' },
        { mode: 'e2ee', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamChange: 'limit', teamWithdrawal: 'grant' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamDelivery: 'direct' },
        { mode: 'e2ee', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamDelivery: 'direct' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamDelivery: 'direct', teamWithdrawal: 'model' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamDelivery: 'direct', teamWithdrawal: 'member' },
        { mode: 'e2ee', miswired: false, omitCleanup: false, pressed: true, teamModel: 'lent-model', teamDelivery: 'direct', teamWithdrawal: 'grant' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, accessAfterAdmission: 'withdraw' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, accessAfterAdmission: 'lower' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, accessAfterAdmission: 'begun' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamPlacement: 'team-grant' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, teamPlacement: 'team-pool' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, cloudCredential: true },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, fullWorker: 'owner-due-first' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, fullWorker: 'owner-skips-first' },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, fullWorker: 'skip-undeliverable' },
        { mode: 'e2ee', miswired: false, omitCleanup: false, pressed: true },
        { mode: 'plain', miswired: false, omitCleanup: false, pressed: true, rentalHistory: true },
        { mode: 'e2ee', miswired: false, omitCleanup: false, pressed: true, rentalHistory: true },
    ] as const)("starts through materialization, signed Action storage and exact Get ($mode, publisher mis-bound: $miswired, legacy admission: $omitCleanup, pressed: $pressed, other Task requester: $otherTaskRequester, rental history: $rentalHistory, Full worker: $fullWorker, access: $accessAfterAdmission, placement: $teamPlacement, Cloud credential: $cloudCredential, Team model: $teamModel, change before step: $teamChange, next-step withdrawal: $teamWithdrawal)", async fixture => {
        const { mode, miswired, omitCleanup } = fixture;
        const rentalHistory = 'rentalHistory' in fixture;
        const pressed = 'pressed' in fixture;
        const accessAfterAdmission = 'accessAfterAdmission' in fixture ? fixture.accessAfterAdmission : undefined;
        const teamPlacement = 'teamPlacement' in fixture ? fixture.teamPlacement : undefined;
        const fullWorker = 'fullWorker' in fixture ? fixture.fullWorker : undefined;
        const encryptedPressed = pressed && mode === 'e2ee';
        const contentKeys = tweetnacl.box.keyPair();
        const recoverySecret = tweetnacl.randomBytes(32);
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const account = await db.account.create({ data: { encryptionMode: mode,
            ...createSignedAccountContentBinding(contentKeys.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
        const requesterEnrollment = mode === 'e2ee' ? await enrollE2eeFixtureAccount(account.id, recoverySecret) : undefined;
        const custodianSecret = rentalHistory ? recoverySecret : encryptedPressed ? tweetnacl.randomBytes(32) : undefined;
        const custodianKeys = rentalHistory ? contentKeys : custodianSecret ? tweetnacl.box.keyPair() : undefined;
        const custodian = rentalHistory ? account : pressed ? await db.account.create({ data: { encryptionMode: mode,
            ...(custodianSecret && custodianKeys ? createSignedAccountContentBinding(custodianKeys.publicKey,
                tweetnacl.sign.keyPair.fromSeed(custodianSecret)) : {}),
        } }) : undefined;
        const custodianEnrollment = rentalHistory ? requesterEnrollment : custodian && custodianSecret
            ? await enrollE2eeFixtureAccount(custodian.id, custodianSecret) : undefined;
        const serverId = await getOrCreateServerIdentityId();
        const witness = deriveAutomationAccountCurrentnessWitness(account);
        if (!witness) throw new Error("account_currentness_unavailable");
        const encryption: AvailableAutomationAccountEncryptionV1 = witness.mode === 'e2ee' && witness.contentKeyFingerprint
            ? { kind: 'available', witness: { ...witness, mode: 'e2ee', contentKeyFingerprint: witness.contentKeyFingerprint },
                material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                    material: { type: 'dataKey', machineKey: contentKeys.secretKey, contentRoot }, dataKeyPublicKey: contentKeys.publicKey }) }
            : { kind: 'available', witness: { ...witness, mode: 'plain', contentKeyFingerprint: null } };
        const machineId = randomUUID();
        const installation = pressed ? await readOrCreateInstallationIdentity() : undefined;
        const installationId = installation?.installationId ?? randomUUID();
        const keyPair = installationKeyPairFixture(installation && Uint8Array.from(Buffer.from(installation.privateKey, 'base64url').subarray(0, 32)));
        const installationSeed = (encryptedPressed || 'teamModel' in fixture) && installation
            ? await readOrCreateInstallationXWingSeed(installation) : undefined;
        const installationXWing = installationSeed ? await createXWingDraft11Recipient(installationSeed) : undefined;
        const installationBinding = custodian && custodianSecret && custodianEnrollment && installationXWing
            ? await signMachineInstallationBindingV1({ recoverySecret: custodianSecret, randomBytes: tweetnacl.randomBytes,
                accountMlDsa65Pk: custodianEnrollment.binding.mlDsa65Pk,
                payload: { v: 1, homeId: serverId, accountId: custodian.id, machineId, installationId,
                    installationMlDsa65Pk: Buffer.from(keyPair.publicKey).toString('base64url'),
                    installationXWingPk: Buffer.from(installationXWing.publicKey).toString('base64url') },
            }) : undefined;
        const projectDirectory = pressed ? harness.baseDir : '/repo';
        const machineDataKey = tweetnacl.randomBytes(32);
        const machineMetadata = { host: "workflow-test", platform: "linux", happyCliVersion: "0.3.0",
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' };
        await createTrustedMachineInstallation({ accountId: custodian?.id ?? account.id, machineId, installationId, keyPair });
        await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(),
            ...(pressed ? { accessClass: fullWorker ? 'full' : 'restricted', operationProtocolCapabilitiesRevision: 1 } : {}),
            ...(installationXWing ? { installationXWingPublicKey: Buffer.from(installationXWing.publicKey) } : {}),
            ...(installationBinding ? { installationBinding } : {}),
            dataEncryptionKey: mode === 'plain' ? new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER))
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineDataKey,
                    recipientPublicKey: custodianKeys?.publicKey ?? contentKeys.publicKey, randomBytes: tweetnacl.randomBytes })),
            metadata: mode === 'plain' ? encodePlainMachineStoredContent(machineMetadata)
                : privacyKit.encodeBase64(encryptWithDataKey(machineMetadata, machineDataKey)),
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                ...('teamModel' in fixture ? { irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) } } : {}),
                ...(pressed ? { requesterExecutionIsolation: { protocolVersions: [1] },
                    sessionInputAdmission: { protocolVersions: [1, 2] } } : {}) },
        } });
        const token = await auth.createToken(account.id, undefined, { signIn: pressed ? 'new' : { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerWorkflowRunStorageRoutes(app);
        const machineTeam = teamPlacement && custodian ? await db.team.create({ data: { name: 'Workflow computer Team' } }) : undefined;
        if (custodian) {
            if (machineTeam) {
                await db.teamMembership.createMany({ data: [
                    { teamId: machineTeam.id, accountId: custodian.id, role: 'admin' },
                    { teamId: machineTeam.id, accountId: account.id, role: 'member' },
                ] });
            }
            registerAutomationV3Routes(app);
            registerPressedWorkflowStepSessionPlacementRoutes(app);
            if (!rentalHistory) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId,
                principal: machineTeam ? { kind: 'team', teamId: machineTeam.id } : { kind: 'account', accountId: account.id },
                level: accessAfterAdmission === 'lower' ? 'admin' : 'view',
                ...(fullWorker ? { accessClass: 'restricted' } : {}) }))).toMatchObject({ kind: 'saved' });
        }
        const share = custodian && !rentalHistory && (async () => {
            if (encryptedPressed) await shareEncryptedMachine({
                machineId, machineDataKey, homeId: serverId, custodianAccountId: custodian.id, requesterAccountId: account.id,
            });
        });
        if (encryptedPressed && custodian && !rentalHistory) {
            const actor = { actorAccountId: account.id, machineId };
            expect(await inTx(tx => resolveMachineAccessInTx(tx, actor)))
                .toMatchObject({ role: 'use', accessState: 'key_pending', reason: 'recipient_key_pending' });
            expect(await inTx(tx => readActiveMachineAdmissionInTx(tx, actor)))
                .toMatchObject({ custodianAccountId: custodian.id, installationId, role: 'use', encryptionMode: 'e2ee' });
        }
        if (share) await share();
        registerAccountEncryptionRoutes(app);
        registerExternalActionRoutes(app);
        machinesRoutes(app);
        const agentTarget = { kind: "agent" as const, identity: { pluginId: "external.workflow-test", localId: "agent" } };
        const document = { text: "Return the requested value.", references: [], attachments: [] };
        const pressedAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
        const teamWithdrawal = 'teamWithdrawal' in fixture ? fixture.teamWithdrawal : undefined;
        const teamDelivery: 'brokered' | 'direct' = ('teamDelivery' in fixture ? fixture.teamDelivery : undefined) ?? 'brokered';
        const sharedModel = 'teamModel' in fixture ? await (async () => {
            registerSessionSecretGrantRoutes(app);
            registerTeamCredentialResourceRoutes(app);
            const lender = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: 'Workflow model Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: lender.id, role: 'owner' } });
            const borrower = await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'member' } });
            const broker = await db.machine.create({ data: {
                id: randomUUID(), accountId: lender.id, active: true, kind: 'persistent', metadata: '{}',
                operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] },
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: '2'.repeat(64) } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            const sourceBinding = { v: 1, kind: 'provider_connection', connectionId: ProviderConnectionIdSchema.parse('pc_workflow'),
                connectionSecurityFingerprint: 'connection-security:v1:' + 'a'.repeat(64), credentialSlotId: 'apiKey' };
            const limit = { subjectKind: 'resource', subjectId: '', period: 'day', metric: 'inference_requests' };
            const resource = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: lender.id, displayName: storedPlainPrivateLabel('Workflow Team model'),
                disclosureCeiling: teamDelivery === 'direct' ? 'direct_allowed' : 'brokered_only', sessionUsePolicy: 'personal_allowed', brokerMachineId: broker.id,
                sourceBindingJson: JSON.stringify(sourceBinding),
                memberGrants: { create: { teamMembershipId: borrower.id, deliveryMode: teamDelivery } },
                usageLimits: { create: { ...limit, maximum: '100' } },
            } });
            const changeResource = () => db.teamCredentialResource.update({
                where: { id: resource.id }, data: { revision: { increment: 1 },
                    ...('teamChange' in fixture && fixture.teamChange === 'key'
                        ? { sourceBindingJson: JSON.stringify({ ...sourceBinding, connectionSecurityFingerprint: 'connection-security:v1:' + 'b'.repeat(64) }) }
                        : { usageLimits: { updateMany: { where: limit, data: { maximum: '90' } } } }),
                },
            });
            const model = { kind: 'team_credential_provider_model', teamId: team.id, resourceId: resource.id,
                expectedResourceRevision: resource.revision, deliveryMode: teamDelivery,
                agentTargetKey: buildBackendTargetKeyV2(pressedAgent), modelId: fixture.teamModel ?? 'lent-model' } as const satisfies TeamCredentialProviderModelSelectionV1;
            const sourceMember = { kind: 'provider_credential_slot' as const, connectionId: sourceBinding.connectionId, credentialSlotId: 'apiKey' };
            const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
            const payload = TeamCredentialDirectMaterialPayloadV1Schema.parse({ v: 1, domain: 'happier.team-credential-direct-material',
                homeServerIdentityId: serverId, teamId: team.id, resourceId: resource.id, resourceRevision: resource.revision,
                recipientAccountId: account.id, sourceMember, sourceVersion: 'workflow-model-v1',
                material: { kind: 'provider_api_key', value: 'fixture-direct-model-key', runtimeBinding: {
                    provider: { identity: { pluginId: 'happier.provider.test', localId: 'test' }, definitionRevision: 1 },
                    endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://api.example.test/v1', protocol: 'openai-responses',
                        publicHeaders: {}, credentialTransport: { id: 'api-key', protocols: ['openai-responses'], uses: ['runtime'],
                            destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } } }] } } });
            const recipient = mode === 'e2ee' ? await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot)) : undefined;
            const stored = recipient ? createTeamCredentialDirectMaterialOtherV1({ payload, kem: await loadXWingDraft11(),
                randomBytes: tweetnacl.randomBytes, recipientPublicKey: recipient.publicKey })
                : createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode: 'plain' });
            if (teamDelivery === 'direct') expect(await inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
                actorAccountId: lender.id, resourceId: resource.id, recipientAccountId: account.id, sourceMemberKey,
                sourceVersion: payload.sourceVersion, recipientMode: mode,
                recipientContentPublicKeyFingerprint: requesterEnrollment && recipient
                    ? projectVerifiedOtherResourceRecipientV1(requesterEnrollment.binding).bindingFingerprint : null,
                stored, expectedResourceRevision: resource.revision, expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null,
            }))).toMatchObject({ ok: true });
            /** The member's device opens the confirmed model for the Run this start becomes. */
            const openDirect = async (start: ExternalActionExecutionAuthorizationV1): Promise<WorkflowRunSignInsV1> => {
                const ask = async (change: Readonly<{ bearer?: string; resourceId?: string; executionRunId?: string;
                    workerMachineId?: string; installationId?: string; signedToken?: string }> = {}) => {
                    const resourceId = change.resourceId ?? resource.id;
                    const answer = await app.inject({ method: 'POST', url: teamCredentialDirectMaterialPathV1({ teamId: team.id, resourceId }),
                        headers: { authorization: `Bearer ${change.bearer ?? token}` }, payload: { resourceId, slot: { kind: 'provider_model' }, sourceMemberKey,
                            consumer: { kind: 'execution_run', workerMachineId: change.workerMachineId ?? machineId,
                                executionRunId: change.executionRunId ?? deriveExecutionRunIdFromActionRequestId(start.binding.requestId) },
                            requesterRunStart: { installationId: change.installationId ?? installationId, token: change.signedToken ?? start.token } } });
                    expect(answer.statusCode, answer.payload).toBe(200);
                    return TeamCredentialDirectMaterialMineResponseV1Schema.parse(answer.json());
                };
                const refused = { status: 'unavailable', reason: 'access_removed' };
                const unnamed = await db.teamCredentialResource.create({ data: {
                    teamId: team.id, custodianAccountId: lender.id, displayName: storedPlainPrivateLabel('Another Team model'),
                    disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed', sourceBindingJson: JSON.stringify(sourceBinding),
                    memberGrants: { create: { teamMembershipId: borrower.id, deliveryMode: 'direct' } },
                } });
                const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
                for (const change of [{ resourceId: unnamed.id }, { executionRunId: randomUUID() }, { workerMachineId: broker.id },
                    { installationId: randomUUID() }, ...await Promise.all([custodian!.id, stranger.id, lender.id].map(async accountId => ({
                        bearer: await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' }) })))]) {
                    expect(await ask(change), JSON.stringify(Object.keys(change))).toEqual(refused);
                }
                const opened = await ask();
                if (opened.status !== 'ready') throw new Error(`The confirmed Team model did not open: ${JSON.stringify(opened)}`);
                const material = materializeTeamCredentialDirectMaterialV1({ stored: opened.stored, recipientMode: opened.recipientMode,
                    expected: opened.expected, ...(recipient ? { other: { recipient, kem: await loadXWingDraft11() } } : {}) });
                if (!material) throw new Error('The member could not read the lent model');
                expect(material).toEqual(payload);
                return { defaultsByAgentTargetKey: {}, accounts: [], teamModels: [{ selection: model, payload: material }] };
            };
            const application = { agentTargetKey: model.agentTargetKey,
                implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                endpointTemplateId: 'openai-responses', protocol: 'openai-responses' } as const;
            const sourceRevision = 'fixture-source';
            // The neighboring daemons' presence and Provider catalog are the remote boundaries.
            app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [
                { data: { clientType: 'machine-scoped', userId: custodian!.id, machineId } },
                { data: { clientType: 'machine-scoped', userId: lender.id, machineId: broker.id } },
            ] }) };
            const detachedRunId = randomUUID();
            app.forwardRpcForUser = async ({ userId, method, params }: Parameters<typeof app.forwardRpcForUser>[0]) => {
                if (method === machineId + ':' + RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE) {
                    expect(userId).toBe(custodian!.id);
                    const asked = DaemonExecutionRunBrokerAuthorityRequestV1Schema.parse(params);
                    const { requestNonce, serverIdentityId, requestingAccountId, workerMachineId, executionRunId } = asked;
                    // The daemon answers for the one Run it started for this person.
                    return { ok: true, verifiedMachineInstallationId: installationId, result: executionRunId !== detachedRunId || requestingAccountId !== account.id
                        ? { status: 'not_current', requestNonce, reason: 'not_found' }
                        : { status: 'current', requestNonce, serverIdentityId, requestingAccountId, workerMachineId, executionRunId,
                            occurrenceId: 'occurrence-1', parentSessionId: null, workflowRunId: runId, intent: 'task',
                            runtimeState: 'idle', activeTurnId: null,
                            teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' } } };
                }
                expect({ userId, method }).toEqual({ userId: lender.id, method: broker.id + ':' + RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION });
                return { ok: true, result: { status: 'success', agentTargetKey: application.agentTargetKey, groups: [{
                    connectionId: sourceBinding.connectionId, providerName: 'CLIProxyAPI', connectionName: 'Work',
                    connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1,
                    sourceAuthority: { provider: { identity: application.implementationIdentity, definitionRevision: 1 },
                        connectionSecurityFingerprint: 'connection-security:v1:' + ('teamChange' in fixture && fixture.teamChange === 'key' ? 'b' : 'a').repeat(64) },
                    sourceRevision, modelLoadAction: 'available', modelLoadPreflightPolicy: null,
                    authorization: { authorized: true }, manualModelPolicy: 'allowed', supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
                    rows: [{ ref: { agentTargetKey: application.agentTargetKey, providerConnectionId: sourceBinding.connectionId, modelId: model.modelId },
                        descriptor: { id: model.modelId, name: model.modelId }, application,
                        sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                        compatibility: { result: { status: 'verified', selectedProtocol: application.protocol,
                            evidence: { sourceUrls: ['https://example.com/provider'], verifiedAt: '2026-09-10' } },
                            compatibilityFingerprint: 'compatibility:v1:current', confirmed: false },
                        endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible' }],
                }] } };
            };
            const withdraw = async () => {
                if (teamWithdrawal === 'model') {
                    await db.teamCredentialResource.update({ where: { id: resource.id }, data: { revision: { increment: 1 },
                        requestPolicyJson: JSON.stringify({ allowedModelIds: ['another-model'], allowedProtocolKinds: null, reasoningEffort: null }) } });
                }
                const authentication = { authenticationAuthority: 'present_user', authenticationEvidence: [] } as const;
                if (teamWithdrawal === 'grant') {
                    const { revision } = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
                    expect(await inTx(tx => setTeamCredentialAudienceInTx(tx, { actorAccountId: lender.id, authentication, input: {
                        resourceId: resource.id, expectedRevision: revision, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
                    } }))).toMatchObject({ ok: true });
                }
                if (teamWithdrawal === 'member') expect(await removeTeamMemberForActor({
                    teamId: team.id, actorAccountId: lender.id, membershipId: borrower.id, authentication,
                })).toMatchObject({ ok: true });
            };
            const { kind: _kind, ...ref } = model;
            const choices = [{ agentTarget: pressedAgent, useAgentDefault: false, teamCredentialModel: model }];
            return { model, payload, openDirect, detachedRunId, changeResource, withdraw, disable: () => db.teamCredentialResource.update({
                where: { id: resource.id }, data: { enabled: false },
            }), application, sourceRevision, lentTeamModels: [...readWorkflowLentBrokeredModelsV1(choices), ...readGuestWorkflowDirectModelsV1(choices)], selection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...ref } } };
        })() : undefined;
        const childId = randomUUID();
        const sourceId = randomUUID();
        const runId = randomUUID();
        const normalize = (value: unknown) => {
            const result = validateWorkflowDefinition(value);
            if (!result.valid || !result.normalizedDefinition) throw new Error(JSON.stringify(result.issues));
            return result.normalizedDefinition;
        };
        const child = normalize({ version: 1, defaults: { agentTarget }, blocks: [{ kind: "step", id: "child-reply", document, result: { kind: "text" } }],
            finalOutput: { kind: "result", producer: { blockId: "child-reply", scope: { kind: "current" } }, path: [] } });
        // R63's authored kinds, binding topology, role and mixed target classes.
        const definition = pressed ? normalize({ version: 1, inputs: [],
            defaults: { agentTarget: pressedAgent },
            blocks: [
                { kind: 'step', id: 'reply', document, result: { kind: 'text' },
                    ...(sharedModel ? { execution: { modelSelection: sharedModel.selection } } : {}) },
                ...(sharedModel && teamWithdrawal ? [{ kind: 'step', id: 'next', document, result: { kind: 'text' },
                    execution: { conversation: { kind: 'fresh' }, modelSelection: sharedModel.selection } }] : []),
                { kind: 'action', id: 'list-triggers', actionId: WORKFLOW_TRIGGER_LIST_ACTION_ID,
                    input: { workflow: { kind: 'literal', value: childId } } },
            ],
        }) : normalize({ version: 1, inputs: [], defaults: { agentTarget, permissionMode: "default" },
            roles: [{ roleId: "verifier", name: "Verifier", engine: { agentTargetKey: "agent:external.workflow-test/agent", modelId: "small" }, runsAs: { kind: "session" }, instructions: roleInstructionsFromTextV1("Verify the supplied item.") }],
            blocks: [
                { kind: "step", id: "named-ready", document, result: { kind: "json", schema: { type: "object", properties: { ready: { type: "boolean" } }, required: ["ready"], additionalProperties: false } } },
                { kind: "if", id: "if-ready", when: { kind: "exists", value: { kind: "result", producer: { blockId: "named-ready", scope: { kind: "current" } }, path: ["ready"] } },
                    then: [{ kind: "step", id: "if-reply", document, result: { kind: "text" } }], otherwise: [] },
                { kind: "loop", id: "parallel-items", repetition: { kind: "items", items: { kind: "literal", value: ["alpha", "beta"] }, execution: "parallel", failurePolicy: "fail_stop" },
                    body: [{ kind: "step", id: "item-reply", document, input: [{ kind: "item", field: "value" }], execution: { roleId: "verifier" }, result: { kind: "text" } }] },
                { kind: "action", id: "list-triggers", actionId: "workflow.trigger.list", input: { workflow: { kind: "literal", value: childId } } },
                { kind: "workflow", id: "nested-child", workflowRef: childId, input: {} },
                { kind: "step", id: "background-reply", document, execution: { agentTarget, executionTarget: { kind: "detached_run" }, conversation: { kind: "fresh" } }, result: { kind: "text" } },
            ], ...(mode === 'e2ee' ? { alwaysAtEnd: [{ kind: 'action', id: 'cleanup', actionId: 'workflow.trigger.list',
                input: { workflow: { kind: 'literal', value: childId } } }] } : {}),
            finalOutput: { kind: "result", producer: { blockId: "background-reply", scope: { kind: "current" } }, path: [] } });
        for (const [id, value] of [[childId, child], [sourceId, definition]] as const) {
            const header = WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: "workflow-definition.v1", definitionId: id,
                revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: "Composed admission" } });
            const body = JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({ kind: "workflow-definition.v1", definition: value }));
            const artifactKey = tweetnacl.randomBytes(32);
            await db.artifact.create({ data: { id, accountId: account.id, headerVersion: 1, bodyVersion: 1,
                header: mode === 'plain' ? new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)))
                    : new Uint8Array(encryptWithDataKey(header, artifactKey)),
                body: mode === 'plain' ? new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent(body)))
                    : new Uint8Array(encryptWithDataKey({ body }, artifactKey)),
                dataEncryptionKey: mode === 'plain' ? new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER))
                    : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: artifactKey,
                        recipientPublicKey: contentKeys.publicKey, randomBytes: tweetnacl.randomBytes })) } });
        }
        const guestTeam = fullWorker === 'owner-skips-first'
            ? await db.team.create({ data: { name: 'Guest Workflow Team', sessionCreationPolicy: 'team_required' } })
            : undefined;
        if (guestTeam) {
            await db.teamMembership.create({ data: { teamId: guestTeam.id, accountId: account.id, role: 'member' } });
            await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: sourceId, teamId: guestTeam.id,
                accessLevel: 'view', createdByAccountId: account.id } });
        }
        const unused = async (): Promise<never> => { throw new Error("unexpected_artifact_mutation"); };
        const definitions = createWorkflowDefinitionActions({ assertDefinitionWriteAllowed: unused, encodeListCursor: () => "unused", artifactStore: {
            // SQLite is the real persistence boundary; the canonical codec and
            // definition owner open exactly the producer's stored envelopes.
            read: async id => {
                const row = await db.artifact.findUnique({ where: { id } });
                if (!row || row.accountId !== account.id) return null;
                const artifactKey = mode === 'e2ee' ? openEncryptedDataKeyEnvelopeV1({ envelope: row.dataEncryptionKey,
                    recipientSecretKeyOrSeed: contentKeys.secretKey }) : null;
                if (mode === 'e2ee' && !artifactKey) throw new Error('Expected the owning Account artifact envelope');
                const header = WorkflowDefinitionArtifactHeaderV1Schema.parse(artifactKey ? decryptWithDataKey(row.header, artifactKey)
                    : decodePlainArtifactStoredContent(privacyKit.encodeBase64(row.header)));
                const body = artifactKey ? ArtifactBodyEnvelopeV1Schema.parse(decryptWithDataKey(row.body, artifactKey)).body
                    : decodePlainArtifactStoredContent(privacyKit.encodeBase64(row.body));
                if (typeof body !== "string") throw new Error("invalid_artifact_body");
                return { artifactId: id, ownerAccountId: account.id, access: "owner", header, body,
                    revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
            }, list: unused, create: unused, update: unused, delete: unused,
        } });
        // Discovery runs the real executor; unused external host/native ports fail loudly.
        const discovery = createActionExecutor({ executionRunStart: unused, executionRunList: unused, executionRunGet: unused,
            detachedExecutionRunSend: unused, executionRunStop: unused, executionRunAction: unused, executionRunWait: unused,
            sessionOpen: unused, sessionFork: unused, sessionRollback: unused, sessionSpawnNew: unused,
            pathsListRecent: unused, projectsList: unused, machinesList: unused, serversList: unused,
            reviewEnginesList: unused, agentsBackendsList: unused, agentsModelsList: unused,
            agentsConfigOptionsList: unused, agentsSessionModesList: unused, spawnProfilesList: unused,
            spawnConnectedServicesList: unused, spawnMcpServersPreview: unused,
            sessionSendMessage: unused, sessionPermissionRespond: unused, sessionUserActionAnswer: unused,
            sessionModeSet: unused, sessionModesList: unused, sessionTargetPrimarySet: unused,
            sessionTargetTrackedSet: unused, sessionList: unused, sessionActivityGet: unused,
            resetGlobalVoiceAgent: () => { throw new Error("unexpected_native_execution"); },
            teleportVoiceAgentToSessionRoot: unused,
            daemonMemorySearch: unused, daemonMemoryGetWindow: unused, daemonMemoryEnsureUpToDate: unused,
        });
        const storageResponses: Array<{ operation: unknown; status: number }> = [];
        const stepMintResponses: Array<{ actionId: string; lifecycle: string | null; status: number }> = [];
        if (pressed) app.addHook('onSend', async (request, response, payload) => {
            const step = readRecord(readRecord(request.body).enrolledWorkflowRunStep);
            const { actionId } = readRecord(request.params);
            const prefix = `workflow:${runId}:`;
            if (step.runId !== runId || typeof step.creationKey !== 'string' || !step.creationKey.startsWith(prefix)
                || typeof actionId !== 'string') return payload;
            const id = step.creationKey.slice(prefix.length);
            const row = await db.workflowRunInvocation.findUnique({ where: { id }, select: { lifecycle: true } });
            stepMintResponses.push({ actionId, lifecycle: row?.lifecycle ?? null, status: response.statusCode });
            if (actionId === WORKFLOW_TRIGGER_LIST_ACTION_ID && response.statusCode === 200) {
                const path = bindExternalActionExecutionAuthorizationHttpPathV1(SESSION_LIST_ACTION_ID_V1);
                const body = { v: 1, machineId, enrolledWorkflowRunStep: step,
                    envelope: { v: 1, requestId: step.creationKey, target: { kind: 'machine', machineId }, input: {} } };
                const other = await app.inject({ method: 'POST', url: path, payload: body, headers: {
                    authorization: request.headers.authorization,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair, machineId, installationId, path, body, nonce: randomUUID(),
                    }),
                } });
                expect(other.statusCode, other.payload).toBe(fullWorker ? 400 : 403);
                expect(other.json(), other.payload).toMatchObject({ error: fullWorker ? 'invalid_request' : 'present_user_required' });
            }
            return payload;
        });
        let storageAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
        let startCredentials: ReturnType<typeof bindPressedRestrictedStartToCredentials> | undefined;
        const readRunEncryption = async (heldRun = startCredentials?.heldWorkflowRun) =>
            heldRun && encryption.witness.mode === 'e2ee'
                ? { kind: 'available' as const, witness: encryption.witness, heldRun } : encryption;
        let selectedMachineId = machineId;
        if (teamPlacement === 'team-pool' && machineTeam && custodian) {
            const pool = await db.machinePool.create({ data: {
                id: randomUUID(), accountId: custodian.id, teamId: machineTeam.id, name: storedPlainPrivateLabel('Workflow Team Pool'),
            } });
            await db.machinePoolMember.create({ data: { poolId: pool.id, machineId, priorityTier: 0 } });
            const placement = await resolveMachinePool({
                accountId: account.id,
                input: { poolId: pool.id, requestKey: runId, purpose: 'workflow' },
                readMachinePresence: async () => ({ state: 'known', machineIds: new Set([machineId]) }),
            });
            if (!placement.ok || placement.value.kind !== 'resolved') throw new Error('Expected the Team Pool computer');
            selectedMachineId = placement.value.machineId;
        }
        const externalTarget = { kind: 'machine' as const, machineId: selectedMachineId,
            project: { machineId: selectedMachineId, directory: projectDirectory } };
        const runs = createWorkflowAccountRunActionOwner({ definitions,
            resolveAccountId: async () => account.id,
            resolveEncryption: () => readRunEncryption(),
            normalizeAbsolutePath: path => path.startsWith("/") ? path : null,
            randomBytes: length => {
                if (mode === 'plain') throw new Error("plain_account_has_no_keys");
                return tweetnacl.randomBytes(length);
            },
            prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: projectDirectory, checkoutRootPath: projectDirectory } } }),
            resolveMaterializationContext: async () => ({ effects: {
                resolveTargetAvailability: async () => true, // Native Agent execution is outside admission.
                readWorkflowDefinition: async ref => ref.kind === "artifact"
                    ? { ...await definitions.get({ definitionId: ref.artifactId }), sourceKey: ref.artifactId } : null,
                readActionContract: async actionId => {
                    const contract = await readCompleteActionSpecV1({ actionId, read: async input => {
                        const response = await discovery.execute("action.spec.get", input, { surface: "cli", authority: "present_user" });
                        if (!response.ok) throw new Error(response.errorCode);
                        return response.result;
                    } });
                    if (!contract.outputSchema) return null;
                    return { inputSchema: StrictJsonValueSchema.parse(contract.inputSchema), outputSchema: StrictJsonValueSchema.parse(contract.outputSchema) };
                },
            } }),
            storage: { execute: async (operation, options) => {
                if (operation.operation === 'list') {
                    const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                        payload: operation, headers: { authorization: `Bearer ${token}` } });
                    expect(response.statusCode, response.payload).toBe(200);
                    return response.json();
                }
                if (!storageAuthorization) throw new Error('Expected the actual signed Action transport');
                const publisherMachineId = options?.publisherMachineId ?? storageAuthorization.binding.machineId;
                const payload: Record<string, unknown> = { ...operation, publisherMachineId: miswired && operation.operation === "admit" ? randomUUID() : publisherMachineId };
                if (omitCleanup && operation.operation === 'admit') delete payload.hasCleanup;
                const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", payload,
                    headers: {
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: storageAuthorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'workflow.run.start',
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(externalTarget),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: storageAuthorization.token, effectActionId: 'workflow.run.start', target: externalTarget,
                            installationId, requestId: storageAuthorization.binding.requestId, method: 'POST', path: '/v3/automations/runs/workflow-storage',
                            body: payload, privateKey: keyPair.secretKey }),
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair, machineId, installationId, path: "/v3/automations/runs/workflow-storage", body: payload, nonce: randomUUID(),
                    }) } });
                storageResponses.push({ operation: operation.operation, status: response.statusCode });
                if (response.statusCode !== 200) {
                    const refusal = response.json<{ error?: string } | null>();
                    throw Object.assign(new Error("storage_refused"), { code: refusal?.error ?? "run_access_denied", response: { status: response.statusCode } });
                }
                return response.json();
            } },
        });
        const execute = createWorkflowActionExecutor({ definitions, runs, isWorkflowFeatureEnabled: () => true });
        const taskSubject = mode === 'e2ee' && !pressed ? {
            entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(randomUUID()) },
            sourceInstanceId: randomUUID(),
        } : undefined;
        const otherTaskAccountId = taskSubject
            ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id : undefined;
        const taskRequesterId = 'otherTaskRequester' in fixture ? otherTaskAccountId : undefined;
        const replayPriorRunId = 'teamChange' in fixture && fixture.teamChange === 'key' ? randomUUID() : undefined;
        let input: WorkflowRunStartRequestV1 = { runId: replayPriorRunId ?? runId, source: { kind: "saved", definitionId: sourceId, revision: { headerVersion: 1, bodyVersion: 1 },
            ...(guestTeam ? { visibleTeamId: guestTeam.id } : {}) },
            ...(taskSubject ? { subject: taskSubject } : {}) };
        const requestId = randomUUID();
        const scopedProviderKey = 'fixture-shared-provider-key-for-this-run';
        const workflowRunProviderSignIns = { providerKeys: [{ ref: 'shared-secret:fixture', content: { value: scopedProviderKey } }] };
        let plainEnvelope: ExternalActionRequestEnvelopeV1 = { v: 1, requestId, target: externalTarget, input,
            ...(pressed ? { workflowRunProviderSignIns } : {}) };
        const envelope = mode === 'e2ee' ? sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: {
            serverIdentityId: serverId, accountId: account.id, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
            actionId: 'workflow.run.start', requestId, target: externalTarget }, input,
            material: { type: 'dataKey', machineKey: contentKeys.secretKey, contentRoot }, randomBytes: tweetnacl.randomBytes })
            : plainEnvelope;
        const mintStart = async (args: {
            input: WorkflowRunStartRequestV1;
            envelope: typeof envelope;
            stepActionIds: readonly string[];
            lentTeamModels?: NonNullable<typeof sharedModel>['lentTeamModels'];
        }) => {
            const issued = await app.inject({ method: "POST", url: "/v1/actions/workflow.run.start/execution-authorization",
                headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId,
                    envelope: args.envelope, ...(custodian ? { workflowRequesterConfirmation: {
                        runId: args.input.runId, requesterDisclosure: { custodianAccountId: custodian.id, effectiveAccessClass: 'restricted' },
                        stepActionIds: args.stepActionIds,
                        ...(args.lentTeamModels ? { lentTeamModels: args.lentTeamModels } : {}),
                        inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', args.input),
                    } } : {}) } });
            expect(issued.statusCode, issued.payload).toBe(200);
            return ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
        };
        const signed = await mintStart({ input, envelope, stepActionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_TRIGGER_LIST_ACTION_ID],
            lentTeamModels: sharedModel?.lentTeamModels });
        let proof = signed;
        const lentSignIns = teamDelivery === 'direct' ? await sharedModel?.openDirect(signed) : undefined;
        const runDataKey = encryptedPressed ? tweetnacl.randomBytes(32) : undefined;
        const requesterRecipient = requesterEnrollment && projectVerifiedOtherResourceRecipientV1(requesterEnrollment.binding);
        const loadSeed = async () => {
            if (!installationSeed) throw new Error('Expected the installation key');
            return installationSeed.slice();
        };
        if (runDataKey && requesterRecipient) {
            const verified = signed.installationRecipient && await verifyRestrictedSpawnSessionRecipientV1({
                binding: signed.binding, installation: signed.installationRecipient,
            });
            if (!verified) throw new Error('Expected the signed custodian installation');
            proof = sealManagedControllerActionCodecV1({ authorization: signed,
                ...await loadInstallationRecipientV1(verified),
                material: { type: 'dataKey', machineKey: contentKeys.secretKey }, randomBytes: tweetnacl.randomBytes,
                restrictedWorkflowBirth: {
                    accountXWingPublicKey: privacyKit.encodeBase64(requesterRecipient.publicKey),
                    accountXWingPublicKeyFingerprint: requesterRecipient.bindingFingerprint,
                    birth: { runDataKey: privacyKit.encodeBase64(runDataKey),
                        dataEncryptionKey: privacyKit.encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot,
                            dataKey: runDataKey, randomBytes: tweetnacl.randomBytes })),
                        launchFacts: projectArmedWorkflowLaunchFactsV1(accountSettingsParse({})),
                        ...(lentSignIns ? { signIns: lentSignIns } : {}),
                    },
                },
            });
            const opened = await openClaimedRestrictedWorkflowBirth({ authorization: proof, machineId, installationId,
                serverIdentityId: serverId, loadInstallationXWingSeed: loadSeed });
            if (!opened) throw new Error('Expected the scoped Workflow start material');
            startCredentials = bindPressedRestrictedStartToCredentials({ token, encryption: null }, runId, account.id, opened);
        }
        storageAuthorization = proof;
        const serverHttpBaseUrl = 'https://workflow-start.test';
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl, restoreSignedRequests: pressed });
        const projectAuthorization = (signedStart: ExternalActionExecutionAuthorizationV1) => projectRequesterAccountActionAuthorization({
            authorization: signedStart, serverIdentityId: serverId,
            bootstrap: { credentials: { token, encryption: mode === 'e2ee'
                ? { type: 'dataKey', machineKey: contentKeys.secretKey, publicKey: contentKeys.publicKey, contentRoot } : null }, serverHttpBaseUrl: "https://workflow-start.test",
                attribution: { serverId, accountId: account.id, machineId, installationId },
                isCurrent: async () => Boolean(await auth.verifyExternalActionExecutionAuthorization(signedStart.token)
                    && await verifyCurrentExternalActionPrincipal(signedStart.binding)),
            } });
        const authorization = await projectAuthorization(proof);
        expect(authorization?.requesterAccountProjection).toBeDefined();
        let context: ActionExecutorContext = { surface: "ui", authority: "present_user", actionCaller: { kind: "host" }, callerPermissionMode: "default",
            // The Triage observation crosses a host boundary. Start, list and encrypted Home storage are real.
            ...(taskSubject ? { executeOrdinaryChildAction: async (_id, request) => {
                expect(request).toMatchObject({ input: { v: 1, ...taskSubject } });
                return { ok: true, result: { kind: 'observed', entryRef: taskSubject.entryRef,
                    observation: { outcome: { kind: 'present' } } } };
            } } : {}),
            ...(taskRequesterId ? { actionRequestAttributionV1: {
                requestRef: randomUUID(), requester: { serverId, accountId: taskRequesterId },
                persona: { serverId, sessionId: randomUUID() }, origin: null,
            } } : {}),
            serverIdentityId: serverId, runtimeAccountId: account.id, externalActionExecutionAuthorization: authorization ?? undefined,
            externalActionTarget: externalTarget,
            ...(pressed && mode === 'plain' ? { pressedWorkflowEnvelope: plainEnvelope } : {}) };
        try {
            if (replayPriorRunId && sharedModel) {
                const earlier = await execute({ actionId: 'workflow.run.start', input, context });
                expect(earlier).toMatchObject({ admission: 'created', run: { id: replayPriorRunId, state: 'queued' } });
                // Exercise retry with an earlier terminal Run and the actual accepted snapshot from admission.
                await db.automationRun.update({ where: { id: replayPriorRunId }, data: {
                    state: 'succeeded', finishedAt: new Date(), workflowCustodyState: 'settled',
                } });
                input = { runId, source: { kind: 'inline', definition, replay: { runId: replayPriorRunId } } };
                const replay = await prepareWorkflowReplaySourceV1({
                    runId: replayPriorRunId, targetMachineId: machineId, request: input,
                    storage: createWorkflowRunStorageClient({ token, serverHttpBaseUrl }), encryption: { witness: { mode: 'plain' } },
                });
                if (!replay?.signInChoices || !replay.stepActionIds) throw new Error('Expected the sealed starts from the earlier Run');
                const { poolModelChoices } = readWorkflowRunSignInNeedsV1(readWorkflowReplaySignInChoicesV1({ request: input, savedSources: [] }, replay));
                const lentTeamModels = readWorkflowLentBrokeredModelsV1(poolModelChoices);
                expect(lentTeamModels).toEqual(sharedModel.lentTeamModels);
                plainEnvelope = { ...plainEnvelope, requestId: randomUUID(), input };
                proof = await mintStart({ input, envelope: plainEnvelope, stepActionIds: replay.stepActionIds, lentTeamModels });
                storageAuthorization = proof;
                context = { ...context, externalActionExecutionAuthorization: (await projectAuthorization(proof)) ?? undefined,
                    pressedWorkflowEnvelope: plainEnvelope };
            }
            const forgedInput = { ...input, runId: randomUUID(), authenticatedStarterV1: {
                requestRef: requestId, requester: { serverId, accountId: randomUUID() },
            } };
            expect(await execute({ actionId: "workflow.run.start", input: forgedInput, context }))
                .toMatchObject({ ok: false, errorCode: "invalid_input" });
            expect(await db.automationRun.findUnique({ where: { id: forgedInput.runId } })).toBeNull();
            const changedProviderKey = pressed && mode === 'plain' ? await execute({ actionId: "workflow.run.start", input, context: {
                ...context, pressedWorkflowEnvelope: { ...plainEnvelope, workflowRunProviderSignIns: {
                    providerKeys: [{ ref: 'shared-secret:fixture', content: { value: 'different-key' } }],
                } },
            } }) : undefined;
            const cloudUrls = ['https://api.happier.dev', 'https://api-alpha.happier.dev'];
            if ('cloudCredential' in fixture) {
                const priorUrl = process.env.HAPPIER_CANONICAL_SERVER_URL;
                try {
                    for (const url of cloudUrls) {
                        process.env.HAPPIER_CANONICAL_SERVER_URL = url;
                        const result = await execute({ actionId: 'workflow.run.start', input, context });
                        expect.soft(result, url).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                        expect.soft(await db.automationRun.count({ where: { id: runId } }), url).toBe(0);
                        expect.soft(await db.automationRunAssignment.count({ where: { runId } }), url).toBe(0);
                    }
                } finally {
                    if (priorUrl === undefined) delete process.env.HAPPIER_CANONICAL_SERVER_URL;
                    else process.env.HAPPIER_CANONICAL_SERVER_URL = priorUrl;
                }
                return;
            }
            const started = await execute({ actionId: "workflow.run.start", input, context });
            const read = await execute({ actionId: "workflow.run.get", input: { runId }, context });
            if (miswired) {
                expect(storageResponses).toContainEqual({ operation: "admit", status: 401 });
                expect(started).toMatchObject({ ok: false, errorCode: "invalid_token" });
                expect(read).toMatchObject({ ok: false, errorCode: "run_not_found" });
                expect(await db.automationRun.findUnique({ where: { id: runId } })).toBeNull();
            } else {
                expect(started, JSON.stringify({ storageResponses, runExists: Boolean(await db.automationRun.findUnique({ where: { id: runId }, select: { id: true } })) })).toMatchObject({ admission: "created", run: { id: runId, state: "queued", sourceArtifactId: sourceId } });
                if (custodian) {
                    const currentness = await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
                        headers: {
                            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: proof.token,
                            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: proof.binding.actionId,
                            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(externalTarget),
                            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                                authorizationToken: proof.token, effectActionId: proof.binding.actionId, target: externalTarget,
                                installationId, requestId: proof.binding.requestId, method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
                                privateKey: keyPair.secretKey,
                            }),
                        },
                    });
                    expect(currentness.statusCode, currentness.payload).toBe(200);
                    expect(currentness.json()).toMatchObject(projectAccountEncryptionCurrentnessFromRow(
                        await db.account.findUniqueOrThrow({ where: { id: account.id } }),
                    ));
                    const assignment = await db.automationRunAssignment.findFirstOrThrow({ where: { runId } });
                    // Exercise the HTTP owner with a retained paid Run. The first-press fixture
                    // above supplies the actual protected Workflow snapshot and installation proof.
                    const rental = rentalHistory ? { managedId: randomUUID(), operationId: runId } : undefined;
                    const automation = rental && await db.automation.create({ data: { accountId: account.id, name: 'Paid Workflow',
                        workflowDefinitionId: sourceId, templateCiphertext: 'retained' } });
                    if (rental && automation) {
                        await db.managedMachine.create({ data: { id: rental.managedId, custodianAccountId: account.id,
                            homeId: serverId, admittedActionRequestId: runId, admittedInput: {}, enrolledMachineId: machineId,
                            launch: {}, retention: {}, wakeOnAcceptedMessage: false } });
                        await db.automationRun.update({ where: { id: runId }, data: { automationId: automation.id,
                            originKind: 'automation', automationScopeCaptured: true, causeKind: 'manual', causeOccurredAt: new Date(),
                            causeInvokedByOwner: true, managedCreationId: rental.managedId } });
                        const receipt = (id: string) => app.inject({ method: 'POST', url: `/v3/automations/${automation.id}/run-now`,
                            headers: { authorization: `Bearer ${token}` }, payload: { brokerRental: { ...rental, managedId: id } } });
                        const accepted = await receipt(rental.managedId);
                        expect(accepted.statusCode, accepted.payload).toBe(200);
                        expect(accepted.json()).toMatchObject({ run: { id: runId, automationId: automation.id, cause: { kind: 'manual' } },
                            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: runId } });
                        const forged = await receipt(randomUUID());
                        expect(forged.statusCode).toBe(409);
                        expect(forged.json()).toEqual({ error: 'currentness_conflict' });
                    }
                    if (mode === 'plain') expect(changedProviderKey).toMatchObject({ ok: false, errorCode: 'run_access_denied' });
                    else expect(assignment.restrictedRunGrant).toMatchObject({ requesterAccountContext: proof.requesterAccountContext });
                    expect(assignment.restrictedRunGrant).toMatchObject({ v: proof.v, token: proof.token, binding: proof.binding });
                    if (mode === 'plain') {
                        expect(assignment.restrictedRunGrant).toHaveProperty('providerSignInsCiphertext', expect.any(String));
                    }
                    expect(JSON.stringify(assignment.restrictedRunGrant)).not.toContain(scopedProviderKey);
                    expect(JSON.stringify(read)).not.toContain(scopedProviderKey);
                    const install = async (target: { machineId: string; installationId: string }) => {
                        const signIn = await db.accountSignIn.create({ data: { accountId: custodian.id, kind: 'terminal', method: 'approval' } });
                        await db.machine.update({ where: { id: target.machineId }, data: { signInId: signIn.id } });
                        if (fullWorker && target.machineId === machineId) {
                            return await auth.createToken(custodian.id, undefined, { kind: 'terminal', authority: 'account_automation',
                                signIn: { existing: signIn.id } });
                        }
                        return await auth.createToken(custodian.id, { restrictedMachine: { v: 1, homeId: serverId, ...target,
                            ...(rental && target.machineId === machineId ? { managedEnrollment: {
                                requestId: runId, managedId: rental.managedId, pressedWorkflow: true as const,
                            } } : {}) } },
                            { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
                    };
                    const leaseDurationMs = 30_000;
                    const claim = async (identity: { machineId: string; installationId: string; keyPair: tweetnacl.SignKeyPair }, bearer: string, nonce = randomUUID(), issuedAt = Date.now()) => {
                        const payload = { machineId: identity.machineId, scope: fullWorker && identity.machineId === machineId ? 'execution' : 'workflow',
                            ...(rental ? { leaseDurationMs } : {}) };
                        return await app.inject({ method: 'POST', url: AUTOMATION_WORKER_CLAIM_HTTP_PATH, payload,
                            headers: { authorization: `Bearer ${bearer}`, [AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER]: '1',
                                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                                    ...identity, path: AUTOMATION_WORKER_CLAIM_HTTP_PATH, body: payload, nonce, issuedAt,
                                }),
                            } });
                    };
                    const principal = { kind: 'account' as const, accountId: account.id };
                    const removeAccess = () => inTx(tx => removeMachineAccessGrantInTx(tx, {
                        actorAccountId: custodian.id, machineId, principal,
                    }));
                    if (accessAfterAdmission === 'withdraw' && !rentalHistory) {
                        await removeAccess();
                        expect(await db.machineGrant.findFirst({ where: { machineId, accountId: account.id } })).toBeNull();
                    } else if (accessAfterAdmission === 'lower') {
                        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                            actorAccountId: custodian.id, machineId, principal, level: 'view',
                        }))).toMatchObject({ kind: 'saved' });
                    }
                    const other = { machineId: randomUUID(), installationId: randomUUID(), keyPair: installationKeyPairFixture() };
                    await createTrustedMachineInstallation({ accountId: custodian.id, ...other });
                    const otherBearer = await install({ machineId: other.machineId, installationId: other.installationId });
                    const outsiderClaim = await claim(other, otherBearer);
                    expect(outsiderClaim.json()).not.toMatchObject({ run: { id: runId } });
                    expect(outsiderClaim.payload).not.toContain(scopedProviderKey);
                    const workerBearer = await install({ machineId, installationId });
                    if (fullWorker) {
                        const acceptedRun = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                        const dueAt = new Date(acceptedRun.dueAt.getTime() - 1_000);
                        const olderRunId = randomUUID();
                        const ownDueFirst = fullWorker === 'owner-due-first' || fullWorker === 'owner-skips-first';
                        const olderAccountId = ownDueFirst ? custodian.id : account.id;
                        const binding = { v: 1 as const, purpose: 'accepted_snapshot' as const, runId, accountId: account.id };
                        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
                            mode: 'plain', binding, envelope: parseWorkflowStoredContentEnvelopeV1(acceptedRun.workflowAcceptedSnapshotEnvelope!),
                        });
                        if (opened.kind !== 'available') throw new Error('Expected the accepted Plain snapshot');
                        const olderEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                            mode: 'plain', binding: { ...binding, runId: olderRunId, accountId: olderAccountId }, acceptedSnapshot: opened.content,
                        }));
                        const olderRun = await db.automationRun.create({ data: {
                            id: olderRunId, accountId: olderAccountId,
                            originKind: 'direct', causeKind: null, scheduledAt: dueAt, dueAt,
                            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: olderEnvelope,
                            assignments: { create: { machineId, admittedMachineInstallationId: installationId,
                                // The original grant is signed for a different Run. It cannot deliver this one.
                                ...(fullWorker === 'skip-undeliverable' ? { restrictedRunGrant: proof } : {}),
                            } },
                        } });
                        if (fullWorker === 'owner-skips-first') {
                            const earlier = new Date(dueAt.getTime() - 1_000);
                            await db.automationRun.create({ data: {
                                accountId: custodian.id, originKind: 'direct', causeKind: null,
                                dueAt: earlier, scheduledAt: earlier,
                                workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: olderEnvelope,
                                assignments: { create: { machineId, admittedMachineInstallationId: installationId } },
                            } });
                        }
                        if (ownDueFirst) {
                            const beforeOwnerClaim = statementAttempts;
                            const ownerClaim = await claim({ machineId, installationId, keyPair }, workerBearer);
                            console.info('Workflow claim statements', fullWorker, 'owner', statementAttempts - beforeOwnerClaim);
                            expect(ownerClaim.statusCode, ownerClaim.payload).toBe(200);
                            expect(ownerClaim.json()).toMatchObject({ run: { id: olderRun.id }, accountCurrentness: { mode: 'plain' } });
                            expect(ownerClaim.json()).not.toHaveProperty('pressedWorkflowStart');
                        }
                    }
                    const claimNonce = randomUUID();
                    const claimIssuedAt = Date.now();
                    const assertCloudClaimRefused = async (phase: 'fresh' | 'replayed') => {
                        const priorUrl = process.env.HAPPIER_CANONICAL_SERVER_URL;
                        try {
                            for (const url of cloudUrls) {
                                process.env.HAPPIER_CANONICAL_SERVER_URL = url;
                                const refused = await claim({ machineId, installationId, keyPair }, workerBearer, claimNonce, claimIssuedAt);
                                const context = `${phase} claim at ${url}`;
                                expect.soft({ status: refused.statusCode, error: refused.json().error }, context)
                                    .toEqual({ status: 409, error: 'broker_operation_unavailable' });
                                expect.soft(refused.payload.includes(scopedProviderKey), context).toBe(false);
                            }
                        } finally {
                            if (priorUrl === undefined) delete process.env.HAPPIER_CANONICAL_SERVER_URL;
                            else process.env.HAPPIER_CANONICAL_SERVER_URL = priorUrl;
                        }
                    };
                    if (mode === 'plain' && !fullWorker) await assertCloudClaimRefused('fresh');
                    const beforeGuestClaim = statementAttempts;
                    const claimed = await claim({ machineId, installationId, keyPair }, workerBearer, claimNonce, claimIssuedAt);
                    console.info('Workflow claim statements', accessAfterAdmission ?? teamPlacement ?? fullWorker ?? mode, 'guest', statementAttempts - beforeGuestClaim);
                    expect(claimed.statusCode, claimed.payload).toBe(200);
                    const claimedRun = AutomationV3WorkerClaimResponseSchema.parse(claimed.json());
                    if (accessAfterAdmission === 'withdraw') {
                        expect(claimedRun.run).toBeNull();
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
                            state: 'failed', errorCode: 'target_unavailable', workflowCustodyState: 'settled', workflowCheckpointEnvelope: null,
                        });
                        const settledAssignment = await db.automationRunAssignment.findUniqueOrThrow({
                            where: { runId_machineId: { runId, machineId } },
                        });
                        expect(Object.keys(settledAssignment.restrictedRunGrant ?? {})).toEqual(['binding']);
                        expect(settledAssignment.restrictedRunGrant).toEqual({ binding: proof.binding });
                        expect(await execute({ actionId: 'workflow.run.get', input: { runId }, context }))
                            .toMatchObject({ run: { id: runId, state: 'failed', errorCode: 'target_unavailable' } });
                        return;
                    }
                    expect(claimedRun.run?.id).toBe(runId);
                    expect(claimedRun).toMatchObject({
                        automation: automation ? { id: automation.id } : null, run: { id: runId, machineAdmission: {
                            actorAccountId: account.id, custodianAccountId: custodian.id, installationId, encryptionMode: mode,
                        } }, workflowSnapshot: { run: { ownerAccountId: account.id } },
                        pressedWorkflowStart: { token: proof.token, binding: { restrictedWorkflowStart: true } },
                        ...(mode === 'plain' ? { workflowRunProviderSignIns } : {}),
                    });
                    expect(JSON.stringify(claimedRun.workflowSnapshot)).not.toContain(scopedProviderKey);
                    if (mode === 'plain' && !fullWorker) await assertCloudClaimRefused('replayed');
                    const replay = await claim({ machineId, installationId, keyPair }, workerBearer, claimNonce, claimIssuedAt);
                    expect(replay.statusCode, replay.payload).toBe(200);
                    expect(replay.json()).toMatchObject({ run: { id: runId, attempt: claimedRun.run?.attempt },
                        ...(mode === 'plain' ? { workflowRunProviderSignIns } : {}) });
                    const receipts = await db.automationWorkerClaimReceipt.findMany({ where: { machineId } });
                    expect(receipts).toHaveLength(fullWorker === 'owner-due-first' || fullWorker === 'owner-skips-first' ? 2 : 1);
                    expect(JSON.stringify(receipts)).not.toContain(scopedProviderKey);
                    const { run: claimedWorkflow, accountCurrentness, workflowSnapshot } = claimedRun;
                    if (!claimedWorkflow?.machineAdmission || !claimedWorkflow.workflowAcceptedSnapshotEnvelope
                        || !accountCurrentness || !installation) throw new Error('Expected the leased Workflow Run');
                    await updateMachineRegistration(current => ({
                        ...current, machineId, accountId: custodian.id, confirmedByServer: true,
                    }));
                    if (!rentalHistory) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId,
                        principal: { kind: 'account', accountId: account.id }, level: 'view',
                        ...(fullWorker ? { accessClass: 'restricted' } : {}) }))).toMatchObject({ kind: 'saved' });
                    const controllerContext = { surface: 'cli' as const, authority: 'account_automation' as const };
                    const childBindings = new Map<string, ExternalActionExecutionAuthorizationV1['binding']>();
                    const sessionSteps = new Map<string, Awaited<ReturnType<typeof birthPressedWorkflowStepSession>>>();
                    let successfulModelSteps = 0;
                    /** A Run the guest's saved Workflow makes by itself, already running one step on this computer. */
                    const createDueRun = async (triggerKind: 'schedule' | 'pluginEvent') => {
                        const saved = await db.automation.create({ data: { accountId: account.id, name: 'Saved Workflow', enabled: true,
                            targetType: null, templateVersion: 1, templateCiphertext: '{}' } });
                        const trigger = await db.automationTrigger.create({ data: { automationId: saved.id, kind: 'schedule', scheduleKind: 'interval', everyMs: 60_000 } });
                        const occurredAt = Date.now();
                        const shared = { kind: 'trigger' as const, triggerId: trigger.id, triggerRevision: trigger.revision, occurredAt,
                            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id, evidence: { v: 1, kind: 'schedule', scheduledFor: occurredAt } }) };
                        const cause = AutomationRunCauseSchema.parse(triggerKind === 'schedule'
                            ? { ...shared, triggerKind, evidence: { scheduledFor: occurredAt } }
                            : { ...shared, triggerKind, evidence: { eventRef: { pluginId: 'acme.events', localId: 'changed' }, sourceSelectorId: randomUUID() } });
                        const dueRun = await db.automationRun.create({ data: { accountId: account.id, automationId: saved.id, originKind: 'automation',
                            ...encodeAutomationRunCause(cause),
                            ...(triggerKind === 'pluginEvent' ? { triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: {} }) } : {}),
                            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: 'accepted',
                            workflowCheckpointEnvelope: 'begun', state: 'running', claimedByMachineId: machineId, scheduledAt: new Date(), dueAt: new Date(),
                            leaseExpiresAt: new Date(Date.now() + 60_000), assignments: { create: { machineId, admittedMachineInstallationId: installationId,
                                restrictedRunGrant: { keptStart: { v: 1, homeId: serverId, automationId: saved.id, actorAccountId: account.id,
                                    custodianAccountId: custodian.id, machineId, installationId, role: 'use', encryptionMode: 'plain', tokenEpoch: account.tokenEpoch,
                                    frozen: { templateVersion: 1, armingGrantId: randomUUID(), stepActionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1],
                                        keptMaterial: { mode: 'plain', partA: 'sealed', partB: null } } } } } } } });
                        const invocation = await db.workflowRunInvocation.create({ data: { runId: dueRun.id, sequence: 1n, memberOrdinal: 0n,
                            lifecycle: 'running', contentEnvelope: 'step' } });
                        const creationKey = `workflow:${dueRun.id}:${invocation.id}`;
                        const path = bindExternalActionExecutionAuthorizationHttpPathV1(SESSION_SPAWN_NEW_ACTION_ID_V1);
                        return { remove: () => db.automationRun.delete({ where: { id: dueRun.id } }), mint: (teamModel?: unknown) => {
                            const body = { v: 1, machineId, enrolledWorkflowRunStep: { runId: dueRun.id, creationKey, ...(teamModel ? { teamModel } : {}) },
                                envelope: { v: 1, requestId: creationKey, target: { kind: 'machine', machineId }, input: { creationKey } } };
                            return app.inject({ method: 'POST', url: path, payload: body, headers: { authorization: `Bearer ${workerBearer}`,
                                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                                    keyPair, machineId, installationId, path, body, nonce: randomUUID() }) } });
                        } };
                    };
                    let openDetachedModel: (() => Promise<unknown>) | undefined;
                    let nextStepRefusal: string | undefined;
                    const executeStep = createWorkflowActionExecutor({ definitions, runs, isWorkflowFeatureEnabled: () => true,
                        triggers: createCliWorkflowTriggerActions({ credentials: { token, encryption: null }, serverHttpBaseUrl,
                            resolveWorkflow: async () => ({ definition: child, owner: { kind: 'account', accountId: account.id } }),
                        }),
                    });
                    const actionExecutor = createActionExecutor({
                        workflowAction: async args => {
                            const authorization = args.context.externalActionExecutionAuthorization;
                            if (!authorization) throw new Error('Expected a signed Workflow step');
                            childBindings.set(args.actionId, authorization.binding);
                            return await executeStep(args);
                        },
                    });
                    let begunReclaim: Awaited<ReturnType<typeof claim>> | undefined;
                    const previousWorkerLostLease = new Error('The previous worker lost its lease');
                    const coordinatePressed = async (workflow: WorkflowClaimForCoordination, start: PressedRestrictedWorkflowStart) => {
                        const credentials = bindPressedRestrictedStartToCredentials({ token: workerBearer, encryption: null },
                            workflow.runId, start.machineAdmission.actorAccountId, start.birth, start.providerSignIns,
                            start.signIns ?? (mode === 'plain' ? lentSignIns : undefined));
                        const pressedRun = { runId: workflow.runId, accountCurrentness: workflow.accountCurrentness,
                            ...(start.birth ? { recipientFingerprint: start.birth.accountXWingPublicKeyFingerprint } : {}) };
                        const enrolledRunAdmission = { machineAdmission: start.machineAdmission, pressed: pressedRun,
                            verifyMachineAdmissionCurrent: async () => true };
                        const coordinate = createProductionWorkflowRunCoordinator({
                            accountId: account.id, machineId, token: workerBearer,
                            resolveAccountEncryption: () => readRunEncryption(credentials.heldWorkflowRun),
                            isAcceptedAuthorizationCurrent: async () => true,
                            resolveControllerContext: async () => controllerContext,
                            workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
                            execution: {
                                credentials, serverId, serverIdentityId: serverId, enrolledRunAdmission,
                                machineAdmissionTransport: unused,
                                resolveExistingSessionConversation: async () => null,
                                detachedRun: { actionExecutor, buildActionContext: () => controllerContext },
                                sessionInput: {
                                    enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
                                    observe: async ({ sessionId, localId, onAttentionRequired }) => {
                                        const stepSession = sessionSteps.get(sessionId);
                                        if (!stepSession) throw new Error('Expected the born Workflow step Session');
                                        await stepSession.openQuestion();
                                        await onAttentionRequired?.('user_action');
                                        expect(await db.workflowRunInvocation.findFirst({ where: { runId, lifecycle: 'waiting_for_approval' } }))
                                            .toMatchObject({ runId, lifecycle: 'waiting_for_approval' });
                                        await stepSession.reconnectAndAnswer();
                                        await onAttentionRequired?.(null);
                                        return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'Session step completed' } };
                                    },
                                },
                                sessionStartup: async ({ creationKey, actionAdmission, isAcceptedStep, request }) => {
                                    if (!actionAdmission || !isAcceptedStep) throw new Error('Expected the admitted Session step');
                                    if (accessAfterAdmission === 'begun') {
                                        const begun = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                                        expect(begun.workflowCheckpointEnvelope).not.toBeNull();
                                        await removeAccess();
                                        await db.automationRun.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
                                        const beforeReclaim = statementAttempts;
                                        begunReclaim = await claim({ machineId, installationId, keyPair }, workerBearer);
                                        console.info('Workflow claim statements', 'begun', 'reclaim', statementAttempts - beforeReclaim);
                                        throw previousWorkerLostLease;
                                    }
                                    if (guestTeam) expect(request).toMatchObject({
                                        initialAccess: { grants: [{ subject: { kind: 'team', teamId: guestTeam.id }, accessLevel: 'view' }] },
                                        primaryTeamId: guestTeam.id,
                                    });
                                    const nextStep = !!sharedModel && successfulModelSteps > 0;
                                    // A Direct key belongs to the revision the member opened; a brokered step takes the current one.
                                    const editedResource = nextStep || teamDelivery === 'direct' ? undefined : await sharedModel?.changeResource();
                                    const child = await prepareHeldWorkflowSessionStart({
                                        credentials, runId, creationKey, workDepth: request.workDepth ?? 1, admission: actionAdmission,
                                        pressed: pressedRun, serverId, serverIdentityId: serverId, serverHttpBaseUrl, machineId, installation,
                                        isCurrent: async () => true, isAcceptedStep, signal: request.signal,
                                    });
                                    if (rental) {
                                        expect(matchesInstalledRestrictedSpawnScope(readRestrictedMachineCredentialScope(workerBearer),
                                            child.authorization)).toBe(true);
                                    }
                                    childBindings.set(SESSION_SPAWN_NEW_ACTION_ID_V1, child.authorization.binding);
                                    expect(child.authorization.requesterAccountContext).toBeUndefined();
                                    const stepSession = await birthPressedWorkflowStepSession({
                                        app, child: child.authorization, privateKey: keyPair.secretKey,
                                        machineBearer: workerBearer, requesterBearer: token,
                                        ...(sharedModel ? { observePublication: async (publish: () => Promise<void>) => {
                                            let resourceReads = 0;
                                            const stop = observeSqliteRequests({ before: ({ model, action }) => {
                                                if (model === 'TeamCredentialResource' && action === 'findUnique') resourceReads += 1;
                                            } });
                                            try {
                                                await publish();
                                                if (teamDelivery === 'brokered') expect.soft(resourceReads).toBe(1);
                                            } finally { stop(); }
                                        } } : {}),
                                        ...(runDataKey ? { requesterEncryption: { recoverySecret, runDataKey } } : {}),
                                    }).catch(error => {
                                        if (nextStep && teamWithdrawal) {
                                            nextStepRefusal = parseActionExecuteFailure(error)?.errorCode;
                                        }
                                        throw error;
                                    });
                                    if (sharedModel) {
                                        const { resourceId, teamId, agentTargetKey, modelId } = sharedModel.model;
                                        expect(child.authorization.binding.enrolledWorkflowRunStep).toMatchObject({
                                            runId, creationKey, pressed: true, teamModel: {
                                                kind: 'team_credential_provider_model', teamId, resourceId,
                                                agentTargetKey, modelId, deliveryMode: teamDelivery,
                                            },
                                        });
                                        const authority = readRestrictedSessionHttpAuthority(child.authorization, workerBearer);
                                        if (!authority) throw new Error('Expected the admitted Session HTTP authority');
                                        const { readRecorded, brokerAuthority: { open } } = createScopedSessionTeamModelReads({
                                            authority, token: workerBearer, sessionId: stepSession.sessionId,
                                        });
                                        const recorded = await readRecorded();
                                        expect(recorded).toMatchObject({ resourceId, teamId, deliveryMode: teamDelivery,
                                            providerModelSelection: { agentTargetKey, modelId },
                                            ...(editedResource ? { expectedResourceRevision: editedResource.revision } : {}) });
                                        if (!recorded?.resourceId || !recorded.providerModelSelection) throw new Error('Expected the published model binding');
                                        const brokerOpen: ProviderBrokerOpenRequestV1 = {
                                            v: 1, resourceId: recorded.resourceId, expectedResourceRevision: recorded.expectedResourceRevision,
                                            modelId: recorded.providerModelSelection.modelId, sourceRevision: sharedModel.sourceRevision,
                                            initiatorMachineId: machineId, consumer: { kind: 'session', sessionId: stepSession.sessionId },
                                            application: sharedModel.application,
                                        };
                                        await stepSession.whileActive(async () => {
                                            await expect(open({ ...brokerOpen, modelId: 'unlent-model' })).rejects.toMatchObject({ response: { status: 403 } });
                                            await expect(open({ ...brokerOpen, consumer: { kind: 'session', sessionId: randomUUID() } }))
                                                .rejects.toMatchObject({ response: { status: 403 } });
                                            await expect(open({ ...brokerOpen, initiatorMachineId: randomUUID() })).rejects.toMatchObject({ response: { status: 403 } });
                                            if (teamDelivery === 'direct') {
                                                // This Session's own sealed grant carries the key; nothing is opened through a broker.
                                                await expect(open(brokerOpen)).rejects.toMatchObject({ response: { status: 403 } });
                                                const grants = await db.machineSecretGrant.findMany({ where: { kind: 'session', sessionId: stepSession.sessionId } });
                                                expect(grants).toHaveLength(1);
                                                expect(grants[0]).toMatchObject({ machineId, installationId, teamId, teamCredentialResourceId: resourceId });
                                                expect(JSON.stringify(grants)).not.toContain('fixture-direct-model-key');
                                            } else {
                                                expect(await open(brokerOpen)).toMatchObject({ ok: true, authority: { payload: { resourceId,
                                                    sourceRevision: sharedModel.sourceRevision, application: brokerOpen.application,
                                                    consumer: brokerOpen.consumer } } });
                                            }
                                            successfulModelSteps += 1;
                                            // An Agent step without a Session has the same confirmed model signed for it, as often as it starts anew.
                                            const openStepReads = (selection: TeamCredentialProviderModelSelectionV1) => openPressedStepTeamModelReads({
                                                credentials, runId, serverId, serverIdentityId: serverId, serverHttpBaseUrl, machineId,
                                                admission: enrolledRunAdmission,
                                            }, selection, { ...controllerContext, workflowSessionInput: { purpose: 'invocation', runId,
                                                invocationRecordId: creationKey.slice(`workflow:${runId}:`.length) } });
                                            const mintedBefore = stepMintResponses.length;
                                            const lentModel = { ...sharedModel.model, modelId: 'lent-model' };
                                            await openStepReads(lentModel);
                                            const detachedReads = await openStepReads(lentModel);
                                            const { homeDomainAction, brokerAuthority: detached } = detachedReads;
                                            if (teamDelivery === 'direct') expect(detachedReads).toMatchObject({ lentDirectMaterial: sharedModel.payload });
                                            expect(detached.accountId).toBe(account.id);
                                            const unconfirmed = await openStepReads({ ...sharedModel.model, modelId: 'unlent-model' }).catch(error => error);
                                            expect(parseActionExecuteFailure(unconfirmed)).toMatchObject({ effectAttempted: false,
                                                errorCode: 'team_credential_provider_binding_unavailable', error: expect.stringContaining('unlent-model') });
                                            // A Direct key that this Run doesn't hold stops before the Home is asked.
                                            expect(stepMintResponses.splice(mintedBefore).map(({ status }) => status))
                                                .toEqual(teamDelivery === 'direct' ? [200, 200] : [200, 200, 403]);
                                            const detachedOpen: ProviderBrokerOpenRequestV1 = { ...brokerOpen,
                                                consumer: { kind: 'execution_run', executionRunId: sharedModel.detachedRunId } };
                                            const offer = { teamId, resourceId, executionMachineId: machineId };
                                            const readOffer = (input: unknown) => homeDomainAction({
                                                actionId: TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1, input, context: {} });
                                            expect(await readOffer(offer)).toMatchObject({ resources: [{ id: resourceId }] });
                                            expect(await readOffer({ ...offer, resourceId: 'unlent-resource' })).toEqual({ error: 'credential_scope_denied' });
                                            expect(await readOffer({ ...offer, executionMachineId: randomUUID() })).toEqual({ error: 'credential_scope_denied' });
                                            // A Run that a schedule or an event starts has no confirmed model, also not this one.
                                            if (mode === 'plain' && !teamWithdrawal) for (const triggerKind of ['schedule', 'pluginEvent'] as const) {
                                                const due = await createDueRun(triggerKind);
                                                const beforeDue = stepMintResponses.length;
                                                expect((await due.mint()).statusCode).toBe(200);
                                                const refusedModel = await due.mint({ ...lentModel, ...(teamDelivery === 'brokered'
                                                    ? { expectedResourceRevision: undefined } : {}) });
                                                expect({ status: refusedModel.statusCode, code: refusedModel.json().error }, triggerKind)
                                                    .toEqual({ status: 403, code: 'credential_scope_denied' });
                                                stepMintResponses.splice(beforeDue);
                                                await due.remove();
                                            }
                                            if (teamDelivery === 'direct') {
                                                await expect(detached.open(detachedOpen)).rejects.toMatchObject({ response: { status: 403 } });
                                                if (teamWithdrawal) await sharedModel.withdraw();
                                                else await sharedModel.disable();
                                                const current = await readOffer(offer);
                                                if (teamWithdrawal !== 'model') expect(JSON.stringify(current)).not.toContain('"deliveryMode":"direct"');
                                                openDetachedModel = () => openStepReads(lentModel);
                                                return;
                                            }
                                            await expect(detached.open({ ...detachedOpen, modelId: 'unlent-model' })).rejects.toMatchObject({ response: { status: 403 } });
                                            await expect(detached.open({ ...detachedOpen, initiatorMachineId: randomUUID() })).rejects.toMatchObject({ response: { status: 403 } });
                                            await expect(open(detachedOpen)).rejects.toMatchObject({ response: { status: 403 } });
                                            expect(await detached.open({ ...detachedOpen, consumer: { kind: 'execution_run', executionRunId: randomUUID() } }))
                                                .toMatchObject({ ok: false, reasonCode: 'execution_run_not_found' });
                                            // The computer's owner has no Team share of their own, and the Run is not theirs.
                                            const custodianToken = await auth.createToken(custodian!.id, undefined,
                                                { signIn: 'new', kind: 'account', authority: 'present_user' });
                                            expect(await openTeamCredentialProviderBroker({ token: custodianToken, serverBaseUrl: serverHttpBaseUrl, request: detachedOpen }))
                                                .toMatchObject({ ok: false });
                                            const detachedOpened = await detached.open(detachedOpen);
                                            expect(detachedOpened).toMatchObject({ ok: true, authority: { payload: { resourceId,
                                                initiator: { accountId: account.id }, consumer: detachedOpen.consumer } } });
                                            if (!detachedOpened.ok) throw new Error('Expected the opened model of the detached step');
                                            // A long step renews what it opened, and the same rules decide again.
                                            const renewal = { ...detachedOpen, refreshAuthority: detachedOpened.authority };
                                            expect(await detached.open(renewal)).toMatchObject({ ok: true, authority: { payload: { resourceId,
                                                initiator: { accountId: account.id }, consumer: detachedOpen.consumer } } });
                                            await expect(detached.open({ ...renewal, modelId: 'unlent-model' })).rejects.toMatchObject({ response: { status: 403 } });
                                            if (teamWithdrawal) {
                                                await sharedModel.withdraw();
                                            } else {
                                                await sharedModel.disable();
                                                expect(await open(brokerOpen)).toMatchObject({ ok: false, reasonCode: 'access_removed' });
                                            }
                                            const { revision } = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resourceId } });
                                            expect(await detached.open({ ...detachedOpen, expectedResourceRevision: revision })).toMatchObject({ ok: false,
                                                reasonCode: teamWithdrawal === 'model' ? 'resource_unavailable' : 'resource_forbidden' });
                                            expect(await detached.open(renewal)).toMatchObject({ ok: false });
                                            openDetachedModel = () => detached.open(detachedOpen);
                                        });
                                    }
                                    sessionSteps.set(stepSession.sessionId, stepSession);
                                    return { sessionId: stepSession.sessionId };
                                },
                                action: { executor: actionExecutor, observeRun: unused,
                                    buildContext: async execution => ({
                                        ...buildWorkflowActionContext(execution),
                                        ...enrolledRunAdmission,
                                        runtimeAccountId: account.id,
                                        externalActionTarget: externalTarget,
                                    }),
                                },
                            },
                        });
                        return await coordinate(workflow);
                    };
                    const machineAdmission = claimedWorkflow.machineAdmission;
                    const result = await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                        if (rental && automation) {
                            const claimClient = createAutomationClaimClient({ token: workerBearer, createPublisherHeader: async ({ method, path, body }) =>
                                createSignedPluginInstallationPublisherHeader({ method, path, body, machineId, installationId, keyPair,
                                    ...(path === AUTOMATION_WORKER_CLAIM_HTTP_PATH ? { nonce: claimNonce, issuedAt: claimIssuedAt } : { nonce: randomUUID() }),
                                }),
                            });
                            return await runInstalledRestrictedWorkflowFirstStart({
                                serverId, homeId: serverId, accountId: custodian.id, machineId, installationId, leaseDurationMs,
                                loadInstallationXWingSeed: loadSeed, claimRun: claimClient.claimRun, heartbeatRun: claimClient.heartbeatRun,
                                failRun: claimClient.failRun, coordinate: async (workflow, start) => {
                                    expect(workflow).toMatchObject({ runId, automationId: automation.id, attempt: claimedWorkflow.attempt,
                                        automationCause: { kind: 'manual' }, invokedByOwner: true });
                                    expect(start.machineAdmission).toEqual(claimedWorkflow.machineAdmission);
                                    if (mode === 'plain') expect(start.providerSignIns).toEqual(workflowRunProviderSignIns);
                                    else expect(start.birth?.birth).toBeDefined();
                                    return await coordinatePressed(workflow, start);
                                },
                            });
                        }
                        const claimedBirth = encryptedPressed && claimedRun.pressedWorkflowStart
                            ? await openClaimedRestrictedWorkflowBirth({ authorization: claimedRun.pressedWorkflowStart,
                                machineId, installationId, serverIdentityId: serverId, loadInstallationXWingSeed: loadSeed }) : null;
                        if (encryptedPressed && !claimedBirth) throw new Error('The claimed Workflow did not carry its sealed start');
                        return await coordinatePressed({
                            runId, attempt: claimedWorkflow.attempt, expectedRevision: claimedWorkflow.revision, accountCurrentness,
                            acceptedEnvelope: claimedWorkflow.workflowAcceptedSnapshotEnvelope,
                            ...(workflowSnapshot ? { workflowSnapshot } : {}),
                        }, { machineAdmission, birth: claimedBirth,
                            providerSignIns: claimedRun.workflowRunProviderSignIns });
                    }).catch(error => {
                        if (error !== previousWorkerLostLease) throw error;
                    });
                    if (accessAfterAdmission === 'begun') {
                        if (!begunReclaim) throw new Error('Expected the claim after the worker lease expired');
                        expect(begunReclaim.statusCode, begunReclaim.payload).toBe(200);
                        expect(begunReclaim.json()).toMatchObject({ run: { id: runId, attempt: claimedWorkflow.attempt + 1 } });
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ state: 'claimed', errorCode: null });
                        return;
                    }
                    // The finished Run opens nothing more.
                    if (openDetachedModel && teamDelivery === 'direct') {
                        const beforeReopen = stepMintResponses.length;
                        expect(parseActionExecuteFailure(await openDetachedModel().catch(error => error))).toMatchObject({ ok: false });
                        expect(stepMintResponses.splice(beforeReopen).map(({ status }) => status)).toEqual([403]);
                    } else if (openDetachedModel) await expect(openDetachedModel()).rejects.toMatchObject({ response: { status: 403 } });
                    if (teamWithdrawal) {
                        expect(successfulModelSteps, JSON.stringify({ result, stepMintResponses })).toBe(1);
                        expect(nextStepRefusal, JSON.stringify({ result, stepMintResponses })).toBe(teamWithdrawal !== 'model' ? 'team_credential_access_removed'
                            // A Direct key belongs to one revision of the share, and the withdrawal made a new one.
                            : teamDelivery === 'direct' ? 'team_credential_resource_changed' : 'team_credential_model_not_allowed');
                        expect(result).toMatchObject({ state: 'failed' });
                        expect(stepMintResponses).toEqual([
                            { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, lifecycle: 'admitting', status: 200 },
                            { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, lifecycle: 'admitting', status: 200 },
                        ]);
                        return;
                    }
                    expect(result, JSON.stringify({ result, stepMintResponses })).toMatchObject({ state: 'succeeded' });
                    if (rental && automation) {
                        const history = await app.inject({ method: 'GET', url: `/v3/automations/${automation.id}/runs`,
                            headers: { authorization: `Bearer ${token}` } });
                        expect(history.statusCode, history.payload).toBe(200);
                        expect(history.json()).toMatchObject({ runs: [{
                            id: runId, automationId: automation.id, state: 'succeeded', cause: { kind: 'manual' },
                        }] });
                        expect(history.payload).not.toContain(scopedProviderKey);
                    }
                    if (!rental) {
                        const migration = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(
                            await inTx(tx => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId: account.id })));
                        const migrationRun = migration.runs.find(run => run.runId === runId);
                        expect(migrationRun?.workflow?.invocations.length).toBeGreaterThan(1);
                        if (mode === 'e2ee') {
                            const converted = await convertWorkflowRunAccountEncryptionV1({
                                accountId: account.id, homeId: serverId, run: migrationRun!, sourceEncryption: encryption,
                                targetEncryption: { kind: 'available', witness: { mode: 'plain', version: witness.version + 1, contentKeyFingerprint: null } },
                                randomBytes: tweetnacl.randomBytes,
                            });
                            expect(AccountEncryptionMigrateWorkflowRunDirectiveSchema.parse(converted.workflow).invocations)
                                .toHaveLength(migrationRun!.workflow!.invocations.length);
                        }
                    }
                    expect(stepMintResponses).toEqual([
                        { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, lifecycle: 'admitting', status: 200 },
                        { actionId: WORKFLOW_TRIGGER_LIST_ACTION_ID, lifecycle: 'admitting', status: 200 },
                        { actionId: SESSION_LIST_ACTION_ID_V1, lifecycle: 'admitting', status: fullWorker ? 400 : 403 },
                    ]);
                    expect([...childBindings.keys()]).toEqual([SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_TRIGGER_LIST_ACTION_ID]);
                    for (const [actionId, binding] of childBindings) {
                        expect(binding).toMatchObject({ accountId: account.id, custodianAccountId: custodian.id,
                            installationId, accountEncryptionMode: mode, actionId, enrolledWorkflowRunStep: { runId, pressed: true },
                        });
                        const recordId = binding.requestId.slice(`workflow:${runId}:`.length);
                        expect(binding.enrolledWorkflowRunStep?.creationKey).toBe(`workflow:${runId}:${recordId}`);
                        expect(await db.workflowRunInvocation.findUnique({ where: { id: recordId } }))
                            .toMatchObject({ runId, lifecycle: 'completed' });
                    }
                    expect(await db.automationRun.findUniqueOrThrow({
                        where: { id: runId },
                        select: { state: true, workflowCustodyState: true },
                    })).toEqual({ state: 'succeeded', workflowCustodyState: 'settled' });
                    const settledAssignment = await db.automationRunAssignment.findUniqueOrThrow({
                        where: { runId_machineId: { runId, machineId } },
                        select: { restrictedRunGrant: true },
                    });
                    expect(settledAssignment.restrictedRunGrant).toEqual({ binding: proof.binding });
                    const settledReplay = await claim({ machineId, installationId, keyPair }, workerBearer, claimNonce, claimIssuedAt);
                    expect(settledReplay.statusCode).toBe(200);
                    const settledDelivery = AutomationV3WorkerClaimResponseSchema.parse(settledReplay.json());
                    expect(settledDelivery).toMatchObject({ run: null });
                    expect(settledDelivery.pressedWorkflowStart).toBeUndefined();
                    expect(settledDelivery.workflowRunProviderSignIns).toBeUndefined();
                    expect(sessionSteps.size).toBe(1);
                    for (const stepSession of sessionSteps.values()) {
                        await stepSession.deliverFollowUp();
                        await auth.signOutEverywhere(account.id);
                        await expect(stepSession.reconnect()).rejects.toMatchObject({
                            data: { statusCode: 401, error: 'invalid-token' },
                        });
                    }
                    return;
                }
                if (omitCleanup) {
                    expect(started).not.toHaveProperty('run.hasCleanup');
                    expect(read).not.toHaveProperty('run.hasCleanup');
                } else {
                    expect(started).toMatchObject({ run: { hasCleanup: mode === 'e2ee' } });
                    expect(read).toMatchObject({ run: { hasCleanup: mode === 'e2ee' } });
                }
                if (mode === 'e2ee') {
                    const detail = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(read);
                    expect(detail).toMatchObject({ run: { id: runId, state: 'queued' }, acceptedContext: {
                        frozenChildren: { [childId]: { blocks: [{ id: 'child-reply' }] } },
                    } });
                    expect(detail.definition.blocks.map(block => ({ id: block.id, kind: block.kind })))
                        .toEqual(definition.blocks.map(block => ({ id: block.id, kind: block.kind })));
                    const encrypted = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                    expect(parseWorkflowStoredContentEnvelopeV1(encrypted.workflowAcceptedSnapshotEnvelope!)).toMatchObject({ t: 'encrypted' });
                    if (!taskSubject || !otherTaskAccountId) throw new Error('Expected the personal Task start fixture');
                    const reopenedTask = detail.acceptedContext?.subject;
                    const taskOwnerId = taskRequesterId ?? account.id;
                    expect(reopenedTask).toEqual({ ...taskSubject.entryRef, collisionScope: `account:${taskOwnerId}` });
                    if (!reopenedTask) throw new Error('Expected the Run detail Task reference');
                    expect(encrypted).toMatchObject({ accountId: account.id,
                        ...projectTriageEntryAutomationSubjectV1(serverId, reopenedTask) });
                    const listContext: ActionExecutorContext = { surface: 'ui', authority: 'present_user',
                        callerPermissionMode: 'default', serverIdentityId: serverId, runtimeAccountId: account.id };
                    const list = (subject?: typeof reopenedTask) => execute({
                        actionId: 'workflow.run.list', input: { ...(subject ? { subject, includeActiveWaits: true } : {}) }, context: listContext,
                    });
                    const expected = { runs: [{ id: runId }] };
                    await expect(list()).resolves.toMatchObject(expected);
                    await expect(list(reopenedTask)).resolves.toMatchObject(expected);
                    await expect(list(taskSubject.entryRef)).resolves.toMatchObject(taskRequesterId ? { runs: [] } : expected);
                    const sameIdOtherTaskOwnerId = taskRequesterId ? account.id : otherTaskAccountId;
                    await expect(list({ ...taskSubject.entryRef, collisionScope: `account:${sameIdOtherTaskOwnerId}` }))
                        .resolves.toMatchObject({ runs: [] });
                    return;
                }
                expect(WorkflowActionOutputSchemasV1["workflow.run.get"].parse(read)).toMatchObject({ run: { id: runId, state: "queued" }, acceptedContext: {
                    frozenChildren: { [childId]: { blocks: [{ id: "child-reply" }] } },
                    materializedLeaves: expect.arrayContaining([{ sourceKey: "$root", blockId: "item-reply", kind: "step", selection: expect.any(Object), executionTarget: { kind: "session" }, authoredWorkspace: { kind: "inherit" }, role: expect.objectContaining({ roleId: "verifier" }) }]),
                } });
                const detail = WorkflowActionOutputSchemasV1["workflow.run.get"].parse(read);
                const row = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: "plain",
                    envelope: parseWorkflowStoredContentEnvelopeV1(row.workflowAcceptedSnapshotEnvelope!),
                    binding: { v: 1, purpose: "accepted_snapshot", accountId: account.id, runId } }))
                    .toMatchObject({ kind: "available", content: { origin: { authenticatedStarterV1: {
                        requestRef: requestId, requester: { serverId, accountId: account.id },
                    } } } });
                expect(detail.definition.blocks.map(block => ({ id: block.id, kind: block.kind })))
                    .toEqual(definition.blocks.map(block => ({ id: block.id, kind: block.kind })));
                expect(detail.acceptedContext.materializedLeaves.map(leaf => ({ sourceKey: leaf.sourceKey, blockId: leaf.blockId, kind: leaf.kind, target: leaf.executionTarget.kind })))
                    .toEqual([
                        { sourceKey: "$root", blockId: "named-ready", kind: "step", target: "session" },
                        { sourceKey: "$root", blockId: "if-reply", kind: "step", target: "session" },
                        { sourceKey: "$root", blockId: "item-reply", kind: "step", target: "session" },
                        { sourceKey: "$root", blockId: "list-triggers", kind: "action", target: "session" },
                        { sourceKey: "$root", blockId: "nested-child", kind: "workflow", target: "session" },
                        { sourceKey: "$root", blockId: "background-reply", kind: "step", target: "detached_run" },
                        { sourceKey: childId, blockId: "child-reply", kind: "step", target: "session" },
                    ]);

                // New Run admission consumes the current bearer grant at Home;
                // it is distinct from worker execution of an admitted Run.
                const pat = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "Workflow admission"),
                    grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["workflow.run.start", "workspace.files.search"] } } });
                const patInput = { runId: randomUUID(), source: { kind: "inline" as const, definition: normalize({
                    version: 1, inputs: [], defaults: {}, blocks: [{ kind: "action", id: "search",
                        actionId: "workspace.files.search", input: {
                            machineId: { kind: "literal", value: machineId },
                            rootPath: { kind: "literal", value: "/test/repo" },
                            query: { kind: "literal", value: "lantern" },
                        } }],
                }) } };
                const admitWithPat = (nextInput: typeof patInput) => app.inject({ method: "POST",
                    url: "/v1/actions/workflow.run.start/execution-authorization",
                    headers: { authorization: `Bearer ${pat.token}` }, payload: { v: 1, machineId,
                        envelope: { v: 1, requestId: randomUUID(), target: context.externalActionTarget, input: nextInput } } });
                const patIssued = await admitWithPat(patInput);
                expect(patIssued.statusCode, patIssued.payload).toBe(200);
                const patProof = ExternalActionExecutionAuthorizationV1Schema.parse(patIssued.json());
                if ("authentication" in patProof.binding) throw new Error("Expected PAT admission");
                const patContext = { ...context, surface: "api" as const, authority: "account_automation" as const,
                    externalActionExecutionAuthorization: patProof,
                    externalActionCredential: { accountId: patProof.binding.accountId, principalId: patProof.binding.principalId,
                        credentialId: patProof.binding.credentialId, grant: patProof.binding.grant } };
                const admitsBefore = storageResponses.filter(response => response.operation === "admit").length;
                storageAuthorization = patProof;
                expect(await execute({ actionId: "workflow.run.start", input: patInput, context: patContext }))
                    .toMatchObject({ admission: "created", run: { id: patInput.runId, state: "queued" } });
                expect(storageResponses.filter(response => response.operation === "admit")).toHaveLength(admitsBefore + 1);
                const admitted = await db.automationRun.findUniqueOrThrow({ where: { id: patInput.runId } });
                const acceptedPat = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: "plain",
                    envelope: parseWorkflowStoredContentEnvelopeV1(admitted.workflowAcceptedSnapshotEnvelope!),
                    binding: { v: 1, purpose: "accepted_snapshot", accountId: account.id, runId: patInput.runId } });
                expect(acceptedPat).toMatchObject({ kind: "available", content: { authorization: { principal: {
                        kind: "api", accountId: account.id, principalId: account.id, credentialId: pat.tokenId,
                    } } } });

                if (acceptedPat.kind !== "available") throw new Error("Missing accepted token Run");
                const claim = () => claimAutomationRun({ accountId: account.id, machineId,
                    leaseDurationMs: 30_000, scope: "workflow" });
                expect(await claim()).toMatchObject({ run: { id: runId } });
                expect(await claim()).toMatchObject({ run: { id: patInput.runId } });
                const step = buildWorkflowActionContext({ runId: patInput.runId, authorization: acceptedPat.content.authorization });
                const machineLookup = async (targetMachineId: string, effectActionId = "workspace.files.search") => {
                    const path = `/v1/machines/${targetMachineId}`;
                    const request = resolveExternalActionServerRequestHeaders({ context: step, effectActionId,
                        method: "GET", path, serverIdentityId: serverId, daemonToken: token, installationId, privateKey: keyPair.secretKey });
                    if (!request.ok) throw new Error(request.reason);
                    return app.inject({ method: "GET", url: path, headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, ...request.headers } });
                };
                const foreignLookup = await machineLookup(randomUUID());
                expect(foreignLookup.statusCode, foreignLookup.payload).toBe(401);
                const outOfScope = await machineLookup(machineId, "workspace.files.replace.preview");
                expect(outOfScope.statusCode, outOfScope.payload).toBe(401);
                expect(outOfScope.json()).toMatchObject({ error: "invalid_token", authorizationRefusal: "effect_family" });
                const lookup = await machineLookup(machineId);
                expect(lookup.statusCode, lookup.payload).toBe(200);
                const claimed = await db.automationRun.findUniqueOrThrow({ where: { id: patInput.runId } });

                expect(await auth.revokeApiToken({ accountId: account.id, tokenId: pat.tokenId })).toMatchObject({ revoked: true });
                const nextInput = { ...patInput, runId: randomUUID() };
                const storageBeforeRefusal = [...storageResponses];
                const denied = await admitWithPat(nextInput);
                expect(denied.statusCode).toBe(401);
                expect(denied.json()).toMatchObject({ error: "invalid_token" });
                expect(storageResponses).toEqual(storageBeforeRefusal);
                expect(await db.automationRun.findUnique({ where: { id: nextInput.runId } })).toBeNull();
                expect(await db.automationRunAssignment.count({ where: { runId: nextInput.runId } })).toBe(0);
                expect(await db.workflowRunInvocation.count({ where: { runId: nextInput.runId } })).toBe(0);
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: patInput.runId } })).toEqual(claimed);
            }
        } finally { restoreHttp(); await app.close(); }
    });
});
