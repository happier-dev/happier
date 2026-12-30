// The balloon artist at a fair. A child wants something that isn't on the list ("one with croissants"), and it squeaks a little, and there it is. No card
// for what you want to know? Say it, and an agent makes one.
import { STILL, TAU, clamp, ease, timeline } from '../scene.js';
import { keys, move, person, put, quote, range, robot, say, somebody, stage, tell, words } from '../store/parts.js';

const H = 480, FLOOR = 430, N = 7;
/** Seven pieces of one long balloon: where each lies at the end, [x, y, turn, length, thickness], around 0 0. */
const arc = (r, a0, a1, w) => range(N, (i) => { const a = a0 + ((a1 - a0) * i) / (N - 1); return [Math.cos(a) * r, Math.sin(a) * r, (a * 360) / TAU + 90, (Math.abs(a1 - a0) * r) / (N - 1) + 13, w(i)]; });
const SHAPES = [
  { id: 'croissant', hue: '#e9a14a', dark: '#c47a26', at: arc(56, Math.PI * 1.06, Math.PI * 1.94, (i) => [26, 36, 46, 52, 46, 36, 26][i]), dy: 30 },
  { id: 'flower', hue: '#e8577e', dark: '#bb3459', at: [...range(6, (i) => { const a = (i / 6) * TAU - Math.PI / 2; return [Math.cos(a) * 37, Math.sin(a) * 37, (a * 360) / TAU, 50, 36]; }), [0, 0, 0, 34, 34]], heart: '#ffd23f', dy: 0 },
  { id: 'umbrella', hue: '#4f8fe0', dark: '#2f68b4', at: [[-58, 12, 62, 46, 30], [-34, -16, 28, 48, 32], [0, -28, 0, 50, 34], [34, -16, -28, 48, 32], [58, 12, -62, 46, 30], [0, 22, 90, 58, 15], [10, 54, 20, 36, 15]], dy: -8 },
];
const ORDERS = [
  { say: '“One with croissants!”', want: 'How many croissants are left', n: '38', unit: 'croissants left', key: 'Croissants' },
  { say: '“One for the party!”', want: 'How long until the summer party', n: '12', unit: 'days to the party', key: 'The party' },
  { say: '“One for the rain!”', want: 'Whether it rains on the terrace', n: '18:00', unit: 'dry until then', key: 'The rain' },
];
const lines = ORDERS.map((o) => `<b>${o.want}.</b> The agent makes the card, you look at it, and it hangs on your Home.`);
const piece = (i) => { const s = SHAPES[0], [x, y, a, l, w] = s.at[i]; return `<g class="bn-p" transform="translate(${x} ${y}) rotate(${a})"><rect x="${-l / 2}" y="${-w / 2}" width="${l}" height="${w}" rx="${Math.min(l, w) / 2}" fill="${s.hue}" stroke="${s.dark}" stroke-width="2.500"/><path class="bn-l" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".65"/></g>`; };
const done = (s, x, y, k = 0.52) => `<g transform="translate(${x} ${y + s.dy * k}) scale(${k})">${s.at.map(([px, py, a, l, w], i) => `<g transform="translate(${px} ${py}) rotate(${a})"><rect x="${-l / 2}" y="${-w / 2}" width="${l}" height="${w}" rx="${Math.min(l, w) / 2}" fill="${s.heart && i === 6 ? s.heart : s.hue}" stroke="${s.dark}" stroke-width="2.500"/></g>`).join('')}</g>`;
const KIDS = [[-300, 7, null], [-440, 12, 1], [-590, 4, 0], [-760, 10, 2], [-930, 15, 1], [-1110, 6, 0], [360, 13, 2], [520, 9, 0], [700, 3, 1], [880, 11, 2], [1060, 16, 0], [1230, 8, 1]];
const kid = ([x, n, s], i) => `<g class="bn-k" data-i="${i}"><g>${s === null ? '' : `<path d="M${x + 30} ${FLOOR - 92}Q${x + 44} ${FLOOR - 140} ${x + 38} ${FLOOR - 176}" fill="none" stroke="#fff" stroke-width="2.500"/>${done(SHAPES[s], x + 38, FLOOR - 206)}`}${put(person(somebody(n), { full: true, arm: s === null ? 'hold' : 'up' }), x - 43, FLOOR + 6 + (i % 2) * 10, 86, 172)}</g></g>`;
const FAIR = `<path d="M-2600 0h5200v${FLOOR - 40}h-5200z" fill="var(--sky)"/><g transform="translate(560 ${FLOOR - 40})"><path d="M-190 0q10-220 190-250 180 30 190 250z" fill="var(--tent)"/><path d="M-110 0q10-190 110-250 100 60 110 250h-66q-4-150-44-250-40 100-44 250z" fill="#fff" opacity=".85"/><path d="M0-250v-40l34 12-34 14" fill="#e8577e" stroke="#8a5f41" stroke-width="4"/></g><g class="bn-wheel" transform="translate(-700 170)"><circle r="150" fill="none" stroke="var(--steel)" stroke-width="7"/><g>${range(8, (i) => `<path d="M0 0L${(150 * Math.cos((i / 8) * TAU)).toFixed(0)} ${(150 * Math.sin((i / 8) * TAU)).toFixed(0)}" stroke="var(--steel)" stroke-width="4"/>`).join('')}</g>${range(8, (i) => `<g class="bn-gon" transform="translate(${(Math.cos((i / 8) * TAU) * 150).toFixed(0)} ${(Math.sin((i / 8) * TAU) * 150).toFixed(0)})"><path d="M-20 0h40l-5 26h-30z" fill="${['#e8577e', '#f4b942', '#4aa79a', '#5b82f2'][i % 4]}"/><path d="M-22 0q22-26 44 0z" fill="#fff"/></g>`).join('')}<path d="M0 0L-80 222M0 0L80 222" stroke="var(--steel)" stroke-width="9"/></g>
  <path d="M-2600 ${FLOOR - 42}h5200v120h-5200z" fill="var(--grass)"/><path d="M-1300 26${range(7, () => 'q186 60 372 0').join('')}" fill="none" stroke="var(--steel)" stroke-width="3"/>${range(42, (i) => { const k = ((i % 6) + 0.5) / 6, x = -1300 + (Math.floor(i / 6) + k) * 372, y = 26 + 120 * k * (1 - k); return `<path d="M${x - 15} ${y}h30l-15 28z" fill="${['#e8577e', '#fff', '#f4b942', '#4aa79a'][i % 4]}"/>`; }).join('')}`;
const CARD = `<g class="bn-card" transform="translate(236 88)"><path d="M-18 84h36L0 104z" fill="var(--paper)"/><rect x="-108" y="-14" width="216" height="100" rx="16" fill="var(--paper)"/>${words(0, 36, '38', { size: 38, weight: 600, fill: 'var(--ink)', cls: 'bn-n' })}${words(0, 64, 'croissants left', { size: 17, weight: 500, fill: 'var(--dim)', cls: 'bn-u' })}</g>`;

export const html = `${stage('bn', H, `${FAIR}${KIDS.map(kid).join('')}<g class="bn-me">${put(robot('claude'), -76, FLOOR + 8, 152, 198)}<path d="M-34 ${FLOOR - 92}h68v70q-34 14-68 0z" fill="#fff"/><path d="M-20 ${FLOOR - 58}h40v24h-40z" fill="#f4b942"/></g><g class="bn-arms"><path fill="none" stroke="#e5794e" stroke-width="13" stroke-linecap="round"/><path fill="none" stroke="#e5794e" stroke-width="13" stroke-linecap="round"/></g><g class="bn-all" transform="translate(0 191) scale(1.4)">${range(N, piece).join('')}</g>${CARD}`, quote(ORDERS[0].say, -290, 176, 'bn-q', true))}
  ${keys('What you ask for', ORDERS.map((o) => o.key))}${say(lines)}`;

/** Seconds: the child says it, the balloon is blown up, twisted, the card is there, the next child. */
const T = { blow: 0.35, long: 1.15, twist: 2.1, card: 2.2, end: 6 };
export function mount(host) {
  const el = host.querySelector('.bn'), $ = (s) => el.querySelector(s), all = $('.bn-all'), bits = [...el.querySelectorAll('.bn-p')], arms = [...el.querySelectorAll('.bn-arms path')], cardEl = $('.bn-card'), num = $('.bn-n'), unit = $('.bn-u'), q = $('.bn-q'), kids = [...el.querySelectorAll('.bn-k > g')], gons = [...el.querySelectorAll('.bn-gon')], buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span');
  let n = 0, since = STILL ? 5 : 0.1, hold = 0;
  const pick = (i) => { n = i; const o = ORDERS[i], s = SHAPES[i]; q.textContent = o.say; num.textContent = o.n; unit.textContent = o.unit; tell(text, lines[i]); buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); bits.forEach((b, k) => { const r = b.firstElementChild; r.setAttribute('fill', s.heart && k === 6 ? s.heart : s.hue); r.setAttribute('stroke', s.dark); r.setAttribute('stroke-width', '2.500'); }); };
  buttons.forEach((b, i) => { b.onclick = () => { pick(i); since = STILL ? 5 : 0; hold = 4; if (STILL) draw(0); }; });
  function draw(t) {
    const s = since, shape = SHAPES[n], blow = clamp((s - T.blow) / (T.long - T.blow)), LX = 0, LY = 176, squeak = s > T.long && s < T.twist ? Math.sin(t * 46) * 3 : 0;
    all.style.opacity = s < T.blow ? 0 : 1; all.setAttribute('transform', `translate(${(LX + squeak).toFixed(1)} ${(LY + shape.dy * 1.3 + Math.sin(t * 2) * 3 - ease((s - T.twist) * 2) * 24).toFixed(1)}) scale(${(1.4 + Math.sin(clamp((s - T.twist) / 0.3) * Math.PI) * 0.12).toFixed(3)})`);
    // First one long balloon that grows from the pump, then every piece turns into its place, one shortly after the other.
    bits.forEach((b, i) => { const k = ease((s - T.long - i * 0.075) / 0.5), [x, y, a, l, w] = shape.at[i], full = 46, x0 = (i - 3) * (full - 6) * (0.25 + blow * 0.75), l0 = full * (0.35 + blow * 0.65), w0 = 9 + blow * 17 * (blow > (i + 1) / (N + 1) || blow === 1 ? 1 : 0.35), L = l0 + (l - l0) * k, W = w0 + (w - w0) * k; move(b, x0 + (x - x0) * k, y * k, a * k); const r = b.firstElementChild; r.setAttribute('x', (-L / 2).toFixed(1)); r.setAttribute('y', (-W / 2).toFixed(1)); r.setAttribute('width', L.toFixed(1)); r.setAttribute('height', W.toFixed(1)); r.setAttribute('rx', (Math.min(L, W) / 2).toFixed(1)); b.lastElementChild.setAttribute('d', `M${(-L / 4).toFixed(1)} ${(-W / 4).toFixed(1)}h${(L / 5).toFixed(1)}`); });
    const reach = s < T.long ? 150 * (0.3 + blow * 0.7) : s < T.twist ? 60 + Math.sin(t * 15) * 26 : 40; [-1, 1].forEach((k, i) => arms[i].setAttribute('d', `M${k * 34} ${FLOOR - 78}Q${k * (92 + reach * 0.2)} ${FLOOR - 120} ${(k * reach).toFixed(1)} ${(LY + 44 + (s < T.long ? -16 : Math.sin(t * 15 + i * 2) * 9 * (s < T.twist ? 1 : 0))).toFixed(1)}`));
    const c = ease((s - T.card) / 0.35); cardEl.style.opacity = c; move(cardEl, 236, 88 + (1 - c) * 24, 0, 0.8 + c * 0.2);
    q.toggleAttribute('data-on', s < T.long + 0.5); kids.forEach((k, i) => { const jump = i === 0 ? (s > T.twist && s < T.twist + 1.6 ? Math.abs(Math.sin(t * 8)) * 20 : 0) : Math.max(0, Math.sin(t * 2.2 + i * 1.9)) ** 6 * 12; k.setAttribute('transform', `translate(0 ${(-jump).toFixed(1)})`); });
    gons.forEach((g, i) => { const a = (i / 8) * TAU + t * 0.22; move(g, Math.cos(a) * 150, Math.sin(a) * 150); });
  }
  pick(0); draw(0);
  timeline({ el, frame(t, dt) { if (STILL) { draw(0); return; } since += dt; if (since > T.end + hold) { since = 0; hold = 0; pick((n + 1) % 3); } draw(t); } });
}
