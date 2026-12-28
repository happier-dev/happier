// A departures board. Each preset is a way to leave: press one and the board turns to its agent, machine, permissions and role. A
// change for this session turns one line only; press the preset again and the saved one is still there.
import { STILL, hash, press, set, timeline } from '../scene.js';

const ROWS = ['Agent', 'Thinks', 'Runs on', 'Permissions', 'Role'], WIDE = 18;
const PRESETS = [
  { name: 'Review on build-01', is: ['Codex', 'High reasoning', 'build-01', 'Read-only', 'Reviewer'], plus: ['Check the migrations', 'Reviewer + 1 note'] },
  { name: 'Fix it at my desk', is: ['Claude Code', 'Medium reasoning', 'MacBook Pro', 'Default', 'Builder'], plus: ['Add a test for it', 'Builder + 1 note'] },
  { name: 'Overnight on the VPS', is: ['OpenCode', 'High reasoning', 'vps-1', 'Auto', 'Orchestrator'], plus: ['Stop at six', 'Orchestrator + note'] },
];
const SAYS = { all: 'All five lines come from the preset.', one: 'One line is different, for this session only. The saved role stays as it is.' };
const cells = (text) => Array.from({ length: WIDE }, (_, i) => `<i>${text[i] ?? ' '}</i>`).join('');

export const html = `<div class="flp"><div class="flp__k" role="group" aria-label="Session preset">${PRESETS.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div>
  <dl class="flp__b">${ROWS.map((r, k) => `<div><dt>${r}</dt><dd><span>${PRESETS[0].is[k]}</span><b aria-hidden="true">${cells(PRESETS[0].is[k])}</b></dd></div>`).join('')}</dl>
  <div class="flp__f"><label><input type="checkbox"><span>This session only: <b>${PRESETS[0].plus[0]}</b></span></label><p aria-live="polite">${SAYS.all}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.flp'), keys = [...el.querySelectorAll('.flp__k button')], rows = [...el.querySelectorAll('dd')].map((dd) => ({ said: dd.firstElementChild, cells: [...dd.querySelectorAll('i')].map((node) => ({ node, now: node.textContent, want: node.textContent, left: 0, next: 0 })) }));
  const plus = el.querySelector('input'), extra = el.querySelector('label b'), says = el.querySelector('.flp__f p'), LETTERS = 'abcdeghiklmnoprstuvw-139'; let on = 0, held = false, since = 0, tick = 0;
  /** Every letter that has to change turns past a few others first, the ones on the left before the ones on the right. */
  const turn = () => {
    const p = PRESETS[on], lines = p.is.map((x, k) => (k === 4 && plus.checked ? p.plus[1] : x)); set(extra, p.plus[0]); set(says, plus.checked ? SAYS.one : SAYS.all); press(keys, on);
    rows.forEach((row, r) => { set(row.said, lines[r]); row.cells.forEach((c, i) => { const want = lines[r][i] ?? ' '; if (want === c.want) return; c.want = want; c.left = STILL ? 0 : 3 + Math.floor(hash(i + tick, r) * 4); c.next = r * 0.09 + i * 0.022; if (STILL) { c.now = want; c.node.textContent = want; } }); });
  };
  timeline({ el, frame(_, dt) {
    if (STILL || !dt) return; since += dt; tick++;
    if (!held && since > 4.6) { since = 0; if (!plus.checked && on === 0 && !el.dataset.once) { el.dataset.once = ''; plus.checked = true; } else { plus.checked = false; on = (on + 1) % PRESETS.length; if (!on) delete el.dataset.once; } turn(); }
    for (const row of rows) for (const c of row.cells) {
      if (c.now === c.want && !c.left) continue; c.next -= dt; if (c.next > 0) continue; c.next = 0.062; c.left = Math.max(0, c.left - 1); c.now = c.left ? LETTERS[Math.floor(Math.random() * LETTERS.length)] : c.want; c.node.textContent = c.now; c.node.dataset.f = c.node.dataset.f === '1' ? '2' : '1';
    }
  } });
  keys.forEach((k, i) => { k.onclick = () => { held = true; on = i; plus.checked = false; turn(); }; });
  plus.onchange = () => { held = true; turn(); };
}
