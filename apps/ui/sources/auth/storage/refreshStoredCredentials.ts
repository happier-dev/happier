import type { AuthCredentials } from './authCredentials';
import { TokenStorage } from './tokenStorage';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseToken, parseTokenPayload } from '@/utils/auth/parseToken';
import { decodeBase64 } from '@/encryption/base64';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import {
    ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1,
    ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
    AccountRefreshCredentialResponseV1Schema,
} from '@happier-dev/protocol/auth/refreshCredential';

const RENEW_BEFORE_EXPIRY_MS = 5 * 60_000;

export function tokenExpiresSoon(token: string): boolean {
    try {
        const exp = parseTokenPayload(token).exp;
        return typeof exp !== 'number' || exp * 1000 <= Date.now() + RENEW_BEFORE_EXPIRY_MS;
    } catch {
        return false;
    }
}

async function persistRenewedCredentials(input: Readonly<{ serverUrl: string; serverId: string }>,
    stored: AuthCredentials, next: AuthCredentials): Promise<AuthCredentials | null> {
    const persisted = await TokenStorage.setCredentialsForServerUrl(input.serverUrl,
        { serverId: input.serverId, expectedCredentials: stored }, next);
    return persisted ? next : await TokenStorage.getCredentialsForServerUrl(input.serverUrl, { serverId: input.serverId });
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
    serverIdentityId?: string;
}>): Promise<AuthCredentials | null> {
    const stored = await TokenStorage.getCredentialsForServerUrl(input.serverUrl, { serverId: input.serverId });
    if (!stored || stored.token !== input.credentials.token
        || input.credentials.refreshCredential !== undefined
            && stored.refreshCredential !== input.credentials.refreshCredential) return stored;
    if ('secret' in stored) {
        if (!input.force && !tokenExpiresSoon(stored.token)) return stored;
        const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
        const renewed = await authGetTokenAtEndpoint({
            endpointUrl: input.serverUrl,
            serverId: input.serverId,
            ...(input.serverIdentityId ? { serverIdentityId: input.serverIdentityId } : {}),
            ...(input.runtimeOrigin ? { runtimeOrigin: input.runtimeOrigin } : {}),
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
            secret: decodeBase64(stored.secret),
            ...(stored.recoveryLocator ? { locator: decodeBase64(stored.recoveryLocator) } : {}),
            expectedAccountId: parseToken(stored.token),
            replacesBearer: stored.token,
            requireExistingAccount: true,
            requireKeyChallengeV2: true,
        });
        return await persistRenewedCredentials(input, stored, { ...stored, token: renewed.token });
    }
    const refreshCredential = stored.refreshCredential;
    if (refreshCredential && !input.force && !tokenExpiresSoon(stored.token)) return stored;
    // A rejected bearer cannot prove bootstrap authority. Claim a refresh
    // credential only while the bearer is still accepted on normal startup.
    if (!refreshCredential && (!input.bootstrap || input.force)) return stored;
    // Paired and keyless devices claim their separate refresh credential once
    // while the bearer is still accepted; subsequent renewals send only it.
    const path = refreshCredential ? ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 : ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1;
    const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
            ...(!refreshCredential ? { Authorization: `Bearer ${stored.token}` } : {}) },
        body: JSON.stringify(refreshCredential ? { refreshCredential } : {}),
    };
    const readResponse = async (response: Response) => {
        if (!response.ok) {
            if (refreshCredential && response.status !== 401) throw new Error('refresh_credential_unavailable');
            return null;
        }
        const parsed = AccountRefreshCredentialResponseV1Schema.safeParse(await response.json().catch(() => null));
        if (!parsed.success) throw new Error('refresh_credential_response_invalid');
        return parsed.data;
    };
    // A renewal needed for a dial shares the Home peer's liveness budget through body completion.
    const result = input.request
        ? await readResponse(await input.request(path, init))
        : await createServerFetchAtEndpoint({
            endpointUrl: input.serverUrl,
            serverId: input.serverId,
            credentials: null,
            ...(input.runtimeOrigin ? { runtimeOrigin: input.runtimeOrigin } : {}),
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
        })(path, init, { includeAuth: false, retry: 'none', timeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS }, readResponse);
    if (!result) return stored;
    const next = { ...stored, token: result.token, refreshCredential: result.refreshCredential };
    return await persistRenewedCredentials(input, stored, next);
}
