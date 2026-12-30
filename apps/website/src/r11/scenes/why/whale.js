// Whale watching. Everybody stares at the empty sea, and the moment they look away the whale jumps. With a bell on it they play cards, the bell rings,
// and all of them see it. That is an alert on anything you would otherwise have to look at all day.
import { STILL, clamp, lerp, press, set, timeline } from '../scene.js';
import { agent, each, el, guy, says, show, stage } from './parts.js';

const SEA = 214;
const wave = (y, cls, n, a) => `<path d="M-1260 ${y}${each(n, () => `q${2520 / n / 4}-${a} ${2520 / n / 2} 0t${2520 / n / 2} 0`)}V460h-2520z" class="${cls}"/>`;
const BOAT = '<svg viewBox="0 0 560 250" width="560" height="250"><path d="M250 0h10v96h-10z" fill="#8a5a34"/><g class="wy-bellw"><path d="M240 34q2-22 15-22t15 22l5 7h-40z" fill="#f0c24b"/><circle cx="255" cy="45" r="5" fill="#8a5a34"/></g><path d="M0 128h560l-46 86q-8 14-26 14H70q-18 0-26-14z" fill="#e2513f"/><path d="M0 128h560l-8 15H8z" fill="#fffaf0"/><path d="M36 186h488l-10 18H46z" fill="#b93b2c"/><circle cx="120" cy="166" r="10" fill="#fffaf0"/><circle cx="280" cy="166" r="10" fill="#fffaf0"/><circle cx="440" cy="166" r="10" fill="#fffaf0"/></svg>';
const WHALE = '<svg viewBox="0 0 260 210" width="260" height="210"><path d="M20 200Q6 70 96 26q74-30 126 34 30 44 14 140z" fill="#3a5d86"/><path d="M20 200q-6-60 22-104 60 36 84 104z" fill="#dfeaf0"/><path d="M46 128q36 26 46 72M66 104q34 28 50 96" stroke="#b4c8d4" stroke-width="4" fill="none"/><circle cx="112" cy="84" r="7" fill="#17161a"/><path d="M98 104q18 12 34 2" fill="none" stroke="#24405f" stroke-width="5" stroke-linecap="round"/><path d="M170 150q58-6 78 34-46 12-78-6z" fill="#2f4c70"/></svg>';
const WHO = [['ana', -206], ['claude', -132], ['ben', -58], ['codex', 58], ['maya', 132], ['antigravity', 206]];
const isPerson = { ana: 1, ben: 1, maya: 1 };
const GULL = (x, y) => `<path d="M${x} ${y}q12-12 22 0 10-12 22 0" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>`;

export const html = `<div class="wy wy-sea">${stage(430, `<circle cx="-430" cy="80" r="40" fill="#f7d978"/>${GULL(-620, 70)}${GULL(380, 50)}${GULL(900, 90)}${GULL(-980, 44)}${wave(SEA, 'wy-w1', 14, 14)}`, `${el('wy-whale', 0, SEA + 190, WHALE, 220)}${WHO.map(([id, x]) => el('wy-sea__p', x, 292, isPerson[id] ? guy(id) : agent(id, { hat: '' }), isPerson[id] ? 78 : 72)).join('')}${el('wy-boat', 0, 428, BOAT, 560)}
  <svg class="wy-bg wy-front" viewBox="-1200 0 2400 430" width="2400" height="430">${wave(376, 'wy-w2', 18, 11)}</svg>${says('wy-sea__a', -58, 118, 'My shoe.')}${says('wy-sea__b', 0, 0, 'Again?!')}`)}
  <div class="wy-keys" role="group" aria-label="How you wait for the whale"><button type="button" aria-pressed="true">Keep looking</button><button type="button" aria-pressed="false">Tell me when</button></div><p class="wy-say" aria-live="polite">Nothing. Nothing. Nothing.</p></div>`;
const L = 7;
export function mount(host) {
  const root = host.querySelector('.wy-sea'), whale = root.querySelector('.wy-whale'), folk = [...root.querySelectorAll('.wy-sea__p')], boat = root.querySelector('.wy-boat'), a = root.querySelector('.wy-sea__a'), b = root.querySelector('.wy-sea__b'), bell = root.querySelector('.wy-bellw'), line = root.querySelector('.wy-say'), keys = [...root.querySelectorAll('.wy-keys button')];
  let mode = 0, t0 = 0, now = 0, held = false;
  const frame = (t) => {
    now = t; if (!STILL && t - t0 > L) { t0 = t; if (!held) mode = 1 - mode; press(keys, mode); } const u = STILL ? 3.1 : t - t0, narrow = innerWidth < 820, J = mode ? 2 : 1.3;
    const v = clamp((u - J) / 2.1), high = Math.sin(v * Math.PI), wx = (narrow ? 60 : 420) * (mode ? -1 : 1) + lerp(-40, 60, v); whale.style.transform = `translate(${wx}px, ${(SEA + 200 - high * (narrow ? 250 : 190)).toFixed(1)}px) translate(-50%, -100%) rotate(${lerp(-26, 30, v).toFixed(1)}deg) scaleX(${mode ? -1 : 1})`; whale.style.visibility = v > 0 && v < 1 ? 'visible' : 'hidden';
    const rock = Math.sin(t * 1.4) * 1.3; boat.style.transform = `translate(0, ${428 + Math.sin(t * 1.4) * 3}px) translate(-50%, -100%) rotate(${rock}deg)`;
    const away = !mode && u > 0.7 && u < J + 2.1, bent = mode ? 0 : clamp((u - 0.55) * 4) * (1 - clamp((u - J - 2) * 4)), up = mode ? clamp((u - 1.7) * 5) * (1 - clamp((u - J - 2.6) * 4)) : 0;
    folk.forEach((n, i) => { const first = i === 2, x = WHO[i][1], look = away && !first ? clamp((u - 0.7 - i * 0.04) * 5) * (1 - clamp((u - J - 2) * 4)) : 0, card = mode && !up ? Math.sin(t * 3 + i * 1.7) * 2.5 : 0; n.style.transform = `translate(${x}px, ${(292 + (first ? bent * 44 : 0) - up * 15 * Math.abs(Math.sin(t * 7 + i)) + Math.sin(t * 1.4) * 3 + x * Math.sin(rock / 57.3)).toFixed(1)}px) translate(-50%, -100%) rotate(${((first ? bent * 24 : look * (x < -58 ? 9 : -9)) + card).toFixed(1)}deg)`; });
    const ring = mode && u > 1.25 && u < 3.4; bell.style.transform = ring ? `rotate(${(Math.sin(t * 26) * 20).toFixed(1)}deg)` : '';
    set(a, mode ? (u < 1.25 ? 'Snap!' : 'There!') : bent || u < 0.6 ? 'My shoe.' : 'Did I miss something?'); show(a, mode ? (u < 1.25 || up ? 1 : 0) : u > 0.3 ? 1 : 0); show(b, 0);
    set(line, mode ? (u < 1.25 ? 'They play cards. The bell looks at the sea.' : 'Everybody saw it, and nobody had to stare.') : u < 0.6 ? 'Nothing. Nothing. Nothing.' : u < J + 2.1 ? 'He looked away for three seconds.' : 'Four hours at sea, and this.');
  };
  keys.forEach((k, i) => { k.onclick = () => { held = true; mode = i; press(keys, i); t0 = now; frame(now); }; }); timeline({ el: root, frame });
}
