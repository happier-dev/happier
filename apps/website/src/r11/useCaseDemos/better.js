// Step figures for four use cases about having it better: a slow page (make-it-faster), a bill that grows (cut-the-cloud-bill), a holiday
// (two-weeks-off) and a company in which everybody gets agents (agents-for-everyone). Drawn on the .aui kit (engines/aui.js), only as large as a
// step card needs. The words are those of the feature page behind each step. Nobody in here exists.
import { btn, choices, field, group, meter, notice, row, say, toggle, tools, you } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
const good = (t) => `<b style="color:var(--fg)">${t}</b>`;

/* A slow page (make-it-faster): the ticket page of a small theatre. The rules are those of /features/goals. */
const SLOW = fig(
  'The ticket page feels slow. The agent opened it five times, the way a customer on a phone does: 4.2 seconds until somebody can pick a seat. Good enough would be under 2 seconds.',
  `${you('The ticket page feels slow. Can you do something about it?')}
  ${say('I opened it five times, the way a customer on a phone does.')}
  ${group({ rows: [row({ g: 'clock', title: '4.2 seconds', sub: 'Until you can pick a seat', meta: 'The middle of five' }), row({ g: 'activity', title: 'Good enough', right: field('Under 2 seconds') })] })}`,
);
const STAY = fig(
  'What must stay, looked at on every try: paying works, a seat that is shown is free, all 186 tests pass. It ends after 14 tries, €8 or at seven.',
  `${top('What must stay', 'Looked at on every single try')}
  ${group({ rows: [row({ g: 'check', title: 'Paying with a card works' }), row({ g: 'check', title: 'A seat that is shown is free' }), row({ g: 'check', title: 'All 186 tests pass', sub: 'None left out' })] })}
  ${group({ rows: [row({ g: 'hourglass', title: 'Ends after', meta: '14 tries, €8 or 07:00' })] })}
  ${acts(btn('Not yet'), btn('Start tonight', 'primary'))}`,
);
const TRIES = fig(
  'Try 9 of 14 is running, best so far 2.3 seconds. Smaller seat map, 3.1 seconds, kept. Map drawn first, 2.3 seconds, kept. Free seats from an hour ago, 1.2 seconds, broke something.',
  `${top('Faster ticket page', 'Try 9 of 14 · best so far 2.3 s')}
  ${group({ rows: [row({ g: 'check', title: 'A lighter seat map', sub: 'Kept', meta: '3.1 s' }), row({ g: 'stop', title: 'Free seats from an hour ago', sub: 'A seat was sold twice', meta: '1.2 s' }), row({ g: 'check', title: 'The seats first, the photos later', sub: 'Kept', meta: '2.3 s' }), row({ g: 'hourglass', title: 'Ask for all prices at once', meta: 'Measuring' })] })}`,
);
const PATH = fig(
  '1.6 instead of 4.2 seconds. 14 tries, four of them helped: a lighter seat map, the seats first, all prices at once, two fonts instead of six. Ten didn’t help.',
  `${top('1.6 instead of 4.2 seconds', '14 tries, four of them helped')}
  ${group({ rows: [row({ title: 'A lighter seat map', meta: '−1.1 s' }), row({ title: 'The seats first, the photos later', meta: '−0.8 s' }), row({ title: 'All prices at once', meta: '−0.5 s' }), row({ title: 'Two fonts, not six', meta: '−0.2 s' }), row({ g: 'list', title: 'Didn’t help', sub: 'Each one with its reason', meta: '10', chev: true })] })}`,
);
const TWICE = fig(
  'Measured again by Codex, which didn’t build it: before, 4.1 to 4.3 seconds. The new version, 1.6 to 1.7. Everything that must stay is still there. Keep it.',
  `${top('It’s faster: 1.6 instead of 4.2 seconds', 'Measured again by Codex, from the beginning')}
  ${group({ rows: [row({ title: 'Before', sub: '5 readings', meta: '4.1 to 4.3 s' }), row({ title: 'Try 13', sub: '5 readings', meta: good('1.6 to 1.7 s') }), row({ g: 'circleCheck', title: 'What must stay', meta: '3 of 3' })] })}
  ${acts(btn('Open both'), btn('Keep it', 'primary'))}`,
);
const DAYS = [1.6, 1.7, 1.6, 1.5, 1.6, 1.7, 1.6, 1.6];
const WATCH = fig(
  'Tell me when the ticket page takes longer than 2 seconds, two days in a row. Eight days since it went online, all between 1.5 and 1.7 seconds. All quiet.',
  `<p class="aui-say">Tell me when the ticket page takes <b>longer than 2</b> seconds, <b>two days in a row</b>.</p>
  <svg viewBox="0 0 400 96" width="100%" style="display:block;margin:12px 0 6px"><path d="M0 52H400" stroke="#d98a2b" stroke-width="2" stroke-dasharray="6 6"/><path d="M8 6L60 8L112 4L138 ${96 - 22 * 1.6}${DAYS.map((v, i) => `L${168 + i * 31} ${(96 - v * 22).toFixed(1)}`).join('')}" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/><path d="M125 0V96" stroke="currentColor" stroke-width="1.500" opacity=".35"/></svg>
  ${group({ rows: [row({ g: 'bell', title: 'All quiet', sub: 'Since the new page went online', meta: '1.6 s' })] })}`,
);

/* A bill that grows (cut-the-cloud-bill): what is paid by the hour, by the month and by the token. */
const COSTS = fig(
  'A board called What we pay, this month so far: €212. Agents €74, servers €61, databases €19, cloud computers €58, which is new this month.',
  `${top('What we pay', 'Board · this month so far, €212')}
  ${group({ rows: [row({ g: 'sparkle', title: 'Agents', sub: 'From Usage', meta: '€74' }), row({ g: 'server', title: 'Servers', sub: '3 at Hetzner', meta: '€61' }), row({ g: 'monitor', title: 'Cloud computers', sub: 'By the hour', meta: '€58' }), row({ g: 'stack', title: 'Databases', sub: '2 of them', meta: '€19' })] })}`,
);
const NOBODY = fig(
  'Cloud computers: checkout-fixes, Priya, 9 hours. nightly-e2e, Jonas, 14 hours. Under No Happier record stands one that has run for 46 days, about €54. Delete asks first.',
  `${top('Cloud computers', '3 are running · paid by your own account')}
  ${group({ rows: [row({ g: 'm:claude', title: 'order-page', sub: 'Femke · 9 h this month', meta: 'Running' }), row({ g: 'm:codex', title: 'nightly-tests', sub: 'Femke · 14 h this month', meta: 'Running' })] })}
  ${notice({ title: 'No Happier record', text: 'On for 46 days, about €54. Nobody here knows it any more.', acts: `${btn('Delete', 'primary')}${btn('Leave it')}` })}`,
);
const HABIT = fig(
  'Coach found re-read files: one file was read 14 times after a compaction, about €9 a month. Pin it to the context, or see why. Undo stays there.',
  `${top('Coach', 'Looked at your last four weeks')}
  ${notice({ title: 'The same file, read 14 times a day', text: '<b>order-rules.md</b> is read again after every break. That’s about €9 a month.', acts: `${btn('Pin it to the context', 'primary')}${btn('Why?')}` })}
  ${group({ rows: [row({ g: 'check', title: 'Short look-ups on a small model', sub: 'Mended on Monday', meta: '−€11', right: btn('Undo', 'text') })] })}`,
);
const LESS = fig(
  'Get what our servers cost under €35 a month. Nothing may get slower. It was €61. Try 3: the order server on a smaller size, €34. Orders load as fast as before, all tests pass. Nothing changes until you say yes.',
  `${you('Get what our servers cost under €35 a month. Nothing may get slower.')}
  ${group({ rows: [row({ g: 'server', title: 'The order server, two sizes smaller', sub: 'It used 6% of the big one', meta: `<s style="opacity:.6">€61</s>&nbsp; ${good('€34')}` }), row({ g: 'circleCheck', title: 'Orders load as fast as before', meta: '0.4 s' }), row({ g: 'circleCheck', title: 'All tests pass', meta: '96 of 96' })] })}
  ${notice({ title: 'Move it on Sunday at 4:00?', text: 'You see the price before anything is ordered.', acts: `${btn('Yes, move it', 'primary')}${btn('Not yet')}` })}`,
);
const BELL = fig(
  'Limits for next month. Agents, €60: ask me first. Cloud computers, 40 hours: nothing new starts. The whole bill: tell me when it goes above €140.',
  `${top('Next month', 'What may be spent, and what happens then')}
  ${group({ rows: [row({ g: 'sparkle', title: 'The nightly job', sub: 'Asks me at that amount', meta: '€1.50' }), row({ g: 'monitor', title: 'Cloud computers', sub: 'Then nothing new starts', meta: '40 hours' }), row({ g: 'bell', title: 'The whole bill', sub: 'Tell me when it goes above', meta: '€140' })] })}`,
);

/* A holiday (two-weeks-off): what goes on, what waits, who may say yes, what may wake you. */
const WEEKLY = fig(
  'What repeats every week, handed to the Bot Caretaker: answer what customers ask every day, the backup check on Sunday, small updates on Tuesday, the newsletter as a draft. The first round is done, 3 of 3.',
  `${top('Caretaker', 'Bot · runs on mini-pc, which stays on')}
  ${group({ rows: [row({ g: 'chat', title: 'Answer what it knows', sub: 'Every day', right: toggle(true) }), row({ g: 'stack', title: 'Is the backup there?', sub: 'Sundays, 8:00', right: toggle(true) }), row({ g: 'shield', title: 'Small updates, tests first', sub: 'Tuesdays, 9:00', right: toggle(true) })] })}
  ${notice({ tone: 'quiet', title: 'First round done, 3 of 3', text: 'You were still here to watch it.' })}`,
);
const WAITS = fig(
  'Waits for Tove: put a new version online, ask first. Spend money, ask first. Write to all customers, ask first. No merges until 17 February, because she is away.',
  `${top('Asks first', 'Caretaker and everybody who works for it')}
  ${group({ rows: [row({ g: 'upload', title: 'Put a new version online', meta: 'Ask first' }), row({ g: 'send', title: 'Write to all customers', meta: 'Ask first' }), row({ g: 'key', title: 'Spend money', meta: 'Always asks' })] })}
  ${group({ title: 'Remembered', rows: [row({ g: 'pin', title: 'Nothing new until 16 February', sub: 'Tove is in the snow · expires by itself' })] })}`,
);
const STANDIN = fig(
  'The session Looks after the shop is shared with Arne: he can steer, and he can approve requests. He gets a push for what is important. His own switch says so.',
  `${top('Share “Looks after the shop”', 'Session · the Bot’s own')}
  ${group({ rows: [row({ g: 'user', title: 'Arne', sub: 'A friend', right: field('Can steer') }), row({ g: 'shield', title: 'Arne can approve requests', sub: 'A switch of its own', right: toggle(true) })] })}
  ${group({ rows: [row({ g: 'bell', title: 'Arne hears', sub: 'Questions and failures', meta: 'Important' })] })}
  ${acts(btn('Done', 'primary'))}`,
);
const WAKE = fig(
  'Notifications on Tove’s phone: a service is down, on. Something failed, off. Questions and permission requests, off. Finished work, off. What is off waits in the Inbox.',
  `${top('Notifications', 'This phone')}
  ${group({ rows: [row({ g: 'activity', title: 'A service is down', sub: 'After three failed checks', right: toggle(true) }), row({ g: 'stop', title: 'Something failed', right: toggle(false) }), row({ g: 'chat', title: 'Questions and approvals', right: toggle(false) }), row({ g: 'circleCheck', title: 'Finished work', right: toggle(false) })] })}
  ${notice({ tone: 'quiet', title: 'The rest waits in your Inbox', text: 'Nothing is lost, and nothing rings.' })}`,
);
const NIGHT = fig(
  'Order mails stopped at 3:12. The shop itself is fine. The Bot found the cause, a small update from Tuesday, and asked to go back one version. Arne said yes at 3:15. The mails go out again since 3:17.',
  `${top('Order mails aren’t going out', '3:12 · the shop itself is fine')}
  ${tools([{ g: 'search', name: 'Looked into it', detail: 'Tuesday’s small update' }, { g: 'steer', name: 'Asked to go back one version', detail: 'asks first' }])}
  ${group({ rows: [row({ g: 'user', title: 'Arne said yes', meta: '3:15' }), row({ g: 'circleCheck', title: 'The mails go out again', sub: '4 were waiting, all sent', meta: '3:17' })] })}`,
);
const MONDAY = fig(
  'The project’s Overview on Monday, since Friday two weeks ago. Needs you: may the newsletter go out? Didn’t work: Tuesday’s update, taken back by Arne. Came back: 11 updates in one list. Done without asking: 64 answers.',
  `${top('Since you were here', 'Overview · Friday two weeks ago')}
  ${group({ title: 'Needs you', rows: [row({ g: 'send', title: 'The February letter', sub: '612 people get it', right: btn('Read it') })] })}
  ${group({ title: 'Didn’t work', rows: [row({ g: 'shield', title: 'Tuesday’s update', sub: 'Taken back at 3:16 · Arne' })] })}
  ${group({ title: 'Done without asking', rows: [row({ g: 'chat', title: '64 questions answered', sub: 'Read any of them', chev: true })] })}`,
);

/* Everybody gets agents (agents-for-everyone): sixty people, one key. */
const ONEKEY = fig(
  'Share the company’s AI Gateway with everybody at Halcyon, 60 people: let them use it. The key stays on key-box. Six models are allowed.',
  `${top('Who can use it', 'AI Gateway · Halcyon, 60 people')}
  ${choices([{ label: 'Let them use it', sub: 'Their agents use it through the computer that holds the key', on: true }, { label: 'Give them the value', sub: 'They can copy it, and keep the copy' }])}
  ${group({ rows: [row({ g: 'key', title: 'Runs through key-box', sub: 'The key stays there', meta: 'Online' }), row({ g: 'sparkle', title: 'Allowed models', meta: '6 of 41' })] })}`,
);
const GROUPS = fig(
  'Groups that come from the company directory: Kitchen 14, Laundry and post 15, Garden and band 12, Bridge and engine 19. Somebody new is in the right group on the first morning.',
  `${top('Groups', 'From your directory · 60 people')}
  ${group({ rows: [row({ g: 'user', title: 'Kitchen', meta: '14' }), row({ g: 'user', title: 'Laundry and post', meta: '15' }), row({ g: 'user', title: 'Garden and band', meta: '12' }), row({ g: 'user', title: 'Bridge and engine', meta: '19' })] })}
  ${notice({ tone: 'quiet', title: 'Signs in with the company account', text: 'Nobody gets a second password.' })}`,
);
const BOWLS = fig(
  'Limits by group for a week: Kitchen €40, 52% used. Laundry €25, 31% used. Band €15, 100% used, the next request waits until Monday. Everybody else goes on.',
  `${top('Limits by group', 'Each week · starts again on Monday')}
  ${group({ rows: [row({ title: 'Kitchen', sub: '€40 a week', right: meter(0.52, '52%') }), row({ title: 'Laundry', sub: '€25 a week', right: meter(0.31, '31%') }), row({ title: 'Band', sub: '€15 a week', right: meter(1, 'Used up', { tone: 'needs' }) })] })}
  ${notice({ tone: 'quiet', title: 'The band waits until Monday', text: 'Everybody else goes on.' })}`,
);
const FIRSTDAY = fig(
  'What new members of the group Post get: Claude Code, chosen already, the project Letters, the skill Reads bad handwriting, and a first message to send: sort this morning’s letters by street.',
  `${top('What new members get', 'Group · Post')}
  ${group({ rows: [row({ g: 'm:claude', title: 'Claude Code', sub: 'Already chosen' }), row({ g: 'folder', title: 'Letters', sub: 'Project' }), row({ g: 'book', title: 'How we write addresses', sub: 'Skill' })] })}
  ${group({ title: 'First message', rows: [row({ g: 'pencil', title: '“Sort this morning’s letters by street.”', sub: 'They can change it before they send it' })] })}
  ${acts(btn('Preview as a member', 'primary'))}`,
);
const RULES = fig(
  'Rules that hold for everybody. Publish outside the company: ask first, fixed by Halcyon. Send to customers: ask first, fixed. Highest permission: accept edits, fixed. Rounds of fixing: 3, everybody may change it.',
  `${top('For everybody', 'Set once, by Halcyon')}
  ${group({ rows: [row({ g: 'globe', title: 'Publish outside', meta: 'Ask first' }), row({ g: 'send', title: 'Write to customers', meta: 'Ask first' }), row({ g: 'shield', title: 'As far as it goes', meta: 'Accept edits' })] })}
  ${notice({ title: 'May I put the menu on the website?', text: 'Theo’s agent asks Theo, and the kitchen’s lead says yes.', acts: `${btn('Look at it')}${btn('Yes', 'primary')}` })}`,
);
const BRINGS = fig(
  'Usage of the shared account in October: 47 of 60 people used it. Theo, 61 sessions, €21. Rosa, 48 sessions, €17. Milan, 2 sessions, €0.30. Private accounts aren’t in here. Export as CSV.',
  `${top('October', 'The shared account, by person')}
  ${group({ rows: [row({ g: 'activity', title: 'People who used it', meta: '47 of 60' }), row({ g: 'user', title: 'Theo', sub: '61 sessions', meta: '€21.40' }), row({ g: 'user', title: 'Rosa', sub: '48 sessions', meta: '€17.10' }), row({ g: 'user', title: 'Milan', sub: '2 sessions', meta: '€0.30' })] })}
  ${acts(btn('By model'), btn('Export CSV'))}`,
);

export default {
  'faster/slow': SLOW, 'faster/stay': STAY, 'faster/tries': TRIES, 'faster/path': PATH, 'faster/twice': TWICE, 'faster/watch': WATCH,
  'bill/costs': COSTS, 'bill/nobody': NOBODY, 'bill/habit': HABIT, 'bill/less': LESS, 'bill/bell': BELL,
  'away/weekly': WEEKLY, 'away/waits': WAITS, 'away/standin': STANDIN, 'away/wake': WAKE, 'away/night': NIGHT, 'away/monday': MONDAY,
  'everyone/key': ONEKEY, 'everyone/groups': GROUPS, 'everyone/limits': BOWLS, 'everyone/first': FIRSTDAY, 'everyone/rules': RULES, 'everyone/brings': BRINGS,
};
