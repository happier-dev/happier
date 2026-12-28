// On the left a month: every Bot hops to its next day by itself and leaves a tick; a paused one sleeps, and what it missed stays missed.
// On the right a ladder beside one pull request: you choose the rung, and when its checks fail the Bot climbs that far and no further.
import { mark } from '../markup.js';
import { STILL, clamp, ease, isDark, lerp, set, timeline } from '../scene.js';

const DAYS = 30, DAY = 0.85, START = 0.8, LENGTH = START + DAYS * DAY + 4;
const every = (first, step) => Array.from({ length: Math.ceil((DAYS - first + 1) / step) }, (_, i) => first + i * step);
/** The month begins on a Monday. `dx` keeps two Bots on one day apart. */
const RUNS = [
  { who: 'quill', name: 'Quill', when: 'Weekdays at 9:15', kind: 'cron schedule', days: every(1, 1).filter((d) => (d - 1) % 7 < 5), dx: -11 },
  { who: 'fern', name: 'Fern', when: 'Mondays at 9:00', kind: 'cron schedule', days: every(1, 7), dx: 11 },
  { who: 'atlas', name: 'Atlas', when: 'Every three days', kind: 'interval', days: every(3, 3), dx: 11 },
  { who: 'scout', name: 'Scout', when: 'Once at 14:00, on the 17th', kind: 'one-time follow-up', days: [17], dx: 6 },
];
const TICK = { quill: '#4fcfca', fern: '#a2d47c', atlas: '#9aa4ff', scout: '#ff9a52' };
/** How far a Bot may go with a pull request it watches. The demo "Five ways to wake a Bot" uses the same four. */
export const PR_MODES = {
  notify: { label: 'Notify', desc: 'You’re notified; the agent isn’t woken.', work: ['Agent not woken', 'You decide what happens next'], land: ['Notification on your phone', '#212 · CI failed on test:e2e'], hold: false },
  analyse: { label: 'Analyse', desc: 'The agent investigates and reports in the session, read-only.', work: ['Investigates the failure, read-only', 'Reads the logs and the diff of #212'], land: ['Report in Scout’s session', 'Flaky retry in checkout.spec.ts, with a proposed fix'], hold: false },
  address: { label: 'Address', desc: 'The agent fixes; you approve pushes and replies.', work: ['Fixes the test, then waits for you', 'Ask first: push to the branch of #212'], land: ['Needs you', 'Push the fix and reply on #212?'], hold: true },
  autoFix: { label: 'Auto-fix', desc: 'The agent fixes, pushes the PR’s branch and replies. Design questions still come to you.', work: ['Fixes, pushes and replies', 'Fix attempt 1 of 3 on #212'], land: ['CI green on #212', 'A reply on the PR explains the fix'], hold: false },
};
const RUNGS = ['autoFix', 'address', 'analyse', 'notify'], CHOSEN = 1; // from the top
const FAILS = ['CI failed on #212', 'Scout climbs as far as you let it.'];
const total = RUNS.reduce((n, r) => n + r.days.length, 0);
const SAYS = { run: (n) => `${n} ${n === 1 ? 'run' : 'runs'} so far. Nobody had to remember one.`, skip: (n) => `${n} skipped while paused. ${n === 1 ? 'It never runs' : 'They never run'} later.`, wait: () => 'Paused. Work that is running still finishes.' };

export const html = (points) => `<article class="mo" id="proactive"><div class="mo__l"><ol class="mo__w" aria-hidden="true">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<li>${d}</li>`).join('')}</ol>
  <div class="mo__g"><ol aria-hidden="true">${every(1, 1).map((d) => `<li>${d}</li>`).join('')}</ol><canvas aria-hidden="true"></canvas><div class="mo__a"><p class="mo__s" role="status">${SAYS.run(total)}</p><button type="button" class="mo__all" aria-pressed="false"><span>Pause all</span><span>Wake all</span></button></div></div>
  <div class="mo__k" role="group" aria-label="Pause one Bot">${RUNS.map((r) => `<button type="button" aria-pressed="false" style="--k:${TICK[r.who]}"><b>${r.name}</b><span>${r.when}</span><small>${r.kind}</small></button>`).join('')}</div></div>
  <div class="mo__r"><p class="mo__t">${mark('github')}<span><b>Pull request #212</b><span><span>${PR_MODES[RUNGS[CHOSEN]].land.join('. ')}</span></span></span></p>
  <div class="mo__d"><div class="mo__b"><canvas aria-hidden="true"></canvas></div><div role="group" aria-label="How far may Scout go?">${RUNGS.map((id, i) => `<button type="button" aria-pressed="${i === CHOSEN}"><b>${PR_MODES[id].label}</b><span>${PR_MODES[id].desc}</span></button>`).join('')}</div></div></div>
  <ul class="ed-spot__pts mo__pts">${points.map((p) => `<li>${p}</li>`).join('')}</ul></article>`;

export function mount(host) {
  const el = host.querySelector('.mo'), grid = el.querySelector('.mo__g'), tiles = [...grid.querySelectorAll('li')], keys = [...el.querySelectorAll('.mo__k button')], all = el.querySelector('.mo__all'), says = el.querySelector('.mo__s');
  const rungs = [...el.querySelectorAll('.mo__d button')], ladder = el.querySelector('.mo__d canvas'), pr = el.querySelector('.mo__t > span > span > span');
  const off = RUNS.map(() => false); let past = RUNS.map(() => ({})), day = -1, chosen = CHOSEN, began = 0, clock = 0;
  import('./pixels.js').then(({ bot, hop, snore, stage }) => {
    let scene; const redraw = () => scene?.redraw(), cell = () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), me = stage(grid.querySelector('canvas'), cell, redraw), up = stage(ladder, cell, redraw);
    const where = (d) => { const tile = tiles[d - 1]; return [(tile.offsetLeft + tile.offsetWidth / 2) / me.cell, (tile.offsetTop + tile.offsetHeight - 5) / me.cell]; };
    scene = timeline({ el, len: LENGTH, still: START + 18.4 * DAY, frame(t, dt) {
      const now = clamp((t - START) / DAY, 0, DAYS), current = Math.min(DAYS, Math.floor(now) + 1); clock += dt;
      if (current < day) past = RUNS.map(() => ({}));
      if (current !== day) { day = current; tiles.forEach((tile, i) => { tile.toggleAttribute('data-on', i === day - 1); tile.toggleAttribute('data-past', i < day - 1); }); }
      RUNS.forEach((r, i) => r.days.forEach((d) => { if (now >= d - 0.6 && !past[i][d]) past[i][d] = off[i] ? 'skip' : 'done'; }));
      const count = (how) => past.reduce((n, p) => n + Object.values(p).filter((v) => v === how).length, 0), missed = count('skip'); set(says, off.some(Boolean) ? (missed ? SAYS.skip(missed) : SAYS.wait()) : SAYS.run(count('done')));
      if (me.W) { me.clear(); drawMonth(now); }
      if (up.W) { up.clear(); climb(); }
    } });
    function drawMonth(now) {
      RUNS.forEach((r, i) => r.days.forEach((d) => { // the marks: a ring is planned, a square is done, a line was skipped
        const [x, y] = where(d), l = Math.round(x + r.dx * (me.cell < 2 ? 0.7 : 1)) - 2, o = Math.round(y) + 1, state = past[i][d]; if (state === 'done') me.box(l - 3, o - 1, 10, 3, TICK[r.who]); else if (state === 'skip') me.box(l - 3, o, 10, 1, '#8b837a'); else { me.c.globalAlpha = 0.45; me.box(l, o - 1, 3, 3, TICK[r.who]); me.c.globalAlpha = 1; }
      }));
      RUNS.forEach((r, i) => {
        const ran = r.days.filter((d) => past[i][d] === 'done'), last = ran.at(-1) ?? r.days[0], before = ran.at(-2), fresh = !ran.length; // until its first day a Bot waits there, half visible
        const k = STILL || fresh ? 1 : clamp((now - last + 0.6) / 0.6), [x1, y1] = where(last), [x0, y0] = before ? where(before) : [x1, y1], since = (now - last) * DAY, s = ease(k), dx = r.dx * (me.cell < 2 ? 0.7 : 1);
        const x = lerp(x0, x1, s) + dx, y = lerp(y0, y1, s);
        bot(me.c, r.who, { x, y, alpha: fresh ? 0.4 : before ? 1 : clamp(k + 0.4), mood: off[i] ? 'failed' : fresh ? 'quiet' : k < 1 ? 'working' : since < 0.7 ? 'needsYou' : 'quiet', t: clock * 1000, yaw: k < 1 ? 0.4 * Math.sign(x1 - x0) : 0, lift: Math.sin(k * Math.PI) * (before ? 9 : 0), squash: off[i] ? 0.86 : 1 });
        if (off[i]) snore(me, x + 8, y - 20, clock, '#a79f94');
      });
    }
    function climb() {
      const mode = PR_MODES[RUNGS[chosen]], t = STILL ? 9 : clock - began, height = up.H / rungs.length, steps = rungs.length - chosen, goal = up.H - (steps - 1) * height, turn = 1.1 + steps * 0.75;
      if (!STILL && t > turn + 6.5) began = clock;
      const k = clamp((t - 1.1) / (steps * 0.75)), y = t < 1.1 ? up.H + 40 * (1 - clamp(t / 0.35)) : lerp(up.H, goal, ease(k)), reached = Math.min(steps, Math.floor(k * steps + 0.01)), done = k >= 1, since = t - turn, x = up.W / 2;
      const rail = isDark() ? '#4a433c' : '#d5c9b8'; for (const side of [-15, 14]) up.box(x + side, 0, 2, up.H, rail); for (let r = up.H - 5; r > 0; r -= 9) up.box(x - 14, r, 28, 1, rail);
      const top = Math.round(up.H - steps * height) + 2; if (steps < rungs.length) for (let i = -18; i < 18; i += 6) up.box(x + i, top, 4, 2, i % 12 ? '#ffd9a8' : '#ff8a5c'); // as far as you let it
      rungs.forEach((r, i) => { const n = rungs.length - i; r.toggleAttribute('data-lit', n <= reached || (done && n <= steps)); });
      set(pr, done ? mode.land.join('. ') : FAILS.join('. ')); pr.parentElement.parentElement.toggleAttribute('data-red', !done); pr.parentElement.parentElement.toggleAttribute('data-hold', done && mode.hold);
      const climbs = t > 1.1 && !done; bot(up.c, 'scout', { x, y: y - 6, mood: !done ? (climbs ? 'working' : 'needsYou') : mode.hold ? 'needsYou' : since < 1.9 ? 'done' : 'quiet', t: done ? since * 1000 : t * 2000, ...(STILL ? {} : done ? hop(since, 6) : climbs ? { lift: Math.abs(Math.sin(t * 9)) * 2 } : {}) });
    }
    const pause = (i, value) => { off[i] = value; keys[i].setAttribute('aria-pressed', String(value)); const every = off.every(Boolean); all.setAttribute('aria-pressed', String(every)); };
    keys.forEach((key, i) => { key.onclick = () => { pause(i, !off[i]); scene.redraw(); }; }); all.onclick = () => { const to = !off.every(Boolean); RUNS.forEach((_, i) => pause(i, to)); scene.redraw(); };
    rungs.forEach((rung, i) => { rung.onclick = () => { chosen = i; began = clock; rungs.forEach((r, n) => r.setAttribute('aria-pressed', String(n === i))); scene.redraw(); }; });
    scene.redraw();
  });
}
