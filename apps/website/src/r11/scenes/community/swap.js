// Swapping cards in the school yard: "Got. Got. NEED!" What is nothing special to you is the one card somebody has been looking for since Monday.
// One card for each kind of thing people share here. And unlike in the school yard you don't lose yours: they get one of their own.
import { STILL, clamp, ease, hash, lerp, outExpo, timeline } from '../scene.js';
import { actor, guest, inside, keys, near, on, quote, range, rig, say, stage, tell, traits, words } from './parts.js';

const H = 520;
/** The drawing on each card, about 110 wide round (0, 0). */
const ART = {
  Workflow: '<path d="M-38-20H0v40h38" fill="none" stroke="#fff" stroke-width="7" stroke-linejoin="round"/><circle cx="-40" cy="-20" r="15" fill="#fff"/><circle cy="0" r="15" fill="#ffd34d"/><circle cx="40" cy="20" r="15" fill="#fff"/>',
  Crew: [[-34, 8, '#fff'], [34, 8, '#fff'], [0, -12, '#ffd34d']].map(([x, y, c]) => `<g transform="translate(${x} ${y})"><path d="M0-22v-9" stroke="${c}" stroke-width="4"/><circle cy="-33" r="4.500" fill="${c}"/><rect x="-21" y="-22" width="42" height="34" rx="11" fill="${c}"/><circle cx="-8" cy="-5" r="4" fill="#28304a"/><circle cx="8" cy="-5" r="4" fill="#28304a"/></g>`).join(''),
  Bot: '<rect x="-34" y="-24" width="68" height="52" rx="18" fill="#fff"/><path d="M0-24v-12" stroke="#fff" stroke-width="5"/><circle cy="-40" r="6" fill="#ffd34d"/><path d="M-19-2q7 7 14 0M5-2q7 7 14 0" stroke="#28304a" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M44-40q-14 2-12 16 10 6 18-4-10 2-6-12z" fill="#ffd34d"/>',
  Design: '<circle r="36" fill="#fff"/><circle r="26" fill="#ffe9b8"/><path d="M-14 6q14-34 28 0-14 16-28 0z" fill="#4aa564"/><circle cx="-8" cy="-8" r="7" fill="#e4572e"/><path d="M-52-28v56M-58-28v18h12v-18M52-28v56" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none"/>',
  Skill: '<path d="M-44-32h88q8 0 8 8v36q0 8-8 8H-8l-18 18V20h-18q-8 0-8-8v-36q0-8 8-8z" fill="#fff"/><path d="M-32-14h64M-32 2h38" stroke="#28304a" stroke-width="6" stroke-linecap="round"/>',
  Theme: '<path d="M-30 6q-18-2-16-18 4-14 18-12 6-18 26-14 16 2 18 18 18-2 20 12 0 14-16 14z" fill="#fff"/><path d="M-26 18l-6 18M-4 18l-6 18M18 18l-6 18" stroke="#ffd34d" stroke-width="6" stroke-linecap="round"/>',
  Prompt: '<path d="M-44 22v-26q0-26 26-30v13q-12 4-12 15h14v28zM4 22v-26q0-26 26-30v13q-12 4-12 15h14v28z" fill="#fff"/><path d="M44 32q-16-10-12-19 5-8 12 0 7-8 12 0 4 9-12 19z" fill="#ffd34d"/>',
  Widget: '<path d="M-46 28h92" stroke="#fff" stroke-width="6" stroke-linecap="round"/><path d="M-36 20v-18M-12 20v-34M12 20v-24M36 20v-50" stroke="#fff" stroke-width="15" stroke-linecap="round"/><circle cx="36" cy="-36" r="9" fill="#ffd34d"/>',
  Stickers: '<path d="M0-42l12 26 28 3-21 19 6 28-25-14-25 14 6-28-21-19 28-3z" fill="#ffd34d" stroke="#fff" stroke-width="7" stroke-linejoin="round"/><circle cx="-8" cy="-4" r="3.500" fill="#28304a"/><circle cx="8" cy="-4" r="3.500" fill="#28304a"/><path d="M-8 6q8 8 16 0" fill="none" stroke="#28304a" stroke-width="3.500" stroke-linecap="round"/>',
};
/** [kind, name, who made it, colour, what the one who needs it says, the line under it, where that one stands]. */
const CARDS = [
  ['Workflow', 'Monday report', 'Lena', '#e0563f', 'NEED! I type that by hand.', 'For everybody who copies the same numbers every Monday.', 330],
  ['Crew', 'Bug squad', 'Jonas', '#3f7be0', 'NEED! I’ve only got one.', 'A lead and its helpers, for somebody whose bugs come in crowds.', -330],
  ['Bot', 'Night desk', 'Priya', '#6a4fc4', 'NEED! Mine write at midnight.', 'Answers the shop’s late questions while the owner sleeps.', 560],
  ['Design', 'Summer menu', 'Ana', '#2f9a78', 'NEED! Mine’s on a napkin.', 'Change the dishes, keep the look. No drawing needed.', -560],
  ['Skill', 'Explain it to my boss', 'Sam', '#d9822b', 'NEED! By Thursday.', 'Teaches any of your agents to say it in five plain sentences.', 330],
  ['Theme', 'Rainy day', 'Sam', '#3d6d94', 'NEED! My eyes hurt.', 'The whole app in quiet blues, for long evenings.', -560],
  ['Prompt', 'Kind and short', 'Maya', '#c2487f', 'NEED! I write novels.', 'For replies people read to the end.', 560],
  ['Widget', 'Sold today', 'Ben', '#1f8f8f', 'NEED! But with bikes.', 'One number on the first screen. Bread, bikes, tickets: it’s yours to change.', -330],
  ['Stickers', 'Tiny victories', 'Jules', '#8a5fd6', 'NEED! For everything!', 'For the moment when all tests are green.', 330],
];
const PLACES = [...new Set(CARDS.map((c) => c[6]))];
const card = ([kind, name, by, hue], cls = '') => `<g class="${cls}"><rect x="-74" y="-104" width="148" height="208" rx="14" fill="#fff"/><rect x="-65" y="-95" width="130" height="126" rx="8" fill="${hue}"/><g transform="translate(0 -30)">${ART[kind]}</g>${words(0, 55, name, { size: name.length > 15 ? 12.5 : 16, weight: 700, fill: '#1d2233' })}${words(0, 76, kind, { size: 13.5, weight: 600, fill: '#1d2233' })}${words(0, 93, `by ${by}`, { size: 12, fill: '#4d5468' })}</g>`;
const fan = (n) => `<g>${[-20, 0, 20].map((a, i) => `<g transform="rotate(${a})"><rect x="-13" y="-44" width="26" height="38" rx="4" fill="#fff"/><rect x="-10" y="-41" width="20" height="24" rx="2" fill="${CARDS[(n + i * 2) % 9][3]}"/></g>`).join('')}</g>`;
/** The four who look for something: people of their own, so their hands can take it. */
const NEEDS = { '-560': traitsOf(12), '-330': 'jonas', 330: 'ana', 560: 'jules' };
function traitsOf(n) { const t = traits(n); return { hair: t.hair, tint: 3, skin: 2, cloth: '#e8a13a' }; }
const CROWD = [[-1130, 210, 0.62, 3], [-960, 190, 0.6, 14], [-800, 214, 0.64, 7], [-640, 192, 0.6, 22], [-450, 212, 0.62, 9], [-220, 196, 0.6, 30], [-70, 214, 0.63, 17], [90, 198, 0.6, 26], [230, 214, 0.62, 4], [450, 194, 0.6, 11], [660, 212, 0.63, 19], [820, 194, 0.6, 33], [980, 214, 0.64, 6], [1140, 196, 0.6, 28], [-1010, 330, 0.95, 24], [-790, 326, 0.92, 1], [790, 326, 0.92, 13], [1010, 332, 0.95, 38]];
const YARD = `<path d="M-1300 0h2600v230h-2600z" fill="var(--bricks)"/>${range(6, (r) => `<path d="M-1300 ${20 + r * 38}h2600" stroke="var(--mortar)" stroke-width="3"/><path d="M${-1300 + (r % 2) * 45} ${r * 38 - 17}v36" stroke="var(--mortar)" stroke-width="3" />`).join('')}<path d="M-1300 0h2600v230h-2600z" fill="url(#sw-b)"/><path d="M-1300 226h2600v300h-2600z" fill="var(--yard)"/><path d="M-1300 226h2600" stroke="var(--kerb)" stroke-width="8"/><ellipse cy="560" rx="560" ry="190" fill="none" stroke="var(--mark)" stroke-width="7"/><path d="M-1300 440h700M600 440h700" stroke="var(--mark)" stroke-width="7"/>`;
const PICTURE = `<defs><pattern id="sw-b" width="90" height="76" patternUnits="userSpaceOnUse"><path d="M45-18v38M0 20v38M90 20v38M45 58v38" stroke="var(--mortar)" stroke-width="3"/></pattern></defs>${YARD}
  ${CROWD.map(([x, y, k, n], i) => `<g transform="translate(${x} ${y + 236 * k * 0.62}) scale(${k})"><g class="sw-p" data-i="${i}" style="--i:${(hash(n, 6) * 6).toFixed(1)}">${guest(n, { legs: true, hold: true })}<g transform="translate(0 -92)">${fan(n)}</g></g></g>`).join('')}
  ${PLACES.map((x) => actor(NEEDS[x], { x, y: 470, k: 1.04, cls: 'sw-n', attrs: ` data-x="${x}"`, l: [-24, -88], r: [22, -92], held: fan(Math.abs(x)) })).join('')}
  <g class="sw-fly">${CARDS.map((c) => card(c, 'sw-f')).join('')}</g><g class="sw-deck"><g class="sw-under">${[10, 5, 0].map((d) => `<rect x="${-74 + d * 0.8}" y="${-104 + d}" width="148" height="208" rx="14" fill="#fff" stroke="#c9cfdc" stroke-width="1.500"/>`).join('')}</g><g class="sw-top">${CARDS.map((c) => card(c, 'sw-c')).join('')}</g><path d="M-150 220q30-120 72-128 22-2 20 16-10 40-22 112z" fill="#e0a87e"/><path d="M150 220q-30-120-72-128-22-2-20 16 10 40 22 112z" fill="#e0a87e"/><path d="M-176 240q14-70 40-90l62 26q-14 34-18 64zM176 240q-14-70-40-90l-62 26q14 34 18 64z" fill="#3f9b74"/></g>`;
const SAYS = CARDS.map(([kind, name, by, , , why]) => `<b>${kind}: “${name}”, by ${by}.</b> ${why}`);

export const html = `${stage('sw', H, PICTURE, `${quote('Got.', -170, 116, 'sw-g')}${quote('Got.', 130, 100, 'sw-g')}${CARDS.map((c) => quote(c[4], c[6], 122, 'sw-q')).join('')}`)}
  ${keys('What you show', CARDS.map((c) => c[0]))}${say(SAYS)}`;

/** Seconds: the card is up, two have it, one needs it, theirs is on its way, it has arrived, the next card. */
const T = { up: 0.05, got: 0.3, need: 0.95, fly: 1.25, there: 1.8, end: 3.7 };
export function mount(host) {
  const el = host.querySelector('.sw'), $ = (s) => el.querySelector(s), tops = [...el.querySelectorAll('.sw-c')], flies = [...el.querySelectorAll('.sw-f')], top = $('.sw-top'), fly = $('.sw-fly'), deck = $('.sw-deck'), got = [...el.querySelectorAll('.sw-g')], needs = [...el.querySelectorAll('.sw-q')], people = [...el.querySelectorAll('.sw-n')].map((node) => ({ x: +node.dataset.x, r: rig(node, NEEDS[node.dataset.x]) })), buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span');
  /** On a phone the four stand closer together, two of them in the second row. */
  const place = (x) => near(x, Math.sign(x) * (Math.abs(x) > 400 ? 262 : 178));
  let i = 0, now = STILL ? T.there + 0.6 : 0, held = 0;
  const show = (n) => { i = n; now = STILL ? T.there + 0.6 : 0; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === n))); tell(text, SAYS[n]); };
  function frame(t, dt) {
    now += dt; if (now > T.end + held) { held = 0; show((i + 1) % CARDS.length); }
    const x = CARDS[i][6], up = outExpo((now - T.up) / 0.35), back = ease((now - T.end + 0.35 - held) / 0.3), k = ease((now - T.fly) / (T.there - T.fly)), flying = now > T.fly, arrived = now > T.there;
    tops.forEach((c, n) => { c.style.visibility = n === i ? '' : 'hidden'; }); flies.forEach((c, n) => { c.style.visibility = n === i && flying ? '' : 'hidden'; });
    deck.setAttribute('transform', `translate(0 ${(372 + Math.sin(t * 2.1) * 3).toFixed(1)})`); top.setAttribute('transform', `translate(0 ${(lerp(24, -64, up) + back * 88).toFixed(1)}) rotate(${(lerp(-9, 2, up) + Math.sin(t * 3) * 1.4).toFixed(1)})`);
    const hx = place(x) + Math.sign(x) * -34, hy = 200, fx = lerp(0, hx, k), fy = lerp(310, hy + 30, k) - Math.sin(k * Math.PI) * 90, s = lerp(1, 0.42, k);
    fly.setAttribute('transform', `translate(${fx.toFixed(1)} ${(fy + (arrived ? Math.abs(Math.sin((now - T.there) * 9)) * -20 * clamp(2 - (now - T.there)) : 0)).toFixed(1)}) rotate(${(lerp(2, x > 0 ? 366 : -354, k)).toFixed(1)}) scale(${s.toFixed(3)})`);
    people.forEach((p, n) => { const me = p.x === x, u = now - T.need, joy = me && u > 0, jump = joy ? Math.abs(Math.sin(u * 8)) * (arrived ? 26 : 44) * clamp(2.4 - u) : 0, side = Math.sign(p.x); if (STILL && !me) { p.r.pose({ y: 470, turn: 0, l: [-24, -88], r: [22, -92] }); return; }
      p.r.pose({ y: 470 - jump, turn: Math.sin(t * 1.5 + n * 2) * 1.4 + (me && !joy ? -side * 3 : 0), ...(joy ? (side > 0 ? { l: arrived ? [-34, -238] : [-62, -196 + Math.sin(u * 18) * 12], r: [44, -206 - Math.sin(u * 18) * 14] } : { r: arrived ? [34, -238] : [62, -196 + Math.sin(u * 18) * 12], l: [-44, -206 - Math.sin(u * 18) * 14] }) : { l: [-24, -88], r: [22, -92] }) }); });
    on(got[0], 'data-on', !STILL && now > T.got && now < T.need + 0.15); on(got[1], 'data-on', !STILL && now > T.got + 0.28 && now < T.need + 0.3); needs.forEach((q, n) => on(q, 'data-on', n === i && now > T.need && now < T.end + held - 0.3));
  }
  buttons.forEach((b, n) => { b.onclick = () => { show(n); held = 3; if (STILL) frame(0, 0); }; });
  needs.forEach((q, n) => { q.style.left = `${place(CARDS[n][6])}px`; }); inside(el); people.forEach((p) => p.r.pose({ x: place(p.x), y: 470, k: 1.04 })); show(0); frame(0, 0); timeline({ el, frame });
}
