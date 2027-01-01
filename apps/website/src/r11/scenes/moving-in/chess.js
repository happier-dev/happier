// A game of chess on a café terrace, half played: a conversation that began somewhere else. You can look on while they play; sit down at the same board and
// carry on there; or copy it to your own table piece by piece, and the first board stays as it is. No sport, no clock: the point is that nobody starts over.
import { figure } from './people.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { T, keys, line, n, on, put, quote, speak, stage } from './parts.js';

const H = 560, G = 500, TOP = 372, OLD = -330, YOURS = 330;
/** The pieces seen from the side, feet on 0, 0. */
const SHAPES = { p: '<path d="M-9 0h18l-4-10q-1-6 0-10h-10q1 4 0 10z"/><circle cy="-26" r="7"/>', r: '<path d="M-10 0h20l-4-12v-16h-12v16zM-11-40h6v4h3v-4h4v4h3v-4h6v14h-22z"/>', n: '<path d="M-11 0h22l-3-10c6-14 0-32-12-34l-3 6c-8 4-12 12-10 16l10-2q-4 8-4 14z"/>', q: '<path d="M-11 0h22l-5-14 7-28-8 8-5-12-5 12-8-8 7 28z"/><circle cy="-49" r="4"/>', k: '<path d="M-11 0h22l-5-14 6-20q-6-8-12-2-6-6-12 2l6 20zM-2.500-54h5v5h5v5h-5v8h-5v-8h-5v-5h5z"/>' };
/** [shape, side, across the board -1 to 1, how far back 0 to 1] */
const GAME = [['k', 0, -0.72, 0.15], ['p', 0, -0.44, 0.3], ['p', 0, -0.6, 0.72], ['q', 0, -0.12, 0.2], ['r', 0, -0.3, 0.9], ['p', 1, 0.06, 0.55], ['n', 1, 0.3, 0.2], ['p', 1, 0.46, 0.75], ['r', 1, 0.62, 0.4], ['k', 1, 0.78, 0.85], ['p', 1, 0.7, 0.1]];
const spot = (across, back) => [across * (128 - back * 26), -8 - back * 34];
const pieces = GAME.map(([s, side, a, b], i) => [i, b, `<g class="cs-p" data-i="${i}" transform="translate(${spot(a, b).map(n).join(' ')})"><g transform="scale(${(1.06 - b * 0.16).toFixed(2)})" fill="${side ? 'var(--dark)' : 'var(--light)'}" stroke="var(--edge)" stroke-width="1.500">${SHAPES[s]}</g></g>`]).sort((x, y) => y[1] - x[1]).map((x) => x[2]).join('');
const table = (name, x, word) => `<g class="cs__${name}" transform="translate(${x} ${TOP})"><path d="M-7 10h14v118H-7zM-60 128q60-24 120 0v6H-60z" fill="var(--iron)"/><path d="M-176-2h352v14h-352z" fill="var(--top)"/><path d="M-150-6l34-42h232l34 42z" fill="var(--board)"/><path d="${[0, 1, 2, 3].flatMap((r) => Array.from({ length: 4 }, (_, k) => { const c = k * 2 + (r % 2), y0 = -6 - r * 10.5, y1 = y0 - 10.5, w = (y) => 150 + (y + 6) * 0.81, at_ = (i, y) => -w(y) + (i / 8) * 2 * w(y); return `M${n(at_(c, y0))} ${y0}L${n(at_(c, y1))} ${y1}L${n(at_(c + 1, y1))} ${y1}L${n(at_(c + 1, y0))} ${y0}z`; })).join('')}" fill="var(--square)"/><path d="M-150-6h300v5h-300z" fill="var(--edge)"/>${pieces}<g transform="translate(0 62)"><rect x="-74" y="-19" width="148" height="34" rx="9" fill="var(--sign)"/>${T(0, 5, word, { size: 17, fill: 'var(--sign-t)' })}</g></g>`;
const chair = (x, s) => `<g transform="translate(${x} ${G}) scale(${s} 1)"><path d="M-30 0v-84h60V0M-30-84q-10-60-4-96" fill="none" stroke="var(--iron)" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><path d="M-36-90h72v12h-72z" fill="var(--seat)"/></g>`;
const SAY = ['<b>Look on.</b> You read along while the agent works, message by message, and change nothing.', '<b>Carry on there.</b> Happier drives, the agent keeps its own history, and that computer stays on.', '<b>A full copy at your table.</b> Read it on every device, share it, go on. The first board stays as it is.'];
const WAYS = ['Look on', 'Carry on there', 'Copy it to my table'];

export const html = `<div class="cs">${stage(H, `<path d="M-1000 ${G - 40}H1000V${H}H-1000z" fill="var(--floor)"/><path d="${Array.from({ length: 21 }, (_, i) => `M${-1000 + i * 100} ${G - 40}L${-1300 + i * 130} ${H}`).join('')}M-1000 ${G - 8}H1000" stroke="var(--joint)" stroke-width="3" fill="none"/><path d="M-1000 0H1000V74H-1000z" fill="var(--front)"/><path d="${Array.from({ length: 25 }, (_, i) => `M${-1000 + i * 80} 58h40v30a20 20 0 0 1-40 0z`).join('')}" fill="var(--awn)"/><path d="${Array.from({ length: 25 }, (_, i) => `M${-960 + i * 80} 58h40v30a20 20 0 0 1-40 0z`).join('')}" fill="var(--awn-2)"/><path d="M-1000 100H1000V${G - 40}H-1000z" fill="var(--house)"/><path d="M-880 150h210v230h-210zM670 150h210v230H670zM-105 140h210v${G - 180}h-210z" fill="var(--pane)"/><path d="M-880 265h210M-775 150v230M670 265h210M775 150v230M0 140v${G - 180}" stroke="var(--front)" stroke-width="9"/>
    <g class="cs__me" transform="translate(${YOURS - 216} ${G - 10}) scale(.98)">${figure('maya')}</g>${chair(OLD - 214, 1)}${chair(YOURS + 214, -1)}<g transform="translate(${OLD - 206} ${G - 26}) scale(.94)">${figure('claude')}</g><g class="cs__two" transform="translate(${YOURS + 206} ${G - 26}) scale(.94)">${figure('claude')}</g>${table('old', OLD, 'Terminal')}${table('yours', YOURS, 'Happier')}<g class="cs__fly"></g>`,
  `${quote('cs__q cs__q--a', OLD - 200, 292, 'Knight takes pawn.')}${quote('cs__q cs__q--b', 60, 218, 'Whose move is it?')}`)}
  ${keys('How you go on', WAYS, 2)}${line([SAY[2], SAY[0], SAY[1]])}</div>`;

/** Where Maya stands or sits: behind them, at the old board, at her own. */
const PLACE = [[-120, G - 8, 0.98], [OLD + 216, G - 10, 0.98], [YOURS - 216, G - 10, 0.98]], END = 5.2;
export function mount(host) {
  const el = host.querySelector('.cs'), me = el.querySelector('.cs__me'), two = el.querySelector('.cs__two'), old = [...el.querySelectorAll('.cs__old .cs-p')], yours = [...el.querySelectorAll('.cs__yours .cs-p')], home = old.map((p) => p.getAttribute('transform')), [a, b] = el.querySelectorAll('.cs__q'), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')];
  let way = STILL ? 2 : 0, t = 0, held = false, x = PLACE[0][0];
  const stand = (px) => put(me, `translate(${n(px)} ${PLACE[way][1]}) scale(${PLACE[way][2]})`);
  const copied = (k) => { const list = [...yours].sort((p, q) => +p.dataset.i - +q.dataset.i); list.forEach((p, i) => { const v = clamp((k - i * 0.13) / 0.3); on(p, 'data-off', v <= 0); const [px, py] = spot(GAME[i][2], GAME[i][3]), e = ease(v); put(p, `translate(${n(px + (1 - e) * (OLD - YOURS))} ${n(py - Math.sin(v * Math.PI) * 120)})`); }); two.style.opacity = way === 2 ? clamp((k - 0.9) * 3) : 0; };
  const go = (i, aloud) => { way = i; t = 0; press(buttons, i); speak(says, SAY[i], aloud); if (STILL) { x = PLACE[i][0]; stand(x); copied(i === 2 ? 9 : -1); on(b, 'data-on', false); on(a, 'data-on', i === 0); } };
  buttons.forEach((k, i) => { k.onclick = () => { held = true; go(i, true); }; });
  go(way); if (STILL) return;
  timeline({ el, frame(now, dt) {
    t += dt; if (!held && t > END) go((way + 1) % 3); if (held && t > 9) t = 3;
    x = lerp(x, PLACE[way][0], 1 - Math.exp(-dt * 7)); stand(x); copied(way === 2 ? t - 0.25 : -1);
    // The old game goes on while nobody has copied it: one piece hops there and back.
    const s = way === 2 ? 0 : (t * 0.62) % 1, mover = old.find((p) => p.dataset.i === (Math.floor(t * 0.62) % 2 ? '3' : '6')); old.forEach((p, i) => { if (p !== mover || way === 2) put(p, home[i]); else { const v = s < 0.35 ? ease(s / 0.35) : s < 0.65 ? 1 : 1 - ease((s - 0.65) / 0.35), [px, py] = spot(GAME[+p.dataset.i][2], GAME[+p.dataset.i][3]); put(p, `translate(${n(px + v * (p.dataset.i === '3' ? 38 : -46))} ${n(py - Math.sin(v * Math.PI) * 26)})`); } });
    on(a, 'data-on', way === 0 && t > 0.5 && t < 2.6); on(b, 'data-on', way === 1 && t > 0.6 && t < 2.8);
  } });
}
