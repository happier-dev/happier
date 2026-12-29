// A monitor on the puppy, and four agents asleep against it. Barking and squeaking is fine, nobody gets up for that. Then puppy and cushion
// leave the picture, it goes quiet, and all of them are on their feet at once. (No news is not good news: missing numbers are a message, too.)
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import { STILL, TAU, clamp, hash, outExpo, set, timeline } from '../../scenes/scene.js';

const CREW = ['antigravity', 'claude', 'opencode', 'codex'], GOES = 3;
const SAYS = { noise: ['All is well', 'So you hear nothing.'], quiet: ['It has gone quiet', 'Codex is having a look.'], found: ['It was the cushion', 'The puppy is fine.'] };
const NOISE = ['woof', 'grr', 'squeak', 'woof woof', 'sniff', 'yip', 'squeak', 'woof'], TINT = ['#ffd9a8', '#c9e4ff', '#ffc9cf', '#d3f0cd', '#e3d5ff'];
/** Seconds: out of the picture, everybody is up, one runs, there it sits, the noise is back, they lie down again, once more. */
const AT = { hush: 1.9, up: 2.9, run: 3.7, look: 4.5, off: 5.4, rest: 8.2, end: 14 };

const feather = (x, y, turn, size = 1) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${size})"><path d="M-15 0C-9-9 7-9 16-1 7 7-9 8-15 0z" fill="#fff"/><path d="M-20 1Q-4 1 11-1" fill="none" stroke="#cfd3e4" stroke-width="1.600" stroke-linecap="round"/></g>`;
const ROOM = '<path d="M0 0h300v196H0z" fill="#59618f"/><path d="M0 146h300v50H0z" fill="#8f7bc4"/><circle cx="252" cy="34" r="15" fill="#ffe3a1"/><path d="M26 74q0-22 22-22h204q22 0 22 22v70H26z" fill="#2f8f86"/><path d="M150 54v64" stroke="#26776f" stroke-width="3"/><path d="M40 112h220v34H40z" fill="#3fa79c"/><path d="M12 96q0-14 15-14t15 14v58H12zM258 96q0-14 15-14t15 14v58h-30z" fill="#26776f"/>';
const CUSHION = '<g class="hbm__cu"><path d="M196 66q26 5 52 0-5 25 0 50-26-5-52 0 5-25 0-50z" fill="#ffb547"/><path d="M206 77q16 3 32 0m-32 27q16-3 32 0" fill="none" stroke="#e08a2a" stroke-width="3" stroke-linecap="round"/><circle cx="222" cy="91" r="5" fill="#e08a2a"/></g>';
/** What is left of it: a cover without anything in it, and everything that was in it. */
const MESS = `<g class="hbm__mess">${[[44, 116, 20], [78, 104, -30], [236, 108, 200], [262, 122, 12], [28, 170, -12], [58, 182, 24], [92, 172, -40], [212, 176, 14], [244, 168, -20], [274, 182, 30], [120, 188, 8], [186, 190, -16], [70, 158, 60], [228, 188, 4], [42, 60, -50], [108, 42, 24], [206, 34, -28], [256, 64, 40]].map(([x, y, a], i) => feather(x, y, a, 0.9 + (i % 3) * 0.2)).join('')}</g>`;
const EAR = '<path d="M112 62c-24-2-36 20-32 48 2 14 18 16 24 4 6-14 8-34 14-44z" fill="#a8653a"/>';
const PUPPY = `<g class="hbm__pup"><path class="hbm__tail" d="M190 176q32-4 30-34" fill="none" stroke="#f7e8cf" stroke-width="13" stroke-linecap="round"/><path d="M106 200c-4-42 14-70 44-70s48 28 44 70z" fill="#f7e8cf"/><path d="M174 144c16 8 22 30 20 56h-28c-6-20-4-46 8-56z" fill="#c98248"/><path d="M150 150c-12 0-18 14-18 30h36c0-16-6-30-18-30z" fill="#fffaf0"/><path d="M130 176v22M170 176v22" stroke="#f7e8cf" stroke-width="20" stroke-linecap="round"/>
  ${EAR}<g transform="matrix(-1 0 0 1 300 0)">${EAR}</g><path d="M104 88c0-34 20-48 46-48s46 14 46 48c0 30-20 46-46 46s-46-16-46-46z" fill="#f7e8cf"/><path d="M152 40c28 0 44 16 44 48 0 10-2 18-6 24-22 2-36-10-38-32z" fill="#c98248"/><ellipse cx="150" cy="110" rx="25" ry="19" fill="#fffaf0"/>
  <g class="hbm__mouth"><path d="M139 117q11-4 22 0c0 20-22 20-22 0z" fill="#7a2f2a"/><path d="M144 122q6-3 12 0v7q-6 5-12 0z" fill="#f0899a"/></g><path d="M139 100c0-8 22-8 22 0 0 7-6 11-11 11s-11-4-11-11z" fill="#2a1d18"/><circle cx="128" cy="84" r="8" fill="#fff"/><circle cx="172" cy="84" r="8" fill="#fff"/><g class="hbm__eyes"><circle cx="128" cy="84" r="6" fill="#2a1d18"/><circle cx="172" cy="84" r="6" fill="#2a1d18"/><circle cx="130" cy="82" r="2" fill="#fff"/><circle cx="174" cy="82" r="2" fill="#fff"/></g>
  <g class="hbm__rag"><path d="M118 116q32-8 64 0l10 34q-8-6-14 4-8-10-14 2-8-8-14 4-8-12-16 0-6-10-14 0-6-8-12-2z" fill="#ffb547"/><path d="M126 124q24-6 48 0" fill="none" stroke="#e08a2a" stroke-width="3" stroke-linecap="round"/>${feather(150, 42, -14, 0.9)}</g></g>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Look away. You’ll hear when it&nbsp;matters.', p: 'Say in one sentence what you want to hear about. And if it’s too quiet, somebody goes and has a&nbsp;look.' })}
  <div class="hbm" data-at="up"><div class="hbm__air" aria-hidden="true">${NOISE.slice(0, 7).map((_, i) => `<i style="--c:${TINT[i % TINT.length]}"></i>`).join('')}</div>
    <i class="hbm__rug" aria-hidden="true"></i>${CREW.map((who, i) => `<span class="hbm__a" style="--i:${i}" aria-hidden="true">${robot(who)}<i>z</i></span>`).join('')}
    <div class="hbm__set" aria-hidden="true"><i class="hbm__wire"></i><div class="hbm__pic"><svg viewBox="0 0 300 196" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${ROOM}${CUSHION}<g class="hbm__one">${feather(168, 164, -16, 1.1)}</g>${MESS}${PUPPY}</svg><span class="hbm__peek">${robot(CREW[GOES])}</span></div><p>${'<i></i>'.repeat(5)}</p></div></div>
  <div class="hbm__say"><p class="card"><i class="hbm__bell" aria-hidden="true"></i><b>${SAYS.quiet[0]}</b><span>${SAYS.quiet[1]}</span></p><button type="button" class="act">Look away</button></div>`;

export function mount(el) {
  const stage = el.querySelector('.hbm'), air = [...stage.querySelectorAll('.hbm__air i')], crew = [...stage.querySelectorAll('.hbm__a')], lights = [...stage.querySelectorAll('.hbm__set p i')], mouth = stage.querySelector('.hbm__mouth'), pup = stage.querySelector('.hbm__pup'), [title, line] = el.querySelectorAll('.hbm__say b, .hbm__say span'), card = el.querySelector('.hbm__say p');
  const say = (x) => { set(title, SAYS[x][0]); set(line, SAYS[x][1]); card.dataset.is = x; };
  const show = (at) => { if (stage.dataset.at !== at) stage.dataset.at = at; };
  let rise = 200, wide = 680; const measure = () => { rise = Math.max(90, stage.offsetHeight - 296); wide = stage.offsetWidth * 0.8; }; measure(); addEventListener('resize', measure);
  const scene = timeline({ el: stage, len: AT.end, frame(t) {
    if (STILL) return;
    const noisy = t < AT.hush || t > AT.off, at = t < AT.hush || t > AT.rest ? 'noise' : t < AT.up ? 'quiet' : t < AT.run ? 'up' : t < AT.look ? 'run' : t < AT.off ? 'look' : 'found';
    show(at); say(t < AT.up || t > AT.rest + 2.4 ? 'noise' : t < AT.off ? 'quiet' : 'found');
    // What it says leaves the monitor as soft bubbles, drifts up and is gone. When it goes quiet no new ones come, and then come feathers.
    air.forEach((b, i) => {
      const life = 3.1, born = i * (life / air.length), c = (t + born) / life, round = Math.floor(c), k = c - round, from = t - k * life, live = from < AT.hush || from > AT.look, down = from > AT.look && from < AT.rest - 0.8;
      set(b, down ? '' : NOISE[(round * 3 + i) % NOISE.length]); b.toggleAttribute('data-feather', down); const side = ((i * 3) % 7) / 6 - 0.5 + (hash(i + round * 7, 2) - 0.5) * 0.12, up = outExpo(k * 0.55);
      b.style.opacity = live ? (Math.min(1, k * 9, (1 - k) * 3) * (down || noisy ? 1 : clamp(1 - (t - AT.hush) * 1.4))).toFixed(2) : 0; b.style.transform = `translate(-50%, -50%) translate(${(side * Math.min(120 + 560 * up, wide) + Math.sin(k * (down ? 9 : 5) + i) * (down ? 26 : 10)).toFixed(1)}px, ${(-rise * up).toFixed(1)}px) rotate(${down ? (Math.sin(k * 9 + i) * 40 + i * 50).toFixed(0) : 0}deg) scale(${(0.5 + 0.5 * clamp(k * 5)).toFixed(3)})`;
    });
    const voice = noisy ? Math.abs(Math.sin(t * 7) * Math.sin(t * 2.3)) : 0; lights.forEach((x, i) => { x.style.opacity = voice * 6 > i ? 1 : 0.18; });
    mouth.style.transform = `scaleY(${(0.3 + voice * 0.8).toFixed(2)})`; pup.style.transform = at === 'noise' ? `translateY(${(-voice * 9).toFixed(1)}px)` : '';
    crew.forEach((a, i) => { a.firstElementChild.style.transform = at === 'noise' ? `scaleY(${(1 + Math.sin(t * 1.7 + i * TAU / 5) * 0.018).toFixed(4)})` : ''; });
  } });
  el.querySelector('.hbm__say button').onclick = () => {
    card.setAttribute('aria-live', 'polite');
    if (STILL) { const up = stage.dataset.at === 'up'; show(up ? 'found' : 'up'); say(up ? 'found' : 'quiet'); return; }
    scene.t = AT.hush; scene.redraw();
  };
}
