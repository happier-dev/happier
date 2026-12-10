import { openXWingBoxV1WithPortableKem, type XWingBoxOpenInput } from '@happier-dev/protocol/crypto/xWingBoxV1';

/** Opens a contextual box already admitted by its owning flow (portable WebCrypto/KEM on web). */
export async function openContextualXWingBox(input: XWingBoxOpenInput, signal?: AbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) return null;
    return openXWingBoxV1WithPortableKem(input);
}
