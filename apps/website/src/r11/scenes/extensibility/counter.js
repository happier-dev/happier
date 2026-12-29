// A shop counter from edge to edge, with a little bell on it. Ring, and your agent comes up from behind it, dressed for the shop: a bakery, a
// bicycle repair shop, your own office. On the counter stands the real chat in the colours of that shop, and what needs a yes goes to your phone.
// Who changes shops in a hurry comes up in the wrong hat first.
import { composer, icon, say, toolRow, you } from '../../engines/aui.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { sign } from '../teams/people.js';

const SHOPS = [
  { id: 'bakery', key: 'A bakery', sign: 'Rye & Co.', chat: 'Ask the bakery', ask: 'The cake for Saturday says Happy Birthday, Tom. His name is Tim.', tool: ['Look up order', '1042'], say: 'Found it, one carrot cake. The icing goes on tomorrow, so there’s still time.', want: 'Change the writing on order 1042?', note: '“Tom” becomes “Tim”', done: 'Done. It says Tim. We checked twice.' },
  { id: 'repair', key: 'A repair shop', sign: 'Spoke & Son', chat: 'Workshop', ask: 'Is my green bike ready? I can’t make it before seven.', tool: ['Look up repair', '88'], say: 'Ready since four. The squeak was a snail. We close at six, so let me ask.', want: 'Stay open until seven for repair 88?', note: 'Somebody has to lock up', done: 'Seven is fine. The snail is fine, too.' },
  { id: 'office', key: 'Your own dashboard', sign: 'Orders', chat: 'Ask about an order', ask: 'Why is order 2210 still here?', tool: ['Read the shipping log', '2210'], say: 'The address has no house number, so its label was never printed. Shall I write to them?', want: 'Email the customer of order 2210?', note: '“Which number do you live at?”', done: 'Sent. It leaves as soon as they answer.' },
];

/** What stands on the shelves: one tile, repeated to both edges. */
const plank = (y, c) => `<rect y="${y}" width="480" height="11" fill="${c}"/><rect y="${y + 11}" width="480" height="7" fill="#000" opacity=".16"/>`;
const loaf = (x, y, c = '#d99a4e') => `<path d="M${x} ${y}v-20c-12-30 82-30 70 0v20z" fill="${c}"/><path d="M${x + 16} ${y - 33}l8 12M${x + 32} ${y - 36}l8 12M${x + 48} ${y - 33}l7 11" stroke="#fff3d8" stroke-opacity=".6" stroke-width="4" stroke-linecap="round"/>`;
const cake = (x, y, c, d) => `<rect x="${x}" y="${y - 40}" width="74" height="40" rx="5" fill="${c}"/><path d="M${x} ${y - 30}v-6q0-8 8-8h58q8 0 8 8v6q-6 11-12 0-6 14-13 0-6 9-12 0-7 14-13 0-6 10-12 0-6 9-12 0z" fill="${d}"/><circle cx="${x + 37}" cy="${y - 49}" r="7" fill="#e2483d"/>`;
const rolls = (x, y) => [0, 26, 52, 13, 39, 26].map((d, i) => `<ellipse cx="${x + 14 + d}" cy="${y - 9 - (i > 4 ? 28 : i > 2 ? 14 : 0)}" rx="15" ry="10" fill="${i % 2 ? '#c98440' : '#e0a65c'}"/>`).join('');
const wheel = (x, y, r = 40) => `<g fill="none" stroke-linecap="round"><circle cx="${x}" cy="${y - r}" r="${r - 4}" stroke="#22281d" stroke-width="8"/><circle cx="${x}" cy="${y - r}" r="${r - 10}" stroke="#d7dccb" stroke-width="2.5"/>${[0, 30, 60, 90, 120, 150].map((a) => `<path d="M${x - r + 10} ${y - r}h${2 * r - 20}" stroke="#d7dccb" stroke-width="1.6" transform="rotate(${a} ${x} ${y - r})"/>`).join('')}</g><circle cx="${x}" cy="${y - r}" r="5" fill="#f0b63c"/>`;
const can = (x, y, c, h = 46) => `<rect x="${x}" y="${y - h}" width="26" height="${h}" rx="4" fill="${c}"/><path d="M${x + 7} ${y - h}l6-13 6 13z" fill="#d7dccb"/>`;
const binder = (x, y, c, h = 66) => `<rect x="${x}" y="${y - h}" width="20" height="${h}" rx="3" fill="${c}"/><rect x="${x + 4}" y="${y - h + 10}" width="12" height="20" rx="2" fill="#fff" opacity=".8"/><circle cx="${x + 10}" cy="${y - 12}" r="4" fill="#000" opacity=".25"/>`;
const plant = (x, y) => `<path d="M${x} ${y - 24}h36l-5 24h-26z" fill="#e58a63"/><g fill="#5fae7a"><ellipse cx="${x + 6}" cy="${y - 42}" rx="8" ry="21" transform="rotate(-24 ${x + 6} ${y - 42})"/><ellipse cx="${x + 30}" cy="${y - 42}" rx="8" ry="21" transform="rotate(24 ${x + 30} ${y - 42})"/><ellipse cx="${x + 18}" cy="${y - 48}" rx="8" ry="25"/></g>`;
const carton = (x, y, w, h) => `<rect x="${x}" y="${y - h}" width="${w}" height="${h}" rx="3" fill="#d9a86c"/><path d="M${x + w / 2 - 6} ${y - h}h12v${h}h-12z" fill="#f2d7ac"/>`;
const row = (list, x, y) => list.map((c, i) => binder(x + i * 22, y, c)).join('');
const GOODS = {
  bakery: `${plank(96, '#e9b98f')}${loaf(18, 96)}${cake(116, 96, '#f8e3c6', '#ef8fa6')}${rolls(216, 96)}${loaf(312, 96, '#b8743a')}${cake(398, 96, '#7a452c', '#fdf4e3')}${plank(238, '#e9b98f')}${rolls(26, 238)}${loaf(126, 238, '#c98440')}${loaf(204, 238)}${cake(300, 238, '#fdf4e3', '#f4b942')}${rolls(392, 238)}`,
  repair: `${plank(96, '#a3764a')}${wheel(58, 96)}${can(120, 96, '#e2674a')}${can(152, 96, '#4f93db', 36)}${carton(200, 96, 70, 44)}${wheel(330, 96)}${can(398, 96, '#f0b63c')}${can(430, 96, '#e2674a', 38)}${plank(238, '#a3764a')}${carton(20, 238, 58, 36)}${can(96, 238, '#f0b63c', 40)}${wheel(182, 238, 46)}${can(250, 238, '#4f93db')}${can(284, 238, '#e2674a', 36)}${wheel(368, 238)}${carton(420, 238, 48, 52)}`,
  office: `${plank(96, '#dfe5f0')}${row(['#e2674a', '#f0b63c', '#f0b63c', '#5fae7a'], 22, 96)}${plant(136, 96)}${carton(204, 96, 76, 48)}${row(['#a48be0', '#e2674a', '#5fae7a'], 306, 96)}${plant(402, 96)}${plank(238, '#dfe5f0')}${carton(18, 238, 62, 42)}${carton(26, 196, 46, 30)}${row(['#5fae7a', '#a48be0', '#f0b63c', '#e2674a', '#e2674a'], 108, 238)}${plant(246, 238)}${carton(310, 238, 84, 56)}${row(['#f0b63c', '#5fae7a'], 420, 238)}`,
};

/** The agent, from the belt up. Every shop has its own hat and clothes for it. */
const WEAR = {
  bakery: ['<path d="M62 60c-34-6-32-46 0-46 4-26 72-26 76 0 32 0 34 40 0 46v14H62z" fill="#fffdf8"/><path d="M62 62h76v13H62z" fill="#e8e0d2"/><path d="M84 58V38M100 58V34M116 58V38" stroke="#d9cfbd" stroke-width="3" stroke-linecap="round"/>', '<path d="M62 190h76v90H62z" fill="#fffdf8"/><path d="M74 190v90M88 190v90M102 190v90M116 190v90M130 190v90" stroke="#ef8fa6" stroke-width="4"/><path d="M62 190q38 16 76 0" fill="none" stroke="#c9446a" stroke-width="6"/><path d="M70 172q30 16 60 0l-6 15q-24 10-48 0z" fill="#c9446a"/>'],
  repair: ['<path d="M56 74c0-52 88-52 88 0z" fill="#e2674a"/><path d="M54 70h112q8 0 6 9H54z" fill="#b8452c"/><circle cx="100" cy="35" r="5" fill="#b8452c"/>', '<path d="M64 196h72v84H64z" fill="#33548c"/><path d="M64 198l-4-28M136 198l4-28" stroke="#33548c" stroke-width="13"/><circle cx="70" cy="203" r="4.500" fill="#f0b63c"/><circle cx="130" cy="203" r="4.500" fill="#f0b63c"/><rect x="82" y="212" width="38" height="30" rx="5" fill="#27416d"/><path d="M96 214v-20a8 8 0 1 1 10 0v20z" fill="#d7dccb"/>'],
  office: ['<path d="M44 104c-10-88 122-88 112 0" fill="none" stroke="#1f2430" stroke-width="8"/><rect x="32" y="94" width="20" height="36" rx="10" fill="#1f2430"/><rect x="148" y="94" width="20" height="36" rx="10" fill="#1f2430"/><path d="M42 128q0 32 34 32" fill="none" stroke="#1f2430" stroke-width="5"/><circle cx="79" cy="160" r="6" fill="#f0b63c"/>', '<path d="M78 168l22 16 22-16 6 12-22 16-6-8-6 8-22-16z" fill="#fff"/><path d="M94 190h12l7 52-13 16-13-16z" fill="#f0b63c"/><path d="M91 214l18-9M89 234l21-10" stroke="#c98a1a" stroke-width="5"/>'],
};
const AGENT = `<svg viewBox="0 0 200 280" aria-hidden="true"><path d="M58 196c-24 12-34 34-34 64" fill="none" stroke="#c9623c" stroke-width="20" stroke-linecap="round"/><g class="bl__arm"><path d="M142 194c30-4 38-30 36-58" fill="none" stroke="#c9623c" stroke-width="20" stroke-linecap="round"/><circle cx="178" cy="130" r="13" fill="#e58a63"/></g>
  <rect x="50" y="160" width="100" height="130" rx="38" fill="#dd7b56"/>${SHOPS.map((s) => `<g data-w="${s.id}">${WEAR[s.id][1]}</g>`).join('')}<rect x="40" y="58" width="120" height="112" rx="42" fill="#dd7b56"/><rect x="52" y="72" width="96" height="84" rx="30" fill="#14161b"/>${sign('claude', 73, 87, 54, '#fff')}${SHOPS.map((s) => `<g data-h="${s.id}">${WEAR[s.id][0]}</g>`).join('')}</svg>`;
const BELL = '<svg viewBox="0 0 120 84" aria-hidden="true"><g class="bl__hit"><rect x="54" y="4" width="12" height="16" rx="5" fill="#8a5a12"/><path d="M12 62c0-60 96-60 96 0z" fill="#f4c02e"/><path d="M28 52c4-22 16-30 28-32" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".7"/></g><rect x="4" y="62" width="112" height="13" rx="6" fill="#8a5a12"/></svg>';

const texts = (k) => SHOPS.map((s, i) => `<span data-s="${s.id}"${i ? ' aria-hidden="true"' : ''}>${s[k]}</span>`).join('');
const each = (f) => SHOPS.map((s, i) => `<div data-s="${s.id}"${i ? ' aria-hidden="true"' : ''}>${f(s)}</div>`).join('');
export const html = `<div class="bl" data-shop="bakery"><div class="bl__s">
    <div class="bl__w" aria-hidden="true">${SHOPS.map((s) => `<svg data-s="${s.id}" width="100%" height="256"><defs><pattern id="bl-${s.id}" width="480" height="256" patternUnits="userSpaceOnUse">${GOODS[s.id]}</pattern></defs><rect width="100%" height="256" fill="url(#bl-${s.id})"/></svg>`).join('')}</div>
    <p class="bl__g">${texts('sign')}</p>
    <div class="bl__a" aria-hidden="true"><div>${AGENT}</div></div>
    <div class="bl__c" aria-hidden="true"></div>
    <button type="button" class="bl__b" aria-label="Ring the bell">${BELL}<i aria-hidden="true"></i></button>
    <div class="aui bl__chat"><p class="bl__t">${texts('chat')}</p><div class="bl__f">${each((s) => `${you(s.ask)}<ol class="aui-tools bl__tool">${toolRow({ g: 'search', name: s.tool[0], detail: s.tool[1] })}</ol>${say(s.say)}<p class="bl__q">${icon('hourglass', 15)}<b>${s.want}</b><span class="bl__st"><em>Waiting for the owner</em><em>Approved</em></span></p>${say(s.done)}`)}</div>${composer({ placeholder: 'Write a message' })}</div>
    <div class="bl__p"><p class="bl__pt"><b>Needs you</b><span>1</span></p><div class="bl__n">${each((s) => `<small>${s.sign}</small><b>${s.want}</b><span>${s.note}</span>`)}<p><button type="button" class="bl__ok">Approve</button><span>Deny</span></p></div><p class="bl__pd">${icon('circleCheck', 17)}Nothing waits for you</p><small class="bl__pl">Your phone</small></div>
  </div>
  <div class="xs-row bl__k" role="group" aria-label="Where the chat stands">${SHOPS.map((s, i) => `<button type="button" class="xs-go xs-go--2" aria-pressed="${!i}">${s.key}</button>`).join('')}</div></div>`;

/** Seconds after the bell: up in the wrong hat, down, up again; then the question, the look, the answer, your yes and the end. */
const T = { up: 0.12, wrong: 0.75, right: 1.1, ask: 0.7, tool: 1.7, say: 2.8, want: 4.3, ok: 7, done: 7.5, next: 11.5 };

export function mount(host) {
  const el = host.querySelector('.bl'), section = el.closest('section') || el, $ = (s) => el.querySelector(s), keys = [...el.querySelectorAll('.bl__k button')], body = $('.bl__a > div'), arm = $('.bl__arm'), hit = $('.bl__hit'), ding = $('.bl__b i'), chat = [...el.querySelectorAll('.bl__f > div')], hats = [...el.querySelectorAll('[data-h]')], wear = [...el.querySelectorAll('[data-w]')], card = $('.bl__p');
  let at = 0, was = 0, from = 0, yes = Infinity, held = false, scene;
  const show = (list, i, attr) => list.forEach((n) => { n.style.display = n.dataset[attr] === SHOPS[i].id ? '' : 'none'; });
  const open = (i) => {
    was = at; at = i; from = scene ? scene.t : 0; yes = Infinity; el.dataset.shop = section.dataset.shop = SHOPS[i].id;
    el.querySelectorAll('[data-s]').forEach((n) => (n.dataset.s === SHOPS[i].id ? n.removeAttribute('aria-hidden') : n.setAttribute('aria-hidden', 'true')));
    keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i)));
  };
  open(0);
  scene = timeline({ el, still: 60, frame(t) {
    let u = STILL ? 60 : t - from;
    if (!STILL && !held && u > T.next) { open((at + 1) % SHOPS.length); u = 0; }
    if (u > T.ok && yes === Infinity) yes = STILL ? 0 : t;
    // Another shop: it is up before it has changed, sees it, and goes down once more.
    const swap = was !== at && !STILL, late = swap ? T.right - T.up : 0, up = swap && u < T.right ? ease((u - T.up) / 0.24) * (1 - ease((u - T.wrong) / 0.2)) : clamp((u - T.up - late) / 0.42), over = swap && u < T.right ? up : up >= 1 ? 1 : 1 + 2.2 * (up - 1) ** 3 + 1.2 * (up - 1) ** 2, dressed = swap && u < T.right - 0.02 ? was : at;
    body.style.transform = `translateY(${((1 - over) * 104).toFixed(1)}%)`; show(hats, dressed, 'h'); show(wear, dressed, 'w');
    arm.style.transform = `rotate(${(u > T.right && u < 3 && !STILL ? Math.sin(u * 13) * 13 : u > T.done && u < T.done + 1.6 && !STILL ? Math.sin(u * 13) * 13 : 0).toFixed(1)}deg)`;
    hit.style.transform = u < 0.22 && !STILL ? 'translateY(5px)' : ''; ding.style.opacity = u < 0.75 && !STILL ? 1 - u / 0.75 : 0; ding.style.transform = `scale(${(0.6 + clamp(u / 0.75) * 0.7).toFixed(2)})`;
    const seen = [T.ask, T.tool, T.say, T.want].map((s) => u >= s + late * 0.6), since = STILL ? 60 : t - yes, good = since >= 0;
    [...chat[at].children].forEach((n, i) => n.toggleAttribute('data-off', i === 4 ? !(since > T.done - T.ok) : !seen[i]));
    chat[at].children[3].toggleAttribute('data-ok', good); card.toggleAttribute('data-on', seen[3] && !good); card.style.transform = seen[3] && !good && !STILL && u - T.want - late * 0.6 < 0.5 ? `translateX(${(Math.sin(u * 70) * 3).toFixed(1)}px)` : '';
    $('.bl__ok').disabled = !(seen[3] && !good);
  } });
  const go = (i) => { held = true; open(i); scene.redraw(); };
  keys.forEach((k, i) => { k.onclick = () => go(i); }); $('.bl__b').onclick = () => go(at);
  $('.bl__ok').onclick = () => { held = true; yes = scene.t; scene.redraw(); };
  return scene;
}
