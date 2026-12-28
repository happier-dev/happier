// An old book, and the little creatures in its margin argue about one line of the text, as they always did. Somebody asks, an agent
// looks it up and writes its change over the line in red, and only you can take it. Press a rule to hear what they say about it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline, typed } from '../scene.js';
import { CAST, head } from './cast.js';

/** A rule: before, the words they talk about, what an agent wants there instead, after; then who asks and who answers. */
const RULES = [
  { a: 'No croissant shall be sold ', old: 'after the sixth hour', ins: 'after half past five', z: ' of the evening.', asks: ['jonas', 'At six they’re tired. So am I.'], says: ['claude', 'The till shuts at half past five. The page should say so.'] },
  { a: 'Who orders before noon shall have their bread ', old: 'the same day', ins: 'the same day, unless it snows', z: '.', asks: ['priya', 'And when it snows?'], says: ['codex', 'The couriers’ page says: no bikes in the snow.'] },
  { a: 'Every complaint shall be answered ', old: 'with cake', ins: 'with an answer, and then with cake', z: '.', asks: ['maya', 'Legal has a question about this one.'], says: ['antigravity', 'I read 40 replies. All had cake. Six had an answer.'] },
];
/* ── The creatures, each 170 by 150 ── */
const PIPE = '#5a3a1c';
const BEASTS = {
  // A baker who rides a croissant
  jonas: `<path d="M8 128c-6-34 30-58 76-58s84 24 78 58c-14-22-38-30-78-30s-62 8-76 30z" fill="#d8923f"/><path d="M44 80l12 24M84 70v28M126 80l-12 24" stroke="#a9651f" stroke-width="6" stroke-linecap="round"/><path d="M60 92c0-14 8-20 26-20s26 6 26 20z" fill="#7b4a2a"/>${head('jonas', 40, 0, 0.78)}<path d="M50 40c0-46 72-46 72 0l-8-6c-16-18-40-18-56 0z" fill="#7b4a2a"/><path d="M130 100V20" stroke="${PIPE}" stroke-width="5" stroke-linecap="round"/><rect x="117" y="2" width="26" height="30" rx="6" fill="#c99a5b"/>`,
  // Somebody in a flower with a trumpet
  priya: `<path d="M84 150c-2-20 2-30 0-46" stroke="#4f7a45" stroke-width="7" fill="none"/><path d="M84 136c-22 4-34-6-38-18 18-4 32 2 38 18zM86 142c20 2 32-8 36-20-18-2-32 6-36 20z" fill="#5f8f52"/>${head('priya', 40, 8, 0.74)}<g fill="#b8433a"><path d="M84 116c-34 6-52-8-56-34 24-4 46 8 56 34z"/><path d="M84 116c34 6 52-8 56-34-24-4-46 8-56 34z"/></g><path d="M84 118c-14-12-16-28 0-42 16 14 14 30 0 42z" fill="#d85f4e"/><path class="dms__h" d="M100 58l44-12 16-14v44l-16-12-42-2z" fill="#e2ad3b" stroke="#a87718" stroke-width="2"/>`,
  // A bird with a person's head
  maya: `<path d="M40 96c-24-2-34 8-38 26 18-2 26 2 44 4z" fill="#3b6ea8"/><path d="M30 100c10-26 96-30 104 0 6 26-22 40-54 40s-56-14-50-40z" fill="#4f86c2"/><path d="M48 100c20-10 40-4 48 10-14 14-38 14-48-10z" fill="#3b6ea8"/><path d="M72 138v12M94 138v12" stroke="#e2ad3b" stroke-width="5" stroke-linecap="round"/>${head('maya', 62, 12, 0.78)}`,
  // The snail
  claude: `<path d="M6 144c0-12 10-14 24-14h78c22 0 26-12 26-34h22c4 34-6 48-40 48z" fill="#e9b48e"/><circle cx="62" cy="92" r="48" fill="#b85a35"/><path d="M62 92c0-10 16-10 16 3 0 18-32 20-33-3 0-30 52-30 51 4-2 34-68 36-70-4" fill="none" stroke="#7d3517" stroke-width="7" stroke-linecap="round"/>${head('claude', 100, 26, 0.62)}`,
  // The knight
  codex: `<path d="M58 118v26M92 118v26" stroke="#8c939c" stroke-width="15" stroke-linecap="round"/><path d="M42 128V98c0-16 14-22 33-22s33 6 33 22v30z" fill="#a9b0b9"/><path d="M75 82v46M46 104h58" stroke="#767d87" stroke-width="3"/>${head('codex', 30, 0, 0.76)}<path d="M50 20q26-22 52 0" stroke="#b8433a" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M20 86h40v24c0 18-20 24-20 24s-20-6-20-24z" fill="#b8433a"/><path d="M40 90v36M24 104h32" stroke="#f3d58a" stroke-width="5"/><path d="M126 148L142 6" stroke="${PIPE}" stroke-width="5" stroke-linecap="round"/><path d="M142 0l8 20-14-2z" fill="#cfd5dc"/>`,
  // One with wings
  antigravity: `<g class="dms__w"><path d="M64 88C40 50 14 50 2 62c10 2 10 12 20 14-4 6 4 12 14 12 2 8 14 10 28 6z" fill="#e2ad3b"/><path d="M106 88c24-38 50-38 62-26-10 2-10 12-20 14 4 6-4 12-14 12-2 8-14 10-28 6z" fill="#e2ad3b"/></g><path d="M58 128c-4-30 4-46 27-46s31 16 27 46c-10-8-18 6-27 6s-17-14-27-6z" fill="#3d5cc2"/>${head('antigravity', 38, 4, 0.78)}`,
};
const beast = (id) => `<svg viewBox="0 0 170 150" aria-hidden="true">${BEASTS[id]}</svg>`;
const says = ([id, text], side, on) => `<div class="dms__c" data-side="${side}"${on ? ' data-in' : ''}>${beast(id)}<p><b>${CAST[id].name}</b>${text}</p></div>`;
const HUES = ['#a8322b', '#2f5a94', '#4d7442'];
const rule = (r, i) => `<li data-s="${i ? 'open' : 'edit'}"${i ? '' : ' data-on'}>${says(r.asks, 'l', !i)}<button type="button" aria-pressed="${!i}"><i class="dms__i" style="--ink:${HUES[i]}" aria-hidden="true">${r.a[0]}</i><span class="v-first">${r.a[0]}</span>${r.a.slice(1)}<mark><del>${r.old}</del><ins>${r.ins}</ins></mark>${r.z}</button>${says(r.says, 'r', !i)}</li>`;
const NOTE = ['They talk about it.', 'A suggested edit. Only a person can accept it.', 'Accepted by you.', 'Declined. The line stays as it was.'];
export const html = `<div class="dms"><i class="dms__v" aria-hidden="true"></i><ol>${RULES.map(rule).join('')}</ol>
  <div class="dms__k"><p class="ed-reserve"><span aria-live="polite">${NOTE[1]}</span>${reserveHTML(NOTE)}</p><button type="button">Decline</button><button type="button" class="yes">Accept</button></div><i class="dms__v" aria-hidden="true"></i></div>`;

const ASK = 0.25, SAY = 1.7, EDIT = 3.3, TAKE = 7.4, NEXT = 2.6;
export function mount(host) {
  const el = host.querySelector('.dms'), rows = [...el.querySelectorAll('li')], note = el.querySelector('.dms__k span'), [no, yes] = el.querySelectorAll('.dms__k button'); let on = 0, from = 0, now = 0, settled = 0, held = false;
  const show = (u) => {
    const li = rows[on], s = li.dataset.s, [l, r] = li.querySelectorAll('.dms__c'), done = s === 'done' || s === 'kept'; l.toggleAttribute('data-in', u > ASK || done); r.toggleAttribute('data-in', u > SAY || done); l.toggleAttribute('data-talk', !done && u > ASK && u < SAY); r.toggleAttribute('data-talk', !done && u > SAY && u < EDIT);
    if (!done) { const edit = u > EDIT; if ((s === 'edit') !== edit) li.dataset.s = edit ? 'edit' : 'open'; if (edit) typed(li.querySelector('ins'), RULES[on].ins, (u - EDIT) / 0.9); }
    const state = li.dataset.s; set(note, NOTE[{ open: 0, edit: 1, done: 2, kept: 3 }[state]]); no.disabled = yes.disabled = state !== 'edit';
  };
  const go = (i, again) => { on = i; from = now; settled = 0; rows.forEach((li, k) => { li.toggleAttribute('data-on', k === i); li.querySelector('button').setAttribute('aria-pressed', String(k === i)); li.querySelectorAll('.dms__c').forEach((c) => { c.removeAttribute('data-in'); c.removeAttribute('data-talk'); }); if (again) li.dataset.s = 'open'; }); if (rows[i].dataset.s !== 'open' || again) rows[i].dataset.s = 'open'; show(STILL ? 6 : 0); };
  const settle = (ok) => { rows[on].dataset.s = ok ? 'done' : 'kept'; settled = now; show(STILL ? 9 : now - from); };
  rows.forEach((li, i) => { li.querySelector('button').onclick = () => { held = true; go(i); }; }); yes.onclick = () => { held = true; settle(true); }; no.onclick = () => { held = true; settle(false); };
  let first = true;
  timeline({ el, still: 6, frame(t) {
    now = t; if (STILL) { show(6); return; } if (first) { first = false; go(0, true); } const u = t - from; show(u);
    if (settled ? t - settled > NEXT + (held ? 3 : 0) : u > TAKE) { if (!settled) { if (!held) settle(true); } else { held = false; go((on + 1) % RULES.length, on === RULES.length - 1); } }
  } });
}
