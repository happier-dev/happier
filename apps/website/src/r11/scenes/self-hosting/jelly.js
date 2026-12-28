// A backup is a mould. The jelly on the plate is your Home; the cat pushes it off the table, as cats do. Press Restore, or wait: the mould
// comes down on the plate, goes up again, and there it stands, wobbling, exactly as it was.
import { STILL, TAU, clamp, ease, hash, outExpo, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';

/** The shape both of them have: a house 200 wide and 170 tall, standing on y = 0. */
const HOUSE = 'M-86 0V-84H-104L0-168 40-136V-160H64V-116L104-84H86V0z';
const JELLY = `<svg class="sh-jel__j" viewBox="-130 -190 260 200" aria-hidden="true"><g class="sh-jel__wob"><path d="${HOUSE}" fill="var(--j)"/><path d="M-86-84H86V-70H-86z" fill="var(--j2)" opacity=".5"/><path d="M-60-54h34v34h-34zM26-54h34v34H26z" fill="var(--j2)" opacity=".62"/><path d="M-74-10c-4-30-2-50 0-64M-84-96L-8-156" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".5" fill="none"/><circle cx="8" cy="-104" r="5" fill="#fff" opacity=".34"/><circle cx="-14" cy="-32" r="4" fill="#fff" opacity=".3"/><circle cx="70" cy="-20" r="5" fill="#fff" opacity=".26"/><circle cx="0" cy="-172" r="9" fill="#e23b3b"/><path d="M1-180c2-10 8-14 14-15" stroke="#4b7a3a" stroke-width="3" fill="none"/></g></svg>`;
const MOULD = `<svg class="sh-jel__m" viewBox="-130 -190 260 200" aria-hidden="true"><path d="M-98 0V-74H-128L0-184 34-156V-174H74V-124L128-74H98V0z" fill="#d08a4e"/><path d="M-98 0V-74H-128L0-184 14-172-92-78-78-74V0z" fill="#f0b47c" opacity=".7"/><path d="M-60 0v-60M-30 0v-60M0 0v-60M30 0v-60M60 0v-60" stroke="#9b5b2b" stroke-width="4" opacity=".55"/><path d="M-108 0h216" stroke="#9b5b2b" stroke-width="10" stroke-linecap="round"/></svg>`;
const CAT = `<svg class="sh-jel__c" viewBox="0 0 260 230" aria-hidden="true"><path class="sh-jel__tail" d="M60 196C6 200-6 140 26 116" fill="none" stroke="#e39a4b" stroke-width="18" stroke-linecap="round"/><path class="sh-jel__paw" d="M64 180c50-4 110-8 164-4" fill="none" stroke="#e39a4b" stroke-width="24" stroke-linecap="round"/><path d="M52 226c-10-70 20-126 74-126s76 50 70 126z" fill="#e39a4b"/><path d="M98 226c-4-44 6-74 28-74s34 30 30 74z" fill="#fbe7cd"/><path d="M62 160c10 4 20 4 28 0M58 184c10 4 22 4 30 0" stroke="#b9702a" stroke-width="7" stroke-linecap="round" fill="none"/>
  <g class="sh-jel__head"><path d="M84 38l2-34 30 22M172 38l-2-34-30 22" fill="#e39a4b"/><path d="M92 28l2-14 12 10M164 28l-2-14-12 10" fill="#f3b8a0"/><ellipse cx="128" cy="66" rx="52" ry="44" fill="#e39a4b"/><path d="M128 22v18M112 24l4 14M144 24l-4 14" stroke="#b9702a" stroke-width="6" stroke-linecap="round"/><ellipse cx="128" cy="86" rx="26" ry="18" fill="#fbe7cd"/><g class="sh-jel__eyes"><ellipse cx="108" cy="62" rx="9" ry="10" fill="#fff"/><ellipse cx="150" cy="62" rx="9" ry="10" fill="#fff"/><g class="sh-jel__pup"><circle cx="110" cy="62" r="5.4" fill="#1e1a18"/><circle cx="152" cy="62" r="5.4" fill="#1e1a18"/></g></g><path d="M123 78h10l-5 6z" fill="#c9605a"/><path d="M128 84c0 8-10 9-13 4M128 84c0 8 10 9 13 4" fill="none" stroke="#7b4720" stroke-width="2.6" stroke-linecap="round"/><path d="M80 80l-24-4M80 88l-24 4M176 80l24-4M176 88l24 4" stroke="#fbe7cd" stroke-width="2.4" stroke-linecap="round"/></g></svg>`;

const SAYS = { safe: '<code>happier home backup</code> keeps the shape: database, files, settings and keys.', gone: 'Well. That was your Home.', back: '<code>happier home restore</code> The same Home again, and nothing was lost.' };
export const html = `<div class="sh sh-jel" data-s="safe"><div class="sh-jel__s"><div class="sh-jel__floor" aria-hidden="true"></div><div class="sh-jel__table" aria-hidden="true"></div><div class="sh-jel__w"><i class="sh-jel__shelf">Your backup</i>${CAT}<div class="sh-jel__p" aria-hidden="true"></div>${JELLY}${MOULD}<svg class="sh-jel__drops" viewBox="-300 -200 600 400" aria-hidden="true">${Array.from({ length: 9 }, () => '<ellipse rx="1" ry="1" fill="var(--j)"/>').join('')}</svg></div></div>
  <button type="button" class="sh-go"><span class="ed-reserve"><span>Restore it</span>${reserveHTML(['Push it off', 'Restore it'])}</span></button><p class="sh-say ed-reserve"><span aria-live="polite">${SAYS.safe}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

/** Where the plate is and where the table ends, in px from the middle; and the mould on its shelf: x, y, size. */
const PLATE = 40, SHELF = [520, -100, 1];
export function mount(host) {
  const el = host.querySelector('.sh-jel'), jelly = el.querySelector('.sh-jel__j'), wob = el.querySelector('.sh-jel__wob'), mould = el.querySelector('.sh-jel__m'), cat = el.querySelector('.sh-jel__c'), plate = el.querySelector('.sh-jel__p'), drops = [...el.querySelectorAll('ellipse')].slice(-9), button = el.querySelector('.sh-go'), label = button.querySelector('.ed-reserve > span'), say = el.querySelector('.sh-say span');
  let state = 'safe', since = STILL ? -99 : 0, now = 0, kick = STILL ? -99 : 0, held = false;
  const go = (s, t = now) => { state = s; since = t; el.dataset.s = s; if (say.innerHTML !== SAYS[s]) say.innerHTML = SAYS[s]; set(label, s === 'gone' ? 'Restore it' : 'Push it off'); };
  go('safe', since);
  const scene = timeline({ el, frame(t) {
    now = t; let u = t - since; const EDGE = innerWidth < 820 ? 230 : 330;
    if (!STILL && u > (state === 'gone' ? (held ? 7 : 2.4) : state === 'safe' ? 1.3 : held ? 9 : 4.2)) { go(state === 'gone' ? 'back' : 'gone', t); u = 0; }
    // The push: the paw goes out, the plate slides to the edge, and the jelly goes over it.
    const push = state === 'gone' ? (STILL ? 1 : clamp((u - 0.35) / 0.5)) : 0, slide = push * push, fall = state === 'gone' ? (STILL ? 1 : clamp((u - 0.85) / 0.55)) : 0;
    const x = PLATE + slide * (EDGE - PLATE - 40) + fall * 150, y = fall * fall * 330, turn = fall * 74; const gone = state === 'gone' && fall >= 1;
    // The mould: down onto the plate, a pat, and up again.
    const down = state === 'back' ? (STILL ? 0 : u < 0.55 ? ease(u / 0.55) : u < 0.95 ? 1 : 1 - ease((u - 0.95) / 0.6)) : 0, made = state === 'back' && (STILL || u > 0.55); if (made && kick < since) kick = since + 0.9;
    const w = t - kick, amp = STILL ? 0 : Math.exp(-Math.max(0, w) * 1.5) * 7 + 0.7, sway = Math.sin(t * 15) * amp, bob = 1 + Math.sin(t * 15 + 1.2) * amp * 0.006, lean = state === 'gone' && fall === 0 ? -Math.sin(push * Math.PI) * 14 : 0;
    jelly.style.opacity = gone || (state === 'back' && !made) ? 0 : 1; jelly.style.transform = `translate(${(state === 'gone' ? x : PLATE).toFixed(1)}px, ${(state === 'gone' ? y : 0).toFixed(1)}px) rotate(${(state === 'gone' ? turn : 0).toFixed(1)}deg)`;
    wob.style.transform = `skewX(${(sway + lean).toFixed(2)}deg) scaleY(${bob.toFixed(3)})`;
    plate.style.transform = `translateX(${(state === 'gone' ? PLATE + slide * (EDGE - PLATE - 96) : state === 'back' && !STILL ? EDGE - 96 + (PLATE - EDGE + 96) * ease(u / 0.4) : PLATE).toFixed(1)}px)`;
    const over = Math.sin(down * Math.PI) * -46, [sx, sy, ss] = innerWidth < 820 ? [216, -150, 0.6] : SHELF; mould.style.transform = `translate(${(sx + (PLATE - sx) * down).toFixed(1)}px, ${(sy * (1 - down) + over).toFixed(1)}px) scale(${(ss + (1 - ss) * down).toFixed(3)})`;
    cat.style.setProperty('--paw', (state === 'gone' ? Math.sin(clamp(u / 1.1) * Math.PI) : 0).toFixed(2)); cat.style.setProperty('--look', `${state === 'gone' ? 3 : state === 'back' && u < 1.4 ? 1 : 2}px`);
    // What is left of it, on the floor beside the table.
    drops.forEach((d, i) => { const k = state === 'gone' ? (STILL ? 1 : clamp((u - 1.36) / 0.4)) : 0, a = hash(i, 3) * TAU, r = 30 + hash(i, 1) * 78; d.setAttribute('transform', `translate(${(EDGE - 134 + Math.cos(a) * r * outExpo(k) * 1.1).toFixed(1)} ${(-10 - Math.sin(k * Math.PI) * (26 + hash(i, 2) * 70) + Math.abs(Math.sin(a)) * 12).toFixed(1)}) scale(${(k ? 7 + hash(i, 4) * 15 : 0).toFixed(1)} ${(k ? 4 + hash(i, 5) * 7 : 0).toFixed(1)})`); });
  } });
  button.onclick = () => { held = true; go(state === 'gone' ? 'back' : 'gone'); if (STILL) scene.redraw(); };
}
