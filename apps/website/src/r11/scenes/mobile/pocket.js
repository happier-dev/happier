// Your pocket, sewn from the work itself: every agent pulls a thread through the cloth, from edge to edge, and none of it makes a sound.
// One of them needs you. The phone buzzes and comes up with that one question; answer it and it goes back down.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, bitmap, clamp, ease, hash, run, set } from '../scene.js';

const ASKS = [
  { agent: 'claude', name: 'Ship billing retries', ask: 'Allow running pnpm prisma migrate deploy?', no: 'Deny', yes: 'Allow once', done: ['Denied. Claude carries on without it.', 'Allowed. Claude runs the migration.'] },
  { agent: 'codex', name: 'Rye & Co. storefront', ask: 'Put version 43 live?', no: 'Later today', yes: 'Approve', done: ['It asks again later today.', 'Approved. Version 43 goes live.'] },
  { agent: 'antigravity', name: 'Webhook retries', ask: 'How long should a delivery stay claimed?', no: '24 hours', yes: '7 days', done: ['24 hours it is. Antigravity goes on.', '7 days it is. Antigravity goes on.'] },
];
const THREAD = { claude: '#f0a07c', codex: '#ffffff', antigravity: '#9db4ff', opencode: '#d9d3c4', cursor: '#cfd6e6' };
const CREW = ['codex', 'opencode', 'claude', 'cursor', 'antigravity', 'claude', 'codex', 'opencode', 'antigravity', 'cursor'];
/** The one with a question reaches the pocket, the phone comes up, and without an answer from you it answers itself. */
const ARRIVES = 3, PATIENCE = 7.5, READ = 2, LEAVES = 3.4, STITCH = 15, LANE = 46;
/** A lane is longer than the screen, so a thread leaves on the right before it comes back on the left. */
const LONGEST = (w, small) => (small ? 0.66 : 0.28) * w + 60;
const label = (a) => `${mark(a.agent)}<span><small>${a.name.replace('&', '&amp;')}</small><b>${a.ask}</b></span>`;

export const html = `<div class="pk"><canvas class="pk__c" aria-hidden="true"></canvas>
  <div class="pk__in"><div class="pk__ph"><p class="pk__isl" aria-hidden="true"></p><div class="pk__n"><p class="ed-reserve"><span data-say>${label(ASKS[0])}</span>${reserveHTML(ASKS.map(label))}</p><p class="pk__b"><button type="button">${ASKS[0].no}</button><button type="button">${ASKS[0].yes}</button></p><p class="pk__ok" aria-live="polite"></p></div></div></div>
  <div class="pk__f"><svg viewBox="0 0 372 250" preserveAspectRatio="none" aria-hidden="true"><defs><pattern id="pk-weave" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M-1 5 5 -1M2 8 8 2" stroke="#fff" stroke-opacity=".07"/></pattern></defs><path class="pk__sh" d="M4 2C60 26 312 26 368 2L362 196Q361 208 350 214L198 246Q186 250 174 246L22 214Q11 208 10 196Z"/><path fill="url(#pk-weave)" d="M4 2C60 26 312 26 368 2L362 196Q361 208 350 214L198 246Q186 250 174 246L22 214Q11 208 10 196Z"/><g class="pk__st"><path d="M9 12C64 35 308 35 363 12"/><path d="M10 19C66 42 306 42 362 19"/><path d="M12 24 18 194Q19 203 28 207L176 238Q186 241 196 238L344 207Q353 203 354 194L360 24"/><path d="M19 28 25 191Q26 198 33 200L178 231Q186 233 194 231L339 200Q346 198 347 191L353 28"/></g><g class="pk__rv"><circle cx="15" cy="13" r="5"/><circle cx="357" cy="13" r="5"/></g></svg>
  <p class="pk__w"><b class="tnum" data-n>214</b> steps done since you left</p><p class="pk__q">1 question for you</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pk'), phone = el.querySelector('.pk__ph'), say = el.querySelector('[data-say]'), card = el.querySelector('.pk__n'), ok = el.querySelector('.pk__ok'), buttons = [...el.querySelectorAll('button')], count = el.querySelector('[data-n]'), waiting = el.querySelector('.pk__q');
  let logos = {}, W = 0, H = 0, lanes = [], turn = 0, shown = 0, asked = 0, answered = 0, now = 0, how = 1, edge = 0, middle = 0;
  const show = (i) => { shown = i; const a = ASKS[i]; say.innerHTML = label(a); set(buttons[0], a.no); set(buttons[1], a.yes); };
  /** A thread between two places, in stitches that stay where they were sewn. */
  const sew = (c, from, to, y, hue, alpha) => { c.strokeStyle = hue; for (let x = Math.ceil(from / STITCH) * STITCH; x < to; x += STITCH) { const age = clamp((x - from) / 150); if (age <= 0) continue; c.globalAlpha = alpha * age; c.beginPath(); c.moveTo(x, y); c.lineTo(Math.min(to, x + 9), y); c.stroke(); } };
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.2, still: ARRIVES + 1.4,
    async layout(w, h, small, dpr) {
      W = w; H = h; middle = el.querySelector('.pk__f').offsetTop + 74; edge = w / 2 - el.querySelector('.pk__f').offsetWidth / 2;
      const rows = Math.ceil((h - 60) / LANE), each = small ? 1 : 2;
      lanes = Array.from({ length: rows * each }, (_, n) => { const i = n % rows, lap = Math.floor(n / rows); return { y: 44 + i * LANE, agent: CREW[(i + lap * 3) % CREW.length], speed: 17 + hash(i, 2) * 22, at: (hash(i, 7) + lap / each) * (w + LONGEST(w, small)), long: (small ? 0.5 : 0.13) * w + hash(n, 4) * w * 0.12 }; }).filter((l) => Math.abs(l.y - middle) > 18);
      logos = Object.fromEntries(await Promise.all(Object.entries(THREAD).map(async ([id, hue]) => [id, await bitmap(id, Math.round(22 * dpr), hue)])));
    },
    frame(c, t, dt) {
      now = t;
      if (!STILL && !asked && t - turn > ARRIVES) asked = t;
      if (STILL && !answered) asked = Math.max(asked, 0.01);
      if (!STILL && asked && !answered && t > asked + PATIENCE) { answered = t; how = 1; }
      const gone = answered ? t - answered : 0, a = ASKS[shown];
      if (!STILL && gone > READ + LEAVES) { turn = t; asked = answered = 0; show((shown + 1) % ASKS.length); }
      // The crowd: one thread a lane, round and round.
      c.lineWidth = 2.4; c.lineCap = 'round';
      for (const l of lanes) {
        l.at += l.speed * dt; const lap = W + LONGEST(W, W < 820), x = (l.at % lap) - 30;
        sew(c, x - l.long, x - 16, l.y, THREAD[l.agent], 0.6); c.globalAlpha = 0.95; c.drawImage(logos[l.agent], x - 11, l.y - 11, 22, 22);
      }
      // The one with the question: up to the pocket, and on again from its other side.
      const reach = edge - 4, x = answered && gone > READ * 0.6 ? W - edge + ease((gone - READ * 0.6) / LEAVES) * edge * 1.1 : reach * (asked ? 1 : (t - turn) / ARRIVES);
      sew(c, x - W * 0.42, Math.min(x - 16, W), middle, THREAD[a.agent], 1); c.globalAlpha = 1; if (x < reach || x > W - edge) c.drawImage(logos[a.agent], x - 13, middle - 13, 26, 26);
      c.globalAlpha = 1;
      const up = asked ? Math.min(ease((t - asked) / 0.5), 1 - ease((gone - READ) / 0.5)) : 0, k = STILL ? 1 : up, buzz = !STILL && asked && !answered && t - asked < 1.1 ? Math.sin((t - asked) * 70) * 2.2 * (1 - (t - asked) / 1.1) : 0;
      phone.style.transform = `translate(${buzz.toFixed(1)}px, ${((1 - k) * 78).toFixed(2)}%)`;
      card.dataset.s = answered ? 'done' : 'ask'; set(ok, answered ? a.done[how] : ''); buttons.forEach((b) => { b.inert = !!answered || k < 0.6; });
      set(count, String(214 + Math.floor(t * 1.4))); set(waiting, answered ? 'Nothing needs you' : asked ? '1 question for you' : 'Nothing needs you');
    },
  };
  run(scene);
  buttons.forEach((b, i) => { b.onclick = () => { how = i; answered = now; scene.redraw(); }; });
}
