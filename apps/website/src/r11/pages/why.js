// Round 11 · Why Happier. Preserves every beloved R10 interactive module (upgraded to 0.3 truth),
// wires R11 chrome (wireR11Chrome, armAlphaControls), R11 marks (paintMarks), R11 icon morphs
// (armR11IconMorphs), and adds the 4 new 0.3 interactive sections:
//   #switch, #sandboxes, #sync-pools, #secrets-plugins.
import { boot, $, $$, theme, mountPlanetStage } from '../engines/support-shim.js';
import { armCaps } from '../engines/why-caps.js';
import { reduced, isDark } from '../engines/lab-shim.js';
import { paintArt, SCENES } from '../engines/art.js';
import { DOT_ICONS } from '../engines/doticon.js';
import { PLANET_SAMPLER, planetLightForProgress, createPlanetDots } from '../engines/planet.mjs';
import { wireR11Chrome, armAlphaControls } from '../engines/alpha-shim.js';
import { paintMarks } from '../engines/marks-r11.js';
import { armR11IconMorphs } from '../engines/icon-morph.js';
import { switchHTML, mountSwitch } from '../data/agents.js';
import { mountComputeTopology } from '../engines/compute-topology.js';
import { mountWorkerPool } from '../engines/worker-pool.js';
import { armStepRail } from '../engines/step-rail.js';
import { LOOP_STOPS, LOOP_START } from './why-loop.js';

const SLOTS = {
  computer: 'computer.hero',
  triage: 'triage.hero',
  channels: 'channels.hero',
  discussionDesktop: 'discussion.hero',
};
const SLOT_COPY = {
  computer: ['machines', 'Computer preview', 'A machine’s real desktop, controlled from desktop, web, or phone.'],
  triage: ['bell', 'Triage', 'Issues from GitHub, Sentry and PostHog in one list.'],
  channels: ['chat', 'A thread from Slack', 'A threaded reply synced to a Discussion.'],
};
const slotHTML = (name) => {
  const v = SLOTS[name];
  if (v) { const [stem, crop] = v.split('|'); return `<div class="cap win" data-cap="${stem}" ${crop ? `data-crop="${crop}"` : ''} data-alt="${SLOT_COPY[name][1]}"></div>`; }
  const [icon, t, say] = SLOT_COPY[name];
  return `<div class="slot"><canvas data-dot-icon="${icon}" data-size="36" data-accent=".5" aria-hidden="true"></canvas><div><b>${t}</b><span>${say}</span></div></div>`;
};

const main = $('#main');
const world = boot({ current: 'why' });
wireR11Chrome();
armAlphaControls();

$$('[data-slot]').forEach((el) => { el.innerHTML = slotHTML(el.dataset.slot); });
if (SLOTS.discussionDesktop) {
  const p = $('.people__phone');
  if (p) {
    p.className = 'cap win people__win';
    p.dataset.cap = SLOTS.discussionDesktop;
    p.dataset.crop = 'win';
    $('#peoplePlate').classList.add('plate--people-win');
  }
}
armCaps();

SCENES['why-table'] = { planets: [{ x: 0.5, top: 0.26, r: 0.3, light: [0.1, -0.9, 0.42] }], stars: 1 };
SCENES['why-three'] = { planets: [{ x: 0.12, top: 0.42, r: 0.3, light: [0.65, -0.55, 0.5] }, { x: 0.9, top: 0.03, r: 0.13, light: [-0.65, -0.2, 0.7] }], stars: 1 };

const dprOf = () => Math.min(2, devicePixelRatio || 1);
function whileVisible(el, start, stop, margin = '0px') {
  if (!el) return;
  let inView = false, active = false;
  const sync = () => {
    const want = inView && !document.hidden;
    if (want === active) return;
    active = want;
    if (want) start(); else stop();
  };
  document.addEventListener('visibilitychange', sync);
  if (!('IntersectionObserver' in window)) { inView = true; sync(); return; }
  new IntersectionObserver(([e]) => { inView = e.isIntersecting; sync(); }, { rootMargin: margin }).observe(el);
}

/* ── Signs: each reason's own dot icon lit like the planet ────────────────────────────────────────────────── */
const { PLANET_PALETTES, shadePlanetDot } = PLANET_SAMPLER;
const iconMaskCache = new Map();
function iconMask(name, css) {
  const key = `${name}|${css}`;
  const hit = iconMaskCache.get(key);
  if (hit) return hit;
  const m = document.createElement('canvas'); m.width = m.height = css; const g = m.getContext('2d', { willReadFrequently: true });
  const k = css / 26; g.setTransform(k, 0, 0, k, k, k); g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = 2.3;
  const re = /<(path|rect|circle)\b([^>]*)\/?>/g, at = (a, n) => { const r = new RegExp(`\\b${n}="([^"]*)"`).exec(a); return r ? r[1] : null; }; let x;
  while ((x = re.exec(DOT_ICONS[name] || ''))) {
    const [, tag, a] = x, path = new Path2D(); let closed;
    if (tag === 'path') { const d = at(a, 'd') || ''; path.addPath(new Path2D(d)); closed = /z\s*$/i.test(d.trim()); }
    else if (tag === 'rect') { path.roundRect(+at(a, 'x') || 0, +at(a, 'y') || 0, +at(a, 'width'), +at(a, 'height'), +(at(a, 'rx') || 0)); closed = true; }
    else { path.arc(+at(a, 'cx'), +at(a, 'cy'), +at(a, 'r'), 0, Math.PI * 2); closed = +at(a, 'r') > 1.4; }
    if (closed) { g.fillStyle = 'rgba(255,255,255,.42)'; g.fill(path); }
    g.strokeStyle = '#fff'; g.stroke(path);
  }
  const d = g.getImageData(0, 0, css, css).data;
  const fn = (X, Y) => d[((Math.min(css - 1, Y | 0) * css) + Math.min(css - 1, X | 0)) * 4 + 3] / 255;
  iconMaskCache.set(key, fn);
  return fn;
}
function paintSign(c) {
  const css = c.clientWidth || +c.dataset.size || 72, sign = c.dataset.sign, p = +(c.dataset.p || 0.6), t = theme(), dark = t !== 'light';
  if (c.dataset.icon) { paintIconSign(c, css, p, dark); return; }
  const pitch = +(c.dataset.pitch || Math.max(2.4, css / 22)), dpr = dprOf();
  c.width = Math.round(css * dpr); c.height = Math.round(css * dpr);
  const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, css, css);
  const sample = { palette: PLANET_PALETTES[dark ? 'dark' : 'light'], light: planetLightForProgress(p), reveal: 1, breath: 0.5, spin: 0.6 + p * 3, glow: 0.8, reach: 7.5, gamma: dark ? 1 : 0.8, fleck: 0, detail: 0.4, full: 0 };
  const L = css * 0.94, T = css * 0.24, C = css / 2, n = Math.floor(css / pitch), off = (css - (n - 1) * pitch) / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const X = off + i * pitch, Y = off + j * pitch, u = X - C, v = Y - C;
    const inH = Math.abs(u) <= L / 2 && Math.abs(v) <= T / 2, inV = sign === '+' && Math.abs(v) <= L / 2 && Math.abs(u) <= T / 2;
    if (!inH && !inV) continue;
    const s = shadePlanetDot(u / (css * 0.5) * 0.94, v / (css * 0.5) * 0.94, i & 3, j & 3, sample);
    let rgb, a = 1, r = pitch * 0.38;
    // Light: every icon is the text ink (owner, round 12); the planet colours stay a dark-theme glow.
    if (s.lit) { rgb = dark ? s.rgb : [24, 24, 27]; }
    else { rgb = dark ? [92, 100, 170] : [24, 24, 27]; a = dark ? 0.6 : 0.4; r = pitch * 0.3; }
    x.fillStyle = `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${a})`;
    x.beginPath(); x.arc(X, Y, r, 0, 7); x.fill();
  }
}
function paintIconSign(c, css, p, dark) {
  const pitch = +(c.dataset.pitch || Math.max(2.2, css / 24)), dpr = dprOf(), cov = iconMask(c.dataset.icon, Math.round(css));
  c.width = Math.round(css * dpr); c.height = Math.round(css * dpr);
  const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, css, css);
  const sample = { palette: PLANET_PALETTES[dark ? 'dark' : 'light'], light: planetLightForProgress(p), reveal: 1, breath: 0.5, spin: 0.6 + p * 3, glow: 0.8, reach: 7.5, gamma: dark ? 1 : 0.8, fleck: 0, detail: 0.4, full: 0 };
  const C = css / 2, n = Math.floor(css / pitch), off = (css - (n - 1) * pitch) / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const X = off + i * pitch, Y = off + j * pitch, a = cov(X, Y); if (a < 0.22) continue;
    const s = shadePlanetDot((X - C) / C * 0.94, (Y - C) / C * 0.94, i & 3, j & 3, sample);
    const rgb = dark ? (s.lit ? s.rgb : [120, 128, 190]) : [24, 24, 27]; // light: the text ink (owner, round 12)
    const strong = a > 0.6, r = pitch * (strong ? 0.4 : 0.3);
    x.fillStyle = `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${strong ? 1 : dark ? 0.55 : 0.5})`;
    x.beginPath(); x.arc(X, Y, r, 0, 7); x.fill();
  }
}
const paintSigns = () => $$('canvas[data-sign]').forEach(paintSign);

/* ── Live agent-switching session demo (#switch, reused from /features/agents) ──────────────────────────────── */
{
  const host = $('#whySwitchHost');
  if (host) {
    host.innerHTML = switchHTML();
    const art = $('canvas.art', host);
    if (art) { art.dataset.art = 'rise'; art.dataset.seed = '17'; }
    mountSwitch(host);
  }
}

/* ── Plate art ─────────────────────────────────────────────────────────────────────────────────────────────── */
const arts = $$('canvas[data-art]');
const artNear = new WeakSet();
const paintOne = (c) => paintArt(c, { scene: c.dataset.art, theme: theme(), seed: +c.dataset.seed, pitch: innerWidth < 760 ? 4 : 5 });
const artIO = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting && !artNear.has(e.target)) { artNear.add(e.target); paintOne(e.target); artIO.unobserve(e.target); } }), { rootMargin: '600px 0px' }) : null;
arts.forEach((c) => (artIO ? artIO.observe(c) : paintOne(c)));
const repaintArts = () => arts.forEach((c) => { if (artNear.has(c)) paintOne(c); });

/* ── Terminal ──────────────────────────────────────────────────────────────────────────────────────────────── */
const TERM = [
  ['d', '$ happier claude'],
  ['', '● I tightened the guard and kept the setup intent intact.'],
  ['d', '  if (!credentials) {\n    return <Redirect href="/auth" />;\n  }'],
  ['a', '> Great. Leave a note for the reviewer and queue the follow-up to validate the restore path.'],
  ['', '● Queued the restore-path follow-up and added a reviewer note with the exact redirect invariant.'],
  ['a', '> Also validate the restore path after auth succeeds and keep the reviewer note anchored.'],
  ['d', '  Queued. Working…'],
];
{
  const body = $('#termBody');
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const line = ([c, s]) => `<span class="${c}">${esc(s)}</span>\n`;
  const finished = TERM.map(line).join('');
  body.innerHTML = finished;
  if (!reduced()) {
    let played = false, termRaf = 0, finishedTyping = false;
    const play = () => {
      if (played) return; played = true;
      let i = 3, j = 0, last = 0, drawn = false; const done = TERM.slice(0, 3).map(line);
      const tick = (now) => {
        termRaf = 0;
        if (document.hidden) return;
        if (i >= TERM.length) { finishedTyping = true; body.innerHTML = finished; return; }
        const [c, s] = TERM[i], typed = c === 'a';
        let changed = !drawn;
        if (now - last > (typed ? 22 : 12)) { j += typed ? 1 : 3; last = now; changed = true; }
        if (j >= s.length) { done.push(line(TERM[i])); i++; j = 0; last = now + 260; changed = true; }
        if (changed) {
          drawn = true;
          body.innerHTML = done.join('') + (i < TERM.length ? `<span class="${TERM[i][0]}">${esc(TERM[i][1].slice(0, j))}</span><span class="cursor"></span>` : '');
        }
        if (i < TERM.length) termRaf = requestAnimationFrame(tick);
        else finishedTyping = true;
      };
      document.addEventListener('visibilitychange', () => {
        if (finishedTyping) return;
        if (document.hidden) { cancelAnimationFrame(termRaf); termRaf = 0; }
        else if (!termRaf) termRaf = requestAnimationFrame(tick);
      });
      body.innerHTML = ''; termRaf = requestAnimationFrame(tick);
    };
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); play(); } }, { threshold: 0.5 });
    io.observe(body);
  }
}

/* ── #switch uses a static real-screenshot plate + 3-beat caption strip ─────────────────────────────────────── */

/* ── Wall of phones ────────────────────────────────────────────────────────────────────────────────────────── */
{
  const wall = $('#wall'), track = $('#wallTrack');
  const mq = matchMedia('(min-width: 761px)');
  let wallOnscreen = true, over = Math.max(0, track.scrollWidth - innerWidth), lastDrift = '';
  const drift = () => {
    if (!mq.matches) return;
    const r = wall.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (innerHeight - r.top) / (innerHeight + r.height)));
    const next = `${(-over * (reduced() ? 0.5 : t)).toFixed(1)}px`;
    if (next !== lastDrift) { lastDrift = next; track.style.setProperty('--drift', next); }
  };
  let tick = false;
  const queueDrift = () => { if (!wallOnscreen || tick) return; tick = true; requestAnimationFrame(() => { tick = false; if (wallOnscreen) drift(); }); };
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { wallOnscreen = e.isIntersecting; if (wallOnscreen) queueDrift(); }, { rootMargin: '200px 0px' }).observe(wall);
  }
  addEventListener('scroll', queueDrift, { passive: true });
  let wallRz = 0;
  addEventListener('resize', () => { if (wallRz) return; wallRz = requestAnimationFrame(() => { wallRz = 0; over = Math.max(0, track.scrollWidth - innerWidth); if (wallOnscreen) drift(); }); }, { passive: true });
  drift();
}

/* ── #sandboxes and #sync-pools reuse the shared compute map and worker pool (same figures as Machines/Teams/Agents) ── */
{
  const sb = $('#sandboxes'), sp = $('#sync-pools');
  if (sb) mountComputeTopology(sb);
  if (sp) mountWorkerPool(sp);
}

/* ── The line of work (#loop) ──────────────────────────────────────────────────────────────────────────────── */
// One current stop: the agent's. The shared step rail (engines/step-rail.js) marks it and walks the dot there, and the status,
// the panel and the picture all follow it. Picking a stop moves the agent there; a stop that waits holds it until Approve.
{
  const STOPS = LOOP_STOPS;
  const status = $('#loopStatus'), approve = $('#loopApprove');
  const gates = new Set(STOPS.filter((s) => s.gate).map((s) => s.id));
  let at = LOOP_START, waiting = false, running = false, timer = 0;
  const DWELL = 3200, TRAVEL = 1300; // read a stop's panel; the dot's walk (editorial.css .ed-loop__agent transition)
  $('#loopShots').innerHTML = STOPS.map((s, i) => (s.slot ? `<div class="loop__slot" data-i="${i}">${slotHTML(s.slot)}</div>` : `<div class="cap ${s.crop === 'phone' ? 'device loop__phone' : 'win'}" data-cap="${s.cap}" ${s.crop ? `data-crop="${s.crop}"` : ''} data-alt="${s.alt}" data-i="${i}"></div>`)).join('');
  armCaps($('#loopShots'));
  const shots = $$('[data-i]', $('#loopShots'));
  const rail = armStepRail($('#loopDemo [data-step-rail]'), { onPick: (i) => go(i, { jump: false }) });
  function show() {
    const s = STOPS[at];
    rail.select(at);
    $('#loopTitle').textContent = s.t; $('#loopText').textContent = s.say; $('#loopMarks').hidden = !s.marks;
    $('#loopGate').checked = gates.has(s.id);
    shots.forEach((c, k) => { c.classList.toggle('on', k === at); c.setAttribute('aria-hidden', k !== at); });
    status.innerHTML = waiting ? `<b>Waiting for you</b> at ${s.t}` : `The agent is on ${s.t}`;
    approve.hidden = !waiting;
  }
  // Move the agent to stop i: everything shows i at once; a stop that waits holds the walk, any other moves on after DWELL.
  function go(i, { jump = false } = {}) {
    clearTimeout(timer);
    at = i; waiting = gates.has(STOPS[at].id);
    rail.walk(at, { jump }); show();
    if (!waiting && running && !reduced()) timer = setTimeout(() => go((at + 1) % STOPS.length, { jump: at === STOPS.length - 1 }), DWELL + (jump ? 0 : TRAVEL));
  }
  approve.addEventListener('click', () => go((at + 1) % STOPS.length));
  $('#loopGate').addEventListener('change', (e) => {
    const s = STOPS[at]; if (e.target.checked) gates.add(s.id); else gates.delete(s.id);
    rail.gate(at, e.target.checked);
    if (waiting && !e.target.checked) go((at + 1) % STOPS.length); else { waiting = gates.has(s.id); if (waiting) clearTimeout(timer); show(); }
  });
  if (reduced()) { at = STOPS.findIndex((s) => s.gate); waiting = true; rail.walk(at, { jump: true }); show(); }
  else {
    show();
    whileVisible($('#loopDemo'), () => { if (running) return; running = true; if (!waiting) go(at, { jump: true }); }, () => { running = false; clearTimeout(timer); });
  }
}

/* ── Dotted connectors ─────────────────────────────────────────────────────────────────────────────────────── */
function dotLine(x, a, b, { pitch = 7, r = 1.3, color, phase = null, hot = 'rgba(255,177,74,1)', span = 3 } = {}) {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy), n = Math.max(1, Math.round(d / pitch));
  const rHot = r * 1.5;
  let hasIdle = false, hasHot = false;
  x.beginPath();
  for (let i = 0; i <= n; i++) {
    const on = phase != null && Math.abs(i - phase * n) <= span;
    if (on) { hasHot = true; continue; }
    hasIdle = true;
    const t = i / n, px = a[0] + dx * t, py = a[1] + dy * t;
    x.moveTo(px + r, py); x.arc(px, py, r, 0, 7);
  }
  if (hasIdle) { x.fillStyle = color; x.fill(); }
  if (hasHot) {
    x.beginPath();
    for (let i = 0; i <= n; i++) {
      if (Math.abs(i - phase * n) > span) continue;
      const t = i / n, px = a[0] + dx * t, py = a[1] + dy * t;
      x.moveTo(px + rHot, py); x.arc(px, py, rHot, 0, 7);
    }
    x.fillStyle = hot; x.fill();
  }
}
const inkFor = () => (isDark() ? 'rgba(242,239,233,0.2)' : 'rgba(25,23,20,0.2)');
const hotFor = () => (isDark() ? 'rgba(255,177,74,1)' : 'rgba(197,106,0,1)');
function sizeCanvas(c) {
  const r = c.getBoundingClientRect(), k = dprOf(), W = Math.round(r.width * k), H = Math.round(r.height * k);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const x = c.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); return { x, w: r.width, h: r.height, r, k };
}
const rel = (el, r) => { const b = el.getBoundingClientRect(); return { l: b.left - r.left, r: b.right - r.left, t: b.top - r.top, b: b.bottom - r.top, cx: b.left + b.width / 2 - r.left, cy: b.top + b.height / 2 - r.top }; };

/* ── The same action (#actions) ────────────────────────────────────────────────────────────────────────────── */
{
  const root = $('#same'), c = $('#sameLines'), rows = $$('.same__from li', root), one = $('.same__one', root), to = $('.same__to', root);
  const CYCLE = 3400; let raf = 0, live = false, lastActive = -2, layout = null;
  const wide = matchMedia('(min-width: 1081px)');
  const measureLayout = () => {
    if (!wide.matches) { layout = null; return null; }
    const sized = sizeCanvas(c);
    layout = { ...sized, O: rel(one, sized.r), T: rel(to, sized.r), Rs: rows.map((row) => rel(row, sized.r)) };
    return layout;
  };
  function frame(now) {
    raf = 0;
    const k = reduced() ? null : (now / CYCLE) % rows.length, active = k == null ? -1 : Math.floor(k), f = k == null ? 0 : k - active;
    if (active !== lastActive) { lastActive = active; rows.forEach((r, i) => r.toggleAttribute('data-on', i === active)); }
    if (wide.matches) {
      const L = layout ?? measureLayout();
      if (L) {
        L.x.setTransform(L.k, 0, 0, L.k, 0, 0); L.x.clearRect(0, 0, L.w, L.h);
        const color = inkFor(), hot = hotFor();
        L.Rs.forEach((R, i) => { dotLine(L.x, [R.r + 4, R.cy], [L.O.l - 4, L.O.cy], { color, hot, phase: i === active && f < 0.55 ? f / 0.55 : null }); });
        dotLine(L.x, [L.O.r + 4, L.O.cy], [L.T.l - 8, L.O.cy], { color, hot, phase: f >= 0.55 && f < 0.95 ? (f - 0.55) / 0.4 : null });
      }
    }
    if (live && !reduced() && !document.hidden) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (live && !document.hidden && !raf) raf = requestAnimationFrame(frame); };
  const paintStill = () => { layout = null; if (reduced() || !live) { const was = live; live = false; frame(performance.now()); live = was; } };
  whileVisible(root, () => { if (live) return; live = true; kick(); }, () => { live = false; cancelAnimationFrame(raf); raf = 0; }, '80px');
  let sameRz = 0;
  addEventListener('resize', () => { if (!sameRz) sameRz = requestAnimationFrame(() => { sameRz = 0; paintStill(); }); }, { passive: true });
  document.fonts?.ready.then(paintStill); world.onRepaint(paintStill);
}

/* ── One setup (#once) ─────────────────────────────────────────────────────────────────────────────────────── */
{
  const root = $('#net'), c = $('#netLines'), planet = $('#netPlanet'), says = $('#netSays'), ms = $$('.net__machines li', root);
  const paintPlanet = () => {
    const size = 72, k = dprOf(), px = size * k;
    if (planet.width !== px || planet.height !== px) { planet.width = px; planet.height = px; }
    planet.style.width = planet.style.height = size + 'px';
    const x = planet.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, size, size);
    for (const d of createPlanetDots({ size, theme: theme(), light: planetLightForProgress(0.72) })) if (d.opacity > 0) { x.fillStyle = `rgba(${d.rgb[0]},${d.rgb[1]},${d.rgb[2]},${d.opacity})`; x.beginPath(); x.arc(d.x, d.y, d.radius * 1.1, 0, 7); x.fill(); }
  };
  const PHASES = [
    { say: 'Add an MCP server, once', ms: 2600 },
    { say: 'Every machine has it', ms: 2200 },
    { say: 'A session on MacBook Pro starts a subagent on Mac Studio', ms: 3000 },
    { say: 'The subagent reports back', ms: 2600 },
  ];
  let raf = 0, live = false, t0 = 0, lastPhase = -1, layout = null;
  const total = PHASES.reduce((a, p) => a + p.ms, 0);
  const measureLayout = () => {
    const sized = sizeCanvas(c);
    layout = { ...sized, A: rel(planet, sized.r), M: ms.map((m) => rel($('canvas', m), sized.r)) };
    return layout;
  };
  function draw(now) {
    raf = 0;
    const L = layout ?? measureLayout();
    L.x.setTransform(L.k, 0, 0, L.k, 0, 0); L.x.clearRect(0, 0, L.w, L.h);
    const color = inkFor(), hot = hotFor(); const { A, M } = L;
    let t = reduced() ? total - 1 : (now - t0) % total, p = 0; while (t >= PHASES[p].ms) { t -= PHASES[p].ms; p++; }
    const f = t / PHASES[p].ms;
    if (p !== lastPhase) {
      lastPhase = p;
      if (!reduced() && says.textContent !== PHASES[p].say) says.textContent = PHASES[p].say;
      ms.forEach((li) => li.toggleAttribute('data-on', p === 1));
    }
    M.forEach((m) => { dotLine(L.x, [A.cx, A.b + 26], [m.cx, m.t - 2], { color, hot, phase: p === 0 && !reduced() ? Math.min(1, f * 1.25) : null }); });
    const a = M[0], b = M[1], y = a.b + 40;
    if (p >= 2 && !reduced()) {
      const q = p === 2 ? f : 1 - f;
      dotLine(L.x, [a.cx, a.b + 30], [a.cx, y], { color, pitch: 5 }); dotLine(L.x, [a.cx, y], [b.cx, y], { color, hot, phase: q, pitch: 5 }); dotLine(L.x, [b.cx, y], [b.cx, b.b + 30], { color, pitch: 5 });
    } else if (reduced()) { dotLine(L.x, [a.cx, a.b + 30], [a.cx, y], { color, pitch: 5 }); dotLine(L.x, [a.cx, y], [b.cx, y], { color, pitch: 5 }); dotLine(L.x, [b.cx, y], [b.cx, b.b + 30], { color, pitch: 5 }); }
    if (live && !reduced() && !document.hidden) raf = requestAnimationFrame(draw);
  }
  const kick = () => { if (live && !reduced() && !document.hidden && !raf) raf = requestAnimationFrame(draw); };
  const onLayout = () => { layout = null; if (!live) draw(performance.now()); };
  paintPlanet(); world.onRepaint(() => { layout = null; paintPlanet(); if (reduced() || !live) { const was = live; live = false; t0 = 0; draw(performance.now()); live = was; } });
  let netRz = 0;
  addEventListener('resize', () => { if (!netRz) netRz = requestAnimationFrame(() => { netRz = 0; onLayout(); }); }, { passive: true });
  document.fonts?.ready.then(onLayout);
  if (reduced()) { says.textContent = 'A session on MacBook Pro can start a subagent on Mac Studio'; requestAnimationFrame(() => draw(0)); }
  whileVisible(root, () => { if (live || reduced()) return; live = true; t0 = performance.now(); kick(); }, () => { live = false; cancelAnimationFrame(raf); raf = 0; });
}

/* ── #secrets-plugins uses a static real-screenshot plate + 3-beat caption strip ───────────────────────────── */

/* ── Accounts (#accounts) ──────────────────────────────────────────────────────────────────────────────────── */
{
  const list = $('#barsList'), status = $('#barsStatus');
  const ACC = [{ n: 'Personal', v: 62, rate: 1.6, reset: '2h 10m' }, { n: 'Work', v: 41, rate: 1.5, reset: '38m' }, { n: 'On-call', v: 12, rate: 1.1, reset: '4d 0h' }];
  list.innerHTML = ACC.map((a) => `<li class="bar"><div class="bar__top"><b>${a.n}</b><span class="here"><i></i>Your session</span><time>resets in ${a.reset}</time></div><span class="bar__dots"><i></i></span><span class="bar__v"></span></li>`).join('');
  const rows = $$('.bar', list); const LIMIT = 90; let active = 0, timer = 0;
  const say = (s) => { status.textContent = s; };
  const render = () => rows.forEach((r, i) => {
    const a = ACC[i]; r.toggleAttribute('data-active', i === active); r.toggleAttribute('data-low', a.v >= 80);
    $('.bar__dots i', r).style.setProperty('--v', `${a.v}%`); $('.bar__v', r).textContent = `${Math.round(a.v)}% used`;
  });
  const tick = () => {
    const a = ACC[active]; a.v += a.rate;
    if (a.v >= LIMIT) {
      const to = [1, 0, 2].find((i) => i !== active && ACC[i].v < 70) ?? 2;
      say(`${a.n} is near its limit. Swapping to ${ACC[to].n}: its quota expires first.`);
      active = to;
      setTimeout(() => { a.v = 8; render(); }, 11000);
    }
    render();
  };
  say('Your session is on Personal.'); render();
  if (reduced()) { ACC[0].v = 90; ACC[1].v = 41; active = 1; say('Personal is near its limit. Swapped to Work: its quota expires first.'); render(); }
  else whileVisible($('#bars'), () => { clearInterval(timer); timer = setInterval(tick, 500); }, () => clearInterval(timer));
}

/* ── Taste (#taste) ────────────────────────────────────────────────────────────────────────────────────────── */
{
  const root = $('#compare'), input = $('#compareInput');
  const home = () => (isDark() ? 30 : 70);
  const setX = (v) => root.style.setProperty('--x', `${v}%`);
  let touched = false;
  const rest = () => { if (!touched) { input.value = home(); setX(home()); } };
  rest(); world.onRepaint(rest);
  input.addEventListener('input', () => { touched = true; setX(+input.value); });
  input.addEventListener('pointerdown', () => { touched = true; });
  if (!reduced()) {
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return; io.disconnect();
      const t0 = performance.now(), D = 1600, from = home();
      const step = (now) => { if (touched) return; const p = Math.min(1, (now - t0) / D), v = from + 12 * Math.sin(p * Math.PI) * (1 - p * 0.2); setX(v.toFixed(2)); if (p < 1) requestAnimationFrame(step); else setX(from); };
      requestAnimationFrame(step);
    }, { threshold: 0.6 });
    io.observe(root);
  }
}

/* ── Yours (#yours) ────────────────────────────────────────────────────────────────────────────────────────── */
const LOGO_HEAD = 'M0,15 C0,6.716 6.716,0 15,0 L28.359,0 C30.703,0 32.109,1.406 32.109,3.75 L32.109,22.734 C32.109,29.766 32.578,30.469 37.734,30.469 L52.266,30.469 C57.891,30.469 57.891,29.063 57.891,22.031 L57.891,3.75 C57.891,1.406 59.297,0 61.641,0 L75,0 C83.284,0 90,6.716 90,15 L90,52 A14,14 0 0 1 76,66 L14,66 A14,14 0 0 1 0,52 Z';
{
  const room = $('#room');
  const face = (b) => `<img class="t-dark" src="/r11/assets/bots/${b}-dark.png" alt="" loading="lazy"><img class="t-light" src="/r11/assets/bots/${b}-light.png" alt="" loading="lazy">`;
  const fig = (who, cap, cls = '') => `<figure class="${cls}"><div class="room__who">${who}</div><figcaption>${cap}</figcaption></figure>`;
  room.innerHTML = fig('<canvas data-moon=".62"></canvas>', 'You')
    + fig('<canvas data-moon=".5"></canvas><canvas data-moon=".8"></canvas>', 'Your team')
    + fig(face('crab') + face('octopus'), 'Your bots')
    + fig('<canvas data-mark="claude" data-size="56"></canvas><canvas data-mark="codex" data-size="56"></canvas><canvas data-mark="antigravity" data-size="56"></canvas><canvas data-mark="opencode" data-size="56"></canvas>', 'Your agents', 'room__agents')
    + fig('<canvas data-seat></canvas>', 'Happier: no access', 'room__us');
  $('#peopleBots').innerHTML = ['pup', 'ghost'].map(face).join('');
}
let logoHeadPath = null;
function paintRoom() {
  const small = document.documentElement.clientWidth <= 760, t = theme();
  $$('canvas[data-moon]').forEach((c) => {
    const size = small ? 36 : (+c.dataset.size || 72), k = dprOf(), px = size * k;
    if (c.width !== px || c.height !== px) { c.width = px; c.height = px; }
    c.style.width = c.style.height = size + 'px';
    const x = c.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, size, size);
    for (const d of createPlanetDots({ size, theme: t, light: planetLightForProgress(+c.dataset.moon) })) if (d.opacity > 0) { x.fillStyle = `rgba(${d.rgb[0]},${d.rgb[1]},${d.rgb[2]},${d.opacity})`; x.beginPath(); x.arc(d.x, d.y, d.radius * 1.3, 0, 7); x.fill(); }
  });
  $$('canvas[data-seat]').forEach((c) => {
    const size = small ? 60 : 84, h = Math.round(size * 0.74), k = dprOf(), pw = size * k, ph = h * k;
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    c.style.width = size + 'px'; c.style.height = h + 'px';
    const x = c.getContext('2d'), u = (size - 4) / 90; x.setTransform(k * u, 0, 0, k * u, k * 2, k * 2);
    x.strokeStyle = isDark() ? 'rgba(242,239,233,.62)' : 'rgba(25,23,20,.56)'; x.lineWidth = Math.max(1.3, size / 40) / u; x.lineCap = 'round'; x.setLineDash([0, (size >= 60 ? 6.5 : 4.5) / u]);
    if (!logoHeadPath && typeof Path2D !== 'undefined') logoHeadPath = new Path2D(LOGO_HEAD);
    if (logoHeadPath) x.stroke(logoHeadPath);
  });
  $$('.cast__who canvas[data-mark]').forEach((c) => { c.dataset.size = small ? 24 : 48; });
}

/* ── The total (#total) ────────────────────────────────────────────────────────────────────────────────────── */
{
  const led = $('#ledger'); $$('li', led).forEach((li, i) => li.style.setProperty('--n', i));
  const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { led.classList.add('in'); io.disconnect(); } }, { threshold: 0.2 });
  io.observe(led);
  mountPlanetStage($('[data-stage]'));
}

/* ── Paint & boot ──────────────────────────────────────────────────────────────────────────────────────────── */
const paintAll = () => { paintSigns(); repaintArts(); paintRoom(); paintMarks(main, theme()); };
world.onRepaint(paintAll);
world.ready();
armR11IconMorphs(main);
addEventListener('load', () => world.setQuiet());
let rz = 0, lastW = innerWidth;
addEventListener('resize', () => { if (innerWidth === lastW) return; lastW = innerWidth; clearTimeout(rz); rz = setTimeout(paintAll, 160); });
