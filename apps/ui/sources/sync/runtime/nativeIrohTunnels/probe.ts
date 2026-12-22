import type { LoopbackTunnelProbeResult } from '@/sync/runtime/nativeLoopbackTunnels/types';

import { createEndpointReadinessProbe } from '@/sync/runtime/connectivity/createEndpointReadinessProbe';
import type { ServerReachabilityLease } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { probeServerFeaturesAtUrl, readServerFeaturesCertificateFailure } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import type { IrohHomeTunnelRequest } from './types';

export type IrohHomeTunnelProbeFailureReason =
    | 'health-unavailable'
    | 'auth-failed'
    | 'identity-mismatch'
    | 'features-unavailable';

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
        signal?: AbortSignal;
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

    const features = await probeServerFeaturesAtUrl(request.canonicalServerUrl, {
        runtimeOrigin: url,
        serverId: request.remoteHostId,
        force: true,
        ...(options?.redirect ? { redirect: options.redirect } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.certificateEndpoint ? { certificateEndpoint: options.certificateEndpoint } : {}),
    });
    throwIfAborted(options?.signal);
    const certificateFailure = resolveHomeClientCertificateOrigin(url)
        ? readServerFeaturesCertificateFailure(features)
        : features.status === 'error' ? features.certificateFailure : undefined;
    if (certificateFailure) throw new HomeClientCertificateTransportError(certificateFailure.code);
    // Only a Home that did not answer is an outage; an answer that is not a Happier Home is refused.
    if (features.status === 'error' && features.reason !== 'identity_conflict') {
        return { ok: false, reason: 'features-unavailable' };
    }
    if (features.status !== 'ready') {
        return { ok: false, reason: 'identity-mismatch' };
    }
    if ((features.serverIdentityId ?? null) !== homeServerIdentityId) {
        return { ok: false, reason: 'identity-mismatch' };
    }

    const readiness = await createEndpointReadinessProbe({
        endpoint: url,
        token,
        purpose: 'home_carrier_admission',
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.onReadyLease ? { onReadyLease: options.onReadyLease } : {}),
        ...(options?.certificateEndpoint ? { certificateEndpoint: options.certificateEndpoint } : {}),
    })();
    if (readiness.status === 'server_unreachable') {
        const failure = readHomeClientCertificateFailureCode(readiness.failure?.code);
        if (failure) throw new HomeClientCertificateTransportError(failure.code);
    }
    if (readiness.status === 'auth_failed') {
        return { ok: false, reason: 'auth-failed' };
    }
    if (readiness.status !== 'ready') {
        return { ok: false, reason: 'health-unavailable' };
    }
    return { ok: true };
}
