import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import {
    createMtlsAccountEnrollmentContinuationV1,
    KeyChallengeV2IssueResponseSchema,
    type KeyChallengeV2Audience,
} from '@happier-dev/protocol/auth/keyChallenge';

import { authChallengeProofV3, readReportedHomeAddress } from '@/auth/flows/challenge';
import { createAuthenticationFailure } from '@/auth/flows/authenticationFailure';
import { authGetTokenAtEndpoint, type AuthGetTokenAtEndpointParams } from '@/auth/flows/getToken';
import { confirmAlternateIssuedHomeAddress } from '@/auth/flows/homeAddressTrust';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import { describeSignInError } from '@/components/account/auth/accountServiceFailurePresentation';
import { discloseProvisionedRecoveryKey } from '@/components/account/auth/completeHomeCredentialAuthentication';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import { encodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

type ClaimAnswer = Readonly<{ response: Response; json: Awaited<ReturnType<Response['json']>> }>;

/**
 * The Home may have created the Account without its answer arriving. The new key is itself a way to sign in, so ask
 * with it; this never creates an Account. `null` means the Home has none for this key. While the Home cannot be
 * reached the key stays here, and it is shown before the person gives up on it.
 */
async function signInWithUnansweredKey(input: Readonly<{
    endpoint: EnrollmentEndpoint;
    target: Parameters<typeof discloseProvisionedRecoveryKey>[1];
}>, secret: Uint8Array): Promise<string | null> {
    for (;;) {
        try {
            const { token } = await authGetTokenAtEndpoint({
                ...input.endpoint, secret, proofSuite: 'ed25519', requireExistingAccount: true,
            });
            return token;
        } catch (error) {
            if (error instanceof HappyError && error.code === 'account-not-found') return null;
            const { title, body } = describeSignInError(error);
            if (await Modal.confirm(title, body, { confirmText: t('common.retry'), cancelText: t('common.cancel') })) continue;
            await discloseProvisionedRecoveryKey(secret, input.target, true);
            return null;
        }
    }
}

type EnrollmentEndpoint = Omit<AuthGetTokenAtEndpointParams, 'secret' | 'requireExistingAccount' | 'proofSuite' | 'signal'>;

export async function finalizeMtlsKeyedEnrollment(input: Readonly<{
    claim: Readonly<{ code: string; proof: string; admissionReference?: string }>;
    home: Readonly<{ canonicalServerUrl: string; audience: Required<KeyChallengeV2Audience> }>;
    target: NonNullable<Parameters<typeof guardAccountEncryptionFirstKeyCredentialMutation>[0]>;
    /** Where this Home's ordinary sign-in is asked, over the same connection as `post`. */
    endpoint: EnrollmentEndpoint;
    current: () => boolean | Promise<boolean>;
    post: (path: string, body: object, signal?: AbortSignal) => Promise<Response>;
    signal?: AbortSignal;
    confirmTeamInvitation?: boolean;
    onInvitationDeclined?: () => Promise<void>;
}>): Promise<Readonly<{ answer: ClaimAnswer | Readonly<{ token: string }>; recoverySecret: Uint8Array }> | null> {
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

    if (input.confirmTeamInvitation) {
        const accepted = await Modal.confirm(t('teams.join.joinThisTeamTitle'), t('teams.join.createCertificateAccountAndJoin'), {
            confirmText: t('teams.join.createAccountAndJoin'), cancelText: t('teams.join.notNow'), signal: input.signal,
        });
        if (input.signal?.aborted || !await input.current()) return null;
        if (!accepted) {
            await input.onInvitationDeclined?.();
            return null;
        }
    }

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
            readReportedAddress: () => readReportedHomeAddress(createServerFetchAtEndpoint({
                ...input.endpoint, credentials: null, signal: input.signal,
            })),
            ...(acceptAlternateOrigin ? { acceptAlternateOrigin: true } : {}),
        });
        const contentBinding = await buildContentKeyBinding(secret);
        input.signal?.throwIfAborted();
        if (!await input.current()) {
            secret.fill(0);
            return null;
        }
        // Once sent the Home may commit. Keep reading the result after a screen is retired so the recovery key can be kept.
        const answer = await input.post('/v1/auth/mtls/claim', {
            purpose: operation.kind, ...input.claim, challengeId: challenge.challengeId, proofSuite: 'ed25519',
            publicKey: encodeBase64(assertion.publicKey), signature: encodeBase64(assertion.signature), ...contentBinding,
            ...(hostedTermsRequired ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
        }).then(
            async (response): Promise<ClaimAnswer> => ({ response, json: await response.json().catch(() => null) }),
            (failure: unknown) => ({ failure }),
        );
        // A claim works once. A used code can mean this same request arrived twice and the first one created the Account.
        const answered = 'response' in answer && (answer.response.ok ? typeof answer.json?.token === 'string'
            : answer.response.status < 500 && !(answer.response.status === 401 && answer.json?.error === 'invalid-code'));
        if (!answered) {
            const token = await signInWithUnansweredKey(input, secret);
            if (token !== null) return { answer: { token }, recoverySecret: secret };
            if ('failure' in answer) throw answer.failure;
        }
        return { answer, recoverySecret: secret };
    } catch (error) {
        secret.fill(0);
        throw error;
    }
}
