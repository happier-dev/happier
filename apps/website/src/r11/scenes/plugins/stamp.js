// A rubber stamp. You make one thing once, and it is set down in every place it belongs to, from the app to the command line. The print is
// the same everywhere; only the paper changes. Press a place to stamp it there.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { icon } from '../../engines/aui.js';
import { sign } from './parts.js';

const bar = (w, cls = '') => `<i class="b${cls && ` ${cls}`}" style="width:${w}%"></i>`;
const ink = `<b class="sp__i">Cut a release</b>`;
/** Each place in the shape it has, drawn in grey; only what the stamp brings has a word in it. */
const PLACES = [
  { name: 'A tool in Cursor', kind: 'code', body: `<p>${sign('cursor', 18)}${bar(34)}</p>${bar(74)}${bar(58)}${ink}${bar(66)}` },
  { name: 'A command in your terminal', kind: 'term', body: `<p><tt>$</tt>${bar(46)}</p>${bar(62)}${bar(38)}<p><tt>$</tt>${ink}</p>${bar(54)}` },
  { name: 'A page in the sidebar', kind: 'page', body: `<nav>${bar(70)}${bar(56)}${ink}${bar(64)}${bar(48)}</nav><div>${bar(60, 'big')}${bar(92)}${bar(80)}${bar(88)}</div>` },
  { name: 'A button in a session', kind: 'head', body: `<header>${sign('claude', 18)}${bar(28)}${ink}</header>${bar(78)}${bar(64)}${bar(70)}${bar(40)}` },
  { name: 'A tool for every agent', kind: 'chat', body: `<p class="you">${bar(100)}</p><p>${sign('codex', 18)}${bar(52)}</p><p class="tool">${icon('wrench', 15)}${ink}</p>${bar(60)}` },
  { name: 'A step in a workflow', kind: 'flow', body: `<p class="st">${bar(56)}</p><p class="st">${ink}</p><p class="st">${bar(44)}</p>` },
  { name: 'A widget on Home', kind: 'home', body: `<div class="w">${bar(60)}${bar(84)}</div><div class="w">${ink}</div><div class="w">${bar(50)}${bar(76)}</div>` },
  { name: 'And all of it on your phone', kind: 'phone', body: `<div class="ph">${bar(50)}${bar(84)}${bar(66)}${ink}</div>` },
];
const N = PLACES.length, STEP = 1.7, LAP = N * STEP + 4;

export const html = `<div class="sp"><ul>${PLACES.map((p, i) => `<li data-on><button type="button" data-kind="${p.kind}" style="--r:${(((i * 37) % 7) - 3) * 0.9}deg"><span class="sp__c" aria-hidden="true">${p.body}</span><b>${p.name}</b></button></li>`).join('')}</ul>
  <svg class="sp__s" viewBox="0 0 150 190" aria-hidden="true"><path class="a" d="M75 4c22 0 34 14 34 32 0 20-18 28-18 50v26H59V86c0-22-18-30-18-50C41 18 53 4 75 4z"/><path class="a2" d="M82 5c17 3 27 16 27 31 0 20-18 28-18 50v26H78V86c0-24 16-32 16-52 0-12-4-22-12-29z"/><path class="b1" d="M22 112h106a10 10 0 0 1 10 10v32H12v-32a10 10 0 0 1 10-10z"/><path class="b2" d="M12 140h126v14H12z"/><text x="75" y="132" text-anchor="middle">Cut a release</text><path class="c" d="M18 154h114v12H18z"/></svg></div>`;

export function mount(host) {
  const el = host.querySelector('.sp'), list = el.querySelector('ul'), items = [...el.querySelectorAll('li')], stamp = el.querySelector('.sp__s');
  let from = 0, at = 0, since = 0, held = false, x = null;
  const clear = () => items.forEach((li) => { delete li.dataset.on; });
  /** Everything fits on a wide screen; on a narrower one the row slides so that the stamp never leaves the picture. */
  const place = (k, down, lift) => {
    const W = el.clientWidth, total = list.scrollWidth, spot = (i) => { const li = items[i]; const print = li.querySelector('.sp__i'); return [li.offsetLeft + print.offsetLeft + print.offsetWidth / 2, print.offsetTop + print.offsetHeight / 2]; };
    const [ax, ay] = spot(from), [bx, by] = spot(at), px = lerp(ax, bx, k), py = lerp(ay, by, k), slide = clamp(px - W / 2, 0, Math.max(0, total - W));
    list.style.transform = `translateX(${(-slide).toFixed(1)}px)`; x = px - slide;
    stamp.style.transform = `translate(${(x - 75).toFixed(1)}px, ${(py - 166 - (1 - down) * lift).toFixed(1)}px) rotate(${((1 - down) * -7).toFixed(1)}deg)`;
    stamp.style.setProperty('--sq', down > 0.96 ? 0.93 : 1);
  };
  const go = (i) => { from = at; at = i; since = 0; };
  // Without movement every print is there from the start, and the row can be scrolled by hand.
  if (STILL) { stamp.remove(); el.dataset.still = ''; return; }
  items.forEach((li, i) => { const b = li.firstElementChild, press = () => { if (held && i === at && since < 0.4) return; if (!held) { held = true; clear(); } delete li.dataset.on; go(i); }; b.onclick = press; b.onfocus = () => { if (b.matches(':focus-visible')) press(); }; });
  clear();
  timeline({ el, frame(t, dt) {
    since += dt;
    const travel = from === at ? 0.35 : 0.62, k = ease(since / travel), hit = clamp((since - travel) / 0.13), up = clamp((since - travel - 0.32) / 0.3);
    place(k, hit * (1 - ease(up)), 78);
    if (hit >= 1) items[at].dataset.on = '';
    if (held) return;
    if (at < N - 1 ? since > STEP : since > LAP - N * STEP) { if (at === N - 1) clear(); go((at + 1) % N); }
  } });
}
