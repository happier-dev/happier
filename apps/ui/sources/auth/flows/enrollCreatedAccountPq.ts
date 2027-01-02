import {
    AccountPqEnrollmentMutationResponseV1Schema,
    enrollAccountFromRecoverySecretV1,
    enrollAccountSigningKeyFromRecoverySecretV1,
    type AccountPqEnrollmentMutationRequestV1,
    type AccountPqEnrollmentMutationResponseV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { AccountRecipientKeyUnavailableResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import type { AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { AccountRecipientKeyUnavailableError, requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { isLegacyHomeAccountToken } from '@/auth/context/credentialAuthority';
import { isSameAuthBearerSignIn, resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseToken } from '@/utils/auth/parseToken';

export type CreatedAccountHome = Pick<Parameters<typeof createServerFetchAtEndpoint>[0],
    'endpointUrl' | 'homeCarrier' | 'certificateEndpoint'> & Readonly<{
        runtimeOrigin?: string | null;
        canonicalServerUrl: string;
        serverId: string;
        serverIdentityId: string;
        isCurrent?: () => boolean;
        verifyExistingRecipient?: true;
        /** A Plain Account gets its signing key alone, with no content key. */
        signingKeyOnly?: true;
    }>;

type AccountPqEnrollmentHomeRequest = (
    path: string, init: RequestInit, consume: (response: Response) => Promise<AccountPqEnrollmentMutationResponseV1 | null>,
) => Promise<AccountPqEnrollmentMutationResponseV1 | null>;

/** Use the caller’s already captured Home and Account for proof admission. */
export function requestAccountPqEnrollmentAtHome(
    request: AccountPqEnrollmentHomeRequest,
    body: AccountPqEnrollmentMutationRequestV1,
    signal?: AbortSignal,
): Promise<AccountPqEnrollmentMutationResponseV1 | null> {
    return request('/v1/account/encryption', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
    }, async response => {
        if (response.status === 409) {
            const body = await response.json().catch(() => null);
            const refusal = AccountRecipientKeyUnavailableResponseSchema.safeParse(body);
            if (refusal.success) throw new AccountRecipientKeyUnavailableError(refusal.data.reason);
            if (body?.error === 'account_pq_enrollment_conflict') return null;
        }
        if (!response.ok) throw new Error(`Account proof enrollment returned HTTP ${response.status}`);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(await response.json());
    });
}

export async function ensureRecoveryAccountPqRecipientAtHome(
    request: AccountPqEnrollmentHomeRequest,
    input: Omit<Parameters<typeof enrollAccountFromRecoverySecretV1>[0], 'mutate' | 'randomBytes'> & Readonly<{
        signal?: AbortSignal;
        signedRecipient?: AccountPqCurrentBindingProof;
    }>,
): Promise<void> {
    if (input.signedRecipient) {
        const contentRoot = deriveAccountContentRootV2(input.recoverySecret);
        try {
            await requireOwnAccountSealRecipientV1({
                homeId: input.homeId, signedXWingRecipient: input.signedRecipient,
                own: { accountId: input.accountId, xWingPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot) },
            });
        } finally {
            contentRoot.fill(0);
        }
        return;
    }
    await enrollAccountFromRecoverySecretV1({
        ...input,
        randomBytes: getRandomBytes,
        mutate: body => requestAccountPqEnrollmentAtHome(request, body, input.signal),
    });
}

/** Enroll a newly provisioned Account with the issuer's restricted bearer and captured transport. */
export async function enrollCreatedAccountServicePq(
    endpoint: Parameters<typeof createServerFetchAtEndpoint>[0],
    input: Parameters<typeof ensureRecoveryAccountPqRecipientAtHome>[1],
): Promise<void> {
    const request = createServerFetchAtEndpoint(endpoint);
    await ensureRecoveryAccountPqRecipientAtHome(
        (path, init, consume) => request(path, init, { retry: 'none' }, consume),
        input,
    );
}

/** Returns whether enrollment finished for the still-current original credential. */
export async function enrollCreatedAccountPq(home: CreatedAccountHome, token: string): Promise<boolean> {
    const readCredential = () => TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: home.serverId });
    // A 0.2 sign-in is exchanged beside this run. The Account and its key stay the same, so the run goes on.
    const continuesSignIn = (current: AuthCredentials) => isSameAuthBearerSignIn(current.token, token)
        || (isLegacyHomeAccountToken(token) && parseToken(current.token) === parseToken(token));
    const credentials = await readCredential();
    if (home.isCurrent?.() === false || !credentials || !continuesSignIn(credentials) || !('secret' in credentials)
        // The keys of a Plain Account are historical custody; its recovery secret still proves the Account.
        || (credentials.custody === 'historical' && !home.signingKeyOnly) || credentials.recoveryLocator) return false;

    const accountId = parseToken(credentials.token);
    const credentialScopeKey = resolveAuthCredentialsScopeKey(credentials);
    const requestFor = (current: AuthCredentials) => createServerFetchAtEndpoint({
        endpointUrl: home.endpointUrl, serverId: home.serverId, credentials: current,
        ...(home.runtimeOrigin ? { runtimeOrigin: home.runtimeOrigin } : {}),
        ...(home.homeCarrier ? { homeCarrier: home.homeCarrier } : {}),
        ...(home.certificateEndpoint ? { certificateEndpoint: home.certificateEndpoint } : {}),
    });
    let mutationCredentials: AuthCredentials = credentials;
    const credentialIsCurrent = async () => {
        const current = await readCredential();
        if (home.isCurrent?.() === false || !current || !continuesSignIn(current)
            || resolveAuthCredentialsScopeKey({ ...current, token: credentials.token }) !== credentialScopeKey) return false;
        // Each mutation uses the bearer from the scope check immediately preceding it.
        mutationCredentials = current;
        return true;
    };
    try {
        let signedRecipient: AccountPqCurrentBindingProof | undefined;
        if (home.verifyExistingRecipient) {
            const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
            const currentness = await fetchAccountEncryptionCurrentness(credentials, { request: requestFor(credentials) });
            if (currentness.mode !== 'e2ee' || currentness.rotatedContentKeyFingerprint) return false;
            signedRecipient = currentness.signedXWingRecipient;
        }
        const recoverySecret = decodeBase64(credentials.secret, 'base64url');
        try {
            const request: AccountPqEnrollmentHomeRequest = (path, init, consume) => requestFor(mutationCredentials)(path, init, { retry: 'none' }, consume);
            const custody = { homeId: home.serverIdentityId, accountId, recoverySecret, credentialIsCurrent };
            if (home.signingKeyOnly) {
                await enrollAccountSigningKeyFromRecoverySecretV1({
                    ...custody, randomBytes: getRandomBytes, mutate: body => requestAccountPqEnrollmentAtHome(request, body),
                });
            } else await ensureRecoveryAccountPqRecipientAtHome(request, { ...custody, signedRecipient });
        } finally {
            recoverySecret.fill(0);
        }
    } catch (error) {
        if (!await credentialIsCurrent()) return false;
        throw error;
    }
    return await credentialIsCurrent();
}
