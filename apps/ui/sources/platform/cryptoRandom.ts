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

export class SecureRandomUnavailableError extends Error {
    constructor(cause: unknown) {
        super('Secure random bytes are unavailable', { cause });
        this.name = 'SecureRandomUnavailableError';
    }
}

export function getRandomBytes(length: number): Uint8Array {
    const byteCount = typeof length === 'number' ? Math.floor(length) : NaN;
    if (!Number.isFinite(byteCount) || byteCount < 0 || byteCount > 1024) {
        throw new TypeError('Expected a byte count in the range 0 to 1024');
    }

    const bytes = new Uint8Array(byteCount);
    try {
        // Expo's getRandomBytes can use Math.random in development without a native sync hook.
        return getRandomValues(bytes);
    } catch (cause) {
        throw new SecureRandomUnavailableError(cause);
    }
}

export async function getRandomBytesAsync(length: number): Promise<Uint8Array> {
    return getRandomBytes(length);
}

