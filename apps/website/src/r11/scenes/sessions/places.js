// One conversation goes on while the day moves past behind it: the desk, the train, a terminal, the sofa. What holds it changes shape
// round it (app.js), and the same messages glide to their new place. Press a place to go there.
import { STILL, timeline } from '../scene.js';
import { FRAMES, calls, compose, header } from './app.js';

/** Where you are, and the second you get there. The first change comes at once; a round after the first takes its time. */
const PLACES = [{ id: 'desk', at: 0, time: '9:12', name: 'At your desk' }, { id: 'phone', at: 1.6, time: '12:40', name: 'On the train' }, { id: 'term', at: 4.6, time: '15:10', name: 'In a terminal' }, { id: 'pad', at: 7.6, time: '20:30', name: 'On the sofa' }];
const LEN = 11.4, LATER = 1.5;
const LINES = [
  ['you', 'Let people pick up their order on Sundays.'], ['agent', 'On it. Reading the order page.'],
  ['calls', calls({ sum: 'Read a file, searched once', rows: [['eye', 'Read File', 'src/orders/OrderPage.tsx'], ['eye', 'Search Content', 'openingDays']], out: [['Read(src/orders/OrderPage.tsx)', 'Read 84 lines']] })],
  ['agent', 'Sunday is in the calendar.'], ['you', 'And we’re closed on holidays.'], ['agent', 'Good to know. Taking them out.'],
  ['calls', calls({ sum: 'Edited a file, ran the tests', rows: [['pencil', 'Edit', 'src/orders/holidays.ts'], ['terminal', 'Run', 'pnpm test pickup']], out: [['Update(src/orders/holidays.ts)', 'Added 21 lines'], ['Bash(pnpm test pickup)', '14 passed']] })],
  ['agent', 'Holidays are out. 14 tests pass.'], ['you', 'Try it on a small phone too.'], ['agent', 'The button was cut off. It fits.'], ['agent', 'One pull request, ready for you.'],
];
/** [second, first line you see, last line]: the conversation goes on, and what is read moves up. */
const STEPS = [[0, 0, 3], [1.6, 0, 3], [2.4, 0, 4], [3.5, 1, 5], [4.6, 3, 5], [5.3, 3, 6], [6.3, 3, 7], [7.6, 5, 7], [8.3, 6, 8], [9.2, 7, 9], [10.1, 7, 10]];
const EASE = 'cubic-bezier(.32, .72, 0, 1)', TURN = 500;

/* What stands at each place, on one floor: left of the conversation and right of it. Each place has its own light. */
const art = (side, inner) => `<svg class="plc__a plc__a--${side}" viewBox="0 0 360 330" aria-hidden="true">${inner}</svg>`;
const f = (fill, d) => `<path fill="${fill}" d="${d}"/>`, st = (stroke, w, d) => `<path fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`, dot = (fill, x, y, r) => `<circle fill="${fill}" cx="${x}" cy="${y}" r="${r}"/>`;
const TABLE = f('#8a573a', 'M0 246h360v13H0z') + f('#6d4029', 'M28 259h11v71H28zM320 259h11v71h-11z');
const trees = (x) => `<g transform="translate(${x} 0)">${f('#3f7354', 'M0 190q85-36 170 0t170 0v40H0z')}${st('#5b3a28', 7, 'M64 184v-34M240 180v-30')}${dot('#4f8a62', 64, 138, 21)}${dot('#58966b', 240, 134, 25)}${st('#e8dcc4', 4, 'M150 60v150')}</g>`;
const train = (id, seats) => `<clipPath id="${id}"><rect x="14" y="36" width="332" height="176" rx="38"/></clipPath><rect fill="#a9d0e6" x="14" y="36" width="332" height="176" rx="38"/><g clip-path="url(#${id})">${dot('#fbe7b2', 262, 78, 19)}<g class="plc__far">${[0, 340, 680].map((x) => `<path fill="#7fb08a" transform="translate(${x} 0)" d="M0 150C40 110 90 104 130 132S210 160 240 128S310 104 340 150V230H0Z"/>`).join('')}</g><g class="plc__near">${[0, 340, 680].map(trees).join('')}</g></g><rect fill="none" stroke="#7a5268" stroke-width="9" x="14" y="36" width="332" height="176" rx="38"/>${seats}`;
const WORLD = {
  desk: [
    `<rect fill="#f6d49b" x="36" y="14" width="196" height="178" rx="12"/>${dot('#f08a4b', 98, 92, 31)}${f('#d99a5c', 'M36 158q50-34 98-10t98-16v48q0 12-12 12H48q-12 0-12-12z')}<rect fill="none" stroke="#efe6d6" stroke-width="8" x="36" y="14" width="196" height="178" rx="12"/>${st('#efe6d6', 6, 'M134 14v178M36 104h196')}${TABLE}${f('#4f8f63', 'M286 210c-2-30-20-44-38-46 0 22 12 40 38 46zM287 210c0-36 14-58 36-62 2 28-10 52-36 62z')}${f('#6bab7c', 'M285 210c-6-24-2-52 8-68 12 18 12 46-8 68z')}${f('#c8643f', 'M268 246l-7-38h50l-7 38z')}`,
    `${TABLE}${f('#ffcf7d', 'M150 106l46 24 6 116H62z').replace('/>', ' opacity=".22"/>')}${st('#efe6d6', 7, 'M222 240L258 150L196 94')}${f('#e5a93c', 'M182 74l42 34-48 34q-32-34 6-68z')}${f('#efe6d6', 'M190 240q0-6 6-6h56q6 0 6 6v6h-68z')}${f('#3f8f85', 'M70 204h48v30q0 12-12 12H82q-12 0-12-12z')}${st('#3f8f85', 6, 'M118 212q18 0 16 12t-18 12')}${st('#efe6d6', 3.5, 'M84 192q-6-10 0-18M102 192q-6-10 0-18')}<rect fill="#c8643f" x="272" y="228" width="80" height="18" rx="3"/><rect fill="#efe6d6" x="280" y="212" width="66" height="16" rx="3"/><rect fill="#5676b8" x="276" y="198" width="70" height="14" rx="3"/>`,
  ],
  phone: [
    train('plc-w1', f('#54384c', 'M30 330v-54q0-26 26-26h124q26 0 26 26v54zM216 330v-54q0-26 26-26h124q26 0 26 26v54z') + f('#a5566f', 'M46 330v-48q0-14 14-14h116q14 0 14 14v48zM232 330v-48q0-14 14-14h116q14 0 14 14v48z')),
    train('plc-w2', f('#54384c', 'M-42 330v-54q0-26 26-26h124q26 0 26 26v54zM144 330v-54q0-26 26-26h124q26 0 26 26v54z') + f('#a5566f', 'M-26 330v-48q0-14 14-14h116q14 0 14 14v48zM160 330v-48q0-14 14-14h116q14 0 14 14v48z')),
  ],
  term: [
    `<rect fill="#2e3340" x="60" y="26" width="210" height="304" rx="14"/>${Array.from({ length: 7 }, (_, r) => `<rect fill="#434a5a" x="76" y="${44 + r * 39}" width="178" height="28" rx="6"/>${Array.from({ length: 4 }, (_, k) => `<circle class="led${(r + k) % 2 ? ' led--2' : ''}" fill="${(r * 3 + k) % 5 ? '#5ad38c' : '#ffbe5c'}" cx="${92 + k * 14}" cy="${58 + r * 39}" r="3.6"/>`).join('')}${st('#6a7388', 4, `M196 ${58 + r * 39}h42`)}`).join('')}${st('#d9795a', 5, 'M270 70h38v260')}${st('#6f9fd8', 5, 'M270 109h20v221')}`,
    `<rect fill="#ece6da" x="60" y="14" width="258" height="150" rx="10"/>${st('#5676b8', 4, 'M86 48h70v34H86zM214 40h78v34h-78z')}${st('#c8643f', 4, 'M214 104h78v34h-78z')}${st('#8a8577', 4, 'M156 65h36M192 57v64M192 57h22M192 121h22')}${f('#5ea87a', 'M92 114l24 15-24 15z')}${TABLE}<rect fill="#2e3340" x="106" y="172" width="158" height="62" rx="7"/>${st('#5ad38c', 4, 'M122 189h40')}${st('#7e88a0', 4, 'M122 203h70M122 217h30')}${f('#434a5a', 'M170 234h30v12h-30z')}`,
  ],
  pad: [
    `${dot('#ffc56b', 76, 80, 78).replace('/>', ' opacity=".2"/>')}${f('#ffcf7d', 'M42 102l15-58h38l15 58z')}${f('#b98a52', 'M72 102h8v218h-8zM46 318h60v12H46z')}${f('#2a6a61', 'M150 214q0-36 36-36h196q36 0 36 36v64H150z')}${f('#37857a', 'M118 246q0-24 24-24t24 24v26h236v-26q0-24 24-24t24 24v48q0 24-24 24H142q-24 0-24-24z')}${f('#e0a85c', 'M214 226l52-10 9 50-52 9z')}${f('#1c4a44', 'M146 318h14v12h-14zM408 318h14v12h-14z')}`,
    `<rect fill="#2b3566" x="84" y="14" width="216" height="196" rx="12"/>${f('#fbe7b2', 'M226 50a30 30 0 1 0 22 50a34 34 0 0 1-22-50z')}${[[118, 50, 2.6], [154, 84, 2], [276, 58, 2.4], [124, 120, 2.2], [168, 40, 1.8]].map((q) => dot('#fbe7b2', ...q)).join('')}<rect fill="none" stroke="#c9b79a" stroke-width="8" x="84" y="14" width="216" height="196" rx="12"/>${st('#c9b79a', 6, 'M192 14v196')}${f('#c9b79a', 'M60 210h264v13H60z')}${f('#d97a45', 'M232 211c-6-28 4-46 18-54l-2-20 12 10h12l12-10-1 24c10 10 14 30 8 50z')}<path class="plc__tail" d="M288 206c22 4 26 22 14 38"/>`,
  ],
};
const line = ([who, body], i) => `<li data-who="${who}"${i <= STEPS[0][2] ? '' : ' hidden'}>${who === 'calls' ? body : `<p>${body}</p>`}</li>`;

export const html = `<div class="plc" data-at="desk"><div class="plc__k" role="group" aria-label="Where you are">${PLACES.map((p, i) => `<button type="button" aria-pressed="${!i}"><span>${p.time}</span>${p.name}</button>`).join('')}</div>
  <div class="plc__w" aria-hidden="true">${PLACES.map((p) => `<div class="plc__p" data-p="${p.id}">${art('l', WORLD[p.id][0])}${art('r', WORLD[p.id][1])}</div>`).join('')}</div>
  <div class="plc__d aui"><div class="plc__i">${PLACES.map((p) => `<div class="plc__x" data-x="${p.id}" aria-hidden="true">${FRAMES[p.id]}</div>`).join('')}
    <div class="plc__m">${header}<ol>${LINES.map(line).join('')}</ol><div class="plc__c">${compose}</div></div></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.plc'), m = el.querySelector('.plc__m'), says = [...m.querySelectorAll(':scope > ol > li')], fixed = [m.querySelector('.pa-h'), m.querySelector('.plc__c')], keys = [...el.querySelectorAll('.plc__k button')];
  const far = [...el.querySelectorAll('.plc__far')], near = [...el.querySelectorAll('.plc__near')], tail = el.querySelector('.plc__tail');
  let now = STILL ? 0 : 1.15, /* you arrive just before it leaves the desk */ pace = 1, step = 0, place = 0;
  const scale = () => parseFloat(getComputedStyle(m).zoom) || 1, body = (n) => (n.dataset.who === 'you' ? n.firstElementChild : n);

  /** Everything that stays on the screen glides from where it was to where it is, whatever happened to the frame round it. */
  function turn(next) {
    const [, from, to] = STEPS[next], there = PLACES.findLastIndex((p) => p.at <= STEPS[next][0]), moved = there !== place, all = [...fixed, ...says];
    const was = new Map(all.filter((n) => !n.hidden).map((n) => [n, body(n).getBoundingClientRect()])), z0 = scale(), wasTerm = PLACES[place].id === 'term', term = PLACES[there].id === 'term';
    all.forEach((n) => n.getAnimations?.().forEach((a) => a.cancel()));
    if (!moved && !STILL) says.slice(0, from).filter((n) => !n.hidden).forEach(leave);
    step = next; place = there; el.dataset.at = PLACES[there].id; el.style.setProperty('--at', there); keys.forEach((k, i) => k.setAttribute('aria-pressed', String(i === there)));
    says.forEach((n, i) => { n.hidden = i < from || i > to; });
    if (STILL || !m.animate) return;
    const z = scale(), timing = { duration: moved ? TURN : 380, easing: EASE };
    all.filter((n) => !n.hidden).forEach((n) => {
      const a = was.get(n), b = body(n).getBoundingClientRect();
      if (!a) return void n.animate([{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], { ...timing, delay: moved ? 120 : 0, fill: 'backwards' });
      const right = n.dataset.who === 'you' && !term && !wasTerm, dx = (right ? a.right - b.right : a.left - b.left) / z, dy = (a.top - b.top) / z, faces = moved && term !== wasTerm && !fixed.includes(n);
      n.style.transformOrigin = right ? '100% 0' : '0 0';
      n.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${z0 / z})`, ...(faces ? { opacity: 0.1 } : {}), ...(wasTerm && fixed.includes(n) ? { opacity: 0 } : {}) }, { transform: 'none', ...(faces ? { opacity: 1 } : {}) }], timing);
      if (n === fixed[1] && moved) n.animate([{ width: `${a.width / z0}px` }, { width: `${b.width / z}px` }], timing);
    });
  }
  /** A line that has been read goes up and out. */
  function leave(n) {
    const ghost = n.cloneNode(true); ghost.setAttribute('aria-hidden', 'true'); ghost.className = 'is-ghost'; ghost.style.top = `${n.offsetTop}px`; n.parentElement.append(ghost);
    ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, offset: 0.25 }, { opacity: 0, transform: `translateY(-${n.offsetHeight + 16}px)` }], { duration: 380, easing: EASE }).onfinish = () => ghost.remove();
  }

  timeline({ el: el.querySelector('.plc__k'), frame(_, dt) {
    if (!dt) return;
    now += dt / pace; if (now >= LEN) { now = 0.4; pace = LATER; }
    const next = STEPS.findLastIndex((s) => s[0] <= now); if (next !== step) turn(next);
    if (PLACES[place].id === 'phone') { far.forEach((g) => g.setAttribute('transform', `translate(${(-(now * 26) % 340).toFixed(1)} 0)`)); near.forEach((g) => g.setAttribute('transform', `translate(${(-(now * 190) % 340).toFixed(1)} 0)`)); }
    if (PLACES[place].id === 'term') el.style.setProperty('--led', (0.5 + 0.5 * Math.sin(now * 5)).toFixed(2));
    if (PLACES[place].id === 'pad') tail.setAttribute('transform', `rotate(${(Math.sin(now * 1.6) * 9).toFixed(1)} 288 206)`);
  } });
  // Where you go yourself, you stay longer.
  keys.forEach((key, i) => { key.onclick = () => { now = PLACES[i].at; pace = 2.4; turn(STILL ? STEPS.findLastIndex((s) => s[0] < (PLACES[i + 1]?.at ?? LEN)) : STEPS.findIndex((s) => s[0] >= now)); }; });
}
