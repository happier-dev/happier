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
