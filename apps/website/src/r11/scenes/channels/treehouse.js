// A tree house with three decks. You decide who may come up, and you set the ladder: it ends at the deck you choose, so nobody gets higher
// than that. Somebody new has to know the password and waits at the foot of the tree until you say yes; a raccoon isn't on the list.
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';
import { keys, who } from './parts.js';

/** From the ground up, in px from the top of the stage. The words are the app's own. */
const DECKS = [
  { y: 392, name: 'Read only', why: 'They can ask your agent anything. Nothing gets changed.' },
  { y: 268, name: 'Asks when needed', why: 'The agent works with them, and asks before anything else. Every new link starts here.' },
  { y: 144, name: 'Auto-accepts safe edits', why: 'Safe edits go through by themselves. For people you’d hand your keyboard to.' },
];
const GROUND = 510, LADDER = 92, START = 1, NEW = 2, SPOTS = [-138, -84, -26];
const FRIENDS = ['ana', 'jonas', 'sam'];
const leaves = (list) => list.map(([x, y, r, k]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="var(--g${k})"/>`).join('');
const TREE = `<svg class="cth__tree" viewBox="0 0 900 560" aria-hidden="true"><g>${leaves([[250, 104, 96, 1], [650, 100, 96, 1], [380, 84, 82, 1], [530, 84, 84, 1], [130, 116, 66, 1], [774, 114, 70, 1]])}</g>
  <path d="M396 520C416 420 412 250 408 60h84c-4 190-6 360 18 460q-56 16-114 0z" fill="var(--wood)"/><path d="M470 60h22c-4 190-6 360 18 460l-34 8C456 380 470 200 470 60z" fill="rgba(0,0,0,.16)"/>
  <path d="M414 200C340 180 300 140 280 80M488 190C560 170 610 130 630 70" fill="none" stroke="var(--wood)" stroke-width="22" stroke-linecap="round"/>
  <g>${leaves([[310, 66, 58, 2], [590, 66, 62, 2], [200, 90, 52, 2], [710, 86, 56, 2], [450, 52, 48, 2], [360, 48, 30, 3], [636, 80, 34, 3], [240, 112, 30, 3], [780, 110, 28, 3]])}</g></svg>`;
/** Two more conversations further off, each with a ladder of its own. */
const OTHERS = [{ x: -1, name: '#support', deck: 262, folk: ['ben', 'alex'], note: 'Read only' }, { x: 1, name: 'You, in Telegram', deck: 176, folk: ['maya'], note: 'Auto-accepts safe edits' }];
const small = (o) => `<div class="cth__o2" style="--x:${o.x}"><svg viewBox="0 0 400 390" aria-hidden="true">${leaves([[110, 92, 74, 1], [290, 92, 76, 1], [200, 76, 74, 1], [150, 74, 46, 2], [262, 66, 44, 2], [200, 110, 40, 2]])}<path d="M178 372c12-80 10-160 8-260h34c-2 100-2 180 14 260z" fill="var(--wood)"/><path d="M96 ${o.deck}h208v9H96z" fill="var(--plank)"/><path d="M96 ${o.deck + 9}h208v4H96z" fill="var(--plank-2)"/>
  <path d="M258 ${o.deck}V372M280 ${o.deck}V372${Array.from({ length: Math.floor((364 - o.deck) / 14) }, (_, i) => `M258 ${o.deck + 10 + i * 14}h22`).join('')}" stroke="#e9c993" stroke-width="4"/></svg>${o.folk.map((id, i) => `<i style="left:${30 + i * 12}%;top:${(o.deck / 390) * 100}%">${person(who(id), { full: true })}</i>`).join('')}<p><b>${o.name}</b>${o.note}</p></div>`;
const RACCOON = '<svg viewBox="0 0 150 110" aria-hidden="true"><path d="M96 92c34 8 52-14 46-44" fill="none" stroke="#6d7278" stroke-width="18" stroke-linecap="round"/><path d="M128 82l12 10M137 66l13 5M137 50l12-3" stroke="#33373c" stroke-width="7"/><path d="M24 108c-4-40 18-58 44-58s46 20 42 58z" fill="#7d838a"/><path d="M26 28l6-22 20 14M88 20l20-14 6 22" fill="#5b6067"/><path d="M22 44c0-30 24-36 48-36s48 6 48 36c0 24-26 38-48 38S22 68 22 44z" fill="#8f959c"/><path d="M24 44c14-14 32-12 44 2 14-14 34-16 48-2-8 20-30 20-46 8-16 12-38 12-46-8z" fill="#2f3337"/><g class="eyes"><circle cx="49" cy="46" r="6.5" fill="#fff"/><circle cx="91" cy="46" r="6.5" fill="#fff"/><circle cx="50" cy="45" r="3.4" fill="#111"/><circle cx="92" cy="45" r="3.4" fill="#111"/></g><ellipse cx="70" cy="66" rx="7" ry="5" fill="#1b1d20"/></svg>';

export const html = `<div class="cth" data-limit="${START}"><div class="cth__s"><div class="cth__far" aria-hidden="true"></div>${OTHERS.map(small).join('')}${TREE}
    <div class="cth__o"><i class="cth__h" aria-hidden="true"></i>${DECKS.map((d, i) => `<p class="cth__d" data-deck="${i}" style="top:${d.y}px"><span>${d.name}</span></p>`).join('')}<i class="cth__l" style="top:${DECKS[START].y}px;height:${GROUND - DECKS[START].y}px"></i>
      ${FRIENDS.map((id, i) => `<div class="cth__p" style="transform:translate(${i === NEW ? -118 : SPOTS[i]}px, ${i === NEW ? GROUND : DECKS[START].y}px)">${person(who(id), { full: true })}</div>`).join('')}
      <div class="cth__b"><p><small>Sam writes in #releases</small><code>/pair H7K2-9P4M</code></p><button type="button" class="go">Let Sam up</button></div>
      <div class="cth__r">${RACCOON}<p>Not on your list</p></div></div></div>
  ${keys('The most the agent may do for them', DECKS.map((d) => d.name), START)}<p class="cth__t ed-reserve"><span aria-live="polite">${DECKS[START].why}</span>${reserveHTML(DECKS.map((d) => d.why))}</p></div>`;

/** Seconds, while nobody touches it: Sam is let up, then the ladder is set lower, higher, and back. */
const PLAY = [[3.4, 'yes'], [6.4, 0], [9.6, 2], [12.8, 1], [15.6, 'again']];
export function mount(host) {
  const el = host.querySelector('.cth'), folk = [...el.querySelectorAll('.cth__p')], ladder = el.querySelector('.cth__l'), bubble = el.querySelector('.cth__b'), yes = bubble.querySelector('button'), buttons = [...el.querySelectorAll('.c-keys button')], told = el.querySelector('.cth__t span');
  const foot = () => (innerWidth < 1024 ? -118 : -170);
  const at = FRIENDS.map((_, i) => (i === NEW ? { x: STILL ? foot() : -900, y: GROUND } : { x: SPOTS[i], y: DECKS[START].y })); let limit = START, inside = false, held = false, began = 0, done = 0;
  const pick = (i) => { limit = i; el.dataset.limit = i; press(buttons, i); set(told, DECKS[i].why); ladder.style.top = `${DECKS[i].y}px`; ladder.style.height = `${GROUND - DECKS[i].y}px`; };
  const letUp = () => { inside = true; };
  const scene = timeline({ el, still: 0, frame(t, dt) {
    if (!STILL && !held) { while (done < PLAY.length && t - began > PLAY[done][0]) { const what = PLAY[done][1]; done += 1; if (what === 'yes') letUp(); else if (what === 'again') { began = t; done = 0; inside = false; at[NEW].x = -900; at[NEW].y = GROUND; } else pick(what); } }
    folk.forEach((f, i) => {
      const p = at[i], guest = i === NEW && !inside, ty = guest ? GROUND : DECKS[limit].y, tx = guest ? foot() : SPOTS[i]; let go = 0;
      if (STILL) { p.x = tx; p.y = ty; }
      else if (Math.abs(p.y - ty) > 1) { if (Math.abs(p.x - LADDER) > 1) { p.x += clamp(LADDER - p.x, -330 * dt, 330 * dt); go = 1; } else { p.y += clamp(ty - p.y, -230 * dt, 230 * dt); go = 2; } }
      else if (Math.abs(p.x - tx) > 1) { p.x += clamp(tx - p.x, -330 * dt - (p.x < -400 ? 600 * dt : 0), (p.x < -300 ? 900 : 330) * dt); go = 1; }
      const tilt = go ? Math.sin(t * (go === 2 ? 16 : 13) + i) * (go === 2 ? 5 : 4) : Math.sin(t * 1.3 + i * 2) * 1; f.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y - (go === 1 ? Math.abs(Math.sin(t * 13 + i)) * 4 : 0)).toFixed(1)}px) rotate(${tilt.toFixed(1)}deg)`;
    });
    const waits = !inside && Math.abs(at[NEW].x - foot()) < 4; bubble.toggleAttribute('data-in', waits); yes.disabled = !waits;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i); scene.redraw(); }; }); yes.onclick = () => { held = true; letUp(); scene.redraw(); };
}
