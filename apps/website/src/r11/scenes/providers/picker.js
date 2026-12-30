// The moment in the app: the model picker over the composer, with your favorites in it. Command and a number, and the agent, the model, the
// effort and who pays change together. The keys under it are real buttons, and so are the ones you have.
import { composer, icon, mark } from '../../engines/aui.js';
import { STILL, timeline } from '../scene.js';

const AGENTS = [['claude', 'Claude'], ['codex', 'Codex'], ['opencode', 'OpenCode'], ['antigravity', 'Antigravity'], ['copilot', 'Copilot'], ['cursor', 'Cursor']], EFFORT = ['Low', 'Medium', 'High', 'XHigh', 'Max'];
const STARS = [
  { by: 0, model: 'Opus 5.5', via: 'Claude · Work pool', effort: 2 }, { by: 0, model: 'Sonnet 5.5', via: 'OpenRouter — Work', effort: 1 }, { by: 1, model: 'gpt-6', via: 'ChatGPT · Work pool', effort: 3 },
  { by: 2, model: 'DeepSeek V4 Pro', via: 'DeepSeek', effort: 2 }, { by: 2, model: 'qwen2.5-coder', via: 'Ollama · mac-studio', effort: 0 },
];
const chips = (s) => composer({ placeholder: 'Message this session…', chips: [{ g: `m:${AGENTS[s.by][0]}`, label: `<b>${s.model}</b>`, attrs: 'data-hot' }, { g: 'steer', label: `Runs through ${s.via}` }] });
export const html = `<div class="mp-k"><div class="aui mp-k__w"><div class="mp-k__m"><ul>${AGENTS.map(([id, name], i) => `<li${i ? '' : ' data-on'}>${mark(id, 17)}<span>${name}</span></li>`).join('')}</ul>
    <div class="mp-k__r"><p class="mp-k__q">${icon('search', 15)}Search models…</p><p class="mp-k__f">Favorites</p><ol>${STARS.map((s, i) => `<li${i ? '' : ' data-on'}><b>${s.model}</b><small>via ${s.via}</small>${icon('check', 16)}</li>`).join('')}</ol>
      <p class="mp-k__e"><span>Thinking</span>${EFFORT.map((e, i) => `<i${i === 2 ? ' data-on' : ''}>${e}</i>`).join('')}</p></div></div>
    <div class="mp-k__c">${STARS.map((s, i) => `<div${i ? '' : ' data-on'}>${chips(s)}</div>`).join('')}</div></div>
  <div class="mp-k__k" role="group" aria-label="Choose a favorite"><kbd>⌘</kbd>${STARS.map((s, i) => `<button type="button" aria-pressed="${!i}" aria-label="${s.model} via ${s.via}">${i + 1}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.mp-k'), keys = [...el.querySelectorAll('button')], lists = [el.querySelectorAll('.mp-k__r li'), el.querySelectorAll('.mp-k__c > div')], agents = el.querySelectorAll('.mp-k__m > ul li'), efforts = el.querySelectorAll('.mp-k__e i'), cmd = el.querySelector('kbd');
  let at = 0, wait = 0.4;
  const mine = (list, i) => list.forEach((n, j) => n.toggleAttribute('data-on', j === i));
  const go = (i) => { at = i; lists.forEach((l) => mine(l, i)); mine(agents, STARS[i].by); mine(efforts, STARS[i].effort); keys.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i))); for (const b of [keys[i], cmd]) { delete b.dataset.hit; void b.offsetWidth; b.dataset.hit = ''; } };
  keys.forEach((b, i) => { b.onclick = () => { go(i); wait = 9; }; });
  timeline({ el, frame(_, dt) { if (STILL) return; wait -= dt; if (wait < 0) { go((at + 1) % STARS.length); wait = 2.2; } } });
}
