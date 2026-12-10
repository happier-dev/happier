import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { RestrictedSessionSocketProof } from '@/agent/runtime/sessionAttachPayload';
import type { Socket } from 'socket.io-client';
import { createHappierSocket } from '@happier-dev/sync-client';

import type { ManagedConnectionTransport } from '@happier-dev/connection-supervisor';

import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ClientToServerEvents, ServerToClientEvents } from '@/api/types';
import { configuration } from '@/configuration';
import { ensureSessionMachineAccessKeyBinding } from '@/api/session/ensureSessionMachineAccessKeyBinding';
import { getSocketIoProxyOptions } from '@/utils/proxy/socketIoProxy';
import { resolveSessionControlSocketConnectTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import {
    buildCurrentSessionRunnerCompatibilitySocketAuth,
} from '@/api/clientCompatibility/cliClientCompatibility';

export function createSessionSocketTransport(params: Readonly<{
    token: string;
    resolveToken?: () => Promise<string>;
    sessionId: string;
    machineId?: string;
    serverUrl?: string;
    transports?: string[];
    env?: NodeJS.ProcessEnv;
    /** The atomic materializer already created this exact Machine/Session AccessKey. */
    accessKeyBinding?: 'ensure' | 'preestablished';
    restrictedSessionExecution?: RestrictedSessionSocketProof;
}>): Readonly<{
    socket: Socket<ServerToClientEvents, ClientToServerEvents>;
    transport: ManagedConnectionTransport;
}> {
    const serverUrl = params.serverUrl
        ? normalizeServerHttpBaseUrl(params.serverUrl)
        : resolveServerHttpBaseUrl();
    const transports = params.transports ?? configuration.socketIoTransports;
    const env = params.env ?? sessionProcessEnvironment();
    const proxyOptions = getSocketIoProxyOptions({ targetUrl: serverUrl, env });

    const { socket: sharedSocket, transport: socketTransport } = createHappierSocket({
        endpoint: serverUrl,
        token: params.token,
        ...(params.resolveToken ? { resolveToken: params.resolveToken } : {}),
        clientType: 'session-scoped',
        sessionId: params.sessionId,
        ...(params.machineId ? { machineId: params.machineId } : {}),
        authExtras: {
            ...buildCurrentSessionRunnerCompatibilitySocketAuth(),
            ...(params.restrictedSessionExecution ? { restrictedSessionExecution: params.restrictedSessionExecution } : {}),
        },
        connectTimeoutMs: resolveSessionControlSocketConnectTimeoutMs(),
        ...(transports ? { transports } : null),
        withCredentials: true,
        engineOptions: {
            ...proxyOptions,
            ...(transports && transports.length > 1 ? { tryAllTransports: true } : null),
        },
    });
    const socket = sharedSocket as Socket<ServerToClientEvents, ClientToServerEvents>;
    const transport: ManagedConnectionTransport = {
        ...socketTransport,
        async connect(): Promise<void> {
            if (params.accessKeyBinding !== 'preestablished' && !params.restrictedSessionExecution) {
                await ensureSessionMachineAccessKeyBinding({
                    serverUrl,
                    token: params.resolveToken ? await params.resolveToken() : params.token,
                    sessionId: params.sessionId,
                    machineId: params.machineId,
                });
            } else if (!params.machineId) {
                throw new Error('preestablished_session_access_key_requires_machine');
            }
            await socketTransport.connect();
        },
    };

    return { socket, transport };
}
