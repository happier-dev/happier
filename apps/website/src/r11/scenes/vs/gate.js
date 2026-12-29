// Home time at the kindergarten. Claude's own grown-up is at the gate, on time as always, and glad to see it: that is a remote made by the maker of the
// agent. The others are still sitting there, and for all of them together you come with the rope. Whoever has been fetched may hold on, too.
import { AGENT_ROSTER, NAMED_AGENTS } from '../../agentRoster';
import { kid } from '../agent-class/kids.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { person, sign } from '../teams/people.js';

const CLAUDE = AGENT_ROSTER[0], REST = NAMED_AGENTS.filter((a) => a !== CLAUDE), N = REST.length;
const GROWN = `<svg viewBox="0 0 150 270" aria-hidden="true"><path d="M58 214v44M92 214v44" stroke="#39404f" stroke-width="19" stroke-linecap="round"/><path d="M44 268q0-14 15-14h11v14zM82 268v-14h11q15 0 15 14z" fill="#5c2f1c"/><g class="gt__arm"><path d="M112 128q26-12 26-46" fill="none" stroke="#b5522d" stroke-width="16" stroke-linecap="round"/><circle cx="138" cy="78" r="10" fill="#dd7b56"/></g><path d="M38 130q-18 22-16 50" fill="none" stroke="#b5522d" stroke-width="16" stroke-linecap="round"/><circle cx="22" cy="184" r="10" fill="#dd7b56"/>
  <path d="M32 230V130q0-22 24-22h38q24 0 24 22v100z" fill="#c9623c"/><path d="M75 116v112" stroke="#9c4524" stroke-width="4"/><circle cx="84" cy="150" r="4" fill="#ffe3c9"/><circle cx="84" cy="176" r="4" fill="#ffe3c9"/><circle cx="84" cy="202" r="4" fill="#ffe3c9"/><rect x="22" y="14" width="106" height="92" rx="38" fill="#dd7b56"/><rect x="33" y="27" width="84" height="66" rx="28" fill="#14161b"/>${sign('anthropic', 54, 39, 42, '#fff')}<path d="M36 106q39 20 78 0l3 15q-42 22-84 0z" fill="#ffe3c9"/><path d="M98 118l10 38 13-4-10-38z" fill="#ffe3c9"/></svg>`;
const CASES = [['I only work with Claude Code', 'Its own grown-up is always on time.', 'If Claude Code is your whole workflow and none of the conditions below are yours, Remote Control already covers it.'], ['I work with several agents', 'And who fetches the others?', 'You do, all of them on one rope. Claude Code may hold on, too.']];

export const html = `<div class="gt" data-at="0"><div class="gt__s"><div class="gt__house" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="gt__fence" aria-hidden="true"></div>
    <div class="gt__maya" aria-hidden="true">${person('maya', { full: true, arm: 'up' })}</div><svg class="gt__rope" aria-hidden="true"><path/></svg>
    <ul aria-hidden="true">${REST.map((a, i) => `<li class="${i % 2 ? 'gt__b' : 'gt__f'}" style="--x:${((i + 0.5) / N).toFixed(4)}">${kid(a)}</li>`).join('')}</ul>
    <div class="gt__me" aria-hidden="true">${kid(CLAUDE)}</div><div class="gt__own" aria-hidden="true">${GROWN}</div>
    <p class="gt__say">${CASES[0][1]}</p></div>
  <div class="vs-k" role="group" aria-label="What do you work with?">${CASES.map(([k], i) => `<button type="button" aria-pressed="${!i}">${k}</button>`).join('')}</div><p class="vs-w" aria-live="polite">${CASES[0][2]}</p></div>`;

const EVERY = 6.2;
export function mount(host) {
  const el = host.querySelector('.gt'), stage = el.querySelector('.gt__s'), keys = [...el.querySelectorAll('.vs-k button')], says = el.querySelector('.gt__say'), line = el.querySelector('.vs-w'), rope = el.querySelector('.gt__rope path'), maya = el.querySelector('.gt__maya'), own = el.querySelector('.gt__own'), arm = el.querySelector('.gt__arm'), me = el.querySelector('.gt__me'), kids = [...el.querySelectorAll('li')].map((n, i) => ({ n, i, x: (i + 0.5) / N, back: i % 2 }));
  let at = 0, from = STILL ? -9 : 0, held = false, k = 0, scene;
  const show = (i) => { at = i; from = scene ? scene.t : from; el.dataset.at = i; press(keys, i); set(says, CASES[i][1]); set(line, CASES[i][2]); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    if (!STILL && !held && t - from > EVERY) show(1 - at);
    const u = t - from; k = STILL ? at : clamp(k + (at ? 1 : -1) * dt / 1.1); const W = stage.clientWidth, H = stage.clientHeight, small = innerWidth < 820, w = small ? 44 : Math.max(62, Math.min(94, W * 0.05)), h = w * 1.46, floor = H - (small ? 22 : 30), v = ease(k), area = W * (small ? 0.66 : 0.7), x0 = W * (small ? 0.05 : 0.08), walk = v > 0.5 && !STILL;
    // Waiting they sit in a heap and look at the gate; on the rope they stand in line and are off.
    const pos = kids.map((c) => { const row = small ? c.i % 3 : c.back, x = x0 + c.x * area + (1 - v) * Math.sin(c.i * 2.4) * 9, y = floor - h - row * (small ? 42 : 46), bob = STILL ? 0 : walk ? -Math.abs(Math.sin(t * 7 + c.i)) * 5 : -Math.abs(Math.sin(t * 1.6 + c.i * 1.9)) * 3; c.n.style.transform = `translate(${(x - w / 2).toFixed(1)}px, ${(y + bob + (1 - v) * h * 0.14).toFixed(1)}px) rotate(${((1 - v) * 7).toFixed(1)}deg) scaleY(${(1 - (1 - v) * 0.14).toFixed(3)})`; c.n.style.width = `${w}px`; return [x + w * 0.36, y + h * 0.67 + bob, row]; }).filter((p) => !p[2]);
    const mx = lerp(-160, x0 - w * (small ? 0.2 : 0.75), ease(k * 1.4)), mw = w * 1.25; maya.style.width = `${mw}px`; maya.style.transform = `translate(${(mx - mw / 2).toFixed(1)}px, ${(floor - mw * 2 + (walk ? -Math.abs(Math.sin(t * 5)) * 4 : 0)).toFixed(1)}px)`;
    // Claude Code runs to its own grown-up, or holds the end of the rope.
    const gx = W * (small ? 0.88 : 0.885), big = w * (small ? 1.5 : 1.55), cx = lerp(gx - big * 0.78, x0 + area + w * (small ? -0.1 : 0.55), v), hop = !STILL && at === 0 && u < 1.6 ? Math.abs(Math.sin(u * 6)) * 16 : 0; me.style.width = `${w}px`; me.style.transform = `translate(${(cx - w / 2).toFixed(1)}px, ${(floor - h - hop + (small ? 6 : 0)).toFixed(1)}px)`;
    own.style.width = `${big}px`; own.style.transform = `translate(${(gx - big / 2).toFixed(1)}px, ${(floor - big * 1.8).toFixed(1)}px)`; arm.style.transform = `rotate(${(STILL ? 0 : Math.sin(t * (at ? 7 : 3)) * (at ? 16 : 6)).toFixed(1)}deg)`;
    const pts = [[mx + mw * 0.38, floor - mw * 2 + mw * 0.5], ...pos, [cx + w * 0.3, floor - h * 0.33]]; rope.setAttribute('d', pts.slice(1).reduce((d, [x, y], i) => { const [a, b] = pts[i]; return `${d}Q${((a + x) / 2).toFixed(1)} ${(Math.max(b, y) + 15).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`; }, `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`)); rope.style.opacity = clamp((k - 0.62) * 4);
    const half = says.offsetWidth / 2 + 14, sx = clamp(lerp(gx - big * 0.6, x0 + area * 0.4, v), half, W - half); says.style.transform = `translate(${sx.toFixed(1)}px, 0) translateX(-50%)`; says.toggleAttribute('data-off', !STILL && u < 0.35);
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; show(i); scene.redraw(); }; });
  return scene;
}
