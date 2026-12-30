// One lead, three crews on three engines, and a planet made of agents. Work goes down, reports climb back up.
import { NAMED_AGENTS } from '../../agentRoster';
import { head, mark } from '../../scenes/markup.js';
import { STILL, TAU, bitmap, clamp, colour, ease, hash, ink, isDark, lerp, outExpo, run, set } from '../../scenes/scene.js';

const JOB = 'Ship the new checkout by Friday.', DONE = 'Done. One pull request for you to read.';
const ENGINES = [['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity']];
const CREWS = [
  ['claude', 'Web crew', 'Builds the page', 'Claude Code · MacBook Pro'],
  ['codex', 'API crew', 'Moves billing to v2', 'Codex · your server'],
  ['antigravity', 'Test crew', 'Tries it like a customer', 'Antigravity · cloud sandbox'],
];
const MIX = ['claude', 'codex', 'antigravity', 'codex', 'claude', 'antigravity', 'opencode', 'claude', 'codex', 'cursor', 'antigravity', 'grok'];
const T = { crew: 0.5, spawn: 0.9, back: 7.4, done: 9.4, end: 14.5 };

export const html = ({ id, more }) => `<canvas class="sc__c" aria-hidden="true"></canvas>
  ${head({ id, more, h2: 'One lead. A whole swarm of agents.', p: 'Claude, Codex, Antigravity and any other agent, on the same job. Each reports back up, and you talk to one.',
    extra: `<div class="eng" role="group" aria-label="Show an engine">${ENGINES.map(([e, n]) => `<button type="button" data-e="${e}" aria-pressed="false">${mark(e)}${n}</button>`).join('')}<span class="eng__m">and ${NAMED_AGENTS.length - ENGINES.length} more</span></div>` })}
  <div class="lead card">${mark('claude')}<div><b>Lead</b><p class="lead__t">${JOB}</p></div><span class="lead__s"></span></div>
  ${CREWS.map(([e, name, job, where]) => `<div class="crew card">${mark(e)}<div><b>${name}</b><p>${job}</p><small>${where}</small></div><em></em></div>`).join('')}`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), lead = el.querySelector('.lead'), job = lead.querySelector('.lead__t'), state = lead.querySelector('.lead__s');
  const crews = [...el.querySelectorAll('.crew')].map((node, i) => ({ node, report: node.lastElementChild, engine: CREWS[i][0], x: 0, y: 0, half: 0 }));
  let W, H, cx, cy, R, top, small, size, cells = [], images = {}, planet, held = null, looked = null, shown = 'claude', mix = 0;

  // An engine lights up while you point at it, and stays lit once you press it.
  const buttons = [...el.querySelectorAll('[data-e]')], redraw = () => { if (STILL) scene.redraw(); };
  for (const b of buttons) {
    const e = b.dataset.e;
    b.onpointerenter = b.onfocus = () => { looked = e; redraw(); }; b.onpointerleave = b.onblur = () => { looked = null; redraw(); };
    b.onclick = () => { held = held === e ? null : e; looked = null; buttons.forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.e === held))); redraw(); };
  }

  const limb = (x) => cy - Math.sqrt(Math.max(0, R * R - (x - cx) ** 2));
  /** The planet's light: halftone rows under the limb, warm at the rim and cooling with depth. */
  function paintPlanet(dpr) {
    planet = document.createElement('canvas'); planet.width = W * dpr; planet.height = H * dpr;
    const g = planet.getContext('2d'); g.scale(dpr, dpr);
    const stops = isDark() ? [[255, 170, 80], [214, 82, 72], [92, 58, 150], [38, 70, 160]] : [[236, 150, 60], [222, 110, 96], [150, 116, 200], [110, 140, 220]], pitch = small ? 6 : 7;
    for (let y = top; y < H; y += pitch) for (let x = (Math.round(y / pitch) % 2) * (pitch / 2); x < W; x += pitch) {
      const d = y - limb(x); if (d < 0) continue;
      const u = clamp(d / (small ? 330 : 430)) * 3, i = Math.min(2, Math.floor(u)), c = stops[i].map((v, j) => Math.round(lerp(v, stops[i + 1][j], u - i)));
      const r = lerp(2.3, 0.5, clamp(d / (small ? 260 : 340)) ** 0.7) * (1 - 0.55 * Math.abs(x - cx) / (W / 2)) * (d < 5 ? 0.7 : 1); if (r < 0.3) continue;
      g.fillStyle = `rgba(${c},${(isDark() ? 0.62 : 0.5) * lerp(1, 0.4, clamp(d / 420))})`; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    }
  }
  const nearest = (x) => crews.reduce((b, crew) => (Math.abs(crew.x - x) < Math.abs(b.x - x) ? crew : b));

  const scene = {
    el, canvas, still: 6.7,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; cx = W / 2;
      const words = el.querySelector('.sc__h'); top = words.offsetTop + words.offsetHeight + (small ? 150 : 172);
      R = Math.max(W * 1.02, small ? 620 : 1100); cy = top + R; size = small ? 19 : 22;
      lead.style.top = `${top - (small ? 118 : 132)}px`;
      const wide = Math.min(0.29, 400 / W), xs = small ? [0.18, 0.5, 0.82] : [0.5 - wide, 0.5, 0.5 + wide];
      crews.forEach((crew, i) => { crew.x = xs[i] * W; crew.y = limb(crew.x) + (small ? 40 : 52); crew.node.style.left = `${crew.x}px`; crew.node.style.top = `${crew.y}px`; crew.half = crew.node.offsetHeight / 2; });
      cells = []; const step = small ? 50 : 72, drop = small ? 50 : 64, rows = Math.ceil((H - top) / drop); let k = 0;
      for (let r = 0; r < rows; r++) for (let x = (r % 2 ? step / 2 : 0) - step * 0.2; x < W + step; x += step) {
        const y = limb(x) + (small ? 108 : 138) + r * drop; if (y > H + 10) continue;
        const crew = nearest(x); cells.push({ x, y, crew, d: Math.hypot(x - crew.x, y - crew.y), e: MIX[Math.floor(hash(k, 1) * MIX.length)], s: hash(k, 2), a: lerp(1, 0.3, clamp((y - top) / (H - top))) }); k++;
      }
      const far = Math.max(...cells.map((c) => c.d)); for (const c of cells) c.at = T.spawn + (c.d / far) * 2.4 + c.s * 0.25;
      paintPlanet(dpr);
      images = Object.fromEntries(await Promise.all([...new Set(MIX)].map(async (e) => [e, await bitmap(e, size * dpr, colour(e))])));
    },
    frame(c, now, dt) {
      const t = STILL ? now : now % T.end, fade = STILL ? 1 : 1 - ease((t - (T.end - 0.7)) / 0.7), pick = looked ?? held; if (pick) shown = pick;
      mix = STILL ? (pick ? 1 : 0) : lerp(mix, pick ? 1 : 0, 1 - Math.exp(-dt * 10));
      const up = cells.filter((x) => t > x.at).length;
      set(job, t < T.done ? JOB.slice(0, Math.floor(clamp((t + 0.5) / 1.1) * JOB.length)) : DONE);
      set(state, t < T.crew ? '' : t < T.done ? `${up + CREWS.length} agents` : 'Back to you'); lead.classList.toggle('is-done', t >= T.done);
      c.globalAlpha = fade * (0.6 + 0.4 * ease((t - T.crew) / 3)); c.drawImage(planet, 0, 0, W, H); c.globalAlpha = 1;

      const from = [cx, top - (small ? 58 : 62)];
      crews.forEach((crew, i) => {
        const k = outExpo((t - T.crew - i * 0.18) / 0.9), done = t > T.back + 0.9 + i * 0.3;
        crew.node.style.opacity = k * fade; crew.node.style.transform = `translate(-50%, calc(-50% + ${(1 - k) * -14}px))`; crew.node.classList.toggle('is-done', done);
        set(crew.report, done ? 'Reported back' : t > T.spawn + 0.6 ? `${cells.filter((x) => x.crew === crew && t > x.at).length} at work` : '');
        const to = [crew.x, crew.y - crew.half], middle = (from[1] + to[1]) / 2;
        const point = (u) => { const v = 1 - u; return [(v ** 3 + 3 * v * v * u) * from[0] + (3 * v * u * u + u ** 3) * to[0], v ** 3 * from[1] + 3 * v * u * middle + u ** 3 * to[1]]; };
        c.strokeStyle = ink(0.26 * fade); c.lineWidth = 1; c.beginPath(); c.moveTo(...from); for (let u = 1; u <= 24 * k; u++) c.lineTo(...point(u / 24)); c.stroke();
        const back = clamp((t - T.back - i * 0.3) / 0.9), at = back > 0 ? 1 - back : (t * 0.8 + i * 0.33) % 1;
        if (!STILL && k > 0.9 && (t < T.back ? t < T.spawn + 1.2 : back < 1)) { c.fillStyle = colour(crew.engine); c.globalAlpha = fade; c.beginPath(); c.arc(...point(ease(at)), 3, 0, TAU); c.fill(); c.globalAlpha = 1; }
      });

      for (const x of cells) {
        const k = outExpo((t - x.at) / 0.5); if (k <= 0) continue;
        const wave = STILL ? 0.4 : 0.5 + 0.5 * Math.sin(t * 2.2 + x.s * TAU), lit = shown === x.e ? 1 : 0, s = size * lerp(0.4, 1, k) * (1 + 0.25 * mix * lit);
        c.globalAlpha = fade * k * x.a * lerp(0.62 + 0.38 * wave, lit ? 1 / x.a : 0.16, mix); c.drawImage(images[x.e], x.x - s / 2, x.y - s / 2, s, s);
        const back = clamp((t - T.back + 1.1 - (1 - x.d / 700) * 0.4 - x.s * 0.7) / 0.9);
        if (back > 0 && back < 1 && !STILL && x.s > 0.35) { const u = ease(back); c.globalAlpha = fade * Math.sin(Math.PI * back) * 0.9; c.fillStyle = colour(x.e); c.beginPath(); c.arc(lerp(x.x, x.crew.x, u), lerp(x.y, x.crew.y + x.crew.half, u), 2.2, 0, TAU); c.fill(); }
      }
      c.globalAlpha = 1;
    },
  };
  return run(scene);
}
