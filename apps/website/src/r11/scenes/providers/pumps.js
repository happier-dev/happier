// Petrol pumps in a row, as wide as the screen. Every pump is a place your models come from: a plan, a key, a gateway, your own computer.
// Every car is an agent, and it fills up wherever you send it. Press a pump.
import { PROVIDERS } from '../../engines/model-providers.js';
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { C, NAMES, box, car, disc, line, logos, patience, plate, put, sayHTML, signs, speak, tank, words } from './parts.js';

const named = (id) => PROVIDERS.find((p) => p.id === id).name, PLAN = 'Your plan pays.', KEY = 'Your own key pays, nothing added.', HERE = 'It runs on your own computer. $0.';
/** Each source with agents that fill up there; `rank` says who stays when there is less room. */
export const PUMPS = [
  { id: 'claude', name: 'Claude', kind: 0, rank: 3, by: ['claude'], pays: PLAN }, { id: 'codex', name: 'ChatGPT', kind: 0, rank: 0, by: ['codex', 'opencode'], pays: PLAN }, { id: 'antigravity', name: 'Antigravity', kind: 0, rank: 7, by: ['antigravity', 'opencode'], pays: PLAN },
  { id: 'openrouter', name: named('openrouter'), kind: 1, rank: 1, by: ['claude', 'codex', 'opencode'], pays: KEY }, { id: 'vercel', name: named('vercel-ai-gateway'), kind: 1, rank: 4, by: ['codex', 'claude', 'opencode'], pays: 'Your Vercel credits pay.' }, { id: 'cloudflare', name: named('cloudflare-ai-gateway'), kind: 1, rank: 8, by: ['claude', 'codex'], pays: KEY },
  { id: 'deepseek', name: named('deepseek'), kind: 1, rank: 5, by: ['codex', 'opencode'], pays: KEY }, { id: 'zai', name: named('zai'), kind: 1, rank: 9, by: ['opencode'], pays: KEY },
  { id: 'ollama', name: named('ollama'), kind: 2, rank: 2, by: ['opencode'], pays: HERE }, { id: 'lmstudio', name: named('lmstudio'), kind: 2, rank: 6, by: ['opencode'], pays: HERE },
];
const KINDS = ['Your plans', 'Your keys and gateways', 'Your own computer'], SHORT = ['Plans', 'Keys', 'Your own'], PAINTS = ['#c4472f', '#23807a', '#e9aa3a'], DEEP = ['#9c3522', '#1a6660', '#c98a22'];
const says = (p, by) => `<b>${NAMES[by]} fills up at ${p.name}.</b> ${p.pays}`, ALL = PUMPS.flatMap((p) => p.by.map((by) => says(p, by)));
export const html = `<div class="mp-p"><canvas aria-hidden="true"></canvas><div role="group" aria-label="Where your models come from">${PUMPS.map((p) => `<button type="button" aria-pressed="false"><b>${p.name}</b></button>`).join('')}</div>${sayHTML(ALL, ALL.indexOf(says(PUMPS[3], 'claude')))}</div>`;

const FILL = 2.7;

export function mount(host) {
  const el = host.querySelector('.mp-p'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span'), quiet = patience(5);
  let W, H, k, small, faces, globes, back, base, park, road, roof, cars = [], next = 1.1, turn = 0, seen = [];
  const free = (p) => !cars.some((a) => a.pump === p && a.phase !== 'out');
  /** A car for pump p. Whoever stands there drives on. */
  function send(p, by, there = false) {
    cars.forEach((a) => { if (a.pump === p && a.phase !== 'out') { a.phase = 'out'; a.at = 0; a.from = a.x; } });
    cars.push({ id: by, pump: p, phase: there ? 'fill' : 'in', at: there ? hash(cars.length, 3) * 1.2 : 0, x: there ? p.x : -140 * k, y: there ? park : road, far: hash(turn, 6) });
  }
  const tell = (p, by) => { speak(text, says(p, by)); keys.forEach((b, i) => b.setAttribute('aria-pressed', String(PUMPS[i] === p))); };
  keys.forEach((b, i) => { b.onclick = () => { const p = PUMPS[i], here = cars.find((a) => a.pump === p && a.phase !== 'out')?.id, by = p.by[(p.by.indexOf(here) + 1) % p.by.length]; if (STILL) cars = cars.filter((a) => a.pump !== p); send(p, by, STILL); tell(p, by); quiet.wait(text); scene.redraw(); }; });

  function build(c) {
    const night = isDark(), wall = night ? '#1b2550' : '#bfe3ea', floor = night ? '#2b3464' : '#98a7bd';
    box(c, 0, roof, W, H, wall); box(c, 0, base - 26 * k, W, H, floor);
    // Lamps under the roof throw their light on every pump.
    seen.forEach((p) => { const g = c.createLinearGradient(0, roof + 54 * k, 0, base + 30 * k); g.addColorStop(0, night ? 'rgba(255,236,186,.26)' : 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,236,186,0)'); c.fillStyle = g; c.beginPath(); c.moveTo(p.x - 26 * k, roof + 54 * k); c.lineTo(p.x + 26 * k, roof + 54 * k); c.lineTo(p.x + 92 * k, base + 30 * k); c.lineTo(p.x - 92 * k, base + 30 * k); c.fill(); });
    // The roof, in the colour of what stands under it.
    KINDS.forEach((long, i) => {
      const name = small ? SHORT[i] : long, own = seen.filter((p) => p.kind === i); if (!own.length) return; const a = own[0] === seen[0] ? 0 : own[0].x - own[0].room / 2, b = own.at(-1) === seen.at(-1) ? W : own.at(-1).x + own.at(-1).room / 2;
      box(c, a, roof, b - a, 54 * k, PAINTS[i]); box(c, a, roof + 44 * k, b - a, 10 * k, '#fff4de'); c.fillStyle = 'rgba(255,255,255,.16)'; c.fillRect(a, roof, b - a, 5 * k); let size = 19 * k; c.font = `600 ${size}px Inter`; const fit = (b - a - 14) / c.measureText(name).width; words(c, name, (a + b) / 2, roof + 23 * k, Math.min(size, size * fit), i === 2 ? '#3b2604' : '#fff');
    });
    seen.forEach((p) => { box(c, p.x - 24 * k, roof + 54 * k, 48 * k, 6 * k, '#fffbe9', 3); });
    // An island under the pumps, a dashed line on the road.
    box(c, 0, base - 5 * k, W, 13 * k, night ? '#4a558f' : '#dfe7ee'); box(c, 0, base + 8 * k, W, 4 * k, 'rgba(10,14,40,.22)'); for (let x = 20 * k; x < W; x += 92 * k) box(c, x, road + 2 * k, 46 * k, 4 * k, night ? '#56619c' : '#c8d2df', 2);
    seen.forEach((p) => {
      const w = 100 * k, x = p.x - w / 2, y = base - 150 * k; box(c, x, y, w, 146 * k, PAINTS[p.kind], [16 * k, 16 * k, 4, 4]); box(c, x, base - 26 * k, w, 22 * k, DEEP[p.kind], [0, 0, 4, 4]); box(c, x + 10 * k, y + 12 * k, w - 20 * k, 34 * k, '#151a33', 6 * k); box(c, x + 5 * k, y + 54 * k, w - 10 * k, 48 * k, '#fff6e2', 7 * k);
      box(c, p.x - 10 * k, y - 8 * k, 20 * k, 10 * k, '#e9eef5'); disc(c, p.x, y - 32 * k, 31 * k, night ? 'rgba(255,240,200,.2)' : 'rgba(255,255,255,.6)'); disc(c, p.x, y - 32 * k, 26 * k, '#fffaf0'); put(c, globes[p.id], p.x, y - 32 * k, 29 * k); c.strokeStyle = '#d6dbe6'; c.lineWidth = 3 * k; c.beginPath(); c.arc(p.x, y - 32 * k, 26 * k, 0, 7); c.stroke();
    });
  }

  const scene = {
    el, canvas, still: 1, threshold: 0.15,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; k = small ? 0.86 : clamp(W / 1700, 0.84, 1.04); roof = 8; base = H - 90 * k; park = H - 44 * k; road = H - 10 * k;
      [faces, globes] = await Promise.all([logos(44 * dpr), signs(PUMPS.map((p) => p.id), 60 * dpr, '#1d2140')]);
      const n = clamp(Math.floor(W / (small ? 122 : 172)), 3, PUMPS.length), room = W / n; seen = PUMPS.filter((p) => p.rank < n);
      seen.forEach((p, i) => { p.room = room; p.x = (i + 0.5) * room; });
      keys.forEach((b, i) => { const p = PUMPS[i], on = seen.includes(p); b.hidden = !on; if (on) Object.assign(b.style, { left: `${p.x - 50 * k}px`, top: `${base - 214 * k}px`, width: `${100 * k}px`, height: `${212 * k}px` }); });
      el.style.setProperty('--k', k); back = plate(W, H, dpr, build);
      if (!cars.length) { const a = seen.find((p) => p.id === 'openrouter'); send(a, 'claude', true); tell(a, 'claude'); if (!small) { send(seen[1], 'codex', true); send(seen.find((p) => p.id === 'ollama'), 'opencode', true); } }
      cars = cars.filter((a) => seen.includes(a.pump)); cars.forEach((a) => { if (a.phase === 'fill') { a.x = a.pump.x; a.y = park; } });
    },
    frame(c, t, dt) {
      c.drawImage(back, 0, 0, W, H);
      const calm = quiet.over(dt); next -= dt;
      if (!STILL && next < 0 && calm) { const open = seen.filter(free); if (open.length > 1 && cars.length < (small ? 3 : 5)) { const p = open[Math.floor(hash(++turn, 2) * open.length)], used = cars.map((a) => a.id), by = p.by.find((id) => !used.includes(id)); if (by) { send(p, by); tell(p, by); } } next = small ? 2.4 : 1.7; }
      for (const a of cars) {
        a.at += dt; const p = a.pump;
        if (a.phase === 'in') { const go = clamp(a.at / (0.9 + 0.5 * (p.x / W))), d = 1 - (1 - go) ** 2.4; a.x = lerp(-140 * k, p.x, d); a.y = lerp(road, park, ease((d - 0.72) / 0.28)); if (go >= 1) { a.phase = 'fill'; a.at = 0; a.y = park; } }
        else if (a.phase === 'fill') { a.x = p.x; if (!STILL && a.at > FILL + a.far * 1.6) { a.phase = 'out'; a.at = 0; } }
        else { const go = a.at * a.at * 520 * k; a.x = p.x + go; a.y = lerp(park, road, ease(a.at / 0.7)); }
        a.roll = (a.x / (15 * k));
      }
      cars = cars.filter((a) => a.x < W + 160 * k);
      // What the pump in use counts, and its hose.
      seen.forEach((p) => { const a = cars.find((q) => q.pump === p && q.phase === 'fill'), y = base - 121 * k; words(c, a ? `${Math.round(STILL ? 214 : clamp(a.at / FILL) * (180 + hash(p.rank, 4) * 160))}K` : '0K', p.x, y, 19 * k, a ? '#ffd873' : '#58608c', { weight: 600 }); });
      for (const a of [...cars].sort((m, n) => m.y - n.y)) {
        const s = (small ? 92 : 100) * k, bounce = a.phase === 'fill' ? 0 : Math.sin(a.x / 9) * 0.9; if (a.phase === 'fill') { const p = a.pump, [tx, ty] = tank(a.x, a.y, s), hx = p.x - 50 * k, hy = base - 92 * k, on = ease(a.at / 0.3) * (STILL ? 1 : 1 - ease((a.at - FILL - a.far * 1.6 + 0.3) / 0.3)); if (on > 0.05) { c.strokeStyle = '#141830'; c.lineWidth = 6 * k; c.lineCap = 'round'; c.beginPath(); c.moveTo(hx, hy); c.bezierCurveTo(hx - 40 * k * on, hy + 6 * k, tx - 40 * k * on, ty + 18 * k, lerp(hx, tx, on), lerp(hy + 20 * k, ty, on)); c.stroke(); } car(c, a.id, a.x, a.y, s, faces, { roll: a.roll }); if (on > 0.6) { line(c, [[tx - 7 * k, ty - 3 * k], [tx + 4 * k, ty + 1 * k]], C.sun, 8 * k); } }
        else car(c, a.id, a.x, a.y + bounce, s, faces, { roll: a.roll, tip: a.phase === 'out' ? -0.03 * clamp(1 - a.at) : 0 });
      }
    },
  };
  return run(scene);
}
