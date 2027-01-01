import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

afterEach(() => {
  standardCleanup();
});

// A named glyph without a size: the row sizes it (`resizeItemIconForDensity`).
function Glyph(props: Readonly<{ name: string; size?: number }>) {
  return React.createElement('Glyph', {
    testID: 'row-glyph',
    size: props.size,
  });
}

async function glyphSize(inColumn: boolean): Promise<number | undefined> {
  const { Item } = await import('./Item');
  const { HappierCollectionListRowScope } =
    await import('@happier-dev/plugin-ui/presentation');
  const row = (
    <Item
      title="Sessions"
      icon={<Glyph name="chat" />}
      density="compact"
      showChevron={false}
    />
  );
  const screen = await renderScreen(
    inColumn ? (
      <HappierCollectionListRowScope>{row}</HappierCollectionListRowScope>
    ) : (
      row
    ),
  );
  return screen.findByTestId('row-glyph')?.props.size;
}

describe('Item glyph in a navigation column', () => {
  // Owner 2026-12-10: every sidebar row glyph stands at the column's own size, whichever list or group draws the row.
  it('draws a compact column row at the column glyph and leaves compact rows elsewhere at the density glyph', async () => {
    const { HAPPIER_COLLECTION_LIST_METRICS } =
      await import('@happier-dev/plugin-ui/presentation');
    const { ITEM_ICON_GLYPH_SIZE } = await import('./itemDensityMetrics');
    expect(await glyphSize(true)).toBe(
      HAPPIER_COLLECTION_LIST_METRICS.rowGlyph,
    );
    expect(await glyphSize(false)).toBe(ITEM_ICON_GLYPH_SIZE.compact);
    expect(HAPPIER_COLLECTION_LIST_METRICS.rowGlyph).not.toBe(
      ITEM_ICON_GLYPH_SIZE.compact,
    );
  });
});

/** A row in or outside a side pane: its glyph's size, how its box holds the mark, and where the title starts. */
async function lead(input: Readonly<{ pane: boolean; mark: 'glyph' | 'avatar'; density?: 'compact'; page?: boolean }>) {
  const { Item } = await import('./Item');
  const { ListPresentationProvider, SidePaneBodyProvider } = await import('./listPresentation');
  const { StyleSheet, View } = await import('react-native');
  const row = (
    <Item
      title="Compare delivery prices"
      density={input.density}
      showChevron={false}
      {...(input.mark === 'glyph'
        ? { icon: <Glyph name="tree-structure" /> }
        : { leftElement: <View testID="row-glyph" style={{ width: 24, height: 24 }} /> })}
    />
  );
  const placed = input.page === false ? row : <ListPresentationProvider value="page">{row}</ListPresentationProvider>;
  const screen = await renderScreen(input.pane ? <SidePaneBodyProvider>{placed}</SidePaneBodyProvider> : placed);
  const mark = screen.findByTestId('row-glyph')!;
  let box = mark.parent;
  while (box && typeof StyleSheet.flatten(box.props?.style)?.marginRight !== 'number') box = box.parent;
  const style = StyleSheet.flatten(box!.props.style);
  const width = typeof style.width === 'number' ? style.width : style.minWidth;
  return { size: mark.props.size, align: style.alignItems, titleStart: width + (style.marginLeft ?? 0) + style.marginRight };
}

describe('Item glyph in a side pane', () => {
  it('draws every row glyph at one size from the text edge and keeps one title edge beside avatars', async () => {
    const { SIDE_PANE_ROW_GLYPH_PX } = await import('./listPresentation');
    const page = await lead({ pane: true, mark: 'glyph' });
    const list = await lead({ pane: true, mark: 'glyph', density: 'compact', page: false });
    const avatar = await lead({ pane: true, mark: 'avatar' });
    expect(page).toEqual({ size: SIDE_PANE_ROW_GLYPH_PX, align: 'flex-start', titleStart: avatar.titleStart });
    expect(list).toEqual(page);
    // An avatar stays centred on the glyph column.
    expect(avatar.align).toBe('center');
  });

  it('leaves rows outside a side pane as they are', async () => {
    const { PAGE_LIST_METRICS } = await import('./pageListMetrics');
    const { ITEM_ICON_GLYPH_SIZE } = await import('./itemDensityMetrics');
    expect(await lead({ pane: false, mark: 'glyph' })).toMatchObject({ size: PAGE_LIST_METRICS.rowIconGlyphPx, align: 'center' });
    expect(await lead({ pane: false, mark: 'glyph', density: 'compact', page: false }))
      .toMatchObject({ size: ITEM_ICON_GLYPH_SIZE.compact, align: 'center' });
  });
});
