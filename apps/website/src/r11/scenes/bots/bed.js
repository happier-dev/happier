// A bedroom at night, and five things that can get a Bot out of bed: an alarm clock, a pull request that pulls the blanket away, a
// message through the window, a webhook from the ceiling and a red lamp on the wall. Press one. Pause the Bot and it sleeps through.
import { facts, mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';

/** `fire`, `work` and `land` are said while it happens: [what, more]. `hold` means it stops and asks. */
const WAKES = [
  { id: 'clock', label: 'Schedule', hint: 'Fridays 16:00', hold: true, fire: ['Friday, 16:00.', 'The cron schedule starts Release readiness on its own.'], work: ['Checks CI, versions and blockers.', 'Sending rc.2 to 38 testers is set to Ask first.'], land: ['Needs you on your phone:', 'send to testers, or not yet?'], say: 'Fridays at 16:00 Scout checks the release, then stops at the step you kept for yourself.' },
  { id: 'pull', label: 'Pull request', hint: 'CI failed on #212', fire: ['CI failed on #212.', 'A watched pull request changed.'], work: ['Fixes, pushes and replies.', 'Fix attempt 1 of 3.'], land: ['CI is green on #212.', 'A reply on the pull request explains the fix.'], say: 'A watched pull request wakes the Bot only when CI fails or someone comments, no polling.' },
  { id: 'plane', label: 'Team message', hint: 'Slack or Discord', fire: ['Maya in #releases: “cut rc.3”', 'A Slack thread linked to Scout.'], work: ['Runs the Release readiness workflow.', 'Same rules, same memory.'], land: ['The result is back in #releases,', 'in the same thread.'], say: 'A message from an allowed sender starts a Workflow run, and its final result goes back to the conversation.' },
  { id: 'hook', label: 'Webhook', hint: 'From your CI', fire: ['Deploy finished.', 'Your pipeline calls Happier’s Action API.'], work: ['Runs the post-deploy smoke test.', 'iPhone 15 and Pixel 8, in parallel.'], land: ['A summary is in Scout’s Work tab.', '7 of 9 checks pass, 2 need a look.'], say: 'A step in your CI calls the Action API with a token scoped to this job, and Scout picks up from there.' },
  { id: 'lamp', label: 'Error alert', hint: 'Sentry email', hold: true, fire: ['Sentry: TypeError spike in checkout.', 'An alert email in alerts@rye.example.com, a mailbox linked to Scout.'], work: ['Investigates read-only.', 'Matches the stack trace to today’s deploy.'], land: ['Report in Scout’s session:', 'the likely cause, with a one-line fix to approve.'], say: 'An alert that reaches a linked Channel is just another allowed message: Scout investigates and reports back.' },
];
const STATES = [['Ready', null], ['Paused', ['Skipped while Scout is paused.', 'Work already running finishes, and this run is never replayed when you resume.']], ['Machine offline', ['Waiting for its computer.', 'It starts when the computer is back. Or run it somewhere else, or skip this one.']]];
const UP = 1.5, WORK = 2.6, LAND = 5.6, BED = 9.6, NEXT = 13.4;
const line = ([a, b = '']) => `${a && `<b>${a}</b>`} ${b}`.trim();

export const html = `<div class="bd"><div class="bd__a"><canvas aria-hidden="true"></canvas>${WAKES.map((w) => `<i class="bd__i bd__i--${w.id}" aria-hidden="true">${w.id === 'pull' ? mark('github') : ''}</i>`).join('')}<i class="bd__i bd__i--bed"></i>
  <div class="bd__k" role="group" aria-label="What wakes Scout">${WAKES.map((w, i) => `<button type="button" class="bd__k--${w.id}" aria-pressed="${!i}"><b>${w.label}</b><span>${w.hint}</span></button>`).join('')}</div></div>
  <div class="bd__f"><p class="bd__s ed-reserve"><span aria-live="polite">${line(WAKES[0].land)}</span>${reserveHTML([...WAKES.flatMap((w) => [line(w.fire), line(w.work), line(w.land), line(['', w.say])]), ...STATES.slice(1).map((s) => line(s[1]))])}</p>
  <div class="bd__m" role="group" aria-label="Scout is">${STATES.map(([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div></div>
  ${facts([['Only who you allow', 'Messages and alerts wake it when their sender is on the allowlist. A webhook uses a token for this one job, not your full account.'], ['Skipped stays skipped', 'A run that was skipped is never repeated on its own, so nothing piles up.'], ['You keep the risky step', 'Set it to Ask first, and the run waits there until you say yes.'], ['Its computer was off?', 'A monthly report is made for its own month, even if that was two months ago. Other repeated runs start once, when the computer is back.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.bd'), area = el.querySelector('.bd__a'), marks = WAKES.map((w) => el.querySelector(`.bd__i--${w.id}`)), bed = el.querySelector('.bd__i--bed'), keys = [...el.querySelectorAll('.bd__k button')], modes = [...el.querySelectorAll('.bd__m button')], says = el.querySelector('.bd__s > span'), logo = marks[1].querySelector('.mk');
  let which = 0, mode = 0, since = 0, said = '', at;
  import('./pixels.js').then(({ bot, hop, letters, picture, snore, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } }), c = me.c;
    const place = () => { at = Object.fromEntries(WAKES.map((w, i) => [w.id, spot(area, me, marks[i])])); at.bed = spot(area, me, bed); };
    const say = (words) => { const text = line(words); if (said !== text) { said = text; says.innerHTML = text; } };
    const shade = (alpha, fill, points) => { c.globalAlpha = alpha; c.fillStyle = fill; c.beginPath(); points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.fill(); c.globalAlpha = 1; };
    function room(t, u, id) {
      const floor = me.H - 12; me.box(0, floor, me.W, 12, '#3b2030'); me.box(0, floor, me.W, 2, '#8a5566'); for (let x = 0; x < me.W; x += 34) { me.box(x, floor + 2, 1, 5, '#2c1724'); me.box(x + 17, floor + 7, 1, 5, '#2c1724'); } me.box(0, floor + 6, me.W, 1, '#2c1724');
      for (let x = 6; x < me.W; x += 22) me.box(x, 0, 1, floor, 'rgba(255,255,255,.035)');
      // The window, a clear night, and the paper plane that comes through it
      const w = at.plane, l = w.x - 28, h = w.top; me.box(l - 3, h - 3, 62, 50, '#f0dcc8'); me.box(l, h, 56, 44, '#182052'); for (let i = 0; i < 16; i++) { c.globalAlpha = 0.45 + 0.45 * Math.sin(t * (0.7 + hash(i, 2)) + i); me.box(l + 2 + hash(i, 5) * 52, h + 2 + hash(i, 6) * 36, 1, 1, '#ffffff'); } c.globalAlpha = 1; for (let j = -5; j <= 5; j++) { const half = Math.round(Math.sqrt(25 - j * j)); me.box(l + 40 - half, h + 13 + j, half * 2 + 1, 1, '#f7efcf'); me.box(l + 44 - half, h + 11 + j, half * 2 + 1, 1, '#182052'); } me.box(l + 27, h, 2, 44, '#f0dcc8'); me.box(l - 6, h + 46, 68, 4, '#d9bfa8');
      const lamp = at.lamp; if (id === 'lamp' && u < BED && u >= 0) { const a = t * 3.2, on = 1 - clamp((u - 4.5) / 1); for (const s of [0, Math.PI]) { const dx = Math.cos(a + s), dy = Math.sin(a + s) * 0.35; shade(0.3 * on, '#ff5b52', [[lamp.x, lamp.top + 8], [lamp.x + (dx - dy * 0.4) * 420, lamp.top + 8 + (dy + dx * 0.16) * 420], [lamp.x + (dx + dy * 0.4) * 420, lamp.top + 8 + (dy - dx * 0.16) * 420]]); } }
      const hot = id === 'lamp' && u >= 0 && u < 5.5 && Math.floor(t * 4) % 2; me.box(lamp.x - 9, lamp.top + 14, 18, 4, '#e9d3bd'); me.box(lamp.x - 7, lamp.top + 4, 14, 10, hot ? '#ff8d7d' : '#d8443c'); me.box(lamp.x - 5, lamp.top + 1, 10, 3, hot ? '#ff8d7d' : '#d8443c'); me.box(lamp.x - 4, lamp.top + 5, 2, 6, hot ? '#fff' : '#f58f86');
    }
    /** The table with the clock, and its light. */
    function table(t, u, id) {
      const { x } = at.clock, y = me.H - 12, rings = id === 'clock' && u >= 0 && u < 1.6 && !STILL, d = rings ? Math.round(Math.sin(t * 60)) : 0, off = mode === 2; if (!off) shade(0.16, '#ffd08a', [[x - 2, y - 52], [x + 90, y], [x - 76, y]]);
      me.box(x - 14, y - 22, 28, 3, '#c98d57'); me.box(x - 12, y - 19, 24, 15, '#a86f40'); me.box(x - 3, y - 13, 6, 2, '#f0dcc8'); me.box(x - 12, y - 4, 3, 4, '#a86f40'); me.box(x + 9, y - 4, 3, 4, '#a86f40'); me.box(x - 9, y - 30, 2, 8, '#f0dcc8'); me.box(x - 13, y - 38, 10, 8, off ? '#7a6a70' : '#ffd98f');
      const cx = x + 6 + d, cy = y - 29; for (let j = -6; j <= 6; j++) { const half = Math.round(Math.sqrt(36 - j * j)); me.box(cx - half, cy + j, half * 2 + 1, 1, '#e8584a'); } for (let j = -4; j <= 4; j++) { const half = Math.round(Math.sqrt(16 - j * j)); me.box(cx - half, cy + j, half * 2 + 1, 1, '#fff6e2'); } me.box(cx, cy - 3, 1, 4, '#3a1d28'); me.box(cx, cy, 3, 1, '#3a1d28'); me.box(cx - 6, cy - 8, 4, 3, '#ffd36b'); me.box(cx + 3, cy - 8, 4, 3, '#ffd36b'); if (rings) for (const s of [-1, 1]) { me.box(cx + s * 11, cy - 9, 1, 5, '#ffd36b'); me.box(cx + s * 14, cy - 11, 1, 9, '#ffd36b'); }
    }
    function sleeper(t, u, id) {
      const { x } = at.bed, y = me.H - 12, awake = !mode && u > (id === 'hook' ? 0.6 : 0.45) && u < BED, X = x - 20, seat = y - 16, fall = UP + 0.7; let lift = 0, sway = 0;
      if (id === 'hook' && !mode && !STILL) { lift = u < 0.6 ? 0 : u < 1.3 ? ease((u - 0.6) / 0.7) * 40 : u < 2 ? 40 : u < 2.3 ? 40 * (1 - ((u - 2) / 0.3) ** 2) : 0; sway = lift ? Math.sin(t * 5) * 3 * (lift / 40) : 0; }
      const slid = id === 'pull' && !mode ? (u < BED ? ease(u / 0.5) : 1 - ease((u - BED) / 0.8)) * 46 : 0;
      me.box(x - 58, y - 46, 6, 46, '#c98d57'); me.box(x - 58, y - 48, 6, 2, '#e3ab74'); me.box(x + 54, y - 28, 5, 28, '#c98d57'); me.box(x - 52, y - 12, 106, 6, '#a86f40'); me.box(x - 52, y - 20, 106, 8, '#f5e9dc'); me.box(x - 50, y - 28, 26, 9, '#ffffff'); me.box(x - 50, y - 21, 26, 2, '#dcd0dd');
      const asks = awake && WAKES[which].hold && u > LAND, done = awake && !WAKES[which].hold && u > LAND, busy = awake && u > WORK && u < LAND, jump = STILL || !awake || lift ? hop(-1) : u < fall ? hop(u - 0.45, 12) : hop(u - LAND, 7);
      bot(c, 'scout', { x: X + sway, y: seat, mood: !awake ? 'failed' : busy ? 'working' : asks ? 'needsYou' : done && u - LAND < 1.9 ? 'done' : u < UP ? 'needsYou' : 'quiet', t: done ? (u - LAND) * 1000 : t * 1000, yaw: 0, lift: lift + jump.lift + (awake && !lift ? 3 : 0), squash: awake ? jump.squash : 0.82 + 0.03 * Math.sin(t * 1.6) });
      if (mode === 1) { me.box(x - 60, y - 42, 11, 17, '#e8584a'); me.box(x - 57, y - 45, 5, 4, '#e8584a'); letters(me, 'z', x - 56, y - 36, '#ffffff'); }
      // The blanket, and what the pull request does with it
      const bx = x - 46 + slid, by = y - 30, cols = ['#e9a13b', '#d96c4a', '#4f9a94', '#e7c05e']; for (let i = 0; i < 12; i++) { const px = bx + i * 8.4, sink = Math.max(0, px + 8 - (x + 58)) * 0.55, top = by + (awake && !slid ? 9 : 0) + Math.round(Math.sin(i * 0.9 + (slid ? t * 9 : t * 1.6)) * 1) + sink, tall = Math.min(24 - (awake && !slid ? 9 : 0), y - top); me.box(px, top, 9, tall / 2, cols[i % 4]); me.box(px, top + tall / 2, 9, tall / 2, cols[(i + 2) % 4]); }
      const ring = at.pull, rx = bx + 98, ry = by + 8 + Math.max(0, bx + 98 - (x + 58)) * 0.4, tx = ring.x - 6 + slid * 0.7, sag = slid ? 0 : 9; for (let i = 0; i <= 60; i++) { const k = i / 60, px = lerp(rx, tx, k); me.box(px, lerp(ry, ring.y - 10, k) + Math.sin(k * Math.PI) * sag, 2, 2, '#f0dcc8'); } logo.style.transform = `translateX(${(slid * 0.7 * me.cell).toFixed(1)}px)`; for (let px = tx + 12; px < me.W; px += 3) me.box(px, ring.y - 10, 3, 2, '#f0dcc8');
      if (!awake) snore(me, X + 14, seat - 26, t, '#ffffff');
      if (asks) { const qy = seat - 50; me.box(X - 5, qy, 11, 9, '#ffd36b'); me.box(X - 1, qy + 9, 3, 2, '#ffd36b'); letters(me, '?', X - 1, qy + 2, '#3a2408'); }
      if (busy) for (let i = 0; i < 3; i++) { const k = (t * 0.9 + i / 3) % 1; c.globalAlpha = 1 - k; me.box(X + 24 + i * 5, seat - 22 - k * 16, 3, 3, ['#ffd36b', '#8fd0ee', '#a8dba0'][i]); } c.globalAlpha = 1;
      // The hook, from the ceiling
      const hx = at.hook.x, down = seat - 34, rest = at.hook.y, live = id === 'hook' && !STILL ? (u < 0.6 ? ease(u / 0.6) : u < 2 ? 1 : 1 - ease((u - 2) / 0.8)) : 0, hy = Math.round(lerp(rest, down, live * (mode ? 0.45 : 1)) - (mode ? 0 : lift)), px = Math.round(lerp(hx, X + 2, live) + sway); for (let j = 0; j < hy - 10; j += 1) me.box(lerp(hx, px, clamp(j / Math.max(1, hy - 10))), j, 1, 1, j % 4 < 2 ? '#d9bfa8' : '#b89a86'); picture(me, ['..ss..', '..ss..', '..ss..', '..ss..', 's.ss..', 'ss.ss.', '.s..ss', '.ss.ss', '..sss.'], px - 3, hy - 10, { s: '#dfe5ee' });
      if (id === 'plane' && u >= 0 && u < 1.5 && !STILL) { const w = at.plane, k = clamp(u / 0.6), after = clamp((u - 0.6) / 0.6), fx = k < 1 ? lerp(w.x + 6, X, k) : X + 16 * after, fy = k < 1 ? lerp(w.top + 20, seat - 32, k) - Math.sin(k * Math.PI) * 14 : seat - 32 + 22 * after * after; picture(me, ['ww........', '.wwww.....', '..wwwwww..', '..ddwwwwww', '..wwddd...', '...w......'], fx - 5, fy - 3, { w: '#ffffff', d: '#b9c3dd' }); }
    }
    place(); scene = timeline({ el: area, still: LAND + 1, frame(t) {
      if (!me.W || !at) return; const u = STILL ? LAND + 1 : t - since, id = WAKES[which].id, w = WAKES[which]; if (!STILL && u > NEXT) { fire(mode === 2 ? 0 : (which + 1) % WAKES.length); return; } me.clear();
      if (mode) say(u < 1.4 ? w.fire : STATES[mode][1]); else say(u < WORK ? w.fire : u < LAND ? w.work : u < BED ? w.land : ['', w.say]);
      room(t, u, id); table(t, u, id); sleeper(t, u, id); if (mode === 2) { c.globalAlpha = 0.5; me.box(0, 0, me.W, me.H, '#150b18'); c.globalAlpha = 1; }
    } });
    const fire = (i) => { which = i; since = scene.t; press(keys, i); scene.redraw(); };
    keys.forEach((k, i) => { k.onclick = () => { if (mode === 2 && i) { mode = 0; press(modes, 0); } fire(i); }; });
    modes.forEach((b, i) => { b.onclick = () => { mode = i; press(modes, i); fire(i === 2 ? 0 : which); }; });
    scene.redraw();
  });
}
