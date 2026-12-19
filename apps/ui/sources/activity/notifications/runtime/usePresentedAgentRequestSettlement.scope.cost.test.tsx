import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

type PresentedNoticeFixture = Readonly<{
    request: Readonly<{
        identifier: string;
        content: Readonly<{
            data: Readonly<{
                kind: 'permission' | 'user_action';
                accountId: string;
                serverId: string;
                serverUrl: string;
                sessionId: string;
                requestId: string;
                turnId: string;
            }>;
        }>;
    }>;
}>;

const notificationBoundary = vi.hoisted(() => ({
    inventory: [] as PresentedNoticeFixture[],
    dismissed: [] as string[],
    sweepCount: 0,
    receivedListener: null as (() => void) | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'ios' },
    });
});

vi.mock('@/utils/platform/loadExpoNotifications', () => ({
    loadExpoNotifications: vi.fn(async () => ({
        getPresentedNotificationsAsync: vi.fn(async () => {
            notificationBoundary.sweepCount += 1;
            return [...notificationBoundary.inventory];
        }),
        dismissNotificationAsync: vi.fn(async (identifier: string) => {
            notificationBoundary.dismissed.push(identifier);
            notificationBoundary.inventory = notificationBoundary.inventory.filter(
                (item) => item.request.identifier !== identifier,
            );
        }),
        addNotificationReceivedListener: vi.fn((listener: () => void) => {
            notificationBoundary.receivedListener = listener;
            return {
                remove: vi.fn(() => {
                    if (notificationBoundary.receivedListener === listener) {
                        notificationBoundary.receivedListener = null;
                    }
                }),
            };
        }),
    })),
}));

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { resetServerProfilesRuntimeForTests, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import {
    publishAppliedActiveServerRuntimeAvailability,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { usePresentedAgentRequestSettlement } from './usePresentedAgentRequestSettlement';

function makeNotice(params: Readonly<{
    identifier: string;
    accountId: string;
    serverId: string;
    serverUrl: string;
    sessionId: string;
    requestId: string;
    turnId: string;
}>): PresentedNoticeFixture {
    return {
        request: {
            identifier: params.identifier,
            content: {
                data: {
                    kind: 'permission',
                    accountId: params.accountId,
                    serverId: params.serverId,
                    serverUrl: params.serverUrl,
                    sessionId: params.sessionId,
                    requestId: params.requestId,
                    turnId: params.turnId,
                },
            },
        },
    };
}

function makePendingAgentState(requestId: string, turnId: string) {
    return {
        controlledByUser: false,
        requests: {
            [requestId]: {
                tool: 'Bash',
                arguments: { command: 'ls' },
                createdAt: 1_000,
                turnId,
            },
        },
        completedRequests: {},
    };
}

function makeSettledAgentState(requestId: string, turnId: string) {
    return {
        controlledByUser: false,
        requests: {},
        completedRequests: {
            [requestId]: {
                tool: 'Bash',
                arguments: { command: 'ls' },
                createdAt: 1_000,
                completedAt: 2_000,
                status: 'approved' as const,
                turnId,
            },
        },
    };
}

async function flushMicrotasks(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('usePresentedAgentRequestSettlement subscription scope cost contract', () => {
    const baselineState = storage.getState();

    beforeEach(() => {
        notificationBoundary.inventory = [];
        notificationBoundary.dismissed = [];
        notificationBoundary.sweepCount = 0;
        notificationBoundary.receivedListener = null;
        resetServerProfilesRuntimeForTests();
        storage.setState(baselineState, true);
    });

    afterEach(async () => {
        await standardCleanup();
        publishAppliedActiveServerRuntimeAvailability(false);
        resetServerProfilesRuntimeForTests();
        storage.setState(baselineState, true);
        vi.restoreAllMocks();
    });

    it('keeps 0 session wakes with 0 notices or unrelated churn, settles targeted requests, switches Homes cleanly, and recovers on remove/re-seed', async () => {
        const homeA = await upsertServerProfile({ serverUrl: 'https://settlement-home-a.test', name: 'Home A' });
        const homeB = await upsertServerProfile({ serverUrl: 'https://settlement-home-b.test', name: 'Home B' });

        publishAppliedActiveServerSnapshot({ serverId: homeA.id, serverUrl: homeA.serverUrl, generation: 1 }, true);
        storage.setState({ profileScope: { serverId: homeA.id, accountId: 'account-a' } });

        const realSubscribe = storage.subscribe.bind(storage);
        let sessionListenerWakes = 0;
        vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => {
            const watchesSessions = scope === undefined || scope.sessions !== undefined;
            if (!watchesSessions) {
                return realSubscribe(listener, scope);
            }
            return realSubscribe((state, previous) => {
                sessionListenerWakes += 1;
                listener(state, previous);
            }, scope);
        });

        let reconcile: (() => void) | null = null;
        let profilerCommits = 0;

        function Harness() {
            reconcile = usePresentedAgentRequestSettlement();
            return null;
        }

        const screen = await renderScreen(
            <React.Profiler
                id="presented-agent-request-settlement"
                onRender={() => {
                    profilerCommits += 1;
                }}
            >
                <Harness />
            </React.Profiler>,
        );

        try {
            await vi.waitFor(() => expect(notificationBoundary.sweepCount).toBeGreaterThanOrEqual(1));

            // Control 1a: 0 notices presented -> 0 session listener wakes, 0 sweeps, 0 commits across 15 session writes.
            const sessionA1 = createSessionFixture({
                id: 'sess-a1',
                serverId: homeA.id,
                seq: 1,
                updatedAt: 1_000,
                agentState: makePendingAgentState('req-a1', 'turn-a1'),
            });
            const unrelated = Array.from({ length: 10 }, (_, i) => createSessionFixture({
                id: `sess-unrelated-${i}`,
                serverId: homeA.id,
                seq: 1,
                updatedAt: 1_000,
            }));
            await act(async () => {
                storage.getState().applySessions([sessionA1, ...unrelated]);
            });
            await flushMicrotasks();

            sessionListenerWakes = 0;
            notificationBoundary.sweepCount = 0;
            profilerCommits = 0;

            await act(async () => {
                for (let i = 0; i < 15; i += 1) {
                    const target = unrelated[i % unrelated.length]!;
                    storage.getState().applySessions([{
                        ...target,
                        seq: 2 + i,
                        updatedAt: 2_000 + i,
                        draft: `draft-${i}`,
                        thinking: i % 2 === 0,
                    }]);
                }
            });
            await flushMicrotasks();

            expect(sessionListenerWakes, '0 notices presented must register 0 session store wakes').toBe(0);
            expect(notificationBoundary.sweepCount, '0 notices presented must trigger 0 OS inventory sweeps').toBe(0);
            expect(profilerCommits, 'session churn must cause 0 React commits').toBe(0);

            // Control 1b: 1 unsettled notice on sess-a1 -> 0 wakes on unrelated sessions, 0 sweeps on non-settlement edits to sess-a1.
            notificationBoundary.inventory = [
                makeNotice({
                    identifier: 'notif-a1-r1',
                    accountId: 'account-a',
                    serverId: homeA.id,
                    serverUrl: homeA.serverUrl,
                    sessionId: 'sess-a1',
                    requestId: 'req-a1',
                    turnId: 'turn-a1',
                }),
            ];
            await act(async () => {
                reconcile?.();
            });
            await vi.waitFor(() => expect(notificationBoundary.sweepCount).toBeGreaterThanOrEqual(1));
            expect(notificationBoundary.dismissed).toEqual([]);

            sessionListenerWakes = 0;
            notificationBoundary.sweepCount = 0;
            profilerCommits = 0;

            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    const target = unrelated[i]!;
                    storage.getState().applySessions([{
                        ...target,
                        seq: 50 + i,
                        updatedAt: 5_000 + i,
                        draft: `other-churn-${i}`,
                    }]);
                }
            });
            await flushMicrotasks();

            expect(sessionListenerWakes, 'unrelated sessions must cause 0 wakes while watching sess-a1').toBe(0);
            expect(notificationBoundary.sweepCount, 'unrelated sessions must cause 0 sweeps').toBe(0);

            const currentA1 = storage.getState().sessions['sess-a1']!;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    storage.getState().applySessions([{
                        ...currentA1,
                        seq: 100 + i,
                        updatedAt: 10_000 + i,
                        activeAt: 10_000 + i,
                        draft: `typing-${i}`,
                        thinking: i % 2 === 0,
                        metadata: { ...currentA1.metadata!, name: `Renamed ${i}` },
                    }]);
                }
            });
            await flushMicrotasks();

            expect(notificationBoundary.sweepCount, 'non-settlement fields on watched session must cause 0 sweeps').toBe(0);
            expect(profilerCommits).toBe(0);

            // Control 2: Relevant settlement mutation immediately dismisses notif-a1-r1 and retires sess-a1 watch.
            await act(async () => {
                storage.getState().applySessions([{
                    ...storage.getState().sessions['sess-a1']!,
                    seq: 200,
                    updatedAt: 20_000,
                    agentStateVersion: 2,
                    agentState: makeSettledAgentState('req-a1', 'turn-a1'),
                }]);
            });
            await vi.waitFor(() => expect(notificationBoundary.dismissed).toContain('notif-a1-r1'));
            await flushMicrotasks();

            sessionListenerWakes = 0;
            notificationBoundary.sweepCount = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    storage.getState().applySessions([{
                        ...storage.getState().sessions['sess-a1']!,
                        seq: 210 + i,
                        updatedAt: 21_000 + i,
                        draft: `post-dismiss-${i}`,
                    }]);
                }
            });
            await flushMicrotasks();

            expect(sessionListenerWakes, 'dismissed session must retire its session subscription immediately').toBe(0);
            expect(notificationBoundary.sweepCount).toBe(0);

            // Control 3: Scope / Home / Account switch settles Home B's notice without settling Home A's retired notice.
            const sessionA2 = createSessionFixture({
                id: 'sess-a2',
                serverId: homeA.id,
                seq: 1,
                updatedAt: 30_000,
                agentState: makeSettledAgentState('req-a2', 'turn-a2'),
            });
            const sessionB1 = createSessionFixture({
                id: 'sess-b1',
                serverId: homeB.id,
                seq: 1,
                updatedAt: 30_000,
                agentState: makeSettledAgentState('req-b1', 'turn-b1'),
            });
            await act(async () => {
                storage.getState().applySessions([sessionA2, sessionB1]);
            });

            notificationBoundary.inventory = [
                makeNotice({
                    identifier: 'notif-a2-retired-scope',
                    accountId: 'account-a',
                    serverId: homeA.id,
                    serverUrl: homeA.serverUrl,
                    sessionId: 'sess-a2',
                    requestId: 'req-a2',
                    turnId: 'turn-a2',
                }),
                makeNotice({
                    identifier: 'notif-b1-active-scope',
                    accountId: 'account-b',
                    serverId: homeB.id,
                    serverUrl: homeB.serverUrl,
                    sessionId: 'sess-b1',
                    requestId: 'req-b1',
                    turnId: 'turn-b1',
                }),
            ];

            await act(async () => {
                publishAppliedActiveServerSnapshot({ serverId: homeB.id, serverUrl: homeB.serverUrl, generation: 2 }, true);
                storage.setState({ profileScope: { serverId: homeB.id, accountId: 'account-b' } });
            });
            await vi.waitFor(() => expect(notificationBoundary.dismissed).toContain('notif-b1-active-scope'));
            expect(notificationBoundary.dismissed).not.toContain('notif-a2-retired-scope');

            // Clear Home A notice from OS inventory and verify retired Home A churn stays at 0 wakes.
            notificationBoundary.inventory = [];
            await act(async () => {
                reconcile?.();
            });
            await flushMicrotasks();

            sessionListenerWakes = 0;
            notificationBoundary.sweepCount = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    storage.getState().applySessions([{
                        ...storage.getState().sessions['sess-a1']!,
                        seq: 300 + i,
                        updatedAt: 31_000 + i,
                        draft: `retired-home-churn-${i}`,
                    }]);
                }
            });
            await flushMicrotasks();

            expect(sessionListenerWakes, 'retired Home churn must cause 0 wakes').toBe(0);
            expect(notificationBoundary.sweepCount).toBe(0);

            // Control 4: Removal / re-seed recovery control on Home B.
            const sessionB2 = createSessionFixture({
                id: 'sess-b2',
                serverId: homeB.id,
                seq: 1,
                updatedAt: 40_000,
                agentState: makePendingAgentState('req-b2', 'turn-b2'),
            });
            await act(async () => {
                storage.getState().applySessions([sessionB2]);
            });
            notificationBoundary.inventory = [
                makeNotice({
                    identifier: 'notif-b2-recovery',
                    accountId: 'account-b',
                    serverId: homeB.id,
                    serverUrl: homeB.serverUrl,
                    sessionId: 'sess-b2',
                    requestId: 'req-b2',
                    turnId: 'turn-b2',
                }),
            ];
            await act(async () => {
                reconcile?.();
            });
            await vi.waitFor(() => expect(notificationBoundary.sweepCount).toBeGreaterThanOrEqual(1));
            expect(notificationBoundary.dismissed).not.toContain('notif-b2-recovery');

            notificationBoundary.sweepCount = 0;
            await act(async () => {
                storage.getState().deleteSession('sess-b2', homeB.id);
            });
            await flushMicrotasks();
            expect(notificationBoundary.sweepCount, 'deleting watched session cannot prove settlement and must not sweep').toBe(0);
            expect(notificationBoundary.dismissed).not.toContain('notif-b2-recovery');

            sessionListenerWakes = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    storage.getState().applySessions([{
                        ...unrelated[i]!,
                        seq: 400 + i,
                        updatedAt: 41_000 + i,
                    }]);
                }
            });
            await flushMicrotasks();
            expect(sessionListenerWakes, 'unrelated churn while target is deleted must cause 0 wakes').toBe(0);

            // Re-seed sess-b2 with settled completion -> immediately dismisses notif-b2-recovery.
            await act(async () => {
                storage.getState().applySessions([{
                    ...sessionB2,
                    seq: 2,
                    updatedAt: 42_000,
                    agentStateVersion: 2,
                    agentState: makeSettledAgentState('req-b2', 'turn-b2'),
                }]);
            });
            await vi.waitFor(() => expect(notificationBoundary.dismissed).toContain('notif-b2-recovery'));
            await flushMicrotasks();

            sessionListenerWakes = 0;
            notificationBoundary.sweepCount = 0;
            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) {
                    storage.getState().applySessions([{
                        ...storage.getState().sessions['sess-b2']!,
                        seq: 450 + i,
                        updatedAt: 45_000 + i,
                        draft: `recovered-churn-${i}`,
                    }]);
                }
            });
            await flushMicrotasks();

            expect(sessionListenerWakes, 'after recovery dismissal, subsequent churn must stay at 0 wakes').toBe(0);
            expect(notificationBoundary.sweepCount).toBe(0);
            expect(profilerCommits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
