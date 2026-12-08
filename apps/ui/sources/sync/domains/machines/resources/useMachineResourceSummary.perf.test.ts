import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useMachineResourceSummary } from './useMachineResourceSummary';
import { useMachineTabFacts } from '@/components/machines/page/useMachineTabFacts';

const baseline = storage.getState();

afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
  storage.setState(baseline, true);
});

describe('UI-5 & UI-7 machine-scoped store subscription contracts', () => {
  it('useMachineResourceSummary performs 0 re-renders on unrelated session mutations', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createMachineFixture({
      id: 'machine-resource-perf',
      daemonState: { status: 'running' },
    });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });

    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useMachineResourceSummary({ serverId, machineId: machine.id });
    });
    expect(hook.getCurrent()).toBeNull();

    renders = 0;
    for (let i = 0; i < 15; i += 1) {
      const session = createSessionFixture({ id: `unrelated-sess-${i}` });
      await act(async () => {
        storage.getState().applySessions([session]);
      });
    }
    expect(renders).toBe(0);
  });

  it('useMachineTabFacts combines 3 selectors into 1 machine-scoped subscription with 0 renders on unrelated sessions', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createMachineFixture({
      id: 'machine-tab-facts-perf',
      metadata: { host: 'dev', platform: 'linux', happyCliVersion: '1.0.0', happyHomeDir: '/home/dev/.happier', homeDir: '/home/dev' },
    });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });

    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useMachineTabFacts(serverId, machine.id);
    });
    expect(hook.getCurrent()).toEqual({
      recipient: !canManageMachine(machine),
      homeDir: '/home/dev',
      platform: 'linux',
    });

    renders = 0;
    for (let i = 0; i < 10; i += 1) {
      const session = createSessionFixture({ id: `unrelated-tab-sess-${i}` });
      await act(async () => {
        storage.getState().applySessions([session]);
      });
    }
    expect(renders).toBe(0);

    // Real-change control: updating homeDir on this machine updates the hook in 1 render.
    const updated = {
      ...machine,
      metadataVersion: machine.metadataVersion + 1,
      metadata: { ...machine.metadata!, homeDir: '/home/updated' },
    };
    await act(async () => {
      storage.getState().applyMachines([updated], false, { sourceServerId: serverId });
    });
    expect(renders).toBe(1);
    expect(hook.getCurrent().homeDir).toBe('/home/updated');
  });
});
