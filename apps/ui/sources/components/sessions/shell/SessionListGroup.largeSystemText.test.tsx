import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';

const window = vi.hoisted(() => ({ fontScale: 1 }));

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    useWindowDimensions: () => ({
      width: 390,
      height: 844,
      scale: 3,
      fontScale: window.fontScale,
    }),
    Dimensions: {
      get: () => ({
        width: 390,
        height: 844,
        scale: 3,
        fontScale: window.fontScale,
      }),
    },
  });
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

afterEach(() => {
  window.fontScale = 1;
  standardCleanup();
});

/** The largest accessibility size on iOS (AX5), as React Native reports it. */
const IOS_LARGEST_ACCESSIBILITY_SCALE = 3.571;

/** The height a group's "Show …" row is laid out at, on an iPhone at a system text size. */
async function moreRowHeight(fontScale: number): Promise<number> {
  window.fontScale = fontScale;
  const { Platform } = await import('react-native');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  const { SessionListGroupMoreRow } = await import('./SessionListGroup');
  const screen = await renderScreen(
    <SessionListGroupMoreRow
      testID="group.more"
      title="Show 4 more"
      density="minimal"
      onPress={() => {}}
    />,
  );
  // The row's frame is the one box whose height is pinned to its floor.
  const heights = screen
    .findAll((node) => typeof node.type === 'string')
    .map((node) => flattenTestStyle(node.props.style))
    .filter(
      (style) =>
        typeof style.height === 'number' && style.height === style.minHeight,
    )
    .map((style) => style.height as number);
  await screen.unmount();
  expect(heights).toHaveLength(1);
  return heights[0]!;
}

describe(
  'a session-list group row at the largest system text size',
  { timeout: 240_000 },
  () => {
    it('grows with the system text size instead of clipping its title', async () => {
      const resting = await moreRowHeight(1);
      expect(
        await moreRowHeight(IOS_LARGEST_ACCESSIBILITY_SCALE),
      ).toBeGreaterThanOrEqual(
        Math.ceil(resting * IOS_LARGEST_ACCESSIBILITY_SCALE),
      );
    });
  },
);
