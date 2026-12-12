import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol';

export type MediaImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/svg+xml';

type CopiedImage = Readonly<{ mediaType: MediaImageMime; contentBase64: string }>;
type CopyError = 'image_unavailable' | 'image_too_large';
const refusal = (error: CopyError) => ({ ok: false, error }) as const;

/** Read one provider-owned image through the existing openable-content byte boundary. */
export async function fetchMediaImageCopy<T extends MediaImageMime>(url: string, mediaTypes: readonly T[], signal: AbortSignal): Promise<
    Readonly<{ ok: true; value: CopiedImage & { mediaType: T } }> | ReturnType<typeof refusal>
> {
    try {
        const response = await fetch(url, { redirect: 'error', signal });
        const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim();
        const mediaType = mediaTypes.find(candidate => candidate === mime);
        if (!response.ok || !response.body || !mediaType) {
            await response.body?.cancel().catch(() => undefined);
            return refusal('image_unavailable');
        }
        if (Number(response.headers.get('content-length')) > HARD_OPENABLE_CONTENT_MAX_BYTES_V1) {
            await response.body.cancel().catch(() => undefined);
            return refusal('image_too_large');
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
            while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                length += chunk.value.byteLength;
                if (length > HARD_OPENABLE_CONTENT_MAX_BYTES_V1) {
                    await reader.cancel().catch(() => undefined);
                    return refusal('image_too_large');
                }
                chunks.push(chunk.value);
            }
        } finally {
            reader.releaseLock();
        }
        if (!length) return refusal('image_unavailable');
        return { ok: true, value: { mediaType, contentBase64: Buffer.concat(chunks, length).toString('base64') } };
    } catch {
        return refusal('image_unavailable');
    }
}
