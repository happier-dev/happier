// A week of changes, each one reviewed as it lands, and a cat asleep in front of them. The clean ones pass in a whisper and it sleeps on;
// only the one that needs you wakes it.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';

const WEEK = [
  ['Mon', ['Faster search', 'Opening hours for the holidays', 'New photos of the loaves', 'Bigger order button', 'Tidy up the menu page', 'Fix the footer on tablets', 'Shorter order emails', 'Opening hours in the footer', 'Save a favourite', 'A softer white']],
  ['Tue', ['A dark look for the evening', 'Remember the last order', 'Prices in the basket', 'Update the map', 'Smaller images', 'Clearer error when offline', 'Sort breads by name', 'Lighter icons', 'Order again', 'Names on receipts']],
  ['Wed', ['Gift cards', 'Sold out label', 'Pick a collection time', 'Rename the old settings', 'Spelling in the FAQ', 'Tests for the calendar', 'Keyboard order in the menu', 'Close the menu with Escape', 'Holiday banner', 'Shorter links']],
  ['Thu', ['Move to the new address', 'Refund from the orders page', 'Allergens on every product', 'Load fonts earlier', 'Weekly report by email', 'Remove an unused table', 'Dates in the right language', 'Sort orders by day', 'A photo for every loaf', 'Fewer cookies']],
  ['Fri', ['Newsletter sign-up', 'Faster first page', 'Thank-you page', 'Undo for deleted notes', 'Fix a broken link', 'Icons for payment methods', 'Quantity by typing', 'Remember the basket', 'Pick up tomorrow', 'Card icons in the dark']],
  ['Sat', ['Sunday menu', 'Bread of the week', 'Copy the order number', 'Larger text on phones', 'Rounded totals', 'Clean up old drafts', 'Export orders', 'Tests for coupons', 'Oven times', 'Paste an address', 'Find a shop']],
  ['Sun', ['Tests for refunds', 'A calmer checkout', 'Update the plugins', 'Print a receipt', 'Search for allergens', 'Better page titles', 'A map on the contact page', 'Faster photos', 'Quiet hours', 'Back to the top']],
];
const LOUD = [3, 1], ALL = WEEK.flatMap(([, list]) => list).length, BEFORE = WEEK.slice(0, LOUD[0]).flatMap(([, list]) => list).length + LOUD[1];
/** Seconds a change is read for, when the loud one is heard and when the week is over. */
const EACH = 0.12, HEARD = BEFORE * EACH + 1, OVER = ALL * EACH + 1.4;
const ASK = { title: 'Pressing Refund twice pays twice.', text: 'Claude found it, and Codex agrees. Everything else this week was clean.' };
const CALM = ['Nothing for you.', 'Every change is read as it lands, and nobody disturbs you.'];
const DONE = { fix: ['Sent to your agent.', 'You’ll hear about it again only if something is still wrong.'], skip: ['Left as it is. Your call.', 'It stays in the review, in case you change your mind.'] };
const count = (n) => `<b class="tnum">${n}</b> clean reviews`;

const CAT = `<svg class="qt__c" viewBox="0 0 230 150" aria-hidden="true"><path class="qt__tail" d="M190 92C216 96 222 116 208 138"/><path d="M66 104C46 62 88 32 134 36C180 40 208 68 202 104z"/><ellipse cx="90" cy="98" rx="19" ry="8"/><g class="qt__h"><path d="M38 74L38 40L58 53Q66 50 74 53L95 40L94 74A28 25 0 0 1 38 74z"/><path class="qt__e" d="M47 77q6 5 12 0M73 77q6 5 12 0M63 87h6"/><g class="qt__o"><ellipse cx="53" cy="74" rx="6" ry="7"/><ellipse cx="79" cy="74" rx="6" ry="7"/><path d="M53 69v10M79 69v10"/></g></g><ellipse cx="54" cy="100" rx="17" ry="7"/><g class="qt__z"><path d="M12 48h9l-9 11h9"/><path d="M-6 24h12l-12 14h12"/></g></svg>`;

export const html = `<div class="qt"><div class="qt__w">${WEEK.map(([day, list], d) => `<p><b>${day}</b>${list.map((x, i) => `<span${d === LOUD[0] && i === LOUD[1] ? ' data-loud' : ''}>${x}</span>`).join(' ')}</p>`).join('')}</div>
  <div class="qt__a" data-s="ask">${CAT}<div class="ed-reserve"><div data-say><p class="qt__m">${mark('claude')}${mark('codex')}<span>Thursday, 16:20</span></p><h3>${ASK.title}</h3><p class="qt__d">${ASK.text}</p></div></div><p class="qt__b"><button type="button">Fix it</button><button type="button">Leave it</button></p></div>
  <p class="qt__n"><span>${count(ALL - 1)}</span><button type="button" aria-pressed="false">Turn it up</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.qt'), changes = [...el.querySelectorAll('.qt__w span')], loud = el.querySelector('[data-loud]'), card = el.querySelector('.qt__a'), title = card.querySelector('h3'), detail = card.querySelector('.qt__d'), [fix, skip] = card.querySelectorAll('button'), counted = el.querySelector('.qt__n b'), all = el.querySelector('.qt__n button');
  let answered = 0, how = 'fix';
  const scene = timeline({ el, still: OVER + 1, frame(t) {
    if (!STILL && t > OVER + 9 && (!answered || t > answered + 7)) { answered = 0; scene.t = 0; t = 0; }
    const at = Math.floor((t - 0.6) / EACH);
    changes.forEach((c, i) => { const s = i === at && !STILL ? 'now' : i < at || STILL ? 'read' : ''; if ((c.dataset.s || '') !== s) c.dataset.s = s; });
    loud.toggleAttribute('data-on', t > HEARD && !answered);
    const heard = t > HEARD + 0.6, state = !heard ? 'calm' : answered ? 'done' : 'ask', says = !heard ? CALM : answered ? DONE[how] : [ASK.title, ASK.text];
    set(title, says[0]); set(detail, says[1]); if (card.dataset.s !== state) card.dataset.s = state; fix.inert = skip.inert = state !== 'ask';
    const read = Math.max(0, Math.min(ALL, at)); set(counted, String(read > BEFORE ? read - 1 : read));
  } });
  const answer = (choice) => { how = choice; answered = Math.max(scene.t, HEARD + 1.3); if (STILL) scene.t = answered; scene.redraw(); };
  fix.onclick = () => answer('fix'); skip.onclick = () => answer('skip');
  all.onclick = () => { const open = el.toggleAttribute('data-all'); all.setAttribute('aria-pressed', String(open)); set(all, open ? 'Quiet again' : 'Turn it up'); };
}
