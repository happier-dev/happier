import type { AccessEndpoint, AccessEndpointDiagnostic } from '../model';
import {
    classifyAccessChannelDirection,
    classifyAccessChannelKind,
} from './classify';
import type { AccessChannel, AccessChannelLimitation, AccessChannelProjectionInput } from './model';

/**
 * Native SSH runtime diagnostics, keyed by the id the supervisor stamps on them
 * (`native-ssh.<reason>`). The ambient `foreground-only` note is not listed: every native channel
 * already carries it as a static limitation.
 */
const NATIVE_DIAGNOSTIC_LIMITATION_REASONS = Object.freeze({
    'native-ssh.authentication-failed': 'authentication-failed',
    'native-ssh.host-key-untrusted': 'host-key-untrusted',
    'native-ssh.host-key-rejected': 'host-key-rejected',
    'native-ssh.host-key-mismatch': 'host-key-mismatch',
    'native-ssh.platform-suspended': 'platform-suspended',
    'native-ssh.loopback-bind-failed': 'loopback-bind-failed',
    'native-ssh.network-captive-portal': 'network-captive-portal',
    'native-ssh.remote-service-unreachable': 'remote-service-unreachable',
} as const satisfies Readonly<Record<string, AccessChannelLimitation['reason']>>);

function toNativeLimitations(
    diagnostics: readonly AccessEndpointDiagnostic[],
): readonly AccessChannelLimitation[] {
    return diagnostics.flatMap((diagnostic): AccessChannelLimitation[] => {
        const reason = NATIVE_DIAGNOSTIC_LIMITATION_REASONS[
            diagnostic.id as keyof typeof NATIVE_DIAGNOSTIC_LIMITATION_REASONS
        ];
        return reason
            ? [{ id: `ssh-tunnel-native:${reason}`, severity: diagnostic.severity, reason }]
            : [];
    });
}

function buildLimitations(
    endpoint: AccessEndpoint,
    suspension: AccessChannelLimitation | undefined,
): readonly AccessChannelLimitation[] {
    if (endpoint.source === 'ssh-tunnel-native' || endpoint.source === 'ssh-tunnel-desktop') {
        return [
            { id: `${endpoint.id}:this-device-only`, severity: 'info', reason: 'this-device-only' },
            { id: `${endpoint.id}:not-hosted-web-compatible`, severity: 'info', reason: 'not-hosted-web-compatible' },
            { id: `${endpoint.id}:not-public-share-url`, severity: 'info', reason: 'not-public-share-url' },
            { id: `${endpoint.id}:session-scoped`, severity: 'info', reason: 'session-scoped' },
            ...(endpoint.source === 'ssh-tunnel-native'
                ? [
                    { id: `${endpoint.id}:foreground-only`, severity: 'info' as const, reason: 'foreground-only' as const },
                    ...(suspension ? [{ ...suspension, id: `${endpoint.id}:${suspension.reason}` }] : []),
                ]
                : []),
        ];
    }
    return endpoint.status === 'needs-auth'
        ? [{ id: `${endpoint.id}:requires-auth`, severity: 'warning', reason: 'requires-auth' }]
        : [];
}

function buildRecommendedUse(endpoint: AccessEndpoint): AccessChannel['recommendedUse'] {
    if (endpoint.source === 'ssh-tunnel-native') return 'native-this-device';
    if (endpoint.source === 'ssh-tunnel-desktop') return 'diagnostic';
    if (endpoint.hostedHttpsCompatibility === 'compatible') return 'hosted-web';
    if (endpoint.reachability === 'lan') return 'lan-only';
    if (endpoint.status !== 'available') return 'diagnostic';
    return 'multi-device';
}

function buildChannel(
    endpoint: AccessEndpoint,
    suspension: AccessChannelLimitation | undefined,
): AccessChannel {
    const kind = classifyAccessChannelKind(endpoint);
    return {
        id: `access-channel:${endpoint.id}`,
        label: endpoint.label,
        direction: classifyAccessChannelDirection(kind),
        kind,
        endpointIds: [endpoint.id],
        recommendedUse: buildRecommendedUse(endpoint),
        limitations: buildLimitations(endpoint, suspension),
        remediationActionIds: (endpoint.remediationActions ?? []).map((action) => action.id),
    };
}

/**
 * A failed attempt can end before it has an endpoint. Its runtime diagnostics
 * appear on their own channel so they cannot be attributed to another tunnel.
 */
function buildEndpointlessNativeChannel(
    limitations: readonly AccessChannelLimitation[],
): AccessChannel {
    return {
        id: 'access-channel:ssh-tunnel-native',
        label: 'settings.accessEndpoints.kind.ssh-tunnel-native',
        direction: classifyAccessChannelDirection('ssh-tunnel-native'),
        kind: 'ssh-tunnel-native',
        endpointIds: [],
        recommendedUse: 'native-this-device',
        limitations: [
            { id: 'ssh-tunnel-native:this-device-only', severity: 'info', reason: 'this-device-only' },
            { id: 'ssh-tunnel-native:foreground-only', severity: 'info', reason: 'foreground-only' },
            ...limitations,
        ],
        remediationActionIds: [],
    };
}

export function buildAccessChannelProjection(
    input: AccessChannelProjectionInput,
): readonly AccessChannel[] {
    const nativeLimitations = toNativeLimitations(input.diagnostics ?? []);
    const suspension = nativeLimitations.find((limitation) => limitation.reason === 'platform-suspended');
    const channels = input.endpoints.map((endpoint) => buildChannel(endpoint, suspension));
    const failureLimitations = nativeLimitations.filter((limitation) => limitation.severity === 'error');
    return failureLimitations.length > 0
        ? [...channels, buildEndpointlessNativeChannel(failureLimitations)]
        : channels;
}
