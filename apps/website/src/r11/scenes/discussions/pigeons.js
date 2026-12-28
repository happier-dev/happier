// A pigeon loft above the roofs. Every roof is a place where people write anyway, and each has its own carrier pigeon. It brings the
// message, somebody looks who sent it, the one who should answer comes to the window, and the pigeon flies home to the roof it came
// from. The seagull isn't on the list. Press a roof to send its pigeon.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { CAST, bubble, bubbleHTML, head } from './cast.js';

const POST = [
  { id: 'slack', name: 'Slack', where: '#releases', x: 7, h: 96, roof: '#7a3d6b', from: 'Mara', text: 'Is the retry cap still OK?', check: 'Mara is an allowed sender. Release Bot hears everything here, so it answers.', by: 'release', says: 'Yes. Staging drains in 7.9 s, and we wait for 15.' },
  { id: 'github', name: 'GitHub', where: 'PR #212', x: 21, h: 60, roof: '#3b4a5e', from: 'jules-dev', text: 'CI flaked twice on checkout.spec.ts.', check: 'jules-dev is a member of the repository. Ben follows everything and is notified.', by: 'codex', says: 'Found it. The relay restarted right in between.' },
  { id: 'telegram', name: 'Telegram', where: 'Ops on-call', x: 34, h: 116, roof: '#33749c', from: 'Omar', text: '@Claude Code is the banner timer safe on unmount?', check: 'Omar paired with a one-time code. He asks by name, so only Claude Code wakes.', by: 'claude', says: 'Yes, it’s cleared. I added a test.' },
  { id: 'discord', name: 'Discord', where: '#release-0-3', x: 68, h: 70, roof: '#4f58a8', from: 'Rin', text: '“Retrying…” for 12 s on 3G. Expected?', check: 'Rin is an allowed sender. Ana gets a notification, nobody else is woken.', by: 'claude', says: 'Expected. After 15 s it stops and says so.' },
  { id: 'email', name: 'Email', where: 'releases@acme.dev', sign: 'a mailbox', x: 81, h: 108, roof: '#a65a3a', from: 'Sam', text: 'Checkout hung for 20 s during last night’s deploy.', check: 'Signed by acme.dev (DKIM & DMARC). Antigravity follows everything and picks it up.', by: 'antigravity', says: 'That was the restart. Tonight’s deploy waits for it.' },
  { id: '', name: 'A stranger', where: 'not on the list', x: 94, h: 50, roof: '#6d6a62', from: 'Totally a pigeon', text: 'You won a croissant! Send me your password.', check: 'Not an allowed sender. The message stays outside, and nobody is woken.' },
];
const HOME = (d) => (d.by ? `The answer flies home to ${d.where}, into the same thread.` : 'Not an allowed sender. The message stays outside, and nobody is woken.');
const bird = (d) => (d.id ? `<svg viewBox="0 0 100 80" aria-hidden="true"><path d="M8 58l26-12 6 14z" fill="#66707c"/><path d="M26 56c0-20 18-28 34-26 6-14 24-14 28 0 2 24-14 38-36 38-14 0-26-4-26-12z" fill="#8f9aa8"/><path d="M60 30c6-14 24-14 28 0 1 8-2 14-6 20-8-2-18-8-22-20z" fill="#5f7f86"/><path d="M87 26l11 4-10 5z" fill="#e2a03b"/><circle cx="79" cy="27" r="3" fill="#221d1b"/><path class="dpg__w" d="M34 48c4-14 20-18 36-8-4 16-22 22-36 8z" fill="#6e7986"/><path d="M50 68v9M60 68v9" stroke="#d9673f" stroke-width="3.5" stroke-linecap="round"/><g class="dpg__m"><path d="M80 44l-14 16" stroke="#f5ead2" stroke-width="2"/><rect x="46" y="54" width="24" height="17" rx="3" fill="#f5ead2"/><path d="M46 56l12 8 12-8" fill="none" stroke="#b8433a" stroke-width="2"/></g></svg>`
  : `<svg viewBox="0 0 100 80" aria-hidden="true"><path d="M4 50l28-6 4 14z" fill="#3c4048"/><path d="M24 54c0-18 18-26 36-24 4-16 24-18 28-2 2 26-14 40-38 40-14 0-26-4-26-14z" fill="#fff"/><path d="M86 24l14 4-3 6-11 1z" fill="#f0b52e"/><circle cx="78" cy="24" r="3.2" fill="#221d1b"/><path d="M70 16l14 3" stroke="#221d1b" stroke-width="3" stroke-linecap="round"/><path class="dpg__w" d="M30 46c6-14 24-18 42-8-6 18-28 22-42 8z" fill="#b9c0c8"/><path d="M50 68v9M60 68v9" stroke="#f0b52e" stroke-width="3.5" stroke-linecap="round"/></svg>`);
const ROOM = ['claude', 'maya', 'codex', 'antigravity', 'priya', 'release'];
const roof = (d, i) => `<li style="--x:${d.x};--h:${d.h}px;--roof:${d.roof}"><button type="button" aria-pressed="${!i}" aria-label="Send a message from ${d.name}"><svg class="dpg__h" viewBox="0 0 160 200" preserveAspectRatio="xMidYMin slice" aria-hidden="true"><rect x="112" y="6" width="20" height="40" fill="#8a4b3a"/><path d="M80 0L160 62H0z" fill="var(--roof)"/><path d="M12 62h136v138H12z" fill="var(--house)"/></svg><span class="dpg__s">${d.id ? `<i>${logo(d.id)}</i>` : ''}<b>${d.name}</b><small>${d.sign || d.where}</small></span></button></li>`;
export const html = `<div class="dpg"><div class="dpg__r"><i class="dpg__c" aria-hidden="true"></i><i class="dpg__c" aria-hidden="true"></i><i class="dpg__c" aria-hidden="true"></i><svg class="dpg__b" viewBox="0 0 1600 160" preserveAspectRatio="none" aria-hidden="true"><path d="M0 90h70l40-34 40 34h90V60h60v40h80l50-40 50 40h110V40h30v60h90l44-34 44 34h120V70h70v30h70l46-38 46 38h100V56h60v44h90l40-30 40 30h70v60H0z"/></svg>
  <ul>${POST.map(roof).join('')}</ul><div class="dpg__l"><svg class="dpg__t" viewBox="0 0 320 90" aria-hidden="true"><path d="M160 4L316 86H4z" fill="#8c3b30"/><path d="M160 4L316 86h-40L148 12z" fill="#a84a3c"/></svg><div class="dpg__g">${ROOM.map((id) => `<i data-who="${id}"><svg viewBox="0 0 120 100" aria-hidden="true">${head(id, 0, CAST[id].person ? -4 : 12)}</svg></i>`).join('')}</div><p>Retry cap during deploys</p><i class="dpg__p" aria-hidden="true"></i></div>
  <div class="dpg__a" aria-hidden="true">${POST.map((d) => `<i>${bird(d)}</i>`).join('')}</div>${bubbleHTML(`${POST[0].from}, ${POST[0].name} ${POST[0].where}`, POST[0].text)}</div>
  <p class="dpg__o ed-reserve"><span aria-live="polite">${POST[0].check}</span>${reserveHTML(POST.flatMap((d) => [d.check, HOME(d)]))}</p></div>`;

const FLY = 1.15, ANSWER = 3.5, LEAVE = 6, END = 7.6;
export function mount(host) {
  const el = host.querySelector('.dpg'), room = el.querySelector('.dpg__r'), roofs = [...el.querySelectorAll('li')], keys = roofs.map((r) => r.firstElementChild), birds = [...el.querySelectorAll('.dpg__a > i')], perch = el.querySelector('.dpg__p'), panes = Object.fromEntries([...el.querySelectorAll('[data-who]')].map((p) => [p.dataset.who, p])), line = el.querySelector('.dpg__o span'), talk = bubble(room);
  let n = 0, from = 0, now = 0, held = 0, homes = [], ends = [], back = null;
  const measure = () => { const b = room.getBoundingClientRect(), at = (e, k) => { const r = e.getBoundingClientRect(); return [r.left - b.left + r.width * k, r.top - b.top]; }; homes = roofs.map((r) => at(r.querySelector('.dpg__h'), 0.36).map((v, i) => v + (i ? 17 : 0))); ends = [at(perch, 0.06), at(perch, 0.94)]; };
  const put = (i, [x, y], fly, left) => { birds[i].toggleAttribute('data-fly', fly); birds[i].style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scaleX(${left ? -1 : 1})`; };
  const between = ([x0, y0], [x1, y1], k) => { const e = ease(k); return [x0 + (x1 - x0) * e, y0 + (y1 - y0) * e - Math.sin(k * Math.PI) * 74]; };
  function show(u) {
    const d = POST[n], home = homes[n], inside = u > FLY, out = d.by ? LEAVE : ANSWER, left = home[0] > room.offsetWidth / 2, stop = ends[+left];
    birds.forEach((_, i) => { if (i !== n && i !== back?.i) put(i, homes[i], false, homes[i][0] > room.offsetWidth / 2); });
    if (u < FLY) put(n, between(home, stop, u / FLY), true, left); else if (u < out) put(n, stop, false, left); else put(n, between(stop, home, clamp((u - out) / FLY)), u < out + FLY, !left);
    if (back) { const k = (now - back.t) / 0.7; if (k >= 1) back = null; else put(back.i, between(back.at, homes[back.i], k), true, back.at[0] > homes[back.i][0]); }
    const answers = !!d.by && u > ANSWER && u < LEAVE + 0.6; Object.entries(panes).forEach(([id, p]) => { p.toggleAttribute('data-in', id === d.by && u > FLY + 0.8 && u < LEAVE + 0.6); p.toggleAttribute('data-talk', id === d.by && u > ANSWER && u < ANSWER + 1.7); }); el.toggleAttribute('data-shut', !d.by && u > FLY * 0.8 && u < ANSWER + 0.7);
    if (inside && u < (d.by ? ANSWER : ANSWER + 0.1)) talk.say(birds[n], `${d.from}, ${d.id ? `${d.name} ${d.where}` : 'from nowhere'}`, d.text, 2); else if (answers) talk.say(panes[d.by], CAST[d.by].name, d.says, -8); else talk.hide();
    set(line, u > LEAVE - 0.6 || (!d.by && u > ANSWER) ? HOME(d) : d.check); line.style.opacity = u > FLY + 0.5 ? 1 : 0;
  }
  const go = (i) => { if (i !== n && now - from < END - 0.5 && !STILL) { const m = new DOMMatrix(getComputedStyle(birds[n]).transform); back = { i: n, at: [m.e, m.f], t: now }; } n = i; from = now; keys.forEach((k, j) => k.setAttribute('aria-pressed', String(j === i))); show(STILL ? ANSWER + 0.5 : 0); };
  keys.forEach((k, i) => { k.onclick = () => { held = 3; go(i); }; });
  let W = 0;
  timeline({ el: room, still: 0, frame(t, dt) { now = t; if (room.offsetWidth !== W) { W = room.offsetWidth; measure(); } if (STILL) { show(ANSWER + 0.5); return; } const u = t - from; if (u > END) held -= dt; if (u > END && held <= 0) { go((n + 1) % POST.length); return; } show(u); } });
}
