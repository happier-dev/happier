// The new shop's wallpaper, drawn by an agent, and every version of it still on the wall under the next one. Look at an old one and the
// strips in the middle come down in front of it; put it back and fresh rolls go over the whole wall, as one more layer on top.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, isDark, press, run, set } from '../scene.js';
import { person } from '../teams/people.js';

const EAR = '<path d="M0 34V-20" stroke="#e9d9a3" stroke-width="3"/><g fill="#f1e3b4"><path d="M0-36c6 8 6 14 0 20-6-6-6-12 0-20z"/><path d="M3-14c10-1 13-7 13-13-9 0-13 5-13 13zM-3-14c-10-1-13-7-13-13 9 0 13 5 13 13zM3 0c10-1 13-7 13-13C7-13 3-8 3 0zM-3 0c-10-1-13-7-13-13 9 0 13 5 13 13z"/></g>';
const ROLL = '<path d="M-37 19C-46-6-22-27 0-27S46-6 37 19C35 9 26 4 15 5 8 8-8 8-15 5-26 4-35 9-37 19z" fill="#e9a94a"/><path d="M-13-24C-19-14-20-4-15 5M13-24C19-14 20-4 15 5M-31-13C-32-5-30 3-26 6M31-13C32-5 30 3 26 6" fill="none" stroke="#a9651f" stroke-width="3.4" stroke-linecap="round"/><path d="M-6-20q6-3 12 0" fill="none" stroke="#f8d391" stroke-width="4" stroke-linecap="round"/>';
const PRETZEL = '<path d="M-24-4C-24-26 0-24 4 0 7 17-8 20-16 22M24-4C24-26 0-24-4 0-7 17 8 20 16 22M-24-4C-22 14-6 20 0 20S22 14 24-4" fill="none" stroke="#a4602c" stroke-width="7.5" stroke-linecap="round"/><g fill="#fff"><circle cx="-18" cy="-10" r="1.8"/><circle cx="17" cy="-11" r="1.8"/><circle cx="-10" cy="15" r="1.8"/><circle cx="11" cy="15" r="1.8"/></g>';
const LOAF = '<path d="M-38 24c-10-8-8-26 2-30 6-20 66-20 72 0 10 4 12 22 2 30z" fill="#d98a35"/><path d="M-28-8h22v9c0 8-20 8-20 0zM6-8h22l-2 9c0 8-20 8-20 0z" fill="#1b1a22"/><path d="M-8-7H8" stroke="#1b1a22" stroke-width="4"/><path d="M-10 12q10 9 20 0" fill="none" stroke="#1b1a22" stroke-width="4" stroke-linecap="round"/>';
const put = (art, x, y, turn = 0, size = 1) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${size})">${art}</g>`;
/** A tile is drawn 168 across; a phone shows it smaller, so three strips fit. */
const SIZE = 168;
const tile = (ground, inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 168 168"><rect width="168" height="168" fill="${ground}"/>${inner}</svg>`;
/** Oldest first. `v` is the version it was saved as. */
const PAPERS = [
  { v: 4, name: 'Wheat', svg: tile('#7d9a78', `${put(EAR, 42, 46)}${put(EAR, 126, 130)}<circle cx="126" cy="42" r="4" fill="#a9c2a0"/><circle cx="42" cy="126" r="4" fill="#a9c2a0"/>`), says: 'Version 4, wheat. A good start.' },
  { v: 5, name: 'Croissants', svg: tile('#27406b', `${put(ROLL, 46, 44, -16)}${put(ROLL, 128, 126, 14)}<g fill="#cfdcf5"><circle cx="122" cy="36" r="3"/><circle cx="148" cy="62" r="2"/><circle cx="38" cy="118" r="3"/><circle cx="66" cy="144" r="2"/><circle cx="92" cy="86" r="2.4"/></g>`), says: 'Version 5, croissants at night. That was the one.' },
  { v: 6, name: 'Pretzels', svg: tile('#f1c7bb', `<path d="M21 0v168M105 0v168" stroke="#ebb3a4" stroke-width="42"/>${put(PRETZEL, 63, 50, 8)}${put(PRETZEL, 147, 128, -10)}`), says: 'Version 6, pretzels. Too pink, said Jonas.' },
  { v: 7, name: 'Loud', svg: tile('#ffd93d', `<path d="M0 26l21-20 21 20 21-20 21 20 21-20 21 20 21-20 21 20M0 110l21-20 21 20 21-20 21 20 21-20 21 20 21-20 21 20" fill="none" stroke="#ff3d7f" stroke-width="13"/><path d="M0 156l21-14 21 14 21-14 21 14 21-14 21 14 21-14 21 14" fill="none" stroke="#3f7bff" stroke-width="7"/>${put(LOAF, 52, 62, -8, 0.78)}${put(LOAF, 128, 142, 9, 0.62)}`), says: 'Version 7. “Make it pop,” somebody said.' },
];
const NOW = 3, BEST = 1, back = (k, n) => `Version ${n}, the same as version ${PAPERS[k].v}. The others are still underneath.`, PUT = 'Put it back on top';
const uri = (svg) => `data:image/svg+xml,${encodeURIComponent(svg).replaceAll('(', '%28').replaceAll(')', '%29').replaceAll("'", '%27')}`;

export const html = `<div class="wl"><canvas role="img" aria-label="A wall with wallpaper. Where strips have come down, an older pattern is underneath."></canvas><div class="wl__f" aria-hidden="true"><span class="wl__m">${person('maya', { full: true })}${person('jonas', { full: true })}</span>
    <svg class="wl__s" viewBox="0 0 190 330"><path d="M52 14L16 324M108 14l36 310" stroke="#d9b37a" stroke-width="11" stroke-linecap="round"/><path d="M46 70h68M39 130h82M32 190h96M25 250h110" stroke="#c49a5c" stroke-width="10"/><rect x="42" y="4" width="76" height="13" rx="4" fill="#e6c48f"/><path d="M118 14l50 310" stroke="#a87f48" stroke-width="7"/></svg>
    <svg class="wl__u" viewBox="0 0 90 90"><path d="M12 34a33 30 0 0 1 66 0" fill="none" stroke="#8a919c" stroke-width="4"/><path d="M8 34h74l-8 54H16z" fill="#c3cad3"/><path d="M8 34h74l-1 9H9z" fill="#fff"/><path d="M54 40l22-36" stroke="#b9793f" stroke-width="7" stroke-linecap="round"/></svg></div>
  <div class="wl__k"><div role="group" aria-label="Versions of the wallpaper">${PAPERS.map((p, i) => `<button type="button" aria-pressed="${i === BEST}"><i style="background-image:url(&quot;${uri(p.svg)}&quot;)"></i>Version ${p.v}</button>`).join('')}</div><button type="button" class="wl__o">${PUT}</button></div>
  <p class="wl__t ed-reserve"><span aria-live="polite">${PAPERS[BEST].says}</span>${reserveHTML([...PAPERS.map((p) => p.says), back(BEST, 8)])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.wl'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.wl__k > div button')], over = el.querySelector('.wl__o'), says = el.querySelector('.wl__t span');
  // `top` is the paper that is current, `under` the one you look at. Every strip has come down by `down` (0 to 1); fresh rolls have covered `fresh` of the wall.
  let W, H, size = SIZE, strips = [], images = [], top = NOW, under = NOW, version = 7, fresh = -1, held = false, now = 0, next = 0.2, beat = 0, hover = -1;
  const middle = (i) => { const x = (i + 0.5) / strips.length; return x > 0.2 && x < 0.8; };
  function look(k) { if (fresh >= 0) settle(); if (k === top) { strips.forEach((s, i) => { s.to = 0; s.at = now + Math.abs(i - strips.length / 2) * 0.05; }); } else { const was = under; under = k; strips.forEach((s, i) => { s.to = middle(i) ? 0.86 + hash(i, 4) * 0.1 : 0; s.at = now + Math.abs(i - strips.length / 2) * 0.07; if (was !== k && was !== top && s.down > 0.5) s.old = was; s.swap = s.old == null ? 1 : 0; }); } press(keys, k); over.disabled = k === top; set(over, PUT); set(says, PAPERS[k].says); chosen = k; }
  let chosen = NOW;
  function settle() { top = under; fresh = -1; strips.forEach((s) => { s.down = 0; s.to = 0; s.old = null; }); }
  function putBack() { if (chosen === top) return; version += 1; fresh = 0; over.disabled = true; set(over, `On top as version ${version}`); set(says, back(chosen, version)); if (STILL) settle(); }
  const paper = (c, k, x, y, w, h) => { if (h <= 0) return; c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip(); const im = images[k]; for (let ty = 0; ty < H; ty += size) if (ty + size > y && ty < y + h) for (let tx = 0; tx < w; tx += size) c.drawImage(im, x + tx, ty, size, size); c.restore(); };
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    async layout(w, h, phone) {
      W = w; H = h; size = phone ? 126 : SIZE; const n = Math.round(w / size) || 1; if (strips.length !== n) strips = Array.from({ length: n }, () => ({ down: 0, to: 0, at: 0, old: null, swap: 1 }));
      images = await Promise.all(PAPERS.map(async (p) => { const im = new Image(); im.src = uri(p.svg); await im.decode().catch(() => {}); return im; }));
      if (STILL && under === NOW) { look(BEST); strips.forEach((s) => { s.down = s.to; }); }
    },
    frame(c, t, dt) {
      now = t; const w = W / strips.length, dark = isDark();
      if (!STILL && !held && t > next) { const step = [() => look(2), () => look(BEST), putBack, () => { top = NOW; under = NOW; version = 7; fresh = -1; strips.forEach((s) => { s.down = 0; s.to = 0; }); look(NOW); }][beat % 4]; step(); next = t + [2, 2.2, 4.2, 1][beat % 4]; beat += 1; }
      strips.forEach((s, i) => {
        const x = Math.floor(i * w), wide = Math.ceil(w) + 1; if (t > s.at) s.down += (s.to - s.down) * (1 - Math.exp(-dt * (s.to > s.down ? 5 : 8))); if (s.old != null) { s.swap = clamp(s.swap + dt * 1.6); if (s.swap >= 1) s.old = null; }
        const lifted = Math.max(s.down, hover === i && !STILL && fresh < 0 && s.to === 0 ? 0.05 : 0), y = lifted * H; if (y < 1) { paper(c, top, x, 0, wide, H); return; }
        // What is underneath. Another old one was there a moment ago: it comes down in the same way.
        if (s.old != null) { const oy = ease(s.swap) * H; paper(c, under, x, 0, wide, oy); paper(c, s.old, x, oy, wide, H - oy); curl(c, x, oy, w, Math.min(60, H - oy)); } else paper(c, under, x, 0, wide, Math.min(H, y + 40));
        const edge = c.createLinearGradient(x, 0, x + 16, 0); edge.addColorStop(0, 'rgba(0,0,0,.28)'); edge.addColorStop(1, 'rgba(0,0,0,0)'); if (i && strips[i - 1].down < s.down - 0.2) { c.fillStyle = edge; c.fillRect(x, 0, 16, y); }
        paper(c, top, x, y, wide, H - y); curl(c, x, y, w, Math.min(y * 0.9, 84));
      });
      if (fresh >= 0) { fresh += dt; let all = true; strips.forEach((_, i) => { const k = ease((fresh - i * 0.07) / 0.8), x = Math.floor(i * w), y = k * H; if (k < 1) all = false; if (k <= 0) return; paper(c, under, x, 0, Math.ceil(w) + 1, y); if (k < 1) { const roll = c.createLinearGradient(0, y - 6, 0, y + 24); roll.addColorStop(0, '#b9ad9a'); roll.addColorStop(0.35, '#fffaf0'); roll.addColorStop(1, '#8d8271'); c.fillStyle = 'rgba(0,0,0,.24)'; c.fillRect(x, y + 20, w, 14); c.fillStyle = roll; c.fillRect(x - 2, y - 6, w + 4, 30); } }); if (all) settle(); }
      // Seams, and the evening.
      c.fillStyle = 'rgba(0,0,0,.09)'; for (let i = 1; i < strips.length; i++) c.fillRect(Math.floor(i * w), 0, 1, H); if (dark) { c.fillStyle = 'rgba(16,10,14,.24)'; c.fillRect(0, 0, W, H); }
    },
  };
  /** The back of a strip that hangs down from its fold at y. */
  function curl(c, x, y, w, h) {
    if (h < 4) return; const sag = Math.min(16, h * 0.3), g = c.createLinearGradient(0, y - 4, 0, y + h); g.addColorStop(0, '#d8cbb2'); g.addColorStop(0.22, '#fff9ec'); g.addColorStop(0.75, '#efe4cd'); g.addColorStop(1, '#cbbd9f');
    c.fillStyle = 'rgba(0,0,0,.25)'; c.beginPath(); c.moveTo(x + 3, y); c.lineTo(x + w - 1, y); c.lineTo(x + w - 3, y + h + 6); c.quadraticCurveTo(x + w / 2, y + h + sag + 10, x + 5, y + h + 2); c.fill();
    c.fillStyle = g; c.beginPath(); c.moveTo(x + 1, y); c.quadraticCurveTo(x + w / 2, y - 7, x + w - 1, y); c.lineTo(x + w - 5, y + h - 4); c.quadraticCurveTo(x + w / 2, y + h + sag, x + 6, y + h - 8); c.fill();
  }
  const at = (e) => { const r = canvas.getBoundingClientRect(); return Math.floor(((e.clientX - r.left) / r.width) * strips.length); };
  canvas.onpointermove = (e) => { hover = at(e); }; canvas.onpointerleave = () => { hover = -1; };
  // Pull a single strip down yourself, or let it go up again.
  canvas.onclick = (e) => { held = true; if (fresh >= 0) return; if (chosen === top) { under = top ? top - 1 : 1; press(keys, under); chosen = under; over.disabled = false; set(over, PUT); set(says, PAPERS[under].says); } const s = strips[at(e)]; if (s) { s.to = s.to ? 0 : 0.92; s.at = 0; } if (STILL) { strips.forEach((x) => { x.down = x.to; }); scene.redraw(); } };
  const jump = () => { if (STILL) { strips.forEach((s) => { s.down = s.to; s.old = null; }); scene.redraw(); } };
  keys.forEach((b, i) => { b.onclick = () => { held = true; look(i); jump(); }; }); over.onclick = () => { held = true; putBack(); jump(); };
  if (!STILL) { press(keys, NOW); set(says, PAPERS[NOW].says); over.disabled = true; }
  return run(scene);
}
