// "Take a jumper." "It's thirty degrees!" A garden party at noon and the same one after sunset. A lock that is good enough for the computers of today meets
// other ones one day, so the jumper goes along while it still looks silly.
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { AGENTS, agent, each, el, guy, put, says, show, stage } from './parts.js';

const G = 300, LAMP = (x, y, i) => `<g><path d="M${x} ${y}v14" stroke="#23222a" stroke-width="2"/><circle cx="${x}" cy="${y + 24}" r="12" fill="${['#f0c24b', '#e2513f', '#4a7fd6', '#3f9b74'][i % 4]}" class="wy-lan"/></g>`;
const BACK = `<path d="M-1200 0h2400v${G}h-2400z" class="wy-sky2"/>${each(46, (i) => `<circle cx="${-1180 + ((i * 397) % 2360)}" cy="${12 + ((i * 83) % 150)}" r="${1.2 + (i % 3) * 0.5}" fill="#fff" class="wy-star"/>`)}<circle class="wy-sun" r="42" fill="#ffd257"/><circle cx="430" cy="82" r="28" fill="#f3efe2" class="wy-star"/><path d="M-1200 ${G - 24}q160-60 340-10t400-26 420 20 420-24 420 24 400-6V460h-2400z" class="wy-hedge"/><path d="M-1200 ${G}h2400v140h-2400z" class="wy-g"/><path d="M-1200 70${each(8, () => 'q150 60 300 0')}" fill="none" stroke="#23222a" stroke-width="2.500" opacity=".6"/>${each(32, (i) => { const u = ((i % 4) + 0.5) / 4; return LAMP(-1200 + (Math.floor(i / 4) + u) * 300, 68 + 4 * 30 * u * (1 - u), i); })}<g transform="translate(-330 ${G + 24})"><path d="M-70-54H70v8H-70z" fill="#fffaf0"/><path d="M-58-46v50M58-46v50" stroke="#8a5a34" stroke-width="7"/><path d="M-44-76h26l-3 22h-20zM14-72q20-14 40 0l-4 18H18z" fill="#e2513f"/></g>`;
const WHO = [['jules', -190], ['codex', -560], ['ana', -460], ['antigravity', 260], ['sam', 370], ['opencode', 480], ['priya', 590], ['cursor', -680], ['ben', 720], ['kimi', -800]];
const isPerson = { jules: 1, ana: 1, sam: 1, priya: 1, ben: 1 };
/** A thick jumper over her orange one, with a roll neck. */
const JUMPER = '<svg viewBox="0 0 120 240"><path d="M34 82q10-6 26-6t26 6q12 4 14 18l8 52-18 5-4-30v34H34v-34l-4 30-18-5 8-52q2-14 14-18z" fill="#3f9b74"/><path d="M44 72h32v14H44z" fill="#fffaf0"/><path d="M34 108h52v7H34zM34 124h52v7H34z" fill="#fffaf0"/><path d="M34 152h52v9H34z" fill="#2f7a5a"/></svg>';

export const html = `<div class="wy wy-eve">${stage(400, BACK, `${WHO.map(([id, x], i) => el('wy-eve__g', x, G + 40 + (i % 3) * 16, isPerson[id] ? guy(id) : agent(id, { hat: '' }), isPerson[id] ? 84 : 78)).join('')}<div class="wy-e wy-eve__m" style="--x:0px;--y:${G + 66}px;--w:98px">${guy('maya')}<i>${JUMPER}</i></div>${el('wy-eve__c', 116, G + 60, agent('claude', { up: true, hat: '' }), 84)}${says('wy-eve__a', 116, G - 80, 'Take a jumper.')}${says('wy-eve__b', -60, G - 108, 'It’s thirty degrees!')}<p class="wy-e wy-eve__t" style="--x:0px;--y:46px">30°</p>`)}
  <div class="wy-keys" role="group" aria-label="What time it is"><button type="button" aria-pressed="false">Noon</button><button type="button" aria-pressed="true">Later</button></div><p class="wy-say" aria-live="polite">Later came. One of them isn’t cold.</p></div>`;
export function mount(host) {
  const root = host.querySelector('.wy-eve'), folk = [...root.querySelectorAll('.wy-eve__g')], maya = root.querySelector('.wy-eve__m'), sun = root.querySelector('.wy-sun'), a = root.querySelector('.wy-eve__a'), b = root.querySelector('.wy-eve__b'), temp = root.querySelector('.wy-eve__t'), line = root.querySelector('.wy-say'), keys = [...root.querySelectorAll('.wy-keys button')];
  let k = STILL ? 1 : 0, want = STILL ? 1 : 0, t0 = 0, now = 0, held = false;
  const frame = (t, dt = 0) => {
    now = t; const u = t - t0; if (!held && !STILL) { if (!want && u > 1.9) { want = 1; t0 = t; } else if (want && u > 6.5) { want = 0; t0 = t; } }
    k = clamp(k + (want ? 1 : -1) * dt / 1.6); if (STILL) k = want; const e = ease(k); press(keys, want); root.style.setProperty('--n', e.toFixed(3)); sun.setAttribute('transform', `translate(${lerp(-230, -480, e).toFixed(0)} ${lerp(70, G + 60, e).toFixed(0)})`);
    folk.forEach((n, i) => { const [, x] = WHO[i], y = G + 40 + (i % 3) * 16, cold = clamp((e - 0.7) * 4); put(n, x + cold * Math.sin(t * 46 + i * 2) * 1.6, y - (1 - cold) * Math.abs(Math.sin(t * 4 + i)) * 7, { r: (1 - cold) * Math.sin(t * 4 + i) * 3 }); });
    maya.lastElementChild.style.opacity = clamp((e - 0.45) * 5); put(maya, 0, G + 66, {}); set(temp, `${Math.round(lerp(30, 6, e))}°`);
    set(a, e > 0.8 ? 'Told you.' : 'Take a jumper.'); set(b, e > 0.8 ? 'Lovely evening!' : 'It’s thirty degrees!'); show(b, (e < 0.15 && u > 0.5) || e > 0.8 ? 1 : 0); show(a, e < 0.15 || (e > 0.8 && u > 3) ? 1 : 0);
    set(line, want ? (e > 0.8 ? 'Later came. One of them isn’t cold.' : 'The sun goes down.') : 'Noon. A jumper looks silly.');
  };
  keys.forEach((n, i) => { n.onclick = () => { held = true; want = i; t0 = now; frame(now); }; }); timeline({ el: root, frame });
}
