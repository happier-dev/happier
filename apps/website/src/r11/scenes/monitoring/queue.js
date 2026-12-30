// The street in front of the shop. While checkout is slow the queue grows towards the edge of the screen; the agent offers three ways
// out, and the street shows what each of them does. Nothing moves in production before you press.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, hash, isDark, run, set } from '../scene.js';
import { box, dot, line, shape } from './paint.js';

const GAP = 27, T = { slow: 2.4, ready: 7.5, auto: 17 }, CHOICES = ['Go back to v1.4.1', 'Merge the fix', 'Restart'];
const SAYS = {
  fine: ['Checkout answers in 310 ms', 'Orders come in, people leave with bread.'],
  slow: ['Checkout takes 2.4 seconds', 'Claude Code reads the slow request, the logs and what changed in v1.4.2.'],
  ask: ['It’s the new version. How do you want to end this?', 'The query in v1.4.2 has no index. Going back is quickest. The fix is ready in a pull request.'],
  back0: ['Going back to v1.4.1', 'You said yes. The version that worked is starting again.'], back: ['v1.4.1 is back, the queue moves', 'The Inbox item you already have says Resolved. The fix waits in its pull request.'],
  fix0: ['Merging the fix', 'v1.4.3 adds the index. It’s built, checked and deployed first, so the queue waits a little longer.'], fix: ['v1.4.3 is live, the queue moves', 'The Inbox item you already have says Resolved. A check compares the next 30 minutes.'],
  restart0: ['Restarting checkout', 'You said yes. The same version starts again.'], restart: ['Better for a minute. Then slow again', 'The server was never the problem, the query is. Go back, or merge the fix.'],
};
const STILLS = { ask: 0.72, restart: 0.8, back: 0.05, fix: 0.05 };

export const html = `<div class="qu"><canvas aria-hidden="true"></canvas><p class="qu__n"><b>23</b> <span>people waiting</span></p>
  <div class="qu__c card" data-s="you"><p class="qu__w">${mark('claude')}<b>Claude Code</b><em>Needs you</em></p><div aria-live="polite"><h3>${SAYS.ask[0]}</h3><p class="qu__d">${SAYS.ask[1]}</p></div><div class="qu__k">${CHOICES.map((c, i) => `<button type="button"${i ? '' : ' class="go"'}>${c}</button>`).join('')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.qu'), canvas = el.querySelector('canvas'), count = el.querySelector('.qu__n b'), card = el.querySelector('.qu__c'), badge = card.querySelector('em'), title = card.querySelector('h3'), text = card.querySelector('.qu__d'), actions = card.querySelector('.qu__k'), keys = [...actions.children];
  let W, H, k, base, door, P, room, crowd = [], born = 0, serve = 0, arrive = 0, state = STILL ? 'ask' : 'fine', at = 0, shown = '', small, first = true;
  const person = (x) => { const n = born++; return { x, n, hue: Math.floor(hash(n, 3) * 6), tall: 0.86 + hash(n, 5) * 0.28, pace: 0.8 + hash(n, 6) * 0.5, bag: false, out: false }; };
  const go = (next, t) => { state = next; at = t; };
  function figure(c, p, y, t, walking) {
    const s = k * p.tall, x = p.x, step = walking ? Math.sin(t * 11 * p.pace + p.n) * 4.5 * s : 0, up = walking ? Math.abs(Math.cos(t * 11 * p.pace + p.n)) * 2 * s : Math.sin(t * 1.6 + p.n) * 0.7, coat = P.coats[p.hue];
    line(c, [[x - 2.5 * s, y - 17 * s], [x - 3 * s - step, y]], P.leg, 4 * s); line(c, [[x + 2.5 * s, y - 17 * s], [x + 3 * s + step, y]], P.leg, 4 * s);
    box(c, x - 8.5 * s, y - 41 * s - up, 17 * s, 27 * s, coat, 7 * s); dot(c, x, y - 49 * s - up, 6.6 * s, P.skin[p.n % 3]);
    if (p.n % 4 === 0) { box(c, x - 7.5 * s, y - 56 * s - up, 15 * s, 5 * s, P.leg, 2.5 * s); } else { c.fillStyle = P.hair[p.n % 3]; c.beginPath(); c.arc(x, y - 50 * s - up, 6.9 * s, Math.PI * 0.95, Math.PI * 2.05); c.fill(); }
    if (p.bag) { line(c, [[x + 5 * s, y - 31 * s - up], [x + 12 * s, y - 23 * s - up]], coat, 4 * s); box(c, x + 8 * s, y - 24 * s - up, 10 * s, 13 * s, '#f0dfc0', 2); line(c, [[x + 13 * s, y - 25 * s - up], [x + 16 * s, y - 34 * s - up]], '#cf8a3e', 5 * s); }
  }
  function shop(c, t, slow, blink) {
    const w = 212 * k, h = 168 * k, x = door; box(c, x, base - h, w, h, P.wall); box(c, x + w * 0.9, base - h, w * 0.1, h, P.side); box(c, x - 7 * k, base - h - 9 * k, w + 14 * k, 11 * k, P.roof, 2);
    const lit = blink ? P.off : P.lit; box(c, x + 14 * k, base - 104 * k, 112 * k, 62 * k, lit, 3); box(c, x + 142 * k, base - 104 * k, 42 * k, 104 * k, blink ? P.off : P.door, 3); dot(c, x + 150 * k, base - 50 * k, 2.6 * k, P.roof);
    if (!blink) { box(c, x + 14 * k, base - 62 * k, 112 * k, 4 * k, P.roof); for (let i = 0; i < 4; i++) { c.fillStyle = i % 2 ? '#c9772f' : '#dd9545'; c.beginPath(); c.ellipse(x + (30 + i * 27) * k, base - 66 * k, 11 * k, 6 * k, 0, 0, TAU); c.fill(); } }
    box(c, x - 4 * k, base - 40 * k, 136 * k, 40 * k, P.roof, 2);
    for (let i = 0; i < 10; i++) { c.fillStyle = i % 2 ? '#f5e6cf' : '#c9772f'; c.beginPath(); c.roundRect(x + (i * w * 0.96) / 10, base - 128 * k, (w * 0.96) / 10 + 0.6, 26 * k, [0, 0, 9 * k, 9 * k]); c.fill(); }
    c.fillStyle = P.sign; c.font = `500 ${Math.round(16 * k)}px Inter, system-ui, sans-serif`; c.textAlign = 'center'; c.fillText('Rye & Co.', x + w * 0.47, base - 142 * k);
    // The till: it turns while checkout is slow.
    const tx = x + 10 * k, ty = base - 58 * k; box(c, tx - 13 * k, ty - 15 * k, 27 * k, 30 * k, P.dark, 4 * k); c.lineWidth = 3 * k; c.lineCap = 'round'; c.strokeStyle = slow ? P.bad : P.live; c.beginPath(); if (slow || blink) c.arc(tx, ty, 6.5 * k, t * 4, t * 4 + 4.2); else { c.moveTo(tx - 6 * k, ty); c.lineTo(tx - 1.5 * k, ty + 5 * k); c.lineTo(tx + 7 * k, ty - 5 * k); } c.stroke();
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; small = phone; k = phone ? 0.8 : clamp(W / 1500, 0.86, 1.1); base = H - 54; door = phone ? W - 176 : Math.round(W * 0.66); room = Math.floor((door - 26) / (GAP * k)) + 2;
      P = isDark() ? { wall: '#3b352e', side: '#2d2823', roof: '#54493d', lit: '#ffcb7a', off: '#211e1a', door: '#28231e', dark: '#141210', sign: '#f5e6cf', leg: '#5d5750', ground: '#24201c', far: '#1a1815', tree: '#22271f', bad: '#ef7f7f', live: '#5ad38c', coats: ['#c9693f', '#5c7fb8', '#d8a24a', '#6e9e7c', '#a9779a', '#b9b0a3'], skin: ['#e8b98f', '#b77d54', '#f0cda9'], hair: ['#3a2a20', '#8a5a34', '#c9b79a'] }
        : { wall: '#efe9df', side: '#dcd4c6', roof: '#5b4a3c', lit: '#ffe3a8', off: '#cfd3da', door: '#e9ecf1', dark: '#22252c', sign: '#3c3128', leg: '#3f4350', ground: '#dcdfe5', far: '#eceef2', tree: '#c9d3c9', bad: '#c8362b', live: '#17733f', coats: ['#c9582f', '#3f68ad', '#dd9b2c', '#4c8a62', '#93588a', '#8b8f9a'], skin: ['#e8b98f', '#a86c43', '#f0cda9'], hair: ['#2f221a', '#7a4b28', '#b79a6e'] };
      if (first && !STILL) { first = false; crowd = Array.from({ length: Math.round(room * 0.42) }, (_, i) => person(door - 16 * k - (i < 2 ? i * GAP * k : (i * 1.6 + hash(i, 12) * 1.2) * GAP * k))); }
      if (STILL) crowd = Array.from({ length: Math.round(room * STILLS[state]) }, () => person(0)); crowd.forEach((p, i) => { if (!p.out) p.x = Math.min(p.x || door, door - 16 * k - i * GAP * k); });
    },
    frame(c, t, dt) {
      const since = t - at, slow = !['fine', 'back', 'fix'].includes(state) && !(state === 'restart0' && since > 1.6), blink = (state === 'restart0' && since < 1.6) || (state === 'back0' && since > 0.8);
      if (!STILL) {
        if (state === 'fine' && since > T.slow) go('slow', t); else if (state === 'slow' && since > T.ready - T.slow) go('ask', t); else if (state === 'ask' && since > T.auto - T.ready) go('back0', t); else if (state === 'back0' && since > 2) go('back', t); else if (state === 'fix0' && since > 5.5) go('fix', t); else if (state === 'restart0' && since > 4) go('restart', t); else if (state === 'restart' && since > 12) go('back0', t); else if ((state === 'back' || state === 'fix') && since > 9) go('fine', t);
        arrive -= dt; serve -= dt; const waiting = crowd.filter((p) => !p.out);
        if (arrive < 0) { arrive = slow ? (small ? 0.9 : 0.42) : 1.15; if (waiting.length < room) crowd.push(person(Math.min(-20, (waiting.at(-1)?.x ?? 0) - 24))); }
        if (serve < 0) { serve = slow ? 4 : blink ? 0.4 : waiting.length > 4 ? 0.2 : 1.1; if (!blink && waiting[0] && waiting[0].x > door - 40 * k) { waiting[0].out = true; waiting[0].bag = true; } }
      }
      let n = 0, ahead = Infinity; crowd.forEach((p) => { const aim = p.out ? W + 60 : Math.min(door - 16 * k - n++ * GAP * k, ahead - GAP * k); if (!p.out) ahead = p.x; const gap = aim - p.x; p.walks = !STILL && gap > 1.5; if (p.walks) p.x += Math.min(gap, (p.out ? 105 : slow ? 130 : 230) * p.pace * dt * k); }); if (!STILL) crowd = crowd.filter((p) => p.x < W + 50);

      c.fillStyle = P.far; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, base - 34 * k - Math.sin(x * 0.004 + 1) * 20 * k - Math.sin(x * 0.011) * 7 * k); c.lineTo(W, H); c.fill();
      for (let i = 0; i < W / 150; i++) { const x = (i + 0.2 + hash(i, 8) * 0.6) * 150; if (x > door - 30 && x < door + 230 * k) continue; const s = (20 + hash(i, 9) * 14) * k; box(c, x - 2, base - s * 1.4, 4, s * 1.4, P.roof); c.fillStyle = P.tree; c.beginPath(); c.ellipse(x, base - s * 2.1, s * 0.72, s * 1.25, 0, 0, TAU); c.fill(); }
      crowd.forEach((p) => { if (p.out) figure(c, p, base + 5 * k, t, p.walks); }); shop(c, t, slow, blink); box(c, 0, base, W, H - base, P.ground);
      for (let i = crowd.length - 1; i >= 0; i--) if (!crowd[i].out) figure(c, crowd[i], base + 9 * k, t, crowd[i].walks);
      set(count, String(n)); if (shown === state) return; shown = state; const [head, body] = SAYS[state], ask = state === 'ask' || state === 'restart', done = state === 'back' || state === 'fix'; set(title, head); set(text, body); set(badge, ask ? 'Needs you' : done ? 'Resolved' : state === 'fine' ? 'All good' : state === 'slow' ? 'Looking into it' : 'Working'); card.dataset.s = ask ? 'you' : done || state === 'fine' ? 'ok' : 'busy';
      actions.inert = !ask; keys[2].disabled = state === 'restart';
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { const id = ['back', 'fix', 'restart'][i]; if (STILL) { state = id; crowd = []; scene.layout(W, H, small); } else go(`${id}0`, performanceT()); scene.redraw(); }; });
  let clock = 0; const performanceT = () => clock; const frame = scene.frame; scene.frame = (c, t, dt) => { clock = t; frame(c, t, dt); };
  return run(scene);
}
