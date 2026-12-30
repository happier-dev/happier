import { log } from '@/log';
import { createLoopbackTunnelSupervisor } from '@/sync/runtime/nativeLoopbackTunnels/supervisor';
import type { LoopbackTunnelLease, LoopbackTunnelRequest } from '@/sync/runtime/nativeLoopbackTunnels/types';
import { createAbortedSignal, throwIfAborted } from '@/utils/runtime/abortSignals';
import { isRuntimeActive } from '@/utils/runtime/isRuntimeActive';
import { HomeClientCertificateTransportError } from './types';

export type DesktopManagedCertificateGrant = Readonly<{ address: string; reference: string }>;
type BindingScope = Readonly<{ origin: string; bindingId: string; desktopGrant?: DesktopManagedCertificateGrant }>;
type CertificateEndpointRequest = LoopbackTunnelRequest & BindingScope;
type EndpointMetadata = Readonly<{ handle: string; port: number }> & (
    Readonly<{ capability: string; direct?: true; host?: never }>
    | Readonly<{ host: true; capability?: never; direct?: never }>
);
type CertificateEndpointLease = LoopbackTunnelLease & Readonly<{ dial: EndpointMetadata }>;

export type HomeCertificateEndpointAdapter = Readonly<{
    startEndpoint(origin: string, bindingId: string, desktopGrant?: DesktopManagedCertificateGrant): Promise<EndpointMetadata>;
    stopEndpoint(handle: string): Promise<void>;
    isEndpointListening(origin: string, bindingId: string, port: number): Promise<boolean>;
    retireUpstreamConnections?(handles: readonly string[]): Promise<void | readonly string[]>;
}>;

export type HomeCertificateEndpoint = Readonly<{
    leaseId: string;
    direct?: true;
    host?: true;
    requestUrl(upstream: string): string;
    socketDial(endpoint: string, extraHeaders?: Readonly<Record<string, string>>): Readonly<{ endpoint: string; extraHeaders: Readonly<Record<string, string>> }>;
    requestHeaders(headers: Headers): Headers;
    /** Whether the native side still sends with this exact certificate. */
    isListening(): Promise<boolean>;
    release(): Promise<void>;
}>;

const admissionHeader = 'x-happier-home-client-certificate-admission';

/** A suspended reader must defer without presenting a certificate repair or downgrading the route. */
export function assertHomeCertificateDispatchActive(): void {
    if (!isRuntimeActive()) throwIfAborted(createAbortedSignal());
}

function scopeKey(scope: BindingScope): string { return JSON.stringify([scope.origin, scope.bindingId]); }

function scopedDialUrl(upstream: string, origin: string, dial: EndpointMetadata): string {
    const url = new URL(upstream.replace(/^wss:/i, 'https:'));
    if (url.origin !== origin || url.username || url.password || url.hash) throw new Error('client_certificate_origin_mismatch');
    assertHomeCertificateDispatchActive();
    return dial.direct || dial.host ? url.href : `http://127.0.0.1:${dial.port}${url.pathname}${url.search}`;
}

/** Keep the local dial capability behind the native endpoint lease, never in the saved Home identity. */
export function createHomeCertificateEndpointSupervisor(adapter: HomeCertificateEndpointAdapter) {
    const supervisor = createLoopbackTunnelSupervisor<CertificateEndpointRequest, CertificateEndpointLease, never, EndpointMetadata>({
        adapter: {
            async startLoopbackTunnel(request) {
                const native = await adapter.startEndpoint(request.origin, request.bindingId, request.desktopGrant);
                return { nativeTunnelId: native.handle, localPort: native.port, native };
            },
            stopLoopbackTunnel: adapter.stopEndpoint,
        },
        probe: async (localUrl, request) => {
            // The supervisor uses an HTTP loopback URL even for a direct HTTPS endpoint.
            const port = Number(new URL(localUrl).port || '80');
            return await adapter.isEndpointListening(request.origin, request.bindingId, port)
                ? { ok: true } : { ok: false, reason: 'home_certificate_endpoint_closed' };
        },
        buildKey: scopeKey,
        buildVerificationKey: scopeKey,
        createLease({ key, request, native }) {
            if (!native) throw new Error('home_certificate_endpoint_missing');
            return {
                leaseId: native.handle,
                key,
                remoteHostId: request.origin,
                purpose: request.purpose,
                localUrl: `http://127.0.0.1:${native.port}`,
                channelMode: 'loopback-port',
                status: 'ready',
                startedAt: new Date().toISOString(),
                dial: native,
            };
        },
    });

    async function recheckAfterResume(): Promise<readonly string[]> {
        const rechecking = new Set(supervisor.listTunnels().leases
            .filter(lease => lease.status === 'ready' || lease.status === 'degraded')
            .map(lease => lease.leaseId));
        if (rechecking.size && adapter.retireUpstreamConnections) {
            try { await adapter.retireUpstreamConnections([...rechecking]); }
            catch { console.warn('[homeClientCertificate] Could not retire idle upstream connections'); }
        }
        await supervisor.markForeground();
        return supervisor.listTunnels().leases
            .filter(lease => lease.status === 'failed' && rechecking.has(lease.leaseId))
            .map(lease => lease.leaseId);
    }
    let resumeRecheck: Promise<unknown> | undefined;

    return {
        async acquire(scope: BindingScope): Promise<HomeCertificateEndpoint> {
            // Opening during the recheck would replace the endpoint its holders, such as the open Home, still use.
            await resumeRecheck;
            const lease = await supervisor.ensureTunnel({ ...scope, remoteHostId: scope.origin, purpose: 'home-client-certificate' });
            const requestUrl = (upstream: string) => {
                if (!supervisor.canUseTunnel(lease.key, lease.leaseId)) {
                    // Resuming rechecks the endpoint. Until that settles a request defers, as it does while suspended.
                    const rechecking = supervisor.listTunnels().leases
                        .some(candidate => candidate.leaseId === lease.leaseId && candidate.status === 'degraded');
                    if (rechecking) throwIfAborted(createAbortedSignal());
                    throw new HomeClientCertificateTransportError('client_certificate_unavailable');
                }
                return scopedDialUrl(upstream, scope.origin, lease.dial);
            };
            const requestHeaders = (headers: Headers) => {
                const result = new Headers(headers);
                result.delete('Cookie');
                result.delete(admissionHeader);
                if (lease.dial.capability !== undefined) result.set(admissionHeader, lease.dial.capability);
                return result;
            };
            let release: Promise<void> | null = null;
            return {
                leaseId: lease.leaseId,
                ...(lease.dial.direct ? { direct: lease.dial.direct } : {}),
                ...(lease.dial.host ? { host: lease.dial.host } : {}),
                requestUrl,
                socketDial(endpoint, extraHeaders) {
                    return { endpoint: requestUrl(endpoint), extraHeaders: Object.fromEntries(requestHeaders(new Headers(extraHeaders))) };
                },
                requestHeaders,
                isListening: () => adapter.isEndpointListening(scope.origin, scope.bindingId, lease.dial.port),
                release() {
                    release ??= supervisor.releaseTunnel(lease.leaseId).catch(() => {
                        log.log('[homeClientCertificate] Could not stop a released certificate endpoint');
                    });
                    return release;
                },
            };
        },
        holds(origin: string): boolean {
            return supervisor.listTunnels().leases.some(lease => lease.remoteHostId === origin);
        },
        async retire(scope: BindingScope): Promise<string | undefined> {
            const key = scopeKey(scope);
            const leaseId = supervisor.listTunnels().leases.find(lease => lease.key === key)?.leaseId;
            try { await supervisor.retireTunnel(key); }
            catch { log.log('[homeClientCertificate] Could not stop a retired certificate endpoint'); }
            return leaseId;
        },
        async retireClosed(leaseId: string): Promise<boolean> {
            const lease = supervisor.listTunnels().leases.find(candidate => candidate.leaseId === leaseId);
            if (!lease) return false;
            await supervisor.retireTunnel(lease.key);
            return true;
        },
        markSuspended: supervisor.markSuspended,
        markForeground(): Promise<readonly string[]> {
            const recheck = recheckAfterResume();
            resumeRecheck = recheck.catch(() => {});
            return recheck;
        },
    };
}
