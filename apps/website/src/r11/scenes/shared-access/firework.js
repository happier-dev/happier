// The firework of a small town. There is one button, and whoever you chose may press it: a preview is sparklers for everybody, production is the big
// one, and that takes Maya. Nobody touches the rockets. The computer with the helmet has the matches, because it is the one that holds the key.
import { STILL, TAU, clamp, ease, hash, press, run } from '../scene.js';
import { actor, keys, line, logo, n1, on, put, quote, rig, say, stage } from './parts.js';

const H = 610, GROUND = 540, TUBES = [[300, 0], [348, 1], [402, 2]], GOLD = ['#ffd66b', '#ffb04d', '#fff1c2'], PINK = ['#ff8fb1', '#ffd1df', '#ff6b91'], BLUE = ['#8fc7ff', '#d3ecff', '#5aa2ff'], MINT = ['#9df0c3', '#e2fff0', '#4fd592'];
const roof = (x, w, h, c, i) => `<path d="M${x} ${GROUND - 24}v-${h}l${w / 2}-${30 + (i % 3) * 12} ${w / 2} ${30 + (i % 3) * 12}v${h}z" fill="${c}"/>${[0, 1, 2, 3].map((k) => ((i * 5 + k * 3) % 4 ? `<path d="M${x + w * (k % 2 ? 0.58 : 0.2)} ${GROUND - h - 6 + (k > 1 ? 34 : 6)}h${w * 0.22}v20h-${w * 0.22}z" fill="#ffd98a"/>` : '')).join('')}`;
let x0 = -1300; const TOWN = Array.from({ length: 27 }, (_, i) => { const w = 78 + hash(i, 5) * 48, s = roof(Math.round(x0), Math.round(w), Math.round(56 + hash(i, 6) * 66), i % 2 ? 'var(--house)' : 'var(--house-2)', i); x0 += w + 2; return s; }).join('');
const HAIR = ['#3b2a20', '#8d8a88', '#c98b3f', '#1d1a1c', '#a63f2a', '#59382a'], WEAR = ['#51608a', '#6a4d7e', '#3f6f78', '#7a5a52', '#4c5f9a'];
const HEADS = Array.from({ length: 29 }, (_, i) => [(i - 14) * 92 + Math.round(hash(i, 8) * 24), 596 + Math.round(hash(i, 9) * 14)]);
const CROWD = HEADS.map(([x, y], i) => `<g transform="translate(${x} ${y})"><g class="fw-h" style="--i:${i}"><path d="M-36 60V26q0-18 22-20h28q22 2 22 20v34z" fill="${WEAR[i % 5]}"/><circle cy="-16" r="25" fill="${HAIR[(i * 5) % 6]}"/>${i % 6 === 2 ? `<path d="M-27-22q0-30 27-30t27 30z" fill="#d8574b"/><circle cy="-54" r="7" fill="#fff"/>` : i % 6 === 4 ? `<circle cx="0" cy="-46" r="11" fill="${HAIR[(i * 5) % 6]}"/>` : ''}<path d="M24 26q12-16 14-44" fill="none" stroke="${WEAR[i % 5]}" stroke-width="13" stroke-linecap="round"/><path d="M38-22v-34" stroke="#c4c9d6" stroke-width="3"/></g></g>`).join('');
/** The computer that holds the key: a screen for a face, a helmet, a long match. */
const COMPUTER = `<g class="fw-pc"><path d="M-22 0v-24M22 0v-24" stroke="#2c2f45" stroke-width="13" stroke-linecap="round"/><rect x="-34" y="-62" width="68" height="44" rx="10" fill="#c7ccd8"/><path d="M-18-40h36" stroke="#9aa1b2" stroke-width="4" stroke-linecap="round"/><rect x="-58" y="-150" width="116" height="88" rx="13" fill="#dfe3ec"/><rect x="-49" y="-141" width="98" height="66" rx="7" fill="#1a1c2e"/><g class="fw-eyes"><circle cx="-17" cy="-112" r="5.500" fill="#9fe9c4"/><circle cx="17" cy="-112" r="5.500" fill="#9fe9c4"/></g><path class="fw-mouth" d="M-10-95q10 8 20 0" fill="none" stroke="#9fe9c4" stroke-width="4" stroke-linecap="round"/><path d="M-62-148q4-46 62-46t62 46z" fill="#f2b632"/><path d="M-72-150h144v10h-144z" fill="#d99c22"/><g transform="translate(0 -170)" fill="none" stroke="#7a5510" stroke-width="4.500" stroke-linecap="round"><circle cx="-10" r="6"/><path d="M-4 0h20M10 0v6M16 0v6"/></g><g class="fw-arm"><path d="M-34-46q-24 0-34-20" fill="none" stroke="#c7ccd8" stroke-width="11" stroke-linecap="round"/><path d="M-68-66l-34-26" stroke="#d9b98a" stroke-width="5" stroke-linecap="round"/></g><circle class="fw-flame" cx="-104" cy="-96" r="9" fill="#ffb04d"/></g>`;
const RACK = `<path d="M270 ${GROUND + 6}h168v14h-168z" fill="#6b4a34"/>${TUBES.map(([x, i]) => `<path d="M${x - 14 - i * 3} ${GROUND + 8}l${4 + i} -${52 + i * 22}h${20 + i * 4}l${4 + i} ${52 + i * 22}z" fill="${['#d8574b', '#f0c04a', '#4f93d8'][i]}"/><path d="M${x - 11 - i * 2.6} ${GROUND - 22 - i * 8}h${23 + i * 5}" stroke="#fff" stroke-opacity=".6" stroke-width="7"/>`).join('')}`;
const DESK = `<g transform="translate(-30 ${GROUND + 14})"><path d="M-34 0l8-62h52l8 62z" fill="#8a93ad"/><rect x="-36" y="-72" width="72" height="14" rx="6" fill="#aab3cb"/><g class="fw-b"><path d="M-22-72q0-20 22-20t22 20z" fill="#e2352c"/><path d="M-13-80q4-6 12-7" fill="none" stroke="#ffb3a8" stroke-width="4" stroke-linecap="round"/></g></g>`;
const WHO = [['sam', -178, 1.02], ['maya', -300, 1.02], ['codex', 168, 1.18]];
const SAYS = ['<b>A preview? Everybody may.</b> Sam presses, and the computer that holds the key puts it&nbsp;online.', '<b>Production takes Maya.</b> You choose who may, for each place your app&nbsp;runs.', '<b>Not Sam, not this one.</b> He sees that it exists and who can press&nbsp;it.'];

export const html = `<div class="fw" data-s="1">${stage(H, `<g>${TOWN}</g><path d="M-1300 ${GROUND - 26}q640-20 1300 0t1300 0v140h-2600z" fill="var(--hill)"/>${RACK}<g transform="translate(520 ${GROUND + 16})">${COMPUTER}</g>${DESK}${WHO.map(([id, x, k], i) => actor(id, { x, y: GROUND + 18, k, cls: `fw-p fw-p--${i}` })).join('')}${CROWD}`,
  `${quote('fw-q1', -120, 300, 'May I?')}${quote('fw-q2', 520, 336, 'Not you, Sam.', 'l')}${quote('fw-q3', -300, 300, 'Oooh.')}`, { behind: '<canvas class="sa-c" aria-hidden="true"></canvas>' })}
  ${keys('Who presses', ['Sam: a preview', 'Maya: production', 'Sam: production'], 1)}${line(SAYS[1], SAYS)}</div>`;

const LAST = [3.1, 6.4, 3.2], HIT = 0.55;
export function mount(host) {
  const el = host.querySelector('.fw'), $ = (s) => el.querySelector(s), folk = WHO.map(([id], i) => rig($(`.fw-p--${i}`), id)), knob = $('.fw-b'), pc = $('.fw-pc'), arm = $('.fw-arm'), flame = $('.fw-flame'), eyes = $('.fw-eyes'), mouth = $('.fw-mouth'), buttons = [...el.querySelectorAll('.sa-k button')], text = $('.sa-say > span'), q = [1, 2, 3].map((i) => $(`.fw-q${i}`));
  let s = STILL ? 1 : 0, v = STILL ? 2.7 : 0, hold = 0, W = 0, u = 1, points = [];
  const go = (k, mine) => { s = k; v = STILL ? [1.6, 2.7, 1.2][k] : 0; hold = mine ? 1.4 : 0; el.dataset.s = k; press(buttons, k); say(text, SAYS[k]); };
  /** One burst: `a` seconds old, from (x, y), n sparks that slow down and fall. */
  function burst(c, a, x, y, n, speed, life, hues, seed, fall = 60) {
    if (a <= 0 || a > life) return; const k = 2.6, d = (1 - Math.exp(-k * a)) / k, d0 = (1 - Math.exp(-k * Math.max(0, a - 0.07))) / k; c.lineWidth = 4.4; c.lineCap = 'round';
    for (let i = 0; i < n; i++) { const ang = i / n * TAU + hash(i, seed) * 0.3, sp = speed * (0.45 + 0.55 * Math.sqrt(hash(i, seed + 1))), g = fall * a * a, fade = clamp((life - a) / (life * 0.55)) * (a > life * 0.4 && hash(i, Math.floor(a * 14)) < 0.35 ? 0.25 : 1); c.globalAlpha = fade; c.strokeStyle = hues[i % hues.length]; c.beginPath(); c.moveTo(x + Math.cos(ang) * sp * d0, y + Math.sin(ang) * sp * d0 + g * 0.8); c.lineTo(x + Math.cos(ang) * sp * d, y + Math.sin(ang) * sp * d + g); c.stroke(); }
    c.globalAlpha = 1;
  }
  const rise = (c, a, x, y0, y1, hue) => { if (a <= 0 || a > 0.55) return; const p = ease(a / 0.55), y = y0 + (y1 - y0) * p; c.strokeStyle = hue; c.lineWidth = 4; c.globalAlpha = 0.9; c.beginPath(); c.moveTo(x + Math.sin(a * 30) * 3, y + 46); c.lineTo(x, y); c.stroke(); c.globalAlpha = 1; };
  /** What is online, in lights. */
  function word(c, a) {
    if (a <= 0 || a > 3.6) return; const fly = 1 - Math.pow(1 - clamp(a / 0.6), 3), drop = Math.max(0, a - 2.5);
    points.forEach(([px, py], i) => { const tw = 0.62 + 0.38 * Math.sin(a * 13 + i * 2.4); c.globalAlpha = tw * clamp((3.6 - a) / 0.7); c.fillStyle = GOLD[i % 3]; const r = 5.4; c.fillRect(px * fly - r / 2, 212 + py * fly + drop * drop * (60 + hash(i) * 110) - r / 2, r, r); }); c.globalAlpha = 1;
  }
  const sparkler = (c, x, y, t, i) => { c.lineWidth = 2.6; for (let k = 0; k < 9; k++) { const h = hash(k + i * 11, Math.floor(t * 18)), a = hash(k, i + Math.floor(t * 18)) * TAU, r = 7 + h * 21; c.strokeStyle = GOLD[k % 3]; c.beginPath(); c.moveTo(x + Math.cos(a) * r * 0.35, y + Math.sin(a) * r * 0.35); c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); c.stroke(); } };
  run({ el, canvas: $('canvas'), still: 1, layout(w, h) {
    W = w; u = h / H; const m = document.createElement('canvas'), g = m.getContext('2d', { willReadFrequently: true }); m.width = 520; m.height = 190; g.font = '800 176px Inter, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('v43', 260, 100); const d = g.getImageData(0, 0, 520, 190).data; points = [];
    for (let y = 4; y < 190; y += 9.5) for (let x = 4; x < 520; x += 9.5) if (d[(Math.round(y) * 520 + Math.round(x)) * 4 + 3] > 120) points.push([(x - 260) * 1.12, (y - 95) * 1.12]);
  }, frame(c, t, dt) {
    if (!STILL) { v += dt; if (v > LAST[s] + hold) go((s + 1) % 3); }
    c.scale(u, u); c.translate(W / u / 2 + (parseFloat(getComputedStyle(el.firstElementChild).getPropertyValue('--cam')) || 0), 0);
    c.fillStyle = '#fff'; for (let i = 0; i < 90; i++) { c.globalAlpha = 0.25 + 0.5 * Math.abs(Math.sin(t * 0.7 + i)); c.fillRect(-1280 + hash(i, 21) * 2560, hash(i, 22) * 380, 2.2, 2.2); } c.globalAlpha = 1;
    const a = v - HIT;
    if (s === 0) { rise(c, a - 0.1, 300, 470, 330, GOLD[0]); burst(c, a - 0.6, 300, 326, 60, 430, 1.3, MINT, 3); burst(c, a - 1.0, 348, 270, 54, 400, 1.2, PINK, 5); if (a > 0.35) HEADS.forEach(([x, y], i) => { if (a > 0.35 + (i % 7) * 0.05) sparkler(c, x + 38, y - 60, t, i); }); }
    if (s === 1) { rise(c, a - 0.12, 402, 430, 150, GOLD[0]); [[0, 212, 0.62, 170, 1000, GOLD, 7], [-430, 230, 1.05, 120, 760, BLUE, 9], [440, 220, 1.4, 120, 760, PINK, 11], [-820, 250, 1.75, 110, 700, MINT, 13], [830, 240, 2.05, 110, 700, GOLD, 15], [-420, 210, 2.7, 120, 760, PINK, 17], [450, 240, 3.1, 120, 760, MINT, 19], [-860, 210, 3.4, 80, 700, GOLD, 23], [860, 220, 3.7, 80, 700, BLUE, 25]].forEach(([x, y, d, n, sp, hue, seed]) => burst(c, a - d, x, y, n, sp, 1.7, hue, seed, 74)); word(c, a - 0.62); }
    if (s === 2 && a > 0 && a < 0.7) burst(c, a, -30, 458, 12, 130, 0.7, ['#8a93ad'], 2, 40);
    // Somebody runs up to the button and presses it; the computer lights it, or doesn't.
    const who = s === 1 ? 1 : 0, near = ease(v / 0.42) * (1 - ease((v - 1.1) / 0.6)), down = v > 0.46 && v < 0.72, no = s === 2 && v > 0.75 && v < 2.7;
    folk.forEach((p, i) => { const [, x, k] = WHO[i], me = i === who, go_ = me ? near : 0, big = s === 1 && a > 0.7; p.pose({ x: x + (-84 - x) * go_, y: GROUND + 18 - (me && v < 0.42 ? Math.abs(Math.sin(v * 22)) * 12 : big ? Math.abs(Math.sin(t * 6 + i)) * 8 : 0), k, turn: me && no ? 7 : Math.sin(t * 1.6 + i) * 1.4, r: me && go_ > 0.4 ? [70, down ? -82 : -112] : big ? [46, i === 2 ? -124 : -196] : undefined ?? (i === 2 ? [40, -18] : [36, -56]), l: big ? [-46, i === 2 ? -124 : -196] : i === 2 ? [-40, -18] : [-36, -56] }); });
    put(knob, `translate(0 ${down ? 9 : 0})`); const lit = s !== 2 && a > 0 && a < 0.5; put(pc, `translate(${n1(-86 * (s === 2 ? 0 : ease((a + 0.1) / 0.18) * (1 - ease((a - 0.4) / 0.3))))} 0) rotate(${n1(no ? Math.sin((v - 0.75) * 9) * 5 * clamp(2.2 - v) : 0)})`); put(arm, `rotate(${n1(lit ? -14 : no ? 40 : 0)} -34 -46)`); flame.style.opacity = no ? 0 : 1; flame.setAttribute('r', n1(8 + Math.sin(t * 21) * 2)); put(eyes, `translate(${no ? -8 : 0} ${s === 1 && a > 0.7 ? -7 : 0})`); mouth.setAttribute('d', no ? 'M-9-92h18' : s === 1 && a > 0.7 ? 'M-9-96q9 14 18 0z' : 'M-10-95q10 8 20 0');
    on(el, 'data-big', s === 1 && a > 0.7 && a < 4.4); on(q[0], 'data-on', s !== 1 && v > 0.05 && v < 0.62); on(q[1], 'data-on', no); on(q[2], 'data-on', s === 1 && a > 1.1 && a < 3.2);
  } });
  el.dataset.s = s; press(buttons, s); say(text, SAYS[s]); buttons.forEach((b, k) => { b.onclick = () => { go(k, true); if (STILL) dispatchEvent(new Event('resize')); }; });
}
