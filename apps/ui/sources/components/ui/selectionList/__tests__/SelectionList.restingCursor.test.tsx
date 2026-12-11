import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { SelectionList } from '../SelectionList';
import type { SelectionListStep } from '../_types';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

// An action menu (the Workflow step palette, lab workflow-canvas-v2-1205 canvas-palette): ↵ acts on the row the
// list starts on, so that row shows as active from the moment the menu opens with the keyboard in its search.
const menu: SelectionListStep = {
  id: 'root',
  inputPlaceholder: 'Search steps, Actions, workflows',
  sections: [
    {
      kind: 'static',
      id: 'kinds',
      options: [
        {
          id: 'agent',
          label: 'Agent step',
          subtitle: 'An agent does the work in a session',
        },
        {
          id: 'action',
          label: 'Action',
          subtitle: 'One Action from GitHub, Linear, Slack…',
        },
        {
          id: 'condition',
          label: 'Condition',
          subtitle: 'Continue one way or the other on a value',
        },
      ],
    },
  ],
};

async function render(
  props: Readonly<{ autoFocusInputOnWeb?: boolean; selectedOptionId?: string }>,
) {
  return renderScreen(
    <SelectionList
      rootStep={menu}
      optionPresentation="menu"
      {...props}
      onSelect={vi.fn()}
      onRequestClose={vi.fn()}
      disableTransitions
      testID="sl"
    />,
  );
}

type Screen = Awaited<ReturnType<typeof render>>;

/** The rows the list paints as its one active row (the keyboard cursor's fill). */
function activeRows(screen: Screen): Set<string> {
  return new Set(
    screen.tree.root
      .findAll(
        (node) =>
          typeof node.type !== 'string' &&
          typeof node.props?.title === 'string' &&
          node.props?.focused === true,
      )
      .map((node) => node.props.title as string),
  );
}

async function press(screen: Screen, key: string) {
  const header = screen.tree.root.findAll(
    (node) =>
      node.props?.testID === 'sl:header' &&
      typeof node.props?.onKeyPress === 'function',
  )[0]!;
  await act(async () => {
    (header.props.onKeyPress as (event: unknown) => void)({
      key,
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: { key },
    });
  });
}

describe('SelectionList resting cursor', () => {
  it('opens an action menu with its first row active and moves it with the arrow keys', async () => {
    const screen = await render({ autoFocusInputOnWeb: true });
    expect(activeRows(screen)).toEqual(new Set(['Agent step']));
    await press(screen, 'ArrowDown');
    expect(activeRows(screen)).toEqual(new Set(['Action']));
    await press(screen, 'ArrowDown');
    await press(screen, 'ArrowUp');
    expect(activeRows(screen)).toEqual(new Set(['Action']));
  });

  it('keeps a list the keyboard is not in at rest, with no active row', async () => {
    const screen = await render({});
    expect(activeRows(screen)).toEqual(new Set());
  });

  it('keeps a picker with a current choice at rest: its check marks the choice, no second row lights', async () => {
    const screen = await render({
      autoFocusInputOnWeb: true,
      selectedOptionId: 'action',
    });
    expect(activeRows(screen)).toEqual(new Set());
  });
});
