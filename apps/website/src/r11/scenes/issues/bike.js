// Learning to ride a bike. The pull request rides, and the session that opened it runs along. Then there is a hole in the road: a check fails. The five
// buttons are the app's five Watch modes, from staying on the bench to catching it, putting a plaster on and sending it off again.
import { icon, mark as flat } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run } from '../scene.js';
import { helper, keys } from './parts.js';

const head = (a, b) => `<p class="bk__h">${a}<small>${b}</small></p>`;
const CARDS = {
  off: `${head('<b>#2481</b>', 'Not watched')}<p>It stays linked. You find out when you look.</p>`,
  notify: `${head(`${icon('bell', 16)}<b>Checks failed on #2481</b>`, 'to you')}<p><code>ci / test</code> failed at Run unit tests. Nobody woke Claude Code.</p>`,
  analyse: `${head(`${flat('claude', 16)}<b>Why it fails</b>`, 'read-only')}<p>The retry makes a new key, so Stripe sees a second payment. I would use the first one again. Nothing is changed.</p>`,
  address: `${head(`${flat('claude', 16)}<b>Push 1 commit and reply?</b>`, 'round 1 of 3')}<p>The retry uses its first key again. All 38 tests pass here.</p><span><button type="button" class="go" data-yes>Push and reply</button><button type="button" data-no>Don’t push</button></span>`,
  auto: `${head(`${flat('claude', 16)}<b>Fixed and pushed</b>`, 'round 1 of 3')}<p>The retry uses its first key again. I replied on the pull request, and the checks are running.</p>`,
  yes: `${head(`${flat('claude', 16)}<b>Pushed, as you said</b>`, 'round 1 of 3')}<p>I replied on the pull request, and the checks are running again.</p>`,
  no: `${head(`${flat('claude', 16)}<b>Not pushed</b>`, 'round 1 of 3')}<p>The fix stays on your Machine, and the pull request as it was.</p>`,
};
const MODES = [
  { key: 'off', name: 'Off', say: '<b>Off.</b> The pull request stays linked to its session, and nothing is watched.' },
  { key: 'notify', name: 'Notify', say: '<b>Notify.</b> You hear about it. The agent isn’t woken.' },
  { key: 'analyse', name: 'Analyse', say: '<b>Analyse.</b> The agent looks for the reason and tells you. It changes nothing.' },
  { key: 'address', name: 'Address', say: '<b>Address.</b> The agent fixes it, and asks before it pushes or replies.' },
  { key: 'auto', name: 'Auto-fix', say: '<b>Auto-fix.</b> The agent fixes it, pushes this branch and replies on the pull request.' },
];
const START = 3;
/** Seconds: the hole is reached, it lies on the road, the answer is there, the next mode comes. */
const HOLE = 1.2, DOWN = 1.65, ANSWER = 2.2, LAP = 8.4, SPEED = 330;

const wheel = (x) => `<g class="bk__w" style="transform-origin:${x}px 148px"><circle cx="${x}" cy="148" r="33" fill="none" stroke="#20222a" stroke-width="7"/><circle cx="${x}" cy="148" r="28" fill="none" stroke="#e9edf2" stroke-width="2"/><path d="M${x - 28} 148h56M${x} 120v56M${x - 20} 128l40 40M${x + 20} 128l-40 40" stroke="#e9edf2" stroke-width="1.6"/><circle cx="${x}" cy="148" r="5" fill="#e9edf2"/></g>`;
const RIDER = `<svg class="bk__r" viewBox="0 0 230 190" aria-hidden="true"><path class="bk__far" fill="none" stroke="#28406f" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" d="M92 92L116 116 98 140"/>${wheel(50)}${wheel(178)}
  <path d="M50 148L92 100 148 96 106 148zM92 100l14 48M148 96l-6-26M178 148L148 96" fill="none" stroke="#ffd25e" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/><path d="M78 96h30l-6 8H86z" fill="#20222a"/><path d="M128 66l20 4 12-8" fill="none" stroke="#20222a" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="106" cy="148" r="9" fill="#c98f1f"/><g class="bk__c" style="transform-origin:106px 148px"><path d="M106 132v32" stroke="#20222a" stroke-width="5"/></g>
  <path class="bk__near" fill="none" stroke="#35528f" stroke-width="12" stroke-linecap="round" stroke-linejoin="round" d="M92 92L122 112 114 160"/><path d="M80 94c-4-24 6-44 24-46 16 0 22 18 14 46z" fill="#f7f2e8"/><path d="M84 60h32v24H82z" fill="#fff"/><text x="99" y="78" text-anchor="middle">#2481</text><path d="M110 58l18 14 18-2" fill="none" stroke="#f7f2e8" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><circle cx="147" cy="70" r="6" fill="#eab48a"/>
  <circle cx="116" cy="28" r="21" fill="#eab48a"/><path d="M94 28c-2-30 44-32 45-6l-10 2c-14 0-26 2-35 4z" fill="#3fa38a"/><path d="M98 14c8-6 26-8 36 0" fill="none" stroke="#fff" stroke-width="3" opacity=".6"/><circle cx="127" cy="29" r="2.6" fill="#2a1c14"/><path class="bk__joy" d="M118 37q7 6 14 0" fill="none" stroke="#2a1c14" stroke-width="3" stroke-linecap="round"/><path class="bk__sad" d="M119 41q6-6 12 0" fill="none" stroke="#2a1c14" stroke-width="3" stroke-linecap="round"/><g class="bk__pl"><path d="M100 128l22 14M122 128l-22 14" stroke="#ffd9b0" stroke-width="9" stroke-linecap="round"/><circle cx="111" cy="135" r="3" fill="#d9a06d"/></g></svg>`;
const BENCH = '<svg class="bk__b" viewBox="0 0 150 90" aria-hidden="true"><path d="M20 40v44M130 40v44" stroke="#4a2018" stroke-width="8" stroke-linecap="round"/><path d="M8 40h134M8 10h134M8 24h134" stroke="#8d4a34" stroke-width="10" stroke-linecap="round"/></svg>';

export const html = `<div class="bk" data-mode="address" data-s="answer"><canvas aria-hidden="true"></canvas><div class="bk__road"><i class="bk__bn">${BENCH}</i><i class="bk__m">${helper('claude', { coat: '#2f7f86' })}</i><i class="bk__k">${RIDER}</i><p class="bk__x">${icon('activity', 15)}<b>ci / test</b> failed</p></div>
  <div class="aui bk__card"><div>${CARDS.address}</div></div>${keys('How far the session goes', MODES.map((m) => m.name), START)}<p class="is-say ed-reserve"><span aria-live="polite">${MODES[START].say}</span>${reserveHTML(MODES.map((m) => m.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bk'), canvas = el.querySelector('canvas'), bike = el.querySelector('.bk__k'), man = el.querySelector('.bk__m'), body = man.querySelector('.is-h'), bench = el.querySelector('.bk__bn'), card = el.querySelector('.bk__card > div'), buttons = [...el.querySelectorAll('.is-keys button')], say = el.querySelector('.is-say span'), near = el.querySelector('.bk__near'), far = el.querySelector('.bk__far'), wheels = [...el.querySelectorAll('.bk__w')], crank = el.querySelector('.bk__c');
  let cur = START, since = 0, now = 0, held = false, rode = 0, W = 0, H = 0, unit = 1, ink = {}, reply = '', went = 0, phone = false, stage = '';
  const show = (k) => { if (stage !== k) { stage = k; card.innerHTML = CARDS[k]; } };
  const go = (i, t = now) => { cur = i; since = t; reply = ''; stage = ''; show(MODES[i].key); el.dataset.mode = MODES[i].key; press(buttons, i); say.innerHTML = MODES[i].say; };
  /** A leg from the saddle to its pedal, with the knee in front. */
  const leg = (path, a) => { const x = 106 + Math.sin(a) * 16, y = 148 - Math.cos(a) * 16, mx = (92 + x) / 2, my = (92 + y) / 2, d = Math.hypot(x - 92, y - 92), k = Math.sqrt(Math.max(0, 40 * 40 - (d / 2) ** 2)); path.setAttribute('d', `M92 92L${(mx + ((y - 92) / d) * k).toFixed(1)} ${(my - ((x - 92) / d) * k).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`); };
  const crown = (c, x, y, r, hue) => { c.fillStyle = hue; for (const [dx, dy, q] of [[0, 0, 1], [-0.75, 0.5, 0.72], [0.75, 0.45, 0.76]]) { c.beginPath(); c.arc(x + r * dx, y + r * dy, r * q, 0, TAU); c.fill(); } };
  const scene = {
    el, canvas, still: 5, threshold: 0.3,
    layout(w, h, small) { W = w; H = h; phone = small; unit = phone ? 0.72 : 1; const css = getComputedStyle(el); ink = Object.fromEntries(['far', 'mid', 'grass', 'road', 'line'].map((k) => [k, css.getPropertyValue(`--${k}`).trim()])); },
    frame(c, t, dt) {
      now = t; if (!STILL && !held && t - since > LAP) go((cur + 1) % MODES.length, t); if (held && !STILL && t - since > 40) held = false;
      const m = MODES[cur].key, u = STILL ? 5 : t - since, catches = m === 'auto', mended = catches ? u > 2.7 : reply === 'yes' && t > went + 0.5, on = catches ? Math.max(ease(1 - (u - HOLE) / 0.5), ease((u - 2.9) / 0.6)) : u < DOWN ? ease(1 - (u - HOLE) / 0.45) : reply === 'yes' ? ease((t - went - 0.7) / 0.7) : 0;
      if (m === 'address' && !held && !reply && u > 5.2) { reply = 'yes'; went = t; show('yes'); }
      rode += dt * SPEED * on * unit;
      // The park goes by: two rows of trees, the grass, the road and the hole in it.
      const road = H - 54 * unit; for (const [speed, hue, r, n, y] of [[0.22, ink.far, 62, 260, road - 128], [0.5, ink.mid, 46, 330, road - 84]]) { const step = n * unit, off = (rode * speed) % step, first = Math.floor((rode * speed) / step); for (let i = -1; i < W / step + 2; i++) { const q = hash(i + first, n), x = i * step - off + q * step * 0.4, s = (0.8 + q * 0.5) * unit; c.fillStyle = hue; c.fillRect(x - 5 * s, y * 1, 10 * s, road - y); crown(c, x, y - 14 * s, r * s, hue); } }
      c.fillStyle = ink.grass; c.fillRect(0, road - 26 * unit, W, 28 * unit); c.fillStyle = ink.road; c.fillRect(0, road, W, H - road); c.fillStyle = ink.line; for (let i = -1; i < W / 120 + 2; i++) c.fillRect(i * 120 - (rode % 120), road + 32 * unit, 58, 5 * unit);
      const x0 = W * (phone ? 0.44 : 0.5), hole = STILL ? x0 + 118 : x0 + 78 * unit + (u < HOLE ? (HOLE - u) * SPEED * unit : 0) - (u > HOLE ? rode - (scene.at ?? rode) : 0); if (u <= HOLE) scene.at = rode; c.fillStyle = 'rgba(0,0,0,.42)'; c.beginPath(); c.ellipse(hole, road + 12 * unit, 40 * unit, 8 * unit, 0, 0, TAU); c.fill();
      // The bike wobbles, falls or is caught, and stands up again when it is mended.
      const wob = u > HOLE - 0.1 && u < DOWN ? Math.sin((u - HOLE) * 22) * 9 : 0, back = reply === 'yes' ? ease((t - went - 0.3) / 0.5) : 0, fall = catches ? 24 * ease((u - HOLE - 0.15) / 0.3) * (1 - ease((u - 2.4) / 0.5)) : 74 * ease((u - HOLE - 0.15) / 0.36) * (1 - back);
      bike.style.transform = `translateY(${(fall * -0.06).toFixed(1)}px) rotate(${(wob + fall).toFixed(1)}deg)`; bike.toggleAttribute('data-sad', fall > 12); bike.toggleAttribute('data-mended', mended);
      const turn = rode / (33 * unit); wheels.forEach((w) => { w.style.transform = `rotate(${turn}rad)`; }); crank.style.transform = `rotate(${turn * 0.45}rad)`; leg(near, turn * 0.45); leg(far, turn * 0.45 + Math.PI);
      // Where the session is: on the bench, behind with a phone, or right there.
      const there = m === 'off' ? -1 : m === 'notify' ? -230 : -118, busy = u > DOWN && !(mended || (catches && u > 2.9)), close = m === 'analyse' || m === 'address' ? lerp(0, 62, ease((u - DOWN) / 0.5) * (1 - back)) : catches ? 26 : 0;
      const left = m === 'off' ? -(phone ? 118 : 330) - (rode - (scene.off ?? rode)) : (there + close) * unit; if (m !== 'off' || u < 0.05) scene.off = rode; man.style.transform = `translate(${left.toFixed(1)}px, ${m === 'off' ? -20 * unit : 0}px)${busy && close ? ` rotate(${m === 'address' ? 12 : 8}deg)` : ''}`; bench.style.transform = `translateX(${left.toFixed(1)}px)`; bench.style.opacity = m === 'off' ? 1 : 0;
      body.toggleAttribute('data-walk', m !== 'off' && (on > 0.1 || (u > DOWN && u < DOWN + 0.5 && close > 0)) && !STILL); body.toggleAttribute('data-sit', m === 'off');
      el.dataset.s = u > ANSWER ? 'answer' : u > DOWN - 0.1 || (catches && u > HOLE + 0.2) ? 'failed' : 'rides'; el.toggleAttribute('data-ok', mended);
    },
  };
  card.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; held = true; reply = 'yes' in b.dataset ? 'yes' : 'no'; went = STILL ? -9 : now; since = now - 5; show(reply); if (STILL) scene.redraw(); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  if (!STILL) go(START, 0);
  return run(scene);
}
