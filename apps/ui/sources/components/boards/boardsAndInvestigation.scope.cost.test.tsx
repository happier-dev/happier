import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createReducer } from '@happier-dev/session-core/reducer';
import type { Message } from '@happier-dev/session-core/messages';
import type { TriageFailureSubjectV1 } from '@happier-dev/triage-protocol/v1';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        ensureSessionVisibleForMessageRoute: vi.fn(async () => ({ kind: 'available' as const })),
        hydrateSessionListRows: vi.fn(async () => undefined),
        refreshArtifactsByIds: vi.fn(async () => undefined),
    },
}));

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { useBoardAddSources, type BoardHomes } from './model/useBoardContent';
import { useInvestigationSessionResult } from '@/hooks/inbox/useInvestigationSessionResult';
import { failureInvestigationSubjectKey, type createAccountNoticeInvestigation } from '@/hooks/inbox/accountNoticeInvestigation';

const baselineState = storage.getState();

afterEach(async () => {
    await standardCleanup();
    storage.setState(baselineState, true);
    vi.restoreAllMocks();
});

async function flushMicrotasks(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('useBoardAddSources and useInvestigationSessionResult subscription scope cost contracts', () => {
    it('useBoardAddSources: 0 commits on unmounted Home and resource-only churn, updates mounted machines, switches Homes, and recovers on remove/re-seed', async () => {
        const machineA1 = createMachineFixture({
            id: 'mach-a1',
            presenceProtocolVersion: 1,
            active: true,
            activeAt: 1_000,
            metadata: { host: 'box-a1', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/h', homeDir: '/h', displayName: 'Box A1' },
        });
        const machineUnmounted = createMachineFixture({
            id: 'mach-u1',
            presenceProtocolVersion: 1,
            active: true,
            activeAt: 1_000,
            metadata: { host: 'box-u1', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/h', homeDir: '/h', displayName: 'Box U1' },
        });
        const machineB1 = createMachineFixture({
            id: 'mach-b1',
            presenceProtocolVersion: 1,
            active: true,
            activeAt: 1_000,
            metadata: { host: 'box-b1', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/h', homeDir: '/h', displayName: 'Box B1' },
        });

        storage.setState({
            concurrentSessionListCacheByServerId: {
                'home-a': { serverName: 'Home A', listObservation: { phase: 'ready', lastSuccessAt: 1_000 } } as never,
                'home-b': { serverName: 'Home B', listObservation: { phase: 'ready', lastSuccessAt: 1_000 } } as never,
                'home-unmounted': { serverName: 'Unmounted', listObservation: { phase: 'ready', lastSuccessAt: 1_000 } } as never,
            },
            machineListByServerId: {
                'home-a': [machineA1],
                'home-b': [machineB1],
                'home-unmounted': [machineUnmounted],
            },
            machineListStatusByServerId: {
                'home-a': 'idle',
                'home-b': 'idle',
                'home-unmounted': 'idle',
            },
        });

        const homesA: BoardHomes = {
            activeServerId: 'home-a',
            mountedServerIds: ['home-a'],
            isHomeMounted: (id) => id === 'home-a',
        };
        const homesB: BoardHomes = {
            activeServerId: 'home-b',
            mountedServerIds: ['home-b'],
            isHomeMounted: (id) => id === 'home-b',
        };

        const probe: { latest: ReturnType<typeof useBoardAddSources> | null } = { latest: null };
        let profilerCommits = 0;

        function Harness({ homes }: Readonly<{ homes: BoardHomes }>) {
            probe.latest = useBoardAddSources(homes);
            return null;
        }

        function Tree({ homes }: Readonly<{ homes: BoardHomes }>) {
            return (
                <React.Profiler
                    id="board-add-sources-scope"
                    onRender={() => {
                        profilerCommits += 1;
                    }}
                >
                    <Harness homes={homes} />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<Tree homes={homesA} />);
        try {
            expect(probe.latest?.machineLists['home-a']?.map((machine) => machine.id)).toEqual(['mach-a1']);

            // Control 1: Unrelated store mutations (15 unmounted-Home machine writes + 10 unrelated session writes + 5 daemon-resource-only writes) -> 0 commits.
            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 15; i += 1) {
                    const updatedUnmounted = createMachineFixture({
                        id: `mach-u-${i}`,
                        presenceProtocolVersion: 1,
                        active: true,
                        activeAt: 2_000 + i,
                    });
                    storage.setState((prev) => ({
                        machineListByServerId: {
                            ...prev.machineListByServerId,
                            'home-unmounted': [updatedUnmounted],
                        },
                    }));
                }
                for (let i = 0; i < 10; i += 1) {
                    storage.getState().applySessions([
                        createSessionFixture({ id: `unrelated-sess-${i}`, serverId: 'home-unmounted', seq: i + 1 }),
                    ]);
                }
                for (let i = 0; i < 5; i += 1) {
                    const resourceTick = {
                        ...machineA1,
                        seq: 10 + i,
                        daemonStateVersion: 10 + i,
                        updatedAt: 3_000 + i,
                    };
                    storage.setState((prev) => ({
                        machineListByServerId: {
                            ...prev.machineListByServerId,
                            'home-a': [resourceTick],
                        },
                    }));
                }
            });
            await flushMicrotasks();

            expect(
                profilerCommits,
                'unmounted-Home machine writes, unrelated sessions, and resource-only ticks must cause 0 commits',
            ).toBe(0);
            expect(probe.latest?.machineLists['home-unmounted']).toBeUndefined();

            // Control 2: Changed-row positive control — adding a visible machine (and filtering a revoked tombstone) updates immediately.
            const machineA2 = createMachineFixture({
                id: 'mach-a2',
                presenceProtocolVersion: 1,
                active: true,
                activeAt: 4_000,
            });
            const revokedA = createMachineFixture({
                id: 'mach-a-revoked',
                presenceProtocolVersion: 1,
                active: false,
                activeAt: 4_000,
                revokedAt: 4_000,
            });
            profilerCommits = 0;
            await act(async () => {
                storage.setState((prev) => ({
                    machineListByServerId: {
                        ...prev.machineListByServerId,
                        'home-a': [machineA1, machineA2, revokedA],
                    },
                }));
            });
            expect(profilerCommits).toBeGreaterThan(0);
            expect(probe.latest?.machineLists['home-a']?.map((machine) => machine.id)).toEqual(['mach-a1', 'mach-a2']);

            // Control 3: Scope / Home switch cleanly moves from home-a to home-b with zero stale home-a data and 0 wakes on retired home-a.
            await screen.update(<Tree homes={homesB} />);
            expect(probe.latest?.machineLists['home-b']?.map((machine) => machine.id)).toEqual(['mach-b1']);
            expect(probe.latest?.machineLists['home-a']).toBeUndefined();

            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    storage.setState((prev) => ({
                        machineListByServerId: {
                            ...prev.machineListByServerId,
                            'home-a': [createMachineFixture({ id: `mach-retired-${i}`, presenceProtocolVersion: 1 })],
                        },
                    }));
                }
            });
            await flushMicrotasks();
            expect(profilerCommits, 'retired Home machine writes must cause 0 commits').toBe(0);

            // Control 4: Removal / re-seed recovery control on home-b.
            profilerCommits = 0;
            await act(async () => {
                storage.setState((prev) => {
                    const next = { ...prev.machineListByServerId };
                    delete next['home-b'];
                    return { machineListByServerId: next };
                });
            });
            expect(profilerCommits).toBeGreaterThan(0);
            expect(probe.latest?.machineLists['home-b']).toBeUndefined();

            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    storage.setState((prev) => ({
                        machineListByServerId: {
                            ...prev.machineListByServerId,
                            'home-unmounted': [createMachineFixture({ id: `mach-u-removed-${i}`, presenceProtocolVersion: 1 })],
                        },
                    }));
                }
            });
            expect(profilerCommits, 'unmounted-Home churn while target is missing must cause 0 commits').toBe(0);

            const machineBRecovered = createMachineFixture({
                id: 'mach-b-recovered',
                presenceProtocolVersion: 1,
                active: true,
                activeAt: 6_000,
            });
            profilerCommits = 0;
            await act(async () => {
                storage.setState((prev) => ({
                    machineListByServerId: {
                        ...prev.machineListByServerId,
                        'home-b': [machineBRecovered],
                    },
                }));
            });
            expect(profilerCommits).toBeGreaterThan(0);
            expect(probe.latest?.machineLists['home-b']?.map((machine) => machine.id)).toEqual(['mach-b-recovered']);

            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    storage.setState((prev) => ({
                        machineListByServerId: {
                            ...prev.machineListByServerId,
                            'home-unmounted': [createMachineFixture({ id: `mach-u-post-${i}`, presenceProtocolVersion: 1 })],
                        },
                    }));
                }
            });
            expect(profilerCommits, 'unmounted-Home churn after recovery must remain at 0 commits').toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('useInvestigationSessionResult: 0 commits on non-result linked-session churn, updates on turn completion, switches subjects cleanly, and recovers on delete/re-seed', async () => {
        const subject1: TriageFailureSubjectV1 = {
            kind: 'deploymentReceipt',
            serverId: 'home-inv-a',
            environmentId: 'env-1',
            deploymentId: 'dep-1',
        };
        const subject2: TriageFailureSubjectV1 = {
            kind: 'deploymentReceipt',
            serverId: 'home-inv-b',
            environmentId: 'env-2',
            deploymentId: 'dep-2',
        };
        const linkedByKey = new Map<string, ActionSessionAddressV1>([
            [failureInvestigationSubjectKey(subject1), { serverId: 'home-inv-a', sessionId: 'sess-inv-1' }],
            [failureInvestigationSubjectKey(subject2), { serverId: 'home-inv-b', sessionId: 'sess-inv-2' }],
        ]);
        const owner = {
            readLinkedSession: async (subject: TriageFailureSubjectV1) =>
                linkedByKey.get(failureInvestigationSubjectKey(subject)) ?? null,
        } as unknown as ReturnType<typeof createAccountNoticeInvestigation>;

        const running1 = createSessionFixture({
            id: 'sess-inv-1',
            serverId: 'home-inv-a',
            encryptionMode: 'e2ee',
            encryptedContentAvailability: 'ready',
            latestTurnId: 'turn-1',
            latestTurnStatus: 'in_progress',
            sessionTurns: {
                v: 1,
                sessionId: 'sess-inv-1',
                updatedAt: 100,
                turns: [{ turnId: 'turn-1', startedAt: 100, updatedAt: 100, status: 'in_progress', transcriptAnchors: {} }],
            },
        });
        const msg1: Message = {
            kind: 'agent-text',
            id: 'msg-inv-1',
            localId: null,
            seq: 10,
            createdAt: 200,
            text: 'Root cause isolated for deployment 1.',
        };
        const msg2: Message = {
            kind: 'agent-text',
            id: 'msg-inv-2',
            localId: null,
            seq: 20,
            createdAt: 300,
            text: 'Root cause isolated for deployment 2.',
        };
        const completed2 = createSessionFixture({
            id: 'sess-inv-2',
            serverId: 'home-inv-b',
            encryptionMode: 'e2ee',
            encryptedContentAvailability: 'ready',
            latestTurnId: 'turn-2',
            latestTurnStatus: 'completed',
            lastTurnCompletedAt: 300,
            sessionTurns: {
                v: 1,
                sessionId: 'sess-inv-2',
                updatedAt: 300,
                turns: [{
                    turnId: 'turn-2',
                    startedAt: 250,
                    updatedAt: 300,
                    status: 'completed',
                    terminalAt: 300,
                    transcriptAnchors: { finalAssistantMessageSeq: 20 },
                }],
            },
        });
        const unrelatedSession = createSessionFixture({
            id: 'sess-unrelated-inv',
            serverId: 'home-inv-a',
            seq: 1,
        });

        storage.setState({
            profileScope: { serverId: 'home-inv-a', accountId: 'account-inv-a' },
            sessions: {
                'sess-inv-1': running1,
                'sess-inv-2': completed2,
                'sess-unrelated-inv': unrelatedSession,
            },
            sessionListRowsByServerId: {
                'home-inv-a': { 'sess-inv-1': buildSessionListRenderableFromSession(running1) },
                'home-inv-b': { 'sess-inv-2': buildSessionListRenderableFromSession(completed2) },
            },
            sessionMessages: {
                'sess-inv-1': {
                    messageIdsOldestFirst: [msg1.id],
                    messagesById: { [msg1.id]: msg1 },
                    messagesMap: { [msg1.id]: msg1 },
                    reducerState: createReducer(),
                    latestThinkingMessageId: null,
                    latestThinkingMessageActivityAtMs: null,
                    messagesVersion: 1,
                    isLoaded: true,
                },
                'sess-inv-2': {
                    messageIdsOldestFirst: [msg2.id],
                    messagesById: { [msg2.id]: msg2 },
                    messagesMap: { [msg2.id]: msg2 },
                    reducerState: createReducer(),
                    latestThinkingMessageId: null,
                    latestThinkingMessageActivityAtMs: null,
                    messagesVersion: 1,
                    isLoaded: true,
                },
            },
        });

        const probe: { latest: ReturnType<typeof useInvestigationSessionResult> } = { latest: null };
        let profilerCommits = 0;

        function Harness({ subject }: Readonly<{ subject: TriageFailureSubjectV1 }>) {
            probe.latest = useInvestigationSessionResult(owner, subject, null);
            return null;
        }

        function Tree({ subject }: Readonly<{ subject: TriageFailureSubjectV1 }>) {
            return (
                <React.Profiler
                    id="investigation-session-result-scope"
                    onRender={() => {
                        profilerCommits += 1;
                    }}
                >
                    <Harness subject={subject} />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<Tree subject={subject1} />);
        try {
            await vi.waitFor(() => expect(probe.latest?.session.sessionId).toBe('sess-inv-1'));
            expect(probe.latest?.result.output).toBeUndefined();

            // Control 1: 15 non-result writes on linked sess-inv-1 + 10 writes on unrelated session -> 0 commits.
            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 15; i += 1) {
                    const current = storage.getState().sessions['sess-inv-1']!;
                    storage.getState().applySessions([{
                        ...current,
                        seq: 2 + i,
                        updatedAt: 1_000 + i,
                        activeAt: 1_000 + i,
                        draft: `typing-note-${i}`,
                        thinking: i % 2 === 0,
                        thinkingAt: 1_000 + i,
                        permissionMode: i % 2 === 0 ? 'default' : 'plan',
                    }]);
                }
                for (let i = 0; i < 10; i += 1) {
                    const other = storage.getState().sessions['sess-unrelated-inv']!;
                    storage.getState().applySessions([{
                        ...other,
                        seq: 2 + i,
                        updatedAt: 2_000 + i,
                        draft: `other-${i}`,
                    }]);
                }
            });
            await flushMicrotasks();

            expect(
                profilerCommits,
                'non-result fields on linked session and unrelated session churn must cause 0 commits',
            ).toBe(0);

            // Control 2: Changed-row positive control — completing turn-1 immediately surfaces result.output and messageRef.
            profilerCommits = 0;
            await act(async () => {
                const current = storage.getState().sessions['sess-inv-1']!;
                storage.getState().applySessions([{
                    ...current,
                    seq: 100,
                    updatedAt: 3_000,
                    latestTurnStatus: 'completed',
                    lastTurnCompletedAt: 3_000,
                    sessionTurns: {
                        v: 1,
                        sessionId: 'sess-inv-1',
                        updatedAt: 3_000,
                        turns: [{
                            turnId: 'turn-1',
                            startedAt: 100,
                            updatedAt: 3_000,
                            status: 'completed',
                            terminalAt: 3_000,
                            transcriptAnchors: { finalAssistantMessageSeq: 10 },
                        }],
                    },
                }]);
            });
            await vi.waitFor(() => expect(probe.latest?.result.output?.text).toBe(msg1.text));
            expect(probe.latest?.messageRef?.messageId).toBe('msg-inv-1');
            expect(profilerCommits).toBeGreaterThan(0);

            // Control 3: Scope / subject switch moves cleanly to subject2 / home-inv-b with 0 wakes on retired sess-inv-1.
            await act(async () => {
                storage.setState({ profileScope: { serverId: 'home-inv-b', accountId: 'account-inv-b' } });
            });
            await screen.update(<Tree subject={subject2} />);
            await vi.waitFor(() => {
                expect(probe.latest?.session.sessionId).toBe('sess-inv-2');
                expect(probe.latest?.result.output?.text).toBe(msg2.text);
                expect(probe.latest?.messageRef?.messageId).toBe('msg-inv-2');
            });

            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    const retired = storage.getState().sessions['sess-inv-1']!;
                    storage.getState().applySessions([{
                        ...retired,
                        seq: 200 + i,
                        updatedAt: 4_000 + i,
                        latestTurnId: `retired-turn-${i}`,
                    }]);
                }
            });
            await flushMicrotasks();
            expect(profilerCommits, 'retired linked session churn must cause 0 commits').toBe(0);

            // Control 4: Removal / re-seed recovery control on sess-inv-2.
            profilerCommits = 0;
            await act(async () => {
                storage.getState().deleteSession('sess-inv-2', 'home-inv-b');
            });
            await vi.waitFor(() => {
                expect(probe.latest?.result.output).toBeUndefined();
                expect(probe.latest?.messageRef).toBeNull();
            });
            expect(profilerCommits).toBeGreaterThan(0);

            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    const other = storage.getState().sessions['sess-unrelated-inv']!;
                    storage.getState().applySessions([{ ...other, seq: 300 + i, draft: `deleted-churn-${i}` }]);
                }
            });
            await flushMicrotasks();
            expect(profilerCommits, 'unrelated churn while target session is deleted must cause 0 commits').toBe(0);

            profilerCommits = 0;
            await act(async () => {
                storage.setState((prev) => {
                    const { ['sess-inv-2']: _tombstone, ...remainingDeleted } = prev.deletedSessionIds;
                    return {
                        deletedSessionIds: remainingDeleted,
                        sessionMessages: {
                            ...prev.sessionMessages,
                            'sess-inv-2': {
                                messageIdsOldestFirst: [msg2.id],
                                messagesById: { [msg2.id]: msg2 },
                                messagesMap: { [msg2.id]: msg2 },
                                reducerState: createReducer(),
                                latestThinkingMessageId: null,
                                latestThinkingMessageActivityAtMs: null,
                                messagesVersion: 1,
                                isLoaded: true,
                            },
                        },
                    };
                });
                storage.getState().applySessions([completed2]);
            });
            await vi.waitFor(() => {
                expect(probe.latest?.result.output?.text).toBe(msg2.text);
                expect(probe.latest?.messageRef?.messageId).toBe('msg-inv-2');
            });
            expect(profilerCommits).toBeGreaterThan(0);

            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    const current2 = storage.getState().sessions['sess-inv-2']!;
                    storage.getState().applySessions([{
                        ...current2,
                        seq: 400 + i,
                        updatedAt: 5_000 + i,
                        draft: `post-recover-${i}`,
                        thinking: i % 2 === 0,
                    }]);
                }
            });
            await flushMicrotasks();
            expect(profilerCommits, 'non-result churn on recovered linked session must remain at 0 commits').toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
