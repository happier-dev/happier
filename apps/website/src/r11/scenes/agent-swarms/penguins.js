// Penguins on the edge of the ice. One jumps in; the lead has the flag, and everybody waits to hear what it found. If the water is fine
// they all follow. If it isn't, nobody else gets wet.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run, set } from '../scene.js';
import { MIX, PAINT, logos } from './crowd.js';

const WAYS = [
  { name: 'It holds', tag: 'The first cart can pay', says: '<b>It holds.</b> The rest of what you agreed on starts by itself.' },
  { name: 'It doesn’t', tag: 'The first cart is a cent off', says: '<b>It doesn’t.</b> Nobody else starts, and the lead tells you why.' },
];
const WAIT = '<b>One worker goes first.</b> Everybody else waits.', T = { walk: 1.6, jump: 2.5, in: 3.3, up: 6.2, all: 7.1, ends: [18.5, 12] };

export const html = `<div class="sw-pg"><canvas aria-hidden="true"></canvas><p class="sw-pg__t" data-s="0">${WAYS[0].tag}</p>
  <div class="sw-pg__f"><div class="sw-k" role="group" aria-label="What the first try shows">${WAYS.map((w, i) => `<button type="button" aria-pressed="${!i}">${w.name}</button>`).join('')}</div><p class="sw-say ed-reserve"><span>${WAYS[0].says}</span>${reserveHTML([WAIT, ...WAYS.map((w) => w.says)])}</p></div></div>`;

/** One penguin with its maker's mark on the belly, drawn once. 64 by 92. */
function penguin(e, logo, dpr) {
  const out = document.createElement('canvas'); out.width = 64 * dpr; out.height = 92 * dpr; const c = out.getContext('2d'); c.scale(dpr, dpr);
  const oval = (x, y, rx, ry, fill, a = 0) => { c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, rx, ry, a, 0, TAU); c.fill(); };
  oval(22, 88, 9, 4, '#f0a03c'); oval(42, 88, 9, 4, '#f0a03c'); oval(10, 54, 6, 21, '#1b2430', 0.22); oval(54, 54, 6, 21, '#1b2430', -0.22);
  c.fillStyle = '#1b2430'; c.beginPath(); c.moveTo(32, 3); c.bezierCurveTo(50, 3, 50, 20, 50, 28); c.bezierCurveTo(58, 44, 58, 88, 32, 88); c.bezierCurveTo(6, 88, 6, 44, 14, 28); c.bezierCurveTo(14, 20, 14, 3, 32, 3); c.fill();
  oval(32, 60, 19, 25, '#f7f5f0'); oval(25, 21, 7.5, 8, '#f7f5f0'); oval(39, 21, 7.5, 8, '#f7f5f0'); oval(27, 21, 2.5, 3, '#12181f'); oval(38, 21, 2.5, 3, '#12181f');
  c.fillStyle = '#f0a03c'; c.beginPath(); c.moveTo(27, 26); c.lineTo(38, 26); c.lineTo(32.5, 33); c.fill();
  c.fillStyle = PAINT[e]; c.beginPath(); c.roundRect(14, 33, 36, 7, 3.5); c.fill(); c.beginPath(); c.roundRect(40, 35, 7, 17, 3); c.fill(); c.drawImage(logo, 21, 47, 22, 22); return out;
}

export function mount(host) {
  const el = host.querySelector('.sw-pg'), canvas = el.querySelector('canvas'), tag = el.querySelector('.sw-pg__t'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.sw-say span');
  let W, H, k, ice, edge, sea, art, crowd = [], way = 0, held = false, from = 0, now = 0, said = WAYS[0].says;
  const say = (text) => { if (said !== text) { said = text; says.innerHTML = text; } };
  const put = (c, e, x, y, s, a = 0) => { c.save(); c.translate(x, y); c.rotate(a); c.drawImage(art[e], -32 * s, a ? -46 * s : -90 * s, 64 * s, 92 * s); c.restore(); };
  const quad = (a, b, d, u) => { const v = 1 - u; return [v * v * a[0] + 2 * v * u * b[0] + u * u * d[0], v * v * a[1] + 2 * v * u * b[1] + u * u * d[1]]; };
  /** Off the edge, head first. */
  const dive = (c, e, a, b, u, s) => { const top = [lerp(a[0], b[0], 0.5), Math.min(a[1], b[1]) - 90 * k], [x, y] = quad(a, top, b, u); put(c, e, x, y - 44 * s * (1 - u), s, lerp(0.15, 2.5, ease(u))); };
  const swim = (c, e, path, u, s) => { const [x, y] = path(u), [x2, y2] = path(u + 0.02); put(c, e, x, y, s, Math.atan2(y2 - y, x2 - x) + Math.PI / 2); return [x, y]; };
  const bubbles = (c, x, y, t, n) => { c.fillStyle = 'rgba(255,255,255,.5)'; for (let i = 0; i < 5; i++) { const u = (t * 0.8 + i / 5 + n * 0.37) % 1; c.globalAlpha = (1 - u) * 0.8; c.beginPath(); c.arc(x - 16 - hash(i, n) * 26, y - u * 46, 1.5 + hash(n, i) * 3, 0, TAU); c.fill(); } c.globalAlpha = 1; };
  const splash = (c, x, age) => { if (age < 0 || age > 0.7) return; c.fillStyle = '#ffffff'; for (let i = 0; i < 9; i++) { const u = age / 0.7, a = (i / 8 - 0.5) * 2; c.globalAlpha = 1 - u; c.beginPath(); c.arc(x + a * (20 + hash(i, 16) * 40) * u * k, sea - Math.sin(u * Math.PI) * (20 + hash(i, 15) * 46) * k, (4 - u * 2.4) * k, 0, TAU); c.fill(); } c.globalAlpha = 1; };
  const scene = { el, canvas, still: 9.4, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; k = phone ? 0.72 : clamp(W / 1600, 0.86, 1.14); ice = H * (phone ? 0.34 : 0.36); edge = W * (phone ? 0.6 : 0.62); sea = ice + 24 * k; const marks = await logos(MIX, 22 * dpr * 2, (e) => PAINT[e]); art = Object.fromEntries([...new Set(MIX)].map((e) => [e, penguin(e, marks[e], Math.max(2, dpr))]));
      crowd = []; const gap = 47 * k; for (let row = 0; row < 3; row++) for (let i = 0; i < Math.ceil(edge / gap) + 1; i++) { const n = row * 80 + i, x = edge - 158 * k - i * gap - (row % 2) * gap * 0.5 + (hash(n, 3) - 0.5) * 9; if (x > -40) crowd.push({ n, x, y: ice - (2 - row) * 17 * k + 4, s: k * (0.62 + row * 0.05), e: MIX[Math.floor(hash(n, 9) * MIX.length)], row }); }
      [...crowd].sort((a, b) => b.x - a.x).forEach((p, i) => { p.turn = i; });
    },
    frame(c, time) {
      now = time; let t = STILL ? scene.still : time - from; if (!STILL && t > T.ends[way]) { from = time; t = 0; if (!held) { way = 1 - way; press(keys, way); } }
      const fine = way === 0, known = t > T.up, first = { s: 0.76 * k, a: [edge - 14 * k, ice + 2], b: [edge + 92 * k, sea + 6] }, fade = STILL ? 1 : clamp(t / 0.5) * clamp((T.ends[way] - t) / 0.5); say(known ? WAYS[way].says : WAIT);
      // Water, then the ice standing in it.
      c.fillStyle = '#10405a'; c.fillRect(0, 0, W, sea); c.fillStyle = '#1b6a8c'; c.fillRect(0, sea, W, H - sea); c.fillStyle = '#175c7c'; c.beginPath(); c.moveTo(0, sea + 96 * k); for (let x = 0; x <= W + 40; x += 40) c.lineTo(x, sea + 96 * k + Math.sin(x * 0.008 + t * 0.5) * 9); c.lineTo(W, H); c.lineTo(0, H); c.fill();
      c.fillStyle = '#8fc6dc'; c.beginPath(); c.moveTo(0, sea); c.lineTo(edge + 4, sea); c.lineTo(edge - 22 * k, sea + 60 * k); c.lineTo(edge - 74 * k, sea + 92 * k); c.lineTo(edge * 0.55, sea + 128 * k); c.lineTo(edge * 0.3, sea + 98 * k); c.lineTo(0, sea + 122 * k); c.fill();
      c.fillStyle = '#d5edf6'; c.beginPath(); c.moveTo(0, ice); c.lineTo(edge + 12 * k, ice); c.lineTo(edge + 2, sea); c.lineTo(0, sea); c.fill(); c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(0, ice - 36 * k); c.lineTo(edge - 26 * k, ice - 36 * k); c.lineTo(edge + 12 * k, ice); c.lineTo(edge + 6 * k, ice + 6); c.lineTo(0, ice + 6); c.fill();
      c.fillStyle = 'rgba(255,255,255,.85)'; for (let i = 0; i < 26; i++) { const x = edge + 24 + ((hash(i, 8) * 2000 + t * 12) % Math.max(1, W - edge + 60)); c.globalAlpha = 0.3 + 0.4 * hash(i, 2); c.fillRect(x, sea + 3 + hash(i, 6) * 26, 18 + hash(i, 4) * 40, 1.6); } c.globalAlpha = 1;
      c.globalAlpha = fade;
      // The crowd: it leans to see, and jumps in turn when the flag is up. Nobody jumps when it stays down.
      const back = !fine && known ? ease((t - T.up) / 0.5) * 16 * k : 0, wet = [];
      for (const p of crowd) {
        const start = T.all + p.turn * 0.085, go = fine ? t - start : -1, far = edge - 10 * k - p.x, long = far / (330 * k); if (go > 0 && fine) { if (go > long) { wet.push([p, go - long]); continue; } }
        const x = go > 0 ? p.x + go * 330 * k : p.x - back, hop = go > 0 ? Math.abs(Math.sin(go * 13)) * 7 * k : STILL ? 0 : Math.abs(Math.sin(t * 2.3 + p.n * 1.9)) * (hash(p.n, 7) > 0.62 ? 3.5 : 0.8), lean = go > 0 ? Math.sin(go * 13) * 0.09 + 0.001 : 0;
        if (lean) { c.save(); c.translate(x, p.y - hop); c.rotate(lean); c.drawImage(art[p.e], -32 * p.s, -90 * p.s, 64 * p.s, 92 * p.s); c.restore(); } else put(c, p.e, x, p.y - hop, p.s);
      }
      // The lead stands beside the edge and holds the flag.
      const lx = edge - 92 * k, up = known && fine ? ease((t - T.up) / 0.4) : 0; c.save(); c.translate(lx + 20 * k, ice - 32 * k); c.rotate(lerp(1.25, 0.12, up)); c.fillStyle = '#6b4a2b'; c.fillRect(-1.5, -62 * k, 3, 66 * k); c.fillStyle = '#35a86f'; c.beginPath(); c.moveTo(1, -62 * k); c.lineTo(36 * k, -52 * k + Math.sin(t * 6) * 3); c.lineTo(1, -40 * k); c.fill(); c.restore(); put(c, 'claude', lx, ice + 6, 0.86 * k);
      // The first one: walks up, jumps, looks round down there, and comes back with an answer.
      const under = (u) => [first.b[0] + Math.sin(u * TAU * 0.9) * 120 * k + u * 110 * k, sea + 34 * k + Math.sin(u * Math.PI) * 118 * k];
      let at; if (t < T.walk) { const u = ease(t / T.walk); at = [lerp(edge - 158 * k, first.a[0], u), first.a[1]]; put(c, 'codex', at[0], at[1] - Math.abs(Math.sin(t * 9)) * 3, first.s); } else if (t < T.jump) put(c, 'codex', first.a[0], first.a[1] - Math.abs(Math.sin((t - T.walk) * 5)) * 4, first.s); else if (t < T.in) dive(c, 'codex', first.a, first.b, (t - T.jump) / (T.in - T.jump), first.s);
      else if (t < T.up) { const u = (t - T.in) / (T.up - T.in), [x, y] = swim(c, 'codex', under, u, first.s); bubbles(c, x, y, t, 1); }
      const out = under(1); if (t >= T.up) { if (fine) { c.save(); c.beginPath(); c.rect(0, 0, W, sea + 14 * k); c.clip(); put(c, 'codex', out[0], sea + 46 * k + Math.sin(t * 2) * 3, first.s); c.restore(); } else { const u = clamp((t - T.up) / 0.7), a = [out[0] - 60 * k, sea + 10], b = [edge - 30 * k, ice + 2], [x, y] = quad(a, [lerp(a[0], b[0], 0.6), ice - 130 * k], b, ease(u)); put(c, 'codex', x, y, first.s); } }
      splash(c, first.b[0], t - T.in); splash(c, out[0], t - T.up);
      for (const [p, s] of wet) { const a = [edge - 10 * k, ice + 2], b = [edge + (70 + hash(p.n, 11) * 190) * k, sea + 6], u = s / 0.62; if (u < 1) { dive(c, p.e, a, b, u, p.s); continue; } splash(c, b[0], s - 0.62); const v = (s - 0.62) / 3.6; if (v > 1) continue; const deep = sea + (56 + hash(p.n, 12) * 150) * k, path = (q) => quad(b, [b[0] + 130 * k, deep + 40 * k], [W + 90, deep - 30 * k + hash(p.n, 13) * 60 * k], q), [x, y] = swim(c, p.e, path, v, p.s); if (p.n % 3 === 0) bubbles(c, x, y, t, p.n); }
      c.globalAlpha = 1; const on = fade * ease((t - T.up - 0.2) / 0.3), x = Math.min(fine ? out[0] : edge - 30 * k, W - tag.offsetWidth / 2 - 10); tag.style.opacity = on; if (on) { set(tag, WAYS[way].tag); tag.dataset.s = way; tag.style.transform = `translate(${x.toFixed(1)}px, ${(ice - (fine ? 62 : 88) * k).toFixed(1)}px) translate(-50%, -100%)`; }
    } };
  keys.forEach((key, i) => { key.onclick = () => { held = true; way = i; press(keys, i); from = STILL ? 0 : now - T.walk; says.setAttribute('aria-live', 'polite'); scene.redraw(); }; });
  return run(scene);
}
