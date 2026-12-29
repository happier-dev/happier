// "It's in the other jacket." Something buzzes: an agent is waiting for your yes. But in which one? Every app and every window you left open is a jacket on
// the hall stand. Pat them down yourself; it is never the first. Then the same with one jacket.
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { sign } from '../teams/people.js';

const JACKETS = [['A terminal', '#4f6b8a'], ['ChatGPT app', '#23a47f', 'openai'], ['A browser tab', '#d99a2f'], ['The laptop upstairs', '#7a5a9c'], ['Claude app', '#dd7b56', 'claude'], ['Another terminal', '#5c6470'], ['The other browser', '#b8504a']], RIGHT = [4, 1, 3, 1, 4];
const coat = (c, id, big = '') => `<svg viewBox="0 0 150 214" aria-hidden="true"><path d="M62 22q0-12 13-12t10 12l-10 8" fill="none" stroke="#8b9097" stroke-width="5" stroke-linecap="round"/><path d="M50 38Q75 22 100 38l30 18 14 96-24 6-8-52v96q-37 12-74 0v-96l-8 52-24-6 14-96z" fill="${c}"/><path d="M50 38l25 26 25-26-10-6q-15 10-30 0z" fill="#000" opacity=".22"/><path d="M75 64v136" stroke="#000" stroke-opacity=".25" stroke-width="3"/><path d="M46 146h22v30q-11 5-22 0zM82 146h22v30q-11 5-22 0z" fill="#000" opacity=".18"/>${id ? sign(id, 86, 80, 24, '#fff') : ''}${big}</svg>`;
const ALL = ['claude', 'codex', 'antigravity', 'cursor', 'opencode', 'copilot'];
const ONE = coat('#1f3f8a', '', ALL.map((id, i) => `<g><rect x="${44 + (i % 3) * 22}" y="${74 + Math.floor(i / 3) * 24}" width="19" height="19" rx="5" fill="#16306c"/>${sign(id, 47 + (i % 3) * 22, 77 + Math.floor(i / 3) * 24, 13, '#fff')}</g>`).join(''));
const NOTE = '<span class="jk__n"><b>Run the tests?</b><em>Needs you</em></span>';

export const html = `<div class="jk" data-at="0"><div class="jk__s"><i class="jk__rail" aria-hidden="true"></i><div class="jk__all">${JACKETS.map(([name, c, id], i) => `<button type="button" data-i="${i}">${coat(c, id)}<span>${name}</span></button>`).join('')}</div><div class="jk__one" aria-hidden="true">${ONE}<span>Happier</span></div><p class="jk__b">Bzzz.</p>${NOTE}</div>
  <div class="vs-k" role="group" aria-label="How many jackets?"><button type="button" aria-pressed="true">One for every app</button><button type="button" aria-pressed="false">One jacket</button></div><p class="vs-w" aria-live="polite">Something is waiting for your yes. Which one was it in?</p></div>`;

export function mount(host) {
  const el = host.querySelector('.jk'), stage = el.querySelector('.jk__s'), coats = [...el.querySelectorAll('.jk__all button')], one = el.querySelector('.jk__one'), keys = [...el.querySelectorAll('.vs-k button')], line = el.querySelector('.vs-w'), buzz = el.querySelector('.jk__b'), note = el.querySelector('.jk__n');
  let mode = 0, round = 0, from = STILL ? -9 : 0, tries = [], found = false, held = false, scene;
  const right = () => RIGHT[round % RIGHT.length], reset = () => { tries = []; found = false; from = scene ? scene.t : from; el.toggleAttribute('data-found', false); };
  const show = (m) => { mode = m; el.dataset.at = m; press(keys, m); if (!m) round += 1; reset(); set(line, m ? 'Every session of every agent on every computer, in one inbox.' : 'Something is waiting for your yes. Which one was it in?'); };
  const pat = (i) => { if (found || mode) return; tries.push({ i, at: scene ? scene.t : 0 }); if (i === right()) { found = true; el.toggleAttribute('data-found', true); set(line, tries.length > 1 ? `Found it, in jacket number ${tries.length}.` : 'Found it, at the first try. That was luck.'); } else set(line, 'Not in this one.'); };
  scene = timeline({ el, still: 0, frame(t) {
    const u = t - from; if (!STILL && !held) { const plan = [0, 2, 5, right()], n = Math.floor((u - 1.3) / 0.95); if (!mode && n >= 0 && tries.length <= n && !found) pat(plan[Math.min(tries.length, 3)]); if (u > (mode ? 5 : 7.4)) show(1 - mode); } else if (held && !STILL && !mode && found && u > 60) reset();
    if (mode && !found && (STILL || u > 0.9)) { found = true; el.toggleAttribute('data-found', true); }
    const S = stage.getBoundingClientRect(), home = mode ? one : coats[right()], r = home.getBoundingClientRect(), x = r.left - S.left + r.width / 2, y = r.top - S.top;
    // It buzzes in the right one, faintly: whoever watches the jackets closely can see it.
    coats.forEach((c, i) => { const p = tries.findLast((q) => q.i === i), v = p ? t - p.at : 9, shake = i === right() && !mode && !found && t % 1.5 < 0.45; c.style.transform = STILL ? '' : `rotate(${(shake ? Math.sin(t * 60) * 1.6 : v < 0.55 ? Math.sin(v * 26) * 7 * (1 - v / 0.55) : 0).toFixed(2)}deg)`; });
    one.style.rotate = !STILL && mode && !found ? `${(Math.sin(t * 60) * 1.8).toFixed(2)}deg` : '0deg'; buzz.toggleAttribute('data-off', found); buzz.style.transform = `translate(${(mode ? x : S.width / 2).toFixed(1)}px, 0) translateX(-50%)`;
    const half = note.offsetWidth / 2 + 10; note.style.transform = `translate(${clamp(x, half, S.width - half).toFixed(1)}px, ${(y + r.height * (mode ? 0.62 : 0.4)).toFixed(1)}px) translateX(-50%) scale(${found ? 1 : 0.4})`;
  } });
  coats.forEach((c, i) => { c.onclick = () => { if (!held) { held = true; if (tries.length) { round += 1; reset(); } } else if (found) { round += 1; reset(); } pat(i); scene.redraw(); }; });
  keys.forEach((b, i) => { b.onclick = () => { held = i === 0; show(i); if (i) held = true; scene.redraw(); }; });
  return scene;
}
