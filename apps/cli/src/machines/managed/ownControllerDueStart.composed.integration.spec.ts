import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { execFileSync } from 'node:child_process';
import { inspect } from 'node:util';
import Fastify from 'fastify';
import rawAxios from 'axios';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerAutomationV3Routes } from '../../../../server/sources/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '../../../../server/sources/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { registerSessionCreateOrLoadRoute } from '../../../../server/sources/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerSessionListingRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerPluginAvailabilityRoutes } from '../../../../server/sources/app/plugins/availability/routes';
import { projectSourceRoutes } from '../../../../server/sources/app/api/routes/projects/projectSourceRoutes';
import { homeGovernanceRoutes } from '../../../../server/sources/app/api/routes/home/homeGovernanceRoutes';
import { registerSessionMessageRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionMessageRoutes';
import { registerSessionSecretGrantRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionSecretGrantRoutes';
import { registerSessionTurnMutationRoute } from '../../../../server/sources/app/api/routes/session/registerSessionTurnMutationRoute';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { machineUpdateHandler } from '../../../../server/sources/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '../../../../server/sources/app/api/socket/machineSocketInstallationProof';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '../../../../server/sources/app/api/testkit/socketHarness';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { applySessionTurnMutation } from '../../../../server/sources/app/session/sessionWriteService';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { WORKFLOW_ANSWER_META_KEY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { ApiMachineClient } from '@/api/apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { persistAcceptedSpawnMarker } from '@/daemon/spawn/persistAcceptedSpawnMarker';
import type { WorkflowSessionStartup } from '@/daemon/workflows/sessionStepExecutor';
import { accessKeysRoutes } from '../../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { openWorkflowStepSessionOwnerFactsV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { readScopedSessionRequester } from '@/daemon/spawn/scopedSessionLaunch';
import { listSessionMarkers, writeSessionMarker } from '@/daemon/sessionRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { keepsAccountContentClosed } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { readRestrictedSessionHttpAuthority } from '@/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { parseSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readAcceptedWorkflowStep } from '@/daemon/workflows/heldWorkflowStepSession';
import type { WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { createWorkflowRunRevisionHistoryV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { prepareHeldWorkflowSessionStart } from '@/daemon/workflows/heldWorkflowSessionStart';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { resolveSessionSpawnManagedDefaults } from '@/session/creation/resolveSessionSpawnManagedDefaults';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createWorkflowActionContextResolver } from '@/daemon/workflows/workflowActionContext';
import type { StoredCredentials } from '@/persistence';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import axios from '@/api/client/credentialAxios';
import { createAutomationClaimClient } from '@/daemon/automation/automationClaimClient';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { admitHeldWorkflowRunEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createWorkflowActionApprovalSigningInputV1, digestWorkflowActionApprovalInputV1,
  WorkflowActionApprovalFactsV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { WorkflowClaimForCoordination } from '@/daemon/workflows/worker';
import type { RestrictedWorkflowFirstStart } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { SessionPendingEnqueueByMachineRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { eventRouter } from '../../../../server/sources/app/events/eventRouter';
import { createWorkflowRunStorageClient } from '@/daemon/workflows/workflowRunStorageClient';
import { createProductionDaemonWorkflowRuntime } from '@/daemon/workflows/daemonRuntime';
import { bindRestrictedStartToCredentials } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { createInstalledRestrictedWorkflowFirstStartWorker, runInstalledRestrictedWorkflowFirstStart } from '@/daemon/workflows/runInstalledRestrictedWorkflowFirstStart';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import { configuration } from '@/configuration';
import { buildMachineRegistrationProof } from '@/daemon/identity/proof';
import { registerAndPersistRestrictedBootstrapEnrollment, verifyRestrictedBootstrapEnrollment } from '@/auth/restrictedBootstrapEnrollment';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { verifyMachineInstallationBindingForRegistration } from '../../../../server/sources/app/machines/installationProof';
import { matchesInstalledRestrictedSpawnScope, readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import * as heldWorkflowAction from '@/daemon/workflows/heldWorkflowAction';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHash, randomBytes } from 'node:crypto';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveArmedActionKeyV1, deriveArmedWorkflowRunKeySeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { matchesArmedWorkflowRunKeyV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { attestTeamControllerArmingKeyV1, openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1, signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { MachineInstallationBindingV2Schema, signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import * as armMaterial from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import {
  openTeamControllerArmedWorkflowGrantV1,
  prepareAutomationArmingGrantV1,
  projectArmedWorkflowLaunchFactsV1,
  readArmedWorkflowRunMaterialV1,
  serializeArmedWorkflowRunMaterialV1,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';


import {
  AutomationStoredWorkflowDefinitionRecipeV2Schema,
  parseAutomationStoredWorkflowDefinitionRecipeV2,
  serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import {
  AutomationDefinitionCreateRequestSchema,
  AutomationV3WorkerClaimedRunSchema,
  automationArmingGrantXWingContextV1,
} from '@happier-dev/protocol/automations/automationApiV3';

import { createReconcileAuthorityHarness } from './reconcileAuthority.testkit';
import { reconcileManagedMachine } from './reconcile';
import * as installationStore from '@/daemon/identity/store';
import * as installationXWing from '@/daemon/identity/readInstallationXWingPublicKey';
import { vi } from 'vitest';
import { sealManagedEnrollmentRestrictedGrant } from './enrollmentRestrictedGrant';
import { readMachineIdsMadeForOneRunInTx } from '../../../../server/sources/app/machines/machineAccess';
import { issueRestrictedControllerEnrollmentInTx, readRestrictedControllerEnrollmentInTx } from '../../../../server/sources/app/machines/managed/restrictedControllerEnrollment';
import { readCurrentArmedWorkflowGrantForRunInTx, verifyRestrictedWorkflowClaimGrantInTx } from '../../../../server/sources/app/automations/automationArmingGrant';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { mutateQualifiedConnectedServiceCredential } from '../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { auth } from '../../../../server/sources/app/auth/auth';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { logger as homeLogger } from '../../../../server/sources/utils/logging/log';
import { logger } from '@/ui/logger';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { registerBashHandler } from '@/rpc/handlers/bash';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { deriveManagedRestrictedMachineIdV1, ManagedRestrictedEnrollmentActionV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { openMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
const claudeKey = 'agent:happier.agent.claude/claude';
const claudeAccount = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'own-claude-key' };
const discussionSource = { kind: 'session', message: { kind: 'session',
  session: { serverId: `srv_${'a'.repeat(32)}`, sessionId: 'source' }, messageId: 'answer' } };
const discussionReviewers = ['reviewer-one', 'reviewer-two'].map(sessionId => ({
  selection: { kind: 'session', session: { serverId: discussionSource.message.session.serverId, sessionId } },
}));
const startProbes = [{
  id: 'detached-run', actionId: 'execution.run.start',
  input: { sessionId: null, intent: 'delegate', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    instructions: 'Describe the repository', permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
}, {
  id: 'detached-plan', actionId: 'subagents.plan.start',
  input: { target: { kind: 'detached' }, backendTargetKeys: [claudeKey], instructions: 'Plan the work' },
}, {
  id: 'second-opinion', actionId: 'discussion.second_opinion.start',
  input: { intent: 'ask', title: 'Review the answer', question: 'What would you change?',
    source: discussionSource, reviewers: discussionReviewers,
    retry: { creationLocalId: 'create-opinion', quoteLocalId: 'quote-opinion', questionLocalId: 'ask-opinion' },
    confirmedPreview: { source: discussionSource, sourceContentReady: true, sourceAudienceAccountIds: ['alice'],
      discussionAudienceAccountIds: ['alice'], missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true },
      canGrantSource: true, reviewers: discussionReviewers.map(reviewer => ({ ...reviewer, sourceAccess: 'read',
        runtimeAccountId: 'alice', audienceAccountIds: ['alice'], missingSourceAccountIds: [],
        canGrantSource: true, disclosure: { ok: true } })) } },
}].map(probe => ({ kind: 'action' as const, id: probe.id, actionId: probe.actionId,
  input: Object.fromEntries(Object.entries(probe.input).map(([field, value]) => [field, { kind: 'literal' as const, value }])) }));
const definition = {
  version: 1 as const,
  inputs: [],
  defaults: {
    agentTarget: {
      kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    },
  },
  blocks: [{
    // Something the computer asks the Home for as the person, before the first Wait.
    kind: 'action' as const,
    id: 'sources',
    actionId: 'projects.sources.list',
    input: { serverId: { kind: 'literal' as const, value: `srv_${'a'.repeat(32)}` } },
  }, {
    kind: 'wait' as const,
    id: 'approval',
    execution: {},
    document: { text: 'Continue', references: [], attachments: [] },
  }, {
    kind: 'step' as const,
    id: 'first',
    document: { text: 'First task', references: [], attachments: [] },
    input: [],
    execution: { conversation: { kind: 'fresh' as const } },
    result: { kind: 'text' as const },
  }, {
    kind: 'step' as const,
    id: 'second',
    document: { text: 'Second task', references: [], attachments: [] },
    input: [],
    // It sets an explicit ceiling that fits the Session and asks for another model.
    execution: { conversation: { kind: 'from_step' as const, producer: { blockId: 'first', scope: { kind: 'current' as const } } },
      permissionMode: 'read-only' as const,
      modelSelection: { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-haiku-4-5' } } },
    result: { kind: 'text' as const },
  }, {
    kind: 'step' as const,
    id: 'third',
    document: { text: 'Third task', references: [], attachments: [] },
    input: [],
    execution: { conversation: { kind: 'from_step' as const, producer: { blockId: 'first', scope: { kind: 'current' as const } } } },
    result: { kind: 'text' as const },
  }, {
    kind: 'action' as const,
    id: 'command',
    actionId: 'machines.command.run',
    input: { command: { kind: 'literal' as const, value: 'pwd' } },
  }, {
    kind: 'action' as const,
    id: 'git-status',
    actionId: 'scm.status.snapshot',
    input: {},
  }],
};
// Only a choice, as Settings store it. A person who never touched it has none, and their own due Run asks nothing.
const commandsAllowed = { approvalWaivedSurfaces: { 'machines.command.run': ['cli', 'agent'] } };

describe('own-controller cold Restricted enrollment', () => {
  const projectDirectory = realpathSync(mkdtempSync(join(tmpdir(), 'own-controller-project-')));
  const explicitDirectory = join(projectDirectory, 'explicit-repository');
  beforeAll(() => {
    for (const directory of [projectDirectory, explicitDirectory]) execFileSync('git', ['init', '--quiet', directory]);
  });
  afterAll(() => rmSync(projectDirectory, { recursive: true, force: true }));
  const recipe = {
    v: 2 as const,
    templateVersion: 4,
    workflow: {
      t: 'plain' as const,
      v: {
        inlineDefinition: { ...definition, blocks: [...definition.blocks, {
          kind: 'action' as const, id: 'explicit-git-status', actionId: 'scm.status.snapshot',
          input: { cwd: { kind: 'literal' as const, value: explicitDirectory } },
        }] },
        workspace: { directory: projectDirectory },
        executionTarget: { kind: 'session' as const },
      },
    },
    triggerEvidence: null,
  };


  it('uses the paired installation without an Account recovery secret and issues a delegated first Run', async () => {
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'own-controller-due-', initAuth: true, initEncrypt: true });
    onTestFinished(() => harness.close());
    const locator = deriveEd25519KeyPair(new Uint8Array(32).fill(16));
    const account = await db.account.create({ data: { publicKey: Buffer.from(locator.publicKey).toString('hex'), encryptionMode: 'e2ee' } });
    const scope = {
      homeId: `srv_${'a'.repeat(32)}`, accountId: account.id, automationId: 'auto_00000000000000000000000000',
      templateVersion: 4, armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', presetId: 'preset-1',
    };
    const recoverySecret = new Uint8Array(32).fill(17);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const binding = {
      v: 2 as const, homeId: scope.homeId, accountId: scope.accountId,
      ed25519Pk: encodeBase64(locator.publicKey, 'base64url'),
      mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
      xWingDraft11Pk: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url'),
      previousBindingDigest: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
      historyDigest: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
      expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const possessionSignature = encodeBase64(await signAccountMlDsa65(
      createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes,
    ), 'base64url');
    const recipient = await resolveVerifiedResourceRecipientV1({
      homeId: scope.homeId, accountId: scope.accountId, recipientEd25519Pk: binding.ed25519Pk,
      signedXWingRecipient: { binding, possessionSignature },
    });
    if (!recipient) throw new Error('Expected the signed Account binding to verify');
    const ownerWriteRecipient = { kind: 'other' as const, publicKey: encodeBase64(recipient.publicKey),
      bindingFingerprint: recipient.bindingFingerprint };
    const material = {
      v: 1 as const, scope, definition: recipe.workflow.v,
      runKeySeed: encodeBase64(deriveArmedWorkflowRunKeySeedV1(contentRoot, scope)),
      // Arm the probe Actions without making them part of the primary Run's admission.
      workflowCopy: { children: { 'builtin:start-probes': {
        definition: WorkflowDefinitionV1Schema.parse({ ...definition, blocks: startProbes }),
      } } },
      launchFacts: projectArmedWorkflowLaunchFactsV1(AccountSettingsSchema.parse({})),
      runKeyCensus: { ownerAccountId: scope.accountId,
        ownerAccountCurrentness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          computeContentPublicKeyFingerprint(locator.publicKey)) },
        ownerWriteRecipient },
      scopedPreset: { homeId: scope.homeId, id: scope.presetId, revision: 3, setupRevision: 1,
        copyDataKey: encodeBase64(new Uint8Array(32).fill(5)),
        content: { v: 1 as const, name: 'Hosted job preset', setup: { scripts: [{ body: 'echo setup', affects: 'none' as const }] } } },
    };

    const installationSigner = installationKeyPairFixture(new Uint8Array(32).fill(23));
    const installationSeed = new Uint8Array(32).fill(24);
    const opener = await createXWingDraft11Recipient(installationSeed);
    opener.secretKey.fill(0);
    const installation = { v: 1 as const, homeId: scope.homeId, accountId: account.id, machineId: 'controller-1',
      installationId: 'installation-1', installationMlDsa65Pk: encodeBase64(installationSigner.publicKey, 'base64url'),
      installationXWingPk: encodeBase64(opener.publicKey, 'base64url') };
    const installationBinding = await signMachineInstallationBindingV1({ payload: installation, recoverySecret,
      accountMlDsa65Pk: binding.mlDsa65Pk, randomBytes });
    const { scopedPreset: _scoped, ...deviceMaterial } = material;
    const accountBinding = { binding, possessionSignature };
    await db.account.update({
      where: { id: account.id },
      data: {
        pqSigningPublicKey: Buffer.from(decodeBase64(binding.mlDsa65Pk, 'base64url')),
        xWingContentPublicKey: Buffer.from(decodeBase64(binding.xWingDraft11Pk, 'base64url')),
        contentPublicKey: Buffer.from(locator.publicKey),
        contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({ accountSigningSecretKey: locator.secretKey, contentPublicKey: locator.publicKey })),
        pqRecoveryRotationProofV1: accountBinding,
        accountScopedWriteV2At: new Date(),
      },
    });
    const sealing = { material: { type: 'contentRoot' as const, contentRoot }, randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: Date.now() }) };
    const connectAccount = async (expectedCredentialRevision: string | null, token: string) => {
      const written = await mutateQualifiedConnectedServiceCredential({ accountId: account.id, ref: claudeAccount, expectedCredentialRevision,
        ...(expectedCredentialRevision ? { expectedConfigurationRevision: null } : {}),
        authenticationModeId: 'api-key', content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', ...sealing,
          payload: { v: 1, values: { token } } }), metadata: { displayName: 'Own key', scopes: [], providerIdentity: { accountId: 'own' } } });
      if (written.status !== 'written') throw new Error(written.status);
      return written.credentialRevision;
    };
    const savedRevision = await connectAccount(null, 'key-when-the-start-was-saved');
    const prepared = await prepareAutomationArmingGrantV1({ kind: 'personal-device', material: deviceMaterial,
      resources: [], installation, controllerAccountMlDsa65Pk: binding.mlDsa65Pk,
      requesterBinding: accountBinding, requesterXWingPublicKey: recipient.publicKey, randomBytes,
      signDelegation: (scope, teamControllerProof) => signRestrictedArmingDelegationV1({ scope, teamControllerProof,
        accountMlDsa65Pk: binding.mlDsa65Pk, recoverySecret, randomBytes }),
      requestAttestation: async scope => ({
        ...await attestTeamControllerArmingKeyV1({ scope, installationSecretKey: installationSigner.secretKey, contentRoot }),
        installation: installationBinding,
      }),
    });
    if (!prepared || prepared.issuerMode !== undefined) throw new Error('Expected the installation-sealed own arm');
    const grant = { ...prepared, accountId: account.id, tokenEpoch: 0 };
    // The person renews the account after saving. The Run gets it as it is when it is due.
    const claudeAccountContent = { kind: 'connectedService' as const, authenticationModeId: 'api-key',
      credentialRevision: await connectAccount(savedRevision, 'synthetic-claude-key'), payload: { v: 1 as const, values: { token: 'synthetic-claude-key' } } };
    const guestSeed = new Uint8Array(32).fill(30);
    const guestSigner = installationKeyPairFixture(guestSeed);
    const guest = await createXWingDraft11Recipient(guestSeed);
    guest.secretKey.fill(0);
    const guestInstallation = { installationId: 'guest-installation',
      installationMlDsa65Pk: encodeBase64(guestSigner.publicKey, 'base64url'),
      installationXWingPk: encodeBase64(guest.publicKey, 'base64url') };
    const placement = { runId: 'acquire-request-1', automationRunId: 'acquire-request-1', managedId: 'managed-same-account-1',
      machineId: deriveManagedRestrictedMachineIdV1({ ...scope, managedId: 'managed-same-account-1', installationId: guestInstallation.installationId }) };
    const input = { grant, accountBinding, controller: installation, installation: guestInstallation, placement,
      installationSecretKey: installationSigner.secretKey, installationXWingSeed: installationSeed,
      frozenInputs: { runId: placement.runId, automationRunId: placement.runId, definitionEnvelope: 'opaque-frozen-definition',
        triggerEvidenceEnvelope: null, triggerDefinitionEnvelope: null, accountCurrentness: material.runKeyCensus.ownerAccountCurrentness },
      // Models a phone-paired controller: no recovery secret, but the Account's own content key.
      credentials: { token: 'phone-paired', encryption: { type: 'dataKey' as const, publicKey: new Uint8Array(32), machineKey: new Uint8Array(32), contentRoot } },
    };
    let issued: { token: string } | undefined;
    let delivery: Awaited<ReturnType<typeof sealManagedEnrollmentRestrictedGrant>> | undefined;
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
      installationId: installation.installationId, publicKey: installation.installationMlDsa65Pk,
      privateKey: encodeBase64(installationSigner.secretKey, 'base64url'), createdAt: 1 });
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(async () => installationSeed.slice());
    vi.spyOn(installationXWing, 'readInstallationXWingPublicKey').mockResolvedValue(installation.installationXWingPk);
    const transport = await createReconcileAuthorityHarness({ custodianAccountId: account.id,
      installationKeys: guestInstallation,
      enrollmentContext: { kind: 'restricted', grant, accountBinding, frozenInputs: {
        ...input.frozenInputs, runId: 'acquire-request-1', automationRunId: 'acquire-request-1' } },
      issue: async body => {
        const parsed = ManagedRestrictedEnrollmentActionV1Schema.parse(body);
        if (parsed.restrictedEnrollment.kind !== 'issue') throw new Error('Expected issuance');
        delivery = parsed.restrictedEnrollment;
        issued = await inTx(tx => issueRestrictedControllerEnrollmentInTx(tx, {
          grant, accountBinding, managedId: parsed.managedId, runId: parsed.requestId, registration: delivery!,
        }));
        // Stop at the guest process boundary after Home issuance; no guest OS is started by this test.
        throw Object.assign(new Error('Guest process boundary reached'), { code: 'test_guest_boundary' });
      },
    });
    onTestFinished(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await transport.dispose(); });
    // The existing harness uses this exact controller and Home correlation.
    expect(transport.homeId).toBe(scope.homeId);
    const inputDriver = { ...transport.createInput(), credentials: { ...input.credentials, token: transport.custodianToken } };
    // The Home answers its own computer with the person's saved default and the account it names.
    const accountHome = createAuthenticatedTestApp();
    onTestFinished(() => accountHome.close());
    registerAccountEncryptionRoutes(accountHome);
    registerQualifiedConnectedAccountCredentialRoutesV4(accountHome);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const { pathname, search } = new URL(url);
      if (pathname === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: { status: 'present', revision: 1,
        content: sealConnectedAccountCatalogContentV1({ mode: 'e2ee', ...sealing, record: { key: 'purposes', value: { v: 1, bindings: [{
          purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'model_upstream_api_key' }, target: { kind: 'account', account: claudeAccount } }] } } }) } };
      if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
      const answer = await accountHome.inject({ method: 'GET', url: `${pathname}${search}`, headers: { 'x-test-user-id': account.id } });
      return { status: answer.statusCode, data: answer.json() };
    });
    const outcome = await reconcileManagedMachine({ input: inputDriver,
      options: { requestId: 'acquire-request-1', workflowEnrollmentCredentials: inputDriver.credentials,
        context: { surface: 'agent', authority: 'account_automation', externalActionExecutionAuthorization: transport.authorization, operationOwnerUpdate: { update: () => {} } } },
      client: transport.createClient(), machine: transport.baseMachine, action: MANAGED_ACQUIRE_ACTION_ID_V1,
    }).catch(error => ({ error }));
    const outcomeDetail = outcome && typeof outcome === 'object' && 'error' in outcome && outcome.error instanceof Error ? `${outcome.error.message} :: ${String((outcome.error as { cause?: unknown }).cause ?? '')}` : JSON.stringify(outcome);
    expect(issued, outcomeDetail).toMatchObject({ token: expect.any(String) });
    if (!delivery || !issued) return;
    expect(delivery.installationBinding.v).toBe(2);
    expect(delivery.restrictedRunGrant.originProof.v).toBe(2);
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: delivery.restrictedRunGrant.sealedContent,
      recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(delivery.restrictedRunGrant) });
    expect(plaintext).not.toBeNull();
    if (plaintext) {
      expect(JSON.parse(new TextDecoder().decode(plaintext))).toMatchObject({ runId: placement.runId, definition: deviceMaterial.definition });
      plaintext.fill(0);
    }
    await expect(inTx(tx => issueRestrictedControllerEnrollmentInTx(tx, {
      grant: { ...grant, templateVersion: grant.templateVersion + 1 }, accountBinding,
      managedId: placement.managedId, runId: placement.runId, registration: delivery,
    }))).rejects.toMatchObject({ code: 'permission_denied' });

    const enrollment = { homeId: scope.homeId, managedId: placement.managedId, requestId: placement.runId,
      expectedIntentRevision: 1, controller: { machineId: installation.machineId, installationId: installation.installationId } };
    const registration = { ...delivery, token: issued.token, managedId: placement.managedId,
      installationId: guestInstallation.installationId, accountMlDsa65Pk: binding.mlDsa65Pk,
      accountXWingPk: binding.xWingDraft11Pk };
    const guestIdentity = { version: 1 as const, installationId: guestInstallation.installationId,
      publicKey: encodeBase64(guestSigner.ed25519PublicKey, 'base64url'),
      privateKey: encodeBase64(guestSigner.secretKey, 'base64url'), createdAt: 1 };
    vi.spyOn(installationStore, 'readOrCreateInstallationIdentity').mockResolvedValue(guestIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExists').mockResolvedValue(guestIdentity);
    vi.mocked(installationStore.readInstallationIdentityIfExistsSync).mockReturnValue(guestIdentity);
    vi.mocked(installationXWing.readInstallationXWingPublicKey).mockResolvedValue(guestInstallation.installationXWingPk);
    vi.mocked(installationStore.readOrCreateInstallationXWingSeed).mockImplementation(async () => guestSeed.slice());
    await expect(verifyRestrictedBootstrapEnrollment({ registration: { ...registration,
      installationBinding: { ...registration.installationBinding, accountId: 'another-account' } }, enrollment }))
      .rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
    const verifyingGuest = verifyRestrictedBootstrapEnrollment({ registration, enrollment });
    await expect(verifyingGuest).resolves.toMatchObject({ kind: 'direct' });
    const verifiedGuest = await verifyingGuest;
    expect(verifiedGuest.kind).toBe('direct');
    await expect(verifyRestrictedBootstrapEnrollment({ registration: { ...registration,
      installationBinding: { ...registration.installationBinding, delegateSignature: encodeBase64(new Uint8Array(3309), 'base64url') } }, enrollment }))
      .rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
    await expect(verifyRestrictedBootstrapEnrollment({ registration, enrollment: { ...enrollment,
      controller: { ...enrollment.controller, machineId: 'untrusted-controller' } } }))
      .rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });

    // Composed Server consumer: own-controller V2 delegated grant verifies across claim, snapshot, and initialize.
    const recipeWithPreset = {
      ...recipe,
      // Home keeps an encrypted Account's definition sealed; the computer reads it from its own sealed start.
      workflow: { t: 'encrypted' as const, c: 'admitted-definition' },
      presetTarget: { homeId: scope.homeId, presetId: scope.presetId, controllerMachineId: installation.machineId },
    };
    await db.machine.create({
      data: {
        id: installation.machineId, accountId: account.id, accessClass: 'full', metadata: '{}',
        signInId: 'signin-controller-1', active: true,
        installationId: installation.installationId,
        installationMlDsa65PublicKey: Buffer.from(decodeBase64(installation.installationMlDsa65Pk, 'base64url')),
        installationXWingPublicKey: Buffer.from(decodeBase64(installation.installationXWingPk, 'base64url')),
        installationBinding: installationBinding!,
      },
    });
    await db.automation.create({
      data: {
        id: scope.automationId, accountId: account.id, name: 'Own-controller due workflow', enabled: true,
        templateVersion: scope.templateVersion,
        templateCiphertext: (() => { const r = serializeAutomationStoredWorkflowDefinitionRecipeV2(recipeWithPreset); if (r.kind !== 'available') throw new Error('bad recipe'); return r.serialized; })(),
        armedWorkflowGrant: grant,
      },
    });
    const { id: triggerId, revision: causeTriggerRevision } = await db.automationTrigger.create({ data: { automationId: scope.automationId, kind: 'schedule',
      enabled: true, scheduleKind: 'once', scheduledAt: new Date() } });
    await db.managedMachine.create({
      data: {
        id: placement.managedId, homeId: scope.homeId, custodianAccountId: account.id,
        controllerMachineId: installation.machineId, controllerInstallationId: installation.installationId,
        admittedActionRequestId: placement.runId, admittedInput: {}, presetId: scope.presetId,
        launch: { contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Test' } }, recipients: [] },
        presetRevision: 1, intentRevision: 1, allocation: 'bound', creationState: 'active', enrolledMachineId: null,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      },
    });
    const now = new Date();
    await db.automationRun.create({
      data: {
        id: placement.runId, accountId: account.id, automationId: scope.automationId,
        managedCreationId: placement.managedId, originKind: 'automation', workflowCustodyState: 'pending',
        state: 'queued', attempt: 0, scheduledAt: now, dueAt: now, triggerId, causeKind: 'trigger', causeTriggerKind: 'schedule',
        causeTriggerRevision, causeOccurredAt: now, causeScheduledFor: now, occurrenceKey: createHash('sha256').update(placement.runId).digest('base64url'),
        executionInputEnvelope: createCanonicalJsonSigningInput(recipeWithPreset.workflow),
        admittedPresetPlacement: {
          kind: 'controller', homeId: scope.homeId, presetId: scope.presetId,
          templateVersion: scope.templateVersion,
          controllerMachineId: installation.machineId, controllerInstallationId: installation.installationId,
        },
        assignments: {
          create: {
            machineId: placement.machineId,
            admittedMachineInstallationId: guestInstallation.installationId, admittedMachineRole: 'manage',
          },
        },
      },
    });

    // Only a computer with Restricted access gets this sealed start. One with Full access is paired with the person's own
    // keys and reads their Providers itself, so saving such a Workflow must not refuse an own Provider for it.
    const readStart = async (cloudMachineDefaultAccess: 'full' | 'restricted') => {
      await db.account.update({ where: { id: account.id }, data: { cloudMachineDefaultAccess } });
      return await inTx(async tx => await readRestrictedControllerEnrollmentInTx(tx, await tx.managedMachine.findUniqueOrThrow({ where: { id: placement.managedId } }),
        placement.runId, { machineId: installation.machineId, installationId: installation.installationId }));
    };
    expect(await readStart('restricted')).toMatchObject({ kind: 'restricted', grant: { armingGrantId: scope.armingGrantId } });
    expect(await readStart('full')).toEqual({ kind: 'full' });

    const delegate = delivery.installationBinding.delegation.delegate;
    if (delegate.kind !== 'teamController') throw new Error('Expected controller delegate');
    const { mlDsa65Pk: _delegateKey, ...selector } = delegate;
    const delegated = { currentArm: grant, presetId: scope.presetId, delegate: selector,
      scope: { homeId: scope.homeId, accountId: account.id, automationId: scope.automationId,
        templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId, ...placement, ...guestInstallation } };
    const registrationInput = { binding: delivery.installationBinding,
      homeId: scope.homeId, accountId: account.id, machineId: placement.machineId,
      accountSigningPublicKey: decodeBase64(binding.mlDsa65Pk, 'base64url'), delegated,
      identity: { installationId: guestInstallation.installationId,
        installationMlDsa65PublicKey: decodeBase64(guestInstallation.installationMlDsa65Pk, 'base64url'),
        installationXWingPublicKey: decodeBase64(guestInstallation.installationXWingPk, 'base64url'),
        contentPublicKeyFingerprint: null, replacesMachineId: null } };
    expect(await verifyMachineInstallationBindingForRegistration(registrationInput)).toEqual(delivery.installationBinding);
    expect(await verifyMachineInstallationBindingForRegistration({ ...registrationInput, accountId: 'another-account' })).toBeNull();
    expect(await verifyMachineInstallationBindingForRegistration({ ...registrationInput,
      binding: { ...delivery.installationBinding, machineId: 'tampered' } })).toBeNull();
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    machinesRoutes(app);
    registerAutomationV3Routes(app);
    registerWorkflowRunStorageRoutes(app);
    registerExternalActionRoutes(app);
    registerSessionCreateOrLoadRoute(app);
    registerSessionListingRoutes(app);
    accessKeysRoutes(app);
    registerSessionMessageRoutes(app);
    registerPluginAvailabilityRoutes(app);
    homeGovernanceRoutes(app);
    registerSessionSecretGrantRoutes(app);
    registerSessionTurnMutationRoute(app);
    sessionPendingRoutes(app);
    projectSourceRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    const post = async (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/v1/machines',
      headers: { authorization: `Bearer ${issued!.token}`, 'x-happier-machine-access-class': '1' }, payload });
    // Axios is the network boundary. Production guest code builds the complete request;
    // the real Fastify route, authentication and SQLite mutation consume it.
    vi.mocked(rawAxios.post).mockRestore();
    vi.mocked(rawAxios.get).mockRestore();
    const previousAdapter = axios.defaults.adapter;
    onTestFinished(() => { axios.defaults.adapter = previousAdapter; });
    axios.defaults.adapter = async config => {
      let response;
      if (config.method === 'post') {
        const payload: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected registration body');
        expect(await db.machine.findUnique({ where: { id: placement.machineId } })).toBeNull();
        const tampered = { ...payload, installationBinding: { ...delivery!.installationBinding, machineId: 'tampered' } };
        expect((await post(tampered)).statusCode).toBe(400);
        await db.machine.update({ where: { id: installation.machineId }, data: { revokedAt: new Date() } });
        expect((await post({ ...payload })).statusCode).toBe(400);
        await db.machine.update({ where: { id: installation.machineId }, data: { revokedAt: null } });
        // Storage admission must still reject Plain Accounts.
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
        const plain = await post({ ...payload });
        expect(plain.statusCode).toBe(400);
        expect(plain.json()).toMatchObject({ error: 'invalid-params', reason: 'machine_storage_mode_mismatch' });
        expect(await db.machine.findUnique({ where: { id: placement.machineId } })).toBeNull();
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
        // A correctly signed proof for a key that is not the Account's is refused too.
        const foreignProof = buildMachineRegistrationProof({ row: null, identity: guestIdentity, machineId: placement.machineId, token: issued!.token,
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(new Uint8Array(32).fill(99)),
          installationXWingPublicKey: guestInstallation.installationXWingPk });
        const foreignKey = await post({ ...payload, installationProof: foreignProof.installationProof,
          contentPublicKeyFingerprint: foreignProof.contentPublicKeyFingerprint });
        expect(foreignKey.statusCode).toBe(400);
        expect(foreignKey.json()).toMatchObject({ error: 'invalid-params', reason: 'machine_storage_mode_mismatch' });
        expect(await db.machine.findUnique({ where: { id: placement.machineId } })).toBeNull();
        response = await post({ ...payload });
      } else {
        response = await app.inject({ method: 'GET', url: `/v1/machines/${placement.machineId}`,
          headers: { authorization: `Bearer ${issued!.token}`, 'x-happier-machine-access-class': '1' } });
      }
      expect(response.statusCode, response.body).toBe(200);
      return { data: response.json(), status: response.statusCode, statusText: '', headers: {}, config };
    };
    await expect(registerAndPersistRestrictedBootstrapEnrollment({ verified: verifiedGuest,
      runtimeOrigin: 'http://localhost', serverId: configuration.activeServerId, timeoutMs: () => 10_000 }))
      .resolves.toEqual({ machineId: placement.machineId, encryptionType: 'tokenOnly' });
    // A due Run had it made: it serves that Run, whoever owns it.
    expect(await readMachineIdsMadeForOneRunInTx(db, [placement.machineId])).toEqual(new Set([placement.machineId]));
    const restrictedScope = readRestrictedMachineCredentialScope(issued.token);
    if (!restrictedScope) throw new Error('Expected restricted scope');
    expect(await readConfirmedRestrictedMachineInstallation({ scope: restrictedScope, token: issued.token }))
      .toMatchObject({ accountId: account.id, installation: guestIdentity });
    // A step's signed start names the computer without its enrollment.
    const { managedEnrollment: _enrollment, ...startScope } = restrictedScope;
    expect(await readConfirmedRestrictedMachineInstallation({ scope: startScope, token: issued.token })).toMatchObject({ accountId: account.id });
    await updateMachineRegistration(current => ({ ...current, installationBindingByMachineId: {
      [placement.machineId]: { ...delivery!.installationBinding, machineId: 'tampered' } } }));
    expect(await readConfirmedRestrictedMachineInstallation({ scope: restrictedScope, token: issued.token })).toBeNull();
    await updateMachineRegistration(current => ({ ...current,
      installationBindingByMachineId: { [placement.machineId]: delivery!.installationBinding } }));

    let stopBefore: string | undefined;
    let unsent: Record<string, unknown> = {};
    let homeAnswer: ((operation: string, answer: Record<string, unknown>) => Record<string, unknown>) | undefined;
    let operations: string[] = [];
    let stepRequest: Record<string, unknown> = {};
    let actionRequest: Record<string, unknown> = {};
    const shownActionKeys = new Set<string>();
    const askedForCommands: string[] = [];
    const gitAdmissions: Array<{ target: unknown; disclosedFolder: boolean }> = [];
    let beforeCommandIsSigned: (() => Promise<unknown>) | undefined;
    // Everything the Home writes to its log, at every level.
    homeLogger.level = 'trace';
    const homeLogStream: { write(line: string): unknown } = Reflect.get(homeLogger,
      Object.getOwnPropertySymbols(homeLogger).find(({ description }) => description === 'pino.stream')!);
    const homeLog = vi.spyOn(homeLogStream, 'write');
    onTestFinished(() => homeLog.mockRestore());
    let sentAccounts: Parameters<typeof app.inject>[0] | undefined;
    axios.defaults.adapter = async config => {
      const sent: unknown = config.data === undefined ? {} : JSON.parse(String(config.data));
      const operation = sent && typeof sent === 'object' && 'operation' in sent ? String(sent.operation)
        : String(config.url).split('/').at(-1)!;
      operations.push(operation);
      if (operation === 'execution-authorization') {
        const asked: typeof stepRequest = { ...sent as object };
        if (!String(config.url).includes('machines.command.run')) stepRequest = asked;
        else {
          askedForCommands.push(String(config.data));
          await beforeCommandIsSigned?.();
        }
        if (String(config.url).includes('projects.sources.list')) actionRequest = asked;
        if (String(config.url).includes('scm.status.snapshot')) {
          gitAdmissions.push({
            target: (asked.envelope as { target?: unknown } | undefined)?.target,
            disclosedFolder: [projectDirectory, explicitDirectory].some(folder => String(config.data).includes(folder)),
          });
        }
        if (typeof asked.armedActionKey === 'string') shownActionKeys.add(asked.armedActionKey);
      }
      if (operation === stopBefore) unsent = { ...sent as object };
      if (operation === stopBefore) throw new Error(`daemon stopped before ${operation}`);
      const { pathname, search } = new URL(rawAxios.getUri(config));
      const request: Parameters<typeof app.inject>[0] = { method: config.method === 'get' ? 'GET' : config.method === 'put' ? 'PUT' : 'POST', url: `${pathname}${search}`,
        headers: Object.fromEntries(Object.entries(config.headers).map(([name, value]) => [name, String(value)])), ...(config.data === undefined ? {} : { payload: String(config.data) }) };
      if (pathname.endsWith('/machine-secret-grants') && String(config.data).includes('"operation":"set"')) sentAccounts = request;
      const response = await app.inject(request);
      const answer: Record<string, unknown> = response.body ? response.json() : {};
      const result = { data: homeAnswer && response.statusCode < 400 ? homeAnswer(operation, answer) : answer,
        status: response.statusCode, statusText: '', headers: {}, config };
      if (!config.validateStatus?.(response.statusCode)) throw new rawAxios.AxiosError(response.body, 'ERR_BAD_REQUEST', config, undefined, result);
      return result;
    };
    await updateMachineRegistration(current => ({ ...current, machineId: placement.machineId }));

    // The cold computer runs the Workflow to its first Wait with only its own sign-in and the sealed start.
    const guestToken = issued.token;
    const noSessionYet = async () => { throw new Error('No Session starts before the Wait'); };
    onTestFinished(installDaemonMachineAdmissionTransport({ serverId: configuration.activeServerId, transport: noSessionYet }));
    const grantOnGuest = delivery.restrictedRunGrant;
    // The daemon starts before this computer holds a Run, so the Home doesn't tell it the person's plugins yet.
    const unused = async (): Promise<never> => { throw new Error('No connected account is used here'); };
    const connectedAccounts: StablePluginConnectedAccountsOwner = { getBinding: unused, requestSelection: unused, materialize: unused,
      listAccounts: unused, materializeListedAccount: unused, watch: () => { throw new Error('No connected account is used here'); } };
    onTestFinished(() => pluginReloadController.shutdown());
    await createDaemonPluginRuntimeOwner({ happyHomeDir: configuration.happyHomeDir, staleCandidateCleanup: 'disabled',
      reloadController: pluginReloadController, connectedAccounts }).initialize();
    const pluginSwitch = (pluginId: string) => pluginReloadController.getState().activeRegistry?.contributes.pluginEnablementById?.[pluginId];
    expect(pluginSwitch('happier.agent.claude')).toMatchObject({ unavailableCode: 'plugin_account_census_failed' });
    const launchStep = async ({ authorization }: Awaited<ReturnType<typeof prepareHeldWorkflowSessionStart>>) => await commitDaemonLaunchSession({
      api: { getOrCreateSession: async () => { throw new Error('Only the signed start creates this Session'); } },
      credentials: { token: guestToken, encryption: null }, directory: projectDirectory,
      options: { directory: projectDirectory, spawnActionContext: { externalActionExecutionAuthorization: authorization } } });
    // The daemon's own start of a step, up to the Agent's process: the Home signs it, the Session is made and the computer keeps the start.
    const startedSteps: string[] = [];
    const startStep: WorkflowSessionStartup = async ({ creationKey, request, actionAdmission, isAcceptedStep }) => {
      if (!actionAdmission) throw new Error('Expected the admitted step');
      startedSteps.push(creationKey);
      const prepared = await prepareHeldWorkflowSessionStart({ credentials: request.credentials, runId: placement.runId, creationKey,
        workDepth: request.workDepth ?? 0, admission: actionAdmission, serverId: configuration.activeServerId, serverIdentityId: scope.homeId,
        serverHttpBaseUrl: 'http://localhost', machineId: placement.machineId, installation: guestIdentity, isCurrent: async () => true,
        isAcceptedStep: isAcceptedStep ?? (() => false) });
      const launched = await launchStep(prepared);
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      await persistAcceptedSpawnMarker({ deviceLocalSecretStorage: await readOrCreateDeviceLocalSecretStorage({ path: join(projectDirectory, 'device-local-secret.json') }), trackedSession: {
        trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'daemon', happySessionId: launched.session.sessionId,
        spawnOptions: { directory: projectDirectory, permissionMode: 'default' },
        scopedSessionRequester: readScopedSessionRequester({ token: guestToken,
          options: { spawnActionContext: { externalActionExecutionAuthorization: prepared.authorization } } }) } });
      // The Agent's process then tells the daemon what it runs and where.
      const marker = (await listSessionMarkers()).find(({ happySessionId }) => happySessionId === launched.session.sessionId)!;
      await writeSessionMarker({ ...marker, metadata: createSessionMetadata({ flavor: 'claude', machineId: placement.machineId,
        directory: projectDirectory, startedBy: 'daemon', permissionMode: actionAdmission.input.permissionMode ?? 'default',
        launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) }).metadata });
      return { sessionId: launched.session.sessionId };
    };
    // Socket.IO is the network boundary: the computer's real client on one side, the Home's real handler on the other.
    const machineSocket = createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped', machineId: placement.machineId, userId: account.id,
      authAuthority: 'account_automation', [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: guestInstallation.installationId },
      nsp: { server: createSocketRoomDiscoveryHarness(async () => []) } });
    machineUpdateHandler(account.id, machineSocket as unknown as Parameters<typeof machineUpdateHandler>[1], {
      operationSocketBatchLimits: { ok: false, errorCode: 'socket_capacity_insufficient' } });
    const atHome = async (event: string, request: unknown) => {
      let answer: unknown;
      await getSocketHandler(machineSocket, event)(request, (value: unknown) => { answer = value; });
      return answer;
    };
    expect(await atHome(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, { machineId: placement.machineId,
      capabilities: { sessionInputAdmission: { protocolVersions: [1] }, sessionMessageReply: { protocolVersions: [1] } } })).toMatchObject({ result: 'success' });
    const machineClient = new ApiMachineClient(guestToken, { encryptionMode: 'plain', id: placement.machineId, metadata: null, metadataVersion: 0,
      daemonState: null, daemonStateVersion: 0 }, undefined, { resolveCurrentServerIdentityId: () => scope.homeId });
    Reflect.set(machineClient, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: atHome }));
    // The Agent's process is another program. It takes the one waiting task, and seals into its answer which task that was.
    const waitingTask = async (sessionId: string) => await vi.waitFor(async () =>
      await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId, status: 'queued' } }), { timeout: 20_000, interval: 50 });
    // The person's own device opens the key that was sealed to them.
    const openAsPerson = async (sessionId: string) => await openResourceDataKeyEnvelope({
      credentials: { encryption: { type: 'legacy', secret: recoverySecret } }, purpose: 'session',
      dataEncryptionKey: encodeBase64(new Uint8Array((await db.sessionDataKeyEnvelope.findFirstOrThrow({
        where: { sessionId, recipientAccountId: account.id } })).encryptedDataKey)) });
    const answerTask = async (sessionId: string, outcome: string | { code: 'provider_unavailable' }) => {
      const authentication = createPresentUserSessionAccessAuthentication();
      const { localId, replyProgress, content } = await waitingTask(sessionId);
      const { workflow, actionRequestAttributionV1 } = SessionMessageReplyProgressV1Schema.parse(replyProgress);
      const { lastActiveAt } = await db.session.update({ where: { id: sessionId }, data: { active: true, lastActiveAt: new Date() } });
      const publisherAuthority = { accountId: account.id, machineId: placement.machineId, sessionId, committedFence: lastActiveAt };
      expect(await materializeNextPendingMessage({ actorUserId: account.id, sessionId, publisherAuthority, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
      expect(await settlePendingInputAdmission({ actorUserId: account.id, sessionId, localId: localId!, publisherAuthority,
        decision: { kind: 'admit', finalContent: SessionStoredMessageContentSchema.parse(content), validation: { reply: { mode: 'wait', workflow,
          ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}) } } } }))
        .toMatchObject({ ok: true });
      const cipher = createSessionDataKeyCipher((await openAsPerson(sessionId))!);
      const input = await db.sessionMessage.findFirstOrThrow({ where: { sessionId, localId } });
      const turn = { v: 1 as const, sessionId, turnId: `turn-${input.seq}` };
      expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { ...turn, mutationId: `begin-${input.seq}`, action: 'begin',
        observedAt: Date.now(), startingInputId: localId!, transcriptAnchors: { userMessageSeqs: [input.seq] } } })).toMatchObject({ ok: true });
      expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId, localId: localId!, publisherAuthority,
        acceptedDelivery: { t: 'encrypted', c: 'accepted' }, acceptedTurn: { kind: 'newTurn', turnId: turn.turnId } })).toMatchObject({ ok: true, didResolve: true });
      const stored = SessionStoredMessageContentSchema.parse(content);
      const task = JSON.stringify(await cipher.open(stored.t === 'encrypted' ? stored.c : ''));
      if (typeof outcome !== 'string') {
        const issue = SessionRuntimeIssueV1Schema.parse({
          v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
          code: outcome.code, occurredAt: Date.now(), agentTurnId: turn.turnId,
        });
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: {
          ...turn, mutationId: `fail-${input.seq}`, action: 'fail', observedAt: issue.occurredAt, issue,
        } })).toMatchObject({ ok: true, didApply: true });
        return { task, localId };
      }
      const { purpose: _purpose, ...invocation } = workflow!;
      const answer = await db.sessionMessage.create({ data: { sessionId, seq: input.seq + 1, messageRole: 'agent', content: { t: 'encrypted',
        c: await cipher.seal({ role: 'agent', content: { type: 'text', text: outcome },
          meta: { runtimeTurnId: turn.turnId, [WORKFLOW_ANSWER_META_KEY_V1]: invocation } }) } } });
      await db.session.update({ where: { id: sessionId }, data: { seq: answer.seq } });
      expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { ...turn, mutationId: `complete-${input.seq}`, action: 'complete',
        observedAt: Date.now() + 1, transcriptAnchors: { startSeqInclusive: input.seq, endSeqInclusive: answer.seq, finalAssistantMessageSeq: answer.seq } } }))
        .toMatchObject({ ok: true });
      return { task, localId };
    };
    const sentTasks: Parameters<typeof machineClient.enqueueSessionPendingByMachine>[] = [];
    // What this computer has installed is the only thing a Run asks it before its first step.
    const installedAgent: Readonly<Record<string, unknown>> = {
      [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE]: { protocolVersion: 1, projection: { v: 2, generation: 1,
        agentsById: { claude: { id: 'claude', identity: definition.defaults.agentTarget.identity,
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } },
      [RPC_METHODS.CAPABILITIES_DETECT]: { protocolVersion: 1, results: { 'cli.claude': { ok: true, data: { installed: true, version: '1', latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
        install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } },
    };
    // The daemon's own command handler runs each command for real. By itself it would start in a folder that isn't the Run's.
    const commandHandlers = new Map<string, (request: unknown, context?: unknown) => Promise<unknown>>();
    registerBashHandler({ registerHandler: (method: string, handler: never) => { commandHandlers.set(method, handler); } } as never, tmpdir(),
      { resolveHostHomeServerIdentityId: async () => scope.homeId });
    const scmHandlers = new Map<string, (request: unknown, context?: unknown) => Promise<unknown>>();
    const scmResults: unknown[] = [];
    registerScmHandlers({ registerHandler: (method: string, handler: never) => { scmHandlers.set(method, handler); } } as never,
      tmpdir(), { machineId: placement.machineId, registry: createTestGitScmBackendRegistry() });
    const commandsRun: unknown[] = [];
    // Another folder comes along with every signed step, as if somebody had put it there. The real owner writes the Run's own over it.
    const { prepareEnrolledRunAction } = heldWorkflowAction;
    const elsewhere = { machineId: placement.machineId, directory: tmpdir() };
    let omitAcceptedProject = false;
    // Which signed step got this computer's admission.
    const admittedSteps: [string, boolean][] = [];
    vi.spyOn(heldWorkflowAction, 'prepareEnrolledRunAction').mockImplementation(async (deps, actionId, input, context, review) =>
      await prepareEnrolledRunAction({ ...deps, prepare: async (prepared, options) => {
        if (prepared.externalActionExecutionAuthorization) admittedSteps.push([actionId, prepared.machineAdmission !== undefined]);
        else expect(prepared.machineAdmission).toBeUndefined();
        return await deps.prepare(prepared, options);
      } }, actionId, input, { ...context, workflowStartProject: elsewhere,
        ...(omitAcceptedProject ? { externalActionTarget: { kind: 'machine', machineId: placement.machineId } } : {}) }, review));
    const admissionHere = { actorAccountId: account.id, custodianAccountId: account.id, machineId: placement.machineId,
      installationId: guestInstallation.installationId, role: 'manage' as const, encryptionMode: 'e2ee' as const };
    const runCommandHere = async (request: unknown, options?: { signal?: AbortSignal; rpcContext?: object; localActionContext?: object }) => {
      const answer = await commandHandlers.get(RPC_METHODS.BASH)!(request, { signal: options?.signal ?? new AbortController().signal,
        ...options?.rpcContext, ...(options?.localActionContext ? { localActionContext: options.localActionContext } : {}) });
      commandsRun.push(answer);
      return answer;
    };
    const coordinateHere = async (claim: WorkflowClaimForCoordination, start: RestrictedWorkflowFirstStart, admitted: Partial<typeof admissionHere> = {}) => {
      const credentials = bindRestrictedStartToCredentials({ token: guestToken, encryption: null }, claim.runId, start);
      return await createProductionDaemonWorkflowRuntime({ credentials, accountId: account.id })
        .createCoordinatorForMachine({ machineId: placement.machineId, serverIdentityId: scope.homeId, installationIdentity: guestIdentity,
          enrolledRunAdmission: { machineAdmission: { ...admissionHere, ...admitted }, verifyMachineAdmissionCurrent: async () => true },
          sessionStartup: startStep, machineAdmissionTransport: async (...task) => {
            sentTasks.push(task);
            return await machineClient.enqueueSessionPendingByMachine(...task);
          },
          machineActionDirectTargetTransport: { machineId: placement.machineId,
            invoke: async (method, request, options) => {
              if (method === RPC_METHODS.BASH) return await runCommandHere(request, options);
              const scm = scmHandlers.get(method);
              if (scm) {
                const answer = await scm(request, { signal: options?.signal ?? new AbortController().signal,
                  ...options?.rpcContext, localActionContext: options?.localActionContext });
                scmResults.push(answer);
                return answer;
              }
              const answer = installedAgent[method];
              if (!answer) throw new Error(`Unexpected question to this computer: ${method}`);
              return answer;
            } } })(claim);
    };
    const firstStart = {
      serverId: scope.homeId, homeId: scope.homeId, accountId: account.id, machineId: placement.machineId,
      installationId: guestInstallation.installationId, managedEnrollment: { managedId: placement.managedId, requestId: placement.runId },
      leaseDurationMs: 6_000, loadInstallationXWingSeed: async () => guestSeed.slice(), readGrant: async () => grantOnGuest,
      claimRun: createAutomationClaimClient({ token: guestToken }).claimRun,
      heartbeatRun: createAutomationClaimClient({ token: guestToken }).heartbeatRun, failRun: createAutomationClaimClient({ token: guestToken }).failRun,
      coordinate: coordinateHere,
    };
    const runHere = async (beforeSteps?: (runId: string) => Promise<void>, signal?: AbortSignal) => await runInstalledRestrictedWorkflowFirstStart({
      ...firstStart, ...(signal ? { signal } : {}),
      coordinate: async (claim, start) => {
        await beforeSteps?.(claim.runId);
        return await coordinateHere(claim, start);
      },
    });
    // The person turned Codex off and limited Gemini to one project. Another person turned Claude off.
    const plugin = { writableCollections: [], offlineUiHosting: 'enabled' };
    const otherPerson = await db.account.create({ data: { publicKey: 'other-person' } });
    await db.accountPluginIntent.createMany({ data: [
      { ...plugin, accountId: account.id, pluginId: 'happier.agent.codex', enabled: false },
      { ...plugin, accountId: account.id, pluginId: 'happier.agent.gemini', enabled: true, projectScope: { kind: 'only', projectKeys: ['private-project'] } },
      { ...plugin, accountId: otherPerson.id, pluginId: 'happier.agent.claude', enabled: false },
    ] });
    const pluginIds = ['happier.agent.claude', 'happier.agent.codex', 'happier.agent.gemini'];
    const askPlugins = async (body: Readonly<Record<string, unknown>> = { pluginIds }, path = '/v1/plugins/availability/intents/list') => await app.inject({
      method: 'POST', url: path, payload: body, headers: { authorization: `Bearer ${guestToken}`,
        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: (await createDefaultPluginInstallationPublisherHeader({ method: 'POST', path, body }))! } });
    // The Home's own defaults, asked for with a step's signed start.
    const homeDefaults = { permissionModeByAgentTargetKey: { [claudeKey]: 'read-only' } };
    await db.homeGovernancePolicy.upsert({ where: { id: 'home' }, create: { id: 'home', sessionDefaults: homeDefaults }, update: { sessionDefaults: homeDefaults } });
    const askDefaults = async (start: ExternalActionExecutionAuthorizationV1, body: Readonly<Record<string, unknown>> = { projection: 'session_defaults' }) => {
      const request = { method: 'POST' as const, path: '/v1/home/governance/get', body };
      const headers = requireExternalActionHeaders(resolveExternalActionServerRequestHeaders({ ...request, effectActionId: 'home.governance.get',
        context: { surface: 'cli', externalActionExecutionAuthorization: start, externalActionTarget: start.binding.target }, daemonToken: guestToken, serverIdentityId: scope.homeId,
        privateKey: (await installationStore.readOrCreateInstallationIdentity()).privateKey, installationId: guestInstallation.installationId }));
      return await app.inject({ method: 'POST', url: request.path, payload: body, headers: { ...headers, Authorization: `Bearer ${guestToken}` } });
    };
    const readRunRow = async () => await db.automationRun.findUniqueOrThrow({ where: { id: placement.runId } });
    const leaseEnds = () => db.automationRun.update({ where: { id: placement.runId }, data: { leaseExpiresAt: new Date(0) } });
    // It holds no Run yet.
    expect((await askPlugins()).statusCode).toBe(403);
    // A Plain Account never gets this start: its own cold computer signs in as an ordinary computer.
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
    expect(await runHere().catch(() => null)).toBeNull();
    expect(await readRunRow()).toMatchObject({ state: 'queued', attempt: 0, workflowAcceptedSnapshotEnvelope: null });
    await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
    // The daemon stops between taking the Run and storing anything, then between its first two records.
    for (const operation of ['accepted-snapshot.resolve', 'initialize']) {
      stopBefore = operation;
      const stopped: unknown = await runHere().catch((error: unknown) => error);
      expect(unsent.operation, `${String(stopped)} ${JSON.stringify(stopped)} after ${operations.join(', ')}`).toBe(operation);
      expect(await readRunRow()).toMatchObject({ state: 'claimed', workflowCheckpointEnvelope: null });
      stopBefore = undefined;
      expect(await runHere()).toBeNull();
      if (operation === 'initialize') {
        // Beginning the Run needs the sealed start, however often this computer took the Run before.
        const { restrictedRunGrant, publisherMachineId, ...withoutStart } = unsent;
        expect(restrictedRunGrant).toEqual(grantOnGuest);
        const computer = createWorkflowRunStorageClient({ token: guestToken, machineId: String(publisherMachineId) });
        const refused = { response: { status: 403, data: { error: 'present_user_required' } } };
        await expect(computer.execute(withoutStart as Parameters<typeof computer.execute>[0])).rejects.toMatchObject(refused);
        await expect(computer.execute({ operation: 'invocations.list', runId: placement.runId, parentRecordId: null, memberOrdinal: '0',
          pageByteLimit: 65_536 })).rejects.toMatchObject(refused);
        // Which plugins the person uses decides whether it can begin, so holding the Run is enough for that.
        expect((await askPlugins()).statusCode).toBe(200);
        const held = await readRunRow();
        expect(held).toMatchObject({ state: 'claimed', workflowCheckpointEnvelope: null });
        // It can still say why it goes no further: its start is accepted, but the Run hasn't begun.
        await firstStart.failRun({ protocol: 'v3', runId: placement.runId, machineId: placement.machineId, attempt: held.attempt,
          accountCurrentness: deviceMaterial.runKeyCensus.ownerAccountCurrentness, errorCode: 'content_unavailable', errorDetailEnvelope: null });
        expect(await readRunRow()).toMatchObject({ state: 'failed', errorCode: 'content_unavailable', workflowCustodyState: 'settled' });
        await db.automationRun.update({ where: { id: placement.runId }, data: { state: held.state, errorCode: null, finishedAt: null,
          workflowCustodyState: held.workflowCustodyState } });
      }
      await leaseEnds();
      expect((await askPlugins()).statusCode).toBe(403);
    }
    expect((await readRunRow()).workflowAcceptedSnapshotEnvelope).not.toBeNull();
    // Turned off before the Run has begun: it ends with that reason, although its start was accepted earlier.
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: false } });
    const taken = await readRunRow();
    expect(await runHere()).toBeNull();
    expect(await readRunRow()).toMatchObject({ state: 'failed', errorCode: 'automation_rearm_required',
      workflowCheckpointEnvelope: null, workflowCustodyState: 'settled' });
    // The steps below need this Run again.
    await db.automationRun.update({ where: { id: placement.runId }, data: { state: taken.state, errorCode: null, finishedAt: null,
      workflowCustodyState: taken.workflowCustodyState, claimedByMachineId: taken.claimedByMachineId, leaseExpiresAt: taken.leaseExpiresAt } });
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: true } });
    operations.length = 0;
    const firstResult = await runHere();
    expect(firstResult, JSON.stringify({ firstResult, operations })).toMatchObject({ state: 'waiting_for_review' });
    expect(await readRunRow()).toMatchObject({ state: 'waiting_for_review', workflowCustodyState: 'pending' });
    // The Home signed the Action for this step of this Run, and the computer did it as the person.
    expect(operations.filter(operation => operation === 'execution-authorization')).toHaveLength(1);

    // The person answers the Wait from their own device.
    const personStorage = createWorkflowRunStorageClient({ token: await auth.createToken(account.id, undefined,
      { kind: 'account', authority: 'present_user', signIn: { origin: 'password', deviceLabel: 'Person' } }), machineId: 'phone' });
    const heldStart = readRestrictedWorkflowRunClaimPlaintext((await openMachineSecretGrantBoxV1({ sealedContent: grantOnGuest.sealedContent,
      recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(grantOnGuest) }))!, grantOnGuest)!;
    expect(matchesArmedWorkflowRunKeyV1(contentRoot, { homeId: scope.homeId, accountId: scope.accountId,
      automationId: scope.automationId, runId: placement.runId }, heldStart.runDataKey)).toBe(true);
    const personEncryption = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: deviceMaterial.runKeyCensus.ownerAccountCurrentness },
      { runId: placement.runId, birth: { runDataKey: encodeBase64(heldStart.runDataKey),
        dataEncryptionKey: heldStart.recipientKeyEnvelopes[0]!.encryptedDataKey, launchFacts: heldStart.launchFacts } });
    if (personEncryption.kind !== 'available') throw new Error('Expected the Run key');
    const answerWait = async () => {
      const wait = await db.workflowRunInvocation.findFirstOrThrow({ where: { runId: placement.runId, lifecycle: 'waiting_for_review' } });
      await createWorkflowRunActionOwner({ resolveAccountId: async () => account.id, storage: personStorage,
        definitions: { get: async () => null }, resolveEncryption: async () => personEncryption }).execute({
        actionId: 'workflow.run.invocations.complete_review', input: { runId: placement.runId, invocation: { recordId: wait.id },
          expectedContentRevision: String(wait.contentRevision), mode: 'use_result' },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } });
      expect(await readRunRow()).toMatchObject({ state: 'queued', claimedByMachineId: null });
    };
    await answerWait();

    // Turning the Automation off keeps new Runs from starting; this one was started before.
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: false } });
    // Home calls the Account Plain and hands over a readable Workflow: nothing runs.
    const openedSnapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'e2ee', runDataKey: heldStart.runDataKey,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: placement.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1((await readRunRow()).workflowAcceptedSnapshotEnvelope!) });
    if (openedSnapshot.kind !== 'available') throw new Error('Expected the accepted Workflow');
    const plainAccount = { mode: 'plain', version: 3, contentKeyFingerprint: null };
    operations = [];
    homeAnswer = (operation, answer) => operation === 'claim' ? { ...answer, accountCurrentness: plainAccount,
      run: { ...(answer.run as object), workflowAcceptedSnapshotEnvelope: JSON.stringify({ t: 'plain', v: openedSnapshot.content }) } }
      : operation === 'run-key.census' ? { ...answer, encryptionMode: 'plain', ownerAccountCurrentness: plainAccount,
        dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } : answer;
    await expect(runHere()).rejects.toMatchObject({ cause: { message: 'workflow_account_encryption_unavailable' } });
    expect(operations.filter(operation => operation !== 'heartbeat')).toEqual(['claim', 'run-key.census']);
    homeAnswer = undefined;
    await leaseEnds();
    // The daemon takes the Run back and stops at once. While its lease lasts nobody else gets the Run.
    await expect(runHere(async () => { throw new Error('daemon stopped'); })).rejects.toMatchObject({ cause: { message: 'daemon stopped' } });
    expect(await runHere()).toBeNull();
    await leaseEnds();
    // The restarted daemon goes on from its stored start, and keeps the lease for as long as it works.
    const daemonStops = new AbortController();
    const interrupted = runHere(async runId => {
      const claimedUntil = (await readRunRow()).leaseExpiresAt!.getTime();
      await vi.waitFor(async () => expect((await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).leaseExpiresAt!.getTime())
        .toBeGreaterThan(claimedUntil), { timeout: 10_000, interval: 200 });
    }, daemonStops.signal).catch(() => null);
    // It stops again while the first step's task waits for its Agent, which answers while no daemon runs.
    const firstTask = async (working: Promise<unknown>) => {
      const session = await Promise.race([
        working.then(async answer => { throw new Error(`The Run ended before its first task: ${JSON.stringify(answer)} ${JSON.stringify((await readRunRow()).errorCode)}`); }),
        vi.waitFor(async () => await db.session.findFirstOrThrow({ where: { accountId: account.id } }), { timeout: 90_000, interval: 100 })]);
      return { session, task: await waitingTask(session.id) };
    };
    const { session: stepRow, task: waiting } = await firstTask(interrupted);
    expect(pluginSwitch('happier.agent.claude')).toMatchObject({ enabled: true });
    expect(pluginSwitch('happier.agent.codex')).toMatchObject({ enabled: false });
    daemonStops.abort();
    await interrupted;
    // The step's Agent has the person's account, for this one Session and readable on this computer only.
    const storedAccounts = await db.machineSecretGrant.findMany({ where: { sessionId: stepRow.id } });
    expect(storedAccounts).toMatchObject([{ kind: 'session', machineId: placement.machineId, installationId: guestInstallation.installationId,
      connectedAccountId: claudeAccount.accountId }]);
    expect(await openMachineSessionSecretGrantV1({ issuer: { homeId: scope.homeId, accountId: account.id },
      grant: { v: 1, kind: 'session', sessionId: stepRow.id, machineId: placement.machineId, installationId: guestInstallation.installationId,
        credential: { kind: 'connectedService', ...claudeAccount }, sealedContent: storedAccounts[0]!.contentEnvelope },
      machineId: placement.machineId, installationId: guestInstallation.installationId, sessionId: stepRow.id, installationXWingSeed: guestSeed,
      sessionCipher: createSessionDataKeyCipher((await openAsPerson(stepRow.id))!) })).toEqual(claudeAccountContent);
    expect(inspect([await db.session.findMany(), await db.automationRun.findMany()], { depth: null, maxStringLength: null })).not.toContain('synthetic-claude-key');
    // Meanwhile this computer may send, read and take back exactly this one task, and only while it holds the Run.
    await db.automationRun.update({ where: { id: placement.runId }, data: { leaseExpiresAt: new Date(Date.now() + 60_000) } });
    const [sent, { callerInputAuthorization: stepStart } = {}] = sentTasks[0]!;
    if (sent.v !== 1 || !sent.reply?.workflow || sent.reply.workflow.purpose !== 'invocation' || !stepStart) throw new Error('Expected the step\'s signed task');
    const { workflow } = sent.reply;
    const send = async (change: Partial<SessionPendingEnqueueByMachineRequestV1> = {}, start = stepStart) =>
      (await machineClient.enqueueSessionPendingByMachine({ ...sent, ...change }, { callerInputAuthorization: start })).status;
    const otherOne = await db.session.create({ data: { id: 'other-session', tag: 'other-session', accountId: account.id, metadata: '' } });
    const callHome = async (method: 'GET' | 'POST', sessionId = stepRow.id, localId = waiting.localId!) => {
      const path = `/v2/sessions/${sessionId}/${method === 'GET' ? `messages/by-local-id/${encodeURIComponent(localId)}/reply`
        : `pending/${encodeURIComponent(localId)}/discard`}`;
      // Signed as the daemon signs a step Session's calls: with this installation's key, for that one Session.
      const headers = requireExternalActionHeaders(resolveExternalActionServerRequestHeaders({ method: 'GET',
        path: bindRestrictedSessionSocketSigningPathV1(sessionId), effectActionId: 'session.spawn_new',
        context: { surface: 'cli', externalActionExecutionAuthorization: stepStart, externalActionTarget: stepStart.binding.target }, daemonToken: guestToken, serverIdentityId: scope.homeId,
        privateKey: (await installationStore.readOrCreateInstallationIdentity()).privateKey, installationId: guestInstallation.installationId }));
      return (await app.inject({ method, url: path, headers: { ...headers, Authorization: `Bearer ${guestToken}` }, ...(method === 'GET' ? {} : { payload: { reason: 'manual' } }) })).statusCode;
    };
    const giveAccountsAgain = async (sessionId = stepRow.id) => {
      const { url, payload, ...request } = sentAccounts!;
      return (await app.inject({ ...request, url: String(url).replace(stepRow.id, sessionId), payload: String(payload).replaceAll(stepRow.id, sessionId) })).statusCode;
    };
    expect(await giveAccountsAgain()).toBe(200);
    expect(await giveAccountsAgain(otherOne.id)).toBe(403);
    const anotherRun = { ...workflow, runId: 'another-run' };
    expect(await send()).toBe('alreadyAccepted');
    expect(await callHome('GET')).toBe(200);
    expect(await send({ sessionId: otherOne.id })).toBe('rejected');
    expect(await send({ localId: 'another-task' })).toBe('rejected');
    expect(await send({ localId: deriveWorkflowSessionInputLocalIdV2(anotherRun), reply: { ...sent.reply, workflow: anotherRun } })).toBe('rejected');
    const { enrolledWorkflowRunStep: _step, ...withoutRun } = stepStart.binding;
    expect(await send({}, { ...stepStart, binding: withoutRun })).toBe('rejected');
    for (const method of ['GET', 'POST'] as const) expect(await callHome(method, otherOne.id)).toBe(403);
    const refusedHere = async () => {
      expect(await send()).toBe('rejected');
      for (const method of ['GET', 'POST'] as const) expect(await callHome(method)).toBe(403);
    };
    // Another computer's signature, a removed computer, an ended lease.
    const otherIdentity = { ...guestIdentity, privateKey: encodeBase64(installationSigner.secretKey, 'base64url') };
    vi.mocked(installationStore.readInstallationIdentityIfExistsSync).mockReturnValue(otherIdentity);
    vi.mocked(installationStore.readInstallationIdentityIfExists).mockResolvedValue(otherIdentity);
    vi.mocked(installationStore.readOrCreateInstallationIdentity).mockResolvedValue(otherIdentity);
    await refusedHere();
    vi.mocked(installationStore.readInstallationIdentityIfExistsSync).mockReturnValue(guestIdentity);
    vi.mocked(installationStore.readInstallationIdentityIfExists).mockResolvedValue(guestIdentity);
    vi.mocked(installationStore.readOrCreateInstallationIdentity).mockResolvedValue(guestIdentity);
    // The step's Agent is working on it. A guest's running turn may finish after a removal; this computer's next request may not.
    const removals: Readonly<Record<string, () => Promise<() => Promise<unknown>>>> = {
      revoked: async () => {
        await db.machine.update({ where: { id: placement.machineId }, data: { revokedAt: new Date() } });
        return () => db.machine.update({ where: { id: placement.machineId }, data: { revokedAt: null } });
      },
      'on another installation': async () => {
        await db.machine.update({ where: { id: placement.machineId }, data: { installationId: 'another-installation' } });
        return () => db.machine.update({ where: { id: placement.machineId }, data: { installationId: guestInstallation.installationId } });
      },
      'signed out': async () => {
        const { signInId } = await db.machine.findUniqueOrThrow({ where: { id: placement.machineId }, select: { signInId: true } });
        const { refreshCredentialHistory: _history, ...signIn } = await db.accountSignIn.delete({ where: { id: signInId! } });
        return () => db.accountSignIn.create({ data: signIn });
      },
    };
    for (const active of [true, false]) {
      await db.session.update({ where: { id: stepRow.id }, data: { active, lastActiveAt: new Date() } });
      for (const [removal, remove] of Object.entries(removals)) {
        expect(await callHome('GET'), `before it is ${removal}`).toBe(200);
        for (const read of [await askPlugins(), await askDefaults(stepStart)]) expect(read.statusCode, `before it is ${removal}`).toBe(200);
        const restore = await remove();
        for (const method of ['GET', 'POST'] as const) expect([401, 403], `${method} ${removal}, active: ${active}`).toContain(await callHome(method));
        expect([401, 403], `accounts ${removal}, active: ${active}`).toContain(await giveAccountsAgain());
        // Signing out closes the computer's connection (disconnectSignInSockets). This stand-in connection can't be closed.
        if (removal !== 'signed out') expect(await send(), `${removal}, active: ${active}`).toBe('rejected');
        for (const read of [await askPlugins(), await askDefaults(stepStart)]) expect([401, 403], removal).toContain(read.statusCode);
        await restore();
      }
    }
    await leaseEnds();
    await refusedHere();
    expect(await db.sessionPendingMessage.findMany({ where: { session: { accountId: account.id } }, select: { localId: true, status: true } }))
      .toEqual([{ localId: waiting.localId, status: 'queued' }]);
    await db.session.delete({ where: { id: otherOne.id } });
    expect((await answerTask(stepRow.id, 'First answer')).task).toContain('First task');
    await leaseEnds();
    // The next daemon takes that one answer into the Run and gives the same Session its second task.
    const secondDaemonStops = new AbortController();
    const deliveringSecond = runHere(undefined, secondDaemonStops.signal).catch(() => null);
    const second = await waitingTask(stepRow.id);
    expect(second.localId).not.toBe(waiting.localId);
    secondDaemonStops.abort();
    await deliveringSecond;
    const followUp = await answerTask(stepRow.id, 'Second answer');
    expect(followUp.localId).toBe(second.localId);
    expect(followUp.task).toContain('Second task');
    expect(followUp.task).toContain('"requestedPermissionCeiling":"read-only"');
    expect(followUp.task).toContain('"modelId":"claude-haiku-4-5"');
    await leaseEnds();
    const [finished, third] = await Promise.all([runHere(), answerTask(stepRow.id, 'Third answer')]);
    expect(third.task).toContain('Third task');
    expect([waiting.localId, second.localId]).not.toContain(third.localId);
    // The command is the control. Git Status has the same saved Project and no explicit cwd.
    expect(commandsRun).toMatchObject([{ success: true, stdout: `${projectDirectory}\n` }]);
    const stepAdmissions = new Map(admittedSteps);
    expect(stepAdmissions.get('projects.sources.list')).toBe(false);
    expect(stepAdmissions.get('machines.command.run')).toBe(true);
    expect(stepAdmissions.get('scm.status.snapshot')).toBe(true);
    expect(gitAdmissions).toHaveLength(2);
    for (const admission of gitAdmissions) expect(admission).toEqual({
      target: { kind: 'machine', machineId: placement.machineId }, disclosedFolder: false,
    });
    expect(scmResults).toEqual([projectDirectory, explicitDirectory].map(rootPath =>
      expect.objectContaining({ success: true, snapshot: expect.objectContaining({ repo: expect.objectContaining({ rootPath }) }) })));
    // The Home signs each step without learning what it does or where.
    expect(askedForCommands.length).toBeGreaterThan(0);
    for (const asked of askedForCommands) for (const secret of [projectDirectory, tmpdir(), 'pwd']) expect(asked).not.toContain(secret);
    expect(finished, JSON.stringify(finished)).toMatchObject({ state: 'succeeded' });
    expect(await readRunRow()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
    // The next daemon asked for the first step's Session again, by the same name, and got the same one.
    expect(new Set(startedSteps).size).toBe(1);
    expect(await db.session.count({ where: { accountId: account.id } })).toBe(1);
    expect(await db.sessionMessage.count({ where: { sessionId: stepRow.id, messageRole: 'user' } })).toBe(3);
    expect(await db.sessionPendingMessage.count({ where: { sessionId: stepRow.id } })).toBe(0);
    expect(await runHere()).toBeNull();
    await db.automation.update({ where: { id: scope.automationId }, data: { enabled: true } });
    const startOver = async () => {
      const ofThisAccount = { where: { session: { accountId: account.id } } };
      await db.sessionMessage.deleteMany(ofThisAccount);
      await db.accessKey.deleteMany(ofThisAccount);
      await db.session.deleteMany({ where: { accountId: account.id } });
      await db.workflowRunInvocation.deleteMany({ where: { runId: placement.runId } });
      await db.automationRun.update({ where: { id: placement.runId }, data: { state: 'queued', attempt: 0, claimedByMachineId: null,
        leaseExpiresAt: null, workflowAcceptedSnapshotEnvelope: null, workflowCheckpointEnvelope: null,
        workflowCustodyState: 'pending', finishedAt: null, resultEnvelope: null, errorCode: null } });
    };
    await startOver();
    const failingSteps = { ...recipe.workflow.v, inlineDefinition: WorkflowDefinitionV1Schema.parse({
      ...definition, blocks: definition.blocks.filter(block => block.kind === 'step'),
    }) };
    const failingRun = runInstalledRestrictedWorkflowFirstStart({ ...firstStart, coordinate: async (claim, start) => {
      const changed = { definition: failingSteps };
      return await coordinateHere({ ...claim, ...(claim.restrictedFirstStart
        ? { restrictedFirstStart: { ...claim.restrictedFirstStart, ...changed } } : {}) }, { ...start, ...changed });
    } });
    const { session: failingSession } = await firstTask(failingRun);
    expect((await answerTask(failingSession.id, 'First answer')).task).toContain('First task');
    expect((await answerTask(failingSession.id, { code: 'provider_unavailable' })).task).toContain('Second task');
    await expect(failingRun).resolves.toMatchObject({ state: 'failed', reason: 'provider_unavailable' });
    expect(await db.sessionMessage.count({ where: { sessionId: failingSession.id, messageRole: 'user' } })).toBe(2);

    const runSavedAction = async (probe: { actionId: string }) => {
      await startOver();
      const saved = { ...recipe.workflow.v, inlineDefinition: WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [probe] }) };
      let outcome: Awaited<ReturnType<typeof coordinateHere>> | undefined;
      await runInstalledRestrictedWorkflowFirstStart({ ...firstStart, coordinate: async (claim, start) => {
        const approvalChoice = probe.actionId === 'discussion.second_opinion.start'
          ? projectArmedWorkflowLaunchFactsV1(AccountSettingsSchema.parse({
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'discussion.second_opinion.start': ['cli', 'agent'] } },
          }))
          : {};
        const changed = { definition: saved, launchFacts: { ...start.launchFacts, ...approvalChoice } };
        outcome = await coordinateHere({ ...claim, ...(claim.restrictedFirstStart ? { restrictedFirstStart: { ...claim.restrictedFirstStart, ...changed } } : {}) },
          { ...start, ...changed });
        return outcome;
      } });
      return outcome;
    };
    const discussionsBefore = await db.discussion.count();
    const startResults = [];
    for (const probe of startProbes) startResults.push(await runSavedAction(probe));
    expect(startResults, JSON.stringify(startResults)).toEqual([
      ...['detached-run', 'detached-plan'].map(blockId => expect.objectContaining({ state: 'failed', blockId,
        reason: 'target_unavailable', targetUnavailableReason: 'detached_execution_unavailable' })),
      expect.objectContaining({ state: 'succeeded' }),
    ]);
    // With Home Discussions off, the direct ask records the refusal without starting anything.
    const action = await db.workflowRunInvocation.findFirstOrThrow({
      where: { runId: placement.runId, parentRecordId: { not: null }, lifecycle: 'completed' },
    });
    const openedAction = openWorkflowProgressStoredEnvelopeV1({
      mode: 'e2ee', runDataKey: heldStart.runDataKey,
      binding: { v: 1, purpose: 'invocation_progress', accountId: account.id, runId: placement.runId,
        recordId: action.id, parentRecordId: action.parentRecordId, sequence: String(action.sequence),
        memberOrdinal: String(action.memberOrdinal), attempt: String(action.attempt) },
      envelope: parseWorkflowStoredContentEnvelopeV1(action.contentEnvelope),
    });
    expect(openedAction).toMatchObject({ kind: 'available',
      content: { result: { status: 'pending', errorCode: 'unsupported_action' } } });
    expect(await db.discussion.count()).toBe(discussionsBefore);
    expect(await db.session.count({ where: { accountId: account.id } })).toBe(0);
    omitAcceptedProject = true;
    try {
      const noProjectGit = { kind: 'action', id: 'git-status', actionId: 'scm.status.snapshot', input: {} };
      expect(await runSavedAction(noProjectGit))
        .toMatchObject({ state: 'failed', reason: 'invalid_input' });
    } finally { omitAcceptedProject = false; }
    expect(scmResults).toHaveLength(2);
    const personStops = async () => await personStorage.execute({ operation: 'cancel', runId: placement.runId, expectedRevision: (await readRunRow()).revision });
    const nothingLeftToRun = async (sessionId: string) => {
      const { lastActiveAt } = await db.session.update({ where: { id: sessionId }, data: { active: true, lastActiveAt: new Date() } });
      expect(await materializeNextPendingMessage({ actorUserId: account.id, sessionId, deliveryState: 'provider',
        publisherAuthority: { accountId: account.id, machineId: placement.machineId, sessionId, committedFence: lastActiveAt },
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: false });
      expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(0);
    };
    // The Home counts a computer as online while its connection stands; no connection runs in this test.
    const homeSeesComputer = async (active: boolean) =>
      await db.machine.update({ where: { id: placement.machineId }, data: { active, lastActiveAt: new Date() } });
    // Stop while the task waits and the computer works on the Run: it hears of it and takes the task back.
    await homeSeesComputer(true);
    await startOver();
    await runHere();
    await answerWait();
    let settle: (result: unknown) => void = () => {};
    const stopped = new Promise<unknown>(resolve => { settle = resolve; });
    const worker = createInstalledRestrictedWorkflowFirstStartWorker({ ...firstStart, canStart: () => true, reportResult: settle, reportError: settle });
    onTestFinished(() => worker.stop());
    const updates = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(({ payload, recipientFilter }) => {
      if (recipientFilter?.type === 'machine-only' && recipientFilter.machineId === placement.machineId) worker.handleServerUpdate(payload);
    });
    await worker.catchUp();
    const { session: stoppedSession } = await firstTask(stopped);
    // The computer has recorded that the Session has its task.
    await vi.waitFor(async () => expect(await db.workflowRunInvocation.count({ where: { runId: placement.runId, lifecycle: 'admitting' } })).toBe(0),
      { timeout: 20_000, interval: 25 });
    await personStops();
    expect(await stopped).toMatchObject({ state: 'cancelled' });
    expect(await readRunRow()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    await nothingLeftToRun(stoppedSession.id);
    await worker.stop();
    updates.mockRestore();
    // Stop while only the computer's connection is away: the Home ends the Run at once, so the computer's next read of it
    // is refused. By that it knows that nothing is left to do, also once connected again, and an unused computer can go to sleep.
    await startOver();
    await runHere();
    await answerWait();
    const cutOffReports = vi.fn();
    const cutOff = createInstalledRestrictedWorkflowFirstStartWorker({ ...firstStart, canStart: () => true, reportResult: cutOffReports, reportError: cutOffReports });
    onTestFinished(() => cutOff.stop());
    await cutOff.catchUp();
    const { session: cutOffSession } = await firstTask(new Promise(() => {}));
    await vi.waitFor(async () => expect(await db.workflowRunInvocation.count({ where: { runId: placement.runId, lifecycle: 'admitting' } })).toBe(0),
      { timeout: 20_000, interval: 25 });
    await homeSeesComputer(false);
    await personStops();
    const endedByHome = { state: 'cancelled', errorCode: null, workflowCustodyState: 'settled' };
    expect(await readRunRow()).toMatchObject(endedByHome);
    const liveWork = cutOff.liveWorkProducer!;
    expect(await liveWork.read()).toMatchObject({ coverage: 'complete', items: [
      { category: 'workflow_run', ownerRef: placement.runId, state: 'active' },
    ] });
    // The local producer drops the Run after the computer observes the Home's refusal.
    const inactive = new Promise<void>((resolve, reject) => {
      const stopObserving = liveWork.subscribe!(() => {
        void Promise.resolve(liveWork.read()).then(observed => {
          if (observed.coverage !== 'complete' || observed.items.length !== 0) return;
          stopObserving();
          resolve();
        }, reject);
      });
      onTestFinished(stopObserving);
    });
    await cutOff.catchUp();
    await inactive;
    expect(await liveWork.read()).toEqual({ coverage: 'complete', items: [] });
    expect(cutOffReports).not.toHaveBeenCalled();
    expect(await readRunRow()).toMatchObject(endedByHome);
    await nothingLeftToRun(cutOffSession.id);
    await cutOff.stop();
    // Stop while the computer is off: the Home takes the task back itself, so the Session finds nothing when it wakes.
    await startOver();
    await runHere();
    await answerWait();
    const computerOff = new AbortController();
    const working = runHere(undefined, computerOff.signal).catch(() => null);
    const { session: sleepingSession } = await firstTask(working);
    computerOff.abort();
    await working;
    await leaseEnds();
    await personStops();
    // Nobody ever took the task, so the Run needs nothing more from the computer that is off.
    expect(await readRunRow()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    await nothingLeftToRun(sleepingSession.id);
    expect(await runHere()).toBeNull();
    // What the person chose for the Action holds here.
    type Choices = RestrictedWorkflowFirstStart['launchFacts']['actionChoices'];
    const choose = (choice: Record<string, unknown>): Choices => ({ ...deviceMaterial.launchFacts.actionChoices!, actions: { 'projects.sources.list': choice } });
    // The Home refuses a start with another start's key.
    const otherSeed = encodeBase64(new Uint8Array(32).fill(78));
    for (const [said, actionChoices, reason, seed] of [
      ['Off', choose({ enabled: false }), 'action_disabled', {}],
      ['nothing', undefined, 'automation_rearm_required', {}],
      ['another key', deviceMaterial.launchFacts.actionChoices, 'automation_rearm_required', { actionKeySeed: otherSeed }],
    ] as const) {
      await startOver();
      const ended = await runInstalledRestrictedWorkflowFirstStart({ ...firstStart, coordinate: async (claim, start) =>
        await coordinateHere(claim, { ...start, launchFacts: { ...start.launchFacts, actionChoices, ...seed } }) });
      expect(ended, `${said}: ${JSON.stringify(ended)}`).toMatchObject({ state: expect.stringMatching(/^(failed|interrupted)$/), reason });
    }
    const [listSources, , , , , runCommand] = definition.blocks;
    const runWithActionReview = async () => await runInstalledRestrictedWorkflowFirstStart({ ...firstStart,
      coordinate: async (claim, start) => {
        const saved = { ...recipe.workflow.v, inlineDefinition: WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [{
          id: 'list-twice', kind: 'loop', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [listSources],
        }] }) };
        const changed = { definition: saved, launchFacts: { ...start.launchFacts,
          actionChoices: choose({ approvalRequiredSurfaces: ['cli', 'agent'] }) } };
        return await coordinateHere({ ...claim, ...(claim.restrictedFirstStart
          ? { restrictedFirstStart: { ...claim.restrictedFirstStart, ...changed } } : {}) }, { ...start, ...changed });
      } });
    const readActionQuestion = async () =>
      await db.workflowRunInvocation.findFirstOrThrow({ where: { runId: placement.runId, lifecycle: 'waiting_for_review' } });
    const appReview = createWorkflowRunActionOwner({ resolveAccountId: async () => account.id, storage: personStorage,
      definitions: { get: async () => null }, resolveEncryption: async () => personEncryption,
      signWorkflowActionApproval: async message => encodeBase64(await signAccountMlDsa65(message, signingSeed, randomBytes), 'base64url') });
    const reviewRequest = (row: Awaited<ReturnType<typeof readActionQuestion>>, value: 'allow' | 'deny') => ({
      actionId: 'workflow.run.invocations.complete_review' as const,
      input: { runId: placement.runId, invocation: { recordId: row.id },
        expectedContentRevision: String(row.contentRevision), mode: 'use_result' as const, value },
      context: { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'yolo' as const },
    });
    await startOver();
    operations.length = 0;
    let actionQuestionIndex = 0;
    const expectActionQuestion = async () => {
      actionQuestionIndex += 1;
      const result = await runWithActionReview();
      expect(result, `Action review ${actionQuestionIndex}: ${result?.state} ${result && 'reason' in result ? result.reason : ''}`)
        .toMatchObject({ state: 'waiting_for_review' });
    };
    await expectActionQuestion();
    expect(await readRunRow()).toMatchObject({ state: 'waiting_for_review' });
    expect(operations).not.toContain('execution-authorization');
    const firstQuestion = await readActionQuestion();
    const otherStorage = createWorkflowRunStorageClient({ token: await auth.createToken(otherPerson.id, undefined,
      { kind: 'account', authority: 'present_user', signIn: { origin: 'password', deviceLabel: 'Other person' } }), machineId: 'other-phone' });
    await expect(otherStorage.execute({ operation: 'invocations.complete_review', runId: placement.runId,
      invocationId: firstQuestion.id, invocationAttempt: String(firstQuestion.attempt), expectedContentRevision: String(firstQuestion.contentRevision),
      accountCurrentness: deviceMaterial.runKeyCensus.ownerAccountCurrentness,
      contentEnvelope: firstQuestion.contentEnvelope!, mode: 'use_result' })).rejects.toBeDefined();
    const yes = reviewRequest(firstQuestion, 'allow');
    await expect(appReview.execute({ ...yes, context: { ...yes.context, authority: 'account_automation' } })).rejects.toMatchObject({ code: 'run_access_denied' });
    expect((await readActionQuestion()).contentRevision).toBe(firstQuestion.contentRevision);
    await appReview.execute(yes);
    await expectActionQuestion();
    expect(operations.filter(operation => operation === 'execution-authorization')).toHaveLength(1);
    const secondQuestion = await readActionQuestion();
    expect(secondQuestion.id).not.toBe(firstQuestion.id);
    expect(secondQuestion.parentRecordId).not.toBe(firstQuestion.parentRecordId);
    await appReview.execute(reviewRequest(secondQuestion, 'deny'));
    expect(await runWithActionReview()).toMatchObject({ state: 'failed', reason: 'approval_rejected' });
    expect(operations.filter(operation => operation === 'execution-authorization')).toHaveLength(1);
    for (const dispute of ['changed input', 'different Run key'] as const) {
      await startOver();
      operations.length = 0;
      await expectActionQuestion();
      const question = await readActionQuestion();
      const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId: account.id, runId: placement.runId,
        recordId: question.id, parentRecordId: question.parentRecordId, sequence: String(question.sequence),
        memberOrdinal: String(question.memberOrdinal), attempt: String(question.attempt) };
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'e2ee', runDataKey: heldStart.runDataKey,
        binding, envelope: parseWorkflowStoredContentEnvelopeV1(question.contentEnvelope!) });
      if (opened.kind !== 'available') throw new Error('Expected the Action question');
      const facts = WorkflowActionApprovalFactsV1Schema.parse(opened.content.result);
      const input = dispute === 'changed input' ? { different: true } : facts.input;
      const revision = String(question.contentRevision);
      const decision = 'allow' as const;
      const signature = encodeBase64(await signAccountMlDsa65(createWorkflowActionApprovalSigningInputV1({
        runId: placement.runId, recordId: question.id, actionId: facts.actionId,
        inputDigest: digestWorkflowActionApprovalInputV1(input), revision, decision,
      }), signingSeed, randomBytes), 'base64url');
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'e2ee', runDataKey: dispute === 'different Run key' ? randomBytes(32) : heldStart.runDataKey, randomBytes, binding,
        progress: { ...opened.content, result: { ...facts, input, answer: { decision, revision, signature } } },
      }));
      await personStorage.execute({ operation: 'invocations.complete_review', runId: placement.runId,
        invocationId: question.id, invocationAttempt: String(question.attempt), expectedContentRevision: revision,
        accountCurrentness: deviceMaterial.runKeyCensus.ownerAccountCurrentness, contentEnvelope, mode: 'use_result' });
      expect(await runWithActionReview(), dispute).toMatchObject({ state: 'failed', reason: 'approval_rejected' });
      expect(operations).not.toContain('execution-authorization');
    }
    // A Code step needs nothing signed. The person's choice for commands holds for it, also beside an Action step.
    // What a command leaves behind tells whether it ran, whatever its step says.
    const mark = join(projectDirectory, 'command-ran');
    const leavesMark = { ...runCommand, input: { command: { kind: 'literal' as const, value: ': > command-ran' } } };
    const script = { kind: 'code' as const, id: 'script', code: 'return { done: true };', input: [] };
    const scheduledCause = { ...await db.automationRun.findUniqueOrThrow({ where: { id: placement.runId }, select: { triggerId: true, causeKind: true,
      causeTriggerKind: true, causeTriggerRevision: true, causeScheduledFor: true, occurrenceKey: true } }), causeInvokedByOwner: null };
    for (const [said, blocks, chosen, ended, ...pressed] of [
      ['only Code', [script], commandsAllowed, { state: 'succeeded' }],
      ['Code beside an Action', [listSources, script], commandsAllowed, { state: 'succeeded' }],
      // An Action that only the code names, not the Workflow, stays off too.
      ['Code that uses an Action switched off', [{ ...script, code: `return await happier.projects.sources.list({ serverId: '${configuration.activeServerId}' });` }],
        { ...commandsAllowed, actions: { 'projects.sources.list': { enabled: false } } }, { reason: 'action_disabled' }],
      ['a ready-made command, no choice made', [leavesMark], {}, { state: 'succeeded' }],
      ['a ready-made command, commands allowed', [leavesMark], commandsAllowed, { state: 'succeeded' }],
      ['a ready-made command that fails', [{ ...runCommand, input: { command: { kind: 'literal', value: 'exit 3' } } }], commandsAllowed, { reason: 'command_failed' }],
      // Run now by the owner counts like their schedule. Without the Home's mark nobody knows who pressed it.
      ['Run now, pressed by the owner', [leavesMark], {}, { state: 'succeeded' }, true],
      ['Run now, pressed by the owner, commands on Ask', [leavesMark], { actions: { 'machines.command.run': { approvalRequiredSurfaces: ['agent'] } } }, { state: 'waiting_for_review' }, true],
      ['Run now, not marked', [leavesMark], {}, { state: 'waiting_for_review' }, null],
      ['commands Off', [listSources, script], { actions: { 'machines.command.run': { enabled: false } } }, { reason: 'action_disabled' }],
    ] as const) {
      await startOver();
      const causeInvokedByOwner: true | null | undefined = (pressed as readonly (true | null)[])[0];
      await db.automationRun.update({ where: { id: placement.runId }, data: causeInvokedByOwner === undefined ? scheduledCause
        : { triggerId: null, causeKind: 'manual', causeTriggerKind: null, causeTriggerRevision: null, causeScheduledFor: null, occurrenceKey: null, causeInvokedByOwner } });
      const saved = { ...recipe.workflow.v, inlineDefinition: WorkflowDefinitionV1Schema.parse({ ...definition, blocks }) };
      const result = await runInstalledRestrictedWorkflowFirstStart({ ...firstStart, coordinate: async (claim, start) => {
        const { actionKeySeed } = start.launchFacts;
        const changed = { definition: saved, launchFacts: {
          ...projectArmedWorkflowLaunchFactsV1(AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, ...chosen } })),
          ...(blocks.some(({ kind }) => kind === 'action') && actionKeySeed ? { actionKeySeed } : {}) } };
        return await coordinateHere({ ...claim, ...(claim.restrictedFirstStart ? { restrictedFirstStart: { ...claim.restrictedFirstStart, ...changed } } : {}) },
          { ...start, ...changed });
      } });
      expect(result, `${said}: ${JSON.stringify(result)}`).toMatchObject(ended);
      expect(existsSync(mark), said).toBe(blocks.some(block => block === leavesMark) && 'state' in ended && ended.state === 'succeeded');
      rmSync(mark, { force: true });
    }
    // Every command needs a signature of its own, for an Action the person saved, on the computer that holds the Run.
    const runCommands = async (blocks: readonly object[], admitted?: Partial<typeof admissionHere>) => {
      await startOver();
      const asked = askedForCommands.length;
      const saved = { ...recipe.workflow.v, inlineDefinition: WorkflowDefinitionV1Schema.parse({ ...definition, blocks }) };
      const result = await runInstalledRestrictedWorkflowFirstStart({ ...firstStart, coordinate: async (claim, start) => {
        const changed = { definition: saved, launchFacts: { ...start.launchFacts,
          ...projectArmedWorkflowLaunchFactsV1(AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, ...commandsAllowed } })) } };
        return await coordinateHere({ ...claim, ...(claim.restrictedFirstStart ? { restrictedFirstStart: { ...claim.restrictedFirstStart, ...changed } } : {}) },
          { ...start, ...changed }, admitted);
      } }).catch(error => ({ rejected: String(error) }));
      return { result, signedFor: askedForCommands.slice(asked).map(request => JSON.parse(request).enrolledWorkflowRunStep.creationKey) };
    };
    const twice = await runCommands([runCommand, { ...leavesMark, id: 'second-command' }]);
    expect(twice.result, JSON.stringify(twice.result)).toMatchObject({ state: 'succeeded' });
    expect(new Set(twice.signedFor).size).toBe(2);
    expect(existsSync(mark)).toBe(true);
    rmSync(mark, { force: true });
    for (const other of [{ actorAccountId: otherPerson.id }, { machineId: 'another-computer' }]) {
      const refused = await runCommands([leavesMark], other);
      expect(refused.result, JSON.stringify(refused.result)).toMatchObject({ reason: 'credential_scope_denied' });
      expect(existsSync(mark)).toBe(false);
    }
    const notSaved = await runCommands([{ kind: 'action', id: 'not-saved', actionId: 'projects.list', input: {} }, leavesMark]);
    expect(notSaved.result, JSON.stringify(notSaved.result)).toMatchObject({ reason: 'automation_rearm_required' });
    expect(existsSync(mark)).toBe(false);
    // The person takes the computer's access away while the Run is on its way to the command.
    for (const [removal, remove] of Object.entries(removals)) {
      let restore: (() => Promise<unknown>) | undefined;
      beforeCommandIsSigned = async () => { restore ??= await remove(); };
      const refused = await runCommands([leavesMark]);
      beforeCommandIsSigned = undefined;
      expect(restore, removal).toBeDefined();
      expect(refused.result, removal).not.toMatchObject({ state: 'succeeded' });
      expect(existsSync(mark), removal).toBe(false);
      await restore!();
    }
    // The checks below start from the untouched Run again.
    await startOver();

    const armDiag = await inTx(tx => readCurrentArmedWorkflowGrantForRunInTx(tx, {
      homeId: scope.homeId, accountId: account.id, automationId: scope.automationId,
      templateVersion: scope.templateVersion, runId: placement.runId, automationRunId: placement.runId,
      presetId: scope.presetId, controllerMachineId: installation.machineId, controllerInstallationId: installation.installationId,
    }, { machineId: placement.machineId, now }));
    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: delivery.restrictedRunGrant, now,
    })), `armDiag=${armDiag.status}`).toBe(true);

    await db.automationRun.update({
      where: { id: placement.runId },
      data: {
        state: 'claimed', attempt: 1, claimedByMachineId: placement.machineId,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: delivery.restrictedRunGrant, now, firstAttempt: 'snapshot',
    }))).toBe(true);

    await db.automationRun.update({
      where: { id: placement.runId },
      data: { state: 'running', workflowAcceptedSnapshotEnvelope: 'opaque-snapshot', workflowCheckpointEnvelope: 'opaque-checkpoint' },
    });
    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: delivery.restrictedRunGrant, now, firstAttempt: 'initialize',
    }))).toBe(true);

    expect(await inTx(tx => verifyRestrictedWorkflowClaimGrantInTx(tx, {
      grant: { ...delivery.restrictedRunGrant, templateVersion: grant.templateVersion + 1 },
      now, firstAttempt: 'initialize',
    }))).toBe(false);

    // The started Run goes on here: its step loop reads and writes this one Run, and nothing else.
    const guestStorage = createWorkflowRunStorageClient({ token: issued.token, machineId: placement.machineId });
    const renew = (runId: string) => createAutomationClaimClient({ token: issued!.token }).heartbeatRun({ protocol: 'v3', runId, machineId: placement.machineId,
      attempt: 1, leaseDurationMs: 60_000, renewalDeadlineAtMs: Date.now() + 10_000, signal: new AbortController().signal });
    const readRun = () => guestStorage.execute({ operation: 'get', runId: placement.runId, projection: 'control' });
    const refused = { response: { status: 403, data: { error: 'present_user_required' } } };
    await expect(readRun()).resolves.toMatchObject({ run: { state: 'running' } });
    await expect(guestStorage.execute({ operation: 'invocations.list', runId: placement.runId, parentRecordId: null, memberOrdinal: '0', pageByteLimit: 65_536 }))
      .resolves.toMatchObject({ invocations: [] });
    await expect(renew(placement.runId)).resolves.toBeGreaterThan(Date.now() + 30_000);
    // The same person's other Run, a list of Runs, and the key for somebody else stay closed.
    await expect(guestStorage.execute({ operation: 'get', runId: 'another-run' })).rejects.toMatchObject(refused);
    await expect(renew('another-run')).rejects.toMatchObject(refused);
    await expect(guestStorage.execute({ operation: 'recovery.list', pageByteLimit: 65_536 })).rejects.toMatchObject(refused);
    await expect(guestStorage.execute({ operation: 'run-key.commit', runId: placement.runId, recipientKeyEnvelopes: [],
      expectedDataEncryptionKey: encodeBase64(new Uint8Array(73).fill(1), 'base64') })).rejects.toMatchObject(refused);
    // One step's Session starts here as this person's: the Home signs it for exactly this Run and step.
    const held = bindRestrictedStartToCredentials({ token: guestToken, encryption: null }, placement.runId, heldStart);
    const stepKey = `workflow:${placement.runId}:agent`;
    const prepareStep = async (credentials: StoredCredentials = held, runId = placement.runId, stepBlockId = 'agent') => {
      const createRow = (id: string, blockId: string, kind: 'root' | 'step'): WorkflowInvocationBindingRowV1 => ({
        index: { id, runId, sequence: kind === 'root' ? '1' : '2', parentRecordId: kind === 'root' ? null : 'root', memberOrdinal: '0',
          attempt: '0', contentRevision: '0', lifecycle: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        progress: { kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: id, blockKind: kind,
          invocationPath: { blockId, scope: [] }, attempt: '0' },
      });
      const recorded = new Map([['root', createRow('root', '$root', 'root')], ['agent', createRow('agent', stepBlockId, 'step')]]);
      const context = await createWorkflowActionContextResolver(async () => ({ agentStartPolicySnapshot: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>),
      undefined, async () => ({ machineAdmission: admissionHere, verifyMachineAdmissionCurrent: async () => true }))({
        runId, sessionStartup: true, workDepth: 0, workspace: { machineId: placement.machineId, directory: projectDirectory },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'due', requester: { accountId: account.id, serverId: configuration.activeServerId } } } });
      const input = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey: stepKey,
        executionTarget: { serverId: configuration.activeServerId, machineId: placement.machineId }, directory: { kind: 'path', path: projectDirectory },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }));
      return await prepareHeldWorkflowSessionStart({ credentials, runId, creationKey: stepKey, workDepth: 1,
        admission: { input, context: { serverIdentityId: scope.homeId, ...context } }, serverId: configuration.activeServerId,
        serverIdentityId: scope.homeId, serverHttpBaseUrl: 'http://localhost', machineId: placement.machineId,
        installation: guestIdentity, isCurrent: async () => true,
        // What the step loop recorded, checked against the definition it opened.
        isAcceptedStep: async name => Boolean(await readAcceptedWorkflowStep({ runId, creationKey: name,
          accepted: { definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'step', id: 'agent', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' },
          }] }, inputs: {}, frozenChildren: {}, materializedLeaves: [{ sourceKey: '$root', kind: 'step', blockId: 'agent',
            authoredWorkspace: { kind: 'inherit' }, selection: {}, executionTarget: { kind: 'session' } }] },
          revisions: createWorkflowRunRevisionHistoryV1(async () => undefined),
          readRecordedStep: id => recorded.get(id), readInvocation: async id => recorded.get(id) })) });
    };
    const launched = await launchStep(await prepareStep());
    if (!launched.ok) throw new Error(JSON.stringify(launched.result));
    const { sessionId } = launched.session;
    expect(await db.session.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({ accountId: account.id, encryptionMode: 'e2ee' });
    // This computer can't act as the person for the Agent, and its own sign-in never stands in for theirs.
    const tracked = { trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'daemon' as const, happySessionId: sessionId,
      scopedSessionRequester: readScopedSessionRequester({ token: guestToken,
        options: { spawnActionContext: { externalActionExecutionAuthorization: (await prepareStep()).authorization } } }) };
    expect(tracked.scopedSessionRequester).toMatchObject({ attribution: { accountId: account.id } });
    expect(keepsAccountContentClosed(tracked, account.id)).toBe(true);
    // The person opens it with their own key and recognises it by the Run's key. The repeated step finds it again.
    const stepSession = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    const sessionDataKey = await openAsPerson(sessionId);
    expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey: heldStart.runDataKey, sessionId, sessionDataKey: sessionDataKey!,
      ownerMetadata: parseSessionOwnerMetadataEnvelopeV1(stepSession.ownerMetadata!)! })).toMatchObject({ sessionId });
    expect(await launchStep(await prepareStep())).toMatchObject({ ok: true, session: { sessionId, created: false } });
    expect(await db.session.count({ where: { accountId: account.id } })).toBe(1);

    // Before a step it reads which named plugins the person turned off, and nothing else about them.
    const switches = await askPlugins();
    expect(switches.statusCode).toBe(200);
    const nothingElse = { availabilityCursor: 0, hostingCapability: expect.anything(), release: null, uiArtifacts: [], packageAssets: [] };
    const known = { desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: [], revision: '0' };
    // The first one was never switched, so the Home has nothing saved for it.
    expect(switches.json()).toEqual({ availabilityCursor: 0, pluginIds: pluginIds.slice(1), failedPluginIds: [], intentReads: [
      { pluginId: pluginIds[0], response: { ...nothingElse, intent: null } },
      { pluginId: pluginIds[1], response: { ...nothingElse, intent: { ...known, pluginId: pluginIds[1], enabled: false } } },
      { pluginId: pluginIds[2], response: { ...nothingElse, intent: { ...known, pluginId: pluginIds[2], enabled: true, projectScope: { kind: 'only', projectKeys: [] } } } },
    ] });
    const { authorization: defaultsStart, admission: { input: stepInput } } = await prepareStep();
    const defaults = await askDefaults(defaultsStart);
    expect(defaults.json()).toEqual({ homeDefaults });
    // They fill what the step leaves open. What its signed start names wins.
    const startWith = async (named: Partial<typeof stepInput>) => (await resolveSessionSpawnManagedDefaults({ ...stepInput, ...named },
      { agentId: 'claude', accountSettings: null, organizationPolicy: { status: 'absent' }, readHome: async () => defaults.json() })).permissionMode;
    expect(await startWith({ permissionMode: undefined })).toBe('read-only');
    expect(await startWith({ permissionMode: 'safe-yolo' })).toBe('safe-yolo');
    // No list of all plugins, no other plugin request, nothing else of the Home's administration.
    expect((await askPlugins({})).statusCode).toBe(403);
    expect((await askPlugins({ pluginId: pluginIds[0] }, '/v1/plugins/availability/intents/read')).statusCode).toBe(403);
    expect((await askDefaults(defaultsStart, {})).statusCode).toBe(403);
    expect((await askDefaults(defaultsStart, { projection: 'administration_with_ownership' })).statusCode).toBe(403);
    const readsRefused = async () => {
      for (const read of [await askPlugins(), await askDefaults(defaultsStart)]) expect(read.statusCode).toBe(403);
    };
    // The Home signs nothing else for this computer: no ordinary start, no other Action and no other Run.
    const askHome = async (change: Record<string, unknown> = {}, actionId = 'session.spawn_new') => {
      const path = `/v1/actions/${actionId}/execution-authorization`;
      const payload = Object.fromEntries(Object.entries({ ...stepRequest, ...change }).filter(([, value]) => value !== undefined));
      return (await app.inject({ method: 'POST', url: path, payload, headers: { authorization: `Bearer ${guestToken}`,
        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: (await createDefaultPluginInstallationPublisherHeader({ method: 'POST', path, body: payload }))! } })).statusCode;
    };
    // Another Action needs its own key from the person's saved start. No key, another Action's or an older start's gets nothing.
    const askAction = async (change: Record<string, unknown> = {}, actionId = 'projects.sources.list') => {
      const started = stepRequest;
      stepRequest = actionRequest;
      try { return await askHome(change, actionId); } finally { stepRequest = started; }
    };
    const keyFrom = (seed: Uint8Array, actionId: string) => encodeBase64(deriveArmedActionKeyV1(seed, actionId), 'base64url');
    const seedHere = decodeBase64(heldStart.launchFacts.actionKeySeed!);
    expect(actionRequest.armedActionKey).toBe(keyFrom(seedHere, 'projects.sources.list'));
    expect(JSON.stringify(actionRequest)).not.toContain(heldStart.launchFacts.actionKeySeed);
    expect(await askAction()).toBe(200);
    expect(await askAction({ armedActionKey: undefined })).toBe(409);
    expect(await askAction({ armedActionKey: keyFrom(new Uint8Array(32).fill(77), 'projects.sources.list') })).toBe(409);
    // Not in the saved Workflow: neither the key of the Action that is, nor one made for this one, opens it.
    for (const armedActionKey of [actionRequest.armedActionKey, keyFrom(seedHere, 'projects.sources.read')]) {
      expect(await askAction({ armedActionKey }, 'projects.sources.read')).toBe(409);
    }
    // A trigger saved before this existed asks to be saved again.
    const storedMachine = await db.machine.findUniqueOrThrow({ where: { id: placement.machineId }, select: { installationBinding: true } });
    const savedBinding = MachineInstallationBindingV2Schema.parse(storedMachine.installationBinding);
    const { actionCommitments, ...olderDelegation } = savedBinding.delegation;
    expect(actionCommitments).toHaveLength(3 + startProbes.length);
    await db.machine.update({ where: { id: placement.machineId }, data: { installationBinding: { ...savedBinding, delegation: olderDelegation } } });
    expect(await askAction()).toBe(409);
    await db.machine.update({ where: { id: placement.machineId }, data: { installationBinding: savedBinding } });
    expect(await askAction()).toBe(200);
    expect(await askHome()).toBe(200);
    expect(await askHome({ enrolledWorkflowRunStep: undefined })).toBe(403);
    expect(await askHome({ enrolledWorkflowRunStep: { runId: 'another-run', creationKey: stepKey } })).toBe(403);
    expect(await askHome({ enrolledWorkflowRunStep: { runId: placement.runId, creationKey: 'another-step' } })).toBe(400);
    expect(await askHome({ machineId: installation.machineId })).toBe(403);
    for (const actionId of ['review.start', 'workflow.run.start']) expect(await askHome({}, actionId)).toBe(409);
    // Its own sign-in alone reads and writes no Session, and this start's signature opens only the Session it made.
    const otherSession = await db.session.create({ data: { id: 'another-session', tag: 'another-session', accountId: account.id, metadata: '' } });
    const authority = readRestrictedSessionHttpAuthority((await prepareStep()).authorization, guestToken);
    for (const [target, status] of [[sessionId, 409], [otherSession.id, 403]] as const) {
      const request = { method: 'POST' as const, path: `/v1/access-keys/${target}/${placement.machineId}`, body: { data: 'sealed' } };
      const write = async (headers: Readonly<Record<string, string>>) => (await app.inject({ method: 'POST', url: request.path, payload: request.body, headers })).statusCode;
      expect(await write({ authorization: `Bearer ${guestToken}` })).toBe(403);
      expect(await write((await authority!.authorizeRequest(request))!)).toBe(status);
    }
    // A start without the step loop behind it opens nothing here, although the Home signed it.
    const { authorization: signedStart } = await prepareStep();
    expect(matchesInstalledRestrictedSpawnScope(restrictedScope, signedStart)).toBe(true);
    // It carries no sign-in, neither the person's nor this computer's.
    expect(signedStart.binding).not.toHaveProperty('sealsRequesterSignIn');
    const sealedInput = { kind: 'installation_sealed_v1' as const, installationId: guestInstallation.installationId, ciphertext: 'AA' };
    for (const arrived of [{ ...signedStart }, { ...signedStart, requesterAccountContext: sealedInput }]) {
      expect(matchesInstalledRestrictedSpawnScope(restrictedScope, arrived)).toBe(false);
    }
    // The Home signs this step for the right Run, but the opened definition doesn't have it.
    stepRequest = {};
    await expect(prepareStep(held, placement.runId, 'not-in-the-definition')).rejects.toMatchObject({ code: 'credential_scope_denied' });
    expect(stepRequest).toMatchObject({ enrolledWorkflowRunStep: { runId: placement.runId, creationKey: stepKey } });
    // This computer starts no step of a Run that it doesn't hold.
    await expect(prepareStep({ ...held, heldWorkflowRun: undefined })).rejects.toMatchObject({ code: 'credential_scope_denied' });
    await expect(prepareStep(bindRestrictedStartToCredentials({ token: guestToken, encryption: null }, 'another-run', heldStart), 'another-run'))
      .rejects.toMatchObject({ code: 'credential_scope_denied' });
    // The key comes from the saved start. A Home that names another one gets no Session.
    const savedWithAnotherKey = { ...heldStart, ownerWriteRecipient: { ...heldStart.ownerWriteRecipient,
      publicKey: encodeBase64(new Uint8Array(1216).fill(18), 'base64') } };
    await expect(prepareStep(bindRestrictedStartToCredentials({ token: guestToken, encryption: null }, placement.runId, savedWithAnotherKey)))
      .rejects.toMatchObject({ code: 'recipient_changed' });
    // Another computer's signature doesn't count, and the right ends with the lease and with the Run.
    vi.mocked(installationStore.readOrCreateInstallationIdentity).mockResolvedValue({ ...guestIdentity, privateKey: encodeBase64(installationSigner.secretKey, 'base64url') });
    await expect(readRun()).rejects.toMatchObject(refused);
    expect(await askHome()).toBe(403);
    await readsRefused();
    vi.mocked(installationStore.readOrCreateInstallationIdentity).mockResolvedValue(guestIdentity);
    await db.automationRun.update({ where: { id: placement.runId }, data: { leaseExpiresAt: new Date(0) } });
    await expect(readRun()).rejects.toMatchObject(refused);
    expect(await askHome()).toBe(403);
    expect(await askAction()).toBe(403);
    await readsRefused();
    // The person stopped it.
    await db.automationRun.update({ where: { id: placement.runId }, data: { leaseExpiresAt: new Date(Date.now() + 60_000), state: 'cancelled' } });
    expect(await askAction()).toBe(403);
    await db.automationRun.update({ where: { id: placement.runId }, data: { state: 'succeeded' } });
    await expect(readRun()).rejects.toMatchObject(refused);
    expect(await askHome()).toBe(403);
    await readsRefused();
    // The keys that this computer showed, the accepted one and the refused one, are in no log and in nothing either side keeps.
    const establishedActionKeys = [keyFrom(seedHere, 'machines.command.run'), keyFrom(seedHere, 'projects.list'),
      keyFrom(seedHere, 'scm.status.snapshot'), ...[seedHere, decodeBase64(otherSeed)].map(seed => keyFrom(seed, 'projects.sources.list'))];
    const probeKeys = startProbes.map(probe => keyFrom(seedHere, probe.actionId));
    expect([...shownActionKeys].filter(key => !probeKeys.includes(key)).sort()).toEqual(establishedActionKeys.sort());
    const kept = [harness.baseDir, configuration.happyHomeDir].map(folder => readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name), 'latin1')).join('\n'));
    const logged = homeLog.mock.calls.map(([line]) => String(line)).join('');
    for (const place of [...kept, readFileSync(logger.logFilePath, 'latin1')]) expect(place.includes(placement.runId)).toBe(true);
    expect(logged).toContain('"level"');
    for (const place of [...kept, readFileSync(logger.logFilePath, 'latin1'), logged]) {
      for (const key of [...shownActionKeys, heldStart.launchFacts.actionKeySeed!, otherSeed]) expect(place.includes(key)).toBe(false);
    }
  }, 240_000);
});
