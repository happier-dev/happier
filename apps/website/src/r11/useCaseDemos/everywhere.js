// What /use-cases/change-it-everywhere proves a step with: one library out of an app that uses it in 240 places. No capture shows a job of that
// shape, so its plan, the first try, the pool, the picture of all places, the three questions and the parts are drawn on the .aui kit.
import { btn, group, notice, row, state, you } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;

const PLAN = fig(
  'You: move every use of the old date library to the new one, and check every one. The plan: Claude finds the places, Codex and Claude change them side by side, Antigravity checks each one. Edit, or Start work.',
  `${you('Move every use of the old date library to the new one, and check every one.')}
  ${group({ rows: [row({ g: 'm:claude', title: 'Find', sub: 'Every place that uses it' }), row({ g: 'm:codex', title: 'Change', sub: 'Codex and Claude, side by side' }), row({ g: 'm:antigravity', title: 'Check', sub: 'Each one, by somebody who didn’t write it' })] })}
  ${acts(btn('Edit'), btn('Start work', 'primary'))}`,
);
const FIRST = fig(
  'The first of 240: the date on an invoice. It holds: the page shows the same date, and 31 tests passed. The other 239 start by themselves.',
  `${top('Goes first', '1 of 240')}
  ${group({ rows: [row({ g: 'pencil', title: 'invoiceDate.ts', sub: 'Same date on the page', right: state({ done: 'It holds' }) }), row({ g: 'check', title: 'Tests', meta: '31 passed' })] })}
  ${notice({ tone: 'quiet', title: 'The other 239 start now', text: 'As agreed. If it hadn’t held, nobody would have.' })}`,
);
const POOL = fig(
  'A Machine Pool, least busy first: studio-mac runs 4 of 4 sessions, build-1 3 of 4, a cloud machine from the Standard preset 2 of 4. The old laptop is offline and gets nothing.',
  `${top('Machine Pool', 'Least busy')}
  ${group({ rows: [['monitor', 'studio-mac', 'Your machine', '4 of 4 sessions'], ['server', 'build-1', 'Your machine', '3 of 4 sessions'], ['box', 'Standard preset', 'Started for this job', '2 of 4 sessions'], ['laptop', 'old-laptop', 'Your machine', 'Offline']].map(([g, title, sub, meta]) => row({ g, title, sub, meta })) })}`,
);
/** 240 squares, 24 by 10: 188 done, 38 under way, 11 can start, 3 wait for you. */
const ASKS = [61, 142, 203], cell = (i) => { const x = (i % 24) * 17 + 4, y = Math.floor(i / 24) * 17 + 4, ask = ASKS.includes(i), kind = ask ? 'ask' : i < 190 ? 'done' : i < 228 ? 'half' : 'free'; return ask ? `<rect x="${x - 1}" y="${y - 1}" width="15" height="15" rx="4" fill="#d98a2b"/>` : `<rect x="${x + 0.5}" y="${y + 0.5}" width="12" height="12" rx="3" fill="currentColor" fill-opacity="${{ done: 0.82, half: 0, free: 0 }[kind]}" stroke="currentColor" stroke-opacity="${kind === 'free' ? 0.28 : 0.82}"/>${kind === 'half' ? `<rect x="${x + 0.5}" y="${y + 6.5}" width="12" height="6" rx="2" fill="currentColor" fill-opacity=".82"/>` : ''}`; };
const PICTURE = fig(
  '240 places as 240 squares: 188 are done, 38 are under way, 11 can start and 3 wait for you.',
  `${top('New date library', '188 of 240 done')}<svg viewBox="0 0 412 174" width="100%" style="display:block;margin:4px 0 12px;color:var(--fg)">${Array.from({ length: 240 }, (_, i) => cell(i)).join('')}</svg>
  <p style="display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;font-size:13.5px;color:var(--fg-2)"><span>38 under way</span><span>11 can start</span><b style="font-weight:500;color:#d98a2b">3 wait for you</b></p>`,
);
const THREE = fig(
  'Three places that don’t fit wait together. A birthday without a year: keep the old text, suggested. The date in the logo: leave it, suggested. A calendar from 1994: rewrite it, suggested. Send 3 answers.',
  `${top('Needs you', '3 questions, 1 job')}
  ${group({ rows: [['A birthday without a year', 'Keep it as text'], ['The date inside the logo', 'Leave it'], ['A calendar from 1994', 'Rewrite it by hand']].map(([title, sub]) => row({ title, sub: `Suggested: ${sub.toLowerCase()}`, right: btn('Change') })) })}
  ${acts(btn('Later', 'text'), btn('Send 3 answers', 'primary'))}`,
);
const PARTS = fig(
  'Four pull requests instead of one: Invoices, merged. Calendar, ready, read in order: the new helper first, then 58 places, then the tests. Emails and Settings follow.',
  `${top('Calendar', 'Part 2 of 4 · Invoices is merged')}
  ${group({ rows: [row({ g: 'layers', title: 'What everything else needs', meta: '1 file' }), row({ g: 'list', title: 'The places that follow', meta: '58' }), row({ g: 'check', title: 'The tests that prove it', meta: '9' })] })}
  ${acts(btn('Request changes'), btn('Merge this part', 'primary'))}`,
);

export default { 'ev/plan': PLAN, 'ev/first': FIRST, 'ev/pool': POOL, 'ev/picture': PICTURE, 'ev/three': THREE, 'ev/parts': PARTS };
