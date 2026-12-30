// A hundred people on a town square, and one new pair of shoes with springs under them. First you bounce, then ten. They bounce a little too
// well: over the line somebody hung up beforehand, and they stand in their old shoes again before anybody had to do anything. Mended, ten try
// once more, and then the whole square bounces.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, press, set, timeline } from '../../scenes/scene.js';
import { person } from '../../scenes/teams/people.js';

const CUTS = ['long', 'bob', 'bun', 'short', 'curls', 'swoop', 'beanie', 'bald'], SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'], HAIR = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a', '#8d8a88'], CLOTH = ['#c9764f', '#4d8a5a', '#4f7fae', '#f4efe4', '#9a5f86', '#2f8a8a', '#7a6fb5', '#d0605a'];
/** Five rows of twenty. Who the first ten are is settled once: whoever has the new pair keeps it when more people get one. */
const ROWS = 5, COLUMNS = 20, YOU = 4 * COLUMNS + 9, NINE = [23, 28, 35, 46, 52, 57, 73, 85, 94];
const PEOPLE = Array.from({ length: ROWS * COLUMNS }, (_, i) => { const row = Math.floor(i / COLUMNS), k = i % COLUMNS; return { i, row, x: (k - 9.5 + (row % 2 ? 0.25 : -0.25)) * (54 + row * 3.4) + (hash(i, 1) - 0.5) * 12, y: 372 + row * 46 + (hash(i, 2) - 0.5) * 8, size: 0.4 + row * 0.035, step: i === YOU ? 0 : NINE.includes(i) ? 1 : 2, late: hash(i, 3) }; });
export const STEPS = ['Only you', 'Ten in a hundred', 'Everybody'];
/** What two of them say up there. */
const UP = [[23, 'Whoa!'], [57, 'I can see my house!']];

const HEADS = CUTS.map((hair) => person({ hair, tint: 0, skin: 0, cloth: 'var(--c)' }, { full: true }).replace(/^<svg[^>]*>/, `<symbol id="nsq-${hair}" viewBox="0 0 120 240" overflow="visible">`).replace(/<\/svg>$/, '</symbol>').replaceAll('#3b2a20', 'var(--k)').replaceAll('#f3cfb3', 'var(--s)')).join('');
const SPRING = '<g class="nsq__sp"><path d="M46 238l30 7-30 7 30 7-30 7 30 7" fill="none" stroke="#e8453c" stroke-width="6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></g><path class="nsq__shoe" d="M38 238c0-11 21-11 21 0zM61 238c0-11 22-11 22 0z" fill="#e8453c"/>';
const somebody = ({ i, x, y, size }) => `<g class="nsq__p" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${size.toFixed(3)})"${i === YOU ? ' data-new' : ''}><ellipse cx="0" cy="2" rx="34" ry="8" fill="var(--shade)"/><g style="--s:${SKIN[(i * 7 + 2) % 6]};--k:${HAIR[(i * 5 + (i >> 3)) % 6]};--c:${i === YOU ? '#e8453c' : CLOTH[(i * 3 + (i >> 2)) % 8]}"><g transform="translate(-60 -238)">${SPRING}<use href="#nsq-${i === YOU ? 'curls' : CUTS[(i * 3 + (i >> 3)) % 8]}" width="120" height="240"/></g></g></g>`;
const house = (x, w, h, c, r = 0) => `<g transform="translate(${x} 336)"><path d="M0 0v-${h}${r ? `L${w / 2} -${h + r}L${w} -${h}` : `h${w}`}V0z" fill="var(--${c})"/>${Array.from({ length: Math.floor(h / 62) * Math.floor(w / 46) }, (_, i) => { const n = Math.floor(w / 46), gap = w / n; return `<rect x="${((i % n) * gap + gap / 2 - 10).toFixed(0)}" y="${-h + 24 + Math.floor(i / n) * 60}" width="20" height="32" rx="3" fill="var(--pane)"/>`; }).join('')}</g>`;
const TOWN = `${[[-1000, 170, 190, 'h1', 50], [-830, 130, 150, 'h2'], [-700, 160, 214, 'h3', 60], [-540, 120, 164, 'h1'], [-420, 150, 200, 'h2', 46], [270, 150, 190, 'h3', 50], [420, 124, 156, 'h1'], [544, 160, 216, 'h2', 58], [704, 130, 170, 'h3'], [834, 170, 200, 'h1', 50]].map((a) => house(...a)).join('')}<path d="M-1000 334h2000v400h-2000z" fill="var(--square)"/><path d="M-1000 336h2000" stroke="var(--kerb)" stroke-width="7"/>`;
/** The line somebody hung across the square beforehand: how high is too high. */
const FLAGS = Array.from({ length: 44 }, (_, i) => { const x = -990 + i * 46, y = 204 + Math.sin(((i % 11) / 11) * Math.PI) * 9; return `<path d="M${x} ${y.toFixed(1)}h30l-15 24z" fill="${['#fff', '#e8453c', '#2f8a8a'][i % 3]}"/>`; }).join('');

export const html = ({ id, more }) => `${head({ id, more, h2: 'First you. Then ten in a hundred. Then&nbsp;everybody.', p: 'Put something new online and choose who gets it. If it goes wrong for the few who have it, the old one comes back by&nbsp;itself, even with your computer&nbsp;off.' })}
  <div class="nsq"><svg viewBox="-1000 0 2000 620" aria-hidden="true"><defs>${HEADS}</defs>${TOWN}${PEOPLE.map(somebody).join('')}<g class="nsq__line"><path d="M-1000 204h2000" stroke="var(--kerb)" stroke-width="3"/>${FLAGS}<g class="nsq__sign"><path d="M-42 204v14M42 204v14" stroke="var(--kerb)" stroke-width="4"/><rect x="-74" y="216" width="148" height="40" rx="8"/><text y="243">Too high</text></g></g>${UP.map(([i, text]) => `<g class="nsq__up"><rect x="-${text.length * 5 + 16}" y="-34" width="${text.length * 10 + 32}" height="34" rx="17"/><path d="M-7-1h14l-7 9z"/><text y="-11">${text}</text></g>`).join('')}<g class="nsq__you"><rect x="-32" y="-32" width="64" height="32" rx="16"/><path d="M-7-1h14l-7 9z"/><text y="-10">You</text></g></svg></div>
  <div class="nsq__say"><p>Everybody has it. Nobody bounces too high.</p><div role="group" aria-label="Who gets it">${STEPS.map((name, i) => `<button type="button" aria-pressed="${i === 2}">${name}</button>`).join('')}</div></div>`;

/** What plays by itself, in seconds: ten get it, it is too much and goes back, it is mended, ten again, everybody. */
const PLAY = [[0, 1], [4.2, 1], [6.6, 2], [11.4, 0]], TOO_FAR = 1.5, OLD_AGAIN = 1.9;
export function mount(el) {
  const stage = el.querySelector('.nsq'), nodes = [...stage.querySelectorAll('.nsq__p')], parts = nodes.map((g) => ({ g, body: g.children[1], shade: g.children[0], spring: g.querySelector('.nsq__sp') })), ups = [...stage.querySelectorAll('.nsq__up')], line = stage.querySelector('.nsq__line'), you = stage.querySelector('.nsq__you'), say = el.querySelector('.nsq__say p'), keys = [...el.querySelectorAll('.nsq__say button')], n = (v) => v.toFixed(1);
  // `mended` is set when it has gone wrong once: the first time more than you have it, it is too much.
  let step = STILL ? 2 : 0, since = 0, mended = STILL, wrong = false, held = STILL, began = 0, k = -1, tick = 0, scene;
  const give = (next, t) => { step = next; since = t; wrong = next > 0 && !mended; };
  const words = (t) => { const u = t - since; if (wrong) return u < OLD_AGAIN ? `${step === 1 ? 'Ten' : 'All of them'} have it.` : 'Too high. The old shoes are back, by themselves.'; if (step === 0) return mended ? 'Only you have it, and it’s mended.' : 'Only you have it. Looks good.'; return step === 1 ? 'Ten again, and this time it’s fine.' : 'Everybody has it. Nobody bounces too high.'; };
  function frame(t, dt) {
    tick++;
    if (!held) { let u = t - began; if (u > PLAY.at(-1)[0]) { began = t; u = 0; k = -1; mended = false; } const at = PLAY.findLastIndex(([a]) => u >= a); if (at !== k) { k = at; if (at) mended = true; give(PLAY[at][1], t); } }
    const u = STILL ? 9 : t - since;
    // Back by itself: the choice, too, stands where it stood before.
    press(keys, wrong && u > OLD_AGAIN ? 0 : step); if (held && wrong && u > OLD_AGAIN + 1.6) { mended = true; give(0, t); }
    PEOPLE.forEach((p, i) => {
      const mine = p.step === 0, on = p.step <= step && (mine || u > p.late * (step === 2 ? 0.7 : 0.35)); if (!on && dt && (i + tick) % 3) return; // whoever only stands there sways a little slower
      const bad = wrong && !mine, { g, body, shade, spring } = parts[i]; let up = 0, sway = 0, fall = false;
      const beat = STILL ? 0.3 + (p.late * 0.4) : (t * 1.45 + (step === 2 && !wrong ? p.x / 900 : p.late * 0.6)) % 1, arc = 4 * beat * (1 - beat);
      if (on && !bad) up = arc * (mine ? 74 : 58);
      if (bad && on) { const top = p.y - 200 + Math.min(1, Math.abs(p.x) / 460) * 44, rise = clamp((u - 0.35) / (TOO_FAR - 0.35)), hang = u - TOO_FAR; up = u < 0.75 ? Math.abs(Math.sin(u * 8.4)) * 52 : hang < 0 ? top * (1 - (1 - clamp((u - 0.75) / (TOO_FAR - 0.75))) ** 2) : top * (1 - clamp(hang / 0.75) ** 2); fall = hang > 0.12; sway = up * 0.09 * (p.late - 0.5) * Math.sin(u * 5) * rise; }
      const fresh = on && !(bad && fall), z = p.size, squash = up < 9 && fresh && !STILL ? 0.9 : 1, long = fresh ? 0.75 + clamp(up / 60) * 0.5 : 0;
      g.toggleAttribute('data-new', fresh); body.setAttribute('transform', `translate(0 ${n(-up / z - long * 34)}) rotate(${n(sway || (fresh ? 0 : Math.sin(t * 1.3 + i) * 1.2))}) scale(${n(2 - squash)} ${squash})`); spring.style.transform = `scaleY(${long.toFixed(2)})`; shade.setAttribute('opacity', n(1 - clamp(up / 150) * 0.7));
      const says = UP.findIndex(([who]) => who === i); if (says >= 0) { ups[says].style.opacity = bad && u > 1.15 && u < 2.05 ? 1 : 0; ups[says].setAttribute('transform', `translate(${n(p.x)} ${n(p.y - up - 280 * z)})`); }
      if (mine) you.setAttribute('transform', `translate(${n(p.x)} ${n(p.y - up - (240 + long * 34) * z - 6)})`);
    });
    const alarm = wrong && u > TOO_FAR - 0.35; line.toggleAttribute('data-crossed', alarm); line.style.transform = alarm && !STILL ? `translateY(${n(Math.sin(u * 34) * 5 * clamp(2.6 - u))}px)` : '';
    set(say, words(t));
  }
  scene = timeline({ el: stage, frame });
  // You choose who gets it. The first time others have it, it goes back to you alone; then it is mended.
  keys.forEach((b, i) => { b.onclick = () => { if (!held) mended = false; held = true; give(i, scene.t); scene.redraw(); }; });
}
