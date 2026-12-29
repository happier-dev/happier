// The postcard at the end of the holiday, which everybody has to sign and nobody knows what to write on. "Weather good. Food good." is what most release notes say.
// Generate them, and it all comes back. Once the card is in the letterbox, no arm is long enough.
import { STILL, clamp, ease, hash, lerp, outExpo, run } from '../scene.js';
import { box, bubble, cast, disc, folk, line, oval, says, tell, words } from './parts.js';

const SAY = { blank: 'Every release note ever written on a Friday.', notes: '<b>Generated from changes.</b> A proposal from GitHub, since the last release. Edit it, or ask an agent for help.', draft: '<b>Saved as a draft</b> on GitHub. Only people who can edit the repository see it.', sent: '<b>Published.</b> There is no way back, so Happier shows you everything once more before.' };
const NOTES = [['Order bread up to a week ahead', '#214', 'Maya'], ['Prices look the same everywhere', '#221', 'Priya'], ['Sunday is a day again in the calendar', '#219', 'Ben']];
const STEPS = ['notes', 'draft', 'sent'], AFTER = { blank: 2.4, notes: 4.2, draft: 1.8, sent: 5.4 };
export const html = `<div class="ci-pc" data-s="notes"><canvas aria-hidden="true"></canvas>
  <div class="ci-card"><div class="ci-card__in"><p class="ci-card__to">Rye &amp; Co. <b>v1.4.0</b></p><p class="ci-card__old">Dear users,<br>weather good. Food good.<br>Bug fixes and improvements.</p><ul>${NOTES.map(([n, id, who]) => `<li>${n} <small>${id} · ${who}</small></li>`).join('')}</ul></div><i class="ci-card__s">Draft</i></div>
  <div class="ci-keys" role="group" aria-label="The release"><button type="button" data-k="notes" aria-pressed="true">Generate<span> from changes</span></button><button type="button" data-k="draft" aria-pressed="false">Save draft</button><button type="button" data-k="sent" aria-pressed="false">Publish…</button></div>${says(SAY.notes, Object.values(SAY))}</div>`;

export function mount(host) {
  const el = host.querySelector('.ci-pc'), canvas = el.querySelector('canvas'), card = el.querySelector('.ci-card'), rows = [...card.querySelectorAll('li')], say = el.querySelector('.ci-say span'), buttons = [...el.querySelectorAll('button')];
  let W, H, k, y0, mx, bx, small, crew = {}, ink = {}, crowd = [], stage = 'blank', since = 0, now = 0, auto = true, cw = 0;
  const set = (s) => { stage = s; since = now; el.dataset.s = s; buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === s))); tell(say, SAY[s]); };
  const scene = {
    el, canvas, still: 3, threshold: 0.35,
    async layout(w, h, phone) {
      W = w; H = h; small = phone; k = phone ? 0.74 : clamp(W / 1500, 0.86, 1.05); y0 = H - 46 * k; mx = phone ? W / 2 : W / 2 - 60 * k; cw = card.offsetWidth; bx = phone ? W - 56 * k : mx + cw / 2 + 250 * k; crew = await cast(['maya', 'priya', 'ben', 'jonas', 'ana', 'sam', 'jules', 'alex'], 240 * k); const css = getComputedStyle(el); ink = Object.fromEntries(['hill', 'hill2', 'path', 'tree', 'sun'].map((n) => [n, css.getPropertyValue(`--${n}`).trim()])); card.style.left = `${mx}px`;
      crowd = phone ? [['maya', 58, 1], ['ben', W / 2, 0], ['priya', W - 128 * k, -1]].map(([who, x, d]) => ({ who, x, d })) : [['maya', mx - cw / 2 - 34 * k, 1], ['priya', mx + cw / 2 + 34 * k, -1], ['ben', mx - cw / 2 - 166 * k, 1], ['ana', mx - cw / 2 - 306 * k, 1], ['jules', mx - cw / 2 - 440 * k, 1], ['alex', bx + 200 * k, -1], ['sam', bx + 340 * k, -1]].map(([who, x, d]) => ({ who, x, d })).filter((p) => p.x > -40 && p.x < W + 40);
    },
    frame(c, t) {
      now = t; if (!STILL && auto) { const next = { blank: 'notes', notes: 'draft', draft: 'sent', sent: 'blank' }[stage]; if (t - since > AFTER[stage]) set(next); } else if (!STILL && stage === 'sent' && t - since > AFTER.sent) { set('blank'); }
      const u = STILL ? 4 : t - since, sent = stage === 'sent', post = sent ? ease((u - 0.25) / 0.75) : 0, regret = sent ? ease((u - 1.5) / 0.4) : 0;
      // The place: a low sun, two rows of hills, cypresses, the road, and their suitcases.
      disc(c, W * 0.82, 128 * k, 58 * k, ink.sun); for (const [n, hue, y, h] of [[5, ink.hill, 120, 120], [7, ink.hill2, 70, 90]]) { c.fillStyle = hue; for (let i = -1; i <= n; i++) { c.beginPath(); c.ellipse(((i + 0.5 + hash(i, n) * 0.3) * W) / n, y0 - 20 * k, W / n * 0.9, (y + hash(i, n + 1) * h) * k, 0, Math.PI, 0); c.fill(); } } for (let i = 0; i < W / (120 * k); i++) { const x = i * 120 * k + hash(i, 3) * 60 * k, s = (0.6 + hash(i, 4) * 0.5) * k; oval(c, x, y0 - 78 * s - 16 * k, 13 * s, 66 * s, ink.tree); } box(c, 0, y0 - 24 * k, W, H, ink.path);
      // The letterbox.
      const flap = sent && u > 0.75 ? 1 : 0; box(c, bx - 9 * k, y0 - 60 * k, 18 * k, 84 * k, '#6b5a2a'); box(c, bx - 50 * k, y0 - 178 * k, 100 * k, 126 * k, '#f2b71f', [46 * k, 46 * k, 9 * k, 9 * k]); box(c, bx - 50 * k, y0 - 82 * k, 100 * k, 7 * k, 'rgba(0,0,0,.12)'); box(c, bx - 36 * k, y0 - 142 * k, 72 * k, 13 * k, '#3b2c08', 5 * k); if (!flap) box(c, bx - 38 * k, y0 - 146 * k, 76 * k, 9 * k, '#d99a0e', 4 * k); words(c, 'POST', bx, y0 - 64 * k, 14.5 * k, '#3b2c08', { weight: 700 });
      for (const p of crowd) {
        const mine = NOTES.findIndex(([, , who]) => who.toLowerCase() === p.who), lit = stage === 'notes' && mine >= 0 && u > 0.5 + mine * 0.75 && u < 2 + mine * 0.75, holds = !small && (p.who === 'maya' || p.who === 'priya') && !sent, late = p.who === 'ben' && regret > 0 && !small, x = late ? lerp(p.x, bx - 62 * k, regret) : p.x, h = (218 + hash(p.x | 0, 2) * 14) * k, hop = lit ? Math.abs(Math.sin((u - mine) * 8)) * 7 * k : 0;
        const lost = stage === 'blank', arms = late && regret >= 1 ? [[26, 150], [104, 92]] : lit && !holds ? [[26, 150], [100, 40]] : holds ? (p.d > 0 ? [[24, 150], [108, 84]] : [[12, 84], [96, 150]]) : lost ? (p.d > 0 ? [[26, 150], [68, 78]] : [[52, 78], [96, 150]]) : undefined;
        folk(c, crew[p.who], x, y0 + 14 * k - hop, h, { arms, step: late && regret < 1 ? u * 22 : 0, eyes: lit ? 'glad' : late ? 'wide' : 'open', mouth: lit ? 'grin' : late ? 'o' : lost ? 'flat' : sent && u > 1 ? 'grin' : 'smile', look: lost ? [p.d * 2, -3.4] : late ? [3, 1] : [p.d * 3, 0], head: lost ? p.d * 0.07 : 0 });
        if (!holds && !late && !small) { const sx = x + p.d * -44 * k; box(c, sx - 24 * k, y0 - 34 * k, 48 * k, 50 * k, ['#c0563f', '#3f7f9b', '#6b8e4e', '#8d6bd1'][(p.x | 0) % 4], 7 * k); line(c, [[sx - 9 * k, y0 - 34 * k], [sx - 9 * k, y0 - 44 * k], [sx + 9 * k, y0 - 44 * k], [sx + 9 * k, y0 - 34 * k]], '#3b2c20', 4 * k); }
      }
      if (regret >= 1 && !small) { const ax = bx - 62 * k + 42 * k, ay = y0 - 134 * k; line(c, [[ax - 6 * k, ay + 8 * k], [bx - 6 * k, y0 - 136 * k]], crew.ben.cloth, 15 * k); }
      const say1 = small ? 14 : 17 * k; if (stage === 'blank' && !small) { bubble(c, 'What did we actually do?', crowd[2].x + 10 * k, y0 - 222 * k, say1, outExpo((u - 0.5) * 3), { side: -1 }); } if (regret >= 1) bubble(c, 'One more thing!', (small ? W / 2 : bx - 62 * k) + 8 * k, y0 - 222 * k, say1, outExpo((u - 2) * 3), { side: 1 });
      // The card itself is on the page, so it can be read; here it only moves.
      const [tx, ty] = [bx - mx, y0 - 136 * k - card.offsetTop - card.offsetHeight / 2]; card.style.transform = `translate(-50%, 0) translate(${(tx * post).toFixed(1)}px, ${(ty * post - Math.sin(post * Math.PI) * 60 * k).toFixed(1)}px) scale(${lerp(1, 0.1, post).toFixed(3)}) rotate(${(-1.4 + post * 14 + Math.sin(t * 1.4) * 0.35 * (1 - post)).toFixed(2)}deg)`; card.style.opacity = post >= 1 ? 0 : 1;
      rows.forEach((r, i) => { const v = stage === 'blank' ? 0 : stage === 'notes' ? ease((u - 0.35 - i * 0.75) / 0.45) : 1; r.style.clipPath = `inset(0 ${((1 - v) * 100).toFixed(1)}% 0 0)`; });
    },
  };
  buttons.forEach((b) => { b.onclick = () => { auto = false; set(b.dataset.k); if (STILL) card.style.opacity = 1; scene.redraw(); }; });
  if (STILL) set('notes'); else set('blank');
  return run(scene);
}
