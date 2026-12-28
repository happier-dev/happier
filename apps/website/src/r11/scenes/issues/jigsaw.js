// A jigsaw as wide as the screen, and one piece is missing: your pull request. Two of its sides fit, one doesn't, and that side is a check that failed.
// Try it on your own table first, have the edge put right, and only when GitHub says so as well does it go in. The last press is yours.
import { icon, mark as flat } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run, set } from '../scene.js';
import { CHECK, helper } from './parts.js';

const NO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>';
const CMD = ['cmd', '$ act pull_request -W .github/workflows/ci.yml -j test'];
const FAIL = [CMD, ['', '[CI/test] Run Main pnpm test'], ['', 'FAIL src/stripe/confirmIntent.test.ts'], ['bad', 'expected key_7Hq2, received key_9Xa4'], ['bad', '[CI/test] Job failed']];
const PASS = [CMD, ['', '[CI/test] Run Main pnpm test'], ['', 'src/stripe/confirmIntent.test.ts (6 tests)'], ['ok', 'Test Files 14 passed (14)'], ['ok', '[CI/test] Job succeeded']];
const DIFF = [['', 'await stripe.confirm(intent.id, {'], ['bad', '-  idempotencyKey: newKey(),'], ['ok', '+  idempotencyKey: intent.idempotencyKey,'], ['', '});']];
const pane = (title, note, lines, k = '') => `<p>${title}<small>${note}</small></p><pre${k}>${lines.map(([tone, text], i) => `<span${tone ? ` data-tone="${tone}"` : ''} style="--i:${i}">${text}</span>`).join('')}</pre>`;
/** Step by step: what the check says, why Merge waits, the next thing to press, and the line under it all. `stay` is how long it plays by itself. */
const STEPS = {
  blocked: { check: 'failed', why: 'Blocked: 1 required check failed', next: 'Reproduce locally', say: '<b>One side doesn’t fit.</b> A required check failed, so Merge waits.', stay: 2.6, to: 'failed' },
  failed: { check: 'failed', why: 'Blocked: 1 required check failed', next: 'Fix in a session', say: '<b>The same job, on your Machine.</b> It fails here too: local command failed (exit 1).', pane: pane(`${icon('terminal', 15)}Run on build-vps`, 'your current checkout', FAIL), stay: 3.2, to: 'fixed' },
  fixed: { check: 'failed', why: 'Blocked: 1 required check failed', next: 'Run again', say: '<b>An agent got the output</b> and changed one line.', pane: pane(`${flat('claude', 15)}Claude Code`, 'confirmIntent.ts', DIFF), stay: 3, to: 'passed' },
  passed: { check: 'failed', why: 'Blocked: 1 required check failed', next: 'Push the fix', say: '<b>Passed locally.</b> That is a hint, not proof: Merge still waits for GitHub.', pane: pane(`${icon('terminal', 15)}Run on build-vps`, 'your current checkout', PASS), stay: 2.8, to: 'hosted' },
  hosted: { check: 'runs again on GitHub', why: 'Waiting: 1 required check running', next: '', say: '<b>Pushed.</b> GitHub runs the check on the new head.', stay: 1.9, to: 'ready' },
  ready: { check: 'passed on GitHub', why: 'Ready to merge', next: '', say: '<b>Every side fits.</b> The last press is yours.', stay: 3, to: 'merged' },
  merged: { check: 'passed on GitHub', why: 'Merged into main', next: '', say: '<b>Merged.</b> And the picture is whole again.', stay: 3.4, to: 'blocked' },
};
const FITTED = new Set(['fixed', 'passed', 'hosted', 'ready', 'merged']);
const gate = (s) => `<span class="jg__pr">${mark('github')}<b>#2481</b><i>Retry payments on a 409</i></span><span class="jg__why" data-tone="${s === 'ready' || s === 'merged' ? 'ok' : s === 'hosted' ? '' : 'bad'}">${STEPS[s].why}</span>`;

export const html = `<div class="jg" data-step="blocked"><div class="jg__b"><canvas aria-hidden="true"></canvas><div class="jg__o"><p class="jg__s" data-side="t">${CHECK}Approved by Maya</p><p class="jg__s" data-side="l">${CHECK}No conflicts</p><p class="jg__s" data-side="r" data-bad><i>${NO}</i><b>ci / test</b> <span>failed</span></p><i class="jg__a">${helper('claude', { hold: '<path d="M72 84l52-12" stroke="#b9c0ca" stroke-width="9" stroke-linecap="round"/>' })}</i><div class="jg__t"></div></div></div>
  <div class="aui jg__m"><div class="ed-reserve"><div class="jg__g">${gate('blocked')}</div>${reserveHTML(Object.keys(STEPS).map((s) => `<div class="jg__g">${gate(s)}</div>`), 'div')}</div><span class="jg__n"><button type="button" data-next>Reproduce locally</button></span><button type="button" class="jg__go" disabled>Merge</button></div>
  <p class="is-say ed-reserve"><span aria-live="polite">${STEPS.blocked.say}</span>${reserveHTML(Object.values(STEPS).map((s) => s.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.jg'), canvas = el.querySelector('canvas'), over = el.querySelector('.jg__o'), term = el.querySelector('.jg__t'), check = el.querySelector('[data-side="r"]'), info = el.querySelector('.jg__g'), next = el.querySelector('[data-next]'), merge = el.querySelector('.jg__go'), say = el.querySelector('.is-say span');
  let step = 'blocked', since = 0, now = 0, held = false, W = 0, H = 0, cw = 132, ch = 110, cols = 0, rows = 3, x0 = 0, hc = 0, hr = 1, pic = null, board = null, bad = 1, lift = 1, dpr = 1, sparks = 0;
  const go = (s, t = now) => {
    const d = STEPS[s]; step = s; since = t; el.dataset.step = s; info.innerHTML = gate(s); check.toggleAttribute('data-bad', d.check === 'failed'); check.toggleAttribute('data-run', s === 'hosted'); check.firstElementChild.innerHTML = d.check === 'failed' ? NO : s === 'hosted' ? icon('hourglass', 14) : CHECK; set(check.lastElementChild, d.check);
    if (d.pane) term.innerHTML = d.pane; next.hidden = !d.next; if (d.next) set(next, d.next); merge.disabled = s !== 'ready'; set(merge, s === 'merged' ? 'Merged' : 'Merge'); say.innerHTML = d.say; if (s === 'merged') sparks = t;
  };
  /** One side of a piece with its knob. `off` moves the knob to where it doesn't belong. */
  function edge(p, ax, ay, bx, by, dir, off = 0) {
    const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy), k = (ch * 0.96 * dir) / l, P = (a, b) => [ax + dx * a - dy * b * k, ay + dy * a + dx * b * k], s = off * 0.17, g = off * 0.05;
    p.lineTo(...P(0.4 + s, 0)); p.bezierCurveTo(...P(0.45 + s, 0.03), ...P(0.33 + s - g, 0.22 + g), ...P(0.5 + s, 0.23 + g)); p.bezierCurveTo(...P(0.67 + s + g, 0.22 + g), ...P(0.55 + s, 0.03), ...P(0.6 + s, 0)); p.lineTo(bx, by);
  }
  const across = (r, c) => (hash(r * 31 + c, 2) > 0.5 ? 1 : -1), down = (r, c) => (r === hr && c === hc ? -1 : hash(r * 17 + c, 6) > 0.5 ? 1 : -1);
  /** The missing piece, its middle at 0, 0. */
  const piece = (off) => { const p = new Path2D(), a = -cw / 2, b = -ch / 2; p.moveTo(a, b); edge(p, a, b, -a, b, across(hr - 1, hc)); edge(p, -a, b, -a, -b, down(hr, hc), off); edge(p, -a, -b, a, -b, -across(hr, hc)); edge(p, a, -b, a, b, -down(hr, hc - 1)); p.closePath(); return p; };
  function paint(c) {
    const dark = isDark(), C = dark ? ['#4b4a86', '#c9685a', '#e8a35c', '#ffd88a', '#3a3b72', '#2b2f60', '#256f86', '#1b566c'] : ['#7fb6e0', '#f3b58c', '#fbd9a2', '#fff1c4', '#8a86c4', '#5d61a8', '#2f97ab', '#217c92'], g = c.createLinearGradient(0, 0, 0, H * 0.66), sea = H * 0.62, sx = W * 0.5 + cw * 0.3; g.addColorStop(0, C[0]); g.addColorStop(0.62, C[1]); g.addColorStop(1, C[2]); c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.fillStyle = C[3]; c.beginPath(); c.arc(sx, sea - ch * 0.34, ch * 0.72, 0, TAU); c.fill(); for (const [k, y, a, hue] of [[0.0052, 0.5, 0.13, C[4]], [0.0083, 0.57, 0.09, C[5]]]) { c.fillStyle = hue; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W; x += 8) { const far = Math.abs(x - sx) / (W * 0.5); c.lineTo(x, H * (y + 0.16 - far * 0.2) - Math.sin(x * k + 1) * H * a * far - Math.sin(x * k * 2.3) * H * a * 0.4 * far); } c.lineTo(W, H); c.fill(); }
    c.fillStyle = C[6]; c.fillRect(0, sea, W, H - sea); c.fillStyle = C[7]; c.fillRect(0, sea + (H - sea) * 0.55, W, H); c.fillStyle = C[3]; for (let i = 0; i < 26; i++) { const y = sea + 6 + i * ((H - sea) / 26), w = (0.5 + hash(i, 4)) * ch * (0.9 - i * 0.012); c.globalAlpha = 0.62; c.beginPath(); c.roundRect(sx - w / 2 + (hash(i) - 0.5) * 40, y, w, 3, 2); c.fill(); } c.globalAlpha = 1;
    for (const [x, y, s] of [[0.27, 0.8, 1], [0.71, 0.72, 0.62], [0.88, 0.9, 1.15], [0.1, 0.72, 0.5]]) { c.save(); c.translate(W * x, H * y); c.scale(s, s); c.fillStyle = '#fff6e4'; c.beginPath(); c.moveTo(0, -72); c.lineTo(44, -10); c.lineTo(0, -10); c.fill(); c.fillStyle = '#e9684f'; c.beginPath(); c.moveTo(-5, -60); c.lineTo(-5, -10); c.lineTo(-34, -10); c.fill(); c.fillStyle = '#4a2c2a'; c.beginPath(); c.moveTo(-44, -4); c.lineTo(50, -4); c.lineTo(34, 16); c.lineTo(-30, 16); c.fill(); c.restore(); }
  }
  const sheet = (draw) => { const o = document.createElement('canvas'); o.width = W * dpr; o.height = H * dpr; const c = o.getContext('2d'); if (!c) return o; c.scale(dpr, dpr); draw(c); return o; };
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    layout(w, h, phone, ratio) {
      W = w; H = h; dpr = ratio; rows = phone ? 5 : 3; hr = phone ? 3 : 1; ch = h / rows; cw = ch * 1.2; cols = Math.ceil(w / cw / 2) * 2 + 1; hc = (cols - 1) / 2; x0 = w / 2 - (cols * cw) / 2; over.style.top = `${(hr + 0.5) * ch}px`; over.style.setProperty('--w', `${cw}px`); over.style.setProperty('--h', `${ch}px`);
      pic = sheet(paint); board = sheet((c) => {
        c.drawImage(pic, 0, 0, W, H); const p = new Path2D(); for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) { const x = x0 + q * cw, y = r * ch; if (r < rows - 1) { p.moveTo(x, y + ch); edge(p, x, y + ch, x + cw, y + ch, across(r, q)); } p.moveTo(x + cw, y); edge(p, x + cw, y, x + cw, y + ch, down(r, q)); }
        c.strokeStyle = 'rgba(20,16,30,.34)'; c.lineWidth = 2.4; c.stroke(p); c.translate(-1, -1); c.strokeStyle = 'rgba(255,255,255,.3)'; c.lineWidth = 1; c.stroke(p); c.translate(1, 1);
        c.save(); c.translate(W / 2, (hr + 0.5) * ch); const hole = piece(0); c.fillStyle = isDark() ? '#15131c' : '#4a3d3a'; c.fill(hole); c.clip(hole); c.strokeStyle = 'rgba(0,0,0,.5)'; c.lineWidth = 12; c.stroke(hole); c.restore();
      });
    },
    frame(c, t, dt) {
      now = t; const d = STEPS[step], u = STILL ? 1 : t - since; if (!STILL && u > (held ? (step === 'hosted' ? d.stay : 45) : d.stay)) { if (held && step !== 'hosted') held = false; go(d.to, t); }
      bad = STILL ? (FITTED.has(step) ? 0 : 1) : clamp(bad + dt * (step === 'fixed' ? -0.7 : FITTED.has(step) ? -4 : 6)); lift = STILL ? (step === 'merged' ? 0 : 1) : lift + ((step === 'merged' ? 0 : 1) - lift) * (1 - Math.exp(-dt * 9));
      c.drawImage(board, 0, 0, W, H); const cy = (hr + 0.5) * ch, tries = step === 'blocked' && !STILL ? Math.max(0, Math.sin(((u % 1.3) / 0.55) * Math.PI)) * ((u % 1.3) < 0.55 ? 1 : 0) : 0, shake = step === 'blocked' && (u % 1.3) > 0.28 && (u % 1.3) < 0.62 ? Math.sin(u * 60) * 2.5 : 0, rasp = step === 'fixed' && u < 1.6 ? Math.sin(u * 30) * 1.6 : 0;
      const up = lift * (1 - tries * 0.72), y = cy - up * ch * 0.3, p = piece(bad); c.save(); c.translate(W / 2 + shake + rasp, y); c.scale(1 + up * 0.07, 1 + up * 0.07); if (up > 0.02) { c.shadowColor = 'rgba(0,0,0,.55)'; c.shadowBlur = 30 * up * dpr; c.shadowOffsetY = 26 * up * dpr; } c.fillStyle = '#000'; c.fill(p); c.shadowColor = 'transparent'; c.save(); c.clip(p); c.drawImage(pic, -W / 2, -cy, W, H); c.restore();
      c.strokeStyle = `rgba(255,255,255,${0.35 + 0.55 * up})`; c.lineWidth = 1 + up * 1.8; c.stroke(p); if (bad > 0.02) { const e = new Path2D(); e.moveTo(cw / 2, -ch / 2); edge(e, cw / 2, -ch / 2, cw / 2, ch / 2, down(hr, hc), bad); c.strokeStyle = '#ff4b36'; c.globalAlpha = clamp(bad * 2) * (0.75 + 0.25 * Math.sin(t * 7)); c.lineWidth = 5; c.lineCap = 'round'; c.stroke(e); } c.restore();
      if (step === 'merged' && !STILL) { const k = clamp((t - sparks) / 1.1); c.save(); c.globalAlpha = 1 - k; c.strokeStyle = '#fff4c8'; c.lineWidth = 4; c.translate(W / 2, cy); const s = lerp(1, 1.5, ease(k)); c.scale(s, s); c.stroke(piece(0)); c.restore(); }
    },
  };
  next.onclick = () => { held = true; go(STEPS[step].to); scene.redraw(); if (STILL && step === 'hosted') go('ready'); };
  merge.onclick = () => { held = false; go('merged'); scene.redraw(); };
  return run(scene);
}
