// The app itself, changed by four sentences: a button of your own, your orders beside the chat, one more step in a workflow, and another look. They
// add up, and one press puts all of it back. A plugin asks before it goes in (plugins.install from an Agent waits for your yes), a look is tried on
// before you keep it (appearance.themes.tryOn), a workflow is edited where it is (workflow.definition.edit).
import { composer, head, icon, mark } from '../../engines/aui.js';
import { STILL, clamp, timeline, typed } from '../scene.js';
import { line, speak } from './parts.js';

const card = (title, text, no, yes) => `<div class="pq__card"><p>${icon('box', 16)}<b>${title}</b></p><small>${text}</small><span><i>${no}</i><i data-yes>${yes}</i></span></div>`;
const STEPS = ['Build', 'Test', 'Release'], flow = `<div class="pq__flow"><p>${icon('workflow', 16)}<b>Release</b></p><ol>${STEPS.map((s) => `<li>${icon('check', 13)}${s}</li>`).join('')}<li data-new>${icon('plus', 13)}Thank them</li></ol></div>`;
/** What you can ask for: its name on the page, the sentence, the answer, what you decide, and the line under the picture. */
const WISHES = [
  { key: 'button', name: 'A button of my own', ask: 'I want a button that wraps up my day.', say: 'It commits, pushes and writes the list for tomorrow. It goes at the top of every session.', card: card('Install plugin: Wrap up', 'Adds one button and one Action.', 'Decline', 'Approve'), line: '<b>One button, in every session.</b> It does what you do every evening.' },
  { key: 'panel', name: 'My orders beside the chat', ask: 'Show me today’s orders beside every chat.', say: 'I read them from your shop, and they stay up to date.', card: card('Install plugin: Orders', 'Adds one panel and reads your shop.', 'Decline', 'Approve'), line: '<b>Your own numbers, beside the chat.</b> On your phone, too.' },
  { key: 'step', name: 'A step in my workflow', ask: 'After a release, thank whoever reported the bug.', say: 'One more step at the end of your Release workflow.', card: flow, line: '<b>One more step, after every release.</b> The rest of the workflow stays as it is.' },
  { key: 'look', name: 'Another look', ask: 'And make it look like a strawberry cake.', say: 'Pink cream, red fruit, round corners.', card: card('Strawberry cake', 'You are trying it on.', 'Revert', 'Keep'), line: '<b>Colours, corners and typeface.</b> Nothing is saved until you keep it.' },
];
const ALL = '<b>Still Happier. But yours.</b> Four sentences, and no code from you.', NONE = '<b>Back to how it was.</b> Ask again whenever you like.';
const ORDERS = [['Birthday cake, dinosaur', '14:00'], ['24 cupcakes', '15:30'], ['Rye bread, 6', '16:00'], ['Wedding cake, 3 tiers', 'Sat']];
const row = (agent, name, end, on) => `<span class="pq__row${on ? ' is-on' : ''}">${mark(agent, 15)}<b>${name}</b><small>${end}</small></span>`;

export const html = `<div class="pq" data-button data-panel data-step data-look data-said><div class="pq__w aui">
    <div class="pq__side" aria-hidden="true"><span class="pq__tls"><i></i><i></i><i></i></span><span class="pq__my"><b>My work</b>${icon('search', 16)}</span><span class="pq__lb">Working 2</span>${row('codex', 'Checkout tests', '2m')}${row('claude', 'Something of my own', 'now', true)}<span class="pq__lb">Sessions</span>${row('opencode', 'Release notes', '1h')}${row('antigravity', 'Cake photos', '3h')}${row('cursor', 'Rounding bug', '1d')}</div>
    <div class="pq__main">${head({ mark: 'm:claude', title: 'Something of my own', sub: 'shop · studio-mac', extra: `<span class="pq__btn">${icon('check', 15)}Wrap up</span>` })}
      <div class="pq__feed"><p class="pq__you">${WISHES[3].ask}</p><div class="pq__re"><p>${WISHES[3].say}</p>${WISHES[3].card}</div></div>
      ${composer({ chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Ask first' }] })}</div>
    <div class="pq__pan"><div><p>${icon('list', 16)}<b>Orders</b><i>4</i></p><ul>${ORDERS.map(([a, b]) => `<li><span>${a}</span><small>${b}</small></li>`).join('')}</ul></div></div></div>
  <div class="pl-k pq__k" role="group" aria-label="What you ask for">${WISHES.map((w) => `<button type="button" aria-pressed="true">${w.name}</button>`).join('')}<button type="button" data-back>Put it all back</button></div>
  ${line([ALL, NONE, ...WISHES.map((w) => w.line)], 0)}</div>`;

/** Seconds of one wish: typed, answered, the yes, in the app; how long it stays; how long all four do. */
const SAID = 0.45, ASKS = 0.6, YES = 1.15, IN = 1.35, EACH = 3.1, WHOLE = 4.2;
export function mount(host) {
  const el = host.querySelector('.pq'), you = el.querySelector('.pq__you'), re = el.querySelector('.pq__re'), says = el.querySelector('.pl-s > span'), buttons = [...el.querySelectorAll('.pq__k button')], back = buttons.pop();
  let at = -1, since = 0, held = false, shown = -1;
  const has = (i) => el.hasAttribute(`data-${WISHES[i].key}`), put = (i, on) => { el.toggleAttribute(`data-${WISHES[i].key}`, on); buttons[i].setAttribute('aria-pressed', String(on)); };
  const words = (i) => { if (shown === i) return; shown = i; const w = WISHES[i]; typed(you, w.ask, 1); re.innerHTML = `<p>${w.say}</p>${w.card}`; };
  const none = () => { WISHES.forEach((_, i) => put(i, false)); at = -1; since = 0; el.removeAttribute('data-said'); el.removeAttribute('data-yes'); speak(says, NONE, held); };
  const wish = (i, from = 0) => { at = i; since = from; words(i); el.removeAttribute('data-yes'); el.removeAttribute('data-said'); };
  const settle = (i) => { put(i, true); el.toggleAttribute('data-said', true); el.toggleAttribute('data-yes', true); speak(says, !held && WISHES.every((_, k) => has(k)) ? ALL : WISHES[i].line, held); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; if (has(i)) { put(i, false); if (at === i) at = -1; speak(says, NONE, true); if (WISHES.some((_, k) => has(k))) speak(says, `<b>${WISHES[i].name} is out.</b> The others stay.`, true); return; } wish(i, YES - 0.2); settle(i); }; });
  back.onclick = () => { held = true; none(); };
  if (STILL) return;
  none(); wish(0, SAID);
  timeline({ el, frame(_, dt) {
    since += dt;
    if (at < 0) { if (!held && since > 1.1) wish(0); return; }
    typed(you, WISHES[at].ask, clamp(since / SAID)); el.toggleAttribute('data-said', since > ASKS || has(at)); el.toggleAttribute('data-yes', since > YES);
    if (held) return;
    if (since > IN && !has(at)) settle(at);
    if (at < WISHES.length - 1 ? since > EACH : since > IN + WHOLE) { if (at < WISHES.length - 1) wish(at + 1); else none(); }
  } });
}
