import { createPrivateKey, createPublicKey, sign } from 'node:crypto';

import { ED25519_SECRET_KEY_BYTES } from '@happier-dev/protocol/crypto/ed25519';

const RAW_PRIVATE_KEY_BYTES = 32;
// RFC 8410 §7. AlgorithmIdentifier contains only the OID, and the private
// key is a 32-byte OCTET STRING inside the PKCS#8 privateKey OCTET STRING.
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

function importPrivateKey(rawKey: Uint8Array, prefix: Buffer) {
    const der = Buffer.concat([prefix, rawKey]);
    try {
        return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    } finally {
        der.fill(0);
    }
}

function exportRawPublicKey(privateKey: ReturnType<typeof createPrivateKey>): Uint8Array {
    // RFC 8410 §4. The final 32 bytes of SubjectPublicKeyInfo are the raw key.
    return new Uint8Array(createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-RAW_PRIVATE_KEY_BYTES));
}

/** Matches the protocol Ed25519 signer, which takes only the seed from seed || publicKey. */
export function signCliEd25519Message(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
    if (secretKey.length !== ED25519_SECRET_KEY_BYTES) {
        throw new Error(`Invalid Ed25519 secret key length: expected ${ED25519_SECRET_KEY_BYTES} bytes`);
    }
    const key = importPrivateKey(secretKey.subarray(0, RAW_PRIVATE_KEY_BYTES), ED25519_PKCS8_PREFIX);
    return new Uint8Array(sign(null, message, key));
}

export function deriveCliX25519PublicKey(secretKey: Uint8Array): Uint8Array {
    if (!(secretKey instanceof Uint8Array)) throw new TypeError('unexpected type, use Uint8Array');
    if (secretKey.length !== RAW_PRIVATE_KEY_BYTES) throw new Error('bad secret key size');
    return exportRawPublicKey(importPrivateKey(secretKey, X25519_PKCS8_PREFIX));
}
