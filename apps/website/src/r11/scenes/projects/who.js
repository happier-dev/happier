// Who gets what. The labels from the garage again: choose who comes in, and the ones they get light up. A team gets the recipe, never your kitchen.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';
import { keys } from './parts.js';

/** Each thing, and who has it: you, your team through the shared source, one guest. */
const THINGS = [['Name and address', 'yt'], ['Setup', 'yt'], ['Documents you attach', 'yt'], ['Dashboards you attach', 'yt'], ['How sessions start', 'yt'], ['One session you pick', 'yg'], ['All your sessions', 'y'], ['Your copy of the code', 'y'], ['Your changes', 'y'], ['Your comments', 'y'], ['Your computers', 'y'], ['The values of secrets', 'y']];
const WHO = [['y', 'Just you', '<b>It’s yours.</b> Nobody sees a project until you share something of it.'], ['t', 'Your team', '<b>They get the recipe.</b> Everybody opens the code with a Git account of their own, and works in a copy of their own.'], ['g', 'One guest', '<b>One conversation, and nothing around it.</b> A page, a dashboard or a computer can be shared by itself, too.']];
export const html = `<div class="wo"><ul>${THINGS.map(([name, has]) => `<li${has.includes('t') ? ' data-on' : ''}>${name}</li>`).join('')}</ul><div class="pj-f">${keys('Who comes in', WHO.map((w) => w[1]), 1)}<p class="ed-reserve"><span aria-live="polite">${WHO[1][2]}</span>${reserveHTML(WHO.map((w) => w[2]))}</p></div></div>`;
export function mount(host) {
  const labels = [...host.querySelectorAll('.wo li')], buttons = [...host.querySelectorAll('.wo .pj-k button')], line = host.querySelector('.wo .pj-f p span');
  const show = (i) => { press(buttons, i); line.innerHTML = WHO[i][2]; labels.forEach((l, k) => { l.style.transitionDelay = `${k * 24}ms`; l.toggleAttribute('data-on', THINGS[k][1].includes(WHO[i][0])); }); };
  // One after the other, until somebody chooses.
  if (!STILL) line.setAttribute('aria-live', 'off');
  let used = STILL, step = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-pressed') === 'true')), due = 0.4;
  buttons.forEach((b, i) => { b.onclick = () => { used = true; line.setAttribute('aria-live', 'polite'); show(i); }; });
  timeline({ el: host.querySelector('.wo'), frame(t) { if (used || t < due) return; show(step = (step + 1) % WHO.length); due = t + 3.2; } });
}
