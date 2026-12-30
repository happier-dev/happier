// Behind the television. Somebody else plugged all of this in, and nobody dares to pull at anything. Then the same cables comb themselves straight:
// every address runs to the service it reaches, every disk to the one that keeps its data there. That is the map of What runs. The cat was not asked.
// Truth: apps/docs extras/deploy-an-app.mdx "What runs opens as a map" and EnvironmentConnectionMap.tsx: only declared links, address to service, volume to service.
import { icon } from '../../engines/aui.js';
import { STILL, TAU, clamp, ease, hash, lerp, timeline } from '../scene.js';

/** [id, kind, name, what it is, column, row]. Every address and disk names its service. */
const NODES = [
  ['shop', 'service', 'shop', 'Next.js', 0, 0.5], ['orders', 'service', 'orders', 'API', 0, 2], ['postgres', 'service', 'postgres', 'PostgreSQL', 0, 3], ['uptime', 'service', 'uptime', 'Uptime Kuma', 0, 4],
  ['a1', 'address', 'rye.example.com', 'shop', -1, 0], ['a2', 'address', 'www.rye.example.com', 'shop', -1, 1], ['a3', 'address', 'api.rye.example.com', 'orders', -1, 2], ['a4', 'address', 'status.rye.example.com', 'uptime', -1, 4],
  ['d1', 'disk', '/uploads', 'shop', 1, 0.5], ['d2', 'disk', '/var/lib/postgresql', 'postgres', 1, 3], ['d3', 'disk', '/app/data', 'uptime', 1, 4],
];
const LINKS = NODES.map((n, i) => ({ i, to: NODES.findIndex((s) => s[0] === n[3]) })).filter((l) => NODES[l.i][1] !== 'service'), HUE = ['#e8794c', '#f0b841', '#6f95f2', '#8fc7a0', '#d98fb4', '#cdbf9f', '#67b8c4'];
const service = (i) => (NODES[i][1] === 'service' ? i : LINKS.find((l) => l.i === i).to), group = (s) => [s, ...LINKS.filter((l) => l.to === s).map((l) => l.i)];
/** What one press says. */
const SAY = [
  '<b>Two addresses</b> lead to the shop, and it keeps its pictures in /uploads.', '<b>One address</b> leads to the orders. Nothing here is kept on a disk.', '<b>No address leads to the database.</b> Its data is on one disk.', '<b>The status page</b> has its own address and its own disk.',
];
const MESS = '<b>Nobody knows</b> what any of these are for.', N = 34, ROW = 62, TOP = 70, COL = 384;
const GLYPH = { service: 'box', address: 'globe', disk: 'folder' };
const CAT = '<g class="dcb__cat"><path d="M-44 0q-10-64 34-76 52 4 46 76z" fill="#d58a45"/><path d="M34-6q44-2 36-52" class="dcb__tail" fill="none" stroke="#d58a45" stroke-width="13" stroke-linecap="round"/><path d="M-30-22q10 6 20 0M-26-40q10 5 18 0M10-20q10 6 18 0" stroke="#b56d2c" stroke-width="5" fill="none" stroke-linecap="round"/><g class="dcb__hd"><path d="M-46-92l2-34 24 16M10-92l-2-34-24 16z" fill="#d58a45"/><circle cx="-18" cy="-88" r="31" fill="#d58a45"/><path d="M-28-117v12M-18-119v14M-8-117v12" stroke="#b56d2c" stroke-width="5" stroke-linecap="round"/><circle cx="-29" cy="-90" r="5.500" fill="#fff3c9"/><circle cx="-7" cy="-90" r="5.500" fill="#fff3c9"/><circle class="dcb__e" cx="-29" cy="-90" r="3" fill="#1d1510"/><circle class="dcb__e" cx="-7" cy="-90" r="3" fill="#1d1510"/><path d="M-21-80h6l-3 4zM-18-76q-5 6-10 2M-18-76q5 6 10 2" fill="#7a4316" stroke="#7a4316" stroke-width="2" stroke-linecap="round"/><path d="M-48-82h-18M-47-76l-16 5M12-82h18M11-76l16 5" stroke="#f3d3ab" stroke-width="2" stroke-linecap="round"/></g></g>';
const LOST = '<g transform="translate(452 392) rotate(-14)"><rect x="-34" y="-12" width="76" height="22" rx="7" fill="#3a3940"/><circle cx="-22" cy="-1" r="4" fill="#e2503f"/><g fill="#77757f"><circle cx="-6" cy="-5" r="2.600"/><circle cx="4" cy="-5" r="2.600"/><circle cx="14" cy="-5" r="2.600"/><circle cx="-6" cy="3" r="2.600"/><circle cx="4" cy="3" r="2.600"/><circle cx="14" cy="3" r="2.600"/></g></g><g transform="translate(566 396)"><path d="M-30-6q-8-16 8-20l26-4 6-34h22v40q0 12-12 14l-38 6q-8 2-12-2z" fill="#7fa8d8"/><path d="M10-64h22v9H10z" fill="#e9eef2"/></g>';
/** The back of the television, before anything is clear. */
const TV = '<g class="dcb__tv"><path d="M-70 330h140l26 74h-192z" fill="var(--tv-2)"/><rect x="-330" y="22" width="660" height="330" rx="20" fill="var(--tv)"/><rect x="-190" y="96" width="380" height="220" rx="14" fill="var(--tv-2)"/><path d="M-300 52h180M-300 66h180M-300 80h180M120 52h180M120 66h180M120 80h180" stroke="var(--tv-2)" stroke-width="6" stroke-linecap="round"/></g>';
const node = ([, kind, name, what], i) => `<button type="button" class="dcb__n dcb__n--${kind}" data-n="${i}" aria-label="${name}, ${kind === 'service' ? what : `${kind === 'disk' ? 'disk of' : 'leads to'} ${what}`}">${icon(GLYPH[kind], 17)}<b>${name}</b>${kind === 'service' ? `<span>${what}</span><em>Running</em>` : ''}</button>`;

export const html = `<div class="dcb"><div class="dcb__s"><i class="dcb__f"><b>vps-1</b></i><svg class="dcb__v" viewBox="-1000 0 2000 440" aria-hidden="true"><path d="M-3000 404h6000" stroke="var(--line-2)" stroke-width="2"/>${TV}${LOST}${LINKS.map((_, k) => `<path class="dcb__c" data-c="${k}" fill="none" stroke="${HUE[k]}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`).join('')}${CAT}</svg>${NODES.map(node).join('')}</div>
  <div class="dcb__k"><button type="button" class="go">Let the cat in</button><p><span aria-live="polite">${SAY[0]}</span></p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.dcb'), $ = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], nodes = all('.dcb__n'), cables = all('.dcb__c'), cat = $('.dcb__cat'), head = $('.dcb__hd'), tail = $('.dcb__tail'), eyes = all('.dcb__e'), frame$ = $('.dcb__f'), tv = $('.dcb__tv'), text = $('.dcb__k span'), button = $('.go'), n = (v) => v.toFixed(1);
  /** `comb` runs from the mess (0) to the map (1). Which service is lit, and since when something was pressed. */
  let comb = STILL ? 1 : 0, want = STILL ? 1 : 0, lit = STILL ? 0 : -1, mode = 0, held = false, small, spots, size = [];
  const RAIL = 24;
  /** Where each thing stands on the map: three columns, or on a phone one below the other as the app does it. */
  function layout() {
    small = innerWidth < 820; size = nodes.map((b) => [b.offsetWidth, b.offsetHeight]); if (!small) { spots = NODES.map(([, , , , c, r]) => [c * COL, TOP + r * ROW]); return; }
    let y = 22; spots = []; for (let s = 0; s < 4; s += 1) { const [me, ...rest] = group(s), up = rest.filter((i) => NODES[i][1] === 'address'), down = rest.filter((i) => NODES[i][1] === 'disk'); for (const i of up) { spots[i] = [-165 + 34 + size[i][0] / 2, y]; y += 43; } y += up.length ? 6 : 0; spots[me] = [-165 + size[me][0] / 2, y]; y += 46; for (const i of down) { spots[i] = [-165 + 34 + size[i][0] / 2, y]; y += 43; } y += 10; }
  }
  /** The same cable, straight: out of its end, round one corner or two, into the service. */
  function straight(k) {
    const { i, to } = LINKS[k], [ax, ay] = spots[i], [bx, by] = spots[to], side = Math.sign(ax - bx) || -1; if (small) { const x = bx - size[to][0] / 2 + RAIL; return [[ax - size[i][0] / 2, ay], [x, ay], [x, by + Math.sign(ay - by) * size[to][1] / 2]]; }
    const from = ax - side * size[i][0] / 2, end = bx + side * size[to][0] / 2, mid = end + side * 46; return [[from, ay], [mid, ay], [mid, by], [end, by]];
  }
  const along = (pts, f) => { const len = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])), sum = len.reduce((a, b) => a + b, 0) || 1; let d = f * sum, i = 0; while (i < len.length - 1 && d > len[i]) { d -= len[i]; i += 1; } const q = clamp(d / (len[i] || 1)); return [lerp(pts[i][0], pts[i + 1][0], q), lerp(pts[i][1], pts[i + 1][1], q)]; };
  /** And as it lies behind the television. */
  const mess = (k, f, t) => { const w = small ? 0.34 : 1, a = (hash(k, 1) * 2 - 1) * 620 * w, b = (hash(k, 2) * 2 - 1) * 620 * w, big = Math.sin(f * Math.PI), live = Math.sin(t * 1.7 + k + f * 5) * 5 * big, h = small ? 180 : 214; return [lerp(a, b, f) + big * (Math.sin(f * TAU * (1.4 + hash(k, 3) * 1.5) + k) * 330 + Math.cos(f * TAU * 3.1 + k * 2) * 90) * w + live, h + big * (Math.sin(f * TAU * (1.2 + hash(k, 4) * 1.6) + k * 1.7) * 116 + Math.cos(f * TAU * 2.6 + k) * 46) + Math.cos(t * 1.3 + k + f * 7) * 4 * big + (1 - big) * (hash(k, 5) * 240 - 120)]; };
  const tossed = (i, t) => { const w = small ? 0.36 : 1; return [(hash(i, 7) * 2 - 1) * 520 * w, 80 + hash(i, 8) * (small ? 300 : 280), (hash(i, 9) - 0.5) * 34 + Math.sin(t * 1.5 + i) * 1.6]; };
  function light(s) { lit = s; if (s >= 0) text.innerHTML = SAY[s]; else text.innerHTML = MESS; }
  function frame(t, dt) {
    mode += dt; if (!STILL) { if (!want && mode > 1.15) { want = 1; mode = 0; light(0); } if (want && mode > (held ? 12 : 3.1)) { held = false; mode = 0; if (lit === 3) { want = 0; light(-1); } else light(lit + 1); } }
    const speed = STILL ? 1 : dt / (want ? 1.05 : 0.5); comb = clamp(comb + (want ? speed : -speed)); const k = ease(comb), on = want && comb > 0.7 ? lit : -1;
    LINKS.forEach((l, c) => { const pts = straight(c), own = clamp(k * 1.35 - c * 0.05), e = ease(own); let d = ''; const at = (q) => { const f = q / N, [ax, ay] = mess(c, f, t), [bx, by] = along(pts, f); return [lerp(ax, bx, e), lerp(ay, by, e)]; }; let [px, py] = at(0); d = `M${n(px)} ${n(py)}`; for (let q = 1; q <= N; q += 1) { const [x, y] = at(q); d += q === N ? `L${n(x)} ${n(y)}` : `Q${n(px)} ${n(py)} ${n((px + x) / 2)} ${n((py + y) / 2)}`; px = x; py = y; } cables[c].setAttribute('d', d); cables[c].style.opacity = on < 0 || l.to === on ? 1 : 0.26; });
    nodes.forEach((b, i) => { const [x, y] = spots[i], [mx, my, turn] = tossed(i, t), e = ease(clamp(k * 1.25 - i * 0.02)); b.style.transform = `translate(calc(${n(lerp(mx, x, e))} * var(--u) - 50%), calc(${n(lerp(my, y, e))} * var(--u) - 50%)) rotate(${n(lerp(turn, 0, e))}deg)`; b.toggleAttribute('data-dim', on >= 0 && service(i) !== on); b.toggleAttribute('data-lit', on >= 0 && service(i) === on); });
    frame$.style.opacity = clamp((comb - 0.75) * 4); tv.style.opacity = clamp(1 - comb * 1.6); const out = ease(comb), cx = lerp(0, small ? 142 : -574, out), hop = Math.sin(clamp(comb, 0, 1) * Math.PI) * 70; cat.setAttribute('transform', `translate(${n(cx)} ${n(lerp(330, 404, out) - hop)}) scale(${small ? 0.62 : lerp(1, 0.84, out).toFixed(3)})`); head.setAttribute('transform', `rotate(${n(Math.sin(t * (comb < 0.5 ? 7 : 1.2)) * (comb < 0.5 ? 7 : 3))} -18 -60)`); tail.setAttribute('d', `M34-6q44-2 ${n(36 + Math.sin(t * 3) * 10)}-52`); const look = Math.sin(t * (comb < 0.5 ? 5 : 1.1)) * 2.2; eyes.forEach((e, q) => e.setAttribute('cx', n((q ? -7 : -29) + look)));
  }
  layout(); addEventListener('resize', layout); if (!STILL) light(-1); const scene = timeline({ el, frame });
  document.fonts?.ready.then(() => { layout(); scene.redraw(); });
  nodes.forEach((b, i) => { b.onclick = () => { want = 1; held = true; mode = 0; light(service(i)); scene.redraw(); }; });
  button.onclick = () => { held = false; mode = 0; if (STILL) { comb = want = comb ? 0 : 1; light(want ? 0 : -1); } else { want = 0; light(-1); mode = -1; } scene.redraw(); };
}
