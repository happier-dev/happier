import type { RegistryHttpV1, RegistryHttpResultV1, RegistryHttpReadOptionsV1 } from '@happier-dev/protocol/registries';
import type { RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { isCommunityIndexExactReadUrlV1, isGitHubRegistryRepositoryRequestV1, readCommunityIndexCatalogFailureV1, readCommunityIndexHttpRefusalV1, readCommunityIndexUpdatePostRefusalV1, readGitHubRepositoryV1, readRegistryGitHubRepositoryV1, readRegistryHttpRateLimitV1, registryTokenHeaderV1 } from '@happier-dev/protocol/registries';
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/release-runtime/httpRedirects';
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
    const read = async <T>(url: string, opts: RegistryHttpReadOptionsV1 | undefined,
        decode: (response: Response) => Promise<T>, request: Readonly<{
            signal?: AbortSignal; init?: RequestInit; communityExact?: boolean; jsonPost?: boolean;
        }> = {}): Promise<RegistryHttpResultV1<T>> => {
        const requestSignal = request.signal ?? signal;
        requestSignal?.throwIfAborted();
        const target = new URL(url);
        const { origin } = target;
        const source = opts?.source;
        const sourceRepo = source ? readRegistryGitHubRepositoryV1(source) : null;
        const tokenRepo = source?.token ? sourceRepo : null;
        const githubRepo = opts?.marketplaceChild ? sourceRepo : tokenRepo ?? repo;
        const githubTarget = githubRepo !== null && isGitHubRegistryRepositoryRequestV1(target, githubRepo);
        let tokenHeader: ReturnType<typeof registryTokenHeaderV1> | null = null;
        if (source?.token && (!tokenRepo || githubTarget)) {
            const token = await tokenFor(source, requestSignal);
            requestSignal?.throwIfAborted();
            if (!token) return { ok: false, status: { state: 'auth_failed' } };
            const credentialTarget = tokenRepo ? githubTarget : source.format === 'claude-marketplace'
                ? target.href === new URL(source.url).href : new URL(source.url).origin === origin;
            if (credentialTarget) {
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
        const init: RequestInit = { ...request.init,
            ...(tokenHeader ? { redirect: 'error', headers: { ...request.init?.headers as Record<string, string> | undefined, [tokenHeader.name]: tokenHeader.value } } : {}),
            credentials: 'omit', ...(communityExact ? { cache: 'no-cache' } : {}), ...(requestSignal ? { signal: requestSignal } : {}) };
        const authenticatedGitHub = !!(tokenRepo && tokenHeader);
        let response: Response;
        if (authenticatedGitHub) {
            try {
                const headers = new Headers(init.headers);
                // Expo Fetch forwards HTTP headers without the browser's RequestInit.cache handling.
                headers.set('cache-control', 'no-store');
                response = await fetchWithCredentialRedirectRefusal(url, { ...init, headers, cache: 'no-store' }, fetch);
            } catch {
                requestSignal?.throwIfAborted();
                // Credentialed transport errors may retain request details. Return only the registry status.
                return { ok: false, status: { state: 'unreachable' } };
            }
        } else {
            response = await fetch(url, init);
        }
        requestSignal?.throwIfAborted();
        if (!response.ok) {
            const rateLimit = readRegistryHttpRateLimitV1({ status: response.status, headers: response.headers, nowMs: nowMs() });
            if (rateLimit) {
                if (rateLimit.retryAt !== undefined) rateLimitedUntil.set(origin, rateLimit.retryAt);
                return { ok: false, status: rateLimit };
            }
            if (githubTarget && (response.status === 401 || response.status === 403 || response.status === 404)) {
                if (!source?.token && (!opts?.marketplaceChild || origin === 'https://api.github.com')) {
                    return { ok: false, status: { state: 'github_account_required' } };
                }
                // The repository API also masks denied access as 404. Raw content can genuinely be missing.
                if (tokenHeader && origin === 'https://api.github.com') return { ok: false, status: { state: 'auth_failed' } };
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
            if (authenticatedGitHub) return { ok: false, status: { state: 'unreachable' } };
            throw error;
        }
    };
    return {
        getJson: (url, opts) => {
            const communityExact = isCommunityIndexExactReadUrlV1(url, opts?.source);
            if (!jsonReadScope || communityExact) return read(url, opts, decodeJson, { communityExact });
            return pendingJsonReads.run(JSON.stringify([url, opts, configuredGitHubUrl]),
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
