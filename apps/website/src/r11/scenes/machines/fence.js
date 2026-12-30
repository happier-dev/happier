// How exposed a machine is, as a garden fence from edge to edge with boards missing. In front are the hens, your services; behind it a
// fox looks through every gap. Each check is a board: review the change, see it held up in the gap, confirm, and it is nailed on. One
// that Happier could not read stands in fog. The gate carries the grade.
import { STILL, hash, set, timeline } from '../scene.js';

/** kind, what is wrong, what the fix does, what the board says afterwards. The gate stands after the third one. */
const BOARDS = [
  ['pass', 'Root can’t sign in over SSH'], ['fail', 'A private service is open to anyone', 'Open it to this machine only', 'No private service is open to anyone'], ['pass', 'Agents run isolated'],
  ['unread', 'Firewall: Happier hasn’t read its rules yet', '', 'Firewall in place'], ['pass', 'Up to date'], ['fail', 'SSH accepts passwords', 'Turn off SSH passwords, keep keys', 'SSH doesn’t accept passwords'], ['pass', 'No restart waiting'],
];
const GRADES = ['A', 'B', 'C', 'D', 'F'], BUTTON = { fail: 'Review…', unread: 'Check again' }, count = (rows, kind) => rows.filter((r) => r === kind).length;
function sum(kinds) {
  const fix = count(kinds, 'fail'), open = count(kinds, 'unread');
  return { letter: open ? `${GRADES[fix]}–${GRADES[fix + open]}` : GRADES[fix], text: open ? `Incomplete: ${fix ? `${fix} to fix and ` : ''}${open} not read, so the grade could be anywhere from ${GRADES[fix]} to ${GRADES[fix + open]}.` : fix ? `${fix} ${fix === 1 ? 'thing' : 'things'} to fix.` : 'Nothing to fix. Every check passed.' };
}
const START = sum(BOARDS.map((b) => b[0]));

const PASSED = '<em>Passed</em>';
const board = ([kind, name], i) => `<li data-k="${kind}" style="--n: ${i}"><p>${name}</p>${kind === 'pass' ? PASSED : `${kind === 'unread' ? '<i class="fe__m" aria-hidden="true"><u></u><u></u><u></u></i>' : ''}<div><button type="button">${BUTTON[kind]}</button><button type="button" hidden>Cancel</button></div>`}</li>`;
/** The rest of the fence, on both sides. */
const plain = (side) => `<p class="fe__o" aria-hidden="true">${Array.from({ length: 12 }, (_, i) => `<i style="--w: ${Math.round(64 + hash(i, side) * 34)}px; --t: ${Math.round(hash(i, side + 3) * 16)}px; --d: ${Math.round(hash(i, side + 6) * 12)}%"></i>`).join('')}</p>`;
const FIR = (x, h, w = h * 0.42) => `<path d="M${x} ${200 - h}l${w / 2} ${h * 0.42}h-${w * 0.18}l${w * 0.3} ${h * 0.32}h-${w * 0.2}l${w * 0.24} ${h * 0.26}H${x - w * 0.66}l${w * 0.24}-${h * 0.26}h-${w * 0.2}l${w * 0.3}-${h * 0.32}h-${w * 0.18}z"/>`;
const WOOD = `<svg class="fe__t" aria-hidden="true"><defs><pattern id="fe-far" width="330" height="200" patternUnits="userSpaceOnUse">${FIR(50, 150)}${FIR(124, 186)}${FIR(206, 140)}${FIR(282, 172)}</pattern><pattern id="fe-near" width="410" height="200" patternUnits="userSpaceOnUse" x="90">${FIR(80, 118)}${FIR(180, 150)}${FIR(318, 126)}</pattern></defs><rect width="100%" height="200" fill="url(#fe-far)"/><rect width="100%" height="200" fill="url(#fe-near)"/></svg>`;
const FOX = `<i class="fe__f" aria-hidden="true"><svg viewBox="0 0 150 230"><path class="f1" d="M42 112Q26 170 24 230h102q-2-60-18-118z"/><path class="f2" d="M52 120q-8 60 2 110h42q10-50 2-110z"/><path class="f1" d="M26 66 20 6l46 32zM124 66l6-60-46 32z"/><path class="f3" d="M22.5 31 20 6l19 13.2zM127.5 31 130 6l-19 13.2z"/><path class="f1" d="M75 134c-16 0-32-22-52-46C17 62 34 34 75 34s58 28 52 54c-20 24-36 46-52 46z"/><path class="f2" d="M75 134c-16 0-32-22-52-46 18-5 36 1 45 22l7 8 7-8c9-21 27-27 45-22-20 24-36 46-52 46z"/><g class="fe__e"><circle class="f4" cx="51" cy="76" r="11"/><circle class="f4" cx="99" cy="76" r="11"/><g><circle class="f3" cx="51" cy="77" r="5"/><circle class="f3" cx="99" cy="77" r="5"/></g></g><path class="f5" d="M69 130h13v11a6.5 6.5 0 0 1-13 0z"/><ellipse class="f3" cx="75" cy="125" rx="9" ry="7"/></svg></i>`;
const HEN = '<svg viewBox="0 0 110 100"><path class="h3" d="M46 78v20m-6 0h12M62 78v20m-6 0h12"/><path class="h2" d="M72 13a6 6 0 0 1 8-7 6 6 0 0 1 10 1 6 6 0 0 1 6 10zM94 33q9 3 4 12-8-1-7-11z"/><path class="h1" d="M12 46C4 20 22 18 38 36c12 7 22 2 27-12C69 10 84 8 92 18c6 10 2 24 0 36-4 22-24 30-42 28C28 80 16 66 12 46z"/><path class="h4" d="M30 48q14 6 34-2-2 22-18 22-14-2-16-20z"/><path class="h5" d="m95 22 14 6-14 6z"/><circle class="h6" cx="83" cy="24" r="3.2"/></svg>';
const CHICK = '<svg viewBox="0 0 40 36"><path class="h3" d="M16 28v7m-3 0h6M23 28v7m-3 0h6"/><path class="h1" d="M4 18c2 8 8 12 16 12s13-6 12-13a8 8 0 1 0-13-6c-1 5-8 8-15 7z"/><path class="h5" d="m33 9 6 3-6 3z"/><circle class="h6" cx="27" cy="10" r="1.6"/></svg>';
const HENS = [['database', 0], ['shop', 1], ['agents', 2]];

export const html = `<div class="fe" data-g="?">${WOOD}${FOX}<div class="fe__r">${plain(1)}<div class="fe__g"><p role="status"><b>${START.letter}</b><span>${START.text}</span></p></div><ul>${BOARDS.map(board).join('')}</ul>${plain(2)}</div>
  <p class="fe__h">${HENS.map(([name, i]) => `<span style="--i: ${i}"><i aria-hidden="true">${HEN}</i>your ${name}</span>`).join('')}<u aria-hidden="true">${CHICK.repeat(3)}</u></p></div>`;

export function mount(host) {
  const el = host.querySelector('.fe'), boards = [...el.querySelectorAll('li')], [letter, text] = el.querySelector('.fe__g p').children, fox = el.querySelector('.fe__f'), kinds = BOARDS.map((b) => b[0]);
  let at = 1, moved = -2.9, /* the fox is off to the next gap soon */ left = 0, now = 0;
  const place = (x) => { fox.style.setProperty('--x', `${Math.round(x)}px`); el.dataset.look = x < el.clientWidth / 2 ? 'l' : 'r'; };
  const middle = (i) => { const a = boards[i].getBoundingClientRect(); return a.left - el.getBoundingClientRect().left + a.width / 2; };
  /** The fox goes from gap to gap. With none left it looks over the top once, and trots off behind the fence. */
  const prowl = () => {
    const gaps = kinds.flatMap((k, i) => (k === 'fail' ? [i] : []));
    if (!gaps.length) { if (!left) left = now; fox.dataset.s = STILL || now - left > 3.4 ? 'off' : now - left > 0.9 ? 'over' : 'in'; place(fox.dataset.s === 'off' ? el.clientWidth + 160 : middle(at)); return; }
    if (!gaps.includes(at)) { at = gaps[0]; moved = now; } else if (now - moved > 3.2 && gaps.length > 1) { at = gaps[(gaps.indexOf(at) + 1) % gaps.length]; moved = now; }
    place(middle(at));
  };
  const show = () => { const s = sum(kinds); set(letter, s.letter); el.dataset.g = s.letter.length > 1 ? '?' : s.letter; set(text, s.text); prowl(); };
  boards.forEach((row, i) => {
    const [kind, name, fix, good] = BOARDS[i]; if (kind === 'pass') return; const words = row.querySelector('p'), [go, cancel] = row.querySelectorAll('button'); let asked = false;
    const done = () => { kinds[i] = 'pass'; row.dataset.k = 'pass'; row.removeAttribute('data-ask'); row.dataset.done = ''; set(words, good); row.querySelector('div').outerHTML = PASSED; show(); };
    go.onclick = () => { if (kind === 'fail' && !asked) { asked = true; row.dataset.ask = ''; set(words, `${fix}?`); set(go, 'Confirm'); cancel.hidden = false; return; } go.disabled = true; cancel.hidden = true; row.dataset.work = ''; set(go, kind === 'fail' ? 'Working…' : 'Reading…'); setTimeout(done, 900); };
    cancel.onclick = () => { asked = false; row.removeAttribute('data-ask'); set(words, name); set(go, BUTTON[kind]); cancel.hidden = true; go.focus(); };
  });
  let tick = -1; timeline({ el, frame(t) { now = t; if (Math.floor(t * 4) !== tick) { tick = Math.floor(t * 4); prowl(); } } }); addEventListener('resize', prowl);
  if (!STILL) new IntersectionObserver((es) => el.toggleAttribute('data-live', es.at(-1).isIntersecting)).observe(el);
}
