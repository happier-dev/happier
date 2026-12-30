// A recording as a flip-book: silent, and every page is one moment. Riffle it with your thumb and see where the shop broke. The sticky
// notes are the moments you pinned; your agent gets those pages, your teammates the whole book.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const PAGES = 48, SECONDS = 12;
/** The moments pinned: page, note, and what the agent reads beside the picture. */
const PINS = [[9, 'Rolls added', 'The basket has a loaf and six rolls. The total is right.'], [24, 'Code typed', 'The promo code goes in. The total is still right.'], [31, 'Total: €NaN', 'Apply is pressed, and the total turns into €NaN. That is the moment it broke.']];
const time = (p) => `0:${String(Math.floor((p / PAGES) * SECONDS)).padStart(2, '0')}`;
const thumb = '<svg class="cuf__thumb" viewBox="0 0 170 260" aria-hidden="true"><path d="M160 206V92q-16-30-54-46L46 8Q28-2 18 10T26 40l40 40q-10 24 0 56t26 72z" fill="#e8b48c"/><path d="M46 8Q28-2 18 10T26 40l10 9q2-22 24-32z" fill="#f7dcc4"/><path d="M70 82q14 6 20 20" fill="none" stroke="#c98e66" stroke-width="4" stroke-linecap="round"/><path d="M82 196l84-12 4 76H88z" fill="#2f6f8f"/><path d="M78 188l88-13 2 22-87 13z" fill="#fff6e6"/></svg>';

export const html = `<div class="cuf"><div class="cuf__t"><div class="cuf__book"><i class="cuf__under"></i><canvas width="1120" height="700" aria-hidden="true"></canvas><canvas class="cuf__leaf" width="1120" height="700" aria-hidden="true"></canvas><i class="cuf__spine"></i>
      ${PINS.map(([p, note], i) => `<button type="button" class="cuf__pin"${i === 2 ? ' data-on' : ''} style="--i:${i}"><b>${note}</b><span>${time(p)}</span></button>`).join('')}${thumb}</div>
    <label class="cuf__scrub"><span class="cuf__vh">Flip through the recording</span><input type="range" min="0" max="${PAGES - 1}" value="${PINS[2][0]}"></label></div>
  <p class="cuf__say ed-reserve"><span aria-live="polite">${PINS[2][2]}</span>${reserveHTML([...PINS.map((p) => p[2]), 'A silent clip of twelve seconds, one page after the other.'])}</p></div>`;

/** One page: the shop's basket in its window, the way it was at that moment. */
function draw(c, page) {
  const s = (page / PAGES) * SECONDS, k = (a, b) => ease((s - a) / (b - a)), box = (x, y, w, h, r, fill, line) => { c.beginPath(); c.roundRect(x, y, w, h, r); if (fill) { c.fillStyle = fill; c.fill(); } if (line) { c.strokeStyle = line; c.lineWidth = 2; c.stroke(); } };
  const say = (t, x, y, size = 25, fill = '#2a1d14', weight = 400, align = 'left') => { c.font = `${weight} ${size}px Inter, sans-serif`; c.fillStyle = fill; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(t, x, y); };
  c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#fffdf7'; c.fillRect(0, 0, 1120, 700); box(70, 50, 960, 590, 18, '#f7ead6', '#cdbfa6'); c.save(); c.beginPath(); c.roundRect(70, 50, 960, 590, 18); c.clip(); c.fillStyle = '#e9e4da'; c.fillRect(70, 50, 960, 52); c.restore();
  ['#ff5f57', '#febc2e', '#28c840'].forEach((h, i) => { c.fillStyle = h; c.beginPath(); c.arc(100 + i * 26, 76, 8, 0, 7); c.fill(); }); box(330, 61, 440, 30, 9, '#fffdf9'); say('rye.example.com/basket', 550, 77, 18, '#7d7466', 400, 'center');
  say('Rye & Co.', 120, 150, 30, '#2a1d14', 600); say('Your basket', 120, 210, 40, '#2a1d14', 600);
  const line = (y, name, price) => { say(name, 120, y, 27); say(price, 560, y, 27, '#2a1d14', 400, 'right'); c.fillStyle = 'rgba(42,29,20,.14)'; c.fillRect(120, y + 27, 440, 2); };
  const rolls = s > 2; line(280, 'Rye loaf', '€5.40'); if (rolls) line(345, 'Rolls, 6', '€4.80'); else { box(120, 325, 190, 42, 21, null, '#b89a77'); say('+ Add 6 rolls', 215, 347, 21, '#2a1d14', 500, 'center'); }
  const code = 'RYE10'.slice(0, Math.round(5 * clamp((s - 4.2) / 1.5))), bad = s > 7.4; box(660, 190, 210, 54, 12, '#fff', s > 3.8 && s < 6.6 ? '#7a5230' : '#cdbfa6'); say(code || 'Promo code', 680, 218, 23, code ? '#2a1d14' : '#a79a86'); box(884, 190, 106, 54, 12, '#ecd9bd'); say('Apply', 937, 218, 22, '#2a1d14', 500, 'center');
  say('Total', 660, 330, 27, '#6b5a48'); if (bad) { c.save(); c.translate(825, 332); c.rotate(s < 7.7 ? Math.sin(page * 9) * 0.06 : 0); say('€NaN', 0, 0, 62, '#c9382b', 700, 'center'); c.restore(); } else say(rolls ? '€10.20' : '€5.40', 990, 330, 46, '#2a1d14', 600, 'right');
  box(660, 400, 330, 74, 16, bad ? '#bfa98c' : '#4a2a18'); say('Order for tomorrow', 825, 438, 26, '#fff6e6', 500, 'center');
  if (bad) { c.strokeStyle = '#c9382b'; c.lineWidth = 6; c.beginPath(); c.ellipse(825, 332, 150, 62, -0.06, 0.2, 6.7); c.stroke(); }
  // The pointer, from one thing to the next.
  const way = [[0, 420, 560], [1.6, 230, 350], [2.4, 230, 350], [3.7, 740, 222], [6.2, 740, 222], [7.1, 945, 222], [7.6, 945, 222], [9.4, 850, 446], [9.9, 850, 446], [10.6, 905, 470], [11.2, 820, 452], [12, 880, 462]], n = Math.max(1, way.findIndex((w) => w[0] >= s)), [a, x0, y0] = way[n - 1], [b, x1, y1] = way[n], e = k(a, b), x = x0 + (x1 - x0) * e, y = y0 + (y1 - y0) * e;
  for (const [press, px, py] of [[2, 230, 350], [7.3, 945, 222], [9.7, 850, 446]]) { const q = (s - press) / 0.9; if (q > 0 && q < 1) { c.strokeStyle = `rgba(180,81,42,${1 - q})`; c.lineWidth = 5; c.beginPath(); c.arc(px, py, 14 + q * 34, 0, 7); c.stroke(); } }
  c.save(); c.translate(x, y); c.scale(2.3, 2.3); c.beginPath(); c.moveTo(0, 0); c.lineTo(14.4, 8.1); c.lineTo(7.9, 9.8); c.lineTo(4.5, 15.8); c.closePath(); c.fillStyle = '#d97757'; c.strokeStyle = '#fff'; c.lineWidth = 1.8; c.lineJoin = 'round'; c.stroke(); c.fill(); c.restore();
  say(`${page + 1}`, 1072, 668, 22, '#a79a86', 500, 'center'); say(time(page), 96, 668, 22, '#a79a86', 500, 'center');
}

export function mount(host) {
  const el = host.querySelector('.cuf'), book = el.querySelector('.cuf__book'), [under, leaf] = [...el.querySelectorAll('canvas')], pins = [...el.querySelectorAll('.cuf__pin')], range = el.querySelector('input'), say = el.querySelector('.cuf__say span'), thumbEl = el.querySelector('.cuf__thumb'), a = under.getContext('2d'), b = leaf.getContext('2d');
  let page = -1, want = PINS[2][0], turn = 1, held = false, drag = null;
  const show = (p) => {
    if (p === page || !a) return; const back = p < page; if (page >= 0 && !STILL) { draw(b, back ? p : page); leaf.dataset.back = back; turn = 0; } page = p; draw(a, p); range.value = p; range.setAttribute('aria-valuetext', `${time(p)} of 0:12`);
    const pin = PINS.findLastIndex((x) => p >= x[0]); pins.forEach((n, i) => n.toggleAttribute('data-on', i === pin && p - PINS[i][0] < 14)); set(say, pin < 0 ? 'A silent clip of twelve seconds, one page after the other.' : PINS[pin][2]);
  };
  const LAP = PAGES / 9 + 6.4;
  const api = timeline({
    el, len: LAP, still: 0,
    frame(t, dt) {
      if (!held) { // It riffles by itself and rests on every note.
        let u = t; want = 0; for (const [p, , , rest = p === 31 ? 4.2 : 0.9] of [...PINS, [PAGES - 1, '', '', 0]]) { const need = (p - want) / 9; if (u < need) { want += Math.floor(u * 9); u = -1; break; } u -= need; want = p; if (u < rest) { u = -1; break; } u -= rest; } if (STILL) want = PINS[2][0];
      }
      if (STILL) show(want); else if (want !== page && turn > 0.55) { const far = want - page; show(Math.abs(far) > 1 && page >= 0 ? page + Math.sign(far) * Math.max(1, Math.round(Math.abs(far) / 4)) : want); }
      turn = Math.min(1, turn + dt / 0.17); const back = leaf.dataset.back === 'true', k = back ? 1 - turn : turn; leaf.style.visibility = turn < 1 ? 'visible' : 'hidden'; leaf.style.transform = `rotateY(${(-172 * ease(k)).toFixed(1)}deg)`; leaf.style.filter = `brightness(${(1 - 0.3 * Math.sin(k * Math.PI)).toFixed(2)})`;
      thumbEl.style.transform = `translate(${(Math.sin(turn * Math.PI) * -9).toFixed(1)}px,${(Math.sin(turn * Math.PI) * -7).toFixed(1)}px)`;
    },
  });
  const pick = (p) => { held = true; want = clamp(p, 0, PAGES - 1); if (STILL) show(want); };
  pins.forEach((n, i) => { n.onclick = () => pick(PINS[i][0]); }); range.oninput = () => pick(+range.value); range.onfocus = () => pick(page);
  book.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; drag = { x: e.clientX, p: page }; book.setPointerCapture(e.pointerId); });
  book.addEventListener('pointermove', (e) => { if (drag) pick(Math.round(drag.p + ((e.clientX - drag.x) / book.clientWidth) * PAGES)); });
  for (const end of ['pointerup', 'pointercancel']) book.addEventListener(end, () => { drag = null; });
  document.fonts?.ready.then(() => { const p = page; page = -1; show(Math.max(0, p)); });
  return api;
}
