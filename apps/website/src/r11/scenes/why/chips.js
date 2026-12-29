// One plate of chips in the middle, and hands from every side. "Three each" is why there are any left for you. A shared model account works the
// same way: everybody may take some, up to the limit you set, and the plate stays with you.
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { hueOf } from '../agent-class/kids.js';
import { each, reach, says, show, stage } from './parts.js';

const LIMIT = 3, ALL = 34;
/** Who reaches in: a name, where the arm comes from, which edge, the sleeve and the hand. */
const HANDS = [['Ana', -210, 0, '#2f9aa8', '#f0c19c'], ['Ben', 190, 0, '#4a7fd6', '#8a5636'], ['Claude Code', -470, 0, hueOf('claude'), '#2c2f45'], ['Jules', 460, 0, '#3f9b74', '#b97a50'], ['Codex', 690, 0, hueOf('codex'), '#2c2f45'], ['Priya', -700, 0, '#8d6bd1', '#cf946a']];
const CLOTH = `<defs><pattern id="wy-check" width="96" height="96" patternUnits="userSpaceOnUse"><path d="M0 0h96v96H0z" class="wy-ck0"/><path d="M0 0h48v96H0zM0 0h96v48H0z" class="wy-ck1"/><path d="M0 0h48v48H0z" class="wy-ck2"/></pattern></defs><path d="M-1200 0h2400v430h-2400z" fill="url(#wy-check)"/><ellipse cx="6" cy="246" rx="176" ry="150" fill="#000" opacity=".16"/><ellipse cx="0" cy="236" rx="172" ry="146" fill="#fffdf8"/><ellipse cx="0" cy="236" rx="132" ry="108" fill="#efe7d8"/>
  <g transform="translate(-330 300)"><circle r="44" fill="#fffdf8"/><circle r="36" fill="#d8402f"/><circle cx="-9" cy="-9" r="9" fill="#fff" opacity=".3"/></g><g transform="translate(330 300)"><path d="M-30-40h60l-7 88h-46z" fill="#fff" opacity=".5"/><path d="M-27-10h54l-5 54h-44z" fill="#e8963c" opacity=".8"/></g>`;
const chip = (i) => { const a = i * 2.4, r = 12 + Math.sqrt(i / ALL) * 92; return `<g class="wy-chip" transform="translate(${(Math.cos(a) * r).toFixed(1)} ${(232 + Math.sin(a) * r * 0.72).toFixed(1)}) rotate(${(i * 67) % 180})"><rect x="-27" y="-6.500" width="54" height="13" rx="3.500" fill="${i % 3 ? '#f3bf4c' : '#e9a935'}"/><path d="M-22-3h42" stroke="#fff0b8" stroke-width="2.600" stroke-linecap="round"/></g>`; };
const MODES = ['Three each', 'As many as they like'];
const SAYS = ['Everybody had some, and the plate is still yours.', 'Without a limit there is nothing left for you.'];

export const html = `<div class="wy wy-chips">${stage(430, `${CLOTH}${each(ALL, chip)}${HANDS.map(() => '<g class="wy-hand"><path class="wy-hand__a" fill="none" stroke-width="42" stroke-linecap="round"/><path class="wy-hand__c" fill="none" stroke="#fffaf0" stroke-width="44" stroke-linecap="butt"/><circle r="19"/><rect class="wy-hand__f" x="-27" y="-6" width="54" height="12" rx="3.500" fill="#f3bf4c"/></g>').join('')}`, `${HANDS.map(([name], i) => `<p class="wy-e wy-tag wy-tag--${i}"><b>${name}</b><i>${each(LIMIT, () => '<u></u>')}</i><em>0</em></p>`).join('')}${says('wy-chips__b', 0, 426, 'Hey!')}`)}
  <div class="wy-keys" role="group" aria-label="How much everybody may take">${MODES.map((m, i) => `<button type="button" aria-pressed="${i === 0}">${m}</button>`).join('')}</div><p class="wy-say" aria-live="polite">${SAYS[0]}</p></div>`;

export function mount(host) {
  const root = host.querySelector('.wy-chips'), arms = [...root.querySelectorAll('.wy-hand')].map((g) => [...g.children]), tags = [...root.querySelectorAll('.wy-tag')], chips = [...root.querySelectorAll('.wy-chip')], keys = [...root.querySelectorAll('.wy-keys button')], line = root.querySelector('.wy-say'), hey = root.querySelector('.wy-chips__b');
  arms.forEach(([a, , h], i) => { a.style.stroke = HANDS[i][3]; h.style.fill = HANDS[i][4]; });
  let free = 0, t0 = 0, now = 0, held = false;
  const frame = (t) => {
    now = t; const wait = 0.5, trip = free ? 0.72 : 1.15, rounds = free ? 6 : LIMIT, end = wait + rounds * trip * 1.25 + (free ? 4 : 5); let u = t - t0;
    if (STILL) u = end - 3; else if (u > end) { if (!held) { free = 1 - free; press(keys, free); } t0 = t; u = 0; }
    const near = reach(root) < 420, taken = []; let eaten = 0;
    HANDS.forEach(([, bx], i) => {
      const [arm, cuff, hand, fry] = arms[i], x0 = near ? [-120, 120, -196, 196, 240, -240][i] : bx, v = (u - wait - (i % 3) * 0.22 - (i % 2) * 0.13) / trip, n = Math.floor(v), f = v - n, going = v >= 0 && n < rounds, k = going ? (f < 0.5 ? ease(f * 2) : 1 - ease(f * 2 - 1)) : 0, got = clamp(going ? n + (f > 0.5 ? 1 : 0) : v < 0 ? 0 : rounds, 0, rounds);
      const a = i * 1.05 + n * 1.7, tx = Math.cos(a) * 58, ty = 226 + Math.sin(a) * 40, ex = lerp(x0, x0 * 0.55, 0.5), x = lerp(x0, tx, k), y = lerp(-46, ty, k), dx = x - x0 * 1.1, dy = y + 130, L = Math.hypot(dx, dy) || 1;
      arm.setAttribute('d', `M${x0 * 1.1} -130Q${ex.toFixed(0)} ${(y * 0.4 - 60).toFixed(0)} ${(x - (dx / L) * 26).toFixed(1)} ${(y - (dy / L) * 26).toFixed(1)}`); cuff.setAttribute('d', `M${(x - (dx / L) * 24).toFixed(1)} ${(y - (dy / L) * 24).toFixed(1)}L${(x - (dx / L) * 16).toFixed(1)} ${(y - (dy / L) * 16).toFixed(1)}`);
      hand.setAttribute('cx', x.toFixed(1)); hand.setAttribute('cy', y.toFixed(1)); fry.setAttribute('transform', `translate(${x.toFixed(1)} ${(y + 8).toFixed(1)}) rotate(${i * 40})`); fry.style.opacity = going && f > 0.5 && f < 0.98 ? 1 : 0;
      taken.push(got); eaten += got; const tag = tags[i], full = got >= LIMIT; tag.style.transform = `translate(${x0.toFixed(0)}px, 52px) translate(-50%, -100%)`; tag.style.opacity = near && i > 1 ? 0 : 1; tag.toggleAttribute('data-full', !free && full); tag.toggleAttribute('data-free', !!free); set(tag.lastElementChild, free ? String(got) : ''); [...tag.children[1].children].forEach((d, j) => d.classList.toggle('on', j < got));
    });
    chips.forEach((c, i) => { c.style.opacity = i >= ALL - eaten ? 0 : 1; }); set(line, SAYS[free]); show(hey, free && eaten >= ALL ? 1 : 0);
  };
  keys.forEach((k, i) => { k.onclick = () => { held = true; free = i; press(keys, i); t0 = now; frame(now); }; });
  timeline({ el: root, frame });
}
