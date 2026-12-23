export type EncodedImage = Readonly<{ mimeType: 'image/webp' | 'image/jpeg'; bytes: Uint8Array<ArrayBuffer> }>;

/** Encode the decoded picture at `quality` (0-1) and `scale` of its own size. */
type Encode = (quality: number, scale: number) => EncodedImage | Promise<EncodedImage>;

const READABLE_QUALITIES = [0.8, 0.5];

/** Small text survives a lower quality better than a smaller size, so size goes down last. */
export async function encodeToFit(maxBytes: number, encode: Encode): Promise<EncodedImage> {
    let encoded!: EncodedImage;
    for (const quality of READABLE_QUALITIES) {
        encoded = await encode(quality, 1);
        if (encoded.bytes.length <= maxBytes) return encoded;
    }
    for (let scale = 1; encoded.bytes.length > maxBytes;) {
        // The next size follows from how far this one missed; each step still gets clearly smaller.
        scale *= Math.min(0.9, Math.sqrt(maxBytes / encoded.bytes.length));
        encoded = await encode(READABLE_QUALITIES.at(-1)!, scale);
    }
    return encoded;
}
