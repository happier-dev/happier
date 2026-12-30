// A toy car, a ramp of books, and an egg as the passenger. One more book, one more metre, until it was one too many: back by one. "As far as it goes" is
// the number, "the egg stays whole" is what may not break, and the flag stays at the best try. That is a hill climb.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { agent, each, el, guy, says, show, stage } from './parts.js';

const FLOOR = 262, X0 = -196, BOOK = 26, COLOURS = ['#4a7fd6', '#e8a13a', '#3f9b74', '#d8574b', '#8d6bd1', '#2f9aa8', '#c05f8a'];
/** Metres for 1, 2, 3 … books; from TOO books on the egg does not stay in. */
const FAR = [0.6, 1.1, 1.7, 2.4, 3.1, 3.4], TOO = 6, M = 104, end = (n) => X0 + 60 + FAR[n - 1] * M;
const TAPE = `<path d="M${X0 + 60} ${FLOOR + 22}h1140v16h-1140z" fill="#f0c24b"/>${each(110, (i) => `<path d="M${X0 + 60 + i * (M / 10)} ${FLOOR + 22}v${i % 10 ? 6 : 12}" stroke="#4c443b" stroke-width="1.600"/>`)}${each(10, (i) => `<text x="${X0 + 66 + i * M}" y="${FLOOR + 36}" class="wy-tp">${i} m</text>`)}`;
const ROOM = `<path d="M-1200 ${FLOOR - 40}h2400v190h-2400z" class="wy-g"/><path d="M-1200 ${FLOOR - 50}h2400v10h-2400z" fill="#fffaf0" opacity=".5"/><ellipse cx="60" cy="${FLOOR + 34}" rx="1010" ry="58" class="wy-carpet"/><g transform="translate(-800 ${FLOOR - 40})"><path d="M0-150h250v120H0z" fill="#8d6bd1"/><path d="M-26-96h34v90h-34zM242-96h34v90h-34z" fill="#7a5bd0"/><path d="M8-66h234v50H8z" fill="#a68be0"/><path d="M-10-6v18M260-6v18" stroke="#4c3322" stroke-width="10"/></g><g transform="translate(500 ${FLOOR - 40})"><path d="M0-210h200V0H0z" fill="#8a5a34"/><path d="M10-200h180v58H10zM10-132h180v58H10zM10-64h180V-8H10z" fill="#5a3a22"/>${each(18, (i) => `<path d="M${18 + (i % 6) * 26}-${[146, 78, 12][Math.floor(i / 6)]}v-${38 + ((i * 7) % 14)}h18v${38 + ((i * 7) % 14)}z" fill="${COLOURS[i % 7]}"/>`)}</g>`;
const CAR = '<g class="wy-toy"><g transform="scale(1.35)"><path d="M-34-10q0-14 12-16h42q18 0 18 16v6h-72z" fill="#e2513f"/><g class="wy-egg"><path d="M-13-24q0-28 13-28t13 28z" fill="#fffaf0"/><circle cx="-4" cy="-35" r="2" fill="#23222a"/><circle cx="5" cy="-35" r="2" fill="#23222a"/><path class="wy-egg__m" d="M-3-29q3 3 7 0" fill="none" stroke="#23222a" stroke-width="1.800"/></g><circle cx="-18" cy="-6" r="8" fill="#23222a"/><circle cx="20" cy="-6" r="8" fill="#23222a"/><circle cx="-18" cy="-6" r="3" fill="#d9dde5"/><circle cx="20" cy="-6" r="3" fill="#d9dde5"/></g></g>';
const SPLAT = '<g class="wy-splat"><path d="M-34 0q-6-12 12-12 6-10 20-4 18-6 22 6 20 0 14 10z" fill="#fffaf0"/><ellipse cx="0" cy="-6" rx="13" ry="7" fill="#f0a92c"/></g>';

export const html = `<div class="wy wy-ramp">${stage(334, `${ROOM}${TAPE}<g class="wy-books">${each(TOO, (i) => `<g><path d="M${X0 - 200} ${FLOOR + 14 - (i + 1) * BOOK}h${132 - (i % 3) * 9}v${BOOK - 2}h-${132 - (i % 3) * 9}z" fill="${COLOURS[i]}"/><path d="M${X0 - 196} ${FLOOR + 18 - (i + 1) * BOOK}h${122 - (i % 3) * 9}v3h-${122 - (i % 3) * 9}z" fill="#fff" opacity=".45"/></g>`)}</g><path class="wy-plank2" fill="none" stroke="#c99a62" stroke-width="9" stroke-linecap="round"/><g class="wy-best"><path d="M0 0v-52" stroke="#8a5a34" stroke-width="4"/><path d="M0-52l34 10-34 11z" fill="#3f9b74"/></g>${SPLAT}${CAR}`, `${el('', -446, FLOOR + 26, agent('codex', { up: true }), 80)}${el('wy-ramp__y', 236, FLOOR - 6, guy('jules'), 80)}${says('wy-ramp__b', 236, FLOOR - 186, 'The egg stays whole.')}`)}
  <button type="button" class="wy-go">One more book</button><p class="wy-say" aria-live="polite">Four books, 2.4 metres. The egg is fine.</p></div>`;
const WORDS = ['', 'One book', 'Two books', 'Three books', 'Four books', 'Five books', 'Six books'];
export function mount(host) {
  const root = host.querySelector('.wy-ramp'), books = [...root.querySelectorAll('.wy-books > g')], plank = root.querySelector('.wy-plank2'), car = root.querySelector('.wy-toy'), egg = root.querySelector('.wy-egg'), splat = root.querySelector('.wy-splat'), flag = root.querySelector('.wy-best'), b = root.querySelector('.wy-ramp__b'), line = root.querySelector('.wy-say'), go = root.querySelector('.wy-go');
  let n = 3, best = 2, t0 = 0, now = 0, back = false;
  const next = () => { if (n >= TOO) { n = TOO - 1; back = true; } else if (back) { n = 2; best = 1; back = false; } else n++; };
  const frame = (t) => {
    now = t; let u = STILL ? 3.5 : t - t0; if (u > 3.7) { next(); t0 = t; u = 0; }
    const drop = ease(u / 0.3), high = n * BOOK, top = [X0 - 78, FLOOR + 12 - high], foot = [X0 + 60, FLOOR + 14], tilt = (Math.atan2(foot[1] - top[1], foot[0] - top[0]) * 180) / Math.PI, bad = n >= TOO;
    books.forEach((g, i) => { g.style.opacity = i < n ? 1 : 0; g.style.transform = i === n - 1 && !back ? `translateY(${((1 - drop) * -46).toFixed(1)}px)` : ''; }); plank.setAttribute('d', `M${top[0]} ${top[1]}L${foot[0]} ${foot[1]}`);
    const r = clamp((u - 0.55) / 0.6), run = clamp((u - 1.15) / 1.1), out = 1 - (1 - run) ** 2; let x = lerp(top[0], foot[0], r * r), y = lerp(top[1], foot[1], r * r) - 5, a = tilt;
    if (r >= 1) { x = lerp(foot[0], end(n), out); y = FLOOR + 10; a = 0; if (bad) { const f = clamp(run * 1.7); y -= Math.sin(f * Math.PI) * 74; a = f * 360; } }
    car.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${a.toFixed(1)})`);
    const lost = bad && r >= 1 && run > 0.12, f = clamp((run - 0.12) / 0.5); egg.style.opacity = lost && f >= 1 ? 0 : 1; egg.setAttribute('transform', lost ? `translate(${(f * 34).toFixed(1)} ${(-Math.sin(f * Math.PI) * 60).toFixed(1)}) rotate(${(f * 300).toFixed(0)})` : ''); splat.setAttribute('transform', `translate(${lerp(foot[0], end(n), 0.72)} ${FLOOR + 12})`); splat.style.opacity = lost && f >= 1 ? 1 : 0;
    const done = run >= 1; if (done && !bad && n > best) best = n; flag.setAttribute('transform', `translate(${end(best) + 44} ${FLOOR + 18})`);
    set(b, bad && done ? 'Ah.' : back && done ? 'This one, then.' : 'The egg stays whole.'); show(b, 1); set(line, !done ? `${WORDS[n]}. Let’s see.` : bad ? 'Six books go further. But look at the egg. That one is taken back.' : `${WORDS[n]}, ${FAR[n - 1]} metres. The egg is fine${back ? ', and this is the best one.' : '.'}`);
  };
  go.onclick = () => { next(); t0 = now; frame(now); }; timeline({ el: root, frame });
}
