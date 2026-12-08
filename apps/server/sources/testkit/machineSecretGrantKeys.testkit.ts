import { createHash } from 'node:crypto';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

/**
 * Server-spec fixture keys for MachineSecretGrant's `machine-secret-grant` X-Wing recipient.
 *
 * Server specs may not add relative imports of CLI source, so this is the server's own fixture. It only has to
 * agree with itself: a spec seals with `machineSecretGrantTestKeys(signer)` and routes the in-process CLI opener's
 * seed read through `readMachineSecretGrantTestSeedForIdentity`, both derived from the installation's signing seed.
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
            const xWingSeed = new Uint8Array(createHash('sha256').update('happier-server-test:machine-secret-grant:xwing')
                .update(signingSeed).digest());
            return { xWingSeed, xWingPublicKey: await xWingPublicKeyFromSeed(xWingSeed) };
        })();
        derived.set(key, entry);
    }
    const resolved = await entry;
    return { xWingSeed: resolved.xWingSeed.slice(), xWingPublicKey: resolved.xWingPublicKey };
}

/** Substitute for the installed identity file's X-Wing seed read when a spec supplies the identity in memory. */
export async function readMachineSecretGrantTestSeedForIdentity(identity: object): Promise<Uint8Array> {
    if (!('privateKey' in identity) || typeof identity.privateKey !== 'string') {
        throw new Error('The in-memory test identity carries no signing key');
    }
    return (await machineSecretGrantTestKeys(decodeBase64(identity.privateKey, 'base64url'))).xWingSeed;
}
