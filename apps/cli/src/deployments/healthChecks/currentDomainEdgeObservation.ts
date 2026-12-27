import { isDeepStrictEqual } from 'node:util';
import type { DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentDomainProbeVantageV1, isProductionPrivateProbeUnknownV1, type DeploymentHealthObservationV1 } from '@happier-dev/deployments';
import type { DeploymentDomainHeaderV1, PluginMachineMaterializationRefV1 } from '@happier-dev/protocol';
import type { HealthCheckDefinitionV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readHealthCheckTransitionV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { SavedDomainMemberResult, SavedDomainObservationResult } from './savedHealthChecks';
import type { DeploymentCurrentDomainObservationV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';

type MemberEntry = Readonly<{
    origin: SavedDomainMemberResult['origin']; consecutiveFailures: number; observation: DeploymentHealthObservationV1;
}>;
type Entry = Readonly<{ environmentId: string; targetLinkId: string; sourceInstanceId: string; checkId: string; requesterAccountId?: string;
    caller: PluginMachineMaterializationRefV1; occurrenceId: string; check: HealthCheckDefinitionV1;
    domainId: string; domainRevision: number; targetLinkRevision: number; observerMachineId: string; observation: DeploymentHealthObservationV1 | null;
    members: readonly MemberEntry[]; protection: DeploymentEnvironmentHeaderV1['protection'];
    domainObservation: DeploymentCurrentDomainObservationV1 | null; tlsKind?: 'custom' | 'managed' }>;
type DomainEntry = Entry & Readonly<{ domainObservation: DeploymentCurrentDomainObservationV1 }>;
type EdgeEntry = DomainEntry & Readonly<{ observation: DeploymentHealthObservationV1 }>;
type Scope = Readonly<{ environmentId: string; targetLinkId: string; domainIds?: readonly string[] }>;
type Listener = Readonly<{ callback: () => void; scope: Scope }>;
type ObservationScope = Readonly<{ environmentId: string; targetLinkId: string; entries: Map<string, Entry> }>;
const scopeKey = (environmentId: string, targetLinkId: string) => JSON.stringify([environmentId, targetLinkId]);
const statusRank = { up: 0, degraded: 1, unknown: 2, down: 3 } as const;

/** Runtime-only current facts from the incumbent saved-check observer, never its transition cursor. */
export function createCurrentDomainEdgeObservation() {
    const scopes = new Map<string, ObservationScope>();
    const listeners = new Set<Listener>();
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
    const selectProof = (scope: ObservationScope | undefined): EdgeEntry | null => {
        if (!scope) return null;
        let selected: EdgeEntry | null = null;
        for (const entry of scope.entries.values()) {
            if (!isEdgeEntry(entry)) continue;
            if (!selected || statusRank[entry.observation.status] > statusRank[selected.observation.status]) selected = entry;
        }
        return selected;
    };
    const readProof = (environmentId: string, targetLinkId: string) => selectProof(scopes.get(scopeKey(environmentId, targetLinkId)));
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
            const { observedAt: _observedAt, latencyMs: _latencyMs, certificateRenewal, ...result } = entry.domainObservation.result;
            const renewal = certificateRenewal?.kind === 'observed' ? {
                kind: certificateRenewal.kind, lastAttemptAt: certificateRenewal.lastAttemptAt,
                failureCode: certificateRenewal.failureCode, currentLeaf: certificateRenewal.currentLeaf,
            } : certificateRenewal;
            return { ...entry.domainObservation, result: { ...result, certificateRenewal: renewal }, tlsKind: entry.tlsKind };
        };
        return isDeepStrictEqual(semantic(before), semantic(after));
    };
    const remove = (matchingScopes: Iterable<ObservationScope>, matches: (entry: Entry, identity: string) => boolean) => {
        const changes: Array<{ scope: ObservationScope; edge: EdgeEntry | null; membersChanged: boolean; domainIds: Set<string> }> = [];
        for (const scope of matchingScopes) {
            let change: (typeof changes)[number] | undefined;
            for (const [identity, entry] of scope.entries) {
                if (!matches(entry, identity)) continue;
                change ??= { scope, edge: selectProof(scope), membersChanged: false, domainIds: new Set() };
                change.domainIds.add(entry.domainId);
                change.membersChanged ||= entry.members.length > 0;
                scope.entries.delete(identity);
            }
            if (change) changes.push(change);
            if (scope.entries.size === 0) scopes.delete(scopeKey(scope.environmentId, scope.targetLinkId));
        }
        for (const { scope, edge, membersChanged, domainIds } of changes) {
            emit(scope.environmentId, scope.targetLinkId, !sameCurrent(edge, readProof(scope.environmentId, scope.targetLinkId)), [...domainIds], membersChanged);
        }
    };
    return Object.freeze({
        publish(input: Readonly<{ sourceInstanceId: string; checkId: string; kind: 'http' | 'certificate';
            requesterAccountId?: string; caller: PluginMachineMaterializationRefV1; occurrenceId: string; check: HealthCheckDefinitionV1;
            environment: DeploymentEnvironmentHeaderV1; targetLink: DeploymentTargetLinkHeaderV1;
            domain: DeploymentDomainHeaderV1; observer: Readonly<{ machineId: string }>;
            tlsKind?: 'custom' | 'managed' }> & SavedDomainObservationResult) {
            const environment = input.environment;
            const targetLinkId = input.targetLink.id;
            const selectedScope = scopeKey(environment.id, targetLinkId);
            const scope = scopes.get(selectedScope);
            // Two people can watch one Domain; each keeps their own count and proof.
            const identity = JSON.stringify([input.requesterAccountId ?? null, input.sourceInstanceId, input.checkId]);
            const previous = scope?.entries.get(identity);
            // A private read may settle after the public reply and its Environment projection are gone.
            if (input.expectedPublicResult && previous?.domainObservation?.result !== input.expectedPublicResult) return;
            const edgeMachineId = environment.ingress?.kind === 'edgeCaddy' ? environment.ingress.edgeMachineId : null;
            const valid = environment.controllerMachineId === input.observer.machineId
                && environment.runtimeTargetLinkId === input.targetLink.id
                && input.domain.targetLinkId === input.targetLink.id;
            if (!valid) {
                if (scope) remove([scope], (_entry, candidate) => candidate === identity);
                return;
            }
            const vantage = deploymentDomainProbeVantageV1(environment, input.targetLink, input.observer.machineId);
            const previousCurrent = previous && previous.occurrenceId === input.occurrenceId
                && arePluginMachineMaterializationRefsEqual(previous.caller, input.caller)
                && isDeepStrictEqual(previous.check, input.check)
                && previous.protection === environment.protection && previous.domainRevision === input.domain.revision
                && previous.targetLinkRevision === input.targetLink.revision
                && previous.observerMachineId === input.observer.machineId ? previous : undefined;
            const observation: DeploymentHealthObservationV1 | null = !input.result ? previousCurrent?.observation ?? null
                : input.kind === 'http'
                && input.check.binding.kind === 'environmentHealth' && vantage === 'outside' && edgeMachineId ? {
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
                sourceInstanceId: input.sourceInstanceId, checkId: input.checkId, requesterAccountId: input.requesterAccountId,
                caller: input.caller, occurrenceId: input.occurrenceId, check: input.check,
                domainId: input.domain.id,
                domainRevision: input.domain.revision, targetLinkRevision: input.targetLink.revision,
                observerMachineId: input.observer.machineId, observation, members: [...members.values()],
                protection: environment.protection,
                domainObservation: input.result ? { domainId: input.domain.id, domainRevision: input.domain.revision,
                    targetLinkRevision: input.targetLink.revision, kind: input.kind,
                    observerMachineId: input.observer.machineId, vantage, result: input.result } : previousCurrent?.domainObservation ?? null,
                ...(input.tlsKind === undefined ? {} : { tlsKind: input.tlsKind }) };
            const domainChanged = !sameDomain(previous, next);
            const before = selectProof(scope);
            const activeScope = scope ?? { environmentId: environment.id, targetLinkId, entries: new Map<string, Entry>() };
            activeScope.entries.set(identity, next);
            if (!scope) scopes.set(selectedScope, activeScope);
            emit(environment.id, targetLinkId, !sameCurrent(before, selectProof(activeScope)),
                domainChanged ? [input.domain.id] : [], !sameMembers(previous?.members ?? [], next.members));
        },
        readProof,
        readDomainProofs(environmentId: string, targetLinkId: string, domainIds?: readonly string[],
            source?: Readonly<{ sourceInstanceId: string; observerMachineId: string; checks: readonly HealthCheckDefinitionV1[] }>): readonly DomainEntry[] {
            const scope = scopes.get(scopeKey(environmentId, targetLinkId));
            if (!scope) return [];
            return [...scope.entries.values()].filter(isDomainEntry).filter(entry => (!domainIds || domainIds.includes(entry.domainId))
                && (!source || entry.sourceInstanceId === source.sourceInstanceId
                    && entry.domainObservation.observerMachineId === source.observerMachineId
                    && source.checks.some(check => check.checkId === entry.checkId && isDeepStrictEqual(check, entry.check))));
        },
        read(environmentId: string, targetLinkId: string): DeploymentHealthObservationV1 | null {
            return readProof(environmentId, targetLinkId)?.observation ?? null;
        },
        readAggregateObservations(environmentId: string, targetLinkId: string): readonly DeploymentHealthObservationV1[] {
            const scope = scopes.get(scopeKey(environmentId, targetLinkId));
            if (!scope) return [];
            const edge = selectProof(scope);
            const observations = edge ? [edge.observation] : [];
            for (const entry of scope.entries.values()) {
                for (const member of entry.members) observations.push(member.observation);
            }
            return observations;
        },
        withdraw(environmentId: string, targetLinkId?: string) {
            if (targetLinkId !== undefined) {
                const scope = scopes.get(scopeKey(environmentId, targetLinkId));
                if (scope) remove([scope], () => true);
            } else {
                remove([...scopes.values()].filter(scope => scope.environmentId === environmentId), () => true);
            }
        },
        withdrawDomain(environmentId: string, domainId: string) {
            remove([...scopes.values()].filter(scope => scope.environmentId === environmentId), entry => entry.domainId === domainId);
        },
        reconcile(isCurrent: (entry: Entry) => boolean) {
            remove(scopes.values(), entry => !isCurrent(entry));
        },
        subscribe(callback: () => void, scope: Scope) {
            const listener = { callback, scope };
            listeners.add(listener);
            return { dispose() { listeners.delete(listener); } };
        },
        dispose() { remove(scopes.values(), () => true); listeners.clear(); },
    });
}

export type CurrentDomainEdgeObservation = ReturnType<typeof createCurrentDomainEdgeObservation>;
