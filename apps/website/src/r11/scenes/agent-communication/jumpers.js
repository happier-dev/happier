// Forty of them pulled a jumper over their heads and got stuck, all with the same question. Answer one after the other, or say one sentence.
import { STILL, hash, press, timeline } from '../scene.js';
import { figure, keys, line, move, n, on, says, stage, tell } from './parts.js';

const H = 700, IDS = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'copilot', 'gemini', 'qwen', 'kimi'], WOOL = [['#c4473a', '#f6e6cf'], ['#2f6f63', '#f2c14e'], ['#e0a03a', '#fff3d9'], ['#4a63a8', '#e9eefb'], ['#8a4f86', '#f3d7ea'], ['#dcd2bd', '#b8432f'], ['#3f8aa0', '#f7efe0']];
/** Three rows: [how many, feet, size, how far the row is shifted]. The front row leaves its middle to Maya. */
const ROWS = [[15, 372, 0.72, 0], [14, 498, 0.88, 0], [11, 640, 1.06, 0]];
const PLACES = ROWS.flatMap(([many, y, s], r) => Array.from({ length: many }, (_, i) => { const k = r === 2 ? (i < 5 ? i - 5.6 : i - 4.4) : i - (many - 1) / 2; return { x: k * [138, 150, 158][r], y, s, id: IDS[(i * 4 + r * 2) % 9], wool: WOOL[(i * 3 + r * 2) % 7], art: (i + r) % 4, i }; }));
const pattern = (a, c, top) => (a === 0 ? `<path d="M-38 ${top + 24}h76v9h-76zM-38 ${top + 44}h76v9h-76z" fill="${c}"/>` : a === 1 ? `<path d="M0 ${top + 14}l17 22h-10l15 20h-44l15-20h-10z" fill="${c}"/>` : a === 2 ? `<path d="M-38 ${top + 38}l12-14 13 14 13-14 13 14 13-14 12 14v9l-12-14-13 14-13-14-13 14-13-14-12 14z" fill="${c}"/>` : `<g fill="${c}">${[-24, 0, 24].map((x, k) => `<circle cx="${x}" cy="${top + 26 + (k % 2) * 18}" r="6"/>`).join('')}</g>`);
const one = ({ x, y, s, id, wool: [c, d], art, i }) => `<g class="jp-one" transform="translate(${n(x)} ${y}) scale(${s})"><g class="jp-in"><g class="jp-body">${figure(id)}</g>
  <g class="jp-stuck"><path d="M-30-82C-50-92-82-140-70-176q3-11 14-9c10 24 18 34 26 40 0-20 12-34 30-34s30 14 30 34c8-6 16-16 26-40q11-2 14 9c12 36-20 84-40 94v46h-60z" fill="${c}"/>${pattern(art, d, -96)}<path d="M-18-178q18-12 36 0l-4 12h-28z" fill="${d}"/><path d="M-62-186l-8-18M62-186l8-18" stroke="#2c2f45" stroke-width="13" stroke-linecap="round"/><path d="M-6-120l12 4M-12-108l22 6" stroke="#000" stroke-opacity=".14" stroke-width="5" stroke-linecap="round"/></g>
  <g class="jp-out"><path d="M-37-74q0-16 16-16h42q16 0 16 16v42h-74z" fill="${c}"/>${pattern(art, d, -88)}<path d="M-32-76q-18 10-15 ${28 + (i % 2) * 8}M32-76q18 10 15 ${28 + (i % 3) * 6}" fill="none" stroke="${c}" stroke-width="16" stroke-linecap="round"/><path d="M-13-92h26v8q-13 8-26 0z" fill="${d}"/></g></g></g>`;

const ONE = '<b>The same answer, forty times.</b> Very nice of you. Your coffee’s getting cold.', ALL = '<b>One sentence, forty answers.</b> Each of them gets the one to its own question, and carries on.';
export const html = `<div class="jp">${stage('jp__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g fill="var(--peg)"><path d="M-1000 96h2000v16h-2000z"/>${Array.from({ length: 20 }, (_, i) => `<path d="M${-960 + i * 101} 104v30a9 9 0 0 0 18 0v-6h-8v4h-2v-28z"/>`).join('')}</g><path d="M-1000 330h2000v${H - 330}h-2000z" fill="var(--floor)"/><path d="M-1000 330h2000v8h-2000z" fill="#000" opacity=".12"/>
    ${PLACES.map(one).join('')}<g class="jp-maya" transform="translate(0 ${H + 24}) scale(1.14)">${figure('maya')}<path d="M26-128q24 22 30-8M-26-128q-14 26-4 46" fill="none" stroke="#e8a13a" stroke-width="15" stroke-linecap="round"/><path d="M50-150h26v26q-13 9-26 0z" fill="#fff"/><path d="M75-144q14 0 12 10t-13 6" fill="none" stroke="#fff" stroke-width="5"/></g>`,
  `${[[-300, 300], [-120, 226], [60, 232], [330, 332]].map(([x, y], i) => says(['Which way round?', 'Mmpf?', 'Which is the front?', 'Front?'][i], x, y, `jp-q${i === 0 ? ' ac-r' : ''}`)).join('')}${says('The label goes at the back!', 6, 446, 'jp-say')}`)}
  ${keys('How you answer', ['One by one', 'Say it once'], 1)}${line([ALL, ONE])}</div>`;

export function mount(host) {
  const el = host.querySelector('.jp'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), all = g('.jp-one'), ins = g('.jp-in'), qs = g('.jp-q'), say = el.querySelector('.jp-say');
  // From the middle of the front row outwards, as the sentence is heard.
  const wave = PLACES.map((p) => 0.1 + Math.hypot(p.x, (p.y - 640) * 1.5) / 1500), order = [25 + 4, 25 + 5, 15 + 6, 15 + 7, 7, 25 + 3];
  let at = STILL ? 1 : -1, since = 0, held = false, scene;
  const put = (i, by) => { at = i; since = 0; if (by) held = true; press(ks, Math.max(0, i)); tell(text, i === 1 ? ALL : ONE, held); draw(); if (STILL) scene?.redraw(); };
  function draw() { all.forEach((o, i) => on(o, 'data-out', at === 1 ? held || STILL || since > wave[i] : at === 0 && order.indexOf(i) >= 0 && since > order.indexOf(i) * 0.7 - (held ? 0.7 : 0))); }
  ks.forEach((k, i) => { k.onclick = () => { put(i, true); }; }); put(at);
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > (at === 1 ? 4.4 : at === 0 ? 3.2 : 0.9)) put(at === 1 ? -1 : at + 1);
    if (!STILL) draw();
    ins.forEach((o, i) => { const out = all[i].hasAttribute('data-out'), w = STILL ? 0 : Math.sin(t * 7 + hash(i) * 9); move(o, out ? `translate(0 ${n(at === 1 && !STILL ? -Math.abs(Math.sin(Math.min(Math.PI, Math.max(0, since - wave[i]) * 7))) * 16 : 0)})` : `rotate(${n(w * 4)})`); });
    qs.forEach((p, i) => on(p, 'data-on', at < 1 && (STILL || since > i * 0.14))); on(say, 'data-on', at >= 0);
  } });
}
