// A car alarm in a street at night, eight weeks in a few seconds. Set to every touch it goes off for a leaf, a cat, a pigeon. At first everybody
// comes to the window; by the fourth week nobody does, and in the eighth somebody drives the car away. Set to a real bump it goes off three
// times, and the whole street looks. One tally mark on the pavement for every time it would have gone off. One lady always looks.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, press, timeline } from '../scene.js';
import { keys } from './count.js';

const TOUCH = [6, 5, 7, 5, 6, 4, 5, 3], BUMP = [0, 1, 0, 0, 1, 0, 0, 1], WEEK = 0.8, FIRST = 0.3, END = FIRST + WEEK * 8, LEN = END + 4;
export const TOTAL = { touch: TOUCH.reduce((a, b) => a + b), bump: BUMP.reduce((a, b) => a + b) };
const SAYS = [`<b>${TOTAL.touch} times in eight weeks.</b> By the fourth nobody looked any more, not even when it mattered.`, `<b>${['', '', '', 'Three'][TOTAL.bump]} times in eight weeks.</b> And every time, the whole street looks.`];
const HOUSES = [['#7a5566', 5], ['#4f6b86', 6], ['#8a6a4b', 4], ['#5b6f63', 6], ['#7b5a7e', 5], ['#8a5a4a', 6], ['#54708a', 4], ['#6d6a55', 5], ['#765a6a', 6]], LADY = 43;
let nth = 0;
const house = ([wall, floors], h) => `<div class="al__h" style="--wall:${wall};--up:${floors * 41 + 34}px"><i class="al__roof"></i>${Array.from({ length: floors * 2 - 1 }, () => { const i = nth++; return `<i class="al__w" data-w="${i}"${i === LADY ? ' data-lady' : ''} style="--hair:${['#2c2320', '#c98b3f', '#6b3c23', '#a9a39c', '#1d1a1c'][(i * 3) % 5]}"></i>`; }).join('')}<i class="al__door" style="--d:${['#c9604a', '#e0b04c', '#3f8f86'][h % 3]}"></i></div>`;
const CAR = `<svg class="al__car" viewBox="0 0 300 130" aria-hidden="true"><g class="al__lamps"><path d="M286 74l150-34v92z" fill="#ffd05e"/><path d="M14 74l-150-34v92z" fill="#ffd05e"/></g><path d="M16 100V76c0-14 12-20 30-22l22-3 30-30c5-5 10-7 18-7h66c10 0 16 3 22 9l28 29 34 5c16 3 22 10 22 22v21z" fill="#e5583f"/><path d="M84 51l22-22c3-3 6-4 11-4h24v26zM151 25h30c7 0 11 2 15 6l19 20h-64z" fill="#bfe3ee"/><path d="M16 88h272v12H16z" fill="#a63a28"/><path d="M146 52v40M160 62h16" stroke="#a63a28" stroke-width="3" stroke-linecap="round"/><rect class="al__l" x="270" y="66" width="18" height="15" rx="6" fill="#ffe39a"/><rect class="al__l" x="13" y="68" width="14" height="15" rx="5" fill="#ffb14d"/><g fill="#20222c"><circle cx="76" cy="102" r="25"/><circle cx="228" cy="102" r="25"/></g><g fill="#c9ced8"><circle cx="76" cy="102" r="11"/><circle cx="228" cy="102" r="11"/></g></svg>`;
/** Who touches the car, one a week. They come from above ('fall'), over the roof ('hop') or along the street ('walk'). */
const ACTORS = [
  ['fall', '<svg viewBox="0 0 60 60" width="40"><path d="M8 50C4 22 26 6 54 8c0 28-18 44-46 42z" fill="#e8953a"/><path d="M8 52L44 18" stroke="#a55f1c" stroke-width="3"/></svg>'],
  ['fall', '<svg viewBox="0 0 60 60" width="46"><circle cx="30" cy="30" r="27" fill="#fff"/><path d="M30 18l12 9-5 14H23l-5-14zM30 3v15M42 27l14-5M37 41l9 12M23 41l-9 12M18 27L4 22" fill="#20222c" stroke="#20222c" stroke-width="3"/></svg>'],
  ['hop', '<svg viewBox="0 0 110 80" width="96"><path d="M14 60C2 52 2 26 14 14" fill="none" stroke="#2b2733" stroke-width="9" stroke-linecap="round"/><path d="M14 76c-4-34 20-44 44-40l14 40z" fill="#2b2733"/><path d="M52 40l2-32 13 11h14L94 8l3 32c0 14-10 20-22 20S52 54 52 40z" fill="#2b2733"/><circle cx="67" cy="35" r="5" fill="#d8f07a"/><circle cx="84" cy="35" r="5" fill="#d8f07a"/><path d="M54 74h34" stroke="#2b2733" stroke-width="10" stroke-linecap="round"/></svg>'],
  ['hop', '<svg viewBox="0 0 90 70" width="66"><path d="M6 44C22 18 48 18 60 28l24 18-26 14H26z" fill="#9aa3b8"/><circle cx="66" cy="20" r="13" fill="#7e88a0"/><path d="M77 18l12 5-12 4z" fill="#f0a63a"/><circle cx="69" cy="17" r="3" fill="#20222c"/><path d="M38 60v9M50 60v9" stroke="#e2716b" stroke-width="4"/></svg>'],
  ['fall', '<svg viewBox="0 0 110 60" width="104"><path d="M6 40C36 44 70 30 104 8M52 34L44 12M74 26l12 18" fill="none" stroke="#6b4630" stroke-width="9" stroke-linecap="round"/><path d="M40 14c-10-8-2-16 6-10 6 4 2 12-6 10zM86 46c2 10 14 10 14 2 0-6-8-8-14-2z" fill="#6fae5c"/></svg>'],
  ['walk', '<svg viewBox="0 0 90 90" width="80"><path d="M10 44C14 8 74 2 84 36c-10-6-16-4-22 2-8-6-16-4-22 2-10-6-20-4-30 4z" fill="#7c9cff"/><path d="M47 14l4 62q2 10 11 6" fill="none" stroke="#e9e3f7" stroke-width="5" stroke-linecap="round"/></svg>'],
  ['hop', '<svg viewBox="0 0 110 80" width="96"><path d="M14 60C2 52 2 26 14 14" fill="none" stroke="#d98b45" stroke-width="9" stroke-linecap="round"/><path d="M14 76c-4-34 20-44 44-40l14 40z" fill="#d98b45"/><path d="M52 40l2-32 13 11h14L94 8l3 32c0 14-10 20-22 20S52 54 52 40z" fill="#d98b45"/><path d="M62 35h9M80 35h9" stroke="#3a2212" stroke-width="3" stroke-linecap="round"/><path d="M54 74h34" stroke="#d98b45" stroke-width="10" stroke-linecap="round"/></svg>'],
];
const THIEF = '<svg class="al__thief" viewBox="0 0 120 240" aria-hidden="true"><path d="M50 150v76M71 150v76" stroke="#20222c" stroke-width="18" stroke-linecap="round"/><path d="M41 236c0-9 18-9 18 0zM62 236c0-9 19-9 19 0z" fill="#111"/><g class="al__down" fill="none" stroke="#f2efe9" stroke-width="15" stroke-linecap="round"><path d="M90 106c14 8 24 14 32 14M31 106c-7 16-8 30-5 46"/></g><g class="al__hands" fill="none" stroke="#f2efe9" stroke-width="15" stroke-linecap="round"><path d="M90 106c16-8 20-28 18-48M31 106C15 98 11 78 13 58"/></g><path d="M26 150V98c0-14 14-19 26-19h16c12 0 26 5 26 19v52c0 14-68 14-68 0z" fill="#f2efe9"/><path d="M26 100h68M26 120h68M26 140h68" stroke="#20222c" stroke-width="9"/><path d="M38 48c0-34 44-34 44 0v8c0 30-44 30-44 0z" fill="#e6b893"/><path d="M36 42c-2-36 50-36 48 0z" fill="#20222c"/><rect x="36" y="45" width="48" height="15" rx="6" fill="#20222c"/><circle cx="51" cy="52" r="3.500" fill="#fff"/><circle cx="69" cy="52" r="3.500" fill="#fff"/></svg>';
const marks = TOUCH.map((n, w) => `<li><span>${Array.from({ length: n }, (_, i) => `<i${i < BUMP[w] ? ' data-real' : ''} data-at="${w}.${i}"></i>`).join('')}</span><small>Week ${w + 1}</small></li>`).join('');

export const html = `<div class="al" data-mode="touch"><div class="al__street" aria-hidden="true"><i class="al__moon"></i><div class="al__row">${HOUSES.map(house).join('')}</div><i class="al__walk"></i>
    <div class="al__spot">${CAR}<b class="al__wee">WEEOO WEEOO</b><i class="al__driver"></i></div>${ACTORS.map(([how, svg]) => `<i class="al__a al__a--${how}">${svg}</i>`).join('')}${THIEF}</div>
  <ol class="al__tally" aria-hidden="true">${marks}</ol>${keys('When the car alarm goes off', ['At every touch', 'At a real bump'], 0)}
  <p class="tw-s ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.al'), street = el.querySelector('.al__street'), spot = el.querySelector('.al__spot'), wee = el.querySelector('.al__wee'), thief = el.querySelector('.al__thief'), driver = el.querySelector('.al__driver'), actors = [...el.querySelectorAll('.al__a')], windows = [...el.querySelectorAll('.al__w')], tally = [...el.querySelectorAll('.al__tally i')], buttons = [...el.querySelectorAll('.tw-keys button')], says = el.querySelector('.tw-s > span');
  let mode = 0, from = 0;
  const scene = timeline({ el, still: LEN - 1.6, frame(now) {
    const t = STILL ? LEN - 1.6 : (now - from) % LEN, touch = mode === 0, W = street.offsetWidth, car = spot.offsetWidth, x0 = spot.offsetLeft, week = clamp(Math.floor((t - FIRST) / WEEK), -1, 7), v = (t - FIRST - week * WEEK) / WEEK, last = t - (FIRST + WEEK * 7);
    // The mark of every time it would have gone off, up to this moment.
    tally.forEach((m) => { const [w, i] = m.dataset.at.split('.').map(Number); m.toggleAttribute('data-on', (touch || m.hasAttribute('data-real')) && (w < week || (w === week && v > (i + 1) / (TOUCH[w] + 1)))); });
    actors.forEach((a, i) => {
      const u = clamp((t - FIRST - i * WEEK + 0.1) / (WEEK + 0.1)), how = ACTORS[i][0], on = u > 0 && u < 1; a.style.opacity = on ? Math.min(1, u * 9, (1 - u) * 9).toFixed(2) : 0; if (!on) return;
      const mid = x0 + car * (0.3 + hash(i, 4) * 0.3), hit = ease(u / 0.45), high = car * 0.42;
      const [x, up, r] = how === 'fall' ? [mid + (1 - hit) * -40 + clamp((u - 0.45) / 0.55) * 90, u < 0.45 ? high + (1 - (u / 0.45) ** 2) * 180 : high + Math.sin(((u - 0.45) / 0.55) * Math.PI) * 40 - clamp((u - 0.6) / 0.4) * high, u * 260] : how === 'hop' ? [x0 - 70 + (car + 110) * u, high - 6 + Math.abs(Math.sin(u * 9)) * 20 - (u < 0.12 || u > 0.9 ? 40 : 0), 0] : [x0 - 160 + (car + 280) * u, 30 + Math.sin(u * 14) * 16, Math.sin(u * 14) * 14];
      a.style.transform = `translate(${x.toFixed(1)}px, ${(-up).toFixed(1)}px) rotate(${r.toFixed(0)}deg)`;
    });
    // Everybody looks at first. Every week of false alarms, fewer do.
    const ringing = week >= 0 && (last > 0.35 ? true : touch ? v > 0.12 && v < 0.92 : BUMP[week] && v > 0.42 && last < 0), care = touch ? [1, 0.62, 0.3, 0.1, 0.03, 0, 0, 0][Math.max(0, week)] : 1;
    windows.forEach((w, i) => { w.toggleAttribute('data-on', !!ringing && (w.hasAttribute('data-lady') || hash(i, 9) < care)); });
    street.toggleAttribute('data-ring', !!ringing); wee.style.transform = `rotate(${(Math.sin(now * 26) * (STILL ? 0 : 3)).toFixed(1)}deg)`;
    // The eighth week: he gets in and drives off, or stands in the light of forty windows.
    const walk = ease(last / 0.7), stands = x0 - (touch ? thief.offsetWidth * 0.35 : thief.offsetWidth * 0.9), away = touch ? clamp((last - 1.5) / 1.5) ** 2 : 0; thief.style.opacity = last > 0 && !(touch && last > 1.2) ? 1 : 0; thief.style.transform = `translate(${(-140 + (stands + 140) * walk).toFixed(1)}px, ${(-Math.abs(Math.sin(last * 14)) * 6 * (walk < 1 ? 1 : 0)).toFixed(1)}px)`; thief.toggleAttribute('data-caught', !touch && last > 0.8); driver.toggleAttribute('data-on', touch && last > 1.2);
    spot.style.transform = `translateX(${(away * (W - x0 + 60)).toFixed(1)}px)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { mode = i; el.dataset.mode = i ? 'bump' : 'touch'; press(buttons, i); says.innerHTML = SAYS[i]; from = scene.t; scene.redraw(); }; });
}
