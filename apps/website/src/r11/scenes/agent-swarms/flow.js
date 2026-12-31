// The app's own Flow (SessionWorkFlow.tsx, its words from stepInTranslations.ts) for a job of 226 pieces: one sentence says which piece holds up the
// most, how many start when it's done and how many after that. The parts are boxes with a line to what waits for them, one small block for each piece.
// Press a piece, and what it waits for and what waits for it stays lit.
import { icon, mark } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, press, timeline } from '../scene.js';

/** The four open pieces: [title, whoever is on it, which parts wait for it in the end, how many pieces that is]. */
const PIECES = [['One format for prices', 'codex', ['basket', 'checkout', 'invoices', 'languages', 'mails'], 171], ['Round to five cents', 'claude', ['basket', 'languages'], 82], ['Prices with tax', 'antigravity', ['checkout', 'languages', 'mails'], 112], ['Old prices stay', 'claude', ['invoices'], 22]];
/** The parts: [id, name, pieces, done, at work, what it waits for]. Photos waits for nobody. */
const PARTS = [['prices', 'Prices', 18, 14, 1, []], ['photos', 'Photos', 40, 31, 9, []], ['basket', 'Basket', 34, 0, 0, ['prices']], ['checkout', 'Checkout', 46, 0, 0, ['prices']], ['invoices', 'Invoices', 22, 0, 0, ['prices']], ['languages', 'Languages', 48, 0, 0, ['basket', 'checkout']], ['mails', 'Mails', 18, 0, 0, ['checkout']]];
const ALL = PARTS.reduce((n, p) => n + p[2], 0);
const HEADS = [
  ['One format for prices holds up the most', 'When it’s done, 3 start right away and 168 after that. <b>18 min</b> so far.', 'Open it'],
  ['One format for prices holds up the most', 'When it’s done, 3 start right away and 168 after that. <strong>No word for 15 min.</strong>', 'See what’s wrong'],
  ['Prices with tax holds up the most', 'When it’s done, 46 start right away and 66 after that. <b>1 min</b> so far.', 'Open it'],
];
const SAYS = ['<b>171 pieces wait for one.</b> So you know which one to look at.', '<b>It has gone quiet.</b> You read since when, and open it from here.', '<b>Three begin by themselves.</b> And the next one that matters is named.'];
const KEYS = ['Right now', 'No word for a while', 'It’s done'];
const waits = (i, at) => (i === 0 || at === 2 ? 'Waits for nobody.' : `Waits for ${PIECES[0][0]}.`);

const cells = (n, done, on) => Array.from({ length: n }, (_, i) => `<i${i < done ? ' data-s="done"' : i < done + on ? ' data-s="on"' : ''}></i>`).join('');
const box = ([id, name, n, done, on], more = '') => `<div class="sw-ho__p" data-part="${id}" data-total="${n}"><div class="sw-ho__t">${icon(more ? 'chevD' : 'chevR', 14)}<p><b>${name}</b><small>${done} of ${n}</small></p><span class="sw-ho__m" aria-hidden="true">${cells(n, done, on)}</span></div>${more}</div>`;
const piece = ([title, who], i) => `<button type="button" data-i="${i}"><b>${title}</b><span>${mark(who, 14)}<em>${i ? 'Waits' : 'Working'}</em></span></button>`;
/** Lines between two rows, in a picture 600 wide whatever the window is: from x to x. */
const wires = (list, cls = '') => `<svg class="sw-ho__w ${cls}" viewBox="0 0 600 40" preserveAspectRatio="none" aria-hidden="true">${list.map(([a, b, name]) => `<path d="M${a} 0C${a} 20 ${b} 20 ${b} 40"${name ? ` data-to="${name}"` : ''}/>`).join('')}</svg>`;
const head = ([title, words, act]) => `<div><p class="sw-ho__b">${title}</p><p>${words}</p></div><button type="button" class="sw-ho__o">${act}</button>`;

export const html = `<div class="sw-ho" data-at="0">
  <div class="sw-k" role="group" aria-label="The piece everybody waits for">${KEYS.map((k, i) => `<button type="button" aria-pressed="${!i}">${k}</button>`).join('')}</div>
  <p class="sw-say ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p>
  <div class="aui sw-ho__a" role="group" aria-label="Flow of a job with ${ALL} pieces">
    <div class="sw-ho__top"><p><b>The new shop</b><small>${ALL} pieces, led by Claude</small></p><p class="sw-ho__v" aria-hidden="true"><span>List</span><span>Board</span><span>Map</span><span data-on>Flow</span></p></div>
    <div class="sw-ho__h" aria-live="polite">${head(HEADS[0])}</div>
    <div class="sw-ho__f">
      <div class="sw-ho__p sw-ho__root"><div class="sw-ho__t">${icon('layers', 18)}<p><b>${ALL} pieces</b><small>The new shop</small></p>${mark('claude', 17)}</div></div>
      ${wires([[300, 205], [300, 512]], 'sw-ho__w--0')}
      <div class="sw-ho__r sw-ho__r--1">${box(PARTS[0], `<div class="sw-ho__c">${PIECES.map(piece).join('')}</div>`)}${box(PARTS[1])}</div>
      ${wires([[120, 100, 'basket'], [205, 300, 'checkout'], [290, 500, 'invoices']])}
      <div class="sw-ho__r">${PARTS.slice(2, 5).map((p) => box(p)).join('')}</div>
      ${wires([[100, 185, 'languages'], [290, 215, 'languages'], [310, 415, 'mails']])}
      <div class="sw-ho__r sw-ho__r--2">${PARTS.slice(5).map((p) => box(p)).join('')}</div>
    </div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-ho'), top = el.querySelector('.sw-ho__h'), keys = [...el.querySelectorAll('.sw-k button')], cards = [...el.querySelectorAll('.sw-ho__c button')], say = el.querySelector('.sw-say > span'), parts = Object.fromEntries([...el.querySelectorAll('[data-part]')].map((p) => [p.dataset.part, p])), lines = [...el.querySelectorAll('[data-to]')];
  let at = 0, chosen = -1, mine = false, since = 0;
  const marks = (id, n, done, on) => { const p = parts[id]; p.querySelector('small').textContent = `${done} of ${n}`; [...p.querySelectorAll('.sw-ho__m i')].forEach((m, i) => { const s = i < done ? 'done' : i < done + on ? 'on' : ''; if ((m.dataset.s ?? '') !== s) { if (s) m.dataset.s = s; else delete m.dataset.s; } }); };
  function show() {
    const [title, , , count] = PIECES[chosen] ?? [], text = chosen < 0 ? head(HEADS[at]) : `<div><p class="sw-ho__b">${title}</p><p>${chosen === 0 && at === 2 ? 'Done.' : `${waits(chosen, at)} ${count} wait for it.`}</p></div><span class="sw-ho__two"><button type="button" class="sw-ho__o">Open it</button><button type="button" class="sw-ho__all">Show all</button></span>`;
    if (top.said !== text) { top.said = text; top.innerHTML = text; const all = top.querySelector('.sw-ho__all'); if (all) all.onclick = () => { const was = cards[chosen]; chosen = -1; show(); was.focus({ preventScroll: true }); }; }
    if (say.said !== SAYS[at]) { say.said = SAYS[at]; say.innerHTML = SAYS[at]; }
    el.dataset.at = at; press(keys, at); el.toggleAttribute('data-chosen', chosen >= 0);
    const lead = chosen >= 0 ? chosen : at === 2 ? 2 : 0, lit = new Set(PIECES[lead][2]);
    cards.forEach((c, i) => { const word = c.querySelector('em'), text_ = i === 0 ? (at === 2 ? 'Done' : at === 1 ? 'No word for 15 min' : 'Working') : at === 2 ? 'Working' : 'Waits'; if (word.textContent !== text_) word.textContent = text_; c.dataset.s = i === 0 ? (at === 2 ? 'done' : at === 1 ? 'quiet' : 'on') : at === 2 ? 'on' : 'wait'; c.toggleAttribute('data-lit', chosen < 0 ? i === lead : i === chosen || chosen === 0 || (i === 0 && at !== 2)); c.setAttribute('aria-pressed', String(i === chosen)); });
    for (const [id, p] of Object.entries(parts)) p.toggleAttribute('data-dim', chosen >= 0 && id !== 'prices' && !lit.has(id));
    lines.forEach((l) => l.toggleAttribute('data-lit', lit.has(l.dataset.to))); marks('prices', 18, at === 2 ? 15 : 14, at === 2 ? 3 : 1);
  }
  const go = (i) => { at = i; chosen = -1; since = 0; show(); };
  keys.forEach((k, i) => { k.onclick = () => { mine = true; go(i); }; }); cards.forEach((c, i) => { c.onclick = () => { mine = true; chosen = chosen === i ? -1 : i; show(); }; });
  show(); let photos = 31, wait = 0;
  timeline({ el, frame(t, dt) { if (STILL || !dt) return; since += dt; if (!mine && since > [2.6, 3, 4.4][at]) go((at + 1) % 3); wait += dt; if (wait > 1.7 + hash(photos) && photos < 40) { wait = 0; photos++; marks('photos', 40, photos, Math.min(9, 40 - photos)); } } });
}
