// A chameleon on a branch, from one edge of the screen to the other. It walks from chat app to chat app and takes the colours of the one it
// is in, catches the message with its tongue, and the answer stands under the question. Press an app and it goes there.
import { mark } from '../markup.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { APPS, HAPPIER, app, avatar, who } from './parts.js';

const ASKS = [
  { id: 'slack', where: '#releases', by: 'maya', time: '10:42', ask: '<em>@Happier</em> is rc.3 ready to tag?', say: 'Yes. 42 of 42 checks passed.' },
  { id: 'discord', where: '#release-0-3', by: 'rin', time: 'Today at 10:44', ask: '<em>@Happier</em> “Retrying…” for 12 s on 3G. Expected?', say: 'No, the cap is 8 s. I have a fix.' },
  { id: 'telegram', where: 'Ops on-call', by: 'omar', time: '10:51', ask: 'Is the banner timer safe on unmount?', say: 'Yes, it’s cleared. I added a test.' },
  { id: 'email', where: 'Re: Checkout hung', by: 'priya', time: '11:03', ask: 'Checkout hung for 20 s last night. Why?', say: 'The deploy held it. A fix is on a branch.' },
  { id: 'github', where: 'acme/app · PR #218', by: 'maya', name: 'mayapark', time: 'commented', ask: '<em>@happier-bot</em> CI fails on the migration check.', say: 'It runs before the seed step. Shall I move it?' },
];
const card = (a, i) => `<li class="chm__q chm__q--${a.id}"${i ? '' : ' data-on data-said'}><p class="chm__w">${app(a.id)}<b>${a.where}</b></p><b class="chm__n" aria-hidden="true">1</b>
  <p class="chm__m">${avatar(a.by)}<span><b>${a.name || who(a.by).name}<small>${a.time}</small></b><span>${a.ask}</span></span></p>
  <p class="chm__m chm__m--h">${HAPPIER}<span><b>Happier<small class="app">${a.id === 'github' ? 'bot' : 'APP'}</small></b><span>${a.say}</span></span></p></li>`;

const BODY = 'M66 150c-6-44 26-96 86-100 34-2 58 12 70 34 10 30 2 54-22 66-36 12-96 12-134 0z';
const leg = (cls, x, y, bend) => `<g class="${cls}"><path d="M${x} ${y}l${bend} 20l${-bend * 0.7} 17" fill="none" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/><path d="M${x + bend * 0.3 - 9} ${y + 42}q9-9 18 0" fill="none" stroke-width="9" stroke-linecap="round"/></g>`;
const LIZARD = `<svg viewBox="0 0 310 200" aria-hidden="true"><defs><clipPath id="chm-b"><path d="${BODY}"/></clipPath></defs>
  <g class="far">${leg('l2', 104, 136, -9)}${leg('l1', 202, 132, 10)}</g>
  <path class="b tail" d="M84 140C44 146 14 122 14 88c0-28 20-46 42-46 20 0 33 14 33 31 0 15-11 25-24 25-11 0-18-8-18-17 0-6 4-11 10-11" fill="none" stroke-width="15" stroke-linecap="round"/>
  <path class="s" d="${Array.from({ length: 9 }, (_, i) => { const x = 82 + i * 15, y = [104, 84, 70, 60, 53, 50, 50, 53, 62][i]; return `M${x - 7} ${y + 8}L${x - 3} ${y - 9}L${x + 8} ${y + 5}z`; }).join('')}"/>
  <path class="b" d="${BODY}"/><g clip-path="url(#chm-b)">${[84, 112, 140, 168, 196].map((x, i) => `<path class="s s${i}" d="M${x + 14} 34q-24 60-6 128h-13q-18-68 6-128z"/>`).join('')}<path class="u" d="M58 150c40-14 110-14 150-4v20H58z"/></g>
  <path class="b" d="M190 104c-10-28-8-58 8-84 18 2 36 12 48 26 26 4 48 22 54 42 3 10-2 17-11 19-26 10-78 16-99-3z"/><path class="s" d="M196 22c-14 26-15 54-6 80 4-28 4-52 16-79z"/>
  <path class="m" d="M299 95c-18 5-38 6-56 1" fill="none" stroke-width="2.6" stroke-linecap="round"/>
  <circle class="s" cx="246" cy="66" r="20"/><circle class="b" cx="246" cy="66" r="14.5"/><circle class="w" cx="246" cy="66" r="9.5"/><circle class="p" cx="246" cy="66" r="4.8"/>
  <g class="near">${leg('l1', 88, 140, 9)}${leg('l2', 190, 138, -9)}</g></svg>`;
const LEAF = '<svg viewBox="0 0 60 30" aria-hidden="true"><path d="M2 26C8 6 30-2 58 6 48 26 24 34 2 26z"/><path d="M4 25C20 18 36 12 54 8" fill="none"/></svg>';

export const html = `<div class="chm" data-at="slack">
  <div class="chm__t"><svg class="chm__b" viewBox="0 0 1600 40" preserveAspectRatio="none" aria-hidden="true"><path d="M-10 13Q180 4 420 14T860 12T1290 15T1610 8V24Q1400 33 1180 27T700 28T260 29T-10 27z"/></svg>
    <div class="chm__l">${[[2, -1, 24], [15, 1, 14], [24, -1, 8], [39, 1, 20], [52, -1, 16], [64, 1, 10], [78, -1, 20], [90, 1, 14], [97, -1, 8]].map(([x, up, r], i) => `<i style="--x:${x}%;--i:${i};--up:${up};--r:${r}deg">${LEAF}</i>`).join('')}</div>
    <div class="chm__c">${LIZARD}<span>${mark('claude')}</span></div><svg class="chm__g" aria-hidden="true"><path d=""/><circle r="0"/></svg></div>
  <ul>${ASKS.map(card).join('')}</ul>
  <div class="chm__k" role="group" aria-label="Where you write">${ASKS.map((a, i) => `<button type="button" aria-pressed="${!i}">${app(a.id)}<span>${APPS[a.id]}</span></button>`).join('')}</div></div>`;

/** Seconds: the walk, the tongue out and back, and how long it stays. */
const WALK = 0.95, OUT = 0.22, HIT = 0.4, BACK = 0.62, STAY = 3.1;
export function mount(host) {
  const el = host.querySelector('.chm'), cards = [...el.querySelectorAll('.chm__q')], buttons = [...el.querySelectorAll('.chm__k button')], tree = el.querySelector('.chm__t'), me = el.querySelector('.chm__c'), pupil = me.querySelector('.p'), legs = ['.near .l1', '.near .l2', '.far .l1', '.far .l2'].map((s) => me.querySelector(s)), tongue = el.querySelector('.chm__g path'), tip = el.querySelector('.chm__g circle'), leaves = el.querySelector('.chm__l');
  let at = 0, steps = 0, dir = 1, face = 1, began = -WALK, x = null, from = 0, spots = [], size = 0, high = 0, phone = false, look = null;
  const measure = () => { phone = innerWidth < 1024; const box = tree.getBoundingClientRect(); size = me.offsetWidth; high = me.offsetHeight; spots = cards.map((c) => { const r = c.getBoundingClientRect(), n = c.querySelector('.chm__n').getBoundingClientRect(); return { x: r.left - box.left + r.width / 2, nx: n.left - box.left + n.width / 2, ny: n.top - box.top + n.height / 2 }; }); };
  /** The left edge of the chameleon when its mouth is a tongue's length before the message. */
  const stand = (i, f) => clamp(spots[i].nx - f * (phone ? 96 : 128) - size * (f > 0 ? 0.955 : 0.045), 10, tree.clientWidth - size - 10);
  const show = (i) => { el.dataset.at = ASKS[i].id; press(buttons, i); cards.forEach((c, n) => c.toggleAttribute('data-on', n === i)); };
  let scene;
  const go = (i) => { if (i === at && x !== null) { began = scene.t - WALK; cards[i].removeAttribute('data-said'); return; } face = phone || i > at ? 1 : -1; from = x ?? stand(i, face); at = i; steps += 1; began = scene.t; cards[i].removeAttribute('data-said'); show(i); };
  const next = () => { if (phone ? at === 4 : at + dir > 4 || at + dir < 0) { dir = phone ? 1 : -dir; cards.forEach((c, n) => n !== at && c.removeAttribute('data-said')); } go(phone ? (at + 1) % 5 : at + dir); };
  measure();
  scene = timeline({ el, still: 0, frame(t) {
    if (!STILL && t - began > WALK + STAY) next();
    const u = t - began, w = STILL ? 1 : clamp(u / WALK), k = ease(w), v = u - WALK, moving = w < 1; if (x === null) { x = stand(at, face); if (STILL) cards.forEach((c) => c.setAttribute('data-said', '')); }
    const to = stand(at, face), gait = moving ? t * 15 : 0; x = phone ? to : from + (to - from) * k;
    leaves.style.transform = phone ? `translateX(${(-((170 * (steps - 1 + k) + 340) % 340)).toFixed(1)}px)` : ''; // on a phone it is the branch that moves
    me.style.transform = `translate(${(x + (moving ? Math.sin(gait) * 5 : 0)).toFixed(1)}px, ${(moving ? -Math.abs(Math.sin(gait)) * 2 : Math.sin(t * 1.6)).toFixed(1)}px) scaleX(${face})`;
    legs.forEach((l, i) => { l.style.transform = moving ? `rotate(${(Math.sin(gait + (i % 2) * Math.PI + (i > 1 ? 1.4 : 0)) * 17).toFixed(1)}deg)` : ''; });
    // The eye: at the message, then at you.
    const eye = [x + size * (face > 0 ? 0.79 : 0.21), high * 0.33 + me.offsetTop], aim = v > -0.3 && v < 1.4 ? [spots[at].nx, spots[at].ny] : look || [x + size * (face > 0 ? 3 : -2), eye[1] + 20], a = Math.atan2(aim[1] - eye[1], (aim[0] - eye[0]) * face);
    pupil.style.transform = `translate(${(Math.cos(a) * 4.4).toFixed(1)}px, ${(Math.sin(a) * 4.4).toFixed(1)}px)`;
    // The tongue: out to the unread message, and back with it.
    const out = STILL ? 0 : v < OUT ? 0 : v < HIT ? ease((v - OUT) / (HIT - OUT)) : v < BACK ? 1 - ease((v - HIT) / (BACK - HIT)) : 0, m = [x + size * (face > 0 ? 0.955 : 0.045), high * 0.48 + me.offsetTop];
    if (v >= HIT || STILL) cards[at].setAttribute('data-got', ''); else cards[at].removeAttribute('data-got'); if (v > BACK + 0.1 || STILL) cards[at].setAttribute('data-said', '');
    const e = [m[0] + (spots[at].nx - m[0]) * out, m[1] + (spots[at].ny - m[1]) * out]; tongue.setAttribute('d', out ? `M${m[0].toFixed(1)} ${m[1].toFixed(1)}Q${((m[0] + e[0]) / 2 + 16 * out * face).toFixed(1)} ${((m[1] + e[1]) / 2 - 26 * out).toFixed(1)} ${e[0].toFixed(1)} ${e[1].toFixed(1)}` : ''); tip.setAttribute('r', out ? (v >= HIT ? 11 : 8) : 0); tip.toggleAttribute('data-full', v >= HIT); tip.setAttribute('cx', e[0].toFixed(1)); tip.setAttribute('cy', e[1].toFixed(1));
  } });
  addEventListener('resize', () => setTimeout(() => { measure(); x = null; began = Math.min(began, scene.t - WALK); from = stand(at, face); scene.redraw(); }, 160)); document.fonts.ready.then(() => { measure(); scene.redraw(); });
  el.addEventListener('pointermove', (e) => { const b = tree.getBoundingClientRect(); look = [e.clientX - b.left, e.clientY - b.top]; }); el.addEventListener('pointerleave', () => { look = null; });
  buttons.forEach((b, i) => { b.onclick = () => { go(i); if (STILL) { x = stand(i, face); cards[i].setAttribute('data-said', ''); } scene.redraw(); }; });
}
