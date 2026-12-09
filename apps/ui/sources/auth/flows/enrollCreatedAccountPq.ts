import {
    AccountPqEnrollmentMutationResponseV1Schema,
    enrollAccountFromRecoverySecretV1,
    type AccountPqEnrollmentMutationRequestV1,
    type AccountPqEnrollmentMutationResponseV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseToken } from '@/utils/auth/parseToken';

export type CreatedAccountHome = Pick<Parameters<typeof createServerFetchAtEndpoint>[0],
    'endpointUrl' | 'homeCarrier'> & Readonly<{
        runtimeOrigin?: string | null;
        canonicalServerUrl: string;
        serverId: string;
        serverIdentityId: string;
        isCurrent?: () => boolean;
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
        if (response.status === 409 && (await response.json().catch(() => null))?.error === 'account_pq_enrollment_conflict') return null;
        if (!response.ok) throw new Error(`Account proof enrollment returned HTTP ${response.status}`);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(await response.json());
    });
}

/** Enrolls the persisted original recovery credential after the launch gate. */
export async function enrollCreatedAccountPq(home: CreatedAccountHome, token: string): Promise<void> {
    const readCredential = () => TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: home.serverId });
    const credentials = await readCredential();
    if (home.isCurrent?.() === false || credentials?.token !== token || !('secret' in credentials)
        || credentials.custody === 'historical' || credentials.recoveryLocator) return;

    const accountId = parseToken(token);
    const request = createServerFetchAtEndpoint({
        endpointUrl: home.endpointUrl, serverId: home.serverId, credentials,
        ...(home.runtimeOrigin ? { runtimeOrigin: home.runtimeOrigin } : {}),
        ...(home.homeCarrier ? { homeCarrier: home.homeCarrier } : {}),
    });
    const mutate = (body: AccountPqEnrollmentMutationRequestV1) => requestAccountPqEnrollmentAtHome(
        (path, init, consume) => request(path, init, { retry: 'none' }, consume), body,
    );

    const recoverySecret = decodeBase64(credentials.secret, 'base64url');
    try {
        await enrollAccountFromRecoverySecretV1({
            homeId: home.serverIdentityId, accountId, recoverySecret, randomBytes: getRandomBytes, mutate,
            credentialIsCurrent: async () => {
                const current = await readCredential();
                return home.isCurrent?.() !== false && current?.token === token && 'secret' in current
                    && current.secret === credentials.secret && current.custody !== 'historical' && !current.recoveryLocator;
            },
        });
    } finally {
        recoverySecret.fill(0);
    }
}
