// The gate of a festival. Whoever comes for the first time is asked: that is you, saying yes or no. Say "Always" and the agent gets a wristband,
// and from then on it walks in and out. Cut the bands, and everybody is asked again.
import { STILL, clamp, lerp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { HUE, buddy } from './parts.js';

const NEXT_TIME = ['Ask again', 'On this machine', 'Always'], WANTS = ['Deploy staging', 'Open a page in the Browser', 'Restart the preview', 'Run the seed script'];
const CROWD = [['claude', WANTS[0]], ['codex', WANTS[1]], ['antigravity', WANTS[2]], ['cursor', WANTS[3]]];
const flag = (n) => Array.from({ length: n }, (_, i) => `<path d="M${i * 44} ${(8 + Math.sin((i / n) * Math.PI * 6) * 6).toFixed(1)}h30l-15 26z" fill="${['#e2674a', '#f0b23c', '#3aa6b9', '#d65f8f', '#f4efe4'][i % 5]}"/>`).join('');
const STAGE = '<svg class="fe__st" viewBox="0 0 520 260" aria-hidden="true"><path d="M20 260V84L260 14l240 70v176z" fill="var(--roof)"/><path d="M48 236V104L260 44l212 60v132z" fill="var(--glow1)"/><path d="M130 60l-60 176h90zM260 44l-46 192h92zM390 60l-30 176h90z" fill="#fff3c4" opacity=".18"/><path d="M20 236h480v24H20z" fill="var(--roof)"/><g fill="var(--roof)"><rect x="62" y="150" width="40" height="86" rx="4"/><rect x="418" y="150" width="40" height="86" rx="4"/><path d="M186 236v-40q0-14 14-14t14 14v40zM250 236v-54q0-16 14-16t14 16v54zM320 236v-40q0-14 14-14t14 14v40z"/></g></svg>';

export const html = `<div class="fe"><div class="fe__s"><svg class="fe__fl" viewBox="0 0 1940 50" preserveAspectRatio="xMidYMin slice" aria-hidden="true">${flag(45)}</svg>${STAGE}<i class="fe__g" aria-hidden="true"></i>
    <div class="fe__gate"><svg viewBox="0 0 200 270" aria-hidden="true"><path d="M8 270V60h24v210zM168 270V60h24v210z" fill="#f4efe4"/><path d="M0 22h200v46H0z" fill="#bd432b"/></svg><b>This session</b></div><i class="fe__bar" aria-hidden="true"></i>
    ${CROWD.map(([id], i) => `<div class="fe__a" data-i="${i}" style="--c:${HUE[id]}"${i < 1 ? ' data-band' : ''}>${buddy(id)}<em></em></div>`).join('')}
    <div class="fe__me" aria-hidden="true">${person('maya', { full: true, arm: 'hold' })}</div>
    <div class="fe__c"><b>${WANTS[1]}</b><p>Next time in this session</p><div class="fe__seg" role="group" aria-label="Next time in this session">${NEXT_TIME.map((n, i) => `<button type="button" aria-pressed="${i === 2}">${n}</button>`).join('')}</div><div class="fe__do"><button type="button" class="go">Approve</button><button type="button">Deny</button></div></div>
    <div class="fe__w"><b>Session › Allowed</b><span class="fe__n">1 may walk in</span><button type="button">Cut the bands</button></div></div></div>`;

const SPEED = 170, GAP = 92, READ = 1.7;
export function mount(host) {
  const el = host.querySelector('.fe'), stage = el.querySelector('.fe__s'), gate = el.querySelector('.fe__gate'), crowd = [...el.querySelectorAll('.fe__a')], bar = el.querySelector('.fe__bar'), card = el.querySelector('.fe__c'), name = card.querySelector('b'), times = [...card.querySelectorAll('.fe__seg button')], [yes, no] = card.querySelectorAll('.fe__do button'), count = el.querySelector('.fe__n'), cut = el.querySelector('.fe__w button');
  /** x in px; `ok` once it may pass this time, `band` when it may pass every time. */
  const who = crowd.map((_, i) => ({ x: null, ok: i === 0, band: i === 0, away: 0 })); let rule = 2, held = false, asked = -1, since = 0, cutAt = 0, scene;
  const tell = () => { const n = who.filter((a) => a.band).length; set(count, n ? `${n} may walk in` : 'Nobody yet'); cut.disabled = !n; crowd.forEach((c, i) => c.toggleAttribute('data-band', who[i].band)); };
  const answer = (say) => { if (asked < 0) return; const a = who[asked]; if (say) { a.ok = true; a.band = rule > 0; } else a.away = 1; asked = -1; tell(); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    const W = stage.clientWidth, door = gate.offsetLeft + gate.offsetWidth / 2, phone = innerWidth < 820, stop = door - (phone ? 62 : 84);
    who.forEach((a, i) => { if (a.x === null) a.x = STILL ? (i === 0 ? door + 90 : stop - (i - 1) * GAP) : i === 0 ? stop - 40 : stop - 150 - (i - 1) * GAP; });
    if (!STILL) {
      const line = [...who].sort((p, q) => q.x - p.x); line.forEach((a, n) => {
        const ahead = line[n - 1], free = a.band || a.ok, limit = Math.min(free || a.x > stop + 4 ? Infinity : stop, ahead && ahead.x - a.x < 400 && !(ahead.ok || ahead.band) ? ahead.x - (phone ? 60 : GAP) : ahead ? ahead.x - 46 : Infinity);
        if (a.away) { a.x -= SPEED * 1.2 * dt; if (a.x < -90) { a.away = 0; a.x = -140; } } else a.moves = a.x < limit - 0.5, a.x = Math.max(a.x, Math.min(limit, a.x + SPEED * dt));
        if (a.x > W + 80) { a.x = Math.min(-80, ...who.map((o) => (o === a ? 0 : o.x - GAP))); a.ok = false; }
      });
      const first = who.findIndex((a) => !a.away && !a.ok && !a.band && Math.abs(a.x - stop) < 3); if (first !== asked) { asked = first; since = t; if (asked >= 0) set(name, CROWD[asked][1]); }
      if (!held && asked >= 0 && t - since > READ) answer(true); if (!held && who.every((a) => a.band)) { cutAt ||= t; if (t - cutAt > 5) { cutAt = 0; who.forEach((a) => { a.band = false; a.ok = a.x > stop + 4; }); tell(); } }
    } else asked = who.findIndex((a) => !a.band && !a.ok);
    const open = who.some((a) => (a.ok || a.band) && a.x > door - 120 && a.x < door + 60); bar.style.transform = `translate(${door - 60}px, 0) rotate(${open ? -78 : 0}deg)`; card.toggleAttribute('data-on', asked >= 0); yes.disabled = no.disabled = asked < 0;
    crowd.forEach((c, i) => { const a = who[i], walks = !STILL && (a.away || a.moves); c.style.transform = `translate(${a.x.toFixed(1)}px, ${walks ? (-Math.abs(Math.sin(t * 9 + i)) * 5).toFixed(1) : 0}px)${a.away ? ' scaleX(-1)' : ''}`; });
  } });
  times.forEach((b, i) => { b.onclick = () => { held = true; rule = i; press(times, i); }; }); yes.onclick = () => { held = true; answer(true); scene.redraw(); }; no.onclick = () => { held = true; answer(false); if (STILL) who.forEach((a) => { a.away = 0; }); scene.redraw(); };
  cut.onclick = () => { held = true; const door = gate.offsetLeft; who.forEach((a) => { a.band = false; a.ok = a.x > door; }); tell(); scene.redraw(); }; tell();
}
