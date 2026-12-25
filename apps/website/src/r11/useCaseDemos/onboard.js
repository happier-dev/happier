// The hero of /use-cases/onboard-an-engineering-team: what an admin prepares once, beside what a new engineer finds on their
// first morning. Each prepared thing sits on the same line as what it becomes. Static, on the shared .aui sheet (engines/aui.js);
// the rules live in /r11/styles/use-cases/onboard.css (.ob-). The Team, repositories and people are the team-setup captures' own.
import { icon, mark } from '../engines/aui.js';

const PAIRS = [
  { g: icon('laptop', 18), set: 'Acme dev box', sub: '5 tools and 2 agents', at: '9:02', got: 'Installs itself', and: 'On Alex’s computer, in 8 minutes' },
  { g: mark('github', 18), set: '3 repositories', sub: 'acme/web, api, design-system', at: '9:06', got: 'Cloned and ready', and: 'The checkout Alex had is kept' },
  { g: icon('sliders', 18), set: 'Claude, on Acme’s key', sub: 'The model, and how much it may do', at: '9:10', got: 'Already picked', and: 'Alex can still change it' },
  { g: icon('workflow', 18), set: 'Crews and presets', sub: 'Release crew and 6 more, owned by the Team', at: '9:10', got: 'There to start from', and: 'With one press, in New session' },
  { g: icon('chat', 18), set: 'A first task', sub: 'Fix the flaky cart test', at: '9:11', got: 'Ready to send', and: 'Alex can edit it first' },
];
const face = (letters, name, when) => `<p class="ob-who"><i>${letters}</i><b>${name}</b><small>${when}</small></p>`;

export default {
  'onboard/first-day': `<div class="aui ob" role="img" aria-label="Mara prepares five things once: a machine setup, three repositories, session defaults, a crew with presets, and a first task. On his first morning Alex finds each of them ready, from 9:02 to 9:11.">
    <div class="ob-in" aria-hidden="true">
      <div class="ob-row ob-row--h">${face('ML', 'Mara', 'prepares it once')}<span></span>${face('AR', 'Alex', 'on his first morning')}</div>
      ${PAIRS.map((p) => `<div class="ob-row"><p class="ob-set">${p.g}<span><b>${p.set}</b><small>${p.sub}</small></span></p><span class="ob-to"></span><p class="ob-got"><time>${p.at}</time><span><b>${p.got}</b><small>${p.and}</small></span></p></div>`).join('')}
    </div>
  </div>`,
};
