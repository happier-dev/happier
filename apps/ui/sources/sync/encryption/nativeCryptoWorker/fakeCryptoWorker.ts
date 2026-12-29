import { encodeBase64 } from '@/encryption/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { AES256Encryption, SecretBoxEncryption } from '../encryptor';
import { cryptoWorkerBase64ToBytes } from './nativeCryptoWorkerBridgePayload';
import { openOtherDataKeyEnvelopeBatch } from './openOtherDataKeyEnvelopeBatch';
import {
    NATIVE_CRYPTO_WORKER_OPERATION,
    NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON,
    type CryptoWorkerBatchRequest,
    type NativeCryptoWorker,
    type NativeCryptoWorkerAesGcmJsonItem,
    type NativeCryptoWorkerBatchResult,
    type NativeCryptoWorkerDataKeyEnvelopeRequest,
    type NativeCryptoWorkerSecretboxJsonItem,
} from './types';

function cancelled<T>(request: CryptoWorkerBatchRequest<unknown>): NativeCryptoWorkerBatchResult<T> | null {
    return request.signal?.aborted === true
        ? { status: 'cancelled', source: 'cancelled', items: [] }
        : null;
}

export function createFakeCryptoWorker(): NativeCryptoWorker {
    return {
        async probe() {
            return {
                available: true,
                failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.ok,
                nativeVersion: 0,
                supportedOperations: [
                    NATIVE_CRYPTO_WORKER_OPERATION.decryptDataKeyEnvelopeV1,
                    NATIVE_CRYPTO_WORKER_OPERATION.decryptSecretboxJson,
                    NATIVE_CRYPTO_WORKER_OPERATION.decryptAesGcmJson,
                ],
            };
        },

        async decryptDataKeyEnvelopeV1(request: NativeCryptoWorkerDataKeyEnvelopeRequest) {
            const cancelledResult = cancelled<string | null>(request);
            if (cancelledResult) return cancelledResult;

            // Mirrors the native worker: an OTHER batch opens only Protocol-validated OTHER
            // envelopes with the one carried X-Wing recipient seed; any other suite is refused.
            if (request.other) {
                const seed = cryptoWorkerBase64ToBytes(request.other.recipientSeedBase64);
                if (!seed) return { status: 'ok', source: 'reference', items: request.items.map(() => null) };
                const opened = await openOtherDataKeyEnvelopeBatch(request.items.map(({ envelopeBase64 }) => {
                    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(envelopeBase64);
                    return envelope?.[0] === ENCRYPTED_DATA_KEY_OTHER_TAG ? envelope : null;
                }), seed, request.other.purpose, { signal: request.signal });
                return { status: 'ok', source: 'reference', items: opened.map(key => key ? encodeBase64(key, 'base64') : null) };
            }

            const encodedLegacyKey = request.material.recipientSecretKeyOrSeedBase64;
            const recipientSecretKeyOrSeed = encodedLegacyKey === undefined ? null : cryptoWorkerBase64ToBytes(encodedLegacyKey);
            const sharedSelfWrappingKey = request.material.selfWrappingKeyBase64 === undefined
                ? null : cryptoWorkerBase64ToBytes(request.material.selfWrappingKeyBase64);
            return {
                status: 'ok',
                source: 'reference',
                items: request.items.map((item) => {
                    const envelope = cryptoWorkerBase64ToBytes(item.envelopeBase64);
                    if (!envelope) return null;
                    const itemWrappingKey = item.selfWrappingKeyBase64 === undefined
                        ? undefined : cryptoWorkerBase64ToBytes(item.selfWrappingKeyBase64);
                    try {
                        const opened = openEncryptedDataKeyEnvelopeV1({
                            envelope,
                            recipientSecretKeyOrSeed: recipientSecretKeyOrSeed ?? undefined,
                            selfWrappingKey: (itemWrappingKey === undefined ? sharedSelfWrappingKey : itemWrappingKey) ?? undefined,
                        });
                        return opened ? encodeBase64(opened, 'base64') : null;
                    } finally {
                        itemWrappingKey?.fill(0);
                    }
                }),
            };
        },

        async decryptSecretboxJson(request: CryptoWorkerBatchRequest<NativeCryptoWorkerSecretboxJsonItem>) {
            const cancelledResult = cancelled<unknown | null>(request);
            if (cancelledResult) return cancelledResult;

            const items: Array<unknown | null> = [];
            for (const item of request.items) {
                const ciphertext = cryptoWorkerBase64ToBytes(item.ciphertextBase64);
                const key = cryptoWorkerBase64ToBytes(item.keyBase64);
                if (!ciphertext || !key) {
                    items.push(null);
                    continue;
                }
                const decrypted = await new SecretBoxEncryption(key).decrypt([ciphertext]);
                items.push(decrypted[0]);
            }
            return { status: 'ok', source: 'reference', items };
        },

        async decryptAesGcmJson(request: CryptoWorkerBatchRequest<NativeCryptoWorkerAesGcmJsonItem>) {
            const cancelledResult = cancelled<unknown | null>(request);
            if (cancelledResult) return cancelledResult;

            const items: Array<unknown | null> = [];
            for (const item of request.items) {
                const encryptedPayload = cryptoWorkerBase64ToBytes(item.encryptedPayloadBase64);
                const key = cryptoWorkerBase64ToBytes(item.keyBase64);
                if (!encryptedPayload || !key) {
                    items.push(null);
                    continue;
                }
                const decrypted = await new AES256Encryption(key).decrypt([encryptedPayload]);
                items.push(decrypted[0]);
            }
            return { status: 'ok', source: 'reference', items };
        },
    };
}
