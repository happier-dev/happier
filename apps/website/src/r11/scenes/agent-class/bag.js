// The party is over, and everybody goes home with a bag. Whoever made them, the same nine things are in every one, and of course they check.
// Take out the next thing: it comes out of all the bags at once.
import { AGENT_ROSTER } from '../../agentRoster';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { kid } from './kids.js';

const s = (inside) => `<svg viewBox="0 0 80 80" aria-hidden="true">${inside}</svg>`;
/** [what a child calls it, what it is in Happier, the drawing]. The nine cards below tell the rest, in the same order. */
export const THINGS = [
  ['A yo-yo', 'Hand the thread to another agent, and take it back.', s('<path d="M40 2v26" stroke="#8b7f70" stroke-width="3"/><circle cx="40" cy="50" r="26" fill="#e2574c"/><circle cx="40" cy="50" r="15" fill="#fff4e2"/><circle cx="40" cy="50" r="6" fill="#e2574c"/>')],
  ['Stickers', 'Boards, charts and widgets to put things on.', s('<rect x="10" y="8" width="60" height="64" rx="8" fill="#fffaf0" stroke="#d8cbb4" stroke-width="3"/><circle cx="28" cy="28" r="10" fill="#f0c24b"/><path d="M46 20h16v16H46z" fill="#4f9bd0"/><path d="M28 46l4 8 9 1-6 7 1 8-8-4-8 4 1-8-6-7 9-1z" fill="#e2574c"/><path d="M54 48c8-8 18 4 0 18-18-14-8-26 0-18z" fill="#5fae7a"/>')],
  ['A spare battery', 'When one account runs low, the next one goes on.', s('<rect x="24" y="14" width="32" height="58" rx="7" fill="#3f9b74"/><rect x="33" y="6" width="14" height="10" rx="3" fill="#8b9097"/><path d="M24 34h32v12H24z" fill="#f0c24b"/><path d="M40 20v10M35 25h10" stroke="#fff" stroke-width="4" stroke-linecap="round"/>')],
  ['A shopping list', 'One short script instead of twenty trips.', s('<path d="M18 6h44v64l-7-6-8 6-7-6-7 6-8-6-7 6z" fill="#fffaf0" stroke="#d8cbb4" stroke-width="3" stroke-linejoin="round"/><path d="M28 22h24M28 34h24M28 46h16" stroke="#8b7f70" stroke-width="4" stroke-linecap="round"/>')],
  ['A little spanner', 'Your MCP servers, skills and prompts, set up once.', s('<path d="M54 10a18 18 0 0 0-22 24L12 54a9 9 0 0 0 13 13l20-20a18 18 0 0 0 23-23L57 35l-11-2-2-11z" fill="#8a94a6"/><circle cx="19" cy="60" r="4" fill="#fff"/>')],
  ['A toy car', 'It runs on your laptop, in a sandbox or in the cloud.', s('<path d="M8 50q0-12 12-13l8-13q2-4 7-4h14q5 0 8 4l8 13q9 1 9 11v8H8z" fill="#4f7fd6"/><path d="M34 26h6v12H27zM45 26h6l7 12H45z" fill="#dcebff"/><circle cx="24" cy="56" r="9" fill="#23262f"/><circle cx="58" cy="56" r="9" fill="#23262f"/><circle cx="24" cy="56" r="3.500" fill="#d7dccb"/><circle cx="58" cy="56" r="3.500" fill="#d7dccb"/>')],
  ['A magnifying glass', 'Another agent looks at what this one wrote.', s('<path d="M48 48l20 20" stroke="#8a5a34" stroke-width="11" stroke-linecap="round"/><circle cx="33" cy="33" r="23" fill="#dcf0ff" stroke="#f0b63c" stroke-width="7"/><path d="M22 28q5-8 13-8" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/>')],
  ['Dominoes', 'Say yes to the first one, and the steps follow.', s('<g stroke="#fff" stroke-width="2"><rect x="8" y="16" width="16" height="50" rx="3" fill="#23262f"/><rect x="32" y="17" width="16" height="50" rx="3" fill="#23262f" transform="rotate(14 40 67)"/><rect x="50" y="22" width="16" height="50" rx="3" fill="#23262f" transform="rotate(38 58 70)"/></g><g fill="#fff"><circle cx="16" cy="28" r="3"/><circle cx="16" cy="54" r="3"/></g>')],
  ['A toy phone', 'Answer it from the sofa, the train or the queue.', s('<rect x="22" y="4" width="36" height="72" rx="9" fill="#f0c24b"/><rect x="28" y="14" width="24" height="24" rx="4" fill="#fffaf0"/><g fill="#c98a1a"><circle cx="31" cy="48" r="3.500"/><circle cx="40" cy="48" r="3.500"/><circle cx="49" cy="48" r="3.500"/><circle cx="31" cy="59" r="3.500"/><circle cx="40" cy="59" r="3.500"/><circle cx="49" cy="59" r="3.500"/></g>')],
];
const PARTY = '<path d="M50-24L78 24q-28 9-56 0z" fill="var(--p)"/><path d="M37 0l26 8M30 13l42 7" stroke="#fff" stroke-width="5" opacity=".7"/><circle cx="50" cy="-25" r="7" fill="#fff4e2"/>';
const PAPER = ['#e2574c', '#4f9bd0', '#f0c24b', '#5fae7a', '#8a63c9'], WHO = ['pi', 'opencode', 'cursor', 'claude', 'codex', 'antigravity', 'kimi', 'grok', 'copilot'].map((id) => AGENT_ROSTER.find((a) => a.id === id));
const BAG = '<svg viewBox="0 0 70 76" aria-hidden="true"><path d="M22 22q0-18 13-18t13 18" fill="none" stroke="#8b7f70" stroke-width="4"/><path d="M6 20l6-5 6 5 6-5 6 5 6-5 6 5 6-5 6 5 6-5 4 4v48q0 5-5 5H11q-5 0-5-5z" fill="var(--p)"/><path d="M20 40h30M20 52h30" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".6"/></svg>';

export const html = `<div class="gb"><div class="gb__s"><div class="gb__f" aria-hidden="true"></div><ul aria-hidden="true">${WHO.map((a, i) => `<li style="--p:${PAPER[i % 5]};--i:${i - 4}">${kid(a, { hat: PARTY, up: true })}<i class="gb__b">${BAG}</i><i class="gb__t">${THINGS[0][2]}</i></li>`).join('')}</ul><p class="gb__q" aria-hidden="true">Did you get one, too?</p><p class="gb__a" aria-hidden="true">Same as yours.</p></div>
  <p class="gb__w"><b>${THINGS[0][0]}.</b> <span>${THINGS[0][1]}</span></p><button type="button" class="gb__k go">What else is in it?</button></div>`;

const EVERY = 3.4;
export function mount(host) {
  const el = host.querySelector('.gb'), kids = [...el.querySelectorAll('li')].map((n) => ({ n, thing: n.querySelector('.gb__t') })), word = el.querySelector('.gb__w'), ask = el.querySelector('.gb__q'), same = el.querySelector('.gb__a');
  let at = 0, from = STILL ? -9 : 0, held = false, scene;
  const take = (i) => { at = i % THINGS.length; from = scene ? scene.t : from; kids.forEach((k) => { k.thing.innerHTML = THINGS[at][2]; }); set(word.firstElementChild, `${THINGS[at][0]}.`); set(word.lastElementChild, THINGS[at][1]); };
  scene = timeline({ el, still: 0, frame(t) {
    if (!STILL && t - from > EVERY * (held ? 2.4 : 1)) { held = false; take(at + 1); }
    const u = t - from;
    kids.forEach((k, i) => {
      const v = STILL ? 1 : clamp((u - Math.abs(i - 3) * 0.05) / 0.42), up = 1 + 1.9 * (v - 1) ** 3 + 0.9 * (v - 1) ** 2; k.thing.style.transform = `translateY(${((1 - up) * 74).toFixed(1)}px) scale(${(0.35 + 0.65 * ease(v)).toFixed(3)}) rotate(${(STILL ? 0 : Math.sin(t * 2 + i) * 5).toFixed(1)}deg)`; k.thing.style.opacity = v > 0.05 ? 1 : 0;
      // Two of them look into each other's bag to be sure.
      const peeks = !STILL && u > 1 && u < 2.7 ? ease((u - 1) / 0.3) * (1 - ease((u - 2.4) / 0.3)) : 0, lean = i === 3 ? peeks * 9 : i === 4 ? peeks * -6 : 0; k.n.style.transform = `translate(${(lean * 1.5).toFixed(1)}px, ${(STILL ? 0 : -Math.abs(Math.sin(t * 2.2 + i * 0.9)) * 5).toFixed(1)}px) rotate(${lean.toFixed(1)}deg)`;
    });
    ask.toggleAttribute('data-off', !(STILL || (u > 1.1 && u < 3.1))); same.toggleAttribute('data-off', !(STILL || (u > 1.8 && u < 3.1)));
  } });
  el.querySelector('.gb__k').onclick = () => { held = true; take(at + 1); scene.redraw(); };
  return scene;
}
