import { createHappierSocket, type HappierSocket } from '@happier-dev/sync-client';
import { buildAccountChangeRowsSocketAuthV1 } from '@happier-dev/protocol/changes';
import type { ManagedConnectionTransport } from '@happier-dev/connection-supervisor';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilitySocketAuthV1,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { resolveSocketIoDial, resolveSocketIoTransportOptionsForCarrier } from '@/sync/runtime/socketIoTransports';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { resolveServerRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { recheckPlainHttpHomeForDial } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';

export type ConcurrentServerSocket = HappierSocket;

export function createConcurrentServerSocketTransport(params: Readonly<{
    serverUrl: string;
    token: string;
    carrier?: 'https' | 'iroh';
    runtimeOrigin?: string;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
}>): Readonly<{
    socket: ConcurrentServerSocket;
    transport: ManagedConnectionTransport;
}> {
    const { transports, engineOptions } = resolveSocketIoTransportOptionsForCarrier(params.carrier);
    const certificateEndpoint = params.carrier === 'iroh' ? undefined : params.certificateEndpoint;
    return createHappierSocket({
        ...resolveSocketIoDial(resolveServerRuntimeOrigin(params), certificateEndpoint, engineOptions),
        transports,
        connectTimeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS,
        token: params.token,
        ...(params.homeCarrier || certificateEndpoint ? {} : { resolveToken: async () => {
            await recheckPlainHttpHomeForDial(params);
            return params.token;
        } }),
        clientType: 'user-scoped',
        clientPurpose: 'concurrent-server-cache',
        authExtras: {
            ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            ...buildAccountChangeRowsSocketAuthV1(['account']),
        },
        ...(params.homeCarrier ? { websocketFactory: params.homeCarrier.createWebSocket } : {}),
    });
}
