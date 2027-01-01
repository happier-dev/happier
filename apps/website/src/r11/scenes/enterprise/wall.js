// The small print, painted in letters as tall as a door on a wall as wide as the screen. A painter on a ladder finishes the sentence, letter by letter.
import { STILL, clamp, press, timeline } from '../scene.js';
import { somebody, person } from '../teams/people.js';
import { keys, robot, wear } from './parts.js';

/** [the paper, its sentence on the wall] */
export const SENTENCES = [
  ['Data agreement', 'It applies by itself.'], ['Who processes what', 'You hear of a new one 30 days before.'], ['If something leaks', 'We tell you. Without undue delay.'],
  ['If somebody finds a hole', 'Answered within 5 business days.'], ['When you leave', 'Your data goes within 90 days.'], ['What we don’t have', 'No certificate. We say so here.'],
];
const HAT = '<path d="M38 36l6-24 30-3 8 25z" fill="#f4efe4"/><path d="M30 38c20-10 42-10 60-3l-3 6c-18-5-38-5-54 2z" fill="#e4dccb"/>';
const words = (text) => text.split(' ').map((word) => `<span>${[...word].map((c) => `<i>${c}</i>`).join('')}</span>`).join(' ');
export const html = `<div class="en en-wa"><div class="en-wa__s"><p class="en-wa__t" aria-live="polite">${words(SENTENCES[2][1])}</p>
    <div class="en-wa__p" aria-hidden="true"><i class="en-wa__l"></i><i class="en-wa__a">${wear(robot('claude', { up: true }), HAT)}<b></b></i></div><i class="en-wa__m" aria-hidden="true">${person(somebody(11), { full: true })}</i><i class="en-wa__pot" aria-hidden="true"></i></div>
  ${keys('Which paper', SENTENCES.map(([name]) => name), 2)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-wa'), stage = el.querySelector('.en-wa__s'), text = el.querySelector('.en-wa__t'), painter = el.querySelector('.en-wa__p'), buttons = [...el.querySelectorAll('.en-keys button')];
  let n = 2, since = 0, letters = [], held = false, x = null;
  const write = (i, t) => { n = i; since = t; press(buttons, i); text.innerHTML = words(SENTENCES[i][1]); letters = [...text.querySelectorAll('i')]; };
  letters = [...text.querySelectorAll('i')];
  const scene = timeline({ el, still: 9, frame(t, dt) {
    if (!STILL && !held && t - since > 6) write((n + 1) % SENTENCES.length, t);
    // A third of it is already there when you arrive; the painter paints the rest.
    const k = STILL ? 1 : clamp(0.34 + (t - since) / 3.2), done = Math.round(letters.length * k); letters.forEach((l, i) => l.toggleAttribute('data-on', i < done));
    const l = letters[Math.min(letters.length - 1, done)], r = l.getBoundingClientRect(), s = stage.getBoundingClientRect(), to = Math.min(s.width - 44, r.right - s.left + 34), y = r.top - s.top + r.height * 0.55;
    x = x === null || STILL ? [to, y] : [x[0] + (to - x[0]) * Math.min(1, dt * 9), x[1] + (y - x[1]) * Math.min(1, dt * 9)]; painter.style.transform = `translateX(${x[0].toFixed(1)}px)`; painter.style.setProperty('--y', `${x[1].toFixed(1)}px`); painter.toggleAttribute('data-at', k < 1);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; write(i, STILL ? 0 : scene.t); scene.redraw(); }; });
}
