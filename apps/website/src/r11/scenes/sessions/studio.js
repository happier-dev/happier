// One studio is one machine, and everybody paints in it at the same time, each on a canvas of their own. Press "New session with same
// setup" and another easel is put up beside the one you chose: same room, same paints, and the canvas on it is white.
import { mark } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';

const COATS = { claude: '#d9774f', codex: '#5d7fc4', antigravity: '#e2b13c', opencode: '#5fa08a' }, NEW = 'New session';
/** What each of them is painting: the thing its session is about, in a 110 by 84 picture. */
const ART = {
  card: '<rect width="110" height="84" fill="#bfe0e6"/><rect x="18" y="22" width="74" height="44" rx="6" fill="#d9774f"/><rect x="18" y="32" width="74" height="9" fill="#22201a"/><rect x="26" y="50" width="22" height="7" rx="2" fill="#fffaf0"/>',
  coins: '<rect width="110" height="84" fill="#f6d49b"/><g fill="#e09a2e"><ellipse cx="42" cy="62" rx="21" ry="8"/><ellipse cx="42" cy="51" rx="21" ry="8"/><ellipse cx="42" cy="40" rx="21" ry="8"/></g><circle cx="78" cy="42" r="17" fill="#f4c534"/><path d="M78 33v18" stroke="#a86a1e" stroke-width="5" stroke-linecap="round"/>',
  cake: '<rect width="110" height="84" fill="#f7c9d3"/><path d="M26 44h58v24H26z" fill="#e09a4e"/><path d="M26 40q0-10 10-10h38q10 0 10 10v8q-5 7-10 0t-10 0-10 0-9 0-9 0-10 0z" fill="#fff7e6"/><circle cx="55" cy="25" r="6" fill="#c23b55"/>',
  notes: '<rect width="110" height="84" fill="#9fc7a4"/><path d="M32 12h46v60H32z" fill="#fffaf0"/><path d="M40 26h30M40 37h30M40 48h20" stroke="#5e7a62" stroke-width="4" stroke-linecap="round"/>',
  sun: '<rect width="110" height="84" fill="#8cc4e8"/><circle cx="76" cy="28" r="13" fill="#f4c534"/><path d="M0 62q28-16 55 0t55 0v22H0z" fill="#17606b"/><path d="M30 34v26h22z" fill="#fffaf0"/><path d="M24 62h34l-7 9H31z" fill="#c8432c"/>',
  blank: '',
};
const SEATS = [['claude', 'Checkout retry', 'card'], ['codex', 'Stripe upgrade', 'coins'], ['antigravity', 'Cake photos', 'cake'], ['opencode', 'Release notes', 'notes'], ['claude', 'Holiday hours', 'sun']];
const said = (n) => `${n} sessions in one studio. Each has a canvas of its own.`;
const easel = (agent, art) => `<svg viewBox="0 0 200 270" aria-hidden="true"><path d="M136 14v32M100 250l24-150M172 250l-24-150M136 120v112" stroke="#8c5a36" stroke-width="7" stroke-linecap="round"/><path d="M78 142h116" stroke="#6b4630" stroke-width="9" stroke-linecap="round"/><g transform="translate(81 48)"><rect x="-4" y="-4" width="118" height="92" rx="3" fill="#cbb592"/><rect width="110" height="84" fill="#fffdf7"/>${ART[art]}</g>
  <g class="zt__m"><path d="M36 250v-34M58 250v-34" stroke="#33261d" stroke-width="11" stroke-linecap="round"/><path d="M22 224v-46q0-28 25-28t25 28v46z" fill="${COATS[agent]}"/><circle cx="47" cy="122" r="29" fill="#fffaf0"/><g class="zt__a"><path d="M58 176q20 2 26-22" stroke="${COATS[agent]}" stroke-width="12" fill="none" stroke-linecap="round"/><path d="M83 156l10-26" stroke="#b98a52" stroke-width="4" stroke-linecap="round"/><path d="M92 133l4-10" stroke="#c23b55" stroke-width="7" stroke-linecap="round"/></g></g></svg>`;
const seat = (agent, name, art, i, n) => `<li style="--i:${i};--n:${n};--k:${i}"><button type="button" aria-pressed="${!i}" aria-label="${name}: use its setup">${easel(agent, art)}<span class="zt__m">${mark(agent)}</span></button><b>${name}</b></li>`;

export const html = `<div class="zt"><div class="zt__v"><div class="zt__r" aria-hidden="true"></div><p><b>build-box</b><span>One cloud machine, ~/code/shop</span></p><ul>${SEATS.map(([a, name, art], i) => seat(a, name, art, i, SEATS.length)).join('')}</ul></div>
  <p class="zt__s"><button type="button" class="go">New session with same setup</button><span aria-live="polite">${said(SEATS.length)}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.zt'), list = el.querySelector('ul'), go = el.querySelector('.go'), says = el.querySelector('.zt__s span'), view = el.querySelector('.zt__v'); let from = list.firstElementChild, held = false, next = 3, added = 0;
  const seats = () => [...list.children], fresh = () => seats().filter((n) => n.dataset.new), room = () => Math.max(3, Math.min(9, Math.floor((view.clientWidth - 24) / list.firstElementChild.offsetWidth)));
  const stand = () => { const all = seats(); all.forEach((n, i) => { n.style.setProperty('--i', i); n.style.setProperty('--n', all.length); }); set(says, said(all.length)); };
  const pick = (li) => { from = li; const keys = seats().map((n) => n.firstElementChild); press(keys, keys.indexOf(li.firstElementChild)); };
  const arm = (li) => { li.firstElementChild.onclick = () => { held = true; pick(li); }; };
  /** A full studio: the ones that were added have finished and go first. */
  const clear = () => { fresh().forEach((n) => n.remove()); if (!from.isConnected) pick(list.firstElementChild); };
  function add() {
    if (seats().length >= room()) clear(); const agent = from.querySelector('.mk').className.match(/mk--(\w+)/)[1], at = seats().indexOf(from) + 1; from.insertAdjacentHTML('afterend', seat(agent, NEW, 'blank', at, seats().length + 1)); const li = from.nextElementSibling;
    li.firstElementChild.setAttribute('aria-pressed', 'false'); arm(li); li.style.setProperty('--k', at + 0.4); if (!STILL) { li.dataset.new = 'in'; void li.offsetWidth; } li.dataset.new = 'yes'; stand();
  }
  seats().forEach(arm); while (seats().length > Math.max(2, room() - 1)) list.lastElementChild.remove(); stand();
  go.onclick = () => { held = true; add(); };
  // By itself: up to three more easels go up, one after another, and later they have finished and leave.
  timeline({ el, frame(t) { if (STILL || held || t < next) return; if (added < 3 && seats().length < room()) { const all = seats(); pick(all[[0, 3, 0][added]] ?? all[0]); add(); added++; next = t + 2.8; } else { added = 0; clear(); stand(); next = t + 3; } } });
}
