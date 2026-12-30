// A house at night. Every window is one of yours, with an agent at work behind it. Close them all: the shutters come down, and the light
// keeps moving behind the slats. The top of the house is the menu bar, where Happier stays; press it there for its real menu.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, hash, timeline } from '../scene.js';
import { HAPPIER_TOP } from './faces.js';

const AGENTS = ['claude', 'codex', 'opencode', 'antigravity', 'cursor'], WINDOWS = 24;
const SAYS = { open: 'Your windows are back where you left them.', closed: 'Every window is closed. Happier is still running in the menu bar.' };

/** A room: somebody works there, and a few lines get longer. */
const room = (i) => `<li style="--n: ${i}; --late: ${(hash(i, 3) * 0.9).toFixed(2)}s; --beat: ${(2.6 + hash(i, 7) * 2.4).toFixed(2)}s"><div class="hs__in">${logo(AGENTS[(i * 7 + Math.floor(i / 6) * 3) % AGENTS.length])}<span>${[0, 1, 2].map((k) => `<i style="--w: ${Math.round(38 + hash(i, k + 11) * 62)}%; --d: ${(hash(i, k + 21) * -3).toFixed(2)}s"></i>`).join('')}</span></div><div class="hs__sh"></div></li>`;

export const html = `<div class="hs" data-dk-tray data-closed="false">
  <i class="hs__moon" aria-hidden="true"></i><i class="hs__pipe" aria-hidden="true"><b></b><b></b><b></b></i>
  <div class="hs__bar"><span class="hs__app"><b data-desk-app>Happier</b><span>File</span><span>Edit</span><span>Window</span></span>
    <span class="hs__r"><button type="button" class="dk-desk__tray" data-desk-tray aria-expanded="false" aria-label="Happier menu">${HAPPIER_TOP}</button><span class="hs__x">Wi‑Fi</span><span class="tnum">Tue 21:40</span></span>
    <div class="dk-tray" data-desk-menu role="menu" aria-label="Happier menu" hidden>
      <p class="dk-tray__title">Happier</p>
      <p class="dk-tray__status"><i aria-hidden="true"></i>Connected · Sessions: 3</p>
      <div class="dk-tray__svc"><span>Studio Mac</span><span><button type="button" role="menuitem" data-tray="The background service restarts on this computer.">Restart</button><button type="button" role="menuitem" data-tray="It asks first: sessions running on this computer would end.">Stop…</button></span></div>
      <hr>
      <button type="button" role="menuitem" data-tray="The next window you press is captured.">Capture screen<kbd>⇧⌘2</kbd></button>
      <button type="button" role="menuitem" data-tray="Recording. The time runs up here in the menu bar.">Record screen</button>
      <button type="button" role="menuitem" data-desk-open>Open Happier</button>
      <hr>
      <button type="button" role="menuitemcheckbox" aria-checked="true" class="is-check" data-tray-check>Start at login</button>
      <button type="button" role="menuitem" data-tray="Every setting of the desktop app: the notch, windows and the menu bar.">Settings…</button>
      <button type="button" role="menuitem" data-tray="Quit closes every window at once.">Quit Happier</button>
    </div></div>
  <ul class="hs__w" aria-hidden="true">${Array.from({ length: WINDOWS }, (_, i) => room(i)).join('')}</ul>
  <div class="hs__k"><button type="button" data-desk-toggle><span class="ed-reserve"><span>Close every window</span>${reserveHTML(['Close every window', 'Open Happier'])}</span></button>
    <p class="ed-reserve"><span data-desk-say aria-live="polite">${SAYS.open}</span>${reserveHTML(Object.values(SAYS))}</p></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.hs'), $ = (s) => el.querySelector(s), tray = $('[data-desk-tray]'), menu = $('[data-desk-menu]'), says = $('[data-desk-say]'), key = $('[data-desk-toggle]'); let used = STILL;
  const setMenu = (open) => { menu.hidden = !open; tray.setAttribute('aria-expanded', String(open)); tray.classList.toggle('is-on', open); };
  const setClosed = (closed) => {
    if ((el.dataset.closed === 'true') === closed) return;
    el.dataset.closed = String(closed); $('[data-desk-app]').textContent = closed ? 'Finder' : 'Happier'; key.querySelector('span > span').textContent = closed ? 'Open Happier' : 'Close every window';
    says.textContent = closed ? SAYS.closed : SAYS.open;
  };
  const use = (fn) => () => { used = true; fn(); };
  key.onclick = use(() => { setClosed(el.dataset.closed !== 'true'); setMenu(false); });
  tray.onclick = use(() => setMenu(menu.hidden));
  $('[data-desk-open]').onclick = use(() => { setClosed(false); setMenu(false); });
  $('[data-tray-check]').onclick = use(() => { const b = $('[data-tray-check]'), on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(on)); b.classList.toggle('is-check', on); says.textContent = on ? 'Happier starts with your computer.' : 'Happier starts when you open it.'; });
  el.querySelectorAll('[data-tray]').forEach((b) => { b.onclick = use(() => { says.textContent = b.dataset.tray; setMenu(false); }); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); tray.focus(); } });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !e.target.closest('[data-desk-menu], [data-desk-tray]')) setMenu(false); });
  timeline({ el, len: 17, frame(t) { if (!used) setClosed(t > 3.4 && t < 13.5); } });
}
