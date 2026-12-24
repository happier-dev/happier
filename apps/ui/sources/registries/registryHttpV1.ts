import type { RegistryHttpV1, RegistryHttpResultV1 } from '@happier-dev/protocol/registries';
import type { RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { isCommunityIndexExactReadUrlV1, readCommunityIndexCatalogFailureV1, readCommunityIndexHttpRefusalV1, readCommunityIndexUpdatePostRefusalV1, readGitHubRepositoryV1, readRegistryHttpRateLimitV1, registryTokenHeaderV1 } from '@happier-dev/protocol/registries';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

type RegistryFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const pendingJsonReads = createScopedResolutionSingleFlight<RegistryHttpResultV1<unknown>>();
const decodeJson = (response: Response): Promise<unknown> => response.json();

/** Platform HTTP only. Protocol owns format interpretation and direct/daemon placement. */
export function createUiRegistryHttpV1(fetch: RegistryFetch, signal?: AbortSignal,
    nowMs: () => number = Date.now, rateLimitedUntil = new Map<string, number>(), jsonReadScope?: object, configuredGitHubUrl?: string,
    openToken?: (source: RegistrySourceV1, signal?: AbortSignal) => Promise<string | null>): RegistryHttpV1 {
    // One finite reader opens each saved token once.
    const tokens = new Map<string, Promise<string | null>>();
    const tokenFor = (source: RegistrySourceV1, tokenSignal?: AbortSignal): Promise<string | null> => {
        const ref = source.token!.secretRef;
        let token = tokens.get(ref);
        if (!token) {
            token = openToken?.(source, tokenSignal) ?? Promise.resolve(null);
            tokens.set(ref, token);
            void token.catch(() => { tokens.delete(ref); });
        }
        return token;
    };
    const repo = configuredGitHubUrl ? readGitHubRepositoryV1(configuredGitHubUrl) : null;
    const repoPath = repo ? `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}` : undefined;
    const read = async <T>(url: string, opts: { source?: RegistrySourceV1 } | undefined,
        decode: (response: Response) => Promise<T>, request: Readonly<{
            signal?: AbortSignal; init?: RequestInit; communityExact?: boolean; jsonPost?: boolean;
        }> = {}): Promise<RegistryHttpResultV1<T>> => {
        const requestSignal = request.signal ?? signal;
        requestSignal?.throwIfAborted();
        const { origin, pathname } = new URL(url);
        const source = opts?.source;
        // The token goes to the registry's own address only. Other addresses the catalog names are read without it.
        let tokenHeader: ReturnType<typeof registryTokenHeaderV1> | null = null;
        if (source?.token) {
            const token = await tokenFor(source, requestSignal);
            requestSignal?.throwIfAborted();
            if (!token) return { ok: false, status: { state: 'auth_failed' } };
            if (new URL(source.url).origin === origin) {
                try { tokenHeader = registryTokenHeaderV1(source, token); }
                catch { return { ok: false, status: { state: 'auth_failed' } }; }
            }
        }
        const limitedUntil = rateLimitedUntil.get(origin);
        if (limitedUntil !== undefined && limitedUntil > nowMs()) {
            return { ok: false, status: { state: 'rate_limited', retryAt: limitedUntil } };
        }
        // TypeError stays intact: only protocol's ordered fetch plan may move to a daemon.
        const communityExact = request.communityExact ?? isCommunityIndexExactReadUrlV1(url, opts?.source);
        const response = await fetch(url, { ...request.init,
            // A redirect could carry the token to another address.
            ...(tokenHeader ? { redirect: 'error' as const, headers: { ...request.init?.headers as Record<string, string> | undefined, [tokenHeader.name]: tokenHeader.value } } : {}),
            credentials: 'omit', ...(communityExact ? { cache: 'no-cache' } : {}), ...(requestSignal ? { signal: requestSignal } : {}) });
        requestSignal?.throwIfAborted();
        if (!response.ok) {
            const rateLimit = readRegistryHttpRateLimitV1({ status: response.status, headers: response.headers, nowMs: nowMs() });
            if (rateLimit) {
                if (rateLimit.retryAt !== undefined) rateLimitedUntil.set(origin, rateLimit.retryAt);
                return { ok: false, status: rateLimit };
            }
            if (repoPath && (response.status === 401 || response.status === 403 || response.status === 404)
                && ((origin === 'https://api.github.com' && (pathname === `/repos${repoPath}` || pathname.startsWith(`/repos${repoPath}/`)))
                    || (origin === 'https://raw.githubusercontent.com' && pathname.startsWith(`${repoPath}/`)))) {
                return { ok: false, status: { state: 'github_account_required' } };
            }
            if (request.jsonPost) {
                const refusal = await readCommunityIndexUpdatePostRefusalV1(url, opts?.source, response);
                requestSignal?.throwIfAborted();
                if (refusal) return refusal;
            } else if (communityExact) {
                const refusal = await readCommunityIndexHttpRefusalV1(response);
                requestSignal?.throwIfAborted();
                if (refusal) return { ok: false, status: refusal };
            }
            const catalogFailure = readCommunityIndexCatalogFailureV1(response.status, url, opts?.source);
            if (catalogFailure) return { ok: false, status: catalogFailure };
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
            if (!jsonReadScope || communityExact) return read(url, opts, decodeJson, { communityExact });
            return pendingJsonReads.run(JSON.stringify([url, opts?.source, configuredGitHubUrl]),
                signal => read(url, opts, decodeJson, { signal, communityExact }), { scope: jsonReadScope, signal });
        },
        getText: (url, opts) => read(url, opts, response => response.text()),
        getBytes: (url, opts) => read(url, opts, async response => new Uint8Array(await response.arrayBuffer())),
        postJson: (url, body, opts) => read(url, opts, decodeJson, {
            jsonPost: true,
            init: { method: 'POST', redirect: 'error', cache: 'no-store', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } },
        }),
        postForm: (url, body, opts) => read(url, opts, response => response.text(), {
            init: { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } },
        }),
    };
}
