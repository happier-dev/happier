import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Genuine third-party render boundary; these storage tests never render Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';
import {
    captureActiveServerAccountScopeLifetime,
    retireActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { buildSessionFolderAssignmentKey } from '@/sync/domains/session/folders';
import { storage } from '@/sync/domains/state/storageStore';
import { publishStoragePaths, subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import * as workflowRuns from '@/sync/store/domains/workflowRuns';
import {
    useAutomationRunById,
    useAutomationRuns,
    useSessionFolderAssignment,
    useSessionUserMessageHistory,
} from '@/sync/store/hooks';
import {
    applySessionUserMessageHistory,
    removeSessionUserMessageHistory,
    type SessionUserMessageHistory,
} from '@/sync/store/sessionUserMessageHistory';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorageState = storage.getInitialState();

function makeUserNormalizedMessage(id: string, text: string, seq: number) {
    return {
        id,
        seq,
        localId: `local-${id}`,
        createdAt: 1_000 + seq,
        isSidechain: false,
        role: 'user',
        content: { type: 'text', text },
    } as any;
}

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    retireActiveServerAccountScopeLifetime();
    storage.setState(initialStorageState, true);
});

describe('Scoped store subscription hooks cost contracts (mounted React.Profiler + 4 controls)', () => {
    it('scopes useSessionFolderAssignment with 0 commits/reads on unrelated moves, positive update, Home switch, and clear->re-seed recovery', async () => {
        storage.setState(initialStorageState, true);
        storage.getState().setSessionFolderAssignmentOptimistic('home-a', 'sess-target', 'folder-a');
        storage.getState().setSessionFolderAssignmentOptimistic('home-b', 'sess-target', 'folder-home-b');

        const homeAKey = buildSessionFolderAssignmentKey('home-a', 'sess-target');
        let targetReads = 0;
        const rawEntry = storage.getState().sessionOrganizationFolderAssignmentsBySessionKey[homeAKey]!;
        const trackedEntry = Object.defineProperty(
            { sessionId: rawEntry.sessionId } as { sessionId: string; folderId: string | null },
            'folderId',
            {
                enumerable: true,
                get() {
                    targetReads += 1;
                    return 'folder-a';
                },
            },
        );
        storage.setState((state) => ({
            sessionOrganizationFolderAssignmentsBySessionKey: {
                ...state.sessionOrganizationFolderAssignmentsBySessionKey,
                [homeAKey]: trackedEntry,
            },
        }));

        let commits = 0;
        let latestFolder: string | null = null;
        let setServerId!: (next: string) => void;

        const FolderRow = React.memo(function FolderRow(props: Readonly<{ serverId: string; sessionId: string }>) {
            latestFolder = useSessionFolderAssignment(props.serverId, props.sessionId);
            return null;
        });

        function Harness() {
            const [serverId, updateServerId] = React.useState('home-a');
            setServerId = updateServerId;
            return (
                <React.Profiler id="folder-assignment" onRender={() => { commits += 1; }}>
                    <FolderRow serverId={serverId} sessionId="sess-target" />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(latestFolder).toBe('folder-a');
            commits = 0;
            targetReads = 0;

            // 1. Unrelated folder moves across 20 other sessions via real store action -> 0 commits & 0 target reads
            for (let step = 1; step <= 20; step += 1) {
                await act(async () => {
                    storage.getState().setSessionFolderAssignmentOptimistic('home-a', `sess-other-${step}`, `folder-${step}`);
                });
            }
            expect(commits).toBe(0);
            expect(targetReads).toBe(0);
            expect(latestFolder).toBe('folder-a');

            // 2. Changed-row positive control
            await act(async () => {
                storage.getState().setSessionFolderAssignmentOptimistic('home-a', 'sess-target', 'folder-moved');
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestFolder).toBe('folder-moved');

            // 3. Home scope switch control (home-a -> home-b) with zero cross-Home leakage
            await act(async () => {
                setServerId('home-b');
            });
            expect(latestFolder).toBe('folder-home-b');

            commits = 0;
            await act(async () => {
                storage.getState().setSessionFolderAssignmentOptimistic('home-a', 'sess-target', 'folder-home-a-again');
                storage.getState().setSessionFolderAssignmentOptimistic('home-b', 'sess-other-home-b', 'folder-other');
            });
            expect(commits).toBe(0);
            expect(latestFolder).toBe('folder-home-b');

            // 4. Recovery control: clear Home B -> null, then re-seed -> folder-recovered
            await act(async () => {
                storage.getState().clearSessionFolderAssignmentsForServer('home-b');
            });
            expect(latestFolder).toBeNull();

            await act(async () => {
                storage.getState().setSessionFolderAssignmentOptimistic('home-b', 'sess-target', 'folder-recovered');
            });
            expect(latestFolder).toBe('folder-recovered');
        } finally {
            await screen.unmount();
        }
    });

    it('scopes useSessionUserMessageHistory and marks changed keys in sessionUserMessageHistory with 0 commits/reads on unrelated sessions, positive update, scope switch, and delete->re-seed recovery', async () => {
        syncPerformanceTelemetry.configure({ enabled: false });
        storage.setState(initialStorageState, true);

        storage.getState().applyMessages('sess-target', [makeUserNormalizedMessage('m1', 'hello target', 1)]);
        storage.getState().applyMessages('sess-b', [makeUserNormalizedMessage('b1', 'hello b', 1)]);

        // Verify canonical markChangedStorageKeys on applySessionUserMessageHistory & removeSessionUserMessageHistory
        let publishTargetReads = 0;
        const wokenSessions: string[] = [];
        const unsubs = [
            subscribeStoragePaths([['state', 'sessionUserMessageHistory', 'sess-target']], () => wokenSessions.push('sess-target')),
            subscribeStoragePaths([['state', 'sessionUserMessageHistory', 'sess-other']], () => wokenSessions.push('sess-other')),
            subscribeStoragePaths([['state', 'sessionUserMessageHistory', 'sess-b']], () => wokenSessions.push('sess-b')),
        ];

        let commits = 0;
        let latestTexts: string[] = [];
        let setScope!: (next: string | null) => void;

        const HistoryProbe = React.memo(function HistoryProbe(props: Readonly<{ sessionId: string | null }>) {
            const history = useSessionUserMessageHistory(props.sessionId, true);
            latestTexts = Object.values(history)
                .flatMap((rows) => Object.values(rows))
                .map((fact) => fact.text)
                .sort();
            return null;
        });

        function Harness() {
            const [sessionId, updateSessionId] = React.useState<string | null>('sess-target');
            setScope = updateSessionId;
            return (
                <React.Profiler id="user-message-history" onRender={() => { commits += 1; }}>
                    <HistoryProbe sessionId={sessionId} />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(latestTexts).toEqual(['hello target']);
            commits = 0;
            wokenSessions.length = 0;

            // 1. Unrelated session messages via real applyMessages -> 0 commits & 0 target reads in publishStoragePaths
            const prevHistory = storage.getState().sessionUserMessageHistory;
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    storage.getState().applyMessages('sess-other', [
                        makeUserNormalizedMessage(`other-${step}`, `other msg ${step}`, step),
                    ]);
                });
            }
            expect(commits).toBe(0);
            expect(wokenSessions).not.toContain('sess-target');
            expect(latestTexts).toEqual(['hello target']);

            // Verify markChangedStorageKeys skips reading unrelated key 'sess-target' during publishStoragePaths
            const otherTranscript = storage.getState().sessionMessages['sess-other']!;
            const nextFromApply = applySessionUserMessageHistory(
                prevHistory,
                'sess-other',
                {
                    messageIdsOldestFirst: otherTranscript.messageIdsOldestFirst,
                    messagesById: otherTranscript.messagesById,
                },
                null,
            );
            const trackedPrev: SessionUserMessageHistory = new Proxy(prevHistory, {
                get(target, prop, receiver) {
                    if (prop === 'sess-target') publishTargetReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
            // Re-mark nextFromApply relative to trackedPrev only via real applySessionUserMessageHistory
            const nextFromTracked = applySessionUserMessageHistory(
                trackedPrev,
                'sess-other',
                {
                    messageIdsOldestFirst: otherTranscript.messageIdsOldestFirst,
                    messagesById: otherTranscript.messagesById,
                },
                null,
            );
            publishTargetReads = 0;
            publishStoragePaths(
                ['state'],
                { sessionUserMessageHistory: nextFromTracked },
                { sessionUserMessageHistory: trackedPrev },
                { kind: 'state', state: {} as any, previous: {} as any },
            );
            expect(publishTargetReads).toBe(0);
            expect(nextFromApply).not.toBe(prevHistory);

            // Also verify removeSessionUserMessageHistory marks only the removed key
            const removedTracked = removeSessionUserMessageHistory(trackedPrev, 'sess-b');
            publishTargetReads = 0;
            publishStoragePaths(
                ['state'],
                { sessionUserMessageHistory: removedTracked },
                { sessionUserMessageHistory: trackedPrev },
                { kind: 'state', state: {} as any, previous: {} as any },
            );
            expect(publishTargetReads).toBe(0);

            // 2. Changed-row positive control: target session receives a new user message
            commits = 0;
            await act(async () => {
                storage.getState().applyMessages('sess-target', [makeUserNormalizedMessage('m2', 'world target', 2)]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestTexts).toEqual(['hello target', 'world target']);

            // 3. Scope switch control: sess-target -> sess-b -> null (global) -> sess-b
            await act(async () => {
                setScope('sess-b');
            });
            expect(latestTexts).toEqual(['hello b']);

            await act(async () => {
                setScope(null);
            });
            expect(latestTexts).toContain('hello target');
            expect(latestTexts).toContain('hello b');

            await act(async () => {
                setScope('sess-b');
            });
            expect(latestTexts).toEqual(['hello b']);
            commits = 0;
            await act(async () => {
                storage.getState().applyMessages('sess-target', [makeUserNormalizedMessage('m3', 'still unrelated to b', 3)]);
            });
            expect(commits).toBe(0);

            // 4. Recovery control: deleteSession clears sess-b history -> re-seed recovers
            await act(async () => {
                storage.getState().deleteSession('sess-b');
            });
            expect(latestTexts).toEqual([]);

            await act(async () => {
                storage.getState().applyMessages('sess-b', [makeUserNormalizedMessage('b-rec', 'recovered b', 4)]);
            });
            expect(latestTexts).toEqual(['recovered b']);
        } finally {
            for (const unsub of unsubs) unsub();
            await screen.unmount();
        }
    });

    it('scopes useAutomationRuns and useAutomationRunById with 0 commits/projections on unrelated Runs, positive update, Home/Account switch, and remove->re-seed recovery', async () => {
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const scopeA = { serverId: 'home-a', accountId: 'account-a' };
        const scopeB = { serverId: 'home-b', accountId: 'account-b' };

        try {
            storage.setState(initialStorageState, true);
            publishAppliedActiveServerSnapshot({
                serverId: scopeA.serverId,
                serverUrl: 'https://home-a.test',
                generation: previousApplied.generation + 1,
            });
            storage.setState({ profileScope: scopeA });
            expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual(scopeA);

            const runTargetA = createAutomationRunFixture({
                id: 'run-target',
                automationId: 'auto-target',
                state: 'running',
                updatedAt: 100,
            });
            const runOtherA = createAutomationRunFixture({
                id: 'run-other',
                automationId: 'auto-other',
                state: 'running',
                updatedAt: 100,
            });
            storage.getState().setAutomationRuns('auto-target', [runTargetA], null);
            storage.getState().setAutomationRuns('auto-other', [runOtherA], null);

            const projectSpy = vi.spyOn(workflowRuns, 'resolveAutomationRunProjections');
            const keySpy = vi.spyOn(workflowRuns, 'workflowRunStoreKey');

            let runsCommits = 0;
            let singleCommits = 0;
            let latestRuns: AutomationDefinitionRun[] = [];
            const latestSingle: { current: AutomationDefinitionRun | null } = { current: null };

            const RunsProbe = React.memo(function RunsProbe() {
                latestRuns = useAutomationRuns('auto-target');
                return null;
            });

            const SingleRunProbe = React.memo(function SingleRunProbe() {
                latestSingle.current = useAutomationRunById('run-target');
                return null;
            });

            const screen = await renderScreen(
                <>
                    <React.Profiler id="automation-runs" onRender={() => { runsCommits += 1; }}>
                        <RunsProbe />
                    </React.Profiler>
                    <React.Profiler id="automation-run-by-id" onRender={() => { singleCommits += 1; }}>
                        <SingleRunProbe />
                    </React.Profiler>
                </>,
            );

            try {
                expect(latestRuns.map((r) => `${r.id}:${r.state}`)).toEqual(['run-target:running']);
                expect(latestSingle.current?.state).toBe('running');

                runsCommits = 0;
                singleCommits = 0;
                projectSpy.mockClear();
                keySpy.mockClear();

                // 1. Unrelated Automation & WorkflowRun churn via real store actions -> 0 commits & 0 selector projections
                for (let step = 1; step <= 15; step += 1) {
                    await act(async () => {
                        storage.getState().upsertAutomationRun(createAutomationRunFixture({
                            id: `run-other-${step}`,
                            automationId: 'auto-other',
                            state: 'succeeded',
                            createdAt: 100 + step,
                            updatedAt: 100 + step,
                        }));
                    });
                }
                expect(runsCommits).toBe(0);
                expect(singleCommits).toBe(0);
                expect(projectSpy).toHaveBeenCalledTimes(0);
                expect(keySpy.mock.calls.filter(([id]) => id === 'run-target')).toHaveLength(0);

                // 2. Changed-row positive control: target run advances running -> succeeded
                await act(async () => {
                    storage.getState().upsertAutomationRun(createAutomationRunFixture({
                        id: 'run-target',
                        automationId: 'auto-target',
                        state: 'succeeded',
                        updatedAt: 200,
                    }));
                });
                expect(runsCommits).toBeGreaterThan(0);
                expect(singleCommits).toBeGreaterThan(0);
                expect(latestRuns.map((r) => `${r.id}:${r.state}`)).toEqual(['run-target:succeeded']);
                expect(latestSingle.current?.state).toBe('succeeded');

                // 3. Home / Account scope switch control (scopeA -> scopeB) with zero cross-Account leakage
                const runTargetB = createAutomationRunFixture({
                    id: 'run-target',
                    automationId: 'auto-target',
                    state: 'queued',
                    updatedAt: 300,
                });
                await act(async () => {
                    publishAppliedActiveServerSnapshot({
                        serverId: scopeB.serverId,
                        serverUrl: 'https://home-b.test',
                        generation: previousApplied.generation + 2,
                    });
                    storage.setState({ profileScope: scopeB });
                });
                // Before Home B has seeded run-target, scopeA's row must NOT leak into scopeB
                expect(latestSingle.current).toBeNull();
                expect(latestRuns).toEqual([]);

                await act(async () => {
                    storage.getState().setAutomationRuns('auto-target', [runTargetB], null);
                });
                expect(latestRuns.map((r) => `${r.id}:${r.state}`)).toEqual(['run-target:queued']);
                expect(latestSingle.current?.state).toBe('queued');

                runsCommits = 0;
                singleCommits = 0;
                projectSpy.mockClear();
                keySpy.mockClear();
                await act(async () => {
                    storage.getState().upsertAutomationRun(createAutomationRunFixture({
                        id: 'run-other-home-b',
                        automationId: 'auto-other',
                        state: 'failed',
                        updatedAt: 310,
                    }));
                });
                expect(runsCommits).toBe(0);
                expect(singleCommits).toBe(0);
                expect(projectSpy).toHaveBeenCalledTimes(0);
                expect(keySpy.mock.calls.filter(([id]) => id === 'run-target')).toHaveLength(0);

                // 4. Recovery control: removeAutomation + removeWorkflowRun -> empty/null -> re-seed recovers
                await act(async () => {
                    storage.getState().removeAutomation('auto-target');
                    storage.getState().removeWorkflowRun('run-target', scopeB);
                });
                expect(latestRuns).toEqual([]);
                expect(latestSingle.current).toBeNull();

                await act(async () => {
                    storage.getState().setAutomationRuns('auto-target', [
                        createAutomationRunFixture({
                            id: 'run-target',
                            automationId: 'auto-target',
                            state: 'running',
                            updatedAt: 400,
                        }),
                    ], null);
                });
                expect(latestRuns.map((r) => `${r.id}:${r.state}`)).toEqual(['run-target:running']);
                expect(latestSingle.current?.state).toBe('running');
            } finally {
                await screen.unmount();
            }
        } finally {
            retireActiveServerAccountScopeLifetime();
            storage.setState(initialStorageState, true);
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });
});
