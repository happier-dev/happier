// A wall full of cuckoo clocks. Ask one something: the flap opens, the bird says it, the flap is shut before anybody has seen what is inside. Maya has
// climbed on a chair to look, as everybody has once. Ask for the password, and they all tell you: cuckoo.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { actor, at, isAgent, keys, line, logo, n1, on, put, quote, rig, say, stage } from './parts.js';

const H = 540, FLOOR = 486;
/** [x, y of the roof's tip, logo, its colour, wood, question, answer, who asks] */
const CLOCKS = [[-32, 34, 'postgres', '#336791', '#8a5a3a', 'Orders on Saturday?', '184!', 1], [-330, 84, 'github', '#1c1b1f', '#6f4a34', 'Is it merged?', 'At 9:12.', 1], [270, 92, 'cloudflare', '#e87b1c', '#7b5238', 'Is the page live?', 'It is!', 2], [-600, 40, 'redis', '#d0382b', '#8a5a3a', 'Carts right now?', '31!', 3], [560, 44, 'sentry', '#4b3a68', '#6f4a34', 'Anything new?', 'Two errors.', 2], [-870, 100, 'mysql', '#1f6f8b', '#7b5238', 'Who’s waiting?', 'Mrs. Lind!', 3], [850, 104, 'vercel', '#17161a', '#8a5a3a', 'Is the preview up?', 'It’s up!', 4], [-1150, 46, 'supabase', '#2a9d6a', '#6f4a34', 'New sign-ups?', 'Nine!', 3], [1130, 48, 'hetzner', '#c5251f', '#7b5238', 'How many servers?', 'Three!', 4]];
const FOLK = [['maya', 96, 0.92], ['codex', -210, 1.05], ['claude', 392, 1.05], ['ben', -720, 0.95], ['antigravity', 748, 1.05]], CHAIR = 78;
const BIRD = '<g class="ck-bird" style="visibility:hidden"><path d="M0 16v16" stroke="#8f95a1" stroke-width="5"/><path d="M-20 4q-14 2-22 12 12 4 24-4z" fill="#d99c2b"/><path d="M-22 2q0-20 20-22 22 0 24 20 0 18-22 18T-22 2z" fill="#f7c93c"/><circle cx="6" cy="-7" r="3.200" fill="#221d1b"/><path class="ck-beak" d="M20-6l17 3-17 7z" fill="#e2543f"/><path d="M-12 2q10 10 18-2" fill="none" stroke="#d99c2b" stroke-width="4" stroke-linecap="round"/><path d="M-4-20q-2-10 6-11 0 6 4 11z" fill="#e2543f"/></g>';
const cone = (x, l) => `<path d="M${x} 176v${l}" stroke="#b99a5a" stroke-width="2.500" stroke-dasharray="4 3"/><path d="M${x} ${174 + l}q12 6 9 24-4 14-9 18-5-4-9-18-3-18 9-24z" fill="#5b3b27"/><path d="M${x - 8} ${186 + l}h16M${x - 9} ${195 + l}h18" stroke="#8a5f42" stroke-width="2"/>`;
const clock = ([x, y, id, ink, wood], i) => `<g transform="translate(${x} ${y})"><g class="ck-pend"><path d="M0 150v84" stroke="#b98a3c" stroke-width="5"/><circle cx="0" cy="240" r="15" fill="#e0b04e"/><circle cx="0" cy="240" r="7" fill="#c08f34"/></g>${cone(-34, 26 + (i * 17) % 40)}${cone(34, 58 - (i * 13) % 40)}
    <path d="M-62 62h124v116h-124z" fill="${wood}"/><path d="M-62 62h124v116h-124z" fill="#000" opacity=".12"/><path d="M-54 66h108v104h-108z" fill="${wood}"/><path d="M-90 70L0-4 90 70 78 84 0 20-78 84z" fill="${wood}"/><path d="M-90 70L0-4 90 70l-6 7L0 8-84 77z" fill="#fff" opacity=".18"/><path d="M-12-2q-2-22 12-28 14 6 12 28L0 10z" fill="#5c8f4e"/><path d="M-10 2q-24-4-30 12 18 8 30-6zM10 2q24-4 30 12-18 8-30-6z" fill="#6da25c"/>
    <path d="M-19 74V52a19 19 0 0 1 38 0v22z" fill="#1c120c"/>${BIRD}<g class="ck-flap"><path d="M-19 74V52a19 19 0 0 1 38 0v22z" fill="#d9b06a"/><path d="M0 34v40M-19 58h38" stroke="#a97f3e" stroke-width="2.500"/><circle cx="12" cy="62" r="2.800" fill="#5b3b27"/></g>
    <circle cx="0" cy="124" r="38" fill="#fff8ea"/><circle cx="0" cy="124" r="38" fill="none" stroke="#5b3b27" stroke-opacity=".5" stroke-width="4"/>${Array.from({ length: 12 }, (_, k) => `<path d="M0 90v5" transform="rotate(${k * 30} 0 124)" stroke="#5b3b27" stroke-width="${k % 3 ? 2 : 4}"/>`).join('')}${logo(id, 0, 124, 38, ink)}</g>`;
const ROOM = `<path d="M-1300 0h2600v${FLOOR}h-2600z" fill="var(--wall)"/>${Array.from({ length: 19 }, (_, i) => `<path d="M${-1300 + i * 140} 0h70v${FLOOR}h-70z" fill="var(--stripe)"/>`).join('')}<g fill="none" stroke="var(--sprig)" stroke-width="3" stroke-linecap="round">${Array.from({ length: 74 }, (_, i) => `<path transform="translate(${-1265 + (i % 37) * 70} ${i < 37 ? 96 + (i % 2) * 150 : 330 + (i % 2) * 60})" d="M0 12V-4M0 2q-9-1-10-10 9 0 10 10M0 2q9-1 10-10-9 0-10 10"/>`).join('')}</g><path d="M-1300 ${FLOOR - 26}h2600v26h-2600z" fill="var(--skirt)"/><path d="M-1300 ${FLOOR}h2600v80h-2600z" fill="var(--floor)"/><path d="M-1300 ${FLOOR + 26}h2600" stroke="var(--floor-2)" stroke-width="3"/>`;
const SEAT = `<g transform="translate(96 ${FLOOR + 22})"><path d="M-36-${CHAIR - 6}V0M36-${CHAIR - 6}V0M-36-26h72" stroke="#7d5232" stroke-width="9" stroke-linecap="round"/><path d="M-48-${CHAIR + 4}h96v13h-96z" fill="#a8703f"/></g>`;
const SAYS = ['<b>You get the answer.</b> The computer that holds the login asked for it, and the login stayed&nbsp;inside.', '<b>And the password?</b> Cuckoo. It is in there, and it never comes&nbsp;out.'];

export const html = `<div class="ck">${stage(H, `${ROOM}${CLOCKS.map((c, i) => `<g class="ck-c" data-i="${i}">${clock(c, i)}</g>`).join('')}${SEAT}${FOLK.map(([id, x, k], i) => actor(id, { x, y: FLOOR + 24 - (i ? 0 : CHAIR), k, cls: `ck-p ck-p--${i}`, ...(i ? {} : { l: [-40, -196], r: [10, -204] }) })).join('')}`,
  `${CLOCKS.map(([x, y, , , , ask, answer], i) => `<button type="button" class="sa-at ck__b" style="${at(x, y + 118)}" aria-label="Ask: ${ask}"></button>${quote('ck-a', x, y + 34, answer)}`).join('')}${FOLK.map(([id, x], i) => (i ? quote('ck-w', x, FLOOR + 24 - (isAgent(id) ? 190 : 226), 'Orders?') : '')).join('')}`)}
  ${keys('Ask the wall', ['Ask something', 'What’s the password?'])}${line(SAYS[0], SAYS)}</div>`;

const ORDER = [0, 2, 1, 4, 3, 6, 5, 8, 7], EACH = 1.55;
export function mount(host) {
  const el = host.querySelector('.ck'), clocks = [...el.querySelectorAll('.ck-c')].map((g) => ({ bird: g.querySelector('.ck-bird'), flap: g.querySelector('.ck-flap'), pend: g.querySelector('.ck-pend'), from: -9, open: null })), answers = [...el.querySelectorAll('.ck-a')], wants = [null, ...el.querySelectorAll('.ck-w')], folk = FOLK.map(([id], i) => rig(el.querySelector(`.ck-p--${i}`), id)), text = el.querySelector('.sa-say > span'), buttons = [...el.querySelectorAll('.sa-k button')];
  let now = 0, next = 0.15, turn = 0, all = -9, asker = 0, since = -9;
  const ask = (i, mine) => { const [, , , , , q, a, who] = CLOCKS[i]; all = -9; clocks.forEach((c, k) => { if (k !== i && now - c.from > 0.9) c.from = -9; }); answers[i].textContent = a; wants[who].textContent = q; asker = who; since = now; clocks[i].from = now + 0.38; next = now + (mine ? 3.4 : EACH); say(text, SAYS[0]); };
  const cuckoo = () => { all = now; asker = 0; next = now + 3.6; answers.forEach((a) => { a.textContent = 'Cuckoo!'; }); clocks.forEach((c, i) => { c.from = now + 0.25 + (i % 5) * 0.05; }); say(text, SAYS[1]); };
  el.querySelectorAll('.ck__b').forEach((b, i) => { b.onclick = () => { ask(i, true); if (STILL) frame(0, 0); }; });
  buttons[0].onclick = () => { ask(ORDER[turn++ % 9], true); if (STILL) frame(0, 0); }; buttons[1].onclick = () => { cuckoo(); if (STILL) frame(0, 0); };
  function frame(t) {
    now = t; if (!STILL && t > next) { turn += 1; if (turn % 6 === 5) cuckoo(); else ask(ORDER[(turn - 1) % 9]); }
    const everybody = t - all < 3;
    clocks.forEach((c, i) => { const w = STILL ? (c.from > -5 || everybody ? 0.6 : -1) : t - c.from, o = w < 0 ? 0 : ease(w / 0.12) * (1 - ease((w - (everybody ? 2.3 : 1.15)) / 0.12)), bob = o * Math.abs(Math.sin(w * 9)) * 5;
      if (o !== c.open || o) { c.open = o; put(c.flap, `translate(${n1(-19 * o)} 0) scale(${n1(1 - 1.35 * o)} 1)`); put(c.bird, `translate(${n1(o * 14)} ${n1(58 - bob + o * 4)}) scale(${(0.3 + o * 1.05).toFixed(2)})`); c.bird.style.visibility = o > 0.05 ? '' : 'hidden'; }
      put(c.pend, `rotate(${n1(Math.sin(t * (3.4 + (i % 3) * 0.35) + i) * 13)} 0 90)`); on(answers[i], 'data-on', o > 0.7); });
    wants.forEach((q, i) => q && on(q, 'data-on', i === asker && (STILL ? since > -5 : t - since > 0 && t - since < 1.35)));
    folk.forEach((p, i) => { const [id, x, k] = FOLK[i], speaks = i === asker && t - since < 0.5; if (i) { const s = isAgent(id) ? 1 : 0; p.pose({ x, y: FLOOR + 24 - (speaks ? Math.abs(Math.sin((t - since) * 12)) * 9 : 0), k, turn: Math.sin(t * 1.5 + i) * 1.3 + (everybody ? Math.sin(t * 7 + i) * 3 : 0), r: speaks || (t - since < 1.3 && i === asker) ? [44, s ? -128 : -190] : [40, s ? -18 : -56] }); return; }
      // Maya stands on tiptoe, and the flap is always faster.
      const start = everybody && t - all < 0.7 ? Math.sin((t - all) * 40) * 6 : 0; p.pose({ x: x - 16 + Math.sin(t * 1.1) * 10, y: FLOOR + 24 - CHAIR - Math.max(0, Math.sin(t * 2.2)) * 12, k, turn: -9 + Math.sin(t * 1.1) * 4 + start, l: [-46, -190], r: [-4, -204] }); });
  }
  if (STILL) { ask(0); } frame(0); timeline({ el, frame });
}
