// Every agent there is, spread over the first screen like stars, round one conversation. Press one: it reads the thread and says
// the next thing. The ones that helped stay lit.
import { AGENT_ROSTER } from '../../agentRoster';
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, ink, isDark, run, set } from '../scene.js';

/** Where a star stands: the side of the page, how far in from the edge (0..1), how far down (0..1), and how big it is. */
const SKY = {
  claude: ['l', 0.86, 0.36, 50], codex: ['r', 0.84, 0.32, 50], antigravity: ['l', 0.72, 0.6, 46], opencode: ['r', 0.76, 0.625, 40], cursor: ['l', 0.2, 0.47, 40],
  copilot: ['r', 0.2, 0.425, 40], grok: ['l', 0.12, 0.07, 34], devin: ['r', 0.12, 0.06, 34], droid: ['l', 0.62, 0.15, 34], kiro: ['r', 0.6, 0.13, 32], qwen: ['l', 0.14, 0.26, 34], kimi: ['r', 0.3, 0.235, 32],
  kilo: ['l', 0.1, 0.7, 32], auggie: ['r', 0.14, 0.725, 34], pi: ['l', 0.84, 0.86, 30], ohmypi: ['r', 0.78, 0.82, 32], codebuddy: ['l', 0.26, 0.94, 34], muse: ['r', 0.4, 0.925, 32], fx: ['l', 0.5, 0.775, 30], 'custom-acp': ['r', 0.36, 0.525, 30],
};
const AGENTS = AGENT_ROSTER.map(({ id, name, mark: logo }) => ({ id, name, logo, at: SKY[id] ?? ['l', 0.5, 0.5, 30] }));
const ASK = 'Let people order a cake for Saturday.';
/** The work, one step at a time. Whoever is asked next says the next one. */
const SAYS = [
  'Added a date to the order page. Saturday works.', 'Read the thread. You’re closed on Sundays, so nobody can pick one.', 'Ordered a cake on a phone. The date was cut off, now it fits.',
  'Wrote tests for holidays and sold-out days. All 14 pass.', 'The calendar loads only when somebody opens it.', 'Read every word on the page. “Pick-up” means the same everywhere.', 'It’s all in one pull request, ready for you.',
];
const ORDER = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'copilot', 'claude'], SETTLED = 3, EVERY = 3.6;
const agent = (id) => AGENTS.find((a) => a.id === id);
const line = (a, i) => `<li>${mark(a.logo)}<p><b>${a.name}</b>${SAYS[i]}</p></li>`;

export const html = `<div class="cn"><div class="cn__f"><canvas aria-hidden="true"></canvas><ul>${AGENTS.map((a) => `<li data-side="${a.at[0]}" style="--u:${a.at[1]};--v:${a.at[2]};--s:${a.at[3]}px"><button type="button" data-a="${a.id}" aria-label="Continue with ${a.name}" aria-pressed="${ORDER[SETTLED - 1] === a.id}">${mark(a.logo)}<span>${a.name}</span></button></li>`).join('')}</ul></div>
  <div class="cn__t card"><header><b>Cakes for Saturday</b><span aria-live="polite">${agent(ORDER[SETTLED - 1]).name} has the thread</span></header><div class="cn__m"><ol><li class="cn__y"><p>${ASK}</p></li>${ORDER.slice(0, SETTLED).map((id, i) => line(agent(id), i)).join('')}</ol></div><p class="cn__h">Press any agent. It reads the thread and carries on.</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cn'), field = el.querySelector('.cn__f'), thread = el.querySelector('.cn__t'), feed = el.querySelector('ol'), who = thread.querySelector(':scope > header span'), stars = [...el.querySelectorAll('[data-a]')];
  const lit = new Map(); let W, H, dock, spots = new Map(), said = SETTLED, now = ORDER[SETTLED - 1], next = 2.6, time = 0, dots = [];
  ORDER.slice(0, SETTLED).forEach((id) => lit.set(id, -9));
  const go = (id) => {
    if (said >= SAYS.length) { said = 0; feed.querySelectorAll('li:not(.cn__y)').forEach((n) => n.remove()); lit.clear(); }
    const a = agent(id), box = document.createElement('ol'); box.innerHTML = line(a, said++); const node = box.firstElementChild;
    if (!STILL) { node.classList.add('is-new'); setTimeout(() => node.classList.remove('is-new'), 520); }
    feed.append(node); now = id; lit.set(id, time); set(who, said === SAYS.length ? `${a.name} finished it` : `${a.name} has the thread`);
    stars.forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.a === id)); b.toggleAttribute('data-lit', lit.has(b.dataset.a)); });
  };
  stars.forEach((b) => { b.toggleAttribute('data-lit', lit.has(b.dataset.a)); b.onclick = () => { next = time + 14; go(b.dataset.a); if (STILL) scene.redraw(); }; });
  const scene = {
    el, canvas: field.querySelector('canvas'), threshold: 0.05, still: 4,
    layout(w, h) {
      W = w; H = h; const f = field.getBoundingClientRect(), t = thread.getBoundingClientRect(); dock = { l: t.left - f.left, r: t.right - f.left, top: t.top - f.top, bottom: t.bottom - f.top };
      spots = new Map(stars.map((b) => { const r = b.firstElementChild.getBoundingClientRect(); return [b.dataset.a, [r.left + r.width / 2 - f.left, r.top + r.height / 2 - f.top, r.width]]; }));
      dots = Array.from({ length: Math.round((W * H) / 5200) }, (_, i) => [hash(i, 1) * W, hash(i, 2) * H, 0.5 + hash(i, 3) ** 3 * 1.5, hash(i, 4) * TAU]);
    },
    frame(c, t) {
      time = t; if (!STILL && t > next) { next = t + (said >= SAYS.length - 1 ? 6 : EVERY); go(ORDER[said % SAYS.length] === now ? 'grok' : ORDER[said % SAYS.length]); }
      c.fillStyle = ink(1); for (const [x, y, r, p] of dots) { c.globalAlpha = (isDark() ? 0.3 : 0.34) * (0.45 + 0.55 * Math.sin(t * 0.7 + p) ** 2); c.fillRect(x, y, r, r); }
      c.globalAlpha = 1; if (dock.l < 120) return; // on a phone the agents stand under the conversation
      for (const [id, since] of lit) {
        const [x, y, size] = spots.get(id), left = x < W / 2, end = [left ? dock.l - 2 : dock.r + 2, clamp(y, dock.top + 70, dock.bottom - 70)], on = id === now, k = STILL ? 1 : ease((t - since) / 0.7);
        const span = Math.hypot(end[0] - x, end[1] - y), n = Math.floor(span / 9), gap = (size / 2 + 12) / span, hue = isDark() ? '255,190,92' : '197,106,0';
        for (let i = 0; i <= n; i++) {
          const q = i / n; if (q < gap || q > k) continue; const e = q * q * (3 - 2 * q), px = x + (end[0] - x) * q, py = y + (end[1] - y) * e, run = on && !STILL ? Math.max(0, 1 - Math.abs(((t * 0.7) % 1.4) - q) * 7) : 0;
          c.fillStyle = on ? `rgba(${hue},${(0.5 + 0.5 * run).toFixed(2)})` : ink(0.26); c.beginPath(); c.arc(px, py, on ? 1.7 + run * 1.8 : 1.2, 0, TAU); c.fill();
        }
      }
    },
  };
  return run(scene);
}
