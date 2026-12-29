// The plants on the office windowsill. Nobody knows who waters what, so five people water the same one until it drowns, and the others go
// dry. Put names on the pots, and each of them has somebody.
import { STILL, TAU, clamp, ease, lerp, set, timeline } from '../scene.js';
import { PEOPLE, person } from '../teams/people.js';
import { go, say, tell } from './parts.js';

const STEP = 200, x = (i) => (i - 3) * STEP;
/** Every pot is a fix somebody has to make: [what it is, who takes it, the pot's colour, how the plant grows]. The middle one is everybody's. */
const POTS = [
  ['Card field on Android', null, '#c9764f', 0], ['Tax rounding in the cart', 'ben', '#e8a13a', 1], ['Faster order lookup', 'jules', '#d8574b', 2], ['Apple Pay sheet on iPhone', 'priya', '#f3e3cc', 3],
  ['Saved cards at checkout', 'ana', '#d98aa0', 1], ['Refund e-mail', 'jonas', '#8d6bd1', 0], ['Order page on phones', null, '#c9764f', 2],
];
const MID = 3, FOLK = ['ben', 'jules', 'priya', 'ana', 'jonas'], AROUND = [-228, -122, 4, 128, 236];
/** Where each spout is while all five water one pot, which way the can points, and where the water lands. */
const SPOUTS = [[-84, 168, -1, -30], [-44, 112, -1, -14], [6, 84, 1, 4], [50, 112, 1, 18], [88, 168, 1, 32]];
const LEAF = (px, py, r, s, c) => `<path d="M0 0c14-20 44-24 60-10-12 18-40 26-60 10z" transform="translate(${px} ${py}) rotate(${r}) scale(${s})" fill="${c}"/>`;
/** A stem is drawn with its foot at 0,0 and bends there. */
const PLANTS = [
  [[-22, 0.9], [-6, 1.15], [12, 1.05], [28, 0.8]].map(([a, s], i) => [a, `<path d="M0 0c-4-30-3-60 0-${Math.round(92 * s)}" fill="none" stroke="#3f8f57" stroke-width="5" stroke-linecap="round"/>${LEAF(0, -34 * s, -28, 0.55, '#58b374')}${LEAF(0, -56 * s, -152, 0.5, '#3f9a5f')}${LEAF(0, -90 * s, -70, 0.62, i % 2 ? '#7ccb8a' : '#58b374')}`]),
  [[-30, 0.8], [-12, 1], [8, 1.1], [26, 0.9]].map(([a, s], i) => [a, `<path d="M-7 0C-12-40-6-80 0-${Math.round(112 * s)}C8-80 12-40 7 0z" fill="${i % 2 ? '#4aa36a' : '#77bf6c'}"/><path d="M0-6v-${Math.round(84 * s)}" stroke="#fff" stroke-width="2" opacity=".28"/>`]),
  [[-18, 0.95], [4, 1.2], [22, 0.9]].map(([a, s], i) => [a, `<path d="M0 0c4-34-4-64 0-${Math.round(96 * s)}" fill="none" stroke="#4f8f4a" stroke-width="5" stroke-linecap="round"/><g transform="translate(0 ${-Math.round(100 * s)})">${[0, 1, 2, 3, 4, 5].map((k) => `<ellipse cx="0" cy="-13" rx="8" ry="13" fill="${['#ffd166', '#f3a4c0', '#fff3dc'][i]}" transform="rotate(${k * 60})"/>`).join('')}<circle r="8" fill="#a8652f"/></g>${LEAF(0, -40 * s, i % 2 ? -150 : -30, 0.55, '#6cb56a')}`]),
  [[-40, 0.8], [-22, 1.05], [-4, 1.25], [16, 1.1], [36, 0.85]].map(([a, s], i) => [a, `<path d="M0 0c-3-40-2-70 0-${Math.round(100 * s)}" fill="none" stroke="#3f8f57" stroke-width="5" stroke-linecap="round"/><path d="M0-${Math.round(70 * s)}c-40-4-50-46-22-62 8 12 14 14 22 6 8 8 14 6 22-6 28 16 18 58-22 62z" fill="${i % 2 ? '#3f9a5f' : '#58b374'}"/><path d="M0-${Math.round(74 * s)}v-34" stroke="#2f7a48" stroke-width="2.4"/>`]),
];
const pot = ([task, who, colour, kind], i) => `<li style="left:${x(i)}px" data-i="${i}"><svg viewBox="-100 -190 200 270" aria-hidden="true"><g class="en-pl__g">${PLANTS[kind].map(([a, d]) => `<g data-a="${a}" transform="rotate(${a})">${d}</g>`).join('')}</g><path d="M-46-4h92l-13 74h-66z" fill="${colour}"/><path d="M-52-14h104v18H-52z" fill="${colour}"/><path d="M-52 0h104v5H-52z" fill="#000" opacity=".14"/></svg><b class="en-pl__n">${who ? PEOPLE[who].name : 'Free'}</b><span>${task}</span></li>`;
const CAN = '<svg viewBox="0 0 110 80" aria-hidden="true"><path d="M44 26h52v44c0 8-52 8-52 0z" fill="#e8574b"/><path d="M96 34c22 2 20 32-2 30" fill="none" stroke="#e8574b" stroke-width="6"/><path d="M46 60L14 26" stroke="#e8574b" stroke-width="9"/><path d="M4 28L22 12" stroke="#b8423a" stroke-width="8" stroke-linecap="round"/><path d="M44 26h52v8H44z" fill="#b8423a"/></svg>';
const SAYS = ['<b>Five people on the same fix.</b> And nobody on the other six.', '<b>Every fix has somebody.</b> You see who is responsible before you start, and what is still free.'];

export const html = `<div class="en en-pl" data-s="on"><div class="en-stage" style="--h:430"><div class="en-world"><i class="en-pl__w" aria-hidden="true"></i><ol class="en-pl__f" aria-hidden="true">${FOLK.map((f, i) => `<li data-i="${i}">${person(f, { full: true })}</li>`).join('')}</ol><i class="en-pl__b" aria-hidden="true"></i><ol class="en-pl__p">${POTS.map(pot).join('')}</ol><ol class="en-pl__k" aria-hidden="true">${FOLK.map(() => `<li>${CAN}</li>`).join('')}</ol><canvas class="en-pl__c" width="1200" height="430" aria-hidden="true"></canvas></div></div>
  ${go('Take the names off', ['Take the names off', 'Put names on the pots'])}${say(SAYS[1], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-pl'), folk = [...el.querySelectorAll('.en-pl__f li')], cans = [...el.querySelectorAll('.en-pl__k li')], pots = [...el.querySelectorAll('.en-pl__p li')].map((li) => ({ li, plant: li.querySelector('.en-pl__g'), stems: [...li.querySelectorAll('.en-pl__g > g')] })), button = el.querySelector('.en-go'), label = button.querySelector('.ed-reserve > span'), told = el.querySelector('.en-say span'), c = el.querySelector('canvas').getContext('2d');
  const TO = FOLK.map((f) => x(POTS.findIndex((p) => p[1] === f))); let on = true, k = 1, wet = 0, held = false, since = 0, now = 0;
  const be = (v) => { on = v; since = now; el.dataset.s = v ? 'on' : 'off'; set(label, v ? 'Take the names off' : 'Put names on the pots'); tell(told, SAYS[+v]); if (STILL) { k = +v; wet = 1 - k; } };
  const scene = timeline({ el, frame(t, dt) {
    now = t; if (!STILL && !held && t - since > (on ? 5.5 : 6)) be(!on);
    if (!STILL) { k = clamp(k + (on ? 1 : -1) * dt / 0.7); wet = clamp(wet + (on ? -dt / 1.4 : dt / 3.4)); }
    const q = ease(k);
    // Alone at a pot somebody stands beside the plant; in the crowd they lean over it from both sides.
    folk.forEach((li, i) => { const px = lerp(AROUND[i], TO[i] + 62, q), lean = STILL ? 0 : Math.sin(t * 2.2 + i) * 2 * (1 - q); li.style.transform = `translate(${px.toFixed(1)}px, ${(lerp([4, -18, -46, -18, 4][i], 0, q) - Math.sin(Math.min(q, 1 - q) * TAU * 2) * 4).toFixed(1)}px)`; const [sx, sy, to] = SPOUTS[i]; cans[i].style.transform = `translate(${lerp(sx, TO[i] + 44, q).toFixed(1)}px, ${lerp(sy, 268, q).toFixed(1)}px) scaleX(${to < 0 && q < 0.5 ? -1 : 1}) rotate(${(lerp(-26, 0, q) + lean).toFixed(1)}deg)`; });
    pots.forEach(({ li, plant, stems }, i) => {
      // Dry plants hang their heads, the drowned one slumps, and with somebody to look after them they stand up again.
      const sad = POTS[i][1] ? 1 - q : 1 - q * 0.75, dry = i === MID ? clamp(wet * 1.5 - 0.35) : sad; plant.style.filter = dry > 0.03 ? (i === MID ? `saturate(${(1 - dry * 0.45).toFixed(2)})` : `sepia(${(dry * 0.75).toFixed(2)}) saturate(${(1 - dry * 0.25).toFixed(2)})`) : '';
      stems.forEach((s, j) => { const a = +s.dataset.a, sway = STILL ? 0 : Math.sin(t * 1.3 + j + i) * 1.2, down = a < 0 || (a === 0 && j % 2) ? -1 : 1; s.setAttribute('transform', `rotate(${(a + down * dry * (62 - Math.abs(a) * 0.4) + sway).toFixed(1)})`); }); li.toggleAttribute('data-dry', sad > 0.5);
    });
    // Water: five streams into one pot, then over its edge and along the sill.
    c.clearRect(0, 0, 1200, 430); if (wet < 0.01 && k > 0.6) return; const pour = clamp(1 - k * 3); c.lineCap = 'round'; c.strokeStyle = '#a9dcf5'; c.fillStyle = '#8fd0ef';
    if (pour) for (const [i, [sx, sy, , ex]] of SPOUTS.entries()) { c.lineWidth = 5; c.setLineDash([16, 9]); c.lineDashOffset = STILL ? 0 : -t * 150 - i * 7; c.beginPath(); c.moveTo(600 + sx, sy); c.quadraticCurveTo(600 + lerp(sx, ex, 0.8), sy + 4, 600 + ex, 246); c.stroke(); } c.setLineDash([]);
    const flood = clamp(wet * 1.25 - 0.2); if (flood > 0) { const w = 60 + flood * 460, wave = STILL ? 0 : Math.sin(t * 3) * 3; c.beginPath(); c.moveTo(600 - w, 333); c.quadraticCurveTo(600 - w * 0.6, 318 + wave, 600, 319 - flood * 5); c.quadraticCurveTo(600 + w * 0.6, 318 - wave, 600 + w, 333); c.closePath(); c.fill(); c.lineWidth = 9; c.strokeStyle = '#8fd0ef'; for (const s of [-1, 1]) { c.beginPath(); c.moveTo(600 + s * 44, 240); c.quadraticCurveTo(600 + s * 60, 262, 600 + s * 50, 322); c.stroke(); }
      // A paper boat on the lake the plant now stands in.
      const bx = 600 + 200 * clamp(flood * 1.6 - 0.5) + (STILL ? 0 : Math.sin(t * 0.8) * 26), by = 316 + (STILL ? 0 : Math.sin(t * 2.4) * 3); if (flood > 0.35) { c.fillStyle = '#fff'; c.beginPath(); c.moveTo(bx - 34, by - 14); c.lineTo(bx + 34, by - 14); c.lineTo(bx + 22, by + 4); c.lineTo(bx - 22, by + 4); c.closePath(); c.fill(); c.fillStyle = '#e4e9f2'; c.beginPath(); c.moveTo(bx - 16, by - 14); c.lineTo(bx, by - 42); c.lineTo(bx + 16, by - 14); c.closePath(); c.fill(); } }
  } });
  button.onclick = () => { held = true; be(!on); scene.redraw(); };
  if (!STILL) { be(false); k = 0; } scene.redraw();
}
