import type { NativeSshTunnelSnapshot, NativeSshTunnelStatus } from '@/sync/runtime/nativeSshTunnels/types';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';

import type { AccessEndpoint, AccessEndpointDiagnostic, AccessEndpointStatus } from '../model';
import { createScopedAccessEndpointRemediationAction } from '../remediation';
import type { RemoteHostAccessEndpointInput } from './remoteHostSource';
import {
    deriveAccessEndpointWsBaseUrl,
    normalizeAccessEndpointHttpBaseUrl,
} from '../classify';

export type NativeSshTunnelAccessEndpointInput = NativeSshTunnelSnapshot;

function toAccessEndpointStatus(status: NativeSshTunnelStatus): AccessEndpointStatus {
    switch (status) {
        case 'ready':
            return 'available';
        case 'degraded':
            return 'unknown';
        case 'failed':
        case 'stopped':
            return 'unavailable';
        case 'starting':
        default:
            return 'unknown';
    }
}

/**
 * Platform limitations belong to the native SSH runtime, not to any one lease: the supervisor
 * records them on start failure, probe failure and suspension, and the two failure reasons users
 * most need (`authentication-failed`, `host-key-*`) happen *before* a lease exists. Emitting them
 * once at projection level is what makes them reachable at all; nesting a copy inside every
 * lease-derived endpoint both repeated them and dropped them whenever there were zero leases.
 */
export function buildNativeSshTunnelDiagnostics(params: Readonly<{
    snapshot?: NativeSshTunnelAccessEndpointInput;
}>): readonly AccessEndpointDiagnostic[] {
    return (params.snapshot?.platformLimitations ?? []).map((limitation) => ({
        id: limitation.id,
        severity: limitation.severity,
        message: limitation.message,
    }));
}

export function buildNativeSshTunnelAccessEndpoints(params: Readonly<{
    snapshot?: NativeSshTunnelAccessEndpointInput;
    remoteHosts?: readonly Pick<RemoteHostAccessEndpointInput, 'id' | 'name'>[];
}>): readonly AccessEndpoint[] {
    if (!params.snapshot) {
        return [];
    }

    const hostNamesById = new Map(params.remoteHosts?.map(({ id, name }) => [id, name] as const));
    return params.snapshot.leases.flatMap((lease): AccessEndpoint[] => {
        if (lease.purpose !== 'server-http') {
            return [];
        }
        const httpBaseUrl = normalizeAccessEndpointHttpBaseUrl(lease.localUrl);
        if (!httpBaseUrl || !isLoopbackHttpUrl(httpBaseUrl)) {
            return [];
        }
        const wsBaseUrl = deriveAccessEndpointWsBaseUrl(httpBaseUrl);
        return [{
            id: `ssh-tunnel-native:${lease.remoteHostId}:${lease.key}`,
            label: hostNamesById.get(lease.remoteHostId) ?? 'settings.accessEndpoints.kind.ssh-tunnel-native',
            source: 'ssh-tunnel-native',
            remoteHostId: lease.remoteHostId,
            reachability: 'loopback',
            hostedHttpsCompatibility: 'not-applicable',
            durability: 'session',
            status: toAccessEndpointStatus(lease.status),
            httpBaseUrl,
            ...(wsBaseUrl ? { wsBaseUrl } : {}),
            diagnostics: [
                {
                    id: 'ssh-tunnel.native.this-device-only',
                    severity: 'info',
                    message: 'settings.accessEndpoints.limitation.this-device-only',
                    detail: 'settings.accessEndpoints.limitation.not-public-share-url',
                },
            ],
            remediationActions: lease.status !== 'stopped'
                ? [createScopedAccessEndpointRemediationAction({
                    id: `ssh-tunnel-native:${lease.leaseId}:stop`,
                    ownerSurface: 'sshTunnel.stop',
                    payload: {
                        leaseId: lease.leaseId,
                        tunnelKey: lease.key,
                    },
                })]
                : [],
        }];
    });
}

function isLoopbackHttpUrl(value: string): boolean {
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname);
    } catch {
        return false;
    }
}
