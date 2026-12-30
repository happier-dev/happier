// Three takes on one screen. Press one: it steps aside and its code writes itself.
import { head, mark } from '../../scenes/markup.js';
import { STILL, clamp, press, timeline } from '../../scenes/scene.js';

const CUP = '<svg viewBox="0 0 120 120" aria-hidden="true"><ellipse cx="54" cy="98" rx="40" ry="6" fill="rgba(0,0,0,.18)"/><path d="M20 40h68l-7 44q-2 12-14 12H41q-12 0-14-12z" fill="var(--c1)"/><path d="M87 50q22-2 19 16-3 17-24 15" fill="none" stroke="var(--c1)" stroke-width="7"/><ellipse cx="54" cy="40" rx="34" ry="9" fill="var(--c2)"/><path d="M42 26q-6-8 0-15M58 26q-6-8 0-15" stroke="var(--c3)" stroke-width="3" fill="none" stroke-linecap="round"/></svg>';
const line = (a, b) => `<span class="ds__l">${a}<b>${b}</b></span>`;
// A design is the face of a button, so it is written with phrasing elements only.
const DESIGNS = [
  ['Calm', 'claude', `<small>Thursday, 8:40</small><strong>Your order</strong>${line('Flat white', '4.20')}${line('Cinnamon roll', '3.80')}${line('Total', '€8.00')}<u>Pay</u>`],
  ['Bold', 'codex', '<strong>€8</strong><em>Flat white<br>Cinnamon roll</em><u>Hold to pay</u>'],
  ['Warm', 'antigravity', `${CUP}<strong>Ready in four minutes</strong><em>Flat white and a cinnamon roll</em><u>Pay €8.00</u>`],
];
// The code, token by token: k keyword, f name, s string.
const CODE = [['k', 'export function '], ['f', 'Checkout'], ['', '({ order }) {\n  '], ['k', 'return'], ['', ' (\n    <'], ['f', 'Card'], ['', ' look='], ['s', '"NAME"'], ['', '>\n      <'], ['f', 'Total'], ['', ' value={order.total} />\n      <'], ['f', 'Items'], ['', ' list={order.items} />\n      <'], ['f', 'PayButton'], ['', ' onPay={order.pay} />\n    </'], ['f', 'Card'], ['', '>\n  )\n}']];
const LENGTH = CODE.reduce((n, [, s]) => n + s.length, 0);

export const html = ({ id, more }) => `${head({ id, more, h2: 'Three designs. Pick one.<br>It becomes code.', p: 'Ask for a screen and compare real versions side by side, each from a different agent if you like. The one you pick goes straight into your project.' })}
  <div class="ds">${DESIGNS.map(([name, e, face], i) => `<button type="button" class="ds__c" style="--i:${i}" aria-pressed="false" aria-label="Pick ${name}"><span class="ds__s ds__s--${i}">${face}</span><span class="ds__n">${mark(e)}${name}</span></button>`).join('')}
    <div class="ds__k"><header>Checkout.tsx<em></em></header><pre></pre><p>Pick one to see its code.</p></div></div>`;

export function mount(el) {
  const cards = [...el.querySelectorAll('.ds__c')], panel = el.querySelector('.ds__k'), code = panel.querySelector('pre'), state = panel.querySelector('em');
  let pick = -1, at = -1.6, turn = 0, shown = ''; // the first one is picked soon after you arrive
  function write(n) {
    let left = n; const name = DESIGNS[pick][0].toLowerCase();
    code.replaceChildren(...CODE.map(([kind, text]) => { const s = text.replace('NAME', name), part = document.createElement(kind ? 'i' : 'span'); if (kind) part.className = kind; part.textContent = s.slice(0, Math.max(0, left)); left -= s.length; return part; }));
    state.textContent = n >= LENGTH ? 'In your project' : '';
  }
  function choose(i) { pick = i; at = scene.t; press(cards, i); cards.forEach((c, k) => { c.classList.toggle('is-on', k === i); c.classList.toggle('is-off', i >= 0 && k !== i); c.inert = i >= 0 && k !== i; }); panel.classList.toggle('is-on', i >= 0); }
  const scene = timeline({ el, still: 20, frame(t) {
    if (!STILL && !el.querySelector('.ds').contains(document.activeElement)) { // it shows itself until somebody takes over
      if (pick < 0 && t - at > 2.3) choose([2, 1, 0][turn++ % 3]); else if (pick >= 0 && t - at > 6) choose(-1);
    }
    if (pick < 0) return;
    const n = Math.floor(LENGTH * (STILL ? 1 : clamp((t - at - 0.35) / 1.9))), key = `${pick}|${n}`; if (key !== shown) { shown = key; write(n); }
  } });
  cards.forEach((c, i) => { c.onclick = () => { choose(pick === i ? -1 : i); scene.redraw(); }; });
}
