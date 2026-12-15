import { captureServerHttpBaseUrl, resolveServerHttpBaseUrl } from './serverHttpBaseUrl';
import { holdSessionSignIn } from './sessionSignInToken';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { createUserScopedSocket } from '@/api/session/sockets';
import { SESSION_CLIENT_ACCOUNT_CHANGE_KINDS } from '@/api/session/sessionChangesSyncOnConnect';
import type { SessionClientTransport } from '@/api/session/client/transport/sessionClientTransport';
import { configuration } from '@/configuration';
import { bindToHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readCurrentSignInToken } from '@/auth/refreshStoredCredentials';

/** Ordinary Account clients retain AccessKey provisioning and Account updates. */
export function createAccountSessionClientTransport(token: string): SessionClientTransport {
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
        holdSignIn: () => holdSessionSignIn({ token, readServerUrl, resolveToken }),
    });
}
