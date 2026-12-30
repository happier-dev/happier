// One invitation, and the people who lean over the top of the page. Each finds something that is missing and says so on the line it is
// about; the agent suggests the words, and you put them in. Three comments later the invitation says everything it should.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, timeline } from '../scene.js';
import { PEOPLE, agent, face, person, sign } from '../teams/people.js';
import { viewer } from './viewer.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** The three places somebody has a word about: what stands there, who asks, and what the agent would write instead. */
const ASKS = [
  { at: 'when', who: 'maya', old: 'on Saturday', is: 'on Saturday, from 10 to 4', text: 'From when? My aunt will be there at six.', why: 'The shop opens at ten that day.' },
  { at: 'food', who: 'priya', old: 'bread', is: 'bread, nine pizzas and lemonade', text: 'Only bread?', why: 'Nine pizzas, says the app you saved.' },
  { at: 'shop', who: 'jonas', old: 'our new shop', is: 'our new shop at 4 Mill Street, next to the bridge,', text: 'And where is that?', why: 'From the lease in your files.' },
];
/** The shop itself, a picture in the document. */
const SHOP = `<svg class="pg__s" viewBox="0 0 560 130" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><rect width="560" height="130" fill="#cfe0e4"/><path d="M0 118h560v12H0z" fill="#b9ad9a"/><path d="M0 34h96v84H0zM464 22h96v96h-96z" fill="#d9c9b2"/><path d="M96 12h368v106H96z" fill="#8c3f35"/><rect x="208" y="17" width="144" height="19" rx="4" fill="#fffaf0"/><text x="280" y="31.5" font-size="14" font-weight="600" text-anchor="middle" fill="#2b211a">Rye &amp; Co.</text><path d="M118 64h196v44H118zM346 64h52v54h-52z" fill="#ffe3a3"/>${Array.from({ length: 12 }, (_, i) => `<path d="M${112 + i * 28} 42h28v14a14 9 0 0 1-28 0z" fill="${i % 2 ? '#fffaf0' : '#d7573f'}"/>`).join('')}<path d="M112 98h208v12H112z" fill="#6b2f28"/><path d="M130 98c0-18 34-18 34 0zM176 98c0-20 40-20 40 0zM228 98c0-16 30-16 30 0zM270 98c0-18 34-18 34 0z" fill="#c9792e"/><circle cx="390" cy="94" r="3" fill="#6b2f28"/><path d="M420 118c0-30 28-30 28 0z" fill="#5f9a4c"/><rect x="422" y="102" width="24" height="16" fill="#a4602c"/></svg>`;
const FIRST = { shop: 'our new shop', when: 'on Saturday', food: 'bread' }, BASE = 3, YOU = '<i class="pf pg__you">Y</i>', CLAUDE = `<i class="pf pg__ai"><svg viewBox="0 0 24 24" aria-hidden="true">${sign('claude', 3, 3, 18)}</svg></i>`;
/** One passage in the text: as it is, marked by a comment, or with the suggestion written into it. */
const words = (at, text, ask, open) => (ask && ask.at === at ? (open ? `<del>${ask.old}</del> <ins>${ask.is}</ins>` : `<mark>${text}</mark>`) : text);
const prose = (tx, ask, open) => `<p class="pg__t">Opening party</p><p>We are opening ${words('shop', tx.shop, ask, open)} ${words('when', tx.when, ask, open)}. Come and see it, smell it and taste it.</p><p>There will be ${words('food', tx.food, ask, open)}. Bring anyone you like. Dogs too, if they like bread.</p>`;
const msg = (pic, name, text) => `<div class="pg__m">${pic}<p><b>${name}</b>${text}</p></div>`;
const note = (ask, { state = 'open', v = 0, replies = [] } = {}) => `<q>${ask.old}</q>${msg(face(ask.who), PEOPLE[ask.who].name, ask.text)}${replies.map((r) => msg(YOU, 'You', esc(r))).join('')}${state === 'asked' ? '' : msg(CLAUDE, 'Claude suggests an edit', ask.why)}
  <div class="pg__k">${state === 'open' ? '<button type="button" class="aui-btn" data-no>Decline</button><button type="button" class="aui-btn aui-btn--primary" data-yes>Accept</button>' : state === 'accepted' ? `<p class="is-ok">${icon('check', 14)}Accepted, version ${v}<button type="button" data-undo>Undo</button></p>` : state === 'undone' ? `<p>Undone, version ${v}. The text is back as it was.</p>` : state === 'declined' ? '<p>Declined. The text stays as it was.</p>' : ''}</div>`;
const list = (versions, open) => `<p class="pg__vh"><b>Versions</b><small>Restoring saves a new version.</small></p><ol>${versions.map((x, i) => `<li><b>Version ${x.n}</b>${i ? `<span><button type="button" data-compare="${x.n}" aria-pressed="${open === x.n}">Compare</button><button type="button" data-restore="${x.n}">Restore</button></span>` : '<em>Current</em>'}<small>${x.how}</small></li>`).join('')}</ol>`;
const compared = (from, to) => { const say = (k) => (from[k] === to[k] ? to[k] : `<del>${from[k]}</del> <ins>${to[k]}</ins>`); return `<p class="pg__t">Opening party</p><p>We are opening ${say('shop')} ${say('when')}. Come and see it, smell it and taste it.</p><p>There will be ${say('food')}. Bring anyone you like. Dogs too, if they like bread.</p>`; };
const factLine = (v, open) => `Document · Version ${v}${open ? ' · 1 suggestion' : ''} · Shared with Rye & Co.`;
const DONE = { shop: ASKS[2].is, when: ASKS[0].is, food: ASKS[1].is };
const lean = (who, inner, i) => `<li data-who="${who}"${i === 0 ? ' data-up' : ''}>${inner}</li>`;

export const html = `<div class="pg"><ul class="pg__l" aria-hidden="true">${[...ASKS.slice(0, 2).map((a, i) => lean(a.who, person(a.who), i)), lean('claude', agent('claude'), 1), lean('jonas', person('jonas'), 1)].join('')}</ul>
  ${viewer({ g: 'list', title: 'Opening party', facts: factLine(BASE, true), history: true, body: `<div class="pg__b"><article class="ed-reserve"><div data-text>${prose(FIRST, ASKS[0], true)}</div>${reserveHTML([compared(FIRST, DONE)], 'div')}${SHOP}</article>
    <aside><div class="ed-reserve"><div data-note aria-live="polite">${note(ASKS[0])}</div>${reserveHTML([note(ASKS[0], { replies: ['Reply'] }), list([6, 5, 4, 3].map((n) => ({ n, how: 'Claude’s edit, accepted by you' })), 0)], 'div').replaceAll('<button', '<span').replaceAll('</button>', '</span>')}</div>
      <form><input type="text" placeholder="Reply…" aria-label="Reply" maxlength="120" autocomplete="off"><button type="submit" aria-label="Send reply" disabled>${icon('arrowUp', 15)}</button></form></aside></div>` })}</div>`;

export function mount(host) {
  const el = host.querySelector('.pg'), text = el.querySelector('[data-text]'), margin = el.querySelector('[data-note]'), line = el.querySelector('.vw__h small'), hist = el.querySelector('[data-history]'), form = el.querySelector('form'), input = form.querySelector('input'), send = form.querySelector('button'), heads = [...el.querySelectorAll('.pg__l li')];
  let over = false, v, tx, versions, n, state, since, held = false, now = 0, looking, cmp, replies;
  const up = (who) => heads.forEach((h) => h.toggleAttribute('data-up', who.includes(h.dataset.who)));
  const save = (how, next) => { v += 1; tx = next; versions.unshift({ n: v, how, tx }); };
  const go = (next) => { state = next; since = now; draw(); };
  function draw() {
    const ask = ASKS[n], open = state === 'open';
    hist.setAttribute('aria-pressed', String(looking)); form.style.visibility = looking ? 'hidden' : '';
    if (looking) { const from = versions.find((x) => x.n === cmp); margin.innerHTML = list(versions.slice(0, 4), cmp); text.innerHTML = from ? compared(from.tx, tx) : prose(tx); } else { margin.innerHTML = note(ask, { state, v, replies }); text.innerHTML = prose(tx, state === 'open' || state === 'asked' ? ask : null, open); }
    line.textContent = factLine(v, open); up(state === 'end' ? ['maya', 'priya', 'jonas', 'claude'] : state === 'asked' ? [ask.who] : open ? [ask.who, 'claude'] : [ask.who]);
  }
  function start() { v = BASE; tx = { ...FIRST }; versions = [{ n: 3, how: 'Edited by you', tx }, { n: 2, how: 'Saved by agent session', tx: { shop: 'the shop', when: 'soon', food: 'bread' } }]; n = 0; looking = false; cmp = 0; replies = []; go('asked'); }
  const accept = () => { save('Claude’s edit, accepted by you', { ...tx, [ASKS[n].at]: ASKS[n].is }); go('accepted'); };
  const on = () => { if (n < ASKS.length - 1) { n += 1; replies = []; go('asked'); } else { looking = true; cmp = 0; go('end'); } };
  margin.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return; held = true;
    if (b.hasAttribute('data-yes')) accept(); else if (b.hasAttribute('data-no')) go('declined');
    else if (b.hasAttribute('data-undo')) { save('Undid the accepted edit', { ...tx, [ASKS[n].at]: ASKS[n].old }); go('undone'); }
    else if (b.dataset.compare) { cmp = cmp === +b.dataset.compare ? 0 : +b.dataset.compare; draw(); }
    else if (b.dataset.restore) { const from = versions.find((x) => x.n === +b.dataset.restore); save(`Restored version ${from.n}`, from.tx); cmp = 0; draw(); }
  };
  hist.onclick = () => { held = true; looking = !looking; cmp = 0; if (!looking && state === 'end') { start(); return; } draw(); };
  input.oninput = () => { held = true; send.disabled = !input.value.trim(); };
  form.onsubmit = (e) => { e.preventDefault(); const said = input.value.trim(); if (!said) return; held = true; replies = [said]; input.value = ''; send.disabled = true; draw(); };
  margin.onpointerenter = () => { over = true; }; margin.onpointerleave = () => { over = false; };
  start(); if (STILL) { go('open'); }
  timeline({ el, frame(t) {
    now = t; if (STILL || looking && state !== 'end') return; const u = t - since;
    if (state === 'asked' && u > (now < 2 ? 0.4 : 1.2)) go('open');
    else if (state === 'open' && !held && !over && u > 2.2) accept();
    else if (state === 'accepted' && u > (held ? 3 : 1.3) || (state === 'declined' || state === 'undone') && u > 2.6) on();
    else if (state === 'end' && !held && u > 5.5) start();
  } });
}
