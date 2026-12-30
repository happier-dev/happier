// The race you know from the video games: you against your own ghost. Every release drives against the one before it, over the same
// stretch. If it falls behind, Claude jumps in with a spanner; when nearly nobody was on the road there is no race.
import { helper } from '../issues/parts.js';
import { person } from '../teams/people.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { keys, line, teller } from './parts.js';

/** `gap` is where the release ends up beside its ghost, in kart lengths. */
const RACES = [
  { name: 'Response time', was: '214 ms', is: '289 ms', gap: -1.55, says: '<b>35% slower than the release before it.</b> A diagnosis session is open, with the numbers of both.' },
  { name: 'Errors', was: '0.6%', is: '0.4%', gap: 1.3, says: '<b>Fewer errors than before.</b> Nobody is bothered.' },
  { name: 'App AI cost', was: '$1.14', is: '$1.16', gap: -0.16, says: '<b>2% more for the same 1,000 calls.</b> That’s within your limit.' },
  { name: 'A quiet night', was: '0 requests', is: '3 requests', gap: 0, off: true, says: '<b>Not enough traffic.</b> Three requests prove nothing, so nothing runs after it.' },
], WAIT = '<b>30 minutes each, side by side.</b> The release before drives as the ghost.', T = { go: 0.4, end: 3.4, lap: 9 };

const kart = (hue, dark, name, driver) => `<svg viewBox="0 0 210 130" aria-hidden="true">${driver}<path d="M22 98L34 66h40l12 22h38l14-20 58 14c10 3 12 16 4 18z" fill="${hue}"/><path d="M20 98h182v9H20z" fill="${dark}"/><path d="M24 66l-8-20M10 46h22" stroke="${dark}" stroke-width="7" stroke-linecap="round"/><rect x="82" y="80" width="62" height="21" rx="10.5" fill="#fff"/><text x="113" y="95.5" text-anchor="middle" font-size="14" font-weight="600" fill="#1d2233">${name}</text>
  ${[48, 168].map((x) => `<g class="tl-gk__w" style="transform-origin:${x}px 106px"><circle cx="${x}" cy="106" r="21" fill="#1d2233"/><circle cx="${x}" cy="106" r="9" fill="#cfd6e2"/><path d="M${x} 97v18M${x - 9} 106h18" stroke="#1d2233" stroke-width="3"/></g>`).join('')}</svg>`;
const HELMET = person('priya').replace('<svg', '<svg x="50" y="-3" width="88" height="97"').replace(/<\/svg>$/, '<path d="M34 50c-4-46 56-46 52 0l-6 2c-6-14-34-14-42 0z" fill="#ee6352"/><path d="M55 16h10v20H55z" fill="#fff"/></svg>');
const GHOST = '<path d="M62 92V42c0-40 62-40 62 0v50l-10-9-10 9-11-9-11 9-10-9z" fill="#fff"/><circle cx="86" cy="42" r="4.500" fill="#33405c"/><circle cx="106" cy="42" r="4.500" fill="#33405c"/><ellipse cx="96" cy="55" rx="5" ry="6.500" fill="#33405c"/>'.replace(/\.500/g, '.5');
const SPANNER = '<path d="M80 80L92 46" stroke="#aeb8c8" stroke-width="7" stroke-linecap="round"/><path d="M84 44a11 11 0 1 1 18 6" fill="none" stroke="#aeb8c8" stroke-width="7" stroke-linecap="round"/>';
const tree = (x, h, k) => `<path d="M${x} 150V${150 - h * 0.5}" stroke="#5a4634" stroke-width="8"/><circle cx="${x}" cy="${150 - h * 0.75}" r="${h * 0.36}" fill="var(--t${k})"/><circle cx="${x + h * 0.24}" cy="${150 - h * 0.58}" r="${h * 0.25}" fill="var(--t${k})"/>`;
const flags = (x) => `<path d="M${x} 150V72" stroke="#cfd6e2" stroke-width="4"/>${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `<rect x="${x + 2 + (i % 3) * 13}" y="${74 + Math.floor(i / 3) * 10}" width="13" height="10" fill="${i % 2 ? '#1d2233' : '#fff'}"/>`).join('')}`;
const far = `<svg viewBox="0 0 1200 150" aria-hidden="true">${tree(60, 110, 1)}${tree(190, 84, 2)}${tree(420, 128, 2)}${tree(505, 90, 1)}${flags(640)}${tree(800, 116, 1)}${tree(960, 80, 2)}${tree(1080, 132, 1)}</svg>`;

export const html = `<div class="tl-gk"><div class="tl-gk__g"><i class="tl-gk__t" aria-hidden="true">${far.repeat(4)}</i><i class="tl-gk__r" aria-hidden="true"></i>
    <div class="tl-gk__k tl-gk__k--was">${kart('#dfe6f2', '#aab6cc', 'v1.42', GHOST)}<p><b>${RACES[0].was}</b>the one before</p></div><div class="tl-gk__k tl-gk__k--is"><u aria-hidden="true"></u>${kart('#f6bd3b', '#c98a1c', 'v1.43', HELMET)}<p><b>${RACES[0].is}</b>this release</p></div><i class="tl-gk__h" aria-hidden="true">${helper('claude', { hold: SPANNER })}</i></div>
  ${keys('What the releases are compared on', RACES.map((r) => r.name))}${line(RACES[0].says, [WAIT, ...RACES.map((r) => r.says)])}</div>`;

export function mount(host) {
  const el = host.querySelector('.tl-gk'), track = el.querySelector('.tl-gk__g'), trees = el.querySelector('.tl-gk__t'), road = el.querySelector('.tl-gk__r'), [was, is] = el.querySelectorAll('.tl-gk__k'), claude = el.querySelector('.tl-gk__h'), buttons = [...el.querySelectorAll('.tl-keys button')], wheels = [...el.querySelectorAll('.tl-gk__w')], tell = teller(el);
  let one = 0, began = 0, held = false, gone = 0, last = 0, width = 0, long = 0;
  const show = (i) => { one = i; press(buttons, i); set(was.querySelector('b'), RACES[i].was); set(is.querySelector('b'), RACES[i].is); };
  const scene = timeline({ el, still: 6, frame(now, dt) {
    let t = STILL ? 6 : now - began; if (!STILL && t > T.lap) { began = now; t = 0; if (!held) show((one + 1) % RACES.length); held = false; }
    if (track.clientWidth !== width) { width = track.clientWidth; long = is.offsetWidth; }
    const r = RACES[one], small = width < 820, u = clamp((t - T.go) / (T.end - T.go)), told = t > (r.off ? 0.7 : T.end - 0.5), speed = r.off ? 0 : 560 * ease(t / 0.8) * (r.gap < -1 && t > T.end + 0.9 ? lerp(1, 0.3, ease((t - T.end - 0.9) / 0.8)) : 1); gone += speed * dt; last = speed;
    trees.style.transform = `translateX(${(-(gone * 0.42) % 1200).toFixed(1)}px)`; road.style.backgroundPositionX = `${(-gone).toFixed(0)}px`; wheels.forEach((w) => { w.style.transform = `rotate(${((gone * 2.7) % 360).toFixed(0)}deg)`; });
    // They swap places twice before it is decided, as in every good race.
    const mid = width / 2 - long * 0.5, push = r.gap * ease((u - 0.25) / 0.75) + Math.sin(u * Math.PI * 2.4) * 0.34 * (1 - u) * (r.off ? 0 : 1), half = Math.min(long, small ? 92 : 999), shake = last ? 1 : 0;
    was.style.transform = `translate(${(mid + 62 - push * half * 0.55).toFixed(1)}px, ${(Math.sin(now * 23) * 1.1 * shake).toFixed(1)}px)`; is.style.transform = `translate(${(mid - 62 + push * half * 0.55).toFixed(1)}px, ${(Math.sin(now * 27 + 1) * 1.1 * shake).toFixed(1)}px)`;
    el.toggleAttribute('data-told', told); el.dataset.r = told ? (r.off ? 'off' : r.gap < -1 ? 'bad' : 'ok') : ''; tell(told ? r.says : WAIT);
    const help = r.gap < -1 ? ease((t - T.end - 0.3) / 0.7) : 0; claude.style.opacity = help; claude.style.transform = `translate(${(mid - 62 + push * half * 0.55 - (small ? 48 : 92) - (1 - help) * 240).toFixed(1)}px, ${(-Math.abs(Math.sin(now * 11)) * 7 * (help > 0 ? 1 : 0)).toFixed(1)}px)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; began = scene.t; show(i); scene.redraw(); }; });
}
