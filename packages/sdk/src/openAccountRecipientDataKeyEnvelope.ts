import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

/** Opens a resource key sealed to the current Account's X-Wing recipient. */
export async function openAccountRecipientDataKeyEnvelope(
  envelope: Uint8Array,
  contentRoot: Uint8Array,
  purpose: 'machine' | 'session',
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const seed = deriveAccountXWingSeedV1(contentRoot);
  try {
    const kem = await loadXWingDraft11();
    signal?.throwIfAborted();
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      signal?.throwIfAborted();
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipient, kem, purpose });
    } finally {
      recipient.secretKey.fill(0);
    }
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    seed.fill(0);
  }
}
