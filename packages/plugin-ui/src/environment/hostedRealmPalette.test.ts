import { describe, expect, it } from 'vitest';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '@happier-dev/plugin-sdk/testing';
import { parseThemeColorValue, themeContrastRatio } from '@happier-dev/protocol/account/settings/themeColor';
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

  it.each([
    { mode: 'light', surface: '#ffffff', control: '#ebebeb', text: '#171717', onAccent: '#f4f4f4' },
    { mode: 'dark', surface: '#181818', control: '#252525', text: '#f0f0f0', onAccent: '#181818' },
  ] as const)('uses the app thumb color in $mode', ({ mode, ...colors }) => {
    const theme = SURFACE_CONTEXT_THEME_FIXTURE;
    const palette = resolveHappierUiPalette({ ...theme, colors: { ...theme.colors, ...colors } }, mode);
    expect(palette.switchThumb).toBe(colors.surface);
    expect(palette.switchTrackOn).toBe(colors.text);
    expect(palette.switchThumbOff).toBe(mode === 'light' ? colors.surface : colors.text);
    if (mode === 'dark') {
      const thumb = parseThemeColorValue(palette.switchThumbOff!);
      const track = parseThemeColorValue(palette.switchTrackOff!);
      expect(themeContrastRatio(thumb!.rgb, track!.rgb)).toBeGreaterThanOrEqual(3);
    }
  });
});
