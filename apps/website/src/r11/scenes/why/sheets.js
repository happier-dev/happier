// Everybody gets the same striped bed sheet from the same pile. One is a ghost, one flies, one lives in a tent, one goes to sea. That is the Store: take
// what works for somebody else, make it yours, and sooner or later somebody copies you.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { agent, el, guy, says, show, stage } from './parts.js';

const G = 322, F = 'fill="url(#wy-linen)"', EDGE = 'stroke="#8fb0cf" stroke-width="2"';
const LINEN = `<defs><pattern id="wy-linen" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M0 0h20v20H0z" fill="#fffaf0"/><path d="M0 0h7v20H0z" fill="#9fc0de"/></pattern></defs>`;
const over = (box, inner, cls = '') => `<svg class="wy-lin ${cls}" viewBox="${box}">${inner}</svg>`;
/** What a sheet can be, over a person (120 by 240). The cape and the train hang behind. */
const LOOKS = {
  ghost: over('0 0 120 240', `<path d="M60 4q48 2 50 60l6 142q-12 16-23 0-11 16-22 0-11 16-22 0-11 16-22 0-12 16-23 0l6-142Q12 6 60 4z" ${F} ${EDGE}/><ellipse cx="49" cy="54" rx="6" ry="8" fill="#23222a"/><ellipse cx="71" cy="54" rx="6" ry="8" fill="#23222a"/><path d="M53 76q7 8 14 0" fill="none" stroke="#23222a" stroke-width="3" stroke-linecap="round"/>`),
  cape: over('0 0 120 240', `<path class="wy-flap" d="M40 86Q-40 120-70 196q28 4 44-6 14 14 36 4 14 12 34 4l28-100z" ${F} ${EDGE}/>`, 'wy-lin--b') + over('0 0 120 240', '<path d="M34 86q26 18 52 0" fill="none" stroke="#9fc0de" stroke-width="9" stroke-linecap="round"/>'),
  train: over('0 0 120 240', `<path d="M32 40Q-20 150-120 226q60 14 160 6L88 40z" ${F} ${EDGE}/>`, 'wy-lin--b') + over('0 0 120 240', '<path d="M36 34q24-22 48 0" fill="none" stroke="#fffaf0" stroke-width="8" stroke-linecap="round"/><circle cx="60" cy="20" r="6" fill="#e2513f"/><circle cx="46" cy="24" r="5" fill="#f0c24b"/><circle cx="74" cy="24" r="5" fill="#f0c24b"/>'),
};
const NAMES = Object.keys(LOOKS), SAYS = ['Whoo!', 'I can fly.', 'I do.'];
const wears = (body) => `${body}${NAMES.map((n) => `<i data-look="${n}">${LOOKS[n]}</i>`).join('')}`;
const TENT = `<svg viewBox="0 0 220 170"><path d="M110 4L4 166h212z" ${F} ${EDGE}/><path d="M110 40L66 166h88z" fill="#23303f"/><path d="M110 14V0" stroke="#8a5a34" stroke-width="7" stroke-linecap="round"/></svg>`;
const BOAT = `<svg viewBox="0 0 220 260"><path d="M112 0v200" stroke="#8a5a34" stroke-width="8" stroke-linecap="round"/><path d="M120 10q86 60 84 150h-84z" ${F} ${EDGE}/><path d="M10 190h200l-24 58H36z" fill="#c99a62"/><path d="M10 190h200l-4 12H14z" fill="#dcb27c"/></svg>`;
const DRAGON = `<svg viewBox="0 0 300 170"><path d="M20 150V80q30-40 64-6 30-40 64-4 30-38 60 0V150z" ${F} ${EDGE}/><path d="M52 60l14-26 14 24M116 56l14-26 14 24M176 58l12-24 14 26" fill="#e2513f"/><path d="M196 34h70q24 0 24 24v18q0 22-24 22h-70z" fill="#3f9b74"/><path d="M206 98h74l-8 14h-58z" fill="#e2513f"/><path d="M212 34l-6-20 18 14M236 32l2-22 16 20" fill="#3f9b74"/><circle cx="262" cy="54" r="9" fill="#fffaf0"/><circle cx="265" cy="55" r="5" fill="#23222a"/><path d="M52 148v20M84 148v20M150 148v20M182 148v20" stroke="#39404f" stroke-width="13" stroke-linecap="round"/></svg>`;
const FOLD = `<svg viewBox="0 0 70 34"><path d="M2 8q0-6 6-6h54q6 0 6 6v18q0 6-6 6H8q-6 0-6-6z" ${F} ${EDGE}/><path d="M2 17h66" stroke="#8fb0cf" stroke-width="2"/></svg>`;
const BACK = `${LINEN}<path d="M-1200 ${G - 60}q300-50 620-18t600-20 620 24 560-12V430h-2400z" class="wy-g2"/><path d="M-1200 ${G - 8}h2400v130h-2400z" class="wy-g"/>`;
/** x, y and the width of each; the bodies stand there bare until their sheet arrives. */
const WHO = [['sail', -880, 40, 190], ['dragon', -560, 14, 250], ['one', -250, 26, 92], ['you', 60, 48, 104], ['two', 292, 20, 92], ['tent', 560, 34, 200], ['three', 860, 22, 92]];
const body = { sail: `<b class="wy-in" style="left:22%;bottom:22%;width:34%">${agent('kimi', { up: true, hat: '' })}</b><i data-look="x">${BOAT}</i>`, dragon: `<i data-look="x">${DRAGON}</i>`, tent: `<i data-look="x">${TENT}</i><b class="wy-in" style="left:35%;bottom:0;width:30%">${agent('codex', { hat: '' })}</b>`, one: wears(guy('ben')), two: wears(guy('priya')), you: wears(guy('maya')), three: wears(guy('sam')) };

export const html = `<div class="wy wy-linens">${stage(392, BACK, `${WHO.map(([k, x, y, w]) => el(`wy-ln wy-ln--${k}`, x, G + y, body[k], w)).join('')}${WHO.map((_, i) => el('wy-fold', -90, G + 40 - i * 9, FOLD, 66)).join('')}${says('wy-linens__a', 60, 118, 'I can fly.')}${says('wy-linens__b', 292, 130, 'Ooh. I’ll have that.')}`)}
  <button type="button" class="wy-go">Make something else of it</button><p class="wy-say" aria-live="polite">The same sheet for everybody. What it becomes is up to you.</p></div>`;
export function mount(host) {
  const root = host.querySelector('.wy-linens'), all = WHO.map(([k]) => root.querySelector(`.wy-ln--${k}`)), folds = [...root.querySelectorAll('.wy-fold')], a = root.querySelector('.wy-linens__a'), b = root.querySelector('.wy-linens__b'), line = root.querySelector('.wy-say'), go = root.querySelector('.wy-go');
  const look = { one: 0, you: 1, two: 2, three: 1 }; let t0 = 0, now = 0, turned = -9, copied = true;
  const wear = (k) => { const n = root.querySelector(`.wy-ln--${k}`); n.querySelectorAll('i').forEach((i) => { i.hidden = i.dataset.look !== NAMES[look[k]]; }); }; Object.keys(look).forEach(wear);
  const turn = () => { look.you = (look.you + 1) % 3; if (look.two === look.you) { look.two = (look.two + 1) % 3; wear('two'); } wear('you'); turned = now; copied = false; };
  const frame = (t) => {
    now = t; let u = STILL ? 9 : t - t0; if (!STILL && u > 5 && t - turned > 5.4) turn();
    const near = innerWidth < 820;
    WHO.forEach(([k, far, y], i) => {
      const x = near && k === 'you' ? -58 : near && k === 'two' ? 122 : far;
      const go0 = 0.25 + (Math.abs(x) / 900) * 0.7 + (i % 2) * 0.15, v = clamp((u - go0) / 0.55), pop = clamp((u - go0 - 0.5) / 0.3), f = folds[i], swap = k === 'you' ? t - turned : k === 'two' ? t - turned - 1.5 : 9, puff = swap > 0 && swap < 0.3 ? Math.sin((swap / 0.3) * Math.PI) * 0.12 : 0;
      f.style.transform = `translate(${lerp(-90, x, ease(v)).toFixed(1)}px, ${(lerp(G + 40 - i * 9, G - 40, ease(v)) - Math.sin(v * Math.PI) * 120).toFixed(1)}px) translate(-50%, -100%) rotate(${(v * 200).toFixed(0)}deg)`; f.style.opacity = pop > 0.2 ? 0 : 1; all[i].style.setProperty('--p', ease(pop).toFixed(3));
      all[i].style.transform = `translate(${x}px, ${(G + y - (k === 'you' && look.you === 1 ? Math.abs(Math.sin(t * 3)) * 16 : Math.abs(Math.sin(t * 2.6 + i)) * 4)).toFixed(1)}px) translate(-50%, -100%) rotate(${(k === 'sail' ? Math.sin(t * 1.7) * 5 : Math.sin(t * 2 + i) * 1.5).toFixed(1)}deg) scale(${(1 + puff).toFixed(3)}, ${(1 - puff).toFixed(3)})`;
    });
    if (!copied && t - turned > 1.5) { copied = true; look.two = look.you; wear('two'); }
    a.style.transform = `translate(${near ? -58 : 60}px, 118px) translate(-50%, -100%)`; b.style.transform = `translate(${near ? 122 : 292}px, ${near ? 78 : 130}px) translate(-50%, -100%)`; set(a, SAYS[look.you]); show(a, u > 1.3 ? 1 : 0); show(b, t - turned > 0.6 && t - turned < 3.4 && turned > 0 ? 1 : 0); set(line, u < 1.2 ? 'One pile, one kind of sheet.' : turned > 0 && t - turned < 3.8 ? 'She takes a copy. Yours stays where it is.' : 'The same sheet for everybody. What it becomes is up to you.');
  };
  go.onclick = () => { turn(); if (STILL) { look.two = look.you; wear('two'); } frame(now); }; timeline({ el: root, frame });
}
