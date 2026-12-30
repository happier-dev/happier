// The ice after an hour of skating: circles, somebody's fall, half a heart. Then the big machine comes out, everybody makes room, and it draws one smooth
// stripe over all of it. That is Reset. Your own pointer leaves traces too, until you press the button.
import { STILL, TAU, clamp, ease, isDark, run } from '../scene.js';
import { person, robot, somebody } from '../store/parts.js';

const RESURFACER = '<svg class="ic-z" viewBox="0 0 250 170" aria-hidden="true"><path d="M8 150q-8-60 20-66h150q54 4 60 50v16z" fill="#3f7fd6"/><path d="M96 86V40q0-12 12-12h72q14 0 20 14l18 48z" fill="#fff"/><path d="M106 84V44q0-6 6-6h62q8 0 12 8l16 38z" fill="#bfe4f5"/><path d="M20 84q0-34 34-34h34v36H20z" fill="#e8f1fb"/><path d="M8 118h232v14H8z" fill="#fff"/><path d="M-4 142h36v16H-4z" fill="#22335f"/><circle cx="70" cy="146" r="22" fill="#22242c"/><circle cx="70" cy="146" r="9" fill="#c4c9d2"/><circle cx="196" cy="146" r="22" fill="#22242c"/><circle cx="196" cy="146" r="9" fill="#c4c9d2"/><path d="M226 112h14v12h-14z" fill="#ffe08a"/><circle class="ic-l" cx="146" cy="20" r="8" fill="#ffb03a"/></svg>';
const WHO = [robot('claude'), person(somebody(8), { full: true }), robot('codex'), person(somebody(3), { full: true, arm: 'up' })], SKATES = 4, H = 470;
const ADS = ['Rye &amp; Co.', 'Hot cocoa', 'Skates for hire', 'Rye &amp; Co.', 'Mind the penguin', 'Hot cocoa', 'Rye &amp; Co.', 'Skates for hire'];
const FULL = '<b>An hour of trying things.</b> Move over the ice, you leave traces, too.', CLEAN = '<b>As on the first day.</b> What you added is gone and what you hid is back, on all your devices. There is no Undo for this one, so Happier asks first.';

export const html = `<div class="ic"><div class="ic__b" aria-hidden="true">${ADS.map((x, i) => `<span data-i="${i % 4}">${x}</span>`).join('')}</div><canvas role="img" aria-label="Ice with traces of skates"></canvas>${WHO.map((w, i) => `<i class="ic-s" data-i="${i}" aria-hidden="true" style="transform:translate(${22 + i * 14}vw, ${200 + (i % 2) * 90}px)">${w}</i>`).join('')}<i class="ic-m" aria-hidden="true" style="transform:translate(76vw, 370px)">${RESURFACER}</i></div>
  <p class="ic-k"><button type="button" class="act">Reset Home</button></p><p class="sg-say ed-reserve"><span aria-live="polite">${CLEAN}</span><span class="ed-ghost" aria-hidden="true">${FULL}</span><span class="ed-ghost" aria-hidden="true">${CLEAN}</span></p>`;

/** Seconds of skating before the machine comes by itself, and what it needs for one way across. */
const T = { play: 2, way: 1.5, rest: 1.6 };
export function mount(host) {
  const el = host.querySelector('.ic'), canvas = el.querySelector('canvas'), ink = document.createElement('canvas'), g = ink.getContext('2d'), skaters = [...el.querySelectorAll('.ic-s')], machine = el.querySelector('.ic-m'), text = host.querySelector('.sg-say span');
  let W = 0, h = 0, dpr = 1, phase = 'skate', since = 0, mine = null, told = '', hold = 0, wiped = 0; const last = [];
  const tell = (x) => { if (told !== x) { told = x; text.innerHTML = x; } };
  const scratch = (a, b, x, y, w = 2) => { g.strokeStyle = isDark() ? 'rgba(205,228,255,.72)' : 'rgba(70,110,160,.6)'; g.lineWidth = w; g.lineCap = 'round'; g.beginPath(); g.moveTo(a, b); g.lineTo(x, y); g.stroke(); g.strokeStyle = isDark() ? 'rgba(205,228,255,.3)' : 'rgba(255,255,255,.9)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(a + 5, b + 2); g.lineTo(x + 5, y + 2); g.stroke(); };
  /** Where a skater is: big loops for one, a slalom, a heart, and somebody who goes straight on. */
  function at(i, t) { const m = Math.min(W * 0.42, 660), cy = h * 0.52, f = Math.min(1, W / 900);
    if (i === 0) return [W / 2 - m * 0.55 + Math.sin(t * 2.3) * 150 * f, cy + Math.sin(t * 4.6) * h * 0.2];
    if (i === 1) { const a = t * 1.5; return [W / 2 + m * 0.5 + 13 * Math.sin(a) ** 3 * 13 * f, cy - (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) * h * 0.017]; }
    if (i === 2) { const k = (t * 0.3) % 2, x = k < 1 ? k : 2 - k; return [W * (0.04 + x * 0.92), h * 0.7 + Math.sin(x * 26) * h * 0.12]; }
    const r = 30 + 90 * f * Math.abs(Math.sin(t * 0.6)); return [W / 2 + Math.cos(t * 3.4) * r, cy - h * 0.04 + Math.sin(t * 3.4) * r * 0.5]; }
  host.querySelector('.ic-k button').onclick = () => { if (STILL) { g.clearRect(0, 0, W, h); scene.redraw(); tell(CLEAN); return; } if (phase === 'drive') return; phase = 'drive'; since = 0; hold = 0; };
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointermove', (e) => { const p = pos(e); if (mine && Math.hypot(p[0] - mine[0], p[1] - mine[1]) < 160) { scratch(...mine, ...p, 2.6); if (phase === 'skate') hold = 2.5; } mine = p; }); canvas.addEventListener('pointerleave', () => { mine = null; });
  function draw(c, t) {
    const dark = isDark(); c.save(); c.fillStyle = dark ? '#28405e' : '#dcedf8'; c.fillRect(0, 0, W, h); c.fillStyle = dark ? 'rgba(255,255,255,.045)' : 'rgba(255,255,255,.65)'; for (let i = 0; i < 9; i++) { const x = ((i * 0.13 + 0.02) % 1) * W; c.beginPath(); c.moveTo(x, 0); c.lineTo(x + 70, 0); c.lineTo(x - 50, h); c.lineTo(x - 150, h); c.fill(); }
    c.strokeStyle = dark ? 'rgba(226,90,100,.7)' : 'rgba(214,67,80,.6)'; c.lineWidth = 7; c.beginPath(); c.moveTo(W / 2, 0); c.lineTo(W / 2, h); c.stroke(); c.lineWidth = 4; c.beginPath(); c.ellipse(W / 2, h * 0.5, Math.min(170, W * 0.3), h * 0.27, 0, 0, TAU); c.stroke(); c.restore();
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(ink, 0, 0); c.restore(); if (wiped > 0) { c.fillStyle = `rgba(255,255,255,${(dark ? 0.1 : 0.42) * clamp(1 - (phase === 'rest' ? since / T.rest : 0))})`; c.fillRect(0, 0, Math.min(W, wiped), h); }
  }
  const scene = {
    el, canvas, still: 0,
    layout(w, hh, phone, r) { W = w; h = hh; dpr = r; ink.width = Math.round(w * r); ink.height = Math.round(hh * r); g.setTransform(r, 0, 0, r, 0, 0); last.length = 0; for (let i = 0; i < SKATES; i++) { let p = at(i, -2.6); for (let t = -2.6; t < 0; t += 0.03) { const q = at(i, t); scratch(...p, ...q); p = q; } } if (STILL) { g.clearRect(0, 0, W, h); skaters.forEach((s, i) => { const [x, y] = at(i, 0.8 + i); s.style.transform = `translate(${x}px, ${y}px)`; }); machine.style.transform = `translate(${W * 0.72}px, ${h * 0.86}px)`; } },
    frame(c, t, dt) {
      if (!STILL) {
        since += dt; hold = Math.max(0, hold - dt); if (phase === 'skate') { tell(FULL); if (since > T.play && !hold) { phase = 'drive'; since = 0; } }
        const across = (W + 560) / W, x = phase === 'drive' ? -280 + (since / T.way) * W * across : -400; if (phase === 'drive') { const back = Math.max(0, x - 40); g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, back * dpr, ink.height); g.restore(); wiped = back; if (since > T.way) { phase = 'rest'; since = 0; tell(CLEAN); } }
        if (phase === 'rest' && since > T.rest) { phase = 'skate'; since = 0; wiped = 0; last.length = 0; }
        machine.style.transform = `translate(${x.toFixed(1)}px, ${(h * 0.9 + Math.sin(t * 30)).toFixed(1)}px)`;
        skaters.forEach((s, i) => { let [px, py] = at(i, t); const flee = phase === 'skate' ? 0 : phase === 'drive' ? ease(since / 0.35) : 1 - ease((since - T.rest + 0.4) / 0.4); const lean = ((px - (s.x ?? px)) / Math.max(dt, 0.008)) * 0.035; if (phase === 'skate') { if (last[i]) scratch(...last[i], px, py); last[i] = [px, py]; } else last[i] = null; s.x = px; py += (34 - py) * flee; s.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) rotate(${clamp(lean, -17, 17).toFixed(1)}deg)`; s.style.zIndex = flee > 0.5 ? 1 : 2 + i; });
      }
      draw(c, t);
    },
  };
  run(scene); if (STILL) tell(CLEAN);
}
