// "My agent already has goals." Good: over the puddle and done, that is a goal, and your agent's own does it. As far as you can is another sport:
// the long jump, with its six tries, a white line nobody may step over, somebody else who reads the tape, and only the best one counts.
import { STILL, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { box, disc, keys, line, logos, oval, poly, robot, says, sheet, spoken, tick, words } from './parts.js';

const SAY = ['<b>Get across.</b> It’s across or it isn’t. Your agent’s own goal does that well, and Happier uses it.', '<b>As far as you can.</b> Six tries, measured by somebody else, and only the best one counts.'];
/** What each try brings, in metres. `foul`: a foot over the line. */
const JUMPS = [{ m: 4.1 }, { m: 5.3 }, { m: 6.6, foul: true }, { m: 5.9 }, { m: 5.2 }, { m: 6.4 }], RUN = 0.62, FLY = 0.62, EACH = 1.75, END = JUMPS.length * EACH + 2.6, ACROSS = 3.1;
export const html = `<div class="gx gx-jump"><canvas aria-hidden="true"></canvas><div class="gx-f">${keys('What it has to do', ['Get across', 'As far as you can'], 1)}${says(SAY[1], SAY)}</div></div>
  <div class="gx-vs"><section><h3>Your agent’s own goal</h3><ul><li>One sentence, and it goes on turn after turn until that is true.</li><li>A number or a rule can be part of the sentence.</li><li>Claude Code has a second, small model read along and say whether it’s met. For Codex you add a way to check it, and you can pause it and edit it.</li><li>It belongs to that one conversation.</li></ul><p>From the public guides of <a href="https://code.claude.com/docs/en/goal">Claude Code</a> and <a href="https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex">Codex</a>.</p></section>
  <section><h3>What Happier puts around it</h3><ul><li><b>Every condition on its own line,</b> with its number and how it stands.</li><li><b>Numbers from where they are measured:</b> a script, a test report, a plugin, your analytics.</li><li><b>Hill climbs:</b> many ways tried, each one measured, the best one kept.</li><li><b>What must stay</b> is checked on every try, and the best one is measured again by somebody who didn’t build it.</li><li><b>One place for all of it,</b> for every agent you run, and on your phone.</li></ul></section></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-jump'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  let W, H, k, G, small, faces, back, far = STILL ? 1 : 0, u = STILL ? END - 1 : 0.28, held = false, lineX, unit;
  const go = (i) => { far = i; u = STILL ? END - 1 : 0; press(buttons, i); text.innerHTML = SAY[i]; };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  const at = (m) => lineX + m * unit;
  function paint(dpr) {
    const night = isDark(), grass = night ? ['#1d3f31', '#234b3a'] : ['#cfe8c6', '#b9dcae']; let c; [back, c] = sheet(W, H, dpr);
    for (let i = 0; i < W / 74 + 1; i++) { const x = i * 74 + hash(i, 3) * 30, r = (20 + hash(i, 5) * 26) * k; disc(c, x, G - 48 * k - r * 0.6, r, grass[0]); } c.fillStyle = grass[0]; c.fillRect(0, G - 52 * k, W, H); c.fillStyle = grass[1]; c.fillRect(0, G - 14 * k, W, H);
    if (small) return; for (let i = 0; i < W / 120; i++) { const x = i * 120 + 40; line(c, [[x, G - 52 * k], [x, G - 78 * k]], night ? '#5c6b62' : '#fff', 3.4 * k); line(c, [[x, G - 70 * k], [x + 120, G - 70 * k]], night ? '#5c6b62' : '#fff', 3 * k); }
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.86 : clamp(W / 1450, 0.82, 1.1); G = H - 66 * k; lineX = small ? 118 * k : Math.max(W * 0.27, W / 2 - 440 * k); unit = small ? (W - lineX - 34 * k) / 7.4 : 112 * k; faces = await logos(46 * dpr); paint(dpr); press(buttons, far); text.innerHTML = SAY[far]; },
    frame(c, t, dt) {
      if (!STILL) { u += dt; if (u > (far ? END : ACROSS)) go(held ? far : far ? 0 : 1); } c.drawImage(back, 0, 0, W, H); const s = 96 * k, floor = G + 8 * k, night = isDark(), dim = night ? 'rgba(255,255,255,.7)' : 'rgba(34,48,31,.72)';
      const jumper = (from, take, land, v, id, cheer) => { const r = clamp(v / RUN), f = clamp((v - RUN) / FLY), x = f > 0 ? lerp(take, land, f) : lerp(from, take, r * r * 0.5 + r * 0.5), hop = f > 0 ? Math.sin(f * Math.PI) * 112 * k : r < 1 && r > 0 ? Math.abs(Math.sin(v * 21)) * 9 * k : 0, y = floor - hop - (cheer && f >= 1 ? Math.abs(Math.sin(v * 8)) * 14 * k : 0), fly = f > 0 && f < 1; robot(c, id, x, y, s, faces, { legs: true, lean: fly ? lerp(0.24, -0.34, f) : r < 1 ? 0.15 : 0, arms: fly ? [[x - 34 * k, y - 88 * k], [x + 40 * k, y - 92 * k]] : cheer && f >= 1 ? [[x - 30 * k, y - 92 * k], [x + 30 * k, y - 92 * k]] : [[x - 29 * k, y - 46 * k], [x + 29 * k, y - 46 * k]] }); return [x, y, f]; };
      if (!far) {
        // A puddle on the path. Over it, and that's that.
        const px = W / 2, wide = 104 * k; oval(c, px, G + 14 * k, wide * 1.12, 21 * k, night ? '#17352a' : '#9ecb95'); oval(c, px, G + 14 * k, wide, 17 * k, night ? '#2f6b8a' : '#79bfe0'); for (let i = 0; i < 3; i++) { const q = (t * 0.4 + i / 3) % 1; c.strokeStyle = `rgba(255,255,255,${(1 - q) * 0.55})`; c.lineWidth = 2; c.beginPath(); c.ellipse(px + (i - 1) * 46 * k, G + 14 * k, q * 26 * k, q * 6 * k, 0, 0, 7); c.stroke(); }
        const [x, y, f] = jumper(px - (small ? 170 : 330) * k, px - wide - 26 * k, px + wide + 34 * k, u, 'claude', true); if (f >= 1) { tick(c, x, y - 128 * k, 15 * k); spoken(c, 'Done!', x + 30 * k, floor - 112 * k, 20 * k, u, 1.4, 9); }
        return;
      }
      // The pit, its marks, the board and the white line.
      const x1 = at(7.2); box(c, lineX + 1.6 * unit, G - 2 * k, x1 - lineX - 1.6 * unit, 30 * k, night ? '#a98f5c' : '#efd59a', 5); for (let i = 0; i < 44; i++) oval(c, lerp(lineX + 1.7 * unit, x1 - 8, hash(i)), G + (3 + hash(i, 2) * 21) * k, 5 * k, 1.8 * k, night ? '#947b4b' : '#dfc07d'); box(c, 0, G + 2 * k, lineX + 5 * k, 17 * k, night ? '#a0503d' : '#d9775c'); box(c, lineX - 5 * k, G, 10 * k, 21 * k, '#fff', 2); for (let m = 2; m <= 7; m++) { line(c, [[at(m), G + 32 * k], [at(m), G + 40 * k]], dim, 2 * k); words(c, `${m} m`, at(m), G + 51 * k, 14.5 * k, dim, { weight: 500 }); }
      const i = Math.min(JUMPS.length - 1, Math.floor(u / EACH)), over = u >= JUMPS.length * EACH, v = over ? 9 : u - i * EACH, seen = JUMPS.filter((_, n) => n < i || (n === i && v > RUN + FLY + 0.1)), best = Math.max(0, ...seen.filter((x) => !x.foul).map((x) => x.m));
      // The best one so far keeps the flag. The others leave a dent in the sand.
      seen.forEach((j) => oval(c, at(j.m), G + 6 * k, 19 * k, 4.4 * k, night ? '#836c40' : '#cfae68')); if (best) { const fx = at(best) - 24 * k, b = Math.sin(t * 2.4) * 2 * k; line(c, [[fx, G + 6 * k], [fx, G - 118 * k]], '#fff8ea', 4 * k); poly(c, [[fx, G - 120 * k], [fx + 56 * k, G - (106 + b) * k], [fx, G - 90 * k]], '#f4b942'); words(c, 'Best', fx + 18 * k, G - 105 * k, 11.5 * k, '#3d2a06', { weight: 700 }); }
      const j = JUMPS[i], late = v - RUN - FLY; jumper(at(-3.6 * (small ? 0.4 : 1)), at(j.foul ? 0.16 : -0.14), at(j.m), v, 'claude', over);
      // Somebody else reads the tape, always from the white line.
      const jx = Math.min(W - 40 * k, x1 + (small ? -2 : 58) * k); if (!small) robot(c, 'antigravity', jx, floor, s, faces, { legs: true, arms: [[jx - 40 * k, floor - 42 * k], late > 0 && !over ? [jx + 26 * k, floor - 96 * k] : [jx + 28 * k, floor - 44 * k]] }); if (late > 0 && !over && !small) { const fx = jx + 26 * k, fy = floor - 98 * k; line(c, [[fx, fy + 6 * k], [fx, fy - 40 * k]], '#fff8ea', 3.4 * k); box(c, fx, fy - 42 * k, 36 * k, 25 * k, j.foul ? '#e0523f' : '#fff', 2); }
      if (late > 0 && !over) { const q = ease(late / 0.25); line(c, [[lineX, G + 27 * k], [lerp(lineX, at(j.m), q), G + 27 * k]], '#f4b942', 5 * k); }
      // The board with all six.
      const bw = (small ? 344 : 456) * k, bx = small ? W / 2 - bw / 2 : W / 2 - bw / 2, by = 8 * k, cw = bw / 6; box(c, bx, by, bw, 74 * k, '#1f2446', 12 * k); JUMPS.forEach((x, n) => { const shown = n < i || (n === i && late > 0.1), top = shown && !x.foul && x.m === best, cx = bx + cw * (n + 0.5); if (top) box(c, cx - cw / 2 + 5 * k, by + 6 * k, cw - 10 * k, 62 * k, '#f4b942', 8 * k); words(c, String(n + 1), cx, by + 20 * k, 13 * k, top ? '#3d2a06' : 'rgba(255,255,255,.7)', { weight: 500 }); if (shown) { words(c, x.foul ? 'Over' : x.m.toFixed(1), cx, by + 47 * k, (small ? 18 : 23) * k, top ? '#3d2a06' : x.foul ? '#ff9d90' : '#fff'); } else words(c, '·', cx, by + 47 * k, 22 * k, 'rgba(255,255,255,.4)'); });
    },
  };
  return run(scene);
}
