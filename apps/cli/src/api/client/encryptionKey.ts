import type { Credentials, StoredCredentials } from '@/persistence';
import { AccountRecipientKeyUnavailableError, readResourceBirthRecipientStateV1, resolveResourceBirthEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createResourceDataKey, requireOwnAccountSelfBirthRoot, withResourceContentRoot, type ResourceKeyCustody } from '@/api/encryption/resourceDataKey';
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';

import { decodeBase64, getRandomBytes } from '../encryption';

export type EncryptionContext = {
  encryptionKey: Uint8Array;
  encryptionVariant: 'legacy' | 'dataKey';
  dataEncryptionKey: Uint8Array | null;
  recipientFingerprint?: string;
};

export class AccountEncryptionMaterialUnavailableError extends Error {
  readonly code = 'encryption_material_unavailable' as const;
  readonly ok = false;
  readonly errorCode = this.code;
  get error(): string { return this.message; }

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
  ownerCustody: ResourceKeyCustody,
): Promise<EncryptionContext> {
  const keyedCredential = requireAccountEncryptionCredentials(credential);
  const resourceKey = await createResourceDataKey({ credentials: keyedCredential, mode: 'e2ee',
    purpose: 'session', ...ownerCustody });
  if (resourceKey.mode !== 'e2ee') throw new AccountEncryptionMaterialUnavailableError();

  return {
    encryptionKey: resourceKey.dataKey,
    encryptionVariant: 'dataKey',
    dataEncryptionKey: decodeBase64(resourceKey.dataEncryptionKey),
    ...(resourceKey.recipientFingerprint ? { recipientFingerprint: resourceKey.recipientFingerprint } : {}),
  };
}

/** A fresh Full Machine uses local custody for the exact recipient admitted by its Home. */
export async function resolveMachineEncryptionContext(
  credential: StoredCredentials,
  admission: Readonly<{ currentness: AccountEncryptionCurrentnessResponse; homeId?: string | null }>,
): Promise<EncryptionContext & { classicalPublicKey?: Uint8Array }> {
  const { encryption } = requireAccountEncryptionCredentials(credential);
  const { currentness, homeId } = admission;
  const format = resolveResourceBirthEnvelopeV1({
    mode: currentness.mode, accountRecipient: readResourceBirthRecipientStateV1(currentness), custody: 'local-root',
  });
  if (format.kind === 'plain' || format.kind === 'unavailable') {
    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  }
  if (format.kind === 'legacy') {
    if (encryption.type === 'rotatedContent' || encryption.type === 'legacy' && encryption.recoveryLocator) {
      throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    const classicalPublicKey = encryption.type === 'dataKey' ? encryption.publicKey : undefined;
    return {
      ...createMachineDataEncryptionKeyV1({
        material: encryption, ...(classicalPublicKey ? { dataKeyPublicKey: classicalPublicKey } : {}), randomBytes: getRandomBytes,
      }),
      classicalPublicKey,
      ...(classicalPublicKey ? { recipientFingerprint: computeContentPublicKeyFingerprint(classicalPublicKey) } : {}),
    };
  }
  if (currentness.signedXWingRecipient && encryption.type === 'dataKey' && !encryption.contentRoot) {
    throw new PairingContentRelinkRequiredError();
  }
  const { recipient } = await requireOwnAccountSelfBirthRoot({ credentials: credential, currentness, homeId });
  return {
    ...withResourceContentRoot(encryption, contentRoot => createMachineDataEncryptionKeyV1({ contentRoot, randomBytes: getRandomBytes })),
    recipientFingerprint: computeContentPublicKeyFingerprint(recipient.publicKey),
  };
}
