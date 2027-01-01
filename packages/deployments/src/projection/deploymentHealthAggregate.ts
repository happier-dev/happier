import type { DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentEnvironmentHealthAggregateV1, DeploymentHealthMemberV1, DeploymentHealthRoleEvidenceV1, DeploymentHealthRoleV1, DeploymentHealthStatusV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { DeploymentFailingSavedCheckV1, DeploymentSavedCheckSummaryV1 } from '@happier-dev/protocol/deployments/environmentHealthV1';

/**
 * Current, admitted owner facts, after P50's D5/expected-operation admission.
 * P50/P41 retain Domain/controller/network/config and cross-call observation
 * currentness; observedAtMs orders duplicate keys only within this snapshot. This
 * projection performs no probing, scheduling, failure streaks or C1 decisions.
 * A private probe must suppress peer fallback; a public Domain can prove only
 * the edge, never all runtime members behind its balancer.
 */
export type DeploymentHealthObservationV1 = Readonly<{
    environmentId: string;
    targetLinkId: string;
    targetLinkRevision: number;
    machineId: string;
    installationId?: string;
    role: DeploymentHealthRoleV1;
    status: DeploymentHealthStatusV1;
    observedAtMs: number;
    latencyMs?: number;
    reason?: string;
    expectedOperationId?: string;
    source: Readonly<{ kind: 'native' }> | Readonly<{ kind: 'presence' }>
        | Readonly<{ kind: 'privateProbe'; fallbackDisabled: boolean; serviceId?: string }>
        | Readonly<{ kind: 'domain'; observerMachineId: string }>;
}>;

/**
 * One complete current workload, not a stream of individual service updates.
 * Acquisition enumerates every admitted service, including those without a
 * supported/current observation. A newer snapshot replaces that service set.
 */
export type DeploymentHealthServicesObservationV1 = Readonly<Omit<DeploymentHealthObservationV1,
    'status' | 'latencyMs' | 'reason' | 'source'> & {
    source: Readonly<{ kind: 'native' }>;
    services: readonly Readonly<{
        serviceId: string;
        name?: string;
        observation?: Readonly<Pick<DeploymentHealthObservationV1, 'status' | 'observedAtMs' | 'reason' | 'expectedOperationId'> & {
            expectedDown?: 'stop';
        }>;
    }>[];
}>;

type Observation = DeploymentHealthObservationV1 | DeploymentHealthServicesObservationV1;
export type DeploymentSavedCheckObservationV1 = Readonly<Omit<DeploymentFailingSavedCheckV1, 'status'> & {
    environmentId: string;
    status: DeploymentHealthStatusV1;
}>;
type Member = Readonly<Pick<DeploymentHealthMemberV1, 'machineId' | 'installationId' | 'roles'>>;
type RankedHealthEvidence = Readonly<Pick<DeploymentHealthRoleEvidenceV1, 'status' | 'reason'>>;
const key = (machineId: string, role: DeploymentHealthRoleV1) => JSON.stringify([machineId, role]);
const rank: Record<DeploymentHealthStatusV1, number> = { up: 0, degraded: 2, unknown: 3, down: 4 };

export function readPrimaryDeploymentSavedCheckV1(checks: readonly DeploymentSavedCheckSummaryV1[]) {
    let primary: DeploymentSavedCheckSummaryV1 | undefined;
    for (const check of checks) {
        if (!primary || rank[check.status] > rank[primary.status]) primary = check;
    }
    return primary;
}
export const DEPLOYMENT_RUNNING_UNVERIFIED_REASON_V1 = 'running_unverified';

/** The computer answered that none of the service's containers run, so no container is left to report its health. */
export const DEPLOYMENT_SERVICE_NOT_RUNNING_REASON_V1 = 'not_running';

/** Current native liveness with no reported readiness check. */
export function isDeploymentServiceRunningWithoutCheckV1(status: DeploymentHealthStatusV1 | undefined, reason: string | null | undefined): boolean {
    return status === 'unknown' && reason === DEPLOYMENT_RUNNING_UNVERIFIED_REASON_V1;
}

/** Every workload runs and nothing says otherwise, but at least one has no check to prove it healthy. */
export function isDeploymentRunningWithoutCheckV1(aggregate: DeploymentEnvironmentHealthAggregateV1): boolean {
    return aggregate.status === 'unknown' && !aggregate.savedChecksUnavailable
        && aggregate.members.length > 0 && aggregate.members.every(member => member.evidence.every(evidence =>
            evidence.status === 'up' || isDeploymentServiceRunningWithoutCheckV1(evidence.status, evidence.reason)));
}

/** An admitted private member failure can count toward Production downtime while retaining its unknown cause. */
export function isProductionPrivateProbeUnknownV1(protection: DeploymentEnvironmentHeaderV1['protection'],
    status: DeploymentHealthStatusV1, reason: string | undefined): boolean {
    return protection === 'production' && status === 'unknown' && reason !== undefined
        && reason !== 'coverage_unavailable' && reason !== 'failure_threshold_pending'
        && reason !== 'private_health_observation_unfinished'
        && reason !== 'private_health_response_denied' && reason !== 'private_health_binding_unavailable';
}

function evidenceRank(evidence?: RankedHealthEvidence): number {
    return isDeploymentServiceRunningWithoutCheckV1(evidence?.status, evidence?.reason) ? 1 : rank[evidence?.status ?? 'unknown'];
}

function sameMember(a: Member, b: Member) {
    return a.machineId === b.machineId && a.installationId === b.installationId
        && a.roles.length === b.roles.length && a.roles.every((role, index) => role === b.roles[index]);
}

function sameEvidence(a: DeploymentHealthRoleEvidenceV1, b: DeploymentHealthRoleEvidenceV1) {
    return a.role === b.role && a.status === b.status && a.source === b.source
        && a.reason === b.reason && a.expectedOperationId === b.expectedOperationId && a.expectedDown === b.expectedDown;
}

type ServiceCause = Readonly<{ kind: 'service'; machineId: string; serviceId: string; name: string;
    /** `stopped`: its container is there and can be started. `notRunning`: only a deploy brings it back. */
    state: 'stopped' | 'notRunning' | 'unhealthy' }>;
export type DeploymentHealthLeadingCauseV1 = ServiceCause
    | Readonly<{ kind: 'savedCheck'; checks: readonly DeploymentFailingSavedCheckV1[] }>;

type RoleEvidence = Readonly<{ evidence: DeploymentHealthRoleEvidenceV1; cause?: ServiceCause }>;

export function deploymentHealthServiceCauseV1(machineId: string, service: Readonly<{
    serviceId: string; name?: string; status: DeploymentHealthStatusV1; reason?: string; expectedDown?: 'stop';
}>): ServiceCause | undefined {
    const { status, reason, expectedDown } = service;
    const state = status === 'down' && (expectedDown === 'stop' || reason === 'stopped') ? 'stopped'
        : !expectedDown && status === 'down' && reason === DEPLOYMENT_SERVICE_NOT_RUNNING_REASON_V1 ? 'notRunning'
        : !expectedDown && (status === 'down' || status === 'degraded') ? 'unhealthy' : null;
    return state ? { kind: 'service', state, machineId, serviceId: service.serviceId, name: service.name ?? service.serviceId } : undefined;
}

function roleEvidence(role: DeploymentHealthRoleV1, observation: Observation | undefined): readonly RoleEvidence[] {
    if (!observation) return [{ evidence: { role, status: 'unknown', source: 'unobserved', reason: 'coverage_unavailable' } }];
    if ('services' in observation) {
        let worst: DeploymentHealthServicesObservationV1['services'][number] | undefined;
        let unavailable: typeof worst;
        let unchecked: typeof worst;
        let expectedStop: typeof worst;
        for (const service of observation.services) {
            if (service.observation?.expectedDown === 'stop') {
                if (!expectedStop || service.serviceId < expectedStop.serviceId) expectedStop = service;
                continue;
            }
            if (isDeploymentServiceRunningWithoutCheckV1(service.observation?.status, service.observation?.reason)) {
                if (!unchecked || service.serviceId < unchecked.serviceId) unchecked = service;
                continue;
            }
            const status = service.observation?.status ?? 'unknown';
            const priority = evidenceRank(service.observation);
            const previous = evidenceRank(worst?.observation);
            if (!worst || priority > previous || (priority === previous && service.serviceId < worst.serviceId)) worst = service;
            if (status === 'unknown' && (!unavailable || priority > evidenceRank(unavailable.observation)
                || (priority === evidenceRank(unavailable.observation) && service.serviceId < unavailable.serviceId))) unavailable = service;
        }
        // An unchecked running service is advisory when this Machine has real check evidence.
        // If there is no such evidence, retain liveness without calling the workload healthy.
        worst ??= unchecked;
        // Keep unavailable coverage alongside a proved outage. Neither fact
        // changes the other, and both count the same Machine only once.
        const services: Array<typeof worst> = unavailable && worst?.observation?.status === 'down' ? [worst, unavailable] : worst ? [worst] : [];
        if (expectedStop) services.push(expectedStop);
        if (services.length === 0) services.push(undefined);
        return services.map((service): RoleEvidence => {
            const status = service?.observation?.status ?? 'unknown';
            const reason = service?.observation?.reason ?? (status === 'unknown' ? 'coverage_unavailable' : undefined);
            const expectedOperationId = service?.observation?.expectedOperationId ?? observation.expectedOperationId;
            const expectedDown = service?.observation?.expectedDown;
            const evidence = { role, status, source: 'native' as const,
                ...(expectedDown ? { expectedDown } : {}),
                ...(reason === undefined ? {} : { reason }),
                ...(expectedOperationId === undefined ? {} : { expectedOperationId }) };
            const cause = service && deploymentHealthServiceCauseV1(observation.machineId, {
                ...evidence, serviceId: service.serviceId, ...(service.name === undefined ? {} : { name: service.name }),
            });
            return cause ? { evidence, cause } : { evidence };
        });
    }
    const source = observation.source;
    const provingSource = source.kind === 'native'
        || (role === 'runtime' && source.kind === 'privateProbe' && source.fallbackDisabled)
        || (role === 'edge' && source.kind === 'domain' && source.observerMachineId !== observation.machineId);
    const status = provingSource ? observation.status : 'unknown';
    const reason = source.kind === 'privateProbe' && !provingSource ? 'coverage_unavailable' : observation.reason;
    return [{ evidence: {
        role, status, source: source.kind,
        ...(status === 'unknown' ? { reason: reason ?? 'coverage_unavailable' } : reason === undefined ? {} : { reason }),
        ...(observation.expectedOperationId === undefined ? {} : { expectedOperationId: observation.expectedOperationId }),
    } }];
}

type ProjectionInput = Readonly<{
    environment: DeploymentEnvironmentHeaderV1;
    targetLink: DeploymentTargetLinkHeaderV1 | null;
    observations: readonly Observation[];
    savedChecks?: readonly DeploymentSavedCheckObservationV1[];
    savedChecksUnavailable?: boolean;
    /** The platform's own answer that the serving version is no longer running. It has no Machine members. */
    platformDown?: boolean;
}>;

export function projectDeploymentHealthAggregateV1(input: ProjectionInput,
    previous?: DeploymentEnvironmentHealthAggregateV1): DeploymentEnvironmentHealthAggregateV1 {
    return projectDeploymentHealthFactsV1(input, previous).aggregate;
}

export function deploymentHealthSavedCheckCauseV1(aggregate: DeploymentEnvironmentHealthAggregateV1 | undefined): DeploymentHealthLeadingCauseV1 | null {
    return aggregate?.failingSavedChecks?.length ? { kind: 'savedCheck', checks: aggregate.failingSavedChecks } : null;
}

/**
 * The sole P40 active-runtime-plus-edge reducer. Its caller supplies the current
 * member snapshot from existing owner observations, not an incremental tick
 * history. The previous published fact preserves unchanged identities. Link
 * edits withdraw stale result authority; a changed membership needs matching
 * finite re-observation before it can recover, whereas order/carrier edits
 * preserve the same admitted member facts.
 */
export function projectDeploymentHealthFactsV1({ environment, targetLink, observations, savedChecks, savedChecksUnavailable, platformDown }: ProjectionInput,
    previous?: DeploymentEnvironmentHealthAggregateV1): Readonly<{
        aggregate: DeploymentEnvironmentHealthAggregateV1;
        leadingCause: DeploymentHealthLeadingCauseV1 | null;
        affectedServices: readonly ServiceCause[];
    }> {
    const targetLinkId = targetLink?.id ?? null;
    if ((targetLink && targetLink.environmentId !== environment.id) || targetLinkId !== (environment.runtimeTargetLinkId ?? null)) {
        throw new Error('deployment_health_target_mismatch');
    }
    const selected = new Map<string, Member>();
    for (const member of targetLink?.members ?? []) {
        if (member.state === 'active') selected.set(member.machineId, {
            machineId: member.machineId, installationId: member.installationId, roles: ['runtime'],
        });
    }
    if (targetLink && environment.ingress?.kind === 'edgeCaddy') {
        const machineId = environment.ingress.edgeMachineId;
        const runtime = selected.get(machineId);
        selected.set(machineId, runtime ? { ...runtime, roles: ['runtime', 'edge'] } : { machineId, roles: ['edge'] });
    }
    const members = [...selected.values()].sort((a, b) => a.machineId < b.machineId ? -1 : a.machineId > b.machineId ? 1 : 0);
    const prior = previous?.environmentId === environment.id && previous.targetLinkId === targetLinkId ? previous : undefined;
    const priorMembers = new Map(prior?.members.map(member => [member.machineId, member]));
    const sameMembership = prior !== undefined && prior.members.length === members.length
        && members.every((member, index) => sameMember(member, prior.members[index]));
    const current = new Map<string, Readonly<{ observation: Observation; evidence: readonly RoleEvidence[] }>>();
    const privateProbes = new Map<string, Map<string, DeploymentHealthObservationV1>>();
    const supplied = new Set<string>();
    for (const observation of observations) {
        const identity = key(observation.machineId, observation.role);
        supplied.add(identity);
        const member = selected.get(observation.machineId);
        if (!targetLink || !member || observation.environmentId !== environment.id || observation.targetLinkId !== targetLink.id
            || observation.targetLinkRevision !== targetLink.revision || !member.roles.includes(observation.role)
            || (member.installationId !== undefined && observation.installationId !== member.installationId)) continue;
        if (!('services' in observation) && observation.source.kind === 'privateProbe'
            && observation.role === 'runtime' && observation.source.fallbackDisabled && observation.source.serviceId) {
            const serviceId = observation.source.serviceId;
            const probes = privateProbes.get(identity) ?? new Map<string, DeploymentHealthObservationV1>();
            const incumbent = probes.get(serviceId);
            if (!incumbent || rank[observation.status] > rank[incumbent.status]
                || observation.status === incumbent.status && observation.observedAtMs > incumbent.observedAtMs) {
                probes.set(serviceId, observation);
            }
            privateProbes.set(identity, probes);
            continue;
        }
        const incumbent = current.get(identity);
        const services = 'services' in observation;
        const incumbentServices = incumbent !== undefined && 'services' in incumbent.observation;
        // A singleton probe/service cannot establish health for a declared
        // complete workload. Compare timestamps only within the same coverage.
        if (incumbentServices && !services) continue;
        const evidence = roleEvidence(observation.role, observation);
        if (!incumbent || (services && !incumbentServices) || observation.observedAtMs > incumbent.observation.observedAtMs
            || (observation.observedAtMs === incumbent.observation.observedAtMs && evidenceRank(evidence[0]?.evidence) > evidenceRank(incumbent.evidence[0]?.evidence))) {
            current.set(identity, { observation, evidence });
        }
    }
    const rows = members.map((member, index): DeploymentHealthMemberV1 => {
        const candidate = sameMembership ? prior?.members[index] : priorMembers.get(member.machineId);
        const old = candidate && sameMember(member, candidate) ? candidate : undefined;
        const evidence = member.roles.flatMap(role => {
            const identity = key(member.machineId, role);
            const observation = current.get(identity);
            // Wrong-link/revision/installation results cannot replace proof.
            // A changed membership cannot borrow that proof to recover either.
            const previousEvidence = old?.evidence.filter(item => item.role === role);
            const probes = privateProbes.get(identity);
            const retained = sameMembership && !observation && !probes && supplied.has(identity) ? previousEvidence : undefined;
            const workload = observation?.observation;
            let evidence = observation?.evidence ?? [];
            if (probes) {
                const services = workload && 'services' in workload ? workload.services : [];
                if (workload && 'services' in workload) {
                    const native = services.filter(service => service.observation || !probes.has(service.serviceId));
                    evidence = native.length ? roleEvidence(role, { ...workload, services: native }) : [];
                }
                const stopped = new Set(services.filter(service => service.observation?.expectedDown === 'stop').map(service => service.serviceId));
                const direct = [...probes].flatMap(([serviceId, probe]) => stopped.has(serviceId) ? [] : roleEvidence(role, probe));
                evidence = [...evidence, ...direct];
            }
            const value = retained ?? (evidence.length ? evidence : roleEvidence(role, undefined)).map(item => item.evidence);
            return value.map((item, index) => previousEvidence?.[index] && sameEvidence(previousEvidence[index], item)
                ? previousEvidence[index] : item);
        });
        const status = evidence.reduce<DeploymentHealthStatusV1>((value, item) => rank[item.status] > rank[value] ? item.status : value, 'up');
        if (old && sameMember(member, old) && old.status === status
            && evidence.length === old.evidence.length && evidence.every((value, i) => value === old.evidence[i])) return old;
        return { ...member, status, evidence };
    });
    const down = rows.filter(member => member.evidence.some(value => value.expectedDown !== 'stop'
        && (value.status === 'down' || (value.source === 'privateProbe'
            && isProductionPrivateProbeUnknownV1(environment.protection, value.status, value.reason))))).length;
    const degraded = rows.filter(member => member.status === 'degraded').length;
    const unknown = rows.filter(member => member.evidence.some(value => value.expectedDown !== 'stop' && value.status === 'unknown')).length;
    const edge = rows.flatMap(member => member.evidence.filter(value => value.role === 'edge'));
    const edgeUnreachable = edge.some(value => value.expectedDown !== 'stop' && value.status === 'down');
    const expectedStop = rows.some(member => member.evidence.some(value => value.expectedDown === 'stop'));
    const n = rows.length;
    const runtimeStatus: DeploymentHealthStatusV1 = n === 0 ? platformDown ? 'down' : 'unknown'
        : edgeUnreachable || down === n ? 'down'
            : down > 0 || degraded > 0 || expectedStop ? 'degraded' : unknown > 0 ? 'unknown' : 'up';
    const environmentSavedChecks = savedChecks?.flatMap(({ environmentId, ...check }): DeploymentSavedCheckSummaryV1[] =>
        environmentId === environment.id ? [check] : []);
    let primarySavedCheck = readPrimaryDeploymentSavedCheckV1(environmentSavedChecks ?? []);
    const priorPrimary = prior?.primarySavedCheck;
    const samePrimary = priorPrimary === primarySavedCheck || Boolean(priorPrimary && primarySavedCheck
        && priorPrimary.sourceInstanceId === primarySavedCheck.sourceInstanceId
        && priorPrimary.automationId === primarySavedCheck.automationId
        && priorPrimary.triggerId === primarySavedCheck.triggerId
        && priorPrimary.checkId === primarySavedCheck.checkId
        && priorPrimary.name === primarySavedCheck.name
        && priorPrimary.status === primarySavedCheck.status);
    const failures = environmentSavedChecks?.flatMap((check): DeploymentFailingSavedCheckV1[] =>
        check.status === 'down' || check.status === 'degraded'
            ? [{ ...check, status: check.status }] : []);
    const before = prior?.failingSavedChecks;
    const failingSavedChecks = failures?.length ? failures : undefined;
    const sameFailures = before === failingSavedChecks || Boolean(before && failingSavedChecks
        && before.length === failingSavedChecks.length && before.every((check, index) => {
            const other = failingSavedChecks[index];
            return check.sourceInstanceId === other.sourceInstanceId && check.automationId === other.automationId
                && check.triggerId === other.triggerId && check.checkId === other.checkId
                && check.name === other.name && check.status === other.status;
        }));
    // A subject check proves a failure for the Environment, not for any particular Machine.
    const observedStatus = !targetLink && primarySavedCheck ? primarySavedCheck.status : runtimeStatus;
    const status = failingSavedChecks && runtimeStatus !== 'down' ? 'degraded'
        : observedStatus === 'up' && savedChecksUnavailable ? 'unknown' : observedStatus;
    const aggregate = prior && prior.protection === environment.protection && prior.status === status && prior.down === down
        && samePrimary && sameFailures && prior.savedChecksUnavailable === (savedChecksUnavailable || undefined)
        && rows.length === prior.members.length && rows.every((member, index) => member === prior.members[index]) ? prior : {
        v: 1, environmentId: environment.id, targetLinkId, protection: environment.protection,
        status, n, down, degraded, unknown, members: rows,
        ...(expectedStop ? { expectedDown: 'stop' } : {}),
        ...(primarySavedCheck ? { primarySavedCheck: samePrimary ? priorPrimary : primarySavedCheck } : {}),
        ...(failingSavedChecks ? { failingSavedChecks: sameFailures ? before : failingSavedChecks } : {}),
        affectedMachineIds: rows.filter(member => member.status !== 'up').map(member => member.machineId),
        ...(savedChecksUnavailable === true ? { savedChecksUnavailable: true } : {}),
        edgeUnreachable, authoritativeRecovery: status === 'up',
    } satisfies DeploymentEnvironmentHealthAggregateV1;
    // The workload's own admitted service evidence leads before a saved endpoint check.
    let service: Readonly<{ cause: ServiceCause; priority: number }> | undefined;
    const affectedServices: ServiceCause[] = [];
    for (const member of members) {
        const runtime = current.get(key(member.machineId, 'runtime'));
        const workload = runtime?.observation;
        if (workload && 'services' in workload) {
            for (const item of workload.services) {
                if (!item.observation || item.observation.expectedDown === 'stop') continue;
                const cause = deploymentHealthServiceCauseV1(member.machineId, {
                    ...item.observation, serviceId: item.serviceId, ...(item.name === undefined ? {} : { name: item.name }),
                });
                if (cause) affectedServices.push(cause);
            }
        }
        for (const { evidence, cause } of runtime?.evidence ?? []) {
            if (!cause) continue;
            const priority = evidence.expectedDown ? rank.degraded : evidenceRank(evidence);
            if (!service || priority > service.priority) service = { cause, priority };
        }
    }
    affectedServices.sort((a, b) => a.machineId.localeCompare(b.machineId) || a.serviceId.localeCompare(b.serviceId));
    return { aggregate, leadingCause: service?.cause ?? deploymentHealthSavedCheckCauseV1(aggregate), affectedServices };
}
