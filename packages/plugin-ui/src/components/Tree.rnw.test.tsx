import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { Tree, type TreeItem } from './Tree.js';
import { Icon } from './Icon.js';
import { HappierPressable } from '../presentation/interaction/Pressable.js';
import { HappierTreeRow } from '../presentation/navigation/TreeRow.js';
import { HAPPIER_COLLECTION_LIST_METRICS } from '../presentation/collection/CollectionList.js';
import { HAPPIER_COLLECTION_ROW_METRICS } from '../presentation/collection/CollectionRowContent.js';
import { HappierListDetailLayout } from '../presentation/collection/ListDetailLayout.js';
import { HappierMaterialRoleProvider } from '../presentation/layout/Surface.js';
import { createListMultiSelectionStore } from './ListMultiSelection.js';

/**
 * The public Tree draws an author's own visible projection with the shared tree row (plan 70 §5): disclosure
 * and activation are separate intents, and the keyboard is the shared tree interaction owner.
 */
const items: readonly TreeItem[] = [
  {
    key: 'docs',
    parentKey: null,
    depth: 0,
    kind: 'branch',
    expanded: true,
    title: 'docs',
  },
  {
    key: 'docs/guide',
    parentKey: 'docs',
    depth: 1,
    kind: 'leaf',
    expanded: false,
    title: 'guide.md',
    meta: '2 days',
  },
  {
    key: 'src',
    parentKey: null,
    depth: 0,
    kind: 'branch',
    expanded: false,
    title: 'src',
  },
];

function mount(
  treeItems: readonly TreeItem[] = items,
  wrapRow?: React.ComponentProps<typeof Tree>['wrapRow'],
  renderInlineEdit?: React.ComponentProps<typeof Tree>['renderInlineEdit'],
) {
  const context = createSurfaceContext();
  const hostApi = createHostApiStub(context);
  const expanded: Array<[string, boolean]> = [];
  const activated: string[] = [];
  const element = (edit = renderInlineEdit) => (
    <PluginUiProvider hostApi={hostApi} context={context}>
      <Tree
        items={treeItems}
        accessibilityLabel="Files"
        onExpandedChange={(key, next) => {
          expanded.push([key, next]);
        }}
        onActivate={(key) => {
          activated.push(key);
        }}
        expandLabel={(item) => `Expand ${item.title}`}
        collapseLabel={(item) => `Collapse ${item.title}`}
        testID="files"
        wrapRow={wrapRow}
        renderInlineEdit={edit}
      />
    </PluginUiProvider>
  );
  const view = mountThroughReactNativeWeb(element());
  const row = (key: string) =>
    view.container.querySelector<HTMLElement>(
      `[data-testid="files:row:${key}"]`,
    )!;
  return { view, row, expanded, activated, finishEdit: () => view.render(element(() => null)) };
}

describe('Tree', () => {
  it('shares keyboard and pointer selection while leaving folder disclosure outside the selected set', () => {
    const context = createSurfaceContext();
    const selection = createListMultiSelectionStore({ scopeKey: 'files', visibleOrderedKeys: [] });
    const activated: string[] = [];
    const expanded: string[] = [];
    const treeItems = [...items, { ...items[1]!, key: 'docs/second', title: 'second.md' }];
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <Tree items={treeItems} accessibilityLabel="Files" testID="selected-tree"
        multiple={{ store: selection, isItemSelectable: item => item.kind === 'leaf', retainedSelectionKeys: ['hidden'] }}
        onActivate={key => activated.push(key)} onExpandedChange={key => expanded.push(key)}
        expandLabel={item => `Expand ${item.title}`} collapseLabel={item => `Collapse ${item.title}`} />
    </PluginUiProvider>);
    const row = (key: string) => view.container.querySelector<HTMLElement>(`[data-testid="selected-tree:row:${key}"]`)!;
    act(() => row('docs/guide').dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true, cancelable: true })));
    expect([...selection.getSnapshot().selectedKeys]).toEqual(['docs/guide']);
    expect(activated).toEqual([]);
    act(() => row('docs/guide').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    act(() => row('docs/guide').dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })));
    expect([...selection.getSnapshot().selectedKeys]).toEqual(['docs/guide']);
    act(() => row('docs/second').click());
    expect([...selection.getSnapshot().selectedKeys]).toEqual(['docs/guide', 'docs/second']);
    expect(activated).toEqual([]);
    act(() => row('docs').click());
    expect(activated).toEqual(['docs']);
    expect(selection.getSnapshot().selectedKeys.has('docs')).toBe(false);
    act(() => row('docs/second').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(selection.getSnapshot().count).toBe(0);
    const press = (key: string) => act(() => document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    ));
    act(() => row('docs/guide').focus());
    press(' ');
    expect([...selection.getSnapshot().selectedKeys]).toEqual(['docs/guide']);
    press('ArrowDown');
    press('ArrowDown');
    expect(document.activeElement).toBe(row('docs/second'));
    press('Enter');
    expect([...selection.getSnapshot().selectedKeys]).toEqual(['docs/guide', 'docs/second']);
    expect(activated).toEqual(['docs']);
    press('Escape');
    press('Enter');
    expect(activated).toEqual(['docs', 'docs/second']);
    view.unmount();
  });
  it('starts a flat tree\'s rows with their marks: with no branch to disclose there is no disclosure column (owner 11-11 Artifacts 02)', () => {
    const leaf = (key: string, depth = 0, parentKey: string | null = null): TreeItem => ({
      key, parentKey, depth, kind: 'leaf', expanded: false, title: key, mark: <span data-mark={key}>m</span>,
    });
    const flat = mount([leaf('notes'), leaf('guide')]);
    for (const key of ['notes', 'guide']) {
      // The mark's own box is the row's first box: nothing stands before it.
      expect(flat.row(key).firstElementChild?.querySelector(`[data-mark="${key}"]`)).not.toBeNull();
    }
    flat.view.unmount();
    // Beside a branch, a root leaf keeps the column as space so its mark aligns with the folder's.
    const nested = mount([{ ...items[0]!, mark: <span data-mark="docs">m</span> }, leaf('docs/guide', 1, 'docs'), leaf('readme')]);
    expect(nested.row('readme').firstElementChild?.querySelector('[data-mark="readme"]')).toBeNull();
    nested.view.unmount();
  });

  it('draws a phone tree row at the one phone list row pitch, in a tree and in a table (owner 11-11 Artifacts 02, PHONE-LISTS 1250 #03)', () => {
    const context = createSurfaceContext();
    for (const presentation of ['tree', 'table'] as const) {
      const view = mountThroughReactNativeWeb(
        <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
          <HappierTreeRow
            node={{ key: 'notes', parentKey: null, depth: 0, kind: 'leaf', expanded: false }}
            title="notes"
            presentation={presentation}
            touch
            tabStop
            theme={context.theme}
            onActivate={() => {}}
            onFocus={() => {}}
            onKeyDown={() => false}
            controlRef={() => {}}
            testID="phone-row"
          />
        </PluginUiProvider>,
      );
      const row = view.container.querySelector<HTMLElement>('[data-testid="phone-row"]')!;
      expect(Number.parseFloat(getComputedStyle(row).minHeight)).toBe(HAPPIER_COLLECTION_ROW_METRICS.height.touchCompact);
      view.unmount();
    }
  });

  it('aligns the folder mark with list-pane rows in split and stacked layouts while preserving the touch row pitch', () => {
    const context = createSurfaceContext();
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get');
    try {
      for (const stacked of [false, true]) {
        width.mockReturnValue(stacked ? 390 : 1024);
        const view = mountThroughReactNativeWeb(
          <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
            <HappierListDetailLayout
              minListWidth={260} minDetailWidth={320} preferredListRatio={0.4}
              detail={<span>Work</span>} stackedPane="list"
              list={<HappierTreeRow
                node={{ key: 'folders', parentKey: null, depth: 0, kind: 'leaf', expanded: false }}
                title="Folders" mark={<Icon name="folder" size="large" testID="folder-mark" />}
                touch={stacked} tabStop theme={context.theme}
                onActivate={() => {}} onFocus={() => {}} onKeyDown={() => false} controlRef={() => {}}
                testID="folder-row"
              />}
            />
          </PluginUiProvider>,
        );
        try {
          const row = view.container.querySelector<HTMLElement>('[data-testid="folder-row"]')!;
          const mark = view.container.querySelector<HTMLElement>('[data-testid="folder-mark"]')!;
          expect(Number.parseFloat(getComputedStyle(row).minHeight)).toBe(stacked
            ? HAPPIER_COLLECTION_ROW_METRICS.height.touchCompact
            : HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight);
          expect(Number.parseFloat(getComputedStyle(mark).width)).toBe(HAPPIER_COLLECTION_LIST_METRICS.rowGlyph);
        } finally {
          view.unmount();
        }
      }
    } finally {
      width.mockRestore();
    }
  });

  it('fills a selected row through the containing material, so on a glass sidebar the selection is a tint, not an opaque chip (owner 11-11 #13)', () => {
    const glassSelection = 'rgba(235, 230, 225, 0.1)';
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <HappierMaterialRoleProvider role="sidebar" resolveMaterialColor={() => glassSelection}>
          <HappierTreeRow
            node={{ key: 'worktree', parentKey: null, depth: 0, kind: 'leaf', expanded: false }}
            title="worktree"
            selected
            tabStop
            theme={context.theme}
            onActivate={() => {}}
            onFocus={() => {}}
            onKeyDown={() => false}
            controlRef={() => {}}
            testID="selected-row"
          />
        </HappierMaterialRoleProvider>
      </PluginUiProvider>,
    );
    const probe = document.createElement('div');
    probe.style.backgroundColor = glassSelection;
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const row = view.container.querySelector<HTMLElement>('[data-testid="selected-row"]')!;
    expect(getComputedStyle(row).backgroundColor).toBe(expected);
    view.unmount();
  });

  it('keeps compound leading, selection, title accessory and row actions inside the shared row anatomy', async () => {
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={hostApi} context={context}>
        <HappierTreeRow
          node={{ key: 'changed.ts', parentKey: null, depth: 0, kind: 'leaf', expanded: false }}
          title="changed.ts"
          mark={<span data-leading>file</span>}
          selection={<span data-selection>selected</span>}
          selectionMark={<span data-selection-mark>M</span>}
          titleAccessory={<span data-title-accessory>3</span>}
          renderActions={() => <span data-row-actions>actions</span>}
          tabStop
          theme={context.theme}
          onActivate={() => {}}
          onFocus={() => {}}
          onKeyDown={() => false}
          controlRef={() => {}}
          testID="shared-row"
        />
      </PluginUiProvider>,
    );
    const row = view.container.querySelector<HTMLElement>('[data-testid="shared-row"]')!;
    expect(row.querySelector('[data-leading]')).not.toBeNull();
    expect(row.querySelector('[data-selection]')).not.toBeNull();
    expect(row.querySelector('[data-selection-mark]')).not.toBeNull();
    expect(row.querySelector('[data-title-accessory]')).not.toBeNull();
    expect(row.querySelector('[data-row-actions]')).toBeNull();
    await act(async () => row.focus());
    expect(row.querySelector('[data-row-actions]')).not.toBeNull();
    view.unmount();
  });

  it('keeps the row actions under a mouse that moves from the row onto them, until it leaves the row', async () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <HappierTreeRow
          node={{ key: 'hover.ts', parentKey: null, depth: 0, kind: 'leaf', expanded: false }}
          title="hover.ts"
          renderActions={() => <HappierPressable testID="row-more" onPress={() => {}}>{null}</HappierPressable>}
          tabStop
          theme={context.theme}
          onActivate={() => {}}
          onFocus={() => {}}
          onKeyDown={() => false}
          controlRef={() => {}}
          testID="hover-row"
        />
      </PluginUiProvider>,
    );
    // What a browser sends as the mouse crosses from one element to the next.
    const moveMouse = (from: Element, to: Element) => act(async () => {
      const chain = (element: Element) => { const all: Element[] = []; for (let at: Element | null = element; at; at = at.parentElement) all.push(at); return all; };
      const send = (target: Element, name: string, other: Element, bubbles: boolean) => {
        for (const family of ['pointer', 'mouse']) {
          const event = new MouseEvent(family + name, { bubbles, cancelable: bubbles, relatedTarget: other });
          if (family === 'pointer') Object.defineProperty(event, 'pointerType', { value: 'mouse' });
          target.dispatchEvent(event);
        }
      };
      send(from, 'out', to, true);
      for (const left of chain(from).filter(element => !element.contains(to))) send(left, 'leave', to, false);
      send(to, 'over', from, true);
      for (const entered of chain(to).filter(element => !element.contains(from)).reverse()) send(entered, 'enter', from, false);
    });
    const row = view.container.querySelector<HTMLElement>('[data-testid="hover-row"]')!;
    const more = () => row.querySelector<HTMLElement>('[data-testid="row-more"]');
    expect(more()).toBeNull();
    await moveMouse(document.body, row);
    expect(more()).not.toBeNull();
    const button = more()!;
    await moveMouse(row, button);
    expect(more()).toBe(button);
    await moveMouse(button, document.body);
    expect(more()).toBeNull();
    view.unmount();
  });

  it('opens the same row actions from a right-click as a long press does, and keeps the browser menu away', async () => {
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    const opened: boolean[] = [];
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={hostApi} context={context}>
        <HappierTreeRow
          node={{ key: 'menu.ts', parentKey: null, depth: 0, kind: 'leaf', expanded: false }}
          title="menu.ts"
          renderActions={(control) => {
            opened.push(control.open);
            return <span data-row-actions>{control.open ? 'open' : 'closed'}</span>;
          }}
          tabStop
          theme={context.theme}
          onActivate={() => {}}
          onFocus={() => {}}
          onKeyDown={() => false}
          controlRef={() => {}}
          testID="menu-row"
        />
      </PluginUiProvider>,
    );
    const row = view.container.querySelector<HTMLElement>('[data-testid="menu-row"]')!;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    await act(async () => { row.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(row.querySelector('[data-row-actions]')?.textContent).toBe('open');
    view.unmount();
  });

  it('keeps inline controls in the row without activating or disclosing it, then returns focus to the row', async () => {
    const { view, row, activated, expanded, finishEdit } = mount(items, undefined, item => item.key === 'docs' ? (
      <input aria-label="Folder name" defaultValue="docs" autoFocus />
    ) : false);
    const input = view.container.querySelector<HTMLInputElement>('input')!;
    expect(input).not.toBeNull();
    expect(row('docs').contains(input)).toBe(true);
    expect(row('src').textContent).toContain('src');
    await act(async () => {
      input.focus();
      input.click();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(activated).toEqual([]);
    expect(expanded).toEqual([]);
    await finishEdit();
    expect(document.activeElement).toBe(row('docs'));
    view.unmount();
  });
  it('draws each row once inside the host an author surrounds it with, keeping the tree item semantics', async () => {
    const { view, row, activated } = mount(items, (item, element) => (
      <div data-host={item.key}>{element}</div>
    ));
    const hosts = [...view.container.querySelectorAll<HTMLElement>('[data-host]')];
    expect(hosts.map((host) => host.dataset.host)).toEqual(
      items.map((item) => item.key),
    );
    expect(hosts[1]?.contains(row('docs/guide'))).toBe(true);
    expect(view.container.querySelectorAll('[role="treeitem"]')).toHaveLength(
      items.length,
    );
    await act(async () => {
      row('docs/guide').click();
    });
    expect(activated).toEqual(['docs/guide']);
    view.unmount();
  });

  it('keeps a disabled branch from disclosing through its nested control', async () => {
    const { view, row, expanded, activated } = mount(
      items.map((item) => ({ ...item, disabled: true })),
    );
    const chevron = view.container.querySelector<HTMLElement>(
      '[data-testid="files:disclosure:src"]',
    )!;
    await act(async () => {
      chevron.click();
      row('src').click();
      row('src').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(expanded).toEqual([]);
    expect(activated).toEqual([]);
    expect(chevron.getAttribute('aria-disabled')).toBe('true');
    view.unmount();
  });

  it('names a tree of tree items with their level and branch state', () => {
    const { view, row } = mount();
    const tree = view.container.querySelector('[role="tree"]');
    expect(tree?.getAttribute('aria-label')).toBe('Files');
    expect(row('docs').getAttribute('role')).toBe('treeitem');
    expect(row('docs').getAttribute('aria-level')).toBe('1');
    expect(row('docs').getAttribute('aria-expanded')).toBe('true');
    expect(row('docs').getAttribute('aria-selected')).toBe('false');
    expect(row('docs').hasAttribute('aria-pressed')).toBe(false);
    expect(row('docs/guide').getAttribute('aria-level')).toBe('2');
    expect(row('docs/guide').hasAttribute('aria-expanded')).toBe(false);
    expect(row('src').getAttribute('aria-expanded')).toBe('false');
    // One roving tab stop.
    expect([
      ...view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ]).toEqual([row('docs')]);
    view.unmount();
  });

  it('keeps a visible empty-folder row out of keyboard focus', () => {
    const empty = { ...items[1]!, key: 'docs/empty', title: 'Empty', disabled: true };
    const { view, row } = mount([items[0]!, empty, items[2]!]);
    try {
      const folder = row('docs');
      const next = row('src');
      const press = (key: string) => act(() => document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      ));
      expect(row(empty.key).textContent).toContain('Empty');
      act(() => folder.focus());
      press('ArrowRight');
      expect(document.activeElement).toBe(folder);
      expect(folder.tabIndex).toBe(0);
      press('ArrowDown');
      expect(document.activeElement).toBe(next);
      expect(next.tabIndex).toBe(0);
      press('ArrowUp');
      expect(document.activeElement).toBe(folder);
    } finally {
      view.unmount();
    }
  });

  it('keeps disclosure separate from activation', async () => {
    const { view, row, expanded, activated } = mount();
    const chevron = view.container.querySelector<HTMLElement>(
      '[data-testid="files:disclosure:src"]',
    )!;
    expect(chevron.getAttribute('aria-label')).toBe('Expand src');
    await act(async () => {
      chevron.click();
    });
    expect(expanded).toEqual([['src', true]]);
    expect(activated).toEqual([]);
    await act(async () => {
      row('docs/guide').click();
    });
    expect(activated).toEqual(['docs/guide']);
    expect(expanded).toEqual([['src', true]]);
    view.unmount();
  });

  it('discloses with the arrow keys through the shared tree keyboard', async () => {
    const { view, row, expanded, activated } = mount();
    await act(async () => {
      row('src').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(expanded).toEqual([['src', true]]);
    await act(async () => {
      row('docs').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
    });
    expect(expanded).toEqual([
      ['src', true],
      ['docs', false],
    ]);
    await act(async () => {
      row('docs/guide').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    expect(activated).toEqual(['docs/guide']);
    view.unmount();
  });
});
