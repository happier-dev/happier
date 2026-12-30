// A noodle bar, and five computers behind the counter. The first one orders with everything on it; the others say “Same.”, and the same
// four things rain into all their bowls at once. What it orders is the setup: an agent, a runtime and two tools. The last one brought its
// own egg and gets no second one: what a computer has already is left alone.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';

const H = 500, TOP = 398;
/** What the first one orders, when it falls, and what it is on the menu. */
const ORDER = [['Claude Code', 0.08], ['Node.js', 0.5], ['Chrome', 0.92], ['Docker', 1.34]];
const AT = { ask: 1.85, same: 2.7, eat: 4.1, away: 8, end: 8.7 };
const MENU = ['n8n', 'Caddy', 'Codex', 'OpenCode', 'Claude Code', 'Node.js', 'Chrome', 'Docker', 'Python', 'Go', 'ffmpeg', 'Uptime Kuma', 'Fonts'];
const SAYS = ['', 'Same for me.', 'Same.', 'Same!', 'Same. I brought an egg.'];
const TELL = { order: 'The first one orders: Claude Code, Node.js, Chrome and Docker.', same: 'You look over one list, and the other four get the same.', done: 'Five computers, one order. And nobody got a second egg.' };
const INK = '#1b1d2a', CREAM = '#fff4df', RED = '#d8402f';
/** [x, width, height, case, edge, its own detail] */
const GUESTS = [
  [-436, 154, 218, '#c9ced6', '#a4abb6', '<path d="M-46-218v-12h92v12" fill="#a4abb6"/>'],
  [-218, 146, 244, '#e6dab8', '#c2b48c', '<path d="M-40-244l12-16h56l12 16" fill="#c2b48c"/><path d="M-22-252h44M-20-258h40" stroke="#a39466" stroke-width="2.500"/>'],
  [0, 118, 186, '#7d8796', '#5d6675', '<path d="M34-186v-30" stroke="#5d6675" stroke-width="4"/><circle cx="34" cy="-218" r="6" fill="#7ee2b0"/>'],
  [212, 114, 258, '#4a5068', '#363b50', '<path d="M-57-262h114" stroke="#ff6fb0" stroke-width="6" stroke-linecap="round"/>'],
  [432, 160, 210, '#eef0f4', '#cbd1da', '<circle cy="-205" r="2.500" fill="#8d95a1"/>'],
];

const guest = ([x, w, h, coat, edge, more], i) => { const f = h * 0.44, y = -h + 12, eye = y + f * 0.44, e = Math.min(25, w * 0.19), m = eye + f * 0.3; return `<g transform="translate(${x} ${TOP})"><g class="nb__g" data-k="${i}">
  <rect x="${-w / 2}" y="${-h}" width="${w}" height="${h}" rx="17" fill="${coat}"/><rect x="${-w / 2 + 10}" y="${y}" width="${w - 20}" height="${f}" rx="10" fill="${INK}"/>${more}
  <path d="M${-w / 2 - 3} ${y + f + 10}q${w / 2 + 3} 20 ${w + 6} 0l-${w * 0.3} 66q-${w * 0.2} 14-${w * 0.4} 0z" fill="${CREAM}"/><path d="M${-w * 0.3} ${y + f + 28}l12 34M${-w * 0.08} ${y + f + 32}v40M${w * 0.14} ${y + f + 32}l-2 40M${w * 0.34} ${y + f + 27}l-12 34" stroke="${RED}" stroke-width="5" opacity=".75"/><path d="M${-w / 2 - 3} ${y + f + 10}l-14-9v20zM${w / 2 + 3} ${y + f + 10}l14-9v20z" fill="${CREAM}"/>
  <g class="nb__f"><g class="nb__o" fill="#f6f3ec"><circle cx="${-e}" cy="${eye}" r="7"/><circle cx="${e}" cy="${eye}" r="7"/></g><path class="nb__s" d="M${-e - 9} ${eye + 2}q9-9 18 0M${e - 9} ${eye + 2}q9-9 18 0" fill="none" stroke="#f6f3ec" stroke-width="4.500" stroke-linecap="round"/><path class="nb__m" d="M-8 ${m}q8 6 16 0" fill="none" stroke="#f6f3ec" stroke-width="4" stroke-linecap="round"/><ellipse class="nb__p" cy="${m + 1}" rx="7" ry="6" fill="#f6f3ec"/></g></g>
  <g class="nb__b">${bowl(-m - 60)}</g></g>`; };
const wave = (x, y0, y1, a) => { let d = `M${x} ${y0}`; const n = Math.round((y0 - y1) / 12); for (let i = 0; i < n; i += 1) d += `q${i % 2 ? -a : a}-6 0-12`; return d; };
function bowl(up) {
  const strands = [-9, 0, 9].map((x, i) => `<path d="${wave(x, -74, -74 - up + 8, i % 2 ? 5 : -5)}" fill="none" stroke="#f2c55f" stroke-width="5" stroke-linecap="round"/>`).join('');
  return `<ellipse cy="-64" rx="69" ry="13" fill="#8c2119"/><ellipse cy="-61" rx="61" ry="10" fill="#c77f35"/>
    <g class="nb__w" data-w="2"><path d="M18-52l4-62 37 5-6 60z" fill="#1f4636"/><path d="M27-104l-2 46M41-102l-3 46" stroke="#326650" stroke-width="3"/></g>
    <g class="nb__sl">${strands}</g>
    <g class="nb__w" data-w="0"><g class="nb__n"><path d="M-57-62c4-34 34-36 58-34 30 2 52 6 56 34z" fill="#f2c55f"/><path d="M-46-66c4-18 22-22 34-10M-30-64c4-26 34-28 40-4M-4-66c6-24 32-20 36 2M20-66c4-14 18-12 24-2" fill="none" stroke="#cf9631" stroke-width="4" stroke-linecap="round"/></g></g>
    <g class="nb__w" data-w="1"><ellipse cx="-26" cy="-78" rx="21" ry="16" fill="#fffdf6"/><circle cx="-27" cy="-79" r="9" fill="#f39a2b"/></g>
    <g class="nb__w" data-w="3" fill="none" stroke="#56b04c" stroke-width="4"><circle cx="8" cy="-88" r="5"/><circle cx="22" cy="-80" r="5"/><circle cx="-4" cy="-76" r="5"/><circle cx="37" cy="-74" r="4"/><circle cx="-46" cy="-70" r="4"/></g>
    <path d="M-70-65C-66-20-44-6-30-4v6h60v-6c14-2 36-16 40-61q-70 20-140 0z" fill="${RED}"/><path d="M-66-40l12 10 12-10 12 10 12-10 12 10 12-10 12 10 12-10 12 10 12-10 12 8" fill="none" stroke="${CREAM}" stroke-width="4" stroke-linejoin="round" opacity=".9"/>
    <g class="nb__st" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"><path d="M-34-98q-12-14 0-28t0-28"/><path d="M34-104q12-14 0-28t0-28"/></g>`;
}
const strip = (name, i) => { const x = (i - 6) * 150, w = Math.max(84, name.length * 10.4 + 34), y = 40 + ((i * 7) % 3) * 7; return `<g class="nb__t" style="--i:${i}" data-t="${name}"><path d="M${x - w / 2 + 14} 0V${y}M${x + w / 2 - 14} 0V${y}" stroke="var(--string)" stroke-width="2"/><rect x="${x - w / 2}" y="${y}" width="${w}" height="38" rx="4" fill="${CREAM}"/><text x="${x}" y="${y + 25}" text-anchor="middle" font-size="18" font-weight="500" fill="${INK}">${name}</text><path class="nb__q" pathLength="1" d="M${x - w / 2 - 6} ${y + 20}C${x - w / 2 - 6} ${y - 12} ${x + w / 2 + 8} ${y - 12} ${x + w / 2 + 8} ${y + 19}S${x - w / 2 - 4} ${y + 52} ${x - w / 2 - 5} ${y + 14}" fill="none" stroke="${RED}" stroke-width="4.500" stroke-linecap="round"/></g>`; };
const lamp = (x, i) => `<g class="nb__l" style="--i:${i}"><path d="M${x} 0v128" stroke="var(--string)" stroke-width="3"/><circle cx="${x}" cy="164" r="86" fill="#ff9a4a" opacity=".13"/><path d="M${x - 14} 126h28v10h-28zM${x - 14} 192h28v10h-28z" fill="#3a1a14"/><ellipse cx="${x}" cy="164" rx="40" ry="32" fill="#e8503a"/><path d="M${x - 38} 154h76M${x - 40} 165h80M${x - 37} 176h74" stroke="#b93322" stroke-width="2.500"/></g>`;
const pot = (x, w, c) => `<g transform="translate(${x} ${TOP})"><path d="M${-w / 2}-84h${w}v70q0 14-14 14h${28 - w}q-14 0-14-14z" fill="${c}"/><path d="M${-w / 2 - 8}-92h${w + 16}v12h${-w - 16}z" fill="#98a2ad"/><path d="M${-w / 2}-60h-18v20h18M${w / 2}-60h18v20h-18" fill="none" stroke="#6c7682" stroke-width="8"/></g>`;
const pile = (x, n) => Array.from({ length: n }, (_, i) => `<path transform="translate(${x + (i % 2 ? 3 : -2)} ${TOP - i * 17})" d="M-56-34q4 26 28 32h56q24-6 28-32z" fill="${i % 2 ? '#c2361f' : RED}" stroke="#8c2119" stroke-width="2"/>`).join('');
const jar = (x) => `<g transform="translate(${x} ${TOP})"><path d="M-10-50L-20-118M0-50l4-76M8-50l18-64M-4-50l-4-70" stroke="#dcae6d" stroke-width="6" stroke-linecap="round"/><path d="M-22-58h44l-5 58h-34z" fill="#2f7d78"/></g>`;

export const html = `<div class="nb" data-s="eat"><div class="nb__v"><svg class="nb__d" viewBox="-1000 0 2000 ${H}" aria-hidden="true">
    ${[-900, -640, 640, 900].map(lamp).join('')}${MENU.map(strip).join('')}${GUESTS.map(guest).join('')}
    <path d="M-1000 ${TOP}h2000v22h-2000z" fill="var(--wood)"/><path d="M-1000 ${TOP + 22}h2000v${H - TOP}h-2000z" fill="var(--front)"/>${Array.from({ length: 21 }, (_, i) => `<path d="M${-1000 + i * 100} ${TOP + 22}v90" stroke="#000" stroke-width="3" opacity=".13"/>`).join('')}
    ${pot(-705, 150, '#aab4bf')}${pot(-890, 120, '#8a95a2')}${jar(-588)}${pile(660, 5)}${pile(800, 3)}${jar(566)}${pile(925, 6)}</svg>
    ${GUESTS.map(([x, , h], i) => (SAYS[i] ? `<b class="nb__y" style="--x:${x};--y:${TOP - h - 16}">${SAYS[i]}</b>` : '')).join('')}</div>
  <button type="button">Another round</button><p class="nb__a ed-reserve"><span aria-live="polite">${TELL.done}</span>${reserveHTML(Object.values(TELL))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.nb'), guests = [...el.querySelectorAll('.nb__g')], bowls = [...el.querySelectorAll('.nb__b')].map((b) => [b, [...b.querySelectorAll('.nb__w')], b.querySelector('.nb__sl'), b.querySelector('.nb__n')]), signs = ORDER.map(([n]) => el.querySelector(`[data-t="${n}"]`)), says = [...el.querySelectorAll('.nb__y')], button = el.querySelector('button'), tell = el.querySelector('.nb__a > span');
  const flag = (n, k, on) => { if (n.hasAttribute(k) !== on) n.toggleAttribute(k, on); };
  let now = STILL ? AT.eat + 1 : 0;
  const scene = timeline({ el, frame(t, dt) {
    now += dt; if (now >= AT.end) now = 0;
    const eats = now >= AT.eat && now < AT.away, state = now < AT.ask ? 'order' : now < AT.eat ? 'same' : 'done'; if (el.dataset.s !== state) { el.dataset.s = state; set(tell, TELL[state]); set(button, state === 'done' ? 'Another round' : 'The same for everybody'); }
    // The bowls: new ones slide in, the empty ones leave on the same side everybody's do.
    const slide = STILL ? 0 : now < 0.3 ? (1 - ease(now / 0.3)) * -190 : now > AT.away ? ease((now - AT.away) / 0.6) * 190 : 0, gone = STILL ? 1 : now > AT.away ? 1 - ease((now - AT.away - 0.1) / 0.45) : ease(now / 0.24), eaten = eats ? clamp((now - AT.eat - 0.4) / 3) : now >= AT.away ? 1 : 0;
    bowls.forEach(([b, things, strands, noodles], i) => {
      b.style.transform = `translateX(${slide.toFixed(1)}px)`; b.style.opacity = gone.toFixed(2);
      things.forEach((g) => { const w = Number(g.dataset.w), own = i === 4 && w === 1, at = i ? AT.same + w * 0.2 + i * 0.05 : ORDER[w][1], k = own || STILL ? 1 : clamp((now - at) / 0.3), y = -290 * (1 - k * k), sink = w ? eaten * 14 : 0; g.style.opacity = k > 0 ? (w && eaten > 0.9 ? Math.max(0, 1 - (eaten - 0.9) * 10) : 1) : 0; g.style.transform = `translateY(${(y + sink).toFixed(1)}px)`; });
      noodles.style.transform = `scaleY(${(1 - eaten * 0.86).toFixed(3)})`; strands.style.opacity = eats && eaten < 1 ? 1 : 0; strands.style.transform = `translateX(${(Math.sin(t * 26 + i) * 2.4).toFixed(1)}px) scaleY(${(1 + Math.sin(t * 19 + i) * 0.035).toFixed(3)})`;
    });
    guests.forEach((g, i) => { const sip = eats && eaten < 1, happy = eats && eaten >= 1, look = i && now < AT.same ? -7 : 0, hop = !i || STILL || now > AT.eat ? 0 : Math.max(0, Math.sin((now - AT.ask - i * 0.2) * 9)) * (now > AT.ask + i * 0.2 && now < AT.ask + i * 0.2 + 0.35 ? 12 : 0); flag(g, 'data-sip', sip); flag(g, 'data-happy', happy); g.style.transform = `translateY(${(sip ? 3 + Math.sin(t * 13 + i) * 2 : -hop).toFixed(1)}px)`; g.querySelector('.nb__f').style.transform = `translate(${look}px, ${look ? 3 : 0}px)`; });
    signs.forEach((s, i) => flag(s, 'data-on', STILL || (now >= ORDER[i][1] && now < AT.away))); says.forEach((b, i) => flag(b, 'data-on', STILL || (now >= AT.ask + i * 0.2 && now < AT.eat + 0.3)));
  } });
  button.onclick = () => { now = now < AT.ask ? AT.ask : now < AT.eat ? AT.same : STILL ? AT.eat + 1 : AT.end - 0.4; scene.redraw(); };
}
