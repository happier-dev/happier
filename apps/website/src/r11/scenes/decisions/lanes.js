// A bowling alley with three lanes. At the end of each an agent waits behind its pins: that is the work its question holds up. Choose an answer
// for each, or say all three in one sentence, press Send, and three balls roll at the same time, each down its own lane, to the one who asked.
import { icon, mark, spin } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, timeline } from '../scene.js';
import { ASKS, robot } from './parts.js';

const BALL = ['#e4574c', '#3f8fc4', '#8a6bbd'], PIN = '<svg viewBox="0 0 24 60" aria-hidden="true"><path d="M12 1c6 0 7 7 5 13-2 6 6 14 5 26-1 12-4 19-10 19S3 52 2 40C1 28 9 20 7 14 5 8 6 1 12 1z" fill="#fffdf8"/><path d="M7 15h10M7 19h10" stroke="#d8483b" stroke-width="2.600"/></svg>';
/** Ten pins, the back row first: across the lane, and how far back. */
const PINS = [3, 2, 1, 0].flatMap((r) => Array.from({ length: r + 1 }, (_, i) => [(i - r / 2) * 30, -r * 11]));
const SEND = (n) => (n < 2 ? 'Send the answer' : `Send ${n} answers`), TITLES = ['Check your answers', 'Sent'], SAID = '“Clear it, Stripe’s field, and the cart’s currency.”';
const MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3.500"/></svg>';
const LANE = '<svg class="bw-lane" viewBox="0 0 360 250" preserveAspectRatio="none" aria-hidden="true"><path d="M96 0h168l96 250H0z" fill="var(--gutter-c)"/><path d="M112 0h136l72 250H40z" fill="var(--wood)"/><path d="M134 0h23l-24 250H87zM180 0h23l24 250h-47z" fill="#000" opacity=".06"/><path d="M96 168l12 8-16 8zM180 158l10 10-10 10-10-10zM264 168l4 16-16-8z" fill="#7d4f2a" opacity=".6"/><path d="M58 188h244" stroke="#7d4f2a" stroke-width="3" opacity=".5"/></svg>';

export const html = `<div class="bw" data-di="ask"><div class="bw__s"><i class="bw__top" aria-hidden="true"></i><ol>${ASKS.map((x, i) => `<li data-r="${i}"><i class="bw__r" aria-hidden="true">${robot(x.mark)}</i>${LANE}
    <div class="bw__p" aria-hidden="true">${PINS.map(([px, py]) => `<i style="left:${px}px;top:${py}px">${PIN}</i>`).join('')}</div><i class="bw__b" style="--c:${BALL[i]}" aria-hidden="true"></i><p class="bw__st"><small data-di-s>Open</small></p></li>`).join('')}</ol></div>
  <p class="bw__say"><button type="button" data-di-say-all>${MIC}<span><b>Say it in one go</b> ${SAID}</span></button></p>
  <div class="bw__q">${ASKS.map((x, i) => `<fieldset data-q="${i}"><legend><span>${mark(x.mark, 16)}<b>${x.who}</b><small>${x.holds}</small></span>${x.q}</legend>${x.a.map((a, k) => `<label><input type="radio" name="di-${i}" value="${k}"><span>${a}${k === x.pick ? '<small>Suggested</small>' : ''}</span></label>`).join('')}</fieldset>`).join('')}</div>
  <p class="bw__go"><button type="button" class="go" data-di-send disabled><span class="ed-reserve"><span>${SEND(0)}</span>${reserveHTML([0, 1, 2, 3].map(SEND).concat('Start over'))}</span></button></p>
  <p class="dc-t"><b data-di-title>${TITLES[0]}</b> · <span aria-live="polite" data-di-say>0 of 3 ready</span></p></div>`;

const ROLL = 1.15;
export function mount(host) {
  const el = host.querySelector('.bw'), $ = (s) => el.querySelector(s), send = $('[data-di-send]'), text = send.querySelector('span > span'), say = $('[data-di-say]'), title = $('[data-di-title]'), mic = $('[data-di-say-all]'), inputs = [...el.querySelectorAll('input')], ends = [...el.querySelectorAll('[data-r]')].map((n) => ({ n, st: n.querySelector('[data-di-s]'), ball: n.querySelector('.bw__b'), pins: [...n.querySelectorAll('.bw__p i')], bot: n.querySelector('.bw__r') }));
  const chosen = (i) => el.querySelector(`input[name="di-${i}"]:checked`);
  let sentAt = null, on = [], used = false, since = 0, tried = 0, round = 0; const states = ['', '', ''];
  const tell = (i, key, htmlText) => { if (states[i] !== key) { states[i] = key; ends[i].n.dataset.on = key; ends[i].st.innerHTML = htmlText; } };
  const draw = () => { let n = 0; ASKS.forEach((x, i) => { const c = chosen(i); if (c) n += 1; tell(i, c ? `ready${c.value}` : '', c ? `Ready: ${x.a[+c.value]}` : 'Open'); }); send.disabled = !n; text.textContent = SEND(n); say.textContent = `${n} of ${ASKS.length} ready`; };
  const throwAll = () => { on = ASKS.map((_, i) => i).filter((i) => chosen(i)); if (!on.length) return; sentAt = scene.t; since = 0; inputs.forEach((x) => { x.disabled = true; }); title.textContent = TITLES[1]; text.textContent = 'Start over'; say.textContent = on.length === ASKS.length ? 'All three, each to the one that asked' : `${on.length}. What you left out stays open in your Inbox.`; };
  const again = () => { sentAt = null; on = []; since = 0; tried = 0; inputs.forEach((x) => { x.disabled = false; x.checked = false; }); mic.toggleAttribute('data-on', false); round += 1; title.textContent = TITLES[0]; draw(); };
  const sayAll = () => { ASKS.forEach((x, i) => { el.querySelector(`input[name="di-${i}"][value="${x.pick}"]`).checked = true; }); mic.toggleAttribute('data-on', true); draw(); };
  mic.onclick = () => { used = true; if (sentAt !== null) again(); sayAll(); scene.redraw(); };
  el.addEventListener('change', () => { used = true; mic.toggleAttribute('data-on', false); draw(); scene.redraw(); }); send.onclick = () => { used = true; if (sentAt === null) throwAll(); else again(); scene.redraw(); };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; const rollFrom = ends[0].n.offsetHeight - 150;
    // Until somebody touches it, it plays one round after another by itself.
    if (!STILL && !used) { if (sentAt === null) { if (tried < 3 && round % 2 && since > 1) { sayAll(); tried = 3; } else if (tried < 3 && since > 0.7 + tried * 0.7) { el.querySelector(`input[name="di-${tried}"][value="${ASKS[tried].pick}"]`).checked = true; tried += 1; draw(); } else if (since > 3.5) throwAll(); } else if (since > 7) again(); }
    ends.forEach((e, i) => {
      const gone = sentAt !== null && on.includes(i), u = gone ? (STILL ? 99 : t - sentAt - i * 0.16) : -1, k = clamp(u / ROLL), hit = u - ROLL, ready = !!chosen(i), far = k * k * 0.35 + k * 0.65;
      e.ball.style.opacity = gone && hit > 0.25 ? 0 : 1; e.ball.style.transform = `translate(-50%, ${(rollFrom - far * (rollFrom - 22) + (ready ? 0 : 14)).toFixed(1)}px) scale(${((ready ? 1 : 0.8) * (1 - far * 0.52)).toFixed(3)}) rotate(${(k * 900).toFixed(0)}deg)`; e.ball.toggleAttribute('data-ready', ready);
      e.pins.forEach((p, n) => { const v = hit > 0 ? 1 - Math.exp(-hit * 5) : 0, dir = hash(n, i) - 0.5, up = hit > 0 ? Math.sin(clamp(hit / 0.75) * Math.PI) : 0; p.style.transform = hit > 0 ? `translate(${(dir * 230 * v).toFixed(1)}px, ${(-up * (34 + hash(n, 5) * 70)).toFixed(1)}px) rotate(${(dir * 620 * v).toFixed(0)}deg)` : `rotate(${(Math.sin(t * 2 + n) * 1.2).toFixed(1)}deg)`; p.style.opacity = hit > 0 ? 1 - clamp((hit - 0.5) / 0.3) : 1; });
      e.bot.style.transform = hit > 0.15 ? `translateY(${(STILL ? -8 : -Math.abs(Math.sin((hit - 0.15) * 7)) * 26 * Math.exp(-hit * 0.5)).toFixed(1)}px)` : `translateY(${(Math.sin(t * 1.4 + i) * 1.5).toFixed(1)}px) rotate(${(-5 + Math.sin(t * 0.9 + i) * 2).toFixed(1)}deg)`; e.n.toggleAttribute('data-up', hit > 0.15);
      if (gone) { const slow = ASKS[i].after && !STILL; if (hit > (slow ? 2.4 : 0.8)) tell(i, 'work', `${spin}Working again`); else if (hit > 0) tell(i, 'sent', `${icon('check', 13)}${ASKS[i].after || 'Delivered'}`); else tell(i, 'roll', 'Sent'); }
    });
  } });
  draw();
}
