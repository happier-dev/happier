// A love letter, read eleven times by the one who wrote it, one step from the letterbox. Two agents and a friend read it once: every remark
// hangs at its own sentence. Fixed, version 2 can show what stood there before. Or post it as it is, and Hanna gets a letter to Anna.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, set, timeline } from '../scene.js';

const FACE = { codex: `<i class="lv__w" data-by="codex">${logo('codex')}</i>`, claude: `<i class="lv__w" data-by="claude">${logo('claude')}</i>`, priya: '<i class="lv__w" data-by="priya"><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M6 40V20C6 8 12 3 20 3s14 5 14 17v20z" fill="#2c1b16"/><path d="M8 40c0-8 5-11 12-11s12 3 12 11z" fill="#f2b84b"/><path d="M16 24h8v7q-4 4-8 0z" fill="#a9704c"/><ellipse cx="20" cy="18" rx="8.500" ry="10" fill="#b97e56"/><path d="M11 17C11 8 15 7 21 7c5 0 8 3 8 10-5-1-9-3-11-6-1 3-4 5-7 6z" fill="#2c1b16"/><path d="M16.500 22q3.500 3 7 0" fill="none" stroke="#5b2b22" stroke-width="1.300" stroke-linecap="round"/><circle cx="16.800" cy="17.500" r="1.100" fill="#2c1b16"/><circle cx="23.200" cy="17.500" r="1.100" fill="#2c1b16"/></svg></i>' };
/** [before the word, what it said, what it says in version 2, after it, who noticed, the remark, on which side it hangs] */
const LINES = [
  ['Dear ', 'Anna', 'Hanna', ',', 'codex', 'Codex', 'Her name is Hanna.', 'l'],
  ['I have thought of you every day since ', 'March', 'May', '.', 'claude', 'Claude', 'You met in May. It says so in the next line.', 'r'],
  ['When you laughed at my umbrella, that first evening in May, I knew.'],
  ['On Friday I’ll wait at the fountain, with ', 'roses', 'tulips', '.', 'priya', 'Priya', 'Roses make her sneeze.', 'l'],
];
const SAYS = {
  read: '<b>Three remarks, each at its own sentence.</b> Two agents and a friend have read it once.', fixed: '<b>Version 2.</b> Codex has read it again, and finds nothing.', before: '<b>What stood there before.</b> It’s kept, in case you ask.',
  sent: '<b>Off it goes.</b> To the right person.', wrong: '<b>“Dear Anna” is in the post.</b> Hanna gets it on Thursday.',
};
const KEYS = { read: ['Fix these 3', 'Post it as it is'], fixed: ['Post it', 'What did it say before?'], before: ['Post it', 'And now?'], sent: ['Write another one', ''], wrong: ['Get it back out', ''] };

export const html = `<div class="lv" data-s="read"><div class="lv__v"><div class="lv__p"><p class="lv__h"><span>Version <b>1</b></span><em>Read by you, 11 times</em></p>
    ${LINES.map(([a, was, is, z, by, name, says, side], i) => (was ? `<div class="lv__l" style="--i:${i}"><p>${a}<span class="lv__x"><del>${was}</del><ins>${is}</ins></span>${z}</p><aside data-side="${side}">${FACE[by]}<span><b>${name}</b>${says}</span></aside></div>` : `<div class="lv__l"><p>${a}</p></div>`)).join('')}
    <div class="lv__l lv__e"><p>Yours, Jonas</p></div></div>
    <div class="lv__b" aria-hidden="true"><svg viewBox="0 0 190 330"><path d="M10 330V62C10 22 44 6 95 6s85 16 85 56v268z" fill="#d8262f"/><path d="M150 330V24c18 7 30 19 30 38v268z" fill="#a9141f"/><path d="M4 62C4 20 42 0 95 0s91 20 91 62v8H4z" fill="#e93a41"/><rect x="36" y="98" width="118" height="17" rx="5" fill="#2a0709"/><path class="lv__f" d="M32 94h126v13H32z" fill="#f2636a"/><rect x="52" y="140" width="86" height="58" rx="5" fill="#fff6e8"/><path d="M64 156h62M64 168h62M64 180h38" stroke="#b9493f" stroke-width="4" stroke-linecap="round"/><path d="M10 296h170v34H10z" fill="#5c0c12"/></svg></div></div>
  <div class="lv__c"><div class="lv__k"><button type="button" class="go">${KEYS.read[0]}</button><button type="button">${KEYS.read[1]}</button></div><p class="ed-reserve"><span role="status">${SAYS.read}</span>${reserveHTML(Object.values(SAYS))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.lv'), [main, other] = el.querySelectorAll('.lv__k button'), says = el.querySelector('.ed-reserve > span'), version = el.querySelector('.lv__h b'), head = el.querySelector('.lv__h em'), notes = [...el.querySelectorAll('aside')]; let s = 'read', since = 0, held = false;
  function go(next) {
    s = next; since = 0; el.dataset.s = next; says.innerHTML = SAYS[next]; set(main, KEYS[next][0]); set(other, KEYS[next][1] || KEYS.fixed[1]); other.hidden = !KEYS[next][1];
    const two = next === 'fixed' || next === 'before' || next === 'sent'; set(version, two ? '2' : '1'); set(head, two ? 'Checked by Codex' : 'Read by you, 11 times'); el.toggleAttribute('data-two', two); if (!STILL && next === 'read') notes.forEach((n) => n.toggleAttribute('data-in', false));
  }
  main.onclick = () => { held = true; go({ read: 'fixed', fixed: 'sent', before: 'sent', sent: 'read', wrong: 'read' }[s]); }; other.onclick = () => { held = true; go({ read: 'wrong', fixed: 'before', before: 'fixed' }[s] || s); };
  if (STILL) { notes.forEach((n) => n.toggleAttribute('data-in', true)); return; }
  go('read'); const STAY = { read: 6.4, fixed: 2.6, before: 3, sent: 2.6, wrong: 4 }, NEXT = { read: 'fixed', fixed: 'before', before: 'sent', sent: 'read', wrong: 'read' };
  timeline({ el, frame(t, dt) { since += dt; if (s === 'read') notes.forEach((n, i) => { if (since > 0.25 + i * 0.8 && !n.hasAttribute('data-in')) n.setAttribute('data-in', ''); }); if (!held && since > STAY[s]) go(NEXT[s]); } });
}
