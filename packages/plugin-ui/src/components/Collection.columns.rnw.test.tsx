import { act, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { HappierLayoutChangeEvent } from '../presentation/portableTypes.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  PluginUiPresentationHostProviderInternal,
  type PluginUiPresentationHost,
} from '../presentationHost/context.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { useHappierCollection } from '../presentation/collection/useCollection.js';
import { HappierBodyEdgeContext } from '../presentation/layout/columnEdge.js';
import { Collection, type CollectionField } from './Collection.js';
import { PluginUiProvider } from './PluginUiProvider.js';

type Row = Readonly<{
  id: string;
  deploy: string;
  runsOn: string;
  requests: string;
  state: string;
}>;

const ROWS: readonly Row[] = [
  {
    id: 'billing-api',
    deploy: 'v1.43 · 18:40',
    runsOn: 'hetzner-fsn1',
    requests: '3.3/s',
    state: 'Check failing',
  },
  {
    id: 'status',
    deploy: '2.0.2 · Nov 9',
    runsOn: 'hetzner-fsn1',
    requests: '',
    state: '',
  },
];

const field = (
  key: keyof Row,
  title: string,
  extra: Partial<CollectionField<Row>> = {},
): CollectionField<Row> => ({
  key,
  title,
  render: (row) => row[key],
  minWidth: 96,
  priority: 1,
  listColumn: true,
  ...extra,
});

const FIELDS: readonly CollectionField<Row>[] = [
  field('deploy', 'Last deploy', { priority: 4 }),
  field('runsOn', 'Runs on', { priority: 3 }),
  field('requests', 'Requests', {
    defaultHidden: true,
    source: 'Telemetry',
    align: 'end',
  }),
  field('state', 'State', { priority: 5, align: 'end' }),
];

function mount(
  input: Readonly<{
    shownKeys?: readonly string[] | null;
    items?: readonly Row[];
    bound?: boolean;
    fields?: readonly CollectionField<Row>[];
    width?: number;
    titleMinWidth?: number;
    onColumnsFit?: (keys: readonly string[] | null, emptyKeys: readonly string[]) => void;
    /** The rows stand on a widget body's edge (a Home card). */
    bodyEdge?: boolean;
  }>,
) {
  const context = createSurfaceContext();
  const reads: string[] = [];
  const host: PluginUiPresentationHost = {
    renderMarkdown: () => null,
    renderCodeBlock: () => null,
    renderPopover: () => null,
    renderIcon: () => null,
    ...(input.shownKeys === undefined
      ? {}
      : {
          collectionColumns: {
            useShownFieldKeys: ({ collectionId }) => {
              reads.push(collectionId);
              return input.shownKeys == null ? null : { shownKeys: input.shownKeys, pinnedKeys: input.shownKeys, hiddenKeys: [] };
            },
          },
        }),
  };
  function Rows() {
    const model = useHappierCollection({
      items: input.items ?? ROWS,
      keyOf: (row) => row.id,
      openKey: null,
      onOpenChange() {},
    });
    return (
      <Collection
        model={model}
        accessibilityLabel="Apps"
        presentation="list"
        detail="none"
        scroll="page"
        testID="collection"
        {...(input.onColumnsFit === undefined ? {} : { onColumnsFit: input.onColumnsFit })}
        {...(input.bound === false
          ? {}
          : { columns: { collectionId: 'happier.services.apps' } })}
        anatomy={{
          title: (row) => row.id,
          glyph: () => null,
          byline: () => 'Production',
          testID: (row) => `row:${row.id}`,
          fields: input.fields ?? FIELDS,
          accessibilityLabel: (row) => row.id,
          columnTitles: { title: 'Environment' },
          ...(input.titleMinWidth === undefined ? {} : { titleMinWidth: input.titleMinWidth }),
        }}
      />
    );
  }
  const view = mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>
        <HappierBodyEdgeContext.Provider value={input.bodyEdge === true}>
          <Rows />
        </HappierBodyEdgeContext.Provider>
      </PluginUiPresentationHostProviderInternal>
    </PluginUiProvider>,
  );
  const query = (testID: string) =>
    view.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
  const stage = query('collection:stage') as unknown as {
    __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void;
  };
  act(() =>
    stage.__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width: input.width ?? 1200, height: 800 } },
    }),
  );
  const columns = () =>
    FIELDS.map((entry) => entry.key).filter(
      (key) => query(`row:billing-api:column:${key}`) !== null,
    );
  const drawnOrder = () =>
    [
      ...view.container.querySelectorAll<HTMLElement>(
        '[data-testid^="row:billing-api:column:"]',
      ),
    ].map((node) =>
      node.dataset.testid!.slice('row:billing-api:column:'.length),
    );
  return { view, query, reads, columns, drawnOrder };
}

const rowKey = (row: Row) => row.id;

it('stands a card’s list fields as end columns where the card is wide, and leaves them to the byline where it is narrow', () => {
  const wide = mount({ bound: false, bodyEdge: true, width: 1000 });
  try {
    expect(wide.columns()).toEqual(['deploy', 'runsOn', 'state']);
  } finally {
    wide.view.unmount();
  }
  const narrow = mount({ bound: false, bodyEdge: true, width: 320 });
  try {
    expect(narrow.columns()).toEqual([]);
  } finally {
    narrow.view.unmount();
  }
});

it('continues a bounded table only when the end of its scrolling rows is visible', () => {
  const observers = new Map<Element, IntersectionObserverCallback>();
  class Observer {
    private element: Element | undefined;
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(element: Element) { this.element = element; observers.set(element, this.callback); }
    disconnect() { if (this.element) observers.delete(this.element); }
  }
  vi.stubGlobal('IntersectionObserver', Observer);
  const context = createSurfaceContext();
  const load = vi.fn();
  function Rows() {
    const model = useHappierCollection({ items: ROWS, keyOf: rowKey, openKey: null, onOpenChange() {}, window: {
      kind: 'partial', continuations: [{ key: 'next', label: 'Load more', load, whenVisible: true }],
    } });
    return <Collection model={model} accessibilityLabel="Apps" presentation="table" detail="none"
      testID="bounded-table" minListWidth={300} minDetailWidth={300} preferredListRatio={0.5}
      anatomy={{ title: rowKey, accessibilityLabel: rowKey, glyph: () => null, columnTitles: { title: 'App' } }} />;
  }
  const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
    <Rows />
  </PluginUiProvider>);
  try {
    const stage = view.container.querySelector('[data-testid="bounded-table:stage"]') as unknown as {
      __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void;
    };
    act(() => stage.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 320 } } }));
    expect(load).not.toHaveBeenCalled();
    const target = view.container.querySelector('[data-testid="bounded-table:continuation:next:reach:viewport"]');
    expect(target).not.toBeNull();
    expect(observers.has(target!)).toBe(true);
    const deliver = observers.get(target!)!;
    act(() => deliver([{ target: target!, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it('renders a visibility-bound field only in fitted intersecting cells', () => {
  const observers = new Map<Element, IntersectionObserverCallback>();
  class Observer {
    private element: Element | undefined;
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(element: Element) { this.element = element; observers.set(element, this.callback); }
    disconnect() { if (this.element) observers.delete(this.element); }
  }
  vi.stubGlobal('IntersectionObserver', Observer);
  const context = createSurfaceContext();
  function Rows() {
    const model = useHappierCollection({ items: ROWS, keyOf: rowKey, openKey: null, onOpenChange() {} });
    return <Collection model={model} accessibilityLabel="Apps" presentation="table" detail="none"
      testID="visibility-table" minListWidth={300} minDetailWidth={300} preferredListRatio={0.5}
      anatomy={{ title: rowKey, accessibilityLabel: rowKey, glyph: () => null, testID: rowKey, columnTitles: { title: 'App' },
        fields: [field('requests', 'Requests', { listColumn: false, visibleOnly: true })] }} />;
  }
  const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
    <Rows />
  </PluginUiProvider>);
  const stage = view.container.querySelector('[data-testid="visibility-table:stage"]') as unknown as {
    __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void;
  };
  const layout = (width: number) => act(() => stage.__reactLayoutHandler({
    nativeEvent: { layout: { x: 0, y: 0, width, height: 320 } },
  }));
  try {
    layout(1200);
    expect(view.container.textContent).not.toContain('3.3/s');
    const [target, deliver] = [...observers][0]!;
    act(() => deliver([{ target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(view.container.textContent).toContain('3.3/s');
    layout(290);
    expect(view.container.textContent).not.toContain('3.3/s');
    expect(observers.size).toBe(0);
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it('decides table columns from loaded rows once and holds the focused column across an update', () => {
  const context = createSurfaceContext();
  const first = { ...ROWS[0]!, requests: '' };
  const offscreen = { ...ROWS[1]!, id: 'offscreen', state: 'Ready', requests: '' };
  const loaded = [first, ...Array.from({ length: 500 }, (_, i) => ({ ...first, id: `row-${i}`, state: '' })), offscreen];
  const emptied = loaded.map(row => row.state === '' ? row : { ...row, state: '' });
  const restored = [...emptied.slice(0, -1), offscreen];
  let offscreenReads = 0;
  let setItems!: (items: readonly Row[]) => void;
  let setFocused!: (focused: boolean) => void;
  const anatomy = {
    title: rowKey, testID: rowKey, glyph: () => null, accessibilityLabel: rowKey,
    fields: [
      field('deploy', 'Last deploy'),
      field('requests', 'Requests'),
      field('state', 'State', { render: row => {
        if (row.id === offscreen.id) offscreenReads++;
        return row.id === first.id ? '' : row.state;
      } }),
      field('runsOn', 'Runs on'),
    ],
    columnTitles: { title: 'Environment' },
  };
  const host: PluginUiPresentationHost = {
    renderMarkdown: () => null, renderCodeBlock: () => null, renderPopover: () => null, renderIcon: () => null,
    collectionColumns: { useShownFieldKeys: () => ({ shownKeys: ['deploy', 'requests', 'state', 'runsOn'], pinnedKeys: ['requests'], hiddenKeys: [] }) },
  };
  function Rows({ bound }: { bound: boolean }) {
    const [items, update] = useState<readonly Row[]>(loaded);
    const [focused, focus] = useState(false);
    setItems = update;
    setFocused = focus;
    const model = useHappierCollection({ items, keyOf: rowKey, openKey: null, onOpenChange() {} });
    return <Collection model={model} accessibilityLabel="Apps" presentation="table" detail="none"
      testID="columns-table" listTestID="columns-list" minListWidth={300} minDetailWidth={300}
      preferredListRatio={0.5} anatomy={anatomy}
      {...(bound ? { columns: { collectionId: 'apps' } } : {})}
      tableCells={{ selected: focused ? { rowKey: first.id, columnKey: 'state' } : null, onSelect() {} }} />;
  }
  for (const bound of [false, true]) {
    offscreenReads = 0;
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={host}><Rows bound={bound} /></PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
    const stage = view.container.querySelector('[data-testid="columns-table:stage"]') as unknown as {
      __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void;
    };
    const layout = (width: number) => act(() => stage.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 320 } } }));
    try {
      layout(1200);
      expect(view.container.textContent).toContain('State');
      expect(view.container.textContent?.includes('Requests')).toBe(bound);
      if (bound) continue;
      expect(view.container.querySelector('[data-testid="offscreen"]')).toBeNull();
      expect(offscreenReads).toBe(1);
      {
        const viewport = view.container.querySelector<HTMLElement>('[data-testid="columns-list"]')!;
        act(() => { viewport.scrollTop = 1200; viewport.dispatchEvent(new Event('scroll')); });
      }
      layout(1300);
      expect(offscreenReads).toBe(1);
      act(() => setFocused(true));
      act(() => setItems(emptied));
      expect(view.container.textContent).toContain('State');
      expect(offscreenReads).toBe(1);
      act(() => setFocused(false));
      expect(view.container.textContent).not.toContain('State');
      expect(offscreenReads).toBe(2);
      act(() => setItems(restored));
      expect(view.container.textContent).toMatch(/Last deploy.*State.*Runs on/);
      expect(offscreenReads).toBe(3);
    } finally {
      view.unmount();
    }
  }
});

describe('Collection Columns choice', () => {
  it('keeps the phone identity and shipped byline when every optional column is hidden', () => {
    const { view, drawnOrder, query } = mount({ shownKeys: [], width: 390 });
    try {
      expect(drawnOrder()).toEqual([]);
      expect(query('row:billing-api')?.textContent).toContain('billing-api');
      expect(query('row:billing-api')?.textContent).toContain('Production');
    } finally {
      view.unmount();
    }
  });

  it('draws the declared default when the person has made no choice: an optional column stays out', () => {
    const { view, drawnOrder, query, reads } = mount({ shownKeys: null });
    try {
      expect(drawnOrder()).toEqual(['deploy', 'runsOn', 'state']);
      expect(query('collection:sheet-header')?.textContent).not.toContain(
        'Requests',
      );
      expect(reads).toContain('happier.services.apps');
    } finally {
      view.unmount();
    }
  });

  it('draws the chosen columns in the chosen order, including an optional one, and drops a hidden built-in', () => {
    const { view, drawnOrder, query } = mount({
      shownKeys: ['requests', 'deploy', 'state', 'gone.plugin:p95'],
    });
    try {
      expect(drawnOrder()).toEqual(['requests', 'deploy', 'state']);
      const bar = query('collection:sheet-header')?.textContent ?? '';
      expect(bar.indexOf('Requests')).toBeLessThan(bar.indexOf('Last deploy'));
      expect(bar).not.toContain('Runs on');
      // The unknown saved key (a retired plugin's column) draws nothing.
      expect(bar).toContain('Environment');
    } finally {
      view.unmount();
    }
  });

  it('a Collection that does not opt in never reads a choice', () => {
    const { view, drawnOrder, reads } = mount({
      shownKeys: ['requests'],
      bound: false,
    });
    try {
      expect(reads).toEqual([]);
      expect(drawnOrder()).toEqual(['deploy', 'runsOn', 'state']);
    } finally {
      view.unmount();
    }
  });

  it('reads the column choice per Collection entry, independent of the number of rendered rows', () => {
    const small = mount({ shownKeys: ['state'], items: [ROWS[0]!] });
    const readsForOne = small.reads.length;
    small.view.unmount();
    const rows = Array.from({ length: 24 }, (_, index) => ({ ...ROWS[0]!, id: `service-${index}` }));
    const large = mount({ shownKeys: ['state'], items: rows });
    try {
      expect(readsForOne).toBeGreaterThan(0);
      expect(large.reads.length).toBe(readsForOne);
      expect(large.view.container.querySelectorAll('[data-testid$=":column:state"]')).toHaveLength(rows.length);
    } finally {
      large.view.unmount();
    }
  });

  it('grows a column toward its owner-declared maximum from the spare room, and keeps a figure at its minimum', () => {
    const fields = [
      field('runsOn', 'Runs on', { maxWidth: 220 }),
      field('state', 'State', { align: 'end' }),
    ];
    const { view, query } = mount({ shownKeys: null, fields });
    try {
      const width = (key: string) =>
        Number.parseFloat(
          getComputedStyle(query(`row:billing-api:column:${key}`)!).width,
        );
      expect(width('runsOn')).toBeGreaterThan(96);
      expect(width('runsOn')).toBeLessThanOrEqual(220);
      expect(width('state')).toBe(96);
    } finally {
      view.unmount();
    }
  });

  it('yields chosen columns to width lowest priority first, keeps the title at its declared floor, and reports what fits', () => {
    const fits: (readonly string[])[] = [];
    // Title floor 200 + three 96 px figures (each a leading gap on) need more than a 520 px row: Runs on (priority 3) gives way.
    const { view, drawnOrder } = mount({ shownKeys: null, width: 560, titleMinWidth: 200, onColumnsFit: (keys) => fits.push(keys) });
    try {
      expect(drawnOrder()).toEqual(['deploy', 'state']);
      expect(fits.at(-1)).toEqual(['deploy', 'state']);
      // One report per fit, not per render.
      expect(fits).toHaveLength(1);
    } finally { view.unmount(); }
  });

  it('reports a chosen column with no value in any row as admitted and empty, so only width marks a column too narrow', () => {
    const fits: (readonly (readonly string[] | null)[])[] = [];
    // Room for every chosen column; no row has a host for Runs on, so it stands aside by its content, not the width.
    const items = ROWS.map((row) => ({ ...row, runsOn: '' }));
    const { view, drawnOrder } = mount({ shownKeys: null, items, width: 1200, onColumnsFit: (keys, empty) => fits.push([keys, empty]) });
    try {
      expect(drawnOrder()).toEqual(['deploy', 'state']);
      expect(fits.at(-1)).toEqual([['deploy', 'runsOn', 'state'], ['runsOn']]);
    } finally { view.unmount(); }
  });

  it('reports no column set at all where the rows draw no columns, so no Columns menu is offered there', () => {
    const fits: (readonly string[] | null)[] = [];
    const { view, drawnOrder } = mount({ shownKeys: null, width: 390, onColumnsFit: (keys) => fits.push(keys) });
    try {
      expect(drawnOrder()).toEqual([]);
      expect(fits).toEqual([null]);
    } finally { view.unmount(); }
  });
});
