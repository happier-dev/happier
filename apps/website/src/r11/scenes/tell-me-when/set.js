// The app's own window at "What happens then": the four choices, what each one lets you set, and beside it the entry as it will arrive in your Inbox.
// The step under "Look into it" is the one a Workflow has: who does it, with which message, on which computer, with which permission.
import { icon, mark, toggle } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';
import { BELL } from './count.js';

const AGENTS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['opencode', 'OpenCode'], ['antigravity', 'Antigravity']];
const ref = (t) => `<i class="wh-v">↵ ${t}</i>`, chip = (k, v, g = '') => `<span class="wh-chip">${g}${k ? `<small>${k}</small>` : ''}${v}${icon('chevD', 13)}</span>`, row = (t, s, right) => `<li><span><b>${t}</b><small>${s}</small></span>${right}</li>`;
const agent = (a) => `<button type="button" class="wh-chip wh-who" aria-haspopup="true" aria-expanded="false"><i>${mark(AGENTS[a][0], 16)}</i><small>Agent</small><em>${AGENTS[a][1]}</em>${icon('chevD', 13)}</button>`;
const step = (a, words, may) => `<div class="wh-step"><p class="wh-step__h">${agent(a)}<small>${icon('plus', 14)}Insert</small></p><p class="wh-step__m">${words}</p><p class="wh-step__c">${chip('', may, icon('shield', 14))}${chip('Runs in', 'A new session')}${chip('Computer', 'Shop computer')}${chip('Folder', 'Rye & Co. site')}</p></div>`;
const LIMIT = row('In a month', 'When it’s used up, no new look starts. You’re still told.', chip('', 'At most €5'));
export const CHOICES = [
  { icon: 'bell', name: 'Tell me', note: 'One message, with the number, your limit and the chart.', body: () => `<ul class="wh-rows">${row('Send to', 'Your phone and your Inbox', chip('', 'Add somebody'))}${row('When it’s good again', 'One more message, when orders are normal', toggle(true))}${row('When it gets much worse', 'Once more below 10 orders a day', toggle(true))}${row('When no number comes', 'Once, if a day stays empty', toggle(true))}</ul>` },
  { icon: 'search', name: 'Look into it', note: 'First the message. Then what it found, in the same entry.', body: (a) => `${step(a, `Fewer orders: ${ref('Number')} on ${ref('Day')}. The limit is ${ref('Limit')}. Find out why. Read the orders, the site and what changed that day.`, 'Read only')}<ul class="wh-rows">${LIMIT}</ul>`, back: (a) => `<p class="wh-back">${mark(AGENTS[a][0], 18)}<span><b>The voucher ended on Sunday.</b><small>Two ways to put it right</small></span></p>`, act: 'See what it found' },
  { icon: 'sparkle', name: 'Try to improve it', note: 'The message, and a few versions beside the one you have.', body: (a) => `${step(a, `Help more people finish their order. It was ${ref('Number')} on ${ref('Day')}. Prices, colours and the logo stay as they are.`, 'Edit files')}<ul class="wh-rows">${row('How far it may go', 'It never goes further by itself', '<span class="wh-seg"><i>Suggest</i><i data-on>Get ready</i><i>Show to some</i></span>')}${LIMIT}</ul>`, back: () => `<ol class="wh-tries">${[['Yours', 'Online'], ['Shorter form', 'Ready'], ['Voucher first', 'Ready']].map(([n, v]) => `<li><i></i><small>${n}</small><b>${v}</b></li>`).join('')}</ol>`, act: 'Compare them' },
  { icon: 'workflow', name: 'Run something of mine', note: 'The message, and what your own thing gave back.', body: () => `<ul class="wh-rows">${row('What runs', 'A Workflow of yours, 4 steps', chip('', 'Win them back', icon('workflow', 14)))}${row('How low it went', 'A field of that Workflow', ref('Number'))}${row('Since when', 'A field of that Workflow', ref('Day'))}${row('It starts once for each drop', 'Not again on every bad day after it', '')}</ul>`, back: () => `<p class="wh-back">${icon('workflow', 18)}<span><b>Win them back is done</b><small>A letter to 14 people, ready for you to read</small></span></p>`, act: 'Read the letter' },
];
const LINE = 'M4 24L24 18 44 26 64 16 84 22 104 14 124 20 144 17 164 24 184 19 204 38 224 42 244 56';
const entry = (c, a) => `<p class="wh-e__h"><i>${BELL}</i><b>Fewer orders</b><small>07:00</small></p><p class="wh-e__s">15 yesterday. You wanted to know below 20.</p><svg viewBox="0 0 252 76" aria-hidden="true"><path d="M0 34h252v42H0z" class="st-band"/><path d="M0 34h252" class="st-limit"/><path d="${LINE}" class="st-line"/><circle cx="244" cy="56" r="6" class="st-told"/></svg>${c.back ? c.back(a) : ''}<p class="wh-e__f"><small>Change…</small>${c.act ? `<span>${c.act}</span>` : ''}</p>`;

export const html = `<div class="wh"><div class="aui wh__w"><p class="wh__t">Tell me when <b>fewer than 20</b> orders come in a day, <b>3 days in a row</b></p><p class="wh__l">What happens then</p>
    <div class="wh__four" role="group" aria-label="What happens then">${CHOICES.map((c, i) => `<button type="button" aria-pressed="${i === 1}">${icon(c.icon, 18)}<b>${c.name}</b></button>`).join('')}</div>
    <p class="wh__n">${CHOICES[1].note}</p><div class="wh__b ed-reserve"><div class="wh__on">${CHOICES[1].body(0)}</div>${reserveHTML(CHOICES.map((c) => c.body(0).replaceAll('<button type="button"', '<span').replaceAll('</button>', '</span>')), 'div')}</div>
    <ul class="aui-pop wh__pop" hidden>${AGENTS.map(([id, n], i) => `<li><button type="button" data-a="${i}">${mark(id, 17)}${n}</button></li>`).join('')}</ul><p class="wh__f"><span>${BELL}On your phone and in your Inbox</span><i>Start checking</i></p></div>
  <div class="wh__side"><p>What arrives</p><div class="ed-reserve"><div class="aui wh__e">${entry(CHOICES[1], 0)}</div>${reserveHTML(CHOICES.map((c) => entry(c, 0)), 'div')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.wh'), q = (s) => el.querySelector(s), four = [...el.querySelectorAll('.wh__four button')], note = q('.wh__n'), body = q('.wh__on'), out = q('.wh__e'), pop = q('.wh__pop'), win = q('.wh__w');
  let now = 1, who = 0, held = STILL, from = -3;
  const open = (v) => { pop.hidden = !v; const b = body.querySelector('.wh-who'); b?.setAttribute('aria-expanded', String(v)); if (v) pop.style.top = `${b.getBoundingClientRect().bottom - win.getBoundingClientRect().top + 6}px`; };
  const go = (i) => { now = i; press(four, i); open(false); note.textContent = CHOICES[i].note; body.innerHTML = CHOICES[i].body(who); out.innerHTML = entry(CHOICES[i], who); el.removeAttribute('data-in'); void el.offsetWidth; el.setAttribute('data-in', ''); wire(); };
  const wire = () => { const b = body.querySelector('.wh-who'); if (b) b.onclick = () => { held = true; open(pop.hidden); }; };
  four.forEach((b, i) => { b.onclick = () => { held = true; go(i); }; });
  pop.querySelectorAll('button').forEach((b) => { b.onclick = () => { who = +b.dataset.a; go(now); body.querySelector('.wh-who')?.focus({ preventScroll: true }); }; });
  win.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { open(false); body.querySelector('.wh-who').focus(); } });
  wire(); timeline({ el, frame(t) { if (!held && t - from > 3.2) { from = t; go((now + 1) % 4); } } });
}
