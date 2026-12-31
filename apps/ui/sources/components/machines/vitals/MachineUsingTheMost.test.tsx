import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';
import {
  createProcessesAnswer,
  PROCESSES_FIXTURE_BYTES,
} from '@/components/machines/processes/testkit/processesAnswerFixture';

import { ItemList } from '@/components/ui/lists/ItemList';

import { MachineUsingTheMost } from './MachineUsingTheMost';

vi.mock('@/sync/sync', async () => ({
  sync: (await import('@/dev/testkit/mocks/sync')).createSessionListHydrationSyncBoundary(),
}));

const { MB, GB } = PROCESSES_FIXTURE_BYTES;

/** The section as the Overview holds it: opening an owner brings `tree`, the Processes tab's own answer. */
function UsingTheMost({ tree = null, ...props }: Omit<React.ComponentProps<typeof MachineUsingTheMost>, 'branches' | 'tree'>
  & Readonly<{ tree?: React.ComponentProps<typeof MachineUsingTheMost>['tree'] }>) {
  const [open, setOpen] = React.useState<ReadonlySet<string>>(new Set());
  return <MachineUsingTheMost {...props} tree={open.size > 0 ? tree : null}
    branches={{ open, onOpenChange: (key, isOpen) => setOpen(isOpen ? new Set([key]) : new Set()) }} />;
}
afterEach(() => standardCleanup());

function answerWithFiveOwners() {
  const base = createProcessesAnswer();
  const small = (id: string, memoryBytes: number) => ({
    ...base.owners[2]!,
    rowId: `service:${id}`,
    owner: { kind: 'service' as const, serviceId: id },
    totals: { processCount: 1, memoryBytes, cpuPercent: 0.1 },
    members: [],
  });
  return {
    ...base,
    owners: [
      ...base.owners.map((owner) => ({ ...owner, members: [] })),
      small('tiny', 2 * MB),
      small('small', 40 * MB),
    ],
  };
}

const sample: MachineVitalsSampleV1 = {
  v: 1,
  sampledAt: 1_000,
  intervalMs: 2_000,
  cpu: { reported: true, busyPct: 30 },
  memory: {
    reported: true,
    totalBytes: 64 * GB,
    availableBytes: 40 * GB,
    usedBytes: 24 * GB,
    pressure: { level: 'calm', source: 'psi' },
  },
  disk: { reported: true, volumes: [] },
  network: { reported: false, reason: 'unavailable' },
};

it('shows the four biggest owners read-only, closes with the totals, and every way in opens Processes', async () => {
  const answer = answerWithFiveOwners();
  const open = vi.fn();
  const screen = await renderScreen(
    <ItemList><UsingTheMost
      serverId="server"
      machineId="machine"
      machineName="leeroy-mbp"
      sample={sample}
      cpuCapacityCores={18}
      processes={answer}
      processesStatus="ready"
      offline={false}
      onOpenProcesses={open}
    /></ItemList>,
  );
  await measureMountedCollections(screen, { width: 1200 });

  const memoryCells = screen.findAll(
    (node) =>
      typeof node.props.testID === 'string' &&
      node.props.testID.startsWith('machine-processes-memory-') &&
      typeof node.type === 'string',
  );
  const shown = [
    ...new Set(
      memoryCells.map((node) =>
        String(node.props.testID).slice('machine-processes-memory-'.length),
      ),
    ),
  ];
  expect(shown).toHaveLength(4);
  // The smallest owner is the one left for the tab.
  expect(shown.some((key) => key.includes('tiny'))).toBe(false);
  // Read-only: the tab's row menu is not offered here.
  expect(
    screen.findAll((node) =>
      String(node.props.testID ?? '').startsWith('machine-processes-menu-'),
    ),
  ).toHaveLength(0);

  const text = screen.getTextContent();
  expect(text).toContain('Happier in total');
  // Each owner says how many processes it holds, although the Overview does not list them (lab b1).
  const held = Math.max(...answer.owners.map((owner) => owner.totals.processCount));
  expect(held).toBeGreaterThan(1);
  expect(text).toContain(`${held} processes`);
  expect(text).toContain(`${answer.totals.happier.processCount} in Processes`);
  expect(text).toContain('Everything else on leeroy-mbp');

  await screen.pressByTestIdAsync('machine-using-the-most-count');
  await screen.pressByTestIdAsync('machine-using-the-most-open');
  expect(open).toHaveBeenCalledTimes(2);
});

const renderWith = (
  processes: React.ComponentProps<typeof MachineUsingTheMost>['processes'],
  processesStatus: React.ComponentProps<typeof MachineUsingTheMost>['processesStatus'] = processes ? 'ready' : 'loading',
  offline = false,
) => renderScreen(
  <ItemList><UsingTheMost
    serverId="server"
    machineId="machine"
    machineName="leeroy-mbp"
    sample={sample}
    cpuCapacityCores={18}
    processes={processes}
    processesStatus={processesStatus}
    offline={offline}
    onOpenProcesses={() => {}}
  /></ItemList>,
);

it('keeps its place with one quiet line when nothing Happier started is running, or while it is read, or when it cannot be', async () => {
  const none = await renderWith({ ...createProcessesAnswer(), owners: [] });
  expect(none.findByTestId('machine-using-the-most')).toBeNull();
  expect(none.findByTestId('machine-using-the-most-empty')).toBeTruthy();
  expect(none.findByTestId('machine-using-the-most-open')).toBeTruthy();

  const reading = await renderWith(null);
  expect(reading.findByTestId('machine-using-the-most-reading')).toBeTruthy();

  const failed = await renderWith({ ...createProcessesAnswer(), state: 'unavailable' as const });
  expect(failed.findByTestId('machine-using-the-most-unavailable')).toBeTruthy();
});

it('does not keep reading after the Processes read failed, and does not call a failed read empty', async () => {
  for (const status of ['error', 'unavailable', 'not_supported'] as const) {
    const failed = await renderWith(null, status);
    expect(failed.findByTestId('machine-using-the-most-reading')).toBeNull();
    expect(failed.findByTestId('machine-using-the-most-empty')).toBeNull();
    expect(failed.findByTestId('machine-using-the-most-unavailable')).toBeTruthy();
  }
});

it('says an offline machine has no census to read, instead of calling it a failed read or still reading', async () => {
  const offline = await renderWith(null, 'unavailable', true);
  expect(offline.findByTestId('machine-using-the-most-offline')).toBeTruthy();
  expect(offline.findByTestId('machine-using-the-most-unavailable')).toBeNull();
  expect(offline.findByTestId('machine-using-the-most-reading')).toBeNull();
});

it('draws the CPU trend beside each owner from the one watched answer, and shows its memory order without offering another', async () => {
  const answer = answerWithFiveOwners();
  const samples = (spread: number) => Array.from({ length: 6 }, (_, index) => ({ capturedAtMs: 1_000 * index, cpuPercent: 1 + spread * (index % 2), memoryBytes: 1 }));
  const screen = await renderWith({ ...answer, history: { 'session:refactor': samples(4), 'service:website': samples(0) } });
  await measureMountedCollections(screen, { width: 1200 });
  const trends = (key: string) => screen.findByTestId(`machine-processes-row-${key}`)!
    .findAll((node) => node.props.variant === 'line' && node.props.size === 'inline').length;
  expect(trends('o:session:refactor')).toBeGreaterThan(0);
  // The row is the control: its trend offers none inside it.
  const drawn = screen.findByTestId('machine-processes-row-o:session:refactor')!
    .findAll((node) => node.props.variant === 'line' && node.props.size === 'inline')[0]!;
  expect(drawn.findAll((node) => node.props.accessibilityRole === 'button' || node.props.role === 'button' || node.props.accessible === true)).toHaveLength(0);
  // A flat line says nothing.
  expect(trends('o:service:website')).toBe(0);
  expect(screen.getTextContent()).toContain('Memory ↓');
  expect(screen.findAll((node) => String(node.props.testID ?? '').startsWith('machine-using-the-most:sort:'))).toHaveLength(0);
  expect(screen.findAll((node) => String(node.props.accessibilityLabel ?? '').includes('sorted by memory')).length).toBeGreaterThan(0);
});

/** The chevron's press does not reach its row, whose own press opens Processes. */
const toggleRefactor = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
  await act(async () => { screen.findByTestId('machine-processes-row-o:session:refactor:branch')!.props.onPress({ stopPropagation: () => {} }); });
};

it('opens an owner in place onto its processes without leaving for Processes', async () => {
  const answer = answerWithFiveOwners();
  const open = vi.fn();
  const mount = (tree: ReturnType<typeof createProcessesAnswer> | null) => renderScreen(<ItemList><UsingTheMost serverId="server" machineId="machine"
    machineName="studio-laptop" sample={sample} cpuCapacityCores={18} processes={answer} processesStatus="ready" offline={false} tree={tree} onOpenProcesses={open} /></ItemList>);
  const screen = await mount(createProcessesAnswer());
  await measureMountedCollections(screen, { width: 1200 });
  // One process opens too: every program has its chevron (lab b1).
  expect(screen.findByTestId('machine-processes-row-o:service:website:branch')).not.toBeNull();
  expect(screen.findByTestId('machine-processes-row-p:tsgo')).toBeNull();
  await toggleRefactor(screen);
  expect(screen.findByTestId('machine-processes-row-p:tsgo')).not.toBeNull();
  expect(screen.findByTestId('machine-processes-row-l:left-next')).toBeNull();
  await toggleRefactor(screen);
  expect(screen.findByTestId('machine-processes-row-p:tsgo')).toBeNull();
  expect(open).not.toHaveBeenCalled();

  const reading = await mount(null);
  await measureMountedCollections(reading, { width: 1200 });
  await toggleRefactor(reading);
  expect(reading.findByTestId('machine-processes-row-f:o:session:refactor')).not.toBeNull();
});
