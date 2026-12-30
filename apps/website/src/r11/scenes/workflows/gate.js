// Everything stops here. Agents walk in from the left edge and gather round one button; press it and they walk out through the other side.
// The whole section is the waiting colour until then.
import { STILL, bitmap, clamp, ease, hash, lerp, press, run, set } from '../scene.js';

/** Where you said it should stop: the question, the word on the button, what happens after a yes and after a no. */
const STOPS = [
  { at: 'publishing', ask: 'The release notes are written. Publish them?', yes: 'Publish', done: 'Published. The work goes on.', no: 'Nothing was published.' },
  { at: 'merging', ask: 'The fix passed every test. Merge it?', yes: 'Merge', done: 'Merged. The work goes on.', no: 'Nothing was merged.' },
  { at: 'emailing customers', ask: 'The newsletter is ready. Send it to 4,210 people?', yes: 'Send', done: 'Sent. The work goes on.', no: 'Nobody got an email.' },
];
const CROWD = ['claude', 'codex', 'antigravity', 'claude', 'codex', 'cursor'], WAITING = 'Waiting for you. Nothing moves until you say so.';
const AUTO = 8.5, LEAVE = 5.4; // seconds until it is pressed for you, seconds the others take to get through

export const html = `<div class="gt"><p class="gt__w" role="group" aria-label="Stop before">Stop before ${STOPS.map((s, i) => `<button type="button" aria-pressed="${!i}">${s.at}</button>`).join('')}</p><p class="gt__a">${STOPS[0].ask}</p>
  <div class="gt__s"><canvas aria-hidden="true"></canvas><button type="button" class="gt__b"><b>${STOPS[0].yes}</b></button></div>
  <p class="gt__r"><span aria-live="polite">${WAITING}</span><button type="button">Stop it here</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.gt'), canvas = el.querySelector('canvas'), ask = el.querySelector('.gt__a'), yes = el.querySelector('.gt__b'), says = el.querySelector('.gt__r span'), no = el.querySelector('.gt__r button'), picks = [...el.querySelectorAll('.gt__w button')];
  let where = 0, opened = 0, stopped = 0, shownAt = 0, W, cy, cx, R, size, seats = [], images = [];
  const begin = () => { opened = stopped = 0; if (!STILL) scene.restart(); };
  const scene = {
    el, canvas, threshold: 0.25, still: 10,
    async layout(w, h, phone) {
      W = w; cx = w / 2; cy = h / 2; R = yes.offsetWidth / 2 + (phone ? 16 : 30); size = phone ? 17 : 27; const gap = size * 1.42; seats = [];
      // Seats behind the button, the nearest first: close together around it, and thinner towards the edge of the screen.
      for (let y = size; y < h - size; y += gap * 0.9) for (let x = -gap; x < cx - 4; x += gap) { const sx = x + (Math.round((y - size) / gap / 0.9) % 2) * gap * 0.5 + (hash(x, y) - 0.5) * gap * 0.34, sy = y + (hash(y, x) - 0.5) * gap * 0.34, far = Math.hypot(sx - cx, (sy - cy) * 1.25); if (far > R && sx < cx - 16 && hash(x + 3, y) > ease((far - h * 0.42) / (cx * 1.05 - h * 0.42)) * 0.82) seats.push({ x: sx, y: sy, far }); }
      seats.sort((a, b) => a.far - b.far); const last = seats.at(-1).far;
      seats.forEach((s, i) => { s.id = i % CROWD.length; s.k = (s.far - R) / (last - R); s.comes = -0.9 + s.k * 5 + hash(i, 3) * 1.2; s.goes = s.k * 2.4 + hash(i, 4) * 0.35; s.lane = cy + (hash(i, 5) - 0.5) * (h - size * 2); s.pace = hash(i, 6); });
      images = await Promise.all(CROWD.map((id) => bitmap(id, 60, '#1c1204')));
    },
    frame(c, t) {
      shownAt = t; if (!STILL && !opened && !stopped && t > AUTO) opened = t; if (!STILL && ((opened && t > opened + LEAVE) || (stopped && t > stopped + 4.4))) { begin(); return; }
      const s = STOPS[where], state = opened ? 'open' : stopped ? 'stop' : 'wait', left = opened ? t - opened : 0, home = stopped ? ease((t - stopped) / 1.4) : 0, over = opened ? ease((left - LEAVE + 0.5) / 0.4) : 0;
      if (host.dataset.s !== state) host.dataset.s = state; set(ask, s.ask); set(yes.firstElementChild, opened ? 'Go' : s.yes); set(says, opened ? s.done : stopped ? `Stopped. ${s.no}` : WAITING); yes.inert = no.inert = !!(opened || stopped);
      seats.forEach((a, i) => {
        const come = ease((t - a.comes) / 1.5); if (come <= 0) return; let x = lerp(-60 - a.pace * 160, a.x, come), y = lerp(a.lane, a.y, come), alpha = 1 - home * 0.86;
        if (come >= 1 && !opened && !STILL) { x += Math.sin(t * (1 + a.pace) + i) * 1.3; y -= Math.abs(Math.sin(t * (1.6 + a.pace) + i * 2)) * 2; }
        // Out through the middle, then apart again towards the other edge.
        const k = (left - a.goes) / (STILL ? 1.6 : 2.1); if (opened && k > 0) { const near = ease(clamp(k / 0.42)), out = clamp((k - 0.3) / 0.7); x = lerp(lerp(a.x, cx, near), W + 60, out * out * (1.6 - 0.6 * out)); y = lerp(lerp(a.y, cy + (hash(i, 7) - 0.5) * R * 1.1, near), a.lane, ease(out)); }
        c.globalAlpha = alpha * (1 - over) * (a.x < 30 ? 0.8 : 1); c.drawImage(images[a.id], x - size / 2, y - size / 2, size, size);
      });
      c.globalAlpha = 1;
    },
  };
  yes.onclick = () => { opened = STILL ? shownAt - 1.6 : Math.max(shownAt, 0.01); scene.redraw(); };
  no.onclick = () => { stopped = STILL ? shownAt - 2 : Math.max(shownAt, 0.01); scene.redraw(); };
  picks.forEach((b, i) => { b.onclick = () => { where = i; press(picks, i); begin(); scene.redraw(); }; });
  return run(scene);
}
