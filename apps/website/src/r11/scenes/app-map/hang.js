// A mobile like the one over a child's bed, made of the features of the example app. Touch one, and what hangs on the same rod swings along: that is what a
// tester goes through when something changes, each with its reason, and afterwards every one says whether it was reached. The names, reasons and results are
// those of a pull request in the approved design (map-data.js: change and changed). Push any picture yourself.
import { STILL, clamp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, look, move, n, on, reach, round, shadow, stage, tell } from './parts.js';
import { pic } from './pics.js';

const H = 660, W = 212, F = 632;
/** The rods: where each hangs (rod or ceiling, x), how long its string is, and what hangs on it: [feature, x, string]. */
const RODS = [
  { from: null, x: 0, drop: 58, half: 560, hang: [] },
  { from: 0, x: -330, drop: 56, half: 330, hang: [['find', -312, 92], ['filter', -20, 156], ['export', 280, 70]] },
  { from: 0, x: 480, drop: 90, half: 290, hang: [['invite', -240, 104], ['budget', 20, 176], ['split', 262, 78]] },
];
const NAME = { find: 'Find a payment', filter: 'Keep a filter', export: 'Take a month as a file', invite: 'Invite somebody', budget: 'Set a budget', split: 'Split a payment' };
const WHY = { filter: 'This change is about it', find: 'Uses the same list', export: 'Takes what the filter shows' }, GOT = { filter: ['Reached', 'ok'], find: ['Not reached', 'no'], export: ['Reached, not checked', 'so'] };
const SAYS = ['<b>A pull request changes how filters are kept.</b> What hangs on it goes along: three features, and each says why it’s on the list.', '<b>Afterwards, each one says how far it came.</b> One reached. One reached, but Ledger asked for a password, so its file was never checked. One not reached.', '<b>Leave one out, or add another.</b> Three are suggested, and you decide before you start.'];
const cardOf = (id) => { const h = W * 0.625; return `<g class="hg-c" data-id="${id}"><path class="hg-s" d="M0 0v-10"/><g class="hg-k"><path d="${round(-W / 2 - 7, -7, W + 14, h + 54, 14)}" fill="var(--card-hg)"/><g class="hg-pic">${pic(id, [-W / 2, 0, W])}</g><text y="${h + 31}" font-size="${NAME[id].length > 18 ? 20 : 22}">${NAME[id]}</text>${WHY[id] ? `<g class="hg-why"><path d="${round(-W / 2 - 7, h + 54, W + 14, 40, 10)}" fill="#ffd84f"/><text y="${h + 80}" font-size="${WHY[id].length > 24 ? 15.6 : 19}">${WHY[id]}</text></g><g class="hg-got" data-is="${GOT[id][1]}"><path d="${round(-W / 2 - 7, h + 54, W + 14, 40, 10)}"/><text y="${h + 81}" font-size="19">${GOT[id][0]}</text></g>` : ''}</g></g>`; };

export const html = `<div class="hg" data-at="1">${stage('hg__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g fill="var(--dot)">${Array.from({ length: 60 }, (_, i) => `<circle cx="${-960 + (i % 15) * 136 + (((i / 15) | 0) % 2) * 68}" cy="${84 + ((i / 15) | 0) * 146}" r="6"/>`).join('')}</g><path d="M-1000 ${F - 22}h2000v${H - F + 22}h-2000z" fill="var(--floor)"/>
    ${RODS.map((_, i) => `<g class="hg-r" data-r="${i}"><path class="hg-s"/><path class="hg-rod" stroke="#a9683a" stroke-width="11" stroke-linecap="round"/><circle r="9" fill="#7a4a26"/></g>`).join('')}${RODS.flatMap((r) => r.hang.map(([id]) => cardOf(id))).join('')}
    ${shadow(-800, F, 54)}<g transform="translate(-800 ${F})">${figure('codex')}</g>${limbs('codex', -800, F, 'hg-a')}${shadow(890, F, 58)}<g transform="translate(890 ${F}) scale(.96)">${figure('maya')}</g>${limbs('maya', 890, F, 'hg-m')}`)}
  ${keys('A change', ['Change the filter', 'See what it reached'], 1)}${line(SAYS, 1)}</div>`;

export function mount(host) {
  const el = host.querySelector('.hg'), g = (q) => [...el.querySelectorAll(q)], ks = g('.am-k button'), text = el.querySelector('.am-l > span'), st = el.querySelector('.am-s'), svg = el.querySelector('svg'), rods = g('.hg-r'), cards = Object.fromEntries(g('.hg-c').map((c) => [c.dataset.id, c])), a = el.querySelector('.hg-a'), m = el.querySelector('.hg-m');
  // Each rod and each card is a pendulum: an angle, its speed, and how fast it swings.
  const rod = RODS.map(() => ({ a: 0, v: 0 })), sway = Object.fromEntries(Object.keys(cards).map((id, i) => [id, { a: 0, v: 0, w: 5.2 + (i % 3) * 0.7 }]));
  let at = 1, since = 0, held = false, touched = '', scene;
  const push = (id, k = 1) => { const r = RODS.findIndex((x) => x.hang.some((h) => h[0] === id)), i = RODS[r].hang.findIndex((h) => h[0] === id), side = RODS[r].hang[i][1] < 0 ? -1 : 1; sway[id].v += 1.7 * k; rod[r].v += 0.34 * side * k; rod[0].v += (r === 1 ? -0.09 : 0.09) * k; RODS[r].hang.forEach(([o]) => { if (o !== id) sway[o].v += 1.05 * k; }); };
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = i; press(ks, i); tell(text, SAYS[i], held); touched = i ? touched : ''; if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); });
  Object.entries(cards).forEach(([id, c]) => { c.addEventListener('pointerdown', () => { if (!STILL) push(id); }); });
  look(st, -330); put(STILL ? 1 : 0); if (!STILL) since = -0.35;
  function place(rodI) { // the rod's own middle, from what it hangs on
    const r = RODS[rodI]; if (r.from === null) return [r.x, r.drop]; const p = place(r.from), q = rod[r.from].a; return [p[0] + Math.cos(q) * r.x, p[1] + Math.sin(q) * r.x + r.drop]; }
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [4.2, 1e9][at]) put(at + 1);
    if (at === 0 && !touched && since > 0.55) { touched = 'filter'; push('filter', 1.15); }
    if (!STILL) { for (const r of rod) { r.v += (-r.a * 7 - r.v * 0.9) * dt; r.a = clamp(r.a + r.v * dt, -0.16, 0.16); } for (const s of Object.values(sway)) { s.v += (-s.a * s.w * s.w - s.v * 0.75) * dt; s.a = clamp(s.a + s.v * dt, -0.5, 0.5); } }
    rods.forEach((node, i) => { const r = RODS[i], [x, y] = place(i), k = rod[i].a, dx = Math.cos(k) * r.half, dy = Math.sin(k) * r.half; const top = r.from === null ? [r.x, -10] : [x, y - r.drop]; node.children[0].setAttribute('d', `M${n(top[0])} ${n(top[1])}L${n(x)} ${n(y)}`); node.children[1].setAttribute('d', `M${n(x - dx)} ${n(y - dy)}L${n(x + dx)} ${n(y + dy)}`); move(node.children[2], `translate(${n(x)} ${n(y)})`); });
    RODS.forEach((r, ri) => { const [x, y] = place(ri), k = rod[ri].a; r.hang.forEach(([id, hx, drop], i) => { const px = x + Math.cos(k) * hx, py = y + Math.sin(k) * hx, s = sway[id].a + (STILL ? 0 : Math.sin(t * 0.9 + i * 2 + ri) * 0.012), node = cards[id]; const cx = px + Math.sin(s) * drop, cy = py + Math.cos(s) * drop; node.children[0].setAttribute('d', `M${n(px)} ${n(py)}L${n(cx)} ${n(cy)}`); move(node.children[1], `translate(${n(cx)} ${n(cy)}) rotate(${n(-s * 26)})`); }); });
    const near = at === 0 && since < 0.75; const [al, ar] = a.children, [ml, mr] = m.children; reach(al, 'codex', -800, F, -1, -846, F - 24); reach(ar, 'codex', -800, F, 1, ...(at ? [-752, F - 126 + (STILL ? 0 : Math.sin(t * 2) * 4)] : [-742, F - 150 - (near ? Math.max(0, Math.sin(since * 6)) * 22 : 0)])); reach(ml, 'maya', 890, F, -1, 848, F - 66); reach(mr, 'maya', 890, F, 1, 936, F - 66);
    on(el, 'data-swing', at === 0 && since > 0.5);
  } });
  svg.style.touchAction = 'pan-y'; return scene;
}
