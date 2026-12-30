// A rainy night, and a taxi drives off with somebody's phone on the back seat. Maya stands at her window with her laptop. She signs the phone
// out, and it is only a piece of glass; on the laptop her work goes on as if nothing had happened.
import { STILL, clamp, hash, run, set } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';

const ROAD = 356;
const wheel = (x) => `<g class="mi-taxi__r" style="transform-origin:${x}px 150px"><circle cx="${x}" cy="150" r="25" fill="#15161c"/><circle cx="${x}" cy="150" r="12" fill="#a7adba"/><path d="M${x} 139v22M${x - 11} 150h22" stroke="#15161c" stroke-width="3"/></g>`;
const TAXI = `<svg class="mi-taxi__c" viewBox="0 0 430 180" aria-hidden="true"><path d="M430 96L640 70v110L430 126z" fill="#ffe99b" opacity=".2"/><path d="M178 6h64v18h-64z" fill="#fff6d8"/><text x="210" y="20" text-anchor="middle" font-size="14" font-weight="700" fill="#23252e">TAXI</text><path d="M12 148V96c0-10 6-15 16-16l62-6 46-42c5-5 11-8 18-8h112c9 0 15 3 21 9l42 41 78 14c15 3 22 12 22 26v34z" fill="#f5b81f"/><path d="M108 76l38-34c3-3 6-4 10-4h50v38zM218 38h44c6 0 9 1 13 5l33 33h-90z" fill="#26304a"/><path d="M12 112h417" stroke="#23252e" stroke-width="9" stroke-dasharray="11 11"/>
  <path d="M212 76v68" stroke="#c9921a" stroke-width="3"/><path d="M120 76c2-14 10-22 26-22h14v22z" fill="#6d3a34"/><g class="mi-taxi__ph" transform="translate(160 40) rotate(10) scale(1.22)"><rect class="glow" x="-10" y="-10" width="40" height="52" rx="14"/><rect width="19" height="33" rx="4.5" fill="#0c0d12"/><rect class="lit" x="2" y="2.5" width="15" height="28" rx="2.5"/></g><circle cx="262" cy="60" r="13" fill="#b97a50"/><path d="M248 56c0-18 29-18 29 0z" fill="#23252e"/><path d="M250 76c0-6 26-6 28 0z" fill="#4a7fd6"/><path d="M412 92h16v14h-16z" fill="#fff3c4"/>${wheel(94)}${wheel(338)}</svg>`;
const ROOM = `<div class="mi-taxi__w"><svg viewBox="0 0 300 220" aria-hidden="true"><rect width="300" height="220" rx="6" fill="#f7cf8c"/><path d="M0 0h40c6 60-4 120-40 160zM300 0h-40c-6 60 4 120 40 160z" fill="#d9604f"/><path d="M196 30h58v44h-58z" fill="#fff" opacity=".5"/></svg><i>${person('maya')}</i><svg class="mi-taxi__lap" viewBox="0 0 150 92" aria-hidden="true"><rect x="14" y="2" width="122" height="78" rx="7" fill="#c9ccd4"/><circle cx="75" cy="41" r="7" fill="#fff" opacity=".6"/><path d="M0 80h150l-8 10H8z" fill="#aeb2bd"/></svg><b></b></div>`;
const STREET = `<svg class="mi-taxi__h" aria-hidden="true"><defs><pattern id="mi-town" width="760" height="${ROAD - 40}" patternUnits="userSpaceOnUse" x="40"><g fill="var(--town)"><path d="M0 316V90h180v226zM196 316V20h150v296zM362 316V120h210v196zM588 316V56h156v260z"/></g>${[[24, 120], [104, 120], [24, 200], [220, 60], [284, 60], [220, 140], [284, 220], [388, 160], [470, 160], [470, 236], [612, 96], [680, 96], [612, 180], [680, 256]].map(([x, y], i) => `<rect x="${x}" y="${y}" width="36" height="46" rx="3" fill="${i % 3 ? 'var(--dark)' : '#f0c36b'}"/>`).join('')}</pattern></defs><rect width="100%" height="${ROAD - 40}" fill="url(#mi-town)"/></svg>`;
const SAYS = { gone: 'Maya’s phone is on the back seat, and the taxi is on its way.', out: '<b>The phone is signed out.</b> Maya is still in, and carries on from her laptop.' };

export const html = `<div class="mi mi-taxi" data-s="out"><div class="mi-taxi__s">${STREET}<div class="mi-taxi__road" aria-hidden="true"></div>${ROOM}<div class="mi-taxi__t">${TAXI}</div><canvas aria-hidden="true"></canvas></div>
  <button type="button" class="mi-go"><span class="ed-reserve"><span>Sign the phone out</span>${reserveHTML(['Sign the phone out', 'Lose it again'])}</span></button><p class="mi-say ed-reserve"><span aria-live="polite">${SAYS.out}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mi-taxi'), canvas = el.querySelector('canvas'), taxi = el.querySelector('.mi-taxi__t'), button = el.querySelector('.mi-go'), label = button.querySelector('.ed-reserve > span'), told = el.querySelector('.mi-say span'); let state = 'gone', since = 0, now = 0, held = false, wide = 0, tall = 0, size = 1;
  const go = (s, t = now) => { state = s; since = t; el.dataset.s = s; told.innerHTML = SAYS[s]; set(label, s === 'out' ? 'Lose it again' : 'Sign the phone out'); };
  go(STILL ? 'out' : 'gone');
  const scene = {
    el, canvas, still: 0,
    layout(w, h) { wide = w; tall = h; size = taxi.offsetWidth / 430; },
    frame(c, t) {
      now = t; const u = t - since; if (!held && !STILL && u > (state === 'gone' ? 2.3 : 5)) go(state === 'gone' ? 'out' : 'gone', t);
      // It drives past again and again; the phone stays on its seat.
      const span = wide + 480 * size, q = STILL ? 0.52 : ((t * 150 * size + span * 0.34) % span) / span, x = q * span - 460 * size; taxi.style.transform = `translate(${x.toFixed(1)}px, ${(STILL ? 0 : Math.sin(t * 13) * 1.2).toFixed(1)}px)`; taxi.style.setProperty('--turn', `${((x * 360) / (157 * size) % 360).toFixed(0)}deg`);
      c.strokeStyle = 'rgba(190,210,255,.34)'; c.lineWidth = 1.4; c.beginPath(); const drops = Math.min(170, wide / 9); for (let i = 0; i < drops; i += 1) { const z = 0.6 + hash(i, 2) * 0.7, y = ((hash(i, 1) + t * 0.95 * z) % 1.1) * tall, dx = ((hash(i, 3) * 1.1 - 0.05) * wide) - y * 0.12; c.moveTo(dx, y); c.lineTo(dx - 3 * z, y + 19 * z); } c.stroke();
    },
  };
  button.onclick = () => { held = true; go(state === 'out' ? 'gone' : 'out'); scene.redraw(); };
  return run(scene);
}
