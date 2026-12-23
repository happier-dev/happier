import tweetnacl from 'tweetnacl';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
  matchesRotatedTerminalProvisioningCurrentness,
  resolveTerminalProvisioningVariantV2,
  type TerminalProvisioningV2Response,
} from '@happier-dev/protocol/crypto/terminalProvisioningV2';

import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';

function publicKeyMatchesMachineKey(publicKey: Uint8Array, machineKey: Uint8Array): boolean {
  const derived = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
  if (derived.length !== publicKey.length) return false;
  let difference = 0;
  for (let index = 0; index < derived.length; index += 1) {
    difference |= derived[index]! ^ publicKey[index]!;
  }
  return difference === 0;
}

/** Persisted authenticated Account mode controls issuance; retained keys are only custody. */
export async function resolveTerminalProvisioningMaterial(
  credentials: StoredCredentials,
  currentness: (Pick<AccountEncryptionCurrentnessResponse, 'mode' | 'contentKeyFingerprint'>
    & Partial<Pick<AccountEncryptionCurrentnessResponse, 'signingKeyFingerprint' | 'rotatedContentKeyFingerprint'>>) | null,
): Promise<Exclude<TerminalProvisioningV2Response, { type: 'restricted' }>> {
  const encryptionMode = currentness?.mode;
  if (!currentness || (encryptionMode !== 'plain' && encryptionMode !== 'e2ee')) {
    throw new Error('Authenticated Account encryption mode is unavailable');
  }
  const variant = resolveTerminalProvisioningVariantV2({
    encryptionMode, rotatedBinding: currentness.rotatedContentKeyFingerprint !== undefined,
  });
  if (variant === 'tokenOnly') return { type: 'tokenOnly' };

  const encryption = credentials.encryption;
  if (variant === 'rotatedContent') {
    if (readAccountE2eeCustody(credentials) !== 'active') throw new PairingContentRelinkRequiredError();
    const derivedRoot = encryption?.type === 'legacy' && encryption.recoveryLocator
      ? deriveAccountContentRootV2(encryption.secret)
      : null;
    const material = encryption?.type === 'rotatedContent'
      ? { type: 'rotatedContent' as const, contentRoot: encryption.contentRoot, recoveryLocator: encryption.recoveryLocator }
      : derivedRoot && encryption?.type === 'legacy' && encryption.recoveryLocator
        ? { type: 'rotatedContent' as const, contentRoot: derivedRoot, recoveryLocator: encryption.recoveryLocator }
        : null;
    if (material && await matchesRotatedTerminalProvisioningCurrentness(material, currentness)) return material;
    derivedRoot?.fill(0);
    throw new PairingContentRelinkRequiredError();
  }
  if (encryption?.type === 'rotatedContent' || encryption?.type === 'legacy' && encryption.recoveryLocator) {
    throw new PairingContentRelinkRequiredError();
  }
  if (!encryption) {
    throw new Error('Account encryption material is unavailable on this device');
  }
  let contentPrivateKey: Uint8Array;
  if (encryption.type === 'dataKey') {
    if (encryption.machineKey.length !== 32 || encryption.publicKey.length !== 32) {
      throw new Error('Stored account encryption material has an invalid length');
    }
    if (!publicKeyMatchesMachineKey(encryption.publicKey, encryption.machineKey)) {
      throw new Error('Stored account encryption material is inconsistent with its public key');
    }
    contentPrivateKey = encryption.machineKey;
  } else {
    if (encryption.secret.length !== 32) {
      throw new Error('Stored legacy recovery-secret material has an invalid length');
    }
    contentPrivateKey = resolveAccountContentSecretKey(encryption);
  }
  const fingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey);
  if (!currentness?.contentKeyFingerprint || currentness.contentKeyFingerprint !== fingerprint) {
    throw new Error('Account encryption material does not match the current Account content key');
  }
  const contentRoot = encryption.type === 'legacy' ? deriveAccountContentRootV2(encryption.secret) : encryption.contentRoot;
  if (!contentRoot || contentRoot.length !== 32) throw new PairingContentRelinkRequiredError();
  return { type: 'dataKey', key: contentPrivateKey, contentRoot };
}
