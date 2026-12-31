// Somebody tells somebody else over the phone what to press. "The green one?" "The other green one!" Or Maya presses it herself, from the park, and in the
// office the button goes down by itself: Jonas puts up his hands.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, n, reach, rest, round, says, stage, tell } from './parts.js';

const H = 560, T = 404, JX = -300, JY = T + 74, MX = 262, MY = 566, PX = 158, PY = 352;
/** The app they talk about: two green buttons and an orange one. */
const app = (cls) => `<g class="${cls}"><path d="${round(-52, -104, 104, 208, 17)}" fill="#17161b"/><path d="${round(-46, -98, 92, 196, 12)}" fill="#fff7ea"/><path d="M-8-91h16" stroke="#17161b" stroke-width="6" stroke-linecap="round"/><path d="M-34-72h48" stroke="#3b2416" stroke-width="9" stroke-linecap="round"/><path d="${round(-36, -58, 72, 42, 7)}" fill="#ffd9a0"/><g transform="translate(0 -22) scale(.5)"><path d="M-50-8c-6-40 22-52 50-52s56 12 50 52c-1 6-6 8-12 8h-76c-6 0-11-2-12-8z" fill="#c98343"/></g><path d="${round(-36, -4, 72, 22, 7)}" fill="#3f9b57"/><path d="${round(-36, 26, 72, 22, 7)}" fill="#e5794e"/><g data-b><path d="${round(-36, 56, 72, 22, 7)}" fill="#3f9b57"/></g><g data-ok opacity="0"><path d="${round(-46, -98, 92, 196, 12)}" fill="#dff3dc"/><circle cy="-16" r="30" fill="#3f9b57"/><path d="M-13-16l9 10 18-20" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></g><circle data-t cy="67" r="15" fill="none" stroke="#1b1c24" stroke-width="5" opacity="0"/></g>`;
const tree = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-9 0h18l-4-80h-10z" fill="#7a4a2c"/><circle cx="-34" cy="-112" r="44" fill="var(--leaf)"/><circle cx="32" cy="-116" r="46" fill="var(--leaf)"/><circle cy="-154" r="52" fill="var(--leaf-2)"/></g>`;
const duck = (x, y) => `<g transform="translate(${x} ${y})"><path d="M-26 0q-10-18 8-16h20q22-2 24 16z" fill="#f3f0ea"/><circle cx="24" cy="-24" r="11" fill="#2f8f5a"/><path d="M33-25l14 4-14 4z" fill="#f2b03c"/></g>`;

const TALK = '<b>“The green one?” “The other green one!”</b> He sees the screen, you know which one. It takes a while.', TAP = '<b>Your finger, his desk.</b> The device runs on the Mac in the office, and you use it from the park.';
export const html = `<div class="so">${stage('so__s', H, `<path d="M-1000 0H60L-10 ${H}H-1000z" fill="var(--wall)"/><g fill="var(--pane)"><path d="M-900 60h190v170h-190zM-660 60h190v170h-190z"/></g><path d="M-1000 ${T + 96}H2L-10 ${H}h-990z" fill="var(--floor)"/>
      <g transform="translate(-560 ${T + 130})"><path d="M-46-70h92l-12 70h-68z" fill="#d9785a"/><path d="M0-70c-80-10-96-90-70-120 42 14 68 60 70 120zM0-70c76-20 88-92 60-122-36 18-58 60-60 122z" fill="#4f9a5f"/></g>
      <path d="M60 0H1000V${H}H-10z" fill="var(--sky)"/><circle cx="860" cy="92" r="46" fill="var(--sun)"/><path d="M36 190q180-60 400-18t564-24v${H - 148}H-10z" fill="var(--hill)"/>${tree(470, 350, 1.2)}${tree(690, 330, 0.95)}${tree(930, 360, 1.3)}<path d="M8 ${T + 10}q300-40 992-14v${H - T + 4}H-10z" fill="var(--grass)"/><path d="M560 ${T + 62}q210-44 460-12v80q-300 50-480 0-60-34 20-68z" fill="var(--pond)"/><g class="so-duck">${duck(720, T + 78)}${duck(810, T + 96)}</g>
      <path d="M60 0L-10 ${H}" stroke="var(--cut)" stroke-width="12"/>
    <g transform="translate(${JX} ${JY})"><g class="so-jonas">${figure('jonas', { legs: false })}</g></g><path d="M-1000 ${T}H8l-6 26H-1000z" fill="var(--desk)"/><path d="M-960 ${T + 26}h26v${H - T - 26}h-26zM-90 ${T + 26}h26v${H - T - 26}h-26z" fill="var(--desk)"/>
    <path d="M-158 ${T}h76v-10h-76zM-130 ${T - 10}h20v-26h-20z" fill="#9aa3b0"/><path d="${round(-216, 124, 192, 248, 14)}" fill="#1b1c24"/><path d="${round(-207, 133, 174, 230, 7)}" fill="var(--screen)"/><g transform="translate(-120 248)">${app('so-mac')}</g>${limbs('jonas', JX, JY, 'so-ja')}
    <path d="M150 ${T + 52}h330v16h-330zM150 ${T + 6}h330v14h-330zM176 ${T}h14v116h-14zM440 ${T}h14v116h-14z" fill="#a5683a"/><path d="M${MX - 12} 478q-10 44-8 74M${MX + 14} 478q10 44 8 74" fill="none" stroke="#2c3242" stroke-width="18" stroke-linecap="round"/><g transform="translate(${MX} ${MY})">${figure('maya', { legs: false })}</g>
    <g transform="translate(${PX} ${PY}) rotate(-7)">${app('so-ph')}</g>${limbs('maya', MX, MY, 'so-ma')}`,
  `${says('The green one?', JX - 12, 150)}${says('The other green one!', MX + 100, 300, 'si-r')}${says('Which other one?', JX - 12, 150)}${says('I didn’t touch it.', JX - 12, 150)}${says('I did.', MX + 100, 300, 'si-r')}`)}
  ${keys('How the button gets pressed', ['Explain it', 'Tap it yourself'], 1)}${line([TAP, TALK])}</div>`;

export function mount(host) {
  const el = host.querySelector('.so'), qs = [...el.querySelectorAll('.si-q')], text = el.querySelector('.si-l > span'), ks = [...el.querySelectorAll('.si-k button')], ja = [...el.querySelector('.so-ja').children], ma = [...el.querySelector('.so-ma').children], jonas = el.querySelector('.so-jonas'), apps = ['.so-ph', '.so-mac'].map((s) => ['[data-b]', '[data-ok]', '[data-t]'].map((q) => el.querySelector(`${s} ${q}`)));
  let tap = STILL, since = STILL ? 9 : 0, held = false, up = STILL ? 1 : 0, scene;
  const put = (v) => { tap = v; since = STILL ? 9 : 0; press(ks, v ? 1 : 0); tell(text, v ? TAP : TALK, held); if (STILL) { up = v ? 1 : 0; scene?.redraw(); } };
  ks.forEach((key, i) => { key.onclick = () => { held = true; put(!!i); }; }); put(tap);
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > (tap ? 5.6 : 5)) put(!tap);
    if (!STILL) up = clamp(up + (tap && since > 1.15 ? dt / 0.22 : -dt / 0.4));
    // Maya's finger goes down first; a moment later the same button goes down in the office.
    apps.forEach(([b, ok, ring], i) => { const s = since - 0.5 - i * 0.35, down = tap && s > 0 && s < 0.3; b.setAttribute('transform', down ? 'translate(0 4)' : ''); ring.setAttribute('opacity', tap && !STILL ? n(clamp(1 - Math.abs(s - 0.15) / 0.3)) : 0); ok.setAttribute('opacity', tap ? n(clamp((s - 0.45) / 0.2)) : 0); });
    const beat = tap ? -1 : STILL ? 0 : Math.floor((since % 5) / 1.55), on = tap ? [0, 0, 0, since > 1.3, since > 2.4] : [beat === 0, STILL || beat === 1, beat >= 2, 0, 0]; qs.forEach((q, i) => q.toggleAttribute('data-on', !!on[i]));
    const e = ease(up), sway = STILL ? 0 : Math.sin(t * 2.4) * 2, point = beat >= 2 ? 18 : 0; jonas.setAttribute('transform', `translate(${n(-e * 10)} 0) rotate(${n(-e * 4 + sway * 0.3)})`);
    reach(ja[1], 'jonas', JX, JY, 1, lerp(JX + 92, JX + 70, e), lerp(292 + point + sway, 268, e)); reach(ja[0], 'jonas', JX, JY, -1, lerp(JX - 52, JX - 70, e), lerp(T - 2, 268, e));
    const finger = tap && since > 0.4 && since < 0.85 ? 6 : 0; reach(ma[0], 'maya', MX, MY, -1, PX + 34 - finger, PY + 74 + finger, 1); const [rx, ry] = rest('maya', MX, MY, 1); reach(ma[1], 'maya', MX, MY, 1, rx - 26, ry + 6);
  } });
}
