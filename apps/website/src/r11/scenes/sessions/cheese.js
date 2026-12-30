// A full Underground carriage, and somebody has a very ripe cheese in the rucksack. Everybody smells it, and everybody looks at somebody
// else. The carriage is your laptop, every passenger is a session, and what is in the rucksack is what the session is running. Sort them, open
// the bag of the worst one and take out the cheese: a test run from Friday. Its owner rides on.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { INK, sign } from '../teams/people.js';

const F = (d, hue, more = '') => `<path d="${d}" fill="${hue}" ${more}/>`, L = (d, w, hue, more = '') => `<path d="${d}" fill="none" stroke="${hue}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${more}/>`, O = (x, y, r, hue, ry = r) => `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${ry}" fill="${hue}"/>`;
const eyes = (a, b, y, r = 6) => `<g class="cz-e">${[a, b].map((x) => O(x, y, r, '#fff') + `<circle class="cz-e__p" cx="${x}" cy="${y}" r="${r * 0.55}" fill="#1b1512"/>`).join('')}</g><g class="cz-x">${L(`M${a - r} ${y - 5}l${r * 1.7} 5-${r * 1.7} 5M${b + r} ${y - 5}l-${r * 1.7} 5 ${r * 1.7} 5`, 3.4, '#1b1512')}</g>`;
/** A clothes peg, on the nose at (x, y). */
const peg = (x, y, turn = 0) => `<g transform="translate(${x} ${y}) rotate(${turn})"><g class="cz-peg">${F('M-9-28h7v34h-5z', '#d9a45c')}${F('M2-28h7l-2 34H2z', '#c78f48')}${L('M-9-8h18', 3.5, '#8d95a0')}</g></g>`;

/** The passengers. A field is 200 by 262; the head is round (100, 62), the feet stand on 254. */
const CREW = [
  { name: 'Faster search', e: 'codex', coat: '#4a6fb5', bag: '#2b4577', head: `${O(58, 62, 30, '#8b96a5', 34)}${O(142, 62, 30, '#8b96a5', 34)}${O(58, 64, 19, '#b9a7ad', 24)}${O(142, 64, 19, '#b9a7ad', 24)}${O(100, 58, 36, '#9da8b6', 38)}${L('M100 66c0 26 2 34 14 46 8 8 18 4 20-6', 18, '#9da8b6')}${L('M92 88h16M94 99h18', 2.5, '#7d8897')}${eyes(84, 116, 52)}${peg(134, 104, 96)}`, has: [['agent', 0.5, 1], ['helper', 0.5, 1], ['data', 0.4, 1]] },
  { name: 'Cake photos', e: 'opencode', coat: '#5d9a78', bag: '#38654c', head: `${F('M66 38c-8-16-4-26 4-28 10 0 20 8 24 18z', '#e48a96')}${F('M134 38c8-16 4-26-4-28-10 0-20 8-24 18z', '#e48a96')}${O(100, 62, 40, '#f2a7b0', 37)}${eyes(82, 118, 52)}${O(100, 74, 18, '#e48a96', 13)}${O(94, 74, 3, '#a9525f', 4.5)}${O(106, 74, 3, '#a9525f', 4.5)}${L('M90 92q10 6 20 0', 3, '#a9525f')}${peg(100, 62, 0)}`, has: [['agent', 0.6, 1], ['helper', 0.4, 1], ['photos', 1.1, 4]] },
  { name: 'Holiday hours', e: 'antigravity', coat: '#e0b03c', bag: '#a87a1c', head: `${F('M56 46L58 6l30 20z', '#e2703a')}${F('M144 46l-2-40-30 20z', '#e2703a')}${F('M63 34l2-16 12 9zM137 34l-2-16-12 9z', '#3a2a24')}${F('M54 42c12-22 80-22 92 0 2 24-26 58-46 62-20-4-48-38-46-62z', '#e2703a')}${F('M56 56c18-4 34 10 44 48-20-4-42-28-44-48zM144 56c-18-4-34 10-44 48 20-4 42-28 44-48z', '#fff4e6')}${O(100, 98, 8, '#1b1512', 6.5)}${eyes(82, 118, 54)}${peg(100, 88, 0)}`, has: [['agent', 0.5, 1], ['server', 0.4, 1, ':4321']] },
  { name: 'Checkout retry', e: 'claude', coat: '#c65f38', bag: '#7a3820', it: true, head: `${O(62, 30, 28, '#a58f7f')}${O(138, 30, 28, '#a58f7f')}${O(62, 31, 18, '#e9b7b2')}${O(138, 31, 18, '#e9b7b2')}${F('M64 58c0-26 72-26 72 0 0 22-22 42-36 46-14-4-36-24-36-46z', '#b8a393')}${O(100, 100, 7, '#e2727c', 6)}${L('M84 92L56 86M84 97l-26 6M116 92l28-6M116 97l26 6', 2, '#7c695c')}${eyes(84, 116, 58, 7)}`, has: [['agent', 0.6, 2], ['helper', 0.5, 1], ['server', 0.2, 1, ':5173'], ['tests', 5.1, 66]] },
  { name: 'Allergy labels', e: 'gemini', coat: '#7a6fd0', bag: '#4b43a0', head: `${O(92, 58, 36, '#23232b', 38)}${F('M66 66c0-22 48-26 54-2 0 28-14 34-28 34s-26-12-26-32z', '#fff4e6')}${F('M112 40c40-12 74 6 78 42-10-8-22-10-34-8-16 4-32 6-44 0z', '#f0992e')}${F('M184 60c4 6 6 14 6 22-6-5-12-7-18-8z', '#1b1512')}${F('M112 72c14 6 30 4 42 2-10 10-28 14-42 8z', '#d9472f')}<g class="cz-e">${O(98, 52, 9, '#58b7d8')}<circle class="cz-e__p" cx="98" cy="52" r="4.4" fill="#1b1512"/></g><g class="cz-x">${L('M90 47l14 5-14 5', 3.4, '#1b1512')}</g>${peg(150, 46, 8)}`, has: [['agent', 0.4, 1], ['helper', 0.3, 1]] },
  { name: 'Release notes', e: 'copilot', coat: '#d9628c', bag: '#93385c', head: `${F('M70 40C48 18 56-26 70-24c14 2 20 34 18 58z', '#f4efe8')}${F('M130 40c22-22 14-66 0-64-14 2-20 34-18 58z', '#f4efe8')}${F('M74 30c-10-16-8-40-3-40 6 0 9 22 8 38zM126 30c10-16 8-40 3-40-6 0-9 22-8 38z', '#f0b7bd')}${O(100, 64, 36, '#f4efe8', 35)}${eyes(84, 116, 56)}${F('M92 74h16l-8 9z', '#e2727c')}${F('M94 86h12v10h-12z', '#fff')}${L('M94 86h12v10H94zM100 86v10', 1.6, '#c9bfb2')}${peg(100, 74, 0)}`, has: [['agent', 0.6, 1], ['helper', 0.5, 1]] },
  { name: 'Gift cards', e: 'cursor', coat: '#4e9aa3', bag: '#2c6067', head: `${O(72, 34, 13, '#7a5b48')}${O(128, 34, 13, '#7a5b48')}${O(100, 58, 36, '#8f6c56', 34)}${F('M78 62c0-10 44-10 44 0l-6 46c-2 16-30 16-32 0z', '#b08c72')}${O(100, 114, 10, '#1b1512', 7)}${eyes(82, 118, 50)}${peg(100, 104, 0)}`, has: [['agent', 0.5, 1], ['helper', 0.3, 1], ['server', 0.8, 2, ':3000']] },
];
const sum = (c, k) => c.has.reduce((n, h) => n + h[k], 0), gb = (v) => `${v.toFixed(1)} GB`, ALL = CREW.reduce((n, c) => n + sum(c, 1), 0), ROOM = 24;
const WISP = [[-34, 0], [0, 0.35], [34, 0.7]].map(([x, d]) => `<path style="animation-delay:-${d * 2.4}s" d="M${100 + x} 150c-22-20 22-32 0-56s22-36 0-60 18-30 4-48"/>`).join('');
const rider = (c) => `<svg viewBox="0 -34 200 296" aria-hidden="true">${L('M78 214v32M122 214v32', 21, '#2b2a33')}${F('M58 254c0-14 34-14 34 0zM108 254c0-14 34-14 34 0z', '#f2efe9')}${F('M50 206v-62c0-26 20-38 34-38h32c14 0 34 12 34 38v62c0 10-100 10-100 0z', c.coat)}${L('M74 206h52', 34, '#35343f')}<g class="cz-h">${c.head}</g>
  ${c.it ? `<g class="cz-w" fill="none" stroke="#93b33c" stroke-width="8" stroke-linecap="round">${WISP}</g>` : ''}<g class="cz-b">${F('M60 162c0-18 14-26 28-26h24c14 0 28 8 28 26v42c0 8-6 13-13 13H73c-7 0-13-5-13-13z', c.bag)}${L('M88 136c0-14 24-14 24 0', 6, c.bag)}<g class="cz-f">${F('M58 160c0-16 14-26 30-26h24c16 0 30 10 30 26v6H58z', c.bag)}${F('M58 160h84v7H58z', 'rgba(0,0,0,.22)')}</g>${sign(c.e, 84, 172, 32, INK[c.e] || '#f2efe9')}</g>
  ${L('M54 146c-6 18-4 34 8 42M146 146c6 18 4 34-8 42', 17, c.coat)}${O(64, 190, 9, '#f2dfc9')}${O(136, 190, 9, '#f2dfc9')}</svg>`;

// What a bag can hold.
const THING = {
  agent: ['The agent', (c) => `${F('M10 8h38c4 0 6 2 6 6v40c0 4-2 6-6 6H10z', '#2b2926')}${F('M10 8h6v52h-6z', '#151412')}${sign(c.e, 22, 21, 24, INK[c.e] || '#f2efe9')}`],
  helper: ['Type checker', () => `${L('M4 40c0-14 22-14 22 0s-22 14-22 0zM38 40c0-14 22-14 22 0s-22 14-22 0zM26 38c4-4 8-4 12 0M4 38l6-18M60 38l-6-18', 4.5, 'var(--cz-ink)')}`],
  server: ['Dev server', () => `${F('M20 18h24v38c0 4-2 6-6 6H26c-4 0-6-2-6-6z', '#d9472f')}${F('M20 28h24v7H20z', '#fff4e6')}${F('M22 4h20v14H22z', '#c9ced6')}`],
  data: ['Database', () => `${F('M8 24h48v32c0 4-2 6-6 6H14c-4 0-6-2-6-6z', '#58b7d8')}${F('M5 16h54v10H5z', '#2f8fb3')}${L('M20 16c0-12 24-12 24 0', 4.5, '#2f8fb3')}`],
  photos: ['Picture tool', () => `${F('M6 20h14l5-8h14l5 8h14v36H6z', '#3a3733')}${O(32, 38, 13, '#f2efe9')}${O(32, 38, 8, '#4a7fd6')}`],
  tests: ['Test run', () => `<g class="cz-fly">${O(20, 2, 2.4, 'var(--cz-ink)')}${O(46, -4, 2.4, 'var(--cz-ink)')}</g>${F('M2 40L46 12c10 4 15 14 16 28z', '#ffd75a')}${F('M2 40h60v20H2z', '#f0b429')}${O(18, 50, 5, '#c98a14')}${O(44, 52, 6, '#c98a14', 4.5)}${O(42, 29, 5, '#d99a1c')}${F('M2 40h60v4H2z', '#fff1b8')}`],
};
const thing = (c, [kind, g, cpu, port = '']) => { const [name, art] = THING[kind], old = kind === 'tests', tag = kind === 'agent' ? 'span' : 'button'; return `<li data-kind="${kind}"><${tag}${tag === 'button' ? ` type="button" data-stop="${kind}" aria-label="Stop ${name.toLowerCase()} of ${c.name}"` : ''}><svg viewBox="-2 -8 68 74" aria-hidden="true">${art(c)}</svg><b>${name}</b><small>${old ? 'Since Friday · ' : ''}${port ? `${port} · ` : ''}${gb(g)}${old ? ` · ${cpu}%` : ''}</small>${tag === 'button' ? '<em>Stop</em>' : ''}</${tag}></li>`; };

const SAY = {
  smell: '<b>The fan howls.</b> One of the seven has brought something.', by: (w) => `<b>Sorted by ${w}.</b> Checkout retry comes first.`, open: '<b>A test run from Friday.</b> Nobody waits for it any more.',
  bag: (c) => `<b>${c.name}</b> carries ${gb(c.now ?? sum(c, 1))}. Nothing here smells.`, done: '<b>Only the test run is stopped.</b> Checkout retry stays open, and so does its dev server.', other: (n, c) => `<b>${n} stopped.</b> ${c.name} stays open.`,
};
export const html = `<div class="cz" data-smell><div class="cz__v"><div class="cz__top"><b>MacBook Pro</b><span class="cz__m" aria-hidden="true"><i style="width:${(ALL / ROOM) * 100}%"></i></span><span data-all>${ALL.toFixed(1)} of ${ROOM} GB</span></div><div class="cz__win" aria-hidden="true">${'<i></i>'.repeat(5)}</div><div class="cz__rail" aria-hidden="true">${'<i></i>'.repeat(12)}</div>
  <ul class="cz__r">${CREW.map((c, i) => `<li data-i="${i}"${c.it ? ' data-it' : ''}><button type="button" aria-pressed="${!!c.it}" aria-label="Look into the bag of ${c.name}, ${gb(sum(c, 1))}">${rider(c)}<b>${gb(sum(c, 1))}</b><span>${c.name}</span></button></li>`).join('')}</ul>
  <p class="cz__q" aria-hidden="true">Do you smell something?</p><div class="cz__fl"><ul class="cz__h">${CREW[3].has.map((h) => thing(CREW[3], h)).join('')}</ul></div></div>
  <div class="cz__f"><div class="cz__k" role="group" aria-label="Sort the sessions"><button type="button" aria-pressed="false">Sort by memory</button><button type="button" aria-pressed="false">Sort by processor</button></div><p class="cz__s ed-reserve"><span role="status">${SAY.open}</span>${reserveHTML([SAY.smell, SAY.by('processor'), SAY.open, SAY.bag(CREW[1]), SAY.done])}</p></div></div>`;

const LEN = 14, CUE = { sort: 2.6, open: 4.3, stop: 7.4 };
export function mount(host) {
  const el = host.querySelector('.cz'), row = el.querySelector('.cz__r'), seats = [...row.children], keys = [...el.querySelectorAll('.cz__k button')], says = el.querySelector('.cz__s span'), quote = el.querySelector('.cz__q'), hold = el.querySelector('.cz__h'), floor = el.querySelector('.cz__fl'), total = el.querySelector('[data-all]'), bar = el.querySelector('.cz__m i'), tests = CREW[3].has[3];
  let u = 0, held = false, open = -1, order = CREW.map((_, i) => i), sorted = -1, told = '', gone = new Set(), step = -1, clean = 9, scene;
  const tell = (h) => { if (h !== told) { told = h; says.innerHTML = h; } };
  const left = (i) => CREW[i].has.filter((h) => !gone.has(h)), worth = (i, k) => left(i).reduce((n, h) => n + h[k], 0);
  const numbers = () => { const cpu = sorted === 1; seats.forEach((li, i) => { li.querySelector('button > b').textContent = cpu ? `${worth(i, 2)}%` : gb(worth(i, 1)); }); const all = CREW.reduce((n, _, i) => n + worth(i, 1), 0); total.textContent = `${all.toFixed(1)} of ${ROOM} GB`; bar.style.width = `${(all / ROOM) * 100}%`; };
  /** Everybody in the seat the order gives them; the seats themselves don't move. */
  const seat = (quick) => { const at = seats.map((li) => [li.offsetLeft, li.offsetTop]); order.forEach((who, k) => { const li = seats[who]; li.style.transition = quick ? 'none' : ''; li.style.transform = `translate(${at[k][0] - at[who][0]}px, ${at[k][1] - at[who][1]}px)`; li.dataset.x = at[k][0] + li.offsetWidth / 2; li.dataset.y = at[k][1]; }); };
  const spot = () => { const li = seats[open < 0 ? 3 : open], x = +li.dataset.x + row.offsetLeft, W = el.clientWidth; quote.style.left = `${clamp(+seats[3].dataset.x + row.offsetLeft, 0, W - quote.offsetWidth - 28)}px`; quote.style.top = `${row.offsetTop + +seats[3].dataset.y}px`; hold.style.left = `${clamp(x - hold.offsetWidth / 2, 12, Math.max(12, W - hold.offsetWidth - 12))}px`; floor.style.setProperty('--x', `${x}px`); };
  const look = (i) => { open = i; seats.forEach((li, k) => { li.toggleAttribute('data-open', k === i); li.firstElementChild.setAttribute('aria-pressed', String(k === i)); }); if (i >= 0) hold.innerHTML = left(i).map((h) => thing(CREW[i], h)).join('') + (i === 3 && gone.has(tests) ? '<li><button type="button" class="cz-again" data-again>Put it back</button></li>' : ''); floor.toggleAttribute('data-on', i >= 0); if (i >= 0) { CREW[i].now = worth(i, 1); tell(i === 3 ? (gone.has(tests) ? SAY.done : SAY.open) : SAY.bag(CREW[i])); } spot(); };
  const sort = (k, quick) => { sorted = k; press(keys, k); order = CREW.map((_, i) => i); if (k >= 0) order.sort((a, b) => worth(b, k + 1) - worth(a, k + 1)); numbers(); seat(quick); spot(); if (k >= 0) tell(gone.has(tests) ? `<b>Sorted by ${k ? 'processor' : 'memory'}.</b> Nobody stands out.` : SAY.by(k ? 'processor' : 'memory')); };
  const smell = (on) => { el.toggleAttribute('data-smell', on); quote.textContent = on ? 'Do you smell something?' : 'Oh. That was mine.'; };
  const stop = (kind) => { const h = left(open).find((x) => x[0] === kind); if (!h) return; gone.add(h); numbers(); const c = CREW[open]; look(open); if (h === tests) { smell(false); clean = 0; tell(SAY.done); } else tell(SAY.other(THING[kind][0], c)); };
  const fresh = (quick) => { gone = new Set(); smell(true); look(-1); sort(-1, quick); tell(SAY.smell); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    if (STILL) return; u += dt; clean += dt; el.toggleAttribute('data-peg', u > 0.3 || held); quote.toggleAttribute('data-on', el.hasAttribute('data-smell') ? u > 1.2 : clean < 4);
    if (held) return; const now = u > LEN ? -1 : u > CUE.stop ? 2 : u > CUE.open ? 1 : u > CUE.sort ? 0 : -1;
    if (now !== step) { step = now; if (now === 0) sort(1); else if (now === 1) look(3); else if (now === 2) stop('tests'); else { u = 0; fresh(); } }
  } });
  addEventListener('resize', () => { clearTimeout(mount.timer); mount.timer = setTimeout(() => { seat(true); spot(); }, 160); });
  el.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return; held = true; if (b.dataset.stop) { const li = seats[open]; stop(b.dataset.stop); li.firstElementChild.focus({ preventScroll: true }); } else if ('again' in b.dataset) { gone.delete(tests); numbers(); smell(true); look(3); u = 2; } else if (keys.includes(b)) sort(keys.indexOf(b)); else look(+b.closest('li').dataset.i);
  };
  fresh(true); if (STILL) { el.toggleAttribute('data-peg', true); quote.toggleAttribute('data-on', true); look(3); }
}
