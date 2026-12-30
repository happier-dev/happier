// The wallet you already carry: every subscription, gateway, API key and local model is a card in it. Take one out, and the session
// runs through it.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, press, timeline } from '../scene.js';

const PLUG = '<i class="mk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/></svg></i>';
/** `hue` and `on` are the card's own colours, `meta` what it brings. */
const CARDS = [
  { id: 'claude', name: 'Claude', kind: 'Subscription', meta: 'Personal and team plans', hue: '#c9552b', on: '#fff' },
  { id: 'openai', name: 'ChatGPT / Codex', kind: 'Subscription', meta: 'Account pools and auto-rotation', hue: '#efeae0', on: '#1d1a16' },
  { id: 'vercel', name: 'Vercel AI Gateway', kind: 'Gateway', meta: 'Unified routing and spend visibility', hue: '#1b1b1d', on: '#fff' },
  { id: 'openrouter', name: 'OpenRouter', kind: 'Gateway', meta: '300+ hosted models, one key', hue: '#5a62d6', on: '#fff' },
  { id: 'cliproxyapi', name: 'CLIProxyAPI', kind: 'Gateway', meta: 'Local proxy and custom endpoints', hue: '#e0a92f', on: '#241a04' },
  { id: 'deepseek', name: 'DeepSeek', kind: 'Direct API', meta: 'With your own key', hue: '#2f57c9', on: '#fff' },
  { id: 'grok', name: 'xAI / Grok', kind: 'Direct API', meta: 'With your own key', hue: '#3b3a3c', on: '#fff' },
  { id: 'minimax', name: 'MiniMax', kind: 'Direct API', meta: 'With your own key', hue: '#c23a5e', on: '#fff' },
  { id: 'zai', name: 'Z.AI', kind: 'Direct API', meta: 'With your own key', hue: '#1f6f68', on: '#fff' },
  { id: '', name: 'OpenAI-compatible', kind: 'Direct API', meta: 'Any custom base URL', hue: '#d7cdb9', on: '#241f17' },
  { id: 'ollama', name: 'Ollama', kind: 'Local model', meta: 'Private models on your hardware', hue: '#f7f5f0', on: '#1b1815' },
  { id: 'lmstudio', name: 'LM Studio', kind: 'Local model', meta: 'Local desktop inference', hue: '#6c49c4', on: '#fff' },
];
const FIRST = 1, EVERY = 3.4, says = (c) => `<b>This session runs through ${c.name}</b>${c.meta}`;

export const html = `<div class="wlt"><div class="wlt__c" role="group" aria-label="What a session runs through">${CARDS.map((c, i) => `<button type="button" style="--i:${i};--hue:${c.hue};--on:${c.on}" aria-pressed="${i === FIRST}">${c.id ? mark(c.id) : PLUG}<b>${c.name}</b><span>${c.kind}</span></button>`).join('')}</div>
  <div class="wlt__p"><p class="ed-reserve"><span aria-live="polite">${says(CARDS[FIRST])}</span>${reserveHTML(CARDS.map(says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.wlt'), cards = [...el.querySelectorAll('button')], text = el.querySelector('.wlt__p span'); let on = FIRST, held = STILL, since = EVERY - 0.5;
  const take = (i) => { on = i; since = 0; press(cards, i); text.innerHTML = says(CARDS[i]); };
  cards.forEach((b, i) => { b.onclick = () => { held = true; take(i); }; });
  // It takes the cards out by itself, a few apart, so every kind has its turn.
  return timeline({ el, frame(_, dt) { since += dt; if (!held && since > EVERY) take((on + 5) % CARDS.length); } });
}
