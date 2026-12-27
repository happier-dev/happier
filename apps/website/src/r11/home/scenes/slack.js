// The same agent, reached from wherever the conversation already is.
import { head, logo } from '../../scenes/markup.js';
import { STILL, ease, fadeUp, press, set, timeline } from '../../scenes/scene.js';
import { face } from './team.js';

const APPS = [['slack', 'Slack', '#builds'], ['discord', 'Discord', '#builds'], ['telegram', 'Telegram', 'Build group'], ['email', 'your inbox', 'Re: Nightly build']];
const WORK = [[0, ''], [2.2, 'Reading the build log…'], [3.6, 'Running the failing test…'], [5, 'Writing the fix…'], [6.6, '']];
const channel = (i) => `${logo(APPS[i][0])}<b>${APPS[i][2]}</b>`;
const says = (who, name, text, cls = '') => `<div class="sl__m${cls}">${face(who)}<p><b>${name}</b>${text}</p></div>`;

export const html = ({ id, more }) => `<div class="sl sc__two">${head({ id, more, left: true, h2: `Message an agent<br>from <span class="sl__w">${APPS[0][1]}</span>.`, p: 'Ask in the channel where you already talk. The answer comes back in the same thread, and so do the questions.',
    extra: `<div class="sl__t" role="group" aria-label="Where you write">${APPS.map(([app, name], i) => `<button type="button" aria-pressed="${!i}" aria-label="${app === 'email' ? 'Email' : name}">${logo(app)}</button>`).join('')}</div>` })}
  <div class="sl__c"><p class="sl__h">${channel(0)}</p>${says('maya', 'Maya', '@happier why did the nightly build fail?')}
    ${says('claude', 'Happier', '<span class="sl__s"></span><span class="sl__r">A test expected last year’s date. I fixed it on a branch and the build is green again. Merge it?</span>', ' sl__m--r')}
    ${says('maya', 'Maya', '/allow')}${says('claude', 'Happier', 'Merged. Tonight’s build will pass.')}</div></div>`;

export function mount(el) {
  const where = el.querySelector('.sl__w'), title = el.querySelector('.sl__h'), buttons = [...el.querySelectorAll('.sl__t button')], working = el.querySelector('.sl__s'), reply = el.querySelector('.sl__r'), [question, answer, yes, merged] = el.querySelectorAll('.sl__m'); let app = 0, was = 0;
  const pick = (i) => { app = i; press(buttons, i); set(where, APPS[i][1]); title.innerHTML = channel(i); };
  const scene = timeline({ el, len: 14, still: 12, frame(t) {
    if (t < was && was > 13) pick((app + 1) % APPS.length); was = t; // each round, the next app
    const left = STILL ? 1 : 1 - ease((t - 13.4) / 0.5), show = (n, at) => fadeUp(n, ease((t - at) / 0.4) * left); show(question, 0.3); show(answer, 1.6); show(yes, 8.6); show(merged, 9.8);
    set(working, WORK.findLast(([at]) => at <= t)[1]); reply.style.opacity = ease((t - 6.6) / 0.4);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { pick(i); if (!STILL) { was = 0; scene.t = 0; scene.redraw(); } }; });
}
