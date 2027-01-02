import type { LoopbackTunnelProbeResult } from '@/sync/runtime/nativeLoopbackTunnels/types';

import { createEndpointReadinessProbe, type EndpointReadinessProbeResult } from '@/sync/runtime/connectivity/createEndpointReadinessProbe';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import { reportHomeCarrierIdentityVerified, type ServerReachabilityLease } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { readServerFeaturesCertificateFailure, verifyHomeEndpointIdentity } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { isHomeIdentityMismatch } from '@/auth/flows/authenticationFailure';
import { captureHomeCredentialRecovery } from '@/sync/runtime/orchestration/homeAccountChange';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailure, readHomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import type { IrohHomeTunnelRequest, RefusedHomeSignInScope } from './types';

export type IrohHomeTunnelProbeFailureReason =
    | 'health-unavailable'
    | 'auth-failed'
    | 'identity-mismatch'
    | 'features-unavailable';

type IrohHomeProbeFailure = Extract<LoopbackTunnelProbeResult<IrohHomeTunnelProbeFailureReason>, { ok: false }>;

/** Settle a refusal at the verified origin, under the admitting Home's credential scope. */
export async function settleRefusedIrohHomeSignIn(
    url: string,
    request: Pick<IrohHomeTunnelRequest, 'canonicalServerUrl' | 'homeServerIdentityId'>,
    renewal: RefusedHomeSignInScope,
    bearer: string,
    recovery = captureHomeCredentialRecovery(renewal.serverId, bearer, true),
    certificateEndpoint?: PreparedHomeCertificateEndpoint,
): Promise<Readonly<{ token: string }> | IrohHomeProbeFailure> {
    try {
        const { renewRefusedHomeSignIn } = await import('@/auth/storage/refreshStoredCredentials');
        const result = await renewRefusedHomeSignIn({
            serverId: renewal.serverId,
            serverUrl: request.canonicalServerUrl,
            serverIdentityId: request.homeServerIdentityId.trim(),
            runtimeOrigin: url,
            certificateEndpoint,
            signal: renewal.signal,
            token: bearer,
        });
        throwIfAborted(renewal.signal);
        if (result.kind === 'refused') return { ok: false, reason: 'auth-failed' };
        if (result.kind === 'unavailable') {
            return { ok: false, reason: 'health-unavailable', transient: true,
                ...(result.error.probe.status === 'retry_later' ? { retryAfterMs: result.error.probe.retryAfterMs } : {}) };
        }
        if (result.kind === 'renewed' && recovery.onRecoveredCredentials(result.credentials, bearer)) {
            return { token: result.credentials.token };
        }
    } catch (error) {
        throwIfAborted(renewal.signal);
        if (readHomeClientCertificateFailure(error)) throw error;
        if (isHomeIdentityMismatch(error)) return { ok: false, reason: 'identity-mismatch' };
    }
    return { ok: false, reason: 'health-unavailable', transient: true };
}

/**
 * Shared Home endpoint verification for a native lease, a declared HTTPS address, or the
 * plain-HTTP address of a Home saved with its identity, in order:
 * 1. public `/v1/features` through the exact transport origin, whose
 *    `serverIdentityId` must equal the expected Home identity; a different Home,
 *    or an answer that is not a Happier Home, is refused before any credential
 *    leaves. The identity is public, so this does not authenticate the listener:
 *    it catches a different Home, not an impostor, and loopback carries the same
 *    local-machine trust as other loopback endpoints (docs/peer-mediation.md);
 * 2. real endpoint readiness against that same origin: `/v1/auth/ping` with the
 *    scoped token for an enrolled caller, or `/health` for pre-token enrollment
 *    (authenticated readiness subsumes health).
 *
 * Both existing probe owners are composed (never duplicated): the combined
 * mode-aware readiness probe and the explicit-endpoint feature probe with the
 * canonical URL kept as the cache/profile key and the selected origin as transport.
 */
export async function probeIrohHomeTunnelOrigin(
    url: string,
    request: Pick<IrohHomeTunnelRequest, 'homeServerIdentityId' | 'canonicalServerUrl' | 'remoteHostId' | 'verification'>,
    options?: Readonly<{
        onReadyLease?: (lease: ServerReachabilityLease) => void;
        certificateEndpoint?: PreparedHomeCertificateEndpoint;
        redirect?: 'error';
        reuseVerifiedHttps?: true;
        signal?: AbortSignal;
        probeReadinessOnce?: true;
        renewRefusedSignIn?: RefusedHomeSignInScope;
    }>,
): Promise<LoopbackTunnelProbeResult<IrohHomeTunnelProbeFailureReason>> {
    const homeServerIdentityId = request.homeServerIdentityId.trim();
    const token = request.verification.kind === 'authenticated'
        ? request.verification.token.trim()
        : null;
    if (!homeServerIdentityId || (request.verification.kind === 'authenticated' && !token)) {
        // Authenticated acquisition requires its scoped token; both modes
        // require the expected Home identity before any request is made.
        return { ok: false, reason: 'auth-failed' };
    }

    const renewal = options?.renewRefusedSignIn;
    const recovery = token
        ? captureHomeCredentialRecovery(renewal?.serverId ?? homeServerIdentityId, token, true)
        : undefined;
    const readCurrentCredentials = recovery?.readCurrentCredentials;
    const identity = await verifyHomeEndpointIdentity({
        canonicalServerUrl: request.canonicalServerUrl,
        runtimeOrigin: url,
        serverIdentityId: homeServerIdentityId,
        serverId: request.remoteHostId,
        force: true,
        // An address that drops packets never answers this first question, and opening the Home waits for it.
        timeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS,
        redirect: options?.redirect,
        // A caller asking for its own readiness lease still needs the readiness check.
        reuseVerifiedHttps: options?.reuseVerifiedHttps && !options.onReadyLease,
        certificateEndpoint: options?.certificateEndpoint,
        signal: options?.signal,
    });
    throwIfAborted(options?.signal);
    if (identity.kind === 'identity_mismatch') return { ok: false, reason: 'identity-mismatch' };
    if (identity.kind === 'unavailable') {
        const { observation } = identity;
        const certificateFailure = resolveHomeClientCertificateOrigin(url)
            ? readServerFeaturesCertificateFailure(observation)
            : observation.status === 'error' ? observation.certificateFailure : undefined;
        if (certificateFailure) throw new HomeClientCertificateTransportError(certificateFailure.code);
        // An unavailable origin and a listener that cannot prove it is Happier have different fallback policy.
        return {
            ok: false,
            reason: observation.status === 'error' && observation.reason !== 'identity_conflict'
                ? 'features-unavailable' : 'identity-mismatch',
            ...(observation.status === 'error' && (
                observation.reason === 'network' || observation.reason === 'home_unreachable' || observation.reason === 'timeout'
                || (observation.reason === 'response_status' && (observation.httpStatus === 429 || (observation.httpStatus ?? 0) >= 500))
            ) ? { transient: true } : {}),
        };
    }
    const probeReadiness = (bearer: string | null, followBearer?: () => string | null) => createEndpointReadinessProbe({
        endpoint: url,
        ...(options?.onReadyLease && request.canonicalServerUrl ? { reachabilityServerUrl: request.canonicalServerUrl } : {}),
        skipInitialPlainHttpIdentityCheck: true,
        token: bearer,
        ...(followBearer ? { readToken: followBearer } : {}),
        purpose: 'home_carrier_admission',
        ...(options?.probeReadinessOnce ? { probeOnce: true } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.onReadyLease ? { onReadyLease: options.onReadyLease } : {}),
        ...(options?.certificateEndpoint ? { certificateEndpoint: options.certificateEndpoint } : {}),
    })();
    let bearer = readCurrentCredentials?.()?.token ?? token;
    // Pin the first ping to the bearer whose refusal this admission can settle.
    const followBearer = readCurrentCredentials ? () => readCurrentCredentials()?.token ?? null : undefined;
    let readiness: EndpointReadinessProbeResult = identity.hasPublishedReadiness
        ? { status: 'ready' }
        : await probeReadiness(bearer, renewal ? undefined : followBearer);
    if (readiness.status === 'auth_failed' && bearer && renewal) {
        const result = await settleRefusedIrohHomeSignIn(url, request, renewal, bearer, recovery, options?.certificateEndpoint);
        if ('ok' in result) return result;
        bearer = result.token;
        readiness = await probeReadiness(bearer, followBearer);
    }
    if (readiness.status === 'server_unreachable') {
        const failure = readHomeClientCertificateFailureCode(readiness.failure?.code);
        if (failure) throw new HomeClientCertificateTransportError(failure.code);
    }
    if (readiness.status === 'auth_failed') {
        return { ok: false, reason: 'auth-failed' };
    }
    const verifiedBearer = renewal ? bearer : token;
    if (verifiedBearer && !options?.probeReadinessOnce && !readiness.blockedBy
        && (readiness.status !== 'server_unreachable' || readiness.failure?.retryable !== false)) {
        reportHomeCarrierIdentityVerified(request.canonicalServerUrl, verifiedBearer);
    }
    if (readiness.status !== 'ready') {
        const transient = readiness.blockedBy !== 'mixed_content'
            && (readiness.status === 'retry_later' || (readiness.status === 'server_unreachable'
                && (readiness.failure?.retryable === true || readiness.transient === true)));
        return {
            ok: false, reason: 'health-unavailable', ...(transient ? { transient: true } : {}),
            ...(options?.probeReadinessOnce && transient && readiness.status === 'retry_later' && readiness.blockedBy === undefined
                && readiness.retryAfterMs !== undefined ? { retryAfterMs: readiness.retryAfterMs } : {}),
        };
    }
    return { ok: true };
}
