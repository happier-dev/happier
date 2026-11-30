import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

vi.unmock('@/components/ui/icons/Icon');
vi.unmock('../../components/ui/icons/iconRegistry.generated');
vi.unmock('../../components/ui/icons/iconRegistryHuge.generated');

const { readIconSvgMarkup } = await import('@/components/ui/icons/iconSvgMarkup');
const { preloadHugeIconRegistry } = await import('@/components/ui/icons/resolveHugeIconGlyph');
const { ACTIVITY_ITEM_GLYPH_ICON } = await import('./activityItemGlyphIcon');
await preloadHugeIconRegistry();

describe('ACTIVITY_ITEM_GLYPH_ICON', () => {
    it('ships the notch glyph of every item kind, in the default icon family, as the native template asset', () => {
        for (const [glyph, icon] of Object.entries(ACTIVITY_ITEM_GLYPH_ICON)) {
            const asset = readFileSync(
                new URL(`../../../widgets/native/assets/item-glyph-${glyph}.svg`, import.meta.url),
                'utf8',
            );
            expect(asset.trim(), glyph).toBe(readIconSvgMarkup(icon));
        }
    });
});
