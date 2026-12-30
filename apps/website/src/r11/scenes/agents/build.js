// One shop page, cut into the four pieces of the lead's plan. Each piece belongs to an agent and lies there empty until you approve;
// then all four come alive at once, each with its agent's mark working in it. The basket waits for the products, the help comes
// last. When all are back, the lead pushes the pieces together and there is one page.
import { mark } from '../markup.js';
import { STILL, clamp, lerp, set, timeline } from '../scene.js';

/** `after` is the piece it waits for, `pace` the seconds one part takes, `at` where the piece drifts while it is still on its own. */
const PIECES = [
  { id: 'claude', key: 'top', name: 'Claude Code', task: 'The welcome', plan: 'Starts right away', branch: 'feat/welcome', pace: 1.05, back: 'PR ready, 12 tests passed' },
  { id: 'codex', key: 'goods', name: 'Codex', task: 'The products', plan: 'Starts right away', branch: 'feat/products', pace: 0.78, back: 'PR ready, 31 tests passed', asks: 4 },
  { id: 'antigravity', key: 'cart', name: 'Antigravity', task: 'The basket', plan: 'After the products', wait: 'Waits for the products', branch: 'feat/basket', pace: 0.85, after: 1, back: 'PR ready, 22 tests passed' },
  { id: 'opencode', key: 'help', name: 'OpenCode', task: 'The help', plan: 'Last, when the rest is in', wait: 'Waits for the rest', branch: 'feat/help', pace: 0.9, after: 2, back: 'PR ready, links checked' },
];
const LOAF = '<svg viewBox="0 0 120 84"><path d="M8 50c0-22 24-36 52-36s52 14 52 36c0 14-9 20-20 20H28C17 70 8 64 8 50z" fill="#c9772f"/><path d="M8 50c0-22 24-36 52-36s52 14 52 36c0 3-.500 6-2 8-5-16-25-27-50-27S15 42 10 58c-1.500-2-2-5-2-8z" fill="#e09a4e"/><path d="M36 27c5 5 8 11 8 18M58 22c5 5 8 12 8 20M80 25c4 5 7 11 7 17" fill="none" stroke="#f7ddb4" stroke-width="4.500" stroke-linecap="round"/></svg>';
const BUN = '<svg viewBox="0 0 120 84"><ellipse cx="60" cy="48" rx="40" ry="29" fill="#b8632a"/><ellipse cx="60" cy="42" rx="40" ry="28" fill="#dd9850"/><path d="M60 43c4-6 13-1 9 6-5 9-22 6-23-5-1-14 20-20 31-10 13 12 5 31-14 32" fill="none" stroke="#8c451a" stroke-width="5" stroke-linecap="round"/><g fill="#fff6e4"><circle cx="38" cy="34" r="2.200"/><circle cx="50" cy="24" r="2.200"/><circle cx="80" cy="30" r="2.200"/><circle cx="90" cy="44" r="2.200"/><circle cx="34" cy="50" r="2.200"/></g></svg>';
const CAKE = '<svg viewBox="0 0 120 84"><path d="M24 34h72v32a6 6 0 0 1-6 6H30a6 6 0 0 1-6-6z" fill="#d98a4a"/><path d="M24 50h72v7H24z" fill="#fff3df"/><path d="M20 30c0-6 5-9 10-9h60c5 0 10 3 10 9 0 8-5 12-10 8-4 8-13 8-16 0-4 7-13 7-16 0-3 8-13 8-17 0-5 5-21 3-21-8z" fill="#fff8ec"/><g fill="#e2764a"><circle cx="46" cy="18" r="5"/><circle cx="62" cy="15" r="5"/><circle cx="77" cy="18" r="5"/></g></svg>';
const part = (html, cls = '', tag = 'span') => `<${tag} class="p ${cls}" data-p>${html}</${tag}>`;
/** What every piece is made of, in the order its agent builds it. */
const INSIDE = {
  top: `${part('', 'shp__aw')}<span class="shp__nav">${part('Rye &amp; Co.', 'shp__logo')}${part('Bread', '')}${part('Cakes', '')}${part('Opening hours', '')}</span>${part('Fresh at seven.', 'shp__h')}${part('Order until noon, pick it up tomorrow.', 'shp__sub')}${part('See what we bake', 'shp__btn')}${part(LOAF, 'shp__loaf')}`,
  goods: [[LOAF, 'Rye loaf', '€5.40'], [BUN, 'Cinnamon bun', '€3.50'], [CAKE, 'Carrot cake', '€38.00']].map(([pic, name, price]) => `<span class="shp__g">${part(pic, 'shp__pic')}${part(name, 'shp__n')}${part(price, 'shp__pr')}</span>`).join(''),
  cart: `${part('Your basket', 'shp__t')}${part('<span>2 cinnamon buns</span><b>€7.00</b>', 'shp__r')}${part('<span>1 rye loaf</span><b>€5.40</b>', 'shp__r')}${part('<span>Total</span><b>€12.40</b>', 'shp__r shp__sum')}${part('Order for tomorrow', 'shp__btn')}`,
  help: `${part('Open on Sundays?', 'shp__q')}${part('No, we bake again on Monday.', 'shp__a')}${part('Ask us something', 'shp__f')}`,
};
const SAYS = {
  plan: 'The lead’s plan. Nothing starts before you say so.', run: 'Approved. Each of them builds in a worktree of its own.',
  ask: 'Codex asks: prices with cents? The lead knows. It’s in the brief.', join: 'All four are back. The lead puts them together.', done: 'One page. The lead has marked it ready for your review.',
};
const KEYS = { plan: 'Approve and start', run: 'Building…', done: 'See it again' };

export const html = `<div class="shp" data-s="done"><div class="shp__plan"><header>${mark('claude')}<h3>The plan</h3></header>
    <ol>${PIECES.map((p) => `<li data-e="${p.id}" data-s="done"><i>${mark(p.id)}</i><b>${p.task}</b><span>${p.name}</span><em>${p.back}</em></li>`).join('')}</ol>
    <p class="shp__says" aria-live="polite">${SAYS.done}</p><button type="button" class="go">${KEYS.done}</button></div>
  <div class="shp__w"><p class="shp__bar" aria-hidden="true"><i></i><i></i><i></i><span>rye.example.com</span></p>
    <div class="shp__p">${PIECES.map((p) => `<div class="shp__z shp__z--${p.key}" data-e="${p.id}" data-s="done"><div class="shp__in" aria-hidden="true">${INSIDE[p.key]}</div><p class="shp__wait"><i aria-hidden="true">${mark(p.id)}</i><b>${p.task}</b><span>${p.plan}</span></p><code>${p.branch}</code></div>`).join('')}
      ${PIECES.map((p) => `<i class="shp__m" data-e="${p.id}" aria-hidden="true">${mark(p.id)}</i>`).join('')}<p class="shp__ask" aria-hidden="true">Prices with cents?</p></div></div></div>`;

const OWN = 0.6, YOURS = 5, THINKS = 1.7, REST = 7;

export function mount(host) {
  const el = host.querySelector('.shp'), page = el.querySelector('.shp__p'), says = el.querySelector('.shp__says'), key = el.querySelector('button'), ask = el.querySelector('.shp__ask'), rows = [...el.querySelectorAll('.shp__plan li')], zones = [...el.querySelectorAll('.shp__z')], marks = [...el.querySelectorAll('.shp__m')];
  const all = PIECES.map((piece, i) => ({ piece, row: rows[i], zone: zones[i], mark: marks[i], note: rows[i].querySelector('em'), wait: zones[i].querySelector('.shp__wait span'), parts: [...zones[i].querySelectorAll('[data-p]')], spots: [], home: [0, 0], x: 0, y: 0, shown: -1 }));
  // When each piece starts and ends, in seconds after you approve.
  const times = []; all.forEach(({ piece, parts }, i) => { const from = piece.after === undefined ? 0.5 : times[piece.after][1] + 0.5; times[i] = [from, from + parts.length * piece.pace + (piece.asks ? THINKS : 0)]; });
  const over = Math.max(...times.map(([, end]) => end)); let started = STILL ? 0.01 : 0, wait = OWN, wide = 0;
  const measure = () => {
    wide = page.clientWidth; const box = page.getBoundingClientRect();
    all.forEach((a) => { const z = a.zone, zx = z.offsetLeft, zy = z.offsetTop, zr = z.getBoundingClientRect(); a.home = [zx + z.offsetWidth / 2, zy + z.offsetHeight / 2]; a.spots = a.parts.map((p) => { const r = p.getBoundingClientRect(); return [zx + r.left - zr.left + Math.min(r.width, 150) + 6, zy + r.top - zr.top + r.height / 2 + 8]; }); }); return box;
  };
  const scene = timeline({ el, still: 200, frame(t, dt) {
    if (page.clientWidth !== wide || !dt) measure();
    if (!STILL) { if (!started && t > wait) started = t; else if (started && t > started + over + 1.6 + REST) { started = 0; scene.t = 0; t = 0; } }
    const run = started ? t - started : -1; let asking = false;
    all.forEach((a, i) => {
      const { piece } = a, [from, end] = times[i], stop = piece.asks ? from + piece.asks * piece.pace : Infinity, asks = run > stop && run < stop + THINKS, own = run - from - (run > stop ? Math.min(THINKS, run - stop) : 0);
      const n = run < from ? 0 : Math.min(a.parts.length, Math.floor(own / piece.pace + 0.35)), state = run >= end ? 'done' : asks ? 'ask' : run >= from ? 'run' : started ? 'wait' : 'plan'; asking ||= asks;
      if (n !== a.shown) { a.shown = n; a.parts.forEach((p, k) => p.classList.toggle('is-off', k >= n)); }
      if (a.zone.dataset.s !== state) { a.zone.dataset.s = state; a.row.dataset.s = state; set(a.note, state === 'done' ? piece.back : state === 'run' ? 'Building' : state === 'ask' ? 'Asks the lead' : state === 'wait' ? piece.wait || piece.plan : piece.plan); set(a.wait, state === 'wait' ? piece.wait || piece.plan : piece.plan); }
      // The mark stands on what its agent is making right now, and works on it.
      const on = state === 'run' || state === 'ask', k = clamp(Math.floor(own / piece.pace), 0, a.parts.length - 1), [x, y] = on ? a.spots[k] || a.home : a.home, pull = clamp(dt * 9);
      if (!on) { a.x = x; a.y = y; } else { a.x = lerp(a.x, x, pull); a.y = lerp(a.y, y, pull); }
      a.mark.toggleAttribute('data-on', on); a.mark.style.transform = `translate(${a.x.toFixed(1)}px, ${(a.y + (on && !asks ? Math.sin(t * 11 + i) * 2.4 : 0)).toFixed(1)}px) translate(-50%, -50%) rotate(${on && !asks ? (Math.sin(t * 7 + i * 2) * 7).toFixed(1) : 0}deg)`;
    });
    ask.toggleAttribute('data-on', asking); if (asking) ask.style.transform = `translate(${(all[1].x + 20).toFixed(1)}px, ${(all[1].y - 58).toFixed(1)}px)`;
    const phase = run < 0 ? 'plan' : run > over + 1.5 ? 'done' : run > over + 0.4 ? 'join' : 'run'; if (el.dataset.s !== phase) { el.dataset.s = phase; set(key, KEYS[phase] || KEYS.run); }
    set(says, SAYS[asking ? 'ask' : phase]); key.inert = phase === 'run' || phase === 'join';
  } });
  key.onclick = () => { if (el.dataset.s === 'plan') { started = STILL ? 0.01 : scene.t; if (STILL) scene.t = 200; } else { started = 0; wait = YOURS; scene.t = 0; } scene.redraw(); };
}
