// The tram, and somebody reads along in your newspaper. You let him: he sees this one paper, and the others stay rolled up in your bag. Fold it,
// and he gets nothing more. He still knows what was on page one, and the scene says so.
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { somebody } from '../teams/people.js';
import { balloon, guy, keys, line, put, range, show, speak, stage, tell } from './parts.js';

const SEAT = 168, SAY = [
  '<b>Ben has the key to this one session.</b> Every other session has a key of its own, and he has none of those.',
  '<b>He gets nothing more.</b> What he has read, he has read. No product can take that back, and we won’t say that ours does.',
];
/** Lines of print nobody else can read. */
const print = (x, y, w, n) => range(n, (i) => `<path d="M${x} ${y + i * 9}h${w - ((i * 17) % 24)}" stroke="#a79f8f" stroke-width="3.4" stroke-linecap="round"/>`);
const side = (x) => `<path d="M${x} -78h100v156h-100z" fill="#f6f0e2"/><path d="M${x + 11} -62h77" stroke="#6f675a" stroke-width="9" stroke-linecap="round"/>${print(x + 10, -42, 38, 6)}<path d="M${x + 54} -44h36v46h-36z" fill="#d6cdba"/>${print(x + 10, 18, 80, 6)}`;
const roll = (x, y, turn, hue) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect x="-13" y="-88" width="26" height="96" rx="6" fill="#efe6d2"/><ellipse cy="-86" rx="13" ry="5" fill="#d2c6ab"/><path d="M-13 -46h26v12h-26z" fill="${hue}"/></g>`;
/** A seated passenger: legs in front of the seat, then the upper body. */
const rider = (i, who, inner = '') => `<g class="se-pap__r" data-i="${i}" transform="translate(${i * SEAT + SEAT / 2} 0)"><path d="M-34 318c-6 40-6 60-5 92M34 318c6 40 6 60 5 92" stroke="#2f3546" stroke-width="30" stroke-linecap="round"/><path d="M-58 428c0-16 34-16 36 0zM22 428c2-16 36-16 36 0z" fill="#1b1c22"/><g class="se-pap__up">${guy(who, -75, 166, 150)}${inner}</g></g>`;

export const html = `<div class="se se-pap">${stage(452, `<path d="M-3000 0h6000v452h-6000z" class="se-pap__wa"/><path d="M-3000 26h6000v138h-6000z" class="se-pap__sk"/><g class="se-pap__ci">${range(34, (i) => { const h = 40 + ((i * 47) % 76); return `<path d="M${-1800 + i * 108} ${164 - h}h${74 + (i % 3) * 14}v${h}h-${74 + (i % 3) * 14}z" class="se-pap__h${i % 3}"/><path d="M${-1786 + i * 108} ${178 - h}h12v12h-12zM${-1762 + i * 108} ${178 - h}h12v12h-12z" class="se-pap__li"/>`; })}</g>
  <path d="M-3000 0h6000v26h-6000zM-3000 164h6000v14h-6000z" class="se-pap__fr"/>${range(9, (i) => `<path d="M${-1352 + i * 336} 20h22v150h-22z" class="se-pap__fr"/>`)}
  <path d="M-3000 40h6000" stroke="#c9ced6" stroke-width="6"/>${range(18, (i) => `<g class="se-pap__st" transform="translate(${-1450 + i * 168} 40)"><path d="M0 0v34" stroke="#3a3f4b" stroke-width="5"/><path d="M-12 34h24l6 26h-36z" fill="none" stroke="#e8c04a" stroke-width="6" stroke-linejoin="round"/></g>`)}
  ${range(18, (i) => `<rect x="${-1508 + i * 168}" y="224" width="160" height="120" rx="22" class="se-pap__se"/>`)}<path d="M-3000 330h6000v26h-6000z" class="se-pap__s2"/><path d="M-3000 428h6000v40h-6000z" class="se-pap__fl"/>
  ${[-8, -7, -6, -5, -4, -3, -2, 1, 2, 3, 4, 5, 6, 7].map((i) => rider(i, somebody(i * 3 + 32), i % 4 === 2 ? '<path d="M-26 262h52v72h-52z" fill="#1c1d23"/><path d="M-21 268h42v60h-42z" fill="#7f8ba8"/>' : '')).join('')}
  ${rider(0, 'ben')}${rider(-1, 'maya')}
  <g transform="translate(-236 432)">${roll(-22, -22, -14, '#d8654f')}${roll(4, -26, -2, '#3f9b84')}${roll(28, -20, 13, '#5a78d8')}<path d="M-54-62h108l-9 58a10 10 0 0 1-10 8h-70a10 10 0 0 1-10-8z" fill="#8a5a3c"/><path d="M-54-62h108l-2 14h-104z" fill="#6f452c"/></g>
  <g class="se-pap__n"><g class="se-pap__a">${side(-100)}</g><g class="se-pap__b">${side(0)}</g><g class="se-pap__t">${side(0)}</g><path d="M0-78V78" stroke="#000" stroke-opacity=".14" stroke-width="3"/></g>
  <circle class="se-pap__l" r="10" fill="#e0a87e"/><circle class="se-pap__l" r="10" fill="#e0a87e"/>
  ${balloon('se-pap__bb', 'Turn the page?')}`)}
  ${keys('This newspaper', ['Let Ben read along', 'Fold it'])}${line(SAY)}</div>`;

export function mount(host) {
  const el = host.querySelector('.se-pap'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], buttons = all('.se-keys button'), say = q('.se-say span'), ben = q('[data-i="0"] .se-pap__up'), maya = q('[data-i="-1"] .se-pap__up'), look = ben.querySelector('.pp__e'), read = maya.querySelector('.pp__e'), paper = q('.se-pap__n'), left = q('.se-pap__a'), right = q('.se-pap__b'), page = q('.se-pap__t'), hands = all('.se-pap__l'), talk = q('.se-pap__bb'), city = q('.se-pap__ci'), straps = all('.se-pap__st'), rest = all('.se-pap__r').filter((r) => +r.dataset.i > 0 || +r.dataset.i < -1).map((r) => r.querySelector('.se-pap__up'));
  let folded = 0, since = 0, held = false, now = 0, k = 0;
  const pick = (i) => { folded = i; since = now; press(buttons, i); tell(say, SAY[i]); };
  const api = timeline({ el, still: 2, frame(t, dt) {
    now = t; if (!STILL && !held && t - since > (folded ? 4.6 : 5.8)) pick(folded ? 0 : 1);
    k = STILL ? folded : clamp(k + (folded ? dt : -dt) / 0.5); const f = ease(k), u = t - since, lean = 1 - f, bump = Math.sin(t * 2.1) * 1.6;
    // The page turns twice while he reads along. Folded, the paper is half as wide and leans away from him.
    put(paper, -84 - f * 36, 342 + bump + f * 6, -f * 7, 1 - f * 0.12); right.setAttribute('transform', `scale(${(1 - f * 1.96).toFixed(3)} 1)`); show(right, f > 0.5 ? 0 : 1); const turn = !folded && !STILL ? ease((((u - 1.2) % 2.6) + 0.001) / 0.7) : 0, flips = !folded && u > 1.2 && u < 5.6 && turn < 1; page.setAttribute('transform', `scale(${(flips ? 1 - turn * 2 : 1).toFixed(3)} ${(flips ? 1 + Math.sin(turn * Math.PI) * 0.05 : 1).toFixed(3)})`); show(page, flips ? 1 : 0);
    put(hands[0], -183 - f * 22, 360 + bump + f * 12); put(hands[1], 15 - f * 128, 360 + bump - f * 2);
    ben.setAttribute('transform', `rotate(${(-lean * 13).toFixed(1)} 0 330) translate(${(-lean * 6).toFixed(1)} 0)`); look.setAttribute('transform', `translate(${(-4.5 * lean + (folded ? 0 : Math.sin(t * 3) * 1.2)).toFixed(1)} ${(3 * lean).toFixed(1)})`); read.setAttribute('transform', `translate(${folded ? -3 : (Math.sin(t * 2.4) * 2.2).toFixed(1)} ${folded ? 0 : 3})`); put(maya, 0, bump * 0.5);
    const line2 = folded ? 'Page one was good,\nthough.' : 'Turn the page?'; speak(talk, line2, 0.55); put(talk, 78 - lean * 40, 160 + lean * 12); show(talk, folded ? ease((u - 0.9) / 0.3) || +STILL : u > 0.5 && u < 1.9 ? 1 : +STILL);
    put(city, -((t * 46) % 324), 0); straps.forEach((s, i) => put(s, -1450 + i * 168, 40, Math.sin(t * 2.1 + i * 0.2) * 6)); rest.forEach((r, i) => put(r, 0, Math.sin(t * 2.1 + i) * 1.6, Math.sin(t * 1.05 + i * 0.5) * 1.5));
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i); if (STILL) api.redraw(); }; });
}
