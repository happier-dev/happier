// Work laptops at night, covered in the notes every office knows. Nobody obeys a note at three in the morning. Put the rule in the policy
// file, and the notes fall off: the laptop itself won't go further than you allowed.
import { STILL, clamp, set, timeline } from '../scene.js';
import { logo } from '../markup.js';
import { go, say, tell } from './parts.js';

const STEP = 290, HUES = ['#ffe27a', '#ffb3c4', '#b9e6a0', '#a9dcf5'];
/** [the agent at work, whose laptop, its notes: text, place on the lid, turn]. */
const DESKS = [
  ['opencode', 'Priya', [['Read-only first. Thanks. THANKS!', 128, -26, 5]]],
  ['claude', 'Jonas', [['Use OUR Home. Not yours. OURS.', -26, 60, -6], ['This is the last note.', 150, -24, 4]]],
  ['codex', 'Ben', [['Please don’t bypass permissions.', -30, -30, -5], ['PLEASE!!', 170, 64, 7]]],
  ['claude', 'Maya', [['We agreed on TWO agents.', 146, -34, 5], ['Whoever did this again: we’ll find you.', -34, 40, -4], ['See the PDF, page 14.', 152, 78, -6]]],
  ['antigravity', 'Ana', [['The last note. (2)', -24, -28, -7], ['Voice is OFF in here. OFF!', 156, 52, 5]]],
  ['cursor', 'Jules', [['Who is Kevin, and why is he an agent?', 142, -30, 4]]],
  ['codex', 'Sam', [['Dear all. Not again.', -20, 34, -5]]],
];
const ASKS = 'Bypass permissions', MAY = 'Accept edits';
const desk = ([by, who, notes], i) => `<li style="left:${(i - 3) * STEP}px"><div class="en-no__l"><span class="en-no__p">Managed by Northstar</span><i>${logo(by)}</i><b data-hot>${ASKS}</b></div><i class="en-no__k"></i>${notes.map(([text, x, y, r], n) => `<p style="left:${x}px;top:${y}px;--r:${r}deg;--c:${HUES[(i + n * 2) % 4]};--d:${(((i * 3 + n * 5) % 9) / 14).toFixed(2)}s">${text}</p>`).join('')}<small>${who}’s laptop</small></li>`;
const SAYS = ['<b>Twelve notes, and nobody reads them at night.</b>', `<b>“${MAY}” is as far as it goes.</b> One policy file on every computer you manage, and no notes.`];

export const html = `<div class="en en-no" data-s="notes"><div class="en-stage" style="--h:384"><div class="en-world"><i class="en-no__w" aria-hidden="true"><i></i></i><p class="en-no__t" aria-hidden="true">03:12</p><i class="en-no__d" aria-hidden="true"></i><ol>${DESKS.map(desk).join('')}</ol><p class="en-bub en-no__q">Nobody’s here, right?</p></div></div>
  ${go('Put it in the policy', ['Put it in the policy', 'Go back to notes'])}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-no'), modes = [...el.querySelectorAll('.en-no__l b')], button = el.querySelector('.en-go'), label = button.querySelector('.ed-reserve > span'), told = el.querySelector('.en-say span'), ask = el.querySelector('.en-no__q'); let policy = false, since = 0, now = 0, held = false;
  const be = (v) => { policy = v; since = now; el.dataset.s = v ? 'policy' : 'notes'; set(label, v ? 'Go back to notes' : 'Put it in the policy'); tell(told, SAYS[+v]); };
  const scene = timeline({ el, frame(t) {
    now = t; const u = t - since; if (!STILL && !held && u > (policy ? 7.5 : 5)) be(!policy);
    modes.forEach((m, i) => {
      // With notes they help themselves, one after the other. With the policy each still tries, and drops back at once.
      const v = t - since - 0.5 - ((i * 5) % 7) * 0.3, tries = policy ? v > 1 && (v - 1) % 3.6 < 0.5 : false, hot = STILL ? !policy : policy ? tries : v > 0;
      m.toggleAttribute('data-hot', hot); set(m, hot ? ASKS : MAY); m.style.transform = tries && !STILL ? `translateX(${(Math.sin((v - 1) * 60) * 4 * clamp(1 - ((v - 1) % 3.6) * 2)).toFixed(1)}px)` : '';
    });
    ask.toggleAttribute('data-on', STILL ? !policy : !policy && u > 0.4 && u < 3.6);
  } });
  button.onclick = () => { held = true; be(!policy); scene.redraw(); };
}
