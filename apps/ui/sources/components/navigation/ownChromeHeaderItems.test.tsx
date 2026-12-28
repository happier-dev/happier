import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { HorizontalSafeAreaProvider } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { SideChatLauncherReserveContext } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { renderScreen } from '@/dev/testkit';

import { ownChromeHeaderRight } from './ownChromeHeaderItems';

const barProps = { canGoBack: true } as Parameters<ReturnType<typeof ownChromeHeaderRight>['unstable_headerRightItems']>[0];

/** The free room at the trailing side of the control the iPhone's bar draws. */
async function trailingRoom(reservePx: number, sideInset = 0): Promise<number> {
  const [item] = ownChromeHeaderRight(() => <View testID="page-menu" />).unstable_headerRightItems(barProps);
  const screen = await renderScreen(<HorizontalSafeAreaProvider value={{ left: sideInset, right: sideInset, padded: false }}>
    <SideChatLauncherReserveContext.Provider value={reservePx}>{item!.element}</SideChatLauncherReserveContext.Provider>
  </HorizontalSafeAreaProvider>);
  let room = 0;
  for (let node = screen.findHostByTestId('page-menu')?.parent ?? null; node; node = node.parent) {
    if (typeof node.type === 'string') room += Number(StyleSheet.flatten(node.props.style)?.marginRight ?? 0);
  }
  return room;
}

describe('ownChromeHeaderRight', () => {
  // On an iPhone the navigator draws the bar itself, so a tap on a page's "…" opened the Side Chat over it.
  it('ends the iPhone bar\'s trailing controls before the Side Chat button', async () => {
    expect(await trailingRoom(30)).toBe(30);
    expect(await trailingRoom(0)).toBe(0);
  });

  // Sideways the bar reaches past the side inset, and the Side Chat button stays inside it.
  it('adds the side inset of an iPhone held sideways, only while the Side Chat button is there', async () => {
    expect(await trailingRoom(30, 62)).toBe(92);
    expect(await trailingRoom(0, 62)).toBe(0);
  });

  it('takes no place in the bar when there is no control', () => {
    expect(ownChromeHeaderRight(() => null).unstable_headerRightItems(barProps)).toEqual([]);
  });
});
