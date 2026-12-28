// A whole week across the screen. What runs on a schedule is there from the start; everything else drops in when it happens and sets off
// its run. Switch a trigger off and its runs leave the week.
import { logo } from '../markup.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], daily = (hour, days = 7) => Array.from({ length: days }, (_, d) => [d, hour]);
/** A trigger: its logo or icon, its name, what it sets off, and when that happens this week, as [day, hour]. `known` is on a schedule. */
const TRIGGERS = [
  { icon: 'clock', name: 'Every night at 2:00', does: 'Back up the data', at: daily(2), known: true },
  { icon: 'clock', name: 'Weekdays at 9:00', does: 'Morning report', at: daily(9, 5), known: true },
  { icon: 'branch', logo: 'github', name: 'A pull request opens', does: 'Review it', at: [[0, 11.2], [1, 13.6], [2, 11.4], [3, 16.2], [4, 11], [5, 15]] },
  { logo: 'github', name: 'A check fails', does: 'Find out why', at: [[1, 16.4], [3, 11.3]] },
  { logo: 'sentry', name: 'A new Sentry issue', does: 'Trace the error', at: [[2, 21.2], [6, 18.4]] },
  { logo: 'discord', name: 'A message in Discord', does: 'Answer it', at: [[0, 17], [4, 14], [6, 12.4]] },
  { icon: 'pointer', name: 'A webhook', does: 'File the order', at: [[0, 20.2], [3, 19.4], [5, 11.4]] },
  { icon: 'sessions', name: 'An agent finishes a turn', does: 'Run the tests', at: [[0, 14], [2, 14.2], [4, 19.6]] },
  { icon: 'rocket', name: 'Before a deploy', does: 'Release tests', at: [[1, 19.4], [2, 17.2], [4, 16.8]] },
  { icon: 'pulse', name: 'A health check fails', does: 'Read the logs', at: [[1, 5.6], [5, 6]] },
];
const RUNS = TRIGGERS.flatMap((trigger, i) => trigger.at.map(([day, hour]) => ({ i, day, hour, at: day * 24 + hour })));
const HOURS = 24 * 7, WEEK = 30, END = WEEK + 5, LASTS = 3.4; // hours in the week, seconds it takes to pass, seconds until the next one, hours a run is shown working
const sign = (t, px) => (t.logo ? logo(t.logo) : `<canvas data-dot-icon="${t.icon}" data-size="${px}" aria-hidden="true"></canvas>`);
const total = (on) => RUNS.filter((r) => on.has(r.i)).length;
const sum = (n) => `${n} ${n === 1 ? 'run' : 'runs'} this week.`;

export const html = `<div class="wd"><div class="wd__s"><p><b class="tnum">${sum(RUNS.length)}</b> <span>You started none of them.</span></p><p class="wd__e" aria-hidden="true"><span>${TRIGGERS[2].name}</span> <b>${TRIGGERS[2].does}</b></p></div>
  <div class="wd__g"><ol class="wd__d">${DAYS.map((d) => `<li>${d}</li>`).join('')}</ol><div class="wd__h" aria-hidden="true">${[6, 12, 18].map((h) => `<i style="top:${(h / 24) * 100}%"><span>${h}:00</span></i>`).join('')}</div><i class="wd__t" aria-hidden="true"></i>
    <ul>${RUNS.map((r) => `<li data-s="done" style="--d:${r.day};--h:${(r.hour / 24).toFixed(4)}">${sign(TRIGGERS[r.i], 16)}<span>${TRIGGERS[r.i].does}</span></li>`).join('')}</ul></div>
  <div class="wd__k" role="group" aria-label="What may start a run">${TRIGGERS.map((t) => `<button type="button" aria-pressed="true">${sign(t, 18)}${t.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.wd'), pills = [...el.querySelectorAll('.wd__g ul li')], days = [...el.querySelectorAll('.wd__d li')], buttons = [...el.querySelectorAll('.wd__k button')], line = el.querySelector('.wd__t'), count = el.querySelector('.wd__s b'), rest = el.querySelector('.wd__s span'), [cause, effect] = el.querySelector('.wd__e').children, on = new Set(TRIGGERS.keys());
  const scene = timeline({ el, len: END, still: WEEK * 0.66, frame(t) {
    const hour = clamp(t / WEEK) * HOURS, today = Math.min(6, Math.floor(hour / 24)), over = t >= WEEK, leaving = STILL ? 0 : ease((t - END + 0.6) / 0.5);
    days.forEach((d, i) => { d.toggleAttribute('data-on', i === today && !over); d.toggleAttribute('data-past', i < today || over); });
    line.style.setProperty('--d', today); line.style.top = `${((hour % 24) / 24) * 100}%`; line.style.opacity = over ? 0 : 1;
    let begun = 0, latest = null;
    pills.forEach((pill, i) => {
      const r = RUNS[i], known = TRIGGERS[r.i].known, since = hour - r.at, own = on.has(r.i), land = clamp((since + 2.6) / 2.6), state = since > LASTS ? 'done' : since >= 0 ? 'run' : known ? 'next' : 'fall'; if (own && since >= 0) { begun++; if (!latest || r.at > latest.at) latest = r; }
      if (pill.dataset.s !== state) pill.dataset.s = state; pill.toggleAttribute('data-off', !own);
      pill.style.setProperty('--k', since < 0 ? 0 : clamp(since / LASTS).toFixed(3)); pill.style.setProperty('--o', (known ? 1 : ease(land * 2)) * (1 - leaving));
      // An event comes down from above the week and stops where it happened.
      pill.style.setProperty('--y', known || land >= 1 ? '0px' : `${(-(1 - land * land) * 340).toFixed(1)}px`);
    });
    // Where a day is too narrow for words, one line above the week says what happened last and what it set off.
    if (latest) { set(cause, TRIGGERS[latest.i].name); set(effect, TRIGGERS[latest.i].does); }
    set(count, over || STILL ? sum(total(on)) : sum(begun)); set(rest, on.size ? 'You started none of them.' : 'Switch something on.');
  } });
  buttons.forEach((b, i) => { b.onclick = () => { if (on.has(i)) on.delete(i); else on.add(i); b.setAttribute('aria-pressed', String(on.has(i))); scene.redraw(); }; });
}
