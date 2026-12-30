// At the till, everybody knows what to do when somebody types their PIN: look the other way. Here the agent does, and so do the camera that
// takes screenshots, the one that records, and the notebook that writes everything down. The keys work; what you type is nowhere.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, set, timeline } from '../scene.js';
import { ICON } from './parts.js';

const eyes = (x1, x2, y, r = 9) => `<g class="pn-open"><circle cx="${x1}" cy="${y}" r="${r}" fill="#fff"/><circle cx="${x2}" cy="${y}" r="${r}" fill="#fff"/><circle class="pn-p" cx="${x1}" cy="${y}" r="${r * 0.5}" fill="#1c1310"/><circle class="pn-p" cx="${x2}" cy="${y}" r="${r * 0.5}" fill="#1c1310"/></g>`;
const FIGURES = [
  { name: 'Screenshots', side: 'l', art: `<path d="M80 128 52 230M80 128l28 102M80 128v98" class="pn-leg" stroke-width="8" stroke-linecap="round"/><g class="pn-turn"><rect x="16" y="46" width="128" height="86" rx="15" fill="#f2c14e"/><path d="M50 46l9-16h42l9 16z" fill="#d9a22f"/><rect x="26" y="57" width="20" height="11" rx="3" fill="#fff6e0"/><circle cx="80" cy="90" r="33" fill="#33414d"/><g class="pn-open"><circle cx="80" cy="90" r="23" fill="#fff"/><circle class="pn-p" cx="80" cy="90" r="12" fill="#1c1310"/><circle class="pn-p" cx="85" cy="85" r="3.5" fill="#fff"/></g><g class="pn-shut"><circle cx="80" cy="90" r="29" fill="#1d2830"/><path d="M66 90h28" stroke="#5f717e" stroke-width="5" stroke-linecap="round"/></g></g>` },
  { name: 'Your agent', side: 'l', agent: true, art: '<path d="M14 232c-5-66 12-104 66-104s71 38 66 104z" fill="#fffaf2"/><path d="M46 176h68v56H46z" fill="#d8653f"/><path d="M54 164q26 22 52 0" stroke="#d8653f" stroke-width="8" fill="none"/><circle cx="80" cy="112" r="43" fill="#e58a63"/><path d="M38 88c-18-7-20-38 5-43 4-24 34-31 45-15 16-11 38 0 36 20 20 4 18 33-3 38l-3 13H41z" fill="#fffaf2"/><path d="M41 88h77v13H41z" fill="#e9dfcf"/><g class="pn-open"><circle class="pn-p" cx="64" cy="117" r="5" fill="#2c130a"/><circle class="pn-p" cx="95" cy="117" r="5" fill="#2c130a"/><path d="M69 131q10 8 21 0" stroke="#2c130a" stroke-width="4" fill="none" stroke-linecap="round"/></g><g class="pn-shut"><circle cx="80" cy="136" r="5" fill="#2c130a"/><path d="M24 206q-12-54 34-84M136 206q12-54-34-84" stroke="#fffaf2" stroke-width="21" fill="none" stroke-linecap="round"/><ellipse cx="62" cy="116" rx="19" ry="14" fill="#f0a583" transform="rotate(-12 62 116)"/><ellipse cx="98" cy="116" rx="19" ry="14" fill="#f0a583" transform="rotate(12 98 116)"/><path d="M53 112l16 5M54 120l15 2M107 112l-16 5M106 120l-15 2" stroke="#c8603a" stroke-width="2.5" stroke-linecap="round"/></g>' },
  { name: 'Recording', side: 'r', art: `<path d="M80 140 50 230M80 140l30 90M80 140v86" class="pn-leg" stroke-width="8" stroke-linecap="round"/><g class="pn-turn"><circle cx="56" cy="44" r="27" fill="#6d4bb8"/><circle cx="110" cy="50" r="22" fill="#6d4bb8"/><g fill="#33246b"><circle cx="56" cy="44" r="7"/><circle cx="110" cy="50" r="6"/></g><rect x="26" y="66" width="112" height="76" rx="13" fill="#8b67da"/><circle cx="123" cy="80" r="5" fill="#ff5a4d"/><path class="pn-hood" d="M26 86 2 74v60l24-12z"/><g class="pn-open"><circle cx="72" cy="104" r="24" fill="#fff"/><circle class="pn-p" cx="72" cy="104" r="12" fill="#1c1310"/></g><g class="pn-shut"><circle cx="72" cy="104" r="25" fill="#7452c2"/><path d="M53 107q19 13 38 0" stroke="#33246b" stroke-width="5" fill="none" stroke-linecap="round"/></g></g>` },
  { name: 'Chat and log', side: 'r', art: `<g class="pn-turn"><path d="M20 98h120v132H20z" fill="#fff"/><path d="M28 104h112v132H28z" fill="#2f7fb8"/><rect x="20" y="96" width="112" height="132" rx="7" fill="#3f97d3"/><path d="M36 96v132" stroke="#2f7fb8" stroke-width="5"/><g fill="#1f5c87"><circle cx="28" cy="116" r="4"/><circle cx="28" cy="142" r="4"/><circle cx="28" cy="168" r="4"/><circle cx="28" cy="194" r="4"/></g>${eyes(66, 104, 146, 14)}<g class="pn-open"><path d="M72 176q13 9 26 0" stroke="#12344e" stroke-width="5" fill="none" stroke-linecap="round"/></g><g class="pn-shut"><path d="M53 146q13 10 26 0M91 146q13 10 26 0" stroke="#12344e" stroke-width="5" fill="none" stroke-linecap="round"/><circle cx="85" cy="178" r="5.5" fill="#12344e"/></g></g><g class="pn-pen"><path d="M126 70l14 6-22 54-11 10-2-16z" fill="#f2c14e"/><path d="M126 70l14 6 4-10-14-6z" fill="#e88080"/></g>` },
];
const figure = (f) => `<li data-side="${f.side}"><span><svg viewBox="0 0 160 232" aria-hidden="true">${f.art}</svg>${f.agent ? `<i>${mark('claude')}</i>` : ''}</span><b>${f.name}</b></li>`;
const SAYS = { idle: 'It wants a password.', away: 'We’re not looking.', done: 'Signed in? Then I’ll go on.' };
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'], TYPED = [4, 1, 8, 5, 2, 7];

export const html = `<div class="pn" data-s="away"><ul>${FIGURES.slice(0, 2).map(figure).join('')}</ul>
  <div class="pn__t"><p class="pn__say ed-reserve"><span>${SAYS.away}</span>${reserveHTML(Object.values(SAYS))}</p><div class="pn__m"><p class="pn__d"><small>staging.rye.example.com</small><b>••••</b><span>Password</span></p>
    <div class="pn__k" role="group" aria-label="Type a password">${KEYS.map((k) => `<button type="button"${k === 'OK' ? ' class="is-ok"' : ''}${k === '⌫' ? ' aria-label="Delete"' : ''}>${k}</button>`).join('')}</div><button type="button" class="pn__s">${ICON.key}Use a Saved Secret</button></div></div>
  <ul>${FIGURES.slice(2).map(figure).join('')}</ul><i class="pn__c" aria-hidden="true"></i></div>`;

export function mount(host) {
  const el = host.querySelector('.pn'), dots = el.querySelector('.pn__d b'), label = el.querySelector('.pn__d span'), says = el.querySelector('.pn__say span'), keys = [...el.querySelectorAll('.pn__k button')], secret = el.querySelector('.pn__s');
  let n = 4, state = 'away', held = false, since = 0, beat = 0, idle = 0, filling = 0;
  const show = () => { dots.textContent = '•'.repeat(n) || ' '; };
  function go(next) { if (state === next) return; state = next; el.dataset.s = next; set(says, SAYS[next]); set(label, next === 'done' ? 'Signed in' : 'Password'); if (next === 'done') { dots.innerHTML = ICON.check; idle = 0; } }
  const down = (b) => { b.dataset.down = ''; setTimeout(() => { delete b.dataset.down; }, 150); };
  function type(i) {
    down(keys[i]); if (state === 'done') { n = 0; } if (KEYS[i] === 'OK') { if (n) go('done'); return; }
    n = KEYS[i] === '⌫' ? Math.max(0, n - 1) : Math.min(12, n + 1); go('away'); show(); idle = 0;
  }
  const fill = () => { down(secret); n = 0; go('away'); show(); filling = 0.01; if (STILL) { n = 12; go('done'); } };
  keys.forEach((k, i) => { k.onclick = () => { held = true; type(i); }; }); secret.onclick = () => { held = true; fill(); };
  if (!STILL) { n = 0; state = ''; go('idle'); show(); }
  timeline({ el, frame(t, dt) {
    if (STILL) return; if (filling) { filling += dt; const m = Math.min(12, Math.floor(filling / 0.05)); if (m !== n) { n = m; show(); } if (filling > 1.1) { filling = 0; go('done'); } return; }
    if (held) { idle += dt; if (idle > 6 && state !== 'idle') { n = 0; go('idle'); show(); } return; }
    since += dt; const at = (k) => 0.35 + k * 0.33;
    if (beat < TYPED.length && since > at(beat)) { type(TYPED[beat]); beat += 1; } if (beat === TYPED.length && since > 2.8) { beat += 1; type(11); }
    if (since > 5.8) { since = 0; beat = 0; n = 0; go('idle'); show(); }
  } });
}
