// What every live scene shares in the browser (Home and the feature pages): one frame loop that runs only while its scene is on screen, the scene colours, and
// the logos as bitmaps. A scene's words and controls are already in the page (html.js); mount() adds what moves.
import { DOT_ICONS, dotInk, paintDotIcon } from '../engines/doticon.js';
import { MARKS } from '../engines/marks-r11.js';
import { isDark, onTheme, reduced } from '../engines/runtime.ts';

export { isDark };
/** Nothing may move: every scene shows its settled moment, and its controls still work. */
export const STILL = reduced();
export const TAU = Math.PI * 2;
export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, k) => a + (b - a) * k;
export const ease = (v) => { const k = clamp(v); return k * k * (3 - 2 * k); };
export const outExpo = (v) => (v >= 1 ? 1 : 1 - 2 ** (-10 * clamp(v)));
/** The same number for the same input, so a scene looks alike on every visit. */
export const hash = (n, s = 0) => { const x = Math.sin(n * 127.1 + s * 311.7) * 43758.5453; return x - Math.floor(x); };
export const ink = (a) => `rgba(${dotInk(isDark() ? 'dark' : 'light').join()},${a})`;

/** Home’s scene colours live in home-scenes.css. A canvas reads them here: an agent's id, or a state such as 'live' or 'attention'. */
const colours = new Map();
export function colour(name) {
  const key = `${name}|${isDark()}`;
  if (!colours.has(key)) { const css = getComputedStyle(document.querySelector('.scenes')); colours.set(key, (css.getPropertyValue(`--${name}`) || css.getPropertyValue('--agent')).trim()); }
  return colours.get(key);
}
export const rgb = (hex) => { const s = hex.slice(1), f = s.length === 3 ? [...s].map((c) => c + c).join('') : s; return [0, 2, 4].map((k) => parseInt(f.slice(k, k + 2), 16)); };

const bitmaps = new Map();
/** A logo as a bitmap in one colour, ready for drawImage. */
export function bitmap(id, px, fill) {
  const key = `${id}|${px}|${fill}`;
  if (!bitmaps.has(key)) {
    const m = MARKS[id], im = new Image();
    im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="${m.viewBox}" fill="${fill}" color="${fill}">${m.markup.replaceAll('currentColor', fill)}</svg>`)}`;
    bitmaps.set(key, im.decode().then(() => im, () => im));
  }
  return bitmaps.get(key);
}
export const dotIcon = (canvas, size, theme = isDark() ? 'dark' : 'light') => paintDotIcon(canvas, DOT_ICONS[canvas.dataset.icon], { size, theme, pitch: 1.8, depth: 0.9, accent: 0.5 });

/** Write only what changed. */
export const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
/** Text that types itself, keeping its final size from the first frame. */
export function typed(node, text, k) {
  const n = Math.round(text.length * clamp(k)); if (node.typedAt === n && node.typedText === text) return;
  node.typedAt = n; node.typedText = text;
  const rest = document.createElement('i'); rest.className = 'rest'; rest.textContent = text.slice(n); node.replaceChildren(text.slice(0, n), rest);
}
export const fadeUp = (node, v, px = 10) => { node.style.opacity = v; node.style.transform = `translateY(${((1 - v) * px).toFixed(1)}px)`; };
/** One pressed button in a group. */
export const press = (buttons, i) => buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));

/** The width where home-scenes.css recomposes a scene for a phone. */
const isPhone = () => innerWidth < 820;

/** The loop: `step(dt)` runs once per frame while `el` is on screen and the tab is visible. A frame's own time can lie just
 *  before the moment that asked for it, so a step is never negative. */
function loop(el, threshold, step) {
  if (STILL) return;
  let raf = 0, seen = false, last = 0;
  const tick = (now) => { raf = 0; if (!seen || document.hidden) return; const dt = clamp((now - last) / 1000, 0, 0.05); last = now; step(dt); raf = requestAnimationFrame(tick); };
  const wake = () => { if (seen && !document.hidden && !raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };
  new IntersectionObserver((es) => { seen = es.at(-1).isIntersecting; wake(); }, { threshold }).observe(el);
  document.addEventListener('visibilitychange', wake);
}
const onResize = (fn) => { let timer = 0; addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(fn, 120); }); };

/** A scene drawn on a canvas. layout(W, H, phone, dpr) measures it, again after a resize or a theme change; frame(c, t, dt) draws it; `still` is the second shown when nothing may move. */
export function run(scene) {
  const { el, canvas } = scene, c = canvas.getContext('2d'); let t = STILL ? scene.still : 0, dpr = 1, ready = false;
  const draw = (dt) => { if (!ready) return; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, canvas.width, canvas.height); scene.frame(c, t, dt); };
  async function layout() {
    const r = canvas.getBoundingClientRect(); dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    await scene.layout(r.width, r.height, isPhone(), dpr); ready = true; draw(0);
  }
  scene.restart = () => { t = 0; }; scene.redraw = () => draw(0);
  onResize(layout); onTheme(layout); loop(el, scene.threshold ?? 0.3, (dt) => { t += dt; draw(dt); });
  return document.fonts.ready.then(layout);
}

/** A scene made of plain HTML. frame(t, dt) moves it, `len` repeats it, `still` is the second shown when nothing may move. */
export function timeline({ el, len = Infinity, still = 0, frame }) {
  const api = { t: STILL ? still : 0, redraw: () => frame(api.t, 0) };
  onResize(api.redraw); loop(el, 0.3, (dt) => { api.t = (api.t + dt) % len; frame(api.t, dt); }); api.redraw(); return api;
}
