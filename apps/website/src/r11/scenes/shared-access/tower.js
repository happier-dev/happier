// Rapunzel. Her tower has no door, only her hair: whoever she lets down her braid for gets in, and the key hangs round her neck all the time. A
// prince is not on the list. She pulls the braid up, and the next one stays below; she sleeps, and nobody gets in either (the computer that holds
// the key is off). The doormat in front of the wall has been there for years.
import { STILL, clamp, ease, hash, press, timeline } from '../scene.js';
import { horse } from '../built-as-designed/unveil.js';
import { actor, figure, isAgent, keys, line, n1, on, put, quote, rig, say, stage } from './parts.js';

const H = 630, GROUND = 556, SILL = 320, LEN = 222, LINKS = 17;
const RAP = { hair: 'long', tint: 3, skin: 0, cloth: '#8a4f9e' }, PRINCE = { hair: 'swoop', tint: 0, skin: 4, cloth: '#2f7fb0' };
const gold = (s) => s.replaceAll('#c98b3f', '#f0bf45');
const SKY = `<path d="M-1300-200h2600v820h-2600z" fill="var(--sky)"/><circle cx="-420" cy="300" r="92" fill="var(--sun)"/><path d="M-1300 392q170-92 380-30t420-32 470 26 460-50 570 60v300h-2300z" fill="var(--far)"/><path d="M-1300 452q240-70 520-12t560-10 560 8 660-22v240h-2300z" fill="var(--mid)"/>`;
const fir = (x, y, k, c) => `<path transform="translate(${x} ${y}) scale(${k})" d="M0-150l34 56h-18l32 50h-22l36 54h-124l36-54h-22l32-50h-18z" fill="var(--${c})"/>`;
const WOOD = `${Array.from({ length: 34 }, (_, i) => { const x = -1290 + i * 78 + hash(i) * 30; return Math.abs(x) < 210 ? '' : fir(Math.round(x), 520 + Math.round(hash(i, 2) * 14), +(0.8 + hash(i, 1) * 0.75).toFixed(2), i % 3 ? 'fir' : 'fir-2'); }).join('')}<path d="M-1300 520q400-26 760-4t620-2 540 4 680-8v110h-2600z" fill="var(--grass)"/><path d="M-1300 580q500-20 1100 0t1500-8v60h-2600z" fill="var(--grass-2)"/>`;
const stones = (x0, x1, y0, y1, seed) => Array.from({ length: 16 }, (_, i) => { const w = 26 + hash(i, seed) * 22, x = x0 + 6 + hash(i, seed + 1) * (x1 - x0 - w - 12), y = y0 + 8 + hash(i, seed + 2) * (y1 - y0 - 26); return `<rect x="${x.toFixed(0)}" y="${y.toFixed(0)}" width="${w.toFixed(0)}" height="14" rx="5" fill="var(--stone-2)"/>`; }).join('');
const arch = (x, w, y0, y1) => `M${x - w / 2} ${y1}V${y0 + w / 2}a${w / 2} ${w / 2} 0 0 1 ${w} 0V${y1}z`;
const TOWER = `<ellipse cx="0" cy="${GROUND + 4}" rx="170" ry="15" fill="#000" opacity=".16"/><path d="M-94 340h188l14 ${GROUND - 340}h-216z" fill="var(--stone)"/>${stones(-94, 94, 352, GROUND, 3)}<path d="M-108 342l-54-28h324l-54 28z" fill="var(--stone-3)"/><path d="M-168 156h336v160h-336z" fill="var(--stone)"/>${stones(-168, 168, 160, 314, 9)}
  <path d="M-206 160L0 24 206 160q-206 24-412 0z" fill="var(--roof)"/><path d="M-206 160L0 24 42 52Q-40 96-70 169q-70-1-136-9z" fill="var(--roof-2)"/><path d="M0 26V-14" stroke="#5b4634" stroke-width="5"/><g class="tw-flag"><path d="M2-14l54 13-54 15z" fill="#e2543f"/></g>
  <path d="${arch(0, 122, 166, SILL)}" fill="var(--stone-3)"/><path d="${arch(0, 100, 178, SILL)}" fill="var(--room)"/>${[-116, 116].map((x) => `<path d="${arch(x, 76, 206, 300)}" fill="var(--stone-3)"/><path d="${arch(x, 58, 216, 294)}" fill="var(--room)"/>`).join('')}<circle cx="0" cy="106" r="32" fill="var(--stone-3)"/><circle cx="0" cy="106" r="25" fill="var(--room)"/>
  <defs><clipPath id="tw-c"><path d="M-50-20h100V${SILL}h-100z"/></clipPath><clipPath id="tw-l"><path d="${arch(-116, 58, 216, 294)}"/></clipPath><clipPath id="tw-r"><path d="${arch(116, 58, 216, 294)}"/></clipPath><clipPath id="tw-t"><circle cx="0" cy="106" r="25"/></clipPath></defs>`;
const IVY = `<g fill="var(--ivy)">${Array.from({ length: 26 }, (_, i) => `<circle cx="${(-100 + hash(i, 4) * 46 - i * 0.4).toFixed(0)}" cy="${(GROUND - i * 9.4).toFixed(0)}" r="${(7 + hash(i, 6) * 8).toFixed(0)}"/>`).join('')}</g>`;
const MAT = `<g transform="translate(0 ${GROUND + 6})"><path d="M-62 8L-50-12H50L62 8z" fill="#a5743f"/><text y="4" text-anchor="middle" font-size="15" font-weight="700" fill="#5d3c1c" font-family="Inter, sans-serif">WELCOME</text></g>`;
const KEY = '<path d="M-22-140Q0-96 22-140" fill="none" stroke="#fff4d6" stroke-width="4"/><g class="tw-key"><g transform="translate(0 -112) rotate(90)" fill="none" stroke="#5d2f6e" stroke-width="12" stroke-linecap="round"><circle cx="9" r="9"/><path d="M18 0h28M36 0v10M45 0v9"/></g><g transform="translate(0 -112) rotate(90)" fill="none" stroke="#ffd34d" stroke-width="6.500" stroke-linecap="round"><circle cx="9" r="9"/><path d="M18 0h28M36 0v10M45 0v9"/></g></g>';
const LINK = '<path d="M-13-10Q2-9 5 12-14 8-13-10z" fill="#f0bf45"/><path d="M13-10Q-2-9-5 12 14 8 13-10z" fill="#d99c2b"/>', BOW = '<path d="M0-4l-17-10v20zM0-4l17-10v20z" fill="#e2543f"/><path d="M-7 0L-4 26M7 0l-3 26M0 0v28" stroke="#f0bf45" stroke-width="5" stroke-linecap="round"/>';
/** Where the braid is, `s` from the window (0) to its end (1), at a sway of `a`. */
const hang = (s, a) => [26 + a * s * s + Math.sin(s * 3.1) * a * 0.24, SILL - 4 + LEN * s];
/** Who comes: three at a time. The windows they turn up in: left, right, under the roof. */
const SETS = [['jules', 'codex', 'ana'], ['claude', 'ben', 'antigravity']], WAIT = [[186, 1], [-196, 0.96], [304, 0.98]], TIMES = [0.12, 1.55, 2.95], CLIMB = 1.35;
const K = 0.56;
const IN = [[-116, 260, 'l'], [116, 260, 'r'], [0, 112, 't']], foot = (i, id) => IN[i][1] + (isAgent(id) ? 84 : 124);
const SAYS = ['<b>She lets down her hair, and up they go.</b> The key stays round her&nbsp;neck.', '<b>She pulls it up.</b> Whoever is inside carries on. The next one stays down&nbsp;here.', '<b>She’s asleep.</b> When the computer with the key is off, nobody gets in. Nothing is&nbsp;lost.'];

export const html = `<div class="tw" data-s="0">${stage(H, `${SKY}${WOOD}<g transform="translate(-640 ${GROUND + 8}) scale(.92)">${horse(2, '#f4f0e8', '#d8cfc0', '#ffffff')}<path d="M-46-146h72v26q-36 12-72 0z" fill="#c23a45"/></g>${TOWER}
    ${SETS.map((set, n) => set.map((id, i) => `<g clip-path="url(#tw-${IN[i][2]})"><g class="tw-in" data-n="${n}" data-i="${i}" transform="translate(${IN[i][0]} ${n ? 500 : foot(i, id)})"><g transform="scale(.72)">${figure(id, { legs: false })}</g></g></g>`).join('')).join('')}
    <g clip-path="url(#tw-c)"><g class="tw-rap">${gold(actor(RAP, { x: 0, y: 388, k: 0.82, legs: false, l: [-34, -82], r: [30, -82], }))}<g transform="translate(0 388) scale(.82)">${KEY}</g></g></g><path d="M-64 ${SILL}h128v13h-128z" fill="var(--stone-3)"/>${IVY}${MAT}
    <g class="tw-braid">${Array.from({ length: LINKS }, (_, i) => { const [x, y] = hang(i / (LINKS - 1), 0); return `<g transform="translate(${n1(x)} ${n1(y)})">${i === LINKS - 1 ? BOW : LINK}</g>`; }).join('')}</g>
    ${actor(PRINCE, { x: -372, y: GROUND + 10, k: 0.62, cls: 'tw-pr', wear: '<path d="M-26-206l4-22 14 12 10-16 10 16 14-12 4 22z" fill="#ffd34d"/><path d="M-30-128q-22 60-34 96 34 14 60 0z" fill="#c23a45"/>', l: [-44, -70], r: [40, -92] })}
    ${SETS.map((set, n) => set.map((id, i) => actor(id, { x: WAIT[i][0], y: GROUND + 14, k: K * WAIT[i][1], cls: `tw-g tw-g--${n}${i}` })).join('')).join('')}<g class="tw-z" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">${[0, 1, 2].map(() => '<path d="M-8-8h16l-16 16h16"/>').join('')}</g>`,
  `${quote('tw-q1', -372, 424, 'And the key?')}${quote('tw-q2', 40, 212, 'It stays up here.', 'r')}${quote('tw-q3', -176, 424, 'But I’m a prince.')}${quote('tw-q4', 40, 212, 'You’re not on the list.', 'r')}`, { top: -26 })}
  ${keys('Her hair', ['Hair down', 'Pull it up', 'Good night'], 0)}${line(SAYS[0], SAYS)}</div>`;

const UP = 5.1, END = 8.2;
export function mount(host) {
  const el = host.querySelector('.tw'), $ = (s) => el.querySelector(s), links = [...$('.tw-braid').children], rap = $('.tw-rap'), text = $('.sa-say > span'), buttons = [...el.querySelectorAll('.sa-k button')], prince = rig($('.tw-pr'), PRINCE), zs = [...$('.tw-z').children], q = [1, 2, 3, 4].map((i) => $(`.tw-q${i}`));
  const people = SETS.map((set, n) => set.map((id, i) => rig($(`.tw-g--${n}${i}`), id))), faces = SETS.map((_, n) => [0, 1, 2].map((i) => $(`.tw-in[data-n="${n}"][data-i="${i}"]`)));
  let v = STILL ? 0.9 : 0, state = 0, round = 0, mine = 0, down = 1;
  const show = (s) => { state = s; el.dataset.s = s; press(buttons, s); say(text, SAYS[s]); };
  buttons.forEach((b, i) => { b.onclick = () => { mine = STILL ? 0 : 6; if (i === 0) { v = STILL ? 0.9 : 0; if (state) round += 1; } else if (i === 1) v = Math.max(v, UP); show(i); if (STILL) { down = i ? 0 : 1; frame(0, 0); } }; });
  function frame(t, dt) {
    if (!STILL) { v += dt; mine = Math.max(0, mine - dt); }
    if (!STILL && state === 0 && v > UP) show(1);
    if (!STILL && state === 1 && v > END + mine) { round += 1; v = 0; show(0); }
    if (!STILL && state === 2 && mine <= 0) { round += 1; v = 0; show(0); }
    const n = round % 2, want = state === 0 ? 1 : 0; down += clamp(want - down, -dt * 3.4, dt * 4.5);
    const busy = TIMES.some((s) => v > s + 0.1 && v < s + CLIMB), sway = Math.sin(t * 2.3) * (busy ? 15 : 9), off = (1 - down) * (LEN + 34);
    links.forEach((g, i) => { const s = i / (LINKS - 1), [x, y] = hang(s, sway), high = y - off, a = Math.atan2(sway * (2 * s + 0.4), LEN) * -57; g.style.visibility = high < SILL - 22 ? 'hidden' : ''; put(g, `translate(${n1(x - (1 - down) * s * 4)} ${n1(high)}) rotate(${n1(a)})`); });
    people.forEach((set, m) => set.forEach((p, i) => {
      const here = m === n, w = v - TIMES[i], k = K * WAIT[i][1], x0 = WAIT[i][0], side = Math.sign(x0), gone = here && w > CLIMB, up = here && state === 0 ? clamp(w / CLIMB) : 0, asleep = state === 2;
      // They wait, step up to the braid, climb hand over hand, and are in.
      const came = here ? clamp((v + (round ? 0 : 9) + 0.5 - i * 0.12) * 2.4) : 0; p.node.style.visibility = gone || !here ? 'hidden' : '';
      if (up > 0) {
        const go = ease(up / 0.14), s = clamp((up - 0.12) / 0.88), step = s * 9, [bx, by] = hang(1 - s * 0.94, sway), y = Math.min(GROUND + 14, by + 196 * k), pull = Math.abs(Math.sin(step * Math.PI / 2)) * 9;
        p.pose({ x: x0 + (bx - x0) * go, y: GROUND + 14 + (y - GROUND - 14) * go - (s > 0 ? pull : Math.sin(go * Math.PI) * 26), k: k * (1 - ease((s - 0.9) / 0.1) * 0.3), turn: Math.sin(step * Math.PI) * 6, l: [-4, -188 - Math.sin(step * Math.PI) * 14], r: [6, -188 + Math.sin(step * Math.PI) * 14] });
      } else p.pose({ x: x0 + (1 - ease(came)) * side * 1200, y: GROUND + 14 - Math.abs(Math.sin(came * 16)) * (came < 1 ? 14 : 0), k, turn: 0, l: asleep || i ? undefined ?? [-40, -62] : [-52, -150 + Math.sin(t * 9) * 12], r: [40, -62 + Math.sin(t * 2 + i) * 4] });
      const f = faces[m][i], inside = here && (gone || state > 0 && w > CLIMB * 0.6) || (STILL && here && i > 0), up2 = clamp((f.up ?? (m === 0 && !round && i > 0 ? 1 : 0)) + (inside ? dt * 5 : -dt * 6)); f.up = STILL ? +inside : up2; put(f, `translate(${IN[i][0]} ${n1(foot(i, SETS[m][i]) + (1 - ease(f.up)) * 90 + Math.sin(t * 5 + i * 2) * 3 * f.up)})`);
    }));
    put(rap, `rotate(${n1(state === 2 ? 9 : Math.sin(t * 2.1) * 2)} 0 388) translate(0 ${state === 2 ? 34 : state === 1 && down > 0.02 ? n1(Math.sin(t * 26) * 4) : 0})`);
    const tries = state === 0 && v > 3.9; prince.pose({ x: -372 + (tries ? ease((v - 3.9) / 0.9) * 190 : state === 1 ? 190 * (1 - ease((v - UP - 1.7) / 0.7)) : 0), y: GROUND + 10 - (tries ? Math.abs(Math.sin(v * 12)) * 8 : 0), k: 0.62, r: state === 1 && v < UP + 1.7 ? [52, -196] : [44, -92 + Math.sin(t * 3) * 5], l: [-44, -70] });
    on(q[0], 'data-on', state === 0 && v > 0.45 && v < 2.3); on(q[1], 'data-on', state === 0 && v > 1.25 && v < 2.9); on(q[2], 'data-on', state === 1 && v > UP + 1.5 && v < END + 3); on(q[3], 'data-on', state === 1 && v > UP + 0.5 && v < END + 3);
    zs.forEach((z, i) => { const u = (t * 0.45 + i / 3) % 1; z.style.opacity = state === 2 ? Math.sin(u * Math.PI).toFixed(2) : 0; put(z, `translate(${n1(56 + u * 46 + Math.sin(u * 7) * 8)} ${n1(232 - u * 120)}) scale(${(0.6 + u * 0.8).toFixed(2)})`); });
  }
  frame(0, 0); timeline({ el, frame });
}
