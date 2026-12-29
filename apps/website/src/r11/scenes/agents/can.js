// What each coding agent can do in Happier, as a plain table people search for. The bundled agent manifests own these facts; can.test.ts reads them
// back, so a cell that is no longer true fails there. A word instead of a tick says what it is limited to.
import { NAMED_AGENTS } from '../../agentRoster';
import { mark } from '../markup.js';

const WHAT = [['fork', 'Fork'], ['steer', 'Steer mid-turn'], ['plan', 'Plan first'], ['back', 'Rewind the chat'], ['cloud', 'Its maker’s cloud']];
const CAN = {
  claude: { fork: 1, steer: 1, plan: 1, back: 'Files only' }, codex: { fork: 1, steer: 1, plan: 1, back: 1, cloud: 1 }, antigravity: { fork: 1, steer: 1, plan: 1 }, opencode: { fork: 1, steer: 'Version 1', plan: 1, back: 'Version 2' }, cursor: { plan: 1, cloud: 1 },
  copilot: { fork: 1, steer: 1, plan: 1 }, grok: { fork: 1, plan: 1, back: 1 }, devin: { plan: 1, cloud: 1 }, droid: { fork: 1, plan: 'As Spec', cloud: 1 }, auggie: { fork: 1 }, qwen: { fork: 1, plan: 1, back: 1 }, kimi: { fork: 1, plan: 1 }, kiro: { fork: 1, steer: 1 }, kilo: { fork: 1, plan: 1, cloud: 1 },
  codebuddy: { plan: 1 }, fx: { fork: 1, steer: 1 }, pi: { fork: 1, steer: 1, back: 1 }, ohmypi: { fork: 1, steer: 1, plan: 1 }, muse: { fork: 1, steer: 1 },
};
const TICK = '<svg viewBox="0 0 24 24" role="img" aria-label="Yes"><path d="M6 12.500l4.200 4.200L18.500 8" fill="none" stroke="currentColor" stroke-width="2.400" stroke-linecap="round" stroke-linejoin="round"/></svg>', NO = '<i role="img" aria-label="No"></i>';
const cell = (id, k) => { const v = CAN[id][k]; return `<td data-k="${k}">${v === 1 ? TICK : v ? `<span>${v}</span>` : NO}</td>`; };

export const html = `<div class="can" tabindex="0" role="region" aria-label="Which agent can do what"><table><thead><tr><th scope="col">Agent</th>${WHAT.map(([k, name]) => `<th scope="col" data-k="${k}">${name}</th>`).join('')}</tr></thead>
  <tbody>${NAMED_AGENTS.map((a) => `<tr data-a="${a.id}"><th scope="row"><span>${mark(a.mark)}${a.name}</span></th>${WHAT.map(([k]) => cell(a.id, k)).join('')}</tr>`).join('')}</tbody></table></div>`;
