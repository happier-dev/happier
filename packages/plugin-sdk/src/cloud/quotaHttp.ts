import type { HttpResponse } from '../services/io.js';
import { ConnectedServiceQuotaFetchError } from './auth.js';
import { parseRetryAfterHeader } from './quotaTiming.js';

const UTF8_DECODER = new TextDecoder();

/**
 * Read a quota document while preserving the original HTTP refusal or cancellation.
 * @realm daemon
 */
export async function readConnectedAccountQuotaHttp(input: Readonly<{
    request: () => Promise<HttpResponse>;
    serviceName: string;
    observedAtMs: number;
    signal?: AbortSignal;
    acceptsStatus?: (status: number) => boolean;
    /** Return a recognized, safe vendor code for diagnostics. */
    readProviderCode?: (response: HttpResponse) => string | undefined;
}>): Promise<unknown> {
    let response: HttpResponse;
    try {
        response = await input.request();
    } catch {
        input.signal?.throwIfAborted();
        throw new ConnectedServiceQuotaFetchError(`${input.serviceName} quota request failed`, { quotaFetchErrorCode: 'network' });
    }
    input.signal?.throwIfAborted();
    const { status } = response;
    if (!(input.acceptsStatus ? input.acceptsStatus(status) : status === 200)) {
        const quotaFetchErrorCode = status === 401 ? 'auth_failure'
            : status === 429 || status >= 500 ? 'provider_backoff' : 'network';
        const providerCode = input.readProviderCode?.(response);
        throw new ConnectedServiceQuotaFetchError(`${input.serviceName} quota returned HTTP ${status}${providerCode ? `: ${providerCode}` : ''}`, {
            status,
            quotaFetchErrorCode,
            providerCode,
            ...parseRetryAfterHeader(response.headers['retry-after'], { nowMs: input.observedAtMs }),
        });
    }
    try {
        return JSON.parse(UTF8_DECODER.decode(response.body)) as unknown;
    } catch {
        throw new ConnectedServiceQuotaFetchError(`${input.serviceName} quota response is malformed`, { quotaFetchErrorCode: 'malformed' });
    }
}
