import { createHomeTransportFetch } from '@/sync/http/createHomeTransportFetch';
import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';

/**
 * Requests to a Home made outside its Account connection, with the certificate this device chose for it;
 * `request` is undefined when it chose none.
 * The certificate connection stays open until `use` settles, so a response may be read as a stream.
 */
export async function withHomeCertificateFetch<T>(
    homeUrl: string, signal: AbortSignal | undefined, use: (request: typeof fetch | undefined) => Promise<T>,
): Promise<T> {
    const certificateEndpoint = await prepareHomeClientCertificateEndpoint(homeUrl, null, signal);
    if (!certificateEndpoint) return await use(undefined);
    try {
        return await use(createHomeTransportFetch(null, undefined, undefined, { certificateEndpoint }));
    } finally {
        await certificateEndpoint.endpoint.release();
    }
}
