// Seven checks on a wall, and an agent asleep under them. A line of code goes along the checks all night. When one turns red the agent
// jumps out of bed, reads the log, mends it and goes back to sleep; while all are green nobody wakes it. Press a check to break it.
import { facts, mark } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';

const CHECKS = [['lint', 'Unused import in cart.ts'], ['types', 'total is a string here'], ['test (ubuntu)', 'Expected 12.40, got 12.4'], ['test (windows)', 'A path with a backslash'], ['build', 'Missing file: receipt.css'], ['links', '/help/returns is gone'], ['smoke tests', 'The cart page answers 500']];
const cloud = '<a href="/features/always-on">wake a configured target when your laptop is closed</a>';

export const html = `<div class="ck" data-s="sleep"><div class="ck__r" role="group" aria-label="Checks on pull request 2481. Press one to break it.">${CHECKS.map(([c]) => `<button type="button" aria-pressed="false">${c}</button>`).join('')}<i class="ck__eye" aria-hidden="true"></i></div>
  <div class="ck__f" aria-hidden="true"><div class="ck__bed"><i></i><i></i><i></i></div><div class="ck__a">${mark('claude')}<span>z</span><span>z</span><span>z</span></div><p class="ck__log">${CHECKS[2][1]}</p></div>
  <p class="ck__e" aria-live="polite"><b class="tnum">0 agent turns.</b> <span>All green, and nobody was woken. Press a check to break it.</span></p>
  ${facts([
    ['Open an investigation when a check fails', 'Bind the <b>Investigate a failing PR check</b> starter to GitHub check outcomes on the pull requests you watch. Approve the check’s exact PR head before Happier prepares its checkout at that commit.'],
    ['It starts with the evidence', 'The Run on build-1 begins with the failing job’s log and annotations, for example test (ubuntu) on 9f3b2c1, and can hand over to a session.'],
    ['Run a deterministic check before starting an agent turn', 'Filter the event before starting a machine, or run a read-only check on that machine when the data is private. When nothing matches, or nothing changed since last time, Happier skips quietly and leaves the reason in History.'],
    ['On your machine, day and night', `Run triggers on your own online machine at no platform cost, or let Happier Cloud receive webhooks and ${cloud}. Start from a schedule, or from a repo or server event.`]])}</div>`;

const WAKE = 0.5, WALK = 0.9, READ = 2.6, HOME = 1; // seconds to get up, to walk over, to read and mend, to walk back
export function mount(host) {
  const el = host.querySelector('.ck'), buttons = [...el.querySelectorAll('.ck__r button')], floor = el.querySelector('.ck__f'), agent = el.querySelector('.ck__a'), log = el.querySelector('.ck__log'), eye = el.querySelector('.ck__eye'), [turns, says] = el.querySelector('.ck__e').children;
  let queue = [], doing = -1, phase = 'sleep', since = 0, used = 0, broken = 3, order = 2;
  const go = (name) => { phase = name; since = 0; el.dataset.s = name; };
  const red = (i, on) => buttons[i].setAttribute('aria-pressed', String(on));
  /** The agent stands below the check it is working on; on a phone, where the checks are a block, it sits on the check itself. */
  function stand(i) {
    const b = buttons[i].getBoundingClientRect(), f = floor.getBoundingClientRect(), wall = innerWidth >= 820, x = clamp(b.x + b.width / 2 - f.x, 60, f.width - 60);
    agent.style.transform = wall ? `translate(${x}px, ${b.bottom - f.y + 54}px)` : `translate(${b.right - f.x - 8}px, ${b.y - f.y + 4}px) scale(.6)`;
    log.style.transform = wall ? `translate(${clamp(x + 44, 0, f.width - log.offsetWidth - 4)}px, ${b.bottom - f.y + 34}px)` : `translate(${(f.width - log.offsetWidth) / 2}px, 26px)`;
  }
  const lie = () => { agent.style.transform = ''; };
  const count = () => set(turns, `${used} agent ${used === 1 ? 'turn' : 'turns'}.`);
  function next() { doing = queue.shift(); used += 1; count(); set(log, CHECKS[doing][1]); set(says, `${CHECKS[doing][0]} failed. An agent reads the log.`); stand(doing); go('walk'); }
  function mend() { red(doing, false); if (queue.length) next(); else { doing = -1; set(says, 'Mended, and back to sleep.'); lie(); go('home'); } }
  const scene = timeline({ el, still: 1, frame(t, dt) {
    if (STILL) return; since += dt; const k = (t * 0.16) % 1; eye.style.left = `${k * 100}%`;
    if (phase === 'sleep' && t > broken) { broken = 1e9; const i = [2, 5, 0, 4, 6, 1, 3][order++ % 7]; red(i, true); queue.push(i); }
    if (phase === 'sleep' && queue.length) go('wake'); if (phase === 'wake' && since > WAKE) next(); if (phase === 'walk' && since > WALK) go('read'); if (phase === 'read' && since > READ) mend(); if (phase === 'home' && since > HOME) { go('sleep'); broken = t + 6.5; } if (phase === 'sleep' && since > 2.4 && !queue.length && used) set(says, 'All green. Not a word.');
  } });
  buttons.forEach((b, i) => { b.onclick = () => {
    const was = b.getAttribute('aria-pressed') === 'true'; if (was && i === doing) return; red(i, !was); broken = scene.t + 14; if (was) queue = queue.filter((x) => x !== i); else queue.push(i);
    if (STILL) { if (queue.length) { doing = queue.at(-1); used = queue.length; stand(doing); set(log, CHECKS[doing][1]); set(says, `${CHECKS[doing][0]} failed. An agent reads the log.`); go('read'); } else { doing = -1; used = 0; lie(); set(says, 'All green. Not a word.'); go('sleep'); } count(); }
  }; });
}
