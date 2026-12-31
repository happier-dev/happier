// An armful of flowers, tipped onto a table: all your open changes at once. An agent sorts them into three bunches with a card each. A twig that carries two
// blossoms is cut, because a part of a file can go into another commit than the rest. As long as no ribbon is tied you can move a flower to another bunch or
// leave it on the table. Then the ribbons are tied, one after the other: those are the commits. The nettle belonged to nobody, so it stays where it is.
// Truth: components/sessions/files/commits (commitProposal.ts, CommitProposalView.tsx) and docs code/git, "Propose a sequence of commits".
import { STILL, clamp, ease, hash, lerp, outExpo, timeline } from '../scene.js';
import { arm, arms, at, figure, line, n, pass, says, stage, tell } from './parts.js';

const H = 650, UP = 76, TABLE = 316, TIE = 412, X = [-232, 0, 232], L = 152;
const petals = (count, d, fill) => `<g fill="${fill}">${Array.from({ length: count }, (_, i) => `<path d="${d}" transform="rotate(${(i * 360) / count})"/>`).join('')}</g>`;
/** The heads, all with their stem below them. */
const HEAD = {
  red: '<path d="M-25-20q-6 46 25 46t25-46q-9 3-13 11-4-14-12-19-8 5-12 19-4-8-13-11z" fill="#dc4a3e"/><path d="M-12-9q-3 24 12 35 15-11 12-35-4-14-12-19-8 5-12 19z" fill="#ef6b5c"/>',
  yellow: `${petals(9, 'M0 0q-13-16 0-31 13 15 0 31z', '#f4bd2d')}<circle r="11" fill="#a86a1c"/><circle r="6" fill="#7d4a10"/>`,
  blue: `${petals(10, 'M0 0l-8-25 5 5 3-8 3 8 5-5z', '#5a7bea')}<circle r="8" fill="#3b51b8"/>`,
  daisy: `${petals(13, 'M0 0q-8-18 0-32 8 14 0 32z', '#fffdf6')}<circle r="11" fill="#f5b921"/>`,
};
const LEAF = '<path d="M0-52q-26-6-30-32 26 0 30 32z" fill="#5b9a4c"/>';
const flower = (kind) => `<g class="gf-fl"><path d="M0 0v-${L}" stroke="#4f8a45" stroke-width="6" stroke-linecap="round"/>${LEAF}<g transform="translate(0 -${L})">${HEAD[kind]}</g></g>`;
/** Every flower: its kind and bunch, how it leans in the bunch, and where its stem ends and how it lies on the heap. The last red and the last yellow one grow on one twig. */
const TWIG = [14, 458], FLOWERS = ['red', 'yellow', 'blue'].flatMap((kind, b) => [-29, -10, 26, 9].map((lean, i) => ({ kind, b, lean, heap: i === 3 && b < 2 ? [...TWIG, b ? 34 : -22] : [lerp(-190, 190, hash(b * 4 + i, 3)), lerp(372, 486, hash(b * 4 + i, 5)), (hash(b * 4 + i, 8) > 0.5 ? 1 : -1) * lerp(56, 104, hash(b * 4 + i, 9))] })));
const CARDS = [['Winter sale in the cart', '3 files'], ['Round prices', '2 files and a part'], ['Gift wrap in blue', '4 files']];
const paper = (x) => `<g class="gf-tail" transform="translate(${x} ${TIE})"><path d="M-14 0l-20 42M-4 0l-6 48M6 0l8 46M14 0l22 40" stroke="#4f8a45" stroke-width="6" stroke-linecap="round"/></g>`;
const cone = (x) => `<g class="gf-cone" transform="translate(${x} ${TIE})"><path d="M-84-104q84 26 168 0l-62 112q-22 8-44 0z" fill="var(--paper)"/><path d="M-84-104q50 15 92 13L-8 11q-8 0-14-3z" fill="var(--paper-2)"/></g>`;
const BOW = '<path d="M-26-7h52v15h-52z" fill="#c23a6b"/><path d="M0 0q-34-30-42-8t42 8q34-30 42-8t-42 8z" fill="#e0527f"/><path d="M-4 4l-18 34 12-3 6 9 6-38zM4 4l18 34-12-3-6 9-6-38z" fill="#c23a6b"/><circle r="8" fill="#f07ba0"/>';
const NETTLE = '<path d="M0 0q-60-10-150 2" fill="none" stroke="#476b35" stroke-width="6" stroke-linecap="round"/><g fill="#5f8a3d"><path d="M-40-2q-4-24-30-28 0 22 30 28zM-52 0q-4 24-32 26 4-20 32-26zM-88-2q-4-24-30-26 0 20 30 26zM-98 0q-4 22-30 24 2-20 30-24zM-138 0q-10-18-32-12 8 16 32 12z"/></g>';
const claude = arms('claude'), ana = arms('ana'), AG = [-500, 372], AN = [500, 410];

const OPEN = '<b>Three bunches, a card on each.</b> One twig carried two blossoms, so it was cut. Nothing is committed yet.', MOVED = (i) => `<b>The daisy is in number ${i + 1}.</b> Move it on, or leave it there.`, TABLED = '<b>The daisy stays on the table.</b> It is in no commit, and it isn’t lost.', TYING = '<b>One at a time.</b> Your hooks and your signing run for each of them.', DONE = '<b>Three commits, in this order.</b> Nothing was pushed, and the nettle is still on the table.';
export const html = `<div class="gf" data-daisy="2" data-done>${stage('gf__s', H - UP, `<g transform="translate(0 -${UP})"><path d="M-1000 0h2000v${TABLE + 8}h-2000z" fill="var(--wall)"/><g fill="var(--shelf)"><path d="M-1000 164h600v13h-600zM400 164h600v13h-600z"/></g>${[-930, -800, -670, -540, 540, 670, 800, 930].map((x, i) => `<g transform="translate(0 72)"><path d="M${x - 30} ${i % 2 ? 40 : 52}h60l-8 ${i % 2 ? 52 : 40}h-44z" fill="${['#c9764f', '#5f8fae', '#d9b26a', '#8e6fa8'][i % 4]}"/><path d="M${x} ${i % 2 ? 40 : 52}q-30-20-22-44M${x} ${i % 2 ? 40 : 52}q4-30 26-42M${x} ${i % 2 ? 40 : 52}v-40" stroke="#4f8a45" stroke-width="7" fill="none" stroke-linecap="round"/></g>`).join('')}
    <g transform="translate(${AG.join(' ')}) scale(1.1)">${figure('claude', { legs: false })}</g><g transform="translate(${AN.join(' ')})">${figure('ana', { legs: false })}</g>
    <path d="M-1000 ${TABLE}h2000v${H - TABLE - 34}h-2000z" fill="var(--table)"/><path d="M-1000 ${H - 34}h2000v34h-2000z" fill="var(--edge)"/><g class="gf-arms" fill="none" stroke-linecap="round"><path stroke="${claude.sleeve}" stroke-width="${claude.w * 1.1}" d="${arm(AG[0] + 35, AG[1] - 82, -404, 352, 76, 1)}"/><path stroke="${claude.sleeve}" stroke-width="${claude.w * 1.1}" d="${arm(AG[0] - 35, AG[1] - 82, -560, 356, 70, -1)}"/><path class="gf-point" stroke="${ana.sleeve}" stroke-width="${ana.w}" d="${arm(AN[0] - 28, AN[1] - 130, 392, 280, 118, -1)}"/></g>
    <g class="gf-net"><g transform="translate(118 602)">${NETTLE}</g></g>${X.map(paper).join('')}${FLOWERS.map((f) => flower(f.kind)).join('')}${flower('daisy')}${X.map(cone).join('')}${X.map((x) => `<g class="gf-bow" transform="translate(${x} ${TIE + 2})">${BOW}</g>`).join('')}
    <g class="gf-snip" style="opacity:0"><path d="M0 0l56 52M0 0l16 74" stroke="#c3cad6" stroke-width="9" stroke-linecap="round"/><circle cx="68" cy="64" r="15" fill="none" stroke="#e2573f" stroke-width="8"/><circle cx="20" cy="90" r="15" fill="none" stroke="#e2573f" stroke-width="8"/></g></g>`,
  `${CARDS.map(([name, size], i) => `<p class="gf__c" ${at(X[i], TIE + 62 - UP)}><i>${i + 1}</i><b>${name}</b><small>${size}</small></p>`).join('')}<p class="gf__left" ${at(168, 606 - UP)}>Left out. It stays in your folder.</p>${says('The daisy goes with the blue ones.', 250, 168 - UP, 'gf__ana')}`)}
  <div class="gi-k" role="group" aria-label="Three proposed commits"><button type="button" disabled>Move the daisy</button><button type="button" disabled>Create 3 commits</button><button type="button">Start again</button></div>${line([DONE, OPEN, MOVED(0), MOVED(1), MOVED(2), TABLED, TYING])}</div>`;

/** Seconds: the heap is cut and sorted, the daisy is moved, the ribbons are tied, and a rest. */
const SNIP = 0.35, SORT = 0.75, READY = 2.3, MOVE = 3.5, TIE_AT = 5, EACH = 0.55, END = 9.6;
const bunch = (b, lean, long = 0) => [X[b] + Math.sin((lean * Math.PI) / 180) * 6, TIE - 2 - long, lean];
/** Where the daisy ends up: in one of the bunches or, last, on the table. */
const DAISY = [bunch(0, 3, 44), bunch(1, 3, 44), bunch(2, 3, 44), [-250, 604, 82]];
const mix = (a, b, k, up = 0) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k) - Math.sin(k * Math.PI) * up, lerp(a[2], b[2], k)];
export function mount(host) {
  const $ = (q) => host.querySelector(q), el = $('.gf'), all = [...el.querySelectorAll('.gf-fl')], daisy = all.pop(), cones = [...el.querySelectorAll('.gf-cone')], tails = [...el.querySelectorAll('.gf-tail')], bows = [...el.querySelectorAll('.gf-bow')], cards = [...el.querySelectorAll('.gf__c')], snip = $('.gf-snip'), say = $('.gf__ana'), point = $('.gf-point'), text = $('.gi-l > span'), [move, make, again] = el.querySelectorAll('.gi-k button');
  DAISY[3][1] = innerWidth < 820 ? 678 : 604; // on a phone the cards are taller, so the table reaches further down
  let v = STILL ? 60 : 0, held = false, where = 2, from = DAISY[2], moved = -9, tied = STILL ? -60 : Infinity;
  const place = (g, [x, y, a]) => g.setAttribute('transform', `translate(${n(x)} ${n(y)}) rotate(${n(a)})`), k0 = () => ease((v - moved) / 0.55), here = () => mix(from, DAISY[where], k0(), 130);
  const state = (open) => { move.disabled = make.disabled = !open; el.toggleAttribute('data-done', !open); };
  const go = (i) => { from = here(); where = i; moved = STILL ? -9 : v; el.dataset.daisy = i; };
  function restart() { where = 0; from = DAISY[0]; moved = -9; v = STILL ? 60 : 0; tied = Infinity; el.dataset.daisy = 0; state(true); tell(text, OPEN, held); }
  const make3 = () => { tied = STILL ? -60 : v; state(false); tell(text, STILL ? DONE : TYING, held); };
  move.onclick = () => { held = true; go((where + 1) % 4); tell(text, where === 3 ? TABLED : MOVED(where), true); scene.redraw(); };
  make.onclick = () => { held = true; make3(); pass(make, again); scene.redraw(); }; again.onclick = () => { held = true; restart(); scene.redraw(); };
  if (!STILL) restart();
  const scene = timeline({ el, still: 0, frame(t, dt) {
    v += dt; const auto = !STILL && !held;
    if (auto) { if (v > MOVE && where === 0) { go(2); tell(text, MOVED(2)); } if (v > TIE_AT && tied === Infinity) make3(); if (v > END) restart(); }
    const since = v - tied; if (!STILL && since > EACH * 3 + 0.2) tell(text, DONE, held);
    all.forEach((g, i) => { const f = FLOWERS[i], k = ease((v - SORT - f.b * 0.24 - (i % 4) * 0.07) / 0.6), [x, y, a] = mix(f.heap, bunch(f.b, f.lean, i % 3 ? 0 : 12), k, 150); place(g, [x, y, a + (k === 1 && !STILL ? Math.sin(t * 1.3 + i) * 0.7 : 0)]); });
    const landed = ease((v - SORT - 0.2) / 0.6); place(daisy, landed < 1 ? mix([-60, 372, 70], DAISY[where], landed, 150) : here());
    cones.forEach((g, i) => { const k = outExpo((v - READY + 0.75 - i * 0.18) / 0.45); g.setAttribute('transform', `translate(${X[i]} ${n(TIE + (1 - k) * 30)})`); g.style.opacity = tails[i].style.opacity = clamp(k * 3); cards[i].style.opacity = clamp(k * 3); cards[i].toggleAttribute('data-ok', since > i * EACH + 0.35); });
    bows.forEach((g, i) => { const k = since < 0 || tied === Infinity ? 0 : clamp((since - i * EACH) / 0.35), size = k ? 1 + Math.sin(k * Math.PI) * 0.35 - (1 - k) * 0.8 : 0; g.setAttribute('transform', `translate(${X[i]} ${TIE + 2}) scale(${n(size * 10) / 10})`); });
    const cut = clamp((v - SNIP + 0.3) / 0.3) * (1 - clamp((v - SORT) / 0.2)); snip.style.opacity = STILL ? 0 : cut; snip.setAttribute('transform', `translate(${TWIG[0] + 2} ${TWIG[1] - 6}) rotate(${n(Math.sin(v * 22) * 6)})`);
    const asks = auto && v > MOVE - 0.9 && v < MOVE + 0.8; say.toggleAttribute('data-on', asks); point.setAttribute('d', arm(AN[0] - 28, AN[1] - 130, asks ? 372 : 400, asks ? 238 : 352, 118, -1));
  } });
}
