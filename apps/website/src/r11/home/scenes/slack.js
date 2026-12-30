// You look down a deep stairwell and call. It goes round and round down to somebody who works at the bottom, and the answer comes back up the
// same stairs, as large as you called. The neighbours hear it, too, and one of them wants no part in it. The stairwell is the channel you are in.
import { head, logo } from '../../scenes/markup.js';
import { robot } from '../../scenes/always-on/parts.js';
import { STILL, TAU, clamp, ease, lerp, outExpo, press, set, timeline } from '../../scenes/scene.js';
import { person } from '../../scenes/teams/people.js';

const APPS = [['slack', 'Slack', '#builds'], ['discord', 'Discord', '#builds'], ['telegram', 'Telegram', 'Build group'], ['email', 'your inbox', 'Re: Nightly build']];
const WORK = [[0, ''], [2.5, 'Reading the build log…'], [3.6, 'Running the failing test…'], [4.7, 'Writing the fix…'], [5.7, '']];
const channel = (i) => `${logo(APPS[i][0])}<b>${APPS[i][2]}</b>`;
/** [who, what, when it is said or sent up, how long it stays up here before it goes down (yours), from where it turns into the stairs] */
const SAID = [['you', '@happier why did the nightly build fail?', 0.15, 1.1, 4.4], ['it', 'A test expected last year’s date. I fixed it on a branch and the build is green again. Merge it?', 5.8, 0, 5.4], ['you', '/allow', 10.2, 0.8, 4.4], ['it', 'Merged. Tonight’s build will pass.', 12.6, 0, 5.4]];
const FLY = 1.25, END = 17.5, FLOOR = 8.6;

/** The stairs, seen from above: one line that runs round the well, and each quarter of a turn is a corner deeper. The picture is 200 by 200 and is stretched over the stage. */
const DEEP = 0.5, LAST = 10, CORNER = [[-1, 1], [-1, -1], [1, -1], [1, 1]];
const at = (k, wide = 1) => { const r = 100 * DEEP ** (k / 4) * wide, [x, y] = CORNER[((k % 4) + 4) % 4]; return [x * r, y * r]; };
const mix = ([a, b], [c, d], u) => [lerp(a, c, u), lerp(b, d, u)], xy = (p) => p.map((v) => v.toFixed(1)).join(' ');
/** Where a voice is, `k` quarters of a turn down: in the middle of the steps. */
const voice = (k) => { const n = Math.floor(k); return mix(at(n, 1.25), at(n + 1, 1.25), k - n); };
/** One flight between two landings. The steps lie across it, side by side as on real stairs; if they all pointed at the middle, they would look like sun rays. */
const flight = (k) => { const rail = [at(k), at(k + 1)], wall = [at(k - 4), at(k - 3)], along = k % 2 ? 0 : 1, out = (p) => mix(...wall, (p[along] - wall[0][along]) / (wall[1][along] - wall[0][along]));
  const edge = (u) => { const p = mix(...rail, u); return [p, out(p)]; }, steps = Array.from({ length: 11 }, (_, i) => i / 11);
  return `<path d="M${xy(rail[0])}L${xy(rail[1])}L${xy(wall[1])}L${xy(wall[0])}z" fill="var(--s${((k % 4) + 4) % 4})"/><path d="${steps.map((u) => { const [a, b] = edge(u), [c, d] = edge(u + 0.45 / 11); return `M${[a, b, d, c].map(xy).join('L')}z`; }).join('')}" class="hst__step"/>`; };
const rails = (wide) => Array.from({ length: LAST + 5 }, (_, i) => xy(at(i - 4, wide))).join('L');
const posts = () => Array.from({ length: LAST + 4 }, (_, i) => i - 4).flatMap((k) => Array.from({ length: 12 }, (_, j) => `M${xy(mix(at(k), at(k + 1), j / 12))}L${xy(mix(at(k, 0.93), at(k + 1, 0.93), j / 12))}`)).join('');
const WELL = `<svg class="hst__well" viewBox="-100 -100 200 200" preserveAspectRatio="none" aria-hidden="true">${Array.from({ length: LAST + 5 }, (_, i) => flight(i - 4)).join('')}<path d="M${[3, 2, 1, 0].map((i) => xy(at(LAST - i))).join('L')}z" fill="var(--floor)"/><path d="${posts()}" class="hst__post"/><path d="M${rails(0.93)}" class="hst__low"/><path d="M${rails(1)}" class="hst__rail"/></svg>`;
/** You, from behind, hands round your mouth. */
const YOU = '<svg class="hst__you" viewBox="0 0 190 150" aria-hidden="true"><path d="M44 112C6 120 2 84 46 62M146 112c38 8 42-28-2-50" fill="none" stroke="#d08f2f" stroke-width="21" stroke-linecap="round" stroke-linejoin="round"/><path d="M26 152c0-36 20-52 69-52s69 16 69 52z" fill="#e8a13a"/><path d="M52 58c-4-58 90-58 86 0 0 20 6 34 10 46-10 10-20 2-26 8-8 6-18 0-27 4-9-4-19 2-27-4-6-6-16 2-26-8 4-12 10-26 10-46z" fill="#6b452f"/><path d="M95 16c-4 26-2 60 0 92M72 26c-8 24-8 50-6 78M118 26c8 24 8 50 6 78" fill="none" stroke="#8f6446" stroke-width="3.500" stroke-linecap="round"/><rect x="74" y="50" width="42" height="13" rx="6.500" fill="#d8574b"/></svg>';

export const html = ({ id, more }) => `${head({ id, more, h2: `Message an agent<br>from <span class="hst__w">${APPS[0][1]}</span>.`, p: 'Ask in the channel where you already talk. The answer comes back in the same thread, and so do the questions.' })}
  <div class="hst" data-is="done">${WELL}<span class="hst__n hst__n--a" aria-hidden="true">${person('jonas')}<i>Wasn’t me.</i></span><span class="hst__n hst__n--b" aria-hidden="true">${person('priya')}</span>
    <div class="hst__it" aria-hidden="true">${robot('claude')}<i class="hst__work"></i></div><p class="hst__sign">${channel(0)}</p>${YOU}
    ${SAID.map(([who, text], i) => `<p class="hst__b hst__b--${who} hst__b--${i}"><b>${who === 'you' ? 'Maya' : 'Happier'}</b>${text}</p>`).join('')}
  <div class="hst__t" role="group" aria-label="Where you write">${APPS.map(([app, name], i) => `<button type="button" aria-pressed="${!i}" aria-label="${app === 'email' ? 'Email' : name}">${logo(app)}</button>`).join('')}</div></div>`;

export function mount(el) {
  const stage = el.querySelector('.hst'), where = el.querySelector('.hst__w'), sign = el.querySelector('.hst__sign'), buttons = [...el.querySelectorAll('.hst__t button')], work = el.querySelector('.hst__work'), bubbles = [...el.querySelectorAll('.hst__b')], it = el.querySelector('.hst__it .ao-r');
  let app = 0, was = 0, W, H, homes;
  const pick = (i) => { app = i; press(buttons, i); set(where, APPS[i][1]); sign.innerHTML = channel(i); };
  const measure = () => { W = stage.offsetWidth; H = stage.offsetHeight; homes = bubbles.map((b) => [b.offsetLeft + b.offsetWidth / 2, b.offsetTop + b.offsetHeight / 2]); }; measure(); addEventListener('resize', measure); document.fonts?.ready.then(measure);
  /** A sentence on its way, `u` from up here (0) to the bottom (1): out of its place, onto the stairs, round and down, smaller with every floor. */
  function place(i, u, seen) {
    const b = bubbles[i], k = lerp(SAID[i][4], FLOOR, u), [vx, vy] = voice(k), into = ease(u * 4), x = lerp(homes[i][0], W / 2 + (vx / 100) * (W / 2), into) - homes[i][0], y = lerp(homes[i][1], H / 2 + (vy / 100) * (H / 2), into) - homes[i][1];
    b.style.opacity = seen.toFixed(2); b.style.transform = u > 0 ? `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${lerp(1, DEEP ** (k / 4), into).toFixed(3)})` : '';
  }
  const scene = timeline({ el: stage, len: END, frame(t) {
    if (STILL) return;
    if (t < was && was > END - 1) pick((app + 1) % APPS.length); was = t; // each round, the next app
    const left = 1 - ease((t - END + 0.6) / 0.5); let calls = false, answers = false;
    SAID.forEach(([who, , from, stays], i) => {
      const v = t - from; if (v < 0) { place(i, 0, 0); return; }
      if (who === 'you') { const u = clamp((v - stays) / FLY); place(i, u * u * (3 - 2 * u), Math.min(outExpo(v / 0.3), 1 - ease((u - 0.86) / 0.14))); if (v < stays + 0.4) calls = true; if (!u) bubbles[i].style.transform = `scale(${(0.8 + 0.2 * outExpo(v / 0.35)).toFixed(3)})`; }
      else { const u = 1 - clamp(v / FLY); place(i, u * u * (3 - 2 * u), Math.min(ease(v / 0.15), left)); if (v < 0.5) answers = true; }
    });
    stage.dataset.is = calls ? 'calls' : answers ? 'answers' : t > 1.7 && t < 3.9 ? 'heard' : ''; set(work, WORK.findLast(([from]) => from <= t)[1]);
    it.style.transform = work.textContent ? `rotate(${(Math.sin(t * 9) * 4).toFixed(1)}deg)` : `translateY(${answers ? (-Math.abs(Math.sin(t * TAU)) * 8).toFixed(1) : 0}px)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { pick(i); if (!STILL) { was = 0; scene.t = 0; scene.redraw(); } }; });
}
