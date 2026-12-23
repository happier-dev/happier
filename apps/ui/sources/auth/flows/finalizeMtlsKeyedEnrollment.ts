import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import {
    createMtlsAccountEnrollmentContinuationV1,
    KeyChallengeV2IssueResponseSchema,
    type KeyChallengeV2Audience,
} from '@happier-dev/protocol/auth/keyChallenge';

import { authChallengeProofV3 } from '@/auth/flows/challenge';
import { createAuthenticationFailure } from '@/auth/flows/authenticationFailure';
import { confirmAlternateIssuedHomeAddress } from '@/auth/flows/homeAddressTrust';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';

export async function finalizeMtlsKeyedEnrollment(input: Readonly<{
    claim: Readonly<{ code: string; proof: string; admissionReference?: string }>;
    home: Readonly<{ canonicalServerUrl: string; audience: Required<KeyChallengeV2Audience> }>;
    target: Parameters<typeof guardAccountEncryptionFirstKeyCredentialMutation>[0];
    current: () => boolean | Promise<boolean>;
    post: (path: string, body: object, signal?: AbortSignal) => Promise<Response>;
    signal?: AbortSignal;
}>): Promise<Readonly<{ response: Response; recoverySecret: Uint8Array }> | null> {
    const hostedTermsRequired = isHappierCloudServerUrl(input.home.canonicalServerUrl);
    if (hostedTermsRequired && !await requestHostedTermsAcceptance(input.signal)) return null;
    let mayStart = false;
    await presentFirstKeyCredentialLifecycle({
        run: async () => {
            const guard = await guardAccountEncryptionFirstKeyCredentialMutation(input.target);
            return guard.kind === 'allowed' ? { kind: 'completed' } : guard;
        },
        onCompleted: () => { mayStart = true; },
    });
    if (!mayStart || input.signal?.aborted || !await input.current()) return null;

    const operation = createMtlsAccountEnrollmentContinuationV1(input.claim.code);
    const issued = await input.post('/v1/auth/challenge', { continuation: operation }, input.signal);
    if (!issued.ok) throw createAuthenticationFailure(issued.status, await issued.json().catch(() => null));
    const challenge = KeyChallengeV2IssueResponseSchema.parse(await issued.json());
    input.signal?.throwIfAborted();
    const { audience } = input.home;
    const acceptAlternateOrigin = challenge.audience.serverIdentityId === audience.serverIdentityId
        && challenge.audience.origin !== audience.origin
        && await confirmAlternateIssuedHomeAddress({ issued: challenge.audience, expected: audience });
    input.signal?.throwIfAborted();

    const secret = await getRandomBytesAsync(32);
    try {
        const assertion = await authChallengeProofV3(secret, {
            challenge, expectedAudience: audience, proofSuite: 'ed25519', purpose: operation.kind, credentialKind: 'account',
            continuation: { operation, credentialKind: 'account' },
            ...(acceptAlternateOrigin ? { acceptAlternateOrigin: true } : {}),
        });
        const contentBinding = await buildContentKeyBinding(secret);
        input.signal?.throwIfAborted();
        if (!await input.current()) {
            secret.fill(0);
            return null;
        }
        // Once sent the Home may commit. Keep reading the result after a screen is retired so the recovery key can be kept.
        const response = await input.post('/v1/auth/mtls/claim', {
            purpose: operation.kind, ...input.claim, challengeId: challenge.challengeId, proofSuite: 'ed25519',
            publicKey: encodeBase64(assertion.publicKey), signature: encodeBase64(assertion.signature), ...contentBinding,
            ...(hostedTermsRequired ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
        });
        return { response, recoverySecret: secret };
    } catch (error) {
        secret.fill(0);
        throw error;
    }
}
