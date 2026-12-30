// A film evening on the sofa. A bell rings in the room, and everybody puts a finger on the nose: "Not it!" The last one has to go and look. You choose
// who that is, or that nobody goes and you only get the message. The other four see the rest of the film. (A bell is a check, going is "Look into it".)
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import {
  STILL,
  clamp,
  ease,
  press,
  set,
  timeline,
} from '../../scenes/scene.js';
import { person } from '../../scenes/teams/people.js';

const SEATS = ['codex', 'claude', 'you', 'opencode', 'antigravity'],
  YOU = 2;
/** Who gets up: a seat, or nobody. */
const GOERS = [
  ['Claude Code', 1],
  ['Codex', 0],
  ['OpenCode', 3],
  ['Just tell me', -1],
];
/** What has a bell: what it says when it rings, and what somebody who went to look comes back with. */
export const THINGS = [
  {
    name: 'Orders',
    tell: '15 yesterday. You said 20.',
    why: 'The voucher ended on Sunday.',
    d: '<path d="M26 58h68l6 60H20z" fill="#e0813f"/><path d="M42 66V52a18 18 0 0 1 36 0v14" fill="none" stroke="#8a431a" stroke-width="6"/><path d="M40 90l12 12 26-24" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  {
    name: 'Shop page',
    tell: '3.1 seconds. You said 2.',
    why: 'One photo weighs 9 MB.',
    d: '<rect x="14" y="54" width="92" height="64" rx="8" fill="#f6f1e7"/><path d="M14 62q0-8 8-8h76q8 0 8 8v8H14z" fill="#5b7fd1"/><path d="M48 80h24M48 112h24M50 80c0 16 20 16 20 32M70 80c0 16-20 16-20 32" fill="none" stroke="#5b7fd1" stroke-width="5" stroke-linecap="round"/>',
  },
  {
    name: 'Cloud bill',
    tell: '€81. You said 80.',
    why: 'Somebody left a test server on.',
    d: '<path d="M30 50h60v68l-10-7-10 7-10-7-10 7-10-7-10 7z" fill="#fffdf6"/><path d="M42 66h36M42 78h24" stroke="#b9b2a4" stroke-width="5" stroke-linecap="round"/><text x="60" y="101" font-size="19" font-weight="800" text-anchor="middle" fill="#c0392f">€81</text>',
  },
  {
    name: 'Reviews',
    tell: 'One star, just now.',
    why: 'The parcel was wet. I wrote a reply.',
    d: '<path d="M14 52h92q6 0 6 6v44q0 6-6 6H50l-16 12v-12H14q-6 0-6-6V58q0-6 6-6z" fill="#3f9b74"/><path d="M28 68l4 8 9 1-6 6 1 9-8-4-8 4 1-9-6-6 9-1z" fill="#ffd257"/><g fill="#2c6f53"><circle cx="58" cy="81" r="6"/><circle cx="76" cy="81" r="6"/><circle cx="94" cy="81" r="6"/></g>',
  },
];
const BELL =
  '<svg class="cou__bell" viewBox="0 0 60 54" aria-hidden="true"><g class="cou__ding"><path d="M10 42c7-7 6-12 6-19 0-9 6-15 14-15s14 6 14 15c0 7-1 12 6 19z" fill="#f4bd3a"/><circle cx="30" cy="45" r="6" fill="#a87410"/><path d="M22 26c0-6 3-9 7-10" fill="none" stroke="#fff" stroke-width="3.500" stroke-linecap="round" opacity=".8"/></g><path class="cou__rays" d="M6 20L-6 14M54 20l12-6M4 34l-13 2M56 34l13 2" fill="none" stroke="#f4bd3a" stroke-width="4.500" stroke-linecap="round"/></svg>';
/** An arm that goes up until its finger is on the nose. */
const nose = (cloth, hand, [x, y], [ex, ey], [nx, ny]) =>
  `<g class="cou__nose"><path d="M${x} ${y}L${ex} ${ey}L${nx + 9} ${ny + 10}" fill="none" stroke="${cloth}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${nx + 7}" cy="${ny + 7}" r="6.500" fill="${hand}"/><path d="M${nx + 6} ${ny + 6}L${nx} ${ny}" stroke="${hand}" stroke-width="5.500" stroke-linecap="round"/></g>`;
const TORCH =
  '<g class="cou__torch"><path d="M88 92l120-36v84z" fill="#ffe9a3" opacity=".5"/><rect x="76" y="86" width="26" height="12" rx="4" fill="#2c2f45"/></g>';
const COAT = {
  claude: '#e5794e',
  codex: '#e9e4d8',
  antigravity: '#6f92f5',
  opencode: '#cdbf9f',
};
/** Adds something on top of a finished figure. */
const over = (svg, extra) => `${svg.slice(0, svg.lastIndexOf('</svg>'))}${extra}</svg>`;
const bot = (id) => over(robot(id, { arm: TORCH }), nose(COAT[id], '#2c2f45', [73, 76], [94, 62], [58, 46]));
const you = over(person('maya'), nose('#e8a13a', '#e0a87e', [92, 108], [108, 86], [61, 60]));
const POP = `<svg class="cou__corn" viewBox="0 0 90 80" aria-hidden="true"><g fill="#fff6d6">${[
  [20, 26],
  [34, 18],
  [48, 23],
  [62, 17],
  [72, 27],
  [28, 32],
  [55, 30],
  [42, 32],
]
  .map(([x, y], i) => `<circle style="--n:${i}" cx="${x}" cy="${y}" r="9"/>`)
  .join(
    '',
  )}</g><path d="M10 32h70l-9 46H19z" fill="#fff"/><path d="M22 32h12l3 46h-9zM46 32h12l-3 46h-9zM70 32h10l-9 46h-6z" fill="#d8483b"/></svg>`;
/** The television from behind: what you see of it is its light on their faces. */
const TV = '<i class="cou__glow"></i><svg class="cou__tv" viewBox="0 0 190 120" aria-hidden="true"><path d="M70 26L46 2M112 26l22-24" stroke="#5b5550" stroke-width="5" stroke-linecap="round"/><rect x="10" y="24" width="170" height="82" rx="14" fill="#3b3632"/><rect x="38" y="36" width="114" height="56" rx="10" fill="#4a443f"/><path d="M62 52h66M62 64h66M62 76h66" stroke="#322d29" stroke-width="5" stroke-linecap="round"/><path d="M46 106l-8 12M144 106l8 12" stroke="#5b5550" stroke-width="7" stroke-linecap="round"/></svg>';
const SOFA =
  '<svg class="cou__back" viewBox="0 0 800 250" preserveAspectRatio="none" aria-hidden="true"><path d="M40 250V70q0-48 48-48h624q48 0 48 48v180z" fill="var(--sofa)"/><path d="M280 26v170M520 26v170" stroke="var(--sofa-2)" stroke-width="5"/></svg>';
const FRONT = `<svg class="cou__front" viewBox="0 0 800 170" aria-hidden="true"><path d="M0 40q0-40 40-40t40 40v106H16q-16 0-16-16zM720 40q0-40 40-40t40 40v90q0 16-16 16h-64z" fill="var(--sofa-2)"/><path d="M66 60h668v86H66z" fill="var(--sofa)"/><path d="M46 146h22v20H46zM732 146h22v20h-22z" fill="#6b4a35"/>
  <path d="M64 24q168-24 336-6t336 2l10 92q-26 22-52 2-28 20-54 0-28 20-54 0-28 20-56 0-28 20-54 0-28 20-56 0-28 20-54 0-28 20-54 0-28 20-56 0-28 20-54 0-28 20-54 0-24 16-44-4z" fill="#c9473c"/><path d="M66 44q168-22 334-6t338 4M60 78q170-20 340-4t342 2" fill="none" stroke="#f3d9a0" stroke-width="7"/><path d="M160 16l-6 106M280 10l-2 112M400 18v104M520 22l2 100M640 20l6 102" stroke="#8f2f2a" stroke-width="7" opacity=".55"/></svg>`;
const thing = (t, i) =>
  `<button type="button" class="cou__t cou__t--${i}" data-t="${i}" aria-label="Ring the bell on: ${t.name}">${BELL}<svg class="cou__thing" viewBox="0 0 120 124" aria-hidden="true">${t.d}</svg><b>${t.name}</b></button>`;

export const html = ({
  id,
  more,
}) => `${head({ id, more, h2: 'Put a bell on anything. <br class="wide">Choose who gets&nbsp;up.', p: 'Orders, a slow page, the cloud bill, a bad review. When it rings, an agent goes and looks, and you see how the film&nbsp;ends.' })}
  <div class="cou" data-at="back" data-goer="1"><i class="cou__floor" aria-hidden="true"></i><i class="cou__rug" aria-hidden="true"></i><div class="cou__set" aria-hidden="true">${SOFA}${SEATS.map((s, i) => `<span class="cou__s" data-s="${i}" style="--s:${i}"><em>Not it!</em>${s === 'you' ? you : bot(s)}</span>`).join('')}${FRONT}${POP}${TV}</div>
    ${THINGS.map(thing).join('')}<p class="cou__say"><span>${THINGS[0].why}</span></p></div>
  <div class="cou__do"><p>Who goes and looks?</p><div role="group" aria-label="Who goes and looks">${GOERS.map(([n], i) => `<button type="button" aria-pressed="${!i}">${n}</button>`).join('')}</div></div>`;

/** Seconds after a bell: fingers on noses, somebody gets up, is there, comes back, says why, and the next bell. */
const AT = { nose: 0.3, up: 1.3, there: 2.2, back: 3, sits: 3.9, next: 6.4 },
  TOLD = 3.6;
export function mount(el) {
  const stage = el.querySelector('.cou'),
    seats = [...stage.querySelectorAll('.cou__s')],
    things = [...stage.querySelectorAll('.cou__t')],
    bells = things.map((t) => t.querySelector('.cou__ding')),
    say = stage.querySelector('.cou__say'),
    words = say.firstElementChild,
    buttons = [...el.querySelectorAll('.cou__do button')];
  let now = 0,
    goer = GOERS[0][1],
    from = 0;
  const mid = (n) => {
    const a = n.getBoundingClientRect(),
      b = stage.getBoundingClientRect();
    return [
      a.left - b.left + a.width / 2,
      a.bottom - b.top,
      a.top - b.top,
      a.width,
    ];
  };
  const speak = (n, text) => {
    if (!text) {
      say.removeAttribute('data-on');
      return;
    }
    set(words, text);
    const [x, , y] = n,
      w = say.offsetWidth / 2 + 12;
    say.style.left = `${clamp(x, w, Math.max(w, stage.offsetWidth - w)).toFixed(0)}px`;
    say.style.top = `${(y - 14).toFixed(0)}px`;
    say.setAttribute('data-on', '');
  };
  const scene = timeline({
    el: stage,
    frame(t) {
      let u = STILL ? 99 : t - from;
      const told = goer < 0;
      if (!STILL && u > (told ? TOLD : AT.next)) {
        from = t;
        u = 0;
        now = (now + 1) % THINGS.length;
      }
      const x = THINGS[now],
        ring = clamp(1 - u / 1.1),
        at = STILL
          ? 'back'
          : u < AT.nose
            ? 'ring'
            : told
              ? 'told'
              : u < AT.up
                ? 'nose'
                : u < AT.sits
                  ? 'go'
                  : 'back';
      if (stage.dataset.at !== at) stage.dataset.at = at;
      stage.dataset.goer = goer;
      things.forEach((b, i) => {
        b.toggleAttribute('data-rings', i === now && ring > 0.12);
        bells[i].style.transform =
          `rotate(${i === now ? (Math.sin(t * 34) * 26 * ring).toFixed(1) : 0}deg)`;
      });
      const side = now < 2 ? -1 : 1,
        out =
          told || STILL
            ? 0
            : ease((u - AT.up) / (AT.there - AT.up)) -
              ease((u - AT.back) / (AT.sits - AT.back)),
        going = out > 0.01 && out < 0.99;
      seats.forEach((s, i) => {
        const goes = i === goer,
          look = at === 'ring' || at === 'nose' ? side * 6 * ease(u / 0.2) : 0;
        s.toggleAttribute(
          'data-nose',
          !told &&
            !goes &&
            !STILL &&
            u > AT.nose + Math.abs(i - 2) * 0.09 &&
            u < AT.up + 0.5,
        );
        s.toggleAttribute('data-out', goes && out > 0.01);
        s.toggleAttribute('data-walks', goes && going);
        if (!goes || !out) {
          s.style.transform = look ? `rotate(${look.toFixed(1)}deg)` : '';
          return;
        }
        s.style.transform = '';
        const a = mid(s),
          b = mid(things[now]),
          dx = b[0] - side * (b[3] * 0.72) - a[0],
          dy = b[1] - 22 - a[1];
        s.style.transform = `translate(${(dx * out).toFixed(1)}px, ${(dy * ease(out * 1.6) - (going ? Math.abs(Math.sin(t * 14)) * 9 : 0)).toFixed(1)}px)`;
        s.style.setProperty(
          '--turn',
          (u < AT.back ? side : -side) > 0 ? 1 : -1,
        );
      });
      if (told)
        speak(u > AT.nose ? mid(seats[YOU]) : [], u > AT.nose ? x.tell : '');
      else if (at === 'back') speak(mid(seats[goer]), x.why);
      else if (at === 'nose')
        speak(mid(seats[goer]), u < 0.95 ? '' : 'Oh, all right.');
      else speak([], '');
    },
  });
  const ring = (i) => {
    now = i;
    from = scene.t;
    el.querySelector('.cou__say').setAttribute('aria-live', 'polite');
    scene.redraw();
  };
  things.forEach((b, i) => {
    b.onclick = () => ring(i);
  });
  buttons.forEach((b, i) => {
    b.onclick = () => {
      press(buttons, i);
      goer = GOERS[i][1];
      ring(now);
    };
  });
}
