// The app's own window for "Tell me when…", at the size the app has it. The sentence is the setting: press a word and it changes, or pull the
// limit on the chart. Under it stands how often each choice would have told you in the last twelve weeks, counted by the same rule (count.js).
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { BELL, look, times } from './count.js';

/** Twelve weeks of three numbers of one small shop: what they are called in the sentence, and where the limit starts. */
export const NUMBERS = [
  { name: 'people sign up', chip: 'sign-ups', more: false, limit: 25, top: 50, v: [34, 31, 36, 29, 33, 24, 35, 32, 38, 30, 22, 19] },
  { name: 'people buy something', chip: 'orders', more: false, limit: 50, top: 80, v: [61, 58, 64, 55, 60, 47, 63, 59, 66, 48, 44, 57] },
  { name: 'people want a refund', chip: 'refunds', more: true, limit: 5, top: 10, v: [2, 1, 3, 2, 2, 6, 1, 2, 3, 7, 8, 4] },
];
const ROWS = ['At once', '2 weeks in a row', '3 weeks in a row'], WEEKS = ['5 Oct', '26 Oct', '16 Nov', '7 Dec'];
const X0 = 34, X1 = 452, Y0 = 12, Y1 = 132, W = 512, at = (n, i, v) => [X0 + (i / 11) * (X1 - X0), Y1 - (v / n.top) * (Y1 - Y0)];
const wouldHave = (n, limit, row) => { const k = look(n.v, limit, { row, more: n.more }).tells.length; return k ? `It would have told you <b>${times(k)}</b> in the last twelve weeks.` : 'It <b>wouldn’t have told you anything</b> in the last twelve weeks.'; };
function chart(n, limit, row) {
  const y = at(n, 0, limit)[1], { tells, past } = look(n.v, limit, { row, more: n.more }), pts = n.v.map((v, i) => at(n, i, v).map((z) => z.toFixed(1)).join(' ')).join('L');
  return `<rect x="${X0}" y="${n.more ? Y0 : y}" width="${X1 - X0 + 14}" height="${Math.max(0, n.more ? y - Y0 : Y1 - y)}" class="st-band"/>${[0, 0.5, 1].map((k) => `<path d="M${X0} ${Y1 - k * (Y1 - Y0)}h${X1 - X0 + 14}" class="st-grid"/><text x="${X0 - 8}" y="${Y1 - k * (Y1 - Y0) + 4}" text-anchor="end">${n.top * k}</text>`).join('')}${WEEKS.map((d, i) => `<text x="${at(n, i * 3, 0)[0]}" y="${Y1 + 20}" text-anchor="middle">${d}</text>`).join('')}
    <path d="M${X0} ${y}H${X1 + 14}" class="st-limit"/><path d="M${pts}" class="st-line"/>${past.filter((i) => !tells.includes(i)).map((i) => { const [x, z] = at(n, i, n.v[i]); return `<circle cx="${x}" cy="${z}" r="4.500" class="st-past"/>`; }).join('')}${tells.map((i) => { const [x, z] = at(n, i, n.v[i]); return `<circle cx="${x}" cy="${z}" r="7" class="st-told"/>`; }).join('')}`;
}
const tiles = (n, limit, row) => ROWS.map((r, i) => `<button type="button" aria-pressed="${i + 1 === row}"><b>${r}</b><span>${times(look(n.v, limit, { row: i + 1, more: n.more }).tells.length)}</span></button>`).join('');
const N = NUMBERS[0];

export const html = `<div class="st"><div class="aui st__w"><i class="st__dots" aria-hidden="true"></i>
  <p class="st__t">Tell me when <button type="button" class="st__dir" data-dir><span>fewer than</span>${icon('chevD', 14)}</button> <span class="st__n"><button type="button" data-less aria-label="Lower the limit">−</button><output>${N.limit}</output><button type="button" data-raise aria-label="Raise the limit">+</button></span> <button type="button" class="st__what" data-what aria-haspopup="true" aria-expanded="false">${N.name}</button> in a week</p>
  <ul class="aui-pop st__pop" hidden>${NUMBERS.map((n, i) => `<li><button type="button" data-n="${i}"><span>${n.name[0].toUpperCase()}${n.name.slice(1)}</span><small>${n.v.at(-1)} last week</small></button></li>`).join('')}</ul>
  <div class="st__c"><svg viewBox="0 0 ${W} 158" role="img" aria-label="Twelve weeks with the limit across them">${chart(N, N.limit, 2)}</svg><button type="button" class="st__h" role="slider" aria-label="Limit" aria-orientation="vertical" aria-valuemin="0" aria-valuemax="${N.top}" aria-valuenow="${N.limit}"><span>${N.limit}</span><i></i></button></div>
  <p class="st__l">For how long</p><div class="st__r" role="group" aria-label="For how long">${tiles(N, N.limit, 2)}</div><p class="st__s" aria-live="polite">${wouldHave(N, N.limit, 2)}</p>
  <div class="st__f"><p>${BELL}<span>On your phone and in your Inbox</span></p><button type="button" class="st__go">Start checking</button></div>
  <i class="st__p" aria-hidden="true"><svg width="24" height="26" viewBox="0 0 18 20"><path d="M2 1.600 15.600 9.300 9.400 10.900 6.300 16.600z" fill="#fff" stroke="#000" stroke-width="1.200" stroke-linejoin="round"/></svg></i></div></div>`;

export function mount(host) {
  const el = host.querySelector('.st'), q = (s) => el.querySelector(s), win = q('.st__w'), svg = q('.st__c svg'), handle = q('.st__h'), pop = q('.st__pop'), what = q('[data-what]'), dir = q('[data-dir] span'), rows = q('.st__r'), says = q('.st__s'), go = q('.st__go'), foot = q('.st__f p span'), pointer = q('.st__p');
  let n = { ...N }, limit = n.limit, row = 2, mine = false, on = false, drawn = '';
  const draw = () => {
    const key = [n.name, n.more, limit, row].join(); if (key === drawn) return; drawn = key;
    svg.innerHTML = chart(n, limit, row); handle.style.top = `${((at(n, 0, limit)[1] / 158) * 100).toFixed(2)}%`; handle.querySelector('span').textContent = q('.st__n output').textContent = limit; handle.setAttribute('aria-valuenow', limit); handle.setAttribute('aria-valuemax', n.top); dir.textContent = n.more ? 'more than' : 'fewer than'; what.textContent = n.name; says.innerHTML = wouldHave(n, limit, row);
    [...rows.children].forEach((b, i) => { b.setAttribute('aria-pressed', String(i + 1 === row)); b.querySelector('span').textContent = times(look(n.v, limit, { row: i + 1, more: n.more }).tells.length); });
  };
  const take = () => { mine = true; pointer.removeAttribute('data-on'); pointer.removeAttribute('data-press'); }, to = (v) => { limit = clamp(Math.round(v), 0, n.top); draw(); }, open = (v) => { pop.hidden = !v; what.setAttribute('aria-expanded', String(v)); };
  win.addEventListener('pointerdown', take); win.addEventListener('keydown', take);
  q('[data-less]').onclick = () => to(limit - 1); q('[data-raise]').onclick = () => to(limit + 1); q('[data-dir]').onclick = () => { n.more = !n.more; draw(); }; what.onclick = () => open(pop.hidden);
  pop.querySelectorAll('button').forEach((b) => { b.onclick = () => { n = { ...NUMBERS[+b.dataset.n] }; limit = n.limit; open(false); draw(); what.focus({ preventScroll: true }); }; });
  win.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { open(false); what.focus(); } });
  [...rows.children].forEach((b, i) => { b.onclick = () => { row = i + 1; draw(); }; });
  handle.onkeydown = (e) => { const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); to(limit + d); } };
  const drag = (e) => { const r = svg.getBoundingClientRect(); to(((Y1 - ((e.clientY - r.top) / r.height) * 158) / (Y1 - Y0)) * n.top); };
  handle.onpointerdown = (e) => { handle.setPointerCapture(e.pointerId); handle.onpointermove = drag; }; handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = null; };
  go.onclick = () => { on = !on; win.toggleAttribute('data-checking', on); go.textContent = on ? 'Stop checking' : 'Start checking'; foot.textContent = on ? 'All quiet. It looks again on Monday at 08:00' : 'On your phone and in your Inbox'; };
  draw();
  const place = (node, dx = 0.5, dy = 0.6) => { const a = node.getBoundingClientRect(), b = win.getBoundingClientRect(); return [a.left - b.left + a.width * dx, a.top - b.top + a.height * dy]; };
  // Until somebody touches it, a pointer shows what can be done: it pulls the limit up and hears about it too often, pulls it back, and asks for two in a row.
  timeline({ el, still: 0, len: 8.5, frame(at) {
    if (mine || STILL) return; const t = at + 0.5; const [hx, hy] = place(handle), up = ease((t - 0.7) / 0.9) - ease((t - 3.2) / 0.8), value = Math.round(N.limit + 7 * up); if (value !== limit) to(value);
    const k = ease((t - 4.3) / 0.7) - ease((t - 8.2) / 0.6), [tx, ty] = place(rows.children[1], 0.5, 0.6), want = t < 5.15 ? 1 : 2; pointer.toggleAttribute('data-on', t > 0.15);
    pointer.style.transform = `translate(${(hx + (tx - hx) * k).toFixed(1)}px, ${(hy + (ty - hy) * k).toFixed(1)}px)`; pointer.toggleAttribute('data-press', (t > 0.6 && t < 4) || (t > 5.05 && t < 5.25)); if (row !== want) { row = want; draw(); }
  } });
}
