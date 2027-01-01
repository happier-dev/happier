// A child with a crayon in front of the living room wall. The wall is main: it belongs to everybody. At the last moment a sheet of paper slides in between,
// and the dinosaur is drawn on that: the branch. Press the other key and it is on the wall, for everybody. That is possible, too, if you want it.
// Truth: plugins/scm-git runStackedPullRequestAction.ts and defaultBranchPullRequestPolicy.ts; SourceControlPullRequestSection.tsx ("Create branch & open PR").
import { STILL, clamp, ease, lerp, outExpo, press, timeline } from '../scene.js';
import { arm, arms, at, figure, keys, line, n, says, stage, tell } from './parts.js';

const H = 560, UP = 56, F = 474, kid = arms('jules'), helper = arms('opencode'), KID = [-92, F, 0.8], SHEET = [128, 296];
/** The dinosaur in one line, as a child draws it: tail, back with spikes, head, belly, two legs. */
const DINO = [[-116, 34], [-92, 8], [-66, -8], [-60, -30], [-46, -16], [-34, -40], [-20, -22], [-4, -46], [8, -26], [26, -48], [32, -30], [42, -62], [58, -84], [86, -86], [104, -70], [98, -56], [72, -52], [64, -34], [62, -8], [54, 14], [56, 56], [36, 57], [32, 26], [2, 30], [2, 62], [-20, 62], [-24, 28], [-58, 26], [-88, 32], [-116, 34]];
const far = DINO.map((p, i) => (i ? Math.hypot(p[0] - DINO[i - 1][0], p[1] - DINO[i - 1][1]) : 0)).map(((sum) => (d) => (sum += d))(0)), LEN = far.at(-1);
/** Where the crayon is after `k` of the line. */
const tip = (k) => { const d = clamp(k) * LEN, i = Math.max(1, far.findIndex((f) => f >= d)), q = (d - far[i - 1]) / (far[i] - far[i - 1]); return [lerp(DINO[i - 1][0], DINO[i][0], q), lerp(DINO[i - 1][1], DINO[i][1], q)]; };
const dino = `<path class="gz-line" pathLength="1" d="M${DINO.map((p) => p.join(' ')).join('L')}" fill="none" stroke="#e0524a" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="1"/><g class="gz-eye"><circle cx="82" cy="-70" r="4.500" fill="#e0524a"/><path d="M88-60q-8 6-16 0" stroke="#e0524a" stroke-width="4" fill="none" stroke-linecap="round"/></g>`;

const BRANCH = '<b>On a branch.</b> The wall stays clean until everybody has looked at it and said yes.', MAIN = '<b>Straight onto main.</b> There it is, for everybody. You can do that, if it’s what you want.';
export const html = `<div class="gz" data-way="branch">${stage('gz__s', H - UP, `<g transform="translate(0 -${UP})"><path d="M-1000 0h2000v${F}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F - 26}h2000v26h-2000z" fill="var(--skirt)"/><path d="M-1000 ${F}h2000v${H - F}h-2000z" fill="var(--floor)"/><ellipse cx="60" cy="${F + 42}" rx="430" ry="30" fill="var(--rug)"/>
    <g transform="translate(-590 ${F})"><path d="M-190-150q0-30 30-30h320q30 0 30 30v120h-380z" fill="#3f8f86"/><path d="M-216-96q0-26 26-26t26 26v40h328v-40q0-26 26-26t26 26v82h-432z" fill="#4fa79c"/><path d="M-190-14v22M190-14v22" stroke="#7a4c2c" stroke-width="12"/><g transform="translate(-70 -84)"><path d="M-52 26q-6-46 44-46 30 0 38 18 24-4 26 14 0 14-20 14z" fill="#e0a45c"/><path d="M20-2l4-16 10 10 10-6 0 18" fill="#e0a45c"/><path d="M-40 26q24-18 60 0" stroke="#b97a34" stroke-width="5" fill="none" stroke-linecap="round"/></g></g>
    <g transform="translate(-590 130)"><path d="M-96-62h192V62H-96z" fill="#8a5a34"/><path d="M-84-50H84V50H-84z" fill="#a9d6e6"/><path d="M-84 50V20q40-34 76-6t92-14v50z" fill="#6fae74"/></g><g transform="translate(620 ${F})"><path d="M0 0v-300M-40 0h80" stroke="#8a7f70" stroke-width="9" stroke-linecap="round"/><path d="M-76-262l28-90h96l28 90z" fill="#f2c75c"/></g>
    <g class="gz-onwall" transform="translate(${SHEET.join(' ')})">${dino}</g><g class="gz-help"><g>${figure('opencode')}</g></g><g class="gz-sheet"><path d="M-156-120h312v240h-312z" fill="#000" opacity=".16" transform="translate(5 7)"/><path d="M-156-120h312v240h-312z" fill="#fffdf6"/>${dino}</g><g class="gz-hold" fill="none" stroke="${helper.sleeve}" stroke-width="${helper.w * 1.15}" stroke-linecap="round"><path/><path/></g>
    <g transform="translate(${KID[0]} ${KID[1]}) scale(${KID[2]})">${figure('jules')}</g><path class="gz-arm" fill="none" stroke="${kid.sleeve}" stroke-width="${kid.w * KID[2]}" stroke-linecap="round"/><path fill="none" stroke="${kid.sleeve}" stroke-width="${kid.w * KID[2]}" stroke-linecap="round" d="${arm(KID[0] - 22, KID[1] - 104, KID[0] - 34, KID[1] - 44, 66, -1)}"/><g class="gz-pen"><path d="M-5 4l5-14 5 14v36h-10z" fill="#e0524a"/><path d="M-5 14h10v16h-10z" fill="#fffaf0"/><circle cy="34" r="8" fill="${kid.hand}"/></g></g>`,
  `<p class="gz__t" ${at(-246, 128 - UP)}>main</p><p class="gz__t gz__b" ${at(0, 0)}>winter-sale</p>${says('A dinosaur!', -112, 262 - UP, 'gz__kid')}${says('That’s everybody’s wall.', 340, 268 - UP, 'gz__oh')}`)}
  ${keys('Where the commits go', ['On a branch', 'Straight onto main'], 0)}${line([BRANCH, MAIN])}</div>`;

const DRAW = 0.75, LONG = 2.1, REST = 2.9;
export function mount(host) {
  const $ = (q) => host.querySelector(q), el = $('.gz'), wall = $('.gz-onwall'), sheet = $('.gz-sheet'), help = $('.gz-help'), hold = [...el.querySelectorAll('.gz-hold path')], limb = $('.gz-arm'), pen = $('.gz-pen'), tag = $('.gz__b'), kidSays = $('.gz__kid'), oh = $('.gz__oh'), text = $('.gi-l > span'), buttons = [...el.querySelectorAll('.gi-k button')], lines = [...el.querySelectorAll('.gz-line')], eyes = [...el.querySelectorAll('.gz-eye')];
  let way = 0, v = STILL ? 9 : 0.1, held = false; const choose = (i, by) => { way = i; v = STILL ? 9 : 0; held ||= by; press(buttons, i); el.dataset.way = i ? 'main' : 'branch'; tell(text, i ? MAIN : BRANCH, held); };
  buttons.forEach((b, i) => { b.onclick = () => { choose(i, true); scene.redraw(); }; });
  const scene = timeline({ el, still: 0, frame(t, dt) {
    v += dt; if (!STILL && !held && v > DRAW + LONG + REST) choose(way ? 0 : 1, false);
    const small = innerWidth < 820, k = clamp((v - DRAW) / LONG), drawn = v > DRAW + LONG, [px, py] = tip(k), reach = ease((v - 0.1) / 0.5), away = drawn ? ease((v - DRAW - LONG - 0.1) / 0.5) : 0;
    // The sheet comes from the right, just before the crayon touches the wall.
    const inn = way ? 0 : outExpo((v - 0.3) / 0.42), sx = lerp(760, SHEET[0], inn), hx = way ? (small ? 296 : 330) : sx + (small ? 176 : 214), hop = !STILL && inn < 1 && !way ? Math.abs(Math.sin(t * 12)) * 7 : 0;
    sheet.setAttribute('transform', `translate(${n(sx)} ${SHEET[1]})`); sheet.style.opacity = way ? 0 : 1; wall.style.opacity = way ? 1 : 0; lines.forEach((p) => p.setAttribute('stroke-dashoffset', n((1 - k) * 100) / 100)); eyes.forEach((e) => { e.style.opacity = drawn ? 1 : 0; });
    help.setAttribute('transform', `translate(${n(hx)} ${n(F + 8 - hop)}) scale(1.16)`); const top = F + 8 - hop + helper.dy * 1.16;
    hold.forEach((p, i) => { const s = i ? 1 : -1, x = hx + s * helper.dx * 1.16; p.setAttribute('d', way ? arm(x, top, hx + s * 26, F - 116, 84, s) : arm(x, top, sx + 152, 292 + i * 66, 96, s)); });
    const cx = SHEET[0] + px, cy = SHEET[1] + py, tx = lerp(KID[0] + 60, cx, reach), ty = lerp(KID[1] - 130, cy, reach), x = lerp(tx, KID[0] + 74, away), y = lerp(ty, KID[1] - 214, away); pen.setAttribute('transform', `translate(${n(x)} ${n(y + 10)}) rotate(${n(lerp(-28, 16, away))})`); limb.setAttribute('d', arm(KID[0] + 22, KID[1] - 104, x - lerp(16, -8, away), y + 42, 118, 1));
    tag.style.setProperty('--x', n(sx - 140)); tag.style.setProperty('--y', SHEET[1] - 98 - UP); tag.style.opacity = way ? 0 : clamp(inn * 2 - 1); kidSays.toggleAttribute('data-on', drawn && v < DRAW + LONG + 2.2 && !STILL); oh.toggleAttribute('data-on', way === 1 && drawn);
  } });
}
