// A baby monitor, and four agents asleep against it. Babble is fine, nobody gets up for that. Then the teddy lands on the camera, it goes
// quiet, and all of them are on their feet at once. One goes and looks. (No news is not good news: missing numbers are a message, too.)
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import { STILL, TAU, clamp, hash, outExpo, set, timeline } from '../../scenes/scene.js';

const CREW = ['antigravity', 'claude', 'opencode', 'codex'], GOES = 3;
const SAYS = { babble: ['All is well', 'So you hear nothing.'], quiet: ['It has gone quiet', 'Codex is having a look.'], laugh: ['It was the teddy', 'All is well again.'] };
const BABBLE = ['ba', 'gaga', 'ba ba', 'brrr', 'dada?', 'ga', 'pffft', 'aba'], TINT = ['#ffd9a8', '#c9e4ff', '#ffc9cf', '#d3f0cd', '#e3d5ff'];
/** Seconds: the teddy flies, it is quiet, everybody is up, one runs, it is in the picture, the teddy is off, they lie down again, once more. */
const AT = { fly: 2.2, quiet: 2.6, up: 3.3, run: 4, look: 4.8, off: 5.6, rest: 7.4, end: 13.5 };

const BABY = `<g class="hbm__baby"><path d="M92 196c-6-40 14-58 58-58s64 18 58 58z" fill="#f6f1e6"/><path d="M96 168h108M93 184h114" stroke="#f0a35e" stroke-width="7"/><g class="hbm__arm"><path d="M100 160q-24-6-28-30" stroke="#f6f1e6" stroke-width="17" fill="none" stroke-linecap="round"/><circle cx="71" cy="124" r="10" fill="#f5c9a8"/></g><g class="hbm__arm hbm__arm--2"><path d="M200 160q24-6 28-30" stroke="#f6f1e6" stroke-width="17" fill="none" stroke-linecap="round"/><circle cx="229" cy="124" r="10" fill="#f5c9a8"/></g>
  <circle cx="100" cy="100" r="9" fill="#eebb97"/><circle cx="200" cy="100" r="9" fill="#eebb97"/><circle cx="150" cy="96" r="52" fill="#f5c9a8"/><path d="M146 45c-6-22 22-24 18-8-3 10-13 6-10 0" fill="none" stroke="#8a5a34" stroke-width="5" stroke-linecap="round"/><circle cx="120" cy="112" r="10" fill="#f0a58d"/><circle cx="180" cy="112" r="10" fill="#f0a58d"/><circle cx="131" cy="96" r="5.500" fill="#2a1d18"/><circle cx="169" cy="96" r="5.500" fill="#2a1d18"/><circle cx="133" cy="94" r="1.800" fill="#fff"/><circle cx="171" cy="94" r="1.800" fill="#fff"/><g class="hbm__mouth"><path d="M137 112q13-5 26 0c0 24-26 24-26 0z" fill="#7a2f2a"/><path d="M146 112h8v6h-8z" fill="#fff"/></g></g>`;
const TEDDY = '<svg class="hbm__teddy" viewBox="0 0 300 260" aria-hidden="true"><circle cx="62" cy="50" r="42" fill="#9a6238"/><circle cx="238" cy="50" r="42" fill="#9a6238"/><circle cx="62" cy="52" r="22" fill="#d9a673"/><circle cx="238" cy="52" r="22" fill="#d9a673"/><ellipse cx="150" cy="140" rx="142" ry="122" fill="#a96d3f"/><ellipse cx="150" cy="180" rx="72" ry="58" fill="#e0b081"/><path d="M122 150c0-22 56-22 56 0 0 16-18 26-28 26s-28-10-28-26z" fill="#33211a"/><path d="M150 176v22m0 0q-14 16-30 6m30-6q14 16 30 6" stroke="#33211a" stroke-width="7" fill="none" stroke-linecap="round"/><circle cx="82" cy="112" r="15" fill="#2a1b15"/><circle cx="87" cy="107" r="4.500" fill="#fff"/><circle cx="218" cy="112" r="17" fill="#4d79b8"/><path d="M212 106l12 12m0-12l-12 12" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/><path d="M40 160l22 6m-26 12l22 6" stroke="#7d4d29" stroke-width="5" stroke-linecap="round"/></svg>';
const ROOM = '<rect width="300" height="196" fill="#59618f"/><g fill="#ffe3a1"><path id="hbm-star" d="M40 30l4 9 10 1-7 7 2 10-9-5-9 5 2-10-7-7 10-1z"/><use href="#hbm-star" x="196" y="18"/><use href="#hbm-star" x="66" y="-14"/><use href="#hbm-star" x="222" y="74"/></g><path d="M-4 176q154-22 308 0v24H-4z" fill="#8f7bc4"/>';

export const html = ({ id, more }) => `${head({ id, more, h2: 'Look away. You’ll hear when it&nbsp;matters.', p: 'Say in one sentence what you want to hear about. And if it’s too quiet, somebody goes and has a&nbsp;look.' })}
  <div class="hbm" data-at="up"><div class="hbm__air" aria-hidden="true">${BABBLE.slice(0, 7).map((_, i) => `<i style="--c:${TINT[i % TINT.length]}"></i>`).join('')}</div>
    <i class="hbm__rug" aria-hidden="true"></i>${CREW.map((who, i) => `<span class="hbm__a" style="--i:${i}" aria-hidden="true">${robot(who)}<i>z</i></span>`).join('')}
    <div class="hbm__set" aria-hidden="true"><i class="hbm__wire"></i><div class="hbm__pic"><svg viewBox="0 0 300 196" preserveAspectRatio="xMidYMid slice">${ROOM}${BABY}</svg><span class="hbm__peek">${robot(CREW[GOES])}</span>${TEDDY}</div><p>${'<i></i>'.repeat(5)}</p></div></div>
  <div class="hbm__say"><p class="card"><i class="hbm__bell" aria-hidden="true"></i><b>${SAYS.quiet[0]}</b><span>${SAYS.quiet[1]}</span></p><button type="button" class="act">Throw the teddy</button></div>`;

export function mount(el) {
  const stage = el.querySelector('.hbm'), air = [...stage.querySelectorAll('.hbm__air i')], crew = [...stage.querySelectorAll('.hbm__a')], lights = [...stage.querySelectorAll('.hbm__set p i')], mouth = stage.querySelector('.hbm__mouth'), [title, line] = el.querySelectorAll('.hbm__say b, .hbm__say span'), card = el.querySelector('.hbm__say p');
  const say = (x) => { set(title, SAYS[x][0]); set(line, SAYS[x][1]); card.dataset.is = x; };
  const show = (at) => { if (stage.dataset.at !== at) stage.dataset.at = at; };
  let rise = 200, wide = 680; const measure = () => { rise = Math.max(90, stage.offsetHeight - 296); wide = stage.offsetWidth * 0.8; }; measure(); addEventListener('resize', measure);
  const scene = timeline({ el: stage, len: AT.end, frame(t) {
    if (STILL) return;
    const noisy = t < AT.fly || t > AT.off, at = noisy ? 'babble' : t < AT.up ? 'quiet' : t < AT.run ? 'up' : t < AT.look ? 'run' : 'look';
    show(t > AT.off && t < AT.rest ? 'laugh' : at); say(t < AT.up || t > AT.rest + 2.6 ? 'babble' : t < AT.off ? 'quiet' : 'laugh');
    // Babble leaves the monitor as soft bubbles, drifts up and is gone. When it goes quiet no new ones come.
    air.forEach((b, i) => {
      const life = 3.1, born = i * (life / air.length), c = (t + born) / life, round = Math.floor(c), k = c - round, from = t - k * life, live = from < AT.fly || from > AT.off;
      set(b, BABBLE[(round * 3 + i) % BABBLE.length]); const side = ((i * 3) % 7) / 6 - 0.5 + (hash(i + round * 7, 2) - 0.5) * 0.12, up = outExpo(k * 0.55);
      b.style.opacity = live ? (Math.min(1, k * 9, (1 - k) * 3) * (noisy ? 1 : clamp(1 - (t - AT.fly) * 1.4))).toFixed(2) : 0; b.style.transform = `translate(-50%, -50%) translate(${(side * Math.min(120 + 560 * up, wide) + Math.sin(k * 5 + i) * 10).toFixed(1)}px, ${(-rise * up).toFixed(1)}px) scale(${(0.5 + 0.5 * clamp(k * 5)).toFixed(3)})`;
    });
    const voice = noisy ? Math.abs(Math.sin(t * 7) * Math.sin(t * 2.3)) : 0; lights.forEach((x, i) => { x.style.opacity = voice * 6 > i ? 1 : 0.18; });
    mouth.style.transform = `scaleY(${(0.35 + voice * 0.75).toFixed(2)})`;
    crew.forEach((a, i) => { a.firstElementChild.style.transform = at === 'babble' && t > AT.rest | t < AT.fly ? `scaleY(${(1 + Math.sin(t * 1.7 + i * TAU / 5) * 0.018).toFixed(4)})` : ''; });
  } });
  el.querySelector('.hbm__say button').onclick = () => {
    card.setAttribute('aria-live', 'polite');
    if (STILL) { const up = stage.dataset.at === 'up'; show(up ? 'laugh' : 'up'); say(up ? 'laugh' : 'quiet'); return; }
    scene.t = AT.fly; scene.redraw();
  };
}
