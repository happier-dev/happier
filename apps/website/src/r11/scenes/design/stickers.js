// A sheet of stickers as wide as the screen, and an invitation in the middle of it that is still a bit bare. Press a sticker or drag it:
// it peels off, lands on the invitation, and its place on the sheet stays empty. The line underneath says whose it is, as Insert does.
import { STILL, timeline } from '../scene.js';

const face = (y = 0, s = 1) => `<g transform="translate(0 ${y}) scale(${s})"><circle cx="-11" cy="0" r="3.6" fill="#2b1712"/><circle cx="11" cy="0" r="3.6" fill="#2b1712"/><path d="M-6 6q6 7 12 0" fill="none" stroke="#2b1712" stroke-width="3" stroke-linecap="round"/></g>`;
/** The stickers, each drawn in a square of 100 round its middle. */
const ART = {
  Tent: ['Forest friends', '<path d="M0-38 46 34H-46z" fill="#ff7a3d"/><path d="M0-38 17 34h-34z" fill="#5b1d12"/><path d="M0-38 9 34H-9z" fill="#ffd84a"/>'],
  Mushroom: ['Forest friends', '<path d="M-15 0h30l5 36q-20 9-40 0z" fill="#fff1dc"/><path d="M-44 4C-44-54 44-54 44 4q-44 16-88 0z" fill="#e5383f"/><circle cx="-18" cy="-20" r="8" fill="#fff"/><circle cx="14" cy="-26" r="10" fill="#fff"/><circle cx="29" cy="-7" r="6" fill="#fff"/>' + face(18, 0.8)],
  Campfire: ['Forest friends', '<path d="M-40 26 34 42M40 26-34 42" stroke="#7a4524" stroke-width="13" stroke-linecap="round"/><path d="M0-46C34-14 34 4 26 20 18 32-18 32-26 20-34 4-22-6-14-22-8-12-4-14 0-46z" fill="#ff6a2b"/><path d="M2-12C20 8 16 24 0 26-16 24-18 10-6 0q4 2 8-12z" fill="#ffd84a"/>'],
  Bear: ['Forest friends', '<circle cx="-27" cy="-25" r="14" fill="#8d5a34"/><circle cx="27" cy="-25" r="14" fill="#8d5a34"/><circle r="39" cy="3" fill="#a66b3f"/><ellipse cy="17" rx="19" ry="14" fill="#f0d3b0"/><ellipse cy="10" rx="7" ry="5" fill="#2b1712"/><circle cx="-15" cy="-6" r="4" fill="#2b1712"/><circle cx="15" cy="-6" r="4" fill="#2b1712"/>'],
  Strawberry: ['Picnic', '<path d="M0 44C-40 24-46-12-30-24-14-32 14-32 30-24 46-12 40 24 0 44z" fill="#ee3350"/><path d="M0-44v14M-30-24-16-36 0-26 16-36 30-24 12-16 0-22-12-16z" fill="#3f9d4f" stroke="#3f9d4f" stroke-width="6" stroke-linejoin="round"/><g fill="#ffe08a"><circle cx="-14" cy="0" r="3"/><circle cx="12" cy="-2" r="3"/><circle cx="0" cy="14" r="3"/><circle cx="-14" cy="20" r="3"/><circle cx="14" cy="18" r="3"/></g>'],
  Avocado: ['Picnic', '<path d="M0-44C22-44 22-20 32 2 42 28 22 44 0 44S-42 28-32 2C-22-20-22-44 0-44z" fill="#3c7a3a"/><path d="M0-35C15-35 14-16 23 4 31 25 16 35 0 35S-31 25-23 4C-14-16-15-35 0-35z" fill="#d6ec8b"/><circle cy="13" r="14" fill="#8d5a34"/>'],
  Sun: ['Weather', '<g stroke="#ffb224" stroke-width="9" stroke-linecap="round"><path d="M0-44v7M0 44v-7M-44 0h7M44 0h-7M-31-31l5 5M31 31l-5-5M-31 31l5-5M31-31l-5 5"/></g><circle r="27" fill="#ffd23d"/>' + face(-2)],
  Cloud: ['Weather', '<path d="M-28 24a19 19 0 0 1-2-38 25 25 0 0 1 48-7 21 21 0 0 1 8 45z" fill="#8fd0ff"/>' + face(6) + '<path d="M-18 34l-4 10M2 34l-4 10M22 34l-4 10" stroke="#2f7fe0" stroke-width="5" stroke-linecap="round"/>'],
  Rainbow: ['Weather', '<g fill="none" stroke-width="10"><path d="M-40 24a40 40 0 0 1 80 0" stroke="#ee3350"/><path d="M-30 24a30 30 0 0 1 60 0" stroke="#ffb224"/><path d="M-20 24a20 20 0 0 1 40 0" stroke="#2fae72"/><path d="M-10 24a10 10 0 0 1 20 0" stroke="#2f7fe0"/></g>'],
  Whale: ['Seaside', '<path d="M-44 6C-44-28 10-34 26-2 36-4 36-16 30-28q18-2 16 18Q46 36 0 36-44 36-44 6z" fill="#3b6fe0"/><path d="M-40 18Q-10 32 24 20 12 36 0 36-34 36-40 18z" fill="#cfe0ff"/><circle cx="-24" cy="4" r="4" fill="#fff"/><path d="M-10-30v-8M-10-38q-8-8-14-2M-10-38q8-8 14-2" stroke="#8fd0ff" stroke-width="5" fill="none" stroke-linecap="round"/>'],
  Fish: ['Seaside', '<path d="M-42 0C-24-32 14-30 24-4L44-20v42L24 6C14 32-24 32-42 0z" fill="#ff8f3d"/><path d="M-6-24q12 24 0 48M10-18q9 18 0 36" stroke="#fff" stroke-width="7" fill="none"/><circle cx="-24" cy="-5" r="4.5" fill="#2b1712"/>'],
  Cactus: ['House plants', '<path d="M-14 22V-24a14 14 0 0 1 28 0v46z" fill="#2fae72"/><path d="M-14 6h-8q-10 0-10-12v-8M14-4h8q10 0 10-11v-6" stroke="#2fae72" stroke-width="13" fill="none" stroke-linecap="round"/><path d="M-22 18h44l-5 27h-34z" fill="#d9486e"/><circle cx="0" cy="-40" r="7" fill="#ff8fb8"/>' + face(-10, 0.8)],
  Bolt: ['Shapes', '<path d="M12-46-30 6h24L-14 46 30-10H4z" fill="#ffd23d"/>'],
  Heart: ['Shapes', '<path d="M0 40C-58 0-44-38-20-38-8-38 0-26 0-26s8-12 20-12c24 0 38 38-20 78z" fill="#ff4d7e"/><path d="M-28-14q2-11 11-12" stroke="#fff" stroke-width="6" fill="none" stroke-linecap="round"/>'],
  Star: ['Shapes', '<path d="M0-45 13-15 45-12 21 9 28 41 0 24-28 41-21 9-45-12-13-15z" fill="#ffb224"/>' + face(-1)],
  Lolly: ['Picnic', '<rect x="-5" y="20" width="10" height="28" rx="5" fill="#d9b98a"/><path d="M-24 22v-40a24 24 0 0 1 48 0v40q0 5-5 5h-38q-5 0-5-5z" fill="#ff8fb8"/><path d="M-24-2h48v14h-48z" fill="#fff"/><path d="M-24 12h48v10q0 5-5 5h-38q-5 0-5-5z" fill="#7ad3c0"/>'],
};
const NAMES = Object.keys(ART);
const sticker = (n) => `<svg viewBox="-62 -62 124 124" aria-hidden="true"><g class="sk__w">${ART[n][1]}</g><g>${ART[n][1]}</g></svg>`;
/** The sheet: columns to the left and right of the invitation, three rows each. On a phone the first twelve stand under it. */
const COLS = [2.5, 3.5, 4.5, 5.5, 6.5, 7.5].flatMap((c) => [-c, c]), CELLS = COLS.flatMap((c, i) => [0, 1, 2].map((r) => ({ c, r, name: NAMES[(i * 3 + r) % NAMES.length] })));
/** Where a sticker lands on the invitation, in percent, with a turn. */
const SPOTS = [[20, 73, -9], [83, 76, 8], [51, 86, -3], [85, 16, 12], [14, 14, -12], [50, 13, 5], [88, 42, 6], [11, 44, -6]];
const START = ['Tent', 'Sun', 'Bear'];
const credit = (n) => `<b>${n}</b> from ${ART[n][0]} by @mira, CC BY 4.0`;

export const html = `<div class="sk">
  <div class="sk__sheet">${CELLS.map(({ c, r, name }, i) => `<button type="button" class="sk__c" data-i="${i}" aria-label="${name}" aria-pressed="false" style="--c:${c};--r:${r};--i:${i};--t:${((i * 7) % 13) - 6}deg">${sticker(name)}</button>`).join('')}
    <div class="sk__card"><svg viewBox="0 0 400 400" aria-hidden="true"><rect width="400" height="400" fill="#8fd3a4"/><path d="M0 268Q110 196 214 254T400 226V400H0z" fill="#4fae72"/><path d="M0 320Q140 268 260 312T400 296V400H0z" fill="#2c8456"/><g font-family="Caprasimo, Georgia, serif" font-size="68" text-anchor="middle" fill="#143d29"><text x="200" y="152">Summer</text><text x="200" y="216">camp</text></g><text x="200" y="250" font-family="Inter, sans-serif" font-size="17" font-weight="600" text-anchor="middle" fill="#143d29">Lake Maple, 4 to 9 July</text></svg><i></i></div></div>
  <p class="ds-say sk__say" aria-live="polite"><span>${credit('Tent')}</span></p>
</div>`;

export function mount(host) {
  const el = host.querySelector('.sk'), card = el.querySelector('.sk__card'), cells = [...el.querySelectorAll('.sk__c')], say = el.querySelector('.sk__say span');
  const on = new Map(); let used = false, next = 0.2, auto = 0, told = '';
  const tell = (n) => { if (told !== n) { told = n; say.innerHTML = credit(n); } };
  const free = () => { const taken = [...on.values()].map((v) => v.spot); return SPOTS.findIndex((_, i) => !taken.includes(i)); };
  /** A sticker is moved from its cell to a place on the card; both are measured, so it works at any size. */
  const lay = (b, v) => { const c = card.getBoundingClientRect(), r = b.getBoundingClientRect(), svg = b.firstElementChild, k = c.width / 400, x = c.left + (v.x / 100) * c.width - r.left - r.width / 2, y = c.top + (v.y / 100) * c.height - r.top - r.height / 2; svg.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${v.turn}deg) scale(${(k * 104 / r.width).toFixed(3)})`; };
  const off = (b) => { on.delete(b); b.classList.remove('is-off'); b.setAttribute('aria-pressed', 'false'); b.firstElementChild.style.transform = ''; };
  const stick = (b, at) => { let spot = at ? -1 : free(); if (spot < 0 && !at) { const [old, v] = on.entries().next().value; off(old); spot = v.spot >= 0 ? v.spot : 0; } const s = SPOTS[spot]; const v = at || { x: s[0], y: s[1], turn: s[2] }; v.spot = spot; on.set(b, v); b.classList.add('is-off'); b.setAttribute('aria-pressed', 'true'); lay(b, v); tell(b.getAttribute('aria-label')); };
  cells.forEach((b) => {
    let drag = null;
    b.addEventListener('pointerdown', (e) => { if (e.button || e.pointerType === 'touch') return; used = true; drag = { x: e.clientX, y: e.clientY, from: on.get(b), moved: false }; });
    addEventListener('pointermove', (e) => {
      if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      drag.moved = true; b.classList.add('is-held', 'is-off'); const r = b.getBoundingClientRect(); b.firstElementChild.style.transform = `translate(${(e.clientX - r.left - r.width / 2).toFixed(1)}px, ${(e.clientY - r.top - r.height / 2).toFixed(1)}px) rotate(-4deg) scale(1.08)`;
    });
    addEventListener('pointerup', (e) => { if (!drag) return; const moved = drag.moved; drag = null; if (!moved) return; b.classList.remove('is-held'); b.dataset.dragged = '1'; setTimeout(() => delete b.dataset.dragged, 0); const c = card.getBoundingClientRect(), x = ((e.clientX - c.left) / c.width) * 100, y = ((e.clientY - c.top) / c.height) * 100; if (x > 0 && x < 100 && y > 0 && y < 100) stick(b, { x, y, turn: -4 }); else off(b); });
    b.onclick = () => { if (b.dataset.dragged) return; used = true; if (on.has(b)) off(b); else stick(b); };
  });
  const byName = (n) => cells.find((b) => b.getAttribute('aria-label') === n && b.offsetParent !== null && b.getBoundingClientRect().left > -20 && b.getBoundingClientRect().right < innerWidth + 20) || cells.find((b) => b.getAttribute('aria-label') === n);
  const PLAY = ['Tent', 'Sun', 'Bear', 'Campfire', 'Mushroom', 'Whale'];
  let ready = false; document.fonts.ready.then(() => { ready = true; if (STILL) START.forEach((n) => stick(byName(n))); });
  timeline({ el, frame(t) { if (STILL || !ready || used || t < next) return; if (auto < PLAY.length) stick(byName(PLAY[auto])); else if (auto === PLAY.length + 1) { [...on.keys()].forEach(off); auto = -1; } auto += 1; next = t + (auto === PLAY.length ? 3 : 1.2); } });
  /** A sticker beyond the edge of the screen can't be reached with the keyboard either. */
  const reach = () => cells.forEach((b) => { const r = b.getBoundingClientRect(); b.tabIndex = r.width && r.left > -30 && r.right < innerWidth + 30 ? 0 : -1; });
  reach(); addEventListener('resize', () => { on.forEach((v, b) => lay(b, v)); reach(); });
}
