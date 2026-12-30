// The pull request as a small museum. Every stop is a piece of the change in a frame, with a sign beside it; an agent holds up its flag and
// walks ahead, and the visitors follow. Press Next, a frame, or J and K.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, timeline } from '../scene.js';
import { TOUR } from './pull-request.js';
import { who } from './read.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const diff = (l) => { const c = l[0]; return `<span${c === '+' ? ' data-d="+"' : c === '-' ? ' data-d="-"' : ''}>${esc(c === '-' ? `−${l.slice(1)}` : l)}</span>`; };
const files = (s) => s.files.map((f) => f.split('/').at(-1)).join(', ');
const VISITORS = 13, STAY = 7;
const person = (i) => `<i style="--h: ${(0.86 + hash(i, 2) * 0.28).toFixed(2)}; --z: ${i % 3}"></i>`;

export const html = `<div class="mu"><div class="mu__w"><ol>${TOUR.map((s, i) => `<li><button type="button"${i ? '' : ' aria-current="step"'} aria-label="Stop ${s.k}: ${s.t}"><span class="mu__f">${s.diff.map(diff).join('')}</span></button><p><b>${s.k}</b><span>${s.t}<small>${files(s)}</small></span></p></li>`).join('')}</ol>
    <div class="mu__c" aria-hidden="true">${Array.from({ length: VISITORS }, (_, i) => person(i)).join('')}<b class="mu__g"><i></i>${who('claude')}</b></div></div>
  <p class="mu__k"><button type="button" disabled>Previous</button><span>Stop <b>A</b> of ${TOUR.length}</span><button type="button">Next</button></p>
  <p class="mu__a ed-reserve"><span>${TOUR[0].say}</span>${reserveHTML(TOUR.map((s) => s.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mu'), wall = el.querySelector('.mu__w'), track = wall.querySelector('ol'), stops = [...track.children], frames = stops.map((s) => s.firstElementChild), crowd = [...el.querySelectorAll('.mu__c > i')], guide = el.querySelector('.mu__g'), says = el.querySelector('.mu__a span'), [back, next] = el.querySelectorAll('.mu__k button'), name = el.querySelector('.mu__k b');
  let cur = 0, held = false, W = 0, pan = 0, to = 0, seen = -1; const folk = [...crowd.map((node, i) => ({ node, off: -0.44 + 0.66 * hash(i, 5), pace: 1.5 + hash(i, 7) * 1.5, x: null })), { node: guide, off: 0.4, pace: 3.4, x: null }];
  const measure = () => { W = wall.clientWidth; const wide = track.scrollWidth, s = stops[cur], mid = s.offsetLeft + s.offsetWidth / 2; to = wide <= W ? (W - wide) / 2 : clamp(W / 2 - mid, W - wide, 0); };
  const show = (i) => {
    cur = clamp(i, 0, stops.length - 1); if (cur === seen) return; seen = cur; measure();
    frames.forEach((f, k) => { if (k === cur) f.setAttribute('aria-current', 'step'); else f.removeAttribute('aria-current'); });
    says.textContent = TOUR[cur].say; name.textContent = TOUR[cur].k; back.disabled = cur === 0; next.disabled = cur === stops.length - 1;
  };
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL && !held) show(Math.floor(t / STAY) % stops.length); else if (seen < 0) show(0);
    if (wall.clientWidth !== W) { measure(); pan = to; folk.forEach((p) => { p.x = null; }); }
    pan = STILL ? to : pan + (to - pan) * (1 - Math.exp(-dt * 3)); track.style.transform = `translateX(${pan.toFixed(1)}px)`;
    const s = stops[cur], w = s.offsetWidth, mid = s.offsetLeft + w / 2 + to;
    folk.forEach((p, i) => {
      const goal = mid + p.off * w; if (p.x === null || STILL) p.x = STILL ? goal : goal - w; /* they walk in when you arrive */ const d = goal - p.x, step = Math.sign(d) * Math.min(Math.abs(d), Math.min(360, 60 + Math.abs(d) * p.pace) * dt); p.x += step;
      const hop = dt && Math.abs(step) > 0.4 ? Math.abs(Math.sin(t * 9 + i)) * 5 : 0; p.node.style.transform = `translate(${p.x.toFixed(1)}px, ${(-hop).toFixed(1)}px)`;
    });
  } });
  const go = (i) => { held = true; says.setAttribute('aria-live', 'polite'); show(i); scene.redraw(); };
  back.onclick = () => go(cur - 1); next.onclick = () => go(cur + 1); frames.forEach((f, i) => { f.onclick = () => go(i); });
  // J, K and the arrow keys walk on while something in here has the focus.
  el.addEventListener('keydown', (e) => { const d = { j: 1, J: 1, ArrowRight: 1, k: -1, K: -1, ArrowLeft: -1 }[e.key]; if (!d || e.metaKey || e.ctrlKey || e.altKey) return; e.preventDefault(); go(cur + d); });
}
