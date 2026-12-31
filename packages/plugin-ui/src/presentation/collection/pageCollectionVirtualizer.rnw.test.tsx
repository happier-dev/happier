import { act, useLayoutEffect } from 'react';
import { Text } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import type { PluginUiScrollActivityTracker } from '../../presentationHost/scrollActivity.js';
import type { CollectionVirtualizerHandle, CollectionVirtualizerRequest } from './collectionVirtualizer.js';
import { PageCollectionVirtualizer } from './pageCollectionVirtualizer.js';

describe('page collection initial geometry', () => {
  it('publishes the intersecting row set once without including retained or prebuilt rows', async () => {
    const listeners = new Set<() => void>();
    let visible = { top: 0, bottom: 80 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe: () => () => {},
      getWindow: () => ({ top: 0, bottom: 240 }),
      subscribeVisibleWindow(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getVisibleWindow: () => visible,
      getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }),
      invalidateLayout() {},
    };
    const scroll = (top: number, bottom: number) => act(async () => {
      visible = { top, bottom };
      for (const listener of listeners) listener();
    });
    const report = vi.fn<(keys: readonly string[]) => void>();
    function RecordVisibleRows({ keys }: Readonly<{ keys: readonly string[] }>) {
      useLayoutEffect(() => { report(keys); }, [keys]);
      useLayoutEffect(() => () => { report([]); }, []);
      return null;
    }
    const row = vi.fn((item: string) => <Text testID={item}>{item}</Text>);
    const widget = (active: boolean) => <PageCollectionVirtualizer tracker={tracker}
      geometry={{ rowHeight: () => 40, headerHeight: 0, width: 390, defaultRowHeight: 40 }}
      active={active} tabStopKey="row-12"
      visibleRows={{ keyForItem: item => item, render: keys => <RecordVisibleRows keys={keys} /> }}
      request={{ kind: 'flat', items: Array.from({ length: 16 }, (_, index) => `row-${index}`),
        keyForItem: item => item, renderItem: row, role: 'list', onHandle() {} }} />;
    const mount = mountThroughReactNativeWeb(widget(true));
    try {
      await act(async () => {});
      expect(mount.container.querySelector('[data-testid="row-12"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="row-2"]')).not.toBeNull();
      expect(report.mock.lastCall?.[0]).toEqual(['row-0', 'row-1']);
      report.mockClear();
      row.mockClear();
      await scroll(40, 120);
      expect(report.mock.calls).toEqual([[['row-1', 'row-2']]]);
      await scroll(41, 119);
      expect(report).toHaveBeenCalledTimes(1);
      expect(row).not.toHaveBeenCalled();
      await mount.render(widget(false));
      expect(report.mock.lastCall?.[0]).toEqual([]);
      expect(listeners.size).toBe(0);
    } finally { mount.unmount(); }
  });

  it('remeasures an invalidated block without rendering its rows when their placement holds', async () => {
    let revision = 0;
    let top = 0;
    let measured = 0;
    let rendered = 0;
    const listeners = new Set<() => void>();
    const viewport = { top: 0, bottom: 100 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport,
      getLayoutRevision: () => revision,
      measureSpan: async () => { measured++; return { top }; },
      invalidateLayout() { revision++; for (const listener of listeners) listener(); },
    };
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'flat', items: ['row'], keyForItem: item => item,
      renderItem: item => { rendered++; return <Text testID={item}>{item}</Text>; },
      onHandle() {}, role: 'list', testID: 'measured-window',
    };
    const mount = mountThroughReactNativeWeb(<PageCollectionVirtualizer request={request} tracker={tracker}
      geometry={{ rowHeight: () => 40, headerHeight: 20, width: 390, defaultRowHeight: 40 }} tabStopKey={null} />);
    const layout = () => {
      const root = mount.container.querySelector('[data-testid="measured-window"]')!;
      Reflect.get(root, '__reactLayoutHandler')({ nativeEvent: { layout: { x: 0, y: top, width: 390, height: 40 } } });
    };
    try {
      await act(async () => { layout(); queueMicrotask(tracker.invalidateLayout); });
      expect.soft(measured, 'attach, first layout and content invalidation in one commit').toBe(1);
      expect(mount.container.querySelector('[data-testid="row"]')).not.toBeNull();
      const beforeRender = rendered;
      const beforeMeasure = measured;
      await act(async () => { tracker.invalidateLayout(); });
      expect(measured - beforeMeasure).toBe(1);
      expect(rendered - beforeRender).toBe(0);

      top = 160;
      const beforeShift = measured;
      await act(async () => { layout(); tracker.invalidateLayout(); });
      expect.soft(measured - beforeShift, 'one measure after position-only shift').toBe(1);
      expect(mount.container.querySelector('[data-testid="row"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('keeps keyed grid items through column reflow and omits pinned items from the prebuild range', async () => {
    const listeners = new Set<() => void>();
    let viewport = { top: 0, bottom: 80 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport, getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }), invalidateLayout() {},
    };
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'flat', items: Array.from({ length: 400 }, (_, index) => `row-${index}`), keyForItem: item => item,
      renderItem: item => <Text testID={item}>{item}</Text>, onHandle() {}, role: 'group',
    };
    const report = vi.fn<(items: readonly string[]) => void>();
    const pinned = new Set(['row-1']);
    const widget = (columns: number) => <PageCollectionVirtualizer request={request} tracker={tracker}
      geometry={{ rowHeight: () => 40, headerHeight: 0, width: 390, defaultRowHeight: 40,
        directory: { columns, columnGapPx: 10, flatItems: true } }}
      retainedKeys={pinned} tabStopKey={null} onWindowItemsChange={report} />;
    const mount = mountThroughReactNativeWeb(widget(1));
    try {
      await act(async () => {});
      const retained = mount.container.querySelector('[data-testid="row-1"]');
      expect(retained).not.toBeNull();
      await mount.render(widget(2));
      expect(mount.container.querySelector('[data-testid="row-1"]')).toBe(retained);
      viewport = { top: 7200, bottom: 7280 };
      await act(async () => { for (const listener of listeners) listener(); });
      expect(mount.container.querySelector('[data-testid="row-1"]')).toBe(retained);
      const near = report.mock.lastCall?.[0] ?? [];
      expect(near).toContain('row-360');
      expect(near).not.toContain('row-1');
      expect(near.length).toBeLessThan(12);
    } finally { mount.unmount(); }
  });

  it('keeps a taller row its measured room when its columns learn their width afterwards', async () => {
    // Home Machines at 390: a two-line machine row kept one line of room, so the next line was drawn over it.
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, subscribe: () => () => {},
      getWindow: () => ({ top: 0, bottom: 400 }), getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }), invalidateLayout() {},
    };
    const mount = mountThroughReactNativeWeb(<PageCollectionVirtualizer tracker={tracker} tabStopKey={null}
      geometry={{ width: null, defaultRowHeight: 30, headerHeight: 0, rowHeight: () => 30,
        orderedColumns: { gap: 10, minColumnWidth: 100, stackedGap: 10 } }}
      request={{ kind: 'flat', items: ['studio'], keyForItem: item => item, role: 'group', testID: 'rows', onHandle() {},
        renderItem: item => <Text testID={item}>{item}</Text> }} />);
    type Measured = HTMLElement & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
    const lay = (element: Element, height: number) => act(async () => (element as Measured)
      .__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 324, height } } }));
    try {
      await act(async () => {});
      const room = () => (mount.container.querySelector('[data-testid="rows"] > [aria-hidden]') as HTMLElement).style.height;
      expect(room()).toBe('30px');
      await lay(mount.container.querySelector('[data-testid="studio"]')!.parentElement!, 54);
      await lay(mount.container.querySelector('[data-testid="rows"]')!, 54);
      expect(room()).toBe('54px');
    } finally { mount.unmount(); }
  });

  it('holds the reading inset after disclosure and a column breakpoint', async () => {
    const listeners = new Set<() => void>();
    let viewport = { top: 53, bottom: 173 };
    const position = (top: number) => {
      viewport = { top, bottom: top + 120 };
      for (const listener of listeners) listener();
    };
    const scrollToOffset = vi.fn(position);
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport, getVisibleWindow: () => viewport, getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }), invalidateLayout() {}, scrollToOffset,
    };
    const keys = Array.from({ length: 10 }, (_, index) => `row-${index}`);
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'flat', items: keys, keyForItem: item => item, role: 'group', onHandle() {},
      renderItem: item => <Text testID={item}>{item}</Text>,
    };
    const widget = (width: number, disclosureHeight: number) => <PageCollectionVirtualizer request={request}
      tracker={tracker} tabStopKey={null} geometry={{ width, defaultRowHeight: 40, headerHeight: 0,
        rowHeight: key => key === 'row-0' ? disclosureHeight : 40,
        orderedColumns: { gap: 10, minColumnWidth: 100, stackedGap: 10 } }} />;
    const mount = mountThroughReactNativeWeb(widget(390, 40));
    try {
      await act(async () => {});
      await mount.render(widget(390, 64));
      expect.soft(viewport.top, 'leading row 1 keeps its 13px inset').toBe(77);
      // Start on trailing row 6 below the shorter leading column, so the new stacked position
      // must use the offset of that same key.
      await mount.render(widget(190, 64));
      await act(async () => position(287));
      await mount.render(widget(390, 64));
      expect.soft(viewport.top, 'trailing row 6 keeps its 13px inset at the breakpoint').toBe(53);
    } finally { mount.unmount(); }
  });

  it.each([
    ['the list begins in view', 200, true, 240 + 20 * 40],
    ['the list begins below the view', 900, true, 240],
    ['nobody asked for older rows', 200, false, 240],
  ] as const)('leaves the first row where it is when older rows come before it: %s', async (_case, listInset, keeps, expected) => {
    const listeners = new Set<() => void>();
    let viewport = { top: 240, bottom: 840 };
    const scrollToOffset = vi.fn((top: number) => { viewport = { top, bottom: top + 600 }; for (const listener of listeners) listener(); });
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport, getVisibleWindow: () => viewport, getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 240 + listInset }), invalidateLayout() {}, scrollToOffset,
    };
    const widget = (first: number) => <PageCollectionVirtualizer tracker={tracker} tabStopKey={null}
      geometry={{ width: 390, defaultRowHeight: 40, headerHeight: 0, rowHeight: () => 40 }}
      request={{ kind: 'flat', items: Array.from({ length: 50 - first }, (_, index) => `row-${first + index}`), keyForItem: item => item,
        role: 'group', onHandle() {}, renderItem: item => <Text testID={item}>{item}</Text>, preserveVisibleContentPositionOnPrepend: keeps }} />;
    const mount = mountThroughReactNativeWeb(widget(20));
    try {
      await act(async () => {});
      await mount.render(widget(0));
      expect(viewport.top).toBe(expected);
    } finally { mount.unmount(); }
  });

  it('keeps the first row in place while the older rows above it are measured, until the reader scrolls', async () => {
    const listeners = new Set<() => void>();
    let viewport = { top: 240, bottom: 840 };
    const position = (top: number) => { viewport = { top, bottom: top + 600 }; for (const listener of listeners) listener(); };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport, getVisibleWindow: () => viewport, getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 440 }), invalidateLayout() {}, scrollToOffset: position,
    };
    const widget = (first: number) => <PageCollectionVirtualizer tracker={tracker} tabStopKey={null}
      geometry={{ width: 390, defaultRowHeight: 40, headerHeight: 0, rowHeight: () => 40 }}
      request={{ kind: 'flat', items: Array.from({ length: 50 - first }, (_, index) => `row-${first + index}`), keyForItem: item => item,
        role: 'group', onHandle() {}, renderItem: item => <Text testID={item}>{item}</Text>, preserveVisibleContentPositionOnPrepend: true }} />;
    type Measured = HTMLElement & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
    const mount = mountThroughReactNativeWeb(widget(20));
    const lay = (row: number, height: number) => act(async () => (mount.container.querySelector(`[data-testid="row-${row}"]`)!.parentElement as Measured)
      .__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } }));
    try {
      await act(async () => {});
      await mount.render(widget(0));
      expect(viewport.top).toBe(1040);
      await lay(17, 90);
      await lay(18, 90);
      expect(viewport.top, 'two taller rows above the one being read').toBe(1140);
      await act(async () => position(1100));
      await lay(19, 90);
      expect(viewport.top, 'a reader who scrolled keeps the row at the reading edge').toBe(1100);
    } finally { mount.unmount(); }
  });

  it('holds the sectioned List draw as retained keys change inside its viewport', async () => {
    let viewport = { top: 0, bottom: 160 };
    const listeners = new Set<() => void>();
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport, getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }), invalidateLayout() {},
    };
    const renderItem = vi.fn((item: string) => <Text testID={item}>{item}</Text>);
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'sections', role: 'list', onHandle() {},
      sections: [{ key: 'first', title: 'First', data: ['a', 'b'] },
        { key: 'second', title: 'Second', data: Array.from({ length: 60 }, (_, index) => `row-${index}`) }],
      keyForItem: item => item, renderItem, renderSectionHeader: index => <Text>{index}</Text>,
      renderSectionRows: (_index, rows) => <>{rows}</>,
    };
    const geometry = { width: 390, headerHeight: 20, defaultRowHeight: 40, rowHeight: () => 40 };
    const widget = (...keys: string[]) => <PageCollectionVirtualizer request={request} geometry={geometry}
      tracker={tracker} retainedKeys={new Set(keys)} tabStopKey={null} />;
    const mount = mountThroughReactNativeWeb(widget('a'));
    try {
      await act(async () => {});
      const held = mount.container.querySelector('[data-testid="b"]');
      expect(held).not.toBeNull();
      renderItem.mockClear();
      await mount.render(widget('b'));
      expect.soft(renderItem, 'factories for an unchanged physical draw').not.toHaveBeenCalled();
      viewport = { top: 1000, bottom: 1160 };
      await act(async () => { for (const listener of listeners) listener(); });
      expect(mount.container.querySelector('[data-testid="b"]')).toBe(held);
      expect(mount.container.querySelector('[data-testid="a"]')).toBeNull();
      await mount.render(widget());
      expect(mount.container.querySelector('[data-testid="b"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('reverses across an offscreen column tail and keeps a focused row through a split change', async () => {
    const listeners = new Set<() => void>();
    let viewport = { top: 0, bottom: 320 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport, getVisibleWindow: () => viewport, getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }), invalidateLayout() {},
      scrollToOffset(top) {
        viewport = { top, bottom: top + 320 };
        for (const listener of listeners) listener();
      },
    };
    const items = Array.from({ length: 40 }, (_, index) => `row-${index}`);
    const geometry = {
      rowHeight: () => 40, headerHeight: 0, width: 390, defaultRowHeight: 40,
      orderedColumns: { gap: 10, minColumnWidth: 100, stackedGap: 10 },
    };
    const report = vi.fn<(items: readonly string[]) => void>();
    const widget = (rows: readonly string[]) => <PageCollectionVirtualizer tracker={tracker}
      geometry={geometry} tabStopKey={null} onWindowItemsChange={report} request={{
        kind: 'flat', items: rows, keyForItem: item => item, role: 'group', onHandle() {},
        renderItem: item => <><button data-testid={item}>Open</button><button data-testid={`${item}-action`}>Processes</button></>,
      }} />;
    const mount = mountThroughReactNativeWeb(widget(items));
    const find = (key: string) => mount.container.querySelector<HTMLButtonElement>(`[data-testid="${key}"]`);
    const tab = (shiftKey: boolean) => act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
    });
    try {
      await act(async () => {});
      expect(find('row-19')).toBeNull();
      const styles = vi.spyOn(window, 'getComputedStyle');
      try {
        await act(async () => { find('row-0-action')!.focus(); });
        styles.mockClear();
        await tab(false);
        expect.soft(styles.mock.calls.filter(([node]) =>
          node === find('row-0') || node === find('row-0-action')).length, 'mounted forward Tab style reads').toBe(0);
        await act(async () => { find('row-1')!.focus(); });
        styles.mockClear();
        await tab(true);
        expect.soft(styles.mock.calls.filter(([node]) =>
          node === find('row-1') || node === find('row-1-action')).length, 'mounted reverse Tab style reads').toBe(0);
      } finally { styles.mockRestore(); }

      const trailing = find('row-20');
      expect(trailing).not.toBeNull();
      await act(async () => { trailing!.focus(); });
      await tab(true);
      expect(document.activeElement).toBe(find('row-19-action'));
      expect(find('row-20')).toBeNull();
      await tab(false);
      expect(document.activeElement).toBe(find('row-20'));
      const focused = document.activeElement;
      await mount.render(widget(items.slice(1)));
      expect(find('row-20')).toBe(focused);
      expect(document.activeElement).toBe(focused);
      const near = report.mock.lastCall?.[0] ?? [];
      expect(near.length).toBeLessThan(items.length / 2);
      expect(mount.container.querySelectorAll('button').length).toBeLessThanOrEqual((near.length + 2) * 2);
    } finally { mount.unmount(); }
  });

  it('pages through unequal row heights and section headings using the visible viewport height', async () => {
    const viewport = { top: 0, bottom: 110 };
    const scrollToOffset = vi.fn();
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, subscribe: () => () => {},
      getWindow: () => viewport, getVisibleWindow: () => viewport, scrollToOffset,
      measureSpan: async () => ({ top: 0 }), invalidateLayout() {}, getLayoutRevision: () => 0,
    };
    let handle: CollectionVirtualizerHandle | null = null;
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'sections', sections: [{ key: 'first', data: ['a', 'b'] }, { key: 'second', data: ['c', 'd', 'e'] }],
      keyForItem: item => item, renderItem: item => <Text>{item}</Text>, renderSectionHeader: () => null,
      onHandle: next => { handle = next; }, role: 'list',
    };
    const mount = mountThroughReactNativeWeb(<PageCollectionVirtualizer request={request} tracker={tracker}
      geometry={{ rowHeight: key => key === 'b' ? 90 : 30, headerHeight: 20, width: 390, defaultRowHeight: 30 }} tabStopKey="a" />);
    try {
      await act(async () => {});
      const location = { key: 'a', sectionIndex: 1, index: 2 };
      expect(handle!.resolvePageTarget?.(location, 1)).toEqual({ sectionIndex: 1, index: 0 });
      const reveal = { key: 'c', sectionIndex: 0, index: 0 };
      handle!.reveal(reveal);
      expect(scrollToOffset).toHaveBeenLastCalledWith(160);
      expect(handle!.resolvePageTarget?.({ sectionIndex: 0, index: 0 }, 1)).toEqual({ sectionIndex: 1, index: 0 });
      expect(handle!.resolvePageTarget?.({ sectionIndex: 1, index: 1 }, -1)).toEqual({ sectionIndex: 0, index: 1 });
      expect(handle!.resolvePageTarget?.({ sectionIndex: 1, index: 2 }, 1)).toEqual({ sectionIndex: 1, index: 2 });
    } finally { mount.unmount(); }
  });
  it('paints its first window at the page top before the page position is known, and keeps it once placed', async () => {
    // Physical page measurement is the asynchronous platform boundary.
    let resolveSpan!: (span: Readonly<{ top: number }>) => void;
    const measured = new Promise<Readonly<{ top: number }>>(resolve => { resolveSpan = resolve; });
    const viewport = { top: 0, bottom: 844 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe: () => () => {}, getWindow: () => viewport,
      measureSpan: () => measured, invalidateLayout() {}, getLayoutRevision: () => 0,
    };
    const request: CollectionVirtualizerRequest<string> = {
      kind: 'sections', sections: [{ key: 'monitoring', title: 'Monitoring', data: ['uptime'] }],
      keyForItem: item => item,
      renderItem: () => <Text testID="row">Uptime Kuma</Text>,
      renderSectionHeader: () => <Text testID="heading">Monitoring</Text>,
      onHandle() {}, role: 'list',
    };
    const mount = mountThroughReactNativeWeb(<PageCollectionVirtualizer request={request} tracker={tracker}
      geometry={{ rowHeight: () => 72, headerHeight: 40, width: 390, defaultRowHeight: 72 }} tabStopKey="uptime" />);
    try {
      // One rule with the page grid: until the page places the list, it stands at the page's top.
      expect([...mount.container.querySelectorAll('[data-testid]')].map(node => node.textContent))
        .toEqual(['Monitoring', 'Uptime Kuma']);
      await act(async () => { resolveSpan({ top: 100 }); await measured; });
      expect([...mount.container.querySelectorAll('[data-testid]')].map(node => node.textContent))
        .toEqual(['Monitoring', 'Uptime Kuma']);
    } finally {
      mount.unmount();
    }
  });

  it.each(['flat', 'sections'] as const)('draws a new scroll window of a long %s list by examining only the cells near it (r10 P2)', async (kind) => {
    // 1,000 rows on a sheet; the window moves from the top to row ~200. The draw selects its range from the ordered
    // offsets and its pins from a key index: no scan of every cell (counted through the language built-ins and the
    // retained-key Set the host passes), and only the near rows plus the pinned tab stop mount.
    const keys = Array.from({ length: 1000 }, (_, index) => `row-${index}`);
    const listeners = new Set<() => void>();
    let viewport = { top: 0, bottom: 400 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => viewport, getLayoutRevision: () => 0, measureSpan: async () => ({ top: 0 }), invalidateLayout() {},
    };
    let probes = 0;
    const retainedKeys = new (class extends Set<string> { override has(key: string) { probes += 1; return super.has(key); } })(['row-990']);
    const renderItem = (item: string) => <Text testID={item}>{item}</Text>;
    const request: CollectionVirtualizerRequest<string> = kind === 'flat'
      ? { kind: 'flat', items: keys, keyForItem: item => item, renderItem, renderRows: rows => <>{rows}</>, onHandle() {}, role: 'list' }
      : { kind: 'sections', sections: [{ key: 'first', title: 'First', data: keys.slice(0, 500) }, { key: 'second', title: 'Second', data: keys.slice(500) }],
          keyForItem: item => item, renderItem, renderSectionHeader: index => <Text testID={`heading-${index}`}>{index}</Text>,
          renderSectionRows: (_index, rows) => <>{rows}</>, onHandle() {}, role: 'list' };
    const mount = mountThroughReactNativeWeb(<PageCollectionVirtualizer request={request} tracker={tracker} retainedKeys={retainedKeys}
      geometry={{ rowHeight: () => 40, headerHeight: 20, width: 390, defaultRowHeight: 40 }} tabStopKey="row-3" />);
    const scanned = { elements: 0 };
    const counted = ['some', 'filter', 'slice', 'find', 'findIndex', 'map', 'forEach'] as const;
    try {
      await act(async () => {});
      const spies = counted.map(name => {
        const real = Array.prototype[name] as (...args: unknown[]) => unknown;
        return vi.spyOn(Array.prototype, name).mockImplementation(function (this: unknown[], ...args: unknown[]) {
          if (this.length >= 100) scanned.elements += this.length;
          return real.apply(this, args);
        } as never);
      });
      probes = 0;
      try {
        viewport = { top: 8000, bottom: 8400 };
        await act(async () => { for (const listener of listeners) listener(); });
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const mounted = [...mount.container.querySelectorAll('[data-testid^="row-"]')].map(node => node.getAttribute('data-testid'));
      expect(mounted).toContain('row-200');
      expect(mounted).not.toContain('row-0');
      expect(mounted).toContain('row-3');
      expect(mounted).toContain('row-990');
      expect(mounted.length).toBeLessThan(30);
      expect(scanned.elements, 'large arrays scanned during one window change').toBe(0);
      expect(probes, 'retained-key probes during one window change').toBeLessThanOrEqual(retainedKeys.size);
    } finally { mount.unmount(); }
  });
});
