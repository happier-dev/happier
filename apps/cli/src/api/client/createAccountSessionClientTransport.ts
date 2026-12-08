import { resolveServerHttpBaseUrl } from './serverHttpBaseUrl';
import { readStoredCredentialsForServerId } from '@/persistence';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { createUserScopedSocket } from '@/api/session/sockets';
import { SESSION_CLIENT_ACCOUNT_CHANGE_KINDS } from '@/api/session/sessionChangesSyncOnConnect';
import type { SessionClientTransport } from '@/api/session/client/transport/sessionClientTransport';
import { configuration } from '@/configuration';
import { bindToHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readAccountIdFromToken, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';
import { renewStoredCredentialsForActiveHome } from '@/auth/refreshStoredCredentials';

/** Ordinary Account clients retain AccessKey provisioning and Account updates. */
export function createAccountSessionClientTransport(token: string): SessionClientTransport {
    const serverId = configuration.activeServerId;
    const serverUrl = resolveServerHttpBaseUrl();
    const accountId = readAccountIdFromToken(token);
    const signInId = readAccountSignInIdFromToken(token);
    const resolveToken = accountId && signInId ? async () => {
        if (configuration.activeServerId !== serverId) return token;
        const stored = await readStoredCredentialsForServerId(serverId).catch(() => null);
        if (!stored || readAccountIdFromToken(stored.token) !== accountId
            || readAccountSignInIdFromToken(stored.token) !== signInId) return token;
        const refreshed = await renewStoredCredentialsForActiveHome();
        if (!refreshed || readAccountIdFromToken(refreshed.token) !== accountId
            || readAccountSignInIdFromToken(refreshed.token) !== signInId) return token;
        return refreshed.token;
    } : undefined;
    return Object.freeze({
        serverId,
        serverUrl,
        createSessionSocketTransport: bindToHostedSessionScope((binding: Parameters<SessionClientTransport['createSessionSocketTransport']>[0]) =>
            createSessionSocketTransport({ token, serverUrl, ...(resolveToken ? { resolveToken } : {}), ...binding })),
        // One Account update connection per process and credential (a session host holds many Sessions).
        createAccountUpdatesSocket: bindToHostedSessionScope(() =>
            createUserScopedSocket({ token, serverUrl, ...(resolveToken ? { resolveToken } : {}),
                accountChangeRows: SESSION_CLIENT_ACCOUNT_CHANGE_KINDS })),
        resolveToken: resolveToken ?? (async () => (await readStoredCredentialsForServerId(serverId))?.token ?? null),
    });
}
