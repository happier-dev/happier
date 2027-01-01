// Both hands full, and one more thing to carry: everybody has wished for a third arm. Happier gets one when you ask. Its own smiling mark, on two legs, a teapot
// in one hand and the shopping in the other; you ask for something, an arm pops out that holds it, and the next, and the next. Press again and it goes back in.
// An arm is a plugin: an agent writes it when you say what is missing, and it can be taken out again (features/plugins#ask).
import { head } from '../../scenes/markup.js';
import { STILL, clamp, outExpo, timeline } from '../../scenes/scene.js';
import { arm, arms, at, figure, stage } from './crew/parts.js';

const FLOOR = 470, BODY = 'var(--bd)', JOINT = 'var(--jt)';
/** What it has in its first two hands, and what you ask for: [name, colour, shoulder, elbow, hand, the thing in it, its hand at 0,0]. */
const THINGS = [
  ['And the umbrella?', 'An umbrella', '#f2a33c', [64, 232], [200, 236], [152, 140], '<path d="M0 8v-60" stroke="#8a5a3a" stroke-width="7" stroke-linecap="round"/><path d="M-112-46c10-74 214-74 224 0-20-16-38-16-56 0-18-16-38-16-56 0-18-16-38-16-56 0-18-16-36-16-56 0z" fill="#e5594d"/><path d="M-56-46c4-34 26-56 56-58 30 2 52 24 56 58-18-16-38-16-56 0-18-16-38-16-56 0z" fill="#fff4e2"/>'],
  ['Take the dog, too.', 'The dog', '#4fa3a5', [-62, 330], [-190, 330], [-236, 398], '<path d="M0 0q-40 34-92 26" fill="none" stroke="#d8483b" stroke-width="5"/><g class="yr__dog"><path d="M-206 36q-20-6-22-26" fill="none" stroke="#edbf84" stroke-width="8" stroke-linecap="round"/><path d="M-196 40v32M-178 40v32M-122 40v32M-106 40v32" stroke="#d9a563" stroke-width="10" stroke-linecap="round"/><rect x="-208" y="18" width="116" height="36" rx="18" fill="#edbf84"/><circle cx="-180" cy="30" r="11" fill="#8a5a3a"/><path d="M-112-14h30q14 0 16 14 14 0 14 10t-16 10h-30q-20 0-20-18 0-16 6-16z" fill="#edbf84"/><path d="M-110-14q-14 8-6 28 12-2 14-24z" fill="#8a5a3a"/><circle cx="-86" cy="-2" r="3.500" fill="#1c1a17"/><circle cx="-53" cy="6" r="5" fill="#1c1a17"/></g>'],
  ['Ice cream?', 'Ice cream', '#8d6bd1', [62, 336], [188, 352], [238, 276], '<path d="M-20-26h40L0 34z" fill="#d79a54"/><circle cx="-10" cy="-34" r="18" fill="#f7a0ab"/><circle cx="12" cy="-34" r="18" fill="#fff4e2"/><circle cx="1" cy="-54" r="18" fill="#8fdcc4"/><circle cx="2" cy="-73" r="6" fill="#d8483b"/>'],
  ['And wave to Grandma!', 'A wave', '#e58ab0', [-62, 232], [-180, 214], [-216, 128], '<g class="yr__wave"><path d="M-16 0c-6-30-2-34 4-34s6 8 6 14c0-26 2-32 8-32s8 8 7 30c2-24 6-26 11-24s4 12 0 34c-2 18-10 24-20 24S-12 10-16 0z" fill="var(--bd)"/></g>'],
];
const tube = (d, c, w = 24) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const limb = ([sx, sy], [ex, ey], [hx, hy], c) => `${tube(`M${sx} ${sy}L${ex} ${ey}L${hx} ${hy}`, c)}<circle cx="${ex}" cy="${ey}" r="16" fill="${JOINT}"/><circle cx="${ex}" cy="${ey}" r="6" fill="${c}"/><circle cx="${sx}" cy="${sy}" r="18" fill="${JOINT}"/><circle cx="${hx}" cy="${hy}" r="15" fill="${JOINT}"/>`;
const MARK = '<path d="M-78-96a26 26 0 0 1 26-26h26v34q0 14 14 14h24q14 0 14-14v-34h26a26 26 0 0 1 26 26v104a26 26 0 0 1-26 26H-52a26 26 0 0 1-26-26z" fill="var(--hb)"/><path d="M-48-22q48 48 96 0" fill="none" stroke="var(--hs)" stroke-width="13" stroke-linecap="round"/>';
const POT = '<path d="M-30-6c-22 0-26-26-40-30l10-6c14 6 16 22 34 24z" fill="#5a7be0"/><path d="M40-34c26-6 26 30 0 28" fill="none" stroke="#5a7be0" stroke-width="8"/><path d="M-36-10c0-30 14-40 38-40s38 10 38 40c0 18-12 24-38 24s-38-6-38-24z" fill="#5a7be0"/><circle cx="2" cy="-55" r="6" fill="#ffd34d"/><circle cx="2" cy="-18" r="10" fill="#fff4e2"/>';
const BAG = '<path d="M-14 0q14-26 28 0" fill="none" stroke="#c98f3d" stroke-width="6"/><path d="M-20-34l10 40M6-44v48M22-30l-6 34" stroke="#5a9a52" stroke-width="9" stroke-linecap="round"/><path d="M-34 6h68l-6 78h-56z" fill="#d9a35c"/><path d="M-34 6h68l-1 12h-66z" fill="#c18a45"/>';
const you = arms('maya');

export const html = ({ id, more }) => `${head({ id, more, h2: 'Need a third arm?<br>Just&nbsp;ask.', p: 'Say what’s missing: a button, a page, another look, a step in your workflow. An agent builds it, and Happier has&nbsp;it.' })}
  ${stage('yr', 520, `<path d="M-1000 ${FLOOR}h2000v60h-2000z" class="yr__fl"/>
    <g transform="translate(-520 ${FLOOR + 10})">${figure('maya')}<path class="yr__pt" d="${arm(you.dx, you.dy, 92, -150, you.long, -1)}" fill="none" stroke="${you.sleeve}" stroke-width="${you.w}" stroke-linecap="round"/><path d="${arm(-you.dx, you.dy, -36, -60, you.long, -1)}" fill="none" stroke="${you.sleeve}" stroke-width="${you.w}" stroke-linecap="round"/><circle cx="92" cy="-150" r="8" fill="${you.hand}"/><circle cx="-36" cy="-60" r="8" fill="${you.hand}"/></g>
    <g class="yr__me">${THINGS.map(([, , c, s, e, h, thing]) => `<g class="yr__x"><g>${limb(s, e, h, c)}<g transform="translate(${h[0]} ${h[1]})">${thing}</g></g></g>`).join('')}
      <path d="M-30 392v66M30 392v66" stroke="${JOINT}" stroke-width="26" stroke-linecap="round"/><path d="M-58 ${FLOOR - 2}h40M18 ${FLOOR - 2}h40" stroke="${JOINT}" stroke-width="18" stroke-linecap="round"/>
      ${limb([-66, 282], [-128, 312], [-150, 244], BODY)}<g transform="translate(-150 240)">${POT}</g>${limb([66, 282], [122, 320], [112, 372], BODY)}<g transform="translate(112 374)">${BAG}</g>
      <rect x="-66" y="206" width="132" height="190" rx="40" fill="${BODY}"/><circle cx="0" cy="318" r="13" fill="#ffd34d"/><rect x="-16" y="190" width="32" height="24" fill="${JOINT}"/><g transform="translate(0 170) scale(.98)">${MARK}</g></g>`,
  `<p class="yr__say" style="${at(-560, 226)}">${THINGS[0][0]}</p>`)}
  <div class="yr__k" role="group" aria-label="What it holds for you">${THINGS.map(([, name]) => `<button type="button" aria-pressed="true">${name}</button>`).join('')}</div>`;

const EACH = 1.35, HOLD = 3.4;
export function mount(el) {
  const say = el.querySelector('.yr__say'), limbs = [...el.querySelectorAll('.yr__x > g')], buttons = [...el.querySelectorAll('.yr__k button')], me = el.querySelector('.yr__me'), n = THINGS.length;
  if (STILL) { buttons.forEach((b, i) => { b.onclick = () => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); limbs[i].style.opacity = on ? 1 : 0; }; }); return; }
  const out = THINGS.map(() => 0), want = THINGS.map(() => false); let began = -0.9, held = false, last = -1, since = 9;
  const ask = (i) => { last = i; since = 0; say.textContent = THINGS[i][0]; };
  const set = (i, on) => { if (want[i] === on) return; want[i] = on; buttons[i].setAttribute('aria-pressed', String(on)); };
  buttons.forEach((b) => b.setAttribute('aria-pressed', 'false'));
  buttons.forEach((b, i) => { b.onclick = () => { held = true; const on = !want[i]; if (on) ask(i); set(i, on); }; });
  timeline({ el: el.querySelector('.yr'), frame(t, dt) {
    since += dt;
    if (!held) { const v = t - began, k = Math.floor(v / EACH); if (v > n * EACH + HOLD) { began = t; last = -1; THINGS.forEach((_, i) => set(i, false)); } else if (k < n && k > last) ask(k); THINGS.forEach((_, i) => { if (v > i * EACH + 0.45 && v < n * EACH + HOLD) set(i, true); }); }
    out.forEach((v, i) => { out[i] = clamp(v + (want[i] ? dt / 0.5 : -dt / 0.22)); const k = want[i] ? outExpo(out[i]) * (1 + Math.sin(out[i] * Math.PI * 2.4) * 0.16 * (1 - out[i])) : out[i], [sx, sy] = THINGS[i][3]; limbs[i].setAttribute('transform', `translate(${sx} ${sy}) scale(${k.toFixed(3)}) rotate(${((1 - out[i]) * -40 + Math.sin(t * 1.8 + i * 2) * 1.6).toFixed(1)}) translate(${-sx} ${-sy})`); limbs[i].style.opacity = out[i] > 0.02 ? 1 : 0; });
    const jolt = out.reduce((a, v, i) => a + (want[i] && v < 1 ? Math.sin(v * Math.PI) : 0), 0); me.setAttribute('transform', `translate(0 ${(-jolt * 12).toFixed(1)}) rotate(${(Math.sin(t * 1.5) * 0.8).toFixed(2)} 0 ${FLOOR})`);
    say.classList.toggle('is-on', since < 1.15);
  } });
}
