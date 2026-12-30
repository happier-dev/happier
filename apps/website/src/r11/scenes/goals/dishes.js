// "I did the dishes!" And in the sink, a pan is "soaking". Somebody else looks into the sink, and into the pot nobody has opened. Only when
// both are done, it is done. Codex washes up and Claude looks; on the door frame (door.js) it is Antigravity on tiptoe and Codex with the book.
import { STILL, clamp, ease, hash, isDark, press, run, set } from '../scene.js';
import { box, bubble, disc, keys, line, logos, mind, oval, robot, says, sign } from './parts.js';

const STEPS = [
  { at: 0, key: '“Done!”', say: '<b>It says it’s done.</b> The rack looks good. But has anybody looked?', goal: [['Not checked', ''], ['None', 'ok'], ['Not known yet', '']] },
  { at: 3.2, key: 'Look in the sink', say: '<b>23 of 24.</b> “It’s soaking” is not clean.', goal: [['23 of 24', 'no'], ['None', 'ok'], ['Not known yet', '']] },
  { at: 7, key: 'Look in the pot', say: '<b>Nobody had looked in here.</b> Now you know.', goal: [['23 of 24', 'no'], ['None', 'ok'], ['Sunday’s spaghetti', 'no']] },
  { at: 10.8, key: 'Keep going', say: '<b>Now it’s done.</b> All of it, and somebody else has looked.', goal: [['24 of 24', 'ok'], ['None', 'ok'], ['Empty', 'ok']] },
], END = 16.4, LINES = ['Every piece is clean', 'Broken plates', 'The big pot'];
export const html = `<div class="gx gx-dishes"><canvas aria-hidden="true"></canvas>${sign('Goal: the dishes are done', LINES.map((l, i) => [l, ...STEPS[1].goal[i]]))}
  <div class="gx-f">${keys('Who looks where', STEPS.map((s) => s.key), 1)}${says(STEPS[1].say, STEPS.map((s) => s.say))}</div></div>`;

const PLATE = ['#f7f3ea', '#dfeef2', '#f6dcc9', '#e3ecd2'];
export function mount(host) {
  const el = host.querySelector('.gx-dishes'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], lines = [...el.querySelectorAll('.gx-sign li')], text = el.querySelector('.gx-say span');
  let W, H, k, T, cx, small, faces, back, clock = STILL ? 4.9 : 0, step = -1, held = -1;
  const show = (i) => { if (i === step) return; step = i; press(buttons, i); text.innerHTML = STEPS[i].say; STEPS[i].goal.forEach(([note, s], n) => { set(lines[n].querySelector('em'), note); mind(lines[n], s); }); };
  buttons.forEach((b, i) => { b.onclick = () => { held = i; clock = STEPS[i].at + (STILL ? 2.4 : 0); show(i); scene.redraw(); }; });
  const X = (x) => cx + x * k, HOOK = 196;
  /** The pan, seen from the side: burnt until it has been washed. */
  const pan = (c, x, y, s, burnt, turn = 0) => { c.save(); c.translate(x, y); c.rotate(turn); c.scale(s, s); line(c, [[44, -10], [104, -24]], '#22252f', 11); c.fillStyle = burnt ? '#3a3d49' : '#59607a'; c.beginPath(); c.moveTo(-52, -20); c.lineTo(50, -20); c.quadraticCurveTo(46, 12, 28, 13); c.lineTo(-32, 13); c.quadraticCurveTo(-48, 12, -52, -20); c.fill(); if (burnt) { c.fillStyle = '#7a4a22'; for (const [px, r] of [[-34, 9], [-14, 12], [8, 10], [28, 8]]) { c.beginPath(); c.arc(px, -20, r, Math.PI, 0); c.fill(); } line(c, [[-20, -28], [-14, -14]], '#4b2a10', 3); oval(c, 16, -26, 8, 4, '#f2c14b'); } else line(c, [[-38, -10], [-34, 2]], '#dfe6f5', 4); c.restore(); };
  function build(dpr) {
    back = document.createElement('canvas'); back.width = W * dpr; back.height = H * dpr; const c = back.getContext('2d'); c.scale(dpr, dpr); const night = isDark();
    // Tiles, a shelf with cups, the worktop from edge to edge and the cupboards under it.
    const s = 54 * k; c.strokeStyle = night ? 'rgba(255,255,255,.07)' : 'rgba(20,70,70,.11)'; c.lineWidth = 1.5; c.beginPath(); for (let x = (cx % s) - s; x < W; x += s) { c.moveTo(x, 0); c.lineTo(x, T); } for (let y = T; y > 0; y -= s) { c.moveTo(0, y); c.lineTo(W, y); } c.stroke();
    const shelf = T - 250 * k; for (const [a, b] of [[-0.1, 0.5 - (small ? 0.22 : 0.19)]]) { box(c, W * a, shelf, W * (b - a), 11 * k, '#b87a48', 3); for (let x = 24 * k, i = 0; x < W * b - 50 * k; x += (54 + hash(i) * 26) * k, i++) { const hue = ['#d8695a', '#f0b84a', '#4a87b8', '#f7f3ea', '#7a6fb5'][i % 5], h = (26 + hash(i, 3) * 16) * k; box(c, x, shelf - h, 32 * k, h, hue, [3, 3, 9 * k, 9 * k]); c.strokeStyle = hue; c.lineWidth = 5 * k; c.beginPath(); c.arc(x + 33 * k, shelf - h * 0.55, 7 * k, -1.4, 1.4); c.stroke(); } }
    box(c, 0, T, W, 20 * k, '#d9a566'); box(c, 0, T + 20 * k, W, H, night ? '#24605a' : '#3f8a80'); for (let x = cx - 1360 * k; x < W; x += 170 * k) { if (x < -170 * k) continue; c.strokeStyle = 'rgba(255,255,255,.2)'; c.lineWidth = 2; c.strokeRect(x + 10 * k, T + 34 * k, 150 * k, H); box(c, x + 66 * k, T + 46 * k, 38 * k, 6 * k, '#e8c25a', 3); }
    // A rail with hooks. One is empty.
    if (!small) { const y = T - 236 * k, a = HOOK - 92; line(c, [[X(a), y], [X(HOOK + 22), y]], '#aab3c4', 6 * k); for (const [i, d] of [a + 18, a + 54, HOOK].entries()) { line(c, [[X(d), y], [X(d), y + 12 * k]], '#aab3c4', 3.4 * k); if (i < 2) { line(c, [[X(d), y + 12 * k], [X(d), y + 62 * k]], '#c58a4a', 5 * k); oval(c, X(d), y + (i ? 74 : 72) * k, (i ? 11 : 13) * k, (i ? 17 : 11) * k, i ? '#c58a4a' : '#7f8aa3'); } } }
    // The stove at the left of the sink.
    const px = cx - (small ? 158 : 372) * k; box(c, px - 74 * k, T - 5 * k, 148 * k, 9 * k, '#2c2f3c', 3);
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? Math.min(0.92, W / 400) : clamp(H / 480, 0.8, 1.12); T = H - 118 * k; cx = small ? W / 2 + 6 : W / 2 - 40 * k; faces = await logos(52 * dpr); build(dpr); },
    frame(c, t, dt) {
      if (held < 0 || clock < (STEPS[held + 1]?.at ?? END) - 0.1) clock += dt * (clock < 3.3 ? 2 : 1.2); if (clock > END) clock = 0; const u = clock; show(held >= 0 ? held : STEPS.findLastIndex((s) => u >= s.at));
      c.drawImage(back, 0, 0, W, H); const sx = cx - (small ? 20 : 130) * k, wide = (small ? 118 : 142) * k, look = ease((u - 3.4) / 0.7) * (1 - ease((u - 11) / 0.6)), open = ease((u - 7.2) / 0.6) * (1 - ease((u - 11.2) / 0.5)), washed = clamp((u - 12.4) / 0.4), scrub = u > 11 && u < 12.6;
      // The pot, its lid, and what is in it.
      const px = cx - (small ? 158 : 372) * k; if (open > 0 && u < 11.6) for (let i = 0; i < 7; i++) { c.strokeStyle = '#f0c766'; c.lineWidth = 5 * k; c.beginPath(); c.arc(px + (i - 3) * 13 * k, T - 74 * k, (8 + (i % 3) * 4) * k * open, Math.PI, 0); c.stroke(); } if (open > 0.4 && u < 11.6) { disc(c, px - 12 * k, T - 88 * k, 9 * k * open, '#a5532f'); disc(c, px + 18 * k, T - 86 * k, 8 * k * open, '#a5532f'); }
      box(c, px - 58 * k, T - 76 * k, 116 * k, 72 * k, '#c9503f', [4, 4, 14 * k, 14 * k]); for (const d of [-1, 1]) box(c, px + d * 66 * k - 9 * k, T - 60 * k, 18 * k, 9 * k, '#8f3427', 4); c.save(); c.translate(px + 54 * k * open, T - 78 * k - 66 * k * open); c.rotate(open * 0.5); box(c, -62 * k, -10 * k, 124 * k, 12 * k, '#a83e30', 6); disc(c, 0, -14 * k, 8 * k, '#8f3427'); c.restore();
      // The rack: 23 clean pieces that go on to the edge of the screen, and room for one more.
      const r0 = cx + (small ? 84 : 136) * k, n = Math.ceil((W - r0) / (27 * k)); box(c, r0 - 12 * k, T - 12 * k, W, 9 * k, '#8b93a5', 3); for (let i = 0; i < n; i++) { const x = r0 + (i * 27 + 8) * k, tall = i % 4 === 3 ? 46 : 58; oval(c, x, T - tall * k, 9 * k, tall * 0.9 * k, 'rgba(20,50,60,.16)'); oval(c, x - 3 * k, T - tall * k, 8 * k, tall * 0.9 * k, PLATE[i % 4]); oval(c, x - 5 * k, T - tall * k, 4 * k, tall * 0.56 * k, 'rgba(40,70,90,.09)'); line(c, [[x + 9 * k, T - 8 * k], [x + 9 * k, T - 40 * k]], '#8b93a5', 3 * k); if ((i * 5 + Math.floor(t * 1.4)) % 13 === 0) { const a = Math.sin((t * 1.4 % 1) * Math.PI), y = T - tall * 1.5 * k; line(c, [[x - 9 * k * a, y], [x + 7 * k * a, y]], '#fff', 2.4 * k); line(c, [[x, y - 9 * k * a], [x, y + 9 * k * a]], '#fff', 2.4 * k); } }
      // Who washed up, and who looks. They stand behind the worktop.
      const wx = sx + (small ? 60 : 184) * k, qx = sx - (small ? 66 : 146) * k, high = T - (small ? 212 : 150) * k * look, blush = u > 3.4 && u < 11, s = 132 * k * (small ? 0.86 : 1), jig = scrub ? Math.sin(t * 26) * 9 * k : 0;
      const seen = ease((u - 2.6) / 0.5), lift = open > 0.05 ? [px + 54 * k * open, T - 84 * k - 66 * k * open] : [qx - 44 * k, T - 20 * k]; if (seen > 0) robot(c, 'claude', small && open > 0.05 ? qx + 20 * k : qx, T + 6 * k + (1 - seen) * 170 * k, s, faces, { arms: [lift, look > 0.05 ? [sx + 74 * k, high - 26 * k] : [qx + 44 * k, T - 20 * k]] });
      robot(c, 'codex', wx, T + 4 * k, s, faces, { lean: blush ? 0.05 : 0, rest: blush && !scrub ? 0.4 : 0, arms: scrub ? [[sx + jig, T - 14 * k], [sx + 34 * k - jig, T - 12 * k]] : [[wx - 48 * k, T - 34 * k], [wx + 46 * k, T - (u < 3 ? 96 : 26) * k]] });
      if (u < 3.4 || washed) { const tx = wx + 46 * k, ty = T - (u < 3 ? 100 : 30) * k; box(c, tx - 12 * k, ty, 26 * k, 40 * k, '#f7f3ea', 3); box(c, tx - 12 * k, ty + 27 * k, 26 * k, 5 * k, '#d8433b'); }
      // The tap, the pan, and the sink in front of it with its foam.
      line(c, [[sx - 20 * k, T], [sx - 20 * k, T - 70 * k], [sx + 14 * k, T - 70 * k], [sx + 14 * k, T - 56 * k]], '#aab3c4', 9 * k); const inRack = washed >= 1 || u > 12.8; if (!inRack) pan(c, sx - 8 * k + jig * 0.4, lerpY(T + 6 * k, high, look), k * (small ? 0.8 : 1), !scrub || u < 11.8, -0.24 + look * 0.24); if (look > 0.6 && !scrub) for (let i = 0; i < 4; i++) { const q = (t * 1.3 + i * 0.25) % 1; oval(c, sx + (i * 19 - 34) * k, high + (18 + q * 100) * k, 2.6 * k, 4 * k, 'rgba(190,225,240,.9)'); }
      if (inRack) (small ? pan(c, r0 + 30 * k, T - 116 * k, k * 0.6, false, -0.1) : pan(c, X(HOOK) + 18 * k, T - 142 * k, k * 0.76, false, -Math.PI / 2 + 0.22));
      box(c, sx - wide / 2 - 26 * k, T - 8 * k, wide + 52 * k, 84 * k, '#f5f2ea', [6, 6, 16 * k, 16 * k]); box(c, sx - wide / 2 - 26 * k, T - 8 * k, wide + 52 * k, 12 * k, '#fff', 6); for (let i = 0; i < 9; i++) disc(c, sx + (i - 4) * wide * 0.115 + Math.sin(t * 1.7 + i) * 2 * k, T - (9 + (i % 3) * 7) * k, (11 + (i % 2) * 5) * k, i % 2 ? '#fff' : '#eaf6fa');
      bubble(c, 'Done!', wx + 8 * k, T - 142 * k * (small ? 0.88 : 1), 20 * k, ease((u - 0.3) / 0.3) * (1 - ease((u - 3) / 0.2)), { side: small ? -1 : 1 }); bubble(c, 'It’s soaking.', wx + 8 * k, T - 142 * k * (small ? 0.88 : 1), 19 * k, ease((u - 4.2) / 0.3) * (1 - ease((u - 6.8) / 0.2)), { side: small ? -1 : 1 });
    },
  };
  const lerpY = (a, b, q) => a + (b - a) * q;
  return run(scene);
}
