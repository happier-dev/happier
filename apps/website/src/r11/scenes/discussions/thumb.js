// Hitchhiking. This morning an agent asked something and drove on. Hours later you put your thumb out, and the lorry that is long past you
// brakes and comes all the way back in reverse. What it had asked still stands on its side, now with your reaction stuck to it.
// Truth: plans/2026-12-01-happier-design/PLAN-E FE1-FE3: only in a Session, and only from people who may write there, does a reaction reach the agent.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { head, stand } from './cast.js';

const HAND = '<path d="M20 74V46h17l11-28c2-8 14-6 13 4l-4 18h20c9 0 11 8 7 12 5 4 3 11-1 13 3 5 1 10-4 12 1 6-3 9-9 9H44c-6 0-10-3-14-3z" fill="#e0a87e" stroke="#7d4a28" stroke-width="3.5" stroke-linejoin="round"/><path d="M6 42h17v48H6z" fill="#e8a13a" stroke="#7d4a28" stroke-width="3.5"/><path d="M62 52h22M62 65h20M62 77h16" stroke="#7d4a28" stroke-width="3" stroke-linecap="round"/>';
const SIGNS = [
  { key: 'Thumbs up', art: HAND, says: 'On it. The old coupons go.', line: 'It had moved on hours ago. Your thumb brings it back to exactly that question.' },
  { key: 'Thumbs down', art: `<g transform="rotate(180 50 53)">${HAND}</g>`, says: 'Then they stay. Good to know.', line: 'A “no” counts just as much, and you didn’t have to write a word.' },
  { key: 'A sticker', art: '<path d="M50 6l12 20 23-3-6 23 17 15-21 9 1 24-22-9-16 18-9-22-24 0 9-22L0 44l22-8 0-24 20 11z" fill="#fff"/><path d="M50 16l9 17 19-2-5 19 14 12-17 7 0 19-17-7-13 14-7-17-19 0 7-18-13-13 18-6 1-19 16 9z" fill="#ff5d8f"/><circle cx="41" cy="48" r="4" fill="#3a1022"/><circle cx="60" cy="48" r="4" fill="#3a1022"/><path d="M39 59q12 13 24 0z" fill="#3a1022"/>', says: 'I’ll take that as a yes!', line: 'Emoji, stickers from your own packs or a GIF: they all come from the same button.' },
];
const ASK = ['Shall I delete', 'the old coupons?'], TIMES = ['08:40', '14:40'];
const wheel = (x) => `<g class="dhi-w"><circle cx="${x}" cy="196" r="27" fill="#26232c"/><circle cx="${x}" cy="196" r="12" fill="#b9bec8"/><path d="M${x} 185v22M${x - 11} 196h22" stroke="#6b7080" stroke-width="3"/></g>`;
const LORRY = `<svg class="dhi__l" viewBox="0 0 560 226" overflow="visible" aria-hidden="true"><path d="M0 186h540v12H0z" fill="#3a3644"/><path d="M4 20h374v168H4z" fill="#fff6e8"/><path d="M4 20h374v14H4zM4 172h374v16H4z" fill="#dd7d57"/><text x="28" y="66" font-size="16" fill="#8d6a55">Claude Code, 08:40</text><text x="28" y="104" font-size="33" font-weight="600" fill="#2b1a12">${ASK[0]}</text><text x="28" y="143" font-size="33" font-weight="600" fill="#2b1a12">${ASK[1]}</text>
  <path d="M388 188V62c0-8 5-14 14-14h72c10 0 17 5 22 14l28 52c3 5 4 9 4 15v59z" fill="#dd7d57"/><path d="M446 64h30c6 0 10 2 13 8l24 44h-67z" fill="#cfeaf6"/>${head('claude', 438, 52, 0.62)}<path d="M446 116h68v14h-68z" fill="#dd7d57"/><path d="M402 134h26" stroke="#8d4326" stroke-width="6" stroke-linecap="round"/><path d="M516 144h12v18h-12z" fill="#ffe28a"/><path class="dhi-brake" d="M0 146h9v24H0z"/>${wheel(76)}${wheel(142)}${wheel(456)}
  <g class="dhi__st" transform="translate(306 112) scale(.72)"></g></svg>`;

export const html = `<div class="dhi" data-back><div class="dhi__s"><svg class="dhi__bg" viewBox="-1000 0 2000 300" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><circle class="dhi-sun" cx="420" cy="62" r="36" fill="#fff3c4"/><path d="M-1000 190q240-80 520-20t520-10 480 10 480-10v140h-2000z" fill="var(--hill)"/><path d="M-1000 236q400-46 960-8t1040-14v86h-2000z" fill="var(--field)"/>${Array.from({ length: 13 }, (_, i) => `<path d="M${-960 + i * 160} 186v56" stroke="#7b5b3f" stroke-width="6"/><path d="M${-974 + i * 160} 196h28" stroke="#7b5b3f" stroke-width="5"/>`).join('')}<path d="${Array.from({ length: 12 }, (_, i) => `M${-960 + i * 160} 196q80 26 160 0`).join('')}" fill="none" stroke="#7b5b3f" stroke-width="1.6"/></svg>
    <i class="dhi__r" aria-hidden="true"></i><p class="dhi__t">${TIMES[1]}</p>${LORRY}<p class="dhi__b ed-reserve"><span>${SIGNS[0].says}</span>${reserveHTML(SIGNS.map((s) => s.says))}</p><p class="dhi__p" aria-hidden="true"><i>beep</i><i>beep</i><i>beep</i></p>
    <div class="dhi__y" aria-hidden="true"><svg class="dhi__h" viewBox="-6 -6 108 112">${SIGNS[0].art}</svg>${stand('maya')}</div></div>
  <div class="dk" role="group" aria-label="Your reaction">${SIGNS.map((s, i) => `<button type="button" aria-pressed="${!i}"><svg viewBox="-6 -6 108 112" aria-hidden="true">${s.art}</svg>${s.key}</button>`).join('')}</div>
  <p class="dhi__x ed-reserve"><span aria-live="polite">${SIGNS[0].line}</span>${reserveHTML(SIGNS.map((s) => s.line))}</p></div>`;

/** Seconds: it has driven past, the hours have gone by, the thumb is out, it is back, it drives off. */
const T = { past: 1.9, late: 2.8, turn: 3.2, back: 5.4, off: 9.6, end: 10.8 };
export function mount(host) {
  const el = host.querySelector('.dhi'), $ = (s) => el.querySelector(s), stage = $('.dhi__s'), lorry = $('.dhi__l'), hand = $('.dhi__h'), clock = $('.dhi__t'), bubble = $('.dhi__b'), says = $('.dhi__b span'), stuck = $('.dhi__st'), line = $('.dhi__x span'), sun = $('.dhi-sun'), keys = [...el.querySelectorAll('.dk button')], wheels = [...el.querySelectorAll('.dhi-w')];
  let sign = 0, began = 0, held = false; stuck.innerHTML = SIGNS[0].art;
  const take = (i) => { sign = i; press(keys, i); hand.innerHTML = stuck.innerHTML = SIGNS[i].art; set(says, SIGNS[i].says); set(line, SIGNS[i].line); };
  const scene = timeline({ el, frame(t) {
    let u = STILL ? T.back + 1 : t - began; if (u > T.end) { if (held) u = T.back + 1; else { take((sign + 1) % SIGNS.length); began = t; u = 0; } } else if (held && u > T.off - 0.1) { began = t - T.back - 1; u = T.back + 1; }
    const W = stage.offsetWidth, w = lorry.clientWidth || 1, stop = parseFloat(getComputedStyle(lorry).getPropertyValue('--stop')) * W / 100 || 0, x = u < T.turn ? -w - 80 + clamp(u / T.past) ** 1.2 * (W + w + 120) : u < T.off ? W + 40 + ease((u - T.turn) / (T.back - T.turn)) * (stop - W - 40) : stop + ease((u - T.off) / (T.end - T.off)) * (W - stop + 60), rolls = u < T.past || (u > T.turn && u < T.back) || u > T.off;
    lorry.style.transform = `translate(${x.toFixed(1)}px, ${rolls ? (Math.sin(t * 40) * 1.2).toFixed(1) : 0}px)`; const turn = (x / 27) * (560 / w); wheels.forEach((n, i) => { n.style.transform = `rotate(${turn.toFixed(2)}rad)`; });
    const out = u > T.late, back = u > T.back && u < T.off; el.toggleAttribute('data-out', out && u < T.off); el.toggleAttribute('data-back', back); el.toggleAttribute('data-beep', u > T.turn + 0.2 && u < T.back - 0.15); el.toggleAttribute('data-gone', u < T.back);
    const k = STILL ? 1 : clamp((u - 1.5) / (T.late - 1.5)), mins = Math.round(520 + k * 360); set(clock, `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`); sun.style.transform = `translate(${(-760 + k * 760).toFixed(0)}px, ${(40 - Math.sin(k * Math.PI) * 40).toFixed(0)}px)`;
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; take(i); began = scene.t - T.late; scene.redraw(); }; }); scene.redraw();
}
