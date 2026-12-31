// The app's page Settings, Notifications, with its own words, and beside it one day of your phone: six things that happen, and what each of them does with what you
// have chosen. (NotificationsSettingsView.tsx, attentionDeliveryPolicy.ts, plan 16 U2 for Messages marked for you.)
import { toggle } from '../../engines/aui.js';
import { STILL, press, timeline } from '../scene.js';
import { on } from './parts.js';

export const START = { ready: true, permission: true, question: true, quiet: false, readyText: false, requestText: false, mute: false, marked: 0 };
/** What happens on that day. `desk`: you're at a computer, in another session. `night`: between 10 PM and 7 AM. `marked`: an agent found that you need to read it. */
export const DAY = [
  { at: '09:10', kind: 'ready', desk: true, t: 'Turn finished. Open the session to continue.', full: ['Easter offer', 'The page is ready to look at.'] },
  { at: '11:21', kind: 'mark', desk: true, t: '', full: ['Easter offer', 'The posters would come two days too late'] },
  { at: '13:30', kind: 'permission', t: 'Approval required.', full: ['Photos for the menu', 'Move 214 old photos to the archive?'] },
  { at: '16:05', kind: 'question', desk: true, t: 'This session needs your input.', full: ['Birthday cake', 'Anne or Anna?'] },
  { at: '18:40', kind: 'answer', t: 'An answer you were waiting for.', full: ['Easter offer', 'Three of your loaves are too cheap'] },
  { at: '23:20', kind: 'ready', night: true, t: 'Turn finished. Open the session to continue.', full: ['Newsletter', 'All 1,200 letters are addressed.'] },
];
const RINGS = 'Rings', SCREEN = 'On your computer', BOTH = 'Rings, and on your computer', INBOX = 'Waits in your Inbox', CHAT = 'Stays in the session';
/** Where one of them goes, and how loud. */
export function reaches(s, e) {
  if (e.kind === 'mark') return { where: s.marked ? CHAT : INBOX, loud: false };
  const wanted = e.kind === 'answer' || s[e.kind]; if (!wanted || (e.night && s.quiet)) return { where: INBOX, loud: false };
  return e.desk ? (s.mute ? { where: SCREEN, loud: false } : { where: BOTH, loud: true }) : { where: RINGS, loud: true };
}
/** Whether a phone that lies there locked may say what it's about. */
const shown = (s, e) => (e.kind === 'permission' || e.kind === 'question' ? s.requestText : s.readyText);
const NAME = { ready: 'A session is ready', mark: 'Something changes for you', permission: 'An agent wants permission', question: 'An agent has a question', answer: 'The answer you asked for' };
const sw = (k, label) => `<button type="button" class="nc-sw" role="switch" aria-checked="${START[k]}" aria-label="${label}" data-k="${k}">${toggle(START[k])}</button>`, row = (t, sub, right) => `<li class="aui-row"><span class="aui-row__t"><b>${t}</b><small>${sub}</small></span>${right}</li>`, group = (t, rows) => `<div class="aui-group"><p class="aui-group__t">${t}</p><ul class="aui-group__sheet">${rows}</ul></div>`, seg = (label, list) => `<div class="nc-seg" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${!i}">${x}</button>`).join('')}</div>`;
const count = (s) => { const k = DAY.filter((e) => reaches(s, e).loud).length; return `${['Your phone stays quiet all day', 'Your phone rings once', 'Your phone rings twice'][k] ?? `Your phone rings ${['three', 'four', 'five'][k - 3]} times`}`; };
const item = (e, s) => { const { where, loud } = reaches(s, e); return `<li data-loud="${loud}"${e.night ? ' data-night' : ''}><time>${e.at}</time><p><b>${loud && !shown(s, e) ? e.t : e.full[1]}</b><small>${NAME[e.kind]}</small></p><span>${where}</span></li>`; };

export const html = `<div class="nc"><div class="nc__g"><div class="aui aui--sheet"><div class="aui-body"><div class="aui-sheet__h"><b>Notifications</b><small>Choose what alerts you, where, and when it stays quiet.</small></div>
    ${group('Types', row('Ready', 'A turn has finished', sw('ready', 'Ready')) + row('Permission requests', 'A session waits for an approval', sw('permission', 'Permission requests')) + row('Action requests', 'A session needs an answer', sw('question', 'Action requests')))}
    ${group('When and where', row('Quiet hours', 'Nightly is from 10 PM to 7 AM', seg('Quiet hours', ['Off', 'Nightly'])) + row('Mute phone while a computer is focused', 'It shows up where you’re working', sw('mute', 'Mute phone while a computer is focused')))}
    ${group('What it says', row('Ready message previews', 'With what the agent wrote', sw('readyText', 'Ready message previews')) + row('Request previews', 'With the command or the question, also when locked', sw('requestText', 'Request previews')) + row('Messages marked for you', 'What an agent finds you should read', seg('Messages marked for you', ['When it matters', 'Only when I ask'])))}</div></div>
  <div class="nc__day"><p class="nc__t"><b>One day on your phone</b><span>${count(START)}</span></p><ol>${DAY.map((e) => item(e, START)).join('')}</ol><button type="button" class="nc-back">Back to the start values</button></div></div></div>`;

const DEMO = [{}, { quiet: true }, { quiet: true, mute: true }, { quiet: true, mute: true, readyText: true, requestText: true }, { ready: false }];
export function mount(host) {
  const el = host.querySelector('.nc'), $ = (q) => el.querySelector(q), sws = [...el.querySelectorAll('.nc-sw')], [quiet, marked] = [...el.querySelectorAll('.nc-seg')].map((x) => [...x.querySelectorAll('button')]), list = $('.nc__day ol'), sum = $('.nc__t span'), back = $('.nc-back'); let s = { ...START }, mine = STILL;
  function show() {
    sws.forEach((b) => { const yes = s[b.dataset.k]; b.setAttribute('aria-checked', String(yes)); on(b.firstElementChild, 'data-on', yes); }); press(quiet, s.quiet ? 1 : 0); press(marked, s.marked);
    const was = [...list.children].map((li) => li.innerHTML); list.innerHTML = DAY.map((e) => item(e, s)).join(''); [...list.children].forEach((li, i) => { if (li.innerHTML !== was[i]) li.setAttribute('data-new', ''); }); sum.textContent = count(s); back.style.visibility = Object.keys(START).some((k) => s[k] !== START[k]) ? 'visible' : 'hidden';
  }
  const set = (part) => { mine = true; sum.setAttribute('aria-live', 'polite'); s = { ...s, ...part }; show(); };
  sws.forEach((b) => { b.onclick = () => set({ [b.dataset.k]: !s[b.dataset.k] }); }); quiet.forEach((b, i) => { b.onclick = () => set({ quiet: i === 1 }); }); marked.forEach((b, i) => { b.onclick = () => set({ marked: i }); }); back.onclick = () => set(START);
  show(); let was = 0; timeline({ el, frame(t) { const k = Math.floor((t + 1.6) / 2.4) % DEMO.length; if (!mine && k !== was) { was = k; s = { ...START, ...DEMO[k] }; show(); } } });
}
