// The agent's work as a tape that runs through the present. Left of the line is what it did, right of it your messages wait in
// order. Steer, and your words go into the turn that is running; queue, and they line up; interrupt, and the tape is cut.
import { icon } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { STILL, hash, set, timeline } from '../scene.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export const MODES = [
  ['steer', 'Steer', 'The agent reads it right away and keeps working.'],
  ['queue', 'Queue', 'It waits in Pending, where you can reorder or remove it, and goes when the turn ends.'],
  ['interrupt', 'Interrupt', 'Happier stops the current turn, then sends your message.'],
];
const NOTES = ['Pick a default in Settings → Session → Composer and sending. Long-press or right-click Send to change it for one message.', 'An active Run takes Steer or Interrupt from the Delivery chip. Interrupting restarts its turn while the Run keeps going.'];
const FIRST = 'Make the checkout retry idempotent.', QUEUED = ['Keep the old retry flag until the migration lands.', 'Run the checkout e2e suite when you are done.', 'Update the changelog.'];
const SUGGEST = ['Also cover the 409 response.', 'Write a short note for the reviewer.', 'Skip the snapshot tests for now.', 'Use the existing logger, not console.'];

/* The pieces of tape. Each has its own width and knows how to draw itself. */
const bars = (n, seed) => `<span class="tp__ln">${Array.from({ length: n }, (_, i) => `<i style="--w:${(0.3 + hash(i, seed) * 0.62).toFixed(2)}"></i>`).join('')}</span>`;
const step = (g, name, target, body, w = 232) => ({ w, k: 'step', html: `<p class="tp__h">${icon(g, 16)}<b>${name}</b><span>${target}</span></p>${body}` });
const say = (text, w = 296) => ({ w, k: 'say', html: `<p class="tp__h">${mark('claude')}<b>Claude Code</b></p><p class="tp__t">${esc(text)}</p>` });
const you = (text, tag = '') => ({ w: 268, k: 'you', html: `<p class="tp__h"><b>You</b><span>${esc(tag)}</span></p><p class="tp__t">${esc(text)}</p>` });
const cut = (text) => ({ w: 104, k: 'cut', html: `<p>${esc(text)}</p>` });
const diff = (add, del) => `<span class="tp__df"><code>${add}</code><code>${del}</code></span><span class="tp__pm"><ins>+9</ins> <del>−2</del></span>`;
const dots = (n) => `<span class="tp__ts">${'<i></i>'.repeat(n)}</span><span class="tp__pm"><ins>${n} passed</ins></span>`;
const WORK = [
  () => step('eye', 'Read', 'src/checkout/retry.ts', bars(6, 3)),
  () => say('The retry fires before the first charge settles. Adding an idempotency key to the retry path.', 330),
  () => step('pencil', 'Edit', 'src/checkout/retry.ts', diff('+ charge(cart, { key })', '− charge(cart)'), 262),
  () => step('terminal', 'Bash', 'pnpm test checkout', dots(14), 240),
  () => step('search', 'Grep', '"chargeCard(" in src/', bars(4, 9), 240),
  () => step('pencil', 'Edit', 'src/payments/client.ts', diff('+ headers[KEY] = key', '− // no key'), 262),
  () => step('terminal', 'Bash', 'pnpm test payments', dots(22), 240),
];
const piece = (p, x = 0) => `<div class="tp__b" data-k="${p.k}" style="width:${p.w}px;transform:translateX(${x}px)">${p.html}</div>`;
const START = [you(FIRST), WORK[0](), WORK[1](), WORK[2](), WORK[3](), WORK[4](), WORK[5]()], AT0 = START.slice(0, 5).reduce((n, p) => n + p.w + 10, 0) + 96;

const row = (text) => `<li><p>${esc(text)}</p><span><i class="tp__g" title="Drag to reorder">${icon('more', 15)}</i><button type="button" data-act="up" aria-label="Move up">${icon('chevR', 15)}</button><button type="button" data-act="down" aria-label="Move down">${icon('chevR', 15)}</button><button type="button" data-act="now">Steer now</button><button type="button" data-act="remove" aria-label="Remove">${icon('plus', 15)}</button></span></li>`;
let x = 0;
export const html = `<div class="tp" data-run="on"><p class="tp__s"><b>Checkout retry</b><span>Claude Code · shop · studio</span><em data-state aria-live="polite">Working…</em></p>
  <div class="tp__v"><div class="tp__past"><div class="tp__tr" style="transform:translateX(calc(var(--now) - ${AT0}px))">${START.map((p) => { const out = piece(p, x); x += p.w + 10; return out; }).join('')}</div></div><i class="tp__now" aria-hidden="true"></i><div class="tp__next"><p><b>Pending</b><i data-count>${QUEUED.length}</i><span>Queued · drag to reorder</span></p><ol>${QUEUED.map(row).join('')}</ol></div></div>
  <form class="tp__c card"><div class="tp__in"><input type="text" value="${esc(SUGGEST[0])}" aria-label="Message to the session" autocomplete="off"><button type="submit" class="go" aria-label="Send">${icon('arrowUp', 19)}</button></div><p><button type="button" data-to aria-label="Recipient: Lead session. Switch recipient">To <b>Lead session</b></button><span data-chip>Steer</span><span>${mark('claude')}Opus 5.5</span></p></form>
  <div class="tp__m" role="radiogroup" aria-label="While the agent is working">${MODES.map(([id, name, does], i) => `<button type="button" role="radio" data-mode="${id}" aria-checked="${!i}" tabindex="${i ? -1 : 0}"><b>${name}</b><span>${does}</span></button>`).join('')}</div><p class="tp__n" data-note>${NOTES[0]}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.tp'), q = (s) => el.querySelector(s), track = q('.tp__tr'), list = q('ol'), count = q('[data-count]'), state = q('[data-state]'), input = q('input'), to = q('[data-to]'), chip = q('[data-chip]'), note = q('[data-note]'), modes = [...el.querySelectorAll('[data-mode]')];
  let mode = 'steer', run = false, held = false, suggest = 1, tail = 0, at = AT0, rush = 0, work = 6, left = 6, over = false, idle = 0, act = 0, flash = 0;
  const tape = START.map((p, i) => { const b = { x: tail, w: p.w, el: track.children[i] }; tail += p.w + 10; return b; });
  const add = (p) => { track.insertAdjacentHTML('beforeend', piece(p, tail)); tape.push({ x: tail, w: p.w, el: track.lastElementChild }); tail += p.w + 10; };
  /** What the agent had not begun is dropped; what your message brings in goes there instead. */
  const next = (pieces, hard) => {
    while (tape.length && tape.at(-1).x > at - 4) tape.pop().el.remove();
    const last = tape.at(-1);
    if (hard && last && last.x + last.w > at) { last.w = Math.max(24, at - last.x); last.el.style.width = `${last.w}px`; last.el.dataset.cut = ''; }
    tail = last ? last.x + last.w + (hard ? 0 : 10) : at; const from = at; pieces.forEach(add); const lead = tape.slice(-pieces.length);
    rush = (lead[Math.min(lead.length - 1, hard ? 1 : 0)].x + lead[Math.min(lead.length - 1, hard ? 1 : 0)].w + 40) - from; if (STILL) { rush = tail - from; }
    over = false; idle = 0; left = 5; el.dataset.run = 'on';
  };
  const says = (word) => { flash = 1.1; set(state, word); };
  const sync = () => set(count, String(list.children.length));
  /** The waiting cards glide to their new places. */
  const glide = (change) => { const was = new Map([...list.children].map((n) => [n, n.getBoundingClientRect()])); change(); sync(); if (STILL) return; for (const n of list.children) { const a = was.get(n), b = n.getBoundingClientRect(); if (a) n.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' }); else n.animate([{ opacity: 0, transform: 'translateY(34px)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' }); } };
  const send = (text, how) => {
    if (how === 'queue') return glide(() => list.insertAdjacentHTML('beforeend', row(text)));
    if (how === 'interrupt') { next([cut(run ? 'Review pass · turn stopped, run still going' : 'Turn stopped'), you(text, run ? 'To Review pass · new turn' : 'Sent after stopping the turn'), say('Starting on that now.', 224)], !run); return says('Starting…'); }
    next(run ? [you(text, 'To Review pass · steered'), say('Review pass: noted, checking that too.', 250)] : [you(text, 'Steered into this turn'), say('Got it, folding that into this change.', 250)]); says('Steered in');
  };
  const pick = (id, focus) => { mode = id; modes.forEach((b) => { const on = b.dataset.mode === id; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); }); const name = MODES.find((m) => m[0] === id)[1]; set(chip, run ? `Delivery · ${name}` : name); };
  modes.forEach((b, i) => {
    b.onclick = () => { held = true; pick(b.dataset.mode); };
    b.onkeydown = (e) => { const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); held = true; let k = i; do k = (k + d + 3) % 3; while (modes[k].disabled); pick(modes[k].dataset.mode, true); };
  });
  to.onclick = () => { held = true; run = !run; to.querySelector('b').textContent = run ? 'Run · Review pass' : 'Lead session'; to.setAttribute('aria-label', `Recipient: ${run ? 'Review pass run' : 'Lead session'}. Switch recipient`); modes[1].disabled = run; pick(run && mode === 'queue' ? 'steer' : mode); set(note, NOTES[Number(run)]); };
  input.onfocus = () => { held = true; };
  q('form').onsubmit = (e) => { e.preventDefault(); held = true; const text = input.value.trim() || SUGGEST[suggest % SUGGEST.length]; input.value = SUGGEST[suggest++ % SUGGEST.length]; send(text, mode); if (STILL) scene.redraw(); };
  list.onclick = (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; held = true; const li = b.closest('li'), does = b.dataset.act;
    if (does === 'up' && li.previousElementSibling) glide(() => list.insertBefore(li, li.previousElementSibling)); else if (does === 'down' && li.nextElementSibling) glide(() => list.insertBefore(li.nextElementSibling, li)); else if (does === 'remove') glide(() => li.remove());
    else if (does === 'now') { const text = li.querySelector('p').textContent; glide(() => li.remove()); next([you(text, 'Steered from Pending'), say('Picking that up in this turn.', 224)]); says('Steered in'); }
    if (does === 'up' || does === 'down') b.focus(); if (STILL) scene.redraw();
  };
  // Drag a waiting card by its grip; the arrows are the keyboard's way.
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.tp__g'); if (!grip) return; e.preventDefault(); held = true; const li = grip.closest('li'), down = getComputedStyle(list).flexDirection === 'column'; li.dataset.drag = ''; try { grip.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    grip.onpointermove = (ev) => { const before = [...list.children].filter((n) => n !== li).find((n) => { const r = n.getBoundingClientRect(); return down ? ev.clientY < r.top + r.height / 2 : ev.clientX < r.left + r.width / 2; }) ?? null; if (li.nextElementSibling !== before) glide(() => list.insertBefore(li, before)); };
    grip.onpointerup = grip.onpointercancel = () => { delete li.dataset.drag; grip.onpointermove = grip.onpointerup = grip.onpointercancel = null; };
  });
  /** Until somebody takes over, the tape shows all three on its own. */
  const PLAY = [[2.6, 'steer', 0], [9, 'queue', 1], [22, 'interrupt', 3], [30, null]];
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL && !held && PLAY[act] && t > PLAY[act][0]) { const [, how, n] = PLAY[act]; if (how) { act++; pick(how); send(SUGGEST[n], how); input.value = SUGGEST[(n + 1) % 4]; } else { act = 0; scene.t = 0; } }
    if (rush > 0) { const d = STILL ? rush : Math.min(rush, Math.max(rush * dt * 5.5, 60 * dt)); rush -= d; at += d; } else if (!over) at += 44 * dt;
    if (!over && tail - at < 160 && rush <= 0) { if (left > 0) { add(WORK[work++ % WORK.length]()); left--; } else if (at >= tail - 10) { over = true; el.dataset.run = 'off'; says('Turn finished'); } }
    if (over && !STILL) { idle += dt; const first = list.firstElementChild; if (idle > 0.9 && first) { const text = first.querySelector('p').textContent; glide(() => first.remove()); next([you(text, 'New turn'), say('Starting on that now.', 224)]); } else if (idle > 4 && !held) glide(() => list.insertAdjacentHTML('beforeend', row(QUEUED[act % 3]))); }
    if (flash > 0) flash -= dt; else set(state, over ? 'Waiting for you' : 'Working…');
    while (tape.length > 3 && tape[0].x + tape[0].w < at - 1700) tape.shift().el.remove();
    track.style.transform = `translateX(calc(var(--now) - ${at.toFixed(2)}px))`;
  } });
}
