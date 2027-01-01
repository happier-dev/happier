import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import {
  isForbiddenQualifiedConnectedAccountCredentialKey,
  QualifiedConnectedAccountCredentialKeyV1Schema,
} from './qualifiedConnectedAccountCredentialKeyV1.js';
import { parseSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';

function isStrictCredentialValues(
  value: unknown,
): value is Readonly<Record<string, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || isForbiddenQualifiedConnectedAccountCredentialKey(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      !descriptor
      || descriptor.enumerable !== true
      || !('value' in descriptor)
      || typeof descriptor.value !== 'string'
    ) {
      return false;
    }
  }
  return true;
}

/** Actions that carry these values publish them as the plain string map this check admits. */
function strictCredentialValuesSchema(message: string) {
  const schema = z.custom<Readonly<Record<string, string>>>(isStrictCredentialValues, { message });
  schema._zod.toJSONSchema = () => ({ type: 'object', additionalProperties: { type: 'string' } });
  return schema;
}

export const QualifiedConnectedAccountCredentialValuesV1Schema = lazyZodSchema(() => z.pipe(
  strictCredentialValuesSchema('Qualified Connected Account credentials must be strict plain string data'), z.record(
    QualifiedConnectedAccountCredentialKeyV1Schema,
    z.string().check(z.maxLength(500_000)),
  )).check(z.superRefine((values, context) => {
    const entries = Object.entries(values);
    if (entries.length > 64) {
      context.addIssue({
        code: "custom",
        message: 'Qualified Connected Account credentials exceed the 64-field limit',
      });
    }
    const totalCharacters = entries.reduce(
      (total, [key, value]) => total + key.length + value.length,
      0,
    );
    if (totalCharacters > 1_000_000) {
      context.addIssue({
        code: "custom",
        message: 'Qualified Connected Account credentials exceed the total size limit',
      });
    }
  })));

function isSharedSavedSecretResourceRef(value: string): boolean {
  try {
    return parseSavedSecretRefV1(value).kind === 'shared_resource';
  } catch {
    return false;
  }
}

/**
 * A declared secret credential field held by its one Saved Secret resource.
 * The credential stores only the reference; material resolves late through
 * the reader's Saved Secret catalog, so a rotation of that resource is what
 * every consumer reads next.
 */
const QualifiedConnectedAccountCredentialSecretRefsV1Schema = lazyZodSchema(() => z.pipe(
  strictCredentialValuesSchema('Qualified Connected Account secret references must be strict plain string data'), z.record(
    QualifiedConnectedAccountCredentialKeyV1Schema,
    z.string().check(z.refine(isSharedSavedSecretResourceRef, 'Expected a shared Saved Secret resource reference')),
  )).check(z.superRefine((refs, context) => {
    if (Object.keys(refs).length > 64) {
      context.addIssue({ code: 'custom', message: 'Qualified Connected Account secret references exceed the 64-field limit' });
    }
  })));

export const QualifiedConnectedAccountCredentialPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  values: QualifiedConnectedAccountCredentialValuesV1Schema,
  secretRefs: z.optional(QualifiedConnectedAccountCredentialSecretRefsV1Schema),
}).check(z.superRefine((payload, context) => {
  // One key has one custodian: inline bytes or a Saved Secret resource, never both.
  for (const key of Object.keys(payload.secretRefs ?? {})) {
    if (Object.hasOwn(payload.values, key)) {
      context.addIssue({ code: 'custom', path: ['secretRefs', key], message: 'A credential key cannot hold both inline bytes and a Saved Secret reference' });
    }
  }
})));

export type QualifiedConnectedAccountCredentialPayloadV1 = z.infer<
  typeof QualifiedConnectedAccountCredentialPayloadV1Schema
>;

/** Closed owner-issued causes; no credential, Account identity or payload text. */
export const QUALIFIED_CONNECTED_ACCOUNT_MATERIAL_FAILURE_CODES = [
    'credential_snapshot_unavailable', 'credential_snapshot_identity_mismatch',
    'configuration_snapshot_identity_mismatch', 'credential_snapshot_unfenced',
    'configuration_snapshot_unfenced', 'credential_authentication_mode_unavailable',
    'account_encryption_mode_unavailable', 'credential_content_unavailable',
    'configuration_content_unavailable', 'credential_snapshot_revision_mismatch',
    'configuration_secret_unavailable', 'connected_account_runtime_not_current',
    'access_only_expiry_unavailable',
] as const;

export type QualifiedConnectedAccountMaterialFailureCode = typeof QUALIFIED_CONNECTED_ACCOUNT_MATERIAL_FAILURE_CODES[number];

export class QualifiedConnectedAccountMaterialError extends Error {
    constructor(readonly code: QualifiedConnectedAccountMaterialFailureCode, message: string) {
        super(message);
        this.name = 'QualifiedConnectedAccountMaterialError';
    }
}
