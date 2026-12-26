import {
    createManagedConnectionSupervisor,
    DEFAULT_MANAGED_CONNECTION_POLICY,
    type ManagedConnectionSupervisor,
    type ManagedConnectionSupervisorConfig,
} from '@happier-dev/connection-supervisor';
import { log } from '@/log';
import { refreshHeldDesktopHomeClientCertificate, type PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';

import { resolveSocketErrorClassification } from './resolveSocketErrorClassification';

/** Persistent socket demand follows HTTP readiness, without writing HTTP verdicts. */
export function createSocketConnectionSupervisor(
    config: Pick<ManagedConnectionSupervisorConfig, 'createTransport' | 'onConnected' | 'onStateChange'>
        & Partial<Pick<ManagedConnectionSupervisorConfig, 'probeReadiness' | 'classifyTransportErrorToProbeResult' | 'onAuthFailed'>>
        & { certificateEndpoint?: PreparedHomeCertificateEndpoint },
): ManagedConnectionSupervisor {
    const { certificateEndpoint, ...socketConfig } = config;
    const supervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY,
        // Socket supervision only runs while HTTP reachability certifies the Home online;
        // attempt the single fast retry immediately and preserve exponential backoff on retry >= 2.
        initialFastRetryDelayMs: 0,
        probeReadiness: async () => ({ status: 'ready' }),
        classifyTransportErrorToProbeResult: error => {
            const { statusCode } = resolveSocketErrorClassification(error);
            // The Home rejects an invalid Socket.IO credential with a structured 401.
            return statusCode === 401 ? { status: 'auth_failed', statusCode } : null;
        },
        ...socketConfig,
        ...(certificateEndpoint?.endpoint.host ? {
            async onBeforeReconnect() {
                const retired = await refreshHeldDesktopHomeClientCertificate(certificateEndpoint, true).catch(() => {
                    log.log('[homeClientCertificate] Could not refresh the desktop certificate before reconnecting');
                    return false;
                });
                // Recovery replaces the carrier for every holder. This supervisor can only dial its old lease.
                if (retired) await supervisor.stop();
            },
        } : {}),
        onConnected: context => {
            supervisor.resetRetryBackoff?.();
            return config.onConnected?.(context);
        },
    });
    return supervisor;
}
