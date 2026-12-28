import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { renderScreen } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

vi.mock('socket.io-client', async (importOriginal) => (
  await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')
).createSessionOpsSocketIoClientBoundary(importOriginal));

it('offers Read again after an unanswered Scheduled read while the Machine is present', async () => {
  const network = await installSessionOpsNetworkBoundary();
  await import('@/sync/ops/actions/defaultActionExecutor');
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { resolveServerScopedMachine } = await import('@/sync/domains/machines/resolveServerScopedMachine');
  const { machineScheduledStore } = await import('@/sync/domains/machines/scheduled/machineScheduledStore');
  const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
  const { MachinePagePresenceProvider, useMachinePageOnline } = await import('@/components/machines/page/machinePagePresence');
  const { MachineScheduledTab } = await import('./MachineScheduledTab');
  const baseline = storage.getState();
  const { id: serverId } = await network.addHome('https://scheduled-tab.test', 'owner', { serverIdentityId: 'srv_scheduled_tab' });
  const machine = { ...createHydratedPlainMachineFixture({ id: 'machine', accountId: 'owner' }),
    presenceProtocolVersion: 1 as const, active: true, activeAt: Date.now() };
  await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
  let failed = false;
  let answer = false;
  network.setRpcAckResponder(async ({ method }) => {
    if (method === RPC_METHODS.MACHINES_SCHEDULED_WATCH) return new Promise(() => {});
    expect(method).toBe(RPC_METHODS.MACHINES_SCHEDULED_LIST);
    if (!answer) {
      failed = true;
      return { ok: false, error: 'Machine did not answer', errorCode: 'target_unavailable' };
    }
    return { ok: true, result: { kind: 'snapshot', revision: 1, nextOffset: null,
      sources: [{ source: 'cron:user', kind: 'available', totalJobs: 1,
        jobs: [{ id: 'daily', name: 'Daily backup', schedule: '0 4 * * *' }] }] } };
  });
  function Body() {
    return <MachineScheduledTab serverId={serverId} machineId={machine.id} machineName="Devbox"
      online={useMachinePageOnline()} params={{ id: 'scheduled' }} setParams={() => {}} />;
  }
  const screen = await renderScreen(<MachinePagePresenceProvider serverId={serverId} machineId={machine.id}>
    <Body />
  </MachinePagePresenceProvider>);
  try {
    await act(async () => { await vi.waitFor(() => expect(failed).toBe(true)); });
    const retry = 'machine-scheduled.error.retry';
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(retry)).not.toBeNull()); });
    expect(screen.findByTestId('machine-scheduled.offline')).toBeNull();
    answer = true;
    await screen.pressByTestIdAsync(retry);
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-scheduled.job.daily')).not.toBeNull()); });
    const admittedMachine = resolveServerScopedMachine(storage.getState(), serverId, machine.id);
    expect(admittedMachine).not.toBeNull();
    if (!admittedMachine) throw new Error('Expected the Home’s Machine inventory');
    await act(async () => { publishMachineActivityForTest([admittedMachine], { active: false, activeAt: machine.activeAt }); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-scheduled.stale')).not.toBeNull()); });
    expect(screen.findByTestId('machine-scheduled.job.daily')).not.toBeNull();
    expect(screen.findByTestId('machine-scheduled.refresh')).toBeNull();
  } finally {
    await screen.unmount();
    machineScheduledStore.reset();
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    storage.setState(baseline, true);
    network.dispose();
  }
});
