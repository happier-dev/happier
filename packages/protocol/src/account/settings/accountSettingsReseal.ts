import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import {
  openAccountScopedBlobCiphertext,
  openAccountScopedPredecessorCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../../crypto/accountScopedCipher.js';
import { resealAccountSettingsSecrets } from '../../crypto/settingsSecretStringsV1.js';
import { AccountSettingsPersistedObjectSchema } from './accountSettingsPersistedObject.js';
import type { AccountSettingsStoredContentEnvelope } from './accountSettingsStoredContentEnvelope.js';

/** Prepare only the selected Settings snapshot, including a snapshot returned after CAS loss. */
export function prepareAccountSettingsReseal(params: Readonly<{
  snapshot: Readonly<{ version: number; content: AccountSettingsStoredContentEnvelope | null }>;
  material: AccountScopedContentCryptoMaterial;
  history?: RecoverySelectedResealHistory;
  writePolicy: AdmittedAccountWritePolicy;
  randomBytes: (length: number) => Uint8Array;
}>):
    | Readonly<{ status: 'inactive' | 'current' | 'unreadable' }>
    | Readonly<{
        status: 'replace';
        expectedVersion: number;
        content: { t: 'encrypted'; c: string };
        document: Readonly<Record<string, unknown>>;
      }> {
  if (params.writePolicy.writeRule !== 'current') return { status: 'inactive' };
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
    content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ ...params, kind: 'account_settings', payload: inner.value }) },
  };
}
