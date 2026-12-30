// The first day in the canteen. You stand there with your tray, everybody already sits somewhere, and you don't know where to go. Then one looks up
// and takes a bag off a chair, and everybody waves. Whoever you are, somebody at that table needs exactly you.
import { STILL, clamp, ease, hash, lerp, outExpo, timeline } from '../scene.js';
import { actor, behind, guest, heads, inside, keys, move, on, quote, range, rig, say, stage, tell, waver } from './parts.js';

const H = 520;
/** Who comes in: the button, the back you see first, the face you see then, who calls, and what everybody else gets from them. */
const YOU = [
  ['My first time', { hair: '#7a4a26', skin: '#f0c19c', cloth: '#ffd34d', cut: 'cap' }, { hair: 'beanie', tint: 2, skin: 4, cloth: '#ffd34d' }, 'First time? Sit here!', '<b>It’s your first time.</b> You still see what the rest of us stopped noticing.'],
  ['Twenty years of code', { hair: '#8d8a88', skin: '#e0a87e', cloth: '#5b6b7d', cut: 'short' }, { hair: 'short', tint: 5, skin: 1, cloth: '#5b6b7d', extra: 'glasses' }, 'You know servers? Here!', '<b>Twenty years of code.</b> Somebody here is stuck on something you solved long ago.'],
  ['I design', { hair: '#1d1a1c', skin: '#cf946a', cloth: '#e0578a', cut: 'bun' }, { hair: 'bun', tint: 1, skin: 5, cloth: '#e0578a' }, 'Can you look at my button?', '<b>You design.</b> Half of this table has a button that needs you.'],
  ['I plan things', { hair: '#3b2a20', skin: '#b97a50', cloth: '#2f9aa8', cut: 'long' }, { hair: 'long', tint: 0, skin: 2, cloth: '#2f9aa8' }, 'Somebody who plans! Here!', '<b>You plan things.</b> Everybody here has started nine of them, and finished two.'],
  ['Just for fun', { hair: '#a63f2a', skin: '#f3cfb3', cloth: '#6aa84f', cut: 'curls' }, { hair: 'curls', tint: 4, skin: 0, cloth: '#6aa84f' }, 'You built a what? Show us!', '<b>It’s just for fun.</b> That’s how good things begin.'],
];
/** Three rows of tables: where the table's edge is, how large people are there, how far apart. */
const ROWS = [[206, 0.5, 92], [292, 0.66, 122], [402, 0.88, 160]], SEATS = [-400, -200, 0, 200, 400].map((x) => x * 1.22), MINE = 2;
const TOPS = ['#f1c27d', '#eeb469', '#e9a656'], EDGE = ['#c98c47', '#c0803b', '#b57431'];
/** What stands on a table: soup, a glass, an apple, a tower of pancakes, a laptop. */
const DISH = [(k) => `<path d="M-17-6h34q-3 13-17 13t-17-13z" fill="#fff"/><ellipse cy="-6" rx="17" ry="4.500" fill="${['#e4572e', '#6fae5a', '#f0b429'][k % 3]}"/>`, () => '<path d="M-7-22H7L5 4H-5z" fill="#bfe3f2"/><path d="M-6-12H6L5 4H-5z" fill="#ff8f5c"/>', () => '<circle cy="-5" r="9" fill="#d8443a"/><path d="M0-13q2-6 6-7" stroke="#5a7a3a" stroke-width="2.500" fill="none"/>', () => '<ellipse cy="2" rx="19" ry="5" fill="#fff"/><path d="M-13-3q13 6 26 0M-13-8q13 6 26 0M-13-13q13 6 26 0" stroke="#d99a4a" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M-4-17h8v4h-8z" fill="#fff3b0"/>', () => '<path d="M-20-26h40v26h-40z" fill="#3a4152"/><path d="M-24 0h48l3 5h-54z" fill="#8a93a8"/><path d="M-7-14q7 7 14 0" stroke="#ffd34d" stroke-width="3" fill="none" stroke-linecap="round"/>'];
/** Whoever calls you sits right beside the chair he means. */
const CALLER = [-122, 122, 122, -122, -122];
const row = ([y, k, gap], r) => { const n = Math.ceil(1340 / gap); return `<g class="cn-row">${range(2 * n + 1, (i) => { const x = r === MINE ? (i - n) * 244 + 122 : (i - n) * gap + (r % 2 ? gap / 2 : 0), who = r * 41 + i; if (Math.abs(x) > 1340) return ''; return `<g transform="translate(${x.toFixed(0)} ${y + 84 * k}) scale(${k})"><g class="cn-p" style="--i:${(hash(who, 4) * 9).toFixed(1)};--x:${Math.abs(x / 1300).toFixed(2)}">${waver(who, who % 2 ? 1 : -1)}${guest(who)}</g></g>`; }).join('')}
  ${r === MINE ? SEATS.map((x) => `<g transform="translate(${x} ${y})"><path d="M-46 0v-74q0-14 14-14h64q14 0 14 14V0z" fill="#d8574b"/><path d="M-34-66h68" stroke="#fff" stroke-opacity=".35" stroke-width="6" stroke-linecap="round"/></g>`).join('') : ''}<g class="cn-at"></g><path d="M-1300 ${y}h2600v${22 * k}h-2600z" fill="${TOPS[r]}"/><path d="M-1300 ${y + 22 * k}h2600v${14 * k}h-2600z" fill="${EDGE[r]}"/><path d="M-1300 ${y + 36 * k}h2600v${90 * k}h-2600z" fill="#000" opacity=".12"/>${range(2 * n, (i) => { const x = (i - n + 0.5) * gap + (r % 2 ? gap / 2 : 0) + (hash(i, r) - 0.5) * 22; return `<g transform="translate(${x.toFixed(0)} ${(y + 9 * k).toFixed(0)}) scale(${(k * 1.1).toFixed(2)})">${DISH[Math.floor(hash(i, r + 7) * 5)](i)}</g>`; }).join('')}</g>`; };
const WINDOW = (x) => `<g transform="translate(${x} 0)"><path d="M-120 18h240v104h-240z" fill="var(--pane)"/><path d="M-120 122q60-60 120-30t120-22v52z" fill="var(--hill)"/><path d="M-120 18h240v104h-240zM0 18v104" fill="none" stroke="var(--frame)" stroke-width="9"/></g>`;
const LAMP = (x) => `<path d="M${x} -20v52" stroke="var(--frame)" stroke-width="4"/><path d="M${x - 40} 58q4-30 40-30t40 30z" fill="#ffd34d"/><ellipse cx="${x}" cy="58" rx="40" ry="6" fill="#fff6d8"/>`;
const TRAY = `<g class="cn-tray"><path d="M-92-112h184l12 20H-104z" fill="#8d5fd3"/><path d="M-104-92H104v8H-104z" fill="#6f45b3"/><g><path d="M-92-128h48q-3 20-24 20t-24-20z" fill="#fff"/><ellipse cx="-68" cy="-128" rx="24" ry="6" fill="#e4572e"/></g><g><path d="M52-148h26l-4 44H56z" fill="#d6eef7"/><path d="M53-132h24l-3 28H56z" fill="#ff8f3c"/></g></g>`;
const back = ([, b], i) => `<g class="cn-b" data-i="${i}">${TRAY}${behind(b)}<path d="M-28-132q-38 14-50 40M28-132q38 14 50 40" fill="none" stroke="${b.cloth}" stroke-width="15" stroke-linecap="round"/><circle cx="-80" cy="-90" r="9" fill="${b.skin}"/><circle cx="80" cy="-90" r="9" fill="${b.skin}"/></g>`;
const ART = `${heads()}<path d="M-1300-40h2600v${H + 40}h-2600z" fill="var(--wall)"/><path d="M-1300 128h2600v${H}h-2600z" fill="var(--low)"/>${[-1080, -720, -360, 0, 360, 720, 1080].map(WINDOW).join('')}${[-900, -540, -180, 180, 540, 900].map(LAMP).join('')}${ROWS.map(row).join('')}
  <path d="M-1300 486h2600v60h-2600z" fill="var(--floor)"/><g class="cn-you">${YOU.map(back).join('')}</g>`;
const HERE = [['Here!', -250, 70, 0.1], ['There’s room!', 330, 44, 0.32], ['Over here!', -500, 160, 0.5], ['Shove up!', 560, 178, 0.7]];

export const html = `${stage('cn', H, ART, `${HERE.map(([t, x, y], i) => quote(t, x, y, `cn-h cn-h${i}`)).join('')}${YOU.map((y, i) => quote(y[3], SEATS[[1, 3, 0, 4, 2][i]] + CALLER[i], 214, 'cn-call')).join('')}`)}
  ${keys('Who are you?', YOU.map((y) => y[0]))}${say(YOU.map((y) => y[4]))}`;

/** Seconds: you have stood there long enough, everybody waves, you go, you sit, the next one is at the door. */
const T = { wave: 0.55, call: 1.15, go: 2.5, sit: 3.5, end: 6.6 }, ORDER = [1, 3, 0, 4, 2];
export function mount(host) {
  const el = host.querySelector('.cn'), backs = [...el.querySelectorAll('.cn-b')], here = [...el.querySelectorAll('.cn-h')], calls = [...el.querySelectorAll('.cn-call')], place = el.querySelectorAll('.cn-at')[MINE], buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span'), [ty, tk] = ROWS[MINE];
  // You from the front, for each of the five, once you have turned round and sat down.
  place.innerHTML = YOU.map(([, , f], i) => actor(f, { x: SEATS[ORDER[i]], y: ty + 84 * tk, k: tk, legs: false, cls: 'cn-f' })).join('');
  const seated = [...place.children].map((node, i) => rig(node, YOU[i][2])), sat = [-9, -9, -9, -9, -9];
  let who = 0, now = STILL ? T.sit + 1 : 0.1, held = false;
  const start = (i, at = 0.1) => { who = i; now = at; sat[i] = -9; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, YOU[i][4]); };
  function frame(t, dt) {
    now += dt; if (now > T.end) { if (held) { held = false; } if (who === 4) sat.fill(-9); start((who + 1) % 5); }
    const walk = ease((now - T.go) / (T.sit - T.go)), tx = SEATS[ORDER[who]], calm = clamp((now - T.wave) / 0.4), come = 1 - outExpo(now / 0.5), stands = now < T.sit;
    el.toggleAttribute('data-wave', now > T.wave && now < T.sit + 1.5); el.toggleAttribute('data-look', now > T.wave - 0.3);
    backs.forEach((b, i) => { b.style.visibility = i === who && stands ? '' : 'hidden'; if (i !== who || !stands) return; const k = lerp(1.24, tk * 1.02, walk), step = walk > 0 && walk < 1 ? Math.abs(Math.sin(now * 13)) * 9 : 0; move(b, lerp(0, tx, walk) + (1 - calm) * Math.sin(now * 2.4) * 10, lerp(H + 62, ty + 84 * tk + 60, walk) + come * 90 - step, (1 - calm) * Math.sin(now * 5) * 1.6, k); const shake = (1 - calm) * 1.8 + 0.2, tray = b.firstElementChild; tray.children[2].setAttribute('transform', `translate(${(Math.sin(now * 41) * shake).toFixed(1)} 0)`); tray.children[3].setAttribute('transform', `translate(${(Math.sin(now * 47 + 1) * shake * 1.3).toFixed(1)} 0)`); });
    if (!stands && sat[who] < 0) sat[who] = t;
    seated.forEach((p, i) => { const there = sat[i] >= 0 || (STILL && i === who); p.node.style.visibility = there ? '' : 'hidden'; if (!there) return; const u = STILL ? 9 : t - sat[i], up = Math.sin(clamp(u / 0.45) * Math.PI) * 20, cheer = u < 1.8 ? 1 : 0; p.pose({ y: ty + 84 * tk - up, turn: Math.sin(t * 1.7 + i * 2) * 1.6, l: cheer ? [-44, -210 + Math.sin(u * 16) * 12] : [-34, -96], r: cheer ? [44, -210 - Math.sin(u * 16) * 12] : [36, -98 + Math.max(0, Math.sin(t * 1.9 + i)) * -34] }); });
    here.forEach((q, i) => on(q, 'data-on', !STILL && now > T.wave + HERE[i][3] && now < T.go + 0.35 - i * 0.05)); calls.forEach((q, i) => on(q, 'data-on', i === who && now > T.call && now < T.end - 0.5));
  }
  buttons.forEach((b, i) => { b.onclick = () => { held = true; start(i, STILL ? T.sit + 1 : 0.3); if (STILL) frame(0, 0); }; });
  inside(el); frame(0, 0); timeline({ el, frame });
}
