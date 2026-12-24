// @vitest-environment jsdom

import * as React from 'react';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import {
  Collection,
  CollectionToolbar,
  IconButton,
  useHappierCollection,
  type CollectionAnatomy,
} from '@happier-dev/plugin-ui';
import {
  HAPPIER_COLLECTION_LIST_METRICS,
  HAPPIER_COLLECTION_ROW_METRICS,
  HAPPIER_PAGE_METRICS,
} from '@happier-dev/plugin-ui/presentation';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';
import { CoreCollectionScope } from './CoreCollectionScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

installWebLayoutBridge();

/**
 * Triage polish round 2 (owner 2026-12-01, lab polish-1130 D12/D16/D20 and its "Round 2 · rhythm"): a Collection's rows
 * keep their fill on the column's gutter and their content on its text edge (fill 8, text 20, so 12 inside the fill);
 * the table's group headings and its first header label stand on that edge with the glyphs; the title follows a 20 box
 * and a 6 gap; table rows take the shared one-line pitch and two-line list rows the two-line pitch; group headings sit
 * 16 above and 4 below; a group's summary follows its count; empty cells are blank; a list parts its rows by space.
 */
type Entry = Readonly<{
  key: string;
  group: string;
  title: string;
  where: string | null;
  age: string | null;
}>;
const entries: readonly Entry[] = [
  {
    key: 'pinned-1',
    group: 'pinned',
    title: 'Subagent screen shows a blank area',
    where: 'happier-dev/happier',
    age: null,
  },
  {
    key: 'pinned-2',
    group: 'pinned',
    title: 'Retry reconnect with backoff',
    where: 'happier-dev/happier',
    age: null,
  },
  {
    key: 'needs-1',
    group: 'needs',
    title: 'Command injection in lodash',
    where: null,
    age: '5w',
  },
];
const keyOf = (item: Entry) => item.key;
const anatomy: CollectionAnatomy<Entry> = {
  glyph: (item) => (
    <View testID={`mark:${item.key}`} style={{ width: 16, height: 16 }} />
  ),
  // A row whose glyph is its control (a task's status): the button is wider than the glyph's column.
  leadingControl: (item) => item.key !== 'needs-1' ? null : (
    <IconButton accessibilityLabel="Change status" onPress={() => {}}
      icon={<View testID={`mark:${item.key}`} style={{ width: 16, height: 16 }} />} />
  ),
  title: (item) => item.title,
  accessibilityLabel: (item) => item.title,
  where: (item) => item.where,
  age: (item) => item.age,
  columnTitles: { title: 'Entry', where: 'Where', age: 'Age' },
  testID: keyOf,
};
const groups = {
  groupOf: (item: Entry) => item.group,
  axis: [
    { key: 'pinned', title: 'Pinned' },
    { key: 'needs', title: 'Needs you', description: 'You act next' },
  ],
};
const textEdge =
  HAPPIER_COLLECTION_LIST_METRICS.contentInset -
  HAPPIER_COLLECTION_LIST_METRICS.rowInset;
const titleEdge =
  textEdge +
  HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox +
  HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap;

function TriageShapedCollection({ openKey }: { openKey: string | null }) {
  const model = useHappierCollection({
    items: entries,
    keyOf,
    groups,
    window: { kind: 'complete' },
    openKey,
    onOpenChange: () => {},
  });
  return (
    <CoreCollectionScope>
      <Collection
        model={model}
        anatomy={anatomy}
        accessibilityLabel="Entries"
        presentation="table"
        {...(openKey === null
          ? { detail: 'none' as const }
          : {
              detail: 'auto' as const,
              renderDetail: () => <View style={{ flex: 1 }} />,
            })}
        minListWidth={380}
        minDetailWidth={380}
        preferredListRatio={0.4}
        // As Triage mounts it: row actions behind ⋯ and a toolbar header (the list once stood its content on the
        // toolbar's box edge under a fine pointer, f38ede5281d; D16 puts it on the text edge inside the fill).
        useRowActions={() => ({ secondaryActions: [{ id: 'pin', label: 'Pin' }], onSecondaryAction: () => {},
          secondaryActionAccessibilityLabel: 'Entry actions' })}
        header={(slots) => <CollectionToolbar slots={slots} testID="toolbar" />}
        testID="collection"
        listTestID="collection-list"
      />
    </CoreCollectionScope>
  );
}

async function renderMeasured(
  openKey: string | null,
  width: number,
  texts: readonly string[],
  textBaselines?: readonly string[],
) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  // A fine pointer, as on the desktop the lab frames draw.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: fine)' || query === '(hover: hover)',
    addEventListener() {}, removeEventListener() {},
  }));
  await act(async () =>
    root.render(
      <View style={{ width, height: 800 }}>
        <TriageShapedCollection openKey={openKey} />
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width, height: 900 },
    texts: [...texts],
    ...(textBaselines === undefined ? {} : { textBaselines }),
    settle: (replay) => act(replay),
  });
  return {
    host,
    layout,
    dispose: async () => {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    },
  };
}

it('gives table titles and text cells one baseline without moving the row mark', async () => {
  const [title, where] = ['Retry reconnect with backoff', 'happier-dev/happier'] as const;
  const faces = document.createElement('style');
  faces.textContent = ['Regular', 'Medium'].map((weight) => {
    const data = readFileSync(`sources/assets/fonts/Inter-${weight}.ttf`).toString('base64');
    return `@font-face{font-family:Inter-${weight};src:url(data:font/ttf;base64,${data}) format("truetype")}`;
  }).join('\n');
  document.head.appendChild(faces);
  try {
    const { layout, dispose } = await renderMeasured(null, 1440, [title, where], [title, where]);
    try {
      const row = layout.rect('pinned-2');
      const mark = layout.rect('mark:pinned-2');
      const titleBox = layout.textRects(title)[0]!;
      const whereBox = layout.textRects(where).find((cell) => cell.top >= row.top && cell.bottom <= row.bottom)!;
      expect(titleBox.textBaseline).toBeGreaterThan(row.top);
      expect(whereBox.textBaseline).toBeCloseTo(titleBox.textBaseline!, 1);
      expect(mark.top + mark.height / 2).toBeCloseTo(row.top + row.height / 2, 1);
    } finally {
      await dispose();
    }
  } finally {
    faces.remove();
  }
});

it('stands the table headings, first header label and glyphs on the text edge, on the shared row and heading rhythm', async () => {
  const texts = [
    'Pinned',
    'Needs you',
    '· You act next',
    'Entry',
    'Subagent screen shows a blank area',
  ];
  const { host, layout, dispose } = await renderMeasured(null, 1200, texts);
  try {
    const edge = layout.rect('collection').left;
    const at = (text: string) => {
      const rect = layout.textRects(text)[0];
      if (rect === undefined) throw new Error(`no text: ${text}`);
      return rect;
    };
    expect
      .soft(layout.rect('pinned-1').left - edge, 'row fill on the gutter')
      .toBeCloseTo(0, 0);
    expect
      .soft(layout.rect('mark:pinned-1').left - edge, 'glyph')
      .toBeCloseTo(textEdge, 0);
    expect
      .soft(Math.abs(layout.rect('mark:needs-1').left - layout.rect('mark:pinned-1').left), 'a control\'s glyph')
      .toBeLessThanOrEqual(1);
    expect
      .soft(at('Pinned').left - edge, 'group heading')
      .toBeCloseTo(textEdge, 0);
    expect
      .soft(at('Entry').left - edge, 'first header label')
      .toBeCloseTo(textEdge, 0);
    expect
      .soft(at('Subagent screen shows a blank area').left - edge, 'title')
      .toBeCloseTo(titleEdge, 0);
    expect
      .soft(layout.rect('pinned-1').height, 'table row')
      .toBe(HAPPIER_COLLECTION_ROW_METRICS.height.compact);
    // The heading's label line: the shared heading rhythm above it (after the group before) and below it.
    expect
      .soft(
        at('Needs you').top - layout.rect('pinned-2').bottom,
        'above a heading',
      )
      .toBeCloseTo(HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx, 0);
    expect
      .soft(
        layout.rect('needs-1').top - at('Needs you').bottom,
        'below a heading',
      )
      .toBeCloseTo(HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx, 0);
    // The summary follows the count, on the heading's own line; it is not pushed to the band's far end.
    expect
      .soft(
        at('· You act next').left - at('Needs you').right,
        'summary after the count',
      )
      .toBeLessThan(48);
    expect.soft(at('· You act next').top, 'summary on the heading line').toBeLessThan(at('Needs you').bottom);
    expect.soft(at('· You act next').bottom).toBeGreaterThan(at('Needs you').top);
    // Empty cells (a pinned row's Age, a row without Where) are blank.
    expect
      .soft(host.querySelector('[data-testid="collection-list"]')!.textContent)
      .not.toContain('—');
  } finally {
    await dispose();
  }
});

it('draws two-line list rows on the two-line pitch, content on the text edge inside the gutter fill, parted by space', async () => {
  const texts = ['Pinned', 'Subagent screen shows a blank area'];
  const { host, layout, dispose } = await renderMeasured(
    'pinned-2',
    1100,
    texts,
  );
  try {
    const edge = layout.rect('collection-list').left;
    expect
      .soft(layout.rect('pinned-1').left - edge, 'row fill on the gutter')
      .toBeCloseTo(0, 0);
    expect
      .soft(layout.rect('pinned-1').right, 'row fill to the gutter')
      .toBeCloseTo(layout.rect('collection-list').right, 0);
    expect
      .soft(layout.rect('mark:pinned-1').left - edge, 'glyph')
      .toBeCloseTo(textEdge, 0);
    expect
      .soft(Math.abs(layout.rect('mark:needs-1').left - layout.rect('mark:pinned-1').left), 'a control\'s glyph')
      .toBeLessThanOrEqual(1);
    expect
      .soft(layout.textRects('Pinned')[0]!.left - edge, 'group heading')
      .toBeCloseTo(textEdge, 0);
    expect
      .soft(
        layout.textRects('Subagent screen shows a blank area')[0]!.left - edge,
        'title',
      )
      .toBeCloseTo(titleEdge, 0);
    expect
      .soft(layout.rect('pinned-1').height, 'two-line row')
      .toBe(HAPPIER_COLLECTION_ROW_METRICS.height.comfortable);
    expect
      .soft(
        host.querySelectorAll('[data-testid="happier-list-row-rule"]'),
        'no rules between rows',
      )
      .toHaveLength(0);
  } finally {
    await dispose();
  }
});
