// An ice hockey goalkeeper who is awake all night, in a rink as wide as the screen. What comes in are pucks with the logo of where they come
// from. Each one is caught, and waits on the board. The same puck again doesn't count twice, and one without a signature is sent off.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, outExpo, press, set, timeline } from '../scene.js';
import { FROM, badge, glyph, keys } from './parts.js';

const SHOTS = [
  { at: 'telegram', key: 'Telegram message', say: 'A Telegram message. It really comes from Telegram, so it’s in the queue.' },
  { at: 'github', key: 'GitHub webhook', say: 'A GitHub webhook with a valid signature. Caught and queued.' },
  { at: 'github', again: true, say: 'GitHub sends the same one again. It’s in the queue already, so it counts once.' },
  { at: 'slack', key: 'Slack mention', say: 'Somebody mentions Happier in Slack. Caught and queued.' },
  { at: 'forged', bad: true, key: 'No signature', say: 'This one has no valid signature. It doesn’t get in.' },
  { at: 'linear', key: 'Linear issue', say: 'A Linear issue is assigned, or a comment mentions Happier. Caught and queued.' },
  { at: 'schedule', key: 'Schedule', say: 'A schedule is due. Caught and queued.' },
];
const PRESS = SHOTS.map((s, i) => [s, i]).filter(([s]) => s.key), GOOD = SHOTS.filter((s) => !s.again && !s.bad);
const puck = (id) => `<svg viewBox="0 0 64 60" aria-hidden="true"><ellipse cx="32" cy="38" rx="31" ry="19" fill="#0b0d12"/><path d="M1 26h62v12H1z" fill="#0b0d12"/><ellipse cx="32" cy="26" rx="31" ry="19" fill="#22262f"/><ellipse cx="32" cy="26" rx="25" ry="14.500" fill="${FROM[id].tint}"/><g transform="translate(32 26) scale(1 .7) translate(-12 -12)">${glyph(id, 0, 0, 24)}</g></svg>`;

const HUES = ['#c8584a', '#3f73a8', '#e2a63d', '#4c8a68', '#8a5f9e', '#d9d3c4', '#364a78'], SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c'];
const fan = (i, row) => { const x = i * 58 + row * 29 - 1290, y = 26 + row * 38, c = HUES[Math.floor(hash(i, row) * HUES.length)], h = hash(i, row + 9); return `<g class="gk-f" style="--d:${(h * 0.5).toFixed(2)}s"><path d="M${x - 22} ${y + 62}v-18q0-18 22-18t22 18v18z" fill="${c}"/><circle cx="${x}" cy="${y + 12}" r="14" fill="${SKIN[Math.floor(hash(i, row + 4) * 5)]}"/><path d="M${x - 14} ${y + 10}q0-15 14-15t14 15${h > 0.5 ? 'q-14-7-28 0' : 'q-6-6-14-5t-14 5'}z" fill="${h > 0.62 ? c : ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f'][Math.floor(h * 6) % 4]}"/><path d="M${x - 5} ${y + 13}h.1M${x + 5} ${y + 13}h.1" stroke="#221d1b" stroke-width="3" stroke-linecap="round"/></g>`; };
const RINK = `<svg class="gk-bg" viewBox="-1300 0 2600 500" aria-hidden="true"><rect x="-1300" width="2600" height="170" fill="var(--stand)"/>${[0, 1, 2].map((r) => Array.from({ length: 45 }, (_, i) => fan(i, r)).join('')).join('')}
  <rect x="-1300" y="70" width="2600" height="92" fill="#fff" opacity=".13"/>${Array.from({ length: 14 }, (_, i) => `<path d="M${-1300 + i * 200} 70v92" stroke="#fff" stroke-opacity=".5" stroke-width="3"/>`).join('')}<rect x="-1300" y="160" width="2600" height="62" fill="var(--boards)"/><rect x="-1300" y="156" width="2600" height="7" fill="#d7463b"/><rect x="-1300" y="212" width="2600" height="12" fill="#f0c04c"/>
  <rect x="-1300" y="224" width="2600" height="276" fill="var(--ice)"/><path d="M-1300 292h2600" stroke="#d7463b" stroke-width="5" opacity=".7"/><path d="M-820 224l-170 276M820 224l170 276" stroke="#3c7fc4" stroke-width="13" opacity=".6"/><ellipse cx="0" cy="302" rx="250" ry="66" fill="#8ec5ea" opacity=".45" stroke="#d7463b" stroke-width="4"/>${[-590, 590].map((x) => `<ellipse cx="${x}" cy="380" rx="150" ry="52" fill="none" stroke="#d7463b" stroke-width="4" opacity=".55"/><ellipse cx="${x}" cy="380" rx="9" ry="4" fill="#d7463b" opacity=".7"/>`).join('')}
  ${Array.from({ length: 26 }, (_, i) => `<path d="M${(-1250 + hash(i, 1) * 2500).toFixed(0)} ${(250 + hash(i, 2) * 230).toFixed(0)}q40-${(6 + hash(i, 3) * 12).toFixed(0)} 90 4" fill="none" stroke="var(--scratch)" stroke-width="2"/>`).join('')}
  <g fill="none"><path d="M-176 298V126q0-8 8-8h336q8 0 8 8v172" stroke="#d7463b" stroke-width="13" stroke-linejoin="round"/><path d="M-170 300q0-20 30-22h280q30 2 30 22" stroke="#d7463b" stroke-width="7"/></g><path d="M-170 124h340v156h-340z" fill="url(#gk-n)"/><defs><pattern id="gk-n" width="18" height="18" patternUnits="userSpaceOnUse"><path d="M0 0l18 18M18 0L0 18" stroke="#fff" stroke-opacity=".75" stroke-width="1.600"/></pattern></defs></svg>`;
const KEEPER = `<svg class="gk-k" viewBox="0 0 300 250" aria-hidden="true"><ellipse cx="150" cy="240" rx="120" ry="11" fill="#1b3a55" opacity=".25"/>
  <g class="gk-legs"><path d="M98 150l-28 78 52 10 14-72zM202 150l28 78-52 10-14-72z" fill="#fff"/><path d="M88 176l46 10M80 200l46 9M212 176l-46 10M220 200l-46 9" stroke="#2b4d8f" stroke-width="9"/><path d="M60 236h66M174 236h66" stroke="#8b94a6" stroke-width="6" stroke-linecap="round"/></g>
  <path d="M88 162c-6-66 14-92 62-92s68 26 62 92q-62 22-124 0z" fill="#2b4d8f"/><path d="M90 140q60 20 120 0l2 18q-62 22-124 0z" fill="#f0c04c"/><text x="150" y="133" text-anchor="middle" font-size="38" font-weight="700" fill="#fff" font-family="Inter,sans-serif">24</text>
  <g class="gk-stick"><path d="M92 96l-34 44" stroke="#2b4d8f" stroke-width="30" stroke-linecap="round"/><path d="M52 128L18 234" stroke="#c99a5b" stroke-width="9"/><path d="M22 222l54 12v11l-60-5z" fill="#e8d5ac"/><rect x="32" y="118" width="44" height="42" rx="7" fill="#fff" stroke="#d7463b" stroke-width="5"/></g>
  <g class="gk-glove"><path d="M206 96l32 30" stroke="#2b4d8f" stroke-width="30" stroke-linecap="round"/><path d="M224 116c2-26 46-30 54-4 8 24-10 44-30 42-18-2-26-18-24-38z" fill="#c8584a"/><path d="M232 118q20 6 38-6M236 132q18 6 34-4" stroke="#8f3429" stroke-width="4" fill="none"/></g>
  <g class="gk-head"><path d="M110 52c-2-34 18-50 40-50s42 16 40 50c-2 26-20 40-40 40s-38-14-40-40z" fill="#f4f1ea"/><path d="M110 46C112 14 130 2 150 2s38 12 40 44q-40-16-80 0z" fill="#d7463b"/><path d="M143 3h14v34h-14z" fill="#f0c04c"/><path d="M122 44h56v22q-28 14-56 0z" fill="#20242e"/><g class="gk-e"><circle cx="138" cy="55" r="6.500" fill="#fff"/><circle cx="162" cy="55" r="6.500" fill="#fff"/><g class="gk-p"><circle cx="138" cy="55" r="3.200" fill="#111"/><circle cx="162" cy="55" r="3.200" fill="#111"/></g></g><path d="M122 50h56M122 60h56M136 42v30M150 42v32M164 42v30" stroke="#c4cad4" stroke-width="2.400"/><path d="M138 82q12 6 24 0" stroke="#8b94a6" stroke-width="3" fill="none"/></g></svg>`;

export const html = `<div class="gk"><div class="gk__s"><div class="gk__w">${RINK}
    <div class="gk__b"><p>Caught tonight</p><ol>${GOOD.map((s) => `<li data-got="${s.at}" data-in>${badge(s.at)}</li>`).join('')}</ol><p>once each</p></div>
    <i class="gk__k">${KEEPER}</i>${[...new Set(SHOTS.map((s) => s.at))].map((id) => `<i class="gk__p" data-puck="${id}" aria-hidden="true">${puck(id)}</i>`).join('')}<p class="gk__n" aria-hidden="true"></p></div></div>
  ${keys('Send something', PRESS.map(([s]) => `${badge(s.at)}<span>${s.key}</span>`), -1)}<p class="ao-t ed-reserve"><span aria-live="polite">${SHOTS[0].say}</span>${reserveHTML(SHOTS.map((s) => s.say))}</p></div>`;

/** Seconds: the flight, and until the next shot. */
const FLY = 0.62, EVERY = 2.7;
export function mount(host) {
  const el = host.querySelector('.gk'), $ = (s) => el.querySelector(s), pucks = Object.fromEntries([...el.querySelectorAll('.gk__p')].map((n) => [n.dataset.puck, n])), slots = Object.fromEntries([...el.querySelectorAll('[data-got]')].map((n) => [n.dataset.got, n])), buttons = [...el.querySelectorAll('.ao-keys button')], told = $('.ao-t span'), note = $('.gk__n'), me = $('.gk__k'), glove = $('.gk-glove'), stick = $('.gk-stick'), pupils = $('.gk-p'), head = $('.gk-head');
  let i = 0, began = 0.25, side = 1, held = 0, next = 1, lean = 0;
  const clear = () => Object.values(slots).forEach((s) => s.removeAttribute('data-in'));
  const shoot = (k, mine) => { i = k; side = -side; began = scene.t; held = mine ? 2.4 : 0; next = SHOTS[k + 1]?.again ? k + 1 : (k + 1) % SHOTS.length; if (mine && SHOTS[k + 1]?.again) held = 0; if (!mine && k === 0) clear(); press(buttons, PRESS.findIndex(([, n]) => n === k)); set(told, SHOTS[k].say); };
  if (!STILL) clear(); press(buttons, 0);
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL && t - began > EVERY + held) shoot(next);
    const s = SHOTS[i], u = STILL ? 99 : t - began, k = clamp(u / FLY), half = Math.min(innerWidth, 2600) / 2 / (innerWidth < 820 ? 0.62 : 1), hit = u - FLY, low = side < 0;
    // From the edge of the ice to the glove (right) or the stick (left).
    const from = [side * (half + 60), 430], to = low ? [-150, 268] : [150, 190]; let x = from[0] + (to[0] - from[0]) * k, y = from[1] + (to[1] - from[1]) * (low ? k : ease(k) * 0.4 + k * 0.6) - (low ? 0 : Math.sin(k * Math.PI) * 24), a = 1, sc = 1.15 - k * 0.25;
    if (hit > 0) {
      if (s.bad) { x = to[0] + side * 620 * outExpo(hit / 1.3); y = to[1] - 190 * Math.sin(clamp(hit / 1.1) * Math.PI * 0.62); a = 1 - clamp((hit - 0.7) / 0.3); }
      else if (s.again) { x = to[0] + side * 86 * outExpo(hit / 0.8); y = to[1] + (430 - to[1]) * ease(hit / 0.35) - Math.abs(Math.sin(clamp((hit - 0.35) / 0.4) * Math.PI)) * 24; a = 1 - clamp((hit - 1.5) / 0.4); }
      else if (hit > 0.35) { const w = ease((hit - 0.35) / 0.5), n = GOOD.findIndex((g) => g.at === s.at); x = to[0] + ((n - (GOOD.length - 1) / 2) * 42 - to[0]) * w; y = to[1] + (62 - to[1]) * w; sc = 0.9 - 0.45 * w; a = 1 - clamp((hit - 0.8) / 0.1); if (hit > 0.8) slots[s.at].setAttribute('data-in', ''); }

    }
    Object.entries(pucks).forEach(([id, n]) => { const on = id === s.at && !STILL; n.style.opacity = on ? a : 0; if (on) n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${sc.toFixed(2)}) rotate(${(u * 260 * (hit > 0 && !s.bad ? 0 : 1)).toFixed(0)}deg)`; });
    const reach = STILL ? 0 : ease((k - 0.45) / 0.5) * (1 - ease((hit - 0.45) / 0.5)), aim = side * reach * 34; lean += (aim - lean) * clamp(dt * 16);
    me.style.transform = `translate(${(lean + Math.sin(t * 2.1) * 5 * (1 - reach)).toFixed(1)}px, ${(reach * 6 + Math.abs(Math.sin(t * 4.2)) * -3).toFixed(1)}px) rotate(${(lean * 0.16).toFixed(1)}deg)`;
    glove.style.transform = low ? '' : `translate(${(reach * -14).toFixed(1)}px, ${(reach * -24).toFixed(1)}px) rotate(${(reach * -26).toFixed(1)}deg)`; stick.style.transform = low ? `rotate(${(reach * 10).toFixed(1)}deg) translate(0, ${(reach * -6).toFixed(1)}px)` : '';
    const e = clamp((x - lean) / 300, -1, 1); pupils.style.transform = `translate(${(e * 3.2).toFixed(1)}px, ${(y > 260 ? 2 : 0)}px)`; head.style.transform = `rotate(${(e * 7).toFixed(1)}deg)`;
    const says = hit > 0.05 && hit < 1.9 ? (s.bad ? 'No valid signature' : s.again ? 'Have it already' : '') : ''; note.toggleAttribute('data-on', !!says && !STILL); if (says) { set(note, says); note.style.transform = `translate(${side * (innerWidth < 820 ? 150 : 270)}px, 150px) translate(-50%, 0)`; }
    el.toggleAttribute('data-cheer', hit > 0 && hit < 1.2 && !s.bad && !s.again && !STILL);
  } });
  buttons.forEach((b, n) => { b.onclick = () => { const k = PRESS[n][1], got = slots[SHOTS[k].at]; got?.removeAttribute('data-in'); shoot(k, true); if (STILL) got?.setAttribute('data-in', ''); }; });
}
