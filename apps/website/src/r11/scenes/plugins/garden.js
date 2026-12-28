// One tap waters three gardens. The tap is an MCP server you set up once, each garden a computer, each flower a session with its agent.
// What a server doesn't reach stays dry. Turn on another tap, or press a flower to give it water or not.
import { STILL, TAU, clamp, hash, press, run } from '../scene.js';
import { logo } from '../markup.js';
import { line, sign, speak } from './parts.js';

/** `only` is the one project a server is on for; `says` is what it brings. */
const TAPS = [
  { id: 'github', name: 'GitHub', says: '<b>GitHub, set up once.</b> Every session on every machine has it.' },
  { id: 'postgres', name: 'Postgres', only: 'acme-web', says: '<b>Postgres is only for acme-web.</b> The sessions in billing go without.' },
  { id: 'linear', name: 'Linear', says: '<b>Linear, signed in once.</b> No machine asks you again.' },
  { id: 'sentry', name: 'Sentry', says: '<b>Sentry brings errors and traces</b> to every session you have.' },
  { id: 'playwright', name: 'Playwright', says: '<b>Playwright drives a real browser</b> on each of your machines.' },
  { id: 'mcp', name: 'Your own MCP', says: '<b>Any HTTP or stdio server.</b> Yours reaches as far as theirs.' },
];
const YOURS = { on: '<b>This session has it too.</b> The others stay as they are.', off: '<b>Not in this session.</b> The others stay as they are.' };
const GARDENS = [
  { name: 'MacBook Pro', flowers: [['claude', 'acme-web'], ['codex', 'acme-web'], ['antigravity', 'docs']] },
  { name: 'vps-fra', flowers: [['antigravity', 'billing'], ['claude', 'acme-web'], ['codex', 'billing']] },
  { name: 'Sandbox', flowers: [['opencode', 'acme-web'], ['claude', 'acme-web']] },
];
const FIRST = 1, NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
const wet = (tap, project) => !TAPS[tap].only || TAPS[tap].only === project;
const petals = Array.from({ length: 9 }, (_, i) => `<ellipse cx="50" cy="24" rx="11.5" ry="20" transform="rotate(${i * 40} 50 50)"/>`).join('');
const flower = ([agent, project], where) => `<li><button type="button" aria-pressed="${wet(FIRST, project)}" data-of="${agent}" data-in="${project}" aria-label="${NAMES[agent]}, ${project}, on ${where}"><svg viewBox="0 0 100 190" aria-hidden="true"><g class="s"><path class="t" d="M50 50C54 96 46 140 50 190"/><path class="v" d="M50 142c-6-22-24-28-40-26 4 20 20 30 40 26zM50 122c4-20 20-28 38-26-2 20-18 30-38 26z"/><g class="p">${petals}<circle cx="50" cy="50" r="22"/></g></g></svg><i class="gd__m">${logo(agent)}</i><span>${project}</span></button></li>`;

export const html = `<div class="gd"><canvas aria-hidden="true"></canvas>
  <div class="gd__b"><div class="gd__t" aria-hidden="true"><svg viewBox="0 0 150 200"><path class="w" d="M96 20h34v12H96zM108 32h10v22h-10z"/><path class="i" d="M0 74h84V58c0-8 6-12 14-12h30c8 0 14 6 14 14v20c0 34-24 34-24 60v14H96v-20c0-22 12-26 12-36H0z"/><path class="n" d="M88 148h38v12H88z"/></svg>${sign(TAPS[FIRST].id, 26).replace('<i class="pl-m"', '<i')}</div>
    ${GARDENS.map((g) => `<section aria-label="${g.name}"><ul>${g.flowers.map((f) => flower(f, g.name)).join('')}</ul><p><b>${g.name}</b></p></section>`).join('')}</div>
  <div class="gd__f"><div class="pl-k" role="group" aria-label="MCP server">${TAPS.map((x, i) => `<button type="button" aria-pressed="${i === FIRST}">${sign(x.id, 18)}${x.name}</button>`).join('')}</div>${line([...TAPS.map((x) => x.says), YOURS.on, YOURS.off], FIRST)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gd'), canvas = el.querySelector('canvas'), wheel = el.querySelector('.gd__t'), taps = [...el.querySelectorAll('.gd__f button')], flowers = [...el.querySelectorAll('.gd__b button')], says = el.querySelector('.pl-s span');
  let at = FIRST, held = false, since = 9, spots = [], W = 0, ground = 0, order = 0, spout = 0;
  const turn = (i) => { at = i; since = 0; press(taps, i); flowers.forEach((f) => f.setAttribute('aria-pressed', String(wet(i, f.dataset.in)))); speak(says, TAPS[i].says, held); wheel.style.setProperty('--turn', `${++order * 180}deg`); wheel.querySelector('i').innerHTML = taps[i].firstElementChild.innerHTML; };
  taps.forEach((b, i) => { b.onclick = () => { held = true; turn(i); }; });
  flowers.forEach((f) => { f.onclick = () => { held = true; const on = f.getAttribute('aria-pressed') !== 'true'; f.setAttribute('aria-pressed', String(on)); speak(says, YOURS[on ? 'on' : 'off'], true); scene.redraw(); }; });
  const scene = {
    el, canvas, still: 6, threshold: 0.25,
    layout(w, h) {
      W = w; const from = canvas.getBoundingClientRect(); ground = el.querySelector('.gd__b ul').getBoundingClientRect().bottom - from.top - 44;
      const n = wheel.querySelector('.n').getBoundingClientRect(); spout = n.left + n.width / 2 - from.left;
      spots = flowers.map((f) => { const r = f.querySelector('.gd__m').getBoundingClientRect(); return { f, x: r.left + r.width / 2 - from.left, y: r.top + r.height / 2 - from.top, shown: r.width > 0, amount: f.getAttribute('aria-pressed') === 'true' ? 1 : 0 }; });
    },
    frame(c, t, dt) {
      since += dt;
      if (!held && !STILL && since > 6.5) turn((at + 1) % TAPS.length);
      const reach = STILL ? W : (since - 0.35) * W * 0.9;
      c.lineCap = 'round'; c.strokeStyle = '#2f7552'; c.lineWidth = 7; c.beginPath(); c.moveTo(spout, ground + 11); c.lineTo(W, ground + 11); c.stroke();
      if (STILL || since > 0.35) { const top = ground - 30; c.strokeStyle = 'rgba(255,255,255,.92)'; c.lineWidth = 9; c.beginPath(); c.moveTo(spout, top); c.lineTo(spout, ground + 4); c.stroke(); c.strokeStyle = 'rgba(120,190,215,.7)'; c.lineWidth = 2; c.setLineDash([9, 11]); c.lineDashOffset = -t * 90; c.beginPath(); c.moveTo(spout + 1, top); c.lineTo(spout + 1, ground + 3); c.stroke(); c.setLineDash([]); }
      spots.forEach((s, n) => {
        if (!s.shown) return;
        const on = s.f.getAttribute('aria-pressed') === 'true' && reach > s.x, x0 = s.x - 58, y0 = ground - 14, top = s.y - 92;
        s.amount = STILL ? +on : clamp(s.amount + (on ? dt * 1.4 : -dt * 2.6)); s.f.toggleAttribute('data-wet', s.amount > 0.55);
        c.fillStyle = '#0c3428'; c.beginPath(); c.roundRect(x0 - 3, y0, 6, 28, 3); c.roundRect(x0 - 8, y0 - 5, 16, 9, 4); c.fill();
        if (s.amount <= 0) return;
        // Five jets thrown up beside the flower, coming down on it and around it.
        for (let i = 0; i < 60; i++) {
          if (hash(i, 11) > s.amount) continue;
          const jet = i % 5, k = (t * 0.62 + Math.floor(i / 5) / 12 + jet * 0.017) % 1, far = 58 + (jet - 1.6) * 25, high = (y0 - top) * (0.9 + jet * 0.045);
          const x = x0 + far * k, y = y0 - 6 - high * 4 * k * (1 - k), vx = far, vy = -high * 4 * (1 - 2 * k), len = 11 / Math.hypot(vx, vy);
          c.strokeStyle = 'rgba(255,255,255,.95)'; c.lineWidth = 2.8; c.beginPath(); c.moveTo(x, y); c.lineTo(x - vx * len, y - vy * len); c.stroke();
          if (k > 0.94) { c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 1.4; c.beginPath(); c.ellipse(x, ground + 1, 60 * (k - 0.92), 1.8, 0, 0, TAU); c.stroke(); }
        }
      });
    },
  };
  return run(scene);
}
