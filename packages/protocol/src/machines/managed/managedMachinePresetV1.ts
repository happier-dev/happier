import { ManagedMachinePresetOwnerV1Schema, ManagedMachinePresetLimitV1Schema, WorkflowRunEndEffectV1Schema, createManagedMachinePresetV1BaseShape, createManagedMachinePresetV1BaseSchema } from './managedMachinePresetStructureV1.js';
export { ManagedMachinePresetOwnerV1Schema, ManagedMachinePresetLimitV1Schema, WorkflowRunEndEffectV1Schema, createManagedMachinePresetV1BaseShape, createManagedMachinePresetV1BaseSchema, ManagedMachinePresetV1BaseSchema } from './managedMachinePresetStructureV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { ManagedMachinePresetRevisionInputV1Schema } from './managedMachinePresetRevisionV1.js';
export { ManagedMachinePresetRevisionInputV1Schema } from './managedMachinePresetRevisionV1.js';
import * as mini from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createAnswerReadSchema, createStoredReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { PluginJsonValueV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { ManagedRefusalCodeV1Schema } from './managedRefusalCodeV1.js';
import { ManagedControllerV1Schema, ManagedControllerAccessV1Schema, ReusableRetentionV1Schema } from './managedMachineV1.js';
import { MachinePoolIdV1Schema } from '../pools/v1.js';
import { AccountEncryptionModeSchema } from '../../features/payload/capabilities/encryptionCapabilities.js';
import {
  SavedSecretResourceEnvelopeCensusRecipientV1Schema,
} from '../../account/settings/savedSecretCatalogV1.js';
import {
  ManagedMachinePresetStoredContentCarrierV1Schema,
  ManagedMachinePresetRecipientsV1Schema,
  ManagedMachinePresetRecipientEnvelopeV1Schema,
  projectAdmittedManagedMachinePresetForRecipientV1,
} from './managedMachinePresetContentCarrierV1.js';
import {
  createManagedMachinePresetStoredContentV1Schema,
  ManagedMachinePresetContentV1Schema,
} from './managedMachinePresetContentSchemaV1.js';
import { MachineSetupV1Schema } from './machineSetupV1.js';
import { SavedSecretReferenceRevisionV1Schema, SavedSecretReferenceV1Schema } from '../../profiles/secretReferenceOverlayV1.js';
export { MachineSetupV1Schema, MachineSetupV1ReadSchema, MachineSetupScriptV1Schema, mergeMachineSetupsV1, type MachineSetupV1, type MachineSetupScriptV1 } from './machineSetupV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));
const revision = () => z.number().check(z.int(), z.nonnegative());

/** Existing Account-change routing for saved preset content, including newly created records. */
export const MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'machine-presets' as const;
export const MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1 = '/v1/machines/presets/recipient-census' as const;
export const MACHINE_PRESET_OWED_RECIPIENT_CENSUS_PATH_V1 = `${MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1}/owed` as const;


/** Server computes the current Team audience/readiness; an existing preset binds mode to its stored author. */
export const ManagedMachinePresetRecipientCensusInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    homeId: id(), presetId: z.optional(id()),
    owner: ManagedMachinePresetOwnerV1Schema,
    controller: z.optional(ManagedControllerV1Schema),
    controllerPoolId: z.optional(MachinePoolIdV1Schema),
  }),
  /** The retained snapshot's custodian rewraps its independent content key. */
  z.strictObject({ homeId: id(), managedId: id() }),
]));
export type ManagedMachinePresetRecipientCensusInputV1 = z.infer<
  typeof ManagedMachinePresetRecipientCensusInputV1Schema
>;
export const ManagedMachinePresetRecipientCensusResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('ready'),
    contentEncryptionMode: AccountEncryptionModeSchema,
    recipients: z.array(SavedSecretResourceEnvelopeCensusRecipientV1Schema),
  }),
  z.strictObject({ kind: z.literal('refused'), code: ManagedRefusalCodeV1Schema }),
]));
export type ManagedMachinePresetRecipientCensusResultV1 = z.infer<
  typeof ManagedMachinePresetRecipientCensusResultV1Schema
>;

/** The existing wrap set, the content its key must open first, and the CAS basis of the recipient-only update. */
export const ManagedMachinePresetOwedRecipientCensusesV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    homeId: id(),
    id: id(),
    expectedRevision: revision(),
    content: ManagedMachinePresetStoredContentCarrierV1Schema,
    recipients: ManagedMachinePresetRecipientsV1Schema,
    census: z.strictObject({
      kind: z.literal('ready'),
      contentEncryptionMode: z.literal('e2ee'),
      recipients: z.array(SavedSecretResourceEnvelopeCensusRecipientV1Schema),
    }),
  })),
}));
export type ManagedMachinePresetOwedRecipientCensusesV1 = z.infer<typeof ManagedMachinePresetOwedRecipientCensusesV1Schema>;

/** One caller-relative envelope is enough to open a personally owned preset. */
function managedMachinePresetMigrationRecipientProjectionShape() {
  return {
    contentEncryptionMode: AccountEncryptionModeSchema,
    content: ManagedMachinePresetStoredContentCarrierV1Schema,
    recipientEnvelope: z.nullable(ManagedMachinePresetRecipientEnvelopeV1Schema),
  };
}
function refineManagedMachinePresetMigrationRecipientProjection(
  value: Readonly<{ contentEncryptionMode: 'plain' | 'e2ee'; content: Readonly<{ t: 'plain' | 'encrypted' }>; recipientEnvelope: unknown | null }>,
  context: z.core.$RefinementCtx,
): void {
  if ((value.contentEncryptionMode === 'plain') !== (value.content.t === 'plain')) {
    context.addIssue({ code: 'custom', path: ['content'],
      message: 'Preset migration projection content must match its persisted mode' });
  }
  if ((value.contentEncryptionMode === 'plain') !== (value.recipientEnvelope === null)) {
    context.addIssue({ code: 'custom', path: ['recipientEnvelope'],
      message: 'Only E2EE preset migration content carries the owner envelope' });
  }
}
const ManagedMachinePresetMigrationReplacementV1Schema = lazyZodSchema(() => z.strictObject({
  content: ManagedMachinePresetStoredContentCarrierV1Schema,
  recipients: ManagedMachinePresetRecipientsV1Schema,
}));

const ManagedMachinePresetMigrationInventoryPresetV1Schema = lazyZodSchema(() => z.strictObject({
  presetId: id(),
  expectedRevision: revision(),
  ...managedMachinePresetMigrationRecipientProjectionShape(),
}).check(z.superRefine(refineManagedMachinePresetMigrationRecipientProjection)));

const ManagedMachinePresetMigrationInventorySnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  managedId: id(),
  presetId: id(),
  ...managedMachinePresetMigrationRecipientProjectionShape(),
}).check(z.superRefine(refineManagedMachinePresetMigrationRecipientProjection)));

/**
 * Captured server inventory for one Account's personally owned preset bodies
 * and the independently persisted admitted snapshots which reference them.
 * Team-owned source presets intentionally do not enter an Account-mode flip.
 */
export const ManagedMachinePresetAccountEncryptionMigrationInventoryV1Schema = lazyZodSchema(() => z.strictObject({
  presets: z.array(ManagedMachinePresetMigrationInventoryPresetV1Schema),
  snapshots: z.array(ManagedMachinePresetMigrationInventorySnapshotV1Schema),
}).check(z.superRefine((value, context) => {
  const presetIds = new Set<string>();
  value.presets.forEach((preset, index) => {
    if (presetIds.has(preset.presetId)) {
      context.addIssue({ code: 'custom', path: ['presets', index, 'presetId'],
        message: 'Account migration cannot inventory the same managed preset twice' });
    }
    presetIds.add(preset.presetId);
  });
  const managedIds = new Set<string>();
  value.snapshots.forEach((snapshot, index) => {
    if (managedIds.has(snapshot.managedId)) {
      context.addIssue({ code: 'custom', path: ['snapshots', index, 'managedId'],
        message: 'Account migration cannot inventory the same retained managed snapshot twice' });
    }
    managedIds.add(snapshot.managedId);
    if (!presetIds.has(snapshot.presetId)) {
      context.addIssue({ code: 'custom', path: ['snapshots', index, 'presetId'],
        message: 'A retained managed snapshot must belong to an inventoried personal preset' });
    }
  });
})));
export type ManagedMachinePresetAccountEncryptionMigrationInventoryV1 = Readonly<
  z.infer<typeof ManagedMachinePresetAccountEncryptionMigrationInventoryV1Schema>
>;

/**
 * Exact source-revision and retained-snapshot replacements for the Account
 * transition transaction. Snapshot content has no revision: controller reports
 * replace it without incrementing intentRevision, so the captured opaque tuple
 * itself is the currentness fence.
 */
export const AccountEncryptionMigrateManagedMachinePresetsDirectiveV1Schema = lazyZodSchema(() => z.strictObject({
  presets: z.array(z.strictObject({
    presetId: id(),
    expectedRevision: revision(),
    replacement: ManagedMachinePresetMigrationReplacementV1Schema,
  })),
  snapshots: z.array(z.strictObject({
    managedId: id(),
    presetId: id(),
    expectedContentEncryptionMode: AccountEncryptionModeSchema,
    expectedContent: ManagedMachinePresetStoredContentCarrierV1Schema,
    expectedRecipientEnvelope: z.nullable(ManagedMachinePresetRecipientEnvelopeV1Schema),
    replacement: ManagedMachinePresetMigrationReplacementV1Schema,
  })),
}).check(z.superRefine((value, context) => {
  const presetIds = new Set<string>();
  value.presets.forEach((preset, index) => {
    if (presetIds.has(preset.presetId)) {
      context.addIssue({ code: 'custom', path: ['presets', index, 'presetId'],
        message: 'Account migration cannot replace the same managed preset twice' });
    }
    presetIds.add(preset.presetId);
  });
  const managedIds = new Set<string>();
  value.snapshots.forEach((snapshot, index) => {
    if (managedIds.has(snapshot.managedId)) {
      context.addIssue({ code: 'custom', path: ['snapshots', index, 'managedId'],
        message: 'Account migration cannot replace the same retained managed snapshot twice' });
    }
    managedIds.add(snapshot.managedId);
    if (!presetIds.has(snapshot.presetId)) {
      context.addIssue({ code: 'custom', path: ['snapshots', index, 'presetId'],
        message: 'A retained managed snapshot replacement requires its source preset replacement' });
    }
    const expectedPlain = snapshot.expectedContentEncryptionMode === 'plain';
    if (expectedPlain !== (snapshot.expectedContent.t === 'plain')) {
      context.addIssue({ code: 'custom', path: ['snapshots', index, 'expectedContent'],
        message: 'Retained managed snapshot content must match its persisted mode' });
    }
    if (expectedPlain !== (snapshot.expectedRecipientEnvelope === null)) {
      context.addIssue({ code: 'custom', path: ['snapshots', index, 'expectedRecipientEnvelope'],
        message: 'Only an E2EE retained snapshot carries the owner envelope' });
    }
  });
})));
export type AccountEncryptionMigrateManagedMachinePresetsDirectiveV1 = Readonly<
  z.infer<typeof AccountEncryptionMigrateManagedMachinePresetsDirectiveV1Schema>
>;
/** Preset persistence is opaque: refine only its mode tag and public structural relationships. */
function hasValidPresetParts(preset: { controller?: unknown; controllerPoolId?: unknown;
  content?: unknown; contentEncryptionMode?: unknown; teamAcquireDelegated?: boolean }): boolean {
  const content = preset.content;
  if (content === undefined || typeof content !== 'object' || content === null || !('t' in content)) return false;
  const tag = (content as { t?: unknown }).t;
  if ((tag === 'plain' && preset.contentEncryptionMode !== 'plain')
    || (tag === 'encrypted' && preset.contentEncryptionMode !== 'e2ee')) return false;
  return (!(preset.controller !== undefined && preset.controllerPoolId !== undefined))
    && (!preset.teamAcquireDelegated
      || preset.controller !== undefined || preset.controllerPoolId !== undefined);
}

export function createManagedMachinePresetV1Schema<Choices extends z.core.$ZodType>(choices: Choices) {
  return createManagedMachinePresetV1BaseSchema(choices).check(z.refine(hasValidPresetParts,
    { message: 'A Preset requires complete creation or setup.' }));
}

/**
 * Client-side persisted reader composes the private-content reader for legacy
 * normalization. Server storage/admission uses the opaque base/refined schemas above.
 */
function createManagedMachinePresetV1ReadSchema<Choices extends z.core.$ZodType>(choices: Choices) {
  return z.strictObject({
    ...createManagedMachinePresetV1BaseShape(choices),
    content: createStoredReadSchema(createManagedMachinePresetStoredContentV1Schema(choices)),
  }).check(z.refine(hasValidPresetParts, { message: 'A Preset requires complete creation or setup.' }));
}

/** Transport validates the envelope; save/use additionally validate the selected contribution. */
export const ManagedMachinePresetV1Schema = lazyZodSchema(() => createManagedMachinePresetV1Schema(PluginJsonValueV2Schema));
export const ManagedMachinePresetV1ReadSchema = lazyZodSchema(() =>
  createManagedMachinePresetV1ReadSchema(PluginJsonValueV2Schema));
export type ManagedMachinePresetV1 = z.infer<typeof ManagedMachinePresetV1Schema>;

/** Home has admitted the row. Select only the viewer's delivered Account envelope. */
export const MACHINE_PRESET_TEAM_KEY_PENDING = 'team_preset_key_pending';
export function selectAdmittedMachinePresetReadProjectionV1(
  preset: Pick<ManagedMachinePresetV1, 'owner' | 'contentEncryptionMode' | 'content' | 'recipients'>,
  recipientAccountId: string,
) {
  const projection = projectAdmittedManagedMachinePresetForRecipientV1({ ...preset, recipientAccountId });
  return preset.contentEncryptionMode === 'e2ee' && preset.owner.kind === 'team' && projection.recipientEnvelope === null
    ? MACHINE_PRESET_TEAM_KEY_PENDING : projection;
}
/** Exact acquisition routing is ephemeral; saved Presets never expose controller custody. */
export const MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 = '/v1/machines/presets/resolve-acquire';
export const ManagedMachinePresetAcquireRoutingInputV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: id(), id: id(), revision: revision(), controller: ManagedControllerV1Schema,
}));
export type ManagedMachinePresetAcquireRoutingInputV1 = z.infer<typeof ManagedMachinePresetAcquireRoutingInputV1Schema>;
export const ManagedMachinePresetAcquireRoutingResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('resolved'), controller: ManagedControllerV1Schema, controllerAccess: ManagedControllerAccessV1Schema }),
  z.strictObject({ kind: z.literal('refused'), code: ManagedRefusalCodeV1Schema }),
]));
export type ManagedMachinePresetAcquireRoutingResultV1 = z.infer<typeof ManagedMachinePresetAcquireRoutingResultV1Schema>;

/** Structural selection retained by the initiating host until controller/Pool binding. */
export type ManagedMachinePresetAcquireOriginV1 = Pick<ManagedMachinePresetV1,
  'id' | 'homeId' | 'revision' | 'controller' | 'controllerPoolId' | 'retention' | 'wakeOnAcceptedMessage' | 'teamAcquireDelegated'> & Readonly<{
    /** The Home creates from this Preset itself; the device that asks makes nothing. */
    homeCreates?: true;
  }>;

export const ManagedMachinePresetCreateInputV1Schema = lazyZodSchema(() => z.omit(
  createManagedMachinePresetV1BaseSchema(PluginJsonValueV2Schema), { revision: true, archivedAt: true, sharedWithTeamScope: true },
).check(z.refine(hasValidPresetParts, { message: 'A Preset requires complete creation or setup.' })));
export const ManagedMachinePresetGetInputV1Schema = lazyZodSchema(() => z.strictObject({ homeId: id(), id: id() }));
/** One page of a full preset list. */
export const MANAGED_MACHINE_PRESET_PAGE_SIZE_V1 = 50;
export const ManagedMachinePresetListInputV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: id(), owner: z.optional(ManagedMachinePresetOwnerV1Schema),
  sharedWithTeamId: z.optional(id()),
  projection: z.optional(z.enum(['revisions', 'count'])),
  /** Exact attached-preset header demand; authorization remains access-scoped. */
  ids: z.optional(z.array(id())),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(MANAGED_MACHINE_PRESET_PAGE_SIZE_V1))),
  includeArchived: z.optional(z.boolean()), cursor: z.optional(id()),
}).check(z.refine(input => input.limit === undefined || input.projection === undefined,
  { message: 'A preset page limit requires a full-list request' }))
  .check(z.refine(input => input.ids === undefined || input.projection === 'revisions',
    { message: 'Preset ids filter the revision projection' }))
  .check(z.refine(input => input.projection !== 'count' || input.cursor === undefined,
    { message: 'A preset count covers the entire collection' })));
export const ManagedMachinePresetUpdateInputV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: id(), id: id(), expectedRevision: revision(),
  patch: z.strictObject({
    configurationRevision: z.optional(revision()),
    setupRevision: z.optional(revision()),
    contentEncryptionMode: z.optional(AccountEncryptionModeSchema),
    content: mini.optional(mini.nullable(ManagedMachinePresetStoredContentCarrierV1Schema)),
    recipients: mini.optional(ManagedMachinePresetRecipientsV1Schema),
    controller: mini.optional(mini.nullable(ManagedControllerV1Schema)),
    controllerPoolId: mini.optional(mini.nullable(MachinePoolIdV1Schema)),
    retention: mini.optional(mini.nullable(ReusableRetentionV1Schema)),
    stopWhenQuiet: z.optional(z.nullable(z.boolean())),
    workflowRunEndEffect: z.optional(z.nullable(WorkflowRunEndEffectV1Schema)),
    wakeOnAcceptedMessage: z.optional(z.nullable(z.boolean())),
    teamAcquireDelegated: z.optional(z.boolean()),
    simultaneousLimit: z.optional(z.nullable(ManagedMachinePresetLimitV1Schema)),
  }),
}));
export { ManagedRefusalCodeV1Schema as ManagedMachinePresetRefusalCodeV1Schema } from './managedRefusalCodeV1.js';
export const ManagedMachinePresetRefusedV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  kind: z.literal('refused'), code: ManagedRefusalCodeV1Schema,
})));
export const PresetMutationResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('saved'), preset: ManagedMachinePresetV1Schema,
    skippedRecipientAccountIds: z.optional(z.array(id()).check(z.minLength(1))) }),
  z.strictObject({ kind: z.literal('conflict'), currentRevision: revision() }),
  ManagedMachinePresetRefusedV1Schema,
])));
/**
 * The keyholding host's opening of one E2EE preset for its admitted requester.
 * The server never returns this: it sees only the sealed carrier in `preset`.
 */
export const ManagedMachinePresetOpenedContentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('opened'), presetId: id(), content: exactAnswerPart(ManagedMachinePresetContentV1Schema) }),
  z.strictObject({ kind: z.literal('unavailable'), presetId: id(),
    code: z.union([ManagedRefusalCodeV1Schema, z.literal(MACHINE_PRESET_TEAM_KEY_PENDING)]) }),
]));
export type ManagedMachinePresetOpenedContentV1 = z.infer<typeof ManagedMachinePresetOpenedContentV1Schema>;
export const ManagedMachinePresetGetResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('found'), preset: ManagedMachinePresetV1Schema,
    opened: z.optional(ManagedMachinePresetOpenedContentV1Schema) }),
  ManagedMachinePresetRefusedV1Schema,
])));
/** Public counters for attached-copy notices; no private content or recipients. */
export const ManagedMachinePresetRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  id: id(), homeId: id(), revision: revision(), setupRevision: revision(),
  archivedAt: z.optional(z.number().check(z.nonnegative())),
}));
export type ManagedMachinePresetRevisionV1 = z.infer<typeof ManagedMachinePresetRevisionV1Schema>;

/** The selected Preset revision and its setup carried to a new Restricted computer. */
export const ManagedMachinePrivateCreationSetupV1Schema = lazyZodSchema(() => z.strictObject({
  preset: z.pick(ManagedMachinePresetRevisionV1Schema, { id: true, revision: true, setupRevision: true }),
  setup: MachineSetupV1Schema,
}));
export type ManagedMachinePrivateCreationSetupV1 = z.infer<typeof ManagedMachinePrivateCreationSetupV1Schema>;

/** Values selected for Setup scripts travel only inside the foreground Restricted spawn. */
export const ManagedMachineForegroundCreationSetupV1Schema = lazyZodSchema(() => z.extend(ManagedMachinePrivateCreationSetupV1Schema, {
  savedSecrets: z.optional(z.array(z.strictObject({
    ref: SavedSecretReferenceV1Schema.shape.ref,
    revision: SavedSecretReferenceRevisionV1Schema,
    value: z.string(),
  }).check(z.refine(({ ref, revision }) => SavedSecretReferenceV1Schema.safeParse({ ref, revision }).success,
    'Setup requires an exact shared Saved Secret revision')))),
}));
export type ManagedMachineForegroundCreationSetupV1 = z.infer<typeof ManagedMachineForegroundCreationSetupV1Schema>;
export const ManagedMachinePresetListResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('listed'), presets: z.array(ManagedMachinePresetV1Schema), cursor: z.optional(id()),
    opened: z.optional(z.array(ManagedMachinePresetOpenedContentV1Schema)) }),
  z.strictObject({ kind: z.literal('revisions'), presets: z.array(ManagedMachinePresetRevisionV1Schema), cursor: z.optional(id()) }),
  z.strictObject({ kind: z.literal('count'), count: z.number().check(z.int(), z.nonnegative()) }),
  z.strictObject({ kind: z.literal('refused'), code: z.union([
    ManagedRefusalCodeV1Schema, z.literal('team_authentication_required'), z.literal('team_authentication_unavailable'),
  ]) }),
])));
export type ManagedMachinePresetCreateInputV1 = z.infer<typeof ManagedMachinePresetCreateInputV1Schema>;
export type ManagedMachinePresetUpdateInputV1 = z.infer<typeof ManagedMachinePresetUpdateInputV1Schema>;
export type ManagedMachinePresetGetInputV1 = z.infer<typeof ManagedMachinePresetGetInputV1Schema>;
export type ManagedMachinePresetListInputV1 = z.infer<typeof ManagedMachinePresetListInputV1Schema>;
export type ManagedMachinePresetRevisionInputV1 = z.infer<typeof ManagedMachinePresetRevisionInputV1Schema>;
export type PresetMutationResultV1 = z.infer<typeof PresetMutationResultV1Schema>;
export type ManagedMachinePresetGetResultV1 = z.infer<typeof ManagedMachinePresetGetResultV1Schema>;
export type ManagedMachinePresetListResultV1 = z.infer<typeof ManagedMachinePresetListResultV1Schema>;
