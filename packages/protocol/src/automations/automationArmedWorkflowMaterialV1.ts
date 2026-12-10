import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { AccountSettings } from '../account/settings/accountSettings.js';
import { SessionAgentSpawnPolicyV1StrictSchema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { SessionAgentStartAllowListsV1StrictSchema } from '../account/settings/sessionAgentStartAllowListsV1.js';
import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { AutomationArmingResourceV1Schema, RestrictedArmingDelegationV1Schema } from '../deployments/machineSecretGrantV1.js';
import { MachineSessionSecretGrantContentV1Schema } from '../deployments/machineSessionSecretGrantV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { ManagedMachinePresetContentV1Schema } from '../machines/managed/managedMachinePresetContentSchemaV1.js';
import { ManagedMachinePresetRevisionV1Schema } from '../machines/managed/managedMachinePresetV1.js';
import type { VerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunRecipientKeyEnvelopesV1Schema } from '../workflows/workflowRunKeyV1.js';
import { AutomationAccountCurrentnessWitnessV1Schema } from './automationAccountCurrentnessV1.js';
import type { MachineAutomationRunSecretGrantV1 } from './automationApiV3.js';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from './automationWorkflowRecipeSchemaV2.js';

type LaunchSettings = Pick<AccountSettings,
  'sessionAgentSpawnPolicyV1' | 'workDepthLimit' | 'sessionAgentStartAllowListsV1'>;

function requireCompleteSettingsObject<T extends z.ZodMiniObject>(schema: T) {
  // A sealed launch projection carries every fact. Stored Account settings can still use their defaults.
  return z.pipe(z.record(z.string(), z.unknown()).check(z.refine(value =>
    Object.keys(schema.shape).every(key => Object.hasOwn(value, key)))), schema);
}

export const WorkflowMaterializationLaunchFactsSchema = lazyZodSchema(() => z.strictObject({
  policy: requireCompleteSettingsObject(SessionAgentSpawnPolicyV1StrictSchema),
  workDepthLimit: z.number().check(z.int(), z.nonnegative()),
  allowLists: requireCompleteSettingsObject(SessionAgentStartAllowListsV1StrictSchema),
}));
export type WorkflowMaterializationLaunchFacts = z.infer<typeof WorkflowMaterializationLaunchFactsSchema>;

export function projectWorkflowMaterializationLaunchFacts(settings: LaunchSettings): WorkflowMaterializationLaunchFacts {
  return { policy: settings.sessionAgentSpawnPolicyV1, workDepthLimit: settings.workDepthLimit,
    allowLists: settings.sessionAgentStartAllowListsV1 };
}

const armMaterialScopeSchema = lazyZodSchema(() => z.pick(RestrictedArmingDelegationV1Schema, {
  homeId: true, accountId: true, automationId: true, templateVersion: true, armingGrantId: true, presetId: true,
}));

const runKeyCensusProjectionSchema = lazyZodSchema(() => z.pick(WorkflowRunRecipientCensusResponseV1Schema, {
  ownerAccountId: true, ownerAccountCurrentness: true, ownerWriteRecipient: true,
}));

const dataKeySchema = z.string().check(z.refine(value => readCanonicalPaddedBase64DecodedLength(value) === 32));

/** Private material sealed for the arm executor. The Run key is generated at start. */
export const ArmedWorkflowRunMaterialV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  scope: armMaterialScopeSchema,
  definition: AutomationStoredWorkflowDefinitionV2ReadSchema,
  launchFacts: WorkflowMaterializationLaunchFactsSchema,
  runKeyCensus: runKeyCensusProjectionSchema,
  scopedPreset: z.optional(z.extend(ManagedMachinePresetRevisionV1Schema, {
    content: ManagedMachinePresetContentV1Schema,
    copyDataKey: z.optional(dataKeySchema),
  })),
}).check(z.refine(({ scope, runKeyCensus, scopedPreset }) => {
  const { ownerAccountId, ownerAccountCurrentness, ownerWriteRecipient } = runKeyCensus;
  return ownerAccountId === scope.accountId && ownerAccountCurrentness.mode === 'e2ee'
    && ownerWriteRecipient?.kind === 'other'
    && (!scopedPreset || (scopedPreset.homeId === scope.homeId && scopedPreset.id === scope.presetId
      && scopedPreset.archivedAt === undefined));
})));

export type ArmedWorkflowRunMaterialV1 = z.infer<typeof ArmedWorkflowRunMaterialV1Schema>;
export type ArmedWorkflowRunMaterialScopeV1 = ArmedWorkflowRunMaterialV1['scope'];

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

/** The caller supplies the scope of the verified current arm after opening its sealed content. */
export function readArmedWorkflowRunMaterialV1(
  plaintext: Uint8Array,
  expected: ArmedWorkflowRunMaterialScopeV1,
  currentOwnerRecipient: VerifiedOtherResourceRecipientV1,
): ArmedWorkflowRunMaterialV1 | null {
  const parsed = ArmedWorkflowRunMaterialV1Schema.safeParse(readJsonPlaintext(plaintext));
  if (!parsed.success) return null;
  const { scope, runKeyCensus: { ownerWriteRecipient } } = parsed.data;
  if (scope.homeId !== expected.homeId || scope.accountId !== expected.accountId
    || scope.automationId !== expected.automationId || scope.templateVersion !== expected.templateVersion
    || scope.armingGrantId !== expected.armingGrantId || scope.presetId !== expected.presetId) return null;
  // The admitted census fingerprints the signed binding and supplies its exact X-Wing key.
  if (currentOwnerRecipient.recipientAccountId !== scope.accountId || ownerWriteRecipient?.kind !== 'other'
    || ownerWriteRecipient.bindingFingerprint !== currentOwnerRecipient.bindingFingerprint
    || ownerWriteRecipient.publicKey !== encodeBase64(currentOwnerRecipient.publicKey)) return null;
  return parsed.data;
}

const selectedResourceSchema = lazyZodSchema(() => z.strictObject({
  resource: AutomationArmingResourceV1Schema,
  content: MachineSessionSecretGrantContentV1Schema,
}));

export const OpenedAutomationArmV1Schema = lazyZodSchema(() => z.strictObject({ v: z.literal(1), resources: z.array(selectedResourceSchema) }));
const scopedClaimPlaintextSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  accountId: z.string().check(z.minLength(1)),
  automationId: z.string().check(z.minLength(1)),
  templateVersion: z.number().check(z.int(), z.positive()),
  armingGrantId: z.uuid(),
  runId: z.string().check(z.minLength(1)),
  automationRunId: z.string().check(z.minLength(1)),
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  definition: AutomationStoredWorkflowDefinitionV2ReadSchema,
  triggerEvidence: z.nullable(StrictJsonValueSchema),
  triggerDefinition: z.nullable(StrictJsonValueSchema),
  resources: z.array(selectedResourceSchema),
  launchFacts: WorkflowMaterializationLaunchFactsSchema,
  runDataKey: dataKeySchema,
  recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopesV1Schema,
}));

export type RestrictedWorkflowFirstStart = Readonly<
  Omit<z.infer<typeof scopedClaimPlaintextSchema>, 'runDataKey'> & { runDataKey: Uint8Array }
>;

/** Called only after the installed registration's origin and X-Wing box have verified. */
export function readRestrictedWorkflowRunClaimPlaintext(
  plaintext: Uint8Array,
  scope: Omit<MachineAutomationRunSecretGrantV1, 'sealedContent' | 'v'>,
): RestrictedWorkflowFirstStart | null {
  const parsed = scopedClaimPlaintextSchema.safeParse(readJsonPlaintext(plaintext));
  if (!parsed.success) return null;
  const { runDataKey, ...claim } = parsed.data;
  if (claim.accountId !== scope.accountId || claim.automationId !== scope.automationId
    || claim.templateVersion !== scope.templateVersion || claim.armingGrantId !== scope.armingGrantId
    || claim.runId !== scope.runId || claim.automationRunId !== scope.automationRunId || claim.runId !== claim.automationRunId
    || claim.accountCurrentness.mode !== 'e2ee' || claim.recipientKeyEnvelopes.length !== 1
    || claim.recipientKeyEnvelopes[0]?.recipientAccountId !== scope.accountId) return null;
  return { ...claim, runDataKey: decodeBase64(runDataKey) };
}

export function serializeRestrictedWorkflowRunClaimPlaintext(
  claim: Readonly<Omit<z.input<typeof scopedClaimPlaintextSchema>, 'runDataKey'> & { runDataKey: Uint8Array }>,
): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(scopedClaimPlaintextSchema.parse({
    ...claim, runDataKey: encodeBase64(claim.runDataKey),
  })));
}
