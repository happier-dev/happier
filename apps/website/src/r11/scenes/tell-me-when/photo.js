// The old film trick. A photo of the tidy bakery hangs in front of the security camera, so the screen shows a quiet night while raccoons carry out
// the cakes behind it. A number that stopped arriving looks just as calm. After a while the screen says how old its picture is, and the guard
// jumps up. Take the photo down and see what is left.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { BELL } from './count.js';

/** Eight cakes on two shelves, 84 by 74 each, standing on their bottom edge. */
const CAKES = [
  '<path d="M10 34h64v32q0 6-6 6H16q-6 0-6-6z" fill="#fff3e0"/><path d="M10 34c0-16 64-16 64 0 0 10-10 6-12 14-4 8-10-2-16 2-6 6-12-4-18 0-8 2-18-4-18-16z" fill="#ef7f8f"/><circle cx="42" cy="16" r="8" fill="#d8383f"/>',
  '<path d="M12 46h60v26H12zM22 22h40v24H22z" fill="#8a5238"/><path d="M12 46h60v7H12zM22 22h40v6H22z" fill="#fff"/><path d="M42 22V8" stroke="#ffd45e" stroke-width="5"/><circle cx="42" cy="6" r="5" fill="#ff9d3b"/>',
  '<path d="M10 72c0-26 14-36 32-36s32 10 32 36z" fill="#e2a75a"/><path d="M18 52c10-14 38-14 48 0-10 4-14 10-24 6-10 4-18 0-24-6z" fill="#fff6e0"/>',
  '<path d="M14 40h56l-8 32H22z" fill="#7cb7d8"/><path d="M12 40c0-24 60-24 60 0 0 6-60 6-60 0z" fill="#ffd9ea"/><circle cx="42" cy="16" r="6" fill="#7a4bb8"/>',
  '<path d="M6 60c10-34 62-34 72 0-10 14-20 2-36 2S16 74 6 60z" fill="#d9933f"/><path d="M24 40l6 22M42 36v26M60 40l-6 22" stroke="#a8641f" stroke-width="4" stroke-linecap="round"/>',
  '<path d="M10 42h64v30H10z" fill="#ffe08a"/><path d="M10 52h64v6H10z" fill="#e2716b"/><path d="M10 42c0-10 64-10 64 0z" fill="#fff"/><g fill="#7cb86a"><circle cx="24" cy="34" r="6"/><circle cx="42" cy="31" r="6"/><circle cx="60" cy="34" r="6"/></g>',
  '<path d="M14 72c-6-20 6-34 28-34s34 14 28 34z" fill="#5b3524"/><path d="M20 50c10-12 34-12 44 0-6 8-38 8-44 0z" fill="#f8efe2"/><circle cx="42" cy="36" r="6" fill="#d8383f"/>',
  '<circle cx="42" cy="46" r="26" fill="#e9a3c0"/><circle cx="42" cy="46" r="9" fill="var(--hole)"/><path d="M26 34l5 4M56 30l-4 5M62 50l-6 1M30 62l3-5M50 66l-2-6" stroke="#fff" stroke-width="4" stroke-linecap="round"/>',
];
const AT = (i) => [26 + (i % 4) * 104, i < 4 ? 34 : 150], ORDER = [2, 4, 1, 7];
const shelves = (cls = '') => `<svg class="ph__sh ${cls}" viewBox="0 0 450 236" aria-hidden="true">${[108, 224].map((y) => `<rect x="4" y="${y}" width="442" height="12" rx="4" fill="#8a5a38"/>`).join('')}${CAKES.map((c, i) => `<g data-cake="${i}" transform="translate(${AT(i).join(' ')})">${c}</g>`).join('')}</svg>`;
const COON = (cake) => `<svg class="ph__co" viewBox="0 0 150 190" aria-hidden="true"><g transform="translate(34 0)">${CAKES[cake]}</g><g class="ph__tail"><path d="M40 160C8 160-2 134 6 108" fill="none" stroke="#8d929c" stroke-width="22" stroke-linecap="round"/><path d="M10 122l-17-5M20 145l-17 9M38 151l-3 19" stroke="#33363f" stroke-width="10"/></g><path class="ph__leg" d="M62 160v20" stroke="#33363f" stroke-width="14" stroke-linecap="round"/><path class="ph__leg ph__leg--2" d="M92 160v20" stroke="#33363f" stroke-width="14" stroke-linecap="round"/><ellipse cx="77" cy="138" rx="36" ry="36" fill="#8d929c"/><ellipse cx="80" cy="146" rx="22" ry="24" fill="#c3c7cf"/><path d="M50 128C36 112 38 92 46 78M104 128c14-16 12-36 4-50" fill="none" stroke="#6f747f" stroke-width="12" stroke-linecap="round"/><path d="M46 92l4-20 18 10zM108 92l-2-20-18 10z" fill="#6f747f"/><ellipse cx="78" cy="102" rx="33" ry="25" fill="#a5aab4"/><path d="M46 100c10-14 24-10 32-4 8-6 22-10 32 4-8 14-22 14-32 6-10 8-24 8-32-6z" fill="#2b2d36"/><circle cx="66" cy="100" r="4.500" fill="#fff"/><circle cx="92" cy="100" r="4.500" fill="#fff"/><circle cx="67" cy="100" r="2.200" fill="#111"/><circle cx="93" cy="100" r="2.200" fill="#111"/><ellipse cx="79" cy="114" rx="5" ry="4" fill="#111"/></svg>`;
const CAM = '<svg class="ph__cam" viewBox="0 0 130 90" aria-hidden="true"><path d="M8 4v52M8 34h34" stroke="#59606e" stroke-width="10" stroke-linecap="round"/><rect x="32" y="16" width="70" height="38" rx="8" fill="#d6dae2"/><rect x="98" y="22" width="20" height="26" rx="4" fill="#2b2f3a"/><circle cx="46" cy="28" r="4" fill="#ef4f4f"/></svg>';
const FACE = '<svg class="ph__face" viewBox="0 0 220 170" aria-hidden="true"><path d="M26 66l8-54 48 26zM194 66l-8-54-48 26z" fill="#6f747f"/><path d="M14 176C0 70 60 26 110 26s110 44 96 150z" fill="#a5aab4"/><path d="M20 104c26-38 66-26 90-8 24-18 64-30 90 8-22 40-62 40-90 18-28 22-68 22-90-18z" fill="#2b2d36"/><circle cx="74" cy="102" r="17" fill="#fff"/><circle cx="146" cy="102" r="17" fill="#fff"/><circle cx="77" cy="103" r="7" fill="#111"/><circle cx="143" cy="103" r="7" fill="#111"/><ellipse cx="110" cy="140" rx="13" ry="9" fill="#111"/><path d="M96 156q14 8 28 0" stroke="#111" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M60 146l-40 10M62 156l-36 18M160 146l40 10M158 156l36 18" stroke="#fff" stroke-width="2.500"/></svg>';
const SAYS = ['The last picture is from <b>Sunday, 23:00</b>. That isn’t good news, and it isn’t bad news. It’s old news, and you hear it once.', 'The picture is live again. <b>What you see now counts.</b> What you didn’t see stays unknown.'];

export const html = `<div class="ph" data-s="old"><div class="ph__stage" aria-hidden="true"><div class="ph__shop"><i class="ph__floor"></i>${shelves('ph__real')}${ORDER.map((c) => COON(c)).join('')}<div class="ph__eye">${CAM}<div class="ph__photo">${shelves()}</div></div></div>
    <div class="ph__room"><div class="ph__guard">${person('jonas', { full: true }).replace('</svg>', '<path d="M34 38c0-30 52-30 52 0z" fill="#2f4a7a"/><path d="M34 34h58q8 4 4 9H34z" fill="#1f3355"/><circle cx="60" cy="25" r="5" fill="#f2c14e"/></svg>')}<p class="ph__say"><span data-a>Quiet night.</span><span data-b>Wait a second.</span><span data-c>My croissants!</span></p></div>
      <div class="ph__tv"><div class="ph__pic">${shelves('ph__tvs')}${FACE}<b class="ph__time"><span data-old>Sun 23:00</span><span data-new>Live</span></b></div><p class="ph__note">${BELL}<span>Nothing new since Sunday, 23:00</span></p><i></i></div></div></div>
  <div class="ph__k"><button type="button" class="go">Take the photo down</button></div><p class="tw-s ed-reserve"><span aria-live="polite">${SAYS[0]}</span>${reserveHTML(SAYS)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ph'), shop = el.querySelector('.ph__shop'), coons = [...el.querySelectorAll('.ph__co')], real = [...el.querySelectorAll('.ph__real [data-cake]')], tv = [...el.querySelectorAll('.ph__tvs [data-cake]')], photo = el.querySelector('.ph__photo'), go = el.querySelector('.go'), says = el.querySelector('.tw-s > span');
  const FIRST = 0.2, STEP = 1.15, WALK = 2.6, OLD = 4.8; let from = 0, off = -1, said = 0;
  const scene = timeline({ el, still: OLD + 2, frame(now) {
    if (!STILL && (off < 0 ? now - from > 12 : now - off > 6)) { from = now; off = -1; }
    const t = STILL ? OLD + 2 : now - from, d = off < 0 ? -1 : STILL ? 3 : now - off, W = shop.offsetWidth, w = coons[0].offsetWidth, gone = (i) => ORDER.slice(0, ORDER.length).some((c, n) => c === i && (d >= 0 || t > FIRST + n * STEP + WALK * 0.42));
    el.dataset.s = d >= 0.35 ? 'live' : t > OLD ? 'old' : 'calm'; real.forEach((g, i) => { g.style.opacity = gone(i) ? 0 : 1; }); tv.forEach((g, i) => { g.style.opacity = d >= 0.35 && gone(i) ? 0 : 1; });
    // One after another comes from the right with empty paws, takes a cake and leaves again. The last one is still there when the photo goes.
    coons.forEach((c, n) => {
      const u = (t - FIRST - n * STEP) / WALK, caught = d >= 0 && n === coons.length - 1, x = caught ? W * 0.42 : u < 0.42 ? W + 20 - (u / 0.42) * (W * (0.62 - n * 0.06) + 20) : W * (0.38 + n * 0.06) + ((u - 0.42) / 0.58) * (W * 0.7 + w), full = caught || u > 0.42; c.style.opacity = caught || (u > 0 && u < 1 && d < 0) ? 1 : 0;
      c.style.transform = `translate(${x.toFixed(1)}px, ${(caught ? 0 : -Math.abs(Math.sin(now * 13 + n)) * 6).toFixed(1)}px)`; c.toggleAttribute('data-full', full); c.toggleAttribute('data-still', caught);
    });
    const fall = clamp(d / 0.5); photo.style.transform = `rotate(${(Math.sin(now * 1.3) * (STILL ? 0 : 2) + fall * 40).toFixed(1)}deg) translateY(${(fall * fall * 320).toFixed(1)}px)`; photo.style.opacity = d >= 0 ? 1 - clamp((d - 0.35) / 0.15) : 1;
    const s = d >= 0.35 ? 1 : 0; if (s !== said) { said = s; says.innerHTML = SAYS[s]; }
  } });
  go.onclick = () => { if (scene.t - from < OLD) from = scene.t - OLD; off = scene.t; scene.redraw(); };
}
