import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { BinaryBlobReferenceV1Schema, BinaryBlobStoredContentV1Schema,
    type BinaryBlobReferenceV1, type BinaryBlobStoredContentV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { HappyError } from '@/utils/errors/errors';
import { AES256Encryption } from './encryptor';

type SyncNativeCryptoDigestModule = Readonly<{
    digest?: (algorithm: string, output: Uint8Array, data: Uint8Array) => void;
}>;

const SHA256_DIGEST_BYTES = 32;
const MAX_NATIVE_SYNC_DIGEST_BYTES = 0xffff_ffff;

export type BinaryContentEncryption = Readonly<{
    encryptBytes: (bytes: Uint8Array) => Promise<string>;
    encryptRawBytes?: (bytes: Uint8Array) => Promise<Uint8Array>;
    decryptRawBytes?: (bytes: Uint8Array) => Promise<Uint8Array>;
    decryptBytes: (ciphertext: string) => Promise<Uint8Array>;
}>;

/** Resource adapters supply their admitted DEK; this codec owns only byte framing. */
export function createBinaryContentEncryption(dataKey: Uint8Array): BinaryContentEncryption {
    const cipher = new AES256Encryption(dataKey);
    return {
        encryptBytes: async bytes => encodeBase64(await cipher.encryptBytes(bytes), 'base64'),
        encryptRawBytes: bytes => cipher.encryptBytes(bytes),
        decryptRawBytes: bytes => cipher.decryptBytes(bytes),
        decryptBytes: ciphertext => cipher.decryptBytes(decodeBase64(ciphertext, 'base64')),
    };
}

export function hashBinaryContent(bytes: Uint8Array): string {
    const nativeCrypto = requireOptionalNativeModule<SyncNativeCryptoDigestModule>('ExpoCrypto');
    if (typeof nativeCrypto?.digest === 'function' && bytes.byteLength <= MAX_NATIVE_SYNC_DIGEST_BYTES) {
        const out = new Uint8Array(SHA256_DIGEST_BYTES);
        // Expo JSI TypedArray requires an ArrayBuffer backing; ordinary Uint8Array and subarray views pass zero-copy.
        const input = bytes.buffer instanceof ArrayBuffer ? bytes : new Uint8Array(bytes);
        nativeCrypto.digest('SHA-256', out, input);
        return bytesToHex(out);
    }
    return bytesToHex(sha256(bytes));
}

export async function sealBinaryBytes(bytes: Uint8Array, mode: 'plain' | 'e2ee', encryption: BinaryContentEncryption | null): Promise<Uint8Array> {
    if (mode === 'plain') return bytes;
    if (!encryption) throw new HappyError('File encryption material is unavailable', false, { code: 'binary_content_unavailable' });
    if (encryption.encryptRawBytes) return await encryption.encryptRawBytes(bytes);
    return decodeBase64(await encryption.encryptBytes(bytes), 'base64');
}

export async function sealBinaryContent(bytes: Uint8Array, mode: 'plain' | 'e2ee', encryption: BinaryContentEncryption | null): Promise<BinaryBlobStoredContentV1> {
    if (mode === 'plain') return { t: 'plain', v: encodeBase64(bytes) };
    if (!encryption) throw new HappyError('File encryption material is unavailable', false, { code: 'binary_content_unavailable' });
    return { t: 'encrypted', c: await encryption.encryptBytes(bytes) };
}

/** Explicit mode and plaintext integrity are checked before returning any bytes. */
export async function openBinaryContent(input: Readonly<{
    reference: BinaryBlobReferenceV1;
    content: BinaryBlobStoredContentV1;
    mode: 'plain' | 'e2ee';
    encryption: BinaryContentEncryption | null;
}>): Promise<Uint8Array> {
    const reference = BinaryBlobReferenceV1Schema.parse(input.reference);
    const content = BinaryBlobStoredContentV1Schema.parse(input.content);
    if ((input.mode === 'plain') !== (content.t === 'plain')) throw new HappyError('File does not match its resource mode', false,
        { code: 'binary_account_mode_mismatch' });
    let bytes: Uint8Array;
    try {
        if (content.t === 'plain') bytes = decodeBase64(content.v);
        else {
            if (!input.encryption) throw new Error('Encryption material unavailable');
            bytes = await input.encryption.decryptBytes(content.c);
        }
    } catch {
        throw new HappyError('File content is unavailable', false, { code: 'binary_content_unavailable' });
    }
    return verifyBinaryContent(reference, bytes);
}

/** Raw transports use the persisted mode and verify the plaintext reference when one exists. */
export async function openBinaryBytes(input: Readonly<{
    reference: BinaryBlobReferenceV1 | undefined;
    bytes: Uint8Array;
    mode: 'plain' | 'e2ee';
    encryption: BinaryContentEncryption | null;
}>): Promise<Uint8Array> {
    const reference = input.reference === undefined ? undefined : BinaryBlobReferenceV1Schema.parse(input.reference);
    let bytes = input.bytes;
    if (input.mode === 'e2ee') {
        try {
            if (!input.encryption) throw new Error('Encryption material unavailable');
            bytes = input.encryption.decryptRawBytes
                ? await input.encryption.decryptRawBytes(bytes)
                : await input.encryption.decryptBytes(encodeBase64(bytes, 'base64'));
        } catch {
            throw new HappyError('File content is unavailable', false, { code: 'binary_content_unavailable' });
        }
    }
    return reference ? verifyBinaryContent(reference, bytes) : bytes;
}

function verifyBinaryContent(reference: BinaryBlobReferenceV1, bytes: Uint8Array): Uint8Array {
    if (bytes.length !== reference.sizeBytes || hashBinaryContent(bytes) !== reference.sha256) throw new HappyError('File integrity check failed', false,
        { code: 'binary_content_unavailable' });
    return bytes;
}
