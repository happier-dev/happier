// Ten in a bed. Under one blanket everybody feels it when somebody turns round. With a blanket each nobody pulls at yours. With a room each somebody
// may jump on the bed, and next door they sleep on. Or the lead says who sleeps where. (One folder · a worktree each · a sandbox or a computer each.)
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { TEN, at, bot, coat, head, keys, line, on, put, quote, say, stage } from './parts.js';

const X = TEN.map((_, i) => (i - 4.5) * 114), HALF = 57, TOP = 292, HEM = 452;
/** Between two of them: `gap` 1 parts the blankets, `wall` 1 puts a wall there. `who` moves, and how. */
const WAYS = [
  { gap: () => 0, wall: () => 0, who: 6, does: 'turn', says: ['<b>One folder.</b> What one of them does, everybody feels at once.'] },
  { gap: () => 1, wall: () => 0, who: 5, does: 'turn', says: ['<b>A worktree each.</b> Nobody pulls at yours. In the morning you fold them together.'] },
  { gap: () => 1, wall: () => 1, who: 2, does: 'jump', says: ['<b>A sandbox or a computer each.</b> One jumps on the bed, next door they sleep on.'] },
  { gap: (i) => (i > 2 ? 1 : 0), wall: (i) => (i > 5 ? 1 : 0), who: 7, does: 'jump', says: ['<b>The lead decides.</b> Who belongs together shares, and who tries something wild gets a room.'] },
];
const SAYS = WAYS.map((w) => w.says[0]), PAPER = ['#5b6fb0', '#8a5f8f', '#3f7f86', '#b0705a', '#5f8a5a', '#7a6bb5', '#a8804a', '#4f7fae', '#96586a', '#5a8f84'];
const star = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff"/>`;
const BACK = `<path d="M-1300-60h2600v660h-2600z" fill="var(--wall)"/><g opacity=".5">${Array.from({ length: 30 }, (_, i) => `<path d="M${-1290 + i * 90}-60v460" stroke="var(--stripe)" stroke-width="26"/>`).join('')}</g>
  <g transform="translate(-430 34)"><path d="M0 0h190v130H0z" fill="#16204a"/>${star(30, 26, 1.8)}${star(70, 62, 1.4)}${star(164, 88, 2)}${star(20, 100, 1.6)}<circle cx="128" cy="46" r="22" fill="#ffe9b0"/><circle cx="119" cy="40" r="20" fill="#16204a"/><path d="M0 0h190v130H0zM95 0v130M0 65h190" fill="none" stroke="var(--sill)" stroke-width="8"/></g>
  <g transform="translate(300 40)"><rect width="150" height="112" rx="4" fill="var(--sill)"/><path d="M10 10h130v92H10z" fill="#e9d7b0"/><path d="M30 84q14-40 30-14t30-6 32 20z" fill="#c8794f"/><circle cx="104" cy="34" r="11" fill="#e0a93c"/></g>
  <path d="M-1300 500h2600v100h-2600z" fill="var(--floor)"/><path d="M-1300 500h2600v8h-2600z" fill="var(--floor-2)"/><path d="M-690 540h1380l40 44H-730z" fill="var(--rug)"/>
  <g class="bd-rooms">${X.map((x, i) => `<path class="bd-room" data-i="${i}" d="M${x - HALF}-60h${HALF * 2}v560h-${HALF * 2}z" fill="${PAPER[i]}"/>`).join('')}</g>
  <path d="M-604 196q0-26 26-26h1156q26 0 26 26v300h-1208z" fill="var(--board)"/><path d="M-604 236h1208v40h-1208z" fill="var(--board-2)"/><path d="M-590 262h1180v216h-1180z" fill="#f4eee2"/>`;
const PILLOW = '<svg viewBox="0 0 108 60" aria-hidden="true"><path d="M8 8Q54-4 100 8q8 22 0 44-46 10-92 0Q0 30 8 8z" fill="#fff"/><path d="M14 14q40-8 80 0" fill="none" stroke="#d9dbe6" stroke-width="3"/></svg>';
const FEET = `<path d="M-16 0v-16q0-9 9-9t9 9v16zM-2 0" fill="#2c2f45"/><path d="M4 0v-16q0-9 9-9t9 9v16z" fill="#2c2f45" transform="translate(-2 0)"/>`;
const WALL = `<svg viewBox="0 0 12 660" aria-hidden="true"><path d="M0 0h12v660H0z" fill="#f6efe1"/><path d="M9 0h3v660H9z" fill="#c9bda6"/></svg>`;

export const html = `<div class="bd" data-way="3">${stage(560, BACK, `${X.map((x) => put('bd__pl', x, 292, 110, PILLOW)).join('')}
    ${X.map((x, i) => put('bd__h', x, 290, 84, head(TEN[i]), ` data-i="${i}"`)).join('')}
    <svg class="pa-v bd__quilt" viewBox="-1300 0 2600 560" aria-hidden="true"><g>${X.map((x) => `<g class="bd-feet" transform="translate(${x} ${HEM + 20})">${FEET}</g>`).join('')}</g>${X.map((_, i) => `<g class="bd-b" style="--c:${coat(TEN[i])}"><path class="bd-c${i % 2 ? ' bd-c--2' : ''}"/><path class="bd-d"/><path class="bd-t"/></g>`).join('')}<path d="M-604 478h1208v34q0 8-8 8h-1192q-8 0-8-8z" fill="var(--board)"/><path d="M-604 478h1208v10h-1208z" fill="var(--board-2)"/></svg>
    ${X.slice(1).map((x) => put('bd__w', x - HALF, 528, 11, WALL)).join('')}${[X[0] - HALF, X[9] + HALF].map((x) => put('bd__w bd__w--end', x, 528, 11, WALL)).join('')}
    ${[2, 7].map((i) => put('bd__j', X[i], 330, 92, bot(TEN[i]))).join('')}
    ${Array.from({ length: 6 }, (_, i) => `<i class="bd__f" style="--i:${i}"></i>`).join('')}
    ${X.map((x, i) => `<i class="bd__z" style="left:${x + 22}px;bottom:${560 - 206}px;--i:${i}">z</i>`).join('')}
    ${quote('bd__q', X[6] - 30, 200, 'Just turning round!')}${quote('bd__q', X[2] + 24, 200, 'We noticed.')}${quote('bd__q', X[5] - 30, 200, 'Mine. All mine.')}${quote('bd__q', X[2] + 30, 116, 'Wheee!')}${quote('bd__q', X[4] - 30, 200, 'You four together. You three, one each.')}${quote('bd__q', X[7] + 30, 116, 'And me?')}`)}
  ${keys('How they work together', ['One folder', 'A worktree each', 'A sandbox each', 'The lead decides'], 3)}${line(SAYS[3], SAYS)}</div>`;

const LEN = 4.6;
export function mount(host) {
  const el = host.querySelector('.bd'), all = (s) => [...el.querySelectorAll(s)], heads = all('.bd__h'), quilt = all('.bd-b'), feet = all('.bd-feet'), walls = all('.bd__w'), rooms = all('.bd-room'), zs = all('.bd__z'), jumpers = all('.bd__j'), bits = all('.bd__f'), quotes = all('.bd__q'), buttons = all('.pa-k button'), text = el.querySelector('.pa-say > span');
  let way = STILL ? 3 : 0, since = 0, hold = 0; const gap = X.slice(1).map((_, i) => WAYS[way].gap(i)), wall = gap.map((_, i) => WAYS[way].wall(i)), alone = X.map(() => 0), ends = [0, 0];
  const show = () => { el.dataset.way = way; press(buttons, way); say(text, SAYS[way]); };
  const go = (n, mine) => { way = n; since = 0; hold = mine ? 4 : 0; show(); if (STILL) frame(0, 1); };
  buttons.forEach((b, n) => { b.onclick = () => go(n, true); });
  function frame(t, dt) {
    since += dt; if (!STILL && since > LEN + hold) go((way + 1) % 4);
    const w = WAYS[way], k = STILL ? 1 : 1 - Math.exp(-dt * 9), v = since % LEN;
    gap.forEach((g, i) => { gap[i] += (w.gap(i) - g) * k; wall[i] += (w.wall(i) - wall[i]) * k; });
    // A room belongs to somebody with a wall on both sides; the outer walls of the bed are the last ones.
    const inside = (i) => (i ? wall[i - 1] : wall[0]) * (i < 9 ? wall[i] : wall[8]); X.forEach((_, i) => { alone[i] = inside(i); }); ends[0] = wall[0]; ends[1] = wall[8];
    // Turning round: a pull that comes fast and gives slowly.
    const turn = w.does === 'turn' && !STILL ? clamp((v - 0.25) / 0.35) * clamp((3.7 - v) / 1) : 0, hop = w.does === 'jump' ? (STILL ? 0.8 : v > 0.3 && v < LEN - 0.25 ? Math.abs(Math.sin((v - 0.3) * 5.6)) : 0) : 0, jumps = w.does === 'jump' && (STILL || (v > 0.2 && v < LEN - 0.2)), shared = 1 - gap[4];
    const pull = turn * (Math.sin(t * 13) * 0.05 + 1) * shared;
    // Heights of the blanket's upper and lower edge in the middle of everybody; where two share it, they meet between them.
    const ups = X.map((_, i) => (i === w.who ? turn * 14 : 0) - pull * Math.sin((i - w.who) * 1.4 - t * 11) * 8), low = X.map((_, i) => -pull * 34 * clamp(Math.abs(i - w.who) / 4) + (i === w.who ? pull * 10 : 0) - ups[i] * 0.4);
    const join = (list, i, k) => (k < 0 || k > 9 ? list[i] : list[i] + (list[k] - list[i]) * 0.5 * (1 - gap[Math.min(i, k)]));
    X.forEach((x, i) => {
      const me = i === w.who, breath = Math.sin(t * 1.7 + i * 0.8) * 2.4, l = (i ? gap[i - 1] : 1) * 5, r = (i < 9 ? gap[i] : 1) * 5;
      const a = x - HALF + l + pull * 84 * edge(i - 0.5 - w.who), b = x + HALF - r + pull * 84 * edge(i + 0.5 - w.who), m = (a + b) / 2, flat = me && jumps ? 14 : 0, [c, d, s] = quilt[i].children;
      const ya = TOP + 8 - join(ups, i, i - 1), yb = TOP + 8 - join(ups, i, i + 1), ym = TOP - 14 + flat - ups[i] - breath - (me ? turn * 18 : 0), ha = HEM + join(low, i, i - 1), hb = HEM + join(low, i, i + 1), n = (v) => v.toFixed(1), top = `M${n(a)} ${n(ya)}Q${n(m)} ${n(ym * 2 - (ya + yb) / 2 + 4)} ${n(b)} ${n(yb)}`;
      c.setAttribute('d', `${top}V${n(hb)}Q${n(m)} ${n(HEM + low[i] + 7)} ${n(a)} ${n(ha)}z`); d.setAttribute('d', `${top}v16Q${n(m)} ${n(ym * 2 - (ya + yb) / 2 + 22)} ${n(a)} ${n(ya + 16)}z`);
      s.setAttribute('d', `M${n(m)} ${n(ya + 54)}v18m-9-9h18M${n(m)} ${n(ha - 40)}v18m-9-9h18`);
      at(heads[i], `translate(${n(me ? turn * -8 : pull ? Math.sin(t * 24 + i) * 1.4 * pull : 0)}px, ${n(-ups[i] * 0.7 - breath * 0.4)}px) rotate(${n((me ? turn * -84 : 0) + Math.sin(i * 2.1) * 5)}deg)`);
      feet[i].style.transform = `translate(${x}px, ${HEM + 18}px) rotate(${n(pull && !me ? Math.sin(t * 15 + i) * 9 * pull : 0)}deg)`; feet[i].style.opacity = heads[i].style.opacity = me && jumps ? 0 : 1;
      const awake = (me && (turn > 0.05 || jumps)) || pull > 0.15 || (way === 3 && i === 4); on(heads[i], 'data-awake', awake); on(zs[i], 'data-off', awake); rooms[i].style.opacity = alone[i].toFixed(3);
    });
    jumpers.forEach((n, i) => { const is = jumps && i === (way === 2 ? 0 : 1); on(n, 'data-on', is); if (is) at(n, `translateY(${(-hop * 92).toFixed(1)}px) scale(${(1 + (hop < 0.14 ? 0.1 - hop * 0.7 : 0)).toFixed(3)}, ${(1 - (hop < 0.14 ? 0.14 - hop : 0)).toFixed(3)}) rotate(${(Math.sin(t * 5.6) * 7).toFixed(1)}deg)`); });
    walls.forEach((n, i) => { const q = i < 9 ? wall[i] : ends[i - 9]; at(n, `scaleY(${q.toFixed(3)})`); });
    bits.forEach((n, i) => { const x = X[w.who], live = w.does === 'jump' && !STILL, q = (t * 0.9 + i / 6) % 1; n.style.opacity = live ? (Math.min(1, (1 - q) * 2.4) * clamp(since * 2 - 0.6)).toFixed(2) : 0; at(n, `translate(${(x + (hash(i, 4) - 0.5) * 84).toFixed(1)}px, ${(150 + q * 190).toFixed(1)}px) rotate(${(q * 260 + i * 60).toFixed(0)}deg)`); });
    const q = (n) => (STILL ? n === 4 : [way === 0 && v > 0.45 && v < 3.6, way === 0 && v > 1.3 && v < 3.6, way === 1 && v > 0.5 && v < 3.6, way === 2 && v > 0.4 && v < 4, way === 3 && v > 0.3 && v < 4.2, way === 3 && v > 1.2 && v < 4.2][n]); quotes.forEach((n, i) => on(n, 'data-on', q(i)));
  }
  show(); frame(0, 0); timeline({ el, frame });
}
/** How far an edge of the blanket goes when somebody pulls: towards them from both sides, less close by. */
const edge = (far) => (Math.abs(far) < 1 ? -far * 0.56 : -Math.sign(far) * (0.5 + 0.5 * Math.min(1, Math.abs(far) / 3)));
