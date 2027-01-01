// The drawer everybody who builds for phones has: cracked ones, flat ones, one that only works at an angle, and chargers that fit none of them. It shuts, and
// the devices stand on the screen on top of it instead, with the app on each.
import { STILL, clamp, ease, lerp, outExpo, press, timeline } from '../scene.js';
import { device, figure, keys, limbs, line, n, reach, round, says, stage, tell } from './parts.js';

const H = 690, T = 396, CX = 90, W = 560, DEPTH = 164, MX = -290, MY = T + 74;
const slab = (body, face, extra = '') => `<path d="${round(-31, -62, 62, 124, 11)}" fill="${body}"/><path d="${round(-26, -50, 52, 96, 4)}" fill="${face}"/>${extra}`;
const FLAT = '<path d="M-13-10h22v14h-22zM10-6h4v6h-4z" fill="none" stroke="#e5594d" stroke-width="3"/><path d="M-11-8h4v10h-4z" fill="#e5594d"/>';
const OLD = [
  [-232, 78, -34, slab('#22232b', '#3a3f4e', '<path d="M-24-44l18 22-8 14 24 20-10 16 14 14M-6-22l26-12M10 12l16-8M-14-8l-12 6" fill="none" stroke="#dfe6ef" stroke-width="2"/>')],
  [-150, 96, 12, slab('#e9e4d8', '#17161a', FLAT)],
  [-72, 74, -62, '<path d="M-30-66h60v56h-60z" fill="#5b6b7d"/><path d="M-23-60h46v38h-46z" fill="#a9c79a"/><path d="M-30-8h60v70q0 8-8 8h-44q-8 0-8-8z" fill="#6d7f93"/><g fill="#dfe6ef"><path d="M-22 2h12v9h-12zM-6 2h12v9H-6zM10 2h12v9H10zM-22 18h12v9h-12zM-6 18h12v9H-6zM10 18h12v9H10zM-22 34h12v9h-12zM-6 34h12v9H-6zM10 34h12v9H10z"/></g>'],
  [8, 98, 24, slab('#c05f8a', '#2a2430', FLAT)],
  [84, 80, -14, '<path d="M-30-60q30-16 60 0q22 60 0 120q-30 14-60 0q-20-60 0-120z" fill="#2c2f45"/><path d="M-22-46q22-10 44 0q13 46 0 92q-22 10-44 0q-13-46 0-92z" fill="#54607a"/>'],
  [160, 96, 48, slab('#f2c14e', '#3a3f4e', '<path d="M-44-8l88-14v15L-44 8z" fill="#c9b48a" opacity=".92"/>')],
  [230, 76, -20, slab('#17161a', '#dfe6ef', '<circle cy="54" r="5" fill="#555b66"/><path d="M-26-50h52v96h-52z" fill="#fff"/><path d="M0-26a15 15 0 1 1-12 6" fill="none" stroke="#9aa3b0" stroke-width="4" stroke-linecap="round"/>')],
];
const CABLES = '<g fill="none" stroke-linecap="round" stroke-width="7"><path d="M-262 128c50-90 96 40 140-26s100 60 140-8 90 60 132-6 60 40 92 20" stroke="#f3f0ea"/><path d="M-240 30c60 30 70 100 150 60s80-100 150-40 110 70 190-20" stroke="#14151b"/><path d="M-180 142c20-70 90-60 80-20s-70 10-40-30 140-50 160 10 90 20 120-60" stroke="#8d95a3"/></g><path d="M236 98l24-10 8 18-24 10z" fill="#f3f0ea"/><path d="M262 90l12-5 6 12-12 5z" fill="#9aa3b0"/><path d="M-268 118h26v22h-26z" fill="#f3f0ea"/>';
/** The devices on the screen: x, width, height, what else is true of it. */
const STAND = [[-229, 58, 118, {}], [-151, 78, 170, { dark: true }], [-34, 136, 152, { fold: true, os: 'android' }], [116, 146, 208, { dark: true }], [230, 70, 156, { os: 'android' }]];
const shut = (x, w, name) => `<path d="M${x} ${T + 36}h${w}v132h-${w}z" fill="var(--front)"/><path d="M${x} ${T + 36}h${w}v7h-${w}z" fill="var(--edge)"/><path d="${round(x + w / 2 - 105, T + 72, 210, 44, 5)}" fill="#f7eddc" stroke="#b98a3c" stroke-width="5"/><text x="${x + w / 2}" y="${T + 101}">${name}</text><path d="M${x + w / 2 - 26} ${T + 136}q26 16 52 0" fill="none" stroke="#b98a3c" stroke-width="8" stroke-linecap="round"/>`;

const OPEN = '<b>Every phone your app has to run on.</b> Two are cracked, three are flat, and one only works at an angle.', SHUT = '<b>Every phone your app has to run on.</b> Charged, in one piece, and nobody has to look for a cable.';
export const html = `<div class="sd">${stage('sd__s', H, `<path d="M-1000 0h2000v${T + 10}h-2000z" fill="var(--wall)"/>
    <g transform="translate(-680 ${T})"><path d="M-46 0h92v-12h-92z" fill="#b8423a"/><path d="M0-12L-34-150L52-228" fill="none" stroke="#b8423a" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><path d="M24-262l84 46-58 34z" fill="#d8574b"/><path d="M52-186l54-30 96 216h-250z" fill="var(--beam)"/></g><g transform="translate(-520 ${T})"><path d="M-70 0h140v-22h-140z" fill="#4f7fd6"/><path d="M-60-22h124v-18h-124z" fill="#f2c14e"/><path d="M-66-40h118v-20h-118z" fill="#2f8f83"/></g>
    <g transform="translate(620 ${T})"><path d="M-48-74h96l-12 74h-72z" fill="#d9785a"/><g fill="#4f9a5f"><path d="M0-74c-70-20-90-80-70-110 40 10 66 50 70 110zM0-74c70-24 84-86 62-112-38 14-60 54-62 112z"/><path d="M0-74c-30-50-22-120 4-144 26 30 26 96-4 144z" fill="#63b071"/></g></g><g transform="translate(800 ${T})"><path d="M-34-62h68v50q0 12-12 12h-44q-12 0-12-12z" fill="#f3f0ea"/><path d="M34-50q26 0 20 22-5 14-22 12" fill="none" stroke="#f3f0ea" stroke-width="9"/></g>
    <g transform="translate(${MX} ${MY})"><g class="sd-me">${figure('maya', { legs: false })}</g></g><path d="M-1000 ${T}h2000v${H - T}h-2000z" fill="var(--desk)"/><path d="M-1000 ${T}h2000v14h-2000z" fill="var(--edge)"/>
    <path d="${round(CX - 286, 108, 572, T - 116, 20)}" fill="#1b1c24"/><path d="${round(CX - 274, 120, 548, T - 140, 9)}" fill="var(--screen)"/><path d="M${CX - 318} ${T - 10}h636l-14 14h-608z" fill="#aeb6c2"/><g class="sd-on">${STAND.map(([x, w, h, o]) => `<g data-x="${CX + x}">${device(w, h, o)}</g>`).join('')}</g>
    ${shut(-1000, 380, 'Cables, all kinds')}${shut(-600, 390, 'Keys, to what?')}${shut(390, 390, 'Batteries, maybe')}${shut(800, 390, 'Do not open')}
    <clipPath id="sd-clip"><path d="M${CX - W / 2} ${T + 36}h${W}v0h-${W}z"/></clipPath><g clip-path="url(#sd-clip)"><path d="M${CX - W / 2} ${T + 36}h${W}v${DEPTH + 10}h-${W}z" fill="var(--inside)"/><g class="sd-in"><g transform="translate(${CX} ${T + 36})">${CABLES}${OLD.map(([x, y, r, art]) => `<g transform="translate(${x} ${y}) rotate(${r})">${art}</g>`).join('')}</g></g><path d="M${CX - W / 2} ${T + 36}h${W}v18h-${W}z" fill="#000" opacity=".25"/></g>
    <g class="sd-front">${shut(CX - W / 2 - 6, W + 12, 'Old phones')}</g>${limbs('maya', MX, MY, 'sd-arms')}<g class="sd-hold"><g transform="scale(.62)">${slab('#22232b', '#ffe9c4')}<path d="M0 62c4 60-60 40-50 110" fill="none" stroke="#f3f0ea" stroke-width="7"/></g></g>`,
  `${says('It works if you hold it like this.', MX - 40, 190, 'sd__a')}${says('Much better.', MX - 40, 190, 'sd__b')}`)}
  ${keys('The drawer', ['Open the drawer', 'Shut it'], 1)}${line([SHUT, OPEN])}</div>`;

export function mount(host) {
  const el = host.querySelector('.sd'), inside = el.querySelector('.sd-in'), clip = el.querySelector('#sd-clip path'), front = el.querySelector('.sd-front'), hold = el.querySelector('.sd-hold'), me = el.querySelector('.sd-me'), hands = [...el.querySelector('.sd-arms').children], stands = [...el.querySelector('.sd-on').children], [a, b] = el.querySelectorAll('.si-q'), text = el.querySelector('.si-l > span'), ks = [...el.querySelectorAll('.si-k button')];
  let open = !STILL, k = open ? 1 : 0, since = 0, held = false, scene;
  const put = (v) => { open = v; since = 0; press(ks, v ? 0 : 1); tell(text, v ? OPEN : SHUT, held); if (STILL) { k = v ? 1 : 0; scene?.redraw(); } };
  ks.forEach((key, i) => { key.onclick = () => { held = true; put(!i); }; }); put(open);
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > (open ? 2.8 : 5)) put(!open);
    if (!STILL) k = clamp(k + (open ? dt / 0.55 : -dt / 0.38));
    const e = ease(k), d = DEPTH * e; clip.setAttribute('d', `M${CX - W / 2} ${T + 36}h${W}v${n(d)}h-${W}z`); inside.setAttribute('transform', `translate(0 ${n(d - DEPTH)})`); front.setAttribute('transform', `translate(0 ${n(d)})`);
    stands.forEach((s, i) => { const v = STILL ? 1 - k : open ? 1 - ease(k / 0.5) : outExpo((since - 0.3 - i * 0.12) / 0.6); s.setAttribute('transform', `translate(${s.dataset.x} ${n(364 + (1 - v) * 90)})`); s.style.opacity = clamp(v * 2).toFixed(2); });
    const up = ease((k - 0.4) / 0.6), wob = STILL ? 0 : Math.sin(t * 3) * 3, hx = MX + 74, hy = T - 74 + wob;
    hold.style.opacity = up.toFixed(2); hold.setAttribute('transform', `translate(${n(hx + 8)} ${n(hy - 24)}) rotate(${n(38 + wob)})`); me.setAttribute('transform', `rotate(${n(up * 5)})`);
    reach(hands[1], 'maya', MX, MY, 1, lerp(MX + 62, hx, up), lerp(T + 4, hy, up)); reach(hands[0], 'maya', MX, MY, -1, MX - 62, T + 4);
    a.toggleAttribute('data-on', open && (STILL || since > 0.5)); b.toggleAttribute('data-on', !open && (STILL || since > 1));
  } });
}
