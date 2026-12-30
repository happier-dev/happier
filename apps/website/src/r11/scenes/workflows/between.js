// A sandwich. The upper half of the bread is what starts the workflow, the lower half is where it is done, and you put anything in between:
// sixteen fillings, as many as you like, in any order. The latest one says what it is.
import { STILL, press, timeline } from '../scene.js';
import { sign } from './signs.js';

/** Each part: its sign, its name, what it is, and how it looks between the bread. */
const KINDS = [
  ['What a step can be', [
    ['agent', 'An agent', 'Any agent and model, in a session or in the background. It gives back text, exact fields, a yes or no, one of your choices, or a score.', 'ham'],
    ['code', 'Code', 'JavaScript that reads earlier results and returns new ones. It can also call Happier’s Actions and your MCP tools. It has 30 seconds, or the time limit you set.', 'cheese'],
    ['command', 'A command', 'Runs on the machine you chose. Earlier results arrive as JSON, never as part of the command, and its output is kept.', 'cucumber'],
    ['action', 'An Action', 'Deploy, create a Task, send a message, read a shared number: any Happier Action, also from a plugin.', 'tomato'],
    ['hook', 'A webhook', 'A step that posts JSON to any service, keeps the response and fails on an error status.', 'egg'],
    ['you', 'Wait for you', 'Ask a person mid-Run for a yes, a value or one of your named choices, with a reason and links if you want them.', 'cheese'],
    ['flow', 'Run a workflow', 'Another Workflow as one step. It takes inputs and gives back one result.', 'ham'],
    ['finish', 'Finish', 'End here quietly when there is nothing to do. History keeps the reason.', 'salad']]],
  ['What holds steps together', [
    ['fork', 'If', 'Reads one exact result, such as “passed is no”, and chooses the way.', 'salad'],
    ['lanes', 'Side by side', 'Lanes that run at the same time, as many at once as you allow. One can fail while the others go on.', 'tomato'],
    ['again', 'Repeat', 'A number of times, until something is true, until a judge says done, or once for every item in a list.', 'onion'],
    ['sweep', 'Group and Always', 'Steps that belong together, with a cleanup that runs however they end.', 'cucumber']]],
  ['What every step can have', [
    ['live', 'Another try', 'Say how often a step may try again before it counts as failed.', 'egg'],
    ['shield', 'A plan for failure', 'Stop the Run, go on without the result, or run steps of its own that receive the error.', 'onion'],
    ['only', 'Only when', 'Run it only if a condition holds. A <a class="ed-inline-link" href="/features/channels">Notify me step</a> can stay quiet unless the agent reported something.', 'salad'],
    ['hold', 'Pause for review', 'Hold the result until a person has read it. Later steps get the version you approve.', 'cheese']]],
];
const ALL = KINDS.flatMap(([, items]) => items), FIRST = [2, 8, 0, 9, 5], MOST = 9;
const layer = (i) => `<li data-l="${ALL[i][3]}"><span>${sign(ALL[i][0])}${ALL[i][1]}</span></li>`;
const shelf = (from, to) => KINDS.slice(from, to).map(([title, items]) => `<div role="group" aria-label="${title}"><h3>${title}</h3>${items.map((x) => `<button type="button" data-i="${ALL.indexOf(x)}" aria-pressed="${ALL.indexOf(x) === FIRST[0]}">${sign(x[0])}${x[1]}</button>`).join('')}</div>`).join('');

export const html = `<div class="bt"><div class="bt__s">${shelf(0, 1)}</div>
  <div class="bt__m"><p class="bt__top">Every morning at 9</p><ol aria-label="In between">${FIRST.map(layer).join('')}</ol><p class="bt__end">Done</p></div>
  <div class="bt__s">${shelf(1, 3)}</div>
  <ul class="bt__t">${ALL.map(([, name, text], i) => `<li${i === FIRST[0] ? ' data-on' : ''}><b>${name}.</b> ${text}</li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.bt'), buttons = [...el.querySelectorAll('.bt__s button')], pile = el.querySelector('ol'), texts = [...el.querySelectorAll('.bt__t li')], SELF = [10, 1, 5, 11, 3, 13, 6, 12, 4, 15, 14, 7]; let held = 0, next = 0.3, beat = 0;
  const top = () => el.style.setProperty('--n', pile.children.length);
  /** Put one more part under the upper bread. It comes flying from its place on the shelf; when the bread can't close any more, the lowest one goes. */
  function add(i) {
    press(buttons, buttons.findIndex((b) => +b.dataset.i === i)); texts.forEach((t, k) => t.toggleAttribute('data-on', k === i));
    const t = document.createElement('template'); t.innerHTML = layer(i); const node = t.content.firstChild; pile.prepend(node); if (pile.children.length > MOST) pile.lastElementChild.remove(); top();
    if (STILL) return; const from = buttons.find((b) => +b.dataset.i === i).getBoundingClientRect(), to = node.getBoundingClientRect(); node.animate([{ transform: `translate(${from.x + from.width / 2 - to.x - to.width / 2}px,${from.y - to.y}px) scale(.35)`, opacity: 0.4 }, { transform: 'translateY(-34px)', opacity: 1, offset: 0.7 }, { transform: 'none' }], { duration: 620, easing: 'cubic-bezier(.3, .7, .3, 1)' });
  }
  const scene = timeline({ el, still: 1, frame(t) { if (STILL || t < next || t < held) return; next = t + 2.2; if (beat && beat % SELF.length === 0) { pile.innerHTML = FIRST.map(layer).join(''); top(); } add(SELF[beat % SELF.length]); beat += 1; } });
  buttons.forEach((b) => { b.onclick = () => { held = scene.t + 22; add(+b.dataset.i); }; }); top();
}
