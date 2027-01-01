// A jar of pickles that won't open. Claude tries, looks, tries, looks, tries. After three times it doesn't go on until midnight, it puts the jar down and asks. One
// more time? Somebody else? You? Whoever takes it knows what was tried, and of course it had been loosened. A try is a round: fix what is confirmed, check again.
import { STILL, clamp, ease, lerp, outExpo, timeline } from '../scene.js';
import { camera, figure, keys, limbs, line, lit, n, put, reach, says, stage, tell } from './stage.js';

const H = 520, T = 400, NAMES = ['One more round', 'Give it to somebody else', 'Take it over', 'Leave it as it is'];
const SAYS = ['<b>Three rounds, and still shut.</b> It stops and asks you.', '<b>One more round.</b> Still shut, and it asks again.', '<b>Codex has it now,</b> with all that was tried.', '<b>It’s yours.</b> Claude is done here, and you go on.', '<b>It stays as it is.</b> What is left stays on the list.'];
const pickle = (x, y, r) => `<path transform="translate(${x} ${y}) rotate(${r})" d="M-9-34q9-12 18 0v68q-9 12-18 0z" fill="#6f9a3c"/><path transform="translate(${x} ${y}) rotate(${r})" d="M-3-22v6M4-6v6M-3 10v6" stroke="#a7c96a" stroke-width="3"/>`;
const JAR = `<path d="M-62-140q-14 8-14 26V-14q0 14 14 14H62q14 0 14-14v-100q0-18-14-26z" fill="#cfe6df" fill-opacity=".86"/>${pickle(-42, -54, 6)}${pickle(-14, -58, -5)}${pickle(16, -52, 4)}${pickle(44, -58, -8)}<path d="M-70-104h140" stroke="#fff" stroke-opacity=".7" stroke-width="5"/><path d="M-52-84H52v42H-52z" fill="#fff6e4"/><text y="-55" text-anchor="middle" font-size="24" font-weight="600" fill="#2b2118">Pickles</text>`;
const LID = '<path d="M-66-168H66v32H-66z" fill="#d8574b"/><path d="M-50-168v32M-30-168v32M-10-168v32M10-168v32M30-168v32M50-168v32" stroke="#b23f35" stroke-width="5"/>';
const shelf = (x) => `<path d="M${x} 170h330v14h-330z" fill="var(--shelf)"/>${[0, 1, 2, 3, 4].map((i) => `<path d="M${x + 24 + i * 60} ${170 - 44 - (i % 3) * 12}h38v${44 + (i % 3) * 12}h-38z" fill="${['#e9a13b', '#8fb7a6', '#c96a5a', '#d9c7a8', '#7f93b5'][i]}"/>`).join('')}`;

export const html = `<div class="jr" data-at="stop">${stage('jr__s', H, `<path d="M-1000 0H1000V${T}H-1000z" fill="var(--wall)"/><g stroke="var(--tile)" stroke-width="4">${Array.from({ length: 5 }, (_, i) => `<path d="M-1000 ${40 + i * 84}H1000"/>`).join('')}${Array.from({ length: 24 }, (_, i) => `<path d="M${-990 + i * 86} 0V${T}"/>`).join('')}</g>${shelf(-960)}${shelf(630)}
    <g transform="translate(-330 40)"><path d="M0 0h230v96H0z" fill="#2d4038" stroke="#a9744a" stroke-width="9"/><g fill="none" stroke="#f6f2e6" stroke-width="7" stroke-linecap="round">${[0, 1, 2, 3].map((i) => `<path class="jr__r"${i < 3 ? ' data-on' : ''} d="${i < 3 ? `M${48 + i * 36} 28q-4 20 2 42` : 'M172 28q-4 20 2 42'}"/>`).join('')}</g></g>
    <g transform="translate(-470 ${T + 70})"><g class="jr-m"><g>${figure('maya', { legs: false })}</g>${limbs('maya', 'jr-ma')}</g></g>
    <g class="jr-c"><g>${figure('claude', { legs: false })}</g></g><g class="jr-x"><g>${figure('codex', { legs: false })}</g></g>
    <g class="jr-j"><g class="jr-pop">${pickle(-20, -150, 10)}${pickle(18, -156, -12)}</g>${JAR}<g class="jr-l">${LID}</g><g class="jr-t"><path d="M40-128l40 26v52H0v-52z" transform="translate(30 6)" fill="#ffd34d"/><text x="70" y="-62" text-anchor="middle" font-size="19" font-weight="600" fill="#2b1f05">Open</text></g></g>
    ${limbs('claude', 'jr-ca')}${limbs('codex', 'jr-xa')}<path d="M-1000 ${T}H1000v20H-1000z" fill="var(--edge)"/><path d="M-1000 ${T + 20}H1000V${H}H-1000z" fill="var(--table)"/>`,
  `${says('Your call.', -130, 206, 'jr-q1')}${says('I loosened it for you.', -130, 206, 'jr-q2')}${says('Pop!', 380, 176, 'jr-q3')}`)}
  ${keys('It stopped. And now?', NAMES, -1)}${line(SAYS)}</div>`;

const TRY = 0.72, STOP = 3 * TRY + 0.15;
const SPOT = { claude: -50, codex: 270, maya: -392 };
export function mount(host) {
  const el = host.querySelector('.jr'), q = (s) => el.querySelector(s), rounds = [...el.querySelectorAll('.jr__r')], jar = q('.jr-j'), lid = q('.jr-l'), pop = q('.jr-pop'), tag = q('.jr-t'), claude = q('.jr-c'), codex = q('.jr-x'), maya = q('.jr-m'), ca = [...q('.jr-ca').children], xa = [...q('.jr-xa').children], ma = [...q('.jr-ma').children], [call, loose, popped] = ['.jr-q1', '.jr-q2', '.jr-q3'].map(q), text = q('.rs-l > span'), buttons = [...el.querySelectorAll('.rs-k button')];
  /** `choice`: -1 while it works or waits, else the key. */
  let t = STILL ? 9 : 0.1, choice = -1, since = 0, held = false, x = SPOT.claude, scene; const look = camera(el);
  const choose = (i) => { choice = i; since = STILL ? 9 : 0; if (STILL) x = [SPOT.claude, SPOT.codex, SPOT.maya, SPOT.claude][i] ?? SPOT.claude; el.dataset.at = ['more', 'give', 'take', 'leave'][i] ?? 'stop'; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, SAYS[i + 1], held); };
  const tugAt = (u) => (u > 0.16 && u < 0.8 ? 1 : 0);
  scene = timeline({ el, frame(now, dt) {
    t += dt; since += dt; if (!held && !STILL) { if (choice < 0 && t > STOP + 1.7) choose(1); else if (choice >= 0 && since > 4.6) { choice = -1; t = 0; x = SPOT.claude; choose(-1); } }
    const working = t < 3 * TRY, more = choice === 0 && since < TRY, u = working ? (t / TRY) % 1 : more ? since / TRY : 1, tug = STILL ? 0 : tugAt(u) * (working || more ? 1 : 0), shake = tug * Math.sin(now * 46) * 5;
    rounds.forEach((r, i) => lit(r, i < 3 ? STILL || choice >= 0 || t > (i + 0.85) * TRY : choice === 0 && since > TRY * 0.85));
    const home = choice === 1 ? SPOT.codex : choice === 2 ? SPOT.maya : SPOT.claude; x = STILL ? home : lerp(x, home, 1 - Math.exp(-dt * 7)); const opened = (choice === 1 || choice === 2) ? clamp((since - 1.05) / 0.4) : 0, lift = Math.abs(home - x) > 4 ? Math.min(46, Math.abs(home - x) * 0.4) : 0;
    put(jar, `translate(${n(x + 60 + shake)} ${n(T - lift - tug * 26)}) rotate(${n(shake * 0.7 + tug * -8)}) scale(.86)`); put(lid, `translate(${n(outExpo(opened) * 96)} ${n(-Math.sin(opened * Math.PI * 0.86) * 120)}) rotate(${n(tug * Math.sin(now * 40) * 2 + opened * 190)} 0 -152)`); lid.style.opacity = opened >= 1 ? 0 : 1; pop.style.opacity = opened > 0 ? 1 : 0; put(pop, `translate(0 ${n(-Math.sin(clamp(opened * 1.2) * Math.PI * 0.75) * 46)})`); tag.style.opacity = choice === 3 ? 1 : 0;
    // Everybody with a hand on it holds it from both sides; the others let their arms hang.
    const cx = -112 + (tug ? shake * 0.5 : 0), cy = T + 36, jx = x + 60, holds = choice < 1; put(claude, `translate(${n(cx)} ${n(cy)}) rotate(${n(tug * 7 + (holds ? 0 : Math.sin(now * 1.6) * 2))})`); const top = T - 131 - tug * 26 - cy;
    ca.forEach((p) => p.parentNode.setAttribute('transform', `translate(${n(cx)} ${n(cy)})`)); if (holds && choice !== 3 && (working || more)) reach(ca, 'claude', [jx - cx - 56, top + 84], [jx - cx - 34, top + 4]); else reach(ca, 'claude', [-46, -20], choice === 1 && since > 0.7 ? [58, -112 + Math.sin(now * 7) * 6] : [48, -44]);
    const far = 452, xx = choice === 1 ? lerp(far + 90, far, ease(since / 0.5)) : far + 90, twist = choice === 1 && since > 0.7 && since < 1.1 ? 1 : 0; put(codex, `translate(${n(xx)} ${n(cy)}) rotate(${n(twist * -7 + Math.sin(now * 1.4) * 1.6)})`); xa.forEach((p) => p.parentNode.setAttribute('transform', `translate(${n(xx)} ${n(cy)})`)); if (choice === 1 && since > 0.55 && !opened) reach(xa, 'codex', [jx - xx + 34, -158], [jx - xx + 60, -62]); else reach(xa, 'codex', [-46, opened ? -96 : -22], [46, opened ? -120 : -22]);
    put(maya, `rotate(${n(Math.sin(now * 1.2) * 1.2)})`); if (choice === 2 && since > 0.5 && !opened) reach(ma, 'maya', [64, -120], [96, -184]); else reach(ma, 'maya', [-38, -70], opened && choice === 2 ? [70, -200] : [42, -72]);
    look(choice === 1 ? (since < 2.5 ? 290 : 130) : choice === 2 ? -250 : -40, dt);
    lit(call, choice < 0 && t > STOP); lit(loose, choice === 1 && since > 1.5); lit(popped, choice === 1 && since > 1.05 && since < 2.4);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; t = 9; choose(i); scene.redraw(); }; }); if (STILL) choose(-1); scene.redraw();
}
