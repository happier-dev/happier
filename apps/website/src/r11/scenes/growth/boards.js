// Before there were posts there were people with a board on their back. Here stand eight of them, one for each network, each dressed for his own
// crowd and with the news in his own words. They wait at the approval card in the middle. You read a board, change a word, say yes, and off
// they go, shouting.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { cursor } from '../markup.js';
import { icon } from '../../engines/aui.js';
import { NORTH, glyph, net, reserveHTML, stands } from './parts.js';

/** What each network gets. The limits are the plugin's own; `max` 0 has none. */
const POSTS = [
  { id: 'mastodon', name: 'Mastodon', at: '@northwind@coffee.town', max: 500, c: '#5557e8', board: ['Skip any', 'week.'], rule: 'Mastodon: 500 characters on most servers, and pictures if you have them.', parts: ['Our coffee subscriptions got simpler. Pick a roast and a size, choose every one, two or four weeks, and skip whenever you like. Roasted on Monday, no tracking in the parcel.'], who: { hair: 'short', tint: 2, skin: 0, cloth: '#7a6fb5', extra: 'beard' }, hat: 'wool' },
  { id: 'instagram', name: 'Instagram', at: '@northwindcoffee', max: 2200, c: '#c72260', board: [], rule: 'Instagram: no picture, no post. The alt text goes along with it.', parts: ['Three bags, one parcel, every other Thursday. ☕'], pic: true, who: { hair: 'long', tint: 3, skin: 1, cloth: '#d86a8f' }, hat: 'shades' },
  { id: 'linkedin', name: 'LinkedIn', at: 'Northwind Coffee', max: 3000, c: '#0a66c2', board: ['What we', 'learned.'], rule: 'LinkedIn: room for 3,000 characters, so it tells how you got there.', parts: ['We asked 200 subscribers why they leave. It was rarely the coffee. It was the parcel that came while they were on holiday. So you can skip or pause any delivery from your account.'], who: { hair: 'swoop', tint: 1, skin: 4, cloth: '#2c3242', extra: 'glasses' }, hat: 'bowler' },
  { id: 'x', name: 'X', at: '@northwindcoffee', max: 280, c: '#111', board: ['Subscriptions', 'got simpler.'], rule: 'X: 280 characters a post, up to 4 images. So it became a thread of&nbsp;two.', parts: ['Subscriptions got simpler. Pick a roast and a size, choose every one, two or four weeks, and skip or pause any delivery from your account.', 'Every bag is roasted on Monday and at your door by Thursday. Start yours: northwind.coffee/subscriptions'], pic: true, who: { hair: 'short', tint: 0, skin: 2, cloth: '#3a3632' }, hat: 'cap' },
  { id: 'bluesky', name: 'Bluesky', at: '@northwind.coffee', max: 300, c: '#0b66c7', board: ['Coffee when', 'you’re home.'], rule: 'Bluesky: 300 characters. Short, and it links the page.', parts: ['Your coffee can now skip a week when you do. Subscriptions got simpler: northwind.coffee/subscriptions'], who: { hair: 'curls', tint: 4, skin: 0, cloth: '#4f9bd6' }, hat: 'wings' },
  { id: 'devto', name: 'DEV', at: 'Northwind Engineering', max: 0, c: '#26272b', board: ['How we built', '“skip”.'], rule: 'DEV: an article with a title of its own, and no limit.', parts: ['How we built “skip a week” without touching the billing dates. A calendar, one exception table, and the edge case that cost us a weekend.'], who: { hair: 'bob', tint: 1, skin: 5, cloth: '#5b6b7d', extra: 'phones' } },
  { id: 'facebook', name: 'Facebook Pages', at: 'Northwind Coffee', max: 63206, c: '#1464d0', board: ['On holiday?', 'Skip a week.'], rule: 'Facebook Pages: the whole story, for people who follow the Page.', parts: ['Going on holiday? Your coffee can wait. Open your account, press Skip, and the next parcel comes when you’re back.'], who: { hair: 'bun', tint: 5, skin: 0, cloth: '#c9764f', extra: 'glasses' }, hat: 'flower' },
  { id: 'threads', name: 'Threads', at: '@northwindcoffee', max: 500, c: '#101010', board: ['Which week', 'do you skip?'], rule: 'Threads: 500 characters, and it starts a conversation.', parts: ['We made skipping a week one press. So which week do you skip, and who drinks your coffee while you’re gone?'], who: { hair: 'long', tint: 0, skin: 3, cloth: '#8b8175' }, hat: 'beanie' },
];
const FIRST = 3, HATS = {
  wool: '<path d="M33 40c-3-34 57-34 54 0z" fill="#8d7ad6"/><circle cx="60" cy="12" r="8" fill="#e8e2ff"/>', bowler: '<path d="M37 36c-2-34 48-34 46 0z" fill="#23262f"/><rect x="26" y="33" width="68" height="7" rx="3.500" fill="#23262f"/>',
  cap: '<path d="M36 42c-3-32 51-32 48 0z" fill="#c94f3d"/><path d="M60 38h42q-4 8-42 6z" fill="#a83c2c"/>', shades: '<g fill="#201d1a"><rect x="41" y="46" width="17" height="12" rx="5"/><rect x="62" y="46" width="17" height="12" rx="5"/><path d="M56 48h8v3h-8z"/></g>',
  wings: '<g fill="#bfe0ff"><path d="M60 22C48 2 30 4 32 16c2 10 18 10 28 6zM60 22C72 2 90 4 88 16c-2 10-18 10-28 6z"/></g>', flower: '<g transform="translate(84 32)"><g fill="#fff">' + [0, 72, 144, 216, 288].map((r) => `<circle cy="-7" r="5.500" transform="rotate(${r})"/>`).join('') + '</g><circle r="4" fill="#f2c14e"/></g>', beanie: '<path d="M35 43c-3-34 53-34 50 0z" fill="#4f9b74"/><rect x="32" y="37" width="56" height="10" rx="5" fill="#3c7d5c"/>',
};
const BAGS = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})">${[[-26, '#c94f3d'], [0, '#f2c14e'], [26, '#4f9b74']].map(([dx, c]) => `<path d="M${dx - 11} 16v-26l5-6h12l5 6v26z" fill="${c}"/><path d="M${dx - 7}-4h14v10h-14z" fill="#fff8e8"/>`).join('')}</g>`;
const walker = (p, i) => `<button type="button" class="gbo__w" aria-pressed="${i === FIRST}" aria-label="${p.name}" style="--c:${p.c};--i:${i}"><svg viewBox="0 0 150 250" aria-hidden="true"><g class="who">${stands(p.who, 75, 244, 226).replace(/(<g class="pp__e">)/, `$1`)}${p.hat ? `<g transform="translate(18.500 18) scale(.942)">${HATS[p.hat]}</g>` : ''}</g>
    <path d="M44 96l-6 14M106 96l6 14" stroke="#7a563a" stroke-width="7"/><path d="M16 104h118v104H16z" fill="var(--c)" stroke="#7a563a" stroke-width="6" stroke-linejoin="round"/><svg x="62" y="112" width="26" height="26" viewBox="0 0 26 26" color="#fff">${glyph(p.id).replace('<svg ', '<svg width="26" height="26" ')}</svg>${p.pic && !p.board.length ? BAGS(75, 174, 1.35) : p.board.map((b, n) => `<text x="75" y="${163 + n * 20}" text-anchor="middle">${b}</text>`).join('')}
    <g class="horn"><path d="M92 74l42-20v42l-42-12z" fill="#e8c878"/><path d="M86 72h10v14H86z" fill="#b98f3f"/><path d="M142 60q8 16 0 32M150 52q14 24 0 48" fill="none" stroke="var(--fg-2)" stroke-width="4" stroke-linecap="round"/></g></svg></button>`;
const ring = (n, max) => { const c = 2 * Math.PI * 6.5; return `<svg class="gr-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.500"/><circle class="gr-ring__v" cx="8" cy="8" r="6.500" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - Math.min(1, n / max))).toFixed(2)}"/></svg>`; };
const counted = (n, max) => (max ? `${ring(n, max)}${n.toLocaleString('en-US')}/${max.toLocaleString('en-US')}` : 'No limit');
const version = (p, i) => `<div class="gbo__v"${i === FIRST ? ' data-on' : ''} data-max="${p.max}">${p.parts.map((text, n) => `<div class="gbo__t" data-part><span class="gbo__av"><svg viewBox="-12 -12 24 24">${NORTH(0, 0, 1.1)}</svg></span><div><p class="gbo__m"><b>${p.id === 'devto' ? 'Article' : 'Northwind'}</b><small>${p.at}</small><span data-count>${counted([...text].length, p.max)}</span></p><p class="gbo__x" data-text spellcheck="false">${text}</p>${p.pic && !n ? `<p class="gbo__i"><svg viewBox="0 0 150 60" aria-hidden="true"><path d="M0 0h150v60H0z" fill="#a9d8c9"/>${BAGS(75, 34, 1.3)}</svg><small><em>ALT</em>Three Northwind bags with the new subscription sizes</small></p>` : ''}</div></div>`).join('')}</div>`;

export const html = `<div class="gbo" data-state="ask"><div class="gbo__s">${POSTS.map(walker).join('')}
    <div class="gbo__c aui"><p class="gbo__h">${icon('shield', 18)}<span><b>Publish these posts?</b><small data-net>${net('x')}<i>X · 2-part thread</i></small></span></p><div class="gbo__vs">${POSTS.map(version).join('')}</div>
      <div class="gbo__f"><p class="gbo__ask"><button type="button" data-edit aria-pressed="false">Edit</button><button type="button" class="go" data-yes>Approve 8 posts</button></p><p class="gbo__done" aria-live="polite"><span><b>Approved at 10:14</b><small>Sent from the text you approved</small></span><button type="button" data-again>Show again</button></p></div><i class="gbo__p" aria-hidden="true">${cursor('claude')}</i></div></div>
  <p class="g-told ed-reserve"><span aria-live="polite">${POSTS[FIRST].rule}</span>${reserveHTML(POSTS.map((p) => p.rule))}</p></div>`;

/** What plays by itself: a look at four of them, then the yes. */
const TOUR = [[0, 3], [2.4, 2], [4.4, 1], [6.4, 5]], YES = 8.6, BACK = 13;
export function mount(host) {
  const el = host.querySelector('.gbo'), stage = el.querySelector('.gbo__s'), folk = [...el.querySelectorAll('.gbo__w')], pages = [...el.querySelectorAll('.gbo__v')], netline = el.querySelector('[data-net]'), edit = el.querySelector('[data-edit]'), yes = el.querySelector('[data-yes]'), hand = el.querySelector('.gbo__p'), line = el.querySelector('.g-told span');
  let at = FIRST, began = 0, held = false, sent = null, step = 0;
  const show = (i) => { at = i; const p = POSTS[i]; press(folk, i); pages.forEach((n, k) => n.toggleAttribute('data-on', k === i)); netline.innerHTML = `${net(p.id)}<i>${p.name}${p.parts.length > 1 ? ' · 2-part thread' : p.id === 'devto' ? ' · article' : ''}</i>`; line.innerHTML = p.rule; editing(false); };
  const editing = (on) => { edit.setAttribute('aria-pressed', String(on)); set(edit, on ? 'Done' : 'Edit'); const texts = [...pages[at].querySelectorAll('[data-text]')]; el.querySelectorAll('[data-text]').forEach((n) => { if (on && texts.includes(n)) n.setAttribute('contenteditable', 'plaintext-only'); else n.removeAttribute('contenteditable'); }); if (on) texts[0].focus(); };
  const state = (s) => { el.dataset.state = s; };
  const scene = timeline({ el, still: 30, frame(t) {
    let u = t - began;
    if (!STILL && !held) { if (u > BACK) { began = t; u = 0; step = 0; sent = null; state('ask'); } while (step < TOUR.length && u >= TOUR[step][0]) { if (TOUR[step][1] !== at) show(TOUR[step][1]); step += 1; } if (u > YES && sent === null) { sent = t; state('done'); } }
    const w = stage.clientWidth, phone = innerWidth < 1024, size = phone ? Math.min(0.74, w / 780) : innerWidth < 1360 ? 0.8 : 1, half = phone ? 0 : innerWidth < 1360 ? 236 : 290, room = w / 2 - half, gap = phone ? w / 8 : room / 4;
    const go = sent === null ? 0 : STILL ? 0 : t - sent;
    folk.forEach((f, i) => {
      const left = i < 4, home = phone ? (i - 3.5) * gap : left ? -half - gap * (3.5 - i) : half + gap * (i - 3.5), k = go ? clamp(go - (left ? 3 - i : i - 4) * 0 - 0.15, 0, 99) : 0, off = k * k * 90 + k * 150, x = home + (left ? -off : off), walk = go > 0.15, back = !go && u < 0.7 && !held && sent === null ? (1 - ease(u / 0.7)) * 0 : 0;
      const up = i === at && !go ? (phone ? 8 : 16) : 0, hop = walk ? Math.abs(Math.sin(t * 9 + i)) * 9 : 0, sway = walk ? Math.sin(t * 9 + i) * 4 : Math.sin(t * 1.4 + i * 1.7) * 1.1;
      f.style.transform = `translate(${(x + back).toFixed(1)}px, ${(-up - hop).toFixed(1)}px) scale(${size}) rotate(${sway.toFixed(2)}deg)`; f.style.visibility = Math.abs(x) > w / 2 + 130 ? 'hidden' : 'visible'; f.classList.toggle('flip', left);
    });
    const near = !held && !STILL && u > YES - 1.1 && u < YES + 0.5 ? ease((u - YES + 1.1) / 0.9) : 0; hand.style.opacity = near; hand.style.transform = `translate(${((1 - near) * 90).toFixed(1)}px, ${((1 - near) * 50).toFixed(1)}px)`; yes.toggleAttribute('data-down', near > 0 && u > YES - 0.12 && u < YES + 0.1);
  } });
  folk.forEach((f, i) => { f.onclick = () => { held = true; show(i); scene.redraw(); }; });
  edit.onclick = () => { held = true; editing(edit.getAttribute('aria-pressed') !== 'true'); };
  el.querySelectorAll('[data-text]').forEach((n) => n.addEventListener('input', () => { const part = n.closest('[data-part]'), max = +n.closest('.gbo__v').dataset.max, len = [...n.textContent].length; part.querySelector('[data-count]').innerHTML = counted(len, max); part.toggleAttribute('data-over', max > 0 && len > max); yes.disabled = !!el.querySelector('[data-over]'); }));
  yes.onclick = () => { held = true; editing(false); sent = scene.t; state('done'); scene.redraw(); };
  el.querySelector('[data-again]').onclick = () => { held = true; sent = null; state('ask'); scene.redraw(); };
}
