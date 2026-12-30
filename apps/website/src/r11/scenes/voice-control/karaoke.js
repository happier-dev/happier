// "Show me how", as karaoke. The ball hops over the words, then down onto the button they are about, and waits there: press it yourself and the
// photo changes, or let Happier do it. The ball is the numbered mark Happier draws on a program.
import { STILL, ease, set, timeline } from '../scene.js';
import { pointer } from '../voice/shell.js';

const LINES = ['Pick the croissant', 'Take away the kitchen', 'Now make it warmer', 'And save it'], DONE = 'You know it now';
const TOOLS = ['<path d="M5 3l12 9-6 1-3 6z"/>', '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/>', '<path d="M12 4v16M4 12h16"/>', '<path d="M4 20l4-1L19 8l-3-3L5 16z"/>', '<circle cx="11" cy="11" r="6"/><path d="M20 20l-5-5"/>', '<path d="M4 19V9l8-5 8 5v10z"/>'];
const tool = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const PHOTO = `<svg viewBox="0 0 460 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="460" height="300" fill="#f3ede2"/><g class="vka-room"><rect width="460" height="210" fill="#7f98a0"/>${Array.from({ length: 44 }, (_, i) => `<rect x="${(i % 11) * 43 + 1}" y="${Math.floor(i / 11) * 43 + 1}" width="41" height="41" fill="${i % 3 ? '#8aa4ac' : '#93adb4'}"/>`).join('')}<rect y="205" width="460" height="95" fill="#a98a6b"/><rect x="24" y="96" width="54" height="112" rx="8" fill="#c7d6d2"/><rect x="24" y="82" width="54" height="18" rx="5" fill="#4b5a5e"/><rect x="380" y="62" width="58" height="146" rx="6" fill="#5b6f52"/><path d="M400 62V30h18v32z" fill="#5b6f52"/><rect x="92" y="150" width="34" height="58" rx="6" fill="#d9a441"/><path d="M330 208l8-70h34l8 70z" fill="#e8e2d6"/></g>
  <g class="vka-bread"><ellipse cx="232" cy="232" rx="118" ry="16" fill="rgba(60,40,20,.28)"/><path d="M106 216C90 150 150 92 230 90s142 58 126 122c-6 22-30 24-44 10-16-14-48-20-82-20s-64 6-80 20c-14 14-38 14-44-6z" fill="#c98544"/><path d="M158 124c12 20 18 46 12 76M206 98c5 28 5 62-1 100M264 97c-3 28-2 64 4 101M312 120c-12 22-14 48-7 78" fill="none" stroke="#8d5423" stroke-width="7" stroke-linecap="round"/><path d="M138 162c14-32 42-50 78-54" fill="none" stroke="#efc27e" stroke-width="8" stroke-linecap="round" opacity=".75"/></g>
  <path class="vka-ants" d="M98 220C80 146 146 84 230 82s152 62 134 134c-8 26-36 28-54 12-16-14-46-18-80-18s-62 4-78 18c-18 16-46 14-54-8z" fill="none" stroke="#fff" stroke-width="2.6" stroke-dasharray="9 7"/></svg>`;
const words = (line) => line.split(' ').map((w) => `<span>${w}</span>`).join(' ');

export const html = `<div class="vka" data-step="0"><p class="vka__l" aria-live="polite">${words(LINES[0])}</p>
  <div class="vka__w"><p class="vka__t"><i></i><i></i><i></i><b>croissant.jpg</b></p>
    <div class="vka__tools">${TOOLS.map((d, i) => `<button type="button"${i === 1 ? ' data-do="0"' : ''} aria-label="${['Move', 'Pick the croissant', 'Guides', 'Pencil', 'Zoom', 'Shape'][i]}">${tool(d)}</button>`).join('')}</div>
    <div class="vka__p">${PHOTO}</div>
    <div class="vka__s"><p>Background</p><button type="button" data-do="1">Remove</button><button type="button">Blur</button><p>Light</p><button type="button" data-do="2">Warmer</button><button type="button">Cooler</button><button type="button">Contrast</button><button type="button" class="is-main" data-do="3">Save a copy</button></div>
    ${pointer()}</div>
  <span class="vka__b" aria-hidden="true"><b>1</b></span></div>
  <div class="v-keys vka__k"><button type="button" data-auto aria-pressed="false">Do it for me</button><button type="button" data-again>From the top</button></div>`;

/** Seconds a word takes, the leap to the button, and how long the ball waits for you before Happier shows it. */
const WORD = 0.27, LEAP = 0.42, PATIENCE = 2.6;
export function mount(host) {
  const el = host.querySelector('.vka'), lineEl = el.querySelector('.vka__l'), win = el.querySelector('.vka__w'), ball = el.querySelector('.vka__b'), me = el.querySelector('.vx-me'), auto = host.querySelector('[data-auto]'), todo = LINES.map((_, i) => el.querySelector(`[data-do="${i}"]`));
  let step = 0, since = 0, from = null, spans = [], fast = false, now = 0;
  const say = (text) => { lineEl.innerHTML = words(text); spans = [...lineEl.children]; };
  const mid = (n, top) => { const a = n.getBoundingClientRect(), b = el.getBoundingClientRect(); return [a.left - b.left + a.width / 2, a.top - b.top + (top ? -14 : a.height * 0.5)]; };
  const go = (i) => { step = i; since = now; el.dataset.step = i; say(LINES[i] ?? DONE); set(ball.firstElementChild, i > 3 ? '♪' : String(i + 1)); todo.forEach((b, k) => b.toggleAttribute('data-next', k === i)); };
  const did = (i) => { if (i !== step) return; from = null; go(i + 1); if (STILL) scene.redraw(); };
  const top = () => { fast = false; auto.setAttribute('aria-pressed', 'false'); go(0); from = null; };
  go(0);
  const scene = timeline({ el, frame(t, dt) {
    now = t; const u = STILL ? 60 : t - since, talk = spans.length * WORD * (fast ? 0.7 : 1), n = u / (talk / spans.length || 1), k = Math.floor(n); if (!STILL && step > 3 && u > 4.6) { top(); return; }
    spans.forEach((s, i) => s.toggleAttribute('data-on', i <= n || STILL)); let x, y, squash = 1;
    if (k < spans.length) { const a = k ? mid(spans[k - 1], true) : from || [mid(spans[0], true)[0] - 60, mid(spans[0], true)[1]], b = mid(spans[k], true), q = n - k; x = a[0] + (b[0] - a[0]) * q; y = a[1] + (b[1] - a[1]) * q - Math.sin(Math.PI * q) * 26; squash = q < 0.12 || q > 0.9 ? 0.86 : 1; }
    else if (step > 3) { [x, y] = mid(spans.at(-1), true); y -= STILL ? 0 : Math.abs(Math.sin(u * 5)) * 16; }
    else { const a = mid(spans.at(-1), true), b = mid(todo[step]), q = STILL ? 1 : Math.min(1, (u - talk) / LEAP), w = u - talk - LEAP; b[1] -= todo[step].offsetHeight / 2 + 4; x = a[0] + (b[0] - a[0]) * ease(q); y = a[1] + (b[1] - a[1]) * q * q - Math.sin(Math.PI * q) * 40; if (q === 1 && !STILL) { y -= Math.abs(Math.sin(w * 4.6)) * 13; squash = Math.abs(Math.sin(w * 4.6)) < 0.2 ? 0.84 : 1; }
      const show = !STILL && w > (fast ? 0.1 : PATIENCE), o = win.getBoundingClientRect(), g = el.getBoundingClientRect(); me.toggleAttribute('data-on', show); if (show) { const p = ease((w - (fast ? 0.1 : PATIENCE)) / 0.5), [bx, by] = mid(todo[step]); me.style.transform = `translate(${(win.offsetWidth * 0.5 + (bx - o.left + g.left - win.offsetWidth * 0.5) * p).toFixed(1)}px, ${(win.offsetHeight * 0.7 + (by - o.top + g.top - win.offsetHeight * 0.7) * p).toFixed(1)}px)`; if (p >= 1) did(step); } }
    if (step > 3) me.removeAttribute('data-on'); ball.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(2 - squash).toFixed(2)}, ${squash})`;
  } });
  win.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.do === String(step)) did(step); else { b.classList.remove('is-no'); void b.offsetWidth; b.classList.add('is-no'); } });
  auto.onclick = () => { if (step > 3) top(); fast = true; auto.setAttribute('aria-pressed', 'true'); if (STILL) { while (step < 4) did(step); } }; host.querySelector('[data-again]').onclick = () => { top(); if (STILL) scene.redraw(); };
}
