// The job itself, as a line with branches, from one edge of the screen to the other. The trunk is your lead. Every helper leaves the line
// it was started from and comes back where its result arrived, so one line becomes a hundred and one again. Under it runs your own line:
// a sandwich. Move over it to read any moment and any helper. On a phone it runs down the page.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, lerp, press, run, set } from '../scene.js';
import { NAME, logos } from './crowd.js';

/** Minutes after 12:30. */
const ASK = 1, LUNCH = 4, ANSWER = 29, BACK = 53, DONE = 55, clock = (m) => { const n = Math.round(12 * 60 + 30 + m); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
const LINE = { claude: '#f0936a', codex: '#f4f0e8', antigravity: '#7f9dff', opencode: '#b5ab9b', cursor: '#cfc6b6', grok: '#a39b90' };
/** Six crews: [what they do, the lead, who works for it, where its line runs (-3 is on top), how many follow one another in each of its lanes]. */
const CREWS = [
  ['Product pages', 'codex', ['codex', 'claude', 'codex', 'opencode', 'antigravity'], -3, [1, 2, 3, 1, 2, 3, 2, 2]], ['Pictures', 'antigravity', ['antigravity', 'claude', 'antigravity', 'grok', 'codex'], -2, [2, 1, 2, 3, 1, 2, 3, 2]], ['Prices', 'claude', ['claude', 'codex', 'claude', 'cursor'], -1, [3, 2, 1, 2, 2, 3, 2, 1]],
  ['German', 'claude', ['claude', 'antigravity', 'claude', 'codex', 'claude'], 1, [2, 2, 3, 1, 1, 2, 2, 3]], ['French', 'codex', ['codex', 'opencode', 'claude', 'codex', 'antigravity'], 2, [1, 3, 2, 2, 3, 1, 1, 2]], ['Checks', 'antigravity', ['antigravity', 'codex', 'antigravity', 'grok', 'claude'], 3, [2, 2, 1, 3, 2, 1, 1, 3]],
];
const JOBS = { 'Product pages': 'Page', Pictures: 'Picture', Prices: 'Price list', German: 'German, page', French: 'French, page', Checks: 'Test cart' };
/** How long a line takes to leave and to come back, in minutes: the further, the longer. */
const turn = (dy) => 2.1 + Math.abs(dy) * 0.031;

/** Every line: who, from which line, in which lane, from when to when. The outer crews leave first and come back last, so nobody crosses a crowd. */
function grow() {
  const all = [], LANE = 11;
  CREWS.forEach(([job, e, who, side, lanes], i) => {
    const far = Math.abs(side), y = Math.sign(side) * (far * 96 - 46), t0 = 1.8 + (3 - far) * 1.7 + (side > 0 ? 0.8 : 0), t1 = DONE - 1.6 - (3 - far) * 2.4 - (side > 0 ? 1.1 : 0), lead = { e, job: `${job}, lead`, t0, t1, y, from: 0, lead: true }; all.push(lead); let n = 0;
    const a = t0 + turn(y) + 0.8, b = t1 - turn(y) - 0.8;
    lanes.forEach((count, lane) => {
      const out = Math.floor(lane / 2) + 1, dir = lane % 2 ? 1 : -1, s = i * 40 + lane, late = (4 - out) * 0.9 + hash(s, 2) * 3.4, early = (4 - out) * 0.7 + hash(s, 3) * 4.6, room = (b - early - a - late) / count;
      for (let j = 0; j < count; j++) { const at = a + late + room * j + (j ? hash(s + j, 5) * 1.6 : 0); all.push({ e: who[(lane * 3 + j * 2 + i) % who.length], job: `${JOBS[job]} ${++n}`, t0: at, t1: a + late + room * (j + 1) - (j < count - 1 ? hash(s + j, 7) * 1.4 : 0), y: y + dir * out * LANE, from: lead }); }
    });
  });
  // Three that are worth finding: one that never came back, one that changed agents, one that had to ask you.
  const pick = (job, n) => all.find((l) => l.job === `${JOBS[job]} ${n}`);
  const lost = pick('Pictures', 6), moved = pick('German', 8), asked = pick('Checks', 5); Object.assign(lost, { open: true, t1: lost.t0 + 9 }); Object.assign(moved, { e: 'claude', then: 'codex', at: (moved.t0 + moved.t1) / 2 }); asked.ask = [ANSWER - 6, ANSWER]; return { all, lost, moved, asked };
}
const { all: LINES, lost: LOST, moved: MOVED, asked: ASKED } = grow(), HELPERS = LINES.length;
const FIND = [
  ['All of it', `<b>${HELPERS} helpers, one line back.</b> And a sandwich.`],
  ['Who didn’t come back?', `<b>${LOST.job} stopped at ${clock(LOST.t1)}.</b> Its line ends open: no result.`, LOST],
  ['Who changed agents?', `<b>${NAME[MOVED.e]} began it, ${NAME[MOVED.then]} finished it.</b> The new mark is where it changed.`, MOVED],
  ['What did you do?', `<b>One answer, at ${clock(ANSWER)}.</b> ${ASKED.job} had waited ${ASKED.ask[1] - ASKED.ask[0]} minutes for it.`, ASKED],
];

export const html = `<div class="sw-tl"><div class="sw-tl__v"><canvas aria-hidden="true"></canvas>
  <p class="sw-tl__n" data-n="lead">${mark('claude')}<b>Your lead</b></p><p class="sw-tl__n" data-n="you"><i>M</i><b>You</b></p>
  <p class="sw-tl__m" data-n="ask"><b>${clock(ASK)}</b> “Get the shop ready for the sale.”</p><p class="sw-tl__m" data-n="lunch">Lunch</p><p class="sw-tl__m" data-n="yes"><b>${clock(ANSWER)}</b> “Keep the old prices.”</p><p class="sw-tl__m" data-n="done"><b>${clock(DONE)}</b> “Ready. ${HELPERS - 1} of ${HELPERS} are back.”</p>
  <p class="sw-tl__at" hidden><b></b><span></span></p></div>
  <div class="sw-tl__f"><div class="sw-k" role="group" aria-label="Find it on the line">${FIND.map(([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div><p class="sw-say ed-reserve"><span role="status">${FIND[0][1]}</span>${reserveHTML(FIND.map((f) => f[1]))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-tl'), view = el.querySelector('.sw-tl__v'), canvas = view.querySelector('canvas'), keys = [...el.querySelectorAll('.sw-k button')], says = el.querySelector('.sw-say span'), tip = el.querySelector('.sw-tl__at'), note = Object.fromEntries([...el.querySelectorAll('[data-n]')].map((n) => [n.dataset.n, n]));
  const PLAY = 6.4, SHOW = [[8.6, 1], [12.4, 2], [16.2, 3], [20, 0]], END = 27; let W, H, k, down, long, mid, you, whole, marks, small, found = 0, held = false, aim = null, from = 0, now = 0, dots = 1;
  const at = (m) => long[0] + (m / 58) * (long[1] - long[0]), back = (p) => ((p - long[0]) / (long[1] - long[0])) * 58, unit = () => (long[1] - long[0]) / 58;
  /** Where a line is across the page at `p` along it: leaving, on its way, coming back. */
  const across = (l, p) => { const y0 = l.from ? l.from.y : 0, d = turn(l.y - y0) * unit(), a = at(l.t0), b = at(l.t1); return mid + lerp(y0, l.y, Math.min(ease((p - a) / d), l.open ? 1 : ease((b - p) / d))) * k; };
  const xy = (p, q) => (down ? [q, p] : [p, q]);
  function trace(c, l, a = at(l.t0), b = at(l.t1)) { const n = Math.max(2, Math.ceil((b - a) / 7)); c.beginPath(); for (let i = 0; i <= n; i++) { const p = lerp(a, b, i / n); c.lineTo(...xy(p, across(l, p))); } c.stroke(); }
  function badge(c, e, p, q, size) { const [x, y] = xy(p, q); c.fillStyle = '#0e1215'; c.beginPath(); c.arc(x, y, size * 0.72, 0, 7); c.fill(); c.drawImage((size > 13 ? marks : small)[e], x - size / 2, y - size / 2, size, size); }
  function ring(c, p, q, r, hue, full) { const [x, y] = xy(p, q); c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = full ? hue : '#0e1215'; c.fill(); c.strokeStyle = hue; c.lineWidth = 2; c.stroke(); }
  /** One helper from beginning to end, with its marks. */
  function one(c, l, w) {
    c.lineCap = 'round'; c.lineWidth = w; c.strokeStyle = LINE[l.e]; if (l.then) { trace(c, l, at(l.t0), at(l.at)); c.strokeStyle = LINE[l.then]; trace(c, l, at(l.at), at(l.t1)); } else trace(c, l);
    if (l.ask) { c.strokeStyle = '#ffc046'; c.lineWidth = w + 1.4; trace(c, l, at(l.ask[0]), at(l.ask[1])); }
    const size = (l.lead ? 17 : 10.5) * (w > 2.6 ? 1.6 : 1), p = at(l.t0 + turn(l.y - (l.from ? l.from.y : 0))); if (!down || l.lead || w > 2.6) badge(c, l.e, p + size, across(l, p + size), size); if (l.then) badge(c, l.then, at(l.at), across(l, at(l.at)), size);
    if (l.open) ring(c, at(l.t1), across(l, at(l.t1)), w > 2.6 ? 6 : 3.6, '#ff7a6b');
  }
  /** Everything once, so that a frame only has to uncover it. */
  function paint() {
    whole = document.createElement('canvas'); whole.width = canvas.width; whole.height = canvas.height; const c = whole.getContext('2d'); c.scale(dots, dots);
    LINES.filter((l) => !l.lead).forEach((l) => one(c, l, down ? 1.2 : 1.5)); LINES.filter((l) => l.lead).forEach((l) => one(c, l, 2.4));
  }
  const show = (i) => { found = i; press(keys, i); if (says.innerHTML !== FIND[i][1]) says.innerHTML = FIND[i][1]; };
  keys.forEach((b, i) => { b.onclick = () => { held = true; if (now - from < PLAY) from = now - PLAY; if (!i && !found) { from = now; } show(i); scene.redraw(); }; });
  const place = (n, p, q, x = '-50%', y = '-50%') => { const [a, b] = xy(p, q); n.style.transform = `translate(${a.toFixed(1)}px, ${b.toFixed(1)}px) translate(${x}, ${y})`; };
  const scene = { el, canvas, still: 60, threshold: 0.25,
    async layout(w, h, phone, dpr) {
      W = w; H = h; down = phone; dots = dpr; const run = down ? H : W, side = down ? 92 : clamp((W - 1500) / 2 + 40, 52, 260); long = [side + (down ? 0 : 60), run - (down ? 74 : side)];
      k = down ? (W - 96) / 600 : (H - 128) / 590; mid = down ? 40 + (W - 56) / 2 : (H - 96) / 2 + 6; you = down ? 22 : H - 44;
      const all = Object.keys(LINE); [marks, small] = await Promise.all([logos(all, 27 * dpr, (e) => LINE[e]), logos(all, 17 * dpr, (e) => LINE[e])]); paint();
      place(note.lead, down ? 24 : long[0] - 104, mid, down ? '-50%' : '0', down ? '-50%' : '-50%'); place(note.you, down ? 24 : long[0] - 104, down ? 8 : you, '0');
      if (down) { place(note.ask, at(ASK) - 9, 34, '0', '-100%'); place(note.lunch, at(17), 4, '0', '-50%'); place(note.yes, at(ANSWER) + 9, 34, '0', '0'); place(note.done, at(DONE) + 9, 34, '0', '0'); }
      else { place(note.ask, at(ASK), you, '-6px', '14px'); place(note.lunch, at((LUNCH + ANSWER) / 2), you); place(note.yes, at(ANSWER), you, '-50%', '14px'); place(note.done, at(DONE), you, '-100%', '14px'); }
    },
    frame(c, t) {
      now = t; let u = STILL ? 60 : t - from; if (!STILL && !held && u > END) { from = t; u = 0; show(0); }
      if (!STILL && !held) { let i = 0; for (const [s, f] of SHOW) if (u >= s) i = f; if (i !== found) show(i); }
      const run = down ? H : W, m = lerp(-1.5, 58, clamp(u / PLAY)), front = u >= PLAY ? run : at(m), hot = aim ? aim.line : FIND[found][2], dim = hot ? 0.2 : 1;
      // The trunk and you.
      const flat = (q, hue, w, a, b) => { c.strokeStyle = hue; c.lineWidth = w; c.beginPath(); c.moveTo(...xy(a, q)); c.lineTo(...xy(Math.min(b, front), q)); if (front > a) c.stroke(); };
      flat(mid, LINE.claude, 4, 0, run); flat(you, 'rgba(255,255,255,.42)', 2, 0, run); const tie = (min, a, b, hue) => { if (m < min) return; const p = at(min); c.strokeStyle = hue; c.lineWidth = 1.3; c.setLineDash([2, 5]); c.beginPath(); c.moveTo(...xy(p, a)); c.lineTo(...xy(p, b)); c.stroke(); c.setLineDash([]); };
      tie(ASK, you, mid, 'rgba(255,255,255,.6)'); tie(DONE, you, mid, 'rgba(255,255,255,.6)');
      c.save(); c.beginPath(); if (down) c.rect(0, 0, W, front); else c.rect(0, 0, front, H); c.clip(); c.globalAlpha = dim; c.drawImage(whole, 0, 0, W, H); c.globalAlpha = 1; if (hot) one(c, hot, 3.4); c.restore();
      tie(ANSWER, you, across(ASKED, at(ANSWER)), 'rgba(255,192,70,.95)');
      // Everybody who is at work at this moment.
      if (front < run) { c.fillStyle = 'rgba(255,255,255,.09)'; if (down) c.fillRect(0, front, W, 1); else c.fillRect(front, 0, 1, H); for (const l of LINES) if (m > l.t0 && m < l.t1) { const [x, y] = xy(front, across(l, front)), r = l.lead ? 4.6 : 2.7; c.fillStyle = l.ask && m > l.ask[0] && m < l.ask[1] ? '#ffc046' : LINE[l.then && m > l.at ? l.then : l.e]; c.globalAlpha = 0.24; c.beginPath(); c.arc(x, y, r * 2.4, 0, 7); c.fill(); c.globalAlpha = 1; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); } }
      for (const [min, q, hue] of [[ASK, mid, LINE.claude], [DONE, mid, LINE.claude], [ASK, you, '#fff'], [ANSWER, you, '#ffc046'], [DONE, you, '#fff']]) if (m >= min) ring(c, at(min), q, 5.5, hue, true);
      for (const [n, min] of [['ask', ASK], ['lunch', LUNCH + 4], ['yes', ANSWER], ['done', DONE]]) note[n].style.opacity = clamp((m - min) / 1.6);
      if (aim) { const [x, y] = xy(aim.p, 0); c.fillStyle = 'rgba(255,255,255,.3)'; if (down) c.fillRect(0, y, W, 1); else c.fillRect(x, 0, 1, you - 8); }
    } };
  /** Read a moment and a helper with the pointer. */
  function read(e) {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, p = down ? y : x, q = down ? x : y; if (now - from < PLAY && !STILL) return; const m = back(p); if (m < 0 || m > 58 || (!down && q > you - 14)) { leave(); return; }
    let line = null, near = 15; for (const l of LINES) if (m > l.t0 && m < l.t1) { const d = Math.abs(across(l, p) - q); if (d < near) { near = d; line = l; } } const busy = LINES.filter((l) => m > l.t0 && m < l.t1).length; aim = { p, line };
    tip.hidden = false; set(tip.firstElementChild, line ? line.job : clock(m)); set(tip.lastElementChild, line ? `${NAME[line.then && m > line.at ? line.then : line.e]}, ${clock(line.t0)} to ${clock(line.t1)}${line.open ? ', no result' : ''}` : busy ? `${busy} at work` : 'Only your lead'); tip.style.transform = `translate(${clamp(x, 110, W - 110).toFixed(0)}px, ${Math.max(8, y - 22).toFixed(0)}px) translate(-50%, -100%)`; if (STILL) scene.redraw();
  }
  const leave = () => { if (!aim) return; aim = null; tip.hidden = true; if (STILL) scene.redraw(); };
  view.addEventListener('pointermove', read); view.addEventListener('pointerdown', read); view.addEventListener('pointerleave', leave);
  return run(scene);
}
