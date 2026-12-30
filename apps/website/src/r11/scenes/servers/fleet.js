// Your servers as places in one landscape, each with its own small life. One gets into trouble, an agent walks over from the
// workshop, and it calms down. Press a place to see what it runs.
import { STILL, TAU, bitmap, clamp, ease, hash, ink, isDark, lerp, press, run, set } from '../scene.js';

const PLACES = [
  { at: 0.1, name: 'home-server', where: 'You had it already', state: 'Healthy', text: 'The old Linux computer under the stairs. It runs your own Home.', runs: 'Happier Home, and the backups of the others' },
  { at: 0.295, name: 'dev-box', where: 'Set up by Happier', state: 'Three agents at work', text: 'Your agents live here. They keep going when your laptop is closed.', runs: 'DigitalOcean · Claude Code, Codex, Antigravity' },
  { at: 0.5, name: 'shop-prod', where: 'Set up by Happier', state: 'Healthy', text: 'The shop your customers see. Every change here asks you first.', runs: 'Hetzner · Rye & Co., worker, Caddy' },
  { at: 0.7, name: 'db-primary', where: 'You had it already', state: 'Healthy', text: 'It ran before Happier came. Only the shop can reach it.', runs: 'Rented at Hetzner · PostgreSQL 17, backup every night at 3:00' },
  { at: 0.895, name: 'shop-staging', where: 'Set up by Happier', state: 'Healthy', text: 'A copy of the shop, for trying things before they are real.', runs: 'DigitalOcean · Rye & Co. staging, previews' },
];
const HOME = 0, DEV = 1, PROD = 2, DB = 3, STAGING = 4, LAP = 16, T = { bad: 2.6, go: 3.8, there: 6, found: 8.6, auto: 12 };
/** One night's trouble: who comes, and what the card says when it starts, while the agent looks, when it knows, and after. */
const STORIES = [
  { place: STAGING, who: 'claude', says: [['Down', 'The website stopped answering at 3:12.'], ['Claude is there', 'It reads the logs. Tokens and database URLs are taken out of them first.'], ['Claude is there', 'A worker crashed after the last change. Claude starts it again.'], ['Healthy again', 'Claude restarted it. You didn’t have to get up.']] },
  { place: DB, who: 'codex', ask: true, says: [['Almost full', 'There is 1 GB of disk space left.'], ['Codex is there', 'It looks for what can go, and what has to stay.'], ['Needs you', '8 GB of old images can go. Your data is not touched.'], ['Healthy again', '8 GB is free again. Codex goes back to work.']] },
];
const AGENTS = ['claude', 'codex', 'antigravity'], HUES = { dark: ['#e58a63', '#f2efe9', '#7c9cff'], light: ['#b4512a', '#111111', '#2f5bd8'] };
const COLOURS = {
  dark: { far: '#13120f', mid: '#191714', ground: '#211e1a', wall: '#38332d', side: '#2b2722', roof: '#4c443b', off: '#211e1a', lit: '#ffc46b', bad: '#ef7f7f', live: '#5ad38c', badge: '#191816', tree: '#1c211b' },
  light: { far: '#f3f3f5', mid: '#e9eaee', ground: '#dcdee4', wall: '#ffffff', side: '#eceef2', roof: '#3f434d', off: '#d3d7df', lit: '#f0a02c', bad: '#c8362b', live: '#17733f', badge: '#ffffff', tree: '#c3ccc6' },
};

export const html = `<div class="fl"><canvas aria-hidden="true"></canvas><div class="fl__k" role="group" aria-label="Your servers">${PLACES.map((p, i) => `<button type="button" style="--at:${p.at}" aria-pressed="${i === PROD}"><b><i></i>${p.name}</b><span>${p.where}</span></button>`).join('')}</div>
  <div class="fl__c card" data-s="ok"><p class="fl__w"><b>${PLACES[PROD].name}</b><span aria-live="polite">${PLACES[PROD].state}</span></p><p class="fl__d">${PLACES[PROD].text}</p><p class="fl__r">${PLACES[PROD].runs}</p><button type="button" class="go" inert>Free it up</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.fl'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.fl__k button')], card = el.querySelector('.fl__c'), [name, state, text, runs, act] = ['.fl__w b', '.fl__w span', '.fl__d', '.fl__r', 'button'].map((q) => card.querySelector(q));
  let W, H, k, base, world, small, P, marks, cam = 0, chosen = -1, since = 0, shown = -1, yes = 0, now = 0, lap = 0;
  const xOf = (i) => PLACES[i].at * world, ground = (x) => base + Math.sin((x / world) * 9) * 7 * k + Math.sin((x / world) * 23 + 2) * 2.5 * k;
  const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); if (r) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); c.fill(); };
  const dot = (c, x, y, r, fill) => { c.fillStyle = fill; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
  const shape = (c, points, fill) => { c.fillStyle = fill; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.closePath(); c.fill(); };
  /** A window's light: on or off for a while, or the colour of trouble. */
  const light = (n, t, mood, busy = 0.7) => (mood === 'bad' ? (hash(n, Math.floor(t * 5)) < 0.45 ? P.bad : P.off) : hash(n, Math.floor(t * 0.22 + hash(n, 9))) < busy ? P.lit : P.off);
  const DRAW = [
    // home-server: a small house with smoke and one warm room
    (c, x, y, t, mood) => {
      const w = 118 * k, h = 62 * k;
      box(c, x + w * 0.2, y - h - 54 * k, 13 * k, 40 * k, P.roof);
      for (let i = 0; i < 5; i++) { const v = (t * 0.16 + i / 5) % 1; dot(c, x + w * 0.2 + 6 * k + Math.sin(v * 5 + i) * 6 * k + v * 22 * k, y - h - 58 * k - v * 62 * k, (3 + v * 9) * k, ink(0.13 * (1 - v))); }
      box(c, x - w / 2, y - h, w, h + 8, P.wall); shape(c, [[x - w / 2 - 11 * k, y - h], [x, y - h - 50 * k], [x + w / 2 + 11 * k, y - h]], P.roof);
      box(c, x - w * 0.36, y - h * 0.74, 26 * k, 24 * k, light(3, 0, mood, 1), 2); box(c, x - w * 0.36 + 12 * k, y - h * 0.74, 2 * k, 24 * k, P.wall); box(c, x + w * 0.1, y - h * 0.66, 23 * k, h * 0.66 + 8, P.side, 2); dot(c, x, y - h - 20 * k, 6 * k, light(5, 0, mood, 1));
    },
    // dev-box: a workshop where the agents sit at the windows
    (c, x, y, t, mood, away) => {
      const w = 168 * k, h = 78 * k; box(c, x - w / 2, y - h, w, h + 8, P.wall);
      for (let i = 0; i < 3; i++) { const l = x - w / 2 + (i * w) / 3; shape(c, [[l, y - h], [l, y - h - 30 * k], [l + w / 3, y - h]], P.roof); shape(c, [[l + 3 * k, y - h - 2 * k], [l + 3 * k, y - h - 23 * k], [l + 12 * k, y - h - 18 * k], [l + 12 * k, y - h - 2 * k]], P.lit); }
      AGENTS.forEach((id, i) => { const s = 42 * k, l = x - w / 2 + 11 * k + i * 52.5 * k, top = y - h + 15 * k, on = id !== away; box(c, l, top, s, s, on ? (isDark() ? '#1d1814' : '#fff6e6') : P.off, 5 * k); if (on) c.drawImage(marks[i], l + 9 * k, top + 9 * k + Math.sin(t * 2.4 + i * 2) * 1.6 * k, 24 * k, 24 * k); });
    },
    (c, x, y, t, mood) => tower(c, x, y, t, mood, 142 * k, 206 * k, 6, 8),
    // db-primary: three silos. The slot in each one shows how full the disk is
    (c, x, y, t, mood, away, full) => {
      [[-62, 132, 0], [62, 88, 2], [0, 110, 1]].forEach(([dx, tall, i]) => {
        const w = 60 * k, h = tall * k, l = x + dx * k - w / 2, slot = h - 30 * k, level = slot * clamp(full + Math.sin(t * 0.5 + i) * 0.03);
        box(c, l, y - h, w, h + 8, P.wall); box(c, l + w * 0.68, y - h, w * 0.32, h + 8, P.side); c.fillStyle = P.roof; c.beginPath(); c.ellipse(l + w / 2, y - h, w / 2, 13 * k, 0, Math.PI, TAU); c.fill(); box(c, l, y - h - 1, w, 4 * k, P.roof);
        box(c, l + w * 0.27, y - 14 * k - slot, 11 * k, slot, P.off, 5 * k); box(c, l + w * 0.27, y - 14 * k - level, 11 * k, level, mood === 'bad' ? P.bad : P.live, 5 * k);
      });
    },
    // shop-staging: the shop again, smaller, with a crane that never stops trying things
    (c, x, y, t, mood) => {
      const mast = x + 62 * k, top = y - 168 * k, u = Math.sin(t * 0.55), hook = mast - (48 + u * 34) * k, drop = (34 + 22 * Math.sin(t * 0.8)) * k; c.strokeStyle = P.roof; c.lineWidth = 5 * k; c.beginPath(); c.moveTo(mast, y + 6); c.lineTo(mast, top); c.moveTo(mast + 26 * k, top); c.lineTo(mast - 100 * k, top); c.stroke();
      c.lineWidth = 1.5 * k; c.beginPath(); c.moveTo(mast, top - 20 * k); c.lineTo(mast - 96 * k, top); c.moveTo(mast, top - 20 * k); c.lineTo(mast + 24 * k, top); c.moveTo(hook, top); c.lineTo(hook, top + drop); c.stroke(); box(c, mast + 12 * k, top, 16 * k, 14 * k, P.roof); box(c, hook - 9 * k, top + drop, 18 * k, 13 * k, P.lit, 2);
      tower(c, x - 12 * k, y, t, mood, 96 * k, 100 * k, 4, 3);
    },
  ];
  function tower(c, x, y, t, mood, w, h, across, up) {
    box(c, x - w / 2, y - h, w, h + 8, P.wall); box(c, x + w / 2 - w * 0.1, y - h, w * 0.1, h + 8, P.side); box(c, x - w / 2 - 4 * k, y - h - 7 * k, w + 8 * k, 8 * k, P.roof);
    const cell = (w * 0.86) / across, pane = cell * 0.58, shop = 44 * k, step = (h - shop - 10 * k) / up;
    for (let r = 0; r < up; r++) for (let i = 0; i < across; i++) box(c, x - w / 2 + w * 0.03 + i * cell + (cell - pane) / 2, y - h + 10 * k + r * step, pane, step * 0.6, light(r * 17 + i * 5 + across, t, mood), 1.5);
    box(c, x - w * 0.4, y - 26 * k, w * 0.74, 34 * k, mood === 'bad' ? P.off : P.lit, 2); box(c, x - w * 0.1, y - 26 * k, w * 0.16, 34 * k, P.side);
    const n = across * 2, s = (w * 0.86) / n; for (let i = 0; i < n; i++) { c.fillStyle = i % 2 ? '#f5e6cf' : '#c9772f'; c.beginPath(); c.roundRect(x - w * 0.46 + i * s, y - 38 * k, s + 0.5, 15 * k, [0, 0, s / 2, s / 2]); c.fill(); }
  }
  const hill = (c, y, a, b, fill) => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 12; x += 12) { const u = (x + cam * 0.5) / world; c.lineTo(x, y + Math.sin(u * a + b) * 26 * k + Math.sin(u * a * 2.3 + b * 2) * 10 * k); } c.lineTo(W, H); c.fill(); };

  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    async layout(w, h, phone) {
      W = w; H = h; small = phone; world = phone ? 1080 : W; k = phone ? 0.92 : clamp(W / 1700, 0.58, 0.88); base = phone ? 222 : Math.round(12 + 213 * k); el.style.setProperty('--base', `${base}px`); P = COLOURS[isDark() ? 'dark' : 'light']; shown = -1;
      marks = await Promise.all(AGENTS.map((id, i) => bitmap(id, 72, HUES[isDark() ? 'dark' : 'light'][i])));
    },
    frame(c, time) {
      if (!STILL && time > LAP) { lap += 1; yes = 0; scene.restart(); time = 0; } now = time;
      const story = STORIES[lap % 2], t = STILL ? 0 : time, { place, who, ask } = story; if (ask && !yes && t > T.auto) yes = t;
      const solved = ask ? yes || Infinity : 10.8, phase = t < T.bad ? -1 : t < T.there ? 0 : t < T.found ? 1 : t < solved ? 2 : 3, bad = phase >= 0 && phase < 3, back = Math.max(solved + 1, 12.4);
      if (chosen >= 0 && !STILL && performance.now() - since > 9000) chosen = -1;
      const view = chosen >= 0 ? chosen : phase >= 0 ? place : PROD, telling = view === place && phase >= 0, key = view * 10 + (telling ? phase + 1 : 0);
      if (key !== shown) {
        shown = key; const p = PLACES[view], [title, line] = telling ? story.says[phase] : [p.state, p.text]; set(name, p.name); set(state, title); set(text, line); set(runs, p.runs); press(keys, view); card.dataset.s = !telling || phase === 3 ? 'ok' : phase === 0 ? 'bad' : 'you';
        const ready = !!(telling && ask && phase === 2); act.inert = !ready; act.toggleAttribute('data-on', ready); const half = card.offsetWidth / 2; card.style.setProperty('--x', `${small ? 0 : (clamp(xOf(view), half + 24, W - half - 24) - half).toFixed(0)}px`);
      }
      keys.forEach((b, i) => { const s = i === place && bad ? (phase ? 'you' : 'bad') : 'ok'; if (b.dataset.s !== s) b.dataset.s = s; });
      const aim = small ? clamp(xOf(view) - W / 2, 0, world - W) : 0; cam += (aim - cam) * (STILL || !scene.seen ? 1 : 0.06); scene.seen = true;

      hill(c, base - 92 * k, 7, 1, P.far); hill(c, base - 34 * k, 10, 4, P.mid); c.save(); c.translate(-cam, 0);
      for (let i = 0; i < 26; i++) { const x = hash(i, 4) * world; if (PLACES.some((p, n) => Math.abs(p.at * world - x) < (n === PROD || n === HOME ? 92 : 124) * k)) continue; const s = (13 + hash(i, 5) * 16) * k; c.fillStyle = P.tree; c.beginPath(); c.ellipse(x, ground(x) - s * 1.1, s * 0.42, s * 1.3, 0, 0, TAU); c.fill(); }
      const full = place === DB && phase >= 0 ? (phase < 3 ? lerp(0.56, 0.98, ease((t - T.bad) / 0.8)) : lerp(0.98, 0.5, ease((t - solved) / 1.4))) : 0.56, out = t > T.go && t < back + 2 ? who : '';
      PLACES.forEach((p, i) => { const x = xOf(i); DRAW[i](c, x, ground(x), time, i === place && bad ? (phase < 2 ? 'bad' : '') : '', out, full); });
      c.fillStyle = P.ground; c.beginPath(); c.moveTo(cam - 4, H); for (let x = cam - 4; x <= cam + W + 14; x += 14) c.lineTo(x, ground(x)); c.lineTo(cam + W + 14, H); c.fill();
      // Customers on their way to the shop.
      if (!STILL) for (let i = 0; i < 9; i++) { const left = i % 2, v = (time * (0.05 + hash(i, 6) * 0.03) + hash(i, 7)) % 1, x = xOf(PROD) + (left ? -1 : 1) * (1 - v) * world * 0.17; c.globalAlpha = Math.min(1, v * 6, (1 - v) * 14); dot(c, x, ground(x) - 5 * k - Math.abs(Math.sin(time * 5 + i)) * 2, 2.6 * k, P.lit); c.globalAlpha = 1; }
      if (out) {
        const from = xOf(DEV), to = xOf(place) - (place === DB ? 120 : 88) * k, u = t < back ? ease((t - T.go) / (T.there - T.go)) : 1 - ease((t - back) / 2), x = lerp(from, to, u), walking = u > 0.01 && u < 0.99, y = ground(x) - 24 * k - (walking ? Math.abs(Math.sin(t * 9)) * 7 : Math.sin(t * 3) * 1.5), r = 19 * Math.max(k, 0.8);
        dot(c, x, y, r + 1.5, ink(0.2)); dot(c, x, y, r, P.badge); c.drawImage(marks[AGENTS.indexOf(who)], x - r * 0.6, y - r * 0.6, r * 1.2, r * 1.2);
      }
      if (phase === 3 && t < solved + 1.6) { const v = (t - solved) / 1.6, x = xOf(place); c.globalAlpha = 1 - v; c.strokeStyle = P.live; c.lineWidth = 3; c.beginPath(); c.arc(x, ground(x) - 50 * k, (30 + 120 * outward(v)) * k, Math.PI, TAU); c.stroke(); c.globalAlpha = 1; }
      c.restore();
    },
  };
  const outward = (v) => 1 - (1 - v) ** 3;
  keys.forEach((b, i) => { b.onclick = () => { chosen = i; since = performance.now(); scene.redraw(); }; });
  act.onclick = () => { yes = now; chosen = -1; scene.redraw(); };
  return run(scene);
}
