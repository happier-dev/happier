import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';

// These identifiers scope shared requests, sockets, and data keys to one bearer credential.
export function createOpaqueTokenCacheKey(): string {
    return encodeBase64(getRandomBytes(16), 'base64url');
}
