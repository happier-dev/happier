import * as React from 'react';
import { projectMachineDataFolderDisk, projectMachineResourceSummaryV1, type MachineResourceAttentionV1, type MachineResourceSummaryV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import { readMachineVitalsResourcesProjectionV1 } from '@happier-dev/protocol/machines/vitals/listMachineVitalsSummariesV1';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveServerScopedMachine, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useMachineDaemonReadIdentities, useMachineDaemonRevisionObserver } from '../useMachineDaemonReadTarget';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { EMPTY_MACHINE_RESOURCE_STATE, isMachineResourceStateStale, machineResourceStore, type MachineResourceState } from './machineResourceStore';
import type { MachineResourceKey, MachineVitalsView } from './machineRpc';
import { readMachineResourceObservation, type MachineResourceObservation, type MachineVitalsPublication } from './machineResourceAvailability';
import { readMachineMonitoringMode } from './useMachineMonitoringMode';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { readMachineEnrollmentRecovery, type MachineEnrollmentRecovery } from '../machineDaemonRpcErrors';
import type { MachineFleetPresence } from '../reachability/machineReachability';

export type MachineResourceAvailability =
    | Readonly<{ kind: 'reporting'; summary: MachineResourceSummaryV1 | null; freshness: 'live' | 'held' | 'stale';
        /** Selected by the reader, independently of the fullest-disk warning in summary.disk. */
        dataFolderDisk?: ReturnType<typeof projectMachineDataFolderDisk>;
        /** A failed watch retains values while its existing observation lifecycle recovers. */
        readStatus?: 'slow' | 'error';
        /** Canonical attention is separate from transient metric values; absence is unknown. */
        attention?: MachineResourceAttentionV1 | null }>
    | Readonly<{ kind: 'never_sampled' }>
    | Readonly<{ kind: 'monitoring_off' }>
    | Readonly<{ kind: 'unavailable'; errorCode?: string }>
    | Readonly<{ kind: 'not_reported'; reason: 'older_happier' | 'unsupported' }>
    | MachineEnrollmentRecovery;

type NonReportingAvailability = Exclude<MachineResourceAvailability, { kind: 'reporting' }>;
const NEVER_SAMPLED: NonReportingAvailability = { kind: 'never_sampled' };
const MONITORING_OFF: NonReportingAvailability = { kind: 'monitoring_off' };
const OLDER_HAPPIER: NonReportingAvailability = { kind: 'not_reported', reason: 'older_happier' };
const UNSUPPORTED: NonReportingAvailability = { kind: 'not_reported', reason: 'unsupported' };
const UNAVAILABLE: NonReportingAvailability = { kind: 'unavailable' };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readVitalsPublication(resources: unknown): MachineVitalsPublication | null {
    const vitals = isRecord(resources) ? resources.vitals : null;
    return isRecord(vitals) && (vitals.state === 'reporting' || vitals.state === 'unavailable') ? {
        state: vitals.state,
        reason: typeof vitals.reason === 'string' ? vitals.reason : null,
        since: typeof vitals.since === 'number' ? vitals.since : null,
    } : null;
}

function readNonReportingAvailability(
    state: MachineResourceState,
    monitoring: ReturnType<typeof readMachineMonitoringMode>,
    publishedRecovery: ReturnType<typeof readMachineEnrollmentRecovery>,
    observation: MachineResourceObservation,
): NonReportingAvailability | null {
    const recovery = publishedRecovery === undefined ? state.failure?.recovery : publishedRecovery;
    if (recovery) return recovery;
    if (monitoring === 'off') return MONITORING_OFF;
    if (state.status === 'not_reported') return OLDER_HAPPIER;
    if (observation.unsupported) return UNSUPPORTED;
    if (!state.summary) {
        if (state.status === 'error') return state.errorCode ? { kind: 'unavailable', errorCode: state.errorCode } : UNAVAILABLE;
        if (observation.readerFailed || state.snapshot?.reason === 'reader_failed') return UNAVAILABLE;
    }
    if (state.snapshot?.state === 'reporting' && !state.snapshot.sample) return NEVER_SAMPLED;
    return null;
}

type MachineResourceStoreFacts = Readonly<{
    hasMachine: boolean;
    monitoring: ReturnType<typeof readMachineMonitoringMode>;
    publishedRecovery: ReturnType<typeof readMachineEnrollmentRecovery>;
    available: boolean;
    observation: MachineResourceObservation;
    host: NonNullable<ReturnType<typeof readMachineVitalsResourcesProjectionV1>>['host'] | undefined;
    attention: NonNullable<ReturnType<typeof readMachineVitalsResourcesProjectionV1>>['attention'] | undefined;
}>;

/** Disk free on one chosen volume; a missing selection stays unmeasured. */
export function narrowToVolume(sample: MachineVitalsSampleV1, volumeId: string | null): MachineVitalsSampleV1 {
    if (!volumeId || !sample.disk.reported) return sample;
    const volumes = sample.disk.volumes.filter(volume => volume.id === volumeId);
    return { ...sample, disk: { ...sample.disk, homeVolumeId: volumeId, volumes } };
}

/** Row-local read of already demanded state; this hook is deliberately passive. */
export function useMachineResourceSummary(
    input: MachineResourceKey,
    diskVolumeId: string | null = null,
    reachability?: MachineFleetPresence['reachability'],
): MachineResourceAvailability | null {
    const target = useMachineDaemonReadIdentities([input])[0]!;
    const presence = useMachinePresenceSummary(target.key.serverId, reachability === undefined ? input.machineId : null);
    const serverId = target.key.serverId;
    const machineId = input.machineId;
    const viewed = target.enabled;
    const key = React.useMemo(() => ({ ...target.key, view: 'summary' as const }), [target.key]);
    const subscribe = React.useCallback((listener: () => void) => machineResourceStore.observe(key, listener), [key]);
    const getSnapshot = React.useCallback(() => target.accountMatches ? machineResourceStore.getState(key) : EMPTY_MACHINE_RESOURCE_STATE, [key, target.accountMatches]);
    const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const stale = isMachineResourceStateStale(state, Date.now());
    // Single machine-scoped subscription: never invoked on unrelated chat/session/settings/machine store writes,
    // and decoupled from live vitals ticks so `lastResources` is preserved across sample arrivals.
    const subscribeMachineFacts = React.useCallback((listener: () => void) => (
        subscribeServerScopedMachineTargets(
            storage.getState,
            [{ serverId, machineId }],
            listener,
            { includeProfileScope: true },
        )
    ), [machineId, serverId]);
    const getMachineFactsSnapshot = React.useMemo(() => {
        let lastMachine: unknown = Symbol('uninitialized');
        let lastResourceState: unknown;
        let lastResources: unknown = Symbol('uninitialized');
        let lastParsedResources: Readonly<{
            publication: MachineVitalsPublication | null;
            host: MachineResourceStoreFacts['host'];
            attention: MachineResourceStoreFacts['attention'];
        }> = { publication: null, host: undefined, attention: undefined };
        let lastFacts: MachineResourceStoreFacts | undefined;
        return (): MachineResourceStoreFacts => {
            const machine = resolveServerScopedMachine(storage.getState(), serverId, machineId);
            const resourceState = getSnapshot();
            if (lastFacts && lastMachine === machine && lastResourceState === resourceState) return lastFacts;
            lastMachine = machine;
            lastResourceState = resourceState;
            const daemonState: unknown = machine?.daemonState;
            const resources = isRecord(daemonState) ? daemonState.resources ?? null : null;
            if (lastResources !== resources) {
                lastResources = resources;
                const publication = readVitalsPublication(resources);
                const parsed = readMachineVitalsResourcesProjectionV1(resources === null ? null : { resources });
                lastParsedResources = retainDeep(lastParsedResources, {
                    publication,
                    host: parsed?.host,
                    attention: parsed?.attention,
                });
            }
            const nextFacts: MachineResourceStoreFacts = {
                hasMachine: machine !== null,
                monitoring: readMachineMonitoringMode(machine?.metadata ?? null),
                publishedRecovery: readMachineEnrollmentRecovery(machine?.operationProtocolCapabilities),
                available: lastParsedResources.publication !== null,
                // Preserve raw failure ordering privately; readers observe only its derived effect.
                observation: readMachineResourceObservation({ ...resourceState, stale }, lastParsedResources.publication),
                host: lastParsedResources.host,
                attention: lastParsedResources.attention,
            };
            lastFacts = retainDeep(lastFacts, nextFacts);
            return lastFacts;
        };
    }, [getSnapshot, machineId, serverId, stale]);
    const {
        hasMachine,
        monitoring,
        publishedRecovery,
        available,
        observation,
        host: publishedHost,
        attention: publishedAttention,
    } = React.useSyncExternalStore(subscribeMachineFacts, getMachineFactsSnapshot, getMachineFactsSnapshot);
    React.useEffect(() => {
        if (target.accountMatches) machineResourceStore.setPublishedHost(key, publishedHost);
    }, [key, publishedHost, target.accountMatches]);
    React.useEffect(() => {
        if (target.accountMatches && publishedAttention) machineResourceStore.setPublishedAttention(key, publishedAttention);
    }, [key, publishedAttention, target.accountMatches]);
    useMachineDaemonRevisionObserver(key, React.useCallback(version => {
        machineResourceStore.daemonStateChanged(key, version);
    }, [key]));
    const online = hasMachine ? (reachability ?? presence.reachability) === 'reachable' : true;
    return React.useMemo<MachineResourceAvailability | null>(() => {
        if (!target.accountMatches) return null;
        const nonReporting = readNonReportingAvailability(state, monitoring, publishedRecovery, observation);
        if (nonReporting) return nonReporting;
        // An unanswered read (including metadata hydration) establishes no support fact.
        if (!state.snapshot && !available) return null;
        const { readStatus } = observation;
        const freshness = observation.freshness === 'live' && (!viewed || !online) ? 'held' : observation.freshness;
        const attention = publishedAttention ?? state.snapshot?.attention ?? null;
        let summary = state.summary;
        if (summary && diskVolumeId && state.snapshot?.sample) {
            summary = projectMachineResourceSummaryV1({ ...state.snapshot,
                sample: narrowToVolume(state.snapshot.sample, diskVolumeId),
                ...(attention ? { attention: { ...attention, reasons: attention.reasons.filter(reason =>
                    (reason.kind !== 'disk_full' && reason.kind !== 'disk_nearly_full') || reason.volumeId === diskVolumeId) } } : {}),
            }) ?? summary;
        }
        return { kind: 'reporting', summary, dataFolderDisk: projectMachineDataFolderDisk(state.snapshot?.sample), freshness, ...(readStatus ? { readStatus } : {}), attention };
    }, [available, diskVolumeId, monitoring, observation, online, publishedAttention, publishedRecovery, state, target.accountMatches, viewed]);
}

/** A group's captions read retained viewable measurements without acquiring any resource watches. */
export function useAnyMachineResourceSummary(
    inputs: readonly MachineResourceKey[],
    matches: (summary: MachineResourceSummaryV1) => boolean,
): boolean {
    const identities = useMachineDaemonReadIdentities(inputs);
    const keys = React.useMemo(() => identities.filter(identity => identity.accountMatches)
        .map(identity => ({ ...identity.key, view: 'summary' as const })), [identities]);
    const { subscribe, read } = React.useMemo(() => {
        type Key = (typeof keys)[number];
        const includesReading = (key: Key) => {
            const state = machineResourceStore.getState(key);
            if (!state.summary || !matches(state.summary)) return false;
            const machine = resolveServerScopedMachine(storage.getState(), key.serverId, key.machineId);
            const daemonState: unknown = machine?.daemonState;
            const publication = readVitalsPublication(isRecord(daemonState) ? daemonState.resources : null);
            const { unsupported } = readMachineResourceObservation(state, publication);
            return readNonReportingAvailability(state, readMachineMonitoringMode(machine?.metadata ?? null),
                readMachineEnrollmentRecovery(machine?.operationProtocolCapabilities), unsupported) === null;
        };
        let measured: Set<Key> | undefined;
        return {
            subscribe(listener: () => void) {
                let current = new Set(keys.filter(includesReading));
                measured = current;
                const releaseFacts = subscribeServerScopedMachineTargets(storage.getState, keys, () => {
                    const previouslyMeasured = current.size > 0;
                    current = new Set(keys.filter(includesReading));
                    measured = current;
                    if (previouslyMeasured !== (current.size > 0)) listener();
                });
                // A vitals sample rechecks its Machine only. The heading updates when the group crosses zero.
                const releases = keys.map(key => machineResourceStore.observe(key, () => {
                    const previouslyMeasured = current.size > 0;
                    if (includesReading(key)) current.add(key);
                    else current.delete(key);
                    if (previouslyMeasured !== (current.size > 0)) listener();
                }));
                return () => {
                    measured = undefined;
                    releaseFacts();
                    releases.forEach(release => release());
                };
            },
            read: () => measured ? measured.size > 0 : keys.some(includesReading),
        };
    }, [keys, matches]);
    return React.useSyncExternalStore(subscribe, read, read);
}

/** A surface's retained summaries are being revalidated by the same demand owner. */
export function useMachineResourceRefreshing(inputs: readonly MachineResourceKey[], view: MachineVitalsView = 'summary'): boolean {
    const identities = useMachineDaemonReadIdentities(inputs);
    const keys = React.useMemo(() => identities.filter(identity => identity.accountMatches)
        .map(identity => ({ ...identity.key, view })), [identities, view]);
    const { subscribe, read } = React.useMemo(() => {
        type Key = (typeof keys)[number];
        let refreshing: Set<Key> | undefined;
        return {
            subscribe(listener: () => void) {
                const retained = new Set<Key>();
                const releases = keys.map(key => {
                    let stopSummary: (() => void) | undefined;
                    const update = () => {
                        const wasRefreshing = retained.size > 0;
                        if (stopSummary && machineResourceStore.getState(key).summary !== null) retained.add(key);
                        else retained.delete(key);
                        if (refreshing && wasRefreshing !== (retained.size > 0)) listener();
                    };
                    const onRefresh = () => {
                        // Only an active refresh can change this flag when a sample first arrives or the summary clears.
                        if (machineResourceStore.isRefreshing(key)) {
                            stopSummary ??= machineResourceStore.observe(key, update);
                        } else {
                            stopSummary?.();
                            stopSummary = undefined;
                        }
                        update();
                    };
                    const stopRefresh = machineResourceStore.observeRefreshing(key, onRefresh);
                    onRefresh();
                    return () => { stopRefresh(); stopSummary?.(); };
                });
                refreshing = retained;
                return () => {
                    refreshing = undefined;
                    for (const release of releases) release();
                };
            },
            read: () => refreshing ? refreshing.size > 0 : keys.some(key =>
                machineResourceStore.isRefreshing(key) && machineResourceStore.getState(key).summary !== null),
        };
    }, [keys]);
    return React.useSyncExternalStore(subscribe, read, read);
}
