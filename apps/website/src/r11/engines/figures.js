// The cast on the home: Bots, people, agent marks and the empty seat, painted by the app's own renderers (cast.js) on one
// idle queue, nearest first, so a scroll or a theme change never pays for a canvas. Both home compositions (home-long.js,
// home-short.js) use this one owner: the line-up rising once, and the Bots turning to look at the pointer.
import { isDark, reduced } from './lab-shim.js';
import { castReady } from './plate-art.js';

const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const theme = () => (isDark() ? 'dark' : 'light');
const phoneW = () => innerWidth <= 720;
let cast = null; castReady.then((m) => { cast = m; });
/** cast.js once loaded (null before). */
export const getCast = () => cast;

const idle = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 120 }) : (f) => setTimeout(() => f({ timeRemaining: () => 8 }), 16);
const work = new Set(); let working = false;
const dist = (el) => { const r = el.getBoundingClientRect(); return r.bottom < 0 ? -r.bottom : r.top > innerHeight ? r.top - innerHeight : 0; };
function pump(d) { const list = [...work].map((t) => [dist(t.el), t]).sort((a, b) => a[0] - b[0]); for (const [, t] of list) { work.delete(t); t.run(); if (d.timeRemaining() < 4) break; } if (work.size) idle(pump); else working = false; }
const enqueue = (el, run) => { work.add({ el, run }); if (!working) { working = true; idle(pump); } };
export const sizeOf = (el) => +(phoneW() && el.dataset.sizePhone ? el.dataset.sizePhone : el.dataset.size);
async function paintFig(el) {
  const t = theme(), size = sizeOf(el); let c = el.firstElementChild; if (!c) { c = document.createElement('canvas'); c.setAttribute('aria-hidden', 'true'); el.appendChild(c); }
  if (el.dataset.bot) cast.paintBot(c, el.dataset.bot, { size, theme: t, mood: el.dataset.mood || 'quiet' });
  else if (el.dataset.person) cast.paintPerson(c, el.dataset.person, { size, theme: t });
  else if (el.dataset.mark) await cast.paintMarkFig(c, el.dataset.mark, { size, theme: t });
  else if (el.dataset.icon) cast.paintIconFig(c, el.dataset.icon, { size, theme: t });
  else if ('seat' in el.dataset) await cast.paintEmptySeat(c, { size, theme: t });
}
/** Queue every `.fig` for painting (after cast.js has loaded). */
export const paintFigs = () => { if (cast) $$('.fig').forEach((f) => enqueue(f, () => paintFig(f))); };

/** They stand up from behind the floor, once, the first time you reach them. */
export function armRise(selector) {
  if (reduced()) return;
  const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { io.unobserve(e.target); const g = e.target; requestAnimationFrame(() => $$('.fig', g).forEach((f) => { f.style.transform = 'none'; })); } }, { threshold: 0.3 });
  $$(selector).forEach((g) => { $$('.fig', g).forEach((f, i) => { f.style.setProperty('--i', i); f.style.transform = 'translateY(110%)'; }); io.observe(g); });
}

// The line-up looks at you. Five poses per bot from the real renderer; the pointer only picks one.
const YAWS = [-0.36, -0.18, 0, 0.18, 0.36];
let lookIdx = new Map(), lookRaf = 0, px = null, armed = false;
const visibleLooks = new Set();
const lookCenterX = new WeakMap();
let lookIO = null, lookCentersDirty = true;

function observeLooks() {
  if (!lookIO) return;
  for (const el of $$('[data-look]')) lookIO.observe(el);
}
function look() {
  lookRaf = 0; if (px === null || !cast || document.hidden) return;
  const targets = lookIO ? visibleLooks : $$('[data-look]');
  if (lookIO && targets.size === 0) return;
  const t = theme();
  for (const el of targets) {
    const c = el.firstElementChild; if (!c) continue;
    let cx = lookCenterX.get(el);
    if (lookCentersDirty || cx === undefined) {
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) continue;
      cx = r.left + r.width / 2;
      lookCenterX.set(el, cx);
    }
    const q = Math.max(-1, Math.min(1, (px - cx) / 520));
    const i = Math.round((q + 1) * 2);
    if (lookIdx.get(el) === i) continue;
    lookIdx.set(el, i);
    cast.paintBot(c, el.dataset.bot, { size: sizeOf(el), theme: t, mood: el.dataset.mood || 'quiet', yaw: YAWS[i] });
  }
  lookCentersDirty = false;
}
export function armLook() {
  if (armed || reduced() || !matchMedia('(pointer: fine)').matches) return;
  armed = true;
  if (typeof IntersectionObserver !== 'undefined') {
    lookIO = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) { visibleLooks.add(e.target); lookCentersDirty = true; }
        else visibleLooks.delete(e.target);
      }
    });
    observeLooks();
  }
  const invalidate = () => { lookCentersDirty = true; };
  addEventListener('resize', invalidate, { passive: true });
  addEventListener('scroll', invalidate, { passive: true });
  addEventListener('pointermove', (e) => {
    if (document.hidden || (lookIO && visibleLooks.size === 0)) return;
    px = e.clientX;
    if (!lookRaf) lookRaf = requestAnimationFrame(look);
  }, { passive: true });
}
/** After a repaint the faces face forward again; the next pointer move turns them. */
export const resetLook = () => { lookIdx = new Map(); lookCentersDirty = true; observeLooks(); };
