import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableRuntimeActionExecutor } from '@happier-dev/protocol/actions/executor/dispatch';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import { createMachineFixture, makeToolCall, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createComputerRuntimeActionExecutor, type ComputerMachineRpc } from '@/sync/domains/computer/actions/runtimeActionExecutor';
import { useSessionComputerMachine } from '@/sync/domains/computer/sessionComputerMachines';
import { SessionViewerSourceAccountScopeProvider } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ComputerActionResultReference } = await import('@/components/sessions/transcript/references/ComputerActionResultReference');
const { useComputerSessionControl } = await import('./useComputerSessionControl');

const HOME_A = 'home-a';
const HOME_B = 'home-b';
const ACCOUNT_A = 'acct-a';
const MACHINE_A = 'machine-a';
const MACHINE_B = 'machine-b';
const HEARTBEAT_COUNT = 20;
const ROW_COUNT = 10;

function createExecutor(machineRpc: ComputerMachineRpc) {
    const unavailablePort = async (): Promise<never> => { throw new Error('Unexpected non-computer host transport'); };
    return createActionExecutor({
        executionRunStart: unavailablePort,
        executionRunList: unavailablePort,
        executionRunGet: unavailablePort,
        detachedExecutionRunSend: unavailablePort,
        executionRunStop: unavailablePort,
        executionRunAction: unavailablePort,
        executionRunWait: unavailablePort,
        sessionOpen: unavailablePort,
        sessionFork: unavailablePort,
        sessionRollback: unavailablePort,
        sessionSpawnNew: unavailablePort,
        pathsListRecent: unavailablePort,
        machinesList: unavailablePort,
        serversList: unavailablePort,
        reviewEnginesList: unavailablePort,
        agentsBackendsList: unavailablePort,
        agentsModelsList: unavailablePort,
        sessionSendMessage: unavailablePort,
        sessionModeSet: unavailablePort,
        sessionModesList: unavailablePort,
        sessionList: unavailablePort,
        sessionActivityGet: unavailablePort,
        sessionRecentMessagesGet: unavailablePort,
        resetGlobalVoiceAgent: unavailablePort,
        daemonMemorySearch: unavailablePort,
        daemonMemoryGetWindow: unavailablePort,
        daemonMemoryEnsureUpToDate: unavailablePort,
        runtimeActionExecute: createComputerRuntimeActionExecutor({
            executeOnMachine: machineRpc,
            fallback: createUnavailableRuntimeActionExecutor(),
        }),
    } satisfies ActionExecutorDeps);
}

function makeTrackedMachine(
    id: string,
    displayName: string,
    host: string,
    onRead: () => void,
    overrides?: Partial<ReturnType<typeof createMachineFixture>>,
) {
    const base = createMachineFixture({
        id,
        seq: 1,
        active: true,
        activeAt: 10_000,
        updatedAt: 10_000,
        daemonStateVersion: 1,
        metadataVersion: 1,
        metadata: {
            ...createMachineFixture().metadata!,
            displayName,
            host,
        },
        ...overrides,
    });
    return new Proxy(base, {
        get(target, prop, receiver) {
            // `absence` is read by `readDisplayedMachineName` and never by `applyMachines` for unrelated rows.
            if (prop === 'absence') {
                onRead();
            }
            return Reflect.get(target, prop, receiver);
        },
    });
}

function makeActionTool(index: number) {
    return makeToolCall({
        name: 'mcp__happier__action_execute',
        state: 'running',
        input: { actionId: 'computer.capture', input: { machineId: MACHINE_A, nonce: index } },
    });
}

function makeChooseTool(index: number) {
    return makeToolCall({
        name: 'mcp__happier__action_execute',
        state: 'completed',
        input: { actionId: 'computer.capture', input: { machineId: MACHINE_A, nonce: index } },
        result: JSON.stringify({
            status: 'target_selection_required',
            approvalDisplay: { machineDisplayName: 'Owner Choose Name', requiresTargetSelection: true },
        }),
    });
}

async function applyUnrelatedHeartbeats(serverId: string, baseMachine: ReturnType<typeof createMachineFixture>, count: number) {
    let current = baseMachine;
    await act(async () => {
        for (let i = 1; i <= count; i += 1) {
            current = {
                ...current,
                seq: (current.seq ?? 1) + 1,
                active: i % 2 === 1,
                activeAt: 20_000 + i * 1_000,
                updatedAt: 20_000 + i * 1_000,
                daemonStateVersion: (current.daemonStateVersion ?? 1) + 1,
                metadata: { ...current.metadata!, homeDir: `/home/b-${serverId}-${i}` },
            };
            storage.getState().applyMachines([current], false, { sourceServerId: serverId });
        }
    });
    return current;
}

describe('W102-5 server-scoped computer machine subscriptions', () => {
    let previousState: ReturnType<typeof storage.getState> | undefined;
    let scopeOwner: Readonly<{ dispose(): void }> | undefined;

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        scopeOwner?.dispose();
        scopeOwner = undefined;
        if (previousState) {
            storage.setState(previousState, true);
            previousState = undefined;
        }
    });

    async function setupTwoHomeFleet() {
        previousState = storage.getState();
        scopeOwner = await activateStorageAccountScope({ serverId: HOME_A, accountId: ACCOUNT_A });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected active account lifetime');

        let machineAReads = 0;
        const machineA = makeTrackedMachine(MACHINE_A, 'Studio Alpha', 'studio-alpha', () => {
            machineAReads += 1;
        });
        const machineBHomeA = createMachineFixture({
            id: MACHINE_B,
            seq: 1,
            active: true,
            activeAt: 10_000,
            updatedAt: 10_000,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Peer Beta A', host: 'peer-beta-a' },
        });
        const machineBHomeB = createMachineFixture({
            id: MACHINE_B,
            seq: 1,
            active: true,
            activeAt: 10_000,
            updatedAt: 10_000,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Peer Beta B', host: 'peer-beta-b' },
        });
        const machineAHomeB = createMachineFixture({
            id: MACHINE_A,
            seq: 1,
            active: true,
            activeAt: 10_000,
            updatedAt: 10_000,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Studio Alpha Home B', host: 'studio-alpha-b' },
        });

        storage.setState({
            machines: { [MACHINE_A]: machineA, [MACHINE_B]: machineBHomeA },
            machineListByServerId: {
                [HOME_A]: [machineA, machineBHomeA],
                [HOME_B]: [machineAHomeB, machineBHomeB],
            },
            machineListStatusByServerId: {
                [HOME_A]: 'idle',
                [HOME_B]: 'idle',
            },
        });

        return {
            accountLifetime,
            machineA,
            machineBHomeA,
            machineBHomeB,
            getMachineAReads: () => machineAReads,
            resetMachineAReads: () => { machineAReads = 0; },
        };
    }

    it('keeps 10 action rows + 10 choose rows + 1 useComputerSessionControl at 0 wakes across 20 unrelated heartbeats on home-a and home-b while reacting immediately to machine-a', async () => {
        const fleet = await setupTwoHomeFleet();
        const unreachableExecutor = createExecutor(async () => ({
            ok: false,
            errorCode: 'machine_unreachable',
            error: 'Machine is unreachable',
        }));

        const actionTools = Array.from({ length: ROW_COUNT }, (_, i) => makeActionTool(i));
        const chooseTools = Array.from({ length: ROW_COUNT }, (_, i) => makeChooseTool(i));

        let controlRenders = 0;
        let lastControlName: string | null = null;
        const publishedActionNames = new Map<number, string | null | undefined>();

        function ActionProbe(props: Readonly<{ index: number }>) {
            const entry = useSessionComputerMachine(`action-session-${props.index}`, fleet.accountLifetime, HOME_A);
            publishedActionNames.set(props.index, entry?.machineName);
            return null;
        }

        function ControlProbe() {
            controlRenders += 1;
            const control = useComputerSessionControl({
                scope: { serverId: HOME_A, sessionId: 'control-session', machineId: MACHINE_A },
                execute: unreachableExecutor.execute,
                accountLifetime: fleet.accountLifetime,
            });
            lastControlName = control.machineName;
            return null;
        }

        await renderScreen(
            <SessionViewerSourceAccountScopeProvider accountLifetime={fleet.accountLifetime}>
                {actionTools.map((tool, index) => (
                    <React.Fragment key={`action-${index}`}>
                        <ComputerActionResultReference
                            sessionId={`action-session-${index}`}
                            serverId={HOME_A}
                            tool={tool}
                        />
                        <ActionProbe index={index} />
                    </React.Fragment>
                ))}
                {chooseTools.map((tool, index) => (
                    <ComputerActionResultReference
                        key={`choose-${index}`}
                        sessionId={`choose-session-${index}`}
                        serverId={HOME_A}
                        tool={tool}
                    />
                ))}
                <ControlProbe />
            </SessionViewerSourceAccountScopeProvider>,
        );

        expect(lastControlName).toBe('Studio Alpha');
        for (let i = 0; i < ROW_COUNT; i += 1) {
            expect(publishedActionNames.get(i)).toBe('Studio Alpha');
        }

        fleet.resetMachineAReads();
        const baselineControlRenders = controlRenders;

        await applyUnrelatedHeartbeats(HOME_A, fleet.machineBHomeA, HEARTBEAT_COUNT);
        const sameHomeReads = fleet.getMachineAReads();
        const sameHomeControlRenders = controlRenders - baselineControlRenders;

        await applyUnrelatedHeartbeats(HOME_B, fleet.machineBHomeB, HEARTBEAT_COUNT);
        const otherHomeReads = fleet.getMachineAReads() - sameHomeReads;
        const otherHomeControlRenders = controlRenders - baselineControlRenders - sameHomeControlRenders;

        expect({
            sameHomeReads,
            otherHomeReads,
            sameHomeControlRenders,
            otherHomeControlRenders,
        }).toEqual({
            sameHomeReads: 0,
            otherHomeReads: 0,
            sameHomeControlRenders: 0,
            otherHomeControlRenders: 0,
        });

        // Own machine-a rename updates all 10 action rows and useComputerSessionControl immediately (1 control render).
        const beforeRenameControlRenders = controlRenders;
        await act(async () => {
            storage.getState().applyMachines([{
                ...fleet.machineA,
                seq: 2,
                updatedAt: 50_000,
                metadataVersion: 2,
                metadata: { ...fleet.machineA.metadata!, displayName: 'Studio Alpha Renamed' },
            }], false, { sourceServerId: HOME_A });
        });

        expect(controlRenders - beforeRenameControlRenders).toBe(1);
        expect(lastControlName).toBe('Studio Alpha Renamed');
        for (let i = 0; i < ROW_COUNT; i += 1) {
            expect(publishedActionNames.get(i)).toBe('Studio Alpha Renamed');
        }

        // Locking (unavailable/offline identity) withdraws cached name from useComputerSessionControl
        // while noteSessionComputerMachine retains last-known-good name, and restoring updates both.
        const beforeLockControlRenders = controlRenders;
        await act(async () => {
            storage.getState().applyMachines([{
                ...fleet.machineA,
                seq: 3,
                active: false,
                activeAt: 60_000,
                updatedAt: 60_000,
                availability: { kind: 'locked', reason: 'recipient_key_pending' },
            }], false, { sourceServerId: HOME_A });
        });
        expect(controlRenders - beforeLockControlRenders).toBe(1);
        expect(lastControlName).toBeNull();
        for (let i = 0; i < ROW_COUNT; i += 1) {
            expect(publishedActionNames.get(i)).toBe('Studio Alpha Renamed');
        }

        const beforeRestoreControlRenders = controlRenders;
        await act(async () => {
            storage.getState().applyMachines([{
                ...fleet.machineA,
                seq: 4,
                active: true,
                activeAt: 70_000,
                updatedAt: 70_000,
                metadataVersion: 3,
                availability: { kind: 'available' },
                metadata: { ...fleet.machineA.metadata!, displayName: 'Studio Alpha Restored' },
            }], false, { sourceServerId: HOME_A });
        });
        expect(controlRenders - beforeRestoreControlRenders).toBe(1);
        expect(lastControlName).toBe('Studio Alpha Restored');
        for (let i = 0; i < ROW_COUNT; i += 1) {
            expect(publishedActionNames.get(i)).toBe('Studio Alpha Restored');
        }
    });

    it('keeps 10 choose rows completely unsubscribed (0 reads on mount, 0 wakes on unrelated heartbeats, 0 wakes even when machine-a updates)', async () => {
        const fleet = await setupTwoHomeFleet();
        const chooseTools = Array.from({ length: ROW_COUNT }, (_, i) => makeChooseTool(i));

        const screen = await renderScreen(
            <SessionViewerSourceAccountScopeProvider accountLifetime={fleet.accountLifetime}>
                {chooseTools.map((tool, index) => (
                    <ComputerActionResultReference
                        key={`choose-${index}`}
                        sessionId={`choose-only-session-${index}`}
                        serverId={HOME_A}
                        tool={tool}
                    />
                ))}
            </SessionViewerSourceAccountScopeProvider>,
        );

        expect(screen.getTextContent()).toContain('Owner Choose Name');
        const mountReads = fleet.getMachineAReads();
        fleet.resetMachineAReads();

        await applyUnrelatedHeartbeats(HOME_A, fleet.machineBHomeA, HEARTBEAT_COUNT);
        const sameHomeReads = fleet.getMachineAReads();

        await applyUnrelatedHeartbeats(HOME_B, fleet.machineBHomeB, HEARTBEAT_COUNT);
        const otherHomeReads = fleet.getMachineAReads() - sameHomeReads;

        let ownUpdateReads = 0;
        const trackedUpdatedMachineA = makeTrackedMachine(
            MACHINE_A,
            'Studio Alpha Renamed',
            'studio-alpha',
            () => { ownUpdateReads += 1; },
            { seq: 2, active: false, activeAt: 50_000, updatedAt: 50_000, metadataVersion: 2 },
        );
        await act(async () => {
            storage.getState().applyMachines([trackedUpdatedMachineA], false, { sourceServerId: HOME_A });
        });
        const ownMachineUpdateReads = ownUpdateReads;

        expect({
            mountReads,
            sameHomeReads,
            otherHomeReads,
            ownMachineUpdateReads,
        }).toEqual({
            mountReads: 0,
            sameHomeReads: 0,
            otherHomeReads: 0,
            ownMachineUpdateReads: 0,
        });
    });

    it('keeps 10 action rows at 0 wakes on unrelated heartbeats and updates when machine-a changes', async () => {
        const fleet = await setupTwoHomeFleet();
        const actionTools = Array.from({ length: ROW_COUNT }, (_, i) => makeActionTool(i));
        let publishedName: string | null | undefined;

        function Probe() {
            publishedName = useSessionComputerMachine('action-only-0', fleet.accountLifetime, HOME_A)?.machineName;
            return null;
        }

        await renderScreen(
            <SessionViewerSourceAccountScopeProvider accountLifetime={fleet.accountLifetime}>
                {actionTools.map((tool, index) => (
                    <ComputerActionResultReference
                        key={`action-${index}`}
                        sessionId={`action-only-${index}`}
                        serverId={HOME_A}
                        tool={tool}
                    />
                ))}
                <Probe />
            </SessionViewerSourceAccountScopeProvider>,
        );

        expect(publishedName).toBe('Studio Alpha');
        fleet.resetMachineAReads();

        await applyUnrelatedHeartbeats(HOME_A, fleet.machineBHomeA, HEARTBEAT_COUNT);
        const sameHomeReads = fleet.getMachineAReads();

        await applyUnrelatedHeartbeats(HOME_B, fleet.machineBHomeB, HEARTBEAT_COUNT);
        const otherHomeReads = fleet.getMachineAReads() - sameHomeReads;

        expect({ sameHomeReads, otherHomeReads }).toEqual({ sameHomeReads: 0, otherHomeReads: 0 });

        await act(async () => {
            storage.getState().applyMachines([{
                ...fleet.machineA,
                seq: 2,
                updatedAt: 50_000,
                metadataVersion: 2,
                metadata: { ...fleet.machineA.metadata!, displayName: 'Studio Action Updated' },
            }], false, { sourceServerId: HOME_A });
        });
        expect(publishedName).toBe('Studio Action Updated');
    });

    it('keeps useComputerSessionControl at 0 wakes on unrelated heartbeats and reacts to own machine-a and serverId switches', async () => {
        const fleet = await setupTwoHomeFleet();
        const unreachableExecutor = createExecutor(async () => ({
            ok: false,
            errorCode: 'machine_unreachable',
            error: 'Machine is unreachable',
        }));

        let currentServerId = HOME_A;
        let currentLifetime = fleet.accountLifetime;
        let renders = 0;

        const hook = await renderHook(() => {
            renders += 1;
            return useComputerSessionControl({
                scope: { serverId: currentServerId, sessionId: 'isolated-control-session', machineId: MACHINE_A },
                execute: unreachableExecutor.execute,
                accountLifetime: currentLifetime,
            });
        });

        expect(hook.getCurrent().machineName).toBe('Studio Alpha');
        fleet.resetMachineAReads();
        const baseRenders = renders;

        await applyUnrelatedHeartbeats(HOME_A, fleet.machineBHomeA, HEARTBEAT_COUNT);
        const sameHomeReads = fleet.getMachineAReads();
        const sameHomeRenders = renders - baseRenders;

        await applyUnrelatedHeartbeats(HOME_B, fleet.machineBHomeB, HEARTBEAT_COUNT);
        const otherHomeReads = fleet.getMachineAReads() - sameHomeReads;
        const otherHomeRenders = renders - baseRenders - sameHomeRenders;

        expect({
            sameHomeReads,
            otherHomeReads,
            sameHomeRenders,
            otherHomeRenders,
        }).toEqual({
            sameHomeReads: 0,
            otherHomeReads: 0,
            sameHomeRenders: 0,
            otherHomeRenders: 0,
        });

        // Own machine-a display name update -> 1 render.
        const beforeRename = renders;
        await act(async () => {
            storage.getState().applyMachines([{
                ...fleet.machineA,
                seq: 2,
                updatedAt: 50_000,
                metadataVersion: 2,
                metadata: { ...fleet.machineA.metadata!, displayName: 'Studio Control Renamed' },
            }], false, { sourceServerId: HOME_A });
        });
        expect(renders - beforeRename).toBe(1);
        expect(hook.getCurrent().machineName).toBe('Studio Control Renamed');

        // Switch active Home & scope to HOME_B and verify it subscribes to HOME_B's machine-a.
        await act(async () => {
            scopeOwner?.dispose();
            scopeOwner = await activateStorageAccountScope({ serverId: HOME_B, accountId: ACCOUNT_A });
        });
        const homeBLifetime = captureActiveServerAccountScopeLifetime();
        if (!homeBLifetime) throw new Error('Expected home-b account lifetime');
        currentServerId = HOME_B;
        currentLifetime = homeBLifetime;
        await hook.rerender();
        expect(hook.getCurrent().machineName).toBe('Studio Alpha Home B');

        const beforeHomeBRename = renders;
        await act(async () => {
            storage.getState().applyMachines([{
                ...storage.getState().machineRecordsByServerId[HOME_B]![MACHINE_A]!,
                seq: 2,
                updatedAt: 60_000,
                metadataVersion: 2,
                metadata: { ...storage.getState().machineRecordsByServerId[HOME_B]![MACHINE_A]!.metadata!, displayName: 'Studio Home B Renamed' },
            }], false, { sourceServerId: HOME_B });
        });
        expect(renders - beforeHomeBRename).toBe(1);
        expect(hook.getCurrent().machineName).toBe('Studio Home B Renamed');
    });
});
