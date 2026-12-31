// A gym with three rooms, and a test run is a run. The old Mac in the middle has two treadmills. Everybody at once: they pile up, and it smokes. Two at a time:
// the others wait in the order they came. No more today: whoever is running runs to the end, and the queue goes next door. (Run at most · Accept new work.)
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { T, at, bot, keys, kind, line, moved, on, put, quote, say, stage } from './parts.js';

/** Each room: its name, how many run in it at once, where its treadmills stand. */
const ROOMS = [{ name: 'studio', at: [-1010, -890, -770, -650, -530, -410] }, { name: 'old-mac', at: [-70, 70] }, { name: 'build-1', at: [410, 530, 650, 770, 890, 1010] }];
const FLOOR = 378, LINE = 548, WAIT = 5, SLOTS = ROOMS.flatMap((r, k) => r.at.map((x) => ({ room: k, x }))), COUNT = SLOTS.length + 3 * WAIT;
/** Everybody's place in a queue, and where they all stand without a script: on a treadmill, or in line. */
const inLine = (k, q) => [[-710, 0, 710][k] + (k === 1 ? 150 : 250) - q * 74, LINE], START = Array.from({ length: COUNT }, (_, i) => (i < SLOTS.length ? [SLOTS[i].x - 14, FLOOR - 14] : inLine((i - SLOTS.length) % 3, Math.floor((i - SLOTS.length) / 3))));
const SAYS = ['<b>Everybody at once.</b> Two treadmills, seven runners. That can’t end well.', '<b>At most two on the old one.</b> The others wait there, in the order they came.', '<b>No more today.</b> Who has begun runs to the end. The next ones go to the other computers.'];
const MILL = '<svg viewBox="0 0 120 170" aria-hidden="true"><path d="M92 60v88" stroke="var(--steel)" stroke-width="9"/><path d="M92 78H62" stroke="var(--steel)" stroke-width="8" stroke-linecap="round"/><rect x="72" y="30" width="42" height="34" rx="7" fill="#1d2130"/><path class="gy-t" d="M79 48h7l4-9 6 17 4-8h8" fill="none" stroke="#5fd08a" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 140h108q8 0 8 9t-8 9H4q-4 0-4-9t4-9z" fill="#2b3042"/><path class="gy-b" d="M6 144h106" stroke="#6b748c" stroke-width="4" stroke-dasharray="14 12"/><path d="M8 158v10M108 158v10" stroke="#1d2130" stroke-width="9"/></svg>';
const TOWEL = '<path d="M26 64q24 16 48 0l4 26h-11l-3-13q-14 5-28 0l-3 13H22z" fill="#fff"/>';
const room = (x, w, c) => `<path d="M${x - w / 2} 60h${w}v318h-${w}z" fill="${c}"/><path d="M${x - w / 2} 232h${w}v7h-${w}z" fill="rgba(255, 255, 255, .22)"/>`;
const BACK = `<path d="M-1300-60h2600v700h-2600z" fill="var(--wall)"/>${room(-710, 760, 'var(--r1)')}${room(0, 400, 'var(--r2)')}${room(710, 760, 'var(--r3)')}<path d="M-1300 378h2600v22h-2600z" fill="var(--edge)"/><path d="M-1300 400h2600v220h-2600z" fill="var(--floor)"/>
  ${ROOMS.map((r, k) => { const x = [-710, 0, 710][k]; return `<g class="gy-sign" data-k="${k}"><rect x="${x - 112}" y="86" width="224" height="70" rx="14" fill="#1d2130"/>${T(x, 117, r.name, { size: 23, fill: '#fff', weight: 600 })}${T(x, 142, k === 1 ? 'at most 2' : `at most ${r.at.length}`, { size: 16, fill: '#aeb6cc' })}</g>`; }).join('')}<g class="gy-shut"><rect x="-112" y="86" width="224" height="70" rx="14" fill="#1d2130"/>${T(0, 129, 'No new work', { size: 22, fill: '#ffb0a3', weight: 600 })}</g>`;

export const html = `<div class="gy" data-way="1">${stage(580, BACK, `${SLOTS.map(({ x, room: k }) => put('gy__m', x, FLOOR + 6, 112, MILL, ` data-k="${k}"`)).join('')}<i class="gy__s"></i><i class="gy__s"></i><i class="gy__s"></i>
    ${START.map(([x, y], i) => moved(put('gy__a', 0, 0, 78, bot(kind(i), TOWEL), ` data-i="${i}"`), `transform:translate(${x}px, ${y - 580}px);z-index:${i < SLOTS.length ? 3 : 6}`)).join('')}
    ${quote('gy__q', 30, 80, 'Is it always this full?')}${quote('gy__q', 34, 420, 'After you.')}${quote('gy__q', -250, 420, 'Next door, then.')}`)}
  ${keys('What the old computer takes', ['Everybody at once', 'At most two', 'No more today'], 1)}${line(SAYS[1], SAYS)}</div>`;

const LEN = [3.4, 6, 5];
export function mount(host) {
  const el = host.querySelector('.gy'), all = (s) => [...el.querySelectorAll(s)], folk = all('.gy__a'), puffs = all('.gy__s'), quotes = all('.gy__q'), buttons = all('.pa-k button'), text = el.querySelector('.pa-say > span');
  let way = STILL ? 1 : 0, since = STILL ? 3 : 0, hold = 0;
  /** Everybody has a treadmill (`slot`) or a place in a queue (`room`, `n`), and walks to it. */
  const agents = folk.map((_, i) => (i < SLOTS.length ? { slot: i, room: SLOTS[i].room, left: 1 + hash(i, 2) * 3 } : { slot: -1, room: (i - SLOTS.length) % 3, n: Math.floor((i - SLOTS.length) / 3) }));
  const queue = (k) => agents.filter((a) => a.slot < 0 && a.room === k && !a.off).sort((a, b) => a.n - b.n);
  const target = (a) => {
    if (a.off) return [a.x + 40, LINE]; if (a.slot >= 0) return [SLOTS[a.slot].x - 14, FLOOR - 14];
    const q = queue(a.room).indexOf(a); return way === 0 && a.room === 1 ? [-86 + q * 36, FLOOR - 38 - (q % 3) * 42] : inLine(a.room, q);
  };
  agents.forEach((a) => { [a.x, a.y] = target(a); });
  const show = () => { el.dataset.way = way; press(buttons, way); say(text, SAYS[way]); };
  const go = (n, mine) => { way = n; since = STILL ? 3 : 0; hold = mine ? 4 : 0; if (n === 2) queue(1).forEach((a, i) => { a.room = i % 2 ? 0 : 2; a.n = 90 + i; }); else if (queue(1).length < 4) [0, 2, 0, 2].forEach((k) => { const a = queue(k).at(-1); if (a && queue(k).length > 3) { a.room = 1; a.n = 50 + a.n; } }); show(); if (STILL) { if (n === 2) agents.forEach((a) => { if (a.slot >= 0 && a.room === 1) a.off = true; }); else agents.forEach((a) => { a.off = false; }); agents.forEach((a) => { [a.x, a.y] = target(a); }); frame(0, 0); } };
  buttons.forEach((b, i) => { b.onclick = () => go(i, true); });
  const n1 = (v) => v.toFixed(1); let count = 100;
  function frame(t, dt) {
    since += dt; if (!STILL && since > LEN[way] + hold) go((way + 1) % 3);
    agents.forEach((a, i) => {
      if (a.slot >= 0 && !STILL) { const there = Math.abs(a.x - SLOTS[a.slot].x + 14) < 6; if (there && !(way === 0 && a.room === 1)) a.left -= dt; if (a.left < 0) { const k = a.room, next = way === 2 && k === 1 ? null : queue(k)[0], slot = a.slot; a.slot = -1; a.off = true; a.gone = 0; if (next) { next.slot = slot; next.left = 1.8 + hash(count, 4) * 2.4; } else a.free = slot; } }
      if (a.off && !STILL) { a.gone += dt; if (a.gone > 1.1) { a.off = false; if (a.free !== undefined && way === 2 && a.room === 1) { a.waits = a.free; a.room = i % 2 ? 0 : 2; } a.n = count++; a.free = undefined; a.x = [-710, 0, 710][a.room] - (a.room === 1 ? 260 : 330); a.y = LINE; } }
      const [tx, ty] = target(a), k = STILL ? 1 : 1 - Math.exp(-dt * (a.off ? 2.4 : 6)); a.x += (tx - a.x) * k; a.y += (ty - a.y) * k;
      const run = a.slot >= 0 && Math.abs(ty - a.y) < 5, heap = way === 0 && a.room === 1, moves = Math.abs(tx - a.x) > 4; on(folk[i], 'data-run', run || moves);
      folk[i].style.opacity = a.off ? clamp(1.2 - a.gone * 1.4) : 1; folk[i].style.zIndex = a.slot >= 0 ? 3 : 6 + (heap ? 1 : 0); at(folk[i], `translate(${n1(a.x)}px, ${n1(a.y - 580 + (run ? -Math.abs(Math.sin(t * 13 + i)) * 7 : 0))}px) rotate(${n1(heap && since > 0.5 ? Math.sin(t * 15 + i * 2) * 15 + (i % 2 ? 22 : -22) : run ? 7 : 0)}deg)`);
    });
    // Treadmills nobody took on the old computer are taken again as soon as it accepts work.
    if (way !== 2) ROOMS[1].at.forEach((_, j) => { const slot = ROOMS[0].at.length + j; if (!agents.some((a) => a.slot === slot)) { const next = queue(1)[0]; if (next) { next.slot = slot; next.left = 2 + hash(count++, 4) * 2; } } });
    puffs.forEach((p, i) => { const q = (t * 0.8 + i / 3) % 1; p.style.opacity = way === 0 && since > 0.7 && !STILL ? (1 - q) * 0.8 : 0; at(p, `translate(${n1((i - 1) * 60 + Math.sin(q * 5) * 14)}px, ${n1(-190 - q * 170)}px) scale(${(0.6 + q).toFixed(2)})`); });
    const q = STILL ? [way === 0, way === 1, way === 2] : [way === 0 && since > 0.7 && since < 3.2, way === 1 && since > 0.6 && since < 4.4, way === 2 && since > 0.5 && since < 4]; quotes.forEach((g, i) => on(g, 'data-on', q[i]));
  }
  show(); frame(0, 0); timeline({ el, frame });
}
