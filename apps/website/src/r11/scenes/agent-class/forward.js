// "Everybody who has a terminal of their own: step forward!" The row of agents is the filter of the directory below it. Press a question and those it is
// true of take a step; the cards below follow. One always steps forward by mistake, sees that it is alone, and goes back.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { hueOf, kid } from './kids.js';

/** `agents` are the directory's own cards: { id, name, mark, tags }; `asks` its filters: [key, the call, what is true of them]. */
export default (agents, asks) => `<div class="fw" data-forward><div class="fw__s"><p class="fw__c" aria-live="polite">${asks[0][1]}</p><ul aria-hidden="true">${agents.map((a, i) => `<li data-tags="${a.tags.join(' ')}" data-fwd style="--i:${i};--c:${hueOf(a.id)}">${kid(a)}</li>`).join('')}</ul></div>
  <div class="fw__k" role="group" aria-label="Filter agents">${asks.map(([key, , label], i) => `<button type="button" class="ag-filter-btn" data-agent-filter="${key}" aria-pressed="${!i}">${label}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('[data-forward]'), kids = [...el.querySelectorAll('li')].map((n) => ({ n, tags: n.dataset.tags.split(' '), at: STILL ? 1 : 0, step: n.querySelector('.kd') })), keys = [...el.querySelectorAll('[data-agent-filter]')], call = el.querySelector('.fw__c'), asks = JSON.parse(host.querySelector('[data-asks]').textContent);
  let key = 'all', from = STILL ? -9 : 0, wrong = -1, seen = 0, scene;
  const ask = (k) => { key = k; from = scene ? scene.t : from; set(call, asks[k]); const no = kids.map((c, i) => i).filter((i) => k !== 'all' && !kids[i].tags.includes(k)); wrong = no.length ? no[(seen * 5 + 3) % no.length] : -1; seen += 1; kids.forEach((c) => c.n.toggleAttribute('data-fwd', k === 'all' || c.tags.includes(k))); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    const u = t - from;
    kids.forEach((c, i) => {
      const yes = key === 'all' || c.tags.includes(key), oops = i === wrong && u > 0.35 && u < 1.9, want = yes || oops ? 1 : 0; c.at = STILL ? want : c.at + clamp(want - c.at, -dt * 3.2, dt * (u > (i % 7) * 0.05 ? 3.2 : 0));
      const k = ease(c.at), moves = Math.abs(want - c.at) > 0.02; c.n.style.setProperty('--f', k.toFixed(3)); c.step.style.transform = STILL ? '' : `translateY(${(moves ? -Math.abs(Math.sin(t * 13)) * 7 : 0).toFixed(1)}px) rotate(${(i === wrong && u > 1 && u < 1.9 ? Math.sin(t * 9) * 9 : 0).toFixed(1)}deg)`;
    });
  } });
  // The buttons belong to the directory (R11AgentsIsland): here they only move the row.
  keys.forEach((b) => b.addEventListener('click', () => { ask(b.dataset.agentFilter); scene.redraw(); }));
  return scene;
}
