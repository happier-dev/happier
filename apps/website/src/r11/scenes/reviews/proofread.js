// A change as a printed page that gets corrected, the way a teacher does it. Two agents underline what is wrong, a third puts its word
// beside theirs, you ring what matters, and the fix is written over the mistake. Then a clean copy is read once more.
import { STILL, TAU, clamp, ease, lerp, press, timeline } from '../scene.js';
import { who } from './read.js';

const STEPS = [
  { time: '14:04', name: 'Not reviewed', title: 'All tests pass. Nobody read it.', text: 'Claude changed 9 files and all 48 tests are green. Happier tells you nobody has looked at the change, and one press starts a review.' },
  { time: '14:05', name: 'Reviewers', title: 'Several read it at once.', text: 'Fresh Claude and Codex sessions read on their own, so they don’t copy each other. You can add a session you already have, a Bot, a teammate or an engine like CodeRabbit.' },
  { time: '14:12', name: 'Double-check', title: 'Then they check each other.', text: 'In the Double-check, another agent looks at every finding and says what it would do, and why. The finding stays open until you decide. If a reviewer hit a rate limit, you see that too, with Retry.' },
  { time: '14:18', name: 'Fixes sent', title: 'You choose. Your agent fixes.', text: 'Press Fix it on what matters and leave the rest. The fixes go to this session, another one or a new draft, and each one links to its commit.' },
  { time: '14:31', name: 'Round 2', title: 'Everybody looks again.', text: 'Round 2 marks each finding New, Still there or, once somebody has checked it, Fixed. It’s all in the same Review.' },
];
const PENS = ['claude', 'codex', 'antigravity', 'you'];
/** The page. `wrong` is what gets struck, `right` what is written over it, `note` what stands in the margin, `last` what round 2 says. */
const PAGE = [
  ['function closeWindow() {'],
  ['  if (', 'closing', ') clearDraft()', { right: 'saved', by: 'claude', also: 'codex', note: 'Loses what you typed', word: 'fix', last: 'Fixed' }],
  ['  hide(window)'], ['}'], ['function openTab(tab) {'],
  ['  setKey(route', ' + tab', ')', { right: '', by: 'codex', also: 'claude', note: 'Jumps back to the top', word: 'fix', last: 'Fixed' }],
  ['  show(tab)'], ['}'],
  ['export ', 'default', ' closeWindow', { by: 'codex', note: 'A matter of taste', word: 'skip', last: 'Still there' }],
];
/** What is drawn, by whom, in which step, from when and for how long. A row's marks are found by their class. */
const DRAWN = [
  [1, 'wave', 'claude', 1, 0.5, 0.7], [1, 'note', 'claude', 1, 1.4, 0.8], [5, 'wave', 'codex', 1, 0.9, 0.7], [5, 'note', 'codex', 1, 1.8, 0.8], [8, 'wave', 'codex', 1, 2.9, 0.6], [8, 'note', 'codex', 1, 3.7, 0.7],
  [1, 'word', 'antigravity', 2, 0.6, 0.5], [5, 'word', 'antigravity', 2, 1.6, 0.5], [8, 'word', 'antigravity', 2, 2.6, 0.6],
  [1, 'ring', 'you', 3, 0.5, 0.7], [5, 'ring', 'you', 3, 1.5, 0.7], [1, 'strike', 'claude', 3, 2.6, 0.4], [1, 'right', 'claude', 3, 3.2, 0.5], [5, 'strike', 'claude', 3, 4.1, 0.4],
  [1, 'last', 'codex', 4, 1.7, 0.6], [5, 'last', 'claude', 4, 2.2, 0.6], [8, 'last', 'codex', 4, 3.1, 0.6],
];
const EACH = 6, SLIDE = [0.2, 1];

const line = (kind, d) => `<svg class="pf__${kind}" data-draw viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg>`;
const WAVE = line('wave', 'M0 12Q5 2 10 11T20 11T30 11T40 11T50 11T60 11T70 11T80 11T90 11T100 9'), STRIKE = line('strike', 'M0 12Q50 6 100 9'), RING = line('ring', 'M58 1C20 -1 1 5 1 11C1 17 30 19.5 60 19C88 18.500 99 15 99 9.500C99 3 70 0 40 2.500');
const row = ([a, wrong = '', b = '', f], clean) => {
  const mid = !f ? '' : clean ? f.right ?? wrong : `<span class="pf__x">${wrong}${WAVE}${f.right === undefined ? '' : STRIKE}${f.right ? `<ins data-draw class="pf__right">${f.right}</ins>` : ''}</span>`;
  return `<li><code>${a}${mid}${b}</code>${!f ? '' : clean ? `<p class="pf__n"><span data-draw class="pf__last">${f.last}</span></p>` : `<p class="pf__n" data-by="${f.by}"><span data-draw class="pf__note">${f.note}</span><em data-draw class="pf__word">${f.word}</em>${f.right === undefined ? '' : RING}</p>`}</li>`;
};
const sheet = (clean) => `<div class="pf__p${clean ? ' pf__p--2' : ''}"${clean ? ' aria-hidden="true"' : ''}><p class="pf__h"><span>settings/window.ts</span><b>${clean ? 'Round 2' : '48 tests passed'}</b></p><ol>${PAGE.map((r) => row(r, clean)).join('')}</ol></div>`;
/** A pencil lies on its side, its tip at 0,0. Yours is a pen. */
const pen = (id) => `<i class="pf__pen" data-pen="${id}" aria-hidden="true"><svg viewBox="0 -9 176 18"><path class="pf__wood" d="M0 0 24 -8V8z"/><path d="M0 0 8 -2.700V2.700z"/><path d="M24 -8H176V8H24z"/>${id === 'you' ? '<path class="pf__band" d="M60 -8h5V8h-5z"/>' : '<path class="pf__band" d="M156 -8h20V8h-20z"/>'}</svg>${id === 'you' ? '<b>You</b>' : who(id)}</i>`;

export const html = `<div class="pf" data-step="3"><div class="pf__k" role="group" aria-label="From the change to the fix">${STEPS.map((s, i) => `<button type="button" aria-pressed="${i === 3}"><b>${s.time}</b> <span>${s.name}</span></button>`).join('')}</div>
  <div class="pf__s"><div class="pf__t">${STEPS.map((s, i) => `<article${i === 3 ? '' : ' data-away'}><h3>${s.title}</h3><p>${s.text}</p></article>`).join('')}</div>
    <div class="pf__d">${sheet(false)}${sheet(true)}${PENS.map(pen).join('')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pf'), desk = el.querySelector('.pf__d'), [first, second] = el.querySelectorAll('.pf__p'), keys = [...el.querySelectorAll('.pf__k button')], texts = [...el.querySelectorAll('article')], pens = [...el.querySelectorAll('.pf__pen')];
  const items = DRAWN.map(([r, kind, by, step, at, dur]) => ({ node: (kind === 'last' ? second : first).querySelectorAll('li')[r].querySelector(`.pf__${kind}`), kind, by, step, at, dur, box: null }));
  let now = -1, held = -1, wide = 0;
  const measure = () => {
    wide = desk.clientWidth; const moved = second.style.transform; second.style.transform = 'none'; const o = desk.getBoundingClientRect();
    items.forEach((m) => { const r = m.node.getBoundingClientRect(); m.box = [r.left - o.left, r.top - o.top, r.width, r.height]; }); second.style.transform = moved;
  };
  /** Where the tip is while a mark is drawn. */
  const tip = ({ kind, box: [x, y, w, h] }, k) => (kind === 'ring' ? [x + w / 2 + Math.cos(k * TAU - 3.3) * w / 2, y + h / 2 + Math.sin(k * TAU - 3.3) * h / 2] : [x + w * k, y + h * (kind === 'wave' || kind === 'strike' ? 0.5 : 0.62) + Math.sin(k * 40) * 3]);
  const rest = (i) => [desk.clientWidth + 26 + (i % 2) * 10, 70 + i * 52];
  const draw = (t) => {
    if (desk.clientWidth !== wide) measure();
    const step = Math.min(STEPS.length - 1, Math.floor(t / EACH)), u = t - step * EACH;
    if (step !== now) { now = step; el.dataset.step = step; press(keys, step); texts.forEach((x, i) => x.toggleAttribute('data-away', i !== step)); }
    items.forEach((m) => { const k = m.step < step ? 1 : m.step > step ? 0 : ease((u - m.at) / m.dur); if (m.k !== k) { m.k = k; m.node.style.setProperty('--k', k.toFixed(3)); } });
    const slid = step < 4 ? 0 : ease((u - SLIDE[0]) / SLIDE[1]); second.style.transform = `translate(${((1 - slid) * 106).toFixed(2)}%, 0) rotate(${(1.2 + (1 - slid) * 5).toFixed(2)}deg)`; second.style.opacity = slid ? 1 : 0;
    pens.forEach((node, i) => {
      const mine = items.filter((m) => m.by === PENS[i] && m.step === step), home = rest(i); let at = home, tilt = 0;
      for (let n = 0; n <= mine.length; n++) {
        const a = mine[n - 1], b = mine[n], from = a ? a.at + a.dur : b ? b.at - 0.5 : 0, to = b ? b.at : from + 0.7;
        if (a && u >= a.at && u < from) { at = tip(a, a.k); tilt = 1; }
        else if (u >= from && u < to && (a || b)) { const k = ease((u - from) / (to - from)), p = a ? tip(a, 1) : home, q = b ? tip(b, 0) : home; at = [lerp(p[0], q[0], k), lerp(p[1], q[1], k) - Math.sin(k * Math.PI) * 16]; tilt = a && b ? 1 : a ? 1 - k : k; }
      }
      node.style.transform = `translate(${at[0].toFixed(1)}px, ${at[1].toFixed(1)}px) rotate(${(-tilt * 48).toFixed(1)}deg)`; node.style.setProperty('--at', tilt.toFixed(2));
    });
  };
  const END = EACH - 0.05;
  const scene = timeline({ el, len: EACH * STEPS.length, still: EACH * 3 + END, frame(t, dt) { if (dt && held < 0 && t < EACH - 0.15) scene.t = t = EACH - 0.15; /* by itself, the clean page is only a moment */ if (held >= 0 && t > held * EACH + END) scene.t = t = held * EACH + END; draw(t); } });
  keys.forEach((key, i) => { key.onclick = () => { held = i; scene.t = i * EACH + (STILL ? END : 0.05); scene.redraw(); }; });
}
