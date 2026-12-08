import * as React from 'react';
import { View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Platform: {
      OS: 'web',
      select: <T,>(options: { default?: T; web?: T }) => options.web ?? options.default,
    },
  });
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { PlanOptionRow } = await import('./SelectionListOptionRow');
const { SelectionListRosterContext, SelectionListSelectedMarkContext } = await import('./SelectionListOptionPresentationContext');
const { SelectionListExplicitRowFocusContext } = await import('./SelectionListOptionStateContext');

async function renderRosterRow(state: Readonly<{ selected: boolean; cursor: boolean }>) {
  return renderScreen(
    <SelectionListRosterContext.Provider value>
      <SelectionListSelectedMarkContext.Provider value="check">
        <SelectionListExplicitRowFocusContext.Provider value>
          <PlanOptionRow
            option={{
              id: 'studio',
              label: 'Studio',
              rightAccessory: <View testID="columns" />,
              rosterMark: <View testID="star" />,
            }}
            rootTestID="machines"
            stepId="root"
            isSelected={state.selected}
            isFocused={state.cursor}
            onSelect={() => {}}
            onPushStep={() => {}}
          />
        </SelectionListExplicitRowFocusContext.Provider>
      </SelectionListSelectedMarkContext.Provider>
    </SelectionListRosterContext.Provider>,
  );
}

describe('SelectionListOptionRow roster slot', () => {
  it('keeps the chosen row marked while the keyboard cursor is on it', async () => {
    const screen = await renderRosterRow({ selected: true, cursor: true });
    expect(screen.findByTestId('machines:root:option-selected-mark:studio')).not.toBeNull();
  });

  it('gives a reached row that is not chosen its own mark, and a row at rest neither', async () => {
    const reached = await renderRosterRow({ selected: false, cursor: true });
    expect(reached.findByTestId('star')).not.toBeNull();
    expect(reached.findByTestId('machines:root:option-selected-mark:studio')).toBeNull();
    const rest = await renderRosterRow({ selected: false, cursor: false });
    expect(rest.findByTestId('star')).toBeNull();
  });
});

type Screen = Awaited<ReturnType<typeof renderScreen>>;
type HostNode = { type: unknown; props: Record<string, unknown>; parent: HostNode | null; findAll: (p: (n: HostNode) => boolean) => HostNode[] };

/** Lays the row out at `row` px with its trailing columns at `columns` px (layout is the platform boundary). */
async function layOutRow(screen: Screen, widths: Readonly<{ row: number; columns: number }>) {
  const { act } = await import('react-test-renderer');
  const measured = () => (screen.findAll((node) => typeof node.type === 'string' && typeof node.props?.onLayout === 'function'
    && node.findAll((child) => child.props?.testID === 'columns').length > 0) as unknown as HostNode[]);
  const hosts = measured();
  for (const [index, host] of hosts.entries()) {
    await act(async () => {
      (host.props.onLayout as (event: unknown) => void)({
        nativeEvent: { layout: { width: index === hosts.length - 1 ? widths.columns : widths.row, height: 52, x: 0, y: 0 } },
      });
    });
  }
}

/** Whether the row moved its trailing columns beneath its label (the stacked trailing section spans the row). */
function columnsStacked(screen: Screen): boolean {
  let node = (screen.findAll((n) => n.props?.testID === 'columns') as unknown as HostNode[])[0]?.parent ?? null;
  for (; node; node = node.parent) {
    if (typeof node.type !== 'string') continue;
    const style = Object.assign({}, ...([node.props.style].flat(Infinity).filter(Boolean) as object[])) as Record<string, unknown>;
    if (style.flexDirection === 'column' && style.alignSelf === 'stretch') return true;
  }
  return false;
}

async function renderColumnsRow(roster: boolean) {
  return renderScreen(
    <SelectionListRosterContext.Provider value={roster}>
      <SelectionListSelectedMarkContext.Provider value="check">
        <PlanOptionRow
          option={{ id: 'vps', label: 'vps-1', subtitle: 'Online', rightAccessory: <View testID="columns" /> }}
          rootTestID="machines"
          stepId="root"
          isSelected
          isFocused={false}
          onSelect={() => {}}
          onPushStep={() => {}}
        />
      </SelectionListSelectedMarkContext.Provider>
    </SelectionListRosterContext.Provider>,
  );
}

describe('SelectionListOptionRow roster columns', () => {
  it('keeps a roster row\'s columns and check on the name\'s line in a narrow menu, where a plain row moves them beneath', async () => {
    // The Deploy flow's 420 px machine menu: CPU · Memory · Disk free and the check take 236 px, over half the row.
    const roster = await renderColumnsRow(true);
    await layOutRow(roster, { row: 420, columns: 236 });
    expect(columnsStacked(roster)).toBe(false);
    expect(roster.findByTestId('machines:root:option-selected-mark:vps')).not.toBeNull();

    const plain = await renderColumnsRow(false);
    await layOutRow(plain, { row: 420, columns: 236 });
    expect(columnsStacked(plain)).toBe(true);
  });
});
