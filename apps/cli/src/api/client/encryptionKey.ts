import type { Credentials, StoredCredentials } from '@/persistence';
import type { AdmittedAccountSealRecipient } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { decodeBase64, getRandomBytes } from '../encryption';

export type EncryptionContext = {
  encryptionKey: Uint8Array;
  encryptionVariant: 'legacy' | 'dataKey';
  dataEncryptionKey: Uint8Array | null;
  recipientFingerprint?: string;
};

export class AccountEncryptionMaterialUnavailableError extends Error {
  readonly code = 'encryption_material_unavailable' as const;

  constructor() {
    super('Account encryption material is unavailable');
    this.name = 'AccountEncryptionMaterialUnavailableError';
  }
}

export function requireAccountEncryptionCredentials(
  credential: StoredCredentials,
): Credentials {
  if (!credential.encryption) {
    throw new AccountEncryptionMaterialUnavailableError();
  }
  return credential;
}

export async function resolveSessionEncryptionContext(
  credential: StoredCredentials,
  selfPurpose?: 'session',
  accountRecipient?: AdmittedAccountSealRecipient,
): Promise<EncryptionContext> {
  const keyedCredential = requireAccountEncryptionCredentials(credential);
  const resourceKey = await createResourceDataKey({ credentials: keyedCredential, mode: 'e2ee',
    suite: selfPurpose ? 'self' : 'legacy', purpose: 'session', accountRecipient });
  if (resourceKey.mode !== 'e2ee') throw new AccountEncryptionMaterialUnavailableError();

  return {
    encryptionKey: resourceKey.dataKey,
    encryptionVariant: 'dataKey',
    dataEncryptionKey: decodeBase64(resourceKey.dataEncryptionKey),
    ...(resourceKey.recipientFingerprint ? { recipientFingerprint: resourceKey.recipientFingerprint } : {}),
  };
}

export function resolveMachineEncryptionContext(credential: StoredCredentials): EncryptionContext {
  const keyedCredential = requireAccountEncryptionCredentials(credential);
  try {
    if (keyedCredential.encryption.type === 'rotatedContent') {
      return createMachineDataEncryptionKeyV1({ contentRoot: keyedCredential.encryption.contentRoot, randomBytes: getRandomBytes });
    }
    if (keyedCredential.encryption.type === 'legacy' && keyedCredential.encryption.recoveryLocator) {
      const contentRoot = deriveAccountContentRootV2(keyedCredential.encryption.secret);
      try {
        return createMachineDataEncryptionKeyV1({ contentRoot, randomBytes: getRandomBytes });
      } finally {
        contentRoot.fill(0);
      }
    }
    return createMachineDataEncryptionKeyV1({
      material: keyedCredential.encryption,
      ...(keyedCredential.encryption.type === 'dataKey' ? { dataKeyPublicKey: keyedCredential.encryption.publicKey } : {}),
      randomBytes: getRandomBytes,
    });
  } catch { throw new AccountEncryptionMaterialUnavailableError(); }
}

/** Match the registration proof's recipient identity to the envelope writer's custody. */
export async function resolveMachineRegistrationContentPublicKey(credential: StoredCredentials): Promise<Uint8Array | undefined> {
  const encryption = credential.encryption;
  if (encryption?.type === 'dataKey') return encryption.publicKey;
  if (encryption?.type !== 'rotatedContent' && !(encryption?.type === 'legacy' && encryption.recoveryLocator)) return undefined;
  const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
  if (encryption.type === 'rotatedContent') return await deriveAccountXWingDraft11PublicKey(encryption.contentRoot);
  const contentRoot = deriveAccountContentRootV2(encryption.secret);
  try {
    return await deriveAccountXWingDraft11PublicKey(contentRoot);
  } finally {
    contentRoot.fill(0);
  }
}
