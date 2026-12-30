// A paper doll whose dress is your page. What you change is cut out of paper and hung over it by its tabs: put on, taken off, in any order,
// and underneath the page is as it was. The big one is the page on a computer, the small one the same page on a phone; they dress alike.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';

const LOAF = '<path d="M4 42C4 18 26 4 56 4s52 14 52 38c0 12-8 17-18 17H22C12 59 4 54 4 42z" fill="#c9772f"/><path d="M4 42C4 18 26 4 56 4s52 14 52 38l-1 5C102 30 80 19 56 19S10 30 5 47z" fill="#dd9545"/><path d="M30 20c5 4 8 10 9 17M52 15c5 5 8 12 9 19M75 18c4 5 7 11 7 17" fill="none" stroke="#f8e2bd" stroke-width="5" stroke-linecap="round"/>';
const CAKE = '<path d="M8 38h96v17a7 7 0 0 1-7 7H15a7 7 0 0 1-7-7z" fill="#f3b7c0"/><path d="M8 38c0-9 21-15 48-15s48 6 48 15c0 5-6 4-9 9-3 4-9 4-12 0-4-5-9-4-12 1s-10 5-13 0-8-5-11 0-10 5-13 0-8-6-12-1-9 4-12 0c-3-5-14-4-14-9z" fill="#fff"/><path d="M56 23V8" stroke="#c43d54" stroke-width="5" stroke-linecap="round"/><path d="M56 7c-5-4 0-8 0-12 4 4 5 9 0 12z" fill="#f6a52c"/>';
const say = (x, y, size, text, fill = '#33221a', extra = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}"${extra}>${text}</text>`;
const paper = (d) => `<path d="${d}" fill="#fff" stroke="#fff" stroke-width="9" stroke-linejoin="round"/><path d="${d}" `;
const tabs = (...at) => at.map(([x, y]) => `<rect x="${x}" y="${y}" width="15" height="13" rx="2" fill="#fff" stroke="#c9bfb2" stroke-width="1" stroke-dasharray="3 2.4"/>`).join('');
const strip = (x, y, w, h, r = 4) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1-${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1-${r}-${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r}-${r}z`;
const flakes = (list) => list.map(([x, y, r], i) => `<circle class="dl-f" style="--n:${i % 5}" cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="#b9cbd8" stroke-width=".8"/>`).join('');

/** What hangs beside them. `big` and `small` are the cut-out on the page of a computer (0 0 460 420) and of a phone (0 0 200 420). `on` is worn when the page opens. */
const CLOTHES = [
  { id: 'head', name: 'Another headline', how: 'words', from: -1, on: true,
    big: `${tabs([96, 141], [206, 141])}${paper(strip(86, 151, 164, 38))}fill="#ffe08a"/>${say(97, 178, 23, 'Still warm.')}`, small: `${tabs([66, 197])}${paper(strip(54, 208, 92, 28))}fill="#ffe08a"/>${say(61, 227, 14.5, 'Still warm.')}` },
  { id: 'button', name: 'A bigger button', how: 'style', from: -1,
    big: `${tabs([100, 209])}${paper(strip(86, 220, 142, 38, 12))}fill="#d2452f"/>${say(107, 244, 14, 'Order for seven', '#fff')}`, small: `${tabs([92, 303])}${paper(strip(54, 314, 92, 30, 10))}fill="#d2452f"/>${say(64, 333, 10.4, 'Order for seven', '#fff')}` },
  { id: 'cake', name: 'Another picture', how: 'pictures', from: -1,
    big: `${tabs([268, 141], [346, 141])}${paper(strip(256, 152, 120, 92, 8))}fill="#fde9ec"/><g transform="translate(260 168)">${CAKE}</g>`, small: `${tabs([92, 236])}${paper(strip(54, 247, 92, 58, 8))}fill="#fde9ec"/><g transform="translate(67 257) scale(.59)">${CAKE}</g>` },
  { id: 'coat', name: 'An evening look', how: 'your CSS', from: 1,
    big: `${paper('M84 124 40 176l26 26 18-22v110h292V180l18 22 26-26-44-52z')}fill="#2b3560"/><path d="M84 124l66 0 80 0 80 0 66 0" stroke="#f3c65a" stroke-width="4" fill="none"/>${[[60, 178], [400, 178]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.5" fill="#f3c65a"/>`).join('')}${say(97, 178, 20.5, 'Fresh at seven.', '#fff3df')}${say(97, 200, 11.5, 'Rye, croissants and buns', '#c9d0ee')}<path d="${strip(97, 222, 118, 30, 9)}" fill="#f3c65a"/>${say(109, 241, 12.5, 'Order for seven', '#2b3560')}<g transform="translate(262 168)">${LOAF}</g>`,
    small: `${paper('M50 176 22 222l20 16 10-14v136h96V224l10 14 20-16-28-46z')}fill="#2b3560"/><path d="M50 176h100" stroke="#f3c65a" stroke-width="3.4"/>${say(60, 226, 11.6, 'Fresh at seven.', '#fff3df')}<g transform="translate(68 246) scale(.58)">${LOAF}</g><path d="${strip(59, 318, 82, 24, 8)}" fill="#f3c65a"/>${say(66, 334, 10, 'Order for seven', '#2b3560')}` },
  { id: 'snow', name: 'Let it snow', how: 'your script', from: 1, on: true,
    big: `<g transform="translate(0 -20)">${paper('M182 66c0-34 20-52 48-52s48 18 48 52z')}fill="#4d8fc4"/><path d="${strip(176, 58, 108, 19, 9)}" fill="#fff" stroke="#d6e3ec"/><circle cx="230" cy="10" r="13" fill="#fff" stroke="#d6e3ec"/><path d="M200 45l10-14 10 14 10-14 10 14 10-14 10 14" fill="none" stroke="#fff" stroke-width="3.4"/></g>${flakes([[110, 146, 4], [152, 206, 3], [226, 152, 4], [246, 236, 3.4], [304, 160, 3], [352, 206, 4], [120, 272, 3], [198, 266, 4], [330, 262, 3.4], [364, 146, 3]])}`,
    small: `<g transform="translate(0 -14)">${paper('M66 130c0-24 13-38 34-38s34 14 34 38z')}fill="#4d8fc4"/><path d="${strip(61, 123, 78, 15, 7)}" fill="#fff" stroke="#d6e3ec"/><circle cx="100" cy="89" r="9.5" fill="#fff" stroke="#d6e3ec"/></g>${flakes([[66, 206, 3], [96, 238, 2.6], [132, 212, 3], [72, 300, 2.6], [128, 290, 3], [104, 340, 2.6]])}` },
  { id: 'note', name: 'One more part', how: 'something added', from: 1,
    big: `${tabs([214, 249], [320, 249])}${paper(strip(86, 260, 288, 24, 3))}fill="#cfe8d3"/>${say(148, 277, 12.5, 'Closed on Monday, back on Tuesday', '#1f4a2c')}`, small: `${tabs([76, 337])}${paper(strip(54, 346, 92, 20, 3))}fill="#cfe8d3"/>${say(63, 360, 9.6, 'Closed on Monday', '#1f4a2c')}` },
];
// Lower clothes first: the coat goes under whatever else is worn.
const LAYERS = ['coat', 'head', 'cake', 'button', 'note', 'snow'].map((id) => CLOTHES.find((x) => x.id === id));
const face = (x, y, r, hair) => `<g transform="translate(${x} ${y}) scale(${r / 40})"><path d="M-44 4c-3-34 18-52 44-52s47 18 44 52l-8 14h-72z" fill="${hair}"/><circle r="38" cy="6" fill="#f0c39c"/><path d="M-37-2c8-22 24-30 37-30s29 8 37 30c-14-2-26-9-32-18-9 11-24 17-42 18z" fill="${hair}"/><circle cx="-13" cy="8" r="3.4" fill="#33221a"/><circle cx="13" cy="8" r="3.4" fill="#33221a"/><circle cx="-23" cy="19" r="6.5" fill="#ec9c86"/><circle cx="23" cy="19" r="6.5" fill="#ec9c86"/><path d="M-9 21q9 8 18 0" fill="none" stroke="#9c4636" stroke-width="3" stroke-linecap="round"/></g>`;
const limb = (d, w = 17) => `<path d="${d}" stroke="#fff" stroke-width="${w + 10}" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="${d}" stroke="#f0c39c" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
const layer = (size) => LAYERS.map((x) => `<g class="dl__w" data-w="${x.id}"${x.on ? ' data-on' : ''} style="--from:${x.from}">${x[size]}</g>`).join('');
const BIG = `<svg viewBox="0 -26 460 456" class="dl__big" aria-hidden="true"><ellipse cx="230" cy="408" rx="126" ry="16" fill="#000" opacity=".13"/>${limb('M196 280v112h-14')}${limb('M264 280v112h14')}${limb('M92 140 48 190')}${limb('M368 140l44 50')}<path d="M184 398h-16M276 398h16" stroke="#7a3a2a" stroke-width="17" stroke-linecap="round"/>
  <circle cx="230" cy="66" r="52" fill="#fff"/>${face(230, 64, 43, '#7a4b28')}<path d="${strip(78, 112, 304, 180, 13)}" fill="#fff" stroke="#fff" stroke-width="10"/><path d="${strip(78, 112, 304, 180, 13)}" fill="#fdf1dd"/><path d="M78 136v-11a13 13 0 0 1 13-13h278a13 13 0 0 1 13 13v11z" fill="#e9d8bb"/>${[92, 103, 114].map((x) => `<circle cx="${x}" cy="124" r="3.2" fill="#b89f78"/>`).join('')}${say(230, 128, 10.5, 'rye.example.com', '#7c6443', ' text-anchor="middle"')}
  ${say(97, 178, 20.5, 'Fresh at seven.')}${say(97, 200, 11.5, 'Rye, croissants and buns', '#7c6443')}<path d="${strip(97, 222, 118, 30, 9)}" fill="#33221a"/>${say(109, 241, 12.5, 'Order for seven', '#fff')}<g transform="translate(262 168)">${LOAF}</g>${layer('big')}</svg>`;
const SMALL = `<svg viewBox="0 -8 200 438" class="dl__small" aria-hidden="true"><ellipse cx="100" cy="410" rx="62" ry="12" fill="#000" opacity=".13"/>${limb('M82 360v40h-8', 12)}${limb('M118 360v40h8', 12)}${limb('M54 192 32 230', 12)}${limb('M146 192l22 38', 12)}<path d="M76 404H66M124 404h10" stroke="#7a3a2a" stroke-width="12" stroke-linecap="round"/>
  <circle cx="100" cy="133" r="38" fill="#fff"/>${face(100, 131, 31, '#7a4b28')}<path d="${strip(46, 168, 108, 204, 17)}" fill="#fff" stroke="#fff" stroke-width="9"/><path d="${strip(46, 168, 108, 204, 17)}" fill="#fdf1dd"/><path d="M46 192v-7a17 17 0 0 1 17-17h74a17 17 0 0 1 17 17v7z" fill="#e9d8bb"/>${say(100, 184, 8.4, 'rye.example.com', '#7c6443', ' text-anchor="middle"')}
  ${say(60, 226, 11.6, 'Fresh at seven.')}<g transform="translate(68 246) scale(.58)">${LOAF}</g><path d="${strip(59, 318, 82, 24, 8)}" fill="#33221a"/>${say(66, 334, 10, 'Order for seven', '#fff')}${layer('small')}</svg>`;

/** The part of a cut-out's sheet that its tray shows. */
const SHEET = { head: '76 134 172 68', button: '76 202 164 66', cake: '246 134 140 120', coat: '26 114 408 186', snow: '166 -28 128 96', note: '76 242 308 52' };
const piece = (x) => `<button type="button" data-id="${x.id}" aria-pressed="${!!x.on}"><span><svg viewBox="${SHEET[x.id]}" aria-hidden="true">${x.big.replace(/<circle class="dl-f".*?\/>/g, '')}</svg></span><b>${x.name}</b><em>${x.how}</em></button>`;
/** `n` changes are hung on and not published; `live` once something has been published. */
const says = (n, live, worn) => (n ? `<b>${n === 1 ? 'One change' : `${n} changes`},</b> and only you can see ${n === 1 ? 'it' : 'them'}.` : live ? `<b>Live.</b> ${worn ? 'Each one still comes off by itself.' : 'The page is what it was.'}` : '<b>Your page, as it is.</b> Press something to put it on.');
const ON = CLOTHES.filter((x) => x.on).length;

export const html = `<div class="dl"><div class="dl__t">${CLOTHES.filter((x) => x.from < 0).map(piece).join('')}</div><div class="dl__d">${BIG}${SMALL}</div><div class="dl__t">${CLOTHES.filter((x) => x.from > 0).map(piece).join('')}</div>
  <div class="dl__f"><p class="ed-reserve"><span aria-live="polite">${says(ON, false)}</span>${reserveHTML([says(0, false), says(1), says(6), says(0, true, 0), says(0, true, 6)])}</p><button type="button" class="dl__go">Publish</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.dl'), keys = [...el.querySelectorAll('.dl__t button')], line = el.querySelector('.dl__f span'), pub = el.querySelector('.dl__go'), worn = new Set(CLOTHES.filter((x) => x.on).map((x) => x.id)); const out = new Set(); let live = false, held = false, step = -1;
  const show = () => {
    keys.forEach((b) => b.setAttribute('aria-pressed', String(worn.has(b.dataset.id)))); el.querySelectorAll('.dl__w').forEach((g) => g.toggleAttribute('data-on', worn.has(g.dataset.w)));
    const fresh = [...worn].filter((id) => !out.has(id)).length; line.innerHTML = says(fresh, live, worn.size); set(pub, !fresh && worn.size ? 'Take it all off' : 'Publish'); pub.disabled = !worn.size;
  };
  /** What is published comes off for everybody at once; something new is yours alone until you publish it. */
  const flip = (id) => { if (worn.delete(id)) out.delete(id); else worn.add(id); }, publish = () => { live = true; worn.forEach((id) => out.add(id)); };
  keys.forEach((b) => { b.onclick = () => { held = true; flip(b.dataset.id); show(); }; });
  pub.onclick = () => { held = true; if ([...worn].some((id) => !out.has(id))) publish(); else { worn.clear(); out.clear(); } show(); };
  // By itself: dressed piece by piece, one of them taken off again, published.
  const PLAY = [[], ['head'], ['head', 'snow'], ['head', 'snow', 'coat'], ['head', 'snow', 'coat', 'button'], ['head', 'coat', 'button'], ['head', 'coat', 'button']], AT = [0, 0.3, 1.4, 2.6, 3.8, 5.4, 6.8];
  timeline({ el, len: 11, frame(t) { if (STILL || held) return; const i = AT.findLastIndex((a) => t >= a); if (i === step) return; step = i; worn.clear(); out.clear(); live = false; PLAY[i].forEach((id) => worn.add(id)); if (i === 6) publish(); show(); } });
}
