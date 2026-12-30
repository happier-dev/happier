// What /use-cases/without-typing proves a step with where no capture exists: a dictated draft that waits, the setting the app went to by itself,
// and a Voice of which every part runs on your own computer. The words are the app's own.
import { composer, group, head, icon, notice, row, toggle } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;

const MIC = '<svg class="aui-i" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4"/></svg>';

const DRAFT = `<div class="aui aui--sheet" role="img" aria-label="A dictated message stands in the composer as text: Use the new date format in the export, too, and add a test for February. It is a draft; nothing was sent."><div aria-hidden="true">
  ${head({ mark: 'm:claude', title: 'Export dates', sub: 'northwind-web · devbox' })}
  <div class="aui-body">${notice({ tone: 'quiet', title: 'It’s in your draft', text: 'Fix a word, add a file, then send. Nothing was sent.' })}</div>
  ${composer({ value: 'Use the new date format in the export, too, and add a test for February.', chips: [{ g: 'laptop', label: 'devbox' }] }).replace('aui-comp__in"', 'aui-comp__in" style="white-space:normal"').replace(icon('book', 16), MIC)}</div></div>`;
const FOUND = fig(
  'Settings, Notifications, opened by Voice: a ring round Quiet hours, 22:00 to 07:00. Voice says: These are your quiet hours. Shall I turn them on?',
  `${top('Notifications', 'What reaches you, and when')}
  ${group({ rows: [row({ g: 'phone', title: 'This phone', meta: 'Needs you' }), row({ g: 'clock', title: 'Quiet hours', sub: '22:00 to 07:00', right: toggle(false), attrs: 'style="border-radius:12px;box-shadow:0 0 0 2.5px #3b82f6 inset"' }), row({ g: 'lock', title: 'Lock Screen', meta: 'Names only' })] })}
  ${notice({ tone: 'quiet', title: 'These are your quiet hours.', text: 'Shall I turn them on?' })}`,
);
const LOCAL = fig(
  'Local Voice, with nothing leaving your computer: Hear, Think and Speak all run on this computer.',
  `${top('Local Voice', '100% on-device')}
  ${group({ rows: [['activity', 'Hear', 'Writes down what you say'], ['sparkle', 'Think', 'A local model answers'], ['play', 'Speak', 'Reads the answer to you']].map(([g, title, sub]) => row({ g, title, sub, meta: 'This computer' })) })}`,
);

export default { 'typing/draft': DRAFT, 'typing/found': FOUND, 'typing/local': LOCAL };
