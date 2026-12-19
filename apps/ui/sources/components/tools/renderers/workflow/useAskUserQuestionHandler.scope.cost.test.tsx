import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { observeStorageSubscriptionDeliveries } from '@/dev/testkit/performance/storageSubscriptionCensus';
import type { SessionQuestionContextV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import type { SessionQuestionHandlerV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import type { AskUserQuestionHandler } from './askUserQuestionCardState';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

const { storage } = await import('@/sync/domains/state/storageStore');
const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
const { useAskUserQuestionHandler } = await import('./useAskUserQuestionHandler');

const initialState = storage.getState();
let activeScope: Awaited<ReturnType<typeof activateStorageAccountScope>> | null = null;

function isQuestionHandlerStoragePath(paths: readonly (readonly PropertyKey[])[]): boolean {
    return paths.some((path) => path[0] === 'state' && (path[1] === 'sessions' || path[1] === 'sessionListRowsByServerId'));
}

const NON_LASTING_QUESTION: SessionQuestionContextV1 = { mode: 'wait', lasting: false };
const PERSON_HANDLER: SessionQuestionHandlerV1 = { kind: 'person' };
const EXPLICIT_STOP = { v: 1 as const, cause: 'explicit_stop' as const, requestId: 'stop-1', requestedAtMs: 1 };

describe('useAskUserQuestionHandler scoped storage subscription cost contracts', () => {
    beforeEach(async () => {
        await homes.reset();
        storage.setState(initialState, true);
    });

    afterEach(async () => {
        await standardCleanup();
        vi.restoreAllMocks();
        activeScope?.dispose();
        activeScope = null;
        storage.setState(initialState, true);
        await homes.reset();
    });

    it('key-scopes explainUnavailableManager to exact source and manager session IDs with 0 wakes on unrelated churn while preserving status flips, Home/Session switching, and removal/re-seed recovery', async () => {
        const homeA = await homes.addHome({
            name: 'Questions Home A',
            serverUrl: 'https://question-scope-a.example.test',
            accountId: 'alice',
            currentAccount: true,
        });
        const homeB = await homes.addHome({
            name: 'Questions Home B',
            serverUrl: 'https://question-scope-b.example.test',
            accountId: 'bob',
            active: false,
        });
        activeScope = await activateStorageAccountScope({ serverId: homeA, accountId: 'alice' }, storage);

        const managerA = createSessionFixture({
            id: 'manager-a',
            serverId: homeA,
            presence: 1,
            metadataLayoutVersion: 1,
            metadata: { path: '/repo', host: 'test' },
            ownerMetadataView: {
                path: '/repo',
                host: 'test',
                name: 'Coordinator Alpha',
                sessionExplicitStopV1: EXPLICIT_STOP,
            },
        });
        const workerA = createSessionFixture({
            id: 'worker-a',
            serverId: homeA,
            manager: { sessionId: managerA.id },
        });
        const otherSessionA = createSessionFixture({
            id: 'sess-other-a',
            serverId: homeA,
            metadata: { path: '/other', host: 'test', name: 'Other Session A' },
        });

        const managerB = createSessionFixture({
            id: 'manager-b',
            serverId: homeB,
            presence: 1,
            metadataLayoutVersion: 1,
            metadata: { path: '/repo-b', host: 'test-b' },
            ownerMetadataView: {
                path: '/repo-b',
                host: 'test-b',
                name: 'Coordinator Beta',
                sessionExplicitStopV1: EXPLICIT_STOP,
            },
        });
        const workerB = createSessionFixture({
            id: 'worker-b',
            serverId: homeB,
            manager: { sessionId: managerB.id },
        });
        const otherSessionB = createSessionFixture({
            id: 'sess-other-b',
            serverId: homeB,
            metadata: { path: '/other-b', host: 'test-b', name: 'Other Session B' },
        });

        storage.setState({
            sessions: {
                [workerA.id]: workerA,
                [managerA.id]: managerA,
                [otherSessionA.id]: otherSessionA,
                [workerB.id]: workerB,
                [managerB.id]: managerB,
                [otherSessionB.id]: otherSessionB,
            },
        });

        const observed: { handler: AskUserQuestionHandler | null } = { handler: null };
        let commits = 0;

        function HandlerProbe({
            serverId,
            sourceSessionId,
        }: Readonly<{ serverId: string; sourceSessionId: string }>) {
            const source = React.useMemo(
                () => ({ sessionId: sourceSessionId, questionV1: NON_LASTING_QUESTION }),
                [sourceSessionId],
            );
            observed.handler = useAskUserQuestionHandler(PERSON_HANDLER, serverId, source);
            return null;
        }

        const renderProbe = (serverId: string, sourceSessionId: string) => (
            <React.Profiler id="ask-user-question-handler" onRender={() => { commits += 1; }}>
                <HandlerProbe serverId={serverId} sourceSessionId={sourceSessionId} />
            </React.Profiler>
        );

        const delivery = observeStorageSubscriptionDeliveries(isQuestionHandlerStoragePath);
        const screen = await renderScreen(renderProbe(homeA, workerA.id));
        try {
            expect(observed.handler).toEqual({ name: 'Coordinator Alpha', availability: 'stopped' });

            // 1. Unrelated store mutation -> 0 storage deliveries and 0 commits across unrelated live sessions and foreign-Home list rows.
            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 10; tick += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [otherSessionA.id]: {
                                ...otherSessionA,
                                seq: 1 + tick,
                                activeAt: 1_000 + tick * 100,
                                updatedAt: 1_000 + tick * 100,
                                thinking: tick % 2 === 1,
                            },
                        },
                    }));
                    storage.getState().applyServerScopedSessionListRows(
                        homeB,
                        [buildSessionListRenderableFromSession({
                            ...otherSessionB,
                            seq: 1 + tick,
                            updatedAt: 1_000 + tick * 100,
                        })],
                        { source: 'ordinary', mode: 'replace' },
                    );
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> manager running/stopped/rename transitions update immediately (commits > 0).
            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [managerA.id]: {
                            ...managerA,
                            active: true,
                            presence: undefined,
                            ownerMetadataView: { path: '/repo', host: 'test', name: 'Coordinator Alpha' },
                        },
                    },
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.handler).toBeNull();

            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [managerA.id]: {
                            ...managerA,
                            active: false,
                            presence: 1,
                            metadataVersion: 2,
                            ownerMetadataView: {
                                path: '/repo',
                                host: 'test',
                                name: 'Coordinator Alpha v2',
                                sessionExplicitStopV1: EXPLICIT_STOP,
                            },
                        },
                    },
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.handler).toEqual({ name: 'Coordinator Alpha v2', availability: 'stopped' });

            // 3. Scope / Home & Session switch control -> switch to homeB/workerB with zero stale data and 0 wakes on retired homeA churn.
            await screen.update(renderProbe(homeB, workerB.id));
            expect(observed.handler).toEqual({ name: 'Coordinator Beta', availability: 'stopped' });

            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [workerA.id]: {
                                ...workerA,
                                seq: 20 + tick,
                                updatedAt: 20_000 + tick * 100,
                                thinking: tick % 2 === 1,
                            },
                            [managerA.id]: {
                                ...managerA,
                                seq: 20 + tick,
                                updatedAt: 20_000 + tick * 100,
                                ownerMetadataView: {
                                    path: '/repo',
                                    host: 'test',
                                    name: `Retired Alpha ${tick}`,
                                    sessionExplicitStopV1: EXPLICIT_STOP,
                                },
                            },
                            [otherSessionB.id]: {
                                ...otherSessionB,
                                seq: 20 + tick,
                                updatedAt: 20_000 + tick * 100,
                                thinking: tick % 2 === 0,
                            },
                        },
                    }));
                    storage.getState().applyServerScopedSessionListRows(
                        homeA,
                        [buildSessionListRenderableFromSession({
                            ...otherSessionA,
                            seq: 20 + tick,
                            updatedAt: 20_000 + tick * 100,
                        })],
                        { source: 'ordinary', mode: 'replace' },
                    );
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);
            expect(observed.handler).toEqual({ name: 'Coordinator Beta', availability: 'stopped' });

            // 4. Removal / re-seed recovery control -> removing workerB clears handler cleanly and detaches managerB; re-seeding recovers and returns to 0 wakes.
            commits = 0;
            await act(async () => {
                const { [workerB.id]: _removedWorker, ...remaining } = storage.getState().sessions;
                storage.setState({ sessions: remaining });
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.handler).toBeNull();

            // ManagerB updates while workerB is absent do not wake the detached Stage-2 subscription.
            delivery.reset();
            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [managerB.id]: {
                            ...managerB,
                            seq: 40,
                            updatedAt: 40_000,
                        },
                    },
                }));
            });
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);

            const recoveredManagerB = createSessionFixture({
                id: 'manager-b-recovered',
                serverId: homeB,
                presence: 1,
                metadataLayoutVersion: 1,
                metadata: { path: '/repo-b', host: 'test-b' },
                ownerMetadataView: {
                    path: '/repo-b',
                    host: 'test-b',
                    name: 'Recovered Coordinator Beta',
                    sessionExplicitStopV1: EXPLICIT_STOP,
                },
            });
            const recoveredWorkerB = createSessionFixture({
                id: workerB.id,
                serverId: homeB,
                manager: { sessionId: recoveredManagerB.id },
            });
            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [recoveredWorkerB.id]: recoveredWorkerB,
                        [recoveredManagerB.id]: recoveredManagerB,
                    },
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.handler).toEqual({ name: 'Recovered Coordinator Beta', availability: 'stopped' });

            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [otherSessionB.id]: {
                                ...otherSessionB,
                                seq: 50 + tick,
                                updatedAt: 50_000 + tick * 100,
                                thinking: tick % 2 === 1,
                            },
                            [managerB.id]: {
                                ...managerB,
                                seq: 50 + tick,
                                updatedAt: 50_000 + tick * 100,
                            },
                        },
                    }));
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);
        } finally {
            delivery.restore();
            await screen.unmount();
        }
    });

    it('keeps standalone person-handled non-lasting questions at 0 wakes on unrelated session churn and attaches dynamically once a manager relation appears', async () => {
        const homeA = await homes.addHome({
            name: 'Standalone Questions Home',
            serverUrl: 'https://question-scope-standalone.example.test',
            accountId: 'alice',
            currentAccount: true,
        });
        activeScope = await activateStorageAccountScope({ serverId: homeA, accountId: 'alice' }, storage);

        const workerStandalone = createSessionFixture({
            id: 'worker-standalone',
            serverId: homeA,
        });
        const managerA = createSessionFixture({
            id: 'manager-late',
            serverId: homeA,
            presence: 1,
            metadataLayoutVersion: 1,
            metadata: { path: '/repo', host: 'test' },
            ownerMetadataView: {
                path: '/repo',
                host: 'test',
                name: 'Late Coordinator',
                sessionExplicitStopV1: EXPLICIT_STOP,
            },
        });
        const otherSession = createSessionFixture({
            id: 'sess-other-standalone',
            serverId: homeA,
        });

        storage.setState({
            sessions: {
                [workerStandalone.id]: workerStandalone,
                [managerA.id]: managerA,
                [otherSession.id]: otherSession,
            },
        });

        const observed: { handler: AskUserQuestionHandler | null } = { handler: null };
        let commits = 0;
        const source = { sessionId: workerStandalone.id, questionV1: NON_LASTING_QUESTION } as const;

        function StandaloneProbe() {
            observed.handler = useAskUserQuestionHandler(PERSON_HANDLER, homeA, source);
            return null;
        }

        const delivery = observeStorageSubscriptionDeliveries(isQuestionHandlerStoragePath);
        const screen = await renderScreen(
            <React.Profiler id="ask-user-question-standalone" onRender={() => { commits += 1; }}>
                <StandaloneProbe />
            </React.Profiler>,
        );
        try {
            expect(observed.handler).toBeNull();

            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 8; tick += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [otherSession.id]: {
                                ...otherSession,
                                seq: 1 + tick,
                                updatedAt: 1_000 + tick * 100,
                                thinking: tick % 2 === 1,
                            },
                            [managerA.id]: {
                                ...managerA,
                                seq: 1 + tick,
                                updatedAt: 1_000 + tick * 100,
                            },
                        },
                    }));
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);

            // Attaching a manager relation to workerStandalone dynamically subscribes to managerA and resolves it.
            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [workerStandalone.id]: {
                            ...workerStandalone,
                            manager: { sessionId: managerA.id },
                        },
                    },
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.handler).toEqual({ name: 'Late Coordinator', availability: 'stopped' });
        } finally {
            delivery.restore();
            await screen.unmount();
        }
    });
});
