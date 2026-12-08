// The phone board's crop for a stage diagram (R20-ARRIVAL). On phones the board is laid out at its full narrow height (bh,
// the model's `narrow` shape at the board's width) but shown cropped to the box of every actor any step brings in, so the
// board starts just above its highest figure and ends just under its lowest name and chip, instead of a tall half-empty map.
// Every term is linear in the board's width, so the server writes the crop as CSS (boardStyle: the board's width is the
// phone body's 100cqw, diagram.css) and the first paint already has the final size; the client draws with the same numbers
// (cropAt). Pure: no DOM, imported by the server renderer and by diagram.js.

/** Board space: the band at the bottom kept for the names and chips under the lowest actors, in px per variant: [wide, narrow]. */
export const BAND = { stage: [64, 46], mini: [22, 22], once: [34, 30] };

// An actor's height on phones, from diagram.css's phone block (keep in step with it): the figure, the 6px column gap, the
// name (font-size x line-height 1.3, plus 1px padding top and bottom), the sub line (1px margin, 11px x 1.3) and a chip
// (3px margin, 20px). Line heights are numbers, so these do not depend on the web font.
const GAP = 6,
  NAME = 12 * 1.3 + 2,
  NAME_SMALL = 11.5 * 1.3 + 2,
  SUB = 1 + 11 * 1.3,
  CHIP = 3 + 20,
  PAD = 14;

/** Actors that show a chip at some step on some path: their chip's height is reserved from the start. */
function chipped(model) {
  const ids = new Set(
    Object.entries(model.actors)
      .filter(([, a]) => a.state?.chip)
      .map(([id]) => id),
  );
  for (const st of model.steps) {
    const paths = [
      st,
      ...(model.modes || [])
        .map((m) => st[m.id])
        .filter((o) => o && typeof o === 'object'),
    ];
    for (const p of paths)
      for (const x of p.states || [])
        if ('chip' in x.set || 'chipN' in x.set) ids.add(x.actor);
  }
  return ids;
}

/** Per actor, the top and bottom of its box on the full narrow board as k * width + c (px). */
function terms(model, variant = 'stage') {
  const nw = model.narrow || { w: 360, h: 480 },
    pbn = BAND[variant][1],
    chips = chipped(model);
  return Object.entries(model.actors).map(([id, a]) => {
    const y = (a.atN || a.at)[1],
      sn = a.sizeN || Math.round(a.size * 0.78);
    const k = y / nw.w,
      c = (-y * pbn) / nw.h - sn / 2;
    const h =
      sn +
      GAP +
      (a.small ? NAME_SMALL : NAME) +
      (a.sub ? SUB : 0) +
      (chips.has(id) ? CHIP : 0);
    return { k, top: c, bottom: c + h };
  });
}

/** The crop at board width w: the band cut off above (top), the shown height (h) and the full narrow board (bh), in px. */
export function cropAt(model, w, variant = 'stage') {
  const nw = model.narrow || { w: 360, h: 480 },
    bh = (w * nw.h) / nw.w,
    t = terms(model, variant);
  const top = Math.max(0, Math.min(...t.map((a) => a.k * w + a.top)) - PAD);
  return {
    top,
    bh,
    h: Math.min(bh, Math.max(...t.map((a) => a.k * w + a.bottom)) + PAD) - top,
  };
}

const n = (v) => +v.toFixed(5);
const lin = (k, c) =>
  `100cqw * ${n(k)} ${c < 0 ? '-' : '+'} ${n(Math.abs(c))}px`;
/** The board's inline style: its shapes and bands at every width, and on phones the crop as CSS in the board's width. */
export function boardStyle(model, variant = 'stage') {
  const nw = model.narrow || { w: 360, h: 480 },
    [pb, pbn] = BAND[variant],
    t = terms(model, variant);
  return [
    `--nar:${nw.w} / ${nw.h}`,
    `--pb:${pb}px`,
    `--pbn:${pbn}px`,
    `--bh:calc(100cqw * ${n(nw.h / nw.w)})`,
    `--dgt:max(0px, min(${t.map((a) => lin(a.k, a.top)).join(', ')}) - ${PAD}px)`,
    `--dgh:calc(min(var(--bh), max(${t.map((a) => lin(a.k, a.bottom)).join(', ')}) + ${PAD}px) - var(--dgt))`,
  ].join(';');
}
