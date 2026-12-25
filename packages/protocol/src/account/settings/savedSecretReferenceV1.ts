import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { SavedSecretCatalogEntryV1 } from './savedSecretCatalogV1.js';

const savedSecretReferenceOwner = z.enum(['profile', 'provider', 'voice', 'mcp', 'acp', 'plugin',
  'connectedAccountConfiguration', 'connectedAccountCredential', 'remoteHost', 'notificationChannel', 'registrySource', 'deploymentEnvironment', 'machinePreset', 'unknown']);
export type AccountSettingsSavedSecretReferenceOwner = z.infer<typeof savedSecretReferenceOwner>;

export const AccountSettingsSavedSecretReferenceSchema = z.strictObject({
  owner: savedSecretReferenceOwner,
  path: z.string(),
  /** Value-free identity supplied by the referencing resource's owner, never parsed from a path. */
  referrer: z.optional(z.strictObject({ kind: savedSecretReferenceOwner, id: z.string(), displayName: z.optional(z.string()) })),
  /** The secret can still be deleted: this use then ends. Every other use has to switch to another secret first. */
  endsOnDeletion: z.optional(z.literal(true)),
});
export type AccountSettingsSavedSecretReference = Readonly<z.infer<typeof AccountSettingsSavedSecretReferenceSchema>>;

/** Environment dependencies disclose usage only, never private Environment identities or binding names. */
export function projectSavedSecretUsedByV1(input: Readonly<{
  ref: string;
  references: readonly AccountSettingsSavedSecretReference[] | null;
  deploymentReferenceState?: SavedSecretCatalogEntryV1['deploymentReferenceState'];
}>): readonly AccountSettingsSavedSecretReference[] | null {
  if (input.references === null || parseSavedSecretRefV1(input.ref).kind === 'personal') return input.references;
  if (input.deploymentReferenceState === 'referenced') return [...input.references,
    { owner: 'deploymentEnvironment', path: 'deploymentEnvironments.bindings' }];
  return input.deploymentReferenceState === 'unreferenced' ? input.references : null;
}

export const SHARED_SAVED_SECRET_REF_V1_PREFIX = 'happier:shared-secret:v1:';

export type SavedSecretRefV1 =
  | Readonly<{ kind: 'personal'; personalId: string }>
  | Readonly<{ kind: 'shared_resource'; resourceId: string }>;

export const SAVED_SECRET_REF_MAX_LENGTH_V1 = 256;

/** Bare Saved Secret resource identity used by Home operations. */
export const SavedSecretResourceIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(128)));

function assertSharedSavedSecretResourceIdV1(resourceId: unknown): asserts resourceId is string {
  if (
    typeof resourceId !== 'string'
    || resourceId.length === 0
    || resourceId.trim() !== resourceId
    || /[\u0000-\u001f\u007f]/u.test(resourceId)
    || SHARED_SAVED_SECRET_REF_V1_PREFIX.length + resourceId.length
      > SAVED_SECRET_REF_MAX_LENGTH_V1
  ) {
    throw new Error('Shared SavedSecret resource id is invalid');
  }
}

export function parseSavedSecretRefV1(value: string): SavedSecretRefV1 {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('SavedSecret reference is invalid');
  }
  if (!value.startsWith(SHARED_SAVED_SECRET_REF_V1_PREFIX)) {
    // Personal ids predate the shared namespace and deliberately remain
    // opaque here. Collision migration happens before shared activation; the
    // pure codec must not retroactively narrow valid legacy personal ids.
    return Object.freeze({ kind: 'personal', personalId: value });
  }
  const resourceId = value.slice(SHARED_SAVED_SECRET_REF_V1_PREFIX.length);
  assertSharedSavedSecretResourceIdV1(resourceId);
  return Object.freeze({ kind: 'shared_resource', resourceId });
}

export function formatSharedSavedSecretRefV1(resourceId: string): string {
  assertSharedSavedSecretResourceIdV1(resourceId);
  return `${SHARED_SAVED_SECRET_REF_V1_PREFIX}${resourceId}`;
}

const SAVED_SECRET_ACTIVITY_ENTITY_PREFIX = 'saved-secret-activity:';
/** History wake identity is distinct from resource content/currentness identity. */
export function savedSecretDisclosureActivityEntityIdV1(resourceId: string): string {
  return `${SAVED_SECRET_ACTIVITY_ENTITY_PREFIX}${formatSharedSavedSecretRefV1(resourceId)}`;
}
export function readSavedSecretDisclosureActivityEntityIdV1(value: string): string | null {
  if (!value.startsWith(SAVED_SECRET_ACTIVITY_ENTITY_PREFIX)) return null;
  try {
    const ref = parseSavedSecretRefV1(value.slice(SAVED_SECRET_ACTIVITY_ENTITY_PREFIX.length));
    return ref.kind === 'shared_resource' ? ref.resourceId : null;
  } catch { return null; }
}

/** A settled picker carries identity only; pending person input is never a Saved Secret ref. */
export const SharedSavedSecretReferenceSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  ref: z.string().check(z.startsWith(SHARED_SAVED_SECRET_REF_V1_PREFIX),
    z.minLength(SHARED_SAVED_SECRET_REF_V1_PREFIX.length + 1),
    z.describe('Exact Saved Secret reference returned as secretRef by secrets.list or secrets.create; use it with the listed updatedAt as resourceRevision, not the bare secretId.'),
    z.refine(value => {
    try { return parseSavedSecretRefV1(value).kind === 'shared_resource'; } catch { return false; }
  })),
  resourceRevision: z.number().check(z.int(), z.positive()),
}));
export type SharedSavedSecretReferenceSelectionV1 = z.infer<typeof SharedSavedSecretReferenceSelectionV1Schema>;

/** Canonical carrier paths keep opaque ids and field names unambiguous. */
export function formatSavedSecretReferencePathSegmentV1(key: string): string {
  return /^[A-Za-z_$][\w$]*$/u.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
}

export function appendSavedSecretReferencePathV1(path: string, key: string): string {
  const segment = formatSavedSecretReferencePathSegmentV1(key);
  return path ? `${path}${segment}` : segment.startsWith('.') ? segment.slice(1) : segment;
}

/**
 * Identifiable reference carriers in original JSON, before stored projections
 * can discard additive fields. This does not authorize or rewrite a reference:
 * the domain census compares these paths with its known admitted bindings.
 */
export function listSavedSecretReferenceCarrierPathsV1(
  value: unknown,
  options: Readonly<{ secretId?: string; initialPath?: string;
    /** Also a picker's choice (`{ ref, resourceRevision }`), which recipe inputs hold under a name of the recipe's own. */
    selections?: true }> = {},
): readonly string[] {
  const paths = new Set<string>();
  const visit = (candidate: unknown, path: string, referenceContainer: boolean): void => {
    if (Array.isArray(candidate)) {
      candidate.forEach((entry, index) => visit(entry, `${path}[${index}]`, referenceContainer));
      return;
    }
    if (candidate === null || typeof candidate !== 'object') return;
    const record = candidate as Record<string, unknown>;
    const isSelection = options.selections === true && SharedSavedSecretReferenceSelectionV1Schema.safeParse(record).success;
    for (const [key, entry] of Object.entries(record)) {
      const childPath = appendSavedSecretReferencePathV1(path, key);
      const isReference = key === 'secretId' || key === 'savedSecretId' || key === 'secretRef'
        || key === 'bootstrapCredentialRef' || /(?:SecretId|SecretRef)$/u.test(key)
        || (key === 'ref' && (isSelection || record.t === 'savedSecret' || record.kind === 'savedSecret'));
      if (typeof entry === 'string' && (options.secretId === undefined || entry === options.secretId)
        && (referenceContainer || isReference)) {
        paths.add((key === 'savedSecretId' && record.t !== 'savedSecret') || (key === 'secretId' && record.t === 'savedSecret')
          ? path : childPath);
      }
      const isReferenceContainer = key === 'secretRefs' || key === 'secretBindings'
        || key === 'credentialBindings' || key.startsWith('secretBindingsBy');
      // Voice entry identity/source metadata is not a credential binding map.
      const childIsReferenceContainer = key === 'credentialBindings' && Array.isArray(entry)
        ? false : referenceContainer || isReferenceContainer;
      visit(entry, childPath, childIsReferenceContainer);
    }
  };
  visit(value, options.initialPath ?? '', false);
  return Object.freeze([...paths]);
}

/**
 * The Saved Secret owner's typed refusal of a reference at operation admission.
 * The CLI catalog owner classifies; carriers such as Provider errors only
 * transport the value unchanged.
 */
export const SavedSecretOperationAdmissionFailureReasonV1Schema = lazyZodSchema(() => z.enum([
  'reference_missing', 'reference_unavailable', 'reference_forbidden',
  'reference_deleted', 'reference_mode_incompatible', 'reference_repair_required',
  'reference_corrupt', 'reference_stale', 'reference_collision_migration_required',
]));
export type SavedSecretOperationAdmissionFailureReasonV1 = z.infer<typeof SavedSecretOperationAdmissionFailureReasonV1Schema>;
