import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { DeploymentTelemetryAssignmentV1 } from '@happier-dev/plugin-sdk';

export type TelemetryAssignment = DeploymentTelemetryAssignmentV1;
export type TelemetryContext = Readonly<{ partition: string; environmentId: string;
    isAssigned(): boolean;
    capabilities?: DeploymentTelemetryAssignmentV1['capabilities'] }>;
export const TELEMETRY_PARTITION_PREFIX = 'environment:';
export const telemetryPartition = (environmentId: string): string => `${TELEMETRY_PARTITION_PREFIX}${environmentId}`;

type RefreshAssignments = () => Promise<void>;
const refusedTelemetryToken = { accepted: false, status: 401, code: 'invalid_telemetry_token', message: 'Invalid telemetry token' } as const;
const refusedOrigin = { accepted: false, status: 403, code: 'origin_not_allowed', message: 'Origin is not assigned' } as const;
const refusedUnverifiedOrigins = {
    accepted: false,
    status: 403,
    code: 'analytics_origins_unverified',
    message: 'No verified HTTPS origins are available for this Environment',
} as const;
type Assignment = Readonly<{ context: TelemetryContext; eventsAllowedOrigins: ReadonlySet<string> }>;
type AssignmentAdmission = ({ accepted: true } & Assignment) | typeof refusedTelemetryToken;

export function createTelemetryAssignments() {
    let byHash = new Map<string, Assignment & { digest: Buffer }>();
    let activeEnvironments = new Map<string, object>();
    let publicKeys = new Map<string, Assignment>();
    let origins = new Set<string>();
    function lookup(digest: Buffer): AssignmentAdmission {
        const assignment = byHash.get(digest.toString('hex'));
        return assignment && timingSafeEqual(digest, assignment.digest)
            ? { accepted: true, context: assignment.context, eventsAllowedOrigins: assignment.eventsAllowedOrigins }
            : refusedTelemetryToken;
    }

    function admit(request: IncomingMessage): AssignmentAdmission;
    function admit(request: IncomingMessage, refresh: RefreshAssignments): AssignmentAdmission | Promise<AssignmentAdmission>;
    function admit(request: IncomingMessage, refresh?: RefreshAssignments) {
        const authorization = request.headers.authorization;
        const match = authorization && /^Bearer ([^\s]+)$/i.exec(authorization);
        if (!match || match[1]!.startsWith('pub_')) return refusedTelemetryToken;

        const digest = createHash('sha256').update(match[1]!).digest();
        const result = lookup(digest);
        return result.accepted || !refresh ? result : refresh().then(() => lookup(digest), () => refusedTelemetryToken);
    }

    async function admitAnalytics(request: IncomingMessage, key: string | null, refresh: RefreshAssignments) {
        const authorization = request.headers.authorization;
        const publicKey = authorization ? /^Bearer (pub_[^\s]+)$/i.exec(authorization)?.[1] : key;
        const origin = request.headers.origin;
        let assignment: Assignment;
        let browser = false;
        let publicKeyAuth = false;
        if (publicKey?.startsWith('pub_')) {
            const digest = createHash('sha256').update(publicKey).digest('hex');
            let selected = publicKeys.get(digest);
            if (!selected) {
                await refresh().catch(() => {});
                selected = publicKeys.get(digest);
            }
            if (!selected) return origin !== undefined && !origins.has(origin) ? refusedOrigin : refusedTelemetryToken;
            assignment = selected;
            browser = origin !== undefined;
            publicKeyAuth = true;
        } else {
            const result = await admit(request, refresh);
            if (!result.accepted) return result;
            if (result.context.capabilities?.events !== true) {
                return { accepted: false, status: 403, code: 'events_disabled', message: 'Product events are disabled' } as const;
            }
            assignment = result;
        }

        if (origin !== undefined && !assignment.eventsAllowedOrigins.has(origin)) {
            return assignment.eventsAllowedOrigins.size === 0 ? refusedUnverifiedOrigins : refusedOrigin;
        }
        return { accepted: true, context: { ...assignment.context, browser, publicKeyAuth, ...(browser ? { origin } : {}) } } as const;
    }

    return {
        allowsOrigin: (origin: string) => origins.has(origin),
        admitAnalytics,
        replace(assignments: readonly TelemetryAssignment[]): void {
            byHash = new Map();
            publicKeys = new Map();
            origins = new Set();
            const active = new Map<string, object>();
            for (const assignment of assignments) {
                const lifetime = activeEnvironments.get(assignment.environmentId) ?? {};
                active.set(assignment.environmentId, lifetime);
                const eventsAllowedOrigins = new Set(assignment.eventsAllowedOrigins);
                const context = { partition: telemetryPartition(assignment.environmentId), environmentId: assignment.environmentId,
                    isAssigned: () => activeEnvironments.get(assignment.environmentId) === lifetime,
                    ...(assignment.capabilities === undefined ? {} : { capabilities: assignment.capabilities }) };
                const admission = { context, eventsAllowedOrigins };
                if (assignment.tokenHash !== null) byHash.set(assignment.tokenHash, {
                    ...admission, digest: Buffer.from(assignment.tokenHash, 'hex'),
                });
                if (assignment.capabilities?.events === true) {
                    for (const origin of eventsAllowedOrigins) origins.add(origin);
                    if (assignment.eventsPublicKeyHash) publicKeys.set(assignment.eventsPublicKeyHash, admission);
                }
            }
            activeEnvironments = active;
        },
        admit,
    };
}
