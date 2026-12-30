import { PERSONAL_SAVED_SECRET_ACTION_IDS_V1, VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1 } from './personalSavedSecretActionIdsV1.js';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1, SharedSavedSecretReferenceSelectionV1Schema } from './savedSecretReferenceV1.js';
export { PERSONAL_SAVED_SECRET_ACTION_IDS_V1 } from './personalSavedSecretActionIdsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { AccountSettingsSavedSecretReferenceSchema, type AccountSettingsSavedSecretReference } from './savedSecretReferenceV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { AccountEncryptionModeSchema } from '../../features/payload/capabilities/encryptionCapabilities.js';
import { isRpcError } from '../../rpc/errors.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { SavedSecretRecipientPreparationV1Schema } from './savedSecretResourceActionsV1.js';
import type { SavedSecretStorageRefusalV1 } from './savedSecretResourceContentV1.js';
import { SavedSecretResourceSourceV1Schema, SavedSecretExternalSourceV1Schema, type SavedSecretExternalSourceV1 } from './savedSecretResourceContentSchemaV1.js';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '../../plugins/contributionIdentity.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SAVED_SECRET_NAME_MAX_LENGTH, SavedSecretSchema } from '../../profiles/backendProfileSchema.js';
import { PluginSecretSourceContributionV1Schema, PluginSecretSourceFieldV1Schema, PluginSecretSourceListRequestV1Schema, PluginSecretSourceListResultV1Schema, PluginSecretSourceStoreResultV1Schema, PluginSecretSourceVerifyRequestV1Schema, PluginSecretSourceVerifyResultV1Schema, type PluginSecretSourceFieldV1, type PluginSecretSourceContributionV1, type PluginSecretSourceVerifyRequestV1, type PluginSecretSourceVerifyResultV1 } from '../../plugins/contributions/secretSources.js';
export type PersonalSavedSecretActionIdV1 = typeof PERSONAL_SAVED_SECRET_ACTION_IDS_V1[number];
const identity = () => z.string().check(z.minLength(1));
const name = () => z.string().check(z.trim(), z.minLength(1), z.maxLength(SAVED_SECRET_NAME_MAX_LENGTH));
const kind = () => SavedSecretSchema.shape.kind._zod.def.innerType;
/** One field's name, as a linked secret carries it: its item, then the field unless the item is the secret itself. */
export function savedSecretVaultFieldName(field: PluginSecretSourceFieldV1): string {
  const item = field.item.title || field.item.id;
  const name = field.field.title || field.field.id;
  return name === item ? item : `${item} / ${name}`;
}
/** Native kinds remain metadata; only established Saved Secret kinds select scalar behavior. */
export function selectSavedSecretVaultLinkFieldsV1(fields: readonly PluginSecretSourceFieldV1[], itemIds?: readonly string[]) {
  if (!itemIds) return fields;
  const selected = new Set(itemIds);
  const matching = fields.filter(field => selected.has(field.item.id));
  for (const field of matching) selected.delete(field.item.id);
  return selected.size === 0 ? matching : null;
}

export function createSavedSecretVaultLinkDraftV1(contribution: PluginContributionIdentityV1, field: PluginSecretSourceFieldV1) {
  const parsedKind = kind().safeParse(field.field.kind);
  return { name: savedSecretVaultFieldName(field).trim().slice(0, SAVED_SECRET_NAME_MAX_LENGTH),
    kind: parsedKind.success ? parsedKind.data : 'other' as const,
    source: { kind: 'external' as const, contribution, account: field.account, reference: field.reference,
      metadata: { vault: field.vault, item: field.item, field: field.field } } };
}
// These established Action field names carry the private resource's revision,
// an opaque concurrency token, rather than an invented wall-clock timestamp.
const revision = () => z.number().check(z.int(), z.positive());
/** Who can read a secret after an update, as the caller names it. */
const PERSONAL_SAVED_SECRET_STORAGE_MODES_V1 = { home_managed: 'plain', encrypted: 'e2ee' } as const;
export type PersonalSavedSecretStorageV1 = keyof typeof PERSONAL_SAVED_SECRET_STORAGE_MODES_V1;
/** The storage part of an admitted update: the named form, and the refusals only this Action has. */
export function resolvePersonalSavedSecretStorageV1(storage: PersonalSavedSecretStorageV1 | undefined) {
  return { refuseStorage: refuseSavedSecretStorageV1, ...(storage ? { toMode: PERSONAL_SAVED_SECRET_STORAGE_MODES_V1[storage] } : {}) };
}
const SAVED_SECRET_STORAGE_REFUSALS_V1: Readonly<Record<SavedSecretStorageRefusalV1, string>> = {
  saved_secret_storage_choice_required: 'This key is Home-managed. Say how to keep the new value: storage "home_managed" (the Home can use it, schedules go on) or storage "encrypted" (only the person\'s devices and the people they share it with can read it, and work on the Home that uses it stops).',
  saved_secret_encrypted: 'This key is encrypted. Only its owner can make it Home-managed, on the Secrets page.',
};
export function isSavedSecretStorageRefusalV1(code: string | undefined): code is SavedSecretStorageRefusalV1 {
  return code !== undefined && Object.hasOwn(SAVED_SECRET_STORAGE_REFUSALS_V1, code);
}
export function refuseSavedSecretStorageV1(reason: SavedSecretStorageRefusalV1): never {
  throw createActionExecuteFailureError({ ok: false, errorCode: reason, effectAttempted: false, error: SAVED_SECRET_STORAGE_REFUSALS_V1[reason] });
}
const vaultFields = () => ({ contribution: asProtocolZod(PluginContributionIdentityV1Schema), account: identity(), machineId: z.optional(identity()) });
export const SavedSecretVaultTargetV1Schema = lazyZodSchema(() => z.strictObject({ ...vaultFields(), vaultId: identity() }));
export const SavedSecretVaultQueryV1Schema = lazyZodSchema(() => z.strictObject({
  contribution: asProtocolZod(PluginContributionIdentityV1Schema), machineId: z.optional(identity()),
  ...PluginSecretSourceListRequestV1Schema.shape,
}));
export type SavedSecretVaultTargetV1 = z.infer<typeof SavedSecretVaultTargetV1Schema>;
export type SavedSecretVaultQueryV1 = z.infer<typeof SavedSecretVaultQueryV1Schema>;
const namedSource = () => ({ contribution: asProtocolZod(PluginContributionIdentityV1Schema),
  account: identity(), vaultId: z.optional(identity()) });
export const SavedSecretSourceVerifyInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: identity(),
  subject: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('saved'), secretId: identity(), revision: revision() }),
    z.strictObject({ kind: z.literal('source'), ...namedSource() }),
  ]),
}));
export type SavedSecretSourceVerifyInputV1 = z.infer<typeof SavedSecretSourceVerifyInputV1Schema>;
export type SavedSecretSourceVerifyTargetV1 = Readonly<PluginSecretSourceVerifyRequestV1 & { contribution: PluginContributionIdentityV1 }>;

/** Linked reference parsing is native to the source, including for links without browse metadata. */
export function selectSavedSecretSourceForVerification(source: SavedSecretExternalSourceV1): SavedSecretSourceVerifyTargetV1 {
  return { contribution: source.contribution, account: source.account, reference: source.reference };
}

export const SavedSecretVaultInvocationV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('list'), source: z.omit(SavedSecretVaultQueryV1Schema, { machineId: true }), accountEncryptionMode: AccountEncryptionModeSchema }),
  z.strictObject({ operation: z.literal('store'), target: z.omit(SavedSecretVaultTargetV1Schema, { machineId: true }), title: name(), value: identity(), accountEncryptionMode: AccountEncryptionModeSchema }),
  z.strictObject({ operation: z.literal('verify'), source: z.strictObject({
    contribution: asProtocolZod(PluginContributionIdentityV1Schema), ...PluginSecretSourceVerifyRequestV1Schema.shape,
  }).check(z.refine(({ contribution: _contribution, ...request }) => PluginSecretSourceVerifyRequestV1Schema.safeParse(request).success)),
    accountEncryptionMode: AccountEncryptionModeSchema }),
]));
export const SavedSecretVaultInvocationResultV1Schema = lazyZodSchema(() => z.union([
  PluginSecretSourceListResultV1Schema, PluginSecretSourceStoreResultV1Schema, PluginSecretSourceVerifyResultV1Schema,
]));
export type SavedSecretVaultInvocationV1 = z.infer<typeof SavedSecretVaultInvocationV1Schema>;
export type SavedSecretVaultInvocationResultV1 = z.infer<typeof SavedSecretVaultInvocationResultV1Schema>;
const linkedSecret = () => z.strictObject({ secretId: identity(), secretRef: identity() });
/** Composable fields; create admission below owns the cross-field constraints. */
export const PersonalSavedSecretCreateInputObjectV1Schema = lazyZodSchema(() => z.strictObject({
  name: name(), kind: z.optional(kind()), value: z.optional(identity()),
  source: z.optional(SavedSecretResourceSourceV1Schema),
  storeIn: z.optional(SavedSecretVaultTargetV1Schema),
}));
export const PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1 = {
  'secrets.list': lazyZodSchema(() => z.strictObject({ source: z.optional(SavedSecretVaultQueryV1Schema), secretId: z.optional(identity()) })),
  'secrets.usedBy': lazyZodSchema(() => z.strictObject({ ref: SharedSavedSecretReferenceSelectionV1Schema.shape.ref })),
  [VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1]: SavedSecretSourceVerifyInputV1Schema,
  'secrets.create': lazyZodSchema(() => PersonalSavedSecretCreateInputObjectV1Schema.check(
      z.superRefine((input, context) => {
        if (input.value === undefined && input.source === undefined) {
          context.addIssue({ code: 'invalid_type', expected: 'string', path: ['value'] });
        } else if (input.value !== undefined && input.source !== undefined) {
          context.addIssue({ code: 'custom', message: 'Expected one secret value or source' });
        }
        if (input.storeIn !== undefined && input.source !== undefined) {
          context.addIssue({ code: 'custom', message: 'Store requires a secret value' });
        }
      }),
      z.refine(input => input.source?.kind !== 'passkey' || input.kind === undefined || input.kind === 'other', 'Passkeys use the other secret kind'))),
  'secrets.update': lazyZodSchema(() => z.strictObject({ secretId: identity(), name: z.optional(name()), value: z.optional(identity()),
    source: z.optional(SavedSecretExternalSourceV1Schema), storage: z.optional(z.enum(['home_managed', 'encrypted'])),
    expectedUpdatedAt: revision() }).check(z.refine(input => input.value === undefined || input.source === undefined, 'Expected one secret value or source'))),
  'secrets.delete': lazyZodSchema(() => z.strictObject({ secretId: identity(), expectedUpdatedAt: revision(),
    confirmedUnreadableReferences: z.optional(z.boolean()) })),
  'secrets.link': lazyZodSchema(() => z.strictObject({ source: z.omit(SavedSecretVaultQueryV1Schema, { vaultsOnly: true }), itemIds: z.optional(z.array(identity())) })),
  'secrets.export': lazyZodSchema(() => z.strictObject({ target: SavedSecretVaultTargetV1Schema,
    secrets: z.array(z.strictObject({ secretId: identity(), expectedUpdatedAt: revision() })).check(z.minLength(1)) })),
};
/** A completed store can be linked even when the subsequent Happier write fails. */
export const SavedSecretVaultStoreContinuationV1Schema = lazyZodSchema(() => z.strictObject({
  storedSource: SavedSecretExternalSourceV1Schema,
}));
export const PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 = {
  'secrets.usedBy': lazyZodSchema(() => z.strictObject({ references: z.nullable(z.array(AccountSettingsSavedSecretReferenceSchema)) })),
  [VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1]: PluginSecretSourceVerifyResultV1Schema,
  'secrets.list': lazyZodSchema(() => z.strictObject({ secrets: z.array(z.strictObject({ secretId: identity(), name: name(), kind: kind(),
    secretRef: z.optional(SharedSavedSecretReferenceSelectionV1Schema.shape.ref),
    updatedAt: revision(), source: z.optional(SavedSecretExternalSourceV1Schema) })), sources: z.optional(z.array(z.strictObject({
      contribution: asProtocolZod(PluginContributionIdentityV1Schema), title: identity(),
      capabilities: PluginSecretSourceContributionV1Schema.shape.capabilities,
    }))), fields: z.optional(z.array(PluginSecretSourceFieldV1Schema)),
    vaults: z.optional(z.array(PluginSecretSourceFieldV1Schema.shape.vault)),
    usedBy: z.optional(z.nullable(z.array(AccountSettingsSavedSecretReferenceSchema))),
    /** Secrets that aren't in `secrets` because this host can't open them. */
    older: z.optional(z.array(z.strictObject({ secretId: identity(), name: z.string(), status: z.literal('unreadable') }))) })),
  'secrets.create': lazyZodSchema(() => z.strictObject({ secretId: identity(), secretRef: identity() })),
  'secrets.update': lazyZodSchema(() => z.strictObject({ secretId: identity(), updatedAt: revision(), preparation: z.optional(SavedSecretRecipientPreparationV1Schema) })),
  'secrets.delete': lazyZodSchema(() => z.strictObject({ deleted: z.literal(true) })),
  'secrets.link': lazyZodSchema(() => z.strictObject({ secrets: z.array(linkedSecret()) })),
  'secrets.export': lazyZodSchema(() => z.strictObject({ results: z.array(z.discriminatedUnion('status', [
    z.strictObject({ ...linkedSecret().shape, status: z.literal('exported'), updatedAt: revision(), preparation: z.optional(SavedSecretRecipientPreparationV1Schema) }),
    z.strictObject({ ...linkedSecret().shape, status: z.literal('failed'), code: identity(), storedSource: z.optional(SavedSecretVaultStoreContinuationV1Schema.shape.storedSource), repair: z.optional(z.enum(['install', 'unlock', 'configure', 'retry'])) }),
  ])) })),
};

export type PersonalSavedSecretMetadataV1 = Readonly<{ secretId: string; name: string; kind: z.infer<ReturnType<typeof kind>>; revision: number; source?: SavedSecretExternalSourceV1 }>;
/** Hosts adapt the incumbent private-resource writer, never a Settings writer. */
export type PersonalSavedSecretActionPortV1 = Readonly<{
  /** Without a name: the secret exists, but this host can't open it. */
  list(secretId?: string): Promise<readonly (PersonalSavedSecretMetadataV1 | Readonly<{ secretId: string; name: null }>)[]>;
  /** One selected secret; null means the host does not hold complete census coverage. */
  usedBy?(secretId: string): Promise<readonly AccountSettingsSavedSecretReference[] | null>;
  sources?(): readonly Readonly<{ contribution: PluginContributionIdentityV1; title: string; capabilities?: PluginSecretSourceContributionV1['capabilities'] }>[];
  browse?(input: SavedSecretVaultQueryV1): Promise<Pick<Extract<z.infer<typeof PluginSecretSourceListResultV1Schema>, { ok: true }>, 'fields' | 'vaults'>>;
  verify?(input: SavedSecretSourceVerifyInputV1): Promise<PluginSecretSourceVerifyResultV1>;
  link?(input: z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.link']>): Promise<z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.link']>>;
  export?(input: z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.export']>): Promise<z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.export']>>;
  create(input: z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.create']>): Promise<Readonly<{ secretId: string; secretRef: string }>>;
  update(input: z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.update']>): Promise<Readonly<{ revision: number; preparation?: Readonly<{ status: 'pending' }> }>>;
  delete(input: z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.delete']>): Promise<void>;
}>;
export function createPersonalSavedSecretActionExecuteV1(port: PersonalSavedSecretActionPortV1) {
  return async (actionId: PersonalSavedSecretActionIdV1, raw: unknown): Promise<unknown> => {
    try {
    switch (actionId) {
      case VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1: {
        const input = SavedSecretSourceVerifyInputV1Schema.parse(raw);
        return PluginSecretSourceVerifyResultV1Schema.parse(await port.verify?.(input) ?? { ok: false, code: 'unsupported' });
      }
      case 'secrets.usedBy': {
        const input = PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw);
        const reference = parseSavedSecretRefV1(input.ref);
        const secretId = reference.kind === 'shared_resource' ? reference.resourceId : reference.personalId;
        return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse({ references: await port.usedBy?.(secretId) ?? null });
      }
      case 'secrets.list': {
        const input = PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw);
        if (input.source && !port.browse) throw createActionExecuteFailureError({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action', effectAttempted: false });
        // A vault read asks for the vault's items only; the person's own secrets stay closed.
        const listed = (input.source && !input.secretId ? [] : await port.list(input.secretId)).filter(secret => input.secretId === undefined || secret.secretId === input.secretId);
        const older = listed.flatMap(secret => secret.name === null
          ? [{ secretId: secret.secretId, name: '', status: 'unreadable' as const }] : []);
        return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse({ secrets: listed.flatMap(secret => {
          if (secret.name === null) return [];
          const { revision, ...shown } = secret;
          return [{ ...shown, secretRef: formatSharedSavedSecretRefV1(secret.secretId), updatedAt: revision }];
        }),
          ...(input.secretId ? { usedBy: await port.usedBy?.(input.secretId) ?? null } : {}),
          ...(older.length ? { older } : {}),
          ...(port.sources ? { sources: port.sources() } : {}), ...(input.source ? await port.browse!(input.source) : {}) });
      }
      case 'secrets.link':
      case 'secrets.export': {
        const execute = port[actionId === 'secrets.link' ? 'link' : 'export'];
        if (!execute) throw createActionExecuteFailureError({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action', effectAttempted: false });
        if (actionId === 'secrets.link') return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(await port.link!(PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw)));
        return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(await port.export!(PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw)));
      }
      case 'secrets.create':
        return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(await port.create(PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw)));
      case 'secrets.update': {
        const input = PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw);
        if (input.name === undefined && input.value === undefined && input.source === undefined) throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_request', error: 'invalid_request', effectAttempted: false });
        const result = await port.update(input);
        return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse({ secretId: input.secretId, updatedAt: result.revision,
          ...(result.preparation ? { preparation: { status: result.preparation.status } } : {}) });
      }
      case 'secrets.delete':
        await port.delete(PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw));
        return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse({ deleted: true });
    }
    } catch (error) {
      // Preserve public failure carriers through the canonical classifier;
      // arbitrary private-resource exception details are not an Action contract.
      if (isRpcError(error) || error instanceof Error && 'code' in error && typeof error.code === 'string') {
        const { normalizeActionExecutorThrownError } = await import('../../actions/executor/resultProjection.js');
        return { ok: false, ...normalizeActionExecutorThrownError(error) };
      }
      throw error;
    }
  };
}
