// The ten ready-made patterns, alive. Each draws itself on the same small board, 160 by 90, once large and once in its tile: who works,
// in what order, what they hand over, and where you come in.
import { TAU, bitmap, clamp, ease, hash, ink, lerp } from '../scene.js';
import { tone } from './tone.js';

const A = ['claude', 'codex', 'antigravity'], W = 160, H = 90;
const seg = (t, from, to) => ease((t - from) / (to - from));
const point = (a, b, bend, k) => { const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2 + bend, q = 1 - k; return [q * q * a[0] + 2 * q * k * mx + k * k * b[0], q * q * a[1] + 2 * q * k * my + k * k * b[1]]; };

/** The pencils every pattern draws with. `small` is a tile: dots for agents, no words. */
export const pencils = (c, small, images, font, scale = 1) => {
  const at = (alpha, fn) => { if (alpha <= 0) return; c.save(); c.globalAlpha *= clamp(alpha); fn(); c.restore(); };
  const p = {
    c, small, at,
    /** The way work goes from one place to another, and as much of it as has been travelled. */
    way(a, b, { bend = 0, k = 0, hue = 'live', alpha = 1 } = {}) {
      const draw = (to) => { c.beginPath(); c.moveTo(...a); for (let i = 1; i <= 16; i++) c.lineTo(...point(a, b, bend, (i / 16) * to)); c.stroke(); };
      at(alpha, () => { c.lineCap = 'round'; c.lineWidth = small ? 1.3 : 0.45; c.strokeStyle = ink(small ? 0.34 : 0.2); draw(1); if (k > 0) { c.lineWidth = small ? 1.8 : 0.7; c.strokeStyle = tone(hue); draw(clamp(k)); } });
    },
    /** Something on its way. */
    dot(a, b, k, hue, { bend = 0, r = 1.3 } = {}) { if (k <= 0 || k >= 1) return; const [x, y] = point(a, b, bend, k); c.fillStyle = tone(hue); c.beginPath(); c.arc(x, y, small ? 2.6 : r, 0, TAU); c.fill(); },
    agent([x, y], id, { alpha = 1, busy = 0, r = 6.6 } = {}) {
      at(alpha, () => {
        if (small) { c.fillStyle = tone(id); c.beginPath(); c.arc(x, y, 5, 0, TAU); c.fill(); return; }
        c.fillStyle = tone('card'); c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.lineWidth = 0.35; c.strokeStyle = ink(0.24); c.stroke();
        if (busy) { c.lineWidth = 0.7; c.lineCap = 'round'; c.strokeStyle = tone(id); c.beginPath(); c.arc(x, y, r + 1.5, busy * 4, busy * 4 + 1.5); c.stroke(); }
        const s = r * 1.12; c.drawImage(images[id], x - s / 2, y - s / 2, s, s);
      });
    },
    /** A page that is being written, line by line. `hues` colours a line by who wrote it. */
    page([x, y], w, h, k, { hues = ['fg-3'], alpha = 1, glow = '' } = {}) {
      at(alpha, () => {
        c.fillStyle = tone('card'); c.beginPath(); c.roundRect(x - w / 2, y - h / 2, w, h, 2); c.fill(); c.lineWidth = small ? 1 : 0.35; c.strokeStyle = glow ? tone(glow) : ink(0.24); c.stroke();
        const n = Math.max(2, Math.floor((h - 4) / (small ? 6 : 3.6))), gap = (h - 5) / n;
        for (let i = 0; i < n; i++) { const done = clamp(k * n - i); if (done <= 0) break; c.fillStyle = tone(hues[i % hues.length]); c.beginPath(); c.roundRect(x - w / 2 + 3, y - h / 2 + 3 + i * gap, (w - 6) * (0.55 + 0.45 * hash(i, w)) * done, small ? 2.2 : 1.1, 0.6); c.fill(); }
      });
    },
    /** You: the one place that waits. It fills once you have said yes. */
    you([x, y], { alpha = 1, wait = 0, yes = 0, t = 0 } = {}) {
      at(alpha, () => {
        const hue = yes > 0.5 ? 'live' : 'attention', r = small ? 5.4 : 8;
        if (wait && !yes) at(0.35 * (1 - (t % 1.4) / 1.4), () => { c.lineWidth = 0.6; c.strokeStyle = tone('attention'); c.beginPath(); c.arc(x, y, r + (t % 1.4) * 5, 0, TAU); c.stroke(); });
        c.fillStyle = wait || yes ? tone(hue) : tone('card'); c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.lineWidth = small ? 1.4 : 0.6; c.strokeStyle = tone(hue); c.stroke();
        if (!small) { if (yes > 0.5) p.tick([x, y], yes, 'bg'); else p.word('You', [x, y + 0.2], { hue: wait ? 'bg' : 'attention', size: 4.4, align: 'center' }); }
      });
    },
    tick([x, y], k, hue = 'live', s = 1) { if (k <= 0) return; at(k, () => { c.lineWidth = (small ? 1.8 : 1) * s; c.lineCap = c.lineJoin = 'round'; c.strokeStyle = tone(hue); c.beginPath(); c.moveTo(x - 2.4 * s, y + 0.2 * s); c.lineTo(x - 0.6 * s, y + 2 * s); c.lineTo(x + 2.8 * s, y - 2 * s); c.stroke(); }); },
    word(text, [x, y], { hue = 'fg-2', size = 3.6, align = 'left', alpha = 1 } = {}) { if (small) return; at(alpha, () => { c.translate(x, y); c.scale(1 / scale, 1 / scale); c.fillStyle = tone(hue); c.font = `500 ${Math.max(12, size * scale).toFixed(1)}px ${font}`; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(text, 0, 0); }); },
  };
  return p;
};

const ROWS = [16, 45, 74], YOU = [148, 45];

/** Each pattern: how long one round of it takes, and how it looks `t` seconds in. */
export const PLAYS = {
  // One agent goes round and round. The judge in the middle says "not yet" twice, then "done".
  'keep-going': { len: 11, draw(p, t) {
    const o = [66, 45], r = 30, laps = clamp((t - 0.4) / 7.5) * 3, lap = Math.min(2, Math.floor(laps)), over = laps >= 3, angle = laps * TAU - Math.PI / 2, { c } = p, says = over ? 1 : laps > 0.94 ? clamp(1 - (laps % 1) * 3.4) : 0;
    c.lineWidth = p.small ? 1.3 : 0.45; c.strokeStyle = ink(p.small ? 0.34 : 0.2); c.beginPath(); c.arc(...o, r, 0, TAU); c.stroke();
    for (let i = 0; i <= lap; i++) { const k = clamp(laps - i); c.lineWidth = p.small ? 2 : 0.8; c.strokeStyle = tone(over ? 'live' : 'claude'); p.at(0.4 + i * 0.3, () => { c.beginPath(); c.arc(...o, r - i * 3.2, -Math.PI / 2, -Math.PI / 2 + k * TAU); c.stroke(); }); }
    p.agent(o, 'antigravity', { r: 8 }); p.word(over ? 'Done' : 'Not yet', [o[0], o[1] + 14], { hue: over ? 'live' : 'attention', align: 'center', size: 4.4, alpha: says });
    p.agent([o[0] + Math.cos(angle) * r, o[1] + Math.sin(angle) * r], 'claude', { busy: over ? 0 : t });
    p.way([o[0] + r, 45], [YOU[0] - 8, 45], { k: seg(t, 8.2, 9) }); p.you(YOU, { yes: seg(t, 9, 9.4) }); p.word(over ? 'The goal is met' : `Round ${lap + 1}`, [o[0], 86], { align: 'center' }); if (p.small && over) p.tick(o, 1, 'bg');
  } },
  // Findings fly at the change from all sides; false ones burn out on the way. Every round there are fewer, and everyone stands closer.
  converge: { len: 11, draw(p, t) {
    const o = [66, 45], round = Math.min(2, Math.floor(t / 2.8)), inside = t - round * 2.8, r = lerp(40, 30, seg(t, 1.8, 7.4)), many = [9, 4, 0][round];
    p.page(o, 24, 30, 1, { glow: t > 7 ? 'live' : '' }); if (t > 7) p.tick(o, seg(t, 7, 7.5), 'live', p.small ? 2.4 : 2);
    const spots = A.map((_, i) => { const a = -Math.PI / 2 + i * (TAU / 3) + round * 0.5 + seg(inside, 2.2, 2.8) * 0.5; return [o[0] + Math.cos(a) * r * 1.28, o[1] + Math.sin(a) * r * 0.94]; });
    if (t < 7) for (let i = 0; i < many; i++) { const from = spots[i % 3], real = hash(i, round) > 0.36, k = clamp((inside - 0.5 - i * 0.13) / 0.8), to = [o[0] + (hash(i, 4) - 0.5) * 14, o[1] + (hash(i, 5) - 0.5) * 20]; if (!real) p.at(1 - clamp((k - 0.4) * 4), () => p.dot(from, to, Math.min(k, 0.64), 'fg-3')); else { p.dot(from, to, k, 'attention'); if (k >= 1 && inside < 2.5) p.at(1 - seg(inside, 2, 2.5), () => { p.c.fillStyle = tone(inside > 1.9 ? 'live' : 'attention'); p.c.beginPath(); p.c.arc(...to, p.small ? 2.4 : 1.3, 0, TAU); p.c.fill(); }); } }
    spots.forEach((s, i) => p.agent(s, A[i], { busy: t < 6 ? t + i : 0 })); p.way([112, 45], [YOU[0] - 8, 45], { k: seg(t, 7.8, 8.6) }); p.you(YOU, { wait: t > 8.6 && t < 9.6, yes: seg(t, 9.6, 10), t });
    p.word(t < 7 ? `Round ${round + 1}` : 'Nothing left to find', [o[0], 86], { align: 'center' });
  } },
  // Three plans grow on their own. The best lines of each cross over into one.
  panel: { len: 10, draw(p, t) {
    const goal = [92, 45], glow = t > 7.2 ? 'live' : '';
    A.forEach((id, i) => { const y = ROWS[i], k = clamp((t - 0.3 - i * 0.2) / [2.6, 3.2, 2.2][i]), gone = seg(t, 4, 5.6); p.at(1 - gone * 0.55, () => { p.page([38, y], 26, 24, k, { hues: [id] }); p.agent([15, y], id, { busy: k < 1 ? t + i : 0 }); }); for (let n = 0; n < 3; n++) p.dot([52, y - 6 + n * 5], [goal[0] - 14, 24 + (i + n * 3) * 5], clamp((t - 3.7 - n * 0.28 - i * 0.1) / 0.9), id, { r: 1.5 }); });
    p.page(goal, 32, 56, clamp((t - 4.4) / 1.9), { hues: A, glow }); p.way([goal[0] + 17, 45], [YOU[0] - 8, 45], { k: seg(t, 6.6, 7.4) }); p.you(YOU, { wait: t > 7.4 && t < 8.6, yes: seg(t, 8.6, 9), t }); p.word('One plan', [goal[0], 80], { align: 'center', alpha: seg(t, 5.8, 6.4) });
  } },
  // The work is written, somebody else reads it, and it stops at you before it joins the main line.
  'open-pr': { len: 10, draw(p, t) {
    const main = 74, a = [22, 36], yes = seg(t, 6.8, 7.2), read = clamp((t - 2.8) / 1.8); const { c } = p;
    p.way([-60, main], [220, main]); p.way([138, main], [220, main], { k: seg(t, 8.1, 8.9), alpha: seg(t, 8, 8.1) }); p.way([6, main], a, { bend: -6, k: seg(t, 0, 0.7), hue: 'claude' });
    p.page([a[0] + 25, a[1]], 30, 38, clamp((t - 0.6) / 2), { hues: ['claude'] }); p.agent(a, 'claude', { busy: t < 2.6 ? t : 0 }); p.way([62, 36], [96, 36], { k: seg(t, 2.6, 5.2), hue: 'codex' });
    if (read > 0 && read < 1) { c.fillStyle = tone('codex'); p.at(0.24, () => c.fillRect(a[0] + 10, a[1] - 18 + read * 31, 30, 5)); } p.agent([79, 36], 'codex', { busy: read > 0 && read < 1 ? t : 0 }); p.tick([79, 24], seg(t, 4.6, 5));
    p.you([104, 36], { wait: t > 5.2 && t < 6.8, yes, t }); p.way([112, 36], [138, main], { bend: -8, k: seg(t, 7.2, 8.2) }); if (t > 8.1) { c.fillStyle = tone('live'); c.beginPath(); c.arc(138, main, p.small ? 4 : 2.6, 0, TAU); c.fill(); } p.word('Your main branch', [2, main + 6]); p.word('Your pull request', [138, main + 8], { align: 'center', alpha: seg(t, 8.1, 8.6) });
  } },
  // One question goes to three closed rooms. The answers come out together.
  fresh: { len: 10, draw(p, t) {
    const from = [14, 45], out = seg(t, 5.2, 5.9), { c } = p; 
    A.forEach((id, i) => { const y = ROWS[i]; p.way(from, [50, y], { k: seg(t, 0.4, 1.3), hue: 'fg-2', bend: (y - 45) * 0.2 }); c.lineWidth = p.small ? 1.1 : 0.4; p.at(1 - out * 0.7, () => { c.strokeStyle = ink(0.34); c.setLineDash([2, 2]); c.beginPath(); c.roundRect(50, y - 12.5, 40, 25, 4); c.stroke(); c.setLineDash([]); }); p.agent([62, y], id, { busy: t > 1.3 && t < 5 ? t + i : 0 }); p.page([lerp(79, 112, out), y], 16 + out * 6, 18, clamp((t - 1.5) / [3.2, 2.2, 3.6][i]), { hues: [id] }); p.way([124, y], [YOU[0] - 8, 45], { k: seg(t, 6, 6.8), alpha: out }); });
    c.fillStyle = tone('fg'); c.beginPath(); c.arc(...from, p.small ? 5 : 8, 0, TAU); c.fill(); p.word('?', [from[0], from[1] + 0.3], { hue: 'bg', size: 8, align: 'center' });
    p.you(YOU, { wait: t > 6.8 && t < 8.4, yes: seg(t, 8.4, 8.8), t });
  } },
  // One line of code becomes three branches, each with its own pace. They are held up side by side and you pick one.
  parallel: { len: 11, draw(p, t) {
    const ends = [5.2, 3.9, 4.6], pick = seg(t, 8.2, 8.7), read = clamp((t - 5.4) / 1.6), { c } = p; p.way([-60, 45], [24, 45], { k: 1, hue: 'fg-3' });
    A.forEach((id, i) => { const y = ROWS[i], k = clamp((t - 0.8) / (ends[i] - 0.8)), fade = i === 1 ? 1 : 1 - pick * 0.62; p.at(fade, () => { p.way([24, 45], [46, y], { k: seg(t, 0.2, 0.8), hue: id }); p.way([46, y], [112, y], { k, hue: i === 1 && pick > 0.5 ? 'live' : id }); for (let n = 1; n < 6; n++) if (k > n / 6) { c.fillStyle = tone(id); c.beginPath(); c.arc(46 + n * 11, y, p.small ? 2.2 : 1.5, 0, TAU); c.fill(); } p.agent([46 + k * 66, y], id, { busy: k < 1 ? t + i : 0 }); p.way([119, y], [YOU[0] - 8, 45], { k: read, hue: 'fg-2', alpha: seg(t, 5, 5.4) }); }); });
    if (read > 0 && read < 1) p.at(0.16, () => { c.fillStyle = tone('fg'); c.fillRect(46 + read * 62, 2, 7, 86); }); p.you(YOU, { wait: t > 7 && t < 8.2, yes: pick, t }); p.word('Three copies of the same code', [79, 87], { align: 'center' });
  } },
  // One writes, the other reads every line and finds the one that is wrong.
  answer: { len: 9, draw(p, t) {
    const o = [72, 45], k = clamp((t - 0.3) / 2.6), read = clamp((t - 3.2) / 2.4), wrong = 0.32, { c } = p, y = (v) => 14 + v * 58;
    p.page(o, 46, 70, k, { hues: ['claude'] }); p.agent([34, y(k)], 'claude', { busy: k < 1 ? t : 0, alpha: 1 - seg(t, 5, 5.6) * 0.5 });
    if (read > 0) { p.at(read < 1 ? 0.22 : 0, () => { c.fillStyle = tone('codex'); c.fillRect(49, y(read) - 4, 46, 6); }); if (read > wrong) { const good = t > 6.1; c.lineWidth = p.small ? 1.6 : 0.7; c.strokeStyle = tone(good ? 'live' : 'attention'); c.beginPath(); c.roundRect(50.5, y(wrong) - 3.6, 43, 6.6, 2); c.stroke(); p.word(good ? 'Fixed' : 'Not right', [117, y(wrong)], { hue: good ? 'live' : 'attention', alpha: 1 }); } }
    p.agent([106, y(read)], 'codex', { alpha: seg(t, 2.6, 3.1), busy: read > 0 && read < 1 ? t : 0 }); p.way([97, 45], [YOU[0] - 8, 45], { k: seg(t, 6.4, 7.2) }); p.you(YOU, { yes: seg(t, 7.2, 7.6) });
  } },
  // Two agents argue. The arguments pile up between them and the balance leans one way, then the other. You settle it.
  debate: { len: 11, draw(p, t) {
    const turns = 6, said = clamp((t - 0.4) / 6.6) * turns, { c } = p, lean = said < turns ? Math.sin(said * Math.PI) * 5 * (Math.floor(said) % 2 ? -1 : 1) * (said % 1) : 0, up = Math.max(0, said - 4) * 13;
    p.agent([20, 45 + lean], 'claude', { r: 10, busy: Math.floor(said) % 2 === 0 && said < turns ? t : 0 }); p.agent([140, 45 - lean], 'codex', { r: 10, busy: Math.floor(said) % 2 && said < turns ? t : 0 });
    c.save(); c.beginPath(); c.rect(34, 4, 92, 62); c.clip(); for (let i = 0; i < turns; i++) { const k = clamp((said - i) * 1.9), left = i % 2 === 0, w = 34 + hash(i, 2) * 22, y = 8 + i * 13 - up; if (k <= 0) continue; const x = left ? 36 : 124 - w; p.at(Math.min(1, k * 1.6), () => { c.fillStyle = tone(left ? 'claude' : 'codex'); c.beginPath(); c.roundRect(left ? x : 124 - w * ease(k), y, w * ease(k), 9.4, 3); c.fill(); }); } c.restore();
    const you = [80, 78]; p.way([36, 64], you, { k: seg(t, 7, 7.7), hue: 'claude', bend: 8 }); p.way([124, 64], you, { k: seg(t, 7, 7.7), hue: 'codex', bend: 8 }); p.you(you, { wait: t > 7.7 && t < 9.2, yes: seg(t, 9.2, 9.6), t });
  } },
  // A whole repository as a field of files. Three agents walk it row by row and carry out what they find.
  hunt: { len: 11, draw(p, t) {
    const cols = 24, rows = 12, step = 4.1, k = clamp((t - 0.3) / 6.4), { c } = p, bad = [[4, 1], [17, 2], [10, 5], [21, 6], [6, 9], [15, 10]], x0 = 8, y0 = 20;
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { if (p.small && (x % 2 || y % 2)) continue; const lane = Math.floor(y / 4), inLane = (y % 4 + x / cols) / 4, seen = k > inLane, hit = bad.some(([a, b]) => a === x && b === y) || (p.small && bad.some(([a, b]) => a - (a % 2) === x && b - (b % 2) === y)); c.fillStyle = seen ? (hit ? tone('rose') : tone(A[lane])) : ink(0.26); c.globalAlpha = seen && !hit ? 0.42 : 1; const s = (hit && seen ? 2.6 : 1.5) * (p.small ? 1.7 : 1); c.fillRect(x0 + x * step - s / 2, y0 + y * step - s / 2, s, s); } c.globalAlpha = 1;
    A.forEach((id, i) => { const at = Math.min(3.999, k * 4), row = Math.floor(at); p.agent([x0 + (k >= 1 ? cols : (at % 1) * cols) * step, y0 + (i * 4 + row) * step], id, { r: 5.4, busy: k < 1 ? t + i : 0 }); });
    bad.forEach(([x, y], i) => { const when = 0.3 + 6.4 * ((y % 4 + x / cols) / 4), to = [124, 24 + i * 8.4]; p.dot([x0 + x * step, y0 + y * step], to, clamp((t - when) / 0.8), 'rose', { bend: -14 }); if (t > when + 0.8) { c.fillStyle = tone('rose'); c.beginPath(); c.roundRect(118, to[1] - (p.small ? 2 : 1.2), 14 + hash(i, 1) * 8, p.small ? 4 : 2.4, 1.2); c.fill(); } });
    p.way([142, 45], [YOU[0] - 7, 45], { k: seg(t, 7.4, 7.8) }); p.you([152, 45], { wait: t > 7.8, t }); p.word('The whole repository', [x0 - 1, 10]); p.word('What they found', [118, 10]);
  } },
  // Pull requests come in from the left. Your rules send each one to the reviewers it needs.
  'pr-review': { len: 9, draw(p, t) {
    const gate = [58, 45], KINDS = [[0], [1, 2], [2], [0, 1], [1], [0, 2]], { c } = p; p.way([-60, 45], gate, { k: 0 });
    A.forEach((id, i) => { p.way(gate, [100, ROWS[i]], { bend: (ROWS[i] - 45) * 0.3 }); p.way([100, ROWS[i]], [YOU[0] - 8, 45], { bend: (ROWS[i] - 45) * 0.3 }); });
    KINDS.forEach((to, i) => { const u = (((t - i * 1.5) % 9) + 9) % 9, k = u / 1.9; if (k < 1) { const x = lerp(-14, gate[0] - 8, ease(k)); c.fillStyle = tone('card'); c.strokeStyle = tone('fg-2'); c.lineWidth = p.small ? 1.4 : 0.5; c.beginPath(); c.roundRect(x - 8, 40, 16, 10, 3); c.fill(); c.stroke(); to.forEach((a, n) => { c.fillStyle = tone(A[a]); c.beginPath(); c.arc(x - 3 + n * 5, 45, p.small ? 2.2 : 1.5, 0, TAU); c.fill(); }); }
      to.forEach((a) => { p.dot(gate, [100, ROWS[a]], (u - 1.9) / 0.7, A[a], { bend: (ROWS[a] - 45) * 0.3, r: 1.7 }); p.dot([100, ROWS[a]], [YOU[0] - 8, 45], (u - 4) / 0.8, 'live', { bend: (ROWS[a] - 45) * 0.3, r: 1.7 }); }); });
    c.save(); c.translate(...gate); c.rotate(Math.PI / 4); c.fillStyle = tone('fg'); const s = p.small ? 9 : 10; c.beginPath(); c.roundRect(-s / 2, -s / 2, s, s, 2); c.fill(); c.restore(); p.word('Your rules', [gate[0], 60], { align: 'center' }); A.forEach((id, i) => p.agent([100, ROWS[i]], id, { busy: t + i })); p.you(YOU, { wait: 1, t });
  } },
};

/** The logos, once for every board. */
export const logos = async () => Object.fromEntries(await Promise.all(A.map(async (id) => [id, await bitmap(id, 96, tone(id))])));

/** Draws one pattern into a box, as large as it fits, in the middle. */
export function play(c, id, t, box, small, images, font) {
  const k = Math.min(box.w / W, box.h / H) * (small ? 1 : 0.96); c.save(); c.translate(box.w / 2 - (W * k) / 2, box.h / 2 - (H * k) / 2); c.scale(k, k); PLAYS[id].draw(pencils(c, small, images, font, k), t); c.restore();
}
