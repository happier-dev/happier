// What each coding agent can do in Happier, as a plain table people search for. The bundled agent manifests own these facts:
// scripts/generate-agent-capabilities.mjs writes them down after every change, so nothing here is kept by hand.
import { NAMED_AGENTS } from '../../agentRoster';
import CAN from '../../generated/agent-capabilities.json';
import { mark } from '../markup.js';

const WHAT = [['fork', 'Fork'], ['steer', 'Steer mid-turn'], ['plan', 'Plan first'], ['back', 'Rewind the chat'], ['compact', 'Compact on request'], ['todo', 'Shows its to-do list'], ['cloud', 'Its maker’s cloud']];
/** What a manifest can't say with a yes or a no. */
const WORDS = { claude: { back: 'Files only' }, opencode: { steer: 'Version 1', back: 'Version 2' }, droid: { plan: 'As Spec' } };
const TICK = '<svg viewBox="0 0 24 24" role="img" aria-label="Yes"><path d="M6 12.500l4.200 4.200L18.500 8" fill="none" stroke="currentColor" stroke-width="2.400" stroke-linecap="round" stroke-linejoin="round"/></svg>', NO = '<i role="img" aria-label="No"></i>';
const cell = (id, k) => { const words = WORDS[id]?.[k]; return `<td data-k="${k}">${words ? `<span>${words}</span>` : CAN[id]?.[k] ? TICK : NO}</td>`; };

export const html = `<div class="can" tabindex="0" role="region" aria-label="Which agent can do what"><table><thead><tr><th scope="col">Agent</th>${WHAT.map(([k, name]) => `<th scope="col" data-k="${k}">${name}</th>`).join('')}</tr></thead>
  <tbody>${NAMED_AGENTS.map((a) => `<tr data-a="${a.id}"><th scope="row"><span>${mark(a.mark)}${a.name}</span></th>${WHAT.map(([k]) => cell(a.id, k)).join('')}</tr>`).join('')}</tbody></table></div>`;
