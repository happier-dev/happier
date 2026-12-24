import { readHomeClientCertificateBinding, type PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode, readHomeClientCertificateRefusal } from '@/sync/runtime/homeClientCertificates/types';
import { desktopCertificateFetch } from '@/utils/platform/tauri/transferFetch';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { runtimeFetch, runtimeFetchManualResponse, type RuntimeFetchAtIssue } from '@/utils/system/runtimeFetch';

/** The platform's own network client refuses a certificate that can't be used any more without saying why. */
function directCertificateFetch({ origin, endpoint }: PreparedHomeCertificateEndpoint): RuntimeFetchAtIssue {
    return async (input, init, beforeIssue) => {
        try {
            return await runtimeFetchManualResponse(input, init, beforeIssue);
        } catch (error) {
            if (init?.signal?.aborted || await endpoint.isListening()) throw error;
            const binding = await readHomeClientCertificateBinding(origin);
            if (binding?.status === 'failed') throw new HomeClientCertificateTransportError(binding.code);
            if (!binding || binding.status === 'available') throw error;
            throw new HomeClientCertificateTransportError(
                binding.status === 'expired' ? 'client_certificate_expired' : 'client_certificate_unavailable',
            );
        }
    };
}

/**
 * Issues a Home request on its selected carrier or the platform transport.
 * Bearer recovery runs only at physical issue, after the platform has prepared the request.
 */
export function createHomeTransportFetch(
    homeCarrier: HomeCarrier | null | undefined,
    onIssued?: () => void,
    prepareBearer?: (headers: Headers) => void,
    options?: Readonly<{ redirectPolicy?: 'platform'; certificateEndpoint?: PreparedHomeCertificateEndpoint }>,
): typeof fetch {
    const issueOrdinary: RuntimeFetchAtIssue = !prepareBearer && options?.redirectPolicy === 'platform'
        ? runtimeFetch : runtimeFetchManualResponse;
    const certificate = options?.certificateEndpoint;
    const issueCertificate = certificate?.endpoint.host ? desktopCertificateFetch(certificate.endpoint.leaseId)
        : certificate?.endpoint.direct ? directCertificateFetch(certificate) : runtimeFetchManualResponse;
    const issue: (
        input: RequestInfo | URL, init?: RequestInit, beforeIssue?: (headers?: Headers) => void,
    ) => Promise<Response> = homeCarrier
        ? (input, init, beforeIssue) => homeCarrier.request(String(input), init ?? {}, beforeIssue)
        : certificate ? async (input, init, beforeIssue) => {
            const url = input instanceof Request ? input.url : String(input);
            if (new URL(url).origin !== certificate.origin) return runtimeFetchManualResponse(input, init, beforeIssue);
            const headers = certificate.endpoint.requestHeaders(new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)));
            const request = input instanceof Request ? new Request(certificate.endpoint.requestUrl(url), input) : certificate.endpoint.requestUrl(url);
            const requestInit = { ...init, headers, credentials: 'omit', redirect: 'manual' } as const;
            let response: Response;
            try {
                response = await issueCertificate(request, requestInit, beforeIssue && (() => beforeIssue(headers)));
            } catch (error) {
                const failure = certificate.endpoint.host && typeof error === 'string' ? readHomeClientCertificateFailureCode(error) : undefined;
                if (failure) throw new HomeClientCertificateTransportError(failure.code);
                throw error;
            }
            // A certificate was offered, so a gateway that still reports none doesn't take this one: the phone keeps back
            // a certificate whose issuer the gateway doesn't list.
            if (response.status === 400 && (await readHomeClientCertificateRefusal(response.clone())).code !== 'http_bad_request') {
                throw new HomeClientCertificateTransportError('client_certificate_rejected');
            }
            // The native listener strips these fields from upstream responses.
            // Read them only for this acquired loopback route.
            if (certificate.endpoint.direct || response.status !== 502) return response;
            const failure = readHomeClientCertificateFailureCode(
                response.headers.get('x-happier-home-client-certificate-failure') ?? undefined,
            );
            const forwardedStatus = Number(response.headers.get('x-happier-home-client-certificate-status'));
            const redirected = forwardedStatus === 301 || forwardedStatus === 302 || forwardedStatus === 303
                || forwardedStatus === 307 || forwardedStatus === 308;
            if (!failure && !redirected) return response;
            void response.body?.cancel().catch(() => {});
            if (failure) throw new HomeClientCertificateTransportError(failure.code);
            const location = response.headers.get('location');
            return new Response(null, {
                status: forwardedStatus,
                ...(location === null ? {} : { headers: { location } }),
            });
        } : issueOrdinary;

    if (!prepareBearer) return onIssued ? (input, init) => issue(input, init, onIssued) : issue;

    let initialHop = true;
    return (input, init) => {
        const original = init?.headers ?? (input instanceof Request ? input.headers : undefined);
        const headers = original instanceof Headers ? original : new Headers(original);
        const request = headers === original ? init : { ...init, headers };
        const beforeIssue = (headersAtIssue = headers) => {
            // The redirect owner already stripped credentials on an off-Home hop.
            if (initialHop || headersAtIssue.has('Authorization')) prepareBearer(headersAtIssue);
            initialHop = false;
            onIssued?.();
        };
        return issue(input, request, beforeIssue);
    };
}
