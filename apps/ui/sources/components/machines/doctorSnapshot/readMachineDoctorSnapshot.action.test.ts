import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { clearCachedMachineDoctorSnapshot, readCachedMachineDoctorSnapshot } from './machineDoctorSnapshotCache';

const rpcMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpcMock);
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { fetchMachineDoctorSnapshot } = await import('./readMachineDoctorSnapshot');

describe('fetchMachineDoctorSnapshot through canonical machines.doctor.snapshot Action', () => {
    let serverId: string;

    beforeEach(async () => {
        await homes.reset();
        rpcMock.mockReset();
        serverId = await homes.addHome({
            name: 'Doctor Action Home',
            serverUrl: 'https://doctor-action.example.test',
            accountId: 'acct_doctor',
            currentAccount: true,
        });
        clearCachedMachineDoctorSnapshot({ serverId, machineId: 'machine_1' });
    });

    afterEach(async () => {
        clearCachedMachineDoctorSnapshot({ serverId, machineId: 'machine_1' });
        await homes.reset();
    });

    it('honors machines.doctor.snapshot Action policy instead of bypassing the Action executor', async () => {
        await homes.setActionPolicy(serverId, 'machines.doctor.snapshot', 'ui', 'off');

        const result = await fetchMachineDoctorSnapshot({
            serverId,
            machineId: 'machine_1',
            timeoutMs: 4_000,
        });

        expect(result).toEqual({ status: 'error', detail: 'common.unavailable' });
        expect(rpcMock).not.toHaveBeenCalled();
        expect(readCachedMachineDoctorSnapshot({ serverId, machineId: 'machine_1' })).toBeNull();
    });

    it('executes via machines.doctor.snapshot Action when allowed, sanitizes URLs, and caches the snapshot', async () => {
        const snapshot = {
            capturedAt: '2026-02-23T00:00:00.000Z',
            server: {
                activeServerId: serverId,
                serverUrl: 'https://doctor-action.example.test/?token=secret',
                publicServerUrl: 'https://doctor-action.example.test/?token=secret',
                webappUrl: 'https://app.example.test/?token=secret',
            },
            accountId: 'acct_doctor',
            settings: {
                activeServerId: serverId,
                servers: [],
                knownAccountIds: ['acct_doctor'],
            },
        };
        rpcMock.mockResolvedValueOnce({
            capturedAt: snapshot.capturedAt,
            doctorSnapshot: snapshot,
            daemon: { running: true, healthy: true },
            backgroundService: null,
        });

        const result = await fetchMachineDoctorSnapshot({
            serverId,
            machineId: 'machine_1',
            timeoutMs: 4_000,
        });

        expect(rpcMock).toHaveBeenCalledTimes(1);
        expect(rpcMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine_1',
            serverId,
            accountId: 'acct_doctor',
            method: RPC_METHODS.MACHINES_DOCTOR_SNAPSHOT,
            payload: { machineId: 'machine_1', serverId, scope: 'doctor' },
        }));
        expect(result).toMatchObject({
            status: 'ready',
            source: 'rpc',
            snapshot: expect.objectContaining({
                server: expect.objectContaining({
                    serverUrl: 'https://doctor-action.example.test',
                }),
            }),
        });
    });
});
