// A day at the beach, and the question every family knows: one big sandcastle, or everybody their own? One for all ten: they see every tower and need no
// glue. One each: nobody treads on yours, and at the end you put them together. One each in a wooden sandbox: somebody throws sand about, and it stays in
// the box. (All agents in one folder · a worktree each · a sandbox each: the visitor chooses, as for a job.)
import { head } from '../../scenes/markup.js';
import { TEN, at, bot, coat, say } from '../../scenes/parallel-agents/parts.js';
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../../scenes/scene.js';

const H = 600, SAND = 486, WILD = 6;
/** Every agent has one tower. `one`: where it stands in the big castle, how high and how wide; `own`: its own castle, the same sand. */
const ONE = [[-322, 96, 74], [-250, 148, 70], [-180, 120, 74], [-112, 210, 72], [-38, 304, 82], [40, 248, 78], [112, 176, 74], [182, 226, 66], [250, 132, 72], [322, 92, 74]], OWN = TEN.map((_, i) => [(i - 4.5) * 150 + 26, 92 + hash(i, 2) * 44, 62 + hash(i, 4) * 12]);
/** Where they stand at the big one, front row and behind: on the walls, too. */
const CREW = [[-440, 0], [-392, 8], [-250, -148], [-180, 14], [-76, 14], [40, -248], [84, 14], [186, 14], [250, -132], [416, 0]];
const SAYS = ['<b>One folder.</b> Everybody sees every tower, and nothing has to be put together.', '<b>A worktree each.</b> Nobody treads on yours. At the end you put them together.', '<b>A sandbox each.</b> Whoever throws sand about does it in there.'];
const put = (cls, x, y, w, inner, more = '') => `<i class="hwy__p ${cls}" style="left:${x - w / 2}px;bottom:${H - y}px;width:${w}px"${more}>${inner}</i>`;
const parasol = (x, y, s, a, b) => `<g transform="translate(${x} ${y}) rotate(-9) scale(${s})"><path d="M0 0v-170" stroke="#fff" stroke-width="7"/><path d="M-104-150q18-70 104-74 86 4 104 74z" fill="${a}"/><path d="M-62-150q6-60 62-74-26 24-28 74zM28-150q2-50-28-74 56 14 62 74z" fill="${b}"/></g>`;
const BACK = `<svg class="hwy__v" viewBox="-1300 0 2600 ${H}" aria-hidden="true"><path d="M-1300-200h2600v900h-2600z" fill="var(--sky)"/><circle cx="560" cy="92" r="46" fill="var(--sun)"/>${[[-820, 96, 1.1], [-420, 60, 0.8], [900, 120, 1]].map(([x, y, s]) => `<path transform="translate(${x} ${y}) scale(${s})" d="M-60 20a24 24 0 0 1 4-46 36 36 0 0 1 66-10 28 28 0 0 1 40 26 18 18 0 0 1-4 30z" fill="var(--cloud)"/>`).join('')}
  <path d="M-1300 236h2600v200h-2600z" fill="var(--sea)"/><path transform="translate(-660 238)" d="M-34 0h68l-12 18h-44zM-2-6v-66l44 60zM-8-8l-28-6 28-40z" fill="#fff"/><g class="hwy-surf">${[266, 300, 336].map((y, r) => `<path d="M-1400 ${y}${'q22-12 44 0t44 0'.repeat(32)}" fill="none" stroke="#fff" stroke-width="${3 + r}" stroke-linecap="round" stroke-dasharray="${60 + r * 30} ${90 - r * 14}" opacity="${0.35 + r * 0.15}"/>`).join('')}</g>
  <path d="M-1300 372q320-26 650-6t660-4 640 8 650-6v240h-2600z" fill="#fff" opacity=".75"/><path d="M-1300 384q320-26 650-6t660-4 640 8 650-6v240h-2600z" fill="var(--sand)"/>${parasol(-960, 452, 1.1, '#e2503f', '#fff')}${parasol(960, 446, 1.2, '#2f8f8a', '#fff')}${Array.from({ length: 70 }, (_, i) => `<circle cx="${(hash(i, 5) * 2560 - 1280).toFixed(0)}" cy="${(400 + hash(i, 6) * 190).toFixed(0)}" r="${2 + hash(i, 7) * 3}" fill="var(--sand-2)"/>`).join('')}</svg>`;
const BOX = '<svg viewBox="0 0 146 64" aria-hidden="true"><path d="M0 16h146v48H0z" fill="#c9834a"/><path d="M0 16h146v7H0zM0 38h146v5H0z" fill="#a9652f"/><path d="M0 10h16v54H0zM130 10h16v54h-16z" fill="#8f5527"/></svg>';
const tower = (i) => `<g class="hwy-t"><path class="hwy-t__b"/><path class="hwy-t__s"/><path class="hwy-t__d"/><g class="hwy-t__f"><path d="M0 0v-46" stroke="#7a5138" stroke-width="5" stroke-linecap="round"/><path d="M2-46h42l-11 13 11 13H2z" fill="${coat(TEN[i])}"/></g></g>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'All in one folder, or one each. You&nbsp;choose.', p: 'Let your agents build together, or give each a Git worktree or a sandbox of its own. For every job, the way you&nbsp;like.' })}
  <div class="hwy"><div class="hwy__w">${BACK}<svg class="hwy__v" viewBox="-1300 0 2600 ${H}" aria-hidden="true">${[4, 7, 5, 3, 6, 1, 8, 2, 0, 9].map((i) => tower(i).replace('<g class="hwy-t">', `<g class="hwy-t" data-i="${i}">`)).join('')}</svg>
    ${TEN.map((who, i) => put('hwy__a', 0, SAND, 74, bot(who, '<g class="hwy-spade"><path d="M83 96v-34" stroke="#7a5138" stroke-width="6" stroke-linecap="round"/><path d="M71 62q0-26 12-30 12 4 12 30z" fill="#e2503f"/></g>'), ` data-i="${i}"`)).join('')}${OWN.map(([x], i) => put('hwy__b', x - 22, SAND + 40, 146, BOX, ` data-i="${i}"`)).join('')}<svg class="hwy__v hwy__fly" viewBox="-1300 0 2600 ${H}" aria-hidden="true">${'<circle r="5"/>'.repeat(16)}</svg></div></div>
  <div class="hwy__say"><div role="group" aria-label="How they share your code">${['One folder', 'A worktree each', 'A sandbox each'].map((x, i) => `<button type="button" aria-pressed="${i === 0}">${x}</button>`).join('')}</div><p>${SAYS[0]}</p></div>`;

const EACH = 4.6, n1 = (v) => v.toFixed(1);
export function mount(el) {
  const by = (s) => [...el.querySelectorAll(s)].sort((a, b) => a.dataset.i - b.dataset.i), towers = by('.hwy-t').map((g) => [...g.children]), folk = by('.hwy__a'), boxes = by('.hwy__b'), grains = [...el.querySelectorAll('.hwy__fly circle')], buttons = [...el.querySelectorAll('.hwy__say button')], text = el.querySelector('.hwy__say p');
  let way = 0, since = 0, hold = 0, apart = 0, box = 0, first = true;
  const show = () => { press(buttons, way); say(text, SAYS[way]); }, go = (n, mine) => { way = n; since = 0; hold = mine ? 5 : 0; first = false; if (STILL) { apart = n ? 1 : 0; box = n === 2 ? 1 : 0; } show(); scene.redraw(); };
  buttons.forEach((b, i) => { b.onclick = () => { text.setAttribute('aria-live', 'polite'); go(i, true); }; });
  function frame(t, dt) {
    if (!STILL) { since += dt; if (since > EACH + hold) { go((way + 1) % 3); return; } const k = 1 - Math.exp(-dt * 5.5); apart += ((way ? 1 : 0) - apart) * k; box += ((way === 2 ? 1 : 0) - box) * (1 - Math.exp(-dt * 9)); }
    TEN.forEach((_, i) => {
      // They dig at it all the time; at the start the towers come out of the bucket one after another. The last tower is new, and all of them look.
      const pop = STILL ? 1 : first ? clamp((since - i * 0.09) / 0.32) : 1, up = pop < 1 ? ease(pop) * (1 + Math.sin(pop * Math.PI) * 0.16) : 1, grow = way === 0 && i === 4 && !STILL ? 0.8 + 0.2 * ease((since - 1.5) / 0.4) : 1;
      const [x0, h0, w0] = ONE[i], [x1, h1, w1] = OWN[i], x = lerp(x0, x1, apart), w = lerp(w0, w1, apart) / 2, h = Math.max(1, lerp(h0 * grow, h1, apart) * up), top = SAND - h, [body, shade, door, flag] = towers[i], c = (w * 2 + 12) / 5, l = x - w - 6;
      body.setAttribute('d', `M${n1(l - 6)} ${SAND + 8}L${n1(l + 6)} ${n1(top + 16)}H${n1(l)}V${n1(top)}h${n1(c)}v8h${n1(c)}v-8h${n1(c)}v8h${n1(c)}v-8h${n1(c)}V${n1(top + 16)}H${n1(x + w)}L${n1(x + w + 12)} ${SAND + 8}Z`);
      shade.setAttribute('d', `M${n1(x + w * 0.45)} ${n1(top + 16)}H${n1(x + w)}L${n1(x + w + 12)} ${SAND + 8}H${n1(x + w * 0.55)}Z`); door.setAttribute('d', h > 60 ? `M${n1(x - 9)} ${n1(top + 58)}v-14q9-16 18 0v14z${h > 150 ? `M${n1(x - 9)} ${n1(top + 108)}v-14q9-16 18 0v14z` : ''}` : ''); flag.style.transform = `translate(${n1(x)}px, ${n1(top + 6)}px) scale(${up.toFixed(2)}) skewY(${n1(Math.sin(t * 6 + i) * 6)}deg)`;
      const wild = i === WILD ? box : 0, look = way === 0 && since > 1.5 && since < 3 && i !== 4 ? 1 : 0, [cx, cy] = CREW[i], ax = lerp(cx, x1 - 62, apart), ay = lerp(cy, 6, apart), dig = Math.abs(Math.sin(t * (wild > 0.5 ? 13 : 4.4) + i * 1.9)); at(folk[i], `translate(${n1(ax)}px, ${n1(ay - (look ? Math.abs(Math.sin(t * 10 + i)) * 16 : dig * (wild > 0.5 ? 12 : 4)))}px) rotate(${n1(look ? 0 : (dig - 0.5) * (wild > 0.5 ? 26 : 9))}deg)`); folk[i].style.zIndex = ay < -20 ? 1 : 3;
      at(boxes[i], `translateY(${n1((1 - box) * 170)}px)`);
    });
    // The sand one of them throws: it goes up, and comes down in the same box.
    grains.forEach((g, i) => { const q = STILL ? (i + 0.5) / 16 : (t * 1.3 + i / 16) % 1, [x] = OWN[WILD], side = (hash(i, 3) - 0.5) * 104; g.style.opacity = box > 0.6 && q > 0.02 ? 1 : 0; g.style.transform = `translate(${n1(x - 22 + side * (0.4 + q * 0.6))}px, ${n1(SAND - 10 - Math.sin(q * Math.PI) * (90 + hash(i, 4) * 120))}px)`; });
  }
  const scene = timeline({ el: el.querySelector('.hwy'), frame }); show(); scene.redraw();
}
