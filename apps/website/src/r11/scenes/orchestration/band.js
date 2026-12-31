// The one-man band: a drum on the back, a guitar in the arms, cymbals at the knees, a mouth organ, and somebody rings up. Or it puts everything down and leads,
// and there is a band.
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from '../agent-communication/parts.js';

const H = 620, F = 540;
const PLAY = [['codex', -505, 'drum'], ['gemini', -370, 'horn'], ['opencode', -215, 'guitar'], ['kimi', 225, 'triangle'], ['antigravity', 370, 'keys'], ['copilot', 510, 'cymbal']];
const DRUM = (r) => `<circle r="${r}" fill="#d8443a"/><circle r="${r - 9}" fill="#fff6e6"/><circle r="${n(r * 0.24)}" fill="#d8443a"/>`;
const GUITAR = '<path d="M-10-6l104-50 8 15L-2 12z" fill="#7a4a2c"/><circle cx="-26" cy="20" r="33" fill="#d98a3d"/><circle cx="6" cy="2" r="24" fill="#d98a3d"/><circle cx="-12" cy="12" r="11" fill="#5b3218"/><path d="M96-66l20-10 7 14-20 10z" fill="#5b3218"/>';
const HORN = '<path d="M-52-6h74q34 0 58-30v72q-24-30-58-30h-74z" fill="#f2b632"/><path d="M-20-6v-18M-4-6v-18M12-6v-18" stroke="#c88d18" stroke-width="7"/><path d="M-58-12v24" stroke="#c88d18" stroke-width="8" stroke-linecap="round"/>';
const TOOL = {
  drum: `<g transform="translate(0 -46)">${DRUM(54)}</g>`, horn: `<g transform="translate(52 -122) scale(.86)">${HORN}</g>`, guitar: `<g transform="translate(8 -56) scale(.92)">${GUITAR}</g>`,
  triangle: '<g transform="translate(-44 -146)"><path d="M0-34v14M0-20l32 54h-64z" fill="none" stroke="#c6ccd8" stroke-width="8" stroke-linejoin="round"/></g>',
  keys: '<g transform="translate(0 -62)"><path d="M-66-13h132v32h-132z" fill="#2c2f45"/><path d="M-60-7h120v20h-120z" fill="#fff"/><path d="M-45-7v12M-30-7v12M-8-7v12M8-7v12M30-7v12M45-7v12" stroke="#2c2f45" stroke-width="8"/><path d="M-50 19l-14 60M50 19l14 60" stroke="#2c2f45" stroke-width="8"/></g>',
  cymbal: '<g transform="translate(56 -118)"><path d="M0 0v122M-22 122h44" stroke="#8a94a8" stroke-width="7"/><g class="bd-cym"><ellipse rx="50" ry="10" fill="#f2b632"/></g></g>',
};
const NOTE = '<path d="M0 0a9 7 0 1 1-1-4v-36l24-7v35a9 7 0 1 1-6-7v-20l-17 5z"/>';
const SAYS = ['<b>It does everything itself.</b> Plan, build, check and answer everybody. Then it drops the beat, and nobody notices what’s missing.', '<b>It leads.</b> It listens, says who comes in when, and puts the pieces together. The playing is done by the others.'];

export const html = `<div class="bd" data-at="solo">${stage('bd__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/>${[-1, 1].map((s) => `<g transform="scale(${s} 1)"><path d="M-1000 0h210q-20 260 40 ${F - 40}h-250z" fill="var(--velvet)"/><path d="M-960 0q10 270 20 ${F - 40}M-900 0q0 270 34 ${F - 40}M-846 0q-10 270 34 ${F - 40}" fill="none" stroke="var(--fold)" stroke-width="9"/></g>`).join('')}<path d="M-1000 ${F - 40}h2000v${H - F + 40}h-2000z" fill="var(--floor)"/><ellipse class="bd-spot" cy="${F + 12}" rx="330" ry="44" fill="var(--spot)"/>
    ${PLAY.map(([w, x, tool]) => `<g class="bd-p" transform="translate(${x} ${F + 6})">${shadow(0, 4, 54)}<g class="bd-pm">${figure(w)}${TOOL[tool]}${limbs(w, 0, 0, 'bd-l')}</g></g>`).join('')}
    ${shadow(0, F + 14, 66)}<g class="bd-me"><g class="bd-back">${`<g transform="translate(-4 -78)">${DRUM(84)}</g>`}<path d="M-92-196l-26-44M92-196l22-48" stroke="#8a94a8" stroke-width="8"/><g class="bd-c1"><ellipse cx="-120" cy="-246" rx="40" ry="9" fill="#f2b632" transform="rotate(-24 -120 -246)"/></g><g class="bd-c2"><ellipse cx="116" cy="-250" rx="40" ry="9" fill="#f2b632" transform="rotate(22 116 -250)"/></g></g>
      ${figure('claude')}<g class="bd-front"><g transform="translate(6 -58)">${GUITAR}</g><path d="M-34-116h68v16h-68z" fill="#c6ccd8"/><path d="M-28-108h56" stroke="#59627a" stroke-width="6" stroke-dasharray="5 6"/><path d="M-44-112q-16 34-2 58M44-112q16 34 2 58" fill="none" stroke="#8a94a8" stroke-width="5"/><g class="bd-bell"><path d="M-62-14a14 14 0 1 1 2 0zM62-14a14 14 0 1 1 2 0z" fill="#ffd34d"/></g></g>${limbs('claude', 0, 0, 'bd-m')}<path class="bd-baton" stroke="#fff6e6" stroke-width="7" stroke-linecap="round"/></g>
    <g class="bd-box"><path d="M-150 ${F + 34}h112v44h-112z" fill="var(--crate)"/><path d="M-158 ${F + 26}h128v14h-128z" fill="var(--crate-2)"/></g>
    <g class="bd-notes">${`<g>${NOTE}</g>`.repeat(12)}</g>`,
  `${says('One, two … hello? Yes, speaking.', 60, F - 330, 'bd-q bd-q0')}${says('Where was I?', 60, F - 330, 'bd-q bd-q1')}${says('And now you.', 30, F - 196, 'bd-q bd-q2')}`)}
  ${keys('What the lead does', ['Everything at once', 'Only lead'], 0)}${line(SAYS, 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.bd'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), me = el.querySelector('.bd-me'), mine = el.querySelector('.bd-m').children, baton = el.querySelector('.bd-baton'), men = g('.bd-pm'), arms = g('.bd-l').map((x) => x.children), notes = [...el.querySelector('.bd-notes').children], c1 = el.querySelector('.bd-c1'), c2 = el.querySelector('.bd-c2'), q = [0, 1, 2].map((i) => el.querySelector(`.bd-q${i}`));
  let at = 0, since = STILL ? 9 : 0.5, held = false, scene, big = 1.42;
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = i ? 'lead' : 'solo'; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0); if (!STILL) since = 0.5;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [4.6, 5.2][at]) put(1 - at);
    const beat = STILL ? 0.6 : Math.abs(Math.sin(t * 5.2)), lost = !at && since > 2.4 && since < 3.6, lean = at ? Math.sin(t * 2.6) * 3 : lost ? 13 + Math.sin(since * 20) * 3 : Math.sin(t * 5.2) * 5; big += ((at ? 1.08 : 1.42) - big) * (STILL ? 1 : 1 - Math.exp(-dt * 10)); move(me, `translate(0 ${F + 8}) rotate(${n(STILL ? (at ? 0 : 6) : lean)}) scale(${n(big * 100) / 100})`);
    move(c1, `rotate(${n(at || lost ? 0 : beat * -18)} -120 -246)`); move(c2, `rotate(${n(at || lost ? 0 : beat * 18)} 116 -250)`);
    const cue = Math.sin(t * 2.6), hand = at ? [58 + cue * 26, -150 - Math.abs(cue) * 26] : [64, -92 - beat * 10]; reach(mine[0], 'claude', 0, 0, -1, ...(at ? [-56 - cue * 16, -128 - Math.abs(cue) * 14] : lost ? [-34, -150] : [-22 + beat * 20, -44])); reach(mine[1], 'claude', 0, 0, 1, ...hand);
    baton.setAttribute('d', `M${n(hand[0])} ${n(hand[1])}l${n(34 + cue * 12)} ${n(-46 + cue * 10)}`);
    men.forEach((m, i) => { const go = at && (STILL || since > 0.5 + i * 0.28); move(m, `translate(0 ${n(go && !STILL ? -Math.abs(Math.sin(t * 5.2 + (i % 2) * 1.2)) * 9 : 0)}) rotate(${n(go && !STILL ? Math.sin(t * 2.6 + i) * 3 : 0)})`); const w = PLAY[i][0], b = go && !STILL ? Math.abs(Math.sin(t * 5.2 + i)) : 0.3, A = { drum: [[-34, -104 - b * 26], [34, -104 - (1 - b) * 26]], horn: [[26, -112], [62, -106]], guitar: [[-18 + b * 18, -44], [74, -88]], triangle: [[-44, -176], [-10 - b * 20, -132]], keys: [[-34, -70 - b * 12], [34, -70 - (1 - b) * 12]], cymbal: [[-40, -60], [44, -136 - b * 22]] }[PLAY[i][2]]; reach(arms[i][0], w, 0, 0, -1, ...A[0]); reach(arms[i][1], w, 0, 0, 1, ...A[1]); });
    notes.forEach((o, i) => { const u = STILL ? hash(i, 4) * 0.7 + 0.1 : (t * 0.42 + hash(i, 4)) % 1, from = at ? PLAY[i % 6][1] : hash(i, 2) * 200 - 100, live = at ? since > 0.6 + (i % 6) * 0.28 : !lost; const fall = !at && i % 2; move(o, `translate(${n(from + Math.sin(u * 7 + i) * 26 + (at ? 0 : (hash(i, 6) - 0.5) * 420 * u))} ${n(F - (at ? 236 : 330) - (fall ? Math.sin(u * 2.6) * 90 - u * u * 190 : u * 200))}) rotate(${n(fall ? u * 190 : Math.sin(u * 6) * 12)})`); o.style.opacity = live ? n(clamp(Math.min(u * 6, (1 - u) * 3)) * (STILL ? 1 : 1)) : 0; });
    on(q[0], 'data-on', !at && since > 0.9 && since < 2.5); on(q[1], 'data-on', !at && since > 2.6); on(q[2], 'data-on', at === 1 && since > 0.3 && since < 2.4);
  } });
}
