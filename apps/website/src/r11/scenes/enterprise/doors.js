// The automatic doors of a shopping street, one for each tool the company has connected. They open for everybody who works here, person or agent, and
// nobody carries a key. Connect one more, and it opens for all of them. For the man with the vacuum cleaner they stay shut.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { person, sign, somebody } from '../teams/people.js';
import { keys, robot, say, tell, wear } from './parts.js';

const GAP = 236;
/** [mark, its name, its colour, where it stands] */
const DOORS = [['slack', 'Slack', '#7a4b86', -2], ['github', 'GitHub', '#3d4654', -1], ['linear', 'Linear', '#5a63c8', 0], ['sentry', 'Sentry', '#8a5a7c', 1], ['posthog', 'PostHog', '#c9702f', 2]];
const VAC = '<path d="M112 116c22 20 20 60 34 88" fill="none" stroke="#50555f" stroke-width="7" stroke-linecap="round"/><path d="M126 206h44l6 26h-54z" fill="#c8343f"/><circle cx="133" cy="232" r="8" fill="#25272d"/><circle cx="166" cy="232" r="8" fill="#25272d"/>', TIE = '<path d="M60 88l-6 8 6 34 6-34z" fill="#c8343f"/>';
/** Who comes by: [figure, which door, from which side, when] */
const PEOPLE = [['maya', 1, -1, 0], ['#claude', 0, -1, 0.5], [6, 3, 1, 0.9], ['#codex', 2, 1, 1.5], ['jules', 3, 1, 2.1], [15, 1, -1, 2.6], ['#opencode', 4, 1, 3.1], ['priya', 2, -1, 3.6], [21, 0, -1, 4.2], ['#antigravity', 1, -1, 4.8], ['ben', 4, 1, 5.3], [9, 2, 1, 5.8]], LAP = 6.6, WALK = 2.2;
const draw = (who) => (typeof who === 'string' && who[0] === '#' ? robot(who.slice(1)) : person(typeof who === 'number' ? somebody(who) : who, { full: true }));
const PRESS = ['Everybody who works here', 'Connect one more', 'Somebody from outside'];
const SAYS = [
  '<b>It opens, for people and for agents.</b> Whoever works here has the tools of the company, on every computer, without asking for a key.',
  '<b>Connected once, open for all.</b> Nobody has to set it up a second time, and nobody reads a page of instructions.',
  '<b>For him it stays shut.</b> The same goes for a colleague from the day you take them off the Team.',
];
export const html = `<div class="en en-do" data-n="0"><div class="en-stage" style="--h:396"><div class="en-world"><i class="en-do__h" aria-hidden="true"></i>${DOORS.map(([id, name, c, at], i) => `<div class="en-do__d" style="left:${at * GAP}px;--c:${c}"${i < 4 ? ' data-in' : ''}><b><svg viewBox="0 0 24 24" aria-hidden="true">${sign(id, 0, 0, 24, '#fff')}</svg>${name}</b><i aria-hidden="true"><u></u><u></u></i></div>`).join('')}<i class="en-do__g" aria-hidden="true"></i>
    ${PEOPLE.map(([who]) => `<i class="en-do__p" aria-hidden="true">${draw(who)}</i>`).join('')}<i class="en-do__x" aria-hidden="true">${wear(person({ hair: 'swoop', tint: 5, skin: 0, cloth: '#6b7f5c', extra: '' }, { full: true, arm: 'hold' }), TIE + VAC)}</i><p class="en-bub en-do__q" aria-hidden="true">But it’s a very good vacuum cleaner!</p></div></div>
  ${keys('Who comes to the door', PRESS, 0)}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-do'), doors = [...el.querySelectorAll('.en-do__d')], people = [...el.querySelectorAll('.en-do__p')], man = el.querySelector('.en-do__x'), plea = el.querySelector('.en-do__q'), buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span');
  let n = 0, since = 0, held = false, open = [0, 0, 0, 0, 0];
  const pick = (i, t) => { n = i; since = t; el.dataset.n = i; press(buttons, i); tell(told, SAYS[i]); if (i === 1) doors[4].toggleAttribute('data-in', true); if (i === 0 && !held) doors[4].toggleAttribute('data-in', false); };
  const scene = timeline({ el, still: 3, frame(t, dt) {
    if (!STILL && !held && t - since > 5) pick((n + 1) % 3, t); const u = STILL ? 2.2 : t - since, want = [0, 0, 0, 0, 0], x = STILL ? 2 : t + 1.5;
    PEOPLE.forEach(([, door, side, late], i) => {
      const v = (((x - late) % LAP) + LAP) % LAP, there = DOORS[door][3] * GAP, shut = !doors[door].hasAttribute('data-in') || (n === 2 && door === 2), k = clamp(v / WALK), into = clamp((v - WALK) / 0.55), node = people[i];
      node.style.opacity = shut || v > WALK + 0.55 ? 0 : (clamp(v * 5) * (1 - clamp((into - 0.5) * 2))).toFixed(2);
      node.style.transform = `translate(${lerp(there + side * 300, there, ease(k)).toFixed(1)}px, ${(-(STILL ? 0 : Math.abs(Math.sin(v * 9 + i))) * 6 * (1 - into) - into * 12).toFixed(1)}px) scale(${(1 - into * 0.14).toFixed(3)})`; if (!shut && v > WALK - 0.45 && v < WALK + 0.6) want[door] = 1;
    });
    // He walks up, nothing opens, his nose finds the glass, and he makes his offer.
    const go = clamp(u / 1.1), bump = u > 1.1 && u < 1.5 ? Math.sin(((u - 1.1) / 0.4) * Math.PI) : 0; man.style.opacity = n === 2 ? 1 : 0; man.style.transform = `translate(${(lerp(-330, -14, ease(go)) - bump * 26).toFixed(1)}px, ${(go < 1 && !STILL ? -Math.abs(Math.sin(u * 10)) * 6 : 0).toFixed(1)}px) rotate(${(-bump * 7).toFixed(1)}deg)`; plea.toggleAttribute('data-on', n === 2 && u > 1.5); if (n === 2) want[2] = 0;
    open = open.map((o, i) => (STILL ? want[i] : o + (want[i] - o) * Math.min(1, dt * 11))); doors.forEach((d, i) => d.style.setProperty('--o', open[i].toFixed(3)));
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i, scene.t); scene.redraw(); }; });
}
