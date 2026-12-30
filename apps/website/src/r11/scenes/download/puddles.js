// The opening of /download: a square after the rain. The puddles have the shape of a monitor, a laptop, a tablet and a phone, and the same moon looks out
// of every one of them. Somebody in a yellow raincoat jumps from one into the next; the moon falls to pieces, and is whole again.
import { robot } from '../always-on/parts.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';

const each = (list, draw) => list.map(draw).join('');
/** A drawing (`<svg …>`) set down inside another one, `w` wide, its feet on `y`. */
const stand = (svg, x, y, w) => { const [, , vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number), h = (w * vh) / vw; return svg.replace('<svg ', `<svg x="${x - w / 2}" y="${(y - h).toFixed(1)}" width="${w}" height="${h.toFixed(1)}" `); };

/** The water, seen from above; lying on the ground it is squeezed and slanted. `r` is how big the moon is in it. */
const SHAPES = {
  monitor: ['<rect x="-165" y="-150" width="330" height="206" rx="18"/><rect x="-26" y="54" width="52" height="36"/><rect x="-84" y="84" width="168" height="26" rx="13"/>', 30],
  laptop: ['<rect x="-126" y="-124" width="252" height="164" rx="16"/><rect x="-160" y="50" width="320" height="30" rx="15"/>', 26],
  tablet: ['<rect x="-80" y="-104" width="160" height="208" rx="20"/>', 22], phone: ['<rect x="-46" y="-94" width="92" height="188" rx="22"/>', 16],
};
const LIE = 'matrix(1 0 -.22 .52 0 0)', STRIPS = 6;
/** Where the four lie on a wide screen and on a phone: x, y, size. */
const FOUR = [['monitor', -432, 306, 1, -84, 206, 0.62], ['laptop', -88, 336, 1, 92, 270, 0.62], ['tablet', 212, 306, 1, -112, 338, 0.72], ['phone', 420, 338, 1, 62, 372, 0.78]];
const MORE = [['phone', -676, 352, 0.95], ['laptop', -838, 288, 0.8], ['tablet', -1056, 350, 0.95], ['laptop', 640, 292, 0.8], ['monitor', 880, 344, 0.86], ['phone', 1112, 296, 0.8]];
const puddle = ([kind, x, y, s, px, py, ps], i) => `<g class="pd-p"${px === undefined ? '' : ` data-p="${i}"`} style="--x:${x}px;--y:${y}px;--s:${s};--px:${px ?? x}px;--py:${py ?? y}px;--ps:${ps ?? s}"><g transform="${LIE}" class="pd-rim">${SHAPES[kind][0]}</g><g clip-path="url(#pd-${kind})"><path class="pd-water" d="M-220-90h440v180h-440z"/>
    <g class="pd-star"><circle cx="-${kind === 'phone' ? 26 : 58}" cy="-26" r="1.8"/><circle cx="${kind === 'phone' ? 24 : 62}" cy="14" r="1.6"/><circle cx="${kind === 'phone' ? -20 : -34}" cy="24" r="1.3"/></g><g transform="translate(${{ monitor: 34, laptop: 26, tablet: 8, phone: 2 }[kind]} -14) scale(${(SHAPES[kind][1] / 34).toFixed(3)})">${each([...Array(STRIPS)], (_, k) => `<g class="pd-m"><use href="#pd-moon" clip-path="url(#pd-s${k})"/></g>`)}</g></g><g class="pd-ring" transform="${LIE}">${SHAPES[kind][0]}</g></g>`;

const COAT = '#f2c14e', KID = person({ hair: 'bob', tint: 2, skin: 1, cloth: COAT }, { full: true }).replace('</svg>', `<path d="M27 138h66l9 46q-42 12-84 0z" fill="${COAT}"/><path d="M60 92v94" stroke="#d99f2b" stroke-width="3"/><path d="M34 62C24 6 96 6 86 62" fill="none" stroke="${COAT}" stroke-width="13" stroke-linecap="round"/><path d="M40 204h20v32H33q0-10 7-12zM61 204h20v20q8 2 8 12H61z" fill="#d8483b"/></svg>`);
const umbrella = (x, y, c, c2) => `<g transform="translate(${x} ${y + 10})"><path d="M0 0v56" stroke="#2c3242" stroke-width="3.500"/><path d="M-50 4Q-44-40 0-42 44-40 50 4 38-6 25 4 12-6 0 4-12-6-25 4-38-6-50 4z" fill="${c}"/><path d="M-25 4Q-20-34 0-42 20-34 25 4 12-6 0 4-12-6-25 4z" fill="${c2}"/></g>`;
const house = (x, w, h, roof, lit) => `<g transform="translate(${x} 128)"><path class="pd-house" d="M-9 2V-${h - 14}H0V-${h}l${roof ? `${w / 2}-${roof} ${w / 2} ${roof}` : `${w} 0`}V2z"/>${each([...Array(Math.floor(w / 26))], (_, i) => `<rect class="${lit.includes(i) ? 'pd-lit' : 'pd-out'}" x="${10 + i * 26}" y="${14 - h}" width="11" height="15" rx="1.500"/>`)}</g>`;
const HOUSES = [[-1210, 120, 62, 22, [1]], [-1084, 92, 48, 0, [0, 2]], [-986, 132, 70, 26, [2, 3]], [-848, 84, 44, 16, []], [-758, 146, 58, 0, [1, 4]], [-606, 96, 72, 24, [2]], [-504, 120, 46, 18, [0]], [-378, 84, 60, 0, [1]], [-288, 140, 50, 22, [3]], [-142, 92, 68, 20, [0, 1]], [-44, 116, 44, 0, [2]], [78, 90, 58, 20, []], [174, 138, 48, 0, [0, 4]], [318, 96, 40, 16, [1]], [420, 124, 56, 0, [0, 3]], [550, 88, 70, 22, [1]], [644, 140, 46, 18, [2]], [790, 96, 62, 0, [0, 2]], [892, 118, 50, 20, [3]], [1016, 90, 72, 24, [1]], [1112, 130, 48, 0, [0, 2]]];
const lamp = (x) => `<g transform="translate(${x} 0)"><path d="M0 214V84q0-14 14-14h8" fill="none" class="pd-post" stroke-width="5"/><path d="M12 70h22l5 14H7z" class="pd-post pd-post--f"/><circle cx="23" cy="92" r="11" fill="#ffe9b8"/><circle cx="23" cy="92" r="26" fill="#ffdf9a" opacity=".14"/><path d="M4 86h38" class="pd-post" stroke-width="4" stroke-linecap="round"/></g>`;
const STARS = [-1120, -930, -802, -640, -556, -410, -322, -190, -92, 40, 150, 236, 470, 566, 700, 812, 968, 1090];

const WORDS = [['Desktop', 'Your desk.', 'macOS, Windows and Linux.'], ['Laptop', 'Your lap, on the train.', 'The same session, where you left it.'], ['Tablet', 'The sofa.', 'iPad and Android, with the whole app on it.'], ['Phone', 'Your pocket.', 'iPhone and Android, when an agent asks you something.']];
export const html = `<div class="pd"><div class="pd__s"><svg class="pd__w" viewBox="-1200 0 2400 440" width="2400" height="440" role="img" aria-label="A square at night, after the rain. The puddles have the shape of a monitor, a laptop, a tablet and a phone, and the same smiling moon is in every one. Somebody in a yellow raincoat jumps from one into the next.">
    <defs><linearGradient id="pd-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="pd-c0"/><stop offset="1" class="pd-c1"/></linearGradient>${each(Object.keys(SHAPES), (k) => `<clipPath id="pd-${k}">${SHAPES[k][0].replaceAll('<rect ', `<rect transform="${LIE}" `)}</clipPath>`)}${each([...Array(STRIPS)], (_, k) => `<clipPath id="pd-s${k}"><path d="M-40 ${-36.7 + k * 12}h80v13.400h-80z"/></clipPath>`)}
      <g id="pd-moon"><circle r="34" fill="#ffdf9a"/><path d="M-34 0A34 34 0 0 0 20 27.500 38 38 0 0 1-22-26 34 34 0 0 0-34 0z" fill="#f3bf6c"/><circle cx="18" cy="-19" r="5" fill="#f3c67c"/><circle cx="25" cy="-6" r="2.800" fill="#f3c67c"/><circle cx="-9" cy="-5" r="3.600" fill="#5b3a1c"/><circle cx="11" cy="-5" r="3.600" fill="#5b3a1c"/><path d="M-10 7q11 12 22 0" fill="none" stroke="#5b3a1c" stroke-width="3.600" stroke-linecap="round"/></g></defs>
    <path d="M-3000 0H3000V130H-3000z" fill="url(#pd-sky)"/>${each(STARS, (x, i) => `<circle class="pd-dot" cx="${x}" cy="${18 + ((i * 29) % 40)}" r="${1.2 + (i % 3) * 0.5}"/>`)}<g class="pd-up"><use href="#pd-moon"/></g>
    ${each(HOUSES, (h) => house(...h))}<path class="pd-ground" d="M-3000 128H3000V900H-3000z"/><path class="pd-kerb" d="M-3000 128H3000v7H-3000z"/><g class="pd-stones">${each([164, 196, 236, 284, 342, 410], (y, r) => `<path d="M-3000 ${y}H3000"/>${each([...Array(17)], (_, i) => `<path d="M${-1240 + i * 155 + (r % 2) * 76} ${y}l${-6 - r * 2} ${[32, 40, 48, 58, 68, 40][r]}"/>`)}`)}</g>
    ${each([-560, 548, -1140, 1010], lamp)}${each(MORE, puddle)}
    <g class="pd-far">${umbrella(-722, 268, '#3e8d8d', '#57a9a4')}${stand(robot('claude'), -738, 384, 62)}${umbrella(-930, 190, '#c05f8a', '#d97fa4')}${stand(person('maya', { full: true, arm: 'hold' }), -948, 308, 52)}${umbrella(-1130, 270, '#4f7fae', '#6b9ac6')}${stand(robot('codex'), -1146, 386, 62)}${umbrella(748, 196, '#d8574b', '#ec8072')}${stand(person('ben', { full: true, arm: 'hold' }), 730, 314, 52)}${umbrella(1046, 258, '#e8a13a', '#f3bd68')}${stand(robot('antigravity'), 1030, 376, 62)}</g>
    ${each(FOUR, puddle)}
    <g class="pd-drops" aria-hidden="true">${each([...Array(14)], (_, i) => `<circle r="${2.2 + (i % 3)}"/>`)}</g><g class="pd-kid"><g class="pd-kid__in">${stand(KID, 0, 0, 54)}</g></g></svg></div>
  <div class="pd__k" role="group" aria-label="Jump to">${each(WORDS, ([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`)}</div><p class="pd__n"><b>${WORDS[0][1]}</b> <span>${WORDS[0][2]}</span></p></div>`;

const JUMP = 0.62, STAY = 2.7, ROUND = [0, 1, 2, 3, 2, 1];
export function mount(host) {
  const el = host.querySelector('.pd'), kid = el.querySelector('.pd-kid'), inner = el.querySelector('.pd-kid__in'), drops = [...el.querySelectorAll('.pd-drops circle')], keys = [...el.querySelectorAll('.pd__k button')], bold = el.querySelector('.pd__n b'), line = el.querySelector('.pd__n span');
  const waters = [...el.querySelectorAll('[data-p]')].map((g) => ({ g, strips: [...g.querySelectorAll('.pd-m')], hit: -9 }));
  const narrow = matchMedia('(max-width: 819px)');
  /** Where the raincoat stands in a puddle: on its left, so the moon has the rest. */
  const spot = (i) => { const [, x, y, s, px, py, ps] = FOUR[i], a = narrow.matches ? [px, py, ps] : [x, y, s]; return { x: a[0] - [92, 74, 44, 42][i] * a[2], y: a[1] + [26, 18, 30, 26][i] * a[2], k: narrow.matches ? 0.84 : 1 }; };
  let from = 0, to = 0, start = -JUMP, now = 0, step = 0, held = false, landed = true;
  const say = (i) => { press(keys, i); set(bold, WORDS[i][1]); set(line, WORDS[i][2]); };
  const scene = timeline({ el, frame(t) {
    now = t;
    if (!STILL && !held && landed && t - start > JUMP + STAY - (step ? 0 : 1.6)) { step += 1; go(ROUND[step % ROUND.length]); }
    const k = STILL ? 1 : clamp((t - start) / JUMP), a = spot(from), b = spot(to), air = Math.sin(k * Math.PI), squat = landed ? Math.max(0, 1 - (t - start - JUMP) / 0.22) * 0.14 : 0;
    if (k >= 1 && !landed) { landed = true; waters[to].hit = t; }
    kid.style.transform = `translate(${lerp(a.x, b.x, ease(k)).toFixed(1)}px, ${(lerp(a.y, b.y, k) - air * (54 + Math.abs(b.x - a.x) * 0.1)).toFixed(1)}px) scale(${a.k})`;
    inner.style.transform = STILL ? '' : `rotate(${(air * (b.x < a.x ? -9 : 9)).toFixed(1)}deg) scale(${(1 + squat * 0.7).toFixed(3)}, ${(1 - squat + air * 0.05).toFixed(3)})`;
    waters.forEach((w, i) => { const u = t - w.hit, big = u < 1.7 ? 17 * (1 - u / 1.7) ** 2 : 0; w.strips.forEach((s, n) => { s.style.transform = STILL ? '' : `translateX(${(Math.sin(t * 9 + n * 1.9 + i) * big + Math.sin(t * 1.7 + n * 0.8 + i) * 0.9).toFixed(1)}px)`; }); });
    const u = t - waters[to].hit; drops.forEach((d, i) => { const on = !STILL && u >= 0 && u < 0.7; d.style.opacity = on ? 1 : 0; if (on) { const v = ((i / 13) * 2 - 1) * 120; d.style.transform = `translate(${(b.x + v * u).toFixed(1)}px, ${(b.y - (200 + (i % 4) * 34) * u + 420 * u * u).toFixed(1)}px)`; } });
  } });
  function go(i) { if (i === to && landed && start > 0 && !held) return; from = to; to = i; start = now; landed = STILL; say(i); }
  const choose = (i) => { held = true; go(i); if (STILL) scene.redraw(); };
  keys.forEach((b, i) => { b.onclick = () => choose(i); }); waters.forEach((w, i) => { w.g.onclick = () => choose(i); });
  return scene;
}
