// The machine that feeds the cat while you are at work, for a shared account. It fills one bowl for each person, once a day, and no more. When
// a bowl is empty, only that one waits; the others go on eating. Press a bowl for a second helping.
import { STILL, clamp, ease, hash, isDark, run } from '../scene.js';
import { box, disc, keysHTML, line, logos, oval, patience, plate, poly, robot, sayHTML, speak, words } from '../providers/parts.js';

const EATERS = [{ who: 'Maya', by: 'claude', used: 21.4, most: 25 }, { who: 'Sam', by: 'opencode', used: 13.1, most: 15 }, { who: 'Priya', by: 'claude', used: 6.8, most: 15 }], SPANS = [['Daily', 'at midnight UTC'], ['Weekly', 'next week'], ['Monthly', 'next month']];
const money = (v) => `$${v.toFixed(2)}`, EAT = 'Everybody has a bowl of their own.', SAY = [...EATERS.flatMap((e) => SPANS.map(([, at]) => `<b>${e.who}’s bowl is empty.</b> It fills again ${at}. Everybody else goes on.`)), ...EATERS.map((e) => `<b>A second helping for ${e.who}.</b> You raised the limit, and the next request goes through.`), `<b>${EAT}</b> By requests, by tokens or by cost.`, '<b>Full again.</b> A new day, a new portion.'];
export const html = `<div class="us-f"><canvas aria-hidden="true"></canvas><div class="us-f__n" role="group" aria-label="Limits for each person">${EATERS.map((e) => `<button type="button"><b>${e.who}</b><span><i>${money(e.used)}</i> of <u>$${e.most}</u></span></button>`).join('')}</div>${keysHTML('How often the bowls are filled', SPANS.map((s) => s[0]), 0, 'us-keys')}${sayHTML(SAY, SAY.length - 2, 'mp-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.us-f'), canvas = el.querySelector('canvas'), tags = [...el.querySelectorAll('.us-f__n button')], keys = [...el.querySelectorAll('.us-keys button')], text = el.querySelector('p span'), quiet = patience(5);
  let W, H, k, small, faces, back, floor, span = 0, full = 0, bowls = EATERS.map((e, i) => ({ ...e, top: e.most, i, told: false, pour: 9 }));
  const fill = () => { bowls.forEach((b) => { Object.assign(b, { used: 0, most: b.top, told: false, pour: b.i * -0.12 }); }); full = 0; speak(text, SAY.at(-1)); };
  keys.forEach((b, i) => { b.onclick = () => { span = i; keys.forEach((q, j) => q.setAttribute('aria-pressed', String(j === i))); quiet.wait(text); if (!STILL) fill(); }; });
  tags.forEach((b, i) => { b.onclick = () => { const q = bowls[i]; q.most += 5; q.told = false; q.pour = 0; speak(text, SAY[9 + i]); quiet.wait(text); scene.redraw(); }; });
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#43356b' : '#d9cdf3'); c.fillStyle = night ? 'rgba(255,255,255,.04)' : 'rgba(255,255,255,.34)'; for (let y = 0, r = 0; y < floor; y += 44, r++) for (let x = (r % 2) * 44; x < W; x += 88) { c.save(); c.translate(x + 22, y + 22); c.rotate(Math.PI / 4); c.fillRect(-7, -7, 14, 14); c.restore(); }
    box(c, 0, floor - 14 * k, W, 14 * k, night ? '#5a4a88' : '#f4effd'); box(c, 0, floor, W, H - floor, night ? '#2c2149' : '#c0afe7'); for (let x = 0; x < W; x += 120 * k) box(c, x, floor, 3, H - floor, 'rgba(0,0,0,.1)');
    // One long hopper for everybody, and a spout over every bowl.
    const l = bowls[0].x - (small ? 56 : 170) * k, r = bowls[2].x + (small ? 56 : 170) * k; box(c, l, 12 * k, r - l, 74 * k, '#f4efe4', 20 * k); box(c, l + 12 * k, 22 * k, r - l - 24 * k, 44 * k, '#c9e4ef', 12 * k); c.save(); c.beginPath(); c.roundRect(l + 12 * k, 22 * k, r - l - 24 * k, 44 * k, 12 * k); c.clip(); for (let i = 0; i < (r - l) / (5.4 * k); i++) disc(c, l + 12 * k + hash(i, 1) * (r - l - 24 * k), (40 + hash(i, 2) * 26) * k, 6 * k, ['#c98a45', '#b5763a', '#d99c58'][i % 3]); c.restore(); const t = small ? 'Team key' : 'Acme · Anthropic team key'; box(c, W / 2 - (small ? 56 : 128) * k, 29 * k, (small ? 112 : 256) * k, 30 * k, '#2f3a4d', 9 * k); words(c, t, W / 2, 44.5 * k, 15.5 * k, '#fff', { weight: 500 });
    bowls.forEach((b) => { poly(c, [[b.x - 30 * k, 84 * k], [b.x + 30 * k, 84 * k], [b.x + 19 * k, 122 * k], [b.x - 19 * k, 122 * k]], '#e6dfce'); });
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.76 : clamp(W / 1700, 0.8, 1.02); floor = H - 84; const room = small ? W / 3 : Math.min(430 * k, W / 3.3); bowls.forEach((b, i) => { b.x = W / 2 + (i - 1) * room; }); faces = await logos(50 * dpr); back = plate(W, H, dpr, build); tags.forEach((b, i) => Object.assign(b.style, { left: `${bowls[i].x - (small ? 60 : 100)}px`, top: `${floor - 60 * k}px`, height: `${60 * k + 78}px` })); },
    frame(c, t, dt) {
      const calm = quiet.over(dt); c.drawImage(back, 0, 0, W, H); if (!STILL) { bowls.forEach((b) => { b.pour += dt; if (b.pour > 0.9) b.used = Math.min(b.most, b.used + dt * [1.9, 1.35, 1.1][b.i]); if (b.used >= b.most && !b.told) { b.told = true; speak(text, SAY[b.i * 3 + span]); } }); if (bowls.some((b) => b.used >= b.most)) full += dt; if (full > 6.4 && calm) fill(); }
      bowls.forEach((b, i) => {
        const x = b.x, y = floor + 2 * k, left = 1 - b.used / b.most, empty = b.used >= b.most, side = small ? 0 : 108 * k, chew = empty ? 0 : Math.abs(Math.sin(t * 6 + i * 2)), rx = x - side, ry = small ? floor - 26 * k : floor + 8 * k, s = (small ? 92 : 156) * k;
        robot(c, b.by, rx, ry, s, faces, { lean: small ? 0 : empty ? Math.sin(t * 2.4 + i) * 0.05 : 0.16 + chew * 0.09, legs: !small, arms: empty && !small ? [[rx - 40 * k, ry - 30 * k], [rx + 58 * k, ry - (44 + Math.abs(Math.sin(t * 8)) * 16) * k]] : null });
        // The pellets, falling and in the bowl.
        if (b.pour >= 0 && b.pour < 0.95) for (let q = 0; q < 16; q++) { const f = clamp((b.pour - q * 0.03) / 0.42); if (f > 0 && f < 1) disc(c, x + (hash(q, i) - 0.5) * 34 * k, 122 * k + (y - 150 * k) * f * f, 6 * k, ['#c98a45', '#b5763a', '#d99c58'][q % 3]); }
        const heap = clamp(left * ease((b.pour + 0.1) / 0.8)); for (let q = 0; q < Math.round(heap * 26); q++) { const row = Math.floor(q / 9), at = (q % 9) - 4; disc(c, x + (at * 11 + (row % 2) * 5) * k * (1 - row * 0.12), y - (50 + row * 9 - Math.abs(at) * 0.6) * k, 7.4 * k, ['#c98a45', '#b5763a', '#d99c58'][q % 3]); }
        const hue = ['#e0694b', '#3f9b8f', '#5a6fd0'][i]; poly(c, [[x - 66 * k, y - 48 * k], [x + 66 * k, y - 48 * k], [x + 80 * k, y], [x - 80 * k, y]], hue); box(c, x - 70 * k, y - 54 * k, 140 * k, 12 * k, 'rgba(255,255,255,.28)', 6 * k); box(c, x - 56 * k, y - 24 * k, 112 * k, 9 * k, 'rgba(0,0,0,.22)', 5); box(c, x - 56 * k, y - 24 * k, 112 * k * clamp(b.used / b.most), 9 * k, empty ? '#ffd873' : '#fff', 5);
        if (empty && !small) for (const d of [0, 1]) { const q = (t * 1.1 + d * 0.5) % 1; line(c, [[x - (70 + q * 12) * k, y - (70 + q * 12) * k], [x - (80 + q * 14) * k, y - (80 + q * 14) * k]], `rgba(255,255,255,${(1 - q).toFixed(2)})`, 3 * k); }
        const n = money(b.used), node = tags[i].querySelector('i'), m = tags[i].querySelector('u'); if (node.textContent !== n) node.textContent = n; const top = `$${b.most}`; if (m.textContent !== top) m.textContent = top; tags[i].toggleAttribute('data-out', empty);
      });
      // Clock over the machine's end: it runs to the next filling.
      if (!small) { const qx = bowls[2].x + 300 * k, qy = 78 * k, r = 44 * k, a = -clamp(1 - full / 6.4) * 1.9; if (qx + r < W - 10) { disc(c, qx, qy, r, '#fffaf0'); c.strokeStyle = '#2f3a4d'; c.lineWidth = 5 * k; c.beginPath(); c.arc(qx, qy, r, 0, 7); c.stroke(); line(c, [[qx, qy], [qx, qy - 27 * k]], '#2f3a4d', 5 * k); line(c, [[qx, qy], [qx + Math.sin(a) * 32 * k, qy - Math.cos(a) * 32 * k]], '#e0523f', 3.4 * k); disc(c, qx, qy, 4 * k, '#2f3a4d'); } }
    },
  };
  return run(scene);
}
