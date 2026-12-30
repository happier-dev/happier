import type { MachineCollectionSection } from '@/components/settings/machines/collection/machineCollectionModel';
import * as React from 'react';

import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import { createActivitySourceAddressTable } from '@/activity/source/activitySourceSessionAddresses';
import {
    forEachActivitySummaryCandidate, isActivityCandidateAwaitingPerson, readActivityCandidateWorkingBoundaryMs, readActivitySummaryCandidateNextBoundaryMs,
} from '@/activity/source/buildActivityOverviewFromSource';
import {
    useSharedActivitySourceProjection,
    type ActivitySourceProjector,
} from '@/activity/source/sharedActivitySourceProjection';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    resolveDisplayMachineIdForSessionFromState,
    type SessionMachineTargetState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

export type MachineWorkingTarget = Readonly<{ serverId: string; machineId: string }>;

/** A machine within its Home: the same machine id on two Homes is two machines. */
export function machineWorkingKey(target: MachineWorkingTarget): string {
    const homeId = resolveServerProfileScopeIdForIdentifier(target.serverId);
    return `${homeId}\u0000${target.machineId}`;
}

export type MachineWorkingCounts = Readonly<{
    /** Sessions working right now on each machine, by {@link machineWorkingKey}; absent = none. */
    byMachine: ReadonlyMap<string, number>;
    /** Every working session that names a machine. */
    total: number;
}>;

type MachineSessionCounts = MachineWorkingCounts & Readonly<{
    /** False until the Activity owner has its first complete answer: until then an absent count is unknown, not none. */
    settled: boolean;
    /** Sessions waiting for the person on each machine, by {@link machineWorkingKey}; absent = none. */
    needsYouByMachine: ReadonlyMap<string, number>;
}>;

/**
 * Sessions working on each machine (MPG-27): the Activity summary's own walk and its own "working"
 * reason (`reasons.isThinking`), grouped by the machine the session shows it runs on. It is a second
 * projection of the one classifier, never a second definition of working.
 */
export function buildMachineWorkingCounts(params: Readonly<{
    source: ActivityAttentionSource;
    nowMs: number;
    /** The store state the session's machine is resolved against (the machine page's same owner). */
    state: SessionMachineTargetState;
    includeWarmSourceWhenNotReady?: boolean;
}>): MachineWorkingCounts {
    const byMachine = new Map<string, number>();
    let total = 0;
    forEachActivitySummaryCandidate(params, ({ entry, candidate }) => {
        if (!candidate.reasons.isThinking) return;
        const machineId = resolveDisplayMachineIdForSessionFromState({
            state: params.state,
            serverId: entry.address.serverId,
            sessionId: entry.address.sessionId,
            metadata: readSessionOwnerMetadataView(entry.session),
        });
        if (!machineId) return;
        const key = machineWorkingKey({ serverId: entry.address.serverId, machineId });
        byMachine.set(key, (byMachine.get(key) ?? 0) + 1);
        total += 1;
    });
    return { byMachine, total };
}

const EMPTY_COUNTS: MachineSessionCounts = Object.freeze({ settled: false, byMachine: new Map(), needsYouByMachine: new Map(), total: 0 });

/** The open surface's one projection; rows read their own number from it. */
type MachineWorkingCountsStore = Readonly<{
    current: () => MachineSessionCounts;
    publish: (next: MachineSessionCounts) => void;
    notify: () => void;
    subscribe: (listener: () => void) => () => void;
    retainReader: () => () => void;
    observeDemand: (listener: (demanded: boolean) => void) => () => void;
}>;

function createMachineWorkingCountsStore(): MachineWorkingCountsStore {
    let counts = EMPTY_COUNTS;
    let readers = 0;
    let onDemand: ((demanded: boolean) => void) | undefined;
    const listeners = new Set<() => void>();
    return {
        current: () => counts,
        publish: (next) => { counts = next; },
        notify: () => { for (const listener of listeners) listener(); },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        retainReader: () => {
            readers += 1;
            if (readers === 1) onDemand?.(true);
            return () => {
                readers -= 1;
                if (readers === 0) onDemand?.(false);
            };
        },
        observeDemand: listener => {
            onDemand = listener;
            listener(readers > 0);
            return () => { onDemand = undefined; };
        },
    };
}

const MachineWorkingCountsContext = React.createContext<MachineWorkingCountsStore | null>(null);

/**
 * Mounted by an open machine surface (the Machine page, rail popover, or All machines): it computes the per-machine
 * working counts once per Activity source change, and each row subscribes to its own number, so a
 * session update on one machine re-renders only that machine's row. Closed surfaces mount nothing.
 * The first presented reader starts the Activity subscription and the last stops it. A Session change
 * renders the source leaf and the readers whose number moved. Hidden surfaces keep their last counts
 * until they are presented again, when the source reads the current counts once.
 */
export function MachineWorkingCountsProvider(props: Readonly<{ children: React.ReactNode }>) {
    const presented = useLayoutPresentationActive();
    const [store] = React.useState(createMachineWorkingCountsStore);
    return (
        <MachineWorkingCountsContext.Provider value={store}>
            {presented ? <MachineWorkingCountsDemand store={store} /> : null}
            {props.children}
        </MachineWorkingCountsContext.Provider>
    );
}

function MachineWorkingCountsDemand({ store }: Readonly<{ store: MachineWorkingCountsStore }>) {
    const [demanded, setDemanded] = React.useState(false);
    React.useLayoutEffect(() => store.observeDemand(setDemanded), [store]);
    return demanded ? <MachineWorkingCountsSource store={store} /> : null;
}

type WorkingSessionFact = Readonly<{
    machineKey: string;
    working: boolean;
    needsYou: boolean;
    nextExpiryAtMs: number | null;
}>;

type ProjectedMachineWorkingCounts = MachineSessionCounts & Readonly<{
    nextAttentionBoundaryMs: number | null;
}>;

function areWorkingSessionFactsEqual(left: WorkingSessionFact, right: WorkingSessionFact): boolean {
    return left.machineKey === right.machineKey && left.nextExpiryAtMs === right.nextExpiryAtMs
        && left.working === right.working && left.needsYou === right.needsYou;
}

function areCountsEqual(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean {
    if (left.size !== right.size) return false;
    for (const [key, count] of left) if (right.get(key) !== count) return false;
    return true;
}

function countAt(counts: Map<string, number>, key: string, step: 1 | -1): void {
    const count = (counts.get(key) ?? 0) + step;
    if (count > 0) counts.set(key, count);
    else counts.delete(key);
}

function retainMachineWorkingCounts(
    previous: ProjectedMachineWorkingCounts | undefined,
    next: ProjectedMachineWorkingCounts,
): ProjectedMachineWorkingCounts {
    if (
        previous
        && previous.settled === next.settled
        && previous.total === next.total
        && previous.nextAttentionBoundaryMs === next.nextAttentionBoundaryMs
        && areCountsEqual(previous.byMachine, next.byMachine)
        && areCountsEqual(previous.needsYouByMachine, next.needsYouByMachine)
    ) return previous;
    return next;
}

/**
 * Per-address incremental projector for the working and needs-you counts per machine: a single Session update
 * reclassifies only the changed address(es) via the canonical Activity summary walk rather than
 * rescanning the entire Session corpus or projecting audience details for every Session.
 */
function createMachineWorkingCountsProjector(): ActivitySourceProjector<ProjectedMachineWorkingCounts> {
    const byMachine = new Map<string, number>();
    const needsYouByMachine = new Map<string, number>();
    let total = 0;
    let boundary: { ms: number | null; holders: number } = { ms: null, holders: 0 };
    let boundaryStale = false;
    let nowMs = Date.now();
    let currentState: SessionMachineTargetState = {};
    const table = createActivitySourceAddressTable<WorkingSessionFact>({
        includeWarmSourceWhenNotReady: true,
        classify: (source, addresses) => {
            const facts = new Map<string, WorkingSessionFact>();
            forEachActivitySummaryCandidate(
                { source, nowMs, includeWarmSourceWhenNotReady: true, addresses },
                (visited) => {
                    const { entry, candidate } = visited;
                    const working = candidate.reasons.isThinking;
                    const needsYou = isActivityCandidateAwaitingPerson(candidate);
                    if (!working && !needsYou) return;
                    const machineId = resolveDisplayMachineIdForSessionFromState({
                        state: currentState,
                        serverId: entry.address.serverId,
                        sessionId: entry.address.sessionId,
                        metadata: readSessionOwnerMetadataView(entry.session),
                    });
                    if (!machineId) return;
                    facts.set(sessionAddressKey(entry.address), {
                        machineKey: machineWorkingKey({ serverId: entry.address.serverId, machineId }),
                        working,
                        needsYou,
                        nextExpiryAtMs: needsYou ? readActivitySummaryCandidateNextBoundaryMs(visited, nowMs)
                            : readActivityCandidateWorkingBoundaryMs(candidate, nowMs),
                    });
                },
            );
            return facts;
        },
        isSame: areWorkingSessionFactsEqual,
        onChange: (_key, previous, next) => {
            if (previous) {
                if (previous.needsYou) countAt(needsYouByMachine, previous.machineKey, -1);
                if (previous.working) {
                    countAt(byMachine, previous.machineKey, -1);
                    total -= 1;
                }
                if (previous.nextExpiryAtMs !== null && previous.nextExpiryAtMs === boundary.ms) {
                    boundary.holders -= 1;
                    if (boundary.holders === 0) boundaryStale = true;
                }
            }
            if (next) {
                if (next.needsYou) countAt(needsYouByMachine, next.machineKey, 1);
                if (next.working) {
                    countAt(byMachine, next.machineKey, 1);
                    total += 1;
                }
                const ms = next.nextExpiryAtMs;
                if (ms !== null && !boundaryStale) {
                    if (boundary.ms === null || ms < boundary.ms) boundary = { ms, holders: 1 };
                    else if (ms === boundary.ms) boundary.holders += 1;
                }
            }
        },
    });
    let published: ProjectedMachineWorkingCounts | undefined;
    return {
        machineTargetServerId: null,
        project: ({ source, nowMs: projectedAtMs, state }) => {
            nowMs = projectedAtMs;
            currentState = state as SessionMachineTargetState;
            const changed = table.update(source, state);
            if (boundaryStale) {
                boundaryStale = false;
                boundary = { ms: null, holders: 0 };
                for (const fact of table.entries().values()) {
                    const ms = fact.nextExpiryAtMs;
                    if (ms === null) continue;
                    if (boundary.ms === null || ms < boundary.ms) boundary = { ms, holders: 1 };
                    else if (ms === boundary.ms) boundary.holders += 1;
                }
            }
            if (published && !changed && published.nextAttentionBoundaryMs === boundary.ms && published.settled === source.isDataReady) return published;
            published = { settled: source.isDataReady, byMachine: new Map(byMachine), needsYouByMachine: new Map(needsYouByMachine), total, nextAttentionBoundaryMs: boundary.ms };
            return published;
        },
        observeUnchangedSource: state => table.observeUnchangedSource(state),
    };
}

/** The provider's one Activity reader; it renders before the rows when both update together. */
function MachineWorkingCountsSource(props: Readonly<{ store: MachineWorkingCountsStore }>): null {
    const counts = useSharedActivitySourceProjection(
        createMachineWorkingCountsProjector,
        retainMachineWorkingCounts,
        { changeDetection: 'identity' },
    );
    usePublishedMachineWorkingCounts(props.store, counts);
    return null;
}

/** Rows rendered in this pass read the new counts; rows that did not re-render hear about it in the layout effect. */
function usePublishedMachineWorkingCounts(store: MachineWorkingCountsStore, counts: MachineSessionCounts): void {
    store.publish(counts);
    React.useLayoutEffect(() => store.notify(), [counts, store]);
}

function useMachineWorkingCountsReader(presented: boolean): MachineWorkingCountsStore {
    const store = React.useContext(MachineWorkingCountsContext);
    if (!store) throw new Error('Machine working counts are read inside MachineWorkingCountsProvider');
    // Register before paint so the first reader can receive current counts in the same visible commit.
    React.useLayoutEffect(() => presented ? store.retainReader() : undefined, [presented, store]);
    return store;
}

/** Sessions working on one machine right now (row-local: other machines' changes do not render it). */
export function useMachineWorkingCount(target: MachineWorkingTarget, presented = true): number {
    return useMachineSessionCount('byMachine', target, presented);
}

/** Sessions waiting for the person on one machine, in the Activity summary's own sense of needing you. */
export function useMachineNeedsYouCount(target: MachineWorkingTarget, presented = true): number {
    return useMachineSessionCount('needsYouByMachine', target, presented);
}

/** Whether the Activity owner has answered yet, so an absent count means none. */
export function useMachineWorkSettled(presented = true): boolean {
    const store = useMachineWorkingCountsReader(presented);
    const read = React.useCallback(() => store.current().settled, [store]);
    return React.useSyncExternalStore(presented ? store.subscribe : subscribeInactive, read, read);
}

function useMachineSessionCount(counts: 'byMachine' | 'needsYouByMachine', target: MachineWorkingTarget, presented: boolean): number {
    const store = useMachineWorkingCountsReader(presented);
    const key = machineWorkingKey(target);
    const read = React.useCallback(() => store.current()[counts].get(key) ?? 0, [counts, key, store]);
    return React.useSyncExternalStore(presented ? store.subscribe : subscribeInactive, read, read);
}

function subscribeInactive(): () => void {
    return () => {};
}


/** Work on the non-archived machines admitted to this roster, before search. */
export function useMachineRosterWorkingTotal(sections: readonly MachineCollectionSection[]): number {
    const store = useMachineWorkingCountsReader(true);
    const keys = React.useMemo(() => {
        const roster = new Set<string>();
        for (const section of sections) {
            if (section.archived) continue;
            for (const row of section.rows) {
                const machineId = row.kind === 'machine' ? row.machineId : row.enrolledMachineId;
                if (machineId) roster.add(machineWorkingKey({ serverId: row.serverId, machineId }));
            }
        }
        return roster;
    }, [sections]);
    const read = React.useCallback(() => {
        let total = 0;
        for (const [key, count] of store.current().byMachine) {
            if (keys.has(key)) total += count;
        }
        return total;
    }, [keys, store]);
    return React.useSyncExternalStore(store.subscribe, read, read);
}
