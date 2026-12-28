// Two people, two screens, one session. What Claude pins to the Board arrives on both at the same moment. What each of them keeps in
// the Companion, on the side they like, is only on their own screen. Pin a card to yours and look at Sam's: nothing happens there.
import { mark } from '../markup.js';
import { person } from '../teams/people.js';
import { STILL, press, timeline } from '../scene.js';
import { P95, line, planHTML } from './parts.js';

const PIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5M8 3h8l-1.5 6 3.5 3.5V14H6v-1.5L9.5 9z"/></svg>';
const CARDS = {
  rule: ['Rounding rule', '<p class="pr__n">Round half-even, once, on the server. Clients only display the total.</p>'],
  p95: ['Checkout p95', `<p class="wg__n"><b>412</b> <small>ms · −12%</small></p>${line(P95)}`],
  snap: ['Tests', '<p class="wg__n"><b>142 / 142</b></p><p class="pr__n">Snapshot by you, 14:02</p>'],
  summary: ['Session summary', '<p class="wg__s"><i class="wg__d wg__d--ok"></i>Step 3 of 5 in the plan</p><dl class="wg__f"><div><dd><b>1 of 2</b></dd><dt>subagents</dt></div><div><dd><b>6</b></dd><dt>changed</dt></div><div><dd><b>38%</b></dd><dt>context</dt></div></dl>'],
  plan: ['Plan', planHTML()],
};
const BOARD = ['rule', 'p95', 'snap'], card = (id, act = '') => `<article data-c="${id}"><header><b>${CARDS[id][0]}</b>${act}</header>${CARDS[id][1]}</article>`;
const keep = (id) => `<button type="button" data-keep="${id}" aria-label="Add ${CARDS[id][0]} to your Companion">${PIN}</button>`;
const screen = (who, name, side, own, mine) => `<div class="pr__s" data-side="${side}">${person(who)}<div class="pr__w" data-live><header>${mark('claude')}<div><b>Move cart totals to server-side rounding</b><small>shop-web · mac-studio</small></div><span>${name}</span></header>
  <div class="pr__c"><p>I’ll add one rounding helper on the server and move every total onto it.</p><ul><li>Edited <code>src/cart/round.ts</code> <em class="wg__a">+41</em></li><li>Edited <code>src/cart/totals.ts</code> <em class="wg__a">+96</em> <em class="wg__x">−31</em></li></ul><p class="is-you">${mine ? '' : '<small>Maya</small>'}Pin the rounding rule to the board so Sam sees it.</p><p class="pr__r">Pinned to the session’s Board, next to the latency chart.</p><div class="pr__i"><span>Message Claude Code…</span><p>${mark('claude')}Claude<i><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg></i></p></div></div>
  <aside><div class="pr__b"><h3>Board</h3>${BOARD.map((id) => (mine ? card(id, keep(id)) : card(id).replace('by you', 'by Maya'))).join('')}</div><div class="pr__o"><h3>Companion</h3>${own.map((id) => card(id, mine ? `<button type="button" data-off="${id}" aria-label="Remove ${CARDS[id][0]} from your Companion"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>` : '')).join('')}</div></aside></div></div>`;
const SAYS = ['<b>Everybody in the session sees the same Board.</b> Pin a card to keep it beside your own chat.', '<b>Only you see your Companion.</b> Sam keeps something else, on the other side.'];

export const html = `<div class="pr" data-v="board">${screen('maya', 'You', 'right', ['summary', 'plan'], true)}${screen('sam', 'Sam', 'left', ['p95'], false)}
  <div class="pr__k" role="group" aria-label="What to look at"><button type="button" aria-pressed="true">The Board</button><button type="button" aria-pressed="false">The Companion</button></div><p class="pr__t">${SAYS.map((s, i) => `<span${i ? '' : ' data-on'}>${s}</span>`).join('')}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.pr'), keys = [...el.querySelectorAll('.pr__k button')], says = [...el.querySelectorAll('.pr__t span')], own = el.querySelector('.pr__o'), mine = el.querySelector('.pr__s'); let at = 0, touched = false, since = 0, now = 0;
  const go = (i) => { at = i; since = now; press(keys, i); says.forEach((s, k) => s.toggleAttribute('data-on', k === i)); el.dataset.v = i ? 'own' : 'board'; };
  keys.forEach((k, i) => { k.onclick = () => { touched = true; go(i); }; });
  const off = (id) => `<button type="button" data-off="${id}" aria-label="Remove ${CARDS[id][0]} from your Companion"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;
  mine.addEventListener('click', (e) => {
    const add = e.target.closest('[data-keep]'), gone = e.target.closest('[data-off]'); if (add || gone) touched = true;
    if (add) { const id = add.dataset.keep; own.querySelector(`[data-c="${id}"]`)?.remove(); own.querySelector('h3').insertAdjacentHTML('afterend', card(id, off(id))); own.children[1].classList.add('is-new'); while (own.querySelectorAll('article').length > 3) own.lastElementChild.remove(); go(1); }
    if (gone) gone.closest('article').remove();
  });
  if (!STILL) el.removeAttribute('data-pinned'); else el.setAttribute('data-pinned', '');
  timeline({ el, frame(t) { now = t; if (STILL) return; if (t > 1.1) el.setAttribute('data-pinned', ''); if (!touched && t - since > (at ? 4 : since ? 4 : 5)) go(1 - at); } });
}
