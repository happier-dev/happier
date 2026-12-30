// One sandbox with a whole team in it, as a soap bubble. Every session you add floats up in a small bubble of its own and joins the big one,
// and the one app running in the middle gets what that agent makes. Archive them all and nobody needs the bubble any more: it bursts.
// Around it float other people's sandboxes, each with its own few agents.
import { LOAF } from '../deployments/bakery.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, outExpo, run, set } from '../scene.js';

const AGENTS = { claude: ['Claude', '#cf6239'], codex: ['Codex', '#17181b'], antigravity: ['Antigravity', '#3b61dd'], opencode: ['OpenCode', '#666b76'] };
/** Who joins, what it does to the shop, and where it sits, in parts of the bubble's radius. */
const TEAM = [
  { who: 'claude', job: 'Adds gift cards', seat: [-0.64, -0.53] }, { who: 'codex', job: 'Sharpens the photos', seat: [0.64, -0.53] }, { who: 'opencode', job: 'Runs the tests', seat: [-0.64, 0.53] },
  { who: 'antigravity', job: 'Translates it', seat: [0.64, 0.53] }, { who: 'claude', job: 'Shortens the checkout', seat: [-0.81, 0] }, { who: 'codex', job: 'Writes the help page', seat: [0.81, 0] },
];
const SHOWN = 5, Y = 246, NEXT = 2.3, STAY = 9, FLY = 1.5, OTHERS = 14;
const SAYS = { all: (n) => (n === 1 ? 'One session in vercel-1. Add another to the same sandbox.' : `${n} sessions in vercel-1. Same files, same running app.`), first: 'Claude starts, and vercel-1 is created.', join: (who, n) => `${who} joins them in vercel-1. That makes ${n}.`, end: 'All done, so you archive their sessions.', gone: 'Nobody uses vercel-1 any more. It is removed, and the bill stops.' };
/** The colours light makes on a thin film. */
const FILM = { dark: ['#7fd6ff', '#c9a2ff', '#ff9fc6', '#ffd58a', '#9df5c8', '#7fd6ff'], light: ['#3f9bd8', '#8d62d9', '#d95f93', '#d99a2e', '#37a878', '#3f9bd8'] };

export const html = `<div class="bb"><canvas aria-hidden="true"></canvas>
  <div class="bb__a" data-did="01234" aria-hidden="true"><p class="bb__u">localhost:3000</p><p class="bb__n"><b>Rye &amp; Co.</b><span class="bb__q">Help</span></p><p class="bb__t"><span>Fresh at seven.</span><span>Frisch um sieben.</span></p>${LOAF}<p class="bb__g">Gift card<b>€25</b></p><p class="bb__o"><span>Go to checkout</span><span>Order in one tap</span></p><p class="bb__v">48 tests passed</p></div>
  <ul class="bb__l">${TEAM.map((m, i) => `<li style="--x:${m.seat[0] < 0 ? -1 : 1};--y:${m.seat[1]}"${i < SHOWN ? '' : ' data-out'}><b>${AGENTS[m.who][0]}</b><span>${m.job}</span></li>`).join('')}</ul>
  <div class="bb__k"><button type="button" class="go">Add one more session</button><button type="button">Archive them all</button></div><p class="bb__w" role="status">${SAYS.all(SHOWN)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bb'), canvas = el.querySelector('canvas'), shop = el.querySelector('.bb__a'), names = [...el.querySelectorAll('.bb__l li')], [add, archive] = el.querySelectorAll('.bb__k button'), line = el.querySelector('.bb__w');
  let W, x0, film, small, most, icons, inside = STILL ? TEAM.slice(0, SHOWN).map((m, i) => ({ m, i, born: -99 })) : [], leaving = [], drops = [], r = 0, kick = -9, burst = STILL ? -9 : 0, due = 0.8, now = 0, spoke = -9, first = true;
  const size = () => most * (0.77 + 0.046 * (inside.length - 1)), say = (words) => { set(line, words); spoke = now; };
  /** One bubble: a thin coloured edge that is thicker on one side, a pale skin and two reflections. */
  function blow(c, x, y, rad, t, seed, a = 1, wobble = 0.026) {
    const s = Math.sin(t * 1.9 + seed) * wobble; c.save(); c.translate(x, y); c.rotate(Math.sin(t * 0.4 + seed) * 0.2); c.scale(1 + s, 1 - s);
    const edge = c.createConicGradient(t * 0.25 + seed, 0, 0); film.forEach((f, i) => edge.addColorStop(i / 5, f)); const skin = c.createRadialGradient(0, 0, rad * 0.62, 0, 0, rad); skin.addColorStop(0, `${film[1]}00`); skin.addColorStop(1, `${film[1]}${isDark() ? '30' : '24'}`);
    c.fillStyle = skin; c.globalAlpha = a; c.beginPath(); c.arc(0, 0, rad, 0, TAU); c.fill(); c.strokeStyle = edge; c.lineWidth = Math.max(1.2, rad * 0.013); c.stroke(); c.globalAlpha = a * 0.5; c.lineWidth = Math.min(7, rad * 0.05) * (rad > 120 ? 0.7 : 1); c.lineCap = 'round'; c.strokeStyle = '#ffffff'; c.beginPath(); c.arc(0, 0, rad * (rad > 120 ? 0.958 : 0.88), -2.6, -2.05); c.stroke(); c.lineWidth *= 0.6; c.strokeStyle = edge; c.beginPath(); c.arc(0, 0, rad * (rad > 120 ? 0.962 : 0.9), 0.62, 1.08); c.stroke(); c.restore(); c.globalAlpha = 1;
  }
  /** An agent at work: its logo on a disc, and an arc that keeps running round it. */
  function agent(c, who, x, y, rad, t, a, done = 0) {
    c.globalAlpha = a; c.fillStyle = AGENTS[who][1]; c.beginPath(); c.arc(x, y, rad, 0, TAU); c.fill(); if (who === 'codex') { c.strokeStyle = 'rgba(255,255,255,.3)'; c.lineWidth = 1; c.stroke(); } c.drawImage(icons[who], x - rad * 0.58, y - rad * 0.58, rad * 1.16, rad * 1.16);
    if (rad > 14) { c.strokeStyle = done ? '#58c98f' : film[3]; c.lineWidth = 2; c.lineCap = 'round'; c.beginPath(); if (done) c.arc(x, y, rad + 5, 0, TAU); else c.arc(x, y, rad + 5, t * 2.4 + x, t * 2.4 + x + 1.7); c.stroke(); } c.globalAlpha = 1;
  }
  function join() {
    const i = TEAM.findIndex((m, k) => !inside.some((s) => s.i === k)); if (i < 0) return; if (!inside.length) { first = true; r = 0; burst = -9; } const m = TEAM[i]; inside.push({ m, i, born: STILL ? -99 : now }); label(); say(inside.length === 1 ? SAYS.first : SAYS.join(AGENTS[m.who][0], inside.length));
  }
  function finish() { if (!inside.length) return; leaving = STILL ? [] : inside.map((s, k) => ({ ...s, out: now + 0.5 + k * 0.42 })); inside = []; label(); say(STILL ? SAYS.gone : SAYS.end); due = Infinity; }
  function label() { names.forEach((n, i) => n.toggleAttribute('data-out', !inside.some((s) => s.i === i))); add.disabled = !!leaving.length || inside.length === TEAM.length; archive.disabled = !inside.length; if (STILL) shop.dataset.did = inside.map((s) => s.i).join(''); }
  const scene = {
    el, canvas, still: 5, threshold: 0.2,
    async layout(w, h, phone, dpr) { W = w; x0 = W / 2; small = phone; most = Math.min(236, W / 2 - 22); film = FILM[isDark() ? 'dark' : 'light']; el.style.setProperty('--r', `${most}px`); r = r ? size() : 0; icons = Object.fromEntries(await Promise.all(Object.keys(AGENTS).map(async (id) => [id, await bitmap(id, 32 * dpr, '#ffffff')]))); },
    frame(c, t, dt) {
      now = t; if (!STILL && t > due) { if (inside.length < SHOWN) { join(); due = t + (inside.length < SHOWN ? NEXT : STAY); } else finish(); }
      for (let i = 0; i < (small ? 5 : OTHERS); i++) {
        // The others rise slowly at both sides, each at its own pace, and burst near the top.
        const life = 22 + hash(i, 2) * 14, u = (t / life + hash(i, 5)) % 1, rad = (30 + hash(i, 1) * 34) * (small ? 0.6 : 1), side = i % 2 ? 1 : -1, x = x0 + side * lerp(small ? 150 : 500, W / 2 + 20, (Math.floor(i / 2) + 0.5) / (OTHERS / 2)) + Math.sin(t * 0.3 + i) * 16, y = lerp(640 + rad, rad + 10, u), a = Math.min(1, (1 - u) * 26) * 0.55, n = 1 + (i % 3);
        blow(c, x, y, rad * Math.min(1, u * 9), t, i * 3, a); if (u < 0.965) for (let k = 0; k < n; k++) { const v = (k / n) * TAU + t * 0.12 + i, d = n === 1 ? 0 : rad * 0.42; agent(c, Object.keys(AGENTS)[(i + k) % 4], x + Math.cos(v) * d, y + Math.sin(v) * d, rad * 0.24, t, a); }
      }
      const cy = Y + (STILL ? 0 : Math.sin(t * 0.8) * 4), crew = [...inside, ...leaving], landed = inside.filter((s) => t - s.born > FLY), goal = crew.length ? most * (0.77 + 0.046 * (crew.length - 1)) : r; r = STILL ? goal : r + (goal - r) * Math.min(1, dt * 2.6);
      if (crew.length) {
        const shake = Math.exp(-2.4 * Math.max(0, t - kick)) * 0.05; blow(c, x0, cy, r, t, 1, 1, 0.014 + shake);
        for (const s of crew) {
          // It comes up from the button in its own small bubble; the big one takes it in, and it finds its seat.
          const v = clamp((t - s.born) / FLY), to = [x0 + s.m.seat[0] * r, cy + s.m.seat[1] * r], solo = first && s === crew[0], from = [x0, Y + most + 60], x = lerp(from[0], to[0], ease(v)) + Math.sin(v * Math.PI) * 30 * Math.sign(s.m.seat[0]), y = lerp(from[1], to[1], ease(v)), disc = small ? 17 : 22, out = s.out ? clamp((t - s.out) / 0.9) : 0;
          if (v < 1 && !solo) { const near = Math.hypot(x - x0, y - cy) < r - 10; if (!near) blow(c, x, y, disc * 1.9, t, s.i, 1); else if (!s.in) { s.in = true; kick = t; } }
          if (out < 1) agent(c, s.m.who, x, y - out * out * 90, disc, t, Math.min(clamp(v * 5), 1 - out), s.out && t > s.out - 0.4);
        }
      }
      if (leaving.length && t > leaving.at(-1).out + 0.9) { leaving = []; label(); burst = t; drops = Array.from({ length: 64 }, (_, i) => [(i / 64) * TAU, 0.6 + hash(i, 3) * 0.9, 1.4 + hash(i, 4) * 2.8, film[i % 5]]); say(SAYS.gone); due = t + 4.4; }
      // The skin breaks into drops, and there is nothing left.
      const e = t - burst; if (drops.length && e < 1.2) { const k = clamp(e / 1.2); for (const [a, s, d, hue] of drops) { const far = r + outExpo(k) * 90 * s; c.globalAlpha = 1 - k; c.fillStyle = hue; c.beginPath(); c.arc(x0 + Math.cos(a) * far, Y + Math.sin(a) * far + k * k * 70, d, 0, TAU); c.fill(); } c.globalAlpha = 1; }
      const did = STILL ? shop.dataset.did : [...landed, ...leaving].map((s) => s.i).join(''); if (shop.dataset.did !== did) shop.dataset.did = did;
      const seen = crew.length ? (STILL ? 1 : clamp(r / (most * 0.6))) : 0; shop.style.opacity = seen; shop.style.transform = `translate(-50%, -50%) translateY(${(cy - Y).toFixed(1)}px) scale(${(r / 236).toFixed(3)})`;
      if (inside.length && t - spoke > 3 && !STILL) { spoke = Infinity; set(line, SAYS.all(inside.length)); }
    },
  };
  add.onclick = () => { join(); due = now + STAY; scene.redraw(); }; archive.onclick = () => { finish(); scene.redraw(); };
  label(); return run(scene);
}
