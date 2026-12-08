import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { getAccountScopedBlobCiphertextLengthV2 } from '../../crypto/accountScopedCipherEnvelope.js';
import {
  openAccountScopedBlobCiphertext,
  openAccountScopedPredecessorCiphertext,
  sealAccountScopedBlobCiphertext,
  resolveAccountScopedWriteRule,
  usesAccountScopedV2Writes,
  type AccountScopedContentCryptoMaterial,
  type AccountScopedWritePolicy,
} from '../../crypto/accountScopedCipher.js';
import { resealAccountSettingsSecrets } from '../../crypto/settingsSecretStringsV1.js';
import { AccountSettingsPersistedObjectSchema } from './accountSettingsPersistedObject.js';
import { ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES } from './catalog/accountSettingBounds.js';

const textEncoder = new TextEncoder();

export const ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES =
  getAccountScopedBlobCiphertextLengthV2(ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES);

const AccountSettingsEncryptedCiphertextWriteSchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.superRefine((ciphertext, context) => {
    if (textEncoder.encode(ciphertext).byteLength > ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES) {
      context.addIssue({
        code: "custom",
        message: 'Account Settings encrypted ciphertext exceeds the maximum document size',
      });
    }
  })));

const AccountSettingsPlainDocumentWriteSchema = lazyZodSchema(() => AccountSettingsPersistedObjectSchema.check(z.superRefine((document, context) => {
    let serializedDocument: string | undefined;
    try {
      serializedDocument = JSON.stringify(document);
    } catch {
      context.addIssue({
        code: "custom",
        message: 'Account Settings plain document must be JSON serializable',
      });
      return;
    }

    if (serializedDocument === undefined) {
      context.addIssue({
        code: "custom",
        message: 'Account Settings plain document must be JSON serializable',
      });
      return;
    }

    if (textEncoder.encode(serializedDocument).byteLength > ACCOUNT_SETTINGS_MAX_DOCUMENT_BYTES) {
      context.addIssue({
        code: "custom",
        message: 'Account Settings plain document exceeds the maximum document size',
      });
    }
  })));

export const AccountSettingsStoredContentEnvelopeSchema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.object({
    t: z.literal('plain'),
    v: AccountSettingsPersistedObjectSchema,
  }),
  z.object({
    t: z.literal('encrypted'),
    c: z.string().check(z.minLength(1)),
  }),
]));

/**
 * The V2 write path enforces its derived ciphertext ceiling. Reads retain the
 * shared envelope schema so an oversized predecessor snapshot remains
 * available to the bounded migration reader.
 */
export const AccountSettingsStoredContentEnvelopeWriteSchema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.object({
    t: z.literal('plain'),
    v: AccountSettingsPlainDocumentWriteSchema,
  }),
  z.object({
    t: z.literal('encrypted'),
    c: AccountSettingsEncryptedCiphertextWriteSchema,
  }),
]));

export type AccountSettingsStoredContentEnvelope = z.infer<typeof AccountSettingsStoredContentEnvelopeSchema>;

/** Prepare only the selected Settings snapshot, including a snapshot returned after CAS loss. */
export function prepareAccountSettingsReseal(params: Readonly<{
  snapshot: Readonly<{ version: number; content: AccountSettingsStoredContentEnvelope | null }>;
  material: AccountScopedContentCryptoMaterial;
  history?: RecoverySelectedResealHistory;
  randomBytes: (length: number) => Uint8Array;
}> & AccountScopedWritePolicy):
    | Readonly<{ status: 'inactive' | 'current' | 'unreadable' }>
    | Readonly<{
        status: 'replace';
        expectedVersion: number;
        content: { t: 'encrypted'; c: string };
        document: Readonly<Record<string, unknown>>;
      }> {
  if (!usesAccountScopedV2Writes(params)) return { status: 'inactive' };
  const { version, content } = params.snapshot;
  if (!content || content.t === 'plain') return { status: 'current' };

  const target = { kind: 'account_settings', source: 'trusted_stored_field', ciphertext: content.c } as const;
  const current = openAccountScopedBlobCiphertext({ ...target, material: params.material });
  const opened = current ?? (params.history && openAccountScopedPredecessorCiphertext(target, params.history));
  const document = AccountSettingsPersistedObjectSchema.safeParse(opened?.value);
  if (!opened || !document.success) return { status: 'unreadable' };
  const inner = resealAccountSettingsSecrets(document.data, params);
  if (!inner.complete) return { status: 'unreadable' };
  if (current?.format === 'account_scoped_v2' && !inner.changed) return { status: 'current' };

  return {
    status: 'replace',
    expectedVersion: version,
    document: inner.value,
    content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ ...params, writeRule: resolveAccountScopedWriteRule(params), kind: 'account_settings', payload: inner.value }) },
  };
}

/** Captured Settings replacement committed atomically with an owning entity-row mutation. */
export const AccountSettingsCleanupV1Schema = lazyZodSchema(() => z.strictObject({
  expectedSettingsVersion: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  nextSettings: z.nullable(AccountSettingsStoredContentEnvelopeSchema),
}));
export type AccountSettingsCleanupV1 = z.infer<typeof AccountSettingsCleanupV1Schema>;
