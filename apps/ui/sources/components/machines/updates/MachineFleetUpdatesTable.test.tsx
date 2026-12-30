import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import {
  invokeTestInstanceHandler,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { FleetUpdatesRow } from './machineFleetUpdates';

// Standing alone the table scrolls itself; the native list boundary must mount its cells.
vi.mock('react-native', async () => {
  const [{ createCapturingFlatListMock }, { createReactNativeWebMock }] =
    await Promise.all([
      import('@/dev/testkit/mocks/virtualizedList'),
      import('@/dev/testkit/mocks/reactNative'),
    ]);
  return createReactNativeWebMock(
    createCapturingFlatListMock({ renderItems: true }).module,
  );
});

const { MachineFleetUpdatesTable } = await import('./MachineFleetUpdatesTable');
afterEach(() => standardCleanup());

const row = (
  machineId: string,
  facts: Partial<FleetUpdatesRow>,
): FleetUpdatesRow => ({
  machineId,
  name: machineId,
  online: true,
  installationId: null,
  platform: 'linux',
  security: null,
  all: null,
  restartNeeded: false,
  checkedAt: null,
  ...facts,
});

function textOf(node: ReactTestInstance | undefined): string {
  if (!node) return '';
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const CHECKED = Date.UTC(2026, 10, 14, 6, 12);

it('says each Machine’s Security, All, Restart and when it last checked in its own column, and "—" where a Machine can’t say today, never zero', async () => {
  const onOpen = vi.fn();
  const screen = await renderScreen(
    <CoreCollectionScope>
    <MachineFleetUpdatesTable
      testID="fleet"
      onOpen={onOpen}
      rows={[
        row('hetzner', { security: 3, all: 7, checkedAt: CHECKED }),
        row('vps', { security: 0, all: 2, held: 1, restartNeeded: true, checkedAt: CHECKED }),
        row('fresh', {}),
        row('stale', { checkedAt: CHECKED }),
        // Offline: its last answer is not today's count (readFleetUpdatesRow drops it), but when it last checked stays true.
        row('build', { online: false, security: 4, all: 9, checkedAt: CHECKED }),
      ]}
    />
    </CoreCollectionScope>,
  );
  await act(async () => {
    invokeTestInstanceHandler(screen.findByTestId('fleet:stage'), 'onLayout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 944, height: 600 } },
    });
  });
  const rowText = (id: string) =>
    textOf(screen.tree.findAll((node) => node.props.testID === `machines.updates.row.${id}:cell`)[0]);
  const text = screen.getTextContent();
  for (const column of [
    'columnSecurity',
    'columnAll',
    'columnRestart',
    'columnChecked',
  ] as const) {
    expect(text).toContain(t(`machineFleetUpdates.${column}`));
  }
  const notNeeded = t('machineFleetUpdates.restartNotNeeded');
  const needed = t('machineFleetUpdates.restartNeeded');
  // Each row reads the Machine and its system, then Security · All · Restart · Checked, in the columns' order.
  const checked = formatAsOfTime(CHECKED);
  expect(rowText('hetzner')).toContain(`hetzner Linux 3 7 ${notNeeded} ${checked}`);
  expect(rowText('vps')).toContain(`vps Linux · ${t('machineDetailPage.security.heldPackageCount', { count: 1 })} 0 2 ${needed} ${checked}`);
  expect(rowText('fresh')).toContain('fresh Linux — — — —');
  expect(rowText('stale')).toContain(`stale Linux — — — ${t('machineFleetUpdates.checkedAsOf', { time: checked })}`);
  // Offline (lab fUpd build-01): the counts are not today's, the check time is the last one it reported.
  expect(rowText('build')).toContain(`build Linux — — — ${t('machineFleetUpdates.checkedAsOf', { time: checked })}`);
  expect(rowText('build')).not.toMatch(/\b[49]\b/);

  await screen.pressByTestIdAsync('machines.updates.row.hetzner');
  expect(onOpen).toHaveBeenCalledWith('hetzner');
  await screen.unmount();
});

it('says "Not checked yet" once: a narrow row says it only while other Machines of the fleet have answered', async () => {
  const renderNarrow = async (rows: FleetUpdatesRow[]) => {
    const screen = await renderScreen(
      <CoreCollectionScope>
      <MachineFleetUpdatesTable testID="fleet" onOpen={vi.fn()} rows={rows} />
      </CoreCollectionScope>,
    );
    await act(async () => {
      invokeTestInstanceHandler(screen.findByTestId('fleet:stage'), 'onLayout', {
        nativeEvent: { layout: { x: 0, y: 0, width: 340, height: 600 } },
      });
    });
    return screen;
  };
  const notChecked = t('machineFleetUpdates.notChecked');
  // The whole fleet unchecked: the page's count line says it, so the row doesn't repeat it.
  const none = await renderNarrow([row('fresh', {})]);
  expect(none.getTextContent()).toContain('fresh');
  expect(none.getTextContent()).not.toContain(notChecked);
  await none.unmount();
  // Part of the fleet checked: the unchecked row is the exception, and says so.
  const some = await renderNarrow([row('fresh', {}), row('hetzner', { security: 1, all: 2, checkedAt: CHECKED })]);
  expect(some.getTextContent()).toContain(`Linux · ${notChecked}`);
  await some.unmount();
  // An offline Machine in a fleet nobody has checked: the row says it's offline, and not "not checked" again.
  const offline = await renderNarrow([row('away', { online: false })]);
  expect(offline.getTextContent()).toContain(`Linux · ${t('machineDetailPage.offline')}`);
  await offline.unmount();

  const mixed = await renderNarrow([
    row('away', { online: false, appsAndTools: { count: 0, partial: true } }),
    row('busy', { security: 2, all: 30, restartNeeded: true, appsAndTools: { count: 0, partial: true } }),
  ]);
  const away = mixed.findHostByTestId('machines.updates.row.away');
  const busy = mixed.findHostByTestId('machines.updates.row.busy');
  expect(textOf(away ?? undefined)).toContain(`Linux · ${t('machineDetailPage.offline')}`);
  expect(textOf(away ?? undefined)).not.toContain(t('machineFleetUpdates.appsNotChecked'));
  expect(away?.props.accessibilityLabel).not.toContain(t('machineFleetUpdates.appsNotChecked'));
  expect(textOf(busy ?? undefined)).toContain(t('machineFleetUpdates.restartNeeded'));
  const uncheckedApps = `${t('machineFleetUpdates.columnAppsAndTools')}: ${t('machineFleetUpdates.appsNotChecked')}`;
  expect(textOf(busy ?? undefined)).toContain(uncheckedApps);
  expect(busy?.props.accessibilityLabel).toContain(uncheckedApps);
  await mixed.unmount();
});

it('draws no fact columns while no Machine of the fleet has answered: the count line says "Not checked yet" once', async () => {
  const screen = await renderScreen(
    <CoreCollectionScope>
    <MachineFleetUpdatesTable testID="fleet" onOpen={vi.fn()}
      rows={[row('fresh', {}), row('away', { online: false })]} />
    </CoreCollectionScope>,
  );
  await act(async () => {
    invokeTestInstanceHandler(screen.findByTestId('fleet:stage'), 'onLayout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 1100, height: 600 } },
    });
  });
  const text = screen.getTextContent();
  // "All" also starts the table's "All machines" title, so the three distinctive column titles stand for the four.
  for (const column of ['columnSecurity', 'columnRestart', 'columnChecked'] as const) {
    expect(text).not.toContain(t(`machineFleetUpdates.${column}`));
  }
  expect(text).not.toContain('—');
  expect(text).toContain(`Linux · ${t('machineDetailPage.offline')}`);
  await screen.unmount();
});

it('shows placed apps and tools without an operating-system answer and marks offline results in the stack and VoiceOver label', async () => {
  const screen = await renderScreen(
    <CoreCollectionScope>
      <MachineFleetUpdatesTable testID="fleet" onOpen={vi.fn()} rows={[
        row('build', { online: false, appsAndTools: { count: 2, partial: true } }),
        row('fresh', { appsAndTools: { count: 0, partial: true } }),
        row('ready', { appsAndTools: { count: 0, partial: false } }),
      ]} />
    </CoreCollectionScope>,
  );
  for (const width of [1100, 340]) {
    await act(async () => {
      invokeTestInstanceHandler(screen.findByTestId('fleet:stage'), 'onLayout', {
        nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } },
      });
    });
    const title = t('machineFleetUpdates.columnAppsAndTools');
    const lastKnown = t('machineFleetUpdates.appsLastKnown', {
      updates: t('machineFleetUpdates.appsPartial', { updates: t('machineFleetUpdates.appsCount', { count: 2 }) }),
    });
    const text = screen.getTextContent();
    if (width === 1100) {
      expect(text).toContain(title);
      expect(text).toContain(lastKnown);
      expect(text).not.toContain(`${title}: ${lastKnown}`);
    } else {
      expect(text).toContain(`${title}: ${lastKnown}`);
    }
    expect(text).toContain(t('machineFleetUpdates.upToDate'));
    expect(text).toContain(`Linux · ${t('machineDetailPage.offline')}`);
    const build = screen.findHostByTestId('machines.updates.row.build');
    expect(build?.props.accessibilityLabel).toContain(`${title}: ${lastKnown}`);
  }
  await screen.unmount();
});
