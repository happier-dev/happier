// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import {
  Collection,
  CollectionToolbar,
  Item,
  ItemGroup,
  useHappierCollection,
  type CollectionAnatomy,
} from '@happier-dev/plugin-ui';
import {
  HAPPIER_COLLECTION_LIST_METRICS,
  HAPPIER_PAGE_METRICS,
} from '@happier-dev/plugin-ui/presentation';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import {
  PluginPageColumnEdges,
  pluginPageContentFrameStyle,
} from './PluginPageIdentityHeader';
import { pluginPageToolbarFolds } from './pluginPageColumn';

vi.mock('react-native', async () =>
  (
    await import('@/dev/testkit/render/measureWebLayout')
  ).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

installWebLayoutBridge();

/**
 * The plugin page column (an App page, a Details tab) is one owner, `PluginPageColumnEdges` with its frame. UISYS-RHYTHM
 * (8bdbcaed361, UI SYSTEM ruling 12-02): the boxes a plugin composes (a Collection's toolbar, its rows' hover and
 * selection fills) stand on the row inset (8) from the pane edge, and text on the content inset (20). The anatomy that
 * insets itself (section titles at 20, sheets at 16) keeps its edges. On cut 76b Triage's text stood at 28, fills at 16.
 */
type Entry = Readonly<{
  key: string;
  group: string;
  title: string;
  where: string;
}>;
const entries: readonly Entry[] = [
  {
    key: 'approval',
    group: 'todo',
    title: 'Approval sheet loses the wrapped content',
    where: 'Happier tasks · To do',
  },
  {
    key: 'release',
    group: 'todo',
    title: 'Draft the 0.3 release notes for Machines',
    where: 'Happier tasks · To do',
  },
];
const keyOf = (item: Entry) => item.key;
const anatomy: CollectionAnatomy<Entry> = {
  glyph: (item) => (
    <View testID={`mark:${item.key}`} style={{ width: 16, height: 16 }} />
  ),
  title: (item) => item.title,
  accessibilityLabel: (item) => item.title,
  where: (item) => item.where,
  columnTitles: { title: 'Task', where: 'Where' },
  testID: keyOf,
};
const groups = {
  groupOf: (item: Entry) => item.group,
  axis: [{ key: 'todo', title: 'To do' }],
};

function TasksPage() {
  const model = useHappierCollection({
    items: entries,
    keyOf,
    groups,
    window: { kind: 'complete' },
    openKey: null,
    onOpenChange: () => {},
  });
  return (
    <Collection
      model={model}
      anatomy={anatomy}
      accessibilityLabel="Tasks"
      presentation="table"
      detail="none"
      minListWidth={320}
      minDetailWidth={320}
      preferredListRatio={0.5}
      header={(slots) => <CollectionToolbar slots={slots} testID="toolbar" />}
      testID="collection"
      listTestID="collection-list"
    />
  );
}

function SettingsPage() {
  return (
    <ItemGroup title="Sources" description="Where this plugin reads from.">
      <Item
        title="GitHub"
        subtitle="Pull requests and issues"
        testID="source-row"
      />
    </ItemGroup>
  );
}

async function renderInPluginPage(
  page: React.ReactNode,
  width: number,
  texts: readonly string[],
) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <View style={{ width, height: 800 }}>
        <View testID="pane" style={pluginPageContentFrameStyle}>
          <PluginPageColumnEdges>
            <CorePluginUiPresentationScope>
              {page}
            </CorePluginUiPresentationScope>
          </PluginPageColumnEdges>
        </View>
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width, height: 900 },
    texts: [...texts],
    settle: (replay) => act(replay),
  });
  return {
    layout,
    dispose: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

const fillEdge = HAPPIER_COLLECTION_LIST_METRICS.rowInset;
const textEdge = HAPPIER_COLLECTION_LIST_METRICS.contentInset;

it.each([1440, 390])(
  "stands a Collection page's toolbar and row fills on the row inset and its text on the content inset at %i px",
  async (width) => {
    const { layout, dispose } = await renderInPluginPage(<TasksPage />, width, [
      'To do',
      'Approval sheet loses the wrapped content',
    ]);
    try {
      const pane = layout.rect('pane').left;
      expect
        .soft(layout.rect('toolbar').left - pane, 'toolbar')
        .toBeCloseTo(fillEdge, 0);
      expect
        .soft(layout.rect('approval').left - pane, 'row fill')
        .toBeCloseTo(fillEdge, 0);
      expect
        .soft(layout.textRects('To do')[0]!.left - pane, 'group heading')
        .toBeCloseTo(textEdge, 0);
      if (width === 1440)
        expect
          .soft(layout.rect('mark:approval').left - pane, 'row glyph')
          .toBeCloseTo(textEdge, 0);
    } finally {
      await dispose();
    }
  },
);

it("keeps a plugin page's own sections on the page edges: titles on the text edge, sheets on the sheet edge", async () => {
  const { layout, dispose } = await renderInPluginPage(<SettingsPage />, 1440, [
    'Sources',
  ]);
  try {
    const pane = layout.rect('pane').left;
    expect
      .soft(layout.textRects('Sources')[0]!.left - pane, 'section title')
      .toBeCloseTo(HAPPIER_PAGE_METRICS.pageTextInsetPx, 0);
    expect
      .soft(layout.rect('source-row').left - pane, 'sheet row')
      .toBeGreaterThanOrEqual(HAPPIER_PAGE_METRICS.sheetInsetPx - 1);
  } finally {
    await dispose();
  }
});

function FoldPage() {
    const model = useHappierCollection({ items: entries, keyOf, groups, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <Collection model={model} anatomy={anatomy} accessibilityLabel="Tasks" title="Tasks" presentation="table" detail="none"
        minListWidth={320} minDetailWidth={320} preferredListRatio={0.5}
        search={{ label: 'Search tasks', testID: 'fold-search', value: '', onValueChange: () => {} }}
        header={(slots) => <CollectionToolbar slots={slots} testID="toolbar"
            primary={{ label: 'New task', onPress: () => {} }} />}
        testID="collection" listTestID="collection-list" />;
}

/**
 * The cold entry skeleton reserves the folded toolbar's search row from `pluginPageToolbarFolds` before the Collection
 * mounts (r9 P3 #3: it still subtracted the old 16 gutter). At the shared 900 px fold, a main region one pixel either
 * side of the column gutter must fold the mounted Collection exactly as that verdict says.
 */
it('folds the mounted Collection toolbar exactly where the plugin page column says the skeleton folds', async () => {
    const toolbarHeight = async (width: number) => {
        const { layout, dispose } = await renderInPluginPage(<FoldPage />, width, []);
        try {
            return layout.rect('toolbar').height;
        } finally {
            await dispose();
        }
    };
    const wide = await toolbarHeight(1200);
    const boundary = HAPPIER_PAGE_METRICS.toolbarFoldBelowWidthPx + 2 * pluginPageContentFrameStyle.paddingHorizontal;
    for (const width of [boundary - 1, boundary]) {
        const folded = (await toolbarHeight(width)) > wide;
        expect.soft(folded, `main region ${width}`).toBe(pluginPageToolbarFolds(width));
    }
    expect(pluginPageToolbarFolds(boundary - 1)).toBe(true);
    expect(pluginPageToolbarFolds(boundary)).toBe(false);
});
