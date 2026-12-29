import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import type { ResourceDataKeyPurpose } from '@happier-dev/protocol/crypto/keyDerivation';

import { openOtherDataKeyEnvelopeBatch } from './openOtherDataKeyEnvelopeBatch';

export type WebCryptoWorkerPayload = Readonly<{
    items: readonly (Uint8Array<ArrayBuffer> | null)[];
    recipientSecretKeyOrSeed?: Uint8Array<ArrayBuffer>;
    selfWrappingKey?: Uint8Array<ArrayBuffer>;
    itemSelfWrappingKeys?: readonly (Uint8Array<ArrayBuffer> | null | undefined)[];
    other?: Readonly<{ recipientSeed: Uint8Array<ArrayBuffer>; purpose: ResourceDataKeyPurpose }>;
}>;

export type WebCryptoWorkerResponse = Readonly<{
    status: 'ready';
}> | Readonly<{
    status: 'ok';
    items: readonly (Uint8Array<ArrayBuffer> | null)[];
    workerDurationMs?: number;
}> | Readonly<{
    status: 'error';
    error: Readonly<{ name: string; message: string }>;
}>;

export type WebCryptoWorkerPort = {
    onmessage: ((event: MessageEvent<WebCryptoWorkerPayload>) => void) | null;
    postMessage: (message: WebCryptoWorkerResponse, transfer: ArrayBuffer[]) => void;
};

/** The transport changes; the authenticated envelope implementation stays canonical. */
export function installWebCryptoWorker(port: WebCryptoWorkerPort): void {
    port.onmessage = async ({ data }) => {
        try {
            const startedAt = performance.now();
            const opened = data.other
                ? await openOtherDataKeyEnvelopeBatch(data.items, data.other.recipientSeed, data.other.purpose)
                : data.items.map((envelope, index) => {
                    if (!envelope) return null;
                    const itemKey = data.itemSelfWrappingKeys?.[index];
                    return openEncryptedDataKeyEnvelopeV1({
                        envelope,
                        recipientSecretKeyOrSeed: data.recipientSecretKeyOrSeed,
                        selfWrappingKey: itemKey === undefined ? data.selfWrappingKey : itemKey ?? undefined,
                    });
                });
            const items = opened.map(item => item?.slice() ?? null);
            port.postMessage({ status: 'ok', items, workerDurationMs: performance.now() - startedAt },
                items.flatMap(item => item ? [item.buffer] : []));
        } catch (error) {
            port.postMessage({
                status: 'error',
                error: error instanceof Error
                    ? { name: error.name, message: error.message }
                    : { name: 'Error', message: 'Web crypto worker failed' },
            }, []);
        } finally {
            data.recipientSecretKeyOrSeed?.fill(0);
            data.selfWrappingKey?.fill(0);
            data.itemSelfWrappingKeys?.forEach(key => key?.fill(0));
            data.other?.recipientSeed.fill(0);
        }
    };
    port.postMessage({ status: 'ready' }, []);
}
