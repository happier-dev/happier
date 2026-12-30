// A key as wide as the screen. Your yes makes it, the job uses it up from the tip, and at the end there is no key.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, run, set } from '../scene.js';

const PARTS = ['openssl', 'curl', 'nginx', 'sudo', 'tzdata', 'linux-image'], T = { auto: 5, make: 0.9, job: 7, rest: 6 };
const SAYS = { ask: 'There is no key. The updates wait for your yes.', make: 'Your password, typed on your phone, makes one key.', gone: 'The updates are in. The key is gone.', no: 'Nothing changed. The updates wait for you.' };

export const html = `<div class="ky" data-s="gone"><div class="ky__c card"><p>${mark('codex')}<b>Codex</b><span>asks Happier for one thing</span></p><h3>Install 6 updates on dev-box</h3><div><button type="button" class="go">Allow once</button><button type="button">Not now</button></div></div>
  <canvas aria-hidden="true"></canvas><p class="ky__s" aria-live="polite">${SAYS.gone}</p></div>`;

export const words = [
  ['What the agent gets back', '“6 updates installed. Nothing needs a restart.”'],
  ['What no agent ever gets', 'Your password, or a key to keep. <a href="/features/secrets">More on Secrets</a>'],
];

export function mount(host) {
  const el = host.querySelector('.ky'), canvas = el.querySelector('canvas'), [yes, no] = el.querySelectorAll('button'), say = el.querySelector('.ky__s'); let W, H, s, key, x0, x1, small, answered = 0, how = 'yes', now = 0;
  const scene = {
    el, canvas, still: 0,
    layout(w, h, phone) {
      W = w; H = h; small = phone; const y = h / 2, r = phone ? 62 : Math.min(84, w * 0.07); s = r / 118; x0 = phone ? 20 : Math.max(48, (w - 1500) / 2); x1 = w - x0;
      // One outline: a ring, a collar, a shaft, and one tooth for each part of the job. The hole runs the other way round.
      const half = 21 * s, a = Math.asin(half / r), from = x0 + r + Math.cos(a) * r, span = (x1 - from) * 0.62, w1 = span / PARTS.length, c1 = from + 10 * s, c2 = c1 + 24 * s;
      key = new Path2D(); key.arc(x0 + r, y, r, a, TAU - a); [[c1, -half], [c1, -half * 1.7], [c2, -half * 1.7], [c2, -half], [x1, -half], [x1, half]].forEach(([x, dy]) => key.lineTo(x, y + dy));
      for (let i = PARTS.length - 1; i >= 0; i--) { const left = x1 - span + (i + 0.36) * w1, right = left + w1 * 0.64, tall = half + (30 + hash(i, 8) * 44) * s; [[right, half], [right, tall], [left, tall], [left, half]].forEach(([x, dy]) => key.lineTo(x, y + dy)); }
      [[c2, half], [c2, half * 1.7], [c1, half * 1.7], [c1, half]].forEach(([x, dy]) => key.lineTo(x, y + dy)); key.closePath(); key.moveTo(x0 + r * 1.32, y); key.arc(x0 + r * 0.82, y, r * 0.5, 0, TAU, true);
    },
    frame(c, time) {
      now = time; if (!STILL) { if (!answered && time > T.auto) { answered = time; how = 'yes'; } else if (answered && time > answered + (how === 'yes' ? T.make + T.job + T.rest : 4)) { answered = 0; scene.restart(); time = 0; } }
      const since = answered ? time - answered : 0, made = answered && how === 'yes' ? ease(since / T.make) : 0, used = clamp((since - T.make - 0.3) / T.job), gone = how === 'yes' && used >= 1, gold = isDark() ? '#ffbe5c' : '#e2962a';
      const edge = made < 1 ? x0 + (x1 - x0) * made : x1 - (x1 - x0) * used;
      c.strokeStyle = isDark() ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.24)'; c.lineWidth = 1.5; c.setLineDash([3, 7]); c.stroke(key); c.setLineDash([]);
      if (made && !gone) {
        c.save(); c.beginPath(); c.rect(0, 0, edge, H); c.clip(); c.fillStyle = gold; c.fill(key); c.restore();
        // The used end flies away as sparks.
        if (used > 0) for (let i = 0; i < 90; i++) { const life = 0.5 + hash(i, 1) * 0.9, v = ((time + hash(i, 2) * life) % life) / life, x = edge + v * (30 + hash(i, 3) * 170) * (small ? 0.5 : 1), y = H / 2 + (hash(i, 4) - 0.5) * 44 * s + (hash(i, 5) - 0.6) * v * 150 * s; c.globalAlpha = (1 - v) * 0.9; c.fillStyle = gold; c.beginPath(); c.arc(x, y, (1 - v) * 3.4 + 0.4, 0, TAU); c.fill(); } c.globalAlpha = 1;
      }
      const part = Math.min(PARTS.length - 1, Math.floor(used * PARTS.length)); el.dataset.s = !answered ? 'ask' : how === 'no' ? 'no' : gone ? 'gone' : 'on';
      set(say, !answered ? SAYS.ask : how === 'no' ? SAYS.no : gone ? SAYS.gone : used > 0 ? `Installing ${PARTS[part]}, ${part + 1} of ${PARTS.length}` : SAYS.make); yes.inert = no.inert = !!answered;
    },
  };
  const answer = (choice) => { how = choice; answered = Math.max(now, 0.01); if (STILL) answered = -60; scene.redraw(); };
  yes.onclick = () => answer('yes'); no.onclick = () => answer('no');
  return run(scene);
}
