// The garage. The door goes up, and there it all is: the drawings, the wet paint, two agents at work, the test stand, the one that is out on the hill
// already. A project is this room, not the drawing. A lamp slides to whatever you press and says what it is in Happier.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { DECIDED, DOOR, LAMP, RAIL, ROOM, THINGS, WORK } from './garage-art.js';
import { keys, says, stage, wide } from './parts.js';

export const NAME = 'sunday-racer';
const go = (href, text) => ` <a href="${href}">${text}</a>`;
export const LINES = {
  code: `<b>Its code.</b> The drawings hang on the wall. Read them, search them, change them.${go('#just-look', 'Have a look')}`,
  changes: `<b>What has changed.</b> The paint is still wet: it isn’t committed yet.${go('/features/files', 'See Files and Git')}`,
  sessions: `<b>Its conversations.</b> Everything you and your agents have said about it.${go('#sessions', 'See them together')}`,
  running: `<b>What is running.</b> The dev server turns. Try it before anybody sits on it.${go('#ports', 'See dev servers')}`,
  live: `<b>What is live.</b> The version before this one is on the hill, and people cheer.${go('/features/deployments', 'See Deployments')}`,
  data: `<b>Its data.</b> Open a jar and count: 4 wheels, 212 screws.${go('/features/databases', 'See Databases')}`,
  decided: `<b>What was decided, and why.</b> The next agent reads it first.${go('#memory', 'See what it remembers')}`,
  people: `<b>Who may do what.</b> It’s yours, until you hand somebody a helmet.${go('#who', 'See who sees what')}`,
};
const ALL = THINGS.map((t) => LINES[t.id]);
export const html = `<div class="ga" data-s="sessions">${stage('ga__s', `${wide('', 520, `${ROOM}${THINGS.map((t) => `<g transform="translate(${t.x} 0)"><g class="ga-t" data-t="${t.id}" style="transform-origin:0 ${t.y > 300 ? 432 : 150}px">${t.id === 'sessions' ? `<g transform="translate(14 0)">${WORK}</g>` : t.art}</g></g>`).join('')}${RAIL}<g class="ga-lamp" transform="translate(-14 0)">${LAMP}</g>`)}
  <ol class="ga__board" aria-hidden="true">${DECIDED.map((d) => `<li>${d}</li>`).join('')}</ol>${THINGS.map((t) => `<p class="ga__l" data-t="${t.id}" style="--x:${t.x}px;--y:${t.y}px" aria-hidden="true">${t.name}</p>`).join('')}
  ${says('Shorter springs?', -196, 268, { cls: 'ga__a' })}${says('It’s a sofa. It is a spring.', 178, 268, { side: 'l', cls: 'ga__b' })}
  <svg class="pj-bg ga__door" viewBox="-1300 0 2600 520" width="2600" height="520" aria-hidden="true">${DOOR(NAME)}</svg>`)}
  <div class="pj-f">${keys('What belongs to a project', THINGS.map((t) => t.name), 2)}<p class="ed-reserve"><span>${LINES.sessions}</span>${reserveHTML(ALL)}</p></div></div>`;

const TOUR = 2.7;
export function mount(host) {
  const el = host.querySelector('.ga'), pan = el.querySelector('.pj-w'), door = el.querySelector('.ga__door'), lamp = el.querySelector('.ga-lamp'), things = [...el.querySelectorAll('[data-t]')], buttons = [...el.querySelectorAll('.pj-k button')], line = el.querySelector('.pj-f p span');
  let on = 2, held = false, x = THINGS[2].x, v = 0, view = 0, began = 0, talk = 0;
  const show = (i) => { on = i; talk = 0; const { id } = THINGS[i]; el.dataset.s = id; things.forEach((n) => n.toggleAttribute('data-on', n.dataset.t === id)); press(buttons, i); line.innerHTML = LINES[id]; };
  const scene = timeline({ el, len: 1e6, frame(t, dt) {
    const here = t - began, up = STILL ? 1 : ease((here - 0.12) / 0.85), next = Math.max(0, Math.floor((here - 0.6) / TOUR)); if (!held && !STILL && (next + 2) % 8 !== on) show((next + 2) % 8);
    door.style.transform = `translateY(${(-up * 545).toFixed(1)}px)`; door.style.visibility = up >= 1 ? 'hidden' : '';
    // The lamp runs along its rail and swings when it stops.
    const to = THINGS[on].x, pull = STILL ? 0 : (to - x) * 34 - v * 8.5; v += pull * dt; x = STILL ? to : x + v * dt; lamp.setAttribute('transform', `translate(${x.toFixed(1)} 0) rotate(${clamp(-v * 0.018, -16, 16).toFixed(2)} 0 22)`);
    talk += dt; el.toggleAttribute('data-reply', talk > 1.25 || STILL);
    // On a phone the room follows the lamp.
    const half = innerWidth / 2 / (innerWidth < 820 ? 0.7 : 1), far = clamp(620 - half, 0, 620), want = clamp(-to, -far, far); view = STILL ? want : view + (want - view) * Math.min(1, dt * 6); pan.style.marginLeft = `${(view * (innerWidth < 820 ? 0.7 : 1)).toFixed(1)}px`;
  } });
  const pick = (i) => { held = true; line.setAttribute('aria-live', 'polite'); show(i); if (STILL) scene.redraw(); };
  buttons.forEach((b, i) => { b.onclick = () => pick(i); }); things.forEach((n) => { n.onclick = () => pick(THINGS.findIndex((t) => t.id === n.dataset.t)); });
  show(2);
}
