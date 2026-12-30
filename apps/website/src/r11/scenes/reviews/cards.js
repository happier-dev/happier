// The findings as a hand of cards on a felt table. Ask why and the card turns over: the one who found it answers, with the line it is about.
// Then it goes to one side or the other. Only the right side goes to your agent, who starts at once.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';
import { who } from './read.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** `to` is what the example does with it: 1 goes to your agent, 0 stays. */
const FINDINGS = [
  { sev: 'Blocker', title: 'The Pay button works twice', by: ['claude', 'codex'], found: 'Claude found it, Codex agrees', where: 'Checkout.tsx:41', why: 'Nothing stops a second press while the first payment is still running.', code: '<Button onPress={pay}>', to: 1, sha: 'a5c09e2' },
  { sev: 'Should fix', title: 'The newsletter sign-up is slow', by: ['codex'], found: 'Codex found it', where: 'checkout.ts:12', why: 'It could be faster. But it only starts after the payment, so nobody waits for it.', code: 'await subscribe(user)', to: 0 },
  { sev: 'Should fix', title: 'The focus jumps back to the first tab', by: ['maya'], found: 'Maya’s comment on the line', where: 'Tabs.tsx:44', why: 'This name follows the open tab. Can we name it after the tab itself?', code: '<Tab id={activeTab}>', to: 1, sha: 'c71d0b4' },
  { sev: 'Blocker', title: 'The card number ends up in the log', by: ['deepsec', 'claude'], found: 'DeepSec found it, Claude agrees', where: 'checkout.ts:7', why: 'The whole card is written down, not only its last four digits.', code: 'log.info("paying", { card })', to: 1, sha: '9e3f2a1' },
  { sev: 'Nit', title: 'Two names for the same thing', by: ['claude'], found: 'Claude found it', where: 'basket.ts:3', why: 'It is only style. Nobody in your shop will notice.', code: 'const cart = basket', to: 0 },
];
const NAME = { claude: 'Claude', codex: 'Codex', maya: 'Maya', deepsec: 'DeepSec' }, N = FINDINGS.length, NUMBER = ['none', 'one', 'two', 'three', 'four', 'five'];
const face = (id) => (id === 'maya' ? '<i class="cg__face">MR</i>' : who(id));
/** Seconds: a card is there, it is asked, it goes. */
const EACH = 4.2, ASK = 0.55, GO = 3.3, REST = 6, WORK = 2.4;
const say = (fix, stay) => {
  if (!fix && !stay) return ['Five findings.', 'What happens to each one is up to you.'];
  if (fix + stay < N) return [fix ? `Claude has ${NUMBER[fix]}, and is at work.` : 'Nothing to fix so far.', stay ? `${NUMBER[stay][0].toUpperCase()}${NUMBER[stay].slice(1)} stay${stay === 1 ? 's' : ''} as ${stay === 1 ? 'it is' : 'they are'}.` : ''];
  return [fix ? `Claude got ${fix === N ? 'all five' : `${NUMBER[fix]} of five`}.` : 'Nothing gets fixed.', stay ? 'The rest stays in the review, in case you change your mind.' : 'You asked for everything.'];
};
const said = ([a, b]) => `<b>${a}</b> ${b}`, SAYS = Array.from({ length: N + 1 }, (_, f) => Array.from({ length: N + 1 - f }, (_, s) => said(say(f, s)))).flat().sort((a, b) => b.length - a.length).slice(0, 3);

const card = (f, i) => `<article class="cg__c" style="--n: ${i}" data-sev="${f.sev === 'Blocker' ? 'high' : ''}"><div class="cg__i"><div class="cg__a"><p><b>${f.sev}</b><span>${f.by.map(face).join('')}</span></p><h3>${f.title}</h3><p><span>${f.found}</span><code>${f.where}</code></p></div>
  <div class="cg__a cg__a--b"><p><span>${face(f.by[0])}<b>${NAME[f.by[0]]}</b></span><code>${f.where}</code></p><p class="cg__y">${f.why}</p><pre>${esc(f.code)}</pre></div></div></article>`;
const pile = (side, head, note) => `<div class="cg__p" data-side="${side}"><p>${head}<span><b>${side === 'fix' ? 'Claude' : 'Left alone'}</b><small>${note}</small></span></p><ol></ol></div>`;
export const html = `<div class="cg"><div class="cg__s">${pile('stay', '<i class="cg__m"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M7 12h10"/></svg></i>', 'Nobody touches it')}
    <div class="cg__d">${FINDINGS.map(card).join('')}<button type="button" class="cg__again" data-away>Deal again</button></div>${pile('fix', `<i class="cg__m">${who('claude')}</i>`, 'Starts at once')}</div>
  <p class="cg__k" role="group" aria-label="This finding"><button type="button">Leave it</button><button type="button" aria-pressed="false">Ask why</button><button type="button">Fix it</button></p>
  <p class="cg__t ed-reserve"><span>${said(say(0, 0))}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cg'), cards = [...el.querySelectorAll('.cg__c')], [stay, fix] = el.querySelectorAll('ol'), again = el.querySelector('.cg__again'), row = el.querySelector('.cg__k'), keys = [...row.children], ask = keys[1], says = el.querySelector('.cg__t span');
  let top = 0, held = false, sent = [], clock = 0, asked = false, shown = '';
  const paint = () => {
    cards.forEach((c, i) => { const at = i - top; c.style.setProperty('--at', Math.max(0, at)); c.toggleAttribute('data-gone', at < 0); c.toggleAttribute('data-deep', at > 2); c.toggleAttribute('data-turned', at === 0 && asked); c.inert = at !== 0; });
    const over = top >= N; again.toggleAttribute('data-away', !over); again.inert = !over; row.toggleAttribute('data-away', over); row.inert = over; ask.setAttribute('aria-pressed', String(asked));
    const text = said(say(sent.filter((s) => s.fix).length, sent.filter((s) => !s.fix).length)); if (text !== shown) { shown = text; says.innerHTML = text; }
  };
  const turn = (on) => { if (asked !== on) { asked = on; paint(); } };
  function go(yes) {
    if (top >= N) return; const f = FINDINGS[top], li = document.createElement('li'); cards[top].dataset.to = yes ? 'fix' : 'stay';
    li.innerHTML = `<b>${f.title}</b><small></small>`; set(li.lastElementChild, yes ? 'At work' : 'Stays in the review'); (yes ? fix : stay).append(li);
    sent.push({ fix: yes, li, at: clock, sha: f.sha || 'd2f81c6' }); top += 1; asked = false; paint();
  }
  const deal = () => { top = 0; asked = false; sent = []; fix.replaceChildren(); stay.replaceChildren(); cards.forEach((c) => { delete c.dataset.to; }); paint(); };
  const scene = timeline({ el, frame(t, dt) {
    clock += dt;
    if (!held && !STILL) {
      const u = t % (N * EACH + REST), i = Math.min(N, Math.floor(u / EACH)), v = u - i * EACH;
      if (i < top - (v >= GO ? 1 : 0) || (i === 0 && v < 0.5 && top)) deal();
      if (i < N) { if (i === top && v > ASK && v < GO) turn(true); if (i === top && v >= GO) go(!!FINDINGS[i].to); }
      const tap = i < N && top <= i + 1 ? (Math.abs(v - ASK) < 0.16 ? 1 : Math.abs(v - GO) < 0.16 ? (FINDINGS[i].to ? 2 : 0) : -1) : -1; keys.forEach((k, n) => k.toggleAttribute('data-tap', n === tap));
    }
    sent.forEach((s) => { if (s.fix && !s.done && (STILL || clock > s.at + WORK)) { s.done = true; s.li.dataset.done = ''; set(s.li.lastElementChild, `Fixed in ${s.sha}`); } });
  } });
  const hold = () => { held = true; says.setAttribute('aria-live', 'polite'); keys.forEach((k) => k.removeAttribute('data-tap')); };
  keys[0].onclick = () => { hold(); go(false); scene.redraw(); }; keys[2].onclick = () => { hold(); go(true); scene.redraw(); }; ask.onclick = () => { hold(); turn(!asked); };
  again.onclick = () => { hold(); deal(); ask.focus({ preventScroll: true }); };
  paint();
}
