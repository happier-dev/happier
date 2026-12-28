// A crowd of eyes, from one edge of the screen to the other, all on your phone. Choose how much the Lock Screen may say; with nothing to
// read, they lose interest.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, hash, isDark, press, run } from '../scene.js';
import { GL_MODES, glanceHTML } from './os.js';

const first = glanceHTML('preview'), note = (m) => `<b>${m.label}.</b> ${m.note.slice(m.label.length + 2).replace(/^./, (x) => x.toUpperCase())}`;
const FIG = [
  ['banner', 'Lock Screen', 'The question is the title, with Deny and Allow once. Its Session’s name sits on the small line above.'],
  ['island', 'Dynamic Island', 'The agent’s mark and how long it has waited. The amber dot means it needs you; press the island to open it.'],
  ['widget', 'Sessions widget', 'The Session that needs you, then the next ones, each ending in its work’s shape. It follows your Home Screen’s light or dark look.'],
];
const inside = (k, s) => (k === 'island' ? `<div class="gl-di" data-open><button type="button" class="gl-di__c" aria-expanded="true" aria-label="Dynamic Island: press to open and close it">${s.compact}</button><div class="gl-di__x">${s.island}</div></div>` : s[k]);

export const html = `<div class="gn"><canvas class="gn__c" aria-hidden="true"></canvas>
  <div class="gn__m"><p id="gn-l">What your lock screen may show</p><div class="ed-seg" role="group" aria-labelledby="gn-l">${GL_MODES.map((m) => `<button type="button" aria-pressed="${m.id === 'preview'}" data-mode="${m.id}">${m.label}</button>`).join('')}</div></div>
  <div class="gn__f">${FIG.map(([k, name, text]) => `<figure><div class="gn__s os" data-slot="${k}">${inside(k, first)}</div><figcaption><b>${name}</b>${text}</figcaption></figure>`).join('')}</div>
  <p class="gn__n ed-reserve"><span aria-live="polite" data-note>${note(GL_MODES[2])}</span>${reserveHTML(GL_MODES.map(note))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.gn'), canvas = el.querySelector('canvas'), modes = [...el.querySelectorAll('[data-mode]')], says = el.querySelector('[data-note]'), slot = (k) => el.querySelector(`[data-slot="${k}"]`);
  let mode = 'preview', open = true, look = null, eyes = [], W = 0, H = 0, care = 1, answered = 0;
  const paint = () => { const s = glanceHTML(mode); for (const [k] of FIG) slot(k).innerHTML = inside(k, s); island(); };
  const island = () => { const di = el.querySelector('.gl-di'); di.toggleAttribute('data-open', open); di.firstElementChild.setAttribute('aria-expanded', String(open)); };
  modes.forEach((b, i) => { b.onclick = () => { mode = b.dataset.mode; press(modes, i); says.innerHTML = note(GL_MODES[i]); paint(); scene.redraw(); }; });
  el.querySelector('.gn__f').addEventListener('click', (e) => {
    if (e.target.closest('.gl-di__c')) { open = !open; island(); return; }
    const b = e.target.closest('[data-do]'); if (!b) return;
    const row = b.parentElement, was = ++answered; row.innerHTML = `<span class="gl-ok" role="status">${b.dataset.do === 'yes' ? 'Allowed. Claude runs it.' : 'Denied. Claude carries on without it.'}</span>`; setTimeout(() => { if (was === answered) paint(); }, 2600);
  });
  host.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); look = { x: e.clientX - r.left, y: e.clientY - r.top }; }); host.addEventListener('pointerleave', () => { look = null; });
  const scene = {
    el, canvas, threshold: 0.1, still: 2,
    layout(w, h, small) {
      W = w; H = h; eyes = [];
      const gap = small ? 58 : 92; for (let row = 0; row < 2; row++) for (let i = -1; i < w / gap + 1; i++) { const n = row * 97 + i; eyes.push({ n, x: (i + 0.5 + row * 0.5) * gap + (hash(n, 1) - 0.5) * gap * 0.22, y: h * (row ? 0.7 : 0.32) + (hash(n, 2) - 0.5) * 12, r: (small ? 9 : 13) + hash(n, 3) * (small ? 3 : 5), px: 0, py: 0 }); }
    },
    frame(c, t, dt) {
      const wants = mode === 'preview' ? 1 : mode === 'title' ? 0.62 : 0; care += (wants - care) * (STILL ? 1 : 1 - Math.exp(-dt * 5));
      const white = isDark() ? '#f4f0e8' : '#fffdf8', ring = isDark() ? 'rgba(0,0,0,0)' : 'rgba(40,30,20,.34)';
      for (const e of eyes) {
        // Somebody interested looks at the phone (or at your pointer); the others look around, or nod off.
        const keen = hash(e.n, 9) < care + 0.02, wander = Math.floor(t / 2.6 + hash(e.n, 5) * 9), tx = keen ? (look ? look.x : W / 2 + (hash(wander, 3) - 0.5) * W * 0.3) : e.x + (hash(e.n, wander) - 0.5) * 400, ty = keen ? (look ? look.y : H + 150) : e.y + (hash(e.n, wander + 40) - 0.8) * 160;
        const blink = (t * (0.8 + hash(e.n, 6) * 0.5) + hash(e.n, 7) * 6) % 5, lid = clamp(blink < 0.18 && !STILL ? Math.abs(blink - 0.09) / 0.09 : 1, 0.08), open2 = (keen ? 1 : 0.46) * lid, a = Math.atan2(ty - e.y, tx - e.x), follow = STILL ? 1 : 1 - Math.exp(-dt * 9);
        e.px += (Math.cos(a) * 0.42 - e.px) * follow; e.py += (Math.sin(a) * 0.42 - e.py) * follow; e.o = e.o === undefined ? open2 : e.o + (open2 - e.o) * (lid < 1 ? 1 : STILL ? 1 : 1 - Math.exp(-dt * 8));
        for (const side of [-1.12, 1.12]) {
          const x = e.x + side * e.r; c.save(); c.beginPath(); c.ellipse(x, e.y, e.r, e.r * 1.16 * e.o, 0, 0, TAU); c.fillStyle = white; c.fill(); c.strokeStyle = ring; c.lineWidth = 1.4; c.stroke(); c.clip();
          c.fillStyle = '#1b1713'; c.beginPath(); c.arc(x + e.px * e.r, e.y + e.py * e.r, e.r * 0.5, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,255,255,.9)'; c.beginPath(); c.arc(x + e.px * e.r - e.r * 0.16, e.y + e.py * e.r - e.r * 0.18, e.r * 0.13, 0, TAU); c.fill(); c.restore();
        }
      }
    },
  };
  run(scene);
}
