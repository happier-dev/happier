import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import type { MachineGuardActivityRowV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { WidgetSizeV1 } from '@happier-dev/protocol/widgets';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';

import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { WidgetFrameBodyMetaContext } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest as publishTruthMachineInventory } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { Machine } from '@/sync/domains/state/storageTypes';

installDisconnectedServerSocketBoundary();
const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Only the Machine network is replaced; credential binding, the Actions front door, the guard store and the rows run for real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => ({ machineRpcWithServerScope: transport.rpc }),
);
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { machineGuardStore } =
  await import('@/sync/domains/machines/guard/machineGuardStore');
const { storage } = await import('@/sync/domains/state/storageStore');
const { MachineActivityWidget } = await import('./MachineActivityWidget');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');

function machine(id: string, host: string): Machine {
  return createMachineFixture({
    id,
    active: true,
    activeAt: Date.now(),
    storageMode: 'plain',
    isShared: false,
    metadata: {
      host,
      platform: 'linux',
      happyCliVersion: '0.3.0',
      happyHomeDir: '/home/leeroy/.happier',
      homeDir: '/home/leeroy',
      resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { idleSessions: { enabled: false } } }),
    },
    access: {
      role: 'manage',
      custodian: { accountId: 'owner', displayName: 'Owner' },
      resourceMode: 'plain',
      accessState: 'ready',
    },
  });
}

function entry(
  overrides: Partial<MachineGuardActivityRowV1>,
): MachineGuardActivityRowV1 {
  return {
    v: 1,
    id: 'e1',
    at: Date.now() - 60_000,
    kind: 'stopped_session',
    rule: 'idle_sessions',
    subject: { kind: 'session', sessionId: 's-1', title: 'Docs link sweep' },
    freedBytes: 700 * 1024 ** 2,
    outcome: 'done',
    wayBack: [
      {
        label: 'resume',
        actionId: 'session.open',
        input: { sessionId: 's-1' },
      },
    ],
    attribution: { kind: 'unknown' },
    ...overrides,
  } as MachineGuardActivityRowV1;
}
/** A receipt whose way back runs on the computer that stopped it. */
const stoppedService = (overrides: Partial<MachineGuardActivityRowV1>) => entry({
  kind: 'stopped_service', rule: 'memory_guard', subject: { kind: 'service', label: 'docs server' },
  wayBack: [{ label: 'start_again', actionId: 'localServices.launcher.start', input: {} }], ...overrides,
});
const list = (entries: MachineGuardActivityRowV1[]) => ({
  entries,
  counts: { stopped: entries.length, cleanedUp: 0, needsLook: 0, others: 0 },
  asOf: Date.now(),
});

function MetaHost(props: Readonly<{ children: React.ReactNode }>) {
  const [meta, setMeta] = React.useState<React.ReactNode>(null);
  return <WidgetFrameBodyMetaContext.Provider value={setMeta}>{meta}{props.children}</WidgetFrameBodyMetaContext.Provider>;
}

async function mount(
  options: Readonly<{
    size?: WidgetSizeV1;
    bound: boolean;
    machines: Machine[];
    rpc: (method: string, payload: Record<string, unknown>) => unknown;
    undoOff?: boolean;
  }>,
) {
  const serverId = await home.addHome({
    name: 'Activity Home',
    serverUrl: `https://activity-widget-${Math.random().toString(36).slice(2)}.test`,
    serverIdentityId: 'srv_activity_widget',
    accountId: 'owner',
  });
  home.answer(serverId, '/v2/account/settings', {
    body: { content: { t: 'plain', v: {} }, version: 1 },
  });
  if (options.undoOff) await home.setActionPolicy(serverId, 'machines.guard.activity.undo', 'ui', 'off');
  storage.setState({
    machines: {},
    machineListByServerId: {},
    machineListStatusByServerId: {},
  });
  await publishTruthMachineInventory({ serverId, accountId: 'owner' }, options.machines);
  transport.rpc.mockImplementation(
    async ({
      method,
      payload,
    }: {
      method: string;
      payload: Record<string, unknown>;
    }) => {
      // The first live watch returns its finite baseline and revision together.
      if (method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH && payload.since === undefined) {
        return { changed: true, since: 0, list: await options.rpc(RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST, payload) };
      }
      const answer = options.rpc(method, payload);
      if (answer !== undefined) return answer;
      if (method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH) return new Promise(() => {});
      throw new Error(`unexpected ${method}`);
    },
  );
  const input: Readonly<Record<string, JsonValue>> = options.bound
    ? { machine: { serverId, machineId: options.machines[0]!.id } }
    : {};
  const screen = await renderScreen(
    <MetaHost>
    <WidgetPresentationProvider
      value={{
        size: options.size ?? 'medium',
        footprint: {
          columns: 2,
          columnSpan: 1,
          rowSpan: 2,
          width: 'half',
          height: 'regular',
        },
      }}
    >
      <MachineActivityWidget
        input={input}
        serverId={serverId}
        testID="activity-widget"
      />
    </WidgetPresentationProvider>
    </MetaHost>,
  );
  return { screen, serverId };
}

const before = storage.getState();
beforeEach(async () => {
  await home.reset();
  machineGuardStore.reset();
  transport.rpc.mockReset();
});
afterEach(async () => {
  standardCleanup();
  machineGuardStore.reset();
  storage.setState(before);
  await home.reset();
});

describe('MachineActivityWidget', () => {
  it.each([['small', 1, 32], ['wide', 4, 64]] as const)(
    'requests only visible activity rows in a %s widget (%i rows, %i Machines)',
    async (size, visibleRows, fleetSize) => {
      const machines = Array.from({ length: fleetSize }, (_, index) => machine(
        `m-${String(index).padStart(3, '0')}`, `Machine ${index}`,
      ));
      // Isolate initial reads from the resulting receipt publications.
      const answer = createDeferred<ReturnType<typeof list>>();
      const { screen } = await mount({
        bound: false,
        size,
        machines,
        rpc: method => method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST ? answer.promise : {},
      });
      try {
        const activityRequests = () => transport.rpc.mock.calls.filter(
          ([request]) => request.method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH && request.payload.since === undefined,
        );
        await vi.waitFor(() => expect(activityRequests().length).toBeGreaterThanOrEqual(visibleRows));
        await flushHookEffects({ cycles: 20, turns: 2 });
        expect(activityRequests().length).toBe(visibleRows);
      } finally {
        await screen.unmount();
        answer.resolve(list([]));
      }
    },
  );

  it('uses the single Activity read for the online Machine after an offline one', async () => {
    const offline = { ...machine('m1', 'Away'), active: false, activeAt: Date.now() - 86_400_000 };
    const online = machine('m2', 'Working');
    const { screen } = await mount({
      bound: false, size: 'small', machines: [offline, online],
      rpc: method => method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST ? list([entry({ id: 'later-online' })]) : undefined,
    });
    await vi.waitFor(() => expect(screen.findByTestId('machine-activity-later-online')).toBeTruthy());
    const baselines = transport.rpc.mock.calls.filter(([call]) =>
      call.method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH && call.payload.since === undefined);
    expect(baselines.map(([call]) => call.payload.machineId)).toEqual([online.id]);
  });

  it('shows Offline for a fleet with no online Machine and no retained Activity', async () => {
    const offline = { ...machine('m1', 'Away'), active: false, activeAt: Date.now() - 86_400_000 };
    const { screen } = await mount({ bound: false, size: 'small', machines: [offline, { ...offline, id: 'm2' }], rpc: () => undefined });
    await vi.waitFor(() => expect(screen.findByTestId('activity-widget.offline')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('newSession.allMachinesOffline'));
    expect(transport.rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH)).toHaveLength(0);
  });

  it.each([true, false])('dates retained receipts after a failed refresh (bound: %s)', async (bound) => {
    const watch = createDeferred<never>();
    const current = machine('m1', 'leeroy-mbp');
    const { screen, serverId } = await mount({
      bound, machines: [current],
      rpc: method => {
        if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) {
          return list([entry({})]);
        }
        return watch.promise;
      },
    });
    await act(async () => {
      publishMachineActivityForTest([current]);
      await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]);
    });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-e1')).not.toBeNull()); });
    expect(screen.findByTestId('activity-widget.asOf')).toBeNull();
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(transport.rpc.mock.calls.some(([call]) => call.method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH)).toBe(true);
    });
    await act(async () => {
      watch.reject(new Error('watch failed'));
    });
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(screen.findByTestId('machine-activity-e1')).not.toBeNull();
      expect(screen.findByTestId('activity-widget.asOf')).not.toBeNull();
    });
  });

  it.each(['manage', 'use'] as const)('offers all-off Set up only for shared Manage (%s)', async (role) => {
    const shared = machine('m1', 'leeroy-mbp');
    const { screen } = await mount({
      bound: true,
      machines: [{ ...shared, isShared: true, access: { ...shared.access!, role },
        metadata: { ...shared.metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { idleSessions: { enabled: false } } }) } }],
      rpc: (method) => method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST ? list([]) : undefined,
    });
    await vi.waitFor(async () => { await flushHookEffects(); expect(screen.findByTestId('activity-widget.notSetUp.empty'), screen.getTextContent()).not.toBeNull(); });
    expect(screen.findByTestId('activity-widget.notSetUp.empty.action') !== null).toBe(role === 'manage');
  });

  it('lets a Use guest resume their own session without offering Start again', async () => {
    const shared = machine('m1', 'leeroy-mbp');
    const { screen } = await mount({
      bound: true,
      machines: [{ ...shared, isShared: true, access: { ...shared.access!, role: 'use' } }],
      rpc: (method) => method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST ? list([entry({}), stoppedService({ id: 'guest-service' })]) : undefined,
    });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-guest-service')).not.toBeNull()); });
    expect(screen.findByTestId('machine-activity-e1-resume')).not.toBeNull();
    expect(screen.findByTestId('machine-activity-guest-service-start_again')).toBeNull();
  });

  it('explains a refused Start again and keeps the original Activity receipt', async () => {
    const { screen } = await mount({
      bound: true,
      machines: [machine('m1', 'leeroy-mbp')],
      undoOff: true,
      rpc: method => method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST ? list([stoppedService({})]) : undefined,
    });
    vi.mocked(Modal.alert).mockClear();
    try {
      await vi.waitFor(() => expect(screen.findByTestId('machine-activity-e1-start_again')).not.toBeNull());
      await screen.pressByTestIdAsync('machine-activity-e1-start_again');
      await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
        t('machineGuard.activity.title'), t('actionConfirmations.turnedOffUnnamedMessage'),
      ));
      expect(transport.rpc.mock.calls.some(([request]) => request.method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO)).toBe(false);
      expect(screen.findByTestId('machine-activity-e1-start_again')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it.each([false, true])('starts a stopped service again for a manager (shared: %s) and then shows what happened', async (isShared) => {
    const undone: unknown[] = [];
    let launcherAvailable = false;
    let entries = [stoppedService({})];
    const { screen } = await mount({
      bound: true,
      machines: [{ ...machine('m1', 'leeroy-mbp'), isShared }],
      rpc: (method, payload) => {
        if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST)
          return list(entries);
        if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO) {
          undone.push(payload.entryId);
          if (!launcherAvailable) return {
            ok: false, errorCode: 'launcher_target_unknown', error: 'launcher_target_unknown',
            details: { status: 'denied', reasonCode: 'launcher_target_unknown' },
          };
          entries = [
            entry({
              id: 'e2',
              at: Date.now(),
              kind: 'undone',
              ref: 'e1',
              wayBack: undefined,
              freedBytes: undefined,
            }),
            stoppedService({ undoneAt: Date.now() }),
          ];
          return { ok: true };
        }
        return undefined;
      },
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('machine-activity-e1-start_again'),
        ).not.toBeNull(),
      );
    });
    expect(screen.getTextContent()).toContain('docs server');
    expect(screen.getTextContent()).toContain(
      '1 automatic action this week · 1 can be undone',
    );
    await screen.pressByTestIdAsync('machine-activity-e1-start_again');
    expect(undone).toContain('e1');
    expect(screen.findByTestId('machine-activity-e1-start_again')).not.toBeNull();
    launcherAvailable = true;
    await screen.pressByTestIdAsync('machine-activity-e1-start_again');
    // The next answer says what happened; the undone receipt has no way back left.
    await act(async () => {
      await vi.waitFor(() =>
        expect(screen.getTextContent()).toContain('Undid an earlier stop'),
      );
    });
    expect(screen.findByTestId('machine-activity-e1-start_again')).toBeNull();
  });

  it.each([false, true])('opens the receipt Machine and Home on Guard Activity (bound: %s)', async (bound) => {
    const first = machine('m1', 'aaa');
    const second = machine('m2', 'zzz');
    const machines = bound ? [first] : [first, second];
    const { screen, serverId } = await mount({
      bound,
      machines,
      rpc: (method, { machineId }) => method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST
        ? list([entry({ id: String(machineId) })]) : undefined,
    });
    const check = async (id: string) => {
      await vi.waitFor(() => expect(screen.findByTestId(`machine-activity-${id}`)).not.toBeNull());
      push.mockClear();
      await screen.pressByTestIdAsync(`machine-activity-${id}`);
      const href = new URL(String(push.mock.lastCall?.[0]), 'https://app.test');
      expect(href.pathname).toBe(`/settings/machines/${id}`);
      expect(Object.fromEntries(href.searchParams)).toMatchObject({ serverId, tab: 'guard', page: 'activity' });
    };
    if (!bound) {
      await check('m2');
      const reordered = [machine('m2', 'aaa'), machine('m1', 'zzz')];
      await act(async () => {
        publishMachineActivityForTest(reordered);
        await publishTruthMachineInventory({ serverId, accountId: 'owner' }, reordered);
      });
    }
    await check('m1');
  });

  it('lists answered receipts newest first and qualifies missing fleet answers', async () => {
    const current = [machine('m1', 'leeroy-mbp'), machine('m2', 'edge-1'), { ...machine('m3', 'studio'), active: false, activeAt: Date.now() - 86_400_000 }];
    const { screen, serverId } = await mount({
      bound: false,
      machines: current,
      rpc: (method, payload) => {
        if (method !== RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST)
          return undefined;
        return payload.machineId === 'm1'
          ? list([entry({ id: 'a', at: Date.now() - 120_000 })])
          : list([
              entry({
                id: 'b',
                at: Date.now() - 30_000,
                kind: 'stopped_service',
                rule: 'memory_guard',
                subject: { kind: 'service', label: 'website · dev server' },
                wayBack: undefined,
              }),
            ]);
      },
    });
    await act(async () => {
      publishMachineActivityForTest(current);
      await publishTruthMachineInventory({ serverId, accountId: 'owner' }, current);
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(screen.findByTestId('machine-activity-a')).not.toBeNull(),
      );
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(screen.findByTestId('machine-activity-b')).not.toBeNull(),
      );
    });
    const text = screen.getTextContent();
    expect(text).toContain('leeroy-mbp');
    expect(text).toContain('edge-1');
    expect(text.indexOf('website · dev server')).toBeLessThan(
      text.indexOf('Docs link sweep'),
    );
    // Each machine is its own daemon read; an offline machine is not asked.
    const asked = transport.rpc.mock.calls.map(([call]) => (call as { method: string; payload?: { machineId?: string } }))
      .filter((call) => call.method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH).map((call) => call.payload?.machineId);
    expect(new Set(asked)).toEqual(new Set(['m1', 'm2']));
    expect(screen.findByTestId('activity-widget.coverage')).not.toBeNull();
    // It says how many machines its week comes from, never a second count of the fleet: the Machines header owns that (TH MB-2).
    const coverage = String(screen.findByTestId('activity-widget.coverage')!.props.children);
    expect(coverage).toMatch(/2/);
    expect(coverage).not.toMatch(/3/);
    await act(async () => {
      const answered = [machine('m1', 'leeroy-mbp'), machine('m2', 'edge-1'), machine('m3', 'studio')];
      publishMachineActivityForTest(answered);
      await publishTruthMachineInventory({ serverId, accountId: 'owner' }, answered);
    });
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(screen.findByTestId('activity-widget.coverage')).toBeNull();
    });
  });

  it('says nothing happened this week as one quiet line, never an empty list', async () => {
    const { screen } = await mount({
      bound: true,
      machines: [machine('m1', 'leeroy-mbp')],
      rpc: (method) =>
        method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST
          ? list([])
          : undefined,
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('activity-widget.notSetUp.empty') ??
            screen.findByTestId('activity-widget.nothing.empty'),
        ).not.toBeNull(),
      );
    });
    // This fixture explicitly disables every automatic rule, so it explains how to set them up.
    expect(screen.getTextContent()).toContain('No automatic actions yet');
  });
});
