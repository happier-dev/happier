import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createMachineFixture,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storageStore';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { t } from '@/text';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import type { MachineResourceAttentionV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';

// Modal presentation is the platform boundary.
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);
const { ModalProvider } = await import('@/modal');
const { MachinePageHeader } = await import('./MachinePageHeader');
const { MachinePagePresenceProvider } = await import('./machinePagePresence');
const { MachineWorkingCountsProvider } = await import('@/components/machines/work/machineWorkingCounts');

let reachedMs = 0;

afterEach(() => {
  reachedMs = Math.max(reachedMs, Date.now());
  vi.useRealTimers();
  standardCleanup();
});

const calm = {
  v: 1,
  vitals: { state: 'reporting' },
  host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
  attention: { level: 'calm', reasons: [] },
};

async function withMachineHeader({ online, ageMs, bootAgeMs, readAttention }: {
  online: boolean;
  ageMs: number;
  bootAgeMs?: number;
  readAttention?: () => MachineResourceAttentionV1;
},
  verify: (screen: Awaited<ReturnType<typeof renderScreen>>) => Promise<void>,
) {
  // The shared clock keeps the wall time it last read, so the fake clock starts from the real one.
  // One second past a wall-clock minute, so the minute ticks land at known ages.
  // It never runs backwards: each case starts after the time the previous one reached.
  vi.useFakeTimers({ now: (Math.floor(Math.max(Date.now(), reachedMs) / 60_000) + 1) * 60_000 + 1_000 });
  const homes = await serveAccountHomes({
    homes: [{ key: 'a', serverUrl: 'https://offline-age.test', serverIdentityId: 'srv_offline_age', accountId: 'owner', currentAccount: true }],
    route: async () => undefined,
  });
  const serverId = homes.homes.a!.id;
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  const store = getStorage();
  const previous = store.getState();
  const activeAt = Date.now() - ageMs;
  const machine = createHydratedPlainMachineFixture({
    id: 'stopped',
    accountId: 'owner',
    machine: {
      active: online,
      // Home-owned presence (protocol 1): a stopped daemon is offline at once, never by client grace.
      presenceProtocolVersion: 1,
      activeAt,
      isShared: false,
      metadata: {
        ...createMachineFixture({ id: 'stopped' }).metadata!,
        homeDir: '/home/qa',
      },
      daemonState: { resources: { ...calm, host: { ...calm.host, bootedAt: bootAgeMs === undefined ? calm.host.bootedAt : Date.now() - bootAgeMs },
        attention: readAttention?.() ?? calm.attention } },
    },
  });
  store.getState().applyMachines([machine], true);
  // Home answers presence once. The measurement window receives no new publications.
  store.getState().applyMachineActivityUpdates([{ id: machine.id, active: online, activeAt }],
    { sourceServerId: serverId, sourceAccountId: 'owner' });
  // The page reads the Home's stored row, which carries the presence Home answered.
  const stored = resolveServerScopedMachine(store.getState(), serverId, machine.id)!;
  const target = {
    machineId: machine.id,
    requestedServerId: serverId,
    serverId: serverId,
    activeServerId: serverId,
    machine: stored,
    online,
    machineName: 'Stopped',
    machineSentenceName: 'Stopped',
    isServerSwitching: false,
    isHydratingMachine: false,
    switchReady: true,
  };
  const screen = await renderScreen(
    <ModalProvider>
      <MachineWorkingCountsProvider>
        <MachinePagePresenceProvider serverId={serverId} machineId={machine.id}>
          <MachinePageHeader
            target={target}
            managedIdentity={null}
            renaming={false}
            onRename={() => {}}
          />
        </MachinePagePresenceProvider>
      </MachineWorkingCountsProvider>
    </ModalProvider>,
  );
  try {
    await verify(screen);
  } finally {
    await screen.unmount();
    await homes.dispose();
    store.setState(previous);
  }
}

it.each([
  { name: 'calm online', online: true, ageMs: 5_000 },
  { name: 'offline with an absolute last-seen date', online: false, ageMs: 8 * 86_400_000 },
])('fires zero shared clock callbacks in a settled minute when $name', async ({ online, ageMs }) => {
  await withMachineHeader({ online, ageMs }, async screen => {
    const wake = vi.fn();
    const unsubscribe = sessionListRuntimeClock.subscribe(wake);
    const initial = screen.getTextContent();
    try {
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(wake).toHaveBeenCalledTimes(0);
      expect(screen.getTextContent()).toBe(initial);
    } finally {
      unsubscribe();
    }
  });
});

it("ages an offline machine's last seen without new machine data", async () => {
  await withMachineHeader({ online: false, ageMs: 5_000 }, async screen => {
    expect(screen.getTextContent()).toContain(t('time.justNow'));
    // Nothing publishes new presence while the displayed age crosses three minute boundaries.
    for (let minute = 0; minute < 3; minute++) {
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
    }
    expect(screen.getTextContent()).toContain(
      t('time.minutesAgo', { count: 3 }),
    );
  });
});

it('updates the visible uptime at its next minute without a Machine publication', async () => {
  await withMachineHeader({ online: true, ageMs: 5_000, bootAgeMs: 12 * 60_000 + 55_000 }, async screen => {
    expect(screen.getTextContent()).toContain(t('machineVitals.header.upMinutes', { minutes: 12 }));
    await act(async () => { vi.advanceTimersByTime(4_999); });
    expect(screen.getTextContent()).toContain(t('machineVitals.header.upMinutes', { minutes: 12 }));
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(screen.getTextContent()).toContain(t('machineVitals.header.upMinutes', { minutes: 13 }));
  });
});

it('fires at the exact next visible attention-duration change', async () => {
  await withMachineHeader({ online: true, ageMs: 5_000, readAttention: () => ({
    level: 'needs_you',
    reasons: [{ key: 'memory', level: 'needs_you', kind: 'memory_pressure', metric: 'memory',
      since: Date.now() - 6 * 60_000, pressure: 'critical', swapping: true }],
  }) }, async screen => {
    const wake = vi.fn();
    const unsubscribe = sessionListRuntimeClock.subscribe(wake);
    try {
      expect(screen.getTextContent()).toContain(t('machineAttention.details.swapping', {
        duration: t('machineAttention.duration.minutes', { count: 6 }),
      }));
      await act(async () => { vi.advanceTimersByTime(29_999); });
      expect(wake).toHaveBeenCalledTimes(0);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(wake).toHaveBeenCalledTimes(1);
      expect(screen.getTextContent()).toContain(t('machineAttention.details.swapping', {
        duration: t('machineAttention.duration.minutes', { count: 7 }),
      }));
    } finally {
      unsubscribe();
    }
  });
});
