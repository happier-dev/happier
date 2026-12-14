import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createCapturingLegendListMock } from '@/dev/testkit/mocks/legendList';

import type { SelectionListProps, SelectionListStep } from '../_types';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

// The virtualized list's imperative scroll is the platform boundary: it is what moves rows under the pointer.
const scrollToIndex =
  vi.fn<
    (args: { index: number; animated?: boolean; viewPosition?: number }) => void
  >();
const { module: capturedLegendList } = createCapturingLegendListMock({
  renderItems: true,
  refHandle: { scrollToIndex, scrollToOffset: vi.fn() },
});
vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  LegendList: capturedLegendList.LegendList,
}));

const { SelectionList } = await import('../SelectionList');

const ROOT_STEP: SelectionListStep = {
  id: 'root',
  inputPlaceholder: 'Search',
  sections: [
    {
      kind: 'static',
      id: 'sessions',
      virtualization: 'force',
      options: Array.from({ length: 60 }, (_, index) => ({
        id: `opt-${index}`,
        label: `Session ${index}`,
      })),
    },
  ],
};

function props(): SelectionListProps {
  return {
    rootStep: ROOT_STEP,
    onSelect: vi.fn(),
    onRequestClose: vi.fn(),
    keyboardHintsEnabled: false,
    disableTransitions: true,
    testID: 'sl',
  };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;

async function movePointerOver(screen: Screen, id: string): Promise<void> {
  const root = screen
    .findAllByTestId('sl')
    .find((node) => typeof node.props?.onMouseMove === 'function');
  const row = screen
    .findAllByTestId(`sl:root:option:${id}`)
    .find((node) => typeof node.props?.onHoverIn === 'function');
  expect(root).toBeDefined();
  expect(row).toBeDefined();
  await act(async () => {
    (root!.props.onMouseMove as () => void)();
  });
  await act(async () => {
    (row!.props.onHoverIn as () => void)();
  });
}

async function pressKey(screen: Screen, key: string): Promise<void> {
  const header = screen
    .findAllByTestId('sl:header')
    .find((node) => typeof node.props?.onKeyPress === 'function');
  await act(async () => {
    (header!.props.onKeyPress as (event: unknown) => void)({
      key,
      nativeEvent: { key },
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  });
}

function activeDescendant(screen: Screen): string | undefined {
  return screen
    .findAllByTestId('sl:header')
    .map((node) => node.props?.activeDescendantId)
    .find((value) => typeof value === 'string');
}

describe('SelectionList virtualized reveal follows the keyboard, never the pointer', () => {
  beforeEach(() => scrollToIndex.mockClear());

  it('highlights a hovered row without scrolling, then reveals the row an arrow key moves to', async () => {
    const screen = await renderScreen(<SelectionList {...props()} />);
    scrollToIndex.mockClear();

    await movePointerOver(screen, 'opt-30');
    expect(activeDescendant(screen)).toBe('sl:root:option:opt-30');
    // A hover that scrolled would slide the row away and snap every wheel scroll back to it.
    expect(scrollToIndex).not.toHaveBeenCalled();

    await pressKey(screen, 'ArrowDown');
    expect(activeDescendant(screen)).toBe('sl:root:option:opt-31');
    expect(scrollToIndex).toHaveBeenCalledWith(
      expect.objectContaining({ viewPosition: 0.5 }),
    );
  });
});

/** The Machine picker before anyone chose: Machines that cannot be used yet stand above the rows that can. */
function pickerStep(unavailable: number): SelectionListStep {
  return {
    id: 'root',
    inputPlaceholder: 'Search',
    sections: [
      {
        kind: 'static',
        id: 'machines',
        virtualization: 'force',
        options: Array.from({ length: 60 }, (_, index) => ({
          id: `opt-${index}`,
          label: `Machine ${index}`,
          disabled: index < unavailable,
        })),
      },
    ],
  };
}

describe('SelectionList never acts on a seeded row the person cannot see', () => {
  beforeEach(() => scrollToIndex.mockClear());

  it.each([
    { name: 'nothing is chosen and the first row is unusable', unavailable: 20, selectedOptionId: undefined, opensAt: undefined },
    { name: 'the chosen row is unusable', unavailable: 40, selectedOptionId: 'opt-30', opensAt: 30 },
    { name: 'the chosen row has not arrived', unavailable: 20, selectedOptionId: 'opt-late', opensAt: undefined },
  ])('picks nothing on Enter while $name, then starts at the first usable row', async ({ unavailable, selectedOptionId, opensAt }) => {
    const onSelect = vi.fn();
    const screen = await renderScreen(
      <SelectionList {...props()} rootStep={pickerStep(unavailable)} selectedOptionId={selectedOptionId} onSelect={onSelect} />,
    );
    // Nothing is announced as active, and the list stands on the choice, or at its top.
    expect(activeDescendant(screen)).toBeUndefined();
    expect(scrollToIndex.mock.calls.map(([call]) => call.index).filter((index) => index !== opensAt)).toEqual([]);

    await pressKey(screen, 'Enter');
    expect(onSelect).not.toHaveBeenCalled();

    await pressKey(screen, 'ArrowDown');
    expect(activeDescendant(screen)).toBe(`sl:root:option:opt-${unavailable}`);
    expect(scrollToIndex).toHaveBeenLastCalledWith(expect.objectContaining({ index: unavailable }));
    await pressKey(screen, 'Enter');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0]).toBe(`opt-${unavailable}`);
  });

  it('keeps a usable first row active, and Enter picks it', async () => {
    const onSelect = vi.fn();
    const screen = await renderScreen(<SelectionList {...props()} rootStep={pickerStep(0)} onSelect={onSelect} />);
    expect(activeDescendant(screen)).toBe('sl:root:option:opt-0');
    await pressKey(screen, 'Enter');
    expect(onSelect.mock.calls[0]?.[0]).toBe('opt-0');
  });

  it('opens on a chosen row that arrives late', async () => {
    const screen = await renderScreen(
      <SelectionList {...props()} rootStep={pickerStep(40)} selectedOptionId="opt-30" />,
    );
    await screen.update(
      <SelectionList {...props()} rootStep={pickerStep(20)} selectedOptionId="opt-30" />,
    );
    expect(activeDescendant(screen)).toBe('sl:root:option:opt-30');
    expect(scrollToIndex).toHaveBeenLastCalledWith(expect.objectContaining({ index: 30 }));
  });

  it('activates the first match as soon as the person types', async () => {
    const screen = await renderScreen(<SelectionList {...props()} rootStep={pickerStep(20)} />);
    const header = screen.findAllByTestId('sl:header').find((node) => typeof node.props?.onChangeText === 'function');
    await act(async () => { (header!.props.onChangeText as (value: string) => void)('Machine 45'); });
    expect(activeDescendant(screen)).toBe('sl:root:option:opt-45');
  });

  it('keeps a row focusable in a list without a search field, whose rows are its only way in', async () => {
    const { inputPlaceholder: _search, ...step } = pickerStep(20);
    const screen = await renderScreen(<SelectionList {...props()} rootStep={step} />);
    const stops = screen.findAll((node) => typeof node.type === 'string' && node.props.tabIndex === 0)
      .map((node) => node.props.testID ?? node.props.id);
    expect(stops).toEqual(['sl:root:option:opt-20']);
  });
});
