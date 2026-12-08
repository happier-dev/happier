import { Platform } from 'react-native';
import { openXWingBoxV1WithPortableKem, type XWingBoxOpenInput } from '@happier-dev/protocol/crypto/xWingBoxV1';

import { runNativeCryptoWorkerBatch } from './nativeCryptoWorkerRouting';
import { NATIVE_CRYPTO_WORKER_OPERATION } from './types';

const capabilityCacheKey = {};
const loadNativeWorker = () => import('./nativeCryptoWorker.native');

/** Opens a contextual box already admitted by its owning flow. */
export async function openContextualXWingBox(input: XWingBoxOpenInput, signal?: AbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) return null;
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return openXWingBoxV1WithPortableKem(input);

    const result = await runNativeCryptoWorkerBatch({
        operation: NATIVE_CRYPTO_WORKER_OPERATION.openXWingBoxV1,
        opensXWing: true,
        signal,
        itemCount: 1,
        payloadBytes: input.envelope.length,
        routing: { mode: 'auto' },
        capabilityCacheKey,
        probe: async () => (await loadNativeWorker()).probeNativeXWingBoxV1(),
        nativeRun: async () => [await (await loadNativeWorker()).openNativeXWingBoxV1(input)],
        referenceRun: async () => [await openXWingBoxV1WithPortableKem(input)],
    });
    return result.items[0] ?? null;
}
