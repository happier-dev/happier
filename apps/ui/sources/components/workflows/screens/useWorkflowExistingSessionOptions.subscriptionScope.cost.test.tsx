import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createAnsweredMachineFixture,
    createMachineMetadataFixture,
    createSessionFixture,
    flushHookEffects,
} from '@/dev/testkit';
import {
    buildSessionListRenderableFromSession,
    type SessionListRenderableSession,
} from '@/sync/domains/session/listing/sessionListRenderable';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { storage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useSessionSelectionCandidates } from '@/components/sessions/selection/sessionSelectionCandidates';
import { useWorkflowExistingSessionOptions } from './useWorkflowExistingSessionOptions';

function makeContinuableSession(id: string, serverId: string, machineId: string, name: string) {
    const base = createSessionFixture();
    return createSessionFixture({
        id,
        serverId,
        metadata: {
            ...base.metadata!,
            flavor: 'claude',
            claudeSessionId: `resume-${id}`,
            claudeTranscriptPath: `/tmp/${id}.jsonl`,
            machineId,
            path: '/repo',
            name,
        },
    });
}

describe('useWorkflowExistingSessionOptions & useSessionSelectionCandidates subscription scope cost contracts', () => {
    const baselineState = storage.getState();

    beforeEach(() => {
        storage.setState(baselineState, true);
    });

    afterEach(() => {
        storage.setState(baselineState, true);
        vi.restoreAllMocks();
    });

    it('narrows projection scopes, avoids full session-option rebuilds on 20s machine heartbeats, detaches on Home switch, and recovers on remove/re-seed', async () => {
        const machineA = createAnsweredMachineFixture({
            id: 'machine-a',
            presenceProtocolVersion: 1,
            active: true,
            activeAt: 1000,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineMetadataFixture(),
                displayName: 'Studio',
                host: 'studio.local',
            },
        });
        const machineB = createAnsweredMachineFixture({
            id: 'machine-b',
            presenceProtocolVersion: 1,
            active: true,
            activeAt: 1000,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                ...createMachineMetadataFixture(),
                displayName: 'Build Box',
                host: 'build.local',
            },
        });
        const sessionsA = Array.from({ length: 20 }, (_, index) =>
            makeContinuableSession(`sess-a-${index}`, 'home-a', 'machine-a', `Alpha ${index}`),
        );
        const sessionB0 = makeContinuableSession('sess-b-0', 'home-b', 'machine-b', 'Beta 0');

        storage.setState({
            isDataReady: true,
            sessions: {},
            sessionListRowsByServerId: {},
            machines: { 'machine-a': machineA },
            machineListByServerId: { 'home-a': [machineA], 'home-b': [machineB] },
            machineListStatusByServerId: { 'home-a': 'idle', 'home-b': 'idle' },
        });
        storage.getState().applySessions([...sessionsA, sessionB0]);

        let unchangedSessionNameReads = 0;
        for (let index = 1; index < sessionsA.length; index += 1) {
            const liveSession = storage.getState().sessions[`sess-a-${index}`];
            const label = `Alpha ${index}`;
            if (liveSession?.metadata) {
                // Non-enumerable so unrelated module-level `{ ...directMetadata }` spreads
                // (e.g. voiceConversationBindingStore) do not confound direct `metadata.name` reads
                // performed by `getSessionName` / `createSessionOption`.
                Object.defineProperty(liveSession.metadata, 'name', {
                    enumerable: false,
                    configurable: true,
                    get: () => {
                        unchangedSessionNameReads += 1;
                        return label;
                    },
                });
            }
        }

        const realSubscribe = storage.subscribe.bind(storage);
        const registeredScopes: Array<StorageSubscriptionScope | undefined> = [];
        let storeDeliveries = 0;
        vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => {
            registeredScopes.push(scope);
            return realSubscribe((state, previous) => {
                storeDeliveries += 1;
                listener(state, previous);
            }, scope);
        });

        let commits = 0;
        let latest!: ReturnType<typeof useWorkflowExistingSessionOptions>;
        function OptionsProbe(props: Readonly<{ serverId: string | null; machineId: string | null }>) {
            latest = useWorkflowExistingSessionOptions(props);
            return null;
        }

        let tree!: renderer.ReactTestRenderer;
        await act(async () => {
            tree = renderer.create(
                <React.Profiler id="workflow-existing-session-options" onRender={() => { commits += 1; }}>
                    <OptionsProbe serverId="home-a" machineId="machine-a" />
                </React.Profiler>,
            );
        });
        await flushHookEffects();

        try {
            expect(latest.existingSessions).toHaveLength(20);
            expect(latest.existingSessions[0]).toMatchObject({
                sessionId: 'sess-a-0',
                machineId: 'machine-a',
                label: 'Alpha 0',
                contextLabel: 'Claude on Studio',
            });

            // Control 1: verify narrowed scopes for both projections (unopenedRows drops machine/project/isDataReady;
            // options scopes per-Home maps to home-a rather than whole-map `true`).
            const projectionScopes = registeredScopes.filter(
                (scope): scope is StorageSubscriptionScope => Boolean(scope?.sessionListRenderableDelta),
            );
            expect(projectionScopes).toHaveLength(2);
            const unopenedScope = projectionScopes.find(scope => scope.machines === undefined);
            const optionsScope = projectionScopes.find(scope => scope.machines !== undefined);
            expect(unopenedScope).toBeDefined();
            expect(unopenedScope!.machineListByServerId).toBeUndefined();
            expect(unopenedScope!.machineListStatusByServerId).toBeUndefined();
            expect(unopenedScope!.getProjectForSession).toBeUndefined();
            expect(unopenedScope!.projectAccountRows).toBeUndefined();
            expect(unopenedScope!.isDataReady).toBeUndefined();
            expect(Array.isArray(unopenedScope!.sessionListRowsByServerId)).toBe(true);
            expect(unopenedScope!.sessionListRowsByServerId).toContain('home-a');

            expect(optionsScope).toBeDefined();
            expect(Array.isArray(optionsScope!.sessionListRowsByServerId)).toBe(true);
            expect(optionsScope!.sessionListRowsByServerId).toContain('home-a');
            expect(Array.isArray(optionsScope!.machineListByServerId)).toBe(true);
            expect(optionsScope!.machineListByServerId).toContain('home-a');
            expect(Array.isArray(optionsScope!.machineListStatusByServerId)).toBe(true);
            expect(optionsScope!.machineListStatusByServerId).toContain('home-a');

            // Control 1a: foreign-Home machine heartbeats, status transitions, and row updates -> 0 deliveries & 0 commits.
            storeDeliveries = 0;
            commits = 0;
            unchangedSessionNameReads = 0;
            let latestMachineB = machineB;
            for (let tick = 1; tick <= 4; tick += 1) {
                await act(async () => {
                    const prev = storage.getState();
                    latestMachineB = createAnsweredMachineFixture({
                        ...machineB,
                        presenceProtocolVersion: 1,
                        seq: machineB.seq + tick,
                        activeAt: 1000 + tick * 20_000,
                        updatedAt: 1000 + tick * 20_000,
                        daemonStateVersion: machineB.daemonStateVersion + tick,
                        metadata: { ...machineB.metadata!, displayName: `Build Box Foreign ${tick}` },
                    });
                    storage.setState({
                        machineListByServerId: { ...prev.machineListByServerId, 'home-b': [latestMachineB] },
                        machineListStatusByServerId: {
                            ...prev.machineListStatusByServerId,
                            'home-b': tick % 2 === 0 ? 'idle' : 'loading',
                        },
                        sessionListRowsByServerId: {
                            ...prev.sessionListRowsByServerId,
                            'home-b': { ...(prev.sessionListRowsByServerId['home-b'] ?? {}) },
                        },
                    });
                });
            }
            expect(storeDeliveries).toBe(0);
            expect(unchangedSessionNameReads).toBe(0);
            expect(commits).toBe(0);

            // Control 1b: same-Home 20s machine heartbeats (activeAt/seq/daemonStateVersion/active) ->
            // 0 full option rebuilds, 0 unopenedRows deliveries, 0 commits, stable options reference.
            const beforeHeartbeats = latest.existingSessions;
            storeDeliveries = 0;
            commits = 0;
            unchangedSessionNameReads = 0;
            for (let tick = 1; tick <= 4; tick += 1) {
                await act(async () => {
                    const prev = storage.getState();
                    const heartbeatMachineA = createAnsweredMachineFixture({
                        ...machineA,
                        presenceProtocolVersion: 1,
                        active: tick % 2 === 1,
                        seq: machineA.seq + tick,
                        activeAt: 1000 + tick * 20_000,
                        updatedAt: 1000 + tick * 20_000,
                        daemonStateVersion: machineA.daemonStateVersion + tick,
                    });
                    storage.setState({
                        machines: { ...prev.machines, 'machine-a': heartbeatMachineA },
                        machineListByServerId: { ...prev.machineListByServerId, 'home-a': [heartbeatMachineA] },
                    });
                });
            }
            expect(unchangedSessionNameReads).toBe(0);
            expect(storeDeliveries).toBe(4);
            expect(commits).toBe(0);
            expect(latest.existingSessions).toBe(beforeHeartbeats);

            // Control 1c: foreign-Home session update -> 0 unchanged home-a session rebuilds & 0 commits.
            commits = 0;
            unchangedSessionNameReads = 0;
            const updatedSessionB0 = {
                ...sessionB0,
                seq: sessionB0.seq + 1,
                metadataVersion: sessionB0.metadataVersion + 1,
                metadata: { ...sessionB0.metadata!, name: 'Beta Updated' },
            };
            await act(async () => {
                storage.getState().applySessions([updatedSessionB0]);
            });
            expect(unchangedSessionNameReads).toBe(0);
            expect(commits).toBe(0);

            // Control 2: positive target session rename (incremental, 0 unchanged session reads) and machine rename.
            commits = 0;
            unchangedSessionNameReads = 0;
            await act(async () => {
                storage.getState().applySessions([{
                    ...sessionsA[0]!,
                    seq: sessionsA[0]!.seq + 1,
                    metadataVersion: sessionsA[0]!.metadataVersion + 1,
                    metadata: { ...sessionsA[0]!.metadata!, name: 'Alpha Renamed' },
                }]);
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(unchangedSessionNameReads).toBe(0);
            expect(latest.existingSessions.find(option => option.sessionId === 'sess-a-0')?.label).toBe('Alpha Renamed');

            commits = 0;
            const renamedMachineA = createAnsweredMachineFixture({
                ...machineA,
                presenceProtocolVersion: 1,
                seq: machineA.seq + 10,
                metadataVersion: machineA.metadataVersion + 1,
                metadata: { ...machineA.metadata!, displayName: 'Laptop' },
            });
            await act(async () => {
                const prev = storage.getState();
                storage.setState({
                    machines: { ...prev.machines, 'machine-a': renamedMachineA },
                    machineListByServerId: { ...prev.machineListByServerId, 'home-a': [renamedMachineA] },
                });
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latest.existingSessions[0]?.contextLabel).toBe('Claude on Laptop');

            // Control 3: Home switch (`home-a` -> `home-b`) detaches cleanly from old Home and tracks new Home.
            await act(async () => {
                tree.update(
                    <React.Profiler id="workflow-existing-session-options" onRender={() => { commits += 1; }}>
                        <OptionsProbe serverId="home-b" machineId="machine-b" />
                    </React.Profiler>,
                );
            });
            await flushHookEffects();
            expect(latest.existingSessions.map(option => option.sessionId)).toEqual(['sess-b-0']);
            expect(latest.existingSessions[0]?.contextLabel).toBe('Claude on Build Box Foreign 4');

            storeDeliveries = 0;
            commits = 0;
            await act(async () => {
                const prev = storage.getState();
                const oldHomeUpdate = createAnsweredMachineFixture({
                    ...renamedMachineA,
                    presenceProtocolVersion: 1,
                    seq: renamedMachineA.seq + 1,
                    activeAt: 99_000,
                    metadata: { ...renamedMachineA.metadata!, displayName: 'Stale Home A' },
                });
                storage.setState({
                    machineListByServerId: { ...prev.machineListByServerId, 'home-a': [oldHomeUpdate] },
                    machineListStatusByServerId: { ...prev.machineListStatusByServerId, 'home-a': 'loading' },
                    sessionListRowsByServerId: {
                        ...prev.sessionListRowsByServerId,
                        'home-a': { ...(prev.sessionListRowsByServerId['home-a'] ?? {}) },
                    },
                });
            });
            expect(storeDeliveries).toBe(0);
            expect(commits).toBe(0);

            commits = 0;
            const renamedMachineB = createAnsweredMachineFixture({
                ...latestMachineB,
                presenceProtocolVersion: 1,
                seq: latestMachineB.seq + 1,
                metadataVersion: latestMachineB.metadataVersion + 1,
                metadata: { ...latestMachineB.metadata!, displayName: 'Build Box 2' },
            });
            await act(async () => {
                const prev = storage.getState();
                storage.setState({
                    machineListByServerId: { ...prev.machineListByServerId, 'home-b': [renamedMachineB] },
                });
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latest.existingSessions[0]?.contextLabel).toBe('Claude on Build Box 2');

            // Control 4: removal & re-seed recovery on the active switched Home.
            commits = 0;
            await act(async () => {
                storage.getState().deleteSession('sess-b-0', 'home-b');
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latest.existingSessions).toEqual([]);

            commits = 0;
            await act(async () => {
                storage.getState().applySessions([updatedSessionB0]);
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latest.existingSessions.map(option => option.sessionId)).toEqual(['sess-b-0']);
        } finally {
            await act(async () => {
                tree.unmount();
            });
        }
    });

    it('useSessionSelectionCandidates keeps memoized scope & selector across parent re-renders (0 full session rescans) while tracking live fallback additions and removal', async () => {
        const seeded = Array.from({ length: 20 }, (_, index) =>
            makeContinuableSession(`chooser-${index}`, 'home-a', 'machine-a', `Chooser ${index}`),
        );
        const sessionListItems: ReadonlyArray<Extract<SessionListIndexItem, { type: 'session' }>> = seeded.map(session => ({
            type: 'session' as const,
            sessionId: session.id,
            serverId: 'home-a',
        }));
        const indexedRows = new Map<string, SessionListRenderableSession>(
            seeded.map(session => [
                sessionAddressKey({ serverId: 'home-a', sessionId: session.id }),
                buildSessionListRenderableFromSession(session),
            ]),
        );

        storage.setState({
            isDataReady: true,
            sessions: Object.fromEntries(seeded.map(session => [session.id, session])),
        });

        let sessionIdReads = 0;
        for (const session of Object.values(storage.getState().sessions)) {
            const id = session.id;
            Object.defineProperty(session, 'id', {
                enumerable: true,
                configurable: true,
                get: () => {
                    sessionIdReads += 1;
                    return id;
                },
            });
        }

        let commits = 0;
        let latestCandidates: ReturnType<typeof useSessionSelectionCandidates> = [];
        function CandidatesProbe(props: Readonly<{
            items: readonly Extract<SessionListIndexItem, { type: 'session' }>[];
            rows: ReadonlyMap<string, SessionListRenderableSession>;
            renderTick: number;
        }>) {
            void props.renderTick;
            latestCandidates = useSessionSelectionCandidates(props.items, props.rows);
            return null;
        }

        let tree!: renderer.ReactTestRenderer;
        await act(async () => {
            tree = renderer.create(
                <React.Profiler id="session-selection-candidates" onRender={() => { commits += 1; }}>
                    <CandidatesProbe items={sessionListItems} rows={indexedRows} renderTick={0} />
                </React.Profiler>,
            );
        });
        await flushHookEffects();

        try {
            expect(latestCandidates).toHaveLength(20);
            const initialCandidates = latestCandidates;

            // Control 1a: parent re-renders with unchanged items/rows/store (e.g. search typing or selection toggles)
            // hit scopedStorage's fast path -> 0 Object.values(state.sessions) rescans and stable candidates array.
            sessionIdReads = 0;
            for (let tick = 1; tick <= 5; tick += 1) {
                await act(async () => {
                    tree.update(
                        <React.Profiler id="session-selection-candidates" onRender={() => { commits += 1; }}>
                            <CandidatesProbe items={sessionListItems} rows={indexedRows} renderTick={tick} />
                        </React.Profiler>,
                    );
                });
            }
            expect(sessionIdReads).toBe(0);
            expect(latestCandidates).toBe(initialCandidates);

            // Control 1b: unrelated machine heartbeat -> 0 scans & 0 commits.
            commits = 0;
            sessionIdReads = 0;
            await act(async () => {
                storage.setState({
                    machines: {
                        'machine-a': createAnsweredMachineFixture({
                            id: 'machine-a',
                            presenceProtocolVersion: 1,
                            activeAt: 50_000,
                            seq: 5,
                        }),
                    },
                });
            });
            expect(sessionIdReads).toBe(0);
            expect(commits).toBe(0);

            // Control 2: positive live fallback session absent from indexedRows is surfaced.
            const fallback = makeContinuableSession('chooser-fallback', 'home-a', 'machine-a', 'Fallback Live');
            commits = 0;
            await act(async () => {
                storage.setState(prev => ({
                    sessions: { ...prev.sessions, [fallback.id]: fallback },
                }));
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latestCandidates.some(candidate => candidate.id === 'chooser-fallback')).toBe(true);

            // Control 3: removal & re-seed recovery for the live fallback session.
            commits = 0;
            await act(async () => {
                storage.getState().deleteSession('chooser-fallback', 'home-a');
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latestCandidates.some(candidate => candidate.id === 'chooser-fallback')).toBe(false);

            commits = 0;
            await act(async () => {
                storage.setState(prev => ({
                    sessions: { ...prev.sessions, [fallback.id]: fallback },
                }));
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latestCandidates.some(candidate => candidate.id === 'chooser-fallback')).toBe(true);
        } finally {
            await act(async () => {
                tree.unmount();
            });
        }
    });
});
