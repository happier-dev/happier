import type { HomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { resolveSavedHomeRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';

/** Keeps the chosen Account Service transport available through response consumption. */
export async function withAccountServiceContactTransport<T>(
    endpointUrl: string,
    input: HomeAuthenticationTransport & Readonly<{ signal?: AbortSignal }>,
    run: (transport: Omit<HomeAuthenticationTransport, 'runtimeOrigin'> & { runtimeOrigin?: string }) => Promise<T>,
): Promise<T> {
    // A Home can be its own sign-in service: then it is asked at the address the person kept for it.
    const runtimeOrigin = input.runtimeOrigin || (input.homeCarrier ? undefined : resolveSavedHomeRuntimeOrigin(endpointUrl) ?? undefined);
    const endpoint = input.certificateEndpoint || input.homeCarrier
        ? null
        : await prepareHomeClientCertificateEndpoint(runtimeOrigin ?? endpointUrl, null, input.signal, 'accountService');
    try {
        return await run({
            ...(runtimeOrigin || endpoint ? { runtimeOrigin: runtimeOrigin ?? endpointUrl } : {}),
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
            ...(endpoint || input.certificateEndpoint ? { certificateEndpoint: endpoint ?? input.certificateEndpoint } : {}),
        });
    } finally {
        await endpoint?.endpoint.release();
    }
}
