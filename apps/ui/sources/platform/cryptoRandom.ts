/**
 * Platform adapter: cryptographically-secure random bytes.
 *
 * Strategy:
 * - App runtime (native + web): use `expo-crypto`.
 *   Expo implements a web-specific version internally (see `ExpoCrypto.web.ts` in Expo SDK),
 *   so we keep behavior consistent across Expo platforms without maintaining our own `.web` fork.
 * - Tests (vitest/node): alias `@/platform/cryptoRandom` to `cryptoRandom.node.ts`.
 *
 * IMPORTANT:
 * - Do NOT import `expo-crypto` from code that runs in node tests unless it’s behind a vitest alias.
 */

import { getRandomValues } from 'expo-crypto';

export { getRandomValues };

export class SecureRandomUnavailableError extends Error {
    override readonly name = 'SecureRandomUnavailableError';
    readonly code = 'secure_random_unavailable';

    constructor(cause: unknown) {
        super('The platform could not provide secure random bytes', { cause });
    }
}

export function getRandomBytes(length: number): Uint8Array {
    // Preserve the Expo byte-count contract used by both existing entry points.
    if (typeof length !== 'number' || !(length >= 0 && length < 1025)) {
        throw new TypeError('Expected a byte count between 0 and 1024');
    }
    const bytes = new Uint8Array(length);
    try {
        return getRandomValues(bytes);
    } catch (cause) {
        throw new SecureRandomUnavailableError(cause);
    }
}

export async function getRandomBytesAsync(length: number): Promise<Uint8Array> {
    return getRandomBytes(length);
}

