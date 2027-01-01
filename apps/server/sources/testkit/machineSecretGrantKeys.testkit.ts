import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationXWingSeedFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

/**
 * Server-spec fixture keys for MachineSecretGrant's `machine-secret-grant` X-Wing recipient.
 *
 * A spec seals with `machineSecretGrantTestKeys(signer)` and routes the in-process CLI opener's
 * seed read through `readMachineSecretGrantTestSeedForIdentity`, both derived from the installation's
 * public key, as every other test installation is.
 */
export type MachineSecretGrantTestKeys = Readonly<{
    /** A fresh copy per call: production openers may zero the seed they are handed. */
    xWingSeed: Uint8Array;
    xWingPublicKey: Uint8Array;
}>;

const derived = new Map<string, Promise<Readonly<{ xWingSeed: Uint8Array; xWingPublicKey: Uint8Array }>>>();

/** The public X-Wing recipient for an installation X-Wing seed. */
export async function xWingPublicKeyFromSeed(xWingSeed: Uint8Array): Promise<Uint8Array> {
    const recipient = await createXWingDraft11Recipient(xWingSeed);
    recipient.secretKey.fill(0);
    return recipient.publicKey;
}

/** Grant keys for an Ed25519 signing seed (a 64-byte secret key is reduced to its seed). */
export async function machineSecretGrantTestKeys(signingSecretKey: Uint8Array): Promise<MachineSecretGrantTestKeys> {
    if (!(signingSecretKey instanceof Uint8Array)) throw new Error('machineSecretGrantTestKeys needs a signing seed');
    const signingSeed = signingSecretKey.slice(0, 32);
    const key = Buffer.from(signingSeed).toString('hex');
    let entry = derived.get(key);
    if (!entry) {
        entry = (async () => {
            const xWingSeed = installationXWingSeedFixture(installationKeyPairFixture(signingSeed).publicKey);
            return { xWingSeed, xWingPublicKey: await xWingPublicKeyFromSeed(xWingSeed) };
        })();
        derived.set(key, entry);
    }
    const resolved = await entry;
    return { xWingSeed: resolved.xWingSeed.slice(), xWingPublicKey: resolved.xWingPublicKey };
}

/** Substitute for the installed identity file's X-Wing seed read when a spec supplies the identity in memory. */
export async function readMachineSecretGrantTestSeedForIdentity(
    identity: Readonly<{ publicKey: string; privateKey?: string }>): Promise<Uint8Array> {
    return installationXWingSeedFixture(identity.privateKey === undefined ? decodeBase64(identity.publicKey, 'base64url')
        : deriveMachineInstallationMlDsa65PublicKey(decodeBase64(identity.privateKey, 'base64url')));
}
