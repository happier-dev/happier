import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { resolveCliAccountStorageContext } from '@/api/client/accountKvJsonTransport';

import { requireAccountEncryptionCredentials } from '@/api/client/encryptionKey';
import type { StoredCredentials } from '@/persistence';

/**
 * The one mapping from stored CLI credentials to Account-scoped crypto material for
 * qualified Connected Account content. A token-only credential genuinely carries no
 * Account material, so this returns `null` rather than fabricating a replacement key;
 * the caller decides using the persisted Account mode, never key presence.
 */
export function resolveConnectedAccountCryptoMaterial(
  credentials: StoredCredentials,
): AccountScopedCryptoMaterial | null {
  if (!credentials.encryption) return null;
  return credentials.encryption.type === 'legacy'
    ? Object.freeze({
      type: 'legacy' as const,
      secret: credentials.encryption.secret,
      contentRoot: deriveAccountContentRootV2(credentials.encryption.secret),
    })
    : Object.freeze({
      type: 'dataKey' as const,
      machineKey: credentials.encryption.machineKey,
      ...(credentials.encryption.contentRoot ? { contentRoot: credentials.encryption.contentRoot } : {}),
    });
}

/**
 * Required only once the persisted Account mode is `e2ee`. Missing material for an
 * E2EE Account fails closed instead of falling back to a plain representation.
 */
export function requireConnectedAccountCryptoMaterial(
  credentials: StoredCredentials,
  material: AccountScopedCryptoMaterial | null,
): AccountScopedCryptoMaterial {
  if (material) return material;
  requireAccountEncryptionCredentials(credentials);
  throw new Error(
    'Account encryption credentials unexpectedly resolved without crypto material',
  );
}

/** Seal with the fresh Account mode, write policy and material admitted by Home. */
export async function sealConnectedAccountCredentialForWrite(input: Readonly<{
  credentials: StoredCredentials;
  payload: unknown;
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
}>) {
  const { credentials, randomBytes, payload, signal } = input;
  const admitted = await resolveCliAccountStorageContext({ credentials, signal });
  if (admitted.mode !== 'e2ee') throw new Error('connected_account_storage_mode_mismatch');
  return sealQualifiedConnectedAccountContentEnvelope({
    kind: 'credential',
    accountMode: 'e2ee',
    material: admitted.material,
    payload,
    randomBytes,
    ...admitted.writePolicy,
  });
}
