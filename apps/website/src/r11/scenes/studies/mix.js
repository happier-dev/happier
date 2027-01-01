// Put your own team together: how many, who leads, may they talk. The drawing follows, and one line says what studies found about it. Every choice is allowed, also the ones
// that did badly: that is the point. The first state is what Happier starts with when a job can be split.
import { press } from '../scene.js';
import { arrangement, mountReplays } from './replay.js';

const ROWS = [['How many', ['One', 'Three', 'Five', 'Nine'], 1], ['Who leads', ['One of them', 'Nobody'], 0], ['May they talk to each other?', ['Only with the lead', 'Yes'], 0]], MANY = [1, 3, 5, 9];
const SAY = {
  alone: ['One agent.', 'Good for small things and for work that goes step by step. It’s also the cheapest.', 'split'],
  lead: ['A lead, and a part for each.', 'This is how Happier starts when a job can be split. In the study on finances, it did best.', 'split'],
  talk: ['A lead, and helpers who write to each other.', 'It came first at Letta. It’s worth it when they’re looking for something, and hardly when each has a part of its own.', 'talk'],
  apart: ['Side by side, without a word.', 'Good for fresh opinions, or to let several try the same thing. Then somebody has to pick.', 'attempts'],
  equals: ['All equal, and they talk.', 'Here studies disagree. With a shared notebook it went well, without a plan it went badly. Want to see for yourself? Go ahead.', 'hand-out'],
};
const which = ([many, lead, talk]) => (many === 0 ? 'alone' : lead === 0 ? (talk === 0 ? 'lead' : 'talk') : talk === 0 ? 'apart' : 'equals');
const draw = (at) => `<div class="rp" data-say=""><span class="rp-a" data-how="yes">${arrangement(which(at), which(at) === 'lead' || which(at) === 'talk' ? Math.max(1, MANY[at[0]] - 1) : MANY[at[0]])}</span><p class="rp-s"><span></span></p></div>`;
const line = (at) => { const [name, text, to] = SAY[which(at)]; return `<b>${name}</b> ${text} <a href="#${to}">What was tried</a>`; };
const first = ROWS.map((r) => r[2]);
export const html = `<div class="mx"><div class="mx-d" aria-hidden="true">${draw(first)}</div><div class="mx-r">${ROWS.map(([name, options, at]) => `<div><h3>${name}</h3><div class="ac-k" role="group" aria-label="${name}">${options.map((o, i) => `<button type="button" aria-pressed="${i === at}">${o}</button>`).join('')}</div></div>`).join('')}<p class="mx-l" aria-live="polite"><span>${line(first)}</span></p></div></div>`;
export function mount(host) {
  const el = host.querySelector('.mx'), box = el.querySelector('.mx-d'), text = el.querySelector('.mx-l span'), groups = [...el.querySelectorAll('.ac-k')].map((g) => [...g.children]), at = [...first];
  const show = () => { groups.forEach((g, k) => { press(g, at[k]); g.forEach((b) => { b.disabled = k > 0 && at[0] === 0; }); }); groups[2][0].textContent = at[1] === 0 ? 'Only with the lead' : 'No'; box.innerHTML = draw(at); text.innerHTML = line(at); mountReplays(box); };
  groups.forEach((g, k) => g.forEach((b, i) => { b.onclick = () => { at[k] = i; show(); }; })); show();
}
