import { encodeHex } from '@/encryption/hex';
import { getRandomBytes } from '@/platform/cryptoRandom';

export function createOpaqueTokenCacheKey(): string {
    const crypto = globalThis.crypto;
    if (typeof crypto?.randomUUID === 'function') {
        return crypto.randomUUID();
    }

    return `tk_${Date.now().toString(36)}_${encodeHex(getRandomBytes(16)).toLowerCase()}`;
}
