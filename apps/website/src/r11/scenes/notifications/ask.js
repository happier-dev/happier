// The app, and the whole story in it: a session that has been working for hours, a question in between with "Tell me when it's answered", then you're in another
// session, and the answer finds you there and takes you to exactly that message. Everything can be pressed. The words are the app's (plan 09 U9; story 20 of the lab).
import { icon, mark } from '../../engines/aui.js';
import { STILL, timeline } from '../scene.js';
import { on } from './parts.js';

const ASKED = 'While you do that: are our prices right, compared with other bakeries? Take a proper look, no hurry.';
export const ANSWER = 'Three of your loaves are too cheap';
const bell = icon('bell', 18), glass = icon('hourglass', 15);
const you = (t, extra = '') => `<div class="na-you"><p>${t}</p>${extra}</div>`, ai = (t, cls = '') => `<p class="na-ai ${cls}">${t}</p>`;
/** What the session says before and after the answer: its own work, none of it for you. */
const BEFORE = ['All sixty photos are on the page now.', 'The checkout takes the voucher. I tried it with two loaves.'], AFTER = ['The newsletter is set for Friday at eight.', 'Two links led to last year’s offer. They’re right now.', 'I’m reading the opening hours once more.'];
const EARLY = ['The offer starts on Thursday.', 'It’s on the page, on the sign for the door and in the newsletter now.', 'Two photos were too dark. I’ve asked for new ones.', 'And the opening hours at Easter?', 'Changed in four places. The map still had last year’s.', 'The new photos are here. They’re much better.'];
const SESS = [['claude', 'Easter offer', 'now'], ['codex', 'Delivery to Basel', '2h'], ['claude', 'Photos for the menu', '1d']];
const MENU = [['arrowUp', 'Steer now'], ['clock', 'Wait for turn'], ['stop', 'Stop and send']];

export const html = `<div class="na" data-at="0"><div class="na__w">
  <div class="na__side"><p class="na__me"><b>My work</b></p><ul>${SESS.map(([m, t, a], i) => `<li><button type="button" class="na-s" data-s="${i}"${i === 2 ? ' tabindex="-1" disabled' : ''}>${mark(m, 17)}<b>${t}</b><small>${a}</small><i class="na-spin" aria-hidden="true"></i></button></li>`).join('')}</ul></div>
  <div class="na__main"><div class="na__h"><span class="na__hm">${mark('claude', 19)}</span><p><b>Easter offer</b><small>rye-and-co</small></p></div>
    <div class="na__scr"><div class="na-chat na-one">${EARLY.map((t, i) => (i % 3 ? ai(t) : you(t))).join('')}${you('Good. Go on with the page.')}${ai('I’m putting the photos in. Then I’ll try the checkout.')}<div class="na-q">${you(ASKED, `<p class="na-st"><span class="na-w">${glass}Waiting for the answer</span><button type="button" class="na-ok">${icon('circleCheck', 15)}Answered<u>Show</u></button></p>`)}</div>${ai('I’ll look at it on the side. Two helpers go through nine bakeries.')}${BEFORE.map((t) => ai(t)).join('')}
        <div class="na-ans"><p class="na-mk"><i></i><b>To read</b> Answers you</p><p>I compared all twelve with nine bakeries. <b>Nine of your prices are right. Three are too low.</b></p><p>The rye matters most: you ask €4.20, and nobody else is below €5.10.</p><div class="na-op"><button type="button">Raise all three</button><button type="button">Only the rye</button></div></div>${AFTER.map((t) => ai(t)).join('')}</div>
      <div class="na-chat na-two" hidden>${you('Can we deliver outside the city?')}${ai('Yes. The post takes bread up to five kilos, and it arrives fresh.')}${ai('I wouldn’t send anything with cream.')}${you('What does a parcel to Basel cost us?')}${ai('CHF 9.50 with the post, and it’s there the next day.')}${you('And by bike?')}${ai('CHF 14, on the same day. Worth it for cakes.')}</div></div>
    <div class="na__comp"><p class="na-msg">${ASKED}</p><p class="na-chips"><span>${icon('plus', 16)}</span><span>${mark('claude', 15)}<em>Claude</em></span></p><button type="button" class="na-go" aria-label="Send">${icon('arrowUp', 16)}</button>
      <div class="na-menu" role="group" aria-label="Send options">${MENU.map(([g, t]) => `<span>${icon(g, 17)}<b>${t}</b></span>`).join('')}<button type="button" class="na-tell">${bell}<span><b>Tell me when it’s answered</b><small>Sends it now. You hear once, when the answer is there</small></span></button></div></div>
    <button type="button" class="na-note"><span class="na-nb">${bell}</span><span><em>Happier<small>now</small></em><b>${ANSWER}</b><small>Easter offer answered “While you do that: are our prices right…”</small></span></button></div>
</div><p class="na__say" aria-live="off"><span></span></p></div>`;

const SAY = ['<b>It’s been busy for hours.</b> Ask anyway, and choose to be told.', '<b>Your question waits, you don’t have to.</b> Go on with something else.', '<b>You’re somewhere else by now.</b> The other session never stopped.', '<b>There it is.</b> Press it.', '<b>Exactly that message.</b> No scrolling, although it has said a lot since.'];
const LONG = [2.4, 1.9, 1.7, 2.2, 5];
export function mount(host) {
  const el = host.querySelector('.na'), $ = (q) => el.querySelector(q), scr = $('.na__scr'), one = $('.na-one'), two = $('.na-two'), say = $('.na__say span'), ans = $('.na-ans'), q = $('.na-q'), late = [...one.children].slice([...one.children].indexOf(q) + 1), side = [...el.querySelectorAll('.na-s')], go = $('.na-go'), tell = $('.na-tell'), note = $('.na-note'), ok = $('.na-ok'), ops = [...el.querySelectorAll('.na-op button')];
  // 0 you ask, 1 it waits, 2 you're elsewhere, 3 the answer is there, 4 you're at the message
  let at = STILL ? 4 : 0, since = 0, held = false, told = true, there = STILL;
  const top = (node, up) => { scr.scrollTop += node.getBoundingClientRect().top - scr.getBoundingClientRect().top - up; };
  function put(k, by) {
    at = k; since = 0; if (by) { held = true; $('.na__say').setAttribute('aria-live', 'polite'); } el.dataset.at = k; there ||= k >= 3; if (k < 2) there = false; const away = k === 2 || k === 3;
    one.hidden = away; two.hidden = !away; $('.na__h b').textContent = SESS[away ? 1 : 0][1]; $('.na__hm').innerHTML = mark(SESS[away ? 1 : 0][0], 19); side.forEach((b, i) => { b.toggleAttribute('data-on', i === (away ? 1 : 0)); });
    q.hidden = k === 0; late.forEach((x, i) => { x.hidden = k === 0 || (k === 1 && i > 0); }); on(ans, 'data-lit', k === 4); on(ans, 'data-new', k === 4); $('.na-st').hidden = !told; $('.na-w').hidden = there; ok.hidden = !there; ops.forEach((b) => { if (k < 4) b.removeAttribute('aria-pressed'); });
    go.disabled = k !== 0; side[1].disabled = k === 0; say.innerHTML = SAY[k]; if (k === 4) top(ans, 64); else scr.scrollTop = 1e6;
  }
  tell.onclick = () => { told = true; put(1, true); }; go.onclick = () => { told = true; put(1, true); };
  side[0].onclick = () => { if (at === 2) put(1, true); else if (at === 3) put(4, true); }; side[1].onclick = () => { if (at === 1) put(2, true); else if (at === 4) { held = true; put(3, true); } };
  note.onclick = () => put(4, true); ok.onclick = () => { held = true; on(ans, 'data-lit', true); top(ans, 64); }; ops.forEach((b) => { b.onclick = () => { held = true; ops.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }; });
  put(at); document.fonts?.ready.then(() => { if (at === 4) top(ans, 64); }); timeline({ el, frame(t, dt) { since += dt; if (STILL) return at === 4 && top(ans, 64); if (at === 4 && since > 2.6) { on(ans, 'data-lit', false); if (since > 3.4) on(ans, 'data-new', false); } if (since > LONG[at] && (at === 2 || !held)) put((at + 1) % 5); } });
}
