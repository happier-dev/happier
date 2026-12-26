import { sha256 } from '@noble/hashes/sha2.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { ed25519 } from '@noble/curves/ed25519';
import { ml_kem768_x25519 as kem } from '@noble/post-quantum/hybrid.js';
import type { InstallationRecipientV1, InstallationXWingOpenerV1 } from '../../sessions/creation/sessionRequesterBootstrapV1.js';
import { signMachineInstallationXWingKeyV1 } from './installationXWingKeySignatureV1.js';

/** One Ed25519 key always gets the same X-Wing key here; in a real installation the two are independent. */
export const installationXWingSeedFixture = (installationPublicKey: Uint8Array): Uint8Array => sha256(installationPublicKey);
const pairOf = (installationPublicKey: Uint8Array) => kem.keygen(installationXWingSeedFixture(installationPublicKey));

/** What a sender uses to seal to a test installation; with its secret key, the installation also signed its X-Wing key. */
export function installationRecipientFixture(keys: Readonly<{ publicKey: Uint8Array; secretKey?: Uint8Array }>,
    installationId = 'installation'): InstallationRecipientV1 {
    const { publicKey } = pairOf(keys.publicKey);
    return { installationPublicKey: keys.publicKey, installationXWing: { publicKey, kem },
        ...(keys.secretKey ? { installationXWingKeySignature: signMachineInstallationXWingKeyV1(
            { installationId, installationXWingPublicKey: encodeBase64(publicKey, 'base64url') }, keys.secretKey) } : {}) };
}

/** What the same test installation uses to open. */
export function installationXWingFixture(secretKey: Uint8Array): InstallationXWingOpenerV1 {
    return { recipient: pairOf(ed25519.getPublicKey(secretKey.slice(0, 32))), kem };
}

/** The keys as a Home names them (from a key pair, or an installation's own identity record) beside an authorization, a wake or an enrollment. */
export function installationRecipientAnswerFixture(keys: Readonly<{ publicKey: Uint8Array | string; secretKey?: Uint8Array; privateKey?: string }>,
    installationId: string | null = 'installation') {
    if (installationId === null) throw new Error('The test Machine names no installation');
    const publicKey = typeof keys.publicKey === 'string' ? decodeBase64(keys.publicKey, 'base64url') : keys.publicKey;
    const { installationXWing, installationXWingKeySignature } = installationRecipientFixture({ publicKey,
        secretKey: keys.secretKey ?? (keys.privateKey === undefined ? undefined : decodeBase64(keys.privateKey, 'base64url')) }, installationId);
    return { installationId, installationPublicKey: encodeBase64(publicKey, 'base64url'),
        installationXWingPublicKey: encodeBase64(installationXWing.publicKey, 'base64url'),
        ...(installationXWingKeySignature ? { installationXWingKeySignature } : {}) };
}

/** The same keys where the installation is named elsewhere, as beside a wake. */
export function installationKeysAnswerFixture(...input: Parameters<typeof installationRecipientAnswerFixture>) {
    const { installationId: _installationId, ...keys } = installationRecipientAnswerFixture(...input);
    return keys;
}

/** The keys in a Machine row, whose Ed25519 key a Home writes in standard base64. */
export function machineRowKeysFixture(...input: Parameters<typeof installationRecipientAnswerFixture>) {
    const { installationPublicKey, ...keys } = installationKeysAnswerFixture(...input);
    return { ...keys, installationPublicKey: encodeBase64(decodeBase64(installationPublicKey, 'base64url'), 'base64') };
}

/** The same key as a Home stores it beside the computer's Ed25519 key. */
export function installationXWingPublicKeyFixture(installationPublicKey: Uint8Array): Uint8Array<ArrayBuffer> {
    return new Uint8Array(pairOf(installationPublicKey).publicKey);
}
