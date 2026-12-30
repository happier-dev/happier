// A coffee stall on a desert island. It has everything but visitors: the ships go by, because its sign faces the wrong way. Turn it round
// and a search brings the first one; answer a question and an assistant sends the next; fire off a post and people row over by themselves.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { NETS, NORTH, bust, helper, keys, net, stands, told } from './parts.js';
import { somebody } from '../teams/people.js';

const SAYS = ['Its sign faced the wrong way. The agent turned it, and search can find it.', 'Assistants can read the page, so they can name it when somebody asks.', 'Written with you, and sent to every network once you say yes.'];
const PALM = `<g class="palm"><path d="M-6 0C-2-60-22-120 4-190l12 3C-2-122 20-62 14 0z" fill="#8a6242"/>${[20, 52, 84, 116, 148].map((y) => `<path d="M-4 ${-y}q8 5 17 0" fill="none" stroke="#6f4c32" stroke-width="3"/>`).join('')}
  <g class="crown" transform="translate(10 -190)">${[[-14, 1], [18, 1], [58, 0.86], [158, 0.9], [196, 1], [232, 0.8]].map(([r, s], i) => `<path transform="rotate(${r}) scale(${s} ${i > 2 ? -s : s})" d="M0 0C38-28 84-22 112 18 74 2 40 6 0 8z" fill="${i % 2 ? '#3f8f5a' : '#2f7a4b'}"/>`).join('')}<circle cx="-4" cy="8" r="8" fill="#6d4a2f"/><circle cx="10" cy="10" r="7" fill="#7d5636"/></g></g>`;
const STALL = `<g><path d="M-92 0v-112h184V0z" fill="#e9dcc3"/><path d="M-92 0v-46h184V0z" fill="#b5744a"/><path d="M-100-52h200v12h-200z" fill="#8f5836"/>${bust('priya', -34, -48, 84)}<g transform="translate(46 -52)"><path d="M-17 0v-38h34V0z" fill="#46505e"/><path d="M-11-31h22v11h-22z" fill="#9fb2c6"/><path d="M-5-17h10v8h-10z" fill="#242a33"/></g>
  <path d="M-108-112l12-40h192l12 40z" fill="#f4efe4"/>${[0, 1, 2, 3].map((i) => `<path d="M${-108 + i * 54}-112l${[12, 6, 0, -6][i]}-40h24l${[-3, 0, 3, 6][i]} 40z" fill="#c94f3d"/>`).join('')}${Array.from({ length: 8 }, (_, i) => `<path d="M${-108 + i * 27}-112h27a13.5 13 0 0 1-27 0z" fill="${i % 2 ? '#f4efe4' : '#c94f3d'}"/>`).join('')}${NORTH(0, -21, 1.35)}</g>`;
/** The two sides of the sign: what the sea sees, and the bare boards it saw before. */
const SIGN = `<g class="gi__sign"><path d="M-5 0v-108h10V0z" fill="#7a563a"/><g class="turn"><g class="front"><path d="M-62-126h124l20 25-20 25h-124z" fill="#fff6df" stroke="#7a563a" stroke-width="5" stroke-linejoin="round"/><text x="4" y="-92" text-anchor="middle">Coffee</text></g><g class="back"><path d="M-82-126h144v50h-144z" fill="#a67a54" stroke="#7a563a" stroke-width="5" stroke-linejoin="round"/><path d="M-80-109h140M-80-93h140" stroke="#8d6442" stroke-width="3"/><path d="M-40-126v50M30-126v50" stroke="#7a563a" stroke-width="8"/></g></g></g>`;
/** The ones that never stop, far out. */
const FAR = '<svg viewBox="0 0 60 48" aria-hidden="true"><path d="M4 36h52l-8 10H12z"/><path d="M31 4v28h20zM27 10v22H10z"/></svg>';
const wave = (y, d, c) => `<path class="sea" style="--d:${d}s" d="M-2400 ${y}${'q30-13 60 0t60 0'.repeat(40)}V700h-4800z" fill="${c}"/>`;

const STEAMER = `<svg viewBox="0 0 230 170" aria-hidden="true"><g class="smoke"><circle cx="128" cy="26" r="9"/><circle cx="140" cy="12" r="12"/></g><path d="M112 78V38h28v40z" fill="#2c3242"/><path d="M112 48h28v10h-28z" fill="#e5a43a"/><path d="M52 112V76h114v36z" fill="#f7f4ec"/>${[72, 100, 128].map((x) => `<circle cx="${x}" cy="94" r="8" fill="#8fc3dd" stroke="#2c3242" stroke-width="3"/>`).join('')}${bust('ben', 190, 114, 58)}<path d="M34 112V44" stroke="#2c3242" stroke-width="4"/><path d="M34 44h-32v28h32z" fill="#fff" stroke="#2c3242" stroke-width="1.500"/><g fill="none" stroke="#2f5bd8" stroke-width="3.6" stroke-linecap="round"><circle cx="17" cy="56" r="6.5"/><path d="M12.500 61l-5 5"/></g><path d="M12 110h212c-4 30-18 48-40 54H48c-20-6-32-26-36-54z" fill="#b8423a"/><path d="M12 110h212l-2 12H14z" fill="#fff" opacity=".9"/></svg>`;
const SAILER = `<svg viewBox="0 0 210 190" aria-hidden="true"><path d="M112 136V10" stroke="#5b4432" stroke-width="6"/><path d="M118 16c44 26 62 66 66 108h-66z" fill="#fff"/><path d="M106 30C78 54 60 86 54 124h52z" fill="#e9e2f7"/><path d="M144 82l4.500 11 11 4.500-11 4.500-4.500 11-4.500-11-11-4.500 11-4.500z" fill="#7a5fd0"/>${bust('jonas', 58, 142, 60)}${helper('claude', 164, 146, 52)}<path d="M14 138h184c-6 26-20 40-40 46H58c-22-6-38-22-44-46z" fill="#3b6ea5"/><path d="M14 138h184l-3 10H18z" fill="#fff" opacity=".85"/></svg>`;
const ROWER = (n) => `<svg viewBox="0 0 120 100" aria-hidden="true">${bust(somebody(n), 58, 72, 58)}<path class="oar" d="M42 56 14 92" stroke="#7a563a" stroke-width="5" stroke-linecap="round"/><path d="M6 66h108c-4 16-14 26-28 30H34C20 92 10 82 6 66z" fill="${['#e5a43a', '#4f9b74', '#c05f8a'][n % 3]}"/></svg>`;

/** Who stands on the sand once each boat is in, and where. */
const GUESTS = [[['ben', -212, 376], [somebody(4), -262, 388]], [['jonas', 262, 378], [somebody(6), 306, 392]], [[somebody(1), -152, 408], [somebody(3), 52, 416], [somebody(8), -96, 416]]];
const CUP = '<g transform="translate(120 96)"><path d="M-7-10h14l-2 18h-10z" fill="#fff"/><path d="M-7-4h13v6h-12z" fill="#b5744a"/></g>';

export const html = `<div class="gis"><div class="gis__s"><svg class="gis__sea" aria-hidden="true"><defs>${[1, 2].map((n) => `<linearGradient id="gis-g${n}" gradientUnits="userSpaceOnUse" x1="0" y1="400" x2="0" y2="560"><stop style="stop-color:var(--sea-${n})"/><stop offset="1" style="stop-color:var(--sea-${n});stop-opacity:0"/></linearGradient>`).join('')}</defs>${wave(118, 11, 'url(#gis-g1)')}${wave(190, 8, 'url(#gis-g2)')}</svg><div class="gis__w"><div class="gis__far">${[0, 1, 2, 3, 4, 5].map((n) => `<i style="--n:${n}">${FAR}</i>`).join('')}</div>
    <div class="gis__b" data-boat="0">${STEAMER}<p>Nothing here.</p></div>    <svg class="gis__i" viewBox="-480 0 960 520" aria-hidden="true"><ellipse cx="0" cy="396" rx="372" ry="58" fill="var(--sea-0)"/><path d="M-340 398c40-54 170-74 330-74s300 20 344 74c-60 36-190 46-340 46s-270-10-334-46z" fill="#ecd3a0"/><path d="M-340 398c60 34 190 44 334 44s280-8 340-44c-50 44-190 58-340 58s-290-14-334-58z" fill="#d3b27a"/>
      <g transform="translate(-176 362)">${PALM}</g><g transform="translate(-42 368)">${STALL}</g><g transform="translate(150 392)">${SIGN}</g>
      ${GUESTS.flatMap((list, i) => list.map(([who, x, y]) => `<g data-guest="${i}">${stands(who, x, y, 104, { arm: 'hold', hold: CUP })}</g>`)).join('')}<g class="gis__a">${helper('claude', 214, 404, 62)}</g><path class="gis__f" d="M0 0"/></svg>
    <div class="gis__b" data-boat="1">${SAILER}<p><small>Where’s good coffee around here?</small>Northwind. It’s right over there.</p></div>
    ${[1, 3, 8].map((n) => `<div class="gis__b gis__b--r" data-boat="2">${ROWER(n)}</div>`).join('')}
    <ul class="gis__n" aria-label="Networks">${NETS.map((n, i) => `<li style="--a:${i * 45 + 22}deg" title="${n.name}">${net(n.id)}</li>`).join('')}</ul></div></div>
  ${keys('How people find you', ['Search', 'AI answers', 'Posts'], 2)}${told(SAYS[2], SAYS)}</div>`;

/** Where each boat ends up, and where it comes from, in px from the middle; on a phone they dock closer. */
const DOCKS = [[-470, 300], [480, 300], [-330, 418], [-20, 452], [330, 422]], NEAR = [[-190, 214], [172, 214], [-168, 520], [0, 548], [170, 524]];
const LEN = [3.3, 3.6, 3.4], REST = 3.5;
export function mount(host) {
  const el = host.querySelector('.gis'), boats = [...el.querySelectorAll('.gis__b')], sign = el.querySelector('.turn'), guests = [...el.querySelectorAll('[data-guest]')], helperEl = el.querySelector('.gis__a'), stars = el.querySelector('.gis__n'), flare = el.querySelector('.gis__f'), buttons = [...el.querySelectorAll('.g-keys button')], line = el.querySelector('.g-told span'), nope = boats[0].querySelector('p');
  let since = STILL ? [0, 0, 0] : [0, null, null], act = STILL ? 2 : 0, began = 0, away = null;
  const show = (i) => { act = i; press(buttons, i); set(line, SAYS[i]); };
  const place = (b, x, y, tilt, o = 1) => { b.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%) rotate(${tilt.toFixed(2)}deg)`; b.style.opacity = o; };
  const scene = timeline({ el, still: 99, frame(t) {
    const phone = innerWidth < 820, docks = phone ? NEAR : DOCKS;
    if (!STILL) {
      if (away !== null && t - away > 1.1) { away = null; since = [t, null, null]; began = t; show(0); }
      else if (away === null && t - began > LEN[act] + (act === 2 ? REST : 0)) { if (act === 2) away = t; else { show(act + 1); since[act] = t; began = t; } }
    }
    const u = since.map((s) => (s === null ? -1 : t - s)), out = away === null ? 0 : ease((t - away) / 1.1), rock = (i) => Math.sin(t * 1.7 + i * 1.9);
    // The steamer goes by, sees the sign after all, and comes back.
    const s = u[0], [ax, ay] = docks[0], far = phone ? 250 : 620, side = phone ? 420 : 1100;
    const x0 = s < 0 ? -side : s < 1.15 ? -far * 0.62 + (far * 1.05) * (s / 1.15) : ax + (far * 0.43 - ax) * (1 - ease((s - 1.5) / 1.25));
    place(boats[0], x0 - out * side, ay + rock(0) * 3 + (phone ? 0 : 0), rock(1) * 1.4, s < 0 ? 0 : 1); boats[0].toggleAttribute('data-back', s > 1.35 && s < 2.7); set(nope, s > 1.2 && s < 3 ? 'Oh! Coffee.' : 'Nothing here.'); nope.style.opacity = s < 0 || s > 3 ? 0 : 1;
    const turned = s < 0 ? 0 : ease((s - 0.75) / 0.42), k = out ? 1 - out : turned; sign.style.transform = `scaleX(${Math.max(0.03, Math.abs(1 - 2 * k)).toFixed(3)})`; sign.toggleAttribute('data-front', k > 0.5); helperEl.style.transform = `rotate(${(s > 0.5 && s < 1.3 ? Math.sin(s * 14) * 5 : rock(4)).toFixed(1)}deg)`;
    const a = u[1], [bx, by] = docks[1]; place(boats[1], bx + side * (1 - ease(a / 1.7)) + out * side, by + rock(2) * 3, rock(3) * 1.6, a < 0 ? 0 : 1); boats[1].dataset.say = a > 1.9 ? 2 : a > 0.3 ? 1 : 0;
    // The post goes up as one light and opens into every network.
    const p = u[2], up = clamp(p / 0.6), open = p < 0 ? 0 : ease((p - 0.6) / 0.45) * (1 - (STILL ? 0 : 0.0)); flare.setAttribute('d', p > 0 && p < 0.75 ? `M-42 ${230 - 170 * Math.max(0, up - 0.25)}V${230 - 170 * up}` : 'M0 0'); stars.style.setProperty('--o', (open * (1 - out)).toFixed(3)); stars.style.setProperty('--turn', `${(t * 7).toFixed(1)}deg`);
    [2, 3, 4].forEach((n) => { const q = clamp((p - 0.8 - (n - 2) * 0.16) / 1.5), from = n === 3 ? 0 : n === 2 ? -side : side; place(boats[n], docks[n][0] + (from - docks[n][0]) * (1 - ease(q)) + (n === 3 ? 0 : (n - 3) * out * side), docks[n][1] + (n === 3 ? 150 * (1 - ease(q)) + out * 150 : 0) + rock(n) * 2.4, rock(n + 2) * 2 + (q > 0 && q < 1 ? Math.sin(t * 9) * 2 : 0), p < 0 ? 0 : n === 3 ? clamp(q * 2.4 - 0.9) * (1 - out) : 1); });
    guests.forEach((g, i) => { const mine = +g.dataset.guest, w = u[mine] - [2.7, 2.1, 2.3][mine] - (i % 3) * 0.16, on = clamp(w / 0.3) * (1 - out); g.style.opacity = on; g.style.transform = `translateY(${(w > 0 && w < 0.5 ? -Math.sin((w / 0.5) * Math.PI) * 20 : w > 0 ? -Math.abs(Math.sin(t * 2.2 + i)) * 2.5 : 8).toFixed(1)}px)`; });
  } });
  // Pressing one plays it again; the ones before it are there already.
  buttons.forEach((b, i) => { b.onclick = () => { away = null; since = since.map((s, n) => (n === i ? scene.t : n < i ? s ?? scene.t - 9 : n > i ? null : s)); if (STILL) since = [0, 1, 2].map((n) => (n <= i ? 0 : null)); began = scene.t; show(i); scene.redraw(); }; });
}
