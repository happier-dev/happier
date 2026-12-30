// The burger in the picture and the burger you get. Here both lie on one tray, and the tray is a pull request: the design in the repository
// on the left, the code it became on the right. Somebody misses the tomato, an agent puts it on, and both go in together.
// Truth: plans/2026-12-01-happier-design/PLAN-C FC1-FC4: a design is a folder in .happier/designs, reviewed and committed like code.
import { reserveHTML } from '../../engines/reserve.js';
import { robot } from '../always-on/parts.js';
import { person } from '../teams/people.js';
import { STILL, clamp, press, set, timeline } from '../scene.js';

/** What a burger is made of, from the plate up: how high it is, and its drawing with the foot at y 0. */
const PARTS = [
  ['bottom', 36, '<path d="M-118-34h236c4 30-20 34-40 34H-78c-20 0-44-4-40-34z" fill="#d98a3a"/><path d="M-118-34h236v9h-236z" fill="#f2c078"/>'],
  ['patty', 30, '<rect x="-122" y="-30" width="244" height="30" rx="14" fill="#6b3a22"/><path d="M-100-20h30M-40-12h26M20-20h34M76-12h22" stroke="#4d2614" stroke-width="5" stroke-linecap="round"/>'],
  ['cheese', 9, '<path d="M-124-9h248l-34 9-22 20-24-20H-66l-26 15-18-15z" fill="#ffc42e"/>'],
  ['onion', 10, '<g fill="none" stroke="#c58fd0" stroke-width="7"><ellipse cx="-62" cy="-5" rx="44" ry="4"/><ellipse cx="52" cy="-5" rx="50" ry="4"/></g>'],
  ['gherkin', 14, '<g fill="#6f9a36" stroke="#4f7322" stroke-width="3"><rect x="-98" y="-14" width="58" height="13" rx="6"/><rect x="-30" y="-14" width="58" height="13" rx="6"/><rect x="38" y="-14" width="58" height="13" rx="6"/></g>'],
  ['tomato', 18, '<rect x="-112" y="-18" width="106" height="18" rx="8" fill="#e8473c"/><rect x="4" y="-18" width="108" height="18" rx="8" fill="#e8473c"/><path d="M-96-9h74M20-9h76" stroke="#ff8a7a" stroke-width="4" stroke-linecap="round"/>'],
  ['lettuce', 15, '<path d="M-128-13q16-10 32 0t32 0 32 0 32 0 32 0 32 0 32 0 32 0q8 12-10 17-14-9-26 3-14-10-28 0-14-9-28 0-14-9-28 0-14-10-28 0-14-9-26 0-14-10-26-2-20-4-24-18z" fill="#79c04b"/>'],
  ['top', 74, '<path d="M-120 0c-8-58 56-76 120-76S128-58 120 0z" fill="#e39743"/><path d="M-84-44c18-16 48-20 70-20" stroke="#f8cb8a" stroke-width="7" stroke-linecap="round" fill="none"/><g fill="#fff3d6"><ellipse cx="-30" cy="-46" rx="7" ry="4" transform="rotate(-20 -30 -46)"/><ellipse cx="16" cy="-58" rx="7" ry="4"/><ellipse cx="54" cy="-40" rx="7" ry="4" transform="rotate(24 54 -40)"/><ellipse cx="6" cy="-32" rx="7" ry="4"/><ellipse cx="-66" cy="-26" rx="7" ry="4" transform="rotate(-24 -66 -26)"/><ellipse cx="84" cy="-20" rx="7" ry="4" transform="rotate(20 84 -20)"/></g>'],
];
const FULL = ['bottom', 'patty', 'cheese', 'onion', 'tomato', 'lettuce', 'top'], SAD = ['bottom', 'patty', 'cheese', 'onion', 'top'], DILL = [...FULL, 'gherkin'], MINE = DILL.filter((x) => x !== 'onion');
/** Each change: who asks, what the picture and the burger were, and what both are when it goes in. */
const CHANGES = [
  { key: 'Where’s the tomato?', was: [FULL, SAD], is: FULL, by: ['Not changed', 'Claude Code, just now'], line: '<b>You see both at once.</b> The picture has a tomato, the burger doesn’t, and your agent puts it on.' },
  { key: 'And a gherkin, please.', was: [FULL, FULL], is: DILL, by: ['Maya, just now', 'Claude Code, just now'], line: '<b>One change, both of them.</b> Maya adds it to the picture, Claude Code to the burger.' },
  { key: 'No onions on mine.', was: [DILL, DILL], is: MINE, by: ['Claude Code, just now', 'Claude Code, just now'], line: '<b>You can look it up later.</b> When the onions went, and who took them off, in both.' },
];
const place = (list, squash = 1) => { let y = 0; return Object.fromEntries(PARTS.map(([id, h]) => { const on = list.includes(id), at = y; if (on) y += h * squash; return [id, [at, on]]; })); };
const burger = (cls, list) => { const at = place(list); return `<svg class="${cls}" viewBox="-140 -236 280 250" overflow="visible" aria-hidden="true"><ellipse cx="0" cy="3" rx="126" ry="9" fill="#000" opacity=".16"/>${PARTS.map(([id, , d]) => `<g data-part="${id}" transform="translate(0 ${-at[id][0]})" opacity="${at[id][1] ? 1 : 0}">${d}</g>`).join('')}</svg>`; };

export const html = `<div class="dbu" data-merged><div class="dbu__s"><i class="dbu__bar" aria-hidden="true"></i>
    <div class="dbu__me" aria-hidden="true">${person('maya')}</div><p class="dbu__b ed-reserve"><span>${CHANGES[0].key}</span>${reserveHTML(CHANGES.map((c) => c.key))}</p>
    <div class="dbu__tray"><p class="dbu__pr"><b>Pull request #212</b><span>Merged</span></p><div class="dbu__two">
      <figure><div class="dbu__f">${burger('dbu__pic', CHANGES[0].is)}<i></i></div><figcaption><b>The design</b><code>.happier/designs/burger/</code><span>${CHANGES[0].by[0]}</span></figcaption></figure>
      <figure><div class="dbu__o">${burger('dbu__real', CHANGES[0].is)}</div><figcaption><b>The code</b><code>src/Burger.tsx</code><span>${CHANGES[0].by[1]}</span></figcaption></figure></div></div>
    <div class="dbu__ai" aria-hidden="true">${robot('claude')}</div></div>
  <div class="dbu__k" role="group" aria-label="What somebody says in the review">${CHANGES.map((c, i) => `<button type="button" aria-pressed="${!i}">${c.key}</button>`).join('')}</div>
  <p class="dbu__l ed-reserve"><span aria-live="polite">${CHANGES[0].line}</span>${reserveHTML(CHANGES.map((c) => c.line))}</p></div>`;

/** Seconds: the words, the picture, the burger, both go in, the next one. */
const T = { say: 0.15, pic: 0.9, code: 1.8, merge: 3.3, end: 7.6 };
export function mount(host) {
  const el = host.querySelector('.dbu'), $ = (s) => el.querySelector(s), keys = [...el.querySelectorAll('.dbu__k button')], words = $('.dbu__b span'), line = $('.dbu__l span'), state = $('.dbu__pr span'), who = [...el.querySelectorAll('figcaption span')], ai = $('.dbu__ai');
  const stack = (sel, squash) => ({ squash, parts: PARTS.map(([id]) => ({ id, n: $(`${sel} [data-part="${id}"]`), y: 0, up: 0, on: false })) }), pic = stack('.dbu__pic', 1), real = stack('.dbu__real', 0.72); let k = 0, began = 0, held = false;
  /** Parts settle where they belong; a new one drops in from above, a removed one goes up again. */
  const settle = (s, list, dt, squash) => { s.squash += (squash - s.squash) * (STILL ? 1 : clamp(dt * 5)); const at = place(list, s.squash); s.parts.forEach((p) => { const [y, on] = at[p.id]; if (on && !p.on && !STILL) p.y = y; p.on = on; const f = STILL ? 1 : clamp(dt * 9); p.y += (y - p.y) * f; p.up += ((on ? 0 : 1) - p.up) * f; p.n.setAttribute('transform', `translate(0 ${(-p.y - p.up * 120).toFixed(1)})${s === real ? ` scale(1 ${(0.55 + s.squash * 0.45).toFixed(3)})` : ''}`); p.n.setAttribute('opacity', (1 - clamp(p.up * 1.6)).toFixed(2)); }); };
  const choose = (i) => { k = i; press(keys, i); set(words, CHANGES[i].key); line.innerHTML = CHANGES[i].line; };
  const scene = timeline({ el, frame(t, dt) {
    let u = STILL ? T.end - 1 : t - began; if (u > T.end) { if (held) u = T.end; else { choose((k + 1) % CHANGES.length); began = t; u = 0; } } const c = CHANGES[k], drawn = u > T.pic, built = u > T.code, merged = u > T.merge;
    settle(pic, drawn ? c.is : c.was[0], dt, 1); settle(real, built ? c.is : c.was[1], dt, k || built ? 1 : 0.62);
    set(who[0], drawn ? c.by[0] : 'Not changed'); set(who[1], built ? c.by[1] : 'Not changed'); set(state, merged ? 'Merged' : 'Open'); el.toggleAttribute('data-merged', merged); el.toggleAttribute('data-says', u > T.say); el.toggleAttribute('data-miss', !k && u > T.say && !built);
    ai.style.transform = built && u < T.code + 0.9 ? `translate(-34px, ${(-Math.abs(Math.sin((u - T.code) * 7)) * 22).toFixed(1)}px) rotate(-8deg)` : 'none';
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; choose(i); began = scene.t; if (STILL) began = 0; scene.redraw(); }; }); scene.redraw();
}
