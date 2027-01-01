import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  useWindowDimensions: () => ({ width: 1200, height: 844, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/track/tracking', () => ({ tracking: null }));
// Stands for any page opened beside the list (a Task's page comes from a plugin bundle): it reads the width it is given.
const seen = vi.hoisted(() => [] as unknown[]);
vi.mock('@/components/inbox/detail/InboxItemDetail', async () => {
  const { useAppShellTail } = await import('./appShellTail');
  return { InboxItemDetail: () => { seen.push(useAppShellTail()); return null; } };
});

afterEach(standardCleanup);

it('gives a page beside the list its pane, never the width of the window', async () => {
  const { AppShellTailContext } = await import('./appShellTail');
  const { InboxView } = await import('./InboxView');
  await import('@/components/inbox/detail/InboxItemDetail');
  const screen = await renderScreen(
    <AppShellTailContext.Provider value={{ placement: 'canvas', divider: 'line', railOnCanvas: true, rightHost: null, railHost: null, railMoreHost: null, containerWidthPx: 1104 }}>
      <InboxView focusedItem={{ kind: 'approval', serverId: 'home-1', id: 'approval-1' }} />
    </AppShellTailContext.Provider>);
  await act(async () => screen.findHostByTestId('inbox.layout')!.props.onLayout({ nativeEvent: { layout: { width: 1104, height: 800 } } }));
  await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
  expect(seen.every(tail => tail === null)).toBe(true);
});
