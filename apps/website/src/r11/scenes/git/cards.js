// Dinner is ready, and on the table stands a house of cards, half built. An agent carries it aside without a breath, the plates come, and afterwards it is
// put back with every card where it was. That is your half-done work while you pull. The other way: the plates only come if there is room beside it.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { arm, arms, figure, keys, line, n, says, stage, stand, tell } from './parts.js';

const H = 540, TABLE = 400, W = 46, T = 62;
/** A card seen from its edge, leaning. */
const card = (x, y, lean, i) => { const x2 = x + lean * 15; return `<path d="M${x} ${y}L${x2} ${y - T}" stroke="#fffdf8" stroke-width="7" stroke-linecap="round"/><path d="M${x + lean * 2} ${y - 8}L${x2 - lean * 2} ${y - T + 8}" stroke="${i % 2 ? '#d8443a' : '#3f62d8'}" stroke-width="2.400" stroke-dasharray="5 5"/>`; };
const HOUSE = [4, 3, 1].map((count, row) => { const y = -row * (T + 6), x0 = -(count * W) / 2; return Array.from({ length: count }, (_, i) => card(x0 + i * W + 6, y, 1, i) + card(x0 + i * W + 40, y, -1, i + 1)).join('') + (row < 2 ? `<path d="M${x0 + 4} ${y - T - 4}h${count * W - 8}" stroke="#fffdf8" stroke-width="6" stroke-linecap="round"/>` : ''); }).join('');
const plate = (x, food) => `<g class="gc-pl" data-x="${x}" transform="translate(${x} ${TABLE - 8})"><ellipse rx="62" ry="13" fill="#fffdf8"/><ellipse rx="42" ry="8" fill="#ece4d4"/>${food}</g>`;
const PASTA = '<path d="M-34-4q4-26 34-26t34 26q-34 12-68 0z" fill="#f2cf6d"/><path d="M-24-10q12-14 24 0t24-2M-14-20q14-8 28 0" fill="none" stroke="#dcae43" stroke-width="4" stroke-linecap="round"/><path d="M-13-24q13-14 26 0-13 8-26 0z" fill="#d8443a"/>';
const codex = arms('codex'), FAR = 500, NEAR = 286, CARRY = [-1, 1].map((s) => arm(FAR + s * codex.dx, TABLE + 62 + codex.dy, FAR + s * 92, TABLE - 45, 92, s)), lamp = '<path d="M0-40v64" stroke="#8a7f70" stroke-width="4"/><path d="M-70 60q10-44 70-44t70 44z" fill="#d8574b"/><ellipse cy="60" rx="70" ry="9" fill="#ffe7a6"/>';

const ASIDE = '<b>Aside, dinner, and back.</b> Your open changes wait while you pull, and come back exactly as they were.', ONLY = '<b>There was a card in the way, so nothing was touched.</b> The plates wait until you have decided.';
export const html = `<div class="gc" data-way="aside">${stage('gc__s', H, `<path d="M-1000 0h2000v${TABLE + 20}h-2000z" fill="var(--wall)"/><g transform="translate(0 6)">${lamp}</g><path class="gc-glow" d="M-70 66h140l330 334h-800z" fill="var(--beam)"/>
    ${[['maya', -318, 0.9], ['jonas', 318, 0.9]].map(([who, x, k]) => `<g transform="translate(${x} ${TABLE + 74}) scale(${k})" class="gc-at-${who}"><g class="gc-who">${stand(who, { legs: false })}</g></g>`).join('')}
    <g class="gc-me" transform="translate(${FAR} ${TABLE + 62})"><g>${figure('codex')}</g></g><path d="M-560 ${TABLE}h1120v18h-1120z" fill="var(--top)"/><path d="M-520 ${TABLE + 18}h30l-16 122h-26zM490 ${TABLE + 18}h30l12 122h-26z" fill="var(--leg)"/><path d="M-1000 ${H - 8}h2000v8h-2000z" fill="var(--leg)"/>
    ${plate(-170, PASTA)}${plate(0, PASTA)}${plate(170, PASTA)}<g class="gc-tray" transform="translate(${FAR} ${TABLE - 55})"><path d="M-116 0h232v9h-232z" fill="#c08a58"/><g transform="translate(0 -3)">${HOUSE}</g></g><g class="gc-arms" fill="none" stroke="${codex.sleeve}" stroke-width="${codex.w * 1.05}" stroke-linecap="round">${CARRY.map((d) => `<path d="${d}"/>`).join('')}</g>`,
  `${says('Dinner!', -360, 176)}${says('Don’t breathe.', 40, 96, 'gc__hush')}`)}
  ${keys('How to pull', ['Keep aside and pull', 'Pull if nothing overlaps'], 0)}${line([ASIDE, ONLY])}</div>`;

/** Seconds: lifted, aside, the plates, eaten up, back. */
const LIFT = 0.35, AWAY = 1.5, SERVE = 1.7, EAT = 4.1, HOME = 5.4, REST = 3.2;
export function mount(host) {
  const el = host.querySelector('.gc'), tray = el.querySelector('.gc-tray'), me = el.querySelector('.gc-me'), limbs = [...el.querySelectorAll('.gc-arms path')], plates = [...el.querySelectorAll('.gc-pl')], who = [...el.querySelectorAll('.gc-who')], [dinner, hush] = el.querySelectorAll('.gi-q'), text = el.querySelector('.gi-l > span'), buttons = [...el.querySelectorAll('.gi-k button')];
  let way = 0, v = STILL ? 3 : 0.1, held = false; const choose = (i, by) => { way = i; v = STILL ? (i ? 1.7 : 3) : 0; held ||= by; press(buttons, i); el.dataset.way = i ? 'only' : 'aside'; tell(text, i ? ONLY : ASIDE, held); };
  buttons.forEach((b, i) => { b.onclick = () => { choose(i, true); scene.redraw(); }; });
  const scene = timeline({ el, still: 0, frame(t, dt) {
    v += dt; if (!STILL && !held && v > (way ? 4.6 : HOME) + REST) choose(way ? 0 : 1, false);
    const small = innerWidth < 820, far = small ? NEAR : FAR, out = way ? 0 : ease((v - LIFT) / (AWAY - LIFT)) * (1 - ease((v - EAT - 0.2) / (HOME - EAT - 0.2))), up = way ? 0 : clamp((v - 0.05) / 0.3) * (1 - clamp((v - HOME) / 0.25)), walking = !way && ((v > LIFT && v < AWAY) || (v > EAT && v < HOME));
    const shiver = STILL ? 0 : Math.sin(t * 31) * (walking ? 1.1 : way && v > 1.2 && v < 2.2 ? 1.4 : 0), x = out * far, y = TABLE - 9 - up * 46 - Math.abs(Math.sin(t * 8)) * (walking ? 2.4 : 0); tray.setAttribute('transform', `translate(${n(x)} ${n(y)}) rotate(${n(shiver * 0.5)})`);
    // Whoever carries it stands behind the table, and steps aside with it.
    me.setAttribute('transform', `translate(${n(x)} ${n(TABLE + 62 - (walking && !STILL ? Math.abs(Math.sin(t * 8)) * 5 : 0))})`); limbs.forEach((p, i) => { const s = i ? 1 : -1, sx = x + s * codex.dx, sy = TABLE + 62 + codex.dy, hx = x + s * (up > 0.05 ? 92 : 62), hy = up > 0.05 ? y + 10 : TABLE + 10; p.setAttribute('d', arm(sx, sy, hx, hy, 92, s)); });
    plates.forEach((p, i) => { const k = way ? Math.sin(clamp((v - 0.9 - i * 0.05) / 1.5) * Math.PI) * 0.62 : ease((v - SERVE - i * 0.16) / 0.45) * (1 - ease((v - EAT + 0.5 - i * 0.08) / 0.35)), px = +p.dataset.x; p.setAttribute('transform', `translate(${n(lerp(px < 0 || (!px && way) ? -760 : 760, px, k))} ${n(TABLE - 8 - (1 - k) * 60)})`); p.style.opacity = clamp(k * 4); });
    who.forEach((g, i) => g.setAttribute('transform', `rotate(${n((i ? -1 : 1) * (walking ? 5 : 1.5) + (STILL ? 0 : Math.sin(t * 1.5 + i * 2)))})`));
    dinner.toggleAttribute('data-on', !STILL && v < 1.1); hush.toggleAttribute('data-on', walking || (way === 1 && v > 1.3 && v < 3));
  } });
}
