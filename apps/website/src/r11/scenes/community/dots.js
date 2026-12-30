// Join the dots, as wide as the page. Somebody else thought about it and put the numbered dots there. You only draw the line, everybody guesses, and in
// the end there is an elephant on a skateboard, drawn by you. Then you give it a hat, and from there on it is really yours.
import { STILL, clamp, ease, hash, outExpo, timeline } from '../scene.js';
import { guest, inside, keys, on, quote, range, say, stage, tell } from './parts.js';

const H = 540;
/** The elephant's outline from its back, all the way round, then the board under it. */
const DOTS = [[-262, 142], [-186, 104], [-92, 92], [0, 104], [58, 66], [128, 48], [192, 74], [222, 126], [244, 192], [284, 230], [332, 224], [354, 182], [382, 192], [374, 248], [322, 284], [256, 272], [208, 226], [176, 262], [140, 270], [142, 336], [146, 392], [72, 392], [66, 324], [-22, 334], [-106, 326], [-110, 392], [-186, 392], [-194, 310], [-248, 262], [-290, 300], [-276, 226]], BOARD = [[-330, 392], [-286, 414], [276, 414], [322, 390]];
const N = DOTS.length, ALL = [...DOTS, ...BOARD], LAST = ALL.length;
/** What people think it is, from which dot on. */
const GUESS = [[8, 'A teapot!', 560, 300], [20, 'My uncle?', -560, 300], [N, 'An elephant!', 560, 300], [LAST, 'On a skateboard!', -560, 300]];
/** Somebody has begun already when you come. */
const BEGUN = 5;
const FILL = `<path d="M${DOTS.map((p) => p.join(' ')).join('L')}Z" fill="#9db4d6" stroke="#9db4d6" stroke-width="14" stroke-linejoin="round"/>`;
const EAR = 'M44 96c-66-18-118 32-104 100 10 48 74 62 104 22 22-30 26-86 0-122z';
const HATS = [
  ['a party hat', '<path d="M-34 0L6-92 40 6z" fill="#ff5d8f"/><path d="M-20-32l44 6M-6-64l26 6" stroke="#fff" stroke-width="8"/><circle cx="6" cy="-94" r="13" fill="#ffd34d"/>'],
  ['a cowboy hat', '<path d="M-78-8q40 20 78 14t78-22q-6 34-78 34T-78-8z" fill="#8a5a2b"/><path d="M-40 4q-4-62 20-66 20 10 40-4 24 4 24 66-40 12-84 4z" fill="#a8703a"/><path d="M-41-6q42 12 84-4v12q-42 14-84 4z" fill="#ffd34d"/>'],
  ['a chef’s hat', '<path d="M-36 4v-34q-30-6-20-34 12-22 34-12 12-26 40-18 24 8 20 26 28 0 24 26-6 16-24 16v28q-36 14-74 2z" fill="#fff"/><path d="M-36 4v-14q38 12 74-2v14q-36 14-74 2z" fill="#dfe6f2"/>'],
];
const ART = `<path d="M-1300 0h2600v${H}h-2600z" fill="var(--paper)"/>${range(14, (i) => `<path d="M-1300 ${36 + i * 36}h2600" stroke="var(--rule)" stroke-width="1.500"/>`).join('')}<path d="M-1300 6h2600" stroke="var(--hole)" stroke-width="8" stroke-dasharray="6 26"/>
  <g class="dt-all" transform="translate(0 50)"><g class="dt-done"><g class="dt-col">${FILL}<path d="${EAR}" fill="#7f98bf"/><path d="M196 214q40 60 100 46" fill="none" stroke="#7f98bf" stroke-width="7" stroke-linecap="round"/><path d="M150 244q-8 46 22 58 6-26 22-44z" fill="#fff"/><ellipse cx="132" cy="196" rx="20" ry="12" fill="#ff9db4" opacity=".7"/><path d="M72 392h74M-186 392h76" stroke="#7f98bf" stroke-width="10" stroke-linecap="round"/><path d="M-330 392q22 24 46 24h560q26 0 46-26" fill="none" stroke="#ff7a3d" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>${[-216, 206].map((x) => `<g transform="translate(${x} 440)"><circle r="19" fill="#ffd34d"/><circle r="7" fill="#b8860b"/></g>`).join('')}</g><g class="dt-eye"><circle cx="134" cy="136" r="9" fill="#1d2438"/><circle cx="137" cy="133" r="3" fill="#fff"/></g></g>
  <path class="dt-line" fill="none" stroke="var(--ink)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path class="dt-line2" fill="none" stroke="var(--ink)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
  <g class="dt-dots">${ALL.map(([x, y], i) => { const [cx, cy] = i < N ? [20, 220] : [0, 330], a = Math.atan2(y - cy, x - cx); return `<g class="dt-d"><circle cx="${x}" cy="${y}" r="6"/><text x="${(x + Math.cos(a) * 21).toFixed(0)}" y="${(y + Math.sin(a) * 19 + 5).toFixed(0)}" text-anchor="middle" font-size="14.500" font-weight="600">${i + 1}</text></g>`; }).join('')}</g>
  <g class="dt-hat" transform="translate(112 52)">${HATS.map(([, art]) => `<g>${art}</g>`).join('')}</g>
  <g class="dt-pen"><path d="M0 0l10-26 14 6z" fill="#f3d9b0"/><path d="M0 0l4-10 5 2z" fill="#22262f"/><path d="M10-26l46-118 14 6L24-20z" fill="#3f7be0"/><path d="M56-144l5-13q8-4 14 6l-5 13z" fill="#ff9db4"/></g></g>
  ${[[-560, 3, 1], [-420, 12, 0.86], [-760, 21, 0.94], [-930, 27, 0.9], [560, 8, 1], [430, 17, 0.84], [740, 30, 0.94], [930, 6, 0.9]].map(([x, n, k], i) => `<g transform="translate(${x} ${H + 116}) scale(${(k * 1.15).toFixed(2)})"><g class="dt-p" style="--i:${(hash(n, 2) * 5).toFixed(1)}" data-i="${i}">${guest(n)}</g></g>`).join('')}`;
const SAYS = ['<b>Somebody else put the dots there.</b> You only draw the line.', '<b>You drew that.</b> It works, so make it a little more yours.', ...HATS.map(([name]) => `<b>With ${name}.</b> That was your idea, and this one is yours.`)];

export const html = `${stage('dt', H, ART, GUESS.map(([, text, x, y], i) => quote(text, x, y, i === 3 ? 'dt-g dt-last' : 'dt-g')).join(''))}
  <div class="dt-k">${keys('Draw it', ['Draw on', 'Give it a hat'], -1).replaceAll(' aria-pressed="false"', '')}</div>${say(SAYS)}`;

export function mount(host) {
  const el = host.querySelector('.dt'), $ = (s) => el.querySelector(s), svg = $('.sg__w > svg'), line = $('.dt-line'), board = $('.dt-line2'), dots = [...el.querySelectorAll('.dt-d')], pen = $('.dt-pen'), done = $('.dt-done'), hatG = $('.dt-hat'), hats = [...hatG.children], guesses = [...el.querySelectorAll('.dt-g')], [draw, give] = host.querySelectorAll('.sg-k button'), text = host.querySelector('.sg-say span');
  // `at` is how far the line is, in dots; `to` is how far it should get. Whoever draws it himself is followed only up to where he is.
  let at = STILL ? LAST : BEGUN, to = STILL ? LAST : BEGUN + 2, own = 0, hat = STILL ? 0 : -1, hatAt = -9, since = STILL ? 9 : 0;
  const where = (v) => { const i = clamp(Math.floor(v), 0, LAST - 1), k = v - i, a = ALL[i], b = i + 1 === N ? DOTS[0] : ALL[i + 1] || ALL[i]; if (i === N - 1 && k > 0.5) { const q = (k - 0.5) * 2, c = ALL[N]; return [DOTS[0][0] + (c[0] - DOTS[0][0]) * q, DOTS[0][1] + (c[1] - DOTS[0][1]) * q, true]; } const s = i === N - 1 ? k * 2 : k; return [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]; };
  const path = (list, head) => `M${[...list, ...(head ? [head] : [])].map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`;
  function frame(t, dt) {
    const speed = own > 0 ? 18 : 12.5; own -= dt; at = Math.min(at + dt * speed, to, LAST); if (own <= 0 && to < LAST) to = LAST;
    const v = Math.max(1, at) - 1, full = at >= LAST - 0.01, [x, y, air] = where(v), n = Math.floor(v) + 1; since = full ? since + dt : 0;
    line.setAttribute('d', v < N - 1 ? path(DOTS.slice(0, n), [x, y]) : v < N - 0.5 ? path(DOTS, [x, y]) : `${path(DOTS)}Z`); board.setAttribute('d', v > N ? path(BOARD.slice(0, Math.min(4, n - N)), full ? null : [x, y]) : 'M0 0');
    dots.forEach((d, i) => { const s = i < n ? 'past' : i === n && !full ? 'next' : ''; if (d.dataset.s !== s) d.dataset.s = s; });
    pen.style.opacity = full && since > 0.5 ? 0 : 1; pen.setAttribute('transform', `translate(${(x + Math.sin(t * 40) * (full ? 0 : 1)).toFixed(1)} ${(y - (air ? 22 : 0)).toFixed(1)}) rotate(${(Math.sin(t * 9) * (full ? 0 : 3)).toFixed(1)})`);
    const col = STILL ? 1 : outExpo((since - 0.25) / 0.7); done.style.opacity = col; el.toggleAttribute('data-full', full && since > 0.25);
    if (!STILL && full && since > 2 && hat < 0) wear(0);
    const drop = STILL ? 1 : clamp((t - hatAt) / 0.4), land = (1 - ease(drop)) * -170 + Math.sin(clamp((t - hatAt - 0.36) / 0.3) * Math.PI) * -12; hats.forEach((g, i) => { g.style.visibility = i === hat ? '' : 'hidden'; if (i === hat) g.setAttribute('transform', `translate(0 ${land.toFixed(1)}) rotate(${(-8 + (1 - drop) * 40).toFixed(1)})`); });
    guesses.forEach((g, i) => { const next = GUESS[i + 1]?.[0] ?? 99; on(g, 'data-on', i < 3 ? at >= GUESS[i][0] && at < Math.min(next + 1, LAST) : full && since > 0.4 && since < 6); }); on(guesses[2], 'data-on', at >= N && (!full || since < 6));
    tell(text, hat >= 0 && full ? SAYS[2 + hat] : full ? SAYS[1] : SAYS[0]);
    if (!STILL && own <= 0 && since > 8.5) { at = BEGUN; to = LAST; since = 0; hat = -1; own = 0; }
  }
  let clock = 0; const wear = (i) => { hat = i; hatAt = clock; };
  draw.onclick = () => { if (at >= LAST - 0.01) { at = STILL ? LAST : 0; hat = STILL ? 0 : -1; since = STILL ? 9 : 0; } to = Math.min(LAST, Math.floor(at) + 5); own = 2.2; if (STILL) { at = LAST; frame(0, 0); } };
  give.onclick = () => { if (at < LAST) { at = to = LAST; } own = 8; since = Math.max(since, 0.9); wear((hat + 1) % HATS.length); if (STILL) frame(0, 0); };
  // Or take the pencil: the line follows as long as you find the next dot.
  svg.style.pointerEvents = 'auto'; svg.addEventListener('pointermove', (e) => { if (STILL || at >= LAST) return; const m = $('.dt-all').getScreenCTM(), x = (e.clientX - m.e) / m.a, y = (e.clientY - m.f) / m.d, i = Math.min(LAST - 1, Math.floor(at)); for (let k = i; k < Math.min(LAST, i + 3); k++) if (Math.hypot(ALL[k][0] - x, ALL[k][1] - y) < 34) { to = Math.max(to === LAST && own <= 0 ? 0 : to, k + 1); own = 3; } });
  inside(el); frame(0, 0); timeline({ el, frame(t, dt) { clock = t; frame(t, dt); } });
}
