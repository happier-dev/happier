// Twins who like to look alike, on a festival full of them. The left one is the machine you work on, the right one is this Mac. What the
// left one puts on, the right one wears too; how strict that is depends on the kind of copy, and with an editable one it goes both ways.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { keys } from './parts.js';

const WAYS = [
  { name: 'Replica', say: 'A replica gets every change from dev‑box‑2, and keeps what only it has: the scarf.' },
  { name: 'Exact replica', say: 'An exact replica is made the same down to the last thing. The scarf has to go, and Happier asks you first.' },
  { name: 'Editable copy', say: 'With an editable copy, the glasses you put on here appear over there as well.' },
];
const BOTH = 'Both changed the jumper at the same moment. You see the two, and you choose.', CHOSEN = 'You chose, and now both wear it.';
/** Extra clothes, drawn over somebody from the Teams page (120 by 240). */
const HAT = '<path class="hat" d="M22 34c10-8 66-8 76 0 4 5-80 5-76 0zM38 30C38 0 82 0 82 30z" fill="#2f7fd1"/>', BAND = '<path class="hat" d="M38 24h44v7H38z" fill="#f2c14b"/>';
const SCARF = '<path class="scarf" d="M38 82c12 10 32 10 44 0l3 11c-14 9-36 9-50 0zM70 92l8 42-14 4-6-42z" fill="#d9574a"/>', GLASSES = '<g class="specs"><circle cx="50" cy="53" r="9" fill="#1d1a22"/><circle cx="70" cy="53" r="9" fill="#1d1a22"/><path d="M59 51h2M41 50l-6-2M79 50l6-2" stroke="#1d1a22" stroke-width="3.5"/></g>';
const LOOK = { hair: 'curls', tint: 4, skin: 0, cloth: 'var(--jumper)' };
const twin = (side) => `<span class="rtw__t is-${side}" aria-hidden="true">${person(LOOK, { full: true, arm: side === 'l' ? 'up' : 'down' })}<svg viewBox="0 0 120 240">${SCARF}${GLASSES}${HAT}${BAND}</svg></span>`;
const pair = (i) => `<i>${person({ ...somebody(i * 3 + 1) }, { full: true })}${person({ ...somebody(i * 3 + 1) }, { full: true })}</i>`;
export const html = `<div class="rtw" data-step="2" data-way="0"><div class="rtw__w"><div class="rtw__flags" aria-hidden="true"></div><div class="rtw__c" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => pair(i)).join('')}</div>
    <div class="rtw__s"><p><b>dev-box-2</b><small>the one you copy</small></p>${twin('l')}${twin('r')}<p><b>This Mac</b><small data-kind>${WAYS[0].name}</small></p>
      <div class="rtw__q"><button type="button" aria-label="Keep the green jumper from dev-box-2"><i style="--jumper:#3f9b6b"></i></button><button type="button" aria-label="Keep the purple jumper from this Mac"><i style="--jumper:#8d6bd1"></i></button></div></div></div>
  ${keys('How this Mac follows', WAYS.map((w) => w.name))}<p class="rw-say ed-reserve"><span aria-live="polite">${WAYS[0].say}</span>${reserveHTML([...WAYS.map((w) => w.say), BOTH, CHOSEN])}</p></div>`;

/** When each step of a way begins. Step 1: one of them changes. Step 2: the other follows. Editable: 3 both change, 4 you chose. */
const STEPS = [[0.7, 1.5], [0.7, 1.5], [0.7, 1.5, 3.4, 6]], LEN = [5.4, 5.8, 8.6];
export function mount(host) {
  const el = host.querySelector('.rtw'), buttons = [...el.querySelectorAll('.rw-keys button')], picks = [...el.querySelectorAll('.rtw__q button')], say = el.querySelector('.rw-say span'), kind = el.querySelector('[data-kind]');
  let way = 0, since = 0, step = -1, pick = null;
  const be = (n) => { if (step === n) return; step = n; el.dataset.step = n; const text = n === 3 ? BOTH : n === 4 ? CHOSEN : WAYS[way].say; if (say.textContent !== text) say.textContent = text; picks.forEach((p) => { p.disabled = n !== 3; }); };
  const choose = (i, now) => { way = i; since = now; pick = null; step = -1; el.dataset.way = i; el.dataset.pick = ''; press(buttons, i); kind.textContent = WAYS[i].name; be(STILL ? (i === 2 ? 3 : 2) : 0); };
  const scene = timeline({ el, frame(t) {
    if (STILL) return; const u = t - since; if (u > LEN[way] && !(way === 2 && pick === null && step === 3)) { choose((way + 1) % 3, t); return; }
    const plan = STEPS[way]; let n = plan.filter((s) => u > s).length; if (pick !== null) n = 4; if (n === 4 && pick === null) { pick = 1; el.dataset.pick = 1; } be(n);
  } });
  buttons.forEach((b, i) => { b.onclick = () => choose(i, scene.t); });
  picks.forEach((p, i) => { p.onclick = () => { pick = i; el.dataset.pick = i; since = scene.t - LEN[2] + 3; be(4); }; });
  choose(0, 0);
}
