import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { storage } from '@/sync/domains/state/storageStore';

const planMachineUpdatesMock = vi.hoisted(() => vi.fn());

vi.mock('../security/machineUpdatesActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../security/machineUpdatesActions')>();
  return {
    ...actual,
    planMachineUpdates: planMachineUpdatesMock,
  };
});

import { useMachineFleetRollout } from './useMachineFleetRollout';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const baseline = storage.getState();

afterEach(async () => {
  standardCleanup();
  vi.restoreAllMocks();
  planMachineUpdatesMock.mockReset();
  await homes.reset();
  storage.setState(baseline, true);
});

describe('UI-3 Fleet Updates Rollout concurrency contract', () => {
  it('fans out machines.setup.plan concurrently (inFlight > 1, bounded <= 4) while preserving input order', async () => {
    const serverId = await homes.addHome({
      name: 'FleetRollout',
      serverUrl: 'https://fleet-rollout.test',
      serverIdentityId: 'srv_fleet_rollout',
      accountId: 'test-owner',
      currentAccount: true,
    });

    const machines = Array.from({ length: 6 }, (_, index) => ({
      machineId: `machine-${index + 1}`,
      name: `box-${index + 1}`,
      online: true,
      pendingSecurity: 1,
      pendingAll: 2,
      rebootNeeded: false,
      stale: false,
    }));

    const deferreds = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
    let inFlight = 0;
    let maxInFlight = 0;

    planMachineUpdatesMock.mockImplementation((target: { machineId: string }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const deferred = createDeferred<unknown>();
      deferreds.set(target.machineId, deferred);
      return deferred.promise.finally(() => {
        inFlight -= 1;
      });
    });

    const hook = await renderHook(() =>
      useMachineFleetRollout({ serverId, onSettled: () => {} }),
    );

    let preparePromise!: Promise<void>;
    await act(async () => {
      preparePromise = hook.getCurrent().prepare('security', machines);
    });

    // Bounded concurrency: 4 of 6 machines must be in flight simultaneously (not 1).
    await vi.waitFor(() => expect(deferreds.size).toBe(4));
    expect(maxInFlight).toBe(4);

    const makePlanResult = (machineId: string, withPackage: boolean) => ({
      ok: true,
      result: {
        desiredRevision: 1,
        sources: [{ kind: 'direct', setup: {} }],
        exclusions: [],
        support: [],
        updates: {
          observation: {
            status: withPackage ? 'drifted' : 'satisfied',
            backend: 'apt',
            pendingAll: withPackage ? 1 : 0,
            pendingSecurity: withPackage ? 1 : 0,
          },
          ...(withPackage
            ? {
                plan: {
                  v: 1,
                  basis: { kind: 'updates', machineId, scope: 'security' },
                  steps: [
                    {
                      id: 'update',
                      kind: 'package',
                      manager: 'apt',
                      packages: [{ name: `pkg-${machineId}`, version: '1.1' }],
                    },
                  ],
                  nativeFacts: [{ stepId: 'update', status: 'drifted', facts: {} }],
                  planDigest: 'a'.repeat(64),
                },
              }
            : {}),
        },
        review: { target: { homeId: 'srv_fleet_rollout', machineId }, administratorRequired: true, downtime: 'possible' },
      },
    });

    // Resolve out of order (4, 3, 2, 1, then 6, 5) to prove input order is preserved.
    await act(async () => {
      deferreds.get('machine-4')!.resolve(makePlanResult('machine-4', false));
      deferreds.get('machine-3')!.resolve(makePlanResult('machine-3', true));
      deferreds.get('machine-2')!.resolve(makePlanResult('machine-2', true));
      deferreds.get('machine-1')!.resolve(makePlanResult('machine-1', true));
    });

    await vi.waitFor(() => expect(deferreds.size).toBe(6));
    expect(maxInFlight).toBeLessThanOrEqual(4);

    await act(async () => {
      deferreds.get('machine-6')!.resolve(makePlanResult('machine-6', true));
      deferreds.get('machine-5')!.resolve(makePlanResult('machine-5', false));
      await preparePromise;
    });

    expect(hook.getCurrent().rollout.kind).toBe('review');
    if (hook.getCurrent().rollout.kind === 'review') {
      expect(hook.getCurrent().rollout.targets.map((t) => t.machine.machineId)).toEqual([
        'machine-1',
        'machine-2',
        'machine-3',
        'machine-6',
      ]);
      expect(hook.getCurrent().rollout.nothing).toEqual(['box-4', 'box-5']);
    }
  });
});
