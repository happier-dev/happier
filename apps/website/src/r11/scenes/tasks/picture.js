// The plan itself, without a window round it: a hundred small squares, one for each task. They stand by phase, like a small town, and fill as the
// job goes on. The same squares walk to a board or stretch out as a flow with threads. Point at one: what it waits for and what waits for it light up, and in the flow so do the threads between them.
import { STILL, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { END, JOB, PHASES, SAYS, WHO, stateAt, tally } from './job.js';
import { keys, say, tell } from './parts.js';

const VIEWS = ['By phase', 'Board', 'Flow'], ORDER = ['done', 'work', 'you', 'can', 'wait'], SHOWN = 8;
const line = (now) => { const n = tally(now); return `<b>${n.done} of 100 done.</b> ${n.work} under way, ${n.can} can start${n.you ? `, ${n.you === 1 ? 'one waits' : `${n.you} wait`} for you` : ''}.`; };
export const html = `<div class="pc" data-view="0"><div class="pc__s" tabindex="0" role="group" aria-label="A plan of a hundred tasks. Use the arrow keys to go from task to task."><canvas aria-hidden="true"></canvas><ul class="pc__n" aria-hidden="true"></ul><div class="pc__tip" aria-live="polite" hidden></div></div>
  <div class="tk-f">${keys('Look at the plan', VIEWS)}${say(line(SHOWN), ['<b>100 of 100 done.</b> 10 under way, 10 can start, one waits for you.'])}</div></div>`;

/** Tasks in columns of at most `high`, a new column wherever one has to wait for the one before. */
const PILES = (high) => PHASES.map((_, p) => {
  const cols = []; let deep = -1;
  for (const t of JOB.filter((x) => x.phase === p).sort((a, b) => a.deep - b.deep || b.after.size - a.after.size)) { if (t.deep !== deep && !(cols.at(-1)?.length < high && t.deep > 7) || cols.at(-1).length >= high) cols.push([]); deep = t.deep; cols.at(-1).push(t.i); }
  return cols;
});
const LEVELS = (() => { const l = []; JOB.forEach((t) => { (l[t.deep] ??= []).push(t.i); }); return l; })();

export function mount(host) {
  const el = host.querySelector('.pc'), stage = el.querySelector('.pc__s'), canvas = el.querySelector('canvas'), names = el.querySelector('.pc__n'), tip = el.querySelector('.pc__tip'), buttons = [...el.querySelectorAll('.tk-keys button')], says = el.querySelector('.tk-say span');
  const sq = JOB.map(() => ({ x: 0, y: 0, s: 20, fx: 0, fy: 0, fs: 20, fill: 0 })); let W = 0, H = 0, phone = false, view = 0, held = false, moved = 9, now = SHOWN, pick = -1, colours = {}, shown = '';

  const label = (list) => { const k = JSON.stringify(list); if (k === shown) return; shown = k; names.innerHTML = list.map(([x, y, a, b, side]) => `<li style="left:${x.toFixed(0)}px;top:${y.toFixed(0)}px"${side ? ' data-side' : ''}><b>${a}</b><span>${b}</span></li>`).join(''); };
  const room = () => { const w = Math.min(W - (phone ? 36 : 96), 1240); return [(W - w) / 2, w]; };
  /** Where every square stands in each view. */
  function phases() {
    const [left, w] = room(), out = [], tags = [];
    if (phone) { const p = Math.min(22, (w - 104) / 13), tall = 78; PHASES.forEach((name, k) => { const all = JOB.filter((t) => t.phase === k).sort((a, b) => a.deep - b.deep), y = 14 + k * (tall + 12); all.forEach((t, i) => { out[t.i] = [left + 104 + Math.floor(i / 3) * p, y + (i % 3) * p, p - 4]; }); tags.push([left, y + 4, name, count(k), 1]); }); return [out, tags]; }
    const piles = PILES(9), total = piles.reduce((a, c) => a + c.length, 0), between = clamp(w * 0.028, 18, 36), p = Math.min(39, (w - between * 4) / total), base = H - 62; let x = left + (w - p * total - between * 4) / 2;
    piles.forEach((cols, k) => { tags.push([x, base + 12, PHASES[k], count(k)]); cols.forEach((c, i) => c.forEach((id, j) => { out[id] = [x + i * p, base - (j + 1) * p, p - 4.5]; })); x += cols.length * p + between; });
    return [out, tags];
  }
  const count = (k) => { const all = JOB.filter((t) => t.phase === k), d = all.filter((t) => stateAt(t, now) === 'done').length; return d === all.length ? 'Done' : `${d} of ${all.length}`; };
  function board() {
    const [left, w] = room(), out = [], tags = [], by = ORDER.map((s) => JOB.filter((t) => stateAt(t, now) === s));
    if (phone) { let y = 6; const p = Math.min(24, w / 14, (H - 200) / 12); [2, 3, 1, 4, 0].forEach((k) => { tags.push([left, y, SAYS[ORDER[k]], by[k].length]); y += 26; by[k].sort((a, b) => a.i - b.i).forEach((t, i) => { out[t.i] = [left + (i % 14) * p, y + Math.floor(i / 14) * p, p - 4]; }); y += Math.max(1, Math.ceil(by[k].length / 14)) * p + 12; }); return [out, tags]; }
    // Most tasks stand in the last two, waiting or done: those are nine wide, so even a hundred end above the edge.
    const p = Math.min(33, (w - 5 * 34) / 36, (H - 70) / 12), spare = (w - p * 36) / 5; let x = left + 6;
    [2, 3, 1, 4, 0].forEach((k, c) => { const n = c > 2 ? 9 : 6, at = x; tags.push([at, 12, SAYS[ORDER[k]], by[k].length]); by[k].forEach((t, i) => { out[t.i] = [at + (i % n) * p, 66 + Math.floor(i / n) * p, p - 4.5]; }); x += n * p + spare; });
    return [out, tags];
  }
  function flow() {
    const [left, w] = room(), out = [];
    if (phone) { const step = (H - 24) / LEVELS.length; LEVELS.forEach((l, d) => { const p = Math.min(23, w / l.length); l.forEach((id, i) => { out[id] = [W / 2 + (i - l.length / 2) * p, 8 + d * step, Math.min(p, step) - 5]; }); }); return [out, []]; }
    const step = w / (LEVELS.length - 0.45); LEVELS.forEach((l, d) => { const p = Math.min(46, (H - 20) / l.length); l.forEach((id, i) => { out[id] = [left + d * step, H / 2 + (i - l.length / 2) * p, 23]; }); });
    return [out, []];
  }
  const LAYOUT = [phases, board, flow];
  const place = (jump) => { const [out, tags] = LAYOUT[view](); out.forEach(([x, y, s], i) => { const q = sq[i]; if (q.x !== x || q.y !== y || q.s !== s) { q.fx = jump ? x : q.nx ?? x; q.fy = jump ? y : q.ny ?? y; q.fs = q.ns ?? s; q.x = x; q.y = y; q.s = s; q.go = jump ? 9 : 0; } }); label(tags); };
  const to = (v) => { if (v === view) return; view = v; moved = 0; el.dataset.view = v; press(buttons, v); place(); };

  const chosen = (i) => {
    if (i === pick) return; pick = i; tip.hidden = i < 0; if (i < 0) return;
    const t = JOB[i], s = stateAt(t, now), open = t.needs.filter((n) => stateAt(JOB[n], now) !== 'done'), q = sq[i];
    tell(tip, `<b>${t.name}</b><span>${SAYS[s]}${s === 'you' ? '' : ` · ${WHO[t.who][1]}`}</span>${open.length ? `<span>Waits for: ${open.map((n) => JOB[n].name).join(', ')}</span>` : ''}${t.after.size ? `<span>${t.after.size === 1 ? 'One other waits' : `${t.after.size} others wait`} for it</span>` : ''}`);
    const w = tip.offsetWidth, h = tip.offsetHeight, up = q.y - h - 14 > -30; tip.style.left = `${clamp(q.x + q.s / 2 - w / 2, 12, W - w - 12).toFixed(0)}px`; tip.style.top = `${(up ? q.y - h - 12 : q.y + q.s + 12).toFixed(0)}px`;
  };
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w, h, ph) {
      W = w; H = h; phone = ph; const d = isDark();
      colours = d ? { done: [232, 74], work: '#a9b4ff', can: '#e8e6ff', wait: 'rgba(214,218,255,.2)', you: '#f6b84d', thread: 'rgba(190,198,255,.17)', lit: '#cdd3ff', tint: 'rgba(190,198,255,.34)', inside: 'rgba(214,218,255,.05)' } : { done: [234, 58], work: '#5b69dd', can: '#39426f', wait: 'rgba(40,48,110,.2)', you: '#e29a1c', thread: 'rgba(60,70,150,.17)', lit: '#3d49b8', tint: 'rgba(80,92,210,.26)', inside: 'rgba(60,70,150,.04)' };
      place(true);
    },
    frame(c, t, dt) {
      if (!STILL && pick < 0) { const before = Math.floor(now); now += dt * 1.5; if (now > END + 5) { now = 0; } if (!held) to([0, 2, 1][Math.floor((t % 21) / 7)]); if (Math.floor(now) !== before) place(); }
      tell(says, line(Math.min(now, END))); moved += dt;
      const lit = pick < 0 ? null : JOB[pick], threads = view === 2 ? clamp(moved * 1.6 - 0.5) : 0;
      sq.forEach((q, i) => { q.go = (q.go ?? 9) + dt; const k = STILL ? 1 : ease((q.go - hash(i) * 0.22) / 0.55); q.nx = lerp(q.fx, q.x, k); q.ny = lerp(q.fy, q.y, k); q.ns = lerp(q.fs, q.s, k); });
      if (threads) JOB.forEach((task) => task.needs.forEach((n) => {
        const on = lit && ((task.before.has(n) && (task === lit || lit.before.has(task.i))) || (lit.after.has(task.i) && (n === lit.i || lit.after.has(n)))); const a = sq[n], b = sq[task.i]; c.globalAlpha = threads * (lit && !on ? 0.35 : 1); c.strokeStyle = on ? colours.lit : colours.thread; c.lineWidth = on ? 1.6 : 1.2; c.beginPath();
        if (phone) { const x1 = a.nx + a.ns / 2, y1 = a.ny + a.ns, x2 = b.nx + b.ns / 2, y2 = b.ny; c.moveTo(x1, y1); c.bezierCurveTo(x1, (y1 + y2) / 2, x2, (y1 + y2) / 2, x2, y2); } else { const x1 = a.nx + a.ns, y1 = a.ny + a.ns / 2, x2 = b.nx, y2 = b.ny + b.ns / 2, mid = Math.max(18, Math.abs(x2 - x1) * 0.5); c.moveTo(x1, y1); c.bezierCurveTo(x1 + mid, y1, x2 - mid, y2, x2, y2); }
        c.stroke();
      }));
      JOB.forEach((task, i) => {
        const q = sq[i], s = stateAt(task, now), x = q.nx, y = q.ny, z = q.ns, r = z * 0.26, want = s === 'done' ? 1 : s === 'work' ? 0.5 : s === 'you' ? 0.5 : 0; q.fill = STILL ? want : q.fill + clamp(want - q.fill, -dt * 4, dt * 2.4);
        const near = !lit || i === pick || lit.before.has(i) || lit.after.has(i); c.globalAlpha = near ? 1 : 0.24;
        c.beginPath(); c.roundRect(x, y, z, z, r); c.fillStyle = lit?.after.has(i) ? colours.tint : colours.inside; c.fill();
        if (q.fill > 0.01) { const [hue, li] = colours.done, l = li + (hash(i, 3) - 0.5) * 14; c.save(); c.clip(); c.fillStyle = s === 'you' ? colours.you : s === 'done' ? `hsl(${hue + (hash(i, 5) - 0.5) * 26} 84% ${l}%)` : colours.work; const wave = s === 'work' && !STILL ? Math.sin(t * 2.4 + i) * 0.07 : 0, top = y + z * (1 - q.fill - (s === 'done' ? 0 : wave)); c.fillRect(x, top, z, z + 1); c.restore(); }
        if (s !== 'done') { c.beginPath(); c.roundRect(x + 0.75, y + 0.75, z - 1.5, z - 1.5, r); c.lineWidth = s === 'wait' ? 1.3 : 1.7; c.strokeStyle = s === 'you' ? colours.you : s === 'can' ? colours.can : s === 'work' ? colours.work : colours.wait; c.stroke(); }
        if (i === pick || (s === 'you' && !lit && !STILL)) { const g = i === pick ? 4 : 3 + (t * 1.1 % 1) * 9; c.globalAlpha = i === pick ? 1 : 1 - (t * 1.1 % 1); c.beginPath(); c.roundRect(x - g, y - g, z + g * 2, z + g * 2, r + g); c.lineWidth = 2; c.strokeStyle = i === pick ? colours.can : colours.you; c.stroke(); }
      });
      c.globalAlpha = 1;
      if (view === 0 && !phone && moved > 0.4) { c.fillStyle = colours.thread; c.fillRect(0, H - 60, W, 1.5); }
    },
  };
  const under = (e) => { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return sq.findIndex((q) => x > q.x - 2.5 && x < q.x + q.s + 2.5 && y > q.y - 2.5 && y < q.y + q.s + 2.5); };
  stage.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { chosen(under(e)); if (STILL) scene.redraw(); } }); stage.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { chosen(-1); if (STILL) scene.redraw(); } });
  stage.addEventListener('click', (e) => { const i = under(e); held = true; chosen(-1); chosen(i); scene.redraw(); });
  stage.addEventListener('keydown', (e) => { const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (e.key === 'Escape') chosen(-1); else if (by) { e.preventDefault(); held = true; chosen((pick + by + JOB.length) % JOB.length); } else return; scene.redraw(); });
  stage.addEventListener('blur', () => { chosen(-1); scene.redraw(); });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; chosen(-1); to(i); scene.redraw(); }; });
  run(scene);
}
