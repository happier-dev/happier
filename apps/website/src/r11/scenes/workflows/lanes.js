// Five agents, five lanes from edge to edge, each filling with the code its agent writes. Each arrives at the check in its own time; the
// check reads it from end to end, and sends back what isn't right. You can send one back too.
import { mark } from '../markup.js';
import { STILL, TAU, bitmap, clamp, ease, hash, ink, run, set } from '../scene.js';
import { tone } from './tone.js';

/** What a lane does, who runs it and where, how many seconds it takes to the check, and what the check finds the first time. */
const LANES = [
  ['The cart page', 'claude', 'Claude on your laptop', 5.4], ['Payments', 'codex', 'Codex on build-1', 7.6, 'A refund isn’t covered'], ['Order emails', 'claude', 'Claude on build-2', 3.9],
  ['The phone view', 'opencode', 'OpenCode in a cloud sandbox', 9], ['Links to old orders', 'codex', 'Codex on build-1', 6.3]];
const READ = 1.1, BACK = 0.55, REST = 6; // seconds a check takes, where a lane starts again, seconds until the whole job starts over
const SAYS = { work: 'Working', wait: 'At the check', read: 'Being checked', back: 'Sent back', pass: 'Passed' };

export const html = `<div class="ln"><canvas class="ln__c" aria-hidden="true"></canvas><ol>${LANES.map(([job, id, name]) => `<li data-s="pass"><p>${mark(id)}<b>${job}</b><span>${name}</span></p><div><em>Passed</em><button type="button" aria-label="Send back: ${job}">Send it back</button></div></li>`).join('')}</ol>
  <p class="ln__r" aria-live="polite">All five passed. One pull request to read.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ln'), rows = [...el.querySelectorAll('li')], result = el.querySelector('.ln__r'), canvas = el.querySelector('canvas');
  let W, wall, ys, half, code, images = {}, lanes, check, rest;
  const start = () => { lanes = LANES.map(([, id, , takes, finds]) => ({ id, finds, takes, x: 0, s: 'work', from: 0, note: '', tries: 0 })); check = { y: null, lane: -1, k: 0 }; rest = 0; };
  const sendBack = (lane, note) => { Object.assign(lane, { s: 'back', note, tries: lane.tries + 1 }); rest = 0; };

  function step(dt) {
    lanes.forEach((lane, i) => {
      if (lane.s === 'work') { lane.x += (dt / lane.takes) * (0.55 + 0.9 * hash(Math.floor(lane.x * 14), i)) * (lane.tries ? 1.1 : 1); if (lane.x >= 1) { lane.x = 1; lane.s = 'wait'; } }
      if (lane.s === 'back') { lane.x -= dt * 0.62; if (lane.x <= BACK) { lane.x = BACK; lane.from = BACK; lane.s = 'work'; } }
    });
    if (check.lane < 0) { check.lane = lanes.findIndex((l) => l.s === 'wait'); check.k = 0; if (check.lane >= 0) lanes[check.lane].s = 'read'; }
    if (check.lane >= 0) {
      const lane = lanes[check.lane], y = ys[check.lane]; check.y ??= y; check.y += (y - check.y) * clamp(dt * 9);
      if (Math.abs(y - check.y) < 3) check.k += dt / READ;
      if (check.k >= 1) { if (lane.finds && !lane.tries) sendBack(lane, lane.finds); else { lane.s = 'pass'; lane.note = ''; } check.lane = -1; }
    }
    if (lanes.every((l) => l.s === 'pass')) { rest += dt; if (rest > REST && !STILL) start(); }
  }
  const skip = (seconds) => { for (let i = 0; i < seconds * 20; i++) step(0.05); };

  const scene = {
    el, canvas, threshold: 0.2,
    async layout(w, h, phone) {
      const top = canvas.getBoundingClientRect().y; W = w; wall = phone ? w - 34 : rows[0].lastElementChild.offsetLeft - 52; // the check stands just before each lane's answer (workflows.css .ln)
      half = phone ? 17 : 25;
      ys = rows.map((row) => { const r = row.getBoundingClientRect(); return r.bottom - top - half - 9; });
      // Lines of code, four deep: where each piece starts, how long it is, and whether it is a word that stands out.
      const size = phone ? 0.62 : 1; code = LANES.map((_, i) => [0, 1, 2, 3].map((row) => { const pieces = []; for (let x = -hash(row, i) * 40, n = 0; x < wall; n++) { const long = (9 + hash(n, i * 9 + row) ** 2 * 62) * size; if (hash(n, i * 5 + row + 3) > 0.2) pieces.push([x, long, hash(n, row + i) > 0.7]); x += long + (hash(n, row + 7) > 0.86 ? 34 : 7) * size; } return pieces; }));
      await Promise.all(['claude', 'codex', 'opencode', 'antigravity'].map(async (id) => { images[id] = await bitmap(id, 60, tone(id)); }));
      if (!lanes) { start(); skip(STILL ? 8.6 : 0.6); } check.y = check.lane >= 0 ? ys[check.lane] : ys[2];
    },
    frame(c, t, dt) {
      if (dt) step(dt); const passed = lanes.filter((l) => l.s === 'pass').length, over = passed === lanes.length;
      lanes.forEach((lane, i) => {
        const y = ys[i], head = lane.x * wall, read = check.lane === i && lane.s === 'read' ? check.k : 0;
        const tall = half * 0.24, back = wall * BACK, own = lane.s === 'back' ? tone('attention') : tone(lane.id), green = tone('live');
        code[i].forEach((pieces, row) => { const top = y - half + row * half * 0.58; for (const [x, long, loud] of pieces) {
          const to = Math.min(x + long, wall - 8), end = Math.min(to, head); if (to <= x) break;
          // What the check refused stays in sight until it is written again.
          if (end < to) { const from = Math.max(x, head), refused = lane.from && lane.s !== 'pass' && to > back; c.globalAlpha = refused ? 0.5 : 0.09; c.fillStyle = refused ? tone('attention') : tone('fg'); c.beginPath(); c.roundRect(from, top, to - from, tall, tall / 2); c.fill(); }
          if (end > x) { const ok = lane.s === 'pass' || (read && x > wall * (1 - read)), near = clamp(1 - (head - x) / 260), scan = read && Math.abs(x - wall * (1 - read)) < 60; c.fillStyle = ok ? green : own; c.globalAlpha = scan ? 1 : ok ? (loud ? 0.8 : 0.42) : (loud ? 0.62 : 0.3) + near * 0.38; c.beginPath(); c.roundRect(x, top, end - x, tall, tall / 2); c.fill(); }
        } });
        if (lane.s === 'pass') { c.globalAlpha = 1; c.fillStyle = tone('live'); c.fillRect(wall, y - 1, W - wall, 2); }
        else if (lane.s !== 'read' && lane.s !== 'wait') { c.globalAlpha = 1; c.fillStyle = tone('bg'); c.beginPath(); c.arc(head, y, half * 0.98, 0, TAU); c.fill(); const s = half * 1.12, bob = STILL ? 0 : Math.sin(t * 9 + i * 2) * 1.2; c.drawImage(images[lane.id], head - s / 2, y - s / 2 + bob, s, s); }
      });
      // The check: one line from top to bottom, and the agent on it that reads whatever has arrived.
      c.globalAlpha = 1; c.fillStyle = over ? tone('live') : ink(0.42); c.fillRect(wall - 1, 0, 2, ys.at(-1) + half + 9);
      c.fillStyle = tone('bg'); c.beginPath(); c.arc(wall, check.y, half + 7, 0, TAU); c.fill(); c.lineWidth = 2; c.strokeStyle = check.lane >= 0 ? tone('antigravity') : over ? tone('live') : ink(0.42); c.stroke();
      const s = half * 1.35; c.drawImage(images.antigravity, wall - s / 2, check.y - s / 2, s, s);
      rows.forEach((row, i) => { const lane = lanes[i], says = lane.note && lane.s !== 'pass' ? (lane.s === 'work' ? `Again: ${lane.note[0].toLowerCase()}${lane.note.slice(1)}` : lane.note) : SAYS[lane.s]; if (row.dataset.s !== lane.s) row.dataset.s = lane.s; row.toggleAttribute('data-again', !!lane.note); set(row.querySelector('em'), says); row.querySelector('button').inert = lane.s !== 'pass'; });
      set(result, over ? 'All five passed. One pull request to read.' : `${passed} of 5 passed`); el.toggleAttribute('data-over', over);
    },
  };
  rows.forEach((row, i) => { row.querySelector('button').onclick = () => { sendBack(lanes[i], 'You asked for another look'); if (STILL) skip(1.5); scene.redraw(); }; });
  return run(scene);
}
