// A masked ball, and every guest is something your app wrote down. Errors, routes and times dance with their faces bare. A password, a
// token or a cookie gets a mask at the top of the stairs, before anybody can read it. Send one in yourself.
import { PEOPLE, person, somebody } from '../teams/people.js';
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { keys, line, teller } from './parts.js';

/** What comes down the stairs: how it was written, what it is on the cloak, and whether it is a secret. */
const GUESTS = [
  { text: 'password=…', short: '•••••', secret: true }, { text: 'TypeError', short: 'Type', secret: false },
  { text: 'Bearer eyJ…', short: '•••••', secret: true }, { text: 'POST /checkout', short: 'POST', secret: false }, { text: 'cookie: sid=…', short: '•••••', secret: true },
];
const say = (g) => (g.secret ? `<b>${g.text}</b> is kept as <code>[REDACTED]</code>. You still see where it was.` : `<b>${g.text}</b> comes in as it is. You’ll want to read that one.`);
const DANCE = ['500', '•••••', 'GET', 'v1.42', '388 ms', '•••••', 'warn', '11:02', '•••••', 'POST', '200', 'info', '•••••', '96 ms', 'error', '•••••', '/login', 'v1.41', '25 ×', '•••••'];
const CLOAK = ['#a23b52', '#d29a3c', '#3f7f86', '#7056a8', '#c4684a', '#4d8a62', '#b9527f', '#4a68a8'];
const MASK = '<g class="tl-bl__m"><path d="M36 44c-6-14-4-26-14-34 14 0 24 12 26 28z" fill="#e25a7a"/><path d="M31 46c8-7 20-7 29 1 9-8 21-8 29-1 1 14-9 22-17 20-5-1-9-6-12-9-3 3-7 8-12 9-8 2-18-6-17-20z" fill="#ffd35c"/><path d="M40 51c5-4 10-3 14 1-4 5-10 5-14-1zM80 51c-5-4-10-3-14 1 4 5 10 5 14-1z" fill="#33162b"/></g>';
const guest = (n, word) => { const c = CLOAK[n % CLOAK.length], who = person(n % 3 === 0 ? Object.keys(PEOPLE)[n % 8] : somebody(n + 2)).replace('<svg', '<svg width="120" height="132"'); return `<svg class="tl-bl__g" viewBox="0 0 120 236" aria-hidden="true"${word.startsWith('•') ? ' data-m' : ''}><path d="M44 230h12M66 230h12" stroke="#1d0f1c" stroke-width="9" stroke-linecap="round"/><path d="M24 118c-6 40-16 74-22 108 34 10 82 10 116 0-6-34-16-68-22-108z" fill="${c}"/><path d="M60 118v114" stroke="rgba(0,0,0,.16)" stroke-width="3"/>${who}<path d="M22 128c-4-32 10-44 38-44s42 12 38 44c-20 12-56 12-76 0z" fill="${c}"/><path d="M38 88c6 10 38 10 44 0" fill="none" stroke="#ffe3b0" stroke-width="5" stroke-linecap="round"/><g><rect x="12" y="152" width="96" height="32" rx="16" fill="rgba(24,8,22,.42)"/><text x="60" y="174" text-anchor="middle" font-size="19" font-weight="600" fill="#fff">${word}</text></g>${MASK}</svg>`; };
const lamp = (x) => `<svg class="tl-bl__c" style="left:${x}" viewBox="0 0 200 150" aria-hidden="true"><path d="M100 0v52" stroke="#e8b85a" stroke-width="3"/><path d="M30 92c10 34 130 34 140 0M56 92c6 20 82 20 88 0" fill="none" stroke="#e8b85a" stroke-width="5"/><circle cx="100" cy="58" r="9" fill="#e8b85a"/><path d="M100 60v62" stroke="#e8b85a" stroke-width="5"/>${[30, 65, 100, 135, 170].map((c, i) => `<rect x="${c - 4}" y="${i % 4 ? 72 : 70}" width="8" height="22" fill="#fff3dc"/><path d="M${c} ${50}c7 9 6 18 0 20-6-2-7-11 0-20z" fill="#ffd35c"/>`).join('')}</svg>`;
const STAIRS = '<svg class="tl-bl__s" viewBox="0 0 520 300" aria-hidden="true"><path d="M150 190V92c0-60 40-90 110-90s110 30 110 90v98z" fill="#ffd98a"/><path d="M150 190V92c0-60 40-90 110-90s110 30 110 90v98" fill="none" stroke="#e8b85a" stroke-width="9"/><path d="M132 190h256l18 27H114z" fill="#8a3f5f"/><path d="M114 217h292l22 28H92z" fill="#7a3453"/><path d="M92 245h336l26 30H66z" fill="#6b2b48"/><path d="M204 190h112l58 85H146z" fill="#c9405a"/><path d="M114 217h292M92 245h336" stroke="rgba(0,0,0,.18)" stroke-width="3"/></svg>';

export const html = `<div class="tl-bl"><div class="tl-bl__h">${lamp('12%')}${lamp('30%')}${lamp('70%')}${lamp('88%')}${STAIRS}
    ${DANCE.map((word, i) => `<i class="tl-bl__p" style="--side:${i % 4 < 2 ? -1 : 1};--n:${Math.floor(i / 4)}">${guest(i, word)}</i>`).join('')}
    <div class="tl-bl__n"><p aria-hidden="true">${GUESTS[0].text}</p>${GUESTS.map((g, i) => `<i${i ? ' hidden' : ''}>${guest(i * 3 + 1, g.short)}</i>`).join('')}</div></div>
  ${keys('Send something in', GUESTS.map((g) => g.text))}${line(say(GUESTS[0]), GUESTS.map(say))}</div>`;

const LAP = 4.1, TURN = 1.5; // seconds for one guest, and when the mask is on
export function mount(host) {
  const el = host.querySelector('.tl-bl'), hall = el.querySelector('.tl-bl__h'), crowd = [...el.querySelectorAll('.tl-bl__p')], comer = el.querySelector('.tl-bl__n'), note = comer.querySelector('p'), looks = [...comer.querySelectorAll('i')], buttons = [...el.querySelectorAll('.tl-keys button')], tell = teller(el); let one = 0, since = STILL ? 1.9 : 0, held = 0, way = 1;
  const show = (i) => { one = i; press(buttons, i); looks.forEach((l, n) => { l.hidden = n !== i; }); note.textContent = GUESTS[i].text; comer.toggleAttribute('data-secret', GUESTS[i].secret); tell(say(GUESTS[i])); };
  const scene = timeline({ el, still: 1.2, frame(t, dt) {
    const W = hall.clientWidth, small = W < 820; since += STILL ? 0 : dt;
    crowd.forEach((node, i) => {
      // Two and two they turn round each other: now one is in front, now the other.
      const pair = Math.floor(i / 2), side = pair % 2 ? 1 : -1, n = Math.floor(pair / 2), a = t * 1.5 + hash(pair, 4) * 6 + (i % 2) * Math.PI, gap = small ? 96 : clamp(W * 0.094, 116, 172), x = W / 2 + side * ((small ? 118 : 258) + n * gap) + Math.cos(a) * 31 + Math.sin(t * 0.5 + pair) * 9, deep = Math.sin(a), y = deep * 7 - (n % 2) * 20 - Math.abs(Math.sin(t * 3 + pair)) * 4, s = (small ? 0.56 : 0.74) * (1 + deep * 0.05) * (n % 2 ? 0.94 : 1);
      node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(3)}) rotate(${(Math.sin(a) * 3).toFixed(1)}deg)`; node.style.zIndex = String((n % 2 ? 1 : 3) + (deep > 0 ? 1 : 0));
    });
    if (since > LAP && !STILL) { since = 0; way = -way; if (held > 0) { held -= 1; show(one); } else show((one + 1) % GUESTS.length); }
    // In through the door, a mask for the ones that need it, down the stairs, and off into the crowd.
    const down = ease((since - 1.9) / 1), off = ease((since - 2.7) / 1.3), k = small ? 0.62 : 0.82; comer.style.transform = `translate(${(W / 2 + way * off * W * 0.62).toFixed(1)}px, ${(lerp(small ? -62 : -96, 6, down) - Math.abs(Math.sin(since * 6)) * (down > 0 && since < 4 ? 5 : 0)).toFixed(1)}px) scale(${(k * lerp(0.74, 1, down)).toFixed(3)})`; comer.style.opacity = clamp(since / 0.25) * clamp((LAP - since) / 0.3); comer.toggleAttribute('data-on', since > TURN); comer.toggleAttribute('data-off', since > 2.7);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = 1; since = STILL ? 1.9 : 0; way = -way; show(i); scene.redraw(); }; });
  show(0); scene.redraw();
}
