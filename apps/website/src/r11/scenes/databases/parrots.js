// Three parrots that say one number: your board, the report and the agent. You teach it to them once. Change the query and they go on
// saying what somebody checked; only when you put your name under the new version do they learn it, one after another.
import { STILL, set, timeline } from '../scene.js';
import { sql } from './shop.js';

const SINCE = [['This month', '18,420', '17,960'], ['This quarter', '54,310', '52,980'], ['This year', '212,870', '207,640']], NEXT = { ok: 'draft', draft: 'new', new: 'ok' }, LEARN = 0.55;
const QUERY = 'SELECT sum(total) FROM orders\nWHERE placed_at >= ', EXTRA = "  AND status <> 'cancelled'";
const SAYS = { ok: ['Version 3, verified by Maya', 'Leave out cancelled orders'], draft: ['Version 4, a draft', 'Verify this version'], new: ['Version 4, verified by you', 'Back to version 3'] };
const BIRDS = [['Your board', '#e2553d', '#b93c28', '#f4b93f'], ['Monday’s report', '#3f7de0', '#2b5cb0', '#f4b93f'], ['Claude, when you ask', '#35a26b', '#227a4e', '#e2553d']];
const bird = ([, body, wing, tip]) => `<svg viewBox="0 0 120 176" aria-hidden="true"><path d="M66 112l24 58-16-5-6 9-17-52z" fill="${wing}"/><path d="M72 118l12 40" stroke="${tip}" stroke-width="5" stroke-linecap="round"/><path d="M33 58c0-28 14-44 34-44s33 16 33 42c0 40-10 74-37 74-20 0-30-28-30-72z" fill="${body}"/><g class="pt__w"><path d="M99 58c6 30-2 60-26 70-8-20-6-52 6-70z" fill="${wing}"/><path d="M96 88c-1 14-6 26-15 33" fill="none" stroke="${tip}" stroke-width="6" stroke-linecap="round"/></g><g class="pt__h"><path d="M62 14c2-8 8-13 15-13-2 5-2 9 1 14M70 14c4-6 10-8 16-6-4 3-6 6-6 10" fill="${body}"/><ellipse cx="54" cy="44" rx="17" ry="16" fill="#fff8ea"/><circle cx="55" cy="42" r="5.4" fill="#201713"/><circle cx="53" cy="40" r="1.7" fill="#fff"/><path class="pt__j" d="M36 57c-8 2-11 7-9 14 5-1 10-4 14-9z" fill="#3a2f2a"/><path d="M40 40c-16 0-24 10-22 28 8-3 16-6 25-9z" fill="#5a4a40"/></g><path d="M54 130v10M70 130v10" stroke="#5a4a40" stroke-width="5" stroke-linecap="round"/></svg>`;

export const html = `<div class="pt" data-s="ok"><div class="pt__q"><p><b>Bakery sales</b><span>${SAYS.ok[0]}</span></p><pre><code>${sql(QUERY)}<button type="button" aria-label="Start date: This month. Press to change">This month</button>\n<span>${sql(EXTRA)}</span></code></pre></div>
  <ul>${BIRDS.map((b, i) => `<li style="--i:${i}"><p class="pt__b tnum"><b>€${SINCE[0][1]}</b><small>Version 3</small></p>${bird(b)}<span>${b[0]}</span></li>`).join('')}</ul>
  <div class="pt__k"><button type="button" class="go">${SAYS.ok[1]}</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pt'), version = el.querySelector('.pt__q p span'), when = el.querySelector('pre button'), birds = [...el.querySelectorAll('li')], act = el.querySelector('.pt__k button'); let since = 0, state = 'ok', at = -3.4, /* the query changes soon after you arrive */ held = false, known = 3, scene;
  const say = (i) => { const fresh = state === 'new'; set(birds[i].querySelector('b'), `€${SINCE[since][fresh ? 2 : 1]}`); set(birds[i].querySelector('small'), `Version ${fresh ? 4 : 3}`); birds[i].classList.remove('is-new'); void birds[i].offsetWidth; birds[i].classList.add('is-new'); };
  const go = (next) => { state = el.dataset.s = next; at = scene ? scene.t : 0; set(version, SAYS[state][0]); set(act, SAYS[state][1]); if (next === 'draft') return; known = 0; if (STILL) while (known < 3) say(known++); };
  scene = timeline({ el, still: 0, frame(t) {
    const u = t - at; if (STILL) return; while (known < 3 && u > (known + 0.6) * LEARN) say(known++);
    if (!held && u > (state === 'new' ? 6.5 : state === 'draft' ? 2.4 : 4)) go(NEXT[state]);
  } });
  when.onclick = () => { held = true; since = (since + 1) % SINCE.length; set(when, SINCE[since][0]); when.setAttribute('aria-label', `Start date: ${SINCE[since][0]}. Press to change`); if (state === 'draft') birds.forEach((_, i) => say(i)); else go(state); };
  act.onclick = () => { held = true; go(NEXT[state]); };
}
