// The bell board of an old house, as wide as the screen. Every way work comes in has its own bell: a label on an issue, your own Action,
// an alarm, a clock. Pull one, and whoever was dozing on the bench under it jumps up and gets to work. The small bells between them are
// the ready-made workflows.
import { icon, mark } from '../../engines/aui.js';
import { WORKFLOW_STARTERS } from '../../generated/workflow-starters.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, press, run } from '../scene.js';
import { box, disc, line, logos, piece, robot } from './parts.js';

const row = (g, name, end = '') => `<span class="fy-b__i">${g}<b>${name}</b>${end}</span>`, tag = (t) => `<em data-tag>${t}</em>`, bad = (t) => `<em data-bad>${t}</em>`;
/** Each way in: its bell's name, the real thing that rings it, who answers, and what the bell brings back. */
export const WAYS = [
  { name: 'Tag it', ui: row(mark('github', 15), 'Checkout stays disabled', tag('agent-ok')) + row(mark('linear', 15), 'Refunds miss the ledger', tag('agent-ok')), who: 'Work a labelled queue', to: 'claims each one in order and opens a reviewed pull request.', by: 'claude', from: 'github' },
  { name: 'Press your own Action', ui: `<span class="fy-b__i"><span class="fy-b__a"><b>Repro first, then fix</b><i>${icon('chevD', 13)}</i></span><em>3 selected</em></span><span class="fy-b__g"><i data-on>A session each</i><i>One session for all</i></span>`, who: 'Your Action', to: 'starts the sessions, and a review runs after every turn.', by: 'codex', from: 'linear' },
  { name: 'Let a signal start it', ui: row(mark('sentry', 15), 'TypeError in checkout', bad('Escalating')) + row(icon('activity', 15), 'api /health down', bad('2 min')), who: 'Fix an incident', to: 'investigates, fixes, watches CI and stops at PR opened.', by: 'antigravity', from: 'sentry' },
  { name: 'Put it on a schedule', ui: row(icon('clock', 15), 'Repo hygiene sweep', '<em>Nightly 02:00</em>') + row(icon('clock', 15), 'Daily self-repair', '<em>Weekdays 07:00</em>'), who: 'Scheduled Workflows', to: 'turn confirmed findings and failed runs into Tasks for the queue.', by: 'opencode', from: 'jira' },
];
const say = (w) => `<b>${w.who}</b> ${w.to}`;
export const html = `<div class="fy-b"><canvas aria-hidden="true"></canvas><div class="fy-b__r" role="group" aria-label="Ways to start the work">${WAYS.map((w, i) => `<button type="button" aria-pressed="${!i}"><strong>${w.name}</strong><span class="fy-b__c">${w.ui}</span></button>`).join('')}</div>
  <p class="fy-say ed-reserve"><span aria-live="polite">${say(WAYS[0])}</span>${reserveHTML(WAYS.map(say))}</p></div>`;

const EVERY = 3.4, CROWD = ['claude', 'antigravity', 'codex', 'opencode', 'claude', 'cursor', 'codex', 'grok'];

export function mount(host) {
  const el = host.querySelector('.fy-b'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span');
  let W, H, k, small, faces, spots = [], bells = [], bench = [], floor, at = 0, since = 0.35, patience = 0;
  const ring = (i, mine) => { at = i; since = 0; patience = mine ? 9 : 0; press(keys, i); text.innerHTML = say(WAYS[i]); };
  keys.forEach((b, i) => { b.onclick = () => { ring(i, true); if (STILL) since = 1.6; scene.redraw(); }; });
  function bell(c, x, y, r, swing, lit) {
    // A coil of spring from the board, and the bell on its end.
    c.save(); c.translate(x, y); c.strokeStyle = '#d9b36b'; c.lineWidth = Math.max(1.6, r * 0.11); c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(r * 1.1, r * 0.1, r * 0.85, r * 0.75); c.stroke(); c.translate(r * 0.85, r * 0.75); c.rotate(swing); c.beginPath(); c.moveTo(0, 0); c.lineTo(0, r * 0.4); c.stroke(); disc(c, 0, r * 1.95, r * 0.22, '#8a5a1e');
    c.fillStyle = lit ? '#ffd873' : '#d9a441'; c.beginPath(); c.moveTo(-r, r * 1.8); c.quadraticCurveTo(-r * 0.62, r * 1.45, -r * 0.6, r * 0.9); c.arc(0, r * 0.9, r * 0.6, Math.PI, 0); c.quadraticCurveTo(r * 0.62, r * 1.45, r, r * 1.8); c.closePath(); c.fill(); box(c, -r * 1.06, r * 1.68, r * 2.12, r * 0.2, lit ? '#ffe9ae' : '#b98128', r * 0.1); c.restore();
  }
  const scene = {
    el, canvas, still: 1.4, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 1100; k = small ? 0.8 : clamp(W / 1700, 0.86, 1.05); faces = await logos(50 * dpr); floor = H - 26 * k; const a = canvas.getBoundingClientRect();
      spots = keys.map((b) => { const r = b.getBoundingClientRect(); return { x: r.left - a.left + r.width / 2, top: r.top - a.top }; });
      // The small bells fill the board between the four, one for each ready-made workflow.
      const gap = small ? W / 8 : (W - 40) / Math.ceil((WORKFLOW_STARTERS.length - 4) / 1.3), y = small ? 30 : 40 * k; bells = Array.from({ length: Math.ceil(W / gap) }, (_, i) => ({ x: (i + 0.5) * gap, y })).filter((b) => small || spots.every((s) => Math.abs(s.x - b.x) > 52 * k));
      const step = (small ? 74 : 112) * k; const free = Array.from({ length: Math.ceil(W / step) + 1 }, (_, i) => i * step).filter((x) => spots.every((s) => Math.abs((small ? W * (spots.indexOf(s) + 0.5) / 4 : s.x) - x) > step * 0.72)); bench = free.map((x, i) => ({ x, id: CROWD[i % CROWD.length], n: i }));
    },
    frame(c, t, dt) {
      since += dt; if (!STILL && since > EVERY + patience) ring((at + 1) % 4); const shake = Math.exp(-since * 1.5), y = small ? 30 : 40 * k;
      // The panelling, the board with its wires.
      const panel = floor - 96 * k; box(c, 0, panel, W, H - panel, '#12382f'); box(c, 0, panel, W, 7 * k, '#2b6153'); c.fillStyle = 'rgba(255,255,255,.04)'; for (let x = 14; x < W; x += 150 * k) c.fillRect(x, panel + 20 * k, 122 * k, 58 * k);
      box(c, 0, y - 22 * k, W, 32 * k, '#8b5a33'); c.fillStyle = 'rgba(255,255,255,.12)'; c.fillRect(0, y - 22 * k, W, 3 * k); c.strokeStyle = 'rgba(217,179,107,.5)'; c.lineWidth = 1.4; for (const d of [-12, -7]) { c.beginPath(); c.moveTo(0, y + d * k); c.lineTo(W, y + d * k); c.stroke(); }
      bells.forEach((b, i) => { const p = (t * 0.21 + hash(i, 4)) % 1, own = p < 0.12 && !STILL ? Math.sin(p * 220) * 0.3 * (1 - p / 0.12) : 0; bell(c, b.x, b.y + 4 * k, 9 * k, own, false); });
      if (!small) spots.forEach((s, i) => { const on = i === at, swing = on ? Math.sin(since * 21) * 0.62 * shake : 0; bell(c, s.x - 22 * k, y + 4 * k, 27 * k, swing, on); if (on && since < 1.5) { c.strokeStyle = '#ffd873'; c.lineCap = 'round'; c.lineWidth = 3 * k; c.globalAlpha = clamp(1 - since / 1.5); for (const d of [-1, 1]) for (const r of [44, 58]) { c.beginPath(); c.arc(s.x, y + 48 * k, (r + since * 10) * k, d > 0 ? -0.5 : Math.PI - 0.5, d > 0 ? 0.5 : Math.PI + 0.5); c.stroke(); } c.globalAlpha = 1; } line(c, [[s.x, y + 74 * k], [s.x, s.top + 4]], on ? '#ffd873' : '#b98d4b', 2); });
      // The bench: some doze, one gets up.
      const seat = floor - 30 * k; bench.forEach((b) => robot(c, b.id, b.x, seat + Math.sin(t * 1.2 + b.n) * 1.5 * k, 74 * k, faces, { rest: 1, lean: 0.1 * Math.sin(b.n * 2.4) }));
      spots.forEach((s, i) => { const x = small ? (W * (i + 0.5)) / 4 : s.x, on = i === at, up = on ? ease(since / 0.35) * (1 - ease((since - EVERY - patience + 0.35) / 0.35)) : 0, hop = on ? Math.abs(Math.sin(clamp(since / 0.55) * Math.PI)) * 34 * k : 0, base = seat - up * 26 * k - hop, w = WAYS[i]; robot(c, w.by, x, base, 84 * k, faces, { rest: 1 - up, lean: on ? 0 : 0.09, arms: up > 0.5 ? [[x - 34 * k, base - 92 * k], [x + 34 * k, base - 92 * k]] : null }); if (up > 0.5) { const made = since > 1.7; piece(c, made ? 6 : 0, x, base - 88 * k, 54 * k, faces, { from: w.from, squash: 1 - Math.sin(clamp((since - 1.55) / 0.3) * Math.PI) * 0.3 }); } });
      box(c, 0, seat - 2 * k, W, 14 * k, '#a06a3c', 0); c.fillStyle = 'rgba(0,0,0,.2)'; c.fillRect(0, seat + 9 * k, W, 3 * k); for (let x = 40 * k; x < W; x += 230 * k) box(c, x, seat + 12 * k, 16 * k, 34 * k, '#7d4f2a'); box(c, 0, floor + 16 * k, W, H - floor, '#0c2a23');
    },
  };
  return run(scene);
}
