// The page's colours for a canvas: an agent's id, or a state such as 'live' or 'attention'. Read again when the theme changes.
import { isDark } from '../scene.js';

const seen = new Map();
export function tone(name) {
  const key = `${name}|${isDark()}`;
  if (!seen.has(key)) { const css = getComputedStyle(document.querySelector('.ed--workflows')); seen.set(key, (css.getPropertyValue(`--${name}`) || css.getPropertyValue('--fg-2')).trim()); }
  return seen.get(key);
}
