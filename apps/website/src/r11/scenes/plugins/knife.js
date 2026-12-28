// A pocket knife as long as the screen is wide, with a tool for everything Happier can already do. In the middle one tool is missing:
// say what it is and it folds out. The six wishes are the six kinds of thing the Store has.
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { keys, line, sign, speak } from './parts.js';

const shaft = (w, top) => `<path d="M${30 - w / 2} 190V${top}h${w}V190z"/>`, half = (w, top) => `<path class="d" d="M30 190V${top}h${w / 2}V190z"/>`;
const teeth = (x, y, n, step, deep) => Array.from({ length: n }, (_, i) => `L${x - deep} ${y + (i + 0.5) * step} L${x} ${y + (i + 1) * step}`).join(' ');
/** Every tool stands on its pivot at 30,190. `d` is the side in the shade, `h` a hole, `c` its colour. */
const TOOLS = {
  blade: '<path d="M16 190V66C16 36 24 14 42 2c4 40 3 120 2 188z"/><path class="d" d="M36 190V8l6-6c4 40 3 120 2 188z"/><path class="h" d="M22 78h5v36h-5z"/>',
  saw: `<path d="M18 14 ${teeth(18, 14, 13, 11, 7)} V190h24V14l-8-8H26z"/><path class="d" d="M35 190V7l7 7v176z"/>`,
  scissors: '<path d="M22 190 27 92 14 4 34 84 38 190z"/><path class="d" d="M38 190 33 92 46 4 26 84 26 120z"/><circle class="h" cx="30" cy="94" r="4"/>',
  corkscrew: '<path d="M25 190v-52h10v52z"/><path class="l" d="M30 142c-16-6-16-14 0-18s16-14 0-18-16-14 0-18 16-14 0-18-14-14 0-20q6-3 2-16"/>',
  flat: `${shaft(16, 62)}<path d="M22 64 16 34l4-30h20l4 30-6 30z"/>${half(16, 62)}<path class="d" d="M30 64V4h10l4 30-6 30z"/>`,
  cross: `${shaft(16, 46)}<path d="M22 48 17 30 30 4l13 26-5 18z"/>${half(16, 46)}<path class="d" d="M30 48V4l13 26-5 18z"/>`,
  opener: '<path d="M18 190V70C18 48 6 44 6 26 6 8 22 2 36 2s20 16 10 22l-16-6c-8 2-6 12 2 16l12 8v148z"/><path class="d" d="M34 190V36l10 6v148z"/>',
  can: '<path d="M18 190V54L8 36 20 6h20l12 12-12 12 4 12v148z"/><path class="d" d="M34 190V40l10 2v148z"/><circle class="h" cx="28" cy="22" r="5"/>',
  glass: `${shaft(14, 56)}${half(14, 56)}<circle cx="30" cy="30" r="27"/><circle class="g" cx="30" cy="30" r="20"/>`,
  key: `${shaft(14, 20)}<path d="M23 20h14v-8L30 4l-7 8z"/><path d="M36 24h16v10H44v7h8v10H36z"/>${half(14, 20)}`,
  fork: '<path d="M22 190V78C10 72 10 60 10 50V6h7v40h5V6h6v40h5V6h6v40h5V6h7v44c0 10 0 22-13 28v112z"/><path class="d" d="M31 190V60h8v130z"/>',
  spoon: `${shaft(13, 70)}${half(13, 70)}<path d="M30 2c14 0 21 16 21 34S42 76 30 76 9 54 9 36 16 2 30 2z"/><path class="d" d="M30 14c8 0 12 10 12 22s-5 26-12 26-12-14-12-26 4-22 12-22z"/>`,
  ruler: `<path d="M16 190V4h28v186z"/>${Array.from({ length: 16 }, (_, i) => `<path class="h" d="M16 ${14 + i * 10}h${i % 4 ? 7 : 14}v2H16z"/>`).join('')}`,
  file: `<path d="M18 190V20L30 4l12 16v170z"/>${Array.from({ length: 14 }, (_, i) => `<path class="h" d="M22 ${32 + i * 10}l16-6v2l-16 6z"/>`).join('')}`,
  comb: `<path d="M40 190V4H12v5h18v5H12v5h18v5H12v5h18v5H12v5h18v5H12v5h18v5H12v5h18v5H12v5h18v5H12v5h18v5H12v5h18v66z"/><path class="d" d="M35 190V4h5v186z"/>`,
  wrench: '<path d="M21 190V70C8 62 6 40 12 22l6-14v26l12 7 12-7V8l6 14c6 18 4 40-9 48v120z"/><path class="d" d="M31 190V60h8v130z"/>',
  brush: `${shaft(14, 60)}${half(14, 60)}<path d="M17 44h26v22H17z"/><path class="c" d="M17 44C14 26 24 16 34 2c2 14 12 22 9 42z"/>`,
  tooth: `${shaft(13, 20)}${half(13, 20)}<path d="M24 6h13v52H24z"/><path class="c" d="M8 8h16v9H8zM8 20h16v9H8zM8 32h16v9H8zM8 44h16v9H8z"/>`,
  // What you add
  pointer: `${shaft(14, 64)}<path d="M8 4v62l15-13 10 22 11-5-10-21h20z"/>`,
  nib: `${shaft(16, 76)}<path d="M30 2C22 24 12 40 16 78h28C48 40 38 24 30 2z"/><path class="h" d="M29 6h2v36h-2z"/><circle class="h" cx="30" cy="48" r="5"/>`,
  bolt: `${shaft(14, 82)}<path d="M36 2 8 48h18l-6 38 32-50H32z"/>`,
  bulb: `${shaft(16, 74)}<path d="M30 2c16 0 26 11 26 26 0 14-12 20-13 34H17C16 48 4 42 4 28 4 13 14 2 30 2z"/><path class="h" d="M18 66h24v4H18z"/>`,
  bell: `${shaft(14, 54)}<path d="M30 2c4 0 6 3 6 6 10 3 14 12 14 24 0 14 8 18 8 26H2c0-8 8-12 8-26C10 20 14 11 24 8c0-3 2-6 6-6z"/>`,
  star: `${shaft(14, 44)}<path d="M30 0l9 20 21 2-16 14 5 21-19-11-19 11 5-21L0 22l21-2z"/>`,
};
const HAS = [['blade', 'Vercel', 'vercel'], ['ruler', 'Linear', 'linear'], ['wrench', 'Railway', 'railway'], ['comb', 'PostHog', 'posthog'], ['corkscrew', 'Jira', 'jira'], ['spoon', 'Postgres', 'postgres'], ['tooth', 'TypeScript', 'typescript'], ['glass', 'Sentry', 'sentry'], ['can', 'Docker', 'docker'], ['flat', 'Codex', 'codex'], ['fork', 'GitHub', 'github'], null,
  ['key', '1Password', 'onepassword'], ['scissors', 'CodeRabbit', 'coderabbit'], ['cross', 'Claude', 'claude'], ['opener', 'Slack', 'slack'], ['saw', 'GitLab', 'gitlab'], ['brush', 'Supabase', 'supabase'], ['file', 'Cloudflare', 'cloudflare'], ['blade', 'Hetzner', 'hetzner'], ['spoon', 'Redis', 'redis'], ['comb', 'Discord', 'discord'], ['wrench', 'Fly', 'fly']];
const ADD = [
  { key: 'An MCP server', tool: 'pointer', name: 'Playwright', says: '<b>Playwright is an MCP server.</b> Every agent can drive a real browser.' },
  { key: 'A skill', tool: 'nib', name: 'release-notes', says: '<b>release-notes is a skill.</b> Any agent writes them the way you like.' },
  { key: 'An agent', tool: 'bolt', name: 'OpenCode', says: '<b>OpenCode is an agent.</b> One more to start a session with.' },
  { key: 'A provider', tool: 'bulb', name: 'DeepSeek', says: '<b>DeepSeek is a provider.</b> Its models, in the agents that take them.' },
  { key: 'An app', tool: 'bell', name: 'Uptime Kuma', says: '<b>Uptime Kuma is an app.</b> It runs on your server and watches your websites.' },
  { key: 'Your own', tool: 'star', name: 'Yours', says: '<b>This one is your plugin.</b> A button, a page, a tool: whatever was missing.' },
];
const LAST = ADD.length - 1, MID = HAS.indexOf(null);
const art = (id) => `<svg viewBox="0 0 60 190" aria-hidden="true">${TOOLS[id]}</svg>`;
/** Neighbours lean the same way, so they never touch. */
const lean = (i) => (i === MID ? 0 : Math.round(Math.sin(i * 1.05 + 0.6) * 17 + (hash(i, 3) - 0.5) * 6));

export const html = `<div class="kn"><ul>${HAS.map((x, i) => `<li style="--a:${lean(i)}deg;--d:${(Math.abs(i - MID) * 0.055).toFixed(2)}s;--tall:${x ? (0.8 + hash(i, 9) * 0.2).toFixed(2) : 1.12}"${x ? '' : ' data-new'}><i>${art(x ? x[0] : ADD[LAST].tool)}</i><span>${x ? `${sign(x[2])}<em>${x[1]}</em>` : `<em>${ADD[LAST].name}</em>`}</span></li>`).join('')}</ul>
  <div class="kn__f">${keys('What is missing?', ADD.map((a) => a.key), LAST)}${line(ADD.map((a) => a.says), LAST)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.kn'), slots = [...el.querySelectorAll('li')], fresh = slots[MID], buttons = [...el.querySelectorAll('.pl-k button')], says = el.querySelector('.pl-s span');
  let at = LAST, held = false, next = 0, timer = 0;
  if (!STILL) slots.forEach((s) => { s.dataset.in = ''; });
  const show = (i) => {
    if (i === at && !('in' in fresh.dataset)) return;
    at = i; press(buttons, i); speak(says, ADD[i].says, held);
    const swap = () => { fresh.querySelector('i').innerHTML = art(ADD[i].tool); fresh.querySelector('em').textContent = ADD[i].name; delete fresh.dataset.in; };
    clearTimeout(timer); if (STILL) return swap();
    fresh.dataset.in = ''; timer = setTimeout(swap, 340);
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; show(i); }; });
  let opened = false;
  timeline({ el, frame(t) {
    if (STILL) return;
    if (!opened && t > 0.25) { opened = true; el.dataset.open = ''; slots.forEach((s) => { delete s.dataset.in; }); setTimeout(() => { delete el.dataset.open; }, 1900); }
    if (t > 3 && Math.floor((t - 3) / 3.4) !== next) {
      next = Math.floor((t - 3) / 3.4); if (!held) show((at + 1) % ADD.length);
      // Somewhere on the knife another tool folds in and out again.
      const other = slots[Math.floor(clamp(hash(next, 7), 0, 0.999) * slots.length)]; if (other !== fresh) { other.dataset.in = ''; setTimeout(() => { delete other.dataset.in; }, 700); }
    }
  } });
}
