// Two agents hold the plan of a paper plane and can't fault it. The third one just throws it: nose first onto the carpet. Then the fold is corrected, the same
// throw again, and it sails out of the window, with the first flight still dotted in the air beside it. Reading is a review, throwing is Try it: a tester uses your
// app and records every step, and after a fix both tries can be compared.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { camera, figure, keys, limbs, line, lit, n, put, reach, says, stage, tell } from './stage.js';

const H = 520, G = 446, NAMES = ['Only read it', 'Try it', 'Try the fix'], HAND = [-96, 214];
const SAYS = ['<b>Two have read it.</b> Nothing to complain about.', '<b>It lands on its nose.</b> Nobody could read that, and you see every step of it.', '<b>The same throw after the fix.</b> You see it beside the first one.'];
/** Where a plane is at `k`: the bad one stalls and dives, the good one leaves by the window. */
const bad = (k) => { const x = lerp(HAND[0], 190, k), y = k < 0.55 ? HAND[1] - Math.sin((k / 0.55) * 1.75) * 78 : lerp(HAND[1] - 76.8, G - 12, ((k - 0.55) / 0.45) ** 1.9); return [x, y]; };
const good = (k) => [lerp(HAND[0], 640, k), HAND[1] - Math.sin(k * Math.PI * 0.9) * 54 - k * 34 + Math.sin(k * 11) * 7];
const dots = (path, upTo = 1) => Array.from({ length: 26 }, (_, i) => { const [x, y] = path((i / 25) * upTo); return `<circle cx="${n(x)}" cy="${n(y)}" r="4"/>`; }).join('');
const PLANE = '<path d="M44 0L-44-22-30 0z" fill="#fffdf6"/><path d="M44 0L-30 0-40 20z" fill="#dcd5c6"/><path d="M44 0L-30 0-34 6z" fill="#b9b09e"/>';
const sheet = '<path d="M-58-44h116v84H-58z" fill="#eaf2fb"/><path d="M-36 18L0-28 36 18M0-28V22M-36 18h72" fill="none" stroke="#3f6fb0" stroke-width="4"/><path d="M-46-34h26M-46-26h16" stroke="#9fb8d6" stroke-width="3"/>';
const reader = (id, x) => `<g class="dt-r" transform="translate(${x} ${G + 24})"><g>${figure(id)}<g transform="translate(0 -126)"><circle cx="-17" r="13" fill="none" stroke="#fff6e4" stroke-width="5"/><circle cx="17" r="13" fill="none" stroke="#fff6e4" stroke-width="5"/><path d="M-4 0h8" stroke="#fff6e4" stroke-width="5"/></g></g></g>`;

export const html = `<div class="dt" data-at="fix">${stage('dt__s', H, `<path d="M-1000 0H1000V${G}H-1000z" fill="var(--wall)"/><g fill="var(--stripe)">${Array.from({ length: 25 }, (_, i) => `<path d="M${-1000 + i * 80} 0h40v${G}h-40z"/>`).join('')}</g><path d="M-1000 ${G}H1000V${H}H-1000z" fill="var(--floor)"/><path d="M-1000 ${G - 12}H1000v14H-1000z" fill="var(--skirt)"/><ellipse cx="120" cy="${G + 40}" rx="330" ry="26" fill="var(--rug)"/><ellipse cx="120" cy="${G + 40}" rx="270" ry="18" fill="none" stroke="var(--rug-2)" stroke-width="6"/>
    <path d="M400 60h220v270H400z" fill="var(--sky)"/><circle cx="566" cy="116" r="26" fill="#ffe08a"/><path d="M400 300q55-34 110-10t110-14v54H400z" fill="#7fb96a"/><path d="M390 48h240v294H390z" fill="none" stroke="#fff6e4" stroke-width="20"/><path d="M390 48l-74 22v286l74-14zM630 48l74 22v286l-74-14z" fill="#fff6e4" fill-opacity=".28" stroke="#fff6e4" stroke-width="12"/><path d="M378 342h264v18H378z" fill="#fff6e4"/>
    <g class="dt-one" fill="#e2574c">${dots(bad)}</g><g class="dt-two" fill="#2f8f63">${dots(good, 0.86)}</g>
    ${reader('codex', -568)}${reader('antigravity', -398)}<g class="dt-s" transform="translate(-483 ${G - 48})">${sheet}</g>
    <g transform="translate(-190 ${G + 30})"><g class="dt-c"><g>${figure('claude')}</g>${limbs('claude', 'dt-a')}</g></g>
    <g transform="translate(330 ${G + 44})"><path d="M0-70L-34 0M0-70L34 0M0-70V4" stroke="#3a3f4d" stroke-width="8" stroke-linecap="round"/><path d="M-34-108h60v42h-60z" fill="#2c2f45"/><path d="M-34-100l-20-8v38l20-8z" fill="#2c2f45"/><circle class="dt-rec" cx="12" cy="-96" r="6" fill="#ff5a4a"/></g><g class="dt-p">${PLANE}</g>`,
  `${says('Looks perfect.', -570, 210, 'dt-q1')}${says('Oh.', -210, 196, 'dt-q2')}${says('That’s better!', -210, 196, 'dt-q3')}`)}
  ${keys('How it is checked', NAMES, 2)}${line(SAYS, 2)}</div>`;

const THROW = 0.4, FLY = [1, 1.25, 1.7];
export function mount(host) {
  const el = host.querySelector('.dt'), q = (s) => el.querySelector(s), plane = q('.dt-p'), arms = [...q('.dt-a').children], body = q('.dt-c'), first = [...q('.dt-one').children], second = [...q('.dt-two').children], plan = q('.dt-s'), readers = [...el.querySelectorAll('.dt-r > g')], rec = q('.dt-rec'), [good1, oh, better] = ['.dt-q1', '.dt-q2', '.dt-q3'].map(q), text = q('.rs-l > span'), buttons = [...el.querySelectorAll('.rs-k button')];
  let at = STILL ? 2 : 0, since = STILL ? 9 : 0.6, held = false, scene; const look = camera(el);
  const choose = (i) => { at = i; since = STILL ? 9 : 0; el.dataset.at = ['read', 'try', 'fix'][i]; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, SAYS[i], held); };
  scene = timeline({ el, frame(now, dt) {
    since += dt; if (!held && !STILL && since > [1.9, 4, 5.2][at]) choose((at + 1) % 3);
    const k = at ? clamp((since - THROW) / FLY[at]) : 0, path = at === 2 ? good : bad, thrown = at > 0 && since > THROW, back = at ? Math.sin(clamp(since / THROW) * Math.PI) : 0, hx = 72 - back * 66 + (thrown && since < THROW + 0.5 ? 14 : 0), hy = -118 - back * 14;
    reach(arms, 'claude', [-42, -30], thrown && since > THROW + 0.6 ? [at === 1 ? 30 : 56, at === 1 ? -124 : -140 - Math.sin(now * 9) * 8] : [hx, hy]); put(body, `rotate(${n(-back * 9)})`);
    if (!thrown) put(plane, `translate(${n(-190 + hx + 24)} ${n(G + 30 + hy - 12)}) rotate(${n(-8 + back * -14)})`); else { const [x, y] = path(k), [x2, y2] = path(Math.min(1, k + 0.01)), [x0, y0] = path(Math.max(0, k - 0.01)), stuck = at === 1 && k >= 1; put(plane, `translate(${n(x)} ${n(y)}) rotate(${n(stuck ? 74 + Math.sin(clamp((since - THROW - FLY[1]) / 0.6) * 20) * (1 - clamp((since - THROW - FLY[1]) / 0.6)) * 9 : (Math.atan2(y2 - y0, x2 - x0) * 180) / Math.PI)}) scale(${n(at === 2 ? 1 - k * 0.45 : 1)})`); }
    plane.style.opacity = at === 2 && k >= 0.93 ? 0 : 1;
    first.forEach((d, i) => { d.style.opacity = at === 0 ? 0 : at === 2 ? 0.45 : k > i / 25 ? 0.9 : 0; }); second.forEach((d, i) => { d.style.opacity = at === 2 && k > (i / 25) * 0.86 ? 0.9 : 0; });
    readers.forEach((g, i) => put(g, `rotate(${n(Math.sin(now * 1.7 + i * 2) * 2.4 + (at === 0 ? Math.sin(now * 6) * 1.6 : 0))})`)); put(plan, `translate(-483 ${n(G - 48 + Math.sin(now * 1.7) * 3)})`); rec.style.opacity = at ? n(0.5 + Math.sin(now * 6) * 0.5) : 0.25;
    look(at === 0 ? -326 : at === 1 ? 40 : k > 0 && k < 1 ? path(k)[0] : 45, dt);
    lit(good1, at === 0 && since > 0.2); lit(oh, at === 1 && k >= 1); lit(better, at === 2 && k > 0.6);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; choose(i); scene.redraw(); }; }); choose(at); if (!STILL) since = 0.6; scene.redraw();
}
