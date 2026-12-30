// What /use-cases/test-every-release proves two steps with, because the captures are too wide for a card: one run on four screens, and a suite's last
// runs. The words are those of App testing (public/r11/media/app-testing/{run-live,suite}).
import { group, row, state } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;

const OK = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#2f9e64" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.500l2.700 2.700L16 9.500"/></svg>', NO = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#e5484d" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>';
const td = 'padding:9px 4px;border-top:1px solid var(--line);text-align:center;';
const SCREENS = fig(
  'One run on four screens. Saving a filter shows it in the sidebar: passed everywhere. Renaming keeps the results: passed everywhere. Deleting asks first: passed on desktop, tablet and phone, failed on the iPhone.',
  `${top('Saved filters', '3 checks on 4 screens')}
  <table style="width:100%;border-collapse:collapse;font-size:13.5px"><thead><tr style="color:var(--fg-2)"><th></th>${['Desktop', 'Tablet', 'Phone', 'iPhone'].map((n) => `<th style="padding:0 4px 9px;font-weight:500">${n}</th>`).join('')}</tr></thead><tbody>${[['It’s in the sidebar', 1], ['Rename keeps it', 1], ['Delete asks first', 0]].map(([name, all]) => `<tr><td style="${td}text-align:left;padding-left:0">${name}</td>${[1, 1, 1, all].map((ok) => `<td style="${td}">${ok ? OK : NO}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
);
const SUITE = fig(
  'A suite called Before every release: 14 tests on 4 screens, each night at 02:00 and before a deploy. Today 5 stopped and 9 passed. Yesterday all 14 passed.',
  `${top('Before every release', '14 tests · 4 screens')}
  ${group({ rows: [row({ g: 'clock', title: 'Every night, 02:00', meta: 'On' }), row({ g: 'play', title: 'Before a deploy', meta: 'On' })] })}
  ${group({ title: 'Last runs', rows: [row({ title: 'Today, 02:00', meta: '5 stopped · 9 passed' }), row({ title: 'Yesterday, 02:00', right: state({ done: 'All 14 passed' }) })] })}`,
);

export default { 'qa/screens': SCREENS, 'qa/suite': SUITE };
