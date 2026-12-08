import { describe, expect, it } from 'vitest';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '@happier-dev/plugin-sdk/testing';
import { resolveHappierUiPalette } from './hostedRealmPalette.js';

describe('hosted on-state palette', () => {
  it('uses the same ink and inverse as checkbox and radio marks without host palette facts', () => {
    const theme = SURFACE_CONTEXT_THEME_FIXTURE;
    const palette = resolveHappierUiPalette(theme);
    expect(palette.switchTrackOn).toBe(theme.colors.text);
    expect(palette.switchThumb).toBe(theme.colors.surface);
    expect(palette.switchThumbOff).toBe(theme.colors.onAccent);
    expect(palette.switchTrackOff).toBe(theme.colors.control);
  });
});
