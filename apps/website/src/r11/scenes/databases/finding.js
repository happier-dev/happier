// One slow query on its way to being fast: the small pictures beside the six steps of Query Insights. They all tell the same story, so
// its numbers are here once. `(customer_id)` is what the index is on, in the test, in the migration and in the check after it.
import { mark } from '../markup.js';
import { sql } from './shop.js';

const QUERY = 'SELECT * FROM orders WHERE customer_id = $1';
const card = (body) => `<div class="fi card">${body}</div>`, title = (name, note = '') => `<p class="fi__h"><b>${name}</b>${note ? `<span>${note}</span>` : ''}</p>`, code = (text) => `<pre><code>${sql(text)}</code></pre>`;
const bar = (label, share, value, tone = '') => `<li${tone ? ` data-t="${tone}"` : ''}><span>${label}</span><b class="tnum">${value}</b><i style="--w:${share}%"></i></li>`;

export const FINDING = {
  observe: card(`${title('Statements', 'Where the time goes')}<ul class="fi__b">${bar(`<code>${sql(QUERY)}</code>`, 98.8, '98.8%', 'warn')}${bar(`<code>${sql('SELECT sum(total) FROM orders')}</code>`, 0.8, '0.8%')}${bar(`<code>${sql('UPDATE products SET price = $1')}</code>`, 0.4, '0.4%')}</ul><dl class="fi__d"><div><dt>Calls</dt><dd>1,382</dd></div><div><dt>Mean</dt><dd>1.1 s</dd></div><div><dt>Rows per call</dt><dd>4</dd></div><div><dt>In total</dt><dd>26 min 15 s</dd></div></dl>`),
  test: card(`${title('If there were an index on customer_id', 'Nothing was built')}<ul class="fi__b">${bar('Estimated cost as it is', 100, '494', 'warn')}${bar('With the index', 3.8, '19', 'ok')}</ul><p class="fi__s">The planner would use it, and the cost falls by more than half. So Happier suggests it.</p>`),
  brief: card(`<p class="fi__m">${mark('claude')}<b>A new session, ready to send</b></p><div class="fi__q"><p>This query reads all of <code>orders</code> to find a few rows. Find out where it comes from and suggest the smallest fix.</p>${code(QUERY)}<p>1,382 calls, 1.1 s on average, 26 min 15 s in total.</p></div><p class="fi__s">Change a word, or everything, before you send it.</p>`),
  review: card(`${title('migrations/0042_orders_customer_index.sql', 'Migration the agent wrote')}${code('CREATE INDEX CONCURRENTLY orders_customer_id_idx\n  ON orders (customer_id);\n\n-- Before: a full scan of orders on every lookup.\n-- Suggested because the estimated planner cost\n-- drops by more than half.')}`),
  verify: card(`${title('The same query, after the migration')}<ul class="fi__b">${bar('Mean before', 100, '1.1 s', 'warn')}${bar('Mean after', 1, '2 ms', 'ok')}</ul><p class="fi__m">${mark('claude')}<span>“It uses the index. Same rows, no full scan.”</span></p>`),
  automate: card(`<ol class="fi__o"><li><canvas data-dot-icon="database" data-size="28" aria-hidden="true"></canvas><b>When a database finding is observed</b><span>This is what starts it</span></li><li>${mark('codex')}<b>Codex looks into it</b><span>Read only, with the evidence attached</span></li><li><canvas data-dot-icon="person" data-size="28" aria-hidden="true"></canvas><b>The fix waits for you</b><span>And Runs keeps what happened</span></li></ol>`),
};
