// The log of a shop that answers 502, as wide as the screen. Before the agent reads it, everything secret in it turns black; then it
// finds the line that matters. Press to see both sides.
import { mark } from '../markup.js';
import { STILL, press, timeline } from '../scene.js';

const s = (secret) => `<s>${secret}</s>`;
/** `key` is the line that explains the rest. */
const LINES = [
  ['10:37:58', 'GET /healthz 200 3ms'], ['10:38:02', 'POST /api/checkout 201 142ms'], ['10:38:30', `connecting to postgres://shop:${s('two-croissants-please')}@db-primary/shop`],
  ['10:38:31', 'Error: connect ECONNREFUSED 172.18.0.3:5432', 'key'], ['10:38:32', 'GET /healthz 502 30001ms', 'bad'], ['10:38:33', `retry with API_KEY=${s('rye-and-company-1987')}`],
  ['10:38:40', 'retrying database connection (attempt 4)'], ['10:38:52', `session ${s('maya-at-the-counter')} kept, cart saved`], ['10:42:02', 'GET /healthz 502 30002ms', 'bad'],
];
const VIEWS = ['What the server wrote', 'What the agent reads'], T = { cover: 0.6, found: 2.2, len: 10 };

export const html = `<div class="lo" data-v="1" data-found><ol>${LINES.map(([time, text, kind = ''], i) => `<li${kind ? ` data-k="${kind}"` : ''} style="--i:${i}"><i>${time}</i><span>${text}</span></li>`).join('')}</ol>
  <div class="lo__f"><div class="lo__k" role="group" aria-label="Whose eyes">${VIEWS.map((v, i) => `<button type="button" aria-pressed="${i === 1}">${v}</button>`).join('')}</div><p>${mark('claude')}<span>The shop can’t reach its database since deploy 43. The secrets stay on the server.</span></p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.lo'), keys = [...el.querySelectorAll('.lo__k button')]; let held = false, was = '';
  const show = (view, found) => { const now = `${view}${found}`; if (now === was) return; was = now; el.dataset.v = view; el.toggleAttribute('data-found', found); press(keys, view); };
  const scene = timeline({ el, len: T.len, still: T.found, frame(t) { if (!held) show(t < T.cover ? 0 : 1, t >= T.found || STILL); } });
  keys.forEach((key, i) => { key.onclick = () => { held = true; show(i, i === 1); scene.redraw(); }; });
}
