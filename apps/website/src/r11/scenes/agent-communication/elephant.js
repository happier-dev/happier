// The oldest story about not asking each other: everybody stands too close, holds one piece and is quite sure. "A rope!" "A wall!" "A tree!" Then they ask, the
// light goes on, and one of them has the only question that is yours.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from './parts.js';

const H = 650, F = 596;
const WHO = [['codex', -590, '<i>It’s a </i>rope!', -590, 402], ['claude', -372, '<i>It’s a </i>tree!', -400, 396], ['antigravity', -20, '<i>It’s a </i>wall!', -20, 396], ['opencode', 640, '<i>It’s a </i>hose!', 610, 398]];
/** Where each one's lamp shines, and how far. */
const LAMPS = [[-560, 470, 118], [-330, 480, 125], [30, 430, 128], [590, 470, 122]];
const SKIN = 'var(--skin)', DARK = 'var(--fold)', leg = (x, w, c) => `<path d="M${x} 330v${F - 342}q0 12 12 12h${w - 24}q12 0 12-12v-${F - 342}z" fill="${c}"/>`, nails = (x, w) => [0.2, 0.5, 0.8].map((k) => `<path d="M${n(x + w * k - 9)} ${F}q0-15 9-15t9 15z" fill="#e8dfd6"/>`).join('');
const ELEPHANT = `${leg(-252, 104, DARK)}${leg(172, 100, DARK)}<path class="el-tail" d="M-470 250Q-560 300-556 452" fill="none" stroke="${SKIN}" stroke-width="17" stroke-linecap="round"/><path d="M-556 440q-22 36-6 62q24-22 6-62z" fill="#3c3a49"/>
  <path d="M-486 330C-500 130-330 62-90 62C120 62 330 96 356 240C370 400 250 452 20 456C-240 460-470 470-486 330z" fill="${SKIN}"/>${leg(-420, 122, SKIN)}${nails(-420, 122)}${leg(230, 118, SKIN)}${nails(230, 118)}<path d="M-330 400q14 34 2 70M260 420q-12 26-2 52" fill="none" stroke="${DARK}" stroke-width="6" stroke-linecap="round"/>
  <g class="el-head"><path class="el-trunk" fill="none" stroke="${SKIN}" stroke-width="66" stroke-linecap="round"/><path class="el-tip" fill="none" stroke="${SKIN}" stroke-width="44" stroke-linecap="round"/><path d="M286 210C286 90 376 50 456 60C560 74 604 156 590 246C578 330 500 372 420 360C330 346 286 300 286 210z" fill="${SKIN}"/><path d="M520 322q54 24 92-14" fill="none" stroke="#fff6e6" stroke-width="22" stroke-linecap="round"/>
  <circle cx="506" cy="196" r="13" fill="#221f2c"/><circle cx="510" cy="191" r="4.500" fill="#fff"/><path class="el-lid" d="M488 178q18-14 36 0" fill="none" stroke="${DARK}" stroke-width="7" stroke-linecap="round"/><path class="el-ear" d="M400 110C300 60 214 130 226 236C236 330 300 392 352 366C400 340 424 170 400 110z" fill="${DARK}"/><path d="M384 146C312 116 258 164 266 238C272 296 312 334 344 318" fill="none" stroke="${SKIN}" stroke-width="7" stroke-linecap="round" opacity=".7"/></g>`;

const ALONE = '<b>Four agents, four answers.</b> Each one is sure, because each one has only seen its own bit.', ASK = '<b>“What have you got?”</b> One question each, and they’re all looking at the same thing.', KEEP = '<b>What it is, they found out by themselves.</b> Whether it may stay is up to you.', YES = '<b>That was your part.</b> One yes, and everybody gets on with it.';
export const html = `<div class="el" data-at="keep">${stage('el__s', H, `<defs><clipPath id="ac-lamps">${LAMPS.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r * 14}"/>`).join('')}</clipPath></defs><path d="M-1000 ${F - 26}h2000v${H - F + 26}h-2000z" fill="var(--floor)"/><g class="el-glow">${LAMPS.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="var(--lamp)"/>`).join('')}</g>
    <g clip-path="url(#ac-lamps)"><path d="M-1000 0h2000v${H}h-2000z" fill="var(--room)"/><path d="M-1000 ${F - 26}h2000v${H - F + 26}h-2000z" fill="var(--lit)"/>${shadow(-40, F + 6, 520)}<g class="el-all">${ELEPHANT}</g></g>
    ${WHO.map(([id, x], i) => `${shadow(x, F + 8, 52)}<g class="el-w" transform="translate(${x} ${F + 10})">${figure(id)}</g>${limbs(id, x, F + 10, 'el-a')}`).join('')}`,
  `${WHO.map(([, , t, x, y]) => says(t, x, y, 'el-1')).join('')}${says('What have you got?', -372, 396, 'el-2 el-up')}${says('Something with ears up there.', -20, 396, 'el-2')}${says('It’s an elephant!', -372, 396, 'el-3')}${says('May it stay?', -20, 396, 'el-3')}${says('Toooot!', 646, 116, 'el-4 ac-r')}`)}
  ${keys('What the four do', ['Each for itself', 'Let them ask', '“Yes, it may stay”'], 1)}${line([KEEP, ALONE, ASK, YES])}</div>`;

export function mount(host) {
  const el = host.querySelector('.el'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), lamps = g('#ac-lamps circle'), glow = el.querySelector('.el-glow'), head = el.querySelector('.el-head'), trunk = el.querySelector('.el-trunk'), tip = el.querySelector('.el-tip'), ear = el.querySelector('.el-ear'), tail = el.querySelector('.el-tail'), bodies = g('.el-w'), hands = g('.el-a'), q = [1, 2, 3, 4].map((k) => g(`.el-${k}`));
  // 0 alone, 1 they ask, 2 they know, 3 you said yes
  let at = STILL ? 2 : 0, since = 0, held = false, light = STILL ? 1 : 0, up = 0, scene;
  const put = (i, by) => { at = i; since = 0; if (by) held = true; press(ks, [0, 1, 1, 2][i]); tell(text, [ALONE, ASK, KEEP, YES][i], held); if (STILL) { light = i ? 1 : 0; up = i === 3 ? 1 : 0; scene?.redraw(); } };
  ks.forEach((k, i) => { k.onclick = () => put(STILL && i === 1 ? 2 : [0, 1, 3][i], true); });
  put(at);
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!STILL && ((at === 1 && since > 1.5) || (!held && since > [1.9, 1.5, 4.2, 3.6][at]))) put((at + 1) % 4);
    if (!STILL) { light = clamp(light + (at ? dt / 0.7 : -dt / 0.4)); up = clamp(up + (at === 3 ? dt / 0.35 : -dt / 0.5)); }
    const e = ease(light), r = 1 + (e * e) * 13, lift = ease(up), sway = STILL ? 0 : Math.sin(t * 1.4), toot = lift * (STILL ? 0.4 : Math.sin(t * 24) * (since < 1.5 ? 1 : 0.2));
    lamps.forEach((c, i) => c.setAttribute('r', n(LAMPS[i][2] * r))); glow.style.opacity = 1 - e;
    // The trunk hangs down to the one that holds it, or goes up and sounds.
    const ex = lerp(598 + sway * 5, 700, lift), ey = lerp(470, 92 + toot * 8, lift); trunk.setAttribute('d', `M526 286Q${n(lerp(640, 660, lift))} ${n(lerp(320, 330, lift))} ${n(lerp(618, 690, lift))} ${n(lerp(400, 210, lift))}`); tip.setAttribute('d', `M${n(lerp(618, 690, lift))} ${n(lerp(396, 214, lift))}Q${n(lerp(606, 706, lift))} ${n(lerp(440, 150, lift))} ${n(ex)} ${n(ey)}`);
    move(head, `rotate(${n(-lift * 5 + sway * 0.6)} 340 260)`); move(ear, `rotate(${n(e * (STILL ? 4 : Math.sin(t * 2.6) * 5) - lift * 9)} 396 160)`); tail.setAttribute('d', `M-470 250Q-560 300-${n(556 - sway * 4)} 452`);
    WHO.forEach(([id, x], i) => { const hop = at === 3 && !STILL && since < 1.6 ? Math.abs(Math.sin(since * 7 + i)) * 16 : 0, f = F + 10 - hop, [l, a] = hands[i].children, turn = at === 1 ? (i === 1 ? 5 : i === 2 ? -5 : 0) : 0; move(bodies[i], `translate(${x} ${n(f)}) rotate(${turn})`);
      const cheer = lift * 34, wide = lift * 14; if (i === 0) { reach(l, id, x, f, -1, x - 40 - wide, f - 34 - cheer * 2.6); reach(a, id, x, f, 1, -558 + sway * 3 + wide, f - 108 - cheer); } else if (i === 1) { reach(l, id, x, f, -1, x - 44 - wide, f - 100 - cheer); reach(a, id, x, f, 1, x + 46 + wide, f - 104 - cheer); } else if (i === 2) { reach(l, id, x, f, -1, x - 50 - wide, f - 108 - cheer); reach(a, id, x, f, 1, x + 50 + wide, f - 108 - cheer); } else { reach(l, id, x, f, -1, lerp(604, x - 40, lift), f - lerp(96, 120, lift)); reach(a, id, x, f, 1, x + 36, f - 40 - cheer); } });
    const show = [at === 0, at === 1, at === 2, at === 3 && (STILL || since > 0.25)]; q.forEach((list, k) => list.forEach((p, i) => on(p, 'data-on', show[k] && (STILL || since > (k === 0 ? i * 0.16 : 0.1 + i * 0.55)))));
  } });
}
