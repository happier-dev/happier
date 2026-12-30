// Tortoises in a garden, as wide as the screen. They are slow, so nobody sees them go, and then one is gone: that is how a number falls. What each one
// is stands on its shell. Hang a bell on it, and it can't leave without you hearing it. One of them is a stone: nothing in it can be read again.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { BELL } from './count.js';

const LINE = (d, w = 5, c = '#2f3a2c') => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`, WORD = (t, y, s, x = 98) => `<text x="${x}" y="${y}" font-size="${s}" text-anchor="middle">${t}</text>`, MONO = (t, y, s) => `<text x="98" y="${y}" font-size="${s}" text-anchor="middle" class="to-mono">${t}</text>`;
/** What it is, what the bell asks, and what is on the shell. */
export const THINGS = [
  { name: 'Chart', what: 'A chart on a board', says: 'Tell me when <b>fewer than 25</b> people sign up in a week.', d: `${LINE('M54 72H142', 2.5, '#d59a22')}${LINE('M56 56l16-8 15 10 15-7 14 14 22 14')}<circle cx="138" cy="79" r="6" fill="#d59a22"/>` },
  { name: 'Shop page', what: 'Something on a page', says: 'Tell me when this oven costs <b>less than €400</b>.', d: '<rect x="62" y="40" width="72" height="46" rx="5" fill="#fff" stroke="#2f3a2c" stroke-width="3.500"/><path d="M62 52h72" stroke="#2f3a2c" stroke-width="3.500"/><circle cx="69" cy="46" r="2" fill="#2f3a2c"/><circle cx="76" cy="46" r="2" fill="#2f3a2c"/><text x="98" y="75" font-size="19" text-anchor="middle">€449</text>' },
  { name: 'List', what: 'A list of messages', says: 'Tell me when a customer has <b>no answer for a day</b>.', d: [44, 60, 76].map((y, i) => `<circle cx="${66 - i * 4}" cy="${y}" r="5" fill="${['#c9604a', '#4a7fd6', '#d59a22'][i]}"/>${LINE(`M${78 - i * 4} ${y}h${[34, 48, 42][i]}`)}`).join('') },
  { name: 'Query', what: 'A query on your database', says: 'Tell me when this gets <b>slow again</b>.', d: `${MONO('SELECT', 60, 21)}${MONO('0.2 s', 81, 17)}` },
  { name: 'Number', what: 'One number', says: 'Tell me when <b>fewer than 50 of 100</b> baskets are bought.', d: WORD('62', 82, 48) },
  { name: 'Script', what: 'A script of yours', says: 'Tell me when it says <b>fewer than 5</b> loaves.', d: `<path d="M50 88c4-30 24-52 48-52s46 22 48 52z" fill="#2f3a2c"/><g fill="#d8f0b8">${MONO('&gt;_ 12', 75, 24)}</g>` },
  { name: 'Answer', what: 'A sentence in an answer', says: 'The blue mug is sold out? Tell me when it’s <b>back in stock</b>.', d: `<path d="M58 42h80q7 0 7 7v26q0 7-7 7H78l-12 9v-9h-8q-7 0-7-7V49q0-7 7-7z" fill="#fff" stroke="#2f3a2c" stroke-width="3.500"/>${LINE('M64 54h62', 4)}${LINE('M64 67h22', 4)}${LINE('M96 67h36', 4, '#c9604a')}` },
  { name: 'Bill', what: 'This month’s cloud bill', says: 'Tell me when it goes <b>above €80</b>.', d: [14, 22, 30, 41].map((h, i) => `<rect x="${60 + i * 20}" y="${86 - h}" width="14" height="${h}" rx="3" fill="${i > 2 ? '#c9604a' : '#2f3a2c'}"/>`).join('') },
  { name: 'Picture', what: 'A picture, a note, a clock', says: 'No bell. That is a stone, and there is nothing in it to look at again.', stone: true },
  { name: 'Tests', what: 'How long your tests take', says: 'Tell me when it’s <b>more than ten minutes</b>.', d: `${LINE('M58 58l7 8 13-16M88 58l7 8 13-16M118 58l7 8 13-16', 5, '#3f8f5a')}${WORD('8 min', 84, 18)}` },
];
const SHELL = ['#a8703a', '#7d8f3c', '#b98434', '#8a5f3a'];
const tortoise = (t, i) => `<svg viewBox="0 0 214 128" aria-hidden="true"><ellipse cx="102" cy="120" rx="92" ry="7" fill="#000" opacity=".16"/><path d="M26 100L4 110l22 5z" fill="#93a855"/><g class="to__legs"><path d="M50 98v20M130 98v20" stroke="#7b9045" stroke-width="22" stroke-linecap="round"/></g><g class="to__legs to__legs--2"><path d="M70 100v17M150 100v17" stroke="#93a855" stroke-width="20" stroke-linecap="round"/></g>
  <g class="to__head"><path d="M146 98q24 2 34-18" fill="none" stroke="#93a855" stroke-width="19" stroke-linecap="round"/><path d="M166 66c0-15 12-22 24-21 13 1 20 11 19 22-1 10-10 14-22 14-13 0-21-5-21-15z" fill="#a5ba63"/><circle class="to__white" cx="193" cy="59" r="6" fill="#fff"/><circle class="to__eye" cx="194.500" cy="59.500" r="3.400" fill="#1d211a"/><path class="to__lid" d="M187 58h12" stroke="#6f8340" stroke-width="3" stroke-linecap="round"/><path d="M194 73q7 1 12-4" fill="none" stroke="#5c6e35" stroke-width="2.500" stroke-linecap="round"/></g>
  <path d="M18 102C16 44 52 12 98 12s82 32 80 90z" fill="${SHELL[i % 4]}"/><path d="M98 12v14M36 54l14 8M160 54l-14 8M22 88l20 1M174 88l-20 1" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".35"/><path d="M42 92C40 52 66 27 98 27s58 25 56 65z" fill="#fdf6e2"/><g class="to__on" fill="#2f3a2c">${t.d}</g><rect x="10" y="91" width="176" height="17" rx="8.500" fill="${SHELL[i % 4]}"/><path d="M20 99.500h156" stroke="#000" stroke-width="3" stroke-linecap="round" opacity=".18"/>
  <g class="to__bell"><path d="M166 84q10 12 24 8" fill="none" stroke="#c0392f" stroke-width="7" stroke-linecap="round"/><g class="to__ding"><path d="M162 122c5-6 4-10 4-15 0-9 5-14 11-14s11 5 11 14c0 5-1 9 4 15z" fill="#f4bd3a"/><circle cx="177" cy="124" r="4.500" fill="#a87410"/><path d="M170 105c0-5 3-7 6-8" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".8"/></g><g class="to__rays" fill="none" stroke="#f4bd3a" stroke-width="4" stroke-linecap="round"><path d="M154 106l-9-4M200 106l9-4M155 119l-10 3M199 119l10 3"/></g></g></svg>`;
const STONE = '<svg viewBox="0 0 214 128" aria-hidden="true"><ellipse cx="102" cy="120" rx="92" ry="7" fill="#000" opacity=".16"/><path d="M14 118C6 82 34 26 92 20c52-5 92 40 94 74 1 14-4 24-10 24z" fill="#8f959c"/><path d="M34 92c2-24 18-46 40-54" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".35"/><g transform="rotate(-3 104 74)"><rect x="66" y="48" width="78" height="52" rx="3" fill="#fff"/><rect x="71" y="53" width="68" height="42" fill="#9fd0ea"/><path d="M71 95V82l16-15 14 13 12-9 26 20v4z" fill="#5d9a5a"/><circle cx="124" cy="64" r="6" fill="#f6cf4a"/></g><path d="M150 118c-2-9 4-13 7-20 3 7 9 11 7 20z" fill="#5f9a4e"/></svg>';
const SALAD = '<svg viewBox="0 0 90 70" aria-hidden="true"><path d="M8 58C-4 40 8 22 24 26 26 8 50 2 58 18c16-6 30 8 24 24 6 14-6 24-18 22H26C16 66 10 64 8 58z" fill="#6fae3f"/><path d="M20 58c-4-14 4-24 14-22 4-10 18-12 22 0 12 0 18 12 12 22z" fill="#a9d86a"/><path d="M45 62V42M45 56l-12-10M45 56l12-10" fill="none" stroke="#6fae3f" stroke-width="3" stroke-linecap="round"/></svg>';
const says = (t) => `<small>${t.what}</small><span>${t.stone ? '' : `<i>${BELL}</i>`}<span>${t.says}</span></span>`;
const START = 0;

export const html = `<div class="to"><i class="to__hedge" aria-hidden="true"></i><div class="to__lawn">${THINGS.map((t, i) => `<button type="button" class="to__t" data-t="${i}"${t.stone ? ' data-stone' : ''}${i <= START ? ' data-bell' : ''}${i === START ? ' data-now' : ''} aria-pressed="${i === START}" aria-label="${t.stone ? 'A picture: no bell' : `Hang a bell on: ${t.what}`}">${t.stone ? STONE : tortoise(t, i)}<b>${t.name}</b></button>`).join('')}<p class="to__bed" aria-hidden="true">${SALAD.repeat(3)}</p></div>
  <div class="aui to__s ed-reserve"><p aria-live="polite">${says(THINGS[START])}</p>${reserveHTML(THINGS.map(says), 'p')}</div></div>`;

/** Who leaves next, in this order; one after the other gets its bell. Seconds: how long a turn is, when the bell lands in it, and the way home at the end. */
const ORDER = [6, 3, 2, 9, 1, 5, 7, 4, START], TURN = 2.5, LANDS = 0.75, HOME = 2.6, LEN = TURN * ORDER.length + HOME, RUN = 46;
export function mount(host) {
  const el = host.querySelector('.to'), beasts = [...el.querySelectorAll('.to__t')], line = el.querySelector('.to__s > p'), bell = beasts.map((b) => b.querySelector('.to__ding'));
  const rung = beasts.map(() => -9); let now = START, held = false, clock = 0;
  const pick = (i) => {
    if (i !== now) { now = i; line.innerHTML = says(THINGS[i]); } rung[i] = clock;
    beasts.forEach((b, k) => { b.toggleAttribute('data-now', k === i); b.setAttribute('aria-pressed', String(k === i)); }); if (!THINGS[i].stone) beasts[i].toggleAttribute('data-bell', true);
  };
  const scene = timeline({ el, frame(t, dt) {
    clock = t; const u = t % LEN, k = Math.min(ORDER.length - 1, Math.floor(u / TURN)), into = u - k * TURN, home = ease((u - TURN * ORDER.length) / 1.9);
    if (!STILL && !held) {
      if (dt && into >= LANDS && into - dt < LANDS && !home) pick(ORDER[k]);
      if (dt && u < dt) beasts.forEach((b, i) => { if (i !== START) b.removeAttribute('data-bell'); });
    }
    const wide = innerWidth >= 820 ? 1 : 0.34;
    beasts.forEach((b, i) => {
      if (THINGS[i].stone) return; const place = ORDER.indexOf(i), since = clock - rung[i];
      // Everybody without a bell creeps a little; the one whose turn it is makes a run for it, as fast as a tortoise runs, until the bell is on.
      const run = STILL ? 0 : held ? 0 : u < place * TURN ? 0 : ease((u - place * TURN) / (LANDS + 0.15)) * RUN * (1 - home), creep = STILL || b.hasAttribute('data-bell') ? 0 : Math.sin(t * 0.7 + i * 1.7) * 7;
      b.style.transform = `translateX(${((run + creep) * wide).toFixed(1)}px)`; b.toggleAttribute('data-walks', !STILL && ((run > 0.5 && run < RUN - 0.5) || (!b.hasAttribute('data-bell') && Math.cos(t * 0.7 + i * 1.7) > 0.2)));
      const swing = home > 0 && home < 1 && !held ? 1 : clamp(1 - since / 1.5); bell[i].style.transform = `rotate(${(Math.sin(clock * 21 + i) * 24 * swing).toFixed(1)}deg)`; b.toggleAttribute('data-rings', swing > 0.15);
    });
  } });
  beasts.forEach((b, i) => { b.onclick = () => { if (!held) { held = true; } pick(i); scene.redraw(); }; });
}
