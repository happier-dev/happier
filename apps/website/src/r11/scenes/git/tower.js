// The tower of wooden blocks at the end of the evening: somebody pulls one out, nobody breathes, and it holds. Every table knows that sweat, and so does
// everybody who has typed a Git command they weren't sure of. Here the block goes back in, too: a commit is undone, a merge is put back.
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { arm, arms, figure, keys, line, n, says, stage, stand, tell } from './parts.js';

const H = 560, TABLE = 470, LAYERS = 11, TALL = 27, WOOD = ['#e2b06b', '#d79f58', '#ecc07f', '#cf9450'];
const end = (x, y, i) => `<rect x="${x}" y="${y}" width="58" height="${TALL - 1.5}" rx="3" fill="${WOOD[i % 4]}"/><path d="M${x + 14} ${y + 13}q15-9 30 0-15 9-30 0z" fill="none" stroke="#a8733a" stroke-opacity=".5" stroke-width="1.6"/>`;
const side = (y, i) => `<rect x="-90" y="${y}" width="180" height="${TALL - 1.5}" rx="3" fill="${WOOD[i % 4]}"/><path d="M-80 ${y + 9}h70M4 ${y + 16}h74" stroke="#a8733a" stroke-opacity=".45" stroke-width="1.6"/>`;
/** Which block is pulled in which round: [the layer from below, its place in it, what is written on it]. */
const PULLS = [[6, 2, 'merge'], [4, 0, 'rebase'], [2, 2, 'commit']];
const top = (k) => TABLE - (k + 1) * TALL;
const TOWER = Array.from({ length: LAYERS }, (_, k) => `<g class="tw-l">${k % 2 ? side(top(k), k) : [0, 1, 2].map((p) => `<g data-b="${k}-${p}"${k === PULLS[0][0] && p === PULLS[0][1] ? ' style="opacity:0"' : ''}>${end(-90 + p * 61, top(k), k + p)}</g>`).join('')}</g>`).join('');
const CROWD = [['codex', -330, 1], ['maya', -450, 0.86], ['antigravity', -590, 1], ['jonas', -720, 0.86], ['opencode', -850, 1], ['priya', -975, 0.86], ['ana', 450, 0.86], ['cursor', 590, 1], ['ben', 720, 0.86], ['copilot', 850, 1], ['sam', 975, 0.86]];
const claude = arms('claude'), OUTX = 182, OUTY = top(PULLS[0][0]) + 21, ARM = arm(318 - claude.dx, TABLE + 40 + claude.dy, OUTX + 34, OUTY + 2, 150, -1);

const OUT = '<b>And breathe.</b> If a step could cost you work, Happier stops and asks before it does anything.', BACK = '<b>Back as it was.</b> You undo a commit, put a merge back, or take out what you had kept aside.';
export const html = `<div class="gw" data-out>${stage('gw__s', H, `<rect x="-1000" y="${TABLE - 150}" width="2000" height="150" fill="var(--wall)"/>${CROWD.map(([who, x, k]) => `<g transform="translate(${x} ${TABLE + 46}) scale(${k})"><g class="gw-p">${stand(who, { legs: false })}</g></g>`).join('')}
    <g transform="translate(318 ${TABLE + 40})"><g class="gw-c">${figure('claude', { legs: false })}</g></g>
    <path d="M-1000 ${TABLE}h2000v90h-2000z" fill="var(--table)"/><path d="M-1000 ${TABLE}h2000v11h-2000z" fill="var(--edge)"/><g fill="var(--edge)"><path d="M-1000 ${TABLE + 42}h700v3h-700zM-140 ${TABLE + 60}h620v3h-620zM560 ${TABLE + 34}h440v3h-440z"/></g>
    <g class="gw-t">${TOWER}</g><g class="gw-b" transform="translate(${OUTX} ${OUTY}) rotate(5)"><rect x="-29" y="-13" width="58" height="26" rx="3" fill="#ffd34d"/></g>
    <path class="gw-a" d="${ARM}" fill="none" stroke="${claude.sleeve}" stroke-width="${claude.w}" stroke-linecap="round"/><circle class="gw-h" cx="${OUTX + 34}" cy="${OUTY + 2}" r="9" fill="${claude.hand}"/>`,
  `<p class="gw__w" style="--x:${OUTX};--y:${OUTY}" aria-hidden="true">merge</p>${says('Nobody move.', -470, 214)}`)}
  ${keys('The tower', ['Pull one out', 'Put it back'], 0)}${line([OUT, BACK])}</div>`;

const HOLD = 2.6;
export function mount(host) {
  const el = host.querySelector('.gw'), tower = el.querySelector('.gw-t'), layers = [...el.querySelectorAll('.tw-l')], block = el.querySelector('.gw-b'), word = el.querySelector('.gw__w'), limb = el.querySelector('.gw-a'), hand = el.querySelector('.gw-h'), folk = [...el.querySelectorAll('.gw-p')], me = el.querySelector('.gw-c'), hush = el.querySelector('.gi-q'), text = el.querySelector('.gi-l > span'), [out, back] = el.querySelectorAll('.gi-k button'), stageEl = el.querySelector('.gw__s');
  let round = 0, k = STILL ? 1 : 0, want = 1, since = 0, held = false, jolt = 0;
  const place = () => { const [l, p] = PULLS[round]; return [-90 + p * 61 + 29, top(l) + 13, p ? 1 : -1]; };
  const show = () => { el.querySelectorAll('[data-b]').forEach((g) => { g.style.opacity = g.dataset.b === PULLS[round].slice(0, 2).join('-') ? 0 : 1; }); word.textContent = PULLS[round][2]; };
  const go = (w) => { if (want === w) return; want = w; since = 0; jolt = 1; out.setAttribute('aria-pressed', String(w === 1)); back.setAttribute('aria-pressed', String(w === 0)); tell(text, w ? OUT : BACK, held); };
  out.onclick = () => { held = true; if (want === 1 && !STILL) { round = (round + 1) % PULLS.length; k = 0; show(); jolt = 1; since = 0; } go(1); if (STILL) { k = 1; scene.redraw(); } }; back.onclick = () => { held = true; go(0); if (STILL) { k = 0; scene.redraw(); } };
  show();
  const scene = timeline({ el, still: 0, frame(t, dt) {
    since += dt; k = STILL ? want : clamp(k + (want ? dt : -dt) / 0.75); jolt = Math.max(0, jolt - dt * 0.42);
    if (!held && !STILL && since > HOLD + (want ? 0.75 : 0)) { if (want) go(0); else { round = (round + 1) % PULLS.length; show(); go(1); } }
    // It leans towards the hole, a little more with every storey.
    const [bx, by, d] = place(), pulled = ease(k), sway = STILL ? 0.5 : (Math.sin(t * 5.2) * (0.35 + jolt * 2.6) + d * pulled * 0.9), from = PULLS[round][0];
    layers.forEach((g, i) => { const over = Math.max(0, i - from) / LAYERS; g.setAttribute('transform', `translate(${n(sway * over * 11 + sway * i * 0.14)} 0) rotate(${n(sway * over * 0.9)} 0 ${top(from)})`); });
    const x = lerp(bx, 158 * (d > 0 ? 1 : -1) + (d > 0 ? 24 : -20), pulled) + sway * 0.6, y = by - Math.sin(pulled * Math.PI) * 6 + pulled * 8; block.setAttribute('transform', `translate(${n(x)} ${n(y)}) rotate(${n(pulled * d * 5)})`);
    word.style.setProperty('--x', n(x)); word.style.setProperty('--y', n(y));
    const hx = x + (d > 0 ? 34 : -34), hy = y + 2; limb.setAttribute('d', arm(318 - claude.dx, TABLE + 40 + claude.dy, hx, hy, 150, d > 0 ? -1 : 1)); hand.setAttribute('cx', n(hx)); hand.setAttribute('cy', n(hy));
    // Nobody breathes while it is on its way; then everybody does.
    const tense = clamp(jolt * 1.6), still = STILL ? 0 : 1; folk.forEach((g, i) => { const lean = (CROWD[i][1] < 0 ? 1 : -1) * tense * 7; g.setAttribute('transform', `translate(0 ${n(-Math.abs(Math.sin(t * (tense > 0.5 ? 0 : 3) + i)) * 3 * still + tense * 4)}) rotate(${n(lean + Math.sin(t * 1.2 + hash(i) * 6) * 1.4 * (1 - tense) * still)})`); }); me.setAttribute('transform', `rotate(${n(-4 + Math.sin(t * 2) * still)})`);
    hush.toggleAttribute('data-on', STILL ? want === 1 : tense > 0.35 && want === 1); stageEl.dataset.k = pulled > 0.5 ? 'out' : 'in';
  } });
}
