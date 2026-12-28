// The two ways in, as one row of servers across the screen. On the left Happier builds them out of nothing; on the right yours already
// stand there, running, and only get plugged in. At the end one line runs through all of them.
import { STILL, TAU, clamp, ease, hash, ink, isDark, run } from '../scene.js';

const icon = (name) => `<canvas data-dot-icon="${name}" data-size="44" aria-hidden="true"></canvas>`;
const brand = (id) => `<canvas data-mark="${id}" data-size="44" aria-hidden="true"></canvas>`;
const fig = ([id, name]) => `<li class="ed-eco__fig">${brand(id)}<span>${name}</span></li>`;
const WAYS = [
  { h: 'Happier sets it up', p: 'Say what you need. The server is created at Hetzner or DigitalOcean, in your own account, then secured and filled with what your apps need.', marks: [['hetzner', 'Hetzner'], ['digitalocean', 'DigitalOcean']], href: '#create', go: 'Watch one being made' },
  { h: 'You bring it', p: 'A server you rent, or the old computer under the stairs. Connect it once over SSH. What already runs on it stays as it is.', marks: [['linux', 'Any Linux VPS']], art: ['homes', 'A computer at home'], href: '#provision', go: 'See how it connects' },
];
const WITH = [['docker', 'Docker'], ['caddy', 'Caddy'], ['tailscale', 'Tailscale'], ['cloudflare', 'Cloudflare Tunnel'], ['vercel', 'Vercel'], ['postgres', 'Postgres']];

export const html = `<div class="wy"><canvas class="wy__c" aria-hidden="true"></canvas>
  <div class="wy__w">${WAYS.map((w) => `<article><h3>${w.h}</h3><p>${w.p}</p><ul>${w.marks.map(fig).join('')}${w.art ? `<li class="ed-eco__fig">${icon(w.art[0])}<span>${w.art[1]}</span></li>` : ''}</ul><a href="${w.href}">${w.go} <span aria-hidden="true">→</span></a></article>`).join('')}</div>
  <p class="wy__m">Either way you get the same server: checked, watched and updated, and it works with these.</p><ul class="ed-eco__wall">${WITH.map(fig).join('')}</ul></div>`;

const LEN = 15, BUILD = 5.4, DONE = 8.2;

export function mount(host) {
  const el = host.querySelector('.wy'); let W, H, y, items;
  return run({
    el, canvas: el.querySelector('.wy__c'), still: DONE + 2, threshold: 0.25,
    layout(w, h, phone) {
      W = w; H = h; y = h - 26; const gap = phone ? 46 : 78, n = Math.ceil(w / 2 / gap);
      items = [-1, 1].flatMap((side) => Array.from({ length: n }, (_, i) => {
        const id = i + (side > 0 ? 50 : 0), own = side > 0, kind = own ? Math.floor(hash(id, 3) * 3) : 0, k = phone ? 0.68 : 1;
        // Built ones are alike; brought ones are whatever you have: a rack, a small box, a tower.
        const [bw, bh] = own ? [[46, 84], [58, 34], [38, 70]][kind] : [46, 66 + Math.floor(hash(id, 1) * 3) * 16];
        return { x: w / 2 + side * (gap * 0.82 + i * gap), w: bw * k, h: bh * k, own, id, rows: Math.max(1, Math.round((bh - 12) / 16)), turn: own ? i / n : (n - 1 - i) / n };
      }));
    },
    frame(c, time) {
      const t = STILL ? DONE + 2 : time % LEN, dark = isDark(), blue = dark ? '#7c9cff' : '#2f5bd8', live = dark ? '#5ad38c' : '#17733f', warm = dark ? '#ffbe5c' : '#c97a12', out = clamp((LEN - t) / 0.7);
      c.globalAlpha = 1; c.fillStyle = ink(0.22); c.fillRect(0, y, W, 1.5);
      for (const s of items) {
        const u = clamp((t - 0.4 - s.turn * BUILD) / 1.7), left = s.x - s.w / 2, top = y - s.h, up = s.own ? 1 : ease(u / 0.7), on = u >= 1 ? 1 : 0;
        if (!s.own && up < 1) { c.globalAlpha = 0.9 * out; c.strokeStyle = blue; c.lineWidth = 1.2; c.setLineDash([4, 4]); c.beginPath(); c.roundRect(left, top, s.w, s.h, 5); c.stroke(); c.setLineDash([]); }
        c.save(); c.beginPath(); c.rect(left - 2, y - s.h * up, s.w + 4, s.h); c.clip(); c.globalAlpha = s.own ? 1 : out;
        c.fillStyle = s.own ? (dark ? '#4b3c2a' : '#f0e4d0') : (dark ? '#2f3a63' : '#dfe6fa'); c.beginPath(); c.roundRect(left, top, s.w, s.h + 6, 5); c.fill(); c.strokeStyle = ink(dark ? 0.16 : 0.2); c.lineWidth = 1; c.stroke();
        for (let r = 0; r < s.rows; r++) {
          const ry = top + 8 + r * ((s.h - 10) / s.rows); c.fillStyle = dark ? 'rgba(0,0,0,.34)' : 'rgba(255,255,255,.75)'; c.beginPath(); c.roundRect(left + 5, ry, s.w - 10, (s.h - 10) / s.rows - 5, 2); c.fill();
          for (let i = 0; i < 3; i++) { const lit = STILL || hash(s.id * 9 + r * 3 + i, Math.floor(time * 2.2 + hash(r, i) * 7)) > 0.3; if (!lit || (!s.own && u < 0.75)) continue; c.fillStyle = on ? live : warm; c.fillRect(left + 9 + i * 6, ry + ((s.h - 10) / s.rows - 5) / 2 - 1.5, 3, 3); }
        }
        c.restore();
        // Plugged in: a plug comes up from the line, then the lamp on top goes on.
        const plug = clamp((u - 0.55) / 0.45); if (plug > 0) { c.globalAlpha = out; c.fillStyle = on ? live : warm; c.fillRect(s.x - 1, y + 1, 2, 12 * plug); c.beginPath(); c.arc(s.x, y + 13 * plug, 3.5, 0, TAU); c.fill(); }
      }
      // One line for all of them.
      const all = ease((t - DONE + 1) / 1.2) * out; if (all > 0) {
        c.globalAlpha = all; c.fillStyle = live; c.fillRect(W / 2 - (W / 2) * all, y + 13, W * all, 1.5);
        if (!STILL) for (let i = 0; i < 5; i++) { const v = (time * 0.12 + i / 5) % 1; for (const side of [-1, 1]) { c.globalAlpha = all * (1 - v) * 0.9; c.beginPath(); c.arc(W / 2 + side * v * W * 0.5, y + 13.7, 3, 0, TAU); c.fill(); } }
      }
      c.globalAlpha = 1;
    },
  });
}
