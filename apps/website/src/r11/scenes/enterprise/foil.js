// The quiz page of a children's magazine, as a wall as wide as the screen: red scribble, and only the red foil shows what is written below it.
// Whoever holds the foil reads the session. The Home keeps the wall and hangs it straight, and to it, it is a pattern. The computer that runs the
// agent reads the part it works on. What is under the scribble isn't drawn until a foil is over it, so there is nothing to make out without one.
import { STILL, hash, press, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { keys, robot, say, tell, wear } from './parts.js';

const LINES = [
  ['Maya', 'Northstar asks if they can pay once a year.'], ['Claude Code', 'Yes. I’ve added it to the checkout, with the discount you agreed on.'],
  ['Jules', 'Twelve per cent, or fifteen?'], ['Claude Code', 'Twelve. Fifteen is only for customers who renew.'], ['Maya', 'Good. Put it online on Monday.'],
];
const WHO = ['You and your team', 'The Home', 'The computer that works on it'];
const SAYS = [
  '<b>Everybody you gave it to reads it.</b> The keys are on your devices, and they open it there.',
  '<b>The Home keeps it and hands it on. It can’t read it.</b> It still knows who belongs to which Team, and which rules hold.',
  '<b>The computer reads what is sent to it.</b> It has to: the agent works there. You choose which one it is.',
];
const BROOM = '<path d="M108 40v172" stroke="#8a5a34" stroke-width="6" stroke-linecap="round"/><path d="M94 206h28l7 32H87z" fill="#e0b04a"/>', CAP = '<path d="M37 41c0-26 46-26 46 0z" fill="#3a5a86"/><path d="M34 41h42c10 0 12 7 2 7H36c-5 0-6-7-2-7z" fill="#2b4568"/>';
export const html = `<div class="en en-fo" data-n="0"><div class="en-fo__w"><canvas aria-hidden="true"></canvas>
    ${['team', 'machine'].map((id, i) => `<div class="en-fo__f" data-foil="${id}"${i ? '' : ' data-on'}><div class="en-fo__t"><div>${LINES.map(([name, text]) => `<p><b>${name}</b><span>${text}</span></p>`).join('')}</div></div></div>`).join('')}</div>
  <div class="en-fo__g" aria-hidden="true"><i data-w="0">${person('maya', { full: true, arm: 'up' })}</i><i data-w="0">${person('jules', { full: true, arm: 'up' })}</i><i data-w="1">${wear(person({ ...somebody(4), hair: 'bald', cloth: '#6b7a90' }, { full: true, arm: 'hold' }), BROOM + CAP)}<p class="en-bub">Nice pattern.</p></i><i data-w="2">${robot('claude', { up: true })}</i></div>
  ${keys('Who looks at it', WHO, 0)}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-fo'), wall = el.querySelector('.en-fo__w'), canvas = el.querySelector('canvas'), foils = [...el.querySelectorAll('.en-fo__f')], sheets = foils.map((f) => f.querySelector('.en-fo__t > div')), buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span');
  let n = 0, held = false, since = 0, w = 0, h = 0, hand = null, now = null;
  /** Scribble in the shape of writing: loops along lines, in reds and a little blue, drawn once. */
  const paint = () => {
    const r = wall.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1), c = canvas.getContext('2d'); w = r.width; h = r.height; canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); c.setTransform(d, 0, 0, d, 0, 0); c.lineCap = 'round';
    for (let pass = 0; pass < 3; pass++) for (let y = 4 + pass * 9, j = 0; y < h + 20; y += 27, j++) for (let x = -20 + pass * 13, i = 0; x < w + 20; i++) {
      const s = hash(i + j * 97, pass + 1), size = 12 + s * 17; c.strokeStyle = ['#ef5d50', '#f58a6e', '#e84a62', '#f7a08a', '#5f9fd6'][Math.floor(hash(i * 3 + j, pass + 7) * 4.6)]; c.lineWidth = 2.6 + s * 1.8; c.beginPath(); c.moveTo(x, y);
      c.bezierCurveTo(x + size * (s * 1.6 - 0.3), y - size * 1.2, x + size * 1.3, y + size * (0.9 - s), x + size * 0.7, y + size * 0.5); c.bezierCurveTo(x - size * 0.2, y + size * 1.1, x + size * s, y - size * 0.7, x + size * 1.1, y - size * 0.1); c.stroke(); x += size * 0.86;
    }
  };
  /** The foil is moved; what lies under it stays where it is on the wall. */
  const place = (i, x, y) => { const f = foils[i], fw = f.offsetWidth, fh = f.offsetHeight; const X = Math.max(8, Math.min(w - fw - 8, x - fw / 2)), Y = Math.max(14, Math.min(h - fh - 74, y - fh / 2)); f.style.transform = `translate(${X.toFixed(1)}px, ${Y.toFixed(1)}px)`; sheets[i].style.transform = `translate(${(w / 2 - X).toFixed(1)}px, ${(-Y).toFixed(1)}px)`; };
  const pick = (i, t) => { n = i; since = t; el.dataset.n = i; press(buttons, i); foils.forEach((f, k) => f.toggleAttribute('data-on', (k === 0 && i === 0) || (k === 1 && i === 2))); tell(told, SAYS[i]); };
  const scene = timeline({ el, still: 1, frame(t, dt) {
    if (!STILL && !held && t - since > 5) pick((n + 1) % 3, t);
    const wide = Math.min(w, 1100), auto = [w / 2 + Math.sin(t * 0.9 - 1.2) * wide * 0.045, h * 0.42 + Math.sin(t * 0.8 - 0.9) * h * 0.13], to = hand && n === 0 ? hand : STILL ? [w / 2, h * 0.42] : auto; now ??= to; const k = STILL ? 1 : Math.min(1, dt * 7); now = [now[0] + (to[0] - now[0]) * k, now[1] + (to[1] - now[1]) * k];
    place(0, now[0], now[1]); place(1, w / 2 + (w > 900 ? 60 : 0), h * 0.34 + (STILL ? 0 : Math.sin(t * 1.3) * 5));
  } });
  wall.addEventListener('pointermove', (e) => { if (n !== 0) return; held = true; const r = wall.getBoundingClientRect(); hand = [e.clientX - r.left, e.clientY - r.top]; if (STILL) scene.redraw(); });
  wall.addEventListener('pointerleave', () => { hand = null; });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i, scene.t); scene.redraw(); }; });
  let timer = 0; addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => { paint(); scene.redraw(); }, 120); }); paint(); scene.redraw();
}
