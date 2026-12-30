import {
  createCurrentAccountSettingsSecretReader,
  decryptSecretValueWithKeysV1,
  deriveSettingsSecretsKeySetV1,
  type SecretStringV1,
} from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import type { AccountScopedCryptoMaterial } from '@happier-dev/protocol';

import type { Credentials, StoredCredentials } from '@/persistence';
import {
  AccountSettingsEncryptionMaterialUnavailableError,
  fingerprintAccountSettingsContentRoot,
  readCurrentAccountSettingsContentFingerprint,
  withAccountSettingsEncryptionMaterial,
} from '../accountSettings/accountSettingsEncryptionMaterial';

function resolveSettingsSecretsMaterial(credentials: StoredCredentials): AccountScopedCryptoMaterial | null {
  const encryption = credentials.encryption;
  if (!encryption || encryption.type === 'rotatedContent') return null;
  if (encryption.type === 'legacy') {
    return encryption.recoveryLocator ? null : { type: 'legacy', secret: encryption.secret };
  }
  return { type: 'dataKey', machineKey: encryption.machineKey };
}

export function deriveSettingsSecretsKeyForCredentials(credentials: Credentials): Uint8Array {
  const material = resolveSettingsSecretsMaterial(credentials);
  if (!material) throw new AccountSettingsEncryptionMaterialUnavailableError('Predecessor Settings SecretString custody is unavailable.');
  return deriveSettingsSecretsKeySetV1(material).writeKey;
}

export function deriveSettingsSecretsReadKeysForCredentials(credentials: StoredCredentials): readonly Uint8Array[] {
  const material = resolveSettingsSecretsMaterial(credentials);
  return material ? deriveSettingsSecretsKeySetV1(material).readKeys : [];
}

export type AccountSettingsSecretReadCustody = Readonly<{
  settingsSecretsReadKeys: readonly Uint8Array[];
  settingsCurrentContentFingerprint?: string;
  settingsCurrentSecretReader?: ReturnType<typeof createCurrentAccountSettingsSecretReader>;
}>;

export function readAccountSettingsReadCustodyIdentity(credentials: StoredCredentials) {
  return {
    settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials),
    settingsCurrentContentFingerprint: readCurrentAccountSettingsContentFingerprint(credentials),
  };
}

export function readAccountSettingsSecretReadCustody(credentials: StoredCredentials): AccountSettingsSecretReadCustody {
  const encryption = credentials.encryption;
  const settingsSecretsReadKeys = deriveSettingsSecretsReadKeysForCredentials(credentials);
  if (!encryption || (encryption.type === 'dataKey' && !encryption.contentRoot)) return { settingsSecretsReadKeys };
  return withAccountSettingsEncryptionMaterial({ ...credentials, encryption }, material => ({
    settingsSecretsReadKeys,
    settingsCurrentContentFingerprint: fingerprintAccountSettingsContentRoot(material),
    settingsCurrentSecretReader: createCurrentAccountSettingsSecretReader(material),
  }));
}

export function readAccountSettingsSecretValue(input: SecretStringV1 | null | undefined, custody: AccountSettingsSecretReadCustody): string | null {
  return input?.encryptedValue?.t === 'enc-v2'
    ? custody.settingsCurrentSecretReader?.(input) ?? null
    : decryptSecretValueWithKeysV1(input, custody.settingsSecretsReadKeys);
}
