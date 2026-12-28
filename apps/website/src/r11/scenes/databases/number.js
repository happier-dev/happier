// One number, asked for everywhere. The query behind it has a version somebody checked; edit it, and the board, the report and the
// agent go on saying the checked one until you put your name under the new version.
import { mark } from '../markup.js';
import { press, set } from '../scene.js';
import { sql } from './shop.js';

const SINCE = [['This month', '18,420', '17,960'], ['This quarter', '54,310', '52,980'], ['This year', '212,870', '207,640']];
const QUERY = 'SELECT sum(total) FROM orders\nWHERE placed_at >= :since', EXTRA = "\n  AND status <> 'cancelled'";
const code = (extra) => sql(QUERY + (extra ? EXTRA : '')).replace(':since', '<i class="q-n">:since</i>');

export const html = `<article class="ed-spot" id="saved-queries"><div class="ed-spot__text" data-quiet><h3>Save a query, and share the number instead of the database.</h3><p>Keep the queries you run often, with values like a start date left open. Mark one Verified, and your boards, reports and agents read that exact version. An edit is a draft until someone checks it.</p><a class="ed-quiet" href="/features/data-views">One number everyone can trust →</a></div>
  <div class="nu" data-s="ok"><div class="nu__q card"><p class="nu__h"><b>Bakery sales</b><span>Version 3, verified by Maya</span></p><pre><code>${code(false)}</code></pre>
      <div class="nu__k"><div role="group" aria-label="Value for :since">${SINCE.map(([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div><p class="nu__v tnum">€${SINCE[0][1]}</p><button type="button" class="go">Leave out cancelled orders</button></div></div>
    <ul>${[['<canvas data-dot-icon="chart" data-size="26" aria-hidden="true"></canvas>', 'Your board'], ['<canvas data-dot-icon="file" data-size="26" aria-hidden="true"></canvas>', 'Monday’s report'], [mark('claude'), 'Claude, when you ask']].map(([art, name]) => `<li>${art}<span>${name}</span><b class="tnum">€${SINCE[0][1]}</b><small>Version 3</small></li>`).join('')}</ul></div></article>`;

export function mount(host) {
  const el = host.querySelector('.nu'), line = el.querySelector('code'), label = el.querySelector('.nu__h span'), value = el.querySelector('.nu__v'), keys = [...el.querySelectorAll('.nu__k [role] button')], act = el.querySelector('.go'), out = [...el.querySelectorAll('li')]; let since = 0, state = 'ok';
  const show = () => {
    el.dataset.s = state; line.innerHTML = code(state !== 'ok'); set(label, state === 'ok' ? 'Version 3, verified by Maya' : state === 'draft' ? 'Version 4, a draft' : 'Version 4, verified by you'); set(value, `€${SINCE[since][state === 'ok' ? 1 : 2]}`); set(act, { ok: 'Leave out cancelled orders', draft: 'Verify this version', new: 'Back to version 3' }[state]);
    out.forEach((li) => { set(li.querySelector('b'), `€${SINCE[since][state === 'new' ? 2 : 1]}`); set(li.querySelector('small'), state === 'new' ? 'Version 4' : 'Version 3'); });
  };
  keys.forEach((b, i) => { b.onclick = () => { since = i; press(keys, i); show(); }; });
  act.onclick = () => { state = { ok: 'draft', draft: 'new', new: 'ok' }[state]; show(); };
}
