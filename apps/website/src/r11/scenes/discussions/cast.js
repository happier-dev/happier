// Everybody on the Discussions page. The people are the ones of the Teams page; the agents have a face each, so Claude Code is the same
// Claude Code in the sauna, at the quiz and on the seesaw. A head is 120 by 92 and can stand on any body; --gaze moves the eyes, and
// data-talk on a parent opens the mouth.
import { PEOPLE, person, sign } from '../teams/people.js';
import { STILL, clamp } from '../scene.js';

export const CAST = {
  claude: { name: 'Claude Code', skin: '#dd7d57', dark: '#a9502d', logo: 'claude' }, codex: { name: 'Codex', skin: '#efe9dc', dark: '#b7af9f', logo: 'codex' },
  antigravity: { name: 'Antigravity', skin: '#6f92f5', dark: '#3d5cc2', logo: 'antigravity' }, opencode: { name: 'OpenCode', skin: '#596069', dark: '#363c44', logo: 'opencode' },
  release: { name: 'Release Bot', skin: '#f3bd45', dark: '#bd861a' },
  maya: { name: 'Maya', person: PEOPLE.maya }, jonas: { name: 'Jonas', person: PEOPLE.jonas }, priya: { name: 'Priya', person: PEOPLE.priya },
};
const INK = '#221d1b';
const eyes = (inner) => `<g class="dey">${inner}</g>`;
const mouth = (y, ink = INK) => `<path class="dmo" d="M52 ${y}q8 7 16 0" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/><ellipse class="dmo2" cx="60" cy="${y + 2}" rx="7" ry="5.5" fill="${ink}"/>`;
const dots = `<circle cx="47" cy="50" r="5" fill="${INK}"/><circle cx="73" cy="50" r="5" fill="${INK}"/>`;
const FACES = {
  claude: (c) => `<path d="M60 22V7M47 23l-7-12M73 23l7-12" stroke="${c.skin}" stroke-width="7" stroke-linecap="round"/><rect x="15" y="42" width="13" height="22" rx="6" fill="${c.dark}"/><rect x="92" y="42" width="13" height="22" rx="6" fill="${c.dark}"/><rect x="23" y="20" width="74" height="64" rx="25" fill="${c.skin}"/>${eyes(dots)}${mouth(66)}`,
  codex: (c) => `<path d="M60 20V9" stroke="${c.dark}" stroke-width="5"/><circle cx="60" cy="8" r="5" fill="#7ee2b0"/><rect x="24" y="19" width="72" height="65" rx="19" fill="${c.skin}"/><rect x="31" y="33" width="58" height="28" rx="14" fill="#262a30"/>${eyes('<rect x="43" y="41" width="7" height="12" rx="3.5" fill="#a5f3cd"/><rect x="70" y="41" width="7" height="12" rx="3.5" fill="#a5f3cd"/>')}${mouth(70)}`,
  antigravity: (c) => `<path d="M60 6c25 0 37 28 36 54-1 19-14 24-36 24s-35-5-36-24C23 34 35 6 60 6z" fill="${c.skin}"/><path d="M37 26c5-8 11-12 18-13" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none" opacity=".5"/>${eyes(`<ellipse cx="46" cy="47" rx="10" ry="11" fill="#fff"/><ellipse cx="74" cy="47" rx="10" ry="11" fill="#fff"/><circle cx="48" cy="49" r="5" fill="${INK}"/><circle cx="76" cy="49" r="5" fill="${INK}"/>`)}${mouth(67, '#1c2a5e')}`,
  opencode: (c) => `<rect x="24" y="17" width="72" height="67" rx="9" fill="${c.skin}"/><rect x="32" y="26" width="56" height="49" rx="4" fill="${c.dark}"/>${eyes('<rect x="42" y="40" width="9" height="11" fill="#eef2f6"/><rect x="69" y="40" width="9" height="11" fill="#eef2f6"/>')}${mouth(62, '#eef2f6')}`,
  release: (c) => `<path d="M60 18V8" stroke="${c.dark}" stroke-width="4"/><path d="M42 6q18 8 36 0" stroke="${c.dark}" stroke-width="6" stroke-linecap="round" fill="none"/><circle cx="60" cy="51" r="35" fill="${c.skin}"/><circle cx="37" cy="60" r="6" fill="#ee8f5a" opacity=".6"/><circle cx="83" cy="60" r="6" fill="#ee8f5a" opacity=".6"/>${eyes(dots)}${mouth(63)}`,
};
/** A head inside another drawing. */
export function head(id, x = 0, y = 0, k = 1) {
  const c = CAST[id];
  if (c.person) return person(c.person).replace('<svg class="pp" viewBox="0 0 120 132"', `<svg class="dhd" x="${x}" y="${y}" width="${120 * k}" height="${79 * k}" viewBox="0 0 120 79"`);
  return `<g class="dhd" transform="translate(${x} ${y}) scale(${k})">${FACES[id](c)}</g>`;
}
/** Somebody standing, 140 by 236, feet at 232. `walks` moves the legs through CSS. */
export function stand(id, { shirt, tie = false } = {}) {
  const c = CAST[id], cloth = shirt || c.person?.cloth || c.dark, leg = c.person ? '#2c3242' : c.dark;
  return `<svg class="dst" viewBox="0 0 140 236" aria-hidden="true"><g class="dst__l"><path d="M56 158v60" stroke="${leg}" stroke-width="15" stroke-linecap="round"/><path d="M36 232c0-15 28-17 28-3v3z" fill="${c.person ? '#1c1a1f' : c.skin}" stroke="#221d1b" stroke-width="2"/></g><g class="dst__r"><path d="M84 158v60" stroke="${leg}" stroke-width="15" stroke-linecap="round"/><path d="M76 232v-3c0-14 28-12 28 3z" fill="${c.person ? '#1c1a1f' : c.skin}" stroke="#221d1b" stroke-width="2"/></g>
    <path d="M37 106c-12 16-14 32-10 48M103 106c12 16 14 32 10 48" fill="none" stroke="${cloth}" stroke-width="15" stroke-linecap="round"/><path d="M34 170v-56c0-20 16-29 36-29s36 9 36 29v56c0 10-72 10-72 0z" fill="${cloth}"/>${tie ? '<path d="M70 95l-14-8v16zM70 95l14-8v16z" fill="#ffcf4a"/>' : badge(id, 60, 118, 22, 'rgba(255,255,255,.92)')}${head(id, 10, 0)}</svg>`;
}
/** Somebody who sits, 140 by 176, the seat at 158. */
export function sit(id) {
  const c = CAST[id], cloth = c.person?.cloth || c.dark, leg = c.person ? '#2c3242' : c.dark;
  return `<svg class="dsi" viewBox="0 0 140 176" aria-hidden="true"><path d="M52 150v18M88 150v18" stroke="${leg}" stroke-width="16" stroke-linecap="round"/><path d="M37 106c-12 14-12 28-4 42M103 106c12 14 12 28 4 42" fill="none" stroke="${cloth}" stroke-width="15" stroke-linecap="round"/><path d="M34 158v-44c0-20 16-29 36-29s36 9 36 29v44c0 8-72 8-72 0z" fill="${cloth}"/>${badge(id, 60, 114, 21, 'rgba(255,255,255,.92)')}${head(id, 10, 0)}</svg>`;
}
/** What an agent wears on its chest: its logo, or for the Bot a small star. */
export const badge = (id, x, y, size, ink = '#fff') => (CAST[id].logo ? sign(CAST[id].logo, x, y, size, ink) : CAST[id].person ? '' : `<path transform="translate(${x} ${y}) scale(${size / 24})" d="M12 2l3 6.6 7 .8-5.2 4.8 1.4 7L12 17.7 5.8 21.2l1.4-7L2 9.4l7-.8z" fill="${ink}"/>`);

/** One bubble for a whole room. It stays above everybody, and its tail reaches down to whoever speaks. */
export const bubbleHTML = (id, text) => `<svg class="dbt" aria-hidden="true"><path/></svg><p class="dbb" aria-live="polite"><b>${CAST[id]?.name || id}</b><span>${text}</span></p>`;
export function bubble(box) {
  const p = box.querySelector('.dbb'), tail = box.querySelector('.dbt path'), name = p.firstElementChild, text = p.lastElementChild; let last = '', left = 0;
  return {
    /** `at` is the element that speaks; the tail ends `gap` px above it, and follows it when it is `moving`. */
    say(at, who, words, gap = 4, moving = false) {
      const key = `${who}|${words}|${box.offsetWidth}`, fresh = key !== last; if (!fresh && !moving) return; if (fresh) { last = key; name.textContent = who; text.textContent = words; p.parentElement.toggleAttribute('data-quiet-room', false); }
      const b = box.getBoundingClientRect(), r = at.getBoundingClientRect(), x = r.left - b.left + r.width / 2, y = r.top - b.top - gap, w = p.offsetWidth, foot = p.offsetTop + p.offsetHeight; if (fresh) left = clamp(x - w / 2, 14, b.width - w - 14); const root = clamp(x, left + 34, left + w - 34);
      if (fresh) { p.style.left = `${left.toFixed(0)}px`; p.style.right = 'auto'; p.style.transform = 'none'; } tail.setAttribute('d', `M${root - 11} ${foot - 2}Q${root - 3} ${(foot + y) / 2} ${x} ${y}Q${root + 9} ${(foot + y) / 2} ${root + 11} ${foot - 2}z`);
      if (fresh && !STILL) p.animate([{ opacity: 0.2, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
    },
    hide() { last = ''; p.parentElement.toggleAttribute('data-quiet-room', true); },
  };
}
