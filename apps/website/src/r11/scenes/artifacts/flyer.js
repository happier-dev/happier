// A flyer on a lamp post, and everybody who walks by may take a strip with the address: no account, no key. There are ten strips, so ten
// people can open the link. One of them has a question and leaves it at the flyer; the answer hangs there too. Take the flyer down, and
// the address leads nowhere.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, set, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';

const TEN = 10, ORDER = [4, 7, 1, 8, 3, 0, 6, 9, 2, 5], LINK = 'happier.dev/a/7f3kq2', FIRST = 0.9, GAP = 1.9, WITH_DOG = 2;
const DOG = '<svg class="fy__dog" viewBox="0 0 120 90" aria-hidden="true"><path d="M96 34q20-14 14-28" fill="none" stroke="#a5662f" stroke-width="8" stroke-linecap="round"/><path d="M34 30h52c14 0 16 12 14 24v32H88V64H52v22H40V58c-8-2-10-14-6-28z" fill="#c17d3f"/><path d="M14 18c0-10 34-12 36 4l2 14c-4 14-22 14-32 8-8-1-14-3-14-8 0-4 4-6 8-8z" fill="#d59150"/><path d="M38 10c8-4 18 6 14 24-8 0-14-8-14-24z" fill="#7d4a20"/><circle cx="25" cy="22" r="3" fill="#221d1b"/><circle cx="7" cy="32" r="4.4" fill="#221d1b"/><path d="M36 44h18" stroke="#d7573f" stroke-width="6"/></svg>';
const says = (n) => (n >= TEN ? 'Opened 10 of 10 times. The link has closed by itself.' : `Opened ${n} of 10 times.`), OFF = 'Taken down. The address leads nowhere, for everybody.', TURN = ['Turn the link off', 'Put a new one up'];
const strip = (i) => `<i${ORDER.indexOf(i) < 3 ? ' data-gone' : ''}>${LINK}</i>`;

export const html = `<div class="fy"><div class="fy__s"><i class="fy__g"></i><svg class="fy__o" viewBox="0 0 120 560" aria-hidden="true"><path d="M52 60h16v500H52z" fill="#1f2430"/><path d="M40 540h40v20H40z" fill="#161a24"/><path d="M30 20h60l-10 44H40z" fill="#ffdf9a"/><path d="M24 20h72L78 4H42z" fill="#1f2430"/><path d="M38 64h44v8H38z" fill="#1f2430"/></svg>
    <ul aria-hidden="true">${Array.from({ length: 6 }, (_, i) => `<li>${person(i === WITH_DOG ? 'sam' : somebody([4, 11, 0, 17, 22, 9][i]), { full: true })}${i === WITH_DOG ? DOG : ''}<i></i></li>`).join('')}</ul>
    <div class="fy__p"><div><b>Opening party</b><p>Saturday, 10 to 4<br>4 Mill Street, next to the bridge</p><svg viewBox="0 0 160 74" aria-hidden="true"><path d="M8 66C-2 40 18 14 80 14s82 26 72 52z" fill="#c9792e"/><path d="M42 26l-10 24M66 20l-7 26M92 20l-5 26M118 26l-7 24" stroke="#f7dba4" stroke-width="7" stroke-linecap="round"/></svg></div><span aria-hidden="true">${Array.from({ length: TEN }, (_, i) => strip(i)).join('')}</span></div>
    <p class="fy__q" data-on><b>Sam, a guest</b>Can I bring my dog?</p><p class="fy__a" data-on><b>Maya</b>Yes, if he likes bread.</p></div>
  <div class="fy__k"><button type="button" data-take>Take a strip</button><button type="button" data-off><span class="ed-reserve"><span>${TURN[0]}</span>${reserveHTML(TURN)}</span></button></div>
  <p class="fy__t ed-reserve"><span aria-live="polite">${says(3)}</span>${reserveHTML([says(TEN), OFF])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.fy'), sheet = el.querySelector('.fy__p'), strips = [...el.querySelectorAll('.fy__p > span i')], walkers = [...el.querySelectorAll('li')], ask = el.querySelector('.fy__q'), reply = el.querySelector('.fy__a'), take = el.querySelector('[data-take]'), off = el.querySelector('[data-off]'), offText = off.querySelector('.ed-reserve > span'), text = el.querySelector('.fy__t span');
  let gone = 3, up = true, torn = 0, born = 0, W = 0, closed = Infinity, now = 0;
  const show = () => { strips.forEach((s, i) => s.toggleAttribute('data-gone', ORDER.indexOf(i) < gone)); sheet.toggleAttribute('data-down', !up); el.toggleAttribute('data-closed', !up || gone >= TEN); set(text, up ? says(gone) : OFF); set(offText, TURN[up && gone < TEN ? 0 : 1]); take.disabled = !up || gone >= TEN; };
  const tear = () => { if (!up || gone >= TEN) return false; gone += 1; if (gone >= TEN) closed = now; show(); return true; };
  const talk = (a, b) => { ask.toggleAttribute('data-on', a); reply.toggleAttribute('data-on', b); };
  const fresh = () => { gone = 0; up = true; closed = Infinity; torn = 0; born = now + 0.6 - FIRST; talk(false, false); show(); };
  take.onclick = () => tear(); off.onclick = () => { if (up && gone < TEN) { up = false; closed = Infinity; talk(false, false); } else if (STILL) { gone = 0; up = true; } else fresh(); show(); };
  if (!STILL) { gone = 0; talk(false, false); } show();
  timeline({ el, frame(t) {
    now = t; W = el.clientWidth; const far = W / 2 + 160, u = t - born;
    if (STILL) { walkers.forEach((li, i) => { li.style.transform = `translateX(${[[-420], [430], [170], [-190], [640], [-660]][i][0]}px)`; li.toggleAttribute('data-has', i % 2 === 0); }); return; }
    // Visitor number k reaches the post at FIRST + k * GAP, stops, takes one and goes on to the other side.
    walkers.forEach((li, i) => {
      const at = FIRST + i * GAP, lap = walkers.length * GAP, n = Math.max(0, Math.round((u - at) / lap)), mine = at + n * lap, d = u - mine, k = i + n * walkers.length, side = k % 2 ? 1 : -1, stay = i === WITH_DOG ? 2.2 : 0.7, near = 178, walk = 3.4;
      const x = d < 0 ? side * (near + (far - near) * clamp(-d / walk)) : d < stay ? side * near : side * near - side * (near + far) * clamp((d - stay) / (walk * 1.5)), moving = d < 0 || d > stay;
      if (d > 0.25 && k >= torn && up) { torn = k + 1; if (tear()) li.setAttribute('data-has', ''); } if (d < -walk + 0.1 || clamp((d - stay) / (walk * 1.5)) >= 1) li.removeAttribute('data-has');
      if (i === WITH_DOG && n === 0 && up) { if (d > 0.5) ask.setAttribute('data-on', ''); if (d > 1.9) reply.setAttribute('data-on', ''); }
      li.toggleAttribute('data-left', moving ? side > 0 : side < 0); li.style.transform = `translate(${x.toFixed(1)}px, ${(moving ? -Math.abs(Math.sin(u * 7 + i)) * 5 : 0).toFixed(1)}px)`; li.style.zIndex = Math.abs(x) < near ? 1 : 3;
    });
    if (now - closed > 4.5) fresh();
  } });
}
