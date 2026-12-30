// A party, seen from behind the curtain, where somebody of ours is listening with a glass. Cards hang on two lines above the room and stay there: many, all
// alike, so nobody is the star. Below, the guests talk; point at anybody and you hear one more. The words and the small pictures are real (shared/said.js);
// the drawn guests are nobody in particular.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, hash, outExpo, timeline } from '../../scenes/scene.js';
import { EVERYBODY, said } from '../../shared/said.js';
import { figure } from './crew/parts.js';

const CUTS = ['short', 'bob', 'curls', 'bun', 'beanie', 'swoop', 'long', 'bald'], SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'], HAIR = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a', '#b9b3ad'];
const COAT = ['#e8a13a', '#3f9b74', '#4a7fd6', '#e07a6a', '#8d6bd1', '#2f9aa8', '#c05f8a', '#f0e2c4', '#d8574b', '#6f8f4e'];
const HEADS = CUTS.map((hair) => `<symbol id="pt-${hair}" viewBox="-60 -240 120 244" overflow="visible"><path d="M-34-104h68l5 200h-78z" fill="var(--c)"/><path d="M-31-134c-11 26-13 62-10 96M31-134c11 26 13 62 10 96" fill="none" stroke="var(--c)" stroke-width="17" stroke-linecap="round"/><circle cx="-41" cy="-34" r="8.500" fill="var(--s)"/><circle cx="41" cy="-34" r="8.500" fill="var(--s)"/>${figure({ hair, tint: 0, skin: 0, cloth: 'var(--c)' }, { legs: false }).replaceAll('#3b2a20', 'var(--k)').replaceAll('#f3cfb3', 'var(--s)')}<path d="M-31-112c-3 26-4 52-2 78M31-112c3 26 4 52 2 78" fill="none" stroke="#000" stroke-opacity=".16" stroke-width="3" stroke-linecap="round"/></symbol>`).join('');
const cup = (fill) => `<path d="M44-96q-16-8-18-30" transform="translate(2 -4)" fill="none" stroke="var(--c)" stroke-width="15" stroke-linecap="round"/><path d="M18-150h26l-4 34H22z" fill="${fill}"/><path d="M18-150h26l-1 7H19z" fill="#fff" opacity=".55"/><circle cx="29" cy="-124" r="8" fill="var(--s)"/>`;
/** What somebody has with them: a drink, a paper hat, a phone, a balloon. Most have nothing. */
const HAS = [cup('#f4694f'), '', '<path d="M-24-222L2-276l22 56q-22-8-48 2z" fill="#58b7d6"/><path d="M-15-240l28-9M-6-258l15-5" stroke="#ffd75e" stroke-width="6"/><circle cx="2" cy="-277" r="8" fill="#ffd75e"/>', '', cup('#58b7d6'), '<path d="M40-108q14-40 2-96" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2"/><path d="M42-288c26 0 32 22 28 42-4 22-18 36-28 40-10-4-24-18-28-40-4-20 2-42 28-42z" fill="#ef6b8a"/><path d="M30-266q2-10 10-12" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none" opacity=".7"/>', '', ''];
/** From the back of the room to the front: where they stand, how large, how far apart. */
const ROWS = [[344, 0.54, 66], [424, 0.7, 86], [530, 0.9, 114], [668, 1.14, 156]];
const GUESTS = ROWS.flatMap(([y, k, gap], r) => { const n = Math.ceil(1050 / gap), all = []; for (let i = -n; i <= n; i++) all.push({ x: (i + (r % 2) / 2 + (hash(i + 40, r) - 0.5) * 0.26) * gap, y: y + (hash(i + 40, r + 9) - 0.5) * 16 * k, k, r, n: i + n + r * 31 }); return all; });
const guest = ({ x, y, k, n }) => `<g class="pt__g" transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) scale(${k})" style="--s:${SKIN[Math.floor(hash(n, 31) * 6)]};--k:${HAIR[Math.floor(hash(n, 32) * 6)]};--c:${COAT[(n * 3 + Math.floor(hash(n, 33) * 3)) % 10]};--i:${(hash(n, 3) * 6).toFixed(1)}"><g><use href="#pt-${CUTS[(n * 3 + (n >> 3)) % 8]}" x="-60" y="-240" width="120" height="244"/>${HAS[Math.floor(hash(n, 21) * 13)] ?? ''}</g></g>`;
const ROOM = ROWS.map((_, r) => `<g class="pt__row pt__row--${r}">${GUESTS.filter((g) => g.r === r).map(guest).join('')}</g>`).join('');
/** Ours, with a glass at its ear. The curtain hangs in front of it. */
const SPY = '<svg class="pt__spy" viewBox="0 0 300 560" aria-hidden="true"><g class="pt__me"><path d="M96 300V262" stroke="#2c2f45" stroke-width="5"/><circle cx="96" cy="258" r="9" fill="#ffd34d"/><rect x="42" y="294" width="112" height="98" rx="32" fill="#ffd34d"/><rect x="54" y="308" width="88" height="70" rx="24" fill="#23263a"/><g class="pt__eye" fill="#fff"><circle cx="82" cy="338" r="7"/><circle cx="114" cy="338" r="7"/></g><path d="M86 356q12 10 24 0" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M58 396h76q14 0 14 18v110H44V414q0-18 14-18z" fill="#ffd34d"/><path d="M140 420q38-8 30-60" fill="none" stroke="#e9b92f" stroke-width="17" stroke-linecap="round"/><path d="M152 322l44-9v46l-44-9z" fill="#dff1f5" opacity=".9"/><circle cx="170" cy="354" r="11" fill="#2c2f45"/></g><path d="M-40-1400H62c18 420 34 900 8 1390 26 150-22 300 26 580H-40z" fill="var(--cur)"/><path d="M-6-1400v1390c14 180-18 360 8 580M28-1400q8 700 2 1390c20 170-20 340 18 580M52-1400q12 700 6 1390c22 160-20 320 22 580" fill="none" stroke="#000" stroke-opacity=".2" stroke-width="9"/></svg>';

/** Who is heard first, from left to right; the rest follow in an order that mixes languages, places and people we can't name. */
const FIRST = ['approving', 'haselmond', 'friction'];
/** What hangs on the lines. A narrower screen shows the first four or five of each, and the rest of them are in the room. */
const LINES = [['commute', 'theo', 'hazem', 'k394', 'selfhost', 'romain', 'beyond'], ['walking', 'mcp', 'will', 'onthego', 'tether', 'serge', 'minakoto']];
const line = (cards, i) => `<div class="ln ln--${i}"><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><path d="M0 1Q50 ${i ? 13 : 16} 100 1" fill="none" stroke="var(--wire)" stroke-width="2.500" vector-effect="non-scaling-stroke"/></svg><ul>${cards.map((who) => said(who, { tag: 'li' })).join('')}</ul></div>`;
export const html = ({ id, more }) => `${head({ id, more, h2: 'Overheard<br>at&nbsp;the&nbsp;party.', p: 'People who run their agents from trains, tents and long walks, in their own words. Point at anybody in the room and listen&nbsp;in.' })}
  ${LINES.map(line).join('\n  ')}
  <div class="pt"><svg class="pt__room" viewBox="-1000 0 2000 560" aria-hidden="true"><defs>${HEADS}</defs>${ROOM}</svg>
    ${FIRST.map((who, i) => `<div class="pt__b pt__b--${i}" data-on>${said(who)}</div>`).join('')}${SPY}</div>
  <div class="pt__do"><button type="button" class="act pt__next">Who else?</button><button type="button" class="pt__en" aria-pressed="false">All in English</button></div>`;

const STAY = 6.2;
export function mount(el) {
  const box = el.querySelector('.pt'), bubbles = [...box.querySelectorAll('.pt__b')], figures = [...box.querySelectorAll('.pt__g')], all = el.querySelector('.pt__en'), spy = box.querySelector('.pt__spy');
  const hung = [...el.querySelectorAll('.ln [data-said]')].filter((card) => card.offsetParent !== null).map((card) => card.dataset.said);
  const rest = EVERYBODY.filter((who) => !FIRST.includes(who) && !hung.includes(who)).map((who, i) => [hash(i, 11), who]).sort((a, b) => a[0] - b[0]).map((x) => x[1]), words = new Map(); let next = 0, english = false, W = 0, L = 0, u = 1, zones = 3, over = -1;
  const slots = bubbles.map((node, i) => ({ node, i, guest: -1, left: STAY * (0.55 + i * 0.33), held: false }));
  const place = () => { const r = box.getBoundingClientRect(); W = r.width; u = r.height / 560; zones = W < 700 ? 1 : W < 1020 ? 2 : 3; L = zones > 1 ? 186 * u : 0; slots.forEach((s) => { s.node.hidden = s.i >= zones; if (s.i < zones && s.guest >= 0) put(s); }); };
  const at = (g) => ({ x: W / 2 + GUESTS[g].x * u, top: (GUESTS[g].y - 246 * GUESTS[g].k) * u }), zoneOf = (g) => Math.min(zones - 1, Math.max(0, Math.floor(((at(g).x - L) / (W - L)) * zones)));
  function put(s) {
    const { x, top } = at(s.guest), w = s.node.offsetWidth, part = (W - L) / zones, pad = zones > 1 ? 10 : 16, from = L + s.i * part + pad, to = L + (s.i + 1) * part - w - pad, left = Math.max(from, Math.min(to, x - w * 0.36));
    s.node.style.cssText = `left:${left.toFixed(0)}px;top:auto;bottom:${Math.min(560 * u - top + 16, 560 * u - s.node.offsetHeight - 6).toFixed(0)}px;--tail:${Math.max(26, Math.min(w - 46, x - left)).toFixed(0)}px`;
  }
  const speak = (g, who) => {
    const s = slots[zoneOf(g)], before = s.guest; if (before === g && !who) { s.left = STAY; return; }
    if (!who) who = words.get(g) ?? rest[next++ % rest.length]; words.set(g, who);
    if (before >= 0) figures[before].removeAttribute('data-says'); s.guest = g; s.left = STAY; figures[g].setAttribute('data-says', '');
    s.node.innerHTML = said(who); const box_ = s.node.querySelector('input'); if (box_) box_.checked = english; put(s); s.node.removeAttribute('data-on'); void s.node.offsetWidth; s.node.setAttribute('data-on', '');
  };
  /** Somebody in this part of the room who can be seen well, and hasn't just spoken. */
  const pick = (zone, row) => { const can = GUESTS.map((_, g) => g).filter((g) => { const { x } = at(g); return zoneOf(g) === zone && x > (zones > 1 ? L + 40 : 90) && x < W - 50 && (row === undefined ? GUESTS[g].r > 0 && (zones > 1 || GUESTS[g].r < 3) : GUESTS[g].r === row) && !figures[g].hasAttribute('data-says'); }); return can[Math.floor(Math.random() * can.length)] ?? 0; };
  place(); FIRST.slice(0, zones).forEach((who, i) => { const spot = GUESTS.map((g, n) => n).filter((n) => GUESTS[n].r === (i === 1 || zones === 1 ? 2 : 3) && zoneOf(n) === i && at(n).x > 90).sort((a, b) => Math.abs(at(a).x - L - (i + 0.5) * ((W - L) / zones)) - Math.abs(at(b).x - L - (i + 0.5) * ((W - L) / zones)))[0]; speak(spot ?? pick(i), who); });
  rest.unshift(...FIRST.slice(zones));
  /** Whoever stands under the pointer; those in front come first. */
  const under = (e) => { const r = box.getBoundingClientRect(), x = (e.clientX - r.left - W / 2) / u, y = (e.clientY - r.top) / u; let hit = -1; GUESTS.forEach((g, n) => { if (Math.abs(x - g.x) < 42 * g.k && y > g.y - 236 * g.k && y < g.y) hit = n; }); return hit; };
  box.addEventListener('pointermove', (e) => { const inside = e.target.closest('.pt__b'); slots.forEach((s) => { s.held = s.node === inside; }); const g = inside || e.pointerType !== 'mouse' ? -1 : under(e); box.style.cursor = g >= 0 ? 'pointer' : ''; if (g === over) return; over = g; if (g >= 0) speak(g); });
  box.addEventListener('pointerleave', () => { over = -1; slots.forEach((s) => { s.held = false; }); });
  box.addEventListener('click', (e) => { if (e.target.closest('.pt__b')) return; const g = under(e); if (g >= 0) speak(g); });
  spy.addEventListener('pointerenter', () => spy.setAttribute('data-hide', '')); spy.addEventListener('pointerleave', () => spy.removeAttribute('data-hide'));
  let turn = 1; el.querySelector('.pt__next').onclick = () => { turn = (turn + 1) % zones; const g = pick(turn); words.delete(g); speak(g); slots[turn].node.setAttribute('role', 'status'); };
  all.onclick = () => { english = !english; all.setAttribute('aria-pressed', String(english)); for (const b of el.querySelectorAll('input')) b.checked = english; };
  addEventListener('resize', () => { clearTimeout(place.t); place.t = setTimeout(place, 120); });
  if (STILL) return;
  timeline({ el: box, frame(_, dt) { for (const s of slots.slice(0, zones)) { if (s.held || (over >= 0 && s.guest === over) || s.node.matches(':focus-within')) continue; s.left -= dt; if (s.left <= 0) { const g = pick(s.i); words.delete(g); speak(g); s.left = STAY + Math.random() * 1.5; } } } });
}
