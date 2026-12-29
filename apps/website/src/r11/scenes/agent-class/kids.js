// The coding agents as one kindergarten group: small, in boots, and every child has its maker's logo for a face. The agents pages draw them from
// here, so Kimi is the same Kimi on the walking rope, at the party and in its own guide.
import { MARKS } from '../../engines/marks-r11.js';
import { sign } from '../teams/people.js';

export const HUES = {
  claude: '#dd7b56', codex: '#7886a0', antigravity: '#6377ea', opencode: '#b98f36', cursor: '#3f9b8c', copilot: '#8a63c9', grok: '#626876', devin: '#3f68cf', droid: '#c8552f', kiro: '#7a5bd0', qwen: '#6a55d8', kimi: '#3c78c2', kilo: '#b07f14',
  auggie: '#4b8f5b', pi: '#b0527f', ohmypi: '#cc6286', codebuddy: '#2f949a', muse: '#bf5747', fx: '#76833a', 'custom-acp': '#b08a55', coderabbit: '#d96b35', deepsec: '#3f6f8f', roborev: '#8b6b4f', clawpatch: '#b8504a',
};
/** What they wear on their heads, by turns. */
const HATS = [
  '', '<path d="M17 27C20 2 80 2 83 27z" fill="#f0c24b"/><path d="M13 24h74q6 0 6 6H7q0-6 6-6z" fill="#d9a52c"/>', '<path d="M18 26C22-2 78-2 82 26z" fill="#e2574c"/><rect x="14" y="21" width="72" height="11" rx="5.500" fill="#fff4e2"/><circle cx="50" cy="2" r="8" fill="#fff4e2"/>',
  '<path d="M44 9C30-4 20 6 30 15zM56 9C70-4 80 6 70 15z" fill="#f0c24b"/><circle cx="50" cy="11" r="6" fill="#d9a52c"/>', '', '<path d="M18 25C22 0 78 0 82 25z" fill="#4f9bd0"/><path d="M60 22h38q0 8-10 8H60z" fill="#3a7fb0"/>',
];
const order = Object.keys(HUES);
/** The review engines have no place in the shared sprite of logos, so theirs is drawn in. */
const REVIEWERS = ['coderabbit', 'deepsec', 'roborev', 'clawpatch'];
const logo = (id) => (REVIEWERS.includes(id) ? `<svg x="36" y="31" width="28" height="28" viewBox="${MARKS[id].viewBox}" fill="#fff" color="#fff">${MARKS[id].markup}</svg>` : sign(id, 36, 31, 28, '#fff'));
export const hueOf = (id) => HUES[id] || '#8b8175';

/** A child, 100 wide and 146 tall. `up`: it holds the right hand up; otherwise that hand is at the rope, at 86, 98. */
export function kid(agent, { up = false, hat } = {}) {
  const c = hueOf(agent.id), n = Math.max(0, order.indexOf(agent.id)), wears = hat ?? HATS[n % HATS.length];
  return `<svg class="kd" viewBox="0 0 100 146" aria-hidden="true"><g class="kd__l"><path d="M40 112v20" stroke="#39404f" stroke-width="13" stroke-linecap="round"/><path d="M31 146v-9q0-7 8-7h9v16z" fill="${n % 2 ? '#e0b02e' : '#c9443a'}"/></g><g class="kd__r"><path d="M60 112v20" stroke="#39404f" stroke-width="13" stroke-linecap="round"/><path d="M52 146v-16h9q8 0 8 7v9z" fill="${n % 2 ? '#e0b02e' : '#c9443a'}"/></g>
    <path d="M22 84q-13 12-9 27" fill="none" stroke="${c}" stroke-width="11" stroke-linecap="round"/><path d="${up ? 'M77 86q17-8 15-28' : 'M77 84q12 4 9 14'}" fill="none" stroke="${c}" stroke-width="11" stroke-linecap="round"/><path d="M24 122V86q0-16 16-16h20q16 0 16 16v36z" fill="${c}"/><path d="M36 72v26M64 72v26" stroke="#fff" stroke-opacity=".5" stroke-width="6" stroke-linecap="round"/>
    <rect x="12" y="12" width="76" height="64" rx="30" fill="${c}"/><rect x="20" y="22" width="60" height="46" rx="22" fill="#14161b"/>${logo(agent.mark)}${wears}</svg>`;
}
/** Names as people say them, short enough to stand under a child. */
export const short = (name) => name.replace('GitHub ', '').replace('Factory ', '').replace('CodeBuddy Code', 'CodeBuddy');
