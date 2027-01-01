// 116 puzzles, one square each, and a reviewer that walks along them (arXiv 2607.21656, Table 3 and section 4.3; exact counts for both orders). When Claude
// looks over what Codex wrote, 26 broken ones are repaired and 5 good ones broken. The other way round, 3 are repaired and 13 broken. A second pair of eyes
// helps when the first needed it. Both are named as they are in the study: what counts is who is ahead on these puzzles, not who made it.
import { mark } from '../markup.js';
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { keys, line, on, tell } from '../agent-communication/parts.js';

const N = 116;
/** [who writes, who reviews, solved before, repaired, broken, what it says] */
const WAYS = [
  ['codex', 'claude', 83, 26, 5, '<b>Claude looks over what Codex wrote: 72% become 90%.</b> 26 repaired, 5 broken.'],
  ['claude', 'codex', 106, 3, 13, '<b>Codex looks over what Claude wrote: 91% become 83%.</b> 3 repaired, and 13 that were fine are broken.'],
];
const NAME = { codex: 'Codex', claude: 'Claude Code' };
/** For each way: every square's state before and after. The places are made up, the counts are the study's. */
const boards = WAYS.map(([, , good, fixed, broke], w) => { const order = Array.from({ length: N }, (_, i) => i).sort((a, b) => hash(a, w + 3) - hash(b, w + 3)), at = Array(N); order.forEach((cell, r) => { at[cell] = r < broke ? ['ok', 'broke'] : r < good ? ['ok', 'ok'] : r < good + fixed ? ['no', 'fixed'] : ['no', 'no']; }); return at; });

export const html = `<div class="pz"><div class="pz-top"><div class="pz-who"><p class="pz-w">${Object.keys(NAME).map((id) => `<span data-w="${id}">${mark(id)}<span><small>Writes</small>${NAME[id]}</span></span>`).join('')}</p><p class="pz-r">${Object.keys(NAME).map((id) => `<span data-r="${id}">${mark(id)}<span><small>Reviews</small>${NAME[id]}</span></span>`).join('')}</p></div><p class="pz-n"><b>104</b><span>of ${N} puzzles solved</span></p></div>
  <div class="pz-g" aria-hidden="true">${boards[0].map(([, after]) => `<i data-s="${after}"></i>`).join('')}</div>
  <ul class="pz-k"><li><i data-s="ok"></i>Solved</li><li><i data-s="fixed"></i>Repaired by the reviewer</li><li><i data-s="broke"></i>Broken by the reviewer</li><li><i data-s="no"></i>Not solved</li></ul>
  ${keys('Who reviews whom', ['Claude reviews Codex', 'Codex reviews Claude'], 0)}${line(WAYS.map((w) => w[5]), 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.pz'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), cells = g('.pz-g i'), number = el.querySelector('.pz-n b');
  let way = 0, since = STILL ? 9 : 0, held = false, scene;
  const put = (i, by) => { way = i; since = STILL ? 9 : 0; if (by) held = true; press(ks, i); tell(text, WAYS[i][5], held); g('[data-w]').forEach((x) => on(x, 'data-on', x.dataset.w === WAYS[i][0])); g('[data-r]').forEach((x) => on(x, 'data-on', x.dataset.r === WAYS[i][1])); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0);
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > 8.5) put(1 - way);
    const upTo = clamp((since - 0.5) / 2.6) * N; let solved = 0;
    cells.forEach((c, i) => { const [before, after] = boards[way][i], s = i < upTo ? after : before; if (s === 'ok' || s === 'fixed') solved += 1; if (c.dataset.s !== s) c.dataset.s = s; on(c, 'data-at', i < upTo && i >= upTo - 1.4 && upTo < N); });
    if (number.at !== solved) { number.at = solved; number.textContent = solved; }
  } });
}
