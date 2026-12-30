// A bear with an itch, as wide as the screen, and an agent on a rope with a back scratcher. "Higher. No, left. My other left!" never ends.
// Then you press the spot, and that is that. What itched was a bug; it leaves with its suitcase.
import { TREE_MARKS_URL } from '../../engines/tree-mark.js';
import { cursor, head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, set, timeline } from '../../scenes/scene.js';

/** Where the back begins, seen from the bear's spine outwards. */
const top = (x) => 214 + (Math.abs(x) / 860) ** 2.3 * 330;
const TUFTS = Array.from({ length: 190 }, (_, i) => { const x = (hash(i, 1) * 2 - 1) * 800, y0 = top(x) + 34, y = y0 + hash(i, 2) * (740 - y0); return Math.abs(x) < 70 && y > 520 ? '' : `M${(x - 9).toFixed(0)} ${y.toFixed(0)}l4 10 5-9 4 11 6-10`; }).join('');
const BEAR = `<path d="M-900 760C-900 470-660 268-260 222-170 212-120 206 0 206S170 212 260 222C660 268 900 470 900 760z" fill="var(--fur)"/>
  <path d="M-566 420c-46 90-62 200-58 340M566 420c46 90 62 200 58 340" fill="none" stroke="var(--fur-2)" stroke-width="9" stroke-linecap="round"/><path d="${TUFTS}" fill="none" stroke="var(--fur-2)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <g class="itch__tail"><circle cx="0" cy="606" r="50" fill="var(--fur-2)"/><circle cx="-3" cy="600" r="47" fill="var(--fur-3)"/></g>`;
const FACE = `<g class="itch__f"><g class="itch__e"><circle cx="-98" cy="64" r="43" fill="var(--fur)"/><circle cx="-98" cy="66" r="24" fill="var(--fur-2)"/><circle cx="98" cy="64" r="43" fill="var(--fur)"/><circle cx="98" cy="66" r="24" fill="var(--fur-2)"/></g><path d="M-140 138c0-62 60-96 140-96s140 34 140 96c0 66-58 104-140 104s-140-38-140-104z" fill="var(--fur-3)"/>
  <ellipse cx="0" cy="184" rx="62" ry="45" fill="#f0d3ad"/><path d="M-20 160q20-10 40 0-2 18-20 22-18-4-20-22z" fill="#2a1a14"/>
  <g class="itch__no" fill="none" stroke="#2a1a14" stroke-width="6" stroke-linecap="round"><path d="M-74 108l34 9M74 108l-34 9"/><path d="M-22 206q22-14 44 0"/><circle cx="-54" cy="132" r="5.5" fill="#2a1a14"/><circle cx="54" cy="132" r="5.5" fill="#2a1a14"/></g>
  <g class="itch__yes" fill="none" stroke="#2a1a14" stroke-width="6.5" stroke-linecap="round"><path d="M-72 130q17-19 34 0M38 130q17-19 34 0"/><path d="M-30 196q30 32 60 0z" fill="#7a2233"/><path d="M-13 209q12 26 27 3z" fill="#f08a86" stroke="none"/><path d="M-104 160h0M104 160h0" stroke="#e58a74" stroke-width="26" opacity=".6"/></g></g>`;
/** The agent hangs from its belt at 0,0. The scratcher is its right arm's, and points to +x. */
const AGENT = `<g class="itch__a"><path class="itch__legs" fill="none" stroke="#efe9dc" stroke-width="10" stroke-linecap="round" d="M-8 26l-14 24M8 26l6 26"/><rect x="-21" y="-22" width="42" height="54" rx="17" fill="#efe9dc"/><rect x="-23" y="4" width="46" height="9" rx="4.5" fill="#d2473c"/><path d="M0-78v-12" stroke="#efe9dc" stroke-width="4"/><circle cy="-93" r="5" fill="#efe9dc"/><rect x="-35" y="-80" width="70" height="56" rx="21" fill="#efe9dc"/><rect x="-28" y="-73" width="56" height="42" rx="15" fill="#16181d"/><svg x="-15" y="-67" width="30" height="30" style="color:#fff"><use href="${TREE_MARKS_URL}#codex"/></svg><path d="M-18-10q-16 4-12 16" fill="none" stroke="#efe9dc" stroke-width="10" stroke-linecap="round"/>
  <g class="itch__stick"><path d="M14-6h84" stroke="#c98d4e" stroke-width="8" stroke-linecap="round"/><path d="M96-22c10 0 14 4 14 9M98-13c12 0 16 4 16 9M98-4c12 0 16 4 15 9M96 5c10 0 14 3 13 7" fill="none" stroke="#c98d4e" stroke-width="6" stroke-linecap="round"/><path d="M16-8q14 8 26 2" fill="none" stroke="#efe9dc" stroke-width="10" stroke-linecap="round"/></g></g>`;
const BUG = `<g class="itch__bug" style="opacity:0"><path class="itch__6" d="M-14 6l-6 9M-2 8v9M10 6l6 9" stroke="#1d1a1c" stroke-width="3.5" stroke-linecap="round"/><path d="M20-6l9-9" stroke="#1d1a1c" stroke-width="2.6" stroke-linecap="round"/><circle cx="19" cy="0" r="9" fill="#1d1a1c"/><path d="M-20 7c0-34 36-34 36 0z" fill="#df4a3c"/><path d="M-9-7h0M4-9h0M-2 1h0" stroke="#1d1a1c" stroke-width="7" stroke-linecap="round"/><g transform="translate(-38 5)"><path d="M-5-10c0-7 10-7 10 0" fill="none" stroke="#f1d9a7" stroke-width="3"/><rect x="-13" y="-10" width="26" height="19" rx="4" fill="#5d8fd6"/><path d="M-6-10v19M6-10v19" stroke="#3f6cae" stroke-width="3"/></g></g>`;

export const html = ({ id, more }) => `<div class="itch">${head({ id, more, h2: 'Point at it. It&nbsp;gets&nbsp;fixed.', p: 'Press anything on your running page and say what should change. Your agent goes right&nbsp;there.' })}
  <div class="itch__s"><svg viewBox="-1300 0 2600 760" preserveAspectRatio="xMidYMin slice" aria-hidden="true"><path d="M-1300 640c300-40 700-50 1300-50s1000 10 1300 50v120h-2600z" fill="var(--moss)"/><g class="itch__bear"><g transform="translate(0 -8)">${FACE}</g>${BEAR}</g><path class="itch__rope" fill="none" stroke="#f4e6c8" stroke-width="4" d="M20 214L-50 430"/><g class="itch__dust" stroke="var(--fur-3)" stroke-width="5" stroke-linecap="round" fill="none">${'<path d="M0 0l5 7"/>'.repeat(5)}</g>${BUG}<g class="itch__m" transform="translate(-50 430)">${AGENT}</g></svg>
    <button type="button" class="itch__b" aria-label="Show it where it itches"></button>
    <span class="itch__at" aria-hidden="true"><em>Here</em></span><span class="itch__c" aria-hidden="true">${cursor('ink')}</span><p class="itch__say">Ahhh.</p></div></div>`;

/** [when, what the bear says, where the agent scratches, from the spot]; from `press` on it is the right one. */
const WRONG = [[0, 'Higher.', -70, 120], [1.05, 'No, left.', 60, -84], [2, 'My other left!', 150, 40]], T = { move: 2.7, press: 3.3, there: 3.75, bug: 5, end: 8.4 }, ITCH = [[-108, 392], [226, 470], [92, 350], [-250, 500]], n = (v) => v.toFixed(1);
export function mount(el) {
  const q = (s) => el.querySelector(s), stage = q('.itch__s'), bear = q('.itch__bear'), face = q('.itch__f'), ears = q('.itch__e'), no = q('.itch__no'), yes = q('.itch__yes'), tail = q('.itch__tail'), rope = q('.itch__rope'), man = q('.itch__m'), stick = q('.itch__stick'), legs = q('.itch__legs'), bug = q('.itch__bug'), feet = q('.itch__6'), dust = q('.itch__dust'), back = q('.itch__b'), mark = q('.itch__at'), mouse = q('.itch__c'), say = q('.itch__say');
  // Read once and again after a resize: asking for it in every frame would make the browser lay the page out each time.
  let wide = innerWidth; addEventListener('resize', () => { wide = innerWidth; });
  let began = -0.75, /* the first scratch is already on its way */ turn = 0, spot = ITCH[0], pos = null, vx = 0, mine = false, scene;
  const scale = () => (wide < 700 ? 0.8 : 1), small = () => wide < 700, next = () => { turn++; const [x, y] = ITCH[turn % ITCH.length]; spot = small() ? [clamp(x, -130, 140), y] : [x, y]; };
  function frame(t, dt) {
    const z = scale();
    let u = STILL ? T.there + 1.6 : t - began; if (!STILL && u > T.end) { began = t; u = 0; mine = false; next(); }
    const right = u > T.press, [sx, sy] = spot, wrong = WRONG.findLast(([a]) => u >= a) || WRONG[0], aim = right ? spot : [sx + wrong[2] * (small() ? 0.55 : 1), sy + wrong[3]], side = aim[0] > 0 ? 1 : -1;
    const goal = [aim[0] - side * 108, aim[1] + 8]; if (!pos || STILL) pos = [...goal]; const was = pos[0], f = 1 - Math.exp(-dt * (right ? 9 : 6)); pos = pos.map((v, i) => lerp(v, goal[i], f)); if (dt) vx = lerp(vx, (pos[0] - was) / dt, 0.2);
    const near = Math.hypot(pos[0] - goal[0], pos[1] - goal[1]) < 30, bliss = right ? ease((u - T.there) / 0.4) * (1 - ease((u - T.end + 0.5) / 0.4)) : 0, rub = near && !STILL ? Math.sin(t * 24) : 0, swing = clamp(vx * -0.03, -24, 24), hook = [pos[0] * 0.55, top(pos[0] * 0.55) + 2];
    const flip = STILL || !man.dataset.side || Math.abs(pos[0] - goal[0]) < 60 ? side : +man.dataset.side; man.dataset.side = flip;
    man.setAttribute('transform', `translate(${n(pos[0])} ${n(pos[1])}) rotate(${n(swing)}) scale(${flip} 1)`); stick.setAttribute('transform', `rotate(${n(rub * 7)})`); legs.setAttribute('d', `M-8 26l${n(-14 + swing * 0.4)} ${n(24 - rub * 2)}M8 26l${n(6 + swing * 0.4)} ${n(26 + rub * 2)}`);
    rope.setAttribute('d', `M${n(hook[0])} ${n(hook[1])}L${n(pos[0])} ${n(pos[1] + 6)}`);
    bear.setAttribute('transform', `translate(0 ${n(bliss * 8 + rub * bliss * 1.2)})`); face.setAttribute('transform', `rotate(${n(lerp(right ? 0 : Math.sin(t * 2.4) * 2, -7 + Math.sin(t * 3) * 2.5, bliss))} 0 200)`); ears.setAttribute('transform', `translate(0 ${n(bliss * 14)})`);
    no.style.opacity = 1 - bliss; yes.style.opacity = bliss; tail.setAttribute('transform', `rotate(${n(Math.sin(t * 13) * 9 * bliss)} 0 660)`);
    // Fur flies where it is scratched; the bug walks out from under it.
    const flies = near && !STILL; if (dust.style.display !== (flies ? '' : 'none')) dust.style.display = flies ? '' : 'none';
    if (flies) [...dust.children].forEach((h, i) => { const p = (t * 1.7 + i * 0.2) % 1, a = hash(i, Math.floor(t * 1.7 + i * 0.2)) * 6.3; h.setAttribute('transform', `translate(${n(aim[0] + Math.cos(a) * (10 + p * 46))} ${n(aim[1] + Math.sin(a) * (8 + p * 30) + p * p * 30)})`); h.style.opacity = n(1 - p); });
    const w = u - T.bug, out = clamp(w / 3), bx = sx + side * (24 + out * 230), by = Math.max(sy + 14, top(bx) + 14); bug.style.opacity = right ? ease(w / 0.25) * (1 - ease((w - 2.7) / 0.3)) : 0; bug.setAttribute('transform', `translate(${n(bx)} ${n(by - Math.abs(Math.sin(w * 9)) * 3 - (1 - ease(w / 0.4)) * -12)}) scale(${side} 1)`); feet.setAttribute('transform', `skewX(${n(Math.sin(w * 26) * 16)})`);
    const words = !right ? wrong[1] : u < T.there + 0.15 ? 'There!' : 'Ahhh.'; set(say, words);
    // Your pointer comes when nobody can stand it any longer, unless you were faster.
    const come = ease((u - T.move) / (T.press - T.move)), shown = !mine && u > T.move && u < T.press + 1.1; mouse.style.opacity = shown ? 1 : 0; mouse.style.transform = `translate(${n(lerp(sx + 260, sx + 4, come) * z)}px, ${n(lerp(620, sy + 2, come) * z)}px) scale(${u > T.press && u < T.press + 0.14 ? 0.8 : 1})`;
    mark.style.opacity = right ? 1 - ease((u - T.end + 0.6) / 0.4) : 0; mark.style.transform = `translate(calc(-50% + ${n(sx * z)}px), calc(-50% + ${n(sy * z)}px)) scale(${n(lerp(1.3, 1, ease((u - T.press) / 0.2)))})`;
  }
  scene = timeline({ el: stage, frame });
  back.onclick = (e) => {
    const r = stage.getBoundingClientRect(), z = scale(); if (e.detail) { const x = (e.clientX - r.left - r.width / 2) / z; spot = [x, clamp((e.clientY - r.top) / z, top(x) + 40, r.height / z - 70)]; } else next(); // a key has no place of its own
    mine = true; began = scene.t - T.press - 0.01; scene.redraw();
  };
}
