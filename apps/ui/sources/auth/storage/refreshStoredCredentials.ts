import type { AuthCredentials } from './authCredentials';
import { TokenStorage } from './tokenStorage';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseTokenPayload } from '@/utils/auth/parseToken';
import {
    ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1,
    ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
    AccountRefreshCredentialResponseV1Schema,
} from '@happier-dev/protocol/auth/refreshCredential';

const RENEW_BEFORE_EXPIRY_MS = 5 * 60_000;

export function tokenExpiresSoon(token: string): boolean {
    try {
        const exp = parseTokenPayload(token).exp;
        return typeof exp === 'number' && exp * 1000 <= Date.now() + RENEW_BEFORE_EXPIRY_MS;
    } catch {
        return false;
    }
}

function hasSignInId(token: string): boolean {
    try {
        return typeof parseTokenPayload(token).sid === 'string';
    } catch {
        return false;
    }
}

export async function refreshStoredCredentialsForServer(input: Readonly<{
    serverUrl: string;
    serverId: string;
    credentials: AuthCredentials;
    force?: boolean;
    request?: (path: string, init: RequestInit) => Promise<Response>;
}>): Promise<AuthCredentials | null> {
    const stored = await TokenStorage.getCredentialsForServerUrl(input.serverUrl, { serverId: input.serverId });
    if (!stored || stored.token !== input.credentials.token
        || input.credentials.refreshCredential !== undefined
            && stored.refreshCredential !== input.credentials.refreshCredential) return stored;
    const refreshCredential = stored.refreshCredential;
    if (refreshCredential && !input.force && !tokenExpiresSoon(stored.token)) return stored;
    // A rejected bearer cannot prove bootstrap authority. Claim a refresh
    // credential only while the bearer is still accepted on normal startup.
    if (!refreshCredential && input.force) return stored;
    if (!refreshCredential && !hasSignInId(stored.token)) return stored;
    // A recovery-secret sign-in can use its existing challenge path. A paired or
    // keyless device claims its separate refresh credential once while its old
    // bearer is still accepted; subsequent renewals never send that bearer.
    if (!refreshCredential && 'secret' in stored) return stored;
    const request = input.request ?? ((path: string, init: RequestInit) =>
        createServerFetchAtEndpoint({ endpointUrl: input.serverUrl,
            serverId: input.serverId, credentials: null })(path, init,
            { includeAuth: false, retry: 'none' }));
    const response = await request(refreshCredential
        ? ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 : ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
            ...(!refreshCredential ? { Authorization: `Bearer ${stored.token}` } : {}) },
        body: JSON.stringify(refreshCredential ? { refreshCredential } : {}),
    });
    if (!response.ok) {
        if (refreshCredential && response.status !== 401) throw new Error('refresh_credential_unavailable');
        return stored;
    }
    const parsed = AccountRefreshCredentialResponseV1Schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error('refresh_credential_response_invalid');
    const next = { ...stored, token: parsed.data.token, refreshCredential: parsed.data.refreshCredential };
    const persisted = await TokenStorage.setCredentialsForServerUrl(input.serverUrl,
        { serverId: input.serverId, expectedCredentials: stored }, next);
    return persisted ? next : await TokenStorage.getCredentialsForServerUrl(input.serverUrl, { serverId: input.serverId });
}
