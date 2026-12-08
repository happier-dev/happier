// The short home (/?short=1): the room, five doors into the product, the condensed day (day-strip.js) and the
// trust block, rendered before home.js wires the parts it owns. The doors read the Features menu's own map
// (features-index.js), so a feature's name, hint and icon live once. The default home is the long hub (home-long.js).
import { isDark, onTheme } from './lab-shim.js';
import { GROUPS, FEATURES, featureHref } from './features-index.js';
import { mountDayStrip } from './day-strip.js';
import { armPlates } from './plate-art.js';
import { paintFigs, armRise, armLook, resetLook } from './figures.js';
import { castReady } from './plate-art.js';

export const SHORT = document.documentElement.dataset.home === 'short';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const theme = () => (isDark() ? 'dark' : 'light');
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// ── Pictures: real captures only, cropped to the part that proves the point ──────────────────────────────────────────
// Window files are 1600 x 1000 with the app window inset (WIN); phone screens are 1179 x 2556. A crop is [x, y, w, h] as
// shares of the file; `win()` turns a crop of the app window into a crop of its file.
const REAL = '/r11/real/';
const WIN = [318 / 2880, 222 / 1800, 2244 / 2880, 1400 / 1800];
const win = ([x, y, w, h]) => [WIN[0] + x * WIN[2], WIN[1] + y * WIN[3], w * WIN[2], h * WIN[3]];
const DESK = [1600, 1000], PHONE = [1179, 2556];
const pic = (stem, crop, size, alt) => ({ stem, crop, size, alt });
function shotHTML(p, cls = '') {
  const [cx, cy, cw, ch] = p.crop, ar = (p.size[0] * cw) / (p.size[1] * ch);
  return `<div class="shot ${cls}" style="--cx:${cx.toFixed(5)};--cy:${cy.toFixed(5)};--cw:${cw.toFixed(5)};--ch:${ch.toFixed(5)};--ar:${ar.toFixed(4)}"><img data-stem="${p.stem}" src="${REAL}${p.stem}-${theme()}.webp" alt="${esc(p.alt)}" loading="lazy" decoding="async"></div>`;
}
const artCanvas = '<canvas class="art" aria-hidden="true"></canvas>';
const icon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const ARROW = '<svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

// ── The five doors: the Features menu's groups, each with one promise, one picture and four named features ─────────────
// `wide` is the crop at desktop widths, `phone` the phone screen of the same idea, legible at a phone's width.
const DOOR = {
  build: {
    wide: pic('delegated-work.hero', win([0.38, 0.05, 0.6, 0.418]), DESK, 'A lead agent creating a team of agents and collecting their results'),
    phone: pic('subagents.cross-agent.screen', [0, 0.36, 1, 0.4613], PHONE, 'Claude Code handing two reviews to subagents on a phone'),
  },
  together: {
    wide: pic('discussion.hero', win([0, 0.3, 0.53, 0.53]), DESK, 'A launch room: two people and two agents, with a Bot’s draft waiting for approval'),
    phone: pic('discussion.hero.screen', [0, 0.15, 1, 0.4613], PHONE, 'A launch room on a phone, with a Bot’s draft waiting for approval'),
  },
  hands: { // the page the agent built, open in the managed Browser, with Attach page to hand it back
    wide: pic('browser.hero', win([0.025, 0.02, 0.955, 0.7816]), DESK, 'The checkout page an agent built, open in the managed Browser with Attach page'),
    phone: pic('computer.hero.screen', [0, 0.38, 1, 0.577], PHONE, 'A machine’s real desktop on a phone, with Take control'),
  },
  anywhere: {
    wide: pic('machines-settings.hero', win([0.06, 0.08, 0.5, 0.59]), DESK, 'Two machines with their work, CPU, memory and disk'),
    phone: pic('accounts.hero.screen', [0, 0.12, 1, 0.4613], PHONE, 'A Codex pool on a phone: what is left and who is active'),
  },
  ship: {
    wide: pic('deployments.hero', win([0.235, 0.07, 0.55, 0.38]), DESK, 'Every environment across three projects: what is live and what is deploying'),
    phone: pic('deployments.hero.screen', [0, 0.08, 1, 0.4613], PHONE, 'Deployments on a phone: what is live and what is deploying'),
  },
};
const DISC = { build: '0.1,0.2,0.62', together: '0.12,0.18,0.9', hands: '0.12,0.18,0.9', anywhere: '0.1,0.2,0.62', ship: '0.08,0.22,0.5' };
// A door's title and promise are the menu group's own (features-index.js); the four features are its first four pages.
function doorHTML(g, i) {
  const d = DOOR[g.id]; const palette = FEATURES[g.items[0]].palette;
  const items = g.items.slice(0, 4).map((s) => { const f = FEATURES[s]; return `<li><a href="${featureHref(s)}">${icon(f.icon, 24)}<b>${esc(f.label)}</b></a></li>`; }).join('');
  return `<article class="fd fd--${g.id}" id="door-${g.id}" aria-labelledby="door-${g.id}-h" data-reveal style="--i:${i % 2}">
    <div class="fd__text" data-quiet>
      <h3 class="fd__h" id="door-${g.id}-h"><a href="/features#${g.id}">${esc(g.label)}${ARROW}</a></h3>
      <p class="fd__p">${esc(g.say)}</p>
      <ul class="fd__list" aria-label="${esc(g.label)}">${items}</ul>
    </div>
    <figure class="pl fd__pl" data-palette="${palette}" data-disc="${DISC[g.id]}">${artCanvas}${shotHTML(d.wide, 'fd__shot w-wide')}${shotHTML(d.phone, 'fd__shot w-phone')}</figure>
  </article>`;
}

let plates = null;
if (SHORT) {
  $('#doors').innerHTML = GROUPS.map(doorHTML).join('');
  mountDayStrip($('#dayStops'));
  onTheme(() => { const t = theme(); $$('#doors img[data-stem]').forEach((im) => { im.src = `${REAL}${im.dataset.stem}-${t}.webp`; }); paintFigs(); resetLook(); plates?.near(); });
  let lastW = innerWidth, rz = 0; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (innerWidth === lastW) return; lastW = innerWidth; paintFigs(); plates?.near(); }, 160); });
}

export function armPage() {
  if (!SHORT) return;
  armRise('#lineup, .lineup--us, .perch'); armLook();
  plates = armPlates(() => $$('#doors .pl'), () => ({ calm: true, pitch: 4 }));
  castReady.then(paintFigs);
}
export function paintNear() { plates?.near(); }
