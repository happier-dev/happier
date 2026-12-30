// "It's me!" Bzzz. You let them in from the fifth floor, and the key stays on its hook. Your team can use your models, deploys and databases the same way.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { agent, each, el, guy, says, show, stage } from './parts.js';

const FLOOR = 412, W = 118;
/** A house of four windows a floor; the door is in the middle, and your window is the one above it on the left. */
const win = (x, y, on, inner = '') => `<g transform="translate(${x} ${y})"><path d="M-38-50h76v84h-76z" fill="#fffaf0"/><path d="M-31-43h62v70h-62z" class="${on ? 'wy-lit' : 'wy-dim'}"/>${inner}<path d="M-46 34h92v8h-92z" fill="#fffaf0"/></g>`;
const HOUSE = `<path d="M-300 36h600v${FLOOR - 36}h-600z" class="wy-hs"/><path d="M-316 36h632v12h-632z" fill="#fffaf0" opacity=".85"/>${[-218, -74, 74, 218].map((x, i) => win(x, 118, i !== 3)).join('')}${[-218, 218].map((x) => win(x, 232, x < 0)).join('')}<path d="M-62 ${FLOOR}V292q0-34 62-34t62 34v${FLOOR - 292}z" fill="#fffaf0"/><path d="M-50 ${FLOOR}V296q0-26 50-26t50 26v${FLOOR - 296}z" class="wy-lit"/><g class="wy-dr"><path d="M-50 ${FLOOR}V296q0-26 50-26t50 26v${FLOOR - 296}z" fill="#3f6b8f"/><path d="M-36 310h30v82h-30zM6 310h30v82H6z" fill="#345a79"/><circle cx="36" cy="352" r="5" fill="#f0c24b"/></g><g class="wy-pnl"><path d="M86 300h40v64h-40z" fill="#c9a86a"/>${[312, 328, 344].map((y) => `<path d="M92 ${y}h16v7h-16z" fill="#fffaf0"/><circle cx="117" cy="${y + 3.500}" r="4" fill="${y === 328 ? '#e2513f' : '#fffaf0'}"/>`).join('')}</g>`;
const NEXT = (x, c, h) => `<path d="M${x} ${h}h296v${FLOOR - h}h-296z" fill="${c}"/>${each(6, (i) => `<path d="M${x + 38 + (i % 3) * 84} ${h + 40 + Math.floor(i / 3) * 120}h52v70h-52z" class="${(i * 5 + h) % 3 ? 'wy-dim' : 'wy-lit'}"/>`)}`;
const KEY = '<svg viewBox="0 0 60 90" width="60" height="90"><path d="M30 0v12" stroke="#6b6a75" stroke-width="5" stroke-linecap="round"/><circle cx="30" cy="28" r="14" fill="none" stroke="#f0c24b" stroke-width="7"/><path d="M30 42v38M30 66h13M30 78h10" stroke="#f0c24b" stroke-width="7" stroke-linecap="round"/></svg>';
const WHO = [['jules', 'It’s me!', 'the models'], ['codex', 'Me, too!', 'a preview'], ['priya', 'Me again!', 'the database'], ['opencode', 'Delivery!', 'Production']];
const isPerson = { jules: 1, priya: 1 };

export const html = `<div class="wy wy-door5">${stage(470, `${NEXT(-1196, '#c9764f', 60)}${NEXT(-900, '#5d8f5a', 24)}${NEXT(-604, '#8d6bd1', 90)}${NEXT(308, '#d99a3a', 50)}${NEXT(604, '#4f7fae', 96)}${NEXT(900, '#c05f8a', 30)}${HOUSE}<path d="M-1200 ${FLOOR}h2400v60h-2400z" class="wy-g"/>`, `<div class="wy-e wy-door5__w" style="--x:-74px;--y:152px;--w:62px">${guy('maya')}</div>${el('wy-door5__k', 74, 144, KEY, 40)}${WHO.map(([id], i) => el('wy-door5__g', -200 - i * 100, FLOOR + 22, isPerson[id] ? guy(id) : agent(id), isPerson[id] ? 80 : 76)).join('')}${says('wy-door5__a', 0, 0, WHO[0][1])}${says('wy-door5__b', -74, 82, 'Come up!')}`)}
  <button type="button" class="wy-go">Bzzz</button><p class="wy-say" aria-live="polite">Four are in, and the key never left its hook.</p></div>`;
const EACH = 2.3;
export function mount(host) {
  const root = host.querySelector('.wy-door5'), folk = [...root.querySelectorAll('.wy-door5__g')], door = root.querySelector('.wy-dr'), a = root.querySelector('.wy-door5__a'), b = root.querySelector('.wy-door5__b'), line = root.querySelector('.wy-say'), go = root.querySelector('.wy-go'), key = root.querySelector('.wy-door5__k');
  let t0 = 0, now = 0, n = 0;
  const at = (k) => (k <= 0 ? [-150, FLOOR + 22] : [-150 - k * 98, FLOOR + 22]);
  const frame = (t) => {
    now = t; let u = STILL ? 1.1 : t - t0; if (u > EACH) { n = (n + 1) % WHO.length; t0 = t; u = 0; }
    const open = clamp((u - 0.75) * 5) * (1 - clamp((u - 2) * 5)), step = clamp((u - 0.95) / 0.8); door.style.transform = `scaleX(${(1 - open * 0.84).toFixed(3)})`;
    folk.forEach((g, i) => { const k = (i - n + WHO.length) % WHO.length, [x, y] = at(k), move = k ? ease(step) : 0; let px = x + move * 98, py = y - (k && step > 0 && step < 1 ? Math.abs(Math.sin(step * 9)) * 6 : 0), s = 1, o = 1; if (!k) { px = lerp(-150, 0, ease(step)); py = lerp(y, FLOOR - 2, ease(step)) - Math.abs(Math.sin(step * 9)) * 6 * (step < 1 ? 1 : 0); s = lerp(1, 0.9, step); o = 1 - clamp((u - 1.75) * 5); } g.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, -100%) scale(${s.toFixed(3)})`; g.style.opacity = k === WHO.length - 1 && u < 0.3 && n ? u / 0.3 : o; g.style.zIndex = k ? 5 : 6; });
    set(a, WHO[n][1]); a.style.transform = `translate(-150px, ${FLOOR - 146 + (isPerson[WHO[n][0]] ? -10 : 18)}px) translate(-50%, -100%)`; show(a, u < 0.95 ? 1 : 0); show(b, u > 0.6 && u < 1.9 ? 1 : 0); key.style.transform = `translate(74px, 144px) translate(-50%, -100%) rotate(${(Math.exp(-u * 1.4) * Math.sin(u * 14) * 7).toFixed(1)}deg)`;
    set(line, u < 0.75 ? 'Somebody rings.' : `They use ${WHO[n][2]}. The key stays put.`);
  };
  go.onclick = () => { if (now - t0 > 0.75) n = (n + 1) % WHO.length; t0 = now - 0.7; frame(now); }; timeline({ el: root, frame });
}
