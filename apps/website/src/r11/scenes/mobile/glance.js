// A crowd of eyes, from one edge of the screen to the other, all round your phone and all reading along. Choose how much the Lock Screen may say; with nothing to
// read, they lose interest.
import { reserveHTML } from '../../engines/reserve.js';
import { facts } from '../markup.js';
import { STILL, TAU, clamp, hash, isDark, press, run } from '../scene.js';
import { GL_MODES, glanceHTML } from './os.js';

const first = glanceHTML('preview'), note = (m) => `<b>${m.label}.</b> ${m.note.slice(m.label.length + 2).replace(/^./, (x) => x.toUpperCase())}`;
/** The top of a phone on the table: the Dynamic Island, which opens when you press it, and the Lock Screen under it. */
const screen = (s) => `<div class="gl-di"><button type="button" class="gl-di__c" aria-expanded="false" aria-label="Dynamic Island: press to open and close it">${s.compact}</button><div class="gl-di__x">${s.island}</div></div><b class="gn__t" aria-hidden="true">9:41</b><div class="gn__s">${s.banner}</div>`;

export const html = `<div class="gn"><div class="gn__a"><canvas class="gn__c" aria-hidden="true"></canvas><div class="gn__ph"><div class="gn__f os">${screen(first)}</div></div></div>
  <div class="ed-seg" role="group" aria-label="What your lock screen may show">${GL_MODES.map((m) => `<button type="button" aria-pressed="${m.id === 'preview'}" data-mode="${m.id}">${m.label}</button>`).join('')}</div>
  <p class="gn__n ed-reserve"><span aria-live="polite" data-note>${note(GL_MODES[2])}</span>${reserveHTML(GL_MODES.map(note))}</p>
  ${facts([['Lock Screen', 'The question is the title, with Deny and Allow once. Its Session’s name sits on the small line above.'], ['Dynamic Island', 'The agent’s mark and how long it has waited. The amber dot means it needs you; press the island to open it.'], ['Sessions widget', 'The Session that needs you, then the next ones, each ending in its work’s shape. It follows your Home Screen’s light or dark look.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.gn'), canvas = el.querySelector('canvas'), modes = [...el.querySelectorAll('[data-mode]')], says = el.querySelector('[data-note]'), face = el.querySelector('.gn__f'), phone = el.querySelector('.gn__ph');
  let mode = 'preview', open = false, look = null, eyes = [], W = 0, H = 0, care = 1, answered = 0;
  const paint = () => { face.innerHTML = screen(glanceHTML(mode)); island(); };
  const island = () => { const di = el.querySelector('.gl-di'); di.toggleAttribute('data-open', open); di.firstElementChild.setAttribute('aria-expanded', String(open)); };
  modes.forEach((b, i) => { b.onclick = () => { mode = b.dataset.mode; press(modes, i); says.innerHTML = note(GL_MODES[i]); paint(); scene.redraw(); }; });
  face.addEventListener('click', (e) => {
    if (e.target.closest('.gl-di__c')) { open = !open; island(); return; }
    const b = e.target.closest('[data-do]'); if (!b) return;
    const row = b.parentElement, was = ++answered; row.innerHTML = `<span class="gl-ok" role="status">${b.dataset.do === 'yes' ? 'Allowed. Claude runs it.' : 'Denied. Claude carries on without it.'}</span>`; setTimeout(() => { if (was === answered) paint(); }, 2600);
  });
  host.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); look = { x: e.clientX - r.left, y: e.clientY - r.top }; }); host.addEventListener('pointerleave', () => { look = null; });
  const scene = {
    el, canvas, threshold: 0.1, still: 2,
    layout(w, h, small) {
      W = w; H = h; eyes = [];
      const a = canvas.getBoundingClientRect(), b = phone.getBoundingClientRect(), gap = small ? 58 : 92, rows = small ? 6 : 5, near = small ? 24 : 46, l = b.left - a.left - near, r = b.right - a.left + near, top = b.top - a.top - near;
      for (let row = 0; row < rows; row++) for (let i = -1; i < w / gap + 1; i++) { const n = row * 97 + i, x = (i + 0.5 + (row % 2) * 0.5) * gap + (hash(n, 1) - 0.5) * gap * 0.22, y = ((row + 0.5) / rows) * h + (hash(n, 2) - 0.5) * 14; if (x > l && x < r && y > top) continue; eyes.push({ n, x, y, r: (small ? 9 : 13) + hash(n, 3) * (small ? 3 : 5), px: 0, py: 0 }); }
    },
    frame(c, t, dt) {
      const wants = mode === 'preview' ? 1 : mode === 'title' ? 0.62 : 0; care += (wants - care) * (STILL ? 1 : 1 - Math.exp(-dt * 5));
      const white = isDark() ? '#f4f0e8' : '#fffdf8', ring = isDark() ? 'rgba(0,0,0,0)' : 'rgba(40,30,20,.34)';
      for (const e of eyes) {
        // Somebody interested looks at the phone (or at your pointer); the others look around, or nod off.
        const keen = hash(e.n, 9) < care + 0.02, wander = Math.floor(t / 2.6 + hash(e.n, 5) * 9), tx = keen ? (look ? look.x : W / 2 + (hash(wander, 3) - 0.5) * 200) : e.x + (hash(e.n, wander) - 0.5) * 400, ty = keen ? (look ? look.y : H * 0.62) : e.y + (hash(e.n, wander + 40) - 0.8) * 160;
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
