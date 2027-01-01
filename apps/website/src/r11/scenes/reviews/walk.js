// The App's own One by one (ReviewOneByOne): forty findings, and only one in front of you. The blockers come alone, each with its lines, how it is known
// and what to do; then a stop that says what is left; the small remarks get one answer; and at the end there is one message. Words, order and
// answers are the App's (reviewOneByOne.en.ts); a card goes right to be fixed, left to stay, down for later.
import { icon } from '../../engines/aui.js';
import { STILL, set, timeline } from '../scene.js';
import { line, tell } from './stage.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** `to` is what the example does with it. */
const BLOCKERS = [
  { title: 'Two people can buy the last cake', at: 'stock.ts:18', by: 'Claude, Codex', code: ['const left = await stock(cake)', 'if (left > 0) {', '  await sell(cake, buyer)', '}'], bad: 1, why: 'When two orders come in the same second, both see one cake left.', how: 'Codex placed two orders at once, and both went through.', fix: 'Take the cake out of stock in the same step as the sale.', ask: 'Yes. The second order has to wait for the first.', to: 'fix' },
  { title: 'The voucher is taken off twice', at: 'basket.ts:44', by: 'Claude', code: ['total -= voucher.amount', '', '// later, in checkout', 'total -= voucher.amount'], bad: 3, why: 'A basket with a voucher loses its amount in the basket and at the till.', how: 'Claude followed the total through both files.', fix: 'Take it off at the till only.', ask: 'Only with a voucher. Every other basket is right.', to: 'fix' },
  { title: 'Nobody gets the order email', at: 'mail.ts:9', by: 'Codex', code: ['async function confirm(order) {', '  if (!order.paid) {', '    await send(order.email)', '  }'], bad: 1, why: 'The email goes out only when the order isn’t paid.', how: 'Codex ran the test for a paid order. No email was sent.', fix: 'Turn the condition round.', ask: 'Since this change. Before, there was no condition.', to: 'fix' },
  { title: 'New prices show up tomorrow', at: 'prices.ts:3', by: 'Codex', code: ['export const prices = cache(', '  loadPrices,', '  { hours: 24 },', ')'], bad: 2, why: 'The price list is kept for a day, so a change is seen a day later.', how: 'Codex read how the list is loaded.', fix: 'Load the list again after a price was changed.', ask: 'Only the price list. Everything else is loaded each time.', to: 'leave' },
];
const SHOULD = ['The basket forgets its last cake', 'Cancel asks twice', 'Dates in the wrong order', 'The phone number has no check', 'Search is slow with accents', 'No test for a refund', 'Back leaves the checkout', 'The map loads on every page', 'A photo without a description'];
const SMALL = [['Two names for the same thing', 'basket.ts:3'], ['A comment that isn’t true any more', 'till.ts:71'], ['Three spaces too many', 'menu.css:12']], SMALLS = 27, ALL = BLOCKERS.length + SHOULD.length + SMALLS;
const KEYS = { finding: ['Leave it', 'Later', 'Ask', 'Fix it'], stop: ['Later', `Fix all ${SHOULD.length}`, 'Go on'], small: [`Leave all ${SMALLS}`, 'Later', `Fix all ${SMALLS}`], send: [] };
const SAYS = ['<b>Forty findings, and one in front of you.</b> The blockers come first.', '<b>One message for your agent.</b> It has what you chose, and nothing else.'];

const words = (title, text) => `<div class="obo__w"><h3>${title}</h3>${text ? `<p>${text}</p>` : ''}</div>`;
const finding = (b, asked) => `<div class="obo__f"><div class="obo__a"><pre>${b.code.map((c, i) => `<code${i === b.bad ? ' data-bad' : ''}>${esc(c) || ' '}</code>`).join('')}</pre><div><h3>${b.title}</h3><p>${b.why}</p><small>Blocker · <span>${b.at}</span></small></div></div>
  <div class="obo__b"><p>${icon('check', 17)}<span><b>How it was checked</b>${b.how}</span></p><p>${icon('wrench', 17)}<span><b>Suggested fix</b>${b.fix}</span></p>${asked ? `<p class="obo__q">${icon('chat', 17)}<span><b>You asked ${b.by.split(',')[0]}: does this really happen?</b>${b.ask}</span></p>` : ''}</div></div>`;
const stop = (done, should) => words(`${done} blockers decided`, `${should} more should be fixed. ${SMALLS} small remarks come last.`) + `<ul class="obo__o">${SHOULD.map((s) => `<li>${s}</li>`).join('')}</ul>`;
const small = words(`${SMALLS} small remarks`, 'They matter less than the rest, so one answer counts for all of them.') + `<ul class="obo__r">${SMALL.map(([t, at]) => `<li><b>${t}</b><small>${at}</small></li>`).join('')}<li>and ${SMALLS - SMALL.length} more</li></ul>`;
const plural = (k, one, many) => (k === 1 ? one : many);
function send(fix, leave, later) {
  const rest = [leave && plural(leave, '1 stays as it is.', `${leave} stay as they are.`), later && `${later} for later.`].filter(Boolean).join(' ');
  if (!fix.length) return words('Nothing to fix', rest);
  const listed = fix.length > 5 ? fix.slice(0, 4) : fix;
  return `<div class="obo__m">${words(plural(fix.length, 'Fix this one?', `Fix these ${fix.length}?`), 'A new session gets one message.')}<div class="obo__e"><p>${icon('folder', 15)}Fixes in shop</p><ol>${listed.map((t) => `<li>${t}</li>`).join('')}</ol>${fix.length > listed.length ? `<small>and ${fix.length - listed.length} more</small>` : ''}<em>Add something</em></div><p class="obo__x">${rest}${leave ? ' <u>Always leave this kind</u>' : ''}</p></div>`;
}

export const html = `<div class="obo"><div class="obo__p"><div class="obo__h"><i>${icon('chevR', 18)}</i><p><b>Checkout in two steps</b><span>1 of ${ALL} · found by ${BLOCKERS[0].by}</span></p></div><p class="obo__n"><i></i></p>
    <div class="obo__d"><div class="obo__c">${finding(BLOCKERS[0])}</div></div><div class="obo__k" role="group" aria-label="This finding">${KEYS.finding.map((k) => `<button type="button">${k}</button>`).join('')}</div></div>
  ${line(SAYS)}</div>`;

/** Seconds a step stays before the example presses, and which key. */
const WAIT = [1.1, 1.7, 1.7, 1.9, 1.9, 1.9, 3.6], DONE = 3;
export function mount(host) {
  const el = host.querySelector('.obo'), deck = el.querySelector('.obo__d'), at = el.querySelector('.obo__h span'), bar = el.querySelector('.obo__n i'), keys = [...el.querySelectorAll('.obo__k button')], says = el.querySelector('.rs-l > span');
  let step = 0, since = 0.35, held = false, asked = false, fix = [], leave = 0, later = 0, decided = 0, sent = false;
  const kind = () => (step < BLOCKERS.length ? 'finding' : ['stop', 'small', 'send'][step - BLOCKERS.length]);
  function paint(way) {
    const k = kind(), old = deck.querySelector('.obo__c:not([data-gone])'), body = k === 'finding' ? finding(BLOCKERS[step], asked) : k === 'stop' ? stop(BLOCKERS.length, SHOULD.length) : k === 'small' ? small : send(fix, leave, later);
    if (way && !STILL) { const card = document.createElement('div'); card.className = 'obo__c'; card.innerHTML = body; old.dataset.gone = way; old.setAttribute('aria-hidden', 'true'); setTimeout(() => old.remove(), 420); deck.append(card); } else old.innerHTML = body;
    set(at, k === 'finding' ? `${step + 1} of ${ALL} · found by ${BLOCKERS[step].by}` : k === 'stop' ? 'The blockers are done' : decided < ALL ? `${ALL - decided} still open` : 'All decided');
    bar.style.width = `${(decided / ALL) * 100}%`; const names = k === 'send' ? [sent ? 'Done' : fix.length ? plural(fix.length, 'Fix this one', `Fix these ${fix.length}`) : 'Done'] : KEYS[k], had = keys.indexOf(document.activeElement);
    keys.forEach((b, i) => { b.hidden = i >= names.length; if (!b.hidden) set(b, names[i]); b.toggleAttribute('data-main', i === names.length - 1 && k !== 'small'); b.removeAttribute('data-tap'); });
    if (had >= names.length) keys[names.length - 1].focus({ preventScroll: true });
    deck.toggleAttribute('data-last', k === 'send'); tell(says, SAYS[sent ? 1 : 0], held);
  }
  const go = (way) => { step += 1; since = 0; asked = false; paint(way); };
  const again = () => { step = 0; since = 0; asked = sent = false; fix = []; leave = later = decided = 0; paint('down'); };
  function press(i) {
    const k = kind();
    if (k === 'finding') { if (i === 2) { asked = true; since = 0; paint(); return; } decided += 1; if (i === 3) fix.push(BLOCKERS[step].title); else if (i === 0) leave += 1; else later += 1; go(i === 3 ? 'right' : i === 0 ? 'left' : 'down'); }
    else if (k === 'stop') { decided += SHOULD.length; if (i === 1) fix.push(...SHOULD); else later += SHOULD.length; go(i === 1 ? 'right' : 'down'); }
    else if (k === 'small') { decided += SMALLS; if (i === 2) fix.push(...Array.from({ length: SMALLS }, (_, n) => SMALL[n % SMALL.length][0])); else if (i === 0) leave += SMALLS; else later += SMALLS; go(i === 2 ? 'right' : i === 0 ? 'left' : 'down'); }
    else if (sent || !fix.length) again(); else { sent = true; since = 0; paint(); }
  }
  keys.forEach((b, i) => { b.onclick = () => { held = true; press(i); }; });
  paint();
  timeline({ el, frame(_, dt) {
    since += dt; if (held || STILL) return;
    const k = kind(), next = k === 'finding' ? (BLOCKERS[step].to === 'fix' ? 3 : 0) : k === 'stop' ? 1 : 0, wait = sent ? DONE : WAIT[step];
    keys.forEach((b, i) => b.toggleAttribute('data-tap', i === next && since > wait - 0.22)); if (since > wait) press(next);
  } });
}
