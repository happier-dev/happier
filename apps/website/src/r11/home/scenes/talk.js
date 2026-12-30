// The kitchen bin of a shared flat. "Somebody should take that out", says everybody, and puts one more thing on top. Pick the sentence and make
// it a task: an agent carries it down, shows you first, and then it stands in the same conversation for everybody.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, outExpo, set, timeline } from '../../scenes/scene.js';
import { arm, arms, at, figure, stage } from './crew/parts.js';

const H = 520, FLOOR = 470, BIN = 14, BIG = 1.32;
/** [who, where they stand, what they say, what they put on top, how tall that is] */
const TALK = [
  ['ben', -206, 'The bin is full.', '<rect x="-52" y="-15" width="104" height="15" rx="2" fill="#e9c48d"/><path d="M-52-10h104" stroke="#c99a5c" stroke-width="2"/><circle cx="-14" cy="-7" r="3" fill="#d8483b"/>', 15],
  ['priya', 240, 'Somebody should take that out.', '<path d="M-30-40l5-8h50l5 8v40h-60z" fill="#fffaf0"/><path d="M-30-40h60" stroke="#c9bda6" stroke-width="2"/><rect x="-30" y="-28" width="60" height="17" fill="#7dabea"/>', 48],
  ['jules', -350, 'Somebody really should.', '<path d="M-38 0q-6-22 8-22h60q14 0 8 22z" fill="#b9bec8"/><path d="M-30-22q4-9 13 0 4-9 13 0 4-9 13 0 4-9 13 0" fill="none" stroke="#959ba8" stroke-width="3"/>', 26],
  ['jonas', 372, 'True.', '<path d="M-13 0v-44l6-8v-12H7v12l6 8V0z" fill="#5cae70"/><rect x="-13" y="-32" width="26" height="17" fill="#fffaf0"/><rect x="-8" y="-69" width="16" height="7" rx="2" fill="#e8a13a"/>', 69],
];
const HEAP = '<path d="M-54 6q-12-30 12-36 8-24 34-16 24-14 38 8 28 2 22 44z" fill="#4a4f5e"/><path d="M-30-24l16 10M8-34l-4 16" stroke="#6a7080" stroke-width="4" stroke-linecap="round"/><path d="M26-34q22-20 34-2-6 16-26 12z" fill="#ffc93c"/><path d="M-46-20l-22-12 6-8 24 12z" fill="#f2ead8"/>';
const BINS = `<path d="M-50-150H50L42 0h-84z" fill="var(--bin)"/><path d="M-28-126l4 104M0-126v104M28-126l-4 104" stroke="#000" stroke-opacity=".13" stroke-width="6" stroke-linecap="round"/><rect x="-57" y="-160" width="114" height="17" rx="7" fill="var(--bin-2)"/>`;
const BAG = '<path d="M0 0c-44 0-58-34-46-66 8-22 28-32 40-44h12c12 12 32 22 40 44C58-34 44 0 0 0z" fill="#3a3f4c"/><path d="M-10-108l-10-22 14 8 6-14 6 14 14-8-10 22z" fill="#4b5160"/><path d="M-28-58q6-16 18-24" fill="none" stroke="#666d7e" stroke-width="5" stroke-linecap="round"/>';
const tiles = Array.from({ length: 21 }, (_, i) => `M${-1000 + i * 100} 60V330`).join('') + [60, 127, 195, 262].map((y) => `M-1000 ${y}H1000`).join('');
const KITCHEN = `<path d="${tiles}" stroke="var(--line)" stroke-width="3"/><path d="M-1000 318H1000v22H-1000z" fill="var(--top)"/><path d="M-1000 340H1000v${FLOOR - 368}H-1000z" fill="var(--front)"/><path d="${Array.from({ length: 11 }, (_, i) => `M${-1000 + i * 200} 340V${FLOOR - 28}M${-1000 + i * 200 + 84} 362h32`).join('')}" stroke="var(--line)" stroke-width="5" stroke-linecap="round"/>
  <path d="M-1000 ${FLOOR - 28}H1000V${H}H-1000z" fill="var(--floor)"/><g transform="translate(-600 318)"><path d="M-40 0h80l-8-64h-64z" fill="#d8574b"/><path d="M36-50q30 0 24 22-6 14-28 12M-34-52l-28-16" fill="none" stroke="#b8423a" stroke-width="9" stroke-linecap="round"/><path d="M-30-64q30-18 60 0z" fill="#b8423a"/></g><g transform="translate(600 318)"><path d="M-70 0v-10h140V0z" fill="#8d95a6"/><path d="M0-10v-88q0-26 26-26t26 26v12" fill="none" stroke="#c4c9d4" stroke-width="11" stroke-linecap="round"/></g><g transform="translate(-820 318)"><rect x="-30" y="-46" width="60" height="46" rx="5" fill="#4f9a57"/><path d="M0-46c-30-14-40-44-34-70 22 12 34 40 34 70zm0 0c30-10 44-36 42-64-26 8-42 34-42 64z" fill="#6bb86f"/></g><g transform="translate(800 318)"><rect x="-54" y="-84" width="108" height="84" rx="9" fill="#ece7da"/><rect x="-42" y="-72" width="66" height="54" rx="5" fill="#2b2f3a"/><circle cx="38" cy="-62" r="5" fill="#d8483b"/></g>`;
const limbs = (id) => { const a = arms(id); return [0, 1].map(() => `<path fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round"/><circle r="${(a.w * 0.54).toFixed(1)}" fill="${a.hand}"/>`).join(''); };
const actor = (id) => `<g class="tlk__p"><g>${figure(id)}</g>${limbs(id)}</g>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'You talked about it.<br>Now it gets&nbsp;done.', p: 'Pick what was said and make it a task. An agent does it, you see the answer first, and then it stands in the same conversation for&nbsp;everybody.' })}
  ${stage('tlk', H, `${KITCHEN}<g transform="translate(${BIN} ${FLOOR + 8}) scale(${BIG})"><g class="tlk__in">${HEAP}</g>${BINS}<g class="tlk__tower">${TALK.map(([, , , d]) => `<g>${d}</g>`).join('')}</g></g>${TALK.map(([who]) => actor(who)).join('')}<g class="tlk__bag">${BAG}</g>${actor('codex')}`,
    `${TALK.map(([, x, text], i) => `<p class="tlk__b tlk__b--${x < 0 ? 'l' : 'r'}" style="${at(x, [182, 150, 104, 82][i])}">${text}</p>`).join('')}<p class="tlk__a" style="${at(-84, 208)}"><em>Only you see this</em>It’s out, and there’s a new bag in it.</p>`)}
  <div class="tlk__q"><button type="button">Make it a task</button><p>The task quotes only the messages you picked. An agent can take it, a whole crew or somebody from your&nbsp;team.</p></div>`;

/** Everybody says something and puts something on top; it is picked and made a task; carried out; shown to you; posted. Seconds. */
const SAY = [0.05, 0.95, 1.8, 2.5], PUT = 0.5, PICK = 3.5, GO = 4.6, GRAB = 5.1, OUT = 6, BACK = 6.9, SHOW = 7.2, POST = 8.9, END = 11.6;
export function mount(el) {
  const box = el.querySelector('.tlk'), actors = [...el.querySelectorAll('.tlk__p')], things = [...el.querySelectorAll('.tlk__tower > g')], tower = el.querySelector('.tlk__tower'), inside = el.querySelector('.tlk__in'), bag = el.querySelector('.tlk__bag'), bubbles = [...el.querySelectorAll('.tlk__b')], answer = el.querySelector('.tlk__a'), note = answer.firstElementChild, button = el.querySelector('.tlk__q button'), robot = actors[4];
  let from = 0, step = -1;
  const pose = (node, id, x, y, tilt, l, r) => { const [body, a, ha, b, hb] = node.children, look = arms(id); body.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${tilt.toFixed(1)})`); for (const [p, h, s, [hx, hy]] of [[a, ha, -1, l], [b, hb, 1, r]]) { p.setAttribute('d', arm(x + s * look.dx, y + look.dy, hx, hy, look.long, s)); h.setAttribute('cx', hx.toFixed(1)); h.setAttribute('cy', hy.toFixed(1)); } };
  const scene = timeline({ el: box, still: 7.8, frame(t) {
    let v = t - from; if (v > END && !STILL) { from = t; v = 0; }
    const now = v < PICK ? 0 : v < SHOW ? 1 : v < POST ? 2 : 3; if (now !== step) { step = now; box.dataset.step = now; set(button, ['Make it a task', 'On its way', 'Post it', 'Say it again'][now]); button.setAttribute('aria-disabled', String(now === 1)); set(note, now === 3 ? 'Codex, in the same conversation' : 'Only you see this'); }
    // The tower: each new thing makes all of it sway.
    let top = -178, last = -9; TALK.forEach(([, , , , tall], i) => { const u = clamp((v - SAY[i]) / PUT); if (u >= 1) last = SAY[i] + PUT; const gone = v > GRAB + 0.15; things[i].style.opacity = u > 0.02 && !gone ? 1 : 0; const [, hx] = TALK[i], k = ease(u); things[i].setAttribute('transform', `translate(${(lerp((hx - BIN) / BIG, [4, -6, 7, -3][i], k)).toFixed(1)} ${(lerp(-150, top, k) - Math.sin(k * Math.PI) * 70).toFixed(1)}) rotate(${(lerp(i % 2 ? 40 : -40, [-3, 4, -5, 6][i], k)).toFixed(1)})`); top -= tall; });
    const sway = v < GRAB ? Math.sin(v * 7) * (1.2 + 5 * Math.max(0, 1 - (v - last) / 0.9)) : 0; tower.setAttribute('transform', `rotate(${sway.toFixed(2)} 0 -170)`);
    inside.setAttribute('transform', 'translate(0 -152)'); inside.style.opacity = v > GRAB + 0.15 ? 0 : 1;
    // Those who say it: a hand goes out to put something down, and then they nod.
    TALK.forEach(([who, x], i) => { const s = Math.sign(BIN - x), u = clamp((v - SAY[i] + 0.1) / PUT), reach = Math.sin(clamp(u) * Math.PI), nod = v < PICK && v > SAY[i] ? Math.sin(v * 9 + i) * 2.4 : 0, joy = v > POST ? Math.abs(Math.sin(v * 9 + i)) : 0, y = FLOOR - 4 - joy * 12, hang = (side) => [x + side * 34, y - 62 - joy * 152]; const out = [x + s * lerp(34, 92, reach), y - 62 - joy * 152 - reach * 96]; pose(actors[i], who, x, y, nod, s < 0 ? out : hang(-1), s < 0 ? hang(1) : out); });
    // The one who does it.
    const comes = ease((v - GO + 0.5) / (GRAB - GO + 0.4)), goes = ease((v - GRAB - 0.2) / (OUT - GRAB - 0.2)), returns = ease((v - OUT - 0.1) / (BACK - OUT - 0.1)), carries = v > GRAB && v < OUT + 0.1, rx = v < OUT ? lerp(lerp(1150, BIN + 124, comes), 1200, goes) : lerp(1200, BIN + 128, returns), going = (v > GO - 0.5 && v < GRAB) || (v > GRAB + 0.2 && v < BACK), bob = going ? Math.abs(Math.sin(v * 17)) * 8 : v > POST ? Math.abs(Math.sin(v * 9 + 4)) * 14 : 0, ry = FLOOR + 22 - bob, proud = v > BACK;
    robot.style.opacity = v > GO - 0.5 ? 1 : 0; pose(robot, 'codex', rx, ry, going ? (v < GRAB || v > OUT ? -5 : 7) : 0, proud ? [rx - 54, ry - (v > POST ? 142 : 104)] : [rx - 30, ry - (carries ? 112 : 44)], proud ? [rx + 42, ry - (v > POST ? 142 : 40)] : [rx + 20, ry - (carries ? 116 : 44)]);
    bag.style.opacity = v > GRAB && v < OUT + 0.1 ? 1 : 0; const lift = outExpo((v - GRAB) / 0.5); bag.setAttribute('transform', `translate(${lerp(BIN, rx - 38, lift).toFixed(1)} ${(lerp(FLOOR - 60, ry - 36, lift)).toFixed(1)}) rotate(${(Math.sin(v * 12) * 6).toFixed(1)}) scale(1.4)`);
    bubbles.forEach((b, i) => { b.toggleAttribute('data-on', v > SAY[i] && v < GO + 0.1); b.toggleAttribute('data-picked', v > PICK + i * 0.09 && i < 3); }); answer.toggleAttribute('data-on', v > SHOW);
  } });
  /** The button does the next step: make it a task, post what came back, or start again. */
  button.addEventListener('click', () => { if (step === 1) return; const to = [PICK + 0.01, 0, POST + 0.01, 0][step]; if (STILL) from = scene.t - [SHOW + 0.6, 0, POST + 1, SAY[3] + 1][step]; else from = scene.t - to; scene.redraw(); });
  return scene;
}
