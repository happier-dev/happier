import type { DeploymentDomainContentV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { HealthCheckResultV1, HealthCheckSubjectV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { HttpService, HttpResponse } from '../plugins/http/contracts.js';
import { isPluginError } from '../plugins/errors.js';
import { isNativeTlsErrorCode } from './tlsError.js';
import { finiteHealthCheckResult, type HealthCheckObservationBasisV1 } from './finiteHealthCheckResult.js';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { readHealthCheckHttpTargetV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { deploymentDomainHealthStatusMatchesV1 } from '@happier-dev/protocol/deployments/deploymentDomainHealthCheckV1';

/** P50 resolves these facts from the current saved source and chosen observer.
 * This host-internal value is never an Action operand or network authority. */
const UTF8_DECODER = new TextDecoder();
export const CADDY_FALLBACK_HEADER = 'X-Happier-Fallback';
export const CADDY_PRIVATE_HEALTH_HEADER = 'X-Happier-Private-Health';

export type PrivateOriginHttpRead = (input: Readonly<{
    url: string;
    hostAddress: string;
    hostPort: number;
    headers: Readonly<Record<string, string>>;
    signal: AbortSignal;
}>) => Promise<Readonly<{ status: number; headers: Readonly<Record<string, string | undefined>> }>>;

export type AdmittedHttpHealthCheckV1 = Readonly<{
    sourceInstanceId: string;
    checkId: string;
    subject: HealthCheckSubjectV1;
    observer: Readonly<{ machineId: string; installationId: string }>;
    vantage: 'sameMachine' | 'outside';
    target:
        | Readonly<{ kind: 'domain'; environmentId: string; targetLinkId: string; domainId: string;
            domainRevision: number; targetLinkRevision: number; hostname: string;
            privateOrigin?: Readonly<{ hostAddress: string; hostPort: number }>;
            healthCheck?: DeploymentDomainContentV1['healthCheck'] }>
        | Readonly<{ kind: 'machineService'; machineId: string; serviceId: string;
            endpoint: string; expectStatus: number }>
        | Readonly<{ kind: 'environment'; environmentId: string;
            endpoint: string; expectStatus: number }>;
    keyword?: string;
}>;

export type HealthCheckFiniteLeafContextV1 = Readonly<{
    signal: AbortSignal;
    now(): number;
    readPrivateOrigin?: PrivateOriginHttpRead;
    reportIncomplete?(kind: 'http' | 'certificate', error: unknown): void;
    /** The existing HTTP owner bound by P50 to this exact saved endpoint,
     * observer and network policy, including destination/redirect admission. */
    http: Pick<HttpService, 'request' | 'requestStream'>;
}>;

type HttpProbe = HealthCheckObservationBasisV1 & Readonly<{
    target: AdmittedHttpHealthCheckV1['target'] | Readonly<{
        endpoint: string;
        expectStatus: number;
        kind?: undefined;
    }>;
    keyword?: string;
    minimumValidForMs?: number;
}>;

function nativeFailure(error: unknown, url: string) {
    if (!(error instanceof Error)) return;
    const native = error.cause instanceof Error ? error.cause : error;
    // Fetch rejects restricted ports before opening a socket.
    if (error instanceof TypeError && native !== error && native.message === 'bad port') return 'http_port_blocked';
    if (!('code' in native) || typeof native.code !== 'string') return;
    return readHealthEndpointFailureV1(native.code, new URL(url).protocol === 'https:');
}

/** What a transport's own error code says about the checked endpoint. */
export function readHealthEndpointFailureV1(code: string, encrypted: boolean) {
    if (isNativeTlsErrorCode(code, encrypted)) return 'tls';
    switch (code) {
        case 'ENOTFOUND': return 'dns';
        case 'ECONNREFUSED':
        case 'EHOSTUNREACH':
        case 'ENETUNREACH': return 'connection';
        case 'ECONNRESET':
        case 'EPIPE':
        case 'UND_ERR_SOCKET': return 'connection_reset';
        case 'ETIMEDOUT':
        case 'UND_ERR_CONNECT_TIMEOUT':
        case 'UND_ERR_HEADERS_TIMEOUT':
        case 'UND_ERR_BODY_TIMEOUT': return 'timeout';
    }
    return undefined;
}

const nativeFailureFacts = {
    tls: { requiredFact: 'validEndpointTlsConnection',
        remedy: 'Fix the endpoint’s TLS certificate, chain or hostname so the check can connect.' },
    dns: { requiredFact: 'resolvableHealthEndpoint',
        remedy: 'Fix the endpoint’s DNS records so the check can resolve it.' },
    connection: { requiredFact: 'reachableHealthEndpoint',
        remedy: 'Start the service or correct its port so the check can connect.' },
    connection_reset: { requiredFact: 'completedHealthEndpointResponse',
        remedy: 'Check why the service or its proxy closed the request before responding.' },
    timeout: { requiredFact: 'timelyHealthEndpointResponse',
        remedy: 'Check why the service or its proxy did not answer in time.' },
    http_port_blocked: { requiredFact: 'allowedHealthEndpointPort',
        disclosure: 'The HTTP client blocks this port before making a connection',
        remedy: 'Choose a port that allows HTTP requests from the Machine running the check.' },
} as const;

/** The reason and remedy every check gives for an endpoint it could not reach. */
export function healthEndpointFailureFactsV1<Failure extends keyof typeof nativeFailureFacts>(failure: Failure) {
    return { reason: failure, ...nativeFailureFacts[failure] };
}

function result(check: HttpProbe, kind: 'http' | 'certificate',
    context: HealthCheckFiniteLeafContextV1, startedAt: number | undefined, status: HealthCheckResultV1['status'],
    facts: Parameters<typeof finiteHealthCheckResult>[5]): HealthCheckResultV1 {
    const observedAt = context.now();
    return finiteHealthCheckResult(check, kind, observedAt, startedAt, status, facts);
}

async function observe(check: HttpProbe, context: HealthCheckFiniteLeafContextV1,
    kind: 'http' | 'certificate'): Promise<HealthCheckResultV1> {
    context.signal.throwIfAborted();
    const startedAt = context.now();
    const target = readHealthCheckHttpTargetV1(check.target);
    if (!target) return result(check, kind, context, undefined, 'unknown', {
        reason: 'not_checked', disclosure: 'No HTTP health probe is configured',
        requiredFact: 'healthProbeEndpoint', remedy: 'Configure the check endpoint before running the health probe.',
    });
    const origin = kind === 'http' && check.target.kind === 'domain' ? check.target.privateOrigin : undefined;
    const requestUrl = new URL(target.url);
    if (origin) requestUrl.protocol = 'http:';
    const url = requestUrl.href;
    const { expectStatus } = target;
    let response: Omit<HttpResponse, 'headers'> & { headers: Readonly<Record<string, string | undefined>> };
    let errorPrefix = '';
    try {
        const request = { url, method: 'GET' as const, redirect: 'manual' as const,
            headers: { 'User-Agent': 'Happier-Health-Check' } };
        if (origin) {
            if (!context.readPrivateOrigin) return result(check, kind, context, undefined, 'unknown', {
                reason: 'private_health_binding_unavailable',
            });
            const privateResponse = await context.readPrivateOrigin({ url, ...origin,
                headers: { ...request.headers, [CADDY_FALLBACK_HEADER]: '1' }, signal: context.signal });
            response = { ...privateResponse, finalUrl: url, body: new Uint8Array() };
        } else if (kind === 'http' && check.keyword === undefined) {
            const stream = await context.http.requestStream(request, { signal: context.signal });
            try {
                // Healthy status-only probes still read no body. For Cloudflare's
                // plaintext refusal, inspect only the code plus its delimiter.
                if (stream.status === 403 && stream.headers.server?.toLowerCase() === 'cloudflare') {
                    const prefixLength = 'error code: 1010'.length + 1;
                    for await (const chunk of stream.chunks) {
                        errorPrefix += UTF8_DECODER.decode(chunk.subarray(0, prefixLength - errorPrefix.length));
                        if (errorPrefix.length >= prefixLength || !'error code: 1010'.startsWith(errorPrefix)) break;
                    }
                }
                response = { status: stream.status, finalUrl: stream.finalUrl,
                    headers: stream.headers, body: new Uint8Array() };
            } finally { await stream.dispose(); }
        } else {
            response = await context.http.request({ ...request,
                responseBody: kind === 'http' ? 'buffer' : 'discard',
                ...(kind === 'certificate' ? { observeTlsPeer: true as const } : {}),
            }, { signal: context.signal });
            if (kind === 'http') errorPrefix = UTF8_DECODER.decode(response.body.subarray(0, 'error code: 1010'.length + 1));
        }
    } catch (error) {
        context.signal.throwIfAborted();
        // Authority/policy failures retain the transport's typed reason. A body
        // exceeding its existing budget is incomplete keyword evidence.
        if (isPluginError(error) && error.code !== 'plugin_fetch_response_too_large') {
            if (!origin) throw error;
            return result(check, kind, context, undefined, 'unknown', {
                reason: readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'private_health_transport_unavailable',
            });
        }
        if (error instanceof Error && error.name === 'AbortError') throw error;
        const failure = nativeFailure(error, url);
        if (failure === 'http_port_blocked' || (failure && (failure === 'tls' || kind === 'http'))) {
            return result(check, kind, context, undefined, failure === 'http_port_blocked' ? 'unknown' : 'down',
                healthEndpointFailureFactsV1(failure));
        }
        context.reportIncomplete?.(kind, error);
        return result(check, kind, context, undefined, 'unknown', { reason: 'transport_incomplete' });
    }
    context.signal.throwIfAborted();
    if (kind === 'http') {
        if (origin && (response.status === 401 || response.status === 403)
            && response.headers[CADDY_PRIVATE_HEALTH_HEADER.toLowerCase()] !== '1') {
            return result(check, kind, context, startedAt, 'unknown', {
                httpStatus: response.status, reason: 'private_health_response_denied',
            });
        }
        // Cloudflare's 521–526 family reports failure between its edge and the
        // origin (including origin TLS), rather than an application response.
        if (response.status >= 521 && response.status <= 526) {
            return result(check, kind, context, startedAt, 'down', { httpStatus: response.status, expectStatus,
                reason: 'cloudflare_origin_unavailable', providerCode: response.status, requiredFact: 'originServingResponse',
                disclosure: 'Cloudflare could not obtain the origin application response',
                remedy: 'Check origin availability, DNS, firewall rules and origin TLS configuration so Cloudflare can reach it and receive an HTTP response.' });
        }
        if (response.status === 403 && response.headers.server?.toLowerCase() === 'cloudflare'
            && /^error code: 1010(?:\s|$)/.test(errorPrefix)) {
            return result(check, kind, context, startedAt, 'down', { httpStatus: response.status, expectStatus,
                reason: 'cloudflare_browser_integrity', providerCode: 1010,
                disclosure: 'Cloudflare blocked the HTTP client signature; the application response was not observed',
                remedy: 'Review Cloudflare error 1010 guidance for this health client. Pages and workers.dev Browser Integrity Check cannot be disabled; other zones can adjust the blocking rule.' });
        }
        const statusMatched = deploymentDomainHealthStatusMatchesV1(response.status, expectStatus);
        const keyword = origin ? undefined : check.keyword;
        const keywordMatched = keyword === undefined || UTF8_DECODER.decode(response.body).includes(keyword);
        return result(check, kind, context, startedAt, statusMatched && keywordMatched ? 'up' : 'down',
            { httpStatus: response.status, ...(expectStatus === undefined ? {} : { expectStatus }),
                ...(!statusMatched ? { reason: 'http_status_mismatch' } : {}),
                ...(keyword === undefined ? {} : { keywordMatched }) });
    }
    const peer = response.tlsPeer;
    if (!peer || peer.url !== url || response.finalUrl !== url) {
        return result(check, kind, context, startedAt, 'unknown', { reason: 'certificate_unobserved' });
    }
    const now = context.now();
    return result(check, kind, context, startedAt, peer.notBefore <= now && now + (check.minimumValidForMs ?? 0) < peer.notAfter ? 'up' : 'down',
        { fingerprint256: peer.fingerprint256, notBefore: peer.notBefore, notAfter: peer.notAfter });
}

/** One finite observation; P50 alone owns scheduling, transitions and C1. */
export function readHttpHealthCheckV1(check: HttpProbe,
    context: HealthCheckFiniteLeafContextV1): Promise<HealthCheckResultV1> {
    return observe(check, context, 'http');
}

/** Native peer from this exact request, independently of HTTP status/body. */
export function readCertificateHealthCheckV1(check: HttpProbe,
    context: HealthCheckFiniteLeafContextV1): Promise<HealthCheckResultV1> {
    return observe(check, context, 'certificate');
}
