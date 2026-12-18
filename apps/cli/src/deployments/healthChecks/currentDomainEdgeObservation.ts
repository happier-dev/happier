import { isDeepStrictEqual } from 'node:util';
import type { DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentDomainProbeVantageV1, isProductionPrivateProbeUnknownV1, type DeploymentHealthObservationV1 } from '@happier-dev/deployments';
import type { DeploymentDomainHeaderV1, PluginMachineMaterializationRefV1 } from '@happier-dev/protocol';
import type { HealthCheckDefinitionV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readHealthCheckTransitionV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { SavedDomainMemberResult, SavedDomainObservationResult } from './savedHealthChecks';
import type { DeploymentCurrentDomainObservationV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';

type MemberEntry = Readonly<{
    origin: SavedDomainMemberResult['origin']; consecutiveFailures: number; observation: DeploymentHealthObservationV1;
}>;
type Entry = Readonly<{ environmentId: string; targetLinkId: string; sourceInstanceId: string; checkId: string;
    caller: PluginMachineMaterializationRefV1; occurrenceId: string; check: HealthCheckDefinitionV1;
    domainId: string; domainRevision: number; targetLinkRevision: number; observerMachineId: string; observation: DeploymentHealthObservationV1 | null;
    members: readonly MemberEntry[]; sourceRevision: string; protection: DeploymentEnvironmentHeaderV1['protection'];
    domainObservation: DeploymentCurrentDomainObservationV1 | null; tlsKind?: 'custom' | 'managed' }>;
type DomainEntry = Entry & Readonly<{ domainObservation: DeploymentCurrentDomainObservationV1 }>;
type EdgeEntry = DomainEntry & Readonly<{ observation: DeploymentHealthObservationV1 }>;
type Scope = Readonly<{ environmentId: string; targetLinkId: string; domainIds?: readonly string[] }>;
type Listener = Readonly<{ callback: () => void; scope: Scope }>;
const statusRank = { up: 0, degraded: 1, unknown: 2, down: 3 } as const;

/** Runtime-only current facts from the incumbent saved-check observer, never its transition cursor. */
export function createCurrentDomainEdgeObservation() {
    const entries = new Map<string, Entry>();
    const listeners = new Set<Listener>();
    const key = (environmentId: string, targetLinkId: string, sourceInstanceId: string, checkId: string) =>
        JSON.stringify([environmentId, targetLinkId, sourceInstanceId, checkId]);
    const emit = (environmentId: string, targetLinkId: string, edgeChanged: boolean, domainIds: readonly string[], memberChanged: boolean) => {
        if (!edgeChanged && !memberChanged && !domainIds.length) return;
        for (const { callback, scope } of listeners) {
            if (scope.environmentId !== environmentId || scope.targetLinkId !== targetLinkId) continue;
            const selectedDomains = scope.domainIds;
            if (edgeChanged || (selectedDomains === undefined
                ? memberChanged : domainIds.some(id => selectedDomains.includes(id)))) callback();
        }
    };
    const isDomainEntry = (entry: Entry): entry is DomainEntry => entry.domainObservation !== null;
    const isEdgeEntry = (entry: Entry): entry is EdgeEntry => isDomainEntry(entry) && entry.observation !== null;
    const readProof = (environmentId: string, targetLinkId: string): EdgeEntry | null => {
        let selected: EdgeEntry | null = null;
        for (const entry of entries.values()) {
            if (!isEdgeEntry(entry)) continue;
            const candidate = entry.observation;
            if (candidate.environmentId !== environmentId || candidate.targetLinkId !== targetLinkId) continue;
            if (!selected || statusRank[candidate.status] > statusRank[selected.observation.status]) selected = entry;
        }
        return selected;
    };
    const sameCurrent = (before: EdgeEntry | null, after: EdgeEntry | null) => {
        const a = before?.observation;
        const b = after?.observation;
        return a === b || a !== undefined && b !== undefined && a.status === b.status
            && a.machineId === b.machineId && a.targetLinkRevision === b.targetLinkRevision
            && a.source.kind === 'domain' && b.source.kind === 'domain'
            && a.source.observerMachineId === b.source.observerMachineId;
    };
    const sameMembers = (before: readonly MemberEntry[], after: readonly MemberEntry[]) => {
        const semantic = ({ observation }: MemberEntry) => {
            const { observedAtMs: _observedAtMs, latencyMs: _latencyMs, ...value } = observation;
            return value;
        };
        return isDeepStrictEqual(before.map(semantic), after.map(semantic));
    };
    const sameDomain = (before: Entry | undefined, after: Entry) => {
        const semantic = (entry: Entry | undefined) => {
            if (!entry?.domainObservation) return null;
            const { observedAt: _observedAt, latencyMs: _latencyMs, ...result } = entry.domainObservation.result;
            return { ...entry.domainObservation, result, tlsKind: entry.tlsKind };
        };
        return isDeepStrictEqual(semantic(before), semantic(after));
    };
    const remove = (matches: (entry: Entry, identity: string) => boolean) => {
        const changed = new Map<string, { environmentId: string; targetLinkId: string;
            edge: EdgeEntry | null; membersChanged: boolean; domainIds: Set<string> }>();
        for (const [identity, entry] of entries) {
            if (!matches(entry, identity)) continue;
            const groupKey = JSON.stringify([entry.environmentId, entry.targetLinkId]);
            let group = changed.get(groupKey);
            if (!group) {
                group = { environmentId: entry.environmentId, targetLinkId: entry.targetLinkId,
                    edge: readProof(entry.environmentId, entry.targetLinkId), membersChanged: false, domainIds: new Set() };
                changed.set(groupKey, group);
            }
            group.domainIds.add(entry.domainId);
            group.membersChanged ||= entry.members.length > 0;
            entries.delete(identity);
        }
        for (const group of changed.values()) emit(group.environmentId, group.targetLinkId,
            !sameCurrent(group.edge, readProof(group.environmentId, group.targetLinkId)), [...group.domainIds], group.membersChanged);
    };
    return Object.freeze({
        publish(input: Readonly<{ sourceInstanceId: string; sourceRevision: string; checkId: string; kind: 'http' | 'certificate';
            caller: PluginMachineMaterializationRefV1; occurrenceId: string; check: HealthCheckDefinitionV1;
            environment: DeploymentEnvironmentHeaderV1; targetLink: DeploymentTargetLinkHeaderV1;
            domain: DeploymentDomainHeaderV1; observer: Readonly<{ machineId: string }>;
            tlsKind?: 'custom' | 'managed' }> & SavedDomainObservationResult) {
            const environment = input.environment;
            const identity = key(environment.id, input.targetLink.id, input.sourceInstanceId, input.checkId);
            const previous = entries.get(identity);
            // A private read may settle after the public reply and its Environment projection are gone.
            if (input.expectedPublicResult && previous?.domainObservation?.result !== input.expectedPublicResult) return;
            const before = readProof(environment.id, input.targetLink.id);
            const edgeMachineId = environment.ingress?.kind === 'edgeCaddy' ? environment.ingress.edgeMachineId : null;
            const valid = environment.controllerMachineId === input.observer.machineId
                && environment.runtimeTargetLinkId === input.targetLink.id
                && input.domain.targetLinkId === input.targetLink.id;
            if (!valid) {
                remove((_entry, candidate) => candidate === identity);
                return;
            }
            const vantage = deploymentDomainProbeVantageV1(environment, input.targetLink, input.observer.machineId);
            const previousCurrent = previous && previous.sourceRevision === input.sourceRevision
                && previous.protection === environment.protection && previous.domainRevision === input.domain.revision
                && previous.targetLinkRevision === input.targetLink.revision
                && previous.observerMachineId === input.observer.machineId ? previous : undefined;
            const observation: DeploymentHealthObservationV1 | null = !input.result ? previousCurrent?.observation ?? null
                : input.kind === 'http'
                && vantage === 'outside' && edgeMachineId ? {
                environmentId: environment.id, targetLinkId: input.targetLink.id,
                targetLinkRevision: input.targetLink.revision, machineId: edgeMachineId,
                installationId: input.targetLink.members.find(member => member.state === 'active' && member.machineId === edgeMachineId)?.installationId,
                role: 'edge', source: { kind: 'domain', observerMachineId: input.observer.machineId },
                status: input.result.status, observedAtMs: input.result.observedAt,
                ...(input.result.latencyMs === undefined ? {} : { latencyMs: input.result.latencyMs }),
            } : null;
            const members = new Map(previousCurrent?.members.map(member => [member.observation.machineId, member]));
            if (input.memberResult) {
                const { machineId, installationId, serviceId, origin, result } = input.memberResult;
                const prior = members.get(machineId);
                const incumbent = prior?.observation.installationId === installationId && isDeepStrictEqual(prior.origin, origin)
                    ? prior : undefined;
                const productionUnknown = isProductionPrivateProbeUnknownV1(environment.protection, result.status, result.cause?.reason);
                const status = productionUnknown ? 'down' : result.status;
                const transition = readHealthCheckTransitionV1({ status, previousStatus: incumbent?.observation.status,
                    consecutiveFailures: incumbent?.consecutiveFailures ?? 0, threshold: input.check.consecutiveFailuresBeforeAlerting });
                const effective = transition.settled || (result.status === 'unknown' && !productionUnknown)
                    ? { status: result.status, reason: result.cause?.reason } : incumbent?.observation
                        ?? { status: 'unknown' as const, reason: 'failure_threshold_pending' };
                members.set(machineId, { origin, consecutiveFailures: transition.consecutiveFailures, observation: {
                    environmentId: environment.id, targetLinkId: input.targetLink.id, targetLinkRevision: input.targetLink.revision,
                    machineId, installationId, role: 'runtime', source: { kind: 'privateProbe', fallbackDisabled: true, serviceId },
                    status: effective.status, reason: effective.reason, observedAtMs: result.observedAt,
                } });
            }
            const next: Entry = { environmentId: environment.id, targetLinkId: input.targetLink.id,
                sourceInstanceId: input.sourceInstanceId, checkId: input.checkId,
                caller: input.caller, occurrenceId: input.occurrenceId, check: input.check,
                domainId: input.domain.id,
                domainRevision: input.domain.revision, targetLinkRevision: input.targetLink.revision,
                observerMachineId: input.observer.machineId, observation, members: [...members.values()],
                sourceRevision: input.sourceRevision,
                protection: environment.protection,
                domainObservation: input.result ? { domainId: input.domain.id, domainRevision: input.domain.revision,
                    targetLinkRevision: input.targetLink.revision, kind: input.kind,
                    observerMachineId: input.observer.machineId, vantage, result: input.result } : previousCurrent?.domainObservation ?? null,
                ...(input.tlsKind === undefined ? {} : { tlsKind: input.tlsKind }) };
            const domainChanged = !sameDomain(previous, next);
            entries.set(identity, next);
            emit(environment.id, input.targetLink.id, !sameCurrent(before, readProof(environment.id, input.targetLink.id)),
                domainChanged ? [input.domain.id] : [], !sameMembers(previous?.members ?? [], next.members));
        },
        readProof,
        readDomainProofs(environmentId: string, targetLinkId: string, domainIds?: readonly string[],
            source?: Readonly<{ sourceInstanceId: string; observerMachineId: string; checks: readonly HealthCheckDefinitionV1[] }>): readonly DomainEntry[] {
            return [...entries.values()].filter(isDomainEntry).filter(entry => entry.environmentId === environmentId
                && entry.targetLinkId === targetLinkId && (!domainIds || domainIds.includes(entry.domainId))
                && (!source || entry.sourceInstanceId === source.sourceInstanceId
                    && entry.domainObservation.observerMachineId === source.observerMachineId
                    && source.checks.some(check => check.checkId === entry.checkId && isDeepStrictEqual(check, entry.check))));
        },
        read(environmentId: string, targetLinkId: string): DeploymentHealthObservationV1 | null {
            return readProof(environmentId, targetLinkId)?.observation ?? null;
        },
        readAggregateObservations(environmentId: string, targetLinkId: string): readonly DeploymentHealthObservationV1[] {
            const edge = readProof(environmentId, targetLinkId);
            const observations = edge ? [edge.observation] : [];
            for (const entry of entries.values()) {
                if (entry.environmentId === environmentId && entry.targetLinkId === targetLinkId) {
                    for (const member of entry.members) observations.push(member.observation);
                }
            }
            return observations;
        },
        withdraw(environmentId: string, targetLinkId?: string) {
            remove(entry => entry.environmentId === environmentId && (!targetLinkId || entry.targetLinkId === targetLinkId));
        },
        withdrawDomain(environmentId: string, domainId: string) {
            remove(entry => entry.environmentId === environmentId && entry.domainId === domainId);
        },
        reconcile(isCurrent: (entry: Entry) => boolean) {
            remove(entry => !isCurrent(entry));
        },
        subscribe(callback: () => void, scope: Scope) {
            const listener = { callback, scope };
            listeners.add(listener);
            return { dispose() { listeners.delete(listener); } };
        },
        dispose() { remove(() => true); listeners.clear(); },
    });
}

export type CurrentDomainEdgeObservation = ReturnType<typeof createCurrentDomainEdgeObservation>;
