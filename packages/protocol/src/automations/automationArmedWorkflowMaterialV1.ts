import type { WorkflowJobPresetWorkSettingsV1 } from '../sessions/workStartPreferencesV1.js';
import { openAccountScopedJsonFrameV2, sealAccountScopedJsonFrameV2 } from '../crypto/accountScopedCipher.js';
import { KeptWorkflowSavedSettingsV1Schema, KeptWorkflowWorkSettingsV1Schema,
  type KeptWorkflowSavedSettingsV1, type KeptWorkflowWorkSettingsV1 } from '../workflows/armedWorkflowCopyV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationTriggerIdSchema } from './automationTriggerIdentity.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountConfigurationRevisionV4Schema } from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';
import { computeAccountPqBindingDigestV1 } from '../auth/accountRecoveryRotation.js';
import { sealBrokerRentalOperandV1 } from '../broker/brokerRentalStartV1.js';
import type { BrokerRentalStartV1 } from '../broker/brokerRentalStartV1.js';
import type { ActionId } from '../actions/actionIds.js';
import type { SessionApprovalProfilePolicyV1 } from '../actions/approvalProfileActionRowV1.js';
import type { AccountSettings } from '../account/settings/accountSettings.js';
import { HostedWorkerSecretPinV1Schema } from '../account/settings/savedSecretResourceContentV1.js';
import { BrokerRunCredentialGrantV1Schema, type BrokerRunCredentialGrantV1, type BrokerRunCredentialRefreshV1 } from '../broker/brokerMachineCredentialV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deriveArmedActionKeyV1, deriveArmedWorkflowRunKeySeedV1, deriveArmedWorkflowRunKeyV1, deriveKey, deriveMachineInstallationMlDsa65Seed } from '../crypto/keyDerivation.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import type { RequesterAccountKeyProofV1 } from '../crypto/accountKeyProofCreationV1.js';
import type { AccountPqCurrentBindingProof } from '../crypto/accountPqCurrentBinding.js';
import { ED25519_SECRET_KEY_BYTES } from '../crypto/ed25519.js';
import { deriveAccountMlDsa65PublicKey } from '../crypto/accountMlDsa65.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { AutomationArmingResourceV1Schema, RestrictedArmingDelegationV1Schema,
  openMachineSecretGrantBoxV1, readTeamControllerArmingDelegationV1, readTeamControllerArmingSigningSeedV1,
  sealMachineSecretGrantBoxV1, signHostedRestrictedRunGrantOriginV2, verifyRestrictedArmingDelegationV1,
  TeamControllerArmingKeyAttestationV1Schema, TeamControllerArmingScopeV1Schema,
  type RestrictedArmingDelegationV1, type RestrictedArmingDelegationScopeV1,
  type TeamControllerArmingScopeV1 } from '../deployments/machineSecretGrantV1.js';
import { parseAccountApiTokenBearerV1, parseAccountApiTokenCredentialV1 } from '../auth/accountApiTokenCredentialV1.js';
import { MachineSessionSecretGrantContentV1Schema } from '../deployments/machineSessionSecretGrantContentV1.js';
import { projectNativeJsonValueForTransport, StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { MachineInstallationBindingV1Schema, readMachineInstallationDelegationContextV1, verifyMachineInstallationBindingV1,
  type MachineInstallationBindingPayloadV1 } from '../machines/identity/machineInstallationBindingV1.js';
import { ManagedMachinePresetContentV1Schema } from '../machines/managed/managedMachinePresetContentSchemaV1.js';
import { ManagedMachinePresetRevisionV1Schema, ManagedMachinePrivateCreationSetupV1Schema, type ManagedMachinePresetV1 } from '../machines/managed/managedMachinePresetV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { createPrivateProvisionBrokerArmSigningInputV1, digestPrivateProvisionBrokerSetupV1,
  PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1, sealPrivateProvisionBrokerArmV1,
  type PrivateProvisionBrokerArmV1, type PrivateProvisionBrokerPublicKeyV1 } from '../machines/managed/privateProvisionBrokerV1.js';
import { projectVerifiedOtherResourceRecipientV1, requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey,
  type VerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { ArmedWorkflowCopyV1Schema, listWorkflowActionIdsV1, type ArmedWorkflowVersionsV1 } from '../workflows/armedWorkflowCopyV1.js';
import { RequesterRolesV1Schema, type RequesterRolesV1 } from '../prompts/roles/requesterRolesV1.js';
import type { WorkflowSeriesCondition } from '../workflows/workflowReferenceV1.js';
import { WorkflowRunOwnerWriteRecipientV1Schema, WorkflowRunRecipientKeyEnvelopesV1Schema } from '../workflows/workflowRunKeyV1.js';
import { listArmedRunSignInAccountsV1, type HandedOverRunSignInsV1 } from './automationRunSignInsV1.js';
import type { RestrictedStartLaunchProfileV1 } from '../sessions/creation/restrictedSessionStartValuesV1.js';
import { SESSION_PROJECT_FILES_OPEN_CHILDREN_V1, readSessionProjectFilesCopySourceOperandV1,
  type SessionProjectFilesCopySourceOperandV1 } from '../sessions/creation/sessionProjectFilesOpenV1.js';
import { createSharedPoolRunSignInRefusalV1, WorkflowRunSignInsV1Schema, type WorkflowRunSignInsV1 } from '../workflows/workflowRunSignInsV1.js';
import { commitArmedActionOperandV1, commitArmedActionsV1, isArmedActionOperandCommittedV1 } from './armedActionCommitmentV1.js';
import { AutomationAccountCurrentnessWitnessV1Schema, sameAutomationAccountContentIdentityV1 } from './automationAccountCurrentnessV1.js';
import { AutomationArmingGrantV1Schema, AutomationKeptStartGrantRequestV1Schema, automationArmingGrantXWingContextV1, automationRunGrantXWingContextV1,
  type AutomationBrokerRentalArmV1, type AccountArmedWorkflowGrantV1, type AutomationArmingGrantV1, type AutomationKeptStartGrantRequestV1, type AutomationKeptStartMaterialV1, type HostedRestrictedRunDeliveryV2, type MachineAutomationRunSecretGrantV1 } from './automationApiV3.js';
import { openAutomationRunTriggerEvidenceForInstallationV1, sealAutomationKeptConversationRecipientV1,
  type AutomationTriggerInstallationOccurrenceV1 } from './automationEventTriggerEvidence.js';
import { AutomationStoredWorkflowDefinitionV2ReadSchema, type AutomationStoredWorkflowDefinitionV2 } from './automationWorkflowRecipeSchemaV2.js';
import {
  AutomationKeptStartEncryptedPartAV1Schema, AutomationKeptStartPlainPartAV1Schema, AutomationKeptStartPartBV1Schema,
  armedWorkflowDataKeySchema as dataKeySchema, armedWorkflowRunKeyCensusSchema as runKeyCensusProjectionSchema,
  armedWorkflowScopeSchema as armMaterialScopeSchema, KeptWorkflowSessionV1Schema, keptWorkflowMaterialFields,
  matchesArmedWorkflowRunKeyCensus, WorkflowMaterializationLaunchFactsSchema,
  type ArmedWorkflowProjectFilesCopySourceRecipientV1, type WorkflowMaterializationLaunchFacts,
} from './automationArmedWorkflowMaterialSchemaV1.js';

export { ArmedWorkflowProjectFilesCopySourceRecipientV1Schema, WorkflowMaterializationLaunchFactsSchema,
  type ArmedWorkflowProjectFilesCopySourceRecipientV1, type WorkflowMaterializationLaunchFacts } from './automationArmedWorkflowMaterialSchemaV1.js';

type LaunchSettings = Pick<AccountSettings,
  'sessionAgentSpawnPolicyV1' | 'workDepthLimit' | 'sessionAgentStartAllowListsV1'
> & Partial<Pick<AccountSettings, 'memoryUseInNewBots'>>;
type ArmedStartSettings = LaunchSettings & Pick<AccountSettings, 'actionsSettingsV1'>
  & Partial<Pick<AccountSettings, 'codingPromptBehaviorV1'>>;

export function projectWorkflowMaterializationLaunchFacts(settings: LaunchSettings): WorkflowMaterializationLaunchFacts {
  return { policy: settings.sessionAgentSpawnPolicyV1, workDepthLimit: settings.workDepthLimit,
    allowLists: settings.sessionAgentStartAllowListsV1,
    ...(settings.memoryUseInNewBots === false ? { memoryUseInNewBots: false } : {}) };
}

/** Every built-in Action the Workflow of a sealed start has as a step, also inside another Workflow. */
export function listArmedWorkflowActionIdsV1({ definition, workflowCopy }: Pick<ArmedWorkflowRunMaterialV1, 'definition' | 'workflowCopy'>): ActionId[] {
  return listWorkflowActionIdsV1([definition.inlineDefinition, workflowCopy?.target?.definition,
    ...Object.values(workflowCopy?.children ?? {}).map(child => child.definition)].filter(steps => steps !== undefined));
}

/** The person's own limits for this start, and their Off and Ask choices. */
export function projectArmedWorkflowLaunchFactsV1(settings: ArmedStartSettings): WorkflowMaterializationLaunchFacts {
  return { ...projectWorkflowMaterializationLaunchFacts(settings), actionChoices: settings.actionsSettingsV1 };
}

function projectSavedWorkflowLaunchFacts(settings: ArmedStartSettings): WorkflowMaterializationLaunchFacts {
  return { ...projectArmedWorkflowLaunchFactsV1(settings),
    ...(settings.codingPromptBehaviorV1 ? { codingPromptBehaviorV1: settings.codingPromptBehaviorV1 } : {}) };
}

export const HostedWakeCredentialV1Schema = lazyZodSchema(() => z.strictObject({
  ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
  credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
  token: z.string().check(z.refine(value => value.trim().length > 0 && isAutomationArmingSecretAllowedV1(value))),
  sourceSecret: z.optional(HostedWorkerSecretPinV1Schema),
  configuration: z.optional(z.strictObject({
    revision: QualifiedConnectedAccountConfigurationRevisionV4Schema,
    values: z.record(z.string(), StrictJsonValueSchema),
  })),
}));
export type HostedWakeCredentialV1 = z.infer<typeof HostedWakeCredentialV1Schema>;

/** Private material sealed for the arm executor. The Run key is generated at start. */
export const ArmedWorkflowRunMaterialV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  scope: armMaterialScopeSchema,
  definition: AutomationStoredWorkflowDefinitionV2ReadSchema,
  /** The Workflow this start runs, for a computer that can't open the person's Library. */
  workflowCopy: z.optional(ArmedWorkflowCopyV1Schema),
  roles: z.optional(RequesterRolesV1Schema),
  launchFacts: WorkflowMaterializationLaunchFactsSchema,
  runKeyCensus: runKeyCensusProjectionSchema,
  runKeySeed: dataKeySchema,
  scopedPreset: z.optional(z.extend(ManagedMachinePresetRevisionV1Schema, {
    content: ManagedMachinePresetContentV1Schema,
    copyDataKey: z.optional(dataKeySchema),
  })),
  hostedWakeCredential: z.optional(HostedWakeCredentialV1Schema),
  /**
   * Which account a step signs in with when it names none, the account of each Pool and the Provider connections the
   * steps name. Accounts and keys by name only: they are read when the Run is due.
   */
  signIns: z.optional(z.omit(WorkflowRunSignInsV1Schema, { accounts: true, providerKeys: true, startContent: true, sessionStartRules: true, teamModels: true })),
}).check(z.refine(({ scope, runKeyCensus, scopedPreset, hostedWakeCredential }) => {
  return matchesArmedWorkflowRunKeyCensus(scope.accountId, runKeyCensus)
    && (!scopedPreset || (scopedPreset.homeId === scope.homeId && scopedPreset.id === scope.presetId
      && scopedPreset.archivedAt === undefined))
    && (!hostedWakeCredential || (!!scopedPreset?.content.hostedProviderSecretRef
      && scopedPreset.content.launch?.provider.pluginId === hostedWakeCredential.ref.service.pluginId));
})));

export type ArmedWorkflowRunMaterialV1 = z.infer<typeof ArmedWorkflowRunMaterialV1Schema>;
export type ArmedWorkflowRunMaterialScopeV1 = ArmedWorkflowRunMaterialV1['scope'];

export type KeptWorkflowSessionV1 = z.infer<typeof KeptWorkflowSessionV1Schema>;

/**
 * The same start, kept on somebody else's computer the person has Full access to, for one schedule. That computer
 * can't open the person's Library, so the Workflow goes along, and so do the AI accounts its steps sign in with.
 * Its steps use only the Session Presets the person's device resolved at Save.
 */
export const RetainedArmedWorkflowV1Schema = lazyZodSchema(() => z.strictObject({
  ...keptWorkflowMaterialFields(),
  runKeyCensus: runKeyCensusProjectionSchema,
  runKeySeed: dataKeySchema,
  savedWorkSettings: z.optional(KeptWorkflowSavedSettingsV1Schema),
  signIns: z.optional(z.omit(WorkflowRunSignInsV1Schema, { teamModels: true })),
  session: z.optional(KeptWorkflowSessionV1Schema),
}).check(z.refine(({ scope, runKeyCensus }) => matchesArmedWorkflowRunKeyCensus(scope.accountId, runKeyCensus))));
export type RetainedArmedWorkflowV1 = z.infer<typeof RetainedArmedWorkflowV1Schema>;

/** Whose schedule the copy belongs to, and the one computer that may open it. */
export type RetainedArmedWorkflowHolderV1 = Readonly<{
  homeId: string; accountId: string; automationId: string; triggerId: string; machineId: string; installationId: string;
}>;

function retainedArmedWorkflowContext(holder: RetainedArmedWorkflowHolderV1): Uint8Array {
  return new TextEncoder().encode(`happier:retained-armed-workflow:v1\0${JSON.stringify([holder.homeId, holder.accountId,
    holder.automationId, holder.triggerId, holder.machineId, holder.installationId])}`);
}

export type AutomationKeptStartHolderV1 = Omit<RetainedArmedWorkflowHolderV1, 'triggerId'>;

function belongsToRetainedHolder({ scope }: Pick<RetainedArmedWorkflowV1, 'scope'>, holder: AutomationKeptStartHolderV1): boolean {
  return scope.homeId === holder.homeId && scope.accountId === holder.accountId && scope.automationId === holder.automationId;
}

async function sealRetainedWorkflowPart(material: unknown, context: Uint8Array, recipientXWingPublicKey: Uint8Array,
  randomBytes: (length: number) => Uint8Array): Promise<string> {
  const plaintext = new TextEncoder().encode(JSON.stringify(material));
  try {
    return await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey, context, randomBytes });
  } finally {
    plaintext.fill(0);
  }
}

async function openRetainedWorkflowPart(sealedContent: string, context: Uint8Array, recipientXWingSeed: Uint8Array): Promise<unknown> {
  const plaintext = await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed, context });
  if (!plaintext) return null;
  try {
    return readJsonPlaintext(plaintext);
  } finally {
    plaintext.fill(0);
  }
}

export async function sealRetainedArmedWorkflowV1(input: Readonly<{
  material: z.input<typeof RetainedArmedWorkflowV1Schema>;
  holder: RetainedArmedWorkflowHolderV1;
  installationXWingPublicKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
  const material = RetainedArmedWorkflowV1Schema.parse(input.material);
  if (!belongsToRetainedHolder(material, input.holder)) throw new Error('retained_armed_workflow_scope_mismatch');
  return sealRetainedWorkflowPart(material, retainedArmedWorkflowContext(input.holder), input.installationXWingPublicKey, input.randomBytes);
}

/** What a schedule starts, as the person's device read it for the computer that will start it. */
export type KeptWorkflowStartV1 = Readonly<{
  automationId: string; triggerId: string; templateVersion: number;
  content: z.infer<typeof RetainedArmedWorkflowV1Schema>['definition'];
  savedWorkSettings?: KeptWorkflowSavedSettingsV1;
  workflowCopy: z.input<typeof RetainedArmedWorkflowV1Schema>['workflowCopy'];
  roles?: RequesterRolesV1;
  /** The accounts its steps sign in with and the own Agents they use, as they are now. */
  signIns?: WorkflowRunSignInsV1;
  launchProfiles?: readonly RestrictedStartLaunchProfileV1[];
  jobPresetWorkSettings?: WorkflowJobPresetWorkSettingsV1;
  approvalProfiles?: readonly SessionApprovalProfilePolicyV1[];
  /** Set when the schedule belongs to this Session. */
  session?: KeptWorkflowSessionV1;
  /** Other Sessions of the person on that computer that its steps name. */
  namedSessions?: readonly KeptWorkflowSessionV1[];
}>;

/** Reads, as the person, the accounts and own Agents a start's steps use, and which version of each that is. */
export type ReadKeptWorkflowSignInsV1 = (start: Readonly<{ definition: KeptWorkflowStartV1['content'] } & Pick<KeptWorkflowStartV1, 'triggerId' | 'workflowCopy' | 'roles'>>,
  renewal: boolean, keepStartContent: boolean) => Promise<Readonly<{ signIns?: WorkflowRunSignInsV1; accounts: NonNullable<ArmedWorkflowVersionsV1['accounts']>;
    ownAgents?: ArmedWorkflowVersionsV1['ownAgents']; launchPresets?: ArmedWorkflowVersionsV1['launchPresets'];
    launchProfiles?: KeptWorkflowStartV1['launchProfiles']; jobPresetWorkSettings?: WorkflowJobPresetWorkSettingsV1;
    approvalProfiles?: KeptWorkflowStartV1['approvalProfiles'];
    approvalProfileVersions?: ArmedWorkflowVersionsV1['approvalProfiles'] }>>;

/** Adds what only the person's own sign-in can read, and seals it for that one computer. */
export async function sealKeptWorkflowStartV1(input: Readonly<{
  start: KeptWorkflowStartV1;
  contentRoot: Uint8Array;
  computer: Pick<RetainedArmedWorkflowHolderV1, 'homeId' | 'accountId' | 'machineId' | 'installationId'>
    & Readonly<{ installationXWingPublicKey: string }>;
  settings: ArmedStartSettings;
  runKeyCensus: ProjectArmedWorkflowRunMaterialV1Input['runKeyCensus'];
  armingGrantId: string;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
  const { start: { automationId, triggerId, templateVersion, content, workflowCopy, roles, signIns, launchProfiles, jobPresetWorkSettings, approvalProfiles, session, namedSessions, savedWorkSettings }, runKeyCensus } = input;
  const { installationXWingPublicKey, ...computer } = input.computer;
  const holder = { ...computer, automationId, triggerId };
  const seed = deriveArmedWorkflowRunKeySeedV1(input.contentRoot, holder);
  const runKeySeed = encodeBase64(seed);
  seed.fill(0);
  return await sealRetainedArmedWorkflowV1({ holder,
    installationXWingPublicKey: decodeBase64(installationXWingPublicKey, 'base64url'), randomBytes: input.randomBytes,
    material: { v: 1, scope: { homeId: computer.homeId, accountId: computer.accountId, automationId, templateVersion,
      armingGrantId: input.armingGrantId }, definition: content, workflowCopy, ...(session ? { session } : {}), ...(namedSessions ? { namedSessions: [...namedSessions] } : {}),
    ...(roles ? { roles } : {}), ...(signIns ? { signIns } : {}), ...(launchProfiles ? { launchProfiles: [...launchProfiles] } : {}),
    ...(jobPresetWorkSettings ? { jobPresetWorkSettings } : {}),
    ...(approvalProfiles ? { approvalProfiles: [...approvalProfiles] } : {}), runKeySeed,
    ...(savedWorkSettings ? { savedWorkSettings } : {}),
    launchFacts: projectSavedWorkflowLaunchFacts(input.settings),
    runKeyCensus: { ownerAccountId: runKeyCensus.ownerAccountId, ownerAccountCurrentness: runKeyCensus.ownerAccountCurrentness,
      ownerWriteRecipient: runKeyCensus.ownerWriteRecipient } } });
}

export async function openRetainedArmedWorkflowV1(input: Readonly<{
  sealedStart: string;
  holder: RetainedArmedWorkflowHolderV1;
  installationXWingSeed: Uint8Array;
}>): Promise<RetainedArmedWorkflowV1 | null> {
  const value = await openRetainedWorkflowPart(input.sealedStart, retainedArmedWorkflowContext(input.holder), input.installationXWingSeed);
  const material = RetainedArmedWorkflowV1Schema.safeParse(value);
  return material.success && belongsToRetainedHolder(material.data, input.holder) ? material.data : null;
}

/** An automatic renewal updates sign-ins while retaining the last explicit save's selected content. */
export function retainSavedWorkflowStartContentV1(signIns: NonNullable<RetainedArmedWorkflowV1['signIns']>,
  saved: RetainedArmedWorkflowV1['signIns']): NonNullable<RetainedArmedWorkflowV1['signIns']> {
  const { startContent: _keep, startContentOmissions, ...renewed } = signIns;
  const content = saved?.startContent?.kind === 'workflow' ? saved.startContent : undefined;
  const omissions = content ? saved?.startContentOmissions : saved?.startContentOmissions ?? startContentOmissions;
  return { ...renewed, ...(content ? { startContent: content } : {}),
    ...(omissions ? { startContentOmissions: omissions } : {}) };
}

export type AutomationKeptStartPlainMaterialV1 = Omit<z.infer<typeof AutomationKeptStartPlainPartAV1Schema>, 'signIns'> &
  Readonly<{ signIns?: WorkflowRunSignInsV1 }>;

export type PrepareAutomationKeptStartV1Input = Readonly<{
  start: Omit<KeptWorkflowStartV1, 'triggerId' | 'session'>;
  settings: ArmedStartSettings;
  armingGrantId: string;
  keepStartContent: boolean;
  machineRole?: import('../machines/machineAccessV1.js').MachineAccessRoleV1;
}> & (
  | Readonly<{ mode: 'plain'; computer: Omit<AutomationKeptStartHolderV1, 'automationId'> }>
  | Readonly<{
      mode: 'e2ee';
      computer: Omit<AutomationKeptStartHolderV1, 'automationId'> & Readonly<{ installationXWingPublicKey: string }>;
      contentRoot: Uint8Array;
      runKeyCensus: ProjectArmedWorkflowRunMaterialV1Input['runKeyCensus'];
      randomBytes: (length: number) => Uint8Array;
    }>
);

function automationKeptStartPartContext(holder: AutomationKeptStartHolderV1, part: 'a' | 'b'): Uint8Array {
  return new TextEncoder().encode(`happier:automation-kept-start-part-${part}:v1\0${JSON.stringify([
    holder.homeId, holder.accountId, holder.automationId, holder.machineId, holder.installationId,
  ])}`);
}

const KEPT_WORK_SETTINGS_KIND = 'automation_template_payload';

function deriveKeptWorkSettingsKey(seed: Uint8Array, scope: AutomationKeptStartPlainMaterialV1['scope'], sharedProjectId?: string) {
  return deriveKey(seed, 'Happier Automation Kept Work Settings v1', [
    scope.armingGrantId, String(scope.templateVersion), sharedProjectId ?? '',
  ]);
}

async function prepareAutomationKeptStartMaterialV1(input: PrepareAutomationKeptStartV1Input): Promise<AutomationKeptStartGrantRequestV1['keptMaterial']> {
  const { start, computer, settings, armingGrantId } = input;
  const { automationId, templateVersion, content: definition, workflowCopy, roles, launchProfiles, jobPresetWorkSettings, approvalProfiles, namedSessions } = start;
  const { homeId, accountId } = computer;
  const { startContent, startContentOmissions, ...signIns } = start.signIns ?? { accounts: [], defaultsByAgentTargetKey: {} };
  const partA = AutomationKeptStartPlainPartAV1Schema.parse({
    v: 1,
    scope: { homeId, accountId, automationId, templateVersion, armingGrantId },
    definition, workflowCopy,
    launchFacts: projectSavedWorkflowLaunchFacts(settings),
    ...(start.signIns ? { signIns } : {}),
    ...(roles ? { roles } : {}),
    ...(launchProfiles ? { launchProfiles: [...launchProfiles] } : {}),
    ...(jobPresetWorkSettings ? { jobPresetWorkSettings } : {}),
    ...(approvalProfiles ? { approvalProfiles: [...approvalProfiles] } : {}),
    ...(namedSessions ? { namedSessions: [...namedSessions] } : {}),
  });
  const partB = input.keepStartContent ? 'keep_saved' :
    (startContent || startContentOmissions ? AutomationKeptStartPartBV1Schema.parse({
      ...(startContent ? { startContent } : {}), ...(startContentOmissions ? { startContentOmissions } : {}),
    }) : null);
  const { privateSettings: workSettings, sharedProjectId } = start.savedWorkSettings ?? {};
  if (input.mode === 'plain') return { mode: 'plain', partA, partB,
    ...(workSettings ? { workSettings: { choices: workSettings,
      ...(sharedProjectId ? { sharedProjectId } : {}) } } : {}) };

  const holder = { ...computer, automationId };
  const seed = deriveArmedWorkflowRunKeySeedV1(input.contentRoot, holder);
  const runKeySeed = encodeBase64(seed);
  const settingsKey = workSettings ? deriveKeptWorkSettingsKey(seed, partA.scope, sharedProjectId) : undefined;
  seed.fill(0);
  let workSettingsBox: string | undefined;
  if (workSettings && settingsKey) {
    try {
      workSettingsBox = sealAccountScopedJsonFrameV2({ kind: KEPT_WORK_SETTINGS_KIND, key: settingsKey,
        serialized: JSON.stringify(KeptWorkflowWorkSettingsV1Schema.parse(workSettings)), randomBytes: input.randomBytes });
    } finally { settingsKey.fill(0); }
  }
  const { ownerAccountId, ownerAccountCurrentness, ownerWriteRecipient } = input.runKeyCensus;
  const encryptedPartA = AutomationKeptStartEncryptedPartAV1Schema.parse({
    ...partA, runKeySeed, runKeyCensus: { ownerAccountId, ownerAccountCurrentness, ownerWriteRecipient },
  });
  const key = decodeBase64(input.computer.installationXWingPublicKey, 'base64url');
  return {
    mode: 'e2ee',
    ...(workSettingsBox ? { workSettings: workSettingsBox } : {}),
    partA: await sealRetainedWorkflowPart(encryptedPartA, automationKeptStartPartContext(holder, 'a'), key, input.randomBytes),
    partB: partB === 'keep_saved' || partB === null ? partB :
      await sealRetainedWorkflowPart(partB, automationKeptStartPartContext(holder, 'b'), key, input.randomBytes),
  };
}

export async function prepareAutomationKeptStartGrantV1(input: PrepareAutomationKeptStartV1Input): Promise<AutomationKeptStartGrantRequestV1> {
  const { start, computer, armingGrantId } = input;
  const sharedProjectId = start.savedWorkSettings?.sharedProjectId;
  const root = start.workflowCopy.target?.definition ?? start.content.inlineDefinition;
  const { listRestrictedWorkflowStepActionIdsV1, readRestrictedWorkflowActionRefusalV1 } = await import('../workflows/workflowRunLaunchProfilesV1.js');
  const choices = root ? { root, inputs: start.content.inputs, read: (ref: string) => start.workflowCopy.children[ref]?.definition } : undefined;
  const refusal = choices && readRestrictedWorkflowActionRefusalV1({ choices, machineId: computer.machineId, machineRole: input.machineRole });
  if (refusal) {
    const { createActionExecuteFailureError } = await import('../actions/actionExecutionResult.js');
    throw createActionExecuteFailureError(refusal);
  }
  // An installed Restricted Machine cannot read the requester's Pool at an unattended first start.
  const sharedPool = start.signIns?.pools?.find(pool => 'poolName' in pool);
  if (sharedPool) throw createSharedPoolRunSignInRefusalV1(sharedPool.poolName);
  const stepActionIds = choices ? listRestrictedWorkflowStepActionIdsV1(choices) : [];
  return AutomationKeptStartGrantRequestV1Schema.parse({
    v: 1, issuerMode: 'kept_start', homeId: computer.homeId, automationId: start.automationId, templateVersion: start.templateVersion,
    armingGrantId, resources: [], machineId: computer.machineId, installationId: computer.installationId, stepActionIds,
    keptMaterial: await prepareAutomationKeptStartMaterialV1(input),
    ...(sharedProjectId ? { sharedProjectId } : {}),
    ...(input.mode === 'e2ee' ? {
      conversationRecipient: sealAutomationKeptConversationRecipientV1({
        placement: {
          homeId: input.computer.homeId, accountId: input.computer.accountId, automationId: start.automationId, armingGrantId,
          machineId: input.computer.machineId, installationId: input.computer.installationId,
          installationXWingPublicKey: input.computer.installationXWingPublicKey,
        },
        contentRoot: input.contentRoot, randomBytes: input.randomBytes,
      }),
    } : {}),
  });
}

function joinKeptWorkflowParts<T extends z.infer<typeof AutomationKeptStartPlainPartAV1Schema>>(
  partA: T, partB: z.infer<typeof AutomationKeptStartPartBV1Schema> | null,
): Omit<T, 'signIns'> & Readonly<{ signIns?: WorkflowRunSignInsV1 }> {
  const { signIns, ...material } = partA;
  const renewed = signIns ?? (partB ? { defaultsByAgentTargetKey: {}, accounts: [] } : undefined);
  return {
    ...material,
    ...(renewed ? { signIns: retainSavedWorkflowStartContentV1(renewed, partB ? { ...renewed, ...partB } : undefined) } : {}),
  };
}

export async function openAutomationKeptStartMaterialV1(input: Readonly<{
  keptMaterial: AutomationKeptStartMaterialV1;
  holder: AutomationKeptStartHolderV1;
  installationXWingSeed?: Uint8Array;
  sharedProjectId?: string;
}>): Promise<(({ mode: 'plain'; material: AutomationKeptStartPlainMaterialV1 } | { mode: 'e2ee'; material: RetainedArmedWorkflowV1 })
  & Readonly<{ savedWorkSettings?: KeptWorkflowWorkSettingsV1 | null }>) | null> {
  const { keptMaterial, holder, installationXWingSeed } = input;
  if (keptMaterial.mode === 'plain') {
    if (!belongsToRetainedHolder(keptMaterial.partA, holder)
      || keptMaterial.workSettings?.sharedProjectId !== input.sharedProjectId) return null;
    return { mode: 'plain', material: joinKeptWorkflowParts(keptMaterial.partA, keptMaterial.partB),
      savedWorkSettings: keptMaterial.workSettings?.choices };
  }
  if (!installationXWingSeed) return null;

  const partA = AutomationKeptStartEncryptedPartAV1Schema.safeParse(
    await openRetainedWorkflowPart(keptMaterial.partA, automationKeptStartPartContext(holder, 'a'), installationXWingSeed));
  if (!partA.success || !belongsToRetainedHolder(partA.data, holder)) return null;
  const { workSettings } = keptMaterial;
  if (input.sharedProjectId && !workSettings) return null;
  let savedWorkSettings: KeptWorkflowWorkSettingsV1 | null | undefined;
  if (workSettings) {
    const seed = decodeBase64(partA.data.runKeySeed);
    const key = deriveKeptWorkSettingsKey(seed, partA.data.scope, input.sharedProjectId);
    seed.fill(0);
    try {
      const opened = openAccountScopedJsonFrameV2(KEPT_WORK_SETTINGS_KIND, workSettings, () => key);
      const parsed = KeptWorkflowWorkSettingsV1Schema.safeParse(opened?.value);
      // A shared Project must be authenticated by the saved settings box.
      if (!parsed.success && input.sharedProjectId) return null;
      savedWorkSettings = parsed.success ? parsed.data : null;
    } finally { key.fill(0); }
  }
  if (keptMaterial.partB === null) return { mode: 'e2ee', material: joinKeptWorkflowParts(partA.data, null), savedWorkSettings };

  const partB = AutomationKeptStartPartBV1Schema.safeParse(
    await openRetainedWorkflowPart(keptMaterial.partB, automationKeptStartPartContext(holder, 'b'), installationXWingSeed));
  return partB.success ? { mode: 'e2ee', material: joinKeptWorkflowParts(partA.data, partB.data), savedWorkSettings } : null;
}

export type ProjectArmedWorkflowRunMaterialV1Input = Readonly<{
  accountId: string;
  armingGrantId: string;
  contentRoot: Uint8Array;
  definition: Readonly<{
    automationId: string;
    templateVersion: number;
    presetTarget: Readonly<{ homeId: string; presetId: string }>;
    content: ArmedWorkflowRunMaterialV1['definition'];
  }>;
  workflowCopy?: ArmedWorkflowRunMaterialV1['workflowCopy'];
  roles?: RequesterRolesV1;
  /**
   * The Home's preset row. A Home from before the Setup counter omits `setupRevision`; a device arm doesn't
   * need it, but a scoped copy must match an exact pin, so such a row never projects one.
   */
  preset: Pick<ManagedMachinePresetV1, 'id' | 'homeId' | 'revision' | 'setupRevision' | 'archivedAt'>;
  settings: ArmedStartSettings;
  runKeyCensus: ArmedWorkflowRunMaterialV1['runKeyCensus'];
  scopedPreset?: ArmedWorkflowRunMaterialV1['scopedPreset'];
  hostedWakeCredential?: ArmedWorkflowRunMaterialV1['hostedWakeCredential'];
  signIns?: ArmedWorkflowRunMaterialV1['signIns'];
  /** Resolved from `readOwnMachineRecipientV1` while the person saves a plain copy-once source. */
  projectFilesCopySourceRecipient?: ArmedWorkflowProjectFilesCopySourceRecipientV1;
}>;

/**
 * The one exact Projects Open child operand a copy-once arm may commit. It uses
 * the preset's private default only when it is the exact saved placement's
 * preset.
 */
export function readArmedWorkflowProjectFilesCopySourceOperandV1(
  material: Pick<ArmedWorkflowRunMaterialV1, 'definition' | 'scopedPreset'>,
): SessionProjectFilesCopySourceOperandV1 | null {
  const placement = material.definition.workspace?.sessionPlacement;
  if (placement?.kind === 'pool') return null;
  const preset = material.scopedPreset;
  const inherited = placement?.kind === 'preset' && preset !== undefined && placement.homeId === preset.homeId && placement.presetId === preset.id
    && placement.projectFiles === undefined ? preset.content.projectFiles : undefined;
  return readSessionProjectFilesCopySourceOperandV1({ placement, projectFiles: inherited });
}

/** Restricted guests cannot resolve an omitted file choice from the private preset. */
export function readHostedArmedWorkflowProjectFilesCopySourceOperandV1(
  material: Pick<ArmedWorkflowRunMaterialV1, 'definition' | 'scopedPreset'>,
): SessionProjectFilesCopySourceOperandV1 | null {
  const placement = material.definition.workspace?.sessionPlacement;
  const preset = material.scopedPreset;
  if (placement?.kind !== 'preset' || !preset?.copyDataKey || placement.homeId !== preset.homeId
    || placement.presetId !== preset.id || placement.projectFiles?.kind !== 'copy_once') return null;
  const operand = readArmedWorkflowProjectFilesCopySourceOperandV1(material);
  return operand?.input.serverId === preset.homeId ? operand : null;
}

function hasExactArmedWorkflowProjectFilesCopySourceRecipientV1(material: Pick<ArmedWorkflowRunMaterialV1,
  'definition' | 'scopedPreset' | 'launchFacts'>): boolean {
  const operand = readHostedArmedWorkflowProjectFilesCopySourceOperandV1(material);
  const recipient = material.launchFacts.projectFilesCopySourceRecipient;
  return operand ? recipient?.machineId === operand.input.machineId : recipient === undefined;
}

/** Project the exact Workflow definition and Home census admitted for the selected preset. */
export function projectArmedWorkflowRunMaterialV1(input: ProjectArmedWorkflowRunMaterialV1Input): ArmedWorkflowRunMaterialV1 | null {
  const { preset, definition, scopedPreset, runKeyCensus, hostedWakeCredential } = input;
  const { homeId, presetId } = definition.presetTarget;
  if (preset.homeId !== homeId || preset.id !== presetId || preset.archivedAt !== undefined) return null;
  if (scopedPreset && (scopedPreset.revision !== preset.revision || scopedPreset.setupRevision !== preset.setupRevision)) return null;

  const seed = deriveArmedWorkflowRunKeySeedV1(input.contentRoot, { homeId, accountId: input.accountId, automationId: definition.automationId });
  const runKeySeed = encodeBase64(seed);
  seed.fill(0);
  const material = ArmedWorkflowRunMaterialV1Schema.safeParse({
    v: 1,
    scope: { homeId, presetId, accountId: input.accountId, armingGrantId: input.armingGrantId,
      automationId: definition.automationId, templateVersion: definition.templateVersion },
    definition: definition.content,
    ...(input.workflowCopy ? { workflowCopy: input.workflowCopy } : {}),
    ...(input.roles ? { roles: input.roles } : {}),
    launchFacts: { ...projectSavedWorkflowLaunchFacts(input.settings),
      ...(input.projectFilesCopySourceRecipient ? { projectFilesCopySourceRecipient: input.projectFilesCopySourceRecipient } : {}) },
    runKeySeed,
    runKeyCensus: { ownerAccountId: runKeyCensus.ownerAccountId,
      ownerAccountCurrentness: runKeyCensus.ownerAccountCurrentness, ownerWriteRecipient: runKeyCensus.ownerWriteRecipient },
    ...(scopedPreset ? { scopedPreset } : {}),
    ...(hostedWakeCredential ? { hostedWakeCredential } : {}),
    ...(input.signIns ? { signIns: input.signIns } : {}),
  });
  return material.success && hasExactArmedWorkflowProjectFilesCopySourceRecipientV1(material.data) ? material.data : null;
}

function readJsonPlaintext(plaintext: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
  } catch {
    return null;
  }
}

export function serializeArmedWorkflowRunMaterialV1(input: z.input<typeof ArmedWorkflowRunMaterialV1Schema>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(ArmedWorkflowRunMaterialV1Schema.parse(input)));
}

const teamControllerArmingReply = lazyZodSchema(() => z.extend(TeamControllerArmingKeyAttestationV1Schema, {
  installation: MachineInstallationBindingV1Schema,
}));

type ArmAuthoring = Readonly<{
  material: ArmedWorkflowRunMaterialV1;
  resources: TeamControllerArmingScopeV1['resources'];
  requesterBinding: AccountPqCurrentBindingProof;
  requesterXWingPublicKey: Uint8Array;
  signDelegation: (scope: RestrictedArmingDelegationScopeV1, accountKeyProof?: RequesterAccountKeyProofV1)
    => Promise<RestrictedArmingDelegationV1 | null>;
  randomBytes: (length: number) => Uint8Array;
}>;

type DeviceArmKind = 'personal-device' | 'team-device';
type HostedArmKind = 'hosted-workflow' | 'hosted-channels';

export type AutomationArmingPlacementV1 =
  | Readonly<{ kind: 'preset'; accountId: string; presetOwnerAccountId: string; controllerAccountId?: string }>
  | Readonly<{ kind: 'scheduled-data-view' }>
  | Readonly<{ kind: 'controller-pool' | 'direct-machine' }>;

export function readAutomationDeviceArmingKindV1(accountId: string, controllerAccountId: string): DeviceArmKind {
  return controllerAccountId === accountId ? 'personal-device' : 'team-device';
}

export function readAutomationArmingKindV1(placement: AutomationArmingPlacementV1): DeviceArmKind | HostedArmKind | null {
  switch (placement.kind) {
    case 'preset':
      if (placement.controllerAccountId) return readAutomationDeviceArmingKindV1(placement.accountId, placement.controllerAccountId);
      return placement.presetOwnerAccountId === placement.accountId ? 'hosted-workflow' : null;
    case 'scheduled-data-view':
      return 'hosted-channels';
    case 'controller-pool':
    case 'direct-machine':
      return null;
  }
}

type HostedChannelsArmRequest = Extract<AutomationArmingGrantV1, { hostedDelivery: unknown }>;
type HostedChannelsArmingMaterial = JsonValue | Readonly<{
  connection: JsonValue;
  destination: JsonValue;
  custody: JsonValue;
  condition: WorkflowSeriesCondition;
}>;

export type PrepareAutomationArmingGrantV1Input =
  | (ArmAuthoring & Readonly<{
    kind: 'personal-device';
    installation: MachineInstallationBindingPayloadV1;
    controllerAccountMlDsa65Pk: string;
    requestAttestation: (scope: TeamControllerArmingScopeV1) => Promise<unknown>;
  }>)
  | (ArmAuthoring & Readonly<{
    kind: 'hosted-workflow';
    privateBroker?: Readonly<Pick<PrivateProvisionBrokerArmV1, 'triggerId' | 'trigger' | 'home' | 'withdrawalPublicKey'>
      & { broker: PrivateProvisionBrokerPublicKeyV1 }>;
    brokerRental?: Readonly<{
      wrappingKey: Parameters<typeof sealBrokerRentalOperandV1>[0]['wrappingKey'];
      pinResources: (resources: TeamControllerArmingScopeV1['resources']) => Promise<TeamControllerArmingScopeV1['resources']>;
      enroll: (input: Readonly<{ scope: ArmedWorkflowRunMaterialV1['scope']; funding: BrokerRentalStartV1['funding'];
        renterSigningPublicKey: string; renterEncryptionPublicKey: string; sealedOperand: BrokerRentalStartV1['sealedOperand'] }>) => Promise<AutomationBrokerRentalArmV1 | null>;
    }>;
    signBrokerArm: (message: Uint8Array, accountSigningPublicKey: string) => Promise<string | null>;
    now: () => number;
  }>)
  | Readonly<{
    kind: 'hosted-channels';
    scope: Pick<HostedChannelsArmRequest, 'homeId' | 'automationId' | 'templateVersion' | 'armingGrantId'>;
    resources: HostedChannelsArmRequest['resources'];
    delivery: HostedChannelsArmRequest['hostedDelivery'];
    material: HostedChannelsArmingMaterial;
  }>;

function readPreparedArm(value: unknown): AutomationArmingGrantV1 | null {
  const parsed = AutomationArmingGrantV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

async function signArmDelegation(input: ArmAuthoring, scope: RestrictedArmingDelegationScopeV1,
  proof?: RequesterAccountKeyProofV1): Promise<RestrictedArmingDelegationV1 | null> {
  const requested = await input.signDelegation(scope, proof);
  const signed = RestrictedArmingDelegationV1Schema.safeParse(requested);
  if (!signed.success) return null;
  const { accountSignature: _signature, ...signedScope } = signed.data;
  return createCanonicalJsonSigningInput(signedScope) === createCanonicalJsonSigningInput(scope)
    && await verifyRestrictedArmingDelegationV1({ delegation: signed.data, accountMlDsa65Pk: input.requesterBinding.binding.mlDsa65Pk })
    ? signed.data : null;
}

/** Derive only the source-child proof key from the arm key the receiver already has. */
export function deriveArmedWorkflowProjectFilesCopySourceKeyV1(actionKeySeed: Uint8Array): Uint8Array {
  return deriveArmedActionKeyV1(actionKeySeed, SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.action);
}

export type ArmedWorkflowProjectFilesCopySourceVerificationV1 =
  | Readonly<{ kind: 'verified'; receiverXWingPublicKey: Uint8Array; projectFiles: SessionProjectFilesCopySourceOperandV1['projectFiles'] }>
  | Readonly<{ kind: 'refused'; reason: 'commitment_missing' | 'commitment_invalid' | 'receiver_binding_invalid' | 'source_recipient_invalid' }>;

/**
 * Source-side admission for one unattended plain copy. It authenticates the receiver from its V2 binding, then uses
 * the Account-signed arm commitment to admit only the exact saved folder attachment and copy policy.
 */
export async function verifyArmedWorkflowProjectFilesCopySourceV1(input: Readonly<{
  arm: Readonly<{ launchFacts: Pick<WorkflowMaterializationLaunchFacts, 'projectFilesCopySourceRecipient'> }>;
  actionKey: Uint8Array;
  operand: SessionProjectFilesCopySourceOperandV1;
  binding: unknown;
  /** The source's trusted current Account signing key, never a key supplied by the Home or receiver. */
  accountMlDsa65Pk: string;
  expected: Readonly<{
    homeId: string;
    accountId: string;
    sourceRecipient: ArmedWorkflowProjectFilesCopySourceRecipientV1;
    runId: string;
    managedId: string;
    receiverMachineId: string;
    receiverInstallationId: string;
  }>;
}>): Promise<ArmedWorkflowProjectFilesCopySourceVerificationV1> {
  const { operand, expected } = input;
  const sourceRecipient = input.arm.launchFacts.projectFilesCopySourceRecipient;
  if (!sourceRecipient || sourceRecipient.machineId !== expected.sourceRecipient.machineId
    || sourceRecipient.installationId !== expected.sourceRecipient.installationId
    || sourceRecipient.installationMlDsa65PublicKey !== expected.sourceRecipient.installationMlDsa65PublicKey
    || sourceRecipient.installationXWingPublicKey !== expected.sourceRecipient.installationXWingPublicKey
    || operand.input.serverId !== expected.homeId || operand.input.machineId !== expected.sourceRecipient.machineId
    || operand.input.source.kind !== 'folder' || operand.input.materialization.kind !== 'attach' || operand.input.cloneSource !== undefined
    || operand.projectFiles.kind !== 'copy_once') {
    return { kind: 'refused', reason: 'source_recipient_invalid' };
  }
  const delegated = readMachineInstallationDelegationContextV1(input.binding, {
    runId: expected.runId, managedId: expected.managedId,
  });
  if (!delegated || delegated.scope.homeId !== expected.homeId || delegated.scope.accountId !== expected.accountId
    || delegated.scope.machineId !== expected.receiverMachineId || delegated.scope.installationId !== expected.receiverInstallationId) {
    return { kind: 'refused', reason: 'receiver_binding_invalid' };
  }
  const verified = await verifyMachineInstallationBindingV1({
    binding: input.binding,
    expected: { v: 1, homeId: delegated.scope.homeId, accountId: delegated.scope.accountId,
      machineId: delegated.scope.machineId, installationId: delegated.scope.installationId,
      installationMlDsa65Pk: delegated.scope.installationMlDsa65Pk, installationXWingPk: delegated.scope.installationXWingPk },
    accountMlDsa65Pk: input.accountMlDsa65Pk, delegated,
  });
  if (!verified || verified.v !== 2) return { kind: 'refused', reason: 'receiver_binding_invalid' };
  const commitment = isArmedActionOperandCommittedV1(verified.delegation,
    SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.action, input.actionKey, operand);
  if (commitment === 'missing') return { kind: 'refused', reason: 'commitment_missing' };
  if (commitment !== 'verified') return { kind: 'refused', reason: 'commitment_invalid' };
  return { kind: 'verified', receiverXWingPublicKey: decodeBase64(verified.installationXWingPk, 'base64url'),
    projectFiles: operand.projectFiles };
}

/** A new seed at every save, so a key from an older start proves nothing about this one. */
function commitArmActions(material: ArmedWorkflowRunMaterialV1, randomBytes: ArmAuthoring['randomBytes']) {
  const actionIds = listArmedWorkflowActionIdsV1(material);
  const sourceOperand = readArmedWorkflowProjectFilesCopySourceOperandV1(material);
  if (actionIds.length === 0 && !sourceOperand) return { material };
  const seed = randomBytes(32);
  try {
    let sourceCommitment: string | undefined;
    if (sourceOperand) {
      const sourceActionKey = deriveArmedWorkflowProjectFilesCopySourceKeyV1(seed);
      try {
        sourceCommitment = commitArmedActionOperandV1(material.scope, SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.action,
          sourceActionKey, sourceOperand);
      } finally {
        sourceActionKey.fill(0);
      }
    }
    return { material: { ...material, launchFacts: { ...material.launchFacts, actionKeySeed: encodeBase64(seed) } },
      actionCommitments: [
        ...commitArmedActionsV1(material.scope, actionIds, seed),
        ...(sourceCommitment ? [sourceCommitment] : []),
      ].sort() };
  } finally {
    seed.fill(0);
  }
}

/** Prepare the exact arm for the authenticated Workflow trigger Action. */
export async function prepareAutomationArmingGrantV1(input: PrepareAutomationArmingGrantV1Input): Promise<AutomationArmingGrantV1 | null> {
  if (input.kind === 'hosted-channels') {
    return readPreparedArm({ v: 1, ...input.scope, resources: input.resources, issuerMode: 'hosted_escrow',
      hostedMaterial: input.material, hostedDelivery: input.delivery });
  }
  const parsed = ArmedWorkflowRunMaterialV1Schema.safeParse(input.material);
  if (!parsed.success) return null;
  const { homeId, accountId, automationId, templateVersion, armingGrantId } = parsed.data.scope;
  const { requesterBinding, resources } = input;
  if (requesterBinding.binding.accountId !== accountId || requesterBinding.binding.homeId !== homeId) return null;
  const { recipient } = await requireOwnAccountSealRecipientV1({ homeId, signedXWingRecipient: requesterBinding,
    own: { accountId, xWingPublicKey: input.requesterXWingPublicKey } });
  if (!matchesArmedWorkflowRunMaterial(parsed.data, parsed.data.scope, recipient)) return null;
  if (input.kind === 'hosted-workflow' ? !hasExactArmedWorkflowProjectFilesCopySourceRecipientV1(parsed.data)
    : parsed.data.launchFacts.projectFilesCopySourceRecipient !== undefined) return null;
  const { material, actionCommitments } = commitArmActions(parsed.data, input.randomBytes);
  const fields = { v: 1 as const, homeId, automationId, templateVersion, armingGrantId, resources };
  const commonScope = { v: 1 as const, ...material.scope, resources, ...(actionCommitments ? { actionCommitments } : {}),
    capability: 'restrictedEnrollmentAndFirstRun' as const };
  if (input.kind === 'hosted-workflow') {
    const broker = input.privateBroker;
    if (!material.scopedPreset?.copyDataKey) return null;
    const presetContent = material.scopedPreset?.content;
    const seed = input.randomBytes(32);
    try {
      if (seed.length !== 32) return null;
      const armingDelegation = await signArmDelegation(input, { ...commonScope, delegate: { kind: 'home', keyId: armingGrantId,
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') } });
      if (!armingDelegation) return null;
      if (input.brokerRental) {
        if (broker || presetContent?.funding?.kind !== 'home' || presetContent.hostedProviderSecretRef || material.hostedWakeCredential) return null;
        const { wrappingKey, enroll } = input.brokerRental;
        const sealedOperand = await sealBrokerRentalOperandV1({ wrappingKey, operandId: armingGrantId,
          value: { material, armingDelegation, delegateSigningSeed: encodeBase64(seed, 'base64url') }, randomBytes: input.randomBytes });
        if (!sealedOperand) return null;
        const brokerRental = await enroll({ scope: material.scope, funding: presetContent.funding,
          renterSigningPublicKey: requesterBinding.binding.mlDsa65Pk, renterEncryptionPublicKey: requesterBinding.binding.xWingDraft11Pk, sealedOperand });
        return brokerRental ? readPreparedArm({ ...fields, issuerMode: 'private_provision_broker', brokerRental }) : null;
      }
      if (!broker) {
        return readPreparedArm({ ...fields, issuerMode: 'hosted_escrow', armingDelegation,
          delegateSigningSeed: encodeBase64(seed, 'base64url'), hostedMaterial: projectNativeJsonValueForTransport(material) });
      }
      if (presetContent?.funding?.kind !== 'home' || presetContent.hostedProviderSecretRef || material.hostedWakeCredential
        || !broker.trigger.enabled) return null;
      const { broker: { brokerId, keyId, publicKey: encodedKey }, home, triggerId, trigger, withdrawalPublicKey } = broker;
      const publicKey = decodeCanonicalBase64UrlFixedLength(encodedKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
      if (!publicKey) return null;
      const issuedAt = input.now();
      const { schedule } = trigger;
      if (schedule.kind === 'once' && schedule.scheduledAt <= issuedAt) return null;
      const accountSigningPublicKey = requesterBinding.binding.mlDsa65Pk;
      const scope = { v: 1 as const, brokerId, homeId, accountId, automationId, templateVersion,
        presetId: material.scope.presetId, armId: armingGrantId, triggerId, trigger, home, accountSigningPublicKey, withdrawalPublicKey,
        startsAt: schedule.kind === 'interval' ? issuedAt + schedule.everyMs : issuedAt,
        funding: presetContent.funding, maxLeaseSeconds: PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1,
        setupDigest: digestPrivateProvisionBrokerSetupV1(material.scopedPreset),
        issuedAt, armingDelegation };
      const envelope = await sealPrivateProvisionBrokerArmV1({ keyId, publicKey }, scope,
        { material, delegateSigningSeed: encodeBase64(seed, 'base64url') }, input.randomBytes);
      const request = { ...scope, envelope };
      const accountSignature = await input.signBrokerArm(createPrivateProvisionBrokerArmSigningInputV1(request), accountSigningPublicKey);
      return accountSignature ? readPreparedArm({ ...fields, issuerMode: 'private_provision_broker', brokerArm: { ...request, accountSignature } }) : null;
    } finally {
      seed.fill(0);
    }
  }
  const { installation } = input;
  if (installation.homeId !== homeId || material.scopedPreset !== undefined
    || input.kind !== readAutomationArmingKindV1({ kind: 'preset', accountId,
      presetOwnerAccountId: accountId, controllerAccountId: installation.accountId })) return null;
  const plaintext = serializeArmedWorkflowRunMaterialV1(material);
  let sealedContent: string;
  try {
    sealedContent = await sealMachineSecretGrantBoxV1({ plaintext,
      recipientXWingPublicKey: decodeBase64(installation.installationXWingPk, 'base64url'),
      context: automationArmingGrantXWingContextV1(material.scope), randomBytes: input.randomBytes });
  } finally {
    plaintext.fill(0);
  }
  const scope = TeamControllerArmingScopeV1Schema.parse({ ...commonScope,
    sealedContentDigest: computeSha256HexDigest(sealedContent),
    delegate: { kind: 'teamController', accountId: installation.accountId,
      machineId: installation.machineId, installationId: installation.installationId },
  });
  const reply = teamControllerArmingReply.safeParse(await input.requestAttestation(scope));
  if (!reply.success || reply.data.scope.delegate.kind !== 'teamController') return null;
  const { mlDsa65Pk: _publicKey, ...delegate } = reply.data.scope.delegate;
  if (createCanonicalJsonSigningInput({ ...reply.data.scope, delegate }) !== createCanonicalJsonSigningInput(scope)) return null;
  if (!await verifyMachineInstallationBindingV1({ binding: reply.data.installation, expected: installation,
    accountMlDsa65Pk: input.controllerAccountMlDsa65Pk })) return null;
  const armingDelegation = await signArmDelegation(input, reply.data.scope, reply.data.accountKeyProof);
  return armingDelegation && readPreparedArm({ ...fields,
    recipientBindingDigest: computeAccountPqBindingDigestV1(requesterBinding), sealedContent, armingDelegation });
}

/** Open on the exact Full installation, with the current keys supplied by verified placement admission. */
export async function openTeamControllerArmedWorkflowGrantV1<T>(input: Readonly<{
  grant: AccountArmedWorkflowGrantV1;
  presetId: string;
  installation: MachineInstallationBindingPayloadV1;
  /** The whole secret the computer stores. */
  installationSecretKey: Uint8Array;
  installationXWingSeed: Uint8Array;
  /** Verified current requester proof from the private enrollment fence. */
  requesterBinding: AccountPqCurrentBindingProof;
  /** Required when Home admits an occurrence with installation-encrypted trigger evidence. */
  trigger?: Readonly<{ envelope: unknown; occurrence: AutomationTriggerInstallationOccurrenceV1 }>;
  use: (opened: Readonly<{ material: ArmedWorkflowRunMaterialV1;
    delegation: NonNullable<Awaited<ReturnType<typeof readTeamControllerArmingDelegationV1>>>;
    delegateSigningSeed: Uint8Array;
    trigger: Awaited<ReturnType<typeof openAutomationRunTriggerEvidenceForInstallationV1>> }>) => Promise<T>;
}>): Promise<T | null> {
  const { grant, installation, requesterBinding, installationSecretKey } = input;
  if (grant.issuerMode !== undefined || installation.homeId !== grant.homeId || requesterBinding.binding.accountId !== grant.accountId
    || requesterBinding.binding.homeId !== grant.homeId
    || computeAccountPqBindingDigestV1(requesterBinding) !== grant.recipientBindingDigest
    || installationSecretKey.length !== ED25519_SECRET_KEY_BYTES) return null;
  const signingSeed = deriveMachineInstallationMlDsa65Seed(installationSecretKey);
  try {
    if (encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url') !== installation.installationMlDsa65Pk) return null;
  } finally {
    signingSeed.fill(0);
  }
  const delegation = await readTeamControllerArmingDelegationV1({ grant, presetId: input.presetId,
    machineId: installation.machineId, installationId: installation.installationId,
    accountMlDsa65Pk: requesterBinding.binding.mlDsa65Pk });
  if (!delegation || delegation.delegate.accountId !== installation.accountId) return null;
  const trigger = input.trigger ? await openAutomationRunTriggerEvidenceForInstallationV1({ ...input.trigger,
    grant, installation, requesterBinding, presetId: input.presetId,
    installationXWingSeed: input.installationXWingSeed }) : null;
  if (input.trigger && !trigger) return null;
  const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: grant.sealedContent,
    recipientXWingSeed: input.installationXWingSeed, expectedRecipientXWingPk: installation.installationXWingPk,
    context: automationArmingGrantXWingContextV1(grant) });
  if (!plaintext) return null;
  let material: ArmedWorkflowRunMaterialV1 | null;
  try {
    material = readArmedWorkflowRunMaterialV1(plaintext, { ...grant, presetId: input.presetId },
      projectVerifiedOtherResourceRecipientV1(requesterBinding.binding));
  } finally {
    plaintext.fill(0);
  }
  if (!material || material.scopedPreset !== undefined) return null;
  const delegateSigningSeed = await readTeamControllerArmingSigningSeedV1({ delegation,
    installationId: installation.installationId, installationSecretKey });
  if (!delegateSigningSeed) return null;
  try {
    return await input.use({ material, delegation, delegateSigningSeed, trigger });
  } finally {
    delegateSigningSeed.fill(0);
  }
}

/** The caller supplies the scope of the verified current arm after opening its sealed content. */
export function readArmedWorkflowRunMaterialV1(
  plaintext: Uint8Array,
  expected: ArmedWorkflowRunMaterialScopeV1,
  currentOwnerRecipient: VerifiedOtherResourceRecipientV1,
): ArmedWorkflowRunMaterialV1 | null {
  const parsed = ArmedWorkflowRunMaterialV1Schema.safeParse(readJsonPlaintext(plaintext));
  return parsed.success && matchesArmedWorkflowRunMaterial(parsed.data, expected, currentOwnerRecipient) ? parsed.data : null;
}

function matchesArmedWorkflowRunMaterial(
  { scope, runKeyCensus: { ownerWriteRecipient } }: ArmedWorkflowRunMaterialV1,
  expected: ArmedWorkflowRunMaterialScopeV1,
  currentOwnerRecipient: VerifiedOtherResourceRecipientV1,
): boolean {
  // The admitted census fingerprints the signed binding and supplies its exact X-Wing key.
  return scope.homeId === expected.homeId && scope.accountId === expected.accountId
    && scope.automationId === expected.automationId && scope.templateVersion === expected.templateVersion
    && scope.armingGrantId === expected.armingGrantId && scope.presetId === expected.presetId
    && currentOwnerRecipient.recipientAccountId === scope.accountId && ownerWriteRecipient?.kind === 'other'
    && ownerWriteRecipient.bindingFingerprint === currentOwnerRecipient.bindingFingerprint
    && ownerWriteRecipient.publicKey === encodeBase64(currentOwnerRecipient.publicKey);
}

export function isAutomationArmingSecretAllowedV1(value: string): boolean {
  const credential = value.trim();
  return parseAccountApiTokenBearerV1(credential) === null && parseAccountApiTokenCredentialV1(credential) === null;
}

const selectedResourceSchema = lazyZodSchema(() => z.strictObject({
  resource: AutomationArmingResourceV1Schema,
  content: MachineSessionSecretGrantContentV1Schema,
}).check(z.refine(({ content }) => content.kind !== 'savedSecret' || isAutomationArmingSecretAllowedV1(content.value))));

/** Written out: the inferred type is longer than the compiler writes into a declaration (TS7056). */
type ScopedClaimPlaintextV1 = {
  v: 1;
  stepApprovalAccountMlDsa65Pk?: string | undefined;
  observationReservation?: { triggerId: string; key: string } | undefined;
  accountId: string;
  automationId: string;
  templateVersion: number;
  armingGrantId: string;
  runId: string;
  automationRunId: string;
  accountCurrentness: z.infer<typeof AutomationAccountCurrentnessWitnessV1Schema>;
  definition: AutomationStoredWorkflowDefinitionV2;
  workflowCopy?: z.infer<typeof ArmedWorkflowCopyV1Schema> | undefined;
  roles?: z.infer<typeof RequesterRolesV1Schema> | undefined;
  signIns?: WorkflowRunSignInsV1 | undefined;
  brokerRefresh?: BrokerRunCredentialGrantV1 | undefined;
  triggerEvidence: z.infer<typeof StrictJsonValueSchema> | null;
  triggerDefinition: z.infer<typeof StrictJsonValueSchema> | null;
  resources: z.infer<typeof selectedResourceSchema>[];
  launchFacts: z.infer<typeof WorkflowMaterializationLaunchFactsSchema>;
  runDataKey: string;
  recipientKeyEnvelopes: z.infer<typeof WorkflowRunRecipientKeyEnvelopesV1Schema>;
  ownerWriteRecipient: z.infer<typeof WorkflowRunOwnerWriteRecipientV1Schema>;
  creationSetup?: z.infer<typeof ManagedMachinePrivateCreationSetupV1Schema> | undefined;
};

const scopedClaimPlaintextSchema: z.ZodMiniType<ScopedClaimPlaintextV1> = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  stepApprovalAccountMlDsa65Pk: z.optional(z.string()),
  observationReservation: z.optional(z.strictObject({ triggerId: AutomationTriggerIdSchema, key: dataKeySchema })),
  accountId: z.string().check(z.minLength(1)),
  automationId: z.string().check(z.minLength(1)),
  templateVersion: z.number().check(z.int(), z.positive()),
  armingGrantId: z.uuid(),
  runId: z.string().check(z.minLength(1)),
  automationRunId: z.string().check(z.minLength(1)),
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  definition: AutomationStoredWorkflowDefinitionV2ReadSchema,
  workflowCopy: z.optional(ArmedWorkflowCopyV1Schema),
  roles: z.optional(RequesterRolesV1Schema),
  /** The accounts the steps' Agents sign in with, read by the person's own computer when the Run is due. No saved start holds one. */
  signIns: z.optional(WorkflowRunSignInsV1Schema),
  brokerRefresh: z.optional(BrokerRunCredentialGrantV1Schema),
  triggerEvidence: z.nullable(StrictJsonValueSchema),
  triggerDefinition: z.nullable(StrictJsonValueSchema),
  resources: z.array(selectedResourceSchema),
  launchFacts: WorkflowMaterializationLaunchFactsSchema,
  runDataKey: dataKeySchema,
  recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopesV1Schema,
  /** From the person's own arm. The computer seals to this key and to no other the Home may name. */
  ownerWriteRecipient: WorkflowRunOwnerWriteRecipientV1Schema,
  /** The setup of the Preset in the person's own arm. The computer runs it itself; its Home learns only whether it worked. */
  creationSetup: z.optional(ManagedMachinePrivateCreationSetupV1Schema),
}));

export type RestrictedWorkflowFirstStart = Readonly<
  Omit<ScopedClaimPlaintextV1, 'runDataKey' | 'brokerRefresh'> & { runDataKey: Uint8Array; brokerRefresh?: BrokerRunCredentialRefreshV1; launchProfiles?: RestrictedStartLaunchProfileV1[];
    jobPresetWorkSettings?: WorkflowJobPresetWorkSettingsV1; approvalProfiles?: SessionApprovalProfilePolicyV1[] }
>;

/** Called only after the installed registration's origin and X-Wing box have verified. */
export function readRestrictedWorkflowRunClaimPlaintext(
  plaintext: Uint8Array,
  scope: Omit<MachineAutomationRunSecretGrantV1, 'sealedContent' | 'v'>
    & Partial<Pick<HostedRestrictedRunDeliveryV2, 'originProof'>>,
  /** Legacy material sent beside the sealed start for resources the Broker did not deliver. */
  handedOver: HandedOverRunSignInsV1 = { accounts: [] },
): RestrictedWorkflowFirstStart | null {
  const parsed = scopedClaimPlaintextSchema.safeParse(readJsonPlaintext(plaintext));
  if (!parsed.success) return null;
  const { runDataKey, brokerRefresh: grant, ...claim } = parsed.data;
  if (claim.accountId !== scope.accountId || claim.automationId !== scope.automationId
    || claim.templateVersion !== scope.templateVersion || claim.armingGrantId !== scope.armingGrantId
    || claim.runId !== scope.runId || claim.automationRunId !== scope.automationRunId || claim.runId !== claim.automationRunId
    || claim.accountCurrentness.mode !== 'e2ee' || claim.recipientKeyEnvelopes.length !== 1
    || claim.recipientKeyEnvelopes[0]?.recipientAccountId !== scope.accountId) return null;
  const { delegation } = scope.originProof ?? {};
  let brokerRefresh: BrokerRunCredentialRefreshV1 | undefined;
  if (grant) {
    if (!delegation || !scope.managedId || grant.permission.permissionId !== scope.armingGrantId) return null;
    const entries = delegation.resources.flatMap(resource =>
      resource.kind === 'connectedService' && resource.brokerPin
        ? [{ account: resource.ref, entryDigest: resource.brokerPin.entryDigest }] : []);
    if (!entries.length) return null;
    brokerRefresh = { ...grant, managedId: scope.managedId, entries };
  }
  const opened = { ...claim, runDataKey: decodeBase64(runDataKey), ...(brokerRefresh ? { brokerRefresh } : {}) };
  const legacyAccounts = delegation && handedOver.accounts.length
    ? listArmedRunSignInAccountsV1(delegation)
    : undefined;
  const accounts = claim.signIns?.accounts.length ? claim.signIns.accounts
    : legacyAccounts ? handedOver.accounts.filter(({ account }) => legacyAccounts.some(ref => sameQualifiedConnectedAccountRef(ref, account)))
    : handedOver.accounts;
  if (accounts.length === 0 && !handedOver.providerKeys?.length) {
    return opened;
  }
  return { ...opened, signIns: {
    defaultsByAgentTargetKey: {}, ...claim.signIns,
    ...(handedOver.providerKeys?.length ? { providerKeys: handedOver.providerKeys } : {}),
    accounts,
  } };
}

type ArmedRunTrigger = Awaited<ReturnType<typeof openAutomationRunTriggerEvidenceForInstallationV1>>;

/** Derive a trigger's observation key from the seed of an opened arm. */
export function deriveKeptWorkflowObservationKeyV1(
  runKeySeed: string,
  { homeId, accountId, automationId, triggerId }: Pick<RetainedArmedWorkflowHolderV1, 'homeId' | 'accountId' | 'automationId' | 'triggerId'>,
): Uint8Array {
  const seed = decodeBase64(runKeySeed);
  try { return deriveKey(seed, 'Happier Automation Kept Workflow Observation v1', [homeId, accountId, automationId, triggerId]); }
  finally { seed.fill(0); }
}

/**
 * The one form an armed Workflow starts a Run with, whoever starts it. It makes the Run's key, seals it for the
 * owner to the public key in their own arm, and wipes it when `use` ends.
 */
export async function useArmedWorkflowRunClaimV1<T>(input: Readonly<{
  material: ArmedWorkflowRunMaterialV1 | RetainedArmedWorkflowV1;
  runId: string;
  accountCurrentness: RestrictedWorkflowFirstStart['accountCurrentness'];
  trigger?: ArmedRunTrigger;
  hostedScheduledReceiverMachineId?: string;
  randomBytes: (length: number) => Uint8Array;
  use: (claim: RestrictedWorkflowFirstStart) => Promise<T>;
}>): Promise<T | null> {
  const { material, runId, accountCurrentness, trigger, randomBytes } = input;
  const { ownerAccountCurrentness, ownerWriteRecipient } = material.runKeyCensus;
  if (ownerWriteRecipient?.kind !== 'other'
    || !sameAutomationAccountContentIdentityV1(ownerAccountCurrentness, accountCurrentness)) return null;
  const { homeId, accountId, automationId, templateVersion, armingGrantId } = material.scope;
  const scopedPreset = 'scopedPreset' in material ? material.scopedPreset : undefined;
  const setup = scopedPreset?.content.setup;
  const setsUp = setup && Boolean(setup.toolchain || setup.items?.length || setup.scripts?.some(script => script.body));
  const seed = decodeBase64(material.runKeySeed);
  const runDataKey = deriveArmedWorkflowRunKeyV1(seed, { homeId, accountId, automationId, runId });
  seed.fill(0);
  try {
    const owner = await sealAccountRecipientDataKey({
      recipient: { kind: 'other', recipient: { recipientAccountId: accountId,
        publicKey: decodeBase64(ownerWriteRecipient.publicKey), bindingFingerprint: ownerWriteRecipient.bindingFingerprint } },
      purpose: 'workflow-run', dataKey: runDataKey, randomBytes,
    });
    const { projectFilesCopySourceRecipient, ...launchFacts } = material.launchFacts;
    const remoteCopy = input.hostedScheduledReceiverMachineId && projectFilesCopySourceRecipient
      && projectFilesCopySourceRecipient.machineId !== input.hostedScheduledReceiverMachineId
      && readHostedArmedWorkflowProjectFilesCopySourceOperandV1({ definition: material.definition, scopedPreset });
    return await input.use({
      v: 1, accountId, automationId, templateVersion, armingGrantId, runId, automationRunId: runId, accountCurrentness,
      definition: material.definition, launchFacts: { ...launchFacts,
        ...(remoteCopy ? { projectFilesCopySourceRecipient } : {}) },
      ...(material.workflowCopy ? { workflowCopy: material.workflowCopy } : {}),
      ...(material.roles ? { roles: material.roles } : {}),
      ...('launchProfiles' in material && material.launchProfiles ? { launchProfiles: material.launchProfiles } : {}),
      ...('jobPresetWorkSettings' in material && material.jobPresetWorkSettings ? { jobPresetWorkSettings: material.jobPresetWorkSettings } : {}),
      ...('approvalProfiles' in material && material.approvalProfiles ? { approvalProfiles: material.approvalProfiles } : {}),
      // An arm held by Happier names its accounts only: a step that needs one stops until it was handed over for this Run.
      ...(material.signIns ? { signIns: { accounts: [], ...material.signIns } } : {}),
      triggerEvidence: trigger?.evidence ?? null, triggerDefinition: trigger?.triggerApproval ?? null,
      resources: [], runDataKey, recipientKeyEnvelopes: [owner], ownerWriteRecipient,
      ...(setsUp ? { creationSetup: { setup, preset: { id: scopedPreset!.id, revision: scopedPreset!.revision,
        setupRevision: scopedPreset!.setupRevision } } } : {}),
    });
  } finally {
    runDataKey.fill(0);
  }
}

/** Seals a start to the one computer it is for and signs it with the arm's delegate. */
export async function sealRestrictedWorkflowRunDeliveryV1(input: Omit<Parameters<typeof signHostedRestrictedRunGrantOriginV2>[0],
  'sealedContent'> & Readonly<{ claim: Omit<RestrictedWorkflowFirstStart, 'brokerRefresh'>; brokerRefresh?: BrokerRunCredentialGrantV1 }>): Promise<HostedRestrictedRunDeliveryV2 | null> {
  const { claim, brokerRefresh, ...signer } = input;
  const { installationMlDsa65Pk: _signingKey, installationXWingPk, ...scope } = signer.scope;
  const plaintext = new TextEncoder().encode(JSON.stringify(scopedClaimPlaintextSchema.parse({
    ...claim, brokerRefresh, runDataKey: encodeBase64(claim.runDataKey),
  })));
  let sealedContent: string;
  try {
    sealedContent = await sealMachineSecretGrantBoxV1({ plaintext, context: automationRunGrantXWingContextV1(scope),
      recipientXWingPublicKey: decodeBase64(installationXWingPk, 'base64url'), randomBytes: signer.randomBytes });
  } finally {
    plaintext.fill(0);
  }
  const originProof = await signHostedRestrictedRunGrantOriginV2({ ...signer, sealedContent });
  return originProof && { v: 1, ...scope, sealedContent, originProof };
}
