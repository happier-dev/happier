// Two weeks of one person's hair, every morning another portrait on the wall. One wild morning is nothing. On the second Tuesday nobody saw her:
// that day is left out, it neither counts nor starts the count again. Choose how many bad days in a row it takes, and see when the comb arrives.
import { STILL, clamp, press, timeline } from '../scene.js';
import { BELL, keys, look, times } from './count.js';

/** Baskets bought, of 100, each day. A day under 50 is a bad hair day; null is a day without a number. */
export const DAYS = [61, 58, 41, 60, 57, 55, 63, 44, null, 39, 42, 59, 62, 60];
const NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], DAY = 0.36, FIRST = 0.35, LEN = FIRST + DAY * 14 + 4.2, HAIR = '#a6442c', DARK = '#7f3020', FACE = '#f1c7a5';
const spikes = (cx, cy, n, a, b, turn = 0) => Array.from({ length: n * 2 }, (_, i) => { const r = i % 2 ? a : b * (0.82 + 0.18 * ((i * 7) % 5) / 4), w = turn + (i / (n * 2)) * Math.PI * 2; return `${(cx + Math.cos(w) * r).toFixed(1)} ${(cy + Math.sin(w) * r).toFixed(1)}`; }).join('L');
/** What the pillow did, and once what fell from the frying pan: [behind the head, on it]. */
const TIDY = [`<path d="M29 62C24 14 96 14 91 62l3 30H26z" fill="${DARK}"/>`, `<path d="M33 60c-4-38 58-38 54 0-12-2-24-10-30-20-4 10-12 17-24 20z" fill="${HAIR}"/>`];
const WILD = {
  2: [`<path d="M${spikes(60, 52, 15, 34, 56, 0.1)}z" fill="${DARK}"/>`, `<path d="M${spikes(60, 36, 11, 19, 32, 0.3)}z" fill="${HAIR}"/>`],
  7: [`<path d="M30 84C24 40 34 28 60 26c40-2 56-26 58-4 1 12-20 6-22 16 14-4 20 2 16 10-4 9-16 2-20 8l0 28z" fill="${DARK}"/>`, `<path d="M33 60C30 34 44 28 62 28c28 0 44-22 48-8 2 8-18 10-24 22l2 18c-14 0-26-8-32-18-4 9-12 15-23 18z" fill="${HAIR}"/><path d="M104 12l9-8M112 22l10-2" stroke="${HAIR}" stroke-width="4" stroke-linecap="round"/>`],
  9: [TIDY[0], `${TIDY[1]}<path d="M10 47C10 24 34 15 60 15s51 8 51 33c0 15-13 16-17 6-3-8-8-11-13-9-8 3-4 15-12 14-7-1-4-14-13-14-8 0-7 12-15 11-7-1-5-9-11-8-8 1-20 12-20-1z" fill="#f3cd86"/><path d="M13 42C15 22 36 11 60 11s46 9 48 31c-14-6-30-8-48-8s-33 2-47 8z" fill="#c77f35"/><path d="M38 20c10-6 36-7 46 1 6 6-2 9-4 15-1 8-8 8-9 1-1-5-12-6-14 0-1 14-11 14-11 2 0-9-16-12-8-19z" fill="#7c3b14"/><path d="M50 10l20-4 4 11-21 5z" fill="#ffe884"/><path d="M53 22l21-5v5l-20 5z" fill="#f3c84a"/>`],
  10: [`<path d="M34 80C26 50 44 44 42 24 41 8 48-6 60-12c12 6 19 20 18 36-2 20 16 26 8 56z" fill="${DARK}"/>`, `<path d="M34 60c-3-20 10-24 12-42C47 4 52-4 60-8c8 4 13 12 14 26 2 18 15 22 12 42-14-2-22-8-26-16-4 8-12 14-26 16z" fill="${HAIR}"/><path d="M46 26q14 8 28 0M48 10q12 7 24 0" fill="none" stroke="${DARK}" stroke-width="3"/>`],
};
const head = (i) => {
  const bad = WILD[i], [back, top] = bad || TIDY;
  return `<svg viewBox="0 0 120 130" aria-hidden="true">${back}<path d="M18 132c2-24 18-30 42-30s40 6 42 30z" fill="${['#3f8f86', '#e0a13a', '#5b7fc7', '#c56b8c'][i % 4]}"/><path d="M50 84h20v20q-10 8-20 0z" fill="#dfab85"/><path d="M36 56c0-30 48-30 48 0v10c0 34-48 34-48 0z" fill="${FACE}"/>${top}<circle cx="50" cy="${bad ? 65 : 64}" r="3" fill="#2a1a16"/><circle cx="70" cy="${bad ? 65 : 64}" r="3" fill="#2a1a16"/>${bad ? '<path d="M44 57l10 3M76 57l-10 3" stroke="#7f3020" stroke-width="3" stroke-linecap="round"/><path d="M54 82q6-5 12 0" fill="none" stroke="#2a1a16" stroke-width="2.500" stroke-linecap="round"/>' : '<path d="M53 78q7 6 14 0" fill="none" stroke="#2a1a16" stroke-width="2.500" stroke-linecap="round"/>'}</svg>`;
};
const SHEET = '<svg viewBox="0 0 120 130" aria-hidden="true"><path d="M0 0h120v130H0z" class="hr-none"/><path d="M60 44v42M46 72l14 14 14-14" class="hr-none2"/></svg>';
const COMB = '<svg class="hr__comb" viewBox="0 0 120 50" aria-hidden="true"><path d="M6 8q54-10 108 0v14H6z" fill="#f2b632"/><path d="M12 20v26M22 20v26M32 20v26M42 20v26M52 20v26M62 20v26M72 20v26M82 20v26M92 20v26M102 20v26M110 20v26" stroke="#f2b632" stroke-width="5" stroke-linecap="round"/></svg>';
const LABELS = ['At once', 'Two days in a row', 'Three days in a row'];
const told = (row) => look(DAYS, 50, { row }).tells, SAY = (row) => { const d = told(row), n = d.length, on = d.map((i) => `${i < 7 ? 'the first' : 'the second'} ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][i % 7]}`).join(' and '); return `You hear about it <b>${times(n)}</b>: on ${on}.`; };
const said = (v, i, tells) => (v === null ? 'No number' : v >= 50 ? '' : tells.includes(i) ? 'Told you' : i > tells.at(-1) && DAYS.slice(tells.at(-1), i).every((x) => x === null || x < 50) ? 'You know' : 'Not yet');
const day = (v, i) => `<li${v !== null && v < 50 ? ' data-bad' : ''}${v === null ? ' data-none' : ''}${told(2).includes(i) ? ' data-told' : ''} data-seen><span class="hr__f">${v === null ? SHEET : head(i)}${COMB}</span><span class="hr__d">${NAMES[i % 7]}</span><b>${v ?? '–'}</b><span class="hr__t">${BELL}<span>${said(v, i, told(2))}</span></span></li>`;

export const html = `<div class="hr"><ol class="hr__w" aria-label="Baskets bought of 100, day by day. The limit is 50.">${DAYS.map(day).join('')}</ol>${keys('How many bad days it takes', LABELS, 1)}<p class="tw-s"><span aria-live="polite">${SAY(2)}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.hr'), items = [...el.querySelectorAll('li')], buttons = [...el.querySelectorAll('.tw-keys button')], says = el.querySelector('.tw-s > span'); let row = 2, from = 0;
  const scene = timeline({ el, still: LEN - 1, frame(now) {
    const t = STILL ? LEN - 1 : (now - from) % LEN, tells = told(row), at = (t - FIRST) / DAY;
    items.forEach((li, i) => { li.toggleAttribute('data-seen', at > i); li.toggleAttribute('data-now', at > i && at < i + 1); li.toggleAttribute('data-told', at > i + 0.4 && tells.includes(i)); const k = clamp((at - i) / 0.6); li.querySelector('.hr__f').style.transform = `rotate(${(Math.sin(k * Math.PI * 2) * (1 - k) * (DAYS[i] !== null && DAYS[i] < 50 ? 5 : 1.5)).toFixed(2)}deg)`; });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { row = i + 1; press(buttons, i); says.innerHTML = SAY(row); const tells = told(row); items.forEach((li, k) => { li.querySelector('.hr__t span').textContent = said(DAYS[k], k, tells); }); from = scene.t; scene.redraw(); }; });
}
