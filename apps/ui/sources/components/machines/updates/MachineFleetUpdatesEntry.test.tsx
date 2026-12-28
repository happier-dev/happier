import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createMachineFixture,
  renderHook,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import * as machineFieldRead from '@/sync/store/machineFieldRead';
import * as machineFieldSubscription from '@/sync/store/machineFieldSubscription';
import * as fleetUpdates from './machineFleetUpdates';

const { MachineFleetUpdatesEntry } = await import('./MachineFleetUpdatesEntry');
const { useFleetUpdates } = await import('./useFleetUpdates');
const baseline = storage.getState();
afterEach(() => {
  standardCleanup();
  storage.setState(baseline, true);
});

it('sorts rows only for the open fleet and keeps its setup subscriptions through a rename', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  const machines = Array.from({ length: 100 }, (_, index) => {
    const row = machine(`fleet-${index}`, true, {
      status: index === 99 ? 'drifted' : 'satisfied',
      backend: 'apt', pendingSecurity: index === 99 ? 1 : 0, pendingAll: index === 99 ? 2 : 0,
    });
    return { ...row, metadata: { ...row.metadata!, displayName: `Machine ${index}` } };
  });
  storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
  const sorts = vi.spyOn(fleetUpdates, 'orderFleetUpdatesRows');
  const reads = vi.spyOn(machineFieldRead, 'readMachineField');
  const bindings = vi.spyOn(machineFieldSubscription, 'subscribeMachineFields');
  const entry = await renderScreen(<MachineFleetUpdatesEntry serverId={serverId} item={{ testID: 'fleet-cost', title: 'Updates' }} />);
  let detail: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useFleetUpdates>>>> | undefined;
  try {
    expect(entry.root.findAll(node => node.props.testID === 'fleet-cost')[0]?.props.detail).toBe('1');
    expect.soft(sorts).toHaveBeenCalledTimes(0);

    detail = await renderHook(() => useFleetUpdates(serverId));
    expect.soft(sorts).toHaveBeenCalledTimes(1);
    expect(detail.getCurrent().rows).toHaveLength(100);
    expect(detail.getCurrent().rows[0]).toMatchObject({ machineId: 'fleet-99', name: 'Machine 99', security: 1 });
    expect(detail.getCurrent().summary.withUpdates).toBe(1);
    expect(bindings.mock.calls.length).toBeGreaterThan(0);
    expect(reads.mock.calls.length).toBeGreaterThanOrEqual(100);
    bindings.mockClear();
    reads.mockClear();

    await act(async () => {
      const current = storage.getState().machines['fleet-99']!;
      storage.getState().applyMachines([{ ...current, metadataVersion: current.metadataVersion + 1,
        metadata: { ...current.metadata!, displayName: 'Renamed machine' },
      }], false, { sourceServerId: serverId });
    });
    expect(detail.getCurrent().rows[0]).toMatchObject({ machineId: 'fleet-99', name: 'Renamed machine', security: 1 });
    expect(entry.root.findAll(node => node.props.testID === 'fleet-cost')[0]?.props.detail).toBe('1');
    expect.soft(bindings).toHaveBeenCalledTimes(0);
    expect.soft(reads).toHaveBeenCalledTimes(0);
  } finally {
    await detail?.unmount();
    await entry.unmount();
    sorts.mockRestore();
    reads.mockRestore();
    bindings.mockRestore();
  }
});

const machine = (id: string, online: boolean, updates: object | null) =>
  createMachineFixture({
    id,
    active: online,
    activeAt: online ? Date.now() : 1,
    daemonState: {
      status: 'running',
      ...(updates
        ? {
            setup: {
              version: 1,
              desiredRevision: 0,
              status: 'drifted',
              recipes: [],
              updates,
            },
          }
        : {}),
    },
  });

it('withdraws retained update facts and rollout targets when the online check becomes unavailable', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  const facts = { backend: 'apt', pendingSecurity: 3, pendingAll: 7, rebootNeeded: true, heldPackages: ['openssl'], checkedAt: 1_700_000_000_000 };
  const publish = (status: string, version: number) => storage.getState().applyMachines([
    { ...machine('build', true, { ...facts, status }), daemonStateVersion: version },
  ], true, { sourceServerId: serverId });
  publish('drifted', 1);
  const screen = await renderScreen(<MachineFleetUpdatesEntry serverId={serverId} item={{ testID: 'freshness', title: 'Updates' }} />);
  const fleet = await renderHook(() => useFleetUpdates(serverId));
  const badge = () => screen.root.findAll(node => node.props.testID === 'freshness' && node.props.title === 'Updates')[0]?.props.detail;
  expect(badge()).toBe('1');
  expect(fleetUpdates.fleetRolloutCandidates(fleet.getCurrent().rows, 'all')).toHaveLength(1);

  for (const [status, version] of [['unavailable', 2], ['unverifiable', 3]] as const) {
    await act(async () => { publish(status, version); });
    expect(badge()).toBeUndefined();
    expect(fleet.getCurrent().rows[0]).toMatchObject({
      online: true, security: null, all: null, restartNeeded: false, checkedAt: facts.checkedAt,
    });
    expect(fleet.getCurrent().rows[0]?.held).toBeUndefined();
    expect(fleetUpdates.fleetRolloutCandidates(fleet.getCurrent().rows, 'all')).toEqual([]);
  }

  await act(async () => { publish('drifted', 4); });
  expect(badge()).toBe('1');
  expect(fleetUpdates.fleetRolloutCandidates(fleet.getCurrent().rows, 'all')).toHaveLength(1);
});

it('counts the Machines with system updates waiting, from their pushed facts, and says nothing when none wait', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  const apply = (machines: ReturnType<typeof machine>[]) =>
    storage
      .getState()
      .applyMachines(machines, true, { sourceServerId: serverId });
  apply([
    machine('hetzner', true, {
      status: 'drifted',
      backend: 'apt',
      pendingSecurity: 3,
      pendingAll: 7,
    }),
    machine('vps', true, {
      status: 'drifted',
      backend: 'apt',
      pendingSecurity: 0,
      pendingAll: 2,
      rebootNeeded: true,
    }),
    machine('laptop', true, {
      status: 'satisfied',
      backend: 'apt',
      pendingSecurity: 0,
      pendingAll: 0,
    }),
    // Offline: its last answer is not counted.
    machine('build', false, {
      status: 'drifted',
      backend: 'apt',
      pendingSecurity: 4,
      pendingAll: 9,
    }),
  ]);
  const screen = await renderScreen(
    <MachineFleetUpdatesEntry
      serverId={serverId}
      item={{ testID: 'entry', title: 'Updates' }}
    />,
  );
  const entry = () =>
    screen.root.findAll(
      (node) => node.props.testID === 'entry' && node.props.title === 'Updates',
    )[0]!;
  expect(entry().props.detail).toBe('2');

  await act(async () => {
    apply([
      machine('laptop', true, {
        status: 'satisfied',
        backend: 'apt',
        pendingSecurity: 0,
        pendingAll: 0,
      }),
    ]);
  });
  expect(entry().props.detail).toBeUndefined();
  await screen.unmount();
});
