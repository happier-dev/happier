// Step figures for /use-cases/ten-minutes: eight short answers sent together, the hours without a buzz, and what came back in the morning. On the
// .aui kit (engines/aui.js). The person on this page decides and never works, so there is no line of code in here.
import { btn, group, icon, row, toggle } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
const ok = `<span class="aui-row__meta">${icon('check', 15)}</span>`;

const TOGETHER = fig(
  'Check your answers: 7 of 8 are ready to send. Blue or green for the cover: green. Open on Sundays in December: yes. Does the old price still count: until Friday. Four more are ready. Which insurance is left out for now.',
  `${top('Check your answers', '7 of 8 are ready')}
  ${group({ rows: [['Blue or green for the cover?', 'Green'], ['Open on Sundays in December?', 'Yes'], ['Does the old price still count?', 'Until Friday']].map(([title, meta]) => row({ title, meta })).concat(row({ title: 'Four more', right: ok }), row({ title: 'Which insurance?', meta: 'Not yet' })) })}
  ${acts(btn('Back'), btn('Send 7 answers', 'primary'))}`,
);
const QUIET = fig(
  'Quiet hours: every day from 8 pm to 7 am. Nothing is sent to the phone, and what needs you waits in the Inbox.',
  `${top('Quiet hours', 'In your time zone')}
  ${group({ rows: [row({ g: 'clock', title: 'Every day', sub: '8 pm to 7 am', right: toggle(true) }), row({ g: 'clock', title: 'Saturday and Sunday', sub: '1 pm to 3 pm', right: toggle(true) })] })}
  ${group({ rows: [row({ g: 'phone', title: 'Nothing is sent to your phone' }), row({ g: 'chat', title: 'What needs you waits in your Inbox' })] })}`,
);
const BACK = fig(
  'Overview in the morning. Needs you: which insurance, with the advice you asked for. Came back: the brochure, checked at version 3, and the price list, checked at version 2. Still going on: photos for the shop.',
  `${top('Overview', 'Tuesday, 7:10 am')}
  ${group({ title: 'Needs you', rows: [row({ g: 'activity', title: 'Which insurance?', meta: 'Advice is there' })] })}
  ${group({ title: 'Came back', rows: [row({ g: 'circleCheck', title: 'The brochure', meta: 'Checked at version 3' }), row({ g: 'circleCheck', title: 'The price list', meta: 'Checked at version 2' })] })}
  ${group({ title: 'Still going on', rows: [row({ g: 'image', title: 'Photos for the shop' })] })}`,
);

export default { 'minutes/together': TOGETHER, 'minutes/quiet': QUIET, 'minutes/back': BACK };
