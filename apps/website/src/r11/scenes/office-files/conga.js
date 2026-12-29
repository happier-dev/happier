// A conga line at a wedding, from one edge of the screen to the other. You are in it, one hand on the shoulders in front of you; the other one
// has the phone, and one place in a file is wrong. The phone is the app: the place you touched, your words, the change where it stands.
import { icon } from '../../engines/aui.js';
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, press, timeline, typed } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { KIND, keys, robot, tile } from './parts.js';

const cell = (at, was, is, cls = '') => `<b class="cg-at ${cls}"${at ? ' data-at' : ''}><s>${was}</s><span>${is}</span></b>`;
const SHEET = `<ul class="cg-tabs"><li data-on>Quote</li><li>Guests</li></ul><table class="cg-x"><tbody><tr><th></th><th class="cg-wide">A</th><th>B</th></tr>
  ${[['Bread', '€48'], ['Cakes', '€96'], ['Coffee', '€24'], ['Delivery', cell(true, '€91', '€19')]].map(([a, b], i) => `<tr><th>${i + 2}</th><td>${a}</td><td>${b}</td></tr>`).join('')}<tr class="cg-sum"><th>6</th><td>Total</td><td>${cell(false, '€259', '€187', 'cg-follow')}</td></tr></tbody></table>
  <svg class="cg-bars" viewBox="0 0 300 104" aria-hidden="true"><path d="M6 96h288" stroke="currentColor" opacity=".25" stroke-width="2"/>${[48, 96, 24].map((v, i) => `<rect x="${22 + i * 70}" y="${96 - v * 0.9}" width="44" height="${v * 0.9}" rx="4" fill="#c8794f"/>`).join('')}<rect class="cg-bar" x="232" y="14" width="44" height="82" rx="4" fill="#c8794f"/></svg>`;
const LETTER = '<div class="cg-w"><p>Dear Priya,</p><p>thank you for choosing Rye &amp; Co. for your party. Your quote is on the next page.</p><div data-at><p class="cg-new">Send us your order by Friday, and it’s all warm on Saturday. On Sunday we sleep in.</p><p class="cg-old"><small>Before</small><span>Orders must be received by Friday. No exceptions can be made.</span></p></div><p>Everything comes in paper, not plastic.</p><p>Kind regards,<br>Maya</p></div>';
const ROLL = '<g><path d="M20 78q0-46 60-46t60 46z" fill="#d79a52"/><path d="M46 40l12 14M74 32l8 16M104 36l4 14" stroke="#f3d9a8" stroke-width="5" stroke-linecap="round"/><ellipse cx="80" cy="80" rx="66" ry="8" fill="#fff" opacity=".7"/></g>';
const CAKE = '<g><path d="M34 80V56q0-8 8-8h76q8 0 8 8v24z" fill="#f6b8c6"/><path d="M34 60q11 12 23 0t23 0 23 0 23 0v-4q0-8-8-8H42q-8 0-8 8z" fill="#fff"/><ellipse cx="80" cy="82" rx="62" ry="7" fill="#fff" opacity=".7"/><path d="M62 46V32M80 46V28M98 46V32" stroke="#5aa9d6" stroke-width="5" stroke-linecap="round"/><path d="M62 18q6 7 0 11-6-4 0-11zM80 14q6 7 0 11-6-4 0-11zM98 18q6 7 0 11-6-4 0-11z" fill="#f4b942"/></g>';
const DECK = `<div class="cg-p"><div class="cg-slide"><div class="cg-pic" data-at><svg class="cg-pic--was" viewBox="0 0 160 110" aria-hidden="true"><rect width="160" height="110" fill="#a9c7d6"/>${ROLL}</svg><svg class="cg-pic--is" viewBox="0 0 160 110" aria-hidden="true"><rect width="160" height="110" fill="#cfe3c8"/>${CAKE}</svg></div><p><b>Baked this week</b><span>Three layers</span><span>Serves sixteen</span></p></div><ol>${['#f0cf8e', '#cfe3c8', '#f3c6b4', '#b9cfe6'].map((c, i) => `<li${i === 1 ? ' data-on' : ''}><i style="background:${c}"></i>${i + 1}</li>`).join('')}</ol></div>`;
/** One file each: what is open, the place you touched in words, what you say about it, and how the app says it is done. */
const FILES = [
  { k: 'x', name: 'Party quote', sub: 'Excel · Rye & Co.', body: SHEET, place: 'Quote, B5', ask: 'Delivery is €19, not €91.', work: 'Claude is changing Quote', did: 'Delivery <s>€91</s> €19', also: 'The total is now <b>€187</b>. It was €259.' },
  { k: 'w', name: 'Letter to Priya', sub: 'Word · 2 pages', body: LETTER, place: 'Third paragraph', ask: 'Friendlier, and we’re closed on Sunday.', work: 'Claude is changing the letter', did: 'The third paragraph is new', also: 'Everything else is as it was.' },
  { k: 'p', name: 'What we bake', sub: 'PowerPoint · 12 slides', body: DECK, place: 'Slide 2, the picture', ask: 'Use the photo of the new cake.', work: 'Claude is changing slide 2', did: 'Another picture', also: 'Same place, same size, nothing stretched.' },
];
const SAYS = ['<b>A cell or six,</b> a whole column, or a number in the third sheet.', '<b>A word, a sentence, a paragraph.</b> The rest of the letter stays yours.', '<b>A title, a line, a picture.</b> The other slides don’t notice.'];
const screen = (f, i) => `<div class="cg-f" data-f="${i}" data-s="done"${i ? ' hidden' : ''}><div class="cg-h"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>${tile(f.k)}<p><b>${f.name}</b><small>${f.sub}</small></p>${icon('more', 20)}</div><div class="cg-b">${f.body}</div>
  <div class="cg-c cg-c--say"><p class="cg-chip">${tile(f.k)}<b>${f.place}</b></p><p class="cg-t">${f.ask}</p><p class="cg-send">${icon('plus', 19)}${icon('shield', 18)}<i>${icon('arrowUp', 18)}</i></p></div><div class="cg-c cg-c--work"><i class="cg-spin"></i><b>${f.work}</b></div>
  <div class="cg-c cg-c--done"><p><b>${f.did}</b><small>${f.also}</small></p><div><button type="button" data-a="undone">Undo</button><button type="button" data-a="kept">Keep</button></div></div><div class="cg-c cg-c--kept">${icon('check', 18)}<b>Kept</b></div><div class="cg-c cg-c--undone">${icon('check', 18)}<b>As it was before</b></div></div>`;

const PHONE = '<g transform="rotate(-14 26 150)"><rect x="12" y="126" width="24" height="42" rx="5" fill="#16181f"/><rect x="15" y="131" width="18" height="31" rx="2" fill="#9fe0ff"/></g>';
const HATS = ['#e2537c', '#f4b942', '#3f8f8a', '#5b82f2'];
const hat = (n) => `<svg class="cg-hat" viewBox="0 0 60 70" aria-hidden="true"><path d="M30 6l24 60H6z" fill="${HATS[n % 4]}"/><path d="M20 32l20 4M12 50l36 6" stroke="#fff" stroke-width="5" opacity=".7"/><circle cx="30" cy="7" r="7" fill="#fff"/></svg>`;
/** Eighteen who dance: you, three agents and the rest of the wedding. The line repeats, so it never ends. */
const LINE = Array.from({ length: 18 }, (_, i) => ({ 3: 'claude', 9: 'codex', 14: 'antigravity' })[i] || i);
const dancer = (who, i) => `<i class="cg-d" style="--i:${i % 18}">${typeof who === 'string' ? robot(who) : i % 18 === 6 ? person('maya', { full: true, arm: 'hold', hold: PHONE }) : person(who === 12 ? 'jonas' : who === 1 ? 'priya' : who === 16 ? 'ben' : somebody(who + 3), { full: true, arm: 'hold' })}${i % 3 === 1 ? hat(i) : ''}</i>`;
const LAMPS = `<svg class="cg-l" viewBox="-1300 0 2600 120" aria-hidden="true">${[-1300, -650, 0, 650].map((x) => `<path d="M${x} 6q325 150 650 0" fill="none" stroke="var(--wire)" stroke-width="2.500"/>${[0.1, 0.24, 0.38, 0.5, 0.62, 0.76, 0.9].map((k, i) => `<circle cx="${x + 650 * k}" cy="${12 + 300 * k * (1 - k)}" r="8" fill="${['#f4b942', '#ef7f7f', '#7cc6a2'][i % 3]}"/>`).join('')}`).join('')}</svg>`;

export const html = `<div class="cg"><div class="cg__s">${LAMPS}<div class="cg__r"><div class="cg__line">${[...LINE, ...LINE, ...LINE].map(dancer).join('')}</div></div><div class="cg__ph">${deviceHTML(screenOf('session-view-phone'), `<div class="cg-app">${FILES.map(screen).join('')}</div>`)}</div></div>
  ${keys('Which file is open', FILES.map((f) => KIND[f.k].name), 0)}<p class="of-say ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p></div>`;

/** Seconds: you touch the place, you say it, it is being changed, there it is, and the next file. */
const T = { touch: 0.5, say: 0.95, send: 2.3, done: 3.1, end: 7.2 };
export function mount(host) {
  const el = host.querySelector('.cg'), files = [...el.querySelectorAll('.cg-f')], asks = files.map((f) => f.querySelector('.cg-t')), buttons = [...el.querySelectorAll('.of-k button')], line = el.querySelector('.cg__line'), text = el.querySelector('.of-say > span');
  let on = 0, since = STILL ? 9 : 0, hold = 0, mine = '';
  const state = (s) => { if (files[on].dataset.s !== s) files[on].dataset.s = s; };
  const open = (i) => { on = i; since = STILL ? 9 : 0; mine = ''; files.forEach((f, k) => { f.hidden = k !== i; }); press(buttons, i); text.innerHTML = SAYS[i]; state(STILL ? 'done' : 'look'); };
  buttons.forEach((b, i) => { b.onclick = () => { hold = 5; open(i); }; });
  files.forEach((f) => { f.onclick = (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a) { mine = a; since = T.done; hold = 0; state(a); } }; });
  if (!STILL) open(0);
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt;
    if (since > T.end + hold) { hold = 0; open((on + 1) % FILES.length); }
    if (!mine) { state(since < T.touch ? 'look' : since < T.say ? 'touch' : since < T.send ? 'say' : since < T.done ? 'work' : 'done'); typed(asks[on], FILES[on].ask, clamp((since - T.say - 0.1) / 0.95)); }
    line.style.setProperty('--x', `${((t * 34) % (18 * 96)).toFixed(1)}px`);
  } });
}
