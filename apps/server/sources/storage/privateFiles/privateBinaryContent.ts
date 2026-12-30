import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { z } from 'zod/mini';
import * as privacyKit from 'privacy-kit';
import type { BinaryBlobStoredContentV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { encryptBytes, decryptBytes, encryptBytesChunks, symmetricEnvelopeOverheadBytes } from '@/modules/encrypt';
import type { PrivateFileWrite } from './privateFiles';
import { readEncryptionFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { readPrivateFile } from '@/storage/blob/files';

const PlainBinaryFileSchema = createStoredReadSchema(z.discriminatedUnion('t', [
    z.strictObject({ t: z.literal('plain'), v: z.string() }),
    z.strictObject({ t: z.literal('sealed_v1'), c: z.string() }),
]));

/** Only a successfully staged transfer supplies the temp file and its measured facts. */
export type PrivateBinaryContentInput = BinaryBlobStoredContentV1 | Readonly<{
    t: BinaryBlobStoredContentV1['t'];
    staged: Readonly<{ tempPath: string; sizeBytes: number; sha256: string }>;
}>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const EMPTY_BUFFER = Buffer.alloc(0);
const CLOSING_JSON_SUFFIX = Buffer.from('"}');

function encodeBase64Buffer(bytes: Uint8Array): string {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function asArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    if (bytes.buffer instanceof ArrayBuffer) {
        return bytes as Uint8Array<ArrayBuffer>;
    }
    return new Uint8Array(bytes);
}

async function* stagedFileChunks(path: string): AsyncGenerator<Uint8Array> {
    for await (const chunk of createReadStream(path)) yield chunk;
}

async function* base64JsonChunks(prefix: string, chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    yield Buffer.from(prefix);
    // Base64 groups three input bytes. Only the final quantum can add padding.
    let carry: Buffer = EMPTY_BUFFER;
    for await (const chunk of chunks) {
        const bytes = carry.byteLength ? Buffer.concat([carry, chunk]) : chunk;
        const end = bytes.byteLength - bytes.byteLength % 3;
        if (end) yield Buffer.from(encodeBase64Buffer(bytes.subarray(0, end)));
        carry = end === bytes.byteLength ? EMPTY_BUFFER : Buffer.from(bytes.subarray(end));
    }
    if (carry.byteLength) yield Buffer.from(encodeBase64Buffer(carry));
    yield CLOSING_JSON_SUFFIX;
}

function plainBinaryLayout(sizeBytes: number) {
    const sealed = readEncryptionFeatureEnv(process.env).plainAccountArtifactsAtRest !== 'none';
    const prefix = sealed ? '{"t":"sealed_v1","c":"' : '{"t":"plain","v":"';
    const wrappedBytes = sizeBytes + (sealed ? symmetricEnvelopeOverheadBytes : 0);
    return { sealed, prefix, byteLength: prefix.length + 4 * Math.ceil(wrappedBytes / 3) + CLOSING_JSON_SUFFIX.length };
}

export function readStagedPrivateBinaryStoredSize(t: BinaryBlobStoredContentV1['t'], sizeBytes: number): number {
    return t === 'encrypted' ? sizeBytes : plainBinaryLayout(sizeBytes).byteLength;
}

/** Resource adapters supply their established at-rest namespace, never authorization. */
export function preparePrivateBinaryContent(path: string[], content: PrivateBinaryContentInput): Readonly<{
    stored: PrivateFileWrite; sizeBytes: number; contentSha256: string;
}> {
    if ('staged' in content) {
        const { tempPath, sizeBytes, sha256 } = content.staged;
        const chunks = stagedFileChunks(tempPath);
        if (content.t === 'encrypted') return { stored: { chunks, byteLength: sizeBytes }, sizeBytes, contentSha256: sha256 };
        const { sealed, prefix, byteLength } = plainBinaryLayout(sizeBytes);
        const stored = { chunks: base64JsonChunks(prefix, sealed ? encryptBytesChunks(path, chunks) : chunks), byteLength };
        return { stored, sizeBytes, contentSha256: sha256 };
    }

    const sealed = content.t === 'plain' && readEncryptionFeatureEnv(process.env).plainAccountArtifactsAtRest !== 'none';
    const bytes = asArrayBufferBytes(privacyKit.decodeBase64(content.t === 'plain' ? content.v : content.c));
    const wrapper = sealed ? { t: 'sealed_v1', c: encodeBase64Buffer(encryptBytes(path, bytes)) } : content;
    const stored = content.t === 'encrypted' ? bytes : textEncoder.encode(JSON.stringify(wrapper));
    return { stored, sizeBytes: bytes.byteLength, contentSha256: createHash('sha256').update(bytes).digest('hex') };
}

/** Explicit persisted mode selects decoding; opaque ciphertext never falls back to Plain. */
export async function openPrivateBinaryContent(path: string[], row: Readonly<{
    storageKey: string; encryptionMode: string;
}>): Promise<Uint8Array> {
    const stored = await readPrivateFile(row.storageKey);
    if (row.encryptionMode === 'e2ee') return stored;
    if (row.encryptionMode !== 'plain') throw new Error('Private binary content mode is unavailable');
    const parsed = PlainBinaryFileSchema.parse(JSON.parse(textDecoder.decode(stored)));
    return parsed.t === 'plain' ? asArrayBufferBytes(privacyKit.decodeBase64(parsed.v))
        : asArrayBufferBytes(decryptBytes(path, asArrayBufferBytes(privacyKit.decodeBase64(parsed.c))));
}
