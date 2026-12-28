// The faces of the Bots and the small glyphs every scene of the Desktop page draws with. The faces are the app's own 8-wide pixel
// sprites and palettes; the notch is black in every theme, so they are always drawn for the dark.

export const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');

/* ═══ Bot faces: the app's micro pixel sprites (8 wide, for faces drawn at 18–24 px) ═══ */

const HEAD8 = ['.XX..XX.', 'XXX..XXX', 'XXXXXXXX'];
const FACE8 = {
  quiet: ['X.XXXX.X', 'XX....XX'],
  working: ['XXXXXXXX', 'X.X.X.XX'],
  needsYou: ['XXX..XXX', 'XXX..XXX'],
  done: ['X.XXXX.X', 'X......X'],
};
const BODY8 = ['XXXXXXXX'];
const SPRITES8 = {
  bag: { W: 8, below: ['.XXXXXX.'] },
  ghost: { W: 8, below: ['XXXXXXXX', 'X.X..X.X'] },
  crab: {
    W: 12,
    ox: 2,
    over: { 0: 'X..........X', 1: 'X..........X', 2: 'XX........XX' },
    below: ['..XXXXXXXX..', '..X.X..X.X..'],
  },
  squid: { W: 8, below: ['X.XXXX.X', '.X.XX.X.'] },
  beetle: {
    W: 10,
    ox: 1,
    above: ['X........X', '.X......X.'],
    over: { 5: 'X........X' },
    below: ['XXXXXXXXXX', '..XXXXXX..'],
  },
  robot: {
    W: 10,
    ox: 1,
    over: { 2: 'X........X', 3: 'X........X' },
    below: ['.XXXXXXXX.', '..X....X..'],
  },
};

const hexRgb = (h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];
const stops = (...hs) => hs.map((h, i) => [i / (hs.length - 1), hexRgb(h)]);
// Dark-theme palettes (the notch is the hardware black in every theme, so its faces always draw dark).
const PALETTES = {
  daybreak: [
    [0, [255, 238, 150]],
    [0.12, [255, 204, 84]],
    [0.26, [254, 150, 52]],
    [0.38, [240, 99, 55]],
    [0.48, [204, 64, 88]],
    [0.57, [124, 42, 112]],
    [0.63, [60, 50, 150]],
    [0.71, [30, 86, 196]],
    [0.82, [40, 110, 214]],
    [0.92, [14, 60, 170]],
    [1, [8, 30, 110]],
  ],
  lagoon: stops('#C8FFF1', '#55D9CB', '#1FA6CF', '#2357C2', '#1A2F86'),
  orchid: stops('#FFD3EE', '#F17CC9', '#B451E0', '#6A3FD6', '#2E2A93'),
  moss: stops('#F3FFC7', '#B7E07A', '#62B072', '#2F8172', '#1D4F5A'),
  sand: stops('#FFF6D8', '#F6D88A', '#DDA75A', '#A8733E', '#6B4A2E'),
  quiet: stops('#C9C4BD', '#8F8A85', '#5E5A57'),
};

function ramp(st, t) {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < st.length; i++) {
    const [tb, b] = st[i];
    const [ta, a] = st[i - 1];
    if (x <= tb) {
      const u = (x - ta) / (tb - ta || 1);
      return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * u)).join(',')})`;
    }
  }
  return `rgb(${st[st.length - 1][1].join(',')})`;
}

function overlay(row, over) {
  return [...row.padEnd(over.length, '.')]
    .map((c, i) => (over[i] === 'X' ? 'X' : over[i] === 'o' ? '.' : c))
    .join('');
}

function spriteRows(body, mood) {
  const sp = SPRITES8[body] || SPRITES8.bag;
  const ox = sp.ox || 0;
  const pad = (r) =>
    '.'.repeat(ox) + r + '.'.repeat(Math.max(0, sp.W - ox - r.length));
  const rows = [...HEAD8, ...(FACE8[mood] || FACE8.quiet), ...BODY8].map(pad);
  if (sp.over)
    for (const k of Object.keys(sp.over))
      rows[Number(k)] = overlay(rows[Number(k)], sp.over[k]);
  return [...(sp.above || []), ...rows, ...(sp.below || [])].map((r) =>
    r.padEnd(sp.W, '.'),
  );
}

/** One Bot face as crisp SVG pixels, lit from above like the app's sprites; a Bot that is not live is grey. `back` is what shows through
 *  its eyes: on a dark plane nothing is needed, on a bright one the face needs its own dark. */
export function faceSVG(bot, size, mood, back = '') {
  const rows = spriteRows(bot.body, mood);
  const C = Math.max(...rows.map((r) => r.length));
  const R = rows.length;
  const unit = Math.max(C, R) / 0.94;
  const pal =
    bot.live === false
      ? PALETTES.quiet
      : PALETTES[bot.colour] || PALETTES.daybreak;
  const paths = rows
    .map((row, i) => {
      let d = '';
      for (let j = 0; j < row.length;) {
        if (row[j] !== 'X') {
          j++;
          continue;
        }
        let k = j;
        while (row[k] === 'X') k++;
        d += `M${j} ${i}h${k - j}v1h${j - k}z`;
        j = k;
      }
      return d
        ? `<path d="${d}" fill="${ramp(pal, 0.18 + (0.68 * i) / Math.max(1, R - 1))}"/>`
        : '';
    })
    .join('');
  return `<svg class="dk-face__px" viewBox="${(-(unit - C) / 2).toFixed(2)} ${(-(unit - R) / 2).toFixed(2)} ${unit.toFixed(2)} ${unit.toFixed(2)}" width="${size}" height="${size}" shape-rendering="crispEdges" aria-hidden="true">${back ? rows.map((row, i) => { const l = row.indexOf('X'), r = row.lastIndexOf('X'); return row.slice(l, r).includes('.') && i > 2 && i < rows.length - 1 ? `<path d="M${l + 1} ${i}h${r - l - 1}v1h${l + 1 - r}z" fill="${back}"/>` : ''; }).join('') : ''}${paths}</svg>`;
}

const moodOf = (b) =>
  b.activity === 'needsYou'
    ? 'needsYou'
    : b.activity === 'working'
      ? 'working'
      : b.activity === 'done'
        ? 'done'
        : 'quiet';

/** The face marker: the face in its slot, plus the rail's needs-you dot on its bottom-right corner. */
export function faceMark(bot, size) {
  return `<span class="dk-face" style="--fs:${size}px">${faceSVG(bot, size, moodOf(bot))}${bot.activity === 'needsYou' ? '<i class="dk-dot" aria-hidden="true"></i>' : ''}</span>`;
}

/* ═══ Glyphs ═══ */

export const svg16 = (d, extra = '') =>
  `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
export const IC = {
  pin: svg16(
    '<path d="M9.9 1.9 14.1 6.1 12.6 6.7 10.3 9 10.6 11.8 9.6 12.8 3.2 6.4 4.2 5.4 7 5.7 9.3 3.4Z"/><path d="M6.4 9.6 2.4 13.6"/>',
  ),
  pinOn: svg16(
    '<path d="M9.9 1.9 14.1 6.1 12.6 6.7 10.3 9 10.6 11.8 9.6 12.8 3.2 6.4 4.2 5.4 7 5.7 9.3 3.4Z" fill="currentColor"/><path d="M6.4 9.6 2.4 13.6"/>',
  ),
  back: svg16('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
  out: svg16(
    '<path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 8 8"/><path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/>',
  ),
  send: svg16('<path d="M8 13V3.5"/><path d="M4 7.5 8 3.5l4 4"/>'),
  check: svg16('<path d="M3 8.6 6.2 11.8 13 4.6"/>'),
  overlay: svg16(
    '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M5.5 2.5v2.2c0 .7.5 1.3 1.2 1.3h2.6c.7 0 1.2-.6 1.2-1.3V2.5"/>',
  ),
  // Item glyphs, as the island draws them: Workflow (its tab's connected points), Review (an eye), Triage (a pull request).
  workflow: svg16('<circle cx="8" cy="3.2" r="1.6"/><circle cx="3.4" cy="12.4" r="1.6"/><circle cx="12.6" cy="12.4" r="1.6"/><path d="M7.2 4.7 4.2 10.9M8.8 4.7l3 6.2M5.2 12.4h5.6"/>'),
  review: svg16('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/>'),
  triage: svg16('<circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/><path d="M4 5v6M12 11V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6"/>'),
  // Claude Code's mark, drawn in the island's secondary ink like the app's Agent marks.
  claude:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 1.8v12.4M1.8 8h12.4M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8"/></svg>',
};
// The tray glyph: the top of the Happier logo (the shape every Bot body keeps).
export const HAPPIER_TOP =
  '<svg viewBox="0 -2 90 36" width="18" height="8" aria-hidden="true"><path fill="currentColor" d="M0,15 C0,6.716 6.716,0 15,0 L28.359,0 C30.703,0 32.109,1.406 32.109,3.75 L32.109,22.734 C32.109,29.766 32.578,30.469 37.734,30.469 L52.266,30.469 C57.891,30.469 57.891,29.063 57.891,22.031 L57.891,3.75 C57.891,1.406 59.297,0 61.641,0 L75,0 C83.284,0 90,6.716 90,15 L90,30 L0,30 Z"/></svg>';
