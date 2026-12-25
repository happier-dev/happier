import {
    prepareHomeClientCertificateEndpoint,
    supportsHomeClientCertificateTransport,
    type PreparedHomeCertificateEndpoint,
} from '@/sync/runtime/homeClientCertificates/runtime';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { HOME_ORIGIN_PRIVATE_HEADERS, writeHomeRequestOrigin } from '@/sync/http/requestOrigin';
import { mergeAbortSignals, throwIfAborted } from '@/utils/runtime/abortSignals';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { createHomeTransportFetch } from '@/sync/http/createHomeTransportFetch';
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { normalizeRequestBodyHeaders } from '@/sync/http/requestBodyHeaders';
import { isIdempotentServerRead, withServerReadLifetime, type ServerFetchOptions } from '@/sync/http/client';
import {
    AccountStoredContentCompatibilityUnavailableError,
    readAccountStoredContentCompatibilityRequestDeclaration,
    resolveAccountStoredContentCompatibilityHeaders,
    stripAccountStoredContentCompatibilityHeader,
} from '@/sync/http/accountStoredContentCompatibility';

import {
    acquireServerReachabilitySupervisor,
    assertSameHomeAnswers,
    holdSignInWhileHomeReconnects,
    peekServerReachabilityScope,
    reportServerReachabilityProbeResult,
    reportServerUnreachable,
    waitForServerReachable,
} from './serverReachabilitySupervisorPool';
import { classifyEndpointResponse } from './classifyEndpointResponse';
import { resolveSavedHomeRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';

function tryParseUrl(raw: string, base?: string): URL | null {
    try {
        return base ? new URL(raw, base) : new URL(raw);
    } catch {
        return null;
    }
}

/** The same request, addressed to `origin` in place of the Home's URL it was built against. */
function rebaseOntoOrigin(url: string, serverUrl: string, origin: string): string {
    const base = serverUrl.replace(/\/+$/, '');
    return url.startsWith(base) ? `${origin.replace(/\/+$/, '')}${url.slice(base.length)}` : url;
}

function redactUrlForError(raw: string): string {
    const value = String(raw ?? '').trim();
    if (!value) return '<empty-url>';

    try {
        const parsed = new URL(value);
        parsed.username = '';
        parsed.password = '';
        parsed.search = '';
        parsed.hash = '';
        return parsed.toString().replace(/\/+$/, '');
    } catch {
        return value
            .replace(/\/\/[^\/?#]*@/, '//')
            .replace(/[#?].*$/, '');
    }
}

type ReachableFetchParams = Readonly<{
    serverUrl: string;
    homeIdentityId?: string;
    token: string | null;
    url: string;
    init: RequestInit;
    timeoutMs?: number;
    stopOnOffline?: boolean;
    recoveryRead?: ServerFetchOptions['recoveryRead'];
    signal?: AbortSignal;
    /** Verified request origin; reachability and auth audience remain keyed by serverUrl. */
    runtimeOrigin?: string;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    /** Called after reachability/origin guards pass and immediately before dispatch. */
    onIssued?: () => void;
    requestOrigin?: ServerFetchOptions['requestOrigin'];
    requestTraceId?: string;
}>;

export function runtimeFetchWithServerReachability(params: ReachableFetchParams): Promise<Response>;
export function runtimeFetchWithServerReachability<T>(params: ReachableFetchParams, consumeResponse: (response: Response) => Promise<T>): Promise<T>;
export async function runtimeFetchWithServerReachability<T>(params: ReachableFetchParams, consumeResponse?: (response: Response) => Promise<T>): Promise<Response | T> {
    const method = String(params.init.method ?? 'GET').toUpperCase();
    const readPolicy = params.recoveryRead
        ?? (isIdempotentServerRead(method, tryParseUrl(params.url)?.pathname ?? params.url) ? 'unbounded' : false);
    if (readPolicy) {
        const cancellation = mergeAbortSignals([params.signal, params.init.signal ?? undefined]);
        try {
            return await withServerReadLifetime<T>({ ...params.init, signal: cancellation.signal },
                (init, consume) => performReachableFetch({ ...params, signal: undefined, init }, consume),
                consumeResponse);
        } finally { cancellation.dispose(); }
    }
    return await performReachableFetch(params, consumeResponse);
}

async function performReachableFetch<T>(params: ReachableFetchParams, consumeResponse?: (response: Response) => Promise<T>): Promise<Response | T> {
    const targetUrl = tryParseUrl(params.url, params.serverUrl);
    const requestedCompatibilityDeclaration =
        readAccountStoredContentCompatibilityRequestDeclaration(params.init);
    const compatibility = targetUrl?.pathname === '/v1/features'
        ? null
        : resolveAccountStoredContentCompatibilityHeaders(
            params.init.headers,
            {
                serverUrl: params.serverUrl,
                ...(requestedCompatibilityDeclaration
                    ? { declaration: requestedCompatibilityDeclaration }
                    : {}),
            },
        );
    if (
        requestedCompatibilityDeclaration
        && compatibility?.status === 'unavailable'
    ) {
        throw new AccountStoredContentCompatibilityUnavailableError(
            compatibility.reason,
        );
    }
    const headers = compatibility?.status === 'available'
        ? compatibility.headers
        : stripAccountStoredContentCompatibilityHeader(params.init.headers);
    // A caller that knows only the Home's URL reaches it where this device reaches it (a kept address), not at
    // the canonical URL. The reachability owner still selects the transport; this only places the request.
    const savedRuntimeOrigin = params.runtimeOrigin ? null : resolveSavedHomeRuntimeOrigin(params.serverUrl);
    const requestUrl = savedRuntimeOrigin ? rebaseOntoOrigin(params.url, params.serverUrl, savedRuntimeOrigin) : params.url;
    const requestTransportOrigin = params.runtimeOrigin ?? savedRuntimeOrigin ?? params.serverUrl;
    const transportOrigin = tryParseUrl(requestTransportOrigin);
    writeHomeRequestOrigin(headers, tryParseUrl(requestUrl, requestTransportOrigin),
        transportOrigin, params.requestOrigin, params.requestTraceId);
    normalizeRequestBodyHeaders(headers, params.init.body);
    const explicitAuthHeader = headers.get('Authorization') ?? '';
    const bearerTokenFromHeader = (() => {
        const header = explicitAuthHeader.trim();
        if (!header) return null;
        const match = /^bearer\s+(.+)$/i.exec(header);
        if (!match) return null;
        const token = match[1]?.trim() ?? '';
        return token || null;
    })();

    const effectiveToken = params.token ?? bearerTokenFromHeader;
    const hasAuth = Boolean(effectiveToken) || explicitAuthHeader.trim().length > 0;
    if (hasAuth) {
        const server = tryParseUrl(params.serverUrl);
        const target = tryParseUrl(requestUrl, requestTransportOrigin);
        const allowedTransport = tryParseUrl(requestTransportOrigin);
        if (!server || !target || !allowedTransport) {
            const logSafeRequestUrl = redactUrlForError(params.url);
            const logSafeServerUrl = redactUrlForError(params.serverUrl);
            throw new Error(
                `Refused authenticated request because request/server URL is not a valid absolute URL ` +
                `(requestUrl=${logSafeRequestUrl}, serverUrl=${logSafeServerUrl})`,
            );
        }
        if ((server.protocol !== 'http:' && server.protocol !== 'https:') || (target.protocol !== 'http:' && target.protocol !== 'https:')) {
            const logSafeRequestUrl = redactUrlForError(params.url);
            const logSafeServerUrl = redactUrlForError(params.serverUrl);
            throw new Error(
                `Refused authenticated request because request/server URL is not http(s) ` +
                `(requestUrl=${logSafeRequestUrl}, serverUrl=${logSafeServerUrl})`,
            );
        }
        if (allowedTransport.origin !== target.origin) {
            throw new Error(`Refused authenticated request to ${target.origin}; expected ${allowedTransport.origin}`);
        }
    }

    const cancellation = mergeAbortSignals([params.signal, params.init.signal ?? undefined]);
    const signal = cancellation.signal;
    const acquisitionLifetime = new AbortController();
    let ownedCertificate: PreparedHomeCertificateEndpoint | null = null;
    let reachabilityPromise: ReturnType<typeof acquireServerReachabilitySupervisor> | undefined;
    let reachability: Awaited<ReturnType<typeof acquireServerReachabilitySupervisor>> | undefined;

    try {
        // URL-only Home callers share this exact HTTPS admission with explicit Home readers.
        // Requests aimed elsewhere never borrow the selected Home's native identity.
        if (!params.certificateEndpoint && transportOrigin?.protocol === 'https:'
            && tryParseUrl(requestUrl, requestTransportOrigin)?.origin === transportOrigin.origin
            && (supportsHomeClientCertificateTransport || readOrganizationPolicy().status !== 'absent')) {
            ownedCertificate = await prepareHomeClientCertificateEndpoint(requestTransportOrigin, null, signal);
        }
        const certificateEndpoint = params.certificateEndpoint ?? ownedCertificate ?? undefined;
        reachabilityPromise = acquireServerReachabilitySupervisor({
            serverUrl: params.serverUrl,
            token: effectiveToken,
            signal: acquisitionLifetime.signal,
            certificateEndpoint,
            ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
        });
        await waitForServerReachable({
            serverUrl: params.serverUrl,
            token: effectiveToken,
            ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
            ...(params.homeIdentityId ? { homeIdentityId: params.homeIdentityId } : {}),
            signal,
            timeoutMs: params.timeoutMs,
            stopOnOffline: params.stopOnOffline,
            acceptAuthFailed: true,
            certificateEndpoint,
        });
        reachability = await reachabilityPromise;
        // The wait ends once this Home is online, at whichever address it is by then. An unchanged address costs nothing.
        if (hasAuth) await holdSignInWhileHomeReconnects({ serverUrl: params.serverUrl, runtimeOrigin: requestTransportOrigin, ...(signal ? { signal } : {}) });
        const probeReportScope = peekServerReachabilityScope(params.serverUrl, effectiveToken, certificateEndpoint);
        let issued = false;
        const markIssued = () => {
            if (issued) return;
            params.onIssued?.();
            issued = true;
        };
        let response: Response;
        try {
            response = await fetchWithCredentialRedirectRefusal(requestUrl, { ...params.init, headers, signal },
                createHomeTransportFetch(null, markIssued, undefined, { certificateEndpoint }), HOME_ORIGIN_PRIVATE_HEADERS);
        } catch (error) {
            if (issued && !signal?.aborted) reportServerUnreachable(params.serverUrl, error, effectiveToken, certificateEndpoint);
            throw error;
        }
        if (hasAuth && response.status === 401) {
            await assertSameHomeAnswers({ serverUrl: params.serverUrl, runtimeOrigin: requestTransportOrigin, ...(signal ? { signal } : {}) });
        }
        const probe = classifyEndpointResponse(response, hasAuth && response.status === 401
            ? { body: await response.clone().json().catch(() => null) }
            : undefined);
        throwIfAborted(signal);
        if (probe) reportServerReachabilityProbeResult(params.serverUrl, probe, probeReportScope ?? undefined, effectiveToken, certificateEndpoint);
        if (!consumeResponse && !ownedCertificate) return response;
        const result = consumeResponse ? await consumeResponse(response) : await bufferResponse(response);
        throwIfAborted(signal);
        return result;
    } finally {
        cancellation.dispose();
        acquisitionLifetime.abort();
        try {
            if (reachability) {
                await reachability.release();
            } else {
                // Cancellation ends this caller immediately; shared startup may
                // still be serving others. Release this lease when it arrives.
                void reachabilityPromise?.then(lease => lease.release()).catch(() => {});
            }
        } finally {
            if (ownedCertificate) await ownedCertificate.endpoint.release();
        }
    }
}
