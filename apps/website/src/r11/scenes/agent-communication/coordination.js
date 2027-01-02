// The app's own page Settings, Coordination, with its words and its start values, and beside it, in one sentence each, what that means for your day. Change
// something on the left, and only the sentence it is about changes. (CoordinationSettingsView.tsx, leveledSettingsV1.ts, leveledSettingsTranslations.ts)
import { icon, toggle } from '../../engines/aui.js';
import { STILL, press, timeline } from '../scene.js';
import { on } from './parts.js';

const QUIET = [5, 10, 20, 30, null], COLLECT = [1, 2, 5, 10, null], BIG = ['Start right away', 'Show me the plan first'], SAVE = ['When it helps', 'Always', 'Only when I ask'], START = { quiet: 1, collect: 1, big: 0, save: 0, lead: true, turns: 5, never: false };
const minutes = (k) => (k === 1 ? '1 minute' : `${k} minutes`), quiet = (i) => (QUIET[i] ? `After ${minutes(QUIET[i])}` : 'Never'), collect = (i) => (COLLECT[i] ? `For ${minutes(COLLECT[i])}` : 'Off');
/** What each choice means, in the order of the rows. */
export const meaning = (s) => [
  s.big ? 'A big job waits for your go. You see how the lead wants to split it first.' : 'A big job starts at once. The lead tells you briefly how it splits it.',
  ['Work is saved as tasks when it’s worth tracking.', 'Every piece somebody takes on is saved as a task.', 'Nothing is saved as a task unless you ask.'][s.save],
  s.lead ? 'Helpers’ questions about wording and pictures go to their lead first.' : 'Every question from a helper comes to you.',
  QUIET[s.quiet] ? `A helper that says nothing for ${minutes(QUIET[s.quiet])} is reported to its lead, once. It keeps working.` : 'No lead is told when a helper goes quiet.',
  COLLECT[s.collect] ? `Small messages between agents wait for each other for ${minutes(COLLECT[s.collect])}.` : 'Every message between agents goes in by itself.',
  s.never ? 'Agents can keep asking each other until you stop them.' : `After ${s.turns} turn${s.turns === 1 ? '' : 's'} among themselves, agents stop and ask you.`,
];
const row = (t, sub, right) => `<li class="aui-row"><span class="aui-row__t"><b>${t}</b><small>${sub}</small></span>${right}</li>`, group = (t, rows) => `<div class="aui-group"><p class="aui-group__t">${t}</p><ul class="aui-group__sheet">${rows}</ul></div>`;
const next = (cls, label, v) => `<button type="button" class="aui-field ${cls}" aria-label="${label}: ${v}"><span><b>${v}</b></span>${icon('chevD', 13)}</button>`, seg = (label, list) => `<div class="cw-seg" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${!i}">${x}</button>`).join('')}</div>`, sw = (label, yes) => `<button type="button" class="cw-sw" role="switch" aria-checked="${yes}" aria-label="${label}">${toggle(yes)}</button>`;

export const html = `<div class="cw"><div class="cw__g"><div class="aui aui--sheet"><div class="aui-body"><div class="aui-sheet__h"><b>Coordination</b><small>How your sessions follow, report to and pause for each other.</small></div>
    ${group('While agents work', row('Tell the lead if a helper goes quiet', 'The helper keeps working. The lead hears it once each time.', next('cw-quiet', 'Tell the lead if a helper goes quiet', quiet(1))) + row('Collect messages from other sessions', 'Ordinary ones go in together. Yours, questions and trouble never wait.', next('cw-collect', 'Collect messages from other sessions', collect(1))))}
    ${group('How work starts', row('Big work', 'What happens when a request needs several agents.', seg('Big work', BIG)) + row('Save as tasks', 'When agents write down their work as tasks you can track.', seg('Save as tasks', SAVE)))}
    ${group('New lead defaults', row('Answers its workers’ questions', 'Questions from the sessions it manages reach it first.', sw('Answers its workers’ questions', true)))}
    ${group('Check-in', row('Pause after', '<span class="cw-pd">Turns agents start in each other in one exchange before they wait for you</span>', '<span class="cw-step"><button type="button" aria-label="Fewer turns">−</button><b>5</b><button type="button" aria-label="More turns">+</button></span>') + row('Never pause', '<span class="cw-nd">Agents keep going until you stop them</span>', sw('Never pause', false)))}</div></div>
  <div class="cw__day"><p class="cw__t">What that means for you</p><ul class="cw-says">${meaning(START).map((x) => `<li><span>${x}</span></li>`).join('')}</ul><button type="button" class="cw-back">Back to the start values</button></div></div></div>`;

const DEMO = [{}, { big: 1 }, { collect: 2 }, { lead: false }, { turns: 8 }];
export function mount(host) {
  const el = host.querySelector('.cw'), $ = (q) => el.querySelector(q), [big, save] = [...el.querySelectorAll('.cw-seg')].map((x) => [...x.querySelectorAll('button')]), [lead, never] = [...el.querySelectorAll('.cw-sw')], [less, plus] = el.querySelectorAll('.cw-step button'), says = [...el.querySelectorAll('.cw-says li')], q = $('.cw-quiet'), c = $('.cw-collect'), back = $('.cw-back');
  let s = { ...START }, mine = STILL;
  function show() {
    const m = meaning(s), was = meaning(START); press(big, s.big); press(save, s.save); [[lead, s.lead], [never, s.never]].forEach(([b, yes]) => { b.setAttribute('aria-checked', String(yes)); on(b.firstElementChild, 'data-on', yes); });
    [[q, 'Tell the lead if a helper goes quiet', quiet(s.quiet)], [c, 'Collect messages from other sessions', collect(s.collect)]].forEach(([b, l, v]) => { b.querySelector('b').textContent = v; b.setAttribute('aria-label', `${l}: ${v}`); });
    $('.cw-step b').textContent = s.turns; less.disabled = s.never || s.turns < 2; plus.disabled = s.never; on($('.cw-step'), 'data-off', s.never); $('.cw-pd').textContent = s.never ? 'Off while Never pause is on' : 'Turns agents start in each other in one exchange before they wait for you'; $('.cw-nd').textContent = s.never ? 'Agents can keep asking each other until you stop them' : 'Agents keep going until you stop them';
    says.forEach((li, i) => { li.firstElementChild.textContent = m[i]; on(li, 'data-new', m[i] !== was[i]); }); back.style.visibility = m.some((x, i) => x !== was[i]) ? 'visible' : 'hidden';
  }
  const set = (part) => { mine = true; $('.cw-says').setAttribute('aria-live', 'polite'); s = { ...s, ...part }; show(); };
  big.forEach((b, i) => { b.onclick = () => set({ big: i }); }); save.forEach((b, i) => { b.onclick = () => set({ save: i }); }); q.onclick = () => set({ quiet: (s.quiet + 1) % QUIET.length }); c.onclick = () => set({ collect: (s.collect + 1) % COLLECT.length });
  lead.onclick = () => set({ lead: !s.lead }); never.onclick = () => set({ never: !s.never }); less.onclick = () => set({ turns: Math.max(1, s.turns - 1) }); plus.onclick = () => set({ turns: s.turns + 1 }); back.onclick = () => { set(START); };
  show(); let was = 0; timeline({ el, frame(t) { const k = Math.floor((t + 1.5) / 2.2) % DEMO.length; if (!mine && k !== was) { was = k; s = { ...START, ...DEMO[k] }; show(); } } });
}
