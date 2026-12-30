// A fairground at night. A stopped computer is a bouncy castle without air: it lies there and does nothing. A message comes in, somebody turns
// on the pump, it stands up, an agent jumps in and works, and an hour after the last bounce the air goes out again. The second one doesn't
// exist yet: it comes out of its box, set up from a preset.
import { event, run as runHead, state } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { LAPTOP, ZZZ, badge, keys, robot } from './parts.js';

const msg = (at, me, text, time) => `<li data-at="${at}" data-on${me ? ' data-me' : ''}><span>${text}<time>${time}</time></span></li>`;
const CHAT = `<div class="ca__chat" data-kind="machine"><p class="ca__h">${badge('telegram')}<span><b>Fathom ops</b><small>@fathom_ops_bot</small></span></p><ol>
  ${msg(0, true, 'Heading out. If checkout acts up tonight, ask here.', '18:52')}${msg(1, true, 'Checkout returns 500s since the last deploy. Can you look?', '02:14')}${msg(2, false, 'Waking build-box. I’ll answer here when it’s up.', '02:14')}${msg(5, false, 'Found it: the 23:50 deploy rotated the Stripe webhook secret. I updated Production and checkout answers 200 again.', '02:19')}</ol></div>`;
const RUN = `<div class="aui ca__run" data-kind="preset" hidden>${runHead({ m: 'workflow', title: 'Nightly Workflow', sub: 'Schedule · 02:14', st: state({ idle: 'Waiting for a machine', run: 'Running', done: 'Finished' }) })}<div class="aui-body"><ol>
  ${[[1, 'Nightly Workflow is due', 'no machine from the preset was free'], [2, 'Asked Hetzner for a new machine', 'its progress shows here'], [4, 'New machine created and set up', 'node-22 preset'], [5, 'Claude ran the turn', 'result saved in the Run']].map(([at, text, detail]) => `<li data-at="${at}" data-on>${event({ g: 'circleCheck', text, detail })}</li>`).join('')}</ol></div></div>`;

/** A castle, 440 by 330: a cushion, a wall with a gate, four towers that hang when there is no air in them. */
const tower = (x, h, w, cls, c) => `<g class="cc-t ${cls}" style="transform-origin:${x + w / 2}px 290px"><path d="M${x} 290V${290 - h}h${w}v${h}z" fill="var(--${c})"/><path d="M${x + w * 0.62} 290V${290 - h}h${w * 0.38}v${h}z" fill="#000" opacity=".1"/>${Array.from({ length: Math.floor(h / 44) }, (_, i) => `<path d="M${x} ${290 - 22 - i * 44}q${w / 2} 12 ${w} 0" fill="none" stroke="#000" stroke-opacity=".12" stroke-width="3"/>`).join('')}<path d="M${x - 7} ${292 - h}q${w / 2 + 7}-14 ${w + 14} 0L${x + w / 2} ${290 - h - 62}z" fill="var(--c3)"/><circle cx="${x + w / 2}" cy="${290 - h - 62}" r="6" fill="var(--c2)"/></g>`;
const castle = (cls, name) => `<svg class="cc ${cls}" viewBox="0 -20 440 350" aria-hidden="true"><ellipse cx="220" cy="322" rx="216" ry="13" fill="#000" opacity=".16"/>${tower(44, 178, 56, 'a', 'c1')}${tower(340, 178, 56, 'b', 'c1')}
  <g class="cc-w" style="transform-origin:220px 290px"><path d="M84 290V150q17-15 34 0t34 0 34 0 34 0 34 0 34 0 34 0 34 0v140z" fill="var(--c2)"/><path d="M160 290v-62c0-74 120-74 120 0v62z" fill="#000" opacity=".22"/><rect x="146" y="118" width="148" height="34" rx="17" fill="#fffaf0"/><text x="220" y="141" text-anchor="middle" font-size="18" font-weight="600" fill="#33261a" font-family="Inter,sans-serif">${name}</text></g>
  <g class="cc-in"></g>${tower(8, 128, 62, 'a', 'c4')}${tower(370, 128, 62, 'b', 'c4')}<g class="cc-b" style="transform-origin:220px 322px"><path d="M4 322q-10-46 18-52h396q28 6 18 52z" fill="var(--c1)"/>${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M${22 + i * 68} 322v-50q34-12 60 0v50z" fill="${i % 2 ? 'var(--c2)' : 'var(--c4)'}" opacity=".9"/>`).join('')}</g></svg>`;
const flat = `<svg class="cc-flat" viewBox="0 0 300 60" aria-hidden="true"><path d="M8 56c-14-14 20-18 30-30s36 2 58-8 40-16 66-4 44-4 62 8 46 0 58 16 20 18 6 18z" fill="var(--c1)"/><path d="M52 56c8-24 26-20 48-28s30 14 28 28zM176 56c0-18 24-26 44-20s34 12 26 20z" fill="var(--c2)"/><path d="M96 30l22-22 10 18z" fill="var(--c3)"/></svg>`;
const BUNTING = `<svg class="ca__f" viewBox="-1300 0 2600 90" aria-hidden="true">${[-1300, -780, -260, 260, 780].map((x) => `<path d="M${x} 6Q${x + 260} 74 ${x + 520} 6" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="3"/>${Array.from({ length: 11 }, (_, i) => { const k = (i + 0.5) / 11, px = x + 520 * k, py = 6 + 136 * k * (1 - k); return `<path d="M${px - 14} ${py}l28 0-14 30z" fill="${['#e4574c', '#3f8fc4', '#fff6e2', '#4a9d6b'][i % 4]}"/>`; }).join('')}`).join('')}</svg>`;
const PUMP = `<svg class="ca__p" viewBox="0 0 150 90" aria-hidden="true"><path d="M44 58C24 62 20 78-6 76" fill="none" stroke="#5a5f6b" stroke-width="13"/><rect x="40" y="20" width="88" height="62" rx="10" fill="#d8483b"/><circle cx="72" cy="51" r="23" fill="#2b2f3a"/><g class="ca-fan"><path d="M72 51q-5-19 6-19 5 9-6 19zM72 51q19-5 19 6-9 5-19-6zM72 51q5 19-6 19-5-9 6-19zM72 51q-19 5-19-6 9-5 19 6z" fill="#c9ced8"/></g><path d="M104 36h14M104 45h14" stroke="#7d2219" stroke-width="4"/><circle class="ca-led" cx="111" cy="64" r="5"/></svg>`;

const STATE = ['Stopped', 'Starting', 'Online', 'An hour unused: stopped'];
export const html = `<div class="ca" data-kind="machine" data-state="2">${BUNTING}<div class="ca__s"><div class="ca__w">
    <div class="ca__m">${castle('cc--a', 'build-box')}<i class="ca__r" aria-hidden="true">${robot('claude')}</i>
      <div class="ca__box" aria-hidden="true"><b>node-22</b>preset</div>${PUMP}<p class="ca__o"><b>${mark('hetzner')}<span data-ca-name>build-box</span></b><span data-ca-state>Online</span></p></div>
    <div class="ca__2" aria-hidden="true">${flat}</div><div class="ca__3"><svg viewBox="-6 -20 170 150" aria-hidden="true">${LAPTOP}</svg>${ZZZ}<p>MacBook Pro.<br>Never woken.</p></div></div>
    <div class="ca__c">${CHAT}${RUN}</div></div>
  ${keys('What starts for the work', ['A stopped machine', 'A new one from a preset'])}</div>`;

/** Seconds: the message, the pump, full, the agent, the answer, the air goes out, over. */
const T = { ask: 0.7, wake: 1.6, up: 3.3, in: 3.4, done: 5.6, out: 9, flat: 10.8, end: 12 };
export function mount(host) {
  const el = host.querySelector('.ca'), $ = (s) => el.querySelector(s), buttons = [...el.querySelectorAll('.ao-keys button')], lists = Object.fromEntries([...el.querySelectorAll('.ca__c > [data-kind]')].map((n) => [n.dataset.kind, { n, rows: [...n.querySelectorAll('[data-at]')] }])), parts = { a: el.querySelectorAll('.cc-t.a'), b: el.querySelectorAll('.cc-t.b'), wall: $('.cc-w'), base: $('.cc-b') }, bot = $('.ca__r'), box = $('.ca__box'), name = $('[data-ca-name]'), label = $('[data-ca-state]'), sign = $('.cc-w text'), pump = $('.ca__p'), all = $('.cc');
  const kinds = ['machine', 'preset']; let kind = 0, began = 0;
  const pick = (k) => { kind = k; el.dataset.kind = kinds[k]; press(buttons, k); Object.entries(lists).forEach(([id, l]) => { l.n.hidden = id !== kinds[k]; }); set(name, k ? 'New machine' : 'build-box'); sign.textContent = k ? 'node-22' : 'build-box'; };
  const scene = timeline({ el, frame(t) {
    let u = STILL ? T.done + 1 : t - began; if (u > T.end) { pick(1 - kind); began = t; u = 0; }
    const air = u < T.out ? ease((u - T.wake) / (T.up - T.wake)) : 1 - ease((u - T.out) / (T.flat - T.out)), wob = Math.sin(t * 9) * (1 - air) * air * 16, inside = u > T.in && u < T.out - 0.2;
    const hop = inside ? Math.abs(Math.sin((u - T.in) * 3.6)) : 0, dip = inside ? 1 - hop : 0;
    parts.a.forEach((n, i) => { n.style.transform = `rotate(${(-(1 - air) * (74 + i * 14) + wob).toFixed(1)}deg) scaleY(${(0.24 + 0.76 * air).toFixed(3)})`; }); parts.b.forEach((n, i) => { n.style.transform = `rotate(${((1 - air) * (78 + i * 12) + wob).toFixed(1)}deg) scaleY(${(0.24 + 0.76 * air).toFixed(3)})`; });
    parts.wall.style.transform = `scaleY(${(0.05 + 0.95 * air - dip * 0.02).toFixed(3)}) skewX(${wob.toFixed(1)}deg)`; parts.base.style.transform = `scaleY(${(0.24 + 0.76 * air - dip * 0.07).toFixed(3)})`;
    const boxed = kind === 1 && air < 0.03; box.toggleAttribute('data-on', boxed); all.style.opacity = boxed ? 0 : 1;
    const enter = clamp((u - T.in) / 0.5), leave = clamp((u - T.out + 0.6) / 0.5); bot.style.opacity = clamp(enter * 3) * (1 - leave); bot.style.transform = `translate(${(Math.sin((u - T.in) * 1.8) * 34 * enter + leave * 60).toFixed(1)}px, ${(-hop * 58 - 6).toFixed(1)}px) rotate(${(Math.sin((u - T.in) * 1.8) * 9).toFixed(1)}deg)`;
    pump.toggleAttribute('data-on', u > T.wake && u < T.out); const st = u < T.wake ? 0 : u < T.up ? 1 : u < T.out ? 2 : 3; el.dataset.state = st; set(label, kind && !st ? 'Not made yet' : STATE[st]);
    const at = u < T.ask ? kind : u < T.wake ? 1 : u < T.up - 0.4 ? 2 : u < T.done ? 4 : 5; lists[kinds[kind]].rows.forEach((r) => r.toggleAttribute('data-on', +r.dataset.at <= at));
  } });
  buttons.forEach((b, k) => { b.onclick = () => { pick(k); began = scene.t; scene.redraw(); }; });
}
