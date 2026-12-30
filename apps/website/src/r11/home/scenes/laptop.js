// The lid closes as you scroll. The session lifts out, settles on another computer and keeps counting.
import { RAMP, RAMP_FONT, rampFace } from '../../engines/intro-field.js';
import { PROVIDERS } from '../../engines/machine-providers.js';
import { MARKS } from '../../engines/marks-r11.js';
import { head, mark } from '../../scenes/markup.js';
import { STILL, TAU, bitmap, clamp, colour, ease, hash, ink, lerp, run, set } from '../../scenes/scene.js';

const TESTS = 64;

export const html = ({ id, more }) => `<div class="lp"><canvas class="sc__c" aria-hidden="true"></canvas>${head({ id, more, h2: 'Close your laptop. It keeps going.', p: 'Hand a running session to your server, a sandbox or the cloud. Same conversation, same files.' })}
  <div class="lp__s card"><header>${mark('claude')}<b>Fix the slow checkout</b><em>On your laptop</em></header><div class="lp__b"><i></i></div><p>Running tests · 18 of ${TESTS}</p></div>
  <div class="lap" aria-hidden="true"><div class="lap__deck"><i></i></div><div class="lap__lid"><div class="lap__in"><div class="lap__scr"><span></span><span></span><span></span></div></div><div class="lap__out"></div></div></div>
  <div class="note card" aria-hidden="true"><small>Now</small><b>Checkout is fast again</b><span>880 ms → 320 ms. Ready for you.</span></div></div>`;

export function mount(el) {
  // Everywhere a session can run, one logo each (the ones that are pictures stay out: a canvas can't colour them).
  const places = PROVIDERS.filter((p, i, all) => !MARKS[p.mark].src && all.findIndex((x) => x.mark === p.mark) === i);
  const pin = el.querySelector('.lp'), canvas = el.querySelector('canvas'), session = el.querySelector('.lp__s'), where = session.querySelector('em'), bar = session.querySelector('.lp__b i'), say = session.querySelector('p');
  const lid = el.querySelector('.lap__lid'), screen = el.querySelector('.lap__scr'), lap = el.querySelector('.lap'), note = el.querySelector('.note');
  let W, H, small, size, dock, points = [], images = [], k = 0, ran = 0;
  const scrolled = () => { const r = el.getBoundingClientRect(); return clamp(-r.top / Math.max(1, r.height - innerHeight)); };
  function stars(c, n, t, a) {
    c.font = `500 13px "${RAMP_FONT}", monospace`; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (let i = 0; i < n; i++) { const wave = STILL ? 0.7 : 0.5 + 0.5 * Math.sin(t * (0.3 + hash(i, 4) * 0.7) + hash(i, 5) * TAU); c.fillStyle = ink(a * (0.1 + 0.32 * hash(i, 3) * wave)); c.fillText(RAMP[Math.floor(hash(i, 6) * RAMP.length)], hash(i, 1) * W, hash(i, 2) * H * 0.8); }
  }
  return run({
    el, canvas, still: 6, threshold: 0.01,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; size = small ? 20 : 26; const words = el.querySelector('.sc__h'), top = words.offsetTop + words.offsetHeight; dock = [W / 2, top + (small ? 150 : 128)];
      points = places.map((p, i) => {
        const side = i % 2 ? 1 : -1, j = Math.floor(i / 2), low = j >= 4 && j < 8, u = (j % 4) / 3;
        if (small) return { x: W / 2 + side * lerp(26, W / 2 - 18, (j % 5 + 0.5) / 5), y: top + (j < 5 ? 34 : 250) };
        return { x: W / 2 + side * lerp(low ? 330 : 285, Math.min(W / 2 - 50, low ? 640 : 600), u), y: dock[1] - 60 + Math.floor(j / 4) * 74 + 30 * u ** 2 };
      });
      images = await Promise.all([...places.map((p) => bitmap(p.mark, size * dpr, colour('codex'))), rampFace()]);
    },
    frame(c, t, dt) {
      k = STILL ? 0.75 : lerp(k, scrolled(), 1 - Math.exp(-dt * 9));
      const close = ease((k - 0.12) / 0.4), lift = ease((k - 0.2) / 0.38), night = ease((k - 0.15) / 0.45), ring = ease((k - 0.3) / 0.3), done = ease((k - 0.82) / 0.12);
      el.style.setProperty('--night', night.toFixed(3)); lid.style.transform = `rotateX(${(8 - 116 * close).toFixed(2)}deg)`; screen.style.opacity = 1 - close * 0.8;
      ran = STILL ? 29 : Math.min(TESTS, ran + dt * (lift > 0.95 ? 2.2 : 0.9)); const n = k > 0.84 ? TESTS : Math.min(TESTS - 3, Math.floor(18 + ran));
      bar.style.width = `${(n / TESTS) * 100}%`; set(say, n >= TESTS ? `All ${TESTS} tests pass` : `Running tests · ${n} of ${TESTS}`); set(where, lift < 0.5 ? 'On your laptop' : 'On your server');
      const a = lap.getBoundingClientRect(), b = pin.getBoundingClientRect(), from = a.top - b.top + a.height * 0.36, y = lerp(from, dock[1], lift);
      session.style.transform = `translate(-50%, -50%) translate(${dock[0].toFixed(1)}px, ${y.toFixed(1)}px) scale(${lerp(small ? 0.8 : 0.92, 1, lift).toFixed(3)})`;
      note.style.opacity = done; note.style.transform = `translate(-50%, ${(1 - done) * 24}px)`;
      stars(c, small ? 46 : 120, t, night);
      points.forEach((p, i) => { c.globalAlpha = lerp(0.12, 0.72, ring) * (0.8 + 0.2 * Math.sin(t * 0.8 + i)); c.drawImage(images[i], p.x - size / 2, p.y - size / 2 + (STILL ? 0 : Math.sin(t * 0.5 + i * 1.7) * 3), size, size); });
      if (lift > 0.02 && lift < 0.98) { c.fillStyle = colour('claude'); for (let i = 0; i < 9; i++) { const u = (i + 0.5) / 9; c.globalAlpha = 0.5 * Math.sin(Math.PI * lift) * u; c.beginPath(); c.arc(W / 2, lerp(from, y + 60, u), 2, 0, TAU); c.fill(); } }
      c.globalAlpha = 1;
    },
  });
}
