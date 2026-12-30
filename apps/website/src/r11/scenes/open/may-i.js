// "Captain, may I?" The children's game is a licence: you ask, and with every yes everybody takes a step. One thing needs a word with us first, and
// waits two years otherwise. The answers follow COMMERCIAL.md and legal/LICENSING.md; change them there first.
import { STILL, clamp, hash, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { agent, each, el, guy, put, reach, says, show, stage } from '../why/parts.js';

export const ASKS = [
  ['Read it and change it?', 'Yes. All of the source is public. Change it for your own use, and share your changes.', 'Yes, you may.'],
  ['Run my own server?', 'Yes. For yourself, your family or your friends, and inside your company or team, at any size.', 'Yes, you may.'],
  ['Set it up for a client?', 'Yes. Install, host or support it as a professional service, when the client uses it for its own work.', 'Yes, you may.'],
  ['Build on the apps and the CLI?', 'Yes. They are MIT, and so are the daemon, the protocol, the SDKs and the plugins that aren’t feature packs.', 'Yes, you may.'],
  ['Sell it as my own cloud?', 'Not without asking us first, if it competes with Happier Cloud. Two years after a version is published, that version is MIT, and you may.', 'In two years you may.'],
];
const HAT = '<g transform="translate(24 -6)"><path d="M2 26q34-14 70 0l4 9q-40-12-78 0z" fill="#23305a"/><path d="M6 26Q10 2 37 2t31 24q-32-12-62 0z" fill="#fffaf0"/><path d="M4 30q34-13 68 0" stroke="#e8b23c" stroke-width="3" fill="none"/></g>';
const captain = guy({ hair: 'short', tint: 5, skin: 1, cloth: '#23305a', extra: 'beard' }, { arm: 'hold' }).replace('viewBox="0 0 120 240"', 'viewBox="0 -10 120 250"').replace(/<\/svg>$/, `${HAT}</svg>`);
const CART = '<svg viewBox="0 0 150 130" width="122" height="106"><path d="M14 10h122l10 30H4z" fill="#d8574b"/><path d="M34 10l-6 30h24l3-30zM78 10l1 30h24l-4-30z" fill="#fff4e2"/><path d="M14 40v70M136 40v70" stroke="#8a5a34" stroke-width="6"/><path d="M8 70h134v36H8z" fill="#c98f52"/><text x="75" y="94" text-anchor="middle">My cloud</text><circle cx="38" cy="114" r="15" fill="#2b2a33"/><circle cx="112" cy="114" r="15" fill="#2b2a33"/></svg>';
const FIELD = `${[[-820, 60, 1], [-250, 34, 0.8], [260, 74, 0.7], [900, 40, 1.1]].map(([x, y, s]) => `<path class="op-cl" transform="translate(${x} ${y}) scale(${s})" d="M0 40c-14-22 14-34 34-24 10-34 66-30 72 0 30-8 52 10 42 24z"/>`).join('')}<path d="M-1200 170q600-34 1200-14t1200-14V640H-1200z" class="op-g1"/><path d="M-1200 250q600-22 1200-10t1200-6V640H-1200z" class="op-g2"/>${each(60, (i) => { const x = -1190 + hash(i, 1) * 2380, y = 214 + hash(i, 2) * 190; return `<g transform="translate(${x} ${y})"><circle r="4" class="op-f${i % 3}"/><path d="M0 4v9" class="op-st"/></g>`; })}`;
/** Who plays: [who, width, row]. The last one has a cart. */
const PLAY = [['claude', 66, 0], ['priya', 70, 1], ['codex', 66, 0], ['ben', 70, 1], ['antigravity', 66, 0], ['ana', 70, 1], ['cart', 122, 0]];
const isGuy = (id) => ['priya', 'ben', 'ana'].includes(id);

export const html = `<div class="wy op-may">${stage(430, FIELD, `${el('op-may__c', 0, 300, captain, 96)}${says('op-may__b', 0, 86, ASKS[0][2])}${PLAY.map(([id, w]) => el('op-may__p', 0, 300, id === 'cart' ? CART : isGuy(id) ? guy(id) : agent(id), w)).join('')}${says('op-may__two', 0, 200, 'See you in two years.')}`)}
  <div class="op-ask" role="group" aria-label="Captain, may I …">${ASKS.map(([ask], i) => `<button type="button" aria-pressed="${i === 0}">${ask}</button>`).join('')}</div><p class="wy-say ed-reserve op-may__a"><span>${ASKS[0][1]}</span>${reserveHTML(ASKS.map((a) => a[1]))}</p></div>`;

const STAY = 3.6;
export function mount(host) {
  const root = host.querySelector('.op-may'), q = (s) => root.querySelector(s), keys = [...root.querySelectorAll('.op-ask button')], players = [...root.querySelectorAll('.op-may__p')], cap = q('.op-may__c'), bubble = q('.op-may__b'), later = q('.op-may__two'), line = q('.op-may__a span');
  // `at` is where everybody stands (0 to 4 steps), and follows the question by itself.
  let ask = 0, since = 0, now = 0, held = false, at = STILL ? 1 : 0;
  const go = (i) => { ask = i; since = now; press(keys, i); set(line, ASKS[i][1]); set(bubble, ASKS[i][2]); };
  keys.forEach((k, i) => { k.onclick = () => { held = true; line.setAttribute('aria-live', 'polite'); go(i); if (STILL) { at = Math.min(4, i + 1); frame(now, 0); } }; });
  function frame(t, dt) {
    now = t; const half = reach(root), near = half < 420, end = Math.min(half - (near ? 60 : 130), 430), start = -Math.min(half - (near ? 40 : 90), 640), u = t - since;
    if (!held && !STILL && u > STAY + (ask === 4 ? 2.4 : 0)) go((ask + 1) % ASKS.length);
    // Four questions, four steps. With the fifth the cart waits, and catches up two years later.
    const goal = ask < 4 ? ask + (u > 0.55 || STILL ? 1 : 0) : 4, step = 1 / 4; at += clamp(goal - at, -dt * 7, dt * 1.7); const mid = at % 1;
    players.forEach((node, i) => {
      const [id, w, row] = PLAY[i], cart = id === 'cart', room = end - start - (near ? 190 : 420), back = i * (near ? 27 : 58), x = start + (cart ? 40 : back) + room * Math.min(1, at * step) * (cart ? 0.55 : 1), hop = Math.abs(Math.sin(mid * Math.PI)) * (cart ? 2 : 13);
      put(node, x, 276 + row * 40 + (cart ? 120 : 0) - hop, { r: Math.sin(mid * Math.PI) * 4, s: (near ? 0.8 : 1) * (1 + row * 0.05) });
      if (cart) put(later, clamp(x, -half + 100, half - 100), 276 + 120 - 98);
    });
    put(cap, end, 322, { r: u < 0.5 && !STILL ? Math.sin(u * 24) * 2 : 0, s: near ? 0.86 : 1 }); put(bubble, near ? Math.min(end, half - 118) : end, near ? 146 : 124); show(bubble, STILL || u > 0.25 ? 1 : 0); show(later, ask === 4 && (STILL || u > 1.4) ? 1 : 0);
  }
  timeline({ el: root, still: 1, frame });
}
