import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { HealthCheckResultV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

export type HealthCheckObservationBasisV1 = Readonly<{
    observer: Readonly<{ machineId: string; installationId: string }>;
    vantage: 'sameMachine' | 'outside';
}> | Readonly<{ observer: 'home'; vantage: 'outside' }>;

/** Finite producers retain facts only, never endpoints, answers, bodies or native error text. */
export function finiteHealthCheckResult(check: HealthCheckObservationBasisV1
    | Readonly<{ observer: Exclude<HealthCheckObservationBasisV1['observer'], 'home'>; vantage?: never }>, kind: NonNullable<HealthCheckResultV1['cause']>['kind'],
    observedAt: number, startedAt: number | undefined, status: HealthCheckResultV1['status'],
    facts: Omit<NonNullable<HealthCheckResultV1['cause']>, 'kind' | 'vantage' | 'observerMachineId'> = {}): HealthCheckResultV1 {
    const label = typeof kind === 'string' ? kind : buildQualifiedPluginContributionKey(kind);
    return { status, observedAt,
        ...(startedAt === undefined ? {} : { latencyMs: Math.max(0, observedAt - startedAt) }),
        ...(check.vantage === undefined ? {} : { cause: { kind, vantage: check.vantage,
            ...(check.observer === 'home' ? {} : { observerMachineId: check.observer.machineId }),
            ...(check.vantage === 'sameMachine' ? { disclosure: 'checked from the server itself, not from outside' } : {}), ...facts } }),
        evidence: { v: 1, items: [{ source: { kind: 'alert', label }, author: { kind: 'process' },
            text: `${label} health check: ${status}${facts.reason ? ` (${facts.reason})` : ''}.` }] } };
}
