import tweetnacl from 'tweetnacl';
import type { AccountScopedContentCryptoMaterial, AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountScopedCryptoMaterialSnapshotV1, type AccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_NOTICE_DATA_KEY_PURPOSE, deriveAccountContentRootV2, deriveDataKeySelfWrappingKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { isDataKeyAuthCredentials, isLegacyAuthCredentials, isRotatedContentAuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64 } from '@/encryption/base64';
import { isHomeCredentialCurrent, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

function assert32Bytes(label: string, bytes: Uint8Array): Uint8Array {
  if (bytes.length !== 32) {
    throw new Error(`Invalid ${label} length: ${bytes.length} (expected 32)`);
  }
  return bytes;
}

export function resolveAccountScopedCryptoMaterialFromCredentials(
  credentials: AuthCredentials,
  includeContentRoot?: boolean,
): AccountScopedCryptoMaterial;
export function resolveAccountScopedCryptoMaterialFromCredentials(
  credentials: AuthCredentials,
  includeContentRoot: true,
  allowCurrentOnly: boolean,
): AccountScopedContentCryptoMaterial;
export function resolveAccountScopedCryptoMaterialFromCredentials(
  credentials: AuthCredentials,
  includeContentRoot = false,
  allowCurrentOnly = false,
): AccountScopedContentCryptoMaterial {
  if (isLegacyAuthCredentials(credentials)) {
    const secret = assert32Bytes('recovery secret', decodeBase64(credentials.secret, 'base64url'));
    if (credentials.recoveryLocator) {
      try {
        if (!credentials.legacyContentKey) {
          if (allowCurrentOnly) return { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) };
          throw new Error('Account recovery history is unavailable');
        }
        return {
          type: 'dataKey',
          predecessorReadOnly: true,
          machineKey: assert32Bytes('original content key', decodeBase64(credentials.legacyContentKey, 'base64url')),
          ...(includeContentRoot ? { contentRoot: deriveAccountContentRootV2(secret) } : {}),
        };
      } finally { secret.fill(0); }
    }
    return {
      type: 'legacy',
      secret,
      ...(includeContentRoot ? { contentRoot: deriveAccountContentRootV2(secret) } : {}),
    };
  }
  if (isDataKeyAuthCredentials(credentials)) {
    const contentRoot = includeContentRoot ? credentials.encryption.contentRoot : undefined;
    return {
      type: 'dataKey',
      machineKey: assert32Bytes('machine key', decodeBase64(credentials.encryption.machineKey, 'base64')),
      ...(contentRoot === undefined ? {} : {
        contentRoot: assert32Bytes('content root', decodeBase64(contentRoot, 'base64')),
      }),
    };
  }
  if (isRotatedContentAuthCredentials(credentials)) {
    if (!allowCurrentOnly) throw new Error('Account recovery history is unavailable');
    return { type: 'contentRoot', contentRoot: assert32Bytes('content root', decodeBase64(credentials.rotatedContent.contentRoot, 'base64')) };
  }
  throw new Error('Account encryption material is unavailable for token-only credentials');
}

/** The Account key that opens protected notification content on its devices. */
export function deriveAccountNoticeSelfWrappingKeyFromCredentials(
  credentials: AuthCredentials,
  allowCurrentOnly = false,
): Uint8Array | null {
  const material = resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, allowCurrentOnly);
  try {
    return material.contentRoot ? deriveDataKeySelfWrappingKeyV1(material.contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE) : null;
  } finally {
    material.contentRoot?.fill(0);
    if (material.type === 'legacy') material.secret.fill(0);
    if (material.type === 'dataKey') material.machineKey.fill(0);
  }
}

/**
 * The key pair is a pure function of the credential's key bytes and costs one scalar multiplication
 * (tens of ms in JS), so one derivation serves every reader of the same bytes. Entries are keyed by
 * those bytes, so other credentials never reach another Account's pair. An entry is only inserted
 * while its Home still holds those exact credentials, and any Account departure drops them all: a
 * read still in flight across a sign-out or re-key derives for itself and retains nothing, so no
 * derived key outlives the Account that held it. Callers without a Home are never retained.
 * Holders must not mutate the snapshot.
 */
type PredecessorSnapshot = Extract<AccountScopedCryptoMaterialSnapshotV1, { contentPublicKeyFingerprint: string }>;

const derivedSnapshots = new Map<string, PredecessorSnapshot>();
// Observed from module load, so a departure before the first derivation is still recorded.
subscribeHomeCredentialChange((_event, { accountLeft }) => {
  if (accountLeft) derivedSnapshots.clear();
});

function credentialKeyBytesId(credentials: AuthCredentials, includeContentRoot: boolean): string | null {
  if (isLegacyAuthCredentials(credentials)) return `legacy:${credentials.secret}:${credentials.recoveryLocator ?? ''}:${credentials.legacyContentKey ?? ''}:${includeContentRoot}`;
  if (isDataKeyAuthCredentials(credentials)) {
    const { machineKey, publicKey, contentRoot } = credentials.encryption;
    return `dataKey:${machineKey}:${publicKey}:${includeContentRoot ? contentRoot ?? '' : ''}`;
  }
  return null;
}

/**
 * The credential's E2EE key pair snapshot; throws for token-only, malformed or mismatched material.
 * `serverId` names the Home the credentials were read from; it is required for retention.
 */
export function deriveAccountScopedCryptoMaterialSnapshot(
  credentials: AuthCredentials,
  serverId?: string | null,
  includeContentRoot = false,
): PredecessorSnapshot {
  const id = credentialKeyBytesId(credentials, includeContentRoot);
  const retained = id === null ? undefined : derivedSnapshots.get(id);
  if (retained) return retained;
  const material = resolveAccountScopedCryptoMaterialFromCredentials(credentials, includeContentRoot);
  const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material,
    ...(isDataKeyAuthCredentials(credentials) ? {
      dataKeyPublicKey: decodeBase64(credentials.encryption.publicKey, 'base64'),
    } : material.type === 'dataKey' ? {
      dataKeyPublicKey: tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey,
    } : {}),
  });
  if (id !== null && serverId && isHomeCredentialCurrent(serverId, credentials)) derivedSnapshots.set(id, snapshot);
  return snapshot;
}

/** Opening Account content requires material proved against the current Account identity. */
export function resolveCurrentAccountScopedCryptoMaterialSnapshot(params: Readonly<{
  credentials: AuthCredentials;
  accountCurrentness: Pick<AccountEncryptionIdentity, 'mode' | 'contentKeyFingerprint'>;
  /** The Home the credentials were read from; without it the pair is derived but not retained. */
  serverId?: string | null;
  includeContentRoot?: boolean;
}>): PredecessorSnapshot | null {
  if (params.accountCurrentness.mode !== 'e2ee' || !params.accountCurrentness.contentKeyFingerprint) return null;
  try {
    const snapshot = deriveAccountScopedCryptoMaterialSnapshot(params.credentials, params.serverId, params.includeContentRoot);
    return convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      snapshot.contentPublicKeyFingerprint,
    ) === params.accountCurrentness.contentKeyFingerprint ? snapshot : null;
  } catch {
    // Malformed credentials and mismatched public/private keys cannot authorize an open.
    return null;
  }
}
