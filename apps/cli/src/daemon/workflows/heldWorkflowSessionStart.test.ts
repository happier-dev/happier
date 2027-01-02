import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { projectAutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { WorkflowRunStartRequestV1Schema, projectWorkflowRequesterConfirmationInputV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { readPressedWorkflowMaterial } from './restrictedWorkflowRunClaimPlaintext';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { installVitestRnShim } from '../../../../ui/sources/dev/vitestRnShim';
installVitestRnShim();
import type { EnrolledRunAdmission } from './heldWorkflowAction';
import type { PluginHostBundledUiDeclaration } from '../../../../ui/sources/sync/domains/plugins/availability/bundledPluginUiArtifactInventory';
const packagedPlugins = vi.hoisted(() => ({ declarations: [] as PluginHostBundledUiDeclaration[] }));
vi.mock('../../../../ui/sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
  get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packagedPlugins.declarations; },
  BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [], BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
import { createAccountTokenForTests } from '../../../../ui/sources/dev/testkit/fixtures/accountToken';
import { createLegacyAccountEncryptionCurrentnessFixture } from '../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
vi.mock('socket.io-client', async (importOriginal) => {
  const boundaryPath = new URL('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness.ts', import.meta.url).href;
  const boundary = await import(boundaryPath);
  return boundary.createSocketIoClientBoundary(importOriginal);
});
vi.mock('react-native', async () => {
  const { createReactNativeWebRuntime } = await import('../../../../ui/sources/dev/testkit/runtime/reactNativeRuntime');
  return createReactNativeWebRuntime(undefined, () => import('../../../../ui/sources/dev/reactNativeStub'));
});
vi.mock('react-native-typography', async () => {
  const { createReactNativeTypographyMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography');
  return createReactNativeTypographyMock();
});
vi.mock('@shopify/react-native-skia', async () => {
  const { createReactNativeSkiaMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia');
  return createReactNativeSkiaMock();
});
vi.mock('expo-updates', async () => {
  const { createExpoUpdatesMock } = await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates');
  return createExpoUpdatesMock();
});
vi.mock('@more-tech/react-native-libsodium', () => import('libsodium-wrappers'));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('../../../../ui/sources/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('expo-file-system', async () => {
  const { createExpoFileSystemFileMock } = await import('../../../../ui/sources/dev/testkit/mocks/expoFileSystem');
  return createExpoFileSystemFileMock().module;
});
vi.mock('expo-image', () => ({ Image: 'Image' }));
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol/sessions/general';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, type AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { projectRequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { AcpCatalogDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { readAdmittedSessionStartValues, readRestrictedSessionBirthCarrier, readRestrictedSessionWorkflowStep } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { refuseStartToolServers } from '@/daemon/agentRuntime/prepareAdmittedSessionMcp';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { readBroughtPromptSources } from '@/daemon/agentRuntime/readAdmittedSessionPromptSources';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, afterEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { z } from 'zod';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveWorkflowQuestionDataKeyV1, deriveWorkflowRunQuestionKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { prepareAutomationKeptStartGrantV1, sealRetainedArmedWorkflowV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationKeptStartClaimV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { readKeptWorkflowSavedSettingsV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { WORKFLOW_ANSWER_META_KEY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { deriveWorkflowSessionInputLocalIdV2, readSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { INPUT_STOPPED_BEFORE_READ } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { cancelSessionInput } from '@/session/services/cancelSessionInput';
import * as daemonControl from '@/daemon/controlClient';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeSessionKeyDigestV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1, SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { openMachineSessionSecretGrantV1, RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER, SessionSecretGrantRequestV1Schema, type SessionSecretGrantRequestV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { enrollPresetRecipient } from '../../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { openWorkflowStepSessionOwnerFactsV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';

import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitResultV1Schema } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema, OpenedActionTriggerV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountGroupResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { SessionPendingEnqueueByMachineRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createRequesterAccountOperationContext } from '@/daemon/externalActions/executionAdmission';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import * as accountChanges from '@/api/observeAccountChanges';
import { decryptWithDataKey } from '@/api/encryption';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { encodeWorkflowRunDefinitionRevisionV1, WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { createWorkflowRunRevisionHistoryV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { ArtifactBlobReadResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createArtifactOwnerRecipientFixture, createKeepingArtifactHome, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { openServedSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { configuration } from '@/configuration';
import { createWithheldRequesterAccountSettings, rememberRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_RESUME_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AutomationRunCauseSchema } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { SessionCapabilitySelectionAuthoringV1Schema } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { SessionModelSelectionV2Schema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readRunProvidersV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { resolveWorkflowRunPoolSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import {
  computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialOtherV1,
  teamCredentialDirectMaterialPathV1, TeamCredentialDirectMaterialOpenRequestV1Schema,
  type TeamCredentialDirectMaterialMineResponseV1,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { readRestrictedSpawnTeamSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { createRequesterTeamCredentialDirectMaterialClient } from '@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient';
import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { refreshWorkflowPoolSignIns } from '@/daemon/connectedServices/sessionGrants/lendConnectedAccounts';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { reopenWaitingScopedSessions } from '@/daemon/sessions/reopenScopedSession';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { readScopedSessionRequester } from '@/daemon/spawn/scopedSessionLaunch';
import { commitRestrictedDaemonSessionBirth, readRestrictedSessionHttpAuthority } from '@/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { readKeptScopedSession, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { withRestrictedMachineStartupClient } from '@/daemon/testkit/restrictedMachineStartup.testkit';
import { createCliActionAutomationPortV1 } from '@/api/actionAutomations';
import { createCliWorkflowTriggerActions } from '@/session/actions/workflowTriggers';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { readKeptWorkflowStartContentProbesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { prepareRestrictedStartContentOmissionsV1, RestrictedStartLaunchProfileV1Schema } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { projectArmedWorkflowLaunchFactsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { createProductionDaemonWorkflowRuntime } from './daemonRuntime';
import { expectTeamAsk, startWithTeamAsk } from '@/session/creation/teamAsk.testkit';
import { projectSessionApprovalProfilePolicyV1 } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';
import { prepareHeldWorkflowSessionStart } from './heldWorkflowSessionStart';
import { readAcceptedWorkflowStep } from './heldWorkflowStepSession';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { admitWorkflowCheckoutForSession, createWorkflowStepReportPublication } from './workflowStepReports';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
import { resolveWorkflowAuthorizedSession } from './authorizedSession';
import { bindKeptStartToCredentials, bindPressedRestrictedStartToCredentials, bindRestrictedStartToCredentials } from './restrictedWorkflowRunClaimPlaintext';
import { retainWorkflowRequesterCredentials } from './requesterCustody';
import { runRetainedArmedWorkflow } from './retainedArmedWorkflow';
import { runInstalledRestrictedWorkflowFirstStart } from './runInstalledRestrictedWorkflowFirstStart';
import type { WorkflowClaimForCoordination } from './worker';
import { createRetainedArmedWorkflowFixture } from './retainedArmedWorkflow.testkit';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from './workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { enqueueWorkflowSessionInput } from './stepExecution';
import type { WorkflowJsonValue } from './input';
import { deriveWorkflowSessionCreationTag, runObservedWorkflowSessionStartup } from './workflowSessionStartup';
import { createProductionFreshWorkflowSessionConversation } from './sessionStepExecutor';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

type LaunchOptions = Parameters<typeof commitDaemonLaunchSession>[0]['options'];
/** The fields of a Session birth that the stand-in Home keeps. */
const SessionBirthSchema = z.looseObject({ tag: z.string(), preparedFinalSessionId: z.string(), dataEncryptionKey: z.string(),
  sharedMetadata: z.object({ ciphertext: z.string() }), ownerMetadata: SessionOwnerMetadataEnvelopeV1Schema, agentState: z.string().nullable() });

const homeId = 'srv_cliFixture';
const machineId = 'installed-machine';
const runId = '11111111-1111-4111-8111-111111111111';
const checkRunId = '33333333-3333-4333-8333-333333333333';
const secrets = { guest: new Uint8Array(32).fill(41), later: new Uint8Array(32).fill(42) };
const token = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub, sid: `${sub}-sign-in` })).toString('base64url')}.signature`;
const randomBytes = (length: number) => new Uint8Array(nodeRandomBytes(length));
const guestContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(45));
const teamModelAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const teamModel = {
  kind: 'team_credential_provider_model', teamId: 'team-a', resourceId: 'shared-openai', expectedResourceRevision: 7,
  deliveryMode: 'brokered', agentTargetKey: buildBackendTargetKeyV2(teamModelAgent), modelId: 'gpt-6-luna',
} as const satisfies TeamCredentialProviderModelSelectionV1;

/** Alice's Full computer, signed in as Alice, holding the one Run that Bob's device started there. */
async function withGuestRun(homeNames: keyof typeof secrets, run: (f: Awaited<ReturnType<typeof createFixture>>) => Promise<void>,
  accessClass: 'full' | 'restricted' = 'full') {
  await withRestrictedMachineStartupClient(async installed => {
    if (accessClass === 'full') {
      await installed.installUnsigned({ accountId: 'alice', machineId });
      await run(await createFixture(homeNames, installed));
      return;
    }
    const custodian = await enrollPresetRecipient(homeId, 'alice', 72, randomBytes);
    const { recipientEd25519Pk, signedXWingRecipient } = custodian.census;
    if (!recipientEd25519Pk || !signedXWingRecipient) throw new Error('Expected the computer owner’s keys');
    const installationBinding = await signMachineInstallationBindingV1({
      recoverySecret: new Uint8Array(32).fill(72), accountMlDsa65Pk: signedXWingRecipient.binding.mlDsa65Pk, randomBytes,
      payload: { v: 1, homeId, accountId: 'alice', machineId, installationId: installed.installationId,
        installationMlDsa65Pk: installed.installationMlDsa65Pk, installationXWingPk: installed.installationXWingPk },
    });
    if (!installationBinding) throw new Error('Expected the Restricted installation’s signed pairing');
    await installed.install({ binding: installationBinding, token: token('alice'),
      accountMlDsa65PublicKey: decodeBase64(signedXWingRecipient.binding.mlDsa65Pk, 'base64url') });
    await run(await createFixture(homeNames, installed, { installationBinding, custodianRecipient: { recipientEd25519Pk, signedXWingRecipient } }));
  });
}

type RunSignIns = NonNullable<NonNullable<StoredCredentials['heldWorkflowRun']>['birth']['signIns']>;
const anthropic = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
const pick = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
  'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId } } });
const pickPool = (groupId: string) => ({ v: 2 as const, bindingsByServiceId: {
  'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'group' as const, groupId } } });

async function createFixture(homeNames: keyof typeof secrets,
  installed: Readonly<{ installationId: string; installationMlDsa65Pk: string; installationXWingPk: string }>,
  pairing?: Required<Pick<NonNullable<z.infer<typeof ExternalActionExecutionAuthorizationV1Schema>['installationRecipient']>,
    'installationBinding' | 'custodianRecipient'>>) {
  const installation = await readOrCreateInstallationIdentity();
  const proof = (key: keyof typeof secrets) => createArtifactOwnerRecipientFixture({ homeId, accountId: 'bob', accountSecret: secrets[key] });
  const homeProof = await proof(homeNames);
  const runDataKey = randomBytes(32);
  const guest: StoredCredentials = { token: token('bob'), encryption: null,
    accountXWingPublicKey: new Uint8Array(Buffer.from((await proof('guest')).signedXWingRecipient.binding.xWingDraft11Pk, 'base64url')) };
  const held = bindHeldWorkflowRun({ ...guest }, { runId, birth: { runDataKey: encodeBase64(runDataKey),
    dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
      contentRoot: deriveAccountContentRootV2(secrets.guest), dataKey: runDataKey, randomBytes })),
    launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } });
  const order: string[] = [];
  const sessionReads: string[] = [];
  const folderChecks: unknown[] = [];
  const home = { custodyProof: undefined as NonNullable<z.infer<typeof ExternalActionExecutionAuthorizationV1Schema>['installationRecipient']>['custodianRecipient'],
    foreignBinding: undefined as NonNullable<z.infer<typeof ExternalActionExecutionAuthorizationV1Schema>['installationRecipient']>['installationBinding'],
    installationXWingPk: installed.installationXWingPk, recipientChanged: false, accessEnded: false, servesKeyCopy: false, sealsRequesterSignIn: false, keyCopy: null as string | null, grants: new Array<SessionSecretGrantRequestV1>() };
  const teamPicks = new Map<string, SessionTeamCredentialBindingIntentV1>();
  const sharedAccount = {
    lender: 'carol', borrower: 'bob', available: true, modelAllowed: true,
    withdraw(lenderToken: string) {
      expect(lenderToken).toBe(token(this.lender));
      this.available = false;
    },
  };
  const births: z.infer<typeof SessionBirthSchema>[] = [];
  const nativeLaunches: { sessionId: string; hasProviderCredential: boolean; teamModel?: SessionTeamCredentialBindingIntentV1 }[] = [];
  const startContentNotices: NonNullable<NonNullable<ReturnType<typeof readRestrictedSessionBirthCarrier>>['workflowStep']>['startContentNotice'][] = [];
  const toolNotices: Parameters<Parameters<typeof refuseStartToolServers>[1]>[0][] = [];
  const admittedStartValues: ReturnType<typeof readAdmittedSessionStartValues>[] = [];
  const bearers = new Set<string>();
  // The Home: it names one Session per tag and keeps what it was given.
  const rows = new Map<string, ReturnType<typeof createSessionRecordFixture>>();
  const machineEnvelopes = new Map<string, string>();
  let enrolledStepBearer: string | undefined;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: {},
    capabilities: { serverIdentity: { serverIdentityId: homeId } } })), { status: 200, headers: { 'content-type': 'application/json' } })));
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, sent, config) => {
    const path = new URL(String(url)).pathname;
    const bearer = String(config?.headers?.Authorization);
    if (path.endsWith('/execution-authorization')) {
      order.push('mint');
      bearers.add(bearer);
      const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(sent);
      expect(body.restrictedSpawnBeforeActionSelection).toEqual([]);
      if (body.enrolledWorkflowRunStep) enrolledStepBearer = bearer;
      return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-spawn', binding: {
        // What the Home signs for the sign-in the guest's device had it make for this computer.
        actionId: 'session.spawn_new', authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
        accountId: 'bob', custodianAccountId: 'alice', admittedMachineRole: 'use', serverIdentityId: homeId, machineId,
        installationId: installed.installationId, requestId: body.envelope.requestId, target: { kind: 'machine', machineId },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope),
        restrictedTarget: true, restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [],
        ...(home.sealsRequesterSignIn ? { sealsRequesterSignIn: true } : {}),
        ...(body.enrolledWorkflowRunStep ? { enrolledWorkflowRunStep: { ...body.enrolledWorkflowRunStep, pressed: true } } : {}),
      }, installationRecipient: { installationId: installed.installationId, installationMlDsa65PublicKey: installed.installationMlDsa65Pk,
        installationXWingPublicKey: home.installationXWingPk, accessClass: pairing ? 'restricted' : 'full', ...pairing,
        ...(home.custodyProof ? { custodianRecipient: home.custodyProof } : {}),
        ...(home.foreignBinding ? { installationBinding: home.foreignBinding } : {}),
      } }) };
    }
    if (path === '/v1/sessions') {
      if (home.recipientChanged) return { status: 409, data: { error: 'recipient_changed' } };
      if (home.accessEnded) return { status: 403, data: { error: 'credential_scope_denied' } };
      const body = SessionBirthSchema.parse(sent);
      const existing = rows.get(body.tag);
      order.push(existing ? 'rejoin' : 'birth');
      if (!existing) births.push(body);
      const row = existing ?? createSessionRecordFixture({ id: body.preparedFinalSessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
        metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata, agentState: body.agentState,
        dataEncryptionKey: body.dataEncryptionKey, share: null });
      rows.set(body.tag, row);
      return { status: 200, data: { created: !existing, session: { id: row.id, encryptionMode: 'e2ee' } } };
    }
    if (path.startsWith('/v1/access-keys/')) {
      order.push('key');
      expect(bearer).toBe(enrolledStepBearer ?? 'Bearer ' + token('bob'));
      const sessionId = decodeURIComponent(path.split('/')[3]);
      if (machineEnvelopes.has(sessionId)) return { status: 409, data: { error: 'Access key already exists' } };
      const { machineEnvelope } = z.object({ machineEnvelope: z.string() }).parse(sent);
      machineEnvelopes.set(sessionId, machineEnvelope);
      return { status: 200, data: { success: true } };
    }
    if (path.endsWith('/machine-secret-grants')) {
      const body = SessionSecretGrantRequestV1Schema.parse(sent);
      if (body.operation === 'pick') {
        expect(bearer).toBe(`Bearer ${token(sharedAccount.borrower)}`);
        expect(bearer).not.toBe(`Bearer ${token(sharedAccount.lender)}`);
        expect(config?.headers?.[RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER]).toBe('home-signed-spawn');
        if (!sharedAccount.available) return { status: 400, data: { ok: false, error: 'grant_invalid', reason: 'access_removed' } };
        if (!sharedAccount.modelAllowed) return { status: 400, data: { ok: false, error: 'grant_invalid', reason: 'model_not_allowed' } };
        expect(body.teamCredentialBindings).toHaveLength(1);
        teamPicks.set(body.sessionId, body.teamCredentialBindings[0]!);
        return { status: 200, data: { ok: true, grants: [] } };
      }
      // The Session's own process asks for its grants here too.
      if (body.operation === 'read') return { status: 200, data: { ok: true, grants: home.grants.flatMap(kept => kept.operation === 'set' && kept.sessionId === body.sessionId ? kept.grants : []) } };
      order.push('grants');
      home.grants.push(body);
      return { status: 200, data: { ok: true, grants: [] } };
    }
    // The Agent never got the step's message, so nothing waits in the Session.
    if (path.includes('/pending')) throw new AxiosError('Not found', 'ERR_BAD_REQUEST', undefined, undefined,
      { status: 404, data: { error: 'not-found' }, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } });
    throw new Error(`Unexpected POST ${path}`);
  });
  vi.spyOn(axios, 'put').mockImplementation(async () => ({ status: 409, data: { error: 'machine-envelope-already-set' } }));
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: guestContentKeyFingerprint, ...homeProof }) };
    if (path.endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
    // The computer of somebody else this Workflow runs on. The Home says how the guest's Sessions start there only when asked.
    if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId, kind: 'persistent', storageMode: 'plain',
      active: true, revokedAt: null, replacedByMachineId: null, access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use',
        resourceMode: 'plain', accessState: 'ready', ...(config?.headers?.[MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]
          && config.headers.Accept === MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 ? { sessionStart: 'scoped' } : {}) } } } };
    const row = [...rows.values()].find(({ id }) => path === `/v2/sessions/${id}`);
    // As the Home answers a computer about a Session that was moved away from it or deleted.
    if (!row && /^\/v2\/sessions\/[^/]+$/u.test(path)) return { status: 404, data: { error: 'Session not found' } };
    if (!row) throw new Error(`Unexpected GET ${path}`);
    sessionReads.push(row.id);
    // The computer's own sign-in gets the key sealed to the computer, never the guest's own copy.
    const servesKeyCopy = home.servesKeyCopy && config?.headers?.Authorization !== `Bearer ${token('alice')}`;
    const acceptedTeamCredentialBinding = teamPicks.get(row.id);
    return { status: 200, data: { session: { ...row, ...(servesKeyCopy ? {} : { dataEncryptionKey: null }),
      ...(acceptedTeamCredentialBinding ? { acceptedTeamCredentialBinding } : {}) }, accessKey: { machineEnvelope: home.keyCopy ?? machineEnvelopes.get(row.id) ?? null }, restrictedRuntimeAdmission: { v: 1 } } };
  });
  // The loop's own context owner, with the start facts the guest's device sealed.
  const admission = { actorAccountId: 'bob', custodianAccountId: 'alice', machineId, installationId: installation.installationId,
    role: 'use' as const, encryptionMode: 'plain' as const };
  const resolveContext = async (mode: 'plain' | 'e2ee' = 'plain') => ({ serverIdentityId: homeId, ...await createWorkflowActionContextResolver(
    async () => ({ agentStartPolicySnapshot: held.heldWorkflowRun!.birth.launchFacts } as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>),
    undefined, async () => ({ machineAdmission: { ...admission, encryptionMode: mode }, verifyMachineAdmissionCurrent: async () => true }))({
    runId, sessionStartup: true, workDepth: 0, workspace: { machineId, directory: process.cwd() },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'guest-start', requester: { accountId: 'bob', serverId: homeId } } },
  }) });
  const prepare = async (credentials: StoredCredentials = held, creationKey = `workflow:${runId}:step`,
    connectedServices?: ConnectedServiceBindingsV2, isAcceptedStep: Parameters<typeof prepareHeldWorkflowSessionStart>[0]['isAcceptedStep'] = () => true, agentTarget?: AgentExecutionTargetV1,
    botStart?: { memoryEnabled?: boolean }, profileId?: string, modelSelection?: SessionModelSelection,
    capabilitySelection?: import('@happier-dev/protocol').SessionCapabilitySelectionV1,
    promptStack?: import('@happier-dev/protocol/prompts/library/promptStacksV1').PromptStackEntryV1[],
    pressed?: Parameters<typeof prepareHeldWorkflowSessionStart>[0]['pressed'], initialWorkCapacityLimit?: number,
    lifetime?: Pick<Parameters<typeof prepareHeldWorkflowSessionStart>[0], 'homeReadConnection' | 'signal'>) => {
    const input = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey,
      executionTarget: { serverId: configuration.activeServerId, machineId }, directory: { kind: 'path', path: process.cwd() },
      agentTarget: agentTarget ?? { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, ...(connectedServices ? { connectedServices } : {}),
      ...(botStart ? { identity: { bot: { kind: 'bot' } }, ...botStart } : {}), ...(profileId ? { profileId } : {}), ...(modelSelection ? { modelSelection } : {}),
      ...(capabilitySelection ? { capabilitySelection } : {}), ...(promptStack ? { promptStack } : {}) }));
    return prepareHeldWorkflowSessionStart({ credentials, runId, creationKey, workDepth: 1, admission: { input, context: await resolveContext(pressed?.accountCurrentness.mode),
      ...(initialWorkCapacityLimit === undefined ? {} : { startSettingsApplied: {
        coordinationWorkAtOnce: { value: { limit: initialWorkCapacityLimit }, source: 'member' as const },
      } }),
    }, ...(pressed ? { pressed } : {}),
      serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: 'http://home.test', machineId,
      installation, isCurrent: async () => true, isAcceptedStep, ...lifetime });
  };
  // The computer itself is signed in as Alice; only the signed start says whose Session this is.
  const launch = async ({ authorization }: Pick<Awaited<ReturnType<typeof prepare>>, 'authorization'>, options?: LaunchOptions) => {
    const committed = await commitDaemonLaunchSession({
      api: { getOrCreateSession: async () => { throw new Error('The owner of the computer must not create this Session'); } },
      credentials: { token: token('alice'), encryption: null }, directory: '/repo', onCommitted: () => { order.push('receipt'); },
      options: options ?? { directory: '/repo', spawnActionContext: { externalActionExecutionAuthorization: authorization } } });
    if (committed.ok && committed.session.attachPayload?.restrictedSessionRuntime) order.push('attach');
    return committed;
  };
  return { rows, installation, installed, pairing, home, teamPicks, sharedAccount, homeProof, recipientFingerprint: projectVerifiedOtherResourceRecipientV1(homeProof.signedXWingRecipient.binding).bindingFingerprint, guest, held, admission, runDataKey, order, sessionReads, folderChecks, births, nativeLaunches, toolNotices, startContentNotices, admittedStartValues, bearers, post, prepare, launch, resolveContext };
}

/** The Workflow startup of this computer up to the Session launch, for one prepared step. */
async function runStartup(f: Awaited<ReturnType<typeof createFixture>>, started: Awaited<ReturnType<typeof f.prepare>>, credentials = f.held,
  requested: Pick<Parameters<typeof runObservedWorkflowSessionStartup>[0], 'creationKey' | 'request' | 'onObservation'> = {
    creationKey: `workflow:${runId}:step`, onObservation: async () => {},
    request: { credentials, directory: process.cwd(), machineId, accountEncryptionCurrentness: null, workDepth: 1,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } },
  nativeRefusal?: Readonly<{ type: 'error'; errorCode: 'INVALID_REQUEST'; errorMessage: string }>,
  onNativeStart?: (sessionId: string, start: typeof started.authorization, options: LaunchOptions) => Promise<void>) {
  const operations = createHostActionOperationRuntime({ serverId: configuration.activeServerId, machineId,
    resolveAccountId: async () => 'alice', generateOperationId: () => 'held-step-operation',
    custodyBinding: { serverId: configuration.activeServerId, installationId: f.installation.installationId } });
  const rpcContext = createRequesterAccountOperationContext({ machineId, custodianAccountId: 'alice', installationIdentity: f.installation })(
      // Only the Machine's own encryption mode is read from its Home connection here.
      { getMachineEncryptionMode: () => 'plain' } as Parameters<ReturnType<typeof createRequesterAccountOperationContext>>[0], { authorization: started.authorization, isCurrent: async () => true });
  return await runWithServerHttpBaseUrl('http://home.test', () => runObservedWorkflowSessionStartup({ ...requested,
    actionAdmission: started.admission }, { serverId: configuration.activeServerId, machineId,
    rpcContext,
    observeExecution: operations.observeExecution, readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
    sessionCreationInstallation: f.installation,
    machineActionDirectTargetTransport: { machineId, invoke: async (method, request, options) => {
      if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
        f.folderChecks.push(options?.rpcContext?.machineAdmission);
        return await prepareSessionCreationTarget({ request: SessionCreationTargetPreparationRequestV1Schema.parse(request) });
      }
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: Object.fromEntries(['cli.claude', 'cli.codex'].map(id => [id, {
        ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } }])) };
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: Object.fromEntries([['claude', 'Claude'], ['codex', 'Codex'], ['customAcp', 'Custom']].map(([id, title]) => [id, { id, title,
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }])) } };
      throw new Error(`Unexpected Machine boundary: ${method}`);
    } },
    transport: operation => ({
      // The native runner is the boundary. Everything up to its launch is the real owner.
      spawn: async (request, options) => {
        if (nativeRefusal) return nativeRefusal;
        const committed = await f.launch(started, { ...request,
          spawnActionContext: { ...options?.localActionContext, ...operation }, projectSetupOperation: operation });
        if (!committed.ok) return committed.result;
        const startValues = readAdmittedSessionStartValues(started.authorization);
        f.admittedStartValues.push(startValues);
        await refuseStartToolServers(startValues?.mcp, async notice => {
          f.toolNotices.push(notice);
        });
        const notice = readRestrictedSessionWorkflowStep(started.authorization)?.startContentNotice;
        if (notice) f.startContentNotices.push(notice);
        const teamModel = committed.session.attachPayload?.snapshot?.acceptedTeamCredentialBinding;
        f.nativeLaunches.push({ sessionId: committed.session.sessionId,
          hasProviderCredential: 'HAPPIER_SESSION_PROVIDER_KEY_1' in (committed.session.restrictedEnvironment ?? {}),
          ...(teamModel ? { teamModel } : {}) });
        // The Session runs now, and the Home serves the guest's own sign-in its key.
        Object.assign([...f.rows.values()].find(({ id }) => id === committed.session.sessionId)!, { active: true });
        f.home.servesKeyCopy = true;
        await onNativeStart?.(committed.session.sessionId, started.authorization, committed.session.options);
        return { type: 'success', sessionId: committed.session.sessionId, sessionCreationOutcome: committed.session.sessionCreationOutcome };
      },
      resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
    }),
    observeOperation: (operation, options) => operations.handlers.getV2({ operationId: operation.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      ...(options.includeSetupReview ? { includeSetupReview: true } : {}),
      ...(options.sinceRevision !== undefined ? { sinceRevision: options.sinceRevision } : {}) },
      { ...rpcContext, ...(options.signal ? { signal: options.signal } : {}) }),
    cancelOperation: async operation => operations.runner.cancel({ accountId: 'bob', machineId }, operation.operationId), cleanupOnFailure: async () => {},
  }));
}

/** The Home's side of a guest's rule that waits: the rule's row, its check Run and the guest's questions. */
async function serveWaitingRule(f: Awaited<ReturnType<typeof createFixture>>, state: 'succeeded' | 'failed') {
  const artifacts = createKeepingArtifactHome('bob', {});
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } },
    capabilities: { serverIdentity: { serverIdentityId: homeId } } }))));
  const checkKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
    contentRoot: deriveAccountContentRootV2(secrets.guest), dataKey: randomBytes(32), randomBytes }));
  const post = vi.mocked(axios.post).getMockImplementation()!;
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, sent, config) => {
    const path = new URL(String(url)).pathname;
    // The check runs with its own key, which the guest's devices hold and this computer doesn't.
    if (path === '/v3/automations/runs/workflow-storage') return { status: 200, data: { observation: 'terminal',
      run: WorkflowRunSummaryV1Schema.parse({ sourceArtifactId: null, ownerAccountId: 'bob', visibleTeamId: null, id: checkRunId,
        origin: { kind: 'direct' }, state, revision: 1, machineId, workflowCustodyState: 'settled', originDeliveryAckRevision: null,
        finishedAt: '2026-01-01T00:00:00.000Z', attentionSeenFailureAt: null, failureUnseen: false, invocationAttentionRequired: false,
        attentionRequired: false, availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }),
      resultEnvelope: JSON.stringify({ t: 'encrypted', c: Buffer.alloc(80, 7).toString('base64') }),
      keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: checkRunId, ownerAccountId: 'bob', visibleTeamId: null,
        encryptionMode: 'e2ee', access: 'owner', ownerAccountCurrentness: { mode: 'e2ee', version: 1,
          contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(45)) },
        dataEncryptionKey: checkKey, callerDataEncryptionKey: checkKey, recipients: [] }) } };
    return path.startsWith('/v1/artifacts') ? artifacts.handle('POST', path, sent, config) : post(url, sent, config);
  });
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    return path.startsWith('/v1/artifacts') ? artifacts.handle('GET', path, undefined, config) : get(url, config);
  });
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    const path = new URL(String(config.url)).pathname;
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [{
      automationId: 'automation', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'bob',
      actionIds: ['session.spawn_new'], phase: 'before', mode: 'wait', onFailure: 'ask',
      ownDefinitionEnvelope: { t: 'encrypted', c: Buffer.alloc(80, 7).toString('base64') } }] }) };
    if (path === AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1) return { status: 200, data: AutomationActionAdmitResultV1Schema.parse({ results: [
      { kind: 'admitted', automationId: 'automation', triggerId: 'before', runId: checkRunId }] }) };
    throw new Error(`Unexpected request ${path}`);
  });
  vi.spyOn(accountChanges, 'observeAccountChanges').mockReturnValue({ dispose: async () => {} });
  const store = (credentials: StoredCredentials) => createCliApprovalsArtifactStore({ credentials, serverIdentityId: homeId,
    serverHttpBaseUrl: 'http://home.test', getAccountEncryptionMode: async () => 'e2ee' });
  return { artifacts, store,  guest: store({ token: f.guest.token, encryption: { type: 'legacy', secret: secrets.guest } }) };
}

/** The guest's Run with their own rule before each Session, and the value their device sealed for its questions. */
const withWaitingRule = (f: Awaited<ReturnType<typeof createFixture>>, asker: keyof typeof secrets | null = 'guest') =>
  bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth,
    sessionStartRules: [OpenedActionTriggerV1Schema.parse({ automationId: 'automation', triggerId: 'before', triggerRevision: 1,
      trigger: { kind: 'action', phase: 'before', mode: 'wait', onFailure: 'ask', actionIds: ['session.spawn_new'] } })],
    ...(asker ? { questionKey: encodeBase64(deriveWorkflowRunQuestionKeyV1(deriveAccountContentRootV2(secrets[asker]), { homeId, runId })) } : {}) } });

/** The guest's own Workflow of only Action steps, run here by the installed coordinator. */
async function runActionSteps(f: Awaited<ReturnType<typeof createFixture>>,
  actions: readonly Readonly<{ id: string; actionId: string; input: Record<string, WorkflowJsonValue> }>[], credentials = f.held,
  /** The Session whose Agent started this Workflow. */
  starter?: Awaited<ReturnType<typeof startWithTeamAsk>>) {
  const witness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(45)) };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: actions.map(({ id, actionId, input }) => ({ kind: 'action', id, actionId,
    input: Object.fromEntries(Object.entries(input).map(([field, value]) => [field, { kind: 'literal', value }])) })) };
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'e2ee', runDataKey: f.runDataKey, randomBytes,
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'bob', runId }, acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({
      startedBy: starter ? 'agent' : 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, inputs: {}, machineId,
      materializedLeaves: actions.map(({ id, actionId, input }) => ({ sourceKey: '$root', blockId: id, kind: 'action', actionId, selection: {},
        executionTarget: { kind: 'session' }, authoredWorkspace: { kind: 'inherit' }, actionInput: input,
        actionContract: { inputSchema: { type: 'object' }, outputSchema: { type: 'object' } } })),
      source: { kind: 'inline' }, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() } },
      origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'guest-start', requester: { accountId: 'bob', serverId: homeId } },
        ...(starter ? { actionPolicy: { authority: 'account_automation', approvalProfileId: starter.approvalProfileId,
          approvalProfileTeamOrGroupDerived: starter.approvalProfileTeamOrGroupDerived } } : {}) },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }) }));
  const { dataEncryptionKey } = f.held.heldWorkflowRun!.birth;
  const storage = createWorkflowRunStorageTestkit({ accountId: 'bob', machineId, runId, origin: { kind: 'direct' }, acceptedEnvelope,
    keyCensus: { ...createPlainWorkflowRunKeyCensusFixture({ runId, accountId: 'bob' }), encryptionMode: 'e2ee', ownerAccountCurrentness: witness,
      dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey } });
  const messages: string[] = [];
  const run = await (await installGuestCoordinator(f, credentials, storage, sessionId => { messages.push(sessionId); }))(
    { runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness: witness });
  const steps = storage.rows().map(({ index, contentEnvelope }) => openWorkflowProgressStoredEnvelopeV1({ mode: 'e2ee', runDataKey: f.runDataKey,
    binding: { v: 1, purpose: 'invocation_progress', accountId: 'bob', runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal, attempt: index.attempt }, envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope) }));
  return { run, messages, steps };
}

const admitWorkflowCheckoutWithIsolationOff: NonNullable<CliActionDepsParams['admitRequesterArtifactCheckout']> =
  (context, runsAsMember) => admitWorkflowCheckoutForSession(() => ({
    enabled: false, status: { kind: 'disabled' }, workspaceRoots: [],
  }), context, runsAsMember);

/** This computer's own coordinator for a Run with the guest's credentials, over the Home's Run storage. */
async function installGuestCoordinator(f: Awaited<ReturnType<typeof createFixture>>, credentials: StoredCredentials,
  storage: ReturnType<typeof createWorkflowRunStorageTestkit>, onMessage: (sessionId: string, input: SessionPendingEnqueueByMachineRequestV1) => void | Promise<void>,
  /** What this computer answers about its Agents. */
  answers: Readonly<Record<string, unknown>> = {},
  nativeRefusal?: Parameters<typeof runStartup>[4],
  onNativeStart?: Parameters<typeof runStartup>[5],
  enrolledRunAdmission?: EnrolledRunAdmission) {
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (url, sent, config) => new URL(String(url)).pathname === '/v3/automations/runs/workflow-storage'
    ? { status: 200, data: await storage.execute(sent as WorkflowRunStorageTestkitOperation) } : post(url, sent, config));
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => new URL(String(url)).pathname === '/v2/account/settings'
    ? { status: 200, data: { content: null, version: 0 } } : get(url, config));
  await (await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
    resolveExecutablePluginRuntimeRegistry({ contributes: getResolvedContributionRegistry() }) })).release();
  const coordinate = createProductionDaemonWorkflowRuntime({ credentials, accountId: 'bob',
    serverId: configuration.activeServerId, admitWorkflowCheckout: admitWorkflowCheckoutWithIsolationOff }).createCoordinatorForMachine({
      machineId, serverIdentityId: homeId, installationIdentity: f.installation, enrolledRunAdmission,
      requesterWorkAttributionV1: { serverId: homeId, accountId: 'bob', machineId, installationId: f.installation.installationId },
      // This computer can't read the guest's Settings, so their Run brings none.
      savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, settingsWithheld: true, machineAdmission: f.admission,
        snapshot: createWithheldRequesterAccountSettings(credentials, 0), serverHttpBaseUrl: 'http://home.test', isCurrent: async () => true }),
      resolveActionRequesterContext: async () => ({ machineAdmission: enrolledRunAdmission?.machineAdmission ?? f.admission, verifyMachineAdmissionCurrent: async () => true }),
      machineAdmissionTransport: async request => { await onMessage(request.sessionId, SessionPendingEnqueueByMachineRequestV1Schema.parse(request)); return { status: 'accepted', localId: request.localId }; },
      machineActionDirectTargetTransport: { machineId, invoke: async method => {
        if (method in answers) return answers[method];
        throw new Error(`Unexpected Machine boundary: ${method}`);
      } },
      sessionStartup: async request => {
        const started = await prepareHeldWorkflowSessionStart({ credentials, runId, creationKey: request.creationKey, workDepth: request.request.workDepth ?? 0,
          admission: request.actionAdmission!, pressed: enrolledRunAdmission?.pressed, serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: 'http://home.test', machineId,
          installation: f.installation, isCurrent: async () => true, isAcceptedStep: request.isAcceptedStep ?? (() => false) });
        return await runStartup(f, started, credentials, request, nativeRefusal, onNativeStart);
      },
    });
  return (claim: Parameters<typeof coordinate>[0]) => runWithServerHttpBaseUrl('http://home.test', () => coordinate(claim));
}

const createSessionInput = (extra: Record<string, WorkflowJsonValue> = {}) => ({ executionTarget: { serverId: configuration.activeServerId, machineId },
  directory: { kind: 'path', path: process.cwd() }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, ...extra });

let sentVersion = 0;
/** The guest's App keeps this computer up to date about what the guest switched off. */
const sentChoices = (createSession: 'allowed' | 'off') => rememberRequesterActionChoices('bob', { settingsVersion: ++sentVersion, settings: normalizeActionsSettingsV1({ v: 1,
  actions: createSession === 'off' ? { 'session.spawn_new': { disabledSurfaces: ['agent'] } } : {} }) });

/** What the vendor Session sent to the Home after reading its real queued input. */
async function serveCompletedGuestTurn(f: Awaited<ReturnType<typeof createFixture>>, input: SessionPendingEnqueueByMachineRequestV1,
  answer: string, explicitReply = false, requesterToken = token('bob')) {
  const { sessionId, localId, content } = input;
  const birth = f.births.find(({ preparedFinalSessionId }) => preparedFinalSessionId === sessionId);
  if (!birth) throw new Error('The Session did not start for the guest');
  const dataKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
    dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
  if (!dataKey) throw new Error('The guest cannot open its Session');
  const cipher = createSessionDataKeyCipher(dataKey);
  const opened = content.t === 'encrypted' ? await cipher.open(content.c) : null;
  const meta = opened?.status === 'authenticated' && typeof opened.value === 'object' && opened.value !== null
    ? Reflect.get(opened.value, 'meta') : undefined;
  const request = readSessionInputRequest(meta, 'stored');
  if (request?.producer !== 'workflow') throw new Error('The vendor did not receive workflow input');
  const { runId, invocationRecordId } = request.workflow;
  const now = Date.now();
  const user = { id: 'guest-input', seq: 1, localId, sidechainId: null, createdAt: now, updatedAt: now, content };
  const response = { id: 'guest-answer', seq: 2, localId: null, sidechainId: null, createdAt: now, updatedAt: now,
    content: { t: 'encrypted', c: await cipher.seal({ role: 'agent', content: { type: 'text', text: answer },
      meta: { runtimeTurnId: 'guest-turn', [WORKFLOW_ANSWER_META_KEY_V1]: { runId, invocationRecordId } } }) } };
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const parsed = new URL(String(url));
    const base = `/v1/sessions/${sessionId}`;
    const request = `/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(localId)}`;
    if (!parsed.pathname.startsWith(base) && !parsed.pathname.startsWith(request)) return get(url, config);
    expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
    if (parsed.pathname === `${base}/turns`) return { status: 200, data: buildSessionTurnsProjectionV1({
      sessionId, updatedAt: now, turns: [{ turnId: 'guest-turn', status: 'completed', startedAt: now, updatedAt: now,
        terminalAt: now, transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], finalAssistantMessageSeq: 2, endSeqInclusive: 2 } }],
    }) };
    if (parsed.pathname === `${request}/reply`) return { status: 200, data: explicitReply
      ? { v: 1, status: 'available', progress: { v: 1, mode: 'wait', acceptedTurnId: 'guest-turn', disposition: 'observing',
        outcome: { kind: 'answer', result: { sessionId, messageId: response.id } } } }
      : { v: 1, status: 'none' } };
    if (parsed.pathname === request) return { status: 200, data: { message: user } };
    if (parsed.pathname === `${base}/messages`) return { status: 200, data: { hasMore: false, messages: [user, response]
      .filter(row => parsed.searchParams.has('messageId') ? row.id === parsed.searchParams.get('messageId')
        : row.seq > Number(parsed.searchParams.get('afterSeq') ?? 0)) } };
    return get(url, config);
  });
}

const stepStartRuleName = 'Confirm the guest Session start';
const stepStartRule = {
  automationId: 'guest-check', triggerId: OpenedActionTriggerV1Schema.shape.triggerId.parse('before-step'), triggerRevision: 1,
  trigger: OpenedActionTriggerV1Schema.shape.trigger.parse({ kind: 'action', phase: 'before',
    actionIds: [SESSION_SPAWN_NEW_ACTION_ID_V1], mode: 'wait', onFailure: 'refuse' }),
  name: stepStartRuleName,
};
const stepStartRefusal = { code: 'target_unavailable', details: { kind: 'automatic_check_start_refusal',
  automationId: stepStartRule.automationId, triggerId: stepStartRule.triggerId, reason: 'start_unavailable', name: stepStartRuleName } };

describe('prepareHeldWorkflowSessionStart', () => {
  it.each(['connection refused', 'restart page'] as const)('keeps a held step waiting when its mint gets %s', async fault => {
    await withGuestRun('guest', async f => {
      const connected = Promise.withResolvers<void>();
      let update: Parameters<HomeReadConnection['subscribe']>[0] | undefined;
      const homeReadConnection: HomeReadConnection = {
        read: () => ({ phase: 'offline' }),
        subscribe(listener) {
          update = listener;
          connected.resolve();
          return () => { update = undefined; };
        },
      };
      const controller = new AbortController();
      f.post.mockImplementationOnce(async () => {
        if (fault === 'connection refused') throw new SavedHttpHomeUnavailableError({
          status: 'server_unreachable', errorMessage: 'Home identity probe failed: network',
        });
        return { status: 503, data: 'Restarting',
          headers: { 'x-happier-retry-reason': 'server_restarting', 'retry-after': '1' } };
      });
      const preparation = f.prepare(undefined, undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, undefined, undefined, { homeReadConnection, signal: controller.signal });
      try {
        expect(await Promise.race([connected.promise.then(() => 'waiting'),
          preparation.then(() => 'settled', () => 'failed')])).toBe('waiting');
        update?.({ phase: 'online', lastConnectedAt: 1 });
        const started = await f.launch(await preparation);
        expect(started).toMatchObject({ ok: true, session: { created: true } });
        const [attempted, resumed] = f.post.mock.calls;
        expect(resumed?.slice(0, 2)).toEqual(attempted?.slice(0, 2));
        expect(f.rows.size).toBe(1);
      } finally { controller.abort(); }
    });
  });

  it('refuses an encrypted enrolled step on its carried Before rule without opening an occurrence', async () => {
    await withGuestRun('guest', async f => {
      const credentials = bindPressedRestrictedStartToCredentials({ token: token('alice'), encryption: null }, runId, 'bob', {
        birth: { ...f.held.heldWorkflowRun!.birth, sessionStartRules: [stepStartRule] },
        accountXWingPublicKey: encodeBase64(f.guest.accountXWingPublicKey!),
        accountXWingPublicKeyFingerprint: f.recipientFingerprint,
      });
      const started = await f.prepare(credentials, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, { runId, accountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: guestContentKeyFingerprint }, recipientFingerprint: f.recipientFingerprint });
      await expect(runStartup(f, started, credentials)).rejects.toMatchObject(stepStartRefusal);
      expect(f.rows.size).toBe(0);
    }, 'restricted');
  });

  it.each(['no rules', 'matching rule', 'matching notify', 'different subject', 'different filter', 'unreadable start content', 'guidance off', 'guidance on'] as const)(
    'starts a plain enrolled step with only the installed Restricted credential: %s', async which => {
    await withRestrictedMachineStartupClient(async installed => {
      await installed.installUnsigned({ accountId: 'alice', machineId });
      const installation = await readOrCreateInstallationIdentity();
      const scope = { v: 1, homeId, machineId, installationId: installation.installationId };
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'alice', sid: 'installed',
        provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' }, restrictedMachine: scope,
      })).toString('base64url')}.signature`;
      const f = which === 'no rules' ? undefined : await createFixture('guest', installed);
      const launchProfile = RestrictedStartLaunchProfileV1Schema.parse({
        id: 'guest-preset', name: 'Guest Preset', environmentVariables: [{ name: 'WORK_MODE', value: 'guest-preset' }],
        createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false,
      });
      const startEnvironments = [{ selection: { profileId: launchProfile.id }, launchProfile, values: { RUN_TOKEN: 'fixture-guest-variable' } }];
      const rule = { ...stepStartRule, trigger: { ...stepStartRule.trigger,
        subject: { kind: 'machine' as const, serverId: homeId, machineId: which === 'different subject' ? 'other-machine' : machineId },
        filter: { v: 1 as const, all: [{ op: 'eq' as const, field: '/actionId',
          value: which === 'different filter' ? 'other-action' : SESSION_SPAWN_NEW_ACTION_ID_V1 }] },
      } };
      const planStepsGuidance = which === 'guidance off' ? false : which === 'guidance on' ? true : undefined;
      let sessionStartRules: Awaited<ReturnType<ReturnType<typeof createCliWorkflowTriggerActions>['openOwnActionTriggers']>> =
        f && which !== 'unreadable start content' && planStepsGuidance === undefined ? [rule] : [];
      if (which === 'matching notify' && f) {
        const { automationId, triggerId, triggerRevision } = rule;
        const { actionIds, phase } = rule.trigger;
        const trigger = { kind: 'action' as const, phase, actionIds, mode: 'notify' as const };
        const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, automationId, triggerId, triggerRevision, triggerKind: 'action' }, definition: trigger });
        const serverHttpBaseUrl = 'http://notify-home.test';
        const get = vi.mocked(axios.get).getMockImplementation()!;
        vi.mocked(axios.get).mockImplementation((url, config) =>
          String(url) === serverHttpBaseUrl + '/v1/account/encryption/currentness'
            ? Promise.resolve({ status: 200, data: createAccountEncryptionCurrentnessFixture() }) : get(url, config));
        const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
          expect(config.url).toBe(`${serverHttpBaseUrl}/v3/automations/${automationId}?hostedWorkflowSite=1`);
          return { status: 200, data: { id: automationId, name: stepStartRuleName, description: null, enabled: true,
            targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [], templateCiphertext: 'fixture', triggers: [{ id: triggerId, revision: triggerRevision,
              enabled: true, createdAt: 1, updatedAt: 1, ...trigger, triggerDefinitionEnvelope: JSON.stringify(envelope) }] } };
        });
        try {
          const actions = createCliWorkflowTriggerActions({ credentials: { token: f.guest.token, encryption: null },
            serverHttpBaseUrl, resolveWorkflow: async () => { throw new Error('Unexpected Workflow read'); } });
          sessionStartRules = await actions.openOwnActionTriggers([{ automationId, triggerId, triggerRevision,
            workflowId: 'notify-workflow', workflowRevision: 1, ownerAccountId: 'bob', phase, actionIds, mode: 'notify',
            ownDefinitionEnvelope: envelope }], { beforeWithNames: true });
        } finally {
          request.mockRestore();
          vi.mocked(axios.get).mockImplementation(get);
        }
      }
      const codingPromptBehaviorV1 = planStepsGuidance === undefined ? undefined
        : accountSettingsParse({ codingPromptBehaviorV1: { v: 1, planStepsGuidance } }).codingPromptBehaviorV1;
      const credentials = bindPressedRestrictedStartToCredentials({ token, encryption: null }, runId,
        'bob', null, { providers, providerKeys }, { defaultsByAgentTargetKey: {}, accounts: [], providers, providerKeys,
          ...(sessionStartRules.length ? { sessionStartRules } : {}), startEnvironments,
          ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}),
          ...(which === 'unreadable start content' ? { startContentOmissions: ['project_setup', 'git_identity'] } : {}) });
      const creationKey = `workflow:${runId}:step`;
      const machineAdmission = { actorAccountId: 'bob', custodianAccountId: 'alice', machineId,
        installationId: installation.installationId, role: 'use' as const, encryptionMode: 'plain' as const };
      const target = { kind: 'machine', machineId };
      const posts: string[] = [];
      const sessionId = 'plain-step-session';
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, sent, config) => {
        expect(String(config?.headers?.Authorization)).toBe(`Bearer ${token}`);
        const path = new URL(String(url)).pathname;
        posts.push(path);
        if (path.endsWith('/execution-authorization')) {
          const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(sent);
          expect(body).toMatchObject({ envelope: { v: 1, requestId: creationKey, input: { creationKey } },
            enrolledWorkflowRunStep: { runId, creationKey } });
          expect(body.armedActionKey).toBeUndefined();
          expect(JSON.stringify(sent)).not.toContain('fixture-work-key');
          return { status: 200, data: { v: 1, token: 'home-signed-spawn', binding: {
            actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: 'plain', accountId: 'bob', custodianAccountId: 'alice', admittedMachineRole: 'use',
            serverIdentityId: homeId, machineId, installationId: installation.installationId, requestId: creationKey, target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope), restrictedTarget: true,
            enrolledWorkflowRunStep: { runId, creationKey, pressed: true },
          } } };
        }
        if (path === '/v1/sessions') {
          expect(sent).toMatchObject({ encryptionMode: 'plain', originKind: 'run_step', originRunId: runId, workDepth: 1, dataEncryptionKey: null });
          f?.rows.set(creationKey, createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain' }));
          return { status: 200, data: { created: true, session: { id: sessionId, encryptionMode: 'plain' } } };
        }
        expect(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toBeDefined();
        if (path === `/v1/access-keys/${sessionId}/${machineId}`) {
          expect(sent).not.toHaveProperty('machineEnvelope');
          return { status: 200, data: { success: true } };
        }
        expect(path).toBe(`/v1/sessions/${sessionId}/machine-secret-grants`);
        expect(config?.headers?.[RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER]).toBe('home-signed-spawn');
        const body = SessionSecretGrantRequestV1Schema.parse(sent);
        if (body.operation !== 'set') throw new Error('Expected selected Session grants');
        expect(body).toMatchObject({ sessionId, machineId, installationId: installation.installationId });
        expect(body.grants).toHaveLength(1);
        const [grant] = body.grants;
        if (!grant) throw new Error('Expected the selected Provider grant');
        expect(JSON.stringify(grant)).not.toContain('fixture-work-key');
        expect(await openMachineSessionSecretGrantV1({ sessionId, machineId, installationId: installation.installationId,
          issuer: { homeId, accountId: 'bob' }, grant, installationXWingSeed: await readOrCreateInstallationXWingSeed(installation),
          sessionCipher: null })).toEqual({ kind: 'startEnvironment', values: {
          HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-work-key', RUN_TOKEN: 'fixture-guest-variable',
        } });
        return { status: 200, data: { ok: true, grants: [] } };
      });
      const input = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey,
        executionTarget: { serverId: configuration.activeServerId, machineId }, directory: { kind: 'path', path: process.cwd() },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, modelSelection: model('work'), profileId: launchProfile.id,
      }));
      const started = await prepareHeldWorkflowSessionStart({ credentials, runId, creationKey, workDepth: 1,
        admission: { input, context: f ? await f.resolveContext() : { machineAdmission } }, pressed: {
          runId, accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        }, serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: 'http://home.test',
        machineId, installation, isCurrent: async () => true, isAcceptedStep: key => key === creationKey });
      const { authorization } = started;
      if (which === 'different filter') {
        const unavailable = () => { throw new Error('Unexpected Account automation operation'); };
        const port = createCliActionAutomationPortV1({ token, serverHttpBaseUrl: 'http://home.test',
          checks: { prepareMatching: unavailable, resolveConsent: unavailable, allowConsent: unavailable } });
        await expect(port.select({ ...started.admission, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1 })).resolves.toMatchObject({
          status: 'ready', notices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }],
        });
      }
      const suppliedStart = readAdmittedSessionStartValues(authorization);
      expect(suppliedStart?.launchProfile).toEqual(launchProfile);
      if (codingPromptBehaviorV1) expect(suppliedStart).toMatchObject({ codingPromptBehaviorV1 });
      expect(JSON.stringify(authorization)).not.toContain('fixture-guest-variable');
      expect(suppliedStart?.provider).toMatchObject({ machineId, catalog: { connections: [{ id: 'work' }] } });
      expect(JSON.stringify(suppliedStart)).not.toMatch(/fixture-work-key|other|elsewhere/u);
      expect(suppliedStart?.secretEnvironmentNames).toEqual(['RUN_TOKEN', 'HAPPIER_SESSION_PROVIDER_KEY_1']);
      const authority = readRestrictedSessionHttpAuthority(authorization, token);
      expect(authority?.projection.accountId).toBe('bob');
      if (!authority) throw new Error('No scoped Session authority');
      const commit = () => commitRestrictedDaemonSessionBirth({ authorization, authority, token,
        metadata: { path: process.cwd(), host: 'local', machineId } });
      if (f) {
        f.launch = async (_started, options) => {
          if (!options) throw new Error('Expected the daemon to supply the Session launch options');
          const birth = await commit();
          if (!birth) throw new Error('Expected the daemon to create the guest Session');
          return { ok: true, session: { sessionId: birth.sessionId, created: birth.created,
            sessionCreationOutcome: { disposition: birth.created ? 'created' : 'rejoined',
              organizationPlacement: birth.organizationPlacement },
            attachPayload: { v: 2, encryptionMode: 'plain' }, options } };
        };
        if (which === 'matching rule') {
          await expect(runStartup(f, started, credentials)).rejects.toMatchObject(stepStartRefusal);
          expect(f.rows.size).toBe(0);
        } else {
          await expect(runStartup(f, started, credentials)).resolves.toMatchObject({ sessionId });
          expect(f.rows.size).toBe(1);
          if (which === 'unreadable start content') {
            expect(f.startContentNotices).toEqual([expect.objectContaining({ items: expect.arrayContaining([
              expect.objectContaining({ kind: 'project_setup' }),
              expect.objectContaining({ kind: 'git_identity', code: 'content_unreadable' }),
            ]) })]);
          }
        }
        return;
      }
      expect(await commit()).toMatchObject({ sessionId });
      expect(posts.slice(1)).toEqual(['/v1/sessions', `/v1/access-keys/${sessionId}/${machineId}`,
        `/v1/sessions/${sessionId}/machine-secret-grants`]);
      post.mockRestore();
      const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: 'step' });
      await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: process.pid, happySessionId: sessionId,
        startedBy: 'daemon', respawn: { version: 1, directory: process.cwd(),
          backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } },
        scopedSessionRequester: { homeServerIdentityId: homeId, start: authorization,
          attribution: { serverId: homeId, accountId: 'bob', machineId, installationId: installation.installationId } } });

      const markedStopped: string[] = [];
      const adapter = axios.defaults.adapter;
      axios.defaults.adapter = async config => {
        expect(config.method).toBe('post');
        expect(new URL(String(config.url)).pathname).toBe(`/v2/sessions/${sessionId}/pending/${encodeURIComponent(localId)}/delivery/block`);
        expect(config.headers.get('Authorization')).toBe(`Bearer ${token}`);
        const request = decodeExternalActionHttpBodyV1(JSON.parse(config.data));
        expect(request?.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toEqual(expect.any(String));
        expect(request?.body).toMatchObject({ runtimeIssueV1: { code: INPUT_STOPPED_BEFORE_READ, occurredAt: 12 } });
        markedStopped.push(localId);
        return { status: 200, statusText: 'OK', headers: {}, config, data: { ok: true } };
      };
      try {
        const stop = (runCredentials: StoredCredentials) => runWithServerHttpBaseUrl('http://home.test', () =>
          cancelSessionInput({ credentials: runCredentials, sessionId, localId,
            failureIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
              code: 'usage_limit', occurredAt: 12 } }, async () => false));
        await expect(stop(credentials)).resolves.toEqual({ kind: 'pending_retired' });
        await expect(stop(bindPressedRestrictedStartToCredentials({ token, encryption: null }, runId, 'carol', null)))
          .resolves.toMatchObject({ kind: 'turn_cancel_unavailable' });
        expect(markedStopped).toEqual([localId]);

        axios.defaults.adapter = async config => {
          expect(new URL(String(config.url)).pathname).toBe(`/v2/sessions/${sessionId}/pending/${encodeURIComponent(localId)}/discard`);
          return { status: 200, statusText: 'OK', headers: {}, config, data: { ok: true } };
        };
        // Loopback explicit Stop uses the installed Account. A pressed Run's
        // admitted input is cancelled by the daemon that owns its local runner.
        const explicitStop = vi.spyOn(daemonControl, 'stopDaemonSession')
          .mockResolvedValue({ status: 'incomplete', reason: 'explicit_stop_failed' });
        const retireSession = vi.fn(async (_sessionId: string) => ({ status: 'stopped' as const }));
        try {
          const cancel = (requester: StoredCredentials) => runWithServerHttpBaseUrl('http://home.test', () =>
            cancelSessionInput({ credentials: requester, sessionId, localId }, undefined, retireSession));
          const other = bindPressedRestrictedStartToCredentials({ token, encryption: null }, runId, 'carol', null);
          await expect(cancel(other)).resolves.toMatchObject({ kind: 'turn_cancel_unavailable' });
          expect(retireSession).not.toHaveBeenCalled();
          await expect(cancel(credentials)).resolves.toEqual({ kind: 'session_stopped' });
          expect(retireSession).toHaveBeenCalledExactlyOnceWith(sessionId);
          expect(explicitStop).not.toHaveBeenCalled();
        } finally {
          explicitStop.mockRestore();
        }
      } finally {
        axios.defaults.adapter = adapter;
      }
    });
  });

  it.each([
    { includes: [], notice: false },
    { includes: ['saved-tool'], notice: true },
    { includes: ['selected-and-excluded'], notice: false },
  ])('reports the unreadable tool list only for an effective choice ($includes)', async ({ includes, notice }) => {
    await withGuestRun('guest', async f => {
      sentChoices('allowed');
      const opened = await runActionSteps(f, [{ id: 'open', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: createSessionInput({
        capabilitySelection: { mcp: { managedServersEnabled: false, forceIncludeServerIds: includes, forceExcludeServerIds: ['selected-and-excluded'] } },
      }) }]);
      expect(opened.run).toMatchObject({ state: 'succeeded' });
      expect(f.toolNotices).toEqual(notice ? [{ v: 1, items: [{
        kind: 'mcp_server', name: 'Saved MCP servers', code: 'mcp_catalog_unavailable',
      }] }] : []);
    });
  });

  it.each([
    { carry: false, installed: false, sharedHomeDefaults: false, afterMinutes: 6, planStepsGuidance: undefined },
    { carry: true, installed: false, sharedHomeDefaults: false, afterMinutes: null, planStepsGuidance: undefined },
    { carry: true, installed: true, sharedHomeDefaults: true, afterMinutes: null, planStepsGuidance: false },
    { carry: true, installed: true, sharedHomeDefaults: false, afterMinutes: 7, planStepsGuidance: true },
  ])('starts a due Workflow with saved private content or its notices (carry: $carry, installed: $installed, shared Home defaults: $sharedHomeDefaults)',
  async ({ carry, installed, sharedHomeDefaults, afterMinutes, planStepsGuidance }) => {
    await withGuestRun('guest', async f => {
      const { installationId } = f.installation;
      const seed = await readOrCreateInstallationXWingSeed(f.installation);
      const holder = { homeId, accountId: 'bob', automationId: '44444444-4444-8444-8444-444444444444',
        triggerId: '55555555-5555-4555-8555-555555555555', machineId, installationId };
      const savedKey = 'requester-tool-key-at-save';
      const savedPrompt = 'requester-prompt-at-save';
      const savedSkill = 'requester-skill-at-save';
      const savedProject = { rows: { workspaceRefs: [{ id: 'guest-project', serverId: homeId, machineId,
        rootPath: process.cwd(), createdAtMs: 1 }] }, secrets: { PROJECT_VALUE: 'guest-at-save' } };
      const startContentAtSave = (value: string) => ({
        kind: 'workflow' as const, steps: [{ leafPath: ['step'], content: {
          project: { directory: process.cwd(), grant: savedProject },
          prompts: { inheritedBlocks: [savedPrompt + value], sessionBlocks: [] },
          skills: [{ skillId: 'deploy', name: 'deploy' }],
          startSkills: [{ skillId: 'deploy', files: [{ path: 'SKILL.md', contentKind: 'utf8' as const,
            contentBase64: encodeBase64(new TextEncoder().encode(savedSkill + value)) }] }],
          mcp: { servers: [{ id: 'tool', name: 'tool', entry: McpServerCatalogEntryV1Schema.parse({
            id: 'tool', name: 'tool', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
            remote: { url: 'https://tools.example.test/mcp', headers: {
              Authorization: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1('tool') },
            } },
          }) }] },
          toolKeys: { HAPPIER_SESSION_TOOL_KEY_1: savedKey + value },
        } }],
      });
      let currentLibrary = '';
      const sessionMessageCollect = { afterMinutes };
      const codingPromptBehaviorV1 = planStepsGuidance === undefined ? undefined
        : accountSettingsParse({ codingPromptBehaviorV1: { v: 1, planStepsGuidance } }).codingPromptBehaviorV1;
      const { armedWorkflow, accountCurrentness, automationCause, material, contentRoot } = await createRetainedArmedWorkflowFixture(holder, seed, undefined, undefined, {
        directory: process.cwd(), accountXWingPublicKey: f.held.accountXWingPublicKey,
        ...(installed ? {} : { settings: { sessionMessageCollect } }),
        readSignIns: async material => ({
          accounts: [], defaultsByAgentTargetKey: {},
          ...(carry ? { startContent: startContentAtSave(currentLibrary) } : {
          startContentOmissions: await prepareRestrictedStartContentOmissionsV1(readKeptWorkflowStartContentProbesV1(material, []), machineId, {
            readSkillRules: async () => ({ machineId, rules: [], isFeatureEnabled: () => true, readProjectKey: async () => null }),
            readProjectKey: async () => null,
            readAccountPrompts: async () => [],
            readProjectPrompts: async () => ({ entries: [], designPrompt: null }),
            renderPrompts: async () => ({ blocks: [], admittedEntries: [] }),
            toolServers: () => ({ agentAcceptsUserMcp: true, agentId: 'claude', machineId, canStart: false, readCatalog: async () => null }),
            readGitIdentity: async () => { throw new Error('Requester Git identity unavailable'); },
            readProjectContent: async directory => directory === process.cwd(),
          }) }),
        }),
      });
      currentLibrary = '-after-edit';
      if (automationCause.kind !== 'trigger') throw new Error('Expected the schedule trigger');
      const ended = new AbortController();
      let admittedRunKey: string | undefined;
      const run = async (claim: WorkflowClaimForCoordination, credentials: StoredCredentials) => {
        admittedRunKey = credentials.heldWorkflowRun?.birth.runDataKey;
        const storage = createWorkflowRunStorageTestkit({ accountId: 'bob', machineId, runId, state: 'claimed',
          origin: { kind: 'automation', automationId: holder.automationId, cause: claim.automationCause! } });
        const coordinate = await installGuestCoordinator(f, credentials, storage, () => ended.abort(), {
          [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE]: { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {
            claude: { id: 'claude', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
              capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
          } } },
          [RPC_METHODS.CAPABILITIES_DETECT]: { protocolVersion: 1, results: { 'cli.claude': {
            ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
              update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
              platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] },
          } } },
        });
        return await coordinate({ ...claim, causeWorkDepth: 0, expectedRevision: storage.run().revision, signal: ended.signal });
      };
      const start = async () => {
        if (!installed) {
          return await runRetainedArmedWorkflow({ homeId, happyHomeDir: configuration.happyHomeDir, installationXWingSeed: seed,
            home: { token: token('alice'), serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' },
            claim: { runId, automationId: holder.automationId, attempt: 1, expectedRevision: 1, accountCurrentness, automationCause, definitionEnvelope: 'sealed-for-the-guest' },
            requester: { credentials: f.guest, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId },
              armedWorkflow: { triggerId: holder.triggerId, sealedStart: armedWorkflow } },
            run });
        }
        const savedWorkSettings = await readKeptWorkflowSavedSettingsV1(undefined, {
          readSource: async () => { throw new Error('The kept schedule has no Source'); },
        }, { sessionMessageCollect });
        const { templateVersion, armingGrantId } = material.scope;
        const grant = await prepareAutomationKeptStartGrantV1({
          mode: 'e2ee', keepStartContent: false, armingGrantId, contentRoot, randomBytes: nodeRandomBytes,
          computer: { homeId, accountId: holder.accountId, machineId, installationId, installationXWingPublicKey: f.home.installationXWingPk },
          start: { automationId: holder.automationId, templateVersion, content: material.definition, workflowCopy: material.workflowCopy,
            signIns: material.signIns, savedWorkSettings },
          settings: accountSettingsParse(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}), runKeyCensus: material.runKeyCensus,
        });
        const machineAdmission = { ...f.admission, encryptionMode: accountCurrentness.mode };
        const keptStart = AutomationKeptStartClaimV1Schema.parse({
          v: 1, runId, homeId, automationId: holder.automationId, templateVersion, armingGrantId, ...machineAdmission,
          tokenEpoch: 0, stepActionIds: grant.stepActionIds, keptMaterial: grant.keptMaterial,
          ...(sharedHomeDefaults ? {
            sharedWorkSettings: { homeDefaults: { settings: { sessionMessageCollect: { afterMinutes: 10 } } } },
          } : {}),
        });
        return await runInstalledRestrictedWorkflowFirstStart({
          serverId: configuration.activeServerId, homeId, accountId: machineAdmission.custodianAccountId, machineId, installationId,
          leaseDurationMs: 30_000, loadInstallationXWingSeed: async () => seed.slice(),
          claimRun: async () => ({ protocol: 'v3', keptStart, accountCurrentness,
            automation: { id: holder.automationId, name: 'Saved schedule', enabled: true },
            run: { id: runId, automationId: holder.automationId, recipeKind: 'workflow-v2', leaseExpiresAt: Date.now() + 30_000,
              attempt: 1, revision: 0, triggerId: automationCause.triggerId, cause: automationCause, executionInputEnvelope: 'sealed-for-the-guest',
              resultDelivery: { kind: 'none' }, causeWorkDepth: 0, machineAdmission },
          }),
          coordinate: (claim, start) => {
            if (start.kept?.mode !== 'e2ee') throw new Error('Expected the encrypted kept start');
            return run(claim, bindKeptStartToCredentials(f.guest, runId, 'bob', start.kept));
          },
          heartbeatRun: async () => Date.now() + 30_000,
          failRun: vi.fn(),
        });
      };
      const result = await start().catch((error: unknown) => { if (!ended.signal.aborted) throw error; });
      expect(f.births, JSON.stringify([result, f.order])).toHaveLength(1);
      const birth = f.births[0]!;
      const sessionKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!sessionKey || !admittedRunKey) throw new Error('The guest cannot open the step Session');
      const owner = openWorkflowStepSessionOwnerFactsV1({ runDataKey: decodeBase64(admittedRunKey), sessionId: birth.preparedFinalSessionId,
        sessionDataKey: sessionKey, ownerMetadata: birth.ownerMetadata });
      expect(owner).toMatchObject({ sessionId: birth.preparedFinalSessionId });
      expect(owner?.runtime?.sessionMessageCollect).toEqual(sessionMessageCollect);
      expect(f.admittedStartValues[0]?.codingPromptBehaviorV1).toEqual(codingPromptBehaviorV1);
      if (carry) {
        expect(f.admittedStartValues[0]).toMatchObject({
          prompts: { inheritedBlocks: [savedPrompt] },
          skills: [{ skillId: 'deploy', name: 'deploy' }],
          mcp: { servers: [{ id: 'tool', entry: { name: 'tool' } }] },
        });
        const grants = f.home.grants.flatMap(lent => lent.operation === 'set' ? lent.grants.map(grant => ({ grant, sessionId: lent.sessionId })) : []);
        const opened = await Promise.all(grants.map(({ grant, sessionId }) => openMachineSessionSecretGrantV1({
          issuer: { homeId, accountId: 'bob' }, grant, sessionId, machineId, installationId, installationXWingSeed: seed,
          sessionCipher: createSessionDataKeyCipher(sessionKey),
        })));
        expect(opened).toEqual(expect.arrayContaining([
          { kind: 'startProject', project: savedProject },
          { kind: 'startEnvironment', values: { HAPPIER_SESSION_TOOL_KEY_1: savedKey } },
          { kind: 'startSkills', skills: startContentAtSave('').steps[0]!.content.startSkills },
        ]));
        const retained = JSON.stringify([f.home.grants, ...f.rows.values()]);
        expect(retained).not.toContain(savedPrompt);
        expect(retained).not.toContain(savedKey);
        return;
      }
      expect(f.toolNotices).toEqual([{ v: 1, items: [{ kind: 'mcp_server', name: 'Saved MCP servers', code: 'mcp_catalog_unavailable' }] }]);
      expect(f.startContentNotices).toEqual([{ v: 1, items: [
        { kind: 'project_setup', name: 'Project variables and setup', code: 'session_on_others_machine' },
        { kind: 'git_identity', name: 'Commit identity', code: 'content_unreadable' },
      ] }]);
    });
  });

  it.each(['full', 'restricted'] as const)('adjudicates a held step with an explicit Team model on a colleague %s computer', async accessClass => {
    await withGuestRun('guest', async f => {
      f.home.sealsRequesterSignIn = accessClass === 'full';
      const { kind: _kind, ...pick } = teamModel;
      const modelSelection = { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...pick } } as const satisfies SessionModelSelection;
      const creationKey = `workflow:${runId}:step`;
      const prepared = f.prepare(f.held, creationKey, undefined, undefined, teamModelAgent, undefined, undefined, modelSelection);
      if (accessClass === 'restricted') {
        await expect(prepared).rejects.toMatchObject({
          code: 'team_credential_provider_binding_unavailable',
          message: expect.stringContaining(teamModel.modelId),
        });
        expect(f.births).toEqual([]);
        expect(f.teamPicks.size).toBe(0);
        expect(f.nativeLaunches).toEqual([]);
        return;
      }
      const result = await runStartup(f, await prepared, f.held, {
        creationKey, onObservation: async () => {},
        request: { credentials: f.held, directory: process.cwd(), machineId, accountEncryptionCurrentness: null,
          workDepth: 1, agentTarget: teamModelAgent, modelSelection },
      });
      const sessionId = f.births[0]?.preparedFinalSessionId;
      expect(result, JSON.stringify([result, f.order])).toMatchObject({ sessionId: expect.any(String) });
      expect(f.nativeLaunches).toMatchObject([{
        sessionId, teamModel: { resourceId: modelSelection.ref.resourceId, providerModelSelection: { modelId: modelSelection.ref.modelId } },
      }]);

      f.sharedAccount.modelAllowed = false;
      const modelRemoved = await f.prepare(f.held, `workflow:${runId}:after-model-removal`,
        undefined, undefined, teamModelAgent, undefined, undefined, modelSelection);
      expect(await f.launch(modelRemoved)).toMatchObject({ ok: false, result: {
        errorMessage: "This share doesn't allow that model. Choose another one.",
        errorDetail: { failureCause: { actionCause: { errorCode: 'team_credential_model_not_allowed' } } },
      } });

      f.sharedAccount.withdraw(token('carol'));
      const next = await f.prepare(f.held, `workflow:${runId}:after-withdrawal`,
        undefined, undefined, teamModelAgent, undefined, undefined, modelSelection);
      expect(await f.launch(next)).toMatchObject({ ok: false, result: {
        errorMessage: 'You no longer have access to this shared model. Choose another model.',
        errorDetail: { failureCause: { actionCause: { errorCode: 'team_credential_access_removed' } } },
      } });
      expect(f.nativeLaunches).toHaveLength(1);
    }, accessClass);
  });

  it('refuses a guest’s direct Team model by name when a Full Workflow holds only their public key', async () => {
    await withGuestRun('guest', async f => {
      f.home.sealsRequesterSignIn = true;
      const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
      const modelSelection = { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: 'team-a', resourceId: 'shared-anthropic',
        expectedResourceRevision: 7, deliveryMode: 'direct', agentTargetKey: buildBackendTargetKeyV2(agentTarget),
        modelId: 'claude-sonnet-4-5' } } as const satisfies SessionModelSelection;
      const sourceMember = { kind: 'connected_account', service: anthropic, connectedAccountId: 'carol-anthropic' } as const;
      const target = { homeServerIdentityId: homeId, teamId: modelSelection.ref.teamId, resourceId: modelSelection.ref.resourceId,
        resourceRevision: modelSelection.ref.expectedResourceRevision, recipientAccountId: f.sharedAccount.borrower,
        sourceVersion: 'anthropic-key-revision' };
      const expected = { ...target, sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(sourceMember) };
      const credential = { v: 1, values: { token: 'valid-carol-anthropic-key' } } as const;
      const recipientPublicKey = f.guest.accountXWingPublicKey;
      if (!recipientPublicKey) throw new Error('Expected the guest’s admitted public key');
      const stored = createTeamCredentialDirectMaterialOtherV1({ recipientPublicKey,
        payload: { v: 1, domain: 'happier.team-credential-direct-material', ...target, sourceMember,
          material: { kind: 'qualified_connected_account', authenticationModeId: 'api-key', credential,
            configuration: { values: {}, secretValues: {} } } },
        kem: await loadXWingDraft11(), randomBytes });
      // An existing Session's admitted pick lets the same requester read the same ciphertext on either computer.
      const sessionId = 'guest-existing-session';
      const selection = readRestrictedSpawnTeamSelectionV1({
        connectedServices: undefined, teamCredentialBindings: undefined, modelSelection,
      })?.[0];
      if (!selection?.direct) throw new Error('Expected the direct Team model selection');
      const post = f.post.getMockImplementation()!;
      f.post.mockImplementation(async (url, sent, config) => {
        if (new URL(String(url)).pathname !== teamCredentialDirectMaterialPathV1(expected)) return post(url, sent, config);
        const request = TeamCredentialDirectMaterialOpenRequestV1Schema.parse(sent);
        expect(config?.headers?.Authorization).toBe(`Bearer ${token(f.sharedAccount.borrower)}`);
        expect(request).toMatchObject({ resourceId: selection.pick.resourceId, slot: selection.pick.slot,
          consumer: { kind: 'session', sessionId } });
        return { status: 200, data: { status: 'ready', recipientMode: 'e2ee', stored, expected } satisfies TeamCredentialDirectMaterialMineResponseV1 };
      });
      const { use } = selection.direct;
      const open = (credentials: StoredCredentials) => createRequesterTeamCredentialDirectMaterialClient({ credentials,
        serverHttpBaseUrl: 'http://home.test', readAccountEncryptionMode: async () => 'e2ee',
      }).open({ teamId: expected.teamId, resourceId: expected.resourceId, ...use,
        consumer: { kind: 'session', sessionId } });
      await expect(open({ ...f.guest, encryption: { type: 'legacy', secret: secrets.guest } })).resolves.toMatchObject({
        ok: true, payload: { recipientAccountId: f.sharedAccount.borrower, sourceMember, material: { credential } },
      });
      await expect(open(f.held)).rejects.toBeInstanceOf(PairingContentRelinkRequiredError);

      const creationKey = `workflow:${runId}:step`;
      await expect(f.prepare(f.held, creationKey, undefined, undefined, agentTarget, undefined, undefined, modelSelection)).rejects.toMatchObject({
        code: 'team_credential_provider_binding_unavailable', message: expect.stringContaining(modelSelection.ref.modelId),
      });
      expect(f.births).toEqual([]);
      expect(f.nativeLaunches).toEqual([]);
      expect(f.home.grants).toEqual([]);
    });
  });

  it('reopens the guest’s admitted Session on its original shared model after a pool change and refuses a new step after withdrawal', async () => {
    await withGuestRun('guest', async f => {
      f.home.sealsRequesterSignIn = true;
      const { installationId } = f.installation;
      const holder = { homeId, accountId: 'bob', automationId: '44444444-4444-4444-8444-444444444444',
        triggerId: '55555555-5555-4555-8555-555555555555', machineId, installationId };
      const seed = await readOrCreateInstallationXWingSeed(f.installation);
      const connectedServices: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'night' },
      } };
      const poolName = 'Night Shift';
      const group = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'night' };
      const replacementModel: TeamCredentialProviderModelSelectionV1 = {
        ...teamModel, resourceId: 'other-openai', expectedResourceRevision: 8, modelId: 'gpt-6-terra',
      };
      let activeModel: TeamCredentialProviderModelSelectionV1 = teamModel;
      const get = vi.mocked(axios.get).getMockImplementation()!;
      const poolReads: string[] = [];
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        const { pathname, searchParams } = new URL(String(url));
        if (pathname !== '/v4/connect/qualified/group') return get(url, config);
        expect(config?.headers?.Authorization).toBe(`Bearer ${token('bob')}`);
        expect(parseQualifiedConnectedAccountV4StructuredQueryValue(
          QualifiedConnectedAccountGroupRefSchema, searchParams.get('group'))).toEqual(group);
        const { teamId, resourceId } = activeModel;
        poolReads.push(resourceId);
        return { status: 200, data: QualifiedConnectedAccountGroupResponseV4Schema.parse({ group: {
          v: 1, ref: group, incarnation: 'night-shift-incarnation', displayName: poolName, policy: { v: 2 },
          activeConnectedAccountId: null, activeTeamCredentialMemberKey: resourceId,
          generation: activeModel.expectedResourceRevision, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
          members: [{ v: 1, memberKey: resourceId, teamCredential: { teamId, resourceId }, state: { v: 1 },
            priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }],
        } }) };
      });
      const homeCatalog = vi.spyOn(axios, 'request').mockImplementation(async config => {
        expect(config.url).toBe(`http://home.test${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`);
        expect(config.headers?.Authorization ?? config.headers?.authorization).toBe(`Bearer ${token('bob')}`);
        const request = TeamCredentialResourceDiscoverInputV1Schema.parse(config.data);
        expect(request).toMatchObject({ teamIds: [activeModel.teamId], resourceIds: [activeModel.resourceId] });
        const applications = request.applications ?? (request.application ? [request.application] : []);
        const application = applications.find(application => !('kind' in application) && application.protocol === 'openai-responses');
        if (!application) throw new Error('Bob did not request a Codex Provider application');
        const resources = f.sharedAccount.available ? [{
          id: activeModel.resourceId, teamId: activeModel.teamId, displayName: null, sourceOwnerDisplayName: null,
          resourceRevision: activeModel.expectedResourceRevision, connectedServiceSelections: [],
          readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
          directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
          sourcePresentation: { kind: 'connected_service', service: group.service }, providerModels: [{ selection: activeModel,
            application,
            descriptor: { id: activeModel.modelId, name: activeModel.modelId }, sourceRevision: 'fixture-catalog', availability: 'available',
          }],
        }] : [];
        return { status: 200, data: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources, nextCursor: null, failures: [],
          ...(applications.length > 1 ? { applicationPages: applications.map(query => ({
            resources: query === application ? resources : [], nextCursor: null,
          })) } : {}),
        }) };
      });
      onTestFinished(() => { homeCatalog.mockRestore(); });
      const { pools } = await resolveWorkflowRunPoolSignInsV1({
        choices: [connectedServices], poolModelChoices: [{ agentTarget: teamModelAgent, connectedServices, useAgentDefault: false }],
        defaultsByAgentTargetKey: {},
        readPoolMember: async ({ groupId }) => {
          expect(groupId).toBe('night');
          return { kind: 'shared', poolName, teamCredential: { teamId: teamModel.teamId, resourceId: teamModel.resourceId } };
        },
        selectBorrowedPoolModel: async (credential, agent) => {
          expect(credential).toMatchObject({ resourceId: teamModel.resourceId, teamId: teamModel.teamId });
          expect(agent.key).toBe(teamModel.agentTargetKey);
          return teamModel;
        },
      });
      const { material, accountCurrentness: sealedCurrentness, automationCause } = await createRetainedArmedWorkflowFixture(holder, seed,
        { defaultsByAgentTargetKey: {}, pools, accounts: [] }, undefined,
        { agentTarget: teamModelAgent, directory: process.cwd(), accountXWingPublicKey: f.held.accountXWingPublicKey });
      const inlineDefinition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: { agentTarget: teamModelAgent, connectedServices, conversation: { kind: 'fresh' } },
        blocks: ['first', 'second', 'third'].map(id => ({
          kind: 'step', id, input: [], document: { text: id, references: [], attachments: [] }, result: { kind: 'text' },
        })),
      };
      const accountCurrentness = { ...sealedCurrentness, contentKeyFingerprint: guestContentKeyFingerprint };
      const sealedStart = await sealRetainedArmedWorkflowV1({ holder, randomBytes,
        installationXWingPublicKey: (await createXWingDraft11Recipient(seed)).publicKey,
        material: { ...material, definition: { ...material.definition, inlineDefinition },
          runKeyCensus: { ...material.runKeyCensus, ownerAccountCurrentness: accountCurrentness } } });
      const storage = createWorkflowRunStorageTestkit({ accountId: 'bob', machineId, runId, state: 'claimed',
        origin: { kind: 'automation', automationId: holder.automationId, cause: automationCause } });
      const received: SessionPendingEnqueueByMachineRequestV1[] = [];
      const stopped = new AbortController();
      const trackingKey = mintSessionTrackingKey();
      let admittedRunKey: string | undefined;
      const attribution = { serverId: homeId, accountId: 'bob', machineId, installationId };
      const coordinate = (acceptedEnvelope?: string) => runRetainedArmedWorkflow({
        homeId, happyHomeDir: configuration.happyHomeDir, installationXWingSeed: seed,
        home: { token: token('alice'), serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' },
        claim: { runId, automationId: holder.automationId, attempt: 1, expectedRevision: storage.run().revision,
          accountCurrentness, automationCause, causeWorkDepth: 0,
          ...(acceptedEnvelope ? { acceptedEnvelope } : { definitionEnvelope: 'sealed-for-the-guest', signal: stopped.signal }) } satisfies WorkflowClaimForCoordination,
        requester: { credentials: f.guest, attribution, armedWorkflow: { triggerId: holder.triggerId, sealedStart } },
        run: async (claim, credentials) => {
          expect(credentials.token).toBe(token('bob'));
          const runKey = credentials.heldWorkflowRun?.birth.runDataKey;
          expect(runKey).toBeDefined();
          if (acceptedEnvelope) {
            expect(runKey === admittedRunKey).toBe(true);
          } else {
            admittedRunKey = runKey;
            const custody = await retainWorkflowRequesterCredentials({ scopeId: runId, credentials, attribution, homeServerIdentityId: homeId,
              happyHomeDir: configuration.happyHomeDir, fromRunClaim: true, machineAdmission: f.admission });
            onTestFinished(() => custody.cleanup());
          }
          const coordinator = await installGuestCoordinator(f, credentials, storage, async (id, input) => {
            received.push(input);
            if (!acceptedEnvelope) {
              activeModel = replacementModel;
              stopped.abort();
              return;
            }
            expect(f.teamPicks.has(id)).toBe(true);
            f.sharedAccount.withdraw(token('carol'));
            await serveCompletedGuestTurn(f, input, 'The second step finished');
          }, {
            [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE]: { protocolVersion: 1,
              projection: { v: 2, generation: 1, familiesById: {}, agentsById: { codex: { id: 'codex', identity: teamModelAgent.identity,
                capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } },
            [RPC_METHODS.CAPABILITIES_DETECT]: { protocolVersion: 1, results: { 'cli.codex': {
              ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
                update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
                platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] },
            } } },
          }, undefined, acceptedEnvelope ? undefined : async (sessionId, _start, options) => {
            // Keep the first runner's record with the requester and launch choices produced by its real start.
            const requester = readScopedSessionRequester({ token: token('alice'), options });
            const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(options);
            if (!requester || !respawn) throw new Error('The first Workflow Session was not recoverable');
            await writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: sessionId, respawn, scopedSessionRequester: requester });
          });
          return coordinator(claim);
        },
      });

      const firstHost = await coordinate().catch((error: unknown) => { if (!stopped.signal.aborted) throw error; });
      expect(received, JSON.stringify([firstHost, f.order])).toHaveLength(1);
      const acceptedEnvelope = storage.acceptedEnvelope();
      if (!acceptedEnvelope || !admittedRunKey) throw new Error('The original runtime did not keep the Run');
      const firstInput = received[0]!;
      const { sessionId, localId, content } = firstInput;
      await removeSessionMarker(trackingKey);
      const firstSession = [...f.rows.values()].find(({ id }) => id === sessionId);
      if (!firstSession) throw new Error('The Home did not keep the first Session');
      const requestedAt = Date.now();
      Object.assign(firstSession, { active: false, pendingActivationAuthorization: {
        status: 'waiting', requestId: localId, requestedAt, admittedTarget: { homeId, accountId: 'bob', sessionId, machineId, installationId },
      } });
      const readBeforeReopen = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        if (new URL(String(url)).pathname !== `/v2/sessions/${sessionId}/pending`) return readBeforeReopen(url, config);
        expect(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toEqual(expect.any(String));
        expect(config?.params).toEqual({ activationRequestId: localId });
        return { status: 200, data: { pending: [{ localId, content, createdAt: requestedAt, messageRole: 'user' }] } };
      });
      const catalogReadsBeforeReopen = homeCatalog.mock.calls.length;
      const poolReadsBeforeReopen = poolReads.length;
      const reopenedLaunches: Awaited<ReturnType<typeof f.launch>>[] = [];
      const launchReopened: Parameters<typeof reopenWaitingScopedSessions>[0]['spawnSession'] = async options => {
        const authorization = options.spawnActionContext?.externalActionExecutionAuthorization;
        if (!authorization) throw new Error('The replacement runtime did not carry the kept start');
        const reopened = await f.launch({ authorization }, options);
        reopenedLaunches.push(reopened);
        if (!reopened.ok) return reopened.result;
        return { type: 'success', sessionId: reopened.session.sessionId };
      };
      await reopenWaitingScopedSessions({ token: token('alice'), serverId: configuration.activeServerId,
        serverHttpBaseUrl: 'http://home.test', machineId, spawnSession: launchReopened });
      expect(reopenedLaunches).toMatchObject([{ ok: true, session: {
        sessionId, created: false,
        options: { modelSelection: { ref: { source: 'team_resource', teamId: teamModel.teamId, resourceId: teamModel.resourceId,
          expectedResourceRevision: teamModel.expectedResourceRevision, modelId: teamModel.modelId, deliveryMode: 'brokered' } } },
        attachPayload: { restrictedSessionRuntime: { accountId: 'bob', sessionId },
          snapshot: { acceptedTeamCredentialBinding: { resourceId: teamModel.resourceId, providerModelSelection: { modelId: teamModel.modelId } } } },
      } }]);
      expect(poolReads).toHaveLength(poolReadsBeforeReopen);
      expect(homeCatalog.mock.calls).toHaveLength(catalogReadsBeforeReopen);
      expect(f.births.map(birth => birth.preparedFinalSessionId)).toEqual([sessionId]);
      expect([...f.teamPicks.keys()]).toEqual([sessionId]);
      Object.assign(firstSession, { active: true, pendingActivationAuthorization: undefined });
      await serveCompletedGuestTurn(f, firstInput, 'The first step finished');
      const nextHost = await coordinate(acceptedEnvelope);
      expect(nextHost, JSON.stringify([nextHost, f.order])).toMatchObject({ state: 'interrupted', reason: 'team_credential_access_removed' });
      const runDataKey = decodeBase64(admittedRunKey);
      const steps = storage.rows().map(({ index, contentEnvelope }) => ({ index, opened: openWorkflowProgressStoredEnvelopeV1({
        mode: 'e2ee', runDataKey, binding: { v: 1, purpose: 'invocation_progress', accountId: 'bob', runId, recordId: index.id,
          sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
      }) }));
      expect(received, JSON.stringify([nextHost, f.order, steps.map(({ opened }) => opened.kind === 'available'
        ? { blockId: opened.content.invocationPath.blockId, reason: opened.content.reason } : opened.kind)])).toHaveLength(2);
      const sessionIds = received.map(({ sessionId }) => sessionId);
      expect(new Set(sessionIds).size).toBe(2);
      expect(f.nativeLaunches.map(({ sessionId }) => sessionId)).toEqual(sessionIds);
      expect([...f.teamPicks.keys()]).toEqual(sessionIds);
      expect(f.nativeLaunches).toMatchObject([teamModel, replacementModel].map(model => ({
        teamModel: { resourceId: model.resourceId, providerModelSelection: { modelId: model.modelId } },
      })));
      expect(steps).toEqual(expect.arrayContaining([
        expect.objectContaining({ index: expect.objectContaining({ lifecycle: 'completed' }), opened: expect.objectContaining({
          content: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: 'first' }),
            execution: expect.objectContaining({ sessionId: firstInput!.sessionId, localInputId: firstInput!.localId }) }),
        }) }),
        expect.objectContaining({ index: expect.objectContaining({ lifecycle: 'completed' }), opened: expect.objectContaining({
          content: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: 'second' }),
            execution: expect.objectContaining({ sessionId: sessionIds[1] }) }),
        }) }),
        expect.objectContaining({ index: expect.objectContaining({ lifecycle: 'failed' }), opened: expect.objectContaining({
          content: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: 'third' }),
            reason: expect.objectContaining({ code: 'team_credential_access_removed', message: expect.stringContaining(poolName) }) }),
        }) }),
      ]));
    });
  });

  it('checks a Full computer’s current owner proof before sealing a guest Workflow step', async () => {
    await withGuestRun('guest', async f => {
      const current = await enrollPresetRecipient(homeId, 'alice', 72, randomBytes);
      const old = await enrollPresetRecipient(homeId, 'alice', 73, randomBytes);
      const { recipientEd25519Pk, signedXWingRecipient } = current.census;
      if (!recipientEd25519Pk || !signedXWingRecipient || !old.census.signedXWingRecipient) {
        throw new Error('Expected the computer owner’s keys');
      }
      f.home.custodyProof = { recipientEd25519Pk, signedXWingRecipient };
      await expect(f.prepare()).resolves.toMatchObject({ authorization: { binding: { accountId: 'bob', custodianAccountId: 'alice' } } });

      const wrongBinding = await signMachineInstallationBindingV1({
        recoverySecret: new Uint8Array(32).fill(73), accountMlDsa65Pk: old.census.signedXWingRecipient.binding.mlDsa65Pk, randomBytes,
        payload: { v: 1, homeId, accountId: 'alice', machineId, installationId: f.installed.installationId,
          installationMlDsa65Pk: f.installed.installationMlDsa65Pk, installationXWingPk: f.installed.installationXWingPk },
      });
      if (!wrongBinding) throw new Error('Expected an installation binding signed with the old key');
      f.home.foreignBinding = wrongBinding;
      const before = f.order.length;
      await expect(f.prepare()).rejects.toMatchObject({ code: 'target_unavailable', failureCause: { errorCode: 'machine_key_changed' } });
      expect(f.order.slice(before)).toEqual(['mint']);
    });
  });

  it('opens the Session of the Action step "Create Session" as the guest, with its first message', async () => {
    await withGuestRun('guest', async f => {
      sentChoices('allowed');
      const opened = await runActionSteps(f, [{ id: 'open', actionId: 'session.spawn_new', input: createSessionInput({ initialInput: { text: 'Summarize the changes' } }) }]);
      expect(opened.run, JSON.stringify([opened, f.order])).toMatchObject({ state: 'succeeded' });
      expect(f.order.slice(0, 3)).toEqual(['mint', 'birth', 'key']);
      expect(f.births).toHaveLength(1);
      expect(f.births[0]).toMatchObject({ encryptionMode: 'e2ee', originKind: 'run_step', originRunId: runId, workDepth: 1 });
      const sessionId = f.births[0]!.preparedFinalSessionId;
      expect(opened.steps.at(-1)).toMatchObject({ content: { result: { type: 'success', sessionId, initialInput: { status: 'accepted' } } } });
      expect(opened.messages).toEqual([sessionId]);
    });
  });

  it('keeps Ask me on top of the Team profile in a Session that an Agent\'s held Workflow opens', async () => {
    await withGuestRun('guest', async f => {
      const credentials = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth,
        approvalProfiles: [projectSessionApprovalProfilePolicyV1({ id: 'team-policy', name: 'Team' })],
        launchFacts: projectArmedWorkflowLaunchFactsV1(accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {},
          approvalWaivedSurfaces: { [SESSION_SPAWN_NEW_ACTION_ID_V1]: ['agent'] },
        } })) } });
      const opened = await runActionSteps(f, [{ id: 'open', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: createSessionInput() }],
        credentials, await startWithTeamAsk());
      expect(opened.run, JSON.stringify([opened, f.order])).toMatchObject({ state: 'succeeded' });
      const [birth] = f.births;
      if (!birth) throw new Error('The Home got no Session');
      const sessionDataKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!sessionDataKey) throw new Error('The guest cannot open the step Session');
      expectTeamAsk(openWorkflowStepSessionOwnerFactsV1({ runDataKey: f.runDataKey, sessionId: birth.preparedFinalSessionId!, sessionDataKey,
        ownerMetadata: birth.ownerMetadata })?.runtime ?? {});
    });
  });

  it('opens no Session for the Action step "Create Session" once the guest switched that Action off for Agents', async () => {
    await withGuestRun('guest', async f => {
      sentChoices('off');
      onTestFinished(() => { sentChoices('allowed'); });
      const refused = await runActionSteps(f, [{ id: 'open', actionId: 'session.spawn_new', input: createSessionInput() }]);
      expect(refused.run, JSON.stringify(refused)).toMatchObject({ reason: 'action_disabled' });
      expect(f.births).toHaveLength(0);
    });
  });

  it('refuses a Create Session Action that a saved start set to Ask', async () => {
    await withGuestRun('guest', async f => {
      const stepApprovalAccountMlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secrets.guest)), 'base64url');
      const credentials = bindHeldWorkflowRun({ ...f.guest }, { runId, stepApprovalAccountMlDsa65Pk, birth: { ...f.held.heldWorkflowRun!.birth,
        launchFacts: projectArmedWorkflowLaunchFactsV1(accountSettingsParse({ actionsSettingsV1: { v: 1,
          actions: { [SESSION_SPAWN_NEW_ACTION_ID_V1]: { approvalRequiredSurfaces: ['cli', 'agent'] } },
        } })) } });
      const refused = await runActionSteps(f, [{ id: 'open', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: createSessionInput() }], credentials);
      expect(refused.run).toMatchObject({ state: 'interrupted', reason: 'approvals_not_supported' });
      expect(f.births).toHaveLength(0);
    });
  });

  it('starts no Agent step of a saved start that holds Create Session as switched off', async () => {
    await withGuestRun('guest', async f => {
      sentChoices('allowed');
      const saved = (actions: Record<string, unknown>) => bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth,
        launchFacts: projectArmedWorkflowLaunchFactsV1(accountSettingsParse({ actionsSettingsV1: { v: 1, actions } })) } });
      const off = saved({ 'session.spawn_new': { enabled: false } });
      await expect(f.prepare(off).then(started => runStartup(f, started, off))).rejects.toMatchObject({ code: 'action_disabled' });
      expect(f.births).toHaveLength(0);
      const allowed = saved({});
      await expect(f.prepare(allowed).then(started => runStartup(f, started, allowed))).resolves.toBeDefined();
    });
  });

  it('seals the admitted step capacity for the guest who opens the new Session', async () => {
    await withGuestRun('guest', async f => {
      const prepared = await f.prepare(undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, undefined, undefined, 3);
      const launched = await f.launch(prepared);
      expect(launched.ok).toBe(true);
      if (!launched.ok) throw new Error('Expected the guest Session');
      const [birth] = f.births;
      if (!birth) throw new Error('The Home got no Session');
      const sessionDataKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!sessionDataKey) throw new Error('The guest cannot open the step Session');
      expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey: f.runDataKey, sessionId: launched.session.sessionId,
        sessionDataKey, ownerMetadata: birth.ownerMetadata })).toMatchObject({ workCapacityV1: { v: 1, limit: 3 } });
    });
  });

  it.each([undefined, true])('uses the guest memory choice at a Bot step with explicit choice %s', async memoryEnabled => {
    await withGuestRun('guest', async f => {
      const held = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth,
        launchFacts: projectArmedWorkflowLaunchFactsV1(accountSettingsParse({ memoryUseInNewBots: false })) } });
      const first = await f.launch(await f.prepare(held, undefined, undefined, undefined, undefined,
        memoryEnabled === undefined ? {} : { memoryEnabled }));
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error('Expected the Bot Session');
      const [birth] = f.births;
      if (!birth) throw new Error('The Home got no Session');
      const sessionDataKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!sessionDataKey) throw new Error('The guest cannot open the step Session');
      expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey: f.runDataKey, sessionId: first.session.sessionId, sessionDataKey,
        ownerMetadata: birth.ownerMetadata })).toMatchObject({ work: { memoryEnabled: memoryEnabled ?? false } });
    });
  });

  it('seals the name of the guest’s own Agent in the encrypted step Session', async () => {
    await withGuestRun('guest', async f => {
      const definition = AcpCatalogDefinitionV1Schema.parse({ id: 'guest-replier', name: 'guest-replier', title: 'GW Replier',
        launch: { kind: 'command', command: '/guest/replier', args: [] }, createdAt: 1, updatedAt: 1 });
      const agentTarget = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: definition.id };
      const held = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth,
        signIns: { defaultsByAgentTargetKey: {}, accounts: [], ownAgents: [{ definition }] } } });
      const prepared = await f.prepare(held, undefined, undefined, undefined, agentTarget);
      const committed = await f.launch(prepared);
      if (!committed.ok) throw new Error('Expected the step Session');
      const [birth] = f.births;
      if (!birth) throw new Error('The Home got no Session');
      const sessionDataKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!sessionDataKey) throw new Error('The guest cannot open the step Session');
      expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey: f.runDataKey, sessionId: committed.session.sessionId, sessionDataKey,
        ownerMetadata: birth.ownerMetadata })).toMatchObject({
        runtime: { acpConfiguredBackendV1: { backendId: 'guest-replier', title: 'GW Replier' } },
      });
    });
  });

  it.each(['builtin:read_only', 'builtin:ask_me+builtin:read_only'])('seals the resolved approval profile %s for the owner when a step Session is created', async approvalProfileId => {
    await withGuestRun('guest', async f => {
      const prepared = await f.prepare();
      const committed = await f.launch(prepared, { directory: '/repo',
        spawnActionContext: { externalActionExecutionAuthorization: prepared.authorization },
        approvalProfileId, approvalProfileTeamOrGroupDerived: true });
      if (!committed.ok) throw new Error('Expected the step Session');
      const [birth] = f.births;
      if (!birth) throw new Error('The Home got no Session');
      const sessionDataKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!sessionDataKey) throw new Error('The guest cannot open the step Session');
      expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey: f.runDataKey, sessionId: committed.session.sessionId, sessionDataKey,
        ownerMetadata: birth.ownerMetadata })).toMatchObject({
        runtime: { approvalProfileId, approvalProfileTeamOrGroupDerived: true },
      });
    });
  });

  it('names Skills selected by the step even when the guest has no inherited Skills or prompts', async () => {
    await withGuestRun('guest', async f => {
      const start = await f.prepare(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        SessionCapabilitySelectionAuthoringV1Schema.parse({ skills: { forceIncludeSkillIds: ['deploy'] } }));
      const prompts = readBroughtPromptSources(readRestrictedSessionBirthCarrier(start.authorization)?.startValues?.prompts);
      const launched = await f.launch(start);
      expect(launched.ok && launched.session.restrictedStartSkills?.incomplete).toBe(true);
      expect(prompts).toMatchObject({ status: 'ready', incomplete: false });
    });
  });

  it('names a prompt selected at runtime after the guest prepares their Workflow', async () => {
    await withGuestRun('guest', async f => {
      const start = await f.prepare(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        [{ id: 'step-prompt', ref: { kind: 'doc', artifactId: 'requester-prompt' }, enabled: true, placement: 'system_append' }]);
      const prompts = readBroughtPromptSources(readRestrictedSessionBirthCarrier(start.authorization)?.startValues?.prompts);
      expect(prompts).toMatchObject({ status: 'ready', incomplete: true });
    });
  });

  it('starts without capability notices when the guest has no applicable Skills or prompts', async () => {
    await withGuestRun('guest', async f => {
      const start = await f.prepare();
      const prompts = readBroughtPromptSources(readRestrictedSessionBirthCarrier(start.authorization)?.startValues?.prompts);
      const launched = await f.launch(start);
      expect(launched.ok).toBe(true);
      expect(launched.ok && launched.session.restrictedStartSkills).toBeUndefined();
      expect(prompts).toMatchObject({ status: 'ready', incomplete: false });
    });
  });

  it('starts a step of an encrypted guest Run as the guest, and finds the same Session when the step repeats', async () => {
    await withGuestRun('guest', async f => {
      const first = await f.launch(await f.prepare());
      if (!first.ok) throw new Error(JSON.stringify(first.result));
      expect(f.order).toEqual(['mint', 'birth', 'key', 'receipt', 'attach']);
      expect(f.births[0]).toMatchObject({ encryptionMode: 'e2ee', originKind: 'run_step', originRunId: runId, workDepth: 1,
        ownerRecipientContentPublicKeyFingerprint: f.recipientFingerprint });
      expect([...f.bearers]).toEqual([`Bearer ${f.guest.token}`]);

      // The guest's device opens the Session with its own Account key and recognises it by the Run's key.
      const [birth] = f.births;
      if (!birth) throw new Error('The Home got no Session');
      const { sessionId } = first.session;
      const opened = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!opened) throw new Error('The guest cannot open the step Session');
      expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey: f.runDataKey, sessionId, sessionDataKey: opened,
        ownerMetadata: birth.ownerMetadata })).toMatchObject({ sessionId,
        sessionKeyDigest: computeSessionKeyDigestV1(sessionId, opened) });

      // The step loop reads and writes that Session with the held Run, and no other Session.
      const served = { id: sessionId, metadataLayoutVersion: 1, encryptionMode: 'e2ee' as const, metadata: birth.sharedMetadata.ciphertext,
        dataEncryptionKey: birth.dataEncryptionKey };
      expect((await openServedSessionDataEncryptionKey({ credential: f.held, session: served }))?.key).toEqual(opened);
      expect(await openServedSessionDataEncryptionKey({ credential: f.held, session: { ...served, id: 'another-session' } })).toBeNull();
      expect(await openServedSessionDataEncryptionKey({ credential: f.guest, session: served })).toBeNull();

      // Nothing of the guest beyond this Session reaches its process.
      const handed = JSON.stringify(first.session);
      expect(handed).not.toContain(f.guest.token);
      expect(handed).not.toContain(encodeBase64(f.runDataKey));

      const again = await f.launch(await f.prepare());
      expect(again).toMatchObject({ ok: true, session: { sessionId, created: false } });
      expect(f.births).toHaveLength(1);
      expect(f.rows.size).toBe(1);
      expect(f.order.filter(event => event === 'rejoin')).toHaveLength(1);
      const other = await f.prepare(f.held, `workflow:${runId}:other-step`);
      expect(other.authorization.binding.requestId).not.toBe((await f.prepare()).authorization.binding.requestId);
    });
  });

  it('starts nothing for a step the Home signed but the opened definition does not have', async () => {
    await withGuestRun('guest', async f => {
      const createRow = (id: string, blockId: string, member: number, kind: 'root' | 'step', revision?: number): WorkflowInvocationBindingRowV1 => ({
        index: { id, runId, sequence: String(member + 1), parentRecordId: kind === 'root' ? null : 'root', memberOrdinal: String(member),
          attempt: '0', contentRevision: '0', lifecycle: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        progress: { kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: id, blockKind: kind,
          invocationPath: { blockId, scope: [] }, attempt: '0',
          ...(revision === undefined ? {} : { definitionRevision: encodeWorkflowRunDefinitionRevisionV1(revision) }) },
      });
      const recorded = new Map([
        ['root', createRow('root', '$root', 0, 'root')],
        ['step', createRow('step', 'review', 0, 'step', 1)],
        ['sibling', createRow('sibling', 'other', 1, 'step')],
        ['foreign', createRow('foreign', 'not-in-the-definition', 0, 'step')],
        ['wrong-slot', createRow('wrong-slot', 'other', 0, 'step')],
        ['unavailable-revision', createRow('unavailable-revision', 'review', 0, 'step', 2)],
      ]);
      const revisions = createWorkflowRunRevisionHistoryV1(async ({ afterRevision, throughRevision }) =>
        afterRevision === 0 && throughRevision === 1 ? [{
          requestDigest: 'a'.repeat(43), settings: [{ kind: 'step', blockId: 'review', instructions: 'Edited', engine: {} }],
          materializedLeaves: [],
        }] : undefined);
      const accepted: Parameters<typeof readAcceptedWorkflowStep>[0]['accepted'] = {
        definition: { version: 1, inputs: [], defaults: {}, blocks: ['review', 'other'].map(id => ({
          kind: 'step', id, document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' },
        })) }, inputs: {}, frozenChildren: {},
        materializedLeaves: ['review', 'other'].map(blockId => ({ sourceKey: '$root', kind: 'step', blockId,
          authoredWorkspace: { kind: 'inherit' }, selection: {}, executionTarget: { kind: 'session' } })),
      };
      const heldRun = f.held.heldWorkflowRun!;
      const chosen = { prompts: { inheritedBlocks: ['requester-review-instructions'], sessionBlocks: [] } };
      const held: StoredCredentials = { ...f.held, heldWorkflowRun: { ...heldRun, birth: { ...heldRun.birth,
        signIns: { accounts: [], defaultsByAgentTargetKey: {}, ...heldRun.birth.signIns,
          startContent: { kind: 'workflow', steps: [{ leafPath: ['review'], content: chosen }] } } } } };
      const prepare = (recordId: string) => {
        const creationKey = `workflow:${runId}:${recordId}`;
        return f.prepare(held, creationKey, undefined, name => readAcceptedWorkflowStep({ runId, creationKey: name,
          accepted, revisions, readRecordedStep: id => recorded.get(id), readInvocation: async id => recorded.get(id) }));
      };
      const first = await prepare('step');
      expect(first.authorization.binding.requestId).toBe(`workflow:${runId}:step`);
      expect(readAdmittedSessionStartValues(first.authorization)?.prompts).toEqual(chosen.prompts);
      expect(readAdmittedSessionStartValues((await prepare('sibling')).authorization)?.prompts).toBeUndefined();
      for (const recordId of ['foreign', 'wrong-slot', 'unavailable-revision', 'never-recorded']) {
        await expect(prepare(recordId)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      }
      expect(f.order).toEqual(['mint', 'mint', 'mint', 'mint', 'mint', 'mint']);
    });
  });

  it('finds the same step Session before and after the daemon retires its live marker', async () => {
    await withGuestRun('guest', async f => {
      const prepared = await f.prepare();
      const launched = await f.launch(prepared);
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      const sessionCreationTag = deriveWorkflowSessionCreationTag(homeId, runId, `workflow:${runId}:step`);
      const row = [...f.rows.values()][0]!;
      // The guest's App sealed them under the guest's own key, which never comes to this computer.
      const owner = createSessionOwnerMetadataV1({ metadata: { machineId, path: '/repo' } });
      if (!owner.ok) throw new Error('No owner facts');
      Object.assign(row, { active: true, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { ...owner.ownerMetadata, sessionId }, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secrets.guest) } }) });
      f.home.servesKeyCopy = true;
      const trackingKey = mintSessionTrackingKey();
      const runsFor = (accountId: string) => writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
        metadata: { machineId, path: '/repo' }, respawn: { version: 1, directory: '/repo' },
        scopedSessionRequester: { homeServerIdentityId: homeId, start: prepared.authorization,
          attribution: { serverId: homeId, accountId, machineId, installationId: f.installation.installationId } } });
      const creationKey = `workflow:${runId}:step`;
      const resolve = (key?: string, credentials = f.held) => runWithServerHttpBaseUrl('http://home.test', () => resolveWorkflowAuthorizedSession({
        credentials, sessionId, machineId, ...(key ? { sessionCreationTag, creationKey: key } : {}) }));

      expect(await resolve()).toBeNull();
      await runsFor('bob');
      expect(await resolve()).toMatchObject({ machineId, metadata: { path: '/repo' } });
      expect(await resolve(creationKey)).toMatchObject({ machineId });
      expect(await resolve(`workflow:${runId}:other-step`)).toBeNull();

      // The registry owner keeps the record as it retires the runner marker.
      await removeSessionMarker(trackingKey);
      expect(await readKeptScopedSession(sessionId)).toMatchObject({ respawn: { directory: '/repo' } });
      // A later step can prove custody of the Session from the Run key alone.
      expect(await resolve()).toMatchObject({ machineId, metadata: { path: '/repo' } });
      expect(await resolve(creationKey)).toMatchObject({ machineId, metadata: { path: '/repo' } });
      const publication = await runWithServerHttpBaseUrl('http://home.test', () => createWorkflowStepReportPublication({
        credentials: f.held, machineId: 'report-computer', serverId: homeId, serverHttpBaseUrl: 'http://home.test',
        accountId: 'bob',
      })({ sessionId, runId, recordId: 'step', directory: '/repo' }));
      expect(await publication.publish({ path: 'report.md' }, {
        eventId: 'stopped-guest-report', outputIndex: 0,
        returned: { v: 1, at: 1, by: { kind: 'workflow_run', id: runId, sessionId } },
      })).toMatchObject({ ok: false, errorCode: 'artifact_return_source_remote' });
      const otherRunId = '22222222-2222-4222-8222-222222222222';
      const otherRun = bindHeldWorkflowRun({ ...f.guest }, { runId: otherRunId,
        birth: { ...f.held.heldWorkflowRun!.birth, runDataKey: encodeBase64(randomBytes(32)) } });
      expect(await resolve(undefined, otherRun)).toBeNull();
      expect(await resolve(`workflow:${otherRunId}:step`, otherRun)).toBeNull();

      await runsFor('carol');
      await removeSessionMarker(trackingKey);
      expect(await readKeptScopedSession(sessionId)).toMatchObject({ scopedSessionRequester: { attribution: { accountId: 'carol' } } });
      expect(await resolve()).toBeNull();
      expect(await resolve(creationKey)).toBeNull();
    });
  });

  it.each([['a chosen model', 'the guest', true], ['no chosen model', 'the guest', false],
    ['a chosen model', 'the Account itself on its own computer', true], ['no chosen model', 'the Account itself on its own computer', false]] as const)(
    'gives the step its message with %s for %s, while only that Account can open the Session\'s private facts', async (_name, who, chosen) => {
    await withGuestRun('guest', async f => {
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      const row = [...f.rows.values()][0]!;
      const owner = createSessionOwnerMetadataV1({ metadata: { machineId, path: '/repo', flavor: 'claude' } });
      if (!owner.ok) throw new Error('No owner facts');
      Object.assign(row, { active: true, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { ...owner.ownerMetadata, sessionId }, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secrets.guest) } }) });
      f.home.servesKeyCopy = true;
      // What the Session's own process reported to this computer when it started.
      await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
        metadata: { machineId, path: '/repo', flavor: 'claude' },
        scopedSessionRequester: { homeServerIdentityId: homeId, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId: f.installation.installationId } } });
      const send = (localId: string) => runWithServerHttpBaseUrl('http://home.test', () => enqueueWorkflowSessionInput({ sessionId,
        credentials: who === 'the guest' ? f.held : { token: f.guest.token, encryption: { type: 'legacy', secret: secrets.guest } },
        workflow: { purpose: 'invocation', runId, invocationRecordId: 'step' }, text: 'Summarize the changes', targetMachineId: machineId,
        ...(chosen ? { modelSelectionInput: { agentTargetKey: `agent:${localId}`, providerConnectionId: null, modelId: 'claude-sonnet' } } : {}),
        machineAdmissionTransport: async request => ({ status: 'accepted', localId: request.localId }) }));
      expect(await send('happier.agent.claude/claude')).toMatchObject({ status: 'accepted' });
      // A model of another Agent stays refused.
      if (chosen) expect(await send('happier.agent.codex/codex')).toMatchObject({ status: 'rejected',
        failureCause: { errorCode: 'model_selection_agent_target_unknown' } });
    });
  });

  it('sends a step\'s message to a Session of the same Run, and says that the key is missing for another Session of the guest', async () => {
    await withGuestRun('guest', async f => {
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const [stepSession] = f.rows.values();
      if (!stepSession) throw new Error('The Home got no Session');
      Object.assign(stepSession, { active: true });
      // What the Session's own process reported to this computer when it started.
      const trackingKey = mintSessionTrackingKey();
      await writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: stepSession.id, startedBy: 'daemon',
        metadata: { machineId, path: '/repo', flavor: 'claude' },
        scopedSessionRequester: { homeServerIdentityId: homeId, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId: f.installation.installationId } } });
      // A Session the guest started from their own device. This computer never got its key.
      const otherKey = randomBytes(32);
      const other = createSessionRecordFixture({ ...stepSession, id: 'guest-own-session',
        metadata: await createSessionDataKeyCipher(otherKey).seal({ v: 1, name: 'Notes' }),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
          contentRoot: deriveAccountContentRootV2(secrets.guest), dataKey: otherKey, randomBytes })) });
      f.rows.set('guest-own-session', other);
      f.home.servesKeyCopy = true;
      const received: string[] = [];
      // The start named only this one of the guest's Sessions here. Another entry holds a key that isn't that Session's.
      const namedKey = randomBytes(32);
      for (const id of ['guest-named-session', 'guest-wrong-key-session']) f.rows.set(id, createSessionRecordFixture({ ...other, id,
        metadata: await createSessionDataKeyCipher(namedKey).seal({ v: 1, summary: { text: id, updatedAt: 1 } }) }));
      const credentials = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, namedSessions: [
        { sessionId: 'guest-named-session', dataKey: encodeBase64(namedKey) },
        { sessionId: 'guest-wrong-key-session', dataKey: encodeBase64(otherKey) }] } });
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId: configuration.activeServerId,
        serverApiUrl: 'http://home.test', serverIdentityId: homeId, machineId,
        machineAdmissionTransport: async request => { received.push(request.sessionId); return { status: 'accepted', localId: request.localId }; } });
      const send = (sessionId: string) => runWithServerHttpBaseUrl('http://home.test', () => executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1,
        { sessionId, message: 'Summarize the changes' }, { ...buildWorkflowActionContext({ runId, invocationRecordId: 'message-step', workDepth: 1,
          authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } }, workspace: { machineId },
          origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'guest-start', requester: { accountId: 'bob', serverId: homeId } } } }),
          bypassApprovals: true, actionRequestId: `${runId}/message`, serverId: configuration.activeServerId, serverIdentityId: homeId }));
      const reused = await send(stepSession.id);
      expect(reused, JSON.stringify(reused)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(await send('guest-own-session')).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
      expect(received).toEqual([stepSession.id]);
      const toNamed = await send('guest-named-session');
      expect.soft(toNamed, JSON.stringify(toNamed)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(await send('guest-wrong-key-session')).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
      expect.soft(received.splice(1)).toEqual(['guest-named-session']);
      // Its process has ended since, and with it this computer's note of where it ran.
      await removeSessionMarker(trackingKey);
      Object.assign(stepSession, { active: false });
      const ended = await send(stepSession.id);
      expect(ended, JSON.stringify(ended)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      // The Home asks this computer to start it for the message. The step tries no start of its own.
      expect(ended).not.toHaveProperty('result.startFailure');
      expect(received).toEqual([stepSession.id, stepSession.id]);
    });
  });

  it('starts a guest\'s due schedule in their Project and writes into the Session here that its step names', async () => {
    await withGuestRun('guest', async f => {
      const { authorization } = await f.prepare();
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      const key = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: f.births[0]!.dataEncryptionKey, purpose: 'session' });
      if (!key) throw new Error('The guest cannot open the Session');
      const { installationId } = f.installation;
      const keyDigest = digestScopedSessionKey(sessionId, key);
      await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
        respawn: { version: 1, directory: process.cwd() }, metadata: { machineId, path: process.cwd(), flavor: 'claude' },
        scopedSessionRequester: { homeServerIdentityId: homeId, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId },
          sessionKeyDigest: keyDigest, start: authorization } });
      // This Home serves only the sealed installation copy on the signed Runtime request.
      const seed = await readOrCreateInstallationXWingSeed(f.installation);
      const holder = { homeId, accountId: 'bob', automationId: '44444444-4444-4444-8444-444444444444', triggerId: '55555555-5555-4555-8555-555555555555', machineId, installationId };
      const { material, accountCurrentness, automationCause } = await createRetainedArmedWorkflowFixture(holder, seed);
      const send = (id: string, target: string) => ({ kind: 'action' as const, id, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        input: { sessionId: { kind: 'literal' as const, value: target }, message: { kind: 'literal' as const, value: 'Summarize the changes' } } });
      const received: string[] = [];
      const due = async (blocks: ReturnType<typeof send>[], workspace: Readonly<{ directory: string; workspaceRefId?: string }>) => {
        const sealedStart = await sealRetainedArmedWorkflowV1({ holder, randomBytes, installationXWingPublicKey: (await createXWingDraft11Recipient(seed)).publicKey,
          material: { ...material, launchFacts: { ...material.launchFacts, actionChoices: normalizeActionsSettingsV1({ v: 1 }) }, namedSessions: [{ id: sessionId, keyDigest }, { id: 'gone-from-here', keyDigest }],
            definition: { ...material.definition, workspace, inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks } } } });
        const storage = createWorkflowRunStorageTestkit({ accountId: 'bob', machineId, runId, state: 'claimed',
          origin: { kind: 'automation', automationId: holder.automationId, cause: automationCause } });
        return await runRetainedArmedWorkflow<unknown, WorkflowClaimForCoordination>({ homeId, happyHomeDir: configuration.happyHomeDir, installationXWingSeed: seed,
          home: { token: token('alice'), serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' },
          claim: { runId, automationId: holder.automationId, attempt: 1, expectedRevision: 1, accountCurrentness, automationCause, definitionEnvelope: 'sealed-for-the-guest' },
          requester: { credentials: f.guest, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId },
            armedWorkflow: { triggerId: holder.triggerId, sealedStart } },
          run: async (claim, credentials) => await (await installGuestCoordinator(f, credentials, storage, (id, input) => {
            received.push(id);
            // Home has accepted the input into Pending. The Session has not materialized it yet.
            const get = vi.mocked(axios.get).getMockImplementation()!;
            const pendingPath = `/v2/sessions/${id}/pending`;
            const originalPath = `/v2/sessions/${id}/messages/by-local-id/${encodeURIComponent(input.localId)}`;
            vi.mocked(axios.get).mockImplementation(async (url, config) => {
              const { pathname, searchParams } = new URL(String(url));
              if (pathname === pendingPath && searchParams.get('includeDiscarded') === 'true') {
                expect(config?.headers?.Authorization === `Bearer ${f.guest.token}`).toBe(true);
                return { status: 200, data: { pending: [{ localId: input.localId, status: 'queued', deliveryStatus: { status: 'queued' } }] } };
              }
              if (pathname === originalPath) {
                expect(config?.headers?.Authorization === `Bearer ${f.guest.token}`).toBe(true);
                throw new AxiosError('Message not found', 'ERR_BAD_REQUEST', undefined, undefined,
                  { status: 404, data: { error: 'Message not found' }, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } });
              }
              return get(url, config);
            });
          }))({ ...claim, causeWorkDepth: 0, expectedRevision: storage.run().revision }) });
      };
      // The guest's own list of Projects stays closed to this computer; the folder is the one their device sealed.
      const result = await due([send('write', sessionId)], { directory: process.cwd(), workspaceRefId: 'own-project' });
      expect(received, JSON.stringify(result)).toEqual([sessionId]);
      expect(result).toMatchObject({ state: 'succeeded' });
    });
  });

  it('opens the guest\'s own Session here for its due schedule only while it still has the key their device named', async () => {
    await withGuestRun('guest', async f => {
      const { authorization } = await f.prepare();
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      const key = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: f.births[0]!.dataEncryptionKey, purpose: 'session' });
      if (!key) throw new Error('The guest cannot open the Session');
      const { installationId } = f.installation;
      const keep = async (sessionKeyDigest: string, accountId = 'bob', on = installationId) => await writeSessionMarker({ trackingKey, pid: process.pid,
        happySessionId: sessionId, startedBy: 'daemon', respawn: { version: 1, directory: process.cwd() }, metadata: { machineId, path: process.cwd(), flavor: 'claude' },
        scopedSessionRequester: { homeServerIdentityId: homeId, attribution: { serverId: homeId, accountId, machineId, installationId: on },
          sessionKeyDigest, start: authorization } });
      const trackingKey = mintSessionTrackingKey();
      const digest = digestScopedSessionKey(sessionId, key);
      await keep(digest);
      const seed = await readOrCreateInstallationXWingSeed(f.installation);
      const holder = { homeId, accountId: 'bob', automationId: '44444444-4444-4444-8444-444444444444', triggerId: '55555555-5555-4555-8555-555555555555', machineId, installationId };
      type Start = Parameters<typeof runRetainedArmedWorkflow<unknown, WorkflowClaimForCoordination>>[0];
      const due = async (session?: Readonly<{ id: string; keyDigest: string }>, scopeSessionId: string | undefined = session?.id,
        run: Start['run'] = async (_claim, credentials) => ({ namedSessions: credentials.heldWorkflowRun?.birth.namedSessions })) => {
        const { armedWorkflow, accountCurrentness, automationCause } = await createRetainedArmedWorkflowFixture(holder, seed, undefined, session);
        return await runRetainedArmedWorkflow({ homeId, happyHomeDir: configuration.happyHomeDir, installationXWingSeed: seed,
          home: { token: token('alice'), serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' },
          claim: { runId, automationId: holder.automationId, attempt: 1, expectedRevision: 1, accountCurrentness, automationCause,
            definitionEnvelope: 'sealed-for-the-guest', ...(scopeSessionId ? { scopeSessionId } : {}) },
          requester: { credentials: f.guest, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId },
            armedWorkflow: { triggerId: holder.triggerId, sealedStart: armedWorkflow } },
          run });
      };
      const refused = (reason: string) => ({ state: 'failed', reason, admission: 'refused' });
      const named = { id: sessionId, keyDigest: digest };
      expect(await due(named)).toEqual({ namedSessions: [{ sessionId, dataKey: encodeBase64(key) }] });
      // It has stopped since: this computer still keeps it, and the schedule goes on in it as in any other Session.
      await removeSessionMarker(trackingKey);
      expect(await due(named)).toEqual({ namedSessions: [{ sessionId, dataKey: encodeBase64(key) }] });
      await keep(digest);
      // The whole start: this computer's own checks accept the step, and its message goes into that Session, stopped or not.
      f.home.servesKeyCopy = true;
      for (const stopped of [false, true]) {
        if (stopped) await removeSessionMarker(trackingKey);
        const received: string[] = [];
        const ended = new AbortController();
        const result = await due(named, sessionId, async (claim, credentials) => {
          const storage = createWorkflowRunStorageTestkit({ accountId: 'bob', machineId, runId, state: 'claimed',
            origin: { kind: 'automation', automationId: holder.automationId, cause: claim.automationCause! } });
          return await (await installGuestCoordinator(f, credentials, storage, id => { received.push(id); ended.abort(); }))(
            { ...claim, causeWorkDepth: 0, expectedRevision: storage.run().revision, signal: ended.signal });
        }).catch((error: unknown) => { if (!ended.signal.aborted) throw error; });
        expect(received, JSON.stringify(result)).toEqual([sessionId]);
      }
      await keep(digest);
      // The Session comes from the person's device, never from the Home alone, and never as another one.
      expect(await due(undefined, sessionId)).toEqual(refused('workflow_trigger_target_save_required'));
      expect(await due(named, 'another-session')).toEqual(refused('workflow_trigger_target_save_required'));
      const reads = f.sessionReads.length;
      for (const change of [async () => await due({ ...named, keyDigest: digestScopedSessionKey(sessionId, randomBytes(32)) }),
        async () => { await keep(digest, 'carol'); return await due(named); },
        async () => { await keep(digest, 'bob', 'another-installation'); return await due(named); }]) {
        expect(await change()).toEqual(refused('workflow_conversation_unavailable'));
      }
      expect(f.sessionReads.length).toBe(reads);
      // The Home puts another key in its place, or doesn't answer: the Session is still here, so the schedule isn't over.
      await keep(digest);
      f.home.keyCopy = encodeBase64((await sealAdmittedMachineInstallationDataKeyEnvelopeV1({ dataKey: randomBytes(32), randomBytes,
        installation: { homeId, accountId: 'alice', machineId, installationId, installationXWingPk: f.home.installationXWingPk }, scope: { purpose: 'session', sessionId } }))!);
      expect(await due(named)).toEqual(refused('target_unavailable'));
      // It runs on another computer now, or was deleted: the Home has it here no more, so this computer keeps nothing of it either.
      await removeSessionMarker(trackingKey);
      f.rows.clear();
      expect(await due(named)).toEqual(refused('workflow_conversation_unavailable'));
      expect(await readKeptScopedSession(sessionId)).toBeNull();
      expect(await due(named)).toEqual(refused('workflow_conversation_unavailable'));
    });
  });

  it.each([
    { scenario: 'starts a due schedule with the Agent selected by the guest’s saved Role', refused: false },
    { scenario: 'records the selected Agent’s native launch refusal', refused: true },
    { scenario: 'resumes a due schedule after admitting the first input', refused: false, restart: true },
    { scenario: 'keeps one encrypted guest file after the step Session finishes and the daemon restarts', refused: false, restart: true, report: true },
    { scenario: 'reattaches a finished guest Session without a daemon checkout answer and keeps the text', refused: false, restart: true, report: true, reattach: true },
  ])('$scenario', async ({ refused, restart, report, reattach }) => {
    await withGuestRun('guest', async f => {
      const { installationId } = f.installation;
      const seed = await readOrCreateInstallationXWingSeed(f.installation);
      const holder = { homeId, accountId: 'bob', automationId: '44444444-4444-4444-8444-444444444444', triggerId: '55555555-5555-4555-8555-555555555555', machineId, installationId };
      const definition = AcpCatalogDefinitionV1Schema.parse({ id: 'mine', name: 'mine', title: 'Mine', launch: { kind: 'command', command: '/guest/mine', args: [] },
        capabilities: { supportsLoadSession: false }, env: {}, createdAt: 1, updatedAt: 1 });
      const agentTarget = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'mine' };
      const roles = projectRequesterRolesV1({ roleIds: 'reviewer',
        overrides: { status: 'ready', overrides: { reviewer: { roleId: 'reviewer', runsAs: { kind: 'session' },
          engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) } } } },
        inventory: { status: 'ready', diagnostics: [], entries: [] } });
      const directory = report ? join(configuration.happyHomeDir, 'guest-workspace') : process.cwd();
      const path = 'guest-report.bin';
      const checks = [{ name: 'Opened the report', outcome: 'passed' }] as const;
      const fileBytes = Uint8Array.of(0x00, 0xff, 0x61, 0x0a);
      const trackingKey = mintSessionTrackingKey();
      const ownerSecret = new Uint8Array(32).fill(17);
      const artifacts = report ? createKeepingArtifactHome('bob', {}) : undefined;
      if (artifacts) {
        await mkdir(directory);
        const get = vi.mocked(axios.get).getMockImplementation()!;
        const post = vi.mocked(axios.post).getMockImplementation()!;
        vi.mocked(axios.get).mockImplementation(async (url, config) => {
          const pathname = new URL(String(url)).pathname;
          if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
          const blob = /^\/v1\/artifacts\/([^/]+)\/blobs\/([^/]+)$/u.exec(pathname);
          if (blob) {
            expect(config?.headers?.Authorization).toBe(`Bearer ${token('bob')}`);
            return { status: 200, data: ArtifactBlobReadResponseV1Schema.parse(artifacts.rows.get(blob[1])?.blob) };
          }
          return pathname.startsWith('/v1/artifacts/') ? artifacts.handle('GET', pathname, undefined, config) : get(url, config);
        });
        vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
          const pathname = new URL(String(url)).pathname;
          if (!pathname.startsWith('/v1/artifacts')) return post(url, body, config);
          if (pathname === ARTIFACT_UPLOAD_PATH_V1) {
            expect(config?.headers?.Authorization).toBe(`Bearer ${token('bob')}`);
            const { id } = readCarrierMutation(body);
            expect(artifacts.rows.has(String(id))).toBe(false);
            return artifacts.handle('POST', '/v1/artifacts', body, config);
          }
          return artifacts.handle('POST', pathname, body, config);
        });
      }
      const { armedWorkflow, accountCurrentness, automationCause } = await createRetainedArmedWorkflowFixture(holder, seed,
        { defaultsByAgentTargetKey: {}, accounts: [], ownAgents: [{ definition, secretEnvironment: { MINE_KEY: 'fixture-mine-key' } }] }, undefined,
        { roleId: 'reviewer', roles, directory, accountXWingPublicKey: f.held.accountXWingPublicKey });
      const received: string[] = [];
      const ended = new AbortController();
      const result = await runRetainedArmedWorkflow<unknown, WorkflowClaimForCoordination>({ homeId, happyHomeDir: configuration.happyHomeDir, installationXWingSeed: seed,
        home: { token: token('alice'), serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' },
        claim: { runId, automationId: holder.automationId, attempt: 1, expectedRevision: 1, accountCurrentness, automationCause, definitionEnvelope: 'sealed-for-the-guest' },
        requester: { credentials: f.guest, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId },
          armedWorkflow: { triggerId: holder.triggerId, sealedStart: armedWorkflow } },
        run: async (claim, credentials) => {
          const storage = createWorkflowRunStorageTestkit({ accountId: 'bob', machineId, runId, state: 'claimed',
            origin: { kind: 'automation', automationId: holder.automationId, cause: claim.automationCause! } });
          let admitted: SessionPendingEnqueueByMachineRequestV1 | undefined;
          const outcome = await (await installGuestCoordinator(f, credentials, storage, async (id, input) => {
            received.push(id);
            admitted = input;
            if (report) {
              await writeFile(join(directory, path), fileBytes);
              await serveCompletedGuestTurn(f, input, JSON.stringify({
                summary: 'Guest work is ready',
                deliverables: [{ kind: 'workspace_file', sessionId: id, path, checks }],
              }), true);
              Object.assign([...f.rows.values()].find(row => row.id === id)!, { active: false });
              await removeSessionMarker(trackingKey);
            }
            ended.abort();
          }, {
            [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE]: { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { 'custom-acp': {
              id: 'custom-acp', identity: agentTarget.identity, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } },
          }, refused ? { type: 'error', errorCode: 'INVALID_REQUEST', errorMessage: 'INVALID_REQUEST' } : undefined,
          report ? async (sessionId, start) => {
            await writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
              metadata: { machineId, path: directory }, respawn: { version: 1, directory },
              scopedSessionRequester: { homeServerIdentityId: homeId, start,
                attribution: { serverId: homeId, accountId: 'bob', machineId, installationId } } });
          } : undefined))(
            { ...claim, causeWorkDepth: 0, expectedRevision: storage.run().revision, signal: ended.signal })
            .catch((error: unknown) => { if (!restart || !ended.signal.aborted) throw error; });
          if (restart) {
            const start = claim.restrictedFirstStart;
            if (!start || !('runDataKey' in start)) throw new Error('Expected the encrypted first start');
            if (!admitted || admitted.content.t !== 'encrypted') throw new Error('The guest did not admit its first input');
            const { sessionId, localId } = admitted;
            const readSteps = () => storage.rows().map(({ index, contentEnvelope }) => openWorkflowProgressStoredEnvelopeV1({
              mode: 'e2ee', runDataKey: start.runDataKey,
              binding: { v: 1, purpose: 'invocation_progress', accountId: 'bob', runId, recordId: index.id, sequence: index.sequence,
                parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
              envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
            }));
            expect(readSteps()).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
              execution: { kind: 'session', sessionId, localInputId: localId },
            }) }));
            const acceptedEnvelope = storage.acceptedEnvelope();
            if (!acceptedEnvelope) throw new Error('The original Run did not keep its accepted snapshot');
            if (!artifacts) {
              await serveCompletedGuestTurn(f, admitted, 'Guest answer');
              const replacement = await installGuestCoordinator(f, credentials, storage, () => {
                throw new Error('Recovery cannot admit a second input');
              });
              return await replacement({ runId, automationId: holder.automationId, automationCause,
                attempt: claim.attempt, accountCurrentness, expectedRevision: storage.run().revision, acceptedEnvelope });
            }

            const post = vi.mocked(axios.post).getMockImplementation()!;
            vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
              if (new URL(String(url)).pathname === '/v3/automations/runs/workflow-storage'
                && z.object({ operation: z.literal('recovery.list') }).safeParse(body).success) {
                expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
                return { status: 200, data: { candidates: [{ run: storage.run(), parentAttempt: claim.attempt }] } };
              }
              return post(url, body, config);
            });
            const recover = () => runWithServerHttpBaseUrl('http://home.test', async () => {
              const recovery = createProductionDaemonWorkflowRuntime({ credentials, accountId: 'bob',
                serverId: configuration.activeServerId, admitWorkflowCheckout: admitWorkflowCheckoutWithIsolationOff }).createRecoveryForMachine({
                machineId, serverIdentityId: homeId, installationIdentity: f.installation,
                requesterWorkAttributionV1: { serverId: homeId, accountId: 'bob', machineId, installationId },
                machineAdmissionTransport: async () => { throw new Error('Recovery cannot admit another input'); },
                machineActionDirectTargetTransport: { machineId, invoke: async method => {
                  throw new Error(`Unexpected recovery request to the vendor: ${method}`);
                } },
              });
              await recovery('startup', undefined, runId);
            });
            expect(await readKeptScopedSession(sessionId)).toMatchObject({ respawn: { directory } });
            expect(artifacts.rows.size).toBe(0);
            if (reattach) {
              await storage.execute({ operation: 'transition', runId, expectedRevision: storage.run().revision,
                state: 'interrupted', checkpointEnvelope: storage.checkpointEnvelope() });
              const step = storage.rows().find(({ index }) => index.parentRecordId !== null);
              if (!step) throw new Error('Expected the interrupted Session step');
              const deps = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain', ctx: null,
                serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: 'http://home.test', runtimeActionMachineId: machineId,
                resolveServerFeaturesSnapshot: () => ({ status: 'ready',
                  features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true } } }) }) });
              const result = await runWithServerHttpBaseUrl('http://home.test', () => deps.workflowAction!({
                actionId: WORKFLOW_RUN_RESUME_ACTION_ID_V1,
                input: { mode: 'recover', runId, expectedRevision: storage.run().revision,
                  invocations: [{ kind: 'reattach', invocation: { recordId: step.index.id } }] },
                context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } },
              }));
              expect(result, JSON.stringify(result)).toMatchObject({ intent: 'recovery_required' });
              expect(storage.rowById(step.index.id)?.index.lifecycle).toBe('completed');
              expect(artifacts.rows.size).toBe(0);
              expect(readSteps()).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
                result: `Guest work is ready\n${path}: Not kept. This computer could not read the file as the requester.`,
              }) }));
              return;
            } else {
              await recover();
            }
            await vi.waitFor(() => {
              const step = storage.rows().find(({ index }) => index.parentRecordId !== null);
              expect(step?.index.lifecycle, JSON.stringify({
                operationsSinceRestart: storage.calls.slice(-10).map(operation => operation.operation),
              })).toBe('completed');
            });
            expect(artifacts.rows.size, JSON.stringify(readSteps().at(-1))).toBe(1);
            const [[artifactId, stored]] = [...artifacts.rows.entries()];
            expect(stored.ownerAccountId).toBe('bob');
            expect(stored.encryptionMode).toBe('e2ee');
            const blob = ArtifactBlobReadResponseV1Schema.parse(stored.blob);
            expect(blob.content.t).toBe('encrypted');
            if (blob.content.t !== 'encrypted') throw new Error('Artifact blob was plaintext');
            expect(decodeBase64(blob.content.c)).not.toEqual(fileBytes);
            const read = (accountId: string, secret: Uint8Array) => runWithServerHttpBaseUrl('http://home.test', () =>
              createCredentialedAccountArtifactStore({ token: token(accountId), encryption: { type: 'legacy', secret } },
                { serverIdentityId: homeId }).readRevisionContent(artifactId, {}));
            const opened = await read('bob', secrets.guest);
            expect(opened?.bytes).toEqual(fileBytes);
            expect(opened?.artifact.provenance?.checks?.items).toEqual(checks);
            expect(opened && opened.artifact.provenance?.returned).toMatchObject({ by: { kind: 'workflow_run', id: runId, sessionId } });
            expect(readSteps()).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
              execution: { kind: 'session', sessionId, localInputId: localId },
              result: expect.stringContaining(artifactId),
            }) }));
            await expect(read('alice', ownerSecret)).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
            await expect(read('bob', secrets.later)).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
            await recover();
            expect([...artifacts.rows.keys()]).toEqual([artifactId]);
            expect(artifacts.writes.filter(path => path === 'POST /v1/artifacts')).toHaveLength(1);
            return;
          }
          if (refused) {
            const start = claim.restrictedFirstStart;
            if (!start || !('runDataKey' in start)) throw new Error('Expected the encrypted first start');
            const progress = storage.rows().filter(({ index }) => index.lifecycle === 'failed').map(({ index, contentEnvelope }) =>
              openWorkflowProgressStoredEnvelopeV1({ mode: 'e2ee', runDataKey: start.runDataKey,
                binding: { v: 1, purpose: 'invocation_progress', accountId: 'bob', runId, recordId: index.id, sequence: index.sequence,
                  parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
                envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope) }));
            expect(progress).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
              reason: { code: 'INVALID_REQUEST',
                failureCause: { phase: 'session.spawn_new', errorClass: 'Error', errorCode: 'INVALID_REQUEST', httpStatus: null } },
            }) }));
          }
          return outcome;
        } }).catch((error: unknown) => { if (!ended.signal.aborted || report) throw error; });
      if (refused) {
        expect(result).toMatchObject({ state: 'failed' });
        expect(f.births).toEqual([]);
        return;
      }
      expect(received, JSON.stringify(result)).toEqual([f.births[0]?.preparedFinalSessionId]);
      expect(f.home.grants).toHaveLength(1);
    });
  });

  it.each([['its process is gone', false, 'cancelled'], ['its process still runs', true, 'unresolved']] as const)(
    'ends a stopped guest step when %s', async (_name, active, kind) => {
    await withGuestRun('guest', async f => {
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      Object.assign([...f.rows.values()][0]!, { active });
      const creationKey = `workflow:${runId}:step`;
      const stop = (created: string) => {
        const operation = { version: 1, operationId: 'startup', revision: 3, actionId: 'session.spawn_new', requestId: creationKey,
          scope: { accountId: 'bob', machineId }, title: 'Create', state: 'succeeded', cancellation: 'supported',
          createdAt: 1, startedAt: 1, settledAt: 2, result: { sessionId: created } };
        const observe = createWorkflowInvocationRecoveryObserver({ credentials: f.held, machineId,
          actionExecutor: { execute: async () => { throw new Error('Stop starts nothing'); } },
          nativeActionOperations: { get: async () => ({ kind: 'found', operation }),
            cancel: async () => { throw new Error('The start already ended'); }, wait: async () => { throw new Error('The start already ended'); } } });
        return runWithServerHttpBaseUrl('http://home.test', () => observe({ run: { id: runId, state: 'cancelled' }, index: { id: 'step', lifecycle: 'admitting' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'step', scope: [] }, attempt: '0',
            logicalInvocationRecordId: 'step', execution: { kind: 'action', actionId: 'session.spawn_new', actionRequestId: creationKey,
              localInputId: creationKey, input: { creationKey }, output: { operation },
              awaitedOperations: [{ key: 'startup', serverId: homeId, machineId, operationId: 'startup' }] } },
          terminalParent: true, cancellationRequested: true }));
      };
      expect(await stop(sessionId)).toMatchObject({ kind });
      // A Session this step didn't start is never stopped for it.
      Object.assign([...f.rows.values()][0]!, { active: false, id: 'another-session' });
      expect(await stop('another-session')).toMatchObject({ kind: 'unresolved' });
    });
  });

  it.each([false, true])('carries the encrypted guest choice %s through Workflow startup to its Session launch', async enabled => {
    await withGuestRun('guest', async f => {
      const codingPromptBehaviorV1 = accountSettingsParse({ codingPromptBehaviorV1: {
        v: 1, planStepsGuidance: enabled, responseOptions: enabled ? 'agent' : 'disabled',
      } }).codingPromptBehaviorV1;
      const birthWithChoices = { ...f.held.heldWorkflowRun!.birth, codingPromptBehaviorV1 };
      const held = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: birthWithChoices });
      const started = await f.prepare(held);
      const result = await runStartup(f, started, held);
      expect(f.admittedStartValues[0]).toMatchObject({ codingPromptBehaviorV1 });
      expect(f.births).toHaveLength(1);
      const sessionId = f.births[0]?.preparedFinalSessionId;
      expect(result).toMatchObject({ sessionId });
      expect(f.nativeLaunches).toEqual([{ sessionId, hasProviderCredential: false }]);
      expect(f.births[0]).toMatchObject({ originKind: 'run_step', originRunId: runId });
      expect(f.order).toEqual(['mint', 'birth', 'key', 'receipt', 'attach']);
    });
  });

  it.each(['before-birth', 'before-input'] as const)(
    'recovers a guest startup after the daemon is replaced at %s', async boundary => {
      await withGuestRun('guest', async f => {
        const serverId = configuration.activeServerId;
        const creationKey = `workflow:${runId}:step`;
        const sessionCreationTag = deriveWorkflowSessionCreationTag(serverId, runId, creationKey);
        const operations: ActionOperationSnapshotV1[] = [];
        const started = await f.prepare();
        const startup = runStartup(f, started, f.held, {
          creationKey, onObservation: async operation => { operations.push(operation); },
          request: { credentials: f.held, directory: process.cwd(), machineId, accountEncryptionCurrentness: null,
            sessionCreationTag, workDepth: 1,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        }, boundary === 'before-birth' ? { type: 'error', errorCode: 'INVALID_REQUEST', errorMessage: 'Runner stopped before birth' } : undefined);
        if (boundary === 'before-birth') await expect(startup).rejects.toThrow();
        const sessionId = boundary === 'before-input' ? (await startup).sessionId : undefined;
        const snapshot = operations.find(operation => operation.state === 'accepted' || operation.state === 'running')!;
        expect(snapshot).toMatchObject({ scope: { accountId: 'bob', machineId }, requestId: creationKey });
        if (sessionId) {
          expect(f.births[0]?.preparedFinalSessionId).toBe(sessionId);
          expect(f.births[0]?.tag).not.toBe(sessionCreationTag);
          await writeSessionMarker({
            trackingKey: mintSessionTrackingKey(), pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
            metadata: { machineId, path: process.cwd() },
            scopedSessionRequester: { homeServerIdentityId: homeId, attribution: {
              serverId: homeId, accountId: 'bob', machineId, installationId: f.installation.installationId,
            } },
          });
        }

        const replacement = createHostActionOperationRuntime({ serverId, machineId, resolveAccountId: async () => 'alice' });
        const resume = (credentials: StoredCredentials) => runWithServerHttpBaseUrl('http://home.test', () =>
          createProductionFreshWorkflowSessionConversation({ credentials, serverId, machineId, originRunId: runId, workDepth: 0,
            machineAdmissionTransport: async () => { throw new Error('Recovery cannot send a first input'); },
            sessionStartup: input => runObservedWorkflowSessionStartup(input, {
              serverId, machineId, rpcContext: {},
              observeExecution: async () => { throw new Error('Recovery cannot admit a second startup'); },
              transport: () => { throw new Error('Recovery cannot launch a second Session'); },
              observeOperation: ({ operationId }) => replacement.handlers.getV2({ operationId }),
              cancelOperation: async () => {}, cleanupOnFailure: async () => {},
            }),
          })({ selection: {}, workspace: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() }, creationKey,
            retainedStartupOperation: { key: 'startup', serverId, machineId, operationId: snapshot.operationId },
            retainedStartupOperationSnapshot: snapshot }));
        if (sessionId) {
          const get = vi.mocked(axios.get).getMockImplementation()!;
          const identityReads: unknown[] = [];
          vi.mocked(axios.get).mockImplementation(async (url, config) => {
            if (new URL(String(url)).pathname === `/v2/sessions/${sessionId}`) {
              identityReads.push(config?.headers?.Authorization);
            }
            return get(url, config);
          });
          await expect(resume(f.held)).resolves.toMatchObject({ sessionId, machineId });
          expect(identityReads).toEqual([`Bearer ${token('bob')}`]);
          const installedSignIn = bindHeldWorkflowRun({ ...f.guest, token: token('alice') }, f.held.heldWorkflowRun!);
          await expect(resume(installedSignIn)).rejects.toMatchObject({ code: 'workflow_startup_discovery_unavailable' });
          expect(f.nativeLaunches).toHaveLength(1);
        } else {
          await expect(resume(f.held)).rejects.toMatchObject({ code: 'workflow_startup_owner_absent' });
          expect(f.nativeLaunches).toHaveLength(0);
        }
      });
    },
  );

  it.each([['starts', false], ['refuses, once their access ended,', true]] as const)(
    '%s a guest\'s step on somebody else\'s computer as that guest when only the signed start names them', async (_name, accessEnded) => {
      await withGuestRun('guest', async f => {
        f.home.accessEnded = accessEnded;
        const started = await f.prepare();
        const { machineAdmission, verifyMachineAdmissionCurrent: _verify, runtimeAccountId: _person, ...context } = started.admission.context as RpcActionExecutorContext;
        expect(machineAdmission).toEqual(f.admission);
        const startup = runStartup(f, { ...started, admission: { ...started.admission, context } });
        if (accessEnded) await expect(startup).rejects.toThrow();
        else await startup;
        // The folder is checked for Bob, never for Alice, who owns the computer.
        expect(f.folderChecks).toEqual([f.admission]);
        expect(f.births).toHaveLength(accessEnded ? 0 : 1);
      });
    });

  it('starts the step\'s Session once the guest\'s own check passed', async () => {
    await withGuestRun('guest', async f => {
      const home = await serveWaitingRule(f, 'succeeded');
      const credentials = withWaitingRule(f);
      await runStartup(f, await f.prepare(credentials), credentials);
      expect(f.births).toHaveLength(1);
      expect([...home.artifacts.rows]).toHaveLength(1);
    });
  });

  it.each([
    { name: 'goes on with the answer their own device sealed', answers: 'guest' as const },
    { name: 'ends without a Session when somebody else sealed the answer', answers: 'later' as const },
    { name: 'ends without a Session when a yes comes that is in no answer of theirs', answers: null },
  ])('asks the guest when their check failed: $name', async ({ answers }) => {
    await withGuestRun('guest', async f => {
      const home = await serveWaitingRule(f, 'failed');
      const credentials = withWaitingRule(f);
      const observations: Parameters<NonNullable<Parameters<typeof runObservedWorkflowSessionStartup>[0]['onObservation']>>[0][] = [];
      let finish!: () => void;
      const finishStartup = new Promise<void>(resolve => { finish = resolve; });
      const startup = runStartup(f, await f.prepare(credentials), credentials, {
        creationKey: `workflow:${runId}:step`,
        request: { credentials, directory: process.cwd(), machineId, accountEncryptionCurrentness: null, workDepth: 1,
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        onObservation: async operation => { observations.push(operation); },
      }, undefined, async () => { await finishStartup; }).then(() => 'started', () => 'ended');
      const inHome = <T,>(run: () => Promise<T>) => runWithServerHttpBaseUrl('http://home.test', run);
      const { artifactId, yes } = await vi.waitFor(async () => {
        const [artifactId] = home.artifacts.rows.keys();
        const request = artifactId ? await inHome(() => home.guest.approvalsGet({ artifactId })) : null;
        if (!artifactId || request?.v !== 2 || !('automaticChecks' in request) || request.automaticChecks?.phase !== 'override') throw new Error('not asked yet');
        const currentRequest = ApprovalRequestV2Schema.parse(request);
        const now = Date.now();
        return { artifactId, yes: { ...currentRequest, status: 'approved' as const, updatedAtMs: now, decision: { kind: 'approve' as const, decidedAtMs: now },
          automaticChecks: { ...request.automaticChecks, phase: 'passed' as const } } };
      }, { timeout: 10_000 });
      expect(f.births).toHaveLength(0);
      // A Team member who reads this Run holds its key. It opens no question, and the value for questions is in nothing the Home got.
      const row = home.artifacts.rows.get(artifactId)!;
      const { questionKey } = credentials.heldWorkflowRun!.birth;
      for (const key of [f.runDataKey, deriveWorkflowQuestionDataKeyV1(f.runDataKey, artifactId)])
        for (const sealed of [row.header, row.body]) expect(decryptWithDataKey(decodeBase64(String(sealed)), key)).toBeNull();
      expect(home.artifacts.envelopes.size).toBe(0);
      expect(JSON.stringify([row, f.births, f.home.grants, vi.mocked(axios.request).mock.calls])).not.toContain(questionKey);
      // After a restart the step has the same id, so it finds its open question instead of asking a second one.
      const { automaticChecks: _checks, ...repeated } = yes;
      expect(await inHome(() => home.store(withWaitingRule(f)).approvalsCreate({ request: { ...repeated, status: 'open', decision: undefined } })))
        .toMatchObject({ artifactId, request: { status: 'open', automaticChecks: { phase: 'override' } } });
      expect(home.artifacts.rows.size).toBe(1);

      if (answers === 'guest') {
        expect(await inHome(() => home.guest.approvalsUpdate({ artifactId, request: yes, expectedStatus: 'open' }))).toEqual({ ok: true });
      } else if (answers) {
        // Everybody can seal a yes to the guest's public key. Only this question's key is out of their reach.
        const asked = home.artifacts.rows.get(artifactId)!;
        home.artifacts.rows.delete(artifactId);
        await inHome(() => home.store(withWaitingRule(f, answers)).approvalsCreate({ request: yes }));
        home.artifacts.rows.set(artifactId, { ...home.artifacts.rows.get(artifactId)!, headerVersion: Number(asked.headerVersion) + 1, bodyVersion: Number(asked.bodyVersion) + 1 });
        // The guest's own devices don't take it for the question either.
        await expect(inHome(() => home.guest.approvalsGet({ artifactId }))).rejects.toThrow();
      }
      // The Home delivers a yes in the guest's name to the waiting step, as the decision's own owner does on this computer.
      expect(await getSharedBlockingApprovalCoordinator().resolveBlockingDecision({ artifactId, request: yes,
        decision: 'approve', decisionAuthority: 'present_user' })).toEqual({ resolved: true });
      try {
        if (answers === 'guest') {
          await vi.waitFor(() => {
            const hold = observations.findIndex(operation => operation.progress?.kind === 'phase'
              && operation.progress.phase === 'waiting_for_approval');
            expect(hold).toBeGreaterThanOrEqual(0);
            expect(observations.slice(hold + 1)).toContainEqual(expect.objectContaining({ state: 'running' }));
            expect(observations.at(-1)?.progress).not.toMatchObject({ phase: 'waiting_for_approval' });
          });
        }
      } finally {
        finish();
        expect(await startup).toBe(answers === 'guest' ? 'started' : 'ended');
      }
      expect(f.births).toHaveLength(answers === 'guest' ? 1 : 0);
    });
  });

  it('ends an Action step that must ask in the person\'s own scheduled Run, whose answer this computer could never read', async () => {
    await withGuestRun('guest', async f => {
      const home = await serveWaitingRule(f, 'failed');
      const get = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (url, config) => new URL(String(url)).pathname === '/v2/account/settings'
        ? { status: 200, data: { content: null, version: 0 } } : get(url, config));
      const recipient = { recipientAccountId: 'bob', publicKey: f.guest.accountXWingPublicKey!, bindingFingerprint: f.recipientFingerprint };
      const credentials = bindRestrictedStartToCredentials({ token: f.guest.token, encryption: null }, runId, { runDataKey: f.runDataKey,
        launchFacts: f.held.heldWorkflowRun!.birth.launchFacts, ownerWriteRecipient: { kind: 'other', bindingFingerprint: f.recipientFingerprint, publicKey: encodeBase64(recipient.publicKey) },
        recipientKeyEnvelopes: [await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient }, purpose: 'workflow-run', dataKey: f.runDataKey, randomBytes })] });
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createTestWorkflowCoordinator({ store,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
        executeStep: async () => { throw new Error('No Agent step here'); },
        action: { observeRun: async () => { throw new Error('No child Run here'); },
          executor: createCliActionExecutorFromCredentials({ credentials, serverId: configuration.activeServerId, serverApiUrl: 'http://home.test', serverIdentityId: homeId, machineId }),
          buildContext: async input => ({ ...buildWorkflowActionContext(input), serverId: configuration.activeServerId, serverIdentityId: homeId,
            runtimeAccountId: 'bob', expectedAccountId: 'bob' }) } });
      const ended = await runWithServerHttpBaseUrl('http://home.test', () => coordinator.run({ runId, inputs: {}, executionTarget: { kind: 'session' }, hasApprovedOperation: false,
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'remove', actionId: 'projects.sources.delete', input: {
          serverId: { kind: 'literal', value: configuration.activeServerId }, sourceId: { kind: 'literal', value: 'source-1' }, expectedRevision: { kind: 'literal', value: 1 } } }] },
        origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'due', requester: { accountId: 'bob', serverId: homeId } } },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-1', triggerRevision: 1, occurredAt: 1,
          evidence: { scheduledFor: 1 }, occurrenceKey: 'A'.repeat(43) }) }));
      expect(ended).toMatchObject({ reason: 'approvals_not_supported' });
      expect(store.list()).toMatchObject([{ blockId: 'remove', lifecycle: 'failed' }]);
      expect(home.artifacts.rows.size).toBe(0);
    });
  });

  it('asks nothing in a Run whose start brought no value for questions', async () => {
    await withGuestRun('guest', async f => {
      const home = await serveWaitingRule(f, 'failed');
      const credentials = withWaitingRule(f, null);
      await expect(f.prepare(credentials).then(started => runStartup(f, started, credentials))).rejects.toThrow();
      expect(home.artifacts.rows.size).toBe(0);
      expect(f.births).toHaveLength(0);
    });
  });

  it('refuses a key the Home names in place of the one the guest sealed', async () => {
    await withGuestRun('later', async f => {
      await expect(f.prepare()).rejects.toMatchObject({ code: 'recipient_changed' });
      expect(f.post).not.toHaveBeenCalled();
    });
  });

  it('seals nothing to a receiving key the Home names in place of this computer\'s own', async () => {
    await withGuestRun('guest', async f => {
      f.home.installationXWingPk = Buffer.from((await createXWingDraft11Recipient(randomBytes(32))).publicKey).toString('base64url');
      await expect(f.prepare()).rejects.toMatchObject({ code: 'credential_scope_denied' });
      expect(f.order).toEqual(['mint']);
    });
  });

  it('says that the recovery key changed when the Home learns it between the check and the start', async () => {
    await withGuestRun('guest', async f => {
      const prepared = await f.prepare();
      f.home.recipientChanged = true;
      expect(await f.launch(prepared)).toMatchObject({ ok: false, result: { errorDetail: { kind: 'session_creation_access_refused', code: 'recipient_changed' } } });
    });
  });

  it('gives a step only the account it uses, sealed for its Session, and stops at one the guest could not lend', async () => {
    await withGuestRun('guest', async f => {
      const content = (apiKey: string) => ({ kind: 'connectedService' as const, authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`,
        payload: { v: 1 as const, values: { apiKey } } });
      const signIns: RunSignIns = { defaultsByAgentTargetKey: {}, accounts: [
        { account: { service: anthropic, accountId: 'work' }, content: content('fixture-work-key') },
        { account: { service: anthropic, accountId: 'private' }, content: content('fixture-private-key') },
        { account: { service: anthropic, accountId: 'old' }, content: { refusal: 'access_only_expired', label: 'My subscription' } }] };
      const lending = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const started = await f.launch(await f.prepare(lending, undefined, pick('work')));
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      expect(f.order).toEqual(['mint', 'birth', 'key', 'grants', 'receipt', 'attach']);
      expect(f.births).toHaveLength(1);
      expect(f.home.grants).toMatchObject([{ sessionId: started.session.sessionId, machineId,
        grants: [{ credential: { kind: 'connectedService', service: anthropic, accountId: 'work' } }] }]);
      const sessionKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: String(f.births[0]?.dataEncryptionKey), purpose: 'session' });
      if (!sessionKey) throw new Error('The guest cannot open the step Session');
      const [lent] = f.home.grants;
      const grant = lent?.operation === 'set' ? lent.grants[0] : undefined;
      if (!grant) throw new Error('The Home got no grant');
      const installationXWingSeed = await readOrCreateInstallationXWingSeed(f.installation);
      const open = (key: Uint8Array | null) => openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'bob' }, grant,
        sessionId: started.session.sessionId, machineId, installationId: f.installation.installationId,
        installationXWingSeed, sessionCipher: key && createSessionDataKeyCipher(key) });
      expect(await open(sessionKey)).toEqual(content('fixture-work-key'));
      expect(await open(null)).toBeNull();
      // The Home sees sealed bytes only, and the Session is given nothing about the other account.
      const published = JSON.stringify([f.home.grants, f.births, started.session]);
      for (const secret of ['fixture-work-key', 'fixture-private-key', '"private"']) expect(published).not.toContain(secret);

      const posts = f.post.mock.calls.length;
      await expect(f.prepare(lending, `workflow:${runId}:old`, pick('old'))).rejects.toMatchObject({ code: 'access_only_expired',
        message: 'Connected account: My subscription' });
      expect(f.post.mock.calls).toHaveLength(posts);
      // A Pool without an account never starts a Session with the computer owner's sign-in.
      await expect(f.prepare(lending, `workflow:${runId}:empty`, pickPool('empty'))).rejects.toMatchObject({ code: 'connected_account_not_lendable' });
      expect(f.births).toHaveLength(1);
      expect(f.home.grants).toHaveLength(1);
    });
  });

  it.each(['App', 'CLI', 'CLI subscription'] as const)(
    'runs the guest’s pressed Workflow on the picked sign-in (%s)', async surface => {
      await withGuestRun('guest', async f => {
        const homeUrl = 'https://pressed-workflow.test';
        const secret = secrets.guest;
        const privateAccountMaterial = [secret, deriveAccountContentRootV2(secret)]
          .flatMap(key => [encodeBase64(key), encodeBase64(key, 'base64url')]);
        const credentials: StoredCredentials = { token: createAccountTokenForTests('bob', { currentAccount: true, signInId: 'bob-sign-in' }), credentialProvenance: 'stored_session',
          encryption: { type: 'legacy', secret } };
        const app = surface === 'App' ? await (async () => {
          const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import(
            '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness');
          const { installLocalStorageMock, installWebLockManagerMock } = await import(
            '../../../../ui/sources/auth/storage/tokenStorage.web.testHelpers');
          const storage = installLocalStorageMock();
          const locks = installWebLockManagerMock();
          const homes = createHomeGovernanceHarness();
          installHomeGovernanceBoundaries(homes);
          onTestFinished(async () => { await homes.reset(); locks.restore(); storage.restore(); });
          const serverId = await homes.addHome({ name: 'Workflow Home', serverUrl: homeUrl, serverIdentityId: homeId,
            accountId: 'bob', currentAccount: true, accountEncryptionMode: 'e2ee', active: false,
            credentials: { token: credentials.token, secret: encodeBase64(secret, 'base64url') } });
          return { homes, serverId };
        })() : null;
        const responses = new Map<string, (body: unknown) => Promise<unknown>>();
        const traffic: { path: string; input: unknown }[] = [];
        const answerHome = (path: string, answer: { body: unknown } | {
          select: (body: unknown) => { body: unknown } | Promise<{ body: unknown }>;
        }) => {
          if (app) app.homes.answer(app.serverId, path, answer);
          responses.set(path, async body => 'select' in answer ? (await answer.select(body)).body : answer.body);
        };
        const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', contentKeyFingerprint: guestContentKeyFingerprint, ...f.homeProof });
        const accountCurrentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
        answerHome(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: currentness });
        answerHome('/v1/account/encryption/currentness', { body: { ...currentness, ...accountCurrentness, accountScopedWriteV2At: 1 } });
        answerHome('/v1/account/project-rows/list', { body: { status: 'listed', rows: [], coverage: 'complete' } });
        answerHome(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: { v: 1, rows: [] } });
        answerHome('/v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 1 } });
        const sealing = { randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
          material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
        answerHome('/v2/account/settings', { body: { version: 1, content: { t: 'encrypted',
          c: sealAccountScopedBlobCiphertext({ ...sealing, kind: 'account_settings', payload: {} }) } } });
        answerHome('/v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'absent' } });
        answerHome(PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows: [] } });
        for (const key of PromptLibraryCatalogKeyV1Schema.options) {
          answerHome(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${key}`, { body: { status: 'absent' } });
        }
        const subscription = surface === 'CLI subscription';
        const accountId = 'picked';
        const service = subscription ? { pluginId: 'happier.agent.codex', localId: 'openai-codex' } : anthropic;
        const agent = subscription ? 'codex' : 'claude';
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: service.pluginId, localId: agent } };
        const account = { service, accountId };
        const apiKey = 'picked-workflow-api-key';
        const payload = { v: 1, values: subscription
          ? { accessToken: 'subscription-access', refreshToken: 'subscription-refresh', expiresAtMs: String(Date.now() + 86_400_000) }
          : { apiKey } };
        const credentialRecord = {
          ref: account, authenticationModeId: subscription ? 'oauth' : 'api-key', revisionSemantics: 'revisioned',
          credentialRevision: `csr_${'a'.repeat(22)}`, configurationRevision: null,
          metadata: subscription ? { kind: 'oauth', scopes: [], displayName: 'My subscription' } : { kind: 'token' },
          content: sealQualifiedConnectedAccountContentEnvelope({ ...sealing, kind: 'credential', accountMode: 'e2ee',
            payload }),
        };
        answerHome('/v4/connect/qualified/credential', { body: credentialRecord });
        const installationId = f.installation.installationId;
        const target = { kind: 'machine' as const, machineId };
        const custody = { accountMode: 'e2ee' as const, installationId, installationMlDsa65PublicKey: f.installed.installationMlDsa65Pk,
          custodian: { accountId: 'alice', displayName: 'Alice' }, accessClass: 'restricted' as const, sessionStart: 'scoped' as const };
        const machineAdmission = f.admission;
        const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
        const actionPath = `/v1/actions/${actionId}`;
        const binding = { actionId, requestId: runId, accountId: 'bob', serverIdentityId: homeId, target, authentication: { kind: 'account' as const, tokenEpoch: 0 } };
        answerHome(`/v1/machines/${machineId}`, { body: { machine: { id: machineId, managedMachineRef: null, active: true,
          accessClass: 'restricted', installationMlDsa65PublicKey: custody.installationMlDsa65PublicKey, kind: 'persistent', storageMode: 'plain', metadata: null, daemonState: null,
          installationId, revokedAt: null, replacedByMachineId: null, access: { role: 'use', resourceMode: 'plain',
            custodian: custody.custodian, accessState: 'ready', sessionStart: 'scoped', effectiveAccessClass: 'restricted' } } } });
        answerHome(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: raw => {
          const { envelope, workflowRequesterConfirmation } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
          return { body: ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'home-signed-workflow', installationRecipient: { installationId,
              installationMlDsa65PublicKey: f.installed.installationMlDsa65Pk, installationXWingPublicKey: f.installed.installationXWingPk,
              accessClass: 'restricted', ...f.pairing },
            binding: { ...binding, machineId, installationId, custodianAccountId: 'alice', admittedMachineRole: 'use', accountEncryptionMode: 'e2ee',
              restrictedTarget: true, restrictedWorkflowStart: true, workflowRequesterConfirmation,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
              ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
          }) };
        } });
        const seed = await readOrCreateInstallationXWingSeed(f.installation);
        const openedStart = vi.fn<Parameters<typeof executeExternalAction>[0]['executor']['execute']>(async (_id, receivedInput, context) => {
          const authorization = context?.externalActionExecutionAuthorization;
          const birth = readPressedWorkflowMaterial(authorization)?.birth;
          if (!authorization || !birth) throw new Error('The installed computer could not open the signed start');
          expect(authorization.binding).toMatchObject({ accountId: 'bob', custodianAccountId: 'alice' });
          expect(JSON.stringify(birth)).not.toContain(credentials.token);
          for (const key of privateAccountMaterial) expect(JSON.stringify(birth)).not.toContain(key);
          const request = WorkflowRunStartRequestV1Schema.parse(receivedInput);
          if (request.source.kind !== 'inline') throw new Error('Expected the pressed inline Workflow');
          const { runDataKey, dataEncryptionKey } = birth.birth;
          const rawRunKey = decodeBase64(runDataKey);
          const witness = projectAutomationAccountCurrentnessWitnessV1(accountCurrentness);
          if (!witness) throw new Error('Expected the current Account key');
          const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: request.source.definition,
            admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true }, holdsOnlyRunKey: true,
            context: { source: { kind: 'inline' }, inputs: request.inputs ?? {}, machineId, executionTarget: { kind: 'session' },
              workspaceTarget: { project: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() } },
              origin: { kind: 'direct', authenticatedStarterV1: { requestRef: authorization.binding.requestId,
                requester: { accountId: authorization.binding.accountId, serverId: authorization.binding.serverIdentityId } } },
              authorization: { principal: { kind: 'host' } } },
          });
          if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
          const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'e2ee', runDataKey: rawRunKey, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'bob', runId },
            acceptedSnapshot: accepted.snapshot,
          }));
          const storage = createWorkflowRunStorageTestkit({ accountId: 'bob', machineId, runId, state: 'claimed', origin: { kind: 'direct' }, acceptedEnvelope,
            keyCensus: { ...createPlainWorkflowRunKeyCensusFixture({ runId, accountId: 'bob' }), encryptionMode: 'e2ee',
              ownerAccountCurrentness: witness, dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey } });
          const installed = bindPressedRestrictedStartToCredentials({ token: token('alice'), encryption: null }, runId, 'bob', birth);
          const answer = 'Answer from the picked account';
          const coordinator = await installGuestCoordinator(f, installed, storage, async (sessionId, message) => {
            const lent = f.home.grants.find(entry => entry.sessionId === sessionId);
            expect(lent).toMatchObject({ grants: [{ credential: { accountId } }] });
            const grant = lent?.operation === 'set' ? lent.grants[0] : undefined;
            const session = f.births.find(entry => entry.preparedFinalSessionId === sessionId);
            const sessionKey = await openResourceDataKeyEnvelope({ credentials,
              dataEncryptionKey: session?.dataEncryptionKey ?? '', purpose: 'session' });
            if (!grant || !sessionKey) throw new Error('Expected the picked account sealed to the guest’s Session');
            expect(await openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'bob' }, grant, sessionId,
              machineId, installationId, installationXWingSeed: seed, sessionCipher: createSessionDataKeyCipher(sessionKey) }))
              .toMatchObject({ payload: { values: { apiKey } } });
            await serveCompletedGuestTurn(f, message, answer, true, installed.token);
          }, {
            [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE]: { protocolVersion: 1,
              projection: { v: 2, generation: 1, familiesById: {}, agentsById: { claude: {
                id: 'claude', identity: agentTarget.identity, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
              } } } },
            [RPC_METHODS.CAPABILITIES_DETECT]: { protocolVersion: 1, results: { 'cli.claude': {
              ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
                update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
                platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] },
            } } },
          }, undefined, async (sessionId, _start, options) => {
            const scopedSessionRequester = readScopedSessionRequester({ token: installed.token, options });
            if (!scopedSessionRequester) throw new Error('The launch has no scoped Session requester');
            await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: process.pid, happySessionId: sessionId,
              startedBy: 'daemon', respawn: { version: 1, directory: options.directory }, scopedSessionRequester });
          }, { machineAdmission: { ...machineAdmission, encryptionMode: 'e2ee' }, verifyMachineAdmissionCurrent: async () => true,
            pressed: { runId, accountCurrentness: witness, recipientFingerprint: birth.accountXWingPublicKeyFingerprint } });
          const outcome = await coordinator({ runId, attempt: 1, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness: witness });
          const progress = storage.rows().map(({ index, contentEnvelope }) => openWorkflowProgressStoredEnvelopeV1({
            mode: 'e2ee', runDataKey: rawRunKey, binding: { v: 1, purpose: 'invocation_progress', accountId: 'bob',
              runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
              memberOrdinal: index.memberOrdinal, attempt: index.attempt }, envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
          }));
          expect(outcome, JSON.stringify({ outcome, progress, order: f.order, appPaths: app?.homes.requests.map(({ path }) => path) })).toMatchObject({ state: 'succeeded' });
          expect(f.births).toHaveLength(1);
          expect(progress).toContainEqual(expect.objectContaining({ kind: 'available',
            content: expect.objectContaining({ result: answer }) }));
          return { ok: true, result: { run: storage.run(), admission: 'created' } };
        });
        // Home forwards the client's body to the installed computer and relays its response.
        answerHome(actionPath, { select: async body => {
          expect(JSON.stringify(body)).not.toContain(apiKey);
          expect(JSON.stringify(body)).not.toContain(credentials.token);
          for (const key of privateAccountMaterial) expect(JSON.stringify(body)).not.toContain(key);
          const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          if (!executionAuthorization) throw new Error('Expected the signed Workflow start');
          const received = await executeExternalAction({
            actionId, envelope, executionAuthorization, currentMachineId: machineId, currentInstallationId: installationId,
            currentServerId: configuration.activeServerId, currentServerHttpBaseUrl: 'http://home.test', currentAccountId: 'alice',
            receivingCustody: testAccountActionCustody, machineAdmission,
            externalActionMachineRequestPrivateKey: f.installation.privateKey,
            principal: { accountId: 'bob', authority: 'present_user', authentication: binding.authentication },
            verifyExecutionAuthorization: async ({ authorization }) => authorization.token === 'home-signed-workflow',
            resolveTarget: async ({ target }) => target ?? null,
            surface: app ? 'ui' : 'cli',
            executor: { execute: openedStart },
          });
          return { body: received.kind === 'response' ? received.response : received };
        } });
        const input = { runId, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {},
          blocks: [{ kind: 'step', id: 'check', input: [], result: { kind: 'text' },
            document: { text: 'Read the project', references: [], attachments: [] },
            execution: { conversation: { kind: 'fresh' }, agentTarget, connectedServices: {
              v: 2, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
                source: 'connected', selection: 'profile', profileId: accountId,
              } },
            } },
          }],
        } } };
        const press = async () => {
          if (app) {
            const { captureLazyActionAccountContext } = await import('../../../../ui/sources/sync/ops/actions/actionAccountContext');
            const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } =
              await import('../../../../ui/sources/sync/domains/plugins/availability/projection');
            const { executeOriginalAccountActionTransport } = await import('../../../../ui/sources/sync/api/externalActionAccountTransport');
            const captured = await captureLazyActionAccountContext(app.serverId);
            if (!captured) throw new Error('Expected the requester’s home');
            onTestFinished(() => captured.dispose());
            const { PLUGIN_MANIFEST } = await import('../../../../../packages/plugins/claude/src/manifest');
            const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
            const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
            const { projectBundledPluginUiFirstPaintDeclaration } = await import('../../../scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
            const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
            const declaration = { pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Claude',
              packageName: '@happier-dev/plugins-claude', normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest),
              artifactGraphs: [], collectionContracts: [], declaredExecution: { daemonActions: false, contributionPoints: false } };
            packagedPlugins.declarations = [{ ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration }];
            onTestFinished(() => { packagedPlugins.declarations = []; });
            await ensureBundledPluginUiDeclarationsLoaded();
            replacePluginAccountAvailabilityProjection({ scope: captured.accountLifetime.scope,
              snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
            const { createUiConnectedAccountContent } = await import('../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountContent');
            app.homes.answer(app.serverId, 'GET /v4/connect/qualified/credential', { body: {
              ...credentialRecord, content: await createUiConnectedAccountContent(captured).seal('credential', 'e2ee', payload),
            } });
            return executeOriginalAccountActionTransport({ account: captured, accountMode: 'e2ee',
              binding, authority: 'present_user', input, machineCustody: custody });
          }
          // The two clients reach the same Home. The daemon still uses its installed identity below.
          const get = vi.mocked(axios.get).getMockImplementation()!;
          const post = vi.mocked(axios.post).getMockImplementation()!;
          const send = async (url: string, data?: unknown) => {
            const path = new URL(url).pathname;
            // Decode the transport's actual wire body, including a compressed start.
            const input = decodeExternalActionHttpBodyV1(data)?.body ?? data;
            traffic.push({ path, input });
            const respond = responses.get(path);
            if (!respond) throw new Error(`Unexpected requester HTTP request: ${url}`);
            return { status: 200, data: await respond(input) };
          };
          vi.mocked(axios.get).mockImplementation((url, config) => url.startsWith(homeUrl)
            ? send(url) : get(url, config));
          vi.mocked(axios.post).mockImplementation((url, data, config) => url.startsWith(homeUrl)
            ? send(url, data) : post(url, data, config));
          const confirmation = projectWorkflowRequesterConfirmationInputV1(binding, input);
          if (!confirmation) throw new Error('Expected the Workflow disclosure');
          return dispatchOriginalAccountAction({ actionId, requestId: runId, input, target, credentials,
            serverHttpBaseUrl: homeUrl, serverIdentityId: homeId, authority: 'present_user',
            invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
              presentUserConfirmation: { actionId, requestId: runId, accountId: 'bob', serverId: homeId, target,
                inputDigest: confirmation.inputDigest } } });
        };
        const result = await press();
        if (openedStart.mock.results[0]?.type === 'return') await openedStart.mock.results[0].value;
        const requests = app ? app.homes.requests : traffic;
        const deliveries = requests.filter(request => request.path === actionPath);
        if (subscription) {
          expect(result, JSON.stringify(requests.map(({ path }) => path))).toMatchObject({ ok: false, errorCode: 'connected_account_own_machine_required',
            details: { accountName: 'My subscription' }, effectAttempted: false });
          expect(deliveries).toEqual([]);
          expect(openedStart).not.toHaveBeenCalled();
          expect(f.births).toEqual([]);
          return;
        }
        expect(deliveries, JSON.stringify([result, requests.map(({ path }) => path)])).toHaveLength(1);
        expect(openedStart).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ ok: true, result: { run: { id: runId, ownerAccountId: 'bob', state: 'succeeded' } } });
      }, 'restricted');
    });

  it('starts successive steps of a retained encrypted Workflow with only each step’s picked account', async () => {
    await withGuestRun('guest', async f => {
      const installationId = f.installation.installationId;
      const holder = { homeId, accountId: 'bob', automationId: '44444444-4444-8444-8444-444444444444',
        triggerId: '55555555-5555-4555-8555-555555555555', machineId, installationId };
      const installationXWingSeed = await readOrCreateInstallationXWingSeed(f.installation);
      const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
      const selected = ['work', 'private'];
      const signIns: RunSignIns = { defaultsByAgentTargetKey: {}, accounts: selected.map(accountId => ({
        account: { service: anthropic, accountId },
        content: { kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`,
          payload: { v: 1, values: { apiKey: `fixture-${accountId}-key` } } },
      })) };
      const { material, accountCurrentness, automationCause } = await createRetainedArmedWorkflowFixture(holder, installationXWingSeed,
        signIns, undefined, { agentTarget, directory: process.cwd(), accountXWingPublicKey: f.held.accountXWingPublicKey });
      const inlineDefinition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: { agentTarget, conversation: { kind: 'fresh' } },
        blocks: selected.map(accountId => ({ kind: 'step', id: accountId, input: [],
          document: { text: accountId, references: [], attachments: [] }, result: { kind: 'text' },
          execution: { connectedServices: pick(accountId) },
        })),
      };
      const sealedStart = await sealRetainedArmedWorkflowV1({ holder, randomBytes,
        installationXWingPublicKey: (await createXWingDraft11Recipient(installationXWingSeed)).publicKey,
        material: { ...material, definition: { ...material.definition, inlineDefinition } } });
      const received: string[] = [];
      const outcome = await runRetainedArmedWorkflow({
        homeId, happyHomeDir: configuration.happyHomeDir, installationXWingSeed,
        home: { token: token('alice'), serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://home.test' },
        claim: { runId, automationId: holder.automationId, attempt: 1, expectedRevision: 1,
          accountCurrentness, automationCause, causeWorkDepth: 0, definitionEnvelope: 'sealed-for-the-guest' } satisfies WorkflowClaimForCoordination,
        requester: { credentials: f.guest, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId },
          armedWorkflow: { triggerId: holder.triggerId, sealedStart } },
        run: async (claim: WorkflowClaimForCoordination, credentials) => {
          expect(credentials.encryption).toBeNull();
          const definition = claim.restrictedFirstStart?.definition.inlineDefinition;
          if (!definition) throw new Error('The retained Workflow did not open its definition');
          expect(definition).toEqual(inlineDefinition);
          for (const step of definition.blocks) {
            if (step.kind !== 'step') throw new Error('Expected an Agent step in the retained Workflow');
            const connectedServices = step.execution?.connectedServices;
            if (connectedServices?.v !== 2) throw new Error('Expected the retained step to carry the picked accounts');
            const started = await f.launch(await f.prepare(credentials, `workflow:${runId}:${step.id}`, connectedServices));
            if (!started.ok) throw new Error(JSON.stringify(started.result));
            const sessionId = started.session.sessionId;
            const lent = f.home.grants.find(entry => entry.sessionId === sessionId);
            expect(lent).toMatchObject({ grants: [{ credential: { accountId: step.id } }] });
            const grant = lent?.operation === 'set' ? lent.grants[0] : undefined;
            const birth = f.births.find(entry => entry.preparedFinalSessionId === sessionId);
            const sessionKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
              dataEncryptionKey: birth?.dataEncryptionKey ?? '', purpose: 'session' });
            if (!grant || !sessionKey) throw new Error('Expected the picked account sealed to the Session');
            expect(await openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'bob' }, grant, sessionId,
              machineId, installationId, installationXWingSeed, sessionCipher: createSessionDataKeyCipher(sessionKey) }))
              .toMatchObject({ payload: { values: { apiKey: `fixture-${step.id}-key` } } });
            received.push(sessionId);
          }
          return { state: 'succeeded' };
        },
      });
      expect(outcome, JSON.stringify({ outcome, order: f.order })).toMatchObject({ state: 'succeeded' });
      expect(new Set(received).size).toBe(2);
      expect(JSON.stringify(f.home.grants)).not.toMatch(/fixture-(?:work|private)-key/u);
    });
  });

  it.each(['pool', 'account'] as const)('refuses a plain pressed step whose selected %s was never delivered', async choice => {
    await withGuestRun('guest', async f => {
      const currentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
      const connectedServices: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': choice === 'pool'
          ? { source: 'connected', selection: 'group', groupId: 'not-lent' }
          : { source: 'connected', selection: 'profile', profileId: 'not-lent' },
      } };
      await expect(f.prepare({ ...f.guest, token: token('alice') }, undefined, connectedServices, undefined, teamModelAgent,
        undefined, undefined, undefined, undefined, undefined, { runId, accountCurrentness: currentness })).rejects.toMatchObject({
        code: 'connected_account_not_lendable',
      });
      expect(f.births).toEqual([]);
      expect(f.nativeLaunches).toEqual([]);
    });
  });

  it.each(['plain', 'e2ee'] as const)('refuses a late custom Agent named by a %s pressed Run before minting the Session', async mode => {
    await withGuestRun('guest', async f => {
      const currentness = mode === 'plain' ? { mode, version: 1, contentKeyFingerprint: null } : {
        mode, version: 1, contentKeyFingerprint: 'fixture-content-key',
      };
      const target = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'selected-later' };
      const before = f.post.mock.calls.length;
      await expect(f.prepare(bindHeldWorkflowRun({ ...f.guest, token: token('alice') }, f.held.heldWorkflowRun!), undefined, undefined, undefined, target, undefined, undefined, undefined,
        undefined, undefined, { runId, accountCurrentness: currentness })).rejects.toMatchObject({
        details: { code: 'ACP_CATALOG_UNAVAILABLE', definitionId: 'selected-later' },
      });
      expect(f.post.mock.calls).toHaveLength(before);
      expect(f.births).toHaveLength(0);
    });
  });

  it('starts a step with the guest\'s own Agent as their device sent it, its keys sealed for the Session', async () => {
    await withGuestRun('guest', async f => {
      const agent = (id: 'mine' | 'other') => ({ definition: AcpCatalogDefinitionV1Schema.parse({ id, name: id, title: id, launch: { kind: 'command', command: `/guest/${id}`, args: [] }, capabilities: { supportsLoadSession: false },
        env: { MODE: { t: 'literal', v: 'quiet' } }, createdAt: 1, updatedAt: 1 }), secretEnvironment: { AGENT_KEY: `fixture-${id}-key` } });
      const signIns: RunSignIns = { defaultsByAgentTargetKey: {}, accounts: [], ownAgents: [agent('mine'), agent('other')] };
      const lending = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const prepared = await f.prepare(lending, undefined, undefined, undefined, { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'mine' });
      expect(readRestrictedSessionBirthCarrier(prepared.authorization)?.startValues).toEqual({
        agent: agent('mine').definition, secretEnvironmentNames: ['AGENT_KEY'],
      });
      const started = await f.launch(prepared);
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      const [lent] = f.home.grants;
      const grant = lent?.operation === 'set' ? lent.grants[0] : undefined;
      const sessionKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: String(f.births[0]?.dataEncryptionKey), purpose: 'session' });
      if (!grant || !sessionKey) throw new Error('The Home got no grant the guest can open');
      expect(await openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'bob' }, grant, sessionId: started.session.sessionId, machineId,
        installationId: f.installation.installationId, installationXWingSeed: await readOrCreateInstallationXWingSeed(f.installation),
        sessionCipher: createSessionDataKeyCipher(sessionKey) })).toEqual({ kind: 'startEnvironment', values: { AGENT_KEY: 'fixture-mine-key' } });
      // Only the Session's own process gets the key. The Home sees sealed bytes only, and nothing here names another step's Agent.
      const { restrictedEnvironment, ...rest } = started.session;
      expect(restrictedEnvironment).toEqual({ AGENT_KEY: 'fixture-mine-key' });
      expect(JSON.stringify([f.home.grants, f.births, rest])).not.toMatch(/fixture-|guest\/other/u);

      const next = await f.prepare(lending, `workflow:${runId}:other-step`, undefined, undefined,
        { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'other' });
      const second = await f.launch(next);
      if (!second.ok) throw new Error(JSON.stringify(second.result));
      expect(readRestrictedSessionBirthCarrier(next.authorization)?.startValues?.agent).toEqual(agent('other').definition);
      expect(second.session.restrictedEnvironment).toEqual({ AGENT_KEY: 'fixture-other-key' });
    });
  });

  it('hands only the selected guest Preset to the scoped Session runner', async () => {
    await withGuestRun('guest', async f => {
      const profile = (id: string) => RestrictedStartLaunchProfileV1Schema.parse({
        id, name: id, environmentVariables: [{ name: 'WORK_MODE', value: id }], createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false,
      });
      const selected = profile('guest-preset');
      const credentials = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: {
        ...f.held.heldWorkflowRun!.birth, launchProfiles: [profile('other-step'), selected],
      } });
      const prepared = await f.prepare(credentials, undefined, undefined, undefined, undefined, undefined, selected.id);
      expect(readRestrictedSessionBirthCarrier(prepared.authorization)?.startValues?.launchProfile).toEqual(selected);
    });
  });

  it('starts each guest Preset step with only its selected secret environment', async () => {
    await withGuestRun('guest', async f => {
      const profiles: ReadonlyArray<{ id: string; values: Record<string, string> }> = [
        { id: 'guest-first', values: { FIRST_TOKEN: 'fixture-first-preset-value' } },
        { id: 'guest-second', values: { SECOND_TOKEN: 'fixture-second-preset-value' } },
      ];
      const { sealWorkflowStartEnvironmentsV1 } = await import('@happier-dev/protocol/workflows/workflowRunSignInsV1');
      const { readInstallationXWingPublicKey } = await import('@/daemon/identity/readInstallationXWingPublicKey');
      const { randomBytes } = await import('node:crypto');
      const sealed = await sealWorkflowStartEnvironmentsV1({
        environments: profiles.map(({ id, values }) => ({ selection: { profileId: id }, values })),
        scope: { homeId, accountId: 'bob', runId, installationId: f.installation.installationId },
        recipientXWingPublicKey: decodeBase64(await readInstallationXWingPublicKey(f.installation), 'base64url'),
        randomBytes,
      });
      const credentials = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: {
        ...f.held.heldWorkflowRun!.birth,
        launchProfiles: profiles.map(({ id }) => RestrictedStartLaunchProfileV1Schema.parse({
          id, name: id, environmentVariables: [{ name: 'WORK_MODE', value: id }],
          createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false,
        })),
        signIns: { defaultsByAgentTargetKey: {}, accounts: [],
          startEnvironments: sealed },
      } });
      for (const { id, values } of profiles) {
        const prepared = await f.prepare(credentials, `workflow:${runId}:${id}`, undefined, undefined, undefined, undefined, id);
        expect(readRestrictedSessionBirthCarrier(prepared.authorization)?.startValues).toMatchObject({
          launchProfile: { id, environmentVariables: [{ name: 'WORK_MODE', value: id }] },
          secretEnvironmentNames: Object.keys(values),
        });
        const started = await f.launch(prepared);
        if (!started.ok) throw new Error(JSON.stringify(started.result));
        expect(started.session.restrictedEnvironment).toEqual(values);
      }
      expect(JSON.stringify([f.home.grants, f.births]).includes('preset-value')).toBe(false);
    });
  });

  /** The guest's own Providers as their Run brings them: one they may use here, one without its key, one that isn't on for this computer. */
  const ids = ['work', 'other', 'elsewhere'].map(id => ProviderConnectionIdSchema.parse(id));
  const grant = { v: 1 as const, connectionSecurityFingerprint: 'connection', confirmedAt: 1 };
  const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: ids.map(id => ({ v: 1, id, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' }, role: 'named',
      displayName: `My ${id}`, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 })),
    // "All machines" means the guest's own, so it doesn't count on this computer.
    accountGrants: [{ ...grant, connectionId: 'elsewhere' }],
    machineGrants: ['work', 'other'].map(connectionId => ({ ...grant, connectionId, machineId, endpointSetFingerprint: 'endpoints' })),
    secretBindingsByConnectionId: Object.fromEntries(ids.map(id => [id, { account: { apiKey: formatSharedSavedSecretRefV1(`${id}-key`) } }])) });
  const providers = readRunProvidersV1(ids, { snapshot: { status: 'ready', revision: 1, catalog }, definitions: [], computer: { kind: 'machine', machineId } });
  const providerKeys = [{ ref: formatSharedSavedSecretRefV1('work-key'), content: { value: 'fixture-work-key' } },
    { ref: formatSharedSavedSecretRefV1('other-key'), content: { refusal: 'hosted_worker_use_not_allowed' as const, label: 'Other key' } }];
  const model = (providerConnectionId: string, target: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }) => SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: { source: 'account_provider_connection',
    agentTargetKey: buildBackendTargetKeyV2(target), providerConnectionId, modelId: 'model-a' } });

  it('starts a step on the guest\'s own Provider with that one key only, and stops by name at one it can\'t use here', async () => {
    await withGuestRun('guest', async f => {
      const lending = (signIns: RunSignIns) => bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const lent = lending({ defaultsByAgentTargetKey: {}, accounts: [], providers, providerKeys });
      const prepare = (credentials: StoredCredentials, id: string) => f.prepare(credentials, `workflow:${runId}:${id}`, undefined, undefined, undefined, undefined, undefined, model(id));

      const prepared = await prepare(lent, 'work');
      expect(readRestrictedSessionBirthCarrier(prepared.authorization)?.startValues).toMatchObject({ provider: { machineId, catalog: { connections: [{ id: 'work' }] } } });
      expect(JSON.stringify(readRestrictedSessionBirthCarrier(prepared.authorization)?.startValues)).not.toMatch(/fixture-|other|elsewhere/u);
      const started = await f.launch(prepared);
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      const [granted] = f.home.grants;
      const sealed = granted?.operation === 'set' ? granted.grants[0] : undefined;
      const sessionKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: String(f.births[0]?.dataEncryptionKey), purpose: 'session' });
      if (!sealed || !sessionKey) throw new Error('The Home got no grant the guest can open');
      expect(await openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'bob' }, grant: sealed, sessionId: started.session.sessionId, machineId,
        installationId: f.installation.installationId, installationXWingSeed: await readOrCreateInstallationXWingSeed(f.installation),
        sessionCipher: createSessionDataKeyCipher(sessionKey) })).toEqual({ kind: 'startEnvironment', values: { HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-work-key' } });
      // Only the Session's own process gets the key.
      const { restrictedEnvironment, ...rest } = started.session;
      expect(restrictedEnvironment).toEqual({ HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-work-key' });
      expect(JSON.stringify([f.home.grants, f.births, rest])).not.toContain('fixture-work-key');

      const posts = f.post.mock.calls.length;
      await expect(prepare(lent, 'other')).rejects.toMatchObject({ code: 'hosted_worker_use_not_allowed', message: 'Provider connection: Other key' });
      await expect(prepare(lent, 'elsewhere')).rejects.toMatchObject({ code: 'provider_not_enabled_on_machine', message: 'Provider connection: My elsewhere' });
      // An App that doesn't send connections yet: never the sign-in of the computer's owner in its place.
      await expect(prepare(lending({ defaultsByAgentTargetKey: {}, accounts: [] }), 'work')).rejects.toMatchObject({ code: 'placement_cannot_use_provider' });
      expect(f.post.mock.calls).toHaveLength(posts);
    });
  });

  it('gives the Session of a step with an own Agent and an own Provider the keys of both', async () => {
    await withGuestRun('guest', async f => {
      const agentTarget = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'mine' };
      const definition = AcpCatalogDefinitionV1Schema.parse({ id: 'mine', name: 'mine', title: 'mine', launch: { kind: 'command', command: '/guest/mine', args: [] },
        capabilities: { supportsLoadSession: false }, env: {}, createdAt: 1, updatedAt: 1 });
      const signIns: RunSignIns = { defaultsByAgentTargetKey: {}, accounts: [], providers, providerKeys, ownAgents: [{ definition, secretEnvironment: { MINE_KEY: 'fixture-mine-key' } }] };
      const lending = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const started = await f.launch(await f.prepare(lending, undefined, undefined, undefined, agentTarget, undefined, undefined, model('work', agentTarget)));
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      expect(started.session.restrictedEnvironment).toEqual({ MINE_KEY: 'fixture-mine-key', HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-work-key' });
    });
  });

  function servePersonalPools() {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const material = { type: 'legacy' as const, secret: secrets.guest, contentRoot: deriveAccountContentRootV2(secrets.guest) };
    const contentReads: string[] = [];
    let activeAccountId: string | null = 'original';
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname === '/v4/connect/qualified/group') {
        expect(config?.headers?.Authorization).toBe(`Bearer ${token('bob')}`);
        const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, searchParams.get('group'));
        return { status: 200, data: QualifiedConnectedAccountGroupResponseV4Schema.parse({ group: {
          v: 1, ref, incarnation: `${ref.groupId}-incarnation`, displayName: 'Development subscriptions', policy: { v: 2 },
          activeConnectedAccountId: activeAccountId, generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
          members: (activeAccountId === null ? [] : ['original', 'replacement']).map(accountId => ({ v: 1, connectedAccountId: accountId, state: { v: 1 },
            priority: 1, enabled: true, createdAt: 1, updatedAt: 1 })),
        } }) };
      }
      if (pathname === '/v4/connect/qualified/credential' && activeAccountId !== null) {
        expect(config?.headers?.Authorization).toBe(`Bearer ${token('bob')}`);
        contentReads.push(activeAccountId);
        return { status: 200, data: { ref: { service: anthropic, accountId: activeAccountId }, authenticationModeId: 'api-key',
          revisionSemantics: 'revisioned', credentialRevision: `csr_${'a'.repeat(22)}`, configurationRevision: null,
          metadata: { kind: 'token', scopes: [], displayName: activeAccountId },
          content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            payload: { v: 1, values: { apiKey: `fixture-${activeAccountId}` } } }),
        } };
      }
      return get(url, config);
    });
    return { contentReads, switchAccount: () => { activeAccountId = 'replacement'; }, removeAccounts: () => { activeAccountId = null; } };
  }

  const personalPoolLender = (credentials: StoredCredentials) => {
    const lender = { credentials: { ...credentials, encryption: { type: 'legacy' as const, secret: secrets.guest } },
      serverHttpBaseUrl: 'http://home.test', accountMode: 'e2ee' as const };
    return { ...lender, reads: createRequesterAgentReads({ ...lender, isCurrent: async () => true }) };
  };

  it.each(['account', 'provider'] as const)('starts an encrypted guest %s step using its existing personal pool grant', async kind => {
    await withGuestRun('guest', async f => {
      f.home.sealsRequesterSignIn = true;
      const pool = servePersonalPools();
      const choices = [pickPool('development')];
      const signIns = await refreshWorkflowPoolSignIns(personalPoolLender(f.guest), { choices, poolModelChoices: [] },
        { defaultsByAgentTargetKey: {}, accounts: [], ...(kind === 'provider' ? { providers, providerKeys } : {}) }, machineId, false);
      expect(pool.contentReads).toEqual(['original']);
      const lending = bindHeldWorkflowRun(f.guest, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const prepared = await f.prepare(lending, undefined, choices[0], undefined, undefined, undefined, undefined,
        kind === 'provider' ? model('work') : undefined);
      const started = await f.launch(prepared);
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      expect(f.home.grants).toMatchObject([{ sessionId: started.session.sessionId, grants: expect.arrayContaining([
        expect.objectContaining({ credential: { kind: 'connectedService', service: anthropic, accountId: 'original' } }),
      ]) }]);
      if (kind === 'provider') expect(started.session.restrictedEnvironment).toEqual({ HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-work-key' });
      expect(pool.contentReads).toEqual(['original']);
    });
  });

  it('stops a guest step for its Pool without an account, by the Pool\'s name', async () => {
    await withGuestRun('guest', async f => {
      const pool = servePersonalPools();
      pool.removeAccounts();
      const choices = [pickPool('development')];
      const signIns = await refreshWorkflowPoolSignIns(personalPoolLender(f.guest), { choices, poolModelChoices: [] },
        { defaultsByAgentTargetKey: {}, accounts: [] }, machineId, false);
      const lending = bindHeldWorkflowRun(f.guest, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      await expect(f.prepare(lending, undefined, choices[0])).rejects.toMatchObject({
        code: 'no_eligible_member', message: expect.stringContaining('“Development subscriptions”'),
      });
      expect(pool.contentReads).toEqual([]);
      expect(f.births).toHaveLength(0);
      expect(f.home.grants).toHaveLength(0);
    });
  });

  it('names the personal pool when its new account cannot be lent to an encrypted guest step', async () => {
    await withGuestRun('guest', async f => {
      f.home.sealsRequesterSignIn = true;
      const pool = servePersonalPools();
      const choices = [pickPool('development')];
      const signIns = await refreshWorkflowPoolSignIns(personalPoolLender(f.guest), { choices, poolModelChoices: [] },
        { defaultsByAgentTargetKey: {}, accounts: [] }, machineId, false);
      const lending = bindHeldWorkflowRun(f.guest, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      pool.switchAccount();
      await expect(f.prepare(lending, undefined, choices[0])).rejects.toMatchObject({
        code: 'encryption_material_unavailable', message: expect.stringContaining('Development subscriptions'),
      });
      expect(f.births).toHaveLength(0);
      expect(f.home.grants).toHaveLength(0);
    });
  });

  it('opens one qualified account only once for two pools and keeps a separately named grant', async () => {
    await withGuestRun('guest', async f => {
      const pool = servePersonalPools();
      const lender = personalPoolLender(f.guest);
      const empty = { defaultsByAgentTargetKey: {}, accounts: [] };
      const choices = [pickPool('development'), pickPool('backup')];
      const lent = await refreshWorkflowPoolSignIns(lender, { choices, poolModelChoices: [] }, empty, machineId, true);
      expect(lent.pools).toMatchObject([{ groupId: 'development', accountId: 'original' }, { groupId: 'backup', accountId: 'original' }]);
      expect(lent.accounts).toHaveLength(1);
      const initialReads = [...pool.contentReads];
      const [old] = lent.accounts;
      if (!old || 'refusal' in old.content) throw new Error('Expected the account grant');
      const separatelyNamed = { ...old, content: { ...old.content, payload: { v: 1 as const, values: { apiKey: 'fixture-explicit' } } } };
      const refreshed = await refreshWorkflowPoolSignIns(lender, { choices: [...choices, pick('original')], poolModelChoices: [] },
        { ...lent, accounts: [separatelyNamed] }, machineId, true);
      expect({ initialReads, totalReads: pool.contentReads, accounts: refreshed.accounts }).toEqual({
        initialReads: ['original'], totalReads: ['original'], accounts: [separatelyNamed],
      });
      pool.switchAccount();
      const changed = await refreshWorkflowPoolSignIns(lender, { choices, poolModelChoices: [] }, lent, machineId, true);
      expect(changed.accounts).toMatchObject([{ account: { service: anthropic, accountId: 'replacement' } }]);
      expect(pool.contentReads).toEqual(['original', 'replacement']);
    });
  });

  it('gives a step with a Pool the account that Pool used when the Run started', async () => {
    await withGuestRun('guest', async f => {
      const signIns: RunSignIns = { defaultsByAgentTargetKey: {}, pools: [{ service: anthropic, groupId: 'pool', accountId: 'spare' }],
        accounts: ['work', 'spare'].map(accountId => ({ account: { service: anthropic, accountId }, content: { kind: 'connectedService' as const,
          authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1 as const, values: { apiKey: `fixture-${accountId}` } } } })) };
      const lending = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const prepared = await f.prepare(lending, undefined, pickPool('pool'));
      expect(prepared.admission.input.connectedServices).toEqual(pick('spare'));
      const started = await f.launch(prepared);
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      expect(f.home.grants).toMatchObject([{ sessionId: started.session.sessionId, grants: [{ credential: { kind: 'connectedService', service: anthropic, accountId: 'spare' } }] }]);
    });
  });

  it('starts nothing without the guest Run it holds', async () => {
    await withGuestRun('guest', async f => {
      await expect(f.prepare(f.guest)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      const foreign = bindHeldWorkflowRun({ ...f.guest }, { runId: '22222222-2222-4222-8222-222222222222', birth: f.held.heldWorkflowRun!.birth });
      await expect(f.prepare(foreign)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      expect(f.post).not.toHaveBeenCalled();
      expect(decodeBase64(f.held.heldWorkflowRun!.birth.runDataKey)).toEqual(f.runDataKey);
    });
  });
});
