import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getStorage, storage } from '@/sync/domains/state/storageStore';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';

vi.mock('./useSessionTerminalAvailability', () => ({
    useSessionTerminalAvailability: () => ({
        deviceType: 'desktop',
        terminalEnabled: true,
        terminalDisabledReason: null,
        dockLocation: 'sidebar',
        sidebarTabAvailable: false,
    }),
}));

import { useOpenAttachedSessionTerminal } from './openAttachedSessionTerminal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION_ID_1 = 'attached-terminal-machine-scope-cost-1';
const SESSION_ID_2 = 'attached-terminal-machine-scope-cost-2';
const MACHINE_ID_1 = 'machine-attach-scope-cost-1';
const MACHINE_ID_2 = 'machine-attach-scope-cost-2';
const UNRELATED_MACHINE_ID = 'machine-attach-scope-unrelated';

type AttachedTerminalApi = ReturnType<typeof useOpenAttachedSessionTerminal>;

function createAttachableSession(params: Readonly<{
    id: string;
    serverId: string;
    machineId: string;
    host: string;
}>): Session {
    return createSessionFixture({
        id: params.id,
        serverId: params.serverId,
        active: true,
        metadata: {
            flavor: 'claude',
            machineId: params.machineId,
            path: '/repo',
            host: params.host,
            homeDir: '/home/dev',
            terminal: {
                mode: 'zellij',
                controlServiceabilityV1: {
                    v: 1,
                    attachmentId: `attachment-${params.id}`,
                    state: 'servable',
                    observedAt: 1,
                },
            },
        } as never,
    });
}

function createAttachMachine(params: Readonly<{
    id: string;
    host: string;
    attachSupported: boolean;
    now: number;
}>): Machine {
    return createMachineFixture({
        id: params.id,
        active: true,
        activeAt: params.now,
        presenceProtocolVersion: 1,
        seq: 1,
        daemonStateVersion: 1,
        metadata: {
            host: params.host,
            platform: 'linux',
            happyCliVersion: '0.3.0',
            happyHomeDir: '/home/dev/.happier',
            homeDir: '/home/dev',
            daemonTerminalSessionAttachSupported: params.attachSupported,
        },
    });
}

function AttachedTerminalHost(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    onValue: (value: AttachedTerminalApi) => void;
}>): null {
    const value = useOpenAttachedSessionTerminal(props.sessionId, props.serverId);
    props.onValue(value);
    return null;
}

function MachineSeqControlHost(props: Readonly<{ machineId: string }>): null {
    getStorage()((state) => state.machines[props.machineId]?.seq ?? 0);
    return null;
}

describe('useOpenAttachedSessionTerminal machine subscription scope cost contract', () => {
    let previousState: ReturnType<typeof storage.getState>;

    beforeEach(() => {
        previousState = storage.getState();
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(previousState, true);
    });

    it('keeps 0 commits on machine heartbeats while preserving changed-row, scope-switch, and recovery controls', async () => {
        const serverId1 = getActiveServerSnapshot().serverId;
        const serverId2 = 'home-attach-scope-cost-2';
        const now = Date.now();

        const session1 = createAttachableSession({
            id: SESSION_ID_1,
            serverId: serverId1,
            machineId: MACHINE_ID_1,
            host: 'devbox-1',
        });
        const session2 = createAttachableSession({
            id: SESSION_ID_2,
            serverId: serverId2,
            machineId: MACHINE_ID_2,
            host: 'devbox-2',
        });
        let machine1 = createAttachMachine({
            id: MACHINE_ID_1,
            host: 'devbox-1',
            attachSupported: true,
            now,
        });
        let unrelatedMachine = createAttachMachine({
            id: UNRELATED_MACHINE_ID,
            host: 'unrelated-box',
            attachSupported: true,
            now,
        });
        let machine2 = createAttachMachine({
            id: MACHINE_ID_2,
            host: 'devbox-2',
            attachSupported: false,
            now,
        });

        storage.setState((state) => ({
            ...state,
            isDataReady: true,
            sessions: {
                ...state.sessions,
                [SESSION_ID_1]: session1,
                [SESSION_ID_2]: session2,
            },
        }));
        storage.getState().applyMachines([machine1, unrelatedMachine], true, { sourceServerId: serverId1 });
        storage.getState().applyMachines([machine2], true, { sourceServerId: serverId2 });

        let scopedCommits = 0;
        let activeHomeCommits = 0;
        let controlCommits = 0;
        let latestScoped!: AttachedTerminalApi;
        let latestActiveHome!: AttachedTerminalApi;

        const renderTree = (targetSessionId: string, targetServerId: string | null) => (
            <AppPaneProvider>
                <React.Profiler id="attached-terminal-scoped" onRender={() => { scopedCommits += 1; }}>
                    <AttachedTerminalHost
                        sessionId={targetSessionId}
                        serverId={targetServerId}
                        onValue={(value) => { latestScoped = value; }}
                    />
                </React.Profiler>
                <React.Profiler id="attached-terminal-active-home" onRender={() => { activeHomeCommits += 1; }}>
                    <AttachedTerminalHost
                        sessionId={SESSION_ID_1}
                        onValue={(value) => { latestActiveHome = value; }}
                    />
                </React.Profiler>
                <React.Profiler id="attached-terminal-seq-control" onRender={() => { controlCommits += 1; }}>
                    <MachineSeqControlHost machineId={MACHINE_ID_1} />
                </React.Profiler>
            </AppPaneProvider>
        );

        const screen = await renderScreen(renderTree(SESSION_ID_1, serverId1));
        try {
            expect(latestScoped.available).toBe(true);
            expect(latestScoped.unavailableReason).toBeNull();
            expect(latestActiveHome.available).toBe(true);
            expect(latestActiveHome.unavailableReason).toBeNull();

            // 1. Unrelated churn control: 10 live machine heartbeats + unrelated machine updates + session streaming
            //    heartbeats must produce 0 commits and preserve returned object identity on both scoped and active-home hooks.
            const scopedApiBefore = latestScoped;
            const activeHomeApiBefore = latestActiveHome;
            scopedCommits = 0;
            activeHomeCommits = 0;
            controlCommits = 0;

            for (let step = 1; step <= 10; step += 1) {
                machine1 = {
                    ...machine1,
                    seq: machine1.seq + 1,
                    activeAt: now + step * 1_000,
                    updatedAt: now + step * 1_000,
                    daemonStateVersion: (machine1.daemonStateVersion ?? 0) + 1,
                    daemonState: {
                        status: 'running',
                        pid: 1000 + step,
                    },
                };
                unrelatedMachine = {
                    ...unrelatedMachine,
                    seq: unrelatedMachine.seq + 1,
                    activeAt: now + step * 1_000,
                    updatedAt: now + step * 1_000,
                };
                await act(async () => {
                    storage.getState().applyMachines([machine1, unrelatedMachine], false, { sourceServerId: serverId1 });
                });
            }

            expect(controlCommits).toBe(10);
            expect(scopedCommits).toBe(0);
            expect(activeHomeCommits).toBe(0);
            expect(latestScoped).toBe(scopedApiBefore);
            expect(latestActiveHome).toBe(activeHomeApiBefore);

            // 2. Changed-row positive control: flipping daemonTerminalSessionAttachSupported true -> false -> true
            //    immediately commits and updates available & unavailableReason on both hosts.
            await act(async () => {
                machine1 = {
                    ...machine1,
                    seq: machine1.seq + 1,
                    metadataVersion: (machine1.metadataVersion ?? 1) + 1,
                    metadata: {
                        ...machine1.metadata!,
                        daemonTerminalSessionAttachSupported: false,
                    },
                };
                storage.getState().applyMachines([machine1], false, { sourceServerId: serverId1 });
            });
            expect(scopedCommits).toBe(1);
            expect(activeHomeCommits).toBe(1);
            expect(latestScoped.available).toBe(false);
            expect(latestScoped.unavailableReason).toBe('cli_update_required');
            expect(latestActiveHome.available).toBe(false);
            expect(latestActiveHome.unavailableReason).toBe('cli_update_required');

            await act(async () => {
                machine1 = {
                    ...machine1,
                    seq: machine1.seq + 1,
                    metadataVersion: (machine1.metadataVersion ?? 1) + 1,
                    metadata: {
                        ...machine1.metadata!,
                        daemonTerminalSessionAttachSupported: true,
                    },
                };
                storage.getState().applyMachines([machine1], false, { sourceServerId: serverId1 });
            });
            expect(scopedCommits).toBe(2);
            expect(activeHomeCommits).toBe(2);
            expect(latestScoped.available).toBe(true);
            expect(latestScoped.unavailableReason).toBeNull();

            // 3. Scope / Home switch control: switching scoped host to serverId2 (attach unsupported) replaces state
            //    cleanly with zero stale serverId1 state and stays at 0 commits across serverId2 heartbeats.
            await act(async () => {
                screen.update(renderTree(SESSION_ID_2, serverId2));
            });
            expect(latestScoped.available).toBe(false);
            expect(latestScoped.unavailableReason).toBe('cli_update_required');

            scopedCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                machine2 = {
                    ...machine2,
                    seq: machine2.seq + 1,
                    activeAt: now + 20_000 + step * 1_000,
                    updatedAt: now + 20_000 + step * 1_000,
                    daemonStateVersion: (machine2.daemonStateVersion ?? 0) + 1,
                    daemonState: {
                        status: 'running',
                        pid: 2000 + step,
                    },
                };
                await act(async () => {
                    storage.getState().applyMachines([machine2], false, { sourceServerId: serverId2 });
                });
            }
            expect(scopedCommits).toBe(0);

            // 4. Recovery control: removing machine2 transitions cleanly to missing_machine; re-seeding machine2
            //    with daemonTerminalSessionAttachSupported: true recovers available: true and stays at 0 commits on heartbeats.
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: serverId2 });
            });
            expect(latestScoped.available).toBe(false);
            expect(latestScoped.unavailableReason).toBe('missing_machine');

            machine2 = {
                ...machine2,
                seq: machine2.seq + 1,
                metadataVersion: (machine2.metadataVersion ?? 1) + 1,
                metadata: {
                    ...machine2.metadata!,
                    daemonTerminalSessionAttachSupported: true,
                },
            };
            await act(async () => {
                storage.getState().applyMachines([machine2], true, { sourceServerId: serverId2 });
            });
            expect(latestScoped.available).toBe(true);
            expect(latestScoped.unavailableReason).toBeNull();

            scopedCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                machine2 = {
                    ...machine2,
                    seq: machine2.seq + 1,
                    activeAt: now + 40_000 + step * 1_000,
                    updatedAt: now + 40_000 + step * 1_000,
                    daemonStateVersion: (machine2.daemonStateVersion ?? 0) + 1,
                    daemonState: {
                        status: 'running',
                        pid: 3000 + step,
                    },
                };
                await act(async () => {
                    storage.getState().applyMachines([machine2], false, { sourceServerId: serverId2 });
                });
            }
            expect(scopedCommits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
