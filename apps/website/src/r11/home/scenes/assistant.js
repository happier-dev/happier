// A cherry tree. The assistant you chat with knows exactly which cherries it wants, and its arms end far below them. One of your agents climbs
// up, and together they have them. The others wait in line on the grass: press one, and it is its turn.
import { TREE_MARKS_URL } from '../../engines/tree-mark.js';
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../../scenes/scene.js';

const LINK = '<path fill="none" stroke="#33220f" stroke-width="2.4" stroke-linecap="round" d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>';
/** [name, its logo, its colour, the logo's colour, who climbs up, what the cherries are] */
const WHO = [['ChatGPT', 'openai', '#23a47f', '#fff', 'claude', 'Login tests'], ['Claude', 'claude', '#dd7b56', '#fff', 'codex', 'Release notes'], ['Grok Bot', 'grok', '#d6cfc0', '#1c1b19', 'antigravity', 'Import speed-up'], ['Cursor', 'cursor', '#7b8cf0', '#fff', 'claude', 'Dark mode'], ['Any MCP app', 'mcp', '#d3a66b', '#33220f', 'codex', 'Weekly report']];
const AGENT = { claude: '#e8895f', codex: '#efe9dc', antigravity: '#86a4ff' };

const sign = (id, size, ink) => (id === 'mcp' ? `<svg x="${-size / 2}" y="${-size / 2}" width="${size}" height="${size}" viewBox="2 2 20 20">${LINK}</svg>` : `<svg x="${-size / 2}" y="${-size / 2}" width="${size}" height="${size}" style="color:${ink}"><use href="${TREE_MARKS_URL}#${id}"/></svg>`);
const trunk = (hue) => `<rect x="-25" y="-98" width="50" height="64" rx="21" fill="${hue}"/><rect x="-25" y="-98" width="50" height="64" rx="21" fill="#000" opacity=".2"/>`;
/** Feet at 0,0 and 150 tall; arms and legs are drawn by the pose. An assistant is somebody who talks: its head is a speech bubble. An agent has
 *  the dark face our agents have everywhere on this site. */
const talker = (id, hue, ink) => `<g class="orch__b">${trunk(hue)}<path d="M-20-154h40c14 0 24 10 24 24v18c0 14-10 24-24 24h-28c-8 10-20 16-34 16 8-8 10-16 8-24-6-4-10-10-10-18v-16c0-14 10-24 24-24z" fill="${hue}"/><g transform="translate(0 -121)">${sign(id, 40, ink)}</g></g>`;
const worker = (id, hue) => `<g class="orch__b"><path d="M0-146v-14" stroke="${hue}" stroke-width="4"/><circle cy="-163" r="6" fill="${hue}"/>${trunk(hue)}<rect x="-41" y="-150" width="82" height="66" rx="25" fill="${hue}"/><rect x="-33" y="-142" width="66" height="50" rx="18" fill="#16181d"/><g transform="translate(0 -117)">${sign(id, 34, '#fff')}</g></g>`;
/** `at` is where somebody stands before a script runs, and where the arms are; everybody else is out of sight. */
const figure = (cls, hue, drawn, [at, arms] = []) => `<g class="${cls}" ${at ? `transform="${at}"` : 'style="display:none"'}><path class="orch__l" d="M-12-44V-6M12-44V-6" fill="none" stroke="${hue}" stroke-width="13" stroke-linecap="round"/>${drawn}<path class="orch__r" d="${arms || ''}" fill="none" stroke="${hue}" stroke-width="11" stroke-linecap="round"/></g>`;
const waiter = ([name, id, hue, ink], i) => `<button type="button" aria-pressed="${!i}"><svg viewBox="-46 -172 92 176" aria-hidden="true"><path d="M-12-40V-5M12-40V-5" stroke="${hue}" stroke-width="13" stroke-linecap="round"/><path d="M-22-80q-14 12-11 28M22-80q14 12 11 28" fill="none" stroke="${hue}" stroke-width="11" stroke-linecap="round"/>${talker(id, hue, ink)}</svg><span>${name}</span></button>`;

/** The name of a job on a paper tag, as wide as its words. */
const tag = (text) => `<g class="orch__n"><path d="M0 18v8" stroke="#e9dcc0" stroke-width="2"/><rect x="${-(text.length * 3.8 + 8)}" y="24" width="${text.length * 7.6 + 16}" height="25" rx="6" fill="#fffaf0"/><text y="42" text-anchor="middle" font-size="15.5" font-weight="600" fill="#2b2016">${text}</text></g>`;
const cherries = (x, y, i, name = '') => `<g class="orch__c" data-i="${i}" transform="translate(${x} ${y})">${name && tag(name)}<g><path d="M0-46C-3-30-10-20-12-8M0-46C4-30 11-22 13-3" fill="none" stroke="#6f8f3a" stroke-width="3" stroke-linecap="round"/><path d="M0-46c10-12 26-12 34-4-10 10-24 12-34 4z" fill="#5f9a3f"/><circle cx="-13" cy="4" r="13" fill="#d32f3f"/><circle cx="13" cy="9" r="13" fill="#e23d4b"/><path d="M-18-1q2-5 7-5M8 4q2-5 7-5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" opacity=".75"/></g></g>`;
/** Where the five they take hang, one a turn, high and low so that their names have room, and those nobody gets to today. */
const HANG = [[-2, 290], [172, 290], [-90, 226], [86, 226], [-176, 290]], MORE = [[-430, 214], [-352, 240], [-280, 232], [246, 246], [622, 262], [742, 256], [850, 232]], KEEP = [352, 266];
const LEAVES = [[-470, 168, 50], [-406, 134, 68], [-318, 152, 74], [-236, 116, 78], [-150, 146, 76], [-62, 112, 76], [28, 140, 82], [116, 108, 76], [208, 138, 84], [306, 96, 96], [414, 126, 100], [520, 82, 104], [628, 118, 104], [730, 90, 96], [824, 134, 84], [902, 160, 62], [966, 180, 40]];
const crown = (fill, dx, dy, k) => `<g fill="${fill}">${LEAVES.map(([x, y, r]) => `<circle cx="${x + dx}" cy="${y + dy}" r="${(r * k).toFixed(0)}"/>`).join('')}</g>`;
const DOTS = `<path d="${LEAVES.flatMap(([x, y, r]) => [[-0.4, 0.2], [0.3, -0.35], [0.45, 0.45]].map(([a, b]) => `M${(x + a * r).toFixed(0)} ${(y + b * r).toFixed(0)}h0`)).join('')}" stroke="#cf3b45" stroke-width="13" stroke-linecap="round"/>`;
const TREE = `<path d="M424 582c24-70 22-140 8-206-18-66-80-104-170-126l12-24c96 14 160 42 202 100 16-52 52-88 130-112l12 22c-66 34-96 82-100 152-4 80 4 134 34 194z" fill="var(--bark)"/>`;
const FLOWERS = [[-820, 606], [-640, 640], [-90, 618], [330, 640], [560, 612], [700, 650], [880, 616], [1040, 640]].map(([x, y]) => `<g transform="translate(${x} ${y})"><path d="M0-5h0M5-1h0M3 5h0M-3 5h0M-5-1h0" stroke="#fff" stroke-width="8" stroke-linecap="round"/><circle r="3" fill="#f6c945"/></g>`).join('');
/** What you didn't let them have hangs in a net, with a note. */
const NET = `<g transform="translate(${KEEP[0]} ${KEEP[1]})"><path d="M-4-44C-40-22-40 32 0 34S40-22 4-44M-29-14Q0 2 29-14M-31 8Q0 26 31 8M-16-32Q-20 6-9 33M16-32Q20 6 9 33M0-42v76" fill="none" stroke="#fff" stroke-width="2.2" opacity=".85"/><path d="M0 34v22" stroke="#e9dcc0" stroke-width="2"/><g transform="rotate(-5 0 72)"><rect x="-47" y="56" width="94" height="34" rx="5" fill="#f7ecd2"/><text y="79" text-anchor="middle" font-size="16" font-weight="600" fill="#5b4327">Not these</text></g></g>`;
const BASKET = '<g transform="translate(166 572)"><path d="M-36-34C-34-84 34-84 36-34" fill="none" stroke="#a8713c" stroke-width="7"/><g class="orch__in"></g><path d="M-44-38h88l-10 40q-34 7-68 0z" fill="#c98d4e"/><path d="M-42-26h84M-39-13h78" stroke="#a8713c" stroke-width="3.5"/><rect x="-49" y="-43" width="98" height="11" rx="5.5" fill="#dba564"/></g>';

export const html = ({ id, more }) => `<div class="orch">${head({ id, more, h2: 'Ask your assistant. Your&nbsp;agents&nbsp;do&nbsp;it.', p: 'ChatGPT, Claude, Cursor and any other that speaks MCP can start, check and steer your sessions, as far as you let&nbsp;them.' })}
  <div class="orch__s"><svg viewBox="-1300 0 2600 760" preserveAspectRatio="xMidYMin slice" aria-hidden="true"><path d="M-1300 520C-980 440-700 470-420 506S260 540 520 500s520-40 780 10v260h-2600z" fill="var(--far)"/><path d="M-1300 580c420-34 860-32 1300-26s880-10 1300 20v190h-2600z" fill="var(--grass)"/>${TREE}<g class="orch__t">${crown('var(--leaf-3)', 0, 34, 1)}${crown('var(--leaf-2)', 0, 8, 0.98)}${crown('var(--leaf-1)', -12, -14, 0.62)}${DOTS}${MORE.map(([x, y]) => cherries(x, y, '')).join('')}</g>${cherries(...KEEP, '')}${NET}${HANG.map(([x, y], i) => cherries(x, y, i, WHO[i][5])).join('')}${FLOWERS}${BASKET}${WHO.map(([, mark, hue, ink], i) => figure('orch__a', hue, talker(mark, hue, ink), i ? [] : ['translate(-56 574)', 'M-22-82Q-34-109-30-150M22-82Q34-109 30-150'])).join('')}${Object.entries(AGENT).map(([mark, hue]) => figure(`orch__g orch__g--${mark}`, hue, worker(mark, hue), mark === WHO[0][4] ? ['translate(-56 428) scale(.74)', 'M-22-82Q-40-91-44-104M22-82Q42-157 48-262'] : [])).join('')}</svg>
    <p class="orch__say">Got it!</p><p class="orch__d"><b>${WHO[0][5]}</b><span>Done</span></p></div>
  <div class="orch__q" role="group" aria-label="Whose turn is it?">${WHO.map(waiter).join('')}</div></div>`;

/** Seconds of one turn: it jumps and can't reach; an agent climbs up; a step to the side; picked; in the basket; home. */
const T = { here: 0.5, up: 2, on: 2.5, under: 3.3, pick: 3.9, in: 4.6, down: 5.7, end: 6.6 }, FEET = 574, n = (v) => v.toFixed(1);
export function mount(el) {
  const stage = el.querySelector('.orch__s'), people = [...el.querySelectorAll('.orch__a')], agents = Object.fromEntries(Object.keys(AGENT).map((k) => [k, el.querySelector(`.orch__g--${k}`)])), fruit = [...el.querySelectorAll('.orch__c')].filter((c) => c.dataset.i), names = fruit.map((c) => c.querySelector('.orch__n')), leaves = el.querySelector('.orch__t'), basket = el.querySelector('.orch__in'), say = el.querySelector('.orch__say'), done = el.querySelector('.orch__d'), line = [...el.querySelectorAll('.orch__q button')];
  // Read once and again after a resize: asking for it in every frame would make the browser lay the page out each time.
  let wide = innerWidth; addEventListener('resize', () => { wide = innerWidth; });
  let who = 0, began = 0, scene;
  /** Puts somebody somewhere: feet at x,y, `arms` as two hands from the shoulders, `step` moves the legs. */
  function stand(g, x, y, { tilt = 0, size = 1, squash = 0, hands, step = 0, look = 0 }) {
    g.style.display = ''; g.setAttribute('transform', `translate(${n(x)} ${n(y)}) rotate(${n(tilt)}) scale(${n(size * 100 * (1 + squash * 0.5)) / 100} ${n(size * 100 * (1 - squash)) / 100})`);
    g.querySelector('.orch__l').setAttribute('d', `M-12-44L${n(-12 + step * 8)} ${n(-6 - Math.max(0, step) * 11)}M12-44L${n(12 - step * 8)} ${n(-6 - Math.max(0, -step) * 9)}`);
    g.querySelector('.orch__r').setAttribute('d', hands.map(([hx, hy], i) => { const s = i ? 22 : -22; return `M${s}-82Q${n(s + (hx - s) * 0.4 + (i ? 9 : -9))} ${n(-82 + (hy + 82) * 0.4)} ${n(hx)} ${n(hy)}`; }).join(''));
    g.querySelector('.orch__b').setAttribute('transform', `rotate(${n(look)} 0 -90)`);
  }
  const DOWN = [[-33, -52], [33, -52]], UP = [[-34, -176], [34, -176]];
  function frame(t) {
    let u = STILL ? T.pick + 0.02 : t - began; if (!STILL && u > T.end) { turn((who + 1) % WHO.length); began = t; u = 0; }
    const [, , , , helper, job] = WHO[who], [cx, cy] = HANG[who], x0 = Math.max(cx - 74, -200), phone = wide < 700, size = phone ? 0.8 : 1, from = wide < 1180 ? -wide / 2 / size - 60 : -210, k = (a, b) => ease((u - a) / (b - a));
    const jump = u > T.here && u < T.up ? Math.abs(Math.sin(((u - T.here) / (T.up - T.here)) * Math.PI * 2)) : 0, cheer = u > T.in && u < T.down ? Math.abs(Math.sin((u - T.in) * 7)) : 0;
    const x = lerp(lerp(lerp(from, x0, k(0, T.here)), cx - 36, k(T.on, T.under)), from, k(T.down + 0.1, T.end)), walking = u < T.here || (u > T.on + 0.1 && u < T.under - 0.1) || u > T.down + 0.1, y = FEET - jump * 54 - cheer * 10, wobble = u > T.on && u < T.down ? Math.sin(u * 7) * 2.2 : 0;
    people.forEach((g, i) => { if (i !== who) g.style.display = 'none'; });
    stand(people[who], x, y, { tilt: walking ? Math.sin(u * 14) * 2 : wobble * 0.4, squash: jump ? (0.12 - jump * 0.18) : u > T.on && u < T.on + 0.25 ? 0.1 : 0, hands: u > T.here && u < T.up ? UP.map(([a, b]) => [a + Math.sin(u * 20) * 3, b]) : u > T.on && u < T.down ? [[-30, -150], [30, -150]] : DOWN, step: walking ? Math.sin(u * 14) : jump ? 0.4 : 0, look: u > T.here && u < T.under ? -6 : 0 });
    // The agent sits by the basket until it is called, climbs up, and gets down again when the basket is full.
    const climb = k(T.up, T.on) * (1 - k(T.down - 0.35, T.down)), top = y - 146, ax = lerp(96 + (cx > 20 ? 170 : 0), x, climb), ay = lerp(FEET + 6, top, climb) - Math.sin(climb * Math.PI) * 70, reach = k(T.under, T.pick) * (1 - k(T.pick + 0.1, T.pick + 0.5));
    Object.entries(agents).forEach(([id, g]) => { if (id !== helper) g.style.display = 'none'; });
    const small = 0.74, hand = [(cx - ax) / small, (cy - 40 - ay) / small];
    stand(agents[helper], ax, ay, { size: small, tilt: wobble * 1.6, step: climb > 0 && climb < 1 ? 0.8 : 0, look: reach * 6, hands: [[lerp(-33, -44, climb), lerp(-52, -104, climb) - cheer * 40], [lerp(lerp(33, 40, climb), hand[0], reach), lerp(lerp(-52, -120, climb) - cheer * 40, hand[1], reach)]] });
    fruit.forEach((c, i) => {
      const [hx, hy] = HANG[i], fall = i === who ? clamp((u - T.pick) / (T.in - T.pick)) : i < who ? 1 : 0, gx = lerp(hx, 166 + ((i * 17) % 40) - 20, fall), gy = lerp(hy, 528, fall * fall) - Math.sin(fall * Math.PI) * 46;
      const sway = fall ? fall * 200 : Math.sin(t * 1.6 + i) * 4 + (i === who && u > T.here && u < T.up ? Math.sin(u * 9) * 3 : 0); c.setAttribute('transform', `translate(${n(gx)} ${n(gy)}) rotate(${n(sway)} 0 -46)`); c.style.opacity = fall >= 1 ? 0 : 1; names[i].style.opacity = clamp(1 - fall * 5);
    });
    const full = who + (u >= T.in ? 1 : 0); if (basket.dataset.n !== String(full)) { basket.dataset.n = full; basket.innerHTML = [[-22, -44], [16, -46], [-4, -54], [30, -42], [6, -64]].slice(0, full).map(([a, b]) => `<circle cx="${a - 7}" cy="${b}" r="11" fill="#d32f3f"/><circle cx="${a + 9}" cy="${b + 3}" r="11" fill="#e23d4b"/>`).join(''); }
    leaves.setAttribute('transform', `translate(0 ${n(u > T.pick && u < T.pick + 0.7 ? -Math.sin((u - T.pick) * 18) * 6 * (1 - (u - T.pick) / 0.7) : 0)})`);
    const words = u < T.up ? 'I know which one!' : u < T.pick ? 'Left a bit… that one!' : 'Got it!', on = u > T.here && u < (phone ? T.up : T.down - 0.4); set(say, words); say.style.opacity = on ? 1 : 0; say.style.transform = phone ? `translate(calc(-50% + ${n((x + (x > 0 ? -140 : 140)) * size)}px), ${n((FEET - 186) * size)}px)` : `translate(calc(-100% + ${n(x - 54)}px), ${n(FEET - 166)}px)`;
    set(done.firstChild, job); done.style.opacity = k(T.in - 0.1, T.in + 0.15) * (1 - k(T.end - 0.4, T.end - 0.1)); done.style.transform = `translate(calc(-50% + ${phone ? 96 : 166}px), ${n((FEET - 128 - k(T.in - 0.1, T.in + 0.3) * 14) * size)}px)`;
  }
  const turn = (i) => { who = i; press(line, i); };
  scene = timeline({ el: stage, frame });
  line.forEach((b, i) => { b.onclick = () => { turn(i); began = scene.t; scene.redraw(); }; });
}
