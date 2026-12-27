// Three people and two agents in one live session. Everyone sees the same thing.
import { head, logo } from '../../scenes/markup.js';
import { STILL, ease, fadeUp, set, timeline } from '../../scenes/scene.js';

const PEOPLE = { maya: ['Maya', '#b2552d'], jonas: ['Jonas', '#4a70bb'], priya: ['Priya', '#2f7a57'] };
const TALK = [['jonas', 'Can we launch the new pricing today?', 1], ['claude', 'Almost. The page is ready, but the emails aren’t.', 2.4], ['maya', '<b>@Codex</b> write the emails. <b>@Claude</b> check the page on a phone.', 4.6], ['codex', 'Three emails drafted. Who approves?', 7.2], ['priya', 'They read well. Approved.', 9.4]];
const name = (who) => PEOPLE[who]?.[0] ?? who[0].toUpperCase() + who.slice(1);

/** A person's initial on their colour, or an agent's logo. Slack's scene shows the same people. */
export const face = (who) => (PEOPLE[who] ? `<i class="tm__a" style="--a:${PEOPLE[who][1]}" aria-hidden="true">${PEOPLE[who][0][0]}</i>` : `<i class="tm__a tm__a--g mk--${who}">${logo(who)}</i>`);

export const html = ({ id, more }) => `<div class="tm sc__two"><div class="tm__r card"><header><span>${['maya', 'jonas', 'priya', 'claude', 'codex'].map(face).join('')}</span><em>5 here now</em></header>
    <ol>${TALK.map(([who, text]) => `<li>${face(who)}<p><b>${name(who)}</b>${text}</p></li>`).join('')}</ol><footer>Priya is watching from a phone</footer></div>
  ${head({ id, more, left: true, h2: 'Your team and your agents, in one room.', p: 'Share a running session with a link. Everyone sees the same work live, writes to the same agents, and picks up where somebody else left off.' })}</div>`;

export function mount(el) {
  const lines = [...el.querySelectorAll('li')], foot = el.querySelector('footer');
  timeline({ el, len: 16, still: 12, frame(t) {
    TALK.forEach(([, , at], i) => fadeUp(lines[i], ease((t - at) / 0.45) * (STILL ? 1 : 1 - ease((t - 15.3) / 0.6))));
    const next = TALK.find(([, , at]) => at > t); set(foot, !next ? 'Priya is watching from a phone' : next[2] - t < 1.4 ? `${name(next[0])} is ${PEOPLE[next[0]] ? 'typing' : 'working'}…` : '');
  } });
}
