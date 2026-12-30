// A window on your wallpaper at sunset, as wide as the page. Pick a theme and the window takes its colours; glass lets the evening
// through, and the sun goes by behind it. The colours are the app's own palettes; Harbor stands in for a theme file of your editor.
import { composer, head, icon, mark } from '../../engines/aui.js';
import { STILL, timeline } from '../scene.js';
import { facts } from '../markup.js';
import { esc, svg16 } from './faces.js';

const TH_THEMES = [
  {
    id: 'sunset',
    name: 'Sunset Dark',
    kind: 'Dark',
    mode: 'dark',
    t: { canvas: '#131111', base: '#191717', elev: '#221C1C', sel: '#292121', user: '#292423', line: 'rgba(255,255,255,0.07)', fg: '#EFEFEF', fg2: '#9A918C', fg3: '#6C625D', acc: '#D06A49', ok: '#66DC7E', warn: '#E0B65A', bad: '#D06A49', kw: '#D06A49', str: '#66DC7E', fn: '#E9A06C' },
  },
  {
    id: 'tokyo',
    name: 'Tokyo Night',
    kind: 'Dark',
    mode: 'dark',
    t: { canvas: '#1A1B26', base: '#16161E', elev: '#202330', sel: '#24283B', user: '#282B3B', line: 'rgba(122,162,247,0.14)', fg: '#A9B1D6', fg2: '#787C99', fg3: '#545C7E', acc: '#7DCFFF', ok: '#73DACA', warn: '#E0AF68', bad: '#F7768E', kw: '#7AA2F7', str: '#73DACA', fn: '#BB9AF7' },
  },
  {
    id: 'monokai',
    name: 'Monokai Pro',
    kind: 'Dark',
    mode: 'dark',
    t: { canvas: '#221F22', base: '#2D2A2E', elev: '#403E41', sel: '#403E41', user: '#403E41', line: 'rgba(252,252,250,0.10)', fg: '#FCFCFA', fg2: '#ABAAAA', fg3: '#727072', acc: '#FFD866', ok: '#A9DC76', warn: '#FFD866', bad: '#FF6188', kw: '#FF6188', str: '#FFD866', fn: '#A9DC76' },
  },
  {
    id: 'crisp',
    name: 'Crisp Light',
    kind: 'Light',
    mode: 'light',
    t: { canvas: '#F6F6F4', base: '#FFFFFF', elev: '#FCFCFC', sel: 'rgba(10,132,255,0.08)', user: '#F2F2F0', line: 'rgba(0,0,0,0.08)', fg: '#111114', fg2: '#5A5A5F', fg3: '#6E6E73', acc: '#0A84FF', ok: '#248A3D', warn: '#B26A00', bad: '#D70015', kw: '#0A84FF', str: '#248A3D', fn: '#B26A00' },
  },
];
const TH_IMPORTED = {
  id: 'harbor',
  name: 'Harbor',
  kind: 'Imported',
  mode: 'dark',
  file: 'harbor-color-theme.json',
  t: { canvas: '#0F1E24', base: '#13252C', elev: '#1A2F37', sel: '#22404A', user: '#20363E', line: 'rgba(125,211,199,0.13)', fg: '#D5E4E1', fg2: '#86A3A0', fg3: '#5E7B78', acc: '#4FD1C5', ok: '#8BD48B', warn: '#E8C26A', bad: '#F08F7A', kw: '#4FD1C5', str: '#E8C26A', fn: '#F08F7A' },
};
const TH_TINTS = [
  { id: 'subtle', label: 'Subtle' },
  { id: 'medium', label: 'Medium' },
  { id: 'strong', label: 'Strong' },
];
/** My work, as the app groups it: [group, its sessions]. */
const TH_WORK = [
  ['Needs you', [{ agent: 'codex', name: 'Add the events index', end: '<i class="dk-th__ask"></i>' }]],
  ['Working', [{ agent: 'claude', name: 'Webhook retry tests', end: '<i class="dk-th__ring"></i>' }]],
  ['Sessions', [{ agent: 'claude', name: 'Fix the auth redirect loop', end: '2m', on: true }, { agent: 'opencode', name: 'Release notes', end: '1h' }]],
];

const thVars = (th) =>
  Object.entries(th.t)
    .map(([k, v]) => `--t-${k}:${v}`)
    .join(';');

const thSwatch = (th) =>
  `<span class="dk-th__mini" style="${thVars(th)}" aria-hidden="true"><i class="dk-th__mini-side"></i><i class="dk-th__mini-l"></i><i class="dk-th__mini-l dk-th__mini-l--2"></i><i class="dk-th__mini-dot"></i></span>`;

const thTile = (th, on) =>
  `<button type="button" role="radio" class="dk-th__tile" aria-checked="${on}" tabindex="${on ? 0 : -1}" data-th-pick="${th.id}">${thSwatch(th)}<span class="dk-th__tile-t"><b>${esc(th.name)}</b><small>${esc(th.kind)}</small></span></button>`;

const thImportTile = () =>
  `<button type="button" role="radio" class="dk-th__tile dk-th__tile--import" aria-checked="false" tabindex="-1" data-th-pick="import"><span class="dk-th__mini dk-th__mini--add" aria-hidden="true">${svg16('<path d="M8 3.5v9M3.5 8h9"/>')}</span><span class="dk-th__tile-t"><b>Import</b><small data-th-import-say>From VS Code or Cursor</small></span></button>`;

/** The wallpaper: a sky in four flat bands, a sun and three rows of hills. */
const wallpaper = `<svg class="dk-th__wall" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><rect width="1600" height="1000" fill="#2a1d55"/><path d="M0 330C400 300 1200 360 1600 320V1000H0Z" fill="#5a2a6e"/><path d="M0 470C500 440 1100 500 1600 460V1000H0Z" fill="#a93f72"/><path d="M0 590C400 560 1200 620 1600 580V1000H0Z" fill="#e8696a"/><circle class="dk-th__sun" cx="800" cy="610" r="120" fill="#ffb98a"/><path d="M0 700 220 560 380 660 560 510 780 670 960 580 1180 710 1380 550 1600 660V1000H0Z" fill="#8d3a78"/><path d="M0 790 180 690 360 770 600 640 820 790 1040 700 1260 800 1460 710 1600 760V1000H0Z" fill="#542269"/><path d="M0 880 260 800 520 860 760 780 1020 870 1280 810 1600 880V1000H0Z" fill="#2b1545"/></svg>`;

function themesHTML() {
  const tiles = TH_THEMES.map((th, i) => thTile(th, i === 0)).join('');
  const tints = TH_TINTS.map(
    (x, i) =>
      `<button type="button" role="radio" class="dk-seg__btn" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-th-tint="${x.id}">${esc(x.label)}</button>`,
  ).join('');
  const rows = TH_WORK.map(([group, sessions]) => `<span class="dk-th__label">${group} ${sessions.length}${icon('chevD', 11)}</span>${sessions.map((s) => `<span class="dk-th__row${s.on ? ' is-on' : ''}">${mark(s.agent, 15)}<b>${esc(s.name)}</b><small>${s.end}</small></span>`).join('')}`).join('');
  const first = TH_THEMES[0];
  return `<div class="dk-th" data-dk-th>
  ${wallpaper}
  <div class="dk-th__stage">
    <div class="dk-th__win" data-th-win data-glass="true" data-tint="subtle" data-mode="${first.mode}" style="${thVars(first)}">
      <div class="dk-th__app" aria-hidden="true">
        <div class="dk-th__top"><span class="dk-tls"><i></i><i></i><i></i></span><span class="dk-th__crumb">web-app<i>/</i><b>Fix the auth redirect loop</b></span></div>
        <div class="dk-th__body">
          <div class="dk-th__side"><span class="dk-th__my"><b>My work</b>${icon('search', 16)}${icon('more', 16)}</span>${rows}</div>
          <div class="dk-th__main">${head({ mark: 'm:claude', title: 'Fix the auth redirect loop', sub: 'web-app · studio-mac' })}
            <div class="dk-th__feed">
              <p class="dk-th__msg dk-th__msg--you">The login page loops after a refresh. Can you fix it?</p>
              <p class="dk-th__msg">The guard redirects before the session is restored. Here’s the fix:</p>
              <div class="dk-th__card"><div class="dk-th__card-h"><b>sessionGuard.ts</b><span><em class="dk-th__add">+2</em><em class="dk-th__del">−1</em></span></div><pre class="dk-th__code"><span class="dk-th__ln"><span class="k">const</span> session = <span class="k">await</span> <span class="f">restore</span>(req);</span><span class="dk-th__ln dk-th__ln--del">if (!session.token) <span class="k">return</span> <span class="f">redirect</span>(<span class="s">'/login'</span>);</span><span class="dk-th__ln dk-th__ln--add">if (!session.restored) <span class="k">return</span> <span class="f">waitForRestore</span>(req);</span><span class="dk-th__ln dk-th__ln--add">if (!<span class="f">verify</span>(session.token)) <span class="k">return</span> <span class="f">redirect</span>(<span class="s">'/login'</span>);</span></pre></div>
              <p class="dk-th__msg"><span class="dk-th__chip"><i></i>Tests passed · 18 of 18</span></p>
            </div>
            ${composer({ chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Ask first' }] })}
          </div>
        </div>
      </div>
      <div class="dk-th__try" data-th-try role="group" aria-label="Trying a theme" hidden><span data-th-try-say></span><button type="button" class="dk-th__try-b" data-th-revert>Revert</button><button type="button" class="dk-th__try-b dk-th__try-b--keep" data-th-keep>Keep</button></div>
    </div>
  </div>
  <div class="dk-th__ctl">
    <div class="dk-th__lib" role="radiogroup" aria-label="Theme">${tiles}${thImportTile()}</div>
    <div class="dk-th__glass">
      <button type="button" role="switch" class="dk-th__switch" aria-checked="true" data-th-glass><span class="dk-th__track" aria-hidden="true"><i></i></span>Glass</button>
      <div class="dk-seg dk-th__tints" role="radiogroup" aria-label="Glass tint" data-th-tints>${tints}</div>
    </div>
  </div>
  <p class="dk-th__note" data-th-note aria-live="polite">Sunset Dark is in use. Glass with subtle tint: your desktop shows through, frosted.</p>
</div>`;
}

/** What else is true about themes and glass; it stands under the wallpaper. */
export const more = facts([
  ['18 built-in themes', 'Crisp, Sunset, Tokyo Night, One Dark Pro, GitHub, Catppuccin and more. Clone any of them to make it yours, and your themes follow you to every device.'],
  ['Your editor’s theme, imported', 'Bring a VS Code theme file, the same kind Cursor uses. A broken file is turned away with a reason, never half applied.'],
  ['Glass, layer by layer', 'Glass or solid for the window, title bar, sidebar, cards and menus, with one tint. Window glass needs the desktop app: a browser can’t see your desktop. <a href="/features/little-things#backdrops">More skies behind your sessions</a>'],
  ['A corner for your own CSS', 'Reshape the app with it, not only recolour it. If it ever hides something you need, choose Reload without custom CSS from Happier’s tray menu.'],
]);

export const html = themesHTML();

export function mount(sec) {
  const root = sec.querySelector('[data-dk-th]');
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = '1';
  const win = root.querySelector('[data-th-win]');
  const lib = root.querySelector('.dk-th__lib');
  const glassBtn = root.querySelector('[data-th-glass]');
  const tintGroup = root.querySelector('[data-th-tints]');
  const tintBtns = [...root.querySelectorAll('[data-th-tint]')];
  const tryBar = root.querySelector('[data-th-try]');
  const trySay = root.querySelector('[data-th-try-say]');
  const note = root.querySelector('[data-th-note]');

  const S = { current: 'sunset', kept: 'sunset', glass: true, tint: 'subtle', imported: false, importing: false, justImported: false };
  const themeOf = (id) => (id === TH_IMPORTED.id ? TH_IMPORTED : TH_THEMES.find((x) => x.id === id));
  const tiles = () => [...lib.querySelectorAll('[data-th-pick]')];

  const paint = () => {
    const th = themeOf(S.current);
    for (const [k, v] of Object.entries(th.t)) win.style.setProperty(`--t-${k}`, v);
    win.dataset.mode = th.mode;
    win.dataset.glass = String(S.glass);
    win.dataset.tint = S.tint;
    tiles().forEach((b) => {
      const id = b.dataset.thPick === 'import' && S.imported ? TH_IMPORTED.id : b.dataset.thPick;
      const on = id === S.current;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    glassBtn.setAttribute('aria-checked', String(S.glass));
    tintGroup.toggleAttribute('data-off', !S.glass);
    tintBtns.forEach((b) => {
      const on = b.dataset.thTint === S.tint;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.disabled = !S.glass;
    });
    const trying = S.current !== S.kept;
    tryBar.hidden = !trying;
    if (trying) trySay.innerHTML = `Trying <b>${esc(th.name)}</b>`;
    const lead = S.justImported
      ? `${TH_IMPORTED.file} checked and added to your library.`
      : trying
        ? `Trying ${th.name}. Keep it, or revert to ${themeOf(S.kept).name}.`
        : `${th.name} is in use.`;
    const tintWord = TH_TINTS.find((x) => x.id === S.tint).label.toLowerCase();
    note.textContent = `${lead} ${S.glass ? `Glass with ${tintWord} tint: your desktop shows through, frosted.` : 'Solid: the window paints its own background.'}`;
  };

  const pick = (id) => {
    S.justImported = false;
    S.current = id;
    paint();
  };

  const runImport = () => {
    if (S.importing) return;
    if (S.imported) {
      pick(TH_IMPORTED.id);
      return;
    }
    const tile = lib.querySelector('[data-th-pick="import"]');
    const say = tile.querySelector('[data-th-import-say]');
    S.importing = true;
    tile.setAttribute('aria-busy', 'true');
    tile.classList.add('is-busy');
    note.textContent = `Checking ${TH_IMPORTED.file}…`;
    window.setTimeout(
      () => {
        if (!root.isConnected) return;
        S.importing = false;
        S.imported = true;
        tile.removeAttribute('aria-busy');
        tile.classList.remove('is-busy', 'dk-th__tile--import');
        tile.querySelector('.dk-th__mini').outerHTML = thSwatch(TH_IMPORTED);
        tile.querySelector('b').textContent = TH_IMPORTED.name;
        say.textContent = 'Imported from VS Code';
        S.current = TH_IMPORTED.id;
        S.justImported = true;
        paint();
      },
      STILL ? 150 : 750,
    );
  };

  const roving = (btns, e, act) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const i = btns.indexOf(e.target.closest('button'));
    if (i < 0) return;
    e.preventDefault();
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : btns.length - 1;
    const n = btns[(i + step) % btns.length];
    n.focus();
    act(n);
  };

  const onTile = (b) => (b.dataset.thPick === 'import' ? runImport() : pick(b.dataset.thPick));
  lib.addEventListener('click', (e) => {
    const b = e.target.closest('[data-th-pick]');
    if (b) onTile(b);
  });
  lib.addEventListener('keydown', (e) => roving(tiles(), e, onTile));

  glassBtn.addEventListener('click', () => {
    S.glass = !S.glass;
    paint();
  });
  const onTint = (b) => {
    S.tint = b.dataset.thTint;
    paint();
  };
  tintGroup.addEventListener('click', (e) => {
    const b = e.target.closest('[data-th-tint]');
    if (b && !b.disabled) onTint(b);
  });
  tintGroup.addEventListener('keydown', (e) => roving(tintBtns, e, onTint));

  root.querySelector('[data-th-revert]').addEventListener('click', () => {
    S.justImported = false;
    S.current = S.kept;
    paint();
    lib.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  });
  root.querySelector('[data-th-keep]').addEventListener('click', () => {
    S.justImported = false;
    S.kept = S.current;
    paint();
    lib.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  });

  paint();
  // The window tries the themes on by itself, until somebody touches it.
  let used = STILL, due = 0.4, turn = 0; const own = TH_THEMES.map((x) => x.id).filter((id) => id !== S.current); own.push(S.current);
  ['pointerdown', 'focusin'].forEach((name) => root.addEventListener(name, () => { used = true; note.setAttribute('aria-live', 'polite'); })); if (!STILL) note.setAttribute('aria-live', 'off');
  // The sun crosses the window in a minute and comes back. Twelve steps a second are enough for that, and the glass is redrawn less.
  const sun = root.querySelector('.dk-th__sun'); let step = -1;
  timeline({ el: root, len: 80, frame(t) { if (!used && t >= due && t < due + 1) { S.current = S.kept = own[turn++ % own.length]; paint(); due = (t + 3.2) % 80; } const now = Math.floor(t * 12); if (STILL || now === step) return; step = now; const way = Math.sin((now / 960) * Math.PI * 2); sun.setAttribute('transform', `translate(${(way * 430).toFixed(1)} ${(Math.abs(way) * 60).toFixed(1)})`); } });
}
