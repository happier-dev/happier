import { createExternalOAuthFinalizeContinuationV1, type ExternalOAuthFinalizeAuthRequest } from '@happier-dev/protocol/auth/externalOAuth';
import { KeyChallengeV2IssueResponseSchema, type KeyChallengeProofSuite, type KeyChallengeV2Audience } from '@happier-dev/protocol/auth/keyChallenge';

import { encodeBase64 } from '@/encryption/base64';
import type { ServerFetch } from '@/sync/http/client';
import { authChallengeProofV3, readReportedHomeAddress } from './challenge';
import { discoverAccountProofSuite } from './discoverAccountProofSuite';
import { confirmAlternateIssuedHomeAddress } from './homeAddressTrust';

export async function finalizeKeyedExternalOAuth(input: Readonly<{
    providerId: string;
    pending: Pick<ExternalOAuthFinalizeAuthRequest, 'pending' | 'proof' | 'username' | 'reset' | 'resetConfirmation' | 'contentPublicKey' | 'contentPublicKeySig' | 'termsAcceptance'>;
    secret: Uint8Array;
    expectedAudience: Required<KeyChallengeV2Audience>;
    credentialKind: 'account' | 'account_directory';
    bootstrapping: boolean;
    request: ServerFetch;
    /** Provisioning can commit after the screen closes, so read its answer on a request independent of that screen. */
    provisioningFinalize?: Readonly<{ request: ServerFetch; onIssued: () => void }>;
    ownsCustody: () => Promise<boolean>;
    signal?: AbortSignal;
}>): Promise<Response> {
    const operation = createExternalOAuthFinalizeContinuationV1({ providerId: input.providerId, ...input.pending });
    const post = (path: string, body: object, provisioning?: typeof input.provisioningFinalize) =>
        (provisioning?.request ?? input.request)(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body), signal: provisioning ? undefined : input.signal,
        }, { includeAuth: false, retry: 'none', onIssued: provisioning?.onIssued });
    const requireCustody = async () => {
        input.signal?.throwIfAborted();
        if (!await input.ownsCustody()) throw new DOMException('Authentication cancelled', 'AbortError');
        input.signal?.throwIfAborted();
    };
    const redeem = async (proofSuite: KeyChallengeProofSuite) => {
        await requireCustody();
        const issue = await post('/v1/auth/challenge', { continuation: operation });
        if (!issue.ok) throw new Error('OAuth Key Challenge is unavailable');
        const challenge = KeyChallengeV2IssueResponseSchema.parse(await issue.json());
        await requireCustody();
        const acceptAlternateOrigin = challenge.audience.serverIdentityId === input.expectedAudience.serverIdentityId
            && challenge.audience.origin !== input.expectedAudience.origin
            && await confirmAlternateIssuedHomeAddress({ issued: challenge.audience, expected: input.expectedAudience });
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
        return await post(path, payload, input.provisioningFinalize);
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
