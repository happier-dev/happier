import type { RegistryHttpV1, RegistryHttpResultV1 } from '@happier-dev/protocol/registries';
import type { RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { isCommunityIndexExactReadUrlV1, readRegistryHttpRateLimitV1 } from '@happier-dev/protocol/registries';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

type RegistryFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const pendingJsonReads = createScopedResolutionSingleFlight<RegistryHttpResultV1<unknown>>();
const decodeJson = (response: Response): Promise<unknown> => response.json();

/** Platform HTTP only. Protocol owns format interpretation and direct/daemon placement. */
export function createUiRegistryHttpV1(fetch: RegistryFetch, signal?: AbortSignal,
    nowMs: () => number = Date.now, rateLimitedUntil = new Map<string, number>(), jsonReadScope?: object): RegistryHttpV1 {
    const read = async <T>(url: string, opts: { source?: RegistrySourceV1 } | undefined,
        decode: (response: Response) => Promise<T>, request: Readonly<{
            signal?: AbortSignal; init?: RequestInit;
        }> = {}): Promise<RegistryHttpResultV1<T>> => {
        const requestSignal = request.signal ?? signal;
        requestSignal?.throwIfAborted();
        // Saved Secrets materialize only in CLI/daemon processes, including on native clients.
        if (opts?.source?.token) return { ok: false, status: { state: 'auth_failed' } };
        const origin = new URL(url).origin;
        const limitedUntil = rateLimitedUntil.get(origin);
        if (limitedUntil !== undefined && limitedUntil > nowMs()) {
            return { ok: false, status: { state: 'rate_limited', retryAt: limitedUntil } };
        }
        // TypeError stays intact: only protocol's ordered fetch plan may move to a daemon.
        const response = await fetch(url, { ...request.init, credentials: 'omit', ...(requestSignal ? { signal: requestSignal } : {}) });
        requestSignal?.throwIfAborted();
        if (!response.ok) {
            const rateLimit = readRegistryHttpRateLimitV1({ status: response.status, headers: response.headers, nowMs: nowMs() });
            if (rateLimit) {
                if (rateLimit.retryAt !== undefined) rateLimitedUntil.set(origin, rateLimit.retryAt);
                return { ok: false, status: rateLimit };
            }
            return { ok: false, status: { state: response.status === 401 || response.status === 403 ? 'auth_failed'
                : response.status === 404 ? 'invalid_source' : 'unreachable' } };
        }
        try {
            const value = await decode(response);
            requestSignal?.throwIfAborted();
            return { ok: true, value, fetchedAt: nowMs() };
        } catch (error) {
            requestSignal?.throwIfAborted();
            if (error instanceof SyntaxError) return { ok: false, status: { state: 'invalid_source' } };
            throw error;
        }
    };
    return {
        getJson: (url, opts) => {
            const communityExact = isCommunityIndexExactReadUrlV1(url, opts?.source);
            if (!jsonReadScope || communityExact) return read(url, opts, decodeJson);
            return pendingJsonReads.run(JSON.stringify([url, opts?.source]),
                signal => read(url, opts, decodeJson, { signal }), { scope: jsonReadScope, signal });
        },
        getText: (url, opts) => read(url, opts, response => response.text()),
        getBytes: (url, opts) => read(url, opts, async response => new Uint8Array(await response.arrayBuffer())),
        postForm: (url, body, opts) => read(url, opts, response => response.text(), {
            init: { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } },
        }),
    };
}
