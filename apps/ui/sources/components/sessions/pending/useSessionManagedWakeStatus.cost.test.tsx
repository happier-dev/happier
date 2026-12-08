import { afterEach, describe, expect, it } from 'vitest';
import { act, createSessionListRenderableSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { useSessionManagedWakeStatus } from './useSessionManagedWakeStatus';

afterEach(() => {
    standardCleanup();
    storage.setState({ machines: {}, machineListByServerId: {}, machineRecordsByServerId: {} });
});

describe('useSessionManagedWakeStatus cost contract', () => {
    it('preserves referential identity across re-renders and ignores unrelated machine display/heartbeat updates', async () => {
        const serverId = 'srv-wake-cost';
        const machineId = 'machine-wake-1';
        const baseMachine = {
            id: machineId,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: Date.now(),
            metadata: { host: 'box-1', displayName: 'Initial Name', homeDir: '/home/u', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/u/.happier' },
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
            managedInputRuntime: { state: 'asleep' as const, nativeReady: true },
        } as any;

        storage.setState({
            machines: { [machineId]: baseMachine },
            machineListByServerId: { [serverId]: [baseMachine] },
            machineRecordsByServerId: { [serverId]: { [machineId]: baseMachine } },
        });

        const rowSession = createSessionListRenderableSessionFixture({
            id: 'sess-wake-1',
            serverId,
            active: false,
            activeAt: 1000,
            pendingActivationAuthorization: {
                v: 1,
                status: 'waiting',
                requestedAt: 2000,
                managedWakeTargetV1: { enrolledMachineId: machineId },
            } as any,
        });

        let renders = 0;
        const hook = await renderHook(
            (props: { session: typeof rowSession }) => {
                renders += 1;
                return useSessionManagedWakeStatus(props.session, serverId);
            },
            { initialProps: { session: rowSession } },
        );

        const first = hook.getCurrent();
        expect(first).toEqual({
            managedWakeMachine: { state: 'asleep', nativeReady: true, activationStatus: 'waiting' },
        });

        // Re-render with identical inputs must keep exact object identity (not break React.memo downstream)
        await hook.rerender({ session: rowSession });
        expect(hook.getCurrent()).toBe(first);

        const rendersBeforeUnrelated = renders;
        // Mutate unrelated machine fields (displayName, activeAt) while nativeState/nativeReady stay unchanged
        for (let i = 0; i < 5; i += 1) {
            const updated = {
                ...baseMachine,
                updatedAt: 10 + i,
                activeAt: Date.now() + 1000 * (i + 1),
                metadata: { ...baseMachine.metadata, displayName: `Renamed ${i}` },
            };
            await act(async () => {
                storage.setState({
                    machines: { [machineId]: updated },
                    machineListByServerId: { [serverId]: [updated] },
                    machineRecordsByServerId: { [serverId]: { [machineId]: updated } },
                });
            });
        }

        // Unrelated machine updates must cause 0 re-renders of managed wake status
        expect(renders - rendersBeforeUnrelated).toBe(0);
        expect(hook.getCurrent()).toBe(first);

        // Positive control: genuine nativeState change MUST propagate
        const waking = {
            ...baseMachine,
            updatedAt: 99,
            managedInputRuntime: { state: 'starting' as const, nativeReady: false },
        };
        await act(async () => {
            storage.setState({
                machines: { [machineId]: waking },
                machineListByServerId: { [serverId]: [waking] },
                machineRecordsByServerId: { [serverId]: { [machineId]: waking } },
            });
        });
        expect(hook.getCurrent()).toEqual({
            managedWakeMachine: { state: 'starting', nativeReady: false, activationStatus: 'waiting' },
        });
        await hook.unmount();
    });
});
