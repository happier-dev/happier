// The app's own shortcuts (generated/actions-catalog.js, from apps/ui/sources/keyboard/commands.ts) as a Mac or a PC writes them.
import { KEYBOARD } from '../../generated/actions-catalog.js';

export const KB = new Map(KEYBOARD.groups.flatMap((g) => g.rows).map((r) => [r.id, r]));
const ARROWS = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'PgUp', PageDown: 'PgDn' };
const MAC_GLYPH = { Cmd: '⌘', Option: '⌥', Shift: '⇧', Ctrl: '⌃', Enter: '↩', Escape: 'Esc', Backspace: '⌫', Delete: '⌦', Tab: '⇥', ...ARROWS };
const PC_WORD = { Escape: 'Esc', ...ARROWS };

export function keyText(k, mac) {
  if (!k) return '';
  const s = k.label.split('+').map((p) => (mac ? MAC_GLYPH[p] : PC_WORD[p]) ?? p).join(mac ? '' : '+');
  return k.range ? `${s}–${k.range}` : s;
}
/** The desktop app's key for a command, or the browser's where the desktop app has none. */
export const keyFor = (id, os) => { const r = KB.get(id); return r ? r.keys[os].desktop || r.keys[os].browser || null : null; };
export const label = (id, mac) => keyText(keyFor(id, mac ? 'mac' : 'pc'), mac);
