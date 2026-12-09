/**
 * Platform adapter: HMAC-SHA512.
 *
 * Strategy:
 * - App runtime (native + web): implement HMAC via platform `digest('SHA-512', ...)`.
 * - Tests (vitest/node): alias `@/platform/hmacSha512` to `hmacSha512.node.ts`.
 */

import { Platform } from 'react-native';

import { digest } from './digest';

const BLOCK_SIZE = 128; // SHA-512 block size in bytes
const OPAD = 0x5c;
const IPAD = 0x36;

const importedHmacKeyCacheBySubtle = new WeakMap<SubtleCrypto, WeakMap<Uint8Array, Promise<CryptoKey>>>();

function toWebCryptoBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    if (bytes.buffer instanceof ArrayBuffer) {
        return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    return new Uint8Array(bytes);
}

function getWebCryptoSubtleForHmac(): SubtleCrypto | null {
    if (Platform.OS !== 'web') return null;
    const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
    if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.sign !== 'function') {
        return null;
    }
    return subtle;
}

function importHmacSha512Key(subtle: SubtleCrypto, key: Uint8Array): Promise<CryptoKey> {
    let byKey = importedHmacKeyCacheBySubtle.get(subtle);
    if (!byKey) {
        byKey = new WeakMap<Uint8Array, Promise<CryptoKey>>();
        importedHmacKeyCacheBySubtle.set(subtle, byKey);
    }
    const cached = byKey.get(key);
    if (cached) return cached;
    const imported = subtle.importKey(
        'raw',
        toWebCryptoBufferSource(key),
        { name: 'HMAC', hash: 'SHA-512' },
        false,
        ['sign'],
    );
    byKey.set(key, imported);
    void imported.catch(() => {
        if (byKey!.get(key) === imported) byKey!.delete(key);
    });
    return imported;
}

export async function hmacSha512(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    // WebCrypto rejects 0-length HMAC keys; empty keys fall through to the RFC 2104 digest path.
    if (key.byteLength > 0) {
        const subtle = getWebCryptoSubtleForHmac();
        if (subtle) {
            const cryptoKey = await importHmacSha512Key(subtle, key);
            const sig = await subtle.sign('HMAC', cryptoKey, toWebCryptoBufferSource(data));
            return new Uint8Array(sig);
        }
    }

    // Prepare key
    let actualKey = key;
    if (key.length > BLOCK_SIZE) {
        actualKey = await digest('SHA-512', new Uint8Array(key));
    }

    // Write XORed inner/outer key pads directly into the digest buffers (avoids 3 intermediate buffers).
    const innerData = new Uint8Array(BLOCK_SIZE + data.length);
    const outerData = new Uint8Array(BLOCK_SIZE + 64);
    const keyLen = actualKey.length;
    for (let i = 0; i < keyLen; i += 1) {
        const k = actualKey[i]!;
        innerData[i] = k ^ IPAD;
        outerData[i] = k ^ OPAD;
    }
    if (keyLen < BLOCK_SIZE) {
        innerData.fill(IPAD, keyLen, BLOCK_SIZE);
        outerData.fill(OPAD, keyLen, BLOCK_SIZE);
    }

    // Inner hash: SHA512(innerKey || data)
    innerData.set(data, BLOCK_SIZE);
    const innerHash = await digest('SHA-512', innerData);

    // Outer hash: SHA512(outerKey || innerHash)
    outerData.set(innerHash, BLOCK_SIZE);
    return await digest('SHA-512', outerData);
}
