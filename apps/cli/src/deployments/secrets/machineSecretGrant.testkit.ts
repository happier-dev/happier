import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { installationXWingSeedFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomBytes } from 'node:crypto';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { vi } from 'vitest';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';

export const machineSecretGrantTestIssuer = { homeId: 'home', accountId: 'account' };

/** The stored form of the mark an encrypted Environment gives a secret, a platform target or a deployment. */
export const environmentSecretMarkFixture = (value: string, use: 'grant' | 'target' | 'deployment') =>
    createHash('sha256').update(`happier:environment-secret-mark:v1\0${use}\0${value}`).digest('hex');

/** One installation's grant keys: its signing key and its independent `machine-secret-grant` X-Wing recipient. */
export type MachineSecretGrantTestInstallation = Readonly<{
    seed: Uint8Array;
    publicKey: Uint8Array;
    /** A fresh copy per call: production openers may zero the seed they are handed. */
    xWingSeed: Uint8Array;
    xWingPublicKey: Uint8Array;
    /** Wire projection of both public keys, as the secret launch admission returns them. */
    wire: Readonly<{ mlDsa65PublicKey: string; xWingPublicKey: string }>;
}>;

const derived = new Map<string, Promise<Omit<MachineSecretGrantTestInstallation, 'seed'>>>();

async function recipientFromXWingSeed(xWingSeed: Uint8Array): Promise<Uint8Array> {
    const recipient = await createXWingDraft11Recipient(xWingSeed);
    recipient.secretKey.fill(0);
    return recipient.publicKey;
}

/**
 * A fixture installation for a signing seed (random when omitted). The X-Wing seed is derived from its
 * public key, so a test holding only the signer (e.g. `keyPair.secretKey.subarray(0, 32)`) reaches the same
 * recipient for sealing and opening.
 */
export async function machineSecretGrantTestKeys(seed?: Uint8Array): Promise<MachineSecretGrantTestInstallation> {
    // An explicit but undefined seed is a fixture bug (e.g. a public-key-only object's `.secretKey`), never "random".
    if (arguments.length > 0 && !(seed instanceof Uint8Array)) throw new Error('machineSecretGrantTestKeys needs a signing seed');
    const signingSeed = (seed ?? new Uint8Array(randomBytes(32))).slice(0, 32);
    const key = Buffer.from(signingSeed).toString('hex');
    let entry = derived.get(key);
    if (!entry) {
        entry = (async () => {
            const { publicKey } = installationKeyPairFixture(signingSeed);
            const xWingSeed = installationXWingSeedFixture(publicKey);
            const xWingPublicKey = await recipientFromXWingSeed(xWingSeed);
            return { publicKey, xWingSeed, xWingPublicKey, wire: { mlDsa65PublicKey: encodeBase64(publicKey, 'base64url'),
                xWingPublicKey: encodeBase64(xWingPublicKey, 'base64url') } };
        })();
        derived.set(key, entry);
    }
    const resolved = await entry;
    return { ...resolved, seed: signingSeed, xWingSeed: resolved.xWingSeed.slice() };
}

/** The fixture keys of an in-memory test identity, derived from that identity's own signing seed. */
export async function machineSecretGrantTestKeysForIdentity(
    identity: Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'>,
): Promise<MachineSecretGrantTestInstallation> {
    if (!('privateKey' in identity) || typeof identity.privateKey !== 'string') {
        throw new Error('The in-memory test identity carries no signing key');
    }
    return await machineSecretGrantTestKeys(decodeBase64(identity.privateKey, 'base64url'));
}

const enrolled = new Map<string, Uint8Array>();

/** An installation enrolled for real in its own process keeps the seed it registered there. */
export function keepEnrolledInstallationXWingSeed(identity: Pick<MachineInstallationIdentityV1, 'publicKey'>, xWingSeed: Uint8Array): void {
    enrolled.set(identity.publicKey, xWingSeed);
}

/**
 * Substitute for the installed identity file's X-Wing seed read when a test supplies the identity in memory: the
 * recipient is derived from that identity's keys, matching `machineSecretGrantTestKeys`. Only a computer that no key
 * fixture made is looked up in the stored identity, so a test that counts those reads counts none from here.
 */
export async function readMachineSecretGrantTestSeedForIdentity(
    identity: Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'> & Readonly<{ privateKey?: string | Uint8Array }>,
): Promise<Uint8Array> {
    const kept = enrolled.get(identity.publicKey);
    if (kept) return kept.slice();
    const fromSecret = (privateKey: string | Uint8Array) => installationXWingSeedFixture(installationKeyPairFixture(
        (typeof privateKey === 'string' ? decodeBase64(privateKey, 'base64url') : privateKey).subarray(0, 32)).publicKey);
    if (identity.privateKey) return fromSecret(identity.privateKey);
    try {
        return installationXWingSeedFixture(decodeBase64(identity.publicKey, 'base64url'));
    } catch (error) {
        const stored = readInstallationIdentityIfExistsSync();
        if (stored?.publicKey !== identity.publicKey) throw error;
        return fromSecret(stored.privateKey);
    }
}

/** The Home's own answer to which Home it is, for a fixture without a saved server profile. */
export function serveHomeIdentity(homeId: string): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        if (!String(url).includes('/v1/features')) throw new Error(`Unexpected fetch ${String(url)}`);
        return Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } }));
    });
}

/**
 * The Machine row the Home publishes for an installation. `boundBy` is the Account that owns it: the row then carries
 * the binding that Account's daemon writes at registration.
 */
export function publishedMachineInstallationRow(input: Readonly<{
    installation: Readonly<{ machineId: string; installationId: string; mlDsa65PublicKey: string; xWingPublicKey: string }>;
    owner: Readonly<{ accountId: string; displayName: string }>;
    boundBy?: Readonly<{ homeId: string; accountId: string; contentRoot: Uint8Array }>;
}>) {
    const { installation: { machineId, installationId }, owner, boundBy } = input;
    const installationMlDsa65PublicKey = decodeBase64(input.installation.mlDsa65PublicKey, 'base64url');
    return { id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        installationId, installationMlDsa65PublicKey: input.installation.mlDsa65PublicKey,
        access: { custodian: owner, role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const },
        ...(boundBy ? { installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot: boundBy.contentRoot,
            target: { homeId: boundBy.homeId, accountId: boundBy.accountId, machineId, installationId, installationMlDsa65PublicKey,
                installationXWingPublicKey: decodeBase64(input.installation.xWingPublicKey, 'base64url') },
            randomBytes: length => new Uint8Array(randomBytes(length)) }) } : {}) };
}
