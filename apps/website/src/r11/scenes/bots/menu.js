// A restaurant with a hundred and forty numbers on its menu, and you always order the 23. The waiter is Happier's planet with a bow tie. It
// asks what you feel like, recommends one thing, and brings it when you say yes. What an update changed, it tells you too.
import { facts } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, isDark, lerp, press, set, timeline } from '../scene.js';

/** What you feel like, the number the waiter puts its finger on, what it says, and what it says once you agreed. `art` is what lies on the plate. */
const ORDERS = [
  { key: 'A quiet evening', n: 31, art: 'moon', ask: 'The 31. Quiet from ten at night to seven, on this phone. Shall I set it up?', done: 'Quiet tonight. You can change the hours whenever you like.' },
  { key: 'Something for two', n: 47, art: 'laptop', ask: 'The 47. Your old laptop could work, too. Want me to open Machines?', done: 'Here is Machines. Let’s add the laptop together.' },
  { key: 'No hands', n: 58, art: 'mic', ask: 'The 58. You can just say it. Shall I switch Voice on?', done: 'Voice is on. Say what you need.' },
  { key: 'Every Monday', n: 64, art: 'clock', ask: 'The 64. A report every Monday at nine. Shall I set it up?', done: 'Done. The first one is there on Monday at nine.' },
  { key: 'What changed?', n: 112, art: 'star', ask: 'Three things since Tuesday’s update. One is for you: a Bot can watch your pull request. Want to see it?', done: 'Here it is. The other two can wait.' },
];
const YES = 'Yes, please', NO = 'Not now', OFF = 'Of course. Nothing has changed.', USUAL = 23, ALL = 140;
const ART = {
  moon: ['...yyyy...', '..yyy.....', '.yyy......', '.yyy......', '.yyy......', '.yyyy...y.', '..yyyyyyy.', '...yyyyy..'],
  laptop: ['..dddddddd..', '..dbbbbbbd..', '..dbwbbwbd..', '..dbbbbbbd..', '..dbwwwwbd..', '..dddddddd..', 'gggggggggggg'],
  mic: ['...rrr...', '..rrrrr..', '..rrrrr..', '..rrrrr..', 'd.rrrrr.d', 'd..rrr..d', '.d.....d.', '..ddddd..', '....d....'],
  clock: ['..ddddd..', '.dwwwwwd.', 'dwwwdwwwd', 'dwwwdwwwd', 'dwwwdddwd', 'dwwwwwwwd', '.dwwwwwd.', '..ddddd..'], star: ['....o....', '....o....', '...ooo...', 'ooooooooo', '..ooooo..', '..ooooo..', '.oo...oo.', '.o.....o.'],
};
const PAINT = { y: '#f5b52e', d: '#3a3340', b: '#7fb7e8', w: '#ffffff', g: '#aeb6c4', r: '#e2574a', o: '#ef7d35' }, GUESTS = ['cleo', 'fern', 'atlas', 'echo', 'juno', 'pip', 'iris', 'penny', 'nova', 'otto', 'quill', 'tilde'];
const BALL = ['#ffe28a', '#ffc24c', '#fb9238', '#ee6540', '#cc4259', '#8a3074', '#4a3aa0', '#2c5fcc', '#1d4bb0'];

export const html = `<div class="mu"><div class="mu__a"><canvas aria-hidden="true"></canvas><i class="mu__y"></i><i class="mu__w"></i>
    <div class="mu__b" data-on><p class="ed-reserve"><span aria-live="polite">${ORDERS[0].ask}</span>${reserveHTML([...ORDERS.flatMap((o) => [o.ask, o.done]), OFF])}</p><p class="mu__o"><button type="button" class="go">${YES}</button><button type="button">${NO}</button></p></div></div>
  <div class="mu__k" role="group" aria-label="What do you feel like?">${ORDERS.map((o, i) => `<button type="button" aria-pressed="${!i}">${o.key}</button>`).join('')}</div>
  ${facts([['It asks first', 'It can set things up for you. By default it asks before each change, and it opens a page only when you agree.'], ['One good idea at a time', 'It starts from what you want to do and suggests the next useful step, not a list of everything.'], ['When something doesn’t work', 'It looks before it advises: is the computer asleep, is an agent signed out? Then it tells you what it saw.'], ['Read its instructions', 'Ask Happier is an ordinary Bot. Rename it, and change how it works with you.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.mu'), area = el.querySelector('.mu__a'), [you, waiter] = area.querySelectorAll('i'), words = el.querySelector('.mu__b span'), bubble = el.querySelector('.mu__b'), [yes, no] = el.querySelectorAll('.mu__o button'), keys = [...el.querySelectorAll('.mu__k button')];
  let now = 0, since = 0, done = -1, off = false, held = false, at, mark = null;
  import('./pixels.js').then(({ bot, letters, picture, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } }), c = me.c;
    const place = () => { at = { y: spot(area, me, you), w: spot(area, me, waiter) }; mark = null; };
    const grid = () => { const cols = me.W < 300 ? 14 : 20, rows = Math.ceil(ALL / cols), w = cols * 13 + 9, h = rows * 8 + 9; return { cols, w, h, x: at.y.x - Math.round(w / 2), y: at.y.y - h }; };
    const where = (g, n) => [g.x + 6 + ((n - 1) % g.cols) * 13, g.y + 6 + Math.floor((n - 1) / g.cols) * 8];
    function room(t, y) {
      const dark = isDark(); for (let i = 0; i < me.W / 46; i++) { const x = 18 + i * 46, sway = STILL ? 0 : Math.round(Math.sin(t * 0.9 + i) * 1.2), drop = 6 + (i % 3) * 7; me.box(x, 0, 1, drop, '#2a0f0c'); me.box(x - 3 + sway, drop, 7, 2, '#f1c14b'); me.box(x - 7 + sway, drop + 2, 15, 9, '#ff7a3c'); me.box(x - 5 + sway, drop + 2, 3, 9, '#ffb35c'); me.box(x + 2 + sway, drop + 2, 1, 9, '#dc5a26'); me.box(x - 3 + sway, drop + 11, 7, 2, '#f1c14b'); me.box(x + sway, drop + 13, 1, 5, '#f1c14b'); }
      me.box(0, y, me.W, me.H - y, dark ? '#d9cfc0' : '#fffaf0'); me.box(0, y, me.W, 2, '#ffffff'); for (let x = 0; x < me.W; x += 8) me.box(x + 4, me.H - 5 - ((x / 8) % 2) * 2, 4, 9, dark ? '#c4b8a5' : '#f0e2cb'); me.box(0, me.H - 1, me.W, 1, '#7d2016');
    }
    const plate = (x, y, w = 24) => { me.box(x - w / 2, y - 2, w, 2, '#ffffff'); me.box(x - w / 2 + 3, y, w - 6, 1, '#b9ad9b'); };
    function guest(i, x, y, t) { bot(c, GUESTS[i % GUESTS.length], { x, y: y + 5, yaw: x < at.y.x ? 0.3 : -0.3, mood: hash(i, 2) > 0.6 && Math.sin(t * 0.7 + i) > 0.6 ? 'working' : 'quiet', t: t * 900 }); plate(x, y + 6, 22); for (let k = 0; k < 4; k++) me.box(x - 6 + k * 3, y + 1 - (k % 2) * 2, 3, 3, ['#e8a13c', '#7fae52', '#d9634a'][(i + k) % 3]); }
    /** You, as far as the menu lets you be seen: hair, two eyes and eight fingers. */
    function person(g, t) { const x = at.y.x, y = g.y, blink = !STILL && t % 3.7 < 0.13, [mx] = mark ?? [x], look = clamp((mx - x) / 50, -2, 2); me.box(x - 13, y - 19, 26, 7, '#4a2d1c'); me.box(x - 15, y - 14, 30, 8, '#4a2d1c'); me.box(x - 12, y - 11, 24, 12, '#f1c39b'); me.box(x - 12, y - 12, 9, 4, '#4a2d1c'); for (const s of [-1, 1]) { me.box(x + s * 6 - 2, y - 6, 5, blink ? 1 : 5, blink ? '#a5714f' : '#ffffff'); if (!blink) me.box(x + s * 6 - 1 + Math.round(look), y - 4, 2, 3, '#2a1712'); } }
    function menu(g, dt, n) {
      me.box(g.x + 2, g.y + 3, g.w, g.h, '#00000030'); me.box(g.x, g.y, g.w, g.h, '#8f1f18'); me.box(g.x + 2, g.y + 2, g.w - 4, g.h - 4, '#fff4d9'); for (const f of g.cols > 14 ? [7, 14] : [7]) { const x = g.x + 4 + f * 13; me.box(x, g.y + 2, 1, g.h - 4, '#ead7ad'); me.box(x + 1, g.y + 2, 2, g.h - 4, '#f7e8c5'); }
      // The 23 is the only one that is worn: a ring from many glasses.
      const [ux, uy] = where(g, USUAL); for (let i = 0; i < 26; i++) { const a = (i / 26) * Math.PI * 2; me.box(ux + 5 + Math.cos(a) * 9, uy + 2 + Math.sin(a) * 7, 2, 1, '#d9a566'); }
      const goal = where(g, n); if (!mark || STILL) mark = [...goal]; mark[0] += (goal[0] - mark[0]) * clamp(dt * 10); mark[1] += (goal[1] - mark[1]) * clamp(dt * 10); me.box(mark[0] - 2, mark[1] - 1, n > 99 ? 15 : 11, 7, '#ffcf4a');
      for (let i = 1; i <= ALL; i++) { const [x, y] = where(g, i); letters(me, String(i), x, y, i === n ? '#7a1710' : i === USUAL ? '#a5432e' : '#c9ab82'); }
      for (const s of [0, 1]) for (let i = 0; i < 4; i++) me.box(s ? g.x + g.w - 5 : g.x - 2, g.y + g.h * 0.42 + i * 4, 7, 3, i % 2 ? '#e8b58b' : '#f1c39b');
    }
    /** The waiter: a planet, with a bow tie and a tray. */
    function planet(x, y, t, nods, lid) {
      const R = 15, b = STILL ? 0 : Math.round(Math.sin(t * 1.8) + nods * 3), cy = y - R - 7 + b; for (let j = -R; j <= R; j++) { const half = Math.floor(Math.sqrt(R * R - j * j)); for (let i = -half; i <= half; i++) { const band = clamp((j + R) / (2 * R) + Math.sin(i * 0.22 + t * 0.7) * 0.05 + (((i + j) & 1) ? 0.045 : -0.045)), edge = i / R + j / R > 0.95 ? 1 : 0; c.fillStyle = BALL[Math.min(BALL.length - 1, Math.floor(band * BALL.length) + edge)]; c.fillRect(Math.round(x) + i, cy + j, 1, 1); } }
      for (let i = 0; i < 3; i++) { me.box(x - 7 + i, cy + R - 5 + i, 1, 6 - i * 2, '#1d1712'); me.box(x + 6 - i, cy + R - 5 + i, 1, 6 - i * 2, '#1d1712'); } me.box(x - 4, cy + R - 4, 8, 4, '#1d1712'); me.box(x - 4, cy + R + 1, 3, 7 - b, '#1d1712'); me.box(x + 2, cy + R + 1, 3, 7 - b, '#1d1712');
      // The plate, and the lid that comes off when you said yes.
      const px = x - 40, py = y + 7; plate(px, py, 34); const up = ease(lid); if (up > 0.05) { const art = ART[ORDERS[now].art]; picture(me, art, px - Math.round(art[0].length), py - 3 - art.length * 2, PAINT, 2); if (!STILL) for (let i = 0; i < 3; i++) { const k = (t * 0.6 + i / 3) % 1; c.globalAlpha = 0.7 * (1 - k); me.box(px - 9 + i * 9 + Math.sin(t * 2 + i), py - 24 - k * 14, 2, 4, '#ffffff'); } c.globalAlpha = 1; }
      if (up < 1) { c.globalAlpha = 1 - clamp((up - 0.55) / 0.45); const ly = py - 3 - up * 30; for (let i = 0; i < 12; i++) { const half = Math.round(14 * Math.sqrt(1 - (i / 12.5) ** 2)); me.box(px - half, ly - i, half * 2, 1, '#cfd5de'); me.box(px - half + 2, ly - i, 4, 1, '#f3f6fa'); } me.box(px - 2, ly - 15, 4, 3, '#aab2bf'); c.globalAlpha = 1; }
    }
    place(); scene = timeline({ el: area, still: 6, frame(t, dt) {
      if (!me.W || !at) return; const s = STILL ? 9 : t - since, g = grid(), y = at.y.y; if (!STILL && !held) { if (done < 0 && s > 3.6) serve(); else if (done >= 0 && t - done > 4) { choose((now + 1) % ORDERS.length); return; } }
      const n = !STILL && s < 0.55 ? USUAL : ORDERS[now].n; me.clear(); room(t, y); for (let i = 0; i < me.W / 44; i++) { const x = 22 + i * 44; if (Math.abs(x - at.y.x) > g.w / 2 + 14 && (at.w.y > y || Math.abs(x - at.w.x + 14) > 58)) guest(i, x, y, t); }
      person(g, t); menu(g, dt, n); const talk = !STILL && (s > 0.5 && s < 2 || (done >= 0 && t - done < 1.4)) ? Math.max(0, Math.sin(t * 12)) * 0.5 : 0; planet(at.w.x, at.w.y, t, talk, done >= 0 ? (STILL ? 1 : (t - done) / 0.7) : 0); bubble.toggleAttribute('data-on', STILL || s > 0.35);
    } });
    const buttons = () => { yes.disabled = no.disabled = done >= 0 || off; el.toggleAttribute('data-done', done >= 0 || off); };
    const choose = (i) => { now = i; since = scene.t; done = -1; off = false; press(keys, i); set(words, ORDERS[i].ask); buttons(); scene.redraw(); };
    const serve = () => { done = scene.t; set(words, ORDERS[now].done); buttons(); };
    keys.forEach((k, i) => { k.onclick = () => { held = true; choose(i); }; }); yes.onclick = () => { held = true; serve(); scene.redraw(); }; no.onclick = () => { held = true; off = true; set(words, OFF); buttons(); scene.redraw(); }; choose(0);
  });
}
