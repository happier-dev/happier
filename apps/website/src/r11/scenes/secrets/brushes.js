// The bathroom shelf: a toothbrush for every device that is signed in. Then there is one too many. Your phone has told you already, and one
// press on it throws it out. Press any other, and that device is signed out too.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { attr, tell } from './parts.js';

/** What the app's own Devices list says: name, how it signed in, last seen. The first is this device. */
const OURS = [
  { name: 'MacBook Pro', how: 'This device · password', seen: 'Just now', hue: '#3f8fd6', cup: '#f6c9b8' }, { name: 'Pixel 9', how: 'Approved with a QR code', seen: '2 h ago', hue: '#48b58a', cup: '#ffffff' }, { name: 'build-box', how: 'Terminal pairing', seen: 'Yesterday', hue: '#f0b43c', cup: '#cfe0ee' },
];
const ODD = { name: 'Linux terminal', how: 'New sign-in', seen: '09:41', hue: '#8a5fc0', cup: '#ffffff' };
const SAYS = { calm: '<b>Every device that is signed in,</b> and when it was last seen.', odd: '<b>A new sign-in.</b> It is in your Inbox and on your phone, with a Sign out button.', gone: '<b>Signed out.</b> Its next request is refused.' };
/** Seconds: it walks in, it stands there, and out it goes. */
const T = { come: 0.9, there: 1.7, throw: 4.2, gone: 4.9, end: 8 };
const brush = (hue, worn) => `<svg class="br__b" viewBox="0 0 40 190" aria-hidden="true"><path d="M14 58c0-14 12-14 12 0l2 116a8 8 0 0 1-16 0z" fill="${hue}"/><path d="M17 74l1 84" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".5"/><rect x="11" y="6" width="17" height="52" rx="8" fill="${hue}"/><path d="M4 12h9v38H4${worn ? 'l-8 4 5-12-7-6 7-7-6-9z' : 'z'}" fill="#fff"/><path d="M4 22h9M4 31h9M4 40h9" stroke="${hue}" stroke-width="2" opacity=".6"/></svg>`;
const cup = (d, i) => `<li${i < 0 ? ' class="br__x"' : ''}><button type="button" aria-label="Sign out ${d.name}"><span class="br__c">${brush(d.hue, i < 0)}<svg class="br__g" viewBox="0 0 110 104" aria-hidden="true"><path d="M8 4h94l-9 90c-1 6-4 8-10 8H27c-6 0-9-2-10-8z" fill="${d.cup}"/><path d="M8 4h94l-1 11H9z" fill="#000" opacity=".07"/><path d="M22 24l5 62" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".6"/></svg></span><b>${d.name}</b><small>${d.how}</small><small class="ed-reserve"><span>${d.seen}</span>${reserveHTML([d.seen, 'Signed out'])}</small></button></li>`;

export const html = `<div class="br" data-s="odd"><i class="br__m" aria-hidden="true"></i><ul>${OURS.map(cup).join('')}${cup(ODD, -1)}</ul>
  <i class="br__d" aria-hidden="true"><svg viewBox="0 0 120 150"><path d="M14 34h92l-9 104c-1 7-5 10-12 10H35c-7 0-11-3-12-10z" fill="#8fa9b8"/><path d="M36 48l5 86M60 48v86M84 48l-5 86" stroke="#7a95a5" stroke-width="5" stroke-linecap="round"/><g class="br__lid"><rect x="6" y="20" width="108" height="16" rx="8" fill="#b3c8d3"/><rect x="46" y="10" width="28" height="12" rx="6" fill="#b3c8d3"/></g></svg></i>
  <div class="br__n"><i class="os-app" aria-hidden="true"></i><p><b>New sign-in</b><span>Linux terminal signed in · 09:41</span></p><button type="button">Sign out</button></div></div>
  <div class="sx-f"><p class="ed-reserve"><span aria-live="polite">${SAYS.odd}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.br'), cups = [...el.querySelectorAll('li')], odd = cups.at(-1), sticks = cups.map((li) => li.querySelector('.br__b')), words = cups.map((li) => li.querySelector('small span')), seen = [...OURS, ODD].map((d) => d.seen), bin = el.querySelector('.br__d'), lid = el.querySelector('.br__lid'), says = host.querySelector('.sx-f p span'), last = cups.length - 1;
  let start = 0, now = 0; const thrown = cups.map(() => -1);
  const out = (i) => { if (STILL) { cups[i].setAttribute('data-out', ''); set(words[i], 'Signed out'); tell(says, SAYS.gone); if (i === last) attr(el, 'data-s', 'gone'); return; } if (i === last) { if (now - start < T.throw) start = now - T.throw; } else if (thrown[i] < 0) thrown[i] = now; };
  cups.forEach((li, i) => { li.firstElementChild.onclick = () => out(i); }); el.querySelector('.br__n button').onclick = () => out(last);
  if (STILL) return;
  timeline({ el, frame(t) {
    now = t; let u = t - start; if (u > T.end) { start = t; u = 0; thrown.fill(-1); } thrown[last] = u >= T.throw ? start + T.throw : -1;
    const state = u < T.come ? 'calm' : u < T.throw ? 'odd' : 'gone', newest = Math.max(...thrown); attr(el, 'data-s', state); tell(says, newest >= 0 && t - newest < 3 ? SAYS.gone : state === 'odd' ? SAYS.odd : SAYS.calm);
    const o = bin.getBoundingClientRect(); let open = 0;
    cups.forEach((li, i) => {
      const k = thrown[i] < 0 ? 0 : clamp((t - thrown[i]) / 0.62), come = i === last ? ease((u - T.come + 0.35) / 0.5) : 1; li.toggleAttribute('data-out', k > 0.2); set(words[i], k > 0.2 ? 'Signed out' : seen[i]); li.style.opacity = i === last ? come * (1 - ease((u - T.gone - 1.4) / 0.4)) : 1; li.style.transform = i === last ? `translateY(${((1 - come) * 26).toFixed(1)}px)` : '';
      if (k > 0 && k < 1) { const r = li.querySelector('.br__g').getBoundingClientRect(), dx = o.width ? o.left + o.width / 2 - r.left - r.width / 2 : innerWidth - r.left + 40, dy = o.width ? o.top - r.top + 60 : 40; sticks[i].style.transform = `translate(${(dx * k).toFixed(1)}px, ${(dy * k - Math.sin(k * Math.PI) * 170).toFixed(1)}px) rotate(${(k * 400).toFixed(0)}deg)`; open = 1; } else sticks[i].style.transform = `rotate(${(i % 2 ? 9 : -9) + (i === last && state === 'odd' ? Math.sin(t * 9) * 5 : 0)}deg)`;
      sticks[i].style.visibility = k >= 1 ? 'hidden' : '';
    });
    lid.style.transform = `rotate(${open ? -32 : 0}deg)`;
  } });
}
