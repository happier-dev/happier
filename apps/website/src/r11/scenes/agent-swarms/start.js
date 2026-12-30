// The moment in the app: you type /swarm, say what you want, and get a plan back. Around it sit all the agents you could use, and none
// of them moves. Press Start and only the first one gets up.
import { icon } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, ink, lerp, run, set } from '../scene.js';
import { MIX, hues, logos, token } from './crowd.js';

const JOB = 'Ship the new checkout', COMMANDS = [['/goal', 'Set what done means'], ['/swarm', 'This session leads: a goal, a first try and who works'], ['/crew', 'Choose who works']];
/** What the lead proposes. A row with several answers can be changed by pressing it. */
const PLAN = [
  ['Goal', 'All 24 test carts can pay, and nothing that works breaks.'],
  ['Proof', 'A report from another agent: 24 of 24.'],
  ['Goes first', 'Builder, with one cart', 'Nobody, start with everyone'],
  ['Then', 'Checkout crew, 5 agents', 'Release train, 10 agents', 'Only this session'],
  ['Runs on', 'devbox, in one worktree', 'MacBook Pro, in this folder'],
  ['Paid by', 'Your Claude and Codex plans', 'An API key you connected'],
];
const FOOT = { wait: 'Nothing runs until you press Start.', save: 'Saved as 3 tasks for later. Nothing runs.', go: 'Builder goes first. Everyone else waits for its result.', all: 'The crew starts together.', one: 'This session does it alone.' };

export const html = `<div class="sw-st"><canvas aria-hidden="true"></canvas><div class="sw-st__c">
  <p class="sw-st__q">${mark('claude')}<span><b>/swarm</b> <span>${JOB}</span></span><i aria-hidden="true">${icon('arrowUp', 16)}</i></p>
  <div class="sw-st__s"><ul class="sw-st__m card" data-away aria-hidden="true">${COMMANDS.map(([name, text], i) => `<li${i === 1 ? ' data-on' : ''}><b>${name}</b><span>${text}</span></li>`).join('')}</ul>
  <div class="sw-st__p card"><dl>${PLAN.map(([name, first, ...more]) => `<div><dt>${name}</dt><dd>${more.length ? `<button type="button"><span>${first}</span>${icon('chevD', 14)}</button>` : first}</dd></div>`).join('')}</dl>
  <div class="sw-st__f"><span role="status">${FOOT.wait}</span><button type="button">Save tasks</button><button type="button" class="go">Start</button></div></div></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-st'), canvas = el.querySelector('canvas'), typed = el.querySelector('.sw-st__q > span'), [cmd, job] = typed.children, menu = el.querySelector('.sw-st__m'), plan = el.querySelector('.sw-st__p'), rows = [...plan.querySelectorAll('dl > div')], foot = plan.querySelector('[role="status"]'), [save, start] = plan.querySelectorAll('.sw-st__f button');
  let W, H, marks, hue, live, seats = [], gone = 0, box, now = 0, state = 'wait', still = STILL; const picks = PLAN.map(() => 1);
  const T = { cmd: 0.5, job: 1.1, plan: 2.3 };
  rows.forEach((row, i) => { const b = row.querySelector('button'); if (b) b.onclick = () => { picks[i] = (picks[i] % (PLAN[i].length - 1)) + 1; set(b.firstElementChild, PLAN[i][picks[i]]); if (state === 'go') return; state = 'wait'; set(foot, FOOT.wait); }; });
  save.onclick = () => { if (state === 'go') return; state = 'save'; set(foot, FOOT.save); };
  start.onclick = () => { state = state === 'go' ? 'wait' : 'go'; gone = now; set(foot, state === 'wait' ? FOOT.wait : picks[3] === 3 ? FOOT.one : picks[2] === 2 ? FOOT.all : FOOT.go); set(start, state === 'go' ? 'Again' : 'Start'); save.style.visibility = state === 'go' ? 'hidden' : ''; if (STILL) scene.redraw(); };
  const scene = { el, canvas, still: 9, threshold: 0.35,
    async layout(w, h, phone, dpr) {
      W = w; H = h; hue = hues(el); live = token(el, '--live'); const r = canvas.getBoundingClientRect(), p = el.querySelector('.sw-st__c').getBoundingClientRect(); box = { l: p.left - r.left, r: p.right - r.left, t: plan.getBoundingClientRect().top - r.top };
      seats = []; const dx = 62, dy = 58, gap = 40;
      for (let y = 30, row = 0; y < H - 10; y += dy, row++) for (let i = 0; i < 40; i++) for (const side of [-1, 1]) { const x = side < 0 ? box.l - gap - i * dx - (row % 2) * dx / 2 : box.r + gap + i * dx + (row % 2) * dx / 2; if (x > -20 && x < W + 20) seats.push({ x, y, side, i, n: seats.length, e: MIX[Math.floor(hash(seats.length, 8) * MIX.length)] }); }
      const near = seats.filter((s) => s.i === 0 && s.side > 0); if (near.length) { const first = near[Math.min(near.length - 1, 4)]; first.first = true; first.e = 'codex'; }
      marks = await logos(MIX, 24 * dpr, hue);
    },
    frame(c, t) {
      now = t; const k = still ? 9 : t; cmd.textContent = '/swarm'.slice(0, Math.max(1, Math.round(clamp((k - 0.2) / T.cmd) * 6))); set(job, JOB.slice(0, Math.round(clamp((k - T.job) / 0.9) * JOB.length)));
      menu.toggleAttribute('data-away', k > T.job + 0.3); plan.toggleAttribute('data-away', k < T.plan); plan.inert = k < T.plan; rows.forEach((row, i) => { row.style.opacity = ease((k - T.plan - i * 0.22) / 0.4); });
      const go = state === 'go' ? (STILL ? 9 : t - gone) : 0, everyone = state === 'go' && picks[2] === 2 && picks[3] !== 3, alone = picks[3] === 3;
      for (const s of seats) {
        const up = go && !alone && (s.first || (everyone && s.i < 1)) ? ease((go - (s.first ? 0 : 0.2 + (s.n % 9) * 0.08)) / 0.5) : 0, breathe = STILL ? 0 : Math.sin(t * 1.3 + s.n * 1.7) * 1.2, size = lerp(20, 24, up), y = s.y + breathe * (1 - up) - Math.abs(Math.sin(clamp(go / 0.7) * Math.PI)) * 16 * up;
        c.globalAlpha = lerp(clamp(0.34 - s.i * 0.012, 0.14), 1, up); c.drawImage(marks[s.e], s.x - size / 2, y - size / 2, size, size);
        if (up > 0) { c.globalAlpha = up; c.strokeStyle = live; c.lineWidth = 1.5; c.beginPath(); c.arc(s.x, y, 20, 0, 7); c.stroke(); c.strokeStyle = ink(0.3); c.lineWidth = 1; c.beginPath(); c.moveTo(s.side > 0 ? box.r + 2 : box.l - 2, y); c.lineTo(s.x - s.side * 21, y); c.stroke(); }
      }
      c.globalAlpha = 1;
    } };
  return run(scene);
}
