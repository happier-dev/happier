// Four top hats on a long table, and one rabbit. It goes into the hat your script stands at, and comes out of whichever you like: your
// phone, your computer, another terminal. It is the same rabbit every time, and it holds up what you see there. Press a hat.
import { mark } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run } from '../scene.js';
import { bar, box, disc, line, oval, prompt, tell } from './parts.js';

const LOGO = '<svg width="20" height="20" viewBox="0 0 90 90" aria-hidden="true"><path fill="currentColor" d="M0 15C0 6.7 6.7 0 15 0h13.4c2.3 0 3.7 1.4 3.7 3.8v19c0 7 .5 7.7 5.6 7.7h14.6c5.6 0 5.6-1.4 5.6-8.5V3.8C57.9 1.4 59.3 0 61.6 0H75c8.3 0 15 6.7 15 15v60c0 8.3-6.7 15-15 15H15C6.7 90 0 83.3 0 75Z"/><path fill="none" stroke="#1b1919" stroke-width="7.5" stroke-linecap="round" d="M22 58q23 22 46 0"/></svg>';
const row = (id, name, end) => `<span class="cx-hat__r">${mark(id, 15)}<b>${name}</b>${end}</span>`;
const PLACES = [
  { name: 'Your script', say: '<b>02:00.</b> A script starts a session, and nobody is there.', card: `<div class="cx-term">${bar('nightly.sh')}<pre>${prompt('')}<span class="cs-k">happier</span> spawn \\
  <span class="cs-s">"Fix the failing tests"</span>
<b class="cx-ok">✓</b> session created</pre></div>` },
  { name: 'Your phone', say: '<b>07:10.</b> It asks you on your phone, still in bed.', card: `<div class="cx-hat__n"><p>${LOGO}<b>Happier</b><i>7:10</i></p><strong>Fix the failing tests</strong><small>Claude wants to run <code>pnpm test</code></small><span><b>Deny</b><b data-go>Allow</b></span></div>` },
  { name: 'Your computer', say: '<b>09:00.</b> It is in My work, with everything it said.', card: `<div class="cx-hat__w"><p>My work</p>${row('claude', 'Fix the failing tests', '<i class="cx-hat__dot"></i>')}${row('codex', 'Holiday hours', '<em>42m</em>')}${row('opencode', 'Cake photos', '<em>3h</em>')}</div>` },
  { name: 'Another terminal', say: '<b>09:20.</b> Take it over with <code>happier attach</code>.', card: `<div class="cx-term">${bar('zsh — ~/shop')}<pre>${prompt('')}<span class="cs-k">happier</span> attach 8f2c
<span class="cs-d">◆ Attached to “Fix the
  failing tests”</span></pre></div>` },
];
export const html = `<div class="cx cx-hat"><canvas aria-hidden="true"></canvas>${PLACES.map((p, i) => `<div class="cx-hat__c" aria-hidden="true"${i ? '' : ' data-on'}><u></u><u></u>${p.card}</div>`).join('')}
  <div class="cx-hat__k" role="group" aria-label="Where you open the session">${PLACES.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div>
  <p class="cx-say ed-reserve"><span aria-live="polite">${PLACES[0].say}</span>${reserveHTML(PLACES.map((p) => p.say))}</p></div>`;
/** Down into one hat, up out of the next, and how long it stays. */
const DOWN = 0.28, UP = 0.62, STAY = 3;

export function mount(host) {
  const el = host.querySelector('.cx-hat'), canvas = el.querySelector('canvas'), cards = [...el.querySelectorAll('.cx-hat__c')], keys = [...el.querySelectorAll('.cx-hat__k button')], text = el.querySelector('.cx-say span');
  let W, H, k, small, xs = [], brim, high, from = 0, at = 0, since = STILL ? 2 : 1.1, extra = -2.1;
  const go = (i, mine) => { if (i === at && since > UP) { since = UP - 0.02; } else { from = at; at = i; since = STILL ? 2 : 0; } extra = mine ? 3 : 0; press(keys, i); tell(text, PLACES[i].say); };
  keys.forEach((b, i) => { b.onclick = () => { go(i, true); scene.redraw(); }; });

  /** How far the rabbit is out of a hat, 0 to a little over 1. */
  const out = (i) => (since < DOWN ? (i === from ? 1 - ease(since / DOWN) : 0) : i === at ? (since < UP ? ease((since - DOWN) / (UP - DOWN)) * 1.08 : 1 + 0.08 * Math.exp(-(since - UP) * 9) * Math.cos((since - UP) * 20)) : 0);
  function rabbit(c, x, y, v, t) {
    const lift = lerp(150, 0, v) * k, look = Math.sin(t * 0.9) * 3 * k; c.save(); c.beginPath(); c.rect(x - 190 * k, 0, 380 * k, y); c.ellipse(x, y, 66 * k, 13 * k, 0, 0, Math.PI); c.clip(); c.translate(x, y + lift - high); c.scale(k, k);
    oval(c, 0, 62, 47, 70, '#f7f3ec');
    for (const s of [-1, 1]) { c.save(); c.translate(s * 17, -22); c.rotate(s * (0.13 + Math.sin(t * 2 + s) * 0.05)); oval(c, 0, -42, 13, 44, '#f7f3ec'); oval(c, 0, -39, 6.5, 32, '#f2a9b4'); c.restore(); }
    oval(c, 0, 0, 40, 34, '#fffdf8'); for (const s of [-1, 1]) { oval(c, s * 15 + look / k, -5, 4.6, t % 3.4 < 0.12 ? 0.8 : 6.2, '#2b2431'); disc(c, s * 27, 8, 7, 'rgba(242,169,180,.5)'); line(c, [[s * 13, 9], [s * 40, 5]], 'rgba(90,70,90,.3)', 1.6); line(c, [[s * 13, 12], [s * 39, 15]], 'rgba(90,70,90,.3)', 1.6); } oval(c, 0, 6, 5, 3.6, '#e98796'); box(c, -5, 12, 4.6, 8, '#fff', 1.5); box(c, 0.4, 12, 4.6, 8, '#fff', 1.5); c.strokeStyle = 'rgba(90,70,90,.35)'; c.lineWidth = 1; c.strokeRect(-5, 12, 10, 8);
    c.restore();
  }
  const hatBack = (c, x, y, a) => { c.globalAlpha = a; oval(c, x, y, 92 * k, 20 * k, '#3b3352'); oval(c, x, y, 68 * k, 14 * k, '#0f0b16'); c.globalAlpha = 1; };
  function hatFront(c, x, y, lit, a) {
    c.globalAlpha = a; c.fillStyle = '#1a1526'; c.beginPath(); c.moveTo(x - 66 * k, y + 4 * k); c.quadraticCurveTo(x - 58 * k, y + 54 * k, x - 64 * k, y + 104 * k); c.ellipse(x, y + 104 * k, 64 * k, 11 * k, 0, Math.PI, 0, true); c.quadraticCurveTo(x + 58 * k, y + 54 * k, x + 66 * k, y + 4 * k); c.fill();
    c.fillStyle = lit ? '#f4b942' : '#8b3a5b'; c.beginPath(); c.moveTo(x - 64 * k, y + 14 * k); c.quadraticCurveTo(x, y + 34 * k, x + 64 * k, y + 14 * k); c.lineTo(x + 61 * k, y + 36 * k); c.quadraticCurveTo(x, y + 56 * k, x - 61 * k, y + 36 * k); c.fill();
    c.fillStyle = '#3b3352'; c.beginPath(); c.ellipse(x, y, 92 * k, 20 * k, 0, 0, Math.PI); c.ellipse(x, y, 68 * k, 13 * k, 0, Math.PI, 0, true); c.fill(); c.strokeStyle = 'rgba(255,255,255,.16)'; c.lineWidth = 1.6; c.beginPath(); c.ellipse(x, y + 1, 91 * k, 19.5 * k, 0, 0.15, Math.PI - 0.15); c.stroke(); c.globalAlpha = 1;
  }
  const scene = {
    el, canvas, still: 2, threshold: 0.3,
    layout(w, h, phone) {
      W = w; H = h; small = phone; k = small ? 0.5 : clamp(W / 1500, 0.8, 1); const gap = small ? W / 4 : Math.min(330, (W - 40) / 4); xs = PLACES.map((_, i) => W / 2 + (i - 1.5) * gap); brim = H - (small ? 88 : 152 * k); high = (small ? 34 : 176) * k;
      cards.forEach((card, i) => { card.style.left = small ? '50%' : `${clamp(xs[i], 150, W - 150).toFixed(1)}px`; card.style.bottom = small ? '' : `${(H - brim - 8 * k).toFixed(0)}px`; }); keys.forEach((b, i) => { b.style.left = `${xs[i].toFixed(1)}px`; b.style.top = `${(H - (small ? 14 : 22 * k)).toFixed(0)}px`; });
    },
    frame(c, t, dt) {
      since += dt; if (!STILL && since > UP + STAY + extra) go((at + 1) % 4, false);
      const T = brim + 96 * k; box(c, 0, T, W, H - T, '#7a2747'); box(c, 0, T, W, 6, '#a43c62'); for (let x = 0; x < W + 60; x += 64 * k) { c.fillStyle = '#5f1c37'; c.beginPath(); c.arc(x, T + 6, 25 * k, 0, Math.PI); c.fill(); }
      const gap = small ? W : xs[1] - xs[0], more = []; for (let q = 1; q * gap < W; q++) more.push(xs[0] - q * gap, xs[3] + q * gap); if (!small) more.filter((x) => x > -120 && x < W + 120).forEach((x) => { hatBack(c, x, brim, 0.55); hatFront(c, x, brim, false, 0.55); });
      xs.forEach((x, i) => {
        const v = out(i), shake = i === at && since > DOWN - 0.12 && since < UP ? Math.sin(since * 60) * 3 * k : 0; hatBack(c, x + shake, brim, 1); if (v > 0.01) rabbit(c, x, brim, v, t); hatFront(c, x + shake, brim, v > 0.5, 1);
        if (!small) { const card = cards[i], show = clamp(v); card.style.opacity = clamp(v * 3 - 0.6); card.style.transform = `translate(-50%, ${((1 - v) * 150 * k).toFixed(1)}px) scale(${lerp(0.35, 1, show).toFixed(3)})`; } else cards[i].style.opacity = +(i === at && since > DOWN);
      });
      // The wand taps the hat it comes out of.
      if (!small) { const v = ease(since / DOWN), x = lerp(xs[from], xs[at], v) + 128 * k, tap = since < UP + 0.1 ? Math.sin(clamp((since - DOWN + 0.1) / 0.3) * Math.PI) : 0, y = brim - (64 - tap * 44) * k, a = -0.7 - tap * 0.5; const tip = [x - Math.cos(a) * 26 * k - 16 * k * tap, y], end = [tip[0] + 118 * k * Math.cos(a), tip[1] + 118 * k * Math.sin(a)]; line(c, [tip, end], '#6a5891', 10 * k); line(c, [tip, [lerp(tip[0], end[0], 0.16), lerp(tip[1], end[1], 0.16)]], '#fff6e4', 10 * k); line(c, [[lerp(tip[0], end[0], 0.86), lerp(tip[1], end[1], 0.86)], end], '#fff6e4', 10 * k); if (since > DOWN && since < UP + 0.7) { const q = (since - DOWN) / 0.9; for (let i = 0; i < 12; i++) { const r = (30 + hash(i, 3) * 90) * k * ease(q), an = hash(i, 5) * TAU; c.globalAlpha = 1 - clamp(q); const sx = xs[at] + Math.cos(an) * r * 1.4, sy = brim - 20 * k + Math.sin(an) * r - q * 20; line(c, [[sx - 5, sy], [sx + 5, sy]], '#ffd873', 2.4); line(c, [[sx, sy - 5], [sx, sy + 5]], '#ffd873', 2.4); } c.globalAlpha = 1; } }
    },
  };
  return run(scene);
}
