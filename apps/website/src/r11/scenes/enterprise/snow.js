// The company's snow day. Everybody goes down the hill, and nobody asks whose sledge it is: your own, the long one that belongs to the company, or
// a tyre from the hire desk. What you sit on is the account an agent works with; the hill is the computer it works on. Switch for your company.
import { STILL, clamp, timeline } from '../scene.js';
import { agent, person, somebody } from '../teams/people.js';
import { inner, tell } from './parts.js';
import { reserveHTML } from '../../engines/reserve.js';

const PAY = [['Your own plans', 'own plans'], ['A shared plan', 'a shared plan'], ['Keys or a gateway', 'keys or a gateway']], RUN = [['Laptops', 'laptops'], ['Your own servers', 'your servers'], ['Rented computers', 'rented computers']];
const list = (words) => (words.length < 3 ? words.join(' and ') : `${words[0]}, ${words[1]} and ${words[2]}`);
const line = (pay, run) => `<b>${pay.length * run.length} ${pay.length * run.length > 1 ? 'ways' : 'way'} to work, one workspace.</b> Agents run on ${list(pay.map((i) => PAY[i][1]))}, on ${list(run.map((i) => RUN[i][1]))}.`;
const switches = (label, rows, name) => `<fieldset class="en-sn__s"><legend>${label}</legend>${rows.map(([text], i) => `<label><input type="checkbox" name="${name}" value="${i}" checked><i aria-hidden="true"></i>${text}</label>`).join('')}</fieldset>`;

// Three hills beside each other, each one a slope down to the right.
const WIDE = 470, TOP = 150, LOW = 372, HILL = (i) => -WIDE * 1.5 + i * WIDE;
const down = (k) => { const f = clamp((k - 0.2) / 0.72); return [k * WIDE, TOP + (LOW - TOP) * f * f * (3 - 2 * f)]; };
const slope = Array.from({ length: 25 }, (_, n) => down(n / 24).map((v) => v.toFixed(1)).join(' ')).join('L');
const PINE = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-5 0h10v14H-5z" fill="#6b4a35"/><path d="M0-74L26 0h-52z" class="pine"/><path d="M0-74l12 34c-8-5-16-5-24 0z" fill="#fff"/></g>`;
const HOUSES = [
  '<path d="M26 150V92l34-26 34 26v58z" fill="#c96a4c"/><path d="M18 96l42-34 42 34-7 7-35-28-35 28z" fill="#fff"/><path d="M50 150v-30h20v30z" fill="#5a3324"/><rect x="74" y="104" width="12" height="13" fill="#ffd97a"/>',
  '<path d="M14 150V70h86v80z" fill="#5d7aa8"/><path d="M8 72h98V60H8z" fill="#fff"/><path d="M24 84h14v14H24zM50 84h14v14H50zM76 84h14v14H76zM24 110h14v14H24zM76 110h14v14H76z" fill="#ffd97a"/><path d="M48 150v-34h18v34z" fill="#2c3d5a"/>',
  '<path d="M14 150V88h84v62z" fill="#f2c46a"/><path d="M6 92l10-24h80l10 24z" fill="#d8483c"/><path d="M22 92l4-24M42 92l2-24M62 92v-24M82 92l-2-24" stroke="#fff" stroke-width="7"/><path d="M26 104h60v26H26z" fill="#5a3324"/><path d="M22 130h68v8H22z" fill="#fff"/><circle cx="110" cy="128" r="15" fill="none" stroke="#33363f" stroke-width="9"/>',
];
const hill = (i) => `<svg class="en-sn__h" data-hill="${i}" style="left:${HILL(i)}px" viewBox="0 0 ${WIDE} 460" aria-hidden="true">${PINE(170, 176, 0.9)}${PINE(330, 330, 1.1)}<path class="snow" d="M0 150L${slope}h3V460H-3V150z"/><path class="tracks" d="M0 158L${slope}" fill="none" transform="translate(0 9)"/>${HOUSES[i]}${PINE(4, 168, 0.8)}</svg>`;

// Who goes down: a person and an agent, always together.
const PAIRS = [['maya', 'claude'], ['ben', 'codex'], ['sam', 'opencode'], ['priya', 'antigravity'], ['jules', 'claude'], ['ana', 'opencode'], ['alex', 'codex'], [4, 'antigravity'], [11, 'claude'], [15, 'opencode']];
const who = (n) => { const [p, a] = PAIRS[n % PAIRS.length]; return [person(typeof p === 'number' ? somebody(p) : p), agent(a)]; };
const seat = (svg, x, y, w = 62) => `<svg x="${x}" y="${y}" width="${w}" height="${w * 1.1}" viewBox="0 0 120 132">${inner(svg)}</svg>`;
const RIDE = [
  (n) => { const [p, a] = who(n); return `<svg viewBox="0 0 150 104">${seat(a, 8, 14)}${seat(p, 62, 14)}<path d="M8 82h122" stroke="${['#c9764f', '#3f9b74', '#4a7fd6', '#e8a13a'][n % 4]}" stroke-width="10" stroke-linecap="round"/><path d="M4 100h118c14 0 20-8 20-20M30 84v14M100 84v14" fill="none" stroke="#7a4a26" stroke-width="6" stroke-linecap="round"/></svg>`; },
  (n) => { const [p, a] = who(n), [q, b] = who(n + 3); return `<svg viewBox="0 0 270 104" data-long>${seat(a, 10, 10)}${seat(p, 62, 10)}${seat(b, 116, 10)}${seat(q, 168, 10)}<path d="M8 66h196c36 0 54 16 58 34H20C10 100 6 84 8 66z" fill="#d8483c"/><path d="M16 78h196" stroke="#fff" stroke-width="5"/><text x="116" y="97" text-anchor="middle" font-size="15" font-weight="600" fill="#fff">Rye &amp; Co.</text></svg>`; },
  (n) => { const [p, a] = who(n); return `<svg viewBox="0 0 150 104">${seat(a, 14, 10, 58)}${seat(p, 66, 10, 58)}<ellipse cx="74" cy="82" rx="70" ry="20" fill="#33363f"/><ellipse cx="74" cy="76" rx="44" ry="9" fill="#1b1d23"/><path d="M104 84l30 6-3 14-30-6z" fill="#ffe27a"/><text x="117" y="98" text-anchor="middle" font-size="10" font-weight="600" fill="#4a3d12">No. ${n + 1}</text></svg>`; },
];
const runs = (pay, run) => run.flatMap((h, hi) => [0, 1, 2].map((j) => { const kind = pay[(hi + j) % pay.length]; return `<i data-hill="${h}" data-j="${j}"${kind === 1 ? ' data-long' : ''}>${RIDE[kind](h * 3 + j)}</i>`; })).join('');
const ALL = [0, 1, 2];

export const html = `<div class="en en-sn"><div class="en-stage" style="--h:440"><div class="en-world" aria-hidden="true"><i class="en-sn__m"></i><i class="en-sn__e" style="left:-2100px"></i><i class="en-sn__e" style="left:${WIDE * 1.5 - 1}px"></i>${[2, 1, 0].map(hill).join('')}<div class="en-sn__r">${runs(ALL, ALL)}</div>${RUN.map(([name], i) => `<b class="en-sn__n" data-hill="${i}" style="left:${HILL(i) + WIDE / 2}px">${name}</b>`).join('')}</div><canvas class="en-sn__f" aria-hidden="true"></canvas></div>
  <form class="en-sn__k">${switches('What people bring', PAY, 'pay')}${switches('Where agents work', RUN, 'run')}</form>
  <p class="en-say ed-reserve"><span aria-live="polite">${line(ALL, ALL)}</span>${reserveHTML([line(ALL, ALL)])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.en-sn'), boxes = [...el.querySelectorAll('input')], track = el.querySelector('.en-sn__r'), told = el.querySelector('.en-say span'), hills = [...el.querySelectorAll('[data-hill]:not(.en-sn__r *)')], world = el.querySelector('.en-world'), canvas = el.querySelector('canvas'), c = canvas.getContext('2d');
  const on = (name) => boxes.filter((b) => b.name === name && b.checked).map((b) => +b.value); let sledges = [], W = 0, H = 0;
  const ready = () => { sledges = [...track.children].map((n, i) => ({ n, hill: +n.dataset.hill, j: +n.dataset.j, long: n.hasAttribute('data-long'), i })); };
  const change = () => { const pay = on('pay'), run = on('run'); track.innerHTML = runs(pay, run); ready(); hills.forEach((h) => h.toggleAttribute('data-shut', !run.includes(+h.dataset.hill))); tell(told, line(pay, run)); };
  const scene = timeline({ el, still: 1.1, frame(t) {
    const phone = innerWidth < 820, open = on('run'); world.style.setProperty('--cam', `${phone ? -(HILL(open[Math.floor(t / 4) % open.length]) + WIDE / 2 - 10) : 0}px`);
    sledges.forEach(({ n, hill: h, j, long }) => {
      // Down in a little over a second, then up again on foot, the sledge behind them.
      const u = (t + 1.6 + j * 1.55 + h * 0.5) % 4.65, k = u < 1.5 ? 0.2 + 0.72 * (u / 1.5) ** 1.35 : u < 1.9 ? 0.92 : 0.92 - 0.72 * ((u - 1.9) / 2.75), goes = u < 1.9, [x, y] = down(k), [x2, y2] = down(k + 0.03), w = (long ? 178 : 100) * 1;
      const angle = Math.atan2(y2 - y, x2 - x), hop = goes ? 0 : Math.abs(Math.sin(t * 9 + j)) * 3;
      n.style.width = `${w}px`; n.style.transform = `translate(${(HILL(h) + x - w * 0.6).toFixed(1)}px, ${(y - (long ? 66 : 64) - hop).toFixed(1)}px) rotate(${(angle * 0.92).toFixed(3)}rad)`; n.style.zIndex = goes ? 2 : 1; n.toggleAttribute('data-up', !goes);
    });
    const r = canvas.getBoundingClientRect(); if (Math.abs(r.width - W) > 1 || Math.abs(r.height - H) > 1) { W = r.width; H = r.height; canvas.width = W; canvas.height = H; }
    c.clearRect(0, 0, W, H); c.fillStyle = 'rgba(255,255,255,.85)';
    for (let i = 0; i < W / 14; i++) { const s = 1 + (i % 3) * 0.7, x = (i * 97.3 + Math.sin(t * 0.7 + i) * 14 + t * 9) % W, y = (i * 61.7 + t * (26 + (i % 5) * 9)) % H; c.beginPath(); c.arc(x, y, s, 0, 7); c.fill(); }
  } });
  boxes.forEach((b) => { b.onchange = () => { if (!on(b.name).length) b.checked = true; change(); scene.redraw(); }; });
  ready(); scene.redraw();
}
