import { randomBytes, timingSafeEqual } from 'node:crypto';
import { registerSensitiveDiagnosticValues } from '@happier-dev/protocol/bugs/reports/redaction';
import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    enrollAccountFromRecoverySecretV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';

import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import axios from '@/api/client/credentialAxios';
import { createHttpStatusError, readServerRefusalCode } from '@/api/client/httpStatusError';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { hasStoredSessionCredentialProvenance, readAccountE2eeCustody, readStoredCredentialsForServerId } from '@/persistence';

function requireAccountPqHttpSuccess(response: Readonly<{ status: number; data: unknown }>): void {
    if (response.status === 200) return;
    throw createHttpStatusError(response.status, `Account proof enrollment returned HTTP ${response.status}`,
        readServerRefusalCode(response.data) ?? undefined);
}

/**
 * Enroll an ordinary E2EE Account's PQ verification and X-Wing recipient keys
 * using the incumbent recovery secret before it is discarded or rotated.
 */
export async function enrollAccountPqWithRecoverySecret(input: Readonly<{
    accountId: string;
    homeId: string;
    serverBaseUrl: string;
    token: string;
    recoverySecret: Uint8Array;
    signal?: AbortSignal;
    credentialIsCurrent: () => Promise<boolean>;
    skipIfEnrolledOrNonE2ee?: boolean;
    acquirePresentUserToken?: () => Promise<Buffer>;
}>): Promise<void> {
    const headers = {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${input.token}`,
    };
    if (input.skipIfEnrolledOrNonE2ee) {
        if (!await input.credentialIsCurrent()) return;
        const currentnessResponse = await axios.get<unknown>(
            `${input.serverBaseUrl}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`,
            {
                headers,
                signal: input.signal,
                timeout: configuration.sessionControlHttpTimeoutMs,
                validateStatus: () => true,
            },
        );
        // Predecessor Homes can lack this route and cannot require PQ enrollment.
        if (currentnessResponse.status === 404) return;
        requireAccountPqHttpSuccess(currentnessResponse);
        const currentness = AccountEncryptionCurrentnessResponseSchema.parse(currentnessResponse.data);
        if (currentness.mode !== 'e2ee' || currentness.pqEnrollmentAvailable) return;
    }
    const recoverySecret = new Uint8Array(input.recoverySecret);
    let enrollmentToken: Buffer | undefined;
    let lease: ReturnType<typeof registerSensitiveDiagnosticValues> | undefined;
    try {
        enrollmentToken = await input.acquirePresentUserToken?.();
        if (enrollmentToken) lease = registerSensitiveDiagnosticValues([enrollmentToken.toString('utf8')]);
        await enrollAccountFromRecoverySecretV1({
            homeId: input.homeId,
            accountId: input.accountId,
            recoverySecret,
            randomBytes,
            credentialIsCurrent: input.credentialIsCurrent,
            mutate: async body => {
                const response = await axios.patch<unknown>(`${input.serverBaseUrl}/v1/account/encryption`, body, {
                    headers: enrollmentToken ? { ...headers, Authorization: `Bearer ${enrollmentToken.toString('utf8')}` } : headers,
                    signal: input.signal,
                    timeout: configuration.sessionControlHttpTimeoutMs,
                    validateStatus: () => true,
                });
                if (response.status === 409 && body.operation === 'enroll_pq' && response.data !== null
                    && typeof response.data === 'object' && 'error' in response.data
                    && response.data.error === 'account_pq_enrollment_conflict') return null;
                requireAccountPqHttpSuccess(response);
                return AccountPqEnrollmentMutationResponseV1Schema.parse(response.data);
            },
        });
    } finally {
        recoverySecret.fill(0);
        try {
            if (enrollmentToken) {
                const token = enrollmentToken.toString('utf8');
                // This cleanup still runs when the login itself was cancelled.
                const loggedOut = await runWithServerHttpBaseUrl(input.serverBaseUrl, () =>
                    confirmAccountSignInLogout(token, AbortSignal.timeout(configuration.sessionControlHttpTimeoutMs)));
                if (!loggedOut) console.error('Could not confirm sign-out of the temporary Account sign-in used for post-quantum enrollment.');
            }
        } finally {
            enrollmentToken?.fill(0);
            lease?.close();
        }
    }
}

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
    const expectedSecret = new Uint8Array(incumbentSecret);
    try {
        await enrollAccountPqWithRecoverySecret({
            accountId: input.accountId,
            homeId: input.homeId,
            serverBaseUrl: input.serverBaseUrl,
            token: input.token,
            recoverySecret: expectedSecret,
            signal: input.signal,
            credentialIsCurrent: async () => {
                const current = await readIncumbentSecret();
                return current !== null && current.byteLength === expectedSecret.byteLength && timingSafeEqual(current, expectedSecret);
            },
        });
    } finally {
        expectedSecret.fill(0);
    }
}
