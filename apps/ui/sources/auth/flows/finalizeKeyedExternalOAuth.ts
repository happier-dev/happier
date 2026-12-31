import { createExternalOAuthFinalizeContinuationV1, type ExternalOAuthFinalizeAuthRequest } from '@happier-dev/protocol/auth/externalOAuth';
import { KeyChallengeV2IssueResponseSchema, type KeyChallengeProofSuite, type KeyChallengeV2Audience } from '@happier-dev/protocol/auth/keyChallenge';

import { encodeBase64 } from '@/encryption/base64';
import { bufferResponse } from '@/sync/http/bufferResponse';
import type { ServerFetch, ServerResponseRequest } from '@/sync/http/client';
import { isTransientConnectivityError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { authChallengeProofV3, readReportedHomeAddress } from './challenge';
import { discoverAccountProofSuite } from './discoverAccountProofSuite';
import { confirmAlternateIssuedHomeAddress, requestChallengeAtContactedHome } from './homeAddressTrust';
import { signInWithUnansweredKey, type UnansweredKeySignInEndpoint } from './signInWithUnansweredKey';

export async function finalizeKeyedExternalOAuth(input: Readonly<{
    providerId: string;
    pending: Pick<ExternalOAuthFinalizeAuthRequest, 'pending' | 'proof' | 'username' | 'reset' | 'resetConfirmation' | 'contentPublicKey' | 'contentPublicKeySig' | 'termsAcceptance'>;
    secret: Uint8Array;
    expectedAudience: Required<KeyChallengeV2Audience>;
    credentialKind: 'account' | 'account_directory';
    bootstrapping: boolean;
    request: ServerFetch;
    contactedAddress?: string | null;
    reportedCanonicalAddress?: string | null;
    /** Provisioning can commit after the screen closes, so read its answer on a request independent of that screen. */
    provisioningFinalize?: Readonly<{
        request: ServerResponseRequest;
        endpoint: UnansweredKeySignInEndpoint;
        onIssued?: () => void;
        onUnconfirmed: (secret: Uint8Array) => Promise<void>;
    }>;
    ownsCustody: () => Promise<boolean>;
    signal?: AbortSignal;
}>): Promise<Response> {
    const operation = createExternalOAuthFinalizeContinuationV1({ providerId: input.providerId, ...input.pending });
    const postInit = (body: object): RequestInit => ({
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const post = (path: string, body: object) =>
        input.request(path, { ...postInit(body), signal: input.signal }, { includeAuth: false, retry: 'none' });
    const requireCustody = async () => {
        input.signal?.throwIfAborted();
        if (!await input.ownsCustody()) throw new DOMException('Authentication cancelled', 'AbortError');
        input.signal?.throwIfAborted();
    };
    const contactedAddress = input.credentialKind === 'account' ? input.contactedAddress : null;
    const challengePath = requestChallengeAtContactedHome(
        '/v1/auth/challenge', contactedAddress, input.expectedAudience.origin, input.reportedCanonicalAddress,
    );
    const redeem = async (proofSuite: KeyChallengeProofSuite) => {
        await requireCustody();
        const issue = await post(challengePath, { continuation: operation });
        if (!issue.ok) throw new Error('OAuth Key Challenge is unavailable');
        const challenge = KeyChallengeV2IssueResponseSchema.parse(await issue.json());
        await requireCustody();
        const acceptAlternateOrigin = challenge.audience.serverIdentityId === input.expectedAudience.serverIdentityId
            && challenge.audience.origin !== input.expectedAudience.origin
            && await confirmAlternateIssuedHomeAddress({
                issued: challenge.audience,
                expected: input.expectedAudience,
                contactedAddress,
            });
        await requireCustody();
        const proof = await authChallengeProofV3(input.secret, {
            proofSuite, purpose: operation.kind, credentialKind: input.credentialKind,
            challenge, expectedAudience: input.expectedAudience,
            readReportedAddress: () => readReportedHomeAddress(input.request),
            continuation: { operation, credentialKind: input.credentialKind },
            ...(acceptAlternateOrigin ? { acceptAlternateOrigin: true } : {}),
        });
        await requireCustody();
        const payload: ExternalOAuthFinalizeAuthRequest = {
            ...input.pending, challengeId: challenge.challengeId, proofSuite,
            publicKey: encodeBase64(proof.publicKey), signature: encodeBase64(proof.signature),
        };
        const path = `/v1/auth/external/${encodeURIComponent(input.providerId)}/finalize`;
        const provisioning = input.provisioningFinalize;
        if (!provisioning) return await post(path, payload);

        let issued = false;
        let refused = false;
        /** What the person gets when the Home has no Account for this key. */
        let withoutAccount: () => Response;
        try {
            const answer = await provisioning.request(path, postInit(payload), {
                includeAuth: false, retry: 'none',
                onIssued: () => {
                    input.signal?.throwIfAborted();
                    issued = true;
                    provisioning.onIssued?.();
                },
            }, async (response) => {
                refused = !response.ok;
                return await bufferResponse(response);
            });
            // This sign-in works once: used up, it can mean the browser sent the request twice and the first one made the Account.
            const refusal: unknown = answer.status === 400 ? await answer.clone().json().catch(() => null) : null;
            const used = typeof refusal === 'object' && refusal !== null && 'error' in refusal
                && (refusal.error === 'invalid-pending' || refusal.error === 'invalid-signature');
            if (!used) return answer;
            withoutAccount = () => answer;
        } catch (error) {
            if (!issued || refused || !isTransientConnectivityError(error)) throw error;
            withoutAccount = () => { throw error; };
        }
        const token = await signInWithUnansweredKey({
            ...provisioning.endpoint, confirmAlternateAddress: false,
        }, input.secret).catch(async () => {
            await provisioning.onUnconfirmed(input.secret).catch(() => {});
            return null;
        });
        return token ? Response.json({ success: true, accountCreated: true, token }) : withoutAccount();
    };
    if (input.bootstrapping) return await redeem('ed25519');
    const { result } = await discoverAccountProofSuite({
        redeem,
        isProofRefusal: async (answer) => {
            if (answer.status !== 400) return false;
            const failure: unknown = await answer.clone().json().catch(() => null);
            return typeof failure === 'object' && failure !== null && 'error' in failure && failure.error === 'invalid-signature';
        },
        // Usually the key was saved before this sign-in left for the provider. A new key also counts as saved after the
        // username question; that is harmless, because the third proof cannot create anything on this route.
        knownAccountKey: true,
    });
    return result;
}
