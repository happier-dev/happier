// A desk in the evening with nobody at it. The mouse slides over its mat, keys go down, and the pointer on the screen does an order from
// beginning to end. Press another computer and it stands there instead; the agent goes on in the same way.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, press, set, timeline, typed } from '../scene.js';
import { hand, pointer, screen, spot } from './parts.js';

const OS = [['mac', 'apple', 'Mac'], ['windows', 'windows', 'Windows'], ['linux', 'linux', 'Linux'], ['iphone', 'phone', 'iPhone simulator']];
const STEPS = [
  { to: 'name', say: 'Clicking “Name”', rest: 0 }, { to: 'name', go: 0.1, text: 'Priya', say: 'Typing “Priya”' }, { to: 'bread', say: 'Clicking “Bread”', rest: 0 }, { to: 'bread', go: 0.1, text: '1 rye loaf', say: 'Typing “1 rye loaf”' },
  { to: 'save', say: 'Clicking “Save order”', rest: 0.2 }, { to: 'save', go: 0.1, say: 'Looking again: the order is on the list', rest: 2.6 },
];
const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', ' '];
const PHONE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="6.5" y="2.5" width="11" height="19" rx="2.6"/><path d="M10.5 5h3" stroke-linecap="round"/></svg>';
/** The chair nobody sits on, pushed back from the desk. */
const CHAIR = '<svg class="cud__chair" viewBox="0 0 240 330" aria-hidden="true"><path d="M112 214h16v66h-16z" fill="#2b2f38"/><path d="M50 300q70-34 140 0l-5 9q-65-24-130 0z" fill="#20232a"/><g fill="#15171c"><circle cx="54" cy="314" r="10"/><circle cx="120" cy="318" r="10"/><circle cx="186" cy="314" r="10"/></g><path d="M30 190q90-18 180 0 12 3 9 17-4 15-20 15H41q-16 0-20-15-3-14 9-17z" fill="#d8744f"/><path d="M106 134h28v60h-28z" fill="#2b2f38"/><path d="M62 10q58-14 116 0 16 4 17 20l-5 94q-2 16-18 18-52 8-104 0-16-2-18-18L45 30q1-16 17-20z" fill="#e58a63"/><path d="M66 24q54-11 108 0M62 46q58-10 116 0M62 68q58-9 116 0M63 90q57-8 114 0M64 112q56-7 112 0" fill="none" stroke="#c76a45" stroke-width="5" stroke-linecap="round"/><path d="M28 196v-46h-10q-8 0-8-8t8-8h34M212 196v-46h10q8 0 8-8t-8-8h-34" fill="none" stroke="#2b2f38" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const LAMP = '<svg class="cud__lamp" viewBox="0 0 150 250" aria-hidden="true"><path d="M20 236h72v9H20z" fill="#e8b04a"/><path d="M56 238L30 132l74-78" fill="none" stroke="#c98f2f" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="30" cy="132" r="8" fill="#e8b04a"/><g transform="rotate(38 106 56)"><path d="M88 40h36l20 44H68z" fill="#e8b04a"/><path d="M68 84h76q-38 16-76 0z" fill="#fff0c2"/></g></svg>';
const MUG = '<svg class="cud__mug" viewBox="0 0 70 100" aria-hidden="true"><g class="cud__steam" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M22 40q-7-8 0-16t0-16"/><path d="M38 40q-7-8 0-16t0-16"/></g><path d="M50 60h8q9 0 9 11t-13 13h-5" fill="none" stroke="#e9e3d6" stroke-width="6"/><path d="M8 50h44l-3 40q-1 7-8 7H19q-7 0-8-7z" fill="#f4efe4"/><path d="M8 50h44v5H8z" fill="#cfc6b4"/></svg>';
const PLANT = '<svg class="cud__plant" viewBox="0 0 130 190" aria-hidden="true"><g fill="none" stroke="#4d8a5b" stroke-width="5" stroke-linecap="round"><path d="M65 140Q60 90 34 58M65 140q0-60 4-100M65 140q8-44 34-66"/></g><g fill="#5fa36f"><path d="M34 58Q6 54 4 24q30 2 30 34z"/><path d="M69 42Q50 22 66 0q20 18 3 42z"/><path d="M99 74q0-28 27-34 2 30-27 34z"/><path d="M50 92Q26 98 16 78q24-8 34 14z"/><path d="M78 104q8-20 30-16-6 20-30 16z"/></g><path d="M34 138h62l-8 50H42z" fill="#d8744f"/><path d="M30 132h70v14H30z" fill="#e58a63"/></svg>';

export const html = `<div class="cud" data-os="mac"><div class="cud__room" aria-hidden="true"><i class="cud__night"></i>${LAMP}${PLANT}
    <div class="cud__mon"><div class="cud__scr">${screen(pointer('claude'))}</div><i class="cud__foot"></i></div>
    <div class="cud__desk"><div class="cud__keys">${ROWS.map((r) => `<p>${[...r].map((k) => `<i data-k="${k}">${k}</i>`).join('')}</p>`).join('')}</div><div class="cud__mat"><svg viewBox="0 0 60 92"><path d="M30 2c18 0 27 12 27 30v28c0 18-9 30-27 30S3 78 3 60V32C3 14 12 2 30 2z" fill="#f2efe8"/><path d="M30 2v32M4 36q26 9 52 0" fill="none" stroke="#b9b3a6" stroke-width="2"/><path d="M27 14h6v13h-6z" fill="#8d8779"/></svg></div>${MUG}</div>${CHAIR}</div>
  <p class="cud__say ed-reserve"><span><b>Claude</b> <i>Looking again: the order is on the list</i></span>${reserveHTML(STEPS.map((s) => `<b>Claude</b> <i>${s.say}</i>`))}</p>
  <div class="cu-keys" role="group" aria-label="The computer it uses">${OS.map(([id, m, name], i) => `<button type="button" aria-pressed="${!i}" data-os="${id}">${m === 'phone' ? PHONE : logo(m)}${name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.cud'), scr = el.querySelector('.cu-scr'), pt = scr.querySelector('.cu-pt'), mouse = el.querySelector('.cud__mat svg'), say = el.querySelector('.cud__say span i'), done = scr.querySelector('.cu-till'), fields = { name: scr.querySelector('[data-f="name"]'), bread: scr.querySelector('[data-f="bread"]') };
  const caps = Object.fromEntries([...el.querySelectorAll('[data-k]')].map((k) => [k.dataset.k, k])), buttons = [...el.querySelectorAll('.cu-keys button')], plan = hand(STEPS);
  let places = {}, last = '', lit = null, os = 0, held = false, laps = 0, was = 0;
  const measure = () => { places = { rest: [scr.offsetWidth * 0.8, scr.offsetHeight * 0.82] }; for (const n of scr.querySelectorAll('[data-t]')) places[n.dataset.t] = spot(n, scr, 0.55, 0.62); };
  const show = (i) => { os = i; el.dataset.os = OS[i][0]; press(buttons, i); measure(); };
  const scene = {
    el, len: plan.len, still: plan.len - 0.1,
    frame(t) {
      if (!places.save?.[0]) measure();
      if (t < was && !held && ++laps % 2 === 0) show((os + 1) % OS.length);
      was = t;
      const p = plan.at(t, places), step = STEPS[p.step];
      pt.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px) scale(${p.down ? 0.86 : 1})`;
      // The real mouse goes the way the pointer goes, a tenth as far.
      mouse.style.transform = `translate(${((p.x / scr.offsetWidth - 0.55) * 78).toFixed(1)}px,${((p.y / scr.offsetHeight - 0.5) * 34).toFixed(1)}px) scale(${p.down ? 0.97 : 1})`;
      mouse.toggleAttribute('data-down', p.down);
      typed(fields.name, STEPS[1].text, p.step < 1 ? 0 : p.typed(1)); typed(fields.bread, STEPS[3].text, p.step < 3 ? 0 : p.typed(3));
      done.toggleAttribute('data-saved', p.done(4)); set(say, step.say);
      const n = step.text ? Math.floor(p.typed(p.step) * step.text.length) : -1, letter = step.text && n < step.text.length ? `${p.step}${n}` : '';
      if (letter !== last) { last = letter; lit?.removeAttribute('data-down'); lit = letter ? caps[step.text[n].toLowerCase()] : null; lit?.setAttribute('data-down', ''); }
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; show(i); api.t = STILL ? scene.still : 0; was = 0; api.redraw(); }; });
  addEventListener('resize', () => { places = {}; });
  document.fonts?.ready.then(() => { places = {}; if (STILL) api.redraw(); });
  const api = timeline(scene);
  return api;
}
