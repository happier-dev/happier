// The first warm day of the year. The snow goes in three gardens, and everything you lost last autumn lies there: the mitten, the watering can, the ball.
// Three computers, and the MCP servers and skills your agents have kept on them for months. Adding one makes a copy; the thing stays where it lay.
import { STILL, clamp, ease, hash, timeline } from '../scene.js';
import { T, keys, line, n, on, put, speak, stage } from './parts.js';

const H = 520, G = 330;
const THINGS = {
  mitten: '<path d="M-14 0c-6-24-2-40 12-40 10 0 13 8 12 16 8-4 14 2 10 10L12 0z" fill="#d8443a"/><path d="M-16-6h30v12h-30z" fill="#fff4e2"/>',
  can: '<path d="M-24-34h36V0h-36z" fill="#4f98a0"/><path d="M12-24l30-18" stroke="#4f98a0" stroke-width="8" stroke-linecap="round"/><path d="M36-50l14 16" stroke="#3a7a82" stroke-width="7" stroke-linecap="round"/><path d="M-24-28q-22 8-2 24" fill="none" stroke="#3a7a82" stroke-width="6"/>',
  ball: '<circle cy="-20" r="20" fill="#f2a33c"/><path d="M-20-20q20 12 40 0M0-40q-12 20 0 40" fill="none" stroke="#fff4e2" stroke-width="4"/>',
  spade: '<path d="M-3-74h6v44h-6z" fill="#a9683a"/><path d="M-12-78h24v8h-24z" fill="#8a5230"/><path d="M-13-32h26v18Q8 0 0 2q-8-2-13-16z" fill="#8b95a3"/>',
  car: '<path d="M-30-10q0-12 10-12l8-14h20l10 14q12 0 12 12v4h-60z" fill="#3f62d8"/><circle cx="-16" cy="-5" r="8" fill="#2a2630"/><circle cx="16" cy="-5" r="8" fill="#2a2630"/>',
  hat: '<path d="M-20-8q0-32 20-32t20 32z" fill="#8d6bd1"/><path d="M-24-12h48v12h-48z" fill="#b79ae6"/><circle cy="-44" r="8" fill="#fff4e2"/>',
  boot: '<path d="M-14-46h22v28q22 0 22 18h-44z" fill="#ffd34d"/><path d="M-14-46h22v9h-22zM-14-4h44v5h-44z" fill="#d89f1c"/>',
  duck: '<path d="M-26-14q10-14 22-8 0-20 16-20 14 0 14 14l10 3-10 5q0 22-26 22-22 0-26-16z" fill="#ffd34d"/><circle cx="14" cy="-29" r="2.600" fill="#2a1d18"/>',
  kite: '<path d="M0-62l26 30L0 0l-26-32z" fill="#e58ab0"/><path d="M0-62V0M-26-32h52" stroke="#fff4e2" stroke-width="3"/><path d="M0 0q20 6 34-4" fill="none" stroke="#a0567a" stroke-width="3"/>',
  spoon: '<ellipse cx="-14" cy="-10" rx="12" ry="8" fill="#c08a58"/><path d="M-4-10l44-8" stroke="#c08a58" stroke-width="6" stroke-linecap="round"/>',
};
/** Each garden: its computer, whose agents keep things there, [thing, its name, server or skill, where]. */
const GARDENS = [
  ['laptop', 'Claude Code and Cursor', [['mitten', 'github', 'MCP', 64, 74], ['ball', 'brand-voice', 'Skill', 250, 60], ['can', 'postgres', 'MCP', 150, 136]]],
  ['studio-mac', 'Codex and OpenCode', [['spade', 'figma', 'MCP', 72, 84], ['hat', 'release-notes', 'Skill', 262, 78], ['car', 'sentry', 'MCP', 166, 146], ['kite', 'invoices', 'Skill', 366, 134], ['duck', 'browser', 'MCP', 420, 60], ['spoon', 'recipes', 'Skill', 52, 146]]],
  ['build-1', 'Claude Code', [['boot', 'linear', 'MCP', 88, 70], ['ball', 'code-style', 'Skill', 262, 132], ['can', 'grafana', 'MCP', 214, 58]]],
];
const X = [-1000, -262, 372], W = [722, 618, 628], OFFSET = [330, 60, 60];
const fence = (x) => `<path d="${Array.from({ length: 5 }, (_, i) => `M${x - 26 + i * 10} ${G - 78 + i * 52}v64`).join('')}" stroke="var(--fence)" stroke-width="13" stroke-linecap="round"/><path d="M${x - 26} ${G - 62}l42 218M${x - 26} ${G - 36}l42 218" stroke="var(--fence)" stroke-width="7"/>`;
const screen = (x, name) => `<g transform="translate(${x} ${G - 8})"><path d="M-5-40h10V6H-5z" fill="var(--post)"/><rect x="${-name.length * 5.4 - 22}" y="-78" width="${name.length * 10.8 + 44}" height="42" rx="10" fill="var(--sign)"/>${T(0, -50, name, { size: 19, fill: 'var(--sign-t)' })}</g>`;
const thing = ([art, name, kind, x, y], ox) => `<g class="th-x" data-found data-in transform="translate(${ox + x} ${G + y})"><ellipse cx="4" cy="2" rx="34" ry="7" fill="#000" opacity=".12"/>${THINGS[art]}<g class="th-t" transform="translate(4 24)"><rect x="${-(name.length * 4.6 + 22)}" y="-14" width="${name.length * 9.2 + 44}" height="29" rx="9" fill="#fffaf0"/>${T(8, 6, name, { size: 16 })}<path class="th-ok" d="M${-(name.length * 4.6 + 12)} 0l5 5 9-10" fill="none" stroke="#2a8a55" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/></g></g>`;
/** Snow over one garden: a soft sheet with a bumpy edge, and heaps over the things. */
const snow = (x, w, seed) => `<g class="th-s" style="opacity:0"><path d="M${x} ${G + 200}V${G + 8}${Array.from({ length: Math.ceil(w / 62) }, (_, i) => `q31-${14 + hash(i, seed) * 16} 62 0`).join('')}V${G + 200}z" fill="var(--snow)"/>${Array.from({ length: 9 }, (_, i) => `<ellipse cx="${(x + 40 + hash(i, seed + 3) * (w - 80)).toFixed(0)}" cy="${(G + 40 + hash(i, seed + 5) * 120).toFixed(0)}" rx="${(40 + hash(i, seed + 7) * 40).toFixed(0)}" ry="14" fill="var(--snow-2)"/>`).join('')}</g>`;
const SAYS = ['<b>Found on your machines.</b> It was there all the time. Add one, and every computer has it.', ...GARDENS.map(([name, whose, list]) => `<b>${name}: ${list.length} things.</b> ${whose} kept them there. They stay, and you get a copy.`)];
const tree = (x, k) => `<g transform="translate(${x} ${G + 4}) scale(${k})"><path d="M-8 0v-70h16V0zM0-60l-40-44M0-50l38-50M0-70v-70" stroke="var(--bark)" stroke-width="13" fill="none" stroke-linecap="round"/><g class="th-buds" fill="var(--bud)">${[[-40, -106], [38, -102], [0, -142], [-22, -84], [22, -82], [-52, -118], [52, -114], [10, -122]].map(([a, b]) => `<circle cx="${a}" cy="${b}" r="8"/>`).join('')}</g></g>`;

export const html = `<div class="th">${stage(H, `<circle cx="430" cy="96" r="44" fill="#ffe08a"/><path d="M-1000 ${G - 40}q260-90 520-30t520-40 960 50v120H-1000z" fill="var(--hill)"/>${tree(-560, 1.15)}${tree(330, 1)}<path d="M-1000 ${G}H1000V${H}H-1000z" fill="var(--grass)"/><path d="${Array.from({ length: 60 }, (_, i) => `M${(-980 + i * 33).toFixed(0)} ${(G + 20 + hash(i, 2) * 160).toFixed(0)}l4-13 4 13`).join('')}" stroke="var(--blade)" stroke-width="3" fill="none" stroke-linecap="round"/>
    ${GARDENS.map(([name, , list], g) => `<g class="th__g" data-on>${list.map((x) => thing(x, X[g] + OFFSET[g])).join('')}${snow(X[g] + (g ? 18 : 0), W[g], g * 11)}${screen(X[g] + OFFSET[g] + (g === 1 ? 250 : 160), name)}</g>`).join('')}${fence(X[1])}${fence(X[2])}`)}
  ${keys('Where to look', ['Everywhere', ...GARDENS.map((g) => g[0])])}${line(SAYS)}</div>`;

const GO = 0.15, EACH = 0.55, MELT = 1.3, END = 7.4;
export function mount(host) {
  const el = host.querySelector('.th'), gardens = [...el.querySelectorAll('.th__g')], sheets = gardens.map((g) => g.querySelector('.th-s')), things = gardens.map((g) => [...g.querySelectorAll('.th-x')]), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')], buds = [...el.querySelectorAll('.th-buds')];
  let t = 0, only = -1, held = false; const gone = gardens.map(() => 0);
  const paint = (g, v) => { const k = ease(v); sheets[g].style.opacity = n(1 - clamp((v - 0.55) / 0.45)); put(sheets[g], `translate(0 ${n(k * 74)})`); on(gardens[g], 'data-on', v > 0.5); things[g].forEach((x, i) => { on(x, 'data-found', v > 0.62 + i * 0.05); }); };
  const choose = (i) => { only = i - 1; if (only < 0) el.style.removeProperty('--look'); else el.style.setProperty('--look', -(X[only] + OFFSET[only] + (only === 1 ? 250 : 180))); buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); speak(says, SAYS[i], held); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; choose(i); t = 0; if (STILL) gardens.forEach((_, g) => { on(gardens[g], 'data-dim', only >= 0 && g !== only); things[g].forEach((x) => { on(x, 'data-found', only < 0 || g === only); on(x, 'data-in', only < 0 || g === only); }); }); }; });
  if (STILL) { gardens.forEach((_, g) => { paint(g, 1); things[g].forEach((x) => on(x, 'data-in', true)); }); return; }
  timeline({ el, frame(_, dt) {
    t += dt; if (!held && t > END) t = 0;
    gardens.forEach((_, g) => { const mine = only < 0 || g === only, from = GO + (only < 0 ? g * EACH : 0), back = !held && t > END - 0.5, want = mine && t > from && !back; gone[g] = clamp(gone[g] + (want ? dt / MELT : -dt / 0.45)); paint(g, gone[g]); things[g].forEach((x, i) => on(x, 'data-in', gone[g] >= 1 && t > from + MELT + 0.5 + i * 0.22)); });
    buds.forEach((b) => { b.style.opacity = n(clamp(gone[1] * 1.4)); });
  } });
}
