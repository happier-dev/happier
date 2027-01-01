import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import {
    createMtlsAccountEnrollmentContinuationV1,
    KeyChallengeV2IssueResponseSchema,
    type KeyChallengeV2Audience,
} from '@happier-dev/protocol/auth/keyChallenge';

import { authChallengeProofV3, readReportedHomeAddress } from '@/auth/flows/challenge';
import { createAuthenticationFailure } from '@/auth/flows/authenticationFailure';
import { signInWithUnansweredKey, type UnansweredKeySignInEndpoint } from '@/auth/flows/signInWithUnansweredKey';
import { confirmAlternateIssuedHomeAddress, prepareHomeChallengePath } from '@/auth/flows/homeAddressTrust';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { reviewSavedAccountKeyBeforeCreation } from '@/components/account/confirmAccountKeyDiscard';
import { describeSignInError } from '@/components/account/auth/accountServiceFailurePresentation';
import { discloseProvisionedRecoveryKey } from '@/components/account/auth/completeHomeCredentialAuthentication';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import { encodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import { confirmCertificateTeamInvitation } from './homeCertificateSignIn';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { t } from '@/text';

type ClaimAnswer = Readonly<{ response: Response; json: Awaited<ReturnType<Response['json']>> }>;

async function recoverUnansweredEnrollment(input: Readonly<{
    endpoint: UnansweredKeySignInEndpoint;
    target: Parameters<typeof discloseProvisionedRecoveryKey>[1];
}>, secret: Uint8Array): Promise<string | null> {
    for (;;) {
        try {
            return await signInWithUnansweredKey(input.endpoint, secret);
        } catch (error) {
            const { title, body } = describeSignInError(error);
            if (await Modal.confirm(title, body, { confirmText: t('common.retry'), cancelText: t('common.cancel') })) continue;
            await discloseProvisionedRecoveryKey(secret, input.target, true);
            return null;
        }
    }
}

export async function finalizeMtlsKeyedEnrollment(input: Readonly<{
    claim: Readonly<{ code: string; proof: string; admissionReference?: string }>;
    home: Readonly<{ canonicalServerUrl: string; audience: Required<KeyChallengeV2Audience> }>;
    target: NonNullable<Parameters<typeof guardAccountEncryptionFirstKeyCredentialMutation>[0]>
        | Readonly<{ kind: 'account_service'; serverIdentityId: string }>;
    /** Where this Home's ordinary sign-in is asked, over the same connection as `post`. */
    endpoint: UnansweredKeySignInEndpoint;
    contactedAddress?: string | null;
    readReportedAddress?: () => Promise<string | null | undefined>;
    current: () => boolean | Promise<boolean>;
    post: (path: string, body: object, signal?: AbortSignal) => Promise<Response>;
    signal?: AbortSignal;
    confirmTeamInvitation?: boolean;
    onDeclined?: () => Promise<void>;
}>): Promise<Readonly<{
    answer: ClaimAnswer | Readonly<{ token: string }>;
    recoverySecret: Uint8Array;
    reviewedCredentials?: AuthCredentials | null;
}> | null> {
    const directory = 'kind' in input.target && input.target.kind === 'account_service';
    const credentialKind = directory ? 'account_directory' : 'account';
    const hostedTermsRequired = isHappierCloudServerUrl(input.home.canonicalServerUrl);
    if (hostedTermsRequired && !await requestHostedTermsAcceptance(input.signal)) {
        if (!input.signal?.aborted && await input.current()) await input.onDeclined?.();
        return null;
    }
    let mayStart = directory;
    const target = input.target;
    if (!('kind' in target)) await presentFirstKeyCredentialLifecycle({
        run: async () => {
            const guard = await guardAccountEncryptionFirstKeyCredentialMutation(target);
            return guard.kind === 'allowed' ? { kind: 'completed' } : guard;
        },
        onCompleted: () => { mayStart = true; },
    });
    if (!mayStart || input.signal?.aborted || !await input.current()) return null;

    if (input.confirmTeamInvitation) {
        const accepted = await confirmCertificateTeamInvitation('e2ee', input.signal);
        if (input.signal?.aborted || !await input.current()) return null;
        if (!accepted) {
            await input.onDeclined?.();
            return null;
        }
    }

    const operation = createMtlsAccountEnrollmentContinuationV1(input.claim.code);
    const { audience } = input.home;
    const readReportedAddress = input.readReportedAddress ?? (() => readReportedHomeAddress(createServerFetchAtEndpoint({
        ...input.endpoint, credentials: null, signal: input.signal,
    })));
    let challengePath = '/v1/auth/challenge';
    if (!directory && input.contactedAddress) {
        challengePath = await prepareHomeChallengePath(challengePath, input.contactedAddress, audience.origin, readReportedAddress);
        if (input.signal?.aborted || !await input.current()) return null;
    }
    const issued = await input.post(challengePath, { continuation: operation }, input.signal);
    if (!issued.ok) throw createAuthenticationFailure(issued.status, await issued.json().catch(() => null));
    const challenge = KeyChallengeV2IssueResponseSchema.parse(await issued.json());
    input.signal?.throwIfAborted();
    const acceptAlternateOrigin = !directory && challenge.audience.serverIdentityId === audience.serverIdentityId
        && challenge.audience.origin !== audience.origin
        && await confirmAlternateIssuedHomeAddress({
            issued: challenge.audience, expected: audience, contactedAddress: input.contactedAddress,
        });
    input.signal?.throwIfAborted();

    const secret = await getRandomBytesAsync(32);
    try {
        const assertion = await authChallengeProofV3(secret, {
            challenge, expectedAudience: audience, proofSuite: 'ed25519', purpose: operation.kind, credentialKind,
            continuation: { operation, credentialKind },
            readReportedAddress,
            ...(acceptAlternateOrigin ? { acceptAlternateOrigin: true } : {}),
        });
        const contentBinding = await buildContentKeyBinding(secret);
        input.signal?.throwIfAborted();
        if (!await input.current()) {
            secret.fill(0);
            return null;
        }
        const isCurrent = async () => !input.signal?.aborted && await input.current() && !input.signal?.aborted;
        const review = 'kind' in target ? {} : await reviewSavedAccountKeyBeforeCreation(target, isCurrent);
        if (!review) {
            secret.fill(0);
            if (await isCurrent()) await input.onDeclined?.();
            return null;
        }
        // Once sent the Home may commit. Keep reading the result after a screen is retired so the recovery key can be kept.
        const claim = directory
            ? { purpose: 'account_directory', provisionE2ee: true, code: input.claim.code, proof: input.claim.proof }
            : { purpose: operation.kind, ...input.claim };
        const answer = await input.post('/v1/auth/mtls/claim', {
            ...claim, challengeId: challenge.challengeId, proofSuite: 'ed25519',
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
            const token = await recoverUnansweredEnrollment({
                ...input, endpoint: { ...input.endpoint, ...(directory ? { credentialTarget: 'account_directory' } : {}) },
            }, secret);
            if (token !== null) return { answer: { token }, recoverySecret: secret, ...review };
            if ('failure' in answer) throw answer.failure;
        }
        return { answer, recoverySecret: secret, ...review };
    } catch (error) {
        secret.fill(0);
        throw error;
    }
}
