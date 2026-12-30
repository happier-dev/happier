// A month as an advent calendar. Every day a door opens by itself, and behind it is the Bot that works that day. Days without work stay
// shut, and so do the days a Bot was paused: they never open later. Pause one Bot, or all of them.
import { facts } from '../markup.js';
import { STILL, clamp, hash, timeline } from '../scene.js';

const DAYS = 30, DAY = 0.95, START = 0.3, LENGTH = START + DAYS * DAY + 6;
const every = (first, step) => Array.from({ length: Math.ceil((DAYS - first + 1) / step) }, (_, i) => first + i * step);
/** The month begins on a Monday. When two work on one day, the first in this list opens the door. */
const RUNS = [
  { who: 'scout', name: 'Scout', does: 'follows up on the release, once, at 14:00', days: [17], back: '#ffd9a8' },
  { who: 'fern', name: 'Fern', does: 'updates the dependencies at 9:00', days: every(1, 7), back: '#dff0c4' },
  { who: 'atlas', name: 'Atlas', does: 'checks every Machine', days: every(3, 3), back: '#d5d8ff' },
  { who: 'quill', name: 'Quill', does: 'writes the standup at 9:15', days: every(1, 1).filter((d) => (d - 1) % 7 < 5), back: '#c9f0ee' },
];
const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], SETTLED = 17;
const on = (d) => RUNS.filter((r) => r.days.includes(d)), told = (d, list) => `<b>${WEEK[(d - 1) % 7]} the ${d}${[, 'st', 'nd', 'rd'][d % 10 > 3 || (d > 10 && d < 14) ? 0 : d % 10] || 'th'}.</b> ${list.map((r) => `${r.name} ${r.does}`).join('. ')}.`;

export const html = `<article class="ad" id="proactive"><div class="ad__g"><canvas aria-hidden="true"></canvas><ol aria-hidden="true">${every(1, 1).map((d) => `<li style="--v:${Math.floor(hash(d, 3) * 3)}"${d <= SETTLED && on(d).length ? ' data-open' : ''}><span>${d}</span></li>`).join('')}</ol></div>
  <p class="ad__s">${told(SETTLED, on(SETTLED))}</p>
  <div class="ad__k" role="group" aria-label="Pause a Bot">${[...RUNS].reverse().map((r) => `<button type="button" aria-pressed="false" data-who="${r.who}" style="--k:${r.back}">${r.name}</button>`).join('')}<button type="button" aria-pressed="false" class="ad__all"><span>Pause all</span><span>Wake all</span></button></div>
  ${facts([['Cron schedules', 'Quill on weekdays at 9:15, Fern on Mondays at 9:00.'], ['Intervals', 'Atlas, every three days.'], ['One-time follow-ups', 'Scout, “Once at 14:00” on the 17th.'], ['Pause one Bot or all of them anytime', 'Running work finishes, and runs skipped during a pause never pile up.']])}</article>`;

export function mount(host) {
  const el = host.querySelector('.ad'), grid = el.querySelector('.ad__g'), doors = [...grid.querySelectorAll('li')], says = el.querySelector('.ad__s'), keys = [...el.querySelectorAll('.ad__k [data-who]')], all = el.querySelector('.ad__all');
  const off = {}; let fate = {}, day = -1, said = '';
  import('./pixels.js').then(({ bot, hop, rehearse, spot, stage }) => {
    let scene, at = []; const place = () => { at = doors.map((d) => spot(grid, me, d)); }, me = stage(grid.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } });
    const say = (text) => { if (said !== text) { said = text; says.innerHTML = text; } };
    scene = timeline({ el: grid, len: LENGTH, still: START + (SETTLED - 0.4) * DAY, frame(t) {
      const now = clamp((t - START) / DAY, 0, DAYS), today = Math.min(DAYS, Math.ceil(now)); if (today < day) fate = {};
      for (let d = 1; d <= today; d++) if (!fate[d]) fate[d] = on(d).filter((r) => !off[r.who]).map((r) => r.who).concat(on(d).some((r) => off[r.who]) ? ['skip'] : []);
      const ran = Object.values(fate).flat(), skipped = ran.filter((w) => w === 'skip').length;
      if (today !== day) { day = today; doors.forEach((door, i) => { const f = fate[i + 1] || []; door.toggleAttribute('data-open', !!f.length && f[0] !== 'skip'); door.toggleAttribute('data-skip', f[0] === 'skip'); door.toggleAttribute('data-today', i + 1 === today); }); }
      const here = fate[today] || [], awake = on(today).filter((r) => here.includes(r.who));
      say(now >= DAYS ? `<b>${ran.length - skipped} runs in a month.</b> ${skipped ? `${skipped} were skipped while paused, and never run later.` : 'Nobody had to remember one.'}` : !today ? '<b>The first of the month.</b> Nothing to remember.' : awake.length ? told(today, awake) : here[0] === 'skip' ? `<b>${WEEK[(today - 1) % 7]}. Paused.</b> This run is skipped, and it never runs later.` : `<b>${WEEK[(today - 1) % 7]}.</b> Nothing planned, so nobody wakes up.`);
      if (!me.W || !at.length) return; me.clear(); const c = me.c;
      at.forEach((p, i) => {
        const d = i + 1, who = (fate[d] || [])[0], w = p.r - p.l, h = p.y - p.top, age = t - START - i * DAY; if (!who || who === 'skip') return;
        const r = RUNS.find((x) => x.who === who); me.box(p.l, p.top, w, h, r.back); me.box(p.l, p.top, w, 2, 'rgba(0,0,0,.14)'); me.box(p.l, p.y - 5, w, 5, 'rgba(0,0,0,.12)');
        c.save(); c.beginPath(); c.rect(p.l, p.top, w, h); c.clip(); const fresh = d === today && now < DAYS; bot(c, who, { x: p.x, y: p.y - 3, mood: fresh ? (age < 0.3 ? 'needsYou' : 'done') : 'quiet', t: Math.max(0, age - 0.3) * 1400, yaw: fresh ? 0 : clamp((at[today - 1].x - p.x) / 90, -0.4, 0.4), ...(STILL || !fresh ? {} : hop(age - 0.2, 7)) }); c.restore();
      });
    } });
    place(); const paint = () => { keys.forEach((k) => k.setAttribute('aria-pressed', String(!!off[k.dataset.who]))); all.setAttribute('aria-pressed', String(keys.every((k) => off[k.dataset.who]))); scene.redraw(); };
    keys.forEach((k) => { k.onclick = () => { off[k.dataset.who] = !off[k.dataset.who]; paint(); }; }); all.onclick = () => { const to = !keys.every((k) => off[k.dataset.who]); keys.forEach((k) => { off[k.dataset.who] = to; }); paint(); };
    if (!STILL) rehearse(RUNS.flatMap((r) => [-0.4, 0, 0.4].map((yaw) => [r.who, 'quiet', yaw, 0]))); scene.redraw();
  });
}
