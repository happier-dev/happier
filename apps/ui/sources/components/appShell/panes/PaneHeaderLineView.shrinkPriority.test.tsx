import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

afterEach(() => standardCleanup());

const { PaneHeaderLineView } = await import('./PaneHeader');

/** Whether the host text that draws `text` may give way when the line runs out of room. */
function givesWay(screen: Awaited<ReturnType<typeof renderScreen>>, text: string): boolean {
  const node = screen.root.findAll((candidate) => typeof candidate.type === 'string'
    && (candidate.children ?? []).some((child) => typeof child === 'string' && child.includes(text)))[0];
  if (!node) throw new Error(`No fact draws ${text}`);
  return flattenTestStyle(node.props?.style)?.flexShrink !== 0;
}

// DESIGN-ACCEPT-1221 N10: at w300 the Resources line read "L… · NLDW3-5… · 2 processes". A line that names the fact
// which absorbs truncation keeps every other fact, its first included, whole.
it('lets only the shrinking fact give way when the line names one', async () => {
  const screen = await renderScreen(<PaneHeaderLineView line={{
    segments: ['Live', { text: 'build-box-with-a-long-name', shrink: true }, '2 processes'],
  }} />);
  expect(givesWay(screen, 'Live')).toBe(false);
  expect(givesWay(screen, '2 processes')).toBe(false);
  expect(givesWay(screen, 'build-box-with-a-long-name')).toBe(true);
});

it('still lets the first fact give way when no fact is named to', async () => {
  const screen = await renderScreen(<PaneHeaderLineView line={{ segments: ['A long first fact', '2 processes'] }} />);
  expect(givesWay(screen, 'A long first fact')).toBe(true);
});
