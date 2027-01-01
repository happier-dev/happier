// A puppet theatre. One crossbar, three puppets: your laptop, the big computer, the phone. Whatever you do up there, all three do down here, because a theme, a
// skill, a server belong to your Account and not to one device.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { T, keys, line, n, on, put, speak, stage } from './parts.js';

const H = 560, G = 486;
const FACE = '<circle cx="-14" cy="-4" r="4.500"/><circle cx="14" cy="-4" r="4.500"/><path d="M-13 9q13 12 26 0" fill="none" stroke="currentColor" stroke-width="4.500" stroke-linecap="round"/>';
/** Three bodies, hips on 0, 0: [name, x, picture, shoulders, how wide the hips]. */
const PUPPETS = [
  ['Laptop', -330, `<path d="M-92-134h184v112h-184z" fill="#c9d0d8"/><path d="M-82-126H82v94H-82z" class="pu-s"/><path d="M-108-22h216l10 16h-236z" fill="#aab3bf"/><g transform="translate(0 -80)" class="pu-f">${FACE}</g>`, 96, 58],
  ['Big computer', 0, `<path d="M-62-184H62V-6H-62z" fill="#5a6580"/><path d="M-50-172h100v70h-100z" class="pu-s"/><path d="M-44-88h88M-44-74h88M-44-60h88" stroke="#39425a" stroke-width="5"/><circle cx="34" cy="-28" r="7" fill="#8fe0a4"/><g transform="translate(0 -138)" class="pu-f">${FACE}</g>`, 66, 34],
  ['Phone', 320, `<path d="M-44-160a14 14 0 0 1 14-14h60a14 14 0 0 1 14 14V-20a14 14 0 0 1-14 14h-60a14 14 0 0 1-14-14z" fill="#22242e"/><path d="M-36-156h72v132h-72z" class="pu-s"/><g transform="translate(0 -96)" class="pu-f">${FACE}</g>`, 48, 22],
];
/** What each of them holds up: a little pot of colour, a scroll, a plug. */
const HOLDS = { theme: '<path d="M-17-24h34V8h-34z" fill="#f2efe9"/><path d="M-17-24h34v11h-34z" fill="#bb9af7"/><path d="M-4-12v12" stroke="#bb9af7" stroke-width="7" stroke-linecap="round"/>', skill: '<path d="M-22-26h44V8h-44z" fill="#fff4d6"/><path d="M-26-30h52v8h-52zM-26 6h52v8h-52z" fill="#d9b86a"/><path d="M-13-14h26M-13-6h26M-13 2h16" stroke="#8a6a2c" stroke-width="3"/>', server: '<path d="M-15-22h30V2q0 12-15 12T-15 2z" fill="#e2734b"/><path d="M-7-34v12M7-34v12" stroke="#c9d0d8" stroke-width="6" stroke-linecap="round"/><path d="M0 14v14" stroke="#e2734b" stroke-width="6"/>' };
const KINDS = ['theme', 'skill', 'server'], NAMES = ['A theme', 'A skill', 'An MCP server'];
const SAYS = ['<b>A theme you made on the laptop.</b> The others have it, too. Light or dark, each device decides for itself.', '<b>A skill you added once.</b> Every computer can use it, and you say where it’s off.', '<b>An MCP server you set up once.</b> Everywhere, or only where you want it.'];
/** How everything stands `t` seconds after a pull, `sway` the slow swing: up there the bar tips, and down here the same arm goes up on all three. */
function stand(t, sway) {
  const v = ease(t / 0.35), pull = Math.sin(clamp(t / 0.7) * Math.PI), tip = pull * 5 + sway * 0.8, rad = (tip * Math.PI) / 180, by = 60 - pull * 12, kick = pull * 16, up = (d) => [Math.cos(rad) * d, by + Math.sin(rad) * d].map(n).join(' ');
  const each = PUPPETS.map(([, x, , reach, hip], i) => {
    const y = G - 74 - pull * 34, hx = reach + 34, hy = -70 - v * 84 + sway * 3;
    return { at: `translate(${x} ${n(y)})`, body: `rotate(${n(sway * 2.2 - pull * 3)})`, arms: `M${reach - 6}-66Q${reach + 34} ${n(-60 + v * 14)} ${n(hx)} ${n(hy)}M-${reach - 6}-66Q-${reach + 30} ${n(-48 + kick)} -${n(reach + 18)} ${n(-14 - kick)}`, hand: `translate(${n(hx)} ${n(hy - 16)}) scale(${n(0.4 + v * 0.6)})`, legs: `M-${hip}-8l${n(-kick)} 36 ${n(-8 + kick)} 40M${hip}-8l${n(kick)} 36 ${n(8 - kick)} 40`, strings: `M${up(x - 26)}L${n(x - Math.min(40, reach - 14))} ${n(y - [134, 184, 174][i])}M${up(x + 26)}L${n(x + hx)} ${n(y + hy - 14)}` };
  });
  return { bar: `translate(0 ${n(-pull * 12)}) rotate(${n(tip)} 0 60)`, each, strings: each.map((p) => p.strings).join('') };
}
const REST = stand(5, 0);
const puppet = ([name, , art], i) => { const p = REST.each[i]; return `<g class="pu__p" data-has="theme" transform="${p.at}"><path class="pu-l" fill="none" stroke="var(--limb)" stroke-width="12" stroke-linecap="round" stroke-linejoin="round" d="${p.legs}"/><g class="pu-b">${art}</g><path class="pu-a" fill="none" stroke="var(--limb)" stroke-width="12" stroke-linecap="round" d="${p.arms}"/><g class="pu-h" transform="${p.hand}">${KINDS.map((k) => `<g data-k="${k}">${HOLDS[k]}</g>`).join('')}</g><g transform="translate(0 96)">${T(0, 0, name, { size: 18, fill: 'var(--name)' })}</g></g>`; };
const curtain = (s) => `<path d="M${s * 1000} 0H${s * 640}q${s * -24} 130 ${s * 40} 250t${s * 20} 260H${s * 1000}z" fill="var(--cloth)"/><path d="M${s * 720} 0q${s * -16} 200 ${s * 40} 500M${s * 810} 0q${s * -10} 240 ${s * 24} 500M${s * 900} 0v500" fill="none" stroke="var(--fold)" stroke-width="14"/>`;

export const html = `<div class="pu">${stage(H, `<path d="M-1000 0H1000V${G}H-1000z" fill="var(--back)"/><ellipse cy="${G - 6}" rx="560" ry="46" fill="var(--light)"/><path d="M-1000 ${G - 14}H1000V${H}H-1000z" fill="var(--floor)"/><path d="M-1000 ${G - 14}H1000v11H-1000z" fill="var(--edge)"/><path class="pu__s" fill="none" stroke="var(--string)" stroke-width="2.500" d="${REST.strings}"/>${PUPPETS.map(puppet).join('')}
    <g class="pu__bar"><path d="M-400 60H400" stroke="#8a5a3a" stroke-width="18" stroke-linecap="round"/><path d="M-330 40v40M0 34v52M320 40v40" stroke="#6b4329" stroke-width="15" stroke-linecap="round"/><path d="M-26 50V-60M26 50V-60" stroke="#e8a13a" stroke-width="46"/><path d="M-26 44v18M26 44v18" stroke="#d9a07a" stroke-width="42" stroke-linecap="round"/></g>${curtain(-1)}${curtain(1)}<path d="M-1000 0H1000V20H-1000z" fill="var(--cloth)"/>`)}
  ${keys('What you change once', NAMES)}${line(SAYS)}</div>`;

const END = 3.4;
export function mount(host) {
  const el = host.querySelector('.pu'), puppets = [...el.querySelectorAll('.pu__p')], bodies = puppets.map((p) => p.querySelector('.pu-b')), legs = puppets.map((p) => p.querySelector('.pu-l')), limbs = puppets.map((p) => p.querySelector('.pu-a')), hands = puppets.map((p) => p.querySelector('.pu-h')), bar = el.querySelector('.pu__bar'), lines = el.querySelector('.pu__s'), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')];
  let what = 0, t = 0.2, held = false;
  const have = (i) => { what = i; puppets.forEach((p) => { p.dataset.has = KINDS[i]; }); buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); speak(says, SAYS[i], held); };
  const pose = (now) => { const p = stand(t, STILL ? 0 : Math.sin(now * 2.1)); put(bar, p.bar); lines.setAttribute('d', p.strings); p.each.forEach((q, i) => { put(puppets[i], q.at); put(bodies[i], q.body); put(hands[i], q.hand); limbs[i].setAttribute('d', q.arms); legs[i].setAttribute('d', q.legs); }); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; have(i); t = 0; if (STILL) { t = 5; pose(0); } }; });
  if (STILL) { t = 5; pose(0); return; }
  timeline({ el, frame(now, dt) { t += dt; if (!held && t > END) { have((what + 1) % 3); t = 0; } pose(now); } });
}
