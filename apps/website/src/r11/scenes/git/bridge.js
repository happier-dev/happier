// Two towns built the same bridge, each from its own bank, and in the middle the halves don't meet. An agent fits the piece between them so that both can
// stay. The barriers stay down until you lift them: a merge that stopped on a conflict commits nothing before you continue, and you can put it all back.
import { STILL, clamp, ease, lerp, outExpo, timeline } from '../scene.js';
import { figure, line, n, pass, says, stage, tell } from './parts.js';

const H = 560, LEFT = 300, RIGHT = 246, GAP = 92, WATER = 452;
const pillars = (xs, y, c) => xs.map((x) => `<path d="M${x - 15} ${y + 16}h30l8 ${WATER - y}h-46z" fill="${c}"/>`).join('');
const rail = (x0, x1, y, c) => `<path d="M${x0} ${y - 30}H${x1}${Array.from({ length: Math.floor((x1 - x0) / 38) + 1 }, (_, i) => `M${x0 + i * 38} ${y - 32}v32`).join('')}" stroke="${c}" stroke-width="5" fill="none"/>`;
const half = (s, y, road, stone) => { const a = s < 0 ? -1000 : GAP, b = s < 0 ? -GAP : 1000; return `${pillars(s < 0 ? [-900, -680, -460, -240] : [240, 460, 680, 900], y, stone)}<path d="M${a} ${y}H${b}v20H${a}z" fill="${road}"/><path d="M${a} ${y + 20}H${b}v8H${a}z" fill="#000" opacity=".18"/>${rail(a, b, y, road)}`; };
const car = (c) => `<path d="M-44-12h88q8 0 8-10 0-14-16-16l-12-1-12-20h-36l-14 20q-14 1-14 15 0 12 8 12z" fill="${c}"/><path d="M-22-39l9-15h12v15zM6-39v-15h8l9 15z" fill="#d8eef6"/><circle cx="-24" cy="-10" r="11" fill="#22252e"/><circle cx="26" cy="-10" r="11" fill="#22252e"/><circle cx="-24" cy="-10" r="4" fill="#cfd5dd"/><circle cx="26" cy="-10" r="4" fill="#cfd5dd"/>`;
const bar = (s, y) => `<g transform="translate(${s * (GAP + 86)} ${y})"><path d="M-8-58h16V0h-16z" fill="#3b3f4c"/><g class="gd-bar" data-s="${s}"><path d="M0-50h${-s * 96}" stroke="#fffaf0" stroke-width="12" stroke-linecap="round"/><path d="M${-s * 14}-50h${-s * 18}M${-s * 50}-50h${-s * 18}" stroke="#d8443a" stroke-width="12"/></g></g>`;
const boat = '<path d="M-60 0h120q-8 26-28 26h-64q-20 0-28-26z" fill="#fffaf0"/><path d="M-36 0v-22h44V0z" fill="#d8443a"/>';

const STOP = '<b>Both changed the same line, and they don’t meet.</b> The merge stopped. Nothing is committed.', FIT = '<b>Now both fit.</b> Look at what the agent did. Nothing is committed until you continue.', OPEN = '<b>You said go, so now it’s a commit.</b> Both sides are in it.';
export const html = `<div class="gd" data-at="fits">${stage('gd__s', H, `<path d="M-1000 ${WATER - 130}q300-90 640-40t700-30 660 20v240h-2000z" fill="var(--hill)"/><path d="M-1000 ${WATER}h2000v${H - WATER}h-2000z" fill="var(--water)"/><path d="M-720 ${WATER + 34}h120M-180 ${WATER + 62}h150M260 ${WATER + 30}h110M620 ${WATER + 66}h160" stroke="var(--glint)" stroke-width="5" stroke-linecap="round"/><g class="gd-boat" transform="translate(-420 ${WATER + 20})">${boat}</g>
    <g class="gd-l">${half(-1, LEFT, '#4f7fd6', '#7d95c4')}${bar(-1, LEFT)}</g><g class="gd-r">${half(1, RIGHT, '#e58b4a', '#cf9a74')}${bar(1, RIGHT)}</g>
    <g class="gd-fit"><path d="M${-GAP - 6} ${LEFT}L${GAP + 6} ${RIGHT}v20L${-GAP - 6} ${LEFT + 20}z" fill="#8f86d8"/><path d="M${-GAP} ${LEFT - 30}L${GAP} ${RIGHT - 30}M${-GAP + 30} ${LEFT - 40}v32M0 ${(LEFT + RIGHT) / 2 - 31}v32M${GAP - 30} ${RIGHT - 22}v32" stroke="#8f86d8" stroke-width="5"/></g>
    <g class="gd-rope" transform="translate(0 ${(LEFT + RIGHT) / 2})"><path d="M0-500V-34" stroke="var(--rope)" stroke-width="4"/><g transform="translate(0 6) scale(.62)">${figure('claude')}</g></g>
    ${[['#d8443a', -256], ['#f2c14e', -372], ['#2f8f83', 256], ['#8d6bd1', 372]].map(([c, x]) => `<g class="gd-car" data-x="${x}" transform="translate(${x} ${x < 0 ? LEFT : RIGHT}) scale(${-Math.sign(x)} 1)">${car(c)}</g>`).join('')}`,
  `${says('Mine’s the right height.', -300, 196)}${says('No, mine is.', 200, 148, 'gd__b')}`)}
  <div class="gi-k" role="group" aria-label="What to do about the conflict"><button type="button" data-ask>Ask the agent to resolve</button><button type="button" data-go>Continue merge</button><button type="button" data-abort>Put everything back</button></div>${line([FIT, STOP, OPEN])}</div>`;

export function mount(host) {
  const el = host.querySelector('.gd'), fit = el.querySelector('.gd-fit'), rope = el.querySelector('.gd-rope'), bars = [...el.querySelectorAll('.gd-bar')], cars = [...el.querySelectorAll('.gd-car')], boat_ = el.querySelector('.gd-boat'), sides = [el.querySelector('.gd-l'), el.querySelector('.gd-r')], quips = [...el.querySelectorAll('.gi-q')], text = el.querySelector('.gi-l > span'), [ask, go, abort] = el.querySelectorAll('.gi-k button');
  let at = '', since = 0, held = false, down = STILL ? 1 : 0, lift = 0, drive = 0;
  const put = (a) => { at = a; since = 0; el.dataset.at = a; ask.disabled = a !== 'stopped'; go.disabled = a !== 'fits'; abort.disabled = a === 'stopped'; tell(text, { stopped: STOP, fits: FIT, open: OPEN }[a], held); if (a === 'stopped') { drive = 0; } if (STILL) { down = a === 'stopped' ? 0 : 1; lift = a === 'open' ? 1 : 0; drive = a === 'open' ? 1 : 0; scene?.redraw(); } };
  let scene; ask.onclick = () => { held = true; put('fits'); pass(ask, go); }; go.onclick = () => { held = true; put('open'); pass(go, abort); }; abort.onclick = () => { held = true; put('stopped'); pass(abort, ask); };
  put(STILL ? 'fits' : 'stopped');
  scene = timeline({ el, still: 0, frame(t, dt) {
    since += dt; if (!held && !STILL) { if (at === 'stopped' && since > 2.4) put('fits'); else if (at === 'fits' && since > 3) put('open'); else if (at === 'open' && since > 4.6) put('stopped'); }
    if (!STILL) { down = clamp(down + (at === 'stopped' ? -dt / 0.3 : dt / 0.8)); lift = clamp(lift + (at === 'open' ? dt : -dt) / 0.45); if (at === 'open') drive += dt; }
    const grow = STILL || at !== 'stopped' ? 1 : outExpo((since + 0.15) / 0.7); sides.forEach((g, i) => g.setAttribute('transform', `translate(${n((i ? 1 : -1) * (1 - grow) * 210)} 0)`));
    const k = ease(down), hang = -(1 - k) * 420; fit.setAttribute('transform', `translate(0 ${n(hang)}) rotate(${n((1 - k) * Math.sin(t * 2) * 5)} 0 200)`); fit.style.opacity = down > 0.01 ? 1 : 0; rope.setAttribute('transform', `translate(0 ${n((LEFT + RIGHT) / 2 + hang - (at === 'open' ? ease(since / 0.8) * 420 : 0))})`); rope.style.opacity = down > 0.01 ? 1 : 0;
    bars.forEach((b) => b.setAttribute('transform', `rotate(${n(ease(lift) * 78 * -b.dataset.s * -1)} 0 -50)`));
    // They wait nose to tail, and then they cross both ways.
    cars.forEach((c, i) => { const x0 = +c.dataset.x, s = Math.sign(x0), gone = Math.max(0, drive - 0.25 - (i % 2) * 0.35) * 330, x = x0 - s * gone * (STILL ? 0 : 1), y = x < -GAP ? LEFT : x > GAP ? RIGHT : lerp(LEFT, RIGHT, (x + GAP) / (2 * GAP)), tilt = Math.abs(x) < GAP ? -16.4 : 0, idle = !gone && !STILL ? Math.sin(t * 24 + i) * 0.7 : 0; c.setAttribute('transform', `translate(${n(x + (1 - grow) * s * 210)} ${n(y + idle)}) rotate(${n(tilt)}) scale(${-s} 1)`); });
    boat_.setAttribute('transform', `translate(${n(((t * 26 + 400) % 2300) - 1150)} ${n(WATER + 22 + Math.sin(t * 1.6) * 3)})`); quips[0].toggleAttribute('data-on', at === 'stopped' && (STILL || since > 0.55)); quips[1].toggleAttribute('data-on', at === 'stopped' && (STILL || since > 1.15));
  } });
}
