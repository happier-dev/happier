import * as React from 'react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import type { CollectionVirtualizer, CollectionVirtualizerRequest } from '../presentation/index.js';
import { useHappierCollection } from '../presentation/collection/useCollection.js';
import { Collection } from './Collection.js';
import { List } from './List.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { PluginUiScrollActivityProvider, type PluginUiScrollActivityTracker } from '../presentationHost/scrollActivity.js';
import { HAPPIER_COLLECTION_LIST_METRICS } from '../presentation/collection/CollectionList.js';

// A supplied platform boundary with a one-row window. Revealing a row mounts it
// on the next React commit, so List must retain its own pending physical focus.
function Window<Item>({ request }: Readonly<{ request: CollectionVirtualizerRequest<Item> }>) {
  const [location, setLocation] = React.useState({ index: 0, sectionIndex: 0 });
  React.useLayoutEffect(() => {
    request.onHandle({
      reveal: (next) => setLocation({ index: next.index, sectionIndex: next.sectionIndex ?? 0 }),
      scrollToOffset: () => setLocation({ index: 0, sectionIndex: 0 }),
      scrollToEnd: () => setLocation({
        index: request.kind === 'flat' ? request.items.length - 1 : 0,
        sectionIndex: 0,
      }),
    });
    return () => request.onHandle(null);
  }, [request.onHandle, request.kind === 'flat' ? request.items.length : request.sections.length]);
  const section = request.kind === 'sections' ? request.sections[location.sectionIndex] : null;
  const items = request.kind === 'flat' ? request.items : section?.data ?? [];
  const item = items[location.index];
  return (
    <div data-testid="injected-virtualizer" role={request.role} aria-label={request.accessibilityLabel}>
      {section === null ? null : request.kind === 'sections' ? request.renderSectionHeader(location.sectionIndex) : null}
      {item === undefined ? null : request.renderItem(item, location.index, section === null ? null : location.sectionIndex)}
      {request.endContent}
    </div>
  );
}

const virtualizer: CollectionVirtualizer = {
  render: (request) => <Window request={request} />,
};

function mount(children: React.ReactNode, hostVirtualizer: CollectionVirtualizer | null = virtualizer) {
  const context = createSurfaceContext();
  const presentationHost = hostVirtualizer === null ? undefined : { collectionVirtualizer: hostVirtualizer };
  return mountThroughReactNativeWeb(
    <PluginUiProviderInternal hostApi={createHostApiStub(context)} context={context} presentationHost={presentationHost}>
      {children}
    </PluginUiProviderInternal>,
  );
}

const items = [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }, { id: 'c', title: 'Gamma' }];

describe('host-injected Collection virtualizer', () => {
  it.each([0, 16])('windows custom rows and their %s px gaps in the physical page, keeping actions reachable', async (rowGapPx) => {
    const rows = Array.from({ length: 200 }, (_, index) => ({ id: String(index) }));
    const rowHeight = HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight;
    let window = { top: 0, bottom: rowHeight * 4 };
    const listeners = new Set<() => void>();
    const offsets: number[] = [];
    const tracker: PluginUiScrollActivityTracker = { onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => window, measureSpan: async () => ({ top: 0 }), invalidateLayout() {}, getLayoutRevision: () => 0,
      scrollToOffset(offset) { offsets.push(offset); window = { top: offset, bottom: offset + rowHeight * 4 }; listeners.forEach(listener => listener()); } };
    const activated: string[] = [];
    let revealLast!: () => void;
    function Example() {
      const [request, setRequest] = React.useState<Readonly<{ key: string }> | undefined>();
      revealLast = () => setRequest({ key: '199' });
      return <List items={rows} keyForItem={item => item.id} pageLayout={{ estimatedRowHeight: rowHeight, rowGapPx }}
        revealRequest={request}
        renderItem={item => <button data-testid="custom-row" onClick={() => activated.push(item.id)}>{item.id}</button>} />;
    }
    const view = mount(<PluginUiScrollActivityProvider tracker={tracker}>
      <Example />
    </PluginUiScrollActivityProvider>);
    try {
      await act(async () => {});
      expect(view.container.querySelector('[data-testid="injected-virtualizer"]')).toBeNull();
      expect(view.container.querySelectorAll('[data-testid="custom-row"]')).toHaveLength(Math.floor(window.bottom / (rowHeight + rowGapPx)) + 1);
      await act(async () => { revealLast(); });
      expect(offsets.at(-1)).toBe((rowHeight + rowGapPx) * 199);
      const visible = [...view.container.querySelectorAll<HTMLButtonElement>('[data-testid="custom-row"]')];
      // List retains its current roving stop while the distant physical window is revealed.
      expect(visible.map(node => node.textContent)).toEqual(['0', '198', '199']);
      act(() => visible.at(-1)!.click());
      expect(activated).toEqual(['199']);
    } finally { view.unmount(); }
  });
  it('moves roving focus in a sectioned page List without rebuilding its page cells (ui-refinements r11 P2)', async () => {
    // Channels' conversation index: a sectioned List windowed in the physical page. A focus move changes the tab stop
    // only, so the page virtualizer keeps its cells and key index: it calls no key callback for the rows again.
    const conversations = Array.from({ length: 200 }, (_, index) => ({ id: `c${index}`, title: `Conversation ${index}` }));
    const sections = [{ key: 'pinned', title: 'Pinned', data: conversations.slice(0, 100) },
      { key: 'recent', title: 'Recent', data: conversations.slice(100) }];
    let virtualizerKeyReads = 0;
    const keyForItem = (item: { id: string }) => {
      // The virtualizer's cell pass (`appendRows`), not a row rendering inside the window.
      if (new Error().stack?.includes('appendRows') === true) virtualizerKeyReads += 1;
      return item.id;
    };
    const pageWindow = { top: 0, bottom: 600 };
    const tracker: PluginUiScrollActivityTracker = { onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe: () => () => {}, getWindow: () => pageWindow, measureSpan: async () => ({ top: 0 }),
      invalidateLayout() {}, getLayoutRevision: () => 0 };
    const view = mount(<PluginUiScrollActivityProvider tracker={tracker}>
      <List sections={sections} keyForItem={keyForItem} accessibilityLabel="Conversations"
        pageLayout={{ estimatedRowHeight: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight }}
        selection={{ onSelectedKeyChange: () => {} }}
        renderItem={(item) => <List.Item itemKey={item.id} title={item.title} />} />
    </PluginUiScrollActivityProvider>);
    try {
      await act(async () => {});
      const first = view.container.querySelector<HTMLElement>('[role="option"]')!;
      await act(async () => { first.focus(); });
      virtualizerKeyReads = 0;
      await act(async () => {
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement?.textContent).toContain('Conversation 1');
      expect(virtualizerKeyReads, 'row keys the page virtualizer reads again on one focus move').toBe(0);
    } finally { view.unmount(); }
  });
  it('re-places the cells below a measured row height without rebuilding row identities or the key index (ui-refinements r13 P2 #2)', async () => {
    // RNW lays Views out through one shared ResizeObserver; this stand-in delivers one cell's measured height.
    const observer = { deliver: null as null | ((entries: Array<{ target: Element }>) => void) };
    const saved = (window as { ResizeObserver?: unknown }).ResizeObserver;
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(callback: (entries: Array<{ target: Element }>) => void) { observer.deliver = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const conversations = Array.from({ length: 200 }, (_, index) => ({ id: `c${index}`, title: `Conversation ${index}` }));
    const sections = [{ key: 'pinned', title: 'Pinned', data: conversations.slice(0, 100) },
      { key: 'recent', title: 'Recent', data: conversations.slice(100) }];
    let virtualizerKeyReads = 0;
    const keyForItem = (item: { id: string }) => {
      if (new Error().stack?.includes('appendRows') === true) virtualizerKeyReads += 1;
      return item.id;
    };
    const rowHeight = HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight;
    const run = async (measuredExtra: number | null) => {
      const offsets: number[] = [];
      const pageWindow = { top: 0, bottom: 600 };
      const tracker: PluginUiScrollActivityTracker = { onScroll() {}, onLayout() {}, onContentSizeChange() {},
        subscribe: () => () => {}, getWindow: () => pageWindow, measureSpan: async () => ({ top: 0 }),
        invalidateLayout() {}, getLayoutRevision: () => 0, scrollToOffset(offset) { offsets.push(offset); } };
      const view = mount(<PluginUiScrollActivityProvider tracker={tracker}>
        <List sections={sections} keyForItem={keyForItem} accessibilityLabel="Conversations"
          pageLayout={{ estimatedRowHeight: rowHeight }} selection={{ onSelectedKeyChange: () => {} }}
          renderItem={(item) => <List.Item itemKey={item.id} title={item.title} />} />
      </PluginUiScrollActivityProvider>);
      try {
        await act(async () => {});
        const first = view.container.querySelector<HTMLElement>('[role="option"]')!;
        if (measuredExtra !== null) {
          // The page cell holding the first row: the View whose layout handler records cell measurements.
          let cell: HTMLElement | null = first;
          while (cell !== null && !String((cell as unknown as { __reactLayoutHandler?: unknown }).__reactLayoutHandler).includes('setMeasurements')) {
            cell = cell.parentElement;
          }
          expect(cell).not.toBeNull();
          Object.defineProperty(cell!, 'offsetHeight', { configurable: true, value: rowHeight + measuredExtra });
          Object.defineProperty(cell!, 'offsetWidth', { configurable: true, value: 400 });
          virtualizerKeyReads = 0;
          await act(async () => {
            observer.deliver?.([{ target: cell! }]);
            await new Promise(resolve => setTimeout(resolve, 0));
          });
          expect(virtualizerKeyReads, 'row keys the page virtualizer reads again for one measured height').toBe(0);
        }
        await act(async () => {
          first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        });
        return offsets.at(-1);
      } finally { view.unmount(); }
    };
    try {
      const declared = await run(null);
      // The last row sits lower by exactly the first row's measured growth.
      expect(await run(30)).toBe(declared! + 30);
    } finally {
      (window as { ResizeObserver?: unknown }).ResizeObserver = saved;
    }
  });
  it('chooses an unmounted radio row through the existing reveal and focus lifecycle', () => {
    const changes: string[] = [];
    function Example() {
      const [value, setValue] = React.useState<string | null>('a');
      return <List items={items} keyForItem={(item) => item.id} accessibilityLabel="Size"
        selection={{ single: { value, onValueChange: (key) => { changes.push(key); setValue(key); },
          isItemSelectable: (item) => item.id !== 'b' } }}
        renderItem={(item) => <List.Item title={item.title} />} />;
    }
    const view = mount(<Example />);
    try {
      const first = view.container.querySelector<HTMLElement>('[role="radio"]')!;
      expect(first?.getAttribute('aria-checked')).toBe('true');
      act(() => {
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      });
      const chosen = view.container.querySelector<HTMLElement>('[role="radio"]')!;
      expect(changes).toEqual(['c']);
      expect(chosen.textContent).toContain('Gamma');
      expect(chosen.getAttribute('aria-checked')).toBe('true');
      expect(chosen.getAttribute('tabindex')).toBe('0');
      expect(document.activeElement).toBe(chosen);
    } finally { view.unmount(); }
  });
  it('uses the injected flat window while List retains reveal, focus and selection', () => {
    const selected: string[] = [];
    const view = mount(
      <List
        items={items}
        keyForItem={(item) => item.id}
        accessibilityLabel="Entries"
        selection={{ onSelectedKeyChange: (key) => selected.push(key) }}
        renderItem={(item) => <List.Item itemKey={item.id} title={item.title} />}
      />,
    );
    try {
      expect(view.container.querySelector('[data-testid="injected-virtualizer"]')).not.toBeNull();
      expect(view.container.textContent).toContain('Alpha');
      expect(view.container.textContent).not.toContain('Beta');
      const first = view.container.querySelector<HTMLElement>('[role="option"]')!;
      act(() => {
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      });
      const next = view.container.querySelector<HTMLElement>('[role="option"]')!;
      expect(next.textContent).toContain('Beta');
      expect(document.activeElement).toBe(next);
      expect(selected).toEqual([]);
      act(() => next.click());
      expect(selected).toEqual(['b']);
    } finally { view.unmount(); }
  });

  it('uses the public Collection adapter for grouped rows and cross-group focus without a host binding', () => {
    function Example() {
      const model = useHappierCollection({
        items,
        keyOf: (item) => item.id,
        groups: {
          axis: [{ key: 'first', title: 'First' }, { key: 'rest', title: 'Rest' }],
          groupOf: (item) => item.id === 'a' ? 'first' : 'rest',
        },
      });
      return <Collection model={model} anatomy={{
        glyph: () => null,
        title: (item) => item.title,
        accessibilityLabel: (item) => item.title,
        columnTitles: { title: 'Entry' },
      }} virtualizer={virtualizer} accessibilityLabel="Entries" presentation="list" detail="none"
        minListWidth={300} minDetailWidth={300} preferredListRatio={0.5} />;
    }
    const view = mount(<Example />, null);
    try {
      expect(view.container.querySelector('[data-testid="injected-virtualizer"]')).not.toBeNull();
      expect(view.container.textContent).toContain('First');
      expect(view.container.textContent).not.toContain('Beta');
      const first = view.container.querySelector<HTMLElement>('[tabindex="0"]')!;
      act(() => {
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      });
      expect(view.container.textContent).toContain('Rest');
      expect(view.container.textContent).toContain('Beta');
      expect(document.activeElement?.textContent).toContain('Beta');
    } finally { view.unmount(); }
  });
});
