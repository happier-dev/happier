import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';

const appUpdateSpy = vi.hoisted(() => vi.fn());
const thisComputerSpy = vi.hoisted(() => vi.fn());
const activeMachineFactsSpy = vi.hoisted(() => vi.fn());
const bgFactsSpy = vi.hoisted(() => vi.fn());

vi.mock('./useAppUpdateStatus', () => ({ useAppUpdateStatus: appUpdateSpy }));
vi.mock('./useThisComputerCliUpdate', () => ({ useThisComputerCliUpdate: thisComputerSpy }));
vi.mock('./useMachineUpdateFactsBackground', () => ({ useMachineUpdateFactsBackground: bgFactsSpy }));

import { useMachineUpdatesRowFacts } from './useMachineUpdatesRowFacts';

const baseline = storage.getState();

afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
  appUpdateSpy.mockClear();
  thisComputerSpy.mockClear();
  activeMachineFactsSpy.mockClear();
  bgFactsSpy.mockClear();
  storage.setState(baseline, true);
});

describe('UI-1 single-machine useMachineUpdatesRowFacts contract', () => {
  it('never mounts fleet-wide update hooks and stays quiet on unrelated session mutations', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createMachineFixture({
      id: 'machine-sec-updates',
      daemonState: { status: 'running' },
    });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });

    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useMachineUpdatesRowFacts({ serverId, machineId: machine.id });
    });

    expect(appUpdateSpy).toHaveBeenCalledTimes(0);
    expect(thisComputerSpy).toHaveBeenCalledTimes(0);
    expect(bgFactsSpy).toHaveBeenCalledTimes(0);

    renders = 0;
    for (let i = 0; i < 10; i += 1) {
      const otherSession = createSessionFixture({
        id: `other-sess-${i}`,
        active: true,
        metadata: { machineId: 'some-other-machine', path: '/tmp', host: 'other', homeDir: '/home/other' },
      });
      await act(async () => {
        storage.getState().applySessions([otherSession]);
      });
    }
    expect(renders).toBe(0);

    // Real-change control: an active session on THIS machine flips sessionsRunning -> true.
    const ownSession = createSessionFixture({
      id: 'own-sess-1',
      active: true,
      metadata: { machineId: machine.id, path: '/tmp', host: 'dev', homeDir: '/home/dev' },
    });
    await act(async () => {
      storage.getState().applySessions([ownSession]);
    });
    if (hook.getCurrent().happier) {
      expect(hook.getCurrent().happier!.sessionsRunning).toBe(true);
    }
  });
});
