// Everything the Bot remembers, as notes on one wall. Read them, change one, take one back: the Bot at the foot of the wall says what it does from then on.
import { STILL, clamp, set, timeline } from '../scene.js';

/** `gone` is what the Bot does once a note is taken back. */
const NOTES = [
  { says: 'Builds go to our own team first.', why: 'Check 7 clears the app’s data.', who: 'You, March 6', gone: 'Who gets the next build? I’ll ask you.' },
  { says: 'Release notes are short. No exclamation marks.', why: 'Jonas asked. Twice.', who: 'Jonas, March 9', gone: 'Release notes will be longer again!' },
  { says: 'Retry a deploy 5 times, then stop.', why: 'A deploy drains for up to 8 seconds.', who: 'You, October 18', gone: 'I’ll try a deploy once and tell you if it fails.' },
  { says: 'Ask before a build goes to TestFlight.', why: '38 people get a notification.', who: 'Maya, March 3', gone: 'You still hold that step under Ask first, so I still ask.' },
  { says: 'Pixel 8 tests run on build-vps.', why: 'The phone is plugged in there.', who: 'Learned from a smoke test, October 12', gone: 'I’ll look for the Pixel 8 before the next test.' },
  { says: 'Rye & Co. is closed on Mondays.', why: 'A test order on a Monday became a real loaf.', who: 'Priya, November 2', gone: 'Mondays are ordinary days to me again.' },
  { says: 'No merges until January 5.', why: 'Everybody is on holiday.', who: 'You, December 18', until: 'Expires on January 5', gone: 'The freeze is off. I can merge when you say so.' },
  { says: 'Call it “the shop”, not “the storefront”.', why: 'That’s what the customers call it.', who: 'Priya, November 20', gone: 'I’ll call it whatever the code calls it.' },
];
const HELLO = 'Eight things I know. Every one is yours to read, change and take back.';
const esc = (s) => s.replace(/&/g, '&amp;');

export const html = `<div class="mw"><div class="mw__s" tabindex="0" role="region" aria-label="What Scout remembers"><ul>${NOTES.map((n, i) => `<li style="--i:${i}"${i ? '' : ' data-hand'}><div class="mw__p"><p class="mw__t">${esc(n.says)}</p><p class="mw__y">${n.why}</p><p class="mw__w">${n.who}${n.until ? `<span>${n.until}</span>` : ''}</p><p class="mw__b"><button type="button" aria-label="Change: ${esc(n.says)}">Change</button><button type="button" aria-label="Take back: ${esc(n.says)}">Take back</button></p></div><p class="mw__g" inert>Taken back.<button type="button" aria-label="Undo: ${esc(n.says)}">Undo</button></p></li>`).join('')}</ul></div>
  <div class="mw__f"><div class="mw__c" aria-hidden="true"><canvas></canvas></div><p class="mw__h" aria-live="polite">${HELLO}</p><p class="mw__m"><button type="button" aria-label="Earlier notes">←</button><button type="button" aria-label="More notes">→</button></p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.mw'), strip = el.querySelector('.mw__s'), items = [...el.querySelectorAll('li')], says = el.querySelector('.mw__h'), [back, on] = el.querySelectorAll('.mw__m button'); let mood = 'quiet', since = -9, held = false, drift = 0, moment = 0, look = -0.3;
  let speak = (text, how) => { set(says, text); mood = how; since = moment; };
  items.forEach((item, i) => {
    item.addEventListener('pointerdown', () => items.forEach((n) => n.toggleAttribute('data-hand', n === item)));
    const note = NOTES[i], text = item.querySelector('.mw__t'), page = item.querySelector('.mw__p'), gone = item.querySelector('.mw__g'), [change, take] = item.querySelectorAll('.mw__b button'), undo = gone.querySelector('button'); let was = text.textContent;
    const done = (keep) => { if (!text.isContentEditable) return; text.contentEditable = 'false'; if (!keep || !text.textContent.trim()) text.textContent = was; change.textContent = 'Change'; if (keep && text.textContent !== was) { was = text.textContent; speak(`Got it. ${was}`, 'done'); } };
    change.onclick = () => { held = true; if (text.isContentEditable) { done(true); return; } text.contentEditable = 'true'; change.textContent = 'Save'; text.focus(); getSelection().selectAllChildren(text); speak('I’m listening.', 'needsYou'); };
    text.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); change.focus(); } if (e.key === 'Escape') { done(false); change.focus(); } };
    take.onclick = () => { held = true; done(false); item.toggleAttribute('data-gone', true); page.inert = true; gone.inert = false; undo.focus({ preventScroll: true }); speak(note.gone, 'failed'); };
    undo.onclick = () => { item.toggleAttribute('data-gone', false); page.inert = false; gone.inert = true; take.focus({ preventScroll: true }); speak(`I remember again. ${was}`, 'done'); };
  });
  const move = (way) => { held = true; strip.scrollBy({ left: way * Math.min(strip.clientWidth * 0.7, 700), behavior: STILL ? 'auto' : 'smooth' }); };
  back.onclick = () => move(-1); on.onclick = () => move(1);
  ['pointerdown', 'wheel', 'focusin', 'touchstart'].forEach((name) => strip.addEventListener(name, () => { held = true; }, { passive: true }));
  import('./pixels.js').then(({ bot, hop, stage }) => {
    let scene; const me = stage(el.querySelector('canvas'), () => (innerWidth < 820 ? 2.5 : 4), () => scene?.redraw());
    scene = timeline({ el, still: 3, frame(t, dt) {
      moment = t; if (!STILL && !held && strip.scrollWidth > strip.clientWidth + 4) { drift += dt * 16; if (drift >= 1 && strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2) { strip.scrollLeft += Math.floor(drift); drift %= 1; } }
      if (!me.W) return; const s = t - since, now = s > (mood === 'failed' ? 5 : 1.9) && mood !== 'needsYou' ? 'quiet' : mood; look += ((now === 'quiet' ? 0.35 * Math.sin(t * 0.5) : 0) - look) * (STILL ? 1 : clamp(dt * 4));
      me.clear(); bot(me.c, 'scout', { x: me.W / 2, y: me.H, mood: now, t: s * 1000, yaw: look, ...(STILL || now === 'failed' ? { squash: now === 'failed' ? 0.9 : 1 } : hop(s, 7)) });
    } });
    speak = ((say) => (text, how) => { say(text, how); scene.redraw(); })(speak);
  });
}
