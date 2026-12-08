import type { AtmosphereGlyphAtlas } from '@happier-dev/brand/atmosphere';
import { getHappierFontFamily, themeFontFamilyVariableName } from '@/constants/Typography';

import { rasterGlyphAtlas } from './glyphRaster.web';

// Canvas text does not resolve CSS var() itself, so read the typography owner's variable.
export function planetCanvasFonts() {
    const family = (weight: 'regular' | 'semiBold') => {
        const value = typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(themeFontFamilyVariableName('mono', weight)).trim();
        return value || `"${getHappierFontFamily('mono', weight)}", "IBM Plex Mono", ui-monospace, monospace`;
    };
    return { regular: family('regular'), semiBold: family('semiBold') };
}

/** Lab atlas: contiguous cw × ch alpha masks, with the same glyph size and baseline, in the planet's mono face. */
export function glyphAtlas(spec: { w: number; h: number; chars: string }, dpr: number): Promise<AtmosphereGlyphAtlas> {
    return rasterGlyphAtlas(spec, dpr, planetCanvasFonts().regular);
}
