// Your sessions as pots on one long stove. They simmer while you talk with Voice about something else; when one of them needs you it
// whistles, and Voice says which one and what it wants. Say yes or no, and it goes back to simmering.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, run, set } from '../scene.js';

const lid = (w, y, hue) => `<path d="M${60 - w / 2} ${y}q${w / 2}-17 ${w} 0v4h-${w}z" fill="${hue}"/><circle cx="60" cy="${y - 11}" r="5" fill="var(--grip)"/>`;
const SHAPES = {
  pot: (h) => `<g class="lid">${lid(92, 30, h)}</g><path d="M4 44h14v9H4zM102 44h14v9h-14z" fill="var(--grip)"/><path d="M14 35h92v48a9 9 0 0 1-9 9H23a9 9 0 0 1-9-9z" fill="${h}"/><path d="M14 35h92v5H14z" fill="rgba(0,0,0,.22)"/><path d="M23 48h8v30h-8z" fill="rgba(255,255,255,.2)"/>`,
  tall: (h) => `<g class="lid">${lid(76, 14, h)}</g><path d="M10 30h14v9H10zM96 30h14v9H96z" fill="var(--grip)"/><path d="M22 19h76v64a9 9 0 0 1-9 9H31a9 9 0 0 1-9-9z" fill="${h}"/><path d="M22 19h76v5H22z" fill="rgba(0,0,0,.22)"/><path d="M31 32h8v46h-8z" fill="rgba(255,255,255,.2)"/>`,
  pan: (h) => `<g class="lid">${lid(80, 45, h)}</g><path d="M96 54l38-8a5 5 0 0 1 2 10l-40 8z" fill="var(--grip)"/><path d="M20 50h80v33a9 9 0 0 1-9 9H29a9 9 0 0 1-9-9z" fill="${h}"/><path d="M20 50h80v5H20z" fill="rgba(0,0,0,.22)"/>`,
  kettle: (h) => `<path d="M30 30Q60-12 90 30" fill="none" stroke="var(--grip)" stroke-width="7" stroke-linecap="round"/><path d="M24 62L4 34l9-7 26 24z" fill="${h}"/><path d="M4 34l9-7-3-4-9 7z" fill="var(--grip)"/><g class="lid">${lid(44, 28, h)}</g><path d="M40 31h40c16 8 26 26 26 48 0 9-4 13-12 13H26c-8 0-12-4-12-13 0-22 10-40 26-48z" fill="${h}"/><path d="M29 52c-5 7-7 15-7 24h8c0-9 2-16 6-22z" fill="rgba(255,255,255,.24)"/>`,
};
/** `lip` is where its steam comes out, in hundredths of the drawing. */
const POTS = [
  { shape: 'pan', hue: '#5b87c7', by: 'codex', name: 'Search page', lip: [50, 40] }, { shape: 'pot', hue: '#d9d3c7', by: 'claude', name: 'Release 0.3', lip: [50, 12] }, { shape: 'tall', hue: '#6f9f7a', by: 'antigravity', name: 'Docs search', lip: [50, 2] },
  { shape: 'pot', hue: '#c9604a', by: 'codex', name: 'Relay retry', lip: [50, 12] }, { shape: 'kettle', hue: '#e8b04a', by: 'claude', name: 'Review #2481', lip: [3, 28] }, { shape: 'pan', hue: '#8a7bb5', by: 'claude', name: 'Settings modal', lip: [50, 40] },
  { shape: 'tall', hue: '#c8a184', by: 'opencode', name: 'Nightly release', lip: [50, 2] }, { shape: 'pot', hue: '#4d8f93', by: 'antigravity', name: 'Price list', lip: [50, 12] }, { shape: 'pan', hue: '#cf7f93', by: 'claude', name: 'Christmas menu', lip: [50, 40] },
];
const KETTLE = 4, WHISTLES = 5.4, WAITS = 9, CALM = 6.5;
const line = (who, text) => `<b>${who}</b> “${text}”`;
const SAYS = {
  you: line('You', 'I’m thinking we cap the retries at 30 seconds.'), voice: line('Voice', 'That fits. Shall I tell Relay retry?'), needs: line('Voice', 'One moment. Review #2481 needs you.'),
  yes: line('Voice', 'Allowed, it’s running the tests. Back to the retries?'), no: line('Voice', 'Then it waits for you. Back to the retries?'),
};

export const html = `<div class="vst" data-s="needs"><div class="vst__b"><p><b>Review #2481</b> wants to run <code>yarn test:e2e</code> on Studio. Should I allow it?</p><div><button type="button" class="go">“Yes, allow it.”</button><button type="button">“Not now.”</button></div></div>
  <canvas aria-hidden="true"></canvas><ul>${POTS.map((p, i) => `<li${i === KETTLE ? ' data-needs' : ''} style="--late:${(i * 0.37) % 1.3}s"><span class="vst__p"><svg viewBox="0 0 ${p.shape === 'pan' ? '140' : '120'} 92" aria-hidden="true">${SHAPES[p.shape](p.hue)}</svg>${mark(p.by)}</span><i class="vst__f"></i><p><b>${p.name}</b><span>${i === KETTLE ? 'Needs you' : 'Working'}</span></p></li>`).join('')}</ul>
  <p class="vst__t ed-reserve"><span aria-live="polite">${SAYS.needs}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.vst'), canvas = el.querySelector('canvas'), pots = [...el.querySelectorAll('li')], status = pots[KETTLE].querySelector('p span'), says = el.querySelector('.vst__t span'), card = el.querySelector('.vst__b'), [yes, no] = card.querySelectorAll('button');
  let phase = '', since = 0, now = 0, lips = [], unit = 1, puffs = [], owed = [], shown = '', sun = '';
  const tell = (key) => { if (shown !== key) { shown = key; says.innerHTML = SAYS[key]; } };
  const go = (next) => { phase = next; since = now; el.dataset.s = next; card.inert = next !== 'needs'; pots[KETTLE].toggleAttribute('data-needs', next === 'needs'); set(status, next === 'needs' ? 'Needs you' : next === 'no' ? 'Waits for you' : next === 'yes' ? 'Runs the tests' : 'Working'); };
  const puff = (i, hard) => { const [x, y] = lips[i]; puffs.push({ x, y, r: (hard ? 3 : 5) * unit, vx: hard ? -(150 + Math.random() * 90) : (Math.random() - 0.5) * 12, vy: hard ? -(110 + Math.random() * 60) : -(20 + Math.random() * 16), age: 0, life: hard ? 1.2 : 2.6, hard, wob: Math.random() * TAU }); };
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w) { sun = getComputedStyle(el).getPropertyValue('--said').trim(); const box = canvas.getBoundingClientRect(); lips = pots.map((li, i) => { const r = li.querySelector('svg').getBoundingClientRect(); return r.width ? [r.left - box.left + (r.width * POTS[i].lip[0]) / 100, r.top - box.top + (r.height * POTS[i].lip[1]) / 100] : null; }); unit = w < 820 ? 0.8 : 1.15; owed = pots.map((_, i) => hash(i)); puffs = []; if (STILL) go('needs'); },
    frame(c, t, dt) {
      now = t; const u = t - since;
      if (!STILL) { if (!phase) go('calm'); else if (phase === 'calm' && u > WHISTLES) go('needs'); else if (phase === 'needs' && u > WAITS) go('yes'); else if ((phase === 'yes' || phase === 'no') && u > CALM) go('calm'); }
      tell(phase === 'calm' ? (u < 2.4 ? 'you' : 'voice') : phase || 'needs');
      const loud = phase === 'needs' ? 1 : 0, rising = phase === 'calm' ? ease((u - 3.4) / 2) : 0;
      lips.forEach((lip, i) => { if (!lip || STILL) return; const hard = i === KETTLE && (loud || rising > 0.5); owed[i] += dt * (i === KETTLE ? 2.6 + rising * 14 + loud * 46 : 2.6); while (owed[i] > 1) { owed[i] -= 1; puff(i, hard); } });
      const grey = isDark() ? '236,232,226' : '150,146,140';
      puffs = puffs.filter((p) => { p.age += dt; const k = p.age / p.life; if (k >= 1) return false; const slow = p.hard ? Math.exp(-dt * 2.2) : 1; p.vx *= slow; p.vy = p.hard ? p.vy * slow - 10 * dt : p.vy; p.x += (p.vx + Math.sin(p.age * 2 + p.wob) * 6) * dt; p.y += p.vy * dt; const r = p.r + (p.hard ? 30 : 17) * unit * k; c.globalAlpha = (p.hard ? 0.17 : 0.12) * (1 - k) * clamp(k * 6); c.fillStyle = `rgb(${grey})`; c.beginPath(); c.arc(p.x, p.y, r, 0, TAU); c.fill(); return true; });
      if (STILL && lips[KETTLE]) for (let i = 0; i < 9; i++) { c.globalAlpha = 0.26 - i * 0.025; c.fillStyle = `rgb(${grey})`; c.beginPath(); c.arc(lips[KETTLE][0] - i * 9 * unit, lips[KETTLE][1] - i * 8 * unit, (4 + i * 2.4) * unit, 0, TAU); c.fill(); }
      // The whistle itself: rings that leave the spout.
      if (loud && lips[KETTLE]) for (let i = 0; i < 4; i++) { const k = STILL ? (i + 1) / 5 : (t * 0.8 + i / 4) % 1; c.globalAlpha = 0.75 * (1 - k); c.strokeStyle = sun; c.lineWidth = 2; c.beginPath(); c.arc(lips[KETTLE][0], lips[KETTLE][1], (18 + k * 120) * unit, Math.PI * 1.05, Math.PI * 1.5); c.stroke(); }
      c.globalAlpha = 1;
    },
  };
  yes.onclick = () => { go('yes'); tell('yes'); if (STILL) scene.redraw(); }; no.onclick = () => { go('no'); tell('no'); if (STILL) scene.redraw(); };
  return run(scene);
}
