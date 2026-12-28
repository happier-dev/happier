// How exposed a machine is, as a blind in front of a window as wide as the screen. Every check is a slat. A slat that is open lets the
// daylight in, and somebody who looks through it; review it, confirm, and it closes. One that Happier could not read is frosted: the
// grade stays open until it is read.
import { STILL, set, timeline } from '../scene.js';

/** kind, what is wrong, what the fix does, what the row says afterwards. */
const SLATS = [
  ['pass', 'Root can’t sign in over SSH'], ['fail', 'A private service is open to anyone', 'Open it to this machine only', 'No private service is open to anyone'], ['pass', 'Agents run isolated'],
  ['unread', 'Firewall: Happier hasn’t read its rules yet', '', 'Firewall in place'], ['pass', 'Up to date'], ['fail', 'SSH accepts passwords', 'Turn off SSH passwords, keep keys', 'SSH doesn’t accept passwords'], ['pass', 'No restart waiting'],
];
const GRADES = ['A', 'B', 'C', 'D', 'F'], BUTTON = { fail: 'Review…', unread: 'Check again' }, count = (rows, kind) => rows.filter((r) => r === kind).length;
function sum(kinds) {
  const fix = count(kinds, 'fail'), open = count(kinds, 'unread');
  return { letter: open ? `${GRADES[fix]}–${GRADES[fix + open]}` : GRADES[fix], text: open ? `Incomplete: ${fix ? `${fix} to fix and ` : ''}${open} not read, so the grade could be anywhere from ${GRADES[fix]} to ${GRADES[fix + open]}.` : fix ? `${fix} ${fix === 1 ? 'thing' : 'things'} to fix.` : 'Nothing to fix. Every check passed.' };
}
const START = sum(SLATS.map((r) => r[0]));

export const html = `<div class="bs"><p class="bs__g" role="status"><b data-g="?">${START.letter}</b><span>${START.text}</span></p>
  <div class="bs__w"><i class="bs__e" aria-hidden="true"><u></u><u></u></i><ul>${SLATS.map(([kind, name]) => `<li data-k="${kind}"${kind === 'pass' ? '' : ' data-act'}><p>${name}</p>${kind === 'pass' ? '<em>Passed</em>' : `<div><button type="button">${BUTTON[kind]}</button><button type="button" hidden>Cancel</button></div>`}</li>`).join('')}</ul></div></div>`;

export function mount(host) {
  const el = host.querySelector('.bs'), rows = [...el.querySelectorAll('li')], [letter, text] = el.querySelector('.bs__g').children, eyes = el.querySelector('.bs__e'), kinds = SLATS.map((r) => r[0]); let sits = 1, moved = 0, now = 0, tick = -1;
  /** Somebody looks in through an open slat, and moves to the next one when it closes. */
  const peek = () => { const open = kinds.map((k, i) => i).filter((i) => kinds[i] === 'fail'); if (!open.includes(sits)) sits = open[0] ?? -1; else if (now - moved > 5 && open.length > 1) { sits = open[(open.indexOf(sits) + 1) % open.length]; moved = now; } eyes.toggleAttribute('data-gone', sits < 0); if (sits >= 0) eyes.style.top = `${rows[sits].offsetTop + rows[sits].offsetHeight / 2}px`; };
  const show = () => { const s = sum(kinds); set(letter, s.letter); letter.dataset.g = s.letter.length > 1 ? '?' : s.letter; set(text, s.text); peek(); };
  rows.forEach((row, i) => {
    const [kind, name, fix, good] = SLATS[i]; if (kind === 'pass') return; const words = row.querySelector('p'), [go, cancel] = row.querySelectorAll('button'); let asked = false;
    const done = () => { kinds[i] = 'pass'; row.dataset.k = 'pass'; row.removeAttribute('data-ask'); set(words, good); row.querySelector('div').outerHTML = '<em>Passed</em>'; show(); };
    go.onclick = () => { if (kind === 'fail' && !asked) { asked = true; row.dataset.ask = ''; set(words, `${fix}?`); set(go, 'Confirm'); cancel.hidden = false; return; } go.disabled = true; cancel.hidden = true; set(go, kind === 'fail' ? 'Working…' : 'Reading…'); setTimeout(done, 900); };
    cancel.onclick = () => { asked = false; row.removeAttribute('data-ask'); set(words, name); set(go, BUTTON[kind]); cancel.hidden = true; };
  });
  timeline({ el, frame(t) { now = t; if (Math.floor(t * 2) !== tick) { tick = Math.floor(t * 2); peek(); } } }); addEventListener('resize', peek);
}
