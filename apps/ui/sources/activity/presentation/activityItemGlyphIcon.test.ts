import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/components/ui/icons/Icon');
vi.unmock('@/components/ui/icons/iconRegistry.generated');

const { readIconSvgMarkup } =
  await import('@/components/ui/icons/iconSvgMarkup');
const { getIconFamily, setIconFamily } =
  await import('@/components/ui/icons/iconFamily');
const { ACTIVITY_ITEM_GLYPH_ICON } = await import('./activityItemGlyphIcon');

const initialFamily = getIconFamily();
afterEach(() => setIconFamily(initialFamily));

describe('ACTIVITY_ITEM_GLYPH_ICON', () => {
  it('ships the notch glyph of every item kind as the native template asset the island and widgets draw', () => {
    setIconFamily('phosphor');
    for (const [glyph, icon] of Object.entries(ACTIVITY_ITEM_GLYPH_ICON)) {
      const asset = readFileSync(
        new URL(
          `../../../widgets/native/assets/item-glyph-${glyph}.svg`,
          import.meta.url,
        ),
        'utf8',
      );
      expect(asset.trim(), glyph).toBe(readIconSvgMarkup(icon));
    }
  });
});
