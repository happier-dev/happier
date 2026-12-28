// A pull request on the shelf where the whole codebase stands: one book for each file it changes, as tall as its change. The line above
// is what you read next: A to Z it jumps all over the shelf, in reading order it goes from the cause to the fix to the tests.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { TOUR, TOUR_DELTA, TOUR_FILES } from './pull-request.js';

const CHAPTERS = { A: 'The cause', B: 'The fix', C: 'What people notice', D: 'The tests' };
/** One line for every file: read in order, they tell the whole change. */
const LINES = {
  'src/stripe/errors.ts': 'A payment can clash with itself. The code can tell that apart from a real error.',
  'src/stripe/client.ts': 'The old automatic retries are off, so there is one place that decides.',
  'src/stripe/retryPolicy.ts': 'After a clash, try again. Exactly once.',
  'src/stripe/confirmIntent.ts': 'The second try uses the same key, so nobody pays twice.',
  'src/api/checkout.ts': 'The checkout waits for that second try and stops asking people to press Pay again.',
  'src/stripe/confirmIntent.test.ts': 'Two payments at the same moment, one charge.',
  'src/stripe/retry.test.ts': 'The second try really does use the first key.',
  '.github/workflows/ci.yml': 'These tests run on the version production uses.',
  'pnpm-lock.yaml': 'Nothing to read here. It is kept aside for you.',
};
const STORY = [...TOUR.flatMap((s) => s.files), 'pnpm-lock.yaml'], N = STORY.length;
const lineCount = (f) => TOUR_DELTA[f].match(/\d+/g).reduce((n, x) => n + +x, 0);
/** A file's place in both orders, and its height between 0 and 1. */
const BOOKS = TOUR_FILES.map(({ f, k }, az) => ({ f, k, az, story: STORY.indexOf(f), tall: Math.sqrt(lineCount(f) / 52) }));
/** The books on both sides: files this change leaves alone. */
const others = (side) => `<p class="bs__o" aria-hidden="true">${Array.from({ length: 30 }, (_, i) => `<i style="--w: ${Math.round(16 + hash(i, side) * 30)}; --h: ${Math.round(58 + hash(i, side + 4) * 38)}; --i: ${(0.05 + hash(i, side + 8) * 0.09).toFixed(3)}"></i>`).join('')}</p>`;
const SHELF = [0, 5.6], LEN = 5.6 + N * 1.5 + 3;

export const html = `<div class="bs" data-order="story"><div class="bs__k" role="group" aria-label="Order of the files"><button type="button" aria-pressed="false">A to Z</button><button type="button" aria-pressed="true">In reading order</button></div>
  <div class="bs__s">${others(1)}<div class="bs__m"><svg aria-hidden="true"><path/><circle r="6"/></svg><ol>${BOOKS.map((b) => `<li style="--x: ${b.story}; --tall: ${b.tall.toFixed(3)}" data-k="${b.k || ''}"><button type="button" aria-label="${b.f}"><span>${b.f.split('/').at(-1)}</span></button></li>`).join('')}</ol></div>${others(2)}</div>
  <ul class="bs__c">${TOUR.map((s) => `<li style="--n: ${s.files.length}"><b>${s.k}</b> <span>${CHAPTERS[s.k]}</span></li>`).join('')}<li><span>Aside</span></li></ul>
  <p class="bs__t ed-reserve"><span>${LINES[STORY[0]]}</span>${reserveHTML(STORY.map((f) => LINES[f]))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bs'), shelf = el.querySelector('.bs__m'), books = [...shelf.querySelectorAll('li')], [line, dot] = shelf.querySelector('svg').children, keys = [...el.querySelectorAll('.bs__k button')], says = el.querySelector('.bs__t span');
  let order = STILL ? 1 : 0, k = order, picked = -1, held = false, drawn = '';
  /** The top of the book read at a step, while the shelf rearranges. */
  const top = (step) => { const i = BOOKS.findIndex((b) => b.story === step), w = shelf.clientWidth / N; return [(lerp(BOOKS[i].az, BOOKS[i].story, ease(k)) + 0.5) * w, shelf.clientHeight - books[i].offsetHeight - 14]; };
  const hop = (a, b) => { const lift = Math.min(shelf.clientHeight * 0.62, 26 + Math.abs(b[0] - a[0]) * 0.34); return [(a[0] + b[0]) / 2, Math.max(6, Math.min(a[1], b[1]) - lift)]; };
  const scene = timeline({ el, len: LEN, frame(t, dt) {
    if (!STILL && !held) order = t < SHELF[1] ? 0 : 1;
    k = STILL ? order : clamp(k + (order ? dt : -dt) / 1.1);
    const at = clamp(held && picked >= 0 ? picked : order ? (t - SHELF[1] - 1.6) / 1.5 : t / (SHELF[1] / (N - 1)), 0, N - 1), step = Math.floor(at), points = Array.from({ length: N }, (_, i) => top(i)), now = held && picked >= 0 ? picked : Math.round(at);
    const d = points.map((p, i) => (i ? `Q${hop(points[i - 1], p).map((v) => v.toFixed(1)).join(' ')} ${p.map((v) => v.toFixed(1)).join(' ')}` : `M${p.map((v) => v.toFixed(1)).join(' ')}`)).join('');
    if (d !== drawn) { drawn = d; line.setAttribute('d', d); }
    const a = points[step], b = points[Math.min(N - 1, step + 1)], c = hop(a, b), u = ease(at - step), q = (i) => (1 - u) * (1 - u) * a[i] + 2 * u * (1 - u) * c[i] + u * u * b[i];
    dot.setAttribute('cx', q(0).toFixed(1)); dot.setAttribute('cy', q(1).toFixed(1));
    books.forEach((book, i) => { book.style.setProperty('--x', lerp(BOOKS[i].az, BOOKS[i].story, ease(k)).toFixed(4)); book.toggleAttribute('data-on', BOOKS[i].story === now); });
    const name = order ? 'story' : 'az'; if (el.dataset.order !== name) { el.dataset.order = name; press(keys, order); }
    set(says, LINES[STORY[now]]);
  } });
  keys.forEach((key, i) => { key.onclick = () => { says.setAttribute('aria-live', 'polite'); order = i; held = false; picked = -1; scene.t = i ? SHELF[1] : 0; scene.redraw(); }; });
  books.forEach((book, i) => { book.firstElementChild.onclick = () => { says.setAttribute('aria-live', 'polite'); held = true; picked = BOOKS[i].story; scene.redraw(); }; });
}
