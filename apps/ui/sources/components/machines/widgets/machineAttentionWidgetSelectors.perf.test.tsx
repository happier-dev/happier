import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MachinePublishedResourceSummaryV1Schema } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';

import {
  createMachineFixture,
  renderHook,
  standardCleanup,
} from '@/dev/testkit';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import * as machineResourcesPolicy from '@/sync/domains/machines/resources/machineResourcesPolicy';
import * as machineResolution from '@/sync/domains/machines/resolveServerScopedMachine';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachinesNeedingAttention } from '@/components/machines/attention/useMachinesNeedingAttention';
import { useMachineWidgetMachine } from '@/components/machines/widgets/machineWidgetKit';
import { useActivityMachineFacts } from '@/components/machines/widgets/MachineActivityWidget';
import { useMachineRowNeedsAttention } from '@/components/machines/summary/MachineListRowSummary';

const before = storage.getState();

function makeMachine(
  id: string,
  host: string,
  overrides: Partial<Machine> = {},
): Machine {
  const baseMetadata = createMachineFixture().metadata;
  if (baseMetadata === null) throw new Error('Machine fixture metadata is missing');
  return createMachineFixture({
    id,
    active: true,
    activeAt: Date.now(),
    metadata: {
      ...baseMetadata,
      host,
    },
    ...overrides,
  });
}

function makeAttentionMachine(id: string, host: string): Machine {
  return makeMachine(id, host, {
    daemonState: {
      resources: {
        v: 1,
        vitals: { state: 'reporting' },
        host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
        attention: {
          level: 'needs_you',
          reasons: [
            {
              key: 'memory',
              metric: 'memory',
              kind: 'memory_pressure',
              since: 1,
              level: 'needs_you',
              pressure: 'critical',
              swapping: false,
            },
          ],
        },
      },
    },
  });
}

beforeEach(async () => {
  await selectActiveTestHomeForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  standardCleanup();
  storage.setState(before);
});

describe('machine attention & widget selector performance (W10-B M1)', () => {
  it('keeps the passive row attention read local and still sees a report without sampled host vitals', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const scope = { serverId, accountId: 'perf-account' };
    const target = makeMachine('row-target', 'row-host');
    const foreign = makeMachine('row-foreign', 'other-host');
    await publishMachineInventoryForTest(scope, [target, foreign]);

    const hook = await renderHook(() => useMachineRowNeedsAttention(serverId, target.id));
    expect(hook.getCurrent()).toBe(false);
    const resolveMachine = vi.spyOn(machineResolution, 'resolveServerScopedMachine');
    await act(async () => {
      storage.getState().applyMachines([{ ...foreign, seq: foreign.seq + 1, daemonState: { tick: 1 } }],
        false, { sourceServerId: serverId, sourceAccountId: scope.accountId });
    });
    expect(resolveMachine).not.toHaveBeenCalled();

    const reported = makeAttentionMachine(target.id, 'row-host');
    const { attention } = MachinePublishedResourceSummaryV1Schema.parse(reported.daemonState?.resources);
    await act(async () => {
      storage.getState().applyMachines([{
        ...target,
        seq: target.seq + 1,
        daemonStateVersion: target.daemonStateVersion + 1,
        daemonState: { resources: { v: 1, vitals: { state: 'unavailable', reason: 'helper_missing', since: 1 }, attention } },
      }], false, { sourceServerId: serverId, sourceAccountId: scope.accountId });
    });
    expect(hook.getCurrent()).toBe(true);
    await hook.unmount();
  });

  it('useMachinesNeedingAttention performs 0 Zod safeParse calls and 0 re-renders across 15 foreign-machine updates', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const att1 = makeAttentionMachine('att-0001', 'alpha-box');
    const att2 = makeAttentionMachine('att-0002', 'beta-box');
    const foreign = makeMachine('for-0001', 'foreign-box');

    await publishMachineInventoryForTest(
      { serverId, accountId: 'perf-account' },
      [att1, att2, foreign],
    );

    let renderCount = 0;
    const hook = await renderHook(() => {
      renderCount += 1;
      return useMachinesNeedingAttention();
    });

    const initialRows = hook.getCurrent();
    expect(initialRows).toHaveLength(2);

    const safeParseSpy = vi.spyOn(
      MachinePublishedResourceSummaryV1Schema,
      'safeParse',
    );
    renderCount = 0;

    for (let i = 1; i <= 15; i += 1) {
      await act(async () => {
        storage.getState().applyMachines(
          [
            {
              ...foreign,
              seq: foreign.seq + i,
              activeAt: foreign.activeAt + i * 1_000,
              daemonStateVersion: foreign.daemonStateVersion + i,
              daemonState: { tick: i },
            },
          ],
          false,
          { sourceServerId: serverId, sourceAccountId: 'perf-account' },
        );
      });
    }

    expect(safeParseSpy.mock.calls.length).toBe(0);
    expect(renderCount).toBe(0);
    expect(hook.getCurrent()).toBe(initialRows);

    // Updating an actual attention machine still updates the projection.
    await act(async () => {
      storage.getState().applyMachines(
        [
          {
            ...att1,
            seq: att1.seq + 1,
            metadata: { ...att1.metadata!, host: 'alpha-renamed' },
          },
        ],
        false,
        { sourceServerId: serverId, sourceAccountId: 'perf-account' },
      );
    });
    expect(hook.getCurrent().some((row) => row.title.includes('alpha-renamed'))).toBe(true);

    await hook.unmount();
  });

  it('useMachineWidgetMachine causes 0 re-renders across 10 foreign-machine updates while still updating on display-name collisions', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const target = makeMachine('tgt-1111aaaa', 'devbox');
    const foreign = makeMachine('for-2222bbbb', 'worker-1');

    await publishMachineInventoryForTest(
      { serverId, accountId: 'perf-account' },
      [target, foreign],
    );

    const widgetTarget = { serverId, machineId: target.id };
    let renderCount = 0;
    const hook = await renderHook(() => {
      renderCount += 1;
      return useMachineWidgetMachine(widgetTarget);
    });

    expect(hook.getCurrent().name).toBe('devbox');
    renderCount = 0;

    for (let i = 1; i <= 10; i += 1) {
      await act(async () => {
        storage.getState().applyMachines(
          [
            {
              ...foreign,
              seq: foreign.seq + i,
              activeAt: foreign.activeAt + i * 1_000,
              daemonStateVersion: foreign.daemonStateVersion + i,
              daemonState: { tick: i },
            },
          ],
          false,
          { sourceServerId: serverId, sourceAccountId: 'perf-account' },
        );
      });
    }

    expect(renderCount).toBe(0);
    expect(hook.getCurrent().name).toBe('devbox');

    // A foreign rename that creates a display-name collision must still disambiguate `name`.
    await act(async () => {
      storage.getState().applyMachines(
        [
          {
            ...foreign,
            seq: foreign.seq + 100,
            metadata: { ...foreign.metadata!, host: 'devbox' },
          },
        ],
        false,
        { sourceServerId: serverId, sourceAccountId: 'perf-account' },
      );
    });
    expect(hook.getCurrent().name).toContain('devbox');
    expect(hook.getCurrent().name).toContain('·');

    // Removing the collision restores the plain name.
    await act(async () => {
      storage.getState().applyMachines(
        [
          {
            ...foreign,
            seq: foreign.seq + 101,
            metadata: { ...foreign.metadata!, host: 'worker-2' },
          },
        ],
        false,
        { sourceServerId: serverId, sourceAccountId: 'perf-account' },
      );
    });
    expect(hook.getCurrent().name).toBe('devbox');

    await hook.unmount();
  });

  it('uses the alias-qualified Home when assigning a same-name machine hint', async () => {
    const activeServerId = getActiveServerSnapshot().serverId;
    const serverUrl = 'https://widget-name-alias.test';
    const home = await upsertServerProfile({ serverUrl, name: 'Widget Home' });
    const identity = 'srv_widget-name-alias';
    await setServerProfileIdentityForUrl(serverUrl, identity);
    const target = makeMachine('target-a', 'devbox');
    const foreign = makeMachine('foreign-a', 'devbox');
    await publishMachineInventoryForTest({ serverId: activeServerId, accountId: 'perf-account' }, [target, foreign]);
    await publishMachineInventoryForTest({ serverId: home.id, accountId: 'perf-other-account' }, [target]);

    const hook = await renderHook(() => useMachineWidgetMachine({ serverId: identity, machineId: target.id }));
    expect(hook.getCurrent().name).toBe('devbox');

    await act(async () => {
      await publishMachineInventoryForTest({ serverId: home.id, accountId: 'perf-other-account' },
        [target, makeMachine('target-b', 'devbox')]);
    });
    expect(hook.getCurrent().name).toBe('devbox · target-a');
    await hook.unmount();
  });

  it('useActivityMachineFacts performs 0 policy parses and 0 re-renders across 10 foreign-machine updates', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const m1 = makeMachine('act-0001', 'studio-1', {
      metadata: {
        ...createMachineFixture().metadata!,
        host: 'studio-1',
        resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1 }),
      },
    });
    const m2 = makeMachine('act-0002', 'studio-2', {
      metadata: {
        ...createMachineFixture().metadata!,
        host: 'studio-2',
        resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1 }),
      },
    });
    const foreign = makeMachine('for-0001', 'foreign-box');

    await publishMachineInventoryForTest(
      { serverId, accountId: 'perf-account' },
      [m1, m2, foreign],
    );

    const machineIds = [m1.id, m2.id];
    let renderCount = 0;
    const hook = await renderHook(() => {
      renderCount += 1;
      return useActivityMachineFacts(serverId, machineIds);
    });

    const initialFacts = hook.getCurrent();
    expect(initialFacts).toHaveLength(2);
    expect(initialFacts[0]?.name).toBe('studio-1');
    expect(initialFacts[1]?.name).toBe('studio-2');

    const policySpy = vi.spyOn(
      machineResourcesPolicy,
      'readSyncedMachineResourcesPolicy',
    );
    renderCount = 0;

    for (let i = 1; i <= 10; i += 1) {
      await act(async () => {
        storage.getState().applyMachines(
          [
            {
              ...foreign,
              seq: foreign.seq + i,
              activeAt: foreign.activeAt + i * 1_000,
              daemonStateVersion: foreign.daemonStateVersion + i,
              daemonState: { tick: i },
            },
          ],
          false,
          { sourceServerId: serverId, sourceAccountId: 'perf-account' },
        );
      });
    }

    expect(policySpy.mock.calls.length).toBe(0);
    expect(renderCount).toBe(0);
    expect(hook.getCurrent()).toBe(initialFacts);

    // Updating a displayed machine's name still updates facts.
    await act(async () => {
      storage.getState().applyMachines(
        [
          {
            ...m1,
            seq: m1.seq + 1,
            metadata: { ...m1.metadata!, host: 'studio-1-renamed' },
          },
        ],
        false,
        { sourceServerId: serverId, sourceAccountId: 'perf-account' },
      );
    });
    expect(hook.getCurrent()[0]?.name).toBe('studio-1-renamed');

    await hook.unmount();
  });
});
