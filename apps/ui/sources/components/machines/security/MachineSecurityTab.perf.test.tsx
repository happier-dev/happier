import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { useMachineSecurityObservation } from './useMachineSecurityObservation';
import { useMachineNetworkRowFacts } from './network/useMachineNetworkLead';

const machineRpc = vi.hoisted(() => vi.fn());
const deploymentInventorySpy = vi.hoisted(() => vi.fn(() => ({
  controller: {},
  snapshot: { value: null },
})));
const deploymentDomainsSpy = vi.hoisted(() => vi.fn(() => ({
  snapshot: { value: null },
})));
const daemonProjectionSpy = vi.hoisted(() => vi.fn(() => ({ inputs: null })));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
  machineRpcWithServerScope: machineRpc,
}));
vi.mock('@/components/projects/deployments/useDeploymentProject', () => ({
  useDeploymentInventory: deploymentInventorySpy,
}));
vi.mock('@/components/projects/deployments/useDeploymentReads', () => ({
  useDeploymentEnvironmentDomains: deploymentDomainsSpy,
}));
vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', () => ({
  useDaemonMergedProjectionInputs: daemonProjectionSpy,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const baseline = storage.getState();

afterEach(async () => {
  standardCleanup();
  vi.restoreAllMocks();
  machineRpc.mockReset();
  deploymentInventorySpy.mockClear();
  deploymentDomainsSpy.mockClear();
  daemonProjectionSpy.mockClear();
  await homes.reset();
  storage.setState(baseline, true);
});

describe('UI-1 Security Tab performance contracts', () => {
  it('fires only 1 machines.security.inspect on open when initial inspect echo lands in store', async () => {
    const serverId = await homes.addHome({
      name: 'SecurityPerf',
      serverUrl: 'https://machine-security-perf.test',
      serverIdentityId: 'srv_machine_security_perf',
      accountId: 'test-owner',
      currentAccount: true,
    });
    const machine = createMachineFixture({
      daemonState: { status: 'running' },
    });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });

    const observedUpdates = {
      status: 'satisfied' as const,
      backend: 'apt' as const,
      pendingAll: 0,
      pendingSecurity: 0,
      rebootNeeded: false,
    };
    const projection = {
      grade: { kind: 'graded', band: 'A' },
      rows: [{ check: 'osUpdates', state: 'pass' }],
      updates: observedUpdates,
    };
    machineRpc.mockResolvedValue(projection);

    const hook = await renderHook(() =>
      useMachineSecurityObservation({
        machineId: machine.id,
        serverId,
        enabled: true,
        reachable: true,
      }),
    );

    await waitForHomeGovernance(() => expect(hook.getCurrent().projection).toEqual(projection));
    expect(machineRpc).toHaveBeenCalledTimes(1);

    // Daemon pushes the exact updates observation that the initial inspect just returned.
    const echoed = {
      ...machine,
      daemonStateVersion: machine.daemonStateVersion + 1,
      daemonState: {
        ...machine.daemonState!,
        setup: {
          version: 1 as const,
          desiredRevision: 0,
          status: 'satisfied' as const,
          recipes: [],
          updates: { ...observedUpdates },
        },
      },
    };
    await act(async () => {
      storage.getState().applyMachines([echoed], false, { sourceServerId: serverId });
    });

    // Count contract: echo of the initial inspect must NOT fire a 2nd RPC.
    expect(machineRpc).toHaveBeenCalledTimes(1);

    // Real-change control: a genuinely new external updates publication MUST re-project.
    const nextUpdates = {
      status: 'drifted' as const,
      backend: 'apt' as const,
      pendingAll: 3,
      pendingSecurity: 1,
      rebootNeeded: false,
    };
    const nextProjection = {
      ...projection,
      grade: { kind: 'graded', band: 'B' },
      updates: nextUpdates,
    };
    machineRpc.mockResolvedValue(nextProjection);
    const externalChange = {
      ...echoed,
      daemonStateVersion: echoed.daemonStateVersion + 1,
      daemonState: {
        ...echoed.daemonState!,
        setup: {
          ...echoed.daemonState!.setup!,
          updates: nextUpdates,
        },
      },
    };
    await act(async () => {
      storage.getState().applyMachines([externalChange], false, { sourceServerId: serverId });
    });
    await waitForHomeGovernance(() => expect(hook.getCurrent().projection).toEqual(nextProjection));
    expect(machineRpc).toHaveBeenCalledTimes(2);
    expect(machineRpc).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: RPC_METHODS.MACHINES_SECURITY_INSPECT,
        payload: expect.objectContaining({ observation: 'settled' }),
      }),
    );
  });

  it('keeps MachineSecurityReach passive (0 deployment inventory/domains/projection calls while on Security root)', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createMachineFixture({
      daemonState: { status: 'running' },
    });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });

    await renderHook(() =>
      useMachineNetworkRowFacts({
        serverId,
        machineId: machine.id,
        machineName: 'dev-box',
        enabled: true,
        needsManage: false,
      }),
    );

    expect(deploymentInventorySpy).toHaveBeenCalledTimes(0);
    expect(deploymentDomainsSpy).toHaveBeenCalledTimes(0);
    expect(daemonProjectionSpy).toHaveBeenCalledTimes(0);
  });
});
