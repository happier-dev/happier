// The bill comes first, the way a till prints it: line by line, what the server is, where it stands and what it costs. Nothing is bought
// until you say yes; then it gets its stamp and is torn off.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const ASK = 'Make me a Hetzner server for the shop, set up like shop-prod-old. Small is fine.';
const ROWS = [['CX32', 'Hetzner'], ['4 vCPU, 8 GB', '80 GB disk'], ['Falkenstein', 'Germany'], ['Secure web host', '5 recipes'], ['Agents run as', 'happier-agent'], ['Kept', 'Until you delete it']];
const LINES = ['The price was checked with Hetzner a moment ago.', 'Nothing exists until you say yes.', 'Created, in your own Hetzner account. Hetzner bills you directly.', 'Nothing was created, and nothing costs you anything.'];
const PRINT = 5.2, AUTO = 9;

export const html = `<div class="zr"><div class="zr__v"><p class="zr__y">${ASK}</p><div class="zr__m"><p>${mark('claude')}Claude asks for one server</p><i aria-hidden="true"></i></div>
    <div class="zr__w"><div class="zr__p"><p class="zr__h"><b>shop-prod</b><span>A new server for the shop</span></p><dl>${ROWS.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl><p class="zr__t"><span>Every month</span><b>€7.49</b></p><i class="zr__c" aria-hidden="true"></i><p class="zr__k" aria-hidden="true">Yours</p></div></div></div>
  <p class="zr__a ed-reserve" aria-live="polite"><span>${LINES[1]}</span>${reserveHTML(LINES)}</p><p class="zr__s"><button type="button" class="go">Create for €7.49 a month</button><button type="button">Not now</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.zr'), paper = el.querySelector('.zr__p'), says = el.querySelector('.zr__a > span'), [yes, no] = el.querySelectorAll('button'); let answer = '', since = 0, now = 0, held = false, H = paper.offsetHeight;
  const settle = () => { el.dataset.s = answer; set(says, answer === 'yes' ? LINES[2] : answer === 'no' ? LINES[3] : now < PRINT * 0.7 && !STILL ? LINES[0] : LINES[1]); yes.disabled = no.disabled = !!answer && !STILL; };
  const scene = timeline({ el, still: PRINT + 1, frame(t) {
    now = t; H ||= paper.offsetHeight; if (STILL) return settle();
    if (!answer && !held && t > AUTO) { answer = 'yes'; since = t; } if (answer && t - since > (held ? 9 : 6)) { answer = ''; held = false; scene.t = 0; now = 0; settle(); return; }
    // A till prints a line, stops, prints the next one.
    const n = ROWS.length + 4, k = clamp(t / PRINT) * n, out = Math.min(1, (Math.floor(k) + ease(clamp((k % 1) * 1.8))) / n), off = answer === 'no' ? ease((t - since) / 0.7) : 0;
    paper.style.transform = `translateY(${((out - 1) * H - off * H).toFixed(1)}px)`; settle();
  } });
  const say = (word) => { held = true; answer = word; since = now; if (STILL) settle(); }; yes.onclick = () => say('yes'); no.onclick = () => say('no');
}
