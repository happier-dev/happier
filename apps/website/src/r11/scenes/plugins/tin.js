// A skill is a recipe, and this is the tin they are kept in, as wide as the screen. One card is out: its author has a better version, and
// you have written on yours. Line by line you say which one to keep; then the card goes back into the tin.
import { STILL, timeline } from '../scene.js';
import { line, speak } from './parts.js';

const TABS = ['frontend-design', '$pr-review', 'release-notes', 'agent-browser', '$release-prep', 'meeting-notes', 'code-review', 'deploy-checklist', '$db-migrations', 'pdf', 'team code style', 'incident-review', 'grill-me', 'systematic-debugging', 'react-best-practices', 'changelog'];
/** What differs between your card and the new one. */
const PICKS = [
  { of: 'Step 2', mine: 'Run scripts/size-check.sh on tables over <b>1M rows</b>.', theirs: 'Run scripts/size-check.sh on tables over 500k rows, and on any table storefront writes during checkout.' },
  { of: 'reference/rollback.md', mine: 'No page about going back.', theirs: 'A new page: <b>reference/rollback.md</b>', none: true },
];
const FIRST = [0, 1];
const SAYS = [['<b>All yours.</b> Nothing of the update is taken.', '<b>Your step, their new page.</b> Both on one card.'], ['<b>Their step, without the new page.</b>', '<b>All theirs.</b> Your own note goes.']];
const SAVED = '<b>Saved as you chose.</b> Later updates still ask before they touch your lines.';
const pick = (k, at) => { const p = PICKS[k]; return `<div class="tn__v"><span class="${p.none ? 'n' : 'm'}"${at ? ' data-away' : ''}>${p.mine}</span><span${at ? '' : ' data-away'}>${p.theirs}</span></div><div class="tn__m" role="radiogroup" aria-label="${p.of}">${['Mine', 'Theirs'].map((n, i) => `<button type="button" role="radio" aria-checked="${i === at}" tabindex="${i === at ? 0 : -1}">${n}</button>`).join('')}</div>`; };

export const html = `<div class="tn"><div class="tn__a"><ul class="tn__t" aria-label="Skills in the tin">${TABS.map((n, i) => `<li style="--y:${[-6, 34, 12, 50][i % 4]}px;--r:${(((i * 29) % 5) - 2) * 0.7}deg"><span style="left:${[0, 34, 14][i % 3]}px">${n}</span></li>`).join('')}</ul>
    <article class="tn__c"><header><h3>sql-migrations</h3><span>from acme/agent-skills, with your notes</span></header><ol><li><i>1</i><div>Write the change, and the way back.</div></li><li class="is-two"><i>2</i>${pick(0, FIRST[0])}</li><li><i>3</i><div>Name files YYYYMMDDHHMM_&lt;verb&gt;_&lt;table&gt;.sql.</div></li><li><i>+</i>${pick(1, FIRST[1])}</li></ol></article>
    <div class="tn__b" aria-hidden="true"><b>Skills</b></div></div>
  <div class="tn__f"><button type="button" class="pl-b">Apply choices</button>${line([...SAYS.flat(), SAVED], FIRST[0] * 2 + FIRST[1])}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.tn'), says = el.querySelector('.pl-s span'), apply = el.querySelector('.pl-b'), at = [...FIRST];
  const rows = [...el.querySelectorAll('.tn__m')].map((m) => ({ keys: [...m.children], words: [...m.previousElementSibling.children] }));
  let held = false, away = 0;
  const set = (k, i, focus) => { at[k] = i; rows[k].keys.forEach((b, j) => { b.setAttribute('aria-checked', String(j === i)); b.tabIndex = j === i ? 0 : -1; }); rows[k].words.forEach((w, j) => w.toggleAttribute('data-away', j !== i)); if (focus) rows[k].keys[i].focus(); speak(says, SAYS[at[0]][at[1]], held); };
  rows.forEach((r, k) => r.keys.forEach((b, i) => { b.onclick = () => { held = true; set(k, i); }; b.onkeydown = (e) => { if (/^Arrow/.test(e.key)) { e.preventDefault(); held = true; set(k, 1 - i, true); } }; }));
  const save = () => { if (away) return; speak(says, SAVED, held); if (STILL) return; away = 0.001; el.dataset.away = ''; };
  apply.onclick = () => { held = true; save(); };
  let step = 0;
  timeline({ el, frame(t, dt) {
    if (STILL) return;
    if (away) { away += dt; if (away > 2.6) { away = 0; delete el.dataset.away; speak(says, SAYS[at[0]][at[1]], held); } return; }
    if (held) return;
    const n = Math.floor((t + 2.5) / 3); if (n === step) return; step = n;
    [() => set(0, 1), () => set(0, 0), () => set(1, 0), () => set(1, 1), save, () => {}][(n - 1) % 6]();
  } });
}
