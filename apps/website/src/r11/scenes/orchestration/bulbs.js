// How many agents does it take to change a light bulb? One, and the others needn't even get up. A sign with a hundred and more takes everybody. And a knot in a
// string of lights takes one again: nobody can pull until the one before has.
import { STILL, TAU, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from '../agent-communication/parts.js';

const H = 640, F = 560;
const FONT = { H: '10001 10001 10001 11111 10001 10001 10001', A: '01110 10001 10001 11111 10001 10001 10001', P: '11110 10001 10001 11110 10000 10000 10000', I: '111 010 010 010 010 010 111', E: '11111 10000 10000 11110 10000 10000 11111', R: '11110 10001 10001 11110 10100 10010 10001' };
const DOT = 26, SIGN = []; let wide = 0;
for (const c of 'HAPPIER') { const rows = FONT[c].split(' '); rows.forEach((r, y) => [...r].forEach((v, x) => v === '1' && SIGN.push([wide + x, y]))); wide += rows[0].length + 1.4; }
const LEFT = -((wide - 1.4 - 1) * DOT) / 2, bulb = ([x, y]) => [LEFT + x * DOT, 88 + y * DOT];
export const BULBS = SIGN.length;
/** Who works where, for each of the three jobs: the one bulb, the sign, the knot. */
const WHO = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'copilot', 'gemini', 'qwen', 'kimi'];
const PLACE = WHO.map((_, i) => { const s = i % 2 ? -1 : 1, k = Math.ceil(i / 2), x = (i - 4) * 142; return [i ? [s * (250 + (k - 1) * 158), F + (k % 2) * 10] : [-34, F - 176], [x, F - 128 - (i % 3) * 26], i ? [s * (330 + (k - 1) * 146), F + (k % 2) * 10] : [0, F + 8]]; });
const SEAT = [1, 1, 1, 0, 1, 0, 1, 1, 0];
const SAYS = [
  '<b>One agent.</b> It does small things itself, and nobody has to be told what it already knows.',
  `<b>As many as there’s work for.</b> ${BULBS} bulbs, and none of them waits for another one.`,
  '<b>One again.</b> Every pull needs the one before it. More hands would only make the knot tighter.',
];
const ladder = (x, top, h, w = 58) => `<path d="M${x - w / 2} ${top + h}L${x - w / 2 + 9} ${top}M${x + w / 2} ${top + h}L${x + w / 2 - 9} ${top}" stroke="var(--wood)" stroke-width="9" stroke-linecap="round"/>${Array.from({ length: Math.floor(h / 34) }, (_, i) => `<path d="M${x - w / 2 + 6} ${top + 14 + i * 34}h${w - 12}" stroke="var(--wood)" stroke-width="7"/>`).join('')}`;
const chair = (x) => `<path d="M${x - 34} ${F + 10}v-52h68v52M${x + 34} ${F - 42}v-78" fill="none" stroke="var(--wood)" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"/>`;
/** The string of lights: a tangle at 0, hung from end to end at 1. */
const N = 46, KNOT = Array.from({ length: N }, (_, i) => { const a = i * 2.05 + hash(i, 3) * 1.4, r = 34 + hash(i, 8) * 62; return i < 5 ? [-300 + i * 58, F + 24 - hash(i, 2) * 8] : i > N - 6 ? [300 - (N - 1 - i) * 58, F + 24 - hash(i, 2) * 8] : [Math.cos(a) * r * 1.35, F - 34 + Math.sin(a) * r * 0.6]; }), HUNG = Array.from({ length: N }, (_, i) => { const u = i / (N - 1), x = -900 + u * 1800, k = (u * 3) % 1; return [x, 96 + Math.sin(k * Math.PI) * 74]; });
const HUE = ['#ff6b5e', '#ffd34d', '#5fc7ff', '#8ee07a', '#ff8fd0'];

export const html = `<div class="bb" data-at="one">${stage('bb__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F - 6}h2000v${H - F + 6}h-2000z" fill="var(--floor)"/>
    <g class="bb-one"><defs><radialGradient id="bb-g"><stop stop-color="var(--glow)"/><stop offset=".45" stop-color="var(--glow)" stop-opacity=".55"/><stop offset="1" stop-color="var(--glow)" stop-opacity="0"/></radialGradient></defs><ellipse class="bb-glow" cx="26" cy="222" rx="470" ry="400" fill="url(#bb-g)"/><path d="M26 0v150" stroke="var(--cord)" stroke-width="6"/><path d="M8 150h36v26h-36z" fill="var(--cord)"/>${ladder(-34, F - 176, 186, 96)}${[1, 2, 4, 6, 7].map((i) => chair(PLACE[i][0][0])).join('')}</g>
    <g class="bb-sign"><path d="M${LEFT - 54} 40h${-2 * LEFT + 108}v234h${2 * LEFT - 108}z" fill="var(--board)"/><path d="M${LEFT - 44} 50h${-2 * LEFT + 88}v214h${2 * LEFT - 88}z" fill="none" stroke="var(--edge)" stroke-width="6"/>${SIGN.map((b) => { const [x, y] = bulb(b); return `<circle class="bb-b" cx="${n(x)}" cy="${n(y)}" r="9.500"/>`; }).join('')}${PLACE.map(([, [x, y]]) => ladder(x, y + 2, F + 6 - y)).join('')}</g>
    ${WHO.map((w, i) => `<g class="bb-a"><g class="bb-m">${figure(w)}</g>${limbs(w, 0, 0, 'bb-l')}</g>`).join('')}
    <g class="bb-knot"><path class="bb-line" fill="none" stroke="var(--line-c)" stroke-width="5" stroke-linejoin="round"/>${KNOT.map((_, i) => `<circle class="bb-k" r="9" style="--c:${HUE[i % 5]}"/>`).join('')}</g><g class="bb-new"><path d="M-11-2h22v13h-22z" fill="#b8bfca"/><circle cy="-17" r="19" fill="#fff6cf"/></g>`,
  `${says('Got it.', 0, F - 372, 'bb-q bb-q0')}${says('Shall we help?', PLACE[2][0][0] + 26, F - 168, 'bb-q bb-q1')}${says('Nobody pull, please.', 22, F - 176, 'bb-q bb-q2')}`)}
  ${keys('The job', ['One light bulb', `A sign with ${BULBS}`, 'A knot'], 0)}${line(SAYS, 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.bb'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), crew = g('.bb-a'), arms = g('.bb-l').map((x) => x.children), dots = g('.bb-b'), wire = el.querySelector('.bb-line'), lamps = g('.bb-k'), fresh = el.querySelector('.bb-new'), q = [0, 1, 2].map((i) => el.querySelector(`.bb-q${i}`));
  let at = 0, since = STILL ? 9 : 0.5, held = false, scene; const now = PLACE.map((p) => [...p[0]]);
  /** Each has the bulbs nearest to their ladder, from below upwards. */
  const mine = dots.map((_, i) => { const [x, y] = bulb(SIGN[i]); let who = 0; PLACE.forEach(([, [px]], k) => { if (Math.abs(px - x) < Math.abs(PLACE[who][1][0] - x)) who = k; }); return { who, x, y }; }), turn = PLACE.map((_, k) => mine.map((m, i) => ({ ...m, i })).filter((m) => m.who === k).sort((a, b) => b.y - a.y || a.x - b.x));
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = ['one', 'sign', 'knot'][i]; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0); if (!STILL) since = 0.5;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [3.4, 4.8, 5.4][at]) put((at + 1) % 3);
    const lit = at === 0 && since > 1.15, glad = (at === 1 && since > 3.1) || (at === 2 && since > 3.7); on(el, 'data-lit', lit); on(el, 'data-glad', glad);
    // where everybody is
    crew.forEach((c, i) => { const p = PLACE[i][at], k = STILL ? 1 : 1 - Math.exp(-dt * 9); now[i][0] += (p[0] - now[i][0]) * k; now[i][1] += (p[1] - now[i][1]) * k; const sit = at === 0 && i && SEAT[i], hop = glad && !STILL ? Math.abs(Math.sin(t * 8 + i)) * 12 : 0; move(c, `translate(${n(now[i][0])} ${n(now[i][1] - hop - (sit ? 14 : 0))}) scale(.92)`); });
    // the one bulb
    const up = ease((since - 0.35) / 0.55), hand = [58, -206], old = lit ? 1 : up; move(fresh, at === 0 ? `translate(26 ${n(lerp(286, 196, old))}) rotate(${n(180 + (lit || STILL ? 0 : Math.sin(since * 14) * 14))})` : 'translate(0 -200)');
    arms.forEach(([l, r], i) => {
      const w = WHO[i], calm = [[-40, -24], [40, -24]]; let a = calm;
      if (at === 0) a = i ? (i === 2 && since < 2.2 ? [calm[0], [48, -168]] : [[-26, -52], [26, -52]]) : [[-52, -58], [lerp(48, hand[0], up), lerp(-90, hand[1] + (lit ? 6 : 0), up)]];
      if (at === 1) { const list = turn[i], step = clamp(since * 1.25, 0, 3.4) / 3.2 * list.length, m = list[Math.min(list.length - 1, Math.floor(step))], tx = clamp((m.x - now[i][0]) / 0.92, -74, 74), ty = clamp((m.y - now[i][1]) / 0.92, -216, -60); a = glad ? [[-48, -168], [48, -168]] : tx < 0 ? [[tx, ty], [44, -40]] : [[-44, -40], [tx, ty]]; }
      if (at === 2) a = glad ? [[-48, -168], [48, -168]] : i ? [[-30, -120], [30, -120]] : [[-52 + Math.sin(since * 6) * 16, -58 + Math.cos(since * 5) * 14], [54 + Math.cos(since * 6) * 16, -62 + Math.sin(since * 7) * 14]];
      reach(l, w, 0, 0, -1, ...a[0]); reach(r, w, 0, 0, 1, ...a[1]);
    });
    if (at === 1) turn.forEach((list) => list.forEach((m, k) => on(dots[m.i], 'data-on', (since * 1.25) / 3.2 * list.length > k + 0.6)));
    if (at === 2) { const u = ease((since - 1.1) / 2.3), pts = KNOT.map((p, i) => { const k = ease(clamp(u * 1.9 - Math.abs(i / (N - 1) - 0.5) * 0) - (0.5 - Math.abs(i / (N - 1) - 0.5)) * 0.9 * (1 - u)), wob = STILL ? 0 : (1 - u) * 3; return [lerp(p[0], HUNG[i][0], k) + Math.sin(t * 7 + i) * wob, lerp(p[1], HUNG[i][1], k) + Math.cos(t * 6 + i * 2) * wob]; });
      wire.setAttribute('d', `M${pts.map((p) => `${n(p[0])} ${n(p[1])}`).join('L')}`); lamps.forEach((c, i) => { c.setAttribute('cx', n(pts[i][0])); c.setAttribute('cy', n(pts[i][1] + 7)); on(c, 'data-on', glad && (STILL || Math.sin(t * 3 + i * TAU / 5) > -0.6)); }); }
    on(q[0], 'data-on', at === 0 && since > 1.3); on(q[1], 'data-on', at === 0 && since > 0.15 && since < 2.2); on(q[2], 'data-on', at === 2 && since > 0.4 && since < 2.9);
  } });
}
