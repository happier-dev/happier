import { createPrivateKey, createPublicKey, sign } from 'node:crypto';

import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/accountMlDsa65WireSizes';
import { ED25519_SECRET_KEY_BYTES } from '@happier-dev/protocol/crypto/ed25519';
import { deriveMachineInstallationMlDsa65Seed } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';

const RAW_PRIVATE_KEY_BYTES = 32;
// RFC 8410 §7. AlgorithmIdentifier contains only the OID, and the private
// key is a 32-byte OCTET STRING inside the PKCS#8 privateKey OCTET STRING.
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
// RFC 9881 §6. The private key is the 32-byte seed alone, tagged [0] inside the PKCS#8 privateKey OCTET STRING.
const ML_DSA_65_PKCS8_PREFIX = Buffer.from('3034020100300b060960864801650304031204228020', 'hex');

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

let nativeMlDsa65: boolean | undefined;

/** Node before 24.7 and builds with an older OpenSSL have no ML-DSA. The library then does the same work, about ten times slower. */
function importMlDsa65Seed(seed: Uint8Array) {
    if (seed.length !== RAW_PRIVATE_KEY_BYTES) throw new RangeError('Invalid ML-DSA-65 seed length');
    if (nativeMlDsa65 === false) return null;
    try {
        const key = importPrivateKey(seed, ML_DSA_65_PKCS8_PREFIX);
        nativeMlDsa65 = true;
        return key;
    } catch (error) {
        // A seed of the right length always imports, so only a runtime without the algorithm fails here.
        if (nativeMlDsa65) throw error;
        nativeMlDsa65 = false;
        return null;
    }
}

/** Matches `signMlDsa65` of the protocol: either one checks the other's signatures. */
export function signCliMlDsa65Message(message: Uint8Array, seed: Uint8Array): Uint8Array {
    const key = importMlDsa65Seed(seed);
    return key ? new Uint8Array(sign(null, message, key)) : signMlDsa65(message, seed);
}

export function deriveCliMlDsa65PublicKey(seed: Uint8Array): Uint8Array {
    const key = importMlDsa65Seed(seed);
    // The raw key ends SubjectPublicKeyInfo here too.
    return key ? new Uint8Array(createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES))
        : deriveMlDsa65PublicKey(seed);
}

/** The signer the command line passes to every proof of this computer. `installationSecretKey` is the whole stored secret. */
export function signCliMachineInstallationMessage(message: Uint8Array, installationSecretKey: Uint8Array): Uint8Array {
    const seed = deriveMachineInstallationMlDsa65Seed(installationSecretKey);
    try {
        return signCliMlDsa65Message(message, seed);
    } finally {
        seed.fill(0);
    }
}

/** This computer's ML-DSA-65 public key, as its registration, pins and bindings name it. */
export function deriveCliMachineInstallationMlDsa65PublicKey(installationSecretKey: Uint8Array): Uint8Array {
    const seed = deriveMachineInstallationMlDsa65Seed(installationSecretKey);
    try {
        return deriveCliMlDsa65PublicKey(seed);
    } finally {
        seed.fill(0);
    }
}
