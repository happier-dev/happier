// Monday morning: the coach is back from the trip. Everybody climbs out with a rucksack and with what they made. One has a question, one a
// kite that is no longer a kite, one is still on the road. Your phone has the list, in the order you need it. Then the coach drives off, and
// everything they brought is still there: press somebody, or a line on the phone, and the exact thing opens.
import { icon, mark } from '../../engines/aui.js';
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { INK, sign } from '../teams/people.js';

const P = (d, w, hue) => `<path d="${d}" fill="none" stroke="${hue}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`, F = (d, hue) => `<path d="${d}" fill="${hue}"/>`, R = (x, y, w, h, r, hue) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${hue}"/>`;
const hand = (x, y) => `<circle cx="${x}" cy="${y}" r="7" fill="#3b3833"/>`;
const LOAF = '<path d="M4 20c-6-10 4-20 20-20s26 10 20 20v14H4z" fill="#d99a4e"/><path d="M14 8l4 8M24 6l3 9M34 9l2 7" stroke="#a8682c" stroke-width="3" stroke-linecap="round"/>';
const page = (small) => `<svg viewBox="0 0 160 200" aria-hidden="true">${R(0, 0, 160, 200, 8, '#fff7e8')}${R(0, 0, 160, 92, 8, '#e4572e')}<text x="80" y="40" text-anchor="middle" font-size="30" font-weight="700" fill="#fff7e8" letter-spacing="-1">Sale</text><text x="80" y="60" text-anchor="middle" font-size="12" fill="#fff7e8">Rye &amp; Co.</text><g transform="translate(56 68)">${LOAF}</g>${[['Rye loaf', '3.40'], ['Seeded roll', '0.95'], ['Baguette', '1.70']].map(([n, c], i) => `<g transform="translate(${10 + i * 48} 116)">${R(0, 0, 44, 40, 5, ['#f6d9a8', '#f3c0ab', '#cfe0c0'][i])}<g transform="translate(${i === 2 ? 5 : 10} ${i === 2 ? 15 : 9}) scale(${['.5 .62', '.5 .5', '.74 .3'][i]})">${LOAF}</g>${small ? `${R(0, 45, 30, 6, 3, '#3a2a20')}${R(0, 54, 18, 5, 2.5, '#b83a18')}` : `<text y="51" font-size="7.6" font-weight="600" fill="#2a1f18">${n}</text><text y="62" font-size="8.4" fill="#b83a18" font-weight="700">${c}</text>`}</g>`).join('')}${R(10, 186, 140, 8, 4, '#f0dfc2')}</svg>`;

/** Who came back, and the thing in their hands. A figure is 150 wide and stands on y = 192. */
const CREW = [
  { id: 'ask', e: 'claude', shirt: '#e8a13a', bag: '#c65f38', cap: '#d9472f', group: 'Needs you', name: 'When does the sale start?', say: '“Friday or Saturday?”', tell: '<b>One word from you,</b> and it goes on.', back: '', front: `${P('M104 104c18-8 22-34 20-58', 14, '#e8a13a')}${hand(124, 42)}${P('M50 106c-10 14-12 24-10 36', 14, '#e8a13a')}${hand(40, 144)}` },
  { id: 'links', e: 'codex', shirt: '#3f8f86', bag: '#28625c', cap: '#ffd23f', group: 'Didn’t work', name: 'Newsletter', sub: '24 links checked · 2 don’t open', say: '“It was like this already.”', tell: '<b>Two links don’t open.</b> You see which, and why.', back: '',
    front: `<g transform="rotate(16 74 132)">${F('M74 96l32 34-32 46-32-46z', '#e2674a')}${F('M74 96l32 34H74z', '#ffd76a')}${F('M74 130H42l32 46z', '#4fa394')}${F('M88 146l14-6-4 16-16 6z', 'var(--mo-gap)')}${P('M74 96v80M42 130h64', 2.5, '#5b3b26')}${P('M74 176c-14 8 10 14-6 22', 2.5, '#5b3b26')}</g>${P('M50 106c-8 8-10 18-4 26', 14, '#3f8f86')}${hand(48, 134)}${P('M100 106c8 6 10 14 6 22', 14, '#3f8f86')}${hand(104, 130)}` },
  { id: 'page', e: 'opencode', shirt: '#7a6fd0', bag: '#4b43a0', cap: '#58b7d8', group: 'Came back', name: 'Sale page', sub: 'Version 3 · checked on a phone', say: '“I made this!”', tell: '<b>The page it handed over,</b> not the one it is working on.', back: '', front: `<g transform="translate(39 96)">${R(-5, -5, 82, 100, 5, '#8a5a34')}<svg width="72" height="90">${page(true).replace('<svg', '<svg width="72" height="90"')}</svg></g>${hand(36, 132)}${hand(114, 132)}` },
  { id: 'sheet', e: 'antigravity', shirt: '#4a7fd6', bag: '#2b4f94', cap: '#f08bb0', group: 'Came back', name: 'Price list', sub: '3 sheets · 48 prices', say: '“It’s got three sheets!”', tell: '<b>The exact sheet,</b> the way it was on Saturday.', back: '', front: `${[0, 1, 2].map((i) => `<g transform="translate(${38 + i * 25} ${100 + (i % 2) * 5})">${R(0, 0, 25, 74, 2, i % 2 ? '#e9f3e4' : '#fbfff6')}${R(0, 0, 25, 11, 2, '#4f9d5b')}${[0, 1, 2, 3, 4].map((k) => `<path d="M3 ${20 + k * 11}h19" stroke="#b9ccb4" stroke-width="2.5"/>`).join('')}</g>`).join('')}${hand(36, 128)}${hand(115, 128)}` },
  { id: 'mail', e: 'cursor', shirt: '#d9628c', bag: '#9a3a60', cap: '#7bbf6a', group: 'Done without asking', name: 'Support mail', sub: '14 letters sorted', say: '“I tidied up, too.”', tell: '<b>You had allowed that,</b> so it didn’t wait for you. You still see it.', back: '', front: `${P('M116 60v118', 6, '#b98a52')}${F('M102 168h28l8 26H94z', '#e8c15a')}${P('M106 182v10M116 182v10M126 182v10', 2.5, '#a88430')}${P('M100 106c10 2 14 8 15 16', 14, '#d9628c')}${hand(116, 124)}${P('M50 106c-10 14-12 24-10 36', 14, '#d9628c')}${hand(40, 144)}` },
];
const child = (c) => `<svg viewBox="0 0 150 206" aria-hidden="true">${R(34, 90, 82, 66, 22, c.bag)}${P('M62 146v36M88 146v36', 15, '#26241f')}${F('M48 192c0-13 24-13 24 0zM78 192c0-13 24-13 24 0z', '#f2efe9')}${F('M47 152v-40c0-14 10-20 20-20h16c10 0 20 6 20 20v40c0 8-56 8-56 0z', c.shirt)}${P('M60 94v34M90 94v34', 5, c.bag)}
  ${R(35, 24, 80, 68, 23, '#3b3833')}${R(42, 31, 66, 54, 18, '#1b1a18')}${sign(c.e, 57, 40, 36, INK[c.e] || '#f2efe9')}${F('M36 40c-2-34 80-34 78 0z', c.cap)}${F('M100 34c20-2 32 2 34 8-12 2-24 1-36-2z', c.cap)}<circle cx="75" cy="14" r="4" fill="${c.cap}"/>${c.front}</svg>`;

const win = (x) => R(x, 54, 116, 74, 12, 'var(--mo-glass)') + `<path d="M${x + 18} 128l34-74h22l-34 74z" fill="#fff" opacity=".18"/>`;
const wheel = (x) => `<g transform="translate(${x} 262)"><circle r="37" fill="#1f1d1b"/><g class="mo__w"><circle r="17" fill="#d8d3ca"/><path d="M-17 0h34M0-17v34" stroke="#8d877c" stroke-width="5"/></g></g>`;
const COACH = `<svg class="mo__coach" viewBox="0 0 1700 302" aria-hidden="true">${F('M0 26h1590c44 0 66 24 76 66l24 100c6 26 2 70-18 70H0z', '#f4b32f')}${F('M0 170h1684l6 26H0z', '#d9472f')}${R(-20, 14, 1560, 14, 6, '#d99a1c')}${[-20, 116, 252, 388, 524, 660, 796, 932, 1068, 1204].map((x, i) => (i === 5 || i === 8 ? `${R(x, 54, 116, 74, 12, '#1d1a16')}<text x="${x + 58}" y="98" text-anchor="middle" font-size="20" font-weight="600" fill="#ffc94d">studio-mac</text>` : win(x))).join('')}${F('M1504 54h74c30 0 42 12 50 44l12 48h-136z', 'var(--mo-glass)')}
  <g transform="translate(1556 74)">${R(0, 0, 46, 42, 13, '#3b3833')}${R(5, 5, 36, 32, 9, '#1b1a18')}<circle cx="16" cy="21" r="3" fill="#f2efe9"/><circle cx="30" cy="21" r="3" fill="#f2efe9"/>${F('M-3 8c0-22 52-22 52 0z', '#2b4f94')}</g>
  ${R(1356, 48, 116, 208, 10, '#2a2522')}${R(1366, 58, 44, 188, 6, 'var(--mo-glass)')}${R(1418, 58, 44, 188, 6, 'var(--mo-glass)')}<g class="mo__door">${R(1360, 52, 108, 200, 8, '#5b3a1c')}${F('M1360 224h108v28h-108z', '#3d2612')}</g>${wheel(210)}${wheel(1130)}${wheel(1560)}${R(1672, 200, 18, 24, 6, '#fff3c4')}</svg>`;
const LATE = `<svg viewBox="0 0 92 40" aria-hidden="true">${F('M2 6h74c8 0 10 6 12 14v12H2z', '#e2674a')}${[8, 24, 40, 56].map((x) => R(x, 10, 12, 9, 2, 'var(--mo-glass)')).join('')}${F('M72 10h6c3 0 4 4 5 9H72z', 'var(--mo-glass)')}<circle cx="20" cy="33" r="6" fill="#1f1d1b"/><circle cx="72" cy="33" r="6" fill="#1f1d1b"/></svg>`;
const TREES = [2, 9, 15, 24, 33, 38, 47, 55, 63, 71, 78, 86, 93, 98].map((x, i) => `<i style="left:${x}%;--s:${[1, 1.35, 0.8, 1.15, 0.9][i % 5]}"></i>`).join('');

// The phone: the Overview of one project, as the app draws it.
const at = (id) => CREW.find((c) => c.id === id);
const line = (id, lead, end = icon('chevR', 18)) => `<button type="button" class="mo-r" data-open="${id}">${lead}<span><b>${at(id).name}</b><small>${at(id).sub}</small></span>${end}</button>`;
const part = (title, body, n) => `<section data-n="${n}"><h4>${title}</h4>${body}</section>`;
const SHEETS = { Bread: [['Rye loaf', '4.20', '3.40'], ['Sourdough', '5.60', '4.50'], ['Baguette', '2.10', '1.70'], ['Seeded roll', '1.20', '0.95'], ['Walnut', '6.10', '4.90']], Cakes: [], Pastry: [] };
const DETAIL = {
  links: `<p class="mo-d__p">24 of 24 links checked, 2 don’t open:</p><ul class="mo-d__l"><li><b>“Our bakers”</b><small>/team was moved to /about</small></li><li><b>“Easter opening hours”</b><small>This page was deleted in May</small></li></ul>`,
  page: `<div class="mo-d__a">${page()}</div>`,
  sheet: `<div class="mo-d__s"><p>${Object.keys(SHEETS).map((s, i) => `<span${i ? '' : ' data-on'}>${s}</span>`).join('')}</p><table><tr><th></th><th>Price</th><th>Sale</th></tr>${SHEETS.Bread.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`).join('')}</table></div>`,
  mail: `<p class="mo-d__p">Sorted while you were away:</p><ul class="mo-d__l"><li><b>9 orders</b><small>Went to the order book</small></li><li><b>4 thank-you notes</b><small>Kept for the wall</small></li><li><b>1 invoice</b><small>Waits for the accountant</small></li></ul>`,
};
const NOTE = { links: 'Tried on Sunday at 9:14.', page: 'Checked: it fits a small phone, and all 12 prices match.', sheet: 'Checked: 48 prices, none missing.', mail: 'You allowed this in March.' };
const detail = (id) => `<div class="mo-d" data-detail="${id}" hidden><div class="mo-h"><button type="button" data-back aria-label="Back to Overview">${icon('chevR', 20)}</button><p><b>${at(id).name}</b><small>${id === 'page' ? 'Version 3 · Saturday, 16:20' : id === 'sheet' ? 'Version 2 · Saturday, 11:05' : at(id).group}</small></p></div>${DETAIL[id]}<div class="mo-d__f"><p>${icon('circleCheck', 17)}${NOTE[id]}</p><p>${icon('laptop', 17)}studio-mac is off. ${id === 'page' || id === 'sheet' ? 'This copy stays.' : 'You can still read this.'}</p></div></div>`;
const phone = deviceHTML(screenOf('session-view-phone'), `<div class="mo-app"><div class="mo-l"><div class="mo-h"><i>${icon('chevR', 20)}</i><p><b>Rye &amp; Co.</b><small>Overview · since Friday evening</small></p></div>
  ${part('Needs you', `<div class="mo-q"><p>${mark('claude', 16)}<b>Claude</b> asks</p><strong>When does the sale start?</strong><div><button type="button" data-say="Friday">Friday</button><button type="button" data-say="Saturday">Saturday</button></div></div>`, 0)}
  ${part('Didn’t work', line('links', '<i class="mo-no">!</i>'), 1)}${part('Came back', `${line('page', `<i class="mo-t">${page(true)}</i>`)}${line('sheet', '<i class="mo-t mo-t--s"></i>')}`, 2)}
  ${part('Still going on', '<div class="mo-r"><i class="mo-ring"></i><span><b>Cake photos</b><small>31 of 40</small></span></div>', 5)}${part('Done without asking', line('mail', '<i class="mo-ok">✓</i>'), 4)}</div>${['links', 'page', 'sheet', 'mail'].map(detail).join('')}</div>`).replace('9:41', '8:05');

const LINES = { all: '<b>Six went, five are back.</b> One is still on the road with the cake photos.', off: '<b>The coach is gone: studio-mac is off.</b> What it brought is all still here.', yes: (d) => `<b>${d} it is.</b> Claude goes on.` };
export const html = `<div class="mo"><div class="mo__v"><div class="mo__sky" aria-hidden="true">${TREES}</div><p class="mo__late" aria-hidden="true">${LATE}<span>Cake photos, 31 of 40</span></p><div class="mo__road" aria-hidden="true"></div>${COACH}
  <div class="mo__in"><ul class="mo__k">${CREW.map((c) => `<li><button type="button" data-kid="${c.id}" aria-label="${c.group}: ${c.name}">${child(c)}<span>${c.group}</span></button></li>`).join('')}<p class="mo__b" aria-hidden="true">${CREW[0].say.slice(1, -1)}</p></ul><div class="mo__p">${phone}</div></div></div>
  <p class="mo__s ed-reserve"><span role="status">${LINES.all}</span>${reserveHTML([LINES.all, LINES.off, LINES.yes('Saturday'), ...CREW.map((c) => c.tell)])}</p></div>`;

const LEN = 16.4, GONE = 5, OPEN = 7.6, SHUT = 12.4;
export function mount(host) {
  const el = host.querySelector('.mo'), kids = [...el.querySelectorAll('.mo__k button')], coach = el.querySelector('.mo__coach'), wheels = [...el.querySelectorAll('.mo__w')], door = el.querySelector('.mo__door'), bubble = el.querySelector('.mo__b'), says = el.querySelector('.mo__s span'), parts = [...el.querySelectorAll('.mo-l section')], list = el.querySelector('.mo-l'), pages = [...el.querySelectorAll('.mo-d')], ask = el.querySelector('.mo-q'), late = el.querySelector('.mo__late');
  let u = STILL ? 4.4 : 0, held = false, on = '', said = '', hop = 9, told = '', scene;
  const tell = (h) => { if (h !== told) { told = h; says.innerHTML = h; } };
  const show = (id, focus) => { on = id; hop = 0; pages.forEach((p) => { p.hidden = p.dataset.detail !== id; }); const page = pages.find((p) => !p.hidden); list.inert = !!page; el.toggleAttribute('data-deep', !!page); if (focus) (page?.querySelector('[data-back]') ?? list.querySelector('button')).focus({ preventScroll: true }); };
  const answer = (d) => { said = d; on = 'ask'; hop = 0; ask.toggleAttribute('data-said', !!d); ask.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.say === d))); };
  const place = () => {
    const back = held || u < LEN - 1.9 ? 1 : 1 - ease((u - LEN + 1.9) / 0.7), W = el.clientWidth, doorAt = coach.getBoundingClientRect();
    const gone = u < GONE ? 0 : ease((u - GONE) / 2.1), come = !held && u > LEN - 1.7 ? 1 - ease((u - LEN + 1.7) / 1.6) : -1, far = W * 0.9 + 300, x = come >= 0 ? -come * (doorAt.width + 40) : gone * gone * far * 1.4;
    coach.style.transform = `translateX(${x.toFixed(1)}px)`; coach.style.visibility = come < 0 && gone >= 1 ? 'hidden' : ''; wheels.forEach((w) => { w.style.transform = `rotate(${(x / 0.9).toFixed(0)}deg)`; }); door.style.opacity = u > 0.25 && u < GONE - 0.5 ? 1 : 0;
    late.style.transform = `translateX(${STILL ? 0 : ((u / LEN) * 40).toFixed(1)}px)`;
    kids.forEach((b, i) => {
      const k = Math.min(back, ease((u - 0.45 - i * 0.3) / 0.6)), svg = b.firstElementChild, mine = CREW[i].id === on, jump = mine && hop < 0.5 ? Math.sin((hop / 0.5) * Math.PI) * 26 : 0, sway = STILL ? 0 : Math.sin(u * 2.2 + i * 1.7) * 1.4;
      const from = doorAt.left - x + doorAt.width * 0.83 - (b.getBoundingClientRect().left + b.offsetWidth / 2);
      svg.style.transform = `translate(${((1 - k) * from).toFixed(1)}px, ${(-Math.sin(k * Math.PI) * 44 - jump - (1 - k) * 30).toFixed(1)}px) scale(${(0.55 + 0.45 * k).toFixed(3)}) rotate(${sway.toFixed(2)}deg)`; b.style.opacity = clamp(k * 4); b.toggleAttribute('data-on', mine);
    });
    parts.forEach((p) => { const n = +p.dataset.n; p.toggleAttribute('data-in', back > 0.5 && u > 1.05 + (n > 4 ? 1.4 : n * 0.3)); });
    const i = Math.max(0, CREW.findIndex((c) => c.id === on)), b = kids[i], text = on === 'ask' && said ? `${said}!` : CREW[i].say.slice(1, -1); set(bubble, text); bubble.style.left = `${b.parentNode.offsetLeft + b.offsetWidth / 2}px`; bubble.toggleAttribute('data-on', back > 0.9 && u > 2.3);
    tell(on === 'ask' && said ? LINES.yes(said) : held && on ? CREW[i].tell : on ? CREW[i].tell : u > GONE + 1.1 ? LINES.off : LINES.all);
  };
  scene = timeline({ el, still: 0, frame(t, dt) {
    if (!STILL) { u += dt; hop += dt; if (held) u = Math.min(u, OPEN); else { if (u >= LEN) { u = 0; } const want = u > OPEN && u < SHUT ? 'page' : ''; if (on !== want) show(want); } }
    place();
  } });
  const take = () => { held = true; if (u > OPEN) u = OPEN; if (u < 2.6) u = 2.6; };
  el.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return; take(); const { kid, open, say } = b.dataset;
    if (say) answer(say); else if (kid === 'ask') { show(''); on = 'ask'; hop = 0; } else if (kid || open) show(kid || open, !!open); else if ('back' in b.dataset) show('', true);
    scene.redraw();
  };
  scene.redraw();
}
