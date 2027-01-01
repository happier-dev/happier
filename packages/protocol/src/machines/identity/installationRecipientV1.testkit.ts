import { sha256 } from '@noble/hashes/sha2.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../crypto/accountMlDsa65WireSizes.js';
import { deriveEd25519KeyPair } from '../../crypto/ed25519.js';
import { ml_kem768_x25519 as kem } from '@noble/post-quantum/hybrid.js';
import type { InstallationRecipientV1, InstallationXWingOpenerV1 } from '../../sessions/creation/sessionRequesterBootstrapV1.js';
import { computeMachineInstallationKeyFingerprintsV1 } from './installationKeySchemas.js';
import { deriveMachineInstallationMlDsa65PublicKey } from './installationSignature.js';

/** The ML-DSA-65 key of each test computer under the Ed25519 key that names it, as the identity file on a real one finds it. */
const keysByName = new Map<string, Uint8Array>();

/**
 * A computer's keys from one 32-byte seed: `secretKey` is the 64 bytes it stores, `publicKey` the ML-DSA-65 key derived
 * from them that every proof, pin and binding names, `ed25519PublicKey` the key that only names a computer from 0.2.
 */
export function installationKeyPairFixture(seed: Uint8Array = crypto.getRandomValues(new Uint8Array(32))) {
    const { publicKey: ed25519PublicKey, secretKey } = deriveEd25519KeyPair(seed);
    const publicKey = deriveMachineInstallationMlDsa65PublicKey(secretKey);
    keysByName.set(encodeBase64(ed25519PublicKey), publicKey);
    return { publicKey, secretKey, ed25519PublicKey };
}

type InstallationKeysFixture = Readonly<{ publicKey?: Uint8Array | string; secretKey?: Uint8Array; privateKey?: string }>;

/** From the stored secret where the test has it, or by the Ed25519 key of a computer `installationKeyPairFixture` made. */
function publicKeyOf(keys: InstallationKeysFixture): Uint8Array {
    const secretKey = keys.secretKey ?? (keys.privateKey === undefined ? undefined : decodeBase64(keys.privateKey, 'base64url'));
    const named = typeof keys.publicKey === 'string' ? decodeBase64(keys.publicKey, 'base64url') : keys.publicKey;
    const publicKey = secretKey ? deriveMachineInstallationMlDsa65PublicKey(secretKey)
        : keysByName.get(encodeBase64(named ?? new Uint8Array())) ?? named;
    if (publicKey?.length !== ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) {
        throw new Error('A test installation needs its stored secret or its ML-DSA-65 public key; see installationKeyPairFixture');
    }
    return publicKey;
}

/** One ML-DSA-65 key always gets the same X-Wing key here; in a real installation the two are independent. */
export const installationXWingSeedFixture = (publicKey: Uint8Array): Uint8Array => sha256(publicKeyOf({ publicKey }));
const pairOf = (publicKey: Uint8Array) => kem.keygen(installationXWingSeedFixture(publicKey));

/** What a sender uses to seal to a test installation. Its keys are the same under every installation ID. */
export function installationRecipientFixture(keys: InstallationKeysFixture, _installationId?: string): InstallationRecipientV1 {
    const installationMlDsa65PublicKey = publicKeyOf(keys);
    return { installationMlDsa65PublicKey, installationXWing: { publicKey: pairOf(installationMlDsa65PublicKey).publicKey, kem } };
}

/** What a pin names of the same test installation. */
export function installationKeyFingerprintsFixture(publicKey: Uint8Array) {
    return computeMachineInstallationKeyFingerprintsV1({ installationMlDsa65PublicKey: publicKeyOf({ publicKey }),
        installationXWingPublicKey: pairOf(publicKey).publicKey });
}

/** What the same test computer writes about its keys into its own Machine content. */
export function machineMetadataKeysFixture(key: Uint8Array | string) {
    return installationKeyFingerprintsFixture(publicKeyOf({ publicKey: key }));
}

/** What the same test installation uses to open. */
export function installationXWingFixture(secretKey: Uint8Array): InstallationXWingOpenerV1 {
    return { recipient: pairOf(publicKeyOf({ secretKey })), kem };
}

/** The keys as a Home names them (from a key pair, or an installation's own identity record) beside an authorization, a wake or an enrollment. */
export function installationRecipientAnswerFixture(keys: InstallationKeysFixture, installationId: string | null = 'installation') {
    if (installationId === null) throw new Error('The test Machine names no installation');
    const { installationMlDsa65PublicKey, installationXWing } = installationRecipientFixture(keys);
    return { installationId, installationMlDsa65PublicKey: encodeBase64(installationMlDsa65PublicKey, 'base64url'),
        installationXWingPublicKey: encodeBase64(installationXWing.publicKey, 'base64url') };
}

/** The same keys where the installation is named elsewhere, as beside a wake. */
export function installationKeysAnswerFixture(...input: Parameters<typeof installationRecipientAnswerFixture>) {
    const { installationId: _installationId, ...keys } = installationRecipientAnswerFixture(...input);
    return keys;
}

/** The keys in a Machine row. A Home writes the Ed25519 key, the computer's name, in standard base64. */
export function machineRowKeysFixture(keys: InstallationKeysFixture, installationId?: string | null) {
    const secretKey = keys.secretKey ?? (keys.privateKey === undefined ? undefined : decodeBase64(keys.privateKey, 'base64url'));
    return { ...installationKeysAnswerFixture(keys, installationId),
        ...(secretKey ? { installationPublicKey: encodeBase64(secretKey.subarray(32), 'base64') } : {}) };
}

/** The same key as a Home stores it beside the computer's signing key. */
export function installationXWingPublicKeyFixture(publicKey: Uint8Array): Uint8Array<ArrayBuffer> {
    return new Uint8Array(pairOf(publicKey).publicKey);
}
