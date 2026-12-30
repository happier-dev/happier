// Over the roofs, just before seven. The sun comes up, the clock says seven, and the rooster crows the morning brief into the house you choose:
// the chat you already have, a new mail, a new thread or a new topic. Somebody at the window answers, and the rooster answers back.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { app, keys, who } from './parts.js';

const HOUSES = [
  { id: 'slack', by: 'ana', key: 'Into a chat you have', where: '#releases', how: 'The brief goes into the linked chat, beside everything else that is said there.' },
  { id: 'email', by: 'mara', key: 'A new email', where: 'releases@acme.dev', how: 'A new email thread, as text and HTML. Recipients come from the link; an agent can never invent an address.' },
  { id: 'discord', by: 'rin', key: 'A new thread', where: '#release-0-3', how: 'A new public thread in the channel you linked, for everybody who can read it.' },
  { id: 'telegram', by: 'omar', key: 'A new topic', where: 'Ops on-call', how: 'A new topic in your forum group. Only the people you chose get an answer.' },
];
const SAYS = 'Yes. I left the cap at 8 s and added a reminder to Thursday’s brief.';
const ROOSTER = `<svg viewBox="0 0 210 200" aria-hidden="true"><path d="M58 128C18 120 2 86 10 44c16 12 20 26 24 38-4-26 0-46 14-62 8 20 8 36 8 52 6-18 14-28 28-34 0 24-2 40-10 56z" fill="#1f5b57"/><path d="M56 124C34 112 26 92 28 70c14 10 20 24 26 36 0-20 6-34 16-44 4 18 2 34-2 48z" fill="#3a8c7d"/>
  <path d="M104 160l-6 32M126 160l4 32M88 193h20M122 193h20" fill="none" stroke="#e9a93a" stroke-width="6" stroke-linecap="round"/><path d="M50 112c6 44 34 58 66 56 34-2 52-28 48-62-26 22-72 26-114 6z" fill="#fff6e4"/><path d="M80 118c10 24 34 32 60 22-6 18-52 24-66-8z" fill="#e4c99a"/>
  <g class="head"><path d="M112 122c4-30 10-60 34-66 20-4 34 12 32 34-2 24-8 40-24 52z" fill="#fff6e4"/><path d="M136 60c-8-8-6-20 4-22 0-10 14-14 18-4 8-6 18 0 14 10 8 2 8 14-2 18z" fill="#e0433b"/><path class="up" d="M176 76l30-2-26 16z" fill="#f0b03f"/><path class="down" d="M176 84l22 8-22 6z" fill="#d6932b"/><path d="M170 96c8 2 10 18 2 22-10-2-10-16-2-22z" fill="#e0433b"/><circle cx="162" cy="74" r="4.6" fill="#1d1a18"/></g></svg>`;
const house = (h, i) => `<li class="cro__h cro__h--${h.id}" data-n="${i}"${i ? '' : ' data-on'}><div class="cro__m"><p class="cro__c">${app(h.id)}<b>${h.where}</b><span><b>Morning brief · Tue 07:00</b>4 merges · 2 staging deploys · no incidents · 1 decision waiting</span></p>
    <p class="cro__c cro__c--me"><span><b>${who(h.by).name}</b>Can we hold the retry cap at 8 s until Thursday?</span></p></div><i class="cro__p">${app(h.id)}</i><i class="cro__d">${person(who(h.by))}</i></li>`;

export const html = `<div class="cro" data-s="answer"><div class="cro__s"><i class="cro__u"></i><ul>${house(HOUSES[0], 0)}${house(HOUSES[1], 1)}<li class="cro__h cro__h--me"><p class="cro__a">${SAYS}</p><i class="cro__r">${ROOSTER}<span>${mark('claude')}</span></i><i class="cro__o"><b></b><b></b><b></b></i><p class="cro__k">07:00</p></li>${house(HOUSES[2], 2)}${house(HOUSES[3], 3)}</ul></div>
  ${keys('Where the brief goes', HOUSES.map((h) => h.key))}<p class="cro__t ed-reserve"><span aria-live="polite">${HOUSES[0].how}</span>${reserveHTML(HOUSES.map((h) => h.how))}</p></div>`;

/** From which second on the scene is in which state. */
const DAY = [[0, 'night'], [0.4, 'crow'], [1.3, 'brief'], [3.6, 'reply'], [4.9, 'answer']], LEN = 8.4;
export function mount(host) {
  const el = host.querySelector('.cro'), houses = [...el.querySelectorAll('[data-n]')], buttons = [...el.querySelectorAll('.c-keys button')], told = el.querySelector('.cro__t span'), clock = el.querySelector('.cro__k'); let at = 0, since = 0;
  const go = (i) => { at = i; since = scene.t; press(buttons, i); set(told, HOUSES[i].how); el.dataset.to = i; houses.forEach((h, n) => h.toggleAttribute('data-on', n === i)); scene.redraw(); };
  const scene = timeline({ el, still: 0, frame(t) {
    const u = STILL ? 99 : t - since; if (!STILL && u > LEN) { go((at + 1) % HOUSES.length); return; }
    const state = DAY.findLast(([a]) => u >= a)[1]; if (el.dataset.s !== state) el.dataset.s = state; set(clock, state === 'night' ? '06:59' : '07:00');
  } });
  el.dataset.to = 0; buttons.forEach((b, i) => { b.onclick = () => go(i); });
}
