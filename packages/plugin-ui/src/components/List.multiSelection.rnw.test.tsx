import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A FULLY MOUNTED flat virtualizer.
 *
 * The sibling focus/virtualization suites already prove this owner against a
 * windowing virtualizer. This suite measures the multi-selection capability's
 * RULES, so every row is mounted and no reveal timing is in play: a failure here
 * is a selection defect and never a scroll-timing one.
 */
vi.mock('react-native', async () => {
  const native = await vi.importActual<typeof import('react-native')>('react-native');
  return {
    ...native,
    FlatList: function MountedFlatList(props: Readonly<{
      data: readonly unknown[];
      keyExtractor(item: unknown, index: number): string;
      renderItem(input: Readonly<{ item: unknown; index: number }>): React.ReactNode;
      ListHeaderComponent?: React.ReactNode;
      ListEmptyComponent?: React.ReactNode;
      ListFooterComponent?: React.ReactNode;
      role?: 'list' | 'listbox';
      ref?: React.Ref<unknown>;
    }>) {
      React.useImperativeHandle(props.ref, () => ({
        scrollToIndex() { /* every row is already mounted */ },
        scrollToOffset() { /* every row is already mounted */ },
        scrollToEnd() { /* every row is already mounted */ },
      }), []);
      return (
        <div role={props.role} data-testid="collection">
          {props.ListHeaderComponent}
          {props.data.map((item, index) => (
            <React.Fragment key={props.keyExtractor(item, index)}>
              {props.renderItem({ item, index })}
            </React.Fragment>
          ))}
          {props.ListFooterComponent}
        </div>
      );
    },
  };
});

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { List } from './List.js';
import { useListMultiSelectionController, type ListBulkAction, type ListMultiSelectionStore } from './ListMultiSelection.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { ListCollectionControlContext, type ListCollectionControl } from './listCollectionControl.js';
import { PluginUiPresentationHostProviderInternal, type PluginUiPresentationHost } from '../presentationHost/context.js';
import { HappierPageBarFrameProvider, useHappierPageBarFrame } from '../presentation/layout/pageBarFrame.js';

// The native overlay host is the boundary; Menu content and selection logic stay real.
const presentationHost: PluginUiPresentationHost = {
  renderMarkdown: () => null,
  renderCodeBlock: () => null,
  renderIcon: () => null,
  renderPopover: (input) => input.open
    ? input.content({ requestClose: input.onRequestClose, maxHeight: 240 })
    : null,
};

type Entry = Readonly<{ id: string; label: string; selectable: boolean }>;

const entries: readonly Entry[] = [
  { id: 'a', label: 'Alpha', selectable: true },
  { id: 'b', label: 'Bravo', selectable: true },
  { id: 'c', label: 'Charlie', selectable: false },
  { id: 'd', label: 'Delta', selectable: true },
  { id: 'e', label: 'Echo', selectable: true },
];

type Mounted = Readonly<{
  container: HTMLElement;
  /** Re-renders inside the SAME environment, which is what a real re-render is. */
  rerender: (node: React.ReactNode) => Promise<void>;
  unmount: () => void;
}>;

function mount(node: React.ReactNode, host: PluginUiPresentationHost = presentationHost): Mounted {
  const context = createSurfaceContext();
  const hostApi = createHostApiStub(context);
  const wrap = (child: React.ReactNode) => (
    <PluginUiProvider hostApi={hostApi} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>{child}</PluginUiPresentationHostProviderInternal>
    </PluginUiProvider>
  );
  const mounted = mountThroughReactNativeWeb(wrap(node));
  return {
    container: mounted.container,
    rerender: (next) => mounted.render(wrap(next)),
    unmount: mounted.unmount,
  };
}

type HarnessProps = Readonly<{
  scopeKey?: string;
  items?: readonly Entry[];
  onSelectedKeyChange?: (key: string) => void;
  onStore?: (store: ListMultiSelectionStore) => void;
  withActionBar?: boolean;
  bulkActions?: readonly ListBulkAction[];
  status?: string | null;
  dismissLabel?: string;
  onDismiss?: () => void;
  onAction?: (actionId: string, keys: readonly string[]) => void;
  query?: string;
  retainedSelectionKeys?: readonly string[];
  onItemPress?: (key: string) => void;
  onSecondaryAction?: (id: string) => void;
}>;

function Harness(props: HarnessProps): React.ReactElement {
  const store = useListMultiSelectionController({
    scopeKey: props.scopeKey ?? 'scope-a',
    rows: 'collection',
  });
  props.onStore?.(store);
  return (
    <List
      accessibilityLabel="Entries"
      items={props.items ?? entries}
      keyForItem={(item: Entry) => item.id}
      renderItem={(item: Entry) => (
        <List.Item title={item.label} onPress={() => props.onItemPress?.(item.id)}
          secondaryActions={props.onSecondaryAction ? [{ id: 'pin', label: 'Pin' }] : undefined}
          onSecondaryAction={props.onSecondaryAction} />
      )}
      search={props.query === undefined ? undefined : {
        label: 'Search',
        value: props.query,
        onValueChange: () => undefined,
        filter: (item: Entry, query: string) => item.label.includes(query),
      }}
      selection={{
        onSelectedKeyChange: props.onSelectedKeyChange ?? (() => undefined),
        multiple: {
          store,
          isItemSelectable: (item: Entry) => item.selectable,
          ...(props.retainedSelectionKeys === undefined
            ? {}
            : { retainedSelectionKeys: props.retainedSelectionKeys }),
        },
      }}
      footer={props.withActionBar ? (
        <List.SelectionActionBar
          actions={props.bulkActions ?? [{ id: 'attach', label: 'Attach all', glyph: 'add' }]}
          status={props.status}
          onAction={props.onAction ?? (() => undefined)}
          dismissLabel={props.dismissLabel}
          onDismiss={props.onDismiss}
          testID="bulk-bar"
        />
      ) : undefined}
    />
  );
}

const optionsIn = (container: HTMLElement) => (
  Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
);
const optionNamed = (container: HTMLElement, label: string) => (
  optionsIn(container).find((option) => option.textContent?.includes(label))
);
const selectedLabels = (container: HTMLElement) => (
  optionsIn(container)
    .filter((option) => option.getAttribute('aria-selected') === 'true')
    .map((option) => option.textContent ?? '')
);

async function pressRow(
  container: HTMLElement,
  label: string,
  modifiers: Readonly<{ shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }> = {},
): Promise<void> {
  const option = optionNamed(container, label);
  await act(async () => {
    option?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers }));
  });
}

async function chooseRow(container: HTMLElement, label: string): Promise<void> {
  const control = container.querySelector('[data-testid="happier-list-selection-mode"]');
  await pressRow(container, label, { shiftKey: control?.textContent !== 'Done' });
}

async function pressKey(
  container: HTMLElement,
  label: string,
  key: string,
  modifiers: Readonly<{ shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }> = {},
): Promise<void> {
  const option = optionNamed(container, label);
  await act(async () => {
    option?.focus();
    option?.dispatchEvent(new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    }));
  });
}

describe('List multi-selection capability', () => {
  it('extends to either eligible edge from a focused non-selectable row', async () => {
    const { container, unmount } = mount(<Harness />);
    try {
      await chooseRow(container, 'Bravo');
      await pressKey(container, 'Bravo', 'ArrowDown');
      expect(document.activeElement).toBe(optionNamed(container, 'Charlie'));
      await pressKey(container, 'Charlie', 'End', { shiftKey: true });
      expect(selectedLabels(container)).toEqual(['Bravo', 'Delta', 'Echo']);
      await pressKey(container, 'Echo', 'ArrowUp');
      await pressKey(container, 'Delta', 'ArrowUp');
      expect(document.activeElement).toBe(optionNamed(container, 'Charlie'));
      await pressKey(container, 'Charlie', 'Home', { shiftKey: true });
      expect(selectedLabels(container)).toEqual(['Alpha', 'Bravo']);
    } finally {
      unmount();
    }
  });

  it('is absent until an author opts in', async () => {
    const mounted = mount(
      <List
        accessibilityLabel="Entries"
        items={entries}
        keyForItem={(item: Entry) => item.id}
        renderItem={(item: Entry) => <List.Item title={item.label} onPress={() => undefined} />}
        selection={{ onSelectedKeyChange: () => undefined }}
      />,
    );
    await pressRow(mounted.container, 'Bravo', { ctrlKey: true });
    // Without the capability a modified press is an ordinary activation, so the
    // single selected key moved and nothing became multi-selected.
    expect(selectedLabels(mounted.container)).toEqual(['Bravo']);
    mounted.unmount();
  });

  it('leaves command-click to navigation, even with a live selection', async () => {
    const opened: string[] = [];
    const mounted = mount(<Harness onSelectedKeyChange={(key) => opened.push(key)} />);

    await pressRow(mounted.container, 'Bravo', { ctrlKey: true });
    await pressRow(mounted.container, 'Delta', { ctrlKey: true });

    expect(opened).toEqual(['b', 'd']);
    await pressKey(mounted.container, 'Delta', 'x');
    await pressRow(mounted.container, 'Echo', { ctrlKey: true });
    expect(selectedLabels(mounted.container)).toEqual(['Delta']);
    expect(opened).toEqual(['b', 'd', 'e']);
    mounted.unmount();
  });

  it('enters selection through the row menu and preserves its existing actions', async () => {
    const opened: string[] = [];
    const secondaryActions: string[] = [];
    const mounted = mount(<Harness withActionBar onItemPress={(key) => opened.push(key)}
      onSecondaryAction={(id) => secondaryActions.push(id)} />);
    const row = optionNamed(mounted.container, 'Bravo');
    await act(async () => {
      row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const menuItems = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(menuItems.some((item) => item.textContent?.includes('Pin'))).toBe(true);
    const select = menuItems.find((item) => item.textContent?.includes('Select'));
    expect(select).toBeDefined();
    expect(select?.textContent).toContain('Select');
    await act(async () => { select?.click(); });
    expect(selectedLabels(mounted.container)).toEqual(['Bravo']);
    expect(opened).toEqual([]);
    expect(secondaryActions).toEqual([]);
    await pressRow(mounted.container, 'Delta');
    expect(selectedLabels(mounted.container)).toEqual(['Bravo', 'Delta']);
    expect(mounted.container.querySelector('[data-testid="bulk-bar"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-testid="happier-list-selection-mode"]')).toBeNull();
    const dismiss = mounted.container.querySelector<HTMLElement>('[aria-label="Clear selection"]');
    expect(dismiss).not.toBeNull();
    await act(async () => { dismiss?.click(); });
    expect(selectedLabels(mounted.container)).toEqual([]);
    await act(async () => {
      optionNamed(mounted.container, 'Bravo')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const pin = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((item) => item.textContent?.includes('Pin'));
    await act(async () => { pin?.click(); });
    expect(secondaryActions).toEqual(['pin']);
    mounted.unmount();
  });

  it('enters selection mode from an ordinary control and then toggles rows without opening them', async () => {
    const opened: string[] = [];
    const itemActions: string[] = [];
    const mounted = mount(
      <Harness
        withActionBar
        onSelectedKeyChange={(key) => opened.push(key)}
        onItemPress={(key) => itemActions.push(key)}
      />,
    );

    const enter = mounted.container.querySelector<HTMLElement>(
      '[data-testid="happier-list-selection-mode"]',
    );
    expect(enter).not.toBeNull();
    expect(enter?.textContent).toContain('Select');

    await act(async () => { enter?.click(); });
    expect(opened).toEqual([]);
    expect(mounted.container.querySelector('[data-testid="bulk-bar"]')).toBeNull();

    // A focus/data refresh may publish the same inventory between Select and the first row press.
    await mounted.rerender(<Harness withActionBar
      onSelectedKeyChange={(key) => opened.push(key)} onItemPress={(key) => itemActions.push(key)}
      items={[...entries]} />);
    await pressRow(mounted.container, 'Bravo');
    await pressRow(mounted.container, 'Delta');

    expect(opened).toEqual([]);
    expect(itemActions).toEqual([]);
    expect(selectedLabels(mounted.container)).toEqual(['Bravo', 'Delta']);
    expect(mounted.container.querySelector('[data-testid="bulk-bar"]')).not.toBeNull();
    mounted.unmount();
  });

  it('opens a detail on a plain press and toggles once a selection is live', async () => {
    const opened: string[] = [];
    const itemActions: string[] = [];
    const mounted = mount(
      <Harness
        onSelectedKeyChange={(key) => opened.push(key)}
        onItemPress={(key) => itemActions.push(key)}
      />,
    );

    await pressRow(mounted.container, 'Alpha');
    expect(opened).toEqual(['a']);
    expect(itemActions).toEqual(['a']);

    await chooseRow(mounted.container, 'Bravo');
    await pressRow(mounted.container, 'Delta');

    expect(opened).toEqual(['a']);
    // A selection gesture is fully handled by the collection owner. It must
    // not also invoke the author's ordinary row action.
    expect(itemActions).toEqual(['a']);
    expect(selectedLabels(mounted.container)).toEqual(['Bravo', 'Delta']);
    mounted.unmount();
  });

  it('keeps Done for an empty touch selection, then gives the authored bar the only exit', async () => {
    let store: ListMultiSelectionStore | undefined;
    const mounted = mount(<Harness withActionBar onStore={value => { store = value; }} />);
    const mode = () => mounted.container.querySelector<HTMLElement>('[data-testid="happier-list-selection-mode"]');
    try {
      await act(async () => { mode()?.click(); });
      expect(mode()?.getAttribute('aria-label')).toBe('Done');
      await pressRow(mounted.container, 'Bravo');
      expect(mode()).toBeNull();
      expect(mounted.container.querySelectorAll('[aria-label="Clear selection"]')).toHaveLength(1);
      await act(async () => { store?.clear(); });
      expect(mode()?.getAttribute('aria-label')).toBe('Select');
      expect(store?.getSnapshot().isSelectionMode).toBe(false);
    } finally { mounted.unmount(); }
  });

  it('always offers a way out of a live selection: its own bar when the author mounted none, one bar when they did', async () => {
    const matchMedia = (globalThis as { matchMedia?: unknown }).matchMedia;
    // A precise pointer draws no Select/Done control, so the bar is the visible exit there.
    (globalThis as { matchMedia?: unknown }).matchMedia = (query: string) => ({
      matches: query === '(pointer: fine)' || query === '(hover: hover)',
    });
    const dismissals = (container: HTMLElement) => container.querySelectorAll('[aria-label="Clear selection"]');
    try {
      const bare = mount(<Harness />);
      expect(dismissals(bare.container)).toHaveLength(0);
      await pressRow(bare.container, 'Bravo', { shiftKey: true });
      expect(selectedLabels(bare.container)).toEqual(['Bravo']);
      expect(bare.container.querySelector('[data-testid="happier-list-selection-mode"]')).toBeNull();
      expect(dismissals(bare.container)).toHaveLength(1);
      await act(async () => { (dismissals(bare.container)[0] as HTMLElement).click(); });
      expect(selectedLabels(bare.container)).toEqual([]);
      bare.unmount();

      const authored = mount(<Harness withActionBar />);
      await pressRow(authored.container, 'Bravo', { shiftKey: true });
      expect(dismissals(authored.container)).toHaveLength(1);
      expect(authored.container.querySelector('[data-testid="bulk-bar"]')).not.toBeNull();
      authored.unmount();
    } finally {
      (globalThis as { matchMedia?: unknown }).matchMedia = matchMedia;
    }
  });

  it('extends a shift range over the collection and skips unselectable rows', async () => {
    const mounted = mount(<Harness />);

    await chooseRow(mounted.container, 'Bravo');
    await pressRow(mounted.container, 'Echo', { shiftKey: true });

    // Charlie is not selectable, so the span reaches over it rather than
    // stopping at it or quietly selecting it.
    expect(selectedLabels(mounted.container)).toEqual(['Bravo', 'Delta', 'Echo']);
    mounted.unmount();
  });

  it('toggles the focused row with x and extends with Shift+Arrow', async () => {
    const mounted = mount(<Harness />);

    await pressKey(mounted.container, 'Alpha', 'x');
    expect(selectedLabels(mounted.container)).toEqual(['Alpha']);

    await pressKey(mounted.container, 'Alpha', 'ArrowDown', { shiftKey: true });
    expect(selectedLabels(mounted.container)).toEqual(['Alpha', 'Bravo']);

    // Charlie is disabled for selection, so the next extension must land on
    // Delta — a fact only the collection owner can see.
    await pressKey(mounted.container, 'Bravo', 'ArrowDown', { shiftKey: true });
    expect(selectedLabels(mounted.container)).toEqual(['Alpha', 'Bravo', 'Delta']);
    await pressKey(mounted.container, 'Delta', 'ArrowUp', { shiftKey: true });
    expect(selectedLabels(mounted.container)).toEqual(['Alpha', 'Bravo']);
    mounted.unmount();
  });

  it('extends from the focused row to each end while preserving its anchor and skipping ineligible rows', async () => {
    const mounted = mount(<Harness />);
    await pressKey(mounted.container, 'Bravo', 'End', { shiftKey: true });
    expect(selectedLabels(mounted.container)).toEqual(['Bravo', 'Delta', 'Echo']);
    expect(document.activeElement?.textContent).toContain('Echo');
    await pressKey(mounted.container, 'Echo', 'Home', { shiftKey: true });
    expect(selectedLabels(mounted.container)).toEqual(['Alpha', 'Bravo']);
    expect(document.activeElement?.textContent).toContain('Alpha');
    mounted.unmount();
  });

  it('selects every visible eligible row with the command modifier and clears with Escape', async () => {
    const mounted = mount(<Harness />);

    await pressKey(mounted.container, 'Alpha', 'a', { ctrlKey: true });
    expect(selectedLabels(mounted.container)).toEqual(['Alpha', 'Bravo', 'Delta', 'Echo']);
    expect(mounted.container.querySelector('[data-happier-selection-mode="true"]')).not.toBeNull();

    await pressKey(mounted.container, 'Alpha', 'Escape');
    expect(selectedLabels(mounted.container)).toEqual([]);
    expect(mounted.container.querySelector('[data-happier-selection-mode="true"]')).toBeNull();
    mounted.unmount();
  });

  it('keeps a selection through a search narrowing and restores it when the query clears', async () => {
    let store: ListMultiSelectionStore | null = null;
    const mounted = mount(<Harness query="" onStore={(next) => { store = next; }} />);

    await chooseRow(mounted.container, 'Bravo');
    await chooseRow(mounted.container, 'Echo');

    await mounted.rerender(<Harness query="Alpha" onStore={(next) => { store = next; }} />);

    // Neither row is on screen, yet both survive: eligibility is the author's
    // whole dataset, not the filtered window.
    expect(Array.from(store?.getSnapshot().selectedKeys ?? []).sort()).toEqual(['b', 'e']);

    await mounted.rerender(<Harness query="" onStore={(next) => { store = next; }} />);
    expect(selectedLabels(mounted.container)).toEqual(['Bravo', 'Echo']);
    mounted.unmount();
  });

  it('keeps a selection whose rows an OWNER OUTSIDE this List narrowed away', async () => {
    // Triage's case: the query narrows the corpus walk upstream, so the rows
    // never reach this List at all and its own author-dataset eligibility
    // cannot see them. Without a retained set the selection the reader built is
    // pruned by typing, which is the silent drop the eligible/visible split
    // exists to prevent.
    let store: ListMultiSelectionStore | null = null;
    const mounted = mount(<Harness onStore={(next) => { store = next; }} />);

    await chooseRow(mounted.container, 'Bravo');
    await chooseRow(mounted.container, 'Echo');
    expect(store?.getSnapshot().count).toBe(2);

    await mounted.rerender(
      <Harness
        items={[entries[0]!]}
        retainedSelectionKeys={['b', 'e']}
        onStore={(next) => { store = next; }}
      />,
    );

    expect(Array.from(store?.getSnapshot().selectedKeys ?? []).sort()).toEqual(['b', 'e']);

    await mounted.rerender(
      <Harness retainedSelectionKeys={['b', 'e']} onStore={(next) => { store = next; }} />,
    );
    expect(selectedLabels(mounted.container)).toEqual(['Bravo', 'Echo']);
    mounted.unmount();
  });

  it('never lets a retained key make an author-declared UNSELECTABLE row selectable', async () => {
    // Retention answers "this row is hidden", never "this row may be chosen".
    // `Charlie` is declared unselectable, so naming it retained must not admit
    // it — otherwise a continuation or placeholder row joins a bulk action.
    let store: ListMultiSelectionStore | null = null;
    const mounted = mount(
      <Harness retainedSelectionKeys={['c']} onStore={(next) => { store = next; }} />,
    );

    await chooseRow(mounted.container, 'Charlie');

    expect(store?.getSnapshot().count).toBe(0);
    mounted.unmount();
  });

  it('clears the selection when the author moves the scope', async () => {
    let store: ListMultiSelectionStore | null = null;
    const mounted = mount(<Harness onStore={(next) => { store = next; }} />);

    await chooseRow(mounted.container, 'Bravo');
    expect(store?.getSnapshot().count).toBe(1);

    await mounted.rerender(<Harness scopeKey="scope-b" onStore={(next) => { store = next; }} />);

    expect(store?.getSnapshot().count).toBe(0);
    expect(store?.getSnapshot().isSelectionMode).toBe(false);
    // The rows must survive the scope reset, or the next selection has nothing
    // to address and range extension silently stops working.
    expect(store?.getSnapshot().visibleOrderedKeys).toEqual(['a', 'b', 'c', 'd', 'e']);
    mounted.unmount();
  });

  it('shows the bulk action bar only while a selection is live and hands it the keys', async () => {
    const actions: Array<Readonly<{ id: string; keys: readonly string[] }>> = [];
    const mounted = mount(
      <Harness withActionBar onAction={(id, keys) => actions.push({ id, keys })} />,
    );

    expect(mounted.container.textContent).not.toContain('Attach all');

    await chooseRow(mounted.container, 'Bravo');
    await chooseRow(mounted.container, 'Delta');
    expect(mounted.container.textContent).toContain('2 selected');

    const attach = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="button"]'))
      .find((button) => button.textContent?.includes('Attach all'));
    await act(async () => {
      attach?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(actions).toEqual([{ id: 'attach', keys: ['b', 'd'] }]);

    // The shared bar's dismiss is the ✕ glyph, named for assistive technology.
    const clear = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="button"]'))
      .find((button) => button.getAttribute('aria-label') === 'Clear selection');
    expect(clear?.textContent).not.toContain('Clear selection');
    await act(async () => {
      clear?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    // The bar leaves on the shared motion clock, keeping its content until it is gone.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(mounted.container.textContent).not.toContain('Attach all');
    mounted.unmount();
  });

  // One bar, one material: a plugin's bar floats on the host's selection-bar material (the edge and lift the core
  // bar wears), not on a fill of its own that vanishes on a light page.
  it('draws the bulk action bar on the host selection-bar material, with no fill of its own', async () => {
    const materialStyles: unknown[] = [];
    const mounted = mount(<Harness withActionBar />, {
      ...presentationHost,
      renderSelectionBarMaterialSurface: (input) => {
        materialStyles.push(input.style);
        return <div data-testid="host-selection-bar-material">{input.children}</div>;
      },
    });
    await chooseRow(mounted.container, 'Bravo');
    const material = mounted.container.querySelector('[data-testid="host-selection-bar-material"]');
    expect(material?.textContent).toContain('1 selected');
    expect(material?.textContent).toContain('Attach all');
    const flattened = Object.assign({}, ...[materialStyles.at(-1)].flat(Infinity).filter(Boolean)) as Record<string, unknown>;
    expect(flattened.backgroundColor).toBeUndefined();
    mounted.unmount();
  });

  // A list that scrolls its own rows keeps its footer outside the scroller: the bar seated there already stands at the
  // list's bottom, so it keeps its seat (and the footer content after it) even inside a page bar frame.
  it('keeps the bar in a self-scrolling list footer seat inside a page bar frame', async () => {
    function HostBarFrame(props: Readonly<{ active: boolean; shown: boolean; testID?: string; children: React.ReactNode }>) {
      return <div data-testid="host-bar-frame" data-placement={useHappierPageBarFrame() === null ? 'seat' : 'frame'}>{props.children}</div>;
    }
    const mounted = mount(<HappierPageBarFrameProvider><Harness withActionBar /></HappierPageBarFrameProvider>, {
      ...presentationHost,
      selectionBarHost: { BarFrame: HostBarFrame },
    });
    try {
      await chooseRow(mounted.container, 'Bravo');
      expect(mounted.container.querySelector('[data-testid="host-bar-frame"]')?.getAttribute('data-placement')).toBe('seat');
    } finally { mounted.unmount(); }
  });

  it('uses the app host overflow rows and hints with glyphs and shortcuts', async () => {
    const mounted = mount(<Harness withActionBar bulkActions={[
      { id: 'copy', label: 'Copy', glyph: 'copy', placement: 'menu', shortcutCommandId: 'transcript.copy' },
    ]} />, {
      ...presentationHost,
      selectionBarHost: {
        OverflowMenu: props => <div data-testid="app-overflow">{props.renderTrigger(() => {})}{props.items.map(item =>
          <button key={item.id}>{item.renderIcon?.('black', 16)}{item.shortcutCommandId}</button>)}</div>,
        ActionHint: props => <div data-testid="app-hint">{props.children}</div>,
      },
      renderIcon: input => <span data-glyph={input.name} />,
    });
    try {
      await chooseRow(mounted.container, 'Bravo');
      const overflow = mounted.container.querySelector('[data-testid="app-overflow"]');
      expect(overflow?.textContent).toContain('transcript.copy');
      expect(overflow?.querySelector('[data-glyph="copy"]')).not.toBeNull();
      expect(mounted.container.querySelector('[data-testid="app-hint"]')).not.toBeNull();
    } finally { mounted.unmount(); }
  });

  it('refuses a busy bulk action until its owner settles and shows the owner status', async () => {
    const onAction = vi.fn();
    const mounted = mount(<Harness withActionBar onAction={onAction} status="Attaching…"
      bulkActions={[{ id: 'attach', label: 'Attach all', glyph: 'add', emphasis: 'primary', busy: true }]} />);
    await chooseRow(mounted.container, 'Bravo');
    const attach = () => mounted.container.querySelector<HTMLElement>('[aria-label="Attach all"]');
    expect(mounted.container.textContent).toContain('Attaching…');
    expect(attach()?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { attach()?.click(); });
    expect(onAction).not.toHaveBeenCalled();

    await mounted.rerender(<Harness withActionBar onAction={onAction} status="Attached"
      bulkActions={[{ id: 'attach', label: 'Attach all', glyph: 'add', emphasis: 'primary' }]} />);
    expect(mounted.container.textContent).toContain('Attached');
    await act(async () => { attach()?.click(); });
    expect(onAction).toHaveBeenCalledWith('attach', ['b']);
    mounted.unmount();
  });

  it('keeps one dismiss control while letting a live operation name that control truthfully', async () => {
    let dismisses = 0;
    const mounted = mount(
      <Harness
        withActionBar
        dismissLabel="Stop"
        onDismiss={() => { dismisses += 1; }}
      />,
    );

    await chooseRow(mounted.container, 'Bravo');

    const buttons = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="button"]'));
    expect(buttons.filter((button) => button.textContent?.includes('Stop'))).toHaveLength(1);
    expect(buttons.some((button) => button.getAttribute('aria-label') === 'Clear selection')).toBe(false);

    const stop = buttons.find((button) => button.textContent?.includes('Stop'));
    await act(async () => {
      stop?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(dismisses).toBe(1);
    mounted.unmount();
  });

  it('keeps one tab stop while a multi-selection is live', async () => {
    const mounted = mount(<Harness />);

    await chooseRow(mounted.container, 'Bravo');
    await chooseRow(mounted.container, 'Delta');

    const tabStops = optionsIn(mounted.container).filter((option) => option.getAttribute('tabindex') === '0');
    expect(tabStops).toHaveLength(1);
    expect(tabStops[0]?.textContent).toContain('Delta');
    mounted.unmount();
  });

  it('projects the ordered row keys once per rows change and publishes that order to selection (ui-refinements r12 P2 #2)', async () => {
    // Bulk selection and geometry/traversal read the same ordered keys; a second `rows.map` over the same rows
    // allocated an N-slot copy on every inventory change.
    const original = Array.prototype.map;
    let projections = 0;
    const spy = vi.spyOn(Array.prototype, 'map').mockImplementation(function (this: unknown[], ...args: Parameters<typeof original>) {
      const result = original.apply(this, args);
      if (this.length > 0 && result.every((value: unknown) => typeof value === 'string')
        && this.every((row, index) => typeof row === 'object' && row !== null && (row as { key?: unknown }).key === result[index])
        && (new Error().stack ?? '').includes('components/List.tsx')) projections += 1;
      return result;
    });
    let store: ListMultiSelectionStore | null = null;
    try {
      const mounted = mount(<Harness onStore={(next) => { store = next; }} />);
      await act(async () => {});
      expect(projections).toBe(1);
      const narrowed = [entries[3]!, entries[0]!, entries[4]!];
      projections = 0;
      await mounted.rerender(<Harness items={narrowed} onStore={(next) => { store = next; }} />);
      await act(async () => {});
      expect(projections).toBe(1);
      expect(store!.getSnapshot().visibleOrderedKeys).toEqual(['d', 'a', 'e']);
      mounted.unmount();
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves bulk eligibility to a Collection that owns selection: one selectability read per row, none for an inventory (ui-refinements r13 P2 #1)', async () => {
    // Collection (table, list, Board) publishes visible order and eligibility itself and hides the List's header, so the
    // child's own eligibility inventory had no reader yet still read every authored row.
    let reads = 0;
    const isItemSelectable = (item: Entry) => { reads += 1; return item.selectable; };
    const keyOf = (item: Entry) => item.id;
    const renderEntry = (item: Entry) => <List.Item title={item.label} />;
    const owned: ListCollectionControl = { ownsSelectionRows: true, hideChrome: true };
    let store: ListMultiSelectionStore | null = null;
    function Child(props: Readonly<{ owns: boolean }>) {
      const controller = useListMultiSelectionController({ scopeKey: props.owns ? 'owned' : 'standalone', rows: 'collection' });
      store = controller;
      const list = <List accessibilityLabel="Entries" items={entries} keyForItem={keyOf} renderItem={renderEntry}
        selection={{ multiple: { store: controller, isItemSelectable } }} />;
      return props.owns ? <ListCollectionControlContext.Provider value={owned}>{list}</ListCollectionControlContext.Provider> : list;
    }
    const delegated = mount(<Child owns />);
    await act(async () => {});
    // The per-row read is the rows' own multi-selectability; there is no second walk for an eligibility inventory.
    expect(reads).toBe(entries.length);
    expect(store!.getSnapshot().visibleOrderedKeys).toEqual([]);
    delegated.unmount();
    reads = 0;
    // A standalone List still owns its inventory and publishes it.
    const standalone = mount(<Child owns={false} />);
    await act(async () => {});
    expect(reads).toBe(2 * entries.length);
    expect(store!.getSnapshot().visibleOrderedKeys).toEqual(['a', 'b', 'c', 'd', 'e']);
    standalone.unmount();
  });
});
