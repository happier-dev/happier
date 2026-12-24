import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import * as React from 'react';
import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { useMachineUpdates } from './useMachineUpdates';
import { useMachineSecurityObservation } from './useMachineSecurityObservation';
import { useMachineUpdatesPage } from './useMachineUpdatesPage';
import { readMachineUpdateFacts } from '../updates/machineFleetUpdates';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const baseline = storage.getState();
afterEach(async () => { standardCleanup(); vi.restoreAllMocks(); machineRpc.mockReset(); await homes.reset(); storage.setState(baseline, true); });

it('keeps missing counts and reboot unknown, consumes pushed native facts, and stays quiet for unrelated Machine changes', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  const options = { sourceServerId: serverId };
  let machine = createMachineFixture({ daemonState: { status: 'running' } });
  storage.getState().applyMachines([machine], true, options);
  let renders = 0;
  const hook = await renderHook(() => { renders++; return useMachineUpdates({
    machineId: machine.id, serverId, enabled: true, reachable: false,
  }); });
  expect(hook.getCurrent()).toMatchObject({ status: 'unknown', pendingAll: null, pendingSecurity: null, rebootNeeded: null });
  renders = 0;
  for (let index = 0; index < 10; index++) {
    machine = { ...machine, activeAt: index + 20, daemonStateVersion: index + 2,
      daemonState: { ...machine.daemonState, serviceLabel: `service-${index}` } };
    await act(async () => storage.getState().applyMachines([machine], false, options));
  }
  expect(renders).toBe(0);
  machine = { ...machine, daemonStateVersion: 20, daemonState: { ...machine.daemonState,
    setup: { version: 1, desiredRevision: 0, status: 'unverifiable', recipes: [],
      updates: { status: 'drifted', backend: 'apt', pendingAll: 4, pendingSecurity: 2, rebootNeeded: true } } } };
  await act(async () => storage.getState().applyMachines([machine], false, options));
  expect(renders).toBe(1);
  expect(hook.getCurrent()).toMatchObject({ status: 'drifted', pendingAll: 4, pendingSecurity: 2, rebootNeeded: true });
  machine = { ...machine, daemonStateVersion: 21, daemonState: { ...machine.daemonState,
    setup: { ...machine.daemonState!.setup!, updates: { status: 'unavailable', reason: 'needs_admin_to_check', rebootNeeded: true } } } };
  await act(async () => storage.getState().applyMachines([machine], false, options));
  expect(hook.getCurrent()).toMatchObject({ status: 'unavailable', pendingAll: null, pendingSecurity: null, rebootNeeded: true });
});

it('takes no subscriptions or network work while Security is closed', async () => {
  const subscribe = vi.spyOn(storage, 'subscribe');
  const fetch = vi.spyOn(globalThis, 'fetch');
  const hook = await renderHook(() => useMachineUpdates({ serverId: getActiveServerSnapshot().serverId,
    machineId: 'hidden-machine', enabled: false, reachable: true }));
  expect(hook.getCurrent()).toMatchObject({ status: 'unknown', rebootNeeded: null });
  expect(subscribe).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('uses the pushed update owner on Security and Updates even when the Security response disagrees', async () => {
  const serverId = await homes.addHome({ name: 'Security', serverUrl: 'https://machine-security.test',
    serverIdentityId: 'srv_machine_security', accountId: 'test-owner', currentAccount: true });
  const machine = createMachineFixture({ daemonState: { status: 'running', setup: {
    version: 1, desiredRevision: 0, status: 'satisfied', recipes: [],
    updates: { status: 'satisfied', pendingAll: 0, pendingSecurity: 0, rebootNeeded: false },
  } } });
  storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
  const projection = { grade: { kind: 'incomplete', lowerBand: 'A', upperBand: 'F' },
    rows: [{ check: 'osUpdates', state: 'unread', reason: 'needs_admin_to_check' }],
    updates: { status: 'unavailable', reason: 'needs_admin_to_check' } };
  machineRpc.mockResolvedValue(projection);
  const machineIds = [machine.id];
  const fleet = await renderHook(() => useMachineUpdatesPage({ serverId, machineIds, enabled: true }));
  const hook = await renderHook(() => useMachineSecurityObservation({ machineId: machine.id, serverId, enabled: true, reachable: true }));
  await waitForHomeGovernance(() => expect(hook.getCurrent().projection).toEqual(projection));
  expect(hook.getCurrent().updates.observation).toBe(fleet.getCurrent()[0]!.observation);
  expect(hook.getCurrent().updates).toMatchObject({ status: 'satisfied', pendingAll: 0, pendingSecurity: 0, rebootNeeded: false });
  expect(machineRpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ machineId: machine.id, method: RPC_METHODS.MACHINES_SECURITY_INSPECT }));
  expect(machineRpc).toHaveBeenLastCalledWith(expect.objectContaining({ payload: expect.objectContaining({ observation: 'settled' }) }));
  const updates = { status: 'drifted', pendingAll: 45, pendingSecurity: 41, rebootNeeded: false } as const;
  const after = { ...projection, grade: { kind: 'graded', band: 'C' }, updates,
    rows: [{ check: 'osUpdates', state: 'fail', risk: 'gap', evidence: { pendingSecurity: 41, pendingAll: 45 } }] };
  machineRpc.mockResolvedValue(after);
  const published = { ...machine, daemonStateVersion: machine.daemonStateVersion + 1, daemonState: {
    ...machine.daemonState!, setup: { ...machine.daemonState!.setup!, updates: { ...updates, backend: 'apt' as const } },
  } };
  await act(async () => storage.getState().applyMachines([published], false, { sourceServerId: serverId }));
  await waitForHomeGovernance(() => expect(hook.getCurrent().projection).toEqual(after));
  expect(hook.getCurrent().updates.observation).toBe(fleet.getCurrent()[0]!.observation);
  expect(readMachineUpdateFacts(fleet.getCurrent()[0]!.observation)).toMatchObject({ security: 41, all: 45 });
  expect(hook.getCurrent().updates).toMatchObject({ status: 'drifted', pendingSecurity: 41, pendingAll: 45, stale: false });
  expect(machineRpc).toHaveBeenCalledTimes(2);
  expect(machineRpc).toHaveBeenLastCalledWith(expect.objectContaining({ payload: expect.objectContaining({ observation: 'settled' }) }));
  let answer!: (result: unknown) => void;
  machineRpc.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const before = Date.now();
  let refreshed!: Promise<void>;
  await act(async () => { refreshed = hook.getCurrent().refresh(); });
  // Check again keeps the last result up while the Machine reads, then says when it read.
  expect(hook.getCurrent()).toMatchObject({ status: 'ready', checking: true, projection: after });
  await act(async () => { answer(after); await refreshed; });
  expect(hook.getCurrent()).toMatchObject({ status: 'ready', checking: false });
  expect(hook.getCurrent().checkedAt).toBeGreaterThanOrEqual(before);
  expect(machineRpc).toHaveBeenCalledTimes(3);
  expect(machineRpc.mock.lastCall?.[0].payload).not.toHaveProperty('observation');
});

it('Check again replaces a still-pending settled opening read', async () => {
  const serverId = await homes.addHome({ name: 'Security', serverUrl: 'https://machine-security-refresh.test',
    serverIdentityId: 'srv_machine_security_refresh', accountId: 'test-owner', currentAccount: true });
  const machine = createMachineFixture({ daemonState: { status: 'running', setup: {
    version: 1, desiredRevision: 0, status: 'satisfied', recipes: [],
    updates: { status: 'satisfied', pendingAll: 0, pendingSecurity: 0, rebootNeeded: false },
  } } });
  storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
  const fresh = { grade: { kind: 'graded', band: 'A' }, rows: [{ check: 'osUpdates', state: 'pass' }],
    updates: { status: 'satisfied', pendingAll: 0, pendingSecurity: 0, rebootNeeded: false } };
  let settleFirst!: (result: unknown) => void;
  machineRpc.mockImplementationOnce(() => new Promise(resolve => { settleFirst = resolve; })).mockResolvedValue(fresh);
  const hook = await renderHook(() => useMachineSecurityObservation({ machineId: machine.id, serverId, enabled: true, reachable: true }));
  await waitForHomeGovernance(() => expect(machineRpc).toHaveBeenCalledTimes(1));
  expect(machineRpc.mock.calls[0]?.[0].payload).toMatchObject({ observation: 'settled' });

  try {
    await act(async () => { void hook.getCurrent().refresh(); });
    expect(machineRpc).toHaveBeenCalledTimes(2);
    expect(machineRpc.mock.calls[1]?.[0].payload).not.toHaveProperty('observation');
    await waitForHomeGovernance(() => expect(hook.getCurrent().projection).toEqual(fresh));
  } finally {
    await act(async () => { settleFirst({ ...fresh, grade: { kind: 'graded', band: 'F' } }); });
  }
  expect(hook.getCurrent().projection).toEqual(fresh);
});

it('holds Security RPC demand until its retained layout is presented', async () => {
  const serverId = await homes.addHome({ name: 'Security', serverUrl: 'https://machine-security-visibility.test',
    serverIdentityId: 'srv_machine_security_visibility', accountId: 'test-owner', currentAccount: true });
  const machine = createMachineFixture({ daemonState: { status: 'running' } });
  storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
  const projection = { grade: { kind: 'graded', band: 'A' }, rows: [{ check: 'osUpdates', state: 'pass' }],
    updates: { status: 'satisfied', pendingAll: 0, pendingSecurity: 0, rebootNeeded: false } };
  machineRpc.mockResolvedValue(projection);
  let visible = false;
  const hook = await renderHook(() => useMachineSecurityObservation({ machineId: machine.id, serverId, enabled: true, reachable: true }), {
    wrapper: ({ children }) => React.createElement(PluginSurfaceFocusEligibilityProvider, { active: visible, children }),
  });
  expect(machineRpc).not.toHaveBeenCalled();
  visible = true;
  await hook.rerender();
  await waitForHomeGovernance(() => expect(hook.getCurrent().projection).toEqual(projection));
  expect(machineRpc).toHaveBeenCalledTimes(1);
});
