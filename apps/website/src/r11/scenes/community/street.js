// The morning after. You only wanted bread. But what you made is good, and everybody has it on: on the back of every shirt in the street stands the
// name of whoever it is from. Yours, as soon as you write it down. Then one of them turns round.
import { STILL, clamp, ease, hash, timeline } from '../scene.js';
import { actor, behind, guest, inside, on, quote, range, rig, say, stage, tell, traits } from './parts.js';

const H = 530, SHIRT = '#2459c9', NAME = 'Lena', MOST = 10;
const BACK = { long: 'long', bob: 'long', bun: 'bun', curls: 'curls', beanie: 'cap' };
/** The name on a shirt, as large as it fits, and the number under it. It is written again whenever you type. */
const back = (y, number = '10', wide = 54) => `<g class="st-nm" data-wide="${wide}"><text y="${y}" text-anchor="middle" font-weight="700" fill="#fff">${NAME}</text>${number ? `<text y="${y + 28}" text-anchor="middle" font-size="28" font-weight="800" fill="#ffd34d">${number}</text>` : ''}</g>`;
const NUMBER = ['7', '10', '3', '99', '10', '21', '1', '8', '10', '4', '12', '5'];
const hang = (skin) => `<path d="M-28-130q-9 24-7 52M28-130q9 24 7 52" fill="none" stroke="${SHIRT}" stroke-width="15" stroke-linecap="round"/><circle cx="-35" cy="-76" r="8" fill="${skin}"/><circle cx="35" cy="-76" r="8" fill="${skin}"/>`;
const PEOPLE = [[-1100, 392, 0.86, 3], [-900, 386, 0.84, 9], [-700, 394, 0.86, 26], [-330, 388, 0.84, 14], [-170, 392, 0.86, 30], [170, 390, 0.85, 7], [330, 394, 0.86, 19], [700, 386, 0.84, 22], [900, 392, 0.86, 5], [1100, 388, 0.84, 33], [-960, 500, 1.24, 11], [-740, 506, 1.26, 40], [-520, 500, 1.24, 17], [-290, 506, 1.26, 6], [290, 504, 1.25, 28], [520, 500, 1.24, 2], [740, 506, 1.26, 36], [960, 502, 1.24, 13]];
const fan = ([x, y, k, n], i) => { const t = traits(n); return `<g transform="translate(${x} ${y}) scale(${k})"><g class="st-p" data-i="${i}"><g class="st-b">${behind({ hair: t.tint, skin: t.skin, cloth: SHIRT, cut: BACK[t.hair] || 'short' })}${hang(t.skin)}${back(-120, NUMBER[n % 12])}</g><g class="st-f" style="visibility:hidden">${guest(n, { legs: true, cloth: SHIRT })}<path d="M-9-116l9-9 9 9-9 14z" fill="#ffd34d"/></g></g></g>`; };
const SHOP = `<path d="M-1300 0h2600v372h-2600z" fill="var(--sky)"/>${[[-1300, 330, 'a'], [-970, 260, 'b'], [-710, 300, 'c'], [390, 300, 'b'], [690, 270, 'a'], [960, 340, 'c']].map(([x, w, c], i) => `<path d="M${x} ${30 + (i % 3) * 26}h${w}v360h-${w}z" fill="var(--${c})"/>${range(6, (n) => `<rect x="${x + w * (0.13 + (n % 3) * 0.28)}" y="${64 + (i % 3) * 26 + Math.floor(n / 3) * 104}" width="${w * 0.18}" height="66" rx="4" fill="var(--glass)"/>`).join('')}`).join('')}
  <path d="M-410 20H390v360h-800z" fill="var(--shop)"/><path d="M-340 160H320v170h-660z" fill="var(--glass)"/>${range(14, (i) => `<path d="M${-374 + i * 52} 96h52v42q0 24-26 24t-26-24z" fill="${i % 2 ? '#fff8ec' : '#d9483b'}"/>`).join('')}<text x="-10" y="76" text-anchor="middle" font-size="42" font-weight="700" fill="var(--sign)">Bakery</text>
  <g transform="translate(-10 330)">${[-250, -170, -90, 90, 170, 250].map((x, i) => `<g transform="translate(${x} -${i % 2 ? 12 : 18})"><path d="M-34 6q0-26 34-26t34 26z" fill="#c9803d"/><path d="M-14-13l8 12M4-15l8 14" stroke="#f3d9a6" stroke-width="5" stroke-linecap="round"/></g>`).join('')}</g>
  <path d="M-1300 366h2600v180h-2600z" fill="var(--pave)"/>${range(27, (i) => `<path d="M${-1300 + i * 100} 366l${((i - 13) * 30).toFixed(0)} 170" stroke="var(--seam)" stroke-width="3"/>`).join('')}<path d="M-1300 430h2600" stroke="var(--seam)" stroke-width="3"/>`;
const STATUE = `<g transform="translate(520 372)"><path d="M-56 0v-104h112V0zM-66-104H66v-16H-66z" fill="#9aa3ad"/><g transform="translate(0 -120) scale(.92)">${behind({ hair: '#77818d', skin: '#a9b2bc', cloth: SHIRT, cut: 'curls' }).replaceAll('#2c3242', '#77818d').replaceAll('#17161a', '#6b7480')}<path d="M-28-130q-9 24-7 52M28-130q30-20 26-66" fill="none" stroke="${SHIRT}" stroke-width="15" stroke-linecap="round"/><circle cx="-35" cy="-76" r="8" fill="#a9b2bc"/><circle cx="54" cy="-200" r="8" fill="#a9b2bc"/>${back(-120, '1')}</g><g transform="translate(50 -312)"><path d="M-16 0q0-16 18-14 6-12 14-6 4 6-2 12 0 12-14 12-10 0-16-4z" fill="#e8ebf0"/><circle cx="12" cy="-14" r="2" fill="#22262f"/></g></g>`;
const DOG = `<g class="st-dog"><path d="M-44 0v-30M-28 0v-30M28 0v-30M44 0v-30" stroke="#8a5a34" stroke-width="11" stroke-linecap="round"/><path class="st-tail" d="M-52-52q-22-6-22-28" stroke="#8a5a34" stroke-width="10" fill="none" stroke-linecap="round"/><rect x="-58" y="-68" width="116" height="42" rx="21" fill="#a56d40"/><path d="M-46-68h80q6 20 0 42h-80q-8-20 0-42z" fill="${SHIRT}"/><g transform="translate(-6 -52)"><g class="st-nm" data-wide="60"><text y="11" text-anchor="middle" font-weight="700" fill="#fff">${NAME}</text></g></g><g transform="translate(64 -78)"><rect x="-24" y="-22" width="48" height="40" rx="18" fill="#a56d40"/><rect x="8" y="-6" width="30" height="20" rx="10" fill="#c08a5a"/><circle cx="36" cy="0" r="5" fill="#22262f"/><circle cx="6" cy="-6" r="3.500" fill="#22262f"/><path d="M-20-20q-14 4-10 34 12 0 16-20z" fill="#8a5a34"/></g></g>`;
const YOU = { hair: 'swoop', tint: 2, skin: 4, cloth: '#f29cb7' };
const GOWN = '<path d="M-34-86q-6 40-4 66H38q2-26-4-66z" fill="#f29cb7"/><path d="M0-150v128" stroke="#d9759a" stroke-width="4"/><path d="M-35-92h70v10h-70z" fill="#d9759a"/><path d="M-22-4c0-12 22-12 22 0zM2-4c0-12 22-12 22 0z" fill="#fff"/><circle cx="-11" cy="-13" r="4" fill="#ffb3c9"/><circle cx="13" cy="-13" r="4" fill="#ffb3c9"/>';
const BREAD = '<g transform="rotate(14)"><rect x="-10" y="-112" width="22" height="150" rx="11" fill="#d28b45"/><path d="M-5-92l12 10M-5-66l12 10M-5-40l12 10" stroke="#f3d9a6" stroke-width="5" stroke-linecap="round"/><path d="M-15-22h32v56q-16 8-32 0z" fill="#fff"/></g>';
const line = (name) => `<b>From ${name}.</b> Whoever uses what you made sees who made it.`;

export const html = `${stage('st', H, `${SHOP}${STATUE}${PEOPLE.slice(0, 10).map(fan).join('')}${PEOPLE.slice(10).map((p, i) => fan(p, i + 10)).join('')}<g transform="translate(-394 516) scale(1.2)">${DOG}</g>${actor(YOU, { x: 0, y: 512, k: 1.36, cls: 'st-you', wear: GOWN, held: BREAD })}`, `${quote('Wait. Is that …', 290, 130, 'st-q')}${quote('It’s you!', -290, 128, 'st-q')}${quote('I only wanted bread.', 0, 108, 'st-q')}`)}
  <form class="st-do"><label><span>Your name</span><input type="text" maxlength="${MOST}" value="${NAME}" autocomplete="off" spellcheck="false"></label><button type="submit">Turn round</button></form><p class="sg-say"><span aria-live="polite" class="st-say">${line(NAME)}</span></p>`;

/** Seconds: one of them hears something, turns round, then all of them do; they look away again. */
const T = { one: 0.45, you: 1.4, all: 1.6, bread: 2.8, away: 6.4, end: 7.6 };
export function mount(host) {
  const el = host.querySelector('.st'), people = [...el.querySelectorAll('.st-p')].map((g) => ({ g, b: g.querySelector('.st-b'), f: g.querySelector('.st-f'), k: 0 })), names = [...el.querySelectorAll('.st-nm')], quotes = [...el.querySelectorAll('.st-q')], you = rig(el.querySelector('.st-you'), YOU), dog = el.querySelector('.st-dog'), tail = el.querySelector('.st-tail'), form = host.querySelector('.st-do'), field = form.querySelector('input'), text = host.querySelector('.st-say');
  you.pose({ x: 0, y: 512, k: 1.36 });
  let now = STILL ? 1.2 : 0, typing = 0;
  function write() {
    const name = field.value.trim() || 'You'; names.forEach((n) => { const wide = +n.dataset.wide, t = n.firstElementChild; t.textContent = name; t.setAttribute('font-size', Math.min(16, wide / (name.length * 0.6)).toFixed(1)); });
    const safe = document.createElement('i'); safe.textContent = name; tell(text, line(safe.innerHTML));
  }
  const turned = (i) => { if (now > T.away) return now < T.away + hash(i, 3) * 0.5; if (i === 14) return now > T.one; return now > T.all + hash(i, 5) * 0.5; };
  function frame(t, dt) {
    if (typing > 0) typing -= dt; else now += dt; if (now > T.end) now = 0;
    people.forEach((p, i) => { p.k = clamp(p.k + (turned(i) ? dt : -dt) / 0.24); if (STILL) p.k = turned(i) ? 1 : 0; const front = p.k > 0.5, slim = Math.max(0.06, Math.abs(1 - 2 * p.k)), walk = Math.sin(t * 5 + i * 1.9), glad = front && now < T.away ? Math.abs(Math.sin(t * 7 + i)) * 12 : Math.abs(walk) * 3; p.b.style.visibility = front ? 'hidden' : ''; p.f.style.visibility = front ? '' : 'hidden'; p.g.setAttribute('transform', `translate(0 ${(-glad).toFixed(1)}) rotate(${(front ? 0 : walk * 1.6).toFixed(1)}) scale(${slim.toFixed(2)} 1)`); });
    const caught = now > T.you && now < T.away, hide = ease((now - T.bread - 0.6) / 0.4) * (now < T.away ? 1 : 0), s = Math.sin(t * 5);
    you.pose({ y: 512 - (now > T.you && now < T.you + 0.35 ? Math.sin(((now - T.you) / 0.35) * Math.PI) * 26 : 0) - Math.abs(s) * (caught ? 0 : 4), turn: caught ? 0 : s * 1.4, l: caught ? [-44, -118] : [-38, -60], r: hide ? [12 + 28 * (1 - hide), -132 - 6 * hide] : [42, -88] });
    dog.setAttribute('transform', `translate(0 ${(-Math.abs(Math.sin(t * 6)) * (caught ? 12 : 2)).toFixed(1)})`); tail.setAttribute('transform', `rotate(${(Math.sin(t * 16) * 16).toFixed(1)} -52 -52)`);
    on(quotes[0], 'data-on', now > T.one + 0.15 && now < T.all + 0.3); on(quotes[1], 'data-on', now > T.all + 0.45 && now < T.away); on(quotes[2], 'data-on', now > T.bread && now < T.away - 0.2);
  }
  field.addEventListener('input', () => { write(); now = STILL ? 1.2 : 0; typing = 1.6; if (STILL) frame(0, 0); });
  form.addEventListener('submit', (e) => { e.preventDefault(); typing = 0; now = STILL ? T.bread + 1 : T.one; if (STILL) frame(0, 0); });
  inside(el); write(); frame(0, 0); timeline({ el, frame });
}
