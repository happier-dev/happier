// Three plans as glasses. The work above never stops: when one plan is used up, the line moves to the next, and the empty one fills again.
import { head, mark } from '../../scenes/markup.js';
import { STILL, TAU, clamp, colour, ease, ink, isDark, lerp, run, set } from '../../scenes/scene.js';

// When each plan takes over, how long it lasts, and how full it starts.
const PLANS = [['Personal', 'Claude Max', 1.2, 4.2, 0.62], ['Work', 'Claude Team', 5.4, 5.2, 0.94], ['Studio', 'Claude Pro', 10.6, 6.2, 0.8]].map(([name, plan, from, lasts, full]) => ({ name, plan, from, lasts, full }));
const END = 15.4;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Hit a usage limit? <br class="wide">Your next plan takes over.', p: 'Put your Claude or Codex plans in one pool. Happier moves to one with room left, whichever resets soonest, and your agent keeps working.' })}
  <div class="pools"><div class="pools__j card">${mark('claude')}<p><b>Move the shop to the new checkout</b><span>Working on your Work plan</span></p><em></em></div><canvas class="sc__c" aria-hidden="true"></canvas>
    ${PLANS.map((p, i) => `<div class="pools__n" style="--i:${i - 1}"><b>${p.name}</b><span>${p.plan}</span><em></em></div>`).join('')}</div>
  <p class="fn__f">You see what is left on every plan before you start, and you can always choose yourself.</p>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), job = el.querySelector('.pools__j'), which = job.querySelector('span'), files = job.querySelector('em'), names = [...el.querySelectorAll('.pools__n')].map((n) => [n, n.querySelector('em')]);
  let W, H, small, w, h, top, xs, jobY;
  const level = (p, i, t) => { // what is left, 0..1; the last plan never runs dry, the others fill again
    const spent = p.full * (1 - clamp((t - p.from) / p.lasts) * (i === 2 ? 0.75 : 1)), again = i < 2 ? ease((t - p.from - p.lasts - 2.6) / 2.4) * (i ? 0.5 : 0.96) : 0; return Math.max(0.02, spent, again);
  };
  return run({
    el, canvas, still: 7.4,
    layout(width, height, phone) {
      W = width; H = height; small = phone; w = small ? Math.min(96, (W - 56) / 3) : 190; h = small ? 190 : 240; top = small ? 190 : 196; jobY = small ? 92 : 78;
      const gap = small ? 12 : 84, x0 = W / 2 - (w * 3 + gap * 2) / 2; xs = PLANS.map((_, i) => x0 + i * (w + gap)); names.forEach(([n], i) => { n.style.left = `${xs[i] + w / 2}px`; n.style.top = `${top + h + 18}px`; });
    },
    frame(c, time) {
      const t = STILL ? time : time % END, on = t < PLANS[1].from ? 0 : t < PLANS[2].from ? 1 : 2, fade = STILL ? 1 : clamp(Math.min(t / 0.4, (END - t) / 0.4)), hue = colour('claude'), low = colour('attention'), centre = (i) => xs[i] + w / 2;
      const px = STILL || on === 0 ? centre(on) : lerp(centre(on - 1), centre(on), ease((t - PLANS[on].from) / 0.7)), dx = px - W / 2, side = Math.sign(dx), bend = lerp(jobY, top, 0.5);
      // The line from the work down to the plan it uses.
      c.globalAlpha = fade; c.strokeStyle = hue; c.lineWidth = 2; c.beginPath(); c.moveTo(W / 2, jobY);
      if (Math.abs(dx) >= 2) { const r = Math.min(18, Math.abs(dx) / 2) * side; c.lineTo(W / 2, bend - 18); c.quadraticCurveTo(W / 2, bend, W / 2 + r, bend); c.lineTo(px - r, bend); c.quadraticCurveTo(px, bend, px, bend + 18); } c.lineTo(px, top); c.stroke();
      if (!STILL) for (let i = 0; i < 4; i++) {
        const across = Math.abs(dx), down = bend - jobY, d = (1 - ((t * 0.7 + i / 4) % 1)) * (top - jobY + across), [x, y] = d < down ? [W / 2, jobY + d] : d < down + across ? [W / 2 + side * (d - down), bend] : [px, bend + d - down - across];
        c.fillStyle = hue; c.beginPath(); c.arc(x, y, 4, 0, TAU); c.fill();
      }
      PLANS.forEach((p, i) => {
        const x = xs[i], active = i === on, left = level(p, i, t), r = small ? 22 : 34, surface = top + h * (1 - left), high = STILL ? 3 : active ? 4 : 1.5;
        c.save(); c.beginPath(); c.roundRect(x, top, w, h, r); c.fillStyle = ink(isDark() ? 0.045 : 0.04); c.fill(); c.clip(); c.fillStyle = active && left < 0.16 ? low : hue;
        for (const [shift, alpha] of [[0, 0.4], [1.8, 0.75]]) { c.globalAlpha = fade * alpha * (active ? 1 : 0.45); c.beginPath(); c.moveTo(x, top + h); for (let q = 0; q <= w + 6; q += 6) c.lineTo(x + q, surface + Math.sin(q * 0.035 + t * 2.1 + shift + i) * high); c.lineTo(x + w, top + h); c.closePath(); c.fill(); }
        c.restore(); c.globalAlpha = fade; c.strokeStyle = active ? hue : ink(0.14); c.lineWidth = active ? 2 : 1; c.beginPath(); c.roundRect(x + 0.5, top + 0.5, w - 1, h - 1, r); c.stroke();
        set(names[i][1], left < 0.05 ? (small ? 'Resets 14:00' : 'Used up · resets at 14:00') : `${Math.round(left * 100)}% left`); names[i][0].classList.toggle('is-on', active);
      });
      c.globalAlpha = 1; set(which, `Working on your ${PLANS[on].name} plan`); const n = Math.floor(12 + t * 4.1); set(files, small ? `${n} files` : `${n} files changed`);
    },
  });
}
