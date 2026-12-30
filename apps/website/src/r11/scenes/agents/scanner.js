// Airport security for what agents want to do. Every request is a bag on a belt that runs from edge to edge; in the middle the
// Approval reviewer looks inside. Everyday bags roll on. The one with a rocket, a key or a pair of scissors in it is taken off the
// belt and put in front of you.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';

const METAL = '#1f6fd1', SOFT = '#ee8526', GREEN = '#2f9a4a';
/** What the light shows inside a bag, on a field of 60 by 44. */
const INSIDE = {
  file: `<path d="M10 4h16l7 7v27H10z" fill="${SOFT}"/><path d="M15 16h12M15 22h12M15 28h8" stroke="#fff" stroke-width="2"/><path d="m40 34 3-9L52 6l6 3-9 19z" fill="${METAL}"/>`,
  tubes: `<path d="M10 4h9v26a4.500 4.500 0 0 1-9 0zM26 4h9v26a4.500 4.500 0 0 1-9 0zM42 4h9v26a4.500 4.500 0 0 1-9 0z" fill="#9fd0f5"/><path d="M10 18h9v12a4.500 4.500 0 0 1-9 0zM26 12h9v18a4.500 4.500 0 0 1-9 0zM42 22h9v8a4.500 4.500 0 0 1-9 0z" fill="${GREEN}"/>`,
  books: `<path d="M6 4h10v36H6zM19 9h8v31h-8zM50 7l-9 2 6 31 9-2z" fill="${SOFT}"/><path d="M30 4h9v36h-9z" fill="${GREEN}"/>`,
  brush: `<path d="M8 6h34v13H8z" fill="${SOFT}"/><path d="M42 11h9v13H29v5" fill="none" stroke="${METAL}" stroke-width="3"/><path d="M25 28h8v14h-8z" fill="${METAL}"/>`,
  rocket: `<path d="M30 1c8 6 10 15 9 26H21C20 16 22 7 30 1z" fill="${METAL}"/><circle cx="30" cy="14" r="4" fill="#fff"/><path d="M21 19l-8 9v7l9-6zM39 19l8 9v7l-9-6z" fill="${METAL}"/><path d="M25 30h10l-5 13z" fill="${SOFT}"/>`,
  key: `<path fill-rule="evenodd" d="M17 10a12 12 0 1 0 11 16h8v7h7v-7h5v9h7V19H28A12 12 0 0 0 17 10zm0 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10z" fill="${METAL}"/>`,
  scissors: `<path d="M14 6 40 33M46 6 20 33" stroke="${METAL}" stroke-width="5" stroke-linecap="round"/><path d="M15 31a6.500 6.500 0 1 0 0 .1M52 31a6.500 6.500 0 1 0 0 .1" fill="none" stroke="${SOFT}" stroke-width="4"/>`,
};
/** Three requests in a row, the third is one for you. `code` is what the agent wants to run. */
const BAGS = [
  { in: 'file', name: 'Edit a test file', hue: '#d9683c' }, { in: 'tubes', name: 'Run the suite', hue: '#4a72dd' }, { in: 'rocket', name: 'Push to main', hue: '#3a9a68', mine: true, code: 'git push origin main', yes: 'Allowed once. The push runs, and the next one asks again.' },
  { in: 'books', name: 'Read 12 files', hue: '#d8a02c' }, { in: 'brush', name: 'Format the code', hue: '#8a5fc4' }, { in: 'key', name: 'Use a credential', hue: '#c5413b', mine: true, code: 'gh auth login', yes: 'Allowed once. The next credential asks again.' },
  { in: 'file', name: 'Edit guard.test.ts', hue: '#2c8d84' }, { in: 'tubes', name: 'yarn test auth', hue: '#d9683c' }, { in: 'scissors', name: 'Delete a folder', hue: '#4a72dd', mine: true, code: 'rm -rf uploads', yes: 'Allowed once. The next one asks again.' },
];
const ANSWERS = [['Allow once', 'yes'], ['Always allow', 'Always allowed in this session. Matching commands run without asking again.'], ['Deny', 'Denied. The command does not run, and the agent is told to take another approach.']];
const POOL = [...BAGS, ...BAGS], ASK = BAGS[2], NONE = 'Nothing waits for you.';
const CASE = 'M14 16h92a11 11 0 0 1 11 11v47a11 11 0 0 1-11 11H14A11 11 0 0 1 3 74V27a11 11 0 0 1 11-11z', GRIP = 'M44 16V9a5 5 0 0 1 5-5h22a5 5 0 0 1 5 5v7';
const bag = (b) => `<svg viewBox="0 0 120 92" aria-hidden="true"><path d="${GRIP}" fill="none" stroke="#3a342c" stroke-width="5"/><path d="${CASE}" fill="${b.hue}"/><path d="M26 16h9v69h-9zM85 16h9v69h-9z" fill="#000" opacity=".2"/><path d="M8 24h104" stroke="#fff" stroke-opacity=".3" stroke-width="3" stroke-linecap="round"/><g class="scn__ok"><circle cx="60" cy="52" r="15" fill="#fff"/><path d="m53 52.500 5 5 9.500-10.500" fill="none" stroke="#17733f" stroke-width="3.600" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`;
const seen = (b) => `<svg viewBox="0 0 120 92" aria-hidden="true"><path d="${GRIP}" fill="none" stroke="#1f6fd1" stroke-opacity=".6" stroke-width="5"/><path d="${CASE}" fill="#8cc3ee" fill-opacity=".4" stroke="#1f6fd1" stroke-opacity=".75" stroke-width="3"/><g transform="translate(28 26) scale(1.07)" opacity=".92">${INSIDE[b.in]}</g></svg>`;
const item = (b, pic) => `<li${b.mine ? ' data-mine' : ''}>${pic(b)}<span>${b.name}</span></li>`;

export const html = `<div class="scn"><div class="scn__b"><i class="scn__f" aria-hidden="true"></i><ul class="scn__a" aria-label="What agents ask for">${BAGS.map((b) => item(b, bag)).join('')}</ul>
    <div class="scn__x" aria-hidden="true"><b><i></i>Approval reviewer</b><div class="scn__w"><ul>${POOL.map((b) => item(b, seen)).join('')}</ul></div></div></div>
  <div class="scn__y" data-on><div class="scn__p" aria-hidden="true">${seen(ASK)}</div><p class="scn__q ed-reserve"><span aria-live="polite"><b>${ASK.name}?</b><code>${ASK.code}</code></span>${reserveHTML([`<b>${NONE}</b>`, `<b>${ANSWERS[2][1]}</b>`])}</p><div class="scn__k" role="group" aria-label="Your answer">${ANSWERS.map(([name], i) => `<button type="button"${i ? '' : ' class="go"'}>${name}</button>`).join('')}</div></div></div>`;

const GAP = 232, SPEED = 62, PATIENCE = 6.6;

export function mount(host) {
  const el = host.querySelector('.scn'), belt = el.querySelector('.scn__a'), film = el.querySelector('.scn__w'), track = film.firstElementChild, box = el.querySelector('.scn__x'), floor = el.querySelector('.scn__f'), yours = el.querySelector('.scn__y'), slot = el.querySelector('.scn__p'), text = el.querySelector('.scn__q span'), keys = [...el.querySelectorAll('button')];
  // The page holds one round of bags for whoever reads it without a script; the belt needs two.
  belt.insertAdjacentHTML('beforeend', BAGS.map((b) => item(b, bag)).join('').replaceAll('<li', '<li aria-hidden="true"'));
  const bags = [...belt.children], shots = [...track.children], LOOP = POOL.length * GAP; let W = 0, cx = 0, half = 0, left = 0, far = [0, 0], went = STILL ? 0 : GAP * 9.7, asks = null, was = bags.map(() => null);
  const measure = () => { const a = el.getBoundingClientRect(), b = box.getBoundingClientRect(), w = film.getBoundingClientRect(), s = slot.getBoundingClientRect(); W = a.width; cx = b.left - a.left + b.width / 2; half = b.width / 2; left = w.left - a.left; far = [s.left - a.left + s.width / 2, s.top - belt.getBoundingClientRect().top + s.height / 2]; };
  const say = (html) => { if (text.innerHTML !== html) text.innerHTML = html; };
  const question = (i) => { const b = POOL[i]; asks = { i, t: STILL ? 1 : 0, done: -1, how: 0 }; slot.innerHTML = seen(b); say(`<b>${b.name}?</b><code>${b.code}</code>`); yours.toggleAttribute('data-on', true); yours.removeAttribute('data-how'); };
  const answer = (how) => { if (!asks || asks.done >= 0) return; asks.done = asks.t; asks.how = how; say(`<b>${how ? ANSWERS[how][1] : POOL[asks.i].yes}</b>`); yours.dataset.how = how; keys.forEach((k, n) => k.toggleAttribute('data-hit', n === how)); };
  const scene = timeline({ el, frame(_, dt) {
    if (el.clientWidth !== W || !dt) measure();
    went += dt * SPEED; floor.style.backgroundPositionX = `${(went % 34).toFixed(1)}px`; let red = false;
    bags.forEach((li, i) => {
      // At rest the third bag lies in front of you and the others stand round the scanner.
      const x = STILL ? cx + ((i + 0.5) % 9 - 3) * GAP * 1.02 : ((went - i * GAP) % LOOP + LOOP) % LOOP - GAP, mine = POOL[i].mine, out = cx + half + 66, taken = asks?.i === i;
      if (mine && !STILL && was[i] !== null && was[i] < out && x >= out && x - was[i] < 60) question(i); was[i] = x;
      const k = mine && x >= out ? (taken ? ease(asks.t / 0.7) : 1) : 0; li.style.transform = `translate(${lerp(x, far[0], k).toFixed(1)}px, ${(k * far[1] - Math.sin(k * Math.PI) * 24).toFixed(1)}px) translate(-50%, -100%) scale(${(1 - k * 0.3).toFixed(3)})`; li.style.opacity = k >= 1 || (STILL && mine) ? 0 : 1; li.toggleAttribute('data-ok', !mine && x > cx + 20);
      shots[i].style.transform = `translateX(${(x - left).toFixed(1)}px) translateX(-50%)`; if (mine && Math.abs(x - cx) < half + 30) red = true;
    });
    box.dataset.s = red ? 'stop' : 'go';
    if (asks) { asks.t += dt; slot.style.opacity = asks.t > 0.66 ? 1 : 0; if (asks.done < 0 && asks.t > PATIENCE) { answer(0); } if (asks.done >= 0 && asks.t > asks.done + 2.6) { asks = null; yours.removeAttribute('data-on'); keys.forEach((b) => b.removeAttribute('data-hit')); say(`<b>${NONE}</b>`); } }
    keys.forEach((k) => { k.inert = !asks || asks.done >= 0; });
  } });
  if (STILL) question(2); else { yours.removeAttribute('data-on'); say(`<b>${NONE}</b>`); slot.style.opacity = 0; }
  keys.forEach((k, i) => { k.onclick = () => { answer(i); if (STILL) asks.done = -1; scene.redraw(); }; }); scene.redraw();
  return scene;
}
