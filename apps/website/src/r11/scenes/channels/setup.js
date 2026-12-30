// The guided setup, as the app walks you through it: five steps, one sheet each. In the fourth you choose the most the agent may do for the
// people in that room; the last one sends a first message. Every sheet is in the page, so the place keeps the height of the tallest.
import * as aui from '../../engines/aui.js';
import { STILL, press, set, timeline } from '../scene.js';
import { avatar } from './parts.js';

const QR = '1110111101010111101110001000101101001001011110101';
const ok = (text) => `<span class="aui-ok">${aui.icon('check', 12)}${text}</span>`;
const LIMITS = [['Read only', 'People here can ask. Nothing is changed.'], ['Ask when needed', 'It works with the Session, and asks before anything else.'], ['Auto-accept safe edits', 'Edits go through; commands still ask.']];
const STEPS = [
  { label: 'Connect your bot', text: 'Pick the bot you already connected; its token never sits in a form. Happier checks it has exactly the permissions it needs in that channel, and warns you if another app is already using it.',
    sheet: ['Link a conversation', 'Zero tokens in forms', `${aui.group({ title: 'Connected Account', rows: [aui.row({ g: 'm:discord', title: 'Discord · Happier Bot', sub: 'Runs on MacBook Pro', chev: true })] })}${aui.group({ title: 'Checked for you', rows: [aui.row({ g: 'm:discord', title: 'Exact permissions on #releases', sub: 'Send Messages · Read History · Create Public Threads', right: ok('Verified') }), aui.row({ g: 'm:telegram', title: 'Telegram · Ops Bot', sub: 'No other app or webhook is using this bot', right: ok('No conflicts') })] })}`] },
  { label: 'Pick the conversation', text: 'Search channels, groups and people by name through the bot. No copying channel IDs.',
    sheet: ['Find the conversation', 'Live lookup via your bot', `<p class="cse__find">${aui.icon('search', 16)}rel<i></i></p>${aui.choices([{ label: '#releases', sub: 'Slack · shared channel · 14 members', on: true }, { label: '#release-0-3', sub: 'Discord · Happier Labs' }, { label: 'Release 0.3', sub: 'Telegram · forum topic in Ops on-call' }])}`] },
  { label: 'Choose who can talk', text: 'Add the people allowed to talk to your agent, or share a short code, also as a link and QR. A shared room starts paused until you review it.',
    sheet: ['Who can talk to it', 'A shared room lands paused', `<div class="cse__code"><p><small>Code · send it in the room</small><b>H7K2-9P4M</b><small>Also as a link and QR</small></p><i role="img" aria-label="QR code">${[...QR].map((b) => `<u${b === '1' ? ' class="x"' : ''}></u>`).join('')}</i></div>${aui.group({ title: 'Who may write', rows: [`<li class="aui-row">${avatar('maya')}<span class="aui-row__t"><b>Maya Park</b></span></li>`, `<li class="aui-row">${avatar('ana')}<span class="aui-row__t"><b>Ana Silva</b></span></li>`] })}<p class="cse__n">Forwarded messages stay plain text and can never run commands.</p>`] },
  { label: 'Set what it may do', text: 'Choose what it listens to, what it sends back, whether approvals happen in the chat, and how far the agent may go.',
    sheet: ['Room policy', '#releases · 2 people can write here', `${aui.group({ rows: [aui.row({ title: 'Listens to', right: aui.seg(['Mentions', 'Addressed', 'All'], 1) }), aui.row({ title: 'Sends back', right: aui.seg(['Replies', 'Mirror', 'Nothing'], 0) }), aui.row({ title: 'Approvals', right: aui.seg(['Off', 'One', 'Session'], 1) })] })}<p class="aui-group__t">The most the agent may do</p><div class="cse__max" role="group" aria-label="The most the agent may do">${LIMITS.map(([name], i) => `<button type="button" aria-pressed="${i === 1}">${name}</button>`).join('')}</div><p class="cse__n" data-limit>${LIMITS[1][1]}</p>`] },
  { label: 'Send a test message', text: 'Review the link in place, then send a first message to prove it works from end to end.',
    sheet: ['Review and test', 'Slack #releases to the Session Release 0.3', `${aui.group({ rows: [aui.row({ g: 'laptop', title: 'Machine', meta: 'MacBook Pro' }), aui.row({ g: 'chat', title: 'Listens to', meta: 'Addressed' }), aui.row({ g: 'queue', title: 'Sends back', meta: 'Replies only' }), aui.row({ g: 'shield', title: 'At most', meta: '<span data-most>Ask when needed</span>' })] })}<div class="cse__test"><p aria-live="polite"><b>Send a first message</b><span>Proves the link works end to end.</span></p><button type="button" class="go" data-test>Send test</button></div>`] },
];

export const html = `<div class="cse"><ol>${STEPS.map((s, i) => `<li${i ? '' : ' data-on'}><button type="button" aria-expanded="${!i}"><i>${i + 1}</i>${s.label}</button><div><p>${s.text}</p></div></li>`).join('')}</ol>
  <div class="cse__s">${STEPS.map((s, i) => `<div${i ? '' : ' data-on'}>${aui.sheet(...s.sheet)}</div>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.cse'), steps = [...el.querySelectorAll('ol > li')], sheets = [...el.querySelector('.cse__s').children], limits = [...el.querySelectorAll('.cse__max button')], test = el.querySelector('[data-test]'), told = el.querySelector('.cse__test span');
  const go = (n) => { steps.forEach((s, i) => { s.toggleAttribute('data-on', i === n); s.querySelector('button').setAttribute('aria-expanded', String(i === n)); }); sheets.forEach((s, i) => { s.toggleAttribute('data-on', i === n); s.inert = i !== n; }); };
  steps.forEach((s, i) => { s.querySelector('button').onclick = () => go(i); });
  limits.forEach((b, i) => { b.onclick = () => { press(limits, i); set(el.querySelector('[data-limit]'), LIMITS[i][1]); set(el.querySelector('[data-most]'), LIMITS[i][0]); }; });
  test.onclick = () => { set(test, 'Delivered'); test.disabled = true; set(told, 'Delivered to #releases and acknowledged.'); };
  go(0);
  // The five sheets follow each other, until somebody touches one.
  let used = STILL, at = 0, due = 0.5; ['pointerdown', 'focusin'].forEach((name) => el.addEventListener(name, () => { used = true; }));
  timeline({ el, frame(t) { if (used || t < due) return; go(at = (at + 1) % steps.length); due = t + 3; } });
}
