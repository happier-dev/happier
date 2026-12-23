import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/sync/domains/state/storageTypes';

import {
    createMachineFixture,
    createSessionFixture,
    renderHook,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import {
    captureMachinePresenceObservation,
    clearMachineRequestReachabilityForTest,
} from '@/sync/domains/machines/reachability/machineReachability';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () =>
    createServerScopedMachineRpcBoundaryMock(() => new Promise(() => {})),
);

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { getStorage, storage } = await import('@/sync/domains/state/storage');
const { useChatListRootState } = await import('./useChatListRootState');
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');
const { PluginContextualResourceStoreProvider } = await import('@/components/plugins/surfaces/PluginContextualResourceStoreProvider');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function TranscriptRootStateHost(props: Readonly<{
    session: Session;
    sessionSurfaceKey: string;
    onState: (state: ReturnType<typeof useChatListRootState>) => void;
}>) {
    const state = useChatListRootState({
        session: props.session,
        sessionSurfaceKey: props.sessionSurfaceKey,
    });
    props.onState(state);
    return null;
}

describe('useChatListRootState machine subscription scope cost contract', () => {
    afterEach(() => {
        standardCleanup();
        clearMachineRequestReachabilityForTest();
    });

    it('incurs 0 commits on operation machine heartbeats while honoring changed-row, Home/Session switch, and removal/re-seed recovery controls', async () => {
        const accountA = await restoreServerAccountForTest({
            serverUrl: 'https://chatlist-machine-scope-a.test',
            accountId: 'chatlist-owner-a',
        });
        let accountB: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
        const serverIdA = accountA.home.id;
        const now = Date.now();
        const baseDaemonStateA = {
            status: 'running',
            pid: 4242,
            runtimeId: 'daemon-op-cost-a',
            startedAt: now,
            contributionRegistryProjectionRevision: 1,
        };
        let machineA = createMachineFixture({
            id: 'machine-op-cost-1',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            seq: 1,
            daemonStateVersion: 1,
            daemonState: baseDaemonStateA,
            metadata: {
                host: 'build-box-a',
                platform: 'linux',
                happyCliVersion: '0.3.0',
                happyHomeDir: '/u/.happier',
                homeDir: '/u',
            },
        });
        let unrelatedMachineA = createMachineFixture({
            id: 'machine-unrelated-cost-1',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                host: 'unrelated-box-a',
                platform: 'linux',
                happyCliVersion: '0.3.0',
                happyHomeDir: '/u/.happier',
                homeDir: '/u',
            },
        });
        const sessionA = createSessionFixture({
            id: 'chatlist-op-cost-session-a',
            serverId: serverIdA,
            active: true,
            thinking: false,
            metadata: {
                ...createSessionFixture().metadata!,
                machineId: machineA.id,
                externalSessionOperationPresentationV1: {
                    v: 1,
                    operationId: 'operation-cost-a',
                    revision: 1,
                    kind: 'materialize',
                    status: 'running',
                    phase: 'importing',
                },
            },
        });

        storage.getState().applyMachines([machineA, unrelatedMachineA], true, { sourceServerId: serverIdA });
        captureMachinePresenceObservation({ serverId: serverIdA, accountId: 'chatlist-owner-a' })([
            machineA.id,
            unrelatedMachineA.id,
        ]);
        storage.getState().applySessions([sessionA]);

        let commits = 0;
        let latestState: ReturnType<typeof useChatListRootState> | null = null;
        const renderTree = (session: Session, serverId: string, surfaceKey: string) => (
            <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId} navigation="none">
                <PluginContextualResourceStoreProvider>
                    <React.Profiler id="transcript-root-state" onRender={() => { commits += 1; }}>
                        <TranscriptRootStateHost
                            session={session}
                            sessionSurfaceKey={surfaceKey}
                            onState={(nextState) => { latestState = nextState; }}
                        />
                    </React.Profiler>
                </PluginContextualResourceStoreProvider>
            </AppSessionTranscriptSourceProvider>
        );

        const screen = await renderScreen(renderTree(sessionA, serverIdA, 'chatlist-op-cost-a'));

        let controlRenders = 0;
        const control = await renderHook(() => {
            controlRenders += 1;
            return getStorage()((state) => state.machines[machineA.id]?.seq ?? -1);
        });

        try {
            await act(async () => {});
            const initialTarget = latestState?.internalProps.externalSessionOperationOwnerTarget;
            expect(initialTarget).toMatchObject({
                machineId: machineA.id,
                machineOnline: true,
                machineStatusKnown: true,
                serverId: serverIdA,
            });
            expect(latestState?.internalProps.sessionThinking).toBe(false);

            // Control 1: Unrelated store mutations (12 target machine heartbeats + unrelated machine churn) -> 0 commits.
            commits = 0;
            const controlBefore = controlRenders;

            for (let step = 1; step <= 12; step += 1) {
                machineA = {
                    ...machineA,
                    seq: machineA.seq + 1,
                    activeAt: now + step * 1_000,
                    daemonStateVersion: machineA.daemonStateVersion + 1,
                    daemonState: {
                        ...baseDaemonStateA,
                        heartbeatStep: step,
                    },
                };
                unrelatedMachineA = {
                    ...unrelatedMachineA,
                    seq: unrelatedMachineA.seq + 1,
                    activeAt: now + step * 1_000,
                    daemonStateVersion: unrelatedMachineA.daemonStateVersion + 1,
                };
                await act(async () => {
                    storage.getState().applyMachines([machineA, unrelatedMachineA], false, { sourceServerId: serverIdA });
                });
            }

            expect(controlRenders).toBe(controlBefore + 12);
            expect(commits).toBe(0);
            expect(latestState?.internalProps.externalSessionOperationOwnerTarget).toBe(initialTarget);

            // Control 2: Changed-row positive updates (machine presence offline -> online and live thinking toggle).
            commits = 0;
            machineA = {
                ...machineA,
                active: false,
                seq: machineA.seq + 1,
                activeAt: now + 20_000,
            };
            await act(async () => {
                storage.getState().applyMachines([machineA], false, { sourceServerId: serverIdA });
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestState?.internalProps.externalSessionOperationOwnerTarget).toMatchObject({
                machineId: machineA.id,
                machineOnline: false,
                machineStatusKnown: true,
                serverId: serverIdA,
            });

            commits = 0;
            machineA = {
                ...machineA,
                active: true,
                seq: machineA.seq + 1,
                activeAt: now + 21_000,
            };
            await act(async () => {
                storage.getState().applyMachines([machineA], false, { sourceServerId: serverIdA });
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestState?.internalProps.externalSessionOperationOwnerTarget).toMatchObject({
                machineId: machineA.id,
                machineOnline: true,
                machineStatusKnown: true,
                serverId: serverIdA,
            });

            commits = 0;
            await act(async () => {
                storage.getState().applySessions([{
                    ...sessionA,
                    seq: sessionA.seq + 1,
                    updatedAt: now + 25_000,
                    thinking: true,
                    thinkingAt: now + 25_000,
                }]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestState?.internalProps.sessionThinking).toBe(true);

            // Control 3: Scope / Home / Session switch control.
            await act(async () => {
                accountB = await restoreServerAccountForTest({
                    serverUrl: 'https://chatlist-machine-scope-b.test',
                    accountId: 'chatlist-owner-b',
                    activation: 'switch',
                    additionalRequestOrigins: ['https://chatlist-machine-scope-a.test'],
                });
            });
            const serverIdB = accountB!.home.id;
            const baseDaemonStateB = {
                status: 'running',
                pid: 5151,
                runtimeId: 'daemon-op-cost-b',
                startedAt: now + 30_000,
                contributionRegistryProjectionRevision: 1,
            };
            let machineB = createMachineFixture({
                id: 'machine-op-cost-2',
                active: true,
                activeAt: now + 30_000,
                presenceProtocolVersion: 1,
                seq: 1,
                daemonStateVersion: 1,
                daemonState: baseDaemonStateB,
                metadata: {
                    host: 'build-box-b',
                    platform: 'linux',
                    happyCliVersion: '0.3.0',
                    happyHomeDir: '/u/.happier',
                    homeDir: '/u',
                },
            });
            const sessionB = createSessionFixture({
                id: 'chatlist-op-cost-session-b',
                serverId: serverIdB,
                active: true,
                thinking: false,
                metadata: {
                    ...createSessionFixture().metadata!,
                    machineId: machineB.id,
                    externalSessionOperationPresentationV1: {
                        v: 1,
                        operationId: 'operation-cost-b',
                        revision: 1,
                        kind: 'materialize',
                        status: 'running',
                        phase: 'importing',
                    },
                },
            });
            await act(async () => {
                storage.getState().applyMachines([machineB], true, { sourceServerId: serverIdB });
                captureMachinePresenceObservation({ serverId: serverIdB, accountId: 'chatlist-owner-b' })([machineB.id]);
                storage.getState().applySessions([sessionB]);
            });

            await screen.update(renderTree(sessionB, serverIdB, 'chatlist-op-cost-b'));
            await act(async () => {});

            const targetB = latestState?.internalProps.externalSessionOperationOwnerTarget;
            expect(targetB).toMatchObject({
                machineId: machineB.id,
                machineOnline: true,
                machineStatusKnown: true,
                serverId: serverIdB,
            });
            expect(latestState?.internalProps.sessionThinking).toBe(false);

            commits = 0;
            for (let step = 1; step <= 6; step += 1) {
                machineB = {
                    ...machineB,
                    seq: machineB.seq + 1,
                    activeAt: now + 30_000 + step * 1_000,
                    daemonStateVersion: machineB.daemonStateVersion + 1,
                    daemonState: {
                        ...baseDaemonStateB,
                        heartbeatStep: step,
                    },
                };
                await act(async () => {
                    storage.getState().applyMachines([machineB], false, { sourceServerId: serverIdB });
                });
            }
            expect(storage.getState().machines[machineB.id]?.seq).toBe(7);
            expect(commits).toBe(0);
            expect(latestState?.internalProps.externalSessionOperationOwnerTarget).toBe(targetB);

            // Control 4: Missing / removal -> re-seed recovery control.
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: serverIdB });
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestState?.internalProps.externalSessionOperationOwnerTarget).toMatchObject({
                machineId: machineB.id,
                machineOnline: false,
                machineStatusKnown: false,
                serverId: serverIdB,
            });

            commits = 0;
            machineB = {
                ...machineB,
                seq: machineB.seq + 10,
                active: true,
                activeAt: now + 60_000,
                daemonStateVersion: machineB.daemonStateVersion + 1,
                daemonState: {
                    ...baseDaemonStateB,
                    heartbeatStep: 100,
                },
            };
            await act(async () => {
                storage.getState().applyMachines([machineB], true, { sourceServerId: serverIdB });
                captureMachinePresenceObservation({ serverId: serverIdB, accountId: 'chatlist-owner-b' })([machineB.id]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(latestState?.internalProps.externalSessionOperationOwnerTarget).toMatchObject({
                machineId: machineB.id,
                machineOnline: true,
                machineStatusKnown: true,
                serverId: serverIdB,
            });

            commits = 0;
            for (let step = 1; step <= 6; step += 1) {
                machineB = {
                    ...machineB,
                    seq: machineB.seq + 1,
                    activeAt: now + 60_000 + step * 1_000,
                    daemonStateVersion: machineB.daemonStateVersion + 1,
                    daemonState: {
                        ...baseDaemonStateB,
                        heartbeatStep: 100 + step,
                    },
                };
                await act(async () => {
                    storage.getState().applyMachines([machineB], false, { sourceServerId: serverIdB });
                });
            }
            expect(commits).toBe(0);
        } finally {
            await control.unmount();
            await screen.unmount();
            await accountB?.dispose();
            await accountA.dispose();
        }
    });
});
