// The windows of a train, from one edge of the screen to the other, and a diff on the table in front of you. Tap a line, leave a note, send
// them all to the agent. In the tunnel it gets dark, and your draft stays where it is.
import { STILL, TAU, clamp, ease, hash, isDark, run, set } from '../scene.js';

/** The change: line number, sign, code, the note you would leave, and the line after the agent has read it. */
const LINES = [
  [41, ' ', 'export async function retry(event) {', 'Say in one line what this does.', '/** One event, one charge. */'],
  [42, '-', '  await charge(event.data);', 'Good that this is gone.', '  await charge(event.data);'],
  [42, '+', '  const first = await claim(event.id);', 'Can two workers claim it at once?', '  const first = await lock(event.id);'],
  [43, '+', '  if (!first) return;', 'Log it before you leave.', '  if (!first) return log.skip(event);'],
  [44, '+', '  await charge(event.data, event.id);', 'Add a test for two events at once.', '  await charge(event.data, event.id);'],
  [45, '+', '  await sleep(5000);', 'Give this number a name.', '  await sleep(RETRY_DELAY);'],
];
const AUTO = [[5, 2.4], [3, 4.6]], SEND = 11, FIXED = 1.8, OVER = 9, TUNNEL = [6, 10], ROUND = 20;
const noun = (n) => (n === 1 ? '1 note' : `${n} notes`), esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const START = 'Tap a line to leave a note.';

export const html = `<div class="tn"><canvas class="tn__c" aria-hidden="true"></canvas>
  <div class="tn__d card"><p class="tn__h"><b>retryWorker.ts</b><span><i>+4</i> <i>−1</i></span></p><div class="tn__l" role="group" aria-label="The change, line by line. Press a line to leave a note.">${LINES.map(([n, sign, code]) => `<button type="button" aria-pressed="false" data-sign="${sign}"><i>${n}</i><i>${sign === ' ' ? '' : sign === '-' ? '−' : '+'}</i><code>${esc(code)}</code></button>`).join('')}</div>
    <div class="tn__f"><p aria-live="polite"><small>Your notes</small><span>${START}</span></p><button type="button" class="go" disabled>Send to Claude</button></div></div>
  <p class="tn__s" data-s="on"><i></i><span>08:12 to Rye, a seat by the window</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.tn'), lines = [...el.querySelectorAll('.tn__l button')], codes = lines.map((b) => b.querySelector('code')), foot = el.querySelector('.tn__f span'), small = el.querySelector('.tn__f small'), send = el.querySelector('.go'), sign = el.querySelector('.tn__s');
  let W = 0, H = 0, panes = [], notes = [], sent = 0, mine = false, began = 0, now = 0, wood = [];
  const paint = () => {
    const done = sent && now > sent + FIXED;
    lines.forEach((b, i) => { b.toggleAttribute('data-noted', notes.includes(i)); b.setAttribute('aria-pressed', String(notes.includes(i))); b.toggleAttribute('data-fixed', !!done && notes.includes(i)); set(codes[i], LINES[i][done && notes.includes(i) ? 4 : 2]); });
    const last = notes.at(-1); set(small, sent ? 'Claude Code' : notes.length ? `Your note on line ${LINES[last][0]}` : 'Your notes'); set(foot, sent ? (done ? `Read ${noun(notes.length)}. The tests pass.` : `Reading ${noun(notes.length)}…`) : notes.length ? LINES[last][3] : START);
    set(send, sent ? (done ? 'Start again' : 'Reading…') : notes.length ? `Send ${noun(notes.length)}` : 'Send to Claude'); send.disabled = !notes.length || (sent && !done);
  };
  const clear = () => { notes = []; sent = 0; began = now; paint(); };
  lines.forEach((b, i) => { b.onclick = () => { if (sent) { clear(); mine = true; } mine = true; notes = notes.includes(i) ? notes.filter((x) => x !== i) : [...notes, i]; paint(); }; });
  send.onclick = () => { mine = true; if (sent) { clear(); return; } sent = STILL ? now - 9 : now; paint(); };

  /** A line of hills: the same place always looks the same. */
  const ridge = (x, k, seed) => Math.sin(x * k + seed) * 0.5 + Math.sin(x * k * 2.3 + seed * 3) * 0.28 + Math.sin(x * k * 5.1 + seed * 7) * 0.12;
  const hills = (c, off, base, high, k, seed, fill) => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 14; x += 14) c.lineTo(x, base - high * (0.5 + ridge(x + off, k, seed))); c.lineTo(W + 14, H); c.fill(); };
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.1, still: 6,
    layout(w, h, phone) { W = w; H = h; const pw = phone ? w * 0.86 : Math.min(500, w * 0.3), gap = phone ? 14 : 26, n = Math.ceil(w / 2 / (pw + gap)) + 1; panes = []; for (let i = -n; i <= n; i++) panes.push([w / 2 - pw / 2 + i * (pw + gap), pw]); wood = Array.from({ length: 40 }, (_, i) => [hash(i, 1), 11 + hash(i, 2) * 15, hash(i, 3)]); },
    frame(c, t, dt) {
      now = t;
      if (!STILL && !mine) { const s = t - began; for (const [i, at] of AUTO) if (s > at && s < SEND && !notes.includes(i)) { notes.push(i); paint(); } if (s > SEND && !sent) { sent = t; paint(); } if (sent && t > sent + OVER) clear(); }
      if (sent && now > sent + FIXED && send.disabled) paint();
      const dark = isDark(), r = t % ROUND, tunnel = STILL ? 0 : clamp((r - TUNNEL[0]) / 0.5) * clamp((TUNNEL[1] - r) / 0.5), P = dark ? ['#1d2547', '#8a5a6c', '#e8a06a', '#33365c', '#2a3050', '#22304a', '#1a2a33', '#ffd9a0', '#141f27', '#8c6a34'] : ['#a9d3ee', '#d9e9ee', '#fdeccb', '#9fb9cf', '#8fb39a', '#6f9f6d', '#4c7f55', '#fff6d8', '#3a5c44', '#e3bb5a'];
      c.save(); c.beginPath(); for (const [x, w] of panes) c.roundRect(x, 4, w, H - 24, 34); c.clip();
      const sky = c.createLinearGradient(0, 0, 0, H * 0.72); sky.addColorStop(0, P[0]); sky.addColorStop(0.7, P[1]); sky.addColorStop(1, P[2]); c.fillStyle = sky; c.fillRect(0, 0, W, H);
      c.fillStyle = P[7]; c.beginPath(); c.arc(W * 0.8 - t * 0.6, H * 0.34, 26, 0, TAU); c.fill();
      hills(c, t * 5, H * 0.6, H * 0.24, 0.0031, 1.7, P[3]); hills(c, t * 20, H * 0.68, H * 0.17, 0.0046, 4.1, P[4]); hills(c, t * 58, H * 0.76, H * 0.1, 0.0052, 2.3, P[5]);
      // A village on the near hill, and trees in front of it.
      const base = (x, off) => H * 0.76 - H * 0.1 * (0.5 + ridge(x + off, 0.0052, 2.3)), off = t * 58;
      for (let i = Math.floor(off / 330) - 1; i * 330 - off < W + 40; i++) { if (hash(i, 5) < 0.4) continue; for (let k = 0; k < 3; k++) { const x = i * 330 - off + k * 27, y = base(x + 9, off) + 5, h = 13 + hash(i, k) * 9; c.fillStyle = dark ? '#121a26' : '#f3e4cc'; c.fillRect(x, y - h, 20, h + 6); c.fillStyle = dark ? '#0c121b' : '#b5573a'; c.beginPath(); c.moveTo(x - 3, y - h); c.lineTo(x + 10, y - h - 9); c.lineTo(x + 23, y - h); c.fill(); c.fillStyle = dark ? '#ffcf83' : '#7b98a8'; c.fillRect(x + 6, y - h + 5, 4, 5); } }
      c.fillStyle = P[9]; c.fillRect(0, H * 0.79, W, H); c.fillStyle = P[6];
      for (const [k, size, tone] of wood) { const lap = W + 300, x = ((k * lap - t * 150 * (0.92 + tone * 0.16)) % lap + lap) % lap - 150, y = H * 0.8 + tone * 14; c.beginPath(); c.ellipse(x, y - size * 1.05, size * 0.72, size, 0, 0, TAU); c.fill(); c.fillRect(x - 1.4, y - size * 0.4, 2.8, size * 0.7); }
      // The field and the wires close by.
      c.strokeStyle = dark ? 'rgba(255,220,150,.16)' : 'rgba(120,84,20,.26)'; c.lineWidth = 2; c.beginPath(); for (let i = 0, step = 46; i * step < W + 80; i++) { const x = i * step - ((t * 420) % step); c.moveTo(x, H * 0.84); c.lineTo(x - 26, H); } c.stroke();
      c.strokeStyle = P[8]; c.lineWidth = 1.4; const span = 620, from = -((t * 640) % span); for (let k = 0; k < 2; k++) { c.beginPath(); for (let x = from - span; x < W + span; x += span) { c.moveTo(x, 44 + k * 16); c.quadraticCurveTo(x + span / 2, 78 + k * 16, x + span, 44 + k * 16); } c.stroke(); }
      c.fillStyle = P[8]; for (let x = from - span; x < W + span; x += span) c.fillRect(x - 4, 20, 8, H);
      if (tunnel) { c.fillStyle = `rgba(8,8,11,${(tunnel * 0.97).toFixed(3)})`; c.fillRect(0, 0, W, H); for (let i = 0; i < W / 420 + 2; i++) { const x = i * 420 - ((t * 1500) % 420), g = c.createLinearGradient(x, 0, x + 190, 0); g.addColorStop(0, `rgba(255,214,150,${(tunnel * 0.75).toFixed(3)})`); g.addColorStop(1, 'rgba(255,214,150,0)'); c.fillStyle = g; c.fillRect(x, H * 0.24, 190, 5); } }
      c.restore();
      const s = tunnel > 0.5 ? 'off' : 'on'; sign.dataset.s = s; set(sign.lastElementChild, s === 'on' ? '08:12 to Rye, a seat by the window' : notes.length && !sent ? `In the tunnel. ${notes.length === 1 ? 'Your note is' : 'Your notes are'} still here` : 'In the tunnel');
    },
  };
  run(scene); paint();
}
