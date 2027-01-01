import { SessionStartSettingV1Schema } from '../sessions/creation/sessionStartProvenanceV1.js';
import { SETTINGS_DECLARATION_ACTION_IDS_V1, SETTINGS_INVOKE_ACTION_ID_V1 } from './settingsDeclarationActionIdsV1.js';
export { SETTINGS_DECLARATION_ACTION_IDS_V1 } from './settingsDeclarationActionIdsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionExecuteFailureSchema } from './actionExecutionResult.js';
import { ProjectAccountRowExpectedRevisionV1Schema } from '../projects/projectAccountRowsV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { QualifiedConnectedAccountPurposeBindingTargetV1Schema } from '../connect/connectedAccountPurposeBindings.js';
import { VoiceCredentialSlotIdSchema } from '../plugins/contributions/voiceProviders.js';
import { CollectionSpaceOperationV1Schema } from '../collections/spaces/collectionSpacesV1.js';
import { PersistedConnectedServiceBindingsV1Schema } from '../connect/connectedServiceBindings.js';
import { parsePluginSettingsFieldQualifiedId } from '../plugins/contributions/ui/settingsDescriptors.js';
import { AnchorSchema, OperationIdSchema, SettingKeySchema, SettingsDeclarationGetInputV1Schema,
  SettingsDeclarationTargetKindV1Schema, SettingsDeclarationTargetV1Schema } from './settingsDeclarationGetInputV1.js';

export { SettingsDeclarationTargetKindV1Schema, SettingsDeclarationTargetV1Schema,
  type SettingsDeclarationTargetKindV1, type SettingsDeclarationTargetV1 } from './settingsDeclarationGetInputV1.js';
export type SettingsDeclarationActionIdV1 = typeof SETTINGS_DECLARATION_ACTION_IDS_V1[number];

export function isSettingsDeclarationActionIdV1(value: string): value is SettingsDeclarationActionIdV1 {
  return (SETTINGS_DECLARATION_ACTION_IDS_V1 as readonly string[]).includes(value);
}

/** A qualified work setting uses the existing Account Action placement. Its selected declaration admits actual access. */
export function isPluginWorkSettingActionAnchorV1(anchor: unknown): boolean {
  return typeof anchor === 'string' && parsePluginSettingsFieldQualifiedId(anchor)?.scope === 'account';
}

/** Values are strict JSON; the declaration's canonical owner admits each setting's shape. */
export const SettingsDeclarationValueV1Schema = lazyZodSchema(() => StrictJsonValueSchema);
const SettingsDeclarationScalarChoiceV1Schema = lazyZodSchema(() => z.union([z.string(), z.number(), z.boolean(), z.null()]));
const VoiceSavedSecretOperationBasisSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('voice_saved_secret'),
  credentialSlotId: VoiceCredentialSlotIdSchema,
  machineId: z.optional(z.nullable(OperationIdSchema)),
  expectedSettingsVersion: z.number().check(z.int(), z.nonnegative()),
  expectedSecretId: z.nullable(OperationIdSchema),
  expectedSecretUpdatedAt: z.nullable(z.number().check(z.int(), z.nonnegative())),
  expectedRecipientContractDigest: z.optional(z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/))),
}));
/** Exact operation targets, never a settings path, credential value or caller confirmation. */
export const SettingsDeclarationOperationInputV1Schema = lazyZodSchema(() => z.union([
  CollectionSpaceOperationV1Schema,
  z.strictObject({ kind: z.literal('atmosphere_picture_add'), source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('picked') }),
    z.strictObject({ kind: z.literal('url'), url: z.url().check(z.refine(value => /^https?:\/\//i.test(value))) }),
    z.strictObject({ kind: z.literal('machine_file'), machineId: OperationIdSchema, path: OperationIdSchema }),
  ]) }),
  z.strictObject({ kind: z.literal('atmosphere_picture_remove'), localId: OperationIdSchema }),
  z.strictObject({ kind: z.literal('account_settings_history_purge'), versions: z.array(z.number().check(z.int(), z.nonnegative(), z.int())).check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('account_settings_history_restore'), historyVersion: z.number().check(z.int(), z.nonnegative()),
    expectedSettingsVersion: z.number().check(z.int(), z.nonnegative()) }),
  z.strictObject({ kind: z.literal('account_encryption_mode_convert'), toMode: z.enum(['plain', 'e2ee']) }),
  z.strictObject({ kind: z.literal('model_pack'), packId: OperationIdSchema, machineId: z.optional(OperationIdSchema) }),
  z.strictObject({ kind: z.literal('voice_preview'), voiceId: OperationIdSchema }),
  z.strictObject({ kind: z.literal('voice_connected_services'),
    expectedSettingsVersion: z.number().check(z.int(), z.nonnegative()),
    value: z.nullable(PersistedConnectedServiceBindingsV1Schema),
  }),
  z.extend(VoiceSavedSecretOperationBasisSchema, { operation: z.literal('bind'), secretId: OperationIdSchema }),
  z.extend(VoiceSavedSecretOperationBasisSchema, { operation: z.enum(['inspect', 'remove', 'review']) }),
  z.strictObject({ kind: z.literal('voice_credential_source'), credentialSlotId: VoiceCredentialSlotIdSchema,
    expectedSettingsVersion: z.number().check(z.int(), z.nonnegative()),
    selection: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('none') }),
      z.strictObject({ kind: z.literal('savedSecret') }),
      z.strictObject({ kind: z.literal('connectedAccount'), target: QualifiedConnectedAccountPurposeBindingTargetV1Schema }),
    ]),
  }),
  z.strictObject({ kind: z.literal('diagnostics_enabled'), enabled: z.boolean() }),
  z.strictObject({ kind: z.literal('diagnostics_export'), artifactId: OperationIdSchema, machineId: z.optional(OperationIdSchema) }),
  z.strictObject({ kind: z.literal('diagnostics_session'), sessionId: OperationIdSchema, machineId: OperationIdSchema }),
  z.strictObject({ kind: z.literal('diagnostics_revocation'), key: OperationIdSchema, revision: z.number().check(z.int(), z.positive(), z.int()) }),
]));
export type SettingsDeclarationOperationInputV1 = z.infer<typeof SettingsDeclarationOperationInputV1Schema>;
export const SettingsDeclarationDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  anchor: AnchorSchema,
  pageId: z.string().check(z.minLength(1)),
  title: z.string(),
  description: z.optional(z.string()),
  readable: z.boolean(),
  writable: z.boolean(),
  sensitive: z.boolean(),
  storageScope: z.optional(z.enum(['account', 'local'])),
  targetKinds: z.optional(z.array(SettingsDeclarationTargetKindV1Schema)),
  targetRequired: z.optional(z.boolean()),
  allowedValues: z.optional(z.array(SettingsDeclarationScalarChoiceV1Schema)),
  operation: z.optional(z.strictObject({ actionId: z.literal(SETTINGS_INVOKE_ACTION_ID_V1), requiresHumanInteraction: z.boolean(), requiresApproval: z.optional(z.boolean()) })),
  unavailableReason: z.optional(z.enum(['not_bound', 'sensitive', 'read_only', 'unsupported_host', 'feature_disabled', 'client_unavailable'])),
}));
const ValueResultSchema = lazyZodSchema(() => z.strictObject({ anchor: AnchorSchema, value: SettingsDeclarationValueV1Schema }));
const UnsetResultSchema = lazyZodSchema(() => z.strictObject({ anchor: AnchorSchema, unset: z.literal(true) }));
const SettingsVersionSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.int()));
export const SettingRawValueV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ unset: z.literal(true) }),
  z.strictObject({ value: SettingsDeclarationValueV1Schema }),
]));
/** Expected raw values for a bound-key reset; no historical mutation receipt is required. */
export const SettingsDeclarationResetExpectedV1Schema = lazyZodSchema(() => z.union([
  SettingRawValueV1Schema,
  z.strictObject({ changes: z.array(z.strictObject({ key: SettingKeySchema, applied: SettingRawValueV1Schema }))
    .check(z.minLength(1), z.refine(changes => new Set(changes.map(change => change.key)).size === changes.length)) }),
]));
export type SettingsDeclarationResetExpectedV1 = z.infer<typeof SettingsDeclarationResetExpectedV1Schema>;
const ReversalBasis = {
  scope: z.strictObject({ serverId: OperationIdSchema, accountId: OperationIdSchema }),
  beforeVersion: SettingsVersionSchema,
  appliedVersion: SettingsVersionSchema,
};
const SingleKeyReversal = { before: SettingRawValueV1Schema, applied: SettingRawValueV1Schema };
const MultiKeyReversal = { changes: z.array(z.strictObject({ key: SettingKeySchema, ...SingleKeyReversal }))
  .check(z.minLength(1), z.refine(changes => new Set(changes.map(change => change.key)).size === changes.length)) };
/** One-key receipts retain their existing shape; compound mutations name every affected raw key. */
export const SettingsDeclarationCapturedMutationV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ beforeVersion: SettingsVersionSchema, ...SingleKeyReversal }),
  z.strictObject({ beforeVersion: SettingsVersionSchema, ...MultiKeyReversal }),
]));
const consecutiveVersions = (value: { beforeVersion: number; appliedVersion: number }) => value.appliedVersion === value.beforeVersion + 1;
/** Versions describe the captured transition; restore CAS compares the affected current values. */
export const SettingsDeclarationMutationReversalV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...ReversalBasis, ...SingleKeyReversal }).check(z.refine(consecutiveVersions)),
  z.strictObject({ ...ReversalBasis, ...MultiKeyReversal }).check(z.refine(consecutiveVersions)),
]));
export type SettingsDeclarationMutationReversalV1 = z.infer<typeof SettingsDeclarationMutationReversalV1Schema>;
const SettingReversalInputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('capture') }),
  z.strictObject({ kind: z.literal('restore'), ...ReversalBasis, ...SingleKeyReversal }).check(z.refine(consecutiveVersions)),
  z.strictObject({ kind: z.literal('restore'), ...ReversalBasis, ...MultiKeyReversal }).check(z.refine(consecutiveVersions)),
]));

const LeveledSettingResultSchema = lazyZodSchema(() => {
  const basis = z.strictObject({
    anchor: AnchorSchema,
    settingsVersion: z.optional(SettingsVersionSchema),
    revision: z.optional(ProjectAccountRowExpectedRevisionV1Schema),
    reversal: z.optional(z.never()),
    reversalUnavailableReason: z.optional(z.never()),
    started: z.optional(SessionStartSettingV1Schema),
    effective: z.strictObject({
      status: z.enum(['available', 'repair_required', 'unavailable']),
      source: OperationIdSchema,
      value: z.optional(SettingsDeclarationValueV1Schema),
      failure: z.optional(ActionExecuteFailureSchema),
      groupConflict: z.boolean(),
      lock: z.nullable(z.strictObject({ organization: z.string(), supportUrl: z.optional(z.string()) })),
    }),
  });
  return z.union([
    z.extend(basis, { value: SettingsDeclarationValueV1Schema }),
    z.extend(basis, { unset: z.literal(true) }),
    z.extend(basis, { unreadable: z.literal(true) }),
  ]);
});
export const SettingsDeclarationActionInputSchemasV1 = {
  'settings.list': z.strictObject({ pageId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    query: z.optional(z.string().check(z.trim(), z.minLength(1))),
    maxBytes: z.optional(z.number().check(z.int(), z.positive())),
    cursor: z.optional(z.number().check(z.int(), z.nonnegative())) }),
  'settings.get': SettingsDeclarationGetInputV1Schema,
  'settings.set': z.strictObject({ anchor: AnchorSchema, key: z.optional(SettingKeySchema), value: SettingsDeclarationValueV1Schema, target: z.optional(SettingsDeclarationTargetV1Schema),
    expectedSettingsVersion: z.optional(SettingsVersionSchema), expectedRevision: z.optional(ProjectAccountRowExpectedRevisionV1Schema),
    reversal: z.optional(SettingReversalInputSchema) }),
  'settings.reset': z.strictObject({ anchor: AnchorSchema, key: z.optional(SettingKeySchema), target: z.optional(SettingsDeclarationTargetV1Schema),
    expected: z.optional(SettingsDeclarationResetExpectedV1Schema), expectedRevision: z.optional(ProjectAccountRowExpectedRevisionV1Schema) }),
  [SETTINGS_INVOKE_ACTION_ID_V1]: z.strictObject({ anchor: AnchorSchema, input: z.optional(SettingsDeclarationOperationInputV1Schema), target: z.optional(SettingsDeclarationTargetV1Schema) }),
} as const;
export const SettingsDeclarationActionOutputSchemasV1 = {
  'settings.list': z.strictObject({ items: z.array(SettingsDeclarationDescriptorV1Schema),
    total: z.optional(z.number().check(z.int(), z.nonnegative())),
    nextCursor: z.optional(z.number().check(z.int(), z.nonnegative())) }),
  'settings.get': z.union([LeveledSettingResultSchema, lazyZodSchema(() => z.extend(ValueResultSchema, { settingsVersion: z.optional(SettingsVersionSchema) })),
    lazyZodSchema(() => z.extend(UnsetResultSchema, { settingsVersion: z.optional(SettingsVersionSchema) }))]),
  'settings.set': z.union([
    LeveledSettingResultSchema,
    lazyZodSchema(() => z.extend(ValueResultSchema, { settingsVersion: z.optional(SettingsVersionSchema),
      reversal: z.optional(SettingsDeclarationMutationReversalV1Schema), reversalUnavailableReason: z.optional(z.literal('no_change')) })),
    lazyZodSchema(() => z.extend(UnsetResultSchema, { settingsVersion: z.optional(SettingsVersionSchema),
      reversal: z.optional(SettingsDeclarationMutationReversalV1Schema), reversalUnavailableReason: z.optional(z.literal('no_change')) })),
  ]),
  'settings.reset': z.union([LeveledSettingResultSchema, ValueResultSchema, UnsetResultSchema]),
  [SETTINGS_INVOKE_ACTION_ID_V1]: z.strictObject({
    anchor: AnchorSchema,
    status: z.enum(['completed', 'cancelled', 'unavailable', 'interaction_opened']),
    reason: z.optional(z.string().check(z.minLength(1))),
    value: z.optional(StrictJsonValueSchema),
  }),
} as const;
export type SettingsDeclarationDescriptorV1 = z.infer<typeof SettingsDeclarationDescriptorV1Schema>;
