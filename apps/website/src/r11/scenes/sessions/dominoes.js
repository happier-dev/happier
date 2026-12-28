// One sentence from you tips the first domino and everything after it falls in order. One row is a workflow the agent drafts for this job:
// it splits where two work at once. The other is one script that calls seventeen tools. At the end a bell rings: one clean answer.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, bitmap, clamp, ease, isDark, press, run, set } from '../scene.js';

/** Seventeen places in a row. `rows` says who stands at a place, back row first; `wide` is one domino across both rows. */
const wide = (id, n) => Array.from({ length: n }, () => ({ wide: true, rows: [id] })), pair = (a, b, n) => Array.from({ length: n }, () => ({ rows: [a, b] })), one = (id, n) => Array.from({ length: n }, () => ({ rows: [id] }));
const JOBS = [
  { name: 'A workflow for one job', ask: 'Fix the flaky checkout test. Have Codex and Antigravity review it before you finish.', says: 'Fixed. Both reviewers agree, and the test stays green.', wait: 'The agent drafts the stages. You approve the start.',
    line: [...one('claude', 3), ...wide('claude', 1), ...pair('claude', 'claude', 5), ...pair('codex', 'antigravity', 4), ...wide('claude', 1), ...one('claude', 3)],
    parts: [[0, 3, 'Research', 'Claude Code'], [4, 8, 'Implement', '2 lanes in parallel'], [9, 12, 'Review', 'Codex + Antigravity'], [13, 16, 'Verify', 'Claude Code']] },
  { name: 'One script, 17 calls', ask: 'Which open PRs touch the recent errors, and how many machines can take a repro?', says: 'Two open PRs touch the recent errors: #482 and #491. 3 machines can take a repro.', wait: '17 calls, and only one of them needs your approval.', stop: 16,
    line: [...one('sentry', 1), ...one('github', 15), ...one('happier', 1)],
    parts: [[0, 0, 'Sentry', 'sentry.search_issues'], [1, 1, 'GitHub', 'github.list_pull_requests'], [5, 13, '14 calls: 212 errors × 14 PRs', 'github.get_pull_request_files'], [16, 16, 'Happier', 'happier.machines.list']] },
];
const N = 17, INK = { claude: '#b4512a', codex: '#151515', antigravity: '#2f5bd8', sentry: '#5b3f86', github: '#151515' };
const part = ([, , title, text]) => `<p><b>${title}</b><span>${text.includes('.') ? `<code>${text}</code>` : text}</span></p>`, SAYS = JOBS.flatMap((j) => [j.wait, j.says]);

export const html = `<div class="dm"><div class="dm__v"><canvas aria-hidden="true"></canvas><p class="dm__y"><span class="ed-reserve"><span>${JOBS[0].ask}</span>${reserveHTML(JOBS.map((j) => j.ask))}</span></p>${JOBS.map((j, i) => `<div class="dm__l" data-j="${i}"${i ? ' data-away' : ''}>${j.parts.map(part).join('')}</div>`).join('')}</div>
  <p class="dm__a ed-reserve" aria-live="polite"><span>${JOBS[0].says}</span>${reserveHTML(SAYS)}</p>
  <div class="dm__s"><div role="group" aria-label="The bigger job">${JOBS.map((j, i) => `<button type="button" aria-pressed="${!i}">${j.name}</button>`).join('')}</div><button type="button" class="go">Start again</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.dm'), canvas = el.querySelector('canvas'), you = el.querySelector('.dm__y'), ask = you.querySelector('span > span'), says = el.querySelector('.dm__a > span'), labels = [...el.querySelectorAll('.dm__l')], keys = [...el.querySelectorAll('.dm__s [role=group] button')], go = el.querySelector('.go');
  let W, H, s, h, w, D, base, x0, cam = 0, small, job = 0, state = 'wait', since = 0, held = false, now = 0, rung = -9, art = new Map(), row = [];
  /** Every domino: how far it leans, how fast it goes, and whether something has tipped it. */
  const stand = () => { row = JOBS[job].line.map(() => ({ a: 0, v: 0, on: false })); };
  const enter = (name) => { state = name; since = now; };
  const label = () => { set(go, state === 'wait' ? 'Start' : state === 'stop' ? 'Allow once' : state === 'done' ? 'Start again' : 'Running'); go.disabled = ['fall', 'fall2', 'up'].includes(state); set(says, state === 'done' ? JOBS[job].says : state === 'stop' ? 'happier.machines.list asks first. The rest waits.' : JOBS[job].wait); };
  const pick = (i) => { job = i; press(keys, i); set(ask, JOBS[i].ask); labels.forEach((l, k) => l.toggleAttribute('data-away', k !== i)); stand(); enter('wait'); rung = -9; cam = 0; label(); place(); };
  const tip = (i, v) => { if (row[i] && !row[i].on) Object.assign(row[i], { on: true, v }); };
  const X = (i) => x0 + i * s;
  function place() {
    if (!W) return; labels[job].querySelectorAll('p').forEach((p, k) => { const [from, to] = JOBS[job].parts[k], script = job === 1; p.style.left = `${X((from + to) / 2) + w / 2 - cam}px`; p.dataset.side = script && !small && k < 2 ? (k ? 'r' : 'l') : ''; });
    you.style.transform = `translate(${(-cam).toFixed(1)}px, 0)`;
  }
  /** One slab, leaning by `a` round its right foot. Depth goes up and to the left, so its broad side is the one you see. */
  function slab(c, x, z, deep, a, id) {
    const co = Math.cos(a), si = Math.sin(a), at = (u, v, q) => [x + w - cam + (u - w) * co + v * si - (z + q) * 0.5, base - ((w - u) * si + v * co) - (z + q) * 0.42];
    const quad = (fill, ...p) => { c.fillStyle = fill; c.beginPath(); p.forEach(([px, py], i) => (i ? c.lineTo(px, py) : c.moveTo(px, py))); c.closePath(); c.fill(); };
    const f = ['#f6ead3', '#cdb891', '#fff8ea'];
    quad(f[2], at(0, h, 0), at(w, h, 0), at(w, h, deep), at(0, h, deep)); quad(f[1], at(0, 0, 0), at(w, 0, 0), at(w, h, 0), at(0, h, 0)); quad(f[0], at(0, 0, 0), at(0, h, 0), at(0, h, deep), at(0, 0, deep));
    const m = Math.min(26, h * 0.34), q0 = deep / 2 + m * 0.62, v0 = h * 0.7, o = at(0, v0, q0), r = at(0, v0, q0 - m * 1.24), d = at(0, v0 - m, q0); // the logo lies on the broad side
    c.save(); c.transform((r[0] - o[0]) / m, (r[1] - o[1]) / m, (d[0] - o[0]) / m, (d[1] - o[1]) / m, o[0], o[1]);
    if (id === 'happier') { c.scale(m / 24, m / 24); c.fillStyle = '#151515'; c.beginPath(); c.roundRect(2, 2, 20, 20, 5); c.fill(); c.fillStyle = c.strokeStyle = '#f6ead3'; c.fillRect(9, 1, 6, 8); c.lineWidth = 2; c.beginPath(); c.arc(12, 12.4, 5, 0.4, Math.PI - 0.4); c.stroke(); } else c.drawImage(art.get(id), 0, 0, m, m); c.restore();
  }
  function bell(c, x, y, k) {
    const shake = k < 1.2 ? Math.sin(k * 46) * 3 * (1 - k / 1.2) : 0, r = clamp(s * 0.42, 17, 34); c.save(); c.translate(x - cam, y); c.rotate(shake * 0.02);
    if (k < 1.1) { c.strokeStyle = '#f4c534'; c.lineWidth = 2.5; c.globalAlpha = 1 - k / 1.1; for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(0, -r * 0.7, r * (1.3 + i * 0.42 + k * 1.1), -2.5, -0.64); c.stroke(); } c.globalAlpha = 1; }
    c.fillStyle = '#f4c534'; c.beginPath(); c.arc(0, -r * 0.34, r, Math.PI, 0); c.fill(); c.fillStyle = '#fff3c0'; c.beginPath(); c.arc(-r * 0.36, -r * 0.8, r * 0.14, 0, 7); c.fill(); c.fillStyle = '#a57a18'; c.fillRect(-3, -r * 1.34 - 5, 6, 7); c.beginPath(); c.arc(0, -r * 1.34 - 7, 5, 0, 7); c.fill();
    c.fillStyle = isDark() ? '#6b6257' : '#4a3d2b'; c.beginPath(); c.roundRect(-r * 1.2, -r * 0.36, r * 2.4, r * 0.36, 4); c.fill(); c.restore();
  }
  function fall(dt) {
    const touch = Math.asin(Math.min(0.96, (s - w) / h)), flat = Math.acos(w / s) - 0.02, stop = JOBS[job].stop;
    for (let i = N - 1; i >= 0; i--) { const d = row[i]; if (!d.on) continue; const next = row[i + 1], most = next ? (next.on ? touch + (flat - touch) * clamp(next.a / flat) : touch) : flat; d.v += (1.5 + 9 * Math.sin(d.a)) * dt; d.a += d.v * dt; if (d.a >= most) { d.a = most; if (next && !next.on) { if (i + 1 === stop && state === 'fall') { d.v = 0; enter('stop'); label(); continue; } tip(i + 1, 0.9); } d.v = Math.min(d.v, 2.2); } }
    if (row[N - 1].a >= flat * 0.98 && state === 'fall2') { rung = now; enter('done'); label(); }
  }
  const scene = {
    el, canvas, still: 9, threshold: 0.35,
    async layout(cw, ch, phone) {
      W = cw; H = ch; small = phone; const left = small ? 34 : clamp(W * 0.17, 284, 340), right = small ? 60 : clamp(W * 0.09, 100, 190); s = small ? 56 : clamp((W - left - right) / N, 42, 84); h = s * 1.36; w = Math.max(8, s * 0.17); D = s * 0.78; base = H - (small ? 96 : 104); x0 = small ? 40 : (W - (left + s * N + right)) / 2 + left;
      you.style.left = `${small ? 20 : x0 - 16 - you.offsetWidth - D * 0.6}px`; you.style.top = `${small ? 8 : base - h * 0.5 - you.offsetHeight / 2 - D * 0.2}px`;
      art = new Map(await Promise.all(Object.entries(INK).map(async ([id, ink]) => [id, await bitmap(id, 60, ink)]))); if (!row.length) stand(); if (STILL && state === 'wait') { row.forEach((d) => { d.a = Math.acos(w / s) - 0.02; d.on = true; }); state = 'done'; } label(); place();
    },
    frame(c, t, dt) {
      now = t; const k = t - since;
      if (state === 'wait' && !held && k > 3.4) start(); else if (state === 'stop' && !held && k > 2.6) start(); else if (state === 'done' && !held && k > 7) enter('up'); else if (held && state === 'done' && k > 25) held = false;
      if (['fall', 'fall2', 'stop'].includes(state)) fall(dt);
      if (state === 'up') { row.forEach((d, i) => { d.a *= 1 - clamp(dt * 9 * clamp(k * 3 - (N - i) * 0.06)); }); if (k > 1.6) { if (held) { stand(); enter('wait'); start(); } else pick(1 - job); } }
      const push = state === 'wait' ? 0 : state === 'up' ? 0 : ease(Math.min(1, state === 'fall' ? k / 0.16 : 1)); if (small) { const front = row.findLastIndex((d) => d.on), want = ['wait', 'up'].includes(state) ? 0 : clamp(X(front) - W * 0.5, 0, X(N) + 70 - W); cam += (want - cam) * clamp(dt * 5); if (STILL) cam = clamp(X(N) + 70 - W, 0, 1e4); }
      place(); if (!small) you.style.transform = `translate(${(push * s * 0.42 - (state === 'wait' ? Math.max(0, Math.sin(t * 2.4)) * 5 : 0)).toFixed(1)}px, 0)`;
      const line = JOBS[job].line, gap = D * 1.34; c.fillStyle = isDark() ? 'rgba(255,255,255,.045)' : 'rgba(60,40,10,.06)'; c.beginPath(); const y0 = base + 20, y1 = base - gap * 0.42 - D * 0.42 - 26; c.moveTo(0, y0); c.lineTo(W, y0); c.lineTo(W, y1); c.lineTo(0, y1); c.fill();
      // The bell stands behind the last one's fall; everything else from right to left, because the left is nearer.
      bell(c, X(N) + h * 0.62 + w, base - D * 0.2, now - rung);
      for (const back of [1, 0]) for (let i = N - 1; i >= 0; i--) { const p = line[i], two = p.rows.length > 1, z = p.wide ? -gap / 2 : two ? (back ? gap / 2 : -gap / 2) : 0; if (!two && back) continue; if (X(i) - cam > W + 80 || X(i) - cam < -160) continue; slab(c, X(i), z, p.wide ? D + gap : D, row[i].a, two ? p.rows[back ? 0 : 1] : p.rows[0]); }
      labels[job].querySelectorAll('p').forEach((p, n) => { p.toggleAttribute('data-on', row[JOBS[job].parts[n][0]].on); });
    },
  };
  function start() { if (state === 'done') { enter('up'); return label(); } if (state === 'stop') { enter('fall2'); tip(N - 1, 0.9); row[N - 2].v = 0.6; } else if (state === 'wait') { enter(JOBS[job].stop ? 'fall' : 'fall2'); tip(0, 1.4); } label(); }
  keys.forEach((key, i) => { key.onclick = () => { held = true; if (STILL) { job = i; press(keys, i); set(ask, JOBS[i].ask); set(says, JOBS[i].says); labels.forEach((l, n) => l.toggleAttribute('data-away', n !== i)); place(); return scene.redraw(); } pick(i); start(); }; });
  go.hidden = STILL; go.onclick = () => { held = true; start(); };
  return run(scene);
}
