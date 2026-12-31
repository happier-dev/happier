// The app itself: the Coach sees that a part of the plan would go unused, and lists up to three of your own unfinished sessions on that account, those
// that wait for you first (UsageCoachAllowanceSessions.tsx, usage.board.coach in the app's words). Press one and it opens. Nothing starts by itself.
import { icon, mark, meter } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, timeline } from '../scene.js';

const SESSIONS = [
  { title: 'Gift cards at the checkout', why: 'Waiting for you', when: '4 days ago', you: 'Let people pay with a gift card.', last: 'It works for everything in the basket. Should a gift card also pay for delivery?', says: '<b>One answer, and it goes on.</b> It hasn’t started by itself.' },
  { title: 'Help pages in French', why: '3 of 8 steps open', when: '6 days ago', you: 'All help pages in French, please.', last: 'Five of the eight are online. Shipping, returns and gift wrapping are left.', says: '<b>Three pages are missing.</b> It hasn’t started, it waits for a word from you.' },
  { title: 'Faster product pages', why: 'Goal not reached', when: '9 days ago', you: 'Product pages under one second, everywhere.', last: '1.2 seconds on a phone, from 2.6. The photos are what is left.', says: '<b>Nearly there, and then forgotten.</b> It hasn’t started, you decide.' },
];
const pane = (s, i) => `<div class="us-un__s" data-n="${i}"${i ? ' inert' : ''}><p class="us-un__t">${mark('claude', 18)}<span><b>${s.title}</b><small>shop · studio-mac</small></span></p><div class="us-un__c"><p class="us-un__y">${s.you}</p><p>${s.last}</p></div>
    <div class="us-un__i"><span>${i ? 'What would you like to work on?' : 'Your answer'}</span><p>${icon('plus', 16)}${mark('claude', 15)}<em>Claude</em><i class="us-un__g" aria-hidden="true"></i><em>38% left</em><u>${icon('arrowUp', 16)}</u></p></div></div>`;

export const html = `<div class="us-un" data-open="0"><div class="aui us-un__a" role="group" aria-label="The Coach, and a session it suggests"><div class="us-un__l"><p class="us-un__h">Coach<span>Last 28 days</span></p>
      <div class="us-un__f"><p class="us-un__k">${icon('clock', 17)}<b>Plan allowance would go unused</b></p><p>At this pace, 38% will go unused when the plan resets in 2 days.</p><p class="us-un__m"><span>${mark('claude', 14)}Claude · Work</span><span>62% used</span></p>${meter(0.62)}
        <div class="us-un__r">${SESSIONS.map((s, i) => `<button type="button" aria-pressed="${!i}"><span><b>${s.title}</b><small>Claude · ${s.why}</small></span><em>${s.when}</em>${icon('chevR', 15)}</button>`).join('')}</div></div></div>
    <div class="us-un__p">${SESSIONS.map(pane).join('')}</div></div>
  <p class="mp-say ed-reserve"><span aria-live="polite">${SESSIONS[0].says}</span>${reserveHTML(SESSIONS.map((s) => s.says))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.us-un'), rows = [...el.querySelectorAll('.us-un__r button')], panes = [...el.querySelectorAll('.us-un__s')], say = el.querySelector('.mp-say span'); let at = 0, since = 1, mine = false;
  const show = (i) => { at = i; since = 0; el.dataset.open = i; rows.forEach((r, k) => r.setAttribute('aria-pressed', String(k === i))); panes.forEach((p, k) => { p.inert = k !== i; }); say.innerHTML = SESSIONS[i].says; };
  rows.forEach((r, i) => { r.onclick = () => { mine = true; show(i); }; });
  timeline({ el, frame(t, dt) { if (STILL || mine || !dt) return; since += dt; if (since > (t < 1.5 ? 1.7 : 3.4)) show((at + 1) % 3); } });
}
