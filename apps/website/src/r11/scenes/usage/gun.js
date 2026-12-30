// The price gun from the corner shop. It walks along the shelf and puts a price on everything your agents finished: click, click, click.
// Press a parcel to open it and see what is in the price.
import { mark } from '../markup.js';
import { STILL, clamp, ease, isDark, lerp, run } from '../scene.js';
import { box, disc, line, patience, plate, poly, sayHTML, speak } from '../providers/parts.js';

const PRS = [
  { n: 2471, name: 'Refactor glass material pipeline', cost: '$38', by: ['claude', 'codex', 'antigravity'], in: '14 sessions, merged in 6 d', w: 1.2, h: 1.16, hue: '#c98d55' }, { n: 2493, name: 'Retry relay handshake on 503', cost: '$32', by: ['claude', 'codex'], in: '6 sessions, still open', w: 1.05, h: 0.94, hue: '#b87a47' },
  { n: 2502, name: 'Key settings modals by route', cost: '$12', by: ['claude'], in: '4 sessions, still open', w: 1, h: 0.76, hue: '#d39c66' }, { n: 2465, name: 'Docs search index', cost: '$4.80', by: ['codex'], in: '2 sessions, merged in 9 h', w: 0.94, h: 0.7, hue: '#c0834d' },
  { n: 318, name: 'Terraform state cleanup', cost: '$15', by: ['codex'], in: '2 sessions, merged in 1 d', w: 1, h: 0.84, hue: '#cf955d' }, { n: 44, name: 'Benchmark voice models', cost: '$9.40', by: ['opencode', 'pi'], in: '5 sessions, merged in 4 d', w: 0.96, h: 0.76, hue: '#ba7e4a' },
];
const FIRST = '<b>Every pull request gets its price.</b> From the turns that really went into it, never from a matching branch name.', says = (p) => `<b>#${p.n}: ${p.cost}.</b> ${p.in}. Turn, checkpoint, commit and pull request are linked.`;
export const html = `<div class="us-g"><canvas aria-hidden="true"></canvas><ol>${PRS.map((p) => `<li data-on><button type="button"><small>#${p.n}</small><b>${p.name}</b><span>${p.by.map(mark).join('')}</span></button><em>${p.cost}</em></li>`).join('')}</ol>${sayHTML([FIRST, ...PRS.map(says)], 0, 'mp-say')}</div>`;

const STEP = 0.86, START = 0.7;

export function mount(host) {
  const el = host.querySelector('.us-g'), canvas = el.querySelector('canvas'), items = [...el.querySelectorAll('li')], text = el.querySelector('p span'), quiet = patience(8);
  let W, H, k, small, back, shelf, gap, clock = STILL ? 20 : 0.6, /* the gun is on its way when you arrive */ spots = [], open = -1, lid = 0;
  items.forEach((li, i) => { li.querySelector('button').onclick = () => { open = i; lid = STILL ? 1 : 0; li.toggleAttribute('data-on', true); speak(text, says(PRS[i])); quiet.wait(text); scene.redraw(); }; });
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#2b3a52' : '#cfe0ee'); c.fillStyle = night ? 'rgba(255,255,255,.035)' : 'rgba(255,255,255,.4)'; for (let x = 0; x < W; x += 90) c.fillRect(x, 0, 45, shelf);
    for (const y of small ? [shelf - gap, shelf] : [shelf]) { box(c, 0, y, W, 16 * k, night ? '#a7714a' : '#c78e5e'); box(c, 0, y + 16 * k, W, 16 * k, night ? '#7f5233' : '#a87246'); c.fillStyle = 'rgba(0,0,0,.14)'; c.fillRect(0, y + 32 * k, W, 6 * k); }
  }
  const scene = {
    el, canvas, still: 9, threshold: 0.3,
    layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 1000; k = w < 820 ? 0.68 : clamp(W / 1700, 0.74, 1); shelf = H - 46 * k; gap = 236 * k; const span = small ? W : Math.min(W - 60, 1640), a = (W - span) / 2, cols = small ? 3 : 6;
      spots = PRS.map((p, i) => { const room = span / cols, bw = Math.min(room - 12, 218 * k * p.w), bh = 210 * k * p.h * (small ? 0.88 : 1), row = small ? Math.floor(i / 3) : 0; return { x: a + ((i % cols) + 0.5) * room, y: small ? shelf - gap + row * gap : shelf, w: bw, h: bh }; });
      back = plate(W, H, dpr, build); items.forEach((li, i) => { const s = spots[i]; Object.assign(li.style, { left: `${s.x - s.w / 2}px`, top: `${s.y - s.h}px`, width: `${s.w}px`, height: `${s.h}px` }); });
    },
    frame(c, t, dt) {
      const calm = quiet.over(dt), full = START + PRS.length * STEP + 3.4; if (!STILL && calm) { clock += dt; if (open >= 0) { open = -1; speak(text, FIRST); } if (clock > full) clock = 0; } if (open >= 0) lid = Math.min(1, lid + dt * 3.2); else lid = Math.max(0, lid - dt * 3.2);
      c.drawImage(back, 0, 0, W, H); const u = (clock - START) / STEP, at = clamp(Math.floor(u), 0, 5), q = u < 0 ? 0 : u >= 6 ? 1 : u - Math.floor(u);
      PRS.forEach((p, i) => {
        const s = spots[i], hit = i === at && u > 0 && u < 6 ? clamp((q - 0.42) / 0.12) - clamp((q - 0.54) / 0.2) : 0, sq = 1 - hit * 0.07, x = s.x - s.w / 2, h = s.h * sq, y = s.y - h, up = i === open ? ease(lid) : 0;
        if (up > 0) { poly(c, [[x, y], [x + s.w, y], [x + s.w - 10 * k, y - 26 * k * up], [x + 10 * k, y - 26 * k * up]], '#7d5230'); p.by.forEach((_, j) => box(c, x + s.w * (0.22 + j * 0.24), y - (14 + 26 * up + j * 5) * k, 30 * k, 40 * k, ['#fffaf0', '#ffd873', '#9ed8c4'][j], 4)); poly(c, [[x, y], [x - 30 * k * up, y - 34 * k * up], [x - 30 * k * up + s.w * 0.36, y - 40 * k * up], [x + 4, y + 2]], '#dba974'); poly(c, [[x + s.w, y], [x + s.w + 30 * k * up, y - 34 * k * up], [x + s.w + 30 * k * up - s.w * 0.36, y - 40 * k * up], [x + s.w - 4, y + 2]], '#dba974'); }
        box(c, x, y, s.w, h, p.hue, 5 * k); c.fillStyle = 'rgba(255,255,255,.1)'; c.fillRect(x, y, s.w, 9 * k); c.fillStyle = 'rgba(70,36,10,.13)'; c.fillRect(x + s.w - 12 * k, y, 12 * k, h); box(c, s.x - 15 * k, y, 30 * k, h * (up ? 0.0 : 0.2), '#ead3a4');
        const priced = u >= i + 0.48 || i === open; if (('on' in items[i].dataset) !== priced) items[i].toggleAttribute('data-on', priced);
      });
      // The gun: it comes along above the parcels and stamps down on each corner.
      if (u > -0.7 && u < 6.7 && !STILL) {
        const goal = (i) => { const s = spots[clamp(i, 0, 5)]; return [s.x + s.w * 0.3, s.y - s.h]; }, [ax, ay] = u < 0 ? [-140 * k, 90 * k] : at ? goal(at - 1) : [-140 * k, 90 * k], [bx, by] = goal(at), m = ease(q / 0.36), end = u >= 6 ? ease((u - 6) / 0.6) : 0, down = clamp((q - 0.36) / 0.1) - clamp((q - 0.52) / 0.14), x = lerp(ax, bx, m) + end * W * 0.3, y = lerp(ay, by, m) - (54 - down * 50) * k - Math.sin(clamp(q / 0.36) * Math.PI) * 40 * k;
        c.save(); c.translate(x, y); c.scale(k, k); c.rotate(-0.12 + down * 0.1); box(c, 6, -78, 118, 50, '#f4b942', [12, 26, 12, 8]); box(c, -12, -52, 40, 34, '#e0523f', 6); box(c, -16, -20, 34, 13, '#2b2f45', 3); disc(c, 66, -84, 25, '#fffaf0'); disc(c, 66, -84, 9, '#2b2f45'); c.strokeStyle = '#e4d9c4'; c.lineWidth = 2; c.beginPath(); c.arc(66, -84, 17, 0, 7); c.stroke(); c.save(); c.translate(86, -34); c.rotate(-0.34); box(c, -13, 0, 30, 86, '#d3952a', 12); c.restore(); c.save(); c.translate(62, -32); c.rotate(0.24 + down * -0.3); box(c, -7, 0, 14, 62, '#2b2f45', 7); c.restore(); line(c, [[22, -66], [44, -66]], '#fffaf0', 5); c.restore();
        if (down > 0.7) for (const d of [-1, 1]) line(c, [[bx + d * 30 * k, by - 4 * k], [bx + d * 46 * k, by - 16 * k]], '#ffd873', 4 * k);
      }
    },
  };
  return run(scene);
}
