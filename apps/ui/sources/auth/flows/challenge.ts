import { getRandomBytes } from '@/platform/cryptoRandom';
import sodium from '@/encryption/libsodium.lib';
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
    type HomeSignInKeyChallengeIssueResponse,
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

type AccountChallengeParams = Readonly<{
        challenge: HomeSignInKeyChallengeIssueResponse;
        expectedAudience: Required<KeyChallengeV2Audience>;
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
        /**
         * Set only by a key sign-in to the Home Account. A Home without a configured address names no origin,
         * so its proof is not tied to the address the person selected. Every other purpose needs that tie.
         */
        acceptsHomeWithoutAddress?: true;
}>;

function admitChallengeSigningFacts(params: AccountChallengeParams) {
    // A challenge from another Home is never signable: that is a relayed proof.
    if (params.challenge.audience.serverIdentityId !== params.expectedAudience.serverIdentityId) {
        throw createHomeIdentityMismatchFailure();
    }
    if (params.challenge.audience.origin === null) {
        if (params.acceptsHomeWithoutAddress !== true) {
            throw createKeySignInUnavailableFailure('Authentication failed: this Home has no configured address.');
        }
    } else if (
        params.acceptAlternateOrigin !== true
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
    const challenge = admitChallengeSigningFacts(params);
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
