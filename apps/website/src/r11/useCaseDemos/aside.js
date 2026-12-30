// Step figures for four use cases of people who wouldn't look for a tool for coding agents: a contract to read until five, a meeting that has to become
// something by Friday, a club that one person looks after, and an app for two kinds of phone. On the .aui kit (engines/aui.js); nobody in here exists.
import { btn, choices, group, icon, notice, row, say, seg, toggle, you } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
const tick = `<span class="aui-row__meta">${icon('check', 15)}</span>`;
const was = (old, now) => `<span class="aui-row__meta">${old} → ${now}</span>`;
const list = (title, rows) => group({ title, rows: rows.map(row) });

/* The contract (read-the-contract): the lease for a shop, forty pages, an answer by five. */
const SAVED = fig(
  'Lease, 4 Mill Street: a Word file of 40 pages, saved as version 1. Asked what is being signed, the agent says: a shop for five years at €2,400 a month, which goes on for five more unless you write nine months before the end.',
  `${top('Lease, 4 Mill Street', 'Word · 40 pages · Version 1')}
  ${you('What would I be signing here? In three sentences, please.')}
  ${say('You rent the shop for five years, for €2,400 a month. It goes on for five more unless you write nine months before the end. When you leave, you put everything back the way it was.')}`,
);
const READERS = fig(
  'Three readers for version 1 of the lease, each with a question of its own. Claude Code: what will it cost, also later? Codex: how do I get out of it? Antigravity: what is missing?',
  `${top('Have it reviewed', 'Lease, 4 Mill Street · Version 1')}
  ${list('Readers', [{ g: 'm:claude', title: 'Claude Code', sub: 'What will it cost me, also later?' }, { g: 'm:codex', title: 'Codex', sub: 'How do I get out of it?' }, { g: 'm:antigravity', title: 'Antigravity', sub: 'What is missing that should be in here?' }])}
  ${acts(btn('Add a person'), btn('Start', 'primary'))}`,
);
const REMARKS = fig(
  'Page 12 of the lease, with the sentence “Repairs of the roof are paid by the tenant” marked, and the remark beside it: that is usually the owner’s part, and there is no limit. Claude found it, Codex agrees. Two more remarks on pages 31 and 38.',
  `${top('Page 12', '3 remarks · 40 of 40 pages read')}
  ${say('<mark style="padding:1px 2px;border-radius:4px;background:color-mix(in srgb, #f2a03c 32%, transparent);color:inherit">Repairs of the roof are paid by the tenant.</mark>')}
  ${notice({ title: 'You’d pay for the roof, without a limit', text: 'Claude found it, Codex agrees.' })}
  ${list('', [{ title: 'You can’t leave before 2031', meta: 'Page 31' }, { title: 'Nothing says when you get the key', meta: 'Not in here' }])}`,
);
const DECIDE = fig(
  'Remark 2 of 3: you can’t leave before 2031. Fix it, leave it, later or ask. Asked how, the reader suggests a way out after three years. The question was also passed on to Helen Marsh, a solicitor, who can answer.',
  `${top('You can’t leave before 2031', 'Remark 2 of 3 · Page 31')}
  ${say('I’d ask for a way out after three years, with six months’ notice. Is that usual for a shop like yours? Ask somebody who knows.')}
  ${list('', [{ g: 'user', title: 'Passed on to Helen Marsh', sub: 'Solicitor. She sees this question and your line.', meta: 'Asked' }])}
  ${acts(btn('Ask'), btn('Later'), btn('Leave it'), btn('Fix it', 'primary'))}`,
);
const VERSIONS = fig(
  'Version 1 and version 2 of the lease side by side. As you asked: the roof is paid by the owner, and you can leave after three years. Changed as well, and nobody asked: the rent went from €2,400 to €2,640 on page 4.',
  `${top('Version 1 and version 2', 'Lease, 4 Mill Street')}
  ${list('As you asked', [{ title: 'The roof', meta: 'Paid by the owner' }, { title: 'A way out', meta: 'After three years' }])}
  ${list('Changed as well', [{ title: 'Rent a month', sub: 'Page 4', right: was('€2,400', '€2,640') }])}`,
);
const ANSWER = fig(
  'A draft of the answer: thank you for the new version, two points are fine, and the rent should be €2,400 as before. With it, a Word copy that shows your change in Word’s own marks. You send it yourself.',
  `${top('Your answer', 'Draft · nothing has been sent')}
  ${say('Thank you for the new version. The roof and the way out are fine. On page 4 the rent has changed. We agreed on €2,400.')}
  ${list('', [{ g: 'pencil', title: 'Lease, with my change.docx', sub: 'Copy with tracked changes', meta: '1 change' }])}
  ${acts(btn('Change the words'), btn('Download both', 'primary'))}`,
);

/* The meeting (meeting-to-done): a bakery's app, pick-up in the shop, live on Friday. */
const NOTES = fig(
  'The notes from Monday’s meeting, pasted as they are, with a photo of the whiteboard. The agent makes six tasks of them, each with the name of the person who said it, and finds two things nobody said.',
  `${you('pick up in shop, LIVE FRI! ben: hours wrong. sam: gift wrap?? what if sold out… + whiteboard.jpg')}
  ${say('Six tasks, and two things nobody said.')}
  ${group({ rows: [row({ title: 'Choose a time to pick it up', meta: 'Maya' }), row({ title: 'Put the opening hours right', meta: 'Ben' }), row({ title: 'Gift wrapping', meta: 'Sam' })] })}`,
);
const OPEN = fig(
  'Two questions the meeting left open. When the bread is sold out, what does a customer see? Tomorrow’s times is chosen. Who reads the email first is answered: Priya. Send both answers.',
  `${top('Nobody said this', '2 questions from Monday’s notes')}
  ${say('<b>The bread is sold out. What does a customer see?</b>')}
  ${choices([{ label: 'Tomorrow’s times', on: true }, { label: 'Sold out, and nothing else' }])}
  ${group({ rows: [row({ title: 'Who reads the email first?', meta: 'Priya' })] })}
  ${acts(btn('Send 2 answers', 'primary'))}`,
);
const ORDER = fig(
  'Pick-up in the shop: Claude Code is on the times, and two others wait for it; Ben has the opening hours. The page in the app waits for the times, and putting it live waits for your yes.',
  `${top('Pick-up in the shop', 'Friday · 2 under way, 1 can start')}
  ${group({ title: 'Goes on now', rows: [row({ g: 'm:claude', title: 'Times to choose from', meta: '2 wait for it' }), row({ g: 'user', title: 'Opening hours', meta: 'Ben' })] })}
  ${group({ title: 'Waits', rows: [row({ g: 'clock', title: 'The page in the app', meta: 'For the times' }), row({ g: 'user', title: 'Put it live', meta: 'For your yes' })] })}`,
);
const CHANGED = fig(
  'The new plan before it counts: one task is new, because the shop closes at two on Saturdays, and gift wrapping falls away, because nobody has begun it. Five go on as they are. Leave it as it is, or use this plan.',
  `${top('The plan would change', 'Nothing has changed yet')}
  ${group({ rows: [row({ g: 'plus', title: 'Saturdays until two', meta: 'New' }), row({ g: 'stop', title: 'Gift wrapping', meta: 'Falls away' }), row({ g: 'check', title: '5 tasks', meta: 'Go on as they are' })] })}
  ${acts(btn('Leave it as it is'), btn('Use this plan', 'primary'))}`,
);
const BACK = fig(
  'The page in the app has come back and is ready for review: you choose a day and a time. Tried on a phone and a computer. Look at the preview, then ask for a change or accept.',
  `${top('The page in the app', 'Claude Code · Ready for review')}
  ${say('You choose a day, then a time. Full ones can’t be pressed.')}
  ${group({ rows: [row({ g: 'phone', title: 'Tried on a phone and a computer', right: tick }), row({ g: 'eye', title: 'Look at the preview', chev: true })] })}
  ${acts(btn('Ask for a change'), btn('Accept', 'primary'))}`,
);
const FRIDAY = fig(
  'What was said on Monday, and what is there on Friday: choosing a time, the opening hours and the email when it’s ready are live. Gift wrapping fell away on Wednesday.',
  `${top('Said on Monday, there on Friday', 'For everybody who was in the room')}
  ${group({ rows: [row({ title: 'Choose a time', meta: 'Live today' }), row({ title: 'Opening hours', meta: 'Live since Tuesday' }), row({ title: 'Email when it’s ready', meta: 'Live today' }), row({ title: 'Gift wrapping', meta: 'Fell away Wednesday' })] })}
  ${acts(btn('Share', 'primary'))}`,
);

/* The club (the-club): a swimming club, its page, its list of members and its letter. */
const DATE = fig(
  'Asked to move the summer party from 8 to 15 June, the agent found the old date in two places, on the front page and in the calendar, and shows both. Look at the page first, then put it online.',
  `${you('The summer party is on 15 June now. Show me first.')}
  ${say('The old date stood in two places. Both are changed.')}
  ${group({ rows: [row({ g: 'globe', title: 'Front page', right: was('8 June', '15 June') }), row({ g: 'clock', title: 'Calendar', right: was('8 June', '15 June') })] })}
  ${acts(btn('Look at the page'), btn('Put it online', 'primary'))}`,
);
const MEMBERS = fig(
  'The Excel list of members with three cells changed: the number of Otto Lind was 88, now 213; Mia Berg has a new address; Jon Aske’s fee is paid. Undo or keep. 209 other rows stayed as they were.',
  `${top('Members.xlsx', '3 places changed, everything else as it was')}
  ${group({ rows: [row({ title: 'Otto Lind', sub: 'Number, A89', right: was('88', '213') }), row({ title: 'Mia Berg', sub: 'Street, D41', right: was('Hill Rd 2', 'Quay 9') }), row({ title: 'Jon Aske', sub: 'Fee, F17', right: was('open', 'paid') })] })}
  ${acts(btn('Undo'), btn('Keep', 'primary'))}`,
);
const LETTER = fig(
  'The June letter in the club’s own newsletter service, filled in by the agent: to 212 members, the party is on the 15th. It stops before Send.',
  `${top('June letter', 'In your newsletter service · not sent')}
  ${group({ rows: [row({ title: 'To', meta: '212 members' }), row({ title: 'Subject', meta: 'The party is on the 15th' })] })}
  ${notice({ title: 'Sending is up to you', text: 'Read it once more.', acts: `${btn('Change something')}${btn('Send', 'primary')}` })}`,
);
const MONTHLY = fig(
  'On the first of every month at nine: read the calendar, write the letter, and stop for your yes. The letter of 1 June was sent after you changed one word.',
  `${top('The letter, every month', 'On the 1st at 9:00 · on')}
  ${group({ rows: [row({ g: 'clock', title: 'Read what’s in the calendar' }), row({ g: 'pencil', title: 'Write the letter' }), row({ g: 'user', title: 'Stop, and ask me' })] })}
  ${group({ rows: [row({ title: '1 June', sub: 'You changed one word', meta: 'Sent' })] })}`,
);
const KNOWN = fig(
  'What every session of the club’s project reads first: no party before 10 June, because the water is too cold, says Walter; no addresses on the page, because that was promised to the members; posters need a week at the printer’s.',
  `${top('What the project remembers', 'Every session reads this first')}
  ${group({ rows: [row({ title: 'No party before 10 June', sub: 'The water is too cold. Walter, 2019' }), row({ title: 'No addresses on the page', sub: 'Promised to the members' }), row({ title: 'Posters need a week', sub: 'The printer in Mill Street' })] })}`,
);
const NEXT = fig(
  'Edda has joined the club’s project. She may put the page online. The login for it stays on the club’s computer, and she never sees it.',
  `${top('Who looks after it', 'Swimming club · Project')}
  ${group({ rows: [row({ g: 'user', title: 'Edda Holm', meta: 'Since today' }), row({ g: 'globe', title: 'May put the page online', right: toggle(true) }), row({ g: 'key', title: 'The login for it', sub: 'Stays on the club’s computer' })] })}`,
);

/* The app (phone-app): an iPhone simulator and an Android emulator on one Mac. */
const TWO = fig(
  'Two phones on this Mac: the iPhone simulator and the Android emulator, both with the app open. The agent has signed up on both like a new customer: 2 minutes on the iPhone, stuck on Android at the date.',
  `${you('Sign up on both, like somebody new.')}
  ${group({ title: 'On this Mac', rows: [row({ g: 'phone', title: 'iPhone 16', sub: 'Simulator · app is open', meta: 'Signed up' }), row({ g: 'phone', title: 'Pixel 8', sub: 'Emulator · app is open', meta: 'Stuck at the date' })] })}
  ${say('On Android the calendar covers the button.')}`,
);
const LIFE = fig(
  'What the simulated iPhone runs into: dark, largest text, in Tokyo, and the app may not use the camera. The app shows a hint instead of a black picture. Take control.',
  `${top('iPhone 16', 'Simulator · you or the agent, one at a time')}
  ${group({ rows: [row({ title: 'Look', right: seg(['Light', 'Dark'], 1) }), row({ title: 'Text size', meta: 'Largest' }), row({ title: 'Place', meta: 'Tokyo' }), row({ title: 'May use the camera', right: toggle(false) })] })}
  ${acts(btn('Open a link in the app'), btn('Take control', 'primary'))}`,
);
const FILM = fig(
  'The recording from the Android emulator opens at 0:41, where it went wrong. Expected: the button Continue can be pressed. What happened: the calendar lies over it. Fix it, leave it, later, or open the finding.',
  `${top('Choose a date', 'Pixel 8 · opens at 0:41 of 1:20')}
  <span style="position:relative;display:block;height:26px;margin:2px 0 6px"><i style="position:absolute;left:0;right:0;top:10px;height:6px;border-radius:3px;background:color-mix(in srgb, #e5553f 38%, transparent)"></i><i style="position:absolute;left:51%;top:3px;width:16px;height:16px;border:3px solid currentColor;border-radius:50%;background:var(--bg)"></i></span>
  ${group({ rows: [row({ title: 'Expected', sub: '“Continue” can be pressed' }), row({ title: 'What happened', sub: 'The calendar lies over it' })] })}
  ${acts(btn('Leave it'), btn('Later'), btn('Fix it', 'primary'))}`,
);
const AGAIN = fig(
  'Sign up, three steps, played again on the iPhone simulator without AI: type a name, choose a date, press Continue. All passed. On the Pixel, Claude tried it again.',
  `${top('Sign up like somebody new', 'Saved test · without AI')}
  ${group({ rows: ['Type a name', 'Choose a date', 'Press “Continue”'].map((title) => row({ title, right: tick })) })}
  ${group({ rows: [row({ g: 'phone', title: 'iPhone 16', meta: 'Played again' }), row({ g: 'phone', title: 'Pixel 8', meta: 'Tried again by Claude' })] })}`,
);
const TESTERS = fig(
  'Build 48 is ready, made by the project’s own GitHub Actions workflow. It waits for a yes: send it to 12 testers? What’s different: the calendar no longer covers the button. Not yet, or send to testers.',
  `${top('Needs you', 'Build 48 · iPhone and Android')}
  ${group({ rows: [row({ g: 'circleCheck', title: 'Tests before the build', meta: '14 of 14' }), row({ g: 'box', title: 'Built by your own workflow', meta: 'GitHub Actions' })] })}
  ${notice({ title: 'Send build 48 to 12 testers?', text: 'What’s different: the calendar no longer covers the button.', acts: `${btn('Not yet')}${btn('Send to testers', 'primary')}` })}`,
);

export default {
  'contract/saved': SAVED, 'contract/readers': READERS, 'contract/remarks': REMARKS, 'contract/decide': DECIDE, 'contract/versions': VERSIONS, 'contract/answer': ANSWER,
  'meeting/notes': NOTES, 'meeting/open': OPEN, 'meeting/order': ORDER, 'meeting/changed': CHANGED, 'meeting/back': BACK, 'meeting/friday': FRIDAY,
  'club/date': DATE, 'club/members': MEMBERS, 'club/letter': LETTER, 'club/monthly': MONTHLY, 'club/known': KNOWN, 'club/next': NEXT,
  'phone/two': TWO, 'phone/life': LIFE, 'phone/film': FILM, 'phone/again': AGAIN, 'phone/testers': TESTERS,
};
