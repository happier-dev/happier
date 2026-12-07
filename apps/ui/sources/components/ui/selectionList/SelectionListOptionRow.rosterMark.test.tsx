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
