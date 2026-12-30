// "Can I help you?" "Just looking, thanks." A furniture shop, and you open every cupboard although you only look. A project is open like this shop: you
// look into any folder and nobody starts to work. The four who would love to help go back to their places, until you ask one of them.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, press, timeline } from '../scene.js';
import { bot, lift } from './bots.js';
import { figure, keys, says, stage, walk, wide } from './parts.js';

const CUPS = [
  { x: -468, name: 'README.md', c: '#4f8a83', d: '#40736d', page: '<b>README.md</b>Bread by post, from Rye &amp; Co. Start it with pnpm dev.<small>Last commit in May · Maya</small>' },
  { x: -158, name: 'src', c: '#c8674a', d: '#ab543a', page: '<b>src/cart.ts</b><code>export const total = (cart) =>\n  cart.items.reduce(\n    (sum, i) => sum + i.cents)</code><small>Last commit three weeks ago · Jonas</small>' },
  { x: 152, name: 'tests', c: '#5a75a8', d: '#48608e', page: '<b>tests/checkout.test.ts</b><code>it(\'keeps the <em>postcode</em>\', …)\nit(\'adds up in cents\', …)</code><small>Last commit yesterday · Codex</small>' },
  { x: 462, name: 'docs', c: '#d9a441', d: '#bd8a2f', page: '<b>docs/delivery.md</b>Rye goes out on Tuesdays and Fridays. Cakes don’t travel.<small>Last commit in March · Priya</small>' },
];
const FOUND = ['<b>src/checkout.ts</b><code>if (!<em>postcode</em>) return ask()</code>', '<b>tests/checkout.test.ts</b><code>it(\'keeps the <em>postcode</em>\')</code>'];
const door = (c, n) => `<g class="fs-d fs-d--${n}"><rect x="${n === 1 ? -96 : 1}" y="150" width="95" height="256" rx="4" fill="${c.c}"/><rect x="${n === 1 ? -84 : 13}" y="164" width="71" height="104" rx="3" fill="${c.d}"/><rect x="${n === 1 ? -84 : 13}" y="282" width="71" height="110" rx="3" fill="${c.d}"/><circle cx="${n === 1 ? -9 : 10}" cy="278" r="5" fill="#f3dfae"/></g>`;
const cup = (c, i) => `<g transform="translate(${c.x} 0)"><g class="fs__c" data-i="${i}"><rect x="-108" y="136" width="216" height="284" rx="8" fill="${c.d}"/><path d="M-92 420v16M92 420v16" stroke="${c.d}" stroke-width="16"/><g class="fs-in"><rect x="-96" y="150" width="192" height="256" fill="#33241c"/><path d="M-96 238H96M-96 322H96" stroke="${c.d}" stroke-width="8"/>${[[-80, 332, 8, 70, '#e8b84a'], [-68, 340, 10, 62, '#d8574b'], [-54, 334, 9, 68, '#8fc0a0'], [30, 366, 44, 36, '#fffaf0'], [36, 354, 40, 12, '#e58a63'], [-76, 256, 60, 60, '#fffaf0'], [40, 262, 12, 54, '#7a6fb5'], [56, 268, 12, 48, '#5aa9f5']].map(([x, y, w, h, f]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="${f}"/>`).join('')}</g>${door(c, 1)}${door(c, 2)}</g></g>`;
const MORE = [[-790, 200, '#8d6b9e', '#745582'], [-1050, 200, '#7a8f5a', '#647747'], [782, 200, '#a5614f', '#894d3d'], [1040, 200, '#4d8296', '#3c6b7d']].map(([x, , c, d]) => `<g transform="translate(${x} 0)"><rect x="-108" y="136" width="216" height="284" rx="8" fill="${d}"/><path d="M-92 420v16M92 420v16" stroke="${d}" stroke-width="16"/>${door({ c, d }, 1)}${door({ c, d }, 2)}</g>`).join('');
const SIGN = '<path d="M-150 0v26M150 0v26" stroke="#8a5f3a" stroke-width="5"/><rect x="-196" y="24" width="392" height="66" rx="10" fill="#7b3f2c"/><rect x="-188" y="32" width="376" height="50" rx="6" fill="none" stroke="#f3dfae" stroke-width="2"/><path d="M-164 46h16l7 8h22v18h-45z" fill="none" stroke="#f3dfae" stroke-width="4" stroke-linejoin="round"/><text x="-104" y="68" font-size="27" font-weight="600" fill="#fff6e0">rye-shop</text><text x="20" y="67" font-size="19" fill="#f3dfae">on your laptop</text>';
const STAFF = [{ id: 'claude', home: -314, ask: -96, say: 'Can I help you?' }, { id: 'codex', home: 6, ask: 108, say: 'We have it in blue, too!' }, { id: 'antigravity', home: 314, ask: 204, say: '' }, { id: 'opencode', home: 556, ask: 296, say: '' }];
const Z = '<g class="fs-z"><path d="M52-178h16l-16 20h16" fill="none" stroke="var(--fg)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></g>';

const LOOK = '<b>Nobody starts to work.</b> The folder is open, and your agents stay where they are.', READ = '<b>Read it, change it, commit it.</b> There is no session, and no agent woke up.', FIND = '<b>“postcode” is in two files.</b> The search runs through the folder on that computer.', HELP = '<b>You asked, so one comes.</b> That is a session, and it starts in this folder.';
const KEYS = ['README.md', 'src', 'tests', 'docs', 'Find “postcode”', 'Ask for help'];
export const html = `<div class="fs" data-m="1">${stage('fs__s', `${wide('', 490, `<rect x="-1300" width="2600" height="436" fill="var(--wall)"/><path d="${Array.from({ length: 33 }, (_, i) => `M${-1290 + i * 80} 0v420`).join('')}" stroke="var(--stripe)" stroke-width="30"/><rect x="-1300" y="420" width="2600" height="70" fill="var(--floor)"/><path d="M-1300 448h2600M-1300 470h2600" stroke="var(--floor-2)" stroke-width="3"/>${SIGN}${MORE}${CUPS.map(cup).join('')}`)}
  ${CUPS.map((c) => `<p class="fs__t" style="--x:${c.x}px">${c.name}</p>`).join('')}${CUPS.map((c, i) => `<div class="fs__p" style="--x:${c.x}px"${i === 1 ? ' data-on' : ''}>${c.page}</div>`).join('')}
  ${STAFF.map((s) => bot(s.id, '', Z)).join('')}<div class="fs__who">${figure('ben')}</div>
  ${says(STAFF[0].say, -96, 288, { side: 'l', cls: 'fs__a' })}${says(STAFF[1].say, 116, 288, { cls: 'fs__b' })}${says('Just looking, thanks.', 0, 252, { cls: 'fs__c1' })}${says('Of course!', 0, 292, { side: 'l', cls: 'fs__d1' })}`)}
  <div class="pj-f">${keys('Look into the project', KEYS, 1)}<p class="ed-reserve"><span>${READ}</span>${reserveHTML([LOOK, READ, FIND, HELP])}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.fs'), pan = el.querySelector('.pj-w'), who = el.querySelector('.fs__who'), man = who.firstElementChild, staff = [...el.querySelectorAll('.pj-bot')].map((n, i) => ({ ...STAFF[i], n, x: STAFF[i].ask + (i % 2 ? 260 : -260) })), cups = [...el.querySelectorAll('.fs__c')], pages = [...el.querySelectorAll('.fs__p')], buttons = [...el.querySelectorAll('.pj-k button')], line = el.querySelector('.pj-f p span'), [A, B, C, D] = ['a', 'b', 'c1', 'd1'].map((k) => el.querySelector(`.fs__${k}`));
  // 'rush' is the beginning; 0 to 3 is a cupboard; 4 finds a word; 5 asks for help.
  let mode = STILL ? 1 : 'rush', held = false, since = 0, x = -30, step = 0, view = 0, last = '';
  const own = pages.map((p) => p.innerHTML), tell = (s) => { if (s !== last) { last = s; line.innerHTML = s; } };
  const be = (m) => { mode = m; since = 0; press(buttons, m === 'rush' ? -1 : m); const open = m === 'rush' || m === 5 ? [] : m === 4 ? [1, 2] : [m]; cups.forEach((c, i) => c.toggleAttribute('data-open', open.includes(i))); pages.forEach((p, i) => { p.toggleAttribute('data-on', open.includes(i)); const text = m === 4 && open.includes(i) ? FOUND[i - 1] : own[i]; if (open.includes(i) && p.innerHTML !== text) p.innerHTML = text; }); tell(m === 'rush' ? LOOK : m === 4 ? FIND : m === 5 ? HELP : READ); };
  const scene = timeline({ el, len: 1e6, frame(t, dt) {
    since += dt; const PLAN = ['rush', 1, 2, 4, 5], LAST = { rush: 2.9, 5: 3.4 };
    if (!held && !STILL && since > (LAST[mode] ?? 3)) be(PLAN[(PLAN.indexOf(mode) + 1) % PLAN.length]);
    const spot = mode === 'rush' ? 0 : mode === 5 ? -66 : mode === 4 ? -4 : CUPS[mode].x + (mode === 3 ? -108 : 108), d = clamp(spot - x, -470 * dt, 470 * dt), go = Math.abs(d) > 0.3; if (STILL) x = spot; else x += d; step += Math.abs(d) * 0.05; walk(man, go ? step : 0, go ? 1 : 0); who.style.transform = `translate(${x.toFixed(1)}px, ${(go ? -Math.abs(Math.sin(step)) * 5 : 0).toFixed(1)}px)`;
    const rush = mode === 'rush' && since < 1.75;
    staff.forEach((s, i) => { const to = rush ? s.ask : mode === 5 && !i ? -158 : s.home, k = clamp(to - s.x, -760 * dt, 760 * dt), run = Math.abs(k) > 0.6; s.x = STILL ? to : s.x + k; s.n.toggleAttribute('data-run', run); s.n.toggleAttribute('data-nap', !run && !rush && !(mode === 5 && !i)); s.n.style.transform = `translateX(${s.x.toFixed(1)}px)`; lift(s.n, rush ? 0.62 + Math.sin(t * 14 + i) * 0.16 : mode === 5 && !i && !run ? 0.5 + Math.sin(t * 9) * 0.1 : 0); });
    A.toggleAttribute('data-on', rush && since > 0.25); B.toggleAttribute('data-on', rush && since > 0.6); C.toggleAttribute('data-on', mode === 'rush' && since > 1.4); D.toggleAttribute('data-on', mode === 5 && (since > 0.7 || STILL)); D.style.setProperty('--x', '-158px');
    const phone = innerWidth < 820, half = innerWidth / 2 / (phone ? 0.7 : 1), far = clamp(610 - half, 0, 610), at = mode === 'rush' || mode === 5 ? 0 : mode === 4 ? CUPS[1].x + 20 : CUPS[mode].x, want = clamp(-at, -far, far); view = STILL ? want : view + (want - view) * Math.min(1, dt * 6); pan.style.marginLeft = `${(view * (phone ? 0.7 : 1)).toFixed(1)}px`;
  } });
  const pick = (i) => { held = true; line.setAttribute('aria-live', 'polite'); be(i); if (STILL) scene.redraw(); };
  buttons.forEach((b, i) => { b.onclick = () => pick(i); }); cups.forEach((c, i) => { c.onclick = () => pick(i); }); be(mode); if (STILL) scene.redraw();
}
