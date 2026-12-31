// Too many cooks. Ten of them at one pot: what one throws in, all of them taste, and three have salted it already. A pot each, and at the end everything is poured
// into one bowl. A glass booth each, and whatever burns in there, burns in there. Or the head cook says who cooks how. (One folder · a worktree each · a sandbox
// or a computer each · the lead decides.)
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { TEN, at, bot, keys, line, moved, on, put, quote, say, stage } from './parts.js';

const X = TEN.map((_, i) => (i - 4.5) * 114), HALF = 57, TOP = 352, BASE = 446, LEAD = 4;
/** Between two of them: `gap` 1 makes it two pots, `wall` 1 lets the glass down. `pour`: whose soup goes into the bowl. `fire`: what burns. */
const WAYS = [
  { gap: () => 0, wall: () => 0, pour: () => false, fire: -1, says: '<b>One folder.</b> What one of them puts in, everybody has at once.' },
  { gap: () => 1, wall: () => 0, pour: () => true, fire: -1, says: '<b>A worktree each.</b> Nobody touches yours. At the end you put them together.' },
  { gap: () => 1, wall: () => 1, pour: () => false, fire: 2, says: '<b>A sandbox or a computer each.</b> What burns in there stays in there.' },
  { gap: (i) => (i > 2 ? 1 : 0), wall: (i) => (i > 5 ? 1 : 0), pour: (i) => i > 3 && i < 7, fire: 7, says: '<b>The lead decides.</b> Who belongs together shares a pot, and who tries something wild gets a booth.' },
];
const SAYS = WAYS.map((w) => w.says), SOUP = ['#e2783c', '#7fae4a', '#d8483b', '#e8bf4b', '#9a6fc0', '#4fa39a', '#e58a5f', '#c2557e', '#6b8fd6', '#d9a13a'], ALL = '#d9713b';
/** What everybody is about to throw in. */
const THINGS = ['<path d="M-9-14h18l-3-8h-12z" fill="#c9ccd6"/><rect x="-9" y="-14" width="18" height="26" rx="3" fill="#fff"/><path d="M-5-2h10" stroke="#4f7fae" stroke-width="4"/>', '<path d="M-14 6c8-22 24-20 26-14-8 10-16 16-26 14z" fill="#d8483b"/><path d="M12-8q6-2 6-8" fill="none" stroke="#4f8a4a" stroke-width="3.500"/>', '<path d="M-16 0q14-14 26 0-12 14-26 0z" fill="#8fb3c9"/><path d="M8 0l12-8v16z" fill="#8fb3c9"/><circle cx="-8" cy="-2" r="2" fill="#1d2433"/>', '<path d="M-10 12L4-10l8 6z" fill="#ee8a3c"/><path d="M8-8l4-10M9-7l10-6" stroke="#5d8f4a" stroke-width="4" stroke-linecap="round"/>'];
const HAT = (tall) => `<g transform="translate(50 14)"><path d="M-23-6h46v13h-46z" fill="#fff"/><path d="M-23-5${tall ? 'c-6-14-2-42 6-52 8-9 26-9 34 0 8 10 12 38 6 52' : 'c-16-6-14-26 2-27 4-12 38-12 42 0 16 1 18 21 2 27'}z" fill="#fff"/><path d="M-23-3h46" stroke="#d6dae4" stroke-width="3"/>${tall ? '<path d="M-10-10v-32M2-10v-36M12-10v-30" stroke="#e3e6ee" stroke-width="3"/>' : ''}</g>`;
const APRON = '<path d="M33 78h34l4 34H29z" fill="#fff"/>';
const cook = (id, i) => bot(id, `${APRON}${HAT(i === LEAD)}<g class="ck-arm"><path d="M83 95L74 150" stroke="#b98146" stroke-width="6" stroke-linecap="round"/><ellipse cx="73" cy="154" rx="9" ry="6" fill="#a06c36"/></g>`);
const n = (v) => v.toFixed(1);
/** One pot, or a tenth of the big one: its soup, body, shade and rim. `l` and `r`: how far it is parted from its neighbours. */
function pot(i, l, r, t) {
  const x = X[i], a = x - HALF + l * 8, b = x + HALF - r * 8, rough = (1 - l * r) * 5 + 1.6, wave = (p) => TOP + 9 + Math.sin(p * 0.045 + t * 5) * rough * 0.6, rl = l * 14, rr = r * 14;
  return [`M${n(a)} ${n(wave(a))}Q${n((a + b) / 2)} ${n(2 * wave(x) - (wave(a) + wave(b)) / 2)} ${n(b)} ${n(wave(b))}V${TOP + 30}H${n(a)}z`,
    `M${n(a)} ${TOP + 16}H${n(b)}V${n(BASE + 2 - rr)}Q${n(b)} ${BASE + 2} ${n(b - rr)} ${BASE + 2}H${n(a + rl)}Q${n(a)} ${BASE + 2} ${n(a)} ${n(BASE + 2 - rl)}z`,
    `M${n(a)} ${TOP + 30}H${n(b)}v9H${n(a)}z`, `M${n(a - l * 5)} ${TOP + 14}H${n(b + r * 5)}v11H${n(a - l * 5)}z${l > 0.5 ? `M${n(a - 12)} ${TOP + 40}h12v9h-12z` : ''}${r > 0.5 ? `M${n(b)} ${TOP + 40}h12v9h-12z` : ''}`];
}
/** How it stands without a script: the lead has decided. */
const LAST = WAYS[3], parted = (i) => [i ? LAST.gap(i - 1) : 1, i < 9 ? LAST.gap(i) : 1], POTS = X.map((_, i) => pot(i, ...parted(i), 0)), SHARES = X.map((_, i) => parted(i).includes(0)), boxed = (i) => (i ? LAST.wall(i - 1) : LAST.wall(0)) * (i < 9 ? LAST.wall(i) : LAST.wall(8));
const pan = (x, y, s, c) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0-34V-8" stroke="${c}" stroke-width="7" stroke-linecap="round"/><circle r="24" cy="16" fill="${c}"/><circle r="17" cy="16" fill="rgba(255, 255, 255, .12)"/></g>`;
const BACK = `<path d="M-1300-60h2600v660h-2600z" fill="var(--wall)"/><g stroke="var(--grout)" stroke-width="2">${Array.from({ length: 9 }, (_, i) => `<path d="M-1300 ${150 + i * 38}h2600"/>`).join('')}${Array.from({ length: 44 }, (_, i) => `<path d="M${-1290 + i * 60} 150v320"/>`).join('')}</g><path d="M-1300-60h2600v210h-2600z" fill="var(--upper)"/><path d="M-1300 144h2600v10h-2600z" fill="var(--rail)"/>
  <path d="M-1300 62h2600" stroke="var(--rail)" stroke-width="7"/>${[-1180, -1080, -960, -840, -690, 610, 730, 860, 980, 1090, 1200].map((x, i) => pan(x, 96, 0.9 + (i % 3) * 0.16, ['#b5653f', '#59627a', '#8a94a8'][i % 3])).join('')}
  <g transform="translate(-440 24)"><path d="M0 0h170v104H0z" fill="var(--sky)"/><path d="M0 74q40-26 80-8t90-10v48H0z" fill="var(--hill)"/><path d="M0 0h170v104H0zM85 0v104" fill="none" stroke="var(--rail)" stroke-width="8"/></g><g transform="translate(330 78)"><circle r="37" fill="#fff" stroke="var(--rail)" stroke-width="6"/><path d="M0 0v-23M0 0l15 9" stroke="#2c2f45" stroke-width="4" stroke-linecap="round"/></g>`;
const FRONT = `<path d="M-1300 ${BASE}h2600v160h-2600z" fill="var(--counter)"/><path d="M-1300 ${BASE}h2600v11h-2600z" fill="var(--top)"/>${Array.from({ length: 20 }, (_, i) => `<path d="M${-1270 + i * 130} ${BASE + 26}h104v90h-104z" fill="none" stroke="var(--panel)" stroke-width="3"/><path d="M${-1232 + i * 130} ${BASE + 42}h28" stroke="var(--panel)" stroke-width="5" stroke-linecap="round"/>`).join('')}`;
const GLASS = '<svg viewBox="0 0 12 460" aria-hidden="true"><path d="M0 0h12v460H0z" fill="rgba(210, 240, 250, .55)"/><path d="M0 0h2.500v460H0z" fill="rgba(255, 255, 255, .95)"/></svg>';
const FLAME = '<path class="ck-f" d="M-34 0C-58-46-20-58-26-96-4-82 0-62 2-54 8-72 4-94 18-112 22-84 52-60 38-22 36-10 34-4 30 0z" fill="#f2762e"/><path class="ck-f ck-f--2" d="M-20 0C-34-28-10-36-10-58 4-46 6-36 8-32 12-42 12-50 18-58 22-42 34-24 22 0z" fill="#ffd45a"/>';

export const html = `<div class="ck" data-way="3">${stage(560, BACK, `
    ${X.map((x, i) => moved(put('ck__room', x, BASE, HALF * 2, `<svg viewBox="0 0 114 460" aria-hidden="true"><path d="M0 0h114v460H0z" fill="rgba(200, 236, 248, .2)"/><path d="M14 0l34 0-34 460h-14V300z" fill="rgba(255, 255, 255, .14)"/><path class="ck-smoke"${i === LAST.fire ? '' : ' style="opacity:0"'} d="M0 0h114v262q-18 26-38 6t-38 8-38-10z" fill="#5b5563"/></svg>`, ` data-i="${i}"`), `opacity:${boxed(i)}`)).join('')}
    ${X.map((x, i) => put('ck__c', x, 376, 104, cook(TEN[i], i), ` data-i="${i}"`)).join('')}
    <svg class="pa-v ck__soup" viewBox="-1300 0 2600 560" aria-hidden="true">${X.map((_, i) => `<g class="ck-in" style="--c:${SOUP[i]}"><path d="${POTS[i][0]}"${SHARES[i] ? ` style="fill:${ALL}"` : ''}/></g>`).join('')}${POTS.map(([, ...d]) => `<g class="ck-pot">${d.map((p) => `<path d="${p}"/>`).join('')}</g>`).join('')}${WAYS.some((w) => w.fire >= 0) ? `<g class="ck-fire" style="opacity:1;transform:translate(${X[LAST.fire]}px, ${TOP + 16}px) scale(.74, .8)">${FLAME}</g>` : ''}</svg>
    ${THINGS.map((d, i) => `<i class="pa-p ck__x" style="left:-24px;top:0;width:48px" data-i="${i}"><svg viewBox="-24 -24 48 48" aria-hidden="true">${d}</svg></i>`).join('')}
    ${X.slice(1).map((x, i) => moved(put('ck__w', x - HALF, BASE, 11, GLASS), `transform:translateY(${LAST.wall(i) ? 0 : -480}px)`)).join('')}${[X[0] - HALF, X[9] + HALF].map((x, i) => moved(put('ck__w ck__w--end', x, BASE, 11, GLASS), `transform:translateY(${i ? 0 : -480}px)`)).join('')}
    ${quote('ck__q', X[7] + 24, 206, 'I put some salt in.')}${quote('ck__q', X[4] + 18, 178, 'So did I.')}${quote('ck__q', X[1] + 20, 206, 'Me, too.')}${quote('ck__q', X[6] + 18, 206, 'Nobody stirs in mine.')}${quote('ck__q', X[3] + 30, 206, 'All under control!')}${quote('ck__q', X[4] + 18, 178, 'You four, one pot. You three, one each.')}${quote('ck__q', X[7] + 26, 206, 'And me?')}`,
    `${FRONT}<g class="ck-bowl">${X.map((x, i) => `<path class="ck-s" stroke="${SOUP[i]}" pathLength="1" d="M${x} ${TOP + 6}C${x * 0.94} ${TOP - 74} ${x * 0.18} ${TOP - 40} ${((i - 4.5) * 17).toFixed(0)} 494"/>`).join('')}<path d="M-118 488h236q-6 66-78 68h-80q-72-2-78-68z" fill="#fff"/><path d="M-70 552h140l6 10H-76z" fill="#d6dae4"/><ellipse cy="488" rx="118" ry="15" fill="#e6e9f1"/><g class="ck-mix">${SOUP.map((c, i) => `<path d="M${-100 + i * 20} 488a10 8 0 0 1 20 0z" fill="${c}"/>`).join('')}<ellipse cy="489" rx="102" ry="9" fill="${ALL}"/></g></g>`)}
  ${keys('How they work together', ['One folder', 'A worktree each', 'A sandbox each', 'The lead decides'], 3)}${line(SAYS[3], SAYS)}</div>`;

const LEN = 5;
export function mount(host) {
  const el = host.querySelector('.ck'), $ = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], cooks = all('.ck__c'), arms = all('.ck-arm'), soups = all('.ck-in path'), pots = all('.ck-pot'), walls = all('.ck__w'), rooms = all('.ck__room'), smoke = all('.ck-smoke'), fire = $('.ck-fire'), things = all('.ck__x'), bowl = $('.ck-bowl'), mix = $('.ck-mix'), streams = all('.ck-s'), quotes = all('.ck__q'), buttons = all('.pa-k button'), text = $('.pa-say > span');
  let way = STILL ? 3 : 0, since = STILL ? 3 : 0, hold = 0; const gap = X.slice(1).map((_, i) => WAYS[way].gap(i)), wall = gap.map((_, i) => WAYS[way].wall(i)), ends = [0, 0]; let served = STILL ? 1 : 0, burns = STILL ? 1 : 0;
  const show = () => { el.dataset.way = way; press(buttons, way); say(text, SAYS[way]); };
  const go = (n, mine) => { way = n; since = STILL ? 3 : 0; hold = mine ? 4 : 0; served = burns = STILL ? 1 : 0; show(); if (STILL) frame(0, 1); };
  buttons.forEach((b, n) => { b.onclick = () => go(n, true); });
  function frame(t, dt) {
    since += dt; if (!STILL && since > LEN + hold) go((way + 1) % 4);
    const w = WAYS[way], k = STILL ? 1 : 1 - Math.exp(-dt * 8), v = since;
    gap.forEach((g, i) => { gap[i] += (w.gap(i) - g) * k; wall[i] += (w.wall(i) - wall[i]) * k; }); ends[0] = wall[0]; ends[1] = wall[8];
    const inside = X.map((_, i) => (i ? wall[i - 1] : wall[0]) * (i < 9 ? wall[i] : wall[8])), pours = X.map((_, i) => w.pour(i)), any = pours.some(Boolean);
    served += ((any && v > 1.1 ? 1 : 0) - served) * (STILL ? 1 : 1 - Math.exp(-dt * 5)); burns += ((w.fire >= 0 && v > 0.45 ? 1 : 0) - burns) * (STILL ? 1 : 1 - Math.exp(-dt * 7));
    X.forEach((_, i) => {
      const l = i ? gap[i - 1] : 1, r = i < 9 ? gap[i] : 1, [soup, ...parts] = pot(i, l, r, t); soups[i].setAttribute('d', soup); soups[i].style.fill = l * r < 0.5 ? ALL : ''; parts.forEach((d, k) => pots[i].children[k].setAttribute('d', d));
      const hot = i === w.fire, stir = Math.sin(t * (hot ? 11 : 4.4 + (i % 3) * 0.7) + i * 1.9); arms[i].style.transform = `rotate(${n(stir * 9 - 4)}deg)`; at(cooks[i], `translateY(${n(hot ? -Math.abs(Math.sin(t * 8)) * 8 * burns : Math.sin(t * 2 + i) * 1.6)}px) rotate(${n(stir * 1.4)}deg)`);
      rooms[i].style.opacity = inside[i].toFixed(2); smoke[i].style.opacity = hot ? (burns * inside[i]).toFixed(2) : 0; streams[i].style.strokeDashoffset = (pours[i] ? 1 - clamp(served * 1.3 - (i % 5) * 0.05) : 1).toFixed(3);
    });
    walls.forEach((g, i) => { const q = i < 9 ? wall[i] : ends[i - 9]; at(g, `translateY(${n((1 - q) * -480)}px)`); });
    fire.style.opacity = burns.toFixed(2); if (w.fire >= 0) fire.style.transform = `translate(${X[w.fire]}px, ${TOP + 16}px) scale(${n(0.74 + 0.1 * Math.sin(t * 19))}, ${(burns * (0.8 + 0.16 * Math.sin(t * 13))).toFixed(3)})`;
    at(bowl, `translateY(${n((1 - clamp(any ? (STILL ? 1 : v * 2.2 - 0.4) : 0)) * 100)}px)`); bowl.style.opacity = any ? 1 : 0; mix.style.opacity = served.toFixed(2);
    // Four of them throw something into the one pot, one after the other.
    things.forEach((g, i) => { const who = [7, 4, 1, 8][i], q = STILL ? 0 : clamp((v - 0.3 - i * 0.62) / 0.7); g.style.opacity = way === 0 && q > 0 && q < 0.93 ? 1 : 0; at(g, `translate(${n(X[who] + 30 - q * 20)}px, ${n(236 - Math.sin(q * Math.PI) * 78 + q * q * 118)}px) rotate(${n(q * 300 + hash(i) * 60)}deg)`); });
    const q = (i) => (STILL ? [way === 0, 0, way === 0, way === 1, way === 2, way === 3, 0][i] : [way === 0 && v > 0.5 && v < 4.7, way === 0 && v > 1.3 && v < 4.7, way === 0 && v > 2 && v < 4.7, way === 1 && v > 0.5 && v < 4.6, way === 2 && v > 0.7 && v < 4.6, way === 3 && v > 0.3 && v < 4.7, way === 3 && v > 1.4 && v < 4.7][i]); quotes.forEach((g, i) => on(g, 'data-on', q(i)));
  }
  show(); frame(0, 0); timeline({ el, frame });
}
