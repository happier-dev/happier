// The good part of one conversation, marked with a highlighter. What you mark lands on the other session's page as a strip of tape, under a
// line of your own. The first page stays as it was.
import { mark } from '../markup.js';
import { STILL, clamp, press, timeline } from '../scene.js';

const SOURCE = 'Checkout retry', SAID = [['You', 'Add an idempotency key to every charge.'], ['Agent', 'Added a key per checkout attempt and passed it to the payment client.'], ['You', 'Too heavy. Go back to the key and add tests.'], ['Agent', 'Back on the key approach. 14 tests cover duplicate and late retries.']];
const WAYS = [['mine', 'Your template'], ['md', 'Markdown'], ['plain', 'Plain text']], ASK = 'Check them against your plan:', FIRST = [1, 3];
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** What lies on the other session's page. */
const strips = (picked, way) => picked.map((i) => { const [who, text] = SAID[i]; return `<li data-i="${i}">${way === 'plain' ? `${who}: ` : way === 'md' ? `**${who}:** ` : `<b>${who}</b>`}${esc(text)}</li>`; }).join('');
const lead = (n) => `Here are ${n} message${n === 1 ? '' : 's'} from ${SOURCE}.`;

export const html = `<div class="sn"><div class="sn__v"><div class="sn__s"><p class="sn__h">${mark('claude')}${SOURCE}</p><ul>${SAID.map(([who, text], i) => `<li><button type="button" aria-pressed="${FIRST.includes(i)}"><b>${who}</b><span>${text}</span></button></li>`).join('')}</ul></div>
  <div class="sn__d" data-w="mine"><p class="sn__h">${mark('opencode')}Release notes draft</p><p class="sn__t"><span>${lead(FIRST.length)}</span><input type="text" value="${ASK}" aria-label="Your own line in the template" autocomplete="off"></p><ul aria-live="polite">${strips(FIRST, 'mine')}</ul></div>
  <svg class="sn__p" viewBox="0 0 60 150" aria-hidden="true"><path d="M20 128h20l-4 16-12 5z" fill="#f4c534"/><path d="M14 104h32l-6 26H20z" fill="#3a3d44"/><rect x="10" y="8" width="40" height="98" rx="9" fill="#f4c534"/><rect x="10" y="26" width="40" height="8" fill="#d9a514"/><path d="M42 12v78" stroke="#ffe48a" stroke-width="4" stroke-linecap="round"/></svg></div>
  <div class="sn__w" role="group" aria-label="How the messages arrive">${WAYS.map(([id, name], i) => `<button type="button" data-w="${id}" aria-pressed="${!i}">${name}</button>`).join('')}</div><p class="sn__f">Nothing is sent until you press Send there.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sn'), view = el.querySelector('.sn__v'), keys = [...el.querySelectorAll('.sn__s button')], ways = [...el.querySelectorAll('.sn__w button')], to = el.querySelector('.sn__d'), out = to.querySelector('ul'), first = to.querySelector('.sn__t span'), pen = el.querySelector('.sn__p'), picked = new Set(FIRST); let way = 'mine', held = STILL, step = -1;
  const show = (fresh = -1) => { const list = [...picked].sort(); out.innerHTML = strips(list, way); to.dataset.w = way; first.textContent = lead(list.length); keys.forEach((k, i) => k.setAttribute('aria-pressed', String(picked.has(i)))); const n = out.querySelector(`[data-i="${fresh}"]`); if (n && !STILL) n.animate([{ opacity: 0, transform: 'translate(-60px, -26px) rotate(-7deg)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' }); };
  /** The marked words fly over; the page they came from keeps them. */
  const fly = (i) => {
    const from = keys[i].querySelector('span'), a = from.getBoundingClientRect(), b = out.getBoundingClientRect(), v = view.getBoundingClientRect(), n = document.createElement('p'); n.className = 'sn__fly'; n.textContent = SAID[i][1]; n.style.cssText = `width:${a.width}px;left:${a.left - v.left}px;top:${a.top - v.top}px`; view.append(n);
    n.animate([{ transform: 'none' }, { transform: `translate(${(b.left - a.left) * 0.5}px, ${(b.top - a.top) * 0.5 - 60}px) rotate(5deg)`, offset: 0.5 }, { transform: `translate(${b.left - a.left}px, ${b.top - a.top + 20}px)`, opacity: 0.3 }], { duration: 760, easing: 'cubic-bezier(.4,0,.2,1)' }).onfinish = () => n.remove(); setTimeout(() => show(i), 640);
  };
  const choose = (i) => { if (picked.delete(i)) return show(); picked.add(i); if (STILL) return show(); keys[i].setAttribute('aria-pressed', 'true'); setTimeout(() => fly(i), 520); };
  keys.forEach((key, i) => { key.onclick = () => { held = true; choose(i); }; }); ways.forEach((b, i) => { b.onclick = () => { held = true; way = b.dataset.w; press(ways, i); show(); }; }); to.querySelector('input').onfocus = () => { held = true; };
  // By itself the pen marks two of them, waits, and starts on a clean page.
  timeline({ el, len: 10.5, still: 0, frame(t) {
    pen.style.opacity = STILL || held ? 0 : 1; if (STILL || held) return; const now = t < 0.3 ? 0 : t < 2.4 ? 1 : 2; if (now !== step) { step = now; if (!now) { picked.clear(); show(); } else choose(FIRST[now - 1]); }
    const i = FIRST[t < 1.8 ? 0 : 1], a = keys[i].querySelector('span').getBoundingClientRect(), v = view.getBoundingClientRect(), start = t < 1.8 ? 0.3 : 2.4, k = clamp((t - start) / 0.5), away = t > 3.6 ? clamp((t - 3.6) / 0.6) : 0; pen.style.transform = `translate(${(a.left - v.left + a.width * k + away * 60).toFixed(1)}px, ${(a.top - v.top + a.height * 0.7 - 150 - away * 30).toFixed(1)}px) rotate(16deg)`;
  } });
}
