// The canteen, seen from above. Every session eats from a tray of its own: the canteen's (your Team's server), a box that was delivered (a
// cloud sandbox) or a lunch box from home (your laptop). Somebody spills the soup, and it runs exactly as far as the edge of that tray.
import { STILL, clamp, hash, timeline } from '../scene.js';
import { treeMark } from '../../engines/tree-mark.js';
import { say, tell } from './parts.js';

const W = 250, H = 172, GAP = 24;
/** [the session, its agent, where it runs, whose logo that is, tray | box | lunch]. */
const ROWS = [
  [['Nightly update check', 'opencode', 'Team server', 'docker', 'tray'], ['Upgrade to React 19', 'claude', 'Daytona', 'daytona', 'box'], ['Review the checkout PR', 'claude', 'Team server', 'docker', 'tray'], ['Fix a flaky upload test', 'codex', 'E2B sandbox', 'e2b', 'box'], ['End-to-end tests', 'antigravity', 'Team server', 'docker', 'tray'], ['Fix the login redirect', 'claude', 'Ana’s laptop', 'apple', 'lunch'], ['Draft the release notes', 'codex', 'Team server', 'docker', 'tray']],
  [['Compare query plans', 'codex', 'Team server', 'docker', 'tray'], ['Try the billing flow', 'cursor', 'Ben’s laptop', 'linux', 'lunch'], ['Order page on phones', 'opencode', 'Team server', 'docker', 'tray'], ['Try Postgres 17', 'claude', 'Vercel Sandbox', 'vercel', 'box'], ['Tax rounding', 'codex', 'Team server', 'docker', 'tray'], ['Refund e-mail', 'antigravity', 'Modal', 'modal', 'box']],
];
const NAMES = { opencode: 'OpenCode', claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor' };
const SOUPS = ['#d9542f', '#7fae3f', '#e8a83a', '#a83f5f'], FOOD = [
  '<circle r="36" fill="#fff"/><circle r="27" fill="#f3eee4"/><path d="M-18 4c4-20 34-22 36-2 0 16-34 18-36 2z" fill="#c98a4a"/><g fill="#7fae52"><circle cx="-8" cy="-14" r="4"/><circle cx="2" cy="-18" r="4"/><circle cx="12" cy="-14" r="4"/></g>',
  '<circle r="36" fill="#fff"/><circle r="27" fill="#f3eee4"/><g fill="none" stroke="#eec25a" stroke-width="4"><circle r="8"/><circle r="15"/><circle r="21"/></g><circle r="8" fill="#c23f2c"/>',
  '<circle r="36" fill="#fff"/><circle r="27" fill="#f3eee4"/><path d="M0-22l20 34h-40z" fill="#eebd55"/><circle cx="-3" cy="-3" r="4" fill="#c23f2c"/><circle cx="6" cy="6" r="4" fill="#c23f2c"/>',
];
const blob = (n) => Array.from({ length: 9 }, (_, i) => `<circle data-a="${(i / 9 * 6.283).toFixed(2)}" data-r="${(0.7 + hash(n, i) * 0.6).toFixed(2)}" r="0"/>`).join('');
const SHELL = {
  tray: `<rect width="${W}" height="${H}" rx="22" class="rim"/><rect x="9" y="9" width="${W - 18}" height="${H - 18}" rx="15" class="in"/>`,
  box: `<path d="M8-14h${W - 16}l8 14H0z" fill="#b98a55"/><rect width="${W}" height="${H}" rx="5" fill="#cfa16a"/><rect x="9" y="9" width="${W - 18}" height="${H - 18}" rx="3" fill="#e6c594"/>`,
  lunch: `<rect x="${W / 2 - 26}" y="-9" width="52" height="16" rx="7" fill="#2f7f78"/><rect width="${W}" height="${H}" rx="30" fill="#3f9b92"/><rect x="9" y="9" width="${W - 18}" height="${H - 18}" rx="22" fill="#8fd0c4"/>`,
};
const tray = ([task, by, where, at, kind], r, i) => { const n = r * 7 + i, soup = SOUPS[n % 4], x = (i - (ROWS[r].length - 1) / 2) * (W + GAP) - W / 2, y = 18 + r * (H + GAP + 6); return `<li style="left:${x}px;top:${y}px"><button type="button" data-kind="${kind}" data-by="${NAMES[by]}" aria-label="Tip over ${NAMES[by]}’s soup: ${task}"><svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs><clipPath id="en-tr${n}"><rect x="9" y="9" width="${W - 18}" height="${H - 18}" rx="${{ tray: 15, box: 3, lunch: 22 }[kind]}"/></clipPath></defs>${SHELL[kind]}
    <g transform="translate(182 62)">${FOOD[n % 3]}</g><g transform="translate(120 38)"><circle r="16" fill="#fff" opacity=".85"/><circle r="12" fill="#bfe3f2"/></g><g clip-path="url(#en-tr${n})" fill="${soup}" class="en-tr__s">${blob(n)}</g><g class="en-tr__b"><circle cx="58" cy="62" r="37" fill="#fff"/><circle cx="58" cy="62" r="29" fill="${soup}"/><g fill="#fff" opacity=".5"><circle cx="50" cy="55" r="3"/><circle cx="64" cy="70" r="3"/></g></g></svg>
    <span class="en-tr__n"><i>${treeMark(by)}</i><b>${task}</b><small><i>${treeMark(at)}</i>${where}</small></span></button></li>`; };
const SAYS = { tray: (a) => `<b>Oops. It stays on ${a}’s tray.</b> On your Team’s server every session has a sandbox of its own.`, box: (a) => `<b>${a} had that delivered.</b> A cloud sandbox is made when somebody presses Send, and nobody needs the cloud token.`, lunch: (a) => `<b>${a} eats from a lunch box: somebody’s own laptop.</b> Risky work gets a sandbox there, too.` };
const FIRST = '<b>Three ways to eat, one rule.</b> Go on, tip a soup over.';

export const html = `<div class="en en-tr"><div class="en-stage" style="--h:420"><div class="en-world">${ROWS.map((row, r) => `<ol>${row.map((s, i) => tray(s, r, i)).join('')}</ol>`).join('')}</div></div>${say(FIRST, [FIRST, ...Object.values(SAYS).map((f) => f('Antigravity'))])}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-tr'), told = el.querySelector('.en-say span'), trays = [...el.querySelectorAll('button')].map((b) => ({ b, li: b.parentElement, bowl: b.querySelector('.en-tr__b'), drops: [...b.querySelectorAll('.en-tr__s circle')], at: -99 })); let now = 0, next = 0.9, turn = 0;
  const TURNS = [3, 9, 5, 2, 10, 8, 4], NARROW = [3, 9, 10], END = 4.2;
  const spill = (k) => { if (now - trays[k].at < END) return; trays[k].at = now; const { kind, by } = trays[k].b.dataset; tell(told, SAYS[kind](by)); };
  const scene = timeline({ el, frame(t) {
    now = t; if (!STILL && t > next) { const on = el.offsetWidth < 820 ? NARROW : TURNS; spill(on[turn % on.length]); turn += 1; next = t + 3.1; }
    trays.forEach((s, k) => {
      const u = STILL ? (s.at >= 0 ? 1.5 : -1) : t - s.at; if (u > END + 0.5 && s.idle) return; s.idle = u > END + 0.5 || u < 0;
      // The bowl goes over, the soup runs to the rim, the tray is taken away, and a fresh one comes down.
      const tip = u < 0 || u > 3.4 ? 0 : clamp(u / 0.16), run = u < 0 || u > 3.4 ? 0 : 1 - (1 - clamp((u - 0.08) / 1.1)) ** 3;
      s.bowl.setAttribute('transform', tip ? `translate(${(tip * 16).toFixed(1)} ${(tip * 5).toFixed(1)}) rotate(${(tip * 24).toFixed(1)} 58 62) skewX(${(-tip * 14).toFixed(1)})` : '');
      s.drops.forEach((c) => { const a = +c.dataset.a, r = +c.dataset.r; c.setAttribute('cx', (86 + Math.cos(a) * run * 92 * r).toFixed(1)); c.setAttribute('cy', (78 + Math.sin(a) * run * 62 * r).toFixed(1)); c.setAttribute('r', (run * 92 * r).toFixed(1)); });
      const away = u > 3 && u < 3.4 ? (u - 3) / 0.4 : 0, back = u >= 3.4 && u < 3.8 ? 1 - (u - 3.4) / 0.4 : 0; s.li.style.transform = away || back ? `translateY(${(-(away || back) * 46).toFixed(1)}px)` : ''; s.li.style.opacity = away || back ? 1 - (away || back) : '';
    });
  } });
  trays.forEach((s, k) => { s.b.onclick = () => { next = now + 5; if (STILL) trays.forEach((o) => { o.at = -99; }); spill(k); scene.redraw(); }; });
}
