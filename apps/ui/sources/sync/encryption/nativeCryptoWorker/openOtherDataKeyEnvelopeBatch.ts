import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import type { EncryptedDataKeyPurpose } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import { mapCryptoBatchWithYield } from '../cryptoBatchYield';

/** Used only by the Web Worker and by the existing JS fallback for exact demand. */
export async function openOtherDataKeyEnvelopeBatch(
    envelopes: readonly (Uint8Array | null)[],
    seed: Uint8Array,
    purpose: Exclude<EncryptedDataKeyPurpose, 'transfer-key'>,
    signal?: AbortSignal,
): Promise<Array<Uint8Array | null>> {
    const kem = await loadXWingDraft11();
    if (signal?.aborted) return envelopes.map(() => null);
    const recipient = await createXWingDraft11Recipient(seed);
    try {
        return await mapCryptoBatchWithYield(envelopes, envelope => envelope && !signal?.aborted
            ? openEncryptedDataKeyEnvelopeV1({ envelope, recipient, kem, purpose })
            : null, { chunkSize: 1 });
    } finally {
        recipient.secretKey.fill(0);
    }
}
