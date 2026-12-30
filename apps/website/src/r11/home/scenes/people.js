// The checkout belt. Everybody ducks behind their own shopping, and you guess who it is; press it and they look up and say one sentence.
// The white packet is what they hand over: the agent at the till takes it, and the receipt says what came back.
import { head } from '../../scenes/markup.js';
import { STILL, ease, timeline } from '../../scenes/scene.js';
import { stand } from '../../scenes/discussions/cast.js';
import { person } from '../../scenes/teams/people.js';

const r = (x, y, w, h, fill, rx = 3, more = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"${more}/>`;
const c = (x, y, radius, fill) => `<circle cx="${x}" cy="${y}" r="${radius}" fill="${fill}"/>`;
const p = (d, fill, more = '') => `<path d="${d}" fill="${fill}"${more}/>`;
const line = (d, stroke, w, more = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${more}/>`;
const says = (x, y, text, size, fill, more = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="middle"${more}>${text}</text>`;

/** The shopping stands on y = 0; a group is 340 wide around x = 0, with room for a head in the middle. */
const nappies = p('M-160-92q46-10 92 0l4 92h-100z', '#8fc4ea') + r(-160, -66, 92, 40, '#fff', 8) + c(-114, -46, 15, '#f3c9a8') + c(-119, -48, 2, '#40302a') + c(-109, -48, 2, '#40302a') + line('M-118-41q4 4 8 0', '#40302a', 1.8) + p('M-118-62q6-8 7 1z', '#40302a');
const coffee = p('M-58-58l6-10h34l6 10v58h-46z', '#5a3626') + r(-58, -40, 46, 24, '#e9c48d', 0) + p('M-44-33h15v6a6 6 0 0 1-6 6h-3a6 6 0 0 1-6-6zM-29-31q8 1 0 7z', '#5a3626');
const vase = line('M-132-60c-4-18-14-26-10-44M-128-62c6-14 2-28 16-40M-130-70c2-12 12-18 24-18', '#6c5a3d', 3) + [[-142, -104], [-112, -102], [-106, -88], [-136, -86], [-122, -84]].map(([x, y]) => c(x, y, 5.5, '#f4f0e6')).join('') + p('M-142-66h26l-3 10c22 12 20 56-2 56h-17c-24 0-24-44-2-56z', '#2f63b4') + line('M-154-26q12-9 24 0t24 0', '#dfe9f7', 3.5);
const plates = [0, 1, 2, 3].map((i) => `<ellipse cx="-52" cy="${-6 - i * 9}" rx="42" ry="8" fill="${i % 2 ? '#f6f1e6' : '#ddd2bd'}" stroke="#b9ab91" stroke-width="1"/>`).join('');
const tie = p('M-150-10l14 2 12-2 4 16 12 62-15 14-17-13 6-62z', '#b3392f') + line('M-141 16l22-6M-138 34l26-7M-137 52l28-8', '#f0c25a', 4) + p('M-150-14h30l-4 16h-20z', '#93291f');
const sandwich = p('M-100 0l62-62v62z', '#f2dcae') + p('M-86 0l48-48v10L-76 0z', '#7fb35a') + p('M-68 0l30-30v9L-59 0z', '#d9594a') + line('M-100 0l62-62v62z', '#fff', 3, ' opacity=".8"');
const cans = [0, 1, 2].map((i) => `<g transform="translate(${-150 + i * 34} 0)">${r(0, -74, 29, 74, '#1e2126', 6)}${r(3, -77, 23, 6, '#c9ced6', 3)}${p('M17-62L7-36h7l-3 22 13-30h-8l6-18z', '#b7f34a')}</g>`).join('');
const pizza = r(-50, -26, 96, 26, '#d5483b', 3) + r(-50, -26, 96, 7, '#f0c25a', 3) + says(-2, -6, 'PIZZA', 13, '#fff', ' font-weight="700" letter-spacing="1.5"');
const board = `<g transform="translate(-116 0) rotate(9)">${r(-15, -108, 30, 104, '#e8734f', 15)}${line('M-7-88l14 10M-7-74l14 10M-7-60l14 10', '#ffd9a0', 4)}${[-88, -26].map((y) => r(-24, y, 9, 14, '#f4e9d0', 4) + r(15, y, 9, 14, '#f4e9d0', 4)).join('')}</g>`;
const peas = p('M-84-42q6-6 40-2 32-4 38 2l-3 42h-72z', '#3f8f5d') + r(-72, -32, 52, 18, '#e9f5e4', 9) + [-62, -52, -42, -32].map((x) => c(x, -23, 5, '#62b06b')).join('');
const plaster = c(16, -15, 15, '#f7efe2') + c(16, -15, 5, '#d8c8ac') + r(14, -30, 24, 30, '#f7efe2', 2);
const cake = r(-150, -8, 104, 8, '#fff', 4) + r(-142, -46, 88, 38, '#f3b7c3', 6) + p('M-142-40q0-10 8-10h72q8 0 8 10v8q-11 12-22 0-11 12-22 0-11 12-22 0-11 12-22 0z', '#fff8f0') + [-128, -108, -88, -68].map((x) => r(x - 2.5, -70, 5, 21, '#5aa9d8', 2) + `<g class="bl__fire">${p(`M${x}-84q7 9 0 13-7-4 0-13z`, '#ffb52e')}</g>`).join('');
const horn = p('M-34-10l46-14v26z', '#8d6bd1') + line('M-20-14l3 9M-6-18l3 15', '#ffd75e', 4) + c(-36, -10, 4, '#ffd75e');
const flowers = line('M-112-30l-20-46M-108-30l2-58M-104-30l24-48', '#4f8a4d', 4) + [[-134, -80, '#ef6b61'], [-106, -92, '#f6c445'], [-78, -80, '#ee8fb0'], [-120, -66, '#f6c445'], [-94, -66, '#ef6b61']].map(([x, y, f]) => [0, 1, 2, 3, 4].map((i) => c(x + Math.round(Math.cos(i * 1.257) * 8), y + Math.round(Math.sin(i * 1.257) * 8), 6.5, f)).join('') + c(x, y, 5, '#7a4a26')).join('') + p('M-142-58l34 14 36-14-22 58h-26z', '#e8ddc6') + p('M-108-44l36-14-22 58h-14z', '#d3c4a5');
const chocolates = r(-56, -24, 84, 24, '#7a2f45', 4) + r(-20, -24, 12, 24, '#f0c25a', 0) + line('M-14-24q-16-16-18-4t18 4q16-16 18-4t-18 4', '#f0c25a', 4);
const cactus = p('M-150-34h52l-7 34h-38z', '#c9764f') + r(-153, -40, 58, 11, '#dd8a62', 3) + r(-137, -96, 26, 58, '#4f9a62', 13) + line('M-137-64h-9v-14M-111-56h9v-18', '#4f9a62', 10) + c(-124, -98, 6, '#f08fae') + line('M-124-86v36M-131-78v20M-117-78v20', '#a7d8a4', 1.6, ' stroke-dasharray="1 6"');
const lunch = r(-66, -34, 72, 34, '#e9b13c', 8) + r(-66, -20, 72, 4, '#b98420', 0) + line('M-42-34q12-14 24 0', '#b98420', 5) + c(26, -12, 12, '#cf4438') + line('M26-23q1-7 6-9', '#6b4326', 3);

/** Our own brand: plain white, and in black what it is. */
const packet = (words) => `<g class="bl__pk">${p('M158-90l12 7v83h-12z', '#c9c5bb')}${r(42, -92, 116, 92, '#fff', 3)}${words.map((w, i) => says(100, (words.length > 1 ? -62 : -52) + i * 20, w, w.length > 11 ? 14.5 : 16.5, '#191817', ' font-weight="700" letter-spacing="-.4"')).join('')}${line('M66-9v-15M70-9v-15M76-9v-15M79-9v-15M86-9v-15M92-9v-15M95-9v-15M101-9v-15M107-9v-15M110-9v-15M116-9v-15M122-9v-15M125-9v-15M133-9v-15', '#191817', 2, ' stroke-linecap="butt"')}<path class="bl__red" d="M30-17H172"/></g>`;
/** What somebody wears or carries on top of the shared drawing of a person. */
const with_ = (who, more = '') => person(who).replace('</svg>', `${more}</svg>`);
const baby = p('M30 134c-2-26 22-38 44-26 14 8 18 18 16 26z', '#f4efe4') + c(74, 106, 13, '#8a5636') + p('M61 104c2-16 24-16 26 0-8-5-18-5-26 0z', '#2c211b') + line('M68 109q3 2 6 0M78 109q3 2 5 0', '#221d1b', 1.6);
const sling = p('M34 84l12-6 48 44-6 12H42z', '#5d8fc9') + p('M50 134c-2-20 32-22 38 0z', '#fffaf0') + line('M60 126l8-3M66 130l10-2', '#d8574b', 1.8);
const party = p('M42 22L56-16 76 18q-17-6-34 4z', '#5aa9d8') + line('M49 8l18-6M53-4l10-3', '#ffd75e', 4) + c(56, -17, 6, '#ffd75e');

// [what the button is called, the shopping, the packet, the person, the sentence, its use case, what the receipt says]
const QUEUE = [
  ['Nappies, coffee and Tuesday’s bug', nappies + coffee, ['Tuesday’s', 'bug'], with_({ hair: 'short', tint: 1, skin: 3, cloth: '#e8a13a', extra: 'glasses' }, baby), 'She’s asleep on my arm. I have ten minutes and one thumb.', ['on-the-go', 'Fix it from your phone'], 'fixed'],
  ['A vase, plates and the winter sale', vase + plates, ['The winter', 'sale'], with_({ hair: 'bald', tint: 5, skin: 1, cloth: '#3e8d8d' }), 'It starts tomorrow, and my page still says autumn.', ['marketing', 'Launch a page'], 'page is ready'],
  ['Three energy drinks, a pizza and 43 issues from strangers', cans + pizza, ['43 issues', 'from strangers'], with_({ hair: 'bun', tint: 1, skin: 4, cloth: '#8d6bd1' }), 'They’re all lovely. I just have a day job, too.', ['software-factory', 'From an issue to a merge'], '12 fixed, 31 sorted'],
  ['A tie, a sandwich and the monthly report', tie + sandwich, ['The monthly', 'report'], with_({ hair: 'bob', tint: 2, skin: 2, cloth: '#4a7fd6' }), 'Every first Monday. This time it was there before I was.', ['repeat-a-report', 'Repeat a report'], 'ready to read'],
  ['A skateboard, frozen peas, a bandage and all my typing', board + peas + plaster, ['All my', 'typing'], with_({ hair: 'curls', tint: 5, skin: 0, cloth: '#d8574b', extra: 'glasses' }, sling), 'Two weeks in plaster. So I talk. I’d do that jump again.', ['voice-colleague', 'Talk it through'], 'said, not typed'],
  ['A birthday cake, a party horn and a website that is down', cake + horn, ['The website', 'is down'], with_({ hair: 'swoop', tint: 3, skin: 5, cloth: '#3f9b74' }, party), 'Of course it is. It’s my birthday.', ['servers-and-incidents', 'Find out what broke'], 'up again'],
  ['Flowers, chocolates and Dad’s laptop', flowers + chocolates, ['Dad’s', 'laptop'], with_({ hair: 'long', tint: 1, skin: 3, cloth: '#c9764f' }), 'He lives six hours away. All he has to do is press Allow.', ['it-support', 'Fix a computer that isn’t yours'], 'runs again'],
  ['A cactus, a lunch box and a first day at work', cactus + lunch, ['My first', 'day'], with_({ hair: 'beanie', tint: 0, skin: 2, cloth: '#5b6b7d' }), 'It’s nine. I’d like to look busy by quarter past.', ['onboard-an-engineering-team', 'Start somebody new'], 'working by 9:15'],
];
const N = QUEUE.length, name = (i) => QUEUE[i][2].join(' ');
const row = (i) => `<li><span>${name(i)}</span><b>${QUEUE[i][6]}</b></li>`;
const kid = `<svg class="bl__kid" viewBox="0 0 90 150" aria-hidden="true"><path d="M34 104v36M54 104v36" stroke="#3b5b8c" stroke-width="12" stroke-linecap="round"/><path d="M26 148c0-9 15-9 15 0zM47 148c0-9 15-9 15 0z" fill="#d8574b"/><path d="M26 112V76c0-12 36-12 36 0v36z" fill="#f0c25a"/><path d="M27 90h34M27 101h34" stroke="#d98a2b" stroke-width="4"/><circle cx="44" cy="48" r="20" fill="#8a5636"/><path d="M23 50c-2-30 44-30 42 0-2 12-10 17-21 17s-19-5-21-17z" fill="#2c211b"/><circle cx="21" cy="42" r="9" fill="#2c211b"/><circle cx="67" cy="42" r="9" fill="#2c211b"/><g class="bl__arm"><path d="M58 80L74 34" stroke="#f0c25a" stroke-width="10" stroke-linecap="round"/><circle cx="75" cy="29" r="6.5" fill="#8a5636"/><rect x="58" y="14" width="36" height="14" rx="2" fill="#7a2f45"/><rect x="58" y="14" width="12" height="14" rx="2" fill="#d9d4ca"/></g></svg>`;

const bag = `<svg class="bl__bag" viewBox="0 0 104 100" aria-hidden="true">${r(20, 4, 44, 40, '#fff')}${line('M28 14h26M28 22h18', '#191817', 4, ' stroke-linecap="butt"')}${r(60, 12, 24, 30, '#f0c25a')}${p('M4 26l10-7 9 7 10-7 9 7 10-7 9 7 10-7 9 7 10-7 9 7v74H4z', '#c99a63')}${p('M82 25l9-6 9 7v74H82z', '#ae8049')}</svg>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'What would you hand over&nbsp;first?', p: 'Everybody brings something different. Your agents take it from there.' })}
  <div class="bl"><div class="bl__shelf" aria-hidden="true"></div>
    <div class="bl__q" aria-hidden="true">${QUEUE.map((x, i) => `<div class="bl__p" style="--k:${i}"${i ? '' : ' data-up'}>${x[3]}</div>`).join('')}</div>
    <div class="bl__belt" aria-hidden="true"><i></i></div>
    <div class="bl__line">${QUEUE.map(([label, things, words, , line_, [to, link]], i) => `<div class="bl__g" style="--k:${i}"${i ? '' : ' data-up'}><button type="button" aria-expanded="${!i}" aria-label="${label}"><svg viewBox="-170 -120 340 120" aria-hidden="true">${things}${packet(words)}</svg></button><div class="bl__say card"><p>${line_}</p><a href="/use-cases/${to}">${link} <span aria-hidden="true">→</span></a></div><span class="bl__bar" aria-hidden="true">Next, please</span>${i ? '' : kid}</div>`).join('')}</div>
    <div class="bl__till"><div class="bl__who bl__who--1" aria-hidden="true">${stand('claude')}<em>Beep.</em></div><div class="bl__who bl__who--2" aria-hidden="true">${stand('codex')}</div><div class="bl__box" aria-hidden="true"><i></i></div>${bag}
      <ul class="bl__rec" aria-label="Receipt">${row(0)}</ul></div>
    <p class="bl__do"><button type="button">Next, please</button><span>Whose is that? Press the shopping.</span></p>
  </div>`;

/** One customer: the belt moves up, they look up, the packet is scanned, they duck again. Seconds. */
const MOVE = 1, UP = 1.05, SCAN = 1.8, DUCK = 5.6, LEN = 5.9, HOLD = 9;
export function mount(el) {
  const groups = [...el.querySelectorAll('.bl__g')], people = [...el.querySelectorAll('.bl__p')], belt = el.querySelector('.bl__belt i'), till = el.querySelector('.bl__till'), receipt = el.querySelector('.bl__rec');
  let at = 0, clock = UP - 0.5, up = -1, held = -1, until = 0, now = 0, printed = -1, placed = NaN;
  function show(i) {
    if (up === i) return; up = i;
    groups.forEach((g, k) => { g.toggleAttribute('data-up', k === i); people[k].toggleAttribute('data-up', k === i); g.firstElementChild.setAttribute('aria-expanded', String(k === i)); });
  }
  function place(s) {
    if (s === placed) return; placed = s;
    groups.forEach((g, i) => { const k = (((i - s) % N) + N + 1) % N - 1; g.style.transform = people[i].style.transform = `translateX(calc(var(--g) * ${(-k).toFixed(4)}))`; });
    belt.style.setProperty('--s', (s % 1).toFixed(4));
  }
  function print(i) {
    if (printed === i) return; printed = i;
    receipt.insertAdjacentHTML('afterbegin', row(i)); while (receipt.children.length > 4) receipt.lastElementChild.remove();
    till.toggleAttribute('data-beep', true);
  }
  const free = () => { held = -1; };
  function next() { free(); print(at); at = (at + 1) % N; clock = STILL ? SCAN : 0; if (STILL) { place(at); show(at); print(at); } else { show(-1); till.removeAttribute('data-beep'); } }

  groups.forEach((g, i) => {
    const button = g.firstElementChild;
    button.addEventListener('click', () => { if (up === i) { free(); show(-1); if (i === at) clock = Math.max(clock, DUCK); return; } held = i; until = now + HOLD; if (i !== at && g.getBoundingClientRect().left < 170) { at = (at + 1) % N; clock = 0; if (STILL) place(at); } show(i); });
    // Somebody who comes by keyboard gets the whole group in front of the till.
    button.addEventListener('focus', () => { if (!button.matches(':focus-visible')) return; at = i; clock = MOVE; held = i; until = now + HOLD; place(at); });
  });
  el.querySelector('.bl__do button').addEventListener('click', next);

  receipt.replaceChildren(); show(-1);
  return timeline({
    el,
    frame(t, dt) {
      now = t;
      if (STILL) { if (up < 0 && printed < 0) { place(0); show(0); print(0); } return; }
      if (held >= 0) { if (groups[held].matches(':hover, :focus-within')) until = Math.max(until, t + 2.5); if (t > until) free(); else if (clock >= MOVE) return; }
      clock += dt; if (clock > LEN) { clock = 0; at = (at + 1) % N; till.removeAttribute('data-beep'); }
      place(at - 1 + ease(clock / MOVE)); if (held >= 0) return; show(clock > UP && clock < DUCK ? at : -1); if (clock > SCAN && clock < DUCK) print(at);
    },
  });
}
