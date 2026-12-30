// A tailor's workshop. Five pieces hang there, and each has a note on a pin, from somebody in the team or from a client. An agent draws
// what it would change in chalk; nothing is cut until you say so. Say no, and the chalk is brushed off.
import { mark } from '../markup.js';
import { STILL, press, timeline } from '../scene.js';

/** One piece: who pinned what, which agent draws it, where the pin sits (of 200 by 300), the cloth before and after, and the chalk. */
const PIECES = [
  { id: 'dress', name: 'Priya', note: 'Shorter, please', by: 'codex', done: 'The hem is up at the knee.', pin: [142, 232],
    cloth: (on) => `<path d="M66 60q34 18 68 0l12 74-14 12 ${on ? '30 74q-62 20-124 0l30-74' : '46 142q-78 22-156 0l46-142'}-14-12z" fill="#e5383f"/><path d="M66 134q34 12 68 0l0 14q-34 12-68 0z" fill="#ffd84a"/>`, chalk: '<path d="M30 222q70 22 140 0"/>' },
  { id: 'coat', name: 'Jonas', note: 'Bigger buttons', by: 'claude', done: 'Buttons you find with gloves on.', pin: [128, 128],
    cloth: (on) => `<path d="M60 58q40 14 80 0l34 24-6 116-24 2-4-66 8 146H52l8-146-4 66-24-2-6-116z" fill="#2f4bd8"/><path d="M80 60l20 38 20-38 14 8-34 66-34-66z" fill="#1c2f96"/><path d="M100 134v146" stroke="#1c2f96" stroke-width="3"/>${[156, 192, 228].map((y) => `<circle cx="112" cy="${y}" r="${on ? 13 : 5}" fill="#ffd84a"/>`).join('')}`, chalk: '<circle cx="112" cy="156" r="14"/><circle cx="112" cy="192" r="14"/><circle cx="112" cy="228" r="14"/>' },
  { id: 'apron', name: 'Dana, a client', note: 'I can’t find the pocket', by: 'codex', done: 'The pocket is yellow, and in front.', pin: [138, 176],
    cloth: (on) => `<path d="M76 56q-14-26 24-26t24 26" fill="none" stroke="#14513f" stroke-width="7"/><path d="M72 56h56l8 60q32 6 32 24l-8 130H40l-8-130q0-18 32-24z" fill="#1f8a70"/><path d="M34 138q66 22 132 0" fill="none" stroke="#14513f" stroke-width="7"/><path d="M66 176h68v48q0 12-12 12H78q-12 0-12-12z" fill="${on ? '#ffd84a' : '#1b7c64'}"/>${on ? '<path d="M66 190h68" stroke="#14513f" stroke-width="3" stroke-dasharray="6 5"/>' : ''}`, chalk: '<path d="M62 172h76v54q0 14-14 14H76q-14 0-14-14z"/>' },
  { id: 'shirt', name: 'Maya', note: 'Too many stripes', by: 'gemini', done: 'Three stripes instead of nine.', pin: [100, 150],
    cloth: (on) => `<path d="M64 58q36 26 72 0l46 26-18 56-24-8v124H60V132l-24 8-18-56z" fill="#fff4e0"/>${(on ? [150, 176, 202] : [106, 122, 138, 154, 170, 186, 202, 218, 234]).map((y) => `<path d="M60 ${y}h80" stroke="#d9486e" stroke-width="${on ? 11 : 7}"/>`).join('')}`, chalk: '<path d="M54 112 146 142M146 112 54 142M54 212 146 242M146 212 54 242"/>' },
  { id: 'jacket', name: 'Sam', note: 'The left side has no warmth', by: 'claude', done: 'Both sides in the brand’s orange.', pin: [70, 130],
    cloth: (on) => `<path d="M100 66 62 56 26 82l8 104 24 2-2-52 2 92h42z" fill="${on ? '#ff7a3d' : '#8d8a99'}"/><path d="M100 66 138 56l36 26-8 104-24 2 2-52-2 92h-42z" fill="#ff7a3d"/><path d="M78 56h44l-4 18H82z" fill="#5b1d12"/><path d="M100 70v158" stroke="#5b1d12" stroke-width="4"/><path d="M58 216h84v14H58z" fill="#5b1d12"/>`, chalk: '<path d="M96 72 64 62 32 84l7 94M58 136v88h38"/>' },
];
const form = '<path d="M100 6v26" stroke="#6b4a33" stroke-width="9" stroke-linecap="round"/><circle cx="100" cy="9" r="9" fill="#6b4a33"/><path d="M86 28h28v14q38 6 38 34 0 30-14 58 10 26 8 58H54q-2-32 8-58-14-28-14-58 0-28 38-34z" fill="#d8bfa4"/><path d="M100 190v136" stroke="#6b4a33" stroke-width="9"/><path d="M56 330q44-26 88 0" fill="none" stroke="#6b4a33" stroke-width="9" stroke-linecap="round"/>';
const NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
const NOTE = 'Nothing is changed until you say so.';

export const html = `<div class="tl" style="--now:-2">
  <div class="tl__in"><div class="tl__shelf" aria-hidden="true">${['#e5383f', '#ffd84a', '#2f4bd8', '#1f8a70', '#ff7a3d', '#d9486e', '#fff4e0', '#8145d6'].concat(['#e5383f', '#1f8a70', '#ffd84a', '#2f4bd8', '#d9486e', '#ff7a3d', '#fff4e0', '#1f8a70', '#8145d6', '#ffd84a']).map((c, i) => `<i style="--c:${c};--h:${[44, 56, 38, 50, 62, 42][i % 6]}px"></i>`).join('')}</div>
    ${PIECES.map((p, i) => `<div class="tl__p${i ? '' : ' is-now'}" data-state="open" style="--n:${i - 2}"><svg viewBox="0 0 200 336" aria-hidden="true">${form}<g class="tl__a">${p.cloth(false)}</g><g class="tl__b">${p.cloth(true)}</g><g class="tl__c" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-dasharray="9 9">${p.chalk}</g><g class="tl__pin" transform="translate(${p.pin[0]} ${p.pin[1]})"><path d="M0 0 13-22" stroke="#e8eef2" stroke-width="3"/><circle cx="14" cy="-25" r="8" fill="#ff3b30"/></g></svg><button type="button" aria-pressed="${!i}" aria-label="${p.name}: ${p.note}"></button><p class="tl__note"><b>${p.name}</b>${p.note}</p></div>`).join('')}
    <div class="tl__floor" aria-hidden="true"></div></div>
  <div class="tl__k"><p aria-live="polite">${mark(PIECES[0].by)}<span><b>${NAMES[PIECES[0].by]}</b> drew it in chalk. ${NOTE}</span></p><div><button type="button" data-no>Reject</button><button type="button" data-yes>Accept</button></div></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.tl'), pieces = [...el.querySelectorAll('.tl__p')], buttons = pieces.map((p) => p.querySelector('button')), say = el.querySelector('.tl__k p'), acts = el.querySelector('.tl__k div'), yes = el.querySelector('[data-yes]'), no = el.querySelector('[data-no]');
  let now = 0, used = false, turn = -1;
  const tell = () => { const p = PIECES[now], state = pieces[now].dataset.state; say.innerHTML = `${mark(p.by)}<span><b>${NAMES[p.by]}</b> ${state === 'yes' ? `did it. ${p.done}` : state === 'no' ? 'brushed the chalk off. The piece stays as it was.' : `drew it in chalk. ${NOTE}`}</span>`; acts.classList.toggle('is-done', state !== 'open'); yes.disabled = no.disabled = state !== 'open'; };
  const show = (i) => { now = i; el.style.setProperty('--now', String(i - 2)); pieces.forEach((p, k) => p.classList.toggle('is-now', k === i)); press(buttons, i); tell(); };
  const answer = (state) => { pieces[now].dataset.state = state; tell(); };
  buttons.forEach((b, i) => { b.onclick = () => { used = true; if (pieces[i].dataset.state !== 'open') pieces[i].dataset.state = 'open'; show(i); }; });
  yes.onclick = () => { used = true; answer('yes'); }; no.onclick = () => { used = true; answer('no'); };
  // By itself: chalk, a yes, and on to the next piece; one of the five is a no.
  timeline({ el, frame(t) {
    if (used || STILL) return; const s = t + 0.9, n = Math.floor(s / 3.4), k = s - n * 3.4, i = n % 5;
    if (n !== turn) { turn = n; if (!i) pieces.forEach((p) => { p.dataset.state = 'open'; }); show(i); }
    if (k > 1.5 && pieces[i].dataset.state === 'open') answer(i === 3 ? 'no' : 'yes');
  } });
}
