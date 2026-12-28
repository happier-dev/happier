// A field of snowmen, one for each file, and all of them have a carrot. Replace shows the new nose first, then swaps them in one go. The one
// an agent is still building is left alone, and Undo brings every carrot back. Press a snowman to leave it out.
import { reserveHTML } from '../../engines/reserve.js';
import { icon } from '../../engines/aui.js';
import { STILL, hash, set, timeline } from '../scene.js';
import { agent } from '../teams/people.js';

const FILES = ['Footer.tsx', 'Menu.tsx', 'Header.tsx', 'Cart.tsx', 'order.ts', 'Checkout.tsx', 'mailer.ts', 'README.md', 'prices.md'], BUSY = 5;
const HATS = ['<path d="M70 34h60M80 32V8h40v24z" stroke="#26242c" stroke-width="7" fill="#26242c" stroke-linecap="round" stroke-linejoin="round"/><path d="M82 26h36" stroke="#d9574a" stroke-width="7"/>', '<path d="M68 42c0-44 64-44 64 0z" fill="#d9574a"/><path d="M64 41h72" stroke="#f3ece0" stroke-width="10" stroke-linecap="round"/><circle cx="100" cy="5" r="8" fill="#f3ece0"/>', '<path d="M74 36l6-26h40l6 26z" fill="#8a949e"/><path d="M70 36h60" stroke="#6b757f" stroke-width="7" stroke-linecap="round"/><path d="M120 16c20-6 24 14 8 18" fill="none" stroke="#6b757f" stroke-width="5"/>'];
const SCARF = ['#3f7fc4', '#e0a13a', '#5fa36a', '#b45aa0', '#d9574a'];
/** The two noses; which one shows is a matter of styles. */
const NOSES = '<g class="nose"><path class="carrot" d="M100 58c12-8 40 2 52 14-18 6-44 4-52-2z" fill="#ef7d2d"/><g class="cuke"><rect x="98" y="55" width="60" height="19" rx="9.5" fill="#4f9f42" transform="rotate(7 98 64)"/><path d="M108 62l38 4.5M112 71l30 3.5" stroke="#8ccf6f" stroke-width="3" stroke-linecap="round" stroke-dasharray="7 6"/></g></g>';
const man = (i, more = '') => `<svg viewBox="0 0 200 236" aria-hidden="true"><ellipse cx="100" cy="228" rx="78" ry="9" class="shade"/><circle cx="100" cy="170" r="60" class="snow"/><circle cx="100" cy="98" r="42" class="snow"/><path d="M40 128L10 98M22 110l-14 2M160 128l30-30M178 110l14 2" stroke="#6b4a33" stroke-width="6" stroke-linecap="round" fill="none"/>${more || `<circle cx="100" cy="58" r="34" class="snow"/>${HATS[i % 3]}<circle cx="88" cy="50" r="4.5" fill="#26242c"/><circle cx="112" cy="50" r="4.5" fill="#26242c"/>${NOSES}<path d="M84 80q14 8 30-2" stroke="#26242c" stroke-width="4" stroke-linecap="round" stroke-dasharray="1 8" fill="none"/>`}<path d="M66 96c20 12 48 12 68 0l4 13c-22 12-54 12-76 0z" fill="${SCARF[i % 5]}"/><path d="M122 104l10 38 16-4-10-38z" fill="${SCARF[i % 5]}"/><g fill="#26242c"><circle cx="100" cy="142" r="5"/><circle cx="100" cy="164" r="5"/><circle cx="100" cy="186" r="5"/></g></svg>`;
/** The crowd at the back: the same thing small, many times. */
const crowd = (row, many) => `<div class="ssn__c is-${row}">${Array.from({ length: many }, (_, i) => `<i style="--d:${(i / many).toFixed(3)};--y:${(hash(i, row) * 16).toFixed(0)}px"><svg viewBox="0 0 60 70"><circle cx="30" cy="50" r="18" class="snow"/><circle cx="30" cy="25" r="12" class="snow"/><path d="${i % 2 ? 'M19 16h22M23 15V5h14v10z' : 'M18 19c0-16 24-16 24 0z'}" stroke="${i % 2 ? '#26242c' : '#d9574a'}" stroke-width="3" fill="${i % 2 ? '#26242c' : '#d9574a'}"/><path d="M19 34c7 4 15 4 22 0" stroke="${SCARF[(i * 3 + row) % 5]}" stroke-width="5" fill="none"/><g class="nose"><path class="carrot" d="M30 24l19 5-19 3z" fill="#ef7d2d"/><path class="cuke" d="M31 24l16 3q4 4-1 5l-15-2z" fill="#58a845"/></g></svg></i>`).join('')}</div>`;
const says = { ask: () => 'First you see every new nose beside the old one. Leave out what you don’t like: press a snowman.', done: (n) => `${n} files changed. Checkout.tsx was left alone: Codex changed it after you searched.`, back: () => 'One Undo, and every carrot is where it was.' };

export const html = `<div class="ssn" data-at="done"><div class="aui ssn__bar"><p>${icon('search', 16)}<b>carrot</b></p><p>${icon('pencil', 16)}<b>cucumber</b></p><small class="tnum" data-many>8 of 9 files</small><button type="button"><span>Undo all</span></button></div>
  <div class="ssn__f"><i class="ssn__moon" aria-hidden="true"></i><div class="ssn__flakes" aria-hidden="true">${Array.from({ length: 40 }, (_, i) => `<i style="--x:${(hash(i, 1) * 100).toFixed(1)}%;--s:${(7 + hash(i, 2) * 8).toFixed(1)}s;--d:${(-hash(i, 3) * 15).toFixed(1)}s;--z:${(3 + hash(i, 4) * 4).toFixed(1)}px"></i>`).join('')}</div>
    <div class="ssn__h" aria-hidden="true">${crowd(1, 40)}${crowd(2, 28)}</div>
    <ul>${FILES.map((f, i) => (i === BUSY ? `<li class="is-busy" style="--i:${i}"><div>${man(i, ' ')}</div><span class="ssn__a" aria-hidden="true">${agent('codex', { full: true })}<svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="36" class="snow"/><path d="M20 30q16 12 34-4M26 54q14 6 28-4" stroke="rgba(90,120,160,.35)" stroke-width="4" fill="none" stroke-linecap="round"/></svg></span><p><b>${f}</b><small>Codex is still at it</small></p></li>` : `<li style="--i:${i}" data-in><button type="button" aria-pressed="true" aria-label="Replace in ${f}">${man(i)}<span class="ssn__n"><i>${icon('check', 14)}</i>${f}</span></button></li>`)).join('')}</ul></div>
  <p class="ssn__s ed-reserve"><span aria-live="polite">${says.done(8)}</span>${reserveHTML([says.ask(), says.done(8), says.back()])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ssn'), bar = el.querySelector('.ssn__bar button'), label = bar.firstElementChild, many = el.querySelector('[data-many]'), say = el.querySelector('.ssn__s span'), men = [...el.querySelectorAll('.ssn__f li button')];
  let held = false, at = 'done'; const chosen = () => men.filter((b) => b.getAttribute('aria-pressed') === 'true').length;
  const be = (state) => { at = state; el.dataset.at = state; const n = chosen(); set(many, `${n} of 9 files`); set(label, state === 'done' ? 'Undo all' : 'Replace'); set(say, state === 'done' ? says.done(n) : says[state]()); };
  if (STILL) be('done');
  const scene = timeline({ el, len: 10.4, frame(t) { if (STILL || held) return; const want = t < 1.3 ? 'ask' : t < 6 ? 'done' : t < 9 ? 'back' : 'ask'; if (want !== at) be(want); } });
  bar.onclick = () => { held = true; be(at === 'done' ? 'back' : 'done'); };
  men.forEach((b) => { b.onclick = () => { held = true; const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); b.closest('li').toggleAttribute('data-in', on); be(at === 'done' ? 'done' : 'ask'); }; });
  return scene;
}
