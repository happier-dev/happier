// Heads, bodies, legs. Five designs of one florist's page, cut into three ribbons as wide as the screen: the bloom with the title, the
// stem with the words, the vase with the button. Slide a ribbon until the page in the middle is the one you want; it is always a whole flower.
import { mark } from '../markup.js';
import { STILL, clamp, timeline } from '../scene.js';

const W = 520, H = [216, 168, 206], X = 388;
const txt = (x, y, size, s, extra) => `<text x="${x}" y="${y}" font-size="${size}" ${extra}>${s}</text>`;
const petals = (n, d) => Array.from({ length: n }, (_, i) => `<g transform="rotate(${(360 / n) * i})">${d}</g>`).join('');
const SANS = 'font-family="Inter, sans-serif"';
/** One look: its ground, the letters of its title, and the three parts of its flower. The stem crosses every cut at the same place. */
const LOOKS = [
  { by: 'claude', name: 'Paper', bg: '#fbeedd', ink: '#7d1f1a', stem: '#3f7a4d', face: 'font-family="Caprasimo, Georgia, serif" font-size="47"', btn: ['#c8322b', '#fff3e2', 26],
    bloom: '<path d="M0 60C-96 66-118-30-62-62-40-96 40-96 62-62 118-30 96 66 0 60z" fill="#e5473a"/><path d="M0 58C-60 40-70-20-40-60c30 14 50 14 80 0 30 40 20 100-40 118z" fill="#c8322b"/><circle cy="-8" r="21" fill="#2b1712"/>', leaf: '<path d="M0 0c-70 4-104-30-118-74C-60-84-10-60 0 0z" fill="#3f7a4d"/><path d="M0-40c60 0 96-24 108-66C56-114 8-90 0-40z" fill="#5a9a62"/>', vase: '<path d="M-44-104h88c-6 46 34 60 34 128 0 40-22 62-46 62h-64c-24 0-46-22-46-62 0-68 40-82 34-128z" fill="#2f57c9"/><path d="M-76 8q76 26 152 0v28q-76 26-152 0z" fill="#fbeedd"/>' },
  { by: 'codex', name: 'Grid', bg: '#ffc928', ink: '#111', stem: '#111', face: 'font-family="Syne, sans-serif" font-weight="800" font-size="35" letter-spacing="-1"', btn: ['#111', '#ffc928', 0],
    bloom: '<path d="M-74 0a74 74 0 0 1 74-74V0z" fill="#ef4a37"/><path d="M0-74A74 74 0 0 1 74 0H0z" fill="#1d3fbb"/><path d="M74 0A74 74 0 0 1 0 74V0z" fill="#fff"/><path d="M0 74A74 74 0 0 1-74 0H0z" fill="#111"/><circle r="22" fill="#ffc928"/>', leaf: '<path d="M0 10a62 62 0 0 1-124 0z" fill="#1d3fbb"/><path d="M0-44a62 62 0 0 1 124 0z" fill="#ef4a37"/>', vase: '<path d="M-78-104h156L0 86z" fill="#fff"/><path d="M-78-104h156L46-24H-46z" fill="#ef4a37"/><path d="M-60 72H60v14H-60z" fill="#111"/>' },
  { by: 'gemini', name: 'Ink', bg: '#fdfcf8', ink: '#16234d', stem: '#16234d', thin: 4, face: 'font-family="Instrument Serif, Georgia, serif" font-style="italic" font-size="57" letter-spacing="-1.5"', btn: ['none', '#16234d', 26],
    bloom: '<g fill="none" stroke="#16234d" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"><path d="M0 70C-70 66-72-6-58-66c22 8 38 22 58 48 20-26 36-40 58-48C72-6 70 66 0 70z" fill="#ffd9d2"/><path d="M0-18c-18-30-14-50 0-66 14 16 18 36 0 66zM0-18v60M-34 20q8 24 22 32M34 20q-8 24-22 32"/></g>', leaf: '<g fill="none" stroke="#16234d" stroke-width="4" stroke-linecap="round"><path d="M0 40C-40 20-66-30-58-92-24-60-4-20 0 40z" fill="#dfeed8"/><path d="M0 60c40-14 66-60 62-116C30-34 6 0 0 60z" fill="#dfeed8"/></g>', vase: '<g fill="none" stroke="#16234d" stroke-width="4" stroke-linejoin="round"><path d="M-40-104h80l-10 34c50 20 62 60 54 100-4 34-22 56-40 56h-88c-18 0-36-22-40-56-8-40 4-80 54-100z" fill="#dbe6ff"/><path d="M-82 10q82 30 166 0M-78 34q78 28 158 0"/></g>' },
  { by: 'claude', name: 'Midnight', bg: '#33206b', ink: '#ffd7ec', stem: '#7ee0b0', face: 'font-family="Bagel Fat One, sans-serif" font-size="47"', btn: ['#ff8ac4', '#33206b', 26],
    bloom: `${petals(9, '<ellipse cy="-52" rx="19" ry="38" fill="#ff8ac4"/>')}<circle r="27" fill="#ffe14a"/>`, leaf: '<ellipse cx="-54" cy="-14" rx="58" ry="21" transform="rotate(28 -54 -14)" fill="#7ee0b0"/><ellipse cx="54" cy="-48" rx="58" ry="21" transform="rotate(-28 54 -48)" fill="#4db98a"/>', vase: '<path d="M-52-104H52v16a86 86 0 1 1-104 0z" fill="#ffe14a"/><circle cx="-26" cy="0" r="11" fill="#33206b"/><circle cx="26" cy="0" r="11" fill="#33206b"/><path d="M-26 30q26 24 52 0" fill="none" stroke="#33206b" stroke-width="7" stroke-linecap="round"/>' },
  { by: 'codex', name: 'Garden', bg: '#0f7a68', ink: '#fff4dc', stem: '#cfe86b', face: 'font-family="Anton, Impact, sans-serif" font-size="55"', btn: ['#ff9b3d', '#0b3f37', 8],
    bloom: `${petals(14, '<path d="M0-34 13-82 0-92-13-82z" fill="#ffb62e"/>')}<circle r="40" fill="#7a3b16"/>${petals(8, '<circle cy="-25" r="4" fill="#ffb62e"/>')}<circle r="5" fill="#ffb62e"/>`, leaf: '<path d="M0 30-104 8l42-18-30-26 50 2-8-34z" fill="#cfe86b"/><path d="M0-10 104-34 62-50l30-26-50 2 8-34z" fill="#9cc94a"/>', vase: '<path d="M-62-104H62L48 86H-48z" fill="#e4572e"/><path d="m-58-50 19 20 20-20 19 20 20-20 19 20 19-20 2 24-21 20-20-20-19 20-20-20-19 20-21-20z" fill="#fff4dc"/><path d="M-52 34H52l-2 18H-50z" fill="#ffb62e"/>' },
];
const stem = (o, h) => `<path d="M${X} 0V${h}" stroke="${o.stem}" stroke-width="${o.thin || 10}"/>`;
const tile = [
  (o) => `<path d="M${X} 118V${H[0]}" stroke="${o.stem}" stroke-width="${o.thin || 10}"/><g transform="translate(${X} 112)">${o.bloom}</g><g fill="${o.ink}">${txt(34, 48, 15, 'Petal Post', `${SANS} font-weight="600"`)}<g ${o.face}><text x="32" y="122">A bunch</text><text x="32" y="${o.name === 'Grid' ? 168 : 174}">by Friday</text></g></g>`,
  (o) => `${stem(o, H[1])}<g transform="translate(${X} 100)">${o.leaf}</g><g fill="${o.ink}">${['What the garden has this week,', 'tied by hand and brought', 'by bike. Skip any week.'].map((s, i) => txt(34, 52 + i * 25, 16, s, `${SANS} letter-spacing="-.2"`)).join('')}</g>`,
  (o) => `<path d="M${X} 0V20" stroke="${o.stem}" stroke-width="${o.thin || 10}"/><g transform="translate(${X} 112)">${o.vase}</g><g>${txt(34, 60, 30, '€19', `${SANS} font-weight="600" letter-spacing="-1" fill="${o.ink}"`)}${txt(92, 60, 15, 'a week', `${SANS} fill="${o.ink}"`)}<rect x="34" y="88" width="196" height="52" rx="${o.btn[2]}" fill="${o.btn[0]}"${o.btn[0] === 'none' ? ` stroke="${o.ink}" stroke-width="2.5"` : ''}/>${txt(132, 120, 17, 'Bring me flowers', `${SANS} font-weight="600" text-anchor="middle" fill="${o.btn[1]}"`)}</g>`,
];
const PARTS = ['Header', 'Picture', 'Button'], NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
const START = [1, 3, 0], N = LOOKS.length, LOOPS = 5;
const strip = (row) => Array.from({ length: LOOPS * N }, (_, i) => { const o = LOOKS[i % N]; return `<svg viewBox="0 0 ${W} ${H[row]}" style="background:${o.bg}">${tile[row](o)}</svg>`; }).join('');
const says = (pick) => PARTS.map((p, i) => `<span>${p} ${mark(LOOKS[pick[i]].by)}<b>${NAMES[LOOKS[pick[i]].by]}</b></span>`).join('');

export const html = `<div class="mx" data-sent="false">
  <div class="mx__r">${H.map((h, row) => `<div class="mx__b" data-row="${row}" style="--h:${h}"><div class="mx__s" style="--i:${START[row]}" aria-hidden="true">${strip(row)}</div><button type="button" class="mx__n" aria-label="Another ${PARTS[row].toLowerCase()}"></button></div>`).join('')}<i class="mx__f" aria-hidden="true"></i></div>
  <p class="mx__say" aria-live="polite">${says(START)}</p>
  <div class="mx__k"><button type="button" class="mx__go">Build this</button><p>Send the design to your coding agent.</p></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.mx'), rows = [...el.querySelectorAll('.mx__b')], strips = rows.map((r) => r.querySelector('.mx__s')), say = el.querySelector('.mx__say'), go = el.querySelector('.mx__go'), sent = el.querySelector('.mx__k p');
  // `at` is where a ribbon is, in designs; `to` where it is going.
  const at = [...START], to = [...START]; let used = false, next = 0.7, step = 0;
  const pick = () => to.map((v) => ((Math.round(v) % N) + N) % N);
  const draw = () => strips.forEach((s, i) => { const v = ((at[i] % N) + N) % N; s.style.setProperty('--i', v.toFixed(4)); });
  const told = () => { say.innerHTML = says(pick()); el.dataset.sent = 'false'; sent.textContent = 'Send the design to your coding agent.'; };
  const turn = (i, by) => { to[i] = Math.round(to[i]) + by; told(); if (STILL) { at[i] = to[i]; draw(); } };
  rows.forEach((row, i) => {
    const b = row.querySelector('button'); let drag = null;
    b.addEventListener('pointerdown', (e) => { if (e.button) return; used = true; drag = { x: e.clientX, at: at[i], moved: false, w: strips[i].firstElementChild.getBoundingClientRect().width }; b.setPointerCapture(e.pointerId); });
    b.addEventListener('pointermove', (e) => { if (!drag) return; const d = e.clientX - drag.x; if (Math.abs(d) > 5) drag.moved = true; if (drag.moved) { at[i] = to[i] = drag.at - d / drag.w; draw(); } });
    const up = () => { if (drag?.moved) { to[i] = Math.round(to[i]); if (STILL) at[i] = to[i]; draw(); told(); b.dataset.dragged = '1'; } drag = null; };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
    b.onclick = () => { if (b.dataset.dragged) { delete b.dataset.dragged; return; } used = true; turn(i, 1); };
    b.onkeydown = (e) => { const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (by) { used = true; e.preventDefault(); turn(i, by); } };
  });
  go.onclick = () => { used = true; el.dataset.sent = 'true'; sent.innerHTML = 'Claude Code has it: your brand kit, the structure, Desktop 1440 and Phone 390.'; };
  // By itself: one ribbon after the other, then a moment to look at the page that came out.
  timeline({ el, frame(t, dt) {
    if (!used && !STILL && t > next) { const ORDER = [[1, 1], [2, 1], [0, 1], [1, 1], [2, -2], [0, 2]]; const [i, by] = ORDER[step % ORDER.length]; turn(i, by); step += 1; next = t + (step % 3 ? 1 : 3); }
    let moved = false; at.forEach((v, i) => { const d = to[i] - v; if (Math.abs(d) > 0.0005) { at[i] = Math.abs(d) < 0.006 ? to[i] : v + d * clamp(dt * 9.5); moved = true; } }); if (moved) draw();
  } });
  draw();
}
