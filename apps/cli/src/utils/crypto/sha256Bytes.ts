import { webcrypto } from 'node:crypto';

/** Hashes on a platform thread, so large files hardly hold up the process's other work. */
export async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await webcrypto.subtle.digest('SHA-256', bytes));
}
