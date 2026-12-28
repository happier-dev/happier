// The Happier app and a terminal, drawn as they look when you use them: the window on a computer, the phone, the tablet, and Claude
// Code in a terminal. Measured on the app's own captures (public/r11/real/session-view.*, git-panel, ipad.session-view), in the app's
// own pixels; places.js sets the scale of each. The conversation itself is not in here: it moves from one to the next.
import { composer, icon, mark } from '../../engines/aui.js';
import { deviceHTML, screenOf, tabletHTML } from '../../engines/phone.js';

const g = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  logo: '<svg width="22" height="22" viewBox="0 0 90 90" aria-hidden="true"><path fill="currentColor" d="M0 15C0 6.7 6.7 0 15 0h13.4c2.3 0 3.7 1.4 3.7 3.8v19c0 7 .5 7.7 5.6 7.7h14.6c5.6 0 5.6-1.4 5.6-8.5V3.8C57.9 1.4 59.3 0 61.6 0H75c8.3 0 15 6.7 15 15v60c0 8.3-6.7 15-15 15H15C6.7 90 0 83.3 0 75Z"/><path fill="none" stroke="var(--pa-win)" stroke-width="7.5" stroke-linecap="round" d="M22 58q23 22 46 0"/></svg>',
  back: g('<path d="M19 12H5M11 6l-6 6 6 6"/>', 17), fwd: g('<path d="M5 12h14M13 6l6 6-6 6"/>', 17),
  bar: g('<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M9 4v16M15.5 9.5 13 12l2.5 2.5"/>', 17), half: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18z"/></svg>',
  split: g('<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M12 4v16"/>', 17),
  chats: '<svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 3a7.5 7.5 0 0 0-6.5 11.2L2.7 17.6 6.3 17A7.5 7.5 0 1 0 10 3z"/><path fill="currentColor" d="M18.8 8.6a9 9 0 0 1-8.2 10.3 6.6 6.6 0 0 0 7.6 1.4l2.9.7-.7-2.8a6.6 6.6 0 0 0-1.6-9.6z"/></svg>',
  tab: g('<path d="M11 4a7 7 0 0 0-6 10.5L4 18l3.5-.9A7 7 0 1 0 11 4z"/><path d="M12 20.5a6 6 0 0 0 5 0l3 .7-.7-3a6 6 0 0 0 .2-5.7"/>', 16),
  inbox: g('<rect x="3.5" y="4" width="17" height="16" rx="4"/><path d="M3.5 13H8c.5 2 2 3 4 3s3.5-1 4-3h4.5"/>'), folder: g('<path d="M3 18V6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5H18A1.5 1.5 0 0 1 19.5 9v1.5M3 18l2.8-6.4a1.8 1.8 0 0 1 1.7-1.1H21l-2.8 7.4A1.8 1.8 0 0 1 16.5 19H4.2A1.2 1.2 0 0 1 3 18z"/>'),
  flow: g('<rect x="9" y="3" width="6" height="5.5" rx="1.5"/><rect x="3" y="15.5" width="6" height="5.5" rx="1.5"/><rect x="15" y="15.5" width="6" height="5.5" rx="1.5"/><path d="M12 8.5v3.5M6 15.5V12h12v3.5"/>'),
  gear: g('<circle cx="12" cy="12" r="3"/><path d="M12 2.8l1.6 2.9 3.3-.5.5 3.3 2.9 1.5-1.4 3 1.4 3-2.9 1.5-.5 3.3-3.3-.5L12 21.2l-1.6-2.9-3.3.5-.5-3.3L3.7 14l1.4-3-1.4-3 2.9-1.5.5-3.3 3.3.5z"/>'),
  bolt: g('<path d="M13 3 5.5 13.5H12L11 21l7.5-10.5H12z"/>', 17), hand: g('<path d="M8 12V6a1.5 1.5 0 0 1 3 0v5V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7c-3 0-4.5-1.5-6-4l-1.6-3a1.5 1.5 0 0 1 2.6-1.5z"/>', 17),
  ring: '<i class="pa-ring"></i>', close: g('<path d="M7 7l10 10M17 7 7 17"/>', 13), check: '<i class="pa-box">✓</i>',
};
/** The session's own picture: a colour and a shape of its own, with its agent's mark on the corner. */
const face = `<span class="pa-face"><svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#e0793a"/><path fill="#ffe08a" d="M9 23V15a7 7 0 0 1 14 0v8h-4.5v-5h-5v5z"/></svg><i>${mark('claude', 10)}</i></span>`;
export const header = `<div class="pa-h">${face}<span><b>Sunday pick-up</b><small>shop · studio-mac</small></span></div>`;
export const compose = composer({ chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: '' }] });

const row = ([id, name, end, cls = '']) => `<li${cls ? ` class="${cls}"` : ''}>${mark(id, 16)}<span>${name}</span>${end === 'dot' ? '<i class="pa-dot"></i>' : end === 'ring' ? I.ring : `<em>${end}</em>`}</li>`;
const list = (title, rows) => `<p class="pa-t">${title} <span>${rows.length}</span>${icon('chevD', 12)}</p><ul>${rows.map(row).join('')}</ul>`;
const rail = `<div class="pa-rail">${I.logo}<b data-on>${I.chats}</b><b class="pa-in">${I.inbox}</b><b>${I.folder}</b><b>${I.flow}</b><b class="pa-low">${I.gear}</b><u>M</u></div>`;
const side = `<div class="pa-side"><p class="pa-nav">${I.back}${I.fwd}${I.bar}${I.half}</p><p class="pa-my"><b>My work</b>${icon('search', 18)}${icon('more', 18)}</p>
  <p class="pa-f"><b>${I.bolt}</b>${I.hand}${icon('eye', 17)}${icon('terminal', 17)}${icon('plus', 17)}</p>
  ${list('Needs you', [['codex', 'Holiday hours', 'dot']])}${list('Working', [['claude', 'Sunday pick-up', 'ring', 'is-on'], ['antigravity', 'Faster search', 'ring']])}${list('Sessions', [['claude', 'Cake photos', '42m', 'is-new'], ['gemini', 'Gift cards at checkout', '3h'], ['codex', 'Allergy labels', '1d']])}</div>`;
const tabs = (n) => `<div class="pa-tabs">${['Sunday pick-up', 'Cake photos', 'Faster search'].slice(0, n).map((t, i) => `<span${i ? '' : ' data-on'}>${I.tab}${t}${i ? '' : I.close}</span>`).join('')}<i></i>${icon('plus', 17)}${icon('chevD', 15)}${I.split}</div>`;
const FILES = [['M', 'Calendar.tsx', 'src/orders', 18, 4], ['M', 'OrderPage.tsx', 'src/orders', 9, 2], ['A', 'holidays.ts', 'src/orders', 21, 0], ['M', 'pickup.test.ts', 'tests', 38, 0]];
const git = `<div class="pa-git"><p class="pa-git__h"><b>Git</b><span>${icon('arrowUp', 13)}Push 1</span></p><p class="pa-git__b">${icon('branch', 13)}<b>sunday-pickup</b>4 changed</p><p class="pa-git__s">All changes${icon('chevD', 12)}<ins>+86</ins><del>−6</del></p>
  <ul>${FILES.map(([k, name, dir, add, cut]) => `<li>${I.check}<em data-k="${k}">${k}</em><span><b>${name}</b><small>${dir}</small></span><ins>+${add}</ins>${cut ? `<del>−${cut}</del>` : ''}</li>`).join('')}</ul></div>`;

/** Each place's frame, whole. */
export const FRAMES = {
  desk: `<div class="pa pa--desk">${rail}${side}${tabs(3)}<div class="pa-card">${git}</div></div>`,
  phone: `<div class="pa pa--phone">${deviceHTML(screenOf('session-view-phone'), `<span class="pa-back">${I.back}</span>`).replace('9:41', '12:40')}</div>`,
  term: `<div class="pa pa--term"><p class="pa-bar"><i></i><i></i><i></i><span>claude — ~/shop</span></p><pre class="pa-cmd"><b>~/shop</b> <em>$</em> happier attach 8f2c
<s>◆ Attached to “Sunday pick-up” · Claude Code</s></pre>
    <div class="pa-in2"><p class="pa-busy"><b>✻</b> Baking… <s>(esc to interrupt)</s></p><p class="pa-ask">&gt; <i></i></p><p class="pa-hint"><span><b>⏵⏵ accept edits on</b><s> (shift+tab to cycle)</s></span><span>Ctrl-] detaches</span></p></div></div>`,
  pad: `<div class="pa pa--pad">${tabletHTML(`${rail}${side}${tabs(2)}<div class="pa-card"></div>`).replace(/9:41[^<]*/, '20:30')}</div>`,
};

/** A group of tool calls. The window lists them, the phone sums them up, the terminal prints them. */
export const calls = ({ sum, rows, out }) => `<div class="pa-calls"><p>${icon('layers', 17)}<b><span class="pa-wide">Tool calls</span><span class="pa-sum">${sum}</span></b> · ${rows.length}<i>${icon('circleCheck', 17)}${icon('chevR', 14)}</i></p><ol>${rows.map(([glyph, name, detail]) => `<li>${icon(glyph, 16)}<b>${name}</b><span>${detail}</span></li>`).join('')}</ol></div>
  <pre class="pa-tty">${out.map(([call, result]) => `<i>●</i> <b>${call.replace('(', '</b>(')}\n  ⎿  ${result}`).join('\n')}</pre>`;
