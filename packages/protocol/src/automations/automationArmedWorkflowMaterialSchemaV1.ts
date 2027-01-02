import { WorkflowJobPresetWorkSettingsV1Schema } from '../sessions/workStartPreferencesV1.js';
import { CodingPromptBehaviorV1Schema } from '../prompts/codingPromptBehaviorV1.js';
import { SessionApprovalProfilePolicyV1Schema } from '../actions/approvalProfileActionRowV1.js';
import { ActionsSettingsV1Schema } from '../actions/actionSettings.js';
import { SessionAgentSpawnPolicyV1StrictSchema, WorkDepthLimitV1Schema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { SessionAgentStartAllowListsV1StrictSchema } from '../account/settings/sessionAgentStartAllowListsV1.js';
import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { RestrictedArmingDelegationV1Schema } from '../deployments/machineSecretGrantV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineInstallationPublicIdentityV1Schema, MachineInstallationXWingPublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { RequesterRolesV1Schema } from '../prompts/roles/requesterRolesV1.js';
import { RestrictedStartLaunchProfileV1Schema } from '../sessions/creation/restrictedSessionStartValuesV1.js';
import { ArmedWorkflowCopyV1Schema } from '../workflows/armedWorkflowCopyV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from '../workflows/workflowRunKeyV1.js';
import { WorkflowRunSignInsV1Schema } from '../workflows/workflowRunSignInsV1.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from './automationWorkflowRecipeSchemaV2.js';

function requireCompleteSettingsObject<T extends z.ZodMiniObject>(schema: T) {
  // A sealed launch projection carries every fact. Stored Account settings can still use their defaults.
  return z.pipe(z.record(z.string(), z.unknown()).check(z.refine(value =>
    Object.keys(schema.shape).every(key => Object.hasOwn(value, key)))), schema);
}

export const armedWorkflowDataKeySchema = z.string().check(z.refine(value => readCanonicalPaddedBase64DecodedLength(value) === 32));

/** The Account content-root-bound recipient the source uses only to seal an approved copy. */
export const ArmedWorkflowProjectFilesCopySourceRecipientV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachineInstallationPublicIdentityV1Schema.shape,
  installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
}));
export type ArmedWorkflowProjectFilesCopySourceRecipientV1 = z.infer<typeof ArmedWorkflowProjectFilesCopySourceRecipientV1Schema>;

export const WorkflowMaterializationLaunchFactsSchema = lazyZodSchema(() => z.strictObject({
  policy: requireCompleteSettingsObject(SessionAgentSpawnPolicyV1StrictSchema),
  workDepthLimit: WorkDepthLimitV1Schema,
  allowLists: requireCompleteSettingsObject(SessionAgentStartAllowListsV1StrictSchema),
  memoryUseInNewBots: z.optional(z.boolean()),
  codingPromptBehaviorV1: z.optional(CodingPromptBehaviorV1Schema),
  /** The person's Off and Ask choices. Without them the computer runs none of its Action steps. */
  actionChoices: z.optional(ActionsSettingsV1Schema),
  /** Proves to the Home that this sealed start holds a particular Action. */
  actionKeySeed: z.optional(armedWorkflowDataKeySchema),
  /** The verified source installation key. The Home never learns the selected folder. */
  projectFilesCopySourceRecipient: z.optional(ArmedWorkflowProjectFilesCopySourceRecipientV1Schema),
}));
export type WorkflowMaterializationLaunchFacts = z.infer<typeof WorkflowMaterializationLaunchFactsSchema>;

export const armedWorkflowScopeSchema = lazyZodSchema(() => z.pick(RestrictedArmingDelegationV1Schema, {
  homeId: true, accountId: true, automationId: true, templateVersion: true, armingGrantId: true, presetId: true,
}));

export const armedWorkflowRunKeyCensusSchema = lazyZodSchema(() => z.pick(WorkflowRunRecipientCensusResponseV1Schema, {
  ownerAccountId: true, ownerAccountCurrentness: true, ownerWriteRecipient: true,
}));

export function matchesArmedWorkflowRunKeyCensus(accountId: string,
  { ownerAccountId, ownerAccountCurrentness, ownerWriteRecipient }: z.infer<typeof armedWorkflowRunKeyCensusSchema>): boolean {
  return ownerAccountId === accountId && ownerAccountCurrentness.mode === 'e2ee' && ownerWriteRecipient?.kind === 'other';
}

/** One of the person's own Sessions and its admitted key digest. The key stays on the installation. */
export const KeptWorkflowSessionV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), keyDigest: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
}));

export function keptWorkflowMaterialFields() {
  return {
    v: z.literal(1),
    scope: z.omit(armedWorkflowScopeSchema, { presetId: true }),
    definition: AutomationStoredWorkflowDefinitionV2ReadSchema,
    workflowCopy: ArmedWorkflowCopyV1Schema,
    roles: z.optional(RequesterRolesV1Schema),
    launchFacts: WorkflowMaterializationLaunchFactsSchema,
    launchProfiles: z.optional(z.array(RestrictedStartLaunchProfileV1Schema)),
    jobPresetWorkSettings: z.optional(WorkflowJobPresetWorkSettingsV1Schema),
    approvalProfiles: z.optional(z.array(SessionApprovalProfilePolicyV1Schema)),
    namedSessions: z.optional(z.array(KeptWorkflowSessionV1Schema)),
  };
}

/** Workflow and renewed sign-ins, readable without Account encryption material. */
const keptStartPlainPartASchema = lazyZodSchema(() => z.strictObject({
  ...keptWorkflowMaterialFields(),
  launchFacts: z.omit(WorkflowMaterializationLaunchFactsSchema, { actionKeySeed: true, projectFilesCopySourceRecipient: true }),
  signIns: z.optional(z.omit(WorkflowRunSignInsV1Schema, { startContent: true, startContentOmissions: true, sessionStartRules: true, teamModels: true })),
}));
/** Named, because every trigger's grant can hold one: written out each time, the declarations grow past what the compiler can write. */
export interface AutomationKeptStartPlainPartAV1 extends z.infer<typeof keptStartPlainPartASchema> {}
export const AutomationKeptStartPlainPartAV1Schema: z.ZodMiniType<AutomationKeptStartPlainPartAV1> = keptStartPlainPartASchema;

export const AutomationKeptStartEncryptedPartAV1Schema = lazyZodSchema(() => z.strictObject({
  ...keptStartPlainPartASchema.shape,
  runKeyCensus: armedWorkflowRunKeyCensusSchema,
  runKeySeed: armedWorkflowDataKeySchema,
}).check(z.refine(({ scope, runKeyCensus }) => matchesArmedWorkflowRunKeyCensus(scope.accountId, runKeyCensus))));

/** The selected content of the last explicit save, which can outlive a sign-in renewal. */
const keptStartPartBSchema = lazyZodSchema(() => z.pick(WorkflowRunSignInsV1Schema, {
  startContent: true, startContentOmissions: true,
}).check(z.refine(({ startContent }) => startContent === undefined || startContent.kind === 'workflow')));
export interface AutomationKeptStartPartBV1 extends z.infer<typeof keptStartPartBSchema> {}
export const AutomationKeptStartPartBV1Schema: z.ZodMiniType<AutomationKeptStartPartBV1> = keptStartPartBSchema;
