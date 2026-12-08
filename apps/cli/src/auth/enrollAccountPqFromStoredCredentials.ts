import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    enrollAccountFromRecoverySecretV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';

import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { hasStoredSessionCredentialProvenance, readAccountE2eeCustody, readStoredCredentialsForServerId } from '@/persistence';

export async function enrollAccountPqFromStoredCredentials(input: Readonly<{
    accountId: string;
    homeId: string;
    serverId: string;
    serverBaseUrl: string;
    token: string;
    signal?: AbortSignal;
    isCurrent: () => boolean;
}>): Promise<void> {
    const readIncumbentSecret = async () => {
        if (!input.isCurrent()) return null;
        const credentials = await readStoredCredentialsForServerId(input.serverId);
        if (!input.isCurrent() || !credentials || credentials.token !== input.token
            || !hasStoredSessionCredentialProvenance(credentials) || readAccountE2eeCustody(credentials) !== 'active'
            || credentials.encryption?.type !== 'legacy' || credentials.encryption.recoveryLocator) return null;
        return credentials.encryption.secret;
    };
    const incumbentSecret = await readIncumbentSecret();
    if (!incumbentSecret) return;
    const recoverySecret = new Uint8Array(incumbentSecret);
    try {
        await enrollAccountFromRecoverySecretV1({
            homeId: input.homeId, accountId: input.accountId, recoverySecret, randomBytes,
            credentialIsCurrent: async () => {
                const current = await readIncumbentSecret();
                return current !== null && current.byteLength === recoverySecret.byteLength && timingSafeEqual(current, recoverySecret);
            },
            mutate: async body => {
                const response = await axios.patch<unknown>(`${input.serverBaseUrl}/v1/account/encryption`, body, {
                    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.token}` },
                    signal: input.signal,
                    timeout: configuration.sessionControlHttpTimeoutMs,
                    validateStatus: () => true,
                });
                if (response.status === 409 && body.operation === 'enroll_pq' && response.data !== null
                    && typeof response.data === 'object' && 'error' in response.data
                    && response.data.error === 'account_pq_enrollment_conflict') return null;
                if (response.status !== 200) throw new Error(`Account proof enrollment returned HTTP ${response.status}`);
                return AccountPqEnrollmentMutationResponseV1Schema.parse(response.data);
            },
        });
    } finally {
        recoverySecret.fill(0);
    }
}
