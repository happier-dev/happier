import * as React from 'react';
import { StyleSheet, type PressableStateCallbackType, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from './uiListsTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installUiListsCommonModuleMocks();

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

const { Item } = await import('./Item');

type Screen = Awaited<ReturnType<typeof renderScreen>>;
type ObservedItemStyle = Pick<ViewStyle, 'opacity' | 'backgroundColor'> & Pick<TextStyle, 'color'>;
const flat = (style: StyleProp<ObservedItemStyle> | ((state: PressableStateCallbackType) => StyleProp<ObservedItemStyle>)) =>
  StyleSheet.flatten<ObservedItemStyle>(
    (typeof style === 'function' ? style({ pressed: false }) : style),
  ) ?? {};
const rowOpacity = (screen: Screen, testID: string) =>
  flat(screen.findHostByTestId(testID)?.props.style).opacity ?? 1;
const textColor = (screen: Screen, value: string) =>
  flat(
    screen.findAll(
      (node) => typeof node.type === 'string' && node.props.children === value,
    )[0]?.props.style,
  ).color;
/** The opacity a node shows: the product of its own and every ancestor's opacity up to the row. */
function shownOpacity(screen: Screen, testID: string): number {
  let node: ReturnType<Screen['findAll']>[number] | null =
    screen.findAll(
      (candidate) =>
        candidate.props?.testID === testID && typeof candidate.type === 'string',
    )[0] ?? null;
  let opacity = 1;
  while (node) {
    // Host views only: a composite wrapper hands the same style to its host.
    const own = typeof node.type === 'string' ? flat(node.props.style).opacity : undefined;
    if (typeof own === 'number') opacity *= own;
    node = node.parent;
  }
  return opacity;
}

describe('Item disabled with a reason', () => {
  it('keeps the reason readable: its words step down one ink level instead of fading, while its mark still fades', async () => {
    const screen = await renderScreen(
      <>
        <Item
          testID="explained"
          title="Orders"
          subtitle="Data is on Neon."
          disabled
          showChevron={false}
          onPress={() => {}}
          icon={React.createElement('View', { testID: 'explained-mark' })}
        />
        <Item
          testID="dimmed"
          title="Archive"
          subtitle="Turned off"
          dimmed
          showChevron={false}
          onPress={() => {}}
        />
      </>,
    );
    expect(rowOpacity(screen, 'explained')).toBe(1);
    expect(textColor(screen, 'Data is on Neon.')).toBe(
      textColor(screen, 'Turned off'),
    );
    expect(textColor(screen, 'Orders')).toBe(textColor(screen, 'Archive'));
    expect(shownOpacity(screen, 'explained-mark')).toBe(0.5);
  });

  it('announces a disabled row with a reason and keeps it inert', async () => {
    const onPress = vi.fn();
    const screen = await renderScreen(
      <>
        <Item testID="disabled" title="Orders" subtitle="Data is on Neon." disabled onPress={onPress} />
        <Item testID="enabled" title="Archive" subtitle="Data is local." onPress={onPress} />
      </>,
    );

    const disabled = screen.findHostByTestId('disabled')!;
    const enabled = screen.findHostByTestId('enabled')!;
    expect(disabled.props.accessibilityState.disabled).toBe(true);

    // The native/web Pressable suppresses pointer and touch presses using this flag.
    expect(disabled.props.disabled).toBe(true);
    const space = { key: ' ', preventDefault: vi.fn() };
    disabled.props.onKeyDown(space);
    expect(onPress).not.toHaveBeenCalled();
    enabled.props.onKeyDown(space);
    expect(onPress).toHaveBeenCalledOnce();

    const idleFill = flat(disabled.props.style).backgroundColor;
    expect(disabled.props.onHoverIn).toBeUndefined();
    expect(flat(disabled.props.style({ pressed: true })).backgroundColor).toBe(idleFill);
  });

  it('draws a disabled row without a reason exactly as before: the whole row at half strength', async () => {
    const screen = await renderScreen(
      <Item
        testID="bare"
        title="Orders"
        disabled
        showChevron={false}
        onPress={() => {}}
        icon={React.createElement('View', { testID: 'bare-mark' })}
      />,
    );
    expect(rowOpacity(screen, 'bare')).toBe(0.5);
    expect(shownOpacity(screen, 'bare-mark')).toBe(0.5);
  });
});
