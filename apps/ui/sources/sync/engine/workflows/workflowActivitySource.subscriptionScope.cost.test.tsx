import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Genuine external transport boundaries only (socket + HTTP).
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installWorkflowActionHttpBoundary } from '@/dev/testkit/fixtures/workflowActionHttpBoundary';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { WorkflowActivityLiveFact } from '@/sync/domains/workflows/workflowActivityTypes';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

await initializeRealAppRuntimeForTests();

let boundary: Awaited<ReturnType<typeof installWorkflowActionHttpBoundary>> | null = null;

afterEach(async () => {
    await standardCleanup();
    await boundary?.dispose();
    boundary = null;
    vi.restoreAllMocks();
});

describe('workflowActivitySource scoped storage subscription cost contracts (mounted React.Profiler + 4 controls)', () => {
    it('scopes sessionListRenderableDelta subscription with 0 unrelated store deliveries/commits, positive session facts, active/Account switch, and archive/re-seed recovery', async () => {
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await upsertAndActivateServer({ serverUrl: 'https://workflow-activity-scope-cost.test' });

        let currentAccountId = 'activity-scope-account-a';
        boundary = await installWorkflowActionHttpBoundary({
            accountId: () => currentAccountId,
            fixtureResponse: async (actionId, input) => {
                if (actionId !== 'workflow.run.list') {
                    throw new Error(`Unexpected workflow action: ${actionId}`);
                }
                return {
                    ok: true,
                    result: {
                        runs: [],
                        metadataByRunId: {},
                        projection: input.projection === 'activity' ? 'activity' : 'membership',
                    },
                };
            },
        });

        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await restoreConnectionToActiveServer(boundary.credentials);
        boundary.prime();

        const { sync } = await import('@/sync/sync');
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);

        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { socketApplyFrame } = await import('@/sync/engine/sessions/socketApplyFrame');
        const { useWorkflowActivityFeed } = await import('@/sync/domains/workflows/useWorkflowActivityFeed');
        const { getWorkflowActivitySource } = await import('./workflowActivitySource');

        const lifetimeA = captureActiveServerAccountScopeLifetime()!;
        expect(lifetimeA).not.toBeNull();
        const sourceA = getWorkflowActivitySource(lifetimeA)!;
        expect(sourceA).not.toBeNull();

        // Passthrough spy on storage.subscribe to measure real deliveries and scopes for feed/source subscriptions.
        const origSubscribe = storage.subscribe.bind(storage);
        let trackingSubscriptions = true;
        let unscopedSubscribeCalls = 0;
        let trackedDeliveries = 0;
        const recordedScopes: Array<StorageSubscriptionScope | undefined> = [];

        vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => {
            if (!trackingSubscriptions) {
                return origSubscribe(listener, scope);
            }
            recordedScopes.push(scope);
            if (!scope) {
                unscopedSubscribeCalls += 1;
            }
            return origSubscribe((next, previous) => {
                trackedDeliveries += 1;
                listener(next, previous);
            }, scope);
        });

        let commits = 0;
        let latestFacts: WorkflowActivityLiveFact[] = [];
        let latestRetainedLoaded = false;

        const FeedProbe = React.memo(function FeedProbe(props: Readonly<{
            lifetime: ServerAccountScopeLifetime | null;
            active: boolean;
        }>) {
            const feed = useWorkflowActivityFeed({ lifetime: props.lifetime, active: props.active });
            latestRetainedLoaded = feed.retained !== null;
            latestFacts = feed.keys
                .map((key) => feed.getRow(key))
                .filter((row): row is WorkflowActivityLiveFact => row !== undefined);
            return null;
        });

        function Harness(props: Readonly<{
            lifetime: ServerAccountScopeLifetime | null;
            active: boolean;
        }>) {
            return (
                <React.Profiler id="workflow-activity-feed" onRender={() => { commits += 1; }}>
                    <FeedProbe lifetime={props.lifetime} active={props.active} />
                </React.Profiler>
            );
        }

        let monotonicNow = Date.now() + 1_000;
        const nextTimestamp = (minFloor = 0): number => {
            monotonicNow = Math.max(monotonicNow + 10, Date.now() + 10, minFloor + 10);
            return monotonicNow;
        };

        const screen = await renderScreen(<Harness lifetime={lifetimeA} active />);
        try {
            await vi.waitFor(() => {
                expect(sourceA.hasDemand()).toBe(true);
                expect(latestRetainedLoaded).toBe(true);
            }, { timeout: 10_000 });
            await act(async () => {
                socketApplyFrame.flushNow();
            });

            // Every storage.subscribe registered by workflowActivitySource / feed must carry an explicit narrow scope.
            expect(unscopedSubscribeCalls).toBe(0);
            expect(recordedScopes).toContainEqual({ sessionListRenderableDelta: true });

            trackedDeliveries = 0;
            commits = 0;

            // 1. Unrelated Zustand store writes (15 writes across unrelated domains) -> 0 deliveries & 0 commits.
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    storage.getState().setMachinePoolListStatus('foreign-pool-home', step % 2 === 0 ? 'idle' : 'loading');
                    storage.getState().applyMachines([
                        createMachineFixture({
                            id: `foreign-machine-${step}`,
                            presenceProtocolVersion: 1,
                            seq: step,
                            active: step % 2 === 0,
                            activeAt: nextTimestamp(),
                            updatedAt: nextTimestamp(),
                        }),
                    ], false, { sourceServerId: 'foreign-machine-home' });
                    storage.getState().beginMachinePoolAccountScope('foreign-pool-home', `foreign-acct-${step}`);
                });
            }
            await act(async () => {
                socketApplyFrame.flushNow();
            });
            expect(trackedDeliveries).toBe(0);
            expect(commits).toBe(0);
            expect(latestFacts).toEqual([]);

            // 2. Positive control: same-Home session arrival + turn completion commits immediately.
            const startedAt = nextTimestamp(sourceA.listeningSince() ?? 0);
            const sessionA = createSessionFixture({
                id: 'sess-live-a',
                seq: 2,
                createdAt: startedAt,
                updatedAt: startedAt,
            });
            await act(async () => {
                storage.getState().applySessions([sessionA]);
                socketApplyFrame.flushNow();
            });
            expect(trackedDeliveries).toBeGreaterThan(0);
            expect(commits).toBeGreaterThan(0);
            expect(latestFacts.some((fact) => fact.kind === 'session' && fact.sessionId === 'sess-live-a' && fact.event === 'started')).toBe(true);

            trackedDeliveries = 0;
            commits = 0;
            const turnCompletedAt = nextTimestamp(startedAt);
            await act(async () => {
                storage.getState().applySessions([{
                    ...sessionA,
                    seq: 3,
                    updatedAt: turnCompletedAt,
                    latestTurnId: 'turn-a-1',
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: turnCompletedAt,
                }]);
                socketApplyFrame.flushNow();
            });
            expect(trackedDeliveries).toBeGreaterThan(0);
            expect(commits).toBeGreaterThan(0);
            expect(latestFacts.some((fact) => fact.kind === 'session' && fact.sessionId === 'sess-live-a' && fact.event === 'parentTurnCompleted')).toBe(true);

            // 3. Active toggle & Account scope switch: detaches cleanly with 0 deliveries while inactive or on retired Account.
            await screen.update(<Harness lifetime={lifetimeA} active={false} />);
            await act(async () => {
                await Promise.resolve();
                await flushHookEffects({ cycles: 2 });
            });
            expect(sourceA.hasDemand()).toBe(false);

            trackedDeliveries = 0;
            commits = 0;
            const inactiveAt = nextTimestamp(turnCompletedAt);
            await act(async () => {
                storage.getState().setMachinePoolListStatus('foreign-pool-home', 'error');
                storage.getState().applySessions([
                    createSessionFixture({
                        id: 'sess-while-inactive',
                        seq: 1,
                        createdAt: inactiveAt,
                        updatedAt: inactiveAt,
                    }),
                ]);
                socketApplyFrame.flushNow();
            });
            expect(trackedDeliveries).toBe(0);
            expect(commits).toBe(0);

            // Switch to Account B on the same Home and re-mount active feed.
            trackingSubscriptions = false;
            currentAccountId = 'activity-scope-account-b';
            await boundary.refreshAccount();
            expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
            const lifetimeB = captureActiveServerAccountScopeLifetime()!;
            expect(lifetimeB).not.toBeNull();
            expect(lifetimeB.scope.accountId).toBe('activity-scope-account-b');
            const sourceB = getWorkflowActivitySource(lifetimeB)!;
            expect(sourceB).not.toBeNull();

            trackingSubscriptions = true;
            unscopedSubscribeCalls = 0;
            latestRetainedLoaded = false;
            await screen.update(<Harness lifetime={lifetimeB} active />);
            await vi.waitFor(() => {
                expect(sourceB.hasDemand()).toBe(true);
                expect(latestRetainedLoaded).toBe(true);
            }, { timeout: 10_000 });
            await act(async () => {
                socketApplyFrame.flushNow();
            });
            expect(unscopedSubscribeCalls).toBe(0);
            expect(sourceA.hasDemand()).toBe(false);

            trackedDeliveries = 0;
            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().setMachinePoolListStatus('foreign-pool-home', step % 2 === 0 ? 'idle' : 'loading');
                });
            }
            expect(trackedDeliveries).toBe(0);
            expect(commits).toBe(0);

            // 4. Removal / archive & re-seed recovery on Account B.
            const sessionBAt = nextTimestamp(sourceB.listeningSince() ?? 0);
            const sessionB = createSessionFixture({
                id: 'sess-live-b',
                seq: 2,
                createdAt: sessionBAt,
                updatedAt: sessionBAt,
            });
            await act(async () => {
                storage.getState().applySessions([sessionB]);
                socketApplyFrame.flushNow();
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestFacts.some((fact) => fact.kind === 'session' && fact.sessionId === 'sess-live-b' && fact.event === 'started')).toBe(true);

            commits = 0;
            const archivedAt = nextTimestamp(sessionBAt);
            await act(async () => {
                storage.getState().applySessions([{
                    ...sessionB,
                    seq: 3,
                    archivedAt,
                    updatedAt: archivedAt,
                }]);
                storage.getState().deleteSession(sessionB.id);
                socketApplyFrame.flushNow();
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestFacts.some((fact) => fact.kind === 'session' && fact.sessionId === 'sess-live-b' && fact.event === 'archived')).toBe(true);

            trackedDeliveries = 0;
            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().setMachinePoolListStatus('foreign-pool-home', step % 2 === 0 ? 'error' : 'idle');
                });
            }
            expect(trackedDeliveries).toBe(0);
            expect(commits).toBe(0);

            const recoveredAt = nextTimestamp(archivedAt);
            await act(async () => {
                storage.getState().applySessions([
                    createSessionFixture({
                        id: 'sess-recovered-b',
                        seq: 1,
                        createdAt: recoveredAt,
                        updatedAt: recoveredAt,
                    }),
                ]);
                socketApplyFrame.flushNow();
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestFacts.some((fact) => fact.kind === 'session' && fact.sessionId === 'sess-recovered-b' && fact.event === 'started')).toBe(true);
        } finally {
            await screen.unmount();
        }
    });
});
