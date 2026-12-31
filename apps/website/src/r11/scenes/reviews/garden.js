// A front garden, and one dandelion you like. Every gardener who comes wants to pull it out, because that is what gardeners do. Say "Leave it", and it stays
// until the next one asks. Put a sign beside it, and the next gardener takes the thistles, reads the sign and goes on.
// The gardener is a reviewer, the dandelion a finding you leave alone, the sign a sentence in the project's review instructions.
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { camera, keys, limbs, line, n, put, reach, says, stage, stand, tell, lit } from './stage.js';

const H = 520, G = 430, FLOWER = 30, FIRST = -74, NAMES = ['Always leave this kind', 'Leave it'];
const SAYS = ['<b>Saved. The next reviewer reads it.</b> One sentence in your project, in your own words.', '<b>It stays, this time.</b> The next one asks again.'];
/** Where the thistles stand: the first gardener takes those on the left, the second those on the right. */
const THISTLES = [-400, -300, -190, 345, 430, 505, 580];
const HAT = '<g class="gy-hat"><ellipse cy="-150" rx="66" ry="12" fill="#e9c46a"/><path d="M-36-152c0-46 72-46 72 0z" fill="#f2d27a"/><path d="M-36-156q36 10 72 0v7q-36 10-72 0z" fill="#d8574b"/></g>';
const thistle = '<path d="M0 0v-52M0-18l-20-14M0-26l20-14M0-10l-22-2M0-14l22-4" fill="none" stroke="#5f8f55" stroke-width="7" stroke-linecap="round"/><path d="M-13-52h26l-5-20-5 8-3-12-3 12-5-8z" fill="#9b6bd0"/><path d="M-10-52a10 9 0 0 0 20 0z" fill="#4d7a45"/>';
const blooms = Array.from({ length: 26 }, (_, i) => { const x = -980 + i * 78 + hash(i) * 30; return Math.abs(x) < 60 ? '' : `<g transform="translate(${x.toFixed(0)} ${(G - 62 - hash(i, 2) * 10).toFixed(0)})"><path d="M0 0v${(-26 - hash(i, 3) * 26).toFixed(0)}" stroke="#5f8f55" stroke-width="5"/><circle cy="${(-32 - hash(i, 3) * 26).toFixed(0)}" r="13" fill="${['#ef7f8d', '#fff4dc', '#8d6bd1', '#f2a33c'][i % 4]}"/><circle cy="${(-32 - hash(i, 3) * 26).toFixed(0)}" r="5" fill="#ffd34d"/></g>`; }).join('');
const PETALS = Array.from({ length: 16 }, (_, i) => `<ellipse cy="-20" rx="6.500" ry="19" fill="${i % 2 ? '#ffd34d' : '#f7bf2c'}" transform="rotate(${i * 22.5})"/>`).join('');
const gardener = (id, cls) => `<g class="${cls}">${stand(id).replace(/<path d="M-?\d+ -74q[^>]*><circle[^>]*>/g, '')}${HAT}${limbs(id, `${cls}-a`)}</g>`;

export const html = `<div class="gy" data-rule>${stage('gy__s', H, `<path d="M-1000 0H1000V${G - 40}H-1000z" fill="var(--wall)"/><g fill="var(--pane)" stroke="var(--frame)" stroke-width="12"><path d="M-820 70h150v170h-150zM-560 70h150v170h-150zM430 70h150v170H430zM690 70h150v170H690z"/></g><path d="M-190 54h170v336h-170z" fill="var(--door)" stroke="var(--frame)" stroke-width="12"/><circle cx="-46" cy="230" r="8" fill="#ffd34d"/>
    <path d="M-1000 ${G - 70}q500-26 1000 0t1000 0V${H}H-1000z" fill="var(--hedge)"/>${blooms}<path d="M-1000 ${G - 26}q500-22 1000 0t1000 0V${H}H-1000z" fill="var(--lawn)"/>
    <g transform="translate(-520 ${G + 40})">${stand('maya')}</g>
    ${THISTLES.map((x) => `<g transform="translate(${x} ${G + 34})"><g class="gy-t">${thistle}</g></g>`).join('')}
    <g transform="translate(${FLOWER} ${G + 42})"><g class="gy-d"><path d="M0 0q-6-60 0-112" fill="none" stroke="#5f9a4c" stroke-width="9" stroke-linecap="round"/><path d="M0 0c-40-6-64-30-74-44 20 0 24 6 32 10-4-12-2-18 2-24 20 16 34 36 40 58zM0 0c40-6 64-30 74-44-20 0-24 6-32 10 4-12 2-18-2-24-20 16-34 36-40 58z" fill="#4f8f45"/><g transform="translate(0 -118)">${PETALS}<circle r="15" fill="#e09a1c"/></g></g>
      <g class="gy-b"><ellipse rx="12" ry="8" fill="#2b2118"/><path d="M-4-7v14M4-7v14" stroke="#ffd34d" stroke-width="4"/><ellipse cx="-3" cy="-11" rx="6" ry="9" fill="#fff" opacity=".85"/></g></g>
    <g transform="translate(${FLOWER + 104} ${G + 44})"><g class="gy-s"><path d="M0 0v-70" stroke="#8a5a3a" stroke-width="10"/><path d="M-62-132h124l14 32-14 32H-62z" fill="#f6e7c6"/><text y="-93" text-anchor="middle" font-size="26" font-weight="600" fill="#2b2118">It stays.</text></g></g>
    ${gardener('claude', 'gy-1')}${gardener('codex', 'gy-2')}`,
  `${says('Shall I pull this out?', FIRST - 20, 236, 'gy-q1')}${says('Leave it. I like it.', -540, 196, 'gy-you')}${says('Shall I pull this out?', 170, 236, 'gy-q2')}${says('Ah. It stays.', 366, 236, 'gy-ok')}`)}
  ${keys('What you say about it', NAMES)}${line(SAYS)}</div>`;

/** Seconds: asked, answered, the first goes, the next is there, end. */
const ANSWER = 0.75, GOES = 1.5, COMES = 2.2, THERE = 4.3, END = 8.2;
export function mount(host) {
  const el = host.querySelector('.gy'), q = (s) => el.querySelector(s), one = q('.gy-1'), two = q('.gy-2'), a1 = [...el.querySelectorAll('.gy-1-a path')], a2 = [...el.querySelectorAll('.gy-2-a path')], hat = two.querySelector('.gy-hat'), sign = q('.gy-s'), flower = q('.gy-d'), bee = q('.gy-b'), thistles = [...el.querySelectorAll('.gy-t')], [ask, you, ask2, ok] = ['.gy-q1', '.gy-you', '.gy-q2', '.gy-ok'].map(q), text = q('.rs-l > span'), buttons = [...el.querySelectorAll('.rs-k button')];
  let rule = true, t = STILL ? THERE + 1 : 0.15, held = false, scene; const look = camera(el);
  const choose = (i) => { rule = i === 0; el.toggleAttribute('data-rule', rule); buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, SAYS[i], held); };
  scene = timeline({ el, frame(now, dt) {
    t += dt; if (!STILL && t > END) { t = 0; if (!held) choose(rule ? 1 : 0); }
    // The first one asks, hears it, and goes off to the left with the thistles there.
    const off = clamp((t - GOES) / 2.2), x1 = lerp(FIRST, -1130, off), step1 = off > 0 && off < 1 ? Math.abs(Math.sin(now * 9)) * 6 : 0; put(one, `translate(${n(x1)} ${n(G + 52 - step1)})`); one.style.opacity = off < 1 ? 1 : 0; const tug = t < ANSWER ? Math.sin(now * 16) * 3 : 0;
    reach(a1, 'claude', [-40, -28], off > 0 ? [40, -30 - step1] : [FLOWER - FIRST - 8 + tug, -62]);
    const inn = ease((t - COMES) / (THERE - COMES)), x2 = lerp(1130, rule ? 300 : 142, inn), walking = inn > 0 && inn < 1, step2 = walking ? Math.abs(Math.sin(now * 9)) * 6 : 0, tip = rule ? ease((t - THERE - 0.5) / 0.3) * (1 - ease((t - THERE - 2) / 0.4)) : 0; put(two, `translate(${n(x2)} ${n(G + 52 - step2)})`); two.style.opacity = inn > 0 ? 1 : 0; put(hat, `translate(${n(tip * 22)} ${n(-tip * 40)}) rotate(${n(tip * 16)} 0 -150)`);
    const wants = !rule && t > THERE ? Math.sin(now * 16) * 3 : 0; reach(a2, 'codex', !rule && t > THERE - 0.2 ? [FLOWER - x2 + 12 + wants, -62] : [-40, -30 - step2], tip > 0.02 ? [lerp(40, 60, tip), lerp(-30, -118, tip)] : [40, -28]);
    thistles.forEach((g, i) => { const passed = i < 3 ? x1 < THISTLES[i] + 30 && t > GOES : x2 < THISTLES[i] + 30 && inn > 0; const k = g.k = STILL ? (passed ? 1 : 0) : clamp((g.k || 0) + (passed ? dt * 4 : -dt * 6)); put(g, `translate(${n(k * 14)} ${n(-k * 60)}) rotate(${n(k * 50)})`); g.style.opacity = n(1 - k); });
    const up = rule ? clamp((t - GOES + 0.1) / 0.3) : 0; put(sign, `translate(0 ${n((1 - up) * 40)}) scale(${n(up ? 0.6 + 0.4 * up + Math.sin(up * Math.PI) * 0.14 : 0.01)})`); sign.style.opacity = up > 0 ? 1 : 0;
    put(flower, `rotate(${n(Math.sin(now * 1.3) * 2.4 + tug * 0.9 + wants * 0.9)})`); put(bee, `translate(${n(Math.sin(now * 1.7) * 46)} ${n(-150 + Math.sin(now * 3.1) * 16)}) scale(${Math.cos(now * 1.7) > 0 ? -1 : 1} 1)`);
    look(t < ANSWER ? -20 : t < COMES + 0.5 ? -290 : rule ? 210 : 150, dt);
    lit(ask, t < ANSWER + 0.35); lit(you, t > ANSWER && t < GOES + 1); lit(ask2, !rule && t > THERE && t < END - 0.3); lit(ok, rule && t > THERE + 0.3 && t < END - 0.3);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; choose(i); t = STILL ? THERE + 1 : ANSWER; scene.redraw(); }; });
  scene.redraw();
}
