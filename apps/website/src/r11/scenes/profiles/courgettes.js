// August, and the courgettes don't stop. What you share stands at your garden gate, everybody may take one, the crate is never empty, and the whole
// street walks by with one under the arm. The house behind it stays shut: who takes a courgette hasn't been in your kitchen.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { actor, guest, heads, keys, on, quote, range, rig, say, stage, tell, words } from '../community/parts.js';

const H = 510, TABLE = 372;
/** What stands on the table, in the order it is put there: [name, kind, how many liked it]. The first three are out already. */
const THINGS = [['Monday report', 'Workflow', 12], ['Rainy day', 'Theme', 31], ['Night desk', 'Bot', 8], ['Bug squad', 'Crew', 5], ['Kind and short', 'Prompt', 19]], OUT = 3, GAP = 176;
const courgette = (k = 1, r = 0) => `<g transform="rotate(${r}) scale(${k})"><path d="M-46 4q-8-20 16-22 30-8 62-2 18 4 14 18-4 14-24 14-34 4-54 0-10-2-14-8z" fill="#3f8a45"/><path d="M-34-6q34-8 70-2M-34 4q34 0 66 0" stroke="#7fbf6a" stroke-width="3.500" fill="none" stroke-linecap="round"/><path d="M44-6l18-6 2 12-18 4z" fill="#a8c96a"/></g>`;
const crate = ([name, kind, likes], i) => `<g class="cg-c" data-i="${i}"><g class="cg-pile">${[[-40, -44, -12], [30, -46, 8], [-6, -58, -4], [-34, -66, 14], [28, -70, -10], [0, -84, 6]].map(([x, y, r]) => `<g transform="translate(${x} ${y})">${courgette(0.86, r)}</g>`).join('')}</g><path d="M-80-42H80V4H-80z" fill="#d9a45f"/><path d="M-80-28H80M-80-12H80" stroke="#b67f3e" stroke-width="4"/><g transform="translate(0 44)"><rect x="-80" y="-30" width="160" height="58" rx="7" fill="#fffaf0"/>${words(0, -10, name, { size: 16, weight: 700, fill: '#23301f' })}${words(-30, 15, kind, { size: 14, fill: '#4c5a46' })}<path d="M26 17c-7-5-9-10-5-13 3-2 5 0 5 2 0-2 3-4 6-2 3 3 1 8-6 13z" fill="#d8443a"/><g class="cg-n">${words(50, 15, likes, { size: 14, weight: 600, fill: '#23301f' })}</g></g></g>`;
const YOU = { hair: 'curls', tint: 4, skin: 0, cloth: '#e8a13a' };
const HOUSE = `<path d="M-1300-40h2600v400h-2600z" fill="var(--sky)"/><path d="M-1300 250q300-60 700-20t700-10 700 10 500-10v160h-2600z" fill="var(--far)"/><g transform="translate(0 316)"><path d="M-330 0v-190h660V0z" fill="var(--wall)"/><path d="M-372-182L-270-300h540L372-182z" fill="var(--roof)"/>${[-210, 210].map((x) => `<g transform="translate(${x} -92)"><path d="M-62-52H62v98H-62z" fill="#fff"/><path d="M-54-44H54v82H-54z" fill="var(--in)"/><path d="M-54-44H0v82h-54zM0-44h54v82H0z" fill="var(--curtain)"/><path d="M-40-44v82M-22-44v82M22-44v82M40-44v82M0-44v82" stroke="var(--fold)" stroke-width="4"/></g>`).join('')}</g>
  <g transform="translate(0 316)"><path d="M-44 0v-128h88V0z" fill="var(--roof)"/><circle cx="28" cy="-62" r="5" fill="#fff"/><path d="M170-290v-52h48v66z" fill="var(--roof)"/></g><path d="M-1300 310h2600v220h-2600z" fill="var(--lawn)"/>${range(54, (i) => { const x = -1290 + i * 48; return Math.abs(x) < 470 ? '' : `<path d="M${x - 15} 420V318l15-16 15 16v102z" fill="var(--fence)"/>`; }).join('')}<path d="M-1300 340h830v13h-830zM470 340h830v13H470zM-1300 386h830v13h-830zM470 386h830v13H470z" fill="var(--rail)"/><path d="M-1300 432h2600v100h-2600z" fill="var(--path)"/><path d="M-1300 428h2600v8h-2600z" fill="var(--kerb)"/>`;
/** The neighbours on their way, each with what he took: [who, where he starts, how fast, size]. */
const WALKERS = [[9, -1000, 74, 1.02], [30, -260, 66, 1.05], [7, 520, 82, 1], [22, 1150, 70, 1.04]], ROUND = 2900;
const walker = ([n], i) => `<g class="cg-w" data-i="${i}">${guest(n, { legs: true, hold: true, id: 'cg' })}<g transform="translate(0 -100)">${i === 1 ? range(4, (k) => `<g transform="translate(${k % 2 ? 8 : -6} ${14 - k * 15})">${courgette(1, k * 7 - 10)}</g>`).join('') : i === 3 ? `${courgette(2.1, -34)}` : courgette(1.15, -8)}</g></g>`;
const ART = `${heads('cg')}${HOUSE}${actor(YOU, { x: 0, y: 470, k: 1.12, cls: 'cg-you' })}<path d="M-470 ${TABLE}h940v16h-940z" fill="#a8703a"/><path d="M-450 ${TABLE + 16}h900v88h-900z" fill="#c98d4c"/>${THINGS.map(crate).join('')}<g class="cg-more">${courgette(1.1, -10)}<g transform="translate(6 -20)">${courgette(1, 12)}</g></g>${WALKERS.map(walker).join('')}`;
const SAYS = ['<b>Three things of yours are out.</b> Everybody may take one, and there is as much as&nbsp;before.', '<b>One more is out.</b> It stands on your page as soon as it’s in the&nbsp;Store.', '<b>That one is off the table.</b> Whoever took one before keeps&nbsp;it.'];

export const html = `${stage('cg', H, ART, `${quote('Take one. Take three!', 0, 122, 'cg-q')}${quote('My freezer’s full.', 0, 0, 'cg-q cg-q2')}`)}
  ${keys('Your stand', ['Put one more out', 'Take one back'], -1).replaceAll(' aria-pressed="false"', '')}${say(SAYS)}`;

export function mount(host) {
  const el = host.querySelector('.cg'), $ = (s) => el.querySelector(s), you = rig($('.cg-you'), YOU), crates = [...el.querySelectorAll('.cg-c')].map((g, i) => ({ g, i, pile: [...g.querySelector('.cg-pile').children], heart: g.querySelector('.cg-n text'), k: i < OUT ? 1 : 0, x: 0, likes: THINGS[i][2] })), walkers = [...el.querySelectorAll('.cg-w')], more = $('.cg-more'), [q1, q2] = el.querySelectorAll('.cg-q'), [put, back] = host.querySelectorAll('.sg-k button'), text = host.querySelector('.sg-say span');
  you.pose({ x: 0, y: 470, k: 1.12 });
  let out = OUT, now = 0, turn = 0, at = STILL ? 1 : 0, off = 0;
  const count = (n, line) => { out = n; tell(text, SAYS[line]); put.disabled = out === THINGS.length; back.disabled = out === 1; if (STILL) { crates.forEach((c) => { c.k = c.i < out ? 1 : 0; }); frame(0, 0); } };
  function frame(t, dt) {
    // Every two seconds somebody takes one from the next crate, and you come up with a new armful for it.
    now += dt; if (now > 2.1) { now = 0; turn = (turn + 1) % out; crates[turn].likes += 1; crates[turn].heart.textContent = crates[turn].likes; } if (turn >= out) turn = 0;
    const dump = ease((now - 0.85) / 0.35), k7 = clamp(dt * 8);
    crates.forEach((c) => { c.k = clamp(c.k + (c.i < out ? dt : -dt) / 0.35); const x = (c.i - (out - 1) / 2) * GAP; c.x = c.set ? c.x + (x - c.x) * (STILL ? 1 : k7) : x; c.set = true; c.g.style.visibility = c.k > 0 ? '' : 'hidden'; c.g.setAttribute('transform', `translate(${c.x.toFixed(1)} ${(TABLE - 4 - (1 - ease(c.k)) * 90).toFixed(1)}) scale(${lerp(0.7, 1, ease(c.k)).toFixed(3)})`); const mine = c.i === turn && !STILL; c.pile.forEach((p, i) => { p.style.opacity = mine && i > 2 && now > 0.15 + (i - 3) * 0.14 && now < 1.15 + (5 - i) * 0.05 ? 0 : 1; }); });
    const c = crates[turn] || crates[0]; at += (c.x - at) * clamp(dt * 7); if (STILL) at = 0; const load = !STILL && now > 0.3 && now < 1.2;
    you.pose({ x: at, y: 470 - (load ? Math.sin(clamp((now - 0.3) / 0.9) * Math.PI) * 30 : 0), turn: Math.sin(t * 2.2) * 2, l: load ? [-30, -150 + dump * 60] : [-62, -150 + Math.sin(t * 6) * 12], r: load ? [30, -150 + dump * 60] : [58, -120] });
    more.style.visibility = load ? '' : 'hidden'; more.setAttribute('transform', `translate(${at.toFixed(1)} ${(lerp(286, 312, dump)).toFixed(1)})`);
    walkers.forEach((w, i) => { const [, x0, v, k] = WALKERS[i], dir = i % 2 ? -1 : 1, x = (((x0 + 1450 + dir * v * (STILL ? 0 : t)) % ROUND) + ROUND) % ROUND - 1450, step = Math.sin(t * 6 + i * 2); w.setAttribute('transform', `translate(${x.toFixed(1)} ${(506 - Math.abs(step) * 7).toFixed(1)}) rotate(${(step * 2.2).toFixed(1)}) scale(${k})`); if (i === 1) { q2.style.left = `${x.toFixed(0)}px`; q2.style.top = `${206}px`; off = Math.abs(x); } });
    on(q1, 'data-on', now < 0.95 || STILL); if (!STILL) q1.style.left = `${at.toFixed(0)}px`; on(q2, 'data-on', off > 330 && off < 640);
  }
  put.onclick = () => count(Math.min(THINGS.length, out + 1), 1); back.onclick = () => count(Math.max(1, out - 1), 2);
  frame(0, 0); timeline({ el, frame });
}
