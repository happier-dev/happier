// Vitest/node stub for `rn-encryption`.
// The real package dynamically selects a native implementation that depends on React Native internals (Flow syntax),
// which isn't compatible with our Vitest node environment.

import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import * as web from 'web-secure-encryption';

export const {
    generateAESKey,
    decryptAES,
    decryptAsyncAES,
    encryptRSA,
    decryptRSA,
    encryptAsyncRSA,
    decryptAsyncRSA,
    generateRSAKeyPair,
    generateHMACKey,
    hmacSHA256,
    hmacSHA512,
    hashSHA256,
    hashSHA512,
    generateRandomString,
    base64Encode,
    base64Decode,
    generateECDSAKeyPair,
    signDataECDSA,
    verifySignatureECDSA,
    getPublicECDSAKey,
} = web;

// Preserve the web adapter's payload format without spreading ciphertext into a call.
export async function encryptAES(data: string, keyBase64: string): Promise<string> {
    const plaintext = new TextEncoder().encode(data);
    const payload = await sealAesGcmPayloadWebCrypto(plaintext, decodeBase64(keyBase64));
    return encodeBase64(payload);
}

export { encryptAES as encryptAsyncAES };

export function encryptFile(): never {
    throw new Error('encryptFile is not available in Vitest');
}

export function decryptFile(): never {
    throw new Error('decryptFile is not available in Vitest');
}

export function getPublicRSAkey(): never {
    throw new Error('getPublicRSAkey is not available in Vitest');
}

