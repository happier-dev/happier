// A keyboard. Hold ⌘ on it, or on your own, and every key that does something in Happier lights up; press one, and the line above says
// what. The shortcuts are the app's own list (generated/actions-catalog.js), so the picture changes when the app does.
import { KEYBOARD } from '../../generated/actions-catalog.js';
import { STILL, set, timeline } from '../scene.js';
import { esc } from './faces.js';

/** [code, what is printed on it, how wide it is]. Four hundredths of a key are 1. */
const plain = (codes, shown = codes) => [...codes].map((c, i) => [/\d/.test(c) ? `Digit${c}` : `Key${c}`, shown[i]]);
const ROWS = [
  [['Backquote', '`'], ...plain('1234567890'), ['Minus', '-'], ['Equal', '='], ['Backspace', '⌫', 2]],
  [['Tab', '⇥', 1.5], ...plain('QWERTYUIOP'), ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\', 1.5]],
  [['CapsLock', '⇪', 1.75], ...plain('ASDFGHJKL'), ['Semicolon', ';'], ['Quote', '’'], ['Enter', '↩', 2.25]],
  [['Shift', '⇧', 2.25], ...plain('ZXCVBNM'), ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ArrowUp', '↑'], ['Shift', '⇧', 1.75]],
  [['Control', '⌃', 1.5], ['Alt', '⌥', 1.5], ['Meta', '⌘', 1.75], ['Space', '', 5.5], ['Meta', '⌘', 1.75], ['ArrowLeft', '←'], ['ArrowDown', '↓'], ['ArrowRight', '→']],
];
const MODS = ['Control', 'Alt', 'Shift', 'Meta'], SIGNS = { mac: { Control: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' }, pc: { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' } };
/** Where two commands share a key, the one for the whole app wins over the one for a single panel. */
const LOCAL = /^(screenCapture|workflow|database|annotation|review|composer\.sendInterrupt|sessions\.selection|editor|code)\./;
const BOUND = { mac: new Map(), pc: new Map() };
for (const [os, map] of Object.entries(BOUND)) {
  for (const local of [true, false]) for (const row of KEYBOARD.groups.flatMap((g) => g.rows)) {
    const k = row.keys[os]?.desktop; if (!k?.code || LOCAL.test(row.id) !== local) continue;
    const mods = [(k.ctrl || (os === 'pc' && k.mod)) && 'Control', k.alt && 'Alt', k.shift && 'Shift', os === 'mac' && k.mod && 'Meta'].filter(Boolean); if (!mods.length || (mods.length === 1 && mods[0] === 'Shift')) continue;
    map.set(`${mods.join('+')}|${k.code}`, row.title);
  }
  map.set(`${os === 'mac' ? 'Shift+Meta' : 'Control+Shift'}|Digit2`, 'Capture any window, from any app');
}
const main = (os) => (os === 'mac' ? 'Meta' : 'Control');
/** What plays by itself: the keys held, then the one pressed. */
const PLAY = [[['main'], 'KeyK'], [['main'], 'KeyI'], [['main', 'Shift'], 'Digit2'], [['main', 'Shift'], 'KeyJ'], [['main'], 'KeyB'], [['main', 'Alt'], 'KeyV'], [['main'], 'KeyP']];
const inOrder = (mods) => MODS.filter((m) => mods.includes(m));
const said = (os, mods, code) => { const letter = ROWS.flat().find((k) => k[0] === code); return `<span>${inOrder(mods).map((m) => `<kbd>${SIGNS[os][m]}</kbd>`).join('')}${code ? `<kbd>${code === 'Space' ? 'Space' : esc(letter[1])}</kbd>` : ''}</span><b>${code ? esc(BOUND[os].get(`${inOrder(mods).join('+')}|${code}`) || '') : 'Every key with a light does something.'}</b>`; };

export const html = `<div class="kb" data-os="mac"><p class="kb__s" aria-live="off">${said('mac', ['Meta'], 'KeyK')}</p>
  <div class="kb__b" role="group" aria-label="Keyboard">${ROWS.map((row) => `<div>${row.map(([code, label, wide = 1]) => `<button type="button" data-k="${code}" style="--w: ${wide}"${MODS.includes(code) ? ` class="kb__m" aria-pressed="${code === 'Meta'}" aria-label="${code === 'Meta' ? 'Command' : code}"` : ` aria-label="${code.replace(/^(Key|Digit)/, '')}"${BOUND.mac.has(`Meta|${code}`) ? ' data-lit' : ' tabindex="-1"'}${code === 'KeyK' ? ' data-down' : ''}`}><span>${label}</span></button>`).join('')}</div>`).join('')}</div>
  <div class="kb__k" role="group" aria-label="Computer"><button type="button" aria-pressed="true">macOS</button><button type="button" aria-pressed="false">Windows, Linux</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.kb'), line = el.querySelector('.kb__s'), keys = [...el.querySelectorAll('.kb__b button')], systems = [...el.querySelectorAll('.kb__k button')]; let os = 'mac', held = ['Meta'], down = 'KeyK', used = false, seen = false, at = -1;
  const draw = () => {
    const mods = inOrder(held).join('+');
    keys.forEach((k) => { const code = k.dataset.k; if (MODS.includes(code)) { const on = held.includes(code); k.setAttribute('aria-pressed', String(on)); set(k.firstElementChild, SIGNS[os][code]); return; }
      const lit = !!mods && BOUND[os].has(`${mods}|${code}`); k.toggleAttribute('data-lit', lit); k.toggleAttribute('data-down', code === down); k.tabIndex = lit ? 0 : -1; });
    line.innerHTML = said(os, held, down && BOUND[os].has(`${mods}|${down}`) ? down : '');
  };
  const system = (next) => { held = held.map((m) => (m === main(os) ? main(next) : m)); os = next; el.dataset.os = os; systems.forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0) === (os === 'mac')))); draw(); };
  const use = () => { used = true; line.setAttribute('aria-live', 'polite'); };
  keys.forEach((k) => { k.onclick = () => { use(); const code = k.dataset.k; if (MODS.includes(code)) { held = held.includes(code) ? held.filter((m) => m !== code) : [...held, code]; down = ''; } else if (k.hasAttribute('data-lit')) down = code; else return; draw(); }; });
  systems.forEach((b, i) => { b.onclick = () => { use(); system(i ? 'pc' : 'mac'); }; });
  // Your own keyboard moves this one while it is on screen. Nothing is taken from the browser.
  new IntersectionObserver((es) => { seen = es.at(-1).isIntersecting; }, { threshold: 0.5 }).observe(el);
  const real = (e) => { if (!seen || e.repeat || e.target.closest?.('input, textarea')) return; const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta'].filter(Boolean); if (!mods.length || (mods.length === 1 && mods[0] === 'Shift')) return; use(); held = mods; down = MODS.includes(e.key) ? '' : e.code; draw(); };
  addEventListener('keydown', real); addEventListener('keyup', (e) => { if (seen && MODS.includes(e.key) && e.key !== 'Shift') real(e); });
  if (!/Mac|iPhone|iPad/.test(navigator.platform)) system('pc');
  if (STILL) return;
  timeline({ el, len: PLAY.length * 2.4, frame(t) { if (used) return; const i = Math.floor(t / 2.4), step = i * 2 + (t % 2.4 > 0.5 ? 1 : 0); if (step === at) return; at = step; held = PLAY[i][0].map((m) => (m === 'main' ? main(os) : m)); down = step % 2 ? PLAY[i][1] : ''; draw(); } });
}
