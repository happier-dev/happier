// Step figures for four use cases that take longer than a day or more than one person: a careful release, work handed on across time zones, a project
// nobody can explain, a night of attempts. Drawn on the .aui kit (engines/aui.js), only as large as a step card needs. Nobody in here exists.
import { btn, group, notice, row, say, toggle, tools, you } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;

/* A careful release (release-to-a-few-first): the words and rules are those of /features/feature-flags. */
const ASK = fig(
  'Asked to put the new checkout behind a flag, the agent has built both versions into the app, opened both, and left the new one switched off.',
  `${you('Put the new checkout behind a flag. First us, then 10 in 100, then everybody. If payments fail, go back.')}
  ${tools([{ g: 'pencil', name: 'Edited', detail: 'checkout.tsx' }, { g: 'eye', name: 'Opened both versions', detail: 'desktop and phone' }])}
  ${say('Both are in the app. The new one is switched off.')}`,
);
const FIRST = fig(
  'New checkout, Production: you and two colleagues have it. It goes back when 1 in 100 payments fails, to the old checkout.',
  `${top('New checkout', 'Production')}
  ${group({ rows: [row({ g: 'user', title: 'Who has it', meta: 'You, Maya and Ben' }), row({ g: 'activity', title: 'Goes back when', sub: '1 in 100 payments fails' }), row({ g: 'steer', title: 'Goes back to', meta: 'The old checkout' })] })}
  ${acts(btn('Turn off'), btn('Give it to 10 in 100', 'primary'))}`,
);
const TEN = fig(
  'New checkout: 10 in 100 visitors have it since 16:20. 412 payments, none failed. Whoever has it keeps it when the share grows.',
  `${top('New checkout', 'Production · 10 in 100 since 16:20')}
  ${group({ rows: [row({ g: 'layers', title: '10 in 100 visitors', sub: 'Whoever has it keeps it' }), row({ g: 'activity', title: 'Payments that failed', sub: 'With the new checkout only', meta: '0 of 412' })] })}
  ${acts(btn('Turn off'), btn('Give it to 50 in 100', 'primary'))}`,
);
const BACK = fig(
  'The new checkout went back by itself at 17:12: 3 in 100 payments failed, and 1 was allowed. The old checkout is confirmed for everybody.',
  `${notice({ title: 'New checkout went back by itself', text: '3 in 100 payments failed, and 1 was allowed.' })}
  ${group({ rows: [row({ g: 'circleCheck', title: 'The old checkout is back', sub: 'Confirmed at 17:13', meta: 'Everybody' }), row({ g: 'server', title: 'Who did it', meta: 'Your Home' })] })}
  ${acts(btn('Look into it', 'primary'))}`,
);
const ALL = fig(
  'The history of the new checkout on Friday: 10 in 100, back to off by the check on payments, 10 in 100 again, 50 in 100, and everybody at 20:05.',
  `${top('New checkout', 'History · Friday')}
  ${group({ rows: [row({ g: 'layers', title: '50 in 100 → everybody', sub: 'Jamal', meta: '20:05' }), row({ g: 'layers', title: '10 → 50 in 100', sub: 'Jamal', meta: '19:10' }), row({ g: 'layers', title: 'Off → 10 in 100', sub: 'Jamal', meta: '18:30' }), row({ g: 'activity', title: 'Went back to off', sub: 'The check on payments', meta: '17:12' })] })}`,
);
const TIDY = fig(
  'Flags that can leave the code: New checkout, everybody has it, 214 lines of the old one. New search, everybody has it, 88 lines. Holiday look stays on purpose. One pull request.',
  `${top('Can leave the code', 'One pull request for all of them')}
  ${group({ rows: [row({ g: 'check', title: 'New checkout', sub: 'Everybody has it', meta: '−214 lines' }), row({ g: 'check', title: 'New search', sub: 'Everybody has it', meta: '−88 lines' }), row({ g: 'pin', title: 'Holiday look', meta: 'Stays on purpose' })] })}
  ${acts(btn('See the lines'), btn('Take them out', 'primary'))}`,
);

/* Work handed on across time zones (across-time-zones): Ana in Lisbon, Wen in Singapore, seven hours apart in summer. */
const WHO = fig(
  'Team sessions of the project: The new totals, Wen Li, running. The old exports, Ana Duarte, running. Refund emails, no one yet.',
  `${top('Team sessions', 'Shared work you can open')}
  ${group({ rows: [row({ g: 'm:codex', title: 'Invoices: the new totals', sub: 'Responsible: Wen Li', meta: 'Running' }), row({ g: 'm:claude', title: 'Invoices: the old exports', sub: 'Responsible: Ana Duarte', meta: 'Running' }), row({ g: 'm:claude', title: 'Refund emails', sub: 'Responsible: no one', meta: 'Idle' })] })}`,
);
const PASS = fig(
  'The session Invoices: the old exports, now with Wen Li as the responsible person. He can steer, and he can approve while Ana is asleep. Same session, same files, on build-box.',
  `${top('Invoices: the old exports', 'Session · running on build-box')}
  ${group({ rows: [row({ g: 'user', title: 'Responsible', sub: 'Was Ana Duarte', meta: 'Wen Li' }), row({ g: 'steer', title: 'Wen’s access', meta: 'Can steer' }), row({ g: 'shield', title: 'Wen can approve requests', right: toggle(true) })] })}
  ${say('Four of six exports are done. The fifth waits for the test data.')}`,
);
const QUIET = fig(
  'Wen’s notifications: quiet from 22:00 to 8:00 in Singapore time, sessions assigned to him are Important, and two things wait in his Inbox.',
  `${top('Notifications', 'Wen Li · Singapore time')}
  ${group({ rows: [row({ g: 'clock', title: 'Quiet hours', meta: '22:00 to 8:00' }), row({ g: 'user', title: 'Sessions assigned to me', meta: 'Important' }), row({ g: 'layers', title: 'Shared through the Team', meta: 'Off' })] })}
  ${notice({ tone: 'quiet', title: '2 things wait in your Inbox', text: 'Nothing was sent to your phone since 22:00.' })}`,
);
const OWN = fig(
  'A task, Tests for the new totals, given to Wen Li. His own crew works on it, on his computer and his account. The result he sent back: 42 tests, all pass.',
  `${top('Tests for the new totals', 'Task · for Wen Li')}
  ${group({ rows: [row({ g: 'layers', title: 'Who works on it', meta: 'Wen’s own crew' }), row({ g: 'laptop', title: 'Where', meta: 'His computer, his account' }), row({ g: 'circleCheck', title: 'What he sent back', sub: '42 tests, all pass', meta: '11:20' })] })}`,
);
const DECIDED = fig(
  'A decision kept with the project: Totals are rounded per line, not per invoice. Why: the tax office adds up the lines. Decided by Wen Li on Wednesday.',
  `${top('Round each line, not the invoice', 'Decision · kept with the project')}
  ${group({ rows: [row({ g: 'chat', title: 'Why', sub: 'The tax office adds up the lines' }), row({ g: 'user', title: 'Decided by', meta: 'Wen Li, Wednesday' }), row({ g: 'eye', title: 'Who sees it', meta: 'Every session here' })] })}`,
);

/* A project nobody can explain (inherited-project): a shop's code after its last developer has left. */
const SIDE = fig(
  'A side question while the agent draws the map: Why does the order job sleep for 40 seconds? The answer: the old warehouse system locks the file while it writes. The comment from 2019 says so. Read-only, the main task goes on.',
  `${top('Why does the order job wait 40 seconds?', 'Side question · read-only')}
  ${say('The old warehouse system locks the file while it writes. Without the pause, every tenth order got lost. A commit from 2019 says so.')}
  ${group({ rows: [row({ g: 'eye', title: 'Read for this', sub: 'jobs/orders.php and its history', meta: '2 files' })] })}
  ${acts(btn('Copy'), btn('Continue as side chat'))}`,
);
const HUNT = fig(
  'A Hunt through the whole codebase: 1,214 files read, 3 things found, each with how to see it. Refunds over 1,000 euros are rounded down. The backup hasn’t run since June. One page can be opened without signing in.',
  `${top('The whole shop', 'Hunt · 1,214 files · finished 02:40')}
  ${group({ rows: [row({ g: 'activity', title: 'The backup hasn’t run since June', sub: 'See it: the last file is from 14 June' }), row({ g: 'lock', title: 'One page opens without signing in', sub: 'See it: /admin/export' }), row({ g: 'hash', title: 'Big refunds are rounded down', sub: 'See it: refund €1,000.50' })] })}
  ${acts(btn('Choose what to repair', 'primary'))}`,
);
const KEPT = fig(
  'What every new session reads first in this project: How an order travels, the map. Never remove the 40 seconds, a decision. How to run it here, four steps. Added by Elif.',
  `${top('What sessions here read first', 'Project context · 3 of 3 fit')}
  ${group({ rows: [row({ g: 'map', title: 'How an order travels', sub: 'The map, 1 page', meta: '1' }), row({ g: 'pin', title: 'Leave the 40 seconds alone', sub: 'Decision, with the reason', meta: '2' }), row({ g: 'terminal', title: 'How to start it here', sub: '4 steps', meta: '3' })] })}`,
);

/* A night of attempts (overnight-research): a model that knows birds by their song, twelve tries, one answer. */
const BIRDS = [['', 'Before', '71.2'], ['4', 'Second loss term', '69.8'], ['7', 'Longer clips', '74.0'], ['9', 'Twice the size', 'Over 8 GB'], ['11', 'Longer clips, rain mixed in', '76.4']];
const AIM = fig(
  'The experiment before it starts. Better means: more birds recognised, now 71.2 in 100. Must not get worse: memory at most 8 GB. It ends after 12 tries, 20 euros or at 7:00, whichever comes first.',
  `${top('Know more birds by their song', 'Not started')}
  ${group({ rows: [row({ g: 'chart', title: 'Birds recognised', sub: 'More is better', meta: 'Now 71.2 in 100' }), row({ g: 'server', title: 'Memory', sub: 'Must not get worse', meta: 'At most 8 GB' }), row({ g: 'clock', title: 'Ends after', meta: '12 tries, €20 or 7:00' })] })}
  ${acts(btn('Cancel'), btn('Start', 'primary'))}`,
);
const NIGHT = fig(
  'Before, and four of the twelve tries. Before: 71.2. Second loss term: 69.8. Longer clips: 74.0. Twice the size: too much memory. Longer clips with rain mixed in: 76.4, the best so far.',
  `${top('Know more birds by their song', '12 tries · finished 05:48 · best 76.4')}
  ${group({ rows: BIRDS.map(([n, name, value]) => row({ g: n === '11' ? 'circleCheck' : n ? 'hash' : 'chart', title: n ? `${n} · ${name}` : name, meta: value })) })}`,
);
const AGAIN = fig(
  'Measured again from the beginning, three times: before 71.0 to 71.5, now 75.7 to 76.3. It is better. Memory 6.9 GB, within the limit.',
  `${top('It’s better: 76 birds in 100 instead of 71', 'Measured again at 06:20, from the beginning')}
  ${group({ rows: [row({ g: 'chart', title: 'Before', sub: '3 readings', meta: '71.0 to 71.5' }), row({ g: 'chart', title: 'Try 11', sub: '3 readings', meta: '75.7 to 76.3' }), row({ g: 'server', title: 'Memory', sub: 'At most 8 GB', meta: '6.9 GB' })] })}
  ${acts(btn('See the change'), btn('Keep it', 'primary'))}`,
);
const FIND = fig(
  'A question in Search: why did we drop the second loss? The answer, from the experiment in October: 69.8 instead of 71.2, it learned the hum of the microphones. Opens at that message.',
  `${top('Why did we drop the second loss?', 'Search · by meaning')}
  ${group({ rows: [row({ g: 'activity', title: 'Try 4: it learned the hum', sub: 'Of the microphones, not the birds · October', meta: '69.8' }), row({ g: 'chat', title: '“Not this again, please.”', sub: 'Farid, the same night', chev: true })] })}`,
);

export default {
  'research/aim': AIM, 'research/night': NIGHT, 'research/again': AGAIN, 'research/find': FIND,
  'inherit/side': SIDE, 'inherit/hunt': HUNT, 'inherit/kept': KEPT,
  'zones/who': WHO, 'zones/pass': PASS, 'zones/quiet': QUIET, 'zones/own': OWN, 'zones/decided': DECIDED,
  'rollout/ask': ASK, 'rollout/first': FIRST, 'rollout/ten': TEN, 'rollout/back': BACK, 'rollout/all': ALL, 'rollout/tidy': TIDY,
};
