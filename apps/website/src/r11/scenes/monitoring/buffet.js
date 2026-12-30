// You come late to the hotel buffet. The lamps are on, everything is warm, every dome shines: it works. Then the domes go up, and there is one olive.
// Somebody walks off with a mountain on his plate. The two questions are the two kinds of check, and each card says what is there beside what you wanted.
// Below it the same in the app: Monitoring with both kinds in one list, what needs you first.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, hash, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';

const PLATE =
  '<ellipse cx="80" cy="96" rx="70" ry="11" fill="#fff"/><ellipse cx="80" cy="94" rx="52" ry="6" fill="#e4e8ec"/>';
/** What stands there: that it works, what is under the dome beside what you wanted, and whether that is enough. */
export const DISHES = [
  {
    name: 'Olives',
    works: 'Lamp is on',
    is: '1',
    want: 'at least 30',
    d: '<g class="bu__roll"><circle cx="80" cy="84" r="9" fill="#7f9a3a"/><circle cx="83" cy="82" r="3" fill="#d8483b"/></g>',
  },
  {
    name: 'Potatoes',
    works: 'Warm, 64 °C',
    is: '½',
    want: 'at least 20',
    d: '<path d="M58 90a22 17 0 0 1 44 0z" fill="#d9a24e"/><path d="M58 90h44" stroke="#f6dca0" stroke-width="5" stroke-linecap="round"/>',
  },
  {
    name: 'Rolls',
    works: 'Basket is there',
    is: '24',
    want: 'at least 20',
    fine: true,
    d: `<g fill="#c98440">${[
      [40, 86],
      [66, 86],
      [92, 86],
      [118, 86],
      [53, 70],
      [79, 70],
      [105, 70],
      [66, 54],
      [92, 54],
    ]
      .map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="15" ry="11"/>`)
      .join(
        '',
      )}</g><g stroke="#f0c98a" stroke-width="3" stroke-linecap="round">${[
      [40, 82],
      [66, 82],
      [92, 82],
      [118, 82],
      [53, 66],
      [79, 66],
      [105, 66],
      [66, 50],
      [92, 50],
    ]
      .map(([x, y]) => `<path d="M${x - 6} ${y}h12"/>`)
      .join('')}</g>`,
  },
  {
    name: 'Prawns',
    works: 'On ice, 2 °C',
    is: '0',
    want: 'at least 40',
    d: '<path d="M70 92l-10-8 2 11zM70 92c4-5 9-6 14-4" fill="#ef8a6a" stroke="#ef8a6a" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/><path d="M98 90l9-3M104 94l8 0" stroke="#ef8a6a" stroke-width="3" stroke-linecap="round"/>',
  },
  {
    name: 'Butter',
    works: 'Knife is clean',
    is: '12',
    want: 'at least 10',
    fine: true,
    d: [
      [44, 86],
      [72, 86],
      [100, 86],
      [58, 72],
      [86, 72],
    ]
      .map(
        ([x, y]) =>
          `<rect x="${x}" y="${y - 10}" width="24" height="14" rx="3" fill="#ffd866"/><path d="M${x} ${y - 5}h24" stroke="#e8b93a" stroke-width="2.500"/>`,
      )
      .join(''),
  },
  {
    name: 'Puddings',
    works: 'Sign is lit',
    is: 'None',
    want: 'since 11:40',
    d: '<path d="M56 91q10-6 20 0t22-1" fill="none" stroke="#8a4a2c" stroke-width="5" stroke-linecap="round"/><path d="M106 86l18-12" stroke="#b9c0c8" stroke-width="4" stroke-linecap="round"/><ellipse cx="102" cy="89" rx="8" ry="5" fill="#b9c0c8"/>',
  },
];
const DOME =
  '<svg class="bu__dome" viewBox="0 0 160 110" aria-hidden="true"><circle cx="80" cy="10" r="8" fill="#aab4bf"/><path d="M12 96C12 44 42 16 80 16s68 28 68 80z" fill="#c9d1d9"/><path d="M30 86c2-32 18-50 38-56" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".8"/><path d="M122 88c0-20-6-34-14-44" fill="none" stroke="#93a0ad" stroke-width="6" stroke-linecap="round" opacity=".6"/><rect x="6" y="92" width="148" height="10" rx="5" fill="#93a0ad"/></svg>';
const LAMP =
  '<svg class="bu__lamp" viewBox="0 0 160 260" aria-hidden="true"><path class="bu__cone" d="M58 92h44l46 158H12z"/><path d="M80 0v62" stroke="#6b4a35" stroke-width="4"/><path d="M50 92c0-20 12-32 30-32s30 12 30 32z" fill="#c9713c"/><ellipse cx="80" cy="93" rx="22" ry="5" fill="#fff3c4"/></svg>';
const EMPTY =
  '<g><ellipse cx="122" cy="106" rx="30" ry="6" fill="#fff"/><ellipse cx="122" cy="105" rx="20" ry="3.500" fill="#dfe4e8"/></g>';
const pile = [
  [0, 0, '#d9a24e'],
  [22, 0, '#d9a24e'],
  [44, 0, '#c98440'],
  [66, 0, '#d9a24e'],
  [10, -15, '#ef8a6a'],
  [32, -16, '#c98440'],
  [55, -15, '#7f9a3a'],
  [18, -31, '#d9a24e'],
  [42, -32, '#ef8a6a'],
  [30, -47, '#8a4a2c'],
  [30, -61, '#f3e3c2'],
];
const MOUNTAIN = `<g class="bu__pile"><path d="M88 108h92q-8 14-24 14h-44q-16 0-24-14z" fill="#fff"/>${pile.map(([x, y, c]) => `<ellipse cx="${101 + x}" cy="${101 + y}" rx="14" ry="10.500" fill="${c}"/>`).join('')}<circle cx="131" cy="28" r="6" fill="#d8483b"/></g>`;
const card = (d, want) =>
  want
    ? `<b>${d.is}</b><small>${d.want}</small>`
    : `${icon('check', 15)}<small>${d.works}</small>`;
const ASKS = ['Is it working?', 'Is it as you want it?'],
  SAYS = ['Open, lit and warm!', 'One olive?'];

/** Both kinds as Monitoring lists them: name, what counts, the last 30 looks (how many of the last ones weren't as wanted), the last value, its limit. */
const ROWS = [
  {
    kind: 1,
    need: true,
    name: 'Orders',
    sub: 'Every day, 3 days in a row',
    bad: 3,
    v: '15',
    limit: 'Below 20',
  },
  {
    kind: 1,
    need: true,
    name: 'Customers waiting',
    sub: 'Looked at every hour',
    bad: 1,
    v: '2',
    limit: 'Over 24 hours',
  },
  {
    kind: 0,
    name: 'rye.example.com',
    sub: 'Every minute, from outside',
    v: '142 ms',
  },
  { kind: 0, name: 'Nightly backup', sub: 'Every night at 03:00', v: '03:04' },
  { kind: 0, name: 'Certificate', sub: 'Once a day', v: '58 days' },
  {
    kind: 1,
    name: 'Time to open the shop',
    sub: 'Every hour',
    v: '1.4 s',
    limit: 'Above 2 s',
  },
  {
    kind: 1,
    name: 'Rye loaves in stock',
    sub: 'Every morning',
    v: '23',
    limit: 'Below 5',
  },
];
const GROUPS = [
    ['Needs you', (r) => r.need],
    ['Addresses and jobs', (r) => !r.need && !r.kind],
    ['Numbers and lists', (r) => !r.need && r.kind],
  ],
  KINDS = ['All', 'Addresses and jobs', 'Numbers and lists'];
const bars = (r, n) =>
  `<span class="nl__bars" aria-hidden="true">${Array.from({ length: 30 }, (_, i) => `<i${i >= 30 - (r.bad || 0) ? ' data-bad' : ''} style="height:${(!r.kind ? 100 : i >= 30 - (r.bad || 0) ? (n ? 100 : 34 - (i - 27) * 6) : 56 + hash(i, n) * 30).toFixed(0)}%"></i>`).join('')}</span>`;
const row = (r, n) =>
  `<li data-kind="${r.kind}"${r.need ? ' data-need' : ''}>${icon('activity', 16)}<span><b>${r.name}</b><small>${r.sub}</small></span>${bars(r, n)}<span class="nl__v"><b>${r.v}</b><small>${r.limit || ''}</small></span></li>`;
const LIST = `<div class="nl"><h3>The same page, both questions.</h3><div class="aui nl__w"><p class="nl__h"><b>Monitoring</b><span><em>2 need you</em>5 passing</span></p><div class="nl__k" role="group" aria-label="Which checks">${KINDS.map((k, i) => `<button type="button" aria-pressed="${!i}">${k}</button>`).join('')}</div>
    ${GROUPS.map(([name, of]) => `<section><h4>${name}</h4><ul>${ROWS.map((r, n) => (of(r) ? row(r, n) : '')).join('')}</ul></section>`).join('')}</div></div>`;

export const html = `<div class="bu" data-ask="1"><div class="bu__room"><i class="bu__wall" aria-hidden="true"></i><span class="bu__late" aria-hidden="true">${person('jonas', { full: true, arm: 'hold', hold: EMPTY })}<b>${SAYS[1]}</b></span><i class="bu__cloth" aria-hidden="true"></i>
    <ul>${DISHES.map((d, i) => `<li data-up style="--i:${i}"${d.fine ? ' data-fine' : ''}><button type="button" aria-label="Lift the dome: ${d.name}">${LAMP}<svg class="bu__plate" viewBox="0 0 160 110" aria-hidden="true">${PLATE}${d.d}</svg>${DOME}</button><p><strong>${d.name}</strong><span data-on>${card(d, 1)}</span></p></li>`).join('')}</ul>
    <span class="bu__gone" aria-hidden="true">${person('sam', { full: true, arm: 'hold', hold: '' }).replace('</svg>', `${MOUNTAIN}</svg>`)}</span></div>
  <div class="bu__k" role="group" aria-label="What a check can ask">${ASKS.map((a, i) => `<button type="button" aria-pressed="${i === 1}">${a}</button>`).join('')}</div></div>${LIST}`;

/** Seconds: everything works, then the domes go up one after the other; somebody leaves; from the start. */
const WORKS = 1.05,
  LIFT = 0.2,
  LEAVES = 3.6,
  LEN = 9;
export function mount(host) {
  const el = host.querySelector('.bu'),
    dishes = [...el.querySelectorAll('.bu__room li')],
    cards = dishes.map((d) => d.querySelector('p > span')),
    buttons = [...el.querySelectorAll('.bu__k button')],
    says = el.querySelector('.bu__late b'),
    gone = el.querySelector('.bu__gone'),
    shown = dishes.map(() => 1);
  let ask = 1,
    held = STILL,
    from = 0;
  const show = (i, want, on) => {
    if (shown[i] !== want) {
      shown[i] = want;
      cards[i].innerHTML = card(DISHES[i], want);
    }
    dishes[i].toggleAttribute('data-up', !!want);
    cards[i].toggleAttribute('data-on', on);
  };
  const go = (n) => {
    ask = n;
    el.dataset.ask = n;
    press(buttons, n);
    set(says, SAYS[n]);
  };
  const scene = timeline({
    el,
    frame(t) {
      if (STILL) return;
      const u = held ? t - from + (ask ? WORKS : 0) : (t - from + 0.15) % LEN,
        n = u < WORKS ? 0 : 1;
      if (!held && n !== ask) go(n);
      if (!held || u < WORKS + 2)
        dishes.forEach((_, i) => {
          const up = ask && u - WORKS > i * LIFT;
          show(i, up ? 1 : 0, up || (ask ? true : u > i * 0.09));
        });
      const away = ease((u - LEAVES) / 2.4),
        walking = away > 0 && away < 1;
      gone.style.transform = `translate(${(away * 420).toFixed(1)}px, ${(walking ? -Math.abs(Math.sin(t * 9)) * 8 : 0).toFixed(1)}px) rotate(${(Math.sin(t * 2.2) * (walking ? 3 : 1)).toFixed(2)}deg)`;
      gone.style.opacity = clamp(3 - away * 3);
    },
  });
  buttons.forEach((b, i) => {
    b.onclick = () => {
      held = true;
      go(i);
      from = scene.t;
      if (STILL || !i) dishes.forEach((_, k) => show(k, i, true));
      scene.redraw();
    };
  });
  dishes.forEach((d, i) => {
    d.firstElementChild.onclick = () => {
      held = true;
      from = scene.t - 60;
      go(1);
      show(i, shown[i] ? 0 : 1, true);
    };
  });
  const list = host.querySelector('.nl'),
    kinds = [...list.querySelectorAll('.nl__k button')];
  kinds.forEach((b, i) => {
    b.onclick = () => {
      press(kinds, i);
      list.querySelectorAll('li').forEach((li) => {
        li.hidden = i > 0 && +li.dataset.kind !== i - 1;
      });
      list.querySelectorAll('section').forEach((s) => {
        s.hidden = !s.querySelector('li:not([hidden])');
      });
    };
  });
}
