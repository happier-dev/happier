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
    const mutate = (body: AccountPqEnrollmentMutationRequestV1): Promise<AccountPqEnrollmentMutationResponseV1 | null> =>
        request('/v1/account/encryption', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }, { retry: 'none' }, async response => {
            if (response.status === 409 && body.operation === 'enroll_pq'
                && (await response.json().catch(() => null))?.error === 'account_pq_enrollment_conflict') return null;
            if (!response.ok) throw new Error(`Account proof enrollment returned HTTP ${response.status}`);
            return AccountPqEnrollmentMutationResponseV1Schema.parse(await response.json());
        });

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
