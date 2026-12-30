// Speech balloons, taken at their word: hot-air balloons that drift over the hills, each with what somebody said and that somebody in the basket. All of
// them are alike, only nearer or further away. Point at one and it comes close, stops, and says it whole (in English when it was another language).
// Only for the eye and the hand: everybody's words stand in the wall below (shared/said.js), where the keyboard and a screen reader find them.
import { SAID, face } from '../../shared/said.js';
import { STILL, hash, timeline } from '../scene.js';

const COLOURS = ['#fffaf0', '#bfe6d4', '#ffe08a', '#dcd4fb', '#ffd0c0', '#cbe4fa'], ALL = Object.keys(SAID).map((who, i) => [hash(i, 23), who]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
/** Far, nearer, near: how large, how pale, how fast (parts of the screen a second), and how high. */
const DEPTH = [[0.56, 0.78, 0.006, 0.02], [0.74, 0.92, 0.0095, 0.2], [0.94, 1, 0.014, 0.42]];
const balloon = (n) => { const { by, on, text, en, lang, href } = SAID[ALL[n % ALL.length]]; return `<div class="sb__in" style="--c:${COLOURS[n % COLOURS.length]}"><blockquote cite="${href}"><span${lang ? ` lang="${lang}" dir="auto"` : ''}>${text}</span>${en ? `<span>${en}</span>` : ''}</blockquote><svg viewBox="0 0 100 46" preserveAspectRatio="none"><path d="M22 0l18 46M78 0L60 46M50 0v46" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>${face(by)}<i></i><a href="${href}" target="_blank" rel="noopener" tabindex="-1">${by} · ${on}</a></div>`; };
const START = 15;
const at = (i) => ({ d: i % 3, x: ((i + 0.5 + (hash(i, 4) - 0.5) * 0.5) / START) * 1.36 - 0.24, y: hash(i, 2) * 0.13 });

export const html = `<div class="sbs" aria-hidden="true">${Array.from({ length: START }, (_, i) => { const { d, x, y } = at(i), [z, a, , top] = DEPTH[d]; return `<div class="sb" style="--z:${z};--a:${a};z-index:${d + 1};--x:${x.toFixed(3)};top:${((top + y) * 100).toFixed(1)}%">${balloon(i)}</div>`; }).join('')}<svg class="sbs__h" viewBox="0 0 2000 240" preserveAspectRatio="none"><path d="M0 130q260-110 560-30t620-20 820 30v130H0z" fill="var(--h1)"/><path d="M0 180q380-90 820-20t1180-30v110H0z" fill="var(--h2)"/></svg></div>`;

export function mount(section) {
  const sky = section.querySelector('.sbs'), all = [...sky.querySelectorAll('.sb')].map((node, i) => ({ node, i, ...at(i) })); let next = START, on = null;
  const point = (b) => { if (b === on) return; on?.node.removeAttribute('data-on'); on = b; b?.node.setAttribute('data-on', ''); };
  sky.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { const node = e.target.closest('.sb'); point(all.find((b) => b.node === node) ?? null); } });
  sky.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') point(null); });
  sky.addEventListener('click', (e) => { const node = e.target.closest('.sb'), b = all.find((one) => one.node === node); if (e.target.closest('a')) return; point(b && b !== on ? b : on && e.detail && !node ? null : b ?? null); });
  if (STILL) return;
  timeline({ el: sky, frame(t, dt) {
    // On a phone the sky is as wide as on a small laptop, and you see a part of it: fewer at a time, and none on top of another.
    const W = Math.max(sky.clientWidth, 1250);
    for (const b of all) {
      if (b !== on) b.x += dt * DEPTH[b.d][2];
      if (b.x > 1.1) { b.x = -Math.max(0.24, 300 / W); b.node.innerHTML = balloon(next++); b.from = b.x; b.node.style.setProperty('--x', b.x.toFixed(3)); }
      b.node.style.transform = `translate3d(${((b.x - (b.from ??= at(b.i).x)) * W).toFixed(1)}px, ${(Math.sin(t * 0.5 + b.i * 2) * 7).toFixed(1)}px, 0)`;
    }
  } });
}
