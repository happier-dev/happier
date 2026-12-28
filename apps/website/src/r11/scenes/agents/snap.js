// The section is a screen, and this is what happens when you press Shift-Cmd-2 on it: everything dims but the window you pick. Press
// the picture to point at things, hide the card number, or record a clip and step through its keyframes. Then send it, and the agent
// mends what it sees.
import { mark } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';

const CHAT = 'Fix checkout total clipping', WAYS = [
  ['Any window or region', 'capture it with Shift-Cmd-2 and blur secrets and sensitive details before sending.'],
  ['Point at the bug', 'draw numbered arrows, boxes, and notes directly onto it.'],
  ['When it moves', 'record a clip with keyframes and drop it straight into your session.'],
];
/** The clip: what the order looks like at each keyframe. The total is cut from the third one on. */
const FRAMES = [['0:00', '€38.00', 0], ['0:01', '€38.00', 0], ['0:02', '€42.50', 1], ['0:03', '€42.50', 1], ['0:04', '€42.50', 1]];
const SAY = [
  ['Is the total right?', 'No. It is cut off after the point: the box is narrower than the number. Fixed.'],
  ['1. This is cut off.', 'I see it. The box is narrower than the number. Fixed.'],
  ['Watch the total when I add candles.', 'It breaks at 0:02, when the second line comes in. Fixed.'],
];
/** Arrows, in shares of the window: where the point is. */
const FIRST = [[0.8, 0.69]];
const arrow = ([x, y], i, k = '') => `<i class="snp__n${k}" style="--x:${x};--y:${y}"><b>${i + 1}</b></i>`;

export const html = `<div class="snp" data-w="1" data-s="mark" data-blur>
  <div class="snp__o"><div class="snp__p" tabindex="0" role="button" aria-label="The captured checkout page. Press to add an arrow."><header aria-hidden="true"><i></i><i></i><i></i><span>rye.example.com/checkout</span></header>
      <div class="snp__c"><h4>Your order</h4><p><span>Carrot cake</span><b>€38.00</b></p><p class="snp__x"><span>Candles</span><b>€4.50</b></p><p><span>Card</span><b class="snp__h">4242 4242 4242 4242</b></p><p class="snp__t"><span>Total</span><b><em>€42.50</em></b></p><span class="snp__pay">Pay</span></div>
      <span class="snp__box" aria-hidden="true"></span><div class="snp__a" aria-hidden="true">${FIRST.map((p, i) => arrow(p, i)).join('')}</div></div>
    <div class="snp__b"><button type="button" data-k="blur" aria-pressed="true">Blur the card number</button><div class="snp__f" role="group" aria-label="Keyframes">${FRAMES.map(([time], i) => `<button type="button" aria-pressed="${i === 4}" aria-label="Keyframe at ${time}"><i style="--cut:${FRAMES[i][2]}"></i>${time}</button>`).join('')}</div><button type="button" class="go" data-k="send">Send</button></div></div>
  <div class="snp__m"><header>${mark('claude')}<b>${CHAT}</b></header><p class="snp__e">The new checkout is up in the preview. Does it look right?</p><div class="snp__y"><span class="snp__i" aria-hidden="true"><i></i><i></i><i></i></span><p>${SAY[1][0]}</p></div><p class="snp__r" aria-live="polite">${SAY[1][1]}</p></div>
  <ul class="snp__w">${WAYS.map(([name, text], i) => `<li><button type="button" aria-pressed="${i === 1}"><strong>${name}</strong>: ${text}</button></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.snp'), pic = el.querySelector('.snp__p'), layer = el.querySelector('.snp__a'), ways = [...el.querySelectorAll('.snp__w button')], frames = [...el.querySelectorAll('.snp__f button')], blur = el.querySelector('[data-k="blur"]'), send = el.querySelector('[data-k="send"]'), note = el.querySelector('.snp__y p'), reply = el.querySelector('.snp__r'), total = el.querySelector('.snp__t em');
  let way = STILL ? 1 : 0, t = 0, held = false, sent = STILL ? 1 : -1, mine = [], drawn = '';
  const setBlur = (on) => { el.toggleAttribute('data-blur', on); blur.setAttribute('aria-pressed', String(on)); };
  const frameAt = (i) => { press(frames, i); set(total, FRAMES[i][1]); el.toggleAttribute('data-one', !FRAMES[i][2]); };
  const marks = (list, fresh) => { const now = JSON.stringify(list); if (now === drawn) return; drawn = now; layer.innerHTML = list.map((p, i) => arrow(p, i, fresh && i === list.length - 1 ? ' is-new' : '')).join(''); };
  const go = (i, by) => { way = i; t = 0; sent = -1; held = by; mine = []; el.dataset.w = i; press(ways, i); setBlur(false); set(note, SAY[i][0]); set(reply, SAY[i][1]); set(send, 'Send'); frameAt(i === 2 ? 0 : 4); };
  const post = () => { if (sent >= 0) { go(way, true); return; } sent = t; if (mine.length) { set(note, `${mine.length === 1 ? 'One arrow' : `${mine.length} arrows`} on the picture.`); set(reply, 'I see what you point at. The total didn’t fit either. Fixed.'); } };
  const scene = timeline({ el, frame(_, dt) {
    t += dt; const cut = STILL || t > 1.1, done = sent >= 0 ? (STILL ? 9 : t - sent) : -1;
    if (!STILL) {
      if (way < 2 && !held && t > 2.3 && t - dt <= 2.3 && way === 0) setBlur(true);
      if (way === 2 && sent < 0 && t > 1.4 && t < 5.4 && !held) frameAt(Math.min(4, Math.floor((t - 1.4) / 0.8)));
      if (sent < 0 && !held && t > (way === 2 ? 6.6 : 4.6)) post(); if (!held && done > 6) go((way + 1) % 3, false);
    }
    const s = done > 1.7 ? 'fixed' : done >= 0 ? 'sent' : cut ? 'mark' : 'idle'; if (el.dataset.s !== s) { el.dataset.s = s; set(send, done >= 0 ? 'Again' : 'Send'); if (s === 'fixed') frameAt(4); }
    marks(way === 2 ? [] : mine.length ? mine : way === 1 && cut ? FIRST : [], true);
  } });
  if (!STILL) go(0, false);
  const point = (x, y) => { if (way === 2 || sent >= 0) go(1, true); t = Math.max(t, 1.2); held = true; mine = [...mine, [x, y]].slice(-5); scene.redraw(); };
  pic.onclick = (e) => { const r = pic.getBoundingClientRect(); point(+((e.clientX - r.left) / r.width).toFixed(3), +((e.clientY - r.top) / r.height).toFixed(3)); };
  pic.onkeydown = (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; e.preventDefault(); const n = mine.length; point(...(n ? [0.2 + 0.15 * n, 0.3 + 0.1 * n] : FIRST[0])); };
  blur.onclick = () => { held = true; t = Math.max(t, 1.2); setBlur(!el.hasAttribute('data-blur')); scene.redraw(); };
  frames.forEach((b, i) => { b.onclick = () => { held = true; t = Math.max(t, 1.2); frameAt(i); scene.redraw(); }; });
  send.onclick = () => { held = true; post(); if (STILL && sent < 0) { sent = -1; } scene.redraw(); };
  ways.forEach((b, i) => { b.onclick = () => { go(i, false); if (STILL) sent = -1; scene.redraw(); }; });
}
