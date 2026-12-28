// A second opinion as a balance: one question on top, the agent you asked underneath, and every piece of evidence is a weight. What it
// could not check lies on the ground, where it counts for nothing. Take a weight off and the answer goes with it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { who } from './read.js';

/** `side` is where the evidence pushes the answer: 1 is "Not yet", -1 is "Yes". */
const ASKED = [
  { about: 'About a change', by: 'codex', name: 'Codex', q: 'Is the retry in charge() safe to run twice?', side: 1,
    found: [['payments/charge.ts:88', 'Retries without an idempotency key'], ['providerClient.ts:41', 'Times out after the request is sent']],
    open: 'Whether the provider dedupes by order id', answer: ['Not safe yet.', 'A timeout after the provider accepts the first call can lead to a second charge.'] },
  { about: 'About a plan', by: 'claude', name: 'Claude', q: 'Will old links still work after step 4?', side: -1,
    found: [['plan.md, step 4', 'The old addresses stay in the table'], ['routes/legacy.ts:12', 'Sends each old address to its new page']],
    open: 'Whether partners copied the old addresses', answer: ['Yes, they will.', 'The plan keeps the old addresses, and the code already sends them on.'] },
];
const HALF = ['Half an answer.', 'One reason alone doesn’t settle it.'], NONE = ['No answer.', 'Nothing in your files says so, one way or the other.'], WAIT = ['Reading your files.', 'It can look at everything and change nothing.'];
const said = ([a, b]) => `<b>${a}</b> ${b}`, TURN = 13, FALL = [1.5, 2.6], OPEN = 3.7, SAID = 4.4, LEAN = 4;

const weight = ([where, what]) => `<button type="button" aria-pressed="true"><code>${where}</code><span>${what}</span></button>`;
export const html = `<div class="so" data-side="1"><div class="so__k" role="group" aria-label="What you ask about">${ASKED.map((a, i) => `<button type="button" aria-pressed="${!i}">${a.about}</button>`).join('')}</div>
  <p class="so__q ed-reserve"><span>${ASKED[0].q}</span>${reserveHTML(ASKED.map((a) => a.q))}</p>
  <div class="so__s"><div class="so__b" style="--lean: ${LEAN}deg"><b>Yes</b><b>Not yet</b><div class="so__w">${ASKED[0].found.map(weight).join('')}</div></div><p class="so__m">${ASKED.map((a) => who(a.by)).join('')}</p></div>
  <div class="so__g"><p class="so__o"><b>Not checked</b><span>${ASKED[0].open}</span></p><p class="so__n"><b>${ASKED[0].name}</b> · Second opinion · read-only</p></div>
  <p class="so__a ed-reserve"><span>${said(ASKED[0].answer)}</span>${reserveHTML([...ASKED.map((a) => a.answer), HALF, NONE, WAIT].map(said))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.so'), keys = [...el.querySelectorAll('.so__k button')], question = el.querySelector('.so__q span'), beam = el.querySelector('.so__b'), weights = [...el.querySelectorAll('.so__w button')], marks = [...el.querySelectorAll('.so__m .mk')], open = el.querySelector('.so__o'), name = el.querySelector('.so__n b'), says = el.querySelector('.so__a span');
  let now = -1, held = false, lean = STILL ? LEAN : 0, speed = 0, shown = ''; const off = new Set();
  const show = (i) => {
    if (now === i) return; now = i; const a = ASKED[i]; off.clear(); press(keys, i); el.dataset.side = a.side;
    set(question, a.q); set(name, a.name); set(open.lastElementChild, a.open); marks.forEach((m, k) => { m.hidden = k !== i; });
    weights.forEach((w, k) => { set(w.firstElementChild, a.found[k][0]); set(w.lastElementChild, a.found[k][1]); w.setAttribute('aria-pressed', 'true'); });
  };
  const scene = timeline({ el, len: Infinity, still: SAID + 1, frame(t, dt) {
    if (!held && !STILL) show(Math.floor(t / TURN) % ASKED.length); else if (now < 0) show(0);
    const at = held || STILL ? 99 : t % TURN, a = ASKED[now], on = weights.filter((w, k) => !off.has(k) && at > FALL[k] + 0.35).length;
    weights.forEach((w, k) => { const v = ease((at - FALL[k]) / 0.4), up = off.has(k); w.style.opacity = up ? 0.55 : v; w.style.transform = `translateY(${up ? -46 : ((v - 1) * 64).toFixed(1)}px)`; });
    const v = ease((at - OPEN) / 0.5); open.style.opacity = v; open.style.transform = `translateY(${((1 - v) * -16).toFixed(1)}px)`;
    // The beam swings a little before it rests, like the real thing.
    const to = (a.side * LEAN * on) / 2; if (STILL) lean = to; else { speed += ((to - lean) * 46 - speed * 5.2) * dt; lean = clamp(lean + speed * dt, -8, 8); }
    beam.style.setProperty('--lean', `${lean.toFixed(2)}deg`);
    const text = said(at < SAID ? WAIT : on === 2 ? a.answer : on ? HALF : NONE); if (text !== shown) { shown = text; says.innerHTML = text; }
  } });
  const hold = () => { held = true; says.setAttribute('aria-live', 'polite'); };
  keys.forEach((key, i) => { key.onclick = () => { hold(); show(i); scene.redraw(); }; });
  weights.forEach((w, k) => { w.onclick = () => { hold(); if (!off.delete(k)) off.add(k); w.setAttribute('aria-pressed', String(!off.has(k))); scene.redraw(); }; });
}
