// A cable car over the mountains at dusk, from one edge of the screen to the other. Every summit is a computer with its agent, and one
// rope joins them all. A yellow cabin takes your note up to one of them and comes back with the answer. Press a summit to send it there.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, lerp, set, timeline } from '../scene.js';

/** `x` is a share of the width, `y` the height of the summit in px; the phone is where you are, down in the valley. */
const STOPS = [
  { name: 'Your phone', sub: 'You', x: 0.09, y: 348 },
  { name: 'MacBook Pro', sub: 'Claude Code leads', id: 'claude', x: 0.36, y: 214, ask: 'Check reconnect too', back: 'Reconnect works' },
  { name: 'build-01', sub: 'Antigravity, accessibility review', id: 'antigravity', x: 0.615, y: 262, ask: 'Can you tab through it?', back: 'Every field, in order' },
  { name: 'Mac Studio', sub: 'Codex, auth review', id: 'codex', x: 0.87, y: 186, ask: 'Check the return path', back: 'No blocking findings' },
];
const H = 470, HANG = 62, APART = 30;
const PEAKS = [[0, 366], ...STOPS.flatMap((s, i) => [[s.x * 1000 - 24, s.y + 6], [s.x * 1000 + 24, s.y + 6], ...(STOPS[i + 1] ? [[(s.x + STOPS[i + 1].x) * 500, Math.max(s.y, STOPS[i + 1].y) + 66]] : [])]), [1000, 280]];
/** The rope between two summits, with the sag its weight gives it. */
function rope(x) {
  const next = STOPS.findIndex((s) => x < s.x), k = next < 0 ? STOPS.length - 2 : Math.max(0, next - 1), a = STOPS[k], b = STOPS[k + 1], u = (x - a.x) / (b.x - a.x);
  return u > 1 ? b.y - HANG - (u - 1) * 40 : lerp(a.y, b.y, u) - HANG + 4 * u * (1 - u) * 26;
}
const line = (down) => Array.from({ length: 92 }, (_, i) => `${i ? 'L' : 'M'}${i * 10 + 90} ${(rope((i + 9) / 100) + down).toFixed(1)}`).join('');
const range = (pts) => `M${pts.map((p) => p.map((n) => +n.toFixed(1)).join(' ')).join('L')}L1000 ${H}L0 ${H}Z`;
const FAR = [[0, 252], [70, 166], [130, 226], [215, 78], [300, 214], [370, 156], [455, 236], [520, 112], [600, 204], [700, 62], [790, 206], [850, 136], [930, 222], [1000, 146]];
const HUT = '<svg viewBox="0 0 92 66" aria-hidden="true"><path d="M-34 72C-30 58 122 58 126 72C110 80 96 70 78 78C62 84 54 72 40 78C22 84 14 72 0 77C-14 82-30 80-34 72Z" fill="#dfe8f4"/><path d="M14 30h64v36H14z" fill="#f3e3c8"/><path d="M4 32 46 8l42 24-4 6-38-21L8 38z" fill="#b5492b"/><path d="M38 44h16v22H38z" fill="#6b4630"/><path d="M20 42h12v10H20zM60 42h12v10H60z" fill="#ffd27a"/></svg>';
const PHONE = '<svg viewBox="0 0 40 66" aria-hidden="true"><rect x="5" y="2" width="30" height="62" rx="7" fill="#10192a"/><rect x="8" y="5.500" width="24" height="55" rx="4.500" fill="#ffd27a"/><path d="M12 14h13M12 20h16M12 26h9" stroke="#10192a" stroke-width="2.400" stroke-linecap="round"/><rect x="12" y="36" width="16" height="9" rx="3" fill="#10192a"/></svg>';
const cabin = (id, mine = '') => `<i class="rpw__c${mine}" data-e="${id}"><s></s><b>${id ? mark(id) : ''}</b></i>`;
const SAYS = { out: (s) => `Your note is on its way to ${s.name}. The others carry on.`, back: (s) => `The answer from ${s.name} is back in your thread, marked with who sent it.` };
const RIDERS = ['codex', 'claude', 'antigravity', 'claude', 'codex', 'claude', 'antigravity'];

export const html = `<div class="rpw"><svg class="rpw__v" viewBox="0 0 1000 ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="rpw__far" d="${range(FAR)}"/><path class="rpw__near" d="${range(PEAKS)}"/><path class="rpw__r" d="${line(0)}"/><path class="rpw__r" d="${line(APART)}"/></svg>
  <div class="rpw__t" aria-hidden="true">${RIDERS.map((id) => cabin(id)).join('')}${cabin('', ' rpw__c--mine')}<p class="rpw__n"><span>${STOPS[3].back}</span></p></div>
  ${STOPS.map((s, i) => { const inside = `${i ? HUT : PHONE}<b>${s.name}</b><span>${s.sub}</span>`; return i ? `<button type="button" class="rpw__s" data-i="${i}" style="--x:${s.x};--y:${s.y}px" aria-pressed="${i === 3}">${inside}</button>` : `<div class="rpw__s rpw__s--you" style="--x:${s.x};--y:${s.y}px">${inside}</div>`; }).join('')}</div>
  <p class="rpw__l ed-reserve"><span aria-live="polite">${SAYS.back(STOPS[3])}</span>${reserveHTML(STOPS.slice(1).flatMap((s) => [SAYS.out(s), SAYS.back(s)]))}</p>`;

export function mount(host) {
  const el = host.querySelector('.rpw'), riders = [...el.querySelectorAll('.rpw__c:not(.rpw__c--mine)')], mine = el.querySelector('.rpw__c--mine'), note = el.querySelector('.rpw__n'), words = note.firstElementChild, keys = [...el.querySelectorAll('button')], says = host.querySelector('.rpw__l span');
  let to = 3, held = false, trip = STILL ? 1.55 : 0, rest = 0, slow = 1;
  const send = (i) => { to = i; trip = STILL ? 1.55 : 0; rest = 0; keys.forEach((k) => k.setAttribute('aria-pressed', String(+k.dataset.i === i))); };
  /** `s` runs 0 to 1 on the way out and 1 to 2 on the way home, between two places on the rope. */
  const place = (c, s, a, b, t, i) => { const home = s > 1, x = lerp(a, b, home ? 2 - s : s), W = el.clientWidth, y = rope(x) + (home ? APART : 0); c.style.transform = `translate(${(x * W).toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(Math.sin(t * 1.7 + i * 2) * 2.6).toFixed(2)}deg)`; c.style.opacity = clamp((x - a - 0.03) * 30); return [x * W, y]; };
  const scene = timeline({ el, still: 9, frame(t, dt) {
    riders.forEach((c, i) => place(c, ((t * 0.034 + (i * 2) / riders.length + 0.13) % 2), STOPS[0].x, 1.05, t, i));
    const stop = STOPS[to], far = stop.x - STOPS[0].x;
    if (!STILL) { const near = Math.min(Math.abs(trip - 1), trip, 2 - trip); slow = trip > 0.97 && trip < 1.03 ? 0.13 : clamp(0.25 + near * 5, 0, 1); if (trip < 2) trip = Math.min(2, trip + (dt * slow * 0.2) / Math.max(0.35, far)); else if ((rest += dt) > 2.6) send(held ? to : (to % 3) + 1); }
    const [x, y] = place(mine, Math.min(trip, 1.9999), STOPS[0].x, stop.x, t, 9), home = trip > 1, half = note.offsetWidth / 2 + 10; mine.style.opacity = 1;
    set(words, home ? stop.back : stop.ask); set(says, home ? SAYS.back(stop) : SAYS.out(stop)); note.style.transform = `translate(${clamp(x, half, el.clientWidth - half).toFixed(1)}px, ${(y - 50 - (home ? APART : 0)).toFixed(1)}px) translateX(-50%)`;
  } });
  keys.forEach((k) => { k.onclick = () => { held = true; send(+k.dataset.i); scene.redraw(); }; });
  return scene;
}
