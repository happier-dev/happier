// The app itself: sharing one account, with the two levels every share has. The words are the app's own (shareSheetTranslations, teamsTranslations).
import { btn, row } from '../../engines/aui.js';
import { face } from '../teams/people.js';
import { STILL, timeline } from '../scene.js';

const LEVELS = [
  { name: 'Let them use it', help: 'their agents use it through the machine that holds it; they don’t get the value', rows: [['Runs through', 'Maya’s Mac mini'], ['Allowed models', '6 of 41'], ['Each member', '30 requests a day']] },
  { name: 'Give them the value', help: 'they can also copy the value; removing access doesn’t erase copies', rows: [['Runs through', 'Each person’s own computer'], ['Allowed models', 'Whatever the key can do'], ['Each member', 'Not checked by Happier']] },
];
const list = (k) => LEVELS[k].rows.map(([title, meta]) => row({ title, meta })).join('');
export const html = `<div class="as aui aui--sheet"><div class="aui-body"><div class="aui-sheet__h"><b>Who can use it</b><small>AI Gateway, Rye &amp; Co.</small></div>
  <ul class="aui-group__sheet"><li class="aui-row"><span class="as-f">${face('jules')}${face('ana')}${face('sam')}</span><span class="aui-row__t"><b>Bakery team</b><small>Everyone in the Team, 6 people</small></span></li></ul>
  <div class="as-l" role="group" aria-label="Access level">${LEVELS.map((l, i) => `<button type="button" aria-pressed="${!i}"><b>${l.name}</b><small>${l.help}</small></button>`).join('')}</div>
  <div class="aui-group"><ul class="aui-group__sheet as-r" aria-live="polite">${list(0)}</ul></div>
  <p class="aui-note">By sharing, you confirm the provider’s terms allow it.</p><div class="aui-acts">${btn('Cancel')}${btn('Share', 'primary')}</div></div></div>`;
export function mount(host) {
  const buttons = [...host.querySelectorAll('.as-l button')], rows = host.querySelector('.as-r');
  const show = (i) => { buttons.forEach((x, k) => x.setAttribute('aria-pressed', String(k === i))); rows.innerHTML = list(i); rows.classList.toggle('as-r--give', i === 1); };
  // Both levels take turns, until somebody chooses.
  let used = STILL, due = 0.4, at = 0; if (!STILL) rows.setAttribute('aria-live', 'off');
  buttons.forEach((b, i) => { b.onclick = () => { used = true; rows.setAttribute('aria-live', 'polite'); show(i); }; b.addEventListener('focus', () => { used = true; }); });
  timeline({ el: rows.parentElement, frame(t) { if (used || t < due) return; show(at = 1 - at); due = t + 4; } });
}
