// Atmosphere levels: how loud the page's background is. One switch for every page: `?calm=0` is the look before round
// 10's atmosphere pass, higher numbers are quieter. The field's resting pattern and its pointer response are set apart,
// so the background can settle while the trail, the near highlight and click ripples keep their presence.
//
// field: rest   alpha of the resting pattern (1 = unchanged)
//        peak   soft ceiling on the resting alpha, as a share of the theme's maximum (Infinity = none): rounds the bright
//               crests of the pattern off instead of dimming everything evenly, which is what read as shiny
//        bands  contrast of the travelling bands (1 = unchanged; lower keeps the same rhythm with flatter crests)
//        shine  how much the hue tint also brightens a dot (1 = unchanged)
//        touch  alpha of the pointer response: trail and ripples (1 = unchanged)
// sky:   gain   strength of the coloured washes (1 = unchanged); `paper` is the same for the light theme
//        sat    saturation of the washes (1 = unchanged; kept high, since a greyed wash reads as haze, not as colour); `others` scales every body but the strongest, so a screen
//               keeps one soft colour presence rather than three competing ones
export const CALM = [
  { label: 'Earlier', field: {}, sky: {} },
  { label: 'Calm', field: { rest: 0.62, peak: 0.55, bands: 0.75, shine: 0.4, touch: 1 }, sky: { gain: 0.64, paper: 0.55, sat: 0.9, others: 0.55 } },
  { label: 'Calmer', field: { rest: 0.46, peak: 0.45, bands: 0.6, shine: 0.2, touch: 1.1 }, sky: { gain: 0.52, paper: 0.42, sat: 0.85, others: 0.38 } },
  { label: 'Still', field: { rest: 0.32, peak: 0.4, bands: 0.5, shine: 0, touch: 1.15 }, sky: { gain: 0.38, paper: 0.3, sat: 0.8, others: 0.3 } },
];
export const CALM_DEFAULT = 2;

/** The level this page runs at: `?calm=N`, else the default. */
export function calmLevel() {
  const v = parseInt(new URLSearchParams(location.search).get('calm'), 10);
  return Number.isInteger(v) && v >= 0 && v < CALM.length ? v : CALM_DEFAULT;
}
const FIELD_EARLIER = { rest: 1, peak: Infinity, bands: 1, shine: 1, touch: 1 };
const SKY_EARLIER = { gain: 1, paper: 1, sat: 1, others: 1 };

/** Field options for a page. `earlier` is the page's strength before this pass (0.7 on the home and the shared shell,
 * 2026-11-22); level 0 keeps it, every calmer level starts from 0.7. `?field=N` still sets the overall strength. */
export function fieldOptions(earlier = 0.7, level = calmLevel()) {
  const v = parseFloat(new URLSearchParams(location.search).get('field'));
  const intensity = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : level === 0 ? earlier : 0.7;
  return { intensity, ...FIELD_EARLIER, ...CALM[level].field };
}
export const skyOptions = (level = calmLevel()) => ({ ...SKY_EARLIER, ...CALM[level].sky });
