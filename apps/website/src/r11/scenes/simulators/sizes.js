// "One size fits all", says the box with the rain ponchos at the waterfall. The small phone can't see, the fold is half wet and the tablet wears it as a hat.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { device, keys, line, n, says, stage, tell } from './parts.js';

const H = 620, F = 520;
/** Each device: x, width, height, what it is; and the poncho as it comes out of the box: where it hangs, how wide it is at the shoulders and at the hem, how long. */
const CREW = [
  { x: -300, w: 72, h: 142, opt: { edge: 5 }, one: [0, -176, 96, 172, 206] }, { x: -168, w: 100, h: 212, opt: { dark: true }, one: [0, -228, 112, 176, 200] },
  { x: 24, w: 216, h: 216, opt: { fold: true, r: 20, os: 'android' }, one: [-56, -236, 100, 164, 200] }, { x: 246, w: 210, h: 292, opt: { dark: true, r: 20, edge: 8 }, one: [-34, -338, 96, 172, 122] },
];
const poncho = ([x, y, top, hem, long]) => { const a = x - top / 2, b = x + top / 2, c = x - hem / 2, d = x + hem / 2, m = y + long; return `M${n(a)} ${n(y + 34)}Q${n(a)} ${n(y - 14)} ${n(x)} ${n(y - 14)}T${n(b)} ${n(y + 34)}L${n(d)} ${n(m)}q${n(-hem / 8)} 12 ${n(-hem / 4)} 0t${n(-hem / 4)} 0t${n(-hem / 4)} 0t${n(-hem / 4)} 0z`; };
const fits = ({ w, h }) => [0, -h - 16, w + 26, w + 62, h * 0.86];
const EYES = (c) => { const s = Math.min(c.w, 130) / 100; return `<g class="sz-eyes" transform="translate(0 ${n(-c.h * 0.9)}) scale(${n(s)})"><circle cx="-17" r="13" fill="#fff"/><circle cx="17" r="13" fill="#fff"/><circle cx="-15" cy="1" r="6" fill="#17161a"/><circle cx="19" cy="1" r="6" fill="#17161a"/></g>`; };

const ONE = '<b>It fits one of them.</b> The small one can’t see, the fold is half wet, and the tablet wears it as a hat.', OWN = '<b>Four devices, and it fits all four.</b> Your agent goes through them one after another and shows you each.';
export const html = `<div class="sz">${stage('sz__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--rock)"/><path d="M-620 0H640q-40 200 10 ${H}H-640q50-300 20-${H}z" fill="var(--fall)"/><g class="sz-fall" fill="none" stroke="var(--foam)" stroke-linecap="round">${Array.from({ length: 34 }, (_, i) => `<path d="M${-600 + i * 37} -700v1400" stroke-width="${4 + ((i * 5) % 4) * 3}" stroke-dasharray="${60 + ((i * 31) % 90)} ${70 + ((i * 47) % 110)}" stroke-dashoffset="${(i * 83) % 200}" opacity="${0.35 + ((i * 3) % 4) * 0.15}"/>`).join('')}</g>
    <g fill="var(--moss)"><path d="M-1000 0h290q-60 90-30 170t-60 160q50 90 20 190h-220z"/><path d="M1000 0H730q50 110 20 200t60 150q-60 90-20 170h210z"/></g><g fill="var(--mist)" class="sz-mist"><ellipse cx="-420" cy="${F - 20}" rx="230" ry="44"/><ellipse cx="60" cy="${F - 40}" rx="330" ry="50"/><ellipse cx="520" cy="${F - 14}" rx="240" ry="46"/></g>
    <g class="sz-boat"><path d="M-660 ${F}H690l-90 ${H - F + 40}H-560z" fill="#b8423a"/><path d="M-660 ${F}H690l-14 22H-646z" fill="#fff"/><path d="M-640 ${F}v-74M-420 ${F}v-74M420 ${F}v-74M660 ${F}v-74M-640 ${F - 72}h230M410 ${F - 72}h250" stroke="#fff" stroke-width="9" stroke-linecap="round"/><g transform="translate(520 ${F + 60})"><circle r="30" fill="none" stroke="#fff" stroke-width="16"/><path d="M-6-38h12v16H-6zM-6 22h12v16H-6zM-38-6h16V6h-16zM22-6h16V6H22z" fill="#d8574b"/></g>
      <g transform="translate(-530 ${F})"><path d="M-74-72h148v72h-148z" fill="#c98f5c"/><path d="M-74-72l-26-26h60M74-72l26-26H40" fill="#a87444"/><path d="M-60-84q30-26 60 0t60 0v14h-120z" fill="#ffd34d"/><text y="-40">ONE SIZE</text><text y="-16">FITS ALL</text></g>
      ${CREW.map((c) => `<g class="sz-c" transform="translate(${c.x} ${F - 24})"><path d="M${-c.w * 0.22} -6v24M${c.w * 0.22} -6v24" stroke="#17161b" stroke-width="13" stroke-linecap="round"/><g class="sz-b">${device(c.w, c.h, { ...c.opt, name: false })}${EYES(c)}<path class="sz-p" d="${poncho(fits(c))}" fill="#ffd34d" fill-opacity=".62" stroke="#e8b62a" stroke-width="5" stroke-linejoin="round"/></g></g>`).join('')}</g>
    <g class="sz-drops" fill="var(--drop)">${Array.from({ length: 26 }, (_, i) => `<path d="M0-12q9 13 0 20-9-7 0-20z" data-x="${-560 + i * 46}" data-s="${(0.7 + ((i * 7) % 5) * 0.18).toFixed(2)}" data-o="${((i * 0.37) % 1).toFixed(2)}"/>`).join('')}</g>`,
  `${says('Are we there?', -336, 260)}${says('It’s a bit short.', 320, 150, 'si-r')}${says('Bring it on!', -230, 246)}`)}
  ${keys('The ponchos', ['One size', 'Fitted'], 1)}${line([OWN, ONE])}</div>`;

export function mount(host) {
  const el = host.querySelector('.sz'), qs = [...el.querySelectorAll('.si-q')], text = el.querySelector('.si-l > span'), ks = [...el.querySelectorAll('.si-k button')], coats = [...el.querySelectorAll('.sz-p')], bodies = [...el.querySelectorAll('.sz-b')], fall = [...el.querySelectorAll('.sz-fall path')], drops = [...el.querySelectorAll('.sz-drops path')], boat = el.querySelector('.sz-boat');
  let own = STILL, k = STILL ? 1 : 0, since = STILL ? 9 : 0, held = false, scene;
  const put = (v) => { own = v; since = STILL ? 9 : 0; press(ks, v ? 1 : 0); tell(text, v ? OWN : ONE, held); if (STILL) { k = v ? 1 : 0; scene?.redraw(); } };
  ks.forEach((key, i) => { key.onclick = () => { held = true; put(!!i); }; }); put(own);
  scene = timeline({ el, still: 1.3, frame(t, dt) {
    since += dt; if (!held && !STILL && since > 4.2) put(!own); if (!STILL) k = clamp(k + (own ? dt : -dt) / 0.5); const e = ease(k);
    CREW.forEach((c, i) => { const f = fits(c), flap = STILL ? 0 : Math.sin(t * 6 + i) * 5; coats[i].setAttribute('d', poncho(c.one.map((v, j) => lerp(v, f[j], e) + (j === 3 ? flap : 0)))); bodies[i].setAttribute('transform', `rotate(${n(STILL ? 0 : Math.sin(t * 2.4 + i * 1.7) * 2 + (i === 0 ? (1 - e) * Math.sin(t * 5) * 7 : 0))})`); });
    boat.setAttribute('transform', `translate(0 ${n(Math.sin(t * 1.5) * 5)}) rotate(${n(Math.sin(t * 1.1) * 0.7)})`); fall.forEach((p, i) => { p.style.strokeDashoffset = n(-(t * (330 + (i % 5) * 60)) % 4000); });
    drops.forEach((d) => { const u = (t * 0.8 * d.dataset.s + +d.dataset.o) % 1; d.setAttribute('transform', `translate(${n(+d.dataset.x + u * 60)} ${n(60 + u * 420)}) rotate(-14) scale(${d.dataset.s})`); d.style.opacity = n(Math.sin(u * Math.PI)); });
    [!own && since > 0.5, !own && since > 1.2, own && since > 0.6].forEach((v, i) => qs[i].toggleAttribute('data-on', v));
  } });
}
