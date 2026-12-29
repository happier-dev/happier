// Step figures for /use-cases/answer-customers: the morning after a release of a small app for choirs. Four people write, by mail and in Discord,
// and it is one fault. On the .aui kit (engines/aui.js); everybody in here is invented.
import { btn, group, icon, row, say } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
const ok = `<span class="aui-row__meta">${icon('check', 15)}</span>`;
const PEOPLE = [['Helene Blum', 'My rehearsals are an hour late', 'Mail'], ['Kofi', 'All my dates have moved', 'Discord'], ['Lars Holm', 'Why does it say 8 and not 7?', 'Mail'], ['Mei', 'Reminders come too late', 'Discord']];

const ROOM = fig(
  'The Discussion Help with four conversations: two came by mail, two from Discord. One more message wasn’t passed on, because its sender isn’t on the list; you can open the allowed senders.',
  `${top('Help', 'Mail and Discord in one Discussion')}
  ${group({ rows: PEOPLE.map(([title, sub, meta]) => row({ title, sub, meta })) })}
  ${group({ rows: [row({ g: 'user', title: '1 not passed on', sub: 'Not on your list', right: btn('Allowed senders') })] })}`,
);
const DRAFT = fig(
  'A draft only you can see: the reply to Helene Blum by mail. “I’m sorry, Helene. You’re right, it’s an hour off since yesterday. I’m looking into it and will write to you today.” Decline or Post.',
  `${top('A draft is waiting for you', 'Only you can see it')}
  ${say('I’m sorry, Helene. You’re right, it’s an hour off since yesterday. I’m looking into it and will write to you today.')}
  ${group({ rows: [row({ g: 'chat', title: 'To Helene Blum', meta: 'By mail, same thread' })] })}
  ${acts(btn('Decline'), btn('Post', 'primary'))}`,
);
const TOGETHER = fig(
  'Four messages looked into together. One cause: since yesterday’s release, times are shown in the server’s time zone. It fits all four. A reply for each is proposed.',
  `${top('Look into it together', '4 messages')}
  ${say('<b>One cause.</b> Since yesterday’s release the app shows times in the wrong time zone. It explains all four.')}
  ${group({ rows: PEOPLE.map(([title, , meta]) => row({ title, sub: meta, meta: 'Fits' })) })}`,
);
const EVIDENCE = fig(
  'What the agent gets: what went wrong, where, and what was pressed before. What stays with you: name, email and IP address, and what the person typed.',
  `${top('What the agent gets', 'You see it before you send')}
  ${group({ title: 'Goes along', rows: [row({ title: 'What went wrong, and where', right: ok }), row({ title: 'What happened just before', right: ok })] })}
  ${group({ title: 'Stays with you', rows: [row({ title: 'Name, email, IP address', meta: 'Left out' }), row({ title: 'Raw request data', meta: 'Left out' })] })}`,
);
const REPLIES = fig(
  'Four replies ready: to Helene Blum and Lars Holm by mail, to Kofi and Mei in Discord. Each can be changed or left out. Send 4 replies.',
  `${top('Fixed since 11:40', '4 replies, each to its own thread')}
  ${group({ rows: [['Helene Blum', 'By mail', 'It says 7 again, Helene.'], ['Kofi', 'In Discord', 'Your dates are back, Kofi.'], ['Lars Holm', 'By mail', 'You were right, it was 7.'], ['Mei', 'In Discord', 'Reminders are on time.']].map(([title, meta, sub]) => row({ title, sub, meta })) })}
  ${acts(btn('Change one'), btn('Send 4 replies', 'primary'))}`,
);
const WAITING = fig(
  'Tell me when a message in Help has no answer for one day. In the last four weeks it would have told you three times. Then: a message on your phone.',
  `<p class="aui-say">Tell me when a message in <b>Help</b> has <b>no answer</b> for <b>one day</b>.</p>
  ${group({ rows: [row({ g: 'bell', title: 'Would have told you 3 times', sub: 'In the last four weeks' }), row({ g: 'phone', title: 'Then', meta: 'A message on your phone' })] })}
  ${acts(btn('Not now'), btn('Start checking', 'primary'))}`,
);

export default { 'customers/room': ROOM, 'customers/draft': DRAFT, 'customers/together': TOGETHER, 'customers/evidence': EVIDENCE, 'customers/replies': REPLIES, 'customers/waiting': WAITING };
