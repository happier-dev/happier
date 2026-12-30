// Plates spinning on sticks, from one edge of the screen to the other. Every plate is a worker with its own part of the goal, and the Bot
// runs along and keeps all of them turning. One wobbles because it needs a decision: only you can steady that one.
import { facts, mark } from '../markup.js';
import { STILL, clamp, hash, timeline } from '../scene.js';

/** The workers on one release. `asks` wobbles until somebody answers; `less` leaves the row on smaller screens. */
const WORK = [
  { by: 'claude', name: 'Release notes', hue: '#ffb3a0' }, { by: 'codex', name: 'Store screenshots', hue: '#ffd36b' }, { by: 'antigravity', name: 'Translations', hue: '#a8dba0', less: 1 }, { by: 'claude', name: 'Smoke test on iPhone 15', hue: '#8fd0ee' },
  { by: 'codex', name: 'Smoke test on Pixel 8', hue: '#e39bf5', asks: true }, { by: 'opencode', name: 'App Store review', hue: '#ffd9a8' }, { by: 'claude', name: 'Known problems', hue: '#8fd0ee', less: 1 }, { by: 'antigravity', name: 'Version numbers', hue: '#ffb3a0' }, { by: 'codex', name: 'Help pages', hue: '#a8dba0', less: 1 },
];
const ASKS = WORK.findIndex((w) => w.asks), SAYS = { ask: '<b>Clear the app’s data on the Pixel 8?</b> The smoke test needs a fresh install.', yes: '<b>Allowed, once.</b> The smoke test goes on.', no: '<b>Denied.</b> It works out another way.' };

export const html = `<article class="pl" id="workers-more"><div class="pl__a"><canvas aria-hidden="true"></canvas><ul>${WORK.map((w) => `<li${w.less ? ' data-less' : ''}>${mark(w.by)}<span>${w.name}</span></li>`).join('')}</ul>
  <div class="pl__q"><p aria-live="polite">${SAYS.ask}</p><div><button type="button" class="go">Allow once</button><button type="button">Deny</button></div></div></div>
  ${facts([['One goal, split up', 'Parallel worker sessions run on any installed agent or connected Machine.'], ['Sessions you already have', 'Attach them to the Bot’s Work tab with “Report to…”'], ['Answers in one place', 'Permissions and questions come batched in Needs you, with Allow once or Deny.']])}</article>`;

export function mount(host) {
  const el = host.querySelector('.pl'), area = el.querySelector('.pl__a'), items = [...area.querySelectorAll('li')], card = el.querySelector('.pl__q'), text = card.querySelector('p'), [yes, no] = card.querySelectorAll('button');
  let asked = 0, told = '', steady = -99, x = -1, goal = 0, stay = 0, spins = WORK.map((_, i) => 0.5 + hash(i, 2) * 0.5), at = [];
  import('./pixels.js').then(({ bot, letters, rehearse, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } }), c = me.c;
    const place = () => { at = items.map((li, i) => ({ i, on: li.offsetWidth > 0, ...spot(area, me, li) })).filter((p) => p.on); };
    const high = (i) => (i === ASKS ? 72 : 74 + hash(i, 4) * 26);
    /** One plate on its stick: the rim is an ellipse that tilts round as it turns. */
    function plate(p, t, need) {
      const { i, x: px, top: y } = p, w = WORK[i], tall = high(i), bad = need ? 1 : clamp((0.42 - spins[i]) / 0.42), a = t * (need ? 7 : 5 + spins[i] * 5) + i * 2, lean = (need ? 0.42 : 0.06 + bad * 0.25) * Math.sin(a), bend = need ? Math.sin(a) * 4 : Math.sin(a) * bad * 2, up = y - 6 - tall, X = px + bend;
      for (let j = 0; j < tall; j++) me.box(px + bend * (j / tall) ** 2, y - 7 - j, 2, 1, j % 9 ? '#c98d57' : '#a86f40'); me.box(px - 6, y - 6, 14, 3, '#a86f40');
      for (let j = -19; j <= 19; j++) { const half = Math.max(1, Math.round(Math.sqrt(1 - (j / 19.5) ** 2) * 4)), v = up - lean * j; me.box(X + 1 + j, v - half, 1, half * 2, Math.abs(j) > 16 ? '#ffffff' : w.hue); me.box(X + 1 + j, v + half, 1, 2, 'rgba(0,0,0,.35)'); } const dot = Math.cos(a * 1.3) * 12; me.box(X + dot, up - lean * dot - 1 + Math.sin(a * 1.3) * 2, 3, 2, 'rgba(0,0,0,.4)');
      if (need) { const by = up - 24 + Math.round(Math.sin(t * 6)); me.box(X - 6, by, 14, 12, '#ffd36b'); me.box(X, by + 12, 3, 2, '#ffd36b'); letters(me, '?', X, by + 3, '#3a2408'); }
    }
    place(); scene = timeline({ el: area, still: 3, frame(t, dt) {
      if (!me.W || !at.length) return; me.clear(); const need = !told && t > 1, floor = at[0].top - 4;
      me.box(0, floor, me.W, 5, '#c98d57'); me.box(0, floor, me.W, 1, '#ecc08c'); me.box(0, floor + 5, me.W, 2, '#8a5a35');
      const who = at.find((p) => p.i === ASKS); at.forEach((p) => { if (!STILL) spins[p.i] = p.i === ASKS && need ? 0.3 : Math.max(0.05, spins[p.i] - dt * (0.05 + hash(p.i, 8) * 0.03)); if (p.i === ASKS && t - steady < 0.8) spins[p.i] = 1; plate(p, t, need && p.i === ASKS); });
      // The Bot goes to whoever turns slowest. It never touches the one that waits for you.
      const free = at.filter((p) => p.i !== ASKS || told), target = free[goal % free.length]; if (x < 0) x = target.x - 22; const to = target.x - (x < target.x ? 20 : -20), run = Math.abs(to - x) > 1.5 && !STILL;
      if (run) { x += Math.sign(to - x) * Math.min(Math.abs(to - x), 120 * dt); stay = 0; } else { stay += dt; if (!STILL) spins[target.i] = Math.min(1, spins[target.i] + dt * 1.6); if (stay > 0.75) { const slow = [...free].sort((a, b) => spins[a.i] - spins[b.i])[0]; goal = free.indexOf(slow); } }
      bot(c, 'scout', { x, y: floor + 3, mood: told === 'yes' && t - steady < 1.9 ? 'done' : 'working', t: told && t - steady < 1.9 ? (t - steady) * 1000 : t * 2200, yaw: clamp((target.x - x) / 30, -0.4, 0.4), lift: run ? Math.abs(Math.sin(t * 15)) * 4 : stay < 0.75 ? Math.abs(Math.sin(t * 9)) * 2 : 0 });
      if (who) { const mid = who.x * me.cell, wide = card.offsetWidth / 2 + 12; card.style.left = `${clamp(mid, wide, area.clientWidth - wide).toFixed(0)}px`; }
      card.toggleAttribute('data-on', t > 1 && (!told || t - steady < 4)); if (!STILL && told && t - steady > 10) { told = ''; asked = t; text.innerHTML = SAYS.ask; card.removeAttribute('data-said'); } if (!STILL && !told && t - asked > 11) answer('yes');
    } });
    const answer = (how) => { told = how; steady = scene.t; text.innerHTML = SAYS[how]; card.dataset.said = how; scene.redraw(); }; yes.onclick = () => answer('yes'); no.onclick = () => answer('no');
    if (!STILL) rehearse([-0.4, 0, 0.4].flatMap((yaw) => [['scout', 'working', yaw, 0], ['scout', 'working', yaw, 450]])); scene.redraw();
  });
}
