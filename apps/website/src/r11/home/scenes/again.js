// Red shoes. An agent dances the steps once, slips out of its shoes and sits down with a lemonade, and the shoes go on: the same steps, again and again, with
// nobody in them. Put a chair in the way and they stop in front of it and tap a toe: a saved test doesn't guess its way round, it says at which step it stopped.
// What is true (/features/app-testing): saved steps replay without a model, each with its check, at night, on a pull request or from CI.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../../scenes/scene.js';
import { arm, arms, at, figure, stage } from './crew/parts.js';

const H = 430, F = 362, BIG = 1.32, BEAT = 0.42;
/** One shoe from the side, its heel over 0,0 and its toe to the right. */
const SHOE = '<path d="M-22 0v-31q13 8 27 1 9 17 32 19 13 2 12 11z" fill="#dc3a35"/><path d="M-22-6h71l1 8h-73z" fill="#8f1f22"/><path d="M-21-30q13 8 26 1l3 6q-14 9-29 2z" fill="#fff3dd"/><path d="M8-22l10-6M13-16l10-6" stroke="#fff3dd" stroke-width="3.500" stroke-linecap="round"/>';
/** The dance, a beat a line: where the left and the right shoe are, how high, and how far tipped. It ends where it began. */
const STEPS = [
  [-30, 0, 0, 34, 0, 0], [-30, 0, 0, 150, 0, 0], [70, 0, 0, 150, 0, 0], [70, 0, 0, 176, 66, -52], [70, 0, 0, 122, 0, 0], [-60, 0, 0, 122, 0, 0], [-60, 0, 0, 0, 0, 0], [-150, 0, 0, 0, 0, 0], [-178, 66, 40, -62, 0, 0], [-126, 0, 0, -62, 0, 0], [-94, 92, 10, -30, 92, -10], [-30, 0, 0, 34, 0, 0],
], LONG = STEPS.length, CHAIR = 6, CX = -196, CHAIRX = 322;
const mix = (a, b, k) => a.map((v, i) => lerp(v, b[i], k));
/** Where both shoes are after `b` beats. A foot that moves is lifted a little on its way. */
const feet = (b) => { const i = Math.floor(b) % LONG, u = ease(clamp((b % 1) * 1.7)), a = STEPS[i], z = STEPS[(i + 1) % LONG], p = mix(a, z, u), arc = Math.sin(u * Math.PI); for (const d of [0, 3]) if (Math.abs(a[d] - z[d]) > 8) p[d + 1] += arc * 24; p[0] -= 26; p[3] -= 26; return p; };
const seat = (x, y, hue = '#a9683a') => `<g transform="translate(${x} ${y})"><path d="M-30 0v-62M30 0v-62M-30-62v-76M-30-134h8" stroke="${hue}" stroke-width="10" stroke-linecap="round"/><path d="M-38-70h76v13h-76z" fill="${hue}"/><path d="M-34-82h68q8 0 8 12h-76z" fill="#e8b04a"/></g>`;
const guest = (id, x, y, k = 0.8) => { const a = arms(id); return `<g transform="translate(${x} ${y}) scale(${k})"><g class="shu__g">${figure(id)}<g class="shu__clap" fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round" data-who="${id}"><path/><path/></g></g></g>`; };
const NOTE = '<path d="M0 0a8 6 0 1 1-1-4v-32l22-6v32a8 6 0 1 1-6-6v-18l-15 4z" fill="var(--note)"/>';
const claude = arms('claude');
export const html = ({ id, more }) => `${head({ id, more, h2: 'Your agent tests it once.<br>Then it runs by&nbsp;itself.', p: 'Every step is kept with its check. From then on the test needs no agent and no tokens: every night, and on every pull&nbsp;request.' })}
  ${stage('shu', H, `<ellipse cy="${F + 6}" rx="940" ry="62" class="shu__floor"/><ellipse cx="0" cy="${F + 8}" rx="350" ry="38" class="shu__light"/>
    <g transform="translate(-760 ${F + 4})"><path d="M-62-92h124V0h-124z" fill="#8f5733"/><path d="M-50-78h100v52h-100z" fill="#a9683a"/><path d="M-70-104h140v14h-140z" fill="#6b3f24"/><g class="shu__disc"><ellipse cy="-108" rx="50" ry="9" fill="#26242c"/><ellipse cy="-109" rx="15" ry="3" fill="#dc3a35"/></g><path d="M34-112q40-22 22-62" fill="none" stroke="var(--brass)" stroke-width="9" stroke-linecap="round"/><path d="M52-170q-4-76 84-104 20 66-36 112-26 16-48-8z" fill="#ffc94d"/><path d="M136-274q20 66-36 112-20-54 36-112z" fill="#c98a2a"/></g>
    <g class="shu__notes">${`<g>${NOTE}</g>`.repeat(3)}</g>${guest('jules', -560, F - 6)}${guest('priya', -452, F - 14)}${guest('codex', -356, F - 4, 0.86)}${guest('ben', 468, F - 10)}${guest('antigravity', 572, F - 2, 0.86)}${guest('ana', 676, F - 8)}${guest('sam', 780, F - 12)}
    ${seat(CHAIRX, F + 4)}<g class="shu__chair">${seat(CX, F + 20, '#4f6fae')}</g><g class="shu__me"><g class="shu__body">${figure('claude', { legs: false })}</g><path class="shu__legs" fill="none" stroke="#2c2f45" stroke-width="13" stroke-linecap="round"/><path class="shu__arms" fill="none" stroke="${claude.sleeve}" stroke-width="${claude.w}" stroke-linecap="round"/><path class="shu__glass" d="M-9-26h22l-4 30h-14z" fill="#ffe27a"/></g>
    <g class="shu__s">${SHOE}</g><g class="shu__s">${SHOE}</g>`, `<p class="shu__q" style="${at(CX - 10, F - 146)}">Step 6: there’s a chair.</p>`)}
  <div class="shu__do"><p aria-live="polite">Nobody in them. The same steps, in the same order.</p><div role="group" aria-label="The dance"><button type="button">Show it once more</button><button type="button" aria-pressed="false">Put a chair in the way</button></div></div>`;
const SAY = ['The first time, your agent does it. Every step is kept.', 'Nobody in them. The same steps, in the same order.', 'It stops and says at which step. It never guesses its way round.', 'All 12 steps, all right. And again.'];

/** Seconds: one dance by the agent, out of the shoes and onto the chair, and from then on the shoes alone. */
const DANCE = LONG * BEAT, OUT = 0.9, ALONE = DANCE + OUT, ROUND = LONG * BEAT + 0.9;
export function mount(el) {
  const q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], shoes = all('.shu__s'), me = q('.shu__me'), body = q('.shu__body'), legs = q('.shu__legs'), armsOf = q('.shu__arms'), glass = q('.shu__glass'), chair = q('.shu__chair'), quote = q('.shu__q'), line = q('.shu__do p'), [show, put] = all('.shu__do button'), notes = [...q('.shu__notes').children], guests = all('.shu__g'), claps = all('.shu__clap').map((g) => [g, arms(g.dataset.who)]), n = (v) => v.toFixed(1);
  let t = STILL ? ALONE + BEAT * 3.6 : BEAT * 0.4, alone = STILL ? 3.6 : -1, inWay = false, stuck = 0, drop = 0, bow = 0, scene;
  show.onclick = () => { t = STILL ? BEAT * 3.6 : 0; alone = -1; inWay = false; stuck = 0; scene.redraw(); };
  put.onclick = () => { inWay = !inWay; drop = 0; stuck = 0; if (inWay && t < ALONE) { t = ALONE; alone = 0; } if (inWay && alone % LONG > CHAIR - 1) alone = Math.floor(alone / LONG) * LONG + (STILL ? CHAIR : 2); if (inWay && STILL) alone = CHAIR; if (!inWay && STILL) alone = 3.6; scene.redraw(); };
  function frame(now, dt) {
    t += dt; const first = t < DANCE, out = clamp((t - DANCE) / OUT); if (t >= ALONE && alone < 0) alone = 0;
    if (alone >= 0) { const b = alone % LONG; if (inWay && b >= CHAIR - 0.02 && b < CHAIR + 1) { alone = Math.floor(alone / LONG) * LONG + CHAIR; stuck += dt; if (STILL) stuck = 1; } else if (bow > 0) { bow = Math.max(0, bow - dt); } else { const was = Math.floor(alone / LONG); alone += dt / BEAT; if (Math.floor(alone / LONG) > was) { alone = (was + 1) * LONG; bow = 1.1; } } }
    const p = first ? feet(t / BEAT) : alone < 0 ? feet(0) : feet(alone), tap = stuck > 0.4 ? Math.max(0, Math.sin(now * 9)) * 15 : 0, dip = bow > 0 ? Math.sin(clamp(bow / 1.1) * Math.PI) * 26 : 0;
    // On their way to the left they look to the left.
    const b = first ? t / BEAT : Math.max(0, alone), left = (b % LONG) >= 5 && (b % LONG) < 10; shoes.forEach((s, i) => { const [x, y, r] = p.slice(i * 3, i * 3 + 3), d = left ? -1 : 1, tilt = (left ? -r : r) - (y ? 6 : 0) + dip - (i ? tap : 0); s.setAttribute('transform', `translate(${n(x)} ${n(F + 14 + i * 8 - y)}) scale(${d * BIG} ${BIG}) rotate(${n(tilt)})`); });
    // The agent: over its shoes, then in one hop on the chair.
    const mid = (p[0] + p[3]) / 2, low = Math.min(p[1], p[4]), hop = ease(out), x = first ? mid : lerp(-24, CHAIRX, hop), sit = first ? 0 : hop, y = first ? F - 6 - low * 0.8 - Math.abs(Math.sin((t / BEAT) * Math.PI)) * 5 : lerp(F - 6, F - 22, hop) - Math.sin(out * Math.PI) * 120;
    me.setAttribute('transform', `translate(${n(x)} ${n(y)})`); body.setAttribute('transform', `translate(0 ${n(sit ? -30 * sit : -34)}) rotate(${n(first ? (p[3] + p[0]) / 2 * 0.03 + Math.sin((t / BEAT) * Math.PI) * 6 : Math.sin(now * 2) * 2)})`);
    const base = sit ? -30 * sit : -34, hip = base - 12; legs.setAttribute('d', first ? [0, 3].map((d, i) => `M${i ? 12 : -12} ${hip}L${n(p[d] - x - 4)} ${n(F + 14 + i * 8 - p[d + 1] - y - 34)}`).join('') : `M-12 ${n(hip)}Q${n(-12 - 16 * sit)} ${n(hip + 14)} ${n(-14 - 22 * sit)} ${n(hip + 34 + Math.sin(now * 4) * 5 * sit)}M12 ${n(hip)}Q${n(12 - 6 * sit)} ${n(hip + 16)} ${n(8 - 8 * sit)} ${n(hip + 38 - Math.sin(now * 4) * 5 * sit)}`);
    const beat = Math.sin((t / BEAT) * Math.PI), hands = first ? [[-86, base - 96 + beat * 26], [86, base - 96 - beat * 26]] : [[-44, base - 30], [lerp(80, 26, hop), base - 58 + Math.max(0, Math.sin(now * 0.9)) * -12]]; armsOf.setAttribute('d', hands.map(([hx, hy], i) => arm((i ? 1 : -1) * claude.dx, base + claude.dy, hx, hy, claude.long, i ? 1 : -1)).join('')); glass.setAttribute('transform', `translate(${n(hands[1][0])} ${n(hands[1][1])})`); glass.style.opacity = sit > 0.9 ? 1 : 0;
    drop = inWay ? Math.min(1, drop + dt * 4) : 0; chair.style.opacity = inWay ? 1 : 0; chair.setAttribute('transform', `translate(0 ${n(STILL ? 0 : -(1 - ease(drop)) * 160)})`); quote.classList.toggle('is-on', stuck > 0.25);
    const cheer = bow > 0 || (first && t > DANCE - 0.5); guests.forEach((g, i) => { g.setAttribute('transform', `translate(0 ${n(cheer ? -Math.abs(Math.sin(now * 9 + i)) * 12 : 0)}) rotate(${n(Math.sin(now * 3.7 + i * 0.5) * (stuck ? 0 : 2.4))})`); }); claps.forEach(([g, a], i) => { const w = stuck ? 1 : Math.abs(Math.sin((now * Math.PI) / BEAT / 2 + i * 0.12)), hy = a.dy + 28; [...g.children].forEach((c, k) => { const s = k ? 1 : -1; c.setAttribute('d', arm(s * a.dx, a.dy, s * (6 + w * 26), stuck ? a.dy + 66 : hy, a.long, -s * -1)); }); });
    notes.forEach((g, i) => { const u = (now * 0.32 + i / 3) % 1; g.setAttribute('transform', `translate(${n(-650 + u * 120 + Math.sin(u * 7 + i) * 12)} ${n(F - 290 - u * 130)}) rotate(${n(Math.sin(u * 6) * 14)})`); g.style.opacity = stuck ? 0 : n(Math.sin(u * Math.PI)); });
    set(line, stuck ? SAY[2] : first ? SAY[0] : bow > 0 ? SAY[3] : SAY[1]); set(put, inWay ? 'Take it away' : 'Put a chair in the way'); if (put.getAttribute('aria-pressed') !== String(inWay)) put.setAttribute('aria-pressed', String(inWay));
    if (!inWay && t > ALONE + ROUND * 4) { t = 0; alone = -1; }
  }
  scene = timeline({ el: q('.shu'), frame });
}
