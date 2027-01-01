// The app itself: a session and its "Talk to other sessions" picker. Choose who, choose how, and see what comes back. The words, their order and the counts are the
// app's (SessionTalkPicker.tsx, session.participants.talk and returnedAnswer in the translations). Agents have the same choices as an Action.
import { icon, mark } from '../../engines/aui.js';
import { STILL, press, timeline } from '../scene.js';
import { on } from './parts.js';

const VERBS = ['Send', 'Ask', 'Post update'], MEANS = ['Information only. Nobody is asked to reply.', 'Each one answers once. Answers come back here as information.', 'Everyone following this session hears it, at their own level.'];
const UP = 'M12 4v16M5 11l7-7 7 7', DOWN = 'M5 4v9h13M13 8l5 5-5 5', SIDE = 'M4 8h15l-4-4M20 16H5l4 4', FILTER = 'M4 7h16M7 12h10M10 17h4', NEW = 'M12 5v14M5 12h14';
const g = (d) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
/** Each group: its message, and what each session in it says back. `null` passes. */
const TO = [
  { t: 'Manager', d: UP, ask: 'Free delivery from €40 or from €50?', who: [['claude', 'Shop relaunch', 'From €50. Maya decided that on Tuesday.']] },
  { t: 'My workers', d: DOWN, ask: 'Can I change the basket now?', who: [['codex', 'Basket tests', 'Give me ten minutes. Two tests are still red.'], ['opencode', 'Receipts', 'Yes. I only read from it.']] },
  { t: 'Siblings', d: SIDE, ask: 'Who shows a delivery time? Checkout needs the same one.', who: [['codex', 'Delivery page', 'Three days, five to Norway. It’s in delivery.json.'], ['antigravity', 'Product photos', null], ['claude', 'Newsletter', 'Friday’s issue says “in three days”.']] },
];
const MORE = [['A model, in a new session…', 'Choose its agent and model before sending', NEW], ['Matching…', 'Sessions that fit a filter', FILTER]];
const names = (o) => o.who.map((w) => w[1]).join(', ');
const slot = `<li class="at-r"><span class="at-m"></span><p><b></b> <em></em><small></small></p></li>`;

export const html = `<div class="at"><div class="at__w">
  <div class="at__left"><div class="at__h">${mark('claude', 18)}<p><b>Checkout</b><small>shop · Claude</small></p></div>
    <div class="at__pick" role="group" aria-label="Talk to other sessions"><div class="at__verbs" role="group" aria-label="How it goes">${VERBS.map((v, i) => `<button type="button" aria-pressed="${i === 1}">${v}</button>`).join('')}</div><p class="at__mean">${MEANS[1]}</p>
      <ul class="at__to">${TO.map((o, i) => `<li><button type="button" aria-pressed="${i === 2}"><span>${g(o.d)}</span><span class="at-t"><b>${o.t}</b><small>${names(o)}</small></span><i>${o.who.length}</i>${icon('check', 16)}</button></li>`).join('')}${MORE.map(([t, s, d]) => `<li class="at__more"><span>${g(d)}</span><span class="at-t"><b>${t}</b><small>${s}</small></span></li>`).join('')}</ul></div>
    <div class="at__comp"><p class="at__msg">${TO[2].ask}</p><span class="at__chip">${icon('send', 14)}<b>Ask Siblings</b></span><span class="at__go">${icon('arrowUp', 15)}</span></div></div>
  <div class="at-answers" aria-live="off"><p class="at__sum"><b>This session asked</b><span>Siblings · 3 sessions</span></p><ul>${slot.repeat(3)}</ul></div>
</div></div>`;

export function mount(host) {
  const el = host.querySelector('.at'), $ = (q) => el.querySelector(q), verbs = [...el.querySelectorAll('.at__verbs button')], to = [...el.querySelectorAll('.at__to button')], mean = $('.at__mean'), msg = $('.at__msg'), chip = $('.at__chip b'), box = $('.at-answers'), sum = $('.at__sum b'), whom = $('.at__sum span'), rows = [...el.querySelectorAll('.at-r')];
  let v = 1, k = 2, since = 0, held = false;
  function show() {
    const o = TO[k], post = v === 2; press(verbs, v); press(to, post ? -1 : k); to.forEach((b) => { b.disabled = post; }); mean.textContent = MEANS[v];
    msg.textContent = v === 1 ? o.ask : post ? 'Checkout is on the staging site.' : 'From now on, checkout shows the delivery time.'; chip.textContent = post ? 'Post update to followers' : `${VERBS[v]} ${v === 0 ? 'to ' : ''}${o.t}`;
    sum.textContent = v === 1 ? 'This session asked' : post ? 'Who hears it' : 'This session sent to'; const list = post ? [['claude', 'Shop relaunch', 'Wakes it'], ['codex', 'Delivery page', 'Next turn'], ['', '2 people', 'Each at their own level']] : o.who; whom.textContent = post ? 'Followers' : `${o.t} · ${o.who.length === 1 ? '1 session' : `${o.who.length} sessions`}`;
    rows.forEach((r, i) => { const w = list[i], [m, p] = r.children; r.hidden = !w; if (!w) { m.textContent = ''; for (const x of p.children) x.textContent = ''; return; } m.innerHTML = w[0] ? mark(w[0], 18) : icon('user', 18); p.children[0].textContent = w[1]; p.children[1].textContent = v === 1 ? (w[2] ? 'answered' : 'passed') : ''; p.children[2].textContent = v === 1 ? w[2] ?? 'Nothing here shows one.' : post ? w[2] : 'Has it. Goes on with its own work.'; });
    reveal();
  }
  const reveal = () => rows.forEach((r, i) => on(r, 'data-on', STILL || since > 0.45 + [0.1, 0.75, 0.4][i]));
  const pick = (a, b) => { held = true; box.setAttribute('aria-live', 'polite'); v = a; k = b; since = 0; show(); };
  verbs.forEach((b, i) => { b.onclick = () => pick(i, k); }); to.forEach((b, i) => { b.onclick = () => pick(v, i); });
  show(); const DEMO = [[1, 2], [1, 0], [1, 1], [0, 2]]; let d = 0;
  timeline({ el, frame(t, dt) { since += dt; if (!held && !STILL && since > 3.4) { [v, k] = DEMO[++d % 4]; since = 0; show(); } reveal(); } });
}
