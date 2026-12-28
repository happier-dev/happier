// A paper chain. The server you like is folded up and cut out once; pull, and there is a whole row of them, hand in hand, from one edge of
// the screen to the other. Each preset has its own shape.
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';

/** What a preset cuts: its paper, what is cut out of the front, and the words. */
const PRESETS = [
  { name: 'Secure web host', hue: '#f4c534', cut: '<path d="M50 58c12 0 18-5 18-5v18c0 14-9 22-18 26-9-4-18-12-18-26V53s6 5 18 5z"/>', says: 'Closed to everything but SSH and the web, with Docker and Caddy ready.' },
  { name: 'Production web server', hue: '#e58a63', cut: '<path d="M28 52h44v12H28zM28 70h12v24H28zM46 70h26v24H46z"/>', says: 'A secure web host for your live apps. Add Uptime Kuma from the app catalog to watch them yourself.' },
  { name: 'Private box', hue: '#9fc7a4', cut: '<circle cx="50" cy="66" r="9"/><path d="M45 70h10l5 26H40z"/>', says: 'On your Tailscale network, with a firewall open only for SSH.' },
  { name: 'Browser bot', hue: '#a9b7ee', cut: '<circle cx="37" cy="68" r="7"/><circle cx="63" cy="68" r="7"/><path d="M34 86h32q-4 10-16 10t-16-10z"/>', says: 'Chrome and fonts, so a Bot can browse and take screenshots.' },
  { name: 'Your own', hue: '#f7c9d3', cut: '<path d="M50 96C34 84 26 76 26 66q0-11 11-11 9 0 13 9 4-9 13-9 11 0 11 11c0 10-8 18-24 30z"/>', says: 'Save the server you like best, and the next one starts there.' },
];
const N = 24, EVERY = 7.4, CUT = 1.9, PULL = 2.6;
/** One link: a server with feet, holding hands with the next. The holes show what is behind the paper. */
const link = (cut) => `<svg viewBox="0 0 100 130" aria-hidden="true"><path fill-rule="evenodd" d="M20 14q0-6 6-6h48q6 0 6 6v62h20v13H80v27q0 5-5 5H62v-10H38v10H25q-5 0-5-5V89H0V76h20z"/><g>${cut}<circle cx="32" cy="24" r="4"/><circle cx="45" cy="24" r="4"/><path d="M28 36h44v5H28z"/></g></svg>`;

export const html = `<div class="zc" style="--hue:${PRESETS[0].hue}"><div class="zc__v" aria-hidden="true"><div class="zc__r">${Array.from({ length: N }, () => `<span>${link(PRESETS[0].cut)}</span>`).join('')}</div><svg class="zc__s" viewBox="0 0 120 80"><g fill="none" stroke="#d9412c" stroke-width="9"><circle cx="98" cy="20" r="14"/><circle cx="98" cy="60" r="14"/></g><g class="zc__1"><path d="M86 26L4 46l78-8z" fill="#c9ced1"/></g><g class="zc__2"><path d="M86 54L4 34l78 8z" fill="#e6e9ea"/></g><circle cx="74" cy="40" r="4" fill="#6b7178"/></svg></div>
  <p class="zc__a" aria-live="polite">${PRESETS[0].says}</p><div class="zc__k" role="group" aria-label="Presets">${PRESETS.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.zc'), view = el.querySelector('.zc__v'), row = el.querySelector('.zc__r'), links = [...row.children], snip = el.querySelector('.zc__s'), keys = [...el.querySelectorAll('.zc__k button')], says = el.querySelector('.zc__a'); let at = 0, held = false, shown = '', W = 0, since = STILL ? -99 : 0, now = 0;
  const pick = (i) => { at = i; since = STILL ? -99 : now; press(keys, i); set(says, PRESETS[i].says); el.style.setProperty('--hue', PRESETS[i].hue); links.forEach((n) => { n.innerHTML = link(PRESETS[i].cut); }); };
  const measure = () => { W = view.clientWidth; }; measure(); addEventListener('resize', measure);
  const scene = timeline({ el, frame(t) {
    now = t; const k = t - since, w = W < 820 ? 84 : clamp(W * 0.069, 96, 132), some = Math.min(N, Math.ceil(W / w / 2) * 2 + 2), out = STILL ? 1 : ease((k - CUT) / PULL), wide = lerp(0.05, 1, out), key = `${W}|${out.toFixed(4)}`;
    // Folded flat it is one server with a thick edge; pulled, every other panel leans the other way until the row is straight.
    if (key !== shown) { shown = key; links.forEach((n, i) => { n.hidden = i >= some; const mid = i - (some - 1) / 2, lean = (1 - out) * (i % 2 ? 1 : -1), one = i === some / 2 && out < 0.02; n.style.width = `${w}px`; n.style.transform = `translate(${(mid * w * wide + W / 2 - w / 2).toFixed(1)}px, 0) ${one ? '' : `scaleX(${(out < 0.02 ? 0.94 : lerp(0.2, 1, out)).toFixed(3)}) skewY(${(lean * 24 * Math.min(1, out * 9)).toFixed(1)}deg)`}`; n.style.zIndex = one ? 2 : 1; n.style.filter = i % 2 ? `brightness(${lerp(0.72, 0.94, out).toFixed(2)})` : ''; }); }
    const c = STILL ? 1 : clamp(k / CUT), a = Math.PI * (-0.95 + c * 1.9), bite = STILL ? 0 : Math.abs(Math.sin(k * 9)) * 15; snip.style.opacity = STILL || c >= 1 ? 0 : 1; snip.style.transform = `translate(${(W / 2 + Math.cos(a) * -(w * 0.62) - 6).toFixed(1)}px, ${(96 - Math.sin(a) * -76 - 40).toFixed(1)}px)`; snip.style.setProperty('--b', `${bite.toFixed(1)}deg`);
    if (!STILL && !held && k > EVERY) pick((at + 1) % PRESETS.length);
  } });
  keys.forEach((key, i) => { key.onclick = () => { held = true; pick(i); scene.redraw(); }; });
}
