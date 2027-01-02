/**
 * Platform adapter: cryptographically-secure random bytes (node).
 *
 * Used by vitest (node environment).
 */

import { randomBytes, webcrypto } from 'node:crypto';

export const getRandomValues = webcrypto.getRandomValues.bind(webcrypto);

export function getRandomBytes(length: number): Uint8Array {
    return new Uint8Array(randomBytes(length));
}

export async function getRandomBytesAsync(length: number): Promise<Uint8Array> {
    return getRandomBytes(length);
}

