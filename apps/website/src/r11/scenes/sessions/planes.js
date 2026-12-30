// One message, folded into six paper planes. Four find their session: two land, one circles because it needs your yes, one lands after a
// restart. Two never arrive and lie on the ground with the reason beside them. Retry sends those two again, and only those.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, run, set } from '../scene.js';

const MESSAGE = 'Rebase and rerun the failing tests. If anything still fails, tell me which test and why.';
/** Where each session is (hundredths; the second pair for a phone), how its plane ends, and what it says before and after that. */
const TO = [
  { agent: 'claude', name: 'Bundle size audit', at: [36, 25], m: [27, 40], how: 'lands', says: 'Sent' },
  { agent: 'opencode', name: 'Badge alignment', at: [48, 54], m: [73, 43], how: 'falls', says: 'Not sent. mac-studio stopped answering' },
  { agent: 'codex', name: 'Load test checkout', at: [59, 20], m: [27, 60], how: 'circles', says: 'Waits for you to wake ci-runner' },
  { agent: 'antigravity', name: 'Flaky scroll test', at: [71, 47], m: [73, 63], how: 'falls', says: 'Not sent. It didn’t finish starting' },
  { agent: 'claude', name: 'Modal remount', at: [82, 21], m: [27, 80], how: 'late', says: 'Sent after its restart', first: 'Restarting first' },
  { agent: 'codex', name: 'Settings sweep', at: [90, 55], m: [73, 83], how: 'lands', says: 'Sent' },
];
const LINES = ['Six sessions get it. Docs search is skipped: build-01 is offline.', 'Two didn’t arrive. The others did, or say why they wait.', 'Only those two get it again.', 'Everybody has it but one, and that one waits for your yes.'];
const GO = ['Send to 6 sessions', 'Retry failed', 'Retry failed', 'Send again'], FLY = 2.4, DROP = 0.68, APART = 0.34, AGAIN = 1.9;

export const html = `<div class="zp"><div class="zp__v"><canvas aria-hidden="true"></canvas><p class="zp__y">${MESSAGE}</p><ul>${TO.map((p) => `<li data-s="${p.how === 'falls' ? 'bad' : p.how === 'circles' ? 'ask' : 'ok'}" style="--x:${p.at[0]}%;--y:${p.at[1]}%;--mx:${p.m[0]}%;--my:${p.m[1]}%"><p>${mark(p.agent)}<b>${p.name}</b></p><span>${p.says}</span></li>`).join('')}</ul></div>
  <p class="zp__a ed-reserve" aria-live="polite"><span>${LINES[1]}</span>${reserveHTML(LINES)}</p><p class="zp__s"><button type="button" class="go">${GO[1]}</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.zp'), canvas = el.querySelector('canvas'), you = el.querySelector('.zp__y'), places = [...el.querySelectorAll('li')], says = el.querySelector('.zp__a > span'), go = el.querySelector('.go');
  let W, H, from, to = [], k, step = 0, since = 0, now = 0, held = false, retried = false;
  const enter = (n) => { step = n; since = now; if (!n) retried = false; if (n === 2) retried = true; set(says, LINES[n]); set(go, GO[n]); go.disabled = n === 2; };
  const tell = (i, s, text) => { const n = places[i]; if (n.dataset.s !== s) n.dataset.s = s; set(n.lastElementChild, text); };
  const curve = ([ax, ay], [bx, by], u, lift) => { const cx = lerp(ax, bx, 0.45), cy = Math.min(ay, by) - lift, v = 1 - u; return [v * v * ax + 2 * u * v * cx + u * u * bx, v * v * ay + 2 * u * v * cy + u * u * by]; };
  function plane(c, x, y, a, size = 1) {
    c.save(); c.translate(x, y); c.rotate(a); c.scale(k * size, k * size); const f = (fill, ...p) => { c.fillStyle = fill; c.beginPath(); p.forEach(([u, v]) => c.lineTo(u, v)); c.closePath(); c.fill(); };
    f('#a9c4e6', [28, 0], [-14, 2], [-9, 15]); f('#ffffff', [28, 0], [-26, -17], [-14, 2]); f('#dfeaf7', [28, 0], [-14, 2], [-22, 11]); c.restore();
  }
  function trail(c, at, u) { c.fillStyle = 'rgba(255,255,255,.62)'; for (let q = 0.05; q < u - 0.05; q += 0.052) { const [x, y] = at(q); c.beginPath(); c.arc(x, y, 1.8, 0, 7); c.fill(); } }
  const fly = (c, at, u) => { const [x, y] = at(u), [x2, y2] = at(Math.min(1.02, u + 0.02)), [x0, y0] = at(u - 0.001); trail(c, at, u); plane(c, x, y, Math.atan2(y2 - y0, x2 - x0)); };
  function one(c, i, t) {
    const p = TO[i], end = to[i], ground = [end[0] + (W < 820 ? 0 : -46), W < 820 ? end[1] + 108 : H - 34], at = (u) => curve(from, end, u, 60 + (i % 3) * 34);
    if (step === 0) { const bob = STILL ? 0 : Math.sin(now * 2.2 + i) * 3; return plane(c, from[0] + (i % 3) * 17, from[1] + (i - 2.5) * 13 + bob, -0.12); }
    const s = STILL ? 99 : t - i * APART, u = s / FLY; if (u <= 0) return plane(c, from[0] + (i % 3) * 17, from[1] + (i - 2.5) * 13, -0.12);
    if (p.how === 'falls') {
      const back = retried ? now - retriedAt - (i > 2 ? 0.4 : 0) : -1; if (STILL && retried) return plane(c, ...end, -0.08);
      if (back > 0) { const v = clamp(back / AGAIN), up = (q) => curve(ground, end, q, 30); if (v >= 1) { tell(i, 'ok', 'Sent'); return plane(c, ...end, -0.08); } return fly(c, up, ease(v)); }
      if (u < DROP) return fly(c, at, u); const [sx, sy] = at(DROP), d = clamp((s - DROP * FLY) / 1.1); trail(c, at, DROP);
      if (d >= 1) { tell(i, 'bad', p.says); return plane(c, ...ground, 0.62); } return plane(c, lerp(sx, ground[0], d), lerp(sy, ground[1], d * d), d * 7.2 - 0.3);
    }
    if (u < 1) return fly(c, at, ease(u) * 0.35 + u * 0.65); const round = s - FLY;
    if (p.how === 'circles' || (p.how === 'late' && round < 3.4)) { tell(i, 'ask', p.first || p.says); const r = STILL ? 0.6 : round * 1.7 + 1.57, x = end[0] + Math.cos(r) * 52 * k, y = end[1] - 26 * k - Math.sin(r) * 15 * k + 11 * k; return plane(c, x, y, Math.sin(r) > 0 ? -2.9 : -0.2, 0.9); }
    tell(i, 'ok', p.says); plane(c, ...end, -0.08);
  }
  let retriedAt = 0;
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.86 : clamp(w / 1500, 1, 1.3); const box = canvas.getBoundingClientRect(), r = you.getBoundingClientRect(); from = phone ? [r.left - box.left + r.width / 2 - 14, r.bottom - box.top + 40] : [r.right - box.left + 34, r.top - box.top + r.height / 2];
      to = places.map((n) => { const q = n.firstElementChild.getBoundingClientRect(); return [q.left - box.left + q.width / 2, q.top - box.top - 11 * k]; }); if (STILL && !step) enter(1);
    },
    frame(c, t) {
      now = t; const s = t - since; if (!STILL) {
        if (step === 0 && s > 2.2) { enter(1); set(says, LINES[0]); started = now; } if (step === 1 && s > 6.6) set(says, LINES[1]); go.disabled = (step === 1 && s < 5.4) || step === 2;
        if (step === 1 && !held && s > 10) retry(); if (step === 2 && s > 2.6) enter(3); if (step === 3 && s > (held ? 14 : 7)) { held = false; enter(0); }
      }
      c.fillStyle = '#1f4f8c'; c.beginPath(); c.moveTo(0, H - 26); c.quadraticCurveTo(W * 0.3, H - 50, W * 0.55, H - 30); c.quadraticCurveTo(W * 0.8, H - 12, W, H - 34); c.lineTo(W, H); c.lineTo(0, H); c.fill();
      if (step === 0) TO.forEach((p, i) => tell(i, 'none', 'Gets it')); TO.forEach((_, i) => { if (step === 1 && !STILL && t - started < i * APART + FLY) tell(i, 'none', 'Gets it'); one(c, i, step ? t - started : 0); });
    },
  };
  let started = 0; if (!STILL) enter(0);
  const retry = () => { enter(2); retriedAt = now; };
  go.onclick = () => { held = true; if (STILL) { enter(step === 1 ? 3 : 1); retried = step === 3; TO.forEach((p, i) => p.how === 'falls' && tell(i, retried ? 'ok' : 'bad', retried ? 'Sent' : p.says)); return scene.redraw(); } if (step === 0) { enter(1); set(says, LINES[0]); started = now; } else if (step === 1) retry(); else if (step === 3) enter(0); };
  return run(scene);
}
