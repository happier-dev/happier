// You on the balcony, your agent already down the street for bread. Three things you call after it: one for now, one for afterwards, and
// stop. The further it has got, the louder you have to call. It hears you and doesn't break its stride, unless you say stop.
import { head } from '../../scenes/markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run } from '../../scenes/scene.js';
import { box, disc, line, logos, oval, poly, robot, words, you } from '../../scenes/software-factory/parts.js';

const CALLS = [['now', '…and milk!', 'Now'], ['later', 'Then the post!', 'Afterwards'], ['stop', 'Stop! We’ve got bread!', 'Instead']];
export const html = ({ id, more }) => `<canvas class="sc__c" aria-hidden="true"></canvas>${head({ id, more, h2: 'Say it while it&nbsp;works.', p: 'Add something it needs now, leave the rest for later, or stop it.' })}
  <div class="st__c" role="group" aria-label="Call after it">${CALLS.map(([key, text, when]) => `<button type="button" data-call="${key}"><b>${text}</b><span>${when}</span></button>`).join('')}</div>`;

const LOOK = {
  light: { wall: ['#e98a6a', '#f2c46d', '#7fb7a6', '#e7a7a0', '#8fb4dc', '#f0d9b0'], roof: '#7a4a3c', glass: '#dff0f8', lit: '#dff0f8', frame: '#fffaf0', door: '#5b3a30', walk: '#e6e1d7', road: '#d3cdc1', kerb: '#bdb6a8', ink: '#1f1c28', shade: 'rgba(60,40,20,.18)' },
  dark: { wall: ['#7c3f34', '#7d5f2f', '#2f5f57', '#6e4148', '#35527c', '#6f5f46'], roof: '#2a1f26', glass: '#1c2036', lit: '#ffcf70', frame: '#b9ae9d', door: '#2c1d1c', walk: '#35322e', road: '#242220', kerb: '#46423c', ink: '#f6f3ec', shade: 'rgba(0,0,0,.4)' },
};
/** What it has to bring, each about 40 wide around its middle. */
const ICON = {
  bread(c) { line(c, [[-14, 11], [14, -11]], '#d8964a', 13); for (const i of [-1, 0, 1]) line(c, [[i * 8 - 3, i * -6 - 4], [i * 8 + 3, i * -6 + 4]], '#f6d79c', 2.6); },
  milk(c) { poly(c, [[-11, -7], [0, -18], [11, -7]], '#cfe3f7'); box(c, -11, -8, 22, 27, '#ffffff', 3); box(c, -11, 2, 22, 9, '#3f7fd0'); c.strokeStyle = 'rgba(30,40,70,.25)'; c.lineWidth = 1.2; c.strokeRect(-11, -8, 22, 27); },
  post(c) { box(c, -17, -11, 34, 23, '#ffffff', 3); c.strokeStyle = '#b3482f'; c.lineWidth = 2.2; c.strokeRect(-17, -11, 34, 23); line(c, [[-15, -9], [0, 3], [15, -9]], '#b3482f', 2.2); },
};

export function mount(el) {
  const canvas = el.querySelector('canvas'), town = document.createElement('canvas'), buttons = [...el.querySelectorAll('button')];
  let W, H, k, phone, D, faces, maya, ben, y0, home, shop, box0, mouth, who = {}, calls = [], round = 0, said = 0, idle = 0, mine = false, loud = 0, held = 0, awake = 0, time = 0, birds = [];
  const start = () => { who = { x: home, dir: 1, at: 'out', now: ['bread'], then: [], got: [], hop: 0, pop: 0, wait: 0, slow: 1, run: 0 }; said = 0; held = 0; calls = []; };
  const heard = { now() { if (!who.now.includes('milk')) who.now.push('milk'); }, later() { if (!who.then.length) who.then.push('post'); }, stop() { who.at = 'halt'; who.wait = 1.15; who.now = []; who.then = []; } };
  function call(key) {
    if (who.at !== 'out' || who.x > shop - 90 * k) start();
    const far = clamp(Math.abs(who.x - mouth[0]) / (W * 0.62)); loud = 1; if (key === 'stop') { held = 1; awake = 3.4; }
    calls.push({ key, text: CALLS.find((x) => x[0] === key)[1], t: 0, d: 0.5 + far * 0.4, size: lerp(phone ? 18 : 26, phone ? 26 : 54, far) * (key === 'stop' ? 1.06 : 1) });
  }
  buttons.forEach((b) => { b.onclick = () => { mine = true; idle = 0; if (STILL) { heard[b.dataset.call](); if (b.dataset.call === 'stop') { held = 1; who.at = 'back'; who.dir = -1; } else if (who.at !== 'out') start(); scene.redraw(); return; } call(b.dataset.call); }; });

  /** The street, drawn once: your house, the neighbours, the bakery and the post box. */
  function build() {
    const L = LOOK[isDark() ? 'dark' : 'light'], c = town.getContext('2d'); town.width = canvas.width; town.height = canvas.height; c.scale(D, D);
    c.fillStyle = L.walk; c.fillRect(0, y0 - 6 * k, W, 60 * k); c.fillStyle = L.kerb; c.fillRect(0, y0 + 50 * k, W, 7 * k); c.fillStyle = L.road; c.fillRect(0, y0 + 57 * k, W, H);
    const win = (x, y, w, h, on) => { box(c, x - 5 * k, y - 5 * k, w + 10 * k, h + 10 * k, L.frame, 4); box(c, x, y, w, h, on ? L.lit : L.glass, 2); c.fillStyle = L.frame; c.fillRect(x + w / 2 - 1.5, y, 3, h); };
    const house = (x, w, h, n) => {
      box(c, x, y0 - h, w, h, L.wall[n % 6]); if (n % 3 === 1) poly(c, [[x - 8 * k, y0 - h], [x + w / 2, y0 - h - 74 * k], [x + w + 8 * k, y0 - h]], L.roof); else box(c, x - 6 * k, y0 - h - 13 * k, w + 12 * k, 15 * k, L.roof, 3);
      const cols = Math.max(2, Math.round(w / (82 * k))), gap = w / cols; for (let r = 0; r * 92 * k < h - 150 * k; r++) for (let i = 0; i < cols; i++) { win(x + gap * (i + 0.5) - 19 * k, y0 - h + (30 + r * 92) * k, 38 * k, 52 * k, hash(n * 7 + r, i) > 0.45); if (n === 2 && !r && !i) ben.at = [x + gap / 2, y0 - h + 82 * k]; }
      const d = x + gap * (n % cols + 0.5); box(c, d - 24 * k, y0 - 86 * k, 48 * k, 86 * k, L.door, [22, 22, 0, 0]); disc(c, d + 13 * k, y0 - 42 * k, 3 * k, '#f4b942');
    };
    const mineRight = home + 96 * k, shopLeft = shop - 122 * k; let x = mineRight + 6 * k, n = 1;
    while (x < shopLeft - 40) { const left = shopLeft - 6 * k - x; let w = (168 + hash(n, 3) * 90) * k; if (left - w < 130 * k) w = left; if (w < 60 * k) break; house(x, w, (232 + hash(n, 5) * 104) * k, n); x += w + 6 * k; n++; }
    if (shop + 130 * k < W) house(shop + 128 * k, 260 * k, 300 * k, 4); if (home - 110 * k > 0) house(home - 330 * k, 200 * k + 6, 292 * k, 2);
    // Yours: tall, with the balcony. Its floor and railing are drawn over you, later.
    const l = home - 124 * k, w = 220 * k, h = 430 * k; box(c, l, y0 - h, w, h, L.wall[0]); box(c, l - 8 * k, y0 - h - 16 * k, w + 16 * k, 18 * k, L.roof, 3); win(l + 34 * k, y0 - h + 36 * k, 44 * k, 58 * k, 1); win(l + 142 * k, y0 - h + 36 * k, 44 * k, 58 * k, 0);
    box(c, mouth[0] - 62 * k, y0 - 322 * k, 92 * k, 132 * k, L.frame, 5); box(c, mouth[0] - 55 * k, y0 - 315 * k, 78 * k, 130 * k, L.lit, 3); box(c, home - 27 * k, y0 - 92 * k, 54 * k, 92 * k, L.door, [6, 6, 0, 0]); disc(c, home + 15 * k, y0 - 44 * k, 3.4 * k, '#f4b942');
    // The bakery.
    const s = shop - 118 * k, sw = 240 * k; box(c, s, y0 - 296 * k, sw, 296 * k, L.wall[5]); box(c, s - 7 * k, y0 - 310 * k, sw + 14 * k, 17 * k, L.roof, 3); for (const i of [0.2, 0.62]) win(s + sw * i, y0 - 272 * k, 42 * k, 54 * k, i > 0.5); box(c, s + 14 * k, y0 - 104 * k, 122 * k, 82 * k, L.frame, 4); box(c, s + 20 * k, y0 - 98 * k, 110 * k, 70 * k, isDark() ? L.lit : '#fff3d6', 2); for (let i = 0; i < 4; i++) { c.save(); c.translate(s + (38 + i * 25) * k, y0 - 46 * k); c.scale(0.95 * k, 0.95 * k); c.rotate(-0.5); ICON.bread(c); c.restore(); }
    box(c, shop + 34 * k, y0 - 104 * k, 58 * k, 104 * k, L.door, 3); box(c, shop + 41 * k, y0 - 96 * k, 44 * k, 54 * k, isDark() ? L.lit : '#fff3d6', 2); for (let i = 0; i < 8; i++) box(c, s + i * sw / 8, y0 - 150 * k, sw / 8 + 0.5, 42 * k, i % 2 ? '#fffaf0' : '#d8574b', [0, 0, 12 * k, 12 * k]); box(c, s, y0 - 190 * k, sw, 40 * k, '#5b3a30', 3); words(c, 'Bakery', shop + 2 * k, y0 - 169 * k, 23 * k, '#ffe9c4', { weight: 600 });
    // The post box.
    const p = box0; oval(c, p, y0 + 24 * k, 28 * k, 6 * k, L.shade); box(c, p - 19 * k, y0 - 66 * k, 38 * k, 90 * k, '#d8382c', [19 * k, 19 * k, 3, 3]); box(c, p - 23 * k, y0 + 12 * k, 46 * k, 12 * k, '#a8261c', 3); box(c, p - 12 * k, y0 - 42 * k, 24 * k, 5 * k, '#3b0d0a', 2); box(c, p - 10 * k, y0 - 28 * k, 20 * k, 15 * k, '#fffaf0', 2);
  }
  function balcony(c, L) {
    const [x, y] = mouth, call = ease(loud), up = call * 9 * k, sway = STILL ? 0 : Math.sin(time * 1.6) * 1.2; c.save(); c.translate(x - 16 * k, y0 - 188 * k); c.rotate(call * 0.16); c.drawImage(maya, -48 * k + up, -104 * k + sway, 96 * k, 106 * k);
    if (held > 0.05) { c.save(); c.translate(56 * k + up, -98 * k * ease(held)); c.rotate(0.5 + Math.sin(time * 14) * 0.1 * held); c.scale(2.5 * k, 2.5 * k); ICON.bread(c); c.restore(); }
    if (call > 0.05) for (const s of [0, 1]) line(c, [[(-6 + s * 44) * k + up, -12 * k], [(17 + s * 12) * k + up, -39 * k]], '#e0a87e', 11 * k); c.restore();
    const l = x - 82 * k, w = 142 * k, top = y0 - 238 * k; box(c, l, y0 - 184 * k, w, 14 * k, L.frame, 3); for (let i = 0; i <= 9; i++) line(c, [[l + 6 * k + i * (w - 12 * k) / 9, top + 22 * k], [l + 6 * k + i * (w - 12 * k) / 9, y0 - 184 * k]], L.ink, 2.4 * k); line(c, [[l + 2 * k, top + 21 * k], [l + w - 2 * k, top + 21 * k]], L.ink, 5 * k);
    for (const [i, hue] of ['#e0523f', '#f4b942', '#f39ab5'].entries()) { disc(c, l + (18 + i * 15) * k, y0 - 196 * k, 9 * k, '#3f9b74'); disc(c, l + (18 + i * 15) * k, y0 - 203 * k, 6 * k, hue); }
  }
  const icon = (c, name, x, y, s) => { c.save(); c.translate(x, y); c.scale(s, s); ICON[name](c); c.restore(); };
  /** What it has in its head: the things for now, and behind them the one for later. */
  function list(c, L, x, y) {
    const row = (items, name, lx, soft) => { const w = (items.length * 40 + 18) * k, h = 48 * k + 18; box(c, lx - 1, y - 1 - h, w + 2, h + 3, 'rgba(0,0,0,.2)', 14); box(c, lx, y - h, w, h, soft ? '#e9dfcb' : '#fffaf0', 13); items.forEach((i, n) => { const fresh = n === items.length - 1 ? 1 + 0.5 * clamp(who.pop) : 1; icon(c, i, lx + (29 + n * 40) * k, y - 25 * k, k * fresh); }); words(c, name, lx + w / 2, y - h + 14, 13, '#3a3329', { weight: 600 }); return w; };
    const a = who.now.length ? who.now.length * 40 + 18 : 0, b = who.then.length ? 66 : 0, at = clamp(x - ((a + b) * k) / 2, 8, W - (a + b) * k - 8); if (a) { row(who.now, 'Now', at); poly(c, [[x - 7 * k, y - 3], [x + 7 * k, y - 3], [x, y + 8 * k]], '#fffaf0'); } if (b) row(who.then, 'Then', at + (a + 10) * k, true);
  }

  const scene = {
    el, canvas, still: 1, threshold: 0.35,
    async layout(w, h, small, dpr) {
      W = w; H = h; phone = small; D = dpr; k = phone ? 0.68 : clamp(H / 900, 0.86, 1.05) * (W < 1400 ? 0.92 : 1); y0 = H - (phone ? 268 : 176 * k); home = phone ? 62 : Math.max(150 * k, W * 0.15); shop = phone ? W - 62 : Math.min(W - 150 * k, W * 0.86); box0 = lerp(home, shop, phone ? 0.52 : 0.6); mouth = [home + 34 * k, y0 - 262 * k];
      faces = await logos(60 * dpr, []); maya = (await you(130 * dpr)).awake; ben = { im: (await you(90 * dpr, 'ben')).awake, at: null }; build();
      birds = Array.from({ length: phone ? 3 : 6 }, (_, i) => ({ x: lerp(home, shop, phone ? 0.34 : 0.3) + i * 27 * k + hash(i) * 12, y: y0 + (18 + hash(i, 2) * 20) * k, up: 0, i })); start(); if (STILL) { who.x = lerp(home, shop, 0.45); who.now.push('milk'); who.then.push('post'); }
    },
    frame(c, t, dt) {
      const L = LOOK[isDark() ? 'dark' : 'light']; time = t; c.drawImage(town, 0, 0, W, H); loud = Math.max(0, loud - dt * 1.5); awake = Math.max(0, awake - dt);
      // What plays by itself: milk, then the post; the next time round, stop.
      if (!STILL) {
        idle += dt; if (mine && idle > 14) mine = false; const gone = (who.x - home) / (shop - home);
        if (!mine && who.at === 'out') { if (said === 0 && gone > 0.16) { said = 1; call('now'); } if (said === 1 && gone > 0.52) { said = 2; call(round % 2 ? 'stop' : 'later'); } }
      }
      const speed = (shop - home) / (phone ? 3.6 : 4.3), at = who.at; who.hop = Math.max(0, who.hop - dt * 3); who.pop = Math.max(0, who.pop - dt * 3); let moving = false;
      if (!STILL) {
        const to = (goal, next) => { const d = goal - who.x; who.dir = Math.sign(d) || 1; const s = speed * dt; moving = true; if (Math.abs(d) <= s) { who.x = goal; next(); } else who.x += who.dir * s; };
        if (at === 'out') to(shop + 62 * k, () => { who.at = 'in'; who.wait = 0.9; });
        else if (at === 'in') { who.wait -= dt; if (who.wait < 0) { who.got = who.now; who.now = []; who.at = who.then.length ? 'post' : 'back'; } }
        else if (at === 'post') to(box0 + 40 * k, () => { who.at = 'drop'; who.wait = 0.8; });
        else if (at === 'drop') { who.wait -= dt; if (who.wait < 0.35) who.then = []; if (who.wait < 0) who.at = 'back'; }
        else if (at === 'halt') { who.wait -= dt; who.x += speed * dt * clamp(who.wait - 0.55) * 1.5; if (who.wait < 0) who.at = 'back'; }
        else if (at === 'back') to(home, () => { who.at = 'home'; who.wait = 1.3; });
        else if (at === 'home') { who.wait -= dt; if (who.wait < 0) { round += mine ? 0 : 1; start(); } }
      }
      if (moving) who.run += dt * 13;
      const skid = at === 'halt' && who.wait > 0.5, gy = y0 + 34 * k, hop = Math.sin(who.hop * Math.PI) * 24 * k;
      if (awake > 0 && ben.at) { const a = ease(Math.min(1, awake, (3.4 - awake) * 3)), [bx, by] = ben.at; c.save(); c.beginPath(); c.rect(bx - 19 * k, by - 52 * k, 38 * k, 52 * k); c.clip(); c.fillStyle = L.lit; c.fillRect(bx - 19 * k, by - 52 * k, 38 * k, 52 * k); c.drawImage(ben.im, bx - 25 * k, by + (6 - 52 * a) * k, 50 * k, 55 * k); c.restore(); }
      balcony(c, L);
      // Pigeons mind their own business until somebody shouts.
      for (const b of birds) { const passes = calls.some((x) => x.at && Math.abs(x.at - b.x) < 60 * k) || Math.abs(who.x - b.x) < 40 * k; b.up = passes ? Math.min(1, b.up + dt * 5) : Math.max(0, b.up - dt * 1.1); const e = ease(b.up), y = b.y - e * (46 + b.i * 9) * k, f = Math.sin(t * 34 + b.i) * e, peck = Math.sin(t * 2.4 + b.i * 2) > 0.7 && !e ? 4 * k : 0; oval(c, b.x, b.y + 9 * k, 9 * k * (1 - e * 0.5), 2.4 * k, L.shade); oval(c, b.x, y, 10 * k, 6.5 * k, '#8b93a7'); disc(c, b.x + 9 * k, y - 7 * k + peck, 4.4 * k, '#5d6680'); if (e > 0.1) line(c, [[b.x - 2 * k, y - 2 * k], [b.x - 9 * k, y - (4 + 15 * f) * k]], '#a9b1c4', 5 * k); }
      if (at !== 'in') {
        const x = who.x, d = who.dir, swing = moving ? Math.sin(who.run) : 0.25, bob = moving ? Math.abs(Math.cos(who.run)) * 6 * k : 0, y = gy - hop - bob, s = 144 * k; oval(c, x, gy + 12 * k, 30 * k, 6 * k, L.shade);
        for (const q of [-1, 1]) line(c, [[x + q * 6 * k, y - 12 * k], [x + q * swing * 21 * k * d + (skid ? 16 * k : 0), gy - hop + (moving && q * swing * d > 0 ? -5 : 5) * k]], '#2c2f45', 11 * k);
        if (skid) for (let i = 0; i < 5; i++) { c.globalAlpha = 0.5 * clamp(who.wait - 0.4); disc(c, x + (26 + i * 13) * k, gy + (2 - hash(i, Math.floor(t * 12)) * 12) * k, (6 + i) * k, L.kerb); } c.globalAlpha = 1;
        const lean = skid ? -0.32 : moving ? 0.13 * d : 0, hold = who.got.length ? 1 : 0; robot(c, 'codex', x, y - 8 * k, s, faces, { lean, arms: [[x - (24 + swing * 12 * (1 - hold)) * k, y - (32 - hold * 14) * k], [x + (24 + swing * 12 * (1 - hold)) * k, y - (32 - hold * 14 - who.hop * 60) * k]] }); poly(c, [[x - d * 14 * k, y - 74 * k], [x - d * 42 * k, y - (68 + Math.sin(t * 15) * 5) * k], [x - d * 38 * k, y - (80 + Math.sin(t * 15) * 5) * k]], '#d8574b'); box(c, x - 19 * k, y - 78 * k, 38 * k, 10 * k, '#d8574b', 5);
        who.got.forEach((i, n) => icon(c, i, x + d * (18 - n * 40) * k, y - 52 * k, 1.15 * k)); list(c, L, x, y - 168 * k);
      } else list(c, L, shop + 62 * k, y0 - 200 * k);
      calls = calls.filter((x) => {
        x.t += dt; c.font = `700 ${x.size}px Inter, sans-serif`; const u = clamp(x.t / x.d), to = [who.x - 34 * k - c.measureText(x.text).width / 2, gy - 112 * k], px = lerp(mouth[0] + 40 * k, to[0], u), py = lerp(mouth[1] + 14 * k, to[1], u ** 1.25) - Math.sin(u * Math.PI) * 24 * k; x.at = px; const size = lerp(15, x.size, Math.sin(Math.min(1, u * 1.35) * Math.PI / 2)); c.font = `700 ${size}px Inter, sans-serif`; const w = c.measureText(x.text).width, cx = clamp(px, w / 2 + 8, W - w / 2 - 8);
        c.save(); c.translate(cx, py); c.rotate(0.05); c.lineJoin = 'round'; c.strokeStyle = isDark() ? '#0c0b0a' : '#ffffff'; c.lineWidth = 8; c.textAlign = 'center'; c.textBaseline = 'middle'; c.strokeText(x.text, 0, 0); c.fillStyle = x.key === 'stop' ? (isDark() ? '#ff8a75' : '#c93a28') : L.ink; c.fillText(x.text, 0, 0); c.restore();
        if (u < 1) return true; who.hop = x.key === 'stop' ? 0 : 1; who.pop = 1; heard[x.key](); return false;
      });
    },
  };
  return run(scene);
}
