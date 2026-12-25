// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import {
  Collection,
  CollectionCellText,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui';
import { useHappierCollection } from '@happier-dev/plugin-ui/presentation';

import {
  installWebLayoutBridge,
  measureWebLayout,
  type WebLayoutMeasurement,
} from '@/dev/testkit/render/measureWebLayout';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CoreCollectionScope } from './CoreCollectionScope';

vi.mock('react-native', async () =>
  (
    await import('@/dev/testkit/render/measureWebLayout')
  ).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () =>
  (
    await import('@/dev/testkit/mocks/reanimated')
  ).createReanimatedWebHostsMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

installWebLayoutBridge();

/**
 * A table's header and every row share one column geometry (VISUAL-REVIEW-STORAGE-1214 P2-5): on Account Storage the
 * "Artifact" row's Kind stood 36 px left of the "Document" row's and 44 px left of the "Kind" header, and a row moved
 * sideways when its name settled. Mounted as Storage mounts it: a page-scrolled multi-select table in a headerless sheet,
 * every row's "…" at rest, names cut at their end with a quiet suffix, a row with no actions of its own (an Artifact
 * whose header is unread: its "…" holds only the selection's Select), and a row whose actions arrive with its name.
 */
type Entry = Readonly<{
  key: string;
  title: string;
  pending: boolean;
  kind: string;
  changed: string;
  size: string;
  /** The row's own actions (Storage offers them once the item's header is read). */
  actions: boolean;
  /** One of the row's actions is running. */
  busy?: boolean;
}>;

const FIELDS: readonly CollectionField<Entry>[] = [
  {
    key: 'kind',
    title: 'Kind',
    minWidth: 110,
    priority: 1,
    render: (item) => (
      <View testID={`cell:${item.key}:kind`} style={{ alignSelf: 'stretch' }}>
        <Text numberOfLines={1}>{item.kind}</Text>
      </View>
    ),
  },
  {
    key: 'changed',
    title: 'Changed',
    minWidth: 90,
    priority: 2,
    render: (item) => (
      <View
        testID={`cell:${item.key}:changed`}
        style={{ alignSelf: 'stretch' }}
      >
        <Text numberOfLines={1}>{item.changed}</Text>
      </View>
    ),
  },
  {
    key: 'size',
    title: 'Size',
    minWidth: 170,
    priority: 3,
    align: 'end',
    render: (item) => (
      <View
        testID={`cell:${item.key}:size`}
        style={{ alignSelf: 'stretch', alignItems: 'flex-end' }}
      >
        <Text numberOfLines={1}>{item.size}</Text>
      </View>
    ),
  },
];
const FIELD_KEYS = ['kind', 'changed', 'size'] as const;

const anatomy: CollectionAnatomy<Entry> = {
  glyph: () => <View style={{ width: 16, height: 16 }} />,
  title: (item) => item.title,
  titlePending: (item) => item.pending,
  titleTruncates: true,
  titleSuffix: () => 'Artifacts',
  fields: FIELDS,
  accessibilityLabel: (item) => item.title,
  testID: (item) => `row:${item.key}`,
  columnTitles: { title: 'Name' },
};

function useRowActions(item: Entry) {
  if (!item.actions) return {};
  return {
    busy: item.busy === true,
    secondaryActions: [{ id: 'delete', label: 'Delete' }],
    onSecondaryAction: () => {},
    secondaryActionAccessibilityLabel: 'Item actions',
  };
}

function StorageShapedTable({ items }: Readonly<{ items: readonly Entry[] }>) {
  const model = useHappierCollection<Entry>({
    items,
    keyOf: (item) => item.key,
    selection: 'multiple',
    openKey: null,
    onOpenChange: () => {},
  });
  return (
    <ItemGroup header="none">
      <CoreCollectionScope>
        <Collection<Entry>
          testID="table"
          model={model}
          selection={{ multiple: { store: model.selectionStore! } }}
          anatomy={anatomy}
          useRowActions={useRowActions}
          rowActionsAtRest
          accessibilityLabel="Biggest items"
          presentation="table"
          detail="none"
          scroll="page"
          minListWidth={560}
          minDetailWidth={560}
          preferredListRatio={1}
        />
      </CoreCollectionScope>
    </ItemGroup>
  );
}

const SHORT: Entry = {
  key: 'short',
  title: 'Artifact',
  pending: false,
  kind: 'Artifact',
  changed: 'Dec 14',
  size: '564 B',
  actions: false,
};
const LONG: Entry = {
  key: 'long',
  title: 'QA1213 Delete Replay',
  pending: false,
  kind: 'Document',
  changed: 'Dec 13',
  size: '485 B',
  actions: true,
};
const ARRIVING: Entry = {
  key: 'arriving',
  title: 'Artifact',
  pending: true,
  kind: 'Board',
  changed: 'Dec 12',
  size: '1.2 KB',
  actions: false,
};
const SETTLED: Entry = {
  ...ARRIVING,
  title: 'Quarterly planning board with a long name',
  pending: false,
  actions: true,
};

function expectSharedColumns(
  layout: WebLayoutMeasurement,
  keys: readonly string[],
): void {
  const header = {
    kind: layout.textRects('Kind')[0]!,
    changed: layout.textRects('Changed')[0]!,
    size: layout.textRects('Size')[0]!,
  };
  const first = keys[0]!;
  for (const field of FIELD_KEYS) {
    const reference = layout.rect(`cell:${first}:${field}`);
    // A start-aligned label stands on its cells' start edge; the end-aligned Size label on their end edge.
    const headerEdge =
      field === 'size' ? header.size.right : header[field].left;
    const cellEdge = field === 'size' ? reference.right : reference.left;
    expect
      .soft(
        Math.abs(cellEdge - headerEdge),
        `${first} ${field} under its header`,
      )
      .toBeLessThanOrEqual(1);
    for (const key of keys.slice(1)) {
      const cell = layout.rect(`cell:${key}:${field}`);
      expect
        .soft(Math.abs(cell.left - reference.left), `${key} ${field} left`)
        .toBeLessThanOrEqual(1);
      expect
        .soft(Math.abs(cell.width - reference.width), `${key} ${field} width`)
        .toBeLessThanOrEqual(1);
    }
  }
}

it("lines every row's cells up under the header and keeps them still while a name settles", async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: fine)' || query === '(hover: hover)',
    addEventListener() {},
    removeEventListener() {},
  }));
  const texts = ['Kind', 'Changed', 'Size'];
  const render = (items: readonly Entry[]) =>
    act(async () =>
      root.render(
        <View style={{ width: 960, height: 800 }}>
          <StorageShapedTable items={items} />
        </View>,
      ),
    );
  try {
    // No row has actions of its own yet (Storage while its names are refused): each "…" holds only Select.
    await render([SHORT, ARRIVING]);
    const unread = await measureWebLayout(host, {
      viewport: { width: 1100, height: 900 },
      texts,
      settle: (replay) => act(replay),
    });
    expectSharedColumns(unread, ['short', 'arriving']);
    await render([SHORT, LONG, ARRIVING]);
    const before = await measureWebLayout(host, {
      viewport: { width: 1100, height: 900 },
      texts,
      settle: (replay) => act(replay),
    });
    expectSharedColumns(before, ['short', 'long', 'arriving']);
    await render([SHORT, LONG, SETTLED]);
    const after = await measureWebLayout(host, {
      viewport: { width: 1100, height: 900 },
      texts,
      settle: (replay) => act(replay),
    });
    expectSharedColumns(after, ['short', 'long', 'arriving']);
    for (const field of FIELD_KEYS) {
      expect
        .soft(
          Math.abs(
            after.rect(`cell:arriving:${field}`).left -
              before.rect(`cell:arriving:${field}`).left,
          ),
          `arriving ${field} stays when its name settles`,
        )
        .toBeLessThanOrEqual(1);
    }
    await render([SHORT, { ...LONG, busy: true }, SETTLED]);
    const running = await measureWebLayout(host, {
      viewport: { width: 1100, height: 900 },
      texts,
      settle: (replay) => act(replay),
    });
    // A running delete shows its spinner without moving the row's cells.
    expectSharedColumns(running, ['short', 'long', 'arriving']);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

const LIST_ANATOMY: CollectionAnatomy<Entry> = {
  ...anatomy,
  fields: FIELDS.map((field) => ({ ...field, listColumn: true })),
};

function PresetsShapedList({ items }: Readonly<{ items: readonly Entry[] }>) {
  const model = useHappierCollection<Entry>({
    items,
    keyOf: (item) => item.key,
    openKey: null,
    onOpenChange: () => {},
  });
  return (
    <ItemGroup header="none">
      <CoreCollectionScope>
        <Collection<Entry>
          testID="list"
          model={model}
          anatomy={LIST_ANATOMY}
          useRowActions={useRowActions}
          accessibilityLabel="Presets"
          presentation="list"
          detail="none"
          scroll="page"
          minListWidth={0}
          minDetailWidth={0}
          preferredListRatio={1}
        />
      </CoreCollectionScope>
    </ItemGroup>
  );
}

it.each(['mouse', 'finger'] as const)(
  "keeps a page list's column titles over its values with a %s, whether or not a row has actions",
  async (pointer) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches:
        pointer === 'mouse'
          ? query === '(pointer: fine)' || query === '(hover: hover)'
          : query === '(pointer: coarse)' || query === '(hover: none)',
      addEventListener() {},
      removeEventListener() {},
    }));
    try {
      await act(async () =>
        root.render(
          <View style={{ width: 960, height: 800 }}>
            <PresetsShapedList items={[LONG, SHORT]} />
          </View>,
        ),
      );
      const layout = await measureWebLayout(host, {
        viewport: { width: 1100, height: 900 },
        texts: ['Kind', 'Changed', 'Size'],
        settle: (replay) => act(replay),
      });
      expectSharedColumns(layout, ['long', 'short']);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);

const PATHS = ['~/work/runtime-finish-1224/live1/first-client-portal', '~/work/runtime-finish-1224/live1/second-billing-service'];
const PATH_ANATOMY: CollectionAnatomy<string> = {
  title: (path) => `Session ${PATHS.indexOf(path)}`,
  glyph: () => null,
  accessibilityLabel: (path) => path,
  testID: (path) => `row:${path}`,
  columnTitles: { title: 'Session' },
  fields: [
    { key: 'folder', title: 'Folder', minWidth: 176, maxWidth: 260, priority: 2, render: (path) => <CollectionCellText identifier>{path}</CollectionCellText> },
    { key: 'updated', title: 'Updated', minWidth: 90, priority: 3, render: () => '3w' },
  ],
};
function PathTable() {
  const model = useHappierCollection<string>({ items: PATHS, keyOf: (path) => path, openKey: null, onOpenChange: () => {} });
  return <CoreCollectionScope>
    <Collection<string> testID="paths" model={model} anatomy={PATH_ANATOMY} accessibilityLabel="Sessions" presentation="table" detail="none"
      scroll="page" minListWidth={560} minDetailWidth={560} preferredListRatio={1} />
  </CoreCollectionScope>;
}

it('shows the end of a path inside its column: the end tells two rows apart', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<View style={{ width: 700, height: 400 }}><PathTable /></View>));
    const ends = ['/first-client-portal', '/second-billing-service'];
    const layout = await measureWebLayout(host, {
      viewport: { width: 800, height: 500 }, texts: ['Folder', 'Updated', ...ends], settle: (replay) => act(replay),
    });
    const [folder, updated] = [layout.textRects('Folder')[0]!, layout.textRects('Updated')[0]!];
    for (const end of ends) {
      const rect = layout.textRects(end)[0]!;
      expect.soft(rect.left, end).toBeGreaterThanOrEqual(folder.left);
      expect.soft(rect.right, end).toBeLessThanOrEqual(updated.left);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
