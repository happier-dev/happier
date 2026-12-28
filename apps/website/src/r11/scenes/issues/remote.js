// Four old television sets on one sideboard, each showing a ticket in its own tracker, and one remote for all of them. Aim at a set, press what you
// want, and it asks first: nothing is written until you press OK. Then the ticket changes over there, in Linear, Jira, GitHub or Happier.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, press, run } from '../scene.js';
import { CHECK } from './parts.js';

const HAPPIER = '<i class="mk"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M4 12.5l5 5L20 6.5"/></svg></i>';
const SETS = [
  { name: 'Linear', from: 'linear', hue: '#e0704e', id: 'CHK-221', title: 'Touch ID cancel leaves checkout disabled', state: 'Todo', next: 'In Progress', fresh: 'CHK-244' },
  { name: 'Jira', from: 'jira', hue: '#4f9c93', id: 'SHOP-88', title: 'Old address in the refund email', state: 'To Do', next: 'In Progress', fresh: 'SHOP-91' },
  { name: 'GitHub', from: 'github', hue: '#e9b04c', id: '#903', title: 'Checkout stays off after Apple Pay', state: 'Open', next: 'Closed', fresh: '#917' },
  { name: 'Happier', from: '', hue: '#7f8fdc', id: 'Task', title: 'Default cart currency for old carts', state: 'Ready', next: 'In review', fresh: 'Task' },
];
/** The buttons of the remote: what the set asks, and what the ticket shows once you said OK. */
const KEYS = [
  { name: 'New', ask: (s) => `Create a ticket in ${s.name}, linked to the error?`, done: (s) => ({ id: s.fresh, title: 'Cart total is empty for old carts', state: s.state, note: 'Linked to CHECKOUT-WEB-4F2' }) },
  { name: 'Move', ask: (s) => `Move ${s.id} to ${s.next}?`, done: (s) => ({ state: s.next, note: 'Moved by you' }) },
  { name: 'Assign', ask: (s) => `Assign ${s.id} to Priya?`, done: () => ({ note: 'Assigned to Priya' }) },
  { name: 'Comment', ask: (s) => `Post “Fixed in #2491” on ${s.id}?`, done: () => ({ note: '“Fixed in #2491”' }) },
];
const PLAY = [[0, 1], [1, 3], [2, 0], [3, 2]], FIRST = 0;
/** Seconds of one round: the press, the question, OK, the next set. */
const PRESS = 0.5, ASK = 0.85, OK = 2.3, LAP = 4.2;
const SAY = { aim: 'Aim at a set, then press what you want.', ask: '<b>It asks first.</b> Nothing is written until you press OK.', done: '<b>Done, over there.</b> The ticket changed in its own tracker.' };

const ticket = (s, now = {}) => `<p class="rc__id">${s.from ? mark(s.from) : HAPPIER}${now.id || s.id}<em>${now.state || s.state}</em></p><b>${now.title || s.title}</b><small${now.note ? '' : ' data-none'}>${now.note ? CHECK : ''}${now.note || 'No comments'}</small>`;
const question = (s, k) => `<p class="rc__q">${KEYS[k].ask(s)}</p><small class="rc__ok">OK to confirm</small>`;
const set = (s, i) => `<button type="button" class="rc__tv" style="--hue:${s.hue}" aria-pressed="${i === FIRST}" aria-label="Aim at ${s.name}"><svg class="rc__ant" viewBox="0 0 90 44" aria-hidden="true"><path d="M12 5l33 39L78 5" fill="none" stroke="#d8d2e0" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="5" r="5" fill="#d8d2e0"/><circle cx="78" cy="5" r="5" fill="#d8d2e0"/></svg><span class="rc__box"><span class="rc__scr">${i === FIRST ? question(s, PLAY[0][1]) : ticket(s)}</span><i class="rc__kn"></i></span><span class="rc__nm">${s.name}</span></button>`;
const PLANT = '<svg class="rc__pl" viewBox="0 0 120 190" aria-hidden="true"><path d="M60 130C30 110 10 70 22 34c26 20 40 60 38 96zM60 130c-6-46 4-90 26-116 12 40 0 90-26 116zM60 130c10-34 30-56 54-62-4 34-26 58-54 62z" fill="#4f9a63"/><path d="M30 126h60l-8 60H38z" fill="#d9714c"/><path d="M26 122h68v14H26z" fill="#c25f3c"/></svg>';
const LAMP = '<svg class="rc__la" viewBox="0 0 130 200" aria-hidden="true"><path d="M65 90v96" stroke="#d9a852" stroke-width="7"/><path d="M36 186h58v10H36z" fill="#d9a852"/><path d="M38 14h54l28 82H10z" fill="#ffe2a0"/></svg>';

export const html = `<div class="rc" data-s="ask"><canvas aria-hidden="true"></canvas><div class="rc__row">${PLANT}<div class="rc__sets" role="group" aria-label="Trackers">${SETS.map(set).join('')}</div>${LAMP}</div><div class="rc__side"></div>
  <div class="rc__r"><i class="rc__led"></i>${KEYS.map((k, i) => `<button type="button" data-key="${i}"><i></i>${k.name}</button>`).join('')}<button type="button" class="rc__go"><i>OK</i></button></div><p class="is-say ed-reserve"><span aria-live="polite">${SAY.ask}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.rc'), canvas = el.querySelector('canvas'), tvs = [...el.querySelectorAll('.rc__tv')], screens = tvs.map((t) => t.querySelector('.rc__scr')), keys = [...el.querySelectorAll('[data-key]')], ok = el.querySelector('.rc__go'), led = el.querySelector('.rc__led'), say = el.querySelector('.is-say span');
  const state = SETS.map(() => ({})); let aim = FIRST, key = PLAY[0][1], phase = STILL ? 'ask' : 'idle', beam = -9, now = 0, held = false, round = -1, sent = '', at = [0, 0], goals = [];
  const tell = (k) => { if (say.innerHTML !== SAY[k]) say.innerHTML = SAY[k]; };
  const show = (i, inner) => { screens[i].innerHTML = inner; if (!STILL) { screens[i].removeAttribute('data-snow'); void screens[i].offsetWidth; screens[i].setAttribute('data-snow', ''); } };
  const point = (i) => { if (phase === 'ask' && i !== aim) { show(aim, ticket(SETS[aim], state[aim])); phase = 'idle'; } aim = i; press(tvs, i); };
  const ask = (k) => { key = k; phase = 'ask'; beam = now; keys.forEach((b, i) => b.toggleAttribute('data-down', i === k)); setTimeout(() => keys[k].removeAttribute('data-down'), 260); show(aim, question({ ...SETS[aim], ...state[aim] }, k)); el.dataset.s = 'ask'; tell('ask'); };
  const confirm = () => { if (phase !== 'ask') return; phase = 'done'; beam = now; Object.assign(state[aim], KEYS[key].done({ ...SETS[aim], ...state[aim] })); show(aim, ticket(SETS[aim], state[aim])); el.dataset.s = 'done'; ok.toggleAttribute('data-down', true); setTimeout(() => ok.removeAttribute('data-down'), 260); tell('done'); };
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout() { const o = canvas.getBoundingClientRect(), mid = (n) => { const r = n.getBoundingClientRect(); return [r.left - o.left + r.width / 2, r.top - o.top + r.height / 2]; }; at = mid(led); goals = screens.map(mid); },
    frame(c, t) {
      now = t;
      if (!STILL && !held) {
        const n = Math.floor(t / LAP), u = t - n * LAP, [i, k] = PLAY[n % PLAY.length]; if (n !== round) { round = n; sent = ''; if (n && n % PLAY.length === 0) state.forEach((s, q) => { state[q] = {}; screens[q].innerHTML = ticket(SETS[q]); }); point(i); el.dataset.s = ''; }
        if (u > PRESS && !sent) { sent = 'ask'; ask(k); } else if (u > ASK + OK - PRESS && sent === 'ask') { sent = 'ok'; confirm(); }
      }
      // The signal on its way from the remote to the set.
      const u = (t - beam) / 0.5; if (u >= 0 && u < 1.3 && goals[aim]) { const [x, y] = goals[aim], a = Math.atan2(y - at[1], x - at[0]), far = Math.hypot(x - at[0], y - at[1]) - 40; c.strokeStyle = '#ffd98a'; c.lineCap = 'round'; for (let i = 0; i < 4; i++) { const k = u - i * 0.13; if (k <= 0 || k >= 1) continue; c.globalAlpha = Math.sin(k * Math.PI); c.lineWidth = 3.2; const w = clamp(0.5 - k * 0.3, 0.14); c.beginPath(); c.arc(at[0], at[1], 14 + far * k, a - w, a + w); c.stroke(); } c.globalAlpha = 1; }
    },
  };
  const mine = () => { if (!held) { held = true; round = -1; } };
  tvs.forEach((tv, i) => { tv.onclick = () => { mine(); point(i); if (phase !== 'ask') { el.dataset.s = ''; tell('aim'); } }; });
  keys.forEach((b, k) => { b.onclick = () => { mine(); ask(k); }; });
  ok.onclick = () => { mine(); confirm(); };
  if (!STILL) { screens[FIRST].innerHTML = ticket(SETS[FIRST]); el.dataset.s = ''; tell('aim'); }
  return run(scene);
}
