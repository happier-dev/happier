// Round 6 home, on the round 4 shell. The hero and its logo variants, the downloads and the parts round 5 owned that stay: the diagram, the shelf, the grid. Chapters: chapters.js.
import { mountNav, mountFooter, armReveals, armCopy, isDark, reduced, onTheme } from '../engines/lab-shim.js';
import { createStoreData } from '../storeData.js';
import { selectPromotedRelease } from '../releasePromotion.mjs';
import { armPage, paintNear, EX_ICON_ATTRS } from '../engines/chapters.js'; // renders the page first, so everything below finds its elements
import { createField } from '../engines/field.js';
import { CALM, calmLevel, fieldOptions, skyOptions } from '../engines/calm.js';
import { createStage, STYLES } from '../engines/stage.js';
import { createSky } from '../engines/moods.js';
import { paintDotIcon, DOT_ICONS, markDots, paintMark } from '../engines/doticon.js';
import { createMarks } from '../engines/marks.js';
import { createIntro } from '../engines/intro.js';
import { armStepMorphs } from '../engines/stepmorph.js';
import { armStepRail } from '../engines/step-rail.js';
import * as DL_SRC from '../engines/downloads.js';
import { FEATURES as FEATURE_PAGES, featureHref } from '../engines/features-index.js';
import { NAMED_AGENTS } from '../agentRoster';
import { ALPHA_MODE, ZERO_TWO } from '../engines/alpha-shim.js';
import { screenOf, deviceHTML, deviceAr, cropStyle } from '../engines/phone.js';

// ── Captures: the one place every real app image on this page is chosen. ───────────────────────────────────────────
// A crop is [x, y, w, h] as shares of the source image. `show` is how much of the window's height the hero shows; a
// capture with a defect the frame should hide can take less than 1, and the frame then cuts the window there.
// HERO_MATERIAL is the one-line switch for the hero window:
//   'transparent'   *-transparent-* captures: only the title bar and the outer backing are see-through, the panes are opaque
//   'glass'         <frame>.glass-<theme>.png: panes truly semi-transparent with the blur removed; the page supplies the blur
//   'glass-strong'  <frame>.glass-strong-<theme>.png: the same, at the app's stronger setting
// Glass files that have not landed fall back to 'transparent', and the blur radius comes from glass-manifest.json.
// Measured pane alpha: 'glass' is 96% opaque in dark and 75% in light; 'glass-strong' is 17% and 8%. Only 'glass-strong' reads as glass in both themes.

(async () => {
const HERO_MATERIAL = new URLSearchParams(location.search).get('material') || 'glass-strong';
const HERO_FRAME = new URLSearchParams(location.search).get('frame') || 'session-view.hero';
const CAPTURE_BASE = '/r11/real/'; // two product lanes keep adding files there, so this round references them rather than copying
const WINDOW = [318 / 2880, 222 / 1800, 2244 / 2880, 1400 / 1800]; // the app window inside every desktop capture, title bar included
const inWindow = (x, y, w, h) => [WINDOW[0] + x * WINDOW[2], WINDOW[1] + y * WINDOW[3], w * WINDOW[2], h * WINDOW[3]]; // a crop as shares of the app window
// WebP at the capture's full 2880 x 1800, alpha kept: the glass-strong window is 112 KB (dark) and 104 KB (light) against
// 345 and 336 KB as PNG. glass-manifest.json still names the PNG masters, so the radius lookup asks for that name.
const MATERIAL_FILE = {
  transparent: (t) => `${HERO_FRAME}-transparent-${t}.webp`,
  glass: (t) => `${HERO_FRAME}.glass-${t}.webp`,
  'glass-strong': (t) => `${HERO_FRAME}.glass-strong-${t}.webp`,
};
const GLASS_SESSION = 'session-view.hero.glass-strong', GLASS_LIST = 'sessions-list.hero.glass-strong';
const CAPTURES = {
  hero: { file: (t) => MATERIAL_FILE[HERO_MATERIAL](t), w: 2880, h: 1800, crop: WINDOW, show: 1, alpha: true },
  heroPhone: { stem: 'session-view.phone-phone' }, // the same session on the phone in front of the window: phone.js's device around the full screen
};
// Every other picture on the page, one line each, so swapping a capture touches only this table. `real` is the file stem
// before -dark / -light; a *.glass* stem is translucent and gets the page's blur and veil (see .shot[data-glass]).
const SHOTS = {
  ownHomes:      { real: 'relay-settings.hero', crop: inWindow(0.12, 0, 0.76, 0.44) },
};
const capSrc = (c, t) => c.src || CAPTURE_BASE + c.file(t);
// A glass file that has not landed falls back to the transparent capture rather than leaving a hole.
const heroFallback = (img) => img.addEventListener('error', () => { if (/\.glass/.test(img.src)) { img.src = CAPTURE_BASE + MATERIAL_FILE.transparent(isDark() ? 'dark' : 'light'); appwin.removeAttribute('data-material'); } });
// The real blur radius for the glass captures: the capture lane's manifest records the app's own material variables per
// file. Same material, any frame, is the fallback while the manifest is still filling. The transparent capture keeps the CSS default.
let glassCaptures = null;
async function applyGlassRadius() {
  if (HERO_MATERIAL === 'transparent') return;
  try { glassCaptures ??= (await (await fetch(CAPTURE_BASE + 'glass-manifest.json')).json()).captures || []; } catch { return; }
  const strong = HERO_MATERIAL === 'glass-strong'; const name = MATERIAL_FILE[HERO_MATERIAL](isDark() ? 'dark' : 'light').replace(/\.webp$/, '.png');
  const c = glassCaptures.find((x) => x.filename === name) || glassCaptures.find((x) => x.filename.includes('.glass-strong-') === strong);
  const r = parseFloat(c?.variables?.['--happier-glass-content-blur']);
  if (Number.isFinite(r)) glassRadius = r;
  scaleGlassRadius();
}
// The manifest's radius is logical app pixels: the window is 1122 logical px wide. It scales with the displayed size.
let glassRadius = 24;
function scaleGlassRadius() { document.documentElement.style.setProperty('--win-blur', `${(glassRadius * (win.w || 1) / 1122).toFixed(1)}px`); }

mountNav('home');
mountFooter();
{ const cta = document.querySelector('.nav__cta'); cta.setAttribute('data-dl-open', 'all'); cta.setAttribute('aria-haspopup', 'menu'); cta.setAttribute('aria-expanded', 'false'); } // Download stays one press away at any depth: the menu opens under the pill
const root = document.documentElement;
const theme = () => (isDark() ? 'dark' : 'light');
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const $ = (s) => document.querySelector(s);
const KEY = 'happier-lab-r17-v1'; // r17: a new key, so a logos choice saved earlier does not hide the new default (orbit)
const state = { marks: 'dots', style: 'glyph', motion: 'on', logos: 'orbit' };
try { Object.assign(state, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };
const LOGO_MODES = ['dome', 'float', 'high', 'around', 'orbit', 'sky', 'over'];
const q = new URLSearchParams(location.search).get('logos'); if (LOGO_MODES.includes(q)) state.logos = q; else if (!LOGO_MODES.includes(state.logos)) state.logos = 'orbit';
const motionOn = () => state.motion === 'on' && !reduced();
root.dataset.motion = state.motion;

function setCrop(el, { crop, w = 2880, h = 1800 }) {
  const [cx, cy, cw, ch] = crop; const ar = (w * cw) / (h * ch);
  el.style.setProperty('--cx', cx); el.style.setProperty('--cy', cy); el.style.setProperty('--cw', cw); el.style.setProperty('--ch', ch); el.style.setProperty('--ar', ar.toFixed(4));
  return ar;
}

// ── The world: sky, dot field, planet ──────────────────────────────────────────────────────────────────────────────
const hero = $('#hero'), pin = $('#pin'), frame = $('#frame'), heroCopy = $('#heroCopy');
const appstage = $('#appstage'), appwin = $('#appwin'), appShot = $('#appShot'), appImg = $('#appImg');
heroFallback(appImg); applyGlassRadius();
// The hero shows both apps at every width: the desktop window, and in front of its corner the phone (the one device of
// phone.js around the whole sessions-list screen). Both images wait behind the words, so neither competes with the first paint.
const HERO_SCREEN = screenOf(CAPTURES.heroPhone.stem), HERO_PHONE_AR = deviceAr(HERO_SCREEN);
const appphone = $('#appphone');
appphone.insertAdjacentHTML('beforeend', deviceHTML(HERO_SCREEN, `<div class="shot" style="${cropStyle(HERO_SCREEN.crop, HERO_SCREEN.ar)}"><img id="appPhoneImg" alt="The same session on a phone, ready for your reply" decoding="async" fetchpriority="low"></div>`));
const appPhoneImg = $('#appPhoneImg');
appImg.setAttribute('fetchpriority', 'low');
const sky = createSky($('#sky'), { theme: theme(), motion: motionOn(), ...skyOptions() }); // ?calm=N: engines/calm.js
const field = createField($('#field'), { theme: theme(), motion: motionOn(), marks: state.marks, ...fieldOptions() }); // ?calm=0 is the earlier look, ?field=N the overall strength (engines/calm.js)
// The sunrise: the planet's top rises under the words, centred, in a world taller than the frame so that it can rise into
// the wallpaper without ever showing an edge. Geometry in the frame's own pixels. The limb sits
// under the copy, measured, far enough that the atmosphere's last dot ends above it. HERO_PLANET holds the look: the sun
// (top and a little front, so the visible face is fully lit), `surface` (the whole Daybreak ramp over the visible part of
// the disc, on a diagonal) and a clean body (no flecks or grain clusters).
const HERO_PLANET = {
  depth: 0.5,                   // share of the radius the frame shows at rest
  gap: 78,                      // copy's last line to the limb, px: the atmosphere (reach) ends inside this
  halo: 0.1,                    // the atmosphere's dots reach about a tenth of the radius past the limb, measured at rest
  orbitClear: 22,               // orbit: the words' last line to the top of the ring's highest mark, px
  gapFloatNarrow: 124,          // phone, float: two loose rows of marks between the words and the limb
  reach: 24,
  sun: [0.05, -0.8, 0.5],
  surface: [1.22, 1.1, 0.2],    // planet.mjs ramp position: start, slope down the disc, diagonal
  haloPack: 0.5,
  grow: { wide: 1.6, narrow: 1.25 }, // settled size: the disc outgrows the window, so it reads as wallpaper
};
// The merged planet. Round 2's glyphs and light on top; Round 4's dots behind them as a slight dithered fill and at full
// strength around the disc. Why this avoids Round 3's mud: the glyph cell (8x16) and the dot pitch (4) are whole pixels and
// divide exactly, so the grids cannot beat; there is no limb hairline and no body wash; the dots inside the disc are thinned
// by a coarser dither and sit at a fraction of the glyphs' strength. Glyphs hold (`calm`) until the light really moves them.
const PLANET = () => state.style === 'daybreak'
  ? { style: 'daybreak', cell: 4, grid: null, fill: null, lattice: 0, body: 0.18, limb: 0, fleck: 0, detail: 0.4, glyphInside: false, calm: 0, jobMs: 0, lean: 0.32, lens: 0.3, bandGain: 1, spinRate: 0.035, drift: 0 }
  : { style: 'glyph', cell: isDark() ? 13 : 13.5, grid: [8, 16], lattice: 1, latticePitch: 4, fill: isDark() ? { disc: 0.2, halo: 0.92, density: 0.62, edge: 0.93 } : { disc: 0.26, halo: 0.95, density: 0.62, edge: 0.93 },
      body: isDark() ? 0.05 : 0.1, limb: 0, fleck: 0.045, detail: 1.4, bandGain: 1, spinRate: 0.014, drift: 0.6, glyphInside: true, calm: 1.1, jobMs: 40, lean: 0.5, lens: 1 };
const copyBottom = () => { const f = frame.getBoundingClientRect(); const last = heroCopy.querySelector('#install').getBoundingClientRect(); return last.bottom - f.top; };
// The orbit's mark size, one per width class (the ring and the lane the limb leaves for it both read it).
const orbitSize = (W) => (W < 700 ? 22 : W < 1100 ? 24 : 26);
const sunrise = (W, H) => {
  const F = H; const narrow = W < 700, below = copyBottom(), floor = F * (narrow ? (state.logos === 'orbit' ? 0.4 : 0.56) : 0.5); // orbit on a phone: the planet follows the words, so a tall narrow frame shows the apps, not a band of planet
  const radius = (limb) => {
    const R = Math.max((F - limb) / HERO_PLANET.depth, narrow ? W * 0.92 : W * 0.3);
    // Float: the marks live beside the planet's shoulders, so a tall window keeps the disc from filling the frame's width.
    return !narrow && (state.logos === 'float' || state.logos === 'dome') ? Math.max(F - limb, Math.min(R, W * 0.44)) : R;
  };
  let limb;
  if (state.logos === 'orbit') {
    // The ring rides just outside the atmosphere, so the limb leaves the atmosphere, a mark and a clear gap under the words.
    // The atmosphere scales with the radius and the radius with the limb; a few steps settle it (each step shrinks the error fivefold).
    limb = Math.max(below + HERO_PLANET.gap, floor);
    for (let i = 0; i < 4; i++) limb = Math.max(floor, below + HERO_PLANET.orbitClear + orbitSize(W) + 4 + radius(limb) * HERO_PLANET.halo);
  } else {
    const gap = narrow ? (state.logos === 'over' ? 60 : state.logos === 'dome' || state.logos === 'float' || state.logos === 'high' ? HERO_PLANET.gapFloatNarrow : 92) : HERO_PLANET.gap;
    limb = Math.max(below + gap, floor);
  }
  const R = radius(limb);
  return { cx: W / 2, cy: limb + R, R };
};
const stage = createStage($('#stage'), { ...PLANET(), atmosphere: 0.62, comp: 'rise', geo: sunrise, sun: HERO_PLANET.sun, surface: HERO_PLANET.surface, haloPack: HERO_PLANET.haloPack, reach: HERO_PLANET.reach, productInk: true, paperBloom: 0.5, light: 'cursor', theme: theme(), motion: motionOn(), pointerZone: hero });
// Dusk: the same planet low on the horizon, far enough down that its halo stays under the closing words.
const low = (W, H) => { const R = Math.max(W * (W < 700 ? 0.95 : 0.62), H * 0.85); return { cx: W / 2, cy: H * (W < 700 ? 0.86 : 0.84) + R, R }; };
const dusk = createStage($('#duskStage'), { ...PLANET(), geo: low, comp: 'horizon', light: 'off', sun: HERO_PLANET.sun, surface: [3.3, 3.2, 0.3], haloPack: HERO_PLANET.haloPack, reach: HERO_PLANET.reach, productInk: true, paperBloom: 0.5, theme: theme(), motion: motionOn(), atmosphere: 0.55 });
// The first-visit intro. Whether it plays was decided before first paint by the inline script in /'s head
// (html[data-intro="pending"] hides the words); from here this module owns it. ?intro=1 forces, ?intro=0 disables.
const INTRO_Q = new URLSearchParams(location.search);
// While it runs, it owns the planet's pose and the words' fade; paintHero asks it first.
const introOpts = () => ({ text: `${HEADS[headMode].phrases[0].lead}|${HEADS[headMode].phrases[0].vary}`, line: Math.min(2, Math.max(0, (parseInt(INTRO_Q.get('line'), 10) || 1) - 1)), via: INTRO_Q.get('via') === 'mark' ? 'mark' : 'direct', style: ['type', 'digits'].includes(INTRO_Q.get('introstyle')) ? INTRO_Q.get('introstyle') : 'overlay', tail: INTRO_Q.get('introtail') === 'carry' ? 'carry' : 'none', keep: headMode === 'era' });
const intro = createIntro({ frame, stage, theme, copy: { h1: $('#hero-h'), box: heroCopy, hl: $('#hl'), line1: () => (headMode === 'era' ? [...document.querySelectorAll('#hl .hl__era')] : [$('#hlRun'), $('#hlName')]), line2: $('#hero-h .hl2'), rest: [$('#fresh'), $('.hero__sub'), $('#install')], items: [$('#hero-h'), $('#fresh'), $('.hero__sub'), $('#install')] }, hooks: { frame: () => paintHero(heroP ?? 0), settled: () => layoutHero(), hold: (on) => { const m = !on && motionOn(); field.set({ motion: m }); sky.set({ motion: m }); } } }); // hold: the field and sky stand still under the glass
// A return from the Discord join (?alpha=) opens straight on its result, never behind the first-visit intro.
if (INTRO_Q.get('intro') === '1' || (INTRO_Q.get('intro') !== '0' && !INTRO_Q.has('alpha') && !reduced() && !sessionStorage.getItem('happier-r11-intro-seen'))) {
  root.dataset.intro = 'pending';
  try { sessionStorage.setItem('happier-r11-intro-seen', '1'); } catch {}
}
if (root.dataset.intro === 'pending') intro.prepare(); // the planet waits below the frame from its very first sample

let marks = null;
// ── Hero: planet to wallpaper, window rising in front. Scroll-linked; transforms and opacity only. ───────────────────
let fw = 1, fh = 1, range = 1, narrow = false, raf = 0, win = { w: 0, top: 0, visible: 0, ar: 1.6, peek: 0 }, dev = { w: 0, left: 0, top: 0, peek: 0 }, peekK = 0;
function paintHeroShot() {
  const phoneSrc = `${CAPTURE_BASE}${HERO_SCREEN.file}-${theme()}.webp`; if (appPhoneImg.getAttribute('src') !== phoneSrc) appPhoneImg.src = phoneSrc;
  const c = CAPTURES.hero;
  const ar = setCrop(appShot, c);
  const src = capSrc(c, theme()); if (appImg.getAttribute('src') !== src) appImg.src = src;
  appwin.toggleAttribute('data-alpha', !!c.alpha);
  appwin.toggleAttribute('data-cut', c.show < 1);
  if (HERO_MATERIAL !== 'transparent') appwin.dataset.material = HERO_MATERIAL; else delete appwin.dataset.material;
  return { ar, show: c.show };
}
// Both apps in one picture. Wide: the window centred with the phone standing over its lower right corner, the pair
// centred together. Phone width (<= 680): the site's phone recomposition of a window with a phone (phone.css .dpair): the
// window keeps its desktop size ratio and runs off the frame's right edge, and the phone stands in front of that edge, so
// the window still reads as a wide desktop app and neither picture is shrunk to a thumbnail.
// The phone-width pair's proportions, owned by phone.css (`--pair-*`, the same composition feature heroes and the home's plates use).
function pairGeometry() {
  const cs = getComputedStyle(root), n = (k) => parseFloat(cs.getPropertyValue('--pair-' + k));
  return { win: n('win'), dev: n('dev'), devMax: n('dev-max'), left: n('left'), edge: n('edge'), drop: n('drop') };
}
function layoutHero() {
  fw = frame.clientWidth; fh = frame.clientHeight; narrow = innerWidth <= 680;
  range = Math.max(1, hero.offsetHeight - pin.clientHeight);
  const { ar, show } = paintHeroShot();
  let w, wp, left, devLeft, devDy;
  if (narrow) {
    const P = pairGeometry();
    w = fw * P.win; wp = Math.min(fw * P.dev, P.devMax);
    const fit = Math.min(1, (fh * 0.86) / Math.max((w / ar) * show, (w / ar) * P.drop + wp / HERO_PHONE_AR));
    w *= fit; wp *= fit;
    left = fw * P.left; devLeft = fw * P.edge - wp; devDy = (w / ar) * P.drop;
  } else {
    const avail = fw - 2 * clamp(fw * 0.07, 40, 110);
    w = Math.min(avail, 1220);
    const maxVisible = fh * (show < 1 ? 0.70 : 0.88);
    if ((w / ar) * show > maxVisible) w = (maxVisible / show) * ar;
    wp = clamp(w * 0.23, 150, 290);
    if (w + wp * 0.32 > avail) { w = avail - wp * 0.32; wp = clamp(w * 0.23, 150, 290); }
    left = (fw - w - wp * 0.32) / 2; devLeft = left + w + wp * 0.32 - wp;
    devDy = (w / ar) * show * 0.93 - wp / HERO_PHONE_AR; // the phone's foot sits a little above the window's
  }
  const visible = (w / ar) * show, groupH = Math.max(visible, devDy + wp / HERO_PHONE_AR);
  const top = show < 1 ? fh - visible : (fh - groupH) / 2 + fh * 0.04;
  // The peek: how much of each device the first view shows, out of the room under the words (offsets ignore the scroll transform).
  const inst = $('#install'), room = fh - (heroCopy.offsetTop + inst.offsetTop + inst.offsetHeight);
  // The resting pair follows the words, not the frame's foot, so a tall screen shows more of both apps: on a phone-width frame
  // it stands just under the orbit arc (the planet's limb plus a sliver of its face), on a wide one a fixed lane under the
  // words. A short screen keeps its share of the room. The pair still reaches the frame's foot, and it always rests below
  // where the scroll takes it, so the rise keeps its travel.
  const g = stage.rest, restTop = narrow && g ? g.cy - g.R + 40 : fh - room + 260;
  const peek = clamp(Math.max(room * (narrow ? 0.42 : 0.36), fh - restTop), 0, Math.min(groupH * 0.9, fh - top - 48));
  win = { w, top, visible, ar, peek }; scaleGlassRadius();
  root.style.setProperty('--rails-top', hero.offsetHeight + 'px');
  appwin.style.width = w.toFixed(1) + 'px';
  appwin.style.left = left.toFixed(1) + 'px';
  appwin.style.marginLeft = '0px';
  appphone.style.width = wp.toFixed(1) + 'px';
  appphone.style.left = devLeft.toFixed(1) + 'px';
  if (reduced()) { appwin.style.top = '0px'; appphone.style.top = devDy.toFixed(1) + 'px'; appstage.style.setProperty('--rm-h', (groupH + (show < 1 ? 0 : 40)).toFixed(0) + 'px'); }
  else { appwin.style.top = top.toFixed(1) + 'px'; appphone.style.top = (top + devDy).toFixed(1) + 'px'; }
  dev = { w: wp, left: devLeft, top: top + devDy, peek: Math.max(peek - devDy, peek * 0.72) };
  updateHero();
}
// The transition follows scroll through a low-pass, not 1:1. Measured on the Mac: scrubbing the page back and forth at
// 1 Hz swept the planet's bright limb and the window's edge across the same tiles past 3 flashes per second (WCAG 2.3.1).
// Smoothing removes fast reversals and leaves ordinary scrolling alone. Frame-rate independent, and it ends on its own.
const HERO_TAU = 0.45; // seconds
let heroP = null, heroLast = 0;
function updateHero() { if (reduced()) { syncPlanet(); return; } heroP = clamp(scrollY / range); heroLast = 0; paintHero(heroP); }
function stepHero(now) {
  raf = 0;
  if (reduced()) { syncPlanet(); return; }
  const target = clamp(scrollY / range); const dt = Math.min(0.1, (now - (heroLast || now)) / 1000); heroLast = now;
  if (heroP === null) heroP = target;
  heroP += (target - heroP) * (1 - Math.exp(-dt / HERO_TAU));
  if (Math.abs(target - heroP) < 0.0004) heroP = target;
  paintHero(heroP);
  if (heroP !== target) raf = requestAnimationFrame(stepHero); else heroLast = 0;
}
function paintHero(p) {
  // On a phone the scene is shorter (.pull 160svh) and the pair rises while the words leave, so the frame is never empty between them.
  const out = smooth(p / (narrow ? 0.2 : 0.24));                 // the words leave first
  const q = smooth((p - (narrow ? 0.02 : 0.04)) / (narrow ? 0.45 : 0.6)); // the planet rises into the wallpaper
  const rt = clamp((p - (narrow ? 0.02 : 0.05)) / (narrow ? 0.36 : 0.5)), rise = 1 - (1 - rt) * (1 - rt); // the window rises in front of it, fast at first, so it fills the frame while the words leave
  const away = (1 - smooth(p / 0.26)) * (intro ? intro.logoK : 1); marks?.setActive(away > 0.001, away); // the provider marks leave with the words (and wait for the intro)
  heroCopy.style.opacity = (1 - out).toFixed(3);
  heroCopy.style.transform = `translate3d(0, ${(-36 * out).toFixed(1)}px, 0)`;
  heroCopy.style.visibility = out >= 1 ? 'hidden' : '';
  heroCopy.style.pointerEvents = out > 0.5 ? 'none' : '';
  const g = stage.rest; const ig = intro?.planetGeo();
  if (ig) { stage.follow(ig); marks?.follow(ig.cx, ig.cy, 1); }
  else if (g) {
    // Top limb: from under the words (rest) to a band above the window (settled). The planet grows by gaining cells: glyphs and
    // dots keep their size and their place on the grid, and the field re-samples at the larger radius. No canvas moves or scales.
    const s = lerp(1, narrow ? HERO_PLANET.grow.narrow : HERO_PLANET.grow.wide, q);
    const limbTo = narrow ? fh * 0.12 : Math.max(fh * 0.1, win.top - fh * 0.2);
    const limb = lerp(g.cy - g.R, limbTo, q), R = g.R * s;
    stage.follow({ cx: g.cx, cy: limb + R, R });
    marks?.follow(g.cx, limb + R, s);
  }
  // At rest both devices already stand at the frame's foot (the first view shows the desktop app and the phone), below the
  // words and the marks; they wait for the first-visit intro and for their own pictures, then rise once into place.
  const k = peekK * (intro ? intro.logoK : 1);
  appstage.style.visibility = rise > 0.001 || k > 0.001 ? 'visible' : 'hidden';
  const restW = fh - win.top + 24 - (win.peek + 24) * k; // fully below the frame's bottom edge until the peek arrives
  appwin.style.opacity = Math.max(smooth(k), smooth(rise / 0.35)).toFixed(3);
  appwin.style.transform = `translate3d(0, ${(restW * (1 - rise)).toFixed(1)}px, 0) scale(${lerp(0.94, 1, rise).toFixed(4)})`;
  // The phone follows the window a beat later, so the pair arrives as two devices, not one picture.
  const pt = clamp((p - (narrow ? 0.05 : 0.09)) / (narrow ? 0.36 : 0.5)), prise = 1 - (1 - pt) * (1 - pt);
  const restP = fh - dev.top + 24 - (dev.peek + 24) * k;
  appphone.style.opacity = Math.max(smooth(k), smooth(prise / 0.35)).toFixed(3);
  appphone.style.transform = `translate3d(0, ${(restP * (1 - prise)).toFixed(1)}px, 0)`;
  syncPlanet();
}
const duskHost = $('#duskStage');
let frameVisible = true, duskVisible = false;
function syncPlanet() {
  if (duskVisible) { field.setPlanet(dusk.screen); return; }
  if (frameVisible) { field.setPlanet(stage.screen); return; }
  field.setPlanet(null);
}
const queue = () => { if (!raf) raf = requestAnimationFrame(stepHero); };
addEventListener('scroll', queue, { passive: true });
addEventListener('resize', () => { if (intro?.active) intro.settle(); layoutHero(); queueSlots(); });
// The words' box too: the download row fills in after load, and the resting pair keeps clear of it. When the words' height
// changes after the first layout (the row arriving, a late font), the planet's limb and the marks' ring are placed again from
// the new bottom edge, so a mark can never be left standing on the words (the r17 phone overlap with "downloads").
{ let copyH = 0; const ro = new ResizeObserver(() => {
  const h = heroCopy.offsetHeight, moved = copyH && h !== copyH && !intro?.active && !intro?.pending; // the intro owns the planet until it settles; a change then is kept for the next pass
  if (!copyH || moved) copyH = h; // the first layout only records: the fonts-ready pass below places them
  if (moved) stage.set({ relayout: true });
  layoutHero(); if (moved) queueSlots();
}); ro.observe(frame); ro.observe(heroCopy); }
layoutHero();
// The resting pair rises once its two pictures have arrived, so the frame never shows an empty window. The rise is a CSS
// transition (the compositor runs it): a requestAnimationFrame tween here waited behind the planet's first drawing.
const arrived = (i) => (i.complete && i.naturalWidth ? Promise.resolve() : new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }));
Promise.all([appImg, appPhoneImg].map(arrived)).then(() => {
  if (reduced()) return;
  if (motionOn()) { appstage.dataset.arrive = ''; setTimeout(() => delete appstage.dataset.arrive, 900); }
  peekK = 1; paintHero(heroP ?? clamp(scrollY / range));
});
let planetSyncTimer = 0;
const syncPlanetLoop = () => {
  clearInterval(planetSyncTimer); planetSyncTimer = 0;
  if (!document.hidden && (frameVisible || duskVisible)) {
    planetSyncTimer = setInterval(syncPlanet, 500); // the planet's light moves too
  }
};
if (typeof IntersectionObserver !== 'undefined') {
  const planetIO = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.target === frame) frameVisible = e.isIntersecting;
      else if (e.target === duskHost) duskVisible = e.isIntersecting;
    }
    syncPlanet();
    syncPlanetLoop();
  });
  if (frame) planetIO.observe(frame);
  if (duskHost) planetIO.observe(duskHost);
}
document.addEventListener('visibilitychange', () => { syncPlanetLoop(); if (!document.hidden && (frameVisible || duskVisible)) syncPlanet(); });
syncPlanetLoop();

// ── The headline's first line: Round 2's scramble, in a line that cannot jiggle. Its height is fixed and the lead ("Run",
// "Review") and the varying words are placed by transform alone, so a swap lays nothing out. Each part's box eases to its new
// width while its letters resolve left to right, in the headline's own font. "Everywhere you go." never changes.
// Modes (?head= and the Lab's Headline row): range (default) every Agent and one phrase per feature, in a fresh order per visit;
// agents "Run <agent>"; era a static "A new era of software development." Reduced motion: the first phrase, still.
// The pool and this visit's order come from headline.js (a classic script after the h1 that already wrote the first phrase).
const HH = window.HappierHeadline;
const AGENTS = HH.AGENTS.map(([name]) => name), AGENT_IDS = Object.fromEntries(HH.AGENTS);
{ const slugs = Object.keys(FEATURE_PAGES).filter((k) => !FEATURE_PAGES[k].href), missing = slugs.filter((k) => !HH.FEATURES[k]); if (missing.length) console.warn('headline.js: no phrase for', missing); }
const HEADS = {
  range: { phrases: HH.order, sr: HH.sr('range') },
  agents: { phrases: HH.agentOrder, sr: HH.sr('agents') },
  era: { phrases: [{ lead: HH.ERA[0], vary: HH.ERA[1], mark: null }], sr: HH.sr('era'), still: true },
};
const HEAD_KEYS = Object.keys(HEADS);
let headMode = HH.mode; // decided by headline.js from ?head=, before paint
const h1 = $('#hero-h'), hl = $('#hl'), hl2 = $('#hero-h .hl2'), hlRun = $('#hlRun'), hlName = $('#hlName'), leadEl = $('#lead'), agentEl = $('#agent'), h1Sr = h1.querySelector('.sr'); let ai = 0;
const ruler = document.createElement('span'); ruler.setAttribute('aria-hidden', 'true'); ruler.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;left:0;top:0'; hl.appendChild(ruler);
const measure = (t) => { ruler.textContent = t; return ruler.getBoundingClientRect().width; };
const phrase = () => HEADS[headMode].phrases[ai];
let hlWidths = null;
// Phones may stack the line (the CSS owns the choice, `--hl-stack` on .hl), so the headline can be the hero's size instead
// of shrinking every phrase to fit "Orchestrate teams of agents." on one line. A pair that fits the column stays on one line;
// only a pair that cannot fit stacks, the lead over the varying words. When any phrase of this visit stacks, the line keeps
// two rows for every phrase, so the headline's box never changes height; a one-line pair and "Everywhere you go." then sit
// together in the middle of that box (half a row of space above and below), so neither gap reads as a hole.
let hlStacked = false, hlAvail = 0, hlRows = 1;
const pairWidths = (ph) => {
  hlWidths ??= new Map();
  const wOf = (t) => { if (!hlWidths.has(t)) hlWidths.set(t, measure(t)); return hlWidths.get(t); };
  const lead = wOf(ph.lead), gap = wOf(ph.lead + ' ') - lead, w = wOf(ph.vary);
  return { lead, gap, w, fits: !hlStacked || lead + gap + w <= hlAvail };
};
function placeName(ph) {
  const { lead, gap, w, fits } = pairWidths(ph), x = -(lead + gap + w) / 2, lh = hl.clientHeight / hlRows;
  const centred = fits && hlRows === 2; // a one-line pair in a two-row box: the pair and line two centre in the box
  const yPair = centred ? lh / 2 : 0;
  const [xRun, yRun, xName, yName] = fits ? [x, yPair, x + lead + gap, yPair] : [-lead / 2, 0, -w / 2, lh];
  hl2.style.translate = centred ? `0 ${(-lh / 2).toFixed(2)}px` : ''; // `translate`, so the intro's own transform on line two stays separate
  hlRun.style.transform = `translate3d(${xRun.toFixed(2)}px, ${yRun.toFixed(2)}px, 0)`; hlName.style.transform = `translate3d(${xName.toFixed(2)}px, ${yName.toFixed(2)}px, 0)`;
  leadEl.style.width = (lead + 1).toFixed(2) + 'px'; agentEl.style.width = (w + 1).toFixed(2) + 'px';
}
// One size for the whole headline, from the widest line this mode can show (never the current phrase), so a swap never resizes.
function fitHeadline() {
  h1.style.fontSize = ''; const base = parseFloat(getComputedStyle(h1).fontSize); hlWidths = null;
  hlStacked = headMode !== 'era' && getComputedStyle(hl).getPropertyValue('--hl-stack').trim() === '1';
  const copyCs = getComputedStyle(heroCopy), avail = heroCopy.clientWidth - parseFloat(copyCs.paddingLeft) - parseFloat(copyCs.paddingRight);
  hlAvail = avail - 4;
  const phrases = headMode === 'era' ? [] : HEADS[headMode].phrases, split = phrases.map((p) => !pairWidths(p).fits);
  const lines = headMode === 'era' ? HH.ERA : phrases.flatMap((p, i) => (split[i] ? [p.lead, p.vary] : [`${p.lead} ${p.vary}`]));
  const widest = Math.max(measure('Everywhere you go.'), ...lines.map(measure)), k = Math.min(1, hlAvail / widest);
  if (k < 1) h1.style.fontSize = (base * k).toFixed(2) + 'px';
  hlRows = split.some(Boolean) ? 2 : 1; hl.dataset.rows = String(hlRows); // the CSS reserves the rows (a phone only)
  hlWidths = null;
}
function renderHead() {
  const era = headMode === 'era'; hl.toggleAttribute('data-mode', era); if (era) hl.dataset.mode = 'era'; else delete hl.dataset.mode; h1.dataset.head = headMode;
  hl.querySelector('.hl__era')?.remove();
  if (era) hl.insertAdjacentHTML('afterbegin', HH.eraHTML);
  headGen++; h1Sr.textContent = HEADS[headMode].sr; ai = 0; const ph = phrase(); leadEl.textContent = ph.lead; agentEl.textContent = ph.vary;
  fitHeadline(); settleName(); marks?.highlight(ph.mark);
}
function settleName() { hlWidths = null; hl.setAttribute('data-still', ''); placeName(phrase()); hl.dataset.placed = ''; requestAnimationFrame(() => requestAnimationFrame(() => hl.removeAttribute('data-still'))); }
const LOWER = 'abcdefghknopqrsuvxyz', UPPER = 'ABCDEGHKNOPRSUVXZ'; let swapping = 0, headGen = 0; // headGen: a mode change cancels scrambles in flight
// A part's letters resolve left to right; spaces and punctuation settle as themselves.
function scrambleTo(el, text, duration) {
  const from = el.textContent; if (from === text) return; const len = Math.max(from.length, text.length); const t0 = performance.now(), gen = headGen; swapping++;
  const pick = (ref) => { if (ref && /[^A-Za-z]/.test(ref)) return ref; const set = ref && ref === ref.toUpperCase() ? UPPER : LOWER; return set[(Math.random() * set.length) | 0]; };
  const tick = (now) => {
    if (gen !== headGen) { swapping--; return; }
    const p = Math.min(1, (now - t0) / duration); let out = '';
    for (let i = 0; i < len; i++) {
      const settle = (i / len) * 0.62 + 0.38;
      if (p >= settle) out += text[i] ?? '';
      else if (p > settle - 0.36) out += (text[i] === ' ' || from[i] === ' ') && p > settle - 0.12 ? ' ' : pick(text[i] ?? from[i]);
      else out += from[i] ?? '';
    }
    el.textContent = out;
    if (p < 1) requestAnimationFrame(tick); else { el.textContent = text; swapping--; }
  };
  requestAnimationFrame(tick);
}
function swapTo(ph, duration = 640) { placeName(ph); marks.highlight(ph.mark); scrambleTo(leadEl, ph.lead, duration * 0.8); scrambleTo(agentEl, ph.vary, duration); }
// Held while the pointer is on the headline or focus is in the hero's words, while hidden, scrolled away, or during the intro.
let headHold = false;
h1.addEventListener('pointerenter', () => { headHold = true; }); h1.addEventListener('pointerleave', () => { headHold = false; });
heroCopy.addEventListener('focusin', () => { headHold = true; }); heroCopy.addEventListener('focusout', () => { headHold = false; });
setInterval(() => { if (HEADS[headMode].still || headHold || document.hidden || !motionOn() || swapping || intro?.active || intro?.pending || scrollY > innerHeight * 0.3) return; ai = (ai + 1) % HEADS[headMode].phrases.length; swapTo(phrase()); }, 3200);

// ── Provider marks: the real logos (the page's own #m-* symbols) in dots, on slots that never touch the copy ───────────
// The dome draws the Agents that have a symbol in the page's sprite (SLOT_ORDER below); the rest are headline phrases only.
const MARK_ITEMS = AGENTS.flatMap((n) => { const id = AGENT_IDS[n], sym = document.getElementById('m-' + id); return sym ? [{ id, name: n, viewBox: sym.getAttribute('viewBox'), markup: sym.innerHTML }] : []; });
marks = createMarks($('#world'), { items: MARK_ITEMS, theme: theme(), motion: motionOn() });
// Which mark sits where: stable and hand-ordered, so the best-known marks land nearest the words on every width.
const SLOT_ORDER = ['claude', 'codex', 'opencode', 'antigravity', 'cursor', 'copilot', 'pi', 'kimi', 'qwen', 'grok', 'kiro', 'auggie', 'kilo'];
const jitter = (i, k) => (((i * 2654435761 + k * 40503) >>> 0) % 1000) / 1000 - 0.5;
// r5's placement: flanks and across the planet's cap. Kept as ?logos=over.
function slotsOver() {
  const g = stage.rest; if (!g) return null;
  const W = g.W, F = g.H, fr = frame.getBoundingClientRect(), small = W < 700;
  const size = small ? 20 : W < 1100 ? 25 : 28, pitch = small ? 1.5 : 1.75;
  const copy = [...heroCopy.querySelectorAll('.hl2, .hero__sub, .dla__row, .dla__foot')].map((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); }).reduce((a, r) => ({ l: Math.min(a.l, r.left), r: Math.max(a.r, r.right), b: Math.max(a.b, r.bottom) }), { l: 1e9, r: -1e9, b: -1e9 });
  const copyL = copy.l - fr.left, copyR = copy.r - fr.left, limb = g.cy - g.R, slots = [];
  const capH = reduced() ? Math.min(F - limb, 190) : F - limb; // reduced motion: the window sits under the cap, so only the part above it counts
  const room = Math.min(copyL, W - copyR) - 28;
  const place = (x, y, sway) => { const a = Math.atan2(x - g.cx, g.cy - y), r = Math.hypot(x - g.cx, g.cy - y), i = slots.length; slots.push({ id: SLOT_ORDER[i], x, y, a, r, size, swing: sway / r, wob: small ? 3 : 7, T: 30 + (jitter(i, 7) + 0.5) * 22, ph: (jitter(i, 3) + 0.5) * 6.28 }); };
  // Flanks: beside the words, only where there is real room for a mark and its sway.
  let flank = [];
  if (!small && room > size + 40) {
    const lx = (t) => 18 + size / 2 + t * Math.max(0, room - size - 40), rx = (t) => W - lx(t);
    flank = [[lx(0.9), F * 0.17], [rx(0.75), F * 0.13], [lx(0.25), F * 0.4], [rx(0.2), F * 0.36], [lx(0.8), F * 0.62], [rx(0.85), F * 0.6]];
  }
  // The cap: rows along the planet's face, as many as fit, wider rows lower down.
  const rows = Math.max(1, Math.min(4, Math.floor(capH / (size + (small ? 16 : 26)))));
  // Only as many marks as the cap can hold without touching: a short window shows fewer, never a heap.
  const fit = rows * Math.max(1, Math.floor((Math.min(W, 2 * Math.sqrt(Math.max(1, g.R * g.R - (g.R - capH * 0.5) ** 2))) * 0.86) / (size + (small ? 14 : 34))));
  const total = Math.min(fit, 13 - flank.length); const weight = Array.from({ length: rows }, (_, r) => 0.72 + r * 0.42), sum = weight.reduce((a, b) => a + b, 0);
  const counts = weight.map((w) => Math.max(1, Math.round((w / sum) * total))); let extra = total - counts.reduce((a, b) => a + b, 0);
  for (let r = rows - 1; extra !== 0 && r >= 0; r -= 1) { counts[r] += Math.sign(extra); extra -= Math.sign(extra); if (r === 0 && extra) r = rows; }
  counts.forEach((n, r) => {
    const y0 = limb + ((r + 0.62) / (rows + 0.1)) * capH;
    const half = Math.min(Math.sqrt(Math.max(1, g.R * g.R - (g.cy - y0) ** 2)), W / 2 - size * 0.7 - 10) * (small ? 0.86 : 0.8);
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? 0 : -1 + (2 * i) / (n - 1), k = slots.length;
      const x = g.cx + u * half + jitter(k, 11) * half * (n > 1 ? (small ? 0.4 : 1.1) / n : 0.3), y = y0 + jitter(k, 5) * (capH / rows) * (small ? 0.14 : 0.34);
      place(x, y, small ? 10 : 34);
    }
  });
  flank.forEach(([x, y]) => place(x, y, 12));
  return { slots, g, pitch };
}
// Where the words are, in frame pixels. Everything that places a mark steers clear of this.
function copyBox() {
  const fr = frame.getBoundingClientRect();
  const b = [...heroCopy.querySelectorAll('.eyebrow, .hl, .hl2, .hero__sub, .dla__row, .dla__foot')].map((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); }).reduce((a, r) => ({ l: Math.min(a.l, r.left), r: Math.max(a.r, r.right), t: Math.min(a.t, r.top), b: Math.max(a.b, r.bottom) }), { l: 1e9, r: -1e9, t: 1e9, b: -1e9 });
  return { l: b.l - fr.left, r: b.r - fr.left, t: b.t - fr.top, b: b.b - fr.top };
}
const polarSlot = (g, x, y, extra) => ({ x, y, a: Math.atan2(x - g.cx, g.cy - y), r: Math.hypot(x - g.cx, g.cy - y), ...extra });
const haloOf = (g) => g.R * HERO_PLANET.halo;
// The phone's ring: every mark on one arc above the limb. Only a few fit on screen, so the ring turns to bring the named one to the top.
function slotsDial(g, size) {
  const r = g.R + haloOf(g) + size * 0.5 + 3, step = (size + 15) / r;
  const slots = SLOT_ORDER.map((id, i) => { const k = i === 0 ? 0 : (i % 2 ? (i + 1) / 2 : -i / 2); const a = k * step; return { id, x: g.cx + r * Math.sin(a), y: g.cy - r * Math.cos(a), a, r, size, swing: 0, wob: 0, T: 40, ph: 0, dial: true }; });
  return { slots, g, pitch: 1.5 };
}
// Around (the default): two loose rings hugging the planet's shoulders, outside its atmosphere, best-known marks nearest the top.
function slotsAround() {
  const g = stage.rest; if (!g) return null; const W = g.W, F = g.H, small = W < 700, size = small ? 20 : W < 1100 ? 25 : 28; if (small) return slotsDial(g, size);
  const box = copyBox(), margin = 26, halo = haloOf(g), out = [];
  const free = (x, y) => x > size * 0.6 + 8 && x < W - size * 0.6 - 8 && y > size * 0.6 + 6 && y < F - size * 0.55 - 6 && !(x > box.l - margin - size / 2 && x < box.r + margin + size / 2 && y < box.b + margin * 0.6 + size / 2);
  [g.R + halo + size * 0.5 + 6, g.R + halo + size * 1.72 + 12, g.R + halo + size * 2.95 + 18].forEach((r, ring) => {
    const step = (size + (W < 1100 ? 30 : 42)) / r, off = ring % 2 ? step / 2 : 0;
    for (const side of [-1, 1]) for (let a = off + step / 2; a < 1.45; a += step) { const x = g.cx + side * r * Math.sin(a), y = g.cy - r * Math.cos(a); if (free(x, y)) out.push({ x, y, a, ring, side }); }
  });
  // Closest to the headline first, ring by ring, alternating sides so neither shoulder fills before the other.
  out.sort((p, q) => (p.ring - q.ring) || (p.a - q.a) || (p.side - q.side));
  const left = out.filter((c) => c.side < 0), right = out.filter((c) => c.side > 0), chosen = []; while (chosen.length < 13 && (left.length || right.length)) { if (left.length) chosen.push(left.shift()); if (chosen.length < 13 && right.length) chosen.push(right.shift()); }
  const slots = chosen.map((c, i) => polarSlot(g, c.x, c.y, { id: SLOT_ORDER[i], size, swing: 9 / Math.hypot(c.x - g.cx, c.y - g.cy), wob: 3, T: 34 + (jitter(i, 7) + 0.5) * 22, ph: (jitter(i, 3) + 0.5) * 6.28 }));
  return { slots, g, pitch: 1.75 };
}
// Orbit: one ring in a lane above the limb, turning slowly. The ring wraps below the frame's edge, where nobody sees the jump.
// The default since r17, on every width: the marks are satellites on the planet's horizon, evenly spaced on one ring just
// outside its atmosphere, drifting slowly along it. The ring's highest point sits under the words (sunrise leaves that lane),
// so no mark ever crosses them. `depth` is the angle where the ring leaves the frame (its side or its foot): a mark shrinks
// and dims toward it, like something going round the far side. Where more marks than fit are on the ring (a phone), the rest
// travel unseen beyond the frame and come round; the wrap always happens out of sight.
function slotsOrbit() {
  const g = stage.rest; if (!g) return null; const W = g.W, F = g.H, size = orbitSize(W);
  const r = g.R + haloOf(g) + size / 2 + 4;
  const side = r > W / 2 + size ? Math.asin((W / 2 + size) / r) : Math.PI / 2; // where the ring leaves past the frame's side
  const foot = Math.acos(clamp((g.cy - F - size) / r, -1, 1)); // where it leaves past the frame's foot
  const edge = Math.min(side, foot, 1.5), n = SLOT_ORDER.length;
  const step = Math.max((2 * edge) / n, (size + (W < 700 ? 16 : 30)) / r), span = Math.max(2 * edge, n * step);
  // Best-known marks start nearest the top, alternating sides; the ring then carries them all round.
  const slots = SLOT_ORDER.map((id, i) => { const a = (i === 0 ? 0 : i % 2 ? (i + 1) / 2 : -i / 2) * step; return { id, x: g.cx + r * Math.sin(a), y: g.cy - r * Math.cos(a), a, r, size, swing: 0, wob: 0, T: 40, ph: 0, spin: 0.0105, wrap: [-span / 2, span / 2], depth: edge }; });
  return { slots, g, pitch: W < 700 ? 1.5 : 1.75 };
}
// Sky: wide, around the headline and the planet, on hand-picked spots. A spot that would touch the words or the disc is dropped, so a short window shows fewer.
function slotsSky() {
  const g = stage.rest; if (!g) return null; const W = g.W, F = g.H, small = W < 700, size = small ? 20 : W < 1100 ? 25 : 30; if (small) return slotsDial(g, size);
  const SPOTS = [[0.21, 0.12], [0.8, 0.09], [0.1, 0.24], [0.9, 0.27], [0.19, 0.38], [0.82, 0.42], [0.06, 0.48], [0.95, 0.56], [0.13, 0.63], [0.87, 0.74], [0.035, 0.76], [0.965, 0.9], [0.07, 0.92], [0.29, 0.05], [0.71, 0.04], [0.02, 0.12], [0.98, 0.14]];
  const box = copyBox(), halo = haloOf(g), slots = [];
  for (const [fx, fy] of SPOTS) {
    const x = fx * W, y = fy * F; if (x < size * 0.7 || x > W - size * 0.7) continue; if (x > box.l - 22 - size / 2 && x < box.r + 22 + size / 2 && y < box.b + size) continue;
    if (Math.hypot(x - g.cx, y - g.cy) < g.R + halo + size * 0.6) continue; if (slots.length >= 13) break;
    const i = slots.length; slots.push(polarSlot(g, x, y, { id: SLOT_ORDER[i], size, swing: 12 / Math.hypot(x - g.cx, y - g.cy), wob: 5, T: 34 + (jitter(i, 7) + 0.5) * 22, ph: (jitter(i, 3) + 0.5) * 6.28 }));
  }
  return { slots, g, pitch: 1.75 };
}
// Float (the r8 default): the marks spread loosely through the lower left and lower right of the hero, beside the planet's
// shoulders and flanks and never above the buttons' bottom edge, so the headline keeps the eye. `?logos=high` is the first r8
// version, high in the side voids beside the words. Each mark drifts slowly on its own small loop. Spots come from a seeded best-candidate pick, so they are spread out,
// the same on every load, and a narrow window shows fewer rather than a heap. Nothing may come within its drift of the words,
// the buttons or the planet's atmosphere. Phones: two loose staggered rows in the band between the words and the limb.
function slotsFloat(high = false) {
  const g = stage.rest; if (!g) return null; const W = g.W, F = g.H, small = W < 700;
  const size = small ? 22 : W < 1100 ? 26 : state.logos === 'high' ? 32 : 28, box = copyBox(), halo = haloOf(g);
  let seed = 7; const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  if (small) {
    const top = box.b + 16 + size / 2, bottom = g.cy - g.R - halo - 8 - size / 2, band = bottom - top;
    const rows = band > size * 1.4 ? 2 : 1, pad = 16 + size / 2, per = Math.max(3, Math.floor((W - 2 * pad) / (size + 22)) + 1);
    const slots = []; let k = 0;
    for (let r = 0; r < rows && k < 13; r++) {
      const y = rows === 1 ? (top + bottom) / 2 : top + (r / (rows - 1)) * band, n = r % 2 ? per - 1 : per, inset = r % 2 ? (W - 2 * pad) / (per - 1) / 2 : 0;
      for (let i = 0; i < n && k < 13; i++, k++) { const x = pad + inset + (n === 1 ? 0.5 : i / (per - 1)) * (W - 2 * pad) + (rand() - 0.5) * 10, yy = y + (rand() - 0.5) * Math.min(14, band * 0.3); slots.push({ id: SLOT_ORDER[k], x, y: yy, size, float: true, ax: 3, ay: 2.5, T: 16 + rand() * 10, ph: rand() * 6.28 }); }
    }
    return { slots, g, pitch: 1.5 };
  }
  const ax = high ? 14 : 9, ay = high ? 10 : 7, keep = 34, edge = 22; // drift, clearance from the words, clearance from the frame
  const rim = g.R + halo + (high ? size * 1.6 + ay + 12 : size * 0.45 + ay); // outside the atmosphere, with the drift
  const clearOfPlanet = (x, y) => Math.hypot(x - g.cx, y - g.cy) > rim;
  const clearOfCopy = (x, y) => x < box.l - keep - ax - size / 2 || x > box.r + keep + ax + size / 2 || y > box.b + keep + ay + size / 2 || y < box.t - keep - size / 2;
  // Two zones: the outer columns beside the words, from under the frame's top down to the install line, higher than the planet.
  const floor = Math.min(box.b + 24, g.cy - g.R - halo - size);
  const top = box.b + 18 + ay + size / 2; // low: below the buttons and the install line
  const inFrame = (x, y) => x > edge + ax + size / 2 && x < W - edge - ax - size / 2 && y > edge + ay + size / 2 && y < F - edge - ay - size / 2;
  const ok = high ? (x, y) => inFrame(x, y) && y < Math.max(floor, box.t + 120) && clearOfCopy(x, y) && clearOfPlanet(x, y)
    : (x, y) => inFrame(x, y) && y > top && clearOfPlanet(x, y);
  const pts = [], minGap = size * (high ? 2.3 : 1.75);
  for (let n = 0; n < 13; n++) {
    let best = null, bestD = -1;
    for (let c = 0; c < 90; c++) {
      const x = rand() * W, y = rand() * F; if (!ok(x, y)) continue;
      // Spread: distance to the nearest mark, with the sides balanced and the words' own edge counted as a neighbour.
      // Low: the atmosphere counts as a neighbour too, so the marks spread into the space instead of lining up along the arc.
      let d = high ? Math.min(Math.abs(x - (x < g.cx ? box.l : box.r)) * 1.6 + 40, Math.abs(y - edge) * 2.2 + 40) : (Math.hypot(x - g.cx, y - g.cy) - rim) * 1.5 + 30;
      for (const p of pts) d = Math.min(d, Math.hypot(p.x - x, (p.y - y) * 1.15));
      const side = x < g.cx ? -1 : 1, bal = pts.filter((p) => (p.x < g.cx ? -1 : 1) === side).length - pts.filter((p) => (p.x < g.cx ? -1 : 1) !== side).length;
      d -= Math.max(0, bal) * size;
      if (d > bestD) { bestD = d; best = { x, y }; }
    }
    if (!best || bestD < minGap) break;
    pts.push(best);
  }
  // Best-known marks nearest the headline.
  const hy = high ? box.t + (box.b - box.t) * 0.3 : box.b; pts.sort((p, q) => Math.hypot(p.x - g.cx, p.y - hy) - Math.hypot(q.x - g.cx, q.y - hy));
  const slots = pts.map((p, i) => ({ id: SLOT_ORDER[i], x: p.x, y: p.y, size, float: true, ax: ax * (0.6 + rand() * 0.4), ay: ay * (0.6 + rand() * 0.4), T: 22 + rand() * 16, ph: rand() * 6.28 }));
  return { slots, g, pitch: 1.75 };
}
// Dome (the default r9 to r16): on each side a soft dome, its crest at the height of the download buttons, halfway between the
// frame's edge and the planet's shoulder, falling toward the outer edge and toward the planet. The marks scatter loosely under
// it, thickest near the curve and thinning out below, never in rows: a seeded best-of-a-few pick (not best-of-many, which
// spaces them like a grid) with a hard floor so no two marks ever touch, even at the far ends of their drift. Nothing comes
// within its drift of the words, the buttons, the install line or the planet's atmosphere. Phones keep r8's two loose rows.
function slotsDome() {
  const g = stage.rest; if (!g) return null; const W = g.W, F = g.H; if (W < 700) return slotsFloat(false);
  const size = W < 1100 ? 26 : 28, box = copyBox(), halo = haloOf(g), ax = 8, ay = 6, keep = 26, edge = 22;
  const fr = frame.getBoundingClientRect(), row = heroCopy.querySelector('.dla__row').getBoundingClientRect();
  const crestY = (row.top + row.bottom) / 2 - fr.top; // the crest: level with the buttons' row; a mark's top stays under it
  const hr = g.R + halo, rim = hr + size * 0.5 + ay + 4;
  const shoulderY = box.b + 48, half = Math.sqrt(Math.max(0, hr * hr - (g.cy - shoulderY) ** 2)); // where each dome meets the planet's atmosphere
  const domes = [-1, 1].map((side) => {
    const outer = side < 0 ? edge : W - edge, inner = g.cx + side * half, crest = (outer + inner) / 2;
    return { side, crest, wOut: Math.abs(crest - outer), wIn: Math.abs(inner - crest), dOut: Math.abs(crest - outer) * 0.55, dIn: Math.max(30, shoulderY - crestY) };
  });
  const curve = (d, x) => { const out = (x - d.crest) * d.side < 0, u = (x - d.crest) / (out ? d.wOut : d.wIn); return crestY + (out ? d.dOut : d.dIn) * u * u; };
  const pad = size / 2 + 4;
  const inFrame = (x, y) => x > edge + ax + pad && x < W - edge - ax - pad && y < F - edge - ay - pad;
  const clearOfCopy = (x, y) => x < box.l - keep - ax - pad || x > box.r + keep + ax + pad || y > box.b + keep + ay + pad;
  const ok = (d, x, y) => inFrame(x, y) && y > curve(d, x) + size / 2 && Math.hypot(x - g.cx, y - g.cy) > rim && clearOfCopy(x, y);
  let seed = 11; const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const floor = size + 2 * ax + 14; // centre to centre: two marks drifting toward each other still keep a gap
  const pts = [];
  for (let n = 0; n < 13; n++) {
    const d = domes[n % 2], lo = d.side < 0 ? edge : Math.max(box.r, d.crest - d.wIn * 1.2), hi = d.side < 0 ? Math.min(box.l, d.crest + d.wIn * 1.2) : W - edge; // each dome keeps to its own side of the words
    let best = null, bestD = -1, tries = 0;
    for (let c = 0; c < 7 && tries < 500; tries++) {
      const x = lo + rand() * (hi - lo), top = curve(d, x), y = top + (F - edge - top) * rand() ** 1.7; // thickest near the dome
      if (!ok(d, x, y)) continue; c++;
      let s = (Math.hypot(x - g.cx, y - g.cy) - rim) * 2 + size; // the atmosphere is a neighbour, so marks do not line up along it
      for (const p of pts) s = Math.min(s, Math.hypot(p.x - x, p.y - y));
      if (s < floor) { c--; continue; }
      if (s > bestD) { bestD = s; best = { x, y }; }
    }
    if (best) pts.push(best);
  }
  // Best-known marks nearest the headline.
  pts.sort((p, q) => Math.hypot(p.x - g.cx, p.y - box.b) - Math.hypot(q.x - g.cx, q.y - box.b));
  const slots = pts.map((p, i) => ({ id: SLOT_ORDER[i], x: p.x, y: p.y, size, float: true, ax: ax * (0.6 + rand() * 0.4), ay: ay * (0.6 + rand() * 0.4), T: 22 + rand() * 16, ph: rand() * 6.28 }));
  return { slots, g, pitch: 1.75 };
}
const SLOTTERS = { dome: slotsDome, float: () => slotsFloat(false), high: () => slotsFloat(true), around: slotsAround, orbit: slotsOrbit, sky: slotsSky, over: slotsOver };
let slotTimer = 0;
function queueSlots() { clearTimeout(slotTimer); slotTimer = setTimeout(() => { const s = SLOTTERS[state.logos](); if (s) { marks.layer.dataset.logos = state.logos; marks.setSlots(s.slots, s.g, s.pitch).then(() => marks.highlight(phrase().mark)); } }, 120); }
renderHead(); document.fonts?.ready.then(() => { fitHeadline(); settleName(); stage.set({ relayout: true }); layoutHero(); queueSlots(); }); addEventListener('resize', () => { fitHeadline(); settleName(); });

// ── Dot icons: every [data-dot-icon] canvas, painted once per theme ─────────────────────────────────────────────────
function paintIcons() {
  document.querySelectorAll('canvas[data-dot-icon]').forEach((c) => paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size: +(c.dataset.size || 56), theme: theme(), pitch: +(c.dataset.pitch || (+(c.dataset.size || 56) < 40 ? 1.9 : 2.5)), depth: +(c.dataset.size || 56) < 40 ? 0.9 : 2, accent: c.dataset.accent ? +c.dataset.accent : 0 }));
}

// ── Downloads: one lead for this visitor, the rest quieter, the command as a line. URLs and platforms: downloads.js ─────────
const { DESKTOP_PLATFORMS, DESKTOP_RELEASES_PAGE, LINUX_APPIMAGE_REQUIREMENTS_URL, APP_STORE_URL, ANDROID_PLAY_URL, ANDROID_APK_URL, WEB_APP_URL, INSTALL_COMMAND_UNIX, INSTALL_COMMAND_WINDOWS, DOWNLOAD_TOTAL, fetchDownloadTotal, detectPlatform, readArchitecture } = DL_SRC;
const BRAND = {
  apple: { viewBox: '0 0 24 24', markup: '<path d="M17.0473 12.7227C17.0763 15.8597 19.8 16.9047 19.83 16.917C19.807 16.9897 19.402 18.405 18.387 19.866C17.508 21.131 16.598 22.391 15.165 22.416C13.756 22.441 13.302 21.586 11.692 21.586C10.082 21.586 9.578 22.391 8.244 22.441C6.86 22.491 5.808 21.067 4.92 19.807C3.106 17.228 1.72 12.515 3.582 9.337C4.506 7.755 6.161 6.752 7.957 6.727C9.317 6.702 10.601 7.62 11.432 7.62C12.262 7.62 13.821 6.517 15.461 6.682C16.149 6.71 18.078 6.961 19.317 8.79C19.217 8.852 17.022 10.118 17.047 12.7227M14.39 4.95C15.123 4.064 15.617 2.83 15.482 1.6C14.434 1.642 13.166 2.297 12.408 3.182C11.728 3.967 11.134 5.221 11.293 6.427C12.46 6.518 13.656 5.836 14.39 4.95"/>' },
  android: { viewBox: '0 0 24 24', markup: '<path d="M6.8 8.2h10.4a.6.6 0 0 1 .6.6v7.4a1.4 1.4 0 0 1-1.4 1.4H7.6a1.4 1.4 0 0 1-1.4-1.4V8.8a.6.6 0 0 1 .6-.6Z"/><rect x="3" y="8.6" width="2.3" height="6.6" rx="1.15"/><rect x="18.7" y="8.6" width="2.3" height="6.6" rx="1.15"/><rect x="8" y="17.8" width="2.3" height="4.4" rx="1.15"/><rect x="13.7" y="17.8" width="2.3" height="4.4" rx="1.15"/><path d="M8.4 7.1a4.2 4.2 0 0 1 7.2 0" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><circle cx="9.6" cy="5.4" r="0.62"/><circle cx="14.4" cy="5.4" r="0.62"/><path d="M8.5 3 7.8 1.9M15.5 3l.7-1.1" fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round"/>' },
  monitor: { viewBox: '0 0 24 24', markup: '<g fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M9 21h6M12 17v4"/></g>' },
  windows: { viewBox: '0 0 24 24', markup: '<path d="M3 5.4 10.6 4.3v7.2H3zM11.6 4.2 21 2.9v8.6h-9.4zM3 12.5h7.6v7.2L3 18.6zM11.6 12.5H21v8.6l-9.4-1.3z"/>' },
};
const CHEV = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const ARROW = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const COPY_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
const platform = detectPlatform(), handheld = ['ios', 'ipados', 'android'].includes(platform);
const isMobileStore = { ios: 'app-store', ipados: 'app-store', android: 'google-play' }[platform];
let arch = 'unknown';
const OS_NAME = { mac: 'macOS', windows: 'Windows', linux: 'Linux' };
const desktopTarget = () => {
  if (platform === 'mac') return arch === 'arm64' ? 'mac-arm64' : arch === 'x86_64' ? 'mac-x86_64' : null; // Safari cannot say which chip: guessing would hand Intel builds to M-series Macs
  if (platform === 'windows') return 'win-x86_64';
  if (platform === 'linux') return arch === 'arm64' ? null : 'linux-x86_64';
  return null;
};
const desktopIcon = () => (platform === 'mac' ? 'apple' : platform === 'windows' ? 'windows' : 'monitor');
const iconCanvas = (id, size = 24) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
// While the alpha is not out (ALPHA_MODE, the site's one launch switch), the one action is joining the 0.3 Alpha (the shared
// waitlist dialog, [data-open-waitlist]), with one quiet link to the 0.2 site for anyone who came for the released app. The
// download count stays out: it counts 0.2, and the proof row right under the hero already carries it. After launch the
// visitor's own download leads again.
function ctaHTML(place) {
  if (ALPHA_MODE) return `<div class="dla"><div class="dla__row"><div class="dlb dlb--lead"><button type="button" class="dlb__go" data-open-waitlist="home-${place}"><span>Join 0.3 Alpha</span></button></div></div><a class="dla__web" href="${ZERO_TWO.href}" target="_blank" rel="noopener">${ZERO_TWO.ask} ${ZERO_TWO.go} ${ARROW}</a></div>`;
  const lead = !handheld;
  const target = DESKTOP_PLATFORMS.find((p) => p.id === desktopTarget());
  const desktopLabel = OS_NAME[platform] ? `Download for ${OS_NAME[platform]}` : 'Download the desktop app';
  const desktop = `<div class="dlb${lead ? ' dlb--lead' : ''}">${target
    ? `<a href="${target.href}" data-dl-main>${iconCanvas(desktopIcon())}<span>${desktopLabel}</span></a>`
    : `<button type="button" class="dlb__go" data-dl-open="desktop">${iconCanvas(desktopIcon())}<span>${desktopLabel}</span></button>`}<button class="dlb__more" type="button" data-dl-open="desktop" aria-haspopup="menu" aria-expanded="false" aria-label="All desktop downloads">${CHEV}</button></div>`;
  const store = `<div class="dlb${isMobileStore === 'app-store' ? ' dlb--lead' : ''}"><a href="${APP_STORE_URL}" target="_blank" rel="noopener">${iconCanvas('apple')}<span>App Store</span></a></div>`;
  const play = `<div class="dlb${isMobileStore === 'google-play' ? ' dlb--lead' : ''}"><a href="${ANDROID_PLAY_URL}" target="_blank" rel="noopener">${iconCanvas('android')}<span>Google Play</span></a><button class="dlb__more" type="button" data-dl-open="android" aria-haspopup="menu" aria-expanded="false" aria-label="Other Android downloads">${CHEV}</button></div>`;
  const web = `<a class="dla__web" href="${WEB_APP_URL}" target="_blank" rel="noopener">Web app ${ARROW}</a>`;
  const cmd = platform === 'windows' ? INSTALL_COMMAND_WINDOWS : INSTALL_COMMAND_UNIX;
  // A phone needs its store; the desktop builds are a line away in #apps, and the command is for the computer that runs the agents.
  const row = handheld ? (platform === 'android' ? play : store) + web + `<a class="dla__web" href="#apps">All downloads ${ARROW}</a>` : desktop + store + play + web;
  return `<div class="dla"><div class="dla__row">${row}</div>
    <div class="dla__foot"><span class="dla__cli">${handheld ? '<em>On your computer</em>' : ''}<b>$</b><span>${esc(cmd)}</span><button type="button" data-copy="${esc(cmd)}" aria-label="Copy the install command">${COPY_ICON}<span class="label">Copy</span></button></span>${place === 'hero' ? `<span class="dla__count" title="stats.happier.dev">${DOWNLOAD_TOTAL.toLocaleString('en')} downloads</span>` : ''}</div></div>`;
}
const NAV_ROWS = () => `<a role="menuitem" href="${APP_STORE_URL}" target="_blank" rel="noopener"><b>App Store</b><small>iPhone and iPad</small></a><a role="menuitem" href="${ANDROID_PLAY_URL}" target="_blank" rel="noopener"><b>Google Play</b><small>Android</small></a><a role="menuitem" href="${ANDROID_APK_URL}"><b>Android APK</b><small>Direct download</small></a><a role="menuitem" href="${WEB_APP_URL}" target="_blank" rel="noopener"><b>Web app</b><small>cloud.happier.dev</small></a>`;
const menu = document.createElement('div'); menu.className = 'dlmenu glass'; menu.hidden = true; menu.setAttribute('role', 'menu'); document.body.appendChild(menu);
let menuFrom = null;
function menuHTML(kind) {
  if (kind === 'all') return `${DESKTOP_PLATFORMS.map((p) => `<a role="menuitem" href="${p.href}"><b>${p.label}</b>${p.id === desktopTarget() ? '<i>Detected</i>' : ''}<small>${p.sublabel}</small></a>`).join('')}<hr>${NAV_ROWS()}<hr><a class="dlmenu__foot" role="menuitem" href="#get-started">Install on the computer with your code</a>`;
  if (kind === 'android') return `<a role="menuitem" href="${ANDROID_PLAY_URL}" target="_blank" rel="noopener"><b>Google Play</b><small>Android</small></a><a role="menuitem" href="${ANDROID_APK_URL}"><b>Android APK</b><small>Direct download</small></a>`;
  const t = desktopTarget(); const macUnknown = platform === 'mac' && !t;
  const hint = macUnknown ? '<p>Pick your Mac: Apple menu &gt; About This Mac shows the chip.</p>' : '';
  const rows = DESKTOP_PLATFORMS.map((p) => `<a role="menuitem" href="${p.href}"><b>${p.label}</b>${p.id === t ? '<i>Detected</i>' : macUnknown && p.id.startsWith('mac') ? '<i>Your Mac</i>' : ''}<small>${p.sublabel}</small></a>`).join('');
  return `${hint}${rows}<hr><a class="dlmenu__foot" role="menuitem" href="${LINUX_APPIMAGE_REQUIREMENTS_URL}" target="_blank" rel="noopener">Linux AppImage requirements</a><a class="dlmenu__foot" role="menuitem" href="${DESKTOP_RELEASES_PAGE}" target="_blank" rel="noopener">Every build, with checksums and signatures</a>`;
}
function closeMenu(focus) { if (menu.hidden) return; menu.hidden = true; menuFrom?.setAttribute('aria-expanded', 'false'); if (focus) menuFrom?.focus(); menuFrom = null; }
function openMenu(btn, kind) {
  const anchor = btn.closest('.dlb') || btn, r = anchor.getBoundingClientRect();
  menu.innerHTML = menuHTML(kind); menu.hidden = false; menuFrom = anchor.querySelector?.('.dlb__more') || btn; menuFrom.setAttribute('aria-expanded', 'true');
  const m = menu.getBoundingClientRect(), up = r.bottom + 6 + m.height > innerHeight - 8 && r.top - 6 - m.height > 8;
  const left = clamp(r.left + (r.width - m.width) / 2, 8, innerWidth - m.width - 8);
  menu.style.left = left.toFixed(0) + 'px'; menu.style.top = (up ? r.top - 6 - m.height : r.bottom + 6).toFixed(0) + 'px';
  menu.style.setProperty('--oy', up ? '100%' : '0%'); menu.style.setProperty('--ox', `${(r.left + r.width / 2 - left).toFixed(0)}px`);
  menu.querySelector('a')?.focus({ preventScroll: true });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-dl-open]');
  if (b) { e.preventDefault(); const was = !menu.hidden && (menuFrom === b || (b.closest('.dlb') && menuFrom?.closest('.dlb') === b.closest('.dlb'))); closeMenu(false); if (!was) openMenu(b, b.dataset.dlOpen); return; }
  if (!e.target.closest('.dlmenu')) closeMenu(false);
});
addEventListener('keydown', (e) => {
  if (menu.hidden) return;
  if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const items = [...menu.querySelectorAll('a')], i = items.indexOf(document.activeElement); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
});
addEventListener('scroll', () => closeMenu(false), { passive: true }); addEventListener('resize', () => closeMenu(false));
// ── Install: the command for this visitor's system, the others one press away ────────────────────────────────────────
{
  const box = $('#oscmd'), cmdEl = $('#osCmd'), copy = $('#osCopy');
  const CMD = { mac: INSTALL_COMMAND_UNIX, linux: INSTALL_COMMAND_UNIX, windows: INSTALL_COMMAND_WINDOWS };
  const pick = (os) => { box.querySelectorAll('[data-os]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.os === os))); cmdEl.textContent = CMD[os]; copy.setAttribute('data-copy', CMD[os]); };
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-os]'); if (b) pick(b.dataset.os); });
  pick(CMD[platform] ? platform : 'mac'); // a phone or an unknown system sees macOS, the most common computer here
}
const paintCtas = () => { document.querySelectorAll('[data-dl]').forEach((el) => { el.innerHTML = ctaHTML(el.dataset.dl); armCopy(el); }); paintMarkIcons(); };
function paintMarkIcons() {
  document.querySelectorAll('canvas[data-mark]').forEach(async (c) => {
    const b = BRAND[c.dataset.mark]; if (!b) return; const size = +(c.dataset.size || 24);
    const mark = await markDots(b.markup, b.viewBox, { size, pitch: size < 30 ? 1.3 : 2 });
    if (!c.isConnected) return; // repainted while the mark was loading
    const rgb = getComputedStyle(c).color.match(/[\d.]+/g).slice(0, 3).map(Number);
    paintMark(c, mark, { ink: rgb });
  });
}
paintCtas(); stage.set({ relayout: true }); layoutHero(); queueSlots();
readArchitecture().then((a) => { if (a !== arch) { arch = a; paintCtas(); stage.set({ relayout: true }); layoutHero(); queueSlots(); } });

// ── Round 5's own pictures that remain: Own the stack ─────────────────────────────────────────────────────────────────
function paintReals() {
  document.querySelectorAll('[data-shot]').forEach((el) => {
    const c = SHOTS[el.dataset.shot]; setCrop(el, c);
    const img = el.querySelector('img'); const src = `${CAPTURE_BASE}${c.real}-${theme()}.webp`;
    if (img.getAttribute('src') !== src) img.src = src;
  });
}
paintReals();

// ── Everything else: a ruled grid, one dot icon per cell ────────────────────────────────────────────────────────────
const EXTRAS = [
  ['apps', 'Boards & custom widgets.', 'Arrange sessions, machines and live widgets on Kanban or freeform boards, customize Home and Project pages, and let agents drop custom HTML widgets.', 'boards'],
  ['team', 'Code together.', 'Share a session with teammates, manage who can see and act, and collaborate in real time.', 'teams'],
  ['target', 'Track goals and tasks.', 'First-class support for Codex goals and Claude’s task lists: see objectives, progress and budget at a glance.', 'sessions'],
  ['folder', 'Folders for your sessions.', 'Group sessions into folders and subfolders with drag-and-drop, and focus on one folder at a time.', 'sessions'],
  ['bookmark', 'Prompts, skills & templates.', 'Reusable prompts, skills, templates and registries. Define them once and use them everywhere.', 'plugins'],
  ['search', 'Search everything.', 'Semantic memory search across your sessions: your agents search context, and you search your whole history.', 'search'],
  ['agent', 'Agents do what you do.', 'Agents can create and manage sessions and move around your workspace, with approvals when it matters.', 'actions'],
  ['check', 'Bulk session actions.', 'Multi-select sessions and act in bulk: archive, move to folders or mark read in one tap.', 'sessions'],
  ['markdown', 'Clean, streamed Markdown.', 'Rich, incrementally streamed markdown in the transcript (tables, code fences, formatting that never jumps), with an optional Notion-style editor for markdown files.', 'sessions'],
  ['palette', 'Custom color themes.', 'Build, import and share custom color themes. Clone a preset and preview live as you edit.'],
  ['image', 'Images, inline.', 'Agents that generate images render them right in the conversation, wherever you’re reading.'],
  ['clock', 'Scheduled sessions.', 'Run sessions on a cadence to watch pull requests, track issues or repeat any task automatically.', 'workflows'],
  ['bell', 'Actionable notifications.', 'Smart notifications route taps to the exact session and server. Approve or answer right from the alert.', 'mobile'],
  ['gauge', 'A public profile, if you want one.', 'Show your streaks, agent mix and merged pull requests on a public page or a README badge, each behind its own switch. Prompts, code and private repositories are never part of it.', 'profiles'],
  ['keyboard', 'Keyboard first.', 'Switch tabs and sessions, open search or approve a request without the mouse. Every shortcut is remappable.', 'actions'],
  ['capture', 'Show it, don’t describe it.', 'Capture a window with secrets blurred, or record the bug, and send it straight to your agent.', 'desktop'],
];
// A cell with a feature page links its title there; the link's hit area covers the whole cell (r6.css `.ex__go`).
if ($('#extras')) $('#extras').innerHTML = EXTRAS.map(([ic, t, d, slug], i) => `<div class="ex" data-reveal style="--i:${i % 4}"><canvas data-dot-icon="${ic}" ${EX_ICON_ATTRS} aria-hidden="true"></canvas><div><h3>${slug && FEATURE_PAGES[slug] ? `<a class="ex__go" href="${featureHref(slug)}">${t}</a>` : t}</h3><p>${d}</p></div></div>`).join('');

// ── Get the apps: every URL from apps/website/src/data/downloads.ts ─────────────────────────────────────────────────
const DL = [
  ...DESKTOP_PLATFORMS.map((p) => [p.label === 'macOS' ? 'apple' : p.label === 'Windows' ? 'windows' : 'monitor', p.label, p.sublabel, p.href]),
  ['apple', 'iOS', 'App Store', APP_STORE_URL], ['android', 'Android', 'Google Play', ANDROID_PLAY_URL], ['android', 'Android', 'APK', ANDROID_APK_URL],
  ['monitor', 'Web', 'cloud.happier.dev', WEB_APP_URL], ['term', 'CLI', 'macOS and Linux', '#get-started'], ['term', 'CLI', 'Windows', '#get-started'],
];
if ($('#dlGrid')) $('#dlGrid').innerHTML = DL.map(([ic, t, s, h]) => `<a href="${h}"${h.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${ic === 'term' ? '<canvas data-dot-icon="terminal" data-size="34" aria-hidden="true"></canvas>' : iconCanvas(ic, 34)}<b>${t}</b><small>${s}</small></a>`).join('');
// The short version's Agents row: every bundled Agent (agentRoster.ts), each drawn from the shared mark set.
if ($('#specAgents')) import('../engines/marks-r11.js').then(({ MARKS }) => {
  $('#specAgents').innerHTML = NAMED_AGENTS.map((a) => { const m = MARKS[a.mark]; return `<li>${m?.markup ? `<svg width="14" height="14" viewBox="${m.viewBox}" fill="currentColor" aria-hidden="true">${m.markup}</svg>` : ''}${a.name}</li>`; }).join('');
});
paintIcons(); paintMarkIcons();

// ── Chapters for the diagram: advance only while on screen; Pause holds it ──────────────────────────────────────────
const PLAY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
const PAUSE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="3.6" height="14" rx="1"/><rect x="13.9" y="5" width="3.6" height="14" rx="1"/></svg>';
// The steps are the site's one step rail (engines/step-rail.js): the current stop, its caption and the diagram follow one chapter.
function createChapters({ root: el, rail: railEl, caps, play, durations, onChapter, label }) {
  let ch = 0, auto = motionOn(), visible = false, elapsed = 0, start = 0, timer = 0;
  const rail = armStepRail(railEl, { onPick: (i) => { setAuto(false); go(i, { instant: true }); } });
  const pauseTimer = () => {
    if (!timer) return;
    clearTimeout(timer); timer = 0;
    elapsed = Math.min(durations[ch], performance.now() - start);
  };
  function schedule() {
    clearTimeout(timer); timer = 0;
    if (!auto || !visible || document.hidden) return;
    start = performance.now() - elapsed;
    const remaining = Math.max(0, durations[ch] - elapsed);
    timer = setTimeout(() => {
      timer = 0;
      if (!auto || !visible || document.hidden) return;
      go((ch + 1) % durations.length);
      schedule();
    }, remaining);
  }
  function go(n, opts) { ch = n; rail.select(n); rail.walk(n); caps.forEach((c, i) => c.toggleAttribute('data-on', i === n)); elapsed = 0; start = performance.now(); onChapter(n, opts || {}); if (auto && visible && !document.hidden) schedule(); }
  function setAuto(on) { auto = on && motionOn(); play.innerHTML = auto ? PAUSE : PLAY; play.setAttribute('aria-label', `${auto ? 'Pause' : 'Play'} the ${label}`); if (!auto) pauseTimer(); else schedule(); }
  play.addEventListener('click', () => setAuto(!auto));
  new IntersectionObserver(([e]) => { const was = visible; visible = e.isIntersecting; if (visible && !was) schedule(); else if (!visible && was) pauseTimer(); }, { threshold: 0.35 }).observe(el);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseTimer(); else schedule(); });
  return { go, setAuto, get auto() { return auto; } };
}
const CIPHER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// ── The system diagram: a request sealed, carried, opened; the answer back ──────────────────────────────────────────
(function diagram() {
  if (!$('#sys')) return; // round 9's long page only; the round 10 home links to the security page instead
  const sys = $('#sys'), track = $('#track'), pkt = $('#pkt'), pktText = $('#pktText');
  const comp = $('#compLog'), relayCount = $('#relayCount'), relayLog = $('#relayLog');
  const sysAsk = $('#sysAsk'), sysAskSt = $('#sysAskSt');
  const cols = [...sys.querySelectorAll('.col')], ports = [...sys.querySelectorAll('.track__port')], states = [0, 1, 2].map((i) => document.getElementById('st' + i));
  const XS = [1 / 6, 1 / 2, 5 / 6]; const REQUEST = 'pnpm test --filter ui', ANSWER = 'Allow once';
  const SEALED = 'q8Zr0dE1vX+fM3k9aUwTn2Hc7y', SEALED2 = 'Hc7yLpB4sJ6eRgQ0oVt5iNmYxK';
  let tk = 0, at = 0, anim = null;
  const clampX = (i) => { const w = track.clientWidth, half = (parseFloat(getComputedStyle(pkt).width) || 190) / 2; return clamp(w * XS[i], half + 6, w - half - 6); };
  const place = (i) => { anim?.cancel(); anim = null; at = i; pkt.style.transform = `translateX(${clampX(i).toFixed(1)}px)`; };
  const wait = (ms, t) => new Promise((r) => setTimeout(() => r(t === tk), ms));
  async function move(i, ms, t) {
    const from = clampX(at), to = clampX(i); at = i; pkt.style.transform = `translateX(${to.toFixed(1)}px)`;
    anim?.cancel(); anim = pkt.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], { duration: ms, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' });
    await wait(ms, t);
  }
  // Text morph: the sealed text resolves left to right. Small (one 26 px pill), a few frames, never a flash.
  function morph(text, t, ms = 620) {
    if (!motionOn()) { pktText.textContent = text; return Promise.resolve(); }
    const from = pktText.textContent; const len = Math.max(from.length, text.length); const t0 = performance.now();
    return new Promise((done) => { const tick = (now) => {
      if (t !== tk) return done(); const p = Math.min(1, (now - t0) / ms); let out = '';
      for (let i = 0; i < len; i++) { const s = (i / len) * 0.6 + 0.4; out += p >= s ? (text[i] ?? '') : p > s - 0.4 ? CIPHER[(Math.random() * 64) | 0] : (from[i] ?? ''); }
      pktText.textContent = out; if (p < 1) requestAnimationFrame(tick); else { pktText.textContent = text; done(); }
    }; requestAnimationFrame(tick); });
  }
  const line = (c, s) => `<div class="${c}">${s}</div>`;
  const LOG = line('dim', '$ happier codex') + line('', 'Updated sessionListRows.ts') + line('', 'Updated useSessionRow.ts');
  const WAIT = line('warn', 'Waiting: pnpm test --filter ui');
  const DONE = line('ok', 'Allowed from your phone') + line('dim', '$ pnpm test --filter ui');
  function lights(on, labels) { cols.forEach((c, i) => c.toggleAttribute('data-on', on === i)); ports.forEach((p, i) => p.toggleAttribute('data-on', on === i)); states.forEach((s, i) => { s.textContent = labels[i]; }); }
  const tone = (t) => (t ? (pkt.dataset.tone = t) : delete pkt.dataset.tone);
  const sealed = (v) => pkt.toggleAttribute('data-sealed', v);
  function ask(show, done) { $('#sysIdle').style.opacity = show ? 0 : 1; sysAsk.toggleAttribute('data-hide', !show); sysAsk.toggleAttribute('data-done', !!done); sysAskSt.textContent = done ? 'Allowed' : 'Needs you'; }
  const logRow = (s) => { relayLog.insertAdjacentHTML('beforeend', `<div>${s}…</div>`); while (relayLog.children.length > 3) relayLog.firstChild.remove(); };
  function render(n, { instant } = {}) {
    const t = ++tk; const still = instant || !motionOn(); relayLog.innerHTML = '';
    if (n === 0) {
      comp.innerHTML = LOG + WAIT; relayCount.textContent = '0'; ask(false); tone('ask'); place(0); lights(0, ['Sealed here', '', '']);
      if (still) { pktText.textContent = SEALED; sealed(true); return; }
      pktText.textContent = REQUEST; sealed(false);
      wait(900, t).then((ok) => { if (ok) { sealed(true); morph(SEALED, t); } });
    } else if (n === 1) {
      comp.innerHTML = LOG + WAIT; relayCount.textContent = '0'; ask(false); tone('ask'); pktText.textContent = SEALED; sealed(true); place(0); lights(0, ['Sealed here', '', '']);
      if (still) { place(1); relayCount.textContent = '1'; logRow(SEALED); lights(1, ['Sealed here', 'Carried sealed', '']); return; }
      move(1, 1300, t).then(() => { if (t === tk) { lights(1, ['Sealed here', 'Carried sealed', '']); relayCount.textContent = '1'; logRow(SEALED); } });
    } else if (n === 2) {
      comp.innerHTML = LOG + WAIT; relayCount.textContent = '1'; logRow(SEALED); ask(false); tone('ask'); pktText.textContent = SEALED; sealed(true); place(1); lights(1, ['Sealed here', 'Carried sealed', '']);
      if (still) { place(2); pktText.textContent = REQUEST; sealed(false); ask(true); lights(2, ['Sealed here', 'Carried sealed', 'Opened here']); return; }
      move(2, 1200, t).then(() => { if (t !== tk) return; lights(2, ['Sealed here', 'Carried sealed', 'Opened here']); sealed(false); morph(REQUEST, t).then(() => { if (t === tk) ask(true); }); });
    } else {
      comp.innerHTML = LOG + WAIT; relayCount.textContent = '1'; logRow(SEALED); ask(true); tone('ask'); pktText.textContent = REQUEST; sealed(false); place(2); lights(2, ['', 'Carried sealed', 'Opened here']);
      if (still) { place(0); ask(true, true); relayCount.textContent = '0'; logRow(SEALED2); tone('ok'); pktText.textContent = 'Allowed'; sealed(false); comp.innerHTML = LOG + DONE; lights(0, ['Opened here', 'Carried sealed', 'Sealed here']); return; }
      (async () => {
        if (!(await wait(860, t))) return; ask(true, true); tone('ok'); pktText.textContent = ANSWER; lights(2, ['', 'Carried sealed', 'Sealed here']);
        if (!(await wait(260, t))) return; sealed(true); await morph(SEALED2, t); if (t !== tk) return;
        lights(1, ['', 'Carried sealed', 'Sealed here']); await move(1, 900, t); if (t !== tk) return; relayCount.textContent = '0'; logRow(SEALED2);
        await move(0, 900, t); if (t !== tk) return; lights(0, ['Opened here', 'Carried sealed', 'Sealed here']); sealed(false); await morph('Allowed', t); if (t === tk) comp.innerHTML = LOG + DONE;
      })();
    }
  }
  const ch = createChapters({ root: sys, rail: sys.querySelector('[data-step-rail]'), caps: [...document.querySelectorAll('#sysCaps [data-cap]')], play: $('#sysPlay'), durations: [2600, 2600, 3200, 5200], onChapter: render, label: 'diagram' });
  ch.go(reduced() ? 3 : 0, { instant: reduced() }); ch.setAuto(ch.auto);
  new ResizeObserver(() => { if (!anim || anim.playState !== 'running') pkt.style.transform = `translateX(${clampX(at).toFixed(1)}px)`; }).observe(track);
})();

// ── Store teaser: real items, drifting; loaded only when the shelf comes near ───────────────────────────────────────
const shelf = $('#shelf');
const KIND = { mcpServer: 'MCP server', skill: 'Skill', agent: 'Agent', app: 'App', provider: 'Provider', software: 'Software' };
if (shelf) new IntersectionObserver(([e], o) => { // round 9's toolbox shelf; not on the round 10 home
  if (!e.isIntersecting) return; o.disconnect();
  createStoreData().shelf().then(({ items, total }) => {
    const tile = (i) => `<a class="tile" href="/store#${encodeURIComponent(i.slug || '')}" tabindex="-1"><img src="${i.icon.src}" alt="" loading="lazy" width="28" height="28"><div><b>${esc(i.title)}</b><small>${KIND[i.kind] || i.kind}</small></div></a>`;
    const rows = [items.slice(0, 22), items.slice(22, 44), items.slice(44, 66)];
    shelf.innerHTML = rows.map((r, j) => `<div class="shelf__row" style="--d:${[180, 210, 195][j]}s">${(r.map(tile).join('')).repeat(2)}</div>`).join('');
    $('#shelfCount').textContent = `${total} items today, from the official MCP Registry, skills.sh and more.`;
  }).catch(() => {});
}, { rootMargin: '600px 0px' }).observe(shelf);
if (shelf) new IntersectionObserver(([e]) => shelf.toggleAttribute('data-paused', !e.isIntersecting)).observe(shelf);

// ── Freshness: the latest promoted public release ──────────────────────────────────────────────────────────────────
fetch('/r11/data/changelog-latest.json').then((r) => (r.ok ? r.json() : null)).then((latest) => {
  const rel = latest && selectPromotedRelease(latest);
  if (!rel) return;
  const t = $('#freshDate');
  t.dateTime = rel.date;
  t.textContent = new Date(rel.date).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  $('#freshVersion').textContent = `${rel.version} · `;
  t.hidden = false;
  $('#fresh').title = `${rel.version}: ${rel.title}`;
}).catch(() => {});

// ── Theme ───────────────────────────────────────────────────────────────────────────────────────────────────────────
onTheme((t) => { if (intro.active || intro.pending) intro.settle(); applyGlassRadius(); sky.set({ theme: t }); field.set({ theme: t }); stage.set({ theme: t, ...PLANET() }); dusk.set({ theme: t, ...PLANET() }); marks.set({ theme: t }); layoutHero(); paintReals(); paintIcons(); paintMarkIcons(); });

// ── Lab: hidden until asked for ─────────────────────────────────────────────────────────────────────────────────────
const labBtn = $('#labBtn'), labPanel = $('#labPanel');
if (labBtn && labPanel) {
const seg = (key, label, opts) => `<div class="labrow"><span>${label}</span><div class="labseg" role="group" aria-label="${label}">${opts.map(([v, l]) => `<button type="button" data-k="${key}" data-v="${v}">${l}</button>`).join('')}</div></div>`;
labPanel.innerHTML = seg('logos', 'Logos', [['dome', 'Dome (r9)'], ['float', 'Float (r8)'], ['high', 'High (r8 first)'], ['around', 'Around'], ['orbit', 'Orbit (r17)'], ['sky', 'Sky'], ['over', 'Over (r5)']])
  + seg('marks', 'Field', [['dots', 'Dots'], ['glyphs', 'Glyphs (r3)']])
  + seg('style', 'Planet', [['glyph', 'Glyphs and dots'], ['daybreak', 'Dots (r4)']])
  + seg('motion', 'Motion', [['on', 'On'], ['off', 'Paused']])
  + `<div class="labrow"><span>Intro</span><div class="labseg" role="group" aria-label="Intro"><button type="button" id="introReplay">Replay intro</button>${[1, 2, 3].map((n) => `<button type="button" data-intro-line="${n}">Line ${n}</button>`).join('')}<button type="button" data-intro-style="overlay">Overlay</button><button type="button" data-intro-style="type">Type</button><button type="button" data-intro-style="digits">Digits</button><button type="button" data-intro-tail="none">Line alone</button><button type="button" data-intro-tail="carry">Carry line 2</button><button type="button" data-intro-via="direct">Direct</button><button type="button" data-intro-via="mark">Through the mark</button></div></div>`
  + `<div class="labrow"><span>Headline</span><div class="labseg" role="group" aria-label="Headline"><button type="button" data-head="range">Range</button><button type="button" data-head="agents">Agents</button><button type="button" data-head="era">New era</button></div></div>`
  + `<div class="labrow"><span>Background</span><div class="labseg" role="group" aria-label="Background">${CALM.map((c, i) => `<button type="button" data-calm="${i}" aria-pressed="${i === calmLevel()}">${c.label}</button>`).join('')}</div></div>`
  + `<pre class="labread" id="labRead" aria-live="off"></pre>`;
const paintLab = () => { labPanel.querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', String(state[b.dataset.k] === b.dataset.v)));
  const o = introOpts(); labPanel.querySelectorAll('[data-intro-line]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.introLine === o.line + 1))); labPanel.querySelectorAll('[data-intro-via]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.introVia === o.via)));
  labPanel.querySelectorAll('[data-intro-style]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.introStyle === o.style))); labPanel.querySelectorAll('[data-intro-tail]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.introTail === o.tail))); labPanel.querySelectorAll('[data-head]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.head === headMode))); };
paintLab();
labPanel.addEventListener('click', (e) => {
  const cb = e.target.closest('[data-calm]'); // Background: ?calm=N on every page (engines/calm.js); applied live here
  if (cb) { const n = +cb.dataset.calm; INTRO_Q.set('calm', n); const u = new URL(location.href); u.searchParams.set('calm', n); history.replaceState(null, '', u); field.set(fieldOptions(0.7, n)); sky.set(skyOptions(n)); labPanel.querySelectorAll('[data-calm]').forEach((b) => b.setAttribute('aria-pressed', String(b === cb))); return; }
  const hb = e.target.closest('[data-head]');
  if (hb) { if (intro.active) intro.settle(); headMode = hb.dataset.head; INTRO_Q.set('head', headMode); const u = new URL(location.href); u.search = INTRO_Q.toString(); history.replaceState(null, '', u); renderHead(); stage.set({ relayout: true }); layoutHero(); queueSlots(); paintLab(); return; }
  const ib = e.target.closest('#introReplay, [data-intro-line], [data-intro-via], [data-intro-style], [data-intro-tail]');
  if (ib) {
    if (ib.dataset.introLine) INTRO_Q.set('line', ib.dataset.introLine); if (ib.dataset.introVia) INTRO_Q.set('via', ib.dataset.introVia); if (ib.dataset.introStyle) INTRO_Q.set('introstyle', ib.dataset.introStyle); if (ib.dataset.introTail) INTRO_Q.set('introtail', ib.dataset.introTail);
    const u = new URL(location.href); u.search = INTRO_Q.toString(); history.replaceState(null, '', u); paintLab();
    if (reduced() || !motionOn()) return; // reduced motion or paused: the settled hero stays
    scrollTo({ top: 0, behavior: 'instant' }); openLab(false); requestAnimationFrame(() => intro.play(introOpts())); return;
  }
  const b = e.target.closest('[data-k]'); if (!b) return;
  state[b.dataset.k] = b.dataset.v; save(); paintLab();
  if (b.dataset.k === 'marks') location.reload();
  if (b.dataset.k === 'logos') { const u = new URL(location.href); u.searchParams.set('logos', state.logos); history.replaceState(null, '', u); stage.set({ relayout: true }); layoutHero(); queueSlots(); }
  if (b.dataset.k === 'style') { const el = $('#stage'); el.classList.add('swap'); setTimeout(() => { stage.set({ ...PLANET(), relayout: true }); dusk.set({ ...PLANET(), relayout: true }); requestAnimationFrame(() => el.classList.remove('swap')); }, 160); }
  if (b.dataset.k === 'motion') { root.dataset.motion = state.motion; const on = motionOn(); sky.set({ motion: on }); field.set({ motion: on }); stage.set({ motion: on }); dusk.set({ motion: on }); marks.set({ motion: on }); }
});
let labTimer = 0;
function openLab(open) {
  labPanel.hidden = !open; labBtn.setAttribute('aria-expanded', String(open)); clearInterval(labTimer);
  if (open) { const read = $('#labRead'); const tk = () => { const f = field.stats(), s = stage.stats(); read.textContent = `field ${f.ms.toFixed(2)} ms  ${f.fps.toFixed(0)} fps\nplanet ${s.drawMs.toFixed(2)} ms  ${s.draws.toFixed(0)} draws/s`; }; tk(); labTimer = setInterval(tk, 1000); }
}
labBtn.addEventListener('click', () => openLab(labPanel.hidden));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !labPanel.hidden) { openLab(false); labBtn.focus(); } });
}

field.setQuiet(document.querySelectorAll('[data-quiet]'));
armCopy();
armReveals();
armPage();
// Start the intro once the line's font and the mark are in (or half a second has passed). A page that is late to get here gets the
// settled hero with a 200 ms fade instead: the intro never makes anyone wait.
if (intro.pending) {
  const INTRO_DEADLINE_MS = 8000; // from navigation start. 1200 was too tight: any load that is not local (a first visit over a real network, the lab through a tunnel) arrived later and silently lost the intro
  const INTRO_FORCED = INTRO_Q.get('intro') === '1'; // ?intro=1 always plays, however late the page is
  Promise.race([Promise.all([document.fonts?.load(`600 72px Inter`), intro.warm()]), new Promise((r) => setTimeout(r, 500))]).then(() => requestAnimationFrame(() => {
    if (!intro.pending) return; // already settled by input
    if ((!INTRO_FORCED && performance.now() > INTRO_DEADLINE_MS) || scrollY > 2 || document.hidden) intro.settle({ fade: true }); else intro.play(introOpts());
  }));
}
armStepMorphs(document.querySelector('#get-started .steps'));
// Every download count on the page reads the same live total /download does; the baked-in number stays if the stats host is unreachable.
fetchDownloadTotal().then((n) => {
  const text = n.toLocaleString('en');
  document.querySelectorAll('.tile-n b').forEach((b) => { if (b.nextElementSibling?.textContent === 'downloads') b.textContent = text; });
  document.querySelectorAll('.dla__count').forEach((c) => { c.textContent = `${text} downloads`; });
});
window.__r5 = window.__r6 = { field, stage, dusk, sky, layoutHero, marks, intro };

})();
