import { getRandomBytes } from '@/platform/cryptoRandom';
import sodium from '@/encryption/libsodium.lib';
import { readServerFeaturesResponse } from '@/sync/api/capabilities/serverFeaturesParse';
import type { ServerFetch } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import {
    createHomeAddressMismatchFailure,
    createHomeIdentityMismatchFailure,
    createKeySignInUnavailableFailure,
} from './authenticationFailure';
import {
    createKeyChallengeProofSigningInputV3,
    type KeyChallengeContinuationV1,
    type KeyChallengeProofSuite,
    type KeyChallengeV2Audience,
    type KeyChallengeV2IssueResponse,
} from '@happier-dev/protocol/auth/keyChallenge';

export function deriveAccountSigningPublicKey(
    secret: Uint8Array,
): Uint8Array {
    return sodium.crypto_sign_seed_keypair(secret).publicKey;
}

export function signAccountPayload(
    secret: Uint8Array,
    payload: Uint8Array,
): Uint8Array {
    const keypair = sodium.crypto_sign_seed_keypair(secret);
    return sodium.crypto_sign_detached(payload, keypair.privateKey);
}

type ReadReportedAddress = () => Promise<string | null | undefined>;

/** The address this Home currently reports as configured, asked over the connection the proof goes to. */
export async function readReportedHomeAddress(request: ServerFetch): Promise<string | null | undefined> {
    const response = await request('/v1/features', { method: 'GET' }, { includeAuth: false, retry: 'none' });
    const read = response.ok ? await readServerFeaturesResponse(response) : null;
    if (!read?.ok) throw new HappyError('This Home did not describe itself.', true, { kind: 'server' });
    return read.features.capabilities.server.canonicalServerUrl;
}

/**
 * A challenge may leave out the address only while its Home reports none. Only the address the Home itself
 * reports as configured counts here. One that was inferred, saved or connected to says nothing, because it
 * can appear, change or go away between two sign-ins.
 */
export async function assertChallengeAddressPresence(
    audience: Readonly<{ origin: string | null }>,
    readReportedAddress: ReadReportedAddress,
): Promise<void> {
    if (audience.origin === null && await readReportedAddress()) {
        throw createKeySignInUnavailableFailure('This Home reports an address but its challenge names none.');
    }
}

type AccountChallengeParams = Readonly<{
        challenge: KeyChallengeV2IssueResponse;
        expectedAudience: Required<KeyChallengeV2Audience>;
        /** Asked only when the challenge names no address. */
        readReportedAddress: ReadReportedAddress;
        expectedAccountId?: string;
        requireExistingAccount?: true;
        continuation?: Readonly<{ operation: KeyChallengeContinuationV1; credentialKind: "account" | "terminal" | "account_directory" }>;
        /**
         * The caller established that this Home may answer on an address other
         * than the selected one: it already holds credentials for this identity,
         * or the person confirmed the exact pair of addresses. Absent that, first
         * contact stays bound to the selected address, which is the only fact the
         * endpoint issuing this challenge cannot choose for itself.
         */
        acceptAlternateOrigin?: true;
}>;

async function admitChallengeSigningFacts(params: AccountChallengeParams) {
    // A challenge from another Home is never signable: that is a relayed proof.
    if (params.challenge.audience.serverIdentityId !== params.expectedAudience.serverIdentityId) {
        throw createHomeIdentityMismatchFailure();
    }
    await assertChallengeAddressPresence(params.challenge.audience, params.readReportedAddress);
    if (
        params.challenge.audience.origin !== null
        && params.acceptAlternateOrigin !== true
        && params.challenge.audience.origin !== params.expectedAudience.origin
    ) {
        throw createHomeAddressMismatchFailure();
    }
    const challenge = {
        ...params.challenge,
        ...(params.expectedAccountId
            ? { expectedAccountId: params.expectedAccountId }
            : {}),
        ...(params.requireExistingAccount
            ? { requireExistingAccount: true as const }
            : {}),
    };
    return challenge;
}

export async function authChallengeProofV3(
    secret: Uint8Array,
    params: AccountChallengeParams & Readonly<{
        proofSuite: KeyChallengeProofSuite;
        locator?: Uint8Array;
        purpose: string;
        credentialKind: 'account' | 'terminal' | 'account_directory';
    }>,
) {
    const challenge = await admitChallengeSigningFacts(params);
    if (params.locator !== undefined && params.proofSuite !== 'ml-dsa-65') throw new Error('Invalid recovery proof suite');
    const publicKey = params.locator ?? deriveAccountSigningPublicKey(secret);
    const signingInput = createKeyChallengeProofSigningInputV3({
        proofSuite: params.proofSuite, purpose: params.purpose, credentialKind: params.credentialKind,
        locator: publicKey, challenge, continuation: params.continuation?.operation.digest,
    });
    if (params.proofSuite === 'ed25519') {
        return { signature: signAccountPayload(secret, signingInput), publicKey };
    }
    const { signInitialAccountMlDsa65Proof } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    return { signature: await signInitialAccountMlDsa65Proof(signingInput, secret, getRandomBytes), publicKey };
}
