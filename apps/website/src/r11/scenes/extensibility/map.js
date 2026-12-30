// The real app (a capture of one Session), and in it, in yellow, the eight places a plugin can put something of its own. Press a yellow
// piece, or its name, to read what goes there and the few lines that put it there.
import { icon, mark } from '../../engines/aui.js';
import { STILL } from '../scene.js';

/** Where each piece lies on the window, in the app's own pixels (1120 by 700; the notch hangs above it), and what it looks like. */
const AT = {
  sidebar: [10, 390, 118, `<span class="xm__r">${icon('chart', 17)}<b>Releases</b></span>`],
  palette: [668, 46, 270, `<span class="xm__f">${icon('search', 15)}cut</span><span class="xm__r">${icon('tag', 15)}<b>Cut a release</b></span>`],
  session: [952, 50, 148, `<span class="xm__r">${icon('activity', 16)}<b>Deploy status</b></span>`],
  panels: [838, 474, 250, `<span class="xm__r">${icon('server', 15)}<b>Deploy</b><i>2</i></span><small>Staging is live</small><small>Production waits for you</small>`],
  composer: [556, 630, 122, `<span class="xm__r">${icon('tag', 15)}<b>ACME-412</b></span>`],
  widgets: [92, 578, 236, `<span class="xm__r">${mark('github', 15)}<b>Open PRs</b><i>4</i></span><small>#482 Add idempotency keys</small>`],
  notch: [420, -76, 280, `<span class="xm__r">${icon('bell', 15)}<b>Publish v2.4.0</b><u>Approve</u></span>`],
  settings: [10, 608, 36, icon('sliders', 19)],
};
const img = (t) => `<img class="t-${t}" src="/r11/real/session-view.hero-${t}.webp" alt="" loading="lazy" decoding="async" width="2880" height="1800">`;
/** `regions` is the page's list: id, name and short name. */
export const html = (regions) => `<div class="xm__stage"><div class="xm__app" role="group" aria-label="The Happier app, with the places a plugin can extend"><span class="xm__notch" aria-hidden="true"></span><span class="xm__shot" aria-hidden="true">${img('dark')}${img('light')}</span>${regions.map((r) => { const [x, y, w, inner] = AT[r.id]; return `<button type="button" class="xm__hot" data-xr="${r.id}" tabindex="-1" aria-label="${r.name.replace('&', '&amp;')}" aria-controls="xm-p-${r.id}" style="left:${x}px;top:${y}px;width:${w}px">${inner}</button>`; }).join('')}</div></div>`;

/** Fits the app to its stage. On a phone it stays at a size to read, and the piece you chose is in the middle. */
export function mount(root) {
  const stage = root.querySelector('.xm__stage'), app = root.querySelector('.xm__app'); let id = null;
  const fit = () => {
    const w = stage.clientWidth, small = innerWidth < 820, k = small ? 0.74 : Math.min(1, w / 1120), [x, , pw] = AT[id ?? 'sidebar'], pan = small ? Math.max(w - 1120 * k - 12, Math.min(12, w / 2 - (x + pw / 2) * k)) : (w - 1120 * k) / 2;
    app.style.transition = STILL ? 'none' : ''; app.style.transform = `translateX(${pan.toFixed(1)}px) scale(${k.toFixed(4)})`; stage.style.height = `${Math.round(788 * k)}px`;
  };
  addEventListener('resize', fit); fit();
  return (next) => { id = next; fit(); };
}
