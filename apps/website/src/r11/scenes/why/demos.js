// The demos of /why that are the product itself: one session in three places, the phone app, one Action from four sides, one setup for every machine,
// a session that changes accounts, light and dark, and who can read along. Each is { html, mount }.
import { fitted } from '../../editorialRenderer';
import { createPlanetDots, planetLightForProgress } from '../../engines/planet.mjs';
import { onTheme } from '../../engines/runtime.ts';
import { mark } from '../markup.js';
import { STILL, clamp, isDark, set, timeline } from '../scene.js';
import { colours, dotLine, sheet } from './lines.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const theme = () => (isDark() ? 'dark' : 'light');
const pic = (p) => `<div class="wy-pic">${fitted(p)}</div>`;
/** One capture across the column, with the same thing on a phone in front of it (`phone`). */
export const wide = ({ phone, ...p }) => `<div class="wy-wide">${pic(p)}${phone ? `<div class="wy-wide__p">${fitted(phone)}</div>` : ''}</div>`;
/** A capture beside its points. */
export const side = (p, points, flip = false) => `<div class="wy-side${flip ? ' wy-side--flip' : ''}">${pic(p)}<ul>${points.map(([title, text]) => `<li><b>${title}</b><span>${text}</span></li>`).join('')}</ul></div>`;

/* ── One session: your terminal, the desktop app and a phone ── */
const TERM = [
  ['d', '$ happier claude'], ['', '● The worker replays the whole handler on restart, so a charge that already went through runs again. I’ll claim each delivery before charging.'],
  ['d', '  const claimed = await deliveries.claim(event.id);\n  if (!claimed) return;'], ['a', '> Great. Add a test for a restart between claim and charge.'], ['', '● Added “Restart between claim and charge”. It fails without the claim and passes with it.'],
  ['a', '> Leave a note for the reviewer, then run the checkout flows.'], ['d', '  Queued. Working…'],
];
const line = ([cls, text], n = Infinity) => `<span class="${cls}">${esc(text.slice(0, n))}</span>\n`;
export const terminal = {
  html: `<div class="wy-three"><div class="wy-three__d">${pic({ real: 'session-view.hero', crop: [318, 222, 2244, 1400], alt: 'The Happier desktop app with a session called Make webhook retries idempotent.' })}</div>
    <div class="wy-term" role="img" aria-label="The same conversation mirrored in a terminal."><div class="wy-term__b"><i></i><i></i><i></i><span>~/payments-api</span></div><pre aria-hidden="true">${TERM.map((l) => line(l)).join('')}</pre></div>
    <div class="wy-three__p">${fitted({ phone: 'session-view.phone-phone', alt: 'The same session open on a phone.' })}</div></div>`,
  mount(host) {
    const pre = host.querySelector('.wy-term pre'); if (STILL) return; const first = 3; let shown = '', done = false;
    // The first exchange is there already; what is typed after it arrives letter by letter, once.
    timeline({ el: host.querySelector('.wy-term'), frame(t) {
      if (done) return; let left = Math.max(0, t - 0.1) * 58, out = TERM.slice(0, first).map((l) => line(l)).join('');
      for (const l of TERM.slice(first)) { if (left <= 0) break; out += line(l, Math.floor(left)); left -= l[1].length + 26; }
      done = left > 0; if (out !== shown) { shown = out; pre.innerHTML = out + (done ? '' : '<span class="cur"></span>'); }
    } });
  },
};

/* ── The phone app: eight screens in one strip that drifts with the page, and scrolls by hand on a phone ── */
const SCREENS = [['sessions-list.hero-phone', 'What needs you', 'The session list on a phone, with what needs you on top.'], ['session-view.phone-phone', 'A session', 'A session on a phone, with a code block and replies.'], ['workflow-run.hero-phone', 'A workflow run', 'A running workflow on a phone.'], ['deployments.hero-phone', 'Deployments', 'All deployments on a phone.'], ['discussion.hero-phone', 'A discussion', 'A discussion with people and bots on a phone.'], ['accounts.hero-phone', 'An account pool', 'An account pool with usage on a phone.'], ['team.hero-phone', 'Your team', 'Team members on a phone.'], ['store.hero-phone', 'Plugins &amp; Store', 'The Store on a phone.']];
export const phones = {
  html: `<div class="wy-wall" role="region" tabindex="0" aria-label="Eight screens from the Happier phone app. Scroll sideways for more."><ol>${SCREENS.map(([phone, name, alt]) => `<li>${fitted({ phone, alt })}<span>${name}</span></li>`).join('')}</ol></div>`,
  mount(host) {
    const wall = host.querySelector('.wy-wall'), track = wall.firstElementChild; let queued = 0, near = false;
    const drift = () => { queued = 0; const r = wall.getBoundingClientRect(), over = Math.max(0, track.scrollWidth - innerWidth), k = STILL ? 0.5 : clamp((innerHeight - r.top) / (innerHeight + r.height)); track.style.transform = innerWidth < 820 ? '' : `translateX(${(-over * k).toFixed(1)}px)`; };
    const ask = () => { if (near) queued ||= requestAnimationFrame(drift); };
    // The page is long: nothing is measured while the strip is far away.
    new IntersectionObserver((es) => { near = es.at(-1).isIntersecting; ask(); }, { rootMargin: '200px 0px' }).observe(wall); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask); drift();
  },
};

/* ── The same Action from four sides ── */
const SIDES = [['In the app', '<span>Press New session and pick Codex</span>'], ['From the CLI', '<code>happier spawn "Fix the flaky test" --agent codex</code>'], ['Through MCP', '<code>session_spawn_new</code>'], ['In a workflow', '<code>{ kind: "action", actionId: "session.spawn_new" }</code>']];
export const actions = {
  html: `<div class="wy-same"><canvas aria-hidden="true"></canvas><ul>${SIDES.map(([name, how]) => `<li><b>${name}</b>${how}</li>`).join('')}</ul><div class="wy-same__1"><code>session.spawn_new</code><p>One of {actions} actions in the catalog.</p></div><div class="wy-same__2">${mark('codex')}<p>A new Codex session</p></div></div>`,
  mount(host) {
    const root = host.querySelector('.wy-same'), canvas = root.querySelector('canvas'), rows = [...root.querySelectorAll('li')], one = root.querySelector('.wy-same__1'), to = root.querySelector('.wy-same__2');
    timeline({ el: root, frame(t) {
      const i = STILL ? -1 : Math.floor(t / 1.8) % rows.length, f = (t / 1.8) % 1; rows.forEach((r, n) => r.toggleAttribute('data-on', n === i)); if (innerWidth < 1080) return;
      const { c, at } = sheet(canvas), look = colours(), O = at(one), T = at(to);
      rows.forEach((r, n) => { const R = at(r); dotLine(c, [R.r + 4, R.cy], [O.l - 4, O.cy], { ...look, phase: n === i && f < 0.5 ? f / 0.5 : null }); }); dotLine(c, [O.r + 4, O.cy], [T.l - 8, O.cy], { ...look, phase: i >= 0 && f >= 0.5 && f < 0.85 ? (f - 0.5) / 0.35 : null });
    } });
  },
};

/* ── One setup, every machine ── */
const SETUP = [['Add an MCP server, once', 1.3], ['Every machine has it', 1.6], ['A session on MacBook Pro starts a subagent on Mac Studio', 2.4], ['The subagent reports back', 2]];
const MACHINES = [['MacBook Pro', '<rect x="8" y="8" width="32" height="22" rx="3"/><path d="M3 36h42"/>'], ['Mac Studio', '<rect x="10" y="14" width="28" height="20" rx="5"/><path d="M16 27h7M30 27h2"/>'], ['Cloud VM', '<path d="M15 35a9 9 0 0 1-1-18 11 11 0 0 1 21-1 9.500 9.500 0 0 1-1 19z"/>']];
export const setup = {
  html: `<div class="wy-two"><div class="wy-net"><canvas class="wy-net__l" aria-hidden="true"></canvas><div class="wy-net__a"><canvas width="144" height="144" aria-hidden="true"></canvas><b>Your account</b><span>${SETUP[0][0]}</span></div><ul>${MACHINES.map(([name, d]) => `<li><svg viewBox="0 0 48 44" width="52" height="48" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg><b>${name}</b></li>`).join('')}</ul></div>
    ${pic({ real: 'delegated-work.hero', crop: [1156, 300, 1324, 1066], alt: 'A session called Auth implementation creating a team of subagents and bringing their results together.' })}</div>`,
  mount(host) {
    const root = host.querySelector('.wy-net'), canvas = root.querySelector('.wy-net__l'), planet = root.querySelector('.wy-net__a canvas'), says = root.querySelector('span'), ms = [...root.querySelectorAll('li')], total = SETUP.reduce((n, p) => n + p[1], 0);
    const paint = () => { const c = planet.getContext('2d'); c.setTransform(2, 0, 0, 2, 0, 0); c.clearRect(0, 0, 72, 72); moon(c, 72, 0.72); }; paint(); onTheme(paint);
    timeline({ el: root, still: SETUP[0][1] + 1, frame(time) {
      let t = time % total, p = 0; while (t >= SETUP[p][1]) t -= SETUP[p++][1]; const f = t / SETUP[p][1]; set(says, SETUP[p][0]); ms.forEach((m) => m.toggleAttribute('data-on', p === 1));
      const { c, at } = sheet(canvas), look = colours(), A = at(planet), M = ms.map((m) => at(m.firstElementChild)), y = M[0].b + 44;
      M.forEach((m) => dotLine(c, [A.cx, A.b + 58], [m.cx, m.t - 6], { ...look, phase: p === 0 && !STILL ? Math.min(1, f * 1.25) : null }));
      if (p > 1) { dotLine(c, [M[0].cx, M[0].b + 32], [M[0].cx, y], { ...look, pitch: 5 }); dotLine(c, [M[0].cx, y], [M[1].cx, y], { ...look, pitch: 5, phase: p === 2 ? f : 1 - f }); dotLine(c, [M[1].cx, y], [M[1].cx, M[1].b + 32], { ...look, pitch: 5 }); }
    } });
  },
};

/* ── A session that changes accounts before the limit ── */
const ACCOUNTS = [['Personal', 82, 1.9, '2h 10m'], ['Work', 41, 1.5, '38m'], ['On-call', 12, 1.1, '4d 0h']], NEAR = 90;
export const quota = {
  html: `<div class="wy-two"><div class="wy-bars"><p class="wy-bars__s">Your session is on Personal.</p><ul>${ACCOUNTS.map(([name, v, , reset], i) => `<li${i ? '' : ' data-active'} style="--v:${v}%"><div><b>${name}</b><em>Your session</em><time>resets in ${reset}</time></div><i></i><span>${v}% used</span></li>`).join('')}</ul><p class="wy-bars__n">Pool policy set to <b>Expiring first</b>: sessions rotate cleanly before hitting a rate limit.</p></div>
    ${pic({ real: 'accounts.hero', crop: [620, 536, 1640, 908], alt: 'An account pool: how much is left across it, and three accounts, each with its own usage bars.' })}</div>`,
  mount(host) {
    const root = host.querySelector('.wy-bars'), says = root.querySelector('.wy-bars__s'), rows = [...root.querySelectorAll('li')], used = ACCOUNTS.map((a) => a[1]); let on = 0, last = 0;
    const back = ACCOUNTS.map(() => 0);
    const paint = (t) => rows.forEach((r, i) => { r.toggleAttribute('data-active', i === on); r.toggleAttribute('data-low', used[i] >= 80); r.style.setProperty('--v', `${used[i]}%`); set(r.lastElementChild, `${Math.round(used[i])}% used`); if (back[i] && t > back[i]) { back[i] = 0; used[i] = 8; } });
    const move = (t) => { const from = on; on = [1, 0, 2].find((i) => i !== from && used[i] < 70) ?? 2; back[from] = t + 11; set(says, `${ACCOUNTS[from][0]} is near its limit. Swapping to ${ACCOUNTS[on][0]}: its quota expires first.`); };
    if (STILL) { used[0] = NEAR; move(0); paint(0); return; }
    timeline({ el: root, frame(t) { if (t - last < 0.5) return; last = t; used[on] += ACCOUNTS[on][2]; if (used[on] >= NEAR) move(t); paint(t); } });
  },
};

/* ── Light and dark, with a line you can drag ── */
const VIEW = [318, 222, 2244, 1400];
const only = (t, alt) => `<div class="wy-cmp__${t}">${fitted({ real: 'session-view.hero', crop: VIEW, alt }).replace(t === 'dark' ? /<img class="t-light"[^>]*>/ : /<img class="t-dark"[^>]*>/, '').replace(`class="t-${t}"`, 'class="wy-cmp__i"')}</div>`;
export const compare = {
  html: `<div class="wy-cmp">${only('dark', 'The Happier app in dark.')}${only('light', 'The same screen in light.')}<i aria-hidden="true"></i><input type="range" min="0" max="100" value="50" aria-label="Move the line between the light and dark app"></div>`,
  mount(host) {
    const root = host.querySelector('.wy-cmp'), input = root.querySelector('input'), rest = () => (isDark() ? 30 : 70); let touched = false;
    const go = (v) => root.style.setProperty('--x', `${v}%`), home = () => { if (!touched) { input.value = rest(); go(rest()); } }; home(); onTheme(home);
    input.oninput = () => { touched = true; go(+input.value); }; input.onpointerdown = () => { touched = true; };
    // It moves a little by itself, so one sees that it moves.
    timeline({ el: root, frame(t) { if (!touched && t < 2.6 && !STILL) go((rest() + 13 * Math.sin(clamp((t - 0.4) / 2) * Math.PI)).toFixed(2)); } });
  },
};

/* ── Who sits in the room, and the one seat that stays empty ── */
const HEAD = 'M0,15 C0,6.716 6.716,0 15,0 L28.359,0 C30.703,0 32.109,1.406 32.109,3.75 L32.109,22.734 C32.109,29.766 32.578,30.469 37.734,30.469 L52.266,30.469 C57.891,30.469 57.891,29.063 57.891,22.031 L57.891,3.75 C57.891,1.406 59.297,0 61.641,0 L75,0 C83.284,0 90,6.716 90,15 L90,52 A14,14 0 0 1 76,66 L14,66 A14,14 0 0 1 0,52 Z';
function moon(c, size, light) { for (const d of createPlanetDots({ size, theme: theme(), light: planetLightForProgress(light) })) if (d.opacity > 0) { c.fillStyle = `rgba(${d.rgb[0]},${d.rgb[1]},${d.rgb[2]},${d.opacity})`; c.beginPath(); c.arc(d.x, d.y, d.radius * 1.3, 0, 7); c.fill(); } }
const face = (b) => ['dark', 'light'].map((t) => `<img class="t-${t}" src="/r11/assets/bots/${b}-${t}.png" alt="" loading="lazy" width="76" height="76">`).join('');
const globe = (light) => `<canvas data-moon="${light}" width="144" height="144"></canvas>`;
const seat = (who, name, cls = '') => `<figure${cls}><div>${who}</div><figcaption>${name}</figcaption></figure>`;
/** Two small moons, two Bots and the logos of two sessions: who takes part in a Discussion. */
export const cast = `<div class="wy-cast" aria-hidden="true">${seat(globe(0.58) + globe(0.8), 'People')}${seat(face('octopus') + face('crab'), 'Bots')}${seat(mark('claude') + mark('codex'), 'Sessions')}</div>`;
const paintMoons = (host) => { const paint = () => host.querySelectorAll('[data-moon]').forEach((cv) => { const c = cv.getContext('2d'); c.setTransform(2, 0, 0, 2, 0, 0); c.clearRect(0, 0, 72, 72); moon(c, 72, +cv.dataset.moon); }); paint(); onTheme(paint); };
export const people = { mount: paintMoons };
export const room = {
  html: `<div class="wy-room" aria-hidden="true">${seat(globe(0.62), 'You')}${seat(globe(0.5) + globe(0.8), 'Your team')}${seat(face('crab') + face('octopus'), 'Your bots')}${seat(['claude', 'codex', 'antigravity', 'opencode'].map(mark).join(''), 'Your agents', ' class="wy-room__a"')}${seat(`<svg viewBox="-3 -3 96 72" width="92" height="69"><path d="${HEAD}" fill="none" stroke="currentColor" stroke-width="2.400" stroke-linecap="round" stroke-dasharray="0 7"/></svg>`, 'Happier: no access', ' class="wy-room__us"')}</div>`,
  mount: paintMoons,
};
