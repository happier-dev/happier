// A whole company from above, desk after desk to both edges. IT changes one line in one file, and screen after screen takes it over: each rule has
// a colour, and a screen shows the rules that hold on it. In front, the file as it is and the settings of one of those computers, as the app shows
// them. Kevin's own laptop, the pink one, has no policy file and stays as he likes it.
import * as A from '../../engines/aui.js';
import { STILL, hash, isDark, timeline } from '../scene.js';
import { say, tell } from './parts.js';

const ORG = 'Northstar', ALL = 312;
/** [colour, what a press is called, the line in the file, the row in the app, its value when IT decides, and what stands there otherwise] */
const RULES = [
  ['#6fb4ff', 'Lock the Home', '"home": { "url": "https://home.northstar.example", "locked": true }', ['globe', 'Happier Home'], 'home.northstar.example', 'Choose a Home'],
  ['#ffc35c', 'Allow two agents', '"allowedAgents": ["claude", "codex"]', ['sparkle', 'Agents'], 'Claude Code, Codex', 'All agents'],
  ['#8fdc8a', 'Set the highest permission mode', '"permissionCeiling": "acceptEdits"', ['shield', 'Highest permission mode'], 'Accept edits', 'No limit'],
  ['#ff93b0', 'Turn voice off', '"deny": ["voice"]', ['phone', 'Voice'], 'Off', 'On'],
];
const line = (i, before, after) => `<button type="button" role="switch" aria-checked="true" aria-label="${RULES[i][1]}" style="--c:${RULES[i][0]}"><i></i><code>${before}<s>${RULES[i][2]}</s>${after}</code></button>`;
const FILE = `<div class="en-ro__f"><p><b>policy.json</b><span>Your policy. Press a line.</span></p><pre><code>{ "schemaVersion": 4, "organization": "${ORG}",</code>${line(0, '  ', ',')}<code>  "limits": {</code>${line(1, '    ', ',')}${line(2, '    ', '')}<code>  },</code>${line(3, '  "features": { ', ' } }')}</pre></div>`;
const APP = `<div class="en-ro__a">${A.sheet('Settings', 'On every one of these computers', A.group({ rows: RULES.map(([c, , , [g, title], value, free], i) => A.row({ g, title, attrs: `data-rule="${i}" style="--c:${c}"`, right: `<span class="en-ro__v"><span data-is="on">${A.locked(value, ORG)}</span><span data-is="off">${A.field(free)}</span></span>` })) }))}</div>`;
const COUNT = ['No', 'One', 'Two', 'Three', 'Four'];
const SAYS = COUNT.map((n, i) => (i ? `<b>${n} ${i > 1 ? 'rules' : 'rule'} on ${ALL} computers.</b> Each says who set it. Kevin’s own laptop has no file, so there your Home and your Teams decide.` : `<b>No rules on ${ALL} computers.</b> Everybody sets up Happier for themselves.`));

export const html = `<div class="en en-ro"><div class="en-ro__s"><canvas aria-hidden="true"></canvas><div class="en-ro__c">${FILE}${APP}</div></div>${say(SAYS[4], SAYS)}</div>`;

const W = 74, H = 52, SPREAD = 0.95;
export function mount(host) {
  const el = host.querySelector('.en-ro'), canvas = el.querySelector('canvas'), c = canvas.getContext('2d'), told = el.querySelector('.en-say span'), lines = [...el.querySelectorAll('[role="switch"]')], rows = [...el.querySelectorAll('[data-rule]')];
  // What the file said before, what it says, and when it was sent. A screen changes when the wave gets there.
  let was = [1, 1, 1, 0], is = [1, 1, 1, 1], sent = STILL ? -9 : 0.5, now = 0, desks = [], back = null, w = 0, h = 0, d = 1, held = false, demo = 0, theme = null;
  const lay = () => {
    const r = canvas.getBoundingClientRect(); w = r.width; h = r.height; d = Math.min(2, devicePixelRatio || 1); canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); desks = [];
    for (let j = 0, y = 30; y < h + H; j++, y += H) for (let i = -1; i < w / W + 1; i++) { const x = i * W + (j % 2) * (W / 2) + 20; desks.push({ x, y, n: j * 91 + i, late: (Math.hypot(x - w / 2, (y - h * 0.4) * 1.7) / Math.hypot(w / 2, h)) * SPREAD + hash(j * 91 + i, 3) * 0.16 }); }
    const own = desks.filter((q) => q.x > 26 && q.x < w - 60 && q.y > h - 84 && q.y < h - 26).sort((a, b) => Math.abs(a.x - w * 0.12) - Math.abs(b.x - w * 0.12))[0]; if (own) own.kevin = true;
    theme = null;
  };
  /** Everything but the screens, drawn once: a desk, somebody at it, the back of a chair. */
  const furnish = () => {
    theme = isDark(); back = document.createElement('canvas'); back.width = canvas.width; back.height = canvas.height; const b = back.getContext('2d'); b.setTransform(d, 0, 0, d, 0, 0);
    b.fillStyle = theme ? '#1d2230' : '#dfe4ea'; b.fillRect(0, 0, w, h);
    for (const { x, y, n } of desks) {
      const skin = ['#f3cfb3', '#c98a5e', '#8a5636', '#e8b893'][Math.abs(n) % 4], hair = ['#3b2a20', '#1d1a1c', '#a0673a', '#c9a24f', '#8d8a88'][Math.abs(n * 3) % 5], cloth = ['#c9764f', '#5d8f5a', '#4f7fae', '#b58a35', '#9a5f86', '#7a6fb5'][Math.abs(n * 7) % 6];
      b.fillStyle = theme ? '#3a3f52' : '#f8f5ef'; b.beginPath(); b.moveTo(x - 24, y); b.lineTo(x + 24, y); b.lineTo(x + 30, y + 14); b.lineTo(x - 30, y + 14); b.fill(); b.fillStyle = theme ? '#2a2f3f' : '#cfc8bb'; b.fillRect(x - 30, y + 14, 60, 3);
      if (hash(n, 5) > 0.1) { b.fillStyle = cloth; b.beginPath(); b.ellipse(x, y + 29, 12, 9, 0, 0, 7); b.fill(); b.fillStyle = skin; b.beginPath(); b.arc(x, y + 19, 6, 0, 7); b.fill(); b.fillStyle = hair; b.beginPath(); b.arc(x, y + 20.5, 6.4, 0, Math.PI); b.fill(); }
      else { b.fillStyle = theme ? '#4a5066' : '#aab3c0'; b.beginPath(); b.ellipse(x, y + 24, 9, 6, 0, 0, 7); b.fill(); }
      if (hash(n, 8) > 0.72) { b.fillStyle = '#e9e2d4'; b.fillRect(x + 16, y + 4, 5, 6); } else if (hash(n, 8) < 0.12) { b.fillStyle = '#5a9a62'; b.beginPath(); b.arc(x - 18, y + 1, 5, 0, 7); b.fill(); }
    }
  };
  const draw = () => {
    if (!w) return; if (theme !== isDark()) furnish(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(back, 0, 0); c.setTransform(d, 0, 0, d, 0, 0);
    for (const q of desks) {
      const { x, y } = q, k = now - sent - q.late, on = k > 0 ? is : was, wakes = k > 0 && k < 0.22;
      c.fillStyle = q.kevin ? '#ff5fa2' : '#15171f'; c.fillRect(x - 15, y - 15, 30, 20);
      if (q.kevin) { c.fillStyle = '#fff3a8'; c.fillRect(x - 11, y - 11, 7, 6); c.fillStyle = '#8fe3ff'; c.beginPath(); c.arc(x + 6, y - 5, 4, 0, 7); c.fill(); c.font = '500 14px Inter, sans-serif'; const t = 'Kevin’s own'; const m = c.measureText(t).width; c.fillStyle = '#fff'; c.beginPath(); c.roundRect(x - m / 2 - 8, y - 42, m + 16, 22, 7); c.fill(); c.fillStyle = '#25202b'; c.fillText(t, x - m / 2, y - 26); continue; }
      if (wakes) { c.fillStyle = '#f4f7ff'; c.fillRect(x - 13, y - 13, 26, 16); continue; }
      RULES.forEach(([colour], i) => { c.fillStyle = on[i] ? colour : '#333847'; c.fillRect(x - 13 + i * 6.7, y - 13, 5.9, 16); });
    }
  };
  const show = () => { lines.forEach((b, i) => { b.setAttribute('aria-checked', String(Boolean(is[i]))); rows[i].toggleAttribute('data-off', !is[i]); }); tell(told, SAYS[is.reduce((a, b) => a + b, 0)]); };
  const change = (i, v) => { was = STILL ? is : [...is]; is = [...is]; is[i] = v; sent = now; show(); };
  // Until somebody takes over, IT changes its mind about one line at a time.
  const scene = timeline({ el, frame(t) { now = t; if (!STILL && !held && t - sent > (demo ? 3.4 : 2.6)) { const i = [3, 3, 1, 1][demo++ % 4]; change(i, is[i] ? 0 : 1); } draw(); } });
  lines.forEach((b, i) => { b.onclick = () => { held = true; if (STILL) sent = -9; change(i, is[i] ? 0 : 1); if (STILL) sent = -9; scene.redraw(); }; });
  let timer = 0; addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => { lay(); scene.redraw(); }, 120); }); lay(); show(); scene.redraw();
}
