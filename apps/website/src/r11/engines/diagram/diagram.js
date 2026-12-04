// R10-EXPLORE-DIAGRAM: a living system diagram in the site's dot-and-glyph language.
//
// A model is data (see bots.data.js): actors (a Bot face, a person, an agent or service mark, a dot icon) placed on a 1000 x 600
// board (and a narrow board for phones), dotted links between them, and steps. Each step lights some actors and links, sends
// small glyph packets along links (a job, a message, an alert, evidence, a fix) and changes actor states (a Bot working, a Check
// failing). The diagram builds up step by step, plays once when it first comes into view, and is then steppable.
//
// Paths: a model may name `modes` (e.g. On its own / Ask me first). A step's `ask` object overrides its fields on that path, so
// the visitor can see both truths from one model. Variants:
//   stage  the full teacher (rail, panel, play control, mode switch)
//   mini   the final state, no motion; light(ids) brings some actors forward (the capability list drives it)
//   once   one step played once when it comes into view, then still (the works-with constellation)
//
// Motion and safety: one canvas for links and packets, redrawn only while something moves; it stops off-screen, in a hidden tab,
// and when a step has finished. Glyphs never retype (a packet's characters are fixed when it is made), states change at most once
// a second, so no region flashes. Reduced motion: no autoplay, no travel; the final state of each step is shown at once, the
// packets' labels stand on their links.
import { reduced, onTheme, isDark } from '../runtime.ts';
import { armStepRail } from '../step-rail.js';
import { paintFig } from './figs.js';

const W = 1000, H = 600;
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const ease = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u));
const theme = () => (isDark() ? 'dark' : 'light');
const narrowQ = matchMedia('(max-width: 720px)');

// What travels. Each kind has a small fixed alphabet and a colour role; a packet picks its characters once.
export const KINDS = {
  job: { set: '0123456789', n: 5, col: 'sun' },
  talk: { set: 'aeinorst', n: 4, col: 'azure' },
  alert: { set: '!', n: 3, col: 'ember' },
  evidence: { set: '{}#:<>/', n: 5, col: 'gold' },
  fix: { set: '+-', n: 5, col: 'sun' },
  probe: { set: '·', n: 3, col: 'fg' },
  ok: { set: '✓', n: 2, col: 'live' },
  fail: { set: '×', n: 2, col: 'ember' },
  copy: { set: '0123456789', n: 6, col: 'azure' },
  memory: { set: '+', n: 3, col: 'gold' },
};
const hash = (i, k) => { let x = Math.imul((i + 1) * 2654435761 ^ (k + 7) * 40503, 1597334677); x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13; return (x >>> 0) / 4294967296; };
const durOf = (s) => s.dur || Math.max(3.6, ...(s.flows || []).map((f) => f.at + (f.dur || 1.1) + 1.1), ...(s.states || []).map((x) => x.at + 1));
/** The steps of one path: a step's `ask` (or any mode id) overrides its fields on that path. */
export const stepsFor = (model, mode) => model.steps.map((s) => { const o = s[mode] && typeof s[mode] === 'object' ? { ...s, ...s[mode] } : s; return { ...o, dur: durOf(o) }; });

// Board space: x maps to the board's width; y maps to its height minus a band at the bottom kept for the names and chips under
// the lowest actors (BAND, in px per variant), so nothing placed inside 1000 x 600 is clipped whatever the board's shape.
const BAND = { stage: [64, 46], mini: [22, 22], once: [34, 30] };

export function createDiagram(root, model, { cast, variant = 'stage', mode = (model.modes || [{ id: 'auto' }])[0].id, scale = 1 } = {}) {
  const map = root.querySelector('.dg__map');
  const panel = root.querySelector('.dg__panel');
  const rail = root.querySelector('[data-step-rail]');
  const ctl = root.querySelector('[data-dg-play]');
  const modeBtns = [...root.querySelectorAll('[data-dg-mode]')];
  const isStage = variant === 'stage', isMini = variant === 'mini';
  let steps = stepsFor(model, mode);
  const nw = model.narrow || { w: 360, h: 480 };

  /* ── Board ───────────────────────────────────────────────────────────────────────────────────────────────────── */
  map.style.setProperty('--nar', `${nw.w} / ${nw.h}`);
  const band = BAND[variant] || BAND.stage; map.style.setProperty('--pb', band[0] + 'px'); map.style.setProperty('--pbn', band[1] + 'px');
  const canvas = document.createElement('canvas'); canvas.className = 'dg__ink'; canvas.setAttribute('aria-hidden', 'true'); map.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const actors = {};
  for (const [id, a] of Object.entries(model.actors)) {
    const el = document.createElement('div'); el.className = `dg__actor dg__actor--${a.fig.split(':')[0]}`; el.dataset.id = id;
    el.style.setProperty('--x', (a.at[0] / W * 100) + '%'); el.style.setProperty('--y', `calc((100% - var(--pb)) * ${(a.at[1] / H).toFixed(4)})`);
    const an = a.atN || a.at; el.style.setProperty('--xn', (an[0] / nw.w * 100) + '%'); el.style.setProperty('--yn', `calc((var(--bh, 100%) - var(--pbn)) * ${(an[1] / nw.h).toFixed(4)} - var(--dgt, 0px))`);
    el.style.setProperty('--s', Math.round(a.size * scale) + 'px'); el.style.setProperty('--sn', (a.sizeN || Math.round(a.size * 0.78)) + 'px');
    if (a.small) el.classList.add('dg__actor--small');
    const both = (w, n) => (n ? `<span class="only-wide">${w}</span><span class="only-narrow">${n}</span>` : w);
    el.innerHTML = `<span class="dg__fig"><canvas aria-hidden="true"></canvas></span><span class="dg__tag"><b>${both(a.label, a.labelN)}</b>${a.sub ? `<small>${both(a.sub, a.subN)}</small>` : ''}<i class="dg__chip" hidden></i></span>`;
    map.appendChild(el);
    actors[id] = { ...a, id, el, cv: el.querySelector('canvas'), chip: el.querySelector('.dg__chip'), tag: el.querySelector('.dg__tag'), painted: '' };
  }
  const links = Object.entries(model.links).map(([id, l]) => ({ id, ...l }));
  const linkOf = Object.fromEntries(links.map((l) => [l.id, l]));
  const labels = document.createElement('div'); labels.className = 'dg__labels'; map.appendChild(labels);

  // On phones the stage's board is laid out at its full narrow height (bh) but shown cropped to the box of every actor any
  // step brings in (crop()), so the board starts at its highest figure and ends at its painted set instead of a tall
  // half-empty map. The box is the walkthrough's final state, reserved before it plays: steps only fade actors in inside
  // it, and nothing below moves. top is the band cut off above the highest figure (board px).
  let narrow = narrowQ.matches, box = { w: 1, h: 1 }, bh = 1, top = 0, dpr = 1, colours = {}, lit = null;
  const cropping = () => narrow && isStage;
  const figSize = (a) => (narrow ? (a.sizeN || Math.round(a.size * 0.78)) : Math.round(a.size * scale));
  const pos = (a) => { const p = narrow ? (a.atN || a.at) : a.at; return narrow ? [p[0] / nw.w * box.w, p[1] / nw.h * (bh - band[1]) - top] : [p[0] / W * box.w, p[1] / H * (box.h - band[0])]; };
  /** Phones: the map starts just above the highest figure and ends just under the lowest actor of the whole walkthrough
   *  (its figure, name and, if any step gives it one, its chip). Measured once per width, never per step. */
  const chipped = new Set((model.modes || [{ id: mode }]).flatMap((md) => stepsFor(model, md.id)).flatMap((st) => st.states || [])
    .filter((x) => 'chip' in x.set || 'chipN' in x.set).map((x) => x.actor));
  for (const [id, a] of Object.entries(model.actors)) if (a.state?.chip) chipped.add(id);
  function crop() {
    top = 0;
    if (!cropping()) { map.style.removeProperty('--dgh'); map.style.removeProperty('--dgt'); return; }
    let low = 0, high = bh;
    for (const a of Object.values(actors)) {
      let chip = 0;
      if (a.chip.hidden && chipped.has(a.id)) { const cs = getComputedStyle(a.chip); chip = (parseFloat(cs.height) || 0) + (parseFloat(cs.marginTop) || 0); }
      const y = pos(a)[1] - figSize(a) / 2; high = Math.min(high, y); low = Math.max(low, y + a.el.offsetHeight + chip);
    }
    top = Math.max(0, Math.floor(high - 14));
    map.style.setProperty('--dgt', `${top}px`); map.style.setProperty('--dgh', `${Math.ceil(Math.min(bh, low + 14) - top)}px`);
  }
  function measure() {
    for (const a of Object.values(actors)) {
      a.tw = a.tag.offsetWidth; a.th = a.tag.offsetHeight;
      // Keep a name and its chip inside the board: an actor near an edge slides its tag inward.
      const [x] = pos(a); const lo = x - a.tw / 2, hi = x + a.tw / 2; const nudge = lo < 2 ? 2 - lo : hi > box.w - 2 ? box.w - 2 - hi : 0;
      a.tag.style.translate = nudge ? `${nudge.toFixed(1)}px 0` : '';
    }
  }
  function inside(a, [x, y]) {
    const [cx, cy] = pos(a), r = figSize(a) / 2;
    if (Math.abs(x - cx) <= r + 8 && Math.abs(y - cy) <= r + 8) return true;
    return Math.abs(x - cx) <= a.tw / 2 + 6 && y >= cy + r && y <= cy + r + 10 + a.th;
  }
  function geometry() {
    for (const l of links) {
      const A = actors[l.a], B = actors[l.b]; const [ax, ay] = pos(A), [bx, by] = pos(B);
      const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy) || 1; const k = (narrow && l.bendN !== undefined ? l.bendN : l.bend || 0);
      const cx = (ax + bx) / 2 - dy / d * k * d, cy = (ay + by) / 2 + dx / d * k * d;
      const pts = []; let len = 0; const N = 64;
      for (let i = 0; i <= N; i++) { const u = i / N; const x = (1 - u) * (1 - u) * ax + 2 * (1 - u) * u * cx + u * u * bx, y = (1 - u) * (1 - u) * ay + 2 * (1 - u) * u * cy + u * u * by; if (i) len += Math.hypot(x - pts[pts.length - 1][0], y - pts[pts.length - 1][1]); pts.push([x, y, len]); }
      l.pts = pts; l.len = len;
      // Trim each end where the thread leaves the actor: its figure, and its name and chip below it.
      let i0 = 0; while (i0 < N && inside(A, pts[i0])) i0++;
      let i1 = N; while (i1 > 0 && inside(B, pts[i1])) i1--;
      l.s0 = pts[i0][2] + 3; l.s1 = pts[i1][2] - 3;
    }
  }
  const at = (l, s) => { const p = l.pts; let lo = 0, hi = p.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m][2] < s) lo = m; else hi = m; } const a = p[lo], b = p[hi]; const u = (s - a[2]) / ((b[2] - a[2]) || 1); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, b[0] - a[0], b[1] - a[1]]; };

  function readColours() {
    const cs = getComputedStyle(root); const g = (k) => cs.getPropertyValue(k).trim();
    colours = { fg: g('--fg'), sun: g('--sun'), 'sun-ink': g('--sun-ink'), azure: g('--azure'), ember: g('--ember'), live: g('--live'), gold: g('--attention') };
  }
  function size() {
    narrow = narrowQ.matches; const r = map.getBoundingClientRect(); box = { w: r.width, h: r.height }; dpr = Math.min(2, devicePixelRatio || 1);
    bh = cropping() ? box.w * nw.h / nw.w : box.h; crop();
    if (cropping()) { map.style.setProperty('--bh', `${bh}px`); canvas.style.height = `${bh - top}px`; } else { map.style.removeProperty('--bh'); canvas.style.height = ''; }
    canvas.width = Math.round(box.w * dpr); canvas.height = Math.round((bh - top) * dpr); measure(); geometry(); placeLabels(); fitShots(); draw();
  }

  /* ── Figures (painted by the shared cast owner; a Bot repaints when its mood changes) ──────────────────────────── */
  async function paint(a, mood) {
    const t = theme(), s = figSize(a); const key = `${t}|${s}|${mood || ''}`; if (a.painted === key) return; a.painted = key;
    if (!(s > 0)) { a.painted = ''; return; }
    await paintFig(cast, a.cv, a.fig, { size: s, theme: t, mood: mood || 'quiet' });
    if (!a.fig.startsWith('bot:')) a.cv.style.marginBottom = '0';
  }

  /* ── State: what every actor looks like at step i, time t ───────────────────────────────────────────────────── */
  function stateAt(i, t) {
    const out = {}; for (const a of Object.values(actors)) out[a.id] = { ...(a.state || {}) };
    for (let j = 0; j <= i; j++) for (const s of steps[j].states || []) if (j < i || s.at <= t) {
      // A set that names `chip` without `chipN` ends any earlier narrow wording, so the phone never shows a stale chip.
      const o = out[s.actor]; if ('chip' in s.set && !('chipN' in s.set)) delete o.chipN; Object.assign(o, s.set);
    }
    return out;
  }
  let shown = {};
  function applyState(i, t) {
    const st = stateAt(i, t); const step = steps[i]; let changed = false;
    const focus = lit || (isMini ? null : step.focus);
    for (const a of Object.values(actors)) {
      const s = st[a.id]; const vis = (a.from || 0) <= i; const on = !focus || focus.includes(a.id);
      const chip = isMini ? '' : (narrow && s.chipN) || s.chip || '';
      const key = `${vis}|${on}|${s.mood || ''}|${chip}|${s.tone || ''}`; if (shown[a.id] === key) continue; shown[a.id] = key;
      a.el.classList.toggle('is-in', vis); a.el.classList.toggle('is-dim', vis && !on); a.on = on;
      a.el.dataset.tone = isMini ? '' : s.tone || ''; a.el.dataset.mood = s.mood || '';
      if (chip) { a.chip.textContent = chip; a.chip.hidden = false; } else a.chip.hidden = true;
      a.tone = isMini ? '' : s.tone || '';
      if (a.fig.startsWith('bot:')) paint(a, s.mood);
      changed = true;
    }
    if (changed) { measure(); geometry(); placeLabels(); }
  }

  /* ── Packets and labels for the current step ────────────────────────────────────────────────────────────────── */
  let packets = [];
  function buildStep(i) {
    labels.innerHTML = '';
    packets = isMini ? [] : (steps[i].flows || []).map((f, n) => {
      const K = KINDS[f.kind] || KINDS.job; const chars = Array.from({ length: f.n || K.n }, (_, q) => K.set[Math.floor(hash(i * 31 + n, q) * K.set.length)]);
      const text = narrow && f.labelN !== undefined ? f.labelN : f.label; // labelN: the narrow board's wording ('' hides it there)
      let lab = null; if (text) { lab = document.createElement('span'); lab.className = `dg__lab dg__lab--${f.kind}`; lab.textContent = text; labels.appendChild(lab); }
      return { ...f, dur: f.dur || 1.1, K, chars, lab, link: linkOf[f.link] };
    });
    placeLabels();
  }
  function placeLabels() {
    for (const p of packets) {
      if (!p.lab || !p.link?.pts) continue; const l = p.link; const shift = (narrow && p.shiftN !== undefined ? p.shiftN : p.shift) || 0; const s = (l.s0 + l.s1) / 2 + shift * (l.s1 - l.s0);
      const [x, y, dx, dy] = at(l, s); const d = Math.hypot(dx, dy) || 1; const side = (narrow && p.sideN !== undefined ? p.sideN : p.side) || 1; const off = narrow ? 12 : 15;
      const hw = p.lab.offsetWidth / 2 + 4; p.lab.style.left = clamp(x - dy / d * off * side, hw, box.w - hw) + 'px'; p.lab.style.top = (y + dx / d * off * side) + 'px';
    }
  }

  /* ── Drawing ─────────────────────────────────────────────────────────────────────────────────────────────────── */
  function dot(x, y, r) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 6.2832); }
  function draw() {
    const i = cur.i, t = cur.t, step = steps[i]; const still = reduced() || isMini;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, box.w, bh - top);
    const hot = new Set(isMini ? [] : step.hot || []);
    for (const p of packets) if (still || t >= p.at - 0.2) hot.add(p.link.id);
    const pitch = narrow ? 6.5 : 8.5, rIdle = narrow ? 1.3 : 1.7, rHot = narrow ? 1.7 : 2.3;
    // Links: dotted threads; the ones this step uses are lit in the signature colour.
    for (const l of links) {
      const A = actors[l.a], B = actors[l.b];
      if ((A.from || 0) > i || (B.from || 0) > i || (l.from || 0) > i) continue;
      const span = l.s1 - l.s0; if (span <= 4) continue; const n = Math.max(2, Math.round(span / pitch));
      const on = lit ? (A.on && B.on) : hot.has(l.id); const quiet = lit ? !on : (step.focus && !isMini && !(step.focus.includes(l.a) && step.focus.includes(l.b)));
      ctx.beginPath(); for (let k = 0; k <= n; k++) { const [x, y] = at(l, l.s0 + span * k / n); dot(x, y, on ? rHot : rIdle); }
      ctx.fillStyle = on ? colours['sun-ink'] : colours.fg; ctx.globalAlpha = on ? 1 : quiet ? 0.16 : 0.34; ctx.fill();
    }
    ctx.globalAlpha = 1;
    // State rings: a dotted ring in the state's colour around an actor that needs attention or has failed.
    for (const a of Object.values(actors)) {
      if (!a.el.classList.contains('is-in') || !a.tone || a.tone === 'ok' || a.tone === 'info') continue;
      const [x, y] = pos(a); const R = figSize(a) / 2 + 8; const n = Math.round(6.2832 * R / 6);
      ctx.beginPath(); for (let k = 0; k < n; k++) { const q = k / n * 6.2832; dot(x + Math.cos(q) * R, y + Math.sin(q) * R, narrow ? 1.4 : 1.8); }
      ctx.fillStyle = a.tone === 'fail' ? colours.ember : colours.gold; ctx.globalAlpha = a.el.classList.contains('is-dim') ? 0.35 : 1; ctx.fill(); ctx.globalAlpha = 1;
    }
    // Packets: a short stream of fixed glyphs travelling along the link; a soft ring where it lands.
    const fs = narrow ? 12 : 15, gap = narrow ? 9 : 11.5;
    ctx.font = `600 ${fs}px "JetBrains Mono", ui-monospace, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const p of packets) {
      if (p.lab) p.lab.classList.toggle('is-on', still || t >= p.at);
      if (still) continue;
      const u = (t - p.at) / p.dur; if (u < 0 || u > 1.5) continue;
      const l = p.link; const fwd = (p.dir || 1) > 0; const span = l.s1 - l.s0; const head = ease(u) * (span + p.chars.length * gap);
      ctx.fillStyle = colours[p.K.col] || colours.sun;
      p.chars.forEach((ch, q) => {
        const s = head - q * gap; if (s < 0 || s > span) return; const ss = fwd ? l.s0 + s : l.s1 - s; const [x, y] = at(l, ss);
        ctx.globalAlpha = clamp(Math.min(s, span - s) / 20) * (1 - q * 0.1); ctx.fillText(ch, x, y);
      });
      if (u > 1 && u < 1.5) { // landing ring, once
        const tgt = actors[fwd ? l.b : l.a]; const [x, y] = pos(tgt); const k = (u - 1) / 0.5; const R = figSize(tgt) / 2 + 8 + k * 16; const n = Math.round(6.2832 * R / 7);
        ctx.globalAlpha = (1 - k) * 0.75; ctx.beginPath(); for (let m = 0; m < n; m++) { const q = m / n * 6.2832; dot(x + Math.cos(q) * R, y + Math.sin(q) * R, 1.3); } ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /* ── Panel, rail and paths ───────────────────────────────────────────────────────────────────────────────────── */
  const figs = panel ? [...panel.querySelectorAll('[data-shot]')] : [];
  // The shared step rail (engines/step-rail.js): picking a stop plays that step; the walk keeps the dot on the current one.
  const railApi = rail ? armStepRail(rail, { onPick: (n) => { cur.started = true; go(n, { user: true }); } }) : null;
  const q = (s) => panel?.querySelector(s);
  const count = q('[data-dg-count]'), title = q('[data-dg-title]'), say = q('[data-dg-say]'), cap = q('[data-dg-cap]'), shotsEl = q('.dg__shots');
  /** Phones: the proof frame takes the tallest of the walkthrough's pictures (at most its 1.25 frame), each picture pinned
   *  to its top, so every step's picture starts at the same place right under the board and nothing below moves. */
  function fitShots() {
    if (!shotsEl) return;
    const pics = [...shotsEl.querySelectorAll('.dg__shot .dg-pic')].filter((p) => getComputedStyle(p).display !== 'none');
    if (!cropping() || !pics.length) { shotsEl.style.removeProperty('--shh'); return; }
    // From each screenshot's own aspect ratio (a phone frame or a placeholder fills the frame), not its momentary box.
    const w = shotsEl.clientWidth, max = w / 1.25;
    const h = Math.max(...pics.map((p) => { const [x, y] = (getComputedStyle(p.querySelector('.cap') || p).aspectRatio.match(/[\d.]+/g) || []).map(Number); return x && y && !p.classList.contains('dg-pic--phone') ? Math.min(max, w * y / x) : max; }));
    shotsEl.style.setProperty('--shh', `${Math.ceil(h)}px`);
  }
  function showStep(i, user) {
    if (!panel) return; const s = steps[i];
    count.textContent = `${i + 1} of ${steps.length}`; title.textContent = s.title; say.textContent = s.say; cap.textContent = s.cap || ''; // the model's plain caption (the server renders the same words, escaped)
    const v = model.steps[i][mode]?.shot ? mode : 'auto';
    figs.forEach((f) => f.classList.toggle('is-on', +f.dataset.shot === i && (f.dataset.variant || 'auto') === v));
    // Load this step's and the next step's pictures now, so a quick step change never shows an empty frame.
    figs.forEach((f) => { if (+f.dataset.shot === i || +f.dataset.shot === i + 1) f.querySelectorAll(`img.t-${theme()}`).forEach((im) => { if (im.loading !== 'eager') im.loading = 'eager'; }); });
    railApi?.select(i); railApi?.walk(i);
    panel.setAttribute('aria-live', user ? 'polite' : 'off');
    root.dataset.step = s.id;
  }
  function setMode(m, { user = true } = {}) {
    if (!model.modes || m === mode) return; mode = m; steps = stepsFor(model, mode); root.dataset.mode = m;
    modeBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.dgMode === m)));
    const first = model.steps.findIndex((s) => model.modes.some((md) => s[md.id] && typeof s[md.id] === 'object'));
    cur.started = true;
    go(Math.min(cur.i, first < 0 ? cur.i : first), { mode: reduced() ? 'still' : 'auto', user });
  }

  /* ── Clock ───────────────────────────────────────────────────────────────────────────────────────────────────── */
  // mode: 'auto' advances through the steps; 'step' plays the chosen step to its end; 'still' is frozen (paused, finished, reduced).
  const cur = { i: 0, t: 0, mode: 'still', started: false, done: false };
  const markReduced = () => root.toggleAttribute('data-reduced', reduced());
  markReduced(); matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', markReduced);
  let raf = 0, last = 0, visible = false;
  const running = () => cur.mode !== 'still' && visible && !document.hidden;
  function loop(now) {
    raf = 0; const dt = Math.min(0.05, (now - last) / 1000); last = now;
    cur.t += dt; const s = steps[cur.i];
    if (cur.t >= s.dur) {
      if (cur.mode === 'auto' && cur.i < steps.length - 1) { go(cur.i + 1, { mode: 'auto' }); }
      else { cur.t = s.dur; cur.mode = 'still'; if (cur.i === steps.length - 1) cur.done = true; syncCtl(); }
    }
    applyState(cur.i, cur.t); draw();
    if (running()) raf = requestAnimationFrame(loop);
  }
  function kick() { root.classList.toggle('is-running', running()); if (!raf && running()) { last = performance.now(); raf = requestAnimationFrame(loop); } }
  function syncCtl() {
    root.classList.toggle('is-running', running());
    if (!ctl) return; const playing = cur.mode === 'auto';
    ctl.dataset.state = playing ? 'playing' : cur.done ? 'done' : 'paused';
    ctl.setAttribute('aria-label', playing ? 'Pause the walkthrough' : cur.done ? 'Play the walkthrough again' : 'Play the walkthrough');
    ctl.querySelector('span').textContent = playing ? 'Pause' : cur.done ? 'Replay' : 'Play';
  }
  function go(i, { mode: m = 'step', user = false } = {}) {
    cur.i = clamp(i, 0, steps.length - 1); cur.done = false;
    if (reduced() || isMini) { cur.mode = 'still'; cur.t = steps[cur.i].dur; } else { cur.mode = m; cur.t = 0; }
    buildStep(cur.i); showStep(cur.i, user); applyState(cur.i, cur.t); draw(); syncCtl(); kick();
  }

  ctl?.addEventListener('click', () => {
    cur.started = true;
    if (cur.mode === 'auto') { cur.mode = 'still'; syncCtl(); return; }
    if (cur.done || (cur.i === steps.length - 1 && cur.t >= steps[cur.i].dur)) { go(0, { mode: 'auto', user: true }); return; }
    cur.mode = 'auto'; if (cur.t >= steps[cur.i].dur) go(cur.i + 1, { mode: 'auto', user: true }); else { syncCtl(); kick(); }
  });
  modeBtns.forEach((b, n) => {
    b.addEventListener('click', () => setMode(b.dataset.dgMode));
    b.addEventListener('keydown', (e) => { if (!/^Arrow(Left|Right)$/.test(e.key)) return; e.preventDefault(); const o = modeBtns[(n + (e.key === 'ArrowRight' ? 1 : modeBtns.length - 1)) % modeBtns.length]; o.focus(); setMode(o.dataset.dgMode); });
  });

  /* ── Lifecycle ───────────────────────────────────────────────────────────────────────────────────────────────── */
  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && !cur.started && e.intersectionRatio >= 0.3 && !isMini) { cur.started = true; if (reduced()) go(steps.length - 1); else go(0, { mode: 'auto' }); }
    kick();
  }, { threshold: [0, 0.3] });
  io.observe(map);
  document.addEventListener('visibilitychange', () => { if (document.hidden && raf) { cancelAnimationFrame(raf); raf = 0; } kick(); });
  const paintAll = () => { const st = stateAt(cur.i, cur.t); Object.values(actors).forEach((a) => paint(a, st[a.id].mood)); };
  new ResizeObserver(() => {
    const was = narrow; if (cropping() && narrowQ.matches && map.getBoundingClientRect().width === box.w) return; // only the reserved height settled
    size(); if (was !== narrow) { Object.values(actors).forEach((a) => { a.painted = ''; }); shown = {}; buildStep(cur.i); applyState(cur.i, cur.t); paintAll(); draw(); } }).observe(map);
  onTheme(() => { readColours(); Object.values(actors).forEach((a) => { a.painted = ''; }); paintAll(); draw(); });

  document.fonts?.ready.then(size); // names grow when the web font arrives
  readColours();
  if (isMini) { cur.i = steps.length - 1; cur.t = steps[cur.i].dur; }
  root.dataset.mode = mode;
  buildStep(cur.i); showStep(cur.i, false); applyState(cur.i, cur.t); paintAll(); size(); syncCtl();
  return {
    go, setMode,
    get mode() { return mode; },
    /** mini: bring these actors forward (null for all). */
    light(ids) { lit = ids && ids.length ? ids : null; shown = {}; applyState(cur.i, cur.t); draw(); },
  };
}
