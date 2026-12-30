// The garage from the Projects page, with its door shut. Up it goes, and everything about one piece of work is in there: a sofa on its way to being a
// racer, its drawings, the two who work on it, the test stand, and the one before it out on the hill. A lamp shows one after another.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, press, timeline } from '../../scenes/scene.js';
import { DECIDED, DOOR, LAMP, RAIL, ROOM, THINGS, WORK } from '../../scenes/projects/garage-art.js';

/** What the lamp shows here, and what it is in Happier. */
export const TOUR = [['sessions', 'Sessions', 'Every conversation about it.'], ['running', 'Running', 'The dev server, before anybody sits on it.'], ['live', 'Live', 'The version that is out there.'], ['decided', 'Decisions', 'What was decided, and why.'], ['code', 'Code', 'The drawings. Read them without waking anybody.']];
const DRAWN = THINGS.map((t) => `<g transform="translate(${t.x} 0)"><g class="hpj__t" data-t="${t.id}" style="transform-origin:0 ${t.y > 300 ? 432 : 150}px">${t.id === 'sessions' ? `<g transform="translate(14 0)">${WORK}</g>` : t.art}${t.id === 'decided' ? DECIDED.map((d, i) => `<text x="-46" y="${127 + i * 32}" font-size="14" fill="#f4f0e2">${d}</text>`).join('') : ''}</g></g>`).join('');
export const html = ({ id, more }) => `${head({ id, more, h2: 'Open a project. Everything&nbsp;is&nbsp;there.', p: 'The code, the conversations, what runs, what is live and what you decided. On&nbsp;every&nbsp;device, and nobody has to start working for you to look.' })}
  <div class="hpj"><svg viewBox="-1000 0 2000 520" aria-hidden="true"><g class="hpj__in">${ROOM}${DRAWN}${RAIL}<g class="hpj__lamp" transform="translate(-14 0)">${LAMP}</g></g><g class="hpj__door" transform="translate(0 -560)">${DOOR('sunday-racer')}</g></svg></div>
  <div class="hpj__say"><p>${TOUR[0][2]}</p><div role="group" aria-label="What is in the project">${TOUR.map((x, i) => `<button type="button" aria-pressed="${!i}">${x[1]}</button>`).join('')}</div></div>`;

const EACH = 2.3, SHUT = 0.7, ROUND = EACH * TOUR.length + SHUT;
export function mount(el) {
  const stage = el.querySelector('.hpj'), room = el.querySelector('.hpj__in'), door = el.querySelector('.hpj__door'), lamp = el.querySelector('.hpj__lamp'), things = [...el.querySelectorAll('.hpj__t')], keys = [...el.querySelectorAll('.hpj__say button')], line = el.querySelector('.hpj__say p');
  let held = false, on = -1, x = -14, v = 0, view = 0;
  const show = (i) => { if (i === on) return; on = i; press(keys, i); line.textContent = TOUR[i][2]; things.forEach((n) => n.toggleAttribute('data-on', n.dataset.t === TOUR[i][0])); };
  const scene = timeline({ el: stage, frame(t, dt) {
    const u = t % ROUND, up = STILL || held ? 1 : u < 1 ? ease((u - 0.08) / 0.8) : 1 - ease((u - ROUND + SHUT) / (SHUT - 0.05)); if (!held && !STILL) show(Math.min(TOUR.length - 1, Math.floor(u / EACH)));
    door.setAttribute('transform', `translate(0 ${(-up * 560).toFixed(1)})`);
    const to = THINGS.find((n) => n.id === TOUR[Math.max(0, on)][0]).x; v += ((to - x) * 34 - v * 8.5) * dt; x = STILL ? to : x + v * dt; lamp.setAttribute('transform', `translate(${x.toFixed(1)} 0) rotate(${clamp(-v * 0.018, -16, 16).toFixed(2)} 0 22)`);
    const unit = stage.firstElementChild.clientWidth / 2000 || 1, half = innerWidth / 2 / unit, far = clamp(620 - half, 0, 620), want = clamp(-to, -far, far); view = STILL ? want : view + (want - view) * Math.min(1, dt * 6); room.setAttribute('transform', `translate(${view.toFixed(1)} 0)`);
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; show(i); if (STILL) scene.redraw(); }; }); if (STILL) { show(0); scene.redraw(); }
}
