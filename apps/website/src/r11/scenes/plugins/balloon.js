// A balloon that can't leave the ground, because it carries all 42 of Linear's tools with it. Put them down and it flies. When it needs
// one, a rope comes down and fetches exactly that one: search, describe, call.
import { STILL, ease, hash, lerp, timeline } from '../scene.js';
import { line, sign, speak } from './parts.js';

const TOOLS = 42, STEPS = ['tools_search', 'tools_describe', 'tools_call'];
const LOADS = [['every', 'Every turn', `<b>All ${TOOLS} tool definitions ride along</b> in every turn, used or not.`], ['demand', 'On demand', '<b>0 tool definitions up front.</b> The agent finds what it needs when it needs it.']];
const stripes = Array.from({ length: 5 }, (_, i) => { const a = -98 + i * 39.2, b = a + 39.2; return `<path class="${i % 2 ? 'w' : 'r'}" d="M98 2C${98 + a * 1.3} 2 ${98 + a * 1.28} 118 ${98 + a * 0.24} 196H${98 + b * 0.24}C${98 + b * 1.28} 118 ${98 + b * 1.3} 2 98 2z"/>`; }).join('');

export const html = `<div class="bl" data-load="demand"><div class="bl__a" aria-hidden="true">
    ${[[0.1, 70], [0.42, 40], [0.78, 128]].map(([at, y]) => `<i class="bl__c" style="top:${y}px;animation-delay:${(-at * 90).toFixed(0)}s"></i>`).join('')}
    <svg class="bl__h" viewBox="0 0 1920 130" preserveAspectRatio="none"><path d="M0 130V74c180-66 330-52 520-8s330 34 520-22 330-54 500-6 260 40 380 8v84z"/></svg>
    <div class="bl__b"><svg viewBox="0 0 196 268">${stripes}<path class="l" d="M76 196 72 228M120 196l4 32"/><g class="n">${Array.from({ length: 14 }, (_, i) => `<path class="l" d="M${66 + i * 4.9} 262 ${98 + (i - 6.5) * 27} 296"/>`).join('')}</g><path class="k" d="M66 226h64l-6 40H72z"/><path class="kd" d="M64 222h68v8H64z"/></svg><i>${sign('claude', 24)}</i></div>
    <i class="bl__r"></i>${Array.from({ length: TOOLS }, () => '<i class="bl__g"></i>').join('')}
    <ol class="bl__s">${STEPS.map((s) => `<li><code>${s}</code></li>`).join('')}</ol></div>
  <div class="bl__f"><div class="pl-k" role="radiogroup" aria-label="How Linear’s ${TOOLS} tools reach agents">${LOADS.map(([, name], i) => `<button type="button" role="radio" aria-checked="${i === 1}" tabindex="${i === 1 ? 0 : -1}">${name}</button>`).join('')}</div>${line(LOADS.map((l) => l[2]), 1)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.bl'), sky = el.querySelector('.bl__a'), balloon = el.querySelector('.bl__b'), rope = el.querySelector('.bl__r'), bags = [...el.querySelectorAll('.bl__g')], steps = [...el.querySelectorAll('.bl__s li')], keys = [...el.querySelectorAll('[role="radio"]')], says = el.querySelector('.pl-s span');
  let load = 1, held = false, up = 1, since = 60, fetched = -1, laid = '';
  const H = 500, low = () => 66, high = () => 14, cx = () => sky.clientWidth / 2;
  /** Where a bag is: in three rows under the basket, or on the grass across the whole screen. */
  const rest = (i) => { const W = sky.clientWidth, gap = W / TOOLS; return [gap * (i + 0.5) + (hash(i, 2) - 0.5) * gap * 0.5, H - 62 + (hash(i, 3) - 0.35) * 22]; };
  const hung = (i, y, x) => [x + ((i % 14) - 6.5) * 27, y + 306 + Math.floor(i / 14) * 33];
  const lay = () => { const key = `${load}|${sky.clientWidth}`; if (laid === key) return; laid = key; const x = cx(); bags.forEach((b, i) => { const [bx, by] = load ? rest(i) : hung(i, low(), x); b.style.setProperty('--x', `${bx.toFixed(1)}px`); b.style.setProperty('--y', `${by.toFixed(1)}px`); b.style.setProperty('--d', STILL ? '0s' : `${(hash(i, 6) * (load ? 0.9 : 0.6)).toFixed(2)}s`); b.style.setProperty('--v', STILL ? '0s' : ''); b.style.removeProperty('transform'); b.style.removeProperty('transition'); }); };
  const choose = (k, focus) => { load = k; since = 0; fetched = -1; laid = ''; el.dataset.load = LOADS[k][0]; keys.forEach((b, i) => { b.setAttribute('aria-checked', String(i === k)); b.tabIndex = i === k ? 0 : -1; }); if (focus) keys[k].focus({ preventScroll: true }); speak(says, LOADS[k][2], held); lay(); if (STILL) api.redraw(); };
  keys.forEach((b, i) => { b.onclick = () => { held = true; choose(i); }; b.onkeydown = (e) => { if (/^Arrow/.test(e.key)) { e.preventDefault(); held = true; choose(1 - i, true); } }; });
  const api = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > (load ? 15 : 5)) choose(1 - load);
    lay();
    up = STILL ? load : lerp(up, load && since > 0.5 ? 1 : 0, 1 - Math.exp(-dt * (load ? 1.1 : 1.8)));
    const x = cx() + (STILL ? 0 : Math.sin(t * 0.45) * 34 * up), y = lerp(low(), high(), up) + (STILL ? 0 : Math.sin(t * (load ? 0.9 : 7)) * (load ? 7 * up : 1.2));
    balloon.style.transform = `translate(${(x - cx()).toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(STILL ? 0 : Math.sin(t * 0.45 + 1) * 2.4 * up).toFixed(2)}deg)`;
    // In the air it fetches one tool at a time, in three steps.
    const s = since - 3.4, trip = Math.floor(s / 5.6), k = (s % 5.6) / 5.6, busy = load && s > 0 && !STILL;
    const which = busy ? 16 + Math.floor(hash(trip, 8) * 10) : -1;
    if (which !== fetched) { if (fetched >= 0) { bags[fetched].style.removeProperty('transform'); bags[fetched].style.removeProperty('transition'); } fetched = which; }
    steps.forEach((li, i) => li.toggleAttribute('data-on', STILL ? i === 2 : !!busy && k > 0.08 + i * 0.2 && k < 0.86));
    if (which >= 0) {
      const [bx, by] = rest(which), sx = x, sy = y + 266, down = ease((k - 0.16) / 0.26) * (1 - ease((k - 0.5) / 0.26)), ex = lerp(sx, bx, down), ey = lerp(sy + 6, by - 16, down), far = Math.hypot(ex - sx, ey - sy);
      rope.style.height = `${far.toFixed(1)}px`; rope.style.opacity = k > 0.14 && k < 0.8 ? 1 : 0; rope.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) rotate(${(Math.atan2(sx - ex, ey - sy) * 180 / Math.PI).toFixed(2)}deg)`;
      if (k > 0.46 && k < 0.86) { bags[which].style.transition = 'none'; bags[which].style.transform = `translate(${ex.toFixed(1)}px, ${(ey + 15).toFixed(1)}px)`; } else { bags[which].style.removeProperty('transform'); bags[which].style.removeProperty('transition'); }
    } else rope.style.opacity = 0;
  } });
  lay(); api.redraw();
}
