// What the simulator scenes share: a stage 2000 wide with its middle at x = 0, somebody who says something, a row of keys, one line that keeps its room, and
// the bakery's app on a device of any size.
import { reserveHTML } from '../../engines/reserve.js';
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';

export { arm, arms, figure };
/** `words` lie over the drawing, each at --x, --y in its units. */
export const stage = (name, h, drawing, words = '') => `<div class="si-s ${name}" style="--h:${h}"><svg viewBox="-1000 0 2000 ${h}" aria-hidden="true">${drawing}</svg>${words}</div>`;
export const at = (x, y) => `style="--x:${x};--y:${y}"`;
export const says = (text, x, y, cls = '') => `<p class="si-q ${cls}" ${at(x, y)} aria-hidden="true">${text}</p>`;
export const keys = (label, names, on = -1) => `<div class="si-k" role="group" aria-label="${label}">${names.map((n, i) => `<button type="button"${on < 0 ? '' : ` aria-pressed="${i === on}"`}>${n}</button>`).join('')}</div>`;
export const line = (all, i = 0) => `<p class="si-l ed-reserve"><span>${all[i]}</span>${reserveHTML(all)}</p>`;
/** Writes the line; once somebody has pressed something it is read out, too. */
export const tell = (node, html, aloud) => { if (aloud) node.setAttribute('aria-live', 'polite'); if (node.dataset.h !== html) { node.dataset.h = html; node.innerHTML = html; } };
export const n = (v) => v.toFixed(1);
/** The arms of somebody whose feet are on x, y, one path a hand; `reach(node, hx, hy)` moves one. */
export const limbs = (who, x, y, cls) => { const a = arms(who); return `<g class="${cls}" fill="none" stroke-width="${a.w}" stroke-linecap="round">${[-1, 1].map((s) => `<g><path d="${arm(x + s * a.dx, y + a.dy, x + s * (a.dx + 8), y + a.dy + a.long * 0.85, a.long, -s)}" stroke="${a.sleeve}"/><circle cx="${n(x + s * (a.dx + 8))}" cy="${n(y + a.dy + a.long * 0.85)}" r="${a.w * 0.55}" fill="${a.hand}"/></g>`).join('')}</g>`; };
/** Moves one arm of `who`: side -1 or 1, a hand at hx, hy. */
export const reach = (node, who, x, y, s, hx, hy, bend = s) => { const a = arms(who); node.firstChild.setAttribute('d', arm(x + s * a.dx, y + a.dy, hx, hy, a.long, bend)); node.lastChild.setAttribute('cx', n(hx)); node.lastChild.setAttribute('cy', n(hy)); };
/** Where a hand hangs when it has nothing to do. */
export const rest = (who, x, y, s) => { const a = arms(who); return [x + s * (a.dx + 8), y + a.dy + a.long * 0.85]; };

export const round = (x, y, w, h, r) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1-${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1-${r}-${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r}-${r}z`;
/** A loaf, 100 wide, standing on 0,0. */
export const LOAF = '<path d="M-50-8c-6-40 22-52 50-52s56 12 50 52c-1 6-6 8-12 8h-76c-6 0-11-2-12-8z" fill="#c98343"/><path d="M-30-46c6 6 8 16 6 26M-4-54c6 8 8 18 6 30M22-50c6 8 8 16 6 26" fill="none" stroke="#f3cf97" stroke-width="7" stroke-linecap="round"/>';
/** The bakery's app, w by h from 0,0: its name, the bread of the day, the list and one button. */
export const shop = (w, h, { dark = false, name = true } = {}) => {
  const wide = w > h * 0.8, p = Math.min(w, h) * 0.09, u = Math.min(w, h * 0.6), ink = dark ? '#f8ead6' : '#3b2416', soft = dark ? '#5a4034' : '#f2dcc0', top = h * 0.2, pic = wide ? h - top - p : h * 0.33, pw = wide ? w * 0.5 - p : w - 2 * p, lx = wide ? w * 0.5 + p : p, ly = wide ? top : top + pic + p, lw = w - lx - p;
  const row = (i) => `<path d="${round(lx, ly + i * u * 0.17, lw, u * 0.12, u * 0.03)}" fill="${soft}"/>`;
  return `<path d="M0 0h${w}v${h}h-${w}z" fill="${dark ? '#2b1d18' : '#fff7ea'}"/>${name ? `<text x="${p}" y="${n(top * 0.78)}" font-size="${n(u * 0.145)}" font-weight="700" fill="${ink}">Rye &amp; Co.</text>` : ''}
    <path d="${round(p, top, pw, pic, u * 0.06)}" fill="${dark ? '#7a4a34' : '#ffd9a0'}"/><g transform="translate(${n(p + pw / 2)} ${n(top + pic * 0.78)}) scale(${n(Math.min(pw, pic * 1.5) / 130)})">${LOAF}</g>${row(0)}${row(1)}<path d="${round(lx, h - p - u * 0.17, lw, u * 0.17, u * 0.05)}" fill="#e5794e"/>`;
};
/** A device w by h with that app on it, standing on 0,0. */
export const device = (w, h, opt = {}) => { const b = opt.edge ?? 5, r = opt.r ?? Math.min(w, h) * 0.15; return `<g transform="translate(${-w / 2} ${-h})"><g transform="translate(${b} ${b})">${shop(w - 2 * b, h - 2 * b, opt)}</g><path fill-rule="evenodd" d="${round(0, 0, w, h, r)}${round(b, b, w - 2 * b, h - 2 * b, Math.max(2, r - b))}" fill="#17161b"/>${opt.fold ? `<path d="M${w / 2} 2v${h - 4}" stroke="#17161b" stroke-opacity=".35" stroke-width="3"/>` : opt.os === 'android' ? `<circle cx="${w / 2}" cy="${b + 6}" r="2.6" fill="#17161b"/>` : w < h * 0.6 ? `<path d="M${w / 2 - 8} ${b + 6}h16" stroke="#17161b" stroke-width="6" stroke-linecap="round"/>` : ''}</g>`; };
