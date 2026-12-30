import { isPluginError, PluginError } from '../errors.js';
import type { HttpRequest, HttpStreamResponse } from './contracts.js';
import type { PluginHttpRuntimeAdapter } from './service.js';
import { readBoundedPluginHttpResponseBody, readDecodedFetchResponseHeaders } from './responseBody.js';

type ActionExecutionResultModule = typeof import('@happier-dev/protocol/actions/actionExecutionResult');
let actionExecutionResultModulePromise: Promise<ActionExecutionResultModule> | undefined;
function loadActionExecutionResult(): Promise<ActionExecutionResultModule> {
    return (actionExecutionResultModulePromise ??= import('@happier-dev/protocol/actions/actionExecutionResult').catch(error => {
        actionExecutionResultModulePromise = undefined;
        throw error;
    }));
}

type FetchInit = NonNullable<Parameters<typeof globalThis.fetch>[1]>;
type Fetch = (input: string, init?: FetchInit) => Promise<Response>;

function reportFetchBodyCancellationFailure(): void {
    // A provider or platform error may contain request credentials or private response bytes.
    console.warn('[plugin HTTP] Fetch response body cancellation failed');
}

/** The HTTP owner selects native following only when Fetch preserves its credential policy. */
export function createFetchPluginHttpRuntime(
    fetch: Fetch,
): PluginHttpRuntimeAdapter & Required<Pick<PluginHttpRuntimeAdapter, 'requestStream'>> {
    const open = async (request: HttpRequest, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        // Explicit reads revalidate even when a write changed a different URL.
        const init: FetchInit & { cache: 'no-cache' } = { method: request.method ?? 'GET', headers: request.headers,
            ...(request.body === undefined ? {} : { body: request.body as FetchInit['body'] }),
            redirect: request.redirect, credentials: 'omit', cache: 'no-cache', ...(signal ? { signal } : {}) };
        let response: Response;
        try { response = await fetch(request.url, init); }
        catch (error) {
            if (isPluginError(error)) throw error;
            // Fetch has no acknowledgement; cancellation after dispatch cannot
            // establish whether the remote request took effect.
            const { projectActionFailureCauseV1 } = await loadActionExecutionResult();
            throw new PluginError({ code: 'outcome_unknown',
                failureCause: projectActionFailureCauseV1(error, 'plugin.http.execute') });
        }
        // Android's fetch sets `redirected` on the unfollowed 3xx answer itself, which is what `manual` asks for.
        const unfollowedRedirect = request.redirect === 'manual' && response.status >= 300 && response.status < 400;
        if (response.type === 'opaqueredirect' || response.status === 0
            || (response.redirected && request.redirect !== 'follow' && !unfollowedRedirect)) {
            await response.body?.cancel().catch(reportFetchBodyCancellationFailure);
            throw new PluginError({ code: 'plugin_fetch_redirect_refused',
                message: 'This transport cannot expose the redirect response safely' });
        }
        return response;
    };
    const metadata = (response: Response, url: string) => ({ status: response.status,
        finalUrl: response.url || url, headers: readDecodedFetchResponseHeaders(response) });
    return Object.freeze({
        async request(request, options = {}) {
            const controller = new AbortController();
            const abort = () => controller.abort(options.signal?.reason);
            if (options.signal?.aborted) abort();
            else options.signal?.addEventListener('abort', abort, { once: true });
            try {
                const response = await open(request, controller.signal);
                if (request.responseBody === 'discard') {
                    await response.body?.cancel().catch(reportFetchBodyCancellationFailure);
                    return { ...metadata(response, request.url), body: new Uint8Array() };
                }
                const body = await readBoundedPluginHttpResponseBody(response, controller);
                return { ...metadata(response, request.url), body };
            } finally {
                options.signal?.removeEventListener('abort', abort);
            }
        },
        async requestStream(request, options = {}): Promise<HttpStreamResponse> {
            const response = await open(request, options.signal);
            const reader = response.body?.getReader();
            let disposed = false;
            const dispose = async () => {
                if (disposed) return;
                disposed = true;
                try { await reader?.cancel().catch(reportFetchBodyCancellationFailure); } finally { reader?.releaseLock(); }
            };
            return { ...metadata(response, request.url), dispose, chunks: { async *[Symbol.asyncIterator]() {
                try {
                    while (reader && !disposed) {
                        options.signal?.throwIfAborted();
                        const item = await reader.read();
                        if (item.done) return;
                        yield item.value;
                    }
                } finally { await dispose(); }
            } } };
        },
        async openWebSocket() {
            throw new PluginError({ code: 'plugin_fetch_adapter_unavailable', message: 'WebSockets are unavailable in this host context' });
        },
    });
}
