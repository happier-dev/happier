// The parcel is wrapped, taped and has a bow on it. And where are the scissors? Undo the last commit: the paper opens the way it was closed, everything in
// it lies there as neatly as before, you take out what doesn't belong, and wrap it again.
import { STILL, clamp, ease, lerp, outExpo, timeline } from '../scene.js';
import { arm, arms, figure, keys, line, n, pass, says, stage, tell } from './parts.js';

const H = 500, T = 390, maya = arms('maya');
const TEDDY = '<circle cx="-24" cy="-104" r="13" fill="#a8683b"/><circle cx="24" cy="-104" r="13" fill="#a8683b"/><circle cy="-82" r="35" fill="#b97745"/><ellipse cy="-72" rx="16" ry="12" fill="#e9c79c"/><circle cx="-12" cy="-90" r="4.500" fill="#2a1a12"/><circle cx="12" cy="-90" r="4.500" fill="#2a1a12"/><path d="M-5-77h10l-5 6z" fill="#2a1a12"/><path d="M-44-48h88v48h-88z" fill="#b97745"/><path d="M-20-52l20 12 20-12v18l-20-8-20 8z" fill="#d8443a"/>';
const BOOKS = '<path d="M-46-18h92v18h-92z" fill="#4f7fd6"/><path d="M-40-36h84v18h-84z" fill="#2f8f83"/><path d="M-42-52h76v16h-76z" fill="#f2c14e"/>';
const SCISSORS = '<g stroke-linecap="round"><path d="M-46-8L30 10M-46 12L30-8" stroke="#c9d0da" stroke-width="9"/><circle cx="46" cy="-14" r="15" fill="none" stroke="#e5594d" stroke-width="9"/><circle cx="46" cy="16" r="15" fill="none" stroke="#e5594d" stroke-width="9"/><circle cx="4" cy="1" r="4.500" fill="#7c8591"/></g>';
/** The front is closed paper with a ribbon; the lid is two flaps that fold over. */
const PAPER = '#7a6fd0', INSIDE = '#b9b1ee';

const TAKEN = '<b>Open again, and everything is still staged.</b> Take out what doesn’t belong, or add what you forgot.', SHUT = '<b>Committed. And the scissors are inside.</b> Everybody has done that once.', AGAIN = '<b>Wrapped again.</b> One clean commit, as if nothing had happened.';
export const html = `<div class="gx" data-at="open">${stage('gx__s', H, `<path d="M-1000 0h2000v${T + 10}h-2000z" fill="var(--wall)"/><g fill="var(--dot)">${Array.from({ length: 60 }, (_, i) => `<circle cx="${-980 + (i % 20) * 100 + (Math.floor(i / 20) % 2) * 50}" cy="${50 + Math.floor(i / 20) * 110}" r="7"/>`).join('')}</g>
    <g transform="translate(-296 ${T + 70})"><g class="gx-me">${figure('maya', { legs: false })}</g></g><path d="M-1000 ${T}h2000v${H - T}h-2000z" fill="var(--table)"/><path d="M-1000 ${T}h2000v10h-2000z" fill="var(--edge)"/>
    <g transform="translate(430 ${T + 34}) rotate(-8)"><circle r="34" fill="none" stroke="#f2c14e" stroke-width="16"/></g><g transform="translate(-560 ${T + 44})"><path d="M-130-14h260v28h-260z" fill="${PAPER}"/><circle cx="130" r="14" fill="${INSIDE}"/></g>
    <g transform="translate(40 ${T + 50})"><path d="M-166-150h332v150h-332z" fill="${INSIDE}"/><g class="gx-in" transform="translate(0 -62)"><g transform="translate(-74 -8)">${TEDDY}</g><g transform="translate(66 -8)">${BOOKS}</g></g><g class="gx-sc" transform="translate(-236 -168) rotate(12)"><g>${SCISSORS}</g></g>
      <path d="M-166-104h332V0h-332z" fill="${PAPER}"/><path d="M-20-104h40V0h-40z" fill="#ffd34d"/><g class="gx-fl" transform="translate(-166 -102) rotate(-128) scale(1 .65) translate(166 102)"><path d="M-166-150H6v50h-172z" fill="${PAPER}"/></g><g class="gx-fr" transform="translate(166 -102) rotate(128) scale(1 .65) translate(-166 102)"><path d="M-6-150h172v50H-6z" fill="${PAPER}"/></g>
      <g class="gx-bow" style="opacity:0"><path d="M-20-152h40v52h-40z" fill="#ffd34d"/><path d="M0-152c-60-52-92-10-54 10zM0-152c60-52 92-10 54 10z" fill="#ffd34d"/><path d="M-4-150l-26 40M4-150l26 40" stroke="#e8b62a" stroke-width="11" stroke-linecap="round"/><circle cy="-150" r="12" fill="#e8b62a"/></g></g>
    <g class="gx-arms" fill="none" stroke="${maya.sleeve}" stroke-width="${maya.w}" stroke-linecap="round"><path d="${arm(-296 - maya.dx, T + 70 + maya.dy, -344, T + 4, maya.long, -1)}"/><path d="${arm(-296 + maya.dx, T + 70 + maya.dy, -162, T - 118, maya.long, 1)}"/></g>`,
  `${says('Where are the scissors?', -250, 134)}${says('There you are.', -250, 134, 'gx__f')}`)}
  ${keys('The last commit', ['Undo last commit', 'Commit again'])}${line([TAKEN, SHUT, AGAIN])}</div>`;

export function mount(host) {
  const el = host.querySelector('.gx'), left = el.querySelector('.gx-fl'), right = el.querySelector('.gx-fr'), bow = el.querySelector('.gx-bow'), sc = el.querySelector('.gx-sc'), inside = el.querySelector('.gx-in'), me = el.querySelector('.gx-me'), limbs = [...el.querySelectorAll('.gx-arms path')], [where, found] = el.querySelectorAll('.gi-q'), text = el.querySelector('.gi-l > span'), [undo, wrap] = el.querySelectorAll('.gi-k button');
  let at = STILL ? 'open' : 'shut', since = 0.1, held = false, open = STILL ? 1 : 0, out = STILL ? 1 : 0, scene;
  const put = (a) => { at = a; since = 0; el.dataset.at = a; undo.disabled = a === 'open'; wrap.disabled = a !== 'open'; tell(text, { open: TAKEN, shut: SHUT, again: AGAIN }[a], held); if (a === 'shut') out = 0; if (STILL) { open = a === 'open' ? 1 : 0; out = a === 'shut' ? 0 : 1; scene?.redraw(); } };
  undo.onclick = () => { held = true; put('open'); pass(undo, wrap); }; wrap.onclick = () => { held = true; put('again'); pass(wrap, undo); }; put(at);
  scene = timeline({ el, still: 0, frame(t, dt) {
    since += dt; if (!held && !STILL) { if (at === 'shut' && since > 1.9) put('open'); else if (at === 'open' && since > 3.3) put('again'); else if (at === 'again' && since > 3.2) put('shut'); }
    if (!STILL) { open = clamp(open + (at === 'open' ? dt / 0.7 : -dt / 0.55)); if (at === 'open') out = clamp((since - 0.75) / 0.55); }
    // The same folds, the other way round: the bow first, then left, then right.
    const b = ease(open / 0.35), l = ease((open - 0.25) / 0.45), r = ease((open - 0.5) / 0.5); bow.setAttribute('transform', `translate(0 ${n(-b * 70)}) scale(${n(1 - b * 0.4)})`); bow.style.opacity = n(1 - b);
    left.setAttribute('transform', `translate(-166 -102) rotate(${n(-l * 128)}) scale(1 ${n(1 - l * 0.35)}) translate(166 102)`); right.setAttribute('transform', `translate(166 -102) rotate(${n(r * 128)}) scale(1 ${n(1 - r * 0.35)}) translate(-166 102)`);
    const h = outExpo(out), sx = lerp(10, -236, h), sy = lerp(-112, -168, h) - Math.sin(h * Math.PI) * 60; sc.setAttribute('transform', `translate(${n(sx)} ${n(sy)}) rotate(${n(lerp(-24, 12, h))})`); sc.style.opacity = at === 'again' && open < 0.6 ? 1 : open > 0.2 || out > 0 ? 1 : 0; inside.setAttribute('transform', `translate(0 ${n(-open * 62)})`);
    const nod = STILL ? 0 : Math.sin(t * 1.8) * 1.4; me.setAttribute('transform', `rotate(${n(nod + (at === 'shut' && since > 0.5 ? Math.sin(t * 7) * 2.2 : 0))})`);
    const base = [-296, T + 70 + maya.dy], hold = out > 0.4; limbs[0].setAttribute('d', arm(base[0] - maya.dx, base[1], base[0] - 48, T + 4, maya.long, -1)); limbs[1].setAttribute('d', hold ? arm(base[0] + maya.dx, base[1], 40 + sx - 6 + 40, T + 50 + sy, maya.long, 1) : arm(base[0] + maya.dx, base[1], -158, T + 50 - 110 - open * 16, 112, -1));
    where.toggleAttribute('data-on', at === 'shut' && (STILL || since > 0.45)); found.toggleAttribute('data-on', at === 'open' && (STILL || since > 1.15));
  } });
}
