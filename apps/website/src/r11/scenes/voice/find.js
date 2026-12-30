// Every page of the app, laid out on one floor. You ask, and the view lifts off the page you are on, flies to the right one, lands, and the
// setting is ringed. "Do it for me" changes it. The pages you land on are real markup; the others are drawn once and stamped on the canvas.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run, set, typed } from '../scene.js';
import { keys, paintVoice } from './parts.js';
import { app, bar, icon } from './shell.js';

const COLS = 9, NAMES = 'Search,Boards,Workflows,Automations,Machines,Runs,Reviews,Files,Browser,Inbox,Sessions,Bots,Sandboxes,Servers,Deployments,Databases,Monitoring,Terminal,Issues,Pull requests,Artifacts,Design,Decisions,Discussions,Teams,Channels,Previews,Secrets,Providers,Plugins,Skills,MCP servers,Voice,Usage,Agents,Appearance,Devices,Schedules,Notifications,Privacy,Profiles,Recordings,Keyboard,History,Plan'.split(',');
const row = (name, note, right, attrs = '') => `<li ${attrs}><span><b>${name}</b>${note ? `<small>${note}</small>` : ''}</span>${right}</li>`, pick = (a, b = '') => `<q>${a}${b ? `</q><q class="is-new">${b}` : ''}</q>`, sheet = (title, rows) => `<h4>${title}</h4><ul class="vfi-s">${rows.join('')}</ul>`;
const SETTINGS = [['user', 'Account', ''], ['sparkle', 'Agents', ''], ['bell', 'Notifications', ''], ['key', 'Secrets', '']];
/** Where it can take you. `at` is the page's place on the floor; the thing it rings has data-ring. */
const STOPS = [
  { at: 'Sessions', tab: ['chat', 'Sessions'], list: 'My work', items: [['chat', 'Relay retry', ''], ['chat', 'Christmas menu', '2h'], ['chat', 'Docs search', '1d'], ['chat', 'Price list', '3d']], page: `<p class="vx-h"><span><b>Relay retry</b><small>happier, MacBook Pro</small></span></p><div class="vfi-c"><p>Cap the wait at 30 seconds, then run the tests again.</p><span>Done. The wait doubles up to 30 seconds, and all five relay tests pass.</span></div>` },
  { at: 'Agents', ask: 'Where do I change my default agent?', way: 'Settings, Agents', tab: ['sparkle', 'Agents'], list: 'Settings', items: SETTINGS, on: 1, rail: 6, page: `<p class="vx-h"><span><b>Agents</b><small>Which agent starts new sessions, and how each one runs.</small></span></p>${sheet('Defaults', [row('Default agent', 'New sessions start with it', pick('Claude Code', 'Codex'), 'data-ring'), row('Permission mode', 'What it may do before asking', pick('Safe edits')), row('Start sessions in', '', pick('Last used folder'))])}`,
    say: 'Here. New sessions start with Claude Code.', act: 'Make it Codex', done: 'Done. New sessions start with Codex.' },
  { at: 'Runs', ask: 'What went wrong last night?', way: 'Workflows, Runs', tab: ['activity', 'Runs'], list: 'Workflows', items: [['activity', 'All runs', ''], ['workflow', 'Nightly updates', ''], ['workflow', 'Triage issues', ''], ['workflow', 'Release', '']], rail: 3, page: `<p class="vx-h"><span><b>Runs</b><small>Everything your workflows did.</small></span></p>${sheet('Last night', [row('Triage issues', '03:10, 41 issues', pick('Done')), row('Nightly updates', '03:00, stopped at step 4', '<q class="is-bad">Failed</q><q class="is-new">Running</q>', 'data-ring'), row('Backup check', '02:00', pick('Done'))])}`,
    say: 'This one. The network dropped at step 4.', act: 'Run it again', done: 'It’s running again, from step 4.' },
  { at: 'Notifications', ask: 'Don’t let my phone buzz after ten.', way: 'Settings, Notifications', tab: ['bell', 'Notifications'], list: 'Settings', items: SETTINGS, on: 2, rail: 6, page: `<p class="vx-h"><span><b>Notifications</b><small>What reaches you, and when.</small></span></p>${sheet('This phone', [row('Needs you', 'Questions and permissions', '<i class="vfi-t" data-on></i>'), row('Quiet hours', '22:00 to 07:00', '<i class="vfi-t"></i>', 'data-ring'), row('Lock Screen', '', pick('Names only'))])}`,
    say: 'These are your quiet hours. Shall I turn them on?', act: 'Yes, turn them on', done: 'On. Your phone stays quiet from ten to seven.' },
];
const TRIPS = STOPS.slice(1), T = { ask: 0.6, up: 0.6, down: 2.4, ring: 2.45, say: 2.6, end: 7.6 };

export const html = `<div class="vfi"><canvas aria-hidden="true"></canvas>${STOPS.map((s, i) => `<div class="vfi__w"${i ? '' : ' data-here'}>${app(s)}</div>`).join('')}
  ${bar(TRIPS[0].ask, `<div class="vfi__a"><p class="ed-reserve"><span aria-live="polite">${TRIPS[0].say}</span>${reserveHTML(TRIPS.flatMap((s) => [s.say, s.done, `Opening ${s.way}`]))}</p><button type="button" class="is-on ed-reserve"><span>${TRIPS[0].act}</span>${reserveHTML(TRIPS.map((s) => s.act))}</button></div>`)}</div>
  ${keys('Ask for something', TRIPS.map((s) => `“${s.ask}”`))}`;

export function mount(host) {
  const el = host.querySelector('.vfi'), canvas = el.querySelector('canvas'), wins = [...el.querySelectorAll('.vfi__w')], barEl = el.querySelector('.vx-bar'), says = el.querySelector('.vfi__a p span'), act = el.querySelector('.vfi__a button'), you = el.querySelector('.vx-bar__you span'), asks = [...host.querySelectorAll('.v-keys button')];
  let W, H, pw, ph, gx, gy, stamps = [], css, low = 0.2, here = 0, goal = 1, start = 0, done = false, now = 0; paintVoice(el); wins[0].removeAttribute('data-here');
  const spot = STOPS.map((s) => { const i = NAMES.indexOf(s.at); return [i % COLS, Math.floor(i / COLS)]; }), centre = ([c, r]) => [c * (pw + gx), r * (ph + gy)];
  const go = (i, t = now) => { if (goal !== i + 1 || t) here = i + 1 === goal ? (STILL ? 0 : (i + 1) % 3 + 1) : goal; goal = i + 1; start = t; done = false; press(asks, i); };
  /** The other pages: seven kinds of page, in the app's own colours. */
  function stamp(kind, w, h) {
    const k = 0.62, cv = document.createElement('canvas'), c = cv.getContext('2d'); cv.width = w * k * 1.5; cv.height = h * k * 1.5; c.scale(k * 1.5, k * 1.5);
    const box = (x, y, a, b, fill, r = 5) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, a, b, r); c.fill(); }, { side, pane, hair, ink, soft } = css, wide = w > 600, x0 = wide ? 230 : 0;
    box(0, 0, w, h, side, 14); box(x0, 38, w - x0, h - 38, pane, wide ? 12 : 0); if (wide) for (let i = 0; i < 6; i++) { box(13, 50 + i * 33, 16, 16, soft); box(54, 50 + i * 33, 60 + hash(i, kind) * 80, 9, i ? soft : ink); } box(x0 + (wide ? 0 : w / 2 - 50), 14, 100, 10, soft);
    const x = x0 + 24, r = w - x - 24, y = 66; box(x, y, 130, 14, ink); const line = (yy, i) => { box(x, yy, 18, 18, soft, 9); box(x + 30, yy + 4, 90 + hash(i, kind + 2) * r * 0.3, 10, ink); box(x + r - 60, yy + 4, 60, 10, soft); box(x, yy + 32, r, 1, hair, 0); };
    if (kind === 0) for (let i = 0; i < 7; i++) line(y + 40 + i * 48, i);
    if (kind === 1) for (let i = 0; i < 6; i++) box(x + (i % 3) * (r / 3 + 4), y + 40 + Math.floor(i / 3) * 172, r / 3 - 12, 156, soft, 12);
    if (kind === 2) for (let i = 0; i < 14; i++) { const v = 40 + hash(i, 5) * 210; box(x + (i * r) / 14, y + 330 - v, r / 14 - 9, v, i === 9 ? '#e58a63' : soft, 4); }
    if (kind === 3) for (let i = 0; i < 5; i++) { box(x + r / 2 - 90 + (i === 2 ? -110 : i === 3 ? 110 : 0), y + 36 + (i > 2 ? i - 1 : i) * 88, 180, 46, soft, 11); }
    if (kind === 4) { box(x + r * 0.45, y + 34, r * 0.55, 44, soft, 14); for (let i = 0; i < 4; i++) box(x, y + 104 + i * 24, r * (0.8 - hash(i, 9) * 0.3), 10, ink); box(x + r * 0.55, y + 226, r * 0.45, 36, soft, 14); for (let i = 0; i < 2; i++) box(x, y + 288 + i * 24, r * (0.7 - i * 0.3), 10, ink); }
    if (kind === 5) for (let i = 0; i < 12; i++) box(x + (i % 3) * 14, y + 40 + i * 28, 70 + hash(i, 3) * r * 0.6, 9, ['#8fb0ff', '#e58a63', soft, '#7cbf9a'][i % 4]);
    if (kind === 6) { box(x + r / 2 - 130, y + 30, 260, 330, '#efe2c6', 6); box(x + r / 2 - 90, y + 70, 180, 24, '#8a5a34'); box(x + r / 2 - 70, y + 130, 140, 90, '#c98a4b', 44); }
    return cv;
  }
  const scene = {
    el, canvas, still: T.say + 2, threshold: 0.35,
    layout(w, h, phone) {
      W = w; H = h; const v = getComputedStyle(el), get = (n) => v.getPropertyValue(n).trim(); css = { side: get('--vx-side'), pane: get('--vx-pane'), hair: get('--vx-hair'), ink: get('--page-ink'), soft: get('--page-soft'), label: '#dde6fa', route: '#ffd45c' };
      const box = wins[0].firstElementChild; pw = box.offsetWidth; ph = box.offsetHeight; gx = phone ? 44 : 110; gy = phone ? 60 : 104; low = phone ? 0.27 : clamp(w / 8600, 0.17, 0.225); stamps = [0, 1, 2, 3, 4, 5, 6].map((k) => stamp(k, pw, ph));
    },
    frame(c, t) {
      now = t; let u = STILL ? T.end - 1 : t - start; if (!STILL && u > (done ? T.end + 1.5 : T.end)) { go(goal % TRIPS.length); u = 0; }
      const trip = STOPS[goal], s = clamp((u - T.up) / (T.down - T.up)), lift = Math.sin(Math.PI * s) ** 0.8, z = Math.exp(lerp(0, Math.log(low), lift)), k = ease((s - 0.1) / 0.8), a = centre(spot[here]), b = centre(spot[goal]), cx = lerp(a[0], b[0], k), cy = lerp(a[1], b[1], k), up = W < 820 ? 0 : 0, px = (x) => W / 2 + (x - cx) * z, py = (y) => H * 0.44 + (y - cy) * z + up;
      NAMES.forEach((name, i) => {
        const [x, y] = centre([i % COLS, Math.floor(i / COLS)]), X = px(x), Y = py(y), w = pw * z, h = ph * z; if (X + w / 2 < 0 || X - w / 2 > W || Y + h / 2 < 0 || Y - h / 2 > H) return;
        const real = spot.some(([q, r]) => q + r * COLS === i); if (!real) { c.globalAlpha = lerp(0.42, 1, clamp(lift * 3)); c.drawImage(stamps[[4, 0, 1, 3, 5, 0, 2, 6][i % 8]], X - w / 2, Y - h / 2, w, h); }
        c.globalAlpha = clamp(lift * 3 - 1.2); if (c.globalAlpha) { c.fillStyle = css.label; c.font = `500 ${W < 820 ? 11.5 : 13.5}px Inter, sans-serif`; c.fillText(name, X - w / 2 + 2, Y - h / 2 - 7); }
      });
      // The route over the floor, and where it ends.
      if (lift > 0.05 && !STILL) {
        const x0 = px(a[0]), y0 = py(a[1]), x1 = px(b[0]), y1 = py(b[1]), mx = (x0 + x1) / 2, my = (y0 + y1) / 2 - Math.abs(x1 - x0) * 0.22, n = 46, far = clamp(s * 2.4 - 0.15); c.fillStyle = css.route; c.globalAlpha = clamp(lift * 2);
        for (let i = 0; i <= n * far; i++) { const q = i / n, p = 1 - q; c.beginPath(); c.arc(p * p * x0 + 2 * p * q * mx + q * q * x1, p * p * y0 + 2 * p * q * my + q * q * y1, 2.4, 0, TAU); c.fill(); }
        if (far === 1) { c.strokeStyle = css.route; c.lineWidth = 3; c.beginPath(); c.roundRect(x1 - (pw * z) / 2 - 7, y1 - (ph * z) / 2 - 7, pw * z + 14, ph * z + 14, 12); c.stroke(); }
      }
      c.globalAlpha = 1;
      wins.forEach((w, i) => { const [x, y] = centre(spot[i]), X = px(x), Y = py(y), seen = Math.abs(X - W / 2) < W / 2 + (pw * z) / 2 && Math.abs(Y - H / 2) < H / 2 + ph * z; w.style.visibility = seen ? 'visible' : 'hidden'; if (seen) w.style.transform = `translate(${(X - pw / 2).toFixed(1)}px, ${(Y - ph / 2).toFixed(1)}px) scale(${z.toFixed(4)})`; w.style.opacity = i === here || i === goal ? 1 : lerp(0.42, 1, clamp(lift * 3)); w.toggleAttribute('data-ringed', i === goal && u > T.ring); w.toggleAttribute('data-done', i === goal && done); });
      typed(you, trip.ask, STILL ? 1 : u / T.ask); const landed = u > T.say; barEl.dataset.s = u < T.up ? 'ask' : landed ? 'here' : 'fly'; set(says, landed ? (done ? trip.done : trip.say) : `Opening ${trip.way}`); set(act.firstElementChild, trip.act); act.inert = !landed || done;
    },
  };
  act.onclick = () => { done = true; start = Math.min(start, now - T.end + 4.4); scene.redraw(); };
  asks.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
