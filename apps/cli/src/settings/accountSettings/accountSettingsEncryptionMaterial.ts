import { createHash } from 'node:crypto';
import type { Credentials, StoredCredentials } from '@/persistence';
import tweetnacl from 'tweetnacl';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { matchesRotatedTerminalProvisioningCurrentness } from '@happier-dev/protocol/crypto/terminalProvisioningV2';

export const ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE_ERROR_CODE =
  'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE' as const;

export class AccountSettingsEncryptionMaterialUnavailableError extends Error {
  readonly code = ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE_ERROR_CODE;

  constructor(
    message = 'Account settings are encrypted and require account encryption material on this device.',
  ) {
    super(message);
    this.name = 'AccountSettingsEncryptionMaterialUnavailableError';
  }
}

export function requireAccountSettingsEncryptionCredentials(
  credentials: StoredCredentials,
): Credentials {
  if (!credentials.encryption) {
    throw new AccountSettingsEncryptionMaterialUnavailableError();
  }
  return credentials;
}

type RotatedSettingsEncryption = Extract<Credentials['encryption'], { type: 'rotatedContent' }>
  | (Extract<Credentials['encryption'], { type: 'legacy' }> & Readonly<{ recoveryLocator: Uint8Array }>);

export function readRotatedSettingsEncryption(credentials: StoredCredentials): RotatedSettingsEncryption | null {
  const encryption = credentials.encryption;
  if (encryption?.type === 'rotatedContent') return encryption;
  return encryption?.type === 'legacy' && encryption.recoveryLocator ? { ...encryption, recoveryLocator: encryption.recoveryLocator } : null;
}

export async function matchesRotatedAccountSettingsCurrentness(
  encryption: RotatedSettingsEncryption,
  currentness: Parameters<typeof matchesRotatedTerminalProvisioningCurrentness>[1],
): Promise<boolean> {
  const contentRoot = encryption.type === 'rotatedContent' ? encryption.contentRoot : deriveAccountContentRootV2(encryption.secret);
  try {
    return await matchesRotatedTerminalProvisioningCurrentness({ contentRoot, recoveryLocator: encryption.recoveryLocator }, currentness);
  } finally {
    if (encryption.type === 'legacy') contentRoot.fill(0);
  }
}

/** Tagged recovery and terminal re-pair both hold only current Settings custody. */
export function withAccountSettingsEncryptionMaterial<T>(
  credentials: Credentials,
  use: (material: AccountScopedContentCryptoMaterial) => T,
): T {
  const encryption = credentials.encryption;
  if (encryption.type === 'rotatedContent') return use({ type: 'contentRoot', contentRoot: encryption.contentRoot });
  if (encryption.type === 'dataKey') return use({ type: 'dataKey', machineKey: encryption.machineKey, contentRoot: encryption.contentRoot });
  const contentRoot = deriveAccountContentRootV2(encryption.secret);
  try {
    return use(encryption.recoveryLocator
      ? { type: 'contentRoot', contentRoot }
      : { type: 'legacy', secret: encryption.secret, contentRoot });
  } finally {
    contentRoot.fill(0);
  }
}

export function hasUsableAccountSettingsEncryptionMaterial(
  credentials: StoredCredentials,
): credentials is Credentials {
  const encryption = credentials.encryption;
  if (!encryption) return false;
  if (encryption.type === 'rotatedContent') return encryption.contentRoot.length === 32 && encryption.recoveryLocator.length === 32;
  if (encryption.type === 'legacy') return encryption.secret.length === 32
    && (!encryption.recoveryLocator || encryption.recoveryLocator.length === 32);
  if (encryption.machineKey.length !== 32 || encryption.publicKey.length !== 32) return false;
  const derivedPublicKey = tweetnacl.box.keyPair.fromSecretKey(encryption.machineKey).publicKey;
  return derivedPublicKey.every((byte, index) => byte === encryption.publicKey[index]);
}

export function isAccountSettingsEncryptionMaterialUnavailableError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && (error as { code?: unknown }).code === ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE_ERROR_CODE,
  );
}

/** Compare a reopened Settings observation against the exact credential material that opened it. */
export function readCurrentAccountSettingsContentFingerprint(credentials: StoredCredentials): string | undefined {
  const rotated = readRotatedSettingsEncryption(credentials);
  if (!rotated) return undefined;
  const contentRoot = rotated.type === 'rotatedContent' ? rotated.contentRoot : deriveAccountContentRootV2(rotated.secret);
  try {
    return createHash('sha256').update('happier-account-settings-content-custody-v1').update(rotated.recoveryLocator).update(contentRoot).digest('hex');
  } finally {
    if (rotated.type === 'legacy') contentRoot.fill(0);
  }
}
