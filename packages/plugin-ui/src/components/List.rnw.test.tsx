import { act, useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Dimensions, View } from 'react-native';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  PluginUiPresentationHostProviderInternal,
  type PluginUiPresentationHost,
} from '../presentationHost/context.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { Button } from './Button.js';
import { Item, ItemGroup, List } from './List.js';
import { useListMultiSelectionController } from './ListMultiSelection.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { Text } from './Text.js';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierCollectionListRowScope } from '../presentation/collection/CollectionList.js';
import { HappierRowOperationContext } from '../presentation/collection/rowOperation.js';

function mountList(children: ReactNode) {
  const context = createSurfaceContext();
  return mountThroughReactNativeWeb(listTree(context, children));
}

function listTree(context: ReturnType<typeof createSurfaceContext>, children: ReactNode) {
  return (
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <List accessibilityLabel="Repositories">{children}</List>
    </PluginUiProvider>
  );
}

describe('plugin-ui ItemGroup section action', () => {
  it.each([
    ['trailing', 'row'],
    [undefined, 'column'],
  ] as const)('keeps a described section\'s lone icon on the title line on a phone when it is %s', (actionLayout, direction) => {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <ItemGroup
          title="Connections"
          description="Apps and accounts Happier can talk through"
          surface="none"
          actionLayout={actionLayout}
          action={<View testID="section-add" style={{ width: 32, height: 32 }} />}
        >
          <Item title="Happier QA" />
        </ItemGroup>
      </PluginUiProvider>,
    );
    try {
      const heading = view.container.querySelector<HTMLElement>('[data-testid="section-add"]')!.parentElement!.parentElement!;
      expect(heading.style.flexDirection).toBe(direction);
    } finally {
      view.unmount();
      dimensions.mockRestore();
    }
  });
});

describe('plugin-ui List item presentation', () => {
  it('exposes only the opened Item as current and moves that state when another opens', () => {
    function StatementRows() {
      const [opened, setOpened] = useState('invoices');
      return (
        <ItemGroup title="Top statements" surface="none">
          {['invoices', 'customers'].map(statement => (
            <Item key={statement} testID={statement} title={statement}
              selected={opened === statement} onPress={() => setOpened(statement)} />
          ))}
        </ItemGroup>
      );
    }

    const view = mountList(<StatementRows />);
    try {
      const invoices = view.container.querySelector<HTMLElement>('[data-testid="invoices"][role="button"]')!;
      const customers = view.container.querySelector<HTMLElement>('[data-testid="customers"][role="button"]')!;
      expect(invoices.getAttribute('aria-current')).toBe('true');
      expect(customers.getAttribute('aria-current')).toBeNull();
      expect(invoices.hasAttribute('aria-selected')).toBe(false);

      act(() => customers.click());

      expect(invoices.getAttribute('aria-current')).toBeNull();
      expect(customers.getAttribute('aria-current')).toBe('true');
    } finally { view.unmount(); }
  });

  it('keeps the visible row and keyboard focus when the last earlier-page control disappears', async () => {
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    const earlier = ['one', 'two', 'three'];
    const recent = ['four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
    const tree = (loaded: boolean) => (
      <PluginUiProvider hostApi={hostApi} context={context}>
        <List
          accessibilityLabel="Activity"
          items={loaded ? [...earlier, ...recent] : recent}
          keyForItem={item => item}
          header={loaded ? null : <Button title="Show earlier comments" onPress={() => {}} />}
          preserveVisibleContentPositionOnPrepend
          renderItem={item => <Text testID={item}>{item}</Text>}
        />
      </PluginUiProvider>
    );
    const mount = mountThroughReactNativeWeb(tree(false));
    const bounds = (top: number, height: number) => DOMRect.fromRect({ y: top, width: 600, height });
    const layout = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const scroller = mount.container.querySelector<HTMLElement>('[role="list"]')!;
      const loaded = scroller.querySelector('[data-testid="one"]') !== null;
      if (this === scroller) return bounds(loaded ? 251 : 287, 640);
      const key = this.querySelector<HTMLElement>('[data-testid]')?.dataset.testid ?? this.dataset.testid;
      const index = (loaded ? [...earlier, ...recent] : recent).findIndex(item => item === key);
      return index < 0 ? bounds(0, 0) : bounds((loaded ? 251 : 287) + 89 * index - scroller.scrollTop, 89);
    });
    try {
      const control = mount.container.querySelector<HTMLElement>('[aria-label="Show earlier comments"]')!;
      act(() => { control.focus(); });
      expect(document.activeElement).toBe(control);
      await mount.render(tree(true));
      expect(mount.container.querySelector('[data-testid="four"]')?.getBoundingClientRect().top).toBe(287);
      expect(mount.container.contains(document.activeElement)).toBe(true);
    } finally {
      layout.mockRestore();
      mount.unmount();
    }
  });

  it.each([false, true])('owns list membership for custom and standard rows (page: %s)', page => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List accessibilityLabel="Inventory" items={[{ id: 'custom' }, { id: 'standard' }]}
          keyForItem={item => item.id}
          {...(page ? { pageLayout: { estimatedRowHeight: 48 } } : {})}
          renderItem={item => item.id === 'custom' ? <Text>Custom inventory row</Text> : <List.Item title="Standard row" />} />
      </PluginUiProvider>,
    );
    try {
      const list = mount.container.querySelector('[role="list"]')!;
      const items = list.querySelectorAll('[role="listitem"]');
      expect(items).toHaveLength(2);
      expect(items[0]!.textContent).toContain('Custom inventory row');
      expect(items[1]!.textContent).toContain('Standard row');
      expect(list.querySelector('[role="listitem"] [role="listitem"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it.each([
    { width: 1000, ruledTitles: ['Workspace Brief', 'Night Watch'] },
    { width: 320, ruledTitles: ['Workspace Brief', 'Night Watch', 'Crew Emoji'] },
  ])('draws directory hairlines only above a following row at $width px', ({ width, ruledTitles }) => {
    const context = createSurfaceContext();
    const titles = ['Workspace Brief', 'Night Watch', 'Crew Emoji', 'Launch Crew'];
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Installed"
          items={titles}
          keyForItem={title => title}
          pageLayout={{ columns: 2, initialWidthPx: width, estimatedRowHeight: 64 }}
          renderItem={title => (
            <HappierCollectionListRowScope>
              <List.Item title={title} subtitle="Installed on this Home" />
            </HappierCollectionListRowScope>
          )}
        />
      </PluginUiProvider>,
    );
    try {
      const rows = [...mount.container.querySelectorAll('[role="listitem"]')];
      expect(rows).toHaveLength(titles.length);
      expect(titles.filter((_, index) => rows[index]?.querySelector('[data-testid="happier-list-row-rule"]')))
        .toEqual(ruledTitles);
    } finally { mount.unmount(); }
  });

  it('gives a column row its described height only when it has a description', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <HappierCollectionListRowScope>
          <List accessibilityLabel="Servers">
            <List.Item testID="described" rowRole="catalogRow" title="Linear" subtitle="Reads your issues" onPress={() => undefined} />
            <List.Item testID="named" rowRole="catalogRow" title="Sentry" onPress={() => undefined} />
          </List>
        </HappierCollectionListRowScope>
      </PluginUiProvider>,
    );
    const height = (id: string) => {
      const row = mount.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      return Math.max(...[row, ...row.querySelectorAll<HTMLElement>('*')]
        .map(node => Number.parseFloat(getComputedStyle(node).minHeight) || 0));
    };
    try {
      const { describedRowMinHeight, rowMinHeight } = HAPPIER_COLLECTION_LIST_METRICS;
      expect(height('described')).toBeGreaterThan(rowMinHeight);
      expect(height('described') - height('named')).toBe(describedRowMinHeight - rowMinHeight);
    } finally { mount.unmount(); }
  });

  it('keeps the staged Move and additional composer operation in the same row menu', async () => {
    const move = vi.fn();
    const mention = vi.fn();
    const context = createSurfaceContext();
    const host = { renderMarkdown: () => null, renderCodeBlock: () => null, renderIcon: () => null,
      renderPopover: (input) => input.content({ requestClose: input.onRequestClose, maxHeight: 240 }),
    } satisfies PluginUiPresentationHost;
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={host}>
        <HappierRowOperationContext.Provider value={{ id: 'move', label: 'Move', disabled: false,
          onSelect: move, onKeyDown: () => false,
          additionalOperations: [{ id: 'mention', label: 'Mention in composer', disabled: false, onSelect: mention }] }}>
          <List accessibilityLabel="References" items={[{ id: 'entry' }]} keyForItem={item => item.id}
            selection={{ selectedKey: 'entry', onSelectedKeyChange: () => {} }}
            renderItem={() => <List.Item testID="reference-row" title="Review" />} />
        </HappierRowOperationContext.Provider>
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
    const row = mount.container.querySelector<HTMLElement>('[data-testid="reference-row"]')!;
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    expect(mount.container.querySelector('[role="menuitem"][aria-label="Move"]')).not.toBeNull();
    const action = mount.container.querySelector<HTMLElement>('[role="menuitem"][aria-label="Mention in composer"]');
    expect(action).not.toBeNull();
    await act(async () => { action!.click(); });
    expect(mention).toHaveBeenCalledOnce();
    expect(move).not.toHaveBeenCalled();
    mount.unmount();
  });
  it('rejects duplicate row identities before the flat virtualizer receives them', () => {
    const context = createSurfaceContext();
    expect(() => mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Repositories"
          items={[
            { id: 'duplicate', title: 'First' },
            { id: 'duplicate', title: 'Second' },
          ]}
          keyForItem={(item) => item.id}
          renderItem={(item) => <List.Item title={item.title} />}
        />
      </PluginUiProvider>,
    )).toThrow('List rows contain duplicate key "duplicate".');
  });

  it('draws its search as one named field with no second visible label', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Repositories"
          items={[{ id: 'web', title: 'acme/web' }]}
          keyForItem={(item) => item.id}
          renderItem={(item) => <List.Item title={item.title} />}
          search={{
            label: 'Search repositories',
            filter: (item, query) => item.title.includes(query),
          }}
        />
      </PluginUiProvider>,
    );

    const field = mount.container.querySelector('input');
    expect(field?.getAttribute('aria-label')).toBe('Search repositories');
    // The field says what it searches until the reader types.
    expect(field?.getAttribute('placeholder')).toBe('Search repositories');
    // Its name is not repeated as a detached bold line above the field.
    const visibleText = Array.from(mount.container.querySelectorAll('*'))
      .filter((node) => node.children.length === 0)
      .map((node) => node.textContent?.trim())
      .filter((value) => value === 'Search repositories');
    expect(visibleText).toEqual([]);
    mount.unmount();
  });

  it('ranks searchable text like the core pickers: prefix, then label, then subtitle, then hidden text', () => {
    const folders = [
      { id: 'fixups', title: '.codex-pr-fixups', path: '~/src/.codex-pr-fixups' },
      { id: 'lib', title: 'lib', path: '~/src/lib' },
      { id: 'api', title: 'api', path: '~/src/dev/api' },
      { id: 'dev', title: 'dev', path: '~/src/dev' },
      { id: 'web', title: 'web', path: '~/src/web', aliases: 'devtools' },
    ] as const;
    const titles = (container: HTMLElement) => folders
      .filter((folder) => container.textContent?.includes(folder.title))
      .map((folder) => folder.title)
      .sort((a, b) => container.textContent!.indexOf(a) - container.textContent!.indexOf(b));
    const search = {
      label: 'Search folders',
      value: 'de',
      onValueChange: () => undefined,
      text: (item: (typeof folders)[number]) => ({
        label: item.title,
        subtitle: item.path,
        searchText: 'aliases' in item ? item.aliases : undefined,
      }),
    };
    const context = createSurfaceContext();
    const flat = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Folders"
          items={folders}
          keyForItem={(item) => item.id}
          renderItem={(item) => <List.Item title={item.title} />}
          search={search}
        />
      </PluginUiProvider>,
    );
    expect(titles(flat.container)).toEqual(['dev', '.codex-pr-fixups', 'api', 'web']);
    flat.unmount();

    const sectioned = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Folders"
          sections={[
            { key: 'recent', title: 'Recent', data: [folders[0], folders[3]] },
            { key: 'other', title: 'Other', data: [folders[1]] },
          ]}
          keyForItem={(item) => item.id}
          renderItem={(item) => <List.Item title={item.title} />}
          search={search}
        />
      </PluginUiProvider>,
    );
    expect(titles(sectioned.container)).toEqual(['dev', '.codex-pr-fixups']);
    // A section the query empties leaves no header behind.
    expect(sectioned.container.textContent).not.toContain('Other');
    sectioned.unmount();
  });

  it('rejects duplicate authored row identities even when search hides one occurrence', () => {
    const context = createSurfaceContext();
    expect(() => mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Repositories"
          items={[
            { id: 'duplicate', title: 'First' },
            { id: 'duplicate', title: 'Second' },
          ]}
          keyForItem={(item) => item.id}
          renderItem={(item) => <List.Item title={item.title} />}
          search={{
            label: 'Filter repositories',
            value: 'First',
            onValueChange: () => undefined,
            filter: (item, query) => item.title.includes(query),
          }}
        />
      </PluginUiProvider>,
    )).toThrow('List rows contain duplicate key "duplicate".');
  });

  it('restores physical focus through the virtualized List owner on request', async () => {
    const repositories = [
      { id: 'happier', title: 'happier' },
      { id: 'protocol', title: 'protocol' },
    ] as const;
    const context = createSurfaceContext();
    const onFocusedKeyChange = vi.fn();
    const tree = (focusRequest?: Readonly<{ key: string }>) => (
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Repositories"
          items={repositories}
          keyForItem={(item) => item.id}
          renderItem={(item) => <List.Item title={item.title} onPress={() => undefined} />}
          selection={{
            selectedKey: 'happier',
            onSelectedKeyChange: () => undefined,
            onFocusedKeyChange,
            focusRequest,
          }}
        />
      </PluginUiProvider>
    );
    const mount = mountThroughReactNativeWeb(tree());
    const options = () => Array.from(mount.container.querySelectorAll<HTMLElement>('[role="option"]'));
    await act(async () => { options()[0]?.focus(); });

    await mount.render(tree({ key: 'protocol' }));

    expect(document.activeElement).toBe(options()[1]);
    expect(options().map((option) => option.getAttribute('tabindex'))).toEqual(['-1', '0']);
    expect(onFocusedKeyChange).toHaveBeenLastCalledWith('protocol');
    mount.unmount();
  });

  it('resolves collection and group accessible names through the plugin catalog', () => {
    const context = createSurfaceContext({
      translations: {
        'acme.repositories': 'Dépôts',
        'acme.actions': 'Actions du dépôt',
      },
    });
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List accessibilityLabel="Repositories" accessibilityLabelKey="acme.repositories">
          <ItemGroup accessibilityLabel="Repository actions" accessibilityLabelKey="acme.actions">
            <List.Item title="happier" />
          </ItemGroup>
        </List>
      </PluginUiProvider>,
    );

    expect(mount.container.querySelector('[role="list"]')?.getAttribute('aria-label')).toBe('Dépôts');
    expect(mount.container.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Actions du dépôt');
    mount.unmount();
  });

  it('renders a semantic actionable row through the shared pressable owner', async () => {
    const onPress = vi.fn();
    const mount = mountList(
      <List.Item
        title="happier"
        subtitle="Main repository"
        detail="42"
        accessibilityLabel="Open happier repository"
        onPress={onPress}
      />,
    );

    const row = mount.container.querySelector<HTMLElement>('[role="listitem"]');
    const control = row?.querySelector<HTMLElement>('[role="button"]');
    expect(control, 'the semantic list row must contain a real pressable').not.toBeNull();
    expect(control?.getAttribute('aria-label')).toBe('Open happier repository');
    expect(row?.textContent).toContain('happier');
    expect(row?.textContent).toContain('Main repository');
    expect(row?.textContent).toContain('42');

    await act(async () => { control?.click(); });
    expect(onPress).toHaveBeenCalledOnce();

    mount.unmount();
  });

  it('keeps a disabled row inert while exposing its disabled state', async () => {
    const onPress = vi.fn();
    const mount = mountList(
      <List.Item
        title="archived"
        disabled
        accessibilityLabel="Archived repository"
        onPress={onPress}
      />,
    );

    const control = mount.container.querySelector<HTMLElement>('[role="button"]');
    expect(control).not.toBeNull();
    expect(control?.getAttribute('aria-disabled')).toBe('true');

    await act(async () => { control?.click(); });
    expect(onPress).not.toHaveBeenCalled();

    mount.unmount();
  });

  it('retains the same focused action owner across a busy update', async () => {
    const context = createSurfaceContext();
    const row = (busy: boolean) => listTree(context, (
      <List.Item
        title="active"
        busy={busy}
        accessibilityLabel="Active repository"
        onPress={() => undefined}
      />
    ));
    const mount = mountThroughReactNativeWeb(row(false));
    const control = mount.container.querySelector<HTMLElement>('[role="button"]');
    expect(control).not.toBeNull();
    await act(async () => { control?.focus(); });

    await mount.render(row(true));

    const busyControl = mount.container.querySelector<HTMLElement>('[role="button"]');
    expect(busyControl).toBe(control);
    expect(busyControl?.getAttribute('aria-busy')).toBe('true');
    expect(busyControl?.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(busyControl);
    mount.unmount();
  });

  it('renders custom children as the row body beneath its semantic label', async () => {
    const onPress = vi.fn();
    const mount = mountList(
      <List.Item title="happier" subtitle="Main repository" onPress={onPress}>
        <Text value="3 open pull requests" />
      </List.Item>,
    );

    const row = mount.container.querySelector<HTMLElement>('[role="listitem"]');
    const text = row?.textContent ?? '';
    expect(text).toContain('happier');
    expect(text).toContain('Main repository');
    expect(text, 'a row given both a title and children must render both').toContain('3 open pull requests');
    expect(text.indexOf('3 open pull requests')).toBeGreaterThan(text.indexOf('Main repository'));

    const control = row?.querySelector<HTMLElement>('[role="button"]');
    await act(async () => { control?.click(); });
    expect(onPress).toHaveBeenCalledOnce();

    mount.unmount();
  });

  it('sends a primitive row body through the canonical text owner beside a title', () => {
    const mount = mountList(<List.Item title="happier">plain body text</List.Item>);

    const row = mount.container.querySelector<HTMLElement>('[role="listitem"]');
    const wrapped = Array.from(row?.querySelectorAll<HTMLElement>('*') ?? []).some(
      (element) => element.children.length === 0 && element.textContent === 'plain body text',
    );
    expect(wrapped, 'a primitive body must not reach the row as a bare text node').toBe(true);

    mount.unmount();
  });

  it('preserves option selection instead of coercing a selectable row into a button', () => {
    const mount = mountList(
      <List.Item
        title="Staged"
        accessibilityRole="option"
        selected
        accessibilityLabel="Staged files"
        onPress={() => {}}
      />,
    );

    const option = mount.container.querySelector<HTMLElement>('[role="option"]');
    expect(option).not.toBeNull();
    expect(option?.getAttribute('aria-selected')).toBe('true');
    expect(mount.container.querySelector('[role="button"]')).toBeNull();

    mount.unmount();
  });

  it('uses grid semantics without inventing a primary button for an action-only row', () => {
    const entries = [
      { id: 'more', title: 'More entries may exist' },
      { id: 'selected', title: 'Selected entry' },
    ] as const;
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Entries"
          accessibilityPattern="grid"
          items={entries}
          keyForItem={(item) => item.id}
          selection={{
            selectedKey: 'selected',
            onSelectedKeyChange: () => undefined,
            isItemActivatable: (item) => item.id !== 'more',
          }}
          renderItem={(item) => (
            <List.Item
              title={item.title}
              accessory={<Button title="Load more" onPress={() => undefined} />}
            />
          )}
        />
      </PluginUiProvider>,
    );

    const grid = mount.container.querySelector<HTMLElement>('[role="grid"]');
    const row = grid?.querySelector<HTMLElement>('[role="row"]');
    const buttons = Array.from(row?.querySelectorAll<HTMLElement>('[role="button"]') ?? []);
    expect(grid?.getAttribute('aria-label')).toBe('Entries');
    expect(grid?.getAttribute('aria-rowcount')).toBe('2');
    expect(row).not.toBeNull();
    expect(row?.getAttribute('aria-rowindex')).toBe('1');
    expect(row?.getAttribute('aria-selected')).toBe('false');
    expect(row?.querySelectorAll(':scope > [role="gridcell"]')).toHaveLength(2);
    expect(grid?.querySelector('[role="option"]')).toBeNull();
    expect(row?.querySelector('button button')).toBeNull();
    expect(buttons).toHaveLength(1);
    expect(buttons.some((button) => button.textContent?.includes('Load more'))).toBe(true);
    const selectedRow = grid?.querySelectorAll<HTMLElement>('[role="row"]')[1];
    expect(selectedRow?.getAttribute('aria-rowindex')).toBe('2');
    expect(selectedRow?.getAttribute('aria-selected')).toBe('true');
    mount.unmount();
  });

  it('keeps grid selection separate from roving keyboard focus', async () => {
    const entries = [
      { id: 'first', title: 'First entry' },
      { id: 'more', title: 'More entries may exist' },
    ] as const;
    const context = createSurfaceContext();
    function GridHarness() {
      const [selectedKey, setSelectedKey] = useState<string | null>('first');
      return (
        <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
          <List
            accessibilityLabel="Entries"
            accessibilityPattern="grid"
            items={entries}
            keyForItem={(item) => item.id}
            selection={{ selectedKey, onSelectedKeyChange: setSelectedKey }}
            renderItem={(item) => <List.Item title={item.title} />}
          />
        </PluginUiProvider>
      );
    }

    const mount = mountThroughReactNativeWeb(<GridHarness />);
    let rows = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="row"]'));
    const firstControl = rows[0]?.querySelector<HTMLElement>('[role="button"]');
    await act(async () => {
      firstControl?.focus();
      firstControl?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    rows = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="row"]'));
    expect(document.activeElement).toBe(rows[1]?.querySelector('[role="button"]'));
    expect(rows.map((row) => row.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    mount.unmount();
  });

  it('paints a selected surface that focus alone never paints', async () => {
    const entries = [
      { id: 'first', title: 'First entry' },
      { id: 'second', title: 'Second entry' },
    ] as const;
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Entries"
          accessibilityPattern="grid"
          items={entries}
          keyForItem={(item) => item.id}
          selection={{ selectedKey: 'first', onSelectedKeyChange: () => undefined }}
          renderItem={(item) => <List.Item title={item.title} />}
        />
      </PluginUiProvider>,
    );
    const resolveColor = (value: string) => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = value;
      document.body.appendChild(probe);
      const rendered = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return rendered;
    };
    const rowButtons = () => Array.from(mount.container.querySelectorAll<HTMLElement>('[role="row"]'))
      .map((row) => row.querySelector<HTMLElement>('[role="button"]')!);

    const [selected, unselected] = rowButtons();
    await act(async () => { unselected?.focus(); });
    const [selectedAfterFocus, focusedUnselected] = rowButtons();

    // The open entry is visible on touch and pointer, not only to a screen
    // reader: selection paints the control surface.
    expect(getComputedStyle(selected!).backgroundColor).toBe(resolveColor(context.theme.colors.control));
    expect(getComputedStyle(selectedAfterFocus!).backgroundColor).toBe(resolveColor(context.theme.colors.control));
    // Focus draws the ring and nothing else, so focus is never mistaken for selection.
    expect(getComputedStyle(focusedUnselected!).backgroundColor).not.toBe(resolveColor(context.theme.colors.control));
    mount.unmount();
  });

  it('keeps an independently interactive accessory outside its selectable row', () => {
    const entries = [{ id: 'more', title: 'More entries may exist' }] as const;
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List
          accessibilityLabel="Entries"
          items={entries}
          keyForItem={(item) => item.id}
          selection={{ selectedKey: null, onSelectedKeyChange: () => undefined }}
          renderItem={(item) => (
            <List.Item
              title={item.title}
              accessory={<Button title="Load more" onPress={() => undefined} />}
              accessoryOutsidePressable
            />
          )}
        />
      </PluginUiProvider>,
    );

    const option = mount.container.querySelector<HTMLElement>('[role="option"]');
    const loadMore = mount.container.querySelector<HTMLElement>('[role="button"]');
    expect(option).not.toBeNull();
    expect(loadMore).not.toBeNull();
    expect(option?.contains(loadMore ?? null)).toBe(false);
    mount.unmount();
  });

  it('renders standalone Item/ItemGroup and one shared trailing overflow trigger', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <ItemGroup accessibilityLabel="Repository actions">
          <Item
            title="happier"
            secondaryActions={[{ id: 'inspect', label: 'Inspect' }]}
            secondaryActionAccessibilityLabel="More repository actions"
            onSecondaryAction={() => undefined}
          />
        </ItemGroup>
      </PluginUiProvider>,
    );

    expect(mount.container.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Repository actions');
    expect(mount.container.querySelector('[aria-label="More repository actions"]')).not.toBeNull();
    mount.unmount();
  });

  it('resolves the default overflow accessible name through the host translation owner', () => {
    const context = createSurfaceContext({
      translations: { 'happier.plugin-ui.list.moreActions': 'Weitere Repository-Aktionen' },
    });
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <List accessibilityLabel="Repositories">
          <List.Item
            title="happier"
            secondaryActions={[{ id: 'inspect', label: 'Inspect' }]}
            onSecondaryAction={() => undefined}
          />
        </List>
      </PluginUiProvider>,
    );

    expect(mount.container.querySelector('[aria-label="Weitere Repository-Aktionen"]')).not.toBeNull();
    mount.unmount();
  });

  it('keeps an author accessory alongside the shared secondary-actions trigger', () => {
    const mount = mountList(
      <List.Item
        title="happier"
        accessory={<Text value="Syncing" />}
        secondaryActions={[{ id: 'inspect', label: 'Inspect' }]}
        secondaryActionAccessibilityLabel="More repository actions"
        onSecondaryAction={() => undefined}
      />,
    );

    expect(mount.container.textContent).toContain('Syncing');
    expect(mount.container.querySelector('[aria-label="More repository actions"]')).not.toBeNull();
    mount.unmount();
  });

  it('reads a row action\'s second line when its menu opens, and with the item', () => {
    const context = createSurfaceContext();
    const read = vi.fn(() => 'Its files are deleted on 28 Jan');
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={{
          renderMarkdown: () => null,
          renderCodeBlock: () => null,
          renderIcon: () => null,
          renderPopover: (input) => input.content({ maxHeight: 600, requestClose: () => input.onRequestClose() }),
        }}>
          <List accessibilityLabel="Machines">
            <List.Item title="Build cloud" secondaryActions={[{ id: 'stop', label: 'Stop', subtitle: read }]} onSecondaryAction={() => undefined} />
          </List>
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
    expect(read).not.toHaveBeenCalled();
    act(() => { mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click(); });
    const item = mount.container.querySelector('[role="menuitem"]');
    expect(item?.textContent).toContain('Its files are deleted on 28 Jan');
    expect(item?.getAttribute('aria-label')).toBe('Stop · Its files are deleted on 28 Jan');
    mount.unmount();
  });

  // PRESETS-ACCEPT-1119 fix 5: the row-actions "…" drew bold primary-ink dots, the loudest mark on a healthy row. It is
  // quiet: the secondary ink and the small glyph, as core's row "⋯" draws it.
  it('draws the row-actions trigger quiet: the secondary ink at the small glyph size', async () => {
    const { Icon } = await import('./Icon.js');
    const drawn: { name: string; size: number; color?: string }[] = [];
    const context = createSurfaceContext();
    const presentationHost = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderIcon: (input) => { drawn.push({ name: input.name, size: input.size, color: input.color }); return null; },
    } satisfies PluginUiPresentationHost;
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={presentationHost}>
          <Icon name="link" tone="secondary" size="small" />
          <List accessibilityLabel="Presets">
            <List.Item title="Yours" secondaryActions={[{ id: 'rebuild', label: 'Rebuild' }]} onSecondaryAction={() => {}} />
          </List>
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
    try {
      const quiet = drawn.find((icon) => icon.name === 'link');
      const trigger = drawn.find((icon) => icon.name === 'more');
      expect(trigger).toBeDefined();
      expect({ size: trigger?.size, color: trigger?.color }).toEqual({ size: quiet?.size, color: quiet?.color });
    } finally {
      mount.unmount();
    }
  });

  it('keeps disabled and busy row secondary actions inert while enabled row actions operate', async () => {
    const onSecondaryAction = vi.fn();
    const context = createSurfaceContext();
    const presentationHost = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: (input) => input.content({
        requestClose: input.onRequestClose,
        maxHeight: 240,
      }),
      renderIcon: () => null,
    } satisfies PluginUiPresentationHost;
    const tree = (state: Readonly<{ disabled?: boolean; busy?: boolean }> = {}) => (
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={presentationHost}>
          <List accessibilityLabel="Repositories">
            <List.Item
              title="happier"
              secondaryActions={[{ id: 'inspect', label: 'Inspect' }]}
              secondaryActionAccessibilityLabel="More repository actions"
              onSecondaryAction={onSecondaryAction}
              {...state}
            />
          </List>
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>
    );
    const mount = mountThroughReactNativeWeb(tree());
    const trigger = () => mount.container.querySelector<HTMLElement>('[aria-label="More repository actions"]');

    await act(async () => { trigger()?.click(); });
    const enabledAction = mount.container.querySelector<HTMLElement>('[role="menuitem"]');
    expect(enabledAction).not.toBeNull();
    await act(async () => { enabledAction?.click(); });
    expect(onSecondaryAction).toHaveBeenCalledWith('inspect', expect.objectContaining({
      anchorRef: expect.objectContaining({ current: expect.anything() }),
    }));
    const selection = onSecondaryAction.mock.calls[0]?.[1];
    expect(selection.anchorRef.current.contains(trigger())).toBe(true);

    for (const [stateName, state] of [
      ['disabled', { disabled: true }],
      ['busy', { busy: true }],
    ] as const) {
      await mount.render(tree());
      await act(async () => { trigger()?.click(); });
      expect(mount.container.querySelector('[role="menu"]')).not.toBeNull();

      await mount.render(tree(state));

      const inertTrigger = trigger();
      expect(inertTrigger?.getAttribute('aria-disabled'), `${stateName} row overflow`).toBe('true');
      expect(inertTrigger?.getAttribute('aria-expanded'), `${stateName} row overflow`).toBe('false');
      expect(mount.container.querySelector('[role="menu"]')).toBeNull();
      await act(async () => { inertTrigger?.click(); });
      expect(onSecondaryAction).toHaveBeenCalledOnce();
    }

    mount.unmount();
  });

  it('opens the focused row secondary actions from Shift+F10 and Context Menu and restores row focus', async () => {
    const context = createSurfaceContext();
    const selected: string[] = [];
    const secondary: string[] = [];
    const presentationHost = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: (input) => input.content({
        requestClose: () => {
          input.onRequestClose();
          const target = input.focusReturnRef?.current as Readonly<{ focus?: () => void }> | null;
          target?.focus?.();
        },
        maxHeight: 240,
      }),
      renderIcon: () => null,
    } satisfies PluginUiPresentationHost;
    const rows = [
      { id: 'first', title: 'First entry' },
      { id: 'second', title: 'Second entry' },
    ] as const;
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={presentationHost}>
          <List
            accessibilityLabel="Entries"
            items={rows}
            keyForItem={(item) => item.id}
            renderItem={(item) => (
              <List.Item
                title={item.title}
                secondaryActions={[{ id: 'pin', label: `Pin ${item.title}` }]}
                onSecondaryAction={(actionId) => { secondary.push(`${item.id}:${actionId}`); }}
              />
            )}
            selection={{
              selectedKey: 'first',
              onSelectedKeyChange: (key) => { selected.push(key); },
            }}
          />
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
    const options = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="option"]'));
    const focusedRow = options[1];
    expect(focusedRow).toBeDefined();
    await act(async () => { focusedRow?.focus(); });

    for (const event of [
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }),
      new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }),
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    ]) {
      await act(async () => { focusedRow?.dispatchEvent(event); });
      const action = mount.container.querySelector<HTMLElement>('[role="menuitem"][aria-label="Pin Second entry"]');
      expect(action).not.toBeNull();
      await act(async () => { action?.click(); });
      expect(document.activeElement).toBe(focusedRow);
    }

    expect(secondary).toEqual(['second:pin', 'second:pin', 'second:pin']);
    expect(selected).toEqual([]);
    expect(Array.from(mount.container.querySelectorAll<HTMLElement>('[aria-label="More actions"]'))
      .map((trigger) => trigger.getAttribute('tabindex'))).toEqual(['-1', '-1']);
    mount.unmount();
  });

  it('projects an expandable row state through the shared pressable owner', () => {
    const mount = mountList(
      <List.Item
        title="Changed files"
        accessibilityLabel="Changed files"
        accessibilityExpanded
        onPress={() => {}}
      />,
    );

    const control = mount.container.querySelector<HTMLElement>('[role="button"]');
    expect(control?.getAttribute('aria-expanded')).toBe('true');

    mount.unmount();
  });

  it('gives an ItemGroup radiogroup one roving tab stop and transfers it with arrow selection', async () => {
    function RadioGroupHarness() {
      const [selected, setSelected] = useState<'files' | 'changes'>('files');
      return (
        <ItemGroup accessibilityRole="radiogroup" accessibilityLabel="Review scope">
          <List.Item
            title="Files"
            accessibilityRole="radio"
            accessibilityLabel="Files"
            selected={selected === 'files'}
            onPress={() => setSelected('files')}
          />
          <List.Item
            title="Changes"
            accessibilityRole="radio"
            accessibilityLabel="Changes"
            selected={selected === 'changes'}
            onPress={() => setSelected('changes')}
          />
        </ItemGroup>
      );
    }

    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <RadioGroupHarness />
      </PluginUiProvider>,
    );
    const radios = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="radio"]'));
    expect(radios.map((radio) => radio.getAttribute('tabindex'))).toEqual(['0', '-1']);

    await act(async () => {
      radios[0]?.focus();
      radios[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });

    expect(document.activeElement).toBe(radios[1]);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    expect(radios.map((radio) => radio.getAttribute('tabindex'))).toEqual(['-1', '0']);
    mount.unmount();
  });

  it('activates the current public ItemGroup radio exactly once for one complete Space keydown and keyup', async () => {
    const onFilesPress = vi.fn();
    function RadioGroupHarness() {
      const [selected, setSelected] = useState<'files' | 'changes'>('files');
      return (
        <ItemGroup accessibilityRole="radiogroup" accessibilityLabel="Review scope">
          <List.Item
            title="Files"
            accessibilityRole="radio"
            accessibilityLabel="Files"
            selected={selected === 'files'}
            onPress={() => {
              onFilesPress();
              setSelected('files');
            }}
          />
          <List.Item
            title="Changes"
            accessibilityRole="radio"
            accessibilityLabel="Changes"
            selected={selected === 'changes'}
            onPress={() => setSelected('changes')}
          />
        </ItemGroup>
      );
    }

    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <RadioGroupHarness />
      </PluginUiProvider>,
    );
    const radios = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="radio"]'));

    await act(async () => {
      radios[0]?.focus();
      radios[0]?.dispatchEvent(new KeyboardEvent('keydown', {
        key: ' ',
        code: 'Space',
        bubbles: true,
        cancelable: true,
      }));
      radios[0]?.dispatchEvent(new KeyboardEvent('keyup', {
        key: ' ',
        code: 'Space',
        bubbles: true,
        cancelable: true,
      }));
    });

    expect(onFilesPress).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(radios[0]);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    mount.unmount();
  });

  it('uses the projected RTL direction for ItemGroup horizontal arrow movement', async () => {
    function RtlRadioGroupHarness() {
      const [selected, setSelected] = useState<'first' | 'middle' | 'last'>('middle');
      return (
        <ItemGroup accessibilityRole="radiogroup" accessibilityLabel="RTL review scope">
          <List.Item
            title="First"
            accessibilityRole="radio"
            accessibilityLabel="First"
            selected={selected === 'first'}
            onPress={() => setSelected('first')}
          />
          <List.Item
            title="Middle"
            accessibilityRole="radio"
            accessibilityLabel="Middle"
            selected={selected === 'middle'}
            onPress={() => setSelected('middle')}
          />
          <List.Item
            title="Last"
            accessibilityRole="radio"
            accessibilityLabel="Last"
            selected={selected === 'last'}
            onPress={() => setSelected('last')}
          />
        </ItemGroup>
      );
    }

    const context = createSurfaceContext({ direction: 'rtl' });
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <RtlRadioGroupHarness />
      </PluginUiProvider>,
    );
    let radios = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="radio"]'));

    await act(async () => {
      radios[1]?.focus();
      radios[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    radios = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="radio"]'));
    expect(document.activeElement).toBe(radios[0]);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    mount.unmount();
  });

  it('announces a multi-selectable listbox only while the selection capability is mounted', () => {
    const repositories = [
      { id: 'happier', title: 'happier' },
      { id: 'protocol', title: 'protocol' },
    ] as const;
    type Repository = (typeof repositories)[number];

    function RepositoryList(props: Readonly<{ multiple: boolean }>) {
      const store = useListMultiSelectionController({ scopeKey: 'repositories', rows: 'collection' });
      return (
        <List
          accessibilityLabel="Repositories"
          items={repositories}
          keyForItem={(item: Repository) => item.id}
          renderItem={(item: Repository) => <List.Item title={item.title} onPress={() => undefined} />}
          selection={{
            onSelectedKeyChange: () => undefined,
            ...(props.multiple ? { multiple: { store } } : {}),
          }}
        />
      );
    }

    const context = createSurfaceContext();
    const multiple = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <RepositoryList multiple />
      </PluginUiProvider>,
    );
    // Several `aria-selected` options in a listbox that never declares itself
    // multi-selectable are contradictory: a screen reader announces the last
    // one as THE selection, so a bulk action acts on rows the reader was never
    // told it had chosen.
    expect(multiple.container.querySelector('[role="listbox"]')?.getAttribute('aria-multiselectable'))
      .toBe('true');
    multiple.unmount();

    const single = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <RepositoryList multiple={false} />
      </PluginUiProvider>,
    );
    // The single-selection listbox must NOT claim it, or every ordinary plugin
    // list would tell a reader it can choose several rows when it cannot.
    expect(single.container.querySelector('[role="listbox"]')?.getAttribute('aria-multiselectable'))
      .toBeNull();
    single.unmount();
  });
});
