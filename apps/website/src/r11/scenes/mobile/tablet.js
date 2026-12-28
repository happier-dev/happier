// The same conversation with room around it: the real app on an iPad. On a phone it stays at a size you can read, and slides under your thumb.
import { tabletHTML } from '../../engines/phone.js';
import { facts } from '../markup.js';
import { press } from '../scene.js';
import { themed } from './os.js';

const VIEWS = [
  { file: 'ipad.session-view.hero', label: 'Sessions and chat', cap: 'Your sessions stay beside the chat, with Needs you at the top.', alt: 'Happier on iPad: My work with Needs you, Working and Sessions beside the Make webhook retries idempotent session' },
  { file: 'ipad.session-companion', label: 'Chat and companion', cap: 'Hide the list and the companion shows the plan and what changed, next to the chat.', alt: 'Happier on iPad: the session beside its companion, with the session summary, 2 changed files and the plan at 2 of 4' },
];
export const html = `<div class="tb"><div class="ed-seg" role="group" aria-label="iPad layout">${VIEWS.map((v, i) => `<button type="button" aria-pressed="${!i}">${v.label}</button>`).join('')}</div>
  <p class="tb__c">${VIEWS.map((v, i) => `<span${i ? '' : ' data-on'}>${v.cap}</span>`).join('')}</p>
  <div class="tb__s" tabindex="0" role="group" aria-label="The iPad screen">${tabletHTML(VIEWS.map((v, i) => `<div class="tb__v"${i ? '' : ' data-on'}>${themed(`real/${v.file}`, 2360, 1640, v.alt)}</div>`).join(''))}</div>
  ${facts([['Everything beside the chat', 'Your sessions, details, diffs and the review stay on screen while the agent works.'], ['A terminal where you want it', 'Dock it at the bottom or at the side. A phone gets a terminal made for thumbs instead.'], ['iPad and Android tablets', 'The wide layout appears by itself. With a keyboard attached, Enter can send and Shift+Enter starts a new line.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.tb'), buttons = [...el.querySelectorAll('button')], says = [...el.querySelector('.tb__c').children], views = [...el.querySelectorAll('.tb__v')], strip = el.querySelector('.tb__s');
  buttons.forEach((b, i) => { b.onclick = () => { press(buttons, i); for (const list of [says, views]) list.forEach((x, k) => x.toggleAttribute('data-on', k === i)); strip.scrollTo({ left: i ? strip.scrollWidth : 0, behavior: 'smooth' }); }; });
}
