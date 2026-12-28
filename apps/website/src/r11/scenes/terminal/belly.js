// A robot with a hatch in its belly, icing buns on a belt that runs from edge to edge. Open the hatch and the terminal it works in is in
// there: the real one, not a copy. When it has a question its lamp turns amber and the belt waits; answer in its own terminal and it goes
// on. Shut the hatch and it doesn't mind.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, bitmap, clamp, ease, run, set } from '../scene.js';
import { box, disc, line } from '../software-factory/parts.js';
import { CURSOR, strip } from './parts.js';

const JOBS = [
  { done: ['<i o>●</i> The icing box is on the order page. Running its tests.', '', '<i o>●</i> <b>Bash</b>(pnpm test cakes)', '  <i d>⎿  14 passed</i>'], cmd: 'pnpm test:e2e --filter cakes', why: 'Run the end-to-end tests' },
  { done: ['<i g>●</i> <b>Bash</b>(pnpm test:e2e --filter cakes)', '  <i d>⎿  6 passed</i>', '', '<i o>●</i> All green. One thing left before the pull request.'], cmd: 'git push -u origin icing', why: 'Push the branch' },
];
const work = (j) => [...j.done, '', '<i o>✻ Icing…</i> <i d>(esc to interrupt)</i>', '', `&gt; ${CURSOR}`].join('\n');
const ask = (j) => `<pre class="tx">${j.done.at(-1).includes('●') ? j.done.at(-1) : j.done[0]}</pre><div class="tx bl__q"><b>Bash command</b><p>${j.cmd}</p><p>${j.why}</p><p>Do you want to proceed?</p>${['Yes', `Yes, and don’t ask again for <b>${j.cmd.split(' ').slice(0, 2).join(' ')}</b>`, 'No, and tell Claude what to do differently'].map((o, i) => `<button type="button" data-a="${i}"${i ? '' : ' data-on'}><i>❯</i> ${i + 1}. ${o}</button>`).join('')}</div>`;
const SAY = { shut: '<b>The hatch is shut.</b> It goes on icing.', work: '<b>This is its own terminal.</b> You see every line it sees.', ask: '<b>The lamp is amber.</b> Claude asks something in its terminal.', yes: '<b>Answered in its terminal.</b> The belt moves again.', no: '<b>It heard you.</b> It leaves that out and goes on.' };
const TABS = [{ name: 'Claude', by: 'claude', dot: 'live' }, { name: 'zsh' }, { name: 'vite', dot: 'live' }];
export const html = `<div class="bl" data-hatch="open"><canvas aria-hidden="true"></canvas><div class="bl__t"><div class="bl__w">${strip(TABS, 0, 'Claude’s terminal · tmux on studio-mac')}<div class="bl__b"><pre class="tx">${work(JOBS[0])}</pre></div></div><div class="bl__h" aria-hidden="true"><i></i></div></div>
  <button type="button" class="tm-go ed-reserve"><span>Shut the hatch</span>${reserveHTML(['Shut the hatch', 'Open the hatch'])}</button><p class="tm-say ed-reserve"><span aria-live="polite">${SAY.work}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bl'), canvas = el.querySelector('canvas'), body = el.querySelector('.bl__b'), go = el.querySelector('.tm-go'), text = el.querySelector('.tm-say > span'), panel = el.querySelector('.bl__t'), dot = el.querySelector('.tw-tab');
  let W, H, k, P, face, belt = 0, state = 'work', since = 0, job = 0, amber = 0, shut = false, wait = 1.5, seen = 0, asked = 0;
  const to = (s) => { state = s; since = 0; dot.dataset.dot = s === 'ask' ? 'asks' : 'live'; text.innerHTML = SAY[shut && s !== 'ask' ? 'shut' : s]; };
  const hatch = (closed) => { shut = closed; el.dataset.hatch = closed ? 'shut' : 'open'; set(go.firstElementChild, closed ? 'Open the hatch' : 'Shut the hatch'); if (state !== 'ask') text.innerHTML = SAY[closed ? 'shut' : 'work']; };
  function question() { body.innerHTML = ask(JOBS[job]); const options = [...body.querySelectorAll('button')]; options.forEach((b, i) => { b.onclick = () => answer(i, true); b.onpointerenter = () => options.forEach((o) => o.toggleAttribute('data-on', o === b)); }); asked = 0; to('ask'); }
  function answer(i, mine) { const said = i === 2; job = (job + 1) % JOBS.length; body.innerHTML = `<pre class="tx">${work(said ? { done: ['<i r>●</i> Okay, not that. What should I do instead?', '', '<i d>&gt; Leave it, and tidy up the styles.</i>'] } : JOBS[job])}</pre>`; wait = mine ? 6 : 4.2; to(said ? 'no' : 'yes'); if (mine) { go.focus({ preventScroll: true }); scene.redraw(); } }
  go.onclick = () => { hatch(!shut); wait = 5; scene.redraw(); };
  const BUNS = ['#f7b7c8', '#fff1dc', '#9fd9c3', '#f4c95c'];
  function bun(c, x, y, iced, n) { const s = 30 * k; box(c, x - s * 1.25, y - 6 * k, s * 2.5, 6 * k, '#fffaf0', 3); c.fillStyle = '#d99550'; c.beginPath(); c.ellipse(x, y - 6 * k, s, s * 0.95, 0, Math.PI, 0); c.fill(); if (iced > 0) { c.save(); c.beginPath(); c.rect(x - s * 1.1, y - 60 * k, s * 2.2 * iced, 60 * k); c.clip(); c.fillStyle = BUNS[n % 4]; c.beginPath(); c.ellipse(x, y - 13 * k, s * 0.9, s * 0.74, 0, Math.PI, 0); for (let q = 0; q < 4; q++) c.arc(x + s * (0.68 - q * 0.45), y - 13 * k, s * 0.22, 0, Math.PI); c.fill(); if (iced === 1) disc(c, x, y - 37 * k, 5.5 * k, '#d9372c'); c.restore(); } }
  const scene = {
    el, canvas, still: 1, threshold: 0.25,
    async layout(w, h, phone, dpr) { W = w; H = h; const a = canvas.getBoundingClientRect(), r = panel.getBoundingClientRect(); P = { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height }; k = phone ? 0.72 : clamp(W / 1700, 0.86, 1); face = await bitmap('claude', 64 * dpr, '#f09a72'); },
    frame(c, t, dt) {
      since += dt; if (!STILL) { if ((state !== 'ask') && since > wait) { if (!shut || seen++ > 0) question(); else { since = 0; } } else if (state === 'ask') { asked += dt; if (shut && asked > 1.6) hatch(false); if (asked > 6.5) answer(0, false); } }
      const busy = state !== 'ask'; if (busy) belt += dt * 92 * k; amber += ((busy ? 0 : 1) - amber) * Math.min(1, dt * 9);
      const mid = P.x + P.w / 2, m = 34 * k, top = P.y - m, deep = P.h + 2 * m, y = H - 74 * k, coat = '#e5794e', bob = busy && !STILL ? Math.sin(t * 6) * 1.6 : 0;
      // Head, lamp and body; the terminal stands in the opening.
      box(c, mid - 150 * k, y - 70 * k, 70 * k, 72 * k, '#2c2f45', 10); box(c, mid + 80 * k, y - 70 * k, 70 * k, 72 * k, '#2c2f45', 10);
      line(c, [[mid, top - 104 * k + bob], [mid, top - 122 * k + bob]], '#2c2f45', 6 * k); const lamp = amber > 0.4 ? '#ffc23d' : '#5fd57f'; if (amber > 0.1) { c.globalAlpha = 0.28 * amber * (0.7 + 0.3 * Math.sin(t * 7)); disc(c, mid, top - 130 * k + bob, 27 * k, '#ffc23d'); c.globalAlpha = 1; } disc(c, mid, top - 130 * k + bob, 12 * k, lamp);
      box(c, mid - 26 * k, top - 28 * k, 52 * k, 40 * k, '#2c2f45', 6); box(c, mid - 89 * k, top - 106 * k + bob, 178 * k, 92 * k, coat, 32 * k); box(c, mid - 72 * k, top - 92 * k + bob, 144 * k, 64 * k, '#1a1c2e', 20 * k); const tilt = amber * 0.14; c.save(); c.translate(mid, top - 60 * k + bob); c.rotate(tilt); c.drawImage(face, -24 * k, -24 * k, 48 * k, 48 * k); c.restore();
      box(c, P.x - m, top, P.w + 2 * m, deep, coat, 44 * k); box(c, P.x - m, top + deep - 40 * k, P.w + 2 * m, 40 * k, 'rgba(120,40,20,.2)', [0, 0, 44 * k, 44 * k]); box(c, P.x - 9, P.y - 9, P.w + 18, P.h + 18, '#9c4527', 18); for (const [sx, sy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) disc(c, P.x - m / 2 - 2 + sx * (P.w + m + 4), P.y - m / 2 - 1 + sy * (P.h + m + 2), 5 * k, '#f7b08f');
      // The belt, its buns, and two arms with icing bags.
      box(c, 0, y, W, 20 * k, '#4a4f6e', 0); box(c, 0, y + 20 * k, W, 30 * k, '#2c2f45'); for (let x = -(belt % (44 * k)); x < W; x += 44 * k) box(c, x, y + 4 * k, 3, 12 * k, 'rgba(255,255,255,.18)', 1); for (let x = (W / 2) % (150 * k); x < W; x += 150 * k) { disc(c, x, y + 35 * k, 10 * k, '#8b90b0'); disc(c, x, y + 35 * k, 4 * k, '#2c2f45'); }
      const gap = 150 * k, hands = [Math.max(46 * k, P.x - m - 96 * k), Math.min(W - 46 * k, P.x + P.w + m + 96 * k)], first = Math.floor(belt / gap); for (let n = -1; n < W / gap + 2; n++) { const x = n * gap + (belt % gap) - 20, id = n - first + 4000; bun(c, x, y, ease(clamp((x - hands[0] + 30 * k) / (60 * k))), id); }
      hands.forEach((hx, i) => { const s = i ? 1 : -1, x0 = i ? P.x + P.w + m - 6 : P.x - m + 6, y0 = top + deep * 0.36, squeeze = busy ? Math.sin(t * 8 + i) * 3 * k : 0, hy = y - (busy ? 88 : 150) * k + squeeze - amber * 40 * k; c.strokeStyle = coat; c.lineCap = 'round'; c.lineWidth = 34 * k; c.beginPath(); c.moveTo(x0, y0); c.quadraticCurveTo(hx + s * 34 * k, y0 - 10 * k, hx, hy); c.stroke(); disc(c, hx, hy, 21 * k, '#2c2f45'); if (busy || amber < 0.6) { c.fillStyle = i ? '#f7f2e8' : '#f7b7c8'; c.beginPath(); c.moveTo(hx - 17 * k, hy + 6 * k); c.lineTo(hx + 17 * k, hy + 6 * k); c.lineTo(hx + 3 * k, hy + 44 * k); c.lineTo(hx - 3 * k, hy + 44 * k); c.fill(); } });
    },
  };
  return run(scene);
}
