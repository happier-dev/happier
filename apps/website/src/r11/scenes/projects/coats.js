// The heap of coats on the bed at a party. "Is this the one about the cart?" "No, that’s Dad’s birthday." Then every coat hangs with its own: a
// conversation knows which project it is about, whichever computer or copy it was held on. One coat belongs to nobody, and the cat has moved in.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { sign } from '../teams/people.js';
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { bot, lift } from './bots.js';
import { keys, says, stage, wide } from './parts.js';

const WHO = ['claude', 'codex', 'antigravity', 'opencode'];
export const RACKS = [
  { x: -412, name: 'rye-shop', c: '#c1523f', soft: ['#d8674f', '#c1523f', '#e58a63', '#a8412f'], list: [['claude', 'Fix the cart badge', 'laptop'], ['codex', 'Checkout v2', 'devbox'], ['claude', 'Why is search slow?', 'laptop'], ['antigravity', 'New product photos', 'cloud']] },
  { x: 0, name: 'booking-app', c: '#2f7a72', soft: ['#3f9b8e', '#2f7a72', '#5fb3a3', '#24625c'], list: [['codex', 'Yoga on Sundays, too', 'devbox'], ['opencode', 'Reminder the day before', 'laptop'], ['claude', 'Pay by card', 'laptop']] },
  { x: 412, name: 'dads-birthday', c: '#5561a8', soft: ['#6f7cc4', '#5561a8', '#8d9ada', '#434d8c'], list: [['claude', 'Menu for thirty', 'phone → laptop'], ['opencode', 'A quiz about Dad', 'laptop'], ['claude', 'Who sits next to whom', 'laptop']] },
];
const EACH = 8;
/** 25 coats: eight for each project, and one that belongs to none. */
const COATS = [...Array.from({ length: EACH * 3 }, (_, i) => { const p = i % 3, n = Math.floor(i / 3); return { p, c: RACKS[p].soft[n % 4], by: WHO[(n + p) % 4], hx: RACKS[p].x + (n - 3.5) * 37, z: hash(i, 9) }; }), { p: -1, c: '#8d8577', by: 'codex', hx: 0, z: 2 }].map((c, i) => ({ ...c, bx: c.p < 0 ? 20 : (((i * 7) % 24) / 23 - 0.5) * 400, by0: c.p < 0 ? 350 : 352 - (1 - Math.abs(((i * 7) % 24) / 11.5 - 1) ** 1.6) * 150 * (0.25 + 0.75 * hash(i, 2)), r: c.p < 0 ? 86 : (hash(i, 3) - 0.5) * 250 })).sort((a, b) => a.z - b.z);
const coat = (c) => `<path d="M-13 6q13 9 26 0l15 12q8 7 10 34l4 40-13 4-5-34v66q-24 9-48 0V62l-5 34-13-4 4-40q2-27 10-34z" fill="${c.c}"/><path d="M0 14v112" stroke="#000" stroke-opacity=".22" stroke-width="2.5"/><path d="M-13 6L0 24 13 6" fill="none" stroke="#000" stroke-opacity=".25" stroke-width="4"/><circle cx="14" cy="50" r="11.5" fill="#fffaf0"/>${sign(c.by, 6.5, 42.5, 15, '#241a16')}`;
const CAT = '<g class="ct-cat" transform="translate(-8 342)"><path class="ct-tail" d="M50-8q34-2 26-26" fill="none" stroke="#e0893d" stroke-width="10" stroke-linecap="round"/><path d="M-52 0c-4-30 24-38 52-36s56 12 54 36z" fill="#e0893d"/><path d="M-12-34l4 11M6-34l3 11M24-30l1 10" stroke="#b5662a" stroke-width="5" stroke-linecap="round"/><circle cx="-40" cy="-15" r="18" fill="#e0893d"/><path d="M-57-24l2-17 13 9zM-40-33l13-8 3 16z" fill="#e0893d"/><path d="M-50-13q4 4 9 0M-38-13q4 4 9 0" fill="none" stroke="#5a2f12" stroke-width="2.5" stroke-linecap="round"/></g>';
const BED = '<path d="M-236 296v-62q0-24 24-24h424q24 0 24 24v62z" fill="#8a5a3b"/><path d="M-214 296v-52q0-14 14-14h400q14 0 14 14v52z" fill="#9d6a48"/><rect x="-196" y="258" width="180" height="60" rx="24" fill="#fff"/><rect x="16" y="258" width="180" height="60" rx="24" fill="#fff"/>', FRONT = '<path d="M-250 340q250-28 500 0v88h-500z" fill="#f0c265"/><path d="M-250 372q250-26 500 0M-250 402q250-22 500 0" fill="none" stroke="#dba845" stroke-width="6"/><path d="M-244 428v30M244 428v30" stroke="#6d4429" stroke-width="18" stroke-linecap="round"/>';

const HEAP = '<b>Forty conversations in one list.</b> Which one was about the cart?', HUNG = '<b>Every conversation is with its own.</b> It doesn’t matter which computer it came from.';
export const html = `<div class="ct" data-hung>${stage('ct__s', `${wide('', 500, `<rect x="-1300" width="2600" height="420" fill="var(--wall)"/><rect x="-1300" y="300" width="2600" height="120" fill="var(--dado)"/><rect x="-1300" y="412" width="2600" height="90" fill="var(--floor)"/><ellipse cx="0" cy="458" rx="430" ry="26" fill="var(--rug)"/><path d="M-1300 78h2600" stroke="#6b5846" stroke-width="10"/>${[-930, -640, -206, 206, 640, 930].map((x) => `<path d="M${x} 78V60" stroke="#6b5846" stroke-width="8"/>`).join('')}${BED}${FRONT}<g class="ct-all"></g><g class="ct-top">${CAT}</g>`)}
  ${RACKS.map((r) => `<p class="ct__n" style="--x:${r.x}px;--c:${r.c}">${r.name}</p>`).join('')}${RACKS.map((r, i) => `<ul class="ct__p" style="--x:${[-412, 330, 412][i]}px">${r.list.map(([by, t, w]) => `<li>${logo(by)}<span>${t}</span><small>${w}</small></li>`).join('')}</ul>`).join('')}
  ${bot('claude', 'ct__l')}${bot('codex', 'ct__r')}${says('Is this the one about the cart?', -300, 252, { cls: 'ct__a' })}${says('No, that’s Dad’s birthday.', 300, 252, { side: 'l', cls: 'ct__b' })}`)}
  <div class="pj-f">${keys('Projects', ['All in a heap', ...RACKS.map((r) => r.name)], 1)}<p class="ed-reserve"><span aria-live="polite">${HUNG}</span>${reserveHTML([HEAP, HUNG])}</p></div></div>`
  .replace('<g class="ct-all"></g>', `<g class="ct-all">${COATS.map((c, i) => `<g class="ct-c" data-i="${i}" data-p="${c.p}" transform="translate(${c.p < 0 ? c.bx : c.hx} ${c.p < 0 ? c.by0 : 82}) rotate(${c.p < 0 ? c.r : 0}) translate(0 ${c.p < 0 ? -62 : 0})">${coat(c)}</g>`).join('')}</g>`);

export function mount(host) {
  const el = host.querySelector('.ct'), pan = el.querySelector('.pj-w'), coats = [...el.querySelectorAll('.ct-c')], names = [...el.querySelectorAll('.ct__n')], lists = [...el.querySelectorAll('.ct__p')], buttons = [...el.querySelectorAll('.pj-k button')], line = el.querySelector('.pj-f p span'), [L, R] = [el.querySelector('.ct__l'), el.querySelector('.ct__r')], [A, B] = [el.querySelector('.ct__a'), el.querySelector('.ct__b')], cat = el.querySelector('.ct-top');
  let hung = true, on = 0, held = false, since = STILL ? 9 : 0, view = 0;
  const be = (i) => { const h = i > 0; if (h !== hung) since = 0; hung = h; if (h) on = i - 1; el.toggleAttribute('data-hung', h); press(buttons, i); names.forEach((n, k) => n.toggleAttribute('data-on', h && k === on)); if (line.dataset.h !== String(h)) { line.dataset.h = String(h); line.innerHTML = h ? HUNG : HEAP; } };
  const scene = timeline({ el, len: 1e6, frame(t, dt) {
    since += dt; const u = t % 15; if (!held && !STILL) be(u < 2.6 ? 0 : 1 + Math.min(2, Math.floor((u - 2.6) / 4.2)));
    coats.forEach((n, i) => { const c = COATS[i]; if (c.p < 0) return;
      const k = STILL ? +hung : clamp((since - (i % 12) * 0.045) / 0.6), e = ease(hung ? k : 1 - k), jump = Math.sin(e * Math.PI) * 74, beat = (t * 1.9 + i * 0.37) % 7, toss = !hung && beat < 1 && !STILL ? Math.sin(beat * Math.PI) : 0;
      const x = lerp(c.bx, c.hx, e) + toss * (hash(i, 6) - 0.5) * 120, y = lerp(c.by0, 82, e) - jump - toss * 150, r = lerp(c.r + toss * 160, STILL ? 0 : Math.sin(t * 2.2 + i) * (c.p === on ? 3.4 : 1.2), e); n.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${r.toFixed(1)}) translate(0 ${(-62 * (1 - e)).toFixed(1)})`); n.style.opacity = hung && c.p !== on && e > 0.95 ? 0.62 : 1; });
    lists.forEach((l, i) => l.toggleAttribute('data-on', hung && i === on && since > 0.75)); cat.style.opacity = hung ? clamp((since - 0.5) * 4) : 0;
    A.toggleAttribute('data-on', !hung && since > 0.15); B.toggleAttribute('data-on', !hung && since > 1.1);
    [L, R].forEach((n, i) => { const s = i ? 1 : -1; n.style.transform = `translate(${s * 296}px, ${hung ? 0 : -Math.abs(Math.sin(t * 6 + i)) * 9}px)`; lift(n, STILL ? 0 : hung ? clamp(1.4 - since) * 0.9 : 0.55 + Math.sin(t * 8 + i * 2) * 0.3); n.style.opacity = hung && ((on === 0 && !i) || (on > 0 && i)) && since > 0.6 ? 0 : 1; });
    const phone = innerWidth < 820, half = innerWidth / 2 / (phone ? 0.7 : 1), far = clamp(700 - half, 0, 700), want = clamp(hung ? -(on === 1 ? 150 : RACKS[on].x) : 0, -far, far); view = STILL ? want : view + (want - view) * Math.min(1, dt * 6); pan.style.marginLeft = `${(view * (phone ? 0.7 : 1)).toFixed(1)}px`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; be(i); if (STILL) { since = 9; scene.redraw(); } }; }); be(1); if (STILL) scene.redraw();
}
