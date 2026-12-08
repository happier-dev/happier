import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import * as placement from '@/sync/domains/session/external/resolveSessionMachineId';
import { useActiveSessionMachineIds } from '@/sync/store/sessionActiveMachineHooks';

const appUpdateSpy = vi.hoisted(() => vi.fn());
const thisComputerSpy = vi.hoisted(() => vi.fn());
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
    const others = Array.from({ length: 100 }, (_, i) => createSessionFixture({
      id: `other-sess-${i}`, active: true,
      metadata: { machineId: 'some-other-machine', path: '/tmp', host: 'other', homeDir: '/home/other' },
    }));
    storage.getState().applySessions(others);
    const placementReads = vi.spyOn(placement, 'resolveSessionMachineId');

    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useMachineUpdatesRowFacts({ serverId, machineId: machine.id });
    });
    const fleet = await renderHook(useActiveSessionMachineIds);
    const fleetBefore = fleet.getCurrent();
    const migratedMachine = 'migration-machine';
    const deliveries: string[] = [];
    const unsubscribe = [machine.id, migratedMachine, 'some-other-machine'].map(id =>
      storage.subscribe(() => deliveries.push(id), { activeSessionMachinesById: [id] }));

    try {
      expect(appUpdateSpy).toHaveBeenCalledTimes(0);
      expect(thisComputerSpy).toHaveBeenCalledTimes(0);
      expect(bgFactsSpy).toHaveBeenCalledTimes(0);
      expect(hook.getCurrent().happier?.sessionsRunning).toBe(false);

      renders = 0;
      placementReads.mockClear();
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          storage.getState().updateSessionPermissionMode(others[i]!.id, 'default', i + 10);
        });
      }
      expect(renders).toBe(0);
      expect(placementReads).toHaveBeenCalledTimes(0);
      expect(deliveries).toEqual([]);
      expect(fleet.getCurrent()).toBe(fleetBefore);

      // Real-change control: an active session on THIS machine flips sessionsRunning -> true.
      const ownSession = createSessionFixture({
        id: 'own-sess-1',
        active: true,
        metadata: { machineId: ` ${machine.id} `, path: '/tmp', host: 'dev', homeDir: '/home/dev' },
      });
      await act(async () => {
        storage.getState().applySessions([ownSession]);
      });
      expect(hook.getCurrent().happier?.sessionsRunning).toBe(true);
      expect(deliveries.splice(0)).toEqual([machine.id]);
      expect(fleet.getCurrent()).toEqual(new Set(['some-other-machine', machine.id]));
      const migrated = { ...ownSession, metadataVersion: 2, updatedAt: 2,
        metadata: { ...ownSession.metadata!, machineId: migratedMachine } };
      await act(async () => storage.getState().applySessions([migrated]));
      expect(hook.getCurrent().happier?.sessionsRunning).toBe(false);
      expect(deliveries.splice(0)).toEqual([machine.id, migratedMachine]);
      expect(fleet.getCurrent()).toEqual(new Set(['some-other-machine', migratedMachine]));

      await act(async () => storage.getState().applySessions([{ ...ownSession, id: 'own-sess-2' }, { ...ownSession, id: 'own-sess-3' }]));
      expect(hook.getCurrent().happier?.sessionsRunning).toBe(true);
      expect(deliveries.splice(0)).toEqual([machine.id]);
      const fleetWithTwo = fleet.getCurrent();
      renders = 0;
      await act(async () => storage.getState().applySessions([{ ...ownSession, id: 'own-sess-2', active: false, activeAt: 3, updatedAt: 3 }]));
      expect(renders).toBe(0);
      expect(hook.getCurrent().happier?.sessionsRunning).toBe(true);
      expect(deliveries).toEqual([]);
      expect(fleet.getCurrent()).toBe(fleetWithTwo);
      await act(async () => storage.getState().applySessions([{ ...ownSession, id: 'own-sess-3', active: false, activeAt: 3, updatedAt: 3 }]));
      expect(renders).toBe(1);
      expect(hook.getCurrent().happier?.sessionsRunning).toBe(false);
      expect(deliveries.splice(0)).toEqual([machine.id]);
      await act(async () => storage.getState().deleteSession(migrated.id));
      expect(deliveries).toEqual([migratedMachine]);
      expect(fleet.getCurrent()).toEqual(new Set(['some-other-machine']));
    } finally {
      unsubscribe.forEach(stop => stop());
      await fleet.unmount();
      await hook.unmount();
    }
  });
});
