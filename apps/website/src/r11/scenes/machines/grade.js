// One grade for how exposed a machine is. Review a finding, confirm it, and the grade moves; a check Happier could not read keeps the
// grade open until it is read.
import { press, set } from '../scene.js';

const PASS = [['pass', 'Root can’t sign in over SSH'], ['pass', 'Agents run isolated'], ['pass', 'Up to date'], ['pass', 'No restart waiting']];
const SSH = ['fail', 'SSH accepts passwords', 'Turn off SSH passwords, keep keys', 'SSH doesn’t accept passwords'];
const MODES = [
  { label: 'Graded', rows: [['fail', 'A private service is open to anyone', 'Open it to this machine only', 'No private service is open to anyone'], SSH, ['pass', 'Firewall in place'], ...PASS] },
  { label: 'Some checks not read', rows: [SSH, ['unread', 'Firewall', 'Happier hasn’t read the firewall’s rules yet.', 'Firewall in place'], ['unread', 'Public routes', 'Happier hasn’t read which services answer from outside yet.', 'No private service is open to anyone'], ...PASS] },
];
const GRADES = ['A', 'B', 'C', 'D', 'F'], BUTTON = { fail: 'Review…', unread: 'Check again', pass: 'Passed' }, count = (rows, kind) => rows.filter((r) => r === kind).length;
function sum(kinds) {
  const fix = count(kinds, 'fail'), open = count(kinds, 'unread');
  return { letter: open ? '?' : GRADES[fix], title: open ? 'Incomplete' : fix ? `${fix} ${fix === 1 ? 'thing' : 'things'} to fix` : 'Nothing to fix', text: open ? `Some checks weren’t read; the grade could be anywhere from ${GRADES[fix]} to ${GRADES[fix + open]}.` : fix ? 'Review a row to see the change that fixes it.' : 'Every check passed.', counts: `${count(kinds, 'pass')} passed${fix ? ` · ${fix} to fix` : ''}${open ? ` · ${open} not checked` : ''}` };
}
const panel = (m, i) => { const s = sum(m.rows.map((r) => r[0])); return `<div class="gr__p"${i ? ' inert' : ' data-on'}><div class="gr__h"><b class="gr__l" data-g="${s.letter}">${s.letter}</b><p role="status"><b>${s.title}</b><span>${s.text}</span><small class="tnum">${s.counts}</small></p></div>
    <ul>${m.rows.map(([kind, title, text]) => `<li data-k="${kind}"><i aria-hidden="true"></i><p><b>${title}</b>${kind === 'unread' ? `<span>${text}</span>` : ''}</p>${kind === 'pass' ? '<em>Passed</em>' : `<div><button type="button">${BUTTON[kind]}</button><button type="button" hidden>Cancel</button></div>`}</li>`).join('')}</ul></div>`; };

export const html = `<div class="gr"><div class="gr__k" role="group" aria-label="Security summary state">${MODES.map((m, i) => `<button type="button" aria-pressed="${!i}">${m.label}</button>`).join('')}</div><div class="gr__s">${MODES.map(panel).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gr'), modes = [...el.querySelectorAll('.gr__k button')], panels = [...el.querySelectorAll('.gr__p')];
  modes.forEach((b, i) => { b.onclick = () => { press(modes, i); panels.forEach((p, k) => { p.toggleAttribute('data-on', k === i); p.inert = k !== i; }); }; });
  panels.forEach((node, m) => {
    const rows = [...node.querySelectorAll('li')], kinds = MODES[m].rows.map((r) => r[0]), letter = node.querySelector('.gr__l'), [title, text, counts] = node.querySelector('.gr__h p').children;
    const show = () => { const s = sum(kinds); set(letter, s.letter); letter.dataset.g = s.letter; set(title, s.title); set(text, s.text); set(counts, s.counts); };
    rows.forEach((row, i) => {
      const [kind, name, what, good] = MODES[m].rows[i]; if (kind === 'pass') return; const words = row.querySelector('p'), [go, cancel] = row.querySelectorAll('button'); let asked = false;
      const rest = () => { asked = false; row.removeAttribute('data-ask'); words.innerHTML = `<b>${name}</b>${kind === 'unread' ? `<span>${what}</span>` : ''}`; set(go, BUTTON[kind]); cancel.hidden = true; };
      const done = () => { kinds[i] = 'pass'; row.dataset.k = 'pass'; row.removeAttribute('data-ask'); words.innerHTML = `<b>${good}</b>`; row.querySelector('div').innerHTML = '<em>Passed</em>'; show(); };
      go.onclick = () => { if (kind === 'fail' && !asked) { asked = true; row.dataset.ask = ''; words.innerHTML = `<b>${what}</b><span>Nothing happens until you confirm.</span>`; set(go, 'Confirm'); cancel.hidden = false; return; } go.disabled = true; cancel.hidden = true; set(go, kind === 'fail' ? 'Working…' : 'Reading…'); setTimeout(done, 900); };
      cancel.onclick = rest;
    });
  });
}
