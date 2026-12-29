import { ACCOUNT_SECURITY_ENCRYPTION_OFF_PREVIEW_PURPOSE_V1, ACCOUNT_EMAIL_CHANGE_PATH_V1, ACCOUNT_PASSWORD_CHANGE_PATH_V1, ACCOUNT_PASSWORD_ENROLL_PATH_V1, ACCOUNT_PASSWORD_ENROLL_EMAIL_REQUEST_PATH_V1, ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1, ACCOUNT_PASSWORD_REMOVE_PATH_V1, ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1, ACCOUNT_SECURITY_PATH_V1, ACCOUNT_SECURITY_RECOVERY_ROTATION_ACCEPT_V1, AccountPasswordMutationResponseV1Schema, AccountEmailChangeRequestResponseV1Schema, AccountSecurityGetResponseV1Schema, AccountSecurityRouteErrorV1Schema, PasswordMutationPreparationResponseV1Schema, type AccountPasswordChangeRequestV1, type AccountPasswordEnrollRequestV1, type AccountPasswordEnrollEmailRequestV1, type AccountPasswordRemoveRequestV1, type AccountSecurityGetResponseV1 } from '@happier-dev/protocol/auth/accountSecurity';
import { createAccountEncryptionMigrateRequestBindingDigestV1, type AccountEncryptionMigrateRequest, type AccountEncryptionMigrateTransitionPasswordCredential } from '@happier-dev/protocol/account/encryptionMigrate';
import { buildE2eeAccountPasswordEnrollRequestV1, buildE2eeAccountPasswordChangeRequestV1, buildE2eeAccountPasswordRemoveRequestV1, createE2eePasswordMutationChallengeProofV1, readE2eePasswordPreparationV1 } from '@happier-dev/protocol/auth/accountSecurityCrypto';
import { createPasswordCredentialTargetDigestV1 } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { PlainAccountPasswordCredentialV1Schema, type PlainAccountPasswordCredentialV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { classifyHomeDomainHttpMutationFailureV1, readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import type { KeyChallengeV2Audience } from '@happier-dev/protocol/auth/keyChallenge';
import type { z } from 'zod/mini';

import type { ServerFetch } from '@/sync/http/client';
import { createHomeIdentityMismatchFailure } from '@/auth/flows/authenticationFailure';
import { assertChallengeAddressPresence, readReportedHomeAddress } from '@/auth/flows/challenge';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { HappyError } from '@/utils/errors/errors';
import type { PasswordWrappedRecoverySecret } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { preparePasswordCredentialMaterialV1, preparePasswordSignInKey, type PreparedPasswordCredentialMaterialV1 } from '@/auth/password/preparePasswordCredential';
import {
    assertAccountEncryptionMigrationScopeCurrent,
    type AccountEncryptionMigrationScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';

export type AccountSecurityProjectionV1 = AccountSecurityGetResponseV1;

async function preparedCredentialOrThrow<T>(build: () => T | Promise<T>): Promise<T> {
    try {
        return await build();
    } catch (error) {
        if (error instanceof Error && error.message === 'password_credential_challenge_identity_mismatch') {
            throw createHomeIdentityMismatchFailure();
        }
        if (error instanceof Error && error.message.startsWith('password_credential_')) {
            throw new HappyError('Account security request failed', false, {
                kind: 'auth', code: 'credential_inconsistent',
            });
        }
        throw error;
    }
}

async function call(
    request: ServerFetch,
    path: string,
    body: unknown | null,
    signal?: AbortSignal,
    mutationOutput?: z.ZodMiniType,
    includeEncryptionOffPreview?: boolean,
): Promise<unknown> {
    signal?.throwIfAborted();
    let issued = false;
    let response: Response;
    try {
        response = await request(path, body === null
        ? {
            method: 'GET',
            headers: {
                Accept: ACCOUNT_SECURITY_RECOVERY_ROTATION_ACCEPT_V1,
                ...(includeEncryptionOffPreview ? { 'x-happier-request-purpose': ACCOUNT_SECURITY_ENCRYPTION_OFF_PREVIEW_PURPOSE_V1 } : {}),
            },
            ...(signal ? { signal } : {}),
        }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            ...(signal ? { signal } : {}),
        }, { retry: 'none', onIssued: () => { issued = true; } });
    } catch (error) {
        if (mutationOutput && classifyHomeDomainHttpMutationFailureV1({
            error, issued, aborted: signal?.aborted === true,
        }) === 'outcome_unknown') {
            throw new HappyError('Account security mutation outcome is unknown', false, { code: 'outcome_unknown' });
        }
        throw error;
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const parsed = AccountSecurityRouteErrorV1Schema.safeParse(payload);
        const rollback = readHomeDomainConfirmedRollbackV1(response.status, payload);
        const code = parsed.success ? parsed.data.error
            : rollback?.code ?? (response.status === 429 ? 'rate_limited' : undefined);
        if (mutationOutput && !code) {
            throw new HappyError('Account security mutation outcome is unknown', false, { code: 'outcome_unknown' });
        }
        throw new HappyError('Account security request failed', response.status >= 500 || response.status === 429, {
            kind: response.status >= 500 ? 'server' : 'auth',
            status: response.status,
            ...(code ? { code, failureCause: {
                phase: rollback ? 'home.database.transaction' : 'home.http',
                errorClass: 'HttpStatusError', errorCode: code, httpStatus: response.status,
            } } : {}),
            ...(rollback ? { effectAttempted: false } : {}),
        });
    }
    if (mutationOutput && !mutationOutput.safeParse(payload).success) {
        throw new HappyError('Account security mutation outcome is unknown', false, { code: 'outcome_unknown' });
    }
    return payload;
}

export async function fetchAccountSecurity(
    request: ServerFetch,
    signal?: AbortSignal,
    options?: Readonly<{ includeEncryptionOffPreview: true }>,
): Promise<AccountSecurityProjectionV1> {
    return AccountSecurityGetResponseV1Schema.parse(await call(
        request, ACCOUNT_SECURITY_PATH_V1, null, signal, undefined, options?.includeEncryptionOffPreview,
    ));
}

/** Exact-Home HTTP leaf used by the shared Account Security Action adapter. */
export async function enrollAccountPassword(
    request: ServerFetch,
    input: AccountPasswordEnrollRequestV1,
    signal?: AbortSignal,
) {
    return AccountPasswordMutationResponseV1Schema.parse(await call(
        request, ACCOUNT_PASSWORD_ENROLL_PATH_V1, input, signal, AccountPasswordMutationResponseV1Schema,
    ));
}

/** Start the mailbox proof consumed only by first password enrollment. */
export async function requestAccountPasswordEnrollmentEmail(
    request: ServerFetch,
    input: Readonly<Omit<AccountPasswordEnrollEmailRequestV1, 'v'>>,
    signal?: AbortSignal,
): Promise<void> {
    AccountEmailChangeRequestResponseV1Schema.parse(await call(
        request,
        ACCOUNT_PASSWORD_ENROLL_EMAIL_REQUEST_PATH_V1,
        { v: 1, ...input },
        signal,
        AccountEmailChangeRequestResponseV1Schema,
    ));
}

export async function submitAccountPasswordChange(
    request: ServerFetch,
    input: AccountPasswordChangeRequestV1,
    signal?: AbortSignal,
) {
    return AccountPasswordMutationResponseV1Schema.parse(await call(
        request, ACCOUNT_PASSWORD_CHANGE_PATH_V1, input, signal, AccountPasswordMutationResponseV1Schema,
    ));
}

export async function submitAccountPasswordRemove(
    request: ServerFetch,
    input: AccountPasswordRemoveRequestV1,
    signal?: AbortSignal,
) {
    return AccountPasswordMutationResponseV1Schema.parse(await call(
        request, ACCOUNT_PASSWORD_REMOVE_PATH_V1, input, signal, AccountPasswordMutationResponseV1Schema,
    ));
}

export async function requestAccountSignInEmailChange(
    request: ServerFetch,
    input: Readonly<{ v: 1; email: string }>,
    signal?: AbortSignal,
) {
    return AccountEmailChangeRequestResponseV1Schema.parse(await call(
        request, ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1, input, signal, AccountEmailChangeRequestResponseV1Schema,
    ));
}

type E2eePasswordMutationCommon = Readonly<{
    accountId: string;
    expectedCredentialRevision: number;
    normalizedNativeEmail: string | null;
    secret: Uint8Array;
    recoveryLocator?: Uint8Array;
    expectedAudience: Required<KeyChallengeV2Audience>;
}>;

/** The Home prepares every password change here, together with the challenge its proof answers. */
async function preparePasswordMutation(
    request: ServerFetch,
    body: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
) {
    const prepared = PasswordMutationPreparationResponseV1Schema.parse(
        await call(request, ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1, { v: 1, ...body }, signal),
    );
    if (prepared.challenge) {
        await assertChallengeAddressPresence(prepared.challenge.audience, () => readReportedHomeAddress(request));
    }
    return prepared;
}

function prepareE2eePasswordMutation(request: ServerFetch, input: Readonly<{
    action: 'connect' | 'change' | 'recover';
    expectedCredentialRevision: number | null;
    normalizedNativeEmail: string | null;
    preparedCredentialMaterial: PreparedPasswordCredentialMaterialV1<PasswordWrappedRecoverySecret>;
}>) {
    return preparePasswordMutation(request, {
        action: input.action,
        expectedCredentialRevision: input.expectedCredentialRevision,
        normalizedNativeEmail: input.normalizedNativeEmail,
        newE2eePassword: input.preparedCredentialMaterial,
    });
}

/**
 * Prepare the exact salted verifier committed by first Plain password enrollment.
 * Only the derived authentication key crosses this request. The prepared verifier
 * can be retained across the external-auth continuation.
 */
type PlainPasswordPreparationInput = Readonly<{
    normalizedNativeEmail: string;
    newPassword: string;
    signal?: AbortSignal;
}>;

async function preparePlainPasswordEnrollment(request: ServerFetch, input: PlainPasswordPreparationInput) {
    const newPasswordKey = await preparePasswordSignInKey(input.newPassword, input.signal);
    const prepared = await preparePasswordMutation(request, {
        action: 'connect',
        expectedCredentialRevision: null,
        normalizedNativeEmail: input.normalizedNativeEmail,
        newPasswordKey,
    }, input.signal);
    const targetCredential = PlainAccountPasswordCredentialV1Schema.safeParse(
        'targetCredential' in prepared ? prepared.targetCredential : undefined,
    );
    if (!targetCredential.success) {
        throw new HappyError('Account security request failed', false, {
            kind: 'auth',
            code: 'credential_inconsistent',
        });
    }
    return { ...prepared, targetCredential: targetCredential.data };
}

export async function preparePlainAccountPasswordEnroll(
    request: ServerFetch,
    input: PlainPasswordPreparationInput,
): Promise<PlainAccountPasswordCredentialV1> {
    return (await preparePlainPasswordEnrollment(request, input)).targetCredential;
}

export async function prepareKeyedPlainAccountPasswordEnroll(
    request: ServerFetch,
    input: PlainPasswordPreparationInput & Pick<E2eePasswordMutationCommon, 'accountId' | 'secret' | 'recoveryLocator' | 'expectedAudience'>
        & Readonly<{ verificationToken: string }>,
): Promise<Extract<AccountPasswordEnrollRequestV1, { kind: 'plain' }>> {
    const { targetCredential, challenge, proofSuite } = await preparePlainPasswordEnrollment(request, input);
    const reauthentication = await preparedCredentialOrThrow(() => {
        if (!challenge) throw new Error('password_credential_challenge_missing');
        return createE2eePasswordMutationChallengeProofV1(
            input.secret, challenge, input.expectedAudience, {
                v: 1,
                action: 'connect',
                accountId: input.accountId,
                expectedCredentialRevision: null,
                normalizedNativeEmail: input.normalizedNativeEmail,
                newCredentialDigest: createPasswordCredentialTargetDigestV1(targetCredential),
            }, getRandomBytes, proofSuite, input.recoveryLocator,
        );
    });
    return {
        v: 1,
        kind: 'plain',
        email: input.normalizedNativeEmail,
        targetCredential,
        verificationToken: input.verificationToken,
        reauthentication,
    };
}

/** Prepare first E2EE password enrollment for the shared present-user Action. */
export async function prepareE2eeAccountPasswordEnroll(request: ServerFetch, input: Readonly<{
    accountId: string;
    email: string;
    normalizedNativeEmail: string;
    secret: Uint8Array;
    recoveryLocator?: Uint8Array;
    expectedAudience: Required<KeyChallengeV2Audience>;
    newPassword: string;
    signal?: AbortSignal;
    verificationToken?: string;
    preparedCredentialMaterial?: PreparedPasswordCredentialMaterialV1<PasswordWrappedRecoverySecret>;
}>): Promise<Extract<AccountPasswordEnrollRequestV1, { kind: 'e2ee' }>> {
    const preparedCredentialMaterial = input.preparedCredentialMaterial
        ?? await preparePasswordCredentialMaterialV1({
            password: input.newPassword,
            secret: input.secret,
            ...(input.signal ? { signal: input.signal } : {}),
        }, input.recoveryLocator ? {
            homeId: input.expectedAudience.serverIdentityId, accountId: input.accountId, locator: input.recoveryLocator,
        } : undefined);
    const prepared = await prepareE2eePasswordMutation(request, {
        action: 'connect',
        expectedCredentialRevision: null,
        normalizedNativeEmail: input.normalizedNativeEmail,
        preparedCredentialMaterial,
    });
    return preparedCredentialOrThrow(() => buildE2eeAccountPasswordEnrollRequestV1({
        randomBytes: getRandomBytes,
        email: input.email,
        accountId: input.accountId,
        normalizedNativeEmail: input.normalizedNativeEmail,
        recoverySecret: input.secret,
        ...(input.recoveryLocator ? { recoveryLocator: input.recoveryLocator } : {}),
        expectedAudience: input.expectedAudience,
        expectedEnvelope: preparedCredentialMaterial.envelope,
        preparation: prepared,
        ...(input.verificationToken ? { verificationToken: input.verificationToken } : {}),
    }));
}

/**
 * Replace the E2EE password wrapper without rotating the recovery secret,
 * signing identity, content key, or encrypted Account data.
 */
/** Prepare the final strict request so trusted UI/CLI can submit it as the shared Action. */
export async function prepareE2eeAccountPasswordChange(request: ServerFetch, input: E2eePasswordMutationCommon & Readonly<{
    newPassword: string;
    action?: 'change' | 'recover';
    preparedCredentialMaterial?: PreparedPasswordCredentialMaterialV1<PasswordWrappedRecoverySecret>;
    signal?: AbortSignal;
}>): Promise<Extract<AccountPasswordChangeRequestV1, { kind: 'e2ee' }>> {
    const action = input.action ?? 'change';
    const preparedCredentialMaterial = input.preparedCredentialMaterial
        ?? await preparePasswordCredentialMaterialV1({
            password: input.newPassword,
            secret: input.secret,
            ...(input.signal ? { signal: input.signal } : {}),
        }, input.recoveryLocator ? {
            homeId: input.expectedAudience.serverIdentityId, accountId: input.accountId, locator: input.recoveryLocator,
        } : undefined);
    const prepared = await prepareE2eePasswordMutation(request, {
        ...input,
        action,
        normalizedNativeEmail: input.normalizedNativeEmail,
        preparedCredentialMaterial,
    });
    return preparedCredentialOrThrow(() => buildE2eeAccountPasswordChangeRequestV1({
        randomBytes: getRandomBytes,
        action,
        expectedCredentialRevision: input.expectedCredentialRevision,
        accountId: input.accountId,
        normalizedNativeEmail: input.normalizedNativeEmail,
        recoverySecret: input.secret,
        ...(input.recoveryLocator ? { recoveryLocator: input.recoveryLocator } : {}),
        expectedAudience: input.expectedAudience,
        expectedEnvelope: preparedCredentialMaterial.envelope,
        preparation: prepared,
    }));
}

/** Remove only the E2EE password envelope/native locator after fresh key proof. */
/** Prepare the final strict removal request for the shared present-user Action. */
export async function prepareE2eeAccountPasswordRemove(
    request: ServerFetch,
    input: E2eePasswordMutationCommon,
): Promise<Extract<AccountPasswordRemoveRequestV1, { kind: 'e2ee' }>> {
    const prepared = await preparePasswordMutation(request, {
        action: 'remove',
        expectedCredentialRevision: input.expectedCredentialRevision,
        normalizedNativeEmail: input.normalizedNativeEmail,
    });
    if (!('challenge' in prepared) || !prepared.challenge) {
        throw new HappyError('Account security request failed', false, {
            kind: 'auth', code: 'credential_inconsistent',
        });
    }
    return preparedCredentialOrThrow(() => buildE2eeAccountPasswordRemoveRequestV1({
        randomBytes: getRandomBytes,
        accountId: input.accountId,
        normalizedNativeEmail: input.normalizedNativeEmail,
        expectedCredentialRevision: input.expectedCredentialRevision,
        recoverySecret: input.secret,
        ...(input.recoveryLocator ? { recoveryLocator: input.recoveryLocator } : {}),
        expectedAudience: input.expectedAudience,
        preparation: prepared,
    }));
}

/** Prepare the password participant consumed by the incumbent atomic mode transition. */
export async function prepareAccountEncryptionModePasswordCredential(
    request: ServerFetch,
    input: E2eePasswordMutationCommon & Readonly<{
        fromMode: 'plain' | 'e2ee';
        toMode: 'plain' | 'e2ee';
        password: string;
        accountId: string;
        baseRequest?: AccountEncryptionMigrateRequest;
        signal?: AbortSignal;
        /** Test/continuation seam for already prepared memory-hard work. */
        preparedCredentialMaterial?: PreparedPasswordCredentialMaterialV1;
        scope: AccountEncryptionMigrationScope;
    }>,
): Promise<AccountEncryptionMigrateTransitionPasswordCredential> {
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    if (input.fromMode === input.toMode) {
        throw new Error('Password credential transition requires distinct Account modes');
    }
    if (input.toMode === 'e2ee') {
        const material = input.preparedCredentialMaterial
            ?? await preparePasswordCredentialMaterialV1({
                password: input.password,
                secret: input.secret,
                ...(input.signal ? { signal: input.signal } : {}),
            }, input.recoveryLocator ? {
                homeId: input.expectedAudience.serverIdentityId,
                accountId: input.accountId,
                locator: input.recoveryLocator,
            } : undefined);
        assertAccountEncryptionMigrationScopeCurrent(input.scope);
        const prepared = await call(
            request,
            ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1,
            {
                v: 1,
                action: 'change',
                expectedCredentialRevision: input.expectedCredentialRevision,
                normalizedNativeEmail: input.normalizedNativeEmail,
                newE2eePassword: material,
            },
        );
        assertAccountEncryptionMigrationScopeCurrent(input.scope);
        const targetCredential = await preparedCredentialOrThrow(
            () => readE2eePasswordPreparationV1(prepared, material.envelope).targetCredential,
        );
        return { expectedRevision: input.expectedCredentialRevision, credential: targetCredential };
    }
    if (!input.baseRequest) throw new Error('Plain target credential requires its base migration request');
    const transitionRequestDigest = createAccountEncryptionMigrateRequestBindingDigestV1({
        request: input.baseRequest,
        accountId: input.accountId,
        sourceMode: 'e2ee',
    });
    const newPasswordKey = await preparePasswordSignInKey(input.password, input.signal);
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    const prepared = await preparePasswordMutation(request, {
        action: 'change',
        expectedCredentialRevision: input.expectedCredentialRevision,
        normalizedNativeEmail: input.normalizedNativeEmail,
        newPasswordKey,
        transitionRequestDigest,
    });
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    if (!('targetCredential' in prepared) || prepared.targetCredential.kind !== 'password_verifier'
        || !prepared.challenge) {
        throw new HappyError('Account security request failed', false, { kind: 'auth', code: 'credential_inconsistent' });
    }
    // Hoisted so the guard above still holds inside the deferred proof callback,
    // which does not inherit narrowing of a property path.
    const challenge = prepared.challenge;
    const targetCredential = prepared.targetCredential;
    const proof = await preparedCredentialOrThrow(() => createE2eePasswordMutationChallengeProofV1(
        input.secret,
        challenge,
        input.expectedAudience,
        {
            v: 1,
            action: 'change',
            accountId: input.accountId,
            expectedCredentialRevision: input.expectedCredentialRevision,
            normalizedNativeEmail: input.normalizedNativeEmail,
            newCredentialDigest: createPasswordCredentialTargetDigestV1(
                targetCredential,
                transitionRequestDigest,
            ),
        },
        getRandomBytes,
        prepared.proofSuite,
        input.recoveryLocator,
    ));
    assertAccountEncryptionMigrationScopeCurrent(input.scope);
    return {
        expectedRevision: input.expectedCredentialRevision,
        credential: targetCredential,
        proof,
    };
}

/** Commit a verified target address as the one native sign-in email. */
export async function changeAccountSignInEmail(request: ServerFetch, input: Readonly<{
    verificationToken: string;
}>): Promise<void> {
    AccountPasswordMutationResponseV1Schema.parse(await call(
        request, ACCOUNT_EMAIL_CHANGE_PATH_V1, { v: 1, ...input }, undefined, AccountPasswordMutationResponseV1Schema,
    ));
}
