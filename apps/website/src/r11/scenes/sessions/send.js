// Take the part of one session that matters and put it into another one's draft. Press a message: it flies over, wrapped in your own words.
import { mark } from '../markup.js';
import { STILL } from '../scene.js';

const SOURCE = 'Checkout retry', SAID = [['You', 'Add an idempotency key to every charge.'], ['Agent', 'Added a key per checkout attempt and passed it to the payment client.'], ['You', 'Too heavy. Go back to the key and add tests.'], ['Agent', 'Back on the key approach. 14 tests cover duplicate and late retries.']];
const WAYS = [['mine', 'Your template'], ['md', 'Markdown'], ['plain', 'Plain text']], ASK = 'Check them against your plan:', FIRST = [0, 1];
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** What lands in the other session's composer. */
const draft = (picked, way, ask) => {
  if (!picked.length) return '<span class="sn__e">Press a message on the left.</span>';
  const says = picked.map((i) => { const [who, text] = SAID[i]; return `<span class="sn__p">${way === 'plain' ? `${who}: ` : `<b>**${who}:**</b> `}${esc(text)}</span>`; }).join('');
  return way === 'mine' ? `<span class="sn__p">Here are <mark>${picked.length}</mark> message${picked.length === 1 ? '' : 's'} from <mark>${SOURCE}</mark>.\n${esc(ask)}</span>${says}` : says;
};

export const html = `<div class="sn"><div class="sn__s card"><p class="sn__h">${mark('claude')}<b>${SOURCE}</b><span>Select messages</span></p><ul>${SAID.map(([who, text], i) => `<li data-who="${who}"><button type="button" aria-pressed="${FIRST.includes(i)}"><i></i><span><b>${who}</b>${text}</span></button></li>`).join('')}</ul></div>
  <div class="sn__d card"><p class="sn__h">${mark('opencode')}<b>Release notes draft</b><span>Draft</span></p><div class="sn__w" role="group" aria-label="How the messages arrive">${WAYS.map(([id, name], i) => `<button type="button" data-w="${id}" aria-pressed="${!i}">${name}</button>`).join('')}</div>
    <label class="sn__t"><span>Here are <code>{{SELECTED_COUNT}}</code> messages from <code>{{SOURCE_SESSION_NAME}}</code>.</span><input type="text" value="${ASK}" aria-label="Your own line in the template" autocomplete="off"><code>{{MESSAGES}}</code></label>
    <div class="sn__o" aria-live="polite">${draft(FIRST, 'mine', ASK)}</div><p class="sn__f">Nothing is sent until you press Send there.</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sn'), keys = [...el.querySelectorAll('li button')], ways = [...el.querySelectorAll('.sn__w button')], own = el.querySelector('.sn__t'), input = own.querySelector('input'), out = el.querySelector('.sn__o'), picked = new Set(FIRST); let way = 'mine';
  const show = () => { out.innerHTML = draft([...picked].sort(), way, input.value); own.inert = way !== 'mine'; keys.forEach((k, i) => k.setAttribute('aria-pressed', String(picked.has(i)))); ways.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.w === way))); };
  const fly = (key) => {
    const from = key.querySelector('span'), a = from.getBoundingClientRect(), b = out.getBoundingClientRect(), n = from.cloneNode(true); n.className = 'sn__fly'; n.style.cssText = `width:${a.width}px;left:${a.left - el.getBoundingClientRect().left}px;top:${a.top - el.getBoundingClientRect().top}px`; el.append(n);
    n.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${(b.left - a.left) * 0.6}px, ${(b.top - a.top) * 0.4 - 40}px) rotate(3deg)`, opacity: 1, offset: 0.55 }, { transform: `translate(${b.left - a.left}px, ${b.top - a.top + 30}px) scale(.9)`, opacity: 0 }], { duration: 640, easing: 'cubic-bezier(.4,0,.2,1)' }).onfinish = () => n.remove();
  };
  keys.forEach((key, i) => { key.onclick = () => { if (picked.delete(i)) return show(); picked.add(i); if (STILL) return show(); fly(key); key.setAttribute('aria-pressed', 'true'); setTimeout(show, 420); }; });
  ways.forEach((b) => { b.onclick = () => { way = b.dataset.w; show(); }; }); input.oninput = show;
}
