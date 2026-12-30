// The card you hang on the hotel door at night: tick what you want, and in the morning it stands there under silver domes. You choose the cards of your
// Home the same way. The menu is the App's list of widgets, and what is under a dome is the widget with your own numbers.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { range, tell } from '../store/parts.js';
import { CARDS, card } from './cards.js';

const MENU = ['limits', 'prs', 'services', 'checks', 'number', 'session'], FIRST = ['limits', 'number', 'checks'], TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13l6 6L21 4" fill="none" stroke="currentColor" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DOME = '<svg class="tr-d" style="opacity:0" viewBox="0 0 200 124" aria-hidden="true"><circle cx="100" cy="10" r="9" fill="#e9edf3"/><path d="M8 112q0-94 92-94t92 94z" fill="#c9d0da"/><path d="M34 100q4-58 52-68" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" opacity=".8"/><path d="M150 40q28 22 30 62" fill="none" stroke="#9aa4b3" stroke-width="8" stroke-linecap="round" opacity=".6"/><rect y="110" width="200" height="13" rx="6.500" fill="#e9edf3"/></svg>';
const line = (list) => (list.length ? `<b>Tomorrow morning:</b> ${list.map((id) => CARDS[id].name).join(', ')}. ${list.length > 2 ? 'And every morning after that.' : 'Room for more.'}` : '<b>Nothing?</b> Then you find what is always there: a place to begin, and what needs you.');
const LONGEST = line(MENU);

export const html = `<div class="tr" data-day><div class="tr__sky" aria-hidden="true">${range(26, (i) => `<i style="left:${(i * 37) % 100}%;top:${(i * 53) % 62}%"></i>`).join('')}<b></b></div><div class="tr__in">
    <div class="tr__m"><i class="tr__hole" aria-hidden="true"></i><p><b>Good morning!</b><span>What would you like to see first?</span></p><ul>${MENU.map((id) => `<li><button type="button" role="checkbox" aria-checked="${FIRST.includes(id)}" data-id="${id}"><i>${TICK}</i><span><b>${CARDS[id].name}</b><small>${CARDS[id].say}</small></span></button></li>`).join('')}</ul></div>
    <div class="tr__t"><ul class="tr__c">${MENU.map((id) => `<li data-id="${id}"${FIRST.includes(id) ? '' : ' data-off'}>${card(id)}${DOME}</li>`).join('')}</ul><i class="tr__cloth" aria-hidden="true"></i><i class="tr__wh" aria-hidden="true"></i><i class="tr__wh tr__wh--2" aria-hidden="true"></i></div></div></div>
  <p class="sg-say ed-reserve"><span aria-live="polite">${line(FIRST)}</span><span class="ed-ghost" aria-hidden="true">${LONGEST}</span></p>`;

/** Seconds: three ticks at night, the sun is up, the domes go off, night again with other wishes. */
const T = { ticks: [0.35, 0.85, 1.35], sun: 1.8, lift: 2.35, end: 7 }, WISHES = [FIRST, ['prs', 'session', 'services'], ['checks', 'limits', 'session']];
export function mount(host) {
  const el = host.querySelector('.tr'), boxes = [...el.querySelectorAll('[role="checkbox"]')], plates = [...el.querySelectorAll('.tr__c > li')], sun = el.querySelector('.tr__sky b'), text = host.querySelector('.sg-say span'), domes = plates.map((p) => p.querySelector('.tr-d'));
  let since = STILL ? 9 : 0, own = false, turn = 0; const up = plates.map(() => (STILL ? 1 : 0));
  const on = (i) => boxes[i].getAttribute('aria-checked') === 'true', show = () => { plates.forEach((p, i) => p.toggleAttribute('data-off', !on(i))); tell(text, line(MENU.filter((_, i) => on(i)))); };
  const set = (i, v) => { boxes[i].setAttribute('aria-checked', String(v)); show(); };
  boxes.forEach((b, i) => { b.onclick = () => { own = true; since = Math.max(since, T.lift + 1); up[i] = STILL ? 1 : 0; set(i, !on(i)); }; });
  const night = () => { boxes.forEach((b) => b.setAttribute('aria-checked', 'false')); up.fill(0); show(); };
  if (STILL) return; night(); el.removeAttribute('data-day');
  timeline({ el, frame(_, dt) {
    const was = since; since += dt; if (!own) { if (since > T.end) { since = 0; turn += 1; night(); } T.ticks.forEach((at, i) => { if (was < at && since >= at) set(MENU.indexOf(WISHES[turn % 3][i]), true); }); }
    const day = since > T.sun; el.toggleAttribute('data-day', day); sun.style.transform = `translateY(${((1 - ease((since - T.sun) / 0.9)) * 170).toFixed(0)}px)`;
    let n = 0; domes.forEach((d, i) => { if (!on(i)) return; if (since > T.lift + (own ? 0 : n * 0.28)) up[i] = clamp(up[i] + dt / 0.42); n += 1; const k = ease(up[i]); d.style.transform = `translateY(${(-k * 150).toFixed(1)}px) rotate(${(k * 16).toFixed(1)}deg)`; d.style.opacity = 1 - clamp((k - 0.6) * 2.5); d.previousElementSibling.style.opacity = clamp(k * 5); });
  } });
}
