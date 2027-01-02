import { describeCliAccountEncryptionRelink, resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import type { AccountSettingsMutationResult } from '@happier-dev/protocol/account/settings/accountSettingMutationV1';
import { createHash } from 'node:crypto';
import type { Credentials, StoredCredentials } from '@/persistence';
import tweetnacl from 'tweetnacl';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { matchesRotatedTerminalProvisioningCurrentness } from '@happier-dev/protocol/crypto/terminalProvisioningV2';

export const ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE_ERROR_CODE =
  'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE' as const;

const SETTINGS_MATERIAL_UNAVAILABLE_MESSAGE = 'Account settings are encrypted and require account encryption material on this device.';

export function describeAccountSettingsMutationLock(result: AccountSettingsMutationResult, credentials: StoredCredentials): string | undefined {
  if (result.status !== 'locked') return undefined;
  switch (result.reason) {
    case 'encryptionMaterialUnavailable':
      return describeCliAccountEncryptionRelink(credentials) ?? SETTINGS_MATERIAL_UNAVAILABLE_MESSAGE;
    case 'modeMismatch':
      return 'Account Settings do not match the Account’s encryption mode.';
    case 'contentUnreadable':
      return 'This device could not decrypt your Account Settings.';
  }
}

export class AccountSettingsEncryptionMaterialUnavailableError extends Error {
  readonly code = ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE_ERROR_CODE;
  readonly ok = false;
  readonly errorCode = this.code;
  get error(): string { return this.message; }

  constructor(
    message = SETTINGS_MATERIAL_UNAVAILABLE_MESSAGE,
  ) {
    super(message);
    this.name = 'AccountSettingsEncryptionMaterialUnavailableError';
  }
}

export function requireAccountSettingsEncryptionCredentials(
  credentials: StoredCredentials,
): Credentials {
  if (!credentials.encryption) {
    throw new AccountSettingsEncryptionMaterialUnavailableError(describeCliAccountEncryptionRelink(credentials));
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
    return await matchesRotatedTerminalProvisioningCurrentness({ type: 'rotatedContent', contentRoot, recoveryLocator: encryption.recoveryLocator }, currentness);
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
  const material = resolveCliAccountScopedCryptoMaterial(credentials, 'exclude');
  if (!material) throw new AccountSettingsEncryptionMaterialUnavailableError();
  try {
    return use(material);
  } finally {
    if (encryption.type === 'legacy') material.contentRoot?.fill(0);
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

/** Compare custody within the already captured Account and Home, across credential encodings. */
export function fingerprintAccountSettingsContentRoot(material: AccountScopedContentCryptoMaterial | null): string | undefined {
  return material?.type !== 'legacy' && material?.contentRoot
    ? createHash('sha256').update('happier-account-settings-content-custody-v1').update(material.contentRoot).digest('hex')
    : undefined;
}

export function readCurrentAccountSettingsContentFingerprint(credentials: StoredCredentials): string | undefined {
  const encryption = credentials.encryption;
  if (!encryption) return undefined;
  return withAccountSettingsEncryptionMaterial({ ...credentials, encryption }, fingerprintAccountSettingsContentRoot);
}
