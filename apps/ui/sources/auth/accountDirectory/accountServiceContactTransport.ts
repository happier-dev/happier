import type { HomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { getServerProfileById, resolveAccountServiceOperationAddress } from '@/sync/domains/server/serverProfiles';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { requiresSelectedIrohLoopbackTransport } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';

/** Keeps the chosen Account Service transport available through response consumption. */
export async function withAccountServiceContactTransport<T>(
    endpointUrl: string,
    input: HomeAuthenticationTransport & Readonly<{
        canonicalServerUrl?: string;
        serverIdentityId?: string | null;
        signal?: AbortSignal;
    }>,
    run: (transport: Omit<HomeAuthenticationTransport, 'runtimeOrigin'> & { runtimeOrigin: string }) => Promise<T>,
): Promise<T> {
    const prepared = input.certificateEndpoint || input.homeCarrier;
    const runtimeOrigin = input.runtimeOrigin || (prepared
        ? endpointUrl : resolveAccountServiceOperationAddress(endpointUrl, input).address);
    if (!prepared && !input.runtimeOrigin) {
        const profile = getServerProfileById(input.serverIdentityId ?? '');
        if (requiresSelectedIrohLoopbackTransport(profile, runtimeOrigin)) {
            throw new ServerScopedTransportUnavailableError();
        }
    }
    const endpoint = prepared
        ? null
        : await prepareHomeClientCertificateEndpoint(runtimeOrigin, null, input.signal, 'accountService');
    try {
        return await run({
            runtimeOrigin,
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
            ...(endpoint || input.certificateEndpoint ? { certificateEndpoint: endpoint ?? input.certificateEndpoint } : {}),
        });
    } finally {
        await endpoint?.endpoint.release();
    }
}
