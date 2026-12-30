// Dressing five for the snow. The first one takes its time: hat, scarf, mittens, boots. The other four get the same in one go, and all five
// are off down the hill. The clothes are the setup: an agent, a runtime, tools, an app. In the powder at the bottom sit five new ones.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, set, timeline } from '../../scenes/scene.js';
import { sign } from '../../scenes/teams/people.js';
import { stage } from './crew/parts.js';

const H = 520, SEAT = 330;
/** What the first one gets, and when; when the others get it, the sledge goes, the powder comes, and it starts again. */
const WEAR = [['Claude Code', 0.35], ['Node.js', 0.95], ['Chrome', 1.5], ['Docker', 2.05]];
const AT = { rest: 3.1, off: 4.1, puff: 9.3, end: 9.9 };
const INK = '#1b1d2a', RED = '#e2483f', CREAM = '#fff1d8';
/** The five: [name, width, height, its colour, its frame, what is drawn on it besides the face]. */
const KIDS = [
  ['laptop', 118, 122, '#c5cad0', '#aab0b8', '<path d="M-50-40h100M-50-28h100" stroke="#8b919b" stroke-width="7" stroke-dasharray="9 5"/>'],
  ['old one', 116, 138, '#e3d8b6', '#c4b793', '<path d="M12-26h34" stroke="#8f8467" stroke-width="6" stroke-linecap="round"/><circle cx="-40" cy="-26" r="6" fill="#59b36b"/>'],
  ['little one', 92, 92, '#5a616b', '#454b54', '<circle cx="34" cy="-16" r="4" fill="#7ee2b0"/>'],
  ['tower', 88, 172, '#2a2d38', '#1b1d25', '<circle cy="-34" r="20" fill="none" stroke="#ff5fa8" stroke-width="5"/><path d="M0-48v28M-14-34h28" stroke="#ff5fa8" stroke-width="3" opacity=".6"/>'],
  ['workstation', 126, 118, '#eef0f3', '#cfd4db', '<circle cy="-16" r="6" fill="#b3bac4"/>'],
];
const PLACE = [-332, -168, -14, 126, 294];

const boot = (x) => `<g class="five__w" data-w="3"><path d="M${x - 12} 20h24v22c14 1 20 8 20 18h-44z" fill="#7a4a2b"/><path d="M${x - 15} 16h30v12h-30z" fill="${CREAM}"/><path d="M${x - 14} 58h48v7h-48z" fill="#3d2616"/></g>`;
function kid([, w, h, coat, edge, more], i) {
  const f = h * 0.6, y = -h + 10, eyes = y + f * 0.42, e = Math.min(24, w * 0.2);
  return `<g transform="translate(${PLACE[i]} ${SEAT})"><g class="five__k" data-k="${i}" style="--i:${i}">
    <path d="M-20-6v44M20-6v44" stroke="${edge}" stroke-width="15" stroke-linecap="round"/><path d="M${-w / 2 + 4} ${-h * 0.36}q-26 14-14 44M${w / 2 - 4} ${-h * 0.36}q26 14 14 44" fill="none" stroke="${edge}" stroke-width="13" stroke-linecap="round"/>
    <rect x="${-w / 2}" y="${-h}" width="${w}" height="${h}" rx="16" fill="${coat}"/><rect x="${-w / 2 + 10}" y="${y}" width="${w - 20}" height="${f}" rx="10" fill="${INK}"/>${more}
    <g class="five__e" fill="#f6f3ec"><circle cx="${-e}" cy="${eyes}" r="6.5"/><circle cx="${e}" cy="${eyes}" r="6.5"/></g><path class="five__brr" d="M-15 ${eyes + 21}l6-6 6 6 6-6 6 6 6-6" fill="none" stroke="#9fd0f5" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/><path class="five__joy" d="M-13 ${eyes + 14}h26q-2 15-13 15t-13-15z" fill="#f6f3ec"/>
    <g class="five__w" data-w="2"><circle cx="${-w / 2 - 12}" cy="${-h * 0.36 + 46}" r="14" fill="${RED}"/><circle cx="${w / 2 + 12}" cy="${-h * 0.36 + 46}" r="14" fill="${RED}"/><path d="M${-w / 2 - 24} ${-h * 0.36 + 33}h24M${w / 2} ${-h * 0.36 + 33}h24" stroke="${CREAM}" stroke-width="8" stroke-linecap="round"/></g>
    <g class="five__w" data-w="1"><g class="five__tail"><path d="M${-w / 2 + 14} ${-h * 0.36 + 6}q-34 4-46 26" fill="none" stroke="${RED}" stroke-width="18"/><path d="M${-w / 2 - 14} ${-h * 0.36 + 12}l-9 14" stroke="${CREAM}" stroke-width="18"/></g><path d="M${-w / 2 - 4} ${-h * 0.36 + 4}q${w / 2 + 4} 16 ${w + 8} 0" fill="none" stroke="${RED}" stroke-width="20" stroke-linecap="round"/><path d="M${-w * 0.24} ${-h * 0.36 + 10}h9M${w * 0.16} ${-h * 0.36 + 10}h9" stroke="${CREAM}" stroke-width="18"/></g>
    <g class="five__w" data-w="0"><path d="M${-w * 0.42} ${-h + 4}c0-${(w * 0.62).toFixed(0)} ${w * 0.84}-${(w * 0.62).toFixed(0)} ${w * 0.84} 0z" fill="${RED}"/><circle cy="${-h - w * 0.5}" r="14" fill="${CREAM}"/><rect x="${-w * 0.48}" y="${-h - 8}" width="${w * 0.96}" height="19" rx="9.5" fill="${CREAM}"/>${sign('claude', -12, -h - w * 0.32, 24, CREAM)}</g>
    ${boot(-20)}${boot(20)}</g></g>`;
}
const SLEDGE = `<path d="M-430 ${SEAT + 2}h800q34 0 40-36" fill="none" stroke="#a8703c" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`;
const RUNNER = `<path d="M-392 ${SEAT + 10}v62M-130 ${SEAT + 10}v62M130 ${SEAT + 10}v62M330 ${SEAT + 10}v62" stroke="#8a5a2e" stroke-width="12"/><path d="M-440 ${SEAT + 76}h800q62 0 66-70" fill="none" stroke="#c9d2dc" stroke-width="12" stroke-linecap="round"/>`;
const pine = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})"><path d="M-6-16H6V8H-6z" fill="#5a4030"/><path d="M0-150l34 52H18l28 44H24l30 42H-54l30-42h-22l28-44h-16z" fill="var(--pine)"/><path d="M0-150l20 30q-20 10-40 0zM-30-68l12-20q18 10 36 0l12 20q-30 14-60 0z" fill="var(--snow)"/></g>`;
/** Two rows of trees, each drawn twice, so that it can go by for ever. */
const LAP = 1400, row = (y, k, list) => [0, LAP, 2 * LAP].map((lap) => list.map((x) => pine(x + lap - 1400, y + (hash(x, 1) - 0.5) * 22, k * (0.8 + hash(x, 2) * 0.5))).join('')).join('');
const FLAKES = Array.from({ length: 46 }, (_, i) => [hash(i, 1) * 2000 - 1000, hash(i, 2) * 520, 2.2 + hash(i, 3) * 3.4]);
const PUFF = Array.from({ length: 26 }, (_, i) => [(hash(i, 5) - 0.5) * 1180, SEAT + 30 - hash(i, 6) * 250, 90 + hash(i, 7) * 90]);

export const html = ({ id, more }) => `${head({ id, more, h2: 'Get one computer ready. The&nbsp;other&nbsp;four&nbsp;follow.', p: 'Save its agents, runtimes, tools and apps as a preset. Then choose the others, look over one list, and all of them are set&nbsp;up.' })}
  ${stage('five', H, `<circle cx="640" cy="40" r="42" fill="var(--sun)"/><path d="M-1000 250Q-640 130-300 214T360 176t640 34v400h-2000z" fill="var(--hill)"/><g class="five__far">${row(268, 0.62, [60, 190, 420, 560, 790, 1010, 1130, 1290])}</g>
    <path d="M-1000 300Q-500 250 0 300t1000 20v500h-2000z" fill="var(--snow)"/><g class="five__near">${row(330, 0.95, [20, 470, 960])}</g><path d="M-1000 408q500-14 1000 0t1000 0v500h-2000z" fill="var(--near)"/>
    <g class="five__s">${RUNNER}${SLEDGE}${KIDS.map(kid).join('')}</g><g class="five__spray">${[0, 1, 2, 3, 4, 5].map((i) => `<circle r="${12 + (i % 3) * 7}" fill="#fff"/>`).join('')}</g><g class="five__flakes">${FLAKES.map(([x, y, r]) => `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(1)}" fill="#fff"/>`).join('')}</g>
    <g class="five__puff">${PUFF.map(([x, y, r]) => `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(0)}" fill="#fff"/>`).join('')}</g>`, `<ul class="five__l">${WEAR.map(([x]) => `<li>${x}</li>`).join('')}</ul>`)}
  <div class="five__do"><p><b>5 of 5 are ready</b></p><button type="button">Five more</button></div>`;

export function mount(el) {
  const box = el.querySelector('.five'), kids = [...box.querySelectorAll('.five__k')].map((k) => [k, [...k.querySelectorAll('.five__w')]]), tags = [...box.querySelectorAll('li')], sledge = box.querySelector('.five__s'), far = box.querySelector('.five__far'), near = box.querySelector('.five__near'), spray = [...box.querySelectorAll('.five__spray circle')], flakes = [...box.querySelectorAll('.five__flakes circle')], puff = box.querySelector('.five__puff');
  const line = el.querySelector('.five__do b'), button = el.querySelector('button'), flag = (node, name, on) => { if (node.hasAttribute(name) !== on) node.toggleAttribute(name, on); };
  let now = STILL ? AT.off : 0, held = false, way = 0, speed = 0;
  const scene = timeline({ el: box, frame(t, dt) {
    const waits = now < AT.rest; now += dt; if (held && waits && now >= AT.rest) now = AT.rest - 0.001; if (now >= AT.end) now = 0;
    const rides = now > AT.off, dressed = kids.map(([k, clothes], i) => {
      let on = 0; clothes.forEach((c) => { const w = Number(c.dataset.w), at = i ? AT.rest + i * 0.09 + w * 0.1 : WEAR[w][1], k2 = STILL ? Number(now >= at) : clamp((now - at) / 0.24), y = -210 * (1 - k2 * k2); on += Number(now >= at); c.style.opacity = now >= at ? 1 : 0; c.style.transform = `translateY(${(w > 1 ? y * 0.5 : y).toFixed(1)}px)`; });
      flag(k, 'data-on', on >= clothes.length); return on >= clothes.length;
    });
    // Down the hill: the trees go by, faster and faster, and the five hop with every bump.
    speed = lerp(speed, rides && now < AT.puff ? 1 : 0, Math.min(1, dt * (rides ? 1.4 : 9))); way += dt * speed * 980; const hop = Math.abs(Math.sin(way * 0.0105)) * 15 * speed;
    far.style.transform = `translateX(${(-(way * 0.34) % LAP).toFixed(1)}px)`; near.style.transform = `translateX(${(-(way * 0.8) % LAP).toFixed(1)}px)`; sledge.style.transform = `translateY(${(-hop).toFixed(1)}px) rotate(${(speed * (3 + Math.sin(way * 0.0105) * 1.6)).toFixed(2)}deg)`; box.style.setProperty('--v', speed.toFixed(2));
    kids.forEach(([k], i) => { k.style.transform = dressed[i] ? `translateY(${(-Math.max(0, Math.sin(way * 0.0105 - i * 0.55)) * 13 * speed).toFixed(1)}px)` : `translateX(${(STILL ? 0 : Math.sin(t * 46 + i * 2) * 1.5).toFixed(1)}px)`; });
    spray.forEach((c, i) => { const p = (t * 1.7 + i / spray.length) % 1; c.style.transform = `translate(${(-430 - p * 240).toFixed(1)}px, ${(SEAT + 78 - Math.sin(p * Math.PI) * (50 + i * 11)).toFixed(1)}px)`; c.style.opacity = (speed * (1 - p)).toFixed(2); });
    flakes.forEach((c, i) => { const [x, y] = FLAKES[i], down = (y + t * (34 + (i % 5) * 9)) % 520, side = ((x - way * 0.5 + Math.sin(t + i) * 12 + 1000) % 2000 + 2000) % 2000; c.style.transform = `translate(${(side - 1000 - x).toFixed(1)}px, ${(down - y).toFixed(1)}px)`; });
    const cloud = now > AT.puff ? ease((now - AT.puff) / 0.45) : 1 - ease(now / 0.5), still = STILL || (now < 0.6 && way === 0); puff.style.opacity = still ? 0 : cloud.toFixed(2); puff.style.transform = `scale(${(0.6 + cloud * 0.5).toFixed(3)})`;
    tags.forEach((x, i) => flag(x, 'data-on', now >= WEAR[i][1] && !rides)); const ready = dressed.filter(Boolean).length; set(line, `${ready} of 5 ${ready === 1 ? 'is' : 'are'} ready`); set(button, now < AT.rest ? 'The same for the other four' : 'Five more');
  } });
  button.onclick = () => { held = true; line.parentElement.setAttribute('aria-live', 'polite'); now = now < AT.rest ? (STILL ? AT.off : AT.rest) : STILL ? AT.rest - 0.1 : AT.puff; scene.redraw(); };
}
