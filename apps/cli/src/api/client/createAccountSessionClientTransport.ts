import { captureServerHttpBaseUrl, resolveServerHttpBaseUrl } from './serverHttpBaseUrl';
import { holdSessionSignIn } from './sessionSignInToken';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { createUserScopedSocket } from '@/api/session/sockets';
import { SESSION_CLIENT_ACCOUNT_CHANGE_KINDS } from '@/api/session/sessionChangesSyncOnConnect';
import type { SessionClientTransport } from '@/api/session/client/transport/sessionClientTransport';
import { configuration } from '@/configuration';
import { bindToHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readCurrentSignInToken } from '@/auth/refreshStoredCredentials';

/**
 * Ordinary Account clients retain AccessKey provisioning and Account updates. A requester Session's
 * requests send exactly the token it was given. Its sockets reconnect with a renewal only when this
 * computer stores that very sign-in, never another one.
 */
export function createAccountSessionClientTransport(token: string, options: Readonly<{ requesterCustody?: boolean }> = {}): SessionClientTransport {
    const serverId = configuration.activeServerId;
    const serverUrl = resolveServerHttpBaseUrl();
    const readServerUrl = captureServerHttpBaseUrl();
    const resolveToken = async () => configuration.activeServerId === serverId
        ? await readCurrentSignInToken(token) : token;
    return Object.freeze({
        serverId,
        serverUrl,
        createSessionSocketTransport: bindToHostedSessionScope((binding: Parameters<SessionClientTransport['createSessionSocketTransport']>[0]) =>
            createSessionSocketTransport({ token, serverUrl, resolveToken, ...binding })),
        // One Account update connection per process and credential (a session host holds many Sessions).
        createAccountUpdatesSocket: bindToHostedSessionScope(() =>
            createUserScopedSocket({ token, serverUrl, resolveToken,
                accountChangeRows: SESSION_CLIENT_ACCOUNT_CHANGE_KINDS })),
        resolveToken,
        ...(options.requesterCustody ? {} : { holdSignIn: () => holdSessionSignIn({ token, readServerUrl, resolveToken }) }),
    });
}
