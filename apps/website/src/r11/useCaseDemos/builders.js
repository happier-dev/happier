// Step figures for four stories of people who build alone: one-person-company, night-watch, from-sketch-to-live and the-number-fell. Drawn on the .aui
// kit (engines/aui.js), as small as a step card needs them. The guide, the bakery and the snack bar are examples; nobody in here exists.
import { btn, choices, event, group, head, icon, mark, meter, notice, ok, row, say, state, toggle, you } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
const good = (done) => state({ done, fixed: 'done' });
const amber = '#b87514';

/* One-person company: a guide to a whole valley, the work of a company, and one person who wants it by Friday. */
const PLAN = fig(
  'You ask for a guide to the whole valley: 300 places, four languages, a website and an app, online by Friday. The agent answers with a plan in four parts, 86 tasks. Nothing has started: Edit, Save tasks or Start work.',
  `${you('A guide to our valley: 300 places, four languages, website and app. Show me the plan first.')}
  ${group({ title: 'Plan', rows: [row({ g: 'm:antigravity', title: '300 places, with pictures', sub: 'Three places first', meta: '40 tasks' }), row({ g: 'm:codex', title: 'Website and app', meta: '24 tasks' }), row({ g: 'm:claude', title: 'Four languages', sub: 'After the places', meta: '16 tasks' }), row({ g: 'm:codex', title: 'Try all of it', meta: '6 tasks' })] })}
  ${acts(btn('Edit', 'text'), btn('Save tasks'), btn('Start work', 'primary'))}`,
);
const ASKED = fig(
  'A worker called Places asks: eleven places have no opening hours, leave the line out or write “ask there”? The lead of the guide answers: write “ask there”, with the phone number. The worker goes on.',
  `${head({ mark: 'm:antigravity', title: 'Places', sub: 'For the lead', pill: { tone: 'work', text: 'Working' } })}
  ${say('Eleven places have no opening hours. Leave the line out, or write “ask there”?')}
  ${you('“Ask there”, with the phone number under it. The same for all 300.', 'From Valley guide')}
  ${say(`Done for these eleven, and noted for the others. ${ok('50 of 50')}`)}`,
);
const THREE = fig(
  'Two of three questions, answered together: nine closed places stay, with a note; the app works without the internet. Each answer goes back to the one who asked. Send 3 answers.',
  `${top('Answer 3 questions', 'Each answer goes back to the one who asked.')}
  ${[['antigravity', 'Places', 'Nine places have closed. And now?', 'Leave them out', 'Keep, with a note', 1], ['codex', 'App', 'Should it work without the internet?', 'Yes, all of it', 'Only the map', 0]].map(([m, who, q, a, b, on]) => `<div style="margin:2px 0 12px"><p class="aui-note" style="display:flex;gap:7px;align-items:center;margin:0 0 3px">${mark(m, 14)}${who}</p><p style="margin:0 0 7px;font-weight:600;font-size:14.5px">${q}</p>${choices([{ label: a, on: !on }, { label: b, on: !!on }])}</div>`).join('')}
  ${acts(btn('Cancel', 'text'), btn('Send 3 answers', 'primary'))}`,
);
const WHOLE = fig(
  'All five parts are checked. Then one visitor goes through the whole guide: reads about a mill in German and asks for the way. The way breaks: the map gives metres, the app reads kilometres. Repair one of the two, and it goes through once more.',
  `${top('One visitor, all the way through', 'Every part passed on its own')}
  ${group({ rows: [row({ g: 'globe', title: 'Reads it in German', right: good('Works') }), row({ g: 'map', title: 'Asks for the way', sub: '1,200 km on foot', right: `<span class="aui-row__meta" style="color:${amber}">Doesn’t fit</span>` })] })}
  ${notice({ title: 'Map and App don’t fit', text: 'The map gives metres, and the app reads kilometres. Both are right by themselves.', acts: `${btn('Repair it', 'primary')}${btn('Open both')}` })}`,
);
const BACK = fig(
  'The project’s Overview, since this morning. Needs you: put it online? Didn’t work: two pictures. Came back: website and app, version 3. 84 of 86 tasks are done.',
  `${top('Since you were here', 'valley-guide · this morning')}
  ${notice({ title: 'Put it online?', text: 'Nobody else has seen it yet.', acts: `${btn('Look first', 'primary')}${btn('Later')}` })}
  ${group({ title: 'Didn’t work', rows: [row({ g: 'image', title: 'Two of 300 pictures', sub: 'Too dark to use', right: btn('Try again') })] })}
  ${group({ title: 'Came back', rows: [row({ g: 'globe', title: 'Website and app', meta: 'Version 3' })] })}`,
);

/* Night watch: the bakery's shop, and what happened to it while everybody slept. */
const DECIDE = fig(
  'When it fails at night. Payments fail for three checks in a row: look into it, do not wake me. It works in its own copy of the code, and putting something online asks first. Telling you waits until 7:00.',
  `${top('Payments', 'If 3 checks in a row fail')}
  ${group({ title: 'Then', rows: [row({ g: 'm:claude', title: 'Look into it', sub: 'And get a repair ready', right: toggle(true) }), row({ g: 'phone', title: 'Wake me', sub: 'Otherwise I read it at 7:00', right: toggle(false) })] })}
  ${group({ title: 'It may', rows: [row({ g: 'globe', title: 'Put something online', meta: 'Ask me' })] })}
  ${acts(btn('Not now', 'text'), btn('Start checking', 'primary'))}`,
);
const BARS = [...Array(30)].map((_, i) => `<rect x="${i * 13}" y="0" width="9" height="30" rx="2.500" fill="${i > 26 ? amber : 'currentColor'}" opacity="${i > 26 ? 1 : 0.2}"/>`).join('');
const FAILS = fig(
  'Payments, checked at 2:10 at night: this check is failing. 41 of 100 payments are refused, the limit is 5. The last three of 30 checks failed. Claude is looking into it.',
  `${top('Payments', 'shop.example.com · checked 2:10 AM')}
  ${notice({ title: 'This check is failing', text: '41 of 100 payments are refused, and your limit is 5.' })}
  <svg viewBox="0 0 386 30" width="100%" style="display:block;margin:14px 0 5px">${BARS}</svg><p class="aui-note" style="display:flex;justify-content:space-between;margin:0 0 12px"><span>30 checks ago</span><span>3 in a row</span></p>
  ${group({ rows: [row({ g: 'm:claude', title: 'Claude is looking into it', sub: 'Since 2:10 AM', right: state({ run: 'Working', fixed: 'run' }) })] })}`,
);
const OFF = fig(
  'New checkout, switched back at 2:12 at night: failed payments crossed your limit. The 38 people who had it see the old one from their next page on. The old version is confirmed back.',
  `${top('New checkout', 'For 10 in 100 since Thursday')}
  ${group({ rows: [row({ g: 'activity', title: 'Too many refused', meta: '2:12 AM' }), row({ g: 'steer', title: 'The old one is back', sub: 'For all who had it', right: good('Confirmed') })] })}
  ${notice({ tone: 'quiet', title: 'It stays off', text: 'Until you turn it on again. Nothing else on your site has changed.' })}`,
);
const WHY = fig(
  'The agent’s report at 2:20: the new checkout rounds a voucher to three decimals, and the bank refuses 11.905 euros. It began with the version of Thursday, 22:04, and only happens with a voucher. What speaks for it: 41 refused payments, all with a voucher; without one, none.',
  `${head({ mark: 'm:claude', title: 'Payments fail', sub: 'Since 2:10 AM', pill: { tone: 'ok', text: 'Found it' } })}
  ${say('<b>With a voucher, the new checkout asks the bank for €11.905.</b> No bank takes half a cent.')}
  ${group({ title: 'Why I think so', rows: [row({ g: 'tag', title: 'All 41 had a voucher', meta: '41 of 41' }), row({ g: 'check', title: 'Without a voucher', meta: 'None failed' }), row({ g: 'clock', title: 'Since the version of 10:04 PM', sub: '“Vouchers in the new checkout”' })] })}`,
);
const REPAIR = fig(
  'Tried in a copy of its own. First try: fixed for one voucher, but two together were still refused. Second try: 41 of 41 go through, and the other 212 checks pass as before. Another agent has read the change.',
  `${top('Repair for vouchers', 'In a copy of its own · nobody sees it yet')}
  ${group({ rows: [row({ g: 'queue', title: 'First try', sub: 'Two vouchers: refused', meta: '39 of 41' }), row({ g: 'circleCheck', title: 'Second try', sub: 'The same payments again', meta: '41 of 41' }), row({ g: 'check', title: 'Everything else', sub: '212 checks', right: good('Still pass') }), row({ g: 'm:codex', title: 'Read by Codex', sub: 'Another agent', right: good('Fine') })] })}`,
);
const BREAKFAST = fig(
  'At seven in the morning: payments failed at 2:10, the old checkout was back at 2:12, and the repair is ready and tested. Put the repair online? Yes, Look first, or Leave it off.',
  `${top('Good morning', 'One thing happened while you slept')}
  <ul class="aui-group__sheet" style="margin-bottom:12px">${[['2:10', 'Payments with a voucher failed'], ['2:12', 'The old checkout was back'], ['3:04', 'Repaired and tried 41 times']].map(([t, x]) => `<li class="aui-row"><span class="aui-row__meta" style="min-width:38px;text-align:left">${t}</span><span class="aui-row__t"><b style="font-weight:500">${x}</b></span></li>`).join('')}</ul>
  ${notice({ title: 'Put the repair online?', text: 'Three lines in one file. The new checkout comes back with it.', acts: `${btn('Yes', 'primary')}${btn('Look first')}${btn('Leave it off', 'text')}` })}`,
);

/* From sketch to live: Lou's page, from the napkin to its own address. */
const LOU = { a: ['#d8473c', '#fff3da', '#fff'], b: ['#23767d', '#dff0f0', '#fff'], c: ['#7a429c', '#fbd9e3', '#fff'] };
/** Lou's page in small: a picture of the snack bar, what it is called, and what you can press. */
const page = (k, soup = true) => { const [c, bg, ink] = LOU[k]; return `<svg viewBox="0 0 160 190" width="100%" style="display:block;border-radius:9px"><rect width="160" height="190" fill="${bg}"/><rect width="160" height="22" fill="${c}"/><circle cx="14" cy="11" r="5" fill="${ink}"/><path d="M104 11h14M124 11h14" stroke="${ink}" stroke-width="3" stroke-linecap="round"/><path d="M34 100V66h92v34z" fill="#fff"/><path d="M28 66h104v8H28z" fill="${c}"/><path d="M46 80h44v14H46zM102 78h14v22h-14z" fill="#33424e"/><circle cx="80" cy="48" r="11" fill="none" stroke="#ef6a9a" stroke-width="8"/><rect y="100" width="160" height="90" fill="#efcf96"/><text x="80" y="128" text-anchor="middle" font-size="15" font-weight="700" fill="#33241b">${soup ? 'Lou’s soup' : 'Lou’s'}</text><path d="M40 140h80M52 149h56" stroke="#33241b" stroke-opacity=".5" stroke-width="3" stroke-linecap="round"/><rect x="48" y="160" width="64" height="18" rx="6" fill="${c}"/><path d="M64 169h32" stroke="${ink}" stroke-width="3.400" stroke-linecap="round"/></svg>`; };
const NAPKIN = '<svg viewBox="0 0 160 120" width="150" style="display:block;border-radius:9px"><rect width="160" height="120" fill="#fbf8f1"/><g transform="translate(80 76) scale(.8)" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M-78 34L-74-20 72-26 80 36M-88-18Q-10-30 88-28M-58-2H6V20H-58zM30 36V4H54V34M-60-20l8 12 10-13 9 13 10-14 9 13 11-14M-32-32V-52H34V-33M-22-40q6-6 8 0t8 0 8 0 8 0 8 0" stroke="#33241b" stroke-width="4"/><ellipse cx="4" cy="-68" rx="22" ry="15" stroke="#b58a5f" stroke-width="4"/></g></svg>';
const pics = (list, cols = 3) => `<div style="display:grid;grid-template-columns:repeat(${cols},1fr);gap:10px;margin:4px 0 12px">${list.map(([p, name, by, on]) => `<div><div style="border-radius:10px;box-shadow:0 0 0 ${on ? '2.500px var(--fg)' : '1px var(--line)'}">${p}</div><p style="margin:7px 0 0;font-size:13px;font-weight:600;display:flex;gap:5px;align-items:center">${by ? mark(by, 13) : ''}${name}</p></div>`).join('')}</div>`;
const PHOTO = fig(
  'A message with the photo of a napkin on it: “This is my snack bar. One page: what there is, when we’re open, and a button to order ahead. Three ways, please.”',
  `<div class="aui-you"><p style="padding:6px;margin-bottom:6px">${NAPKIN}</p></div>${you('This is my snack bar. One page: what there is, when we’re open, and a button to order ahead. Three ways, please.')}
  ${say('I’ll read the drawing first and then ask three of us. The circle above the roof: is that a doughnut?')}`,
);
const WAYS = fig(
  'Three drawings of the same page side by side: Stripes by Claude, Silver by Codex, Pink by Antigravity. All three have a doughnut on the roof.',
  `${top('Lou’s page', '3 ways · nothing is built yet')}
  ${pics([[page('a', false), 'Stripes', 'claude'], [page('b', false), 'Silver', 'codex'], [page('c', false), 'Pink', 'antigravity']])}
  ${acts(btn('Three more', 'text'), btn('Compare'), btn('Take one', 'primary'))}`,
);
const TAKE = fig(
  'Silver is picked. You write: take the name from the first one, and a larger window. The drawing changes, before and after stand side by side. Build this.',
  `${pics([[page('b', false), 'Before'], [page('b'), 'After', '', 1]], 2)}
  ${you('Write “Lou’s soup” on it, and make the window larger.')}
  ${acts(btn('Undo'), btn('Build this', 'primary'))}`,
);
const BUILD = fig(
  'Build this: a session builds the page from the drawing, in small steps. Page, menu and opening hours are done, order ahead is being built. It runs on your computer, and nobody else can see it.',
  `${head({ mark: 'm:claude', title: 'Lou’s page', sub: 'From your drawing', pill: { tone: 'work', text: 'Building' } })}
  ${group({ rows: [row({ g: 'image', title: 'The page, as drawn', right: good('Done') }), row({ g: 'list', title: 'What there is, and when', right: good('Done') }), row({ g: 'phone', title: 'The same on a phone', right: good('Done') }), row({ g: 'clock', title: 'Order ahead', right: state({ run: 'Working', fixed: 'run' }) })] })}
  ${say('You can watch it on your computer. Nobody else sees it yet.')}`,
);
const PAIR = fig(
  'Built 1 beside the drawing. The agent has already straightened the sign and put the photo right. One remark is left for you: the doughnut on the roof. Repair, It’s fine so, or Change the design.',
  `${pics([[page('b'), 'Your drawing'], [page('b'), 'Built 1', '', 1]], 2)}
  ${notice({ title: 'The doughnut is on the page, too', text: 'On the napkin it could also be a ring from a cup.', acts: `${btn('It’s fine so', 'primary')}${btn('Repair')}${btn('Change the design', 'text')}` })}`,
);
const ONLINE = fig(
  'Put it online? Lou’s page goes to lous.example.com, on Vercel, with HTTPS. Deny or Allow once. Below: it is live.',
  `${notice({ title: 'Put Lou’s page online?', text: 'At lous.example.com, for everybody. Two keys go along by name only.', acts: `${btn('Allow once', 'primary')}${btn('Deny')}` })}
  <div style="height:12px"></div>${group({ rows: [row({ g: 'globe', title: 'lous.example.com', sub: 'Live since 6:02 PM', right: good('Answers') }), row({ g: 'lock', title: 'HTTPS', meta: 'Set up' }), row({ g: 'bell', title: 'Tell me if it’s down', right: toggle(true) })] })}`,
);

/* The number fell: sign-ups on a shop's page, from the week they dropped to the check that goes on. */
const WEEKS = [40, 41, 39, 42, 40, 41, 24, 23];
const LEVEL = (v) => (166 - v * 3.6).toFixed(1);
const chart = (list, limit, marks = {}) => `<svg viewBox="0 0 400 112" width="100%" style="display:block;margin:8px 0 14px"><path d="M0 ${LEVEL(limit)}H400" stroke="${amber}" stroke-width="2" stroke-dasharray="6 6"/><path d="M${list.map((v, i) => `${12 + (i * 376) / (list.length - 1)} ${LEVEL(v)}`).join('L')}" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>${Object.entries(marks).map(([i, c]) => `<circle cx="${12 + (i * 376) / (list.length - 1)}" cy="${LEVEL(list[i])}" r="7" fill="${c}"/>`).join('')}</svg>`;
const HEAR = fig(
  'Fewer people sign up: 23 of 100 instead of 40, two days in a row. Your limit is 32. The line falls on Monday. Claude is looking into it. Ask why, Change, Pause.',
  `${top('Fewer people sign up', '23 of 100, and usually 40 · two days in a row')}
  ${chart(WEEKS, 32, { 7: amber })}
  ${group({ rows: [row({ g: 'm:claude', title: 'Finds out why', sub: 'Since 10:01 AM', right: state({ run: 'Working', fixed: 'run' }) })] })}
  ${acts(btn('Pause', 'text'), btn('Change…'), btn('Ask why', 'primary'))}`,
);
const steps = [['See the page', 100, 0], ['Open the form', 61, 0], ['Choose a password', 58, 1], ['Signed up', 23, 1]];
const WHERE = fig(
  'Where they turn back. Of 100 people who see the page, 61 open the form, 58 get to the password and only 23 sign up. Before Monday it was 40. Cause: since Monday the password needs a special sign, and nobody says so.',
  `${head({ mark: 'm:claude', title: 'Sign-ups', sub: 'Tuesday, 10:09 AM', pill: { tone: 'ok', text: 'Found it' } })}
  ${say('<b>They turn back at the password.</b> Since Monday it needs a special sign, and the page doesn’t say so.')}
  <ul style="list-style:none;margin:10px 0 4px;padding:0;display:grid;gap:8px">${steps.map(([t, n, bad], i) => `<li style="font-size:13.5px"><span style="display:flex;justify-content:space-between;margin-bottom:4px"><span>${t}</span><b style="font-variant-numeric:tabular-nums">${n}</b></span><i style="display:block;height:9px;border-radius:5px;width:${n}%;background:${i === 3 ? amber : 'currentColor'};opacity:${i === 3 ? 1 : 0.3}"></i></li>`).join('')}</ul>`,
);
const TRIES = fig(
  'Three tries last night, each in a copy of its own, measured the same way with 200 made-up visitors. A sentence about the rule: no gain. No password, a link by mail: 41 of 100. The rule shown while typing: 38 of 100. Nothing broken.',
  `${top('Three tries last night', 'Same test for each, in a copy of its own')}
  ${group({ rows: [row({ g: 'pencil', title: 'A sentence about the rule', sub: 'Nobody read it', meta: '24' }), row({ g: 'link', title: 'A link by mail', sub: 'No password at all', right: good('41') }), row({ g: 'eye', title: 'The rule while you type', right: good('38') }), row({ g: 'check', title: 'What mustn’t break', sub: 'Sign in, mail, speed', right: good('Holds') })] })}
  ${acts(btn('See all three'), btn('Show two to visitors', 'primary'))}`,
);
const SPLIT = fig(
  'Shown to your visitors since Wednesday, half and half: A, a link by mail; B, the rule while you type. So far too early to say. Result on Friday. Stop.',
  `${top('Signing up, two ways', 'With your visitors since Wednesday')}
  <ul class="vs__r">${[['A link by mail', 41, 33, 48, ''], ['The rule while you type', 36, 29, 44, 'is-b']].map(([n, v, x, y, k]) => `<li class="${k}"><p><b>${n}</b><span>${v} in 100</span></p><div style="--a:${x * 1.6}%;--b:${y * 1.6}%;--n:${v * 1.6}%"><i></i><u></u></div></li>`).join('')}</ul>
  ${group({ rows: [row({ g: 'user', title: 'Who gets which', meta: 'Half and half' }), row({ g: 'clock', title: 'Result', sub: 'Nobody has won yet', meta: 'Friday' })] })}
  ${acts(btn('Stop'))}`,
);
const KEEP = fig(
  'A link by mail is better: 42 of 100 signed up, with the other version 34. From 1,900 visitors each. Errors stayed within your limit. Keep the link by mail, keep the other, or go back.',
  `${top('A link by mail is better', '42 of 100 signed up, 34 with the other one')}
  ${group({ rows: [row({ g: 'user', title: 'Visitors', meta: '1,900 each' }), row({ g: 'circleCheck', title: 'Errors', sub: 'At most 1 more in 100', right: good('Within') })] })}
  ${acts(btn('As it was', 'text'), btn('Keep the other'), btn('Keep this one', 'primary'))}`,
);
const AGAIN = fig(
  'Sign-ups, the page of the check: the line fell on Monday, was found on Tuesday, tried from Wednesday and is back at 42 since Friday. Tell me when fewer than 36 of 100 sign up, two days in a row. All quiet since Saturday.',
  `${top('Sign-ups', 'All quiet since Saturday')}
  ${chart([40, 41, 24, 23, 37, 38, 42, 43], 36, { 2: amber, 4: '#2f9e64', 6: '#2f9e64' })}
  ${group({ rows: [row({ g: 'circleCheck', title: 'A link by mail stays', meta: 'Friday' })] })}
  <p class="aui-say">Tell me when <b>fewer than 36</b> of 100 sign up, <b>two days in a row</b>.</p>`,
);

export default { 'company/plan': PLAN, 'company/asked': ASKED, 'company/three': THREE, 'company/whole': WHOLE, 'company/back': BACK,
  'night/decide': DECIDE, 'night/fails': FAILS, 'night/off': OFF, 'night/why': WHY, 'night/repair': REPAIR, 'night/breakfast': BREAKFAST,
  'sketch/photo': PHOTO, 'sketch/ways': WAYS, 'sketch/take': TAKE, 'sketch/build': BUILD, 'sketch/pair': PAIR, 'sketch/online': ONLINE,
  'fell/hear': HEAR, 'fell/where': WHERE, 'fell/tries': TRIES, 'fell/split': SPLIT, 'fell/keep': KEEP, 'fell/again': AGAIN };
