import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { OtlpAdmission } from '../otlp/types.js';
import type { DeploymentTelemetryAssignmentV1 } from '@happier-dev/plugin-sdk';

export type TelemetryAssignment = DeploymentTelemetryAssignmentV1;
export type TelemetryContext = Readonly<{ partition: string; environmentId: string;
    isAssigned(): boolean;
    capabilities?: DeploymentTelemetryAssignmentV1['capabilities'] }>;
export const TELEMETRY_PARTITION_PREFIX = 'environment:';
export const telemetryPartition = (environmentId: string): string => `${TELEMETRY_PARTITION_PREFIX}${environmentId}`;

type RefreshAssignments = () => Promise<void>;
const refusedTelemetryToken = { accepted: false, status: 401, message: 'Invalid telemetry token' } as const;

export function createTelemetryAssignments() {
    let byHash = new Map<string, { digest: Buffer; context: TelemetryContext }>();
    let activeEnvironments = new Map<string, object>();
    let publicKeys = new Map<string, { context: TelemetryContext; origins: ReadonlySet<string> }>();
    let origins = new Set<string>();
    function lookup(digest: Buffer): OtlpAdmission<TelemetryContext> {
        const assignment = byHash.get(digest.toString('hex'));
        return assignment && timingSafeEqual(digest, assignment.digest)
            ? { accepted: true, context: assignment.context }
            : refusedTelemetryToken;
    }

    function admit(request: IncomingMessage): OtlpAdmission<TelemetryContext>;
    function admit(request: IncomingMessage, refresh: RefreshAssignments): OtlpAdmission<TelemetryContext> | Promise<OtlpAdmission<TelemetryContext>>;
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
        if (publicKey?.startsWith('pub_')) {
            const digest = createHash('sha256').update(publicKey).digest('hex');
            let selected = publicKeys.get(digest);
            if (!selected) {
                await refresh().catch(() => {});
                selected = publicKeys.get(digest);
            }
            if (!selected) return refusedTelemetryToken;
            const origin = request.headers.origin;
            if (!origin || !selected.origins.has(origin)) {
                return { accepted: false, status: 403, message: 'Origin is not assigned' } as const;
            }
            return { accepted: true, context: { ...selected.context, browser: true, origin } } as const;
        }
        const result = await admit(request, refresh);
        if (!result.accepted) return result;
        if (result.context.capabilities?.events !== true) {
            return { accepted: false, status: 403, message: 'Product events are disabled' } as const;
        }
        return { accepted: true, context: { ...result.context, browser: false } } as const;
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
                const context = { partition: telemetryPartition(assignment.environmentId), environmentId: assignment.environmentId,
                    isAssigned: () => activeEnvironments.get(assignment.environmentId) === lifetime,
                    ...(assignment.capabilities === undefined ? {} : { capabilities: assignment.capabilities }) };
                if (assignment.tokenHash !== null) byHash.set(assignment.tokenHash, {
                    digest: Buffer.from(assignment.tokenHash, 'hex'), context,
                });
                if (assignment.capabilities?.events === true) {
                    const allowed = new Set(assignment.eventsAllowedOrigins);
                    for (const origin of allowed) origins.add(origin);
                    if (assignment.eventsPublicKeyHash) publicKeys.set(assignment.eventsPublicKeyHash, { context, origins: allowed });
                }
            }
            activeEnvironments = active;
        },
        admit,
    };
}
