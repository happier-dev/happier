// The coin rides in front of the shop. Everybody knows how they end: the coin has run out, and the rocket stops. The rented computers of your company
// work like that. A coin is one hour, the jar is the month, and when it is empty nobody starts and whoever is riding finishes the hour.
import { STILL, clamp, press, timeline } from '../scene.js';
import { keys, robot, say, tell } from './parts.js';

const HOUR = 1.5, PRICE = 5;
/** [the ride, who sits on it, where the rider sits] */
const RIDES = [
  ['<path d="M30 116q74 34 148 0" fill="none" stroke="#7a4a2c" stroke-width="10" stroke-linecap="round"/><path d="M62 118l10-34M142 118l-8-34" stroke="#c98a5e" stroke-width="13" stroke-linecap="round"/><path d="M50 60q40-16 92 0l10 26q-52 16-104 0z" fill="#d99a63"/><path d="M134 68q6-36 24-44l24 20q2 14-12 12-12 10-14 34z" fill="#d99a63"/><path d="M146 24q-20 14-20 40" fill="none" stroke="#7a4a2c" stroke-width="9" stroke-linecap="round"/><path d="M48 62q-22 4-22 34" fill="none" stroke="#7a4a2c" stroke-width="10" stroke-linecap="round"/><circle cx="164" cy="40" r="3.500" fill="#2a1a14"/><path d="M76 58h34v12H76z" fill="#c8343f"/>', 'claude'],
  ['<path d="M40 62h96q42 4 56 26-14 22-56 26H40z" fill="#e9e6df"/><path d="M136 62q42 4 56 26-14 22-56 26z" fill="#d8443a"/><path d="M40 62L18 42v24zM40 114l-22 20v-24z" fill="#d8443a"/><circle cx="126" cy="88" r="11" fill="#7cc4e6"/><path class="en-ri__fl" d="M36 76L6 88l30 12z" fill="#ffc35c"/>', 'codex'],
  ['<path d="M36 72q56-18 108 4 24 40-20 46H70q-44-4-34-50z" fill="#ffd34d"/><path d="M130 70q0-38 28-38t26 28q-4 22-30 30z" fill="#ffd34d"/><path d="M180 52l24 6-22 10z" fill="#f08a2c"/><circle cx="162" cy="50" r="4" fill="#2a1a14"/><path d="M56 86q26 24 54 4" fill="none" stroke="#e0a92a" stroke-width="7" stroke-linecap="round"/>', 'antigravity'],
  ['<path d="M24 98q0-26 28-28l24-24h60l26 26q34 2 34 26v14H24z" fill="#4f8fd9"/><path d="M84 54h22v20H68zM114 54h18l20 20h-38z" fill="#d9eef7"/><g fill="#23232b"><circle cx="62" cy="114" r="17"/><circle cx="160" cy="114" r="17"/></g><circle cx="190" cy="92" r="5" fill="#fff3c4"/>', 'opencode'],
];
const LIMITS = [[8, '$40 a month'], [16, '$80 a month'], [0, 'Nothing starts']];
const coins = Array.from({ length: 16 }, (_, i) => `<i style="left:${14 + (i % 4) * 24}px;bottom:${8 + Math.floor(i / 4) * 17 + (i % 2) * 3}px"></i>`).join('');
const SAYS = ['<b>The month has room.</b> Members start a computer from New Session, and never see the key of the account that pays.', '<b>The month is used up.</b> No computer starts. One that is running finishes its hour and keeps its files. The owners read it in their Inbox.', '<b>Zero means zero.</b> Nothing starts until you say so.'];

export const html = `<div class="en en-ri"><div class="en-stage" style="--h:372"><div class="en-world"><i class="en-ri__sh" aria-hidden="true"><b>Computers by the hour</b></i><i class="en-ri__g" aria-hidden="true"></i>
    <ol aria-hidden="true">${RIDES.map(([art, who], i) => `<li style="left:${-560 + i * 238}px" data-on><div class="en-ri__m"><i>${robot(who)}</i><svg viewBox="0 0 210 140">${art}</svg></div><u></u><em><b></b></em></li>`).join('')}</ol>
    <div class="en-ri__j"><p>This month</p><div aria-hidden="true">${coins}</div><b data-left>$40 left</b></div></div></div>
  ${keys('The most your Team pays in a month', LIMITS.map(([, name]) => name), 0)}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-ri'), rides = [...el.querySelectorAll('ol > li')], motion = rides.map((r) => r.querySelector('.en-ri__m')), clocks = rides.map((r) => r.querySelector('em b')), jar = [...el.querySelectorAll('.en-ri__j div i')], left = el.querySelector('[data-left]'), buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span');
  let limit = 0, t0 = 0, held = false;
  /** Each ride puts in its next coin when its hour is over, as long as there is one: the seconds at which coin n goes in, and for whom. */
  const plan = (n) => Array.from({ length: n }, (_, i) => ({ at: 0.35 + Math.floor(i / 4) * HOUR + (i % 4) * 0.28, who: i % 4 }));
  let turns = plan(LIMITS[0][0]);
  const scene = timeline({ el, still: 1.2, frame(t) {
    const s = STILL ? (limit === 2 ? 0 : 1.2) : t - t0, used = turns.filter((q) => q.at <= s).length, last = turns.length ? turns.at(-1).at + HOUR : 0; let riding = 0;
    rides.forEach((r, i) => {
      const mine = turns.filter((q) => q.who === i && q.at <= s).at(-1), k = mine ? clamp((s - mine.at) / HOUR) : 1, on = k < 1; riding += on; r.toggleAttribute('data-on', on); clocks[i].style.transform = `scaleX(${(1 - k).toFixed(3)})`;
      motion[i].style.transform = on && !STILL ? `translateY(${(Math.sin(t * 7 + i) * 5).toFixed(1)}px) rotate(${(Math.sin(t * 7 + i + 1) * 5).toFixed(1)}deg)` : '';
    });
    const rest = turns.length - used; jar.forEach((c, i) => c.toggleAttribute('data-on', i < rest)); const text = `$${rest * PRICE} left`; if (left.textContent !== text) left.textContent = text;
    tell(told, SAYS[!turns.length ? 2 : rest || (riding && used < turns.length) ? 0 : 1]); el.toggleAttribute('data-empty', !rest);
    if (!STILL && s > last + 3 && turns.length && !held) t0 = t;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { limit = i; held = true; press(buttons, i); turns = plan(LIMITS[i][0]); t0 = scene.t; scene.redraw(); }; });
}
