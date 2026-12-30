// The first week, as a chart made of heads: on Monday two people begin, on Friday everybody is there, and the agents with them. No picture beside
// it, the crowd is the picture. Press a day to read it on a phone or to see who is new.
import { STILL, press, timeline } from '../scene.js';
import { agent, person, somebody } from '../teams/people.js';

const LINK = (href, label) => `<a href="${href}">${label}</a>`;
/** [day, how many heads, what is done, how, where to read on] */
const DAYS = [
  ['Monday', 2, 'Open the house', 'Start on Happier Cloud, or put a Home on your own server. Switch your company’s sign-in on, and test it on yourself.', LINK('/features/managed-sign-in', 'Company sign-in')],
  ['Tuesday', 5, 'Let the first ones in', 'A Team, its Groups from your directory, and the first computer agents may work on.', LINK('/features/teams', 'Teams')],
  ['Wednesday', 8, 'Agents for everybody', 'Share an account without its key, set a limit for each person, and say what always needs a yes.', LINK('/features/shared-access', 'Shared access')],
  ['Thursday', 12, 'Pack the bag', 'What new members get: projects, tools, Bots, a first task. Look at it as a member before anybody does.', LINK('/features/teams#team-setup', 'The first day')],
  ['Friday', 17, 'The first real thing', 'A small wish of a customer goes from idea to online, with everybody who has a part in it.', LINK('#journey', 'The whole way')],
];
const NAMED = ['maya', 'jonas', 'ben', 'priya', 'jules', 'ana', 'sam', 'alex'], AGENTS = ['claude', 'codex', 'opencode', 'antigravity'];
const head = (n) => (n % 3 === 2 ? agent(AGENTS[Math.floor(n / 3) % 4]) : person(NAMED[n - Math.floor((n + 1) / 3)] || somebody(n * 3)));
/** Heads in rows of three, the front row whole, whoever joins last stands behind. */
const crowd = (count, before) => Array.from({ length: count }, (_, n) => { const row = Math.floor(n / 3), left = Math.min(3, count - row * 3); return `<i style="left:${50 + ((n % 3) - (left - 1) / 2) * 29 + (row % 2) * 7 - 3.5}%;bottom:${row * 44}px;z-index:${9 - row};--d:${((n - before) * 0.05).toFixed(2)}s"${n >= before ? ' data-new' : ''}>${head(n)}</i>`; }).join('');

export const html = `<ol class="en-wk">${DAYS.map(([day, count, title, text, link], i) => `<li${i === 4 ? ' data-on' : ''}><div class="en-wk__c" aria-hidden="true">${crowd(count, i ? DAYS[i - 1][1] : 0)}</div><button type="button" aria-pressed="${i === 4}">${day}</button><h3>${title}</h3><p>${text} ${link}</p></li>`).join('')}</ol>`;

export function mount(host) {
  const el = host.querySelector('.en-wk'), days = [...el.children], buttons = days.map((d) => d.querySelector('button')); let held = false, was = -1;
  const be = (i) => { was = i; press(buttons, i); days.forEach((d, k) => d.toggleAttribute('data-on', k === i)); };
  timeline({ el, frame(t) { if (STILL || held) return; const i = (Math.floor(t + 0.75) + 1) % 7; if (i < 5 && i !== was) be(i); } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; be(i); }; });
}
