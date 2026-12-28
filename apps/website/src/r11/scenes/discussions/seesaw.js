// Tabs or spaces, on a seesaw. Everybody who has an argument sits down with it, round by round; somebody changes their mind and walks
// over; in the last round nobody has anything to add, and the debate ends. Sit down yourself and it is decided: you weigh more than
// all of them together.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { CAST, bubble, bubbleHTML, sit } from './cast.js';

const [TABS, SPACES] = [-1, 1], SIDES = { [TABS]: 'Tabs', [SPACES]: 'Spaces' };
/** One line after another: [round, who, where they sit from then on, what they say]. */
const SAID = [
  [1, 'codex', TABS, 'One key, one step. Done.'], [1, 'claude', SPACES, 'Spaces look the same everywhere.'], [1, 'opencode', TABS, 'With tabs, everybody picks their own width.'], [1, 'antigravity', SPACES, 'I counted. 412 files here already have spaces.'],
  [2, 'opencode', SPACES, '412? All right, I’m walking over.'], [2, 'codex', TABS, 'I still like my tabs.'],
  [3, 'claude', SPACES, 'The formatter can do it. Nobody presses anything.'], [3, 'codex', SPACES, 'Then I don’t mind at all.'],
  [4, 'antigravity', SPACES, 'Pass.'], [4, 'claude', SPACES, 'Nothing to add.'], [4, 'opencode', SPACES, 'Pass.'], [4, 'codex', SPACES, 'Pass. Nice view from here.'],
];
const DIGEST = ['', 'Round 1. Two for tabs, two for spaces.', 'Round 2. OpenCode changes its mind.', 'Round 3. And so does Codex.', 'Round 4. Everyone passed, so the debate ended.'], MINE = (side) => `You sat down on ${SIDES[side].toLowerCase()}. Decided.`;
const WHO = ['codex', 'opencode', 'claude', 'antigravity', 'maya'], YOU = 4;
const sign = (side) => `<button type="button" class="dse__i" data-side="${side}" aria-pressed="false"><b>${SIDES[side]}</b><span>Sit down here</span></button>`;
export const html = `<div class="dse"><div class="dse__r"><svg class="dse__l" viewBox="0 0 1600 200" preserveAspectRatio="none" aria-hidden="true"><path d="M0 90C240 10 460 20 720 80s520 40 880-30v150H0z" class="far"/><path d="M0 150c300-60 620-50 900-14s460 20 700-20v84H0z" class="near"/></svg><i class="dse__o" aria-hidden="true"></i>
  <svg class="dse__f" viewBox="0 0 120 100" aria-hidden="true"><path d="M60 8L104 100H16z" fill="#b8433a"/><path d="M60 8L104 100H76L52 24z" fill="#97332c"/></svg><i class="dse__p" aria-hidden="true"></i>${sign(TABS)}${sign(SPACES)}<ul>${WHO.map((id) => `<li data-who="${id}"${id === 'maya' ? ' data-you' : ''}>${sit(id)}</li>`).join('')}</ul>${bubbleHTML('opencode', SAID[4][3])}</div>
  <div class="dse__t"><p class="ed-reserve"><span aria-live="polite">${DIGEST[2]}</span>${reserveHTML([...DIGEST.slice(1), MINE(TABS), MINE(SPACES)])}</p><p><button type="button" data-pause>Pause</button><button type="button" data-next>Another round</button></p></div></div>`;

const LINE = 2.3, SHORT = 1.05, GO = 0.85;
export function mount(host) {
  const el = host.querySelector('.dse'), room = el.querySelector('.dse__r'), plank = el.querySelector('.dse__p'), say = el.querySelector('.dse__t span'), [hold, next] = el.querySelectorAll('.dse__t button'), signs = [...el.querySelectorAll('.dse__i')], dolls = Object.fromEntries([...el.querySelectorAll('li')].map((li) => [li.dataset.who, li])), talk = bubble(room);
  const now = Object.fromEntries(WHO.map((id) => [id, { side: 0, p: 0, from: 0, k: 1, in: 0 }])); let n = -1, left = 0, you = 0, wait = 0, paused = false, tilt = 0, speed = 0, words = null;
  /** Everybody's place on the plank, -1 to 1: the first to sit down on a side has the outermost seat. */
  const place = (id) => { const side = now[id].side, order = WHO.filter((x) => now[x].side === side).sort((a, b) => now[a].in - now[b].in); return side * (0.95 - order.indexOf(id) * (innerWidth < 820 ? 0.215 : 0.205)); };
  const move = (id, side) => { const d = now[id]; if (d.side === side) return; d.from = d.side ? d.p : side * 1.35; d.new = !d.side; d.side = side; d.in = performance.now() + n; d.k = STILL ? 1 : 0; };
  const line = (i) => { n = i; if (i === 0) WHO.slice(0, 4).forEach((id) => { now[id].side = 0; }); const [round, who, side, text] = SAID[i]; if (i === 0 || !now[who].side || now[who].side !== side) move(who, side); words = [who, CAST[who].name, text]; left = round === 4 ? SHORT : LINE; const ends = !SAID[i + 1] || SAID[i + 1][0] !== round; if (ends) { set(say, DIGEST[round]); left += round === 4 ? 4 : 0.5; } else if (round === 1 && i === 0) set(say, DIGEST[1]); set(next, i === SAID.length - 1 ? 'Start over' : 'Another round'); };
  /** To the first line of the next round. */
  const skip = () => { const round = SAID[Math.max(n, 0)][0], i = SAID.findIndex((s) => s[0] > round); return i < 0 ? 0 : i; };
  function draw(dt) {
    const W = room.offsetWidth, H = room.offsetHeight, half = Math.min(W * (W < 820 ? 0.43 : 0.34), 540), up = Math.min(104, half * 0.42), most = Math.asin((up - 12) / half), pull = WHO.reduce((sum, id) => sum + (now[id].side ? now[id].p * (id === 'maya' ? 7 : 1) * (now[id].new ? ease(now[id].k * 4 - 3) : 1) : 0), 0), goal = clamp(pull * 0.55, -1, 1) * most;
    // The plank swings and settles; on the ground it bumps.
    if (STILL) tilt = goal; else { speed += (goal - tilt) * 46 * dt; speed *= Math.exp(-3.4 * dt); tilt += speed * dt; if (Math.abs(tilt) > most) { tilt = Math.sign(tilt) * most; speed *= -0.35; } }
    const ground = H - 58, py = ground - up; plank.style.width = `${half * 2 + 60}px`; plank.style.transform = `translate(-50%, 0) translateY(${py}px) rotate(${tilt}rad)`;
    WHO.forEach((id) => {
      const d = now[id], li = dolls[id]; if (!d.side) { li.style.opacity = 0; return; } d.k = Math.min(1, d.k + dt / GO); d.p = lerp(d.from, place(id), ease(d.k)); if (d.k >= 1) d.from = d.p;
      const x = d.p * half, hop = Math.sin(clamp(d.k) * Math.PI) * (d.new ? 130 : 46), y = py + x * Math.tan(tilt); li.style.opacity = d.new ? clamp(d.k * 5) : 1; li.style.transform = `translate(${(W / 2 + x * Math.cos(tilt)).toFixed(1)}px, ${(y - hop).toFixed(1)}px) rotate(${(tilt * 0.9).toFixed(3)}rad)`; li.style.zIndex = d.k < 1 ? 3 : 2;
    });
    signs.forEach((s) => { const side = +s.dataset.side; s.style.left = `${W / 2 + side * Math.min(half + 118, W / 2 - (W < 820 ? 70 : 92))}px`; });
    if (words && now[words[0]].k > 0.55) { WHO.forEach((id) => dolls[id].toggleAttribute('data-talk', id === words[0] && !paused)); talk.say(dolls[words[0]], words[1], words[2], 2, true); }
  }
  const pause = (v) => { paused = v; set(hold, v ? 'Go on' : 'Pause'); };
  hold.onclick = () => pause(!paused);
  next.onclick = () => { if (you) { sitDown(0); } line(skip()); if (STILL) { const round = SAID[n][0]; while (SAID[n + 1]?.[0] === round) line(n + 1); draw(0); } };
  function sitDown(side) {
    you = side; signs.forEach((s) => { const on = +s.dataset.side === side; s.setAttribute('aria-pressed', String(on)); set(s.lastElementChild, on ? 'Get up again' : 'Sit down here'); });
    if (side) { move('maya', side); words = ['maya', 'You', `Thank you, everybody. ${SIDES[side]}.`]; set(say, MINE(side)); wait = 6; } else { now.maya.side = 0; set(say, DIGEST[SAID[Math.max(n, 0)][0]]); words = null; talk.hide(); }
  }
  signs.forEach((s) => { s.onclick = () => { if (n < 0) line(0); sitDown(you === +s.dataset.side ? 0 : +s.dataset.side); if (STILL) draw(0); }; });
  if (STILL) for (let i = 0; i <= 5; i++) line(i);
  timeline({ el: room, still: 0, frame(t, dt) {
    if (STILL) { WHO.forEach((id) => { if (now[id].side) now[id].p = place(id); }); draw(0); return; }
    if (you) { wait -= dt; if (wait < 0) sitDown(0); } else if (!paused) { left -= dt; if (left <= 0) line((n + 1) % SAID.length); } draw(dt);
  } });
}
