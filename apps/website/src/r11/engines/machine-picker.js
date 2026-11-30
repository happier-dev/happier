// The machine picker with its providers around it: the real New Session picker menu (a 2x capture cropped to the menu
// alone) with the machine providers' dotted marks floating around it. Moved from the Machines hero so other pages show
// the same picture instead of a whole-app screenshot. The markup links its own stylesheet
// (/r11/styles/components/machine-picker.css); marks are painted by the page's global paintMarks pass.
//   Machines hero stage:   pickerOrbitHTML({ label: '...' })
//   A custom section:      html: pickerOrbitHTML({ plate: true, crop: 'presets' })
//   Logos only (around a live picker): providerOrbitHTML(label); a logo with `data-for` gets [data-on] when its row is picked.
import { shot } from '../editorialRenderer';
import { OWN_COMPUTERS, PROVIDERS } from './machine-providers.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotMark = (id, size) =>
  `<canvas data-mark="${id}" data-size="${size}" data-pitch="1.4" data-ink="text" aria-hidden="true"></canvas>`;

const PICKER_OPEN = { lab: 'machines/picker-open', size: [2880, 2080] };
// Source px in the 2x frame. `full`: search field down to Connect a machine. `presets`: search field down to the last
// new-machine preset (Hetzner CX32), so the menu stays readable at its natural size inside a section.
const CROPS = {
  full: [1196, 676, 848, 1394],
  presets: [1196, 676, 848, 1226],
};
const ALT =
  'The machine picker: machine pools, recent and your machines, machines shared with you, and new-machine presets with their prices.';

// Every place a session can run, from the one shared list (engines/machine-providers.js). On a wide screen the marks stand
// in two staggered columns either side of the menu: your computers, local runtimes and servers on the left, cloud
// sandboxes on the right. On a phone they become a compact logo wall under the menu (CSS only, same markup).
// `for`: the #picker row id (machines.js PICK_ROWS) that lights this mark when that row is picked.
const PICKER_ROW = { devcontainer: 'devbox', lima: 'lima', mac: 'mac', vercel: 'vercel', hetzner: 'hetzner' };
export const ORBIT_SIDES = [
  { id: 'l', cap: 'Your computers and servers', items: [...OWN_COMPUTERS, ...PROVIDERS.filter((p) => p.where !== 'cloud')] },
  { id: 'r', cap: 'Cloud sandboxes', items: PROVIDERS.filter((p) => p.where === 'cloud') },
];

const logoHTML = (p, i, n) => {
  const t = n > 1 ? i / (n - 1) : 0.5;
  const row = PICKER_ROW[p.id];
  return `
    <li class="mp-orbit__logo"${row ? ` data-for="${row}"` : ''} data-col="${i % 2}" style="--t:${t.toFixed(3)};--d:${((i % 6) * 0.7).toFixed(1)}s">${dotMark(p.mark, 36)}<span>${esc(p.name)}</span></li>`;
};

export const providerOrbitHTML = (
  label = 'Machine providers in the picker',
) => `<link rel="stylesheet" href="/r11/styles/components/machine-picker.css">
<div class="mp-orbit" role="group" aria-label="${esc(label)}">${ORBIT_SIDES.map(
  (side) => `
  <div class="mp-orbit__side" data-side="${side.id}">
    <p class="mp-orbit__cap">${esc(side.cap)}</p>
    <ul aria-label="${esc(side.cap)}">${side.items.map((p, i) => logoHTML(p, i, side.items.length)).join('')}
    </ul>
  </div>`,
).join('')}
</div>`;

const stageHTML = (opts, crop, mod) => `<div class="mp-hx${mod}">
  <div class="mp-hx__pick" style="--nat-w:${crop[2] / 2}">${shot({ ...PICKER_OPEN, crop, alt: opts.alt || ALT }).html}</div>
  ${providerOrbitHTML(opts.label)}
</div>`;

// The same picture as a figure for a tab, spotlight or ledger slot: returns the `{ html, ar, w }` pic that
// editorialRenderer's fitted() draws, so a page retelling the picker story shows this instead of a bare menu crop.
const FIG_AR = 1.3;
export const pickerFigure = (opts = {}) => {
  const crop = CROPS[opts.crop] || CROPS.presets;
  return { html: stageHTML(opts, crop, ' mp-hx--fig'), ar: FIG_AR, w: 640, alt: opts.alt || ALT };
};

export function pickerOrbitHTML(opts = {}) {
  const crop = CROPS[opts.crop] || CROPS.full;
  const stage = stageHTML(opts, crop, opts.plate ? ' mp-hx--plate' : '');
  if (!opts.plate) return stage;
  return `<div class="mp">
  <div class="ed-plate mp__plate" data-palette="${esc(opts.palette || 'moss')}" data-disc="${esc(opts.disc || '0.5,0.5,1.15')}">
    <canvas class="art" aria-hidden="true"></canvas>
    ${stage}
  </div>
  ${opts.foot ? `<p class="mp__foot">${esc(opts.foot)}</p>` : ''}
</div>`;
}
