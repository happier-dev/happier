import { act, memo } from 'react';
import { Text, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import type { PluginUiScrollActivityTracker } from '../../presentationHost/scrollActivity.js';
import type { CollectionVirtualizerHandle, CollectionVirtualizerRequest } from './collectionVirtualizer.js';
import { createHappierListMultiSelectionStore } from './multiSelection.js';
import {
  ListMultiSelectionProvider,
  useListMultiSelectionRow,
} from '../../components/ListMultiSelection.js';
import { PageCollectionVirtualizer } from './pageCollectionVirtualizer.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plugin-ui collection engine cost contracts', () => {
  it('wakes only affected row subscribers on toggle and focus moves instead of all N mounted rows', () => {
    const rowCount = 200;
    const keys = Array.from({ length: rowCount }, (_, i) => `row-${i}`);
    const store = createHappierListMultiSelectionStore({ scopeKey: 'heavy', visibleOrderedKeys: keys });
    // Enter selection mode first so mode flag is already '1' on all rows.
    store.replaceWith('row-0');

    let getRowSnapshotCalls = 0;
    const originalGetRowSnapshot = store.getRowSnapshot;
    const trackedStore = {
      ...store,
      getRowSnapshot(key: string) {
        getRowSnapshotCalls += 1;
        return originalGetRowSnapshot(key);
      },
    };

    const rowRenderCounts = new Map<string, number>();
    const Row = memo(function Row(props: Readonly<{ rowKey: string }>) {
      rowRenderCounts.set(props.rowKey, (rowRenderCounts.get(props.rowKey) ?? 0) + 1);
      const selection = useListMultiSelectionRow(props.rowKey);
      return (
        <Text testID={props.rowKey}>
          {`${selection.isSelectionMode ? 1 : 0}:${selection.isSelected ? 1 : 0}:${selection.isFocused ? 1 : 0}`}
        </Text>
      );
    });

    const mount = mountThroughReactNativeWeb(
      <ListMultiSelectionProvider store={trackedStore}>
        <View>
          {keys.map((key) => (
            <Row key={key} rowKey={key} />
          ))}
        </View>
      </ListMultiSelectionProvider>,
    );

    try {
      // Clear initial mount counts.
      getRowSnapshotCalls = 0;
      rowRenderCounts.clear();

      // Toggle one row while already in selection mode: only row-0 (lost focus) and row-42 (gained selection + focus)
      // changed. Unaffected 198 rows must NOT even be notified/queried!
      act(() => {
        store.toggle('row-42');
      });

      expect(mount.container.querySelector('[data-testid="row-42"]')?.textContent).toBe('1:1:1');
      expect(mount.container.querySelector('[data-testid="row-0"]')?.textContent).toBe('1:1:0');
      expect(mount.container.querySelector('[data-testid="row-100"]')?.textContent).toBe('1:0:0');
      expect(rowRenderCounts.size).toBeLessThanOrEqual(2);
      // Key-scoped row subscriptions avoid polling all 200 rows' getRowSnapshot on every toggle.
      expect(getRowSnapshotCalls).toBeLessThanOrEqual(10);

      // Move focus to row-43: only row-42 and row-43 should be notified/re-rendered.
      getRowSnapshotCalls = 0;
      rowRenderCounts.clear();
      act(() => {
        store.setFocusedKey('row-43');
      });
      expect(mount.container.querySelector('[data-testid="row-43"]')?.textContent).toBe('1:0:1');
      expect(mount.container.querySelector('[data-testid="row-42"]')?.textContent).toBe('1:1:0');
      expect(rowRenderCounts.size).toBeLessThanOrEqual(2);
      expect(getRowSnapshotCalls).toBeLessThanOrEqual(10);

      // Exiting selection mode changes modeFlag for all rows, so all mounted rows still update accurately.
      act(() => {
        store.exit();
      });
      expect(mount.container.querySelector('[data-testid="row-0"]')?.textContent).toBe('0:0:0');
      expect(mount.container.querySelector('[data-testid="row-42"]')?.textContent).toBe('0:0:0');
      expect(mount.container.querySelector('[data-testid="row-43"]')?.textContent).toBe('0:0:0');
    } finally {
      mount.unmount();
    }
  });

  it('updates PageCollectionVirtualizer placement incrementally on row height measurement without O(N) Map probes', async () => {
    const rowCount = 1_000;
    const items = Array.from({ length: rowCount }, (_, i) => `item-${i}`);
    const listeners = new Set<() => void>();
    const viewport = { top: 0, bottom: 200 };
    let handle: CollectionVirtualizerHandle | null = null;
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {},
      onLayout() {},
      onContentSizeChange() {},
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getWindow: () => viewport,
      getVisibleWindow: () => viewport,
      getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }),
      invalidateLayout() {},
    };

    let layoutCallback: ((event: { nativeEvent: { layout: { height: number; width: number; x: number; y: number } } }) => void) | null = null;
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'flat',
      items,
      keyForItem: (item) => item,
      renderItem: (item) => <Text testID={item}>{item}</Text>,
      onHandle: (next) => {
        handle = next;
      },
      role: 'list',
    };

    const mount = mountThroughReactNativeWeb(
      <PageCollectionVirtualizer
        request={request}
        tracker={tracker}
        geometry={{ rowHeight: () => 40, headerHeight: 24, width: 400, defaultRowHeight: 40 }}
        tabStopKey="item-0"
      />,
    );

    try {
      await act(async () => {});
      // Grab the React Fiber onLayout prop of the first rendered cell wrapper View to simulate a real native measurement.
      const rowNode = mount.container.querySelector('[data-testid="item-0"]');
      expect(rowNode).not.toBeNull();
      const wrapperNode = rowNode!.parentElement;
      expect(wrapperNode).not.toBeNull();
      const reactPropsKey = Object.keys(wrapperNode!).find((k) => k.startsWith('__reactProps$'));
      expect(reactPropsKey).toBeDefined();
      const fiberProps = (wrapperNode as unknown as Record<string, { onLayout?: typeof layoutCallback }>)[reactPropsKey!];
      // RNW attaches onLayout via ResizeObserver or React fiber; locate the nearest ancestor fiber carrying onLayout.
      const reactFiberKey = Object.keys(wrapperNode!).find((k) => k.startsWith('__reactFiber$'));
      expect(reactFiberKey).toBeDefined();
      type FiberNode = { memoizedProps?: { onLayout?: typeof layoutCallback }; return?: FiberNode | null };
      let fiber: FiberNode | null | undefined = (wrapperNode as unknown as Record<string, FiberNode>)[reactFiberKey!];
      while (fiber && !layoutCallback) {
        if (typeof fiber.memoizedProps?.onLayout === 'function') {
          layoutCallback = fiber.memoizedProps.onLayout;
        }
        fiber = fiber.return;
      }
      if (!layoutCallback && typeof fiberProps?.onLayout === 'function') {
        layoutCallback = fiberProps.onLayout;
      }
      expect(layoutCallback).not.toBeNull();

      const mapGetSpy = vi.spyOn(Map.prototype, 'get');
      act(() => {
        layoutCallback!({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 80 } } });
      });

      // Incremental block placement updates the measured cell by index without scanning all 1,000 keys in measuredHeights!
      expect(mapGetSpy.mock.calls.length).toBeLessThan(100);
      // Verify geometry accurately shifted: page down from item-0 (height 80) by viewport 200 -> offset 200 ->
      // item-0: 0..80, item-1: 80..120, item-2: 120..160, item-3: 160..200, item-4: 200..240 -> item-4!
      const origin = { key: 'item-0', index: 999 };
      expect(handle!.resolvePageTarget?.(origin, 1)).toEqual({ index: 4 });
    } finally {
      mount.unmount();
    }
  });
});
