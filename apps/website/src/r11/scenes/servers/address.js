// From a sentence to an address. One line holds the app all the way: first your words, then the setup, then the places it runs at, and
// the last one opens only when you say yes.
import { mark } from '../markup.js';
import { STILL, set, timeline, typed } from '../scene.js';
import { SHIP_STOPS } from '../../engines/ship-journey.js';
import { keysHTML, steps, wordsHTML } from './steps.js';

const LINES = [
  ['An order page for our bakery. Pickup tomorrow, pay online.', 'Your words'], ['Self-hosted ordering app, on your own server', 'One of three setups'], ['localhost:3000', `${mark('claude')}Claude builds it`],
  ['pr-142.preview.happier.dev', 'Checks passed'], ['rye.example.com', 'Waits for your yes'], ['rye.example.com', 'Live'],
];
const GATE = 4, LIVE = 5;

export const html = `<div class="ad" data-at="${LIVE}"><div class="ad__l"><div class="ad__b card"><i class="ad__o" aria-hidden="true"></i><p>${LINES[LIVE][0]}</p><span>${LINES[LIVE][1]}</span><button type="button" class="go" inert>Allow once</button></div></div>
  ${keysHTML(SHIP_STOPS, 'From idea to live app', undefined, LIVE)}${wordsHTML(SHIP_STOPS, LIVE)}</div>`;

export function mount(host) {
  const el = host.querySelector('.ad'), line = el.querySelector('.ad__b p'), state = el.querySelector('.ad__b span'), yes = el.querySelector('.ad__b button');
  const walk = steps({ el, every: 6, still: LIVE, waits: (i) => i === GATE && walk.since < 14, show(i) { el.dataset.at = i; state.innerHTML = LINES[i][1]; yes.inert = i !== GATE; if (STILL) set(line, LINES[i][0]); } });
  yes.onclick = () => walk.go(LIVE);
  timeline({ el, frame(t, dt) { if (STILL) return; walk.tick(dt); typed(line, LINES[walk.at][0], walk.at === LIVE ? 1 : walk.since / 1.1); } });
}
