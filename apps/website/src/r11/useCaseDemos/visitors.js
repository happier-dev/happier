// Step figures for /use-cases/let-visitors-decide: one test on the booking page of a glowworm cave, from the question to the list of everything
// that was tried. Drawn on the .aui kit (engines/aui.js), as small as a step card needs them. The numbers are those of /features/ab-testing.
import { btn, group, mark, row, say, you } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet vs" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
const page = (name, by, line, cls = '') => `<figure class="vs__p ${cls}"><div><i></i><b>${line}</b><span>45 minutes by boat</span><em>Book a boat</em></div><figcaption><b>${name}</b><small>${by}</small></figcaption></figure>`;
/** A version's number so far, with how far off it can still be. `of` 8 in 100 is the whole width. */
const reading = (name, n, from, to, cls = '') => `<li class="${cls}"><p><b>${name}</b><span>${n} in 100</span></p><div style="--a:${from / 8 * 100}%;--b:${to / 8 * 100}%;--n:${n / 8 * 100}%"><i></i><u></u></div></li>`;

const TWO = fig(
  'Asked for another way to describe the boat trip, the agent shows version B beside the original: “Hum to the glowworms” instead of “A quiet boat trip”. Visitors still see the original.',
  `${you('Try another way to say what our boat trip is like.')}
  <div class="vs__two">${page('The original', 'What everybody sees', 'A quiet boat trip')}${page('B', `${mark('claude', 13)} Claude Code`, 'Hum to the glowworms', 'is-b')}</div>
  ${say('B is ready. Your visitors still see the original.')}`,
);
const START = fig(
  'The start window: everybody takes part, and the original and B get half of the visitors each. What counts: a trip booked within 7 days. What mustn’t get worse: at most one more error in 100 visitors. Three weeks.',
  `${top('What our boat trip is like', 'Not started')}
  ${group({ rows: [row({ g: 'layers', title: 'Everybody', meta: 'Original 50% · B 50%' }), row({ g: 'circleCheck', title: 'What counts', meta: 'Booked, within 7 days' }), row({ g: 'activity', title: 'What mustn’t get worse', sub: 'Errors: at most 1 more in 100 visitors' }), row({ g: 'clock', title: 'How long', meta: '3 weeks' })] })}
  ${acts(btn('Not yet'), btn('Start the test', 'primary'))}`,
);
const STOPPED = fig(
  'The test is stopped. Errors went up by 4 in 100 visitors, and 1 was allowed. Visitors see the original from their next page on. No winner.',
  `${top('What our boat trip is like', `Stopped · Wednesday, 11:20`)}
  ${group({ rows: [row({ g: 'activity', title: 'Errors got worse', sub: '4 more in 100 visitors, and 1 was allowed' }), row({ g: 'globe', title: 'Visitors see the original', sub: 'From their next page on' }), row({ g: 'chart', title: 'No winner' })] })}
  ${acts(btn('Look into it'), btn('Try again', 'primary'))}`,
);
const DATES = fig(
  'Two dates: new visitors until 14 January, result on 21 January. So far 3.2 in 100 booked with the original and 4.6 with B, and both can still move.',
  `${top('What our boat trip is like', 'Second try · the last visitors still have time')}
  <div class="vs__d"><i></i><p><b>14 January</b><small>New visitors until</small></p><p><b>21 January</b><small>Result</small></p></div>
  <p class="vs__k">So far</p><ul class="vs__r">${reading('The original', 3.2, 2.5, 4.1)}${reading('B', 4.6, 3.8, 5.6, 'is-b')}</ul>`,
);
const RESULT = fig(
  'B is better: about 5 of 100 visitors booked instead of 3, from 3,700 visitors each. Errors stayed within the limit. Keep B, or keep the original.',
  `${top('B is better', 'About 5 of 100 visitors booked instead of 3, from 3,700 visitors each.')}
  <ul class="vs__r">${reading('The original', 3, 2.5, 3.6)}${reading('B', 5, 4.3, 5.8, 'is-b')}</ul>
  ${group({ rows: [row({ g: 'circleCheck', title: 'Errors', sub: 'At most 1 more in 100', meta: 'Stayed within' })] })}
  ${acts(btn('Keep the original'), btn('Keep B', 'primary'))}`,
);
const LIST = fig(
  'All A/B tests in one list: What our boat trip is like, B kept. A discount for groups, too close to call. A film on the first page, stopped because the page got slow.',
  `${top('A/B tests', 'Finished')}
  ${group({ rows: [row({ g: 'circleCheck', title: 'What our boat trip is like', sub: '5 in 100 booked instead of 3', meta: 'Kept B' }), row({ g: 'chart', title: 'A discount for groups', sub: 'From 2,900 visitors each', meta: 'Too close to call' }), row({ g: 'activity', title: 'A film on the first page', sub: 'The page got too slow', meta: 'Stopped' })] })}
  ${acts(btn('Another round from B', 'primary'))}`,
);

export default { 'visitors/two': TWO, 'visitors/start': START, 'visitors/stopped': STOPPED, 'visitors/dates': DATES, 'visitors/result': RESULT, 'visitors/list': LIST };
