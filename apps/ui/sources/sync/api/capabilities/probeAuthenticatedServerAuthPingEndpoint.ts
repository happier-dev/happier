import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeCertificateConnectionFailure, readHomeClientCertificateRefusal } from '@/sync/runtime/homeClientCertificates/types';
import { buildRetryLaterProbeResultFromResponse, type ReadinessProbeResult } from '@happier-dev/connection-supervisor';

import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { createHomeTransportFetch } from '@/sync/http/createHomeTransportFetch';
import { createNotAuthenticatedError, isTerminalAuthError } from '@/sync/runtime/connectivity/authErrors';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { readHomeSignInRejection } from '@/auth/flows/authenticationFailure';

const authPingProbes = createScopedResolutionSingleFlight<Readonly<{
    result: AuthenticatedServerAuthPingProbeResult;
    bearer: string;
}>>();

export type AppliedAuthPingBearer = Readonly<{
    readToken: () => string | null;
    onProbedBearer: (token: string) => void;
}>;

export type AuthenticatedServerAuthPingProbeResult =
    | Extract<ReadinessProbeResult, { status: 'ready' }>
    | Readonly<{ status: 'auth_failed'; statusCode: 401 | 403; errorMessage: string }>
    | Extract<ReadinessProbeResult, { status: 'retry_later' }>
    | (Extract<ReadinessProbeResult, { status: 'server_unreachable' }> & Readonly<{ transient?: true }>);

export function normalizeBaseUrl(raw: string): string | null {
    const value = String(raw ?? '').trim();
    if (!value) return null;
    try {
        const url = new URL(value);
        url.hash = '';
        url.search = '';
        return url.toString().replace(/\/+$/, '');
    } catch {
        return value.replace(/\/+$/, '');
    }
}

function joinBaseAndPath(baseUrl: string, path: string): string {
    const base = String(baseUrl ?? '').replace(/\/+$/, '');
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${base}${normalizedPath}`;
}

/**
 * `GET /v1/auth/ping` is a JSON-only route (`registerAuthPingRoute`: 200 → `{ ok: true }`). An HTML document is
 * therefore positive evidence that something other than this server answered — a captive portal, a transparent
 * proxy, or a sign-in interstitial. We deliberately do not *require* `application/json`, because reverse proxies
 * and other intermediaries can strip or rewrite the content type on an otherwise genuine response; absence of
 * evidence must not manufacture an outage.
 */
function isInterceptedHtmlResponse(response: Response): boolean {
    const contentType = response.headers?.get?.('Content-Type');
    if (typeof contentType !== 'string') return false;
    const normalized = contentType.toLowerCase();
    return normalized.includes('text/html') || normalized.includes('application/xhtml+xml');
}

export async function probeAuthenticatedServerAuthPingEndpoint(params: Readonly<{
    endpoint: string;
    token: string;
    signal?: AbortSignal;
    /**
     * A Home carrier that owns its own bytes. An ingress-less Home has no URL a
     * platform fetch could reach, so readiness must be proven over the same
     * carrier the requests and the socket will use.
     */
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    appliedBearer?: AppliedAuthPingBearer;
}>): Promise<AuthenticatedServerAuthPingProbeResult> {
    const endpoint = normalizeBaseUrl(params.endpoint) ?? String(params.endpoint ?? '').replace(/\/+$/, '');
    const key = JSON.stringify(['auth-ping-v1', endpoint, params.token, params.homeCarrier?.endpointId ?? null, params.certificateEndpoint?.endpoint.leaseId ?? null]);
    const transportScope = params.homeCarrier ?? 'default';
    const appliedBearer = params.appliedBearer;

    try {
        const { result, bearer } = await authPingProbes.run(key, async sharedSignal => {
            let bearer = params.token;
            const fetchAtIssue = createHomeTransportFetch(params.homeCarrier, undefined, appliedBearer && (headers => {
                const current = appliedBearer.readToken();
                if (!current) throw createNotAuthenticatedError(401);
                bearer = current;
                headers.set('Authorization', `Bearer ${bearer}`);
            }), { certificateEndpoint: params.certificateEndpoint });
            const result = await probeAuthPing(endpoint, bearer, sharedSignal, fetchAtIssue, Boolean(appliedBearer));
            return { result, bearer };
        }, {
            // A fixed probe must never borrow a probe that can change credentials before issue.
            scope: appliedBearer ? [transportScope, appliedBearer.readToken] : transportScope,
            signal: params.signal,
        });
        appliedBearer?.onProbedBearer(bearer);
        return result;
    } catch (error) {
        return {
            status: 'server_unreachable',
            errorMessage: error instanceof Error ? error.message : String(error),
        };
    }
}

async function probeAuthPing(
    endpoint: string,
    token: string,
    signal: AbortSignal,
    fetchAtIssue: typeof fetch,
    followsAppliedBearer: boolean,
): Promise<AuthenticatedServerAuthPingProbeResult> {
    let authResponse: Response | undefined;
    try {
        authResponse = await fetchWithCredentialRedirectRefusal(joinBaseAndPath(endpoint, '/v1/auth/ping'), {
            method: 'GET',
            signal,
            headers: new Headers({ Accept: 'application/json', Authorization: `Bearer ${token}` }),
        }, fetchAtIssue);

        if (authResponse.status === 403
            || authResponse.status === 401 && readHomeSignInRejection(await authResponse.json().catch(() => null))) {
            return {
                status: 'auth_failed',
                statusCode: authResponse.status,
                errorMessage: `Authenticated probe returned ${authResponse.status}`,
            };
        }

        if (authResponse.status === 429 || authResponse.status >= 500) {
            return buildRetryLaterProbeResultFromResponse(authResponse, `Authenticated probe returned ${authResponse.status}`);
        }

        // Readiness needs positive evidence that this server answered this route. Anything else — a 404 from a
        // host that does not serve it, a redirect, an interception page — is not reachability, and treating it as
        // ready sends the socket into a connect/fail/re-probe loop against a server that will never accept it.
        // This matches the sibling readiness probe (`createEndpointReadinessProbe`), which already required 200.
        if (authResponse.status === 400 && new URL(endpoint).protocol === 'https:') {
            return { status: 'server_unreachable', failure: { ...await readHomeClientCertificateRefusal(authResponse), retryable: false, status: 400 } };
        }
        if (authResponse.status !== 200) {
            return {
                status: 'server_unreachable',
                errorMessage: `Authenticated probe returned ${authResponse.status}`,
            };
        }

        if (isInterceptedHtmlResponse(authResponse)) {
            return {
                status: 'server_unreachable',
                errorMessage: 'Authenticated probe was answered with an HTML document',
            };
        }

        return { status: 'ready' };
    } catch (error) {
        if (followsAppliedBearer && isTerminalAuthError(error)) {
            return { status: 'auth_failed', statusCode: 401, errorMessage: 'Account sign-in withdrawn' };
        }
        const failure = readHomeCertificateConnectionFailure(error);
        if (failure) return { status: 'server_unreachable', failure };
        if (error instanceof CredentialRequestRedirectError) return {
            status: 'server_unreachable', errorMessage: error.message,
            failure: { code: error.code, retryable: false, status: error.status },
        };
        return {
            status: 'server_unreachable',
            transient: true,
            errorMessage: error instanceof Error ? error.message : String(error),
        };
    } finally {
        if (authResponse && !authResponse.bodyUsed) {
            void authResponse.body?.cancel().catch(() => undefined);
        }
    }
}
