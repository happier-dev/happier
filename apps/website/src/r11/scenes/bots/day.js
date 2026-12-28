// One day, midnight to midnight, as 24 steps in the colours of their hours. The section takes the colour of the hour it is, and the
// Bot sleeps, hops along and wakes for what needs it. Drag through the day, or press one of its moments.
import { STILL, clamp, hash, lerp, set, timeline } from '../scene.js';

const HOURS = ['#0e1230', '#0c102a', '#0e1230', '#131739', '#1e2149', '#3b2c5e', '#f3a88c', '#f8c6a0', '#fbdfb6', '#e9ebd4', '#d2e7ec', '#c0e1f5', '#b4dcf8', '#bbdff6', '#cde4ec', '#e7e3ca', '#f7d8a0', '#f8bf7b', '#f29d69', '#e27c62', '#6a2f5c', '#3a2355', '#1f1b46', '#131638'];
const night = (hour) => hour < 6 || hour >= 20;
/** `at` is the second it begins; the hour stands still for `stay` seconds. */
const MOMENTS = [
  { at: 0, hour: 0, stay: 0.6, name: 'Asleep', says: 'Asleep.', does: 'There’s nothing to do, so it does nothing.' },
  { at: 4.4, hour: 7, stay: 4, name: 'Schedule', says: 'The schedule wakes it.', does: 'It runs the morning check: 9 of 9 pass. No news is good news.' },
  { at: 10, hour: 10.7, stay: 4.4, name: 'Pull request', says: 'A test fails on #212.', does: 'It finds the cause, pushes the fix and replies. CI is green again.' },
  { at: 16, hour: 14.09, stay: 4.4, name: 'Message', says: 'Priya writes “cut rc.3” in Slack.', does: 'It builds the release and answers in the same thread.' },
  { at: 21.4, hour: 16, stay: 7, name: 'Asks you', says: 'Send rc.3 to the 38 testers?', does: 'You kept this step for yourself, so it stops here.', yes: 'Sent, because you said so.', no: 'Nothing goes out. It asks again when you like.' },
  { at: 31, hour: 22, stay: 3, name: 'Asleep again', says: 'It notes what it learned and sleeps.', does: 'Four things done. One question asked.' },
];
const LENGTH = 36.5, SETTLED = 2, ASK = 4;
const clock = (hour) => { const m = Math.floor(hour * 60 + 0.01) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const place = (hour) => `${(((Math.floor(hour) + 0.5) / 24) * 100).toFixed(2)}%`;

export const html = `<div class="dy"><p class="dy__n tnum" aria-hidden="true">${clock(MOMENTS[SETTLED].hour)}</p>
  <div class="dy__t">${MOMENTS.map((m, i) => `<div${i === SETTLED ? ' data-on' : ''}><p class="dy__s">${m.says}</p><p class="dy__d"><span>${m.does}</span>${m.yes ? `<span>${m.yes}</span><span>${m.no}</span>` : ''}</p>${m.yes ? '<p class="dy__a"><button type="button">Send it</button><button type="button">Not yet</button></p>' : ''}</div>`).join('')}</div>
  <div class="dy__h"><canvas aria-hidden="true"></canvas><input type="range" min="0" max="23.9" step="0.1" value="${MOMENTS[SETTLED].hour}" aria-label="Hour of the day">
  <div class="dy__k" role="group" aria-label="What happens in a day">${MOMENTS.slice(1).map((m) => `<button type="button" style="--x:${place(m.hour)}"${night(m.hour) ? ' data-night' : ''}><b class="tnum">${clock(m.hour)}</b><span>${m.name}</span></button>`).join('')}</div></div></div>`;

const hourAt = (t) => { let i = MOMENTS.findLastIndex((m) => t >= m.at); i = Math.max(0, i); const a = MOMENTS[i], b = MOMENTS[i + 1], end = b ? b.at : LENGTH, to = b ? b.hour : 24; return [i, lerp(a.hour, to, clamp((t - a.at - a.stay) / (end - a.at - a.stay)))]; };
const timeFor = (hour) => { let i = Math.max(0, MOMENTS.findLastIndex((m) => hour >= m.hour)); const a = MOMENTS[i], b = MOMENTS[i + 1], end = b ? b.at : LENGTH, to = b ? b.hour : 24; return a.at + a.stay + ((hour - a.hour) / (to - a.hour)) * (end - a.at - a.stay) * 0.999; };

export function mount(host) {
  const el = host.querySelector('.dy'), face = el.querySelector('.dy__n'), says = [...el.querySelectorAll('.dy__t > div')], range = el.querySelector('input'), keys = [...el.querySelectorAll('.dy__k button')], [yes, no] = el.querySelectorAll('.dy__a button');
  let shownHour = -1, shownMoment = -1, last = -1, hopped = -9, hold = 0, said = '', saidAt = 0;
  import('./pixels.js').then(({ bot, hop, letters, snore, stage }) => {
    let scene; const me = stage(el.querySelector('canvas'), (w) => (w < 820 ? 2 : w < 1700 ? 3 : 3.5), () => scene?.redraw());
    /** Stars, a moon and some clouds behind the hours: the sun is the section's own colour. */
    const sky = (hour, now) => {
      const dark = clamp(hour < 12 ? (6.5 - hour) / 1.5 : (hour - 19) / 1.5), c = me.c; if (dark > 0) for (let i = 0; i < me.W / 9; i++) { c.globalAlpha = dark * (0.35 + 0.35 * Math.sin(now * (0.6 + hash(i, 4)) + i)); me.box(hash(i, 1) * me.W, hash(i, 2) * me.H * 0.62, 1, 1, '#ffffff'); }
      const high = ((hour + 5) % 24) / 11; if (high < 1) { c.globalAlpha = 1; const x = me.W * (0.06 + 0.88 * high), y = me.H * (0.4 - 0.3 * Math.sin(high * Math.PI)); disc(x, y, 6, '#f3efe2'); disc(x + 3, y - 1, 5, HOURS[Math.min(23, Math.floor(hour))]); }
      const day = clamp(Math.min(hour - 6, 20 - hour) / 2); if (day > 0) for (let i = 0; i < 6; i++) { const x = ((hash(i, 7) + now * 0.004 * (1 + hash(i, 8))) % 1.2 - 0.1) * me.W, y = me.H * (0.06 + hash(i, 9) * 0.26); c.globalAlpha = day * 0.6; me.box(x, y, 18, 3, '#ffffff'); me.box(x + 4, y - 2, 9, 2, '#ffffff'); } c.globalAlpha = 1;
    };
    const disc = (x, y, r, fill) => { for (let j = -r; j <= r; j++) { const half = Math.round(Math.sqrt(r * r - j * j)); me.box(x - half, y + j, half * 2 + 1, 1, fill); } };
    const rise = (hour) => me.H * (0.26 + 0.36 * Math.max(0, Math.sin(((hour - 4.5) / 17) * Math.PI)) ** 1.1);
    scene = timeline({ el, len: LENGTH, still: MOMENTS[SETTLED].at + 1, frame(t, dt) {
      if (hold > 0) { hold -= dt; scene.t = t = Math.max(0, t - dt); }
      const [i, hour] = hourAt(t), step = Math.min(23, Math.floor(hour)), awake = i > 0 && i < 5;
      if (i !== shownMoment) { shownMoment = i; says.forEach((s, n) => { s.toggleAttribute('data-on', n === i); s.inert = n !== i; }); keys.forEach((k, n) => k.toggleAttribute('data-on', n === i - 1)); if (i < ASK) { said = ''; delete el.dataset.said; } }
      if (step !== shownHour) { shownHour = step; host.style.setProperty('--sky', HOURS[step]); host.toggleAttribute('data-night', night(step)); }
      set(face, clock(hour)); if (document.activeElement !== range) range.value = hour.toFixed(1);
      if (!me.W) return; me.clear(); const w = me.W / 24, now = performance.now() / 1000; if (step !== last) { if (last >= 0) hopped = now; last = step; }
      sky(hour, now);
      for (let h = 0; h < 24; h++) { const x = Math.round(h * w), top = Math.round(me.H - rise(h)), wide = Math.round((h + 1) * w) - x; me.box(x, top, wide, me.H - top, HOURS[h]); me.box(x, top, wide, 1, night(h) ? 'rgba(255,255,255,.2)' : 'rgba(255,255,255,.75)'); if (h === step) me.box(x, top, wide, me.H - top, night(h) ? 'rgba(255,255,255,.16)' : 'rgba(255,255,255,.5)'); }
      const from = Math.max(0, Math.min(1, (now - hopped) / 0.34)), x = clamp((lerp(step - (from < 1 && !STILL ? 1 : 0), step, STILL ? 1 : from) + 0.5) * w, 17, me.W - 17), y = me.H - rise(step), since = t - MOMENTS[i].at;
      const cheer = said === 'yes' && t - saidAt < 1.9 && i === ASK, jump = STILL ? hop(-1) : since < 0.6 && i > 0 && i < 5 ? hop(since, 12) : hop(now - hopped, 4), mood = !awake ? 'failed' : cheer ? 'done' : i === ASK && !said ? 'needsYou' : since < 0.7 ? 'needsYou' : since < 3 ? 'working' : 'quiet';
      bot(me.c, 'scout', { x, y, mood, t: cheer ? (t - saidAt) * 1000 : t * 1000, yaw: awake && since > 3 ? 0.4 : 0, ...jump, squash: awake ? jump.squash : 0.8 + 0.04 * Math.sin(now * 1.6) });
      if (!awake) snore(me, x + 10, y - 26, now, '#ffffff');
      if (awake && since < 0.9 && !STILL) letters(me, '!', x - 1, y - 48, night(step) ? '#ffffff' : '#241a12', 2);
    } });
    const go = (t) => { said = ''; delete el.dataset.said; scene.t = t; hold = 0; scene.redraw(); };
    keys.forEach((key, n) => { key.onclick = () => go(MOMENTS[n + 1].at + (STILL ? 1 : 0)); });
    range.oninput = () => { hold = 5; scene.t = timeFor(+range.value); scene.redraw(); };
    const answer = (how) => { said = how; el.dataset.said = how; saidAt = scene.t = Math.max(scene.t, MOMENTS[ASK].at + 1); hold = how === 'yes' ? 0 : 2; scene.redraw(); }; yes.onclick = () => answer('yes'); no.onclick = () => answer('no');
  });
}
