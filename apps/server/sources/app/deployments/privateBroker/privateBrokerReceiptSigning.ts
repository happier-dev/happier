import { randomBytes } from 'node:crypto';

import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

export async function readPinnedBrokerReceiptSeed(encoded: string, publicKey: string): Promise<Uint8Array | null> {
    const seed = decodeCanonicalBase64UrlFixedLength(encoded, 32);
    if (!seed) return null;
    if (encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') === publicKey) return seed;
    seed.fill(0);
    return null;
}

export async function signBrokerReceipt(message: Uint8Array, seed: Uint8Array): Promise<string> {
    try {
        return encodeBase64(await signAccountMlDsa65(message, seed, randomBytes), 'base64url');
    } finally {
        seed.fill(0);
    }
}
