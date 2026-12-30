// Looking for your phone with the light of your phone. One looks for the hat he has on, one for the pencil behind her ear. Everybody in this room has
// done it, so nobody laughs: somebody says where it is, and somebody else says that it was the fridge last time.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { actor, inside, keys, near, on, quote, range, rig, say, stage, tell } from './parts.js';

const H = 500, FLOOR = 470;
/** Who is in the room: [id, x, size]. */
const CAST = [['jules', -790, 1.1, -262], ['sam', -470, 1.22, -162], ['maya', 0, 1.3, -10], ['claude', 250, 1.2, 116], ['priya', 500, 1.22, 214], ['ben', 800, 1.1, 292]];
const PHONE = '<g class="lp-ph"><path class="lp-beam" d="M0-6L620-150V150L0 6z" fill="url(#lp-g)"/><rect x="-11" y="-20" width="22" height="42" rx="5" fill="#17161a"/><rect x="-8" y="-16" width="16" height="33" rx="2" fill="#8fb4ff"/><circle cx="11" cy="0" r="5" fill="#fffbe0"/></g>';
const PENCIL = '<g transform="translate(25 -196) rotate(28)"><path d="M-4-26H4V14H-4z" fill="#ffd34d"/><path d="M-4 14H4L0 24z" fill="#f3d9b0"/><path d="M-4-34H4v8H-4z" fill="#ff8fa8"/></g>';
const ROOM = `<path d="M-1300 0h2600v400h-2600z" fill="var(--wall)"/><path d="M-1300 396h2600v110h-2600z" fill="var(--floor)"/><path d="M-1300 384h2600v14h-2600z" fill="var(--skirt)"/>
  <g transform="translate(130 400)"><path d="M-300 0v-120q0-44 44-44h332q44 0 44 44V0z" fill="var(--sofa)"/><path d="M-300 20v-86q0-26 27-26t27 26v26h332v-26q0-26 27-26t27 26v86z" fill="var(--sofa2)"/><path d="M-246-60h166v36h-166zM-72-60H86v36H-72z" fill="var(--pad)"/></g>
  <g transform="translate(-630 398)"><path d="M-90-250h180V0H-90z" fill="var(--wood)"/>${range(4, (i) => `<path d="M-78-${238 - i * 59}h156v46h-156z" fill="var(--wood2)"/>${range(7, (k) => (k * 5 + i * 3) % 6 ? `<path d="M${-72 + k * 20}-${192 - i * 59}v-${28 + ((k * 7 + i) % 4) * 4}h14v${28 + ((k * 7 + i) % 4) * 4}z" fill="${['#e0563f', '#3f7be0', '#ffd34d', '#2f9a78', '#fff'][(k + i) % 5]}"/>` : '').join('')}`).join('')}</g>
  <g transform="translate(660 398)"><path d="M-110-86h220V0h-220z" fill="var(--wood)"/><path d="M-100-76h200v28h-200zM-100-40h200v30h-200z" fill="var(--wood2)"/><circle cy="-62" r="4" fill="#fff"/><circle cy="-25" r="4" fill="#fff"/><path d="M60-86v-44" stroke="var(--wood2)" stroke-width="7"/><path d="M26-128l14-52h40l14 52z" fill="#ffe08a"/></g>
  <g transform="translate(980 398)"><path d="M-26 0l-6-48h64l-6 48z" fill="#d9705a"/><path d="M0-48q-40-50-52-96M0-48q-8-70 6-124M0-48q36-54 56-90" stroke="#4c9a63" stroke-width="15" fill="none" stroke-linecap="round"/></g>
  <g transform="translate(-1010 60)"><path d="M-90 0H90v150H-90z" fill="#fff"/><path d="M-78 12H78v126H-78z" fill="#7fb7d9"/><path d="M-78 138q50-80 78-40t78-26v66z" fill="#4c9a63"/></g>
  <g transform="translate(-280 40)"><path d="M-80 0H80v170H-80z" fill="#22305c"/><path d="M0 0v170M-80 85H80" stroke="var(--skirt)" stroke-width="7"/><path d="M-80 0H80v170H-80z" fill="none" stroke="var(--skirt)" stroke-width="11"/><path d="M42 30a16 16 0 1 0 16 24 14 14 0 0 1-16-24z" fill="#fff3c4"/></g>
  <path class="lp-dark" d="M-1300 0h2600v520h-2600z" fill="#0c1230"/>`;
/** [what somebody asks, who, where the answer comes from, the answer, and what makes it all right, from whom]. */
const ASK = [
  ['Where’s my phone?', 'maya', 'priya', 'In your hand.', 'claude', 'Mine was in the fridge.'],
  ['Where’s my hat?', 'sam', 'jules', 'On your head. Suits you.', 'maya', 'I looked for my glasses all Tuesday.'],
  ['Who took my pencil?', 'priya', 'ben', 'It’s behind your ear.', 'sam', 'We all have a drawer for that.'],
];
const X = Object.fromEntries(CAST.map(([id, x]) => [id, x]));
const SAYS = ['<b>Ask.</b> Somebody here has looked for the same&nbsp;thing.', '<b>That’s it?</b> That’s it. Now you can go&nbsp;on.'];

export const html = `${stage('lp', H, `<defs><linearGradient id="lp-g"><stop stop-color="#fff6c4" stop-opacity=".85"/><stop offset="1" stop-color="#fff6c4" stop-opacity="0"/></linearGradient></defs>${ROOM}${CAST.map(([id, x, k]) => actor(id, { x, y: FLOOR + (k > 1.15 ? 14 : 0), k, cls: 'lp-a', attrs: ` data-w="${id}"`, held: id === 'maya' ? PHONE : '', wear: id === 'priya' ? PENCIL : '' })).join('')}`,
  ASK.flatMap(([q, a, b, r, c, m]) => [quote(q, X[a], 110, 'lp-q'), quote(r, X[b], 126, 'lp-q lp-r'), quote(m, X[c], X[c] === X[a] ? 70 : 150, 'lp-q')]).join(''))}
  ${keys('Ask the room', ASK.map((a) => a[0]))}${say(SAYS)}`;

/** Seconds: asked at once, answered, the light goes on, somebody has had it, too, the next one. */
const T = { ask: 0.1, answer: 1.25, more: 2.6, off: 5, end: 5.4 };
export function mount(host) {
  const el = host.querySelector('.lp'), $ = (s) => el.querySelector(s), cast = CAST.map(([id, wide, k, small], i) => { const x = near(wide, small); const r = rig($(`.lp-a[data-w="${id}"]`), id); r.pose({ x, y: FLOOR + (k > 1.15 ? 14 : 0), k }); return { id, x, y: FLOOR + (k > 1.15 ? 14 : 0), i, r }; }), phone = $('.lp-ph'), dark = $('.lp-dark'), quotes = [...el.querySelectorAll('.lp-q')], spot = Object.fromEntries(CAST.map(([id, wide, , small]) => [id, near(wide, small)])), buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span');
  let n = 0, now = STILL ? T.more + 0.6 : 0, held = 0, lit = STILL ? 1 : 0;
  const ask = (i) => { n = i; now = STILL ? T.more + 0.6 : 0; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); };
  function frame(t, dt) {
    now += dt; if (now > T.end + held) { held = 0; ask((n + 1) % 3); }
    const known = now > T.answer && now < T.off + held, [, a, b, , c] = ASK[n]; lit += ((known ? 1 : 0) - lit) * clamp(dt * 9); if (STILL) lit = 1;
    dark.style.opacity = (0.74 * (1 - lit)).toFixed(2);
    cast.forEach(({ id, x, y, i, r }) => {
      const w = Math.sin(t * 2.6 + i * 1.7), points = known && id === b, asks = id === a, told = known && asks, side = spot[a] > x ? 1 : -1;
      // Everybody helps to look, bent to one side and then to the other, until it is found.
      let l = [-40 + w * 14, -86 - Math.abs(w) * 26], q = [40 + w * 14, -86 - Math.abs(Math.cos(t * 2.6 + i * 1.7)) * 26], turn = w * 6, up = Math.abs(Math.sin(t * 5.2 + i)) * 3;
      if (known) { l = [-36, -62]; q = [36, -62]; turn = Math.sin(t * 1.6 + i) * 1.2; up = 0; }
      if (points) { const p = [side * 78, -150 + Math.sin(t * 8) * 3]; if (side > 0) q = p; else l = p; }
      if (id === 'maya') { q = known ? (told ? [36, -190] : [46, -96]) : [52 + w * 8, -112 + Math.cos(t * 2.1) * 12]; turn *= 0.6; }
      if (id === 'sam' && told) { q = [22, -208]; } if (id === 'priya' && told) { q = [32, -190]; }
      if (told && now < T.answer + 0.4) up = Math.sin(((now - T.answer) / 0.4) * Math.PI) * 18;
      r.pose({ x: x + (known ? 0 : w * 12), y: y - up, turn, l, r: q });
    });
    phone.setAttribute('transform', `rotate(${(known ? (ASK[n][1] === 'maya' ? -90 : -20) : Math.sin(t * 1.5) * 34 - 4).toFixed(1)})`); phone.firstElementChild.style.opacity = (1 - lit * 0.86).toFixed(2);
    quotes.forEach((s, i) => { const mine = Math.floor(i / 3) === n, k = i % 3; on(s, 'data-on', mine && (k === 0 ? now > T.ask && now < T.answer + 0.9 : k === 1 ? now > T.answer && now < T.off + held : now > T.more && now < T.off + held)); });
    tell(text, SAYS[known ? 1 : 0]);
  }
  buttons.forEach((b, i) => { b.onclick = () => { ask(i); held = 3; if (STILL) frame(0, 0); }; });
  quotes.forEach((q, i) => { q.style.left = `${spot[ASK[Math.floor(i / 3)][[1, 2, 4][i % 3]]]}px`; }); inside(el);
  ask(0); frame(0, 0); timeline({ el, frame });
}
