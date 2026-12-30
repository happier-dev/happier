// Somebody hums, and gets it wrong: the staff itself is crooked, from one edge of the screen to the other. One agent knows the song. It pulls
// the lines straight, the right notes and the right words fall into place, and everybody sings along. The song is something you once decided.
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import { STILL, TAU, clamp, hash, lerp, outExpo, run, set } from '../../scenes/scene.js';
import { person } from '../../scenes/teams/people.js';

const CREW = ['codex', 'claude', 'opencode', 'antigravity'];
/** What you half remember, one word a note; what it was; who knows; where it was said. */
const SONGS = [
  { hum: ['that', 'thing', 'with', 'the', 'late', 'parcel', 'some-', 'thing?'], song: ['Three', 'days', 'late?', 'De-', 'liv-', 'ery', 'is', 'free!'], knows: 1, says: '“Three days late? Delivery is free.”', from: 'You and Maya, October 14' },
  { hum: ['the', 'blue…', 'no,', 'the', 'oth-', 'er', 'blue', 'one?'], song: ['Use', 'the', 'blue', 'from', 'the', 'shop’s', 'old', 'sign!'], knows: 3, says: '“Use the blue from the shop’s old sign.”', from: 'You, in Claude Code, outside Happier, September 2' },
  { hum: ['how', 'of-', 'ten', 'did', 'we', 'say', 'a-', 'gain?'], song: ['Five', 'tries', 'and', 'then', 'we', 'ask', 'a', 'person!'], knows: 0, says: '“Five tries, and then we ask a person.”', from: 'Jonas and Codex, October 18' },
];
const TRUE = [2, 2, 3, 4, 4, 3, 2, 1], OFF = [2, -3, 1.5, -2.5, 3, -1.5, -3.5, 2.5], NOTES = TRUE.length;
/** Seconds: one note after the other, somebody knows it, the lines go straight, all sing, the next one. */
const AT = { note: 0.26, knows: 2.7, pull: 3.2, all: 4.6, end: 9.6 };
const MIC = '<path d="M112 54L92 66" stroke="#15131b" stroke-width="9" stroke-linecap="round"/><circle cx="87" cy="69" r="11" fill="#a7a3b8" stroke="#35313f" stroke-width="2"/><path d="M80 62l14 14m0-14l-14 14m7-18v22m-11-11h22" stroke="#5c5769" stroke-width="1.500"/>';
/** The half you remember, as you would type it. */
const half = (x) => `“${x.hum.join(' ').replaceAll('- ', '')}”`;
const PLACE = [16, 56, 68, 80, 92];

export const html = ({ id, more }) => `${head({ id, more, h2: 'You remember half of it. It knows the&nbsp;rest.', p: 'Say it badly. Happier searches by meaning, through everything you and your agents ever&nbsp;discussed.' })}
  <div class="hsi" data-all><canvas class="hsi__air" aria-hidden="true"></canvas><i class="hsi__floor" aria-hidden="true"></i><span class="hsi__w hsi__w--you" style="--x:${PLACE[0]}%" aria-hidden="true">${person('priya', { full: true, arm: 'up', hold: MIC })}</span>${CREW.map((who, i) => `<span class="hsi__w" style="--x:${PLACE[i + 1]}%" aria-hidden="true">${robot(who)}<i class="hsi__oh" style="font-style:normal">Oh, that one!</i></span>`).join('')}</div>
  <div class="hsi__say"><p class="card"><b>${SONGS[0].says}</b><span>${SONGS[0].from}</span></p><button type="button" class="act">Hum something else</button></div>`;

export function mount(el) {
  const stage = el.querySelector('.hsi'), canvas = stage.querySelector('canvas'), all = [...stage.querySelectorAll('.hsi__w')], crew = all.slice(1), card = el.querySelector('.hsi__say p'), [says, from] = card.children;
  let W, H, small, rows, line, hum, fg, n = 0, start = 0, now = 0;
  const scene = {
    el: stage, canvas, still: 7,
    layout(w, h, phone) { W = w; H = h; small = phone; rows = small ? 2 : 1; const css = getComputedStyle(el); line = css.getPropertyValue('--staff'); hum = css.getPropertyValue('--hum'); fg = css.getPropertyValue('--fg'); },
    frame(c, t) {
      now = t; if (!STILL && t - start > AT.end) { start = t; n = (n + 1) % SONGS.length; }
      const at = STILL ? 7 : t - start, x = SONGS[n], gap = small ? 11 : 16, per = NOTES / rows, left = small ? W * 0.1 : W * 0.225, right = small ? W * 0.9 : W * 0.95, sway = clamp((at - AT.all) * 2) * clamp((AT.end - at) * 3);
      stage.toggleAttribute('data-all', at > AT.all && at < AT.end - 0.4); crew.forEach((a, i) => a.toggleAttribute('data-knows', i === x.knows && at > AT.knows && at < AT.all));
      set(says, at < AT.pull + 0.8 ? half(x) : x.says); set(from, at < AT.pull + 0.8 ? 'You, humming' : x.from);
      all.forEach((a, i) => { const own = i ? sway : clamp(Math.max(sway, at < AT.knows ? 1 : 0)); a.style.transform = `translateY(${(-Math.abs(Math.sin(t * 5)) * 9 * own * (i ? 1 : 0.5)).toFixed(1)}px) rotate(${(Math.sin(t * 2.5) * 5 * own).toFixed(2)}deg)`; });
      // The pull runs from the one who knows it over the whole width; before it a line is bent, after it straight.
      const knower = W * PLACE[x.knows + 1] / 100, straight = (px) => outExpo(clamp((at - AT.pull - Math.abs(px - knower) / W * 0.7) / 0.7) * 0.75) * (at > AT.pull ? 1 : 0);
      const bend = (px, row) => (Math.sin(px / W * 9 + row * 2 + t * 0.9 + n) * 1.5 + Math.sin(px / W * 21 + t * 1.4) * 0.8) * gap * (1 - straight(px));
      for (let row = 0; row < rows; row++) {
        const base = small ? 62 + row * 132 : Math.max(88, H * 0.24); c.strokeStyle = line; c.lineWidth = small ? 1.2 : 1.6;
        for (let k = -2; k <= 2; k++) { c.beginPath(); for (let px = 0; px <= W + 18; px += 18) { const y = base + k * gap * (1 + 0.32 * (1 - straight(px)) * Math.sin(px / W * 13 + k + t)) + bend(px, row); if (px) c.lineTo(px, y); else c.moveTo(px, y); } c.stroke(); }
        for (let i = 0; i < per; i++) {
          const no = row * per + i, born = clamp((at - no * AT.note) / 0.22), gone = clamp((AT.end - at) * 4); if (!born || !gone) continue;
          const px = lerp(left, right, (i + 0.5) / per), k = straight(px), pop = 0.4 + 0.6 * outExpo(born), y = base + bend(px, row) + (2 - TRUE[no] - OFF[no] * 0.62 * (1 - k)) * gap - Math.abs(Math.sin(t * 5 + no * 0.7)) * 5 * sway, r = small ? 7.5 : 11.5, lean = (hash(no, n) - 0.5) * 0.9 * (1 - k);
          c.save(); c.translate(px, y); c.rotate(lean); c.scale(pop, pop); c.globalAlpha = gone; c.fillStyle = k > 0.5 ? fg : hum; c.strokeStyle = c.fillStyle; c.lineWidth = small ? 2 : 3;
          c.beginPath(); c.ellipse(0, 0, r, r * 0.76, -0.35, 0, TAU); c.fill(); c.beginPath(); c.moveTo(r * 0.9, -2); c.lineTo(r * 0.9, -r * 4.4); if (no % 2 === 0) c.quadraticCurveTo(r * 1.5, -r * 3, r * 2.3, -r * 2.6); c.stroke(); c.restore();
          const turn = clamp(Math.abs(k - 0.5) * 6), word = (k > 0.5 ? x.song : x.hum)[no]; c.save(); c.translate(px, base + gap * (small ? 4.1 : 4.6) + bend(px, row) * 0.6); c.rotate(lean * 0.5); c.globalAlpha = Math.min(born, gone, 0.15 + turn); c.fillStyle = k > 0.5 ? fg : hum;
          c.font = `${k > 0.5 ? 600 : 500} ${small ? 17 : W < 1300 ? 22 : 26}px Inter, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(word, 0, 0); c.restore();
        }
      }
    },
  };
  el.querySelector('.hsi__say button').onclick = () => { card.setAttribute('aria-live', 'polite'); n = (n + 1) % SONGS.length; start = now; scene.redraw(); };
  return run(scene);
}
