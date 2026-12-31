// A new ship on its slipway, flags up, everybody on board waving. And nothing moves, because the bottle is Priya's to throw. When she has, it slides into the
// water; when she finds a hole, it stays where it is, however happy the crew was. The crew are the agents who reviewed, Priya is somebody whose verdict a
// Team or a Project asks for, and what waits is the Review.
import { STILL, clamp, ease, hash, lerp, outExpo, timeline } from '../scene.js';
import { camera, figure, keys, limbs, line, lit, n, put, reach, says, stage, stand, tell } from './stage.js';

const H = 560, SEA = 470, NAMES = ['Only the agents', 'Priya approves', 'Priya wants a change'], AT = ['wait', 'yes', 'no'];
const SAYS = ['<b>Every agent is happy.</b> The Review still waits for Priya.', '<b>Priya has approved.</b> Everybody who has to look has looked.', '<b>Priya requests changes.</b> After the fix, she is asked again in the next round.'];
const CREW = [['claude', -110], ['codex', -40], ['antigravity', 30], ['opencode', 100]];
const FLAGS = Array.from({ length: 14 }, (_, i) => { const u = (i + 0.7) / 14, x = n(-300 + u * 590 - 14), y = n(-300 + 2 * u * (1 - u) * 110); return `<path d="M${x} ${y}h28l-14 25z" fill="${['#ffd34d', '#ef7f8d', '#8fdcd6', '#fff6e4'][i % 4]}"/>`; }).join('');
/** Seen from the side, its bow on the left, its keel on 0, 0. */
const SHIP = `<path d="M-300-300Q0-190 290-300" fill="none" stroke="#5b6472" stroke-width="3"/>${FLAGS}<path d="M8-140v-168" stroke="#8a5a3a" stroke-width="9"/>
  ${CREW.map(([id, x]) => `<g class="sl-c" transform="translate(${x} -118) scale(.56)"><g>${figure(id, { legs: false })}${limbs(id, 'sl-w')}</g></g>`).join('')}
  <path d="M150-140h110v-52H150z" fill="#fff6e4"/><path d="M190-192h38v-44h-38z" fill="#e2574c"/><path d="M190-222h38v12h-38z" fill="#2c2f45"/><path d="M166-176h20v20h-20zM224-176h20v20h-20z" fill="#7fb7d6"/>
  <path d="M-350-164Q-120-128 310-146L286-34Q274 0 236 0H-196Q-300 0-350-164z" fill="#2f5f8f"/><path d="M-304-46H289Q280 0 236 0H-196Q-266 0-304-46z" fill="#d8574b"/><path d="M-350-164Q-120-128 310-146l-3 15Q-120-113-344-148z" fill="#fff6e4"/><text x="-10" y="-76" text-anchor="middle" font-size="36" font-weight="600" fill="#fff6e4">New checkout</text>
  <g class="sl-hole"><path d="M-256-66l16-14 14 8 18-10 10 18 14 6-12 14 4 14-22-2-12 10-14-12-18 2z" fill="#141c28"/><g class="sl-mouse"><circle cx="-222" cy="-48" r="11" fill="#c9b8a6"/><circle cx="-232" cy="-58" r="6.500" fill="#c9b8a6"/><circle cx="-213" cy="-59" r="6.500" fill="#c9b8a6"/><circle cx="-226" cy="-49" r="2" fill="#1c1512"/><circle cx="-218" cy="-49" r="2" fill="#1c1512"/><circle cx="-222" cy="-43" r="2.600" fill="#e58a8a"/></g></g>`;
const splash = Array.from({ length: 16 }, (_, i) => `<circle r="${(7 + hash(i) * 13).toFixed(0)}" fill="#fff"/>`).join('');

export const html = `<div class="sl" data-at="wait">${stage('sl__s', H, `<path d="M-1000 ${SEA - 90}h2000v200h-2000z" fill="var(--far)"/><g fill="var(--town)">${Array.from({ length: 22 }, (_, i) => { const w = 60 + hash(i) * 50, h = 60 + hash(i, 2) * 110; return `<path d="M${-1000 + i * 94} ${SEA - 88 - h}h${w.toFixed(0)}v${h.toFixed(0)}h-${w.toFixed(0)}z"/>`; }).join('')}<path d="M620 ${SEA - 90}V170h24v210zM632 176h170v14H632zM770 186v80" stroke="var(--town)" stroke-width="6"/></g>
    <path d="M-1000 ${SEA - 60}H30L380 ${SEA + 40}H-1000z" fill="var(--quay)"/><path d="M-370 ${SEA - 66}H30L380 ${SEA + 30}v16L26 ${SEA - 48}h-396z" fill="var(--slip)"/>
    <g class="sl-ship"><g>${SHIP}</g></g><g class="sl-splash" transform="translate(410 ${SEA})">${splash}</g><path class="sl-sea" d="M250 ${SEA}q45-14 90 0t90 0 90 0 90 0 90 0 90 0 90 0 90 0 90 0V${H + 40}H190z" fill="var(--sea)"/><path d="M-1000 ${SEA}H100l280 ${H - SEA}H-1000z" fill="var(--quay)"/>
    <g class="sl-chock"><path d="M-14 0h64l-10-44h-34z" fill="#a9683a"/><path d="M-4-14h48" stroke="#7b4826" stroke-width="5"/></g>
    <g transform="translate(-500 ${SEA + 10})"><path d="M-92-70H92V0H-92z" fill="#a9683a"/><path d="M-100-82h200v14h-200z" fill="#c98a52"/><path d="M-70-68V0M70-68V0" stroke="#7b4826" stroke-width="8"/></g>
    <g class="sl-p" transform="translate(-500 ${SEA - 72})">${stand('priya').replace(/<path d="M-?\d+ -130q[^>]*><circle[^>]*>/g, '')}${limbs('priya', 'sl-a')}</g><path class="sl-rope" fill="none" stroke="#f6e7c6" stroke-width="4"/><g class="sl-bottle"><path d="M-9 0h18v44q0 8-9 8t-9-8z" fill="#2f7d55"/><path d="M-4-22h8V2h-8z" fill="#2f7d55"/><path d="M-5-28h10v12h-10z" fill="#ffd34d"/><path d="M-9 16h18v16H-9z" fill="#fff6e4"/></g>
    <g transform="translate(-672 ${SEA + 20})">${stand('jonas')}</g>`,
  `${says('Can we go?', 96, 92, 'sl-q1')}${says('There’s a hole!', -528, 134, 'sl-q2')}${says('Off you go.', -528, 134, 'sl-q3')}<p class="sl-tag" style="--x:-292;--y:322">Waits for Priya</p>`)}
  ${keys('Who has looked', NAMES)}${line(SAYS)}</div>`;

const HIT = 0.75;
export function mount(host) {
  const el = host.querySelector('.sl'), q = (s) => el.querySelector(s), ship = q('.sl-ship'), sea = q('.sl-sea'), drops = [...q('.sl-splash').children], crew = [...el.querySelectorAll('.sl-c > g')], waves = [...el.querySelectorAll('.sl-w')].map((g) => [...g.children]), hand = [...q('.sl-a').children], bottle = q('.sl-bottle'), rope = q('.sl-rope'), hole = q('.sl-hole'), mouse = q('.sl-mouse'), chock = q('.sl-chock'), [can, no, yes] = ['.sl-q1', '.sl-q2', '.sl-q3'].map(q), tag = q('.sl-tag'), text = q('.rs-l > span'), buttons = [...el.querySelectorAll('.rs-k button')];
  let at = 0, since = 0.2, held = false, scene; const look = camera(el);
  const choose = (i) => { at = i; since = STILL ? 9 : 0; el.dataset.at = AT[i]; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, SAYS[i], held); };
  scene = timeline({ el, frame(now, dt) {
    since += dt; if (!held && !STILL && since > [2.2, 6.4, 4.6][at]) choose((at + 1) % 3);
    const v = at === 1 ? since - HIT : -1, slide = v > 0.25 ? ease((v - 0.25) / 1.9) : 0, x = lerp(30, 500, slide), y = lerp(SEA - 62, SEA + 34, ease(slide * 1.25)) + (slide === 1 ? Math.sin(now * 1.6) * 5 : 0), lean = slide < 1 ? lerp(3, 14, Math.sin(slide * Math.PI)) * (slide > 0 ? 1 : 0) : Math.sin(now * 1.3) * 1.2;
    put(ship, `translate(${n(x)} ${n(y)}) rotate(${n(lean)})`); sea.setAttribute('transform', `translate(${n(Math.sin(now * 0.9) * 16 - 16)} 0)`);
    const s = clamp((v - 1.2) / 0.9); drops.forEach((d, i) => { d.style.opacity = s > 0 && s < 1 ? n(1 - s) : 0; put(d, `translate(${n((i - 5) * 32 * s + 60)} ${n(-Math.sin(s * Math.PI) * (110 + hash(i, 5) * 120))})`); });
    put(chock, `translate(${n(-290 - (v > 0 ? outExpo(v / 0.5) * 90 : 0))} ${SEA - 60}) rotate(${n(v > 0 ? -clamp(v / 0.3) * 40 : 0)})`); chock.style.opacity = 1;
    // The bottle swings on its ribbon, from her hand to the bow; at a hole she points instead.
    const swing = at === 1 ? clamp(since / HIT) : 0, broke = at === 1 && since > HIT, hx = -500 + 62, hy = SEA - 72 - 168, len = 150, ang = lerp(0.12 + Math.sin(now * 2) * 0.05, -0.86, swing ** 2), bx = hx - Math.sin(ang) * len, by = hy + Math.cos(ang) * len;
    reach(hand, 'priya', [-36, -58], at === 2 ? [100 + Math.sin(now * 9) * 3, -134] : [62, -168]); rope.setAttribute('d', at === 2 ? '' : `M${hx} ${hy}Q${n((hx + bx) / 2)} ${n((hy + by) / 2 + 6)} ${n(bx)} ${n(by - 22)}`); bottle.style.opacity = broke || at === 2 ? 0 : 1; rope.style.opacity = broke ? 0.5 : 1; put(bottle, `translate(${n(bx)} ${n(by)}) rotate(${n(ang * 57)})`);
    hole.style.opacity = at === 2 ? 1 : 0; put(mouse, `translate(${n(Math.sin(now * 2.4) * 5)} ${n(Math.max(0, Math.sin(now * 1.1)) * -5)})`);
    const joy = at === 2 ? 0.15 : at === 1 ? 1 : 0.5; crew.forEach((g, i) => { put(g, `translate(0 ${n(-Math.abs(Math.sin(now * 4 + i)) * 16 * joy)})`); const id = CREW[i][0], w = Math.sin(now * 8 + i * 1.4) * 14 * joy; reach(waves[i], id, [-44 + w, at === 2 ? -30 : -128], [44 + w, at === 2 ? -30 : -128]); });
    look(at === 0 ? (since < 1.1 ? 0 : -290) : at === 1 && slide > 0 ? x : at === 1 ? -290 : -326, dt);
    lit(can, at === 0 && since > 0.35); lit(no, at === 2 && since > 0.4); lit(yes, at === 1 && since < HIT + 1.4); lit(tag, at === 0);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; choose(i); scene.redraw(); }; }); if (STILL) choose(0); scene.redraw();
}
