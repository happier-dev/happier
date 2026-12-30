// A paddling pool in the front garden. It is yours alone, or a friend gets in, or the whole team, and that is one pool. Give it to everybody and it is
// another thing: the whole street has a pool of its own just like it, and you lie in yours as before. The duck is private. It stays with you.
import { STILL, clamp, ease, hash, timeline } from '../scene.js';
import { actor, guest, inside, keys, near, on, quote, range, rig, say, stage, tell } from './parts.js';

const H = 540, GROUND = 398, PITCH = 430;
const HOUSE = [['#f4b8a8', '#b4523f'], ['#bfe0d2', '#3d7f6b'], ['#fbe3a5', '#b98324'], ['#c9d4f4', '#51649f'], ['#f7cfe0', '#a84f78'], ['#d9ecb9', '#6a8a3a'], ['#ffd9b8', '#b8622e']];
const house = (n) => { const [w, r] = HOUSE[(n + 21) % 7]; return `<g transform="translate(${n * PITCH} 300)"><path d="M-128 0v-140h256V0z" fill="${w}"/><path d="M-150-134L0-236 150-134z" fill="${r}"/><path d="M78-226h24v66l-24-16z" fill="${r}"/><rect x="-22" y="-84" width="44" height="84" rx="4" fill="${r}"/><circle cx="12" cy="-42" r="3.500" fill="#fff"/>${[-78, 78].map((x) => `<rect x="${x - 27}" y="-104" width="54" height="52" rx="4" fill="#fff"/><rect x="${x - 21}" y="-98" width="42" height="40" fill="var(--glass)"/><path d="M${x}-98v40M${x - 21}-78h42" stroke="#fff" stroke-width="4"/>`).join('')}<circle cy="-172" r="14" fill="#fff"/><circle cy="-172" r="9" fill="var(--glass)"/></g>`; };
const hedge = (n) => `<path d="M${n * PITCH + PITCH / 2 - 15} 306v-40q15-14 30 0v40l6 96h-42z" fill="var(--hedge)"/>`;
/** The pool: the back rim, whoever is in it, the front with its stripes. 300 wide. */
const rimBack = '<ellipse cy="-52" rx="150" ry="30" fill="#ff7f50"/><ellipse cy="-52" rx="132" ry="22" fill="#4fb9e3"/>', rimFront = '<path d="M-132-50q132 40 264 0l-4 10q-128 34-256 0z" fill="#7ed2f2"/><path d="M-150-52q150 60 300 0v44q-150 50-300 0z" fill="#ff7f50"/><path d="M-150-32q150 60 300 0v12q-150 58-300 0z" fill="#fff"/><path d="M-116-44q30 14 60 18" stroke="#fff" stroke-opacity=".6" stroke-width="7" fill="none" stroke-linecap="round"/>';
const DUCK = '<path d="M-22 0q-4-20 14-18 4-18 20-14 14 4 10 18 8 14-14 16h-18q-10 2-12-2z" fill="#ffd34d"/><path d="M20-20l14 3-13 6z" fill="#ff7a3d"/><circle cx="12" cy="-22" r="2.800" fill="#22262f"/><path d="M-10-6q8 6 16-2" stroke="#e0a800" stroke-width="3" fill="none" stroke-linecap="round"/>';
const ME = { hair: 'swoop', tint: 2, skin: 4, cloth: '#e0578a' }, SHADES = '<g class="pl-shades"><path d="M-23-190h46" stroke="#17161a" stroke-width="4"/><rect x="-21" y="-191" width="19" height="14" rx="6" fill="#17161a"/><rect x="2" y="-191" width="19" height="14" rx="6" fill="#17161a"/></g>';
/** Who gets in: [who, x, size, with which choice]. */
const IN = [['maya', -92, 0.86, 1], ['ben', 88, 0.82, 2], ['priya', -46, 0.74, 2], ['sam', 128, 0.78, 2], ['jonas', -136, 0.76, 2], ['ana', 46, 0.72, 2]];
const STREET = [-3, -2, -1, 1, 2, 3];
/** Everything is drawn 500 high and stands a little larger than that on the stage; a word goes along. */
const BIG = 1.18, said = (t, x, y) => quote(t, Math.round(x * BIG), Math.round(H - 45 + (y - 455) * BIG), 'pl-q');
const ART = `<g transform="translate(0 ${H}) scale(${BIG}) translate(0 -500)"><path d="M-1300-60h2600v370h-2600z" fill="var(--sky)"/><circle cx="-560" cy="54" r="34" fill="var(--sun)"/>${range(7, (i) => house(i - 3)).join('')}<path d="M-1300 296h2600v${H}h-2600z" fill="var(--lawn)"/>${range(8, (i) => hedge(i - 4)).join('')}<path d="M-1300 436h2600v18h-2600z" fill="var(--kerb)"/><path d="M-1300 454h2600v60h-2600z" fill="var(--road)"/>
  ${STREET.map((n, i) => `<g class="pl-o" data-i="${i}"><g transform="translate(${n * PITCH} ${GROUND})">${rimBack}<g transform="translate(-6 28) scale(.92)">${guest(n * 9 + 40, { cloth: ['#e8a13a', '#8d6bd1', '#3f9b74'][Math.abs(n) - 1] })}${SHADES}</g>${rimFront}</g></g>`).join('')}
  ${STREET.map((n, i) => `<g class="pl-w" data-i="${i}" transform="translate(${n * PITCH + (n > 0 ? -70 : 70)} 392) scale(.8)">${guest(n * 9 + 40, { legs: true, cloth: ['#e8a13a', '#8d6bd1', '#3f9b74'][Math.abs(n) - 1] })}</g>`).join('')}
  <g transform="translate(0 ${GROUND + 14})"><g class="pl-pool"><g transform="scale(1.25)">${rimBack}</g><g class="pl-in">${IN.slice(1).filter((p) => p[2] < 0.8).map(([who, x, k]) => actor(who, { x, y: 26, k, legs: false, cls: 'pl-a', attrs: ` data-w="${who}"` })).join('')}${actor(ME, { x: 0, y: 34, k: 0.98, legs: false, cls: 'pl-me', wear: SHADES, l: [-74, -118], r: [74, -118] })}${IN.filter((p) => p[2] >= 0.8).map(([who, x, k]) => actor(who, { x, y: 32, k, legs: false, cls: 'pl-a', attrs: ` data-w="${who}"` })).join('')}</g><g class="pl-duck">${DUCK}</g><g transform="scale(1.25)">${rimFront}</g><g class="pl-splash" fill="#9fe0f7">${range(16, (i) => `<circle r="${(5 + hash(i, 1) * 7).toFixed(1)}"/>`).join('')}</g></g></g></g>`;
const MODES = ['Only me', 'One person', 'My team', 'Everybody'];
const SAYS = ['<b>Only you.</b> What you make is yours, and nobody sees it until you say&nbsp;so.', '<b>Maya is in.</b> She uses the very same one, and you can ask her out again.', '<b>The whole team is in.</b> It’s tight, but it’s one pool: change something, and everybody has&nbsp;it.', '<b>Everybody gets one of their own.</b> Yours stays yours. And so does the&nbsp;duck.'];

export const html = `${stage('pl', H, ART, `${said('Bliss.', 0, 118)}${said('Budge up!', -92, 132)}${said('Whose foot is that?', 96, 138)}${said('Just like yours!', PITCH, 142)}`)}
  ${keys('Who may use it', MODES)}${say(SAYS)}`;

/** Seconds each choice stays when it plays by itself. It begins with somebody running up to the pool. */
const STAY = [2, 3, 3.8, 4.6], ORDER = [1, 2, 3, 0];
export function mount(host) {
  const el = host.querySelector('.pl'), $ = (s) => el.querySelector(s), pool = $('.pl-pool'), me = rig($('.pl-me'), ME), duck = $('.pl-duck'), drops = [...$('.pl-splash').children], quotes = [...el.querySelectorAll('.pl-q')], others = [...el.querySelectorAll('.pl-o')], waiting = [...el.querySelectorAll('.pl-w')], buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span');
  const ins = IN.map(([who, x, k, mode], i) => { const node = el.querySelector(`.pl-a[data-w="${who}"]`); return { r: rig(node, who), node, x, k, mode, i, there: 0 }; });
  /** On a phone the pools next door stand so close that you see them. */
  const closer = (i) => near(0, Math.abs(STREET[i]) === 1 ? Math.sign(STREET[i]) * -100 : 0);
  let mode = 1, since = STILL ? 9 : 0, turn = 0, held = 0, splash = 9, from = 0, street = 0;
  const to = (m) => { mode = m; since = STILL ? 9 : 0; buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === m))); tell(text, SAYS[m]); };
  function frame(t, dt) {
    since += dt; splash += dt; if (!STILL && since > STAY[mode] + held) { held = 0; turn = (turn + 1) % 4; to(ORDER[turn]); }
    let crowd = 0;
    ins.forEach((p) => { const want = mode === 2 || (mode === 1 && p.mode === 1), late = mode === 2 && p.mode === 2 ? (p.i - 1) * 0.28 : 0.08, was = p.there; if (STILL) p.there = want ? 1 : 0; else if (want ? since > late : true) p.there = clamp(p.there + (want ? dt / 0.5 : -dt / 0.3)); if (was < 0.86 && p.there >= 0.86 && want) { splash = 0; from = p.x; } crowd += p.there;
      p.node.style.visibility = p.there > 0 ? '' : 'hidden'; const a = p.there, fly = a < 1 && want, side = Math.sign(p.x) || 1, y = 30 + Math.sin(t * 2 + p.i) * 3; p.r.pose({ x: p.x * (want ? 1 : 1 + (1 - a)) + side * (1 - a) * 260 * (want ? 1 : 0.4), y: y - Math.sin(clamp(a) * Math.PI) * 190 - (1 - a) * (want ? 0 : 40), k: p.k, turn: fly ? side * (1 - a) * -28 : Math.sin(t * 1.4 + p.i * 2) * 3, l: fly ? [-52, -218] : [-46, -96 + Math.sin(t * 5 + p.i) * 6], r: fly ? [52, -218] : [46, -96 - Math.sin(t * 5 + p.i) * 6] }); });
    // The more are in it, the flatter you sit, and the pool gives way.
    const full = clamp((crowd - 1) / 4), wob = Math.exp(-splash * 3) * Math.sin(splash * 22); pool.setAttribute('transform', `scale(${(1 + full * 0.1 + wob * 0.03).toFixed(3)} ${(1 - full * 0.04 - wob * 0.05).toFixed(3)})`);
    me.pose({ x: full * 8, y: 34 + Math.sin(t * 1.8) * 3, turn: crowd > 0.4 ? Math.sin(t * 3) * 2 : -4, l: [-74 + full * 34, -118 + full * 10], r: [74 - full * 30, -118 + full * 6] });
    duck.setAttribute('transform', `translate(${(Math.sin(t * 0.8) * 60 + 30).toFixed(1)} ${(-28 + Math.sin(t * 2.6) * 3 - Math.max(0, wob) * 22).toFixed(1)}) rotate(${(Math.sin(t * 2.6) * 7).toFixed(1)}) scale(1.15)`);
    drops.forEach((d, i) => { const u = splash * 1.5, on_ = !STILL && u < 1; d.style.visibility = on_ ? '' : 'hidden'; if (on_) { const a = -Math.PI * (0.12 + 0.76 * hash(i, 4)), v = 130 + hash(i, 5) * 130; d.setAttribute('cx', (from + Math.cos(a) * v * u).toFixed(1)); d.setAttribute('cy', (-60 + Math.sin(a) * v * u + 230 * u * u).toFixed(1)); } });
    const all = mode === 3 ? 1 : 0; street = STILL ? all : clamp(street + (all ? dt / 1.5 : -dt / 0.5));
    others.forEach((o, i) => { const n = Math.abs(STREET[i]), k = clamp(street * 1.5 - (n - 1) * 0.2 - 0.05), fall = 1 - ease(k), bump = k >= 1 ? 0 : Math.sin(clamp((k - 0.8) * 5) * Math.PI) * 10; o.style.visibility = k > 0 ? '' : 'hidden'; o.setAttribute('transform', `translate(${closer(i)} ${(-fall * 460 - bump + Math.sin(t * 2 + i) * 1.5).toFixed(1)})`); waiting[i].style.visibility = k > 0.75 ? 'hidden' : ''; });
    on(quotes[0], 'data-on', mode === 0 && since > 0.5); on(quotes[1], 'data-on', mode === 1 && since > 0.62); on(quotes[2], 'data-on', mode === 2 && since > 1.6); on(quotes[3], 'data-on', mode === 3 && since > 1.2);
  }
  buttons.forEach((b, i) => { b.onclick = () => { turn = ORDER.indexOf(i); held = 3; to(i); if (STILL) frame(0, 0); }; });
  waiting.forEach((w, i) => { w.style.translate = `${closer(i)}px`; }); inside(el); to(mode); frame(0, 0); timeline({ el, frame });
}
