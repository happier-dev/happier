import { createElement, Fragment } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { createRenderCommitCounter, renderScreen, useRenderCommitCounter } from '@/dev/testkit';
import { createEntityDragDropRuntime } from './entityDragDropRuntime';
import {
    useEntityDragDestinations,
    useEntityDragDropSnapshot,
    useEntityDragSourceState,
    useEntityDropTarget,
    useEntityDropTargetState,
} from './entityDragDropHooks';
import type { EntityDragDropRuntime, EntityDragDropSnapshot, EntityDropDestination } from './entityDragDropTypes';

const SCOPE = Object.freeze({ serverId: 'home-w96d-d1', accountId: 'acct-w96d-d1' });

type Counter = ReturnType<typeof createRenderCommitCounter>;
type ChannelKind = 'global' | 'source' | 'target' | 'destinations' | 'snapshot';
type ObserverRole = 'source' | 'target' | 'closed-dest' | 'open-dest' | 'snapshot';

interface RoleStats {
    subscriptions: Record<ChannelKind, number>;
    listenerWakes: number;
    snapshotReads: number;
    destinationReads: number;
}

function createEmptyRoleStats(): RoleStats {
    return {
        subscriptions: { global: 0, source: 0, target: 0, destinations: 0, snapshot: 0 },
        listenerWakes: 0,
        snapshotReads: 0,
        destinationReads: 0,
    };
}

/**
 * Transparent observation-only view over one real `createEntityDragDropRuntime()` instance.
 * Every drag operation, registration, admission, and snapshot comes 100% from the real runtime;
 * this wrapper only counts channel subscriptions, listener wakes, and selector reads per mounted hook.
 */
function createRuntimeObserver(realRuntime: EntityDragDropRuntime) {
    const byKey = new Map<string, { role: ObserverRole; id: string; stats: RoleStats }>();

    const getEntry = (role: ObserverRole, id: string) => {
        const key = `${role}:${id}`;
        let entry = byKey.get(key);
        if (!entry) {
            entry = { role, id, stats: createEmptyRoleStats() };
            byKey.set(key, entry);
        }
        return entry;
    };

    const viewFor = (role: ObserverRole, id: string): EntityDragDropRuntime => {
        const { stats } = getEntry(role, id);
        const wrapListener = (listener: () => void) => () => {
            stats.listenerWakes += 1;
            listener();
        };
        return {
            ...realRuntime,
            getSnapshot: () => {
                stats.snapshotReads += 1;
                return realRuntime.getSnapshot();
            },
            getDestinations: (sourceId) => {
                stats.destinationReads += 1;
                return realRuntime.getDestinations(sourceId);
            },
            subscribe: (listener) => {
                stats.subscriptions.global += 1;
                return realRuntime.subscribe(wrapListener(listener));
            },
            subscribeSource: realRuntime.subscribeSource
                ? (sourceId, listener) => {
                    stats.subscriptions.source += 1;
                    return realRuntime.subscribeSource!(sourceId, wrapListener(listener));
                }
                : undefined,
            subscribeTarget: realRuntime.subscribeTarget
                ? (targetId, listener) => {
                    stats.subscriptions.target += 1;
                    return realRuntime.subscribeTarget!(targetId, wrapListener(listener));
                }
                : undefined,
            subscribeDestinations: realRuntime.subscribeDestinations
                ? (listener, kind) => {
                    stats.subscriptions.destinations += 1;
                    return realRuntime.subscribeDestinations!(wrapListener(listener), kind);
                }
                : undefined,
            subscribeSnapshot: realRuntime.subscribeSnapshot
                ? (listener) => {
                    stats.subscriptions.snapshot += 1;
                    return realRuntime.subscribeSnapshot!(wrapListener(listener));
                }
                : undefined,
        };
    };

    const resetActivity = () => {
        for (const entry of byKey.values()) {
            entry.stats.listenerWakes = 0;
            entry.stats.snapshotReads = 0;
            entry.stats.destinationReads = 0;
        }
    };

    const sumRole = (role: ObserverRole, predicate?: (id: string) => boolean) => {
        let listenerWakes = 0;
        let snapshotReads = 0;
        let destinationReads = 0;
        let activeIds = 0;
        const wokenIds: string[] = [];
        for (const entry of byKey.values()) {
            if (entry.role !== role) continue;
            if (predicate && !predicate(entry.id)) continue;
            listenerWakes += entry.stats.listenerWakes;
            snapshotReads += entry.stats.snapshotReads;
            destinationReads += entry.stats.destinationReads;
            if (entry.stats.listenerWakes > 0) {
                activeIds += 1;
                wokenIds.push(entry.id);
            }
        }
        return { listenerWakes, snapshotReads, destinationReads, activeIds, wokenIds };
    };

    const totalSubscriptions = (channel: ChannelKind, role?: ObserverRole) => {
        let total = 0;
        for (const entry of byKey.values()) {
            if (role && entry.role !== role) continue;
            total += entry.stats.subscriptions[channel];
        }
        return total;
    };

    return { viewFor, resetActivity, sumRole, totalSubscriptions };
}

function registerTreeFixture(
    runtime: EntityDragDropRuntime,
    sourceCount: number,
    targetCount: number,
    options?: Readonly<{
        refusedTargetIds?: ReadonlySet<string>;
        onExecute?: (targetId: string) => Promise<{ status: 'applied' }>;
    }>,
) {
    const disposers: Array<() => void> = [];
    for (let i = 0; i < sourceCount; i += 1) {
        const id = `S${i}`;
        disposers.push(runtime.registerSource({
            id,
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({
                kind: 'session',
                scope: SCOPE,
                address: { serverId: SCOPE.serverId, sessionId: id },
            }),
            describe: () => ({ title: `Session ${i}` }),
        }));
    }
    for (let i = 0; i < targetCount; i += 1) {
        const id = `T${i}`;
        const refused = options?.refusedTargetIds?.has(id) === true;
        disposers.push(runtime.registerTarget({
            id,
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 0, y: i * 50, width: 320, height: 44 }),
            resolve: () => refused
                ? { status: 'refused', reason: { code: 'locked', message: `Target ${id} is locked` } }
                : {
                    status: 'allowed',
                    effect: {
                        actionId: 'workspace.tabs.open',
                        input: { targetId: id },
                        preview: { verb: 'Move to', target: id },
                    },
                },
            execute: async () => (options?.onExecute ? options.onExecute(id) : { status: 'applied' }),
        }));
    }
    return () => {
        for (const dispose of disposers) dispose();
    };
}

function SourceRowProbe(props: {
    sourceRuntime: EntityDragDropRuntime;
    destRuntime: EntityDragDropRuntime;
    sourceId: string;
    destEnabled: boolean;
    counter: Counter;
    states: Map<string, { phase: EntityDragDropSnapshot['phase']; active: boolean }>;
    destinations?: Map<string, readonly EntityDropDestination[]>;
}) {
    const state = useEntityDragSourceState(props.sourceRuntime, props.sourceId);
    const dests = useEntityDragDestinations(props.destRuntime, props.sourceId, props.destEnabled);
    props.states.set(props.sourceId, state);
    props.destinations?.set(props.sourceId, dests ?? []);
    useRenderCommitCounter(props.counter);
    return null;
}

function TargetZoneProbe(props: {
    runtime: EntityDragDropRuntime;
    targetId: string;
    counter: Counter;
    states: Map<string, EntityDragDropSnapshot | null>;
}) {
    const snapshot = useEntityDropTargetState(props.runtime, props.targetId);
    props.states.set(props.targetId, snapshot);
    useRenderCommitCounter(props.counter);
    return null;
}

function SnapshotObserverProbe(props: {
    runtime: EntityDragDropRuntime;
    counter: Counter;
    onRead: (snapshot: EntityDragDropSnapshot) => void;
}) {
    const snapshot = useEntityDragDropSnapshot(props.runtime);
    props.onRead(snapshot);
    useRenderCommitCounter(props.counter);
    return null;
}

describe('W96D-D1 entityDragDropHooks O(1) scoped subscriptions cost & correctness', () => {
    it('wakes 0 unrelated sources and <= 2 targets per hover transition across S=100 sources + T=40 targets', async () => {
        const SOURCE_COUNT = 100;
        const TARGET_COUNT = 40;
        const HOPS = 10; // T0 -> T1 -> ... -> T9

        const runtime = createEntityDragDropRuntime();
        const observer = createRuntimeObserver(runtime);
        const unregisterFixture = registerTreeFixture(runtime, SOURCE_COUNT, TARGET_COUNT);

        const sourceStates = new Map<string, { phase: EntityDragDropSnapshot['phase']; active: boolean }>();
        const targetStates = new Map<string, EntityDragDropSnapshot | null>();
        let latestSnapshot: EntityDragDropSnapshot = runtime.getSnapshot();

        const sourceRows = Array.from({ length: SOURCE_COUNT }, (_, i) => {
            const id = `S${i}`;
            return {
                id,
                sourceRuntime: observer.viewFor('source', id),
                destRuntime: observer.viewFor('closed-dest', id),
                counter: createRenderCommitCounter(),
            };
        });
        const targetZones = Array.from({ length: TARGET_COUNT }, (_, i) => {
            const id = `T${i}`;
            return {
                id,
                runtime: observer.viewFor('target', id),
                counter: createRenderCommitCounter(),
            };
        });
        const snapshotView = observer.viewFor('snapshot', 'root');
        const snapshotCounter = createRenderCommitCounter();

        const screen = await renderScreen(createElement(
            Fragment,
            null,
            sourceRows.map((row) => createElement(SourceRowProbe, {
                key: row.id,
                sourceRuntime: row.sourceRuntime,
                destRuntime: row.destRuntime,
                sourceId: row.id,
                destEnabled: false,
                counter: row.counter,
                states: sourceStates,
            })),
            targetZones.map((zone) => createElement(TargetZoneProbe, {
                key: zone.id,
                runtime: zone.runtime,
                targetId: zone.id,
                counter: zone.counter,
                states: targetStates,
            })),
            createElement(SnapshotObserverProbe, {
                runtime: snapshotView,
                counter: snapshotCounter,
                onRead: (snap) => { latestSnapshot = snap; },
            }),
        ));

        try {
            const globalSubs = observer.totalSubscriptions('global');
            const scopedSourceSubs = observer.totalSubscriptions('source', 'source');
            const scopedTargetSubs = observer.totalSubscriptions('target', 'target');
            const closedDestSubs = observer.totalSubscriptions('destinations', 'closed-dest')
                + observer.totalSubscriptions('global', 'closed-dest')
                + observer.totalSubscriptions('source', 'closed-dest');
            const scopedSnapshotSubs = observer.totalSubscriptions('snapshot', 'snapshot');

            // Start real drag of S0
            observer.resetActivity();
            let carry: ReturnType<EntityDragDropRuntime['begin']> = null;
            act(() => {
                carry = runtime.begin('S0', 'pointer');
            });
            expect(carry).not.toBeNull();
            expect(sourceStates.get('S0')).toEqual({ phase: 'carrying', active: true });
            expect(sourceStates.get('S1')).toEqual({ phase: 'idle', active: false });
            expect(latestSnapshot.phase).toBe('carrying');
            expect(latestSnapshot.sourceId).toBe('S0');

            // Reset counters right after drag start and step across T0 -> T1 -> ... -> T9
            observer.resetActivity();
            for (const row of sourceRows) row.counter.reset();
            for (const zone of targetZones) zone.counter.reset();
            snapshotCounter.reset();

            let totalUnrelatedSourceWakes = 0;
            let totalSourceSnapshotReads = 0;
            let totalTargetWakes = 0;
            let totalTargetSnapshotReads = 0;
            let totalUntouchedTargetSnapshotReads = 0;
            let totalClosedDestWakes = 0;
            let maxTargetsWokenInSingleHop = 0;
            const hopTargetWokenCounts: number[] = [];

            for (let hop = 0; hop < HOPS; hop += 1) {
                observer.resetActivity();
                act(() => {
                    carry!.move({ x: 100, y: hop * 50 + 20 });
                });

                const enteringId = `T${hop}`;
                const departingId = hop > 0 ? `T${hop - 1}` : null;
                const unrelatedSources = observer.sumRole('source', (id) => id !== 'S0');
                const allSources = observer.sumRole('source');
                const allTargets = observer.sumRole('target');
                const untouchedTargets = observer.sumRole('target', (id) => id !== enteringId && id !== departingId);
                const closedDests = observer.sumRole('closed-dest');

                totalUnrelatedSourceWakes += unrelatedSources.listenerWakes;
                totalSourceSnapshotReads += allSources.snapshotReads;
                totalTargetWakes += allTargets.listenerWakes;
                totalTargetSnapshotReads += allTargets.snapshotReads;
                totalUntouchedTargetSnapshotReads += untouchedTargets.snapshotReads;
                totalClosedDestWakes += closedDests.listenerWakes;
                maxTargetsWokenInSingleHop = Math.max(maxTargetsWokenInSingleHop, allTargets.activeIds);
                hopTargetWokenCounts.push(allTargets.activeIds);

                // Verify exact target hover state at every hop
                expect(targetStates.get(enteringId)?.targetId).toBe(enteringId);
                expect(targetStates.get(enteringId)?.admission?.status).toBe('allowed');
                if (departingId) {
                    expect(targetStates.get(departingId)).toBeNull();
                }
            }

            const untouchedTargetRenders = targetZones
                .slice(HOPS)
                .reduce((sum, z) => sum + z.counter.read().renders, 0);
            const unrelatedSourceRenders = sourceRows
                .slice(1)
                .reduce((sum, r) => sum + r.counter.read().renders, 0);

            console.log('[W96D-D1-METRICS]', JSON.stringify({
                sources: SOURCE_COUNT,
                targets: TARGET_COUNT,
                hops: HOPS,
                globalSubs,
                scopedSourceSubs,
                scopedTargetSubs,
                closedDestSubs,
                scopedSnapshotSubs,
                totalUnrelatedSourceWakes,
                totalSourceSnapshotReads,
                totalTargetWakes,
                totalTargetSnapshotReads,
                totalUntouchedTargetSnapshotReads,
                totalClosedDestWakes,
                maxTargetsWokenInSingleHop,
                hopTargetWokenCounts,
                unrelatedSourceRenders,
                untouchedTargetRenders,
            }));

            // Zero global runtime.subscribe() listeners attached by hooks
            expect(globalSubs).toBe(0);
            expect(scopedSourceSubs).toBe(SOURCE_COUNT);
            expect(scopedTargetSubs).toBe(TARGET_COUNT);
            expect(closedDestSubs).toBe(0);
            expect(scopedSnapshotSubs).toBe(1);

            // O(1) hover fan-out invariants:
            // - 0 unrelated sources woken across all 10 hops (vs 990 on HEAD)
            // - <= 2 targets woken on every hover hop (departing T_{i-1} + entering T_i; 1 + 9*2 = 19 vs 400 on HEAD)
            // - 0 snapshot reads on untouched targets across all 10 hops (vs 381 on HEAD)
            // - 0 closed chooser wakes across all 10 hops (vs 1000 on HEAD)
            // - >95% total notification reduction (O(S+T) -> O(1) per hop)
            expect(totalUnrelatedSourceWakes).toBe(0);
            expect(totalClosedDestWakes).toBe(0);
            expect(maxTargetsWokenInSingleHop).toBeLessThanOrEqual(2);
            expect(totalTargetWakes).toBe(1 + (HOPS - 1) * 2);
            expect(totalUntouchedTargetSnapshotReads).toBe(0);
            expect(totalSourceSnapshotReads).toBeLessThanOrEqual(HOPS); // at most S0 phase-check once per hop (vs 1000+ on HEAD)
            expect(totalTargetSnapshotReads).toBeLessThanOrEqual(totalTargetWakes * 6); // O(1) per woken target (vs 457 on HEAD)
            expect(unrelatedSourceRenders).toBe(0);
            expect(untouchedTargetRenders).toBe(0);

            act(() => {
                carry!.cancel('test-done');
            });
            expect(sourceStates.get('S0')).toEqual({ phase: 'idle', active: false });
            expect(targetStates.get(`T${HOPS - 1}`)).toBeNull();
        } finally {
            act(() => { runtime.cancel('cleanup'); });
            await screen.unmount();
            unregisterFixture();
        }
    });

    it('keeps idle source registration churn at 0 wakes and refreshes open useEntityDragDestinations only on target/refresh changes', async () => {
        const SOURCE_COUNT = 50;
        const TARGET_COUNT = 20;

        const runtime = createEntityDragDropRuntime();
        const observer = createRuntimeObserver(runtime);
        const unregisterFixture = registerTreeFixture(runtime, SOURCE_COUNT, TARGET_COUNT);

        const sourceStates = new Map<string, { phase: EntityDragDropSnapshot['phase']; active: boolean }>();
        const targetStates = new Map<string, EntityDragDropSnapshot | null>();
        const openDestMap = new Map<string, readonly EntityDropDestination[]>();

        const sourceRows = Array.from({ length: SOURCE_COUNT }, (_, i) => {
            const id = `S${i}`;
            return {
                id,
                sourceRuntime: observer.viewFor('source', id),
                destRuntime: observer.viewFor(i === 0 ? 'open-dest' : 'closed-dest', id),
                destEnabled: i === 0,
                counter: createRenderCommitCounter(),
            };
        });
        const targetZones = Array.from({ length: TARGET_COUNT }, (_, i) => {
            const id = `T${i}`;
            return {
                id,
                runtime: observer.viewFor('target', id),
                counter: createRenderCommitCounter(),
            };
        });
        const snapshotView = observer.viewFor('snapshot', 'root');
        const snapshotCounter = createRenderCommitCounter();

        const screen = await renderScreen(createElement(
            Fragment,
            null,
            sourceRows.map((row) => createElement(SourceRowProbe, {
                key: row.id,
                sourceRuntime: row.sourceRuntime,
                destRuntime: row.destRuntime,
                sourceId: row.id,
                destEnabled: row.destEnabled,
                counter: row.counter,
                states: sourceStates,
                destinations: openDestMap,
            })),
            targetZones.map((zone) => createElement(TargetZoneProbe, {
                key: zone.id,
                runtime: zone.runtime,
                targetId: zone.id,
                counter: zone.counter,
                states: targetStates,
            })),
            createElement(SnapshotObserverProbe, {
                runtime: snapshotView,
                counter: snapshotCounter,
                onRead: () => {},
            }),
        ));

        try {
            expect(openDestMap.get('S0')?.length).toBe(TARGET_COUNT);
            expect(openDestMap.get('S1')).toEqual([]);

            // 1) Idle source mount/unmount churn of 25 new rows wakes 0 existing sources, targets, snapshot, or destinations
            observer.resetActivity();
            act(() => {
                const churnDisposers: Array<() => void> = [];
                for (let i = 0; i < 25; i += 1) {
                    const id = `churn-S${i}`;
                    churnDisposers.push(runtime.registerSource({
                        id,
                        scope: SCOPE,
                        isCurrent: () => true,
                        getItem: () => ({
                            kind: 'session',
                            scope: SCOPE,
                            address: { serverId: SCOPE.serverId, sessionId: id },
                        }),
                    }));
                }
                for (const d of churnDisposers) d();
            });

            expect(observer.sumRole('source').listenerWakes).toBe(0);
            expect(observer.sumRole('target').listenerWakes).toBe(0);
            expect(observer.sumRole('snapshot').listenerWakes).toBe(0);
            expect(observer.sumRole('closed-dest').destinationReads).toBe(0);
            expect(observer.sumRole('open-dest').destinationReads).toBe(0);

            // 2) Hovering S0 across T0 -> T1 -> T2 does NOT recompute open chooser destinations (0 getDestinations calls)
            let carry: ReturnType<EntityDragDropRuntime['begin']> = null;
            act(() => { carry = runtime.begin('S0', 'pointer'); });
            observer.resetActivity();
            act(() => {
                carry!.move({ x: 100, y: 20 });
                carry!.move({ x: 100, y: 70 });
                carry!.move({ x: 100, y: 120 });
            });
            expect(observer.sumRole('open-dest').destinationReads).toBe(0);
            expect(observer.sumRole('closed-dest').destinationReads).toBe(0);
            act(() => { carry!.cancel('done'); });

            // 3) Registering & unregistering a new target DOES refresh open chooser destinations (and keeps closed choosers quiet)
            observer.resetActivity();
            let unregisterExtra: (() => void) | null = null;
            act(() => {
                unregisterExtra = runtime.registerTarget({
                    id: 'T-extra',
                    scope: SCOPE,
                    acceptedKinds: ['session'],
                    getBounds: () => ({ x: 0, y: 2000, width: 320, height: 44 }),
                    resolve: () => ({
                        status: 'allowed',
                        effect: {
                            actionId: 'workspace.tabs.open',
                            input: { targetId: 'T-extra' },
                            preview: { verb: 'Move to', target: 'T-extra' },
                        },
                    }),
                    execute: async () => ({ status: 'applied' }),
                });
            });
            expect(openDestMap.get('S0')?.some((d) => d.targetId === 'T-extra')).toBe(true);
            expect(observer.sumRole('closed-dest').destinationReads).toBe(0);
            expect(observer.sumRole('source').listenerWakes).toBe(0);
            expect(observer.sumRole('target').listenerWakes).toBe(0);

            act(() => { unregisterExtra?.(); });
            expect(openDestMap.get('S0')?.some((d) => d.targetId === 'T-extra')).toBe(false);
        } finally {
            act(() => { runtime.cancel('cleanup'); });
            await screen.unmount();
            unregisterFixture();
        }
    });

    it('delivers exact release/cancel lifecycle states and mid-drag dynamic target register/unregister without leaks', async () => {
        const runtime = createEntityDragDropRuntime();
        let resolveExecute: (() => void) | null = null;
        const unregisterFixture = registerTreeFixture(runtime, 5, 5, {
            refusedTargetIds: new Set(['T2']),
            onExecute: () => new Promise<{ status: 'applied' }>((resolve) => {
                resolveExecute = () => resolve({ status: 'applied' });
            }),
        });

        const sourceStates = new Map<string, { phase: EntityDragDropSnapshot['phase']; active: boolean }>();
        const targetStates = new Map<string, EntityDragDropSnapshot | null>();

        function DynamicOverlayTarget(props: { mounted: boolean }) {
            useEntityDropTarget(runtime, {
                id: 'T-dyn',
                scope: SCOPE,
                acceptedKinds: ['session'],
                layer: 10,
                getBounds: () => ({ x: 0, y: 50, width: 320, height: 44 }), // overlays T1
                isCurrent: () => props.mounted,
                resolve: () => ({
                    status: 'allowed',
                    effect: {
                        actionId: 'workspace.tabs.open',
                        input: { targetId: 'T-dyn' },
                        preview: { verb: 'Overlay', target: 'T-dyn' },
                    },
                }),
                execute: async () => ({ status: 'applied' }),
            });
            const snapshot = useEntityDropTargetState(runtime, 'T-dyn');
            targetStates.set('T-dyn', snapshot);
            return null;
        }

        function Harness(props: { showDyn: boolean }) {
            return createElement(
                Fragment,
                null,
                Array.from({ length: 5 }, (_, i) => createElement(SourceRowProbe, {
                    key: `S${i}`,
                    sourceRuntime: runtime,
                    destRuntime: runtime,
                    sourceId: `S${i}`,
                    destEnabled: false,
                    counter: createRenderCommitCounter(),
                    states: sourceStates,
                })),
                Array.from({ length: 5 }, (_, i) => createElement(TargetZoneProbe, {
                    key: `T${i}`,
                    runtime,
                    targetId: `T${i}`,
                    counter: createRenderCommitCounter(),
                    states: targetStates,
                })),
                props.showDyn ? createElement(DynamicOverlayTarget, { mounted: true }) : null,
            );
        }

        const screen = await renderScreen(createElement(Harness, { showDyn: false }));
        try {
            // 1) Begin -> hover allowed T1 -> hover refused T2 -> release refused -> cancel resets all
            let carry!: NonNullable<ReturnType<EntityDragDropRuntime['begin']>>;
            act(() => {
                carry = runtime.begin('S0', 'pointer')!;
                carry.move({ x: 100, y: 70 });
            });
            expect(sourceStates.get('S0')).toEqual({ phase: 'carrying', active: true });
            expect(targetStates.get('T1')?.admission?.status).toBe('allowed');

            act(() => { carry.move({ x: 100, y: 120 }); });
            expect(targetStates.get('T1')).toBeNull();
            expect(targetStates.get('T2')?.admission?.status).toBe('refused');

            await act(async () => {
                const outcome = await carry.release();
                expect(outcome?.status).toBe('refused');
            });
            expect(sourceStates.get('S0')).toEqual({ phase: 'settled', active: false });
            expect(targetStates.get('T2')?.phase).toBe('settled');

            act(() => { runtime.cancel('reset'); });
            expect(sourceStates.get('S0')).toEqual({ phase: 'idle', active: false });
            expect(targetStates.get('T2')).toBeNull();

            // 2) Dynamic mid-drag target mount & unmount over T1 delivers exact state without leaks
            act(() => {
                carry = runtime.begin('S0', 'pointer')!;
                carry.move({ x: 100, y: 70 });
            });
            expect(targetStates.get('T1')?.targetId).toBe('T1');

            await screen.update(createElement(Harness, { showDyn: true }));
            expect(targetStates.get('T-dyn')?.targetId).toBe('T-dyn');
            expect(targetStates.get('T-dyn')?.admission?.status).toBe('allowed');
            expect(targetStates.get('T1')).toBeNull();

            // Unmount T-dyn mid-drag -> underlying T1 immediately regains hover without error/leak
            await screen.update(createElement(Harness, { showDyn: false }));
            expect(targetStates.get('T1')?.targetId).toBe('T1');

            // 3) Async release -> pending -> settled -> cancel
            let releasePromise: ReturnType<typeof carry.release>;
            act(() => { releasePromise = carry.release(); });
            expect(sourceStates.get('S0')).toEqual({ phase: 'pending', active: true });
            expect(targetStates.get('T1')?.phase).toBe('pending');

            await act(async () => {
                resolveExecute?.();
                const outcome = await releasePromise!;
                expect(outcome?.status).toBe('applied');
            });
            expect(sourceStates.get('S0')).toEqual({ phase: 'settled', active: false });
            expect(targetStates.get('T1')?.phase).toBe('settled');
            expect(targetStates.get('T1')?.outcome?.status).toBe('applied');

            act(() => { runtime.cancel('done'); });
            expect(sourceStates.get('S0')).toEqual({ phase: 'idle', active: false });
            expect(targetStates.get('T1')).toBeNull();
        } finally {
            act(() => { runtime.cancel('cleanup'); });
            await screen.unmount();
            unregisterFixture();
        }
    });
});
