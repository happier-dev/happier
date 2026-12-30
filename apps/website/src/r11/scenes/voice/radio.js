// The kitchen in the morning, and a radio that reads the news about your work. The needle goes to what needs you first, then to what
// failed, then to what is ready. Press a station to hear it.
import { STILL, TAU, ease, hash, lerp, press, run, typed } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';

const NEWS = [
  { name: 'Needs you', n: 1, at: 17, say: 'Good morning, Maya. One thing needs you: Review #2481 wants to run the end-to-end tests on Studio.' },
  { name: 'Failed', n: 1, at: 50, say: 'One thing failed in the night: Nightly release stopped at Publish.' },
  { name: 'Ready', n: 2, at: 83, say: 'And two are ready for you: Relay retry and Fix settings modal. That’s all, enjoy your coffee.' },
];
/** Seconds: the needle travels, the news is read, a breath. */
const TUNE = 0.35, READ = 4.2, LAP = 6.4;
const THINGS = {
  clock: '<svg viewBox="0 0 80 84"><circle cx="22" cy="14" r="10" fill="#c9604a"/><circle cx="58" cy="14" r="10" fill="#c9604a"/><path d="M20 76l-7 8M60 76l7 8" stroke="#8d4030" stroke-width="6" stroke-linecap="round"/><circle cx="40" cy="46" r="34" fill="#d96c53"/><circle cx="40" cy="46" r="26" fill="#fbf4e6"/><path d="M40 46V29M40 46l-9 13" stroke="#2a2622" stroke-width="4" stroke-linecap="round"/></svg>',
  plant: '<svg viewBox="0 0 96 130"><path d="M48 86C44 56 26 44 8 40c2 22 16 38 40 46zM48 84c2-34 18-50 40-56-1 28-14 46-40 56zM48 80C38 54 40 26 50 6c12 22 12 50-2 74z" fill="#5f9a68"/><path d="M48 80C42 56 44 30 50 6c-2 26-3 50-2 74z" fill="#4a8053"/><path d="M24 84h48l-6 46H30z" fill="#c98a5e"/><path d="M20 80h56v10H20z" fill="#b5764b"/></svg>',
  mug: '<svg viewBox="0 0 84 64"><path d="M58 16h8a14 14 0 0 1 0 28h-8" fill="none" stroke="#e9e2d4" stroke-width="8"/><path d="M8 6h52v46a10 10 0 0 1-10 10H18A10 10 0 0 1 8 52z" fill="#f3ecdf"/><path d="M8 24h52v10H8z" fill="#7a9cc9"/></svg>',
  bread: '<svg viewBox="0 0 170 74"><path d="M0 64h170v10H0z" fill="#9b6b43"/><path d="M20 62C6 58 8 30 30 24c30-14 84-14 108 0 20 8 22 34 6 38z" fill="#d2873f"/><path d="M24 40c8-16 100-20 122-2-16-10-100-10-122 2z" fill="#e8a75c"/><path d="M50 26l12 18M80 22l12 18M110 24l12 18" stroke="#f6d3a0" stroke-width="7" stroke-linecap="round"/></svg>',
  milk: '<svg viewBox="0 0 50 112"><path d="M14 0h22v8H14z" fill="#7a9cc9"/><path d="M15 8h20v20c0 8 11 12 11 26v48a10 10 0 0 1-10 10H14a10 10 0 0 1-10-10V54c0-14 11-18 11-26z" fill="#dfe6ea"/><path d="M4 62h42v40a10 10 0 0 1-10 10H14a10 10 0 0 1-10-10z" fill="#fff"/></svg>',
  jam: '<svg viewBox="0 0 60 62"><path d="M8 0h44v13H8z" fill="#e9e2d4"/><path d="M6 13h48v39a10 10 0 0 1-10 10H16A10 10 0 0 1 6 52z" fill="#a83a4e"/><path d="M14 26h32v20H14z" fill="#fbf4e6"/></svg>',
  toaster: '<svg viewBox="0 0 130 92"><path d="M34 26V8q0-8 8-8h42q8 0 8 8v18z" fill="#d9a062"/><path d="M40 26V11q0-5 5-5h36q5 0 5 5v15z" fill="#eec389"/><path d="M8 84V42q0-20 20-20h70q20 0 20 20v42z" fill="#8fa8b5"/><path d="M8 84V60h110v24z" fill="#7b95a3"/><path d="M118 44h10v9h-10z" fill="#2a2622"/><path d="M16 84h14v8H16zM96 84h14v8H96z" fill="#2a2622"/></svg>',
  paper: '<svg viewBox="0 0 150 40"><path d="M4 26h140v14H4z" fill="#cfc8bb"/><path d="M0 12h146v14H0z" fill="#e4ddd0"/><path d="M6 0h138v12H6z" fill="#f4eee2"/><path d="M16 5h60M84 5h44" stroke="#8d877d" stroke-width="2.4"/></svg>',
};
/** What stands on the sill, by its distance from the radio, in px. */
const SILL = [['paper', -1010], ['plant', -830], ['toaster', -690], ['clock', -545], ['mug', 470], ['bread', 585], ['milk', 790], ['jam', 865], ['plant', 985]];

const holes = Array.from({ length: 11 * 9 }, (_, i) => [(i % 11) - 5, Math.floor(i / 11) - 4]).filter(([x, y]) => (x / 5.6) ** 2 + (y / 4.6) ** 2 <= 1);
export const html = `<div class="vra"><canvas aria-hidden="true"></canvas><div class="vra__s">${SILL.map(([id, x]) => `<i data-thing="${id}" style="--x:${x}px">${THINGS[id].replace('<svg ', '<svg aria-hidden="true" ')}</i>`).join('')}
    <div class="vra__r"><i class="vra__a"></i><svg class="vra__g" viewBox="-90 -78 180 156" aria-hidden="true"><ellipse rx="88" ry="76"/>${holes.map(([x, y]) => `<circle cx="${x * 14.4}" cy="${y * 15.4}" r="3.6"/>`).join('')}</svg>
      <div class="vra__d"><div class="vra__k" role="group" aria-label="The news about your work">${NEWS.map((s, i) => `<button type="button" style="--at:${s.at}%" aria-pressed="${!i}">${s.name}<b>${s.n}</b></button>`).join('')}</div><i class="vra__m"></i><i class="vra__n" style="--at:${NEWS[0].at}%"></i></div><p><i></i><b>Happier</b><i></i></p></div></div>
  <p class="vra__t ed-reserve"><span>${NEWS[0].say}</span>${reserveHTML(NEWS.map((s) => s.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.vra'), canvas = el.querySelector('canvas'), grille = el.querySelector('.vra__g'), dots = [...grille.querySelectorAll('circle')], needle = el.querySelector('.vra__n'), knobs = [...el.querySelectorAll('.vra__r > p i')], says = el.querySelector('.vra__t span'), buttons = [...el.querySelectorAll('button')], mug = el.querySelector('[data-thing="mug"]');
  let cur = 0, start = 0, now = 0, x = STILL ? NEWS[0].at : NEWS.at(-1).at, /* the needle runs to the first station */ mid = [0, 0], cup = null, sun = '', beat = 0;
  const go = (i, t = now) => { cur = i; start = t; press(buttons, i); if (STILL) { x = NEWS[i].at; } };
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w) { const box = canvas.getBoundingClientRect(), r = grille.getBoundingClientRect(), m = mug.getBoundingClientRect(); mid = [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2]; cup = m.width && m.right < w ? [m.left - box.left + m.width * 0.4, m.top - box.top] : null; sun = getComputedStyle(el).getPropertyValue('--said').trim(); },
    frame(c, t, dt) {
      now = t; if (!STILL && t - start > LAP) go((cur + 1) % NEWS.length, t);
      const u = STILL ? READ : t - start, s = NEWS[cur], reading = !STILL && u > TUNE && u < TUNE + READ, loud = reading ? 0.45 + 0.55 * Math.abs(Math.sin(t * 7.3) * Math.sin(t * 2.9)) : 0;
      x = STILL ? s.at : lerp(x, s.at, 1 - Math.exp(-dt * 6)); needle.style.setProperty('--at', `${x.toFixed(2)}%`); knobs[1].style.transform = `rotate(${(x * 3.4 - 160).toFixed(1)}deg)`; typed(says, s.say, STILL ? 1 : (u - TUNE) / READ);
      // The grille moves in small jumps, as a loudspeaker does; that is also a quarter of the work.
      if (beat++ % 4 === 0) dots.forEach((d, i) => { const r = 3.6 + (loud ? 1.7 * loud * Math.abs(Math.sin(t * 9 + hash(i) * TAU)) : 0); if (Math.abs((d.r0 || 3.6) - r) > 0.2) { d.r0 = r; d.setAttribute('r', r.toFixed(1)); } });
      // What it says fills the room: rings that run out to both edges of the screen.
      const W = canvas.clientWidth, far = Math.max(mid[0], W - mid[0]); c.lineWidth = 1.6; c.strokeStyle = sun;
      for (let i = 0; i < 9; i++) { const k = STILL ? (i + 1) / 9 : (t * 0.16 + i / 9) % 1, r = 110 + k * far; c.globalAlpha = (STILL ? 0.22 : 0.05 + 0.34 * (reading ? 1 : 0.15)) * (1 - k) ** 1.3; for (const s2 of [-1, 1]) { c.beginPath(); c.arc(mid[0], mid[1], r, (s2 > 0 ? 0 : Math.PI) - 0.42, (s2 > 0 ? 0 : Math.PI) + 0.42); c.stroke(); } }
      if (cup) { c.lineWidth = 3; c.lineCap = 'round'; for (let i = 0; i < 3; i++) { c.globalAlpha = 0.2; c.beginPath(); for (let y = 0; y <= 34; y += 3) { const px = cup[0] + (i - 1) * 11 + Math.sin(y * 0.16 + (STILL ? 0 : t * 1.8) + i) * 4 * ease(y / 20); c[y ? 'lineTo' : 'moveTo'](px, cup[1] - 6 - y); } c.stroke(); } }
      c.globalAlpha = 1;
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
