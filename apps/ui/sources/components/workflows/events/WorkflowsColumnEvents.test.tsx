import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const stableFeed = vi.hoisted(() => ({
  status: 'live' as const,
  listeningSince: 1_700_000_000_000,
  retained: null,
  error: null,
  historyError: null,
  loadingMore: false,
  loadMoreError: null,
  hasMore: false,
  keys: [] as readonly string[],
  projection: {} as never,
  getKeys: () => [] as readonly string[],
  getRow: () => undefined,
  subscribeRow: () => () => {},
  retry: async () => {},
  readPage: async () => null,
  loadMore: async () => {},
}));

const stableScope = vi.hoisted(() => ({
  serverId: 'srv-1',
  accountId: 'acct-1',
}));

vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeNativeMock({ platformOS: 'web' });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
  usePathname: () => '/workflows',
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/components/ui/lists/ItemList', () => ({
  ItemList: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
  useLayoutPresentationActive: () => true,
}));
vi.mock('./WorkflowEventsList', () => ({
  useWorkflowEventsFeed: () => ({ feed: stableFeed, scope: stableScope }),
  WorkflowEventsListening: () => null,
  WorkflowEventsFilters: () => null,
  WorkflowEventsRows: () => null,
}));

import { WorkflowsColumnEventsPanel } from './WorkflowsColumnEvents';
import { WorkflowEventsFilterProvider } from './workflowEventsFilter';

afterEach(() => standardCleanup());

describe('WorkflowsColumnEventsPanel', () => {
  it('does not re-trigger useLayoutEffect onChrome on re-renders when feed, scope, and filter are unchanged', async () => {
    const onChrome = vi.fn();

    const screen = await renderScreen(
      <WorkflowsColumnEventsPanel active surface="plane" onChrome={onChrome} />,
      { wrapper: WorkflowEventsFilterProvider },
    );
    expect(onChrome).toHaveBeenCalledTimes(1);

    // Re-render with a changed surface prop (same active, same onChrome, unchanged feed/scope/filter).
    await screen.update(
      <WorkflowsColumnEventsPanel active surface="page" onChrome={onChrome} />,
    );
    expect(onChrome).toHaveBeenCalledTimes(1);

    await screen.unmount();
  });
});
