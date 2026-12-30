import { createHash, createHmac } from 'node:crypto';

import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createAccountDataKeyRootOpenerV1 } from '@happier-dev/protocol/crypto/accountDataKeyReadV1';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { xWingDraft11Kem } from '@happier-dev/protocol/crypto/xWingDraft11Kem';

import { createNodeXWingDraft11Opener, deriveNodeX25519SharedSecret, hasNodeXWingDraft11 } from './nodeXWingDraft11Opener';

export function openLegacyResourceDataKeyEnvelope(envelope: Uint8Array, recipientSecretKeyOrSeed: Uint8Array): Uint8Array | null {
  return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed },
    hasNodeXWingDraft11() ? deriveNodeX25519SharedSecret : undefined);
}

export function createResourceDataKeyRootOpener() {
  const kem = hasNodeXWingDraft11() ? createNodeXWingDraft11Opener() : xWingDraft11Kem;
  return createAccountDataKeyRootOpenerV1(kem, {
    sha256: message => createHash('sha256').update(message).digest(),
    hmacSha512: (key, message) => createHmac('sha512', key).update(message).digest(),
  });
}

export type ResourceDataKeyHistory = Pick<ReturnType<typeof createRecoverySelectedResealHistoryReader>, 'read'>
  & Readonly<{ openAtRoot?: ReturnType<typeof createResourceDataKeyRootOpener>['open'] }>;

/** The history and its derived recipients have the same finite read scope. */
export function createResourceDataKeyRead(readHistory?: Parameters<typeof createRecoverySelectedResealHistoryReader>[0]) {
  const history = createRecoverySelectedResealHistoryReader(readHistory);
  const roots = createResourceDataKeyRootOpener();
  return {
    read: history.read,
    openAtRoot: roots.open,
    dispose(): void {
      roots.dispose();
      history.dispose();
    },
  };
}
