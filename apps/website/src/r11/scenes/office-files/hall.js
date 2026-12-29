// The hallway, five to nine. Five files are combed, dressed and about to go out to the customer, and each has jam on exactly one place: €91
// instead of €19, Anna instead of Priya. You point at it, an agent rubs just there, and the rest of the outfit stays as it was.
import { reserveHTML } from '../../engines/reserve.js';
import { cursor } from '../markup.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { file, lines, robot, words } from './parts.js';

const JAM = (x, y, w) => `<path class="hl-jam" d="M${x} ${y - 12}c-12 1-13 22 0 24 6 1 5 9 11 9s4-9 10-9h${w - 46}c6 0 3 15 10 15s4-14 10-15c14-3 13-23 0-24-7-1-${w - 40} 0-41 0z" fill="#b01f45"/><path class="hl-jam" d="M${x + 4} ${y - 7}q8-3 18-2" fill="none" stroke="#f28aa3" stroke-width="3" stroke-linecap="round"/>`;
/** What is wrong and what is right at one place: `was` stands on the jam, `is` on clean paper. */
const place = (was, is) => `<g class="hl-was">${was}</g><g class="hl-is">${is}</g>`;
const SLIDE = (inner) => `<rect x="36" y="126" width="160" height="112" rx="5" fill="#fbe0cd"/>${inner}${lines(258, [96, 60])}`;
const CAKE = '<path d="M-30 18h60v-20q0-7-7-7h-46q-7 0-7 7z" fill="#f6b8c6"/><path d="M-30 2q7 9 15 0t15 0 15 0 15 0v-4q0-7-7-7h-46q-7 0-7 7z" fill="#fff"/><path d="M-36 20h72" stroke="#a8643f" stroke-width="5" stroke-linecap="round"/><path d="M0-9v-13" stroke="#5aa9d6" stroke-width="4"/><path d="M0-36q8 9 0 14-8-5 0-14z" fill="#f4b942"/>';
const sum = (a, b, y, o = {}) => words(38, y, a, o) + (b ? words(194, y, b, { at: 'end', ...o }) : '');
/** `at` is the place in the drawing (230 by 340), `by` the agent that reaches it. */
const KIDS = [
  { k: 'p', extra: ['cap'], at: [116, 182], w: 90, by: 0, name: 'the picture that is upside down', says: 'Muuum.', line: '<b>The cake stands up again.</b> The slide around it is the same.', body: SLIDE(`${words(48, 148, 'Our new cake', { size: 15, weight: 700, fill: '#6b2f17' })}${place(`${JAM(82, 188, 74)}<g transform="translate(116 190) rotate(180)">${CAKE}</g>`, `<g transform="translate(116 206)">${CAKE}</g>`)}`) },
  { k: 'w', extra: ['tuft'], at: [92, 141], w: 120, by: 0, name: 'Dear Anna', says: 'Not in front of Priya!', line: '<b>Priya, not Anna.</b> Every other line of the letter stays.', body: `${place(JAM(46, 141, 112) + words(42, 147, 'Dear Anna,', { size: 19, font: 'Georgia, serif', fill: '#fff' }), words(38, 147, 'Dear Priya,', { size: 19, font: 'Georgia, serif' }))}${lines(172, [150, 156, 132, 150, 88])}${lines(250, [70])}` },
  { k: 'x', extra: ['side'], at: [176, 213], w: 60, by: 1, name: '€91 for delivery', says: 'Muuum.', line: '<b>Delivery is €19, not €91.</b> The total went along to €187.', body: `<path d="M34 122h164M34 148h164M34 174h164M34 200h164M34 226h164M140 122v130" stroke="#e6dfd2" stroke-width="2"/>${sum('Bread', '€48', 141)}${sum('Cakes', '€96', 167)}${sum('Coffee', '€24', 193)}${sum('Delivery', '', 219)}${place(JAM(160, 213, 46) + words(194, 219, '€91', { at: 'end', fill: '#fff', weight: 600 }), words(194, 219, '€19', { at: 'end', weight: 600, fill: '#13703c' }))}<path d="M34 252h164" stroke="#2b2622" stroke-width="2.500"/>${sum('Total', '', 273, { weight: 600 })}${place(words(194, 273, '€259', { at: 'end', weight: 600 }), words(194, 273, '€187', { at: 'end', weight: 600 }))}` },
  { k: 'p', extra: ['bow'], at: [102, 190], w: 110, by: 2, name: 'you attention', says: 'I can do it myself!', line: '<b>“Your”, with an r.</b> The font, the colours and slide 1 to 11 stay.', body: SLIDE(`${words(50, 164, 'Thank you for', { size: 17, weight: 700, fill: '#6b2f17' })}${place(JAM(56, 188, 122) + words(50, 194, 'you attention', { size: 17, weight: 700, fill: '#fff' }), words(50, 190, 'your attention', { size: 17, weight: 700, fill: '#6b2f17' }))}<path d="M50 214h52" stroke="#d2562c" stroke-width="6" stroke-linecap="round"/>`) },
  { k: 'w', extra: ['curls'], at: [96, 232], w: 124, by: 3, name: 'Kind regrets', says: 'Is it gone?', line: '<b>Kind regards, after all.</b> Nothing else was read as an invitation.', body: `${lines(130, [156, 148, 156, 120])}${lines(192, [150, 96])}${place(JAM(46, 232, 122) + words(42, 238, 'Kind regrets,', { size: 18, font: 'Georgia, serif', fill: '#fff' }), words(38, 238, 'Kind regards,', { size: 18, font: 'Georgia, serif' }))}<path d="M40 268c8-16 14-14 14 0 6-14 12-10 12-2s10 0 14-8 4 12 12 6 18-8 26-2" fill="none" stroke="#2b66c9" stroke-width="2.500" stroke-linecap="round"/>` },
];
const AGENTS = [['codex', -495], ['claude', -165], ['antigravity', 165], ['opencode', 495]], GAP = 330, FW = 200, FH = FW * (340 / 230), FLOOR = 392;
const spot = (i) => [(i - 2) * GAP - FW / 2 + (KIDS[i].at[0] / 230) * FW, FLOOR + 12 - FH + (KIDS[i].at[1] / 340) * FH];
const FIRST = '<b>Press the jam.</b> Only that place changes.';
const COAT = (x, hue, dark) => `<g transform="translate(${x} 96)"><path d="M0-10v14" stroke="#8a5f41" stroke-width="8" stroke-linecap="round"/><path d="M-6 4q6-8 12 0l22 12 12 78-18 4-6-40v72h-32V58l-6 40-18-4 12-78z" fill="${hue}"/><path d="M0 12v118" stroke="${dark}" stroke-width="3"/></g>`;
const HALL = `<svg class="hl-bg" viewBox="-1300 0 2600 460" aria-hidden="true"><path d="M-1300 366h2600v94h-2600z" fill="var(--floor)"/><path d="M-1300 352h2600v16h-2600z" fill="var(--skirt)"/>
  <path d="M-1200 86h440M-1240 86h-60" stroke="#8a5f41" stroke-width="12" stroke-linecap="round"/>${COAT(-1130, '#d9a13b', '#b07d20')}${COAT(-1030, '#3f73a8', '#2b5480')}${COAT(-920, '#c8584a', '#963a2f')}${COAT(-820, '#5d8f5a', '#43703f')}<g transform="translate(-1000 340)"><path d="M-70 14q0-16 22-16h12l20 12v8h-54zM6 14q0-16 22-16h12l20 12v8H6z" fill="#d9a13b"/></g>
  <g transform="translate(828 58)"><rect x="-14" y="-14" width="222" height="310" rx="6" fill="var(--frame)"/><rect width="194" height="294" fill="var(--out)"/><path d="M0 220q50-34 100-8t94-14v96H0z" fill="var(--grass)"/><circle cx="146" cy="58" r="24" fill="#ffd66e"/><path d="M60 294q30-60 34-86h16q6 30 44 86z" fill="var(--path)"/><path d="M0 0l-86 24v288L0 294z" fill="var(--door)"/><path d="M-70 44l54-14v104l-54 8zM-70 166l54-6v108l-54 12z" fill="#000" opacity=".12"/><circle cx="-14" cy="160" r="6" fill="#f4c95c"/></g><ellipse cx="920" cy="392" rx="120" ry="14" fill="var(--mat)"/>
  <g transform="translate(1160 80)"><rect width="120" height="150" rx="60" fill="var(--frame)"/><rect x="9" y="9" width="102" height="132" rx="51" fill="var(--glass)"/></g></svg>`;

export const html = `<div class="hl"><div class="hl__s"><div class="hl__w">${HALL}
    ${KIDS.map((x, i) => `<div class="hl__k" data-m="so" style="left:${(i - 2) * GAP - FW / 2}px;top:${FLOOR + 12 - FH}px;width:${FW}px">${file(x.k, x.body, x.extra)}</div>`).join('')}
    ${AGENTS.map(([id, x]) => `<i class="hl__r" style="left:${x - 52}px">${robot(id)}</i>`).join('')}
    <svg class="hl__arm" viewBox="-800 0 1600 460" aria-hidden="true"><path fill="none" stroke-width="11" stroke-linecap="round"/><g><circle r="9"/><path d="M-19-20q13-8 24-1 13-7 24 5 5 15-4 27-13 8-24 2-13 6-22-4-5-15 2-29z" fill="#fff" stroke="#7fb0dc" stroke-width="2"/><path d="M-14-9q19-6 38 1M-16 2q20-5 41 1M-3-20q-6 20-1 33M12-21q-3 20 1 34" fill="none" stroke="#a9cbe8" stroke-width="2.500"/></g></svg>
    ${KIDS.map((x, i) => { const [a, b] = spot(i); return `<p class="hl__q${x.says.length > 14 ? ' is-long' : ''}" style="left:${(i - 2) * GAP + 20}px;top:${FLOOR - FH - 26}px">${x.says}</p><button type="button" class="hl__b" style="left:${a - x.w / 2}px;top:${b - 25}px;width:${x.w}px" aria-label="Fix ${x.name}"><i>${cursor()}</i></button>`; }).join('')}</div></div>
  <p class="of-say ed-reserve"><span aria-live="polite">${FIRST}</span>${reserveHTML([FIRST, ...KIDS.map((x) => x.line)])}</p></div>`;

/** Seconds: you point, the arm is there, it rubs, the place is right, the arm is back. */
const T = { reach: 0.35, there: 0.75, right: 1.5, back: 1.95, end: 2.3 }, COATS = ['#e9e4d8', '#e5794e', '#6f92f5', '#cdbf9f'], ORDER = [2, 1, 3, 0, 4];
export function mount(host) {
  const el = host.querySelector('.hl'), world = el.querySelector('.hl__w'), kids = [...el.querySelectorAll('.hl__k')], says = [...el.querySelectorAll('.hl__q')], spots = [...el.querySelectorAll('.hl__b')], arm = el.querySelector('.hl__arm'), sleeve = arm.querySelector('path'), hand = arm.querySelector('g'), fist = hand.querySelector('circle'), text = el.querySelector('.of-say > span'), robots = [...el.querySelectorAll('.hl__r')];
  const clean = KIDS.map(() => false); let on = -1, since = 0, wait = 0.35, cam = 2;
  const done = (i) => { if (clean[i]) return; clean[i] = true; kids[i].dataset.clean = ''; kids[i].dataset.m = 'ok'; spots[i].disabled = true; text.innerHTML = KIDS[i].line; };
  const again = () => { clean.fill(false); kids.forEach((k) => { delete k.dataset.clean; k.dataset.m = 'so'; }); spots.forEach((s) => { s.disabled = false; }); text.innerHTML = FIRST; };
  const go = (i) => { on = i; since = 0; cam = i; spots.forEach((s, k) => s.toggleAttribute('data-on', k === i)); };
  spots.forEach((b, i) => { b.onclick = () => { if (STILL) { done(i); return; } if (on >= 0 && on !== i) { done(on); says[on].removeAttribute('data-on'); } go(i); }; });
  timeline({ el, frame(t, dt) {
    if (STILL) { arm.style.opacity = 0; return; }
    if (on < 0) { wait -= dt; if (wait <= 0) { const next = ORDER.find((i) => !clean[i]); if (next === undefined) { again(); wait = 0.9; } else go(next); } }
    else {
      since += dt; const i = on, [x, y] = spot(i), [, rx] = AGENTS[KIDS[i].by], k = since < T.back ? ease((since - T.reach) / (T.there - T.reach)) : 1 - ease((since - T.back) / (T.end - T.back)), rub = since > T.there && since < T.back, side = x > rx ? 1 : -1, sx = rx + side * 26, sy = 336;
      const hx = sx + side * 14 + (x - sx - side * 14) * k + (rub ? Math.sin(t * 26) * 13 : 0), hy = sy + 26 + (y - sy - 26) * k + (rub ? Math.cos(t * 21) * 5 : 0); arm.style.opacity = since > T.reach - 0.1 && since < T.end ? 1 : 0;
      sleeve.setAttribute('d', `M${sx} ${sy}Q${(sx + hx) / 2} ${Math.max(sy, hy) + 34 - k * 20} ${hx.toFixed(1)} ${hy.toFixed(1)}`); sleeve.setAttribute('stroke', COATS[KIDS[i].by]); fist.setAttribute('fill', COATS[KIDS[i].by]); hand.setAttribute('transform', `translate(${hx.toFixed(1)} ${hy.toFixed(1)}) rotate(${rub ? (Math.sin(t * 26) * 12).toFixed(1) : 0})`);
      kids[i].dataset.m = rub ? 'ow' : clean[i] ? 'ok' : 'so'; says[i].toggleAttribute('data-on', since > T.there && since < T.end + 0.5); if (since > T.there) spots[i].removeAttribute('data-on'); if (since > T.right) done(i);
      if (since > T.end + 0.55) { spots[i].removeAttribute('data-on'); says[i].removeAttribute('data-on'); on = -1; wait = clean.every(Boolean) ? 3 : 0.25; }
    }
    // Children don't stand still. The one whose turn it is wriggles, those who are done stand tall.
    kids.forEach((k, i) => { const rub = i === on && since > T.there && since < T.back; k.style.transform = rub ? `rotate(${(Math.sin(t * 13) * 2.6).toFixed(2)}deg)` : clean[i] ? `translateY(${(-Math.abs(Math.sin(t * 2.2 + i)) * 2).toFixed(1)}px)` : `rotate(${(Math.sin(t * 1.3 + i * 2) * 1.1).toFixed(2)}deg)`; });
    robots.forEach((r, i) => { r.style.transform = on >= 0 && KIDS[on].by === i ? `rotate(${spot(on)[0] > AGENTS[i][1] ? 5 : -5}deg)` : `rotate(${(Math.sin(t * 1.4 + i) * 1.5).toFixed(2)}deg)`; });
    const now = +(world.style.getPropertyValue('--cam') || 0), to = (cam - 2) * -GAP; world.style.setProperty('--cam', (now + (to - now) * clamp(dt * 7)).toFixed(1));
  } });
}
