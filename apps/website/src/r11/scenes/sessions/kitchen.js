// A busy kitchen. The agent has a pan on the fire, and your messages hang on the rail as orders. Steer, and what you said goes into the pan
// that is cooking; queue, and it hangs behind the others; interrupt, and the pan is taken off for your order. Orders can be moved and
// taken down. When a dish is done, the next order comes off the rail by itself.
import { icon } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, set, timeline } from '../scene.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const FIRST = 'Make the checkout retry idempotent.', QUEUED = ['Keep the old retry flag until the migration lands.', 'Run the checkout e2e suite when you are done.', 'Update the changelog.'];
const SUGGEST = ['Also cover the 409 response.', 'Write a short note for the reviewer.', 'Skip the snapshot tests for now.', 'Use the existing logger, not console.'];
const WAYS = [['steer', 'Steer'], ['queue', 'Queue'], ['interrupt', 'Interrupt']];
const LINES = { idle: 'It is working. Say something now, for later, or instead.', steer: 'Into the pan. It reads that right away and keeps working.', queue: 'On the rail. It goes when this turn ends.', interrupt: 'Turn stopped. Your message goes first.', done: 'Turn finished. The next one comes off the rail.' };
const TURN = 15, FOOD = ['#d9412c', '#f4c534', '#5fa85b', '#f2efe6', '#e58a63', '#5fa85b', '#d9412c'];

const row = (text) => `<li><i class="zk__g" title="Drag to reorder"></i><p>${esc(text)}</p><span><button type="button" data-act="now">Steer now</button><button type="button" data-act="up" aria-label="Move up">${icon('chevR', 15)}</button><button type="button" data-act="down" aria-label="Move down">${icon('chevR', 15)}</button><button type="button" data-act="remove" aria-label="Remove">${icon('plus', 15)}</button></span></li>`;
const bit = (hue, i) => `<g class="zk__f" style="--i:${i}"><rect x="${70 + i * 18}" y="58" width="${i % 2 ? 15 : 12}" height="12" rx="${i % 3 ? 6 : 3}" fill="${hue}"/></g>`;
const COOK = `<svg class="zk__c" viewBox="0 0 200 260" aria-hidden="true"><path d="M40 260v-60q0-44 60-44t60 44v60z" fill="#f2efe6"/><path d="M88 158h24l-12 20z" fill="#d9774f"/><circle cx="100" cy="112" r="46" fill="#fffaf0"/><path d="M60 78q-24-6-20-28t30-18q8-24 32-24t30 24q26-6 30 16t-20 30v14H60z" fill="#fff"/><path d="M60 78h82v13H60z" fill="#ded6c6"/><path d="M142 196q18 26 46 6" fill="none" stroke="#ded6c6" stroke-width="20" stroke-linecap="round"/></svg>`;
const PAN = `<svg class="zk__p" viewBox="0 0 300 150" aria-hidden="true"><g class="zk__fire">${[0, 1, 2, 3, 4].map((i) => `<path style="--i:${i}" d="M${86 + i * 26} 126q-13-15 0-34 13 19 0 34z" fill="${i % 2 ? '#f4c534' : '#f0813a'}"/>`).join('')}</g><g class="zk__pan"><g class="zk__food">${FOOD.map(bit).join('')}</g><path d="M52 70h172l-10 26q-4 10-16 10H78q-12 0-16-10z" fill="#26272b"/><path d="M48 66h180v8H48z" fill="#4a4c52"/><path d="M226 68l66-14q6 0 6 6t-6 8l-66 10z" fill="#8c4a2a"/></g><g class="zk__smoke"><circle cx="110" cy="44" r="15"/><circle cx="140" cy="30" r="20"/><circle cx="168" cy="46" r="14"/></g></svg>`;

export const html = `<div class="zk" data-run="on"><div class="zk__v"><div class="zk__w" aria-hidden="true"></div><div class="zk__k">${COOK}${mark('claude')}<p class="zk__t" aria-live="polite"><span data-state>Working…</span></p></div><div class="zk__b" aria-hidden="true"></div><div class="zk__s">${PAN}</div>
    <p class="zk__n"><span>On the fire</span><b data-now>${FIRST}</b></p>
    <div class="zk__r"><p><b>Pending</b><i data-count>${QUEUED.length}</i></p><ol>${QUEUED.map(row).join('')}</ol></div></div>
  <form class="zk__m card"><input type="text" value="${esc(SUGGEST[0])}" aria-label="Message to the session" autocomplete="off">${WAYS.map(([id, name]) => `<button type="submit" value="${id}">${name}</button>`).join('')}</form>
  <p class="zk__l ed-reserve"><span>${LINES.idle}</span>${reserveHTML(Object.values(LINES))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.zk'), q = (s) => el.querySelector(s), list = q('ol'), count = q('[data-count]'), state = q('[data-state]'), current = q('[data-now]'), input = q('input'), says = q('.zk__l > span'), food = q('.zk__food'), ways = [...el.querySelectorAll('.zk__m button')], pan = q('.zk__s'), box = q('.zk__v');
  let held = false, suggest = 1, began = 0, talk = 0, act = 0, now = 0, extra = 0;
  const say = (word, line) => { set(state, word); set(says, LINES[line]); talk = now + 3.4; }, sync = () => set(count, String(list.children.length));
  /** The orders glide to their new places on the rail. */
  const glide = (change) => { const was = new Map([...list.children].map((n) => [n, n.getBoundingClientRect()])); change(); sync(); if (STILL) return; for (const n of list.children) { const a = was.get(n), b = n.getBoundingClientRect(); if (a) n.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' }); else n.animate([{ opacity: 0, transform: 'translateY(90px) rotate(5deg)' }, { opacity: 1, transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2,.8,.2,1)' }); } };
  /** Your words, on their way into the pan. */
  const toss = (text, from) => {
    if (STILL) return; const a = from.getBoundingClientRect(), b = box.getBoundingClientRect(), p = pan.getBoundingClientRect(), n = document.createElement('p'); n.className = 'zk__fly'; n.textContent = text; box.append(n); const x0 = a.left - b.left, y0 = a.top - b.top, x1 = p.left - b.left + p.width * 0.28, y1 = p.top - b.top + p.height * 0.2;
    n.animate([{ transform: `translate(${x0}px, ${y0}px)`, opacity: 1 }, { transform: `translate(${(x0 + x1) / 2}px, ${Math.min(y0, y1) - 110}px) rotate(-6deg)`, opacity: 1, offset: 0.55 }, { transform: `translate(${x1}px, ${y1}px) scale(.3) rotate(14deg)`, opacity: 0.4 }], { duration: 900, easing: 'cubic-bezier(.4,0,.4,1)' }).onfinish = () => n.remove();
  };
  const hot = () => { extra = (extra + 1) % 4; food.insertAdjacentHTML('beforeend', bit(['#8cc4e8', '#f2a7b8', '#f4c534', '#5fa85b'][extra], 1 + extra * 1.6)); while (food.children.length > 11) food.children[7].remove(); };
  const serve = (text, how) => { if (!STILL) { el.dataset.run = how; setTimeout(() => { el.dataset.run = 'on'; }, 900); } while (food.children.length > 7) food.lastElementChild.remove(); set(current, text); began = now; };
  const send = (text, how, from) => {
    if (how === 'queue') { glide(() => list.insertAdjacentHTML('beforeend', row(text))); return say('Working…', 'queue'); }
    if (how === 'interrupt') { toss(text, from); serve(text, 'off'); return say('Stopped. Starting on that now.', 'interrupt'); }
    toss(text, from); if (STILL) hot(); else setTimeout(hot, 820); say('Got it, folding that in.', 'steer');
  };
  const press = (how) => { const text = input.value.trim() || SUGGEST[suggest % SUGGEST.length]; input.value = SUGGEST[suggest++ % SUGGEST.length]; send(text, how, input); };
  q('form').onsubmit = (e) => { e.preventDefault(); held = true; press(e.submitter?.value || 'steer'); }; input.onfocus = () => { held = true; };
  list.onclick = (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; held = true; const li = b.closest('li'), does = b.dataset.act;
    if (does === 'up' && li.previousElementSibling) glide(() => list.insertBefore(li, li.previousElementSibling)); else if (does === 'down' && li.nextElementSibling) glide(() => list.insertBefore(li.nextElementSibling, li)); else if (does === 'remove') glide(() => li.remove());
    else if (does === 'now') { send(li.querySelector('p').textContent, 'steer', li); glide(() => li.remove()); }
    if (does === 'up' || does === 'down') b.focus();
  };
  // Drag an order by its clip; the arrows are the keyboard's way.
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.zk__g'); if (!grip) return; e.preventDefault(); held = true; const li = grip.closest('li'); li.dataset.drag = ''; try { grip.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    grip.onpointermove = (ev) => { const before = [...list.children].filter((n) => n !== li).find((n) => { const r = n.getBoundingClientRect(); return ev.clientX < r.left + r.width / 2; }) ?? null; if (li.nextElementSibling !== before) glide(() => list.insertBefore(li, before)); };
    grip.onpointerup = grip.onpointercancel = () => { delete li.dataset.drag; grip.onpointermove = grip.onpointerup = grip.onpointercancel = null; };
  });
  /** Until somebody takes over, the kitchen shows all three on its own. */
  const PLAY = [[3, 'steer'], [9.5, 'queue'], [21, 'interrupt'], [36, null]];
  timeline({ el, frame(t) {
    now = t; if (STILL) return; const [when, how] = PLAY[act] ?? [Infinity]; el.style.setProperty('--turn', clamp((t - began) / TURN).toFixed(3));
    if (!held && t > when) { act = how ? act + 1 : 0; if (how) { ways.forEach((b) => b.toggleAttribute('data-on', b.value === how)); setTimeout(() => ways.forEach((b) => b.removeAttribute('data-on')), 700); press(how); } else PLAY.forEach((p) => { p[0] += 36; }); }
    if (talk && t > talk) { talk = 0; set(state, 'Working…'); set(says, LINES.idle); }
    if (t - began > TURN) { const first = list.firstElementChild; if (!first) { began = t; glide(() => list.insertAdjacentHTML('beforeend', row(QUEUED[act % 3]))); return; } const text = first.querySelector('p').textContent; glide(() => first.remove()); serve(text, 'done'); say('Order up!', 'done'); }
  } });
}
