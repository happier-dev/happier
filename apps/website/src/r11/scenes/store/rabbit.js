// A toy shop's shelf, from edge to edge the same rabbit in its latest edition, and among them yours: loved flat, one ear sewn on again, a button for an
// eye. The one beside it has got a pocket. Everybody knows how this goes: nobody swaps that rabbit without asking.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { keys, move, quote, range, say, stage, tell, words } from './parts.js';

const H = 420, STEP = 176, SHELF = 356;
/** A cuddly rabbit sitting on y 0: `old` is the one that has been through everything. */
const ear = (x, a, f, i, cls = '') => `<g class="rb-ear ${cls}" transform="translate(${x} -168) rotate(${a})"><path d="M-14 6q-10-88 12-92 24 4 14 92z" fill="${f}"/><path d="M-6 0q-5-64 7-68 13 4 6 68z" fill="${i}"/></g>`;
const rabbit = (old) => { const f = old ? '#b9a693' : '#f4f0ea', s = old ? '#a08d7a' : '#dcd5ca', pink = old ? '#c99c94' : '#f3a9b5'; return `${ear(-22, old ? -12 : -9, f, pink)}${old ? ear(24, 52, f, pink, 'rb-lop') : ear(22, 9, f, pink)}
  <path d="M-46-6q-14-70 46-76 60 6 46 76z" fill="${f}"/><ellipse cx="-30" cy="-10" rx="27" ry="15" fill="${s}"/><ellipse cx="30" cy="-10" rx="27" ry="15" fill="${s}"/><path d="M-40-62q-24 18-18 40M40-62q24 18 18 40" fill="none" stroke="${s}" stroke-width="17" stroke-linecap="round"/><path d="M-52-130q0-46 52-46t52 46q0 46-52 46t-52-46z" fill="${f}"/>
  ${old ? `<circle cx="-20" cy="-134" r="6.500" fill="#1d1a22"/><g><circle cx="21" cy="-134" r="12" fill="#3f79d0"/><circle cx="17" cy="-134" r="2" fill="#16305c"/><circle cx="25" cy="-134" r="2" fill="#16305c"/><path d="M12-143l18 18M30-143l-18 18" stroke="#fff" stroke-width="2"/></g><path d="M12-176l10 12M20-180l10 13M28-181l8 10" stroke="#d5435f" stroke-width="3.500" stroke-linecap="round"/><g transform="rotate(-9 -14 -42)"><rect x="-34" y="-60" width="38" height="34" rx="3" fill="#e0862a"/><path d="M-34-49h38M-34-38h38M-22-60v34M-10-60v34" stroke="#f7c98a" stroke-width="3"/><rect x="-34" y="-60" width="38" height="34" rx="3" fill="none" stroke="#6b3b22" stroke-width="2.500" stroke-dasharray="5 4"/></g><path d="M30-104q10 4 8 12" fill="none" stroke="#8f7b68" stroke-width="3"/><ellipse cx="-42" cy="-112" rx="9" ry="6" fill="#8f7b68" opacity=".45"/>` : '<circle cx="-20" cy="-134" r="7" fill="#1d1a22"/><circle cx="20" cy="-134" r="7" fill="#1d1a22"/><circle cx="-18" cy="-137" r="2.400" fill="#fff"/><circle cx="22" cy="-137" r="2.400" fill="#fff"/>'}
  <path d="M-7-120h14l-7 8z" fill="${old ? '#8a5f57' : '#e8577e'}"/><path d="M0-112v6M0-106q-7 8-13 2M0-106q7 8 13 2" fill="none" stroke="#5a4a42" stroke-width="3" stroke-linecap="round"/><path d="M-20-116l-32-5M-20-111l-31 4M20-116l32-5M20-111l31 4" stroke="${s}" stroke-width="2"/>
  ${old ? '' : '<g class="rb-pocket"><path d="M-24-62h48v30q0 10-10 10h-28q-10 0-10-10z" fill="#4aa79a"/><path d="M-24-52h48" stroke="#fff" stroke-width="3" stroke-dasharray="4 3"/><path d="M8-64q0-18 9-20 9 6 1 22z" fill="#ef8a3c"/><path d="M14-84q-3-10-8-12M17-85q3-9 9-10" stroke="#5a9a56" stroke-width="3.500" fill="none" stroke-linecap="round"/></g>'}`; };
const tag = (t) => `<g class="rb-tag" transform="translate(48 -22)"><path d="M-26-14h52v28h-52l-8-14z" fill="#ffd166"/>${words(0, 5, t, { size: 14, weight: 700, fill: '#1d1a22' })}</g>`;
const SLOTS = [-7, -6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6, 7];
const ART = `<path d="M-2600 0h5200v${SHELF}h-5200z" fill="var(--back)"/>${range(9, (i) => `<path d="M${-1232 + i * 308} 0v${SHELF}" stroke="var(--board)" stroke-width="7" opacity=".45"/>`).join('')}<path d="M-2600 0h5200v26h-5200z" fill="var(--board)"/>
  <g class="rb-all">${SLOTS.map((n) => `<g class="rb-new" data-n="${n}"><g transform="translate(${n * STEP} ${SHELF + 4})">${rabbit(false)}</g></g>`).join('')}</g><g class="rb-mine"><g transform="translate(0 ${SHELF + 4})">${rabbit(true)}</g></g><path d="M-2600 ${SHELF - 4}h5200v26h-5200z" fill="var(--board)"/><path d="M-2600 ${SHELF + 22}h5200v80h-5200z" fill="var(--under)"/>
  ${SLOTS.map((n) => `<g class="rb-t" data-n="${n}" transform="translate(${n * STEP} ${SHELF + 2})">${tag('v4')}</g>`).join('')}<g class="rb-t rb-t--mine"><g transform="translate(0 ${SHELF + 14})"><path d="M-46-15h92v30h-92z" fill="#fff"/>${words(0, 6, 'Yours', { size: 16, weight: 700, fill: '#1d1a22' })}</g></g>`;
const SAYS = { ask: '<b>The original has a pocket.</b> Yours has your patch, your button and three years of you. See both, then choose.', take: '<b>You have the pocket.</b> Your changes made room for it, because you said&nbsp;so.', both: '<b>Yours stays as it is.</b> The newer one lives beside it, as a copy of its own.', keep: '<b>Not today.</b> The newer one waits. Nothing changes until you choose.' };

export const html = `${stage('rb', H, ART, `${quote('I’ve got a pocket!', 132, 66, 'rb-q1')}${quote('I’ve got you.', -34, 66, 'rb-q2')}`)}
  ${keys('The original got better', ['Take the newer one', 'Keep both', 'Keep mine'], 1)}${say(Object.values(SAYS), SAYS.both)}`;

/** Seconds: it leans over and shows its pocket, yours answers, somebody chooses, the next time. */
const T = { lean: 0.15, first: 0.7, second: 2.1, pick: 3.7, end: 6.6 }, PLAY = ['both', 'take', 'keep'], NAMES = ['take', 'both', 'keep'];
export function mount(host) {
  const el = host.querySelector('.rb'), $ = (s) => el.querySelector(s), news = [...el.querySelectorAll('.rb-new')].map((g) => ({ g: g.firstElementChild, n: +g.dataset.n, x: 0, ears: [...g.querySelectorAll('.rb-ear')] })), mine = $('.rb-mine'), tags = [...el.querySelectorAll('.rb-t[data-n]')], mineTag = $('.rb-t--mine'), q1 = $('.rb-q1'), q2 = $('.rb-q2'), buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span');
  let since = STILL ? 9 : 0, turn = 0, mode = 'ask', hold = 0, gone = 0, close = STILL ? 1 : 0;
  const to = (m) => { mode = m; el.dataset.s = m; tell(text, SAYS[m]); buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(NAMES[i] === m))); };
  buttons.forEach((b, i) => { b.onclick = () => { since = STILL ? 9 : T.pick; hold = 5; to(NAMES[i]); if (STILL) { gone = mode === 'take' ? 1 : 0; close = mode === 'both' ? 1 : 0; draw(0, 0); } }; });
  function draw(t, dt) {
    const s = since, lean = ease((s - T.lean) / 0.45) * (mode === 'keep' ? 0 : 1), k = clamp(dt * 7);
    gone += ((mode === 'take' ? 1 : 0) - gone) * k; close += ((mode === 'both' ? 1 : 0) - close) * k;
    // Taken: the newer one hops into your place, and yours leaves down behind the board. Together: they lean on each other.
    move(mine.firstElementChild, -close * 26, SHELF + 4 + gone * 230 - (mode === 'ask' && s > T.second && s < T.second + 0.5 ? Math.sin(((s - T.second) / 0.5) * Math.PI) * 24 : 0), mode === 'ask' ? Math.sin(t * 1.6) * 1.6 - lean * 2 : close * 6 + Math.sin(t * 1.2) * 0.8);
    news.forEach((r, i) => { const one = r.n === 1, x = r.n * STEP, wave = Math.max(0, Math.sin(t * 1.7 - r.n * 0.55)) ** 12; let px = x, py = SHELF + 4 - wave * 9, a = 0; if (one) { const hop = Math.sin(gone * Math.PI) * 60; px = x - gone * STEP - close * 30; py = SHELF + 4 - hop; a = mode === 'ask' ? -lean * 9 + Math.sin(t * 9) * (s > T.first && s < T.second ? 2.6 : 0.4) : -close * 7; } move(r.g, px, py, a); r.ears.forEach((e, j) => e.setAttribute('transform', `translate(${j ? 22 : -22} -168) rotate(${((j ? 9 : -9) + Math.sin(t * 2 + i + j) * 3 - wave * (j ? -14 : 14)).toFixed(1)})`)); move(tags[i], one ? px : x, SHELF + 2); });
    mineTag.style.opacity = 1; q1.toggleAttribute('data-on', mode === 'ask' && s > T.first && s < T.second); q2.toggleAttribute('data-on', mode === 'ask' && s > T.second + 0.15 && s < T.pick);
  }
  to(STILL ? 'both' : 'ask'); draw(0, 0);
  timeline({ el, frame(t, dt) { if (STILL) { draw(0, 1); return; } since += dt; if (since >= T.pick && mode === 'ask') { to(PLAY[turn % 3]); turn += 1; } if (since > T.end + hold) { since = 0; hold = 0; to('ask'); } draw(t, dt); } });
}
