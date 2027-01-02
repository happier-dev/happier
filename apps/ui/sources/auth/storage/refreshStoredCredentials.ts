import { isHomeIdentityMismatch, isSignInRenewalRefusal } from '@/auth/flows/authenticationFailure';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import type { AuthCredentials } from './authCredentials';
import { isSignInHeldForNewKey, TokenStorage } from './tokenStorage';
import { admitHomeCredential, captureHomeCredentialReadSuccessor } from '@/sync/runtime/orchestration/homeAccountChange';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { isLegacyHomeAccountToken, isPasswordHomeAccountToken } from '@/auth/context/credentialAuthority';
import { parseToken, parseTokenPayload } from '@/utils/auth/parseToken';
import { decodeBase64 } from '@/encryption/base64';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import {
    ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1,
    ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
    AccountRefreshCredentialErrorV1Schema,
    AccountRefreshCredentialResponseV1Schema,
} from '@happier-dev/protocol/auth/refreshCredential';
import { buildRetryLaterProbeResultFromResponse } from '@happier-dev/connection-supervisor';
import { readHomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { HomeSignInRenewalUnavailableError, ServerReachabilityOfflineError } from '@/sync/runtime/connectivity/transientConnectivityErrors';

const RENEW_BEFORE_EXPIRY_MS = 5 * 60_000;

export function tokenExpiresSoon(token: string): boolean {
    try {
        const exp = parseTokenPayload(token).exp;
        return typeof exp !== 'number' || exp * 1000 <= Date.now() + RENEW_BEFORE_EXPIRY_MS;
    } catch {
        return false;
    }
}

// A sibling browser tab can write the vault without notifying this App. A
// local mutation that arrived during this particular read still wins.
export async function readRefreshVault(input: Readonly<{ serverUrl: string; serverId: string }>): Promise<AuthCredentials | null> {
    const readSuccessor = captureHomeCredentialReadSuccessor(input.serverId);
    const credentials = await TokenStorage.getCredentialsForServerUrl(input.serverUrl, {
        serverId: input.serverId,
        requireConfirmedAbsence: true,
    });
    const successor = readSuccessor();
    if (successor) return successor.credentials;
    if (!credentials) admitHomeCredential(input.serverId, null);
    return credentials;
}

async function persistRenewedCredentials(input: Readonly<{ serverUrl: string; serverId: string }>,
    stored: AuthCredentials, next: AuthCredentials): Promise<AuthCredentials | null> {
    const persisted = await TokenStorage.setCredentialsForServerUrl(input.serverUrl,
        { serverId: input.serverId, expectedCredentials: stored }, next);
    return persisted ? next : await readRefreshVault(input);
}

export async function refreshStoredCredentialsForServer(input: Readonly<{
    serverUrl: string;
    serverId: string;
    credentials: AuthCredentials;
    force?: boolean;
    bootstrap?: boolean;
    request?: (path: string, init: RequestInit) => Promise<Response>;
    runtimeOrigin?: string;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    serverIdentityId?: string;
    signal?: AbortSignal;
}>): Promise<AuthCredentials | null> {
    const stored = await readRefreshVault(input);
    throwIfAborted(input.signal);
    if (!stored || stored.token !== input.credentials.token
        || input.credentials.refreshCredential !== undefined
            && stored.refreshCredential !== input.credentials.refreshCredential) return stored;
    if (isSignInHeldForNewKey(stored)) return stored;
    const refreshCredential = stored.refreshCredential;
    if ('secret' in stored && !refreshCredential && !(input.bootstrap && isPasswordHomeAccountToken(stored.token))) {
        // An admitted released bearer goes through the focused Home's exchange. After a refusal the Home
        // decides here whether the Account key may renew it.
        const released = isLegacyHomeAccountToken(stored.token);
        if (input.bootstrap || released && !input.force) return stored;
        if (!input.force && !tokenExpiresSoon(stored.token)) return stored;
        const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
        const serverIdentityId = input.serverIdentityId ?? getServerProfileById(input.serverId)?.serverIdentityId;
        const renewed = await authGetTokenAtEndpoint({
            endpointUrl: input.serverUrl,
            serverId: input.serverId,
            ...(serverIdentityId ? { serverIdentityId } : {}),
            ...(input.runtimeOrigin ? { runtimeOrigin: input.runtimeOrigin } : {}),
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
            ...(input.certificateEndpoint ? { certificateEndpoint: input.certificateEndpoint } : {}),
            secret: decodeBase64(stored.secret, 'base64url'),
            ...(stored.recoveryLocator ? { locator: decodeBase64(stored.recoveryLocator, 'base64url') } : {}),
            expectedAccountId: parseToken(stored.token),
            replacesBearer: stored.token,
            signal: input.signal,
            requireExistingAccount: true,
        });
        const persisted = await TokenStorage.commitHomeKeyChallengeRenewal(input.serverUrl,
            { serverId: input.serverId, ...(released ? { preserveHistoricalEncryption: true } : {}) }, stored, renewed.token);
        return persisted ? { ...stored, token: renewed.token }
            : await readRefreshVault(input);
    }
    if (refreshCredential && !input.force && !tokenExpiresSoon(stored.token)) return stored;
    // A rejected bearer cannot prove bootstrap authority. Claim a refresh
    // credential only while the bearer is still accepted on normal startup.
    if (!refreshCredential && (!input.bootstrap || input.force)) return stored;
    // Bootstrap keeps the local key while exchanging only the admitted bearer.
    const path = refreshCredential ? ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 : ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1;
    const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
            ...(!refreshCredential ? { Authorization: `Bearer ${stored.token}` } : {}) },
        body: JSON.stringify(refreshCredential ? { refreshCredential } : {}),
    };
    const readResponse = async (response: Response) => {
        if (!response.ok) {
            if (refreshCredential && response.status !== 401) {
                throw new HomeSignInRenewalUnavailableError(buildRetryLaterProbeResultFromResponse(response, `HTTP ${response.status}`));
            }
            if (refreshCredential && !AccountRefreshCredentialErrorV1Schema.safeParse(await response.json().catch(() => null)).success) {
                return 'unreachable' as const;
            }
            return null;
        }
        const parsed = AccountRefreshCredentialResponseV1Schema.safeParse(await response.json().catch(() => null));
        if (!parsed.success) throw new Error('refresh_credential_response_invalid');
        return parsed.data;
    };
    // A renewal needed for a dial shares the Home peer's liveness budget through body completion.
    // It is never cancelled halfway: the Home has already replaced the credential, and a
    // discarded answer would leave this device signed out.
    const result = input.request
        ? await readResponse(await input.request(path, init))
        : await createServerFetchAtEndpoint({
            endpointUrl: input.serverUrl,
            serverId: input.serverId,
            credentials: null,
            ...(input.runtimeOrigin ? { runtimeOrigin: input.runtimeOrigin } : {}),
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
            ...(input.certificateEndpoint ? { certificateEndpoint: input.certificateEndpoint } : {}),
        })(path, init, { includeAuth: false, retry: 'none', timeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS }, readResponse);
    if (result === null || result === 'unreachable') {
        const current = await readRefreshVault(input);
        if (result === 'unreachable' && current?.token === stored.token && current.refreshCredential === refreshCredential) {
            throw new ServerReachabilityOfflineError('HTTP 401');
        }
        return current;
    }
    const next = { ...stored, token: result.token, refreshCredential: result.refreshCredential };
    return await persistRenewedCredentials(input, stored, next);
}

/** Settle a bearer refusal using the vault's incumbent renewal path. */
export async function renewRefusedHomeSignIn(input: Omit<Parameters<typeof refreshStoredCredentialsForServer>[0],
    'bootstrap' | 'credentials' | 'force'> & Readonly<{ token: string }>): Promise<
    | Readonly<{ kind: 'renewed'; credentials: AuthCredentials }>
    | Readonly<{ kind: 'refused'; retainCredentials: boolean }>
    | Readonly<{ kind: 'withdrawn' }>
    | Readonly<{ kind: 'unavailable'; error: HomeSignInRenewalUnavailableError }>
> {
    try {
        const credentials = await refreshStoredCredentialsForServer({ ...input, credentials: { token: input.token }, force: true });
        if (!credentials) return { kind: 'withdrawn' };
        if (credentials.token === input.token) {
            // A waiting tab cannot renew until the tab holding the new Account key writes its bearer.
            if (isSignInHeldForNewKey(credentials) && tokenExpiresSoon(credentials.token)) {
                return { kind: 'unavailable', error: new HomeSignInRenewalUnavailableError() };
            }
            return { kind: 'refused', retainCredentials: false };
        }
        return { kind: 'renewed', credentials };
    } catch (error) {
        if (isSignInRenewalRefusal(error)) return { kind: 'refused', retainCredentials: true };
        throwIfAborted(input.signal);
        if (readHomeClientCertificateFailure(error) || isHomeIdentityMismatch(error)) throw error;
        return { kind: 'unavailable', error: error instanceof HomeSignInRenewalUnavailableError
            ? error
            : new HomeSignInRenewalUnavailableError() };
    }
}
